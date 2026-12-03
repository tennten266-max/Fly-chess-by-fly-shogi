import { Chess } from "chess.js";
import type { AnalysisResult } from "@/lib/engine/stockfish";
import { fenKey, type Eval } from "@/lib/engine/uci";
import { sansTo, type GameTree } from "@/lib/chess/game-tree";
import { reviewWinPercentFromCp } from "./win";
import { isBookMove } from "./book";
import { isEquivalentBestLine } from "./best-moves";
import { REVIEW_CONFIG } from "./config";
import { extractMoveFeatures, type MoveFeatures } from "./features";
import { generateGameReport, type GameReviewReport } from "./accuracy";
import { CLASSIFICATION_META, type Classification } from "./types";

export type ClassificationKind = Classification;

export interface ClassificationMeta {
  kind: ClassificationKind;
  label: string;
  glyph: string;
  color: string;
  badgeBg: string;
  description: string;
}

const CLASSIFICATION_BASE: Record<ClassificationKind, ClassificationMeta> = {
  brilliant: {
    kind: "brilliant",
    label: "素晴らしい手",
    glyph: "!!",
    color: "#26c2a3",
    badgeBg: "#1baca6",
    description: "駒を犠牲にして決定的な優勢を維持または獲得した手",
  },
  great: {
    kind: "great",
    label: "好手",
    glyph: "!",
    color: "#5c8bb0",
    badgeBg: "#457b9d",
    description: "局面を維持または逆転する唯一の勝ち手",
  },
  best: {
    kind: "best",
    label: "最善手",
    glyph: "★",
    color: "#81b64c",
    badgeBg: "#81b64c",
    description: "エンジンが推奨する一番評価の高い手",
  },
  excellent: {
    kind: "excellent",
    label: "優良手",
    glyph: "✓+",
    color: "#97c459",
    badgeBg: "#97c459",
    description: "最善手に匹敵する非常に強力な手",
  },
  good: {
    kind: "good",
    label: "良好手",
    glyph: "✓",
    color: "#a4b574",
    badgeBg: "#a4b574",
    description: "局面の評価を維持する堅実な手",
  },
  book: {
    kind: "book",
    label: "定跡手",
    glyph: "📖",
    color: "#d5a47d",
    badgeBg: "#b58863",
    description: "広く研究されている定跡通りの手",
  },
  forced: {
    kind: "forced",
    label: "強制手",
    glyph: "□",
    color: "#999999",
    badgeBg: "#777777",
    description: "合法手が1つしかない状況での手",
  },
  inaccuracy: {
    kind: "inaccuracy",
    label: "疑問手",
    glyph: "?!",
    color: "#f0c15c",
    badgeBg: "#e69d00",
    description: "少しだけ評価を落とした手",
  },
  mistake: {
    kind: "mistake",
    label: "悪手",
    glyph: "?",
    color: "#e58f2a",
    badgeBg: "#e58f2a",
    description: "優勢を手放すか形勢を悪化させた手",
  },
  miss: {
    kind: "miss",
    label: "見逃し",
    glyph: "✕",
    color: "#eb5757",
    badgeBg: "#d9383a",
    description: "相手のミスを咎める勝ち筋や戦術を見逃した手",
  },
  blunder: {
    kind: "blunder",
    label: "大悪手",
    glyph: "??",
    color: "#fa412d",
    badgeBg: "#ca3431",
    description: "形勢を決定的に失う深刻な失着",
  },
};

/** Public table: descriptions from above, label/colour from the shared CLASSIFICATION_META. */
export const CLASSIFICATIONS: Record<ClassificationKind, ClassificationMeta> = Object.fromEntries(
  (Object.keys(CLASSIFICATION_BASE) as ClassificationKind[]).map((k) => [
    k,
    {
      ...CLASSIFICATION_BASE[k],
      label: CLASSIFICATION_META[k].labelJa,
      color: CLASSIFICATION_META[k].color,
      badgeBg: CLASSIFICATION_META[k].color,
    },
  ]),
) as Record<ClassificationKind, ClassificationMeta>;

