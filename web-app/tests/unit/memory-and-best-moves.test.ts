import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EnginePool, MAX_STORED_PV, type AnalysisResult } from "../../src/lib/engine/stockfish";
import {
  DISPLAY_BEST_MAX_CP_GAP,
  equivalentBestLines,
  isDisplayEquivalentBestLine,
  isEquivalentBestLine,
  sameEval,
} from "../../src/lib/review/best-moves";

/** Minimal fake Stockfish worker speaking enough UCI for the pool (counts live instances). */
class FakeWorker {
  static alive = 0;
  static created = 0;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  private multipv = 1;
  private terminated = false;

  constructor() {
    FakeWorker.alive++;
    FakeWorker.created++;
  }

  private emit(line: string) {
    setTimeout(() => {
      if (!this.terminated) this.onmessage?.({ data: line } as MessageEvent);
    }, 1);
  }

  postMessage(cmd: string) {
    if (cmd === "uci") this.emit("uciok");
    else if (cmd === "isready") this.emit("readyok");
    else if (cmd.startsWith("setoption name MultiPV value")) this.multipv = Number(cmd.split(" ").pop());
    else if (cmd.startsWith("go")) {
      const longPv = Array.from({ length: 40 }, () => "e2e4").join(" ");
      setTimeout(() => {
        for (let i = 1; i <= this.multipv; i++) this.emit(`info depth 10 multipv ${i} score cp ${50 - i} pv ${longPv}`);
        this.emit("bestmove e2e4");
      }, 5);
    }
  }

  terminate() {
    if (this.terminated) return;
    this.terminated = true;
    FakeWorker.alive--;
  }
}

