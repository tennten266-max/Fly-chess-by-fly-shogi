import { describe, expect, it } from "vitest";
import { generateGameReport } from "../../src/lib/review/accuracy";
import type { MoveReview } from "../../src/lib/review/classification";
import { estimateGameElos, estimatePlayerElo, parseHeaderElo } from "../../src/lib/review/elo";

const dummyFeatures = {
  isCheck: false,
  isCheckmate: false,
  isForced: false,
  isCapture: false,
  movedPiece: "p" as const,
  isSacrifice: false,
  isHangingCapture: false,
};

function makeMove(
  idx: number,
  color: "w" | "b",
  classification: MoveReview["classification"],
  winDrop: number,
  winBefore = 50
): MoveReview {
  return {
    nodeId: `n${idx}`,
    san: "Nf3",
    uci: "g1f3",
    color,
    classification,
    winBefore,
    winAfter: Math.max(0, winBefore - winDrop),
    winDrop,
    features: dummyFeatures,
    explanation: "",
  };
}

describe("Estimated ELO calculation (elo.ts)", () => {
  it("returns insufficient when there are too few evaluated moves", () => {
    const moves: MoveReview[] = [
      makeMove(1, "w", "book", 0),
      makeMove(2, "b", "book", 0),
      makeMove(3, "w", "best", 0),
      makeMove(4, "b", "blunder", 45),
    ];
    const report = generateGameReport(moves);
    const est = estimatePlayerElo("w", report.white, moves, "600");
    expect(est.confidence).toBe("insufficient");
    expect(est.estimatedElo).toBeNull();
    expect(est.actualElo).toBe(600);
  });

  it("estimates higher ELO for clean high-accuracy play than blunder-heavy play and rounds to multiples of 50", () => {
    const moves: MoveReview[] = [];
    // 16 moves per side (32 plies): White plays crisp best/excellent/great moves, Black makes several blunders/mistakes
    for (let i = 0; i < 16; i++) {
      moves.push(
        makeMove(
          i * 2 + 1,
          "w",
          i < 2 ? "book" : i === 5 ? "great" : i % 3 === 0 ? "excellent" : "best",
          i < 2 ? 0 : i % 3 === 0 ? 1.8 : 0.2,
          55
        )
      );
      moves.push(
        makeMove(
          i * 2 + 2,
          "b",
          i < 2 ? "book" : i % 4 === 0 ? "blunder" : i % 2 === 0 ? "mistake" : "good",
          i < 2 ? 0 : i % 4 === 0 ? 38 : i % 2 === 0 ? 22 : 6,
          45
        )
      );
    }

    const report = generateGameReport(moves);
    const both = estimateGameElos(report);

    expect(both.white.estimatedElo).not.toBeNull();
    expect(both.black.estimatedElo).not.toBeNull();
    expect(both.white.estimatedElo! % 50).toBe(0);
    expect(both.black.estimatedElo! % 50).toBe(0);
    expect(both.white.estimatedElo!).toBeGreaterThan(both.black.estimatedElo! + 600);
    expect(both.white.estimatedElo!).toBeGreaterThanOrEqual(2000);
    expect(both.black.estimatedElo!).toBeLessThanOrEqual(1100);
  });

  it("computes deltaFromActual when valid header ratings are provided", () => {
    const moves: MoveReview[] = [];
    for (let i = 0; i < 12; i++) {
      moves.push(makeMove(i * 2 + 1, "w", i === 0 ? "book" : "best", 0.5, 52));
      moves.push(makeMove(i * 2 + 2, "b", i === 0 ? "book" : i % 3 === 0 ? "blunder" : "inaccuracy", i % 3 === 0 ? 40 : 12, 48));
    }
    const report = generateGameReport(moves);
    const both = estimateGameElos(report, "572", "550");

    expect(both.white.actualElo).toBe(572);
    expect(both.black.actualElo).toBe(550);
    expect(both.white.estimatedElo).toBeGreaterThan(572);
    expect(both.white.deltaFromActual).toBe(both.white.estimatedElo! - 572);
    expect(both.black.estimatedElo).toBeLessThan(both.white.estimatedElo!);
  });

  it("parses valid header ratings and rejects placeholders", () => {
    expect(parseHeaderElo("572")).toBe(572);
    expect(parseHeaderElo("?")).toBeNull();
    expect(parseHeaderElo("")).toBeNull();
    expect(parseHeaderElo(undefined)).toBeNull();
  });

  it("preserves difference between good and near-perfect play even when both exceed low recorded ratings", () => {
    const moves: MoveReview[] = [];
    for (let i = 0; i < 16; i++) {
      // White (572): solid ~87% play with a mistake + miss + 2 inaccuracies
      const wClass =
        i < 2 ? "book" : i === 6 ? "mistake" : i === 9 ? "miss" : i === 11 || i === 13 ? "inaccuracy" : "best";
      const wDrop = wClass === "mistake" ? 16 : wClass === "miss" ? 18 : wClass === "inaccuracy" ? 7 : 0.4;
      moves.push(makeMove(i * 2 + 1, "w", wClass, wDrop, 50));

      // Black (550): cleaner ~94% play with mostly best moves
      const bClass = i < 2 ? "book" : i === 8 ? "inaccuracy" : "best";
      const bDrop = bClass === "inaccuracy" ? 6 : 0.2;
      moves.push(makeMove(i * 2 + 2, "b", bClass, bDrop, 50));
    }
    const report = generateGameReport(moves);
    const both = estimateGameElos(report, "572", "550");
    expect(both.black.estimatedElo!).toBeGreaterThan(both.white.estimatedElo!);
  });
});
