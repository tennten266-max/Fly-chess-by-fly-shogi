import { Chess, type PieceSymbol, type Square } from "chess.js";

export const PIECE_VALUES: Record<PieceSymbol, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20000,
};

export interface MoveFeatures {
  isCheck: boolean;
  isCheckmate: boolean;
  isForced: boolean;
  isCapture: boolean;
  capturedPiece?: PieceSymbol;
  movedPiece: PieceSymbol;
  isSacrifice: boolean;
  sacrificedPieceValue?: number;
  isHangingCapture: boolean;
  /** True when immediately recapturing on the same square a comparable/higher-value piece that just captured. */
  isObviousRecapture?: boolean;
}

/**
 * Returns attackers of a square by the specified color.
 */
export function getAttackers(chess: Chess, square: Square, color: "w" | "b"): Square[] {
  if (typeof (chess as unknown as { attackers?: (sq: Square, c: string) => Square[] }).attackers === "function") {
    return (chess as unknown as { attackers: (sq: Square, c: string) => Square[] }).attackers(square, color);
  }

  const attackers: Square[] = [];
  const fenParts = chess.fen().split(" ");
  fenParts[1] = color;
  try {
    const temp = new Chess(fenParts.join(" "));
    const moves = temp.moves({ verbose: true });
    for (const m of moves) {
      if (m.to === square && !attackers.includes(m.from)) {
        attackers.push(m.from);
      }
    }
  } catch {
    // fallback if FEN invalid
  }
  return attackers;
}

/**
 * Evaluates whether a move offers a genuine piece sacrifice:
 * - Excludes King moves and single-pawn gambits.
 * - Requires net material exposed >= 200cp.
 * - Verifies via legal next-ply replies that the opponent can actually capture on `to`
 *   (prevents false positives on checking moves or pinned attackers).
 */
export function detectSacrifice(
  beforeFen: string,
  from: Square,
  to: Square,
  movedPiece: PieceSymbol,
  capturedPiece?: PieceSymbol
): { isSacrifice: boolean; value: number } {
  if (movedPiece === "k" || movedPiece === "p") return { isSacrifice: false, value: 0 };

  const beforeChess = new Chess(beforeFen);
  const moverColor = beforeChess.turn();

  const movedVal = PIECE_VALUES[movedPiece] ?? 0;
  const capturedVal = capturedPiece ? (PIECE_VALUES[capturedPiece] ?? 0) : 0;
  const netRisk = movedVal - capturedVal;
  if (netRisk < 200) return { isSacrifice: false, value: 0 };

  let afterChess: Chess;
  try {
    afterChess = new Chess(beforeFen);
    const played = afterChess.move({ from, to, promotion: "q" });
    if (!played) return { isSacrifice: false, value: 0 };
  } catch {
    return { isSacrifice: false, value: 0 };
  }

  // Must be legally capturable on the very next ply
  const legalCapturesOnTo = afterChess.moves({ verbose: true }).filter((r) => r.to === to);
  if (legalCapturesOnTo.length === 0) return { isSacrifice: false, value: 0 };

  const friendlyDefenders = getAttackers(afterChess, to, moverColor);

  for (const cap of legalCapturesOnTo) {
    const atkVal = PIECE_VALUES[cap.piece] ?? 0;
    if (atkVal < netRisk) {
      return { isSacrifice: true, value: netRisk };
    }
    if (friendlyDefenders.length === 0 && movedVal > capturedVal + 150) {
      return { isSacrifice: true, value: netRisk };
    }
  }

  return { isSacrifice: false, value: 0 };
}

/**
 * Extracts tactical and positional features for move classification.
 */
export function extractMoveFeatures(
  beforeFen: string,
  move: { from: string; to: string; piece?: string; captured?: string },
  prevMove?: { to: string; piece?: string; captured?: string } | null
): MoveFeatures {
  const chess = new Chess(beforeFen);
  const legalMoves = chess.moves({ verbose: true });
  const isForced = legalMoves.length === 1;

  const fromSq = move.from as Square;
  const toSq = move.to as Square;

  const movedPiece = (move.piece?.toLowerCase() as PieceSymbol) ?? (chess.get(fromSq)?.type ?? "p");
  const capturedPiece = (move.captured?.toLowerCase() as PieceSymbol) ?? (chess.get(toSq)?.type);
  const isCapture = !!capturedPiece;

  let isCheck = false;
  let isCheckmate = false;
  try {
    const next = new Chess(beforeFen);
    next.move({ from: fromSq, to: toSq, promotion: "q" });
    isCheck = next.inCheck();
    isCheckmate = next.isCheckmate();
  } catch {
    // ignore
  }

  const { isSacrifice, value: sacVal } = detectSacrifice(beforeFen, fromSq, toSq, movedPiece, capturedPiece);

  let isHangingCapture = false;
  if (isCapture && capturedPiece) {
    const enemyColor = chess.turn() === "w" ? "b" : "w";
    const defenders = getAttackers(chess, toSq, enemyColor);
    isHangingCapture = defenders.length === 0;
  }

  const prevCapturedSym = prevMove?.captured?.toLowerCase() as PieceSymbol | undefined;
  const isObviousRecapture =
    !!prevMove &&
    !!prevCapturedSym &&
    !!capturedPiece &&
    prevMove.to === move.to &&
    (PIECE_VALUES[capturedPiece] ?? 0) >= (PIECE_VALUES[prevCapturedSym] ?? 0) - 50;

  return {
    isCheck,
    isCheckmate,
    isForced,
    isCapture,
    capturedPiece,
    movedPiece,
    isSacrifice,
    sacrificedPieceValue: isSacrifice ? sacVal : undefined,
    isHangingCapture,
    isObviousRecapture,
  };
}
