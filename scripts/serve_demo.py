"""Serve the Fly Chess MaleCNS backend API and keep one Rust spiking worker resident.

Exposes JSON endpoints consumed by the Chess_review-based Next.js UI (web-app/):
  GET  /api/info         - Loaded model & connectome metadata
  GET  /api/atlas        - MaleCNS (or synthetic-mb-dev) soma coordinates for BrainCanvas
  GET  /api/models       - List available model checkpoints in work_dir/ and models/
  POST /api/think        - Run MaleCNS spiking circuit on a chess FEN (no Stockfish used)
  POST /api/observe      - Observe neural activity on any chess FEN
  POST /api/compare      - Compare untrained (gain=1.0) vs trained model on the same FEN
  POST /api/reload       - Switch the active model checkpoint
  POST /api/train/start  - Launch a background teacher / L-BFGS-B / dopamine training job
  GET  /api/train/status - Poll current background training job status & logs
"""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import sys
import threading
import time

from demo_atlas import build_atlas
from runtime import ROOT, build_binary


class TrainingManager:
    def __init__(self, data_root: Path):
        self.data_root = data_root
        self.lock = threading.Lock()
        self.status = "idle"
        self.job_type = None
        self.command = None
        self.started_at = None
        self.finished_at = None
        self.exit_code = None
        self.output_dir = None
        self.logs = []
        self.proc = None

    def start(self, job_type: str, params: dict):
        with self.lock:
            if self.status == "running":
                return {"error": "A training job is already running"}
            stamp = time.strftime("%Y%m%d-%H%M%S")
            if job_type == "teacher":
                depth = int(params.get("depth", 8))
                multipv = int(params.get("multipv", 5))
                temp = float(params.get("temperature", 100.0))
                out_dir = self.data_root / f"work_dir/teacher-{stamp}"
                cmd = [
                    "node", str(ROOT / "scripts/prepare_teacher.mjs"),
                    "--positions", str(params.get("positions", ROOT / "tests/positions_chess.jsonl")),
                    "--output", str(out_dir),
                    "--depth", str(depth),
                    "--multipv", str(multipv),
                    "--temperature", str(temp),
                ]
            elif job_type == "lbfgs":
                maxiter = int(params.get("maxiter", 15))
                teacher_dir = Path(params.get("teacher_data", self.data_root / "work_dir/teacher"))
                out_dir = self.data_root / f"work_dir/lbfgs-{stamp}"
                cmd = [
                    sys.executable, str(ROOT / "scripts/train_lbfgs.py"),
                    "--data-root", str(self.data_root),
                    "--teacher-data", str(teacher_dir),
                    "--output", str(out_dir),
                    "--maxiter", str(maxiter),
                ]
            elif job_type == "dopamine":
                epochs = int(params.get("epochs", 1))
                eta = float(params.get("eta", 0.3))
                teacher_dir = Path(params.get("teacher_data", self.data_root / "work_dir/teacher"))
                out_dir = self.data_root / f"work_dir/dopamine-{stamp}"
                cmd = [
                    sys.executable, str(ROOT / "scripts/train.py"),
                    "--data-root", str(self.data_root),
                    "--teacher-data", str(teacher_dir),
                    "--output", str(out_dir),
                    "--epochs", str(epochs),
                    "--eta", str(eta),
                ]
            else:
                return {"error": f"Unknown job_type: {job_type}"}

            self.status = "running"
            self.job_type = job_type
            self.command = " ".join(cmd)
            self.started_at = time.time()
            self.finished_at = None
            self.exit_code = None
            self.output_dir = str(out_dir)
            self.logs = [f"$ {self.command}"]

            def run():
                try:
                    proc = subprocess.Popen(
                        cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                        text=True, encoding="utf-8", errors="replace", bufsize=1,
                    )
                    self.proc = proc
                    for line in proc.stdout:
                        with self.lock:
                            self.logs.append(line.rstrip())
                            if len(self.logs) > 200:
                                self.logs = self.logs[-200:]
                    rc = proc.wait()
                    with self.lock:
                        self.exit_code = rc
                        self.status = "completed" if rc == 0 else "failed"
                        self.finished_at = time.time()
                        self.proc = None
                except Exception as exc:
                    with self.lock:
                        self.logs.append(f"ERROR: {exc}")
                        self.status = "failed"
                        self.exit_code = -1
                        self.finished_at = time.time()
                        self.proc = None

            threading.Thread(target=run, daemon=True).start()
            return self.snapshot()

    def snapshot(self):
        return {
            "status": self.status,
            "job_type": self.job_type,
            "output_dir": self.output_dir,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "exit_code": self.exit_code,
            "logs": self.logs[-60:],
        }


