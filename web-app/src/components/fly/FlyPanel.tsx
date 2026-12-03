"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { AnalysisResult } from "@/lib/engine/stockfish";
import {
  computeTeacherDistribution,
  fetchFlyAtlas,
  fetchFlyInfo,
  fetchFlyModels,
  fetchTrainStatus,
  flyCompare,
  flyObserve,
  flyReloadModel,
  startFlyTraining,
  type FlyAtlas,
  type FlyCompareResponse,
  type FlyInfoResponse,
  type FlyModelEntry,
  type FlyTelemetry,
  type TrainStatusResponse,
} from "@/lib/fly/client";
import { BrainCanvas } from "./BrainCanvas";
import styles from "./FlyPanel.module.css";

export type FlyMode = "play" | "teacher" | "train" | "brain" | "compare";

export interface FlyPanelProps {
  fen: string;
  lastMoveUci: string | null;
  stockfishResult: AnalysisResult | null;
  playEnabled: boolean;
  humanColor: "w" | "b";
  flyThinking: boolean;
  lastTelemetry: FlyTelemetry | null;
  externalReward: number | null;
  rewardTrigger: number;
  onTogglePlay: (enabled: boolean) => void;
  onChangeHumanColor: (color: "w" | "b") => void;
  onNewGame: () => void;
  onRequestFlyMove: () => void;
  onPlayUci: (uci: string) => void;
  onUpdateTeacherConfig: (patch: { liveDepth?: number; multiPv?: number }) => void;
  teacherDepth: number;
  teacherMultiPv: number;
}

