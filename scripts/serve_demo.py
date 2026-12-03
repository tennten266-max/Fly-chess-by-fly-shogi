"""Serve the Fly Chess game backend with persistent online KC->MBON learning.

Endpoints consumed by the web UI (web-app/, proxied as /api/fly/*):
  GET  /api/info       - Connectome, model, online learning stats, and persistence status
  GET  /api/atlas      - Soma coordinates (MaleCNS v1.0 or synthetic-mb-dev)
  POST /api/think      - Run the spiking circuit ONLY (NO Stockfish) and cache KC eligibility traces
  POST /api/reward     - Post-move ONLY: compute scalar external reward, inject into DANs,
                         and apply per-move online KC->MBON synaptic plasticity
  POST /api/game_end   - Apply discounted game-end outcome update (win/loss/draw) and atomically
                         save the updated model to work_dir/online-learning/fly_chess_model.json
  POST /api/abort_game - Discard incomplete game traces on mid-game rematch without win/loss update

Persistence & Startup Recovery:
- Initial seed models (best.json / final.json) are NEVER overwritten.
- Online weights are stored in work_dir/online-learning/fly_chess_model.json via atomic save
  (write .tmp -> fsync -> read-back verify -> backup previous -> replace).
- On startup, an existing online model is loaded automatically; if corrupted, recovery from
  fly_chess_model.backup.json is attempted and surfaced clearly (never silently reset to initial).
"""
import argparse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
from pathlib import Path
import shutil
import subprocess
import threading

from demo_atlas import build_atlas
from runtime import ROOT, build_binary, digest

MAX_BODY = 64 * 1024
REWARD_PREFIX = "@@REWARD "


def validate_circuit_dict(data: dict) -> None:
    if not isinstance(data, dict):
        raise ValueError("Model JSON is not an object")
    if data.get("version") not in {"mbon-input-v1", "kc-mbon-v2"}:
        raise ValueError(f"Unsupported circuit version: {data.get('version')}")
    gains = data.get("gains")
    edges = data.get("edges")
    if not isinstance(gains, list) or not isinstance(edges, list) or len(gains) == 0 or len(gains) != len(edges):
        raise ValueError("Invalid gains/edges length")
    for g in gains:
        if not isinstance(g, (int, float)) or not math.isfinite(g) or not (0.05 <= g <= 3.0):
            raise ValueError(f"Out-of-bounds or non-finite gain: {g}")


def load_and_validate_json(path: Path) -> dict:
    raw = json.loads(path.read_text(encoding="utf-8"))
    validate_circuit_dict(raw)
    return raw


def atomic_write_circuit(data: dict, target: Path) -> None:
    validate_circuit_dict(data)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".json.tmp")
    backup = target.with_suffix(".backup.json")
    payload = json.dumps(data, separators=(",", ":")).encode("utf-8")
    with tmp.open("wb") as f:
        f.write(payload)
        f.flush()
    # Read-back verification before replacing
    load_and_validate_json(tmp)
    if target.exists():
        shutil.copy2(target, backup)
    tmp.replace(target)


def resolve_online_model(data_root: Path, seed_override: Path | None, online_model_path: Path):
    """Startup model resolution with backup recovery; never silently discards learned weights."""
    backup_path = online_model_path.with_suffix(".backup.json")
    if online_model_path.exists():
        try:
            load_and_validate_json(online_model_path)
            return online_model_path, "online_model", False, None
        except Exception as primary_err:
            # Never silently reset to seed model! Attempt recovery from backup.
            if backup_path.exists():
                try:
                    backup_data = load_and_validate_json(backup_path)
                    atomic_write_circuit(backup_data, online_model_path)
                    msg = f"オンラインモデル破損 ({primary_err}) のためバックアップから復旧しました"
                    print(f"[RECOVERY] {msg}", flush=True)
                    return online_model_path, "recovered_backup", True, msg
                except Exception as backup_err:
                    raise RuntimeError(
                        f"オンラインモデル ({online_model_path}) とバックアップ ({backup_path}) の両方が破損しています: "
                        f"primary={primary_err}; backup={backup_err}"
                    ) from backup_err
            raise RuntimeError(
                f"オンラインモデル ({online_model_path}) の読み込みに失敗し、バックアップも見つかりません: {primary_err}"
            ) from primary_err

    # First run: initialize from seed model without modifying the seed file
    if seed_override is not None:
        seed_path = seed_override.resolve()
    else:
        candidates = [
            data_root / "models/fly-chess.json",
            data_root / "work_dir/lbfgs-training/best.json",
            data_root / "work_dir/dopamine-training/final.json",
            data_root / "work_dir/circuit/initial.json",
        ]
        seed_path = next((c.resolve() for c in candidates if c.exists()), None)
        if seed_path is None:
            raise FileNotFoundError("No initial circuit JSON found. Pass --model PATH or run prepare_dev_connectome.py")

    seed_data = load_and_validate_json(seed_path)
    seed_sha = digest(seed_path)
    try:
        rel_label = str(seed_path.relative_to(data_root)).replace("\\", "/")
    except ValueError:
        rel_label = str(seed_path)

    if not seed_data.get("online_learning"):
        seed_data["online_learning"] = {
            "online_version": "fly-chess-online-v1",
            "source_model": rel_label,
            "source_sha256": seed_sha,
            "games_completed": 0,
            "fly_moves_total": 0,
            "online_updates": 0,
            "last_saved_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "params": {
                "eta_move": 0.05,
                "eta_outcome": 0.03,
                "discount_gamma": 0.92,
                "max_step_delta": 0.05,
                "target": "KC->MBON",
            },
        }
    atomic_write_circuit(seed_data, online_model_path)
    return online_model_path, f"initialized_from:{rel_label}", False, None


