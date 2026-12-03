import { describe, expect, it } from "vitest";
import { groupTotals, mbonDriveTotals, parseThinkResponse, totalActivity, type FlyAtlas } from "@/lib/fly/telemetry";

const atlas: FlyAtlas = {
  nodes: [
    { index: 0, id: "1", p: [0, 0, 0], group: "kc" },
    { index: 1, id: "2", p: [0, 0, 0], group: "kc" },
    { index: 2, id: "3", p: [0, 0, 0], group: "mbon" },
    { index: 3, id: "4", p: [0, 0, 0], group: "dan" },
  ],
  total_neurons: 4,
  source: "test",
  geometry: "",
  attribution: "",
};

function response(overrides: Record<string, unknown> = {}) {
  return {
    request_id: "3:4",
    move: "g1f3",
    label: 5,
    predicted_reward: 0.4,
    legal_count: 20,
    decision_basis: "snn_argmax",
    telemetry: {
      time_bins: 2,
      brain_activity: [
        [1, 2, 0, 0],
        [0, 3, 4, 0],
      ],
      population_activity: [3, 7],
      kc_bin_spikes: [3, 3],
      mbon_bin_spikes: [0, 4],
      dan_bin_spikes: [0, 0],
      mbon_counts: [4],
      mbon_drive: [0.1, -0.3],
      candidates: [{ move: "g1f3", label: 5, score: 1, prob: 0.6 }],
      decision_basis: "snn_argmax",
    },
    ...overrides,
  };
}

describe("parseThinkResponse", () => {
  it("accepts a consistent response for the expected request", () => {
    const r = parseThinkResponse(response(), "3:4");
    expect(r.move).toBe("g1f3");
    expect(r.telemetry.brain_activity).toHaveLength(2);
  });

  it("rejects stale responses from another request / game", () => {
    expect(() => parseThinkResponse(response(), "4:0")).toThrow(/request_id/);
  });

  it("rejects backend errors and missing moves", () => {
    expect(() => parseThinkResponse({ error: "worker stopped", request_id: "3:4" }, "3:4")).toThrow("worker stopped");
    expect(() => parseThinkResponse(response({ move: null }), "3:4")).toThrow(/着手/);
  });

  it("rejects telemetry with inconsistent shapes", () => {
    const bad = response();
    (bad.telemetry as Record<string, unknown>).kc_bin_spikes = [1];
    expect(() => parseThinkResponse(bad, "3:4")).toThrow(/kc_bin_spikes/);
    const bad2 = response();
    (bad2.telemetry as Record<string, unknown>).mbon_drive = [0.1];
    expect(() => parseThinkResponse(bad2, "3:4")).toThrow(/mbon_drive/);
  });

  it("rejects a move that differs from the top SNN candidate", () => {
    expect(() => parseThinkResponse(response({ move: "e2e4" }), "3:4")).toThrow(/候補首位/);
  });
});

describe("aggregation used by the brain view", () => {
  it("groupTotals sums atlas activity per neuron class", () => {
    expect(groupTotals(atlas, [1, 2, 5, 7])).toEqual({ kc: 3, mbon: 5, dan: 7, other: 0 });
  });

  it("totalActivity sums all recorded bins per node", () => {
    expect(totalActivity({ brain_activity: [[1, 2], [3, 4]] })).toEqual([4, 6]);
  });

  it("mbonDriveTotals sums the decoder input across bins", () => {
    expect(mbonDriveTotals({ mbon_drive: [1, 2, 10, 20], mbon_counts: [0, 0], time_bins: 2 })).toEqual([11, 22]);
  });
});
