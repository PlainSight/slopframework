// Wildbound terrain: a height field for the renderer only (the sim stays flat
// 2D). The river runs in a sunken bed under the water surface, the forest rolls
// into low hills, and lanes, bases, clearings and groves stay nearly level.
import { MAP } from './defs.js';
import { cellNoise, smoothNoise, C_LANE, C_RIVER, C_BASE, C_CLEARING, C_TALL, B_TREE } from './map.js';

const N = MAP;
/** Tiles of forest drawn beyond the playable edge. */
export const MARGIN = 14;
/** Water surface height, and the lowest a standing unit sinks (wading). */
export const WATER = -0.3;
export const WADE = WATER - 0.2;

const G = N + 2 * MARGIN; // cells per side, margin included

/**
 * Height field over vertices (MARGIN tiles beyond the map on each side).
 * at(x, z) gives the interpolated ground height at world tile coordinates.
 */
export class Heights {
  /** @param {ReturnType<typeof import('./map.js').buildMap>} map */
  constructor(map) {
    this.map = map;
    const cellAt = (cx, cy) => (cx >= 0 && cy >= 0 && cx < N && cy < N ? cy * N + cx : -1);
    // Distances (in cells, 4-neighbour) from walkable ground, and from dry land inside the river.
    const open = new Int16Array(G * G).fill(99), dry = new Int16Array(G * G).fill(99);
    const bfs = (dist, seed) => {
      const q = [];
      for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) if (seed(x - MARGIN, y - MARGIN)) { dist[y * G + x] = 0; q.push(y * G + x); }
      for (let qi = 0; qi < q.length; qi++) {
        const i = q[qi], x = i % G, y = (i / G) | 0, d = dist[i] + 1;
        for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
          if (nx < 0 || ny < 0 || nx >= G || ny >= G) continue;
          const j = ny * G + nx;
          if (dist[j] > d) { dist[j] = d; q.push(j); }
        }
      }
    };
    bfs(open, (x, y) => { const i = cellAt(x, y); return i >= 0 && map.blocked[i] !== B_TREE; });
    bfs(dry, (x, y) => { const i = cellAt(x, y); return i < 0 || map.kind[i] !== C_RIVER; });
    // Cell heights.
    const cell = new Float32Array(G * G);
    for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
      const mx = x - MARGIN, my = y - MARGIN, i = cellAt(mx, my), k = y * G + x;
      if (i >= 0 && map.kind[i] === C_RIVER) { cell[k] = -0.42 - 0.12 * Math.min(2, dry[k] - 1); continue; }
      if (i >= 0 && map.blocked[i] !== B_TREE) {
        const kind = map.kind[i];
        cell[k] = kind === C_LANE || kind === C_BASE ? 0 : kind === C_CLEARING || kind === C_TALL ? 0.03 : (smoothNoise(mx, my, 6, 3) - 0.35) * 0.4 * Math.min(1, dry[k] / 3);
        continue;
      }
      // Forest: low hills that rise with distance from open ground.
      const hill = smoothNoise(mx, my, 9, 11) * 1.5 + smoothNoise(mx, my, 3.5, 12) * 0.4;
      let h = hill * Math.min(1, open[k] / 3.5);
      // Ease back to level ground at the outer edge of the margin.
      const edge = Math.min(x, y, G - 1 - x, G - 1 - y);
      if (edge < 4) h *= edge / 4;
      cell[k] = h;
    }
    // Vertex heights: average of the four cells around each vertex.
    const V = G + 1;
    this.v = new Float32Array(V * V);
    for (let y = 0; y <= G; y++) for (let x = 0; x <= G; x++) {
      let s = 0, n = 0;
      for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
        const cx = x + dx, cy = y + dy;
        if (cx < 0 || cy < 0 || cx >= G || cy >= G) continue;
        s += cell[cy * G + cx]; n++;
      }
      this.v[y * V + x] = s / n;
    }
    // River banks stay as they are; everything else gets one smoothing pass.
    const sm = new Float32Array(this.v);
    for (let y = 1; y < G; y++) for (let x = 1; x < G; x++) {
      const c = this.v[y * V + x];
      if (c < -0.05) continue;
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += Math.max(0, this.v[(y + dy) * V + x + dx]);
      sm[y * V + x] = c * 0.4 + (s / 9) * 0.6;
    }
    this.v = sm;
    this.cell = cell;
  }

  /** Height at a vertex (world tile coordinates, integers). */
  vertex(x, y) {
    const vx = Math.max(0, Math.min(G, x + MARGIN)), vy = Math.max(0, Math.min(G, y + MARGIN));
    return this.v[vy * (G + 1) + vx];
  }

  /** Ground height at world tile coordinates (bilinear between vertices, which matches the mesh closely). */
  at(x, z) {
    const fx = Math.max(0, Math.min(G - 1e-4, x + MARGIN)), fz = Math.max(0, Math.min(G - 1e-4, z + MARGIN));
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz, V = G + 1, v = this.v;
    const a = v[iz * V + ix], b = v[iz * V + ix + 1], c = v[(iz + 1) * V + ix], d = v[(iz + 1) * V + ix + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }

  /** Where a unit stands: the ground, or wading in the river. */
  stand(x, z) { return Math.max(WADE, this.at(x, z)); }
}

