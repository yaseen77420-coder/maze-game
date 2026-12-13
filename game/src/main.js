// Emberdeep — boot + main loop.
// Logical canvas is 1280x800. The canvas element is CSS-sized to fit the
// window preserving aspect, its backing store is scaled by
// devicePixelRatio (capped at 2), and the context transform maps logical
// coordinates onto it — render.js only ever thinks in logical pixels.

import { createGame, update } from './game.js';
import { render, LOGICAL_W, LOGICAL_H } from './render.js';
import { attachInput } from './input.js';
import { createAudio } from './audio.js';
import { stageShot } from './shots.js';

function parseSeed(params) {
  const raw = params.get('seed');
  if (raw !== null && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n)) return Math.floor(Math.abs(n)) >>> 0;
    // Non-numeric seeds still work: hash the string so ?seed=ember is stable.
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  // Default: derived from the clock, stable for the life of this load.
  return (Math.floor(Date.now() / 1000) % 100000000) >>> 0;
}

function fitCanvas(canvas) {
  const footerAllowance = 52; // room for the hint line under the stage
  const availW = Math.max(320, window.innerWidth - 20);
  const availH = Math.max(240, window.innerHeight - footerAllowance);
  const scale = Math.min(availW / LOGICAL_W, availH / LOGICAL_H);
  const cssW = Math.floor(LOGICAL_W * scale);
  const cssH = Math.floor(LOGICAL_H * scale);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  return canvas.width / LOGICAL_W; // backing pixels per logical pixel
}

function boot() {
  const canvas = document.getElementById('game');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const params = new URLSearchParams(window.location.search);
  const seed = parseSeed(params);
  const KNOWN_SHOTS = ['start', 'play', 'deep', 'win'];
  const rawShot = params.get('shot');
  const shot = KNOWN_SHOTS.includes(rawShot) ? rawShot : null;

  const state = createGame(seed);
  if (shot) stageShot(state, shot);
  // Handy for screenshot harnesses and debugging; not used by the game.
  window.EMBERDEEP = { state, seed, shot };

  const audio = createAudio();
  const input = attachInput(canvas, state, {
    onAnyKey: () => audio.resume(),
    onToggleMute: () => audio.toggleMute(),
  });

  let backingScale = fitCanvas(canvas);
  window.addEventListener('resize', () => {
    backingScale = fitCanvas(canvas);
  });

  canvas.focus?.();

  let lastTime = performance.now();
  function frame(now) {
    const dt = Math.min(50, Math.max(0, now - lastTime)); // clamp tab-switch jumps
    lastTime = now;

    if (!shot) {
      // In shot mode the staged state is frozen so screenshots are
      // deterministic; only time-driven animation (flicker, sparks,
      // pulses) keeps moving. Normal play updates logic every frame.
      input.pollHeld(dt);
      update(state, dt);
    }

    // Drain logic events into sound.
    if (Array.isArray(state.events) && state.events.length) {
      for (const eventName of state.events.splice(0)) {
        audio.play(eventName);
      }
    }

    ctx.setTransform(backingScale, 0, 0, backingScale, 0, 0);
    render(state, ctx, {
      width: LOGICAL_W,
      height: LOGICAL_H,
      time: now,
      muted: audio.muted,
    });

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function bootSafely() {
  try {
    boot();
  } catch (err) {
    // Never leave a silent black rectangle: say what happened on the canvas.
    try {
      const canvas = document.getElementById('game');
      const ctx = canvas?.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#0b0e1a';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#f3e9d2';
        ctx.font = '600 22px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.fillText('The lantern failed to light.', canvas.width / 2, canvas.height / 2 - 16);
        ctx.fillStyle = '#8b93b8';
        ctx.font = '14px sans-serif';
        ctx.fillText(String(err?.message || err), canvas.width / 2, canvas.height / 2 + 18);
      }
    } catch { /* nothing more we can do */ }
    console.error('Emberdeep failed to boot:', err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootSafely, { once: true });
} else {
  bootSafely();
}
