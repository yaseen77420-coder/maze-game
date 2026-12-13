// Emberdeep — input.
// Keyboard: arrows/WASD move (tap = one cell, hold = ~7 cells/sec),
// Enter/Space advance overlays, P/Esc pause, R restart, M mute.
// Pointer: click a cell in the maze viewport to pathfind-walk there;
// click on the title screen to begin.
//
// attachInput(canvas, state, hooks) -> { pollHeld(dtMs), detach() }
// hooks: { onAnyKey() } fires on every keydown and pointerdown so main.js
// can unlock WebAudio inside a user gesture. hooks.onToggleMute() is an
// optional extra main.js uses to reflect mute state in the HUD.

import {
  startRun, nextLevel, togglePause, restartLevel, tryMove, queuePath,
} from './game.js';
import { findPath } from './maze.js';
import { LOGICAL_W, LOGICAL_H, screenToCell } from './render.js';

const REPEAT_MS = 140; // ~7.1 cells/sec while a direction is held

const KEY_DIRS = {
  ArrowUp: [0, -1], KeyW: [0, -1],
  ArrowDown: [0, 1], KeyS: [0, 1],
  ArrowLeft: [-1, 0], KeyA: [-1, 0],
  ArrowRight: [1, 0], KeyD: [1, 0],
};
// Fallback for layouts/browsers where e.code is missing.
const KEY_NAME_DIRS = {
  ArrowUp: [0, -1], w: [0, -1], W: [0, -1],
  ArrowDown: [0, 1], s: [0, 1], S: [0, 1],
  ArrowLeft: [-1, 0], a: [-1, 0], A: [-1, 0],
  ArrowRight: [1, 0], d: [1, 0], D: [1, 0],
};

function dirForEvent(e) {
  return KEY_DIRS[e.code] || KEY_NAME_DIRS[e.key] || null;
}

export function attachInput(canvas, state, hooks = {}) {
  // Stack of currently held directions, most recent last, so releasing one
  // key falls back to the other instead of stopping dead.
  const held = []; // entries: { id, dx, dy }
  let repeatAccMs = 0;

  const notifyGesture = () => {
    try { hooks.onAnyKey?.(); } catch { /* audio unlock must never break input */ }
  };

  function advanceOverlay() {
    switch (state.phase) {
      case 'title': startRun(state); return true;
      case 'levelComplete': nextLevel(state); return true;
      case 'campaignComplete': startRun(state); return true;
      case 'paused': togglePause(state); return true;
      default: return false;
    }
  }

  function onKeyDown(e) {
    // Leave browser/OS shortcuts (Ctrl+R, Cmd+arrows, Alt+…) untouched.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    notifyGesture();
    const dir = dirForEvent(e);
    if (dir) {
      e.preventDefault();
      if (e.repeat) return; // pollHeld owns the repeat rate
      const id = e.code || e.key;
      if (!held.some((h) => h.id === id)) {
        held.push({ id, dx: dir[0], dy: dir[1] });
      }
      if (state.phase === 'playing') {
        tryMove(state, dir[0], dir[1]);
        repeatAccMs = 0; // first repeat comes a full interval later
      }
      return;
    }

    switch (e.code || e.key) {
      case 'Enter':
      case 'NumpadEnter':
      case 'Space':
      case ' ':
        e.preventDefault();
        if (!e.repeat) advanceOverlay();
        break;
      case 'KeyP':
      case 'p':
      case 'P':
      case 'Escape':
        if (state.phase === 'playing' || state.phase === 'paused') {
          togglePause(state);
        }
        break;
      case 'KeyR':
      case 'r':
      case 'R':
        if (state.phase === 'playing' || state.phase === 'paused'
          || state.phase === 'levelComplete') {
          restartLevel(state);
        }
        break;
      case 'KeyM':
      case 'm':
      case 'M':
        try { hooks.onToggleMute?.(); } catch { /* ignore */ }
        break;
      default:
        break;
    }
  }

  function onKeyUp(e) {
    const id = e.code || e.key;
    const i = held.findIndex((h) => h.id === id);
    if (i >= 0) held.splice(i, 1);
    if (held.length === 0) repeatAccMs = 0;
  }

  function onBlur() {
    held.length = 0;
    repeatAccMs = 0;
  }

  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return; // primary button / touch only
    notifyGesture();
    canvas.focus?.();
    if (state.phase === 'title') {
      startRun(state);
      return;
    }
    if (state.phase !== 'playing') return;

    // Client pixels -> logical 1280x800 canvas coordinates.
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const lx = ((e.clientX - rect.left) / rect.width) * LOGICAL_W;
    const ly = ((e.clientY - rect.top) / rect.height) * LOGICAL_H;
    const cell = screenToCell(state, lx, ly);
    if (!cell) return;
    if (cell.x === state.player.x && cell.y === state.player.y) return;

    // Pathfinding through unexplored cells is allowed: the maze is static,
    // and click-to-walk is a convenience, not a scouting tool — fog still
    // hides everything the lantern hasn't reached.
    const path = findPath(state.maze, { x: state.player.x, y: state.player.y }, cell);
    if (path && path.length) queuePath(state, path);
  }

  // Called once per frame from the main loop with the frame's dt.
  function pollHeld(dtMs) {
    if (state.phase !== 'playing' || held.length === 0) {
      repeatAccMs = 0;
      return;
    }
    repeatAccMs += dtMs;
    // Cap catch-up so a long frame can't teleport the player.
    let steps = 0;
    while (repeatAccMs >= REPEAT_MS && steps < 3) {
      repeatAccMs -= REPEAT_MS;
      steps++;
      const top = held[held.length - 1];
      if (!tryMove(state, top.dx, top.dy)) {
        // Blocked: don't bank up repeats against the wall.
        repeatAccMs = 0;
        break;
      }
      if (state.phase !== 'playing') break; // stepped through the gate
    }
    if (repeatAccMs > REPEAT_MS) repeatAccMs = REPEAT_MS;
  }

  function onContextMenu(e) {
    e.preventDefault(); // right-click shouldn't interrupt a run
  }

  function detach() {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('contextmenu', onContextMenu);
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('contextmenu', onContextMenu);

  return { pollHeld, detach };
}
