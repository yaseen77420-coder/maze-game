// game.js — Emberdeep game state and rules (the logic half).
//
// The presentation layer owns rendering, input and audio; it drives
// this module through a small surface:
//
//   const state = createGame(seed);   // title screen, level 0 backdrop
//   startRun(state);                  // begin a fresh campaign
//   tryMove(state, dx, dy);           // keyboard / swipe step
//   queuePath(state, cells);          // mouse click-to-move
//   update(state, dtMs);              // per-frame: timer, queue, easing
//   togglePause / restartLevel / nextLevel
//
// and reads plain fields off `state` (player, maze, explored, visible,
// shards, score, message, ...). Sound cues are delivered by pushing
// strings onto state.events; the presentation drains that array.
//
// Rules recap: carry the lantern to the exit gate. From level 2 the
// gate is sealed until every ember shard in the level is collected.
// Fog of war: only cells within the lantern's radius with clear
// line-of-sight are lit; explored cells stay dimly remembered.

import { makeRng } from './rng.js';
import { WALL, generateMaze, openNeighbors, findPath, distances, farthestCell } from './maze.js';

// ---------------------------------------------------------------------------
// Level table. Size, algorithm and braid ramp up; the lantern radius
// shrinks slightly so later mazes feel darker. parSeconds/parMoves here
// are rough estimates for display in menus — the authoritative par for
// a concrete generated level is computed in startLevel (it depends on
// the actual solution length) and exposed as state.par.
// ---------------------------------------------------------------------------
// Static pars below are calibrated against measured near-optimal
// routes across seeds (backtracker levels run long: few branches mean
// the shard tour winds; prim/kruskal routes are shorter than their
// size suggests). startLevel recomputes the real par per maze.
export const LEVELS = [
  { name: 'The Shallow Dark',   cols: 13, rows: 10, algo: 'backtracker', braid: 0,    shards: 0, fogRadius: 3.6, parSeconds: 50,  parMoves: 105 },
  { name: 'Ember Hollow',       cols: 17, rows: 12, algo: 'prim',        braid: 0,    shards: 2, fogRadius: 3.5, parSeconds: 55,  parMoves: 120 },
  { name: 'The Sunken Stair',   cols: 21, rows: 14, algo: 'kruskal',     braid: 0.1,  shards: 3, fogRadius: 3.4, parSeconds: 85,  parMoves: 180 },
  { name: 'Galleries of Ash',   cols: 25, rows: 16, algo: 'backtracker', braid: 0.15, shards: 4, fogRadius: 3.3, parSeconds: 255, parMoves: 560 },
  { name: 'The Drowned Deep',   cols: 29, rows: 18, algo: 'prim',        braid: 0.2,  shards: 5, fogRadius: 3.2, parSeconds: 140, parMoves: 305 },
  { name: 'Heart of the Ember', cols: 33, rows: 20, algo: 'kruskal',     braid: 0.25, shards: 6, fogRadius: 3.1, parSeconds: 185, parMoves: 405 },
];

// Milliseconds between steps when walking a queued click-to-move path.
const PATH_STEP_MS = 130;
// How fast the render position (fx, fy) chases the logical cell.
// Exponential approach: pos += (target - pos) * (1 - exp(-k*dt)).
const FOLLOW_RATE = 14; // per second

// Internal per-state bookkeeping that presentation should not see
// (currently just the path-walking timer), kept off the state object.
const internals = new WeakMap();
function internal(state) {
  let box = internals.get(state);
  if (!box) {
    box = { pathTimerMs: 0 };
    internals.set(state, box);
  }
  return box;
}

const idx = (maze, x, y) => y * maze.cols + x;

