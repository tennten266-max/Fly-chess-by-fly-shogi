import type { SoundKind } from "@/lib/chess/sound-kind";

/**
 * Original, procedurally synthesised board sounds (no third-party audio files).
 *
 * A wooden piece landing on a wooden board is modelled with modal synthesis:
 * a short filtered-noise transient (the "click") plus a handful of exponentially
 * decaying partials (the body resonance of the piece and board).
 */

interface Partial {
  freq: number;
  decay: number; // seconds to fall to 1/e
  amp: number;
}

const WOOD_BODY: Partial[] = [
  { freq: 180, decay: 0.045, amp: 0.55 },
  { freq: 540, decay: 0.03, amp: 1.0 },
  { freq: 1210, decay: 0.022, amp: 0.55 },
  { freq: 2280, decay: 0.012, amp: 0.3 },
  { freq: 3650, decay: 0.006, amp: 0.18 },
];

// Deterministic PRNG so rendered sounds are reproducible (and testable).
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface HitOptions {
  at: number; // seconds offset
  pitch?: number; // multiplier
  gain?: number;
  noise?: number; // transient amount
  brightness?: number; // multiplier for upper partial amplitudes
  seed?: number;
}

function addHit(out: Float32Array, sr: number, o: HitOptions) {
  const pitch = o.pitch ?? 1;
  const gain = o.gain ?? 1;
  const noiseAmt = o.noise ?? 0.6;
  const bright = o.brightness ?? 1;
  const rand = mulberry32(o.seed ?? 7);
  const start = Math.floor(o.at * sr);
  const len = Math.min(out.length - start, Math.floor(0.22 * sr));

  // Transient: band-limited noise burst (one-pole high-pass + low-pass), ~4ms.
  let lp = 0;
  let prev = 0;
  const transientLen = Math.floor(0.004 * sr);
  for (let i = 0; i < transientLen && i < len; i++) {
    const white = rand() * 2 - 1;
    const hp = white - prev;
    prev = white;
    lp += (hp - lp) * 0.45;
    const env = Math.exp(-i / (0.0012 * sr));
    out[start + i] += lp * env * noiseAmt * gain;
  }

  // Body: damped partials with a very short attack to avoid clicks.
  WOOD_BODY.forEach((p, idx) => {
    const f = p.freq * pitch;
    const amp = p.amp * (idx >= 2 ? bright : 1) * gain * 0.32;
    const phase0 = rand() * Math.PI * 2;
    const w = (2 * Math.PI * f) / sr;
    const decaySamples = p.decay * sr;
    const attack = 0.0006 * sr;
    for (let i = 0; i < len; i++) {
      const env = Math.exp(-i / decaySamples) * Math.min(1, i / attack);
      if (env < 1e-4 && i > attack) break;
      out[start + i] += Math.sin(phase0 + w * i) * env * amp;
    }
  });
}

function addTone(out: Float32Array, sr: number, at: number, freq: number, dur: number, gain: number, decay = dur / 3) {
  const start = Math.floor(at * sr);
  const len = Math.min(out.length - start, Math.floor(dur * sr));
  const w = (2 * Math.PI * freq) / sr;
  const attack = 0.004 * sr;
  for (let i = 0; i < len; i++) {
    const env = Math.exp(-i / (decay * sr)) * Math.min(1, i / attack);
    // add a soft 2nd harmonic for a bell-like timbre
    out[start + i] += (Math.sin(w * i) + 0.25 * Math.sin(2 * w * i)) * env * gain;
  }
}

function normalize(buf: Float32Array, peak = 0.9): Float32Array {
  let max = 0;
  for (let i = 0; i < buf.length; i++) max = Math.max(max, Math.abs(buf[i]));
  if (max > 0) {
    const k = peak / max;
    for (let i = 0; i < buf.length; i++) buf[i] *= k;
  }
  return buf;
}

const PEAKS: Record<SoundKind, number> = {
  "move-self": 0.8,
  "move-opponent": 0.72,
  capture: 0.95,
  check: 0.9,
  castle: 0.8,
  promote: 0.85,
  "game-start": 0.55,
  "game-end": 0.6,
  illegal: 0.5,
};

/** Renders a sound to raw mono PCM samples in [-1, 1]. Pure and deterministic. */
export function renderSound(kind: SoundKind, sampleRate = 44100): Float32Array {
  const sr = sampleRate;
  const dur: Record<SoundKind, number> = {
    "move-self": 0.2,
    "move-opponent": 0.2,
    capture: 0.25,
    check: 0.45,
    castle: 0.34,
    promote: 0.5,
    "game-start": 0.9,
    "game-end": 1.1,
    illegal: 0.3,
  };
  const out = new Float32Array(Math.floor(dur[kind] * sr));
  switch (kind) {
    case "move-self":
      addHit(out, sr, { at: 0, pitch: 1, seed: 11 });
      break;
    case "move-opponent":
      addHit(out, sr, { at: 0, pitch: 0.9, gain: 0.95, brightness: 0.8, seed: 13 });
      break;
    case "capture":
      // A sharper, brighter "clack": two pieces colliding then landing.
      addHit(out, sr, { at: 0, pitch: 1.45, noise: 1.1, brightness: 1.5, seed: 17 });
      addHit(out, sr, { at: 0.018, pitch: 1.05, gain: 0.9, noise: 0.5, seed: 19 });
      break;
    case "castle":
      addHit(out, sr, { at: 0, pitch: 1, seed: 23 });
      addHit(out, sr, { at: 0.12, pitch: 0.92, gain: 0.85, seed: 29 });
      break;
    case "check":
      addHit(out, sr, { at: 0, pitch: 1.1, noise: 0.8, brightness: 1.3, seed: 31 });
      addTone(out, sr, 0.012, 1318.5, 0.4, 0.09, 0.08);
      addTone(out, sr, 0.012, 1975.5, 0.3, 0.05, 0.05);
      break;
    case "promote":
      addHit(out, sr, { at: 0, pitch: 1, seed: 37 });
      addTone(out, sr, 0.05, 880, 0.3, 0.07, 0.08);
      addTone(out, sr, 0.13, 1318.5, 0.35, 0.07, 0.1);
      break;
    case "game-start":
      addTone(out, sr, 0, 783.99, 0.8, 0.12, 0.25);
      addTone(out, sr, 0.08, 1046.5, 0.8, 0.1, 0.25);
      break;
    case "game-end":
      addTone(out, sr, 0, 1046.5, 1.0, 0.11, 0.3);
      addTone(out, sr, 0.1, 783.99, 1.0, 0.1, 0.3);
      addTone(out, sr, 0.2, 523.25, 0.9, 0.1, 0.35);
      break;
    case "illegal":
      addTone(out, sr, 0, 196, 0.12, 0.25, 0.05);
      addTone(out, sr, 0.14, 185, 0.12, 0.25, 0.05);
      break;
  }
  return normalize(out, PEAKS[kind]);
}

export const ALL_SOUNDS: SoundKind[] = [
  "move-self",
  "move-opponent",
  "capture",
  "check",
  "castle",
  "promote",
  "game-start",
  "game-end",
  "illegal",
];
