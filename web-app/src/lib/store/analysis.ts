"use client";

import { Chess } from "chess.js";
import {
  CancelledError,
  EnginePool,
  reviewPoolSize,
  StockfishEngine,
  type AnalysisResult,
  type EngineVariant,
} from "@/lib/engine/stockfish";
import { fenKey, fenTurn, type Eval } from "@/lib/engine/uci";
import { lineThrough, sansTo, variationNodeIds, type GameTree } from "@/lib/chess/game-tree";
import { appStore, type EngineSettings } from "./app-store";
import { createStore } from "./create-store";

import type { MoveReview } from "@/lib/review/classification";
import { classifyTreeNode, computeGameReviews, rebindGameReportToTree } from "@/lib/review/classification";
import { isBookMove } from "@/lib/review/book";
import { extractMoveFeatures } from "@/lib/review/features";
import type { GameReviewReport } from "@/lib/review/accuracy";
import { forcedResult, planReview, SHALLOW_DEPTH, type PlannedPosition } from "@/lib/review/plan";
import {
  getGameSignature,
  getTreeSignature,
  loadGameReview,
  loadPositionAnalysis,
  loadTreeState,
  positionStorageKey,
  saveGameReview,
  savePositionAnalysis,
  savePositionBatch,
  saveTreeState,
} from "@/lib/storage/cache";

export type ReviewStatus = "idle" | "loading" | "running" | "paused" | "done" | "error";

export interface AnalysisState {
  review: {
    status: ReviewStatus;
    error?: string;
    /** Results keyed by fenKey. */
    results: Record<string, AnalysisResult>;
    report: GameReviewReport | null;
    classifiedMoves: Record<string, MoveReview>;
    done: number;
    total: number;
    depth: number;
    startedAt?: number;
    finishedAt?: number;
    /** Incremented whenever results change (cheap change detection). */
    version: number;
  };
  variation: {
    status: "idle" | "running" | "error";
    analyzingIds: string[];
    error?: string;
  };
  live: {
    key: string | null;
    result: AnalysisResult | null;
    running: boolean;
    error?: string;
  };
  engineInfo: { name: string; threads: number; multiThreaded: boolean; workers?: number } | null;
  liveEnabled: boolean;
  cacheStats: { hits: number; searches: number };
}

export const analysisStore = createStore<AnalysisState>({
  review: {
    status: "idle",
    results: {},
    report: null,
    classifiedMoves: {},
    done: 0,
    total: 0,
    depth: 0,
    version: 0,
  },
  variation: {
    status: "idle",
    analyzingIds: [],
  },
  live: { key: null, result: null, running: false },
  engineInfo: null,
  liveEnabled: true,
  cacheStats: { hits: 0, searches: 0 },
});

// ---------------- engines ----------------

let reviewEngine: EnginePool | null = null;
let liveEngine: StockfishEngine | null = null;
let reviewEngineKey = "";
let liveEngineKey = "";

const keyOf = (e: EngineSettings) => `${e.variant}|${e.threads}|${e.hashMb}`;

/** Hash per review worker; positions are independent, a small table is enough. */
const REVIEW_POOL_HASH_MB = 16;

function getReviewEngine(): EnginePool {
  const e = appStore.get().settings.engine;
  if (!reviewEngine || reviewEngineKey !== keyOf(e)) {
    reviewEngine?.terminate();
    const size = reviewPoolSize(e.variant);
    // A single (Full) engine gets all threads; pooled Lite workers run single-threaded each.
    // The pool is elastic: it grows to `size` only while a review has queued work and
    // releases idle WASM workers afterwards (see EnginePool).
    reviewEngine =
      size > 1
        ? new EnginePool(e.variant, size, 1, REVIEW_POOL_HASH_MB, POOL_IDLE_POLICY)
        : new EnginePool(e.variant, 1, e.threads, e.hashMb, POOL_IDLE_POLICY);
    reviewEngineKey = keyOf(e);
    analysisStore.set({
      engineInfo: {
        name: e.variant === "full" ? "Stockfish 19" : "Stockfish 19 Lite",
        threads: size > 1 ? size : reviewEngine.multiThreaded ? e.threads : 1,
        multiThreaded: reviewEngine.multiThreaded,
        workers: size,
      },
    });
  }
  return reviewEngine;
}

