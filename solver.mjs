// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129.
//
// My own implementation of Herbert Kociemba's two-phase algorithm (the published
// algorithm behind Cube Explorer / min2phase / cubejs): phase 1 reaches the
// subgroup <U, D, R2, F2, L2, B2> (oriented, slice edges in place), phase 2
// solves inside it. Everything here is written from the algorithm's published
// description; the move tables, coordinates and pruning tables are derived
// from the cube's own geometry (see dev/derive-moves.mjs for the derivation
// and its cross-check against the kit's cube model).
//
// Search strategy (what makes it beat the house baseline, cubejs's first
// solution of at most 22 moves):
//   - it does NOT stop at the first solution: it keeps every phase-1 solution
//     it can enumerate and every phase-2 shortening, until a deterministic
//     node budget is spent, and returns the shortest solution found;
//   - it searches several views of the same cube (the cube and its inverse,
//     in two move orders) and keeps the shortest over all views;
//   - the search counts nodes, never the clock, so two executions write the
//     same bytes.
//
// Coordinates (all exact distances are by breadth-first search from solved):
//   phase 1: twist (3^7), flip (2^11), slice (C(12,4)); pruning is the max of
//     the exact twist x slice and flip x slice tables.
//   phase 2: corner permutation (8!), non-slice edge permutation (8!), slice
//     permutation (4!); pruning is the max of the exact corner x slice and
//     edge x slice tables, over the 10 phase-2 moves.

const FACES = 'URFDLB';

/** The six face turns as cubie permutations and orientation changes. */
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cube a 54-letter facelet string names, or null when it names none. */
export function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

/** Applies move number m (face x 3 + power) to cubie state c, in place. */
function applyMove(c, m) {
  const b = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    const cp = new Array(8);
    const co = new Array(8);
    const ep = new Array(12);
    const eo = new Array(12);
    for (let i = 0; i < 8; i++) {
      cp[i] = c.cp[b.cp[i]];
      co[i] = (c.co[b.cp[i]] + b.co[i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      ep[i] = c.ep[b.ep[i]];
      eo[i] = (c.eo[b.ep[i]] + b.eo[i]) % 2;
    }
    c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  }
  return c;
}

function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

/** The inverse cube (the state whose moves undo this one). */
export function invertCube(c) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[c.cp[i]] = i;
    co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[c.ep[i]] = i;
    eo[c.ep[i]] = c.eo[i];
  }
  return { cp, co, ep, eo };
}

/** The inverse of move number m. */
export const invertMove = (m) => ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3));

/** The name of move number m: U, U2, U', ... */
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates

const Cnk = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

/** Lehmer code (factorial number system) of a permutation array of 0..n-1. */
function permIndex(p) {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let k = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) k++;
    idx += k * FACT[p.length - 1 - i];
  }
  return idx;
}

/** The permutation array of 0..n-1 a Lehmer code names. */
function permFromIndex(idx, n, out) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (idx / f) | 0;
    idx -= k * f;
    out[i] = avail.splice(k, 1)[0];
  }
  return out;
}

const twistGet = (c) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
};
const twistSet = (c, v) => {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    v = (v / 3) | 0;
    parity += c.co[i];
  }
  c.co[7] = (3 - (parity % 3)) % 3;
  return c;
};
const flipGet = (c) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
};
const flipSet = (c, v) => {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    v = (v / 2) | 0;
    parity += c.eo[i];
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
  return c;
};
/** Combination rank of the positions the slice edges (8..11) occupy, 0..494,
 *  re-based so index 0 is the solved cube (slice edges at FR, FL, BL, BR). */
