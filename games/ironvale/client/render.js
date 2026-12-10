// Ironvale rendering: isometric 2D with the library Batch2D. The sim is a
// top-down grid; here the ground plane is projected 2:1 isometric through a
// batch transform, so ground art (terrain, footprints, fog, shadows, rings) is
// drawn in flat tile space. Upright things (cliffs, crystals, buildings, unit
// sprites) are drawn in screen space, sorted back to front. Units are pixel-art
// creature sprites painted at load time (sprites.js); everything else is drawn
// from primitives. Positions are interpolated between sim ticks; fog of war is
// per tile, computed from the viewer's units.
import { T, UNITS, BLDS, SLOT_COLORS, RACES, SIEGE, RAIDER, FLYER, B_MAIN, B_SUPPLY, B_EXTRACT, B_PROD, B_TECH } from './defs.js';
import { K_UNIT, K_BLD, K_ORE, K_VENT } from './sim.js';
import { paintSheet, frameRect, CELL, ANCHOR_X, ANCHOR_Y, FRAMES } from './sprites.js';

/** Flat ground px per tile; also the screen px per tile edge scale at zoom 1. */
export const TS = 32;
/** Sprite pixels to screen px at zoom 1. */
const SPRITE_SCALE = 2;

const lerp = (a, b, t) => a + (b - a) * t;
const hash2 = (x, y) => { let h = Math.imul(x * 374761393 + y * 668265263, 1274126177); h ^= h >>> 13; return (h >>> 0) / 4294967296; };

// --- vision ---------------------------------------------------------------------------

/** Per-player visibility: vis (now), explored (ever), and remembered enemy buildings. */
export class Fog {
  constructor(W, H) {
    this.W = W; this.H = H;
    this.vis = new Uint8Array(W * H);
    this.explored = new Uint8Array(W * H);
    /** @type {Map<number, {id: number, type: number, owner: number, tx: number, ty: number, w: number, h: number, done: boolean}>} */
    this.ghosts = new Map();
    this.all = false;
  }

  /** Recompute from the entities of the viewing slots (all = observer full vision). */
  update(s, slots, all) {
    this.all = all;
    const { W, H, vis, explored } = this;
    vis.fill(0);
    if (all) { vis.fill(1); explored.fill(1); return; }
    for (const e of s.ents) {
      if (!e.alive || !slots.includes(e.owner) || e.inside) continue;
      const r = e.kind === K_UNIT ? UNITS[e.type].sight : (e.done ? BLDS[e.type].sight : 4);
      const cx = e.x / T, cy = e.y / T, r2 = r * r;
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.floor(cy + r)); y++) {
        for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.floor(cx + r)); x++) {
          const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
          if (dx * dx + dy * dy <= r2) { vis[y * W + x] = 1; explored[y * W + x] = 1; }
        }
      }
    }
    // Remember enemy structures we have seen; forget them once seen gone.
    for (const [id, g] of this.ghosts) {
      const e = s.ents[id];
      if ((!e || !e.alive) && this.rectVisible(g.tx, g.ty, g.w, g.h)) this.ghosts.delete(id);
    }
    for (const e of s.ents) {
      if (!e.alive || e.kind !== K_BLD || slots.includes(e.owner)) continue;
      if (this.rectVisible(e.tx, e.ty, e.w, e.h)) this.ghosts.set(e.id, { id: e.id, type: e.type, owner: e.owner, tx: e.tx, ty: e.ty, w: e.w, h: e.h, done: e.done });
    }
  }

  rectVisible(tx, ty, w, h) {
    for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) if (this.vis[y * this.W + x]) return true;
    return false;
  }

  /** Is entity e visible to the viewer? */
  sees(e) {
    if (this.all) return true;
    if (e.kind === K_BLD || e.kind === K_ORE || e.kind === K_VENT) return this.rectVisible(e.tx, e.ty, e.w, e.h) || (e.kind !== K_BLD && this.exploredRect(e));
    const x = (e.x / T) | 0, y = (e.y / T) | 0;
    return !!this.vis[y * this.W + x];
  }

  exploredRect(e) {
    for (let y = e.ty; y < e.ty + e.h; y++) for (let x = e.tx; x < e.tx + e.w; x++) if (this.explored[y * this.W + x]) return true;
    return false;
  }
}

// --- view ---------------------------------------------------------------------------------

/**
 * Isometric camera. A tile (tx, ty) sits at iso px ((tx - ty) * TS, (tx + ty) * TS / 2);
 * (x, y) is the screen's top-left in iso px at zoom 1. Flat ground space is tile * TS.
 */
