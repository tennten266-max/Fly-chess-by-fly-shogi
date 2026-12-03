import { describe, expect, it } from "vitest";
import { parsePgn } from "../../src/lib/chess/pgn";
import { treeFromGame } from "../../src/lib/chess/game-tree";
import { SAMPLE_PGN } from "../../src/lib/chess/sample";
import { forcedResult, planReview } from "../../src/lib/review/plan";
import { reviewPoolSize } from "../../src/lib/engine/stockfish";
import { CLASSIFICATION_META, STATS_ORDER } from "../../src/lib/review/types";
import { AUTOPLAY_SPEEDS, DEFAULT_SETTINGS } from "../../src/lib/store/app-store";
import { ALT_ARROW_COLOR, ARROW_COLORS, BEST_ARROW_COLOR } from "../../src/components/analysis/EngineLines";

const treeOf = (pgn: string) => treeFromGame(parsePgn(pgn).games[0]);

describe("review planner (speed-ups)", () => {
  it("uses cheap searches for book positions and deep searches afterwards", () => {
    const plan = planReview(treeOf(SAMPLE_PGN));
    // 1. e4 e5 2. Nf3 d6 (Philidor) are book: start position + first plies are shallow
    expect(plan[0].mode).toBe("shallow");
    expect(plan[1].mode).toBe("shallow");
    expect(plan.some((p) => p.mode === "deep")).toBe(true);
    // the game ends in checkmate → no engine needed for the last position
    expect(plan[plan.length - 1].mode).toBe("terminal");
    // fewer deep searches than positions
    expect(plan.filter((p) => p.mode === "deep").length).toBeLessThan(plan.length);
  });

  it("skips the engine for positions with a single legal move", () => {
    const pgn = `[SetUp "1"]\n[FEN "6k1/8/8/8/8/8/6q1/7K w - - 0 1"]\n\n1. Kxg2 1/2-1/2`;
    const plan = planReview(treeOf(pgn));
    expect(plan[0].mode).toBe("forced");
    expect(plan[0].forcedUci).toBe("h1g2");
    expect(plan[1].mode).toBe("terminal"); // K vs K
  });

  it("builds a forced result from the next position", () => {
    const r = forcedResult("fen", "h1g2", {
      fen: "next",
      depth: 12,
      bestMove: "g8f7",
      lines: [{ multipv: 1, depth: 12, pv: ["g8f7"], eval: { kind: "cp", cp: 0 } }],
    });
    expect(r.bestMove).toBe("h1g2");
    expect(r.lines[0].pv).toEqual(["h1g2", "g8f7"]);
    expect(r.depth).toBe(12);
  });

  it("deduplicates repeated positions", () => {
    const plan = planReview(treeOf("1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 *"));
    const keys = plan.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("sizes the review pool for parallel workers (Full = 1)", () => {
    expect(reviewPoolSize("full")).toBe(1);
    expect(reviewPoolSize("lite")).toBeGreaterThanOrEqual(1);
    expect(reviewPoolSize("lite")).toBeLessThanOrEqual(6);
  });

  it("uses fast review defaults", () => {
    expect(DEFAULT_SETTINGS.engine.variant).toBe("lite");
    expect(DEFAULT_SETTINGS.engine.reviewDepth).toBeLessThanOrEqual(12);
    expect(DEFAULT_SETTINGS.engine.reviewMoveTimeMs).toBeGreaterThan(0);
  });
});

describe("UI constants", () => {
  it("halves animation and autoplay speeds (durations doubled)", () => {
    expect(DEFAULT_SETTINGS.animationMs).toBe(320);
    expect(DEFAULT_SETTINGS.autoplayMs).toBe(2400);
    expect(AUTOPLAY_SPEEDS.map(([ms]) => ms)).toEqual([5000, 2400, 1400, 700]);
  });

  it("colours the best candidate green and alternatives light blue", () => {
    expect(ARROW_COLORS[0]).toBe(BEST_ARROW_COLOR);
    expect(ARROW_COLORS[1]).toBe(ALT_ARROW_COLOR);
    expect(ARROW_COLORS[2]).toBe(ALT_ARROW_COLOR);
  });

  it("lists the overview classifications in the requested order with Japanese labels", () => {
    expect(STATS_ORDER).toEqual(["brilliant", "great", "book", "best", "excellent", "good", "inaccuracy", "mistake", "miss", "blunder"]);
    expect(STATS_ORDER.map((k) => CLASSIFICATION_META[k].labelJa)).toEqual([
      "絶妙手",
      "好手",
      "定跡",
      "最善手",
      "とても好手",
      "良好手",
      "やや悪手",
      "悪手",
      "見逃し",
      "大悪手",
    ]);
  });
});
