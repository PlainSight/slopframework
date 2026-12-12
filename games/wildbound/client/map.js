// Wildbound map: a fixed, point-symmetric forest with two lanes (west/north
// and south/east), a shallow river on the diagonal, long-grass groves where
// wild critters live, four gyms, two neutral waystations and a shrine where
// legendary critters appear. Team 1's half is team 0's rotated 180°.
// Built once (deterministically) and shared by the sim and the renderer.
import { T, MAP } from './defs.js';

export const C_GRASS = 0, C_LANE = 1, C_RIVER = 2, C_BASE = 3, C_CLEARING = 4, C_TALL = 5;
export const B_TREE = 1, B_BUILDING = 2;

const N = MAP;
export const reflect = ([x, y]) => [N - x, N - y];

// Team 0 runs each lane from its base (bottom left) to the enemy's (top right).
const WEST = [[14, 81], [10, 72], [10, 17], [17, 10], [72, 10], [81, 14]];
const SOUTH = WEST.map(reflect).reverse();
export const LANE_TILES = [WEST, SOUTH];
export const LANE_NAMES = ['West', 'South'];
export const BEACONS = [[12, 84], [84, 12]];
export const LODGES = [[6, 90], [90, 6]];
export const WAYSTATIONS = [[29, 29], [67, 67]];
export const SHRINE = [48, 48];
// Town buildings around team 0's base (reflected for team 1): [x, y, w, d] in tiles, x/y the
// top-left cell. Each viewer sees their own base as a village of houses and the enemy's as a city.
const TOWN0 = [[15, 74, 3, 3], [19, 77, 3, 3], [3, 76, 3, 3], [16, 89, 3, 3]];
export const TOWN = [
  ...TOWN0.map(([x, y, w, d]) => ({ team: 0, x, y, w, d })),
  ...TOWN0.map(([x, y, w, d]) => ({ team: 1, x: N - x - w, y: N - y - d, w, d })),
];
// Gyms: two on each side (index into GYMS in defs.js).
export const GYM_SPOTS = [
  { gym: 2, at: [23, 55] }, { gym: 1, at: [42, 73] },
  { gym: 0, at: reflect([23, 55]) }, { gym: 3, at: reflect([42, 73]) },
];
// Long-grass groves on team 0's side (reflected for team 1): tier 0 commons,
// 1 uncommons, 2 rares. pool = species ids.
const GROVES0 = [
  { at: [20, 31], tier: 0, pool: [0, 1, 7, 5] },
  { at: [18, 67], tier: 0, pool: [2, 10, 0, 6] },
  { at: [29, 79], tier: 0, pool: [3, 11, 1, 9] },
  { at: [61, 79], tier: 0, pool: [4, 8, 6, 7] },
  { at: [31, 43], tier: 1, pool: [12, 13, 15, 9] },
  { at: [57, 69], tier: 1, pool: [18, 16, 17, 3] },
  { at: [33, 62], tier: 1, pool: [14, 19, 20, 2] },
  { at: [45, 57], tier: 2, pool: [21, 22, 23, 24, 25, 26] },
];
export const GROVES = [
  ...GROVES0.map((g) => ({ ...g, side: 0 })),
  ...GROVES0.map((g) => ({ ...g, at: reflect(g.at), side: 1 })),
  { at: SHRINE, tier: 3, pool: [27, 28, 29], side: -1 },
];
const TIER_AT = [0.5, 0.72]; // outer, inner tower (1 - f = fraction of half the lane, from the base)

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
  let best = pts[0], bd = Infinity;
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
export const smoothNoise = noise;

let cached = null;

/**
 * The map: cell grids (blocked, kind), lanes in sub-tiles, towers, beacons,
 * lodges, waystations, gyms, groves and the shrine (positions in sub-tiles).
 */
