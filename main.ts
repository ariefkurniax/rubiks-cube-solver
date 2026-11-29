// A two-phase (Kociemba) Rubik's Cube solver, written from scratch for the
// make.fun "Build the best Rubik's Cube solver" bounty (rubiks-cube-solver-01).
//
// Phase 1 drives the cube into the G1 subgroup (all pieces oriented, the four
// UD-slice edges inside the UD slice) using the twist / flip / slice
// coordinates with pruning tables generated at startup. Phase 2 solves inside
// G1 with the corner-permutation / edge-permutation / slice-permutation
// coordinates. Several phase-1 solutions are tried and the shortest total
// solution is kept. All search budgets are node counts, never wall time, so
// two runs write identical bytes.
//
// Move numbering: move = face * 3 + power, faces U R F D L B, power 0 = a
// clockwise quarter turn, 1 = a half turn, 2 = a counter-clockwise quarter.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACE_NAMES = 'URFDLB';
const MOVE_NAMES: string[] = [];
for (let f = 0; f < 6; f++)
  for (let p = 0; p < 3; p++)
    MOVE_NAMES.push(FACE_NAMES[f] + (p === 0 ? '' : p === 1 ? '2' : "'"));

// ---------------------------------------------------------------------------
// Cubie model. A cube is cp[8]/co[8] corners and ep[12]/eo[12] edges.
// Corner slots: URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edge slots:   UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// A quarter turn is stored as: the cubie now at slot i came from slot
// cp[i], with orientation change co[i] (corners) / eo[i] (edges).
// ---------------------------------------------------------------------------
type Turn = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

