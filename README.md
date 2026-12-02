# Rubik's Cube solver — make.fun entry

A solver for ["Build the best Rubik's Cube solver, 29 November 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
($175, 50 paid places, deadline 2 Dec 2026 19:00 WIB). One program answers
10 scrambled 3×3×3 cubes in a single run.

`main.ts` (run as `node /bot/main.ts`) reads `/input/<id>/cube.txt` for each
instance and writes `/output/<id>/solution.txt`, a move string in the
half-turn metric.

## How it works

Herbert Kociemba's two-phase algorithm (the published algorithm behind Cube
Explorer, min2phase and cubejs), implemented here from scratch:

- **Phase 1** reaches the subgroup `<U, D, R2, F2, L2, B2>` (all corners and
  edges oriented, the four slice edges in the UD slice), guided by exact
  breadth-first pruning tables over (twist × slice) and (flip × slice).
- **Phase 2** solves inside the subgroup, guided by exact pruning tables
  over (corner permutation × slice permutation) and (edge permutation ×
  slice permutation) under the 10 phase-2 moves.

What makes it beat the house baseline (cubejs's first solution of at most
22 moves, practice score 564,967):

- it does **not** stop at the first solution: it keeps every phase-1
  solution it can enumerate and every phase-2 shortening until a
  deterministic node budget is spent, and returns the shortest found;
- it searches **four views** of each cube (the cube and its inverse, in two
  move orders) and keeps the shortest over all views, passing the best
  length between views so later views only look for strictly shorter
  solutions;
- phase-1 depth is capped at 13, where improving solutions live, instead
  of burning the budget on deep phase-1 enumeration.

The search counts nodes, never the clock, so two executions write the same
bytes. No network, no environment secrets, no wall-clock reads: everything
the program runs is in this repository.

## Layout

- `main.ts` — the driver: reads the set, solves each cube, writes answers.
- `solver.mjs` — the solver: cubie model, coordinates, move and pruning
  tables (built once at startup, ~1.4 s), and the budgeted two-phase search.
- `LICENSE` — MIT.

## Verification (local, 29 Nov 2026)

- Practice set (kit): **score 688,677** (avg 19.0 moves) vs house baseline
  564,967 (avg 21.8) — see `dev/VERIFICATION.md` for the per-cube table.
- Two freshly generated sets from the kit generator (different seeds):
  673,187 (avg 18.7) and 708,519 (avg 18.2) — the result is not fitted to
  the practice set.
- Official local grader (`node cli/makefun.mjs grade-local --kit . --bot .
  --driver process --worktree`): `score 688677`, `passed 1`,
  `answered 10`, `prize_eligible true`, L1 regrade reproduced byte for
  byte; `result_sha256 abe33a792968e60be9e3ae3f209562850a45e027590dd629b8b3eb7fdef8ceb5`.
- Two direct runs of `main.ts` on the practice set: byte-identical outputs.
- Whole set in ~19–20 s on this machine (Node 24.22.1), inside the 60 s
  wall budget; entry size 24,329 bytes (limit 1 MiB).
- Tables validated in `dev/`: coordinate get/set round-trips for every
  index, move tables consistent with the cubie model on random cubes,
  pruning tables admissible and finite on 500 random cubes; the cubie
  model itself cross-checked against the kit's `cube.mjs` on 200 random
  cubes and all six face turns.

## Lineage

The two-phase algorithm is Herbert Kociemba's published work; this code is
an original implementation of it (the face-turn tables were derived from
the cube's net geometry in `dev/derive-moves.mjs` and cross-checked against
the kit's model, not copied). No upstream solver code is included.

## License

MIT — see `LICENSE`.