/** Idle policy for the review pool: keep one warm worker briefly, then release everything. */
const POOL_IDLE_POLICY = { warmSize: 1, shrinkAfterMs: 5_000, releaseAfterMs: 60_000 };
/** The live engine is terminated after this much inactivity and recreated lazily on demand. */
const LIVE_ENGINE_IDLE_MS = 90_000;
let liveIdleTimer: ReturnType<typeof setTimeout> | null = null;

function getLiveEngine(): StockfishEngine {
  const e = appStore.get().settings.engine;
  if (liveIdleTimer) {
    clearTimeout(liveIdleTimer);
    liveIdleTimer = null;
  }
  if (!liveEngine || liveEngineKey !== keyOf(e)) {
    liveEngine?.terminate();
    liveEngine = new StockfishEngine(e.variant, e.threads, e.hashMb);
    liveEngineKey = keyOf(e);
  }
  return liveEngine;
}

function scheduleLiveEngineRelease() {
  if (liveIdleTimer) clearTimeout(liveIdleTimer);
  liveIdleTimer = setTimeout(() => {
    liveIdleTimer = null;
    if (analysisStore.get().live.running) return;
    liveEngine?.terminate();
    liveEngine = null;
  }, LIVE_ENGINE_IDLE_MS);
}

// ---------------- transposition & IndexedDB cache (session + persistent) ----------------

/**
 * Best result seen per `(variant | fenKey [| sm:uci])` this session  Ean LRU bounded to
 * `POSITION_CACHE_LIMIT` entries (older entries remain available from IndexedDB).
 */
const positionCache = new Map<string, AnalysisResult>();
const POSITION_CACHE_LIMIT = 3000;
/** Deduplicates concurrent identical position searches across mainline and variations. */
const inFlightPositions = new Map<string, { depth: number; multiPv: number; promise: Promise<AnalysisResult> }>();

const effDepth = (r: AnalysisResult) => (r.depth === 99 ? 99 : Math.max(r.depth, r.target ?? 0));

function isResultSufficient(r: AnalysisResult | null | undefined, depth: number, multiPv: number, isSearchMove = false): r is AnalysisResult {
  if (!r || r.lines.length === 0) return false;
  if (r.depth === 99) return true;
  if (effDepth(r) < depth) return false;
  if (isSearchMove) return true;
  // A position with only 1 legal move legitimately returns 1 line even when multiPv >= 2.
  return r.lines.length >= Math.min(multiPv, 2) || r.lines.length === 1;
}

function cacheGet(storageKey: string, depth: number, multiPv: number, isSearchMove = false): AnalysisResult | null {
  const r = positionCache.get(storageKey);
  if (!isResultSufficient(r, depth, multiPv, isSearchMove)) return null;
  // refresh LRU recency
  positionCache.delete(storageKey);
  positionCache.set(storageKey, r);
  return r;
}

function cachePut(storageKey: string, r: AnalysisResult) {
  const prev = positionCache.get(storageKey);
  if (!prev || effDepth(r) > effDepth(prev) || (effDepth(r) === effDepth(prev) && r.lines.length > prev.lines.length)) {
    positionCache.delete(storageKey);
    positionCache.set(storageKey, r);
    while (positionCache.size > POSITION_CACHE_LIMIT) {
      const oldest = positionCache.keys().next().value;
      if (oldest === undefined) break;
      positionCache.delete(oldest);
    }
  }
}

function bumpHits() {
  analysisStore.set((s) => ({ cacheStats: { ...s.cacheStats, hits: s.cacheStats.hits + 1 } }));
}

function bumpSearches() {
  analysisStore.set((s) => ({ cacheStats: { ...s.cacheStats, searches: s.cacheStats.searches + 1 } }));
}

/** Result for positions without legal moves (mate / stalemate), no engine needed. */
export function terminalResult(fen: string): AnalysisResult | null {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  if (chess.isCheckmate()) {
    const turn = fenTurn(fen);
    return {
      fen,
      depth: 99,
      bestMove: null,
      lines: [{ multipv: 1, depth: 99, pv: [], eval: { kind: "mate", moves: 0, winner: turn === "w" ? "b" : "w" } }],
    };
  }
  if (chess.isStalemate() || chess.isInsufficientMaterial()) {
    return { fen, depth: 99, bestMove: null, lines: [{ multipv: 1, depth: 99, pv: [], eval: { kind: "cp", cp: 0 } }] };
  }
  return null;
}