// Quarter turns, one per face, derived from the geometry of the cube: a face
// turn cycles the four corners and four edges touching that face.
const QUARTER: Turn[] = [
  // U: corners URF<-UBR<-ULB<-UFL; edges UR<-UB<-UL<-UF.
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) },
  // R: corners URF<-DFR<-DRB<-UBR; edges UR<-FR<-DR<-BR.
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: new Array(12).fill(0) },
  // F: corners URF<-UFL<-DLF<-DFR; edges UF<-FL<-DF<-FR; F flips UF, DF, FR, FL.
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D: corners DFR<-DLF<-DBL<-DRB; edges DR<-DF<-DL<-DB.
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: new Array(12).fill(0) },
  // L: corners UFL<-ULB<-DBL<-DLF; edges UL<-BL<-DL<-FL.
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: new Array(12).fill(0) },
  // B: corners ULB<-UBR<-DRB<-DBL; edges UB<-BR<-DB<-BL; B flips UB, DB, BL, BR.
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two turns: apply a, then b.
function composeTurn(a: Turn, b: Turn): Turn {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// All 18 moves: quarter, half (quarter twice), counter-quarter (thrice).
const MOVES: Turn[] = [];
for (let f = 0; f < 6; f++) {
  const q = QUARTER[f];
  MOVES.push(q);
  MOVES.push(composeTurn(q, q));
  MOVES.push(composeTurn(composeTurn(q, q), q));
}

// Apply move m to cubie arrays in place (via scratch arrays).
function applyMove(cp: number[], co: number[], ep: number[], eo: number[], m: number): void {
  const t = MOVES[m];
  const ncp = new Array(8); const nco = new Array(8);
  const nep = new Array(12); const neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[t.cp[i]]; nco[i] = (co[t.cp[i]] + t.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[t.ep[i]]; neo[i] = (eo[t.ep[i]] + t.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie conversion (Kociemba order U,R,F,D,L,B).
// ---------------------------------------------------------------------------
const CF: number[][] = (() => {
  const f = (face: string, n: number) => 9 * FACE_NAMES.indexOf(face) + n - 1;
  return [
    [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
    [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
    [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
    [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
  ];
})();
const EF: number[][] = (() => {
  const f = (face: string, n: number) => 9 * FACE_NAMES.indexOf(face) + n - 1;
  return [
    [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
    [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
    [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
  ];
})();
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function faceletsToCubie(s: string): { cp: number[]; co: number[]; ep: number[]; eo: number[] } {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const colors = CF[i].map((p) => s[p]).join('');
    let cubie = -1; let ori = 0;
    for (let j = 0; j < 8; j++) {
      for (let k = 0; k < 3; k++) {
        if (CORNER_COLOR[j] === colors.slice(k) + colors.slice(0, k)) { cubie = j; ori = k; }
      }
    }
    if (cubie < 0) throw new Error('bad corner facelets');
    cp[i] = cubie; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const colors = EF[i].map((p) => s[p]).join('');
    let edge = -1; let ori = 0;
    for (let j = 0; j < 12; j++) {
      if (EDGE_COLOR[j] === colors) { edge = j; ori = 0; break; }
      if (EDGE_COLOR[j] === colors[1] + colors[0]) { edge = j; ori = 1; break; }
    }
    if (edge < 0) throw new Error('bad edge facelets');
    ep[i] = edge; eo[i] = ori;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. factorials / binomials, then encode/decode for each coordinate.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}
// binomial C(n, k) for k up to 4, n up to 12 (0 when k > n or k < 0)
function Cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  return BINOM[n][k];
}

// Corner twist: base-3 over the first seven corners (the eighth is forced).
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistToCo(t: number, co: number[]): void {
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
}

// Edge flip: base-2 over the first eleven edges.
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f: number, eo: number[]): void {
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
}

// UD-slice coordinate: colex rank of the four slice-edge slots (0..494)
// times 24 plus the factorial rank of the slice edges' order (0..23).
function sliceOf(ep: number[]): number {
  let rank = 0; let seen = 0;
  const order: number[] = [];
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) { rank += Cnk(i, seen + 1); seen++; order.push(ep[i] - 8); }
  }
  let perm = 0;
  for (let i = 0; i < 4; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (order[j] < order[i]) smaller++;
    perm += smaller * FACT[3 - i];
  }
  // Complement the colex rank so the solved state (slice edges in their
  // home slots 8..11) encodes to 0, the pruning tables' root.
  return (494 - rank) * 24 + perm;
}
function sliceToEp(s: number, ep: number[]): void {
  const perm = s % 24; let rank = 494 - ((s / 24) | 0);
  // Recover the four slot positions from the colex rank.
  const slots: number[] = [];
  let need = 4;
  for (let i = 11; i >= 0 && need > 0; i--) {
    const c = Cnk(i, need);
    if (rank >= c) { rank -= c; slots.push(i); need--; }
  }
  slots.reverse();
  // Recover the order of the four slice edges from the factorial rank.
  const vals = [0, 1, 2, 3]; const order: number[] = [];
  let p = perm;
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i]; const idx = (p / f) | 0; p %= f;
    order.push(vals.splice(idx, 1)[0]);
  }
  // Fill the non-slice slots with the UD edges in order.
  let ud = 0;
  for (let i = 0; i < 12; i++) ep[i] = -1;
  for (let i = 0; i < 4; i++) ep[slots[i]] = order[i] + 8;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = ud++;
}

// Corner permutation: factorial rank of cp (0..40319).
function cPermOf(cp: number[]): number {
  let p = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (cp[j] < cp[i]) smaller++;
    p += smaller * FACT[7 - i];
  }
  return p;
}
function cPermToCp(p: number, cp: number[]): void {
  const vals = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i]; const idx = (p / f) | 0; p %= f;
    cp[i] = vals.splice(idx, 1)[0];
  }
}

// Edge permutation of the eight UD edges (slots 0..7), factorial rank.
function ePermOf(ep: number[]): number {
  let p = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (ep[j] < ep[i]) smaller++;
    p += smaller * FACT[7 - i];
  }
  return p;
}
function ePermToEp(p: number, ep: number[]): void {
  const vals = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i]; const idx = (p / f) | 0; p %= f;
    ep[i] = vals.splice(idx, 1)[0];
  }
  for (let i = 8; i < 12; i++) ep[i] = i;
}

// Slice-edge permutation inside the slice (slots 8..11), factorial rank.
function slicePermOf(ep: number[]): number {
  let p = 0;
  for (let i = 0; i < 4; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (ep[8 + j] - 8 < ep[8 + i] - 8) smaller++;
    p += smaller * FACT[3 - i];
  }
  return p;
}

// ---------------------------------------------------------------------------
// Move tables (built once at startup from the cubie moves above).
// ---------------------------------------------------------------------------
const ID_CP = [0, 1, 2, 3, 4, 5, 6, 7];
const ID_EP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const ZERO8 = new Array(8).fill(0);
const ZERO12 = new Array(12).fill(0);

let twistMove: Int32Array; let flipMove: Int32Array; let sliceMove: Int32Array;
let cPermMove: Int32Array; let ePermMove: Int32Array; let slicePermMove: Int32Array;
let twistPrun: Int8Array; let flipPrun: Int8Array; let slicePrun: Int8Array;
let twistFlipPrun: Int8Array;
let cPermPrun: Int8Array; let ePermPrun: Int8Array; let slicePermPrun: Int8Array;
let cornSlicePrun: Int8Array; let edgeSlicePrun: Int8Array;

// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (as 18-move indices).
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

function buildTables(): void {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);

  twistMove = new Int32Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) { cp[i] = ID_CP[i]; }
      const cc = co.slice();
      applyMove(cp, cc, ID_EP.slice(), ZERO12.slice(), m);
      twistMove[t * 18 + m] = twistOf(cc);
    }
  }

  flipMove = new Int32Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    flipToEo(f, eo);
    for (let m = 0; m < 18; m++) {
      const ee = eo.slice();
      applyMove(ID_CP.slice(), ZERO8.slice(), ID_EP.slice(), ee, m);
      flipMove[f * 18 + m] = flipOf(ee);
    }
  }

  sliceMove = new Int32Array(11880 * 18);
  for (let s = 0; s < 11880; s++) {
    sliceToEp(s, ep);
    for (let m = 0; m < 18; m++) {
      const ee = ep.slice();
      applyMove(ID_CP.slice(), ZERO8.slice(), ee, ZERO12.slice(), m);
      sliceMove[s * 18 + m] = sliceOf(ee);
    }
  }

  cPermMove = new Int32Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    cPermToCp(p, cp);
    for (let k = 0; k < 10; k++) {
      const cc = cp.slice();
      applyMove(cc, ZERO8.slice(), ID_EP.slice(), ZERO12.slice(), P2_MOVES[k]);
      cPermMove[p * 10 + k] = cPermOf(cc);
    }
  }

  ePermMove = new Int32Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    ePermToEp(p, ep);
    for (let k = 0; k < 10; k++) {
      const ee = ep.slice();
      applyMove(ID_CP.slice(), ZERO8.slice(), ee, ZERO12.slice(), P2_MOVES[k]);
      ePermMove[p * 10 + k] = ePermOf(ee);
    }
  }

  slicePermMove = new Int32Array(24 * 10);
  for (let p = 0; p < 24; p++) {
    for (let i = 0; i < 12; i++) ep[i] = i;
    const vals = [8, 9, 10, 11]; let q = p;
    for (let i = 0; i < 4; i++) {
      const f = FACT[3 - i]; const idx = (q / f) | 0; q %= f;
      ep[8 + i] = vals.splice(idx, 1)[0];
    }
    for (let k = 0; k < 10; k++) {
      const ee = ep.slice();
      applyMove(ID_CP.slice(), ZERO8.slice(), ee, ZERO12.slice(), P2_MOVES[k]);
      slicePermMove[p * 10 + k] = slicePermOf(ee);
    }
  }
}

// Breadth-first pruning table: prun[v] = moves from v back to 0.
function buildPrun(size: number, moveTable: Int32Array, nMoves: number): Int8Array {
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  prun[0] = 0; queue[0] = 0;
  let head = 0; let tail = 1;
  while (head < tail) {
    const v = queue[head++]; const d = prun[v] + 1;
    for (let m = 0; m < nMoves; m++) {
      const nv = moveTable[v * nMoves + m];
      if (prun[nv] < 0) { prun[nv] = d; queue[tail++] = nv; }
    }
  }
  return prun;
}

function buildPruning(): void {
  twistPrun = buildPrun(2187, twistMove, 18);
  flipPrun = buildPrun(2048, flipMove, 18);
  slicePrun = buildPrun(11880, sliceMove, 18);
  twistFlipPrun = buildTwistFlipPrun();
  cPermPrun = buildPrun(40320, cPermMove, 10);
  ePermPrun = buildPrun(40320, ePermMove, 10);
  slicePermPrun = buildPrun(24, slicePermMove, 10);
  cornSlicePrun = buildPairPrun(40320, cPermMove, 24, slicePermMove);
  edgeSlicePrun = buildPairPrun(40320, ePermMove, 24, slicePermMove);
}

// Combined pruning table for a pair of coordinates (a of size na, b of size
// nb): BFS over the joint state a*nb+b, much stronger than either alone.
function buildPairPrun(na: number, moveA: Int32Array, nb: number, moveB: Int32Array): Int8Array {
  const N = na * nb;
  const prun = new Int8Array(N).fill(-1);
  const queue = new Int32Array(N);
  prun[0] = 0; queue[0] = 0;
  let head = 0; let tail = 1;
  while (head < tail) {
    const v = queue[head++];
    const a = (v / nb) | 0; const b = v % nb;
    const d = prun[v] + 1;
    for (let m = 0; m < 10; m++) {
      const nv = moveA[a * 10 + m] * nb + moveB[b * 10 + m];
      if (prun[nv] < 0) { prun[nv] = d; queue[tail++] = nv; }
    }
  }
  return prun;
}

