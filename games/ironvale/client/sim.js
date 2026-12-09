// Ironvale deterministic simulation (lockstep). Integer math only: positions
// in sub-tiles (T = 256 per tile), Math.trunc for division, Math.sqrt only on
// integers (IEEE-exact), no trig. Every client runs this on the same command
// stream; the server never does.
import {
  T, UNITS, BLDS, SUPPLY_CAP, WORKER, B_EXTRACT, mainOf, workerOf,
  ORE_PER_NODE, ORE_PER_TRIP, ORE_MINE_TICKS, FLUX_PER_VENT, FLUX_PER_TRIP, FLUX_MINE_TICKS,
  START_ORE, START_WORKERS, REGEN_TICKS, TICKS_PER_TURN,
} from './defs.js';
import { generateMap, basesFor, rng } from './map.js';
import { decodeCmd, C } from './cmd.js';

export const K_UNIT = 0, K_BLD = 1, K_ORE = 2, K_VENT = 3;
export const O_IDLE = 0, O_MOVE = 1, O_AMOVE = 2, O_ATTACK = 3, O_HOLD = 4, O_GATHER = 5, O_BUILD = 6, O_CONSTRUCT = 7;
// Gather phases.
const G_TO_RES = 0, G_MINING = 1, G_TO_DROP = 2;

const INF = 0x3fffffff;
const CELL = 4; // spatial hash cell in tiles

const div = (a, b) => Math.trunc(a / b);
const isqrt = (n) => Math.floor(Math.sqrt(n));
const imin = (a, b) => (a < b ? a : b);
const imax = (a, b) => (a > b ? a : b);

/**
 * @typedef {{id: number, kind: number, type: number, owner: number, x: number, y: number, px: number, py: number,
 *   hp: number, alive: boolean, order: any, queue: any[], tgt: number, cd: number, carry: number, carryFlux: boolean,
 *   inside: boolean, shot: number, stuck: number, regen: number,
 *   tx: number, ty: number, w: number, h: number, done: boolean, prog: number, hpAcc: number,
 *   prod: number[], pprog: number, rally: any, amount: number, busy: number, vent: number, builder: number}} Ent
 */

/** Create the initial state. params: {seed, races: [r0, r1]} */
export function init(params, slots) {
  const seed = (params && params.seed) >>> 0;
  const races = (params && params.races) || [0, 0];
  const n = Math.max(2, Math.min(4, slots ? slots.length : (params && params.races ? params.races.length : 2)));
  // Teams: params.teams[p] (2v2: [0, 1, 0, 1]); by default every player is on their own (FFA).
  const teams = [];
  for (let p = 0; p < n; p++) teams.push(params && params.teams && params.teams[p] >= 0 ? params.teams[p] | 0 : p);
  const bases = basesFor(n);
  const map = generateMap(seed, bases);
  const startOf = assignStarts(seed, n, bases, teams);
  const W = map.W, H = map.H;
  const s = {
    tick: 0, W, H, seed,
    rock: map.rock,
    /** tile -> blocking entity id, -2 rock, -1 free */
    occ: new Int32Array(W * H).fill(-1),
    /** @type {Ent[]} */
    ents: [],
    players: [],
    winner: -1,
    over: false,
    fieldVer: 0,
    /** per-tick events for the client: {k, ...} */
    events: [],
    starts: map.starts,
    sites: map.sites,
  };
  for (let i = 0; i < W * H; i++) if (map.rock[i]) s.occ[i] = -2;
  for (const [x, y] of map.ore) {
    const e = newEnt(s, K_ORE, 0, -1, x * T + T / 2, y * T + T / 2);
    e.tx = x; e.ty = y; e.w = 1; e.h = 1; e.amount = ORE_PER_NODE;
    s.occ[y * W + x] = e.id;
  }
  for (const [x, y] of map.vents) {
    const e = newEnt(s, K_VENT, 0, -1, x * T + T * 3 / 2, y * T + T * 3 / 2);
    e.tx = x; e.ty = y; e.w = 3; e.h = 3; e.amount = FLUX_PER_VENT;
  }
  for (let p = 0; p < n; p++) {
    const race = races[p] === 1 ? 1 : 0;
    s.players.push({ race, team: teams[p], ore: START_ORE, flux: 0, used: 0, cap: 0, alive: true, mined: 0, lost: 0, killed: 0, outAt: -1 });
    const [hx, hy] = map.starts[startOf[p]];
    const hq = placeBuilding(s, p, mainOf(race), hx, hy, true);
    for (let k = 0; k < START_WORKERS; k++) spawnUnit(s, workerOf(race), p, hq);
  }
  return s;
}

/**
 * Which start each player gets. Two bases: slot order. Four bases: shuffled by
 * the seed, keeping teammates on the same side (top or bottom) in 2v2.
 */
