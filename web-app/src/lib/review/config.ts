/**
 * Centralized configuration for Stockfish Game Review, move classification,
 * CAPS2-like accuracy calculation, and multi-factor single-game Estimated ELO.
 */

/** Increment whenever classification, accuracy, or ELO formulas change to invalidate stale review caches. */
export const REVIEW_MODEL_VERSION = 3;

export const REVIEW_CONFIG = {
  /** Default Stockfish search parameters for Game Review. */
  engine: {
    defaultReviewDepth: 12,
    defaultReviewMoveTimeMs: 1200,
    shallowBookDepth: 8,
    minMultiPv: 2,
    maxMultiPv: 3,
  },

  /** Expected-points (win%) & tension-damped CPL conversion parameters. */
  winModel: {
    logisticSlopeK: 0.0032,
    cplScaleClassification: 0.085,
    cplScaleAccuracy: 0.048,
    tensionPivotCp: 520,
    tensionExponent: 2.2,
    maxCplClampCp: 1000,
    maxTensionClampCp: 1200,
  },

  /** Thresholds (in expected-percentage-point loss 0..100 and centipawns) for move classifications. */
  classification: {
    /** Excellent: near-best alternative (<= ~1.35% expected-point / effective loss). */
    excellentMaxLoss: 1.35,
    /** Good: playable but noticeably suboptimal (<= 5.0% loss, matching Chess.com's 0.05 expected points). */
    goodMaxLoss: 5.0,
    /** Inaccuracy (?!): weak move losing 5.0%..10.0% expected points (0.05..0.10). */
    inaccuracyMaxLoss: 10.0,
    /** Mistake (?): clear error losing 10.0%..20.0% expected points. */
    mistakeMaxLoss: 20.0,
    /** Blunder (??): requires >21.0% real win-probability drop (prevents pure CPL in already-lost positions from becoming ??). */
    blunderMinWinDrop: 21.0,

    /** Miss (✕): failing to convert a forced mate, failing to punish an opponent error, or missing a winning tactic. */
    missMateStillWinningMinWinAfter: 55,
    missOpponentErrorMin: 12.0,
    missPunishMinLoss: 12.0,
    missPunishMaxLoss: 38.0,
    missPunishMinWinAfter: 20.0,
    missMinWinBefore: 68,
    missMinWinDrop: 15,
    missMinWinAfter: 42,

    /** Blunder (??): throwing away a winning advantage into a losing position. */
    blunderSwingWinBefore: 68,
    blunderSwingWinAfter: 32,

    /** Great (!): critical only-move in a tense position (excluding obvious recaptures). */
    greatMinWinBefore: 48,
    greatMaxWinBefore: 81,
    greatMinSecondGap: 18,

    /** Brilliant (!!): sound piece sacrifice in a non-trivial position (excluding obvious recaptures). */
    brilliantMaxWinBefore: 80,
    brilliantMinWinAfter: 55,
    brilliantMaxLoss: 1.2,

    /** Mate-distance conversion adjustments when playing a slower mate or faster self-mate. */
    slowerMateStepLoss: 0.9,
    slowerMateMaxLoss: 4.2,
    fasterMatedStepLoss: 0.9,
    fasterMatedMaxLoss: 3.5,
  },

  /** CAPS2-inspired grading accuracy parameters (0..100). */
  accuracy: {
    scaleA: 12.1,
    powerP: 0.64,
    linearB: 0.92,
    /** Symmetric stake window: full 1.0 weight when EITHER pre-move OR post-move win% is within [14, 86]. */
    competitiveWinMin: 14,
    competitiveWinMax: 86,
    /** Reduced weight when a move both starts and stays inside already-decided territory. */
    decidedWeight: 0.14,
  },

  /** Multi-factor single-game Estimated ELO parameters. */
  elo: {
    minElo: 100,
    maxElo: 3100,
    roundStep: 50,
    minTotalMoves: 6,
    minEvaluatedMoves: 4,

    accFloor: 25,
    accSpan: 75,
    accExponent: 1.95,
    accScale: 2500,
    accIntercept: 280,

    lossScale: 2400,
    lossDecay: 0.16,
    lossIntercept: 280,

    bestRateTarget: 0.54,
    bestRateExponent: 1.45,
    bestRateScale: 2400,
    bestRateIntercept: 180,

    componentWeights: {
      accuracy: 0.38,
      loss: 0.30,
      bestRate: 0.32,
    },

    /** Distinguishes middlegame tactical blunders/misses from already-won (>=90%) endgame conversion slips. */
    tacticalErrorWeights: {
      blunder: 1.35,
      endgameBlunder: 0.35,
      miss: 0.98,
      mistake: 0.65,
      endgameMistake: 0.20,
      inaccuracy: 0.20,
    },
    errorDensityFloorMoves: 14,
    errorDensityScale: 980,

    /** Nonlinear collapse penalty when competitive tactical blunders + misses + mistakes accumulate. */
    collapseWeights: {
      blunder: 1.8,
      miss: 1.2,
      mistake: 0.45,
    },
    collapseThreshold: 4.6,
    collapseOffset: 4.3,
    collapseExponent: 1.4,
    collapseScale: 190,

    tacticalBonusCap: 180,
    brilliantBonus: 80,
    greatBonus: 70,

    shortGamePriorWeight: 0.54,
    normalPriorWeight: 0.40,
    priorTanhSpan: 880,
  },
} as const;