export interface MoveReview {
  nodeId: string;
  san: string;
  uci: string;
  color: "w" | "b";
  classification: ClassificationKind;
  evalBefore?: Eval;
  evalAfter?: Eval;
  bestUci?: string;
  bestSan?: string;
  winBefore: number; // mover perspective 0..100
  winAfter: number;  // mover perspective 0..100
  winDrop: number;   // winBefore - winAfter (positive = lost win prob)
  /** Clamped centipawn loss from mover's perspective (>= 0). */
  cpl?: number;
  /** Hybrid expected-point + tension-damped CPL loss used for classification & ELO. */
  effectiveLoss?: number;
  /** Expected-point loss metric used for per-move & game accuracy. */
  accuracyLoss?: number;
  features: MoveFeatures;
  explanation: string;
}

export interface MoveLossMetrics {
  winBest: number;
  winAfter: number;
  winDrop: number;
  cpl: number;
  effectiveLoss: number;
  accuracyLoss: number;
  missedMate: boolean;
  allowedMate: boolean;
}

function evalToCp(e?: Eval): number {
  if (!e) return 0;
  if (e.kind === "cp") return e.cp;
  return e.winner === "w" ? 10000 - e.moves * 10 : -10000 + e.moves * 10;
}

/** Signed centipawn evaluation from `mover`'s perspective. */
export function moverCp(e: Eval | undefined, mover: "w" | "b"): number {
  if (!e) return 0;
  const w = evalToCp(e);
  return mover === "w" ? w : -w;
}

/** Expected win percentage (0..100) from `mover`'s perspective. */
export function moverWinPct(e: Eval | undefined, mover: "w" | "b"): number {
  if (!e) return 50;
  if (e.kind === "mate") return e.winner === mover ? 100 : 0;
  return reviewWinPercentFromCp(moverCp(e, mover));
}

/**
 * Computes centipawn loss, expected-points loss, mate-transition penalties, and
 * position-tension-damped loss metrics from the mover's perspective.
 */
export function computeMoveMetrics(
  bestEval: Eval | undefined,
  playedEval: Eval | undefined,
  mover: "w" | "b",
  isEngineBest: boolean
): MoveLossMetrics {
  const winBest = moverWinPct(bestEval, mover);
  const winAfter = playedEval ? moverWinPct(playedEval, mover) : winBest;

  if (isEngineBest || !bestEval || !playedEval) {
    return {
      winBest,
      winAfter: winBest,
      winDrop: 0,
      cpl: 0,
      effectiveLoss: 0,
      accuracyLoss: 0,
      missedMate: false,
      allowedMate: false,
    };
  }

  const winDrop = Math.max(0, winBest - winAfter);
  const bestIsMoverMate = bestEval.kind === "mate" && bestEval.winner === mover;
  const playedIsMoverMate = playedEval.kind === "mate" && playedEval.winner === mover;
  const bestIsEnemyMate = bestEval.kind === "mate" && bestEval.winner !== mover;
  const playedIsEnemyMate = playedEval.kind === "mate" && playedEval.winner !== mover;
  const C = REVIEW_CONFIG.classification;
  const W = REVIEW_CONFIG.winModel;

  // Case A: Mover keeps forced mate, but takes a slower path
  if (bestIsMoverMate && playedIsMoverMate) {
    const extraMoves = Math.max(0, playedEval.moves - bestEval.moves);
    const loss = Math.min(C.slowerMateMaxLoss, extraMoves * C.slowerMateStepLoss);
    return {
      winBest,
      winAfter,
      winDrop,
      cpl: extraMoves * 10,
      effectiveLoss: loss,
      accuracyLoss: loss * 0.4,
      missedMate: false,
      allowedMate: false,
    };
  }

  // Case B: Mover had a forced checkmate and threw it away into a non-mate position
  if (bestIsMoverMate && !playedIsMoverMate) {
    const cpAfter = moverCp(playedEval, mover);
    const loss = cpAfter >= 400 ? 12.0 : cpAfter >= 150 ? 18.0 : 32.0;
    return {
      winBest,
      winAfter,
      winDrop,
      cpl: Math.max(250, 900 - Math.min(800, cpAfter)),
      effectiveLoss: Math.max(winDrop, loss),
      accuracyLoss: Math.max(winDrop, loss),
      missedMate: true,
      allowedMate: false,
    };
  }

  // Case C: Mover is already getting force-mated and chooses a faster self-mate
  if (bestIsEnemyMate && playedIsEnemyMate) {
    const fasterLoss = Math.max(0, bestEval.moves - playedEval.moves);
    const loss = Math.min(C.fasterMatedMaxLoss, fasterLoss * C.fasterMatedStepLoss);
    return {
      winBest,
      winAfter,
      winDrop,
      cpl: fasterLoss * 10,
      effectiveLoss: loss,
      accuracyLoss: loss * 0.4,
      missedMate: false,
      allowedMate: false,
    };
  }

  // Case D: Non-mate defensive resource existed, but mover stepped into forced mate
  if (!bestIsEnemyMate && playedIsEnemyMate) {
    const cpBest = moverCp(bestEval, mover);
    const loss = cpBest > -350 ? 26.0 : cpBest > -750 ? 13.5 : 1.5;
    return {
      winBest,
      winAfter,
      winDrop,
      cpl: Math.max(120, cpBest + 900),
      effectiveLoss: Math.max(winDrop, loss),
      accuracyLoss: Math.max(winDrop, loss),
      missedMate: false,
      allowedMate: playedEval.moves <= 9 && cpBest > -750,
    };
  }

  // Standard centipawn comparison
  const cpBestRaw = moverCp(bestEval, mover);
  const cpAfterRaw = moverCp(playedEval, mover);
  const cpl = Math.max(
    0,
    Math.min(W.maxCplClampCp, cpBestRaw) - Math.max(-W.maxCplClampCp, cpAfterRaw)
  );

  const clampedBest = Math.max(-W.maxTensionClampCp, Math.min(W.maxTensionClampCp, cpBestRaw));
  const clampedAfter = Math.max(-W.maxTensionClampCp, Math.min(W.maxTensionClampCp, cpAfterRaw));
  const sameSign = clampedBest * clampedAfter > 0;
  const refCp = sameSign ? Math.min(Math.abs(clampedBest), Math.abs(clampedAfter)) : 0;
  const tension = 1 / (1 + Math.pow(refCp / W.tensionPivotCp, W.tensionExponent));

  const effectiveLoss = Math.max(winDrop, W.cplScaleClassification * cpl * tension);
  const accuracyLoss = Math.max(winDrop, W.cplScaleAccuracy * cpl * tension);

  return {
    winBest,
    winAfter,
    winDrop,
    cpl,
    effectiveLoss,
    accuracyLoss,
    missedMate: false,
    allowedMate: false,
  };
}

