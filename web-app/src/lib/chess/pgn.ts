import { Chess, type Move, type Square, DEFAULT_POSITION } from "chess.js";
import { createTree, playMove, type GameTree } from "./game-tree";

export type Color = "w" | "b";
export type PieceSymbol = "p" | "n" | "b" | "r" | "q" | "k";

export interface GameHeaders {
  event?: string;
  site?: string;
  date?: string;
  white: string;
  black: string;
  whiteElo?: string;
  blackElo?: string;
  result: string;
  timeControl?: string;
  termination?: string;
  eco?: string;
  opening?: string;
  link?: string;
  /** All raw header tags as found in the PGN. */
  raw: Record<string, string>;
}

/** A single played move with everything the UI and analysis need. */
export interface MoveRecord {
  /** 1-based half-move index within the game. */
  ply: number;
  color: Color;
  san: string;
  /** UCI notation, e.g. "e2e4" or "e7e8q". */
  uci: string;
  from: Square;
  to: Square;
  piece: PieceSymbol;
  captured?: PieceSymbol;
  promotion?: PieceSymbol;
  fenBefore: string;
  fenAfter: string;
  isCapture: boolean;
  isCheck: boolean;
  isCheckmate: boolean;
  isCastle: boolean;
  isEnPassant: boolean;
  /** Remaining clock after the move in seconds, from Chess.com style `[%clk h:mm:ss]` comments. */
  clock?: number;
  comment?: string;
}

export interface ParsedGame {
  headers: GameHeaders;
  startFen: string;
  moves: MoveRecord[];
  /** Full game tree including any PGN `( ... )` Recursive Annotation Variations. */
  tree?: GameTree;
  /** Index of the game in the source PGN (0-based). */
  index: number;
}

export interface PgnParseError {
  index: number;
  message: string;
  /** Short preview of the problematic game text. */
  preview: string;
}

export interface PgnParseResult {
  games: ParsedGame[];
  errors: PgnParseError[];
}

/** Normalises line endings and strips BOM / zero-width characters often present in exported files. */
export function normalizePgnText(text: string): string {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/[\u200B-\u200D\u2060]/g, "")
    .replace(/\r\n?/g, "\n");
}

/**
 * Splits a (possibly multi-game) PGN database into individual game strings.
 * A new game starts at a header block (`[Tag "..."]`) that follows movetext.
 */
export function splitPgn(text: string): string[] {
  const lines = normalizePgnText(text).split("\n");
  const games: string[] = [];
  let current: string[] = [];
  let seenMoves = false;

  const flush = () => {
    const joined = current.join("\n").trim();
    if (joined) games.push(joined);
    current = [];
    seenMoves = false;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const isHeader = /^\[[A-Za-z0-9_]+\s+".*"\]\s*$/.test(trimmed);
    if (isHeader && seenMoves) flush();
    if (!isHeader && trimmed !== "") seenMoves = true;
    current.push(line);
  }
  flush();
  return games;
}

const CLOCK_RE = /\[%clk\s+(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)\]/;

export function parseClock(comment: string | undefined): number | undefined {
  if (!comment) return undefined;
  const m = CLOCK_RE.exec(comment);
  if (!m) return undefined;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** Removes engine/clock command annotations (`[%...]`) from a comment, leaving human text. */
export function cleanComment(comment: string | undefined): string | undefined {
  if (!comment) return undefined;
  const cleaned = comment.replace(/\[%[^\]]*\]/g, "").trim();
  return cleaned || undefined;
}

export function toUci(move: Pick<Move, "from" | "to" | "promotion">): string {
  return `${move.from}${move.to}${move.promotion ?? ""}`;
}

function buildHeaders(raw: Record<string, string>): GameHeaders {
  const val = (k: string) => {
    const v = raw[k];
    return v && v !== "?" && v !== "????.??.??" ? v : undefined;
  };
  return {
    event: val("Event"),
    site: val("Site"),
    date: val("UTCDate") && !val("Date") ? val("UTCDate") : val("Date"),
    white: val("White") ?? "White",
    black: val("Black") ?? "Black",
    whiteElo: val("WhiteElo"),
    blackElo: val("BlackElo"),
    result: raw["Result"] ?? "*",
    timeControl: val("TimeControl"),
    termination: val("Termination"),
    eco: val("ECO"),
    opening: val("Opening") ?? extractOpeningFromEcoUrl(val("ECOUrl")),
    link: val("Link"),
    raw,
  };
}

function extractOpeningFromEcoUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const slug = url.split("/").pop();
  if (!slug) return undefined;
  return decodeURIComponent(slug).replace(/-/g, " ");
}

