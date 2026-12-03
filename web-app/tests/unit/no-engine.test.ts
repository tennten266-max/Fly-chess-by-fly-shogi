/**
 * Static guarantees for the game UI:
 * - no chess engine (Stockfish) is imported or loaded anywhere in web-app/src;
 * - the analysis / PGN / review features from Chess_review are gone;
 * - the only move source for Fly Chess is the /api/fly/think endpoint.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..", "src");
const PKG = JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf-8")) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

const sources = files(SRC).filter((f) => /\.(ts|tsx|css)$/.test(f));
const code = sources.map((f) => ({ f, text: readFileSync(f, "utf-8") }));

describe("game UI has no decision engine besides the SNN", () => {
  it("does not depend on the stockfish package", () => {
    expect(PKG.dependencies.stockfish).toBeUndefined();
    expect(PKG.devDependencies.stockfish).toBeUndefined();
  });

  it("never imports or loads a chess engine", () => {
    for (const { f, text } of code) {
      expect(text, f).not.toMatch(/from ["'][^"']*stockfish/i);
      expect(text, f).not.toMatch(/new Worker\(/);
      expect(text, f).not.toMatch(/\/engine\//);
      expect(text, f).not.toMatch(/\bgo depth\b|\bMultiPV\b|\bbestmove\b/);
    }
  });

  it("performs network requests only in the SNN backend client (/think, /reward, /game_end, /abort_game)", () => {
    const callers = code.filter(({ text }) => /\bfetch\(/.test(text));
    expect(callers.map(({ f }) => f.replace(SRC, "").replace(/\\/g, "/"))).toEqual(["/lib/fly/client.ts"]);
    const client = callers[0].text;
    expect(client).toContain("`${API_BASE}/think`");
    expect(client).toContain("`${API_BASE}/reward`");
    expect(client).toContain("`${API_BASE}/game_end`");
    expect(client).toContain("`${API_BASE}/abort_game`");
    expect(client.match(/method: "POST"/g)).toHaveLength(4);
  });
});

describe("Chess_review analysis features were removed", () => {
  it.each([
    ["PGN import / export", /importPgn|parsePgn|exportAnnotatedPgn|ImportDialog/],
    ["evaluation display", /EvalBar|EvalGraph|formatEval/],
    ["best move / engine lines", /EngineLines|equivalentBestLines|BEST_ARROW/],
    ["game review", /CoachPanel|ClassificationStats|classifiedMoves/],
    ["mode selection", /FlyMode|modeBar|SideTab/],
  ])("%s is absent", (_label, pattern) => {
    for (const { f, text } of code) expect(text, f).not.toMatch(pattern);
  });
});