export class View {
  constructor() { this.x = 0; this.y = 0; this.zoom = 1; this.w = 800; this.h = 600; }
  get ts() { return TS * this.zoom; }
  /** sub-units -> screen px (on the ground) */
  px(x, y) { return (((x - y) / T) * TS - this.x) * this.zoom; }
  py(x, y) { return (((x + y) / T) * TS * 0.5 - this.y) * this.zoom; }
  /** screen px -> sub-units on the ground plane */
  wx(sx, sy) { const a = (sx / this.zoom + this.x) / TS, b = ((sy / this.zoom + this.y) * 2) / TS; return ((a + b) / 2) * T; }
  wy(sx, sy) { const a = (sx / this.zoom + this.x) / TS, b = ((sy / this.zoom + this.y) * 2) / TS; return ((b - a) / 2) * T; }
  /** Put world point (x, y) at screen point (sx, sy). */
  anchor(x, y, sx, sy) { this.x = ((x - y) / T) * TS - sx / this.zoom; this.y = ((x + y) / T) * TS * 0.5 - sy / this.zoom; }
  centerOn(x, y, bottomPad = 0) { this.anchor(x, y, this.w / 2, (this.h - bottomPad) / 2); }
  /** Zoom about a screen point, keeping the ground under it fixed. */
  zoomAt(sx, sy, zoom) { const x = this.wx(sx, sy), y = this.wy(sx, sy); this.zoom = zoom; this.anchor(x, y, sx, sy); }
  /** Keep the centre of the view over the map. */
  clamp(W, H, bottomPad) {
    const sx = this.w / 2, sy = (this.h - bottomPad) / 2;
    const x = this.wx(sx, sy), y = this.wy(sx, sy);
    const cx = Math.max(0, Math.min(W * T, x)), cy = Math.max(0, Math.min(H * T, y));
    if (cx !== x || cy !== y) this.anchor(cx, cy, sx, sy);
  }
  /** Tile range covering the screen (with a margin for tall things). */
  tileRange(W, H, margin = 3) {
    const xs = [], ys = [];
    for (const [sx, sy] of [[0, 0], [this.w, 0], [0, this.h], [this.w, this.h]]) { xs.push(this.wx(sx, sy) / T); ys.push(this.wy(sx, sy) / T); }
    return {
      x0: Math.max(0, Math.floor(Math.min(...xs)) - margin), x1: Math.min(W - 1, Math.ceil(Math.max(...xs)) + margin),
      y0: Math.max(0, Math.floor(Math.min(...ys)) - margin), y1: Math.min(H - 1, Math.ceil(Math.max(...ys)) + margin),
    };
  }
  // Batch transforms: draw in flat ground px (tile * TS) and land on the iso screen.
  /** The ground plane, lifted h screen px (at zoom 1). */
  ground(b, h = 0) { const z = this.zoom; b.setTransform(z, z / 2, -z, z / 2, -this.x * z, (-this.y - h) * z); }
  /** A vertical wall along y = fy (flat px): draw rects in (flat x, height) space. */
  wallY(b, fy) { const z = this.zoom; b.setTransform(z, z / 2, 0, -z, (-fy - this.x) * z, (fy / 2 - this.y) * z); }
  /** A vertical wall along x = fx (flat px): draw rects in (flat y, height) space. */
  wallX(b, fx) { const z = this.zoom; b.setTransform(-z, z / 2, 0, -z, (fx - this.x) * z, (fx / 2 - this.y) * z); }
}

/** A "view" for drawing in flat ground px under View.ground(). */
export const FLAT = { sx: (x) => (x / T) * TS, sy: (y) => (y / T) * TS, ts: TS, zoom: 1 };

// --- palette ---------------------------------------------------------------------------------

const GROUND = ['#5b7a3f', '#62824a', '#577539', '#668748'];
const GROUND_DOT = '#7fa25c', GROUND_FLOWER = ['#f2e27a', '#f59ab5', '#ffffff'];
const ROCK_TOP = ['#8a8378', '#938b7f'], ROCK_S = '#6b655c', ROCK_E = '#544f48', ROCK_EDGE = '#a59d90';
const ROCK_H = 14; // cliff height, screen px at zoom 1

/** Darken a '#rrggbb' colour (for remembered things in the fog). */
const dimCache = new Map();
function dim(c, f = 0.5) {
  const k = c + f;
  let r = dimCache.get(k);
  if (!r) {
    const n = parseInt(c.slice(1, 7), 16);
    const ch = (v) => Math.round(v * f).toString(16).padStart(2, '0');
    r = '#' + ch(n >> 16) + ch((n >> 8) & 255) + ch(n & 255) + c.slice(7);
    dimCache.set(k, r);
  }
  return r;
}

// --- sprites -----------------------------------------------------------------------------------

/** Unit sprite sheets per team colour, created on first use. */
const sheets = new Map();
let spriteGL = null, SpriteTexture = null;
/** Give the renderer a GL context for sprite textures (call once at startup). */
export function initSprites(gl, Texture) { spriteGL = gl; SpriteTexture = Texture; }
function sheetFor(color) {
  let t = sheets.get(color);
  if (!t && spriteGL) { t = new SpriteTexture(spriteGL, paintSheet(color), { filter: 'nearest' }); sheets.set(color, t); }
  return t;
}

/**
 * Draw a unit sprite with its ground contact at (x, y).
 * @param {number} scale screen px per sprite px
 * @param {number} sdx screen-space facing x, @param {number} sdy screen-space facing y
 */
export function drawSprite(b, type, color, x, y, scale, sdx, sdy, col, alpha = 1) {
  const tex = sheetFor(color);
  if (!tex) return;
  const r = frameRect(type, sdy < -0.2, col);
  const flip = sdx < 0;
  const w = CELL * scale;
  const ox = flip ? x - (CELL - ANCHOR_X) * scale : x - ANCHOR_X * scale;
  b.image(tex, ox, y - ANCHOR_Y * scale, w, w, { ...r, flipX: flip, color: alpha < 1 ? [1, 1, 1, alpha] : undefined });
}

