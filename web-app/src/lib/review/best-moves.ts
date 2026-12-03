import type { AnalysisResult, EngineLine } from "@/lib/engine/stockfish";
import type { Eval } from "@/lib/engine/uci";
import { winPercentFor } from "./win";

/**
 * Maximum mover-perspective centipawn and win-percentage gap for treating an alternative
 * MultiPV line as an equivalent best move in UI display (arrows & recommended move list).
 * Empirically calibrated against deeper reference search (Depth 16): 1–5 cp lies within
 * search noise (55.7% tie/beat #1 at D16, 5.7% false-positive rate), whereas >= 6 cp doubles
 * the false-positive rate.
 */
export const DISPLAY_BEST_MAX_CP_GAP = 5;
export const DISPLAY_BEST_MAX_WIN_GAP = 0.5;

/** Exact evaluation equality (same centipawns, or a forced mate for the same side in the same number of moves). */
export function sameEval(a: Eval, b: Eval): boolean {
  if (a.kind === "cp" && b.kind === "cp") return a.cp === b.cp;
  if (a.kind === "mate" && b.kind === "mate") return a.winner === b.winner && a.moves === b.moves;
  return false;
}

/**
 * True when `line` is an exact root tie with `top` (same completed depth and identical
 * evaluation). Used by the move classifier (`classification.ts`) for Best (★) detection so
 * Chess.com accuracy/classification calibration remains strictly unchanged.
 */
export function isEquivalentBestLine(line: EngineLine | undefined, top: EngineLine | undefined): boolean {
  if (!line || !top || line.pv.length === 0 || top.pv.length === 0) return false;
  if (line === top || line.pv[0] === top.pv[0]) return true;
  return line.depth === top.depth && sameEval(line.eval, top.eval);
}

/**
 * True when `line` should be displayed alongside `top` as an equivalent best move in the UI
 * (board arrows and recommended move list):
 * - same completed depth
 * - forced mates require exact match (same winner and mate distance)
 * - centipawn evaluations allow a small noise margin (`<= 5 cp` and `<= 0.5%` Win% from the
 *   side-to-move's perspective)
 */
export function isDisplayEquivalentBestLine(
  line: EngineLine | undefined,
  top: EngineLine | undefined,
  turn: "w" | "b" = "w",
): boolean {
  if (!line || !top || line.pv.length === 0 || top.pv.length === 0) return false;
  if (line === top || line.pv[0] === top.pv[0]) return true;
  if (line.depth !== top.depth) return false;
  if (top.eval.kind === "mate" || line.eval.kind === "mate") {
    return sameEval(line.eval, top.eval);
  }
  const topCp = turn === "w" ? top.eval.cp : -top.eval.cp;
  const lineCp = turn === "w" ? line.eval.cp : -line.eval.cp;
  const cpGap = topCp - lineCp;
  if (cpGap > DISPLAY_BEST_MAX_CP_GAP) return false;
  const winGap = winPercentFor(top.eval, turn) - winPercentFor(line.eval, turn);
  return winGap <= DISPLAY_BEST_MAX_WIN_GAP;
}

/**
 * Lines that should be presented to the user as recommended moves: the engine's best move,
 * plus any other line at the same depth that is practically equivalent to it (exact mate
 * match, or within `<= 5 cp` and `<= 0.5%` Win%). The internal MultiPV analysis and move
 * classification criteria are untouched.
 */
export function equivalentBestLines(result: AnalysisResult | null | undefined): EngineLine[] {
  const lines = result?.lines ?? [];
  const top = lines[0];
  if (!top || top.pv.length === 0) return [];
  const turn: "w" | "b" = result?.fen.split(" ")[1] === "b" ? "b" : "w";
  const seen = new Set<string>();
  const out: EngineLine[] = [];
  for (const l of lines) {
    if (!isDisplayEquivalentBestLine(l, top, turn)) continue;
    const u = l.pv[0];
    if (seen.has(u)) continue;
    seen.add(u);
    out.push(l);
  }
  return out;
}