function assignStarts(seed, n, bases, teams) {
  if (bases === 2) return [0, 1];
  const R = rng((seed ^ 0x5eed5) >>> 0);
  const ids = [...new Set(teams)];
  if (n === 4 && ids.length === 2 && teams.filter((t) => t === ids[0]).length === 2) {
    // Sides [0, 1] (top) and [2, 3] (bottom).
    const flip = R() & 1, swap = R() & 1;
    const sides = flip ? [[2, 3], [0, 1]] : [[0, 1], [2, 3]];
    const used = [0, 0];
    return teams.map((t) => { const k = t === ids[0] ? 0 : 1; const st = sides[k][(used[k]++ + swap) & 1]; return st; });
  }
  const order = [0, 1, 2, 3];
  for (let i = 3; i > 0; i--) { const j = R() % (i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  return order.slice(0, n);
}

/** @returns {Ent} */
function newEnt(s, kind, type, owner, x, y) {
  /** @type {Ent} */
  const e = {
    id: s.ents.length, kind, type, owner, team: owner >= 0 ? s.players[owner].team : -1, x, y, px: x, py: y, hp: 1, alive: true,
    order: { t: O_IDLE }, queue: [], tgt: -1, cd: 0, carry: 0, carryFlux: false, inside: false, shot: -1, stuck: 0, regen: 0,
    tx: 0, ty: 0, w: 0, h: 0, done: true, prog: 0, hpAcc: 0, prod: [], pprog: 0, rally: null, amount: 0, busy: -1, vent: -1, builder: -1,
  };
  s.ents.push(e);
  return e;
}

// --- geometry -----------------------------------------------------------------------

/** Distance from the centre of a to the edge of b, minus a's radius (edge-to-edge). */
export function edgeDist(a, b) {
  if (b.kind === K_UNIT) {
    const dx = b.x - a.x, dy = b.y - a.y;
    return isqrt(dx * dx + dy * dy) - radius(a) - radius(b);
  }
  const x0 = b.tx * T, y0 = b.ty * T, x1 = x0 + b.w * T, y1 = y0 + b.h * T;
  const cx = imax(x0, imin(a.x, x1)), cy = imax(y0, imin(a.y, y1));
  const dx = cx - a.x, dy = cy - a.y;
  return isqrt(dx * dx + dy * dy) - radius(a);
}

export const radius = (e) => (e.kind === K_UNIT ? UNITS[e.type].radius : 0);
export const isAir = (e) => e.kind === K_UNIT && UNITS[e.type].air;

function passable(s, tx, ty) {
  return tx >= 0 && ty >= 0 && tx < s.W && ty < s.H && s.occ[ty * s.W + tx] === -1;
}

// --- buildings ------------------------------------------------------------------------

/** Check whether building type b can go at tile (tx, ty) for player p. Returns '' or an error. */
export function canPlace(s, p, b, tx, ty, ignore = -1) {
  const d = BLDS[b];
  if (tx < 0 || ty < 0 || tx + d.w > s.W || ty + d.h > s.H) return 'Out of bounds';
  if (d.role === B_EXTRACT) {
    const v = s.ents.find((e) => e.kind === K_VENT && e.alive && e.tx === tx && e.ty === ty);
    if (!v) return 'Must be built on a flux vent';
    for (let y = ty; y < ty + d.h; y++) for (let x = tx; x < tx + d.w; x++) if (s.occ[y * s.W + x] !== -1) return 'Vent is taken';
    return '';
  }
  for (let y = ty; y < ty + d.h; y++) for (let x = tx; x < tx + d.w; x++) {
    const o = s.occ[y * s.W + x];
    if (o !== -1 && o !== ignore) return 'Blocked';
    if (onVent(s, x, y)) return 'Blocked';
  }
  // Keep main buildings off resource lines: 3-tile clearance from ore/vents.
  if (d.role === 0) {
    for (const e of s.ents) {
      if (!e.alive || (e.kind !== K_ORE && e.kind !== K_VENT)) continue;
      if (e.tx + e.w + 2 > tx && e.tx - 2 < tx + d.w && e.ty + e.h + 2 > ty && e.ty - 2 < ty + d.h) return 'Too close to resources';
    }
  }
  return '';
}

function onVent(s, x, y) {
  for (const e of s.ents) if (e.kind === K_VENT && e.alive && x >= e.tx && x < e.tx + 3 && y >= e.ty && y < e.ty + 3) return true;
  return false;
}

/** Requirement check: '' or an error. */
export function techOK(s, p, b) {
  const req = BLDS[b].req;
  if (req < 0) return '';
  for (const e of s.ents) if (e.alive && e.kind === K_BLD && e.owner === p && e.type === req && e.done) return '';
  return 'Requires ' + BLDS[req].name;
}

function placeBuilding(s, p, b, tx, ty, done) {
  const d = BLDS[b];
  const e = newEnt(s, K_BLD, b, p, tx * T + d.w * T / 2, ty * T + d.h * T / 2);
  e.tx = tx; e.ty = ty; e.w = d.w; e.h = d.h;
  e.done = done;
  e.hp = done ? d.hp : imax(1, div(d.hp, 10));
  for (let y = ty; y < ty + d.h; y++) for (let x = tx; x < tx + d.w; x++) s.occ[y * s.W + x] = e.id;
  if (d.role === B_EXTRACT) {
    const v = s.ents.find((v) => v.kind === K_VENT && v.alive && v.tx === tx && v.ty === ty);
    if (v) e.vent = v.id;
  }
  if (done) s.players[p].cap = imin(SUPPLY_CAP, s.players[p].cap + d.supply);
  s.fieldVer++;
  // Push units off the footprint.
  for (const u of s.ents) {
    if (!u.alive || u.kind !== K_UNIT || isAir(u) || u.inside) continue;
    const utx = u.x >> 8, uty = u.y >> 8;
    if (utx >= tx && utx < tx + d.w && uty >= ty && uty < ty + d.h) {
      const spot = freeSpotNear(s, e, u.x, u.y);
      u.x = u.px = spot[0]; u.y = u.py = spot[1];
    }
  }
  return e;
}

/** A free tile centre next to building e, nearest to (x, y). */
function freeSpotNear(s, e, x, y) {
  let best = null, bd = INF;
  for (let r = 1; r < 8 && !best; r++) {
    for (let ty = e.ty - r; ty < e.ty + e.h + r; ty++) for (let tx = e.tx - r; tx < e.tx + e.w + r; tx++) {
      if (ty !== e.ty - r && ty !== e.ty + e.h + r - 1 && tx !== e.tx - r && tx !== e.tx + e.w + r - 1) continue;
      if (!passable(s, tx, ty)) continue;
      const cx = tx * T + T / 2, cy = ty * T + T / 2;
      const d = (cx - x) * (cx - x) + (cy - y) * (cy - y);
      if (d < bd) { bd = d; best = [cx, cy]; }
    }
  }
  return best || [e.x, e.y + e.h * T];
}

export function spawnUnit(s, type, p, from) {
  const d = UNITS[type];
  let x = from.x, y = from.y;
  if (!d.air) {
    const tx = from.rally ? from.rally.x : from.x + (p % 2 === 0 ? 1 : -1) * 4 * T;
    const ty = from.rally ? from.rally.y : from.y + (p % 2 === 0 ? 1 : -1) * 4 * T;
    [x, y] = freeSpotNear(s, from, tx, ty);
  }
  const u = newEnt(s, K_UNIT, type, p, x, y);
  u.hp = d.hp;
  s.players[p].used += d.supply;
  return u;
}

// --- flow fields ------------------------------------------------------------------------

const fieldCache = new WeakMap();

/** Dijkstra distance field (×10 per tile) to a goal rect; units walk downhill. */
function field(s, gx, gy, gw, gh) {
  let cache = fieldCache.get(s);
  if (!cache || cache.ver !== s.fieldVer) { cache = { ver: s.fieldVer, map: new Map() }; fieldCache.set(s, cache); }
  const key = ((gx * 64 + gy) * 8 + gw) * 8 + gh;
  let f = cache.map.get(key);
  if (f) { cache.map.delete(key); cache.map.set(key, f); return f; }
  const W = s.W, H = s.H, N = W * H;
  f = new Int32Array(N).fill(INF);
  const heap = new MinHeap(N * 2);
  const seed = (x, y) => { if (x >= 0 && y >= 0 && x < W && y < H && s.occ[y * W + x] === -1 && f[y * W + x] !== 0) { f[y * W + x] = 0; heap.push(0, y * W + x); } };
  if (gw === 1 && gh === 1 && passable(s, gx, gy)) seed(gx, gy);
  else for (let y = gy - 1; y <= gy + gh; y++) for (let x = gx - 1; x <= gx + gw; x++) seed(x, y);
  if (heap.size === 0) { // goal enclosed: seed the ring two tiles out
    for (let y = gy - 2; y <= gy + gh + 1; y++) for (let x = gx - 2; x <= gx + gw + 1; x++) seed(x, y);
  }
  while (heap.size) {
    const d = heap.topKey(), i = heap.pop();
    if (d > f[i]) continue;
    const x = i % W, y = (i - x) / W;
    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k], ny = y + DY[k];
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx;
      if (s.occ[j] !== -1) continue;
      if (k >= 4 && (s.occ[y * W + nx] !== -1 || s.occ[ny * W + x] !== -1)) continue; // no corner cutting
      const nd = d + (k < 4 ? 10 : 14);
      if (nd < f[j]) { f[j] = nd; heap.push(nd, j); }
    }
  }
  if (cache.map.size > 48) cache.map.delete(cache.map.keys().next().value);
  cache.map.set(key, f);
  return f;
}

