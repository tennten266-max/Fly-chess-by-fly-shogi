// Shared Stockfish 19 Lite (single-threaded WASM, nmrugg/stockfish.js) wrapper.
// Used ONLY by teacher / reward / benchmark tooling, never by the Fly Chess move decision.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
export function parseInfoLine(line) {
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

export async function createStockfish19Lite(hashMb = 16) {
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

