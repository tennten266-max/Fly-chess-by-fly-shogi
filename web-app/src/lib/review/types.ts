export type Classification =
  | "brilliant"
  | "great"
  | "best"
  | "excellent"
  | "good"
  | "book"
  | "inaccuracy"
  | "mistake"
  | "blunder"
  | "miss"
  | "forced";

export interface ClassificationMeta {
  label: string;
  /** Japanese label used throughout the UI. */
  labelJa: string;
  /** Short glyph shown in move lists, e.g. "!!" */
  glyph: string;
  color: string;
  /** Whether it counts as a "good" outcome (used for UI tone). */
  positive: boolean;
  /** Move text in the move list is tinted with `color` (Chess.com highlights these). */
  tintText: boolean;
}

/** Display metadata. Colours follow the familiar Chess.com review palette. */
export const CLASSIFICATION_META: Record<Classification, ClassificationMeta> = {
  brilliant: { label: "Brilliant", labelJa: "絶妙手", glyph: "!!", color: "#26C2A3", positive: true, tintText: true },
  great: { label: "Great", labelJa: "好手", glyph: "!", color: "#749BBF", positive: true, tintText: true },
  best: { label: "Best", labelJa: "最善手", glyph: "★", color: "#81B64C", positive: true, tintText: false },
  excellent: { label: "Excellent", labelJa: "とても好手", glyph: "👍", color: "#81B64C", positive: true, tintText: false },
  good: { label: "Good", labelJa: "良好手", glyph: "✓", color: "#95B776", positive: true, tintText: false },
  book: { label: "Book", labelJa: "定跡", glyph: "📖", color: "#D5A47D", positive: true, tintText: false },
  inaccuracy: { label: "Inaccuracy", labelJa: "やや悪手", glyph: "?!", color: "#F7C631", positive: false, tintText: true },
  mistake: { label: "Mistake", labelJa: "悪手", glyph: "?", color: "#FFA459", positive: false, tintText: true },
  blunder: { label: "Blunder", labelJa: "大悪手", glyph: "??", color: "#FA412D", positive: false, tintText: true },
  miss: { label: "Miss", labelJa: "見逃し", glyph: "✕", color: "#FF7769", positive: false, tintText: true },
  forced: { label: "Forced", labelJa: "強制手", glyph: "→", color: "#97AF8B", positive: true, tintText: false },
};

/** Order used in the Overview statistics table. */
export const STATS_ORDER: Classification[] = [
  "brilliant",
  "great",
  "book",
  "best",
  "excellent",
  "good",
  "inaccuracy",
  "mistake",
  "miss",
  "blunder",
];
