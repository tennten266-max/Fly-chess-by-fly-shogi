/** UCI protocol parsing helpers (pure, unit-tested). */

export interface RawScore {
  /** "cp" centipawns or "mate" in moves, from the side to move's perspective. */
  type: "cp" | "mate";
  value: number;
  bound?: "lower" | "upper";
}

export interface InfoLine {
  depth: number;
  seldepth?: number;
  multipv: number;
  score: RawScore;
  nodes?: number;
  nps?: number;
  timeMs?: number;
  pv: string[];
}

/** Evaluation from White's point of view. */
export type Eval = { kind: "cp"; cp: number } | { kind: "mate"; moves: number; winner: "w" | "b" };

/** Parses an `info ...` line. Returns null for lines without a score (e.g. currmove/string). */
export function parseInfo(line: string): InfoLine | null {
  if (!line.startsWith("info ")) return null;
  const t = line.trim().split(/\s+/);
  let depth: number | undefined;
  let seldepth: number | undefined;
  let multipv = 1;
  let score: RawScore | undefined;
  let nodes: number | undefined;
  let nps: number | undefined;
  let timeMs: number | undefined;
  let pv: string[] = [];
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case "depth":
        depth = Number(t[++i]);
        break;
      case "seldepth":
        seldepth = Number(t[++i]);
        break;
      case "multipv":
        multipv = Number(t[++i]);
        break;
      case "nodes":
        nodes = Number(t[++i]);
        break;
      case "nps":
        nps = Number(t[++i]);
        break;
      case "time":
        timeMs = Number(t[++i]);
        break;
      case "score": {
        const type = t[++i] as "cp" | "mate";
        const value = Number(t[++i]);
        score = { type, value };
        if (t[i + 1] === "lowerbound") {
          score.bound = "lower";
          i++;
        } else if (t[i + 1] === "upperbound") {
          score.bound = "upper";
          i++;
        }
        break;
      }
      case "pv":
        pv = t.slice(i + 1);
        i = t.length;
        break;
      case "string":
        return null;
      default:
        break;
    }
  }
  if (depth === undefined || !score) return null;
  return { depth, seldepth, multipv, score, nodes, nps, timeMs, pv };
}

export function parseBestMove(line: string): { best: string | null; ponder?: string } | null {
  if (!line.startsWith("bestmove")) return null;
  const t = line.trim().split(/\s+/);
  const best = t[1] && t[1] !== "(none)" && t[1] !== "0000" ? t[1] : null;
  const pi = t.indexOf("ponder");
  return { best, ponder: pi > 0 ? t[pi + 1] : undefined };
}

/** Converts a side-to-move score into a White-perspective Eval. */
export function toWhiteEval(score: RawScore, turn: "w" | "b"): Eval {
  const sign = turn === "w" ? 1 : -1;
  if (score.type === "cp") return { kind: "cp", cp: score.value * sign };
  // mate N > 0: side to move mates; mate 0 / negative: side to move gets mated.
  const stmWins = score.value > 0;
  const winner: "w" | "b" = stmWins ? turn : turn === "w" ? "b" : "w";
  return { kind: "mate", moves: Math.abs(score.value), winner };
}

/** Numeric value for sorting/plotting: mates map to ±(100000 - moves). */
export function evalToNumber(e: Eval): number {
  if (e.kind === "cp") return e.cp;
  const v = 100000 - e.moves;
  return e.winner === "w" ? v : -v;
}

/** Text such as "+0.45", "-1.20", "M3", "-M2", or "1-0" for a finished mate. */
export function formatEval(e: Eval, opts: { signed?: boolean } = {}): string {
  if (e.kind === "mate") {
    if (e.moves === 0) return e.winner === "w" ? "1-0" : "0-1";
    return `${e.winner === "b" ? "-" : ""}M${e.moves}`;
  }
  const v = e.cp / 100;
  const s = Math.abs(v).toFixed(2);
  if (Math.abs(v) < 0.005) return "0.00";
  return v > 0 ? `${opts.signed === false ? "" : "+"}${s}` : `-${s}`;
}

/** Compact eval for the evaluation bar: "0.4", "12", "M3". */
export function formatEvalShort(e: Eval): string {
  if (e.kind === "mate") return e.moves === 0 ? "#" : `M${e.moves}`;
  const v = Math.abs(e.cp / 100);
  return v >= 10 ? v.toFixed(0) : v.toFixed(1);
}

export function fenTurn(fen: string): "w" | "b" {
  return (fen.split(" ")[1] ?? "w") as "w" | "b";
}

/** Position identity for caching (placement, turn, castling, en-passant). */
export function fenKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}
