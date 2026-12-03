"""Evaluate a Fly Chess circuit on held-out Stockfish 19 Lite validation positions."""
import argparse
import json
from pathlib import Path
import subprocess

from runtime import ROOT, build_binary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-root', type=Path, default=ROOT)
    parser.add_argument('--model', type=Path, required=True)
    parser.add_argument('--teacher-data', type=Path, default=ROOT / 'work_dir/teacher')
    parser.add_argument('--count', type=int, default=0, help='0 = all validation positions')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    manifest = json.loads((args.teacher_data / 'manifest.json').read_text(encoding='utf-8'))
    count = args.count if args.count > 0 else int(manifest['counts']['validation'])
    binary = build_binary('evaluate-circuit')
    graph_dir = args.data_root / 'work_dir/malecns-csr'
    args.output.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([
        str(binary),
        str(graph_dir / 'graph.bin'),
        str(graph_dir / 'metadata.json'),
        str(args.model.resolve()),
        str(args.teacher_data / 'teacher.jsonl'),
        str(count),
        str(args.output.resolve()),
    ], check=True)


if __name__ == '__main__':
    main()