// Combined twist+flip pruning table (2187 x 2048 states): a much stronger
// phase-1 heuristic than the two tables apart, built by BFS over the pair.
function buildTwistFlipPrun(): Int8Array {
  const N = 2187 * 2048;
  const prun = new Int8Array(N).fill(-1);
  const queue = new Int32Array(N);
  prun[0] = 0; queue[0] = 0;
  let head = 0; let tail = 1;
  while (head < tail) {
    const v = queue[head++];
    const tw = (v / 2048) | 0; const fl = v % 2048;
    const d = prun[v] + 1;
    for (let m = 0; m < 18; m++) {
      const nv = twistMove[tw * 18 + m] * 2048 + flipMove[fl * 18 + m];
      if (prun[nv] < 0) { prun[nv] = d; queue[tail++] = nv; }
    }
  }
  return prun;
}

// ---------------------------------------------------------------------------
// Search. Both phases use iterative-deepening DFS (IDA*) with the pruning
// tables as the heuristic, counting nodes (never wall time) for budgets.
// ---------------------------------------------------------------------------
function oppFace(f: number): number { return f ^ 3; }

interface Budget { n: number; }

// Collect up to maxSols phase-1 solutions of exactly `depth` moves.
// Returns 'done' when the whole tree at this depth was explored, 'abort'
// when the node budget ran out, 'full' when maxSols were collected.
function p1Collect(tw: number, fl: number, sl: number, depth: number, maxSols: number,
    budget: Budget, sols: number[][], path: number[]): string {
  const h = Math.max(twistFlipPrun[tw * 2048 + fl], slicePrun[sl]);
  if (h > depth) return 'done';
  if (depth === 0) {
    if (tw === 0 && fl === 0 && sl === 0) { sols.push(path.slice()); return sols.length >= maxSols ? 'full' : 'done'; }
    return 'done';
  }
  const lastFace = path.length ? (path[path.length - 1] / 3) | 0 : -1;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && oppFace(face) === lastFace && face < lastFace) continue;
    if (--budget.n < 0) return 'abort';
    path.push(m);
    const r = p1Collect(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
      depth - 1, maxSols, budget, sols, path);
    path.pop();
    if (r !== 'done') return r;
  }
  return 'done';
}

// Find the shortest phase-2 solution of at most `cap` moves (iterative
// deepening). Returns the move list (in P2 move indices) or null.
function p2Search(cp2: number, ep2: number, sp2: number, cap: number, budget: Budget): number[] | null {
  const h0 = Math.max(cornSlicePrun[cp2 * 24 + sp2], edgeSlicePrun[ep2 * 24 + sp2]);
  const path: number[] = [];
  for (let depth = h0; depth <= cap; depth++) {
    const r = p2Dfs(cp2, ep2, sp2, depth, budget, path);
    if (r === 'found') return path.slice();
    if (r === 'abort') return null;
  }
  return null;
}

function p2Dfs(cp2: number, ep2: number, sp2: number, depth: number, budget: Budget, path: number[]): string {
  const h = Math.max(cornSlicePrun[cp2 * 24 + sp2], edgeSlicePrun[ep2 * 24 + sp2]);
  if (h > depth) return 'pruned';
  if (depth === 0) return (cp2 === 0 && ep2 === 0 && sp2 === 0) ? 'found' : 'pruned';
  const lastFace = path.length ? (P2_MOVES[path[path.length - 1]] / 3) | 0 : -1;
  for (let k = 0; k < 10; k++) {
    const face = (P2_MOVES[k] / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && oppFace(face) === lastFace && face < lastFace) continue;
    if (--budget.n < 0) return 'abort';
    path.push(k);
    const r = p2Dfs(cPermMove[cp2 * 10 + k], ePermMove[ep2 * 10 + k], slicePermMove[sp2 * 10 + k],
      depth - 1, budget, path);
    if (r === 'found') return 'found';
    path.pop();
    if (r === 'abort') return 'abort';
  }
  return 'pruned';
}

