"use client";

/**
 * Fly Chess game screen: Human vs MaleCNS spiking neural network with online learning.
 * Left: recorded neural activity + Fly Shogi dopamine nectar & gold wave UI + online learning status.
 * Right: Chess_review-style board.
 *
 * Online learning & persistence flow:
 * - Fly Chess moves come exclusively from POST /api/fly/think (Rust LIF circuit, no Stockfish).
 * - Immediately after each confirmed Fly move, POST /api/fly/reward delivers the post-move
 *   dopamine signal and updates KC->MBON weights online using the move's eligibility trace.
 * - On game end (checkmate, stalemate, draw, resign), POST /api/fly/game_end applies discounted
 *   outcome learning and atomically persists the updated model before the next game can start.
 * - Mid-game rematch calls POST /api/fly/abort_game so incomplete games are not mislabeled.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Square } from "chess.js";
import { Board, type BoardMove } from "@/components/board/Board";
import { BrainCanvas } from "@/components/brain/BrainCanvas";
import {
  BrainDetails,
  BrainStatusLine,
  INITIAL_BRAIN,
  type BrainState,
  type OnlineStatusView,
} from "@/components/brain/BrainDetails";
import { soundPlayer } from "@/lib/audio/player";
import { soundForMove } from "@/lib/chess/sound-kind";
import {
  fetchAtlas,
  fetchInfo,
  notifyAbortGame,
  notifyGameEnd,
  requestDopamineReward,
  requestFlyMove,
} from "@/lib/fly/client";
import type { FlyAtlas, FlyInfo, OnlineLearningMeta } from "@/lib/fly/telemetry";
import {
  createLedger,
  dopamineEventId,
  recordDopamineEvent,
  shouldEmitDopamine,
  type DopamineLedger,
} from "@/lib/game/dopamine";
import {
  applyMove,
  describeResult,
  flyColor,
  isFlyTurn,
  isHumanTurn,
  newGame,
  resign,
  sideToMove,
  type GameState,
  type MoveRecord,
} from "@/lib/game/game";
import { PlayerBar } from "./PlayerBar";
import styles from "./FlyChess.module.css";

/** Wall-clock time used to show each recorded 10 ms time bin. */
export const BIN_REPLAY_MS = 550;
const PIECE_SET = "cburnett";
const THEME = { light: "#EBECD0", dark: "#739552" };

