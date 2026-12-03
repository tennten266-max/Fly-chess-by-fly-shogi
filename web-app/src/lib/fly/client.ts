"use client";

import { Chess } from "chess.js";
import type { AnalysisResult } from "@/lib/engine/stockfish";

export interface FlyCandidate {
  move: string;
  label: number;
  score: number;
  prob: number;
}

export interface FlyLearningInfo {
  method: string;
  positions: number;
  updates: number;
  plastic_edges: number;
  changed_edges: number;
  plastic_targets: string;
  kc: number;
  plastic_sources: number;
  mbon: number;
  duration_ms: number;
  observation_start_ms: number;
  time_bins: number;
  structured_code: boolean;
  move_labels: number;
  input_dimensions: number;
  input_replicas: number;
  input_target: string;
}

export interface FlyTelemetry {
  elapsed_ms: number;
  simulation_ms: number;
  observation_start_ms: number;
  brain_activity: number[][];
  population_activity: number[];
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
  is_neutral_tie: boolean;
  candidates: FlyCandidate[];
  top_neurons: Array<{ id: string; count: number }>;
  learning: FlyLearningInfo;
}

export interface FlyThinkResponse {
  move: string | null;
  predicted_reward?: number;
  is_neutral_tie?: boolean;
  legal_count?: number;
  terminal?: string | null;
  telemetry?: FlyTelemetry;
  learning?: FlyLearningInfo;
  error?: string;
}

export interface FlyCompareResponse {
  fen: string;
  before: FlyThinkResponse;
  after: FlyThinkResponse;
  learning: FlyLearningInfo;
  error?: string;
}

export interface FlyAtlasNode {
  index: number;
  id: string;
  p: [number, number, number];
  group: "kc" | "mbon" | "other";
}

export interface FlyAtlas {
  nodes: FlyAtlasNode[];
  total_neurons: number;
  source: string;
  geometry: string;
  attribution: string;
}

export interface FlyModelEntry {
  path: string;
  label: string;
  version: string;
  samples: number;
  updates: number;
  plastic_edges: number;
  changed_edges: number;
  is_trained: boolean;
}

export interface FlyInfoResponse {
  neurons: number;
  edges: number;
  dataset: string;
  active_model: string;
  learning: FlyLearningInfo;
  error?: string;
}

export interface TrainStatusResponse {
  status: "idle" | "running" | "completed" | "failed";
  job_type: string | null;
  output_dir: string | null;
  started_at: number | null;
  finished_at: number | null;
  exit_code: number | null;
  logs: string[];
  error?: string;
}

const API_BASE = "/api/fly";

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    cache: "no-store",
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok && !data.error) {
    throw new Error(`HTTP ${res.status}`);
  }
  return data;
}

export const fetchFlyInfo = () => jsonFetch<FlyInfoResponse>("/info");
export const fetchFlyAtlas = () => jsonFetch<FlyAtlas>("/atlas");
export const fetchFlyModels = () =>
  jsonFetch<{ active_model: string; models: FlyModelEntry[] }>("/models");
export const fetchTrainStatus = () => jsonFetch<TrainStatusResponse>("/train/status");

export const flyThink = (fen: string, lastMove?: string | null, seed = 101) =>
  jsonFetch<FlyThinkResponse>("/think", {
    method: "POST",
    body: JSON.stringify({ fen, last_move: lastMove ?? null, seed, allow_neutral_fallback: true }),
  });

export const flyObserve = (fen: string, lastMove?: string | null, seed = 101) =>
  jsonFetch<FlyThinkResponse>("/observe", {
    method: "POST",
    body: JSON.stringify({ fen, last_move: lastMove ?? null, seed }),
  });

export const flyCompare = (fen: string, lastMove?: string | null, seed = 101) =>
  jsonFetch<FlyCompareResponse>("/compare", {
    method: "POST",
    body: JSON.stringify({ fen, last_move: lastMove ?? null, seed }),
  });

export const flyReloadModel = (modelPath: string) =>
  jsonFetch<{ reloaded?: boolean; model_path?: string; learning?: FlyLearningInfo; error?: string }>("/reload", {
    method: "POST",
    body: JSON.stringify({ model_path: modelPath }),
  });

export const startFlyTraining = (jobType: "teacher" | "lbfgs" | "dopamine", params: Record<string, unknown>) =>
  jsonFetch<TrainStatusResponse>("/train/start", {
    method: "POST",
    body: JSON.stringify({ job_type: jobType, params }),
  });

/**
 * Compute Stockfish 19 Lite Softmax teacher probabilities over all legal moves,
 * matching scripts/teacher_math.mjs (strict Mate vs Centipawn separation).
 */
export function computeTeacherDistribution(
  fen: string,
  result: AnalysisResult | null,
  temperatureCp = 100,
  tailPenaltyCp = 250,
): {
  probsByUci: Record<string, number>;
  candidates: Array<{ uci: string; rank: number; effectiveCp: number; prob: number; scoreLabel: string }>;
} {
  if (!result || result.lines.length === 0) {
    return { probsByUci: {}, candidates: [] };
  }
  const chess = new Chess(fen);
  const turn = chess.turn();
  const legalUcis = chess.moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
  if (legalUcis.length === 0) return { probsByUci: {}, candidates: [] };

  const candMap = new Map<string, { rank: number; effCp: number; scoreLabel: string }>();
  for (const line of result.lines) {
    const uci = line.pv[0];
    if (!uci || candMap.has(uci)) continue;
    let effCp: number;
    let scoreLabel: string;
    if (line.eval.kind === "mate") {
      const stmWins = line.eval.winner === turn;
      effCp = stmWins
        ? 3000 - Math.min(line.eval.moves, 50) * 20
        : -3000 + Math.min(line.eval.moves, 50) * 20;
      scoreLabel = `${stmWins ? "+" : "-"}M${line.eval.moves}`;
    } else {
      const stmCp = turn === "w" ? line.eval.cp : -line.eval.cp;
      effCp = Math.max(-1500, Math.min(1500, stmCp));
      scoreLabel = `${stmCp >= 0 ? "+" : ""}${(stmCp / 100).toFixed(2)}`;
    }
    candMap.set(uci, { rank: line.multipv, effCp, scoreLabel });
  }

  if (candMap.size === 0) return { probsByUci: {}, candidates: [] };
  const minCand = Math.min(...[...candMap.values()].map((c) => c.effCp));
  const tailCp = minCand - tailPenaltyCp;
  const scores = legalUcis.map((u) => candMap.get(u)?.effCp ?? tailCp);
  const maxS = Math.max(...scores);
  const exps = scores.map((s) => Math.exp((s - maxS) / Math.max(1, temperatureCp)));
  const sum = exps.reduce((a, b) => a + b, 0);

  const probsByUci: Record<string, number> = {};
  for (let i = 0; i < legalUcis.length; i++) {
    probsByUci[legalUcis[i]] = exps[i] / sum;
  }

  const candidates = [...candMap.entries()]
    .map(([uci, info]) => ({
      uci,
      rank: info.rank,
      effectiveCp: info.effCp,
      prob: probsByUci[uci] ?? 0,
      scoreLabel: info.scoreLabel,
    }))
    .sort((a, b) => a.rank - b.rank);

  return { probsByUci, candidates };
}
