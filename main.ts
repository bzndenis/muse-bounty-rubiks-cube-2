// Entry for "Build the best Rubik's Cube solver, 29 November 2026"
// (https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).
//
// Node 22 runs `node /bot/main.ts`. For every instance i001..i010 it reads
// /input/<id>/cube.txt (a 54-letter facelet string) and writes the answer as
// /output/<id>/solution.txt, a move string in the half-turn metric.
//
// The solver (solver.mjs) is a two-phase solver that searches for the
// shortest solution it can find within a deterministic node budget
// (30,000,000 search nodes per cube, split over four views of the cube),
// so two executions write the same bytes and the whole set finishes in
// about 20 seconds on one CPU, inside the 60-second wall budget.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromFacelets, solveCube, moveName } from './solver.mjs';

/** Search nodes budgeted per cube (deterministic: never the clock). */
const NODES_PER_CUBE = 30000000;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube, NODES_PER_CUBE, 4);
  mkdirSync(join(O, id), { recursive: true });
  // solveCube returns null only if no view found a solution in its budget;
  // an empty answer is still in the stated format (0 points for the cube)
  // and keeps the other nine cubes' answers valid.
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