const DX = [1, -1, 0, 0, 1, -1, 1, -1];
const DY = [0, 0, 1, -1, 1, 1, -1, -1];

class MinHeap {
  constructor(cap) { this.k = new Int32Array(cap); this.v = new Int32Array(cap); this.size = 0; }
  push(key, val) {
    if (this.size >= this.k.length) { const k = new Int32Array(this.k.length * 2); k.set(this.k); this.k = k; const v = new Int32Array(this.v.length * 2); v.set(this.v); this.v = v; }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.k[p] < key || (this.k[p] === key && this.v[p] <= val)) break;
      this.k[i] = this.k[p]; this.v[i] = this.v[p]; i = p;
    }
    this.k[i] = key; this.v[i] = val;
  }
  topKey() { return this.k[0]; }
  pop() {
    const top = this.v[0];
    const key = this.k[--this.size], val = this.v[this.size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && (this.k[c + 1] < this.k[c] || (this.k[c + 1] === this.k[c] && this.v[c + 1] < this.v[c]))) c++;
      if (this.k[c] > key || (this.k[c] === key && this.v[c] >= val)) break;
      this.k[i] = this.k[c]; this.v[i] = this.v[c]; i = c;
    }
    this.k[i] = key; this.v[i] = val;
    return top;
  }
}

// --- movement ---------------------------------------------------------------------------------

/**
 * Move unit u one tick towards (gx, gy); the goal rect (tiles) is what the
 * flow field targets. Returns the remaining straight-line distance.
 */
function moveToward(s, u, gx, gy, rx, ry, rw, rh) {
  const d = UNITS[u.type];
  let ax = gx, ay = gy;
  if (!d.air) {
    const W = s.W;
    const tx = u.x >> 8, ty = u.y >> 8;
    const inGoal = tx >= rx - 1 && tx <= rx + rw && ty >= ry - 1 && ty <= ry + rh;
    if (!inGoal) {
      const f = field(s, rx, ry, rw, rh);
      const here = (tx >= 0 && ty >= 0 && tx < W && ty < s.H) ? f[ty * W + tx] : INF;
      const n1 = downhill(s, f, tx, ty, here);
      if (n1 < 0) {
        if (here >= INF) u.stuck = 999; // unreachable: give up
      } else {
        const n2 = downhill(s, f, n1 % W, (n1 / W) | 0, f[n1]);
        const straight = n2 >= 0 && (n2 % W) - (n1 % W) === (n1 % W) - tx && ((n2 / W) | 0) - ((n1 / W) | 0) === ((n1 / W) | 0) - ty;
        const aim = straight && f[n2] > 0 ? n2 : n1;
        ax = (aim % W) * T + T / 2; ay = ((aim / W) | 0) * T + T / 2;
        if (f[n1] === 0 && n2 < 0) { ax = gx; ay = gy; }
      }
    }
  }
  const dx = ax - u.x, dy = ay - u.y;
  const len = isqrt(dx * dx + dy * dy);
  const gdx = gx - u.x, gdy = gy - u.y;
  const remain = isqrt(gdx * gdx + gdy * gdy);
  if (len === 0) return remain;
  const step = imin(d.speed, len);
  stepTo(s, u, u.x + div(dx * step, len), u.y + div(dy * step, len));
  return remain;
}

