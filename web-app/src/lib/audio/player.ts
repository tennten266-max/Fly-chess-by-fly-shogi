"use client";

import type { SoundKind } from "@/lib/chess/sound-kind";
import { ALL_SOUNDS, renderSound } from "./synth";

/**
 * Plays synthesised board sounds through the Web Audio API.
 * The AudioContext is created lazily and resumed on the first user gesture
 * to comply with browser autoplay policies.
 */
class SoundPlayer {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private buffers = new Map<SoundKind, AudioBuffer>();
  private volume = 0.7;
  private muted = false;

  private ensure(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor({ latencyHint: "interactive" });
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
      this.applyVolume();
      for (const kind of ALL_SOUNDS) {
        const pcm = renderSound(kind, this.ctx.sampleRate);
        const buf = this.ctx.createBuffer(1, pcm.length, this.ctx.sampleRate);
        buf.copyToChannel(pcm as Float32Array<ArrayBuffer>, 0);
        this.buffers.set(kind, buf);
      }
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  /** Call from a user gesture handler to unlock audio early. */
  unlock() {
    this.ensure();
  }

  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    this.applyVolume();
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.applyVolume();
  }

  private applyVolume() {
    if (this.gain) this.gain.gain.value = this.muted ? 0 : this.volume;
  }

  play(kind: SoundKind) {
    if (this.muted || this.volume === 0) return;
    const ctx = this.ensure();
    if (!ctx || !this.gain) return;
    const buf = this.buffers.get(kind);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gain);
    src.start();
  }
}

export const soundPlayer = new SoundPlayer();