def list_models(data_root: Path):
    found = []
    search_roots = [data_root / "models", data_root / "work_dir"]
    for base in search_roots:
        if not base.exists():
            continue
        for p in sorted(base.rglob("*.json")):
            if p.name in {"best.json", "final.json", "initial.json", "fly-chess.json"} or p.parent.name == "models":
                try:
                    raw = json.loads(p.read_text(encoding="utf-8"))
                    if not isinstance(raw, dict) or raw.get("version") not in {"mbon-input-v1", "kc-mbon-v2"}:
                        continue
                    gains = raw.get("gains", [])
                    changed = sum(1 for g in gains if g != 1.0)
                    found.append({
                        "path": str(p),
                        "label": str(p.relative_to(data_root)).replace("\\", "/"),
                        "version": raw["version"],
                        "samples": raw.get("samples", 0),
                        "updates": raw.get("updates", 0),
                        "plastic_edges": len(gains),
                        "changed_edges": changed,
                        "is_trained": changed > 0,
                    })
                except Exception:
                    continue
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data-root", type=Path, default=ROOT)
    parser.add_argument("--model", type=Path, default=None, help="Trained or initial fly circuit JSON")
    args = parser.parse_args()
    args.data_root = args.data_root.resolve()

    graph = args.data_root / "work_dir/malecns-csr/graph.bin"
    metadata_path = graph.with_name("metadata.json")
    if not graph.exists() or not metadata_path.exists():
        parser.error("Run scripts/prepare_graph.py (MaleCNS v1.0) or scripts/prepare_dev_connectome.py first")

    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))

    # Auto-select best available model if --model not specified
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
    trainer = TrainingManager(args.data_root)
    active_model = {"path": str(args.model)}

    try:
        ready = json.loads(worker.stdout.readline())
        if not ready.get("ready"):
            raise RuntimeError("Native worker failed to initialize")
        lock = threading.Lock()

        def call_worker(payload: dict):
            with lock:
                worker.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
                worker.stdin.flush()
                line = worker.stdout.readline()
                if not line:
                    raise RuntimeError("The Rust worker stopped. Restart the server.")
                return json.loads(line)

        class Handler(BaseHTTPRequestHandler):
            def _send_json(self, status: int, data):
                raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_OPTIONS(self):
                self._send_json(200, {"ok": True})

            def do_GET(self):
                if self.path == "/api/atlas":
                    self._send_json(200, atlas)
                elif self.path == "/api/info":
                    info = call_worker({"action": "info"})
                    info["dataset"] = metadata.get("dataset", "unknown")
                    info["active_model"] = active_model["path"]
                    self._send_json(200, info)
                elif self.path == "/api/models":
                    self._send_json(200, {"active_model": active_model["path"], "models": list_models(args.data_root)})
                elif self.path == "/api/train/status":
                    with trainer.lock:
                        self._send_json(200, trainer.snapshot())
                else:
                    self._send_json(404, {"error": f"Not found: {self.path}"})

            def do_POST(self):
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    body = json.loads(self.rfile.read(length)) if length > 0 else {}
                    if self.path == "/api/think":
                        resp = call_worker({
                            "action": "think",
                            "fen": body.get("fen", "startpos"),
                            "last_move": body.get("last_move"),
                            "seed": int(body.get("seed", 101)),
                            "allow_neutral_fallback": bool(body.get("allow_neutral_fallback", True)),
                        })
                    elif self.path == "/api/observe":
                        resp = call_worker({
                            "action": "observe",
                            "fen": body.get("fen", "startpos"),
                            "last_move": body.get("last_move"),
                            "seed": int(body.get("seed", 101)),
                            "allow_neutral_fallback": True,
                        })
                    elif self.path == "/api/compare":
                        resp = call_worker({
                            "action": "compare",
                            "fen": body.get("fen", "startpos"),
                            "last_move": body.get("last_move"),
                            "seed": int(body.get("seed", 101)),
                        })
                    elif self.path == "/api/reload":
                        model_path = str(Path(body["model_path"]).resolve())
                        resp = call_worker({"action": "reload", "model_path": model_path})
                        if "error" not in resp:
                            active_model["path"] = model_path
                    elif self.path == "/api/train/start":
                        resp = trainer.start(body.get("job_type", ""), body.get("params", {}))
                    else:
                        self._send_json(404, {"error": f"Not found: {self.path}"})
                        return
                    self._send_json(400 if "error" in resp else 200, resp)
                except Exception as exc:
                    self._send_json(400, {"error": str(exc)})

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
        worker.terminate()
        worker.wait(timeout=10)


if __name__ == "__main__":
    main()
