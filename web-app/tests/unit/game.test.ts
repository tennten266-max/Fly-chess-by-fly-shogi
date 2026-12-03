import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import {
  applyMove,
  describeResult,
  flyColor,
  isFlyTurn,
  isHumanTurn,
  newGame,
  replay,
  detectEnd,
  resign,
  sideToMove,
  type GameState,
} from "@/lib/game/game";

const play = (g: GameState, ucis: string[], first: "human" | "fly") => {
  let s = g;
  let mover = first;
  for (const u of ucis) {
    const r = applyMove(s, u, mover);
    if (!r.ok) throw new Error(`${u}: ${r.error}`);
    s = r.state;
    mover = mover === "human" ? "fly" : "human";
  }
  return s;
};

describe("colour assignment", () => {
  it("human is White when rng < 0.5 and moves first", () => {
    const g = newGame(1, () => 0.1);
    expect(g.humanColor).toBe("w");
    expect(flyColor(g)).toBe("b");
    expect(isHumanTurn(g)).toBe(true);
    expect(isFlyTurn(g)).toBe(false);
  });

  it("human is Black when rng >= 0.5, so Fly Chess (White) moves first", () => {
    const g = newGame(1, () => 0.9);
    expect(g.humanColor).toBe("b");
    expect(isFlyTurn(g)).toBe(true);
    expect(isHumanTurn(g)).toBe(false);
    expect(applyMove(g, "e2e4", "human").ok).toBe(false);
    expect(applyMove(g, "e2e4", "fly").ok).toBe(true);
  });

  it("is randomised per game and roughly balanced with Math.random", () => {
    let white = 0;
    const N = 4000;
    for (let i = 0; i < N; i++) if (newGame(i).humanColor === "w") white++;
    expect(white / N).toBeGreaterThan(0.45);
    expect(white / N).toBeLessThan(0.55);
  });

  it("colour never changes during a game", () => {
    const g = play(newGame(7, () => 0.2), ["e2e4", "e7e5", "g1f3"], "human");
    expect(g.humanColor).toBe("w");
    expect(g.id).toBe(7);
  });
});

describe("move validation", () => {
  it("rejects illegal moves, wrong turn and malformed UCI", () => {
    const g = newGame(1, () => 0.1);
    expect(applyMove(g, "e2e5", "human").ok).toBe(false);
    expect(applyMove(g, "e2e4", "fly").ok).toBe(false);
    expect(applyMove(g, "zz99", "human").ok).toBe(false);
  });

  it("alternates human / fly and records who moved", () => {
    const g = play(newGame(1, () => 0.1), ["e2e4", "c7c5"], "human");
    expect(g.moves.map((m) => m.by)).toEqual(["human", "fly"]);
    expect(sideToMove(g)).toBe("w");
  });

  it("handles castling, en passant and promotion", () => {
    let g = play(newGame(1, () => 0.1), ["e2e4", "a7a6", "e4e5", "d7d5", "e5d6"], "human");
    expect(g.moves[4].isCapture).toBe(true); // en passant
    g = play(newGame(2, () => 0.1), ["g1f3", "a7a6", "g2g3", "a6a5", "f1g2", "a5a4", "e1g1"], "human");
    expect(g.moves[6].isCastle).toBe(true);
    const promo = replay(["h2h4", "g7g5", "h4g5", "h7h6", "g5h6", "f8g7", "h6g7", "a7a6"]);
    expect(promo.moves({ verbose: true }).some((m) => m.promotion === "q")).toBe(true);
  });
});

describe("game end", () => {
  it("detects checkmate (fool's mate) and freezes the board", () => {
    const g = play(newGame(1, () => 0.9), ["f2f3", "e7e5", "g2g4", "d8h4"], "fly");
    expect(g.status).toMatchObject({ kind: "over", reason: "checkmate", winner: "b", result: "0-1" });
    expect(describeResult(g)).toBe("あなたの勝ち（チェックメイト）");
    expect(isHumanTurn(g)).toBe(false);
    expect(isFlyTurn(g)).toBe(false);
    expect(applyMove(g, "a2a3", "fly").ok).toBe(false);
  });

  it("detects threefold repetition from the full move history", () => {
    const g = play(newGame(1, () => 0.1), ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8"], "human");
    expect(g.status).toMatchObject({ kind: "over", reason: "threefold", winner: null });
  });

  it("detects stalemate and insufficient material", () => {
    expect(detectEnd(new Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"))).toMatchObject({ reason: "stalemate" });
    expect(detectEnd(new Chess("8/8/8/4k3/8/8/4K3/8 w - - 0 1"))).toMatchObject({ reason: "insufficient" });
    expect(detectEnd(new Chess("8/8/8/4k3/8/8/4K2R/8 w - - 100 80"))).toMatchObject({ reason: "fifty" });
  });

  it("resignation makes the resigning side lose and is idempotent", () => {
    const g = newGame(1, () => 0.1);
    const r = resign(g, g.humanColor);
    expect(r.status).toMatchObject({ kind: "over", reason: "resign", winner: "b", result: "0-1" });
    expect(describeResult(r)).toBe("Fly Chess の勝ち（投了）");
    expect(resign(r, "b")).toBe(r);
    expect(applyMove(r, "e2e4", "human").ok).toBe(false);
  });
});
