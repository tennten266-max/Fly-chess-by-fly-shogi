# Third-Party Licenses & Provenance

Fly Chess is licensed under **GPL-3.0-only** (see `LICENSE`), derived from **Fly Shogi** (`nyoki-mtl/fly-shogi`, GPL-3.0-only). Every bundled and referenced component is audited below for GPL-3.0-only compatibility.

## Upstream & First-Party Projects

| Project | Author / Source | License | Role |
|---|---|---|---|
| Fly Shogi (Fly Meijin) | nyoki-mtl — https://github.com/nyoki-mtl/fly-shogi | GPL-3.0-only | Base repository: MaleCNS CSR graph, LIF simulator (`src/lif.rs`), dopamine plasticity (`src/dopamine.rs`), circuit/L-BFGS-B/dopamine trainers, brain visualization (`web/brain.js`) |
| Chess_review | tennten266-max — https://github.com/tennten266-max/Chess_review | GPL-3.0-or-later | Chess board UI (`Board.tsx`, `Board.module.css`), `ReviewApp`, `MoveList`, `PlayerBar`, `EvalBar`, `EvalGraph`, `EngineLines`, `CoachPanel`, procedural Web Audio synth, PGN/game-tree logic |

## Biological Data

| Dataset | Source | License | Notes |
|---|---|---|---|
| MaleCNS v1.0 | FlyEM / Janelia / Cambridge / MRC LMB / Google Research — https://male-cns.janelia.org/ | CC BY 4.0 | Downloaded separately via `scripts/download_data.py`; not committed to Git. See `docs/attribution.md`. |

## Teacher Engine

| Component | Version | Source | License |
|---|---|---|---|
| Stockfish 19 | 19 | https://github.com/official-stockfish/Stockfish | GPL-3.0 |
| stockfish.js (Lite Single-Threaded WASM) | 19.0.1 | https://github.com/nmrugg/stockfish.js | GPL-3.0 |

- `stockfish-19-lite-single.js` and `stockfish-19-lite-single.wasm` are copied from `web-app/node_modules/stockfish/bin` to `web-app/public/engine/` during `npm ci` (`web-app/scripts/copy-engine.mjs`) and are gitignored.

## Rust Dependencies (`Cargo.toml` / `Cargo.lock`)

| Crate | Version | License | Role |
|---|---|---|---|
| shakmaty | 0.27.3 | GPL-3.0-or-later | Chess rules, legal move generation, FEN, UCI |
| serde / serde_json | 1.x | MIT OR Apache-2.0 | Model & IPC JSON serialization |

## Python Dependencies (`pyproject.toml` / `uv.lock`)

| Package | License | Role |
|---|---|---|
| python-chess (`chess`) | GPL-3.0-or-later | Chess position & PGN utilities |
| numpy | BSD-3-Clause | Numerical arrays & CSR graph processing |
| scipy | BSD-3-Clause | L-BFGS-B bounded optimization |
| pyarrow | Apache-2.0 | MaleCNS Feather / IPC reading |

## Web UI Dependencies (`web-app/package.json` / `web-app/package-lock.json`)

| Package | Version | License | Role |
|---|---|---|---|
| next | 16.4.6 | MIT | Web framework & `/api/fly/*` proxy |
| react / react-dom | 19.3.1 | MIT | UI runtime |
| chess.js | 1.4.0 | BSD-2-Clause | Client-side chess rules, legal moves, FEN/PGN |
| recharts | 3.11.0 | MIT | Evaluation graph |
| stockfish | 19.0.1 | GPL-3.0 | Stockfish 19 Lite WASM |
| typescript / vitest / eslint / playwright | pinned | Apache-2.0 / MIT | Dev/test tooling |

## Chess Piece Images (`web-app/public/pieces/`)

Sourced from `lichess-org/lila` (commit `fb5dcea873881c84909bd4aceb8d0f516e6f3454`):

| Set | Author | License | Status in Fly Chess |
|---|---|---|---|
| `cburnett` (default) | Colin M.L. Burnett | GPLv2+ | Included (GPL-3.0-only compatible) |
| `merida` | Armando Hernandez Marroquin | GPLv2+ | Included (GPL-3.0-only compatible) |
| `staunty` | sadsnake1 | CC BY-NC-SA 4.0 | **Excluded** (NonCommercial clause is incompatible with GPL-3.0-only redistribution) |
| `maestro` | sadsnake1 | CC BY-NC-SA 4.0 | **Excluded** (NonCommercial clause is incompatible with GPL-3.0-only redistribution) |
