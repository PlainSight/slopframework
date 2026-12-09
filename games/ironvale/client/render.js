// Ironvale rendering: top-down 2D with the library Batch2D. Everything is
// drawn from primitives (no image assets). Positions are interpolated between
// sim ticks; fog of war is per tile, computed from the viewer's units.
import { T, UNITS, BLDS, SLOT_COLORS, RACES, WORKER, BASIC, RAIDER, SIEGE, FLYER, B_MAIN, B_SUPPLY, B_EXTRACT, B_PROD, B_TECH } from './defs.js';
import { K_UNIT, K_BLD, K_ORE, K_VENT, O_GATHER } from './sim.js';

export const TS = 32; // screen px per tile at zoom 1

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

/** Camera: world px = tile * TS * zoom; (x, y) is the screen's top-left in world px at zoom 1. */
export class View {
  constructor() { this.x = 0; this.y = 0; this.zoom = 1; this.w = 800; this.h = 600; }
  get ts() { return TS * this.zoom; }
  /** sub-units -> screen px */
  sx(x) { return (x / T) * this.ts - this.x * this.zoom; }
  sy(y) { return (y / T) * this.ts - this.y * this.zoom; }
  /** screen px -> sub-units */
  wx(px) { return ((px + this.x * this.zoom) / this.ts) * T; }
  wy(py) { return ((py + this.y * this.zoom) / this.ts) * T; }
  centerOn(x, y) { this.x = (x / T) * TS - this.w / 2 / this.zoom; this.y = (y / T) * TS - this.h / 2 / this.zoom; }
  clamp(W, H, bottomPad) {
    const maxX = W * TS - this.w / this.zoom, maxY = H * TS - (this.h - bottomPad) / this.zoom;
    this.x = Math.max(-40, Math.min(maxX + 40, this.x));
    this.y = Math.max(-40, Math.min(maxY + 40, this.y));
  }
}

// --- palette ---------------------------------------------------------------------------------

const GROUND = ['#4b5d3a', '#506340', '#475836', '#53653f'];
const ROCK = '#5d5a55', ROCK_HI = '#77736b', ROCK_LO = '#3e3c39';

// --- world ------------------------------------------------------------------------------------

/**
 * Draw the battlefield.
 * @param {import('../lib/slop/index.js').Batch2D} b
 * @param {any} s sim state
 * @param {View} v
 * @param {{fog: Fog, slot: number, alpha: number, sel: Set<number>, angles: Map<number, number>, time: number, hover: number}} o
 */
export function drawWorld(b, s, v, o) {
  const ts = v.ts;
  const x0 = Math.max(0, Math.floor(v.wx(0) / T)), y0 = Math.max(0, Math.floor(v.wy(0) / T));
  const x1 = Math.min(s.W - 1, Math.floor(v.wx(v.w) / T)), y1 = Math.min(s.H - 1, Math.floor(v.wy(v.h) / T));
  b.rect(0, 0, v.w, v.h, '#0b0f0a');
  // Ground and rock.
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = v.sx(x * T), py = v.sy(y * T);
      if (s.rock[y * s.W + x]) {
        b.rect(px, py, ts + 0.5, ts + 0.5, ROCK);
      } else {
        const h = hash2(x, y);
        b.rect(px, py, ts + 0.5, ts + 0.5, GROUND[(h * 4) | 0]);
        if (h > 0.86) b.circle(px + ts * (0.2 + h * 0.5), py + ts * hash2(y, x), ts * 0.06, '#6a7f4f');
      }
    }
  }
  // Rock relief: lit top edges, shaded bottoms.
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!s.rock[y * s.W + x]) continue;
      const px = v.sx(x * T), py = v.sy(y * T);
      if (y === 0 || !s.rock[(y - 1) * s.W + x]) b.rect(px, py, ts, ts * 0.22, ROCK_HI);
      if (y === s.H - 1 || !s.rock[(y + 1) * s.W + x]) b.rect(px, py + ts * 0.8, ts, ts * 0.2, ROCK_LO);
      if (hash2(x + 7, y) > 0.7) b.circle(px + ts * 0.5, py + ts * 0.5, ts * 0.18, ROCK_LO);
    }
  }
  const { fog } = o;
  // Resources (visible once explored).
  for (const e of s.ents) {
    if (!e.alive || (e.kind !== K_ORE && e.kind !== K_VENT)) continue;
    if (e.tx > x1 + 1 || e.tx + e.w < x0 - 1 || e.ty > y1 + 1 || e.ty + e.h < y0 - 1) continue;
    if (!fog.all && !fog.exploredRect(e)) continue;
    if (e.kind === K_ORE) drawOre(b, v, e);
    else drawVent(b, v, e, o.time);
  }
  // Remembered enemy buildings in the fog.
  for (const g of fog.ghosts.values()) {
    if (fog.rectVisible(g.tx, g.ty, g.w, g.h)) continue;
    drawBuilding(b, v, { ...g, x: (g.tx + g.w / 2) * T, y: (g.ty + g.h / 2) * T, hp: 1, prog: 0, prod: [] }, o, true);
  }
  // Buildings.
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_BLD) continue;
    if (e.tx > x1 + 1 || e.tx + e.w < x0 - 1 || e.ty > y1 + 1 || e.ty + e.h < y0 - 1) continue;
    if (!fog.sees(e)) continue;
    drawBuilding(b, v, e, o, false);
  }
  // Ground units, then air units (with shadows).
  for (const air of [false, true]) {
    for (const e of s.ents) {
      if (!e.alive || e.kind !== K_UNIT || e.inside || UNITS[e.type].air !== air) continue;
      const x = lerp(e.px, e.x, o.alpha), y = lerp(e.py, e.y, o.alpha);
      const px = v.sx(x), py = v.sy(y);
      if (px < -60 || py < -60 || px > v.w + 60 || py > v.h + 60) continue;
      if (!fog.sees(e)) continue;
      drawUnit(b, v, e, px, py, o);
    }
  }
}

