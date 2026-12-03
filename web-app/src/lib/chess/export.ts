import type { GameTree, TreeNode } from "./game-tree";
import type { MoveReview } from "@/lib/review/classification";
import { formatEval } from "@/lib/engine/uci";
import type { ParsedGame } from "./pgn";

export const NAG_MAP: Record<string, string> = {
  brilliant: "$3", // !!
  great: "$1",     // !
  best: "",        // (clean)
  excellent: "",
  good: "",
  book: "",
  forced: "",
  inaccuracy: "$6", // ?!
  mistake: "$2",    // ?
  miss: "$2",
  blunder: "$4",    // ??
};

export interface ExportPgnOptions {
  /** Include non-mainline variations using standard PGN Recursive Annotation Variation `( ... )` syntax. Default: true. */
  includeVariations?: boolean;
}

/**
 * Serialises a line starting at `firstMoveNodeId` (a child of some parent node) into PGN tokens,
 * recursively emitting alternative sibling branches and continuation branches in `( ... )`.
 */
function serializeLineTokens(
  tree: GameTree,
  firstMoveNodeId: string,
  reviews: Record<string, MoveReview>,
  includeVariations: boolean,
  isVariationStart: boolean
): string[] {
  const tokens: string[] = [];
  let curId: string | undefined = firstMoveNodeId;
  let forceMoveNumber = isVariationStart;

  while (curId) {
    const node: TreeNode | undefined = tree.nodes[curId];
    if (!node || !node.move) break;

    const m = node.move;
    const moveNo = Math.ceil(m.ply / 2);
    const rev = reviews[curId];
    const nag = rev ? NAG_MAP[rev.classification] ?? "" : "";

    let tok = "";
    if (m.color === "w") {
      tok += `${moveNo}. `;
    } else if (forceMoveNumber) {
      tok += `${moveNo}... `;
    }

    tok += m.san;
    if (nag) tok += ` ${nag}`;
    if (rev?.evalAfter) {
      tok += ` { [%eval ${formatEval(rev.evalAfter)}] }`;
    }
    tokens.push(tok);
    forceMoveNumber = false;

    // Alternative moves played from `node.parentId` instead of `node`
    if (includeVariations && node.parentId) {
      const parent = tree.nodes[node.parentId];
      // Only emit sibling alternatives from the primary child of `parent` so siblings aren't duplicated.
      if (parent && parent.children[0] === curId && parent.children.length > 1) {
        for (const altId of parent.children.slice(1)) {
          const subTokens = serializeLineTokens(tree, altId, reviews, true, true);
          if (subTokens.length > 0) {
            tokens.push(`(${subTokens.join(" ")})`);
            // If White's move was interrupted by a variation, Black's next move needs `N...`
            if (m.color === "w") forceMoveNumber = true;
          }
        }
      }
    }

    // Advance along the primary continuation of this line.
    if (node.mainline) {
      const mainChild: string | undefined = node.children.find((cid: string) => tree.nodes[cid]?.mainline);
      if (mainChild) {
        curId = mainChild;
      } else {
        // End of mainline: if user played continuation variations after the last mainline move, emit them in (...)
        if (includeVariations && node.children.length > 0) {
          for (const contId of node.children) {
            const subTokens = serializeLineTokens(tree, contId, reviews, true, true);
            if (subTokens.length > 0) {
              tokens.push(`(${subTokens.join(" ")})`);
            }
          }
        }
        curId = undefined;
      }
    } else {
      curId = node.children[0];
    }
  }

  return tokens;
}

/**
 * Exports the analyzed game (including variations when present) as standard annotated PGN text.
 */
export function exportAnnotatedPgn(
  game: ParsedGame | undefined,
  tree: GameTree,
  reviews: Record<string, MoveReview>,
  opts: ExportPgnOptions = {}
): string {
  const includeVariations = opts.includeVariations !== false;
  const root = tree.nodes[tree.rootId];
  const startFen = game?.startFen ?? root?.fen;

  const headers: Record<string, string> = {
    Event: game?.headers.event ?? "Casual Game",
    Site: game?.headers.site ?? "Chess Review Web",
    Date: game?.headers.date ?? new Date().toISOString().slice(0, 10).replace(/-/g, "."),
    White: game?.headers.white ?? "White",
    Black: game?.headers.black ?? "Black",
    Result: game?.headers.result ?? "*",
  };

  if (game?.headers.whiteElo) headers.WhiteElo = game.headers.whiteElo;
  if (game?.headers.blackElo) headers.BlackElo = game.headers.blackElo;
  if (game?.headers.timeControl) headers.TimeControl = game.headers.timeControl;
  if (game?.headers.eco) headers.ECO = game.headers.eco;
  if (game?.headers.opening) headers.Opening = game.headers.opening;
  if (startFen && startFen !== "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1") {
    headers.SetUp = "1";
    headers.FEN = startFen;
  }

  let out = "";
  for (const [k, v] of Object.entries(headers)) {
    out += `[${k} "${v}"]\n`;
  }
  out += "\n";

  const firstId = tree.mainline[1] ?? (includeVariations ? root?.children[0] : undefined);
  const firstIsBlack = firstId ? tree.nodes[firstId]?.move?.color === "b" : false;
  const moveTokens: string[] = firstId
    ? serializeLineTokens(tree, firstId, reviews, includeVariations, firstIsBlack)
    : [];

  moveTokens.push(headers.Result);

  // Wrap lines at ~80 characters
  let line = "";
  for (const tok of moveTokens) {
    if (line.length > 0 && line.length + tok.length + 1 > 80) {
      out += `${line.trim()}\n`;
      line = `${tok} `;
    } else {
      line += `${tok} `;
    }
  }
  if (line.trim()) {
    out += `${line.trim()}\n`;
  }

  return out;
}

/**
 * Triggers a client-side file download of the exported PGN.
 */
export function downloadPgnFile(filename: string, content: string): void {
  if (typeof window === "undefined") return;
  const blob = new Blob([content], { type: "application/x-chess-pgn;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".pgn") ? filename : `${filename}.pgn`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
