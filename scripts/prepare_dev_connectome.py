"""Generate a deterministic, clearly-labeled synthetic Mushroom Body connectome
('synthetic-mb-dev') in the exact FLYCSR01 format for fast local testing and CI
when the 1.11 GB MaleCNS v1.0 dataset has not been downloaded.

This is strictly a development/testing substitute and is NEVER labeled as MaleCNS v1.0.
For full biological MaleCNS v1.0, run:
  uv run python scripts/download_data.py
  uv run python scripts/prepare_graph.py
  uv run python scripts/prepare_circuit.py
"""
import argparse
import json
import struct
from pathlib import Path
import numpy as np

from runtime import ROOT, digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=ROOT)
    parser.add_argument("--kc-count", type=int, default=1200)
    parser.add_argument("--mbon-count", type=int, default=48)
    parser.add_argument("--dan-count", type=int, default=24)
    parser.add_argument("--interneuron-count", type=int, default=200)
    parser.add_argument("--seed", type=int, default=2026)
    args = parser.parse_args()

    rng = np.random.default_rng(args.seed)
    n_kc = args.kc_count
    n_inter = args.interneuron_count
    n_mbon = args.mbon_count
    n_dan = args.dan_count
    n_total = n_kc + n_inter + n_mbon + n_dan

    kc_idx = list(range(0, n_kc))
    inter_idx = list(range(n_kc, n_kc + n_inter))
    mbon_idx = list(range(n_kc + n_inter, n_kc + n_inter + n_mbon))
    dan_idx = list(range(n_kc + n_inter + n_mbon, n_total))

    # Build directed sparse edges (pre -> post, signed contact count)
    edge_pairs = []
    # 1) Excitatory KC -> MBON synapses (each KC connects to ~10 MBONs)
    for pre in kc_idx:
        targets = rng.choice(mbon_idx, size=min(10, n_mbon), replace=False)
        for post in targets:
            edge_pairs.append((pre, int(post), int(rng.integers(2, 16))))
        # Sparse KC -> interneuron excitation
        itargets = rng.choice(inter_idx, size=min(3, n_inter), replace=False)
        for post in itargets:
            edge_pairs.append((pre, int(post), int(rng.integers(1, 8))))

    # 2) Interneuron -> MBON (half excitatory, half inhibitory GABA-like)
    for idx_pos, pre in enumerate(inter_idx):
        sign = 1 if idx_pos % 2 == 0 else -1
        targets = rng.choice(mbon_idx, size=min(6, n_mbon), replace=False)
        for post in targets:
            edge_pairs.append((pre, int(post), sign * int(rng.integers(2, 10))))

    # 3) DAN -> MBON targeting edges (each DAN targets 3..5 MBONs)
    dan_channels = []
    mbon_slot = {node: i for i, node in enumerate(mbon_idx)}
    for pre in dan_idx:
        k = int(rng.integers(3, min(6, n_mbon) + 1))
        targets = rng.choice(mbon_idx, size=k, replace=False)
        raw_t = []
        for post in targets:
            w = int(rng.integers(3, 18))
            edge_pairs.append((pre, int(post), w))
            raw_t.append((mbon_slot[int(post)], w))
        total_w = sum(w for _, w in raw_t)
        dan_channels.append({"neuron": pre, "targets": [(g, w / total_w) for g, w in raw_t]})

    # Sort lexicographically by (pre, post) and deduplicate
    edge_pairs.sort(key=lambda x: (x[0], x[1]))
    dedup_pre, dedup_post, dedup_w = [], [], []
    last = None
    for pre, post, w in edge_pairs:
        if (pre, post) == last:
            continue
        last = (pre, post)
        dedup_pre.append(pre)
        dedup_post.append(post)
        dedup_w.append(w)

    ids = np.arange(100000, 100000 + n_total, dtype="<u8")
    pre_arr = np.array(dedup_pre, dtype="<u4")
    post_arr = np.array(dedup_post, dtype="<u4")
    w_arr = np.array(dedup_w, dtype="<i4")
    counts = np.bincount(pre_arr, minlength=n_total).astype("<u8")
    offsets = np.concatenate((np.array([0], dtype="<u8"), np.cumsum(counts, dtype="<u8")))

    csr_dir = args.data_root / "work_dir/malecns-csr"
    csr_dir.mkdir(parents=True, exist_ok=True)
    graph_path = csr_dir / "graph.bin"
    with graph_path.open("wb") as f:
        f.write(b"FLYCSR01" + struct.pack("<QQ", n_total, len(post_arr)))
        for arr in (ids, offsets, post_arr, w_arr):
            f.write(arr.tobytes())

    metadata = {
        "format": "FLYCSR01",
        "dataset": "synthetic-mb-dev",
        "note": "Synthetic Mushroom Body connectome for fast local testing/CI. Not biological MaleCNS v1.0.",
        "neurons": n_total,
        "edges": int(len(post_arr)),
        "contacts": int(np.abs(w_arr).sum()),
        "graph_sha256": digest(graph_path),
        "graph_bytes": graph_path.stat().st_size,
        "input_pool": kc_idx,
        "outputs": mbon_idx,
    }
    (csr_dir / "metadata.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")

    # Build L-BFGS-B circuit (mbon-input-v1: all excitatory edges into MBON)
    lbfgs_edges = np.flatnonzero(np.isin(post_arr, mbon_idx) & (w_arr > 0))
    lbfgs_pres = np.searchsorted(offsets, lbfgs_edges, side="right") - 1
    lbfgs_model = {
        "version": "mbon-input-v1",
        "kc": kc_idx,
        "sources": np.unique(lbfgs_pres).tolist(),
        "mbon": mbon_idx,
        "edges": lbfgs_edges.tolist(),
        "pres": lbfgs_pres.tolist(),
        "groups": [mbon_slot[int(post_arr[e])] for e in lbfgs_edges],
        "gains": [1.0] * len(lbfgs_edges),
        "samples": 0,
        "updates": 0,
        "code_seed": 73,
        "steps": 400,
        "time_bins": 4,
        "categorical_input": True,
        "kc_input": True,
        "kc_replicas": 8,
        "structured_code": True,
    }
    lbfgs_dir = args.data_root / "work_dir/circuit"
    lbfgs_dir.mkdir(parents=True, exist_ok=True)
    (lbfgs_dir / "initial.json").write_text(json.dumps(lbfgs_model, separators=(",", ":")), encoding="utf-8")

    # Build Dopamine circuit (kc-mbon-v2: KC -> MBON excitatory edges + DAN channels)
    kc_set = set(kc_idx)
    d_edges, d_pres, d_groups = [], [], []
    for e in lbfgs_edges:
        p = int(np.searchsorted(offsets, e, side="right") - 1)
        if p in kc_set:
            d_edges.append(int(e))
            d_pres.append(p)
            d_groups.append(mbon_slot[int(post_arr[e])])
    dopamine_model = {
        "version": "kc-mbon-v2",
        "kc": kc_idx,
        "mbon": mbon_idx,
        "edges": d_edges,
        "pres": d_pres,
        "groups": d_groups,
        "gains": [1.0] * len(d_edges),
        "samples": 0,
        "updates": 0,
        "code_seed": 73,
        "steps": 400,
        "time_bins": 4,
        "categorical_input": True,
        "kc_input": True,
        "kc_replicas": 8,
        "structured_code": True,
    }
    dopa_dir = args.data_root / "work_dir/dopamine-circuit"
    dopa_dir.mkdir(parents=True, exist_ok=True)
    (dopa_dir / "initial.json").write_text(json.dumps(dopamine_model, separators=(",", ":")), encoding="utf-8")
    (dopa_dir / "channels.json").write_text(json.dumps(dan_channels, separators=(",", ":")), encoding="utf-8")

    # Build synthetic 3D Mushroom Body soma atlas for BrainCanvas visualization
    nodes = []
    for i in range(n_total):
        if i < n_kc:
            # Bilateral calyx clusters
            side = -1.0 if i % 2 == 0 else 1.0
            theta = rng.uniform(0, 2 * np.pi)
            phi = rng.uniform(0, np.pi)
            r = rng.uniform(0.12, 0.34)
            x = side * 0.48 + r * np.sin(phi) * np.cos(theta)
            y = -0.22 + r * np.cos(phi) * 0.8
            z = r * np.sin(phi) * np.sin(theta)
            group = "kc"
        elif i < n_kc + n_inter:
            x = rng.normal(0.0, 0.38)
            y = rng.normal(0.05, 0.28)
            z = rng.normal(0.0, 0.25)
            group = "other"
        elif i < n_kc + n_inter + n_mbon:
            # Medial/vertical lobe MBONs
            side = -1.0 if i % 2 == 0 else 1.0
            x = side * rng.uniform(0.08, 0.30)
            y = rng.uniform(-0.08, 0.28)
            z = rng.uniform(-0.18, 0.18)
            group = "mbon"
        else:
            x = rng.normal(0.0, 0.24)
            y = rng.uniform(0.18, 0.42)
            z = rng.normal(0.0, 0.16)
            group = "other"
        nodes.append({
            "index": i,
            "id": str(int(ids[i])),
            "p": [round(float(x), 5), round(float(y), 5), round(float(z), 5)],
            "group": group,
        })

    atlas = {
        "nodes": nodes,
        "total_neurons": n_total,
        "source": "synthetic-mb-dev",
        "geometry": "Synthetic Mushroom Body layout for local testing (use MaleCNS v1.0 for biological somata)",
        "attribution": "Synthetic dev connectome (replace with FlyEM / MaleCNS v1.0 CC BY 4.0 via download_data.py)",
    }
    atlas_path = args.data_root / "work_dir/demo-atlas.json"
    atlas_path.write_text(json.dumps(atlas), encoding="utf-8")

    print(json.dumps({
        "dataset": "synthetic-mb-dev",
        "neurons": n_total,
        "edges": int(len(post_arr)),
        "lbfgs_plastic_edges": len(lbfgs_edges),
        "dopamine_plastic_edges": len(d_edges),
        "dan_channels": len(dan_channels),
        "atlas_nodes": len(nodes),
    }, indent=2))


if __name__ == "__main__":
    main()