const sliceGet = (c) => {
  let idx = 0;
  let k = 0;
  for (let j = 0; j < 12; j++) {
    if (c.ep[j] >= 8) {
      idx += Cnk(j, k + 1);
      k++;
    }
  }
  return 494 - idx;
};
const sliceSet = (c, idx) => {
  idx = 494 - idx;
  const pos = [];
  let k = 4;
  for (let j = 11; j >= 0 && k > 0; j--) {
    const cn = Cnk(j, k);
    if (idx >= cn) {
      pos.push(j);
      idx -= cn;
      k--;
    }
  }
  pos.reverse();
  let s = 0;
  let n = 0;
  for (let j = 0; j < 12; j++) {
    if (s < 4 && pos[s] === j) {
      c.ep[j] = 8 + s;
      s++;
    } else {
      c.ep[j] = n;
      n++;
    }
  }
  return c;
};
/** Corner permutation index, 0..40319. */
const cpGet = (c) => permIndex(c.cp);
/** Edge permutation of the 8 non-slice edges, in position order, 0..40319. */
const epGet = (c) => {
  const p = [];
  for (let j = 0; j < 12; j++) if (c.ep[j] < 8) p.push(c.ep[j]);
  return permIndex(p);
};
/** Slice-edge permutation (the 4 slice edges in position order), 0..23. */
const spGet = (c) => {
  const p = [];
  for (let j = 0; j < 12; j++) if (c.ep[j] >= 8) p.push(c.ep[j] - 8);
  return permIndex(p);
};

// ---------------------------------------------------------------- tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CP = 40320;
const N_EP = 40320;
const N_SP = 24;
/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

const T = {};

// Move tables by direct composition on the coordinate arrays: a move's effect
// on a coordinate depends only on that coordinate (and the move's cubie
// permutation), never on the rest of the cube.
function buildMoveTable(size, set, get, applyCoord) {
  const table = new Int32Array(size * 18);
  const c = solvedCube();
  for (let i = 0; i < size; i++) {
    set(c, i);
    for (let m = 0; m < 18; m++) {
      const save = { cp: c.cp, co: c.co, ep: c.ep, eo: c.eo };
      applyCoord(c, m);
      table[i * 18 + m] = get(c);
      c.cp = save.cp; c.co = save.co; c.ep = save.ep; c.eo = save.eo;
    }
  }
  return table;
}

function buildMoveTable2(size, set, get, applyCoord) {
  // Phase-2 moves only (columns for other moves stay 0 and are never read).
  const table = new Int32Array(size * 18);
  const c = solvedCube();
  for (let i = 0; i < size; i++) {
    set(c, i);
    for (const m of MOVES2) {
      const save = { cp: c.cp, co: c.co, ep: c.ep, eo: c.eo };
      applyCoord(c, m);
      table[i * 18 + m] = get(c);
      c.cp = save.cp; c.co = save.co; c.ep = save.ep; c.eo = save.eo;
    }
  }
  return table;
}

// Coordinate transitions under one face turn (BASIC's cp/co/ep/eo), in place.
function applyTwist(c, m) {
  const b = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    const co = new Array(8);
    for (let i = 0; i < 8; i++) co[i] = (c.co[b.cp[i]] + b.co[i]) % 3;
    c.co = co;
  }
  return c;
}
function applyFlip(c, m) {
  const b = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    const eo = new Array(12);
    for (let i = 0; i < 12; i++) eo[i] = (c.eo[b.ep[i]] + b.eo[i]) % 2;
    c.eo = eo;
  }
  return c;
}
function applySlice(c, m) {
  const b = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    const ep = new Array(12);
    for (let i = 0; i < 12; i++) ep[i] = c.ep[b.ep[i]];
    c.ep = ep;
  }
  return c;
}
function applyCp(c, m) {
  const b = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    const cp = new Array(8);
    for (let i = 0; i < 8; i++) cp[i] = c.cp[b.cp[i]];
    c.cp = cp;
  }
  return c;
}
function applyEp(c, m) {
  const b = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    const ep = new Array(12);
    for (let i = 0; i < 12; i++) ep[i] = c.ep[b.ep[i]];
    c.ep = ep;
  }
  return c;
}

const cpSet = (c, idx) => {
  permFromIndex(idx, 8, c.cp);
  return c;
};
const epSet = (c, idx) => {
  // Non-slice edges in position order hold the permutation; slice edges stay put.
  const p = permFromIndex(idx, 8, new Array(8));
  let k = 0;
  for (let j = 0; j < 12; j++) if (c.ep[j] < 8) c.ep[j] = p[k++];
  return c;
};
const spSet = (c, idx) => {
  // Slice edges in position order hold the permutation; non-slice edges stay put.
  const p = permFromIndex(idx, 4, new Array(4));
  let k = 0;
  for (let j = 0; j < 12; j++) if (c.ep[j] >= 8) c.ep[j] = 8 + p[k++];
  return c;
};

