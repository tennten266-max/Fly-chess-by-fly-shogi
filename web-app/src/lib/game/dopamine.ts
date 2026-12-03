/**
 * Pure per-move dopamine event ledger & timing phase math.
 *
 * Guarantees:
 * - Only confirmed Fly Chess moves can trigger a dopamine event (never human moves).
 * - Exactly 1 event per Fly move (deduplicated by eventId = "${gameId}:${ply}:${move}").
 * - Events from a previous game (mismatched gameId) are rejected.
 * - Game-ending Fly moves (checkmate, stalemate, draw) still emit their dopamine event.
 * - Fly Shogi nectar / droplet / beam / gold wave timing phases match web/brain.js.
 */
import type { DopamineEvent } from "@/lib/fly/telemetry";
import type { MoveRecord } from "./game";

export interface DopamineLedger {
  gameId: number;
  events: DopamineEvent[];
  latest: DopamineEvent | null;
}

export function createLedger(gameId: number): DopamineLedger {
  return { gameId, events: [], latest: null };
}

/** Deterministic unique event id for a single confirmed Fly Chess move. */
export function dopamineEventId(gameId: number, ply: number, moveUci: string): string {
  return `${gameId}:${ply}:${moveUci}`;
}

/** Returns true iff a confirmed move must emit a post-move dopamine signal. */
export function shouldEmitDopamine(move: Pick<MoveRecord, "by"> | null | undefined): boolean {
  return move?.by === "fly";
}

/**
 * Records a dopamine event in the ledger if and only if:
 * 1. It belongs to the active game (`event.gameId === ledger.gameId`), AND
 * 2. No event with the same `eventId` has already been recorded.
 */
export function recordDopamineEvent(ledger: DopamineLedger, event: DopamineEvent): DopamineLedger {
  if (event.gameId !== ledger.gameId) return ledger;
  if (ledger.events.some((e) => e.eventId === event.eventId)) return ledger;
  return {
    gameId: ledger.gameId,
    events: [...ledger.events, event],
    latest: event,
  };
}

export interface FeedbackPhase {
  elapsed: number;
  amount: number;
  /** Reservoir fill level in [0, amount] during 0..700 ms. */
  fill: number;
  /** Particle travel progress in [0, 1] from reservoir to brain during 700..1350 ms. */
  travel: number;
  /** Expanding golden wave progress during 1350..2950 ms (negative before 1350 ms, >=1 after). */
  wave: number;
  /** Yellow droplet radius scale factor (sqrt of amount, matching Fly Shogi web/brain.js). */
  dropScale: number;
}

/** Exact Fly Shogi feedback phase timing (web/brain.js feedbackPhase). */
export function computeFeedbackPhase(now: number, rewardAt: number, amount: number): FeedbackPhase {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(amount) ? amount : 0));
  const elapsed = now - rewardAt;
  if (!Number.isFinite(elapsed) || elapsed < 0) {
    return { elapsed, amount: clamped, fill: 0, travel: 0, wave: -1, dropScale: Math.sqrt(clamped) };
  }
  const fillRatio = Math.max(0, Math.min(1, elapsed / 700));
  return {
    elapsed,
    amount: clamped,
    fill: clamped * fillRatio,
    travel: Math.max(0, Math.min(1, (elapsed - 700) / 650)),
    wave: (elapsed - 1350) / 1600,
    dropScale: Math.sqrt(clamped),
  };
}
