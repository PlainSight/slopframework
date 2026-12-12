// Wildbound deterministic simulation (lockstep). Integer math only: positions
// in sub-tiles (T per tile), Math.trunc for division, Math.sqrt only on
// integers (IEEE-exact), a seeded RNG in the state. Every client runs this on
// the same command stream; the server never does. CPU tamers (the four rivals,
// and allies in empty places) think inside the sim, so they behave the same on
// every client.
import {
  T, S, MAP, TEAM_SIZE, PARTY, STORAGE, BAG, MAX_LEVEL, MOVE_LEVELS, SPECIES, MOVES, MV, ITEMS, IT, GYMS, RARITY,
  matchup, statAt, GROWTH, xpToNext, xpFor, MELEE_RANGE, RANGED_RANGE, ATTACK_CD, SELL_PCT, CATCH_HP, CATCH_ANY_LEVEL, CATCH_LOW_LEVEL, ORB_RANGE,
  THROW_RANGE, RECALL_RANGE, COMMAND_RANGE, HEAL_RANGE, LEASH, SHOP_RANGE, GYM_LEVEL, GYM_REOPEN, BADGE_GOLD, LANE_UNITS, LANE_LEVEL, WAVE_EVERY,
  FIRST_WAVE, ACADEMY, BEACON, TAMER, ORB_REGEN, START_GOLD, PASSIVE_GOLD, BOUNTY, XP_RANGE, WILD_RESPAWN,
  LEGEND_FIRST, LEGEND_EVERY, DIFFICULTY, STARTERS, SPECIES_BY_NAME, TICKS_PER_TURN, moveTarget, LANE_TRAINERS, TRAINER,
  RIVALS, LOOKS, ACADEMY_LEVEL, OVERTIME, LANE_STATS, CPU_RAMP, DMG_PCT, TOWERS_ATTACK, GUARD, WILD_STATS,
} from './defs.js';
import { buildMap } from './map.js';
import { decodeCmd, C, ORD } from './cmd.js';

export const K_TAMER = 0, K_CRIT = 1, K_TRAINER = 2, K_ACADEMY = 3, K_BEACON = 4, K_LODGE = 5;
// Kinds below K_ACADEMY move; K_ACADEMY and up are structures.
export const TR_REST = 0, TR_MARCH = 1, TR_RETURN = 2;   // lane trainer states
export const R_PARTY = 0, R_LANE = 1, R_WILD = 2, R_GYM = 3, R_GUARD = 4;
export const WILD = -1, GYM_TEAM = -2, NEUTRAL = -3;

const div = (a, b) => Math.trunc(a / b);
const isqrt = (n) => Math.floor(Math.sqrt(n));
const imin = (a, b) => (a < b ? a : b);
const imax = (a, b) => (a > b ? a : b);
const clampi = (v, a, b) => (v < a ? a : v > b ? b : v);
const sec = (x) => Math.round(x * S);
const tiles = (x) => Math.round(x * T);
const dist2 = (a, b) => { const dx = a.x - b.x, dy = a.y - b.y; return dx * dx + dy * dy; };
const dist = (a, b) => isqrt(dist2(a, b));
const within = (a, b, r) => dist2(a, b) <= r * r;
const N = MAP;
export const minutes = (s) => div(s.tick, 60 * S);