// --- world ------------------------------------------------------------------------------------

/**
 * Draw the battlefield.
 * @param {import('../lib/slop/index.js').Batch2D} b
 * @param {any} s sim state
 * @param {View} v
 * @param {{fog: Fog, slot: number, alpha: number, sel: Set<number>, angles: Map<number, number>, time: number, hover: number,
 *   overlay?: (b: any, F: typeof FLAT) => void}} o  overlay draws extra ground marks (flat px, under the fog)
 */
export function drawWorld(b, s, v, o) {
  const { fog } = o;
  const { x0, y0, x1, y1 } = v.tileRange(s.W, s.H);
  b.rect(0, 0, v.w, v.h, '#07090a');
  const inRange = (e) => !(e.tx > x1 + 1 || e.tx + e.w < x0 - 1 || e.ty > y1 + 1 || e.ty + e.h < y0 - 1);
  const pos = (e) => [lerp(e.px, e.x, o.alpha), lerp(e.py, e.y, o.alpha)];

  // 1. Ground plane.
  v.ground(b);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x * TS, py = y * TS, i = y * s.W + x;
      if (s.rock[i]) { b.rect(px, py, TS + 1.5, TS + 1.5, ROCK_E); continue; }
      const h = hash2(x, y);
      b.rect(px, py, TS + 1.5, TS + 1.5, GROUND[(h * 4) | 0]);
      if (h > 0.82) b.circle(px + TS * (0.2 + h * 0.5), py + TS * hash2(y, x), 2.2, GROUND_DOT);
      if (h > 0.965) b.circle(px + TS * 0.5, py + TS * 0.4, 2, GROUND_FLOWER[(hash2(x + 3, y) * 3) | 0]);
    }
  }
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_VENT || !inRange(e) || (!fog.all && !fog.exploredRect(e))) continue;
    drawVent(b, e, o.time);
  }
  // Building footprints: shadow, selection.
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_BLD || !inRange(e) || !fog.sees(e)) continue;
    const fx = e.tx * TS, fy = e.ty * TS, w = e.w * TS, h = e.h * TS;
    if (BLDS[e.type].race === 0) b.rect(fx - 2, fy - 2, w + 8, h + 8, '#00000040', 6);
    else b.circle(fx + w / 2 + 3, fy + h / 2 + 3, Math.min(w, h) / 2 + 2, '#00000040');
    if (o.sel.has(e.id)) b.rectOutline(fx - 3, fy - 3, w + 6, h + 6, '#7dff7d', 2.5, 4);
    else if (o.hover === e.id) b.rectOutline(fx - 3, fy - 3, w + 6, h + 6, '#ffffff77', 1.5, 4);
  }
  // Unit shadows and selection rings.
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_UNIT || e.inside || !fog.sees(e)) continue;
    const [x, y] = pos(e), d = UNITS[e.type], r = (d.radius / T) * TS;
    const fx = (x / T) * TS, fy = (y / T) * TS;
    if (fx < x0 * TS - 64 || fx > (x1 + 2) * TS || fy < y0 * TS - 64 || fy > (y1 + 2) * TS) continue;
    b.circle(fx, fy, r * (d.air ? 0.8 : 1), d.air ? '#00000038' : '#00000050');
    if (o.sel.has(e.id)) b.ring(fx, fy, r + 5, '#7dff7d', 2.5);
    else if (o.hover === e.id) b.ring(fx, fy, r + 5, '#ffffff77', 1.5);
  }
  if (o.overlay) o.overlay(b, FLAT);
  // Fog on the ground (upright things below are tinted or skipped themselves).
  if (!fog.all) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * s.W + x;
        if (fog.vis[i]) continue;
        b.rect(x * TS, y * TS, TS + 1.5, TS + 1.5, fog.explored[i] ? '#05080488' : '#020302');
      }
    }
  }
  b.resetTransform();

  // 2. Upright things, back to front by ground depth (tx + ty).
  /** @type {{d: number, k: number, e?: any, x?: number, y?: number, dim?: boolean}[]} */
  const items = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * s.W + x;
      if (!s.rock[i] || (!fog.all && !fog.explored[i])) continue;
      items.push({ d: x + y + 1, k: 0, x, y, dim: !fog.all && !fog.vis[i] });
    }
  }
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_ORE || !inRange(e)) continue;
    if (!fog.all && !fog.exploredRect(e)) continue;
    items.push({ d: e.tx + e.ty + 1, k: 1, e, dim: !fog.all && !fog.rectVisible(e.tx, e.ty, e.w, e.h) });
  }
  for (const g of fog.ghosts.values()) {
    if (fog.rectVisible(g.tx, g.ty, g.w, g.h) || !inRange(g)) continue;
    items.push({ d: g.tx + g.ty + (g.w + g.h) / 2, k: 2, e: { ...g, x: (g.tx + g.w / 2) * T, y: (g.ty + g.h / 2) * T, hp: 1, prog: 0, prod: [] }, dim: true });
  }
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_BLD || !inRange(e) || !fog.sees(e)) continue;
    items.push({ d: e.tx + e.ty + (e.w + e.h) / 2, k: 2, e });
  }
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_UNIT || e.inside || !fog.sees(e)) continue;
    const [x, y] = pos(e);
    const sx = v.px(x, y), sy = v.py(x, y);
    if (sx < -80 || sy < -40 || sx > v.w + 80 || sy > v.h + 120) continue;
    items.push({ d: (x + y) / T + (UNITS[e.type].air ? 1000 : 0), k: 3, e, x, y });
  }
  items.sort((a, c) => a.d - c.d || a.k - c.k);
  for (const it of items) {
    if (it.k === 0) drawRock(b, s, v, it.x, it.y, it.dim, fog);
    else if (it.k === 1) drawOre(b, v, it.e, it.dim);
    else if (it.k === 2) drawBuilding(b, v, it.e, o, !!it.dim);
    else drawUnit(b, v, it.e, it.x, it.y, o);
  }
  b.resetTransform();
}