function drawOre(b, v, e) {
  const ts = v.ts, px = v.sx(e.tx * T), py = v.sy(e.ty * T);
  const f = Math.max(0.35, e.amount / 1500);
  const h = hash2(e.tx, e.ty);
  b.circle(px + ts / 2, py + ts * 0.62, ts * 0.42, '#00000040');
  for (let k = 0; k < 3; k++) {
    const cx = px + ts * (0.3 + 0.2 * k), cy = py + ts * (0.55 - (k === 1 ? 0.12 : 0));
    const w = ts * 0.22 * f, hh = ts * (0.5 + h * 0.2) * f;
    b.rect(cx - w / 2, cy - hh / 2, w, hh, k === 1 ? '#5fd3ff' : '#3aa6e0', w * 0.3);
    b.rect(cx - w / 2 + w * 0.15, cy - hh / 2 + 2, w * 0.25, hh * 0.6, '#c9f4ff', w * 0.1);
  }
}

function drawVent(b, v, e, time) {
  const ts = v.ts, px = v.sx(e.tx * T), py = v.sy(e.ty * T);
  b.rect(px + ts * 0.2, py + ts * 0.2, ts * 2.6, ts * 2.6, '#2b2330', ts * 0.8);
  b.rect(px + ts * 0.5, py + ts * 0.5, ts * 2, ts * 2, '#3f2f49', ts * 0.6);
  if (e.amount > 0) {
    const pulse = 0.5 + 0.5 * Math.sin(time * 2 + e.id);
    b.circle(px + ts * 1.5, py + ts * 1.5, ts * (0.55 + pulse * 0.1), '#b45cff');
    b.circle(px + ts * 1.5, py + ts * 1.5, ts * 0.3, '#f0c8ff');
  }
}

const teamColor = (owner) => SLOT_COLORS[owner] || '#cccccc';

