// maze.js — procedural maze generation and grid queries for Emberdeep.
//
// Representation
// --------------
// A maze is { cols, rows, walls } where walls is a Uint8Array of
// cols*rows bytes in row-major order (index = y*cols + x). Each byte
// is a bitmask of WALL bits: a set bit means a wall stands on that
// side of the cell. Walls are always stored symmetrically — if cell A
// has an east wall, its eastern neighbour has a west wall — so any
// query can look at either cell and get the same answer.
//
// Generation
// ----------
// Three classic spanning-tree algorithms are provided. All three
// produce a "perfect" maze (exactly one path between any two cells,
// i.e. fully connected with no loops) before braiding:
//
//   backtracker — depth-first carving; long winding corridors,
//                 relatively few branches. Feels like a journey.
//   prim        — grows the maze from a frontier of candidate walls;
//                 many short branches, more even texture.
//   kruskal     — shuffles every internal wall and removes those that
//                 join separate regions; uniform, organic feel.
//
// Braiding then removes a fraction of dead-end walls, opening loops
// so the player has route choices (and escape routes) in later levels.

/** Wall bit flags. A set bit = wall present on that side of a cell. */
export const WALL = { N: 1, E: 2, S: 4, W: 8 };

// Direction table shared by generation and queries. `bit` is the wall
// on the current cell in that direction; `opp` is the matching wall
// bit on the neighbouring cell.
const DIRS = [
  { dx: 0, dy: -1, bit: WALL.N, opp: WALL.S },
  { dx: 1, dy: 0, bit: WALL.E, opp: WALL.W },
  { dx: 0, dy: 1, bit: WALL.S, opp: WALL.N },
  { dx: -1, dy: 0, bit: WALL.W, opp: WALL.E },
];

const idx = (cols, x, y) => y * cols + x;
const inBounds = (cols, rows, x, y) => x >= 0 && y >= 0 && x < cols && y < rows;

/** Knock down the wall between (x,y) and its neighbour in direction d. */
function carve(walls, cols, x, y, d) {
  walls[idx(cols, x, y)] &= ~d.bit;
  walls[idx(cols, x + d.dx, y + d.dy)] &= ~d.opp;
}

/** Count walls around a cell; 3 walls = dead end, 4 = sealed (pre-carve). */
function wallCount(byte) {
  let n = 0;
  if (byte & WALL.N) n++;
  if (byte & WALL.E) n++;
  if (byte & WALL.S) n++;
  if (byte & WALL.W) n++;
  return n;
}

// ---------------------------------------------------------------------------
// Generation algorithms. Each takes a fully-walled grid and carves a
// spanning tree into it, guaranteeing every cell is reachable.
// ---------------------------------------------------------------------------

/** Iterative depth-first search ("recursive backtracker" without recursion). */
function carveBacktracker(cols, rows, walls, rng) {
  const visited = new Uint8Array(cols * rows);
  const startX = rng.int(cols);
  const startY = rng.int(rows);
  const stack = [{ x: startX, y: startY }];
  visited[idx(cols, startX, startY)] = 1;

  while (stack.length > 0) {
    const cur = stack[stack.length - 1];
    // Collect unvisited neighbours.
    const options = [];
    for (const d of DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (inBounds(cols, rows, nx, ny) && !visited[idx(cols, nx, ny)]) {
        options.push(d);
      }
    }
    if (options.length === 0) {
      stack.pop(); // dead end of the search — backtrack
      continue;
    }
    const d = rng.pick(options);
    carve(walls, cols, cur.x, cur.y, d);
    const nx = cur.x + d.dx;
    const ny = cur.y + d.dy;
    visited[idx(cols, nx, ny)] = 1;
    stack.push({ x: nx, y: ny });
  }
}

