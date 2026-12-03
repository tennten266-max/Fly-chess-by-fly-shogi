import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AnalysisResult } from "../../src/lib/engine/stockfish";
import { parsePgn } from "../../src/lib/chess/pgn";
import { treeFromGame } from "../../src/lib/chess/game-tree";
import { computeGameReviews, type MoveReview } from "../../src/lib/review/classification";
import type { PlayerStats } from "../../src/lib/review/accuracy";
import { estimateGameElos, estimatePlayerElo, isBotIdentity } from "../../src/lib/review/elo";
import { STATS_ORDER, type Classification } from "../../src/lib/review/types";

interface BenchmarkFixtureGame {
  id: string;
  whiteElo?: string;
  blackElo?: string;
  whiteName?: string;
  blackName?: string;
  event?: string;
  chessCom: {
    whiteAccuracy: number;
    blackAccuracy: number;
    whiteElo?: number;
    blackElo?: number;
    whiteCounts?: Record<Classification, number>;
    blackCounts?: Record<Classification, number>;
  };
  legacyBefore?: {
    whiteAccuracy: number;
    blackAccuracy: number;
    whiteElo: number;
    blackElo: number;
    whiteCounts: Record<Classification, number>;
    blackCounts: Record<Classification, number>;
  };
  pgn: string;
}

interface BenchmarkFixture {
  games: BenchmarkFixtureGame[];
  results: Record<string, AnalysisResult>;
}

const fixturePath = path.resolve(__dirname, "../fixtures/benchmark-games.json");
const fixture: BenchmarkFixture = JSON.parse(fs.readFileSync(fixturePath, "utf-8"));

const dummyFeatures = {
  isCheck: false,
  isCheckmate: false,
  isForced: false,
  isCapture: false,
  movedPiece: "p" as const,
  isSacrifice: false,
  isHangingCapture: false,
};

function l1CountDistance(a: Record<string, number>, b: Record<string, number>): number {
  return STATS_ORDER.reduce((sum, k) => sum + Math.abs((a[k] ?? 0) - (b[k] ?? 0)), 0);
}