// Node budgets (tuned on the practice set; the whole set must stay well
// under the 60s wall on a 1-CPU container).
const NODES_PER_CUBE = 100000000;
const P1_NODES_PER_DEPTH = 40000000;
const P2_NODES_PER_TRY = 20000000;
const MAX_P1_SOLS = 400;

// Merge adjacent moves on the same face (can happen where phase 1 meets
// phase 2): powers add mod 4, 0 cancels.
function simplify(moves: number[]): number[] {
  const pw = (m: number) => (m % 3 === 2 ? 3 : (m % 3) + 1);
  const out: number[] = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (out.length && ((out[out.length - 1] / 3) | 0) === f) {
      const sum = (pw(out.pop()!) + pw(m)) % 4;
      if (sum === 1) out.push(f * 3 + 0);
      else if (sum === 2) out.push(f * 3 + 1);
      else if (sum === 3) out.push(f * 3 + 2);
    } else out.push(m);
  }
  return out;
}

function solveCube(cp0: number[], co0: number[], ep0: number[], eo0: number[]): number[] {
  const tw0 = twistOf(co0); const fl0 = flipOf(eo0); const sl0 = sliceOf(ep0);
  const budget: Budget = { n: NODES_PER_CUBE };
  let best: number[] | null = null;
  const h1 = Math.max(twistFlipPrun[tw0 * 2048 + fl0], slicePrun[sl0]);
  let firstSolDepth = -1;
  // G1 states already tried (across depths): a repeat would redo the same
  // phase-2 search with a longer or equal phase 1, so it is skipped.
  const seen = new Set<number>();
  // Phase-1 depths from the heuristic up; several phase-1 solutions compete
  // on their phase-2 length. Each attempt is node-capped; the shared budget
  // is charged for what each attempt actually used.
  for (let d1 = h1; d1 <= 12 && budget.n > 0; d1++) {
    const cap1 = Math.min(P1_NODES_PER_DEPTH, budget.n);
    const b1: Budget = { n: cap1 };
    const sols: number[][] = [];
    p1Collect(tw0, fl0, sl0, d1, MAX_P1_SOLS, b1, sols, []);
    budget.n -= (cap1 - b1.n);
    if (sols.length && firstSolDepth < 0) firstSolDepth = d1;
    // Skip phase-1 solutions that reach a G1 state already tried: they
    // would repeat the same phase-2 search.
    for (const p1 of sols) {
      const cp = cp0.slice(); const co = co0.slice();
      const ep = ep0.slice(); const eo = eo0.slice();
      for (const m of p1) applyMove(cp, co, ep, eo, m);
      const cp2 = cPermOf(cp); const ep2 = ePermOf(ep); const sp2 = slicePermOf(ep);
      const key = (cp2 * 40320 + ep2) * 24 + sp2;
      if (seen.has(key)) continue;
      seen.add(key);
      const cap = best ? best.length - 1 - p1.length : 26 - p1.length;
      if (cap < 0) continue;
      const cap2 = Math.min(P2_NODES_PER_TRY, budget.n);
      const b2: Budget = { n: cap2 };
      const p2 = p2Search(cp2, ep2, sp2, cap, b2);
      budget.n -= (cap2 - b2.n);
      if (p2) {
        const total = simplify(p1.concat(p2.map((k) => P2_MOVES[k])));
        if (!best || total.length < best.length) best = total;
      }
      if (budget.n <= 0) break;
    }
    if (best && best.length <= 19) break;
    if (best && firstSolDepth >= 0 && d1 >= firstSolDepth + 3) break;
  }
  if (best) return best;
  // Emergency fallback: phase-1 depth 12, then phase 2 up to depth 18, with
  // generous budgets. A solution always exists at those depths.
  for (let d1 = 10; d1 <= 12; d1++) {
    const b1: Budget = { n: 5000000 };
    const sols: number[][] = [];
    p1Collect(tw0, fl0, sl0, d1, 1, b1, sols, []);
    for (const p1 of sols) {
      const cp = cp0.slice(); const co = co0.slice();
      const ep = ep0.slice(); const eo = eo0.slice();
      for (const m of p1) applyMove(cp, co, ep, eo, m);
      const b2: Budget = { n: 10000000 };
      const p2 = p2Search(cPermOf(cp), ePermOf(ep), slicePermOf(ep), 18, b2);
      if (p2) return simplify(p1.concat(p2.map((k) => P2_MOVES[k])));
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Entry point: solve every instance in the input directory.
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();
buildPruning();

for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const { cp, co, ep, eo } = faceletsToCubie(facelets);
  const moves = solveCube(cp, co, ep, eo);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
