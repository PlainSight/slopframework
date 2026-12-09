// Ironvale map generator: deterministic from a seed and symmetric so every
// player gets an identical base. Two-player maps are point-symmetric (180°
// rotation); four-player maps mirror the top-left quadrant across both axes,
// one base per corner. Returns tile data; the sim turns resources into
// entities.

export const MAP_W = 64, MAP_H = 64;
/** Map size by number of bases. */
export const mapSize = (bases) => (bases > 2 ? 80 : 64);
/** Number of bases a map for n players has. */
export const basesFor = (n) => (n > 2 ? 4 : 2);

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

// Layout for the top-left player; the others are its mirror images.
const MAIN = { x: 8, y: 8 };
const BASE_ORE = [[3, 6], [3, 7], [3, 8], [3, 9], [3, 10], [3, 11], [4, 12], [4, 5]];
const BASE_VENT = [9, 2];
const EXPANSIONS = [
  { site: [24, 8], ore: [[21, 3], [22, 3], [23, 3], [24, 3], [25, 3], [26, 3], [27, 4]], vent: [30, 9] },
  { site: [8, 24], ore: [[3, 21], [3, 22], [3, 23], [3, 24], [3, 25], [3, 26], [4, 27]], vent: [9, 30] },
];
// Ore near the middle, as offsets from the centre tile.
const CENTER_ORE = [[-3, -1], [-3, 0], [-2, -2], [-2, 1]];

/**
 * @param {number} seed
 * @param {number} [bases] 2 or 4
 * @returns {{W: number, H: number, rock: Uint8Array, ore: number[][], vents: number[][],
 *   starts: number[][], sites: number[][]}}
 */
export function generateMap(seed, bases = 2) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const m = tryMap((seed + attempt * 7919) >>> 0, bases);
    if (m) return m;
  }
  return tryMap(seed, bases, true);
}

function tryMap(seed, bases, noRocks = false) {
  const four = bases > 2;
  const W = mapSize(bases), H = W;
  const R = rng(seed);
  const rock = new Uint8Array(W * H);
  const keep = new Uint8Array(W * H); // tiles that must stay open
  // Symmetries: tile (x, y) -> its images. Starts are listed in this order:
  // 2 bases: top-left, bottom-right. 4 bases: top-left, top-right, bottom-left, bottom-right.
  const tf = four
    ? [(x, y) => [x, y], (x, y) => [W - 1 - x, y], (x, y) => [x, H - 1 - y], (x, y) => [W - 1 - x, H - 1 - y]]
    : [(x, y) => [x, y], (x, y) => [W - 1 - x, H - 1 - y]];
  /** Origin of the image of a w×h rectangle at (x, y) under transform k. */
  const rectImg = (k, x, y, w, h) => {
    const [ax, ay] = tf[k](x, y), [bx, by] = tf[k](x + w - 1, y + h - 1);
    return [Math.min(ax, bx), Math.min(ay, by)];
  };
  const ore = [], vents = [], starts = [], sites = [];
  const markKeep = (x, y, w, h, pad) => {
    for (let ty = y - pad; ty < y + h + pad; ty++) for (let tx = x - pad; tx < x + w + pad; tx++) {
      if (tx >= 0 && ty >= 0 && tx < W && ty < H) for (const f of tf) { const [mx, my] = f(tx, ty); keep[my * W + mx] = 1; }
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
  const c = W >> 1;
  for (const [dx, dy] of CENTER_ORE) addOre(c + dx, c + dy);
  markKeep(c - 5, c - 4, 10, 8, 1);
  const n0 = ore.length, v0 = vents.length, s0 = sites.length;
  for (let k = 1; k < tf.length; k++) {
    for (let i = 0; i < n0; i++) ore.push(tf[k](ore[i][0], ore[i][1]));
    for (let i = 0; i < v0; i++) vents.push(rectImg(k, vents[i][0], vents[i][1], 3, 3));
    for (let i = 0; i < s0; i++) sites.push(rectImg(k, sites[i][0], sites[i][1], 4, 4));
    starts.push(rectImg(k, MAIN.x, MAIN.y, 4, 4));
  }

  // Rock outcrops: random blobs in the top-left half (quadrant on 4-base maps), mirrored.
  if (!noRocks) {
    const blobs = four ? 14 + (R() % 6) : 16 + (R() % 6);
    for (let b = 0; b < blobs; b++) {
      let cx = R() % W, cy = R() % H;
      if (four) { cx = R() % (W >> 1); cy = R() % (H >> 1); }
      else if (cx + cy > W - 4) { cx = W - 1 - cx; cy = H - 1 - cy; } // keep to the near half
      const size = 4 + (R() % 9);
      let x = cx, y = cy;
      for (let k = 0; k < size; k++) {
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const tx = x + dx, ty = y + dy;
          if (tx < 1 || ty < 1 || tx >= W - 1 || ty >= H - 1 || keep[ty * W + tx]) continue;
          for (const f of tf) { const [mx, my] = f(tx, ty); rock[my * W + mx] = 1; }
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
