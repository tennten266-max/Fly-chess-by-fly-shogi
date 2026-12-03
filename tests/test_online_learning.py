"""End-to-end integration tests for Phase G Online Learning & Persistent Atomic Storage.

Verifies:
1. Initial startup loads seed model without modifying it.
2. Per-move dopamine learning actually updates KC->MBON weights (and leaves non-KC edges untouched).
3. Duplicate event_id is ignored (no double learning).
4. Game 1 end applies retroactive update and atomically saves fly_chess_model.json.
5. Full process restart loads Game 1's exact saved weights bit-for-bit.
6. Game 2 builds on top of Game 1's weights (gains_2 != gains_1 != gains_0).
7. Mid-game abort does not mislabel incomplete games as win/loss.
8. Corrupted primary model recovers automatically from .backup.json (never silently resets to seed).
9. Corrupted primary + corrupted backup raises RuntimeError rather than silently wiping learning.
"""
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from serve_demo import resolve_online_model, validate_circuit_dict  # noqa: E402

EXE = ".exe" if sys.platform == "win32" else ""
DEMO_BIN = ROOT / f"target/release/fly-chess-demo{EXE}"
GRAPH = ROOT / "work_dir/malecns-csr/graph.bin"
META = ROOT / "work_dir/malecns-csr/metadata.json"
ATLAS = ROOT / "work_dir/demo-atlas.json"
SEED_MODEL = ROOT / "work_dir/lbfgs-training/best.json"

