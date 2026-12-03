import { Chess } from "chess.js";
import type { GameTree } from "@/lib/chess/game-tree";
import type { AnalysisResult } from "@/lib/engine/stockfish";
import { fenKey } from "@/lib/engine/uci";
import { isBookMove } from "./book";
import { REVIEW_CONFIG } from "./config";

/**
 * How much engine work a main-line position needs for the game review.
 *  - "deep":    full-depth MultiPV search (needed to classify a move played from/into it)
 *  - "shallow": cheap search, only used for the eval graph / bar (book territory)
 *  - "forced":  exactly one legal move → no search; the eval is copied from the next position
 *  - "terminal": mate / stalemate / insufficient material → no search
 */
export type PositionMode = "deep" | "shallow" | "forced" | "terminal";

export interface PlannedPosition {
  fen: string;
  key: string;
  /** Index in the main line (0 = start position). */
  ply: number;
  mode: PositionMode;
  /** For "forced": the only legal move (UCI). */
  forcedUci?: string;
  /** For "forced": key of the following position whose result is reused. */
  nextKey?: string;
}

export const SHALLOW_DEPTH = REVIEW_CONFIG.engine.shallowBookDepth;

const RANK: Record<PositionMode, number> = { terminal: 4, deep: 3, forced: 2, shallow: 1 };

export function planReview(tree: GameTree): PlannedPosition[] {
  const ids = tree.mainline;
  const n = ids.length - 1; // number of moves
  const fens = ids.map((id) => tree.nodes[id].fen);
  const sans: string[] = [];
  const book: boolean[] = [false];
  for (let k = 1; k <= n; k++) {
    sans.push(tree.nodes[ids[k]].move?.san ?? "");
    book.push(isBookMove(sans, k - 1));
  }

  const legal: { count: number; only?: string; terminal: boolean }[] = fens.map((fen) => {
    try {
      const c = new Chess(fen);
      const moves = c.moves({ verbose: true });
      const terminal = c.isCheckmate() || c.isStalemate() || c.isInsufficientMaterial();
      return { count: moves.length, only: moves.length === 1 ? moves[0].lan : undefined, terminal };
    } catch {
      return { count: 0, terminal: false };
    }
  });

  // move k (1..n) is played from position k-1 into position k
  const moveNeedsEngine = (k: number) => k >= 1 && k <= n && !book[k] && legal[k - 1].count !== 1;

  const out = new Map<string, PlannedPosition>();
  for (let j = 0; j <= n; j++) {
    const fen = fens[j];
    const key = fenKey(fen);
    let p: PlannedPosition;
    if (legal[j].terminal) p = { fen, key, ply: j, mode: "terminal" };
    else if (legal[j].count === 1 && j < n) {
      p = { fen, key, ply: j, mode: "forced", forcedUci: legal[j].only, nextKey: fenKey(fens[j + 1]) };
    } else if (moveNeedsEngine(j) || moveNeedsEngine(j + 1) || j === n) p = { fen, key, ply: j, mode: "deep" };
    else p = { fen, key, ply: j, mode: "shallow" };

    const prev = out.get(key);
    if (!prev || RANK[p.mode] > RANK[prev.mode]) out.set(key, p);
  }
  return [...out.values()].sort((a, b) => a.ply - b.ply);
}

/** Builds the result of a forced position from the result of the position after the only move. */
export function forcedResult(fen: string, onlyUci: string, next: AnalysisResult): AnalysisResult {
  const top = next.lines[0];
  return {
    fen,
    depth: next.depth,
    bestMove: onlyUci,
    lines: top ? [{ ...top, multipv: 1, pv: [onlyUci, ...top.pv] }] : [],
  };
}
