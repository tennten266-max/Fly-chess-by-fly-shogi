"use client";

import { useEffect, useState } from "react";
import type { FlyAtlas, FlyInfo, FlyThinkResult, OnlineLearningMeta } from "@/lib/fly/telemetry";
import { groupTotals, mbonDriveTotals } from "@/lib/fly/telemetry";
import type { DopamineLedger } from "@/lib/game/dopamine";
import type { BrainPlayback } from "./BrainCanvas";
import styles from "./Brain.module.css";

export type BrainPhase = "waiting" | "thinking" | "replay" | "shown" | "error";

export interface BrainState {
  phase: BrainPhase;
  /** The inference currently displayed (null until the SNN has thought once this game). */
  result: FlyThinkResult | null;
  playback: BrainPlayback | null;
  thinkStartedAt: number | null;
  error: string | null;
}

export const INITIAL_BRAIN: BrainState = { phase: "waiting", result: null, playback: null, thinkStartedAt: null, error: null };

/** Ticks while `active` so labels can follow the same clock as the canvas. */
function useNow(active: boolean, ms = 60): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(performance.now());
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, ms);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [active, ms]);
  return now;
}

const BASIS_JA: Record<string, string> = {
  snn_argmax: "MBON 読み出しスコア最大の合法手（SNN が決定）",
  tie_break_lowest_label: "全合法手が同点 → 最小ラベルで決定（神経出力に差がない：未学習回路など）",
  only_legal_move: "合法手が 1 つだけ",
};

export interface OnlineStatusView {
  meta: OnlineLearningMeta | null;
  saveStatus: string;
  saving: boolean;
  gameSynapsesChanged: number;
  gameMeanAbsDelta: number;
}

export interface BrainDetailsProps {
  brain: BrainState;
  dopamine: DopamineLedger;
  online: OnlineStatusView;
  atlas: FlyAtlas | null;
  info: FlyInfo | null;
  backendError: string | null;
}

export function BrainStatusLine({ brain, backendError, atlas }: Omit<BrainDetailsProps, "info" | "dopamine" | "online">) {
  const now = useNow(brain.phase === "thinking", 100);
  if (backendError && !atlas) {
    return (
      <div className={`${styles.status} ${styles.statusError}`} data-testid="brain-status" data-phase="offline">
        神経活動データを取得できません — {backendError}
      </div>
    );
  }
  const text: Record<BrainPhase, string> = {
    waiting: "待機中 — この対局ではまだ SNN が推論していません（発光なし）",
    thinking: `SNN シミュレーション実行中… ${brain.thinkStartedAt ? Math.max(0, now - brain.thinkStartedAt).toFixed(0) : 0} ms（結果到着後に記録データを表示）`,
    replay: "記録された発火を時間ビンごとに再生中",
    shown: "直近の推論：観測窓全体の発火数（合計）を表示中",
    error: `推論エラー — ${brain.error ?? ""}`,
  };
  return (
    <div
      className={`${styles.status} ${brain.phase === "error" ? styles.statusError : ""}`}
      data-testid="brain-status"
      data-phase={brain.phase}
    >
      {text[brain.phase]}
    </div>
  );
}

