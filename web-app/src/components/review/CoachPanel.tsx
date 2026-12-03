"use client";

import type { MoveReview } from "@/lib/review/classification";
import { MoveBadge } from "./MoveBadge";
import styles from "./Review.module.css";

interface CoachPanelProps {
  review?: MoveReview;
  onPreviewBest?: (uci: string) => void;
}

export function CoachPanel({ review, onPreviewBest }: CoachPanelProps) {
  if (!review) return null;

  const isBest = review.classification === "best" || review.classification === "book" || review.classification === "forced";
  const dropRounded = Math.round(review.winDrop);

  return (
    <div className={styles.coachCard} data-testid="coach-panel">
      <div className={styles.coachHeader}>
        <MoveBadge kind={review.classification} size="md" showLabel />
        <span className={styles.coachTitle}>{review.san}</span>
      </div>

      <p className={styles.coachText}>{review.explanation}</p>

      {!isBest && review.bestSan && (
        <div className={styles.coachSuggestion}>
          <span>最善手:</span>
          <span
            className={styles.coachSuggestionMove}
            onClick={() => review.bestUci && onPreviewBest?.(review.bestUci)}
            title="クリックで候補矢印を表示"
          >
            {review.bestSan}
          </span>
          {dropRounded > 0 && (
            <span style={{ color: "var(--text-subtle)", marginLeft: "auto" }}>
              - {dropRounded}% 勝率低下
            </span>
          )}
        </div>
      )}
    </div>
  );
}