/** A cliff block: top face plus the south and east walls where they face open ground. */
function drawRock(b, s, v, x, y, dimmed, fog) {
  const rock = (xx, yy) => xx < 0 || yy < 0 || xx >= s.W || yy >= s.H || s.rock[yy * s.W + xx];
  const c = (col) => (dimmed ? dim(col, 0.45) : col);
  const fx = x * TS, fy = y * TS;
  if (!rock(x, y + 1)) { v.wallY(b, fy + TS); b.rect(fx, 0, TS + 0.6, ROCK_H, c(ROCK_S)); b.rect(fx, 0, TS + 0.6, 2, c('#4a463f')); }
  if (!rock(x + 1, y)) { v.wallX(b, fx + TS); b.rect(fy, 0, TS + 0.6, ROCK_H, c(ROCK_E)); b.rect(fy, 0, TS + 0.6, 2, c('#3b3833')); }
  v.ground(b, ROCK_H);
  const h = hash2(x, y);
  b.rect(fx, fy, TS + 0.6, TS + 0.6, c(ROCK_TOP[(h * 2) | 0]));
  if (!rock(x, y + 1)) b.rect(fx, fy + TS - 3, TS + 0.6, 3, c(ROCK_EDGE));
  if (!rock(x + 1, y)) b.rect(fx + TS - 3, fy, 3, TS + 0.6, c(ROCK_EDGE));
  if (h > 0.7) b.circle(fx + TS * (0.3 + h * 0.3), fy + TS * 0.5, 4, c('#7a736a'));
  b.resetTransform();
  void fog;
}

/** Ore: a cluster of upright crystals. */
function drawOre(b, v, e, dimmed) {
  b.resetTransform();
  const z = v.zoom, cx = (e.tx + 0.5) * T, cy = (e.ty + 0.5) * T;
  const sx = v.px(cx, cy), sy = v.py(cx, cy);
  const f = Math.max(0.35, e.amount / 1500), h = hash2(e.tx, e.ty);
  const c = (col) => (dimmed ? dim(col, 0.5) : col);
  b.circle(sx, sy + 2 * z, 13 * z, '#00000040');
  const shards = [[-9, 0.65, '#3aa6e0'], [8, 0.75, '#3aa6e0'], [0, 1, '#5fd3ff'], [-3, 0.5, '#7ee0ff']];
  for (const [ox, k, col] of shards) {
    const w = 7 * z * Math.max(0.6, f), hh = (14 + h * 8) * z * k * f + 4 * z;
    const x = sx + ox * z * (0.6 + f * 0.4);
    b.rect(x - w / 2, sy - hh, w, hh + 2 * z, c(col), w * 0.45);
    b.rect(x - w / 2 + w * 0.2, sy - hh + 2 * z, w * 0.25, hh * 0.55, c('#d8f7ff'), w * 0.12);
  }
}

/** Flux vent: a glowing crater on the ground (flat px). */
function drawVent(b, e, time) {
  const px = e.tx * TS, py = e.ty * TS;
  b.rect(px + TS * 0.2, py + TS * 0.2, TS * 2.6, TS * 2.6, '#2b2330', TS * 1.1);
  b.rect(px + TS * 0.5, py + TS * 0.5, TS * 2, TS * 2, '#3f2f49', TS * 0.9);
  if (e.amount > 0) {
    const pulse = 0.5 + 0.5 * Math.sin(time * 2 + e.id);
    b.circle(px + TS * 1.5, py + TS * 1.5, TS * (0.55 + pulse * 0.1), '#b45cff');
    b.circle(px + TS * 1.5, py + TS * 1.5, TS * 0.3, '#f0c8ff');
  }
}

const teamColor = (owner) => SLOT_COLORS[owner] || '#cccccc';

/** Building heights (screen px at zoom 1) by role, per race. */
const HEIGHTS = [
  { [B_MAIN]: 48, [B_SUPPLY]: 22, [B_EXTRACT]: 18, [B_PROD]: 36, [B_TECH]: 42 },
  { [B_MAIN]: 44, [B_SUPPLY]: 22, [B_EXTRACT]: 18, [B_PROD]: 32, [B_TECH]: 38 },
];
export const buildingHeight = (type) => HEIGHTS[BLDS[type].race][BLDS[type].role];