export function buildMap() {
  if (cached) return cached;
  const blocked = new Uint8Array(N * N), kind = new Uint8Array(N * N), clear = new Uint8Array(N * N);
  const disc = (cx, cy, r, k, force = false) => {
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(N - 1, Math.ceil(cy + r)); y++) for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(N - 1, Math.ceil(cx + r)); x++) {
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) >= r) continue;
      const i = y * N + x;
      clear[i] = 1;
      if (k !== undefined && (force || kind[i] === C_GRASS)) kind[i] = k;
    }
  };
  const carve = (pts, w, k) => {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const d = polyDist(x + 0.5, y + 0.5, pts);
      if (d < w) { clear[y * N + x] = 1; if (k !== undefined && d < w - 1.2 && kind[y * N + x] !== C_BASE) kind[y * N + x] = k; }
    }
  };
  // Bases.
  for (const [cx, cy] of BEACONS) { disc(cx, cy, 14); disc(cx, cy, 11.5, C_BASE, true); }
  // River on the diagonal (walkable shallows).
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const d = Math.abs(x - y) / Math.SQRT2;
    if (d < 3) clear[y * N + x] = 1;
    if (d < 2) kind[y * N + x] = C_RIVER;
  }
  for (const L of LANE_TILES) carve(L, 3.8, C_LANE);
  // Clearings: waystations and the shrine are islands in the river; gyms sit in the forest.
  for (const w of WAYSTATIONS) disc(w[0], w[1], 5, C_CLEARING, true);
  disc(SHRINE[0], SHRINE[1], 6.5, C_CLEARING, true);
  for (const g of GYM_SPOTS) disc(g.at[0], g.at[1], 5.5, C_CLEARING, true);
  // Groves of long grass, with a ring of open ground around them.
  for (const g of GROVES) {
    if (g.tier === 3) continue;
    const r = g.tier === 2 ? 5 : 4;
    disc(g.at[0], g.at[1], r + 1, C_CLEARING);
    disc(g.at[0], g.at[1], r, C_TALL, true);
  }
  // Paths: every point of interest links to the nearest lane and to the river.
  const pois = [...GROVES.map((g) => g.at), ...GYM_SPOTS.map((g) => g.at), ...WAYSTATIONS];
  for (const p of pois) {
    for (const L of LANE_TILES) { const c = closestOnPoly(p[0], p[1], L); if (c.d < 30) carve([p, c.at], 1.8); }
    const m = (p[0] + p[1]) / 2;
    if (Math.abs(p[0] - p[1]) < 46) carve([p, [m, m]], 1.8);
  }
  // Trees: a thick border, then symmetric noise.
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const edge = Math.min(x, y, N - 1 - x, N - 1 - y);
    if (edge < 3) { blocked[i] = B_TREE; continue; }
    if (clear[i]) continue;
    const sx = x + y < N ? x : N - 1 - x, sy = x + y < N ? y : N - 1 - y;
    const n = noise(sx, sy, 7, 5) * 0.7 + noise(sx, sy, 2.5, 17) * 0.3;
    if (n > 0.33) blocked[i] = B_TREE;
    else if (n > 0.27 && noise(sx, sy, 4, 9) > 0.55) kind[i] = C_TALL; // stray patches of long grass
  }
  const lanes = LANE_TILES.map((L) => L.map(([x, y]) => [Math.round(x * T), Math.round(y * T)]));
  // Towers: outer and inner per lane per team, beside the lane.
  const towers = [];
  LANE_TILES.forEach((L, lane) => {
    const half = polyLen(L) / 2;
    TIER_AT.forEach((f, k) => {
      const { at, dir } = along(L, half * (1 - f));
      const side = lane === 0 ? 1 : -1;
      const p0 = [Math.round(at[0] - dir[1] * 2.6 * side), Math.round(at[1] + dir[0] * 2.6 * side)];
      towers.push({ team: 0, lane, tier: k === 0 ? 1 : 2, tx: p0[0], ty: p0[1] });
      const p1 = reflect(p0);
      towers.push({ team: 1, lane, tier: k === 0 ? 1 : 2, tx: p1[0], ty: p1[1] });
    });
  });
  const foot = (tx, ty, r) => { for (let y = ty - r; y < ty + r; y++) for (let x = tx - r; x < tx + r; x++) { const i = y * N + x; blocked[i] = B_BUILDING; if (kind[i] === C_GRASS || kind[i] === C_TALL) kind[i] = C_LANE; } };
  for (const t of towers) foot(t.tx, t.ty, 1);
  for (const [x, y] of BEACONS) foot(x, y, 2);
  for (const g of GYM_SPOTS) foot(g.at[0], g.at[1] - 3, 2); // the gym hall sits at the back of its clearing
  for (const b of TOWN) for (let y = b.y; y < b.y + b.d; y++) for (let x = b.x; x < b.x + b.w; x++) blocked[y * N + x] = B_BUILDING;
  // Fill pockets that can't be reached from team 0's base.
  const seen = new Uint8Array(N * N), q = [];
  const s0 = LODGES[0][1] * N + LODGES[0][0];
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
  const sub = ([x, y]) => [Math.round(x * T), Math.round(y * T)];
  cached = {
    W: N, H: N, blocked, kind, lanes, towers,
    town: TOWN.map((b) => ({ ...b })),
    beacons: BEACONS.map(sub), lodges: LODGES.map(sub), waystations: WAYSTATIONS.map(sub), shrine: sub(SHRINE),
    gyms: GYM_SPOTS.map((g, i) => ({ id: i, gym: g.gym, x: g.at[0] * T, y: g.at[1] * T, hallX: g.at[0] * T, hallY: (g.at[1] - 3) * T })),
    groves: GROVES.map((g, i) => ({ id: i, tier: g.tier, pool: g.pool, side: g.side, x: Math.round(g.at[0] * T), y: Math.round(g.at[1] * T), r: Math.round((g.tier === 2 ? 5 : g.tier === 3 ? 6 : 4) * T) })),
  };
  return cached;
}