const GRASS = [[0.36, 0.6, 0.26], [0.42, 0.66, 0.28], [0.32, 0.55, 0.24]];

// Ground texture: a strip of 16×16 pixel-art tiles that multiply the
// terrain's vertex colours (so the texture is near-grey and the colour
// comes from the map). One tile per ground cell, picked by tileOf().
const GT = 16;
const TILES = 8;
const T_GRASS = 0, T_TUFTS = 1, T_TALL = 2, T_DIRT = 3, T_STONE = 4, T_FOREST = 5, T_SAND = 6, T_CLEARING = 7;
/** Average brightness of the texture; vertex colours are divided by it. */
const TEX_MEAN = 0.88;

/** RGBA pixels of the ground tile strip (TILES·16 × 16). */
export function groundTexture() {
  const W = GT * TILES, data = new Uint8Array(W * GT * 4);
  const BASE = [0.9, 0.9, 0.9], D = [0.76, 0.8, 0.7], DD = [0.66, 0.7, 0.6], L = [1, 1, 0.95];
  const put = (t, x, y, c) => {
    const o = (((y & 15) * W) + t * GT + (x & 15)) * 4;
    data[o] = c[0] * 255; data[o + 1] = c[1] * 255; data[o + 2] = c[2] * 255; data[o + 3] = 255;
  };
  const dot = (t, x, y, c) => { put(t, x, y, c); put(t, x + 1, y, c); put(t, x, y + 1, c); put(t, x + 1, y + 1, c); };
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
  for (let t = 0; t < TILES; t++) for (let y = 0; y < GT; y++) for (let x = 0; x < GT; x++) put(t, x, y, BASE);
  // Grass: square specks on a staggered lattice, with a lit pixel beside each.
  for (const [x, y] of [[2, 1], [10, 4], [5, 8], [13, 11], [1, 13], [8, 15]]) { dot(T_GRASS, x, y, D); put(T_GRASS, x + 2, y, L); }
  // Grass with tufts: little V-shaped blades.
  for (const [x, y] of [[1, 2], [9, 1], [5, 7], [12, 9], [2, 12], [9, 14]]) {
    put(T_TUFTS, x, y, D); put(T_TUFTS, x + 2, y, D); put(T_TUFTS, x + 1, y + 1, DD); put(T_TUFTS, x + 1, y - 1, L);
  }
  // Long grass: slanted blade dither, dark roots and bright tips.
  for (let y = 0; y < GT; y++) for (let x = 0; x < GT; x++) {
    const k = (x * 2 + y) % 6;
    if (k === 0) put(T_TALL, x, y, DD); else if (k === 1 && (y & 1)) put(T_TALL, x, y, D); else if (k === 3 && !(y & 3)) put(T_TALL, x, y, L);
  }
  // Dirt path: pebbles (light with a shadow under) and grit.
  for (const [x, y] of [[3, 2], [11, 5], [6, 10], [13, 13], [1, 14]]) { put(T_DIRT, x, y, L); put(T_DIRT, x + 1, y, L); put(T_DIRT, x, y + 1, D); put(T_DIRT, x + 1, y + 1, D); }
  for (let i = 0; i < 14; i++) put(T_DIRT, (rnd() * 16) | 0, (rnd() * 16) | 0, rnd() < 0.5 ? D : L);
  // Stone yard: large offset flagstones, thin mortar, a lit corner on each.
  const M = [0.8, 0.8, 0.78];
  for (let y = 0; y < GT; y++) for (let x = 0; x < GT; x++) {
    const row = y >> 3, xo = (x + (row & 1) * 8) & 15;
    if ((y & 7) === 7 || xo === 15) put(T_STONE, x, y, M);
    else if ((y & 7) === 0 && xo < 3) put(T_STONE, x, y, L);
  }
  // Forest floor: patches of checker dither (moss and shade).
  for (let y = 0; y < GT; y++) for (let x = 0; x < GT; x++) {
    const blob = Math.sin(x * 0.9 + 1) + Math.sin(y * 0.8 + x * 0.3 + 2);
    if (blob > 0.6 && ((x + y) & 1)) put(T_FOREST, x, y, D);
    else if (blob < -1.1 && ((x + y) & 1)) put(T_FOREST, x, y, L);
  }
  for (const [x, y] of [[3, 3], [11, 12]]) dot(T_FOREST, x, y, DD);
  // Sand and river bed: fine sparse grain.
  for (let i = 0; i < 22; i++) put(T_SAND, (rnd() * 16) | 0, (rnd() * 16) | 0, rnd() < 0.6 ? D : L);
  // Clearing: grass specks and tiny light blossoms.
  for (const [x, y] of [[3, 2], [11, 9], [6, 13]]) { dot(T_CLEARING, x, y, D); }
  for (const [x, y] of [[12, 3], [2, 8], [8, 6], [14, 14]]) { put(T_CLEARING, x, y, L); put(T_CLEARING, x - 1, y, L); put(T_CLEARING, x + 1, y, L); put(T_CLEARING, x, y - 1, L); put(T_CLEARING, x, y + 1, L); put(T_CLEARING, x, y, D); }
  return { width: W, height: GT, data };
}