/** Screen box of a building (footprint diamond plus its height), for picking. */
export function buildingBox(v, e) {
  const H = buildingHeight(e.type) * v.zoom;
  const l = v.px(e.tx * T, (e.ty + e.h) * T), r = v.px((e.tx + e.w) * T, e.ty * T);
  const top = v.py(e.tx * T, e.ty * T) - H, bot = v.py((e.tx + e.w) * T, (e.ty + e.h) * T);
  return { x0: l, x1: r, y0: top, y1: bot };
}

/** Draw a building (or a remembered ghost) as an isometric block. */
export function drawBuilding(b, v, e, o, ghost) {
  const d = BLDS[e.type];
  const forge = d.race === 0;
  const tc = teamColor(e.owner);
  const a = ghost ? '99' : 'ff';
  const fx = e.tx * TS, fy = e.ty * TS, w = e.w * TS, h = e.h * TS;
  const f = e.done ? 1 : Math.max(0.08, e.prog / d.time);
  const H = buildingHeight(e.type) * (e.done ? 1 : 0.25 + 0.75 * f);
  const c = (col) => (ghost ? dim(col, 0.55) : col);
  if (forge) {
    const wallS = c('#6d7480'), wallE = c('#4f555f'), trim = c('#a9b0bb'), stripe = c(tc);
    if (!e.done && !ghost) {
      // Scaffold: frame posts and a rising floor.
      for (const [wall, len, fixed] of [['Y', w, fy + h], ['X', h, fx + w]]) {
        if (wall === 'Y') v.wallY(b, fixed); else v.wallX(b, fixed);
        const base = wall === 'Y' ? fx : fy;
        b.rect(base, 0, len, H * f, wall === 'Y' ? wallS : wallE);
        for (let k = 0; k <= len / TS; k++) b.rect(base + Math.min(len - 3, k * TS), 0, 3, H, '#8a8f99');
        b.rect(base, H - 3, len, 3, '#8a8f99');
      }
      v.ground(b, H * f);
      b.rect(fx + 4, fy + 4, w - 8, h - 8, '#5b616d');
    } else {
      v.wallY(b, fy + h);
      b.rect(fx, 0, w, H, wallS + a);
      b.rect(fx, H - 4, w, 4, trim + a);
      b.rect(fx, H * 0.38, w, 4, stripe + a);
      if (d.role === B_PROD || d.role === B_MAIN) b.rect(fx + w * 0.35, 0, w * 0.3, H * 0.32, c('#2e3239') + a, 2);
      for (let k = 1; k < e.w; k++) b.rect(fx + k * TS - 1, 0, 2, H - 4, c('#5d636d') + a);
      v.wallX(b, fx + w);
      b.rect(fy, 0, h, H, wallE + a);
      b.rect(fy, H - 4, h, 4, c('#8b929c') + a);
      b.rect(fy, H * 0.38, h, 4, c(dim(tc, 0.75)) + a);
      for (let k = 0; k < e.h; k++) b.rect(fy + k * TS + TS * 0.3, H * 0.55, TS * 0.4, H * 0.18, c('#ffd98a') + a, 2);
      v.ground(b, H);
      drawForgeBuilding(b, d, fx, fy, w, h, TS, ghost ? dim(tc, 0.55) : tc, a, e, o);
    }
  } else {
    // Bloom: a dome built from stacked slices, the top art on its crown.
    const r = Math.min(w, h) / 2, cx = fx + w / 2, cy = fy + h / 2;
    const pulse = 1 + Math.sin((o.time || 0) * 1.5 + e.id) * 0.02;
    const N = 10;
    for (let k = 0; k <= N; k++) {
      const t = k / N;
      v.ground(b, H * t * (e.done || ghost ? 1 : f));
      const rr = r * Math.sqrt(1 - t * t * 0.75) * 0.96 * pulse * (e.done || ghost ? 1 : 0.5 + 0.5 * f);
      b.circle(cx, cy, rr, c(k < N / 2 ? '#3e2b47' : '#5a4166') + a);
    }
    const top = (e.done || ghost ? 1 : 0.5 + 0.5 * f) * 0.62 * pulse;
    v.ground(b, H * (e.done || ghost ? 1 : f) + 1);
    if (e.done || ghost) drawBloomBuilding(b, d, cx - (w * top) / 2, cy - (h * top) / 2, w * top, h * top, TS, ghost ? dim(tc, 0.55) : tc, a, e, o);
    else { b.circle(cx, cy, r * top * 0.8, '#8d6aa0'); b.circle(cx, cy, r * top * 0.35, tc); }
  }
  b.resetTransform();
  if (ghost) return;
  // Bars above the roof.
  const sx = v.px(e.x, e.y), top = v.py(e.tx * T, e.ty * T) - H * v.zoom;
  const bw = Math.min(70, e.w * 16) * v.zoom;
  const sel = o.sel.has(e.id);
  if (sel || e.hp < d.hp) hpBar(b, sx - bw / 2, top - 10, bw, e.hp / d.hp);
  if (!e.done) b.rect(sx - bw / 2, top - 4, bw * f, 3, '#ffd23f');
  else if (e.prod && e.prod.length && e.owner === o.slot) b.rect(sx - bw / 2, top - 4, bw * (e.pprog / UNITS[e.prod[0]].time), 3, '#4aa3ff');
}