/** Breadth-first exact distances from solved over a coordinate product. */
function bfsDist(size, moves, next) {
  const dist = new Uint8Array(size).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = dist[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (dist[j] === 255) {
        dist[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return dist;
}

const ALL18 = Array.from({ length: 18 }, (_, m) => m);

export function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(N_TWIST, twistSet, twistGet, applyTwist);
  T.flip = buildMoveTable(N_FLIP, flipSet, flipGet, applyFlip);
  T.slice = buildMoveTable(N_SLICE, sliceSet, sliceGet, applySlice);
  T.cp2 = buildMoveTable2(N_CP, cpSet, cpGet, applyCp);
  T.ep2 = buildMoveTable2(N_EP, epSet, epGet, applyEp);
  T.sp2 = buildMoveTable2(N_SP, spSet, spGet, applyEp);
  T.twistSlice = bfsDist(N_TWIST * N_SLICE, ALL18, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  });
  T.flipSlice = bfsDist(N_FLIP * N_SLICE, ALL18, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  });
  T.cpSp = bfsDist(N_CP * N_SP, MOVES2, (i, m) => {
    const sp = i % N_SP;
    const cp = (i / N_SP) | 0;
    return T.cp2[cp * 18 + m] * N_SP + T.sp2[sp * 18 + m];
  });
  T.epSp = bfsDist(N_EP * N_SP, MOVES2, (i, m) => {
    const sp = i % N_SP;
    const ep = (i / N_SP) | 0;
    return T.ep2[ep * 18 + m] * N_SP + T.sp2[sp * 18 + m];
  });
  T.ready = true;
}

// ---------------------------------------------------------------- search

/** Moves allowed after a move of face `last` (6 = none): no face twice running, opposite faces only U D, R L, F B. */
function nextMoves(last, moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (last !== 6 && (face === last || face === last - 3)) continue;
    out.push(m);
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => nextMoves(last, ALL18));
const NEXT2 = Array.from({ length: 7 }, (_, last) => nextMoves(last, MOVES2));

/**
 * The shortest solution of `cube` found within `nodes` search nodes, of
 * length at most `maxLength`. Returns { moves: number[] | null, nodes }.
 * Phase-1 depth is capped at `maxD1`: two-phase solutions that improve on
 * the best almost always have a short phase 1 (the phase-2 half then has
 * room), so deep phase-1 enumeration only burns the budget.
 * With a big enough budget a solution is always found (two-phase always has
 * one of at most 22 moves); with a small one it may return null, and the
 * caller retries with more — never unbounded.
 */
export function solveBudgeted(cube, nodes, reverseOrder = false, maxLength = 22, maxD1 = 13) {
  initTables();
  const twist0 = twistGet(cube);
  const flip0 = flipGet(cube);
  const slice0 = sliceGet(cube);
  const path = new Int8Array(48);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (tw, fl, sl) => {
    const a = T.twistSlice[tw * N_SLICE + sl];
    const b = T.flipSlice[fl * N_SLICE + sl];
    return a > b ? a : b;
  };
  const dist2 = (cp, ep, sp) => {
    const a = T.cpSp[cp * N_SP + sp];
    const b = T.epSp[ep * N_SP + sp];
    return a > b ? a : b;
  };

  function phase2(depth, togo, cp, ep, sp, last) {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
    if (dist2(cp, ep, sp) > togo) return false;
    const next = NEXT2[last];
    if (reverseOrder) {
      for (let k = next.length - 1; k >= 0; k--) {
        const m = next[k];
        path[depth] = m;
        if (phase2(depth + 1, togo - 1, T.cp2[cp * 18 + m], T.ep2[ep * 18 + m], T.sp2[sp * 18 + m], (m / 3) | 0)) return true;
        if (stop) return false;
      }
    } else {
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        path[depth] = m;
        if (phase2(depth + 1, togo - 1, T.cp2[cp * 18 + m], T.ep2[ep * 18 + m], T.sp2[sp * 18 + m], (m / 3) | 0)) return true;
        if (stop) return false;
      }
    }
    return false;
  }

  function startPhase2(d1) {
    const end = cloneCube(cube);
    for (let i = 0; i < d1; i++) applyMove(end, path[i]);
    const cp = cpGet(end);
    const ep = epGet(end);
    const sp = spGet(end);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(cp, ep, sp);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, cp, ep, sp, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, tw, fl, sl, last) {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (togo === 0) {
      if (dist1(tw, fl, sl) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(tw, fl, sl) > togo) return;
    const next = NEXT1[last];
    if (reverseOrder) {
      for (let k = next.length - 1; k >= 0; k--) {
        const m = next[k];
        path[depth] = m;
        phase1(depth + 1, togo - 1, T.twist[tw * 18 + m], T.flip[fl * 18 + m], T.slice[sl * 18 + m], (m / 3) | 0);
        if (stop) return;
      }
    } else {
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        path[depth] = m;
        phase1(depth + 1, togo - 1, T.twist[tw * 18 + m], T.flip[fl * 18 + m], T.slice[sl * 18 + m], (m / 3) | 0);
        if (stop) return;
      }
    }
  }

  for (let d1 = dist1(twist0, flip0, slice0); d1 < bestLen && d1 <= maxD1 && !stop; d1++) {
    phase1(0, d1, twist0, flip0, slice0, 6);
  }
  return { moves: best, nodes: Math.min(spent, nodes) };
}