/** Randomised Prim's algorithm over a frontier of walls. */
function carvePrim(cols, rows, walls, rng) {
  const inMaze = new Uint8Array(cols * rows);
  const startX = rng.int(cols);
  const startY = rng.int(rows);
  inMaze[idx(cols, startX, startY)] = 1;

  // Frontier entries: {x, y, d} = "the wall in direction d from (x,y)",
  // where (x,y) is already in the maze.
  const frontier = [];
  const addFrontier = (x, y) => {
    for (const d of DIRS) {
      const nx = x + d.dx;
      const ny = y + d.dy;
      if (inBounds(cols, rows, nx, ny) && !inMaze[idx(cols, nx, ny)]) {
        frontier.push({ x, y, d });
      }
    }
  };
  addFrontier(startX, startY);

  while (frontier.length > 0) {
    // Pick a random frontier wall; swap-remove it for O(1) deletion.
    const i = rng.int(frontier.length);
    const { x, y, d } = frontier[i];
    frontier[i] = frontier[frontier.length - 1];
    frontier.pop();

    const nx = x + d.dx;
    const ny = y + d.dy;
    if (inMaze[idx(cols, nx, ny)]) continue; // already joined via another wall
    carve(walls, cols, x, y, d);
    inMaze[idx(cols, nx, ny)] = 1;
    addFrontier(nx, ny);
  }
}

/** Randomised Kruskal's algorithm with a union–find over cells. */
function carveKruskal(cols, rows, walls, rng) {
  const parent = new Int32Array(cols * rows);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (a) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]]; // path halving
      a = parent[a];
    }
    return a;
  };

  // Every internal wall, listed once (east and south walls only).
  const edges = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (x + 1 < cols) edges.push({ x, y, d: DIRS[1] }); // east
      if (y + 1 < rows) edges.push({ x, y, d: DIRS[2] }); // south
    }
  }
  rng.shuffle(edges);

  for (const { x, y, d } of edges) {
    const a = idx(cols, x, y);
    const b = idx(cols, x + d.dx, y + d.dy);
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) continue; // carving would create a loop — skip
    parent[ra] = rb;
    carve(walls, cols, x, y, d);
  }
}

const ALGOS = {
  backtracker: carveBacktracker,
  prim: carvePrim,
  kruskal: carveKruskal,
};

/**
 * Braiding: remove walls at a fraction of dead ends to create loops.
 * A braided maze still has dead ends (unless braid = 1), but far
 * fewer, and the player gains alternate routes — kinder in big levels
 * where backtracking out of every dead end would be tedious.
 */
function braidMaze(cols, rows, walls, rng, braid) {
  if (braid <= 0) return;
  const deadEnds = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (wallCount(walls[idx(cols, x, y)]) === 3) deadEnds.push({ x, y });
    }
  }
  rng.shuffle(deadEnds);
  const target = Math.round(deadEnds.length * Math.min(1, braid));

  let removed = 0;
  for (const { x, y } of deadEnds) {
    if (removed >= target) break;
    // An earlier braid next door may have already opened this cell.
    if (wallCount(walls[idx(cols, x, y)]) !== 3) continue;
    // Candidate walls: present, and leading to a cell inside the grid
    // (never knock a hole in the outer boundary).
    const options = DIRS.filter(
      (d) =>
        (walls[idx(cols, x, y)] & d.bit) !== 0 &&
        inBounds(cols, rows, x + d.dx, y + d.dy),
    );
    if (options.length === 0) continue;
    // Prefer knocking through into another dead end: one removal then
    // fixes two dead ends at once, so the requested braid fraction is
    // spent efficiently instead of opening loops beside corridors
    // that were already fine. Fall back to any candidate wall.
    const intoDeadEnd = options.filter(
      (d) => wallCount(walls[idx(cols, x + d.dx, y + d.dy)]) === 3,
    );
    const d = rng.pick(intoDeadEnd.length > 0 ? intoDeadEnd : options);
    const fixesTwo = intoDeadEnd.includes(d);
    carve(walls, cols, x, y, d);
    removed += fixesTwo ? 2 : 1;
  }
}

/**
 * Generate a maze.
 *
 * @param {number} cols
 * @param {number} rows
 * @param {Function} rng - from makeRng()
 * @param {{algo?: 'backtracker'|'prim'|'kruskal', braid?: number}} [options]
 *   braid is 0..1: the fraction of dead ends to open into loops.
 * @returns {{cols: number, rows: number, walls: Uint8Array}}
 *   Fully connected for every algorithm: every cell is reachable.
 */
