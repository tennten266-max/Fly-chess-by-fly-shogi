#!/usr/bin/env node
/**
 * Generate game-separated chess positions (JSONL) from public-domain classical PGNs.
 * Ensures strict train / validation separation by game_id (no game leakage).
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { Chess } = require(path.join(ROOT, "web-app/node_modules/chess.js"));

// Public-domain 19th/early-20th century games, strictly separated by game_id.
const GAMES = [
  {
    game_id: "opera-1858",
    split: "train",
    pgn: "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8#",
  },
  {
    game_id: "immortal-1851",
    split: "train",
    pgn: "1. e4 e5 2. f4 exf4 3. Bc4 Qh4+ 4. Kf1 b5 5. Bxb5 Nf6 6. Nf3 Qh6 7. d3 Nh5 8. Nh4 Qg5 9. Nf5 c6 10. g4 Nf6 11. Rg1 cxb5 12. h4 Qg6 13. h5 Qg5 14. Qf3 Ng8 15. Bxf4 Qf6 16. Nc3 Bc5 17. Nd5 Qxb2 18. Bd6 Bxg1 19. e5 Qxa1+ 20. Ke2 Na6 21. Nxg7+ Kd8 22. Qf6+ Nxf6 23. Be7#",
  },
  {
    game_id: "evergreen-1852",
    split: "train",
    pgn: "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. b4 Bxb4 5. c3 Ba5 6. d4 exd4 7. O-O d3 8. Qb3 Qf6 9. e5 Qg6 10. Re1 Nge7 11. Ba3 b5 12. Qxb5 Rb8 13. Qa4 Bb6 14. Nbd2 Bb7 15. Ne4 Qf5 16. Bxd3 Qh5 17. Nf6+ gxf6 18. exf6 Rg8 19. Rad1 Qxf3 20. Rxe7+ Nxe7 21. Qxd7+ Kxd7 22. Bf5+ Ke8 23. Bd7+ Kf8 24. Bxe7#",
  },
  {
    game_id: "reti-tartakower-1910",
    split: "train",
    pgn: "1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Qd3 e5 6. dxe5 Qa5+ 7. Bd2 Qxe5 8. O-O-O Nxe4 9. Qd8+ Kxd8 10. Bg5+ Kc7 11. Bd8#",
  },
  {
    game_id: "legal-1750",
    split: "validation",
    pgn: "1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1 6. Bxf7+ Ke7 7. Nd5#",
  },
  {
    game_id: "byrne-fischer-1956-opening",
    split: "validation",
    pgn: "1. Nf3 Nf6 2. c4 g6 3. Nc3 Bg7 4. d4 O-O 5. Bf4 d5 6. Qb3 dxc4 7. Qxc4 c6 8. e4 Nbd7 9. Rd1 Nb6 10. Qc5 Bg4 11. Bg5 Na4 12. Qa3 Nxc3 13. bxc3 Nxe4 14. Bxe7 Qb6 15. Bc4 Nxc3 16. Bc5 Rfe8+ 17. Kf1",
  },
];

function extractPositions(games, stride = 2) {
  const rows = [];
  let seed = 1001;
  for (const g of games) {
    const parser = new Chess();
    parser.loadPgn(g.pgn);
    const history = parser.history({ verbose: true });
    const replay = new Chess();
    let lastMove = null;
    for (let ply = 0; ply < history.length; ply++) {
      if (ply % stride === 0 && !replay.isGameOver()) {
        rows.push({
          fen: replay.fen(),
          split: g.split,
          game_id: g.game_id,
          ply,
          seed: seed++,
          last_move: lastMove,
        });
      }
      const mv = history[ply];
      replay.move(mv);
      lastMove = `${mv.from}${mv.to}${mv.promotion ?? ""}`;
    }
  }
  return rows;
}

const outPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(ROOT, "tests/positions_chess.jsonl");
const stride = process.argv[3] ? Number(process.argv[3]) : 2;
const rows = extractPositions(GAMES, stride);
fs.writeFileSync(outPath, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf-8");
const counts = {
  train: rows.filter((r) => r.split === "train").length,
  validation: rows.filter((r) => r.split === "validation").length,
};
console.log(JSON.stringify({ output: outPath, total: rows.length, counts }, null, 2));
