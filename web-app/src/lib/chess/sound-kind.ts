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

export interface SoundMoveInfo {
  color: "w" | "b";
  isCheck: boolean;
  isCheckmate: boolean;
  isCapture: boolean;
  isCastle: boolean;
  promotion?: string;
}

/**
 * Picks the sound for a move (priority from Chess_review):
 * game end > check > promotion > castle > capture > plain move.
 */
export function soundForMove(move: SoundMoveInfo, perspective: "w" | "b"): SoundKind {
  if (move.isCheckmate) return "game-end";
  if (move.isCheck) return "check";
  if (move.promotion) return "promote";
  if (move.isCastle) return "castle";
  if (move.isCapture) return "capture";
  return move.color === perspective ? "move-self" : "move-opponent";
}
