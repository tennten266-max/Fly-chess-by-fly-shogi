"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { lineThrough, type GameTree } from "@/lib/chess/game-tree";
import type { AnalysisResult } from "@/lib/engine/stockfish";
import { fenKey, formatEvalShort } from "@/lib/engine/uci";
import { winPercent } from "@/lib/review/win";
import type { MoveReview } from "@/lib/review/classification";
import { CLASSIFICATION_META } from "@/lib/review/types";
import styles from "./Review.module.css";

interface EvalGraphProps {
  tree: GameTree;
  results: Record<string, AnalysisResult>;
  reviews: Record<string, MoveReview>;
  currentNodeId: string;
  onSeek: (nodeId: string) => void;
  height?: number;
}

interface DataPoint {
  nodeId: string;
  index: number;
  san: string;
  winWhite: number; // 0..100
  evalLabel: string;
  known: boolean;
  mainline: boolean;
  review?: MoveReview;
}

const MARKED = new Set(["brilliant", "great", "inaccuracy", "mistake", "miss", "blunder"]);

function buildPointsForIds(
  ids: string[],
  tree: GameTree,
  results: Record<string, AnalysisResult>,
  reviews: Record<string, MoveReview>
): DataPoint[] {
  const list: DataPoint[] = [];
  ids.forEach((id, i) => {
    const node = tree.nodes[id];
    if (!node) return;
    const line = results[fenKey(node.fen)]?.lines[0];
    const revEval = reviews[id]?.evalAfter;
    const effectiveEval = line?.eval ?? revEval;
    list.push({
      nodeId: id,
      index: i,
      san: i === 0 ? "開始局面" : (node.move?.san ?? ""),
      winWhite: effectiveEval ? winPercent(effectiveEval) : (list[list.length - 1]?.winWhite ?? 50),
      evalLabel: effectiveEval ? formatEvalShort(effectiveEval) : "",
      known: !!effectiveEval,
      mainline: node.mainline,
      review: reviews[id],
    });
  });
  return list;
}

/**
 * Chess.com-style advantage graph: white area = White's share, dark area = Black's.
 * Automatically reflects the active variation branch when exploring off-mainline moves,
 * keeping a subtle ghost curve of the mainline for comparison.
 */
