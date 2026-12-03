"use client";

import { Chess, type Square } from "chess.js";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import type { Classification } from "@/lib/review/types";
import { ClassificationIcon } from "@/components/ClassificationIcon";
import {
  arrowPolygon,
  matchPieces,
  parsePlacement,
  squareToXY,
  xyToSquare,
  type ArrowSpec,
  type BoardPiece,
  type Orientation,
} from "./board-utils";
import styles from "./Board.module.css";

export interface BoardMove {
  from: Square;
  to: Square;
  promotion?: "q" | "r" | "b" | "n";
}

export interface BoardProps {
  fen: string;
  orientation: Orientation;
  pieceSet: string;
  lastMove?: { from: Square; to: Square } | null;
  interactive?: boolean;
  /** Called for a legal move. */
  onMove?: (move: BoardMove) => void;
  /** Called when the user attempts an illegal move. */
  onIllegalMove?: () => void;
  arrows?: ArrowSpec[];
  badge?: { square: Square; type: Classification } | null;
  showCoordinates?: boolean;
  animationMs?: number;
  /** Called on any left pointer down (used to unlock audio). */
  onUserGesture?: () => void;
  theme?: { light: string; dark: string };
}

const DEFAULT_THEME = { light: "#EBECD0", dark: "#739552" };
const USER_ARROW_COLOR = "rgba(255, 170, 0, 0.85)";
const DRAG_THRESHOLD = 4;

interface DragState {
  from: Square;
  code: string;
  pointerId: number;
  startX: number;
  startY: number;
  x: number; // relative to board, px
  y: number;
  dragging: boolean;
  wasSelected: boolean;
}

interface PromotionState {
  from: Square;
  to: Square;
  color: "w" | "b";
}

