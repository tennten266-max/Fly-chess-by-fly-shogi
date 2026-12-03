import test from "node:test";
import assert from "node:assert/strict";
import { uciToLabel, NUM_MOVE_LABELS } from "../scripts/chess_labels.mjs";
import { buildTeacherDistribution, effectiveCentipawns } from "../scripts/teacher_math.mjs";

test("Mate scores are strictly ordered above/below centipawn scores", () => {
  const mateIn1 = effectiveCentipawns({ type: "mate", value: 1 });
  const mateIn3 = effectiveCentipawns({ type: "mate", value: 3 });
  const plus1500 = effectiveCentipawns({ type: "cp", value: 1500 });
  const plus2000 = effectiveCentipawns({ type: "cp", value: 2000 });
  const zero = effectiveCentipawns({ type: "cp", value: 0 });
  const minus1500 = effectiveCentipawns({ type: "cp", value: -1500 });
  const matedIn3 = effectiveCentipawns({ type: "mate", value: -3 });
  const matedIn1 = effectiveCentipawns({ type: "mate", value: -1 });

  assert.ok(mateIn1 > mateIn3);
  assert.ok(mateIn3 > plus1500);
  assert.equal(plus1500, plus2000);
  assert.ok(plus1500 > zero);
  assert.ok(zero > minus1500);
  assert.ok(minus1500 > matedIn3);
  assert.ok(matedIn3 > matedIn1);
});

test("buildTeacherDistribution normalizes to 1.0 over all legal moves and respects temperature", () => {
  const legal = ["e2e4", "d2d4", "g1f3", "c2c4", "a2a3"];
  const candidates = [
    { uci: "e2e4", rank: 1, depth: 10, score_type: "cp", score_value: 50, pv: ["e2e4"] },
    { uci: "d2d4", rank: 2, depth: 10, score_type: "cp", score_value: 20, pv: ["d2d4"] },
    { uci: "g1f3", rank: 3, depth: 10, score_type: "cp", score_value: 10, pv: ["g1f3"] },
  ];

  const sharp = buildTeacherDistribution(legal, candidates, { temperatureCp: 30 });
  const flat = buildTeacherDistribution(legal, candidates, { temperatureCp: 300 });

  assert.equal(sharp.bestMove, "e2e4");
  const sumSharp = Object.values(sharp.probsByUci).reduce((a, b) => a + b, 0);
  const sumFlat = Object.values(flat.probsByUci).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumSharp - 1.0) < 1e-12);
  assert.ok(Math.abs(sumFlat - 1.0) < 1e-12);
  assert.ok(sharp.probsByUci.e2e4 > flat.probsByUci.e2e4);
  assert.ok(sharp.probsByUci.e2e4 > sharp.probsByUci.d2d4);
  assert.ok(sharp.probsByUci.g1f3 > sharp.probsByUci.a2a3);
});

test("uciToLabel maps castling, promotions, and Black vertical mirroring consistently", () => {
  assert.equal(NUM_MOVE_LABELS, 1880);
  assert.equal(uciToLabel("e2e4", "w"), uciToLabel("e7e5", "b"));
  assert.equal(uciToLabel("e1g1", "w"), uciToLabel("e8g8", "b"));
  assert.equal(uciToLabel("e1c1", "w"), uciToLabel("e8c8", "b"));
  assert.equal(uciToLabel("e7e8q", "w"), uciToLabel("e2e1q", "b"));
  const promoLabels = ["q", "r", "b", "n"].map((p) => uciToLabel(`e7e8${p}`, "w"));
  assert.equal(new Set(promoLabels).size, 4);
  assert.ok(promoLabels.every((l) => l >= 1792 && l < 1880));
});