/**
 * Classifies a single played move given the position analysis before and after the move.
 */
export function classifyMove(
  beforeFen: string,
  move: { id: string; san: string; uci: string; color: "w" | "b"; from: string; to: string; piece?: string; captured?: string },
  analysisBefore: AnalysisResult | null,
  analysisAfter: AnalysisResult | null,
  allSansUpToThis: string[],
  moveIndex: number,
  playedEvalFromBefore?: Eval,
  prevContext?: { move?: { to: string; piece?: string; captured?: string } | null; opponentEffectiveLoss?: number }
): MoveReview {
  const mover = move.color;
  const features = extractMoveFeatures(beforeFen, move, prevContext?.move ?? null);
  const C = REVIEW_CONFIG.classification;

  const bestLine = analysisBefore?.lines[0];
  const secondLine = analysisBefore?.lines[1];
  const bestUci = bestLine?.pv[0];
  const matchedBeforeLine = analysisBefore?.lines.find((l) => l.pv[0] === move.uci);

  const isTerminalAfter = analysisAfter?.depth === 99;
  const playedEval: Eval | undefined = isTerminalAfter
    ? analysisAfter?.lines[0]?.eval
    : (playedEvalFromBefore ?? matchedBeforeLine?.eval ?? analysisAfter?.lines[0]?.eval);

  // Same criterion as the recommended-move display (see best-moves.ts): the played move is
  // an equally-best line in the same root MultiPV search (identical depth and evaluation).
  const isExactRootTie = isEquivalentBestLine(matchedBeforeLine, bestLine);

  const isEngineBest = (!!bestUci && bestUci === move.uci) || isExactRootTie;
  const metrics = computeMoveMetrics(bestLine?.eval, playedEval, mover, isEngineBest);
  const { winBest, winAfter, winDrop, cpl, effectiveLoss, accuracyLoss, missedMate, allowedMate } = metrics;

  const secondGap = secondLine ? winBest - moverWinPct(secondLine.eval, mover) : 0;
  const opponentEffectiveLoss = prevContext?.opponentEffectiveLoss ?? 0;

  let kind: ClassificationKind = "good";
  let explanation = "";

  // 1. Forced move (only 1 legal move)
  if (features.isForced) {
    kind = "forced";
    explanation = "合法手が1つしかありませんでした。";
  }
  // 2. Opening book move
  else if (isBookMove(allSansUpToThis, moveIndex)) {
    kind = "book";
    explanation = "定跡に基づく指し手です。";
  }
  // 3. Brilliant move (!!) — genuine piece sacrifice in a non-crushing position
  else if (
    features.isSacrifice &&
    !features.isObviousRecapture &&
    winBest < C.brilliantMaxWinBefore &&
    winAfter >= C.brilliantMinWinAfter &&
    (isEngineBest || effectiveLoss <= C.brilliantMaxLoss)
  ) {
    kind = "brilliant";
    explanation = "駒を犠牲にして相手陣を崩す、見事な絶妙手です！";
  }
  // 4. Great move (!) — critical only-move in a tense / tactical moment (not a routine recapture)
  else if (
    isEngineBest &&
    !features.isObviousRecapture &&
    secondLine &&
    winBest >= C.greatMinWinBefore &&
    winBest <= C.greatMaxWinBefore &&
    secondGap >= C.greatMinSecondGap
  ) {
    kind = "great";
    explanation = "形勢を左右する局面で唯一の正解手を見出しました！";
  }
  // 5. Best move (★) — engine #1 move (or exact 0cp tie from the same root MultiPV search)
  else if (isEngineBest) {
    kind = "best";
    explanation = "エンジンの推奨する最善手です。";
  }
  // 6. Missed forced checkmate
  else if (missedMate) {
    if (winAfter >= C.missMateStillWinningMinWinAfter) {
      kind = "miss";
      explanation = "強制チェックメイトの手順を見逃してしまいました。";
    } else {
      kind = "blunder";
      explanation = "強制メイトを逃し、形勢を大きく損ねる大悪手です。";
    }
  }
  // 7. Missed punishment right after opponent's mistake / blunder
  else if (
    opponentEffectiveLoss >= C.missOpponentErrorMin &&
    effectiveLoss >= C.missPunishMinLoss &&
    effectiveLoss <= C.missPunishMaxLoss &&
    winAfter >= C.missPunishMinWinAfter
  ) {
    kind = "miss";
    explanation = "相手のミスを咎める好機を見逃してしまいました。";
  }
  // 8. Blunder (??) — requires real >21% win-probability drop or throwing away a won game
  else if (
    winDrop > C.blunderMinWinDrop ||
    (winBest >= C.blunderSwingWinBefore && winAfter <= C.blunderSwingWinAfter)
  ) {
    kind = "blunder";
    explanation = "形勢を一気に悪化させてしまう大悪手です。";
  }
  // 9. Miss (✕) — missed a clear winning / tactical conversion while remaining playable
  else if (
    winBest >= C.missMinWinBefore &&
    winDrop >= C.missMinWinDrop &&
    winAfter >= C.missMinWinAfter
  ) {
    kind = "miss";
    explanation = "決定的なチャンスや戦術的勝ち筋を見逃してしまいました。";
  }
  // 10. Mistake (?) — >10% effective loss or stepping into forced mate
  else if (effectiveLoss > C.inaccuracyMaxLoss || allowedMate) {
    kind = "mistake";
    explanation = "形勢を明確に損ねてしまう悪手です。";
  }
  // 11. Inaccuracy (?!) — 5%..10% effective loss
  else if (effectiveLoss > C.goodMaxLoss) {
    kind = "inaccuracy";
    explanation = "より良い手順が存在したやや悪手です。";
  }
  // 12. Good move (✓) — 1.35%..5% loss (playable but suboptimal)
  else if (effectiveLoss > C.excellentMaxLoss) {
    kind = "good";
    explanation = "悪くはありませんが、より正確な選択肢がありました。";
  }
  // 13. Excellent move (👍) — near-best alternative (<= 1.35% loss)
  else {
    kind = "excellent";
    explanation = "最善手に匹敵する非常に優れた指し手です。";
  }

  return {
    nodeId: move.id,
    san: move.san,
    uci: move.uci,
    color: mover,
    classification: kind,
    evalBefore: bestLine?.eval,
    evalAfter: analysisAfter?.lines[0]?.eval ?? playedEval,
    bestUci,
    bestSan: resolveBestSan(beforeFen, bestUci),
    winBefore: winBest,
    winAfter,
    winDrop,
    cpl,
    effectiveLoss,
    accuracyLoss,
    features,
    explanation,
  };
}

