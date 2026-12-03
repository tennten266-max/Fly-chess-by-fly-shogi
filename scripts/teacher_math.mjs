// Stockfish 19 Lite MultiPV score -> teacher probability distribution conversion.
// Explicitly separates Mate scores from Centipawn scores before Softmax normalization.

export const DEFAULT_TEMPERATURE_CP = 100.0;
export const DEFAULT_TAIL_PENALTY_CP = 250.0;
export const CP_CLAMP = 1500;
export const MATE_BASE_CP = 3000;
export const MATE_STEP_CP = 20;

/**
 * Convert a side-to-move Stockfish score ({ type: "cp"|"mate", value: number })
 * into a bounded effective centipawn value where forced mates are strictly ordered
 * above/below all non-mate centipawn evaluations.
 */
export function effectiveCentipawns(score) {
  if (score.type === "mate") {
    if (score.value > 0) {
      return MATE_BASE_CP - Math.min(score.value, 50) * MATE_STEP_CP;
    }
    return -MATE_BASE_CP + Math.min(Math.abs(score.value), 50) * MATE_STEP_CP;
  }
  return Math.max(-CP_CLAMP, Math.min(CP_CLAMP, score.value));
}

/**
 * Build a normalized teacher probability distribution over ALL legal UCI moves
 * from Stockfish MultiPV candidates using temperature-scaled Softmax.
 *
 * @param {string[]} legalUcis - All legal UCI moves in the position.
 * @param {Array<{ uci: string, rank: number, depth: number, score_type: "cp"|"mate", score_value: number, pv?: string[] }>} candidates
 * @param {{ temperatureCp?: number, tailPenaltyCp?: number }} opts
 */
export function buildTeacherDistribution(legalUcis, candidates, opts = {}) {
  const temperatureCp = opts.temperatureCp ?? DEFAULT_TEMPERATURE_CP;
  const tailPenaltyCp = opts.tailPenaltyCp ?? DEFAULT_TAIL_PENALTY_CP;
  if (!(temperatureCp > 0) || !Number.isFinite(temperatureCp)) {
    throw new Error(`temperatureCp must be positive finite, got ${temperatureCp}`);
  }
  if (!Array.isArray(legalUcis) || legalUcis.length === 0) {
    throw new Error("Position has no legal moves");
  }

  const legalSet = new Set(legalUcis);
  const candidateMap = new Map();
  for (const c of candidates) {
    if (!c || !legalSet.has(c.uci)) continue;
    if (!candidateMap.has(c.uci)) {
      candidateMap.set(c.uci, {
        ...c,
        effective_cp: effectiveCentipawns({ type: c.score_type, value: c.score_value }),
      });
    }
  }

  const validCandidates = [...candidateMap.values()].sort((a, b) => a.rank - b.rank);
  if (validCandidates.length === 0) {
    // Fallback to uniform if engine produced no matching candidate
    const u = 1 / legalUcis.length;
    const probsByUci = Object.fromEntries(legalUcis.map((m) => [m, u]));
    return { bestMove: legalUcis[0], probsByUci, candidates: [] };
  }

  const minCandCp = Math.min(...validCandidates.map((c) => c.effective_cp));
  const tailCp = minCandCp - tailPenaltyCp;

  const scores = legalUcis.map((uci) => {
    const c = candidateMap.get(uci);
    return c ? c.effective_cp : tailCp;
  });

  const maxScore = Math.max(...scores);
  const exps = scores.map((s) => Math.exp((s - maxScore) / temperatureCp));
  const sumExp = exps.reduce((a, b) => a + b, 0);

  const probsByUci = {};
  for (let i = 0; i < legalUcis.length; i++) {
    probsByUci[legalUcis[i]] = exps[i] / sumExp;
  }

  const annotatedCandidates = validCandidates.map((c) => ({
    uci: c.uci,
    rank: c.rank,
    depth: c.depth,
    score_type: c.score_type,
    score_value: c.score_value,
    mate: c.score_type === "mate" ? c.score_value : null,
    effective_cp: c.effective_cp,
    teacher_prob: probsByUci[c.uci],
    pv: c.pv ?? [c.uci],
  }));

  const bestMove = annotatedCandidates[0].uci;
  return { bestMove, probsByUci, candidates: annotatedCandidates };
}
