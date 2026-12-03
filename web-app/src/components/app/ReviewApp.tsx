"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Square } from "chess.js";
import { Board, type BoardMove } from "@/components/board/Board";
import { ClassificationDefs } from "@/components/ClassificationIcon";
import {
  IconFirst,
  IconFlip,
  IconLast,
  IconNext,
  IconPause,
  IconPlay,
  IconPrev,
  IconSettings,
  IconUpload,
  IconVolume,
  IconDownload,
} from "@/components/Icons";
import { pathTo } from "@/lib/chess/game-tree";
import { soundPlayer } from "@/lib/audio/player";
import {
  appStore,
  AUTOPLAY_SPEEDS,
  BOARD_THEMES,
  flipBoard,
  goFirst,
  goLast,
  goNext,
  goPrev,
  goTo,
  hydrateSession,
  loadSettings,
  newBoard,
  openImport,
  openSettings,
  playEngineLine,
  removeVariation,
  setAutoplay,
  updateEngineSettings,
  updateSettings,
  userMove,
} from "@/lib/store/app-store";
import { useStore } from "@/lib/store/create-store";
import { analysisStore, restartReview, resultFor, setLiveEnabled, wireAnalysis } from "@/lib/store/analysis";
import { downloadPgnFile, exportAnnotatedPgn } from "@/lib/chess/export";
import { EvalBar } from "@/components/analysis/EvalBar";
import { ARROW_OPACITY, BEST_ARROW_COLOR, EngineLines } from "@/components/analysis/EngineLines";
import { equivalentBestLines } from "@/lib/review/best-moves";
import { ReviewProgress } from "@/components/analysis/ReviewProgress";
import { isValidSquare, type ArrowSpec } from "@/components/board/board-utils";
import { GameSelector, ImportDialog } from "./ImportDialog";
import { MoveList } from "./MoveList";
import { PlayerBar } from "./PlayerBar";
import { SettingsDialog } from "./SettingsDialog";
import { ClassificationStats } from "@/components/review/ClassificationStats";
import { EstimatedEloCard } from "@/components/review/EstimatedEloCard";
import { EvalGraph } from "@/components/review/EvalGraph";
import { CoachPanel } from "@/components/review/CoachPanel";
import { FlyPanel } from "@/components/fly/FlyPanel";
import { computeTeacherDistribution, flyThink, type FlyTelemetry } from "@/lib/fly/client";
import type { Classification } from "@/lib/review/types";
import styles from "./App.module.css";

const DESKTOP_BREAKPOINT = 960;
const MOBILE_BREAKPOINT = 640;
const EVAL_BAR_W = 28;
const EVAL_BAR_MOBILE_H = 18;
const DEFAULT_VIEWPORT = { w: 1280, h: 800 };

type SideTab = "fly" | "overview" | "review" | "analysis";

