import { describe, expect, it } from "vitest";
import { createTree, deleteVariation, lastNodeInLine, pathTo, playMove, playUciLine } from "@/lib/chess/game-tree";
import { parsePgn } from "@/lib/chess/pgn";
import { SAMPLE_PGN } from "@/lib/chess/sample";
import { soundForMove } from "@/lib/chess/sound-kind";
import { figurineSan, formatClock, materialInfo } from "@/lib/chess/material";
import { arrowPolygon, matchPieces, parsePlacement, squareToXY, xyToSquare } from "@/components/board/board-utils";
import { ALL_SOUNDS, renderSound } from "@/lib/audio/synth";

const opera = parsePgn(SAMPLE_PGN).games[0];

describe("game tree", () => {
  it("builds a mainline from a parsed game", () => {
    const t = createTree(opera.startFen, opera.moves);
    expect(t.mainline).toHaveLength(opera.moves.length + 1);
    const last = lastNodeInLine(t, t.rootId);
    expect(t.nodes[last].move?.san).toBe("Rd8#");
    expect(pathTo(t, last)).toEqual(t.mainline);
  });

  it("reuses existing children and creates variations", () => {
    const t = createTree(opera.startFen, opera.moves);
    const same = playMove(t, t.rootId, { from: "e2", to: "e4" });
    expect(same?.nodeId).toBe(t.mainline[1]);
    const varRes = playMove(t, t.rootId, { from: "d2", to: "d4" });
    expect(varRes).not.toBeNull();
    expect(varRes!.tree.nodes[varRes!.nodeId].mainline).toBe(false);
    expect(varRes!.tree.nodes[t.rootId].children).toHaveLength(2);
    expect(varRes!.move.ply).toBe(1);
    const cleaned = deleteVariation(varRes!.tree, varRes!.nodeId);
    expect(cleaned.nodes[t.rootId].children).toHaveLength(1);
  });

  it("rejects illegal moves", () => {
    const t = createTree();
    expect(playMove(t, t.rootId, { from: "e2", to: "e5" })).toBeNull();
  });

  it("plays a UCI line with promotion", () => {
    const t = createTree("8/P7/8/8/8/8/8/k6K w - - 0 1");
    const r = playUciLine(t, t.rootId, ["a7a8q", "a1b2"]);
    const n = r.tree.nodes[r.nodeId];
    expect(n.move?.san).toBe("Kb2");
    const first = r.tree.nodes[n.parentId!];
    expect(first.move?.promotion).toBe("q");
  });
});

describe("sounds", () => {
  it("chooses Chess.com-like priorities", () => {
    const base = { color: "w" as const, isCheck: false, isCheckmate: false, isCapture: false, isCastle: false, promotion: undefined };
    expect(soundForMove(base, "w")).toBe("move-self");
    expect(soundForMove(base, "b")).toBe("move-opponent");
    expect(soundForMove({ ...base, isCapture: true }, "w")).toBe("capture");
    expect(soundForMove({ ...base, isCapture: true, isCheck: true }, "w")).toBe("check");
    expect(soundForMove({ ...base, isCastle: true }, "w")).toBe("castle");
    expect(soundForMove({ ...base, promotion: "q" }, "w")).toBe("promote");
    expect(soundForMove({ ...base, isCheck: true, isCheckmate: true }, "w")).toBe("game-end");
  });

  it("renders every sound as bounded, non-silent PCM", () => {
    for (const k of ALL_SOUNDS) {
      const pcm = renderSound(k, 22050);
      expect(pcm.length).toBeGreaterThan(1000);
      let peak = 0;
      for (const v of pcm) peak = Math.max(peak, Math.abs(v));
      expect(peak).toBeGreaterThan(0.3);
      expect(peak).toBeLessThanOrEqual(1);
      expect(Number.isFinite(pcm[100])).toBe(true);
    }
  });

  it("is deterministic", () => {
    const a = renderSound("capture", 22050);
    const b = renderSound("capture", 22050);
    expect(a[500]).toBe(b[500]);
  });
});

describe("board utils", () => {
  it("maps squares to screen coordinates for both orientations", () => {
    expect(squareToXY("a1", "white")).toEqual({ x: 0, y: 7 });
    expect(squareToXY("a1", "black")).toEqual({ x: 7, y: 0 });
    expect(xyToSquare(0, 7, "white")).toBe("a1");
    expect(xyToSquare(7, 0, "black")).toBe("a1");
    expect(xyToSquare(8, 0, "white")).toBeNull();
  });

  it("parses FEN placement", () => {
    const p = parsePlacement("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    expect(p.size).toBe(32);
    expect(p.get("e1")).toBe("wK");
    expect(p.get("d8")).toBe("bQ");
  });

  it("keeps piece ids stable across a move so they animate", () => {
    const start = matchPieces([], "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    const e2 = start.find((p) => p.square === "e2")!;
    const after = matchPieces(start, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
    expect(after.find((p) => p.square === "e4")!.id).toBe(e2.id);
    expect(new Set(after.map((p) => p.id)).size).toBe(32);
  });

  it("builds straight and knight arrows", () => {
    const straight = arrowPolygon({ from: "e2", to: "e4", color: "red" }, "white");
    expect(straight.points.split(" ")).toHaveLength(7);
    expect(straight.tip).toEqual({ x: 4.5, y: 4.5 });
    const knight = arrowPolygon({ from: "g1", to: "f3", color: "red" }, "white");
    expect(knight.points.split(" ")).toHaveLength(9);
    expect(arrowPolygon({ from: "f8", to: "f8", color: "red" }, "white").points).toBe("");
  });
});

describe("material", () => {
  it("computes captured pieces and balance", () => {
    const m = materialInfo("rnbqkbnr/ppp2ppp/8/3p4/8/8/PPP2PPP/RNBQKBNR w KQkq - 0 4");
    expect(m.capturedByWhite).toEqual(["p"]);
    expect(m.capturedByBlack).toEqual(["p", "p"]);
    expect(m.balance).toBe(-1);
  });
  it("formats figurines and clocks", () => {
    expect(figurineSan("Nf3")).toEqual({ piece: "N", text: "f3" });
    expect(figurineSan("e8=Q+")).toEqual({ piece: null, text: "e8=Q+" });
    expect(formatClock(181.9)).toBe("3:01");
    expect(formatClock(9.45)).toBe("0:09.4");
    expect(formatClock(3725)).toBe("1:02:05");
  });
});
