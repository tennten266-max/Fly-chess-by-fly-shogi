import { describe, expect, it } from "vitest";
import { cleanComment, parseClock, parsePgn, splitPgn } from "@/lib/chess/pgn";
import { SAMPLE_PGN } from "@/lib/chess/sample";

// Synthetic Chess.com-style export (fictional players; not a real personal game).
const CHESSCOM_STYLE = `[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.01.15"]
[Round "-"]
[White "PlayerOne"]
[Black "PlayerTwo"]
[Result "0-1"]
[CurrentPosition "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"]
[Timezone "UTC"]
[ECO "A00"]
[ECOUrl "https://www.chess.com/openings/Amar-Opening"]
[UTCDate "2026.01.15"]
[UTCTime "10:00:00"]
[WhiteElo "1234"]
[BlackElo "1300"]
[TimeControl "180+2"]
[Termination "PlayerTwo won by checkmate"]
[StartTime "10:00:00"]
[EndDate "2026.01.15"]
[EndTime "10:01:00"]
[Link "https://www.chess.com/game/live/0"]

1. f3 {[%clk 0:03:01.9]} 1... e5 {[%clk 0:03:01.5]} 2. g4 {[%clk 0:03:02.1]} 2... Qh4# {[%clk 0:03:02.8]} 0-1
`;

describe("splitPgn", () => {
  it("splits multiple games", () => {
    expect(splitPgn(SAMPLE_PGN)).toHaveLength(2);
    expect(splitPgn(CHESSCOM_STYLE + "\n\n" + SAMPLE_PGN)).toHaveLength(3);
  });
  it("handles CRLF and BOM", () => {
    const text = "\uFEFF" + CHESSCOM_STYLE.replace(/\n/g, "\r\n");
    expect(splitPgn(text)).toHaveLength(1);
  });
  it("returns no games for empty input", () => {
    expect(splitPgn("   \n  ")).toHaveLength(0);
  });
});

describe("parseClock", () => {
  it("parses h:mm:ss with decimals", () => {
    expect(parseClock("[%clk 0:03:01.9]")).toBeCloseTo(181.9);
    expect(parseClock("[%clk 1:00:00]")).toBe(3600);
    expect(parseClock("no clock")).toBeUndefined();
  });
  it("strips command annotations from comments", () => {
    expect(cleanComment("[%clk 0:01:00] nice move")).toBe("nice move");
    expect(cleanComment("[%clk 0:01:00]")).toBeUndefined();
  });
});

describe("parsePgn", () => {
  it("parses a Chess.com style export with headers and clocks", () => {
    const { games, errors } = parsePgn(CHESSCOM_STYLE);
    expect(errors).toHaveLength(0);
    expect(games).toHaveLength(1);
    const g = games[0];
    expect(g.headers.white).toBe("PlayerOne");
    expect(g.headers.black).toBe("PlayerTwo");
    expect(g.headers.whiteElo).toBe("1234");
    expect(g.headers.blackElo).toBe("1300");
    expect(g.headers.result).toBe("0-1");
    expect(g.headers.date).toBe("2026.01.15");
    expect(g.headers.timeControl).toBe("180+2");
    expect(g.headers.opening).toBe("Amar Opening");
    expect(g.moves.map((m) => m.san)).toEqual(["f3", "e5", "g4", "Qh4#"]);
    expect(g.moves[0].clock).toBeCloseTo(181.9);
    expect(g.moves[3].isCheckmate).toBe(true);
    expect(g.moves[3].uci).toBe("d8h4");
    expect(g.moves[0].ply).toBe(1);
    expect(g.moves[3].ply).toBe(4);
  });

  it("parses the multi-game sample with captures, castling and mate", () => {
    const { games, errors } = parsePgn(SAMPLE_PGN);
    expect(errors).toHaveLength(0);
    expect(games).toHaveLength(2);
    const opera = games[0];
    expect(opera.moves).toHaveLength(33);
    const castle = opera.moves.find((m) => m.san === "O-O-O");
    expect(castle?.isCastle).toBe(true);
    expect(opera.moves.at(-1)?.san).toBe("Rd8#");
    expect(opera.moves.filter((m) => m.isCapture).length).toBeGreaterThan(5);
    expect(games[1].headers.white).toBe("Adolf Anderssen");
  });

  it("reports invalid games but keeps valid ones", () => {
    const bad = `[Event "Bad"]\n[White "A"]\n[Black "B"]\n\n1. e4 e5 2. Ke3 Qxz9 *`;
    const { games, errors } = parsePgn(bad + "\n\n" + CHESSCOM_STYLE);
    expect(games).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0].index).toBe(0);
    expect(errors[0].message.length).toBeGreaterThan(0);
  });

  it("reports empty input", () => {
    const { games, errors } = parsePgn("");
    expect(games).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it("supports games starting from a FEN with black to move", () => {
    const pgn = `[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1"]\n\n1... Kd7 2. e4 Kc6 *`;
    const { games, errors } = parsePgn(pgn);
    expect(errors).toHaveLength(0);
    expect(games[0].moves[0].color).toBe("b");
    expect(games[0].moves[0].ply).toBe(2);
    expect(games[0].startFen).toContain(" b ");
  });

  it("rejects unsupported variants", () => {
    const { errors } = parsePgn(`[Variant "Chess960"]\n[White "a"]\n\n1. e4 *`);
    expect(errors[0]?.message).toMatch(/variant/i);
  });
});