/** Lowest neighbour on the field (no corner cutting), or -1. */
function downhill(s, f, tx, ty, here) {
  const W = s.W;
  let best = -1, bv = here;
  for (let k = 0; k < 8; k++) {
    const nx = tx + DX[k], ny = ty + DY[k];
    if (nx < 0 || ny < 0 || nx >= W || ny >= s.H) continue;
    const j = ny * W + nx;
    if (f[j] >= bv) continue;
    if (k >= 4 && (!passable(s, nx, ty) || !passable(s, tx, ny))) continue;
    bv = f[j]; best = j;
  }
  return best;
}

/** Move to (nx, ny), sliding along blocked tiles. */
function stepTo(s, u, nx, ny) {
  if (isAir(u)) {
    u.x = imax(0, imin(s.W * T - 1, nx)); u.y = imax(0, imin(s.H * T - 1, ny));
    return;
  }
  const r = 40;
  const free = (x, y) => passable(s, x >> 8, y >> 8) || ((x >> 8) === (u.x >> 8) && (y >> 8) === (u.y >> 8) && !passable(s, u.x >> 8, u.y >> 8));
  const ok = (x, y) => free(x - r, y - r) && free(x + r, y - r) && free(x - r, y + r) && free(x + r, y + r);
  if (ok(nx, ny)) { u.x = nx; u.y = ny; } else if (ok(nx, u.y)) u.x = nx; else if (ok(u.x, ny)) u.y = ny;
  else if (!passable(s, u.x >> 8, u.y >> 8)) { u.x = nx; u.y = ny; } // stuck inside something: let it walk out
}

// --- spatial hash -----------------------------------------------------------------------------

function buildGrid(s) {
  const cw = Math.ceil(s.W / CELL), ch = Math.ceil(s.H / CELL);
  const cells = new Array(cw * ch);
  for (let i = 0; i < cells.length; i++) cells[i] = [];
  for (const e of s.ents) {
    if (!e.alive || e.owner < 0 || e.inside) continue;
    if (e.kind === K_UNIT) cells[((e.y >> 8) / CELL | 0) * cw + ((e.x >> 8) / CELL | 0)].push(e);
    else for (let cy = (e.ty / CELL) | 0; cy <= ((e.ty + e.h - 1) / CELL | 0); cy++) for (let cx = (e.tx / CELL) | 0; cx <= ((e.tx + e.w - 1) / CELL | 0); cx++) cells[cy * cw + cx].push(e);
  }
  s._grid = { cells, cw, ch };
}

/** Entities near (x, y) within r sub-units (approximate: whole cells). */
function near(s, x, y, r, fn) {
  const g = s._grid;
  const c0x = imax(0, ((x - r) >> 8) / CELL | 0), c1x = imin(g.cw - 1, ((x + r) >> 8) / CELL | 0);
  const c0y = imax(0, ((y - r) >> 8) / CELL | 0), c1y = imin(g.ch - 1, ((y + r) >> 8) / CELL | 0);
  for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) for (const e of g.cells[cy * g.cw + cx]) fn(e);
}

// --- combat -------------------------------------------------------------------------------------

function canHit(u, t) {
  const d = UNITS[u.type];
  if (!t.alive || t.inside || t.owner < 0 || t.team === u.team) return false;
  return isAir(t) ? d.hitsAir : d.hitsGround;
}

/** Best enemy within r (edge distance): armed units first, then units, then buildings; nearest; lowest id. */
function acquire(s, u, r) {
  let best = null, bp = 9, bd = INF;
  near(s, u.x, u.y, r + 4 * T, (e) => {
    if (!canHit(u, e)) return;
    const d = edgeDist(u, e);
    if (d > r) return;
    const pri = e.kind === K_UNIT ? (UNITS[e.type].role === WORKER ? 1 : 0) : 2;
    if (pri < bp || (pri === bp && (d < bd || (d === bd && e.id < best.id)))) { best = e; bp = pri; bd = d; }
  });
  return best;
}

function damage(s, src, t, amount) {
  if (!t.alive) return;
  const armor = t.kind === K_UNIT ? UNITS[t.type].armor : BLDS[t.type].armor;
  t.hp -= imax(1, amount - armor);
  if (t.hp <= 0) kill(s, t, src);
}

function attack(s, u, t) {
  const d = UNITS[u.type];
  u.cd = d.cd;
  u.shot = t.id;
  s.events.push({ k: 'shot', a: u.id, t: t.id, x: t.x, y: t.y });
  damage(s, u, t, d.dmg);
  if (d.splash > 0) {
    const r2 = d.splash * d.splash;
    near(s, t.x, t.y, d.splash, (e) => {
      if (e === t || !e.alive || e.team === u.team || e.kind !== K_UNIT || isAir(e) || e.inside) return;
      const dx = e.x - t.x, dy = e.y - t.y;
      if (dx * dx + dy * dy <= r2) damage(s, u, e, div(d.dmg, 2));
    });
  }
}

function kill(s, e, src) {
  if (!e.alive) return;
  e.alive = false;
  e.hp = 0;
  s.events.push({ k: 'die', id: e.id, kind: e.kind, type: e.type, owner: e.owner, x: e.x, y: e.y });
  if (src && src.owner >= 0 && e.owner >= 0) s.players[src.owner].killed++;
  if (e.kind === K_UNIT) {
    s.players[e.owner].used -= UNITS[e.type].supply;
    s.players[e.owner].lost++;
    releaseNode(s, e);
  } else if (e.kind === K_BLD) {
    const d = BLDS[e.type];
    for (let y = e.ty; y < e.ty + e.h; y++) for (let x = e.tx; x < e.tx + e.w; x++) if (s.occ[y * s.W + x] === e.id) s.occ[y * s.W + x] = -1;
    if (e.done) s.players[e.owner].cap = imax(0, s.players[e.owner].cap - d.supply);
    if (e.prod.length && e.pprog > 0) s.players[e.owner].used -= UNITS[e.prod[0]].supply;
    // Units inside an extractor pop out.
    for (const u of s.ents) if (u.alive && u.inside && u.order.res === e.id) { u.inside = false; u.order = { t: O_IDLE }; }
    s.fieldVer++;
  } else if (e.kind === K_ORE) {
    s.occ[e.ty * s.W + e.tx] = -1;
    s.fieldVer++;
  }
}

