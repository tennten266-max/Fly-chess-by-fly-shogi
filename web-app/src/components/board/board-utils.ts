import type { Square } from "chess.js";

export type Orientation = "white" | "black";

export interface BoardPiece {
  /** Stable id used as React key so pieces animate between positions. */
  id: string;
  /** e.g. "wK", "bP" */
  code: string;
  square: Square;
}

const FILES = "abcdefgh";

export function squareAt(file: number, rank: number): Square {
  return `${FILES[file]}${rank + 1}` as Square;
}

export function fileIndex(sq: Square): number {
  return sq.charCodeAt(0) - 97;
}

export function rankIndex(sq: Square): number {
  return Number(sq[1]) - 1;
}

/** Visual column/row (0..7 from top-left) for a square given the orientation. */
export function squareToXY(sq: Square, orientation: Orientation): { x: number; y: number } {
  const f = fileIndex(sq);
  const r = rankIndex(sq);
  return orientation === "white" ? { x: f, y: 7 - r } : { x: 7 - f, y: r };
}

export function xyToSquare(x: number, y: number, orientation: Orientation): Square | null {
  if (x < 0 || x > 7 || y < 0 || y > 7) return null;
  return orientation === "white" ? squareAt(x, 7 - y) : squareAt(7 - x, y);
}

/** Parses the placement field of a FEN into a square → piece code map. */
export function parsePlacement(fen: string): Map<Square, string> {
  const map = new Map<Square, string>();
  const rows = fen.split(" ")[0].split("/");
  rows.forEach((row, i) => {
    const rank = 7 - i;
    let file = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) {
        file += Number(ch);
      } else {
        const color = ch === ch.toUpperCase() ? "w" : "b";
        map.set(squareAt(file, rank), `${color}${ch.toUpperCase()}`);
        file++;
      }
    }
  });
  return map;
}

let pieceIdCounter = 0;

/**
 * Assigns stable ids to the pieces of `fen`, re-using ids from `prev` so that
 * the same physical piece keeps its key (and therefore animates) when it moves.
 * Matching: identical squares first, then nearest same-type piece.
 */
export function matchPieces(prev: BoardPiece[], fen: string): BoardPiece[] {
  const next = parsePlacement(fen);
  const result: BoardPiece[] = [];
  const unusedPrev = new Map<string, BoardPiece>(prev.map((p) => [p.id, p]));
  const unmatched: { square: Square; code: string }[] = [];

  for (const [square, code] of next) {
    const same = prev.find((p) => p.square === square && p.code === code && unusedPrev.has(p.id));
    if (same) {
      unusedPrev.delete(same.id);
      result.push({ id: same.id, code, square });
    } else {
      unmatched.push({ square, code });
    }
  }

  // Greedy nearest matching for moved pieces.
  const dist = (a: Square, b: Square) => Math.hypot(fileIndex(a) - fileIndex(b), rankIndex(a) - rankIndex(b));
  const pairs: { d: number; prevId: string; idx: number }[] = [];
  unmatched.forEach((u, idx) => {
    for (const p of unusedPrev.values()) {
      if (p.code === u.code) pairs.push({ d: dist(p.square, u.square), prevId: p.id, idx });
    }
  });
  pairs.sort((a, b) => a.d - b.d);
  const assigned = new Map<number, string>();
  const usedPrev = new Set<string>();
  for (const pr of pairs) {
    if (assigned.has(pr.idx) || usedPrev.has(pr.prevId)) continue;
    assigned.set(pr.idx, pr.prevId);
    usedPrev.add(pr.prevId);
  }
  unmatched.forEach((u, idx) => {
    const id = assigned.get(idx) ?? `p${++pieceIdCounter}`;
    result.push({ id, code: u.code, square: u.square });
  });
  return result;
}

export interface ArrowSpec {
  from: Square;
  to: Square;
  color: string;
  /** Shaft width in square units (default 0.2). */
  width?: number;
  opacity?: number;
}

