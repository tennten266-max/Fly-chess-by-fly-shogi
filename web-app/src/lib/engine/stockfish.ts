"use client";

import { fenTurn, parseBestMove, parseInfo, toWhiteEval, type Eval, type InfoLine } from "./uci";

export type EngineVariant = "full" | "lite";

export interface EngineLine {
  multipv: number;
  depth: number;
  /** White-perspective evaluation. */
  eval: Eval;
  /** Principal variation in UCI. */
  pv: string[];
}

export interface AnalysisResult {
  fen: string;
  depth: number;
  lines: EngineLine[];
  bestMove: string | null;
  nodes?: number;
  nps?: number;
  timeMs?: number;
  /** Depth that was requested (a movetime cap may stop the search earlier). */
  target?: number;
}

export interface AnalyzeOptions {
  depth?: number;
  movetimeMs?: number;
  multiPv: number;
  /** Restrict root search to specific UCI moves (e.g. evaluating a user's variation move from the parent position). */
  searchMoves?: string[];
  /** High-priority jobs jump ahead of background review jobs in EnginePool. */
  priority?: "high" | "normal";
  /** Optional cancellation token for cancelling a single pooled job without stopping other workers. */
  signal?: { cancelled: boolean };
  /** Called with intermediate results as the search deepens. */
  onUpdate?: (r: AnalysisResult) => void;
}

/** Builds the UCI `go ...` command for the given options (pure, unit-testable). */
export function buildGoCommand(opts: AnalyzeOptions): string {
  const parts = ["go"];
  if (opts.depth) parts.push("depth", String(opts.depth));
  if (opts.movetimeMs) parts.push("movetime", String(opts.movetimeMs));
  if (parts.length === 1) parts.push("infinite");
  if (opts.searchMoves && opts.searchMoves.length > 0) {
    parts.push("searchmoves", ...opts.searchMoves);
  }
  return parts.join(" ");
}

interface Job {
  fen: string;
  opts: AnalyzeOptions;
  resolve: (r: AnalysisResult) => void;
  reject: (e: unknown) => void;
  lines: Map<number, InfoLine>;
  lastInfo?: InfoLine;
  cancelled: boolean;
}

export function engineFile(variant: EngineVariant, multiThreaded: boolean): string {
  const base = variant === "full" ? "stockfish-19" : "stockfish-19-lite";
  return `/engine/${base}${multiThreaded ? "" : "-single"}.js`;
}

/** Maximum PV plies kept per line (the UI shows at most 12 plies). */
export const MAX_STORED_PV = 16;

/**
 * Wrapper around a Stockfish WASM Web Worker speaking UCI.
 * Jobs are serialised: starting a new analysis stops the current one first.
 */
export class StockfishEngine {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private current: Job | null = null;
  private queue: Job[] = [];
  private listeners = new Map<string, Array<(line: string) => void>>();
  private currentMultiPv = 0;
  readonly multiThreaded: boolean;
  readonly file: string;

  constructor(
    readonly variant: EngineVariant,
    private threads: number,
    private hashMb: number,
  ) {
    this.multiThreaded = typeof self !== "undefined" && !!self.crossOriginIsolated && threads > 1;
    this.file = engineFile(variant, this.multiThreaded);
  }