function releaseNode(s, u) {
  if (u.order.t === O_GATHER && u.order.res >= 0) {
    const r = s.ents[u.order.res];
    if (r && r.busy === u.id) r.busy = -1;
  }
  u.inside = false;
}

// --- orders ---------------------------------------------------------------------------------------

function setOrder(s, u, o, queue) {
  if (queue && (u.order.t !== O_IDLE || u.queue.length)) { if (u.queue.length < 16) u.queue.push(o); return; }
  if (u.order.t === O_CONSTRUCT) return; // Forge builders are busy until done
  releaseNode(s, u);
  u.queue.length = 0;
  u.order = o;
  u.tgt = -1;
  u.stuck = 0;
}

function nextOrder(s, u) {
  releaseNode(s, u);
  u.order = u.queue.length ? u.queue.shift() : { t: O_IDLE };
  u.tgt = -1;
  u.stuck = 0;
}

/** Goal rect for moving next to entity t (or to a point). */
function goalRect(t) {
  if (t.kind === K_UNIT) return [t.x >> 8, t.y >> 8, 1, 1];
  return [t.tx, t.ty, t.w, t.h];
}

function ownedUnits(s, p, ids) {
  const out = [];
  for (const id of ids) {
    const e = s.ents[id];
    if (e && e.alive && e.kind === K_UNIT && e.owner === p) out.push(e);
  }
  return out;
}

function applyCmd(s, slot, data) {
  if (slot < 0 || slot >= s.players.length || !s.players[slot].alive) return;
  if (data.length === 0) { s.players[slot].surrendered = true; eliminate(s, slot); return; }
  const c = decodeCmd(data);
  if (!c) return;
  const P = s.players[slot];
  switch (c.op) {
    case C.MOVE: case C.AMOVE: {
      const us = ownedUnits(s, slot, c.ids);
      const n = us.length;
      for (const u of us) setOrder(s, u, { t: c.op === C.AMOVE ? O_AMOVE : O_MOVE, x: c.x, y: c.y, n }, c.queue);
      break;
    }
    case C.ATTACK: {
      const t = s.ents[c.target];
      if (!t || !t.alive) break;
      for (const u of ownedUnits(s, slot, c.ids)) if (canHit(u, t)) setOrder(s, u, { t: O_ATTACK, id: t.id }, c.queue);
      break;
    }
    case C.STOP: for (const u of ownedUnits(s, slot, c.ids)) setOrder(s, u, { t: O_IDLE }, false); break;
    case C.HOLD: for (const u of ownedUnits(s, slot, c.ids)) setOrder(s, u, { t: O_HOLD }, false); break;
    case C.GATHER: {
      const r = s.ents[c.target];
      if (!r || !r.alive || !isResource(s, r, slot)) break;
      for (const u of ownedUnits(s, slot, c.ids)) {
        if (UNITS[u.type].role !== WORKER) continue;
        setOrder(s, u, { t: O_GATHER, res: r.id, ph: u.carry > 0 ? G_TO_DROP : G_TO_RES, timer: 0, wait: 0 }, c.queue);
      }
      break;
    }
    case C.BUILD: {
      const u = s.ents[c.worker];
      if (!u || !u.alive || u.kind !== K_UNIT || u.owner !== slot || UNITS[u.type].role !== WORKER) break;
      const b = BLDS[c.type];
      if (!b || b.race !== P.race) break;
      setOrder(s, u, { t: O_BUILD, b: c.type, tx: c.tx, ty: c.ty }, c.queue);
      break;
    }
    case C.TRAIN: {
      const b = s.ents[c.bld];
      if (!b || !b.alive || b.kind !== K_BLD || b.owner !== slot || !b.done) break;
      const d = UNITS[c.type];
      if (!d || !BLDS[b.type].trains.includes(c.type) || b.prod.length >= 5) break;
      if (P.ore < d.ore || P.flux < d.flux) { s.events.push({ k: 'err', p: slot, msg: P.ore < d.ore ? 'Not enough ore' : 'Not enough flux' }); break; }
      P.ore -= d.ore; P.flux -= d.flux;
      b.prod.push(c.type);
      break;
    }
    case C.CANCEL: {
      const b = s.ents[c.bld];
      if (!b || !b.alive || b.kind !== K_BLD || b.owner !== slot) break;
      if (!b.done) { // cancel construction: 75% refund
        const d = BLDS[b.type];
        P.ore += div(d.ore * 3, 4); P.flux += div(d.flux * 3, 4);
        for (const u of s.ents) if (u.alive && u.order.t === O_CONSTRUCT && u.order.id === b.id) nextOrder(s, u);
        kill(s, b, null);
        break;
      }
      if (!b.prod.length) break;
      const t = b.prod.pop();
      P.ore += UNITS[t].ore; P.flux += UNITS[t].flux;
      if (b.prod.length === 0 && b.pprog > 0) { P.used -= UNITS[t].supply; b.pprog = 0; }
      break;
    }
    case C.RALLY: {
      for (const id of c.ids) {
        const b = s.ents[id];
        if (b && b.alive && b.kind === K_BLD && b.owner === slot) b.rally = { x: c.x, y: c.y, id: c.target };
      }
      break;
    }
  }
}

function isResource(s, r, p) {
  if (r.kind === K_ORE) return r.amount > 0;
  if (r.kind === K_BLD) return r.owner === p && BLDS[r.type].role === B_EXTRACT;
  return false;
}

// --- per-tick update ---------------------------------------------------------------------------------

