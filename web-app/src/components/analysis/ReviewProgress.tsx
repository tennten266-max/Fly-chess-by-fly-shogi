"use client";

import { analysisStore, pauseReview, restartReview, startReview } from "@/lib/store/analysis";
import { useStore } from "@/lib/store/create-store";
import styles from "./Analysis.module.css";

export function ReviewProgress({ hasGame }: { hasGame: boolean }) {
  const review = useStore(analysisStore, (s) => s.review);
  const variation = useStore(analysisStore, (s) => s.variation);
  const workers = useStore(analysisStore, (s) => s.engineInfo?.workers ?? 1);

  if (!hasGame && variation.status === "idle") return null;

  const pct = review.total ? Math.round((review.done / review.total) * 100) : 0;
  const elapsed = review.startedAt && review.finishedAt ? (review.finishedAt - review.startedAt) / 1000 : 0;
  const varRunning = variation.status === "running";

  return (
    <div
      className={styles.progress}
      data-testid="review-progress"
      data-status={review.status}
      data-variation-status={variation.status}
    >
      {review.status === "error" || variation.status === "error" ? (
        <span className={styles.errorText}>エンジンエラー: {review.error ?? variation.error}</span>
      ) : !hasGame && varRunning ? (
        <>
          <span className={styles.spinner} aria-hidden />
          <span>分岐を解析中 ({variation.analyzingIds.length}手)…</span>
          <div style={{ flex: 1 }} />
        </>
      ) : (
        <>
          <span className={styles.progressLabel}>
            {review.status === "loading" && "エンジン起動中…"}
            {review.status === "running" && `解析中 ${review.done}/${review.total}${workers > 1 ? ` (${workers}並列)` : ""}`}
            {review.status === "paused" && `一時停止 ${review.done}/${review.total}`}
            {review.status === "done" &&
              (varRunning
                ? `分岐を解析中 (${variation.analyzingIds.length})…`
                : elapsed > 0
                  ? `解析完了 (d${review.depth}, ${elapsed.toFixed(1)}秒)`
                  : "解析完了 (キャッシュ)")}
            {review.status === "idle" && (varRunning ? "分岐を解析中…" : "未解析")}
          </span>
          <div className={styles.progressTrack}>
            <div className={styles.progressFill} style={{ width: `${review.status === "done" ? 100 : pct}%` }} />
          </div>
        </>
      )}
      {review.status === "running" || review.status === "loading" ? (
        <button type="button" className={`btn ${styles.progressBtn}`} onClick={pauseReview} data-testid="review-pause">
          停止
        </button>
      ) : review.status === "done" ? (
        <button type="button" className={`btn ${styles.progressBtn}`} onClick={restartReview} title="現在の設定で再解析">
          再解析
        </button>
      ) : hasGame ? (
        <button type="button" className={`btn ${styles.progressBtn}`} onClick={() => void startReview()} data-testid="review-start">
          {review.status === "paused" ? "再開" : "解析開始"}
        </button>
      ) : null}
    </div>
  );
}