/** Combines adjacent same-face turns (U U -> U2, U U' -> nothing). Pure cleanup. */
export function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const last = out.length - 1;
    if (last >= 0 && ((out[last] / 3) | 0) === ((m / 3) | 0)) {
      // Quarter turns add mod 4 (power 0 = 1, 1 = 2, 2 = 3 quarter turns).
      const total = (((out[last] % 3) + 1 + ((m % 3) + 1)) % 4);
      if (total === 0) out.pop();
      else out[last] = ((m / 3) | 0) * 3 + (total - 1);
    } else {
      out.push(m);
    }
  }
  return out;
}

/**
 * Solves one cube. View 0 (the cube as-is) gets the largest share, enough to
 * find a first solution; the other views (inverse, reversed move order) then
 * only look for strictly shorter solutions, sharing the current best length.
 * If view 0 finds nothing, it is retried with a bounded, growing budget.
 * Every budget is a node count, never the clock, so the result is
 * deterministic; no search here is unbounded.
 */
export function solveCube(cube, nodesPerCube, views = 4) {
  initTables();
  const viewList = [
    { invert: false, reverse: false },
    { invert: true, reverse: false },
    { invert: false, reverse: true },
    { invert: true, reverse: true },
  ].slice(0, views);
  let best = null;
  let bestLen = 23;
  const take = (moves, invert) => {
    if (moves === null) return;
    let sol = invert ? moves.map(invertMove).reverse() : moves;
    sol = simplify(sol);
    if (sol.length < bestLen) {
      best = sol;
      bestLen = sol.length;
    }
  };
  // View 0 first, with one bounded retry if it finds nothing (a first
  // solution normally costs well under a million nodes; the retry is only
  // a safety net for a pathological cube, and it is capped).
  let budget0 = Math.max(200000, Math.floor(nodesPerCube * 0.4));
  for (let attempt = 0; attempt < 2 && best === null; attempt++) {
    const { moves } = solveBudgeted(cube, budget0, false, 22);
    take(moves, false);
    budget0 *= 4;
  }
  // Remaining views improve on the best so far (strictly shorter only).
  const perView = Math.max(1000, Math.floor(nodesPerCube * 0.6 / Math.max(1, viewList.length - 1)));
  for (let vi = 1; vi < viewList.length; vi++) {
    const v = viewList[vi];
    const target = v.invert ? invertCube(cube) : cube;
    const { moves } = solveBudgeted(target, perView, v.reverse, bestLen - 1);
    take(moves, v.invert);
  }
  return best;
}

/** Test hooks (dev only): coordinates, move tables and pruning tables. */
export const DEV = {
  twistGet, twistSet, flipGet, flipSet, sliceGet, sliceSet,
  cpGet, cpSet, epGet, epSet, spGet, spSet,
  applyMove, cloneCube, solvedCube, tables: T, MOVES2,
};