/** Advance one tick. cmds: [{slot, data}] (only on a turn's first tick). */
export function step(s, cmds) {
  s.events = [];
  if (s.over) { s.tick++; return; }
  for (const c of cmds) applyCmd(s, c.slot, c.data);
  for (const e of s.ents) { e.px = e.x; e.py = e.y; }
  buildGrid(s);
  const n = s.ents.length; // entities spawned this tick start next tick
  for (let i = 0; i < n; i++) {
    const e = s.ents[i];
    if (!e.alive) continue;
    if (e.kind === K_UNIT) updateUnit(s, e);
    else if (e.kind === K_BLD) updateBuilding(s, e);
  }
  separate(s);
  checkVictory(s);
  s.tick++;
}

function regen(s, e, maxHp) {
  if (e.owner < 0 || s.players[e.owner].race !== 1 || e.hp >= maxHp) return;
  if (++e.regen >= REGEN_TICKS) { e.regen = 0; e.hp++; }
}

function updateBuilding(s, b) {
  const d = BLDS[b.type];
  const P = s.players[b.owner];
  regen(s, b, d.hp);
  if (!b.done) {
    if (P.race === 0) {
      const builder = s.ents[b.builder];
      if (!builder || !builder.alive || builder.order.t !== O_CONSTRUCT) return; // Forge needs its Rigger present
    }
    b.prog++;
    b.hpAcc += d.hp * 9;
    while (b.hpAcc >= d.time * 10) { b.hpAcc -= d.time * 10; if (b.hp < d.hp) b.hp++; }
    if (b.prog >= d.time) {
      b.done = true;
      P.cap = imin(SUPPLY_CAP, P.cap + d.supply);
      s.events.push({ k: 'built', id: b.id, owner: b.owner, type: b.type });
      for (const u of s.ents) if (u.alive && u.order.t === O_CONSTRUCT && u.order.id === b.id) { u.order = { t: O_IDLE }; nextOrder(s, u); afterBuild(s, u, b); }
    }
    return;
  }
  if (d.gun) turret(s, b, d.gun);
  if (!b.prod.length) return;
  const ut = UNITS[b.prod[0]];
  if (b.pprog === 0) {
    if (P.used + ut.supply > P.cap) { if (s.tick % 40 === 0) s.events.push({ k: 'err', p: b.owner, msg: 'Need more supply' }); return; }
    P.used += ut.supply;
  }
  b.pprog++;
  if (b.pprog >= ut.time) {
    b.pprog = 0;
    const type = b.prod.shift();
    P.used -= ut.supply; // spawnUnit adds it back
    const u = spawnUnit(s, type, b.owner, b);
    s.events.push({ k: 'trained', id: u.id, owner: b.owner, type });
    if (b.rally) {
      const r = b.rally.id >= 0 ? s.ents[b.rally.id] : null;
      if (r && r.alive && UNITS[type].role === WORKER && isResource(s, r, b.owner)) u.order = { t: O_GATHER, res: r.id, ph: G_TO_RES, timer: 0, wait: 0 };
      else u.order = { t: O_MOVE, x: b.rally.x, y: b.rally.y, n: 1 };
    }
  }
}

/** Armed structures (Forge Command Hall): shoot the nearest hostile ground unit in range. */
function turret(s, b, g) {
  if (b.cd > 0) { b.cd--; return; }
  let best = null, bd = INF;
  near(s, b.x, b.y, g.range + 4 * T, (e) => {
    if (!e.alive || e.kind !== K_UNIT || e.inside || e.owner < 0 || e.team === b.team || isAir(e)) return;
    const d = edgeDist(b, e);
    if (d <= g.range && (d < bd || (d === bd && e.id < best.id))) { best = e; bd = d; }
  });
  if (!best) return;
  b.cd = g.cd;
  b.shot = best.id;
  s.events.push({ k: 'shot', a: b.id, t: best.id, x: best.x, y: best.y });
  damage(s, b, best, g.dmg);
}

/** A Rigger that finishes an extractor starts harvesting it. */
function afterBuild(s, u, b) {
  if (BLDS[b.type].role === B_EXTRACT && u.order.t === O_IDLE) u.order = { t: O_GATHER, res: b.id, ph: G_TO_RES, timer: 0, wait: 0 };
}

function updateUnit(s, u) {
  const d = UNITS[u.type];
  regen(s, u, d.hp);
  if (u.cd > 0) u.cd--;
  u.shot = -1;
  const o = u.order;
  const armed = d.dmg > 0 && d.role !== WORKER;
  switch (o.t) {
    case O_IDLE:
    case O_HOLD: {
      if (!armed) break; // workers don't pick fights
      let t = u.tgt >= 0 ? s.ents[u.tgt] : null;
      if (t && (!canHit(u, t) || edgeDist(u, t) > (o.t === O_HOLD ? d.range : d.sight * T))) t = null;
      if (!t && (s.tick + u.id) % 4 === 0) t = acquire(s, u, o.t === O_HOLD ? d.range : d.sight * T);
      u.tgt = t ? t.id : -1;
      if (t) engage(s, u, t, o.t !== O_HOLD);
      break;
    }
    case O_MOVE: {
      const rem = moveToward(s, u, o.x, o.y, o.x >> 8, o.y >> 8, 1, 1);
      if (arrived(u, rem, o.n)) nextOrder(s, u);
      break;
    }
    case O_AMOVE: {
      let t = u.tgt >= 0 ? s.ents[u.tgt] : null;
      if (t && (!canHit(u, t) || edgeDist(u, t) > d.sight * T)) t = null;
      if (!t && (s.tick + u.id) % 4 === 0) t = acquire(s, u, d.sight * T);
      u.tgt = t ? t.id : -1;
      if (t) { engage(s, u, t, true); break; }
      const rem = moveToward(s, u, o.x, o.y, o.x >> 8, o.y >> 8, 1, 1);
      if (arrived(u, rem, o.n)) nextOrder(s, u);
      break;
    }
    case O_ATTACK: {
      const t = s.ents[o.id];
      if (!t || !canHit(u, t)) { nextOrder(s, u); break; }
      u.tgt = t.id;
      engage(s, u, t, true);
      break;
    }
    case O_GATHER: gather(s, u, o); break;
    case O_BUILD: build(s, u, o); break;
    case O_CONSTRUCT: {
      const b = s.ents[o.id];
      if (!b || !b.alive || b.done) nextOrder(s, u);
      break;
    }
  }
}

