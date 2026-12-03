import { CLASSIFICATION_META, type Classification } from "@/lib/review/types";

/**
 * Original SVG badges for move classifications (circle + glyph).
 * Designed from scratch; colours follow the common review palette.
 */
export function ClassificationIcon({ type, size = 18, title }: { type: Classification; size?: number; title?: string }) {
  const meta = CLASSIFICATION_META[type];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      role="img"
      aria-label={title ?? meta.label}
      className="classification-icon"
      data-classification={type}
      style={{ flex: "none", display: "block" }}
    >
      <title>{title ?? meta.label}</title>
      <circle cx="12" cy="12" r="11.5" fill={meta.color} />
      <circle cx="12" cy="12" r="11.5" fill="url(#cls-shine)" opacity="0.18" />
      <Glyph type={type} />
    </svg>
  );
}

function TextGlyph({ text, size = 13, dx = 0 }: { text: string; size?: number; dx?: number }) {
  return (
    <text
      x={12 + dx}
      y={12}
      textAnchor="middle"
      dominantBaseline="central"
      fill="#fff"
      fontSize={size}
      fontWeight={900}
      fontFamily="'Segoe UI', Arial, sans-serif"
      letterSpacing={text.length > 1 ? -1.2 : 0}
      style={{ paintOrder: "stroke" }}
      stroke="rgba(0,0,0,0.12)"
      strokeWidth={0.6}
    >
      {text}
    </text>
  );
}

function Glyph({ type }: { type: Classification }) {
  switch (type) {
    case "brilliant":
      return <TextGlyph text="!!" size={14} dx={-0.4} />;
    case "great":
      return <TextGlyph text="!" size={15} />;
    case "inaccuracy":
      return <TextGlyph text="?!" size={12.5} dx={-0.3} />;
    case "mistake":
      return <TextGlyph text="?" size={15} />;
    case "blunder":
      return <TextGlyph text="??" size={13} dx={-0.4} />;
    case "best":
      // five-pointed star
      return (
        <path
          d="M12 4.6l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L4.8 9.9l5-.7z"
          fill="#fff"
        />
      );
    case "excellent":
      // thumbs up
      return (
        <path
          d="M6.2 11h2.4v7.4H6.2zM9.6 18.4V11l3-5.2c.3-.5.9-.7 1.4-.4.6.3.8 1 .6 1.6L13.9 10h3.7c1 0 1.7.9 1.5 1.8l-1.1 5.3c-.2.8-.9 1.3-1.7 1.3z"
          fill="#fff"
        />
      );
    case "good":
      return <path d="M6.3 12.6l3.6 3.6 7.8-8" stroke="#fff" strokeWidth={2.8} fill="none" strokeLinecap="round" strokeLinejoin="round" />;
    case "book":
      return (
        <g fill="#fff">
          <path d="M5.5 7.2c2.2-.6 4.3-.3 6 .9v10c-1.7-1.1-3.8-1.4-6-.8z" />
          <path d="M18.5 7.2c-2.2-.6-4.3-.3-6 .9v10c1.7-1.1 3.8-1.4 6-.8z" opacity="0.85" />
        </g>
      );
    case "miss":
      return <path d="M8 8l8 8M16 8l-8 8" stroke="#fff" strokeWidth={2.8} strokeLinecap="round" />;
    case "forced":
      return <path d="M6 12h10M12.5 7.5L17 12l-4.5 4.5" stroke="#fff" strokeWidth={2.6} fill="none" strokeLinecap="round" strokeLinejoin="round" />;
  }
}

/** Shared gradient defs; render once near the root. */
export function ClassificationDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden>
      <defs>
        <linearGradient id="cls-shine" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" />
          <stop offset="1" stopColor="#000" />
        </linearGradient>
      </defs>
    </svg>
  );
}
