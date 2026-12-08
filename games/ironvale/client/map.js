// Ironvale map generator: deterministic from a seed, point-symmetric so both
// players get identical bases. Returns tile data; the sim turns resources
// into entities.

export const MAP_W = 64, MAP_H = 64;

/** mulberry32: deterministic 32-bit PRNG (integers only). */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// Layout for the top-left player; the other half is the 180° rotation.
const MAIN = { x: 8, y: 8 };
const BASE_ORE = [[3, 6], [3, 7], [3, 8], [3, 9], [3, 10], [3, 11], [4, 12], [4, 5]];
const BASE_VENT = [9, 2];
const EXPANSIONS = [
  { site: [24, 8], ore: [[21, 3], [22, 3], [23, 3], [24, 3], [25, 3], [26, 3], [27, 4]], vent: [30, 9] },
  { site: [8, 24], ore: [[3, 21], [3, 22], [3, 23], [3, 24], [3, 25], [3, 26], [4, 27]], vent: [9, 30] },
];
const CENTER_ORE = [[29, 31], [29, 32], [30, 30], [30, 33]];

/**
 * @param {number} seed
 * @returns {{W: number, H: number, rock: Uint8Array, ore: number[][], vents: number[][],
 *   starts: number[][], sites: number[][]}}
 */
export function generateMap(seed) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const m = tryMap((seed + attempt * 7919) >>> 0);
    if (m) return m;
  }
  return tryMap(seed, true);
}

function tryMap(seed, noRocks = false) {
  const W = MAP_W, H = MAP_H;
  const R = rng(seed);
  const rock = new Uint8Array(W * H);
  const keep = new Uint8Array(W * H); // tiles that must stay open
  const mir = (x, y) => [W - 1 - x, H - 1 - y];
  const ore = [], vents = [], starts = [], sites = [];
  const markKeep = (x, y, w, h, pad) => {
    for (let ty = y - pad; ty < y + h + pad; ty++) for (let tx = x - pad; tx < x + w + pad; tx++) {
      if (tx >= 0 && ty >= 0 && tx < W && ty < H) { keep[ty * W + tx] = 1; const [mx, my] = mir(tx, ty); keep[my * W + mx] = 1; }
    }
  };
  // Resources and base sites, mirrored.
  const addOre = (x, y) => { ore.push([x, y]); };
  for (const [x, y] of BASE_ORE) addOre(x, y);
  vents.push(BASE_VENT);
  starts.push([MAIN.x, MAIN.y]);
  markKeep(2, 1, 13, 14, 1);
  for (const e of EXPANSIONS) {
    for (const [x, y] of e.ore) addOre(x, y);
    vents.push(e.vent);
    sites.push(e.site);
    const xs = [...e.ore.map((o) => o[0]), e.site[0], e.site[0] + 3, e.vent[0], e.vent[0] + 2];
    const ys = [...e.ore.map((o) => o[1]), e.site[1], e.site[1] + 3, e.vent[1], e.vent[1] + 2];
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    markKeep(x0, y0, Math.max(...xs) - x0 + 1, Math.max(...ys) - y0 + 1, 2);
  }
  for (const [x, y] of CENTER_ORE) addOre(x, y);
  markKeep(27, 28, 10, 8, 1);
  const n0 = ore.length, v0 = vents.length, s0 = sites.length;
  for (let i = 0; i < n0; i++) ore.push(mir(ore[i][0], ore[i][1]));
  for (let i = 0; i < v0; i++) { const [x, y] = mir(vents[i][0] + 2, vents[i][1] + 2); vents.push([x, y]); }
  for (let i = 0; i < s0; i++) { const [x, y] = mir(sites[i][0] + 3, sites[i][1] + 3); sites.push([x, y]); }
  { const [x, y] = mir(MAIN.x + 3, MAIN.y + 3); starts.push([x, y]); }

  // Rock outcrops: random blobs in the top-left half, mirrored.
  if (!noRocks) {
    const blobs = 16 + (R() % 6);
    for (let b = 0; b < blobs; b++) {
      let cx = R() % W, cy = R() % H;
      if (cx + cy > W - 4) { cx = W - 1 - cx; cy = H - 1 - cy; } // keep to the near half
      const size = 4 + (R() % 9);
      let x = cx, y = cy;
      for (let k = 0; k < size; k++) {
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const tx = x + dx, ty = y + dy;
          if (tx < 1 || ty < 1 || tx >= W - 1 || ty >= H - 1 || keep[ty * W + tx]) continue;
          rock[ty * W + tx] = 1;
          const [mx, my] = mir(tx, ty);
          rock[my * W + mx] = 1;
        }
        const d = R() % 4;
        x += d === 0 ? 1 : d === 1 ? -1 : 0;
        y += d === 2 ? 1 : d === 3 ? -1 : 0;
      }
    }
  }
  // Every base must reach every other through open ground (2-wide paths not guaranteed, but connected).
  const open = (i) => !rock[i];
  const reach = new Uint8Array(W * H);
  const q = [(MAIN.y + 4) * W + MAIN.x + 4];
  reach[q[0]] = 1;
  while (q.length) {
    const i = /** @type {number} */ (q.pop());
    const x = i % W, y = (i / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx;
      if (!reach[j] && open(j)) { reach[j] = 1; q.push(j); }
    }
  }
  const must = [...starts.map(([x, y]) => [x + 4, y + 4]), ...sites.map(([x, y]) => [x + 4, y + 1]), ...ore.map(([x, y]) => [x + 1, y])];
  for (const [x, y] of must) if (x < W && y < H && !reach[y * W + x] && !noRocks) return null;
  // Rocks fully enclosed by rock are harmless; open pockets that nobody can reach become rock.
  for (let i = 0; i < W * H; i++) if (!reach[i] && !rock[i]) rock[i] = 1;
  // Clear rock under resources and sites (keep zones guarantee this, but be safe).
  for (const [x, y] of ore) rock[y * W + x] = 0;
  return { W, H, rock, ore, vents, starts, sites };
}
