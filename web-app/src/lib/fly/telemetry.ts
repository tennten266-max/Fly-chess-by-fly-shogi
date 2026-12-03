/**
 * Types and strict validation for neural telemetry returned by the Rust worker.
 * Kept free of React / DOM so the data path can be verified independently of drawing.
 */

export type AtlasGroup = "kc" | "mbon" | "dan" | "other";

export interface FlyAtlasNode {
  index: number;
  id: string;
  p: [number, number, number];
  group: AtlasGroup;
}

export interface FlyAtlas {
  nodes: FlyAtlasNode[];
  total_neurons: number;
  source: string;
  geometry: string;
  attribution: string;
}

export interface FlyLearningInfo {
  method: string;
  positions: number;
  updates: number;
  plastic_edges: number;
  changed_edges: number;
  kc: number;
  mbon: number;
  duration_ms: number;
  time_bins: number;
  move_labels: number;
  input_dimensions: number;
  input_target: string;
}

export interface GainStats {
  mean: number;
  min: number;
  max: number;
  potentiated: number;
  depressed: number;
  unchanged: number;
}

export interface FlyInfo {
  neurons: number;
  edges: number;
  dan_neurons: number;
  dataset: string;
  model: string;
  gain_stats: GainStats;
  learning: FlyLearningInfo;
}

export interface FlyCandidate {
  move: string;
  label: number;
  score: number;
  prob: number;
}

export type DecisionBasis = "snn_argmax" | "tie_break_lowest_label" | "only_legal_move";

export interface FlyTelemetry {
  elapsed_ms: number;
  simulation_wall_ms: number;
  simulation_ms: number;
  observation_start_ms: number;
  bin_ms: number;
  time_bins: number;
  /** [bin][atlasNode] spike counts, in atlas node order. */
  brain_activity: number[][];
  population_activity: number[];
  kc_bin_spikes: number[];
  mbon_bin_spikes: number[];
  dan_bin_spikes: number[];
  dan_neurons: number;
  mbon_counts: number[];
  /** [bin * mbon + m] MBON synaptic drive relative to gain=1, used by the decoder. */
  mbon_drive: number[];
  neurons: number;
  edges: number;
  active_features: number;
  spiking_neurons: number;
  total_spikes: number;
  kc_spikes: number;
  kc_active: number;
  output_spikes: number;
  output_active: number;
  mean_abs_mbon_drive: number;
  stimulus_events: number;
  is_neutral_tie: boolean;
  decision_basis: DecisionBasis;
  candidates: FlyCandidate[];
  gain_stats: GainStats;
  learning: FlyLearningInfo;
}

export interface FlyThinkResult {
  move: string;
  label: number;
  predictedReward: number;
  decisionBasis: DecisionBasis;
  legalCount: number;
  requestId: string;
  telemetry: FlyTelemetry;
}

function fail(msg: string): never {
  throw new Error(`神経活動データが不正です: ${msg}`);
}

const isNumArray = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === "number" && Number.isFinite(x));

/**
 * Validates a /think response. Rejects responses for a different request (stale),
 * missing moves, and telemetry whose shapes are inconsistent.
 */
export function parseThinkResponse(raw: unknown, expectedRequestId: string): FlyThinkResult {
  if (!raw || typeof raw !== "object") fail("応答が空です");
  const r = raw as Record<string, unknown>;
  if (typeof r.error === "string") throw new Error(r.error);
  if (r.request_id !== expectedRequestId) fail(`request_id 不一致 (期待 ${expectedRequestId}, 受信 ${String(r.request_id)})`);
  if (typeof r.move !== "string" || r.move.length < 4) fail("着手がありません");
  const t = r.telemetry as FlyTelemetry | undefined;
  if (!t || typeof t !== "object") fail("telemetry がありません");
  const bins = t.time_bins;
  if (!Number.isInteger(bins) || bins < 1) fail("time_bins");
  if (!Array.isArray(t.brain_activity) || t.brain_activity.length !== bins || !t.brain_activity.every(isNumArray)) fail("brain_activity");
  for (const k of ["kc_bin_spikes", "mbon_bin_spikes", "dan_bin_spikes", "population_activity"] as const) {
    if (!isNumArray(t[k]) || t[k].length !== bins) fail(k);
  }
  if (!isNumArray(t.mbon_counts) || !isNumArray(t.mbon_drive) || t.mbon_drive.length !== t.mbon_counts.length * bins) fail("mbon_drive");
  if (!Array.isArray(t.candidates) || t.candidates.length === 0) fail("candidates");
  if (t.candidates[0].move !== r.move) fail("候補首位と着手が一致しません");
  return {
    move: r.move,
    label: Number(r.label),
    predictedReward: Number(r.predicted_reward),
    decisionBasis: t.decision_basis,
    legalCount: Number(r.legal_count),
    requestId: expectedRequestId,
    telemetry: t,
  };
}

/** Sums the per-node atlas activity of one bin by group; used to cross-check against worker totals. */
export function groupTotals(atlas: FlyAtlas, binActivity: readonly number[]): Record<AtlasGroup, number> {
  const out: Record<AtlasGroup, number> = { kc: 0, mbon: 0, dan: 0, other: 0 };
  atlas.nodes.forEach((n, i) => {
    out[n.group] += binActivity[i] ?? 0;
  });
  return out;
}

/** Element-wise sum over bins: the total spike count per atlas node for the whole observation window. */
export function totalActivity(t: Pick<FlyTelemetry, "brain_activity">): number[] {
  const n = t.brain_activity[0]?.length ?? 0;
  const out = new Array<number>(n).fill(0);
  for (const bin of t.brain_activity) for (let i = 0; i < n; i++) out[i] += bin[i];
  return out;
}

/** Per-MBON drive summed across time bins (the quantity the move decoder projects). */
export function mbonDriveTotals(t: Pick<FlyTelemetry, "mbon_drive" | "mbon_counts" | "time_bins">): number[] {
  const m = t.mbon_counts.length;
  const out = new Array<number>(m).fill(0);
  for (let b = 0; b < t.time_bins; b++) for (let i = 0; i < m; i++) out[i] += t.mbon_drive[b * m + i];
  return out;
}
