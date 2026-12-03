import { Chess, type Square } from "chess.js";
import { DEFAULT_POSITION } from "chess.js";
import { toUci, type MoveRecord, type ParsedGame, type PieceSymbol } from "./pgn";

export interface TreeNode {
  id: string;
  parentId: string | null;
  /** FEN of the position at this node (after `move`). */
  fen: string;
  /** The move leading to this node (undefined for the root). */
  move?: MoveRecord;
  children: string[];
  /** True if the node belongs to the game's main line. */
  mainline: boolean;
}

export interface GameTree {
  rootId: string;
  nodes: Record<string, TreeNode>;
  /** Node ids of the main line, starting at the root. */
  mainline: string[];
}

let idCounter = 0;
const newId = (existing?: Record<string, TreeNode>) => {
  let id = `n${(++idCounter).toString(36)}`;
  while (existing && id in existing) {
    id = `n${(++idCounter).toString(36)}`;
  }
  return id;
};

/** Ensures future generated node ids never collide with ids in a restored tree. */
export function syncTreeIds(tree: GameTree): void {
  for (const id of Object.keys(tree.nodes)) {
    if (id.startsWith("n")) {
      const n = parseInt(id.slice(1), 36);
      if (!Number.isNaN(n) && n > idCounter) idCounter = n;
    }
  }
}

export function createTree(startFen: string = DEFAULT_POSITION, moves: MoveRecord[] = []): GameTree {
  const rootId = newId();
  const nodes: Record<string, TreeNode> = {
    [rootId]: { id: rootId, parentId: null, fen: startFen, children: [], mainline: true },
  };
  const mainline = [rootId];
  let parent = rootId;
  for (const move of moves) {
    const id = newId();
    nodes[id] = { id, parentId: parent, fen: move.fenAfter, move, children: [], mainline: true };
    nodes[parent].children.push(id);
    mainline.push(id);
    parent = id;
  }
  return { rootId, nodes, mainline };
}

export function treeFromGame(game: ParsedGame): GameTree {
  return createTree(game.startFen, game.moves);
}

/** Path of node ids from the root to `nodeId` (inclusive). */
export function pathTo(tree: GameTree, nodeId: string): string[] {
  const path: string[] = [];
  let cur: TreeNode | undefined = tree.nodes[nodeId];
  while (cur) {
    path.push(cur.id);
    cur = cur.parentId ? tree.nodes[cur.parentId] : undefined;
  }
  return path.reverse();
}

export interface MoveInput {
  from: Square;
  to: Square;
  promotion?: PieceSymbol;
}

/**
 * Plays a move from `parentId`. If an identical child already exists it is reused,
 * otherwise a new (variation) node is created. Returns the new tree and the node id,
 * or null when the move is illegal.
 */
export function playMove(
  tree: GameTree,
  parentId: string,
  input: MoveInput,
): { tree: GameTree; nodeId: string; move: MoveRecord } | null {
  const parent = tree.nodes[parentId];
  if (!parent) return null;
  const chess = new Chess(parent.fen);
  let m;
  try {
    m = chess.move({ from: input.from, to: input.to, promotion: input.promotion ?? "q" });
  } catch {
    return null;
  }
  const uci = toUci(m);
  const existing = parent.children.find((cid) => tree.nodes[cid].move?.uci === uci);
  if (existing) return { tree, nodeId: existing, move: tree.nodes[existing].move! };

  const fenParts = parent.fen.split(" ");
  const ply = (Number(fenParts[5]) - 1) * 2 + (fenParts[1] === "b" ? 1 : 0) + 1;
  const move: MoveRecord = {
    ply,
    color: m.color,
    san: m.san,
    uci,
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
  };
  const id = newId(tree.nodes);
  const node: TreeNode = { id, parentId, fen: m.after, move, children: [], mainline: false };
  const nodes = {
    ...tree.nodes,
    [parentId]: { ...parent, children: [...parent.children, id] },
    [id]: node,
  };
  return { tree: { ...tree, nodes }, nodeId: id, move };
}

/** Plays a sequence of UCI moves (e.g. an engine PV) starting at `parentId`. */
export function playUciLine(tree: GameTree, parentId: string, ucis: string[]): { tree: GameTree; nodeId: string } {
  let cur = parentId;
  let t = tree;
  for (const u of ucis) {
    const res = playMove(t, cur, {
      from: u.slice(0, 2) as Square,
      to: u.slice(2, 4) as Square,
      promotion: (u[4] as PieceSymbol | undefined) ?? undefined,
    });
    if (!res) break;
    t = res.tree;
    cur = res.nodeId;
  }
  return { tree: t, nodeId: cur };
}

/** The node reached by going "forward" (first child = main continuation). */
export function nextNodeId(tree: GameTree, nodeId: string): string | null {
  const n = tree.nodes[nodeId];
  return n && n.children.length > 0 ? n.children[0] : null;
}

export function lastNodeInLine(tree: GameTree, nodeId: string): string {
  let cur = nodeId;
  let next = nextNodeId(tree, cur);
  while (next) {
    cur = next;
    next = nextNodeId(tree, cur);
  }
  return cur;
}

/** Removes a variation node and all its descendants. Mainline nodes cannot be deleted. */
export function deleteVariation(tree: GameTree, nodeId: string): GameTree {
  const node = tree.nodes[nodeId];
  if (!node || node.mainline || !node.parentId) return tree;
  const nodes = { ...tree.nodes };
  const stack = [nodeId];
  while (stack.length) {
    const id = stack.pop()!;
    stack.push(...nodes[id].children);
    delete nodes[id];
  }
  const parent = nodes[node.parentId];
  nodes[node.parentId] = { ...parent, children: parent.children.filter((c) => c !== nodeId) };
  return { ...tree, nodes };
}

/** Full line passing through `nodeId`: root -> `nodeId`, then `children[0]` to the end of that branch. */
export function lineThrough(tree: GameTree, nodeId: string): string[] {
  const prefix = pathTo(tree, nodeId);
  if (prefix.length === 0) return [tree.rootId];
  let cur = tree.nodes[nodeId];
  while (cur && cur.children.length > 0) {
    const nextId = cur.children[0];
    const nextNode = tree.nodes[nextId];
    if (!nextNode) break;
    prefix.push(nextId);
    cur = nextNode;
  }
  return prefix;
}

/** SAN moves from the root up to `nodeId` (inclusive). */
export function sansTo(tree: GameTree, nodeId: string): string[] {
  const ids = pathTo(tree, nodeId);
  const out: string[] = [];
  for (const id of ids) {
    const san = tree.nodes[id]?.move?.san;
    if (san) out.push(san);
  }
  return out;
}

/** Returns all non-mainline node ids in BFS order starting from the root. */
export function variationNodeIds(tree: GameTree): string[] {
  const out: string[] = [];
  const queue = [tree.rootId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const node = tree.nodes[id];
    if (!node) continue;
    if (!node.mainline && node.move) out.push(id);
    queue.push(...node.children);
  }
  return out;
}
