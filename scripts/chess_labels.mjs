// Exact mirror of Rust src/moves.rs: 1,880 compact turn-relative chess move labels.
// Used by Node.js teacher generation and verified against Rust export-policy-labels in tests.

export const NUM_MOVE_LABELS = 1880;

const KNIGHT_DELTAS = [
  [1, 2],
  [2, 1],
  [2, -1],
  [1, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
];

function directionClass(df, dr) {
  if (df === 0 && dr > 0) return 0;
  if (df > 0 && dr > 0 && df === dr) return 1;
  if (df > 0 && dr === 0) return 2;
  if (df > 0 && dr < 0 && df === -dr) return 3;
  if (df === 0 && dr < 0) return 4;
  if (df < 0 && dr < 0 && df === dr) return 5;
  if (df < 0 && dr === 0) return 6;
  if (df < 0 && dr > 0 && -df === dr) return 7;
  for (let i = 0; i < KNIGHT_DELTAS.length; i++) {
    if (KNIGHT_DELTAS[i][0] === df && KNIGHT_DELTAS[i][1] === dr) return 8 + i;
  }
  return -1;
}

const baseLookup = new Int32Array(64 * 64).fill(-1);
const promoLookup = new Int32Array(64 * 4).fill(-1);
let count = 0;

for (let from = 0; from < 64; from++) {
  const ff = from % 8;
  const fr = Math.floor(from / 8);
  for (let to = 0; to < 64; to++) {
    if (from === to) continue;
    const tf = to % 8;
    const tr = Math.floor(to / 8);
    if (directionClass(tf - ff, tr - fr) >= 0) {
      baseLookup[from * 64 + to] = count++;
    }
  }
}

for (let ff = 0; ff < 8; ff++) {
  for (let tf = Math.max(0, ff - 1); tf <= Math.min(7, ff + 1); tf++) {
    for (let p = 0; p < 4; p++) {
      promoLookup[(ff * 8 + tf) * 4 + p] = count++;
    }
  }
}

if (count !== NUM_MOVE_LABELS) {
  throw new Error(`Expected ${NUM_MOVE_LABELS} move labels, got ${count}`);
}

const PROMO_INDEX = { q: 0, r: 1, b: 2, n: 3 };

function parseSquareIndex(sq, turn) {
  const f = sq.charCodeAt(0) - 97;
  let r = Number(sq[1]) - 1;
  if (turn === "b") r = 7 - r;
  return r * 8 + f;
}

/** Converts a UCI move (e.g. "e2e4", "e7e8q", "e1g1") and side to move ("w"|"b") to compact label 0..1879. */
export function uciToLabel(uci, turn) {
  if (!uci || uci.length < 4) return -1;
  const from = parseSquareIndex(uci.slice(0, 2), turn);
  const to = parseSquareIndex(uci.slice(2, 4), turn);
  if (uci.length >= 5) {
    const p = PROMO_INDEX[uci[4].toLowerCase()];
    if (p === undefined) return -1;
    if (Math.floor(from / 8) !== 6 || Math.floor(to / 8) !== 7) return -1;
    return promoLookup[((from % 8) * 8 + (to % 8)) * 4 + p];
  }
  return baseLookup[from * 64 + to];
}
