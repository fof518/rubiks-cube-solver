// Rubik's Cube solver — my own implementation of Herbert Kociemba's two-phase
// algorithm, written from scratch for the make.fun bounty
// "Build the best Rubik's Cube solver, 29 November 2026".
//
// Protocol (from the kit): the program reads MAKEFUN_INPUT_DIR/<id>/cube.txt
// (a 54-letter facelet string, Kociemba order, faces U R F D L B) for 10 cubes
// and writes MAKEFUN_OUTPUT_DIR/<id>/solution.txt (moves separated by spaces,
// half-turn metric). One run must finish all 10 cubes in 60 seconds, and two
// runs must write identical bytes.
//
// How it works: phase 1 searches (iterative deepening, admissible pruning
// tables) for a short sequence that orients every corner and edge and puts the
// four middle-slice edges into the middle slice. Phase 2 then solves inside
// that subgroup with the moves U, U2, U', D, D2, D', R2, F2, L2, B2. The
// search first secures a solution of at most 22 moves, then keeps looking for
// shorter ones until a fixed node budget is spent, so the answer is always
// valid and usually well under 22 moves. Everything is counted in search
// nodes, never in wall-clock time, so the output is deterministic.
//
// No dependencies, no network, no randomness. Pure JavaScript in a .ts file
// (no TypeScript-only syntax, so Node's type stripping runs it as-is).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model
// Faces U R F D L B = 0..5. A move number is face*3 + power (0 quarter turn
// clockwise seen from outside that face, 1 half turn, 2 counter-clockwise).
const FACES = 'URFDLB';
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six quarter turns as cubie permutations / orientation deltas. Corners
// are URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges UR UF UL UB DR DF DL DB
// FR FL BL BR (0..11). new[to] = old[cp[to]], orientation adds co/eo[to].
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// A cube state: cp/co for corners, ep/eo for edges. Arrays are plain JS
// arrays of small ints; the search below works on coordinates, this is only
// for parsing the input and for building the tables.
function solvedState() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneState(s) {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}