interface ResolvePositionOpts {
  variant: EngineVariant;
  depth: number;
  movetimeMs?: number;
  multiPv: number;
  searchMove?: string;
  priority?: "high" | "normal";
  signal?: { cancelled: boolean };
}

/**
 * Evaluates a position using:
 * 1) terminal check (mate/stalemate)
 * 2) in-memory transposition cache
 * 3) in-flight deduplication
 * 4) IndexedDB persistent position cache
 * 5) Stockfish EnginePool worker
 */
async function resolvePosition(fen: string, opts: ResolvePositionOpts): Promise<AnalysisResult> {
  if (!opts.searchMove) {
    const term = terminalResult(fen);
    if (term) return term;
  }
  const isSm = !!opts.searchMove;
  const sKey = positionStorageKey(fen, opts.variant, opts.searchMove);

  const memHit = cacheGet(sKey, opts.depth, opts.multiPv, isSm);
  if (memHit) {
    bumpHits();
    return memHit;
  }

  const inflight = inFlightPositions.get(sKey);
  if (inflight && inflight.depth >= opts.depth && inflight.multiPv >= opts.multiPv) {
    bumpHits();
    return inflight.promise;
  }

  const idbHit = await loadPositionAnalysis(sKey);
  if (isResultSufficient(idbHit, opts.depth, opts.multiPv, isSm)) {
    cachePut(sKey, idbHit);
    bumpHits();
    return idbHit;
  }

  if (opts.signal?.cancelled) throw new CancelledError();

  const engine = getReviewEngine();
  await engine.init();

  const runPromise = (async () => {
    bumpSearches();
    const raw = await engine.analyze(fen, {
      depth: opts.depth,
      movetimeMs: opts.movetimeMs,
      multiPv: opts.multiPv,
      searchMoves: opts.searchMove ? [opts.searchMove] : undefined,
      priority: opts.priority,
      signal: opts.signal,
    });
    const stamped: AnalysisResult = { ...raw, target: opts.depth };
    cachePut(sKey, stamped);
    void savePositionAnalysis(sKey, stamped);
    return stamped;
  })();

  inFlightPositions.set(sKey, { depth: opts.depth, multiPv: opts.multiPv, promise: runPromise });
  try {
    return await runPromise;
  } finally {
    if (inFlightPositions.get(sKey)?.promise === runPromise) {
      inFlightPositions.delete(sKey);
    }
  }
}

// ---------------- review (full game mainline) ----------------

let reviewRun = 0;

function setReview(patch: Partial<AnalysisState["review"]>) {
  analysisStore.set((s) => ({ review: { ...s.review, ...patch } }));
}

export function reviewMultiPv(): number {
  // 2 lines are required for "Great" detection; 3 feed the candidate arrows.
  return Math.max(2, Math.min(3, appStore.get().settings.engine.multiPv));
}

/** Rebinds active review report & mainline classifications if `tree` was replaced with new node IDs. */
function rebindActiveReviewToTree(tree: GameTree) {
  const { report, results } = analysisStore.get().review;
  if (!report || tree.mainline.length <= 1) return;
  const rebound = rebindGameReportToTree(report, tree);
  if (rebound === report) return;
  const nextReport = rebound ?? computeGameReviews(tree, results);
  const mainlineClassified = Object.fromEntries(nextReport.moves.map((m) => [m.nodeId, m]));
  analysisStore.set((s) => {
    // Preserve any valid variation classifications for the current tree.
    const kept: Record<string, MoveReview> = {};
    for (const [id, rev] of Object.entries(s.review.classifiedMoves)) {
      if (tree.nodes[id]) kept[id] = rev;
    }
    return {
      review: {
        ...s.review,
        report: nextReport,
        classifiedMoves: { ...kept, ...mainlineClassified },
        version: s.review.version + 1,
      },
    };
  });
}

