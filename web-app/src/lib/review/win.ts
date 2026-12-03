import type { Eval } from "@/lib/engine/uci";
import { REVIEW_CONFIG } from "./config";

/** Logistic coefficient fitted by Lichess on real games (cp -> expected score). */
const K = 0.00368208;

/** Win probability (0..100) for White given a centipawn score from White's view. */
export function winPercentFromCp(cp: number): number {
  return 50 + 50 * (2 / (1 + Math.exp(-K * cp)) - 1);
}

/** Practical human expected-points probability (0..100) used by Game Review classification & accuracy. */
export function reviewWinPercentFromCp(cp: number): number {
  const k = REVIEW_CONFIG.winModel.logisticSlopeK;
  return 50 + 50 * (2 / (1 + Math.exp(-k * cp)) - 1);
}

/** Win percentage (0..100) for White. Mates are 100 / 0. */
export function winPercent(e: Eval): number {
  if (e.kind === "mate") return e.winner === "w" ? 100 : 0;
  return winPercentFromCp(e.cp);
}

/** Win percentage from the perspective of `color`. */
export function winPercentFor(e: Eval, color: "w" | "b"): number {
  const w = winPercent(e);
  return color === "w" ? w : 100 - w;
}

/** Clamped variant used for accuracy (clamps cp to ±1000 and treats mate as ±1000). */
export function winPercentClamped(e: Eval): number {
  if (e.kind === "mate") return winPercentFromCp(e.winner === "w" ? 1000 : -1000);
  return winPercentFromCp(Math.max(-1000, Math.min(1000, e.cp)));
}
