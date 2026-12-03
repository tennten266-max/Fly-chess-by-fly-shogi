#!/usr/bin/env node
/**
 * Generate chess teacher data using Stockfish 19 Lite (single-threaded WASM build
 * from nmrugg/stockfish.js).
 *
 * Strictly verifies:
 * 1. Stockfish reports "id name Stockfish 19..."
 * 2. Train and validation splits are separated by game_id (no game leakage)
 * 3. Every candidate move is validated against legal moves via chess.js
 * 4. Mate and centipawn evaluations are separated cleanly before Softmax
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { uciToLabel } from "./chess_labels.mjs";
import { buildTeacherDistribution, DEFAULT_TAIL_PENALTY_CP, DEFAULT_TEMPERATURE_CP } from "./teacher_math.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { Chess } = require(path.join(ROOT, "node_modules/chess.js"));

function parseArgs(argv) {
  const args = {
    positions: path.join(ROOT, "tests/positions_chess.jsonl"),
    output: path.join(ROOT, "work_dir/teacher"),
    depth: 10,
    multipv: 5,
    temperature: DEFAULT_TEMPERATURE_CP,
    tailPenalty: DEFAULT_TAIL_PENALTY_CP,
    hashMb: 16,
    append: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--positions") args.positions = path.resolve(argv[++i]);
    else if (k === "--output") args.output = path.resolve(argv[++i]);
    else if (k === "--depth") args.depth = Number(argv[++i]);
    else if (k === "--multipv") args.multipv = Number(argv[++i]);
    else if (k === "--temperature") args.temperature = Number(argv[++i]);
    else if (k === "--tail-penalty") args.tailPenalty = Number(argv[++i]);
    else if (k === "--hash") args.hashMb = Number(argv[++i]);
    else if (k === "--append") args.append = true;
    else throw new Error(`Unknown argument: ${k}`);
  }
  return args;
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function parseInfoLine(line) {
  if (!line.startsWith("info ")) return null;
  const t = line.trim().split(/\s+/);
  let depth = null;
  let multipv = 1;
  let scoreType = null;
  let scoreValue = null;
  let bound = null;
  let pv = [];
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case "depth":
        depth = Number(t[++i]);
        break;
      case "multipv":
        multipv = Number(t[++i]);
        break;
      case "score":
        scoreType = t[++i];
        scoreValue = Number(t[++i]);
        if (t[i + 1] === "lowerbound" || t[i + 1] === "upperbound") {
          bound = t[++i];
        }
        break;
      case "pv":
        pv = t.slice(i + 1);
        i = t.length;
        break;
      case "string":
        return null;
    }
  }
  if (depth === null || !scoreType || bound || pv.length === 0) return null;
  return { depth, multipv, score_type: scoreType, score_value: scoreValue, pv };
}

async function createStockfish19Lite(hashMb = 16) {
  const sfPath = path.join(ROOT, "node_modules/stockfish/bin/stockfish-19-lite-single.js");
  if (!fs.existsSync(sfPath)) {
    throw new Error(`Stockfish 19 Lite build not found at ${sfPath}. Run 'npm ci' in the repository root first (training tooling).`);
  }
  const initEngine = require(sfPath);
  const wasmPath = sfPath.replace(/\.js$/, ".wasm");

  let lineHandler = null;
  const sf = initEngine();
  sf.listener = (line) => {
    if (lineHandler) lineHandler(String(line));
  };

  const send = (cmd) => sf.processCommand(cmd);
  const waitFor = (prefix) =>
    new Promise((resolve) => {
      const lines = [];
      lineHandler = (line) => {
        lines.push(line);
        if (line === prefix || line.startsWith(prefix + " ")) {
          lineHandler = null;
          resolve({ match: line, lines });
        }
      };
    });

  const uciPromise = waitFor("uciok");
  send("uci");
  const uciRes = await uciPromise;
  const idName = uciRes.lines.find((l) => l.startsWith("id name "))?.slice(8) ?? "unknown";
  if (!idName.includes("Stockfish 19")) {
    throw new Error(`Expected Stockfish 19, got: ${idName}`);
  }

  send(`setoption name Hash value ${hashMb}`);
  const readyPromise = waitFor("readyok");
  send("isready");
  await readyPromise;

  async function analyzePosition(fen, depth, multiPv) {
    send(`setoption name MultiPV value ${multiPv}`);
    const readyP = waitFor("readyok");
    send("isready");
    await readyP;

    const linesByPv = new Map();
    let bestMove = null;

    await new Promise((resolve) => {
      lineHandler = (line) => {
        if (line.startsWith("info ")) {
          const parsed = parseInfoLine(line);
          if (parsed && parsed.multipv <= multiPv) {
            linesByPv.set(parsed.multipv, parsed);
          }
        } else if (line.startsWith("bestmove ")) {
          bestMove = line.trim().split(/\s+/)[1] ?? null;
          lineHandler = null;
          resolve();
        }
      };
      send(`position fen ${fen}`);
      send(`go depth ${depth}`);
    });

    const maxDepth = Math.max(0, ...[...linesByPv.values()].map((l) => l.depth));
    const candidates = [...linesByPv.values()]
      .filter((l) => l.depth >= maxDepth - 1)
      .sort((a, b) => a.multipv - b.multipv)
      .map((l) => ({
        uci: l.pv[0],
        rank: l.multipv,
        depth: l.depth,
        score_type: l.score_type,
        score_value: l.score_value,
        pv: l.pv.slice(0, 12),
      }));

    return { bestMove, depth: maxDepth, candidates };
  }

  return {
    idName,
    sfPath,
    wasmPath,
    analyzePosition,
    quit: () => {
      try {
        send("quit");
      } catch {
        // ignore
      }
    },
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const rawLines = fs
    .readFileSync(args.positions, "utf-8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (rawLines.length === 0) {
    throw new Error("No positions supplied");
  }

  const rows = rawLines.map((l, idx) => {
    const r = JSON.parse(l);
    if (!r.fen || !["train", "validation"].includes(r.split)) {
      throw new Error(`Invalid row on line ${idx + 1}: requires fen and split (train|validation)`);
    }
    return {
      fen: r.fen,
      split: r.split,
      game_id: r.game_id ?? `game-${r.split}-${idx}`,
      seed: Number.isInteger(r.seed) ? r.seed : 101 + idx,
      last_move: r.last_move ?? null,
    };
  });

  // Strictly enforce game-level train/validation separation
  const trainGames = new Set(rows.filter((r) => r.split === "train").map((r) => r.game_id));
  const valGames = new Set(rows.filter((r) => r.split === "validation").map((r) => r.game_id));
  for (const g of trainGames) {
    if (valGames.has(g)) {
      throw new Error(`Train/Validation leakage detected for game_id=${g}`);
    }
  }

  if (!args.append && fs.existsSync(args.output)) {
    throw new Error(`Output directory already exists: ${args.output} (pass --append to add data)`);
  }
  fs.mkdirSync(args.output, { recursive: true });

  const engine = await createStockfish19Lite(args.hashMb);
  const outFile = path.join(args.output, "teacher.jsonl");
  const outLines = [];
  const counts = { train: 0, validation: 0 };

  if (args.append && fs.existsSync(outFile)) {
    const existing = fs
      .readFileSync(outFile, "utf-8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    for (const l of existing) {
      outLines.push(l);
      const parsed = JSON.parse(l);
      if (parsed.split in counts) counts[parsed.split]++;
    }
  }

  console.error(`[prepare_teacher] Using ${engine.idName} (Lite Single-Threaded WASM), depth=${args.depth}, multipv=${args.multipv}, T=${args.temperature}cp`);

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const chess = new Chess(row.fen);
    const turn = chess.turn();
    const legalMoves = chess.moves({ verbose: true });
    if (legalMoves.length === 0) {
      throw new Error(`Terminal position (no legal moves) at line ${i + 1}: ${row.fen}`);
    }
    const legalUcis = legalMoves.map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
    const effectiveMultiPv = Math.min(args.multipv, legalUcis.length);

    const analysis = await engine.analyzePosition(row.fen, args.depth, effectiveMultiPv);
    const dist = buildTeacherDistribution(legalUcis, analysis.candidates, {
      temperatureCp: args.temperature,
      tailPenaltyCp: args.tailPenalty,
    });

    const targetLabel = uciToLabel(dist.bestMove, turn);
    if (targetLabel < 0) {
      throw new Error(`Failed to map best move ${dist.bestMove} on ${row.fen}`);
    }

    const teacherPolicy = legalUcis.map((uci) => {
      const lbl = uciToLabel(uci, turn);
      if (lbl < 0) throw new Error(`Failed to map legal move ${uci} on ${row.fen}`);
      return [lbl, dist.probsByUci[uci]];
    });

    const record = {
      fen: row.fen,
      split: row.split,
      game_id: row.game_id,
      seed: row.seed,
      last_move: row.last_move,
      legal_moves: legalUcis,
      multipv_candidates: dist.candidates,
      best_move: dist.bestMove,
      depth: analysis.depth,
      temperature_cp: args.temperature,
      target: targetLabel,
      teacher_policy: teacherPolicy,
    };

    outLines.push(JSON.stringify(record));
    counts[row.split]++;
    if ((i + 1) % 10 === 0 || i + 1 === rows.length) {
      console.error(`[prepare_teacher] Labeled ${i + 1}/${rows.length} positions`);
    }
  }

  fs.writeFileSync(outFile, outLines.join("\n") + "\n", "utf-8");

  const manifest = {
    teacher_name: engine.idName,
    stockfish_package: "stockfish@19.0.1 (nmrugg/stockfish.js)",
    stockfish_build: "stockfish-19-lite-single.wasm",
    teacher_sha256: sha256File(engine.wasmPath),
    positions_sha256: sha256File(args.positions),
    output_sha256: sha256File(outFile),
    depth: args.depth,
    multipv: args.multipv,
    temperature_cp: args.temperature,
    tail_penalty_cp: args.tailPenalty,
    score_conversion: "cp clamped [-1500,1500]; mate +m -> 3000-20*min(m,50), -m -> -3000+20*min(|m|,50); softmax over all legal moves",
    counts,
    train_games: [...trainGames].sort(),
    validation_games: [...valGames].sort(),
    move_label_space: 1880,
  };

  fs.writeFileSync(path.join(args.output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf-8");
  console.log(JSON.stringify(manifest, null, 2));
  engine.quit();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