/** Parses a single game. Throws an Error with a human readable message when invalid. */
export function parseSingleGame(pgn: string, index = 0): ParsedGame {
  const chess = new Chess();
  try {
    chess.loadPgn(pgn, { strict: false });
  } catch (e) {
    throw new Error(e instanceof Error ? e.message : String(e));
  }

  const raw = chess.getHeaders() as Record<string, string>;
  const variant = raw["Variant"];
  if (variant && !/^(standard|from position)$/i.test(variant)) {
    throw new Error(`Unsupported variant: ${variant}`);
  }

  const comments = new Map<string, string>();
  for (const c of chess.getComments()) comments.set(c.fen, c.comment);

  const history = chess.history({ verbose: true });
  const startFen = history.length > 0 ? history[0].before : (raw["FEN"] ?? DEFAULT_POSITION);

  // Determine the starting ply number from the start FEN so black-to-move starts are handled.
  const startParts = startFen.split(" ");
  const startMoveNo = Number(startParts[5] ?? "1") || 1;
  const startPly = (startMoveNo - 1) * 2 + (startParts[1] === "b" ? 1 : 0);

  const moves: MoveRecord[] = history.map((m, i) => {
    const comment = comments.get(m.after);
    return {
      ply: startPly + i + 1,
      color: m.color,
      san: m.san,
      uci: toUci(m),
      from: m.from,
      to: m.to,
      piece: m.piece,
      captured: m.captured,
      promotion: m.promotion,
      fenBefore: m.before,
      fenAfter: m.after,
      isCapture: m.isCapture() || m.isEnPassant(),
      isCheck: m.san.includes("+") || m.san.includes("#"),
      isCheckmate: m.san.includes("#"),
      isCastle: m.isKingsideCastle() || m.isQueensideCastle(),
      isEnPassant: m.isEnPassant(),
      clock: parseClock(comment),
      comment: cleanComment(comment),
    };
  });

  const baseTree = createTree(startFen, moves);
  const treeWithVars = parseRavVariationsIntoTree(pgn, baseTree);

  return { headers: buildHeaders(raw), startFen, moves, tree: treeWithVars, index };
}

/**
 * Extracts standard PGN `( ... )` Recursive Annotation Variations (if any) into `baseTree`
 * while keeping `baseTree.mainline` intact.
 */
function parseRavVariationsIntoTree(pgn: string, baseTree: GameTree): GameTree {
  // Strip header lines first
  const body = normalizePgnText(pgn)
    .split("\n")
    .filter((l) => !/^\s*\[[A-Za-z0-9_]+\s+".*"\]\s*$/.test(l))
    .join(" ");
  if (!body.includes("(")) return baseTree;

  // Tokenize movetext: `{...}` comments, `;...` line comments, `(`, `)`, and word tokens.
  const tokens: string[] = [];
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "{") {
      const end = body.indexOf("}", i + 1);
      i = end === -1 ? body.length : end + 1;
      continue;
    }
    if (ch === ";") {
      const end = body.indexOf("\n", i + 1);
      i = end === -1 ? body.length : end + 1;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push(ch);
      i++;
      continue;
    }
    let j = i;
    while (j < body.length && !/[\s{}();]/.test(body[j])) j++;
    tokens.push(body.slice(i, j));
    i = j;
  }

  if (!tokens.includes("(")) return baseTree;

  let tree = baseTree;
  // Stack tracks `{ curId, lastParentId }` so `(` branches from `lastParentId` (the parent of the move just played).
  const stack: Array<{ curId: string; lastParentId: string }> = [];
  let curId = tree.rootId;
  let lastParentId = tree.rootId;

  for (const rawTok of tokens) {
    if (rawTok === "(") {
      stack.push({ curId, lastParentId });
      curId = lastParentId;
      continue;
    }
    if (rawTok === ")") {
      const prev = stack.pop();
      if (prev) {
        curId = prev.curId;
        lastParentId = prev.lastParentId;
      }
      continue;
    }
    // Skip move numbers (`1.`, `12...`), NAGs (`$1`), and game termination markers
    if (/^\d+\.+$/.test(rawTok) || /^\$\d+$/.test(rawTok) || /^(1-0|0-1|1\/2-1\/2|\*)$/.test(rawTok)) {
      continue;
    }
    // Strip leading move number attached without space (`1.e4`, `2...Nc6`) and trailing `!?` annotations
    const sanClean = rawTok.replace(/^\d+\.+/, "").replace(/[!?]+$/, "");
    if (!sanClean) continue;

    const parentNode = tree.nodes[curId];
    if (!parentNode) continue;
    try {
      const chess = new Chess(parentNode.fen);
      const parsed = chess.move(sanClean, { strict: false });
      if (!parsed) continue;
      const res = playMove(tree, curId, {
        from: parsed.from,
        to: parsed.to,
        promotion: parsed.promotion,
      });
      if (res) {
        tree = res.tree;
        lastParentId = curId;
        curId = res.nodeId;
      }
    } catch {
      // ignore non-move token
    }
  }

  return tree;
}

/** Parses a PGN text that may contain several games. Invalid games are reported, valid ones returned. */
export function parsePgn(text: string): PgnParseResult {
  const chunks = splitPgn(text);
  const games: ParsedGame[] = [];
  const errors: PgnParseError[] = [];
  if (chunks.length === 0) {
    errors.push({ index: 0, message: "PGN is empty", preview: "" });
    return { games, errors };
  }
  chunks.forEach((chunk, index) => {
    try {
      const game = parseSingleGame(chunk, index);
      if (game.moves.length === 0 && !/\[/.test(chunk)) {
        throw new Error("No moves found");
      }
      games.push(game);
    } catch (e) {
      errors.push({
        index,
        message: e instanceof Error ? e.message : String(e),
        preview: chunk.slice(0, 160),
      });
    }
  });
  return { games, errors };
}

/** Human friendly label for a game in a game list. */
export function gameLabel(g: ParsedGame): string {
  const h = g.headers;
  const w = h.whiteElo ? `${h.white} (${h.whiteElo})` : h.white;
  const b = h.blackElo ? `${h.black} (${h.blackElo})` : h.black;
  return `${w} vs ${b} · ${h.result}${h.date ? ` · ${h.date}` : ""}`;
}

export function squareColor(square: Square): "light" | "dark" {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return (file + rank) % 2 === 0 ? "dark" : "light";
}
