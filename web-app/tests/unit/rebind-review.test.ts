import { describe, expect, it } from "vitest";
import { parsePgn } from "@/lib/chess/pgn";
import { createTree } from "@/lib/chess/game-tree";
import { computeGameReviews, rebindGameReportToTree } from "@/lib/review/classification";
import type { AnalysisResult } from "@/lib/engine/stockfish";
import { fenKey } from "@/lib/engine/uci";

const SAMPLE_PGN = `
[Event "Live Chess"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 d6 4. Nc3 Bg4 5. h3 Bh5 1-0
`;

function fakeResultsFor(tree: ReturnType<typeof createTree>): Record<string, AnalysisResult> {
  const results: Record<string, AnalysisResult> = {};
  tree.mainline.forEach((id, idx) => {
    const fen = tree.nodes[id].fen;
    results[fenKey(fen)] = {
      fen,
      depth: 12,
      bestMove: "e2e4",
      lines: [
        { multipv: 1, depth: 12, eval: { kind: "cp", cp: idx % 2 === 0 ? 30 : -120 }, pv: ["e2e4"] },
        { multipv: 2, depth: 12, eval: { kind: "cp", cp: 0 }, pv: ["d2d4"] },
      ],
    };
  });
  return results;
}

describe("rebindGameReportToTree", () => {
  it("rebinds cached report nodeIds onto a newly created tree of the same PGN", () => {
    const parsed = parsePgn(SAMPLE_PGN).games[0];
    const firstTree = createTree(parsed.startFen, parsed.moves);
    const secondTree = createTree(parsed.startFen, parsed.moves);

    // Sanity check: second import has distinct nodeIds from first import
    expect(secondTree.mainline[1]).not.toBe(firstTree.mainline[1]);

    const cachedReport = computeGameReviews(firstTree, fakeResultsFor(firstTree));
    const rebound = rebindGameReportToTree(cachedReport, secondTree);

    expect(rebound).not.toBeNull();
    expect(rebound).not.toBe(cachedReport);
    expect(rebound!.moves.length).toBe(secondTree.mainline.length - 1);

    // Every rebound move nodeId matches the new tree's mainline, so MoveList / EvalGraph / Board lookup hits.
    rebound!.moves.forEach((m, idx) => {
      expect(m.nodeId).toBe(secondTree.mainline[idx + 1]);
      expect(secondTree.nodes[m.nodeId]?.move?.san).toBe(m.san);
    });
    expect(rebound!.white).toEqual(cachedReport.white);
    expect(rebound!.black).toEqual(cachedReport.black);
  });

  it("returns the exact same report reference when nodeIds already match", () => {
    const parsed = parsePgn(SAMPLE_PGN).games[0];
    const tree = createTree(parsed.startFen, parsed.moves);
    const report = computeGameReviews(tree, fakeResultsFor(tree));

    expect(rebindGameReportToTree(report, tree)).toBe(report);
  });

  it("returns null when the tree does not match the report's mainline", () => {
    const gameA = parsePgn(SAMPLE_PGN).games[0];
    const gameB = parsePgn("1. d4 d5 2. c4 e6 1-0").games[0];
    const treeA = createTree(gameA.startFen, gameA.moves);
    const treeB = createTree(gameB.startFen, gameB.moves);

    const reportA = computeGameReviews(treeA, fakeResultsFor(treeA));
    expect(rebindGameReportToTree(reportA, treeB)).toBeNull();
  });
});
