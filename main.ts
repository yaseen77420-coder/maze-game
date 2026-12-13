// Emberdeep — make.fun hand-in program.
//
// Run with Node 22+ from the repository root:  node main.ts
// It copies the playable game (game/) and its screenshots (screenshots/) into
// /output and writes /output/dossier.json with the kit library, exactly as
// the bounty's scorer recomputes it. An optional first argument overrides
// the output directory for local testing.

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.argv[2] ?? '/output';

for (const part of ['game', 'screenshots']) {
  const from = join(here, part);
  if (!existsSync(from)) {
    throw new Error(`missing ${part}/ beside main.ts`);
  }
  const to = join(outDir, part);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
}
if (!existsSync(join(outDir, 'game', 'index.html'))) {
  throw new Error('game/index.html missing — the game would not open');
}

const dossier = buildDossier(outDir, {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
});
writeFileSync(join(outDir, 'dossier.json'), dossier);
console.log(`Emberdeep: handed in game/, screenshots/ and dossier.json (${dossier.length} bytes) to ${outDir}`);