  /** Starts the worker and waits for `uciok` + `readyok`. */
  init(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      try {
        this.worker = new Worker(this.file);
      } catch (e) {
        reject(e);
        return;
      }
      this.worker.onmessage = (ev: MessageEvent) => this.onLine(String(ev.data));
      this.worker.onerror = (ev) => reject(new Error(`Engine failed to load (${this.file}): ${ev.message}`));
      this.waitFor("uciok").then(async () => {
        if (this.multiThreaded) this.send(`setoption name Threads value ${this.threads}`);
        this.send(`setoption name Hash value ${this.hashMb}`);
        this.send("isready");
        await this.waitFor("readyok");
        resolve();
      }, reject);
      this.send("uci");
    });
    return this.ready;
  }

  private send(cmd: string) {
    this.worker?.postMessage(cmd);
  }

  private waitFor(token: string): Promise<string> {
    return new Promise((resolve) => {
      const arr = this.listeners.get(token) ?? [];
      arr.push(resolve);
      this.listeners.set(token, arr);
    });
  }

  private onLine(line: string) {
    for (const [token, fns] of this.listeners) {
      if (line === token || line.startsWith(token + " ")) {
        this.listeners.delete(token);
        fns.forEach((f) => f(line));
      }
    }
    const job = this.current;
    if (!job) return;
    if (line.startsWith("info ")) {
      const info = parseInfo(line);
      if (!info || info.score.bound) return;
      job.lines.set(info.multipv, info);
      job.lastInfo = info;
      if (info.multipv === 1 || info.multipv === job.lines.size) {
        if (!job.cancelled) job.opts.onUpdate?.(this.buildResult(job, null));
      }
    } else if (line.startsWith("bestmove")) {
      const bm = parseBestMove(line);
      this.current = null;
      if (job.cancelled) job.reject(new CancelledError());
      else job.resolve(this.buildResult(job, bm?.best ?? null));
      this.startNext();
    }
  }

  private buildResult(job: Job, bestMove: string | null): AnalysisResult {
    const turn = fenTurn(job.fen);
    const top = job.lines.get(1);
    const depth = top?.depth ?? 0;
    const lines: EngineLine[] = [...job.lines.values()]
      // drop stale lines from a shallower iteration that has no current counterpart
      .filter((l) => l.multipv <= job.opts.multiPv && l.depth >= depth - 1)
      .sort((a, b) => a.multipv - b.multipv)
      // Only the first plies of a PV are ever displayed/played; long PVs of hundreds of
      // cached positions are pure memory overhead (search quality is unaffected).
      .map((l) => ({ multipv: l.multipv, depth: l.depth, eval: toWhiteEval(l.score, turn), pv: l.pv.slice(0, MAX_STORED_PV) }));
    return {
      fen: job.fen,
      depth,
      lines,
      bestMove: bestMove ?? top?.pv[0] ?? null,
      nodes: job.lastInfo?.nodes,
      nps: job.lastInfo?.nps,
      timeMs: job.lastInfo?.timeMs,
    };
  }

  private startNext() {
    if (this.current || this.queue.length === 0) return;
    const job = this.queue.shift()!;
    if (job.cancelled) {
      job.reject(new CancelledError());
      this.startNext();
      return;
    }
    this.current = job;
    if (this.currentMultiPv !== job.opts.multiPv) {
      this.send(`setoption name MultiPV value ${job.opts.multiPv}`);
      this.currentMultiPv = job.opts.multiPv;
    }
    this.send(`position fen ${job.fen}`);
    this.send(buildGoCommand(job.opts));
  }

  /** Analyses a position. Any running/queued analysis is cancelled first. */
  async analyze(fen: string, opts: AnalyzeOptions): Promise<AnalysisResult> {
    await this.init();
    this.cancelAll();
    return new Promise<AnalysisResult>((resolve, reject) => {
      this.queue.push({ fen, opts, resolve, reject, lines: new Map(), cancelled: false });
      this.startNext();
    });
  }

  /** Cancels the running search (its promise rejects with CancelledError). */
  cancelAll() {
    for (const j of this.queue) j.cancelled = true;
    if (this.current && !this.current.cancelled) {
      this.current.cancelled = true;
      this.send("stop");
    }
  }

  /** Stops the running search but resolves it with the best result so far. */
  stopGracefully() {
    if (this.current) this.send("stop");
  }

  newGame() {
    this.send("ucinewgame");
  }

  terminate() {
    this.cancelAll();
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
  }
}

export class CancelledError extends Error {
  constructor() {
    super("cancelled");
    this.name = "CancelledError";
  }
}

/**
 * Number of parallel review workers. Position-level parallelism scales almost
 * linearly (unlike threads inside one search), so the review uses several
 * single-threaded engines. The Full NNUE build embeds a ~100MB net per worker,
 * so it is limited to one (multi-threaded) instance to keep memory sane.
 */
export function reviewPoolSize(variant: EngineVariant): number {
  if (variant === "full") return 1;
  const hc = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;
  return Math.max(1, Math.min(6, hc - 1));
}

export interface EnginePoolOptions {
  /** Workers kept warm while idle (default 1). */
  warmSize?: number;
  /** After this idle time, workers beyond `warmSize` are terminated (default 6 s). */
  shrinkAfterMs?: number;
  /** After this idle time, every worker is terminated; the pool restarts lazily (default 90 s). */
  releaseAfterMs?: number;
}

/**
 * An elastic pool of engines; each `analyze` call runs on the next free worker.
 *
 * Every Stockfish WASM worker owns its own linear memory (net + hash + compiled code,
 * ~150 MB each), so the pool only grows to `maxSize` while there is queued work (full-game
 * review) and releases idle workers afterwards. Peak parallelism — and therefore review
 * speed and search quality — is unchanged; only idle memory is returned to the OS.
 */
export class EnginePool {
  private engines: StockfishEngine[] = [];
  private free: StockfishEngine[] = [];
  private waiting: Array<{ resolve: (e: StockfishEngine) => void; reject: (err: unknown) => void }> = [];
  private spawning = 0;
  private busy = 0;
  private generation = 0;
  private ready: Promise<void> | null = null;
  private maxSize: number;
  private shrinkTimer: ReturnType<typeof setTimeout> | null = null;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly warmSize: number;
  private readonly shrinkAfterMs: number;
  private readonly releaseAfterMs: number;
  private _multiThreaded = false;