function arrived(u, rem, n) {
  if (u.stuck >= 999) return true;
  const spread = 48 + isqrt(imax(1, n)) * 70;
  if (rem <= spread) return true;
  // Jammed near the goal: count ticks without progress.
  const moved = Math.abs(u.x - u.px) + Math.abs(u.y - u.py);
  if (moved < 6 && rem < spread + 3 * T) u.stuck++; else if (moved >= 6) u.stuck = imax(0, u.stuck - 1);
  return u.stuck > 12;
}

/** Attack t if in range, else (if allowed) move towards it. */
function engage(s, u, t, chase) {
  const d = UNITS[u.type];
  const dist = edgeDist(u, t);
  if (dist <= d.range) {
    if (u.cd === 0) attack(s, u, t);
    return;
  }
  if (!chase) return;
  const [rx, ry, rw, rh] = goalRect(t);
  moveToward(s, u, t.x, t.y, rx, ry, rw, rh);
}

function nearestDrop(s, u) {
  let best = null, bd = INF;
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_BLD || e.owner !== u.owner || !e.done || !BLDS[e.type].drop) continue;
    const d = edgeDist(u, e);
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}

function nearestOre(s, x, y, maxD, avoidBusy, except) {
  let best = null, bd = maxD * maxD;
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_ORE || e.id === except) continue;
    if (avoidBusy && e.busy >= 0) continue;
    const dx = e.x - x, dy = e.y - y, dd = dx * dx + dy * dy;
    if (dd < bd) { bd = dd; best = e; }
  }
  return best;
}

function gather(s, u, o) {
  const P = s.players[u.owner];
  let r = s.ents[o.res];
  if (o.ph === G_TO_DROP) {
    const drop = nearestDrop(s, u);
    if (!drop) { nextOrder(s, u); return; }
    if (edgeDist(u, drop) <= 40) {
      if (u.carryFlux) P.flux += u.carry; else P.ore += u.carry;
      P.mined += u.carry;
      u.carry = 0;
      o.ph = G_TO_RES;
      if (!r || !r.alive || !isResource(s, r, u.owner)) {
        const alt = r && r.kind === K_BLD ? null : nearestOre(s, drop.x, drop.y, 12 * T, false, -1);
        if (!alt) { nextOrder(s, u); return; }
        o.res = alt.id;
      }
      return;
    }
    moveToward(s, u, drop.x, drop.y, drop.tx, drop.ty, drop.w, drop.h);
    return;
  }
  if (!r || !r.alive || !isResource(s, r, u.owner) || (r.kind === K_BLD && !r.done)) {
    if (r && r.kind === K_BLD && r.alive && !r.done) return; // wait for the extractor
    const alt = r && r.kind === K_ORE ? nearestOre(s, r.x, r.y, 10 * T, false, r.id) : null;
    if (!alt) { if (u.carry > 0) o.ph = G_TO_DROP; else nextOrder(s, u); return; }
    o.res = alt.id; r = alt;
  }
  if (o.ph === G_MINING) {
    if (--o.timer > 0) return;
    if (r.kind === K_ORE) {
      const amt = imin(ORE_PER_TRIP, r.amount);
      r.amount -= amt;
      u.carry = amt; u.carryFlux = false;
      if (r.busy === u.id) r.busy = -1;
      if (r.amount <= 0) kill(s, r, null);
    } else {
      const v = s.ents[r.vent];
      const amt = v ? imin(FLUX_PER_TRIP, v.amount) : 0;
      if (v) v.amount -= amt;
      u.carry = amt; u.carryFlux = true;
      if (r.busy === u.id) r.busy = -1;
      u.inside = false;
      const spot = freeSpotNear(s, r, u.x, u.y);
      u.x = u.px = spot[0]; u.y = u.py = spot[1];
    }
    o.ph = G_TO_DROP;
    return;
  }
  // G_TO_RES
  if (edgeDist(u, r) <= 40) {
    if (r.busy >= 0 && r.busy !== u.id && s.ents[r.busy] && s.ents[r.busy].alive) {
      if (r.kind === K_ORE && ++o.wait > 6) {
        const alt = nearestOre(s, r.x, r.y, 5 * T, true, r.id);
        o.wait = 0;
        if (alt) o.res = alt.id;
      }
      return;
    }
    if (r.kind === K_BLD) {
      const v = s.ents[r.vent];
      if (!v || v.amount <= 0) { nextOrder(s, u); return; }
      u.inside = true;
    }
    r.busy = u.id;
    o.ph = G_MINING;
    o.timer = r.kind === K_ORE ? ORE_MINE_TICKS : FLUX_MINE_TICKS;
    o.wait = 0;
    return;
  }
  moveToward(s, u, r.x, r.y, r.tx, r.ty, r.w, r.h);
}

