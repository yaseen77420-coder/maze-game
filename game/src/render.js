// Emberdeep — presentation layer.
// Everything is drawn with canvas shapes: no images, no web fonts, no network.
// Logical canvas is 1280x800; main.js scales the backing store and sets the
// transform, so every coordinate below is in logical pixels.

import { LEVELS } from './game.js';
import { WALL } from './maze.js';

export const LOGICAL_W = 1280;
export const LOGICAL_H = 800;
export const VIEW_W = 920;          // maze viewport width; sidebar takes the rest
export const VIEW_H = 800;
export const CELL = 46;             // base cell size; actual size is dynamic (see below)
// Dynamic cell size for the current frame, set by drawViewport from
// getViewportTransform. All cell-space drawing reads this, so smaller
// mazes get bigger cells and fill the viewport.
let cellPx = CELL;

const SIDEBAR_X = VIEW_W;
const SIDEBAR_W = LOGICAL_W - VIEW_W;

// ---------------------------------------------------------------- palette
const INK = [11, 14, 26];           // #0b0e1a indigo-black
const INK_DEEP = [5, 7, 15];
const STONE_HI = [74, 86, 128];     // lit stone top face
const STONE = [42, 51, 80];         // #2a3350
const STONE_LO = [28, 35, 56];      // #1c2338
const FLOOR_A = [52, 58, 86];
const FLOOR_B = [44, 50, 76];
const AMBER = [255, 179, 71];       // #ffb347 lantern
const AMBER_DEEP = [255, 140, 66];  // #ff8c42
const EMBER = [255, 123, 51];       // #ff7b33
const TEAL = [46, 230, 200];        // #2ee6c8 exit gate
const TEAL_DEEP = [18, 120, 110];
const PAPER = [243, 233, 210];      // #f3e9d2 warm off-white
const MUTED = [139, 147, 184];      // #8b93b8
const GOLD = [212, 175, 105];

const SERIF = 'Georgia, "Times New Roman", Times, serif';
const SANS = '"Segoe UI", system-ui, -apple-system, Helvetica, Arial, sans-serif';

// ---------------------------------------------------------------- helpers
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;

function mix(c1, c2, t) {
  return [
    Math.round(lerp(c1[0], c2[0], t)),
    Math.round(lerp(c1[1], c2[1], t)),
    Math.round(lerp(c1[2], c2[2], t)),
  ];
}
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

