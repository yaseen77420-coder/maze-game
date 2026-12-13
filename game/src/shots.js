// Emberdeep — deterministic screenshot staging (?shot=start|play|deep|win).
// Every state is reached honestly through the logic API: real pathfinding,
// real tryMove steps, real shard collection and gate unlocks. Earlier
// levels are genuinely completed (not jumped over) so the accumulated
// score in the HUD is the real total. The only cosmetic adjustment is
// elapsedMs, set to a plausible walking pace before each final gate step
// so score/stars are computed from it, and snapping the float render
// position onto the final cell so the bearer isn't caught mid-step.

import { startRun, startLevel, tryMove, nextLevel } from './game.js';
import { findPath, openNeighbors } from './maze.js';

const MAX_STEPS = 4000; // hard guard: autopilot can never loop forever
const MS_PER_MOVE = 420; // plausible human pace for the staged timer

// Path cells from the player to a target, excluding the player's own cell.
function pathCells(state, target) {
  if (!target) return [];
  const path = findPath(state.maze, { x: state.player.x, y: state.player.y }, target);
  if (!path || path.length === 0) return [];
  // findPath may or may not include the starting cell; normalise either way.
  return (path[0].x === state.player.x && path[0].y === state.player.y)
    ? path.slice(1)
    : path.slice();
}

// BFS route to a cell that never steps onto any avoided cell (e.g. the
// exit gate, which would end the level, or a shard we want left glowing
// in frame). Returns the cells to step through, or null if unreachable
// without crossing an avoided cell. The maze has loops, so a staging
// cell on the far side of the gate is often reachable the long way round.
function routeAvoiding(state, target, avoidCells) {
  const { cols, rows } = state.maze;
  const blocked = new Set(
    avoidCells.filter(Boolean).map((c) => c.y * cols + c.x),
  );
  const start = { x: state.player.x, y: state.player.y };
  if (start.x === target.x && start.y === target.y) return [];
  const prev = new Map([[start.y * cols + start.x, null]]);
  const queue = [start];
  while (queue.length > 0) {
    const cell = queue.shift();
    for (const n of openNeighbors(state.maze, cell.x, cell.y)) {
      const key = n.y * cols + n.x;
      if (prev.has(key) || blocked.has(key)) continue;
      prev.set(key, cell);
      if (n.x === target.x && n.y === target.y) {
        const route = [];
        let cur = { x: n.x, y: n.y };
        while (cur && !(cur.x === start.x && cur.y === start.y)) {
          route.unshift(cur);
          cur = prev.get(cur.y * cols + cur.x);
        }
        return route;
      }
      queue.push({ x: n.x, y: n.y });
    }
  }
  return null;
}

function walkRoute(state, route) {
  let taken = 0;
  for (const cell of route || []) {
    if (state.phase !== 'playing' || taken >= MAX_STEPS) break;
    if (!stepTo(state, cell)) break;
    taken++;
  }
  return taken;
}

function stepTo(state, cell) {
  const dx = cell.x - state.player.x;
  const dy = cell.y - state.player.y;
  if (Math.abs(dx) + Math.abs(dy) !== 1) return false; // path went stale
  return tryMove(state, dx, dy);
}

// Walk toward a target cell. With fraction < 1, stop partway along the
// path (used to stage "mid-journey" shots). Returns steps actually taken.
function walkToward(state, target, fraction = 1) {
  const cells = pathCells(state, target);
  if (cells.length === 0) return 0;

  // A partway walk must never actually arrive: on a short path the staged
  // shot would otherwise collect the shard / step through the gate and
  // change phase. Stop at least one cell short (or stay put if adjacent).
  const wanted = fraction >= 1
    ? cells.length
    : Math.min(cells.length - 1, Math.max(0, Math.floor(cells.length * fraction)));

  let taken = 0;
  for (const cell of cells) {
    if (taken >= wanted || taken >= MAX_STEPS) break;
    if (state.phase !== 'playing') break;
    if (!stepTo(state, cell)) break;
    taken++;
  }
  return taken;
}

function isCellVisible(state, cell) {
  if (!cell || !state.visible || !state.maze) return false;
  return !!state.visible[cell.y * state.maze.cols + cell.x];
}

