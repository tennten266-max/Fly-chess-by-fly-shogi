#!/usr/bin/env node
/**
 * Play real head-to-head games between Fly Chess (MaleCNS spiking neural network
 * via fly-chess-demo Rust worker — NO Stockfish in Fly Chess decision-making)
 * and Stockfish 19 Lite (at a configurable Skill Level / depth).
 *
 * Reports actual measured wins, draws, losses, score rate, mean inference time,
 * and logistic Elo difference estimate.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { Chess } = require(path.join(ROOT, "web-app/node_modules/chess.js"));

function parseArgs(argv) {
  const args = {
    model: path.join(ROOT, "work_dir/lbfgs-training/best.json"),
    graph: path.join(ROOT, "work_dir/malecns-csr/graph.bin"),
    metadata: path.join(ROOT, "work_dir/malecns-csr/metadata.json"),
    atlas: path.join(ROOT, "work_dir/demo-atlas.json"),
    games: 4,
    maxPlies: 120,
    sfSkill: 0,
    sfDepth: 2,
    output: null,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--model") args.model = path.resolve(argv[++i]);
    else if (k === "--graph") args.graph = path.resolve(argv[++i]);
    else if (k === "--metadata") args.metadata = path.resolve(argv[++i]);
    else if (k === "--atlas") args.atlas = path.resolve(argv[++i]);
    else if (k === "--games") args.games = Number(argv[++i]);
    else if (k === "--max-plies") args.maxPlies = Number(argv[++i]);
    else if (k === "--sf-skill") args.sfSkill = Number(argv[++i]);
    else if (k === "--sf-depth") args.sfDepth = Number(argv[++i]);
    else if (k === "--output") args.output = path.resolve(argv[++i]);
  }
  return args;
}

function createFlyWorker(graph, metadata, model, atlas) {
  const bin = path.join(ROOT, "target/release", process.platform === "win32" ? "fly-chess-demo.exe" : "fly-chess-demo");
  if (!fs.existsSync(bin)) {
    throw new Error(`Rust binary not found at ${bin}. Build fly-chess-demo first.`);
  }
  const proc = spawn(bin, [graph, metadata, model, atlas], { stdio: ["pipe", "pipe", "inherit"] });
  const rl = readline.createInterface({ input: proc.stdout });
  const pending = [];
  rl.on("line", (line) => {
    const resolve = pending.shift();
    if (resolve) resolve(JSON.parse(line));
  });
  const nextLine = () => new Promise((resolve) => pending.push(resolve));
  return {
    ready: nextLine(),
    async think(fen, lastMove, seed) {
      const p = nextLine();
      proc.stdin.write(JSON.stringify({ action: "think", fen, last_move: lastMove, seed, allow_neutral_fallback: true }) + "\n");
      return p;
    },
    close() {
      proc.kill();
    },
  };
}

async function createStockfishOpponent(skillLevel, depth) {
  const sfPath = path.join(ROOT, "web-app/node_modules/stockfish/bin/stockfish-19-lite-single.js");
  const initEngine = require(sfPath);
  let lineHandler = null;
  const sf = initEngine();
  sf.listener = (line) => {
    if (lineHandler) lineHandler(String(line));
  };
  const send = (cmd) => sf.processCommand(cmd);
  const waitFor = (prefix) =>
    new Promise((resolve) => {
      lineHandler = (line) => {
        if (line === prefix || line.startsWith(prefix + " ")) {
          lineHandler = null;
          resolve(line);
        }
      };
    });
  const uciP = waitFor("uciok");
  send("uci");
  await uciP;
  send(`setoption name Skill Level value ${skillLevel}`);
  const rP = waitFor("readyok");
  send("isready");
  await rP;
  return {
    async move(fen) {
      const bmP = waitFor("bestmove");
      send(`position fen ${fen}`);
      send(`go depth ${depth}`);
      const line = await bmP;
      return line.trim().split(/\s+/)[1];
    },
    quit() {
      try {
        send("quit");
      } catch {
        // ignore
      }
    },
  };
}

function estimateEloDiff(scoreRate) {
  const clamped = Math.max(0.01, Math.min(0.99, scoreRate));
  return Math.round(-400 * Math.log10(1 / clamped - 1));
}

async function main() {
  const args = parseArgs(process.argv);
  const fly = createFlyWorker(args.graph, args.metadata, args.model, args.atlas);
  await fly.ready;
  const sf = await createStockfishOpponent(args.sfSkill, args.sfDepth);

  let wins = 0;
  let draws = 0;
  let losses = 0;
  let totalFlyMs = 0;
  let totalFlyMoves = 0;
  const gameLogs = [];

  for (let g = 0; g < args.games; g++) {
    const flyColor = g % 2 === 0 ? "w" : "b";
    const chess = new Chess();
    let lastMove = null;
    let plies = 0;
    while (!chess.isGameOver() && plies < args.maxPlies) {
      const fen = chess.fen();
      let uci;
      if (chess.turn() === flyColor) {
        const res = await fly.think(fen, lastMove, 500 + g * 100 + plies);
        uci = res.move;
        totalFlyMs += res.telemetry?.elapsed_ms ?? 0;
        totalFlyMoves++;
      } else {
        uci = await sf.move(fen);
      }
      if (!uci || uci === "(none)") break;
      const mv = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      if (!mv) throw new Error(`Illegal move ${uci} on ${fen}`);
      lastMove = uci;
      plies++;
    }
    let result = "draw";
    if (chess.isCheckmate()) {
      const winner = chess.turn() === "w" ? "b" : "w";
      result = winner === flyColor ? "win" : "loss";
    }
    if (result === "win") wins++;
    else if (result === "loss") losses++;
    else draws++;
    gameLogs.push({ game: g + 1, fly_color: flyColor, plies, result, final_fen: chess.fen() });
  }

  fly.close();
  const score = (wins + 0.5 * draws) / Math.max(1, args.games);
  const summary = {
    model: args.model,
    opponent: `Stockfish 19 Lite (Skill=${args.sfSkill}, depth=${args.sfDepth})`,
    games: args.games,
    wins,
    draws,
    losses,
    win_rate: wins / Math.max(1, args.games),
    score_rate: score,
    estimated_elo_diff_vs_opponent: estimateEloDiff(score),
    mean_fly_inference_ms: totalFlyMoves > 0 ? totalFlyMs / totalFlyMoves : 0,
    fly_moves_played: totalFlyMoves,
    games_detail: gameLogs,
  };
  if (args.output) {
    fs.mkdirSync(path.dirname(args.output), { recursive: true });
    fs.writeFileSync(args.output, JSON.stringify(summary, null, 2) + "\n", "utf-8");
  }
  console.log(JSON.stringify(summary, null, 2));
  sf.quit();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