// Deterministic per-cell hash in [0,1). Salt separates the different uses
// (floor tint, cracks, pebbles, wall joints) so they don't correlate.
function hash2(x, y, salt = 0) {
  let h = (x * 374761393 + y * 668265263 + salt * 974634211) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function formatTime(ms) {
  const total = Math.max(0, Math.floor(ms || 0));
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const t = Math.floor((total % 1000) / 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${t}`;
}
function formatParTime(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

function setTracking(ctx, px) {
  try { ctx.letterSpacing = `${px}px`; } catch { /* older canvas: ignore */ }
}

function wrapLines(ctx, text, maxWidth, maxLines = 3) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (ctx.measureText(trial).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length >= maxLines) break;
    } else {
      line = trial;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

// ------------------------------------------------------------ camera math
// Camera is expressed as the world-pixel coordinate sitting at the
// viewport's top-left corner (negative when the maze is centred with
// margin around it).
//
// Cell size is dynamic: when the whole maze fits the viewport at a cell
// size of at least the base 46px, scale cells up (capped at 64px) so the
// maze fills the frame — e.g. a 17x12 maze gets ~54px cells and spans the
// full width. Larger mazes use 52px cells with a follow camera that
// prefers centring on the player, allowing a couple of cells of dark void
// past the maze edge rather than pinning the player to a corner of the
// frame (e.g. 25x16 at 52px is 1300x832, so the frame stays full).
export function getViewportTransform(state) {
  const maze = state.maze || { cols: 1, rows: 1 };
  const fitCell = Math.min(VIEW_W / maze.cols, VIEW_H / maze.rows);
  const cell = fitCell >= CELL ? Math.min(64, fitCell) : 52;
  const mazeW = maze.cols * cell;
  const mazeH = maze.rows * cell;
  const px = ((state.player?.fx ?? state.player?.x ?? 0) + 0.5) * cell;
  const py = ((state.player?.fy ?? state.player?.y ?? 0) + 0.5) * cell;
  const voidPad = cell * 2.2; // dark margin allowed past an edge to centre the player
  const camX = mazeW <= VIEW_W
    ? (mazeW - VIEW_W) / 2
    : clamp(px - VIEW_W / 2, -voidPad, mazeW - VIEW_W + voidPad);
  const camY = mazeH <= VIEW_H
    ? (mazeH - VIEW_H) / 2
    : clamp(py - VIEW_H / 2, -voidPad, mazeH - VIEW_H + voidPad);
  return { cell, camX, camY, viewW: VIEW_W, viewH: VIEW_H, mazeW, mazeH };
}

// Logical canvas point -> maze cell, or null when outside the maze/viewport.
export function screenToCell(state, lx, ly) {
  if (lx < 0 || lx >= VIEW_W || ly < 0 || ly >= VIEW_H) return null;
  const t = getViewportTransform(state);
  const cx = Math.floor((lx + t.camX) / t.cell);
  const cy = Math.floor((ly + t.camY) / t.cell);
  const { cols, rows } = state.maze || { cols: 0, rows: 0 };
  if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return null;
  return { x: cx, y: cy };
}

// ------------------------------------------------------------- cell light
// 1 = fully lantern-lit, ~0.3 = explored memory, ~0 = never seen.
function cellLight(state, x, y) {
  const { cols, rows } = state.maze;
  if (x < 0 || y < 0 || x >= cols || y >= rows) return 0;
  const i = y * cols + x;
  if (state.visible && state.visible[i]) {
    const radius = state.level?.fogRadius ?? LEVELS[state.levelIndex]?.fogRadius ?? 5;
    const dx = x - (state.player?.fx ?? state.player?.x ?? 0);
    const dy = y - (state.player?.fy ?? state.player?.y ?? 0);
    const dist = Math.hypot(dx, dy);
    return clamp(1.12 - dist / (radius + 1.6), 0.22, 1);
  }
  if (state.explored && state.explored[i]) return 0.3;
  return 0;
}
const isExplored = (state, x, y) =>
  !!(state.explored && state.explored[y * state.maze.cols + x]);
const isVisible = (state, x, y) =>
  !!(state.visible && state.visible[y * state.maze.cols + x]);

// Facing may arrive as a string ('down'), a vector {x,y}, or an angle.
// Normalise all three to a unit vector; default is facing the viewer.
function facingVector(player) {
  const f = player?.facing;
  if (f && typeof f === 'object' && (f.x || f.y)) {
    const m = Math.hypot(f.x, f.y) || 1;
    return { x: f.x / m, y: f.y / m };
  }
  if (typeof f === 'number' && Number.isFinite(f)) {
    return { x: Math.cos(f), y: Math.sin(f) };
  }
  switch (String(f || '').toLowerCase()) {
    case 'up': case 'north': case 'n': return { x: 0, y: -1 };
    case 'left': case 'west': case 'w': return { x: -1, y: 0 };
    case 'right': case 'east': case 'e': return { x: 1, y: 0 };
    default: return { x: 0, y: 1 };
  }
}

// ------------------------------------------------------- footstep particles
// The one piece of render-side state: dust puffs where the bearer steps.
// Everything else is a pure function of (state, time) so screenshots of a
// staged state are stable.
const puffs = [];
let lastCellKey = '';
let lastFrameTime = 0;

function updatePuffs(state, time, sx, sy) {
  const dt = clamp(time - lastFrameTime, 0, 60);
  lastFrameTime = time;
  const key = `${state.levelIndex}:${state.player?.x},${state.player?.y}`;
  if (key !== lastCellKey) {
    if (lastCellKey && state.phase === 'playing') {
      for (let i = 0; i < 5; i++) {
        puffs.push({
          x: sx + (hash2(i, time | 0, 7) - 0.5) * 14,
          y: sy + 15 + hash2(i, time | 0, 8) * 4,
          vx: (hash2(i, time | 0, 9) - 0.5) * 0.03,
          vy: -0.008 - hash2(i, time | 0, 10) * 0.02,
          born: time,
          life: 520 + hash2(i, time | 0, 11) * 320,
        });
      }
      if (puffs.length > 60) puffs.splice(0, puffs.length - 60);
    }
    lastCellKey = key;
  }
  for (let i = puffs.length - 1; i >= 0; i--) {
    const p = puffs[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (time - p.born > p.life) puffs.splice(i, 1);
  }
}

// =================================================================== main
export function render(state, ctx, view = {}) {
  const time = view.time ?? (typeof performance !== 'undefined' ? performance.now() : 0);

  // Backdrop for the whole logical canvas.
  const bg = ctx.createLinearGradient(0, 0, 0, LOGICAL_H);
  bg.addColorStop(0, rgb(mix(INK, [24, 32, 60], 0.55)));
  bg.addColorStop(0.55, rgb(INK));
  bg.addColorStop(1, rgb(INK_DEEP));
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  drawViewport(state, ctx, time);
  drawSidebar(state, ctx, time, view);

  if (state.phase === 'title') drawTitleOverlay(state, ctx, time);
  else if (state.phase === 'levelComplete') drawLevelComplete(state, ctx, time);
  else if (state.phase === 'campaignComplete') drawCampaignComplete(state, ctx, time);
  else if (state.phase === 'paused') drawPaused(state, ctx, time);

  // Hairline frame around the whole stage.
  ctx.strokeStyle = rgba(GOLD, 0.28);
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, LOGICAL_W - 1, LOGICAL_H - 1);
}

// =============================================================== viewport
// Sprites are authored at the base 46px cell; scale them with the dynamic
// cell size so they keep their proportion of a cell on smaller mazes.
function drawScaled(ctx, cx, cy, draw) {
  const s = cellPx / CELL;
  if (Math.abs(s - 1) < 0.01) { draw(); return; }
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  ctx.translate(-cx, -cy);
  draw();
  ctx.restore();
}

function drawViewport(state, ctx, time) {
  const maze = state.maze;
  if (!maze) return;
  const t = getViewportTransform(state);
  cellPx = t.cell; // every cell-space helper below reads the dynamic size
  const flicker = 0.92 + 0.08 * Math.sin(time / 130) * Math.sin(time / 47 + 1.7);
  const playerSX = ((state.player?.fx ?? 0) + 0.5) * cellPx - t.camX;
  const playerSY = ((state.player?.fy ?? 0) + 0.5) * cellPx - t.camY;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, VIEW_W, VIEW_H);
  ctx.clip();

  // Unexplored darkness: near-black with a cold blue breath, plus a faint
  // scatter of stone grain so it reads as unlit rock rather than a void.
  const dark = ctx.createRadialGradient(
    playerSX, playerSY, 60, playerSX, playerSY, 720,
  );
  dark.addColorStop(0, '#141a30');
  dark.addColorStop(0.45, '#0a0e1e');
  dark.addColorStop(1, '#05070f');
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  drawDarkGrain(ctx, t);

  const x0 = Math.max(0, Math.floor(t.camX / cellPx) - 1);
  const y0 = Math.max(0, Math.floor(t.camY / cellPx) - 1);
  const x1 = Math.min(maze.cols - 1, Math.ceil((t.camX + VIEW_W) / cellPx) + 1);
  const y1 = Math.min(maze.rows - 1, Math.ceil((t.camY + VIEW_H) / cellPx) + 1);
  const sxOf = (x) => x * cellPx - t.camX;
  const syOf = (y) => y * cellPx - t.camY;

  // Floor.
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const light = cellLight(state, x, y);
      if (light <= 0.01) continue;
      drawFloorTile(ctx, x, y, sxOf(x), syOf(y), light);
    }
  }

  // Carved start circle, under everything else in its cell.
  if (state.start && cellLight(state, state.start.x, state.start.y) > 0.01) {
    const scx = sxOf(state.start.x) + cellPx / 2;
    const scy = syOf(state.start.y) + cellPx / 2;
    drawScaled(ctx, scx, scy, () =>
      drawStartCircle(ctx, scx, scy, cellLight(state, state.start.x, state.start.y)));
  }

  // Click-to-walk trail: fading amber dots along the queued path, drawn
  // only on charted cells so it never leaks the route through the dark.
  drawPathTrail(state, ctx, sxOf, syOf, time);

  // Walls (raised blocks), then corner caps where walls meet.
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      drawCellWalls(state, ctx, x, y, sxOf(x), syOf(y));
    }
  }
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      drawCornerCap(state, ctx, x, y, sxOf(x), syOf(y));
    }
  }

  // Gate and shards sit above the stonework.
  if (state.exit) {
    const light = cellLight(state, state.exit.x, state.exit.y);
    if (light > 0.01) {
      const gcx = sxOf(state.exit.x) + cellPx / 2;
      const gcy = syOf(state.exit.y) + cellPx / 2;
      drawScaled(ctx, gcx, gcy, () => drawExitGate(state, ctx, gcx, gcy, light, time));
    }
  }
  for (const shard of state.shards || []) {
    if (shard.taken) continue;
    const light = cellLight(state, shard.x, shard.y);
    if (light <= 0.01) continue;
    const hcx = sxOf(shard.x) + cellPx / 2;
    const hcy = syOf(shard.y) + cellPx / 2;
    drawScaled(ctx, hcx, hcy, () =>
      drawShard(ctx, hcx, hcy, light, time, shard.x * 31 + shard.y * 17));
  }

  // Footstep dust, then the bearer.
  updatePuffs(state, time, playerSX, playerSY);
  for (const p of puffs) {
    const age = (time - p.born) / p.life;
    ctx.fillStyle = rgba(mix(PAPER, AMBER, 0.4), 0.16 * (1 - age));
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, 3 + age * 7, 2 + age * 3.5, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  drawScaled(ctx, playerSX, playerSY, () =>
    drawPlayer(state, ctx, playerSX, playerSY, time, flicker));

  // Lantern light: warm additive pool, then the darkness falloff.
  ctx.globalCompositeOperation = 'lighter';
  const glowR = 250 * flicker * (cellPx / CELL);
  const glow = ctx.createRadialGradient(playerSX, playerSY, 0, playerSX, playerSY, glowR);
  glow.addColorStop(0, rgba(AMBER, 0.30));
  glow.addColorStop(0.35, rgba(AMBER_DEEP, 0.14));
  glow.addColorStop(1, rgba(AMBER_DEEP, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(playerSX - glowR, playerSY - glowR, glowR * 2, glowR * 2);
  ctx.globalCompositeOperation = 'source-over';

  const shade = ctx.createRadialGradient(playerSX, playerSY, 90, playerSX, playerSY, 640);
  shade.addColorStop(0, 'rgba(2,4,10,0)');
  shade.addColorStop(0.55, 'rgba(2,4,10,0.18)');
  shade.addColorStop(1, 'rgba(2,4,10,0.58)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);

  drawDustMotes(ctx, playerSX, playerSY, time);
  drawExitBeacon(state, ctx, playerSX, playerSY, t, time);

  // Viewport vignette + divider against the sidebar.
  const vig = ctx.createRadialGradient(VIEW_W / 2, VIEW_H / 2, 320, VIEW_W / 2, VIEW_H / 2, 720);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.42)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);

  ctx.restore();

  const divider = ctx.createLinearGradient(0, 0, 0, VIEW_H);
  divider.addColorStop(0, rgba(GOLD, 0.05));
  divider.addColorStop(0.5, rgba(GOLD, 0.45));
  divider.addColorStop(1, rgba(GOLD, 0.05));
  ctx.fillStyle = divider;
  ctx.fillRect(VIEW_W - 1, 0, 2, VIEW_H);
}

function drawDarkGrain(ctx, t) {
  // Sparse deterministic specks in the unlit rock, fixed to world space so
  // they don't swim when the camera moves.
  ctx.fillStyle = 'rgba(120,140,200,0.05)';
  const gx0 = Math.floor(t.camX / cellPx);
  const gy0 = Math.floor(t.camY / cellPx);
  for (let gy = gy0; gy < gy0 + 19; gy++) {
    for (let gx = gx0; gx < gx0 + 22; gx++) {
      for (let k = 0; k < 3; k++) {
        const px = gx * cellPx + hash2(gx, gy, 40 + k) * cellPx - t.camX;
        const py = gy * cellPx + hash2(gx, gy, 50 + k) * cellPx - t.camY;
        ctx.fillRect(px, py, 1.6, 1.6);
      }
    }
  }
}

function drawFloorTile(ctx, x, y, sx, sy, light) {
  const checker = (x + y) % 2 === 0;
  const variation = (hash2(x, y, 1) - 0.5) * 0.16;
  let base = mix(checker ? FLOOR_A : FLOOR_B, AMBER_DEEP, 0.10 * light);
  base = mix(INK_DEEP, base, clamp(light + variation, 0, 1));
  if (light <= 0.31) base = mix(base, [38, 46, 74], 0.45); // memory goes cold

  ctx.fillStyle = rgb(base);
  ctx.fillRect(sx + 0.5, sy + 0.5, cellPx - 1, cellPx - 1);

  // Bevel: lit top/left edges, shadowed bottom/right.
  ctx.fillStyle = rgba(PAPER, 0.07 * light);
  ctx.fillRect(sx + 0.5, sy + 0.5, cellPx - 1, 1.5);
  ctx.fillRect(sx + 0.5, sy + 0.5, 1.5, cellPx - 1);
  ctx.fillStyle = `rgba(0,0,0,${0.28 * light})`;
  ctx.fillRect(sx + 0.5, sy + cellPx - 2, cellPx - 1, 1.5);
  ctx.fillRect(sx + cellPx - 2, sy + 0.5, 1.5, cellPx - 1);

  // Occasional crack, worn flagstone style.
  if (hash2(x, y, 2) > 0.78) {
    ctx.strokeStyle = `rgba(0,0,0,${0.30 * light})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    let cx = sx + 8 + hash2(x, y, 3) * 12;
    let cy = sy + 6 + hash2(x, y, 4) * 8;
    ctx.moveTo(cx, cy);
    for (let i = 0; i < 3; i++) {
      cx += 6 + hash2(x, y, 5 + i) * 8;
      cy += 5 + hash2(x, y, 8 + i) * 7;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }
  // Pebbles / grit.
  ctx.fillStyle = rgba(PAPER, 0.10 * light);
  for (let k = 0; k < 3; k++) {
    if (hash2(x, y, 12 + k) > 0.45) {
      ctx.beginPath();
      ctx.arc(sx + 6 + hash2(x, y, 15 + k) * (cellPx - 12),
        sy + 6 + hash2(x, y, 18 + k) * (cellPx - 12),
        0.9 + hash2(x, y, 21 + k) * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawPathTrail(state, ctx, sxOf, syOf, time) {
  const queue = state.pathQueue;
  if (!Array.isArray(queue) || queue.length === 0 || state.phase !== 'playing') return;
  queue.forEach((cell, i) => {
    if (!cell || typeof cell.x !== 'number' || typeof cell.y !== 'number') return;
    if (cell.x === state.player?.x && cell.y === state.player?.y) return;
    const light = cellLight(state, cell.x, cell.y);
    if (light <= 0.01) return;
    const fade = clamp(1 - i / Math.max(8, queue.length), 0.25, 1);
    const pulse = 0.75 + 0.25 * Math.sin(time / 300 - i * 0.9);
    const px = sxOf(cell.x) + cellPx / 2;
    const py = syOf(cell.y) + cellPx / 2;
    ctx.fillStyle = rgba(AMBER, 0.34 * fade * pulse * clamp(light + 0.25, 0, 1));
    ctx.beginPath();
    ctx.arc(px, py, 3.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = rgba(PAPER, 0.5 * fade * pulse);
    ctx.beginPath();
    ctx.arc(px, py, 1.3, 0, Math.PI * 2);
    ctx.fill();
  });
  // Destination ring on the final queued cell, if it's charted.
  const dest = queue[queue.length - 1];
  if (dest && cellLight(state, dest.x, dest.y) > 0.01) {
    const px = sxOf(dest.x) + cellPx / 2;
    const py = syOf(dest.y) + cellPx / 2;
    ctx.strokeStyle = rgba(AMBER, 0.55 + 0.3 * Math.sin(time / 320));
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(px, py, 9 + Math.sin(time / 320) * 1.6, 0, Math.PI * 2);
    ctx.stroke();
  }
}

const wallT = () => Math.round(13 * cellPx / CELL); // wall block thickness, scales with cell

function drawCellWalls(state, ctx, x, y, sx, sy) {
  const { cols, rows, walls } = state.maze;
  const w = walls[y * cols + x];
  // North and west for every cell; south/east only on the outer rim, so
  // each interior wall is drawn exactly once.
  if (w & WALL.N) drawWallSegment(ctx, sx, sy, true, Math.max(cellLight(state, x, y), cellLight(state, x, y - 1)), x, y, 0);
  if (w & WALL.W) drawWallSegment(ctx, sx, sy, false, Math.max(cellLight(state, x, y), cellLight(state, x - 1, y)), x, y, 1);
  if (y === rows - 1 && (w & WALL.S)) drawWallSegment(ctx, sx, sy + cellPx, true, cellLight(state, x, y), x, y, 2);
  if (x === cols - 1 && (w & WALL.E)) drawWallSegment(ctx, sx + cellPx, sy, false, cellLight(state, x, y), x, y, 3);
}

// One raised stone block run along a grid line. (gx, gy) is the line's
// start corner in screen space; horizontal runs go right, vertical go down.
function drawWallSegment(ctx, gx, gy, horizontal, light, cx, cy, dir) {
  if (light <= 0.01) return;
  const half = wallT() / 2;
  const len = cellPx + wallT();
  const x = horizontal ? gx - half : gx - half;
  const y = horizontal ? gy - half : gy - half;
  const w = horizontal ? len : wallT();
  const h = horizontal ? wallT() : len;

  // Drop shadow cast onto the floor below/right of the block.
  ctx.fillStyle = `rgba(0,0,0,${0.42 * light})`;
  ctx.fillRect(x + 2, y + 5, w, h);

  // Side face (the bulk of the block), then the lighter top face.
  const side = mix(INK_DEEP, mix(STONE_LO, AMBER_DEEP, 0.06 * light), clamp(light, 0, 1));
  ctx.fillStyle = rgb(side);
  ctx.fillRect(x, y, w, h);

  const topH = horizontal ? 6 : h;
  const topW = horizontal ? w : 6;
  const top = mix(INK_DEEP, mix(STONE_HI, AMBER, 0.13 * light), clamp(light, 0, 1));
  ctx.fillStyle = rgb(top);
  ctx.fillRect(x, y, topW, topH);

  // Warm rim light along the very top edge, strongest near the lantern.
  ctx.fillStyle = rgba(mix(PAPER, AMBER, 0.55), 0.35 * light);
  if (horizontal) ctx.fillRect(x, y, w, 1.4);
  else ctx.fillRect(x, y, 1.4, h);

  // Stone joints across the block, offset per cell so runs don't align.
  ctx.fillStyle = `rgba(0,0,0,${0.35 * light})`;
  const joints = 2;
  for (let i = 1; i <= joints; i++) {
    const off = (len / (joints + 1)) * i + (hash2(cx, cy, 30 + dir * 4 + i) - 0.5) * 6;
    if (horizontal) ctx.fillRect(x + off, y + 1, 1.4, h - 2);
    else ctx.fillRect(x + 1, y + off, w - 2, 1.4);
  }
  // A chipped highlight fleck here and there.
  if (hash2(cx, cy, 60 + dir) > 0.6) {
    ctx.fillStyle = rgba(PAPER, 0.16 * light);
    const fx = x + hash2(cx, cy, 61 + dir) * (w - 4) + 2;
    const fy = y + hash2(cx, cy, 62 + dir) * Math.max(2, (horizontal ? 5 : h - 4)) + 1;
    ctx.fillRect(fx, fy, 2.4, 1.4);
  }
}

// Chunky cap where a north or west wall starts: sells the "built of blocks"
// look and hides segment seams at intersections.
function drawCornerCap(state, ctx, x, y, sx, sy) {
  const { cols, walls } = state.maze;
  const w = walls[y * cols + x];
  if (!(w & (WALL.N | WALL.W))) return;
  const light = Math.max(
    cellLight(state, x, y), cellLight(state, x - 1, y),
    cellLight(state, x, y - 1), cellLight(state, x - 1, y - 1),
  );
  if (light <= 0.01) return;
  const s = wallT() + 3;
  ctx.fillStyle = `rgba(0,0,0,${0.4 * light})`;
  ctx.fillRect(sx - s / 2 + 2, sy - s / 2 + 5, s, s);
  ctx.fillStyle = rgb(mix(INK_DEEP, STONE, clamp(light, 0, 1)));
  ctx.fillRect(sx - s / 2, sy - s / 2, s, s);
  ctx.fillStyle = rgb(mix(INK_DEEP, mix(STONE_HI, AMBER, 0.16 * light), clamp(light, 0, 1)));
  ctx.fillRect(sx - s / 2, sy - s / 2, s, 6);
  ctx.fillStyle = rgba(mix(PAPER, AMBER, 0.55), 0.4 * light);
  ctx.fillRect(sx - s / 2, sy - s / 2, s, 1.4);
}

function drawStartCircle(ctx, cx, cy, light) {
  ctx.save();
  ctx.globalAlpha = clamp(light, 0, 1);
  ctx.strokeStyle = rgba(mix(MUTED, GOLD, 0.5), 0.55);
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(cx, cy, 14, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = rgba(mix(MUTED, GOLD, 0.5), 0.30);
  ctx.beginPath();
  ctx.arc(cx, cy, 9.5, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.fillStyle = rgba(GOLD, 0.5);
    ctx.fillRect(cx + Math.cos(a) * 14 - 1, cy + Math.sin(a) * 14 - 1, 2, 2);
  }
  ctx.restore();
}

function drawShard(ctx, cx, cy, light, time, seedPhase) {
  const bob = Math.sin(time / 480 + seedPhase) * 2.6;
  const y = cy + bob - 2;
  ctx.save();
  ctx.globalAlpha = clamp(0.35 + light * 0.65, 0, 1);

  // Ground glow + halo.
  const halo = ctx.createRadialGradient(cx, y, 0, cx, y, 30);
  halo.addColorStop(0, rgba(EMBER, 0.55));
  halo.addColorStop(0.4, rgba(AMBER_DEEP, 0.22));
  halo.addColorStop(1, rgba(AMBER_DEEP, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(cx - 30, y - 30, 60, 60);
  ctx.fillStyle = rgba(EMBER, 0.18);
  ctx.beginPath();
  ctx.ellipse(cx, cy + 15, 11, 3.6, 0, 0, Math.PI * 2);
  ctx.fill();

  // Crystal: elongated diamond, faceted.
  const sway = Math.sin(time / 700 + seedPhase) * 0.10;
  ctx.translate(cx, y);
  ctx.rotate(sway);
  const grad = ctx.createLinearGradient(0, -13, 0, 13);
  grad.addColorStop(0, '#ffd98a');
  grad.addColorStop(0.45, '#ff9a3d');
  grad.addColorStop(1, '#e85d1a');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, -13);
  ctx.lineTo(6.5, -2);
  ctx.lineTo(3.4, 12);
  ctx.lineTo(-3.4, 12);
  ctx.lineTo(-6.5, -2);
  ctx.closePath();
  ctx.fill();
  // Facets.
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath();
  ctx.moveTo(0, -13); ctx.lineTo(6.5, -2); ctx.lineTo(0, 2); ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(120,30,0,0.28)';
  ctx.beginPath();
  ctx.moveTo(0, 2); ctx.lineTo(6.5, -2); ctx.lineTo(3.4, 12); ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,214,150,0.85)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, -13); ctx.lineTo(6.5, -2); ctx.lineTo(3.4, 12);
  ctx.lineTo(-3.4, 12); ctx.lineTo(-6.5, -2); ctx.closePath();
  ctx.stroke();
  // Hot core.
  ctx.fillStyle = 'rgba(255,246,220,0.95)';
  ctx.beginPath();
  ctx.ellipse(0, -1, 1.8, 4.6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Rising sparks.
  for (let i = 0; i < 5; i++) {
    const cycle = ((time / 1400) + hash2(seedPhase, i, 71)) % 1;
    const px = cx + (hash2(seedPhase, i, 72) - 0.5) * 20 + Math.sin(time / 300 + i * 2.1) * 2;
    const py = cy + 8 - cycle * 30;
    ctx.fillStyle = rgba(AMBER, (1 - cycle) * 0.8 * light);
    ctx.beginPath();
    ctx.arc(px, py, 1.3 - cycle * 0.6, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawExitGate(state, ctx, cx, cy, light, time) {
  const open = !!state.exitOpen;
  const needed = state.shardsNeeded ?? (state.shards ? state.shards.length : 0);
  const collected = state.shardsCollected ??
    (state.shards ? state.shards.filter((s) => s.taken).length : 0);
  const baseY = cy + 19;
  const gateW = 36;
  const gateH = 42;

  ctx.save();
  ctx.globalAlpha = clamp(0.4 + light * 0.6, 0, 1);

  // Light spill on the floor in front of the gate.
  const spill = ctx.createRadialGradient(cx, baseY, 0, cx, baseY, 46);
  spill.addColorStop(0, rgba(open ? TEAL : AMBER_DEEP, open ? 0.34 : 0.16));
  spill.addColorStop(1, rgba(TEAL, 0));
  ctx.fillStyle = spill;
  ctx.beginPath();
  ctx.ellipse(cx, baseY + 2, 46, 20, 0, 0, Math.PI * 2);
  ctx.fill();

  const archPath = (inset) => {
    const w = gateW - inset * 2;
    const top = baseY - gateH + inset;
    ctx.beginPath();
    ctx.moveTo(cx - w / 2, baseY);
    ctx.lineTo(cx - w / 2, top + w / 2);
    ctx.arc(cx, top + w / 2, w / 2, Math.PI, 0);
    ctx.lineTo(cx + w / 2, baseY);
    ctx.closePath();
  };

  // Stone surround.
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.save();
  ctx.translate(2, 4);
  archPath(-3);
  ctx.fill();
  ctx.restore();
  const stoneGrad = ctx.createLinearGradient(cx, baseY - gateH, cx, baseY);
  stoneGrad.addColorStop(0, rgb(mix(STONE_HI, open ? TEAL : AMBER, 0.18)));
  stoneGrad.addColorStop(1, rgb(STONE_LO));
  ctx.fillStyle = stoneGrad;
  archPath(-3);
  ctx.fill();

  // Portal interior.
  const portal = ctx.createRadialGradient(cx, baseY - 16, 2, cx, baseY - 16, 30);
  if (open) {
    portal.addColorStop(0, '#d8fff4');
    portal.addColorStop(0.35, rgba(TEAL, 0.95));
    portal.addColorStop(0.75, rgba(TEAL_DEEP, 0.95));
    portal.addColorStop(1, '#06332e');
  } else {
    portal.addColorStop(0, '#1d2a44');
    portal.addColorStop(0.7, '#101830');
    portal.addColorStop(1, '#070b18');
  }
  ctx.fillStyle = portal;
  archPath(4);
  ctx.fill();

  // Portal shimmer: slow vertical ribbons of light.
  ctx.save();
  archPath(4);
  ctx.clip();
  for (let i = 0; i < 4; i++) {
    const phase = time / 900 + i * 1.7;
    const rx = cx - 11 + i * 7 + Math.sin(phase) * 2.4;
    ctx.strokeStyle = rgba(open ? [255, 255, 255] : TEAL, open ? 0.30 : 0.10);
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let yy = 0; yy <= gateH; yy += 5) {
      const xx = rx + Math.sin(yy / 9 + phase * 2) * 2.2;
      if (yy === 0) ctx.moveTo(xx, baseY - yy);
      else ctx.lineTo(xx, baseY - yy);
    }
    ctx.stroke();
  }
  ctx.restore();

  // Pillars + keystone.
  ctx.fillStyle = rgb(mix(STONE, open ? TEAL : AMBER, 0.12));
  ctx.fillRect(cx - gateW / 2 - 4, baseY - 20, 6, 20);
  ctx.fillRect(cx + gateW / 2 - 2, baseY - 20, 6, 20);
  ctx.fillStyle = rgb(mix(STONE_HI, GOLD, 0.35));
  ctx.beginPath();
  ctx.moveTo(cx - 4, baseY - gateH - 4);
  ctx.lineTo(cx + 4, baseY - gateH - 4);
  ctx.lineTo(cx + 2.6, baseY - gateH + 5);
  ctx.lineTo(cx - 2.6, baseY - gateH + 5);
  ctx.closePath();
  ctx.fill();

  // Runes around the arch.
  for (let i = 0; i < 7; i++) {
    const a = Math.PI + (i / 6) * Math.PI;
    const rx = cx + Math.cos(a) * (gateW / 2 + 1);
    const ry = (baseY - gateH + gateW / 2) + Math.sin(a) * (gateW / 2 + 1);
    const pulse = 0.55 + 0.45 * Math.sin(time / 500 + i * 0.9);
    ctx.fillStyle = rgba(open ? TEAL : AMBER, pulse * (open ? 0.95 : 0.6));
    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillRect(-0.8, -2.6, 1.6, 5.2);
    ctx.fillRect(-0.8, -2.6, 3, 1.4);
    ctx.restore();
  }

  if (!open) {
    // Amber seal ring + crossed chains.
    const sealY = baseY - 17;
    ctx.strokeStyle = rgba(AMBER, 0.9);
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(cx, sealY, 9.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = rgba(AMBER_DEEP, 0.55);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, sealY, 12.5, time / 2400, time / 2400 + Math.PI * 1.5);
    ctx.stroke();
    ctx.fillStyle = rgba(AMBER, 0.95);
    ctx.beginPath();
    ctx.arc(cx, sealY, 2.6, 0, Math.PI * 2);
    ctx.fill();
    drawChain(ctx, cx - 15, baseY - 30, cx + 15, baseY - 4);
    drawChain(ctx, cx + 15, baseY - 30, cx - 15, baseY - 4);

    // Shard pips: how many embers the seal still wants.
    if (needed > 0) {
      const pipGap = 11;
      const startX = cx - ((needed - 1) * pipGap) / 2;
      for (let i = 0; i < needed; i++) {
        const px = startX + i * pipGap;
        const py = baseY + 8;
        if (i < collected) {
          ctx.fillStyle = rgb(EMBER);
          ctx.beginPath();
          ctx.moveTo(px, py - 4); ctx.lineTo(px + 3, py); ctx.lineTo(px, py + 4);
          ctx.lineTo(px - 3, py); ctx.closePath();
          ctx.fill();
        } else {
          ctx.strokeStyle = rgba(AMBER, 0.65);
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(px, py - 4); ctx.lineTo(px + 3, py); ctx.lineTo(px, py + 4);
          ctx.lineTo(px - 3, py); ctx.closePath();
          ctx.stroke();
        }
      }
    }
  } else {
    // Embers drifting out of the open gate.
    for (let i = 0; i < 7; i++) {
      const cycle = ((time / 1800) + hash2(i, 3, 81)) % 1;
      const px = cx + (hash2(i, 4, 82) - 0.5) * 26;
      const py = baseY - cycle * 44;
      ctx.fillStyle = rgba(TEAL, (1 - cycle) * 0.75);
      ctx.beginPath();
      ctx.arc(px, py, 1.5 - cycle * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawChain(ctx, x1, y1, x2, y2) {
  const links = 7;
  ctx.strokeStyle = 'rgba(60,44,20,0.9)';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  for (let i = 0; i <= links; i++) {
    const t = i / links;
    const px = lerp(x1, x2, t);
    const py = lerp(y1, y2, t) + Math.sin(t * Math.PI) * 2;
    ctx.strokeStyle = rgba(mix(GOLD, AMBER_DEEP, 0.4), 0.95);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(px, py, 2.6, 1.7, Math.atan2(y2 - y1, x2 - x1) + (i % 2 ? 0.7 : -0.7), 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawPlayer(state, ctx, cx, cy, time, flicker) {
  const player = state.player || {};
  const moving = Math.hypot((player.fx ?? player.x) - player.x,
    (player.fy ?? player.y) - player.y) > 0.02;
  const bob = moving ? Math.abs(Math.sin(time / 95)) * -2.2 : Math.sin(time / 720) * 0.8;
  const face = facingVector(player);
  const side = face.x !== 0 ? Math.sign(face.x) : 1; // lantern hand side
  const lanternX = cx + side * 15 + face.x * 3;
  const lanternY = cy + 6 + bob + Math.sin(time / 260) * 1.1;

  // Soft contact shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + 17, 14, 4.6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = rgba(AMBER_DEEP, 0.10);
  ctx.beginPath();
  ctx.ellipse(cx, cy + 17, 19, 6.4, 0, 0, Math.PI * 2);
  ctx.fill();

  const topY = cy - 15 + bob;

  // Cloak: a bell shape, deep indigo-teal, warm rim on the lantern side.
  const cloakGrad = ctx.createLinearGradient(cx - 13, topY, cx + 13, cy + 16);
  cloakGrad.addColorStop(0, '#2c4a5e');
  cloakGrad.addColorStop(0.55, '#1e3348');
  cloakGrad.addColorStop(1, '#12202f');
  ctx.fillStyle = cloakGrad;
  ctx.beginPath();
  ctx.moveTo(cx, topY);
  ctx.bezierCurveTo(cx - 11, topY + 3, cx - 13.5, cy + 2, cx - 12, cy + 15);
  ctx.quadraticCurveTo(cx - 6, cy + 17.5, cx, cy + 16);
  ctx.quadraticCurveTo(cx + 6, cy + 17.5, cx + 12, cy + 15);
  ctx.bezierCurveTo(cx + 13.5, cy + 2, cx + 11, topY + 3, cx, topY);
  ctx.fill();
  // Cloak fold lines.
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1.2;
  for (const off of [-6, 0, 6]) {
    ctx.beginPath();
    ctx.moveTo(cx + off * 0.5, topY + 12);
    ctx.quadraticCurveTo(cx + off, cy + 6, cx + off * 1.25, cy + 15);
    ctx.stroke();
  }
  // Warm rim light down the lantern side of the cloak.
  ctx.strokeStyle = rgba(AMBER, 0.55 * flicker);
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(cx + side * 4, topY + 2);
  ctx.bezierCurveTo(cx + side * 12, topY + 6, cx + side * 13.5, cy + 4, cx + side * 12, cy + 15);
  ctx.stroke();

  // Boots peeking under the hem, alternating while walking.
  const stepPhase = moving ? Math.sin(time / 95) * 3 : 0;
  ctx.fillStyle = '#0d141f';
  ctx.beginPath();
  ctx.ellipse(cx - 5, cy + 16.5 + Math.max(0, stepPhase) * 0.4, 3.6, 2, 0, 0, Math.PI * 2);
  ctx.ellipse(cx + 5, cy + 16.5 + Math.max(0, -stepPhase) * 0.4, 3.6, 2, 0, 0, Math.PI * 2);
  ctx.fill();

  // Hood + shadowed face.
  const hoodX = cx + face.x * 2;
  const hoodY = topY + 6;
  const hoodGrad = ctx.createRadialGradient(hoodX - 3, hoodY - 4, 2, hoodX, hoodY, 12);
  hoodGrad.addColorStop(0, '#3a6076');
  hoodGrad.addColorStop(1, '#1a2c3e');
  ctx.fillStyle = hoodGrad;
  ctx.beginPath();
  ctx.arc(hoodX, hoodY, 10.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0a0f18';
  ctx.beginPath();
  ctx.ellipse(hoodX + face.x * 2.4, hoodY + 1.6 + face.y * 1.2, 6.4, 7, 0, 0, Math.PI * 2);
  ctx.fill();
  // Eyes: two ember dots, hidden when walking away (facing up).
  if (face.y > -0.5) {
    const eyeY = hoodY + 0.6 + face.y * 1.4;
    const eyeSpread = 2.7 * (1 - Math.abs(face.x) * 0.45);
    ctx.fillStyle = rgba(AMBER, 0.95);
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(hoodX + face.x * 3 + s * eyeSpread, eyeY, 1.25, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Hood rim light.
  ctx.strokeStyle = rgba(AMBER, 0.5 * flicker);
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(hoodX, hoodY, 10.5, side > 0 ? -1.15 : Math.PI - 0.55, side > 0 ? 0.55 : Math.PI + 1.15);
  ctx.stroke();

  // Amber scarf knot.
  ctx.fillStyle = '#c96a2c';
  ctx.beginPath();
  ctx.ellipse(cx + face.x * 1.5, topY + 15.5, 5.2, 2.8, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#a8541f';
  ctx.beginPath();
  ctx.moveTo(cx + 3, topY + 16);
  ctx.lineTo(cx + 6.5, topY + 23 + Math.sin(time / 300) * 1.2);
  ctx.lineTo(cx + 1.5, topY + 22);
  ctx.closePath();
  ctx.fill();

  // Arm reaching to the lantern.
  ctx.strokeStyle = '#1e3348';
  ctx.lineWidth = 4.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx + side * 7, cy - 1 + bob);
  ctx.quadraticCurveTo(cx + side * 13, cy + 1 + bob, lanternX, lanternY - 7);
  ctx.stroke();
  ctx.lineCap = 'butt';

  drawLantern(ctx, lanternX, lanternY, time, flicker);
}

function drawLantern(ctx, x, y, time, flicker) {
  // Halo first (additive feel without changing composite for the cage).
  const haloR = 34 * flicker;
  const halo = ctx.createRadialGradient(x, y, 0, x, y, haloR);
  halo.addColorStop(0, rgba(AMBER, 0.75));
  halo.addColorStop(0.35, rgba(AMBER_DEEP, 0.30));
  halo.addColorStop(1, rgba(AMBER_DEEP, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(x - haloR, y - haloR, haloR * 2, haloR * 2);

  // Handle.
  ctx.strokeStyle = '#3a2c18';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(x, y - 7.5, 3.6, Math.PI, 0);
  ctx.stroke();
  // Cap and base.
  ctx.fillStyle = '#4a3820';
  ctx.beginPath();
  ctx.moveTo(x - 5.4, y - 5.5);
  ctx.lineTo(x + 5.4, y - 5.5);
  ctx.lineTo(x + 3.8, y - 8.6);
  ctx.lineTo(x - 3.8, y - 8.6);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(x - 5.4, y + 6, 10.8, 2.6);
  // Glass.
  const glass = ctx.createRadialGradient(x, y + 0.5, 0.5, x, y + 0.5, 7);
  glass.addColorStop(0, '#fff6dc');
  glass.addColorStop(0.45, '#ffcf7d');
  glass.addColorStop(1, '#f07f24');
  ctx.fillStyle = glass;
  roundRectPath(ctx, x - 4.6, y - 5.5, 9.2, 11.5, 2);
  ctx.fill();
  // Flame, leaning with its own little dance.
  const lean = Math.sin(time / 140) * 0.9;
  ctx.fillStyle = 'rgba(255,252,240,0.98)';
  ctx.beginPath();
  ctx.moveTo(x + lean, y - 3.6);
  ctx.quadraticCurveTo(x + 2.2, y + 1, x, y + 3.4);
  ctx.quadraticCurveTo(x - 2.2, y + 1, x + lean, y - 3.6);
  ctx.fill();
  // Cage bars.
  ctx.strokeStyle = 'rgba(58,44,24,0.9)';
  ctx.lineWidth = 1.3;
  for (const off of [-4.6, 0, 4.6]) {
    ctx.beginPath();
    ctx.moveTo(x + off, y - 5.5);
    ctx.lineTo(x + off, y + 6);
    ctx.stroke();
  }
}

function drawDustMotes(ctx, playerSX, playerSY, time) {
  // Slow motes drifting through the lantern light. Positions are hash-fixed
  // in a disc around the player and only brighten inside the light pool.
  for (let i = 0; i < 70; i++) {
    const ang = hash2(i, 5, 91) * Math.PI * 2;
    const rad = 26 + hash2(i, 6, 92) * 235;
    const drift = time / (2600 + hash2(i, 7, 93) * 2400);
    const px = playerSX + Math.cos(ang + drift) * rad
      + Math.sin(time / 900 + i * 1.7) * 5;
    const py = playerSY + Math.sin(ang + drift) * rad * 0.82
      + Math.cos(time / 1100 + i * 2.3) * 4;
    if (px < 0 || px > VIEW_W || py < 0 || py > VIEW_H) continue;
    const glow = clamp(1 - rad / 270, 0, 1);
    const twinkle = 0.55 + 0.45 * Math.sin(time / 620 + i * 2.9);
    ctx.fillStyle = rgba(mix(PAPER, AMBER, 0.6), 0.34 * glow * twinkle);
    ctx.beginPath();
    ctx.arc(px, py, 0.8 + hash2(i, 8, 94) * 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
}

// A tasteful smudge of teal light at the viewport edge, in the direction of
// the gate, whenever the gate itself is out of sight. No arrow, no UI chrome.
function drawExitBeacon(state, ctx, playerSX, playerSY, t, time) {
  if (!state.exit || state.phase !== 'playing') return;
  if (isVisible(state, state.exit.x, state.exit.y)) return;
  const exitSX = (state.exit.x + 0.5) * cellPx - t.camX;
  const exitSY = (state.exit.y + 0.5) * cellPx - t.camY;
  const dx = exitSX - playerSX;
  const dy = exitSY - playerSY;
  const dist = Math.hypot(dx, dy);
  if (dist < cellPx * 1.5) return;
  const ux = dx / dist;
  const uy = dy / dist;
  // Walk the ray to the viewport edge (inset so the smudge sits inside).
  const inset = 26;
  let s = Infinity;
  if (ux > 0.001) s = Math.min(s, (VIEW_W - inset - playerSX) / ux);
  if (ux < -0.001) s = Math.min(s, (inset - playerSX) / ux);
  if (uy > 0.001) s = Math.min(s, (VIEW_H - inset - playerSY) / uy);
  if (uy < -0.001) s = Math.min(s, (inset - playerSY) / uy);
  if (!Number.isFinite(s) || s < 0) return;
  const bx = playerSX + ux * s;
  const by = playerSY + uy * s;
  const pulse = 0.75 + 0.25 * Math.sin(time / 700);
  const open = !!state.exitOpen;
  const r = (open ? 74 : 56) * pulse;
  const grad = ctx.createRadialGradient(bx, by, 0, bx, by, r);
  grad.addColorStop(0, rgba(TEAL, (open ? 0.30 : 0.17) * pulse));
  grad.addColorStop(0.55, rgba(TEAL_DEEP, 0.10 * pulse));
  grad.addColorStop(1, rgba(TEAL, 0));
  ctx.fillStyle = grad;
  ctx.fillRect(bx - r, by - r, r * 2, r * 2);
  // A few drifting sparks inside the smudge sell it as distant light.
  for (let i = 0; i < 4; i++) {
    const a = hash2(i, 9, 95) * Math.PI * 2 + time / 1600;
    const rr = 8 + hash2(i, 10, 96) * 22;
    ctx.fillStyle = rgba(TEAL, 0.35 * pulse);
    ctx.beginPath();
    ctx.arc(bx + Math.cos(a) * rr, by + Math.sin(a) * rr * 0.7, 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ================================================================ sidebar
function drawSidebar(state, ctx, time, view) {
  const x = SIDEBAR_X;
  const pad = 28;
  const cx0 = x + pad;
  const cw = SIDEBAR_W - pad * 2; // 304

  const panel = ctx.createLinearGradient(x, 0, LOGICAL_W, 0);
  panel.addColorStop(0, '#111830');
  panel.addColorStop(0.12, '#131b36');
  panel.addColorStop(1, '#0c1122');
  ctx.fillStyle = panel;
  ctx.fillRect(x, 0, SIDEBAR_W, LOGICAL_H);

  // Faint carved arch watermark behind the panel content.
  ctx.strokeStyle = rgba(GOLD, 0.05);
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.arc(x + SIDEBAR_W / 2, 300, 150, Math.PI, 0);
  ctx.stroke();

  let y = 52;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  setTracking(ctx, 5);
  ctx.font = `700 30px ${SERIF}`;
  const titleGrad = ctx.createLinearGradient(cx0, y - 28, cx0, y + 4);
  titleGrad.addColorStop(0, '#f7e3b0');
  titleGrad.addColorStop(0.6, '#e3b96a');
  titleGrad.addColorStop(1, '#b9833c');
  ctx.fillStyle = titleGrad;
  ctx.fillText('EMBERDEEP', cx0, y);
  setTracking(ctx, 0);
  y += 22;
  setTracking(ctx, 2.6);
  ctx.font = `600 10.5px ${SANS}`;
  ctx.fillStyle = rgba(MUTED, 0.95);
  ctx.fillText('A LANTERN IN THE LABYRINTH', cx0 + 1, y);
  setTracking(ctx, 0);
  y += 16;
  goldRule(ctx, cx0, y, cw);
  y += 34;

  // Level heading + progress pips.
  const level = state.level || LEVELS[state.levelIndex] || {};
  const levelName = level.name || `Depth ${state.levelIndex + 1}`;
  ctx.font = `italic 600 23px ${SERIF}`;
  ctx.fillStyle = rgb(PAPER);
  ctx.fillText(levelName, cx0, y);
  y += 20;
  ctx.font = `600 11px ${SANS}`;
  setTracking(ctx, 1.8);
  ctx.fillStyle = rgba(MUTED, 0.95);
  ctx.fillText(`LEVEL ${state.levelIndex + 1} OF ${LEVELS.length}`, cx0 + 1, y);
  setTracking(ctx, 0);
  // Progress diamonds, right-aligned on the same line.
  for (let i = 0; i < LEVELS.length; i++) {
    const px = cx0 + cw - (LEVELS.length - i) * 17 + 6;
    const done = i < state.levelIndex || state.phase === 'campaignComplete';
    const current = i === state.levelIndex && state.phase !== 'campaignComplete';
    ctx.save();
    ctx.translate(px, y - 4);
    ctx.rotate(Math.PI / 4);
    if (done) { ctx.fillStyle = rgb(TEAL); ctx.fillRect(-4, -4, 8, 8); }
    else if (current) {
      ctx.fillStyle = rgb(AMBER);
      const s = 4.6 + Math.sin(time / 420) * 0.7;
      ctx.fillRect(-s / 1.4, -s / 1.4, s * 1.42, s * 1.42);
    } else {
      ctx.strokeStyle = rgba(MUTED, 0.55);
      ctx.lineWidth = 1.2;
      ctx.strokeRect(-3.6, -3.6, 7.2, 7.2);
    }
    ctx.restore();
  }
  y += 18;

  // Stat boxes: time / moves, embers / score.
  const needed = state.shardsNeeded ?? (state.shards ? state.shards.length : 0);
  const collected = state.shardsCollected ??
    (state.shards ? state.shards.filter((s) => s.taken).length : 0);
  const boxW = (cw - 10) / 2;
  const boxH = 58;
  statBox(ctx, cx0, y, boxW, boxH, 'TIME', formatTime(state.elapsedMs), PAPER);
  statBox(ctx, cx0 + boxW + 10, y, boxW, boxH, 'MOVES', String(state.moves ?? 0), PAPER);
  y += boxH + 10;
  statBox(ctx, cx0, y, boxW, boxH, 'EMBERS', `${collected} / ${needed}`,
    needed > 0 && collected >= needed ? TEAL : AMBER);
  // Pips sit right-aligned on the value line, clear of the numerals.
  drawEmberPips(ctx, cx0 + boxW - 16 - Math.max(0, needed - 1) * 13, y + 40,
    needed, collected);
  statBox(ctx, cx0 + boxW + 10, y, boxW, boxH, 'SCORE',
    String(Math.round(state.score ?? 0)), PAPER);
  y += boxH + 22;

  const parSeconds = state.par?.seconds ?? level.parSeconds;
  const parMoves = state.par?.moves ?? level.parMoves;
  ctx.font = `500 12.5px ${SANS}`;
  ctx.fillStyle = rgba(MUTED, 0.95);
  ctx.fillText(`Par  ${formatParTime(parSeconds)}   ·   ${parMoves ?? '—'} moves`, cx0 + 1, y);
  if (state.exitOpen) {
    ctx.textAlign = 'right';
    ctx.font = `700 12.5px ${SANS}`;
    ctx.fillStyle = rgb(TEAL);
    ctx.fillText('GATE OPEN', cx0 + cw, y);
    ctx.textAlign = 'left';
  }
  y += 14;
  goldRule(ctx, cx0, y, cw);
  y += 26;

  // Minimap.
  setTracking(ctx, 2.4);
  ctx.font = `700 11px ${SANS}`;
  ctx.fillStyle = rgba(GOLD, 0.95);
  ctx.fillText('THE DEEP SO FAR', cx0 + 1, y);
  setTracking(ctx, 0);
  const exploredPct = exploredPercent(state);
  ctx.textAlign = 'right';
  ctx.font = `600 11px ${SANS}`;
  ctx.fillStyle = rgba(MUTED, 0.95);
  ctx.fillText(`${exploredPct}% charted`, cx0 + cw, y);
  ctx.textAlign = 'left';
  y += 10;
  const mapH = 188;
  drawMinimap(state, ctx, cx0, y, cw, mapH, time);
  y += mapH + 20;

  // Message / hint line.
  const message = state.message || defaultHint(state, needed, collected);
  ctx.font = `italic 500 14.5px ${SERIF}`;
  ctx.fillStyle = rgba(mix(PAPER, AMBER, 0.35), 0.96);
  const lines = wrapLines(ctx, message, cw, 2);
  for (const line of lines) {
    ctx.fillText(line, cx0 + 1, y);
    y += 19;
  }
  y += 8;
  goldRule(ctx, cx0, y, cw);
  y += 24;

  // Controls.
  const controls = [
    ['Arrows / WASD', 'move'],
    ['Click a cell', 'walk there'],
    ['P / Esc', 'pause'],
    ['R', 'restart level'],
    ['M', view.muted ? 'sound off' : 'sound on'],
  ];
  ctx.font = `500 12px ${SANS}`;
  for (const [key, action] of controls) {
    ctx.fillStyle = rgba(PAPER, 0.88);
    ctx.fillText(key, cx0 + 1, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = rgba(MUTED, 0.9);
    ctx.fillText(action, cx0 + cw, y);
    ctx.textAlign = 'left';
    y += 18;
  }

  // Seed, pinned to the foot of the panel.
  ctx.font = `500 11px ${SANS}`;
  ctx.fillStyle = rgba(MUTED, 0.62);
  ctx.fillText(`Seed ${state.seed ?? '—'}`, cx0 + 1, LOGICAL_H - 22);
  ctx.textAlign = 'right';
  ctx.fillText('?seed= to replay a maze', cx0 + cw, LOGICAL_H - 22);
  ctx.textAlign = 'left';
}

function goldRule(ctx, x, y, w) {
  const grad = ctx.createLinearGradient(x, y, x + w, y);
  grad.addColorStop(0, rgba(GOLD, 0));
  grad.addColorStop(0.18, rgba(GOLD, 0.55));
  grad.addColorStop(0.82, rgba(GOLD, 0.55));
  grad.addColorStop(1, rgba(GOLD, 0));
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, 1);
  // Centre diamond ornament.
  ctx.save();
  ctx.translate(x + w / 2, y + 0.5);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = rgba(GOLD, 0.85);
  ctx.fillRect(-2.6, -2.6, 5.2, 5.2);
  ctx.restore();
}

function statBox(ctx, x, y, w, h, label, value, valueColor) {
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  roundRectPath(ctx, x, y, w, h, 7);
  ctx.fill();
  ctx.strokeStyle = 'rgba(139,147,184,0.28)';
  ctx.lineWidth = 1;
  roundRectPath(ctx, x, y, w, h, 7);
  ctx.stroke();
  setTracking(ctx, 2);
  ctx.font = `700 10px ${SANS}`;
  ctx.fillStyle = rgba(MUTED, 0.95);
  ctx.fillText(label, x + 12, y + 19);
  setTracking(ctx, 0);
  ctx.font = `700 23px ${SANS}`;
  ctx.fillStyle = rgb(valueColor);
  ctx.fillText(value, x + 12, y + 47);
}

function drawEmberPips(ctx, x, y, needed, collected) {
  if (!needed) return;
  for (let i = 0; i < needed; i++) {
    const px = x + i * 13;
    ctx.save();
    ctx.translate(px, y);
    if (i < collected) {
      const g = ctx.createLinearGradient(0, -4.5, 0, 4.5);
      g.addColorStop(0, '#ffd98a');
      g.addColorStop(1, '#e85d1a');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, -4.5); ctx.lineTo(2.8, 0); ctx.lineTo(0, 4.5); ctx.lineTo(-2.8, 0);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.strokeStyle = rgba(AMBER, 0.55);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(0, -4.5); ctx.lineTo(2.8, 0); ctx.lineTo(0, 4.5); ctx.lineTo(-2.8, 0);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }
}

function exploredPercent(state) {
  if (!state.explored || !state.maze) return 0;
  let seen = 0;
  for (let i = 0; i < state.explored.length; i++) if (state.explored[i]) seen++;
  return Math.round((seen / state.explored.length) * 100);
}

function defaultHint(state, needed, collected) {
  if (state.phase === 'title') return 'The gate remembers every ember.';
  if (state.exitOpen) return 'The gate stands open — follow the teal light.';
  if (needed > 0 && collected < needed) {
    const left = needed - collected;
    return `Gather ${left} more ember${left === 1 ? '' : 's'} to unseal the gate.`;
  }
  return 'Find the teal gate and step through.';
}

function drawMinimap(state, ctx, x, y, w, h, time) {
  ctx.fillStyle = '#070a14';
  roundRectPath(ctx, x, y, w, h, 8);
  ctx.fill();
  ctx.strokeStyle = rgba(GOLD, 0.32);
  ctx.lineWidth = 1;
  roundRectPath(ctx, x, y, w, h, 8);
  ctx.stroke();

  const maze = state.maze;
  if (!maze) return;
  const pad = 10;
  const cell = Math.min((w - pad * 2) / maze.cols, (h - pad * 2) / maze.rows);
  const mapW = cell * maze.cols;
  const mapH = cell * maze.rows;
  const ox = x + (w - mapW) / 2;
  const oy = y + (h - mapH) / 2;

  ctx.save();
  roundRectPath(ctx, x + 1, y + 1, w - 2, h - 2, 7);
  ctx.clip();

  // Explored floor: cold slate memory, warm where the lantern is now.
  for (let cy = 0; cy < maze.rows; cy++) {
    for (let cx = 0; cx < maze.cols; cx++) {
      if (!isExplored(state, cx, cy)) continue;
      const vis = isVisible(state, cx, cy);
      const tint = 0.92 + hash2(cx, cy, 3) * 0.16;
      const base = vis ? mix([150, 108, 58], AMBER, 0.25) : [53, 64, 107];
      ctx.fillStyle = rgb(base.map((v) => Math.round(v * tint)));
      ctx.fillRect(ox + cx * cell, oy + cy * cell, cell + 0.6, cell + 0.6);
    }
  }
  // Wall hints on charted cells.
  ctx.strokeStyle = 'rgba(5,7,15,0.85)';
  ctx.lineWidth = Math.max(1, cell * 0.16);
  ctx.beginPath();
  for (let cy = 0; cy < maze.rows; cy++) {
    for (let cx = 0; cx < maze.cols; cx++) {
      if (!isExplored(state, cx, cy)) continue;
      const walls = maze.walls[cy * maze.cols + cx];
      const px = ox + cx * cell;
      const py = oy + cy * cell;
      if (walls & WALL.N) { ctx.moveTo(px, py); ctx.lineTo(px + cell, py); }
      if (walls & WALL.W) { ctx.moveTo(px, py); ctx.lineTo(px, py + cell); }
      if (cy === maze.rows - 1 && (walls & WALL.S)) {
        ctx.moveTo(px, py + cell); ctx.lineTo(px + cell, py + cell);
      }
      if (cx === maze.cols - 1 && (walls & WALL.E)) {
        ctx.moveTo(px + cell, py); ctx.lineTo(px + cell, py + cell);
      }
    }
  }
  ctx.stroke();

  const centre = (cx, cy) => [ox + (cx + 0.5) * cell, oy + (cy + 0.5) * cell];

  // Start marker.
  if (state.start && isExplored(state, state.start.x, state.start.y)) {
    const [px, py] = centre(state.start.x, state.start.y);
    ctx.strokeStyle = rgba(PAPER, 0.65);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(px, py, Math.max(2.4, cell * 0.22), 0, Math.PI * 2);
    ctx.stroke();
  }
  // Shards once their cell is charted.
  for (const shard of state.shards || []) {
    if (shard.taken || !isExplored(state, shard.x, shard.y)) continue;
    const [px, py] = centre(shard.x, shard.y);
    const r = Math.max(2.6, cell * 0.26);
    ctx.fillStyle = rgba(EMBER, 0.35);
    ctx.beginPath();
    ctx.arc(px, py, r * 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = rgb(AMBER);
    ctx.beginPath();
    ctx.moveTo(px, py - r); ctx.lineTo(px + r * 0.7, py);
    ctx.lineTo(px, py + r); ctx.lineTo(px - r * 0.7, py);
    ctx.closePath();
    ctx.fill();
  }
  // Exit once seen: teal diamond with a breathing ring.
  if (state.exit && state.exitSeen) {
    const [px, py] = centre(state.exit.x, state.exit.y);
    const r = Math.max(3.4, cell * 0.34);
    const pulse = 0.5 + 0.5 * Math.sin(time / 460);
    ctx.strokeStyle = rgba(TEAL, 0.35 + pulse * 0.4);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(px, py, r + 2.5 + pulse * 2.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = rgb(TEAL);
    ctx.beginPath();
    ctx.moveTo(px, py - r); ctx.lineTo(px + r * 0.75, py);
    ctx.lineTo(px, py + r); ctx.lineTo(px - r * 0.75, py);
    ctx.closePath();
    ctx.fill();
  }
  // Player: bright core, pulsing halo.
  if (state.player) {
    const [px, py] = centre(
      state.player.fx ?? state.player.x, state.player.fy ?? state.player.y,
    );
    const pulse = 0.5 + 0.5 * Math.sin(time / 380);
    ctx.fillStyle = rgba(AMBER, 0.22 + pulse * 0.16);
    ctx.beginPath();
    ctx.arc(px, py, Math.max(5, cell * 0.55) + pulse * 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff6dc';
    ctx.beginPath();
    ctx.arc(px, py, Math.max(2.6, cell * 0.24), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = rgba(AMBER_DEEP, 0.9);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(px, py, Math.max(2.6, cell * 0.24), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

// ================================================================ overlays
function dimStage(ctx, alpha = 0.62) {
  const grad = ctx.createRadialGradient(
    LOGICAL_W / 2, LOGICAL_H / 2 - 40, 120,
    LOGICAL_W / 2, LOGICAL_H / 2, 780,
  );
  grad.addColorStop(0, `rgba(5,7,15,${alpha * 0.72})`);
  grad.addColorStop(1, `rgba(3,4,10,${alpha})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
}

function overlayPanel(ctx, x, y, w, h) {
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  roundRectPath(ctx, x + 3, y + 8, w, h, 14);
  ctx.fill();
  const grad = ctx.createLinearGradient(x, y, x, y + h);
  grad.addColorStop(0, 'rgba(24,32,58,0.97)');
  grad.addColorStop(1, 'rgba(12,16,32,0.97)');
  ctx.fillStyle = grad;
  roundRectPath(ctx, x, y, w, h, 14);
  ctx.fill();
  ctx.strokeStyle = rgba(GOLD, 0.5);
  ctx.lineWidth = 1.2;
  roundRectPath(ctx, x, y, w, h, 14);
  ctx.stroke();
  ctx.strokeStyle = rgba(GOLD, 0.16);
  roundRectPath(ctx, x + 6, y + 6, w - 12, h - 12, 10);
  ctx.stroke();
}

function centredText(ctx, text, cx, y, font, color, tracking = 0) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  if (tracking) setTracking(ctx, tracking);
  ctx.fillText(text, cx, y);
  if (tracking) setTracking(ctx, 0);
  ctx.textAlign = 'left';
}

function promptPill(ctx, cx, y, text, time) {
  ctx.font = `600 16px ${SANS}`;
  const w = ctx.measureText(text).width + 52;
  const pulse = 0.72 + 0.28 * Math.sin(time / 520);
  ctx.fillStyle = rgba(AMBER, 0.10 + pulse * 0.07);
  roundRectPath(ctx, cx - w / 2, y - 24, w, 38, 19);
  ctx.fill();
  ctx.strokeStyle = rgba(AMBER, 0.45 + pulse * 0.35);
  ctx.lineWidth = 1.2;
  roundRectPath(ctx, cx - w / 2, y - 24, w, 38, 19);
  ctx.stroke();
  centredText(ctx, text, cx, y + 1, `600 16px ${SANS}`, rgba(PAPER, 0.65 + pulse * 0.35));
}

function drawTitleOverlay(state, ctx, time) {
  // The title lives entirely in the maze viewport; the sidebar HUD stays
  // undimmed beside it. The dim is light enough that the maze behind the
  // title still reads as a place, not a black void.
  const cx = VIEW_W / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, VIEW_W, VIEW_H);
  ctx.clip();
  const dim = ctx.createRadialGradient(cx, VIEW_H / 2 - 60, 140, cx, VIEW_H / 2, 700);
  dim.addColorStop(0, 'rgba(5,7,15,0.34)');
  dim.addColorStop(1, 'rgba(3,4,10,0.52)');
  ctx.fillStyle = dim;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);

  // Soft lantern glow pool breathing behind the title text.
  const glow = ctx.createRadialGradient(cx, 205, 0, cx, 205, 380);
  glow.addColorStop(0, rgba(AMBER, 0.30 + 0.05 * Math.sin(time / 600)));
  glow.addColorStop(0.45, rgba(AMBER_DEEP, 0.16));
  glow.addColorStop(1, rgba(AMBER_DEEP, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(cx - 380, -80, 760, 570);

  // Rising embers across the title screen (viewport only).
  for (let i = 0; i < 42; i++) {
    const cycle = ((time / (5200 + hash2(i, 2, 101) * 4200)) + hash2(i, 3, 102)) % 1;
    const px = hash2(i, 4, 103) * VIEW_W + Math.sin(time / 900 + i * 2.4) * 14;
    const py = LOGICAL_H + 10 - cycle * (LOGICAL_H + 40);
    ctx.fillStyle = rgba(i % 5 === 0 ? TEAL : AMBER, (1 - cycle) * 0.5);
    ctx.beginPath();
    ctx.arc(px, py, 0.9 + hash2(i, 5, 104) * 1.7, 0, Math.PI * 2);
    ctx.fill();
  }

  centredText(ctx, 'THE  SIX  DEPTHS  AWAIT', cx, 118,
    `700 12px ${SANS}`, rgba(TEAL, 0.9), 4.5);

  // Size the title to fit the viewport with margin, whatever serif the
  // platform substitutes: shrink from 88px until it fits VIEW_W - 120.
  let titlePx = 88;
  ctx.textAlign = 'center';
  setTracking(ctx, 8);
  ctx.font = `700 ${titlePx}px ${SERIF}`;
  while (titlePx > 40 && ctx.measureText('EMBERDEEP').width > VIEW_W - 120) {
    titlePx -= 4;
    ctx.font = `700 ${titlePx}px ${SERIF}`;
  }
  const grad = ctx.createLinearGradient(0, 140, 0, 232);
  grad.addColorStop(0, '#fbeec4');
  grad.addColorStop(0.55, '#eec27a');
  grad.addColorStop(1, '#c07f33');
  ctx.shadowColor = 'rgba(255,150,60,0.45)';
  ctx.shadowBlur = 34;
  ctx.fillStyle = grad;
  ctx.fillText('EMBERDEEP', cx + 4, 226);
  ctx.shadowBlur = 0;
  setTracking(ctx, 0);
  ctx.textAlign = 'left';

  centredText(ctx, 'Carry the lantern. Gather the embers. Open the gate.',
    cx, 262, `italic 500 20px ${SERIF}`, rgba(PAPER, 0.92));

  goldRule(ctx, cx - 210, 288, 420);

  promptPill(ctx, cx, 336, 'Press Enter or click to descend', time);

  // The six depths, two columns.
  const roman = ['I', 'II', 'III', 'IV', 'V', 'VI'];
  const colW = 300;
  LEVELS.forEach((level, i) => {
    const col = i < 3 ? 0 : 1;
    const row = i % 3;
    const lx = cx - colW + col * colW + 26;
    const ly = 404 + row * 34;
    ctx.font = `700 13px ${SERIF}`;
    ctx.fillStyle = rgba(GOLD, 0.9);
    ctx.textAlign = 'right';
    ctx.fillText(roman[i] || String(i + 1), lx + 22, ly);
    ctx.textAlign = 'left';
    ctx.font = `500 16.5px ${SERIF}`;
    ctx.fillStyle = rgba(PAPER, 0.9);
    const displayName = level.name || `Depth ${i + 1}`;
    ctx.fillText(displayName, lx + 38, ly);
    if (level.shards > 0) {
      const nameW = ctx.measureText(displayName).width; // measure in name font
      ctx.font = `600 12px ${SANS}`;
      ctx.fillStyle = rgba(AMBER, 0.85);
      ctx.fillText(`◆ ${level.shards}`, lx + 38 + nameW + 12, ly);
    }
  });

  centredText(ctx,
    'Arrows / WASD move   ·   Click a cell to walk there   ·   P pause   ·   R restart   ·   M mute',
    cx, 548, `500 14.5px ${SANS}`, rgba(MUTED, 0.98));
  centredText(ctx,
    'Unexplored stone stays dark. Your map remembers where the lantern has been.',
    cx, 578, `italic 500 14.5px ${SERIF}`, rgba(MUTED, 0.85));

  // Legend: the two things worth finding in the dark, drawn as they appear.
  const legendY = 634;
  drawShard(ctx, cx - 238, legendY - 4, 1, time, 7);
  ctx.font = `500 13.5px ${SANS}`;
  ctx.fillStyle = rgba(PAPER, 0.88);
  ctx.fillText('ember shard — gather to unseal', cx - 214, legendY);
  ctx.fillStyle = rgba(TEAL, 0.95);
  ctx.beginPath();
  ctx.moveTo(cx + 128, legendY - 13);
  ctx.lineTo(cx + 136, legendY - 4);
  ctx.lineTo(cx + 128, legendY + 5);
  ctx.lineTo(cx + 120, legendY - 4);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = rgba(PAPER, 0.88);
  ctx.fillText('teal gate — step through', cx + 148, legendY);
  if (state.seed !== undefined) {
    centredText(ctx, `Seed ${state.seed}`, cx, 742,
      `500 11.5px ${SANS}`, rgba(MUTED, 0.55));
  }
  ctx.restore();
}

function drawStar(ctx, cx, cy, r, filled, glowPulse = 0) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.46;
    const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
    const px = cx + Math.cos(a) * rad;
    const py = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  if (filled) {
    if (glowPulse > 0) {
      ctx.shadowColor = 'rgba(255,190,80,0.8)';
      ctx.shadowBlur = 16 * glowPulse;
    }
    const grad = ctx.createLinearGradient(cx, cy - r, cx, cy + r);
    grad.addColorStop(0, '#ffe9a8');
    grad.addColorStop(0.6, '#f5b942');
    grad.addColorStop(1, '#d9821e');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255,240,200,0.9)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(139,147,184,0.14)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(139,147,184,0.5)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
}

function statRow(ctx, x, y, w, label, value, note, valueColor = PAPER) {
  ctx.font = `600 12px ${SANS}`;
  setTracking(ctx, 1.6);
  ctx.fillStyle = rgba(MUTED, 0.95);
  ctx.fillText(label, x, y);
  setTracking(ctx, 0);
  ctx.textAlign = 'right';
  ctx.font = `700 19px ${SANS}`;
  ctx.fillStyle = rgb(valueColor);
  ctx.fillText(value, x + w, y + 1);
  if (note) {
    const valueW = ctx.measureText(value).width;
    ctx.font = `500 12.5px ${SANS}`;
    ctx.fillStyle = rgba(MUTED, 0.9);
    ctx.fillText(note, x + w - valueW - 12, y);
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(139,147,184,0.16)';
  ctx.fillRect(x, y + 11, w, 1);
}

function drawLevelComplete(state, ctx, time) {
  dimStage(ctx, 0.58);
  const w = 580;
  const h = 500;
  const x = (VIEW_W - w) / 2;
  const y = (LOGICAL_H - h) / 2 - 8;
  const cx = VIEW_W / 2;
  overlayPanel(ctx, x, y, w, h);

  const level = state.level || LEVELS[state.levelIndex] || {};
  centredText(ctx, (level.name || '').toUpperCase(), cx, y + 52,
    `700 12px ${SANS}`, rgba(TEAL, 0.92), 3.6);
  centredText(ctx, 'Gate Reached', cx, y + 102,
    `700 46px ${SERIF}`, rgb(PAPER));

  // Stars, gently breathing so a screenshot always catches them lit.
  const stars = clamp(Math.round(state.stars ?? 0), 0, 3);
  for (let i = 0; i < 3; i++) {
    const sx = cx + (i - 1) * 76;
    const sy = y + 152 + (i === 1 ? -10 : 4);
    const r = (i === 1 ? 30 : 25) * (1 + 0.035 * Math.sin(time / 430 + i * 1.3));
    drawStar(ctx, sx, sy, r, i < stars, i < stars ? 0.7 + 0.3 * Math.sin(time / 430 + i) : 0);
  }

  const parSeconds = state.par?.seconds ?? level.parSeconds;
  const parMoves = state.par?.moves ?? level.parMoves;
  const needed = state.shardsNeeded ?? (state.shards ? state.shards.length : 0);
  const collected = state.shardsCollected ??
    (state.shards ? state.shards.filter((s) => s.taken).length : 0);
  const rx = x + 64;
  const rw = w - 128;
  let ry = y + 216;
  statRow(ctx, rx, ry, rw, 'TIME', formatTime(state.elapsedMs),
    `par ${formatParTime(parSeconds)}`,
    parSeconds && state.elapsedMs <= parSeconds * 1000 ? TEAL : PAPER);
  ry += 40;
  statRow(ctx, rx, ry, rw, 'MOVES', String(state.moves ?? 0),
    `par ${parMoves ?? '—'}`,
    parMoves && (state.moves ?? 0) <= parMoves ? TEAL : PAPER);
  ry += 40;
  statRow(ctx, rx, ry, rw, 'EMBERS', `${collected} / ${needed}`, '',
    needed === 0 || collected >= needed ? TEAL : AMBER);
  ry += 40;
  statRow(ctx, rx, ry, rw, 'LEVEL SCORE', String(Math.round(state.levelScore ?? 0)), '', AMBER);
  ry += 40;
  statRow(ctx, rx, ry, rw, 'TOTAL SCORE', String(Math.round(state.score ?? 0)), '', PAPER);

  const last = state.levelIndex >= LEVELS.length - 1;
  promptPill(ctx, cx, y + h - 44,
    last ? 'Enter — face the final dark' : 'Enter — descend deeper', time);
}

function resultField(result, keys, fallback = 0) {
  for (const key of keys) {
    if (result && Number.isFinite(result[key])) return result[key];
  }
  return fallback;
}

function drawCampaignComplete(state, ctx, time) {
  dimStage(ctx, 0.62);
  const w = 640;
  const h = 560;
  const x = (VIEW_W - w) / 2;
  const y = (LOGICAL_H - h) / 2 - 6;
  const cx = VIEW_W / 2;
  overlayPanel(ctx, x, y, w, h);

  centredText(ctx, 'ALL SIX DEPTHS CROSSED', cx, y + 54,
    `700 12px ${SANS}`, rgba(TEAL, 0.92), 3.6);
  centredText(ctx, 'The Deep Is Lit', cx, y + 108,
    `700 50px ${SERIF}`, rgb(PAPER));
  centredText(ctx, 'Every gate opened. Every ember carried home.',
    cx, y + 140, `italic 500 17px ${SERIF}`, rgba(MUTED, 0.98));

  const results = Array.isArray(state.results) ? state.results : [];
  const totalStars = results.length
    ? results.reduce((sum, r) => sum + resultField(r, ['stars']), 0)
    : clamp(Math.round(state.stars ?? 0), 0, 18);
  const totalMoves = results.reduce((sum, r) => sum + resultField(r, ['moves']), 0);
  const totalMs = results.reduce(
    (sum, r) => sum + resultField(r, ['elapsedMs', 'timeMs', 'ms'],
      resultField(r, ['seconds', 'timeSeconds']) * 1000), 0);

  // Per-depth ledger.
  const rx = x + 64;
  const rw = w - 128;
  let ry = y + 186;
  LEVELS.forEach((level, i) => {
    const r = results[i];
    ctx.font = `500 15px ${SERIF}`;
    ctx.fillStyle = rgba(PAPER, r ? 0.92 : 0.45);
    ctx.fillText(level.name || `Depth ${i + 1}`, rx, ry);
    ctx.textAlign = 'right';
    if (r) {
      const stars = clamp(Math.round(resultField(r, ['stars'])), 0, 3);
      ctx.font = `600 14px ${SANS}`;
      ctx.fillStyle = rgb(AMBER);
      ctx.fillText('★'.repeat(stars) + '☆'.repeat(3 - stars), rx + rw - 118, ry);
      ctx.fillStyle = rgba(PAPER, 0.9);
      ctx.fillText(String(Math.round(resultField(r, ['levelScore', 'score']))), rx + rw, ry);
    } else {
      ctx.font = `500 13px ${SANS}`;
      ctx.fillStyle = rgba(MUTED, 0.6);
      ctx.fillText('—', rx + rw, ry);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(139,147,184,0.14)';
    ctx.fillRect(rx, ry + 9, rw, 1);
    ry += 31;
  });

  ry += 14;
  const summary = [
    totalMs > 0 ? `Time ${formatTime(totalMs)}` : null,
    totalMoves > 0 ? `${totalMoves} moves` : null,
    `${totalStars} / ${LEVELS.length * 3} stars`,
  ].filter(Boolean).join('   ·   ');
  centredText(ctx, summary, cx, ry, `600 14.5px ${SANS}`, rgba(MUTED, 0.98));
  ry += 44;
  centredText(ctx, 'FINAL SCORE', cx, ry,
    `700 11.5px ${SANS}`, rgba(GOLD, 0.95), 3.2);
  centredText(ctx, String(Math.round(state.score ?? 0)), cx, ry + 44,
    `700 44px ${SANS}`, rgb(AMBER));

  promptPill(ctx, cx, y + h - 40, 'Enter — play again', time);
}

function drawPaused(state, ctx, time) {
  dimStage(ctx, 0.55);
  const cx = VIEW_W / 2;
  const cy = LOGICAL_H / 2;
  overlayPanel(ctx, cx - 230, cy - 118, 460, 236);
  // Two lantern-flame bars as the pause glyph.
  for (const off of [-17, 17]) {
    const grad = ctx.createLinearGradient(0, cy - 74, 0, cy - 34);
    grad.addColorStop(0, '#ffd98a');
    grad.addColorStop(1, '#e87a1e');
    ctx.fillStyle = grad;
    roundRectPath(ctx, cx + off - 6, cy - 74, 12, 42, 6);
    ctx.fill();
  }
  centredText(ctx, 'Paused', cx, cy + 14, `700 38px ${SERIF}`, rgb(PAPER));
  centredText(ctx, 'The lantern waits. P or Esc to continue.',
    cx, cy + 46, `500 14.5px ${SANS}`, rgba(MUTED, 0.98));
  centredText(ctx, 'R restarts this depth   ·   M toggles sound',
    cx, cy + 72, `500 13px ${SANS}`, rgba(MUTED, 0.8));
  void time;
  void state;
}
