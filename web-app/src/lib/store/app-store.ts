"use client";

import { DEFAULT_POSITION } from "chess.js";
import type { Orientation } from "@/components/board/board-utils";
import {
  createTree,
  deleteVariation,
  lastNodeInLine,
  nextNodeId,
  pathTo,
  playMove,
  playUciLine,
  syncTreeIds,
  type GameTree,
  type MoveInput,
} from "@/lib/chess/game-tree";
import { parsePgn, type ParsedGame, type PgnParseError } from "@/lib/chess/pgn";
import { soundForMove } from "@/lib/chess/sound-kind";
import { soundPlayer } from "@/lib/audio/player";
import { getTreeSignature, loadActiveSession, loadTreeState, saveActiveSession } from "@/lib/storage/cache";
import { REVIEW_CONFIG } from "@/lib/review/config";
import { createStore } from "./create-store";

export interface EngineSettings {
  /** "full" = Stockfish 19 NNUE (~100MB), "lite" = small net (~7MB). */
  variant: "full" | "lite";
  threads: number;
  hashMb: number;
  multiPv: number;
  /** Depth for the full-game review. */
  reviewDepth: number;
  /** Optional per-position time cap for the review in ms (0 = no cap). */
  reviewMoveTimeMs: number;
  /** Depth for the live analysis of the current position. */
  liveDepth: number;
}

export interface Settings {
  volume: number;
  muted: boolean;
  pieceSet: string;
  boardTheme: string;
  boardScale: number;
  showCoordinates: boolean;
  animationMs: number;
  autoplayMs: number;
  showArrows: boolean;
  showBadges: boolean;
  figurines: boolean;
  engine: EngineSettings;
}

export interface BoardThemeSpec {
  id: string;
  name: string;
  light: string;
  dark: string;
}

export const BOARD_THEMES: BoardThemeSpec[] = [
  { id: "green", name: "Green (Chess.com)", light: "#EBECD0", dark: "#739552" },
  { id: "wood", name: "Wood (Warm)", light: "#EFE1C3", dark: "#B78953" },
  { id: "blue", name: "Blue (Modern)", light: "#DEE3E6", dark: "#8CA2AD" },
  { id: "dark", name: "Dark / Slate", light: "#515C6B", dark: "#2C3540" },
  { id: "sand", name: "Sand", light: "#E3C8A0", dark: "#A07A4A" },
];

export const PIECE_SETS = [
  { id: "cburnett", label: "Classic (cburnett)" },
  { id: "merida", label: "Merida" },
];

/** Autoplay steps in ms per move. Every step is half as fast as before (was 2500/1200/700/350). */
export const AUTOPLAY_SPEEDS: ReadonlyArray<readonly [number, string]> = [
  [5000, "0.5x"],
  [2400, "1x"],
  [1400, "2x"],
  [700, "4x"],
];

function defaultThreads(): number {
  if (typeof navigator === "undefined") return 2;
  const hc = navigator.hardwareConcurrency || 4;
  return Math.max(1, Math.min(8, hc - 1));
}

export const DEFAULT_SETTINGS: Settings = {
  volume: 0.7,
  muted: false,
  pieceSet: "cburnett",
  boardTheme: "green",
  boardScale: 1,
  showCoordinates: true,
  animationMs: 320,
  autoplayMs: 2400,
  showArrows: true,
  showBadges: true,
  figurines: true,
  engine: {
    variant: "lite",
    threads: 2,
    hashMb: 32,
    multiPv: 3,
    reviewDepth: REVIEW_CONFIG.engine.defaultReviewDepth,
    reviewMoveTimeMs: REVIEW_CONFIG.engine.defaultReviewMoveTimeMs,
    liveDepth: 20,
  },
};