function build(s, u, o) {
  const d = BLDS[o.b];
  const P = s.players[u.owner];
  const cx = o.tx * T + d.w * T / 2, cy = o.ty * T + d.h * T / 2;
  const site = { kind: K_BLD, tx: o.tx, ty: o.ty, w: d.w, h: d.h };
  if (edgeDist(u, site) > 48) {
    moveToward(s, u, cx, cy, o.tx, o.ty, d.w, d.h);
    if (u.stuck > 40) { s.events.push({ k: 'err', p: u.owner, msg: 'Cannot reach build site' }); nextOrder(s, u); }
    return;
  }
  // Resume an unfinished structure of ours on this spot (its builder died).
  const ex = s.ents[s.occ[o.ty * s.W + o.tx]];
  if (ex && ex.kind === K_BLD && ex.owner === u.owner && !ex.done && ex.type === o.b && ex.tx === o.tx && ex.ty === o.ty) {
    const cur = s.ents[ex.builder];
    if (P.race !== 0 || (cur && cur.alive && cur.order.t === O_CONSTRUCT && cur.order.id === ex.id)) { nextOrder(s, u); return; }
    ex.builder = u.id;
    u.queue.length = 0;
    u.order = { t: O_CONSTRUCT, id: ex.id };
    return;
  }
  const err = canPlace(s, u.owner, o.b, o.tx, o.ty) || techOK(s, u.owner, o.b) ||
    (P.ore < d.ore ? 'Not enough ore' : P.flux < d.flux ? 'Not enough flux' : '');
  if (err) { s.events.push({ k: 'err', p: u.owner, msg: err }); nextOrder(s, u); return; }
  P.ore -= d.ore; P.flux -= d.flux;
  const b = placeBuilding(s, u.owner, o.b, o.tx, o.ty, false);
  s.events.push({ k: 'placed', id: b.id, owner: u.owner, type: o.b });
  if (P.race === 0) {
    b.builder = u.id;
    u.queue.length = 0;
    u.order = { t: O_CONSTRUCT, id: b.id };
  } else {
    // Bloom: the Grub becomes the structure.
    releaseNode(s, u);
    u.alive = false;
    P.used -= UNITS[u.type].supply;
    s.events.push({ k: 'morph', id: u.id, into: b.id });
  }
}

/** Push overlapping ground units apart (gathering workers pass through each other). */
function separate(s) {
  const g = s._grid;
  for (const cell of g.cells) {
    for (let i = 0; i < cell.length; i++) {
      const a = cell[i];
      if (a.kind !== K_UNIT || !a.alive || a.inside || a.order.t === O_GATHER) continue;
      const ra = UNITS[a.type].radius, airA = UNITS[a.type].air;
      near(s, a.x, a.y, ra + 140, (b) => {
        if (b.id <= a.id || b.kind !== K_UNIT || !b.alive || b.inside || b.order.t === O_GATHER || UNITS[b.type].air !== airA) return;
        const min = ra + UNITS[b.type].radius;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= min * min) return;
        const d = isqrt(d2);
        let nx = dx, ny = dy, len = d;
        if (d === 0) { nx = (a.id + b.id) % 2 ? 1 : -1; ny = (a.id * 3 + b.id) % 2 ? 1 : -1; len = 1; }
        const ov = imin(48, min - d);
        // Idle units make way for moving ones; units on hold stand firm.
        const aMove = a.order.t !== O_IDLE && a.order.t !== O_HOLD, bMove = b.order.t !== O_IDLE && b.order.t !== O_HOLD;
        let wa = a.order.t === O_HOLD || (aMove && !bMove) ? 0 : 1;
        let wb = b.order.t === O_HOLD || (bMove && !aMove) ? 0 : 1;
        if (wa + wb === 0) { wa = 1; wb = 1; }
        const pa = div(ov * wa, wa + wb) + wa, pb = div(ov * wb, wa + wb) + wb;
        if (pa) stepTo(s, a, a.x - div(nx * pa, len), a.y - div(ny * pa, len));
        if (pb) stepTo(s, b, b.x + div(nx * pb, len), b.y + div(ny * pb, len));
      });
    }
  }
}

/** A player is out (no buildings left, or surrendered): whatever they still have is destroyed. */
function eliminate(s, p) {
  const P = s.players[p];
  if (!P.alive) return;
  P.alive = false;
  P.outAt = s.tick;
  for (const e of s.ents) if (e.alive && e.owner === p) { if (e.inside) e.inside = false; kill(s, e, null); }
  s.events.push({ k: 'out', p });
}

/** The match ends when at most one team has a player left; s.winner is that team (-2: draw). */
function checkVictory(s) {
  const alive = s.players.map(() => false);
  for (const e of s.ents) if (e.alive && e.kind === K_BLD && e.owner >= 0) alive[e.owner] = true;
  for (let p = 0; p < s.players.length; p++) if (!alive[p]) eliminate(s, p);
  const left = [...new Set(s.players.filter((P) => P.alive).map((P) => P.team))];
  if (left.length <= 1) {
    s.over = true;
    s.winner = left.length === 1 ? left[0] : -2;
    s.events.push({ k: 'over', winner: s.winner });
  }
}

/**
 * Final placings (1 = best) for every player: the winning team first, then
 * the others by how long they lasted.
 */
export function placings(s) {
  const out = s.players.map((P) => (P.alive ? s.tick + 1 : P.outAt));
  // A team lasts as long as its last player.
  const teamEnd = new Map();
  s.players.forEach((P, i) => teamEnd.set(P.team, Math.max(teamEnd.get(P.team) ?? -1, out[i])));
  const ends = [...new Set(teamEnd.values())].sort((a, b) => b - a);
  return s.players.map((P) => 1 + ends.indexOf(teamEnd.get(P.team)));
}

/** Are players a and b on the same team? */
export const allied = (s, a, b) => a >= 0 && b >= 0 && s.players[a].team === s.players[b].team;

/** FNV-1a over the state that matters. */
export function hash(s) {
  let h = 2166136261 >>> 0;
  const mix = (v) => { let u = v | 0; for (let k = 0; k < 4; k++) { h = Math.imul(h ^ (u & 0xff), 16777619) >>> 0; u >>>= 8; } };
  mix(s.tick); mix(s.winner);
  for (const P of s.players) { mix(P.ore); mix(P.flux); mix(P.used); mix(P.cap); mix(P.alive ? 1 : 0); }
  for (const e of s.ents) {
    if (!e.alive) continue;
    mix(e.id); mix(e.x); mix(e.y); mix(e.hp); mix(e.order.t); mix(e.carry); mix(e.prod.length); mix(e.pprog); mix(e.amount);
  }
  return h >>> 0;
}

/** Adapter for LockstepSession / LocalLockstep. */
export const ironvaleSim = { init, step, hash, ticksPerTurn: TICKS_PER_TURN };
