// Copies the Stockfish WASM engine builds from node_modules into public/engine
// so they can be loaded directly as classic Web Workers (outside the bundler).
// The engine files are GPL-3.0 (Stockfish / stockfish.js) and are gitignored.
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(root, "node_modules", "stockfish", "bin");
const outDir = join(root, "public", "engine");

if (!existsSync(srcDir)) {
  console.warn("[copy-engine] node_modules/stockfish/bin not found; skipping.");
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });
const wanted = /^stockfish-\d+(-lite)?(-single)?\.(js|wasm)$/;
let copied = 0;
for (const name of readdirSync(srcDir)) {
  if (!wanted.test(name)) continue;
  cpSync(join(srcDir, name), join(outDir, name));
  copied++;
}
console.log(`[copy-engine] copied ${copied} engine files to public/engine`);