export function Board({
  fen,
  orientation,
  pieceSet,
  lastMove,
  interactive = true,
  onMove,
  onIllegalMove,
  arrows = [],
  badge,
  showCoordinates = true,
  animationMs = 320,
  onUserGesture,
  theme = DEFAULT_THEME,
}: BoardProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [boardPx, setBoardPx] = useState(640);

  // --- pieces with stable ids (derived from fen, keeping previous ids) ---
  const [pieceState, setPieceState] = useState<{ fen: string; pieces: BoardPiece[] }>(() => ({
    fen,
    pieces: matchPieces([], fen),
  }));
  const [selected, setSelected] = useState<Square | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [promotion, setPromotion] = useState<PromotionState | null>(null);
  const [userHighlights, setUserHighlights] = useState<Square[]>([]);
  const [userArrows, setUserArrows] = useState<ArrowSpec[]>([]);
  const [rightStart, setRightStart] = useState<Square | null>(null);
  const [dropInfo, setDropInfo] = useState<{ to: Square; fenBefore: string } | null>(null);

  if (pieceState.fen !== fen) {
    // Position changed: re-match pieces so moved pieces animate, reset transient UI.
    setPieceState({ fen, pieces: matchPieces(pieceState.pieces, fen) });
    if (dropInfo && dropInfo.fenBefore !== pieceState.fen) setDropInfo(null);
    setSelected(null);
    setPromotion(null);
    setRightStart(null);
    setUserHighlights([]);
    setUserArrows([]);
  }

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setBoardPx(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const chess = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return null;
    }
  }, [fen]);
  const placement = useMemo(() => parsePlacement(fen), [fen]);
  const turn = (fen.split(" ")[1] ?? "w") as "w" | "b";

  const legalTargets = useMemo(() => {
    const src = drag?.from ?? selected;
    if (!src || !chess) return new Map<Square, { capture: boolean; promotion: boolean }>();
    const map = new Map<Square, { capture: boolean; promotion: boolean }>();
    for (const m of chess.moves({ square: src, verbose: true })) {
      const prev = map.get(m.to);
      map.set(m.to, {
        capture: m.isCapture() || m.isEnPassant(),
        promotion: (prev?.promotion ?? false) || !!m.promotion,
      });
    }
    return map;
  }, [chess, drag?.from, selected]);

  const checkSquare = useMemo<Square | null>(() => {
    if (!chess || !chess.inCheck()) return null;
    for (const [sq, code] of placement) if (code === `${turn}K`) return sq;
    return null;
  }, [chess, placement, turn]);

  const sq = boardPx / 8;

  const pointToSquare = useCallback(
    (clientX: number, clientY: number): Square | null => {
      const el = rootRef.current;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const x = Math.floor(((clientX - r.left) / r.width) * 8);
      const y = Math.floor(((clientY - r.top) / r.height) * 8);
      return xyToSquare(x, y, orientation);
    },
    [orientation],
  );

  const canMoveFrom = useCallback(
    (square: Square) => {
      if (!interactive || !chess) return false;
      const code = placement.get(square);
      return !!code && code[0] === turn;
    },
    [interactive, chess, placement, turn],
  );

  const tryMove = useCallback(
    (from: Square, to: Square, viaDrag: boolean): boolean => {
      if (from === to) return false;
      const target = legalTargets.get(to);
      if (!target) {
        // Only report illegal when the user targeted a non-own square.
        const code = placement.get(to);
        if (!code || code[0] !== turn) onIllegalMove?.();
        return false;
      }
      if (target.promotion) {
        setPromotion({ from, to, color: turn });
        if (viaDrag) setDropInfo({ to, fenBefore: fen });
        return true;
      }
      if (viaDrag) setDropInfo({ to, fenBefore: fen });
      onMove?.({ from, to });
      return true;
    },
    [legalTargets, placement, turn, onIllegalMove, onMove, fen],
  );

  const relPos = (e: ReactPointerEvent) => {
    const r = rootRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (promotion) return;
    const square = pointToSquare(e.clientX, e.clientY);
    if (!square) return;

    if (e.button === 2) {
      setRightStart(square);
      return;
    }
    if (e.button !== 0) return;
    onUserGesture?.();
    if (userHighlights.length || userArrows.length) {
      setUserHighlights([]);
      setUserArrows([]);
    }

    // Click-to-move onto a legal target of the selected piece.
    if (selected && selected !== square && legalTargets.has(square)) {
      tryMove(selected, square, false);
      setSelected(null);
      return;
    }

    if (canMoveFrom(square)) {
      const { x, y } = relPos(e);
      try {
        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
      } catch {
        // synthetic pointer events in tests may not register an active OS pointer id
      }
      setDrag({
        from: square,
        code: placement.get(square)!,
        pointerId: e.pointerId,
        startX: x,
        startY: y,
        x,
        y,
        dragging: false,
        wasSelected: selected === square,
      });
      setSelected(square);
    } else {
      if (selected && selected !== square) {
        const code = placement.get(square);
        if (!code || code[0] !== turn) onIllegalMove?.();
      }
      setSelected(null);
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const { x, y } = relPos(e);
    const moved = Math.hypot(x - drag.startX, y - drag.startY) > DRAG_THRESHOLD;
    setDrag({ ...drag, x, y, dragging: drag.dragging || moved });
  };

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const target = pointToSquare(e.clientX, e.clientY);
    if (drag.dragging) {
      if (target && target !== drag.from) {
        const ok = tryMove(drag.from, target, true);
        if (ok) setSelected(null);
      }
    } else if (drag.wasSelected) {
      // Second click on an already-selected piece deselects it.
      setSelected(null);
    }
    setDrag(null);
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button === 2 && rightStart) {
      const end = pointToSquare(e.clientX, e.clientY);
      if (end) {
        if (end === rightStart) {
          setUserHighlights((hs) => (hs.includes(end) ? hs.filter((h) => h !== end) : [...hs, end]));
        } else {
          setUserArrows((as) => {
            const exists = as.find((a) => a.from === rightStart && a.to === end);
            return exists
              ? as.filter((a) => a !== exists)
              : [...as, { from: rightStart, to: end, color: USER_ARROW_COLOR, width: 0.2, opacity: 1 }];
          });
        }
      }
      setRightStart(null);
      return;
    }
    finishDrag(e);
  };

  const hoverSquare = drag?.dragging ? pointToSquareFromRel(drag.x, drag.y, boardPx, orientation) : null;

  const choosePromotion = (piece: "q" | "r" | "b" | "n" | null) => {
    const p = promotion;
    setPromotion(null);
    if (!p || !piece) {
      setDropInfo(null);
      return;
    }
    onMove?.({ from: p.from, to: p.to, promotion: piece });
  };

  // ---------- rendering helpers ----------
  const squareStyle = (s: Square): CSSProperties => {
    const { x, y } = squareToXY(s, orientation);
    return { left: `${x * 12.5}%`, top: `${y * 12.5}%` };
  };

  const highlightSquares: { sq: Square; color: string; key: string }[] = [];
  if (lastMove) {
    highlightSquares.push({ sq: lastMove.from, color: "rgba(255, 255, 51, 0.5)", key: "lm-from" });
    highlightSquares.push({ sq: lastMove.to, color: "rgba(255, 255, 51, 0.5)", key: "lm-to" });
  }
  if (selected && selected !== lastMove?.to && selected !== lastMove?.from) {
    highlightSquares.push({ sq: selected, color: "rgba(255, 255, 51, 0.5)", key: "sel" });
  }
  for (const h of userHighlights) highlightSquares.push({ sq: h, color: "rgba(235, 97, 80, 0.8)", key: `u-${h}` });

  const allArrows = [...arrows, ...userArrows];
  const promoPieces: ("q" | "n" | "r" | "b")[] = ["q", "n", "r", "b"];

  return (
    <div
      ref={rootRef}
      className={styles.board}
      data-testid="board"
      data-fen={fen}
      data-orientation={orientation}
      style={
        {
          "--light": theme.light,
          "--dark": theme.dark,
          "--sq": `${sq}px`,
          cursor: drag?.dragging ? "grabbing" : undefined,
        } as CSSProperties
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        setDrag(null);
        setRightStart(null);
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Squares + coordinates */}
      <svg className={styles.squares} viewBox="0 0 8 8" preserveAspectRatio="none" aria-hidden>
        <rect x="0" y="0" width="8" height="8" fill="var(--light)" />
        {Array.from({ length: 64 }, (_, i) => {
          const x = i % 8;
          const y = Math.floor(i / 8);
          return (x + y) % 2 === 1 ? <rect key={i} x={x} y={y} width="1" height="1" fill="var(--dark)" /> : null;
        })}
      </svg>
      {showCoordinates && <Coordinates orientation={orientation} theme={theme} />}

      {/* Highlights */}
      {highlightSquares.map((h) => (
        <div key={h.key} className={styles.square} style={{ ...squareStyle(h.sq), background: h.color }} />
      ))}
      {checkSquare && <div className={`${styles.square} ${styles.check}`} style={squareStyle(checkSquare)} />}

      {/* Legal move hints */}
      {[...legalTargets.entries()].map(([s, t]) => (
        <div key={`hint-${s}`} className={styles.square} style={squareStyle(s)}>
          <div className={t.capture || placement.has(s) ? styles.captureHint : styles.moveHint} />
        </div>
      ))}

      {/* Hover outline while dragging */}
      {hoverSquare && <div className={`${styles.square} ${styles.hover}`} style={squareStyle(hoverSquare)} />}

      {/* Pieces */}
      {pieceState.pieces.map((p) => {
        const { x, y } = squareToXY(p.square, orientation);
        const isDragged = drag?.dragging && drag.from === p.square;
        const noAnim = dropInfo?.to === p.square;
        return (
          <div
            key={p.id}
            className={styles.piece}
            data-square={p.square}
            data-piece={p.code}
            style={{
              transform: `translate(${x * 100}%, ${y * 100}%)`,
              backgroundImage: `url(/pieces/${pieceSet}/${p.code}.svg)`,
              transition: noAnim || drag?.from === p.square ? "none" : `transform ${animationMs}ms cubic-bezier(0.25, 0.1, 0.25, 1)`,
              opacity: isDragged ? 0 : 1,
              cursor: interactive && p.code[0] === turn ? "grab" : "default",
            }}
          />
        );
      })}

      {/* Arrows */}
      {allArrows.length > 0 && (
        <svg className={styles.arrows} viewBox="0 0 8 8" aria-hidden data-testid="arrows">
          {allArrows.map((a, i) => {
            const { points } = arrowPolygon(a, orientation);
            if (!points) return null;
            return (
              <g key={`${a.from}${a.to}${i}`} opacity={a.opacity ?? 0.8} data-arrow={`${a.from}${a.to}`} data-color={a.color}>
                <polygon points={points} fill={a.color} />
              </g>
            );
          })}
        </svg>
      )}

      {/* Classification badge on the destination square */}
      {badge && (
        <div
          key={`${badge.square}-${badge.type}-${fen}`}
          className={styles.badge}
          data-testid="board-badge"
          data-classification={badge.type}
          style={(() => {
            const { x, y } = squareToXY(badge.square, orientation);
            const size = 12.5 * 0.46;
            const left = Math.min((x + 1) * 12.5 - size * 0.62, 100 - size * 0.75);
            const top = Math.max(y * 12.5 - size * 0.38, -size * 0.25);
            return { left: `${left}%`, top: `${top}%`, width: `${size}%`, height: `${size}%` };
          })()}
        >
          <ClassificationIcon type={badge.type} size={Math.round(sq * 0.46)} />
        </div>
      )}

      {/* Floating dragged piece */}
      {drag?.dragging && (
        <div
          className={styles.dragPiece}
          style={{
            width: sq,
            height: sq,
            transform: `translate(${drag.x - sq / 2}px, ${drag.y - sq / 2}px)`,
            backgroundImage: `url(/pieces/${pieceSet}/${drag.code}.svg)`,
          }}
        />
      )}

      {/* Promotion picker */}
      {promotion && (
        <div className={styles.promoOverlay} onPointerDown={(e) => { e.stopPropagation(); choosePromotion(null); }}>
          {(() => {
            const { x, y } = squareToXY(promotion.to, orientation);
            const downward = y === 0;
            return (
              <div
                className={styles.promoColumn}
                style={{
                  left: `${x * 12.5}%`,
                  top: downward ? "0%" : undefined,
                  bottom: downward ? undefined : "0%",
                  flexDirection: downward ? "column" : "column-reverse",
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                {promoPieces.map((pc) => (
                  <button
                    key={pc}
                    type="button"
                    className={styles.promoPiece}
                    aria-label={`Promote to ${pc}`}
                    data-testid={`promote-${pc}`}
                    style={{ backgroundImage: `url(/pieces/${pieceSet}/${promotion.color}${pc.toUpperCase()}.svg)` }}
                    onClick={() => choosePromotion(pc)}
                  />
                ))}
                <button type="button" className={styles.promoClose} aria-label="Cancel promotion" onClick={() => choosePromotion(null)}>
                  ✕
                </button>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}

function pointToSquareFromRel(x: number, y: number, size: number, orientation: Orientation): Square | null {
  const cx = Math.floor((x / size) * 8);
  const cy = Math.floor((y / size) * 8);
  return xyToSquare(cx, cy, orientation);
}

function Coordinates({ orientation, theme }: { orientation: Orientation; theme: { light: string; dark: string } }) {
  const files = orientation === "white" ? "abcdefgh" : "hgfedcba";
  const ranks = orientation === "white" ? "87654321" : "12345678";
  return (
    <svg className={styles.coords} viewBox="0 0 100 100" aria-hidden>
      {ranks.split("").map((r, y) => (
        <text
          key={`r${r}`}
          x={0.75}
          y={y * 12.5 + 3.1}
          fontSize={2.8}
          fontWeight={600}
          fill={y % 2 === 0 ? theme.dark : theme.light}
        >
          {r}
        </text>
      ))}
      {files.split("").map((f, x) => (
        <text
          key={`f${f}`}
          x={x * 12.5 + 12.5 - 0.8}
          y={99.1}
          fontSize={2.8}
          fontWeight={600}
          textAnchor="end"
          fill={x % 2 === 0 ? theme.light : theme.dark}
        >
          {f}
        </text>
      ))}
    </svg>
  );
}