// Approach a target until it is lit inside the lantern radius, stopping
// with ~2-3 path cells still to go so the shot shows the bearer walking
// toward it rather than standing on it. Steps one cell at a time and
// checks visibility after each step (walls can hide a nearby cell), so
// the final frame genuinely contains the target whenever the maze allows.
function approachUntilVisible(state, target, avoid = null) {
  let taken = 0;
  while (state.phase === 'playing' && taken < MAX_STEPS) {
    const cells = pathCells(state, target);
    const remaining = cells.length;
    if (remaining <= 2) break; // close enough; never step onto the target
    if (remaining <= 3 && isCellVisible(state, target)) break;
    if (!stepTo(state, cells[0])) break;
    taken++;
    // Stop as soon as the target is lit with a short approach still ahead.
    const left = pathCells(state, target).length;
    if (left >= 2 && left <= 3 && isCellVisible(state, target)) break;
  }
  if (isCellVisible(state, target)) return taken;

  // The direct approach can end around a corner from the target, two path
  // cells away but still in darkness. Try nearby staging cells instead —
  // cells 2-4 path steps from the target, preferring ones sharing its row
  // or column (a straight corridor usually means line of sight) — walking
  // to each for real and checking whether the target is lit from there.
  // Routes that would step onto the target (or the avoided cell, e.g. the
  // exit while approaching a shard) are skipped.
  // First try cells on a straight corridor ray out of the target: line of
  // sight down an open corridor is the surest way to have it lit from
  // 2-3 cells away.
  const rayCells = [];
  for (const first of openNeighbors(state.maze, target.x, target.y)) {
    let cell = first;
    for (let dist = 1; dist <= 3; dist++) {
      if (dist >= 2) rayCells.push({ x: cell.x, y: cell.y, dist });
      const next = openNeighbors(state.maze, cell.x, cell.y)
        .find((n) => n.dx === first.dx && n.dy === first.dy);
      if (!next) break;
      cell = next;
    }
  }
  rayCells.sort((a, b) => Math.abs(a.dist - 3) - Math.abs(b.dist - 3));
  for (const cand of rayCells) {
    if (state.phase !== 'playing') break;
    if (avoid && cand.x === avoid.x && cand.y === avoid.y) continue;
    const route = routeAvoiding(state, cand, [target, avoid]);
    if (!route || route.length > 28) continue; // no marathon detours for a shot
    taken += walkRoute(state, route);
    if (state.phase === 'playing' && isCellVisible(state, target)) return taken;
  }

  const { cols, rows } = state.maze;
  const candidates = [];
  for (let y = Math.max(0, target.y - 5); y <= Math.min(rows - 1, target.y + 5); y++) {
    for (let x = Math.max(0, target.x - 5); x <= Math.min(cols - 1, target.x + 5); x++) {
      if (x === target.x && y === target.y) continue;
      if (avoid && x === avoid.x && y === avoid.y) continue;
      const toTarget = findPath(state.maze, { x, y }, target);
      if (!toTarget) continue;
      const dist = (toTarget[0].x === x && toTarget[0].y === y)
        ? toTarget.length - 1 : toTarget.length;
      if (dist < 2 || dist > 4) continue;
      const euclid = Math.hypot(x - target.x, y - target.y);
      const aligned = (x === target.x || y === target.y) ? 0 : 1;
      candidates.push({ x, y, dist, euclid, aligned });
    }
  }
  candidates.sort((a, b) =>
    a.aligned - b.aligned
    || Math.abs(a.dist - 3) - Math.abs(b.dist - 3)
    || a.euclid - b.euclid);
  for (const cand of candidates.slice(0, 8)) {
    if (state.phase !== 'playing') break;
    const route = routeAvoiding(state, cand, [target, avoid]);
    if (!route || route.length > 28) continue;
    taken += walkRoute(state, route);
    if (state.phase === 'playing' && isCellVisible(state, target)) break;
  }
  if (isCellVisible(state, target) || state.phase !== 'playing') return taken;

  // Last resort: step to the cell right before the target. A neighbouring
  // cell through an opening is always inside the lantern radius, so the
  // target is guaranteed lit in frame, one step ahead of the bearer.
  const route = pathCells(state, target);
  if (!(avoid && route.slice(0, -1).some((c) => c.x === avoid.x && c.y === avoid.y))) {
    let guard = 0;
    while (state.phase === 'playing' && guard++ < MAX_STEPS) {
      const cells = pathCells(state, target);
      if (cells.length <= 1) break;
      if (!stepTo(state, cells[0])) break;
      taken++;
    }
  }
  return taken;
}

function untakenShards(state) {
  return (state.shards || []).filter((s) => !s.taken);
}

