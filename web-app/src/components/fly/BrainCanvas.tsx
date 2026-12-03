"use client";

/**
 * Interactive 3D-projected MaleCNS soma & spike-activity canvas.
 * Directly adapted from Fly Shogi's web/brain.js (GPL-3.0-only).
 * Displays KC (mint), MBON (coral), other neurons (teal), and
 * Stockfish external reward nectar reservoir + gold wave.
 */
import { useEffect, useRef } from "react";
import type { FlyAtlas, FlyTelemetry } from "@/lib/fly/client";

export interface BrainCanvasProps {
  atlas: FlyAtlas | null;
  telemetry: FlyTelemetry | null;
  rewardAmount?: number | null;
  rewardTrigger?: number;
  height?: number;
}

export function BrainCanvas({
  atlas,
  telemetry,
  rewardAmount = null,
  rewardTrigger = 0,
  height = 240,
}: BrainCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({
    nodes: atlas?.nodes ?? [],
    data: telemetry,
    started: 0,
    duration: 1800,
    maxSpike: 1,
    rewardAt: -Infinity,
    rewardAmount: 0,
    angle: 0,
    dragging: false,
    lastX: 0,
  });

  useEffect(() => {
    stateRef.current.nodes = atlas?.nodes ?? [];
  }, [atlas]);

  useEffect(() => {
    if (!telemetry) return;
    stateRef.current.data = telemetry;
    stateRef.current.started = performance.now();
    const flat = telemetry.brain_activity?.flat() ?? [];
    stateRef.current.maxSpike = Math.max(1, ...flat);
  }, [telemetry]);

  useEffect(() => {
    if (rewardAmount !== null && rewardAmount !== undefined && rewardTrigger > 0) {
      stateRef.current.rewardAmount = Math.max(0, Math.min(1, rewardAmount));
      stateRef.current.rewardAt = performance.now();
    }
  }, [rewardAmount, rewardTrigger]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const sprites: Record<string, HTMLCanvasElement> = {};
    for (const [key, color] of Object.entries({
      kc: "153,228,200",
      mbon: "243,153,124",
      other: "103,155,154",
      reward: "239,196,110",
    })) {
      const c = document.createElement("canvas");
      c.width = c.height = 48;
      const g = c.getContext("2d")!;
      const grad = g.createRadialGradient(24, 24, 0, 24, 24, 24);
      grad.addColorStop(0, `rgba(${color},1)`);
      grad.addColorStop(0.16, `rgba(${color},0.85)`);
      grad.addColorStop(0.42, `rgba(${color},0.2)`);
      grad.addColorStop(1, `rgba(${color},0)`);
      g.fillStyle = grad;
      g.fillRect(0, 0, 48, 48);
      sprites[key] = c;
    }

    let width = 320;
    let h = height;
    const resize = () => {
      const box = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, box.width);
      h = Math.max(1, box.height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    const onDown = (e: PointerEvent) => {
      stateRef.current.dragging = true;
      stateRef.current.lastX = e.clientX;
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!stateRef.current.dragging) return;
      stateRef.current.angle += (e.clientX - stateRef.current.lastX) * 0.006;
      stateRef.current.lastX = e.clientX;
    };
    const onUp = () => {
      stateRef.current.dragging = false;
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let rafId = 0;

    const draw = (now: number) => {
      const st = stateRef.current;
      ctx.clearRect(0, 0, width, h);
      if (st.nodes.length > 0) {
        const t = st.data ? Math.max(0, Math.min(1, (now - st.started) / st.duration)) : 0;
        const bins = st.data?.brain_activity;
        const at = t * Math.max(0, (bins?.length || 1) - 1);
        const lo = Math.floor(at);
        const hi = Math.min(lo + 1, (bins?.length || 1) - 1);
        const blend = at - lo;
        const decay = st.data ? Math.max(0.32, 1 - Math.max(0, now - st.started - st.duration) / 1400) : 0;
        const turn = st.angle + (reduced ? 0 : Math.sin(now / 10000) * 0.16);
        const ca = Math.cos(turn);
        const sa = Math.sin(turn);
        const scale = Math.min(width * 0.42, h * 0.56);
        const cx = width * 0.5;
        const cy = h * 0.43;

        const elapsed = now - st.rewardAt;
        const fill = st.rewardAmount * Math.max(0, Math.min(1, elapsed / 700));
        const travel = Math.max(0, Math.min(1, (elapsed - 700) / 650));
        const waveAge = (elapsed - 1350) / 1600;
        const rewardWave = waveAge >= 0 && waveAge < 1 ? Math.sin(waveAge * Math.PI) * st.rewardAmount : 0;

        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        for (let i = 0; i < st.nodes.length; i++) {
          const node = st.nodes[i];
          const [x, y, z] = node.p;
          const depth = z * ca - x * sa;
          const px = cx + (x * ca + z * sa) * scale;
          const py = cy + y * scale * 0.96;
          const val = bins && bins[lo] ? (bins[lo][i] ?? 0) * (1 - blend) + (bins[hi]?.[i] ?? 0) * blend : 0;
          const level = Math.sqrt(val / (st.maxSpike || 1)) * decay;
          const bright = node.group === "kc" || node.group === "mbon";
          const r = (bright ? 1.2 : 0.9) + level * 2.5;
          ctx.globalAlpha = (bright ? 0.24 : 0.12) + (depth + 1) * 0.04;
          ctx.fillStyle = node.group === "mbon" ? "#f3997c" : node.group === "kc" ? "#96cbbb" : "#638787";
          ctx.beginPath();
          ctx.arc(px, py, r * 0.65, 0, Math.PI * 2);
          ctx.fill();
          if (level > 0.01) {
            ctx.globalAlpha = Math.min(1, level * 0.9 + 0.06);
            const size = 5 + level * 15;
            ctx.drawImage(sprites[node.group] ?? sprites.other, px - size / 2, py - size / 2, size, size);
          }
          if (rewardWave > 0 && bright) {
            const dist = Math.hypot(x, y);
            const band = Math.exp(-Math.pow((dist - waveAge * 0.95) * 8, 2)) * rewardWave;
            if (band > 0.02) {
              ctx.globalAlpha = band * 0.8;
              ctx.drawImage(sprites.reward, px - 9, py - 9, 18, 18);
            }
          }
        }
        if (rewardWave > 0) {
          ctx.globalAlpha = rewardWave * 0.6;
          ctx.strokeStyle = "#efc46e";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.ellipse(cx, cy, scale * waveAge, scale * waveAge * 0.65, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();

        // Nectar reservoir (external reward visualization)
        const unit = Math.min(width / 460, h / 320);
        const cw = 72 * unit;
        const ch = 32 * unit;
        const ny = h * 0.93;
        ctx.save();
        ctx.translate(cx, ny);
        ctx.fillStyle = "rgba(239,196,110,0.06)";
        ctx.fillRect(-cw / 2, -ch, cw, ch);
        if (fill > 0) {
          const nectar = ctx.createLinearGradient(0, -ch, 0, 0);
          nectar.addColorStop(0, "#ffd784");
          nectar.addColorStop(1, "#c68324");
          ctx.fillStyle = nectar;
          ctx.fillRect(-cw / 2, -ch * fill, cw, ch * fill);
        }
        ctx.strokeStyle = "rgba(188,162,108,0.5)";
        ctx.lineWidth = 1.3 * unit;
        ctx.beginPath();
        ctx.moveTo(-cw / 2, -ch - 4 * unit);
        ctx.lineTo(-cw / 2, 0);
        ctx.lineTo(cw / 2, 0);
        ctx.lineTo(cw / 2, -ch - 4 * unit);
        ctx.stroke();
        ctx.restore();

        if (st.rewardAmount > 0 && elapsed >= 700 && elapsed < 1350) {
          const fromY = ny - ch;
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          ctx.strokeStyle = `rgba(239,196,110,${st.rewardAmount * 0.5})`;
          ctx.lineWidth = 1.8 * unit;
          ctx.beginPath();
          ctx.moveTo(cx, fromY);
          ctx.lineTo(cx, fromY + (cy - fromY) * travel);
          ctx.stroke();
          ctx.restore();
        }
      }
      rafId = requestAnimationFrame(draw);
    };
    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
    };
  }, [height]);

  return (
    <div style={{ position: "relative", width: "100%", height, background: "#161817", borderRadius: 6, border: "1px solid var(--border)", overflow: "hidden" }}>
      <canvas
        ref={canvasRef}
        aria-label="MaleCNS neural activity visualization. Drag to rotate."
        style={{ width: "100%", height: "100%", display: "block", cursor: "grab" }}
      />
      {!atlas && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-3)", fontSize: 12 }}>
          バックエンド接続待機中 (scripts/serve_demo.py)…
        </div>
      )}
      {atlas && (
        <div style={{ position: "absolute", left: 8, top: 6, fontSize: 10.5, color: "var(--text-3)", pointerEvents: "none" }}>
          <span style={{ color: "#99e4c8" }}>● KC</span> · <span style={{ color: "#f3997c" }}>● MBON</span> · <span style={{ color: "#efc46e" }}>● Reward</span>
        </div>
      )}
    </div>
  );
}
