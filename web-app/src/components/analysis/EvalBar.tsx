"use client";

import type { Eval } from "@/lib/engine/uci";
import { formatEvalShort } from "@/lib/engine/uci";
import { winPercent } from "@/lib/review/win";
import styles from "./Analysis.module.css";

export interface EvalBarProps {
  evaluation: Eval | null;
  orientation: "white" | "black";
  height: number;
  width?: number;
  horizontal?: boolean;
}

/** Evaluation bar (vertical on desktop/tablet, compact horizontal bar on mobile). */
export function EvalBar({ evaluation, orientation, height, width, horizontal = false }: EvalBarProps) {
  const white = evaluation ? winPercent(evaluation) : 50;
  // keep a sliver of each colour visible like the familiar bar
  const pct = Math.max(2, Math.min(98, white));
  const whiteAhead = evaluation ? white >= 50 : true;
  const label = evaluation ? formatEvalShort(evaluation) : "";
  const flipped = orientation === "black";

  if (horizontal) {
    return (
      <div
        className={`${styles.evalBar} ${styles.evalBarHorizontal}`}
        style={{ height, width: width ?? "100%" }}
        data-testid="eval-bar"
        data-eval={label}
        data-white={white.toFixed(1)}
      >
        <div
          className={styles.evalWhiteHorizontal}
          style={{
            width: `${pct}%`,
            left: flipped ? undefined : 0,
            right: flipped ? 0 : undefined,
          }}
        />
        <span
          className={`${styles.evalTextHorizontal} ${whiteAhead ? styles.evalTextDark : styles.evalTextLight}`}
          style={whiteAhead !== flipped ? { left: 6 } : { right: 6 }}
          data-testid="eval-score"
        >
          {label || "0.0"}
        </span>
      </div>
    );
  }

  return (
    <div className={styles.evalBar} style={{ height }} data-testid="eval-bar" data-eval={label} data-white={white.toFixed(1)}>
      <div
        className={styles.evalWhite}
        style={{
          height: `${pct}%`,
          top: flipped ? 0 : undefined,
          bottom: flipped ? undefined : 0,
        }}
      />
      <span
        className={`${styles.evalText} ${whiteAhead ? styles.evalTextDark : styles.evalTextLight}`}
        style={whiteAhead !== flipped ? { bottom: 4 } : { top: 4 }}
        data-testid="eval-score"
      >
        {label || "0.0"}
      </span>
    </div>
  );
}
