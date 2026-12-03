"use client";

/**
 * MaleCNS soma map with recorded spike counts + Fly Shogi dopamine nectar & gold wave UI.
 *
 * Faithful to Fly Shogi (web/brain.js):
 * - Soma positions come from the atlas; neural glow is drawn ONLY from recorded LIF spike bins.
 * - On each confirmed Fly Chess move, a post-move dopamine event drives:
 *   1) A falling yellow droplet whose radius scales with sqrt(reward) (larger dopamine = bigger drop)
 *      filling the bottom nectar reservoir (0..700 ms),
 *   2) A golden particle stream traveling from the reservoir to the brain (700..1350 ms),
 *   3) A golden wave expanding across the brain (1350..2950 ms), synced with the actual
 *      recorded DAN->receptor synaptic transmission (da_received_atlas) and firing data.
 * - When no dopamine event has occurred, no yellow drop, beam, or wave is drawn.
 */
import { useEffect, useRef } from "react";
import type { AtlasGroup, DopamineEvent, FlyAtlas } from "@/lib/fly/telemetry";
import { computeFeedbackPhase } from "@/lib/game/dopamine";

export interface BrainPlayback {
  key: string;
  bins: number[][];
  startedAt: number;
  binReplayMs: number;
}

export interface BrainCanvasProps {
  atlas: FlyAtlas | null;
  playback: BrainPlayback | null;
  dopamine: DopamineEvent | null;
}

const COLORS: Record<AtlasGroup | "reward", string> = {
  kc: "153,228,200",
  mbon: "243,153,124",
  dan: "239,196,110",
  other: "103,155,154",
  reward: "239,196,110",
};

interface Prepared {
  key: string;
  bins: number[][];
  binMax: number;
  total: number[];
  totalMax: number;
}

function prepare(p: BrainPlayback): Prepared {
  const n = p.bins[0]?.length ?? 0;
  const total = new Array<number>(n).fill(0);
  let binMax = 0;
  for (const bin of p.bins) {
    for (let i = 0; i < n; i++) {
      total[i] += bin[i];
      if (bin[i] > binMax) binMax = bin[i];
    }
  }
  return { key: p.key, bins: p.bins, binMax: Math.max(1, binMax), total, totalMax: Math.max(1, ...total) };
}