// Facelet positions: f(face, n) = index in the 54-letter string (n is 1..9,
// row by row as the face is seen from outside, U up for the side faces).
const fpos = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fpos('U', 9), fpos('R', 1), fpos('F', 3)], [fpos('U', 7), fpos('F', 1), fpos('L', 3)],
  [fpos('U', 1), fpos('L', 1), fpos('B', 3)], [fpos('U', 3), fpos('B', 1), fpos('R', 3)],
  [fpos('D', 3), fpos('F', 9), fpos('R', 7)], [fpos('D', 1), fpos('L', 9), fpos('F', 7)],
  [fpos('D', 7), fpos('B', 9), fpos('L', 7)], [fpos('D', 9), fpos('R', 9), fpos('B', 7)],
];
const EDGE_FACELET = [
  [fpos('U', 6), fpos('R', 2)], [fpos('U', 8), fpos('F', 2)], [fpos('U', 4), fpos('L', 2)], [fpos('U', 2), fpos('B', 2)],
  [fpos('D', 6), fpos('R', 8)], [fpos('D', 2), fpos('F', 8)], [fpos('D', 4), fpos('L', 8)], [fpos('D', 8), fpos('B', 8)],
  [fpos('F', 6), fpos('R', 4)], [fpos('F', 4), fpos('L', 6)], [fpos('B', 6), fpos('L', 4)], [fpos('B', 4), fpos('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The facelet string of a state (used to validate parsing).
function toFacelets(s) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
  return out.join('');
}
// Parse a 54-letter facelet string into cubie form, or null if it is not a
// reachable cube.
function fromFacelets(str) {
  if (typeof str !== 'string' || !/^[URFDLB]{54}$/.test(str)) return null;
  for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACES[i]) return null;
  const s = solvedState();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && str[CORNER_FACELET[i][ori]] !== 'U' && str[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = str[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = str[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === str[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    s.cp[i] = j; s.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = str[EDGE_FACELET[i][0]]; const b = str[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    s.ep[i] = j; s.eo[i] = o;
  }
  // Cube-group invariants: a reachable cube must satisfy all three, but
  // the facelet round-trip above does not check them (e.g. two swapped
  // corners parse fine yet are unsolvable). Reject fast instead of burning
  // two full node budgets on an impossible cube.
  let coSum = 0; for (const c of s.co) coSum += c; if (coSum % 3 !== 0) return null;
  let eoSum = 0; for (const e of s.eo) eoSum += e; if (eoSum % 2 !== 0) return null;
  if (cornerParity(s) !== edgeParity(s)) return null;
  if (toFacelets(s) !== str) return null;
  return s;
}

// ------------------------------------------------------- combinatorics helpers
// Binomial coefficients C(n,k) for n<=12, exact in floating point.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) CNK[n][k] = (k < 0 || k > n) ? 0 : (k === 0 || k === n) ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];

// Rank of an ascending combination pos[0..k-1] (positions in 0..N-1):
// sum of C(pos[i], i+1). Inverse below.
function combRank(pos) { let r = 0; for (let i = 0; i < pos.length; i++) r += CNK[pos[i]][i + 1]; return r; }
function combUnrank(rank, k, n) {
  const pos = new Array(k); let r = rank;
  for (let i = k - 1; i >= 0; i--) { let p = i; while (p + 1 < n && CNK[p + 1][i + 1] <= r) p++; pos[i] = p; r -= CNK[p][i + 1]; }
  return pos;
}
// Same rank, but positions counted from the end of a 12-slot row: q[i] =
// 11 - pos[k-1-i]. Positions 8,9,10,11 (the middle slice) rank 0, which is
// exactly what phase 2 needs: there the FRtoBR coordinate is just the
// permutation of the four middle edges, 0..23.
function combRankFromEnd(pos) {
  const k = pos.length, q = new Array(k);
  for (let i = 0; i < k; i++) q[i] = 11 - pos[k - 1 - i];
  return combRank(q);
}
function combUnrankFromEnd(rank, k, n) {
  const q = combUnrank(rank, k, n), pos = new Array(k);
  for (let i = 0; i < k; i++) pos[i] = (n - 1) - q[k - 1 - i];
  return pos;
}
// Lehmer-code rank / unrank of a permutation seq of 0..n-1.
function permRank(seq) {
  let r = 0;
  for (let i = 0; i < seq.length; i++) { let c = 0; for (let j = i + 1; j < seq.length; j++) if (seq[j] < seq[i]) c++; r += c * FACT[seq.length - 1 - i]; }
  return r;
}
function permUnrank(rank, n) {
  const avail = new Uint8Array(n).fill(1);
  const out = new Array(n); let r = rank;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i]; const idx = (r / f) | 0; r -= idx * f;
    let c = -1;
    for (let j = 0; j < n; j++) if (avail[j]) { c++; if (c === idx) { out[i] = j; avail[j] = 0; break; } }
  }
  return out;
}

// ------------------------------------------------------- fast cubie moves
// Scratch buffers so table building does not allocate per move.
const _cp = new Array(8), _co = new Array(8), _ep = new Array(12), _eo = new Array(12);
function quarterTurnFast(s, f) {
  const b = BASIC[f];
  for (let i = 0; i < 8; i++) { _cp[i] = s.cp[b.cp[i]]; _co[i] = (s.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { _ep[i] = s.ep[b.ep[i]]; _eo[i] = (s.eo[b.ep[i]] + b.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { s.cp[i] = _cp[i]; s.co[i] = _co[i]; }
  for (let i = 0; i < 12; i++) { s.ep[i] = _ep[i]; s.eo[i] = _eo[i]; }
}
function applyMoveFast(s, m) {
  const f = (m / 3) | 0, times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurnFast(s, f);
}
function edgeParity(s) {
  let inv = 0;
  for (let i = 11; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (s.ep[j] > s.ep[i]) inv++;
  return inv % 2;
}
function cornerParity(s) {
  let inv = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (s.cp[j] > s.cp[i]) inv++;
  return inv % 2;
}

// ------------------------------------------------------- coordinates
// twist: corner orientations co[0..6] as a base-3 number, 0..2186.
// flip:  edge orientations eo[0..10] as a base-2 number, 0..2047.
// FRtoBR: positions of the four middle edges (FR,FL,BL,BR) ranked from the
//   end, times 24, plus their permutation, 0..11879. Slice = coord/24.
// URFtoDLF: positions of corners 0..5 among the 8 corners, times 720, plus
//   their permutation, 0..20159.
// URtoDF: positions of edges 0..5 among the eight U/D edge slots, times 720,
//   plus their permutation, 0..20159. Only meaningful for phase-2 states
//   (middle edges stay in the slice), which is all phase 2 ever sees.
function twistGet(s) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + s.co[i]; return v; }
function twistSet(s, v) { let sum = 0; for (let i = 6; i >= 0; i--) { s.co[i] = v % 3; sum += s.co[i]; v = (v / 3) | 0; } s.co[7] = (3 - (sum % 3)) % 3; }
function flipGet(s) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + s.eo[i]; return v; }
function flipSet(s, v) { let sum = 0; for (let i = 10; i >= 0; i--) { s.eo[i] = v % 2; sum += s.eo[i]; v = (v / 2) | 0; } s.eo[11] = (2 - (sum % 2)) % 2; }
function frtoBrGet(s) {
  const pos = [], seq = [];
  for (let i = 0; i < 12; i++) if (s.ep[i] >= 8) { pos.push(i); seq.push(s.ep[i] - 8); }
  return combRankFromEnd(pos) * 24 + permRank(seq);
}
function frtoBrSet(s, idx) {
  const pos = combUnrankFromEnd((idx / 24) | 0, 4, 12), ord = permUnrank(idx % 24, 4);
  const inSlice = new Uint8Array(12); const ordAt = new Int8Array(12);
  for (let k = 0; k < 4; k++) { inSlice[pos[k]] = 1; ordAt[pos[k]] = ord[k]; }
  let r = 0;
  for (let i = 0; i < 12; i++) s.ep[i] = inSlice[i] ? 8 + ordAt[i] : r++;
  for (let i = 0; i < 12; i++) s.eo[i] = 0;
}
function urfGet(s) {
  const pos = [], seq = [];
  for (let i = 0; i < 8; i++) if (s.cp[i] <= 5) { pos.push(i); seq.push(s.cp[i]); }
  return combRank(pos) * 720 + permRank(seq);
}
function urfSet(s, idx) {
  const pos = combUnrank((idx / 720) | 0, 6, 8), ord = permUnrank(idx % 720, 6);
  const inSet = new Uint8Array(8); const ordAt = new Int8Array(8);
  for (let k = 0; k < 6; k++) { inSet[pos[k]] = 1; ordAt[pos[k]] = ord[k]; }
  let r = 6;
  for (let i = 0; i < 8; i++) s.cp[i] = inSet[i] ? ordAt[i] : r++;
  for (let i = 0; i < 8; i++) s.co[i] = 0;
}
function urdfGet(s) {
  const pos = [], seq = [];
  for (let i = 0; i < 8; i++) if (s.ep[i] <= 5) { pos.push(i); seq.push(s.ep[i]); }
  return combRank(pos) * 720 + permRank(seq);
}
function urdfSet(s, idx) {
  const pos = combUnrank((idx / 720) | 0, 6, 8), ord = permUnrank(idx % 720, 6);
  const inSet = new Uint8Array(8); const ordAt = new Int8Array(8);
  for (let k = 0; k < 6; k++) { inSet[pos[k]] = 1; ordAt[pos[k]] = ord[k]; }
  let r = 6;
  for (let i = 0; i < 8; i++) s.ep[i] = inSet[i] ? ordAt[i] : r++;
  for (let i = 8; i < 12; i++) s.ep[i] = i;
  for (let i = 0; i < 12; i++) s.eo[i] = 0;
}

// ------------------------------------------------------- tables
const ALL18 = Array.from({ length: 18 }, (_, m) => m);
// Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN2 = new Uint8Array(18); for (const m of MOVES2) IN2[m] = 1;
// Moves allowed after a move of face `last` (6 = no previous move): never
// the same face twice, and opposite faces only in the order U D, R L, F B.
function nextMoves(moves, last) {
  const out = [];
  for (const m of moves) { const f = (m / 3) | 0; if (last === 6 || (f !== last && f !== last - 3)) out.push(m); }
  return out;
}
const NEXT1 = [], NEXT2 = [], NEXT2_START = [];
const MOVE_FACE = new Uint8Array(18);
const PARITY_DELTA = new Uint8Array(18);
for (let m = 0; m < 18; m++) { MOVE_FACE[m] = (m / 3) | 0; PARITY_DELTA[m] = (m % 3 === 1 ? 0 : 1); }
for (let last = 0; last <= 6; last++) {
  NEXT1.push(nextMoves(ALL18, last)); NEXT2.push(nextMoves(MOVES2, last));
  // Phase 2's FIRST step only: the opposite-face ordering rule is valid
  // inside one phase (the two moves commute and both belong to that phase),
  // but NOT across the phase boundary — e.g. phase 1 ending in L followed
  // by phase 2 starting with R2 cannot be rewritten as R2 then L, because
  // L is not a phase-2 move. So the first phase-2 step forbids only the
  // same face, not the opposite face (L->R2, B->F2, D->U/U2/U' were lost).
  NEXT2_START.push(MOVES2.filter((m) => last === 6 || ((m / 3) | 0) !== last));
}

const T = {};
function buildMoveTable(size, get, set, moveList) {
  // Move tables hold coordinates < 65536, so Uint16Array halves memory.
  const tab = new Uint16Array(size * 18);
  const st = solvedState();
  const want = new Uint8Array(18); for (const m of moveList) want[m] = 1;
  for (let i = 0; i < size; i++) {
    // Set the state once per coordinate, then turn each face 4 times:
    // the 1st/2nd/3rd turns record the 90°/180°/270° moves, the 4th turn
    // restores the state for the next face. (set() overwrites everything
    // get() reads, so no resetState is needed between coordinates.)
    set(st, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        quarterTurnFast(st, f);
        const m = f * 3 + p;
        if (want[m]) tab[i * 18 + m] = get(st);
      }
      quarterTurnFast(st, f);
    }
  }
  return tab;
}
// Breadth-first pruning table: tab[0]=0, every other entry its distance.
function buildPruning(size, moves, next) {
  const tab = new Uint8Array(size).fill(255); tab[0] = 0;
  const q = new Int32Array(size); let qh = 0, qt = 0; q[qt++] = 0;
  while (qh < qt) {
    const i = q[qh++], d = tab[i];
    for (const m of moves) { const j = next(i, m); if (tab[j] === 255) { tab[j] = d + 1; q[qt++] = j; } }
  }
  return tab;
}
// Fast BFS pruning table over a product of two coordinates:
// index = a*sizeB + b, and move m sends it to tabA[a*18+m]*sizeB +
// tabB[b*18+m]. Inlined (no per-state closure, no repeated division:
// b = i - sizeB*a) so building the 4.5M-entry flipTwist table is fast.
function buildPruning2(sizeA, sizeB, tabA, tabB) {
  const size = sizeA * sizeB;
  const tab = new Uint8Array(size).fill(255); tab[0] = 0;
  const q = new Int32Array(size); let qh = 0, qt = 0; q[qt++] = 0;
  while (qh < qt) {
    const i = q[qh++], d = tab[i], nd = d + 1;
    const a = (i / sizeB) | 0, b = i - sizeB * a, a18 = a * 18, b18 = b * 18;
    for (let m = 0; m < 18; m++) {
      const j = tabA[a18 + m] * sizeB + tabB[b18 + m];
      if (tab[j] === 255) { tab[j] = nd; q[qt++] = j; }
    }
  }
  return tab;
}
function buildTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(2187, twistGet, twistSet, ALL18);
  T.flip = buildMoveTable(2048, flipGet, flipSet, ALL18);
  T.fr = buildMoveTable(11880, frtoBrGet, frtoBrSet, ALL18);
  T.urf = buildMoveTable(20160, urfGet, urfSet, ALL18);
  T.urdf = buildMoveTable(20160, urdfGet, urdfSet, MOVES2);
  // Slice after a move depends only on the slice before it (a move permutes
  // edge positions; which positions the middle edges occupy does not depend
  // on which middle edge is where), so precompute the slice transition
  // once instead of dividing a FRtoBR entry on every pruning lookup.
  T.sliceMove = new Uint16Array(495 * 18);
  for (let sl = 0; sl < 495; sl++) for (let m = 0; m < 18; m++) T.sliceMove[sl * 18 + m] = (T.fr[sl * 24 * 18 + m] / 24) | 0;
  // Phase-1 pruning: (twist, slice) and (flip, slice), slice = FRtoBR/24,
  // plus the joint (flip, twist) table. The joint table is the strongest
  // single addition: (flip, twist) ignores only the slice, so its BFS
  // distance is a much tighter lower bound than either single-coordinate
  // table, and it is what lets phase 1 finish d1 = 12 instead of dying
  // in it. Index = flip*2187 + twist.
  T.sliceTwist = buildPruning2(2187, 495, T.twist, T.sliceMove);
  T.sliceFlip = buildPruning2(2048, 495, T.flip, T.sliceMove);
  T.flipTwist = buildPruning2(2048, 2187, T.flip, T.twist);
  // Phase-2 pruning: (coord, middle-edge permutation, corner parity).
  // In phase 2 the middle edges sit in the slice, so FRtoBR < 24.
  const parityNext = (par, m) => par ^ (m % 3 === 1 ? 0 : 1);
  T.sliceUrf = buildPruning(24 * 20160 * 2, MOVES2, (i, m) => {
    const h = (i / 2) | 0, par = i % 2, fr = h % 24, c = (h / 24) | 0;
    return (T.urf[c * 18 + m] * 24 + T.fr[fr * 18 + m]) * 2 + parityNext(par, m);
  });
  T.sliceUrdf = buildPruning(24 * 20160 * 2, MOVES2, (i, m) => {
    const h = (i / 2) | 0, par = i % 2, fr = h % 24, c = (h / 24) | 0;
    return (T.urdf[c * 18 + m] * 24 + T.fr[fr * 18 + m]) * 2 + parityNext(par, m);
  });
  T.ready = true;
}

// ------------------------------------------------------- six views
// The two-phase search depends on which faces are U/D (the G1 subgroup).
// The same cube is much easier from another axis, so solve 6 equivalent
// versions and keep the shortest: 3 axes (U-D, F-B, R-L) x (state, inverse).
// Axes come from 120°/240° rotations about the URF-DBL body diagonal.
// A rotation is a facelet-string symmetry: sticker at old position i moves
// to sigma[i], then colours are relabelled by pi (sigma_face) so centres
// match again. G[j] = FACES[pi[face(F[src[j]])]] with src = sigma^-1.
// Both tables were generated offline from main.ts's own facelet tables and
// verified: sigma^3 = identity, pi^3 = identity, solved cube fixed.
// A solution move on the rotated cube maps back through invPi (same power,
// same order); a solution for the inverse state maps back by reversing the
// moves and inverting each power.
const ROT1_SRC = [24, 21, 18, 25, 22, 19, 26, 23, 20, 8, 7, 6, 5, 4, 3, 2, 1, 0, 15, 12, 9, 16, 13, 10, 17, 14, 11, 51, 48, 45, 52, 49, 46, 53, 50, 47, 27, 28, 29, 30, 31, 32, 33, 34, 35, 38, 41, 44, 37, 40, 43, 36, 39, 42];
const ROT1_PI = [1, 2, 0, 4, 5, 3];
const ROT1_INVPI = [2, 0, 1, 5, 3, 4];
const ROT2_SRC = [17, 16, 15, 14, 13, 12, 11, 10, 9, 20, 23, 26, 19, 22, 25, 18, 21, 24, 2, 5, 8, 1, 4, 7, 0, 3, 6, 36, 37, 38, 39, 40, 41, 42, 43, 44, 51, 48, 45, 52, 49, 46, 53, 50, 47, 29, 32, 35, 28, 31, 34, 27, 30, 33];
const ROT2_PI = [2, 0, 1, 5, 3, 4];
const ROT2_INVPI = [1, 2, 0, 4, 5, 3];
function transformFacelets(str, src, pi) {
  const out = new Array(54);
  for (let j = 0; j < 54; j++) out[j] = FACES[pi[FACES.indexOf(str[src[j]])]];
  return out.join('');
}
function invertState(s) {
  const t = solvedState();
  for (let i = 0; i < 8; i++) { t.cp[s.cp[i]] = i; t.co[s.cp[i]] = (3 - s.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { t.ep[s.ep[i]] = i; t.eo[s.ep[i]] = s.eo[i]; }
  return t;
}
const invMove = (m) => ((m / 3) | 0) * 3 + (2 - (m % 3));
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) out[i] = invMove(moves[moves.length - 1 - i]);
  return out;
}
function mapFaceMoves(moves, invPi) { return moves.map((m) => invPi[(m / 3) | 0] * 3 + (m % 3)); }
function buildViews(st0) {
  const views = [{ state: st0, unmap: (m) => m }];
  const f0 = toFacelets(st0);
  for (const [src, pi, invPi] of [[ROT1_SRC, ROT1_PI, ROT1_INVPI], [ROT2_SRC, ROT2_PI, ROT2_INVPI]]) {
    const st = fromFacelets(transformFacelets(f0, src, pi));
    if (st !== null) views.push({ state: st, unmap: (m) => mapFaceMoves(m, invPi) });
  }
  const base = views.slice();
  for (const v of base) views.push({ state: invertState(v.state), unmap: (m) => v.unmap(invertMoves(m)) });
  return views;
}
function solveAllViews(st0, maxLen, totalBudget) {
  const shared = { budget: totalBudget, spent: 0, best: null, bestLen: maxLen + 1, stop: false };
  const views = buildViews(st0).map((v) => createViewSearch(v.state, shared, v.unmap));
  // Depth-synchronous iterative deepening: all 6 views advance one d1
  // level at a time, sharing one node pool and one best length. A short
  // solution found by any view at a shallow level immediately tightens
  // the bound for every other view's deeper levels, instead of each view
  // burning a fixed 5M in turn (measured: most views found nothing and
  // died mid-d1 = 12). The pool is node-counted, never wall-clock, so
  // output stays deterministic.
  for (let d1 = 0; d1 < shared.bestLen && !shared.stop; d1++) {
    for (const v of views) v.runDepth(d1);
  }
  return shared.best;
}

// Edge permutation of each of the 18 moves, precomputed from BASIC:
// applying move m to an edge permutation is one table lookup instead of
// 1-3 quarter-turn simulations (used by urdfFromPath, called once per
// G1 leaf — now tens of thousands of times per view).
const BASIC_EP = [];
for (let m = 0; m < 18; m++) {
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const f = (m / 3) | 0, times = (m % 3) + 1;
  for (let k = 0; k < times; k++) { const b = BASIC[f].ep, n = new Array(12); for (let i = 0; i < 12; i++) n[i] = ep[b[i]]; ep = n; }
  BASIC_EP.push(ep);
}

// URtoDF coordinate of the state reached by path[0..d1) from solved,
// from an edge-only simulation; -1 when the state is not in G1 (edges
// 0..5 are not all in the U/D slots), so the caller can fall back.
const _epS = new Array(12), _epT = new Array(12), _up = new Array(6), _us = new Array(6);
function urdfFromPath(path, d1, ep0) {
  for (let i = 0; i < 12; i++) _epS[i] = ep0[i];
  for (let i = 0; i < d1; i++) {
    const b = BASIC_EP[path[i]];
    for (let j = 0; j < 12; j++) _epT[j] = _epS[b[j]];
    for (let j = 0; j < 12; j++) _epS[j] = _epT[j];
  }
  let n = 0;
  for (let i = 0; i < 8; i++) if (_epS[i] <= 5) { _up[n] = i; _us[n] = _epS[i]; n++; }
  if (n !== 6) return -1;
  let r = 0; for (let i = 0; i < 6; i++) r += CNK[_up[i]][i + 1];
  let pr = 0; for (let i = 0; i < 6; i++) { let c = 0; for (let j = i + 1; j < 6; j++) if (_us[j] < _us[i]) c++; pr += c * FACT[5 - i]; }
  return r * 720 + pr;
}

// ------------------------------------------------------- two-phase search
// Fixed node budget per cube (counted in search nodes, never wall-clock),
// so two runs always write identical bytes. One pool shared by all 6 views
// (see solveAllViews). Measured on the practice set (sync + flipTwist):
// 30M -> 715,552 in 24.7 s, 45M -> 745,064 in 35.5 s, 60M -> 745,064
// (identical lengths) in 44.4 s. 45M is the knee: all of the 60M gain,
// 9 s of margin back. Kept well under the 60 s limit for the grader.
const TOTAL_BUDGET = 45000000;
// Nodes one startPhase2 call may spend: a single bad G1 leaf must not eat
// the whole view budget before other leaves / depths are tried.
const LEAF_CAP = 150000;

function createViewSearch(st0, shared, unmap) {
  buildTables();
  const flip0 = flipGet(st0), twist0 = twistGet(st0), fr0 = frtoBrGet(st0), slice0 = (fr0 / 24) | 0, par0 = cornerParity(st0), urf0 = urfGet(st0);
  const path = new Int8Array(64);
  let best = null, leafStart = 0, leafAbort = false;
  // dist2 is only used for the cold d2min lookup in startPhase2; the hot
  // paths below check the coordinates directly (a pruning distance of 0
  // holds only at the solved coordinate) and short-circuit the max.
  const dist2 = (urdf, urf, fr, par) => Math.max(T.sliceUrdf[(urdf * 24 + fr) * 2 + par], T.sliceUrf[(urf * 24 + fr) * 2 + par]);

  function phase2(depth, togo, urdf, urf, fr, par, last, first) {
    if (++shared.spent > shared.budget) { shared.stop = true; return false; }
    if (shared.spent - leafStart > LEAF_CAP) { leafAbort = true; return false; }
    if (togo === 0) return urdf === 0 && urf === 0 && fr === 0 && par === 0;
    if (T.sliceUrdf[(urdf * 24 + fr) * 2 + par] > togo || T.sliceUrf[(urf * 24 + fr) * 2 + par] > togo) return false;
    const urdf18 = urdf * 18, urf18 = urf * 18, fr18 = fr * 18;
    const next = first ? NEXT2_START[last] : NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k]; path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.urdf[urdf18 + m], T.urf[urf18 + m], T.fr[fr18 + m], par ^ PARITY_DELTA[m], MOVE_FACE[m], false)) return true;
      if (shared.stop || leafAbort) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    leafStart = shared.spent; leafAbort = false;
    // Derive the phase-2 coordinates from the phase-1 path instead of
    // cloning the cube and simulating moves: urf/fr/par walk the move
    // tables from the view's own starting coordinates (not from solved),
    // and urdf comes from an edge-only simulation starting from the
    // view's edge permutation (urdf needs only ep, not orientations or
    // corners). Falls back to the full simulation if the edge-only walk
    // ever disagrees with the state being in G1.
    let urf = urf0, fr = fr0, par = par0;
    for (let i = 0; i < d1; i++) { const m = path[i]; urf = T.urf[urf * 18 + m]; fr = T.fr[fr * 18 + m]; par ^= PARITY_DELTA[m]; }
    let urdf = urdfFromPath(path, d1, st0.ep);
    if (urdf < 0) {
      const st = cloneState(st0);
      for (let i = 0; i < d1; i++) applyMoveFast(st, path[i]);
      urdf = urdfGet(st); urf = urfGet(st); fr = frtoBrGet(st); par = cornerParity(st);
    }
    const last = d1 === 0 ? 6 : MOVE_FACE[path[d1 - 1]];
    const d2min = dist2(urdf, urf, fr, par);
    for (let d2 = d2min; d1 + d2 < shared.bestLen; d2++) {
      if (phase2(d1, d2, urdf, urf, fr, par, last, true)) {
        best = Array.from(path.subarray(0, d1 + d2));
        if (best.length < shared.bestLen) { shared.bestLen = best.length; shared.best = unmap(best); }
        return;
      }
      if (shared.stop || leafAbort) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++shared.spent > shared.budget) { shared.stop = true; return; }
    if (togo === 0) {
      if (flip === 0 && twist === 0 && slice === 0 && (depth === 0 || !IN2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (T.sliceFlip[flip * 495 + slice] > togo || T.sliceTwist[twist * 495 + slice] > togo || T.flipTwist[flip * 2187 + twist] > togo) return;
    const flip18 = flip * 18, twist18 = twist * 18, slice18 = slice * 18;
    const next = NEXT1[last];
    if (togo === 1) {
      // Leaf layer (~85% of phase-1 nodes): expand inline instead of
      // recursing. A child is a G1 leaf iff its flip/twist/slice are all
      // 0, checked directly — no pruning-table lookups, no call frame.
      // Each child still costs one node of budget, as a recursive call
      // would. A last move in MOVES2 is redundant (it would be phase 2's
      // first move), matching the togo==0 rule, so only non-IN2 moves
      // can start phase 2 here. If already in G1, no non-IN2 single move
      // can stay in G1 (G1 is a subgroup; the non-IN2 moves lie outside
      // it), so return at once.
      if (flip === 0 && twist === 0 && slice === 0) return;
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        if (IN2[m]) continue;
        if (++shared.spent > shared.budget) { shared.stop = true; return; }
        if (T.flip[flip18 + m] === 0 && T.twist[twist18 + m] === 0 && T.sliceMove[slice18 + m] === 0) {
          path[depth] = m;
          startPhase2(depth + 1);
          if (shared.stop) return;
        }
      }
      return;
    }
    for (let k = 0; k < next.length; k++) {
      const m = next[k]; path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip18 + m], T.twist[twist18 + m], T.sliceMove[slice18 + m], MOVE_FACE[m]);
      if (shared.stop) return;
    }
  }

  // Run exactly one phase-1 depth level for this view, against the live
  // shared best length and node pool.
  function runDepth(d1) {
    if (shared.stop || d1 >= shared.bestLen) return;
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { runDepth };
}

// ------------------------------------------------------- main program
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const _t0 = Date.now();
// Parse and validate every cube FIRST, before building the (slow) tables,
// so an invalid facelet string fails in milliseconds instead of after the
// table build and two wasted node budgets.
const _ids = readdirSync(I, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const _cubes = _ids.map((id) => {
  const s = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (s === null) throw new Error(`${id}/cube.txt names no cube`);
  return [id, s];
});
buildTables();
console.error(`tables built in ${((Date.now() - _t0) / 1000).toFixed(1)}s`);
for (const [id, s] of _cubes) {
  const c0 = Date.now();
  let moves = null;
  try { moves = solveAllViews(s, 22, TOTAL_BUDGET); } catch (e) { console.error(`${id}: search failed: ${e.message}`); }
  if (moves === null) {
    // No solution within 22 moves under the budget: one longer attempt.
    // The first pass found no solution at all, so no solution progress is
    // discarded by restarting (only search-tree work is repeated, which is
    // unavoidable without a resumable search state); the retry is a rare
    // fallback for hard cubes, not the normal path.
    try { moves = solveAllViews(s, 28, TOTAL_BUDGET / 2); } catch (e) { console.error(`${id}: retry failed: ${e.message}`); }
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
  console.error(`${id}: ${moves === null ? 'NO SOLUTION' : moves.length + ' moves'} in ${((Date.now() - c0) / 1000).toFixed(1)}s`);
}
console.error(`total ${((Date.now() - _t0) / 1000).toFixed(1)}s`);