class RewardTeacherProcess:
    """Persistent Stockfish 19 Lite post-move scalar reward process."""

    def __init__(self, depth: int = 8, multipv: int = 5, temperature: float = 100.0):
        node = shutil.which("node") or "node"
        script = ROOT / "scripts/reward_teacher.mjs"
        self.proc = subprocess.Popen(
            [
                node, str(script),
                "--depth", str(depth),
                "--multipv", str(multipv),
                "--temperature", str(temperature),
            ],
            cwd=ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self.lock = threading.Lock()
        ready = self._read_reply()
        if not ready.get("ready"):
            raise RuntimeError(f"Reward teacher failed to start: {ready}")
        self.info = ready

    def _read_reply(self):
        while True:
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError("Reward teacher process stopped unexpectedly")
            if line.startswith(REWARD_PREFIX):
                return json.loads(line[len(REWARD_PREFIX):])

    def evaluate_move(self, event_id: str, fen_before: str, move: str):
        with self.lock:
            payload = json.dumps({"id": event_id, "fen": fen_before, "move": move}, ensure_ascii=False)
            self.proc.stdin.write(payload + "\n")
            self.proc.stdin.flush()
            resp = self._read_reply()
            if "error" in resp:
                raise ValueError(resp["error"])
            return resp

    def close(self):
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
        except OSError:
            pass
        self.proc.terminate()
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data-root", type=Path, default=ROOT)
    parser.add_argument("--model", type=Path, default=None, help="Initial seed circuit JSON (used only when online model does not exist)")
    parser.add_argument("--online-model", type=Path, default=None, help="Persistent online-learning model path")
    parser.add_argument("--reward-depth", type=int, default=8)
    parser.add_argument("--reward-multipv", type=int, default=5)
    parser.add_argument("--reward-temperature", type=float, default=100.0)
    args = parser.parse_args()
    args.data_root = args.data_root.resolve()

    graph = args.data_root / "work_dir/malecns-csr/graph.bin"
    metadata_path = graph.with_name("metadata.json")
    if not graph.exists() or not metadata_path.exists():
        parser.error("Run scripts/prepare_graph.py (MaleCNS v1.0) or scripts/prepare_dev_connectome.py first")
    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))

    online_model_path = (
        args.online_model.resolve()
        if args.online_model is not None
        else (args.data_root / "work_dir/online-learning/fly_chess_model.json").resolve()
    )
    active_model_path, loaded_from, recovered_from_backup, recovery_notice = resolve_online_model(
        args.data_root, args.model, online_model_path
    )
    log_path = online_model_path.parent / "learning_log.jsonl"

    atlas_path = args.data_root / "work_dir/demo-atlas.json"
    if metadata.get("dataset") == "male-cns:v1.0":
        atlas = build_atlas(args.data_root, graph, active_model_path)
        atlas_path.parent.mkdir(parents=True, exist_ok=True)
        atlas_path.write_text(json.dumps(atlas), encoding="utf-8")
    else:
        if not atlas_path.exists():
            parser.error(f"Atlas missing at {atlas_path}")
        atlas = json.loads(atlas_path.read_text(encoding="utf-8"))

    binary = build_binary("fly-chess-demo")
    worker = subprocess.Popen(
        [
            str(binary),
            str(graph),
            str(metadata_path),
            str(active_model_path),
            str(atlas_path),
            str(online_model_path),
            loaded_from,
            "1" if recovered_from_backup else "0",
        ],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8", bufsize=1,
    )
    reward_teacher = RewardTeacherProcess(
        depth=args.reward_depth,
        multipv=args.reward_multipv,
        temperature=args.reward_temperature,
    )
    try:
        ready = json.loads(worker.stdout.readline())
        if not ready.get("ready"):
            raise RuntimeError("Native worker failed to initialize")
        worker_lock = threading.Lock()

        def append_log(entry: dict):
            log_path.parent.mkdir(parents=True, exist_ok=True)
            row = {"timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), **entry}
            with log_path.open("a", encoding="utf-8", newline="\n") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")

        def call_worker(payload):
            with worker_lock:
                worker.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
                worker.stdin.flush()
                line = worker.stdout.readline()
                if not line:
                    raise RuntimeError("The Rust worker stopped. Restart the server.")
                return json.loads(line)

        try:
            rel_online = str(online_model_path.relative_to(args.data_root)).replace("\\", "/")
        except ValueError:
            rel_online = str(online_model_path)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *a):
                pass

            def _send(self, status, data):
                raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                try:
                    if self.path == "/api/atlas":
                        self._send(200, atlas)
                    elif self.path == "/api/info":
                        info = call_worker({"action": "info"})
                        info.update(
                            dataset=metadata.get("dataset", "unknown"),
                            model=rel_online,
                            loaded_from=loaded_from,
                            recovered_from_backup=recovered_from_backup,
                            recovery_notice=recovery_notice,
                            reward_teacher=reward_teacher.info.get("teacher_name"),
                        )
                        self._send(200, info)
                    else:
                        self._send(404, {"error": f"Not found: {self.path}"})
                except Exception as exc:  # noqa: BLE001
                    self._send(500, {"error": str(exc)})

            def do_POST(self):
                if self.path not in ("/api/think", "/api/reward", "/api/game_end", "/api/abort_game"):
                    self._send(404, {"error": f"Not found: {self.path}"})
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    if not 0 < length <= MAX_BODY:
                        raise ValueError("Request body empty or too large")
                    body = json.loads(self.rfile.read(length))
                    if self.path == "/api/think":
                        resp = call_worker({
                            "action": "think",
                            "fen": str(body.get("fen", "startpos")),
                            "last_move": body.get("last_move"),
                            "seed": int(body.get("seed", 101)),
                            "game_id": body.get("game_id"),
                            "request_id": body.get("request_id"),
                        })
                        self._send(400 if "error" in resp else 200, resp)
                        return

                    if self.path == "/api/reward":
                        event_id = str(body.get("event_id") or body.get("request_id") or "")
                        fen_before = str(body.get("fen_before") or "")
                        move = str(body.get("move") or "")
                        seed = int(body.get("seed", 101))
                        game_id = body.get("game_id")
                        ply = body.get("ply")
                        if not event_id or not fen_before or not move:
                            raise ValueError("event_id, fen_before, and move are required")

                        scored = reward_teacher.evaluate_move(event_id, fen_before, move)
                        reward_val = float(scored["reward"])
                        da_resp = call_worker({
                            "action": "dopamine",
                            "reward": reward_val,
                            "seed": seed,
                            "game_id": game_id,
                            "ply": ply,
                            "move_uci": move,
                            "request_id": event_id,
                        })
                        if "error" in da_resp:
                            self._send(400, da_resp)
                            return
                        wu = da_resp.get("weight_update", {})
                        if wu.get("applied"):
                            append_log({
                                "type": "move_update",
                                "event_id": event_id,
                                "game_id": game_id,
                                "ply": ply,
                                "move": move,
                                "reward": reward_val,
                                "rpe": wu.get("rpe"),
                                "synapses_changed": wu.get("synapses_changed"),
                                "mean_abs_delta": wu.get("mean_abs_delta"),
                                "max_abs_delta": wu.get("max_abs_delta"),
                            })
                        self._send(200, {
                            "event_id": event_id,
                            "request_id": event_id,
                            "move": move,
                            "reward": reward_val,
                            "reward_source": scored.get("teacher_name", "Stockfish 19 Lite WASM"),
                            "depth": scored.get("depth"),
                            "temperature_cp": scored.get("temperature_cp"),
                            "dopamine": da_resp["dopamine"],
                            "weight_update": wu,
                            "gain_stats": da_resp.get("gain_stats"),
                            "online_learning": da_resp.get("online_learning"),
                        })
                        return

                    if self.path == "/api/game_end":
                        game_id = body.get("game_id")
                        outcome = str(body.get("outcome") or "")
                        reason = str(body.get("reason") or "unknown")
                        if game_id is None or outcome not in {"win", "loss", "draw", "aborted"}:
                            raise ValueError("Valid game_id and outcome (win|loss|draw|aborted) are required")
                        resp = call_worker({
                            "action": "game_end",
                            "game_id": int(game_id),
                            "outcome": outcome,
                            "reason": reason,
                        })
                        if "error" in resp:
                            self._send(400, resp)
                            return
                        append_log({
                            "type": "game_end",
                            "game_id": game_id,
                            "outcome": outcome,
                            "reason": reason,
                            "fly_moves_in_game": resp.get("fly_moves_in_game"),
                            "synapses_changed": resp.get("synapses_changed"),
                            "mean_abs_delta": resp.get("mean_abs_delta"),
                            "max_abs_delta": resp.get("max_abs_delta"),
                            "saved": resp.get("save", {}).get("saved", False),
                        })
                        self._send(200, resp)
                        return

                    # /api/abort_game
                    resp = call_worker({"action": "abort_game", "game_id": body.get("game_id")})
                    self._send(400 if "error" in resp else 200, resp)
                except (ValueError, RuntimeError, OSError) as exc:
                    self._send(400, {"error": str(exc)})

        with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
            print(
                f"Fly Chess backend: http://127.0.0.1:{args.port} — "
                f"{ready['neurons']:,} neurons ({metadata.get('dataset')}), "
                f"online_model={rel_online} ({loaded_from})",
                flush=True,
            )
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
    finally:
        reward_teacher.close()
        worker.terminate()
        worker.wait(timeout=10)


if __name__ == "__main__":
    main()