export interface AppState {
  games: ParsedGame[];
  gameIndex: number;
  /** Per-game trees (preserves variations when switching between games in a multi-game PGN). */
  treesByIndex: Record<number, GameTree>;
  /** Tree used when no PGN is loaded (`gameIndex === -1`). */
  freeTree: GameTree;
  /** Bumped every time a new game is loaded (used to reset review state). */
  gameVersion: number;
  tree: GameTree;
  currentId: string;
  orientation: Orientation;
  settings: Settings;
  settingsLoaded: boolean;
  autoplay: boolean;
  importOpen: boolean;
  settingsOpen: boolean;
  importErrors: PgnParseError[];
}

const initialTree = createTree(DEFAULT_POSITION, []);

export const appStore = createStore<AppState>({
  games: [],
  gameIndex: -1,
  treesByIndex: {},
  freeTree: initialTree,
  gameVersion: 0,
  tree: initialTree,
  currentId: initialTree.rootId,
  orientation: "white",
  settings: DEFAULT_SETTINGS,
  settingsLoaded: false,
  autoplay: false,
  importOpen: false,
  settingsOpen: false,
  importErrors: [],
});

let persistSessionTimer: ReturnType<typeof setTimeout> | null = null;

function persistCurrentSession(debounced = false) {
  const write = () => {
    persistSessionTimer = null;
    const s = appStore.get();
    saveActiveSession({
      games: s.games,
      gameIndex: s.gameIndex,
      treesByIndex: s.treesByIndex,
      freeTree: s.freeTree,
      currentId: s.currentId,
      orientation: s.orientation,
      updatedAt: Date.now(),
    });
  };
  if (!debounced) {
    if (persistSessionTimer) clearTimeout(persistSessionTimer);
    write();
    return;
  }
  if (persistSessionTimer) clearTimeout(persistSessionTimer);
  persistSessionTimer = setTimeout(write, 120);
}

/** Restores persisted games, variations, and board position after a page reload. */
export function hydrateSession() {
  if (typeof window === "undefined") return;
  const saved = loadActiveSession();
  if (!saved) return;
  const cur = appStore.get();
  // Do not overwrite if user/test already loaded a game before hydration ran.
  if (cur.gameIndex >= 0 || Object.keys(cur.tree.nodes).length > 1) return;

  syncTreeIds(saved.freeTree);
  for (const t of Object.values(saved.treesByIndex ?? {})) {
    if (t) syncTreeIds(t);
  }
  const activeTree = saved.gameIndex >= 0 ? (saved.treesByIndex?.[saved.gameIndex] ?? saved.freeTree) : saved.freeTree;
  if (!activeTree?.nodes) return;
  syncTreeIds(activeTree);
  const validCurrentId = activeTree.nodes[saved.currentId] ? saved.currentId : activeTree.rootId;

  appStore.set((s) => ({
    games: saved.games ?? [],
    gameIndex: saved.gameIndex ?? -1,
    treesByIndex: saved.treesByIndex ?? {},
    freeTree: saved.freeTree,
    tree: activeTree,
    currentId: validCurrentId,
    orientation: saved.orientation ?? s.orientation,
    gameVersion: s.gameVersion + 1,
  }));
}

const SETTINGS_KEY = "chess-review:settings:v2";
const LEGACY_SETTINGS_KEY = "chess-review:settings:v1";

/** v1 → v2: animation/autoplay timings were doubled and review defaults retuned for speed. */
function migrateLegacySettings(raw: string): Partial<Settings> {
  const parsed = JSON.parse(raw) as Partial<Settings>;
  const { animationMs: _a, autoplayMs: _b, engine, ...rest } = parsed;
  void _a;
  void _b;
  const keptEngine: Partial<EngineSettings> = { ...(engine ?? {}) };
  delete keptEngine.reviewDepth;
  delete keptEngine.reviewMoveTimeMs;
  delete keptEngine.variant;
  return { ...rest, engine: keptEngine as EngineSettings };
}

