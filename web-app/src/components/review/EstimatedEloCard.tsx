"use client";

import { useMemo } from "react";
import type { GameReviewReport } from "@/lib/review/accuracy";
import { estimateGameElos, type PlayerEloEstimate } from "@/lib/review/elo";
import styles from "./Review.module.css";

interface PlayerInfo {
  name: string;
  elo?: string;
}

export interface EstimatedEloCardProps {
  report: GameReviewReport;
  white: PlayerInfo;
  black: PlayerInfo;
  event?: string;
}

const SCALE_MAX = 3000;

function meterPercent(elo: number | null): number {
  if (elo === null) return 0;
  return Math.max(4, Math.min(100, Math.round((elo / SCALE_MAX) * 100)));
}

function formatDelta(delta: number | null): { text: string; tone: "pos" | "neg" | "even" } | null {
  if (delta === null) return null;
  if (delta > 0) return { text: `+${delta}`, tone: "pos" };
  if (delta < 0) return { text: `${delta}`, tone: "neg" };
  return { text: "±0", tone: "even" };
}

function PlayerMeterRow({
  side,
  name,
  est,
}: {
  side: "w" | "b";
  name: string;
  est: PlayerEloEstimate;
}) {
  const pct = meterPercent(est.estimatedElo);
  const actualPct = est.actualElo !== null ? meterPercent(est.actualElo) : null;
  const delta = formatDelta(est.deltaFromActual);

  return (
    <div className={styles.eloPlayerRow} data-testid={`elo-row-${side}`}>
      <div className={styles.eloRowTop}>
        <div className={styles.eloIdentity}>
          <span className={`${styles.eloColorChip} ${side === "w" ? styles.eloChipWhite : styles.eloChipBlack}`}>
            {side === "w" ? "W" : "B"}
          </span>
          <span className={styles.eloPlayerName} title={name}>
            {name}
          </span>
          <span className={styles.eloTierTag}>{est.tierLabel}</span>
        </div>

        <div className={styles.eloNumbers}>
          {est.estimatedElo !== null ? (
            <span
              className={`${styles.eloBadge} ${side === "w" ? styles.accWhite : styles.accBlack}`}
              data-testid={`${side === "w" ? "white" : "black"}-estimated-elo`}
            >
              {est.estimatedElo}
            </span>
          ) : (
            <span
              className={styles.eloInsufficient}
              data-testid={`${side === "w" ? "white" : "black"}-estimated-elo`}
            >
              算出不可
            </span>
          )}
        </div>
      </div>

      <div className={styles.eloTrack} aria-hidden>
        <div
          className={`${styles.eloFill} ${side === "w" ? styles.eloFillWhite : styles.eloFillBlack}`}
          style={{ width: `${pct}%` }}
        />
        {actualPct !== null && (
          <span
            className={styles.eloActualTick}
            style={{ left: `${actualPct}%` }}
            title={`記録レーティング: ${est.actualElo}`}
          />
        )}
      </div>

      <div className={styles.eloSubRow}>
        {est.actualElo !== null ? (
          <>
            <span>記録レート: {est.actualElo}</span>
            {delta && (
              <span
                className={
                  delta.tone === "pos"
                    ? styles.eloDeltaPos
                    : delta.tone === "neg"
                      ? styles.eloDeltaNeg
                      : styles.eloDeltaEven
                }
              >
                本局比 {delta.text}
              </span>
            )}
          </>
        ) : (
          <span>記録レート情報なし（盤面内容のみで推計）</span>
        )}
        {est.confidence === "low" && <span className={styles.eloLowConf}>短手数・参考値</span>}
      </div>
    </div>
  );
}

/**
 * Chess.com-style single-game Estimated ELO visual comparison card for Overview.
 */
export function EstimatedEloCard({ report, white, black, event }: EstimatedEloCardProps) {
  const elos = useMemo(
    () =>
      estimateGameElos(report, white.elo, black.elo, {
        whiteName: white.name,
        blackName: black.name,
        event,
      }),
    [report, white.elo, black.elo, white.name, black.name, event]
  );

  return (
    <section className={styles.eloCard} data-testid="estimated-elo-card" aria-label="推定ELO比較">
      <div className={styles.eloCardHeader}>
        <span className={styles.eloCardTitle}>推定ELO（本局の実力推計）</span>
        <span className={styles.eloEstimateTag}>推計値</span>
      </div>

      <div className={styles.eloPlayersList}>
        <PlayerMeterRow side="w" name={white.name} est={elos.white} />
        <PlayerMeterRow side="b" name={black.name} est={elos.black} />
      </div>

      <p className={styles.eloFootnote}>
        ※ Stockfish解析の勝率損失・着手分類から算出した本局限定の推定値（50刻み）であり、実際のChess.comレーティングとは異なります。
      </p>
    </section>
  );
}