export function EvalGraph({ tree, results, reviews, currentNodeId, onSeek, height = 68 }: EvalGraphProps) {
  const [hovered, setHovered] = useState<DataPoint | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => setWidth(Math.max(80, Math.floor(entries[0].contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const currentNode = tree.nodes[currentNodeId];
  const isVariationView = !!currentNode && !currentNode.mainline;

  const { points, mainGhostPoints, branchIndex } = useMemo(() => {
    const activeIds = isVariationView
      ? lineThrough(tree, currentNodeId)
      : tree.mainline.length > 1
        ? tree.mainline
        : lineThrough(tree, tree.nodes[tree.rootId]?.children[0] ?? tree.rootId);

    const pts = buildPointsForIds(activeIds, tree, results, reviews);
    const ghost = isVariationView && tree.mainline.length > 1 ? buildPointsForIds(tree.mainline, tree, results, reviews) : [];
    let bIdx = -1;
    if (isVariationView) {
      for (let i = 0; i < pts.length; i++) {
        if (pts[i].mainline) bIdx = i;
      }
    }
    return { points: pts, mainGhostPoints: ghost, branchIndex: bIdx };
  }, [tree, results, reviews, currentNodeId, isVariationView]);

  if (points.length < 2) return null;

  const maxLen = Math.max(points.length, mainGhostPoints.length);
  const denom = Math.max(1, maxLen - 1);
  const padY = 3;
  const plotH = height - padY * 2;
  const getX = (i: number) => (i / (isVariationView ? denom : points.length - 1)) * width;
  const getY = (w: number) => padY + (1 - w / 100) * plotH;
  const midY = padY + plotH / 2;

  const lastActiveX = getX(points.length - 1);
  const curve = points.map((p, i) => `${i === 0 ? "M" : "L"}${getX(i).toFixed(1)},${getY(p.winWhite).toFixed(1)}`).join(" ");
  const whiteArea = `${curve} L${lastActiveX.toFixed(1)},${height} L0,${height} Z`;
  const ghostCurve =
    mainGhostPoints.length >= 2
      ? mainGhostPoints.map((p, i) => `${i === 0 ? "M" : "L"}${getX(i).toFixed(1)},${getY(p.winWhite).toFixed(1)}`).join(" ")
      : null;

  const currentIndex = points.findIndex((p) => p.nodeId === currentNodeId);
  const shown = hovered ?? (currentIndex >= 0 ? points[currentIndex] : null);

  const indexAt = (clientX: number, rect: DOMRect) => {
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (isVariationView ? denom : points.length - 1));
    return Math.min(points.length - 1, Math.max(0, idx));
  };

  return (
    <div className={styles.graphContainer} data-testid="eval-graph" data-mode={isVariationView ? "variation" : "mainline"}>
      <div className={styles.graphHeader}>
        <span className={styles.graphTitleWrap}>
          <span>評価値グラフ</span>
          {isVariationView && (
            <span className={styles.graphVarBadge} data-testid="eval-graph-var-badge">
              分岐
            </span>
          )}
        </span>
        <span>
          {shown && shown.index > 0 ? `${Math.ceil(shown.index / 2)}${shown.index % 2 ? "." : "..."} ${shown.san}  ${shown.evalLabel}` : ""}
        </span>
      </div>
      <div ref={wrapRef} className={styles.graphWrap}>
        <svg
          className={styles.graphSvg}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          onClick={(e) => onSeek(points[indexAt(e.clientX, e.currentTarget.getBoundingClientRect())].nodeId)}
          onPointerMove={(e) => {
            const p = points[indexAt(e.clientX, e.currentTarget.getBoundingClientRect())];
            setHovered(p);
            if (e.buttons === 1) onSeek(p.nodeId);
          }}
          onPointerLeave={() => setHovered(null)}
          role="img"
          aria-label="評価値の推移グラフ"
        >
          <rect x={0} y={0} width={width} height={height} fill="#403d39" />
          <path d={whiteArea} fill="#f0f0ee" />
          {ghostCurve && (
            <path
              d={ghostCurve}
              fill="none"
              stroke="rgba(180, 180, 175, 0.55)"
              strokeWidth={1.3}
              strokeDasharray="3 3"
              data-testid="eval-graph-mainline-ghost"
            />
          )}
          {isVariationView && (
            <path d={curve} fill="none" stroke="#81b64c" strokeWidth={1.6} />
          )}
          <line x1={0} y1={midY} x2={width} y2={midY} stroke="rgba(128,128,128,0.55)" strokeWidth={1} />

          {branchIndex >= 0 && (
            <g data-testid="eval-graph-branch">
              <line
                x1={getX(branchIndex)}
                y1={0}
                x2={getX(branchIndex)}
                y2={height}
                stroke="rgba(247, 198, 49, 0.85)"
                strokeWidth={1.3}
                strokeDasharray="2 2"
              />
              <circle
                cx={getX(branchIndex)}
                cy={getY(points[branchIndex]?.winWhite ?? 50)}
                r={3}
                fill="#f7c631"
                stroke="#1f1e1c"
                strokeWidth={1}
              />
            </g>
          )}

          {hovered && <line x1={getX(hovered.index)} y1={0} x2={getX(hovered.index)} y2={height} stroke="rgba(129,182,76,0.6)" strokeWidth={1} />}

          {currentIndex >= 0 && (
            <line x1={getX(currentIndex)} y1={0} x2={getX(currentIndex)} y2={height} stroke="#81b64c" strokeWidth={2} data-testid="eval-graph-cursor" />
          )}

          {points.map((p, i) => {
            const k = p.review?.classification;
            if (!k || !MARKED.has(k)) return null;
            return (
              <circle
                key={p.nodeId}
                cx={getX(i)}
                cy={getY(p.winWhite)}
                r={3.6}
                fill={CLASSIFICATION_META[k].color}
                stroke="#1f1e1c"
                strokeWidth={1}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}
