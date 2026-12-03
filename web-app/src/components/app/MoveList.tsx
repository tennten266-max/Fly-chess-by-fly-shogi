"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactNode } from "react";
import type { GameTree, TreeNode } from "@/lib/chess/game-tree";
import { figurineSan } from "@/lib/chess/material";
import type { Classification } from "@/lib/review/types";
import { CLASSIFICATION_META } from "@/lib/review/types";
import { ClassificationIcon } from "@/components/ClassificationIcon";
import styles from "./App.module.css";

export interface MoveListProps {
  tree: GameTree;
  currentId: string;
  onSelect: (nodeId: string) => void;
  onDeleteVariation?: (nodeId: string) => void;
  classifications?: Record<string, Classification>;
  analyzingIds?: string[];
  figurines: boolean;
}

function San({ san, figurines }: { san: string; figurines: boolean }) {
  if (!figurines) return <>{san}</>;
  const { piece, text } = figurineSan(san);
  return (
    <>
      {piece && (
        <span
          className={styles.figurine}
          aria-label={piece}
          style={{ maskImage: `url(/pieces/cburnett/b${piece}.svg)`, WebkitMaskImage: `url(/pieces/cburnett/b${piece}.svg)` }}
        />
      )}
      {text}
    </>
  );
}

export function MoveList({
  tree,
  currentId,
  onSelect,
  onDeleteVariation,
  classifications = {},
  analyzingIds = [],
  figurines,
}: MoveListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const clickedNodeRef = useRef<string | null>(null);
  const scrollAnchorRef = useRef<{ winY: number; listScreenTop: number } | null>(null);
  const analyzingSet = useMemo(() => new Set(analyzingIds), [analyzingIds]);

  const handleMoveClick = (nodeId: string) => {
    clickedNodeRef.current = nodeId;
    if (typeof window !== "undefined" && containerRef.current) {
      scrollAnchorRef.current = {
        winY: window.scrollY,
        listScreenTop: containerRef.current.getBoundingClientRect().top,
      };
    }
    onSelect(nodeId);
  };

  // Prevent browser focus-induced viewport scrolling on pointer click while preserving keyboard focus.
  const preventFocusScroll = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
  };

  // Keep the user's exact viewport visual position when clicking a move in MoveList
  // (compensating for any height change in panels above MoveList on stacked/mobile layouts,
  // and preventing any browser scroll-to-top jump).
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor || typeof window === "undefined" || !containerRef.current) return;
    scrollAnchorRef.current = null;

    const newListScreenTop = containerRef.current.getBoundingClientRect().top;
    const layoutDelta = newListScreenTop - anchor.listScreenTop;
    const targetWinY = Math.max(0, anchor.winY + layoutDelta);
    if (Math.abs(window.scrollY - targetWinY) >= 1) {
      window.scrollTo({ top: targetWinY, behavior: "instant" });
    }
  }, [currentId]);

  // Only scroll inside `.moveList` when `currentId` changed via external navigation
  // (keyboard arrows, nav buttons, autoplay, eval graph, overview table) — never on direct click.
  useEffect(() => {
    if (clickedNodeRef.current === currentId) {
      clickedNodeRef.current = null;
      return;
    }
    clickedNodeRef.current = null;
    const c = containerRef.current;
    const el = c?.querySelector<HTMLElement>(`[data-node="${currentId}"]`);
    if (!c || !el) return;
    const cRect = c.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const relTop = elRect.top - cRect.top + c.scrollTop;
    const relBottom = relTop + elRect.height;
    if (relTop < c.scrollTop + 4) {
      c.scrollTop = Math.max(0, relTop - 8);
    } else if (relBottom > c.scrollTop + c.clientHeight - 4) {
      c.scrollTop = relBottom - c.clientHeight + 8;
    }
  }, [currentId]);

  const mainNodes = tree.mainline.slice(1).map((id) => tree.nodes[id]).filter(Boolean);
  const rows: ReactNode[] = [];

  const moveCell = (node: TreeNode | undefined, key: string) => {
    if (!node || !node.move) return <div key={key} className={styles.moveCell} />;
    const cls = classifications[node.id];
    const active = node.id === currentId;
    const meta = cls ? CLASSIFICATION_META[cls] : undefined;
    return (
      <div key={key} className={styles.moveCell}>
        <button
          type="button"
          data-node={node.id}
          data-testid="move"
          data-san={node.move.san}
          data-classification={cls}
          className={`${styles.moveBtn} ${active ? styles.moveActive : ""} ${meta?.tintText ? styles.moveTinted : ""}`}
          onMouseDown={preventFocusScroll}
          onClick={() => handleMoveClick(node.id)}
          style={meta?.tintText ? { color: meta.color } : undefined}
        >
          {cls && <ClassificationIcon type={cls} size={17} title={meta?.labelJa} />}
          <San san={node.move.san} figurines={figurines} />
        </button>
      </div>
    );
  };

  const renderVariation = (startId: string, depth: number): ReactNode => {
    const items: ReactNode[] = [];
    let cur: TreeNode | undefined = tree.nodes[startId];
    let first = true;
    while (cur && cur.move) {
      const m = cur.move;
      const moveNo = Math.ceil(m.ply / 2);
      const prefix = m.color === "w" ? `${moveNo}.` : first ? `${moveNo}...` : "";
      const node = cur;
      const cls = classifications[node.id];
      const meta = cls ? CLASSIFICATION_META[cls] : undefined;
      const isAnalyzing = analyzingSet.has(node.id);
      const active = node.id === currentId;

      // Render sibling alternatives branching before `node` when nested inside a variation
      if (!first && node.parentId) {
        const p = tree.nodes[node.parentId];
        if (p && p.children[0] === node.id && p.children.length > 1) {
          // Sibling branches of `node` are emitted right after `node` below.
        }
      }

      items.push(
        <button
          key={node.id}
          type="button"
          data-node={node.id}
          data-testid="var-move"
          data-san={m.san}
          data-classification={cls}
          className={`${styles.varMove} ${active ? styles.moveActive : ""} ${meta?.tintText ? styles.moveTinted : ""}`}
          onMouseDown={preventFocusScroll}
          onClick={() => handleMoveClick(node.id)}
          style={meta?.tintText ? { color: meta.color } : undefined}
        >
          {prefix && <span className={styles.varNo}>{prefix}</span>}
          {cls ? (
            <ClassificationIcon type={cls} size={14} title={meta?.labelJa} />
          ) : isAnalyzing ? (
            <span className={styles.varSpinner} data-testid="var-analyzing" aria-label="解析中" />
          ) : null}
          <San san={m.san} figurines={figurines} />
        </button>,
      );

      // Sub-variations that deviated instead of `node`'s first continuation child (`children.slice(1)`)
      const children: string[] = node.children;
      if (children.length > 1) {
        for (const alt of children.slice(1)) {
          items.push(
            <span key={`sub-${alt}`} className={styles.subVar} data-testid="sub-variation">
              <span className={styles.subVarParen}>(</span>
              {renderVariation(alt, depth + 1)}
              {onDeleteVariation && (
                <button
                  type="button"
                  className={styles.varDeleteBtn}
                  aria-label="分岐を削除"
                  title="この分岐を削除"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteVariation(alt);
                  }}
                >
                  ×
                </button>
              )}
              <span className={styles.subVarParen}>)</span>
            </span>,
          );
        }
      }
      first = false;
      cur = children.length ? tree.nodes[children[0]] : undefined;
    }
    return items;
  };

  const renderTopVariationBlock = (altId: string) => (
    <div key={`var-${altId}`} className={styles.variation} data-testid="variation-block">
      <span className={styles.varBranchTag} title="分岐手順" aria-hidden>
        ↳
      </span>
      <div className={styles.varMovesWrap}>{renderVariation(altId, 1)}</div>
      {onDeleteVariation && (
        <button
          type="button"
          className={styles.varDeleteBtn}
          aria-label="分岐を削除"
          title="この分岐を削除"
          data-testid="delete-variation"
          onClick={() => onDeleteVariation(altId)}
        >
          ×
        </button>
      )}
    </div>
  );

  if (mainNodes.length === 0) {
    // Free-play board with no imported PGN mainline: render variations starting from the root.
    const root = tree.nodes[tree.rootId];
    if (root && root.children.length > 0) {
      for (const childId of root.children) {
        rows.push(renderTopVariationBlock(childId));
      }
    }
  } else {
    for (let i = 0; i < mainNodes.length; i += 2) {
      const n1 = mainNodes[i];
      if (!n1) break;
      let white: TreeNode | undefined;
      let black: TreeNode | undefined;
      if (n1.move?.color === "b") {
        white = undefined;
        black = n1;
        i -= 1;
      } else {
        white = n1;
        black = mainNodes[i + 1];
      }
      const moveNo = Math.ceil((white?.move?.ply ?? black?.move?.ply ?? 1) / 2);
      const rowIndex = rows.length;
      rows.push(
        <div key={`row-${moveNo}-${rowIndex}`} className={`${styles.moveRow} ${rowIndex % 2 ? styles.moveRowAlt : ""}`}>
          <div className={styles.moveNo}>{moveNo}.</div>
          {moveCell(white, "w")}
          {moveCell(black, "b")}
        </div>,
      );
      // Variations branching instead of either move of this row.
      for (const node of [white, black]) {
        if (!node?.parentId) continue;
        const parent = tree.nodes[node.parentId];
        const alts = parent.children.filter((c) => c !== node.id && !tree.nodes[c]?.mainline);
        for (const alt of alts) {
          rows.push(renderTopVariationBlock(alt));
        }
      }
    }

    // Continuation variations played after the very last mainline move.
    const lastMain = mainNodes[mainNodes.length - 1];
    if (lastMain) {
      const tailAlts = lastMain.children.filter((c) => !tree.nodes[c]?.mainline);
      for (const alt of tailAlts) {
        rows.push(renderTopVariationBlock(alt));
      }
    }
  }

  return (
    <div ref={containerRef} className={styles.moveList} data-testid="move-list">
      {rows.length === 0 ? <div className={styles.emptyMoves}>PGNを読み込むか、盤上で駒を動かしてください</div> : rows}
    </div>
  );
}
