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

export interface OnlineLearningParams {
  eta_move: number;
  eta_outcome: number;
  discount_gamma: number;
  max_step_delta: number;
  target: string;
}

export interface LastGameSummary {
  game_id: number;
  outcome: string;
  reason: string;
  fly_moves: number;
  synapses_changed: number;
  mean_abs_delta: number;
  max_abs_delta: number;
}

export interface OnlineLearningMeta {
  online_version: string;
  source_model: string;
  source_sha256: string;
  games_completed: number;
  fly_moves_total: number;
  online_updates: number;
  last_saved_at: string;
  params: OnlineLearningParams;
  last_game?: LastGameSummary | null;
}

export interface WeightUpdateInfo {
  applied: boolean;
  skipped_duplicate: boolean;
  synapses_changed: number;
  mean_abs_delta: number;
  max_abs_delta: number;
  rpe: number;
  game_synapses_changed?: number;
  game_mean_abs_delta?: number;
  checkpoint_saved?: boolean;
  save_status?: string;
}

export interface GameEndResult {
  game_id: number;
  outcome: string;
  reason: string;
  applied: boolean;
  fly_moves_in_game?: number;
  outcome_updates?: number;
  synapses_changed?: number;
  mean_abs_delta?: number;
  max_abs_delta?: number;
  save?: { saved: boolean; path?: string; saved_at?: string };
  save_status?: string;
  online_learning?: OnlineLearningMeta | null;
}

export interface FlyInfo {
  neurons: number;
  edges: number;
  dan_neurons: number;
  kc_mbon_plastic_edges?: number;
  dataset: string;
  model: string;
  loaded_from?: string;
  recovered_from_backup?: boolean;
  recovery_notice?: string | null;
  save_status?: string;
  gain_stats: GainStats;
  learning: FlyLearningInfo;
  online_learning?: OnlineLearningMeta | null;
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

export interface DopaminePropagation {
  reward: number;
  max_rate_hz: number;
  rate_hz: number;
  dan_neurons: number;
  /** Artificial stimulation events injected into DANs. */
  injected_events: number;
  injected_bin: number[];
  injected_per_dan: number[];
  /** Recorded firing produced by the LIF simulation. */
  dan_spikes: number;
  dan_bin_spikes: number[];
  mbon_bin_spikes: number[];
  receptor_bin_spikes: number[];
  receptor_spikes: number;
  mbon_received: number[];
  receptor_neurons_reached: number;
  receptor_neurons_spiking: number;
  received_total: number;
  /** Per-atlas-node synaptic drive delivered by DAN spikes. */
  da_received_atlas: number[];
  brain_activity: number[][];
  time_bins: number;
  bin_ms: number;
  simulation_ms: number;
  simulation_wall_ms: number;
  plasticity: string;
}

export interface DopamineEvent {
  eventId: string;
  gameId: number;
  ply: number;
  move: string;
  reward: number;
  rewardSource: string;
  triggeredAt: number;
  dopamine: DopaminePropagation;
  weightUpdate?: WeightUpdateInfo | null;
  onlineLearning?: OnlineLearningMeta | null;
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

/** Validates a post-move /reward response and ensures it matches the expected eventId. */
export function parseRewardResponse(
  raw: unknown,
  expectedEventId: string,
  gameId: number,
  ply: number,
  now: number,
): DopamineEvent {
  if (!raw || typeof raw !== "object") fail("報酬応答が空です");
  const r = raw as Record<string, unknown>;
  if (typeof r.error === "string") throw new Error(r.error);
  if (r.event_id !== expectedEventId) fail(`event_id 不一致 (期待 ${expectedEventId}, 受信 ${String(r.event_id)})`);
  if (typeof r.move !== "string" || r.move.length < 4) fail("move が不正です");
  if (typeof r.reward !== "number" || !Number.isFinite(r.reward) || r.reward < 0 || r.reward > 1) {
    fail("reward が [0, 1] の範囲外です");
  }
  const d = r.dopamine as DopaminePropagation | undefined;
  if (!d || typeof d !== "object") fail("dopamine データがありません");
  const bins = d.time_bins;
  if (!Number.isInteger(bins) || bins < 1) fail("dopamine.time_bins");
  if (!isNumArray(d.injected_bin) || d.injected_bin.length !== bins) fail("dopamine.injected_bin");
  if (!isNumArray(d.dan_bin_spikes) || d.dan_bin_spikes.length !== bins) fail("dopamine.dan_bin_spikes");
  if (!isNumArray(d.receptor_bin_spikes) || d.receptor_bin_spikes.length !== bins) fail("dopamine.receptor_bin_spikes");
  if (!isNumArray(d.da_received_atlas)) fail("dopamine.da_received_atlas");
  if (!Array.isArray(d.brain_activity) || d.brain_activity.length !== bins || !d.brain_activity.every(isNumArray)) {
    fail("dopamine.brain_activity");
  }
  return {
    eventId: expectedEventId,
    gameId,
    ply,
    move: r.move,
    reward: r.reward,
    rewardSource: typeof r.reward_source === "string" ? r.reward_source : "Stockfish 19 Lite WASM",
    triggeredAt: now,
    dopamine: d,
    weightUpdate: (r.weight_update as WeightUpdateInfo | undefined) ?? null,
    onlineLearning: (r.online_learning as OnlineLearningMeta | undefined) ?? null,
  };
}
