import { describe, expect, it } from "vitest";
import { exportAnnotatedPgn, NAG_MAP } from "../../src/lib/chess/export";
import { createTree } from "../../src/lib/chess/game-tree";
import { parsePgn } from "../../src/lib/chess/pgn";
import { getGameSignature } from "../../src/lib/storage/cache";
import type { MoveReview } from "../../src/lib/review/classification";

describe("PGN Export & NAGs", () => {
  it("maps classifications to standard chess NAGs", () => {
    expect(NAG_MAP.brilliant).toBe("$3");
    expect(NAG_MAP.great).toBe("$1");
    expect(NAG_MAP.blunder).toBe("$4");
    expect(NAG_MAP.inaccuracy).toBe("$6");
    expect(NAG_MAP.mistake).toBe("$2");
  });

  it("exports annotated PGN with move numbers, NAGs, and eval comments", () => {
    const { games } = parsePgn("1. e4 e5 *");
    const tree = createTree(games[0].startFen, games[0].moves);

    const firstMoveId = tree.mainline[1];
    const secondMoveId = tree.mainline[2];

    const dummyFeatures = {
      isCheck: false,
      isCheckmate: false,
      isForced: false,
      isCapture: false,
      movedPiece: "p" as const,
      isSacrifice: false,
      isHangingCapture: false,
    };

    const mockReviews: Record<string, MoveReview> = {
      [firstMoveId]: {
        nodeId: firstMoveId,
        san: "e4",
        uci: "e2e4",
        color: "w",
        classification: "best",
        evalAfter: { kind: "cp", cp: 25 },
        winBefore: 50,
        winAfter: 52,
        winDrop: 0,
        features: dummyFeatures,
        explanation: "",
      },
      [secondMoveId]: {
        nodeId: secondMoveId,
        san: "e5",
        uci: "e7e5",
        color: "b",
        classification: "blunder",
        evalAfter: { kind: "cp", cp: 350 },
        winBefore: 48,
        winAfter: 15,
        winDrop: 33,
        features: dummyFeatures,
        explanation: "",
      },
    };

    const pgn = exportAnnotatedPgn(undefined, tree, mockReviews);
    expect(pgn).toContain('[Event "Casual Game"]');
    expect(pgn).toContain("1. e4 { [%eval +0.25] } e5 $4 { [%eval +3.50] }");
  });
});

describe("Storage Cache Signature", () => {
  it("generates deterministic game signatures", () => {
    const sig1 = getGameSignature(["e4", "e5", "Nf3"]);
    const sig2 = getGameSignature(["e4", "e5", "Nf3"]);
    const sig3 = getGameSignature(["d4", "d5"]);

    expect(sig1).toBe(sig2);
    expect(sig1).not.toBe(sig3);
  });
});
