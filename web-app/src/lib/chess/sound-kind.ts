import type { MoveRecord } from "./pgn";

export type SoundKind =
  | "move-self"
  | "move-opponent"
  | "capture"
  | "check"
  | "castle"
  | "promote"
  | "game-start"
  | "game-end"
  | "illegal";

/**
 * Picks the sound for a move, following the same priority Chess.com uses:
 * game end > check > promotion > castle > capture > plain move.
 */
export function soundForMove(move: Pick<MoveRecord, "color" | "isCheck" | "isCheckmate" | "isCapture" | "isCastle" | "promotion">, perspective: "w" | "b"): SoundKind {
  if (move.isCheckmate) return "game-end";
  if (move.isCheck) return "check";
  if (move.promotion) return "promote";
  if (move.isCastle) return "castle";
  if (move.isCapture) return "capture";
  return move.color === perspective ? "move-self" : "move-opponent";
}
