// Thornwood deterministic simulation (lockstep). Integer math only: positions
// in sub-tiles (T per tile), Math.trunc for division, Math.sqrt only on
// integers (IEEE-exact), no trig, a seeded RNG in the state. Every client runs
// this on the same command stream; the server never does. Bots run inside the
// sim, so they behave identically everywhere and work online too.
import {
  T, S, MAP, HEROES, ITEMS, CREEPS, NEUTRALS, TOWER, CORE, FOUNTAIN, WAVE, A, SHOT,
  XP_LEVELS, MAX_LEVEL, ITEM_SLOTS, TEAM_SIZE, START_GOLD, PASSIVE_GOLD_TICKS, WAVE_EVERY, FIRST_WAVE,
  SHOP_RANGE, XP_RANGE, RESPAWN, SELL_PCT, CAMP_RESPAWN, LEASH, TICKS_PER_TURN,
} from './defs.js';
import { buildMap } from './map.js';
import { decodeCmd, C } from './cmd.js';

export const K_HERO = 0, K_CREEP = 1, K_NEUTRAL = 2, K_TOWER = 3, K_CORE = 4, K_FOUNTAIN = 5;
export const O_IDLE = 0, O_MOVE = 1, O_ATTACK = 2, O_AMOVE = 3, O_CAST = 4;

const div = (a, b) => Math.trunc(a / b);
const isqrt = (n) => Math.floor(Math.sqrt(n));
const imin = (a, b) => (a < b ? a : b);
const imax = (a, b) => (a > b ? a : b);
const sec = (x) => Math.round(x * S);
const dist2 = (a, b) => { const dx = a.x - b.x, dy = a.y - b.y; return dx * dx + dy * dy; };
const dist = (a, b) => isqrt(dist2(a, b));
const isUnit = (e) => e.kind <= K_NEUTRAL;
const N = MAP;

