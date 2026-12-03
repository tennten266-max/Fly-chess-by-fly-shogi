"use client";

import type { ClassificationKind } from "@/lib/review/classification";
import { CLASSIFICATIONS } from "@/lib/review/classification";
import { ClassificationIcon } from "@/components/ClassificationIcon";
import styles from "./Review.module.css";

/** Round Chess.com-style classification icon, optionally followed by the Japanese label. */
export function MoveBadge({
  kind,
  size = "md",
  showLabel = false,
}: {
  kind: ClassificationKind;
  size?: "sm" | "md" | "lg";
  showLabel?: boolean;
}) {
  const meta = CLASSIFICATIONS[kind];
  if (!meta) return null;

  const iconSizes = { sm: 18, md: 22, lg: 28 };
  const fontSizes = { sm: 12, md: 14, lg: 16 };

  return (
    <span
      className={styles.badgeInline}
      title={`${meta.label}: ${meta.description}`}
      data-testid="move-badge"
      data-classification={kind}
    >
      <ClassificationIcon type={kind} size={iconSizes[size]} title={meta.label} />
      {showLabel && (
        <span className={styles.badgeLabel} style={{ color: meta.color, fontSize: fontSizes[size] }}>
          {meta.label}
        </span>
      )}
    </span>
  );
}
