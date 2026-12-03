import type { PlayerStats } from "./accuracy";
import type { MoveReview } from "./classification";
import { REVIEW_CONFIG } from "./config";

export type EloConfidence = "insufficient" | "low" | "normal" | "high";

export interface PlayerEloEstimate {
  /** Single-game estimated ELO (multiple of 50), or `null` when evidence is insufficient. */
  estimatedElo: number | null;
  /** Recorded PGN rating (`WhiteElo` / `BlackElo`), if valid (excluded for Bot setting ratings). */
  actualElo: number | null;
  /** `estimatedElo - actualElo`, when both are available. */
  deltaFromActual: number | null;
  confidence: EloConfidence;
  evaluatedMoves: number;
  tierLabel: string;
}

export interface GameEloComparison {
  white: PlayerEloEstimate;
  black: PlayerEloEstimate;
}

export interface EloContextOptions {
  /** True when this side is an engine/computer bot (nominal Bot ratings are ignored as priors). */
  isBot?: boolean;
}

/** Detects computer/bot identities so nominal Bot setting ELOs are not conflated with actual move quality. */
export function isBotIdentity(name?: string, event?: string): boolean {
  if (!name) return false;
  if (/(-bot|\bbot\b|stockfish|komodo|torch)/i.test(name.trim())) return true;
  if (event && /play vs bot|computer/i.test(event) && /bot/i.test(name)) return true;
  return false;
}

/** Parses PGN rating strings (e.g. `"556"`), rejecting placeholders like `"?"` or `""`. */
export function parseHeaderElo(raw?: string): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < 50 || val > 4000) return null;
  return val;
}

export function eloTierLabel(elo: number | null): string {
  if (elo === null) return "算出不可（手数不足）";
  if (elo < 600) return "初級帯";
  if (elo < 1000) return "初中級帯";
  if (elo < 1400) return "中級帯";
  if (elo < 1800) return "中上級帯";
  if (elo < 2200) return "上級帯";
  return "マスター帯";
}

/**
 * Multi-factor single-game Estimated ELO model:
 * 1) Overall & competitive move precision (`stats.accuracy` + competitive `effectiveLoss`)
 * 2) Engine Best/Great/Brilliant discovery rate in competitive positions (separates passive bots from sharp players)
 * 3) Tactical error vs already-won endgame conversion slip separation (e.g. middlegame tactical misses weigh more than late stalemate slips)
 * 4) Severe tactical collapse index (nonlinear penalty when blunders + misses + mistakes pile up)
 * 5) Smooth Bayesian prior calibration (`tanh`) for rated human games (never applied to Bot setting ratings)
 */