function drawForgeBuilding(b, d, px, py, w, h, ts, tc, a, e, o) {
  const metal = '#7b828e' + a, dark = '#4d535d' + a, light = '#a9b0bb' + a, acc = '#e8a33d' + a;
  b.rect(px + 2, py + 2, w - 4, h - 4, dark, 4);
  b.rect(px + 5, py + 5, w - 10, h - 10, metal, 3);
  switch (d.role) {
    case B_MAIN:
      b.rect(px + w * 0.25, py + h * 0.25, w * 0.5, h * 0.5, light, 6);
      b.circle(px + w / 2, py + h / 2, ts * 0.55, dark);
      b.circle(px + w / 2, py + h / 2, ts * 0.35, tc + a);
      for (const [cx, cy] of [[0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]]) b.rect(px + w * cx - 5, py + h * cy - 5, 10, 10, acc, 2);
      break;
    case B_SUPPLY:
      b.rect(px + w * 0.2, py + h * 0.2, w * 0.6, h * 0.25, light, 3);
      b.rect(px + w * 0.2, py + h * 0.55, w * 0.6, h * 0.25, light, 3);
      b.rect(px + w * 0.42, py + h * 0.4, w * 0.16, h * 0.2, tc + a);
      break;
    case B_EXTRACT:
      b.circle(px + w / 2, py + h / 2, w * 0.32, dark);
      b.circle(px + w / 2, py + h / 2, w * 0.22, '#b45cff' + a);
      b.rect(px + w * 0.1, py + h * 0.1, w * 0.18, h * 0.18, tc + a, 3);
      b.rect(px + w * 0.72, py + h * 0.72, w * 0.18, h * 0.18, acc, 3);
      break;
    case B_PROD:
      b.rect(px + w * 0.15, py + h * 0.15, w * 0.7, h * 0.45, light, 4);
      b.rect(px + w * 0.35, py + h * 0.62, w * 0.3, h * 0.3, dark, 2);
      b.rect(px + w * 0.2, py + h * 0.22, w * 0.6, h * 0.08, tc + a);
      break;
    case B_TECH:
      b.rect(px + w * 0.15, py + h * 0.15, w * 0.3, h * 0.7, light, 4);
      b.circle(px + w * 0.68, py + h * 0.38, w * 0.18, dark);
      b.circle(px + w * 0.68, py + h * 0.38, w * 0.09, acc);
      b.rect(px + w * 0.52, py + h * 0.66, w * 0.33, h * 0.18, tc + a, 3);
      break;
  }
}

function drawBloomBuilding(b, d, px, py, w, h, ts, tc, a, e, o) {
  const flesh = '#6b4f7a' + a, dark = '#47324f' + a, light = '#9a77a8' + a, glow = '#7ed957' + a;
  const cx = px + w / 2, cy = py + h / 2, r = Math.min(w, h) / 2;
  const t = o.time || 0, pulse = 1 + Math.sin(t * 1.5 + e.id) * 0.02;
  b.circle(cx, cy, r * 0.95 * pulse, dark);
  b.circle(cx, cy, r * 0.82 * pulse, flesh);
  switch (d.role) {
    case B_MAIN:
      for (let k = 0; k < 5; k++) {
        const ang = k * 1.2566 + 0.3;
        b.circle(cx + Math.cos(ang) * r * 0.55, cy + Math.sin(ang) * r * 0.55, r * 0.2, light);
      }
      b.circle(cx, cy, r * 0.32, tc + a);
      b.circle(cx, cy, r * 0.16, glow);
      break;
    case B_SUPPLY:
      b.circle(cx, cy, r * 0.5, light);
      b.circle(cx, cy, r * 0.22, tc + a);
      break;
    case B_EXTRACT:
      b.circle(cx, cy, r * 0.55, '#3a2444' + a);
      b.circle(cx, cy, r * 0.32, '#b45cff' + a);
      b.circle(cx - r * 0.55, cy - r * 0.55, r * 0.18, tc + a);
      break;
    case B_PROD:
      for (const [ox, oy] of [[-0.35, -0.2], [0.35, -0.2], [0, 0.35]]) b.circle(cx + ox * r, cy + oy * r, r * 0.3, light);
      b.circle(cx, cy, r * 0.18, tc + a);
      break;
    case B_TECH:
      b.circle(cx, cy - r * 0.15, r * 0.45, light);
      b.circle(cx, cy - r * 0.15, r * 0.22, glow);
      b.circle(cx + r * 0.45, cy + r * 0.45, r * 0.2, tc + a);
      break;
  }
}

export function hpBar(b, x, y, w, f) {
  b.rect(x, y, w, 4, '#000000aa', 1);
  b.rect(x + 1, y + 1, Math.max(0, (w - 2) * f), 2, f > 0.6 ? '#5ee05e' : f > 0.3 ? '#ffd23f' : '#ff4f4f');
}

/** Height of a unit's body centre above the ground (screen px at zoom 1). */
export const unitLift = (type) => (UNITS[type].air ? 26 : 0);
/** Screen-space facing for a world-space angle. */
const screenDir = (ang) => { const c = Math.cos(ang), s = Math.sin(ang); return [c - s, (c + s) / 2]; };