/** Hydrates saved variation classifications/results from IndexedDB for the current tree. */
async function hydrateSavedTreeAnalysis() {
  const { tree, settings, gameVersion } = appStore.get();
  const variant = settings.engine.variant;
  const sig = getTreeSignature(tree);
  const saved = await loadTreeState(sig);
  if (!saved || appStore.get().gameVersion !== gameVersion) return;

  for (const [fk, r] of Object.entries(saved.results ?? {})) {
    cachePut(`${variant}|${fk}`, r);
  }
  const latestTree = appStore.get().tree;
  const validMoves: Record<string, MoveReview> = {};
  for (const [id, rev] of Object.entries(saved.classifiedMoves ?? {})) {
    if (latestTree.nodes[id]) validMoves[id] = rev;
  }
  if (Object.keys(validMoves).length > 0 || Object.keys(saved.results ?? {}).length > 0) {
    analysisStore.set((s) => ({
      review: {
        ...s.review,
        results: { ...saved.results, ...s.review.results },
        classifiedMoves: { ...validMoves, ...s.review.classifiedMoves },
        version: s.review.version + 1,
      },
    }));
  }
}

/**
 * Analyses every main-line position.
 * - book positions get a cheap search (eval graph only), forced/terminal positions none at all
 * - remaining positions run in parallel on an engine pool
 * - results are reused from the session transposition cache and the IndexedDB game/position cache
 */
export async function startReview() {
  const run = ++reviewRun;
  const { tree, settings } = appStore.get();
  const variant = settings.engine.variant;
  const depth = settings.engine.reviewDepth;
  const movetime = settings.engine.reviewMoveTimeMs || undefined;
  const multiPv = reviewMultiPv();

  const plan = planReview(tree);
  const fens = plan.map((p) => p.fen);

  const sig = getGameSignature(fens);
  await hydrateSavedTreeAnalysis();
  const cached = await loadGameReview(sig);
  if (cached && run === reviewRun) {
    const latestTree = appStore.get().tree;
    const report = rebindGameReportToTree(cached.report, latestTree) ?? computeGameReviews(latestTree, cached.results);
    const mainlineClassified = Object.fromEntries(report.moves.map((m) => [m.nodeId, m]));
    for (const [k, r] of Object.entries(cached.results)) cachePut(`${variant}|${k}`, r);
    analysisStore.set((s) => ({
      review: {
        ...s.review,
        status: "done",
        results: { ...s.review.results, ...cached.results },
        report,
        classifiedMoves: { ...s.review.classifiedMoves, ...mainlineClassified },
        done: fens.length,
        total: fens.length,
        depth,
        finishedAt: Date.now(),
        version: s.review.version + 1,
      },
    }));
    scheduleVariationAnalysis();
    scheduleLive();
    return;
  }
  if (run !== reviewRun) return;

  const results: Record<string, AnalysisResult> = { ...analysisStore.get().review.results };
  const targetDepth = (p: PlannedPosition) => (p.mode === "shallow" ? Math.min(SHALLOW_DEPTH, depth) : depth);
  const satisfied = (p: PlannedPosition) => isResultSufficient(results[p.key], targetDepth(p), multiPv);

  // Resolve everything that needs no engine: terminal positions + transposition cache hits.
  for (const p of plan) {
    if (satisfied(p)) continue;
    if (p.mode === "terminal") {
      const t = terminalResult(p.fen);
      if (t) results[p.key] = t;
      continue;
    }
    if (p.mode === "forced") continue;
    const hit = cacheGet(positionStorageKey(p.fen, variant), targetDepth(p), multiPv);
    if (hit) {
      bumpHits();
      results[p.key] = hit;
    }
  }

  const countDone = () => plan.filter(satisfied).length;
  setReview({
    status: "loading",
    results: { ...results },
    total: plan.length,
    done: countDone(),
    depth,
    error: undefined,
    startedAt: Date.now(),
    finishedAt: undefined,
  });

  const todo = plan.filter((p) => (p.mode === "deep" || p.mode === "shallow") && !satisfied(p));
  // Deep (middlegame) positions first so the expensive part starts right away.
  todo.sort((a, b) => (a.mode === b.mode ? a.ply - b.ply : a.mode === "deep" ? -1 : 1));

  if (todo.length > 0) {
    const engine = getReviewEngine();
    try {
      await engine.init();
    } catch (e) {
      if (run === reviewRun) setReview({ status: "error", error: e instanceof Error ? e.message : String(e) });
      return;
    }
    if (run !== reviewRun) return;
    setReview({ status: "running" });
    // Pause live analysis while the review is running to give it the CPU, and release the
    // idle live worker so it does not add to the review pool's peak memory (it is recreated
    // lazily right after the review; cached review results are shown meanwhile).
    liveRun++;
    if (liveIdleTimer) clearTimeout(liveIdleTimer);
    liveIdleTimer = null;
    liveEngine?.terminate();
    liveEngine = null;

    // Batched store updates: many workers finish positions in quick succession.
    let dirty = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      flushTimer = null;
      if (!dirty || run !== reviewRun) return;
      dirty = false;
      const snapshot = { ...results };
      const done = countDone();
      analysisStore.set((s) => ({
        review: { ...s.review, results: { ...s.review.results, ...snapshot }, done, version: s.review.version + 1 },
      }));
    };

    let failed: unknown = null;
    let next = 0;
    const worker = async () => {
      while (next < todo.length && run === reviewRun && !failed) {
        const p = todo[next++];
        try {
          const r = await resolvePosition(p.fen, {
            variant,
            depth: targetDepth(p),
            movetimeMs: movetime,
            multiPv,
            priority: "normal",
          });
          if (run !== reviewRun) return;
          results[p.key] = r;
          dirty = true;
          flushTimer ??= setTimeout(flush, 120);
        } catch (e) {
          if (e instanceof CancelledError) return;
          failed = e;
        }
      }
    };
    await Promise.all(Array.from({ length: engine.size }, worker));
    if (flushTimer) clearTimeout(flushTimer);
    if (run !== reviewRun) return;
    if (failed) {
      setReview({ status: "error", error: failed instanceof Error ? failed.message : String(failed) });
      return;
    }
  }

  // Forced positions: copy the evaluation of the position after the only legal move.
  for (let i = plan.length - 1; i >= 0; i--) {
    const p = plan[i];
    if (p.mode !== "forced" || satisfied(p) || !p.forcedUci || !p.nextKey) continue;
    const nextResult = results[p.nextKey];
    if (nextResult) results[p.key] = forcedResult(p.fen, p.forcedUci, nextResult);
  }

  const finalTree = appStore.get().tree;
  const mergedResults = { ...analysisStore.get().review.results, ...results };
  const report = computeGameReviews(finalTree, mergedResults);
  const mainlineClassified = Object.fromEntries(report.moves.map((m) => [m.nodeId, m]));

  analysisStore.set((s) => ({
    review: {
      ...s.review,
      status: "done",
      results: mergedResults,
      done: plan.length,
      finishedAt: Date.now(),
      report,
      classifiedMoves: { ...s.review.classifiedMoves, ...mainlineClassified },
      version: s.review.version + 1,
    },
  }));
  void saveGameReview(sig, report, results);
  void savePositionBatch(variant, results);
  void persistTreeAnalysis();
  scheduleVariationAnalysis();
  scheduleLive();
}