  constructor(
    readonly variant: EngineVariant,
    size: number,
    private threadsPerEngine: number,
    private hashMb: number,
    opts: EnginePoolOptions = {},
  ) {
    this.maxSize = Math.max(1, size);
    this.warmSize = Math.max(0, Math.min(this.maxSize, opts.warmSize ?? 1));
    this.shrinkAfterMs = opts.shrinkAfterMs ?? 6_000;
    this.releaseAfterMs = opts.releaseAfterMs ?? 90_000;
    this._multiThreaded = typeof self !== "undefined" && !!self.crossOriginIsolated && threadsPerEngine > 1;
  }

  /** Maximum parallelism (used by callers to decide how many concurrent jobs to issue). */
  get size() {
    return this.maxSize;
  }

  /** Workers currently alive (for diagnostics/tests). */
  get liveWorkers() {
    return this.engines.length;
  }

  get multiThreaded() {
    return this._multiThreaded;
  }

  private async spawn(): Promise<StockfishEngine> {
    this.spawning++;
    const e = new StockfishEngine(this.variant, this.threadsPerEngine, this.hashMb);
    try {
      await e.init();
      this._multiThreaded = e.multiThreaded;
      this.engines.push(e);
      return e;
    } catch (err) {
      e.terminate();
      throw err;
    } finally {
      this.spawning--;
    }
  }

  /** Ensures at least one worker is loaded (surfaces load errors early). */
  init(): Promise<void> {
    if (this.engines.length > 0) return Promise.resolve();
    if (this.ready) return this.ready;
    this.ready = this.spawn()
      .then((e) => {
        this.free.push(e);
        this.scheduleIdle();
      })
      .finally(() => {
        this.ready = null;
      });
    return this.ready;
  }

  private clearIdleTimers() {
    if (this.shrinkTimer) clearTimeout(this.shrinkTimer);
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.shrinkTimer = null;
    this.releaseTimer = null;
  }

  private scheduleIdle() {
    this.clearIdleTimers();
    if (this.busy > 0 || this.waiting.length > 0) return;
    this.shrinkTimer = setTimeout(() => this.trimTo(this.warmSize), this.shrinkAfterMs);
    this.releaseTimer = setTimeout(() => this.trimTo(0), this.releaseAfterMs);
  }

  /** Terminates idle workers until at most `keep` remain. */
  private trimTo(keep: number) {
    if (this.busy > 0 || this.waiting.length > 0) return;
    while (this.engines.length > keep && this.free.length > 0) {
      const e = this.free.pop()!;
      this.engines = this.engines.filter((x) => x !== e);
      e.terminate();
    }
  }

  private acquire(priority: "high" | "normal" = "normal"): Promise<StockfishEngine> {
    this.clearIdleTimers();
    const e = this.free.shift();
    if (e) return Promise.resolve(e);
    const p = new Promise<StockfishEngine>((resolve, reject) => {
      const w = { resolve, reject };
      if (priority === "high") this.waiting.unshift(w);
      else this.waiting.push(w);
    });
    // Grow on demand while there is queued work and capacity left.
    if (this.engines.length + this.spawning < this.maxSize) {
      this.spawn().then(
        (ne) => this.release(ne),
        (err) => {
          // Cap the pool at what could actually be loaded; fail waiters only if nothing works.
          this.maxSize = Math.max(1, this.engines.length + this.spawning);
          if (this.engines.length === 0 && this.spawning === 0) {
            const ws = this.waiting.splice(0);
            ws.forEach((w) => w.reject(err));
          }
        },
      );
    }
    return p;
  }

  private release(e: StockfishEngine) {
    if (!this.engines.includes(e)) return;
    const next = this.waiting.shift();
    if (next) {
      next.resolve(e);
      return;
    }
    this.free.push(e);
    this.scheduleIdle();
  }

  async analyze(fen: string, opts: AnalyzeOptions): Promise<AnalysisResult> {
    const gen = this.generation;
    if (opts.signal?.cancelled) throw new CancelledError();
    const engine = await this.acquire(opts.priority ?? "normal");
    if (gen !== this.generation || opts.signal?.cancelled) {
      this.release(engine);
      throw new CancelledError();
    }
    this.busy++;
    try {
      return await engine.analyze(fen, opts);
    } finally {
      this.busy--;
      this.release(engine);
    }
  }

  cancelAll() {
    this.generation++;
    for (const e of this.engines) e.cancelAll();
  }

  newGame() {
    for (const e of this.engines) e.newGame();
  }

  terminate() {
    this.clearIdleTimers();
    this.cancelAll();
    const ws = this.waiting.splice(0);
    ws.forEach((w) => w.reject(new CancelledError()));
    for (const e of this.engines) e.terminate();
    this.engines = [];
    this.free = [];
  }
}
