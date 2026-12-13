// rng.js — deterministic seeded randomness for Emberdeep.
//
// Everything procedural in the game (maze layout, shard placement) is
// derived from a single seed string/number, so a given seed always
// produces the same campaign. That makes runs reproducible, shareable,
// and — importantly for us — testable headlessly.
//
// The generator is mulberry32: a tiny 32-bit PRNG with good enough
// distribution for maze carving and a period of 2^32. It is not
// cryptographic and does not need to be.

/**
 * Hash an arbitrary string to a uint32 seed.
 *
 * Uses FNV-1a (32-bit) followed by a final avalanche mix so that
 * similar strings ("emberdeep-1", "emberdeep-2") land far apart in
 * seed space instead of producing near-identical mazes.
 *
 * @param {string} str
 * @returns {number} unsigned 32-bit integer
 */
export function hashSeed(str) {
  const s = String(str);
  // FNV-1a offset basis and prime. Iterate by code point (not UTF-16
  // code unit) so seeds containing emoji or other astral characters
  // hash by their real characters, and mix the length in up front so
  // strings that are prefixes of one another diverge immediately.
  let h = 0x811c9dc5 ^ s.length;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    // Feed the code point in two 16-bit halves; FNV-1a's xor-then-
    // multiply step only avalanches the low byte well per round.
    h ^= cp & 0xffff;
    h = Math.imul(h, 0x01000193);
    h ^= cp >>> 16;
    h = Math.imul(h, 0x01000193);
  }
  // Avalanche: spread low-bit entropy across all 32 bits.
  h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Create a deterministic random-number generator.
 *
 * @param {number|string} seed - numbers are used directly (coerced to
 *   uint32); strings are run through hashSeed first.
 * @returns {Function} next() -> float in [0, 1), with helper methods:
 *   next.int(n)       -> integer in 0..n-1
 *   next.range(a, b)  -> integer in a..b, inclusive both ends
 *   next.pick(arr)    -> a random element of arr (undefined if empty)
 *   next.shuffle(arr) -> arr shuffled in place (also returned)
 */
export function makeRng(seed) {
  let state = (typeof seed === 'string' ? hashSeed(seed) : seed >>> 0) >>> 0;
  // mulberry32 degenerates briefly from a zero state; nudge it away.
  if (state === 0) state = 0x9e3779b9;

  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Integer in 0..n-1. n must be a positive integer. */
  next.int = function int(n) {
    if (!Number.isInteger(n) || n <= 0) {
      throw new RangeError(`rng.int: n must be a positive integer, got ${n}`);
    }
    return Math.floor(next() * n);
  };

  /** Integer in a..b inclusive. Argument order does not matter. */
  next.range = function range(a, b) {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    return lo + next.int(hi - lo + 1);
  };

  /** A uniformly random element of arr, or undefined for an empty array. */
  next.pick = function pick(arr) {
    if (!arr || arr.length === 0) return undefined;
    return arr[next.int(arr.length)];
  };

  /**
   * Fisher–Yates shuffle, in place. Returns the same array so calls
   * can be chained: const order = rng.shuffle([...cells]).
   */
  next.shuffle = function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = next.int(i + 1);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  };

  return next;
}
