"use client";

import type { ClassificationKind } from "@/lib/review/classification";
import { CLASSIFICATIONS } from "@/lib/review/classification";
import type { GameReviewReport } from "@/lib/review/accuracy";
import { STATS_ORDER } from "@/lib/review/types";
import { ClassificationIcon } from "@/components/ClassificationIcon";
import styles from "./Review.module.css";

interface PlayerInfo {
  name: string;
  elo?: string;
}

interface ClassificationStatsProps {
  report: GameReviewReport;
  white: PlayerInfo;
  black: PlayerInfo;
  onSelectMove?: (nodeId: string) => void;
  currentNodeId?: string;
}

function Avatar({ color, name }: { color: "w" | "b"; name: string }) {
  return (
    <div className={`${styles.avatar} ${color === "w" ? styles.avatarWhite : styles.avatarBlack}`} title={name}>
      <span
        className={styles.avatarPawn}
        style={{ backgroundImage: `url(/pieces/cburnett/${color === "w" ? "wP" : "bP"}.svg)` }}
        aria-hidden
      />
    </div>
  );
}

/** Overview tab: players, accuracy and the per-classification count table (Chess.com layout). */
export function ClassificationStats({ report, white, black, onSelectMove, currentNodeId }: ClassificationStatsProps) {
  const { moves } = report;

  const handleRowClick = (kind: ClassificationKind) => {
    if (!onSelectMove) return;
    const matching = moves.filter((m) => m.classification === kind);
    if (matching.length === 0) return;
    // Cycle to the next occurrence after the current node, or the first occurrence
    const currentIndex = matching.findIndex((m) => m.nodeId === currentNodeId);
    const next = matching[(currentIndex + 1) % matching.length];
    if (next) onSelectMove(next.nodeId);
  };

  return (
    <div className={styles.statsCard} data-testid="classification-stats">
      <div className={styles.overviewGrid}>
        <span className={styles.rowLabel}>プレイヤー</span>
        <div className={styles.playerCell}>
          <Avatar color="w" name={white.name} />
          <span className={styles.playerName} title={white.name}>
            {white.name}
          </span>
          {white.elo && <span className={styles.playerElo}>({white.elo})</span>}
        </div>
        <span />
        <div className={styles.playerCell}>
          <Avatar color="b" name={black.name} />
          <span className={styles.playerName} title={black.name}>
            {black.name}
          </span>
          {black.elo && <span className={styles.playerElo}>({black.elo})</span>}
        </div>

        <span className={styles.rowLabel}>正確度</span>
        <span className={`${styles.accBox} ${styles.accWhite}`} data-testid="white-accuracy">
          {report.white.accuracy.toFixed(1)}
        </span>
        <span />
        <span className={`${styles.accBox} ${styles.accBlack}`} data-testid="black-accuracy">
          {report.black.accuracy.toFixed(1)}
        </span>
      </div>

      <div className={styles.divider} />

      <div className={styles.breakdown} data-testid="breakdown-list">
        {STATS_ORDER.map((kind) => {
          const meta = CLASSIFICATIONS[kind];
          const wCount = report.white.counts[kind] ?? 0;
          const bCount = report.black.counts[kind] ?? 0;
          const isSelected = moves.some((m) => m.classification === kind && m.nodeId === currentNodeId);

          return (
            <div
              key={kind}
              className={`${styles.breakdownRow} ${isSelected ? styles.breakdownRowActive : ""}`}
              onClick={() => handleRowClick(kind)}
              title={wCount + bCount > 0 ? `クリックで該当の指し手に移動 (${meta.label})` : undefined}
              data-testid={`breakdown-row-${kind}`}
            >
              <span className={styles.rowLabel}>{meta.label}</span>
              <span className={styles.count} style={wCount > 0 ? { color: meta.color } : undefined} data-zero={wCount === 0 || undefined}>
                {wCount}
              </span>
              <span className={styles.rowIcon}>
                <ClassificationIcon type={kind} size={22} />
              </span>
              <span className={styles.count} style={bCount > 0 ? { color: meta.color } : undefined} data-zero={bCount === 0 || undefined}>
                {bCount}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