export function BrainDetails({ brain, dopamine, online, atlas, info, backendError }: BrainDetailsProps) {
  const replaying = brain.phase === "replay";
  const now = useNow(replaying);
  const t = brain.result?.telemetry ?? null;
  const pb = brain.playback;
  const currentBin = replaying && pb && now >= pb.startedAt ? Math.floor((now - pb.startedAt) / pb.binReplayMs) : -1;
  const learning = t?.learning ?? info?.learning ?? null;
  const gains = t?.gain_stats ?? info?.gain_stats ?? null;
  const dataset = info?.dataset ?? atlas?.source ?? "unknown";

  return (
    <div className={styles.details} data-testid="brain-details">
      <div className={styles.datasetRow}>
        <span className={styles.label}>コネクトーム</span>
        <span className={dataset === "male-cns:v1.0" ? styles.badgeReal : styles.badgeSynthetic} data-testid="dataset-badge">
          {dataset === "male-cns:v1.0" ? "MaleCNS v1.0" : `${dataset}（合成開発用・実データではない）`}
        </span>
        {info && (
          <span className={styles.muted}>
            {info.neurons.toLocaleString()} neurons · {info.edges.toLocaleString()} edges · model {info.model}
          </span>
        )}
      </div>

      {!t && !backendError && <p className={styles.muted}>Fly Chess の手番になると、SNN の実際の発火データがここに表示されます。</p>}

      {t && (
        <>
          <section className={styles.section}>
            <h3 className={styles.h3}>
              時間ビン別の発火数 <span className={styles.muted}>（LIF {t.simulation_ms} ms · 0.1 ms 刻み · 計算 {t.simulation_wall_ms.toFixed(1)} ms）</span>
            </h3>
            <div className={styles.bins} data-testid="bin-table">
              {t.kc_bin_spikes.map((kc, b) => {
                const start = t.observation_start_ms + b * t.bin_ms;
                const visible = atlas ? groupTotals(atlas, t.brain_activity[b]) : null;
                return (
                  <div
                    key={b}
                    className={`${styles.bin} ${currentBin === b ? styles.binActive : ""}`}
                    data-testid={`bin-${b}`}
                    data-active={currentBin === b}
                  >
                    <div className={styles.binTime}>
                      {start.toFixed(0)}–{(start + t.bin_ms).toFixed(0)} ms
                    </div>
                    <div className={styles.binRow}>
                      <span className={styles.kc}>KC</span> {kc}
                    </div>
                    <div className={styles.binRow}>
                      <span className={styles.mbon}>MBON</span> {t.mbon_bin_spikes[b]}
                    </div>
                    <div className={styles.binRow}>
                      <span className={styles.dan}>DAN</span> {t.dan_bin_spikes[b]}
                    </div>
                    <div className={styles.binRow}>
                      <span className={styles.muted}>全体</span> {t.population_activity[b]}
                    </div>
                    {visible && (
                      <div className={styles.binFoot} title="脳マップに描画されている（atlas に含まれる）ニューロンの発火合計">
                        描画中 {visible.kc + visible.mbon + visible.dan + visible.other}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section className={styles.section}>
            <div className={styles.metrics}>
              <Metric label="発火ニューロン" value={`${t.spiking_neurons.toLocaleString()} / ${t.neurons.toLocaleString()}`} />
              <Metric label="総スパイク" value={t.total_spikes.toLocaleString()} />
              <Metric label="KC 発火 (活性数)" value={`${t.kc_spikes} (${t.kc_active})`} />
              <Metric label="MBON 発火 (活性数)" value={`${t.output_spikes} (${t.output_active})`} />
              <Metric label="入力特徴 → KC 刺激" value={`${t.active_features} 特徴 / ${t.stimulus_events} 回`} />
              <Metric label="DAN 発火" value={t.dan_neurons ? `${t.dan_bin_spikes.reduce((a, b) => a + b, 0)} (${t.dan_neurons} 個)` : "atlas に DAN なし"} />
            </div>
          </section>

          <section className={styles.section}>
            <h3 className={styles.h3}>
              MBON 駆動 <span className={styles.muted}>（gain=1 比の相対変化 · 平均 |Δ| {t.mean_abs_mbon_drive.toFixed(4)} · 着手デコードの入力）</span>
            </h3>
            <MbonStrip values={mbonDriveTotals(t)} />
          </section>

          <section className={styles.section}>
            <h3 className={styles.h3}>着手選択（MBON 読み出し · 合法手 {brain.result?.legalCount}）</h3>
            <div className={styles.cands} data-testid="snn-candidates">
              {t.candidates.slice(0, 5).map((c, i) => (
                <div key={c.move} className={`${styles.cand} ${i === 0 ? styles.candChosen : ""}`}>
                  <span className={styles.candMove}>{c.move}</span>
                  <span className={styles.barTrack}>
                    <span className={styles.barFill} style={{ width: `${Math.min(100, c.prob * 100)}%` }} />
                  </span>
                  <span className={styles.candNum}>{(c.prob * 100).toFixed(1)}%</span>
                </div>
              ))}
            </div>
            <p className={styles.muted} data-testid="decision-basis" data-basis={brain.result?.decisionBasis}>
              選択: <strong className={styles.strong}>{brain.result?.move}</strong> — {BASIS_JA[brain.result?.decisionBasis ?? ""] ?? ""}
            </p>
          </section>
        </>
      )}

      {learning && (
        <section className={styles.section} data-testid="dopamine-section">
          <h3 className={styles.h3}>
            ドーパミン信号・受容伝達{" "}
            <span className={styles.muted} data-testid="dopamine-event-count">
              （この対局で {dopamine.events.length} 回発生）
            </span>
          </h3>
          {dopamine.latest ? (
            <>
              <div className={styles.metrics}>
                <Metric label="直近の外部報酬" value={`${(dopamine.latest.reward * 100).toFixed(2)}% (${dopamine.latest.move})`} />
                <Metric
                  label="人工注入 → DAN（刺激）"
                  value={`${dopamine.latest.dopamine.injected_events} 回 (${dopamine.latest.dopamine.rate_hz.toFixed(1)} Hz)`}
                />
                <Metric label="DAN 実発火数" value={`${dopamine.latest.dopamine.dan_spikes} スパイク`} />
                <Metric
                  label="受容側到達 / 実発火"
                  value={`${dopamine.latest.dopamine.receptor_neurons_reached} 個到達 / ${dopamine.latest.dopamine.receptor_spikes} 発火`}
                />
              </div>
              <p className={styles.muted}>
                Fly Chess の着手確定直後に毎回 1 回ドーパミン信号を人工注入し、接続回路（DAN → MBON）での実伝播と KC→MBON シナプス可塑性（RPE 学習）を実行しています（人工注入 {dopamine.latest.dopamine.injected_events} 回と、ニューロン自身の発火 DAN {dopamine.latest.dopamine.dan_spikes} / 受容側 {dopamine.latest.dopamine.receptor_spikes} を区別して記録）。
              </p>
            </>
          ) : (
            <p className={styles.muted}>
              Fly Chess が着手すると、その直後にドーパミン信号イベントが 1 回発生し、DAN への人工注入・受容側への実伝播・KC→MBON シナプス重み更新が実行されます。
            </p>
          )}
        </section>
      )}

      {(online.meta || info) && (
        <section className={styles.section} data-testid="online-learning-section">
          <h3 className={styles.h3}>
            オンライン学習・永続保存{" "}
            <span className={styles.muted} data-testid="save-status">
              （保存状態：{online.saving ? "保存中…" : online.saveStatus}）
            </span>
          </h3>
          {info?.recovered_from_backup && info.recovery_notice && (
            <p className={`${styles.status} ${styles.statusError}`} data-testid="recovery-notice">
              {info.recovery_notice}
            </p>
          )}
          <div className={styles.metrics}>
            <Metric label="累計対局数" value={`${online.meta?.games_completed ?? 0} 局`} />
            <Metric label="累計 Fly 着手数" value={`${online.meta?.fly_moves_total ?? 0} 手`} />
            <Metric label="累計学習更新" value={`${online.meta?.online_updates ?? 0} 回`} />
            <Metric
              label="今回変更されたシナプス"
              value={
                online.gameSynapsesChanged > 0
                  ? `${online.gameSynapsesChanged.toLocaleString()} 個 (平均 |Δ| ${online.gameMeanAbsDelta.toExponential(2)})`
                  : "0 個"
              }
            />
            <Metric label="読み込み中モデル" value={info?.model ?? "—"} />
            <Metric
              label="学習対象シナプス"
              value={`KC→MBON (${(info?.kc_mbon_plastic_edges ?? learning?.plastic_edges ?? 0).toLocaleString()} 本)`}
            />
          </div>
          {online.meta && (
            <p className={styles.muted}>
              初期モデル由来: {online.meta.source_model} · 最終保存: {online.meta.last_saved_at}
              {gains && ` · 全体 増強 ${gains.potentiated.toLocaleString()} / 抑圧 ${gains.depressed.toLocaleString()}`}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.metric}>
      <span className={styles.metricLabel}>{label}</span>
      <span className={styles.metricValue}>{value}</span>
    </div>
  );
}

function MbonStrip({ values }: { values: number[] }) {
  const max = Math.max(1e-9, ...values.map((v) => Math.abs(v)));
  return (
    <div className={styles.mbonStrip} data-testid="mbon-strip">
      {values.map((v, i) => (
        <span
          key={i}
          className={styles.mbonCell}
          title={`MBON ${i}: ${v.toFixed(5)}`}
          style={{ background: v >= 0 ? `rgba(243,153,124,${Math.abs(v) / max})` : `rgba(120,170,230,${Math.abs(v) / max})` }}
        />
      ))}
    </div>
  );
}
