# Rubik's Cube solver

My own implementation of Herbert Kociemba's two-phase algorithm, written
from scratch for the make.fun bounty "Build the best Rubik's Cube solver,
29 November 2026".

## How to run

```sh
MAKEFUN_INPUT_DIR=<dir with <id>/cube.txt> MAKEFUN_OUTPUT_DIR=<out dir> node main.ts
```

For each cube it reads `cube.txt` (a 54-letter facelet string, Kociemba
order, faces U R F D L B) and writes `solution.txt` (moves separated by
spaces, half-turn metric). No dependencies, no network, no randomness.

## How it works

Phase 1 searches (iterative deepening, admissible pruning tables) for a
short sequence that orients every corner and edge and puts the four
middle-slice edges into the middle slice. Phase 2 then solves inside that
subgroup with the moves U, U2, U', D, D2, D', R2, F2, L2, B2.

The search first secures a solution of at most 22 moves, then keeps
looking for shorter ones until a fixed node budget is spent. Everything
is counted in search nodes, never in wall-clock time, so two runs write
byte-identical output.

Six views, one cube: the two-phase search depends on which faces are U/D,
so the same cube is solved from 3 axes (U-D, F-B, R-L, via 120°/240°
rotations about the URF-DBL diagonal) and from each inverse state. The
views advance in lockstep by phase-1 depth (depth-synchronous iterative
deepening), sharing one 45,000,000-node pool and one best length, so a
short solution found by any view immediately tightens the bound for all
the others. A per-leaf cap (150,000 nodes per startPhase2 call) keeps one
bad G1 leaf from eating the pool. Phase 1's leaf layer (togo == 1) is
expanded inline instead of recursing.

Coordinates and tables, all built at startup in ~2.4 s:

- twist (3^7), flip (2^11), FRtoBR (middle-edge positions + permutation),
  URFtoDLF and URtoDF (corner / U-D edge permutations);
- phase-1 pruning tables (twist, slice), (flip, slice), and the joint
  (flip, twist) table (2048 x 2187) — the joint table is what lets phase 1
  reach far more G1 leaves (2-4x per view) and finish d1 = 12/13;
- phase-2 pruning tables (URFtoDLF, middle-edge permutation, corner
  parity) and (URtoDF, middle-edge permutation, corner parity).

## Measured results (local, this machine)

Practice set (10 cubes, official kit scorer):

- Score **745,064** / 1,000,000 (house baseline two-phase first solution:
  564,967), all 10 answered, average **18.0 moves** (was 715,552 / 18.5
  moves before the flipTwist table and depth-synchronous search)
- Total run time ~34 s for 10 cubes (limit 60 s); two runs byte-identical
- 25 extra random cubes (scrambles of 16-25 moves): 25/25 solved,
  average 16.8 moves (was 17.2), mean 856.8 points

Tuning notes (practice set, depth-synchronous + flipTwist): 30M shared
nodes -> 715,552 in 24.7 s; 45M -> 745,064 in 33.7 s; 60M -> 745,064
(identical lengths) in 44.4 s, so 45M is the knee. Dropping the
(slice, twist) pruning check to save lookups fell back to 715,552 —
pruning strength is worth more than the lookup cost. The togo == 1 leaf
expansion and BASIC_EP precomputation left the score identical
(745,064) and did not measurably change run time, so the bottleneck is
pruning-table memory latency, not call overhead. Instrumented: 99% of
nodes are phase 1, every view used to die mid-d1 = 12; with flipTwist
leaves per view rose 2-4x and a few views reach d1 = 13.

Deferred: D4h 16-fold symmetry tables (FlipSlice_sym x Twist, ~141M
entries / ~35 MB at 2-bit packing, and URF_sym x URDF). Not feasible
here: the tables cannot ship inside the 1 MiB repo cap, and building a
141M-state BFS at startup cannot fit in the 60 s limit in JS. The
(flip, twist) joint table is the largest joint table that fits.

## License

MIT. The algorithm is Kociemba's two-phase algorithm; this code is my own
implementation of it.
