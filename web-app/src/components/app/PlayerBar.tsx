"use client";

import { materialInfo, formatClock } from "@/lib/chess/material";
import styles from "./App.module.css";

export interface PlayerBarProps {
  name: string;
  elo?: string;
  color: "w" | "b";
  fen: string;
  clock?: number;
  active: boolean;
  pieceSet: string;
  width: number;
}

const ORDER = ["p", "n", "b", "r", "q"];

export function PlayerBar({ name, elo, color, fen, clock, active, pieceSet, width }: PlayerBarProps) {
  const info = materialInfo(fen);
  // Pieces this player captured are of the opposite colour.
  const captured = (color === "w" ? info.capturedByWhite : info.capturedByBlack).slice().sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const capturedColor = color === "w" ? "b" : "w";
  const adv = color === "w" ? info.balance : -info.balance;
  const clockText = formatClock(clock);

  const groups: string[][] = [];
  for (const p of captured) {
    const last = groups[groups.length - 1];
    if (last && last[0] === p) last.push(p);
    else groups.push([p]);
  }

  return (
    <div className={styles.playerBar} style={{ width }} data-testid={`player-${color}`}>
      <div className={styles.avatar} data-color={color}>
        <span style={{ backgroundImage: `url(/pieces/${pieceSet}/${color}P.svg)` }} />
      </div>
      <div className={styles.playerInfo}>
        <div className={styles.playerNameRow}>
          <span className={styles.playerName}>{name}</span>
          {elo && <span className={styles.playerElo}>({elo})</span>}
        </div>
        <div className={styles.captured}>
          {groups.map((g, gi) => (
            <span key={gi} className={styles.capturedGroup}>
              {g.map((p, i) => (
                <span
                  key={i}
                  className={styles.capturedPiece}
                  style={{ backgroundImage: `url(/pieces/${pieceSet}/${capturedColor}${p.toUpperCase()}.svg)` }}
                />
              ))}
            </span>
          ))}
          {adv > 0 && <span className={styles.materialAdv}>+{adv}</span>}
        </div>
      </div>
      {clockText && (
        <div className={`${styles.clock} ${active ? styles.clockActive : ""}`} data-color={color}>
          {clockText}
        </div>
      )}
    </div>
  );
}
