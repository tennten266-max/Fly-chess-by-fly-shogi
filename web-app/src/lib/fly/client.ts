"use client";

/**
 * HTTP client for the Fly Chess backend (scripts/serve_demo.py, proxied at /api/fly/*).
 * - POST /think:      SNN-only move decision (no Stockfish).
 * - POST /reward:     Post-move scalar reward + DAN injection + per-move KC->MBON online plasticity.
 * - POST /game_end:   Game-end discounted outcome update + atomic model persistence.
 * - POST /abort_game: Cleanly discard incomplete game traces on mid-game rematch.
 */
import {
  parseRewardResponse,
  parseThinkResponse,
  type DopamineEvent,
  type FlyAtlas,
  type FlyInfo,
  type FlyThinkResult,
  type GameEndResult,
} from "./telemetry";

const API_BASE = "/api/fly";

async function getJson(path: string, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(`${API_BASE}${path}`, { cache: "no-store", signal });
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok || !data || data.error) {
    throw new Error(data?.error ?? `バックエンド応答エラー (HTTP ${res.status})`);
  }
  return data;
}

export async function fetchAtlas(signal?: AbortSignal): Promise<FlyAtlas> {
  const data = (await getJson("/atlas", signal)) as FlyAtlas;
  if (!Array.isArray(data.nodes) || data.nodes.length === 0) throw new Error("脳座標データが空です");
  return data;
}

export async function fetchInfo(signal?: AbortSignal): Promise<FlyInfo> {
  return (await getJson("/info", signal)) as FlyInfo;
}

export interface ThinkRequest {
  fen: string;
  lastMove: string | null;
  seed: number;
  gameId: number;
  requestId: string;
}

/** Asks the MaleCNS spiking circuit for a move. Throws on transport / protocol errors. */
export async function requestFlyMove(req: ThinkRequest, signal?: AbortSignal): Promise<FlyThinkResult> {
  const res = await fetch(`${API_BASE}/think`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    signal,
    body: JSON.stringify({
      fen: req.fen,
      last_move: req.lastMove,
      seed: req.seed,
      game_id: req.gameId,
      request_id: req.requestId,
    }),
  });
  const data = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error;
    throw new Error(msg ?? `バックエンド応答エラー (HTTP ${res.status})`);
  }
  return parseThinkResponse(data, req.requestId);
}

export interface RewardRequest {
  eventId: string;
  gameId: number;
  ply: number;
  fenBefore: string;
  move: string;
  seed: number;
}

/**
 * Post-move ONLY: requests scalar external reward, DAN injection simulation, and
 * per-move KC->MBON online synaptic update for a confirmed Fly Chess move.
 */
export async function requestDopamineReward(req: RewardRequest, signal?: AbortSignal): Promise<DopamineEvent> {
  const res = await fetch(`${API_BASE}/reward`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    signal,
    body: JSON.stringify({
      event_id: req.eventId,
      request_id: req.eventId,
      game_id: req.gameId,
      ply: req.ply,
      fen_before: req.fenBefore,
      move: req.move,
      seed: req.seed,
    }),
  });
  const data = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error;
    throw new Error(msg ?? `ドーパミン応答エラー (HTTP ${res.status})`);
  }
  return parseRewardResponse(data, req.eventId, req.gameId, req.ply, performance.now());
}

export async function notifyGameEnd(req: {
  gameId: number;
  outcome: "win" | "loss" | "draw" | "aborted";
  reason: string;
}): Promise<GameEndResult> {
  const res = await fetch(`${API_BASE}/game_end`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ game_id: req.gameId, outcome: req.outcome, reason: req.reason }),
  });
  const data = (await res.json().catch(() => null)) as GameEndResult & { error?: string };
  if (!res.ok || data?.error) {
    throw new Error(data?.error ?? `終局保存エラー (HTTP ${res.status})`);
  }
  return data;
}

export async function notifyAbortGame(gameId: number): Promise<void> {
  await fetch(`${API_BASE}/abort_game`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ game_id: gameId }),
  }).catch(() => {});
}