// ---------------- variation analysis (async, high-priority, cached) ----------------

let variationTimer: ReturnType<typeof setTimeout> | null = null;
let variationRun = 0;
const activeVariationSignals = new Map<string, { cancelled: boolean }>();

async function persistTreeAnalysis() {
  const { tree } = appStore.get();
  const { classifiedMoves, results } = analysisStore.get().review;
  const sig = getTreeSignature(tree);
  await saveTreeState(sig, tree, classifiedMoves, results);
}

/** Schedules automatic Stockfish analysis & classification for any un-classified variation moves. */
export function scheduleVariationAnalysis(delay = 20) {
  if (variationTimer) clearTimeout(variationTimer);
  variationTimer = setTimeout(() => void runVariationAnalysis(), delay);
}

async function analyzeSingleVariationNode(
  nodeId: string,
  capturedGameVersion: number,
  signal: { cancelled: boolean }
): Promise<void> {
  const { tree, settings } = appStore.get();
  const node = tree.nodes[nodeId];
  if (!node || !node.move) return;
  const parentNode = node.parentId ? tree.nodes[node.parentId] : null;
  const beforeFen = parentNode?.fen ?? tree.nodes[tree.rootId].fen;
  const afterFen = node.fen;

  const variant = settings.engine.variant;
  const depth = settings.engine.reviewDepth;
  const movetimeMs = settings.engine.reviewMoveTimeMs || undefined;
  const multiPv = reviewMultiPv();
  const uci = node.move.from + node.move.to + (node.move.promotion ?? "");
  const sans = sansTo(tree, nodeId);
  const features = extractMoveFeatures(beforeFen, node.move);
  const book = isBookMove(sans, Math.max(0, sans.length - 1));

  // Book or forced moves still get a fast position evaluation so the eval bar, arrows and graph work seamlessly.
  const searchDepth = book ? Math.min(SHALLOW_DEPTH, depth) : depth;

  const [beforeResult, afterResult] = await Promise.all([
    features.isForced
      ? Promise.resolve(analysisStore.get().review.results[fenKey(beforeFen)] ?? null)
      : resolvePosition(beforeFen, { variant, depth: searchDepth, movetimeMs, multiPv, priority: "high", signal }),
    resolvePosition(afterFen, { variant, depth: searchDepth, movetimeMs, multiPv, priority: "high", signal }),
  ]);

  if (signal.cancelled || appStore.get().gameVersion !== capturedGameVersion) return;

  // When the played move is notforced, not book, not terminal, and was outside beforeResult's MultiPV top lines,
  // run a targeted `go ... searchmoves <uci>` from `beforeFen` so best move vs played move are compared
  // from the exact same root position and depth.
  let playedEvalFromBefore: Eval | undefined;
  if (!features.isForced && !book && afterResult.depth !== 99 && beforeResult) {
    const inTopLines = beforeResult.lines.find((l) => l.pv[0] === uci);
    if (inTopLines) {
      playedEvalFromBefore = inTopLines.eval;
    } else {
      const rootPlayed = await resolvePosition(beforeFen, {
        variant,
        depth: searchDepth,
        movetimeMs,
        multiPv: 1,
        searchMove: uci,
        priority: "high",
        signal,
      });
      playedEvalFromBefore = rootPlayed.lines[0]?.eval;
    }
  }

  if (signal.cancelled || appStore.get().gameVersion !== capturedGameVersion) return;
  const latestTree = appStore.get().tree;
  if (!latestTree.nodes[nodeId]) return;

  const effectiveBefore =
    beforeResult ??
    (features.isForced ? forcedResult(beforeFen, uci, afterResult) : null);

  const patchResults: Record<string, AnalysisResult> = {
    [fenKey(afterFen)]: afterResult,
  };
  if (effectiveBefore) {
    patchResults[fenKey(beforeFen)] = effectiveBefore;
  }

  const nextResults = { ...analysisStore.get().review.results, ...patchResults };
  const review = classifyTreeNode(latestTree, nodeId, nextResults, playedEvalFromBefore);
  if (!review) return;

  analysisStore.set((s) => ({
    review: {
      ...s.review,
      results: { ...s.review.results, ...patchResults },
      classifiedMoves: { ...s.review.classifiedMoves, [nodeId]: review },
      version: s.review.version + 1,
    },
  }));
}