export function BrainCanvas({ atlas, playback, dopamine }: BrainCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const atlasRef = useRef<FlyAtlas | null>(atlas);
  const playRef = useRef<{ meta: BrainPlayback; prep: Prepared } | null>(null);
  const daRef = useRef<{ event: DopamineEvent; maxReceived: number } | null>(null);
  const angleRef = useRef(0);

  useEffect(() => {
    atlasRef.current = atlas;
  }, [atlas]);

  useEffect(() => {
    playRef.current = playback ? { meta: playback, prep: prepare(playback) } : null;
  }, [playback]);

  useEffect(() => {
    if (!dopamine) {
      daRef.current = null;
      return;
    }
    const maxReceived = Math.max(1e-9, ...dopamine.dopamine.da_received_atlas.map((v) => Math.abs(v)));
    daRef.current = { event: dopamine, maxReceived };
  }, [dopamine]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const sprites = {} as Record<AtlasGroup | "reward", HTMLCanvasElement>;
    for (const [key, rgb] of Object.entries(COLORS) as [AtlasGroup | "reward", string][]) {
      const c = document.createElement("canvas");
      c.width = c.height = 48;
      const g = c.getContext("2d")!;
      const grad = g.createRadialGradient(24, 24, 0, 24, 24, 24);
      grad.addColorStop(0, `rgba(${rgb},1)`);
      grad.addColorStop(0.16, `rgba(${rgb},0.85)`);
      grad.addColorStop(0.42, `rgba(${rgb},0.2)`);
      grad.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = grad;
      g.fillRect(0, 0, 48, 48);
      sprites[key] = c;
    }

    let w = 1;
    let h = 1;
    const resize = () => {
      const box = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = Math.max(1, box.width);
      h = Math.max(1, box.height);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    let dragging = false;
    let lastX = 0;
    const down = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      angleRef.current += (e.clientX - lastX) * 0.006;
      lastX = e.clientX;
    };
    const up = () => {
      dragging = false;
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);

    /** Exact Fly Shogi nectar reservoir, falling yellow droplet, and golden particle stream. */
    const drawNectar = (g: CanvasRenderingContext2D, width: number, height: number, now: number, cx: number, cy: number) => {
      const da = daRef.current;
      const f = da
        ? computeFeedbackPhase(now, da.event.triggeredAt, da.event.reward)
        : computeFeedbackPhase(now, -Infinity, 0);
      const unit = Math.min(width / 640, height / 520);
      const cw = 82 * unit;
      const ch = 40 * unit;
      const ny = height * 0.91;

      g.save();
      g.translate(cx, ny);
      // Fixed-width reservoir makes nectar level proportional to external reward.
      g.fillStyle = "#efc46e08";
      g.fillRect(-cw / 2, -ch, cw, ch);
      const nectar = g.createLinearGradient(0, -ch, 0, 0);
      nectar.addColorStop(0, "#ffd784");
      nectar.addColorStop(1, "#c68324");
      g.fillStyle = nectar;
      g.fillRect(-cw / 2, -ch * f.fill, cw, ch * f.fill);
      if (f.fill > 0) {
        g.strokeStyle = "#ffe6a3";
        g.lineWidth = unit;
        g.beginPath();
        g.moveTo(-cw / 2, -ch * f.fill);
        g.lineTo(cw / 2, -ch * f.fill);
        g.stroke();
      }
      g.strokeStyle = "#bca26c80";
      g.lineWidth = 1.5 * unit;
      g.beginPath();
      g.moveTo(-cw / 2, -ch - 5 * unit);
      g.lineTo(-cw / 2, 0);
      g.lineTo(cw / 2, 0);
      g.lineTo(cw / 2, -ch - 5 * unit);
      g.stroke();

      // Falling yellow droplet: radius scales with sqrt(amount) (more dopamine = bigger yellow drop).
      if (f.amount > 0 && f.elapsed >= 0 && f.elapsed < 700) {
        const t = f.elapsed / 700;
        const r = 22 * unit * f.dropScale;
        g.translate(0, -ch - 54 * unit * (1 - t));
        g.scale(r, r);
        g.beginPath();
        g.moveTo(0, -1.4);
        g.bezierCurveTo(0.3, -0.7, 1, 0.05, 1, 0.5);
        g.bezierCurveTo(1, 1.65, -1, 1.65, -1, 0.5);
        g.bezierCurveTo(-1, 0.05, -0.3, -0.7, 0, -1.4);
        g.fillStyle = "#f6c866";
        g.fill();
        g.restore();
        g.save();
      } else {
        g.restore();
        g.save();
      }

      // Golden particle stream traveling from the reservoir into the brain.
      if (f.amount > 0 && f.elapsed >= 700 && f.elapsed < 1350) {
        const t = f.travel;
        const fromY = ny - ch;
        const toY = cy;
        g.globalCompositeOperation = "lighter";
        g.strokeStyle = `rgba(239,196,110,${f.amount * 0.5})`;
        g.lineWidth = 2 * unit;
        g.beginPath();
        g.moveTo(cx, fromY);
        g.lineTo(cx, fromY + (toY - fromY) * t);
        g.stroke();
        for (let i = 0; i < 5; i++) {
          const at = Math.max(0, t - i * 0.035);
          const y = fromY + (toY - fromY) * at;
          const size = (15 - i * 2) * unit;
          g.globalAlpha = f.amount * (1 - i * 0.15);
          g.drawImage(sprites.reward, cx - size / 2, y - size / 2, size, size);
        }
      }
      g.restore();
    };

    let raf = 0;
    const draw = (now: number) => {
      ctx.clearRect(0, 0, w, h);
      const nodes = atlasRef.current?.nodes;
      if (nodes && nodes.length) {
        const play = playRef.current;
        let values: number[] | null = null;
        let max = 1;
        if (play && play.prep.bins.length) {
          const bin = Math.floor((now - play.meta.startedAt) / play.meta.binReplayMs);
          if (bin < 0) values = null;
          else if (bin < play.prep.bins.length) {
            values = play.prep.bins[bin];
            max = play.prep.binMax;
          } else {
            values = play.prep.total;
            max = play.prep.totalMax;
          }
        }

        const ca = Math.cos(angleRef.current);
        const sa = Math.sin(angleRef.current);
        const scale = Math.min(w * 0.44, h * 0.56);
        const cx = w * 0.5;
        const cy = h * 0.42;

        const da = daRef.current;
        const phase = da ? computeFeedbackPhase(now, da.event.triggeredAt, da.event.reward) : null;
        const waveAge = phase ? phase.wave : -1;
        const rewardWave =
          phase && waveAge >= 0 && waveAge < 1 ? Math.sin(waveAge * Math.PI) * phase.amount : 0;
        const daReceived = da?.event.dopamine.da_received_atlas ?? null;
        const daMax = da?.maxReceived ?? 1;

        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          const [x, y, z] = node.p;
          const depth = z * ca - x * sa;
          const px = cx + (x * ca + z * sa) * scale;
          const py = cy + y * scale * 0.98;
          const bright = node.group !== "other";
          ctx.globalAlpha = (bright ? 0.2 : 0.11) + (depth + 1) * 0.04;
          ctx.fillStyle = `rgb(${COLORS[node.group]})`;
          ctx.beginPath();
          ctx.arc(px, py, bright ? 0.9 : 0.7, 0, Math.PI * 2);
          ctx.fill();

          const v = values ? values[i] ?? 0 : 0;
          if (v > 0) {
            const level = Math.sqrt(v / max);
            ctx.globalAlpha = Math.min(1, 0.15 + level * 0.85);
            const size = 4 + level * 16;
            ctx.drawImage(sprites[node.group], px - size / 2, py - size / 2, size, size);
          }

          // Golden dopamine wave synced with actual recorded DAN->receptor reception data.
          if (rewardWave > 0 && bright) {
            const dist = Math.hypot(x, y);
            const recWeight = daReceived
              ? 0.35 + 0.65 * Math.min(1, Math.abs(daReceived[i] ?? 0) / daMax)
              : 1.0;
            const band = Math.exp(-Math.pow((dist - waveAge * 0.95) * 8, 2)) * rewardWave * recWeight;
            if (band > 0.02) {
              ctx.globalAlpha = Math.min(1, band * 0.85);
              const size = 16 + 10 * recWeight;
              ctx.drawImage(sprites.reward, px - size / 2, py - size / 2, size, size);
            }
          }
        }
        if (rewardWave > 0) {
          ctx.globalAlpha = rewardWave * 0.65;
          ctx.strokeStyle = "#efc46e";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.ellipse(cx, cy, scale * waveAge, scale * waveAge * 0.65, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();

        drawNectar(ctx, w, h, now, cx, cy);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      data-testid="brain-canvas"
      data-dopamine-active={dopamine ? "true" : "false"}
      data-dopamine-event-id={dopamine?.eventId ?? ""}
      aria-label="MaleCNS ニューロンの発火とドーパミン伝達（記録データ）。ドラッグで回転。"
      style={{ width: "100%", height: "100%", display: "block", cursor: "grab", touchAction: "none" }}
    />
  );
}