export function FlyChessApp() {
  const [game, setGame] = useState<GameState | null>(null);
  const [brain, setBrain] = useState<BrainState>(INITIAL_BRAIN);
  const [dopamine, setDopamine] = useState<DopamineLedger>(() => createLedger(1));
  const [atlas, setAtlas] = useState<FlyAtlas | null>(null);
  const [info, setInfo] = useState<FlyInfo | null>(null);
  const [onlineMeta, setOnlineMeta] = useState<OnlineLearningMeta | null>(null);
  const [saveStatus, setSaveStatus] = useState<string>("読み込み中…");
  const [saving, setSaving] = useState<boolean>(false);
  const [gameDelta, setGameDelta] = useState<{ synapses: number; meanAbs: number }>({ synapses: 0, meanAbs: 0 });
  const [backendError, setBackendError] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);

  const gameRef = useRef<GameState | null>(null);
  const inFlightRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const rewardAbortRef = useRef<AbortController | null>(null);
  const savedGamesRef = useRef<Set<number>>(new Set());
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    gameRef.current = game;
  }, [game]);

  // Load brain coordinates + persistent online model info, then start the first game after hydration.
  useEffect(() => {
    const ac = new AbortController();
    Promise.all([fetchAtlas(ac.signal), fetchInfo(ac.signal)])
      .then(([a, i]) => {
        setAtlas(a);
        setInfo(i);
        setOnlineMeta(i.online_learning ?? null);
        setSaveStatus(i.save_status ?? "保存済み");
        setBackendError(null);
      })
      .catch((e: unknown) => {
        if (!ac.signal.aborted) {
          setBackendError(e instanceof Error ? e.message : String(e));
          setSaveStatus("未接続");
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) setGame((g) => g ?? newGame(1));
      });
    return () => ac.abort();
  }, []);

  const cancelPending = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    rewardAbortRef.current?.abort();
    rewardAbortRef.current = null;
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
    inFlightRef.current = null;
  }, []);

  useEffect(() => cancelPending, [cancelPending]);

  const playSound = useCallback((m: MoveRecord, human: "w" | "b") => {
    soundPlayer.play(soundForMove(m, human));
  }, []);

  /** Finalize a completed game: apply discounted outcome learning and atomically save the model. */
  const finalizeGame = useCallback(async (finished: GameState) => {
    if (finished.status.kind !== "over") return;
    if (savedGamesRef.current.has(finished.id)) return;
    savedGamesRef.current.add(finished.id);

    const fly = flyColor(finished);
    const outcome: "win" | "loss" | "draw" =
      finished.status.winner === null ? "draw" : finished.status.winner === fly ? "win" : "loss";

    setSaving(true);
    setSaveStatus("保存中…");
    try {
      const res = await notifyGameEnd({ gameId: finished.id, outcome, reason: finished.status.reason });
      if (res.online_learning) setOnlineMeta(res.online_learning);
      if (res.save_status) setSaveStatus(res.save_status);
      else setSaveStatus(res.save?.saved ? "保存済み" : "未保存");
      if (typeof res.synapses_changed === "number") {
        setGameDelta({ synapses: res.synapses_changed, meanAbs: res.mean_abs_delta ?? 0 });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSaveStatus(`保存エラー: ${msg}`);
      setMoveError(`学習モデルの保存に失敗しました: ${msg}`);
    } finally {
      setSaving(false);
    }
  }, []);

  /**
   * Fires exactly ONE post-move dopamine signal + per-move KC->MBON online update
   * immediately after Fly Chess's move is confirmed on the board.
   */
  const emitDopamineForFlyMove = useCallback(
    async (finishedOrActive: GameState, fenBefore: string, move: MoveRecord) => {
      if (!shouldEmitDopamine(move)) return;
      const gameId = finishedOrActive.id;
      const ply = finishedOrActive.moves.length;
      const eventId = dopamineEventId(gameId, ply, move.uci);
      rewardAbortRef.current?.abort();
      const ac = new AbortController();
      rewardAbortRef.current = ac;
      try {
        const event = await requestDopamineReward(
          { eventId, gameId, ply, fenBefore, move: move.uci, seed: 1000 + gameId * 100 + ply },
          ac.signal,
        );
        if (ac.signal.aborted || gameRef.current?.id !== gameId) return;
        setDopamine((prev) => recordDopamineEvent(prev, event));
        if (event.onlineLearning) setOnlineMeta(event.onlineLearning);
        if (event.weightUpdate?.applied) {
          setGameDelta({
            synapses: event.weightUpdate.game_synapses_changed ?? event.weightUpdate.synapses_changed,
            meanAbs: event.weightUpdate.game_mean_abs_delta ?? event.weightUpdate.mean_abs_delta,
          });
          if (event.weightUpdate.save_status) setSaveStatus(event.weightUpdate.save_status);
        }
      } catch (e) {
        if (ac.signal.aborted || gameRef.current?.id !== gameId) return;
        const msg = e instanceof Error ? e.message : String(e);
        setMoveError(`ドーパミン伝達エラー: ${msg}`);
      } finally {
        if (finishedOrActive.status.kind === "over" && gameRef.current?.id === gameId) {
          void finalizeGame(finishedOrActive);
        }
      }
    },
    [finalizeGame],
  );

  /** One SNN inference for the Fly side; stale results (other game / rematch / resign) are dropped. */
  const think = useCallback(
    async (g: GameState) => {
      const requestId = `${g.id}:${g.moves.length}`;
      if (inFlightRef.current === requestId) return;
      inFlightRef.current = requestId;
      const ac = new AbortController();
      abortRef.current = ac;
      const stale = () => inFlightRef.current !== requestId || gameRef.current?.id !== g.id;
      setMoveError(null);
      setBrain((b) => ({ ...b, phase: "thinking", thinkStartedAt: performance.now(), error: null }));
      try {
        const last = g.moves[g.moves.length - 1]?.uci ?? null;
        const res = await requestFlyMove(
          { fen: g.fen, lastMove: last, seed: 101 + g.moves.length, gameId: g.id, requestId },
          ac.signal,
        );
        if (stale()) return;
        const precheck = applyMove(gameRef.current!, res.move, "fly");
        if (!precheck.ok) throw new Error(`SNN の出力手を適用できません: ${precheck.error}`);
        const startedAt = performance.now();
        setBrain({
          phase: "replay",
          result: res,
          playback: { key: requestId, bins: res.telemetry.brain_activity, startedAt, binReplayMs: BIN_REPLAY_MS },
          thinkStartedAt: null,
          error: null,
        });
        const timer = window.setTimeout(() => {
          if (stale()) return;
          const current = gameRef.current!;
          const fenBefore = current.fen;
          const applied = applyMove(current, res.move, "fly");
          inFlightRef.current = null;
          if (!applied.ok) {
            setBrain((b) => ({ ...b, phase: "error", error: applied.error }));
            return;
          }
          setGame(applied.state);
          playSound(applied.move, applied.state.humanColor);
          if (applied.state.status.kind === "over") soundPlayer.play("game-end");
          setBrain((b) => ({ ...b, phase: "shown" }));
          void emitDopamineForFlyMove(applied.state, fenBefore, applied.move);
        }, res.telemetry.time_bins * BIN_REPLAY_MS + 120);
        timersRef.current.push(timer);
      } catch (e) {
        if (stale() || ac.signal.aborted) return;
        inFlightRef.current = null;
        const msg = e instanceof Error ? e.message : String(e);
        setBrain((b) => ({ ...b, phase: "error", error: msg }));
      }
    },
    [playSound, emitDopamineForFlyMove],
  );

  // Fly Chess moves whenever it is its turn (including move 1 when the human is Black).
  useEffect(() => {
    if (game && isFlyTurn(game) && inFlightRef.current === null && !saving) void think(game);
  }, [game, think, saving]);

  const rematch = useCallback(() => {
    if (saving) return;
    const prev = gameRef.current;
    cancelPending();
    if (prev && prev.status.kind === "playing") {
      // Mid-game rematch: discard incomplete game traces, do NOT mislabel as win/loss.
      void notifyAbortGame(prev.id);
    }
    setMoveError(null);
    setBrain(INITIAL_BRAIN);
    setGameDelta({ synapses: 0, meanAbs: 0 });
    const nextId = (prev?.id ?? 0) + 1;
    setDopamine(createLedger(nextId));
    setGame(newGame(nextId));
    soundPlayer.unlock();
    soundPlayer.play("game-start");
  }, [cancelPending, saving]);

  const resignGame = useCallback(() => {
    const g = gameRef.current;
    if (!g || g.status.kind === "over" || saving) return;
    cancelPending();
    const ended = resign(g, g.humanColor);
    setGame(ended);
    setBrain((b) => ({ ...b, phase: b.result ? "shown" : "waiting", playback: b.playback, thinkStartedAt: null }));
    soundPlayer.play("game-end");
    void finalizeGame(ended);
  }, [cancelPending, finalizeGame, saving]);

  const onBoardMove = useCallback(
    (m: BoardMove) => {
      const g = gameRef.current;
      if (!g || !isHumanTurn(g) || inFlightRef.current !== null || saving) return;
      const res = applyMove(g, `${m.from}${m.to}${m.promotion ?? ""}`, "human");
      if (!res.ok) {
        setMoveError(res.error);
        soundPlayer.play("illegal");
        return;
      }
      setMoveError(null);
      setGame(res.state);
      playSound(res.move, res.state.humanColor);
      if (res.state.status.kind === "over") {
        soundPlayer.play("game-end");
        void finalizeGame(res.state);
      }
    },
    [playSound, finalizeGame, saving],
  );

  const result = game ? describeResult(game) : null;
  const humanColor = game?.humanColor ?? "w";
  const fly = game ? flyColor(game) : "b";
  const turn = game ? sideToMove(game) : "w";
  const lastMove = game?.moves[game.moves.length - 1];
  const humanCanMove = !!game && isHumanTurn(game) && brain.phase !== "thinking" && brain.phase !== "replay" && !saving;
  const playing = !!game && game.status.kind === "playing";
  const latestDa = dopamine.latest;

  const onlineView: OnlineStatusView = {
    meta: onlineMeta,
    saveStatus,
    saving,
    gameSynapsesChanged: gameDelta.synapses,
    gameMeanAbsDelta: gameDelta.meanAbs,
  };

  let statusText = "対局を準備中…";
  if (game) {
    if (result) statusText = saving ? `${result} — 学習結果を保存中…` : result;
    else if (isFlyTurn(game)) statusText = "Fly Chess（SNN）の手番 — 神経回路が着手を決定中";
    else statusText = "あなたの手番";
  }

  return (
    <div className={styles.app}>
      <header className={styles.header}>
        <span className={styles.brand}>
          Fly <span className={styles.brandAccent}>Chess</span>
        </span>
        <span className={styles.tagline}>MaleCNS スパイキング神経回路が指すチェス（オンライン学習対応）</span>
      </header>

      <main className={styles.stage} data-ply={game?.moves.length ?? 0} data-turn={turn}>
        <section className={styles.brainView} aria-label="はえの脳の神経活動">
          <div className={styles.brainCanvasWrap}>
            <BrainCanvas atlas={atlas} playback={brain.playback} dopamine={latestDa} />
          </div>
          {!atlas && (
            <div className={styles.brainEmpty} data-testid="brain-empty">
              {backendError ? `脳データ未取得：${backendError}` : "脳座標を読み込み中…"}
            </div>
          )}
          <div className={styles.legend}>
            <span className={styles.kc}>● KC</span>
            <span className={styles.mbon}>● MBON</span>
            <span className={styles.dan}>● DAN</span>
            <span className={styles.other}>● その他</span>
          </div>
          {/* Exact Fly Shogi External reward meter */}
          <div
            className={`${styles.reward} ${latestDa ? styles.rewardReceived : ""}`}
            role="meter"
            aria-label="External reward"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={latestDa ? latestDa.reward * 100 : 0}
            data-testid="reward-meter"
            data-amount={latestDa ? String(latestDa.reward) : ""}
            data-event-count={dopamine.events.length}
            data-event-id={latestDa?.eventId ?? ""}
          >
            <div className={styles.rewardLabel}>
              <span>External reward</span>
              <output data-testid="reward-value">
                {latestDa ? `${(latestDa.reward * 100).toFixed(2)}%` : "—"}
              </output>
            </div>
          </div>
        </section>

        <section className={styles.brainInfo}>
          <BrainStatusLine brain={brain} atlas={atlas} backendError={backendError} />
          <BrainDetails
            brain={brain}
            dopamine={dopamine}
            online={onlineView}
            atlas={atlas}
            info={info}
            backendError={backendError}
          />
        </section>

        <section className={styles.gamePanel} aria-label="チェス盤">
          <PlayerBar
            name="Fly Chess"
            sub={`SNN · ${fly === "w" ? "白" : "黒"}`}
            color={fly}
            fen={game?.fen ?? "8/8/8/8/8/8/8/8 w - - 0 1"}
            active={playing && turn === fly}
            pieceSet={PIECE_SET}
            testId="player-fly"
          />
          <div className={styles.boardWrap}>
            {game && (
              <Board
                fen={game.fen}
                orientation={humanColor === "w" ? "white" : "black"}
                pieceSet={PIECE_SET}
                lastMove={lastMove ? { from: lastMove.from as Square, to: lastMove.to as Square } : null}
                interactive={humanCanMove}
                onMove={onBoardMove}
                onIllegalMove={() => soundPlayer.play("illegal")}
                onUserGesture={() => soundPlayer.unlock()}
                theme={THEME}
              />
            )}
          </div>
          <PlayerBar
            name="あなた"
            sub={humanColor === "w" ? "白" : "黒"}
            color={humanColor}
            fen={game?.fen ?? "8/8/8/8/8/8/8/8 w - - 0 1"}
            active={playing && turn === humanColor}
            pieceSet={PIECE_SET}
            testId="player-human"
          />
          <div
            className={`${styles.gameStatus} ${result ? styles.gameOver : ""}`}
            role="status"
            aria-live="polite"
            data-testid="game-status"
            data-human-color={game?.humanColor}
            data-game-id={game?.id}
          >
            {statusText}
            {lastMove && !result && (
              <span className={styles.lastMove}>
                {" "}
                · 直前の手 {lastMove.by === "fly" ? "Fly" : "あなた"} {lastMove.san}
              </span>
            )}
          </div>
          {moveError && <div className={styles.moveError}>{moveError}</div>}
          <nav className={styles.transport} aria-label="対局操作">
            <button type="button" onClick={rematch} disabled={saving} data-testid="rematch">
              {saving ? "保存中…" : "再対局"}
            </button>
            <button type="button" onClick={resignGame} disabled={!playing || saving} data-testid="resign">
              投了
            </button>
          </nav>
        </section>
      </main>
    </div>
  );
}