async function runVariationAnalysis() {
  const run = ++variationRun;
  const { tree, currentId, gameVersion } = appStore.get();

  // Prune classifications for deleted variation nodes.
  const curClassified = analysisStore.get().review.classifiedMoves;
  const staleIds = Object.keys(curClassified).filter((id) => !tree.nodes[id]);
  if (staleIds.length > 0) {
    const cleaned = { ...curClassified };
    for (const id of staleIds) delete cleaned[id];
    analysisStore.set((s) => ({
      review: { ...s.review, classifiedMoves: cleaned, version: s.review.version + 1 },
    }));
    void persistTreeAnalysis();
  }

  const allVarIds = variationNodeIds(tree);
  if (allVarIds.length === 0) {
    analysisStore.set({ variation: { status: "idle", analyzingIds: [] } });
    return;
  }

  const activeLineSet = new Set(lineThrough(tree, currentId));

  // Cancel queued signals for nodes that were deleted from the tree.
  for (const [id, sig] of activeVariationSignals.entries()) {
    if (!tree.nodes[id]) {
      sig.cancelled = true;
      activeVariationSignals.delete(id);
    }
  }

  const classified = analysisStore.get().review.classifiedMoves;
  const results = analysisStore.get().review.results;
  const needsAnalysis = (id: string) => {
    const n = tree.nodes[id];
    if (!n?.move) return false;
    if (!classified[id]) return true;
    if (!results[fenKey(n.fen)]) return true;
    return false;
  };

  const pending = allVarIds.filter((id) => needsAnalysis(id) && !activeVariationSignals.has(id));
  if (pending.length === 0) {
    if (activeVariationSignals.size === 0) {
      analysisStore.set({ variation: { status: "idle", analyzingIds: [] } });
    }
    return;
  }

  // Order: currentId first -> nodes on the active line -> remaining variation nodes.
  pending.sort((a, b) => {
    const score = (id: string) => (id === currentId ? 0 : activeLineSet.has(id) ? 1 : 2);
    return score(a) - score(b);
  });

  const syncAnalyzingState = () => {
    const ids = [...activeVariationSignals.keys()];
    analysisStore.set({
      variation: {
        status: ids.length > 0 ? "running" : "idle",
        analyzingIds: ids,
      },
    });
  };

  await Promise.all(
    pending.map(async (nodeId) => {
      const signal = { cancelled: false };
      activeVariationSignals.set(nodeId, signal);
      syncAnalyzingState();
      try {
        await analyzeSingleVariationNode(nodeId, gameVersion, signal);
      } catch (e) {
        if (!(e instanceof CancelledError) && run === variationRun) {
          analysisStore.set({
            variation: {
              status: "error",
              analyzingIds: [...activeVariationSignals.keys()].filter((k) => k !== nodeId),
              error: e instanceof Error ? e.message : String(e),
            },
          });
        }
      } finally {
        activeVariationSignals.delete(nodeId);
        syncAnalyzingState();
      }
    })
  );

  if (appStore.get().gameVersion === gameVersion) {
    await persistTreeAnalysis();
    scheduleLive(40);
  }
}

