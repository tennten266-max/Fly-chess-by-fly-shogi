import { describe, expect, it } from "vitest";
import {
  createTree,
  lineThrough,
  playMove,
  sansTo,
  syncTreeIds,
  variationNodeIds,
} from "../../src/lib/chess/game-tree";
import { parsePgn } from "../../src/lib/chess/pgn";
import { exportAnnotatedPgn } from "../../src/lib/chess/export";
import { buildGoCommand, EnginePool, type AnalysisResult } from "../../src/lib/engine/stockfish";
import { fenKey } from "../../src/lib/engine/uci";
import { classifyTreeNode } from "../../src/lib/review/classification";

describe("Variation GameTree & Hydration ID Safety", () => {
  it("creates root, mid-game, and nested variations without mutating the mainline", () => {
    const { games } = parsePgn("1. e4 e5 2. Nf3 Nc6 3. Bb5 *");
    let tree = createTree(games[0].startFen, games[0].moves);
    const originalMainline = [...tree.mainline];

    // 1) Branch immediately from root: 1. d4
    const rootVar = playMove(tree, tree.rootId, { from: "d2", to: "d4" })!;
    expect(rootVar).toBeTruthy();
    tree = rootVar.tree;

    // 2) Branch after 1. e4 e5 (mainline[2]): 2. Bc4 Nf6
    const afterE5 = tree.mainline[2];
    const bc4 = playMove(tree, afterE5, { from: "f1", to: "c4" })!;
    tree = bc4.tree;
    const nf6 = playMove(tree, bc4.nodeId, { from: "g8", to: "f6" })!;
    tree = nf6.tree;

    // 3) Nested sub-variation from 2. Bc4: 2... Bc5 instead of 2... Nf6
    const bc5 = playMove(tree, bc4.nodeId, { from: "f8", to: "c5" })!;
    tree = bc5.tree;

    // Mainline is completely untouched
    expect(tree.mainline).toEqual(originalMainline);
    expect(tree.mainline.map((id) => tree.nodes[id].move?.san).slice(1)).toEqual([
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bb5",
    ]);

    // Variation helper paths
    expect(sansTo(tree, bc5.nodeId)).toEqual(["e4", "e5", "Bc4", "Bc5"]);
    expect(lineThrough(tree, bc4.nodeId).map((id) => tree.nodes[id].move?.san).slice(1)).toEqual([
      "e4",
      "e5",
      "Bc4",
      "Nf6",
    ]);
    expect(variationNodeIds(tree)).toHaveLength(4);
  });

  it("prevents node ID collisions after hydrating a persisted tree", () => {
    const customTree = createTree();
    customTree.nodes["nzz"] = {
      id: "nzz",
      parentId: customTree.rootId,
      fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
      children: [],
      mainline: false,
    };
    syncTreeIds(customTree);
    const added = playMove(customTree, customTree.rootId, { from: "d2", to: "d4" })!;
    expect(added.nodeId).not.toBe("nzz");
    expect(parseInt(added.nodeId.slice(1), 36)).toBeGreaterThan(parseInt("zz", 36));
  });
});

describe("Stockfish UCI searchmoves & EnginePool Priority", () => {
  it("formats UCI go commands with and without searchmoves", () => {
    expect(buildGoCommand({ depth: 12, movetimeMs: 1000, multiPv: 1, searchMoves: ["f1c4"] })).toBe(
      "go depth 12 movetime 1000 searchmoves f1c4"
    );
    expect(buildGoCommand({ depth: 14, multiPv: 3 })).toBe("go depth 14");
    expect(buildGoCommand({ multiPv: 2 })).toBe("go infinite");
  });

  it("cancels pre-cancelled signal before acquiring a worker", async () => {
    const pool = new EnginePool("lite", 1, 1, 16);
    const signal = { cancelled: true };
    await expect(pool.analyze("startpos", { depth: 8, multiPv: 1, signal })).rejects.toThrow("cancelled");
  });
});

