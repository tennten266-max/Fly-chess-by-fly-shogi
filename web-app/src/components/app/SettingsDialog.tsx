"use client";

import { appStore, BOARD_THEMES, openSettings, PIECE_SETS, updateEngineSettings, updateSettings } from "@/lib/store/app-store";
import { useStore } from "@/lib/store/create-store";
import { soundPlayer } from "@/lib/audio/player";
import { IconClose } from "@/components/Icons";
import styles from "./App.module.css";

function Row({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className={styles.settingRow}>
      <span className={styles.settingLabel}>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <span className={styles.settingControl}>{children}</span>
    </label>
  );
}

export function SettingsDialog() {
  const open = useStore(appStore, (s) => s.settingsOpen);
  const settings = useStore(appStore, (s) => s.settings);
  if (!open) return null;
  const e = settings.engine;
  const maxThreads = typeof navigator !== "undefined" ? Math.max(1, navigator.hardwareConcurrency || 4) : 4;

  return (
    <div className={styles.modalBackdrop} onMouseDown={() => openSettings(false)}>
      <div className={styles.modal} onMouseDown={(ev) => ev.stopPropagation()} role="dialog" aria-label="設定">
        <div className={styles.modalHeader}>
          <h2>設定</h2>
          <button type="button" className="icon-btn" aria-label="閉じる" onClick={() => openSettings(false)}>
            <IconClose />
          </button>
        </div>
        <div className={styles.settingsBody}>
          <h3>盤面</h3>
          <Row label="盤面テーマ / カラー">
            <select
              value={settings.boardTheme}
              onChange={(ev) => updateSettings({ boardTheme: ev.target.value })}
              data-testid="theme-select"
            >
              {BOARD_THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Row>
          <Row label="駒のデザイン">
            <select value={settings.pieceSet} onChange={(ev) => updateSettings({ pieceSet: ev.target.value })}>
              {PIECE_SETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </Row>
          <Row label="盤面サイズ" hint={`${Math.round(settings.boardScale * 100)}%`}>
            <input
              type="range"
              min={0.6}
              max={1}
              step={0.02}
              value={settings.boardScale}
              onChange={(ev) => updateSettings({ boardScale: Number(ev.target.value) })}
            />
          </Row>
          <Row label="アニメーション速度" hint={`${settings.animationMs}ms`}>
            <input
              type="range"
              min={0}
              max={800}
              step={40}
              value={settings.animationMs}
              onChange={(ev) => updateSettings({ animationMs: Number(ev.target.value) })}
            />
          </Row>
          <Row label="座標を表示">
            <input type="checkbox" checked={settings.showCoordinates} onChange={(ev) => updateSettings({ showCoordinates: ev.target.checked })} />
          </Row>
          <Row label="駒記号（フィギュリン）表記">
            <input type="checkbox" checked={settings.figurines} onChange={(ev) => updateSettings({ figurines: ev.target.checked })} />
          </Row>

          <h3>サウンド</h3>
          <Row label="音量" hint={`${Math.round(settings.volume * 100)}%`}>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.volume}
              onChange={(ev) => updateSettings({ volume: Number(ev.target.value) })}
              onMouseUp={() => soundPlayer.play("move-self")}
            />
          </Row>
          <Row label="ミュート">
            <input type="checkbox" checked={settings.muted} onChange={(ev) => updateSettings({ muted: ev.target.checked })} />
          </Row>
          <Row label="サウンドを試聴">
            <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {(["move-self", "capture", "check", "castle", "promote", "game-end"] as const).map((k) => (
                <button key={k} type="button" className="btn" style={{ height: 28, padding: "0 8px", fontSize: 12 }} onClick={() => soundPlayer.play(k)}>
                  {k}
                </button>
              ))}
            </span>
          </Row>

          <h3>再生</h3>
          <Row label="自動再生の間隔" hint={`${(settings.autoplayMs / 1000).toFixed(1)}秒`}>
            <input
              type="range"
              min={600}
              max={8000}
              step={200}
              value={settings.autoplayMs}
              onChange={(ev) => updateSettings({ autoplayMs: Number(ev.target.value) })}
            />
          </Row>

          <h3>エンジン (Stockfish 19)</h3>
          <Row label="エンジン" hint="Full: 強い・約100MB / Lite: 軽量・約7MB">
            <select value={e.variant} onChange={(ev) => updateEngineSettings({ variant: ev.target.value as "full" | "lite" })}>
              <option value="full">Stockfish 19 (Full NNUE)</option>
              <option value="lite">Stockfish 19 Lite</option>
            </select>
          </Row>
          <Row label="レビュー解析の深さ" hint={`depth ${e.reviewDepth}`}>
            <input type="range" min={8} max={30} step={1} value={e.reviewDepth} onChange={(ev) => updateEngineSettings({ reviewDepth: Number(ev.target.value) })} />
          </Row>
          <Row label="1局面あたりの最大時間" hint={e.reviewMoveTimeMs ? `${(e.reviewMoveTimeMs / 1000).toFixed(1)}秒` : "制限なし"}>
            <input
              type="range"
              min={0}
              max={10000}
              step={250}
              value={e.reviewMoveTimeMs}
              onChange={(ev) => updateEngineSettings({ reviewMoveTimeMs: Number(ev.target.value) })}
            />
          </Row>
          <Row label="ライブ解析の深さ" hint={`depth ${e.liveDepth}`}>
            <input type="range" min={10} max={40} step={1} value={e.liveDepth} onChange={(ev) => updateEngineSettings({ liveDepth: Number(ev.target.value) })} />
          </Row>
          <Row label="内部解析の候補手数 (MultiPV)" hint={`${e.multiPv}`}>
            <input type="range" min={2} max={5} step={1} value={e.multiPv} onChange={(ev) => updateEngineSettings({ multiPv: Number(ev.target.value) })} />
          </Row>
          <Row label="スレッド数" hint={`${e.threads} / ${maxThreads}`}>
            <input type="range" min={1} max={maxThreads} step={1} value={e.threads} onChange={(ev) => updateEngineSettings({ threads: Number(ev.target.value) })} />
          </Row>
          <Row label="ハッシュ (MB)" hint={`${e.hashMb}MB`}>
            <input type="range" min={16} max={512} step={16} value={e.hashMb} onChange={(ev) => updateEngineSettings({ hashMb: Number(ev.target.value) })} />
          </Row>
          <Row label="最善手の矢印を表示（同等の最善手が複数ある場合のみ複数表示）">
            <input type="checkbox" checked={settings.showArrows} onChange={(ev) => updateSettings({ showArrows: ev.target.checked })} />
          </Row>
          <Row label="盤上に評価アイコンを表示">
            <input type="checkbox" checked={settings.showBadges} onChange={(ev) => updateSettings({ showBadges: ev.target.checked })} />
          </Row>
        </div>
      </div>
    </div>
  );
}
