"""Python integration tests for Fly Chess:
1. Rust export-policy-labels <-> Node.js chess_labels.mjs exact equivalence.
2. Rust fly-chess-demo worker: move == top SNN candidate, telemetry internally consistent,
   deterministic for identical input (activity is recorded simulation, not decoration),
   and different for different positions.
3. HTTP backend (serve_demo.py) /api/think round-trip incl. request_id echo
   (needs local sockets; skipped when the environment forbids them).
4. No chess engine is referenced by the play path (worker, server, web UI).
"""
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
EXE = ".exe" if sys.platform == "win32" else ""
GRAPH = ROOT / "work_dir/malecns-csr/graph.bin"
META = ROOT / "work_dir/malecns-csr/metadata.json"
ATLAS = ROOT / "work_dir/demo-atlas.json"
START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
ITALIAN = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"


def model_path():
    for p in (ROOT / "work_dir/lbfgs-training/best.json", ROOT / "work_dir/circuit/initial.json"):
        if p.exists():
            return p
    return None


class Worker:
    def __init__(self, model):
        self.proc = subprocess.Popen(
            [str(ROOT / f"target/release/fly-chess-demo{EXE}"), str(GRAPH), str(META), str(model), str(ATLAS)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
        )
        self.ready = json.loads(self.proc.stdout.readline())

    def ask(self, req):
        self.proc.stdin.write(json.dumps(req) + "\n")
        self.proc.stdin.flush()
        return json.loads(self.proc.stdout.readline())

    def close(self):
        self.proc.stdin.close()
        self.proc.stdout.close()
        self.proc.terminate()
        self.proc.wait(timeout=5)


class FlyChessIntegrationTests(unittest.TestCase):
    def test_teacher_manifest_and_game_separation(self):
        teacher_dir = ROOT / "work_dir/teacher"
        if not (teacher_dir / "manifest.json").exists():
            self.skipTest("Run scripts/prepare_teacher.mjs first")
        manifest = json.loads((teacher_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertIn("Stockfish 19", manifest["teacher_name"])
        self.assertEqual(manifest["move_label_space"], 1880)
        self.assertTrue(set(manifest["train_games"]).isdisjoint(manifest["validation_games"]))
        for line in (teacher_dir / "teacher.jsonl").read_text(encoding="utf-8").splitlines():
            if line.strip():
                row = json.loads(line)
                self.assertAlmostEqual(sum(p for _, p in row["teacher_policy"]), 1.0, places=5)
                self.assertIn(row["best_move"], row["legal_moves"])

    def test_rust_and_js_move_labels_match_exactly(self):
        exporter = ROOT / f"target/release/export-policy-labels{EXE}"
        if not exporter.exists():
            self.skipTest("Build export-policy-labels first")
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "labels.jsonl"
            subprocess.run([str(exporter), str(ROOT / "tests/positions_chess.jsonl"), str(out)], check=True)
            script = (
                "import { uciToLabel } from './scripts/chess_labels.mjs';"
                "import fs from 'node:fs';"
                f"const rows = fs.readFileSync({json.dumps(str(out))}, 'utf-8').trim().split('\\n').map(JSON.parse);"
                "for (const r of rows) { const turn = r.fen.split(' ')[1];"
                "  for (const [rustLbl, uci] of r.legal_labels) { const js = uciToLabel(uci, turn);"
                "    if (js !== rustLbl) throw new Error(`Mismatch ${uci} (${turn}): rust=${rustLbl} js=${js}`); } }"
                "console.log('OK', rows.length);"
            )
            res = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True)
            self.assertIn("OK", res.stdout)

    def _worker_or_skip(self):
        model = model_path()
        if not all(p.exists() for p in (ROOT / f"target/release/fly-chess-demo{EXE}", GRAPH, META, ATLAS)) or model is None:
            self.skipTest("Run prepare_dev_connectome.py and build fly-chess-demo first")
        return Worker(model)

    def test_think_telemetry_is_consistent_and_drives_the_move(self):
        w = self._worker_or_skip()
        try:
            self.assertTrue(w.ready["ready"])
            r = w.ask({"action": "think", "fen": ITALIAN, "last_move": "f1c4", "seed": 106, "request_id": "9:5"})
            self.assertNotIn("error", r)
            self.assertEqual(r["request_id"], "9:5")
            t = r["telemetry"]
            # The executed move is exactly the top-ranked SNN readout.
            self.assertEqual(r["move"], t["candidates"][0]["move"])
            self.assertEqual(r["decision_basis"], t["decision_basis"])
            bins = t["time_bins"]
            self.assertEqual(len(t["brain_activity"]), bins)
            # Per-bin totals add up to the whole-window totals (observation_start = 0).
            self.assertEqual(t["observation_start_ms"], 0)
            self.assertEqual(sum(t["kc_bin_spikes"]), t["kc_spikes"])
            self.assertEqual(sum(t["mbon_bin_spikes"]), t["output_spikes"])
            self.assertEqual(sum(t["population_activity"]), t["total_spikes"])
            self.assertEqual(sum(t["mbon_counts"]), t["output_spikes"])
            self.assertEqual(len(t["mbon_drive"]), len(t["mbon_counts"]) * bins)
            self.assertGreater(t["kc_spikes"], 0)
            # The atlas-ordered activity drawn by the UI equals the worker's per-group counts.
            atlas = json.loads(ATLAS.read_text(encoding="utf-8"))
            if len(atlas["nodes"]) == t["neurons"]:
                for b in range(bins):
                    kc = sum(v for v, n in zip(t["brain_activity"][b], atlas["nodes"]) if n["group"] == "kc")
                    mb = sum(v for v, n in zip(t["brain_activity"][b], atlas["nodes"]) if n["group"] == "mbon")
                    dan = sum(v for v, n in zip(t["brain_activity"][b], atlas["nodes"]) if n["group"] == "dan")
                    self.assertEqual(kc, t["kc_bin_spikes"][b])
                    self.assertEqual(mb, t["mbon_bin_spikes"][b])
                    self.assertEqual(dan, t["dan_bin_spikes"][b])
        finally:
            w.close()

    def test_activity_is_deterministic_and_position_dependent(self):
        w = self._worker_or_skip()
        try:
            a = w.ask({"action": "think", "fen": START, "seed": 101, "request_id": "a"})
            b = w.ask({"action": "think", "fen": START, "seed": 101, "request_id": "b"})
            c = w.ask({"action": "think", "fen": ITALIAN, "seed": 101, "request_id": "c"})
            self.assertEqual(a["telemetry"]["brain_activity"], b["telemetry"]["brain_activity"])
            self.assertEqual(a["move"], b["move"])
            self.assertNotEqual(a["telemetry"]["brain_activity"], c["telemetry"]["brain_activity"])
            self.assertNotEqual(a["telemetry"]["active_features"], 0)
        finally:
            w.close()

    def test_compare_neutral_vs_trained(self):
        w = self._worker_or_skip()
        try:
            r = w.ask({"action": "compare", "fen": ITALIAN, "seed": 103})
            self.assertEqual(r["before"]["decision_basis"], "tie_break_lowest_label")
            self.assertIsNotNone(r["after"]["move"])
        finally:
            w.close()

    def test_http_think_round_trip(self):
        if model_path() is None or not GRAPH.exists():
            self.skipTest("Prepare the connectome first")
        try:
            probe = socket.socket()
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
            probe.close()
            socket.create_connection(("127.0.0.1", port), timeout=0.2)
        except PermissionError:
            self.skipTest("Local sockets are forbidden in this environment")
        except OSError:
            pass
        server = subprocess.Popen([sys.executable, "scripts/serve_demo.py", "--port", str(port)], cwd=ROOT,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8")
        try:
            while "Fly Chess backend" not in (server.stdout.readline() or "Fly Chess backend"):
                pass
            body = json.dumps({"fen": START, "seed": 101, "request_id": "1:0"}).encode()
            data = None
            for _ in range(40):
                try:
                    req = urllib.request.Request(f"http://127.0.0.1:{port}/api/think", data=body,
                                                 headers={"Content-Type": "application/json"})
                    with urllib.request.urlopen(req, timeout=30) as resp:
                        data = json.loads(resp.read())
                    break
                except OSError:
                    time.sleep(0.25)
            self.assertIsNotNone(data, "backend unreachable")
            self.assertEqual(data["request_id"], "1:0")
            self.assertEqual(data["move"], data["telemetry"]["candidates"][0]["move"])
            self.assertGreater(data["telemetry"]["spiking_neurons"], 0)

            # Post-move /api/reward: computes scalar reward, injects into DANs, never returns best_move
            rbody = json.dumps({
                "event_id": "1:1:" + data["move"],
                "fen_before": START,
                "move": data["move"],
                "seed": 1101,
            }).encode()
            rreq = urllib.request.Request(f"http://127.0.0.1:{port}/api/reward", data=rbody,
                                          headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(rreq, timeout=30) as resp:
                rdata = json.loads(resp.read())
            self.assertEqual(rdata["event_id"], "1:1:" + data["move"])
            self.assertNotIn("best_move", rdata)
            self.assertNotIn("bestMove", rdata)
            self.assertGreaterEqual(rdata["reward"], 0.0)
            self.assertLessEqual(rdata["reward"], 1.0)
            da = rdata["dopamine"]
            self.assertIn("injected_events", da)
            self.assertIn("dan_spikes", da)
            self.assertIn("receptor_spikes", da)
            self.assertEqual(len(da["da_received_atlas"]), data["telemetry"]["neurons"])
        finally:
            server.terminate()
            server.wait(timeout=10)
            server.stdout.close()

    def test_play_path_never_references_a_chess_engine(self):
        for rel in ("src/bin/fly-chess-demo.rs", "src/plasticity.rs", "src/lif.rs"):
            text = (ROOT / rel).read_text(encoding="utf-8").lower()
            code = "\n".join(l for l in text.splitlines() if not l.strip().startswith(("//", "#", '"""')))
            self.assertNotIn("stockfish", code, rel)
        pkg = json.loads((ROOT / "web-app/package.json").read_text(encoding="utf-8"))
        self.assertNotIn("stockfish", pkg["dependencies"])


if __name__ == "__main__":
    unittest.main()
