import { describe, expect, it } from "vitest";
import { applyMove, newGame } from "@/lib/game/game";
import {
  computeFeedbackPhase,
  createLedger,
  dopamineEventId,
  recordDopamineEvent,
  shouldEmitDopamine,
} from "@/lib/game/dopamine";
import { parseRewardResponse, type DopamineEvent } from "@/lib/fly/telemetry";

function makeEvent(gameId: number, ply: number, move: string, reward = 0.42, triggeredAt = 1000): DopamineEvent {
  return parseRewardResponse(
    {
      event_id: dopamineEventId(gameId, ply, move),
      request_id: dopamineEventId(gameId, ply, move),
      move,
      reward,
      reward_source: "Stockfish 19 Lite WASM",
      dopamine: {
        reward,
        max_rate_hz: 400,
        rate_hz: 400 * reward,
        dan_neurons: 24,
        injected_events: Math.round(reward * 300),
        injected_bin: [10, 10, 10, 10],
        injected_per_dan: [1],
        dan_spikes: Math.round(reward * 290),
        dan_bin_spikes: [9, 10, 10, 10],
        mbon_bin_spikes: [0, 3, 4, 2],
        receptor_bin_spikes: [0, 3, 4, 2],
        receptor_spikes: 9,
        mbon_received: [100],
        receptor_neurons_reached: 40,
        receptor_neurons_spiking: 6,
        received_total: 4200,
        da_received_atlas: [0, 100],
        brain_activity: [
          [1, 0],
          [1, 2],
          [1, 3],
          [1, 1],
        ],
        time_bins: 4,
        bin_ms: 10,
        simulation_ms: 40,
        simulation_wall_ms: 0.6,
        plasticity: "none: synaptic gains are fixed during play",
      },
    },
    dopamineEventId(gameId, ply, move),
    gameId,
    ply,
    triggeredAt,
  );
}

describe("per-move dopamine event timing & ledger", () => {
  it("emits 1 dopamine event for 1 confirmed Fly Chess move and 0 for human moves", () => {
    const g0 = newGame(1, () => 0.1); // human White, Fly Black
    let ledger = createLedger(g0.id);

    const h1 = applyMove(g0, "e2e4", "human");
    expect(h1.ok).toBe(true);
    if (!h1.ok) return;
    expect(shouldEmitDopamine(h1.move)).toBe(false);
    expect(ledger.events).toHaveLength(0);

    const f1 = applyMove(h1.state, "e7e5", "fly");
    expect(f1.ok).toBe(true);
    if (!f1.ok) return;
    expect(shouldEmitDopamine(f1.move)).toBe(true);
    ledger = recordDopamineEvent(ledger, makeEvent(f1.state.id, f1.state.moves.length, f1.move.uci, 0.35));
    expect(ledger.events).toHaveLength(1);
    expect(ledger.latest?.move).toBe("e7e5");
  });

  it("emits 3 events across 3 Fly Chess moves mid-game without waiting for game end", () => {
    let g = newGame(2, () => 0.1);
    let ledger = createLedger(g.id);
    const pairs: [string, string][] = [
      ["e2e4", "e7e5"],
      ["g1f3", "b8c6"],
      ["f1c4", "g8f6"],
    ];
    for (const [hm, fm] of pairs) {
      const hr = applyMove(g, hm, "human");
      if (!hr.ok) throw new Error(hr.error);
      expect(shouldEmitDopamine(hr.move)).toBe(false);
      g = hr.state;

      const fr = applyMove(g, fm, "fly");
      if (!fr.ok) throw new Error(fr.error);
      expect(shouldEmitDopamine(fr.move)).toBe(true);
      g = fr.state;
      ledger = recordDopamineEvent(ledger, makeEvent(g.id, g.moves.length, fr.move.uci, 0.25));
    }
    expect(g.status.kind).toBe("playing");
    expect(ledger.events).toHaveLength(3);
  });

  it("still emits a dopamine event on a game-ending Fly Chess checkmate move", () => {
    // Human White plays f2f3, Fly e7e5, Human g2g4, Fly d8h4# (checkmate)
    let g = newGame(3, () => 0.1);
    let ledger = createLedger(g.id);
    const seq: [string, "human" | "fly"][] = [
      ["f2f3", "human"],
      ["e7e5", "fly"],
      ["g2g4", "human"],
      ["d8h4", "fly"],
    ];
    for (const [uci, by] of seq) {
      const r = applyMove(g, uci, by);
      if (!r.ok) throw new Error(r.error);
      g = r.state;
      if (shouldEmitDopamine(r.move)) {
        ledger = recordDopamineEvent(ledger, makeEvent(g.id, g.moves.length, r.move.uci, 0.95));
      }
    }
    expect(g.status).toMatchObject({ kind: "over", reason: "checkmate", winner: "b" });
    expect(ledger.events).toHaveLength(2);
    expect(ledger.latest?.move).toBe("d8h4");
  });

  it("never duplicates an event for the same Fly Chess move", () => {
    let ledger = createLedger(4);
    const ev = makeEvent(4, 2, "e7e5", 0.5);
    ledger = recordDopamineEvent(ledger, ev);
    ledger = recordDopamineEvent(ledger, ev);
    expect(ledger.events).toHaveLength(1);
  });

  it("drops stale events from a previous game after rematch", () => {
    const oldEvent = makeEvent(1, 2, "e7e5", 0.6);
    let newLedger = createLedger(2); // Rematch created game 2
    newLedger = recordDopamineEvent(newLedger, oldEvent);
    expect(newLedger.events).toHaveLength(0);
    expect(newLedger.latest).toBeNull();
  });

  it("scales droplet size with reward and follows Fly Shogi nectar -> beam -> gold wave phases", () => {
    const small = computeFeedbackPhase(350, 100, 0.1);
    const large = computeFeedbackPhase(350, 100, 0.9);
    expect(large.dropScale).toBeGreaterThan(small.dropScale * 2.5);

    // Fly Shogi exact timing: 0..700ms fill, 700..1350ms travel, 1350..2950ms wave
    const filling = computeFeedbackPhase(450, 100, 0.34);
    expect(filling.fill).toBeCloseTo(0.17, 5);
    expect(filling.travel).toBe(0);
    expect(filling.wave).toBeLessThan(0);

    const travelling = computeFeedbackPhase(1100, 100, 0.34);
    expect(travelling.fill).toBeCloseTo(0.34, 5);
    expect(travelling.travel).toBeGreaterThan(0);
    expect(travelling.travel).toBeLessThan(1);
    expect(travelling.wave).toBeLessThan(0);

    const waving = computeFeedbackPhase(1800, 100, 0.34);
    expect(waving.wave).toBeGreaterThan(0);
    expect(waving.wave).toBeLessThan(1);

    // No event (-Infinity) -> no light
    const idle = computeFeedbackPhase(5000, -Infinity, 0);
    expect(idle.fill).toBe(0);
    expect(idle.travel).toBe(0);
    expect(idle.wave).toBeLessThan(0);
  });
});