/** Converts a UCI move on `beforeFen` into SAN notation. */
export function resolveBestSan(beforeFen: string, bestUci?: string): string | undefined {
  if (!bestUci) return undefined;
  try {
    const c = new Chess(beforeFen);
    const from = bestUci.slice(0, 2);
    const to = bestUci.slice(2, 4);
    const promotion = bestUci.length > 4 ? bestUci.slice(4, 5) : undefined;
    const played = c.move({ from, to, promotion });
    return played?.san;
  } catch {
    return undefined;
  }
}

/**
 * Classifies any node in a `GameTree` (mainline or nested variation) given cached position results
 * and an optional direct `searchmoves` evaluation of the played move from the parent position.
 */
export function classifyTreeNode(
  tree: GameTree,
  nodeId: string,
  results: Record<string, AnalysisResult>,
  playedEvalFromBefore?: Eval
): MoveReview | null {
  const node = tree.nodes[nodeId];
  if (!node || !node.move) return null;
  const parentNode = node.parentId ? tree.nodes[node.parentId] : null;
  const beforeFen = parentNode?.fen ?? tree.nodes[tree.rootId].fen;
  const afterFen = node.fen;
  const analysisBefore = results[fenKey(beforeFen)] ?? null;
  const analysisAfter = results[fenKey(afterFen)] ?? null;
  const sans = sansTo(tree, nodeId);
  const uci = node.move.from + node.move.to + (node.move.promotion ?? "");

  return classifyMove(
    beforeFen,
    {
      id: nodeId,
      san: node.move.san,
      uci,
      color: node.move.color,
      from: node.move.from,
      to: node.move.to,
      piece: node.move.piece,
      captured: node.move.captured,
    },
    analysisBefore,
    analysisAfter,
    sans,
    Math.max(0, sans.length - 1),
    playedEvalFromBefore,
    { move: parentNode?.move ?? null }
  );
}

