"use client";

import { materialInfo } from "@/lib/chess/material";
import styles from "./FlyChess.module.css";

export interface PlayerBarProps {
  name: string;
  sub: string;
  color: "w" | "b";
  fen: string;
  active: boolean;
  pieceSet: string;
  testId: string;
}

const ORDER = ["p", "n", "b", "r", "q"];

/** Player strip with captured pieces (adapted from Chess_review PlayerBar, clock removed). */
export function PlayerBar({ name, sub, color, fen, active, pieceSet, testId }: PlayerBarProps) {
  const info = materialInfo(fen);
  const captured = (color === "w" ? info.capturedByWhite : info.capturedByBlack)
    .slice()
    .sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const capturedColor = color === "w" ? "b" : "w";
  const adv = color === "w" ? info.balance : -info.balance;

  return (
    <div className={`${styles.playerBar} ${active ? styles.playerActive : ""}`} data-testid={testId} data-color={color}>
      <div className={styles.avatar} data-color={color}>
        <span style={{ backgroundImage: `url(/pieces/${pieceSet}/${color}K.svg)` }} />
      </div>
      <div className={styles.playerInfo}>
        <div className={styles.playerNameRow}>
          <span className={styles.playerName}>{name}</span>
          <span className={styles.playerSub}>{sub}</span>
        </div>
        <div className={styles.captured}>
          {captured.map((p, i) => (
            <span
              key={i}
              className={styles.capturedPiece}
              style={{ backgroundImage: `url(/pieces/${pieceSet}/${capturedColor}${p.toUpperCase()}.svg)` }}
            />
          ))}
          {adv > 0 && <span className={styles.materialAdv}>+{adv}</span>}
        </div>
      </div>
      {active && <span className={styles.turnDot} aria-label="手番" />}
    </div>
  );
}
