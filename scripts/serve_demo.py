"""Serve the Fly Chess game backend and keep one MaleCNS Rust spiking worker resident.

Endpoints consumed by the web UI (web-app/, proxied as /api/fly/*):
  GET  /api/info   - Connectome / loaded-model metadata
  GET  /api/atlas  - Soma coordinates (MaleCNS v1.0 or synthetic-mb-dev) for the brain view
  POST /api/think  - Run the spiking circuit on a chess FEN and return its move + recorded activity

Stockfish is NOT used here. Teacher-data generation, training and evaluation are separate
CLI commands (scripts/prepare_teacher.mjs, train_lbfgs.py, train.py, evaluate.py).
"""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import threading

from demo_atlas import build_atlas
from runtime import ROOT, build_binary

MAX_BODY = 64 * 1024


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
    try:
        ready = json.loads(worker.stdout.readline())
        if not ready.get("ready"):
            raise RuntimeError("Native worker failed to initialize")
        lock = threading.Lock()

        def call_worker(payload):
            with lock:
                worker.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
                worker.stdin.flush()
                line = worker.stdout.readline()
                if not line:
                    raise RuntimeError("The Rust worker stopped. Restart the server.")
                return json.loads(line)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *a):  # keep the console readable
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
                        info.update(dataset=metadata.get("dataset", "unknown"), model=args.model.name)
                        self._send(200, info)
                    else:
                        self._send(404, {"error": f"Not found: {self.path}"})
                except Exception as exc:  # noqa: BLE001 - reported to the client
                    self._send(500, {"error": str(exc)})

            def do_POST(self):
                if self.path != "/api/think":
                    self._send(404, {"error": f"Not found: {self.path}"})
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    if not 0 < length <= MAX_BODY:
                        raise ValueError("Request body empty or too large")
                    body = json.loads(self.rfile.read(length))
                    resp = call_worker({
                        "action": "think",
                        "fen": str(body.get("fen", "startpos")),
                        "last_move": body.get("last_move"),
                        "seed": int(body.get("seed", 101)),
                        "request_id": body.get("request_id"),
                    })
                    self._send(400 if "error" in resp else 200, resp)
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
        worker.terminate()
        worker.wait(timeout=10)


if __name__ == "__main__":
    main()