export function pauseReview() {
  reviewRun++;
  for (const sig of activeVariationSignals.values()) sig.cancelled = true;
  activeVariationSignals.clear();
  reviewEngine?.cancelAll();
  analysisStore.set((s) => ({
    review: { ...s.review, status: "paused" },
    variation: { status: "idle", analyzingIds: [] },
  }));
  scheduleLive();
}

export function resetReview() {
  reviewRun++;
  variationRun++;
  for (const sig of activeVariationSignals.values()) sig.cancelled = true;
  activeVariationSignals.clear();
  reviewEngine?.cancelAll();
  reviewEngine?.newGame();
  analysisStore.set((s) => ({
    review: {
      status: "idle",
      results: {},
      report: null,
      classifiedMoves: {},
      done: 0,
      total: 0,
      depth: 0,
      version: s.review.version + 1,
    },
    variation: { status: "idle", analyzingIds: [] },
    live: { key: null, result: null, running: false },
  }));
}

/** Re-runs the review from scratch with the current settings. */
export function restartReview() {
  resetReview();
  const s = appStore.get();
  if (s.tree.mainline.length > 1) void startReview();
  else scheduleVariationAnalysis(10);
}

// ---------------- live analysis (current position) ----------------

let liveTimer: ReturnType<typeof setTimeout> | null = null;
let liveRun = 0;

export function setLiveEnabled(on: boolean) {
  analysisStore.set({ liveEnabled: on });
  if (!on) {
    liveRun++;
    liveEngine?.cancelAll();
    analysisStore.set((s) => ({ live: { ...s.live, running: false } }));
  } else scheduleLive();
}

export function scheduleLive(delay = 80) {
  if (liveTimer) clearTimeout(liveTimer);
  liveTimer = setTimeout(() => void runLive().finally(scheduleLiveEngineRelease), delay);
}