export function generateMaze(cols, rows, rng, options = {}) {
  const algo = options.algo ?? 'backtracker';
  const braid = options.braid ?? 0;
  const carveFn = ALGOS[algo];
  if (!carveFn) throw new RangeError(`generateMaze: unknown algo "${algo}"`);
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
    throw new RangeError(`generateMaze: bad size ${cols}x${rows}`);
  }

  // Start fully walled; the algorithm carves a spanning tree.
  const walls = new Uint8Array(cols * rows).fill(WALL.N | WALL.E | WALL.S | WALL.W);
  carveFn(cols, rows, walls, rng);
  braidMaze(cols, rows, walls, rng, braid);
  return { cols, rows, walls };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/**
 * Cells reachable from (x, y) in one step without crossing a wall.
 * @returns {Array<{x: number, y: number, dx: number, dy: number}>}
 */
export function openNeighbors(maze, x, y) {
  const { cols, rows, walls } = maze;
  const byte = walls[idx(cols, x, y)];
  const out = [];
  for (const d of DIRS) {
    if (byte & d.bit) continue;
    const nx = x + d.dx;
    const ny = y + d.dy;
    if (inBounds(cols, rows, nx, ny)) out.push({ x: nx, y: ny, dx: d.dx, dy: d.dy });
  }
  return out;
}

/**
 * Breadth-first step distances from `from` to every cell.
 * @returns {Int32Array} row-major distances; -1 = unreachable.
 */
export function distances(maze, from) {
  const { cols, rows } = maze;
  const dist = new Int32Array(cols * rows).fill(-1);
  const queue = [{ x: from.x, y: from.y }];
  dist[idx(cols, from.x, from.y)] = 0;
  // Index-pointer queue avoids O(n) Array.shift() in the hot loop.
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const d = dist[idx(cols, cur.x, cur.y)];
    for (const n of openNeighbors(maze, cur.x, cur.y)) {
      if (dist[idx(cols, n.x, n.y)] === -1) {
        dist[idx(cols, n.x, n.y)] = d + 1;
        queue.push(n);
      }
    }
  }
  return dist;
}

/**
 * Shortest path from `from` to `to`, inclusive of both ends.
 * @returns {Array<{x: number, y: number}>|null} null if unreachable.
 */
export function findPath(maze, from, to) {
  const { cols, rows } = maze;
  if (!inBounds(cols, rows, from.x, from.y) || !inBounds(cols, rows, to.x, to.y)) {
    return null;
  }
  // BFS recording each cell's parent, then walk back from the target.
  const parent = new Int32Array(cols * rows).fill(-2); // -2 = unvisited
  const queue = [{ x: from.x, y: from.y }];
  parent[idx(cols, from.x, from.y)] = -1;
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    if (cur.x === to.x && cur.y === to.y) break;
    for (const n of openNeighbors(maze, cur.x, cur.y)) {
      if (parent[idx(cols, n.x, n.y)] === -2) {
        parent[idx(cols, n.x, n.y)] = idx(cols, cur.x, cur.y);
        queue.push(n);
      }
    }
  }
  if (parent[idx(cols, to.x, to.y)] === -2) return null;

  const path = [];
  let at = idx(cols, to.x, to.y);
  while (at !== -1) {
    path.push({ x: at % cols, y: Math.floor(at / cols) });
    at = parent[at];
  }
  path.reverse();
  return path;
}

/**
 * The reachable cell farthest (in steps) from `from`.
 * Ties break toward the first cell found in scan order, which keeps
 * the result deterministic for a given maze.
 * @returns {{x: number, y: number, dist: number}}
 */
export function farthestCell(maze, from) {
  const dist = distances(maze, from);
  let best = { x: from.x, y: from.y, dist: 0 };
  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      const d = dist[idx(maze.cols, x, y)];
      if (d > best.dist) best = { x, y, dist: d };
    }
  }
  return best;
}