function rand(s) {
  let t = (s.rng = (s.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const randInt = (s, n) => Math.floor(rand(s) * n);
const ev = (s, o) => s.events.push(o);

// --- setup -----------------------------------------------------------------------------------------

/**
 * params: {seed, starters: [species per player slot, -1 = random] or starterPicks: [index into STARTERS],
 * looks: [0-15 per slot], difficulty: 0-2, size: tamers per side (spectating; default = players)}.
 * Every player is a Tamer (team 0); the Finest Four (team 1) field one CPU tamer per player.
 * With size above the player count, bots fill team 0 too (bot-only matches).
 */
export function init(params, slots) {
  const map = buildMap();
  const p = params || {};
  const humans = slots ? slots.length : (p.starters ? p.starters.length : 1);
  const size = clampi(p.size || humans, 1, TEAM_SIZE);
  const n = Math.min(humans, size);
  const s = {
    tick: 0, rng: (p.seed >>> 0) || 1, over: false, winner: -1, nextId: 1, diff: clampi(p.difficulty ?? 1, 0, 2),
    ents: [], byId: new Map(), projs: [], zones: [], events: [], tamers: [], players: [],
    teams: [0, 1].map(() => ({ badges: [0, 0, 0, 0], kos: 0, towers: 0, catches: 0 })),
    groves: map.groves.map((g) => ({ alive: 0, respawnAt: g.tier === 3 ? sec(LEGEND_FIRST) : sec(4 + g.tier * 25) })),
    gyms: map.gyms.map(() => ({ open: 1, won: [0, 0], reopenAt: 0, left: 0, level: 0 })),
    waveAt: sec(FIRST_WAVE), wave: 0, size,
    // Teams whose bots stay home (a tutorial can hold the rivals back).
    passive: [],
  };
  for (let t = 0; t < 2; t++) {
    for (let k = 0; k < size; k++) {
      const slot = t === 0 && k < n ? k : -1;
      // starters: species ids; starterPicks: indices into STARTERS (from the lobby); -1 = random.
      const sp = slot >= 0 && p.starters ? p.starters[slot] : -1, sk = slot >= 0 && p.starterPicks ? p.starterPicks[slot] : -1;
      let pick = sp >= 0 ? sp : sk >= 0 && sk < STARTERS.length ? STARTERS[sk] : STARTERS[randInt(s, STARTERS.length)];
      // Looks: the player's choice, else one template each.
      const lk = slot >= 0 && p.looks ? p.looks[slot] : -1;
      let look = lk >= 0 && lk < LOOKS.rival ? lk : (k % LOOKS.templates) * LOOKS.palettes + (t === 0 && slot < 0 ? 1 : 0);
      // The Finest Four bring their own starters (stronger only on Hard).
      if (t === 1) { pick = SPECIES_BY_NAME[RIVALS[k].starters[s.diff]]; look = LOOKS.rival + k; }
      const tm = spawnTamer(s, t, k, slot, look);
      const level = 2;
      addToParty(s, tm, newCritter(s, pick, level, t, R_PARTY));
      if (slot >= 0) s.players[slot] = { slot, team: t, tamer: tm.id, left: false };
    }
  }
  for (const tw of map.towers) {
    const e = addEnt(s, { kind: K_ACADEMY, team: tw.team, x: tw.tx * T, y: tw.ty * T, radius: tiles(ACADEMY.radius) });
    e.lane = tw.lane; e.tier = tw.tier;
    e.maxhp = e.hp = ACADEMY.hp[tw.tier - 1]; e.def = ACADEMY.def; e.guard = 0; e.guardAt = 0;
  }
  map.beacons.forEach(([x, y], t) => {
    const e = addEnt(s, { kind: K_BEACON, team: t, x, y, radius: tiles(BEACON.radius) });
    e.maxhp = e.hp = BEACON.hp; e.def = BEACON.def;
  });
  // Lane trainers, resting in their academies until the first wave is called.
  for (const ac of s.ents) {
    if (ac.kind !== K_ACADEMY) continue;
    const n0 = ac.tier === 1 ? LANE_TRAINERS - (LANE_TRAINERS >> 1) : LANE_TRAINERS >> 1;
    for (let i = 0; i < n0; i++) {
      const tr = addEnt(s, { kind: K_TRAINER, team: ac.team, x: ac.x, y: ac.y, radius: tiles(TRAINER.radius), on: false });
      Object.assign(tr, { home: ac.id, lane: ac.lane, state: TR_REST, restUntil: 0, crit: 0, unit: (i + ac.tier) % 2, look: ac.team ? LOOKS.heir : LOOKS.cadet, path: null, pathGoal: null, pathAt: 0, goal: 0 });
    }
  }
  map.lodges.forEach(([x, y], t) => addEnt(s, { kind: K_LODGE, team: t, x, y, radius: tiles(1.6), base: true }));
  map.waystations.forEach(([x, y]) => addEnt(s, { kind: K_LODGE, team: NEUTRAL, x, y, radius: tiles(1.4), base: false }));
  map.gyms.forEach((_, i) => openGym(s, i));
  if (p.tutorial) s.passive = [1];
  return s;
}

function addEnt(s, o) {
  const e = {
    id: s.nextId++, kind: 0, team: -1, x: 0, y: 0, px: 0, py: 0, hp: 1, maxhp: 1, alive: true, on: true,
    radius: 40, def: 0, tgt: 0, atkAt: 0, hitBy: 0, hitAt: -1000, ...o,
  };
  e.px = e.x; e.py = e.y;
  s.ents.push(e);
  s.byId.set(e.id, e);
  return e;
}
export const get = (s, id) => (id ? s.byId.get(id) : undefined);

function spawnTamer(s, team, k, slot, look) {
  const [lx, ly] = buildMap().lodges[team];
  const idx = s.tamers.length, off = (k - 1) * 90;
  const e = addEnt(s, { kind: K_TAMER, team, x: lx + (team ? -1 : 1) * (130 + off), y: ly + (team ? 1 : -1) * (130 - off), radius: tiles(TAMER.radius) });
  Object.assign(e, {
    idx, k, ctrl: slot, human: slot >= 0, look, gold: START_GOLD, goldAcc: 0,
    bag: [{ it: IT.POTION, n: 2 }, null, null, null, null, null],
    party: [], storage: [], respawnAt: 0, kos: 0, catches: 0, deaths: 0, orbAt: 0,
    order: null, path: null, pathGoal: null, pathAt: 0,
    bot: { role: k, next: 0, goal: null, quarry: 0, quarryAt: 0, home: false },
  });
  e.maxhp = e.hp = TAMER.hp;
  s.tamers[idx] = e;
  return e;
}

/** A critter entity (lane, wild, gym, or a party member, which starts in its orb). */
function newCritter(s, species, level, team, role, x = 0, y = 0) {
  const sp = SPECIES[species];
  const e = addEnt(s, { kind: K_CRIT, team, x, y, radius: tiles(sp.rarity >= 2 ? 0.55 : 0.42) });
  Object.assign(e, {
    species, el: sp.el, rarity: sp.rarity, level: clampi(level, 1, MAX_LEVEL), xp: 0, role,
    owner: 0, member: -1, on: role !== R_PARTY, faintUntil: 0, throwAt: 0,
    mcd: [0, 0, 0, 0], queue: [], order: null, auto: true, path: null, pathGoal: null, pathAt: 0,
    atk: 1, def: 1, spd: 1, cdr: 0, xpB: 0,
    burn: null, slowPct: 0, slowUntil: 0, stunUntil: 0, weakPct: 0, weakUntil: 0,
    buffAtk: 0, buffSpd: 0, buffUntil: 0, shield: 0, shieldUntil: 0, dash: null, knock: null,
    capture: null, home: null, grove: -1, gym: -1, lane: -1, wp: 0, aggro: 0, wanderAt: 0, castAt: -100,
  });
  refresh(s, e);
  e.hp = e.maxhp;
  return e;
}

function addToParty(s, tm, e) {
  e.owner = tm.id; e.team = tm.team; e.role = R_PARTY; e.member = tm.party.length; e.on = false;
  e.order = null; e.queue = []; e.home = null; e.grove = -1; e.capture = null; e.aggro = 0;
  tm.party.push(e.id);
  refresh(s, e);
}

/** Recompute a critter's stats from species, level, its tamer's held items and team badges. Keeps the health ratio. */
function refresh(s, e) {
  const sp = SPECIES[e.species], L = e.level;
  let hpB = 0, atkB = 0, defB = 0, spdB = 0, cdr = 0, xpB = 0;
  const tm = e.owner ? get(s, e.owner) : null;
  if (tm) for (const b of tm.bag) if (b && ITEMS[b.it].kind === 'held') {
    const I = ITEMS[b.it]; hpB += I.hp || 0; atkB += I.atk || 0; defB += I.def || 0; spdB += I.spd || 0; cdr += I.cdr || 0; xpB += I.xp || 0;
  }
  if (e.team >= 0) {
    const badges = s.teams[e.team].badges;
    GYMS.forEach((g, i) => { if (badges[i]) { hpB += g.bonus.hp || 0; atkB += g.bonus.atk || 0; spdB += g.bonus.spd || 0; cdr += g.bonus.cdr || 0; xpB += g.bonus.xp || 0; } });
  }
  const oldMax = e.maxhp;
  const P = e.role === R_LANE ? LANE_STATS : e.role === R_WILD && e.rarity === 0 ? WILD_STATS : { hp: 100, atk: 100, def: 100 };
  e.maxhp = div(statAt(sp.hp, L, GROWTH.hp) * (100 + hpB) * P.hp, 10000);
  e.atk = div(statAt(sp.atk, L, GROWTH.atk) * (100 + atkB) * P.atk, 10000);
  e.def = div(statAt(sp.def, L, GROWTH.def) * (100 + defB) * P.def, 10000);
  e.spd = div(sp.spd * (100 + spdB), 100);
  e.cdr = imin(40, cdr); e.xpB = xpB;
  if (oldMax > 1 && e.hp > 0) e.hp = imax(1, div(e.hp * e.maxhp, oldMax));
}
function refreshTamer(s, tm) {
  for (const id of tm.party) refresh(s, get(s, id));
}

/** Moves the critter knows at its level (0-4). */
export const movesKnown = (e) => MOVE_LEVELS.filter((l) => e.level >= l).length;

// --- map queries -----------------------------------------------------------------------------------

export function blockedAt(x, y) {
  const cx = x >> 7, cy = y >> 7; // T = 128
  if (cx < 0 || cy < 0 || cx >= N || cy >= N) return true;
  return buildMap().blocked[cy * N + cx] !== 0;
}
export function lineClear(ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, d = isqrt(dx * dx + dy * dy), n = div(d, 32) + 1;
  for (let i = 1; i <= n; i++) if (blockedAt(ax + div(dx * i, n), ay + div(dy * i, n))) return false;
  return true;
}
export function openNear(x, y) {
  if (!blockedAt(x, y)) return [x, y];
  const cx = x >> 7, cy = y >> 7;
  for (let r = 1; r < 12; r++) {
    let best = null, bd = Infinity;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (imax(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const px = (cx + dx) * T + 64, py = (cy + dy) * T + 64;
      if (blockedAt(px, py)) continue;
      const d = (px - x) * (px - x) + (py - y) * (py - y);
      if (d < bd) { bd = d; best = [px, py]; }
    }
    if (best) return best;
  }
  return [x, y];
}

// A* on the tile grid (8 directions, no corner cutting), then string-pulled.
const gScore = new Int32Array(N * N), came = new Int32Array(N * N), stamp = new Int32Array(N * N), closed = new Int32Array(N * N);
let searchId = 0;
const heap = [];
function heapPush(f, i) {
  heap.push([f, i]);
  let k = heap.length - 1;
  while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] < f || (heap[p][0] === f && heap[p][1] <= i)) break; heap[k] = heap[p]; k = p; }
  heap[k] = [f, i];
}
function heapPop() {
  const top = heap[0], last = heap.pop();
  if (heap.length) {
    let k = 0;
    for (;;) {
      const l = 2 * k + 1, r = l + 1;
      let m = k, mv = last;
      if (l < heap.length && (heap[l][0] < mv[0] || (heap[l][0] === mv[0] && heap[l][1] < mv[1]))) { m = l; mv = heap[l]; }
      if (r < heap.length && (heap[r][0] < mv[0] || (heap[r][0] === mv[0] && heap[r][1] < mv[1]))) { m = r; mv = heap[r]; }
      if (m === k) break;
      heap[k] = heap[m]; k = m;
    }
    heap[k] = last;
  }
  return top;
}
export function findPath(ax, ay, bx, by) {
  const blocked = buildMap().blocked;
  [bx, by] = openNear(bx, by);
  if (lineClear(ax, ay, bx, by)) return [[bx, by]];
  const sx = ax >> 7, sy = ay >> 7, gx = bx >> 7, gy = by >> 7;
  const start = sy * N + sx, goal = gy * N + gx;
  searchId++;
  heap.length = 0;
  const h = (i) => { const x = i % N, y = (i / N) | 0, dx = Math.abs(x - gx), dy = Math.abs(y - gy); return 10 * (dx + dy) - 6 * imin(dx, dy); };
  stamp[start] = searchId; gScore[start] = 0; came[start] = -1;
  heapPush(h(start), start);
  let found = false, iter = 0;
  while (heap.length && iter++ < 7000) {
    const [, i] = heapPop();
    if (closed[i] === searchId) continue;
    closed[i] = searchId;
    if (i === goal) { found = true; break; }
    const x = i % N, y = (i / N) | 0;
    for (let k = 0; k < 8; k++) {
      const dx = [1, -1, 0, 0, 1, 1, -1, -1][k], dy = [0, 0, 1, -1, 1, -1, 1, -1][k];
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const j = ny * N + nx;
      if (blocked[j] && j !== goal) continue;
      if (k >= 4 && (blocked[y * N + nx] || blocked[ny * N + x])) continue;
      const g = gScore[i] + (k >= 4 ? 14 : 10);
      if (stamp[j] === searchId && g >= gScore[j]) continue;
      stamp[j] = searchId; gScore[j] = g; came[j] = i;
      heapPush(g + h(j), j);
    }
  }
  if (!found) return null;
  const cells = [];
  for (let i = goal; i !== -1 && i !== start; i = came[i]) cells.push(i);
  cells.reverse();
  const pts = cells.map((i) => [(i % N) * T + 64, ((i / N) | 0) * T + 64]);
  if (pts.length) pts[pts.length - 1] = [bx, by]; else pts.push([bx, by]);
  const out = [];
  let cx = ax, cy = ay, k = 0;
  while (k < pts.length) {
    let far = k;
    for (let j = pts.length - 1; j > k; j--) if (lineClear(cx, cy, pts[j][0], pts[j][1])) { far = j; break; }
    out.push(pts[far]);
    [cx, cy] = pts[far];
    k = far + 1;
  }
  return out;
}

// --- movement --------------------------------------------------------------------------------------

function tryMove(e, nx, ny) {
  if (!blockedAt(nx, ny)) { e.x = nx; e.y = ny; return; }
  if (!blockedAt(nx, e.y)) { e.x = nx; return; }
  if (!blockedAt(e.x, ny)) e.y = ny;
}
function stepTowards(e, tx, ty, speed) {
  const dx = tx - e.x, dy = ty - e.y, d = isqrt(dx * dx + dy * dy);
  if (d <= speed) { tryMove(e, tx, ty); return true; }
  tryMove(e, e.x + div(dx * speed, d), e.y + div(dy * speed, d));
  return false;
}
function speedOf(s, e) {
  if (e.kind === K_TRAINER) return TRAINER.spd;
  if (e.kind === K_TAMER) {
    let b = 0;
    for (const it of e.bag) if (it && ITEMS[it.it].spd) b += ITEMS[it.it].spd;
    return div(TAMER.spd * (100 + b), 100);
  }
  const slow = s.tick < e.slowUntil ? e.slowPct : 0, fast = s.tick < e.buffUntil ? e.buffSpd : 0;
  return imax(4, div(e.spd * (100 + fast - slow), 100));
}
/** Walk to (x, y), pathing round trees; repaths when the goal moves. Returns true on arrival. */
function moveTo(s, e, x, y, near = 0) {
  if (near && within(e, { x, y }, near)) { e.path = null; return true; }
  const sp = speedOf(s, e);
  const g = e.pathGoal;
  if (!e.path || !g || ((Math.abs(g[0] - x) + Math.abs(g[1] - y) > T) && s.tick >= e.pathAt)) {
    e.path = lineClear(e.x, e.y, x, y) ? [[x, y]] : (findPath(e.x, e.y, x, y) || [[x, y]]);
    e.pathGoal = [x, y];
    e.pathAt = s.tick + 10;
  }
  const p = e.path;
  if (!p.length) return true;
  const ox = e.x, oy = e.y;
  if (stepTowards(e, p[0][0], p[0][1], sp)) p.shift();
  if (e.x === ox && e.y === oy && p.length) { e.path = null; e.pathAt = s.tick + 4; }
  return p.length === 0;
}
const stunned = (s, e) => s.tick < e.stunUntil || !!e.knock || !!e.capture;

// --- relations -------------------------------------------------------------------------------------

/** Hostile? Wild and gym critters (both neutral) leave each other alone. */
export const hostile = (a, b) => a.team !== b.team && !(a.team < 0 && b.team < 0) && a.team !== NEUTRAL && b.team !== NEUTRAL;
const isUnit = (e) => e.kind === K_TAMER || e.kind === K_CRIT;

/** Structures are protected until the one in front falls: outer → inner → beacon. */
export function isProtected(s, e) {
  if (e.kind === K_ACADEMY) {
    if (e.tier === 1) return false;
    return s.ents.some((o) => o.kind === K_ACADEMY && o.alive && o.team === e.team && o.lane === e.lane && o.tier === 1);
  }
  if (e.kind === K_BEACON) return !s.ents.some((o) => o.kind === K_ACADEMY && !o.alive && o.team === e.team && o.tier === 2);
  return e.kind === K_LODGE;
}
function targetable(s, a, b) {
  if (!b || !b.alive || !b.on || b.capture || !hostile(a, b)) return false;
  if (b.kind === K_LODGE || b.kind === K_TRAINER) return false;
  if ((b.kind === K_ACADEMY || b.kind === K_BEACON) && isProtected(s, b)) return false;
  return true;
}

// --- damage ----------------------------------------------------------------------------------------

/** Damage from a critter: power × attack, reduced by defence, times the element matchup. */
function critDamage(s, src, t, pow, el) {
  const atk = div(src.atk * (100 + (s.tick < src.buffUntil ? src.buffAtk : 0)), 100);
  let def = t.def;
  if (t.kind === K_CRIT && s.tick < t.weakUntil) def = div(def * (100 - t.weakPct), 100);
  let dmg = div(div(pow * atk, 50) * DMG_PCT, 100 + 2 * def);
  const mult = t.kind === K_CRIT && el >= 0 ? matchup(el, t.el) : 100;
  // Critters hit structures a little softer; tamers are fragile.
  if (t.kind === K_ACADEMY || t.kind === K_BEACON) dmg = div(dmg * 70, 100);
  if (t.kind === K_BEACON && minutes(s) >= OVERTIME) dmg = div(dmg * 150, 100);
  return { dmg: imax(1, div(dmg * mult, 100)), mult };
}

/** Apply damage (already computed) to t from src. */
function hurt(s, src, t, dmg, mult = 100) {
  if (!t.alive || !t.on || t.capture) return 0;
  if ((t.kind === K_ACADEMY || t.kind === K_BEACON) && isProtected(s, t)) return 0;
  if (t.shield > 0 && s.tick < t.shieldUntil) {
    const a = imin(t.shield, dmg);
    t.shield -= a; dmg -= a;
  }
  t.hp -= dmg;
  ev(s, { k: 'dmg', id: t.id, n: dmg, m: mult });
  if (src) {
    t.hitBy = src.id; t.hitAt = s.tick;
    if (t.kind === K_CRIT && t.role >= R_WILD && !t.aggro) t.aggro = src.id;
    // Hurting a tamer draws its party, and nearby towers, onto the attacker.
    if (t.kind === K_TAMER || (t.kind === K_CRIT && t.role === R_PARTY)) {
      const owner = t.kind === K_TAMER ? t : get(s, t.owner);
      if (owner) owner.hitBy = src.id, owner.hitAt = s.tick;
    }
  }
  if (t.hp <= 0) { t.hp = 0; kill(s, t, src); }
  return dmg;
}

function heal(e, n) { if (e.hp > 0) e.hp = imin(e.maxhp, e.hp + n); }

function giveXP(s, e, xp) {
  if (e.level >= MAX_LEVEL) return;
  if (e.role === R_PARTY && e.team === 1) xp = div(xp * cpuRate(s, 'cpuXp'), 100);
  e.xp += div(xp * (100 + e.xpB), 100);
  let up = false;
  while (e.level < MAX_LEVEL && e.xp >= xpToNext(e.level)) {
    e.xp -= xpToNext(e.level); e.level++; up = true;
    if (MOVE_LEVELS.includes(e.level)) ev(s, { k: 'learn', id: e.id, owner: e.owner, slot: MOVE_LEVELS.indexOf(e.level) });
  }
  if (up) { const before = e.maxhp; refresh(s, e); if (e.hp > 0) e.hp = imin(e.maxhp, e.hp + (e.maxhp - before)); ev(s, { k: 'level', id: e.id, owner: e.owner, level: e.level }); }
  if (e.level >= MAX_LEVEL) e.xp = 0;
}

/** The Finest Four's gold or experience rate (%) now: rises from the start value to the end value over CPU_RAMP minutes. */
export function cpuRate(s, key) {
  const [a, b] = DIFFICULTY[s.diff][key], end = sec(CPU_RAMP * 60);
  return a + div((b - a) * imin(s.tick, end), end);
}

function addGold(s, tm, n) {
  if (!tm) return;
  if (tm.team === 1) n = div(n * cpuRate(s, 'cpuGold'), 100);
  tm.gold += n;
}
/** The tamer behind an attacker (a party critter's owner, or the tamer itself). */
function tamerOf(s, e) {
  if (!e) return null;
  if (e.kind === K_TAMER) return e;
  if (e.kind === K_CRIT && e.role === R_PARTY) return get(s, e.owner) || null;
  return null;
}

function kill(s, t, src) {
  const team = src ? src.team : -9;
  if (t.kind === K_CRIT) {
    // Experience for the victors' party critters nearby (or the killer alone).
    if (team >= 0) {
      const xp = xpFor(t.level, t.rarity) * (t.role === R_LANE ? 1 : 2);
      const near = s.ents.filter((o) => o.kind === K_CRIT && o.role === R_PARTY && o.on && o.team === team && within(o, t, tiles(XP_RANGE)));
      if (!near.length && src && src.kind === K_CRIT && src.role === R_PARTY) near.push(src);
      for (const o of near) giveXP(s, o, div(xp, near.length) + div(xp, 4 * near.length));
      const tm = tamerOf(s, src);
      if (tm) {
        if (t.role === R_LANE) addGold(s, tm, BOUNTY.lane);
        else if (t.role >= R_WILD) addGold(s, tm, BOUNTY.wild + BOUNTY.wildPerLevel * t.level);
        else if (t.role === R_PARTY) { addGold(s, tm, BOUNTY.critter); tm.kos++; s.teams[team].kos++; }
      }
    }
    ev(s, { k: 'ko', id: t.id, by: src ? src.id : 0, role: t.role, species: t.species, x: t.x, y: t.y, owner: t.owner, team: t.team });
    if (t.role === R_PARTY) { faint(s, t); return; }
    t.alive = false; t.on = false;
    if (t.role === R_LANE) trainerLost(s, t);
    if (t.role === R_WILD) groveLost(s, t);
    if (t.role === R_GYM) gymLost(s, t, team);
    return;
  }
  if (t.kind === K_TAMER) {
    t.on = false; t.deaths++;
    t.respawnAt = s.tick + sec(TAMER.respawn + TAMER.respawnGrow * minutes(s));
    t.path = null; t.order = null;
    for (const id of t.party) { const c = get(s, id); if (c.on) recall(s, c, true); }
    const tm = tamerOf(s, src);
    if (tm) addGold(s, tm, BOUNTY.tamer);
    ev(s, { k: 'down', id: t.id, by: src ? src.id : 0, team: t.team });
    return;
  }
  if (t.kind === K_ACADEMY || t.kind === K_BEACON) {
    t.alive = false; t.on = false;
    const other = 1 - t.team;
    if (t.kind === K_ACADEMY) {
      s.teams[other].towers++;
      for (const tm of s.tamers) if (tm.team === other) addGold(s, tm, BOUNTY.tower);
      ev(s, { k: 'tower', id: t.id, team: t.team, lane: t.lane });
    } else {
      s.over = true; s.winner = other;
      ev(s, { k: 'beacon', team: t.team });
    }
  }
}

/** A party critter faints: back into its orb until it wakes (or is revived at a Lodge). */
function faint(s, e) {
  e.on = false; e.hp = 0; e.queue = []; e.order = null; e.dash = null; e.knock = null; e.burn = null;
  e.faintUntil = 0;
  ev(s, { k: 'faint', id: e.id, owner: e.owner });
}

// --- status effects ---------------------------------------------------------------------------------

function applyEffects(s, src, t, mv, dmg) {
  if (!t.alive || !t.on || t.kind !== K_CRIT) {
    if (mv.drain && src && dmg > 0) heal(src, div(dmg * mv.drain, 100));
    return;
  }
  if (mv.burnT) t.burn = { dps: imax(1, div(dmg * mv.burnT[0], 100)), until: s.tick + mv.burnT[1], src: src ? src.id : 0 };
  if (mv.slowT) { t.slowPct = imax(s.tick < t.slowUntil ? t.slowPct : 0, mv.slowT[0]); t.slowUntil = imax(t.slowUntil, s.tick + mv.slowT[1]); }
  if (mv.stunT) t.stunUntil = imax(t.stunUntil, s.tick + mv.stunT);
  if (mv.weakenT) { t.weakPct = mv.weakenT[0]; t.weakUntil = s.tick + mv.weakenT[1]; }
  if (mv.drain && src && dmg > 0) heal(src, div(dmg * mv.drain, 100));
  if (mv.knockT && src) {
    const d = dist(src, t) || 1;
    knock(s, t, t.x + div((t.x - src.x) * mv.knockT, d), t.y + div((t.y - src.y) * mv.knockT, d), 50);
  }
}
function knock(s, e, x, y, speed) {
  if (e.kind !== K_CRIT) return;
  [x, y] = openNear(x, y);
  const d = isqrt((x - e.x) * (x - e.x) + (y - e.y) * (y - e.y));
  e.knock = { x, y, speed, until: s.tick + div(d + speed - 1, speed) + 2 };
  e.dash = null; e.path = null;
}
function stepKnock(s, e) {
  const k = e.knock, ox = e.x, oy = e.y;
  if (stepTowards(e, k.x, k.y, k.speed) || s.tick >= k.until || (e.x === ox && e.y === oy)) e.knock = null;
}

function stepStatus(s, e) {
  if (e.kind === K_CRIT && e.on) {
    if (e.burn) {
      if (s.tick >= e.burn.until) e.burn = null;
      else if ((s.tick - e.burn.until) % S === 0) hurt(s, get(s, e.burn.src) || null, e, e.burn.dps);
    }
    if (e.shield && s.tick >= e.shieldUntil) e.shield = 0;
    if (e.knock) stepKnock(s, e);
  }
  if (e.kind === K_CRIT && e.role === R_PARTY && !e.on) {
    // In the orb: others recover; fainted critters stay down until the base revives them (or a Revive).
    if (e.hp > 0 && s.tick % S === 0) heal(e, imax(1, div(e.maxhp + div(ORB_REGEN, 2), ORB_REGEN)));
  }
  if (e.capture && s.tick >= e.capture.until) resolveCapture(s, e);
}

// --- moves -------------------------------------------------------------------------------------------

/** Why critter e can't use move `slot` now ('' if it can). */
export function moveError(s, e, slot) {
  if (!e || e.kind !== K_CRIT) return 'No critter';
  if (slot >= movesKnown(e)) return `Learns it at level ${MOVE_LEVELS[slot]}`;
  if (!e.on) return 'Not out';
  if (s.tick < e.mcd[slot]) return 'Not ready';
  return '';
}
export const moveOf = (e, slot) => MOVES[SPECIES[e.species].moves[slot]];

/** Use a move now (range already checked). tg: unit or {x, y}. */
function doMove(s, e, slot, tg) {
  const mv = moveOf(e, slot);
  e.mcd[slot] = s.tick + div(mv.cdT * (100 - e.cdr), 100);
  e.castAt = s.tick;
  const pow = (m) => m.pow || 0;
  const tx = tg ? tg.x : e.x, ty = tg ? tg.y : e.y;
  ev(s, { k: 'cast', id: e.id, mv: mv.key, x: tx, y: ty, tgt: tg && tg.id ? tg.id : 0 });
  switch (mv.kind) {
    case MV.STRIKE: {
      const { dmg, mult } = critDamage(s, e, tg, pow(mv), mv.el);
      const n = hurt(s, e, tg, dmg, mult);
      applyEffects(s, e, tg, mv, n);
      break;
    }
    case MV.BOLT:
      s.projs.push({ k: 'bolt', x: e.x, y: e.y, px: e.x, py: e.y, src: e.id, tgt: tg.id, speed: 70, mv: mv.key, team: e.team, el: mv.el });
      break;
    case MV.DASH:
      e.dash = { tgt: tg.id, speed: imax(60, speedOf(s, e) * 3), mv: mv.key, until: s.tick + sec(1.2) };
      e.path = null;
      break;
    case MV.LINE: {
      const dx = tx - e.x, dy = ty - e.y, d = isqrt(dx * dx + dy * dy) || 1;
      s.projs.push({ k: 'line', x: e.x, y: e.y, px: e.x, py: e.y, src: e.id, dx: div(dx * 1024, d), dy: div(dy * 1024, d), left: mv.rangeT, speed: 80, width: mv.widthT, hits: [], mv: mv.key, team: e.team, el: mv.el });
      break;
    }
    case MV.NOVA:
      burst(s, e, e.x, e.y, mv.radiusT, mv);
      break;
    case MV.BLAST: {
      const dx = tx - e.x, dy = ty - e.y, d = isqrt(dx * dx + dy * dy);
      const r = mv.rangeT;
      const [bx, by] = d > r ? [e.x + div(dx * r, d), e.y + div(dy * r, d)] : [tx, ty];
      s.zones.push({ x: bx, y: by, r: mv.radiusT, at: s.tick + mv.delayT, src: e.id, team: e.team, mv: mv.key });
      ev(s, { k: 'zone', x: bx, y: by, r: mv.radiusT, mv: mv.key, at: s.tick + mv.delayT });
      break;
    }
    case MV.HEAL:
      for (const o of alliesNear(s, e, mv.radiusT)) heal(o, div(o.maxhp * mv.heal, 100));
      break;
    case MV.BUFF:
      for (const o of alliesNear(s, e, mv.radiusT)) { o.buffAtk = mv.buffT.atk || 0; o.buffSpd = mv.buffT.spd || 0; o.buffUntil = s.tick + mv.buffT.durT; }
      break;
    case MV.SHIELD:
      e.shield = div(e.maxhp * mv.shield, 100); e.shieldUntil = s.tick + mv.durT;
      break;
  }
}
function alliesNear(s, e, r) {
  if (r <= 0) return [e];
  return s.ents.filter((o) => o.kind === K_CRIT && o.on && o.team === e.team && (o === e || within(o, e, r)));
}
function burst(s, src, x, y, r, mv) {
  const p = { x, y };
  for (const o of s.ents.slice()) {
    if (!targetable(s, src, o) || !within(o, p, r + o.radius)) continue;
    const { dmg, mult } = critDamage(s, src, o, mv.pow || 0, mv.el);
    const n = hurt(s, src, o, dmg, mult);
    applyEffects(s, src, o, mv, n);
    if (mv.pull && o.alive && o.on && o.kind === K_CRIT) knock(s, o, x + div((o.x - x) * 1, 4), y + div((o.y - y) * 1, 4), 45);
  }
}
function stepZones(s) {
  const keep = [];
  for (const z of s.zones) {
    if (s.tick < z.at) { keep.push(z); continue; }
    const src = get(s, z.src);
    if (src && src.kind === K_CRIT) burst(s, src, z.x, z.y, z.r, MOVES[z.mv]);
    ev(s, { k: 'boom', x: z.x, y: z.y, r: z.r, mv: z.mv });
  }
  s.zones = keep;
}

function stepProjectiles(s) {
  const keep = [];
  for (const p of s.projs) {
    p.px = p.x; p.py = p.y;
    if (p.k === 'line') { if (stepLine(s, p)) keep.push(p); continue; }
    const t = get(s, p.tgt);
    if (!t || !t.alive || (!t.on && p.k !== 'orb')) continue;
    const dx = t.x - p.x, dy = t.y - p.y, d = isqrt(dx * dx + dy * dy);
    if (d > p.speed + div(t.radius, 2)) { p.x += div(dx * p.speed, d); p.y += div(dy * p.speed, d); keep.push(p); continue; }
    const src = get(s, p.src) || null;
    if (p.k === 'shot') {
      if (src && src.alive) { const { dmg, mult } = critDamage(s, src, t, 45, src.el); hurt(s, src, t, dmg, mult); }
    } else if (p.k === 'tshot') {
      hurt(s, src, t, imax(1, div(p.dmg * 100, 100 + t.def)));
    } else if (p.k === 'bolt') {
      if (src && src.alive) { const mv = MOVES[p.mv]; const { dmg, mult } = critDamage(s, src, t, mv.pow, mv.el); const n = hurt(s, src, t, dmg, mult); applyEffects(s, src, t, mv, n); }
    } else if (p.k === 'orb') landOrb(s, p, t);
  }
  s.projs = keep;
}
function stepLine(s, p) {
  const src = get(s, p.src);
  if (!src || !src.alive) return false;
  const step = imin(p.speed, p.left);
  p.x += div(p.dx * step, 1024); p.y += div(p.dy * step, 1024); p.left -= step;
  const mv = MOVES[p.mv];
  for (const e of s.ents) {
    if (!targetable(s, src, e) || p.hits.includes(e.id)) continue;
    const r = p.width + e.radius;
    if (dist2(e, p) > r * r) continue;
    p.hits.push(e.id);
    const { dmg, mult } = critDamage(s, src, e, mv.pow, mv.el);
    const n = hurt(s, src, e, dmg, mult);
    applyEffects(s, src, e, mv, n);
    if (mv.knockT && e.alive && e.on && e.kind === K_CRIT) knock(s, e, e.x + div(p.dx * mv.knockT, 1024), e.y + div(p.dy * mv.knockT, 1024), 50);
    if (!mv.pierce) return false;
  }
  return p.left > 0;
}

// --- capture -----------------------------------------------------------------------------------------

/** Why tamer tm can't throw an orb at wild critter w now ('' if it can). */
export function catchError(s, tm, w) {
  if (!w || w.kind !== K_CRIT || !w.on) return 'No target';
  if (w.role !== R_WILD) return w.role === R_GYM ? 'Gym critters can’t be caught' : 'Only wild critters can be caught';
  if (w.capture) return 'Already being caught';
  if (div(w.hp * 100, w.maxhp) > catchHp(w)) return 'Too strong: weaken it first';
  if (tm.party.length >= PARTY && tm.storage.length >= STORAGE) return 'Party and storage are full';
  if (!within(tm, w, tiles(ORB_RANGE) + 64)) return 'Out of range';
  return '';
}
/** Catch chance % for an orb item against wild critter w. */
export function catchChance(w, it) {
  const hpPct = div(w.hp * 100, w.maxhp);
  const base = RARITY[w.rarity].catch * ITEMS[it].mult;
  return clampi(imax(0, div(base * (140 - hpPct * 2), 10000)) + (CATCH_LOW_LEVEL[w.level] || 0), 5, 95);
}
/** The health % a wild critter must be at or below to be caught (any health for the lowest levels). */
export const catchHp = (w) => (w.level <= CATCH_ANY_LEVEL ? 100 : CATCH_HP);
function landOrb(s, p, t) {
  const tm = get(s, p.src);
  if (!tm || !t.alive || !t.on || t.role !== R_WILD || t.capture) { ev(s, { k: 'miss', x: p.x, y: p.y, owner: p.src }); return; }
  if (div(t.hp * 100, t.maxhp) > catchHp(t)) { ev(s, { k: 'bounce', id: t.id, owner: tm.id }); t.aggro = tm.id; return; }
  t.capture = { by: tm.id, until: s.tick + sec(1.6), chance: catchChance(t, p.it), it: p.it };
  t.dash = null; t.knock = null; t.burn = null;
  ev(s, { k: 'capture', id: t.id, owner: tm.id, chance: t.capture.chance, it: p.it });
}
function resolveCapture(s, w) {
  const c = w.capture, tm = get(s, c.by);
  w.capture = null;
  if (tm && randInt(s, 100) < c.chance && (tm.party.length < PARTY || tm.storage.length < STORAGE)) {
    groveLost(s, w);
    w.burn = null; w.slowUntil = 0; w.stunUntil = 0; w.weakUntil = 0; w.buffUntil = 0;
    w.hp = imax(w.hp, div(w.maxhp, 2));
    tm.catches++; s.teams[tm.team].catches++;
    ev(s, { k: 'caught', id: w.id, owner: tm.id, species: w.species, x: w.x, y: w.y, team: tm.team });
    if (tm.party.length < PARTY) {
      addToParty(s, tm, w);
      // It stays out, fighting for its new tamer.
      w.on = true;
      w.order = null;
    } else {
      tm.storage.push({ species: w.species, level: w.level, xp: w.xp });
      w.alive = false; w.on = false;
    }
    return;
  }
  w.hp = imin(w.maxhp, w.hp + div(w.maxhp, 10));
  if (tm) w.aggro = tm.id;
  ev(s, { k: 'escape', id: w.id, owner: c.by });
}

// --- party control -------------------------------------------------------------------------------------

/** Send party member e out at (x, y) (clamped to the throw range). */
function throwOut(s, tm, e, x, y) {
  if (!tm.on || e.on || e.hp <= 0 || s.tick < e.throwAt) return false;
  const r = tiles(THROW_RANGE), dx = x - tm.x, dy = y - tm.y, d = isqrt(dx * dx + dy * dy);
  if (d > r) { x = tm.x + div(dx * r, d); y = tm.y + div(dy * r, d); }
  [x, y] = openNear(x, y);
  if (!lineClear(tm.x, tm.y, x, y)) [x, y] = openNear(tm.x + div(dx * 64, d || 1), tm.y + div(dy * 64, d || 1));
  e.x = e.px = x; e.y = e.py = y; e.on = true; e.order = null; e.queue = []; e.path = null; e.dash = null; e.knock = null;
  e.stunUntil = s.tick + sec(0.4); e.throwAt = s.tick + sec(1);
  ev(s, { k: 'out', id: e.id, owner: tm.id, x0: tm.x, y0: tm.y, x, y });
  return true;
}
function recall(s, e, force = false) {
  const tm = get(s, e.owner);
  if (!e.on || !tm) return false;
  if (!force && !within(tm, e, tiles(RECALL_RANGE))) return false;
  e.on = false; e.queue = []; e.order = null; e.dash = null; e.knock = null; e.path = null; e.capture = null;
  e.throwAt = s.tick + sec(1.5);
  ev(s, { k: 'recall', id: e.id, owner: e.owner, x: e.x, y: e.y });
  return true;
}

/** Is tamer tm close enough to a Lodge it may use (its own, or a waystation)? */
export function atLodge(s, tm) {
  return s.ents.some((l) => l.kind === K_LODGE && (l.team === tm.team || l.team === NEUTRAL) && within(l, tm, tiles(SHOP_RANGE)));
}
/** Is tamer tm close enough to party member e to give it moves and orders? */
export function inCommand(tm, e) { return tm.on && within(tm, e, tiles(COMMAND_RANGE)); }
/** Is tamer tm at its own team's base Lodge (the healing centre)? */
export function atBase(s, tm) {
  return s.ents.some((l) => l.kind === K_LODGE && l.base && l.team === tm.team && within(l, tm, tiles(SHOP_RANGE)));
}
/** Why tm can't buy item i ('' if it can). */
export function buyError(s, tm, i) {
  const I = ITEMS[i];
  if (!I) return 'No such item';
  if (!tm.on) return 'Down';
  if (!atLodge(s, tm)) return 'Visit a Lodge to shop';
  if (tm.gold < I.cost) return 'Not enough gold';
  if (I.stack) { const b = tm.bag.find((x) => x && x.it === i); if (b && b.n >= I.stack) return 'Stack is full'; if (b) return ''; }
  if (I.kind === 'held' && tm.bag.some((x) => x && x.it === i)) return 'Already carried';
  if (!tm.bag.includes(null)) return 'Bag is full';
  return '';
}
function buy(s, tm, i) {
  if (buyError(s, tm, i)) return;
  const I = ITEMS[i];
  tm.gold -= I.cost;
  const b = I.stack ? tm.bag.find((x) => x && x.it === i) : null;
  if (b) b.n++; else tm.bag[tm.bag.indexOf(null)] = { it: i, n: 1 };
  if (I.kind === 'held') refreshTamer(s, tm);
  ev(s, { k: 'buy', owner: tm.id, it: i });
}
function sell(s, tm, slot) {
  const b = tm.bag[slot];
  if (!b || !atLodge(s, tm)) return;
  const I = ITEMS[b.it];
  tm.gold += div(I.cost * SELL_PCT, 100);
  if (--b.n <= 0) tm.bag[slot] = null;
  if (I.kind === 'held') refreshTamer(s, tm);
}
function takeItem(tm, slot) { const b = tm.bag[slot]; if (b && --b.n <= 0) tm.bag[slot] = null; }

function useItem(s, tm, slot, on) {
  const b = tm.bag[slot];
  if (!b || !tm.on) return;
  const I = ITEMS[b.it];
  if (I.kind === 'orb') {
    const w = get(s, on);
    if (catchError(s, tm, w) || s.tick < tm.orbAt) return;
    takeItem(tm, slot);
    tm.orbAt = s.tick + sec(1);
    s.projs.push({ k: 'orb', x: tm.x, y: tm.y, px: tm.x, py: tm.y, src: tm.id, tgt: w.id, speed: 60, it: b.it, team: tm.team });
    ev(s, { k: 'throwOrb', owner: tm.id, tgt: w.id, it: b.it });
    return;
  }
  const e = get(s, tm.party[on]);
  if (!e) return;
  if (I.kind === 'potion') {
    if (e.hp <= 0 || e.hp >= e.maxhp) return;
    if (e.on && !within(e, tm, tiles(RECALL_RANGE))) return;
    heal(e, div(e.maxhp * I.heal, 100));
  } else if (I.kind === 'revive') {
    if (e.hp > 0) return;
    e.hp = div(e.maxhp, 2); e.faintUntil = 0;
  } else return;
  takeItem(tm, slot);
  ev(s, { k: 'item', owner: tm.id, it: b.it, id: e.id });
}

function swap(s, tm, member, stored) {
  const e = get(s, tm.party[member]), rec = tm.storage[stored];
  if (!e || !rec || e.on || !atLodge(s, tm)) return;
  const out = { species: e.species, level: e.level, xp: e.xp };
  e.species = rec.species; e.level = rec.level; e.xp = rec.xp;
  const sp = SPECIES[e.species];
  e.el = sp.el; e.rarity = sp.rarity; e.radius = tiles(sp.rarity >= 2 ? 0.55 : 0.42);
  e.mcd = [0, 0, 0, 0]; e.maxhp = 1; e.hp = 1;
  refresh(s, e); e.hp = e.maxhp; e.faintUntil = 0;
  tm.storage[stored] = out;
  ev(s, { k: 'swap', owner: tm.id, id: e.id });
}

function applyCommand(s, slot, data) {
  const P = s.players[slot];
  if (!P || P.left) return;
  const tm = get(s, P.tamer);
  if (!tm) return;
  if (data.length === 0) { P.left = true; tm.ctrl = -1; ev(s, { k: 'left', id: tm.id }); return; }
  const c = decodeCmd(data);
  if (!c) return;
  tamerCommand(s, tm, c);
}

/** One command for tamer tm (players' and bots' share this path). */
function tamerCommand(s, tm, c) {
  const member = (i) => (i >= 0 && i < tm.party.length ? get(s, tm.party[i]) : null);
  switch (c.op) {
    case C.MOVE: if (tm.on) { tm.order = { x: clampi(c.x, 0, N * T - 1), y: clampi(c.y, 0, N * T - 1) }; tm.path = null; } break;
    case C.STOP: tm.order = null; tm.path = null; for (const id of tm.party) { const e = get(s, id); e.order = null; e.queue = []; } break;
    case C.ORDER:
      for (let i = 0; i < tm.party.length; i++) {
        if (!(c.mask & (1 << i))) continue;
        const e = member(i);
        if (!e.on || (c.mode !== ORD.FOLLOW && !inCommand(tm, e))) continue;
        if (c.mode === ORD.ATTACK && c.target) { const t = get(s, c.target); if (targetable(s, e, t)) e.order = { t: ORD.ATTACK, id: t.id }; }
        else if (c.mode === ORD.MOVE && c.x !== undefined) e.order = { t: ORD.MOVE, x: c.x, y: c.y };
        else e.order = null;
        e.path = null;
      }
      break;
    case C.CAST: {
      const e = member(c.member);
      if (!e || !e.on || c.slot > 3 || c.slot >= movesKnown(e) || !inCommand(tm, e)) break;
      if (e.queue.length >= 3) e.queue.shift();
      e.queue.push({ slot: c.slot, id: c.target || 0, x: c.x, y: c.y });
      break;
    }
    case C.THROW: { const e = member(c.member); if (e) throwOut(s, tm, e, c.x, c.y); break; }
    case C.RECALL: { const e = member(c.member); if (e) recall(s, e); break; }
    case C.AUTO: { const e = member(c.member); if (e) e.auto = c.on; break; }
    case C.BUY: buy(s, tm, c.item); break;
    case C.SELL: sell(s, tm, c.slot); break;
    case C.USE: useItem(s, tm, c.slot, c.on); break;
    case C.SWAP: swap(s, tm, c.member, c.stored); break;
  }
}

// --- unit behaviour ------------------------------------------------------------------------------------

const attackRange = (e) => tiles(SPECIES[e.species].ranged ? RANGED_RANGE : MELEE_RANGE);
const gap = (a, b) => imax(0, dist(a, b) - a.radius - b.radius);

/** Chase and hit target t with basic attacks. Returns false if t is gone. */
function fight(s, e, t) {
  if (!targetable(s, e, t)) return false;
  const r = attackRange(e);
  if (gap(e, t) > r) { moveTo(s, e, t.x, t.y); return true; }
  e.path = null;
  if (s.tick >= e.atkAt) {
    e.atkAt = s.tick + sec(ATTACK_CD);
    e.tgt = t.id;
    ev(s, { k: 'atk', id: e.id, tgt: t.id });
    if (SPECIES[e.species].ranged) s.projs.push({ k: 'shot', x: e.x, y: e.y, px: e.x, py: e.y, src: e.id, tgt: t.id, speed: 75, team: e.team, el: e.el });
    else { const { dmg, mult } = critDamage(s, e, t, 45, e.el); hurt(s, e, t, dmg, mult); }
  }
  return true;
}

/** Try the head of the move queue: walk into range, then use it. Returns true while busy with it. */
function runQueue(s, e) {
  const q = e.queue[0];
  if (!q) return false;
  const mv = moveOf(e, q.slot);
  const need = moveTarget(mv);
  let tg = null;
  if (need === 'unit') { tg = get(s, q.id); if (!targetable(s, e, tg)) { e.queue.shift(); return false; } }
  else if (need === 'point') tg = q.id ? (get(s, q.id) || null) : { x: q.x ?? e.x, y: q.y ?? e.y };
  if (need === 'point' && (!tg || (tg.id && !tg.on))) tg = { x: q.x ?? e.x, y: q.y ?? e.y };
  if (s.tick < e.mcd[q.slot]) {
    // Waiting for it: keep hitting what it's aimed at.
    if (need === 'unit') fight(s, e, tg);
    return true;
  }
  if (need === 'unit') {
    const r = mv.kind === MV.STRIKE ? mv.rangeT : mv.rangeT;
    if (gap(e, tg) > r) { moveTo(s, e, tg.x, tg.y); return true; }
  } else if (need === 'point' && mv.kind === MV.LINE) {
    // Lines go out from here, any distance.
  } else if (need === 'point' && dist(e, tg) > mv.rangeT + tiles(1)) { moveTo(s, e, tg.x, tg.y); return true; }
  e.queue.shift();
  doMove(s, e, q.slot, need === 'none' ? null : tg);
  return true;
}

/** Auto moves: a critter in a fight uses whatever is ready (not on wild critters: you may want to catch them). */
function autoMoves(s, e, t) {
  if (s.tick - e.castAt < sec(1.5)) return;
  const known = movesKnown(e);
  for (let i = known - 1; i >= 0; i--) {
    if (s.tick < e.mcd[i]) continue;
    const mv = moveOf(e, i), need = moveTarget(mv);
    if (mv.kind === MV.HEAL) { if (alliesNear(s, e, mv.radiusT).some((o) => o.hp * 100 < o.maxhp * 60)) { doMove(s, e, i, null); return; } continue; }
    if (mv.kind === MV.SHIELD) { if (e.hp * 100 < e.maxhp * 75) { doMove(s, e, i, null); return; } continue; }
    if (mv.kind === MV.BUFF) { doMove(s, e, i, null); return; }
    if (!t || t.role === R_WILD && e.role === R_PARTY) continue;
    if (t.kind !== K_CRIT && t.kind !== K_TAMER && mv.kind !== MV.BOLT && mv.kind !== MV.STRIKE) continue;
    if (mv.kind === MV.NOVA) { if (within(e, t, mv.radiusT + t.radius)) { doMove(s, e, i, null); return; } continue; }
    if (need === 'unit') { if (gap(e, t) <= mv.rangeT) { doMove(s, e, i, t); return; } continue; }
    if (need === 'point') { if (dist(e, t) <= mv.rangeT) { doMove(s, e, i, t); return; } continue; }
  }
}

/** Nearest hostile within r of (around), by priority. */
function scan(s, e, around, r, pick) {
  let best = null, bd = Infinity, bp = 99;
  for (const o of s.ents) {
    if (!targetable(s, e, o)) continue;
    const d = dist2(o, around);
    if (d > r * r) continue;
    const p = pick ? pick(o) : 0;
    if (p < 0) continue;
    if (p < bp || (p === bp && d < bd)) { best = o; bd = d; bp = p; }
  }
  return best;
}

function stepDash(s, e) {
  const d = e.dash, t = get(s, d.tgt);
  if (!t || !targetable(s, e, t) || s.tick > d.until) { e.dash = null; return; }
  if (gap(e, t) <= tiles(0.4) || stepTowards(e, t.x, t.y, d.speed)) {
    e.dash = null;
    const mv = MOVES[d.mv];
    const { dmg, mult } = critDamage(s, e, t, mv.pow, mv.el);
    const n = hurt(s, e, t, dmg, mult);
    applyEffects(s, e, t, mv, n);
  }
}

function stepPartyCritter(s, e) {
  const tm = get(s, e.owner);
  if (!tm || !tm.on) { recall(s, e, true); return; }
  if (e.dash) { stepDash(s, e); return; }
  if (stunned(s, e)) return;
  // Too far from the tamer: drop everything and come back.
  const far = !within(e, tm, tiles(LEASH + (e.order ? 5 : 0)));
  if (far) { e.order = null; e.queue = []; moveTo(s, e, tm.x, tm.y); return; }
  if (runQueue(s, e)) return;
  let t = null;
  if (e.order && e.order.t === ORD.ATTACK) {
    t = get(s, e.order.id);
    if (!targetable(s, e, t)) { e.order = null; t = null; }
  }
  if (e.order && e.order.t === ORD.MOVE) {
    if (moveTo(s, e, e.order.x, e.order.y, tiles(0.4))) e.order = { t: 3, x: e.order.x, y: e.order.y }; // hold there
    return;
  }
  const holding = e.order && e.order.t === 3;
  if (!t) {
    // Defend: whoever hit the tamer or this critter lately, then nearby enemies (not wild ones unless they're after us).
    if ((s.tick + e.id) % 5 === 0 || !targetable(s, e, get(s, e.tgt))) {
      const recent = (id, at) => (s.tick - at < sec(3) ? get(s, id) : null);
      let pick = recent(e.hitBy, e.hitAt) || recent(tm.hitBy, tm.hitAt);
      if (pick && !targetable(s, e, pick)) pick = null;
      if (!pick) pick = scan(s, e, holding ? e : tm, tiles(holding ? 5 : 6.5), (o) => {
        if (o.kind === K_CRIT && (o.role === R_WILD || o.role === R_GYM)) return o.aggro && (o.aggro === e.id || get(s, o.aggro)?.team === e.team) ? 1 : -1;
        if (o.kind === K_CRIT) return o.role === R_PARTY ? 0 : 1;
        if (o.kind === K_TAMER) return 2;
        return 3;
      });
      e.tgt = pick ? pick.id : 0;
    }
    t = get(s, e.tgt);
    if (t && !targetable(s, e, t)) { t = null; e.tgt = 0; }
  }
  if (t) {
    if (e.auto) autoMoves(s, e, t);
    if (!e.dash) fight(s, e, t);
    return;
  }
  if (e.auto && s.tick % 10 === 0) autoMoves(s, e, null);
  if (holding) return;
  // Follow: a loose formation beside the tamer.
  const k = e.member, ox = [-110, 110, 0][k] || 0, oy = [70, 70, 140][k] || 0;
  const fx = tm.x + (tm.team ? -ox : ox), fy = tm.y + (tm.team ? -oy : oy);
  if (!within(e, { x: fx, y: fy }, tiles(1.2))) moveTo(s, e, fx, fy, tiles(0.5));
  else e.path = null;
}

function laneWaypoint(e) {
  const L = buildMap().lanes[e.lane];
  const i = e.team === 0 ? e.wp : L.length - 1 - e.wp;
  return L[clampi(i, 0, L.length - 1)];
}
function stepLaneCritter(s, e) {
  if (e.dash) { stepDash(s, e); return; }
  if (stunned(s, e)) return;
  let t = get(s, e.tgt);
  if ((s.tick + e.id) % 6 === 0 || !targetable(s, e, t)) {
    const recent = s.tick - e.hitAt < sec(2) ? get(s, e.hitBy) : null;
    t = recent && targetable(s, e, recent) && within(e, recent, tiles(7)) ? recent : scan(s, e, e, tiles(6), (o) => {
      if (o.kind === K_CRIT && o.role === R_LANE) return 0;
      if (o.kind === K_CRIT) return o.role === R_PARTY ? 1 : -1;
      if (o.kind === K_TAMER) return 2;
      return 3;
    });
    e.tgt = t ? t.id : 0;
  }
  if (t) {
    if (s.tick % 20 === e.id % 20) autoMoves(s, e, t);
    if (!e.dash) fight(s, e, t);
    return;
  }
  const L = buildMap().lanes[e.lane];
  const [wx, wy] = laneWaypoint(e);
  if (within(e, { x: wx, y: wy }, tiles(1.5)) && e.wp < L.length - 1) e.wp++;
  moveTo(s, e, wx, wy);
}

/** Wild and gym critters: wander at home; fight whoever provokes them; give up and go home past the leash. */
function stepNeutralCritter(s, e) {
  if (e.dash) { stepDash(s, e); return; }
  if (stunned(s, e)) return;
  const home = e.home, leash = tiles(e.role === R_GYM ? 6.5 : e.role === R_GUARD ? GUARD.leash : e.rarity === 3 ? 7 : 5);
  let t = get(s, e.aggro);
  if (t && (!targetable(s, e, t) || !within(t, home, leash + tiles(2)))) {
    // Switch to someone else on the same side who is close, else give up.
    const alt = scan(s, e, e, tiles(3), (o) => (o.team === t?.team && (o.kind === K_CRIT || o.kind === K_TAMER) ? 0 : -1));
    e.aggro = alt && within(alt, home, leash) ? alt.id : 0;
    t = get(s, e.aggro);
  }
  if ((e.role === R_GYM || e.role === R_GUARD) && !t && (s.tick + e.id) % 8 === 0) {
    // Gym critters challenge anyone who steps into the arena; academy guards anyone who comes near.
    const c = scan(s, e, home, tiles(e.role === R_GUARD ? GUARD.sight : 3.5), (o) => (o.kind === K_CRIT ? 0 : o.kind === K_TAMER ? 1 : -1));
    if (c) { e.aggro = c.id; t = c; }
  }
  if (t) {
    autoMoves(s, e, t);
    if (!e.dash) fight(s, e, t);
    if (!within(e, home, leash)) { e.aggro = 0; e.path = null; }
    return;
  }
  // Calm: go home, heal, wander a little.
  if (!within(e, home, tiles(2.5))) { moveTo(s, e, home.x, home.y, tiles(1)); heal(e, imax(1, div(e.maxhp, 60))); return; }
  if (s.tick % S === 0) heal(e, imax(1, div(e.maxhp, 25)));
  if (s.tick >= e.wanderAt) {
    e.wanderAt = s.tick + sec(3) + randInt(s, sec(4));
    e.wander = [home.x + randInt(s, tiles(4)) - tiles(2), home.y + randInt(s, tiles(4)) - tiles(2)];
  }
  if (e.wander && !blockedAt(e.wander[0], e.wander[1])) {
    const sp = div(speedOf(s, e), 3);
    if (stepTowards(e, e.wander[0], e.wander[1], sp)) e.wander = null;
  }
}

function stepTamer(s, tm) {
  if (!tm.on) {
    if (s.tick >= tm.respawnAt) {
      const [lx, ly] = buildMap().lodges[tm.team];
      tm.x = tm.px = lx + (tm.team ? -130 : 130); tm.y = tm.py = ly + (tm.team ? 130 : -130);
      tm.on = true; tm.hp = tm.maxhp; tm.order = null;
      ev(s, { k: 'respawn', id: tm.id });
    }
    return;
  }
  if (tm.order) { if (moveTo(s, tm, tm.order.x, tm.order.y)) tm.order = null; }
  // Health grows with the match; slow regeneration.
  const max = TAMER.hp + TAMER.hpGrow * minutes(s);
  if (max !== tm.maxhp) { tm.hp += max - tm.maxhp; tm.maxhp = max; }
  if (s.tick % S === 0) {
    heal(tm, 4);
    let g = PASSIVE_GOLD;
    for (const b of tm.bag) if (b && ITEMS[b.it].gold) g += ITEMS[b.it].gold;
    addGold(s, tm, g);
  }
}

function stepTower(s, e) {
  if (e.kind === K_ACADEMY) academyDuty(s, e);
  if (!TOWERS_ATTACK) return;
  const dmg = (e.kind === K_BEACON ? BEACON.dmg : ACADEMY.dmg) + ACADEMY.dmgGrow * minutes(s);
  const range = tiles(e.kind === K_BEACON ? BEACON.range : ACADEMY.range);
  if (s.tick < e.atkAt) return;
  let t = get(s, e.tgt);
  if (!t || !targetable(s, e, t) || !within(e, t, range + t.radius) || (s.tick + e.id) % 10 === 0) {
    // Whoever is hurting a tamer of ours in range, else lane critters, then critters, then tamers.
    t = scan(s, e, e, range, (o) => {
      if (o.kind === K_CRIT && o.role === R_PARTY && s.tamers.some((tm) => tm.team === e.team && tm.hitBy === o.id && s.tick - tm.hitAt < sec(2))) return 0;
      if (o.kind === K_CRIT) return o.role === R_LANE ? 1 : 2;
      if (o.kind === K_TAMER) return 3;
      return -1;
    });
    e.tgt = t ? t.id : 0;
  }
  if (!t) return;
  e.atkAt = s.tick + sec(ACADEMY.cd);
  s.projs.push({ k: 'tshot', x: e.x, y: e.y, px: e.x, py: e.y, src: e.id, tgt: t.id, speed: 90, dmg, team: e.team });
  ev(s, { k: 'tatk', id: e.id, tgt: t.id });
}

/** Lodges heal the party of tamers nearby; only the base Lodge wakes fainted critters. */
function stepLodge(s, l) {
  if (s.tick % 5 !== 0) return;
  const r = tiles(SHOP_RANGE);
  for (const tm of s.tamers) {
    if (!tm.on || !(l.team === tm.team || l.team === NEUTRAL) || !within(l, tm, r)) continue;
    if (l.base && within(l, tm, tiles(HEAL_RANGE))) healingMachine(s, l, tm);
    heal(tm, div(tm.maxhp, 15));
    for (const id of tm.party) {
      const e = get(s, id);
      if (e.on && !within(e, l, r + tiles(3))) continue;
      if (e.hp <= 0) { if (l.base) { e.hp = div(e.maxhp, 4); ev(s, { k: 'wake', id: e.id, owner: tm.id }); } }
      else heal(e, div(e.maxhp, 12));
    }
  }
  if (TOWERS_ATTACK && l.base && minutes(s) < OVERTIME) for (const o of s.ents) {
    if (o.team === l.team || o.team < 0 || !isUnit(o) || !o.on || !within(o, l, tiles(9))) continue;
    hurt(s, null, o, imax(30, div(o.maxhp, 6)));
  }
}

/**
 * The base Lodge's healing machine: a tamer who walks up to it has every
 * critter in its orbs healed to full (fainted ones too).
 */
function healingMachine(s, l, tm) {
  let n = 0, need = false;
  for (const id of tm.party) {
    const e = get(s, id);
    if (e.on) continue;
    n++;
    if (e.hp < e.maxhp) need = true;
  }
  if (!need) return;
  for (const id of tm.party) {
    const e = get(s, id);
    if (e.on) continue;
    e.hp = e.maxhp; e.faintUntil = 0; e.burn = null; e.slowUntil = 0; e.stunUntil = 0; e.weakUntil = 0;
  }
  ev(s, { k: 'healed', owner: tm.id, lodge: l.id, n });
}

// --- world: waves, groves, gyms -------------------------------------------------------------------------

/** A wave is called: every rested lane trainer marches out with a fresh critter. */
function spawnWave(s) {
  s.wave++;
  const L0 = LANE_LEVEL(minutes(s));
  for (const tr of s.ents) {
    if (tr.kind !== K_TRAINER || tr.state !== TR_REST || s.tick < tr.restUntil) continue;
    const L = L0 + ACADEMY_LEVEL * s.teams[tr.team].towers;
    const home = get(s, tr.home);
    if (!home) continue;
    // Step out of the door on the lane side, and send the critter out ahead.
    const pts = buildMap().lanes[tr.lane];
    const wp = nearestWaypoint(tr.team, pts, home.x, home.y);
    const ahead = pts[tr.team === 0 ? imin(pts.length - 1, wp + 1) : imax(0, pts.length - 2 - wp)];
    const [x, y] = openNear(home.x + div((ahead[0] - home.x) * 25, 100) + randInt(s, 60) - 30, home.y + div((ahead[1] - home.y) * 25, 100) + randInt(s, 60) - 30);
    tr.x = tr.px = x; tr.y = tr.py = y; tr.on = true; tr.state = TR_MARCH; tr.path = null;
    const [cx, cy] = openNear(x + div((ahead[0] - x) * 12, 100), y + div((ahead[1] - y) * 12, 100));
    const e = newCritter(s, SPECIES_BY_NAME[LANE_UNITS[tr.unit]], L, tr.team, R_LANE, cx, cy);
    e.lane = tr.lane; e.wp = wp + 1; e.trainer = tr.id;
    e.stunUntil = s.tick + sec(0.4);
    tr.crit = e.id;
    ev(s, { k: 'out', id: e.id, owner: tr.id, x0: x, y0: y, x: cx, y: cy });
  }
}
/** Index (counted from this team's end of the lane) of the waypoint nearest (x, y). */
function nearestWaypoint(team, pts, x, y) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [px, py] = pts[team === 0 ? i : pts.length - 1 - i], dx = px - x, dy = py - y, d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
/** A lane critter was knocked out: its trainer calls it back and heads home. */
function trainerLost(s, e) {
  const tr = get(s, e.trainer);
  if (!tr || tr.crit !== e.id) return;
  tr.crit = 0; tr.state = TR_RETURN; tr.path = null; tr.goal = 0;
}
/** Where a trainer rests: its home academy if it stands, else the nearest academy of its side, else the base. */
function restPlace(s, tr) {
  const home = get(s, tr.home);
  if (home && home.alive && home.kind === K_ACADEMY) return home;
  let best = null, bd = Infinity;
  for (const o of s.ents) {
    if (o.kind !== K_ACADEMY || !o.alive || o.team !== tr.team) continue;
    const d = dist2(o, tr);
    if (d < bd) { bd = d; best = o; }
  }
  return best || s.ents.find((o) => o.kind === K_BEACON && o.team === tr.team);
}
function stepTrainer(s, tr) {
  if (tr.state === TR_REST) {
    // The academy fell while we rested: walk out of the rubble to the next one.
    const home = get(s, tr.home);
    if (home && !home.alive) {
      const [x, y] = openNear(home.x + (tr.team ? -1 : 1) * tiles(1.5), home.y + (tr.team ? 1 : -1) * tiles(1.5));
      tr.x = tr.px = x; tr.y = tr.py = y; tr.on = true; tr.state = TR_RETURN; tr.goal = 0; tr.path = null;
    }
    return;
  }
  if (tr.state === TR_MARCH) {
    const c = get(s, tr.crit);
    if (!c || !c.alive) { tr.crit = 0; tr.state = TR_RETURN; tr.goal = 0; return; }
    // Keep a little behind the critter, on our side of it.
    const L = buildMap().lanes[tr.lane], back = L[tr.team === 0 ? 0 : L.length - 1];
    const dx = back[0] - c.x, dy = back[1] - c.y, d = isqrt(dx * dx + dy * dy) || 1, f = tiles(TRAINER.follow);
    const fx = c.x + div(dx * f, d), fy = c.y + div(dy * f, d);
    if (!within(tr, { x: fx, y: fy }, tiles(0.6))) moveTo(s, tr, fx, fy, tiles(0.4));
    return;
  }
  if (tr.state === TR_RETURN) {
    const r = restPlace(s, tr);
    if (!r) return;
    if (tr.goal !== r.id) { tr.goal = r.id; tr.path = null; }
    if (moveTo(s, tr, r.x, r.y, r.radius + tiles(0.6)) || within(tr, r, r.radius + tiles(0.9))) {
      tr.on = false; tr.state = TR_REST; tr.restUntil = s.tick + sec(TRAINER.rest); tr.path = null;
      if (tr.home !== r.id) { tr.home = r.id; if (r.kind === K_ACADEMY) tr.lane = r.lane; }
      ev(s, { k: 'home', id: tr.id });
    }
  }
}

/** The unit direction from an academy towards its lane (the west lane runs north-south beside it, the south lane east-west). */
export const laneSide = (e) => (e.lane === 0 ? [-1, 0] : [0, 1]).map((v) => (e.team === 0 ? v : -v));

/** An academy heals friendly critters nearby once a second and keeps its resident leader's guard critter out. */
function academyDuty(s, e) {
  if ((s.tick + e.id) % S === 0) for (const o of s.ents) {
    if (o.kind === K_CRIT && o.alive && o.on && o.team === e.team && o.hp > 0 && within(o, e, tiles(ACADEMY.healRange))) heal(o, imax(1, div(o.maxhp * ACADEMY.heal, 100)));
  }
  const g = get(s, e.guard);
  if (g && g.alive) return;
  if (e.guard) { e.guard = 0; e.guardAt = s.tick + sec(GUARD.respawn); }
  if (s.tick < e.guardAt) return;
  const [dx, dy] = laneSide(e), [x, y] = openNear(e.x + dx * tiles(2.2), e.y + dy * tiles(2.2));
  const c = newCritter(s, SPECIES_BY_NAME[GUARD.species[e.team][e.lane * 2 + e.tier - 1]], LANE_LEVEL(minutes(s)) + GUARD.lvl, e.team, R_GUARD, x, y);
  c.home = { x, y }; c.academy = e.id; e.guard = c.id;
}

function spawnGrove(s, gi) {
  const map = buildMap(), g = map.groves[gi], m = minutes(s);
  const base = [1, 5, 9, 14][g.tier] + div(m * (g.tier === 3 ? 1 : 2), g.tier === 3 ? 4 : 5);
  const n = g.tier === 3 ? 1 : g.tier === 2 ? 1 : 2;
  for (let k = 0; k < n; k++) {
    const species = g.pool[randInt(s, g.pool.length)];
    const [x, y] = openNear(g.x + randInt(s, tiles(3)) - tiles(1.5), g.y + randInt(s, tiles(3)) - tiles(1.5));
    const e = newCritter(s, species, base + (g.tier ? randInt(s, 2) : 0), WILD, R_WILD, x, y);
    e.home = { x: g.x, y: g.y }; e.grove = gi;
  }
  s.groves[gi].alive = n;
  if (g.tier === 3) ev(s, { k: 'legend', x: g.x, y: g.y });
}
function groveLost(s, e) {
  if (e.grove < 0) return;
  const G = s.groves[e.grove], g = buildMap().groves[e.grove];
  e.grove = -1;
  if (--G.alive <= 0) { G.alive = 0; G.respawnAt = s.tick + sec(g.tier === 3 ? LEGEND_EVERY : WILD_RESPAWN + g.tier * 15); }
}

function openGym(s, gi) {
  const map = buildMap(), g = map.gyms[gi], G = s.gyms[gi], def = GYMS[g.gym];
  G.open = 1; G.level = GYM_LEVEL(minutes(s)); G.left = def.team.length;
  def.team.forEach((name, k) => {
    const [x, y] = openNear(g.x + (k - 1) * tiles(1.6), g.y + tiles(0.5));
    const e = newCritter(s, SPECIES_BY_NAME[name], G.level + k, GYM_TEAM, R_GYM, x, y);
    e.home = { x: g.x, y: g.y }; e.gym = gi;
  });
  ev(s, { k: 'gymOpen', gym: gi });
}
function gymLost(s, e, team) {
  const G = s.gyms[e.gym];
  if (--G.left > 0) return;
  G.open = 0;
  const gi = e.gym, gym = buildMap().gyms[gi].gym;
  if (team >= 0) {
    G.won[team] = 1;
    if (!s.teams[team].badges[gym]) {
      s.teams[team].badges[gym] = 1;
      for (const o of s.ents) if (o.kind === K_CRIT && o.team === team) refresh(s, o);
      for (const tm of s.tamers) if (tm.team === team) addGold(s, tm, BADGE_GOLD);
    }
    ev(s, { k: 'badge', gym: gi, badge: gym, team });
  }
  // Reopens later for whoever hasn't won it yet.
  G.reopenAt = G.won[0] && G.won[1] ? 0 : s.tick + sec(GYM_REOPEN);
}

// --- bots ---------------------------------------------------------------------------------------------

const out = (s, tm) => tm.party.map((id) => get(s, id)).filter((e) => e.on);
const partyHealth = (s, tm) => {
  let hp = 0, max = 0;
  for (const id of tm.party) { const e = get(s, id); hp += imax(0, e.hp); max += e.maxhp; }
  return max ? div(hp * 100, max) : 0;
};
const partyLevel = (s, tm) => {
  let n = 0, l = 0;
  for (const id of tm.party) { const e = get(s, id); l += e.level; n++; }
  return n ? div(l, n) : 0;
};
const bagCount = (tm, kind) => tm.bag.reduce((n, b) => n + (b && ITEMS[b.it].kind === kind ? b.n : 0), 0);
const bagSlot = (tm, pred) => tm.bag.findIndex((b) => b && pred(ITEMS[b.it], b.it));
const BOT_BUILD = [7, 12, 8, 11, 9, 13, 10];

function botCmd(s, tm, c) { tamerCommand(s, tm, c); }
function botShop(s, tm) {
  if (!atLodge(s, tm)) return;
  // Swap stronger stored critters in.
  tm.storage.forEach((rec, j) => {
    let worst = -1, wl = 999;
    tm.party.forEach((id, i) => { const e = get(s, id); if (!e.on && e.level + e.rarity * 2 < wl) { wl = e.level + e.rarity * 2; worst = i; } });
    if (worst >= 0 && rec.level + SPECIES[rec.species].rarity * 2 > wl + 1) swap(s, tm, worst, j);
  });
  for (let k = 0; k < 4; k++) {
    if (bagCount(tm, 'orb') < 2 && !buyError(s, tm, IT.SILVER) && tm.gold > 2200) { buy(s, tm, IT.SILVER); continue; }
    if (bagCount(tm, 'orb') < 2 && !buyError(s, tm, IT.LURE)) { buy(s, tm, IT.LURE); continue; }
    if (bagCount(tm, 'potion') < 2 && !buyError(s, tm, IT.POTION)) { buy(s, tm, IT.POTION); continue; }
    const next = BOT_BUILD.find((i) => !tm.bag.some((b) => b && b.it === i));
    if (next !== undefined && !buyError(s, tm, next)) { buy(s, tm, next); continue; }
    break;
  }
}

/** Where a lane's fight is: the foremost allied lane critter, else just in front of our outer tower. */
function laneFront(s, tm, lane) {
  let best = null, bw = -1;
  for (const e of s.ents) {
    if (e.kind !== K_CRIT || e.role !== R_LANE || !e.on || e.team !== tm.team || e.lane !== lane) continue;
    if (e.wp > bw) { bw = e.wp; best = e; }
  }
  if (best) return { x: best.x, y: best.y };
  const L = buildMap().lanes[lane], i = tm.team === 0 ? 2 : L.length - 3;
  return { x: L[i][0], y: L[i][1] };
}

function botThink(s, tm) {
  if (!tm.on) return;
  const B = tm.bot;
  const party = tm.party.map((id) => get(s, id));
  const ph = partyHealth(s, tm), awake = party.filter((e) => e.hp > 0);
  // Heal up and shop at home.
  const lodge = buildMap().lodges[tm.team];
  if (B.home) {
    botShop(s, tm);
    if (ph >= 95 && tm.hp * 100 >= tm.maxhp * 90) B.home = false;
    else { for (const e of party) if (e.on) recall(s, e); if (!within(tm, { x: lodge[0], y: lodge[1] }, tiles(3))) botMove(s, tm, lodge[0], lodge[1]); return; }
  }
  if (ph < 30 || awake.length * 2 < party.length || tm.hp * 100 < tm.maxhp * 35) {
    // Patch up with potions before giving up.
    const pi = bagSlot(tm, (I) => I.kind === 'potion');
    const hurtOne = party.findIndex((e) => e.hp > 0 && e.hp * 100 < e.maxhp * 45);
    if (pi >= 0 && hurtOne >= 0 && ph >= 20) useItem(s, tm, pi, hurtOne);
    else { B.home = true; B.quarry = 0; return; }
  }
  // Everyone who can fight goes out.
  party.forEach((e, i) => { if (!e.on && e.hp > 0 && s.tick >= e.throwAt && e.hp * 100 > e.maxhp * 40) throwOut(s, tm, e, tm.x + (i - 1) * 100, tm.y + (tm.team ? 100 : -100)); });
  // Weak critters come back in to recover.
  party.forEach((e) => { if (e.on && e.hp * 100 < e.maxhp * 20 && e.role === R_PARTY) recall(s, e); });
  const lvl = partyLevel(s, tm), strength = lvl * party.length;
  const m = minutes(s);
  // Catching: when the party has room or there is something better out there.
  if (B.quarry) {
    const w = get(s, B.quarry);
    if (!w || !w.on || w.role !== R_WILD || s.tick > B.quarryAt) { B.quarry = 0; }
    else {
      const orb = bagSlot(tm, (I) => I.kind === 'orb');
      if (orb < 0) { B.quarry = 0; return; }
      const hpPct = div(w.hp * 100, w.maxhp);
      if (catchChance(w, IT.LURE) >= 50 || hpPct <= CATCH_HP - 8 || (hpPct <= CATCH_HP && w.rarity >= 2)) {
        for (const e of out(s, tm)) { e.order = null; e.tgt = 0; e.queue = []; }
        // Back the party off while the orb flies.
        for (const e of out(s, tm)) e.hitBy = 0;
        if (!within(tm, w, tiles(ORB_RANGE - 1))) botMove(s, tm, w.x, w.y);
        else if (!w.capture && s.tick >= tm.orbAt) {
          const best = bagSlot(tm, (I, it) => I.kind === 'orb' && (w.rarity >= 2 || it <= IT.SILVER)) >= 0 ? bagSlot(tm, (I, it) => I.kind === 'orb' && (w.rarity >= 2 || it <= IT.SILVER)) : orb;
          useItem(s, tm, best, w.id);
        }
        // Keep everyone away from it so it isn't knocked out.
        for (const e of out(s, tm)) if (within(e, w, tiles(3))) e.order = { t: ORD.MOVE, x: tm.x, y: tm.y };
        return;
      }
      if (!within(tm, w, tiles(5))) botMove(s, tm, w.x, w.y);
      for (const e of out(s, tm)) if (!e.order || e.order.id !== w.id) e.order = { t: ORD.ATTACK, id: w.id };
      return;
    }
  }
  const roomy = tm.party.length < PARTY || (tm.storage.length < STORAGE && bagCount(tm, 'orb') >= 2);
  if (roomy && bagCount(tm, 'orb') > 0 && (B.role >= 2 || tm.party.length < 2)) {
    const map = buildMap();
    let best = null, bd = Infinity;
    for (const e of s.ents) {
      if (e.kind !== K_CRIT || e.role !== R_WILD || !e.on || e.capture || e.aggro) continue;
      if (e.level > lvl + 2 + (e.rarity === 3 ? -2 : 0)) continue;
      const g = map.groves[e.grove];
      if (g && g.side !== tm.team && g.side !== -1 && m < 8) continue;
      const better = e.rarity * 3 + e.level;
      const d = dist(tm, e) - better * T;
      if (d < bd && d < tiles(40)) { bd = d; best = e; }
    }
    if (best && (tm.party.length < PARTY || best.rarity >= 1)) { B.quarry = best.id; B.quarryAt = s.tick + sec(45); return; }
  }
  // Gyms: when strong enough, take a badge we lack.
  if (lvl >= 7 && (B.role >= 2 || m >= 10)) {
    const map = buildMap();
    let target = -1, td = Infinity;
    map.gyms.forEach((g, i) => {
      const G = s.gyms[i];
      if (!G.open || G.won[tm.team] || G.level > lvl + (party.length >= 3 ? 1 : -1)) return;
      const d = dist(tm, g);
      if (d < td) { td = d; target = i; }
    });
    if (target >= 0) {
      const g = map.gyms[target];
      const allies = s.tamers.filter((o) => o !== tm && o.team === tm.team && o.on && within(o, g, tiles(10))).length;
      if (strength >= G_STRENGTH(s.gyms[target].level) - allies * 6) {
        if (!within(tm, g, tiles(5))) botMove(s, tm, g.x, g.y + (tm.team ? -tiles(3) : tiles(3)));
        return;
      }
    }
  }
  // The legendary critter: everyone strong enough goes.
  const sh = buildMap().groves.length - 1;
  if (s.groves[sh].alive && lvl >= 12 && bagCount(tm, 'orb')) {
    const leg = s.ents.find((e) => e.kind === K_CRIT && e.role === R_WILD && e.grove === sh && e.on);
    if (leg && tm.party.length + tm.storage.length < PARTY + STORAGE) { B.quarry = leg.id; B.quarryAt = s.tick + sec(60); return; }
  }
  // Otherwise push a lane: roles 0/2 west, 1/3 south.
  const lane = s.size === 1 ? div(m, 3) % 2 : B.role % 2;
  const f = laneFront(s, tm, lane);
  const back = tm.team === 0 ? 1 : -1;
  const L = buildMap().lanes[lane];
  // Stand a little behind the front, on the lane.
  const tx = f.x + back * -tiles(1.5) * (lane === 0 ? 0 : 1), ty = f.y + back * tiles(1.5) * (lane === 0 ? 1 : 0);
  if (!within(tm, { x: tx, y: ty }, tiles(3))) botMove(s, tm, tx, ty);
  // Retreat from enemy towers when nothing of ours is tanking.
  for (const t of s.ents) {
    if (t.kind !== K_ACADEMY || !t.alive || t.team === tm.team || !within(t, tm, tiles(ACADEMY.range + 1))) continue;
    const tanks = s.ents.some((o) => o.kind === K_CRIT && o.role === R_LANE && o.team === tm.team && o.on && within(o, t, tiles(ACADEMY.range)));
    if (!tanks) { botMove(s, tm, L[tm.team === 0 ? 1 : L.length - 2][0], L[tm.team === 0 ? 1 : L.length - 2][1]); for (const e of out(s, tm)) e.order = null; }
  }
}
const G_STRENGTH = (level) => (level + 1) * 3 - 2;
function botMove(s, tm, x, y) {
  if (tm.order && Math.abs(tm.order.x - x) + Math.abs(tm.order.y - y) < tiles(1.5)) return;
  tm.order = { x, y }; tm.path = null;
}

// --- step -------------------------------------------------------------------------------------------

export function step(s, cmds) {
  s.events = [];
  if (s.over) { s.tick++; return; }
  for (const e of s.ents) { e.px = e.x; e.py = e.y; }
  if (cmds) for (const c of cmds) applyCommand(s, c.slot, c.data);
  if (s.tick >= s.waveAt) { spawnWave(s); s.waveAt += sec(WAVE_EVERY); }
  if (s.tick === sec(OVERTIME * 60)) ev(s, { k: 'overtime' });
  const map = buildMap();
  s.groves.forEach((G, i) => {
    if (G.alive || !G.respawnAt || s.tick < G.respawnAt) return;
    // Wait until nobody stands in the grove.
    if (s.tamers.some((tm) => tm.on && within(tm, map.groves[i], map.groves[i].r + tiles(2)))) return;
    spawnGrove(s, i);
  });
  s.gyms.forEach((G, i) => { if (!G.open && G.reopenAt && s.tick >= G.reopenAt) openGym(s, i); });
  const think = DIFFICULTY[s.diff].think;
  for (const tm of s.tamers) {
    if (tm.ctrl >= 0 || (s.tick + tm.idx) % think !== 0) continue;
    if (s.passive.includes(tm.team)) continue;
    botThink(s, tm);
  }
  for (const e of s.ents) if (e.alive) stepStatus(s, e);
  for (let i = 0; i < s.ents.length; i++) {
    const e = s.ents[i];
    if (!e.alive) continue;
    switch (e.kind) {
      case K_TAMER: stepTamer(s, e); break;
      case K_TRAINER: stepTrainer(s, e); break;
      case K_CRIT:
        if (!e.on || e.capture) break;
        if (e.role === R_PARTY) stepPartyCritter(s, e);
        else if (e.role === R_LANE) stepLaneCritter(s, e);
        else stepNeutralCritter(s, e);
        break;
      case K_ACADEMY: case K_BEACON: stepTower(s, e); break;
      case K_LODGE: stepLodge(s, e); break;
    }
  }
  stepProjectiles(s);
  stepZones(s);
  separate(s);
  if (s.ents.some((e) => !e.alive && e.kind === K_CRIT)) {
    s.ents = s.ents.filter((e) => e.alive || e.kind !== K_CRIT);
    for (const [id, e] of s.byId) if (!e.alive && e.kind === K_CRIT) s.byId.delete(id);
  }
  if (s.tick >= sec(90 * 60)) { s.over = true; s.winner = -1; }
  s.tick++;
}

function separate(s) {
  const us = s.ents.filter((e) => e.alive && e.on && isUnit(e) && !e.dash && !e.knock);
  for (let i = 0; i < us.length; i++) {
    const a = us[i];
    for (let j = i + 1; j < us.length; j++) {
      const b = us[j];
      const r = a.radius + b.radius - 10;
      const dx = b.x - a.x;
      if (dx > r || dx < -r) continue;
      const dy = b.y - a.y;
      if (dy > r || dy < -r) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r * r) continue;
      const d = isqrt(d2);
      const push = imin(6, div(r - d, 2) + 1);
      let ux, uy;
      if (d === 0) { ux = (a.id & 1) ? 1024 : -1024; uy = 0; } else { ux = div(dx * 1024, d); uy = div(dy * 1024, d); }
      tryMove(a, a.x - div(ux * push, 1024), a.y - div(uy * push, 1024));
      tryMove(b, b.x + div(ux * push, 1024), b.y + div(uy * push, 1024));
    }
  }
}

/** Places by player slot: winners 1, losers 2. */
export function placings(s) { return s.players.map((P) => (s.winner < 0 ? 1 : P.team === s.winner ? 1 : 2)); }

export function hash(s) {
  let h = 2166136261 >>> 0;
  const mix = (v) => { let u = v | 0; for (let k = 0; k < 4; k++) { h = Math.imul(h ^ (u & 0xff), 16777619) >>> 0; u >>>= 8; } };
  mix(s.tick); mix(s.winner); mix(s.rng); mix(s.ents.length); mix(s.projs.length); mix(s.zones.length);
  for (const e of s.ents) {
    mix(e.id); mix(e.x); mix(e.y); mix(e.hp); mix(e.on ? 1 : 0);
    if (e.kind === K_CRIT) { mix(e.level); mix(e.xp); mix(e.species); }
    if (e.kind === K_TAMER) { mix(e.gold); for (const b of e.bag) mix(b ? b.it * 64 + b.n : -1); mix(e.storage.length); }
  }
  return h >>> 0;
}

/** Adapter for LockstepSession / LocalLockstep. */
export const wildboundSim = { init, step, hash, ticksPerTurn: TICKS_PER_TURN };