/** Animation column for a unit right now. */
function unitFrame(e, t) {
  const d = UNITS[e.type];
  const since = d.cd - e.cd;
  if (e.shot >= 0 && e.cd > 0 && since < 10) return FRAMES.attack[since < 5 ? 0 : 1];
  const moving = e.x !== e.px || e.y !== e.py;
  if (moving || d.air) return FRAMES.walk[Math.floor(t * (d.air ? 10 : 8) + e.id) % 4];
  return FRAMES.idle[Math.floor(t * 2 + e.id * 0.37) % 2];
}

/** Draw a unit with its ground point at world (x, y). */
export function drawUnit(b, v, e, x, y, o) {
  b.resetTransform();
  const d = UNITS[e.type], z = v.zoom;
  const sx = v.px(x, y), sy = v.py(x, y) - unitLift(e.type) * z;
  const ang = o.angles.get(e.id) ?? (e.owner % 2 === 0 ? 0.8 : -2.3);
  const [dx, dy] = screenDir(ang);
  drawSprite(b, e.type, teamColor(e.owner), sx, sy, SPRITE_SCALE * z, dx, dy, unitFrame(e, o.time));
  if (e.carry > 0) {
    const cx = sx + (dx < 0 ? 9 : -9) * z, cy = sy - 16 * z;
    b.rect(cx - 3 * z, cy - 4 * z, 6 * z, 8 * z, e.carryFlux ? '#c47cff' : '#5fd3ff', 2 * z);
    b.rect(cx - 2 * z, cy - 3 * z, 2 * z, 4 * z, '#ffffffaa', 1);
  }
  if (o.sel.has(e.id) || e.hp < d.hp) { const w = 24 * z; hpBar(b, sx - w / 2, sy - 40 * z, w, e.hp / d.hp); }
}

/** A unit portrait (HUD buttons and panels): idle sprite facing the viewer, about 2r across. */
export function drawUnitBody(b, type, px, py, r, ang, tc, t) {
  void ang;
  const scale = Math.max(1, (r * 2.2) / 20);
  drawSprite(b, type, tc, px, py + 9 * scale, scale, 1, 1, FRAMES.idle[Math.floor(t * 2) % 2]);
}

// --- effects ---------------------------------------------------------------------------------

/** Short-lived visual effects driven by sim events. */
export class FX {
  constructor() { /** @type {any[]} */ this.list = []; }
  shot(s, ev) {
    const a = s.ents[ev.a], t = s.ents[ev.t];
    if (!a) return;
    const d = UNITS[a.type];
    const kind = d.role === SIEGE && d.race === 0 ? 'shell' : d.race === 1 && d.role === RAIDER ? 'spit' : d.range > 200 ? 'tracer' : d.role === FLYER && d.race === 1 ? 'bomb' : 'melee';
    const lift = unitLift(a.type) + 14, tlift = t && t.kind === K_UNIT ? unitLift(t.type) + 10 : 12;
    this.list.push({ kind, ax: a.x, ay: a.y, tx: ev.x, ty: ev.y, lift, tlift, t: 0, life: kind === 'shell' ? 0.7 : kind === 'spit' ? 0.35 : 0.12, splash: d.splash, race: d.race });
  }
  death(ev) {
    const big = ev.kind === K_BLD;
    this.list.push({ kind: 'boom', tx: ev.x, ty: ev.y, t: 0, life: big ? 1.0 : 0.5, big, lift: 0, tlift: big ? 20 : 8 });
  }
  update(dt) { for (const f of this.list) f.t += dt; this.list = this.list.filter((f) => f.t < f.life); }
  draw(b, v, fog) {
    const z = v.zoom;
    for (const f of this.list) {
      const k = f.t / f.life;
      if (!fog.all && !fog.vis[((f.ty / T) | 0) * fog.W + ((f.tx / T) | 0)]) continue;
      const tx = v.px(f.tx, f.ty), ty = v.py(f.tx, f.ty);
      const ax = f.ax !== undefined ? v.px(f.ax, f.ay) : tx, ay = f.ax !== undefined ? v.py(f.ax, f.ay) : ty;
      switch (f.kind) {
        case 'tracer': b.line(ax, ay - f.lift * z, tx, ty - f.tlift * z, '#fff2a8', 1.5 * z); b.circle(tx, ty - f.tlift * z, 3 * z, '#ffd23f'); break;
        case 'melee': b.ring(tx, ty - f.tlift * z, (4 + 8 * k) * z, '#ffffffaa', 2); break;
        case 'spit': {
          const x = lerp(ax, tx, k), y = lerp(ay - f.lift * z, ty - f.tlift * z, k);
          b.circle(x, y - Math.sin(k * Math.PI) * 14 * z, 4 * z, '#9cff57');
          break;
        }
        case 'shell': {
          if (k < 0.75) {
            const kk = k / 0.75;
            b.circle(lerp(ax, tx, kk), lerp(ay - f.lift * z, ty, kk) - Math.sin(kk * Math.PI) * 50 * z, 4 * z, '#2b2f36');
          } else {
            const kk = (k - 0.75) / 0.25, r = (f.splash / T) * TS * z * (0.5 + kk * 0.6);
            v.ground(b); b.circle((f.tx / T) * TS, (f.ty / T) * TS, r / z, [1.000, 0.667, 0.235, 0.6 * (1 - kk)]); b.resetTransform();
          }
          break;
        }
        case 'bomb': v.ground(b); b.circle((f.tx / T) * TS, (f.ty / T) * TS, (f.splash / T) * TS * (0.4 + k * 0.6), [0.494, 0.851, 0.341, 0.6 * (1 - k)]); b.resetTransform(); break;
        case 'boom': {
          const r = (f.big ? 50 : 16) * z * (0.4 + k), y = ty - f.tlift * z;
          b.circle(tx, y, r, [1.000, 0.549, 0.196, 0.7 * (1 - k)]);
          b.ring(tx, y, r * 1.2, [1.000, 0.902, 0.627, 0.8 * (1 - k)], 2);
          break;
        }
      }
    }
  }
}