export function FlyPanel({
  fen,
  lastMoveUci,
  stockfishResult,
  playEnabled,
  humanColor,
  flyThinking,
  lastTelemetry,
  externalReward,
  rewardTrigger,
  onTogglePlay,
  onChangeHumanColor,
  onNewGame,
  onRequestFlyMove,
  onPlayUci,
  onUpdateTeacherConfig,
  teacherDepth,
  teacherMultiPv,
}: FlyPanelProps) {
  const [mode, setMode] = useState<FlyMode>("play");
  const [info, setInfo] = useState<FlyInfoResponse | null>(null);
  const [atlas, setAtlas] = useState<FlyAtlas | null>(null);
  const [models, setModels] = useState<FlyModelEntry[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [backendError, setBackendError] = useState<string | null>(null);

  // Brain observation state
  const [observedTelemetry, setObservedTelemetry] = useState<FlyTelemetry | null>(null);
  const [observing, setObserving] = useState(false);

  // Teacher mode state
  const [teacherTempCp, setTeacherTempCp] = useState(100);

  // Comparison state
  const [compareData, setCompareData] = useState<FlyCompareResponse | null>(null);
  const [comparing, setComparing] = useState(false);

  // Training state
  const [trainStatus, setTrainStatus] = useState<TrainStatusResponse | null>(null);
  const [trainDepth, setTrainDepth] = useState(8);
  const [trainMultiPv, setTrainMultiPv] = useState(5);
  const [lbfgsMaxiter, setLbfgsMaxiter] = useState(20);
  const [dopaEpochs, setDopaEpochs] = useState(1);
  const [dopaEta, setDopaEta] = useState(0.3);

  const refreshBackend = useCallback(async () => {
    try {
      const [infoRes, modelsRes, atlasRes] = await Promise.all([
        fetchFlyInfo(),
        fetchFlyModels(),
        fetchFlyAtlas().catch(() => null),
      ]);
      if (infoRes.error) {
        setBackendError(infoRes.error);
      } else {
        setInfo(infoRes);
        setBackendError(null);
      }
      if (modelsRes.models) {
        setModels(modelsRes.models);
        setSelectedModel(modelsRes.active_model ?? "");
      }
      if (atlasRes && atlasRes.nodes) {
        setAtlas(atlasRes);
      }
    } catch {
      setBackendError("Fly Chess バックエンド未接続 (python scripts/serve_demo.py を起動してください)");
    }
  }, []);

  useEffect(() => {
    void refreshBackend();
  }, [refreshBackend]);

  // Poll training status while a job is running
  useEffect(() => {
    if (mode !== "train" && trainStatus?.status !== "running") return;
    let active = true;
    const poll = async () => {
      try {
        const st = await fetchTrainStatus();
        if (active) setTrainStatus(st);
        if (st.status === "completed") {
          void refreshBackend();
        }
      } catch {
        // ignore transient poll errors
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 1500);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [mode, trainStatus?.status, refreshBackend]);

  const handleReloadModel = async (path: string) => {
    setSelectedModel(path);
    try {
      const res = await flyReloadModel(path);
      if (res.error) setBackendError(res.error);
      else await refreshBackend();
    } catch (e) {
      setBackendError(String(e));
    }
  };

  const handleObserve = async () => {
    setObserving(true);
    setBackendError(null);
    try {
      const res = await flyObserve(fen, lastMoveUci, 101);
      if (res.error) setBackendError(res.error);
      else if (res.telemetry) setObservedTelemetry(res.telemetry);
    } catch (e) {
      setBackendError(String(e));
    } finally {
      setObserving(false);
    }
  };

  const handleCompare = async () => {
    setComparing(true);
    setBackendError(null);
    try {
      const res = await flyCompare(fen, lastMoveUci, 101);
      if (res.error) setBackendError(res.error);
      else setCompareData(res);
    } catch (e) {
      setBackendError(String(e));
    } finally {
      setComparing(false);
    }
  };

  const handleStartTrain = async (jobType: "teacher" | "lbfgs" | "dopamine") => {
    setBackendError(null);
    try {
      const params =
        jobType === "teacher"
          ? { depth: trainDepth, multipv: trainMultiPv, temperature: teacherTempCp }
          : jobType === "lbfgs"
            ? { maxiter: lbfgsMaxiter }
            : { epochs: dopaEpochs, eta: dopaEta };
      const st = await startFlyTraining(jobType, params);
      if (st.error) setBackendError(st.error);
      else setTrainStatus(st);
    } catch (e) {
      setBackendError(String(e));
    }
  };

  const teacherDist = useMemo(
    () => computeTeacherDistribution(fen, stockfishResult, teacherTempCp),
    [fen, stockfishResult, teacherTempCp],
  );

  const activeTelemetry = mode === "brain" ? (observedTelemetry ?? lastTelemetry) : lastTelemetry;
  const isTrained = (info?.learning?.changed_edges ?? 0) > 0;
  const sfBestUci = stockfishResult?.lines[0]?.pv[0] ?? null;

  return (
    <div className={styles.root} data-testid="fly-panel">
      {/* Mode selector (5 required modes) */}
      <div className={styles.modeBar} role="tablist" aria-label="Fly Chess モード">
        {(
          [
            ["play", "対局"],
            ["teacher", "SF教師"],
            ["train", "学習"],
            ["brain", "神経観察"],
            ["compare", "前後比較"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mode === id}
            className={`${styles.modeBtn} ${mode === id ? styles.modeBtnActive : ""}`}
            onClick={() => setMode(id)}
            data-testid={`fly-mode-${id}`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Backend status & model selector */}
      <div className={styles.card}>
        <div className={styles.rowBetween}>
          <span style={{ fontWeight: 700, color: "#fff" }}>
            MaleCNS 神経回路
          </span>
          {info ? (
            <span className={`${styles.badge} ${isTrained ? styles.badgeTrained : styles.badgeUntrained}`}>
              {isTrained ? `学習済み (${info.learning.method})` : "未学習 (gain=1.0)"}
            </span>
          ) : (
            <span className={`${styles.badge} ${styles.badgeOffline}`}>未接続</span>
          )}
        </div>
        {info && (
          <div className={styles.muted}>
            {info.neurons.toLocaleString()} neurons · {info.edges.toLocaleString()} edges · {info.dataset} ·
            可塑シナプス {info.learning.changed_edges.toLocaleString()}/{info.learning.plastic_edges.toLocaleString()} 更新済
          </div>
        )}
        {models.length > 0 && (
          <div className={styles.row}>
            <select
              className={styles.select}
              value={selectedModel}
              onChange={(e) => void handleReloadModel(e.target.value)}
              aria-label="モデル選択"
            >
              {models.map((m) => (
                <option key={m.path} value={m.path}>
                  {m.label} ({m.is_trained ? `${m.changed_edges} edges` : "未学習"})
                </option>
              ))}
            </select>
            <button type="button" className="btn" style={{ height: 30, padding: "0 10px", fontSize: 12 }} onClick={() => void refreshBackend()}>
              更新
            </button>
          </div>
        )}
        {backendError && <div className={styles.error}>{backendError}</div>}
      </div>

      {/* Mode 1: Play vs Fly Chess */}
      {mode === "play" && (
        <>
          <div className={styles.card}>
            <div className={styles.cardTitle}>
              <span>Fly Chess 対局（人間 vs MaleCNS）</span>
              {flyThinking && <span className={styles.badge}>神経発火中…</span>}
            </div>
            <div className={styles.muted}>
              Fly Chess は Stockfish を一切使わず、MaleCNS スパイキング神経回路のみで合法手を選択します。
            </div>
            <div className={styles.row}>
              <button
                type="button"
                className={`btn ${playEnabled ? "btn-primary" : ""}`}
                style={{ flex: 1, height: 32, fontSize: 12.5 }}
                onClick={() => onTogglePlay(!playEnabled)}
                data-testid="toggle-fly-play"
              >
                {playEnabled ? "対局モード ON" : "Fly Chess と対局を開始"}
              </button>
              <button type="button" className="btn" style={{ height: 32, fontSize: 12 }} onClick={onNewGame}>
                新規対局
              </button>
            </div>
            <div className={styles.row}>
              <span className={styles.muted}>人間の手番:</span>
              <select
                className={styles.select}
                value={humanColor}
                onChange={(e) => onChangeHumanColor(e.target.value as "w" | "b")}
              >
                <option value="w">白 (先手) vs Fly Chess (黒)</option>
                <option value="b">黒 (後手) vs Fly Chess (白)</option>
              </select>
              <button
                type="button"
                className="btn"
                style={{ height: 30, fontSize: 12 }}
                disabled={flyThinking || !info}
                onClick={onRequestFlyMove}
              >
                1手指させる
              </button>
            </div>
          </div>

          <BrainCanvas
            atlas={atlas}
            telemetry={lastTelemetry}
            rewardAmount={externalReward}
            rewardTrigger={rewardTrigger}
            height={190}
          />

          {externalReward !== null && (
            <div className={styles.card}>
              <div className={styles.rowBetween}>
                <span style={{ fontWeight: 700, color: "#efc46e" }}>External Reward (Stockfish 19 Lite 事後評価)</span>
                <span className={styles.metricValue}>{(externalReward * 100).toFixed(1)}%</span>
              </div>
              <div className={styles.barTrack}>
                <div className={styles.barFillGold} style={{ width: `${Math.min(100, externalReward * 100)}%` }} />
              </div>
            </div>
          )}

          {lastTelemetry && (
            <div className={styles.card}>
              <div className={styles.cardTitle}>
                <span>Fly Chess 候補手（MaleCNS 出力）</span>
                <span className={styles.muted}>{lastTelemetry.elapsed_ms.toFixed(1)} ms</span>
              </div>
              <div className={styles.candList}>
                {lastTelemetry.candidates.slice(0, 5).map((c) => (
                  <div key={c.move} className={styles.candRow}>
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 22, padding: "0 6px", fontSize: 11 }}
                      onClick={() => onPlayUci(c.move)}
                    >
                      {c.move}
                    </button>
                    <div className={styles.barTrack}>
                      <div className={styles.barFill} style={{ width: `${Math.min(100, c.prob * 100)}%` }} />
                    </div>
                    <span style={{ textAlign: "right" }}>{(c.prob * 100).toFixed(1)}%</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Mode 2: Stockfish 19 Lite Teacher Mode */}
      {mode === "teacher" && (
        <div className={styles.card}>
          <div className={styles.cardTitle}>
            <span>Stockfish 19 Lite 教師解析</span>
            <span className={styles.badge}>depth {stockfishResult?.depth ?? teacherDepth}</span>
          </div>
          <div className={styles.muted}>
            MultiPV 評価値（Mate 分離処理済み）から温度付き Softmax で教師確率分布を構築します。
          </div>
          <div className={styles.row}>
            <label className={styles.muted}>
              Depth{" "}
              <input
                type="number"
                min={4}
                max={22}
                value={teacherDepth}
                className={styles.inputNum}
                onChange={(e) => onUpdateTeacherConfig({ liveDepth: Number(e.target.value) })}
              />
            </label>
            <label className={styles.muted}>
              MultiPV{" "}
              <input
                type="number"
                min={1}
                max={8}
                value={teacherMultiPv}
                className={styles.inputNum}
                onChange={(e) => onUpdateTeacherConfig({ multiPv: Number(e.target.value) })}
              />
            </label>
            <label className={styles.muted}>
              温度(cp){" "}
              <input
                type="number"
                min={10}
                max={500}
                step={10}
                value={teacherTempCp}
                className={styles.inputNum}
                onChange={(e) => setTeacherTempCp(Number(e.target.value))}
              />
            </label>
          </div>
          {teacherDist.candidates.length > 0 ? (
            <div className={styles.candList}>
              {teacherDist.candidates.map((c) => (
                <div key={c.uci} className={styles.candRow}>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 22, padding: "0 6px", fontSize: 11 }}
                    onClick={() => onPlayUci(c.uci)}
                  >
                    #{c.rank} {c.uci}
                  </button>
                  <div className={styles.barTrack}>
                    <div className={styles.barFillGold} style={{ width: `${Math.min(100, c.prob * 100)}%` }} />
                  </div>
                  <span style={{ textAlign: "right" }}>
                    {c.scoreLabel} ({(c.prob * 100).toFixed(0)}%)
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className={styles.muted}>Stockfish 19 Lite 解析を実行中、または「解析」タブで有効化してください。</div>
          )}
        </div>
      )}

      {/* Mode 3: Training Mode */}
      {mode === "train" && (
        <div className={styles.card}>
          <div className={styles.cardTitle}>
            <span>学習パイプライン (Stockfish 19 Lite → MaleCNS)</span>
            <span className={styles.badge}>{trainStatus?.status ?? "idle"}</span>
          </div>
          <div className={styles.row}>
            <label className={styles.muted}>
              SF Depth <input type="number" min={4} max={16} value={trainDepth} onChange={(e) => setTrainDepth(Number(e.target.value))} className={styles.inputNum} />
            </label>
            <label className={styles.muted}>
              MultiPV <input type="number" min={1} max={10} value={trainMultiPv} onChange={(e) => setTrainMultiPv(Number(e.target.value))} className={styles.inputNum} />
            </label>
            <button
              type="button"
              className="btn"
              style={{ height: 28, fontSize: 11.5 }}
              disabled={trainStatus?.status === "running" || !info}
              onClick={() => void handleStartTrain("teacher")}
            >
              1. 教師データ生成
            </button>
          </div>
          <div className={styles.row}>
            <label className={styles.muted}>
              maxiter <input type="number" min={1} max={200} value={lbfgsMaxiter} onChange={(e) => setLbfgsMaxiter(Number(e.target.value))} className={styles.inputNum} />
            </label>
            <button
              type="button"
              className="btn btn-primary"
              style={{ height: 28, fontSize: 11.5 }}
              disabled={trainStatus?.status === "running" || !info}
              onClick={() => void handleStartTrain("lbfgs")}
            >
              2A. L-BFGS-B 学習
            </button>
          </div>
          <div className={styles.row}>
            <label className={styles.muted}>
              epochs <input type="number" min={1} max={20} value={dopaEpochs} onChange={(e) => setDopaEpochs(Number(e.target.value))} className={styles.inputNum} />
            </label>
            <label className={styles.muted}>
              eta <input type="number" min={0.01} max={2} step={0.05} value={dopaEta} onChange={(e) => setDopaEta(Number(e.target.value))} className={styles.inputNum} />
            </label>
            <button
              type="button"
              className="btn"
              style={{ height: 28, fontSize: 11.5 }}
              disabled={trainStatus?.status === "running" || !info}
              onClick={() => void handleStartTrain("dopamine")}
            >
              2B. ドーパミン学習
            </button>
          </div>
          {trainStatus && trainStatus.logs.length > 0 && (
            <div className={styles.logBox}>{trainStatus.logs.join("\n")}</div>
          )}
        </div>
      )}

      {/* Mode 4: Brain Observation Mode */}
      {mode === "brain" && (
        <>
          <div className={styles.row}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1, height: 32, fontSize: 12.5 }}
              disabled={observing || !info}
              onClick={() => void handleObserve()}
              data-testid="observe-brain-btn"
            >
              {observing ? "LIF シミュレーション中…" : "現在局面の神経活動を観察"}
            </button>
          </div>
          <BrainCanvas
            atlas={atlas}
            telemetry={activeTelemetry}
            rewardAmount={externalReward}
            rewardTrigger={rewardTrigger}
            height={220}
          />
          {activeTelemetry && (
            <div className={styles.card}>
              <div className={styles.metricsGrid}>
                <div className={styles.metricBox}>
                  <span className={styles.metricLabel}>発火ニューロン数</span>
                  <span className={styles.metricValue}>{activeTelemetry.spiking_neurons.toLocaleString()}</span>
                </div>
                <div className={styles.metricBox}>
                  <span className={styles.metricLabel}>KC 発火数 / 活性</span>
                  <span className={styles.metricValue}>{activeTelemetry.kc_spikes.toLocaleString()} ({activeTelemetry.kc_active})</span>
                </div>
                <div className={styles.metricBox}>
                  <span className={styles.metricLabel}>MBON 発火数 / 活性</span>
                  <span className={styles.metricValue}>{activeTelemetry.output_spikes.toLocaleString()} ({activeTelemetry.output_active})</span>
                </div>
                <div className={styles.metricBox}>
                  <span className={styles.metricLabel}>MBON シナプス駆動 |Δ|</span>
                  <span className={styles.metricValue}>{activeTelemetry.mean_abs_mbon_drive.toFixed(4)}</span>
                </div>
              </div>
              <div className={styles.muted}>
                活性入力特徴: {activeTelemetry.active_features} / {activeTelemetry.learning.input_dimensions} · 推論時間: {activeTelemetry.elapsed_ms.toFixed(1)} ms ({activeTelemetry.simulation_ms} ms 生物時間)
              </div>
              <div className={styles.candList}>
                {activeTelemetry.candidates.slice(0, 5).map((c) => (
                  <div key={c.move} className={styles.candRow}>
                    <span>{c.move}</span>
                    <div className={styles.barTrack}>
                      <div className={styles.barFill} style={{ width: `${Math.min(100, c.prob * 100)}%` }} />
                    </div>
                    <span style={{ textAlign: "right" }}>{c.score.toFixed(3)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Mode 5: Before / After Training Comparison */}
      {mode === "compare" && (
        <div className={styles.card}>
          <div className={styles.cardTitle}>
            <span>学習前後の同一局面比較</span>
            <button
              type="button"
              className="btn btn-primary"
              style={{ height: 28, fontSize: 11.5 }}
              disabled={comparing || !info}
              onClick={() => void handleCompare()}
              data-testid="compare-models-btn"
            >
              {comparing ? "比較中…" : "現在局面で比較"}
            </button>
          </div>
          {sfBestUci && (
            <div className={styles.muted}>
              Stockfish 19 Lite 教師最善手: <strong style={{ color: "#efc46e" }}>{sfBestUci}</strong>
            </div>
          )}
          {compareData ? (
            <div className={styles.compareGrid}>
              <div className={styles.compareCol}>
                <div className={styles.cardTitle}>
                  <span>学習前 (gain=1.0)</span>
                </div>
                <div className={styles.metricValue}>
                  選択手: {compareData.before.move ?? "—"}
                  {sfBestUci && compareData.before.move === sfBestUci ? " ✓" : ""}
                </div>
                <div className={styles.muted}>
                  発火: {compareData.before.telemetry?.total_spikes.toLocaleString() ?? "—"} ·
                  {compareData.before.is_neutral_tie ? " 全合法手同点 (一様)" : ""}
                </div>
                {compareData.before.telemetry?.candidates.slice(0, 4).map((c) => (
                  <div key={c.move} className={styles.rowBetween} style={{ fontSize: 11.5 }}>
                    <span>{c.move}</span>
                    <span>{(c.prob * 100).toFixed(1)}%</span>
                  </div>
                ))}
              </div>
              <div className={styles.compareCol}>
                <div className={styles.cardTitle}>
                  <span>学習後 ({compareData.learning.method})</span>
                </div>
                <div className={styles.metricValue}>
                  選択手: {compareData.after.move ?? "—"}
                  {sfBestUci && compareData.after.move === sfBestUci ? " ✓" : ""}
                </div>
                <div className={styles.muted}>
                  発火: {compareData.after.telemetry?.total_spikes.toLocaleString() ?? "—"} ·
                  更新済: {compareData.learning.changed_edges.toLocaleString()}
                </div>
                {compareData.after.telemetry?.candidates.slice(0, 4).map((c) => (
                  <div key={c.move} className={styles.rowBetween} style={{ fontSize: 11.5 }}>
                    <span>{c.move}</span>
                    <span>{(c.prob * 100).toFixed(1)}%</span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className={styles.muted}>「現在局面で比較」を押すと、未学習回路 (gain=1.0) と現在の学習済み回路を同一局面で並列実行して比較します。</div>
          )}
        </div>
      )}
    </div>
  );
}
