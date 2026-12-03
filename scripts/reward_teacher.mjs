#!/usr/bin/env node
/**
 * Post-move reward teacher for Fly Chess (persistent JSON-lines process).
 *
 * Called by scripts/serve_demo.py ONLY AFTER the SNN's move has been decided and played.
 * Returns the external reward = Stockfish 19 Lite teacher probability of the move that was
 * played, using the same Mate-aware temperature Softmax as teacher-data generation
 * (scripts/teacher_math.mjs). This is the same reward definition used by dopamine training.
 *
 * It deliberately returns NO best move, candidate list or evaluation, so nothing that could
 * act as a recommendation reaches the game. Responses are prefixed with "@@REWARD " so any
 * stray engine output on stdout can never be mistaken for a reply.
 *
 * Request:  {"id": "...", "fen": "<position before Fly's move>", "move": "e7e5"}
 * Response: @@REWARD {"id": "...", "reward": 0.123, "depth": 8, "multipv": 5, ...}
 */
import path from "node:path";
import readline from "node:readline";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createStockfish19Lite } from "./stockfish_engine.mjs";
import { buildTeacherDistribution } from "./teacher_math.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { Chess } = require(path.join(ROOT, "node_modules/chess.js"));

const opts = { depth: 8, multipv: 5, temperature: 100, tailPenalty: 250 };
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i];
  const v = Number(process.argv[++i]);
  if (k === "--depth") opts.depth = v;
  else if (k === "--multipv") opts.multipv = v;
  else if (k === "--temperature") opts.temperature = v;
  else if (k === "--tail-penalty") opts.tailPenalty = v;
  else throw new Error(`Unknown argument: ${k}`);
}

const reply = (obj) => process.stdout.write(`@@REWARD ${JSON.stringify(obj)}\n`);

const engine = await createStockfish19Lite(16);
reply({ ready: true, teacher_name: engine.idName, ...opts });

const rl = readline.createInterface({ input: process.stdin });
let chain = Promise.resolve();
rl.on("line", (line) => {
  if (!line.trim()) return;
  chain = chain.then(async () => {
    let req;
    try {
      req = JSON.parse(line);
      const chess = new Chess(req.fen);
      const legal = chess.moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
      if (!legal.includes(req.move)) throw new Error(`Move ${req.move} is not legal in ${req.fen}`);
      const analysis = await engine.analyzePosition(req.fen, opts.depth, Math.min(opts.multipv, legal.length));
      const dist = buildTeacherDistribution(legal, analysis.candidates, {
        temperatureCp: opts.temperature,
        tailPenaltyCp: opts.tailPenalty,
      });
      reply({
        id: req.id,
        reward: dist.probsByUci[req.move],
        legal_count: legal.length,
        depth: analysis.depth,
        multipv: opts.multipv,
        temperature_cp: opts.temperature,
        teacher_name: engine.idName,
      });
    } catch (e) {
      reply({ id: req?.id ?? null, error: e instanceof Error ? e.message : String(e) });
    }
  });
});
rl.on("close", () => {
  chain.then(() => {
    engine.quit();
    process.exit(0);
  });
});
