// A valid entry that solves nothing: an empty move string for every cube, in the stated format and worth no points.
// The cube's notation (the facelet string of cube.txt and the 18 moves) is generator/subject/cube.mjs's header in the
// kit, and the checker replays your moves with that file. Local run on the practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node starter/main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  readFileSync(join(I, id, 'cube.txt'), 'utf8');
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), '\n');
}