describe("EnginePool memory lifecycle", () => {
  beforeEach(() => {
    FakeWorker.alive = 0;
    FakeWorker.created = 0;
    vi.stubGlobal("Worker", FakeWorker);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("grows to the maximum parallelism only while work is queued, then releases idle workers", async () => {
    const pool = new EnginePool("lite", 4, 1, 16, { warmSize: 1, shrinkAfterMs: 40, releaseAfterMs: 120 });
    await pool.init();
    expect(FakeWorker.alive).toBe(1); // lazy: a single worker at start-up

    const jobs = Array.from({ length: 12 }, () => pool.analyze("8/8/8/8/8/8/8/K6k w - - 0 1", { depth: 10, multiPv: 2 }));
    const results = await Promise.all(jobs);
    expect(results).toHaveLength(12);
    expect(FakeWorker.created).toBeLessThanOrEqual(4); // never exceeds max parallelism
    expect(pool.liveWorkers).toBe(4);

    await new Promise((r) => setTimeout(r, 70));
    expect(FakeWorker.alive).toBe(1); // shrunk to the warm worker

    await new Promise((r) => setTimeout(r, 120));
    expect(FakeWorker.alive).toBe(0); // fully released while idle

    // lazily recreated on demand
    const again = await pool.analyze("8/8/8/8/8/8/8/K6k w - - 0 1", { depth: 10, multiPv: 1 });
    expect(again.lines.length).toBe(1);
    expect(FakeWorker.alive).toBe(1);

    pool.terminate();
    expect(FakeWorker.alive).toBe(0);
  });

  it("keeps only the displayed part of long principal variations", async () => {
    const pool = new EnginePool("lite", 1, 1, 16);
    const r = await pool.analyze("8/8/8/8/8/8/8/K6k w - - 0 1", { depth: 10, multiPv: 3 });
    expect(r.lines).toHaveLength(3);
    for (const l of r.lines) expect(l.pv.length).toBe(MAX_STORED_PV);
    pool.terminate();
    expect(FakeWorker.alive).toBe(0);
  });
});

describe("Recommended move selection (best move + practically equivalent moves)", () => {
  const mk = (
    lines: Array<[string, number | { mate: number; winner: "w" | "b" }, number?]>,
    turn: "w" | "b" = "w",
  ): AnalysisResult => ({
    fen: `8/8/8/8/8/8/8/K6k ${turn} - - 0 1`,
    depth: 12,
    bestMove: lines[0][0],
    lines: lines.map(([uci, ev, depth], i) => ({
      multipv: i + 1,
      depth: depth ?? 12,
      pv: [uci, "e7e5"],
      eval: typeof ev === "number" ? { kind: "cp", cp: ev } : { kind: "mate", moves: ev.mate, winner: ev.winner },
    })),
  });

  it("shows only the best move when alternatives drop more than 5 cp", () => {
    const best = equivalentBestLines(mk([["e2e4", 35], ["d2d4", 29], ["g1f3", 20]]));
    expect(best.map((l) => l.pv[0])).toEqual(["e2e4"]);
  });

  it("includes alternatives within <= 5 cp and <= 0.5% Win% for display while keeping classifier exact-tie strict", () => {
    const r = mk([["e2e4", 35], ["d2d4", 35 - DISPLAY_BEST_MAX_CP_GAP], ["g1f3", 29]]);
    expect(equivalentBestLines(r).map((l) => l.pv[0])).toEqual(["e2e4", "d2d4"]);
    // Classifier criterion (`isEquivalentBestLine`) stays strictly exact-equality.
    expect(isEquivalentBestLine(r.lines[1], r.lines[0])).toBe(false);
    expect(isDisplayEquivalentBestLine(r.lines[1], r.lines[0], "w")).toBe(true);
    expect(isDisplayEquivalentBestLine(r.lines[2], r.lines[0], "w")).toBe(false);
  });

  it("evaluates cp gap from Black's perspective when it is Black to move", () => {
    // White-POV evals: -40 is best for Black, -35 is 5 cp worse for Black (included), -34 is 6 cp worse (excluded)
    const r = mk([["e7e5", -40], ["c7c5", -35], ["d7d5", -34]], "b");
    expect(equivalentBestLines(r).map((l) => l.pv[0])).toEqual(["e7e5", "c7c5"]);
  });

  it("shows all equivalent best moves (no artificial cap) and nothing else", () => {
    const best = equivalentBestLines(mk([["e2e4", 0], ["d2d4", 0], ["g1f3", 0], ["c2c4", 0], ["b1c3", -12]]));
    expect(best.map((l) => l.pv[0])).toEqual(["e2e4", "d2d4", "g1f3", "c2c4"]);
  });

  it("treats equal forced mates as equivalent but not shallower-depth, slower mates, or cp vs mate", () => {
    const m = equivalentBestLines(
      mk([
        ["h5f7", { mate: 2, winner: "w" }],
        ["d1h5", { mate: 2, winner: "w" }],
        ["c4f7", { mate: 3, winner: "w" }],
        ["a2a3", 0, 11],
      ]),
    );
    expect(m.map((l) => l.pv[0])).toEqual(["h5f7", "d1h5"]);
    expect(sameEval({ kind: "cp", cp: 10 }, { kind: "mate", moves: 1, winner: "w" })).toBe(false);
  });

  it("does not treat a same-score line from a different search depth as an equivalent best move", () => {
    const r = mk([["e2e4", 20], ["d2d4", 20, 11]]);
    expect(isEquivalentBestLine(r.lines[1], r.lines[0])).toBe(false);
    expect(isDisplayEquivalentBestLine(r.lines[1], r.lines[0], "w")).toBe(false);
    expect(equivalentBestLines(r)).toHaveLength(1);
  });

  it("returns nothing for terminal positions without a PV", () => {
    expect(equivalentBestLines({ fen: "x", depth: 99, bestMove: null, lines: [{ multipv: 1, depth: 99, pv: [], eval: { kind: "cp", cp: 0 } }] })).toEqual([]);
    expect(equivalentBestLines(null)).toEqual([]);
  });
});
