import type { AnalysisResult, EngineVariant } from "@/lib/engine/stockfish";
import { fenKey } from "@/lib/engine/uci";
import type { GameTree } from "@/lib/chess/game-tree";
import type { ParsedGame } from "@/lib/chess/pgn";
import type { GameReviewReport } from "@/lib/review/accuracy";
import type { MoveReview } from "@/lib/review/classification";
import { REVIEW_MODEL_VERSION } from "@/lib/review/config";
import type { Orientation } from "@/components/board/board-utils";

const DB_NAME = "chess_review_cache_v1";
const DB_VERSION = 2;
const STORE_REVIEWS = "reviews";
const STORE_POSITIONS = "positions";
const STORE_TREES = "trees";

const SESSION_STORAGE_KEY = "chess-review:session:v1";

interface CachedGameReview {
  key: string; // game signature
  updatedAt: number;
  report: GameReviewReport;
  results: Record<string, AnalysisResult>;
}

interface CachedPosition {
  key: string;
  updatedAt: number;
  result: AnalysisResult;
}

export interface CachedTreeState {
  key: string;
  updatedAt: number;
  tree: GameTree;
  classifiedMoves: Record<string, MoveReview>;
  results: Record<string, AnalysisResult>;
}

export interface PersistedSession {
  games: ParsedGame[];
  gameIndex: number;
  treesByIndex: Record<number, GameTree>;
  freeTree: GameTree;
  currentId: string;
  orientation: Orientation;
  updatedAt: number;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.indexedDB) {
      return reject(new Error("IndexedDB unavailable"));
    }
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_REVIEWS)) {
        db.createObjectStore(STORE_REVIEWS, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(STORE_POSITIONS)) {
        db.createObjectStore(STORE_POSITIONS, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(STORE_TREES)) {
        db.createObjectStore(STORE_TREES, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Computes a unique signature for a game based on its mainline moves/FENs.
 */
export function getGameSignature(moves: string[], startFen?: string): string {
  const payload = `${startFen ?? "start"}:${moves.join(",")}`;
  let hash = 0;
  for (let i = 0; i < payload.length; i++) {
    hash = (hash << 5) - hash + payload.charCodeAt(i);
    hash |= 0;
  }
  return `game_${Math.abs(hash)}_${moves.length}_rv${REVIEW_MODEL_VERSION}`;
}

/** Builds a signature for a GameTree's mainline (used to associate variation trees with a game). */
export function getTreeSignature(tree: GameTree): string {
  const fens: string[] = [];
  const seen = new Set<string>();
  for (const id of tree.mainline) {
    const node = tree.nodes[id];
    if (!node) continue;
    const k = fenKey(node.fen);
    if (!seen.has(k)) {
      seen.add(k);
      fens.push(node.fen);
    }
  }
  return getGameSignature(fens, tree.nodes[tree.rootId]?.fen);
}

/** Deterministic cache key for a single position + engine variant (+ optional searchmoves root filter). */
export function positionStorageKey(fen: string, variant: EngineVariant, searchMove?: string): string {
  return `${variant}|${fenKey(fen)}${searchMove ? `|sm:${searchMove}` : ""}`;
}

/**
 * Saves completed game review and results to IndexedDB.
 */
export async function saveGameReview(
  sig: string,
  report: GameReviewReport,
  results: Record<string, AnalysisResult>
): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_REVIEWS, "readwrite");
    const store = tx.objectStore(STORE_REVIEWS);
    const item: CachedGameReview = {
      key: sig,
      updatedAt: Date.now(),
      report,
      results,
    };
    store.put(item);
  } catch {
    // ignore storage quota / error
  }
}

/**
 * Loads a cached game review from IndexedDB if present.
 */
export async function loadGameReview(
  sig: string
): Promise<{ report: GameReviewReport; results: Record<string, AnalysisResult> } | null> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_REVIEWS, "readonly");
      const store = tx.objectStore(STORE_REVIEWS);
      const req = store.get(sig);
      req.onsuccess = () => {
        const val = req.result as CachedGameReview | undefined;
        if (val?.report && val?.results) {
          resolve({ report: val.report, results: val.results });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** Saves a single position evaluation to IndexedDB so mainline and variations share results across reloads. */
export async function savePositionAnalysis(key: string, result: AnalysisResult): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_POSITIONS, "readwrite");
    const store = tx.objectStore(STORE_POSITIONS);
    const item: CachedPosition = { key, updatedAt: Date.now(), result };
    store.put(item);
  } catch {
    // ignore
  }
}

/** Saves a batch of position evaluations in one transaction. */
export async function savePositionBatch(variant: EngineVariant, results: Record<string, AnalysisResult>): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_POSITIONS, "readwrite");
    const store = tx.objectStore(STORE_POSITIONS);
    const now = Date.now();
    for (const [fk, result] of Object.entries(results)) {
      store.put({ key: `${variant}|${fk}`, updatedAt: now, result } satisfies CachedPosition);
    }
  } catch {
    // ignore
  }
}

/** Loads a cached position evaluation from IndexedDB if present. */
export async function loadPositionAnalysis(key: string): Promise<AnalysisResult | null> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_POSITIONS, "readonly");
      const store = tx.objectStore(STORE_POSITIONS);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result as CachedPosition | undefined;
        resolve(val?.result ?? null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** Saves a game's variation tree and classified moves keyed by its mainline signature. */
export async function saveTreeState(
  sig: string,
  tree: GameTree,
  classifiedMoves: Record<string, MoveReview>,
  results: Record<string, AnalysisResult>
): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_TREES, "readwrite");
    const store = tx.objectStore(STORE_TREES);
    const item: CachedTreeState = {
      key: sig,
      updatedAt: Date.now(),
      tree,
      classifiedMoves,
      results,
    };
    store.put(item);
  } catch {
    // ignore
  }
}

/** Loads a saved variation tree and its classifications/results by game signature. */
export async function loadTreeState(sig: string): Promise<CachedTreeState | null> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_TREES, "readonly");
      const store = tx.objectStore(STORE_TREES);
      const req = store.get(sig);
      req.onsuccess = () => {
        const val = req.result as CachedTreeState | undefined;
        resolve(val?.tree ? val : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** Persists the active workspace session synchronously for instant reload restoration. */
export function saveActiveSession(session: PersistedSession): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // storage quota or disabled
  }
}

/** Loads the persisted workspace session on startup, if any. */
export function loadActiveSession(): PersistedSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedSession;
    if (!parsed || typeof parsed !== "object" || !parsed.freeTree) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearActiveSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore
  }
}