describe("Chess.com Benchmark Regression & Multi-Game Calibration", () => {
  it("dramatically reduces classification, accuracy, and ELO discrepancy on Benchmark 0 (109-ply Live Chess)", () => {
    const g = fixture.games[0];
    const parsed = parsePgn(g.pgn).games[0];
    const tree = treeFromGame(parsed);
    const report = computeGameReviews(tree, fixture.results);
    const elos = estimateGameElos(report, g.whiteElo, g.blackElo, {
      whiteName: g.whiteName,
      blackName: g.blackName,
      event: g.event,
    });

    const before = g.legacyBefore!;
    const cc = g.chessCom;

    expect(report.moves.length).toBe(109);
    for (const m of report.moves) {
      expect(typeof m.cpl).toBe("number");
      expect(m.cpl!).toBeGreaterThanOrEqual(0);
    }
    expect(report.white.acpl!).toBeGreaterThan(0);
    expect(report.black.acpl!).toBeGreaterThan(report.white.acpl!);

    const prevAccErr =
      Math.abs(before.whiteAccuracy - cc.whiteAccuracy) +
      Math.abs(before.blackAccuracy - cc.blackAccuracy);
    const newAccErr =
      Math.abs(report.white.accuracy - cc.whiteAccuracy) +
      Math.abs(report.black.accuracy - cc.blackAccuracy);

    expect(newAccErr).toBeLessThan(prevAccErr * 0.35);
    expect(report.white.accuracy).toBeGreaterThan(report.black.accuracy);
    expect(Math.abs(report.white.accuracy - cc.whiteAccuracy)).toBeLessThanOrEqual(4.0);
    expect(Math.abs(report.black.accuracy - cc.blackAccuracy)).toBeLessThanOrEqual(7.0);

    const prevCountL1 =
      l1CountDistance(before.whiteCounts, cc.whiteCounts!) +
      l1CountDistance(before.blackCounts, cc.blackCounts!);
    const newCountL1 =
      l1CountDistance(report.white.counts, cc.whiteCounts!) +
      l1CountDistance(report.black.counts, cc.blackCounts!);
    expect(newCountL1).toBeLessThan(prevCountL1 * 0.3);

    expect(report.white.counts.book).toBe(5);
    expect(report.black.counts.book).toBe(4);
    expect(report.white.counts.brilliant).toBe(0);
    expect(report.white.counts.great).toBe(1);
    expect(report.black.counts.great).toBe(0);
    expect(report.white.counts.best).toBeLessThanOrEqual(23);
    expect(report.black.counts.best).toBeLessThanOrEqual(20);

    // Key tactical moments
    expect(report.moves[23].classification).toBe("blunder"); // 12... Bd6
    expect(report.moves[24].classification).toBe("great");   // 13. c5
    expect(report.moves[34].classification).toBe("best");    // 18. Rxd5 (recapture, not Great)
    expect(report.moves[94].classification).toBe("miss");    // 48. Qh4+ (missed mate in 4)

    expect(elos.white.estimatedElo!).toBeGreaterThan(elos.black.estimatedElo!);
    expect(Math.abs(elos.white.estimatedElo! - cc.whiteElo!)).toBeLessThanOrEqual(100);
    expect(Math.abs(elos.black.estimatedElo! - cc.blackElo!)).toBeLessThanOrEqual(100);
  });

  it("accurately evaluates Additional Benchmark 1 (Poseidon-BOT 75-ply stalemate draw: 74.2%/67.1%, ELO 1300/550)", () => {
    const g = fixture.games[1];
    expect(g.id).toBe("benchmark_poseidon_bot");
    const parsed = parsePgn(g.pgn).games[0];
    const tree = treeFromGame(parsed);
    const report = computeGameReviews(tree, fixture.results);
    const elos = estimateGameElos(report, g.whiteElo, g.blackElo, {
      whiteName: g.whiteName,
      blackName: g.blackName,
      event: g.event,
    });

    const cc = g.chessCom;

    // 1) Accuracy reflects stalemate throw (38. d6) & middlegame swings without collapsing or inflating to 90%
    expect(report.white.accuracy).toBeGreaterThan(report.black.accuracy);
    expect(Math.abs(report.white.accuracy - cc.whiteAccuracy)).toBeLessThanOrEqual(4.5);
    expect(Math.abs(report.black.accuracy - cc.blackAccuracy)).toBeLessThanOrEqual(8.0);

    // 2) Classification accuracy on Poseidon-BOT game
    expect(report.white.counts.book).toBe(3);
    expect(report.black.counts.book).toBe(3);
    expect(report.white.counts.great).toBe(1);   // 16. c4!
    expect(report.black.counts.great).toBe(0);
    expect(report.white.counts.miss).toBe(1);    // 18. g3 missed punishment
    expect(report.white.counts.blunder).toBe(2); // 17. Re1 & 38. d6 stalemate
    expect(report.black.counts.miss).toBe(2);    // 17... Bxh4 & 18... Bf6 missed hanging Ne5
    expect(report.black.counts.blunder).toBe(0);
    expect(report.black.counts.best).toBeLessThanOrEqual(7); // Bot played very few Best moves

    // Last move 38. d6 (stalemate from Mate in 3) must be Blunder
    const lastMove = report.moves[report.moves.length - 1];
    expect(lastMove.san).toBe("d6");
    expect(lastMove.classification).toBe("blunder");

    // 3) Estimated ELO: White ~1200..1350 vs Black ~500..700 (reflecting competitive dominance vs bot's low Best rate)
    expect(elos.white.estimatedElo!).toBeGreaterThanOrEqual(1150);
    expect(elos.white.estimatedElo!).toBeLessThanOrEqual(1400);
    expect(elos.black.estimatedElo!).toBeGreaterThanOrEqual(450);
    expect(elos.black.estimatedElo!).toBeLessThanOrEqual(700);
    expect(elos.white.estimatedElo! - elos.black.estimatedElo!).toBeGreaterThanOrEqual(500);

    // 4) Bot nominal setting ELO must NEVER distort actual Stockfish-derived ELO
    expect(isBotIdentity("Poseidon-BOT", "Play vs Bot")).toBe(true);
    expect(isBotIdentity("SHO0OTA", "Play vs Bot")).toBe(false);
    const withFakeBotHeader = estimateGameElos(report, undefined, "1600", {
      whiteName: "HumanPlayer",
      blackName: "Poseidon-BOT",
      event: "Play vs Bot",
    });
    expect(withFakeBotHeader.black.actualElo).toBeNull();
    expect(withFakeBotHeader.black.estimatedElo).toBe(elos.black.estimatedElo);
  });

  it("distinguishes tactical-miss profiles from late-endgame slips at ~74%/67% Accuracy (Additional Benchmark 2)", () => {
    // Benchmark 2 numerical profile: White 74.1% (4 Misses, 0 Great), Black 66.9% (3 Mistakes, 3 Misses, 1 Blunder)
    const makeSynthSide = (
      color: "w" | "b",
      accuracy: number,
      counts: Omit<Record<Classification, number>, "forced">,
      endgameBestCount = 0
    ): { stats: PlayerStats; moves: MoveReview[] } => {
      const moves: MoveReview[] = [];
      let idx = 0;
      const push = (kind: Classification, n: number, loss: number, wb = 50, wa = Math.max(0, 50 - loss)) => {
        for (let i = 0; i < n; i++) {
          moves.push({
            nodeId: `${color}_${++idx}`,
            san: "Nf3",
            uci: "g1f3",
            color,
            classification: kind,
            winBefore: wb,
            winAfter: wa,
            winDrop: loss,
            effectiveLoss: loss,
            accuracyLoss: loss,
            features: dummyFeatures,
            explanation: "",
          });
        }
      };

      push("book", counts.book, 0, 50, 50);
      push("brilliant", counts.brilliant, 0, 55, 78);
      push("great", counts.great, 0, 58, 76);
      push("best", Math.max(0, counts.best - endgameBestCount), 0, 50, 53);
      push("best", endgameBestCount, 0, 5, 4); // already-decided endgame king moves
      push("excellent", counts.excellent, 0.9, 52, 51.1);
      push("good", counts.good, 3.2, 52, 48.8);
      push("inaccuracy", counts.inaccuracy, 7.2, 50, 42.8);
      push("mistake", counts.mistake, 14.5, 48, 33.5);
      push("miss", counts.miss, 18.5, 68, 49.5);
      push("blunder", counts.blunder, 32.0, 52, 20.0);

      const fullCounts = { ...counts, forced: 0 };
      return {
        stats: { accuracy, counts: fullCounts, totalMoves: moves.length },
        moves,
      };
    };

    const b2White = makeSynthSide("w", 74.1, {
      brilliant: 0,
      great: 0,
      book: 3,
      best: 12,
      excellent: 14,
      good: 5,
      inaccuracy: 1,
      mistake: 0,
      miss: 4,
      blunder: 0,
    }, 3);

    const b2Black = makeSynthSide("b", 66.9, {
      brilliant: 0,
      great: 0,
      book: 2,
      best: 12,
      excellent: 8,
      good: 3,
      inaccuracy: 2,
      mistake: 3,
      miss: 3,
      blunder: 1,
    }, 7);

    // Benchmark 1 White (74.2% accuracy, 1 Great, late-endgame stalemate) had ~1250 ELO.
    // Benchmark 2 White (74.1% accuracy, 0 Great, 4 middlegame tactical Misses) must evaluate lower (~950..1200).
    const b1Game = fixture.games[1];
    const b1Report = computeGameReviews(treeFromGame(parsePgn(b1Game.pgn).games[0]), fixture.results);
    const b1WhiteElo = estimatePlayerElo("w", b1Report.white, b1Report.moves).estimatedElo!;

    const b2WhiteUnrated = estimatePlayerElo("w", b2White.stats, b2White.moves).estimatedElo!;
    const b2BlackRated = estimatePlayerElo("b", b2Black.stats, b2Black.moves, "250").estimatedElo!;

    expect(b2WhiteUnrated).toBeLessThan(b1WhiteElo);
    expect(b2WhiteUnrated).toBeGreaterThanOrEqual(950);
    expect(b2BlackRated).toBeLessThanOrEqual(250);
    expect(b2WhiteUnrated - b2BlackRated).toBeGreaterThanOrEqual(750);
  });

  it("generalizes across all 5 full games (10 player performances) without overfitting", () => {
    let totalAbsAccDiff = 0;
    let count = 0;
    const summaries: Array<{ id: string; wAcc: number; bAcc: number; wElo: number; bElo: number }> = [];

    for (const g of fixture.games) {
      const parsed = parsePgn(g.pgn).games[0];
      const tree = treeFromGame(parsed);
      const report = computeGameReviews(tree, fixture.results);
      const elos = estimateGameElos(report, g.whiteElo, g.blackElo, {
        whiteName: g.whiteName,
        blackName: g.blackName,
        event: g.event,
      });

      totalAbsAccDiff += Math.abs(report.white.accuracy - g.chessCom.whiteAccuracy);
      totalAbsAccDiff += Math.abs(report.black.accuracy - g.chessCom.blackAccuracy);
      count += 2;

      summaries.push({
        id: g.id,
        wAcc: report.white.accuracy,
        bAcc: report.black.accuracy,
        wElo: elos.white.estimatedElo!,
        bElo: elos.black.estimatedElo!,
      });
    }

    const mae = totalAbsAccDiff / count;
    expect(mae).toBeLessThan(6.5);

    const highGame = summaries[0]; // 82.5% / 76.0%
    const lowGame = summaries[4];  // 58.1% / 52.9%
    expect(highGame.wAcc).toBeGreaterThan(lowGame.wAcc + 12);
    expect(highGame.bAcc).toBeGreaterThan(lowGame.bAcc + 12);
    expect(highGame.wElo).toBeGreaterThan(lowGame.wElo + 300);
  });

  it("is strictly invariant to human player names and PGN result headers", () => {
    const g = fixture.games[0];
    const alteredPgn = g.pgn
      .replace('[White "BenchmarkWhite_1"]', '[White "MagnusCarlsen"]')
      .replace('[Black "BenchmarkBlack_1"]', '[Black "RandomHuman"]')
      .replace('[Result "1-0"]', '[Result "0-1"]');

    const repA = computeGameReviews(treeFromGame(parsePgn(g.pgn).games[0]), fixture.results);
    const repB = computeGameReviews(treeFromGame(parsePgn(alteredPgn).games[0]), fixture.results);

    expect(repB.white.accuracy).toBe(repA.white.accuracy);
    expect(repB.black.accuracy).toBe(repA.black.accuracy);
    expect(repB.white.counts).toEqual(repA.white.counts);
    expect(repB.black.counts).toEqual(repA.black.counts);

    const eloA = estimateGameElos(repA, g.whiteElo, g.blackElo, { whiteName: "BenchmarkWhite_1", blackName: "BenchmarkBlack_1" });
    const eloB = estimateGameElos(repB, g.whiteElo, g.blackElo, { whiteName: "MagnusCarlsen", blackName: "RandomHuman" });
    expect(eloB.white.estimatedElo).toBe(eloA.white.estimatedElo);
    expect(eloB.black.estimatedElo).toBe(eloA.black.estimatedElo);
  });
});
