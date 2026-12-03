import { Chess, type Square } from "chess.js";

export interface PvMove {
  uci: string;
  san: string;
  /** "12." for white moves, "12..." for a black first move, "" otherwise. */
  prefix: string;
}

/** Converts a UCI principal variation into SAN with move-number prefixes. Stops at the first illegal move. */
export function pvToSan(fen: string, pv: string[], max = 14): PvMove[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  const out: PvMove[] = [];
  let moveNo = Number(fen.split(" ")[5] ?? 1) || 1;
  for (let i = 0; i < pv.length && i < max; i++) {
    const u = pv[i];
    const turn = chess.turn();
    let san: string;
    try {
      san = chess.move({ from: u.slice(0, 2) as Square, to: u.slice(2, 4) as Square, promotion: u[4] }).san;
    } catch {
      break;
    }
    const prefix = turn === "w" ? `${moveNo}.` : i === 0 ? `${moveNo}...` : "";
    out.push({ uci: u, san, prefix });
    if (turn === "b") moveNo++;
  }
  return out;
}

/** SAN of a single UCI move in a position, or null if illegal. */
export function uciToSan(fen: string, uci: string): string | null {
  return pvToSan(fen, [uci], 1)[0]?.san ?? null;
}
