// BotArena entry builder (Node standard library only, no build step).
//
// Copies game/ and screenshots/ into the output directory and writes
// dossier.json with the vendored make.fun dossier builder, using exactly
// this bounty's caps. Running it twice produces byte-identical output:
// file order is sorted, no timestamps are embedded, and stale output
// from a previous run is removed before copying.
//
//   node main.ts                      -> /output
//   MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

mkdirSync(outDir, { recursive: true });
for (const name of ['game', 'screenshots']) {
  rmSync(join(outDir, name), { recursive: true, force: true });
  cpSync(join(here, name), join(outDir, name), { recursive: true });
}

const dossier = buildDossier(outDir, {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
});
writeFileSync(join(outDir, 'dossier.json'), dossier);

console.log(`BotArena: game/ + screenshots/ + dossier.json (${dossier.length} bytes) -> ${outDir}`);