function rand(s) {
  // mulberry32
  let t = (s.rng = (s.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const randInt = (s, n) => Math.floor(rand(s) * n);

// --- setup -----------------------------------------------------------------------------------

/**
 * params: {seed, picks: [hero type per player slot, -1 = random], teams: [team per slot]}.
 * Every team has three heroes; bots fill the empty places.
 */
export function init(params, slots) {
  const map = buildMap();
  const p = params || {};
  const n = Math.max(1, Math.min(6, slots ? slots.length : (p.picks ? p.picks.length : 1)));
  const s = {
    tick: 0, rng: (p.seed >>> 0) || 1, over: false, winner: -1, nextId: 1,
    ents: [], byId: new Map(), inv: new Set(), projs: [], zones: [], events: [],
    heroes: [], players: [], teams: [{ kills: 0, towers: 0 }, { kills: 0, towers: 0 }],
    camps: map.camps.map((c) => ({ id: c.id, alive: 0, respawnAt: FIRST_WAVE })),
    waveAt: FIRST_WAVE, wave: 0, pushLane: [1, 1],
    // Teams whose bots stay home (the tutorial holds the enemy back until it is ready).
    passive: [],
  };
  // Players onto teams (at most three each).
  const count = [0, 0];
  const teamOf = [];
  for (let i = 0; i < n; i++) {
    let t = p.teams && (p.teams[i] === 0 || p.teams[i] === 1) ? p.teams[i] : i % 2;
    if (count[t] >= TEAM_SIZE) t = 1 - t;
    count[t]++;
    teamOf.push(t);
  }
  // Heroes: team 0 → indices 0-2, team 1 → 3-5.
  const ctrl = [[], []];
  for (let i = 0; i < n; i++) ctrl[teamOf[i]].push(i);
  for (let t = 0; t < 2; t++) {
    const used = new Set();
    for (const slot of ctrl[t]) { const pk = p.picks ? p.picks[slot] : -1; if (pk >= 0 && pk < HEROES.length) used.add(pk); }
    for (let k = 0; k < TEAM_SIZE; k++) {
      const slot = k < ctrl[t].length ? ctrl[t][k] : -1;
      let type = slot >= 0 && p.picks && p.picks[slot] >= 0 && p.picks[slot] < HEROES.length ? p.picks[slot] : -1;
      if (type < 0) {
        const free = HEROES.map((_, i) => i).filter((i) => !used.has(i));
        type = free.length ? free[randInt(s, free.length)] : randInt(s, HEROES.length);
        used.add(type);
      }
      const h = spawnHero(s, type, t, t * TEAM_SIZE + k, slot);
      h.bot.lane = k;
      if (slot >= 0) s.players[slot] = { slot, team: t, hero: h.id, left: false };
    }
  }
  // Structures.
  for (const tw of map.towers) {
    const e = addEnt(s, { kind: K_TOWER, type: tw.tier - 1, team: tw.team, x: tw.tx * T, y: tw.ty * T, radius: TOWER.radius });
    e.lane = tw.lane; e.tier = tw.tier;
    e.maxhp = e.hp = TOWER.hp[tw.tier - 1];
    e.dmg = TOWER.dmg[tw.tier - 1]; e.armor = TOWER.armor;
  }
  map.cores.forEach(([x, y], t) => {
    const e = addEnt(s, { kind: K_CORE, type: 0, team: t, x, y, radius: CORE.radius });
    e.maxhp = e.hp = CORE.hp; e.armor = CORE.armor;
  });
  map.fountains.forEach(([x, y], t) => {
    const e = addEnt(s, { kind: K_FOUNTAIN, type: 0, team: t, x, y, radius: 100 });
    e.maxhp = e.hp = 1; e.dmg = FOUNTAIN.dmg;
  });
  if (p.tutorial && s.players[0]) s.passive = [1 - s.players[0].team];
  computeInvul(s);
  return s;
}

function addEnt(s, o) {
  const e = {
    id: s.nextId++, kind: 0, type: 0, team: -1, x: 0, y: 0, px: 0, py: 0, hp: 1, maxhp: 1, mana: 0, alive: true,
    radius: 40, tgt: 0, cd: 0, wind: 0, buffs: [], shield: 0, shieldUntil: 0, armor: 0, dmg: 0,
    lane: -1, wp: 0, camp: -1, homeX: 0, homeY: 0, aggro: 0, aggroUntil: 0, lastHit: 0, atkAt: -100, castAt: -100, hpAcc: 0,
    ...o,
  };
  e.px = e.x; e.py = e.y;
  s.ents.push(e);
  s.byId.set(e.id, e);
  return e;
}
export const get = (s, id) => (id ? s.byId.get(id) : undefined);

function spawnHero(s, type, team, index, slot) {
  const [fx, fy] = buildMap().fountains[team];
  const off = (index % TEAM_SIZE - 1) * 120;
  const e = addEnt(s, { kind: K_HERO, type, team, x: fx + off, y: fy - off, radius: 48 });
  Object.assign(e, {
    hero: index, ctrl: slot, human: slot >= 0, level: 1, xp: 0, gold: START_GOLD, items: new Array(ITEM_SLOTS).fill(-1),
    ab: [0, 0, 0, 0], abcd: [0, 0, 0, 0], points: 1, order: { t: O_IDLE }, path: null, pathGoal: null, pathAt: 0,
    respawnAt: 0, kills: 0, deaths: 0, assists: 0, lastHits: 0, dmgBy: [0, 0, 0, 0, 0, 0], manaAcc: 0, dash: null,
    st: null, bot: { lane: 0, retreat: false, next: 0 },
  });
  e.st = heroStats(e);
  e.maxhp = e.hp = e.st.hp;
  e.mana = e.st.mana;
  s.heroes[index] = e;
  return e;
}

// --- stats -----------------------------------------------------------------------------------

const BUFF_STATS = ['armor', 'hpr', 'as', 'ms', 'dmg', 'ls', 'evasion', 'poison'];

/** Derived hero stats: base + level + items + buffs. */
export function heroStats(h) {
  const d = HEROES[h.type], L = h.level - 1;
  const st = {
    hp: d.hp + d.hpL * L, mana: d.mana + d.manaL * L, dmg: d.dmg + d.dmgL * L, armor: d.armor + div(d.armorL * L, 2),
    as: 0, ms: d.ms, hpr: d.hpr, mpr: d.mpr, amp: 0, ls: 0, thorns: 0, evasion: 0, poison: 0, slow: 0, stun: false,
    range: d.range,
  };
  for (const it of h.items) {
    if (it < 0) continue;
    const I = ITEMS[it];
    for (const k of ['hp', 'mana', 'dmg', 'armor', 'as', 'ms', 'hpr', 'mpr', 'amp', 'ls', 'thorns']) if (I[k]) st[k] += I[k];
  }
  applyBuffs(h, st);
  return st;
}

function applyBuffs(e, st) {
  for (const b of e.buffs) {
    for (const k of BUFF_STATS) if (b[k]) st[k] += b[k];
    if (b.slow > st.slow) st.slow = b.slow;
    if (b.stun) st.stun = true;
  }
}

/** Movement speed after slows, sub-tiles per tick. */
function moveSpeed(e) {
  let ms, slow = 0;
  if (e.kind === K_HERO) { ms = e.st.ms; slow = e.st.slow; } else {
    ms = e.ms;
    for (const b of e.buffs) if (b.slow > slow) slow = b.slow;
  }
  return imax(5, div(ms * (100 - slow), 100));
}
function stunned(e) {
  if (e.kind === K_HERO) return e.st.stun;
  for (const b of e.buffs) if (b.stun) return true;
  return false;
}
function attackStats(e) {
  if (e.kind === K_HERO) { const d = HEROES[e.type]; return { dmg: e.st.dmg, range: d.range, bat: d.bat, as: e.st.as, proj: d.proj }; }
  if (e.kind === K_CREEP) { const d = CREEPS[e.type]; return { dmg: e.dmg, range: d.range, bat: d.bat, as: 0, proj: d.proj }; }
  if (e.kind === K_NEUTRAL) { const d = NEUTRALS[e.type]; return { dmg: e.dmg, range: d.range, bat: d.bat, as: 0, proj: d.proj }; }
  if (e.kind === K_TOWER) return { dmg: e.dmg, range: TOWER.range, bat: TOWER.bat, as: 0, proj: TOWER.proj };
  if (e.kind === K_FOUNTAIN) return { dmg: e.dmg, range: FOUNTAIN.range, bat: FOUNTAIN.bat, as: 0, proj: FOUNTAIN.proj };
  return { dmg: 0, range: 0, bat: 20, as: 0, proj: 0 };
}

// --- map queries -----------------------------------------------------------------------------

export function blockedAt(x, y) {
  const cx = x >> 7, cy = y >> 7; // T = 128
  if (cx < 0 || cy < 0 || cx >= N || cy >= N) return true;
  return buildMap().blocked[cy * N + cx] !== 0;
}
/** Clear straight line between two points (sampled every quarter tile). */
export function lineClear(ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, d = isqrt(dx * dx + dy * dy), n = div(d, 32) + 1;
  for (let i = 1; i <= n; i++) if (blockedAt(ax + div(dx * i, n), ay + div(dy * i, n))) return false;
  return true;
}
/** Nearest open point to (x, y) (spiral over cells). */
export function openNear(x, y) {
  if (!blockedAt(x, y)) return [x, y];
  const cx = x >> 7, cy = y >> 7;
  for (let r = 1; r < 12; r++) {
    let best = null, bd = Infinity;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (imax(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const nx = cx + dx, ny = cy + dy;
      const px = nx * T + 64, py = ny * T + 64;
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

/** Path from (ax, ay) to (bx, by) as a list of points (sub-tiles), or null. */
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
  while (heap.length && iter++ < 6000) {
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
  pts[pts.length - 1] = [bx, by];
  // String pulling: skip points we can see past.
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

// --- movement --------------------------------------------------------------------------------

/** Step e towards (tx, ty) by its speed, sliding along obstacles. Returns true when there. */
function stepTowards(e, tx, ty, speed) {
  const dx = tx - e.x, dy = ty - e.y, d = isqrt(dx * dx + dy * dy);
  if (d <= speed) { tryMove(e, tx, ty); return true; }
  tryMove(e, e.x + div(dx * speed, d), e.y + div(dy * speed, d));
  return false;
}
function tryMove(e, nx, ny) {
  if (!blockedAt(nx, ny)) { e.x = nx; e.y = ny; return; }
  if (!blockedAt(nx, e.y)) { e.x = nx; return; }
  if (!blockedAt(e.x, ny)) { e.y = ny; }
}

/** Move a hero along a path to (x, y); repaths when the goal moves. Returns true on arrival. */
function heroMoveTo(s, h, x, y, near = 0) {
  const sp = moveSpeed(h);
  if (near && dist2(h, { x, y }) <= near * near) { h.path = null; return true; }
  const g = h.pathGoal;
  if (!h.path || !g || (Math.abs(g[0] - x) + Math.abs(g[1] - y) > T && s.tick >= h.pathAt)) {
    h.path = findPath(h.x, h.y, x, y) || [[x, y]];
    h.pathGoal = [x, y];
    h.pathAt = s.tick + 8;
  }
  const p = h.path;
  if (!p.length) return true;
  const [wx, wy] = p[0];
  const ox = h.x, oy = h.y;
  if (stepTowards(h, wx, wy, sp)) p.shift();
  if (h.x === ox && h.y === oy && p.length) { h.path = null; h.pathAt = s.tick + 4; } // stuck: repath soon
  return p.length === 0;
}

// --- events / damage ---------------------------------------------------------------------------

const ev = (s, o) => s.events.push(o);

function invulnerable(s, e) {
  if (e.kind === K_FOUNTAIN) return true;
  if (e.kind === K_TOWER || e.kind === K_CORE) return s.inv.has(e.id);
  return false;
}

/** Recompute which structures are protected (cached per tick in s.inv). */
function computeInvul(s) {
  s.inv = new Set();
  for (const e of s.ents) if (e.alive && (e.kind === K_TOWER || e.kind === K_CORE) && structureProtected(s, e)) s.inv.add(e.id);
}

function structureProtected(s, e) {
  if (e.kind === K_TOWER && e.tier > 1) {
    // Backdoor protection: the tower before it in the lane must be down.
    for (const o of s.ents) if (o.alive && o.kind === K_TOWER && o.team === e.team && o.lane === e.lane && o.tier === e.tier - 1) return true;
  }
  if (e.kind === K_CORE) {
    // The core opens once any lane's base tower falls.
    let open = false;
    for (let l = 0; l < 3; l++) {
      let stands = false;
      for (const o of s.ents) if (o.alive && o.kind === K_TOWER && o.team === e.team && o.lane === l && o.tier === 5) stands = true;
      if (!stands) open = true;
    }
    return !open;
  }
  return false;
}
export const isInvulnerable = invulnerable;

const enemies = (a, b) => a.team !== b.team && b.team !== undefined;
/** Can a attack b? */
function canAttack(s, a, b) {
  if (!b || !b.alive || b.kind === K_FOUNTAIN || !enemies(a, b)) return false;
  if (a.kind === K_NEUTRAL) return b.kind === K_HERO;     // camps only fight heroes
  if (b.kind === K_NEUTRAL) return a.kind === K_HERO;     // creeps and towers leave camps alone
  return true;
}

/**
 * Deal damage from src (entity or null) to t. magic damage ignores armour.
 * Returns the damage dealt.
 */
function damage(s, src, t, amount, magic, melee = false) {
  if (!t.alive || amount <= 0 || invulnerable(s, t)) return 0;
  if (!magic) {
    const armor = t.kind === K_HERO ? t.st.armor : t.armor;
    amount = div(amount * 100, 100 + 6 * imax(0, armor));
  }
  if (t.shield > 0) {
    const a = imin(t.shield, amount);
    t.shield -= a; amount -= a;
  }
  if (amount <= 0) return 0;
  t.hp -= amount;
  if (src) {
    t.lastHit = src.id;
    if (t.kind === K_HERO && src.kind === K_HERO) t.dmgBy[src.hero] = s.tick;
    if (t.kind === K_NEUTRAL && !t.returning && src.team >= 0) aggroCamp(s, t, src);
    if (src.kind === K_HERO && t.kind === K_HERO) heroAggro(s, src, t);
    // Thorns: return part of melee attack damage.
    if (melee && t.kind === K_HERO && t.st.thorns && src.alive && src.kind !== K_TOWER) damage(s, t, src, div(amount * t.st.thorns, 100), true);
  }
  if (t.hp <= 0) kill(s, t, src);
  return amount;
}

/** Enemy creeps and towers near the victim turn on a hero who attacks one of their heroes. */
function heroAggro(s, attacker, victim) {
  for (const e of s.ents) {
    if (!e.alive || e.team !== victim.team || (e.kind !== K_CREEP && e.kind !== K_TOWER)) continue;
    const r = e.kind === K_TOWER ? TOWER.range + attacker.radius : 7 * T;
    if (dist2(e, attacker) <= r * r) { e.aggro = attacker.id; e.aggroUntil = s.tick + sec(2); }
  }
}

function aggroCamp(s, n, src) {
  for (const e of s.ents) if (e.alive && e.kind === K_NEUTRAL && e.camp === n.camp && !e.returning && !get(s, e.tgt)) e.tgt = src.id;
  if (!get(s, n.tgt) || n.tgt === 0) n.tgt = src.id;
}

function heal(e, amount) {
  if (!e.alive) return;
  e.hp = imin(e.maxhp, e.hp + amount);
}

function giveXP(h, xp) {
  if (h.level >= MAX_LEVEL) return;
  h.xp += xp;
  while (h.level < MAX_LEVEL && h.xp >= XP_LEVELS[h.level]) { h.level++; h.points++; }
}

function kill(s, t, src) {
  t.alive = false;
  t.hp = 0;
  const killer = src && src.kind === K_HERO ? src : null;
  ev(s, { k: 'die', id: t.id, kind: t.kind, type: t.type, team: t.team, x: t.x, y: t.y, by: src ? src.id : 0 });
  if (t.kind === K_CREEP || t.kind === K_NEUTRAL) {
    const d = t.kind === K_CREEP ? CREEPS[t.type] : NEUTRALS[t.type];
    const bounty = d.gold + (t.kind === K_CREEP ? 2 * t.upg : 0);
    if (killer && killer.team !== t.team) {
      killer.gold += bounty; killer.lastHits++;
      ev(s, { k: 'gold', id: killer.id, n: bounty, x: t.x, y: t.y });
    }
    // XP: heroes near the death, on the team that killed it (neutrals) or the enemy team (creeps).
    const team = t.kind === K_CREEP ? 1 - t.team : killer ? killer.team : src ? src.team : -1;
    if (team >= 0) shareXP(s, t, team, d.xp);
    if (t.kind === K_NEUTRAL && d.teamGold && team >= 0) {
      for (const h of s.heroes) if (h.team === team) { h.gold += d.teamGold; ev(s, { k: 'gold', id: h.id, n: d.teamGold, x: h.x, y: h.y }); }
      ev(s, { k: 'msg', team, text: 'dragon' });
    }
    if (t.kind === K_NEUTRAL) {
      const c = s.camps[t.camp];
      c.alive--;
      if (c.alive <= 0) c.respawnAt = s.tick + CAMP_RESPAWN;
    }
  } else if (t.kind === K_HERO) {
    t.deaths++;
    t.respawnAt = s.tick + RESPAWN(t.level);
    t.order = { t: O_IDLE }; t.path = null; t.dash = null; t.knock = null; t.buffs = []; t.shield = 0;
    const team = 1 - t.team;
    s.teams[team].kills++;
    let k = killer && killer.team === team ? killer : null;
    // Denied by a tower or creep: the most recent enemy hero to damage it gets the kill.
    if (!k) {
      let best = -1;
      for (const h of s.heroes) if (h.team === team && t.dmgBy[h.hero] > s.tick - sec(10) && t.dmgBy[h.hero] > best) { best = t.dmgBy[h.hero]; k = h; }
    }
    const bounty = 150 + 12 * t.level;
    if (k) { k.kills++; k.gold += bounty; ev(s, { k: 'gold', id: k.id, n: bounty, x: t.x, y: t.y }); }
    for (const h of s.heroes) {
      if (h.team !== team || h === k || t.dmgBy[h.hero] <= s.tick - sec(10) || t.dmgBy[h.hero] === 0) continue;
      h.assists++; h.gold += 60; ev(s, { k: 'gold', id: h.id, n: 60, x: h.x, y: h.y });
    }
    shareXP(s, t, team, 100 + 30 * t.level);
    t.dmgBy.fill(0);
    ev(s, { k: 'kill', killer: k ? k.id : 0, victim: t.id, team });
  } else if (t.kind === K_TOWER) {
    const team = 1 - t.team;
    s.teams[team].towers++;
    for (const h of s.heroes) if (h.team === team) { h.gold += TOWER.teamGold; ev(s, { k: 'gold', id: h.id, n: TOWER.teamGold, x: h.x, y: h.y }); }
    if (killer && killer.team === team) { killer.gold += TOWER.gold; ev(s, { k: 'gold', id: killer.id, n: TOWER.gold, x: t.x, y: t.y }); }
    ev(s, { k: 'tower', team: t.team, lane: t.lane, tier: t.tier });
    computeInvul(s);
  } else if (t.kind === K_CORE) {
    s.over = true;
    s.winner = 1 - t.team;
    ev(s, { k: 'over', winner: s.winner });
  }
}

function shareXP(s, t, team, xp) {
  const near = s.heroes.filter((h) => h.alive && h.team === team && dist2(h, t) <= XP_RANGE * XP_RANGE);
  if (!near.length) return;
  const each = div(xp, near.length) + (near.length > 1 ? div(xp, 5 * near.length) : 0);
  for (const h of near) giveXP(h, each);
}

// --- buffs -----------------------------------------------------------------------------------

function addBuff(e, b) {
  if (!e.alive) return;
  // Same-named buffs refresh.
  const i = e.buffs.findIndex((x) => x.k === b.k);
  if (i >= 0) e.buffs[i] = b; else e.buffs.push(b);
  if (b.stun) { e.wind = 0; if (e.dash && e.kind !== K_HERO) e.dash = null; }
}
const stun = (s, e, ticks) => { if (ticks > 0) addBuff(e, { k: 'stun', until: s.tick + ticks, stun: true }); };
const slow = (s, e, pct, ticks, k = 'slow') => { if (pct > 0 && ticks > 0) addBuff(e, { k, until: s.tick + ticks, slow: pct }); };

// --- spawning --------------------------------------------------------------------------------

function spawnWave(s) {
  const map = buildMap();
  const upg = div(s.tick, 5 * 60 * S);
  for (let team = 0; team < 2; team++) {
    for (let lane = 0; lane < 3; lane++) {
      const pts = map.lanes[lane];
      const [sx, sy] = team === 0 ? pts[0] : pts[pts.length - 1];
      const [nx, ny] = team === 0 ? pts[1] : pts[pts.length - 2];
      const len = isqrt((nx - sx) * (nx - sx) + (ny - sy) * (ny - sy)) || 1;
      WAVE.forEach((type, k) => {
        const d = CREEPS[type];
        // A little column, ranged creeps behind.
        const back = k * 70, side = ((k % 3) - 1) * 70;
        const x = sx - div((nx - sx) * back, len) - div((ny - sy) * side, len);
        const y = sy - div((ny - sy) * back, len) + div((nx - sx) * side, len);
        const e = addEnt(s, { kind: K_CREEP, type, team, x, y, radius: d.radius });
        e.lane = lane; e.wp = 1; e.upg = upg;
        e.maxhp = e.hp = d.hp + d.hpUp * upg; e.dmg = d.dmg + d.dmgUp * upg; e.armor = d.armor; e.ms = d.ms;
      });
    }
  }
  s.wave++;
}

function spawnCamp(s, c) {
  const camp = buildMap().camps[c.id];
  camp.types.forEach((type, k) => {
    const d = NEUTRALS[type];
    const ox = k === 0 ? 0 : (k === 1 ? -110 : 110), oy = k === 0 ? 0 : 90;
    const e = addEnt(s, { kind: K_NEUTRAL, type, team: -1, x: camp.x + ox, y: camp.y + oy, radius: d.radius });
    e.camp = c.id; e.homeX = e.x; e.homeY = e.y;
    e.maxhp = e.hp = d.hp + div(d.hp * div(s.tick, 5 * 60 * S), 10); e.dmg = d.dmg; e.armor = d.armor; e.ms = d.ms;
    e.returning = false;
  });
  c.alive = camp.types.length;
  c.respawnAt = 0;
}

// --- combat ------------------------------------------------------------------------------------

/** Distance from a's edge to b's edge (for attack range). */
const gap = (a, b) => imax(0, dist(a, b) - a.radius - b.radius);

/** Attack t if in range (start the swing), else return false. */
function attackTick(s, e, t) {
  const A_ = attackStats(e);
  if (gap(e, t) > A_.range) return false;
  if (e.wind > 0) {
    e.wind--;
    if (e.wind === 0) landAttack(s, e, t, A_);
    return true;
  }
  if (e.cd <= 0) {
    const interval = imax(6, div(A_.bat * 100, 100 + A_.as));
    e.cd = interval;
    e.wind = imax(2, div(interval * 35, 100));
    e.atkAt = s.tick;
    e.tgt = t.id;
    ev(s, { k: 'swing', id: e.id, t: t.id });
  }
  return true;
}

function landAttack(s, e, t, A_) {
  if (!t.alive) return;
  if (A_.proj) {
    s.projs.push({ x: e.x, y: e.y, z: e.kind === K_TOWER ? 3 * T : 80, src: e.id, team: e.team, tgt: t.id, speed: A_.proj, dmg: A_.dmg, kind: e.kind, type: e.type, attack: true, splash: e.kind === K_NEUTRAL ? NEUTRALS[e.type].splash || 0 : 0 });
    return;
  }
  hitWithAttack(s, e, t, A_.dmg, true);
}

function hitWithAttack(s, e, t, dmg, melee) {
  if (!t.alive) return;
  if (t.kind === K_HERO && t.st.evasion && rand(s) * 100 < t.st.evasion) { ev(s, { k: 'miss', id: t.id }); return; }
  const dealt = damage(s, e, t, dmg, false, melee);
  if (e.kind === K_HERO && e.alive) {
    if (e.st.ls && dealt > 0) heal(e, div(dealt * e.st.ls, 100));
    if (e.st.poison && t.alive) addBuff(t, { k: 'poison', until: s.tick + sec(3), dot: e.st.poison, src: e.id });
  }
  ev(s, { k: 'hit', id: t.id, src: e.id, n: dealt });
}

function stepProjectiles(s) {
  const keep = [];
  for (const p of s.projs) {
    if (p.line) { if (stepLine(s, p)) keep.push(p); continue; }
    const t = get(s, p.tgt);
    if (!t || !t.alive) continue;
    const dx = t.x - p.x, dy = t.y - p.y, d = isqrt(dx * dx + dy * dy);
    if (d <= p.speed + t.radius / 2) {
      const src = get(s, p.src) || null;
      if (p.attack) {
        if (src) hitWithAttack(s, src, t, p.dmg, false);
        else damage(s, null, t, p.dmg, false);
        if (p.splash) for (const o of s.ents) if (o !== t && o.alive && isUnit(o) && o.team !== p.team && o.team >= 0 && dist2(o, t) <= p.splash * p.splash) damage(s, src, o, div(p.dmg, 2), false);
      } else if (p.spell) spellHit(s, src, t, p.spell);
      continue;
    }
    p.x += div(dx * p.speed, d); p.y += div(dy * p.speed, d);
    keep.push(p);
  }
  s.projs = keep;
}

/** Skill shots: fly straight; pierce, or stop at the first enemy and apply the shot's effect. */
function stepLine(s, p) {
  const src = get(s, p.src) || null;
  const step = imin(p.speed, p.left);
  p.x += div(p.dx * step, 1024); p.y += div(p.dy * step, 1024); p.left -= step;
  for (const e of s.ents) {
    if (!e.alive || !isUnit(e) || e.team === p.team || p.hits.includes(e.id)) continue;
    const r = p.width + e.radius;
    if (dist2(e, p) > r * r) continue;
    p.hits.push(e.id);
    if (p.effect === SHOT.PIERCE) { spellHit(s, src, e, p.sp); continue; }
    shotHit(s, src, e, p);
    return false;
  }
  return p.left > 0;
}

function shotHit(s, src, e, p) {
  ev(s, { k: 'shot', effect: p.effect, x: e.x, y: e.y, hero: p.type, id: e.id, r: p.radius });
  switch (p.effect) {
    case SHOT.BLAST: burst(s, src, e.x, e.y, p.radius, p.sp); break;
    case SHOT.PULL: {
      spellHit(s, src, e, p.sp);
      if (!src || !src.alive || !e.alive) break;
      const d = dist(src, e) || 1, back = src.radius + e.radius + 20;
      if (d <= back) break;
      const tx = src.x + div((e.x - src.x) * back, d), ty = src.y + div((e.y - src.y) * back, d);
      knock(s, e, tx, ty, 90, p.sp.stun);
      break;
    }
    case SHOT.KNOCK:
      spellHit(s, src, e, p.sp);
      if (e.alive) knock(s, e, e.x + div(p.dx * p.push, 1024), e.y + div(p.dy * p.push, 1024), 55, 0);
      break;
    case SHOT.JUMP: {
      spellHit(s, src, e, p.sp);
      if (!src || !src.alive || !e.alive || stunned(src)) break;
      // Land just past the target, facing it.
      const back = e.radius + src.radius + 10;
      const [bx, by] = openNear(e.x + div(p.dx * back, 1024), e.y + div(p.dy * back, 1024));
      ev(s, { k: 'blink', id: src.id, x0: src.x, y0: src.y, x: bx, y: by });
      src.x = src.px = bx; src.y = src.py = by; src.path = null; src.dash = null;
      if (canAttack(s, src, e)) src.order = { t: O_ATTACK, target: e.id };
      break;
    }
    default: spellHit(s, src, e, p.sp); // SHOT.SLEEP: the stun is the sleep
  }
  if (src && src.kind === K_HERO && e.kind === K_HERO) heroAggro(s, src, e);
}

/** Forced movement (pulls, knock-backs): the unit slides to (x, y) and can't act until it lands, plus `after` ticks. */
function knock(s, e, x, y, speed, after) {
  const d = isqrt((x - e.x) * (x - e.x) + (y - e.y) * (y - e.y));
  const ticks = div(d + speed - 1, speed);
  e.knock = { x, y, speed, until: s.tick + ticks + 2 };
  e.dash = null; e.path = null;
  stun(s, e, ticks + after);
}

function stepKnock(s, e) {
  const k = e.knock;
  const ox = e.x, oy = e.y;
  if (stepTowards(e, k.x, k.y, k.speed) || s.tick >= k.until || (e.x === ox && e.y === oy)) e.knock = null;
}

// --- abilities ---------------------------------------------------------------------------------

/** Why hero h can't cast slot right now ('' if it can). */
export function castError(h, slot) {
  if (!h.alive) return 'Dead';
  const lvl = h.ab[slot];
  if (!lvl) return 'Not learned';
  if (h.abcd[slot] > 0) return 'On cooldown';
  const ab = HEROES[h.type].abilities[slot];
  if (h.mana < ab.mana[lvl - 1]) return 'Not enough mana';
  if (h.st.stun) return 'Stunned';
  return '';
}

/** Ability target mode for the UI: 'none' | 'enemy' | 'ally' | 'point'. */
export function targetMode(ab) {
  switch (ab.kind) {
    case A.NUKE: case A.CHARGE: return 'enemy';
    case A.HEAL: case A.SHIELD: return 'ally';
    case A.LINE: case A.AREA: case A.BLINK: case A.DASH: return 'point';
    case A.ZONE: return ab.self ? 'none' : 'point';
    default: return 'none';
  }
}

const amp = (h, v) => div(v * (100 + h.st.amp), 100);

/** Validate a cast order's target. Returns {t} / {x, y} / {} or null if invalid. */
function castTarget(s, h, ab, o) {
  const mode = targetMode(ab);
  if (mode === 'enemy') {
    const t = get(s, o.target);
    if (!t || !t.alive || !isUnit(t) || t.team === h.team) return null;
    return { t };
  }
  if (mode === 'ally') {
    const t = get(s, o.target);
    if (t && t.alive && t.kind === K_HERO && t.team === h.team) return { t };
    return { t: h };
  }
  if (mode === 'point') {
    if (o.x === undefined) return null;
    return { x: imax(0, imin(N * T - 1, o.x)), y: imax(0, imin(N * T - 1, o.y)) };
  }
  return {};
}

/** Cast now (in range already). */
function doCast(s, h, slot, tg) {
  const ab = HEROES[h.type].abilities[slot], L = h.ab[slot] - 1;
  h.mana -= ab.mana[L];
  h.abcd[slot] = sec(ab.cd[L]);
  h.castAt = s.tick;
  h.wind = 0;
  const tx = tg.t ? tg.t.x : tg.x !== undefined ? tg.x : h.x, ty = tg.t ? tg.t.y : tg.y !== undefined ? tg.y : h.y;
  ev(s, { k: 'cast', id: h.id, hero: h.type, slot, x: tx, y: ty, t: tg.t ? tg.t.id : 0 });
  const dmg = ab.magic ? amp(h, ab.dmg[L]) : ab.dmg[L];
  const sp = { dmg, magic: ab.magic, stun: sec(ab.stun[L]), slow: ab.slow, slowDur: sec(ab.slowDur), execute: ab.execute ? ab.execute[L] : 0, physBonus: !ab.magic && ab.kind === A.NUKE };
  switch (ab.kind) {
    case A.NUKE: {
      const t = tg.t;
      if (ab.blink) {
        const d = dist(h, t) || 1, back = t.radius + h.radius + 10;
        const [bx, by] = openNear(t.x + div((h.x - t.x) * back, d), t.y + div((h.y - t.y) * back, d));
        ev(s, { k: 'blink', id: h.id, x0: h.x, y0: h.y, x: bx, y: by });
        h.x = h.px = bx; h.y = h.py = by; h.path = null;
      }
      if (ab.speed) s.projs.push({ x: h.x, y: h.y, z: 100, src: h.id, team: h.team, tgt: t.id, speed: ab.speed, spell: sp, kind: K_HERO, type: h.type, slot });
      else spellHit(s, h, t, sp);
      if (t.kind === K_HERO) heroAggro(s, h, t);
      if (ab.blink || ab.range < 400) h.order = { t: O_ATTACK, target: t.id };
      break;
    }
    case A.LINE: {
      const dx = tx - h.x, dy = ty - h.y, d = isqrt(dx * dx + dy * dy) || 1;
      s.projs.push({
        line: true, x: h.x, y: h.y, z: 100, dx: div(dx * 1024, d), dy: div(dy * 1024, d), left: ab.range, speed: ab.speed, width: ab.width,
        effect: ab.hit || SHOT.PIERCE, sp, radius: ab.radius, push: ab.push || 0, hits: [], src: h.id, team: h.team, kind: K_HERO, type: h.type, slot,
      });
      break;
    }
    case A.AREA:
      s.zones.push({ x: tx, y: ty, radius: ab.radius, t0: s.tick, at: s.tick + sec(ab.delay), until: s.tick + sec(ab.delay), src: h.id, team: h.team, burst: sp, hero: h.type, slot });
      break;
    case A.NOVA:
      burst(s, h, h.x, h.y, ab.radius, sp);
      break;
    case A.BLINK: {
      let dx = tx - h.x, dy = ty - h.y;
      const d = isqrt(dx * dx + dy * dy);
      if (d > ab.range) { dx = div(dx * ab.range, d); dy = div(dy * ab.range, d); }
      const [bx, by] = openNear(h.x + dx, h.y + dy);
      ev(s, { k: 'blink', id: h.id, x0: h.x, y0: h.y, x: bx, y: by });
      h.x = h.px = bx; h.y = h.py = by;
      h.path = null; h.order = { t: O_IDLE };
      break;
    }
    case A.DASH: {
      let dx = tx - h.x, dy = ty - h.y;
      const d = isqrt(dx * dx + dy * dy) || 1;
      if (d > ab.range) { dx = div(dx * ab.range, d); dy = div(dy * ab.range, d); }
      h.dash = { x: h.x + dx, y: h.y + dy, speed: ab.speed, width: ab.width, sp, hit: [], until: s.tick + sec(2) };
      h.order = { t: O_IDLE };
      break;
    }
    case A.CHARGE:
      h.dash = { tgt: tg.t.id, speed: ab.speed, sp, hit: [], until: s.tick + sec(2.5) };
      h.order = { t: O_ATTACK, target: tg.t.id };
      if (tg.t.kind === K_HERO) heroAggro(s, h, tg.t);
      break;
    case A.BUFF: {
      const b = { k: `${h.type}:${slot}`, until: s.tick + sec(ab.dur[L]) };
      for (const [k, v] of Object.entries(ab.buff)) b[k] = v[L];
      addBuff(h, b);
      break;
    }
    case A.HEAL:
      heal(tg.t, amp(h, ab.dmg[L]));
      ev(s, { k: 'heal', id: tg.t.id, n: amp(h, ab.dmg[L]) });
      break;
    case A.SHIELD:
      tg.t.shield = amp(h, ab.dmg[L]);
      tg.t.shieldUntil = s.tick + sec(ab.dur[L]);
      break;
    case A.ZONE:
      s.zones.push({
        x: ab.self ? h.x : tx, y: ab.self ? h.y : ty, radius: ab.radius, at: s.tick, until: s.tick + sec(ab.dur[L]), every: S, next: s.tick,
        dps: ab.dmg[L] ? amp(h, ab.dmg[L]) : 0, hps: ab.heal ? amp(h, ab.heal[L]) : 0, slow: ab.slow, src: h.id, team: h.team, hero: h.type, slot,
      });
      break;
  }
}

function spellHit(s, src, t, sp) {
  if (!t.alive) return;
  let dmg = sp.dmg;
  if (sp.physBonus && src && src.kind === K_HERO) dmg += src.st.dmg;
  if (sp.execute) dmg += div((t.maxhp - t.hp) * sp.execute, 100);
  damage(s, src, t, dmg, sp.magic);
  if (!t.alive) return;
  stun(s, t, sp.stun);
  slow(s, t, sp.slow, sp.slowDur);
}

function burst(s, src, x, y, r, sp) {
  const team = src ? src.team : -1;
  for (const e of s.ents) {
    if (!e.alive || !isUnit(e) || e.team === team) continue;
    const rr = r + e.radius;
    if ((e.x - x) * (e.x - x) + (e.y - y) * (e.y - y) <= rr * rr) spellHit(s, src, e, sp);
  }
}

function stepZones(s) {
  const keep = [];
  for (const z of s.zones) {
    const src = get(s, z.src) || null;
    if (z.burst) {
      if (s.tick >= z.at) { burst(s, src, z.x, z.y, z.radius, z.burst); ev(s, { k: 'boom', x: z.x, y: z.y, r: z.radius, hero: z.hero, slot: z.slot }); continue; }
      keep.push(z); continue;
    }
    if (s.tick >= z.until) continue;
    keep.push(z);
    for (const e of s.ents) {
      if (!e.alive || !isUnit(e)) continue;
      const rr = z.radius + e.radius;
      if ((e.x - z.x) * (e.x - z.x) + (e.y - z.y) * (e.y - z.y) > rr * rr) continue;
      if (e.team === z.team) { if (z.hps && s.tick >= z.next && e.kind === K_HERO) { heal(e, z.hps); ev(s, { k: 'heal', id: e.id, n: z.hps }); } } else {
        if (z.slow) slow(s, e, z.slow, 6, 'zone');
        if (z.dps && s.tick >= z.next) damage(s, src, e, z.dps, true);
      }
    }
    if (s.tick >= z.next) z.next += z.every;
  }
  s.zones = keep;
}

function stepDash(s, h) {
  const d = h.dash;
  if (s.tick > d.until || stunned(h) && d.tgt === undefined) { h.dash = null; return; }
  if (d.tgt !== undefined) {
    const t = get(s, d.tgt);
    if (!t || !t.alive) { h.dash = null; return; }
    if (gap(h, t) <= 40) { spellHit(s, h, t, d.sp); h.dash = null; return; }
    stepTowards(h, t.x, t.y, d.speed);
    return;
  }
  const arrived = stepTowards(h, d.x, d.y, d.speed);
  for (const e of s.ents) {
    if (!e.alive || !isUnit(e) || e.team === h.team || d.hit.includes(e.id)) continue;
    const r = d.width + e.radius;
    if (dist2(e, h) > r * r) continue;
    d.hit.push(e.id);
    spellHit(s, h, e, d.sp);
  }
  if (arrived || (h.x === h.px && h.y === h.py)) h.dash = null;
}

// --- shop ---------------------------------------------------------------------------------------

export function atShop(s, h) {
  const [fx, fy] = buildMap().fountains[h.team];
  return h.alive ? dist2(h, { x: fx, y: fy }) <= SHOP_RANGE * SHOP_RANGE : true;
}

/**
 * What buying item i would take: {cost, use: [inventory slots consumed]} or {err}.
 * Recipes use parts already in the inventory and buy the missing ones.
 */
export function buyPlan(h, i) {
  const I = ITEMS[i];
  if (!I) return { err: 'No such item' };
  const use = [];
  let cost = I.cost;
  const have = h.items.slice();
  const take = (part) => {
    const k = have.findIndex((x, j) => x === part && !use.includes(j));
    if (k >= 0) { use.push(k); return; }
    const P = ITEMS[part];
    if (P.parts) { cost += P.cost; P.parts.forEach(take); } else cost += P.cost;
  };
  (I.parts || []).forEach(take);
  const free = have.filter((x) => x < 0).length + use.length;
  if (free < 1) return { err: 'Inventory full', cost, use };
  if (h.gold < cost) return { err: 'Not enough gold', cost, use };
  return { cost, use };
}

function buy(s, h, i) {
  if (!atShop(s, h)) { ev(s, { k: 'err', id: h.id, msg: 'Go back to the shop (your fountain) to buy' }); return false; }
  const p = buyPlan(h, i);
  if (p.err) { ev(s, { k: 'err', id: h.id, msg: p.err }); return false; }
  h.gold -= p.cost;
  for (const k of p.use) h.items[k] = -1;
  h.items[h.items.indexOf(-1)] = i;
  ev(s, { k: 'buy', id: h.id, item: i });
  refreshStats(h);
  return true;
}

function sell(s, h, slot) {
  const it = h.items[slot];
  if (it === undefined || it < 0) return;
  if (!atShop(s, h)) { ev(s, { k: 'err', id: h.id, msg: 'You can only sell at the shop' }); return; }
  let price = ITEMS[it].cost;
  const add = (p) => { price += ITEMS[p].cost; (ITEMS[p].parts || []).forEach(add); };
  (ITEMS[it].parts || []).forEach(add);
  h.gold += div(price * SELL_PCT, 100);
  h.items[slot] = -1;
  refreshStats(h);
}

/** Recompute hero stats; max hp/mana changes keep the missing amount. */
function refreshStats(h) {
  const old = h.st;
  h.st = heroStats(h);
  if (old) {
    if (h.st.hp !== old.hp) h.hp = imax(1, h.hp + h.st.hp - old.hp);
    if (h.st.mana !== old.mana) h.mana = imax(0, h.mana + h.st.mana - old.mana);
  }
  h.maxhp = h.st.hp;
  if (h.hp > h.maxhp) h.hp = h.maxhp;
  if (h.mana > h.st.mana) h.mana = h.st.mana;
}

// --- leveling --------------------------------------------------------------------------------

/** Can hero h put a point in ability slot? */
export function canLevel(h, slot) {
  if (h.points <= 0) return false;
  const lvl = h.ab[slot];
  if (lvl >= 3) return false;
  if (slot === 3) return h.level >= [6, 9, 12][lvl];
  return lvl < div(h.level + 1, 2);
}

function levelUp(h, slot) {
  if (!canLevel(h, slot)) return false;
  h.ab[slot]++; h.points--;
  return true;
}

// --- commands ------------------------------------------------------------------------------------

function applyCommand(s, slot, data) {
  const P = s.players[slot];
  if (!P || P.left) return;
  const h = get(s, P.hero);
  if (!data || data.length === 0) {
    // Leaving: a bot takes the hero. A team with no humans left loses.
    P.left = true;
    h.ctrl = -1;
    ev(s, { k: 'left', id: h.id, slot });
    const team = P.team;
    if (!s.over && !s.players.some((q) => q && q.team === team && !q.left)) {
      s.over = true; s.winner = 1 - team;
      ev(s, { k: 'over', winner: s.winner, surrender: true });
    }
    return;
  }
  const c = decodeCmd(data);
  if (!c) return;
  heroCommand(s, h, c);
}

/** Apply a decoded command to a hero (also used by bots). */
function heroCommand(s, h, c) {
  switch (c.op) {
    case C.LEVEL: levelUp(h, c.slot); return;
    case C.BUY: buy(s, h, c.item); return;
    case C.SELL: sell(s, h, c.slot); return;
  }
  if (!h.alive) return;
  switch (c.op) {
    case C.MOVE: h.order = { t: O_MOVE, x: c.x, y: c.y }; h.path = null; break;
    case C.AMOVE: h.order = { t: O_AMOVE, x: c.x, y: c.y }; h.path = null; break;
    case C.ATTACK: {
      const t = get(s, c.target);
      if (t && canAttack(s, h, t)) { h.order = { t: O_ATTACK, target: t.id }; h.path = null; }
      break;
    }
    case C.STOP: h.order = { t: O_IDLE, hold: true }; h.path = null; h.wind = 0; break;
    case C.CAST: {
      if (c.slot < 0 || c.slot > 3) return;
      const err = castError(h, c.slot);
      if (err) { ev(s, { k: 'err', id: h.id, msg: err }); return; }
      const ab = HEROES[h.type].abilities[c.slot];
      const tg = castTarget(s, h, ab, c);
      if (!tg) { ev(s, { k: 'err', id: h.id, msg: 'Invalid target' }); return; }
      if (targetMode(ab) === 'none') { doCast(s, h, c.slot, tg); return; }
      h.order = { t: O_CAST, slot: c.slot, target: tg.t ? tg.t.id : 0, x: tg.x, y: tg.y, prev: h.order.t === O_CAST ? null : h.order };
      h.path = null;
      break;
    }
  }
}

// --- per-entity behaviour -----------------------------------------------------------------------

function nearestEnemy(s, e, range, pick) {
  let best = null, bd = Infinity;
  for (const o of s.ents) {
    if (!canAttack(s, e, o) || (pick && !pick(o))) continue;
    const d = dist(e, o) - o.radius;
    if (d > range) continue;
    // Lane creeps and towers prefer creeps over heroes.
    const w = d + (o.kind === K_HERO && e.kind !== K_HERO ? 300 : 0) + (invulnerable(s, o) ? 5000 : 0);
    if (w < bd) { bd = w; best = o; }
  }
  return best && !invulnerable(s, best) ? best : null;
}

function stepHero(s, h) {
  if (!h.alive) {
    if (s.tick >= h.respawnAt) {
      const [fx, fy] = buildMap().fountains[h.team];
      const off = (h.hero % TEAM_SIZE - 1) * 120;
      h.alive = true; h.x = h.px = fx + off; h.y = h.py = fy - off;
      refreshStats(h);
      h.hp = h.maxhp; h.mana = h.st.mana;
      h.order = { t: O_IDLE }; h.path = null;
      ev(s, { k: 'respawn', id: h.id });
    }
    return;
  }
  for (let i = 0; i < 4; i++) if (h.abcd[i] > 0) h.abcd[i]--;
  if (h.cd > 0) h.cd--;
  if (h.dash) { stepDash(s, h); return; }
  if (h.st.stun) return;
  const o = h.order;
  switch (o.t) {
    case O_MOVE:
      h.wind = 0;
      if (heroMoveTo(s, h, o.x, o.y)) h.order = { t: O_IDLE };
      break;
    case O_ATTACK: {
      const t = get(s, o.target);
      if (!t || !canAttack(s, h, t) || invulnerable(s, t)) { h.order = { t: O_IDLE }; h.wind = 0; break; }
      if (!attackTick(s, h, t)) { h.wind = 0; heroMoveTo(s, h, t.x, t.y); } else h.path = null;
      break;
    }
    case O_AMOVE: {
      const t = (get(s, h.tgt) && canAttack(s, h, get(s, h.tgt)) && gap(h, get(s, h.tgt)) < 6 * T) ? get(s, h.tgt) : nearestEnemy(s, h, 5 * T);
      if (t && !invulnerable(s, t)) {
        h.tgt = t.id;
        if (!attackTick(s, h, t)) { h.wind = 0; heroMoveTo(s, h, t.x, t.y); }
      } else { h.wind = 0; h.tgt = 0; if (heroMoveTo(s, h, o.x, o.y)) h.order = { t: O_IDLE }; }
      break;
    }
    case O_CAST: {
      const ab = HEROES[h.type].abilities[o.slot];
      const err = castError(h, o.slot);
      if (err) { h.order = o.prev || { t: O_IDLE }; break; }
      const tg = castTarget(s, h, ab, o);
      if (!tg) { h.order = { t: O_IDLE }; break; }
      const tx = tg.t ? tg.t.x : tg.x, ty = tg.t ? tg.t.y : tg.y;
      const range = ab.range + (tg.t ? tg.t.radius : 0);
      const blinkish = ab.kind === A.BLINK || ab.kind === A.DASH || ab.kind === A.LINE;
      if (blinkish || dist2(h, { x: tx, y: ty }) <= range * range) {
        h.order = o.prev && o.prev.t !== O_CAST ? o.prev : { t: O_IDLE };
        doCast(s, h, o.slot, tg);
      } else { h.wind = 0; heroMoveTo(s, h, tx, ty); }
      break;
    }
    default: {
      // Idle: hit anything that comes close (unless told to stop).
      const t = get(s, h.tgt);
      const cur = t && canAttack(s, h, t) && !invulnerable(s, t) && gap(h, t) <= HEROES[h.type].range + 60 ? t : null;
      const n = cur || (o.hold ? null : nearestEnemy(s, h, HEROES[h.type].range + 160));
      if (n) { h.tgt = n.id; if (!attackTick(s, h, n)) h.wind = 0; } else h.wind = 0;
    }
  }
}

function laneWaypoint(e) {
  const pts = buildMap().lanes[e.lane];
  const i = e.team === 0 ? e.wp : pts.length - 1 - e.wp;
  return pts[imax(0, imin(pts.length - 1, i))];
}

function stepCreep(s, e) {
  if (e.cd > 0) e.cd--;
  if (stunned(e)) return;
  let t = get(s, e.tgt);
  // Re-target every few ticks: aggro on a hero who hit our hero, else the nearest enemy.
  if ((s.tick + e.id) % 5 === 0 || !t || !t.alive) {
    const ag = e.aggroUntil > s.tick ? get(s, e.aggro) : null;
    if (ag && ag.alive && dist2(ag, e) < 64 * T * T) t = ag;
    else if (!t || !canAttack(s, e, t) || gap(e, t) > 7 * T || (t.kind === K_HERO && e.wind === 0)) t = nearestEnemy(s, e, 7 * T);
    e.tgt = t ? t.id : 0;
  }
  if (t && canAttack(s, e, t)) {
    if (!attackTick(s, e, t)) { e.wind = 0; stepTowards(e, t.x, t.y, moveSpeed(e)); }
    return;
  }
  e.wind = 0;
  const pts = buildMap().lanes[e.lane];
  const [wx, wy] = laneWaypoint(e);
  if (stepTowards(e, wx, wy, moveSpeed(e)) || dist2(e, { x: wx, y: wy }) < 200 * 200) { if (e.wp < pts.length - 1) e.wp++; }
}

function stepNeutral(s, e) {
  if (e.cd > 0) e.cd--;
  if (e.returning) {
    e.wind = 0;
    if (stepTowards(e, e.homeX, e.homeY, moveSpeed(e) + 6)) { e.returning = false; e.hp = e.maxhp; e.buffs = []; }
    return;
  }
  if (stunned(e)) return;
  const t = get(s, e.tgt);
  if (!t || !t.alive || t.kind > K_NEUTRAL || dist2(e, { x: e.homeX, y: e.homeY }) > LEASH * LEASH) {
    if (e.tgt) { e.tgt = 0; e.returning = true; }
    else if (e.hp < e.maxhp && (s.tick & 7) === 0) heal(e, div(e.maxhp, 50));
    return;
  }
  if (!attackTick(s, e, t)) { e.wind = 0; stepTowards(e, t.x, t.y, moveSpeed(e)); }
}

function stepTower(s, e) {
  if (e.cd > 0) e.cd--;
  const range = attackStats(e).range;
  let t = get(s, e.tgt);
  const ag = e.aggroUntil > s.tick ? get(s, e.aggro) : null;
  if (ag && canAttack(s, e, ag) && gap(e, ag) <= range) t = ag;
  else if (!t || !canAttack(s, e, t) || gap(e, t) > range) t = nearestEnemy(s, e, range);
  e.tgt = t ? t.id : 0;
  if (t) attackTick(s, e, t); else e.wind = 0;
}

function stepFountain(s, e) {
  if (e.cd > 0) e.cd--;
  // Heal and refill allies; shoot enemies.
  if (s.tick % 5 === 0) {
    for (const h of s.heroes) {
      if (!h.alive || h.team !== e.team || dist2(h, e) > SHOP_RANGE * SHOP_RANGE) continue;
      heal(h, imax(1, div(h.maxhp, 100)));
      h.mana = imin(h.st.mana, h.mana + imax(1, div(h.st.mana, 100)));
    }
  }
  stepTower(s, e);
}

// --- regeneration, buffs ---------------------------------------------------------------------------

function stepStatus(s, e) {
  if (!e.alive) return;
  if (e.buffs.length) {
    let changed = false;
    for (const b of e.buffs) {
      if (b.dot && (s.tick % 10) === 0) damage(s, get(s, b.src) || null, e, div(b.dot, 2), true);
      if (s.tick >= b.until) changed = true;
    }
    if (changed) e.buffs = e.buffs.filter((b) => s.tick < b.until);
  }
  if (e.shield && s.tick >= e.shieldUntil) e.shield = 0;
  if (e.knock) stepKnock(s, e);
  if (e.kind === K_HERO && e.alive) {
    refreshStats(e);
    e.hpAcc += e.st.hpr;
    while (e.hpAcc >= 200) { e.hpAcc -= 200; if (e.hp < e.maxhp) e.hp++; }
    e.manaAcc += e.st.mpr;
    while (e.manaAcc >= 200) { e.manaAcc -= 200; if (e.mana < e.st.mana) e.mana++; }
    if (s.tick % PASSIVE_GOLD_TICKS === 0) e.gold++;
  }
}

/** Push overlapping units apart a little (not into trees). */
function separate(s) {
  const us = s.ents.filter((e) => e.alive && isUnit(e) && !e.dash && !e.knock);
  for (let i = 0; i < us.length; i++) {
    const a = us[i];
    for (let j = i + 1; j < us.length; j++) {
      const b = us[j];
      const r = a.radius + b.radius - 16;
      const dx = b.x - a.x;
      if (dx > r || dx < -r) continue;
      const dy = b.y - a.y;
      if (dy > r || dy < -r) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r * r) continue;
      const d = isqrt(d2);
      const push = imin(6, div(r - d, 2) + 1);
      let ux, uy;
      if (d === 0) { ux = (a.id & 1) ? 1 : -1; uy = 0; } else { ux = div(dx * 1024, d); uy = div(dy * 1024, d); }
      // Heroes and creeps that are attacking hold their ground more.
      const wa = a.kind === K_HERO ? 1 : 2, wb = b.kind === K_HERO ? 1 : 2;
      tryMove(a, a.x - div(ux * push * wa, 2048), a.y - div(uy * push * wa, 2048));
      tryMove(b, b.x + div(ux * push * wb, 2048), b.y + div(uy * push * wb, 2048));
    }
  }
}

// --- bots ------------------------------------------------------------------------------------------

/** Late game (or with enemies dead) bots group up and push one lane. */
function pushing(s, h) {
  if (s.tick >= 16 * 60 * S) return true;
  let dead = 0;
  for (const e of s.heroes) if (e.team !== h.team && !e.alive) dead++;
  return dead >= 2;
}
const botLane = (s, h) => (pushing(s, h) ? s.pushLane[h.team] : h.bot.lane);

/** The lane where the enemy has the fewest towers left. */
function choosePushLanes(s) {
  for (let team = 0; team < 2; team++) {
    let best = s.pushLane[team], bn = 99;
    for (let l = 0; l < 3; l++) {
      let n = 0;
      for (const e of s.ents) if (e.alive && e.kind === K_TOWER && e.team !== team && e.lane === l) n++;
      if (n < bn) { bn = n; best = l; }
    }
    s.pushLane[team] = best;
  }
}

/** Lane position a bot should hold: just behind its most advanced creep, or its outer tower. */
function laneFront(s, h) {
  const map = buildMap(), lane = botLane(s, h);
  const [ex, ey] = map.cores[1 - h.team];
  let best = null, bd = Infinity;
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_CREEP || e.team !== h.team || e.lane !== lane) continue;
    const d = (e.x - ex) * (e.x - ex) + (e.y - ey) * (e.y - ey);
    if (d < bd) { bd = d; best = e; }
  }
  if (best) return [best.x, best.y];
  let tw = null, tier = 99;
  for (const e of s.ents) if (e.alive && e.kind === K_TOWER && e.team === h.team && e.lane === lane && e.tier < tier) { tier = e.tier; tw = e; }
  const [cx, cy] = map.cores[h.team];
  if (!tw) return [cx, cy];
  const d = dist(tw, { x: cx, y: cy }) || 1;
  return [tw.x + div((cx - tw.x) * 2 * T, d), tw.y + div((cy - tw.y) * 2 * T, d)];
}

function botCast(s, h, slot, target) {
  if (castError(h, slot)) return false;
  heroCommand(s, h, { op: C.CAST, slot, ...target });
  return h.order.t === O_CAST || h.castAt === s.tick;
}

/** Try offensive abilities on an enemy hero. */
function botOffense(s, h, t) {
  const abs = HEROES[h.type].abilities;
  for (let slot = 3; slot >= 0; slot--) {
    if (castError(h, slot)) continue;
    const ab = abs[slot];
    const d = dist(h, t);
    switch (ab.kind) {
      case A.NUKE: case A.CHARGE: if (d < ab.range + 200 && botCast(s, h, slot, { target: t.id })) return true; break;
      case A.LINE: if (d < ab.range - 100 && botCast(s, h, slot, { x: t.x, y: t.y })) return true; break;
      case A.AREA: if (d < ab.range + 100 && botCast(s, h, slot, { x: t.x, y: t.y })) return true; break;
      case A.ZONE: if (!ab.self && d < ab.range && botCast(s, h, slot, { x: t.x, y: t.y })) return true; break;
      case A.NOVA: if (d < ab.radius - 40 && botCast(s, h, slot, {})) return true; break;
      case A.DASH: if (d < ab.range - 100 && botCast(s, h, slot, { x: t.x, y: t.y })) return true; break;
      case A.BUFF: if (d < 5 * T && !(ab.buff.evasion && h.hp * 2 > h.maxhp) && botCast(s, h, slot, {})) return true; break;
    }
  }
  return false;
}

/** Heal / shield / sanctuary for hurt allies. */
function botSupport(s, h) {
  const abs = HEROES[h.type].abilities;
  for (let slot = 0; slot < 4; slot++) {
    const ab = abs[slot];
    if (castError(h, slot)) continue;
    if (ab.kind === A.HEAL || ab.kind === A.SHIELD) {
      let best = null, bp = 60;
      for (const a of s.heroes) {
        if (!a.alive || a.team !== h.team || dist(a, h) > ab.range + 100) continue;
        const pct = div(a.hp * 100, a.maxhp);
        if (pct < bp) { bp = pct; best = a; }
      }
      if (best && botCast(s, h, slot, { target: best.id })) return true;
    }
    if (ab.kind === A.ZONE && ab.self) {
      let hurt = 0;
      for (const a of s.heroes) if (a.alive && a.team === h.team && dist(a, h) < ab.radius && a.hp * 2 < a.maxhp) hurt++;
      if (hurt >= 1 && botCast(s, h, slot, {})) return true;
    }
  }
  return false;
}

function botThink(s, h) {
  // Spend skill points: ultimate first, then the hero's priority.
  while (h.points > 0) {
    if (canLevel(h, 3)) { levelUp(h, 3); continue; }
    const pr = HEROES[h.type].skills;
    let done = false;
    for (const slot of pr) if (canLevel(h, slot)) { levelUp(h, slot); done = true; break; }
    if (!done) break;
  }
  if (!h.alive || h.dash) return;
  const map = buildMap();
  const [fx, fy] = map.fountains[h.team];
  // Shopping.
  if (atShop(s, h)) {
    for (const it of HEROES[h.type].build) {
      if (h.items.includes(it)) continue;
      const p = buyPlan(h, it);
      if (!p.err) buy(s, h, it);
      break;
    }
  }
  const hpPct = div(h.hp * 100, h.maxhp);
  if (h.bot.retreat) {
    if (hpPct >= 95 && h.mana * 10 >= h.st.mana * 7) h.bot.retreat = false;
    else {
      if (h.order.t !== O_MOVE || h.order.x !== fx) heroCommand(s, h, { op: C.MOVE, x: fx, y: fy });
      return;
    }
  }
  // Threats around.
  let foe = null, foeScore = Infinity, foes = 0, friends = 0;
  for (const e of s.heroes) {
    if (!e.alive || e === h) continue;
    const d = dist(e, h);
    if (e.team === h.team) { if (d < 9 * T) friends++; continue; }
    if (d > 9 * T) continue;
    foes++;
    const score = e.hp + d;
    if (score < foeScore) { foeScore = score; foe = e; }
  }
  if (hpPct < 30 || (foes > friends + 1 && hpPct < 55)) {
    h.bot.retreat = true;
    // Escape abilities.
    const abs = HEROES[h.type].abilities;
    for (let slot = 0; slot < 4; slot++) if (foes && (abs[slot].kind === A.BLINK || abs[slot].kind === A.DASH)) { if (botCast(s, h, slot, { x: fx, y: fy })) return; }
    heroCommand(s, h, { op: C.MOVE, x: fx, y: fy });
    return;
  }
  if (botSupport(s, h)) return;
  // Enemy tower threat: are we inside an enemy tower's range without creeps to tank?
  let tower = null;
  for (const e of s.ents) {
    if (!e.alive || (e.kind !== K_TOWER && e.kind !== K_FOUNTAIN) || e.team === h.team) continue;
    const r = attackStats(e).range + h.radius + 120;
    if (dist2(e, h) < r * r) { tower = e; break; }
  }
  const towerOnMe = tower && tower.tgt === h.id;
  if (foe) {
    const foePct = div(foe.hp * 100, foe.maxhp);
    const underTower = (() => { for (const e of s.ents) if (e.alive && (e.kind === K_TOWER || e.kind === K_FOUNTAIN) && e.team === foe.team && dist2(e, foe) < TOWER.range * TOWER.range) return true; return false; })();
    const brave = (hpPct >= foePct + 10 || foePct < 35) && foes <= friends + 1 && (!underTower || foePct < 20) && !towerOnMe;
    if (brave) {
      if (botOffense(s, h, foe)) return;
      if (h.order.t !== O_ATTACK || h.order.target !== foe.id) heroCommand(s, h, { op: C.ATTACK, target: foe.id });
      return;
    }
  }
  if (towerOnMe || (tower && tower.kind === K_FOUNTAIN)) {
    const d = dist(h, tower) || 1;
    heroCommand(s, h, { op: C.MOVE, x: h.x + div((h.x - tower.x) * 4 * T, d), y: h.y + div((h.y - tower.y) * 4 * T, d) });
    return;
  }
  // Farm: last hits, then push.
  const dmg = h.st.dmg;
  let lh = null, lhd = Infinity, any = null, anyd = Infinity;
  for (const e of s.ents) {
    if (!e.alive || (e.kind !== K_CREEP && e.kind !== K_TOWER && e.kind !== K_CORE) || e.team === h.team || invulnerable(s, e)) continue;
    const d = dist(e, h);
    if (d > 8 * T) continue;
    if (e.kind === K_CREEP) {
      const eff = div(dmg * 100, 100 + 6 * e.armor);
      if (e.hp <= eff + 10 && d < lhd) { lhd = d; lh = e; }
      if (d < anyd) { anyd = d; any = e; }
    } else {
      // Structures: only with our creeps nearby to tank.
      let cover = 0;
      const r2 = (TOWER.range + 100) * (TOWER.range + 100);
      for (const c of s.ents) if (c.alive && c.kind === K_CREEP && c.team === h.team && dist2(c, e) < r2) cover++;
      if (pushing(s, h)) for (const a of s.heroes) if (a !== h && a.alive && a.team === h.team && dist2(a, e) < r2) cover++;
      if (cover >= 2 && !any) { any = e; anyd = d; }
    }
  }
  const t = lh || any;
  if (t) {
    if (h.order.t !== O_ATTACK || h.order.target !== t.id) heroCommand(s, h, { op: C.ATTACK, target: t.id });
    return;
  }
  const [lx, ly] = laneFront(s, h);
  const [cx, cy] = map.cores[h.team];
  const d = isqrt((cx - lx) * (cx - lx) + (cy - ly) * (cy - ly)) || 1;
  const gx = lx + div((cx - lx) * 150, d), gy = ly + div((cy - ly) * 150, d);
  if (dist2(h, { x: gx, y: gy }) > 2 * T * 2 * T && (h.order.t !== O_AMOVE || Math.abs(h.order.x - gx) + Math.abs(h.order.y - gy) > T)) heroCommand(s, h, { op: C.AMOVE, x: gx, y: gy });
}

// --- step ----------------------------------------------------------------------------------------

/** Advance one tick. cmds: [{slot, data}] */
export function step(s, cmds) {
  s.events = [];
  if (s.over) { s.tick++; return; }
  for (const e of s.ents) { e.px = e.x; e.py = e.y; }
  for (const p of s.projs) { p.px = p.x; p.py = p.y; }
  if (cmds) for (const c of cmds) applyCommand(s, c.slot, c.data);
  if (s.tick >= s.waveAt) { spawnWave(s); s.waveAt += WAVE_EVERY; }
  for (const c of s.camps) if (c.alive <= 0 && c.respawnAt && s.tick >= c.respawnAt) {
    // Wait until no hero stands in the camp.
    const camp = buildMap().camps[c.id];
    if (!s.heroes.some((h) => h.alive && dist2(h, camp) < 6 * T * 6 * T)) spawnCamp(s, c);
  }
  if (s.tick % (30 * S) === 0) choosePushLanes(s);
  for (const h of s.heroes) if (h.ctrl < 0 && (s.tick + h.hero) % 4 === 0 && !s.passive.includes(h.team)) botThink(s, h);
  for (const e of s.ents) stepStatus(s, e);
  for (let i = 0; i < s.ents.length; i++) {
    const e = s.ents[i];
    if (e.kind === K_HERO) { stepHero(s, e); continue; }
    if (!e.alive) continue;
    switch (e.kind) {
      case K_CREEP: stepCreep(s, e); break;
      case K_NEUTRAL: stepNeutral(s, e); break;
      case K_TOWER: stepTower(s, e); break;
      case K_FOUNTAIN: stepFountain(s, e); break;
    }
  }
  stepProjectiles(s);
  stepZones(s);
  separate(s);
  // Drop the dead (heroes stay: they respawn; structures stay as ruins).
  if (s.ents.some((e) => !e.alive && (e.kind === K_CREEP || e.kind === K_NEUTRAL))) {
    s.ents = s.ents.filter((e) => e.alive || e.kind === K_HERO || e.kind === K_TOWER || e.kind === K_CORE);
    for (const [id, e] of s.byId) if (!e.alive && (e.kind === K_CREEP || e.kind === K_NEUTRAL)) s.byId.delete(id);
  }
  s.tick++;
}

/** Places by player slot: winners 1, losers 2. */
export function placings(s) {
  return s.players.map((P) => (s.winner < 0 ? 1 : P.team === s.winner ? 1 : 2));
}

export function hash(s) {
  let h = 2166136261 >>> 0;
  const mix = (v) => { let u = v | 0; for (let k = 0; k < 4; k++) { h = Math.imul(h ^ (u & 0xff), 16777619) >>> 0; u >>>= 8; } };
  mix(s.tick); mix(s.winner); mix(s.rng); mix(s.ents.length); mix(s.projs.length);
  for (const e of s.ents) {
    mix(e.id); mix(e.x); mix(e.y); mix(e.hp); mix(e.alive ? 1 : 0);
    if (e.kind === K_HERO) { mix(e.gold); mix(e.xp); mix(e.mana); for (const it of e.items) mix(it); }
  }
  return h >>> 0;
}

/** Adapter for LockstepSession / LocalLockstep. */
export const thornwoodSim = { init, step, hash, ticksPerTurn: TICKS_PER_TURN };
