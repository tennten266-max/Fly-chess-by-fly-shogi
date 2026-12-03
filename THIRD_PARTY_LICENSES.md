# Third-Party Licenses & Provenance

Fly Chess is licensed under **GPL-3.0-only** (see `LICENSE`), derived from **Fly Shogi** (`nyoki-mtl/fly-shogi`, GPL-3.0-only). Every bundled and referenced component is audited below for GPL-3.0-only compatibility.

## Upstream & First-Party Projects

| Project | Author / Source | License | Role |
|---|---|---|---|
| Fly Shogi (Fly Meijin) | nyoki-mtl — https://github.com/nyoki-mtl/fly-shogi | GPL-3.0-only | Base repository: MaleCNS CSR graph, LIF simulator (`src/lif.rs`), dopamine plasticity (`src/dopamine.rs`), circuit/L-BFGS-B/dopamine trainers, brain visualization (`web/brain.js`) |
| Chess_review | tennten266-max — https://github.com/tennten266-max/Chess_review | GPL-3.0-or-later | Chess board component (`Board.tsx`, `Board.module.css`, `board-utils.ts`), player-strip / captured-material display, procedural Web Audio board sounds. Analysis / PGN / review features are not used. |

## Biological Data

| Dataset | Source | License | Notes |
|---|---|---|---|
| MaleCNS v1.0 | FlyEM / Janelia / Cambridge / MRC LMB / Google Research — https://male-cns.janelia.org/ | CC BY 4.0 | Downloaded separately via `scripts/download_data.py`; not committed to Git. See `docs/attribution.md`. |

## Teacher Engine

| Component | Version | Source | License |
|---|---|---|---|
| Stockfish 19 | 19 | https://github.com/official-stockfish/Stockfish | GPL-3.0 |
| stockfish.js (Lite Single-Threaded WASM) | 19.0.1 | https://github.com/nmrugg/stockfish.js | GPL-3.0 |

- Used only by the training / benchmarking CLI tools (`scripts/prepare_teacher.mjs`, `scripts/match_stockfish.mjs`), installed via the repository-root `package.json`. The game UI (`web-app/`) and the game backend do not depend on Stockfish.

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

## Training Tooling (repository-root `package.json`)

| Package | Version | License | Role |
|---|---|---|---|
| stockfish | 19.0.1 | GPL-3.0 | Stockfish 19 Lite WASM teacher / benchmark opponent |
| chess.js | 1.4.0 | BSD-2-Clause | Legal moves for teacher data generation |
| react / react-dom / esbuild / typescript | pinned | MIT / Apache-2.0 | Legacy Fly Shogi `web/` board bundle |

## Game UI Dependencies (`web-app/package.json` / `web-app/package-lock.json`)

| Package | Version | License | Role |
|---|---|---|---|
| next | 16.4.6 | MIT | Web framework & `/api/fly/*` proxy |
| react / react-dom | 19.3.1 | MIT | UI runtime |
| chess.js | 1.4.0 | BSD-2-Clause | Client-side chess rules, legal moves, game-end detection |
| typescript / vitest / eslint | pinned | Apache-2.0 / MIT | Dev/test tooling |

## Chess Piece Images (`web-app/public/pieces/`)

Sourced from `lichess-org/lila` (commit `fb5dcea873881c84909bd4aceb8d0f516e6f3454`) via Chess_review:

| Set | Author | License | Status in Fly Chess |
|---|---|---|---|
| `cburnett` | Colin M.L. Burnett | GPLv2+ | Included (GPL-3.0-only compatible) |
| `merida` | Armando Hernandez Marroquin | GPLv2+ | Removed (piece-set setting no longer exists) |
| `staunty` | sadsnake1 | CC BY-NC-SA 4.0 | **Excluded** (NonCommercial clause is incompatible with GPL-3.0-only redistribution) |
| `maestro` | sadsnake1 | CC BY-NC-SA 4.0 | **Excluded** (NonCommercial clause is incompatible with GPL-3.0-only redistribution) |