describe("Variation Classification & Perspective Consistency", () => {
  it("classifies White and Black variation moves accurately without perspective sign flip", () => {
    const { games } = parsePgn("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *");
    let tree = createTree(games[0].startFen, games[0].moves);

    // Branch for White at move 3 (after 2... Nc6): play non-book blunder 3. Ba6?? (bishop hangs to bxa6)
    const afterNc6 = tree.mainline[4];
    const whiteBlunder = playMove(tree, afterNc6, { from: "f1", to: "a6" })!;
    tree = whiteBlunder.tree;

    // Branch for Black at move 3 (after 3. Bb5): play non-book blunder 3... Qg5?? (queen can be taken Bxg5? wait, c8 bishop! Let's play 3... Ba3??)
    const afterBb5 = tree.mainline[5];
    const blackBlunder = playMove(tree, afterBb5, { from: "f8", to: "a3" })!;
    tree = blackBlunder.tree;

    // Branch for Black at move 3 (after 3. Bb5): play engine best move 3... a6 (wait, 3... Nf6 Berlin!)
    const blackBest = playMove(tree, afterBb5, { from: "g8", to: "f6" })!;
    tree = blackBest.tree;

    const beforeWhiteFen = tree.nodes[afterNc6].fen;
    const afterWhiteFen = tree.nodes[whiteBlunder.nodeId].fen;
    const beforeBlackFen = tree.nodes[afterBb5].fen;
    const afterBlackBlunderFen = tree.nodes[blackBlunder.nodeId].fen;
    const afterBlackBestFen = tree.nodes[blackBest.nodeId].fen;

    // All evaluations in AnalysisResult are White-perspective!
    const results: Record<string, AnalysisResult> = {
      [fenKey(beforeWhiteFen)]: {
        fen: beforeWhiteFen,
        depth: 12,
        bestMove: "f1b5",
        lines: [
          { multipv: 1, depth: 12, eval: { kind: "cp", cp: 35 }, pv: ["f1b5", "a7a6"] },
          { multipv: 2, depth: 12, eval: { kind: "cp", cp: 25 }, pv: ["f1c4", "f8c5"] },
        ],
      },
      [fenKey(afterWhiteFen)]: {
        fen: afterWhiteFen,
        depth: 12,
        bestMove: "b7a6",
        // -320 cp from White's perspective => Black is winning after White hung the bishop!
        lines: [{ multipv: 1, depth: 12, eval: { kind: "cp", cp: -320 }, pv: ["b7a6"] }],
      },
      [fenKey(beforeBlackFen)]: {
        fen: beforeBlackFen,
        depth: 12,
        bestMove: "g8f6",
        lines: [
          { multipv: 1, depth: 12, eval: { kind: "cp", cp: 30 }, pv: ["g8f6", "e1g1"] },
          { multipv: 2, depth: 12, eval: { kind: "cp", cp: 35 }, pv: ["a7a6", "b5a4"] },
        ],
      },
      [fenKey(afterBlackBlunderFen)]: {
        fen: afterBlackBlunderFen,
        depth: 12,
        bestMove: "b2a3",
        // +420 cp from White's perspective => White is winning after Black hung the bishop on a3!
        lines: [{ multipv: 1, depth: 12, eval: { kind: "cp", cp: 420 }, pv: ["b2a3"] }],
      },
      [fenKey(afterBlackBestFen)]: {
        fen: afterBlackBestFen,
        depth: 12,
        bestMove: "e1g1",
        lines: [{ multipv: 1, depth: 12, eval: { kind: "cp", cp: 30 }, pv: ["e1g1"] }],
      },
    };

    // White hung bishop on a6 (searchmoves from beforeWhiteFen returned -315 cp White-perspective)
    const revWhite = classifyTreeNode(tree, whiteBlunder.nodeId, results, { kind: "cp", cp: -315 })!;
    expect(["mistake", "blunder"]).toContain(revWhite.classification);
    expect(revWhite.bestSan).toBe("Bb5");
    expect(revWhite.winDrop).toBeGreaterThan(25);

    // Black hung bishop on a3 (non-book offbeat line so book doesn't mask it; let's verify non-book)
    const revBlackBad = classifyTreeNode(tree, blackBlunder.nodeId, results, { kind: "cp", cp: 410 })!;
    expect(["mistake", "blunder"]).toContain(revBlackBad.classification);
    expect(revBlackBad.bestSan).toBe("Nf6");
    expect(revBlackBad.winDrop).toBeGreaterThan(25);

    // Black played engine top choice 3... Nf6 (Berlin Defense is in book OR best)
    const revBlackGood = classifyTreeNode(tree, blackBest.nodeId, results, { kind: "cp", cp: 30 })!;
    expect(["book", "best"]).toContain(revBlackGood.classification);
    expect(revBlackGood.winDrop).toBe(0);
  });
});

describe("Annotated PGN Variation Export & Round-Trip Import", () => {
  it("exports variations and nested sub-variations as valid RAV PGN and re-imports them", () => {
    const { games } = parsePgn("1. e4 e5 2. Nf3 Nc6 3. Bb5 *");
    let tree = createTree(games[0].startFen, games[0].moves);

    // Add variation at move 2: 2. Bc4 Nf6 (with sub-variation 2... Bc5)
    const afterE5 = tree.mainline[2];
    const bc4 = playMove(tree, afterE5, { from: "f1", to: "c4" })!;
    tree = bc4.tree;
    const nf6 = playMove(tree, bc4.nodeId, { from: "g8", to: "f6" })!;
    tree = nf6.tree;
    const bc5 = playMove(tree, bc4.nodeId, { from: "f8", to: "c5" })!;
    tree = bc5.tree;

    const exported = exportAnnotatedPgn(games[0], tree, {});
    expect(exported).toContain("2. Nf3 (2. Bc4 Nf6 (2... Bc5))");
    expect(exported).toContain("2... Nc6 3. Bb5");

    // Re-importing the exported PGN restores both mainline and nested variations!
    const reimported = parsePgn(exported);
    expect(reimported.errors).toHaveLength(0);
    expect(reimported.games).toHaveLength(1);
    const rTree = reimported.games[0].tree!;
    expect(rTree.mainline.map((id) => rTree.nodes[id].move?.san).slice(1)).toEqual([
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bb5",
    ]);
    const varSans = variationNodeIds(rTree).map((id) => rTree.nodes[id].move?.san);
    expect(varSans).toContain("Bc4");
    expect(varSans).toContain("Nf6");
    expect(varSans).toContain("Bc5");
  });
});