// ---------------------------------------------------------------------------
// Visibility: lantern radius + wall-aware line-of-sight.
//
// LOS is tested with a grid DDA (Amanatides & Woo voxel traversal)
// along the segment between cell centres. Each time the ray crosses a
// cell boundary we check whether a wall stands on that edge; a wall
// blocks sight. Corner crossings (ray passing exactly through a grid
// intersection) are treated as blocked if either adjoining edge has a
// wall, which prevents light leaking diagonally through wall corners.
// ---------------------------------------------------------------------------
function hasLineOfSight(maze, x0, y0, x1, y1) {
  if (x0 === x1 && y0 === y1) return true;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const stepX = Math.sign(dx);
  const stepY = Math.sign(dy);
  // Parametric distance (in units of the full segment) between
  // successive boundary crossings on each axis, and to the first one.
  // Cell centres are at integer coords; boundaries sit at ±0.5.
  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  let tMaxX = dx !== 0 ? tDeltaX * 0.5 : Infinity;
  let tMaxY = dy !== 0 ? tDeltaY * 0.5 : Infinity;

  let cx = x0;
  let cy = y0;
  // At most |dx|+|dy| boundary crossings separate the two cells.
  for (let guard = 0; guard <= Math.abs(dx) + Math.abs(dy); guard++) {
    if (cx === x1 && cy === y1) return true;
    const byte = maze.walls[idx(maze, cx, cy)];
    if (Math.abs(tMaxX - tMaxY) < 1e-9) {
      // Exact corner crossing: blocked if either edge at the corner
      // is walled on the current cell, or the far sides are walled.
      const bitX = stepX > 0 ? WALL.E : WALL.W;
      const bitY = stepY > 0 ? WALL.S : WALL.N;
      if (byte & bitX || byte & bitY) return false;
      // Also check the two cells flanking the corner point.
      const flankA = maze.walls[idx(maze, cx + stepX, cy)];
      const flankB = maze.walls[idx(maze, cx, cy + stepY)];
      if (flankA & bitY || flankB & bitX) return false;
      cx += stepX;
      cy += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      if (byte & (stepX > 0 ? WALL.E : WALL.W)) return false;
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      if (byte & (stepY > 0 ? WALL.S : WALL.N)) return false;
      cy += stepY;
      tMaxY += tDeltaY;
    }
  }
  return cx === x1 && cy === y1;
}

/**
 * Recompute state.visible from the player's cell and fold it into
 * state.explored. Called on level start and after every step.
 */
function recomputeVisibility(state) {
  const { maze, player, level } = state;
  const r = level.fogRadius;
  const reach = Math.ceil(r);
  state.visible.fill(0);
  for (let y = Math.max(0, player.y - reach); y <= Math.min(maze.rows - 1, player.y + reach); y++) {
    for (let x = Math.max(0, player.x - reach); x <= Math.min(maze.cols - 1, player.x + reach); x++) {
      const ddx = x - player.x;
      const ddy = y - player.y;
      if (ddx * ddx + ddy * ddy > r * r) continue;
      if (!hasLineOfSight(maze, player.x, player.y, x, y)) continue;
      state.visible[idx(maze, x, y)] = 1;
      state.explored[idx(maze, x, y)] = 1;
    }
  }
  // The player's own cell is always lit, whatever the radius.
  state.visible[idx(maze, player.x, player.y)] = 1;
  state.explored[idx(maze, player.x, player.y)] = 1;
  if (state.explored[idx(maze, state.exit.x, state.exit.y)]) state.exitSeen = true;
}

// ---------------------------------------------------------------------------
// Shard placement: dead ends far from the start, spread apart.
// ---------------------------------------------------------------------------
function isDeadEnd(maze, x, y) {
  return openNeighbors(maze, x, y).length === 1;
}

function placeShards(state, rng, count) {
  const { maze, start, exit } = state;
  if (count <= 0) return [];
  const distFromStart = distances(maze, start);
  const maxDist = Math.max(...distFromStart);

  // Prefer dead ends in the farther half of the maze; fall back to any
  // far cell if the maze (heavily braided) has too few dead ends.
  let candidates = [];
  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      if ((x === start.x && y === start.y) || (x === exit.x && y === exit.y)) continue;
      if (isDeadEnd(maze, x, y) && distFromStart[idx(maze, x, y)] >= maxDist * 0.35) {
        candidates.push({ x, y });
      }
    }
  }
  if (candidates.length < count) {
    candidates = [];
    for (let y = 0; y < maze.rows; y++) {
      for (let x = 0; x < maze.cols; x++) {
        if ((x === start.x && y === start.y) || (x === exit.x && y === exit.y)) continue;
        if (distFromStart[idx(maze, x, y)] >= maxDist * 0.5) candidates.push({ x, y });
      }
    }
  }
  rng.shuffle(candidates); // random tie-breaking in the greedy pick below

  // Greedy maximin: repeatedly take the candidate whose shortest-path
  // distance to everything already chosen is largest, with a bonus
  // for being far from the start. Start AND exit are anchors: without
  // the exit anchor, shards tend to cluster in the far wing around
  // the gate, turning the endgame into a single sweep. With both,
  // shards spread across different branches of the whole maze.
  const chosen = [];
  const anchors = [start, exit];
  while (chosen.length < count && candidates.length > 0) {
    const anchorDists = anchors.map((a) => distances(maze, a));
    let bestI = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const ci = idx(maze, c.x, c.y);
      let nearest = Infinity;
      for (const d of anchorDists) nearest = Math.min(nearest, d[ci]);
      const score = nearest + 0.35 * distFromStart[ci];
      if (score > bestScore) {
        bestScore = score;
        bestI = i;
      }
    }
    const [pick] = candidates.splice(bestI, 1);
    chosen.push({ x: pick.x, y: pick.y, taken: false });
    anchors.push(pick);
  }
  return chosen;
}