export function loadSettings() {
  if (typeof window === "undefined") return;
  let settings = { ...DEFAULT_SETTINGS, engine: { ...DEFAULT_SETTINGS.engine, threads: defaultThreads() } };
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    const legacy = raw ? null : window.localStorage.getItem(LEGACY_SETTINGS_KEY);
    const parsed: Partial<Settings> | null = raw ? (JSON.parse(raw) as Partial<Settings>) : legacy ? migrateLegacySettings(legacy) : null;
    if (parsed) {
      settings = { ...settings, ...parsed, engine: { ...settings.engine, ...(parsed.engine ?? {}) } };
    }
  } catch {
    // ignore corrupt settings
  }
  soundPlayer.setVolume(settings.volume);
  soundPlayer.setMuted(settings.muted);
  appStore.set({ settings, settingsLoaded: true });
}

export function updateSettings(patch: Partial<Settings> | ((s: Settings) => Partial<Settings>)) {
  const cur = appStore.get().settings;
  const p = typeof patch === "function" ? patch(cur) : patch;
  const settings = { ...cur, ...p };
  soundPlayer.setVolume(settings.volume);
  soundPlayer.setMuted(settings.muted);
  appStore.set({ settings });
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // storage may be unavailable
  }
}

export function updateEngineSettings(patch: Partial<EngineSettings>) {
  updateSettings((s) => ({ engine: { ...s.engine, ...patch } }));
}

// ---------------- game loading ----------------

export function importPgnText(text: string): { ok: boolean; count: number; errors: PgnParseError[] } {
  const { games, errors } = parsePgn(text);
  if (games.length === 0) {
    appStore.set({ importErrors: errors });
    return { ok: false, count: 0, errors };
  }
  const treesByIndex: Record<number, GameTree> = {};
  games.forEach((g, idx) => {
    treesByIndex[idx] = g.tree ?? createTree(g.startFen, g.moves);
    syncTreeIds(treesByIndex[idx]);
  });
  appStore.set({ games, treesByIndex, importErrors: errors });
  selectGame(0);
  return { ok: true, count: games.length, errors };
}

export function selectGame(index: number) {
  const { games, treesByIndex, gameVersion } = appStore.get();
  const game = games[index];
  if (!game) return;
  const tree = treesByIndex[index] ?? game.tree ?? createTree(game.startFen, game.moves);
  syncTreeIds(tree);
  const nextTrees = { ...treesByIndex, [index]: tree };
  appStore.set({
    gameIndex: index,
    treesByIndex: nextTrees,
    tree,
    currentId: tree.rootId,
    gameVersion: gameVersion + 1,
    autoplay: false,
    importOpen: false,
  });
  persistCurrentSession();
  soundPlayer.play("game-start");

  // If IndexedDB has previously saved variations for this game's signature and the current tree has none yet, restore them.
  const hasLocalVar = Object.values(tree.nodes).some((n) => !n.mainline);
  if (!hasLocalVar) {
    const sig = getTreeSignature(tree);
    const expectedVersion = gameVersion + 1;
    void loadTreeState(sig).then((cached) => {
      if (!cached?.tree) return;
      const cur = appStore.get();
      if (cur.gameVersion !== expectedVersion || cur.gameIndex !== index) return;
      // Do not clobber if the user already started adding variations since game load.
      if (Object.values(cur.tree.nodes).some((n) => !n.mainline)) return;
      const cachedHasVar = Object.values(cached.tree.nodes).some((n) => !n.mainline);
      if (!cachedHasVar) return;
      syncTreeIds(cached.tree);
      const validCur = cached.tree.nodes[cur.currentId] ? cur.currentId : cached.tree.rootId;
      appStore.set((s) => ({
        tree: cached.tree,
        treesByIndex: { ...s.treesByIndex, [index]: cached.tree },
        currentId: validCur,
      }));
      persistCurrentSession();
    });
  }
}

export function newBoard(fen: string = DEFAULT_POSITION) {
  const tree = createTree(fen, []);
  appStore.set((s) => ({
    tree,
    freeTree: tree,
    currentId: tree.rootId,
    gameIndex: -1,
    games: s.games,
    gameVersion: s.gameVersion + 1,
    autoplay: false,
  }));
  persistCurrentSession();
}

// ---------------- navigation ----------------