POSITIONS = [
    ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", None),
    ("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "e7e5"),
    ("r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3", "f1c4"),
    ("r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 5 4", "e1g1"),
]


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def start_worker(model_path: Path, save_path: Path, source_label: str = "test"):
    proc = subprocess.Popen(
        [str(DEMO_BIN), str(GRAPH), str(META), str(model_path), str(ATLAS), str(save_path), source_label, "0"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
    )
    ready = json.loads(proc.stdout.readline())
    assert ready.get("ready"), f"Worker failed to start: {ready}"
    return proc


def ask(proc, payload: dict) -> dict:
    proc.stdin.write(json.dumps(payload) + "\n")
    proc.stdin.flush()
    return json.loads(proc.stdout.readline())


def close_worker(proc):
    if proc.stdin:
        proc.stdin.close()
    if proc.stdout:
        proc.stdout.close()
    proc.terminate()
    proc.wait(timeout=5)


class OnlineLearningPersistenceTests(unittest.TestCase):
    def setUp(self):
        if not all(p.exists() for p in (DEMO_BIN, GRAPH, META, ATLAS, SEED_MODEL)):
            self.skipTest("Build fly-chess-demo and prepare_dev_connectome.py first")

    def test_two_games_with_restart_dedup_abort_and_non_kc_invariance(self):
        seed_sha_before = sha256(SEED_MODEL)
        seed_json = json.loads(SEED_MODEL.read_text(encoding="utf-8"))
        kc_set = set(seed_json["kc"])
        non_kc_indices = [i for i, pre in enumerate(seed_json["pres"]) if pre not in kc_set]
        initial_gains = list(seed_json["gains"])

        with tempfile.TemporaryDirectory() as tmp:
            online_path = Path(tmp) / "fly_chess_model.json"
            resolved, loaded_from, recovered, _ = resolve_online_model(ROOT, SEED_MODEL, online_path)
            self.assertEqual(resolved, online_path)
            self.assertIn("initialized_from:", loaded_from)
            self.assertFalse(recovered)
            self.assertTrue(online_path.exists())

            # --- Process 1: Game 1 ---
            w1 = start_worker(online_path, online_path, loaded_from)
            try:
                # Move 1 of Game 1
                t1 = ask(w1, {"action": "think", "fen": POSITIONS[0][0], "seed": 101, "game_id": 1, "request_id": "1:0"})
                d1 = ask(w1, {
                    "action": "dopamine", "reward": 0.85, "seed": 1101,
                    "game_id": 1, "ply": 1, "move_uci": t1["move"], "request_id": f"1:1:{t1['move']}",
                })
                self.assertTrue(d1["weight_update"]["applied"])
                self.assertGreater(d1["weight_update"]["synapses_changed"], 0)

                # Duplicate event_id MUST NOT double-learn
                d1_dup = ask(w1, {
                    "action": "dopamine", "reward": 0.85, "seed": 1101,
                    "game_id": 1, "ply": 1, "move_uci": t1["move"], "request_id": f"1:1:{t1['move']}",
                })
                self.assertTrue(d1_dup["weight_update"]["skipped_duplicate"])
                self.assertFalse(d1_dup["weight_update"]["applied"])

                # Move 2 of Game 1
                t2 = ask(w1, {"action": "think", "fen": POSITIONS[1][0], "last_move": POSITIONS[1][1], "seed": 102, "game_id": 1, "request_id": "1:2"})
                d2 = ask(w1, {
                    "action": "dopamine", "reward": 0.05, "seed": 1102,
                    "game_id": 1, "ply": 3, "move_uci": t2["move"], "request_id": f"1:3:{t2['move']}",
                })
                self.assertTrue(d2["weight_update"]["applied"])

                # Finish Game 1 -> retroactive win update + Atomic Save
                end1 = ask(w1, {"action": "game_end", "game_id": 1, "outcome": "win", "reason": "checkmate"})
                self.assertTrue(end1["applied"])
                self.assertTrue(end1["save"]["saved"])
                self.assertGreater(end1["synapses_changed"], 0)
                self.assertEqual(end1["online_learning"]["games_completed"], 1)
                self.assertEqual(end1["online_learning"]["fly_moves_total"], 2)

                # Mid-game abort for Game 99 must NOT increment games_completed
                _ = ask(w1, {"action": "think", "fen": POSITIONS[2][0], "seed": 103, "game_id": 99, "request_id": "99:0"})
                ab = ask(w1, {"action": "game_end", "game_id": 99, "outcome": "aborted", "reason": "rematch"})
                self.assertFalse(ab["applied"])
                self.assertEqual(ab["online_learning"]["games_completed"], 1)
            finally:
                close_worker(w1)

            # Verify Game 1 weights persisted to disk, finite, bounded, non-KC untouched
            saved_after_g1 = json.loads(online_path.read_text(encoding="utf-8"))
            validate_circuit_dict(saved_after_g1)
            gains_g1 = saved_after_g1["gains"]
            self.assertNotEqual(gains_g1, initial_gains, "Weights must actually change after Game 1")
            for idx in non_kc_indices:
                self.assertEqual(gains_g1[idx], initial_gains[idx], f"Non-KC edge {idx} must not be modified")
            self.assertEqual(saved_after_g1["online_learning"]["games_completed"], 1)
            self.assertTrue(online_path.with_suffix(".backup.json").exists())

            # --- Process 2 (Full Restart): verify Game 1 weights are reloaded & Game 2 updates further ---
            resolved2, loaded_from2, recovered2, _ = resolve_online_model(ROOT, SEED_MODEL, online_path)
            self.assertEqual(resolved2, online_path)
            self.assertEqual(loaded_from2, "online_model")
            self.assertFalse(recovered2)

            w2 = start_worker(online_path, online_path, loaded_from2)
            try:
                info2 = ask(w2, {"action": "info"})
                self.assertEqual(info2["online_learning"]["games_completed"], 1)

                # Play Game 2 (2 moves + loss)
                t3 = ask(w2, {"action": "think", "fen": POSITIONS[2][0], "last_move": POSITIONS[2][1], "seed": 201, "game_id": 2, "request_id": "2:0"})
                d3 = ask(w2, {
                    "action": "dopamine", "reward": 0.12, "seed": 1201,
                    "game_id": 2, "ply": 1, "move_uci": t3["move"], "request_id": f"2:1:{t3['move']}",
                })
                self.assertTrue(d3["weight_update"]["applied"])

                t4 = ask(w2, {"action": "think", "fen": POSITIONS[3][0], "last_move": POSITIONS[3][1], "seed": 202, "game_id": 2, "request_id": "2:2"})
                d4 = ask(w2, {
                    "action": "dopamine", "reward": 0.90, "seed": 1202,
                    "game_id": 2, "ply": 3, "move_uci": t4["move"], "request_id": f"2:3:{t4['move']}",
                })
                self.assertTrue(d4["weight_update"]["applied"])

                end2 = ask(w2, {"action": "game_end", "game_id": 2, "outcome": "loss", "reason": "checkmate"})
                self.assertTrue(end2["applied"])
                self.assertTrue(end2["save"]["saved"])
                self.assertEqual(end2["online_learning"]["games_completed"], 2)
                self.assertEqual(end2["online_learning"]["fly_moves_total"], 4)
            finally:
                close_worker(w2)

            saved_after_g2 = json.loads(online_path.read_text(encoding="utf-8"))
            validate_circuit_dict(saved_after_g2)
            gains_g2 = saved_after_g2["gains"]
            self.assertNotEqual(gains_g2, gains_g1, "Game 2 must further update Game 1's weights")
            self.assertNotEqual(gains_g2, initial_gains)
            self.assertTrue(all(math.isfinite(g) and 0.05 <= g <= 3.0 for g in gains_g2))
            for idx in non_kc_indices:
                self.assertEqual(gains_g2[idx], initial_gains[idx])

            # Seed model best.json MUST NEVER be modified
            self.assertEqual(sha256(SEED_MODEL), seed_sha_before)

    def test_corrupted_primary_recovers_from_backup_and_never_silently_resets(self):
        with tempfile.TemporaryDirectory() as tmp:
            online_path = Path(tmp) / "fly_chess_model.json"
            backup_path = online_path.with_suffix(".backup.json")
            seed_data = json.loads(SEED_MODEL.read_text(encoding="utf-8"))
            seed_data["online_learning"] = {
                "online_version": "fly-chess-online-v1",
                "source_model": "best.json",
                "source_sha256": "abc",
                "games_completed": 5,
                "fly_moves_total": 42,
                "online_updates": 47,
                "last_saved_at": "2026-12-03T00:00:00Z",
                "params": {"eta_move": 0.05, "eta_outcome": 0.03, "discount_gamma": 0.92, "max_step_delta": 0.05, "target": "KC->MBON"},
            }
            backup_path.write_text(json.dumps(seed_data), encoding="utf-8")
            # Corrupt primary file
            online_path.write_text("{CORRUPTED JSON!!!", encoding="utf-8")

            resolved, loaded_from, recovered, notice = resolve_online_model(ROOT, SEED_MODEL, online_path)
            self.assertEqual(resolved, online_path)
            self.assertEqual(loaded_from, "recovered_backup")
            self.assertTrue(recovered)
            self.assertIsNotNone(notice)
            restored = json.loads(online_path.read_text(encoding="utf-8"))
            self.assertEqual(restored["online_learning"]["games_completed"], 5)

            # Corrupt BOTH primary and backup -> must raise RuntimeError (never silently reset to seed!)
            online_path.write_text("{BROKEN", encoding="utf-8")
            backup_path.write_text("{ALSO BROKEN", encoding="utf-8")
            with self.assertRaises(RuntimeError):
                resolve_online_model(ROOT, SEED_MODEL, online_path)


if __name__ == "__main__":
    unittest.main()
