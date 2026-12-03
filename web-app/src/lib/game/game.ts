/**
 * Pure game logic for Human vs Fly Chess (SNN). No React, no network, no engine.
 * Chess rules come from chess.js; this module only decides whose turn it is,
 * validates moves and detects the end of the game.
 */
import { Chess } from "chess.js";

export type Color = "w" | "b";
export type Mover = "human" | "fly";

export type EndReason =
  | "checkmate"
  | "stalemate"
  | "threefold"
  | "insufficient"
  | "fifty"
  | "resign";

export type GameStatus =
  | { kind: "playing" }
  | { kind: "over"; reason: EndReason; winner: Color | null; result: "1-0" | "0-1" | "1/2-1/2" };

export interface MoveRecord {
  uci: string;
  san: string;
  from: string;
  to: string;
  color: Color;
  by: Mover;
  promotion?: string;
  isCapture: boolean;
  isCheck: boolean;
  isCheckmate: boolean;
  isCastle: boolean;
}

export interface GameState {
  /** Monotonic id; async work tagged with an older id must be discarded. */
  id: number;
  humanColor: Color;
  moves: MoveRecord[];
  fen: string;
  status: GameStatus;
}

export const START_FEN = new Chess().fen();

/** Randomly assigns colours once, at game creation (50% human = White). */
export function newGame(id: number, rng: () => number = Math.random): GameState {
  return {
    id,
    humanColor: rng() < 0.5 ? "w" : "b",
    moves: [],
    fen: START_FEN,
    status: { kind: "playing" },
  };
}

export const flyColor = (g: GameState): Color => (g.humanColor === "w" ? "b" : "w");
export const sideToMove = (g: GameState): Color => (g.fen.split(" ")[1] as Color) ?? "w";
export const isOver = (g: GameState) => g.status.kind === "over";
export const isHumanTurn = (g: GameState) => !isOver(g) && sideToMove(g) === g.humanColor;
export const isFlyTurn = (g: GameState) => !isOver(g) && sideToMove(g) === flyColor(g);

/** Rebuilds a chess.js instance from the full move list so repetition history is exact. */
export function replay(moves: readonly string[]): Chess {
  const chess = new Chess();
  for (const uci of moves) {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  }
  return chess;
}

export function detectEnd(chess: Chess): GameStatus {
  const loser = chess.turn();
  const winner: Color = loser === "w" ? "b" : "w";
  if (chess.isCheckmate()) {
    return { kind: "over", reason: "checkmate", winner, result: winner === "w" ? "1-0" : "0-1" };
  }
  if (chess.isStalemate()) return { kind: "over", reason: "stalemate", winner: null, result: "1/2-1/2" };
  if (chess.isThreefoldRepetition()) return { kind: "over", reason: "threefold", winner: null, result: "1/2-1/2" };
  if (chess.isInsufficientMaterial()) return { kind: "over", reason: "insufficient", winner: null, result: "1/2-1/2" };
  if (chess.isDrawByFiftyMoves()) return { kind: "over", reason: "fifty", winner: null, result: "1/2-1/2" };
  return { kind: "playing" };
}

export type ApplyResult = { ok: true; state: GameState; move: MoveRecord } | { ok: false; error: string };

/**
 * Applies a UCI move for `by`. Rejects moves after the game ended, moves out of turn,
 * and illegal moves (the SNN readout only scores legal moves, but this is re-checked here).
 */
export function applyMove(state: GameState, uci: string, by: Mover): ApplyResult {
  if (isOver(state)) return { ok: false, error: "対局は終了しています" };
  const turn = sideToMove(state);
  const expected = by === "human" ? state.humanColor : flyColor(state);
  if (turn !== expected) return { ok: false, error: `${by === "human" ? "人間" : "Fly Chess"}の手番ではありません` };
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return { ok: false, error: `不正な UCI 形式: ${uci}` };

  const chess = replay(state.moves.map((m) => m.uci));
  let m;
  try {
    m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return { ok: false, error: `非合法手: ${uci}` };
  }
  const move: MoveRecord = {
    uci: `${m.from}${m.to}${m.promotion ?? ""}`,
    san: m.san,
    from: m.from,
    to: m.to,
    color: m.color,
    by,
    promotion: m.promotion,
    isCapture: m.isCapture() || m.isEnPassant(),
    isCheck: m.san.includes("+") || m.san.includes("#"),
    isCheckmate: m.san.includes("#"),
    isCastle: m.isKingsideCastle() || m.isQueensideCastle(),
  };
  return {
    ok: true,
    move,
    state: { ...state, moves: [...state.moves, move], fen: chess.fen(), status: detectEnd(chess) },
  };
}

/** The resigning side loses. */
export function resign(state: GameState, who: Color): GameState {
  if (isOver(state)) return state;
  const winner: Color = who === "w" ? "b" : "w";
  return { ...state, status: { kind: "over", reason: "resign", winner, result: winner === "w" ? "1-0" : "0-1" } };
}

const REASON_JA: Record<EndReason, string> = {
  checkmate: "チェックメイト",
  stalemate: "ステイルメイト",
  threefold: "3回同一局面",
  insufficient: "駒不足",
  fifty: "50手ルール",
  resign: "投了",
};

export function describeResult(state: GameState): string | null {
  if (state.status.kind !== "over") return null;
  const { winner, reason } = state.status;
  if (winner === null) return `引き分け（${REASON_JA[reason]}）`;
  const who = winner === state.humanColor ? "あなたの勝ち" : "Fly Chess の勝ち";
  return `${who}（${REASON_JA[reason]}）`;
}