function playNavSound(fromId: string, toId: string) {
  const { tree, orientation } = appStore.get();
  const to = tree.nodes[toId];
  if (!to) return;
  const persp = orientation === "white" ? "w" : "b";
  if (to.parentId === fromId && to.move) {
    soundPlayer.play(soundForMove(to.move, persp));
  } else if (tree.nodes[fromId]?.parentId === toId) {
    const undone = tree.nodes[fromId].move;
    if (undone) soundPlayer.play(undone.isCapture ? "capture" : "move-opponent");
  } else if (to.move) {
    soundPlayer.play(soundForMove(to.move, persp));
  }
}

export function goTo(nodeId: string, opts: { sound?: boolean } = {}) {
  const { currentId, tree } = appStore.get();
  if (!tree.nodes[nodeId] || nodeId === currentId) return;
  appStore.set({ currentId: nodeId });
  persistCurrentSession(true);
  if (opts.sound !== false) playNavSound(currentId, nodeId);
}

export function goNext() {
  const { tree, currentId } = appStore.get();
  const next = nextNodeId(tree, currentId);
  if (next) goTo(next);
  else appStore.set({ autoplay: false });
}

export function goPrev() {
  const { tree, currentId } = appStore.get();
  const parent = tree.nodes[currentId]?.parentId;
  if (parent) goTo(parent);
}

export function goFirst() {
  const { tree } = appStore.get();
  goTo(tree.rootId, { sound: false });
}

export function goLast() {
  const { tree, currentId } = appStore.get();
  // From a variation, "last" goes to the end of the current line.
  const end = lastNodeInLine(tree, currentId);
  goTo(end);
}

export function flipBoard() {
  appStore.set((s) => ({ orientation: s.orientation === "white" ? "black" : "white" }));
  persistCurrentSession();
}

export function setAutoplay(on: boolean) {
  appStore.set({ autoplay: on });
}

function commitTreeUpdate(nextTree: GameTree, nextCurrentId: string) {
  appStore.set((s) => ({
    tree: nextTree,
    treesByIndex: s.gameIndex >= 0 ? { ...s.treesByIndex, [s.gameIndex]: nextTree } : s.treesByIndex,
    freeTree: s.gameIndex < 0 ? nextTree : s.freeTree,
    currentId: nextCurrentId,
    autoplay: false,
  }));
  persistCurrentSession();
}

/** Plays a user move on the board (creates a variation when it deviates). */
export function userMove(input: MoveInput) {
  const { tree, currentId, orientation } = appStore.get();
  const res = playMove(tree, currentId, input);
  if (!res) {
    soundPlayer.play("illegal");
    return;
  }
  commitTreeUpdate(res.tree, res.nodeId);
  soundPlayer.play(soundForMove(res.move, orientation === "white" ? "w" : "b"));
}

/** Plays an engine line (UCI moves) from the current node, moving to the first `count` moves. */
export function playEngineLine(ucis: string[], count = 1) {
  const { tree, currentId, orientation } = appStore.get();
  const { tree: t, nodeId } = playUciLine(tree, currentId, ucis.slice(0, count));
  if (nodeId === currentId) return;
  commitTreeUpdate(t, nodeId);
  const m = t.nodes[nodeId].move;
  if (m) soundPlayer.play(soundForMove(m, orientation === "white" ? "w" : "b"));
}

/** Deletes a non-mainline variation node and its subtree, returning to its parent if needed. */
export function removeVariation(nodeId: string) {
  const { tree, currentId } = appStore.get();
  const target = tree.nodes[nodeId];
  if (!target || target.mainline) return;
  const fallbackId = target.parentId ?? tree.rootId;
  const nextTree = deleteVariation(tree, nodeId);
  const nextCurrentId = nextTree.nodes[currentId] ? currentId : fallbackId;
  commitTreeUpdate(nextTree, nextCurrentId);
}

export function currentPath(): string[] {
  const { tree, currentId } = appStore.get();
  return pathTo(tree, currentId);
}

export function openImport(open: boolean) {
  appStore.set({ importOpen: open, importErrors: open ? [] : appStore.get().importErrors });
}

export function openSettings(open: boolean) {
  appStore.set({ settingsOpen: open });
}