export function isValidSquare(sq: string): sq is Square {
  return /^[a-h][1-8]$/.test(sq);
}

/**
 * Builds an SVG polygon (in square units, origin top-left) for a Chess.com style
 * arrow: flat shaft and triangular head. Knight moves get an L-shaped arrow.
 */
export function arrowPolygon(a: ArrowSpec, orientation: Orientation): { points: string; tip: { x: number; y: number } } {
  if (!isValidSquare(a.from) || !isValidSquare(a.to) || a.from === a.to) {
    return { points: "", tip: { x: 0, y: 0 } };
  }
  const s = squareToXY(a.from, orientation);
  const e = squareToXY(a.to, orientation);
  const sx = s.x + 0.5;
  const sy = s.y + 0.5;
  const ex = e.x + 0.5;
  const ey = e.y + 0.5;
  const w = a.width ?? 0.2;
  const headW = w * 2.4;
  const headL = Math.min(0.45, w * 2.3);
  const dx = Math.abs(e.x - s.x);
  const dy = Math.abs(e.y - s.y);
  const isKnight = (dx === 1 && dy === 2) || (dx === 2 && dy === 1);

  const segPoly = (pts: [number, number][]) => pts.map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`).join(" ");

  if (isKnight) {
    // Go along the longer leg first, then turn to the target.
    const corner: [number, number] = dy > dx ? [sx, ey] : [ex, sy];
    const [cx, cy] = corner;
    // Leg 1 from start to corner, leg 2 from corner to tip (minus head).
    const l1dx = Math.sign(cx - sx);
    const l1dy = Math.sign(cy - sy);
    const l2dx = Math.sign(ex - cx);
    const l2dy = Math.sign(ey - cy);
    const hw = w / 2;
    const baseX = ex - l2dx * headL;
    const baseY = ey - l2dy * headL;
    // Start a bit off-center like Chess.com
    const startX = sx + l1dx * 0.12;
    const startY = sy + l1dy * 0.12;
    // Perpendicular offsets of each leg. Because the legs are axis-aligned and
    // perpendicular, the outline's corner points are simply corner ± (L1 + L2).
    const L1: [number, number] = [-l1dy * hw, l1dx * hw];
    const L2: [number, number] = [-l2dy * hw, l2dx * hw];
    const pts: [number, number][] = [];
    // Points on the "left" side of travel (p offsets), going forward.
    pts.push([startX + L1[0], startY + L1[1]]);
    pts.push([cx + L1[0] + L2[0], cy + L1[1] + L2[1]]);
    pts.push([baseX + L2[0], baseY + L2[1]]);
    pts.push([baseX + (-l2dy) * (headW / 2), baseY + l2dx * (headW / 2)]);
    pts.push([ex, ey]);
    pts.push([baseX - (-l2dy) * (headW / 2), baseY - l2dx * (headW / 2)]);
    pts.push([baseX - L2[0], baseY - L2[1]]);
    pts.push([cx - L1[0] - L2[0], cy - L1[1] - L2[1]]);
    pts.push([startX - L1[0], startY - L1[1]]);
    return { points: segPoly(pts), tip: { x: ex, y: ey } };
  }

  const len = Math.hypot(ex - sx, ey - sy);
  const ux = (ex - sx) / len;
  const uy = (ey - sy) / len;
  const px = -uy;
  const py = ux;
  const startOff = 0.12;
  const x0 = sx + ux * startOff;
  const y0 = sy + uy * startOff;
  const bx = ex - ux * headL;
  const by = ey - uy * headL;
  const hw = w / 2;
  const hh = headW / 2;
  const pts: [number, number][] = [
    [x0 + px * hw, y0 + py * hw],
    [bx + px * hw, by + py * hw],
    [bx + px * hh, by + py * hh],
    [ex, ey],
    [bx - px * hh, by - py * hh],
    [bx - px * hw, by - py * hw],
    [x0 - px * hw, y0 - py * hw],
  ];
  return { points: segPoly(pts), tip: { x: ex, y: ey } };
}
