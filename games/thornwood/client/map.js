// Thornwood map: a fixed forest with three lanes, a river on the diagonal,
// jungle camps and two dragon pits. Point-symmetric: team 1's half is team 0's
// rotated 180°. Built once (deterministically) and shared by sim and renderer.
import { T, MAP, CAMPS } from './defs.js';

export const C_GRASS = 0, C_LANE = 1, C_RIVER = 2, C_BASE = 3, C_CLEARING = 4;
export const B_TREE = 1, B_BUILDING = 2;

const N = MAP;
/** Point reflection: team 0's half → team 1's. */
export const reflect = ([x, y]) => [N - x, N - y];

// Team 0's view of each lane, in tiles, from its base towards the enemy.
const TOP = [[12, 80], [9, 72], [9, 14], [14, 9], [72, 9], [80, 12]];
const MID = [[15, 81], [81, 15]];
const BOT = TOP.map(reflect).reverse();
export const LANE_TILES = [TOP, MID, BOT];
export const CORES = [[11, 85], [85, 11]];
export const FOUNTAINS = [[5, 91], [91, 5]];
// Camps on team 0's side; team 1's are reflected. Dragons sit in the river.
const CAMPS0 = [
  { kind: 'spider', at: [20, 44] }, { kind: 'gnome', at: [28, 57] }, { kind: 'shroom', at: [46, 71] }, { kind: 'spider', at: [62, 77] },
];
export const CAMP_LIST = [
  ...CAMPS0.map((c) => ({ ...c, side: 0 })),
  ...CAMPS0.map((c) => ({ kind: c.kind, at: reflect(c.at), side: 1 })),
  { kind: 'dragon', at: [32, 32], side: -1 }, { kind: 'dragon', at: [64, 64], side: -1 },
];
const TIER_AT = [0.86, 0.66, 0.46, 0.27, 0.06]; // tier 1..5, fraction of half the lane from base

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + dx * t - px, y = ay + dy * t - py;
  return Math.sqrt(x * x + y * y);
}
function polyDist(px, py, pts) {
  let d = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) d = Math.min(d, segDist(px, py, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]));
  return d;
}
function closestOnPoly(px, py, pts) {
  let best = null, bd = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const x = ax + dx * t, y = ay + dy * t, d = Math.hypot(x - px, y - py);
    if (d < bd) { bd = d; best = [x, y]; }
  }
  return { at: best, d: bd };
}
/** Point at distance d along a polyline. */
function along(pts, d) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1], l = Math.hypot(bx - ax, by - ay);
    if (d <= l || i + 2 === pts.length) { const t = Math.min(1, d / l); return { at: [ax + (bx - ax) * t, ay + (by - ay) * t], dir: [(bx - ax) / l, (by - ay) / l] }; }
    d -= l;
  }
  return { at: pts[0], dir: [1, 0] };
}
const polyLen = (pts) => { let l = 0; for (let i = 0; i + 1 < pts.length; i++) l += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); return l; };

// Integer-hash value noise (deterministic everywhere).
function hash2(x, y, seed) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x, y, scale, seed) {
  const fx = x / scale, fy = y / scale, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed), c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
export const cellNoise = hash2;
/** Smooth value noise in 0..1 (scale = feature size in tiles). */
export const smoothNoise = noise;

let cached = null;

/**
 * The map: cell grids (blocked, kind), lanes in sub-tiles for both teams,
 * towers, cores, fountains and camps.
 */
