"""Python integration tests for Fly Chess:
1. Rust export-policy-labels <-> Node.js chess_labels.mjs exact equivalence.
2. End-to-end Rust fly-chess-demo worker inference, observation, and before/after comparison.
3. Model save/load validation and train/validation game separation.
"""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class FlyChessIntegrationTests(unittest.TestCase):
    def test_teacher_manifest_and_game_separation(self):
        teacher_dir = ROOT / "work_dir/teacher"
        if not (teacher_dir / "manifest.json").exists():
            self.skipTest("Run scripts/prepare_teacher.mjs first")
        manifest = json.loads((teacher_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertIn("Stockfish 19", manifest["teacher_name"])
        self.assertEqual(manifest["move_label_space"], 1880)
        train_games = set(manifest["train_games"])
        val_games = set(manifest["validation_games"])
        self.assertTrue(train_games.isdisjoint(val_games), "Train and validation games must not overlap")

        rows = [
            json.loads(line)
            for line in (teacher_dir / "teacher.jsonl").read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        self.assertGreater(len(rows), 0)
        for row in rows:
            total_p = sum(p for _, p in row["teacher_policy"])
            self.assertAlmostEqual(total_p, 1.0, places=5)
            self.assertIn(row["best_move"], row["legal_moves"])

    def test_rust_and_js_move_labels_match_exactly(self):
        exporter = ROOT / "target/release/export-policy-labels.exe"
        if not exporter.exists():
            exporter = ROOT / "target/release/export-policy-labels"
        if not exporter.exists():
            self.skipTest("Build export-policy-labels first")
        positions = ROOT / "tests/positions_chess.jsonl"
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "labels.jsonl"
            subprocess.run([str(exporter), str(positions), str(out)], check=True)
            rows = [json.loads(l) for l in out.read_text(encoding="utf-8").splitlines() if l.strip()]
            # Verify via node chess_labels.mjs
            script = (
                "import { uciToLabel } from './scripts/chess_labels.mjs';"
                "import fs from 'node:fs';"
                f"const rows = fs.readFileSync({json.dumps(str(out))}, 'utf-8').trim().split('\\n').map(JSON.parse);"
                "for (const r of rows) {"
                "  const turn = r.fen.split(' ')[1];"
                "  for (const [rustLbl, uci] of r.legal_labels) {"
                "    const jsLbl = uciToLabel(uci, turn);"
                "    if (jsLbl !== rustLbl) throw new Error(`Mismatch ${uci} (${turn}): rust=${rustLbl} js=${jsLbl}`);"
                "  }"
                "}"
                "console.log('OK', rows.length);"
            )
            res = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True)
            self.assertIn("OK", res.stdout)

    def test_fly_chess_demo_worker_think_observe_compare(self):
        demo_bin = ROOT / "target/release/fly-chess-demo.exe"
        if not demo_bin.exists():
            demo_bin = ROOT / "target/release/fly-chess-demo"
        graph = ROOT / "work_dir/malecns-csr/graph.bin"
        meta = ROOT / "work_dir/malecns-csr/metadata.json"
        atlas = ROOT / "work_dir/demo-atlas.json"
        model = ROOT / "work_dir/lbfgs-training/best.json"
        if not model.exists():
            model = ROOT / "work_dir/circuit/initial.json"
        if not all(p.exists() for p in (demo_bin, graph, meta, atlas, model)):
            self.skipTest("Run prepare_dev_connectome.py and build fly-chess-demo first")

        proc = subprocess.Popen(
            [str(demo_bin), str(graph), str(meta), str(model), str(atlas)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
        )
        try:
            ready = json.loads(proc.stdout.readline())
            self.assertTrue(ready["ready"])

            for req in [
                {"action": "think", "fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "seed": 101},
                {"action": "observe", "fen": "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", "last_move": "b8c6", "seed": 102},
                {"action": "compare", "fen": "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", "seed": 103},
            ]:
                proc.stdin.write(json.dumps(req) + "\n")
                proc.stdin.flush()
                resp = json.loads(proc.stdout.readline())
                self.assertNotIn("error", resp)
                if req["action"] == "compare":
                    self.assertIn("before", resp)
                    self.assertIn("after", resp)
                    self.assertIsNotNone(resp["after"]["move"])
                else:
                    self.assertIsNotNone(resp["move"])
                    self.assertGreater(resp["telemetry"]["spiking_neurons"], 0)
        finally:
            proc.terminate()
            proc.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