async function runLive() {
  const run = ++liveRun;
  const { tree, currentId, settings } = appStore.get();
  const node = tree.nodes[currentId];
  if (!node) return;
  const fen = node.fen;
  const key = fenKey(fen);
  const { review, variation, liveEnabled } = analysisStore.get();
  const memCached = cacheGet(positionStorageKey(fen, settings.engine.variant), 1, 1);
  const cached = review.results[key] ?? memCached ?? null;

  analysisStore.set((s) => ({
    live: {
      key,
      result: s.live.key === key && s.live.result ? s.live.result : cached,
      running: false,
      error: undefined,
    },
  }));
  if (!liveEnabled) return;

  const terminal = terminalResult(fen);
  if (terminal) {
    analysisStore.set({ live: { key, result: terminal, running: false } });
    return;
  }
  // Yield CPU while full mainline review is running on a mainline position,
  // or while high-priority variation review is actively computing this node.
  if ((review.status === "running" || review.status === "loading") && node.mainline) return;
  if (variation.analyzingIds.includes(currentId)) return;

  const depth = settings.engine.liveDepth;
  const liveMultiPv = Math.max(2, settings.engine.multiPv);
  if (cached && effDepth(cached) >= depth && cached.lines.length >= liveMultiPv) return;

  const engine = getLiveEngine();
  analysisStore.set((s) => ({ live: { ...s.live, key, running: true } }));
  try {
    const result = await engine.analyze(fen, {
      depth,
      multiPv: liveMultiPv,
      onUpdate: (r) => {
        if (run !== liveRun || appStore.get().currentId !== currentId) return;
        // Keep showing the (deeper) cached review result until the live search catches up.
        if (cached && r.depth < cached.depth && r.lines.length >= cached.lines.length) return;
        analysisStore.set({ live: { key, result: r, running: true } });
      },
    });
    if (run !== liveRun || appStore.get().currentId !== currentId) return;
    const stamped: AnalysisResult = { ...result, target: depth };
    const sKey = positionStorageKey(fen, settings.engine.variant);
    cachePut(sKey, stamped);
    void savePositionAnalysis(sKey, stamped);
    analysisStore.set({ live: { key, result: stamped, running: false } });
  } catch (e) {
    if (e instanceof CancelledError || run !== liveRun) return;
    analysisStore.set({ live: { key, result: cached, running: false, error: e instanceof Error ? e.message : String(e) } });
  }
}

// ---------------- wiring ----------------

let wired = false;

/** Subscribes the analysis layer to navigation, variation edits, and game changes. Call once on the client. */
export function wireAnalysis() {
  if (wired || typeof window === "undefined") return;
  wired = true;
  let lastNode = appStore.get().currentId;
  let lastTree = appStore.get().tree;
  let lastGame = appStore.get().gameVersion;
  let lastEngineKey = keyOf(appStore.get().settings.engine);

  appStore.subscribe(() => {
    const s = appStore.get();
    if (s.gameVersion !== lastGame) {
      lastGame = s.gameVersion;
      lastNode = s.currentId;
      lastTree = s.tree;
      resetReview();
      if (s.tree.mainline.length > 1) {
        void startReview();
      } else {
        void hydrateSavedTreeAnalysis().then(() => scheduleVariationAnalysis(10));
      }
      scheduleLive(150);
      return;
    }
    const ek = keyOf(s.settings.engine);
    if (ek !== lastEngineKey) {
      lastEngineKey = ek;
      liveRun++;
      scheduleVariationAnalysis(100);
      scheduleLive(300);
    }
    if (s.tree !== lastTree) {
      lastTree = s.tree;
      lastNode = s.currentId;
      rebindActiveReviewToTree(s.tree);
      scheduleVariationAnalysis(15);
      scheduleLive(100);
      return;
    }
    if (s.currentId !== lastNode) {
      lastNode = s.currentId;
      scheduleVariationAnalysis(20);
      scheduleLive();
    }
  });

  // Trigger initial analysis if session hydration already loaded a game or variations before wireAnalysis ran.
  const init = appStore.get();
  if (init.tree.mainline.length > 1) {
    void startReview();
  } else if (Object.keys(init.tree.nodes).length > 1) {
    void hydrateSavedTreeAnalysis().then(() => scheduleVariationAnalysis(10));
  }
  scheduleLive(300);
}

/** Analysis to display for a FEN: live result if it matches and is at least as deep, otherwise the review/variation result. */
export function resultFor(state: AnalysisState, fen: string): AnalysisResult | null {
  const k = fenKey(fen);
  const rev = state.review.results[k] ?? null;
  if (state.live.key === k && state.live.result) {
    if (!rev || state.live.result.depth >= rev.depth) return state.live.result;
  }
  return rev;
}