export function buildMap() {
  if (cached) return cached;
  const blocked = new Uint8Array(N * N), kind = new Uint8Array(N * N);
  const clear = new Uint8Array(N * N); // forced open
  const carve = (pts, w, k) => {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const d = polyDist(x + 0.5, y + 0.5, pts);
      if (d < w) { clear[y * N + x] = 1; if (k !== undefined && d < w - 1.2 && kind[y * N + x] !== C_BASE) kind[y * N + x] = k; }
    }
  };
  // Base plazas.
  for (const [cx, cy] of CORES) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
    if (d < 14) clear[y * N + x] = 1;
    if (d < 11.5) kind[y * N + x] = C_BASE;
  }
  // River on the diagonal.
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const d = Math.abs(x - y) / Math.SQRT2;
    if (d < 3.2) clear[y * N + x] = 1;
    if (d < 2.2) kind[y * N + x] = C_RIVER;
  }
  for (const L of LANE_TILES) carve(L, 3.8, C_LANE);
  // Camps: a clearing plus paths to the nearby lanes and the river.
  for (const c of CAMP_LIST) {
    const r = c.kind === 'dragon' ? 5.5 : 3.6;
    const [cx, cy] = c.at;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d < r) { clear[y * N + x] = 1; if (kind[y * N + x] === C_GRASS) kind[y * N + x] = C_CLEARING; }
    }
    for (const L of LANE_TILES) { const p = closestOnPoly(cx, cy, L); if (p.d < 26) carve([c.at, p.at], 1.7); }
    const m = (cx + cy) / 2;
    if (Math.abs(cx - cy) < 40) carve([c.at, [m, m]], 1.7);
  }
  // Trees: thick border, then noise.
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const edge = Math.min(x, y, N - 1 - x, N - 1 - y);
    if (edge < 3) { blocked[i] = B_TREE; continue; }
    if (clear[i]) continue;
    // Symmetric noise: sample at the team-0 equivalent point.
    const sx = x + y < N ? x : N - 1 - x, sy = x + y < N ? y : N - 1 - y;
    const n = noise(sx, sy, 7, 11) * 0.7 + noise(sx, sy, 2.5, 23) * 0.3;
    if (n > 0.36) blocked[i] = B_TREE;
  }
  // Lanes in sub-tiles (team 0 runs them forwards, team 1 backwards).
  const lanes = LANE_TILES.map((L) => L.map(([x, y]) => [Math.round(x * T), Math.round(y * T)]));
  // Towers: 5 per lane per team, offset to the side of the lane.
  const towers = [];
  LANE_TILES.forEach((L, lane) => {
    const half = polyLen(L) / 2;
    TIER_AT.forEach((f, k) => {
      const { at, dir } = along(L, half * f);
      const side = k % 2 === 0 ? 1 : -1;
      const p0 = [Math.round(at[0] - dir[1] * 2.6 * side), Math.round(at[1] + dir[0] * 2.6 * side)];
      towers.push({ team: 0, lane, tier: k + 1, tx: p0[0], ty: p0[1] });
      const p1 = reflect(p0);
      towers.push({ team: 1, lane: 2 - lane, tier: k + 1, tx: p1[0], ty: p1[1] });
    });
  });
  // Buildings block their footprint (towers 2×2 around their centre point, cores 3×3).
  const foot = (tx, ty, r) => { for (let y = ty - r; y < ty + r; y++) for (let x = tx - r; x < tx + r; x++) { const i = y * N + x; blocked[i] = B_BUILDING; kind[i] = kind[i] === C_GRASS ? C_LANE : kind[i]; } };
  for (const t of towers) foot(t.tx, t.ty, 1);
  for (const [x, y] of CORES) foot(x, y, 2);
  // Fill pockets that can't be reached from team 0's base.
  const seen = new Uint8Array(N * N), q = [];
  const s0 = FOUNTAINS[0][1] * N + FOUNTAINS[0][0];
  seen[s0] = 1; q.push(s0);
  while (q.length) {
    const i = q.pop(), x = i % N, y = (i / N) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const j = ny * N + nx;
      if (!seen[j] && blocked[j] !== B_TREE) { seen[j] = 1; if (blocked[j] !== B_BUILDING) q.push(j); }
    }
  }
  for (let i = 0; i < N * N; i++) if (!seen[i] && !blocked[i]) blocked[i] = B_TREE;
  const camps = CAMP_LIST.map((c, i) => ({ id: i, kind: c.kind, side: c.side, x: Math.round((c.at[0]) * T), y: Math.round((c.at[1]) * T), types: CAMPS[c.kind] }));
  cached = {
    W: N, H: N, blocked, kind, lanes, towers,
    cores: CORES.map(([x, y]) => [x * T, y * T]),
    fountains: FOUNTAINS.map(([x, y]) => [x * T, y * T]),
    camps,
  };
  return cached;
}