// Collect every remaining shard, nearest first, re-pathing after each one
// (collecting can change nothing about the maze, but nearest-first keeps
// the walk — and therefore the explored map — looking like real play).
function collectAllShards(state) {
  let guard = 0;
  while (untakenShards(state).length > 0 && guard++ < 64) {
    if (state.phase !== 'playing') break;
    let best = null;
    let bestLen = Infinity;
    for (const shard of untakenShards(state)) {
      const len = pathCells(state, shard).length || Infinity;
      if (len < bestLen) { bestLen = len; best = shard; }
    }
    if (!best || !Number.isFinite(bestLen)) break;
    const before = state.shardsCollected;
    walkToward(state, best, 1);
    if (state.shardsCollected === before && untakenShards(state).includes(best)) {
      break; // couldn't reach it; don't spin
    }
  }
}

// Genuinely finish the current level: every shard, then through the gate.
// The timer is set to a plausible walking pace BEFORE the final step, so
// the score and stars the logic computes are based on it rather than on
// the autopilot's instant traversal.
function completeCurrentLevel(state) {
  const movesAtStart = state.moves || 0; // moves accumulate across levels
  collectAllShards(state);
  if (state.phase !== 'playing' || !state.exit) return;
  walkToward(state, state.exit, 0.999); // stops one cell short
  const levelMoves = (state.moves || 0) - movesAtStart;
  state.elapsedMs = Math.max(state.elapsedMs || 0, (levelMoves + 1) * MS_PER_MOVE);
  walkToward(state, state.exit, 1);
}

// Start a run and honestly clear every level before targetIndex, advancing
// with nextLevel between clears, so score/results accumulate for real.
// Falls back to a direct startLevel jump only if a clear somehow fails,
// so staging can never wedge on the wrong level.
function reachLevel(state, targetIndex) {
  startRun(state);
  let guard = 0;
  while (state.levelIndex < targetIndex && guard++ < 16) {
    completeCurrentLevel(state);
    if (state.phase === 'levelComplete') {
      nextLevel(state);
    } else {
      break;
    }
  }
  if (state.levelIndex !== targetIndex || state.phase !== 'playing') {
    startLevel(state, targetIndex);
  }
}

function settle(state, movesAtLevelStart = 0) {
  // Snap render position onto the cell and make the timer agree with the
  // move counter. Drain staged events so no burst of step/shard sounds
  // fires when the screenshot page loads.
  if (state.player) {
    state.player.fx = state.player.x;
    state.player.fy = state.player.y;
  }
  if (state.phase === 'playing' || state.phase === 'levelComplete') {
    // Timer is per-level; moves accumulate across the run, so only count
    // the moves made on this level.
    const levelMoves = Math.max(0, (state.moves || 0) - movesAtLevelStart);
    state.elapsedMs = Math.max(state.elapsedMs || 0, levelMoves * MS_PER_MOVE);
  }
  if (Array.isArray(state.events)) state.events.length = 0;
  if (Array.isArray(state.pathQueue)) state.pathQueue.length = 0;
}

export function stageShot(state, name) {
  switch (name) {
    case 'start': {
      // createGame already leaves us on the title phase with level 0's maze
      // behind it and visibility computed at the start cell.
      settle(state);
      break;
    }

    case 'play': {
      // Level 2 (index 1), reached by genuinely clearing level 1 so the
      // score is the accumulated total. Collect the first ember, then
      // approach the next one until it is lit in frame ahead of the
      // bearer, with the minimap visibly part-filled.
      reachLevel(state, 1);
      const movesAtStart = state.moves || 0;
      const first = untakenShards(state)[0];
      if (first) walkToward(state, first, 1);
      const next = untakenShards(state)[0] || state.exit;
      if (next) approachUntilVisible(state, next, state.exit);
      settle(state, movesAtStart);
      break;
    }

    case 'deep': {
      // Level 4 (index 3), reached by genuinely clearing levels 1-3 so
      // the score is the accumulated total. Every ember gathered, gate
      // open, then approach the exit until the open teal gate itself is
      // lit inside the lantern radius, a few cells ahead of the bearer,
      // with a well-charted minimap behind them.
      reachLevel(state, 3);
      const movesAtStart = state.moves || 0;
      collectAllShards(state);
      if (state.exit) approachUntilVisible(state, state.exit);
      state.message = '';
      settle(state, movesAtStart);
      break;
    }

    case 'win': {
      // Level 1 cleared for real, then level 2 (index 1) played to
      // completion: shards, gate, levelComplete phase with genuine
      // stats, stars, and an accumulated total score.
      reachLevel(state, 1);
      const movesAtStart = state.moves || 0;
      completeCurrentLevel(state);
      settle(state, movesAtStart);
      break;
    }

    default:
      // Unknown shot name: leave the game exactly as created.
      break;
  }
  return state;
}