/** Which ground tile a cell uses (map cell coordinates; outside the map is forest). */
function tileOf(map, x, y) {
  if (x < 0 || y < 0 || x >= N || y >= N) return T_FOREST;
  const i = y * N + x;
  switch (map.kind[i]) {
    case C_LANE: return T_DIRT;
    case C_RIVER: return T_SAND;
    case C_BASE: return T_STONE;
    case C_CLEARING: return T_CLEARING;
    case C_TALL: return T_TALL;
  }
  if (map.blocked[i] === B_TREE) return T_FOREST;
  return cellNoise(x, y, 23) < 0.55 ? T_GRASS : T_TUFTS;
}
function cellColor(map, x, y, h) {
  const n = cellNoise(x, y, 5);
  const g = GRASS[(n * 3) | 0];
  if (x < 0 || y < 0 || x >= N || y >= N) return [g[0] * 0.62 + h * 0.06, g[1] * 0.66 + h * 0.08, g[2] * 0.6];
  const i = y * N + x;
  switch (map.kind[i]) {
    case C_LANE: return [0.62 + n * 0.06, 0.5 + n * 0.05, 0.33];
    case C_RIVER: return [0.36, 0.38, 0.3];
    case C_BASE: return [0.4 + n * 0.05, 0.39 + n * 0.04, 0.34];
    case C_CLEARING: return [0.42 + n * 0.05, 0.56, 0.28];
    case C_TALL: return [0.2 + n * 0.04, 0.4 + n * 0.05, 0.16];
  }
  // Forest floor: darker in the hollows, mossy-bright on the crests.
  if (map.blocked[i] === B_TREE) return [g[0] * 0.72 + h * 0.07, g[1] * 0.72 + h * 0.1, g[2] * 0.68];
  return g;
}

/**
 * Terrain mesh data: flat-shaded triangles (one normal per face) with vertex
 * colours blended from the cells around each vertex; sandy banks where the
 * ground dips towards the water.
 * @param {Heights} H
 */
export function terrainData(H) {
  const map = H.map, V = G + 1;
  const col = new Float32Array(V * V * 3);
  for (let y = 0; y <= G; y++) for (let x = 0; x <= G; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    const h = H.v[y * V + x];
    for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
      const cx = x + dx, cy = y + dy;
      if (cx < 0 || cy < 0 || cx >= G || cy >= G) continue;
      const c = cellColor(map, cx - MARGIN, cy - MARGIN, Math.max(0, h));
      r += c[0]; g += c[1]; b += c[2]; n++;
    }
    r /= n; g /= n; b /= n;
    if (h < -0.06) { const k = Math.min(1, (-0.06 - h) / 0.25); r += (0.66 - r) * k * 0.6; g += (0.6 - g) * k * 0.6; b += (0.42 - b) * k * 0.6; }
    if (h < WATER) { const k = Math.min(1, (WATER - h) / 0.3); r *= 1 - k * 0.35; g *= 1 - k * 0.2; b *= 1 - k * 0.05; }
    col.set([r, g, b], (y * V + x) * 3);
  }
  const positions = [], normals = [], colors = [], uvs = [];
  const P = (x, y) => [x - MARGIN, H.v[y * V + x], y - MARGIN];
  const gain = 1 / TEX_MEAN;
  // UVs into this quad's tile, inset a hair so tiles never bleed.
  let u0 = 0, qx = 0, qy = 0;
  const E = 0.002;
  const tri = (a, b, c, ia, ib, ic) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const [p, i] of [[a, ia], [b, ib], [c, ic]]) {
      positions.push(p[0], p[1], p[2]); normals.push(nx, ny, nz);
      colors.push(Math.min(1, col[i * 3] * gain), Math.min(1, col[i * 3 + 1] * gain), Math.min(1, col[i * 3 + 2] * gain), 1);
      const fu = Math.min(1 - E, Math.max(E, p[0] + MARGIN - qx)), fv = Math.min(1 - E, Math.max(E, p[2] + MARGIN - qy));
      uvs.push((u0 + fu) / TILES, fv);
    }
  };
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    const ia = y * V + x, ib = ia + 1, ic = ia + V, id = ic + 1;
    const a = P(x, y), b = P(x + 1, y), c = P(x, y + 1), d = P(x + 1, y + 1);
    u0 = tileOf(map, x - MARGIN, y - MARGIN); qx = x; qy = y;
    // Alternate the diagonal for a less regular low-poly look.
    if ((x + y) & 1) { tri(a, c, b, ia, ic, ib); tri(b, c, d, ib, ic, id); }
    else { tri(a, c, d, ia, ic, id); tri(a, d, b, ia, id, ib); }
  }
  return { positions, normals, colors, uvs };
}
