// Colours are accepted as CSS-style hex strings ('#rgb', '#rrggbb', '#rrggbbaa')
// or arrays [r, g, b, a?] with components in 0..1.

/** @typedef {string | number[] | Float32Array} ColorLike */

const cache = new Map();

/**
 * Parse to [r, g, b, a] floats in 0..1.
 * @param {ColorLike} c
 * @returns {number[]}
 */
export function rgba(c) {
  if (typeof c !== 'string') return [c[0], c[1], c[2], c.length > 3 ? c[3] : 1];
  let v = cache.get(c);
  if (v) return v;
  let h = c.replace('#', '');
  if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join('');
  const n = parseInt(h.padEnd(8, 'f').slice(0, 8), 16);
  v = [((n >>> 24) & 255) / 255, ((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255];
  if (h.length === 6) v[3] = 1;
  cache.set(c, v);
  return v;
}

/**
 * Pack to a u32 with bytes r,g,b,a in memory order (little-endian ABGR) for vertex buffers.
 * @param {ColorLike} c
 * @param {number} [alphaMul]
 */
export function packColor(c, alphaMul = 1) {
  const [r, g, b, a] = rgba(c);
  return ((Math.round(a * alphaMul * 255) << 24) | (Math.round(b * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(r * 255)) >>> 0;
}

/** HSL (h in 0..360, s/l in 0..1) to [r,g,b,a]. */
export function hsl(h, s, l, a = 1) {
  h = ((h % 360) + 360) % 360;
  const k = (n) => (n + h / 30) % 12;
  const f = (n) => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4), a];
}

/** Linear mix of two colours. */
export function mix(a, b, t) {
  const x = rgba(a), y = rgba(b);
  return [x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t, x[3] + (y[3] - x[3]) * t];
}

/** Multiply RGB by k (keeps alpha). */
export function shade(c, k) {
  const x = rgba(c);
  return [Math.min(1, x[0] * k), Math.min(1, x[1] * k), Math.min(1, x[2] * k), x[3]];
}

/** Same colour with a different alpha. */
export function alpha(c, a) { const x = rgba(c); return [x[0], x[1], x[2], a]; }