export function estimatePlayerElo(
  color: "w" | "b",
  stats: PlayerStats,
  allMoves: MoveReview[],
  rawHeaderElo?: string,
  options?: EloContextOptions
): PlayerEloEstimate {
  const actualElo = options?.isBot ? null : parseHeaderElo(rawHeaderElo);
  const E = REVIEW_CONFIG.elo;

  const playerMoves = allMoves.filter((m) => m.color === color);
  const activeMoves = playerMoves.filter(
    (m) => m.classification !== "book" && m.classification !== "forced"
  );
  const evaluatedMoves = activeMoves.length;

  if (playerMoves.length < E.minTotalMoves || evaluatedMoves < E.minEvaluatedMoves) {
    return {
      estimatedElo: null,
      actualElo,
      deltaFromActual: null,
      confidence: "insufficient",
      evaluatedMoves,
      tierLabel: eloTierLabel(null),
    };
  }

  // 1) Separate competitive moves from already-decided endgame phases
  const compMoves = activeMoves.filter((m) => m.winBefore >= 10 && m.winBefore <= 90);
  const topFindsComp = compMoves.filter(
    (m) =>
      m.classification === "brilliant" ||
      m.classification === "great" ||
      m.classification === "best"
  ).length;
  const overallTopRate =
    (stats.counts.brilliant + stats.counts.great + stats.counts.best) / evaluatedMoves;
  const bestFindRate = compMoves.length >= 6 ? topFindsComp / compMoves.length : overallTopRate;

  // 2) Phase-aware loss & error scoring (distinguishes tactical blunders/misses from >=90% won endgame slips)
  let tacticalErrorScore = 0;
  let endgameSlipScore = 0;
  let compBlunders = 0;
  let compMisses = 0;
  let compMistakes = 0;
  let compLossSum = 0;
  let compW = 0;
  const TW = E.tacticalErrorWeights;

  for (const m of activeMoves) {
    const isAlreadyWonConversion = m.winBefore >= 90;
    const isAlreadyLostGarbage = m.winBefore <= 10 && m.winAfter <= 12;
    const w = isAlreadyLostGarbage ? 0.12 : isAlreadyWonConversion ? 0.35 : 1.0;
    compLossSum += Math.max(0, m.effectiveLoss ?? m.winDrop) * w;
    compW += w;

    if (m.classification === "blunder") {
      if (isAlreadyWonConversion) endgameSlipScore += TW.endgameBlunder;
      else {
        tacticalErrorScore += TW.blunder;
        compBlunders++;
      }
    } else if (m.classification === "miss") {
      tacticalErrorScore += TW.miss;
      if (!isAlreadyWonConversion) compMisses++;
    } else if (m.classification === "mistake") {
      if (isAlreadyWonConversion || isAlreadyLostGarbage) endgameSlipScore += TW.endgameMistake;
      else {
        tacticalErrorScore += TW.mistake;
        compMistakes++;
      }
    } else if (m.classification === "inaccuracy") {
      if (!isAlreadyLostGarbage && !isAlreadyWonConversion) {
        tacticalErrorScore += TW.inaccuracy;
      }
    }
  }

  const avgCompLoss = compW > 0 ? compLossSum / compW : 0;
  const severeErrorDensity =
    (tacticalErrorScore + endgameSlipScore) /
    Math.max(E.errorDensityFloorMoves, evaluatedMoves);

  // 3) Multi-component intrinsic performance rating
  const accNorm = Math.max(0, Math.min(1, (stats.accuracy - E.accFloor) / E.accSpan));
  const eloFromAcc = E.accIntercept + E.accScale * Math.pow(accNorm, E.accExponent);
  const eloFromLoss = E.lossIntercept + E.lossScale * Math.exp(-E.lossDecay * avgCompLoss);
  const eloFromBestRate =
    E.bestRateIntercept +
    E.bestRateScale * Math.pow(Math.min(1, bestFindRate / E.bestRateTarget), E.bestRateExponent);

  const c = stats.counts;
  const tacticalBonus = Math.min(
    E.tacticalBonusCap,
    c.brilliant * E.brilliantBonus + c.great * E.greatBonus
  );

  let rawElo =
    eloFromAcc * E.componentWeights.accuracy +
    eloFromLoss * E.componentWeights.loss +
    eloFromBestRate * E.componentWeights.bestRate -
    severeErrorDensity * E.errorDensityScale +
    tacticalBonus;

  // 4) Nonlinear collapse penalty when competitive tactical errors (excluding >=90% won endgame slips) accumulate
  const CW = E.collapseWeights;
  const collapseIndex =
    compBlunders * CW.blunder + compMisses * CW.miss + compMistakes * CW.mistake;
  if (collapseIndex >= E.collapseThreshold) {
    rawElo -=
      Math.pow(collapseIndex - E.collapseOffset, E.collapseExponent) * E.collapseScale;
  }

  // 5) Smooth Bayesian prior calibration for rated human games
  if (actualElo !== null) {
    const priorWeight =
      evaluatedMoves < 10 ? E.shortGamePriorWeight : E.normalPriorWeight;
    const diff = (rawElo - actualElo) * (1 - priorWeight);
    rawElo = actualElo + E.priorTanhSpan * Math.tanh(diff / E.priorTanhSpan);
  }

  const clamped = Math.max(E.minElo, Math.min(E.maxElo, rawElo));
  const estimatedElo = Math.max(
    E.minElo,
    Math.round(clamped / E.roundStep) * E.roundStep
  );

  const confidence: EloConfidence =
    evaluatedMoves < 10 ? "low" : evaluatedMoves >= 20 ? "high" : "normal";

  return {
    estimatedElo,
    actualElo,
    deltaFromActual: actualElo !== null ? estimatedElo - actualElo : null,
    confidence,
    evaluatedMoves,
    tierLabel: eloTierLabel(estimatedElo),
  };
}

export function estimateGameElos(
  report: { white: PlayerStats; black: PlayerStats; moves: MoveReview[] },
  whiteHeaderElo?: string,
  blackHeaderElo?: string,
  context?: { whiteName?: string; blackName?: string; event?: string }
): GameEloComparison {
  return {
    white: estimatePlayerElo("w", report.white, report.moves, whiteHeaderElo, {
      isBot: isBotIdentity(context?.whiteName, context?.event),
    }),
    black: estimatePlayerElo("b", report.black, report.moves, blackHeaderElo, {
      isBot: isBotIdentity(context?.blackName, context?.event),
    }),
  };
}