/** Draw a building (or a remembered ghost). */
export function drawBuilding(b, v, e, o, ghost) {
  const d = BLDS[e.type];
  const ts = v.ts, px = v.sx(e.tx * T), py = v.sy(e.ty * T), w = e.w * ts, h = e.h * ts;
  const tc = teamColor(e.owner);
  const forge = d.race === 0;
  const a = ghost ? '88' : 'ff';
  const sel = o.sel.has(e.id);
  if (!ghost) b.rect(px + 3, py + 5, w, h, '#00000055', forge ? 4 : w * 0.4);
  if (!e.done && !ghost) {
    // Under construction: scaffold / growing pod.
    const f = e.prog / d.time;
    if (forge) {
      b.rectOutline(px + 2, py + 2, w - 4, h - 4, '#8a8f99', 2);
      for (let k = 1; k < e.w; k++) b.line(px + k * ts, py + 2, px + k * ts, py + h - 2, '#6a6f79', 1);
      b.rect(px + 4, py + h - 4 - (h - 8) * f, w - 8, (h - 8) * f, '#5b616d');
    } else {
      b.circle(px + w / 2, py + h / 2, Math.min(w, h) * (0.2 + 0.28 * f), '#6b4f7a');
      b.circle(px + w / 2, py + h / 2, Math.min(w, h) * (0.12 + 0.2 * f), '#8d6aa0');
    }
    b.rect(px + 4, py + h - 6, (w - 8) * f, 3, '#ffd23f');
  } else if (forge) drawForgeBuilding(b, d, px, py, w, h, ts, tc, a, e, o);
  else drawBloomBuilding(b, d, px, py, w, h, ts, tc, a, e, o);
  if (sel) b.rectOutline(px - 2, py - 2, w + 4, h + 4, '#7dff7d', 2, forge ? 4 : w * 0.3);
  else if (o.hover === e.id) b.rectOutline(px - 2, py - 2, w + 4, h + 4, '#ffffff66', 1, forge ? 4 : w * 0.3);
  if (!ghost && (sel || e.hp < d.hp)) hpBar(b, px + 4, py - 7, w - 8, e.hp / d.hp);
  if (!ghost && e.prod && e.prod.length && e.owner === o.slot) b.rect(px + 4, py + h + 2, (w - 8) * (e.pprog / UNITS[e.prod[0]].time), 3, '#4aa3ff');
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

/** Draw a unit at screen (px, py). */
export function drawUnit(b, v, e, px, py, o) {
  const d = UNITS[e.type];
  const zs = v.ts / TS;
  const r = (d.radius / T) * v.ts;
  const ang = o.angles.get(e.id) ?? (e.owner === 0 ? 0.8 : -2.3);
  const tc = teamColor(e.owner);
  const sel = o.sel.has(e.id);
  const lift = d.air ? 14 * zs : 0;
  if (d.air) b.circle(px + 4 * zs, py + 6 * zs, r * 0.8, '#00000050');
  else b.circle(px + 2 * zs, py + 3 * zs, r, '#00000045');
  if (sel) b.ring(px, py, r + 4 * zs, '#7dff7d', 2);
  else if (o.hover === e.id) b.ring(px, py, r + 4 * zs, '#ffffff66', 1);
  drawUnitBody(b, e.type, px, py - lift, r, ang, tc, o.time + e.id, e.carry > 0 ? (e.carryFlux ? '#c47cff' : '#5fd3ff') : null);
  if (sel || e.hp < d.hp) hpBar(b, px - r, py - lift - r - 8 * zs, r * 2, e.hp / d.hp);
}

/** The body of a unit type (also used for portraits). */
export function drawUnitBody(b, type, px, py, r, ang, tc, t, carry = null) {
  const d = UNITS[type];
  const c = Math.cos(ang), s = Math.sin(ang);
  const fx = (f, side = 0) => px + c * r * f - s * r * side;
  const fy = (f, side = 0) => py + s * r * f + c * r * side;
  if (d.race === 0) {
    const metal = '#8c939f', dark = '#4d535d';
    switch (d.role) {
      case WORKER:
        b.circle(px, py, r, dark); b.circle(px, py, r * 0.78, metal);
        b.line(fx(0.2, 0.5), fy(0.2, 0.5), fx(1.15, 0.5), fy(1.15, 0.5), '#e8a33d', r * 0.3);
        b.circle(px, py, r * 0.38, tc);
        break;
      case BASIC:
        b.circle(px, py, r, dark); b.circle(px, py, r * 0.8, tc);
        b.line(fx(0.1, 0.35), fy(0.1, 0.35), fx(1.35, 0.35), fy(1.35, 0.35), '#2b2f36', r * 0.28);
        b.circle(fx(-0.1), fy(-0.1), r * 0.42, metal);
        break;
      case RAIDER:
        b.line(fx(-1.1), fy(-1.1), fx(1.1), fy(1.1), dark, r * 1.1);
        b.line(fx(-0.9), fy(-0.9), fx(0.9), fy(0.9), tc, r * 0.7);
        b.circle(fx(0.15), fy(0.15), r * 0.35, metal);
        b.line(fx(0.5, 0.45), fy(0.5, 0.45), fx(1.6, 0.45), fy(1.6, 0.45), '#9fe8ff', r * 0.16);
        break;
      case SIEGE:
        b.rect(px - r, py - r, r * 2, r * 2, dark, r * 0.3);
        b.rect(px - r * 0.75, py - r * 0.75, r * 1.5, r * 1.5, tc, r * 0.25);
        b.line(fx(0), fy(0), fx(1.4), fy(1.4), '#2b2f36', r * 0.42);
        b.circle(px, py, r * 0.4, metal);
        break;
      case FLYER:
        b.line(fx(-0.2, -1.1), fy(-0.2, -1.1), fx(-0.2, 1.1), fy(-0.2, 1.1), dark, r * 0.5);
        b.line(fx(-1), fy(-1), fx(1.1), fy(1.1), metal, r * 0.75);
        b.circle(fx(0.3), fy(0.3), r * 0.4, tc);
        for (const side of [-1, 1]) b.circle(fx(-0.2, side * 1.1), fy(-0.2, side * 1.1), r * (0.3 + 0.08 * Math.sin(t * 30)), '#ffffff55');
        break;
    }
  } else {
    const flesh = '#7c5a8a', dark = '#4c3556', light = '#a888b5';
    const wob = 1 + Math.sin(t * 6) * 0.04;
    switch (d.role) {
      case WORKER:
        b.circle(px, py, r * wob, dark); b.circle(px, py, r * 0.8 * wob, flesh);
        b.circle(fx(0.45), fy(0.45), r * 0.35, light);
        b.circle(fx(-0.3), fy(-0.3), r * 0.3, tc);
        break;
      case BASIC:
        for (const side of [-0.7, 0.7]) b.line(fx(0.2, side), fy(0.2, side), fx(1.2, side * 0.6), fy(1.2, side * 0.6), '#d9c9a3', r * 0.18);
        b.circle(px, py, r * wob, dark); b.circle(px, py, r * 0.78 * wob, tc);
        b.circle(fx(0.35), fy(0.35), r * 0.34, light);
        break;
      case RAIDER:
        b.circle(fx(-0.35), fy(-0.35), r * 0.75 * wob, '#5aa83c');
        b.circle(px, py, r * 0.8, dark); b.circle(px, py, r * 0.62, tc);
        b.circle(fx(0.6), fy(0.6), r * 0.3, light);
        break;
      case SIEGE:
        b.circle(px, py, r * wob, dark); b.circle(px, py, r * 0.85 * wob, flesh);
        for (const side of [-0.75, 0.75]) b.circle(fx(0.55, side), fy(0.55, side), r * 0.32, light);
        b.circle(fx(-0.15), fy(-0.15), r * 0.45, tc);
        break;
      case FLYER:
        b.circle(px, py, r * 1.05 * wob, '#7ed95733');
        b.circle(px, py, r * 0.85 * wob, dark); b.circle(px, py, r * 0.65 * wob, flesh);
        b.circle(px, py, r * 0.35, tc);
        for (let k = 0; k < 4; k++) { const a2 = k * 1.57 + t; b.circle(px + Math.cos(a2) * r * 0.9, py + Math.sin(a2) * r * 0.9, r * 0.16, '#7ed957'); }
        break;
    }
  }
  if (carry) b.circle(fx(-0.75), fy(-0.75), r * 0.32, carry);
}

// --- effects ---------------------------------------------------------------------------------

/** Short-lived visual effects driven by sim events. */
export class FX {
  constructor() { /** @type {any[]} */ this.list = []; }
  shot(s, ev) {
    const a = s.ents[ev.a], t = s.ents[ev.t];
    if (!a) return;
    if (a.kind === K_BLD) { // structure turret
      this.list.push({ kind: 'tracer', ax: a.x, ay: a.y - 20 * T / TS, tx: ev.x, ty: ev.y, t: 0, life: 0.12, splash: 0, race: 0 });
      return;
    }
    const d = UNITS[a.type];
    const kind = d.role === SIEGE && d.race === 0 ? 'shell' : d.race === 1 && d.role === RAIDER ? 'spit' : d.range > 200 ? 'tracer' : d.role === FLYER && d.race === 1 ? 'bomb' : 'melee';
    this.list.push({ kind, ax: a.x, ay: a.y - (d.air ? 14 * T / TS : 0), tx: ev.x, ty: ev.y, t: 0, life: kind === 'shell' ? 0.7 : kind === 'spit' ? 0.35 : 0.12, splash: d.splash, race: d.race });
    void t;
  }
  death(ev) {
    const big = ev.kind === K_BLD;
    this.list.push({ kind: 'boom', tx: ev.x, ty: ev.y, t: 0, life: big ? 1.0 : 0.5, big });
  }
  update(dt) { for (const f of this.list) f.t += dt; this.list = this.list.filter((f) => f.t < f.life); }
  draw(b, v, fog) {
    for (const f of this.list) {
      const k = f.t / f.life;
      if (!fog.all && !fog.vis[((f.ty / T) | 0) * fog.W + ((f.tx / T) | 0)]) continue;
      const zs = v.ts / TS;
      switch (f.kind) {
        case 'tracer': b.line(v.sx(f.ax), v.sy(f.ay), v.sx(f.tx), v.sy(f.ty), '#fff2a8', 1.5 * zs); b.circle(v.sx(f.tx), v.sy(f.ty), 3 * zs, '#ffd23f'); break;
        case 'melee': b.ring(v.sx(f.tx), v.sy(f.ty), (4 + 8 * k) * zs, '#ffffffaa', 2); break;
        case 'spit': {
          const x = lerp(f.ax, f.tx, k), y = lerp(f.ay, f.ty, k);
          b.circle(v.sx(x), v.sy(y) - Math.sin(k * Math.PI) * 12 * zs, 4 * zs, '#9cff57');
          break;
        }
        case 'shell': {
          if (k < 0.75) {
            const kk = k / 0.75, x = lerp(f.ax, f.tx, kk), y = lerp(f.ay, f.ty, kk);
            b.circle(v.sx(x), v.sy(y) - Math.sin(kk * Math.PI) * 40 * zs, 4 * zs, '#2b2f36');
          } else {
            const kk = (k - 0.75) / 0.25;
            b.circle(v.sx(f.tx), v.sy(f.ty), (f.splash / T) * v.ts * (0.5 + kk * 0.6), [1.000, 0.667, 0.235, 0.6 * (1 - kk)]);
          }
          break;
        }
        case 'bomb': b.circle(v.sx(f.tx), v.sy(f.ty), (f.splash / T) * v.ts * (0.4 + k * 0.6), [0.494, 0.851, 0.341, 0.6 * (1 - k)]); break;
        case 'boom': {
          const r = (f.big ? 50 : 16) * zs * (0.4 + k);
          b.circle(v.sx(f.tx), v.sy(f.ty), r, [1.000, 0.549, 0.196, 0.7 * (1 - k)]);
          b.ring(v.sx(f.tx), v.sy(f.ty), r * 1.2, [1.000, 0.902, 0.627, 0.8 * (1 - k)], 2);
          break;
        }
      }
    }
  }
}

// --- fog overlay + minimap ---------------------------------------------------------------------

export function drawFog(b, s, v, fog) {
  if (fog.all) return;
  const ts = v.ts;
  const x0 = Math.max(0, Math.floor(v.wx(0) / T)), y0 = Math.max(0, Math.floor(v.wy(0) / T));
  const x1 = Math.min(s.W - 1, Math.floor(v.wx(v.w) / T)), y1 = Math.min(s.H - 1, Math.floor(v.wy(v.h) / T));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * s.W + x;
      if (fog.vis[i]) continue;
      b.rect(v.sx(x * T), v.sy(y * T), ts + 0.5, ts + 0.5, fog.explored[i] ? '#05080480' : '#020302f2');
    }
  }
}

/** Minimap: terrain, resources, units (fogged), camera box. Returns its rect. */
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
      if (s.rock[i]) put(i, 92, 88, 82); else put(i, 72, 92, 56);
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

  draw(b, s, v, x, y, size, pings, time) {
    b.rect(x - 3, y - 3, size + 6, size + 6, '#1a1f17');
    if (this.tex) b.image(this.tex, x, y, size, size);
    const k = size / s.W;
    const cx = x + (v.x / TS) * k, cy = y + (v.y / TS) * k;
    const cw = (v.w / v.zoom / TS) * k, ch = (v.h / v.zoom / TS) * k;
    b.rectOutline(Math.max(x, cx), Math.max(y, cy), Math.min(cw, size), Math.min(ch, size), '#ffffffcc', 1);
    for (const p of pings) {
      const a = 1 - (time - p.t) / 3;
      if (a <= 0) continue;
      b.ring(x + (p.x / T) * k, y + (p.y / T) * k, 4 + (1 - a) * 14, [1.000, 0.314, 0.235, a], 2);
    }
  }
}

export { RACES };
