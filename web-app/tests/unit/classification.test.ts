import { describe, expect, it } from "vitest";
import { isBookMove, identifyOpening } from "../../src/lib/review/book";
import { detectSacrifice, extractMoveFeatures } from "../../src/lib/review/features";
import { classifyMove, CLASSIFICATIONS } from "../../src/lib/review/classification";
import { generateGameReport, moveAccuracy } from "../../src/lib/review/accuracy";
import type { AnalysisResult } from "../../src/lib/engine/stockfish";

describe("Opening Book", () => {
  it("identifies standard Italian game moves as book", () => {
    const italian = ["e4", "e5", "Nf3", "Nc6", "Bc4"];
    expect(isBookMove(italian, 0)).toBe(true);
    expect(isBookMove(italian, 1)).toBe(true);
    expect(isBookMove(italian, 4)).toBe(true);

    const op = identifyOpening(italian);
    expect(op?.name).toBe("Italian Game");
  });

  it("returns false for non-book offbeat move", () => {
    const offbeat = ["h4", "a5"];
    expect(isBookMove(offbeat, 0)).toBe(false);
  });
});

describe("Feature Extraction & Sacrifices", () => {
  it("detects check and legal move counts", () => {
    // Scholar's mate delivery: Qxf7#
    const fen = "r1bqkb1r/pppp1ppp/2n5/4p3/2B1n3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 0 5";
    const feat = extractMoveFeatures(fen, { from: "f3", to: "f7", piece: "q" });
    expect(feat.isCheck).toBe(true);
    expect(feat.isCheckmate).toBe(true);
  });

  it("detects piece sacrifice when rook is offered into enemy pawn attack", () => {
    // White: Ke1, Ra1. Black: Ke8, pawn on b6.
    const fen = "4k3/8/1p6/8/8/8/8/R3K3 w - - 0 1";
    // Ra5: square a5 is attacked by pawn b6
    const { isSacrifice } = detectSacrifice(fen, "a1", "a5", "r");
    expect(isSacrifice).toBe(true);
  });
});

describe("Move Classification", () => {
  const dummyAnalysis = (evalCp: number, pvMove: string): AnalysisResult => ({
    fen: "mock",
    depth: 18,
    bestMove: pvMove,
    lines: [
      { multipv: 1, depth: 18, eval: { kind: "cp", cp: evalCp }, pv: [pvMove] },
      { multipv: 2, depth: 18, eval: { kind: "cp", cp: evalCp - 200 }, pv: ["g1f3"] },
    ],
  });

  it("classifies book move as book", () => {
    const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const move = { id: "1", san: "e4", uci: "e2e4", color: "w" as const, from: "e2", to: "e4" };
    const rev = classifyMove(fen, move, dummyAnalysis(20, "e2e4"), dummyAnalysis(20, "e7e5"), ["e4"], 0);
    expect(rev.classification).toBe("book");
  });

  it("classifies engine top move as best", () => {
    const fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
    const move = { id: "2", san: "e3", uci: "e2e3", color: "w" as const, from: "e2", to: "e3" };
    const rev = classifyMove(fen, move, dummyAnalysis(50, "e2e3"), dummyAnalysis(50, "e8e7"), ["h3", "h6", "e3"], 2);
    expect(rev.classification).toBe("best");
  });

  it("classifies big win drop as blunder", () => {
    const fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
    const move = { id: "3", san: "Kf2", uci: "e1f2", color: "w" as const, from: "e1", to: "f2" };
    const before: AnalysisResult = {
      fen: "mock",
      depth: 18,
      bestMove: "e2e4",
      lines: [{ multipv: 1, depth: 18, eval: { kind: "cp", cp: 500 }, pv: ["e2e4"] }],
    };
    const after: AnalysisResult = {
      fen: "mock",
      depth: 18,
      bestMove: "e8d7",
      lines: [{ multipv: 1, depth: 18, eval: { kind: "cp", cp: -500 }, pv: ["e8d7"] }],
    };
    const rev = classifyMove(fen, move, before, after, ["h3", "h6", "Kf2"], 2);
    expect(rev.classification).toBe("blunder");
  });

  it("has metadata for all classifications", () => {
    for (const key of Object.keys(CLASSIFICATIONS)) {
      expect(CLASSIFICATIONS[key as keyof typeof CLASSIFICATIONS].label).toBeTruthy();
      expect(CLASSIFICATIONS[key as keyof typeof CLASSIFICATIONS].glyph).toBeTruthy();
      expect(CLASSIFICATIONS[key as keyof typeof CLASSIFICATIONS].color).toBeTruthy();
    }
  });
});

describe("Accuracy & Report", () => {
  it("calculates accurate scores", () => {
    expect(moveAccuracy(0)).toBe(100);
    expect(moveAccuracy(0, true)).toBe(100);
    expect(moveAccuracy(50)).toBeLessThan(50);
  });

  it("generates game report with accuracy and counts", () => {
    const dummyFeatures = {
      isCheck: false,
      isCheckmate: false,
      isForced: false,
      isCapture: false,
      movedPiece: "p" as const,
      isSacrifice: false,
      isHangingCapture: false,
    };

    const report = generateGameReport([
      {
        nodeId: "1",
        san: "e4",
        uci: "e2e4",
        color: "w",
        classification: "book",
        winBefore: 50,
        winAfter: 50,
        winDrop: 0,
        features: dummyFeatures,
        explanation: "",
      },
      {
        nodeId: "2",
        san: "e5",
        uci: "e7e5",
        color: "b",
        classification: "best",
        winBefore: 50,
        winAfter: 50,
        winDrop: 0,
        features: dummyFeatures,
        explanation: "",
      },
      {
        nodeId: "3",
        san: "Qh5",
        uci: "d1h5",
        color: "w",
        classification: "blunder",
        winBefore: 50,
        winAfter: 10,
        winDrop: 40,
        features: dummyFeatures,
        explanation: "",
      },
    ]);

    expect(report.white.counts.book).toBe(1);
    expect(report.white.counts.blunder).toBe(1);
    expect(report.black.counts.best).toBe(1);
    expect(report.black.accuracy).toBe(100);
    expect(report.white.accuracy).toBeLessThan(70);
  });
});
