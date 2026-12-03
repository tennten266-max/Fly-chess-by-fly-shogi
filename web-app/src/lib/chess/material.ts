import { parsePlacement } from "@/components/board/board-utils";

export const PIECE_VALUES: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

const START_COUNTS: Record<string, number> = { p: 8, n: 2, b: 2, r: 2, q: 1 };

export interface MaterialInfo {
  /** Pieces captured BY white (i.e. missing black pieces), ordered p,n,b,r,q. */
  capturedByWhite: string[];
  capturedByBlack: string[];
  /** Material balance from white's point of view (positive = white ahead). */
  balance: number;
}

/** Derives captured pieces and material balance from a FEN (promotions handled approximately). */
export function materialInfo(fen: string): MaterialInfo {
  const placement = parsePlacement(fen);
  const counts: Record<"w" | "b", Record<string, number>> = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0 },
  };
  let wMat = 0;
  let bMat = 0;
  for (const code of placement.values()) {
    const color = code[0] as "w" | "b";
    const t = code[1].toLowerCase();
    if (t === "k") continue;
    counts[color][t]++;
    if (color === "w") wMat += PIECE_VALUES[t];
    else bMat += PIECE_VALUES[t];
  }
  const missing = (color: "w" | "b") => {
    const out: string[] = [];
    // Promoted pieces beyond the starting count consume missing pawns.
    let extra = 0;
    for (const t of ["n", "b", "r", "q"]) extra += Math.max(0, counts[color][t] - START_COUNTS[t]);
    for (const t of ["p", "n", "b", "r", "q"]) {
      let miss = Math.max(0, START_COUNTS[t] - counts[color][t]);
      if (t === "p") miss = Math.max(0, miss - extra);
      for (let i = 0; i < miss; i++) out.push(t);
    }
    return out;
  };
  return { capturedByWhite: missing("b"), capturedByBlack: missing("w"), balance: wMat - bMat };
}

/** Splits SAN into an optional piece letter and the rest, e.g. "Nf3" -> { piece: "N", text: "f3" }. */
export function figurineSan(san: string): { piece: "K" | "Q" | "R" | "B" | "N" | null; text: string } {
  const first = san[0];
  if (first === "K" || first === "Q" || first === "R" || first === "B" || first === "N") {
    return { piece: first, text: san.slice(1) };
  }
  return { piece: null, text: san };
}

export function formatClock(seconds: number | undefined): string | null {
  if (seconds === undefined) return null;
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(Math.floor(sec)).padStart(2, "0")}`;
  if (s < 20) return `${m}:${sec.toFixed(1).padStart(4, "0")}`;
  return `${m}:${String(Math.floor(sec)).padStart(2, "0")}`;
}
