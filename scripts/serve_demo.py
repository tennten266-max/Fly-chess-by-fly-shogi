"""Serve the Fly Chess game backend and keep one MaleCNS Rust spiking worker resident.

Endpoints consumed by the web UI (web-app/, proxied as /api/fly/*):
  GET  /api/info    - Connectome / loaded-model metadata
  GET  /api/atlas   - Soma coordinates (MaleCNS v1.0 or synthetic-mb-dev) for the brain view
  POST /api/think   - Run the spiking circuit ONLY (NO Stockfish) and return its move + activity
  POST /api/reward  - Post-move ONLY: compute scalar external reward for Fly's already-played move
                      via scripts/reward_teacher.mjs, inject that reward into DANs in the Rust
                      spiking worker, and return both artificial injection and recorded firing.

Role separation:
- /api/think NEVER calls Stockfish. Fly Chess chooses moves purely from MaleCNS.
- /api/reward NEVER returns a best move or recommendation; it only scores the move Fly already
  played and propagates the resulting dopamine signal into the spiking circuit.
"""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import subprocess
import threading

from demo_atlas import build_atlas
from runtime import ROOT, build_binary

MAX_BODY = 64 * 1024
REWARD_PREFIX = "@@REWARD "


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
    parser.add_argument("--model", type=Path, default=None, help="Trained or initial fly circuit JSON")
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

    if args.model is None:
        candidates = [
            args.data_root / "models/fly-chess.json",
            args.data_root / "work_dir/lbfgs-training/best.json",
            args.data_root / "work_dir/dopamine-training/final.json",
            args.data_root / "work_dir/circuit/initial.json",
        ]
        args.model = next((c for c in candidates if c.exists()), None)
        if args.model is None:
            parser.error("No circuit JSON found. Pass --model PATH or run prepare_circuit.py / prepare_dev_connectome.py")
    args.model = args.model.resolve()

    atlas_path = args.data_root / "work_dir/demo-atlas.json"
    if metadata.get("dataset") == "male-cns:v1.0":
        atlas = build_atlas(args.data_root, graph, args.model)
        atlas_path.parent.mkdir(parents=True, exist_ok=True)
        atlas_path.write_text(json.dumps(atlas), encoding="utf-8")
    else:
        if not atlas_path.exists():
            parser.error(f"Atlas missing at {atlas_path}")
        atlas = json.loads(atlas_path.read_text(encoding="utf-8"))

    binary = build_binary("fly-chess-demo")
    worker = subprocess.Popen(
        [str(binary), str(graph), str(metadata_path), str(args.model), str(atlas_path)],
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

        def call_worker(payload):
            with worker_lock:
                worker.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
                worker.stdin.flush()
                line = worker.stdout.readline()
                if not line:
                    raise RuntimeError("The Rust worker stopped. Restart the server.")
                return json.loads(line)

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
                            model=args.model.name,
                            reward_teacher=reward_teacher.info.get("teacher_name"),
                        )
                        self._send(200, info)
                    else:
                        self._send(404, {"error": f"Not found: {self.path}"})
                except Exception as exc:  # noqa: BLE001
                    self._send(500, {"error": str(exc)})

            def do_POST(self):
                if self.path not in ("/api/think", "/api/reward"):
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
                            "request_id": body.get("request_id"),
                        })
                        self._send(400 if "error" in resp else 200, resp)
                        return

                    # Post-move dopamine signal: score Fly's already-played move, then inject into DANs
                    event_id = str(body.get("event_id") or body.get("request_id") or "")
                    fen_before = str(body.get("fen_before") or "")
                    move = str(body.get("move") or "")
                    seed = int(body.get("seed", 101))
                    if not event_id or not fen_before or not move:
                        raise ValueError("event_id, fen_before, and move are required")

                    scored = reward_teacher.evaluate_move(event_id, fen_before, move)
                    reward_val = float(scored["reward"])
                    da_resp = call_worker({
                        "action": "dopamine",
                        "reward": reward_val,
                        "seed": seed,
                        "request_id": event_id,
                    })
                    if "error" in da_resp:
                        self._send(400, da_resp)
                        return
                    self._send(200, {
                        "event_id": event_id,
                        "request_id": event_id,
                        "move": move,
                        "reward": reward_val,
                        "reward_source": scored.get("teacher_name", "Stockfish 19 Lite WASM"),
                        "depth": scored.get("depth"),
                        "temperature_cp": scored.get("temperature_cp"),
                        "dopamine": da_resp["dopamine"],
                    })
                except (ValueError, RuntimeError, OSError) as exc:
                    self._send(400, {"error": str(exc)})

        with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
            print(
                f"Fly Chess backend: http://127.0.0.1:{args.port} — "
                f"{ready['neurons']:,} neurons ({metadata.get('dataset')}), model={args.model.name}",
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