export function ReviewApp() {
  const tree = useStore(appStore, (s) => s.tree);
  const currentId = useStore(appStore, (s) => s.currentId);
  const orientation = useStore(appStore, (s) => s.orientation);
  const settings = useStore(appStore, (s) => s.settings);
  const games = useStore(appStore, (s) => s.games);
  const gameIndex = useStore(appStore, (s) => s.gameIndex);
  const autoplay = useStore(appStore, (s) => s.autoplay);
  // Subscribe to the slices actually rendered (not the whole store: cache-hit counters and
  // live-search progress for other positions would otherwise re-render the entire app).
  const review = useStore(analysisStore, (s) => s.review);
  const variation = useStore(analysisStore, (s) => s.variation);
  const engineInfo = useStore(analysisStore, (s) => s.engineInfo);
  const liveEnabled = useStore(analysisStore, (s) => s.liveEnabled);
  const analysis = { review, variation, engineInfo, liveEnabled };
  const [previewArrow, setPreviewArrow] = useState<{
    nodeId: string;
    tab: SideTab;
    uci: string;
  } | null>(null);
  const [activeTab, setActiveTab] = useState<SideTab>("fly");
  const [infoExpanded, setInfoExpanded] = useState(false);

  // ---- Fly Chess play & neural telemetry state ----
  const [flyPlayEnabled, setFlyPlayEnabled] = useState(false);
  const [humanColor, setHumanColor] = useState<"w" | "b">("w");
  const [flyThinking, setFlyThinking] = useState(false);
  const [lastTelemetry, setLastTelemetry] = useState<FlyTelemetry | null>(null);
  const [externalReward, setExternalReward] = useState<number | null>(null);
  const [rewardTrigger, setRewardTrigger] = useState(0);

  const game = gameIndex >= 0 ? games[gameIndex] : undefined;
  const node = tree.nodes[currentId] ?? tree.nodes[tree.rootId];
  const fen = node.fen;
  const result = useStore(analysisStore, (s) => resultFor(s, fen));
  const liveRunning = useStore(analysisStore, (s) => s.live.running && s.live.key !== null);
  const currentEval = result?.lines[0]?.eval ?? review.classifiedMoves[currentId]?.evalAfter ?? null;

  // ---- settings + persisted session hydration + analysis wiring ----
  useEffect(() => {
    loadSettings();
    hydrateSession();
    wireAnalysis();
  }, []);

  // ---- responsive viewport measurement ----
  // Keep SSR and initial client hydration identical; measure actual viewport in useEffect after hydration.
  const [vp, setVp] = useState<{ w: number; h: number }>(DEFAULT_VIEWPORT);

  useEffect(() => {
    const update = () => {
      const nextW = document.documentElement.clientWidth || window.innerWidth;
      const nextH = window.innerHeight;
      setVp((prev) => (prev.w === nextW && prev.h === nextH ? prev : { w: nextW, h: nextH }));
    };
    update();
    window.addEventListener("resize", update);
    const ro = new ResizeObserver(update);
    ro.observe(document.documentElement);
    return () => {
      window.removeEventListener("resize", update);
      ro.disconnect();
    };
  }, []);

  const isDesktop = vp.w >= DESKTOP_BREAKPOINT;
  const isMobile = vp.w < MOBILE_BREAKPOINT;
  const playerBarH = isMobile ? 38 : 42;
  const headerH = isMobile ? 46 : 50;

  let boardSize: number;
  let panelW: number | undefined;
  let sideH: number | undefined;

  if (isDesktop) {
    const availW = vp.w - 32;
    const availH = Math.max(520, vp.h - headerH - 22);
    panelW = Math.round(Math.min(460, Math.max(336, availW * 0.3)));
    const maxByH = availH - playerBarH * 2 - 6;
    const maxByW = availW - panelW - 16 - EVAL_BAR_W - 8;
    boardSize = Math.max(264, Math.floor((Math.min(maxByH, maxByW) * settings.boardScale) / 8) * 8);
    const stackH = boardSize + playerBarH * 2 + 6;
    sideH = Math.min(availH, Math.max(stackH, Math.min(availH, 860)));
  } else if (isMobile) {
    const availW = Math.max(240, vp.w - 12);
    const maxByH = Math.max(280, Math.round(vp.h * 0.62));
    boardSize = Math.max(240, Math.min(availW, Math.floor((Math.min(availW, maxByH) * settings.boardScale) / 8) * 8));
  } else {
    // Split-screen / tablet (640px .. 959px): stacked vertical layout with vertical EvalBar
    const availW = Math.min(600, vp.w - 24 - EVAL_BAR_W - 8);
    const maxByH = Math.max(340, Math.round(vp.h * 0.58));
    boardSize = Math.max(264, Math.floor((Math.min(availW, maxByH) * settings.boardScale) / 8) * 8);
  }

  const activePreviewUci =
    previewArrow && previewArrow.nodeId === currentId && previewArrow.tab === activeTab
      ? previewArrow.uci
      : null;

  const arrows = useMemo<ArrowSpec[]>(() => {
    const out: ArrowSpec[] = [];
    if (result && settings.showArrows) {
      // Only the best move (plus moves that are exactly as good) is drawn; the internal
      // MultiPV analysis is unchanged and still feeds classification / Great detection.
      for (const l of equivalentBestLines(result)) {
        const u = l.pv[0];
        if (!u || u.length < 4) continue;
        const from = u.slice(0, 2);
        const to = u.slice(2, 4);
        if (!isValidSquare(from) || !isValidSquare(to) || from === to) continue;
        out.push({ from, to, color: BEST_ARROW_COLOR, width: 0.22, opacity: ARROW_OPACITY[0] });
      }
    }
    if (activePreviewUci && activePreviewUci.length >= 4) {
      const from = activePreviewUci.slice(0, 2);
      const to = activePreviewUci.slice(2, 4);
      if (isValidSquare(from) && isValidSquare(to) && from !== to) {
        // Put the temporary preview on top (drawn last after reverse -> push at index 0 before reverse)
        out.unshift({
          from,
          to,
          color: BEST_ARROW_COLOR,
          width: 0.22,
          opacity: 0.92,
        });
      }
    }
    // draw lower-ranked arrows first so the best move / preview is on top
    return out.reverse();
  }, [result, settings.showArrows, activePreviewUci]);

  // ---- autoplay ----
  useEffect(() => {
    if (!autoplay) return;
    const t = window.setTimeout(() => goNext(), settings.autoplayMs);
    return () => window.clearTimeout(t);
  }, [autoplay, currentId, settings.autoplayMs]);

  // ---- keyboard shortcuts ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;
      if (appStore.get().importOpen || appStore.get().settingsOpen) {
        if (e.key === "Escape") {
          openImport(false);
          openSettings(false);
        }
        return;
      }
      switch (e.key) {
        case "ArrowLeft":
          goPrev();
          break;
        case "ArrowRight":
          goNext();
          break;
        case "ArrowUp":
        case "Home":
          goFirst();
          break;
        case "ArrowDown":
        case "End":
          goLast();
          break;
        case "f":
        case "F":
          flipBoard();
          break;
        case "e":
        case "E":
          setLiveEnabled(!analysisStore.get().liveEnabled);
          break;
        case "r":
        case "R":
          restartReview();
          break;
        case " ":
          setAutoplay(!appStore.get().autoplay);
          break;
        default:
          return;
      }
      soundPlayer.unlock();
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- clocks: latest clock for each colour up to the current node ----
  const clocks = useMemo(() => {
    const path = pathTo(tree, currentId);
    let w: number | undefined;
    let b: number | undefined;
    for (const id of path) {
      const m = tree.nodes[id]?.move;
      if (!m || m.clock === undefined) continue;
      if (m.color === "w") w = m.clock;
      else b = m.clock;
    }
    if (game && (w === undefined || b === undefined)) {
      const base = Number(game.headers.timeControl?.split("+")[0]);
      if (!Number.isNaN(base) && base > 0) {
        w ??= base;
        b ??= base;
      }
    }
    return { w, b };
  }, [tree, currentId, game]);

  const handleSelectMove = useCallback((id: string) => goTo(id), []);
  const onBoardMove = useCallback((m: BoardMove) => userMove(m), []);
  const onIllegal = useCallback(() => soundPlayer.play("illegal"), []);
  const unlock = useCallback(() => {
    soundPlayer.unlock();
    setPreviewArrow(null);
  }, []);

  const handleEngineHover = useCallback(
    (uci: string | null) => {
      if (!uci) {
        setPreviewArrow((prev) => (prev?.tab === "analysis" ? null : prev));
        return;
      }
      setPreviewArrow({ nodeId: currentId, tab: "analysis", uci });
    },
    [currentId]
  );

  const handlePreviewBest = useCallback(
    (uci: string) => {
      setPreviewArrow((prev) =>
        prev && prev.nodeId === currentId && prev.tab === "review" && prev.uci === uci
          ? null
          : { nodeId: currentId, tab: "review", uci }
      );
    },
    [currentId]
  );

  const returnToMainline = useCallback(() => {
    let cur = tree.nodes[currentId];
    while (cur && !cur.mainline && cur.parentId) {
      cur = tree.nodes[cur.parentId];
    }
    if (!cur) {
      goTo(tree.rootId);
      return;
    }
    // Jump to the mainline move at this branch point if one exists, otherwise the mainline branch parent.
    const mainContinuation = cur.children.find((cid) => tree.nodes[cid]?.mainline);
    goTo(mainContinuation ?? cur.id);
  }, [tree, currentId]);

  const lastMove = node.move ? { from: node.move.from as Square, to: node.move.to as Square } : null;
  const currentReview = analysis.review.classifiedMoves[currentId];
  const badge =
    settings.showBadges && currentReview && node.move ? { square: node.move.to as Square, type: currentReview.classification } : null;

  const classificationsMap = useMemo(() => {
    const map: Record<string, Classification> = {};
    for (const [id, rev] of Object.entries(analysis.review.classifiedMoves)) {
      if (rev) map[id] = rev.classification;
    }
    return map;
  }, [analysis.review.classifiedMoves]);

  const turn = fen.split(" ")[1] as "w" | "b";
  const lastMoveUci = node.move?.uci ?? null;

  const requestFlyMove = useCallback(async () => {
    if (flyThinking) return;
    setFlyThinking(true);
    try {
      const res = await flyThink(fen, lastMoveUci, 101 + Object.keys(tree.nodes).length);
      if (res.telemetry) setLastTelemetry(res.telemetry);
      if (res.move && res.move.length >= 4) {
        // Compute post-hoc External Reward from Stockfish 19 Lite (purely for visualization)
        const dist = computeTeacherDistribution(fen, result, 100);
        if (dist.probsByUci[res.move] !== undefined) {
          setExternalReward(dist.probsByUci[res.move]);
          setRewardTrigger((n) => n + 1);
        }
        userMove({
          from: res.move.slice(0, 2) as Square,
          to: res.move.slice(2, 4) as Square,
          promotion: (res.move[4] as "q" | "r" | "b" | "n" | undefined) ?? undefined,
        });
      }
    } catch {
      // Backend error is surfaced inside FlyPanel
    } finally {
      setFlyThinking(false);
    }
  }, [flyThinking, fen, lastMoveUci, tree.nodes, result]);

  useEffect(() => {
    if (!flyPlayEnabled || flyThinking) return;
    if (turn === humanColor) return;
    const timer = window.setTimeout(() => {
      void requestFlyMove();
    }, 240);
    return () => window.clearTimeout(timer);
  }, [flyPlayEnabled, flyThinking, turn, humanColor, requestFlyMove]);

  const topColor = orientation === "white" ? "b" : "w";
  const bottomColor = orientation === "white" ? "w" : "b";
  const nameOf = (c: "w" | "b") => {
    if (flyPlayEnabled) {
      return c === humanColor ? "Human" : "Fly Chess (MaleCNS)";
    }
    return c === "w" ? game?.headers.white ?? "White" : game?.headers.black ?? "Black";
  };
  const eloOf = (c: "w" | "b") => (c === "w" ? game?.headers.whiteElo : game?.headers.blackElo);
  const currentTheme = BOARD_THEMES.find((t) => t.id === settings.boardTheme) ?? BOARD_THEMES[0];
  const isCurrentAnalyzing = analysis.variation.analyzingIds.includes(currentId);
  const hasAnyMoves = Object.keys(tree.nodes).length > 1;
  const showReviewPanel =
    activeTab === "review" && (!!analysis.review.report || !!currentReview || isCurrentAnalyzing || analysis.variation.status === "running");

  const navControls = (extraClass?: string) => (
    <div className={`${styles.controls} ${extraClass ?? ""}`}>
      <button type="button" className={styles.ctrlBtn} aria-label="最初の局面" onClick={goFirst} data-testid="nav-first">
        <IconFirst size={22} />
      </button>
      <button type="button" className={styles.ctrlBtn} aria-label="前の手" onClick={goPrev} data-testid="nav-prev">
        <IconPrev size={22} />
      </button>
      <button
        type="button"
        className={`${styles.ctrlBtn} ${styles.ctrlPlay}`}
        aria-label={autoplay ? "一時停止" : "自動再生"}
        onClick={() => {
          soundPlayer.unlock();
          setAutoplay(!autoplay);
        }}
        data-testid="nav-play"
      >
        {autoplay ? <IconPause size={22} /> : <IconPlay size={22} />}
      </button>
      <button type="button" className={styles.ctrlBtn} aria-label="次の手" onClick={goNext} data-testid="nav-next">
        <IconNext size={22} />
      </button>
      <button type="button" className={styles.ctrlBtn} aria-label="最後の局面" onClick={goLast} data-testid="nav-last">
        <IconLast size={22} />
      </button>
      <select
        className={styles.speedSelect}
        value={settings.autoplayMs}
        onChange={(e) => updateSettings({ autoplayMs: Number(e.target.value) })}
        aria-label="再生速度"
        data-testid="speed-select"
      >
        {AUTOPLAY_SPEEDS.map(([ms, label]) => (
          <option key={ms} value={ms}>
            {label}
          </option>
        ))}
      </select>
      <button type="button" className={styles.ctrlBtn} aria-label="盤面を反転" onClick={flipBoard} data-testid="flip">
        <IconFlip size={20} />
      </button>
    </div>
  );

  // In Overview, game info (Element #1) is always visible on both PC and mobile; on Review/Analysis on mobile it is collapsible.
  const showGameDetails = isDesktop || activeTab === "overview" || infoExpanded;

  return (
    <div className={styles.app}>
      <ClassificationDefs />
      <header className={styles.header}>
        <div className={styles.brand}>
          <span className={styles.brandMark} />
          <span>
            <span className={styles.brandPrefix}>Fly </span>Chess
          </span>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => openImport(true)} data-testid="open-import">
          <IconUpload size={18} />
          <span className={styles.btnLabelFull}>PGN読み込み</span>
          <span className={styles.btnLabelShort}>PGN</span>
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            const pgn = exportAnnotatedPgn(game, tree, analysis.review.classifiedMoves);
            const fname = `${game?.headers.white ?? "White"}_vs_${game?.headers.black ?? "Black"}`;
            downloadPgnFile(fname, pgn);
          }}
          data-testid="export-pgn"
          title="解析情報・分岐手順付きPGNをエクスポート"
        >
          <IconDownload size={18} />
          <span className={styles.btnLabelFull}>PGN出力</span>
          <span className={styles.btnLabelShort}>出力</span>
        </button>
        {!isMobile && (
          <div className={styles.gameSelectWrap}>
            <GameSelector />
          </div>
        )}
        <div style={{ flex: 1 }} />
        <div className={styles.volume}>
          <button
            type="button"
            className="icon-btn"
            aria-label={settings.muted ? "ミュート解除" : "ミュート"}
            onClick={() => updateSettings({ muted: !settings.muted })}
          >
            <IconVolume muted={settings.muted} />
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.muted ? 0 : settings.volume}
            onChange={(e) => updateSettings({ volume: Number(e.target.value), muted: false })}
            aria-label="音量"
          />
        </div>
        <button type="button" className="icon-btn" aria-label="設定" onClick={() => openSettings(true)} data-testid="open-settings">
          <IconSettings />
        </button>
      </header>

      {isMobile && games.length > 1 && (
        <div className={styles.mobileGameBar}>
          <GameSelector />
        </div>
      )}

      <main className={`${styles.main} ${isDesktop ? styles.mainDesktop : styles.mainStacked}`}>
        <div className={styles.boardArea}>
          <div className={styles.boardColumn}>
            {!isMobile && (
              <div className={styles.evalSlot} style={{ height: boardSize, marginTop: playerBarH + 3 }}>
                <EvalBar evaluation={currentEval} orientation={orientation} height={boardSize} />
              </div>
            )}
            <div className={styles.boardStack} style={{ width: boardSize }}>
              {isMobile && (
                <div className={styles.evalHorizontalSlot}>
                  <EvalBar evaluation={currentEval} orientation={orientation} height={EVAL_BAR_MOBILE_H} width={boardSize} horizontal />
                </div>
              )}
              <PlayerBar
                name={nameOf(topColor)}
                elo={eloOf(topColor)}
                color={topColor}
                fen={fen}
                clock={clocks[topColor]}
                active={turn === topColor}
                pieceSet={settings.pieceSet}
                width={boardSize}
              />
              <div style={{ width: boardSize, height: boardSize }}>
                <Board
                  fen={fen}
                  orientation={orientation}
                  pieceSet={settings.pieceSet}
                  lastMove={lastMove}
                  onMove={onBoardMove}
                  onIllegalMove={onIllegal}
                  onUserGesture={unlock}
                  showCoordinates={settings.showCoordinates}
                  animationMs={settings.animationMs}
                  arrows={arrows}
                  badge={badge}
                  theme={currentTheme}
                />
              </div>
              <PlayerBar
                name={nameOf(bottomColor)}
                elo={eloOf(bottomColor)}
                color={bottomColor}
                fen={fen}
                clock={clocks[bottomColor]}
                active={turn === bottomColor}
                pieceSet={settings.pieceSet}
                width={boardSize}
              />
              {!isDesktop && navControls(styles.boardControls)}
            </div>
          </div>
        </div>

        <aside
          className={`${styles.side} ${isDesktop ? "" : styles.sideStacked}`}
          style={isDesktop ? { width: panelW, height: sideH } : undefined}
        >
          <div className={styles.sideHeader}>
            <span className={styles.sideTitle}>Game Review</span>
            <div className={styles.sideHeaderRight}>
              {game && (
                <span className={styles.sideResult} data-testid="game-result">
                  {game.headers.result}
                </span>
              )}
              {game && !isDesktop && activeTab !== "overview" && (
                <button
                  type="button"
                  className={styles.infoToggleBtn}
                  onClick={() => setInfoExpanded((v) => !v)}
                  aria-expanded={infoExpanded}
                  data-testid="toggle-game-info"
                >
                  {infoExpanded ? "詳細▲" : "詳細▾"}
                </button>
              )}
            </div>
          </div>
          {game && showGameDetails && (
            <div className={styles.gameInfo}>
              <div>
                <strong>{game.headers.white}</strong>
                {game.headers.whiteElo && ` (${game.headers.whiteElo})`} vs <strong>{game.headers.black}</strong>
                {game.headers.blackElo && ` (${game.headers.blackElo})`}
              </div>
              <div className={styles.gameMeta}>
                {[game.headers.date, game.headers.timeControl && `TC ${game.headers.timeControl}`, game.headers.opening ?? game.headers.eco]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
              {game.headers.termination && <div className={styles.gameMeta}>{game.headers.termination}</div>}
            </div>
          )}

          {!node.mainline && tree.mainline.length > 1 && (
            <div className={styles.variationBanner} data-testid="variation-banner">
              <span>↳ 分岐手順を表示中</span>
              <button
                type="button"
                className={styles.returnMainBtn}
                onClick={returnToMainline}
                data-testid="return-mainline"
              >
                本譜に戻る
              </button>
            </div>
          )}

          <div className={styles.sideTabs} role="tablist">
            {(
              [
                ["fly", "Fly Chess", "脳AI"],
                ["overview", "Overview", "概要"],
                ["review", "Review", "棋譜・解説"],
                ["analysis", "Analysis", "解析"],
              ] as const
            ).map(([id, label, ja]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activeTab === id}
                className={`${styles.sideTab} ${activeTab === id ? styles.sideTabActive : ""}`}
                onClick={() => setActiveTab(id)}
                data-testid={`tab-${id}`}
                title={ja}
              >
                {label}
                <span className={styles.sideTabJa}>{ja}</span>
              </button>
            ))}
          </div>

          <ReviewProgress hasGame={!!game} />

          {activeTab === "fly" && (
            <FlyPanel
              fen={fen}
              lastMoveUci={lastMoveUci}
              stockfishResult={result}
              playEnabled={flyPlayEnabled}
              humanColor={humanColor}
              flyThinking={flyThinking}
              lastTelemetry={lastTelemetry}
              externalReward={externalReward}
              rewardTrigger={rewardTrigger}
              onTogglePlay={(enabled) => setFlyPlayEnabled(enabled)}
              onChangeHumanColor={(c) => setHumanColor(c)}
              onNewGame={() => {
                newBoard();
                setLastTelemetry(null);
                setExternalReward(null);
              }}
              onRequestFlyMove={() => void requestFlyMove()}
              onPlayUci={(uci) => playEngineLine([uci], 1)}
              onUpdateTeacherConfig={(patch) => updateEngineSettings(patch)}
              teacherDepth={settings.engine.liveDepth}
              teacherMultiPv={settings.engine.multiPv}
            />
          )}

          {activeTab === "overview" && (
            <div className={styles.overviewScroll} data-testid="overview-panel">
              {analysis.review.report ? (
                <>
                  <ClassificationStats
                    report={analysis.review.report}
                    white={{ name: nameOf("w"), elo: eloOf("w") }}
                    black={{ name: nameOf("b"), elo: eloOf("b") }}
                    onSelectMove={handleSelectMove}
                    currentNodeId={currentId}
                  />
                  <EstimatedEloCard
                    report={analysis.review.report}
                    white={{ name: nameOf("w"), elo: eloOf("w") }}
                    black={{ name: nameOf("b"), elo: eloOf("b") }}
                    event={game?.headers.event}
                  />
                </>
              ) : game ? (
                <div className={styles.overviewEmpty}>
                  <span>対局データを解析しています…</span>
                </div>
              ) : (
                <div className={styles.overviewEmpty}>
                  <span>PGNを読み込むと対局概要・正確度・推定ELOが表示されます。</span>
                  {hasAnyMoves && (
                    <button type="button" className="btn" onClick={() => setActiveTab("review")}>
                      手順一覧を見る (Review)
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {showReviewPanel && (
            <div className={styles.reviewScroll} data-testid="review-summary">
              {currentReview ? (
                <CoachPanel review={currentReview} onPreviewBest={handlePreviewBest} />
              ) : isCurrentAnalyzing ? (
                <div className={styles.reviewHint} data-testid="variation-coach-loading">
                  <span>この分岐の指し手を Stockfish で解析中…</span>
                </div>
              ) : (
                <div className={styles.reviewHint}>指し手を選択すると、その手の評価と最善手を表示します。</div>
              )}
            </div>
          )}

          {activeTab === "analysis" && (
            <EngineLines
              fen={fen}
              result={result}
              running={liveRunning}
              multiPv={settings.engine.multiPv}
              engineName={analysis.engineInfo?.name ?? (settings.engine.variant === "full" ? "Stockfish 19" : "Stockfish 19 Lite")}
              enabled={analysis.liveEnabled}
              onToggle={setLiveEnabled}
              onPlay={(pv, count) => playEngineLine(pv, count)}
              onHover={handleEngineHover}
            />
          )}

          {activeTab !== "overview" && activeTab !== "fly" && (
            <MoveList
              tree={tree}
              currentId={currentId}
              onSelect={handleSelectMove}
              onDeleteVariation={removeVariation}
              classifications={classificationsMap}
              analyzingIds={analysis.variation.analyzingIds}
              figurines={settings.figurines}
            />
          )}
          {hasAnyMoves && (
            <EvalGraph
              tree={tree}
              results={analysis.review.results}
              reviews={analysis.review.classifiedMoves}
              currentNodeId={currentId}
              onSeek={handleSelectMove}
            />
          )}
          {isDesktop && navControls()}
        </aside>
      </main>

      <ImportDialog />
      <SettingsDialog />
    </div>
  );
}