// --- minimap ---------------------------------------------------------------------------------------

/** Minimap: terrain, resources, units (fogged), camera outline. Returns its rect. */
export class Minimap {
  constructor(gl, Texture) {
    this.canvas = document.createElement('canvas');
    this.ctx = /** @type {CanvasRenderingContext2D} */ (this.canvas.getContext('2d'));
    this.tex = null;
    this.Texture = Texture;
    this.gl = gl;
    this.frame = 0;
  }

  /** Redraw the minimap texture (call every few frames). */
  refresh(s, fog) {
    const W = s.W, H = s.H, c = this.canvas, g = this.ctx;
    if (c.width !== W) { c.width = W; c.height = H; }
    const img = g.createImageData(W, H);
    const px = img.data;
    const put = (i, r, gg, bb) => { px[i * 4] = r; px[i * 4 + 1] = gg; px[i * 4 + 2] = bb; px[i * 4 + 3] = 255; };
    for (let i = 0; i < W * H; i++) {
      if (!fog.explored[i]) { put(i, 6, 8, 6); continue; }
      if (s.rock[i]) put(i, 120, 114, 104); else put(i, 82, 112, 60);
    }
    for (const e of s.ents) {
      if (!e.alive) continue;
      if (e.kind === K_ORE && fog.explored[e.ty * W + e.tx]) put(e.ty * W + e.tx, 95, 211, 255);
      if (e.kind === K_VENT && fog.exploredRect(e)) for (let y = e.ty; y < e.ty + 3; y++) for (let x = e.tx; x < e.tx + 3; x++) put(y * W + x, 180, 92, 255);
    }
    const col = (o) => { const h = (SLOT_COLORS[o] || '#cccccc').slice(1); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; };
    for (const g2 of fog.ghosts.values()) {
      if (fog.rectVisible(g2.tx, g2.ty, g2.w, g2.h)) continue;
      const [r, gg, bb] = col(g2.owner);
      for (let y = g2.ty; y < g2.ty + g2.h; y++) for (let x = g2.tx; x < g2.tx + g2.w; x++) put(y * W + x, r >> 1, gg >> 1, bb >> 1);
    }
    for (const e of s.ents) {
      if (!e.alive || e.owner < 0 || e.inside || (e.kind !== K_UNIT && e.kind !== K_BLD)) continue;
      if (!fog.sees(e)) continue;
      const [r, gg, bb] = col(e.owner);
      if (e.kind === K_BLD) for (let y = e.ty; y < e.ty + e.h; y++) for (let x = e.tx; x < e.tx + e.w; x++) put(y * W + x, r, gg, bb);
      else put(((e.y / T) | 0) * W + ((e.x / T) | 0), Math.min(255, r + 60), Math.min(255, gg + 60), Math.min(255, bb + 60));
    }
    for (let i = 0; i < W * H; i++) if (fog.explored[i] && !fog.vis[i]) { px[i * 4] >>= 1; px[i * 4 + 1] >>= 1; px[i * 4 + 2] >>= 1; }
    g.putImageData(img, 0, 0);
    if (!this.tex) this.tex = new this.Texture(this.gl, c, { filter: 'nearest' });
    else this.tex.update(c);
  }

  /** Draw at (x, y) size×size; the camera shows as the ground quad the screen covers. */
  draw(b, s, v, x, y, size, pings, time, bottomPad = 0) {
    b.rect(x - 3, y - 3, size + 6, size + 6, '#1a1f17');
    if (this.tex) b.image(this.tex, x, y, size, size);
    const k = size / (s.W * T), kh = size / (s.H * T);
    const pts = [[0, 0], [v.w, 0], [v.w, v.h - bottomPad], [0, v.h - bottomPad]].map(([sx, sy]) => [x + v.wx(sx, sy) * k, y + v.wy(sx, sy) * kh]);
    b.pushClip(x, y, size, size);
    for (let i = 0; i < 4; i++) { const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % 4]; b.line(ax, ay, bx, by, '#ffffffcc', 1); }
    b.popClip();
    for (const p of pings) {
      const a = 1 - (time - p.t) / 3;
      if (a <= 0) continue;
      b.ring(x + p.x * k, y + p.y * kh, 4 + (1 - a) * 14, [1.000, 0.314, 0.235, a], 2);
    }
  }
}

export { RACES };