/**
 * Computes full game reviews and report for the entire game tree given analysis results.
 */
export function computeGameReviews(
  tree: GameTree,
  results: Record<string, AnalysisResult>
): GameReviewReport {
  const reviews: MoveReview[] = [];
  const sans: string[] = [];

  for (let i = 1; i < tree.mainline.length; i++) {
    const nodeId = tree.mainline[i];
    const node = tree.nodes[nodeId];
    if (!node || !node.move) continue;

    const parentNode = node.parentId ? tree.nodes[node.parentId] : null;
    const beforeFen = parentNode?.fen ?? tree.nodes[tree.rootId].fen;
    const afterFen = node.fen;

    const analysisBefore = results[fenKey(beforeFen)] ?? null;
    const analysisAfter = results[fenKey(afterFen)] ?? null;

    sans.push(node.move.san);
    const uci = node.move.from + node.move.to + (node.move.promotion ?? "");
    const prevReview = reviews.length > 0 ? reviews[reviews.length - 1] : undefined;

    const review = classifyMove(
      beforeFen,
      {
        id: nodeId,
        san: node.move.san,
        uci,
        color: node.move.color,
        from: node.move.from,
        to: node.move.to,
        piece: node.move.piece,
        captured: node.move.captured,
      },
      analysisBefore,
      analysisAfter,
      sans,
      sans.length - 1,
      undefined,
      {
        move: parentNode?.move ?? null,
        opponentEffectiveLoss: prevReview?.effectiveLoss ?? prevReview?.winDrop ?? 0,
      }
    );

    reviews.push(review);
  }

  return generateGameReport(reviews);
}

/**
 * Rebinds a cached `GameReviewReport` (whose `moves[].nodeId` may come from an earlier
 * `createTree()` call with a different `idCounter`) onto `tree`'s current mainline node IDs.
 *
 * Returns `report` unchanged when all IDs already match, a rebound copy when the mainline
 * SAN sequence matches, or `null` if the report does not match `tree.mainline`.
 */
export function rebindGameReportToTree(
  report: GameReviewReport,
  tree: GameTree
): GameReviewReport | null {
  const mainIds = tree.mainline.slice(1);
  if (report.moves.length !== mainIds.length) return null;

  let changed = false;
  for (let i = 0; i < mainIds.length; i++) {
    const node = tree.nodes[mainIds[i]];
    const rev = report.moves[i];
    if (!node?.move || node.move.san !== rev.san) return null;
    if (rev.nodeId !== mainIds[i]) changed = true;
  }

  if (!changed) return report;
  return {
    ...report,
    moves: report.moves.map((m, i) => ({ ...m, nodeId: mainIds[i] })),
  };
}
