import { describe, expect, it } from "vitest";
import { evalToNumber, fenKey, formatEval, formatEvalShort, parseBestMove, parseInfo, toWhiteEval } from "@/lib/engine/uci";
import { engineFile } from "@/lib/engine/stockfish";
import { pvToSan, uciToSan } from "@/lib/chess/pv";
import { winPercent, winPercentFromCp } from "@/lib/review/win";

describe("UCI parsing", () => {
  it("parses a multipv info line", () => {
    const l = parseInfo(
      "info depth 20 seldepth 31 multipv 2 score cp -35 nodes 123456 nps 987654 hashfull 12 tbhits 0 time 125 pv e7e5 g1f3 b8c6",
    );
    expect(l).toEqual({
      depth: 20,
      seldepth: 31,
      multipv: 2,
      score: { type: "cp", value: -35 },
      nodes: 123456,
      nps: 987654,
      timeMs: 125,
      pv: ["e7e5", "g1f3", "b8c6"],
    });
  });

  it("parses mate scores and bounds", () => {
    expect(parseInfo("info depth 5 score mate -2 pv a1a2")?.score).toEqual({ type: "mate", value: -2 });
    expect(parseInfo("info depth 5 score cp 10 lowerbound pv a1a2")?.score.bound).toBe("lower");
  });

  it("ignores non-score info lines", () => {
    expect(parseInfo("info string NNUE evaluation using nn.bin")).toBeNull();
    expect(parseInfo("info depth 3 currmove e2e4 currmovenumber 1")).toBeNull();
    expect(parseInfo("readyok")).toBeNull();
  });

  it("parses bestmove", () => {
    expect(parseBestMove("bestmove e2e4 ponder e7e5")).toEqual({ best: "e2e4", ponder: "e7e5" });
    expect(parseBestMove("bestmove (none)")).toEqual({ best: null, ponder: undefined });
  });

  it("converts to white perspective", () => {
    expect(toWhiteEval({ type: "cp", value: 50 }, "b")).toEqual({ kind: "cp", cp: -50 });
    expect(toWhiteEval({ type: "mate", value: 3 }, "b")).toEqual({ kind: "mate", moves: 3, winner: "b" });
    expect(toWhiteEval({ type: "mate", value: -1 }, "b")).toEqual({ kind: "mate", moves: 1, winner: "w" });
    expect(toWhiteEval({ type: "mate", value: 0 }, "w")).toEqual({ kind: "mate", moves: 0, winner: "b" });
  });

  it("formats evaluations", () => {
    expect(formatEval({ kind: "cp", cp: 45 })).toBe("+0.45");
    expect(formatEval({ kind: "cp", cp: -120 })).toBe("-1.20");
    expect(formatEval({ kind: "cp", cp: 0 })).toBe("0.00");
    expect(formatEval({ kind: "mate", moves: 3, winner: "w" })).toBe("M3");
    expect(formatEval({ kind: "mate", moves: 2, winner: "b" })).toBe("-M2");
    expect(formatEvalShort({ kind: "cp", cp: 1234 })).toBe("12");
    expect(formatEvalShort({ kind: "cp", cp: -45 })).toBe("0.5");
    expect(evalToNumber({ kind: "mate", moves: 1, winner: "w" })).toBeGreaterThan(evalToNumber({ kind: "mate", moves: 5, winner: "w" }));
  });

  it("builds fen keys and engine file names", () => {
    expect(fenKey("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")).toBe("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -");
    expect(engineFile("full", true)).toBe("/engine/stockfish-19.js");
    expect(engineFile("lite", false)).toBe("/engine/stockfish-19-lite-single.js");
  });
});

describe("PV conversion", () => {
  it("converts UCI PV to SAN with move numbers", () => {
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const pv = pvToSan(start, ["e2e4", "e7e5", "g1f3"]);
    expect(pv.map((m) => m.san)).toEqual(["e4", "e5", "Nf3"]);
    expect(pv.map((m) => m.prefix)).toEqual(["1.", "", "2."]);
    const blackFirst = pvToSan("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", ["c7c5", "g1f3"]);
    expect(blackFirst.map((m) => m.prefix)).toEqual(["1...", "2."]);
    expect(uciToSan(start, "e2e5")).toBeNull();
  });
});

describe("win percent", () => {
  it("is symmetric and bounded", () => {
    expect(winPercentFromCp(0)).toBeCloseTo(50);
    expect(winPercentFromCp(100) + winPercentFromCp(-100)).toBeCloseTo(100);
    expect(winPercentFromCp(300)).toBeGreaterThan(70);
    expect(winPercent({ kind: "mate", moves: 2, winner: "b" })).toBe(0);
  });
});
