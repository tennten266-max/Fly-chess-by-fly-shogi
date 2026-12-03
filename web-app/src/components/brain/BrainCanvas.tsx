"use client";

/**
 * MaleCNS soma map with recorded spike counts (projection adapted from Fly Shogi web/brain.js).
 *
 * Honesty rules:
 * - Node positions come from the atlas (MaleCNS somaLocation, or the labeled synthetic dev atlas).
 * - Glow is drawn ONLY from `playback.bins`, the per-time-bin spike counts recorded by the Rust
 *   LIF simulation for the move being shown. Bins are shown step-wise exactly as recorded
 *   (no interpolation, no decay, no random pulses).
 * - After the replay finishes, the summed counts over all bins stay on screen.
 * - Without playback, only the static (unlit) soma positions are drawn.
 * Camera rotation happens only when the user drags.
 */
import { useEffect, useRef } from "react";
import type { AtlasGroup, FlyAtlas } from "@/lib/fly/telemetry";

export interface BrainPlayback {
  key: string;
  bins: number[][];
  startedAt: number;
  binReplayMs: number;
}

export interface BrainCanvasProps {
  atlas: FlyAtlas | null;
  playback: BrainPlayback | null;
}

const COLORS: Record<AtlasGroup, string> = {
  kc: "153,228,200",
  mbon: "243,153,124",
  dan: "239,196,110",
  other: "103,155,154",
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

export function BrainCanvas({ atlas, playback }: BrainCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const atlasRef = useRef<FlyAtlas | null>(atlas);
  const playRef = useRef<{ meta: BrainPlayback; prep: Prepared } | null>(null);
  const angleRef = useRef(0);

  useEffect(() => {
    atlasRef.current = atlas;
  }, [atlas]);

  useEffect(() => {
    playRef.current = playback ? { meta: playback, prep: prepare(playback) } : null;
  }, [playback]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const sprites = {} as Record<AtlasGroup, HTMLCanvasElement>;
    for (const [group, rgb] of Object.entries(COLORS) as [AtlasGroup, string][]) {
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
      sprites[group] = c;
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
        const scale = Math.min(w * 0.44, h * 0.6);
        const cx = w * 0.5;
        const cy = h * 0.47;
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
        }
        ctx.restore();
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
      aria-label="MaleCNS ニューロンの発火（記録データ）。ドラッグで回転。"
      style={{ width: "100%", height: "100%", display: "block", cursor: "grab", touchAction: "none" }}
    />
  );
}
