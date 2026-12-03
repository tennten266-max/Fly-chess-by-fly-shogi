"use client";

import { useEffect, useState } from "react";
import type { AnalysisResult } from "@/lib/engine/stockfish";
import { formatEval } from "@/lib/engine/uci";
import { pvToSan } from "@/lib/chess/pv";
import { equivalentBestLines } from "@/lib/review/best-moves";
import styles from "./Analysis.module.css";

/** Candidate move colours: best line = light green, all other lines = pale light blue. */
export const BEST_ARROW_COLOR = "rgb(129, 182, 76)";
export const ALT_ARROW_COLOR = "rgb(100, 181, 246)";
export const ARROW_COLORS = [BEST_ARROW_COLOR, ALT_ARROW_COLOR, ALT_ARROW_COLOR, ALT_ARROW_COLOR, ALT_ARROW_COLOR];
/** Opacity per rank: the best move stands out, alternatives stay subtle. */
export const ARROW_OPACITY = [0.85, 0.55, 0.5, 0.45, 0.45];

export interface EngineLinesProps {
  fen: string;
  result: AnalysisResult | null;
  running: boolean;
  multiPv: number;
  engineName: string;
  enabled: boolean;
  onToggle: (on: boolean) => void;
  /** Play the first `count` moves of line `pv`. */
  onPlay: (pv: string[], count: number) => void;
  onHover?: (uci: string | null) => void;
}

export function EngineLines({ fen, result, running, multiPv, engineName, enabled, onToggle, onPlay, onHover }: EngineLinesProps) {
  const allLines = result?.lines.slice(0, multiPv) ?? [];
  // Recommended moves = the best move plus exactly-equivalent alternatives. Other internal
  // MultiPV lines stay available behind a collapsed toggle (analysis itself is unchanged).
  const bestLines = equivalentBestLines(result);
  const bestSet = new Set(bestLines.map((l) => l.multipv));
  const otherLines = allLines.filter((l) => !bestSet.has(l.multipv) && l.pv.length > 0);
  const [showOthers, setShowOthers] = useState(false);
  const lines = showOthers ? [...bestLines, ...otherLines] : bestLines;

  useEffect(() => {
    return () => onHover?.(null);
  }, [onHover, fen]);

  return (
    <div className={styles.engine} data-testid="engine-lines">
      <div className={styles.engineHeader}>
        <label className={styles.switch} title="ライブ解析のオン/オフ" data-testid="engine-toggle-switch">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => onToggle(e.target.checked)}
            data-testid="engine-toggle"
          />
          <span />
        </label>
        <span className={styles.engineName}>{engineName}</span>
        <span className={styles.engineMeta} data-testid="engine-depth">
          {result ? `depth ${result.depth === 99 ? "-" : result.depth}` : enabled ? "準備中…" : "停止中"}
          {result?.nps ? ` · ${(result.nps / 1e6).toFixed(1)}M nps` : ""}
        </span>
        {running && <span className={styles.spinner} aria-label="解析中" />}
      </div>
      {lines.length === 0 && result && result.depth === 99 && (
        <div className={styles.engineEmpty}>{result.lines[0]?.eval.kind === "mate" ? "チェックメイト" : "引き分け"}</div>
      )}
      {lines.map((line) => {
        if (line.pv.length === 0) return null;
        const isBest = bestSet.has(line.multipv);
        const moves = pvToSan(fen, line.pv, 12);
        const e = line.eval;
        const whiteBetter = e.kind === "mate" ? e.winner === "w" : e.cp >= 0;
        return (
          <div
            key={line.multipv}
            className={styles.engineLine}
            data-testid="engine-line"
            data-best={isBest || undefined}
            onPointerEnter={(ev) => {
              if (ev.pointerType === "mouse") onHover?.(line.pv[0]);
            }}
            onPointerLeave={() => onHover?.(null)}
          >
            <span
              className={styles.rankDot}
              style={{ background: isBest ? BEST_ARROW_COLOR : "#888" }}
              title={isBest ? "最善手" : `候補 ${line.multipv}`}
            >
              {isBest ? "★" : line.multipv}
            </span>
            <span className={`${styles.evalPill} ${whiteBetter ? styles.evalPillWhite : styles.evalPillBlack}`} data-testid="line-eval">
              {formatEval(e)}
            </span>
            <span className={styles.pv}>
              {moves.map((m, mi) => (
                <button
                  key={mi}
                  type="button"
                  className={`${styles.pvMove} ${mi === 0 ? styles.pvFirst : ""}`}
                  onClick={() => {
                    onHover?.(null);
                    onPlay(line.pv, mi + 1);
                  }}
                  title="クリックで盤面に反映"
                >
                  {m.prefix && <span className={styles.pvNo}>{m.prefix}</span>}
                  {m.san}
                </button>
              ))}
            </span>
          </div>
        );
      })}
      {otherLines.length > 0 && (
        <button
          type="button"
          className={styles.othersToggle}
          onClick={() => setShowOthers((v) => !v)}
          aria-expanded={showOthers}
          data-testid="engine-lines-toggle"
        >
          {showOthers ? "他の候補手を隠す" : `他の候補手を表示 (${otherLines.length})`}
        </button>
      )}
    </div>
  );
}