/**
 * Length of a sensible route through the level: start -> each shard
 * (nearest-neighbour order) -> exit. Used to set par values that
 * reflect the actual generated maze rather than a static guess.
 */
function routeLength(state) {
  const { maze, start, exit, shards } = state;
  const remaining = shards.map((s) => ({ x: s.x, y: s.y }));
  let at = start;
  let total = 0;
  while (remaining.length > 0) {
    const dist = distances(maze, at);
    let bestI = 0;
    let bestD = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = dist[idx(maze, remaining[i].x, remaining[i].y)];
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    total += bestD;
    at = remaining.splice(bestI, 1)[0];
  }
  total += distances(maze, at)[idx(maze, exit.x, exit.y)];
  return total;
}

function sealedMessage(state) {
  const left = state.shardsNeeded - state.shardsCollected;
  return left === 1
    ? 'The gate is sealed — find 1 more ember'
    : `The gate is sealed — find ${left} more embers`;
}

function refreshMessage(state) {
  state.message = state.exitOpen
    ? (state.shardsNeeded > 0 ? 'The gate is open — reach the exit!' : 'Reach the glowing gate')
    : sealedMessage(state);
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/**
 * Create a fresh game in the 'title' phase. Level 0 is pre-generated
 * so the title screen can show the first labyrinth as a backdrop.
 */
export function createGame(seed = 'emberdeep') {
  const state = {
    seed,
    phase: 'title',
    levelIndex: 0,
    level: LEVELS[0],
    maze: null,
    start: { x: 0, y: 0 },
    exit: { x: 0, y: 0 },
    exitSeen: false,
    shards: [],
    player: { x: 0, y: 0, fx: 0, fy: 0, facing: 'E' },
    explored: new Uint8Array(0),
    visible: new Uint8Array(0),
    moves: 0,
    elapsedMs: 0,
    shardsCollected: 0,
    shardsNeeded: 0,
    exitOpen: true,
    score: 0,
    levelScore: 0,
    stars: 0,
    par: { seconds: LEVELS[0].parSeconds, moves: LEVELS[0].parMoves },
    events: [],
    pathQueue: [],
    results: [],
    message: '',
  };
  startLevel(state, 0);
  // Backdrop only: not playing yet, and no start jingle on the title.
  state.phase = 'title';
  state.events.length = 0;
  return state;
}

/** Reset campaign score/results and begin at level 0. */
export function startRun(state) {
  state.score = 0;
  state.results = [];
  startLevel(state, 0);
}

/**
 * Generate and enter level `i`. The maze is seeded from
 * `${state.seed}:${i}` so the whole campaign is deterministic per
 * seed and restartLevel reproduces the identical maze.
 */
export function startLevel(state, i) {
  const level = LEVELS[i];
  if (!level) throw new RangeError(`startLevel: no level ${i}`);
  const rng = makeRng(`${state.seed}:${i}`);

  state.levelIndex = i;
  state.level = level;
  state.maze = generateMaze(level.cols, level.rows, rng, {
    algo: level.algo,
    braid: level.braid,
  });
  state.start = { x: 0, y: 0 };
  const far = farthestCell(state.maze, state.start);
  state.exit = { x: far.x, y: far.y };
  state.exitSeen = false;
  state.shards = placeShards(state, rng, level.shards);
  state.shardsNeeded = state.shards.length;
  state.shardsCollected = 0;
  state.exitOpen = state.shardsNeeded === 0;

  state.player = { x: state.start.x, y: state.start.y, fx: state.start.x, fy: state.start.y, facing: 'E' };
  // Face along the first open corridor so the lantern sprite starts sane.
  const first = openNeighbors(state.maze, state.start.x, state.start.y)[0];
  if (first) {
    state.player.facing = first.dx === 1 ? 'E' : first.dx === -1 ? 'W' : first.dy === 1 ? 'S' : 'N';
  }

  state.explored = new Uint8Array(level.cols * level.rows);
  state.visible = new Uint8Array(level.cols * level.rows);
  state.moves = 0;
  state.elapsedMs = 0;
  state.levelScore = 0;
  state.stars = 0;
  state.pathQueue = [];
  internal(state).pathTimerMs = 0;

  // Par from the real route. A player in fog cannot walk the optimal
  // tour — they probe dead ends the minimap hasn't revealed — so par
  // allows 25% slack over the near-optimal route for moves. Time par
  // is 0.45s per par-move: queued walking runs at 0.13s/step, but a
  // human reading the dark moves in bursts with pauses to orient.
  // Together these put a clean, mostly-unlost run at 3 stars, a run
  // with a few wrong turns at 2, and a thorough exploration at 1 —
  // which is the right shape: finishing always counts.
  const route = routeLength(state);
  const parMoves = Math.max(1, Math.round(route * 1.25));
  state.par = { moves: parMoves, seconds: Math.max(10, Math.round(parMoves * 0.45)) };

  recomputeVisibility(state);
  refreshMessage(state);
  state.phase = 'playing';
  state.events.push('levelStart');
}

// ---------------------------------------------------------------------------
// Movement and level completion
// ---------------------------------------------------------------------------

function finishLevel(state) {
  const seconds = state.elapsedMs / 1000;
  // Score: flat completion + per-shard + bonuses for beating par.
  const timeBonus = Math.max(0, Math.round((state.par.seconds - seconds) * 10));
  const moveBonus = Math.max(0, (state.par.moves - state.moves) * 5);
  state.levelScore = 1000 + state.shardsCollected * 150 + timeBonus + moveBonus;
  state.score += state.levelScore;

  // Stars from efficiency against par (each ratio capped so a very
  // fast time can't mask a wandering route, and vice versa).
  const moveRatio = Math.min(1.2, state.par.moves / Math.max(1, state.moves));
  const timeRatio = Math.min(1.2, state.par.seconds / Math.max(1, seconds));
  const efficiency = (moveRatio + timeRatio) / 2;
  state.stars = efficiency >= 0.9 ? 3 : efficiency >= 0.55 ? 2 : 1;

  state.results.push({
    levelIndex: state.levelIndex,
    seconds: Math.round(seconds * 10) / 10,
    moves: state.moves,
    shards: state.shardsCollected,
    score: state.levelScore,
    stars: state.stars,
  });
  state.pathQueue = [];
  state.message = '';
  state.phase = state.levelIndex >= LEVELS.length - 1 ? 'campaignComplete' : 'levelComplete';
  state.events.push('win');
}

/**
 * One step, shared by manual moves and queued path walking.
 * `fromQueue` distinguishes the two: a manual move cancels any queued
 * path, a queued step must not cancel its own queue.
 */
function step(state, dx, dy, fromQueue) {
  if (state.phase !== 'playing') return false;
  if (!fromQueue) state.pathQueue = [];
  // Only cardinal unit steps are legal moves.
  if (Math.abs(dx) + Math.abs(dy) !== 1) return false;

  const { maze, player } = state;
  const bit = dx === 1 ? WALL.E : dx === -1 ? WALL.W : dy === 1 ? WALL.S : WALL.N;
  const nx = player.x + dx;
  const ny = player.y + dy;
  if (
    (maze.walls[idx(maze, player.x, player.y)] & bit) !== 0 ||
    nx < 0 || ny < 0 || nx >= maze.cols || ny >= maze.rows
  ) {
    state.events.push('bump');
    return false;
  }

  player.x = nx;
  player.y = ny;
  player.facing = dx === 1 ? 'E' : dx === -1 ? 'W' : dy === 1 ? 'S' : 'N';
  state.moves++;
  state.events.push('step');
  recomputeVisibility(state);

  // Ember shard pickup.
  for (const shard of state.shards) {
    if (!shard.taken && shard.x === nx && shard.y === ny) {
      shard.taken = true;
      state.shardsCollected++;
      state.events.push('shard');
      if (!state.exitOpen && state.shardsCollected >= state.shardsNeeded) {
        state.exitOpen = true;
        state.events.push('unlock');
      }
      refreshMessage(state);
    }
  }

  // Exit gate.
  if (nx === state.exit.x && ny === state.exit.y) {
    if (state.exitOpen) {
      finishLevel(state);
    } else {
      state.message = sealedMessage(state);
    }
  }
  return true;
}

/**
 * Attempt a manual step. Returns true if the player moved.
 * Bumping a wall pushes a 'bump' event and returns false.
 */
export function tryMove(state, dx, dy) {
  return step(state, dx, dy, false);
}

/**
 * Queue a click-to-move path: cells to walk through, excluding the
 * player's current cell (as produced by findPath(...).slice(1)).
 * update() walks it one cell per PATH_STEP_MS. A manual tryMove, a
 * wall bump, or finishing the level clears the queue.
 */
export function queuePath(state, cells) {
  state.pathQueue = cells.map((c) => ({ x: c.x, y: c.y }));
  internal(state).pathTimerMs = 0;
}

// ---------------------------------------------------------------------------
// Per-frame update and flow controls
// ---------------------------------------------------------------------------

/**
 * Advance the game by dtMs: level timer, queued path walking, and
 * smooth interpolation of the render position toward the logical cell.
 */
export function update(state, dtMs) {
  if (state.phase === 'playing') {
    state.elapsedMs += dtMs;

    if (state.pathQueue.length > 0) {
      const box = internal(state);
      box.pathTimerMs += dtMs;
      while (box.pathTimerMs >= PATH_STEP_MS && state.pathQueue.length > 0) {
        box.pathTimerMs -= PATH_STEP_MS;
        const next = state.pathQueue[0];
        if (next.x === state.player.x && next.y === state.player.y) {
          state.pathQueue.shift();
          continue;
        }
        const dx = next.x - state.player.x;
        const dy = next.y - state.player.y;
        if (Math.abs(dx) + Math.abs(dy) !== 1 || !step(state, dx, dy, true)) {
          state.pathQueue = []; // stale/blocked path — abandon it
          break;
        }
        state.pathQueue.shift();
        if (state.phase !== 'playing') break; // stepped onto the exit
      }
      if (state.pathQueue.length === 0) box.pathTimerMs = 0;
    }
  }

  // Render-position easing (frame-rate independent exponential decay).
  // Runs outside 'playing' too so the sprite settles after finishing,
  // but not while paused, where the scene should freeze.
  if (state.phase !== 'paused') {
    const k = 1 - Math.exp(-FOLLOW_RATE * (dtMs / 1000));
    const p = state.player;
    p.fx += (p.x - p.fx) * k;
    p.fy += (p.y - p.fy) * k;
    // Snap when close enough to avoid endless sub-pixel drift.
    if (Math.abs(p.x - p.fx) < 0.001) p.fx = p.x;
    if (Math.abs(p.y - p.fy) < 0.001) p.fy = p.y;
  }
}

/** Pause during play; resume from pause. No-op in other phases. */
export function togglePause(state) {
  if (state.phase === 'playing') state.phase = 'paused';
  else if (state.phase === 'paused') state.phase = 'playing';
}

/**
 * Restart the current level with the identical maze (same seed).
 * If the level had already been finished, its result/score are rolled
 * back first so replaying it can't double-count.
 */
export function restartLevel(state) {
  const last = state.results[state.results.length - 1];
  if (
    (state.phase === 'levelComplete' || state.phase === 'campaignComplete') &&
    last && last.levelIndex === state.levelIndex
  ) {
    state.results.pop();
    state.score -= last.score;
  }
  startLevel(state, state.levelIndex);
}

/** Advance from the level-complete screen to the next level. */
export function nextLevel(state) {
  if (state.phase !== 'levelComplete') return;
  if (state.levelIndex >= LEVELS.length - 1) {
    state.phase = 'campaignComplete';
  } else {
    startLevel(state, state.levelIndex + 1);
  }
}
