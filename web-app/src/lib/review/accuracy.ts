import type { ClassificationKind, MoveReview } from "./classification";
import { REVIEW_CONFIG } from "./config";

export interface PlayerStats {
  accuracy: number; // 0..100
  counts: Record<ClassificationKind, number>;
  totalMoves: number;
  /** Average centipawn loss across non-book, non-forced moves. */
  acpl?: number;
}

export interface GameReviewReport {
  white: PlayerStats;
  black: PlayerStats;
  moves: MoveReview[];
}

/**
 * Calculates a single move's accuracy (0..100) from its expected-point / accuracy loss.
 * Uses a sublinear + linear grading penalty (`100 - A * loss^P - B * loss`) so bursty
 * human games are not artificially inflated to 85–95% via Jensen's inequality.
 */
export function moveAccuracy(loss: number, isBook = false, isForced = false): number {
  if (isBook || isForced) return 100;
  if (loss <= 0) return 100;
  const A = REVIEW_CONFIG.accuracy;
  const raw = 100 - A.scaleA * Math.pow(loss, A.powerP) - A.linearB * loss;
  return Math.max(0, Math.min(100, raw));
}

const EMPTY_COUNTS: Record<ClassificationKind, number> = {
  brilliant: 0,
  great: 0,
  best: 0,
  excellent: 0,
  good: 0,
  book: 0,
  forced: 0,
  inaccuracy: 0,
  mistake: 0,
  miss: 0,
  blunder: 0,
};

function computeSideStats(sideMoves: MoveReview[]): PlayerStats {
  const counts: Record<ClassificationKind, number> = { ...EMPTY_COUNTS };
  const A = REVIEW_CONFIG.accuracy;

  let weightedSum = 0;
  let weightTotal = 0;
  let cplSum = 0;
  let cplCount = 0;

  for (const m of sideMoves) {
    counts[m.classification]++;
    const isBook = m.classification === "book";
    const isForced = m.classification === "forced";
    if (isBook || isForced) continue;

    const loss = m.accuracyLoss ?? m.effectiveLoss ?? m.winDrop;
    const acc = moveAccuracy(loss, false, false);

    // Symmetric stake weight: full 1.0 weight whenever EITHER pre-move OR post-move win% is
    // within competitive territory [14%, 86%] (so blundering a won endgame into stalemate
    // 100% -> 50% gets full 1.0 weight, while pure garbage-time 98% -> 97% or 2% -> 1% gets 0.14).
    const compBefore = m.winBefore >= A.competitiveWinMin && m.winBefore <= A.competitiveWinMax;
    const compAfter = m.winAfter >= A.competitiveWinMin && m.winAfter <= A.competitiveWinMax;
    const weight = compBefore || compAfter ? 1.0 : A.decidedWeight;

    weightedSum += acc * weight;
    weightTotal += weight;

    cplSum += m.cpl ?? 0;
    cplCount++;
  }

  const accuracy =
    weightTotal > 0
      ? Math.round(Math.max(0, Math.min(100, weightedSum / weightTotal)) * 10) / 10
      : 100;

  const acpl = cplCount > 0 ? Math.round((cplSum / cplCount) * 10) / 10 : 0;

  return {
    accuracy,
    counts,
    totalMoves: sideMoves.length,
    acpl,
  };
}

/**
 * Aggregates a list of classified moves into player statistics (accuracy %, classification counts, ACPL).
 */
export function generateGameReport(moves: MoveReview[]): GameReviewReport {
  const whiteMoves = moves.filter((m) => m.color === "w");
  const blackMoves = moves.filter((m) => m.color === "b");

  return {
    white: computeSideStats(whiteMoves),
    black: computeSideStats(blackMoves),
    moves,
  };
}
