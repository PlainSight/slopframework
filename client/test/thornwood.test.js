// Thornwood sim: determinism, bots, shop recipes, abilities, structures, leaving.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  init, step, hash, buyPlan, canLevel, castError, placings, isInvulnerable, findPath,
  K_HERO, K_CREEP, K_TOWER, K_CORE, O_MOVE,
} from '../../games/thornwood/client/sim.js';
import { encode, decodeCmd, C } from '../../games/thornwood/client/cmd.js';
import { HEROES, ITEMS, T, RECIPES, BASIC_ITEMS, itemPrice } from '../../games/thornwood/client/defs.js';
import { buildMap } from '../../games/thornwood/client/map.js';

/** A match where every hero is a bot. */
function botGame(seed, ticks) {
  const s = init({ seed, picks: [-1], teams: [0] }, [{}]);
  for (const h of s.heroes) h.ctrl = -1;
  const hashes = [];
  for (let t = 0; t < ticks && !s.over; t++) {
    step(s, []);
    if (t % 600 === 0) hashes.push(hash(s));
  }
  return { s, hashes };
}

test('thornwood: data — 6 heroes × 4 abilities, 16 items with 6 recipes, 5 towers per lane per team', () => {
  assert.equal(HEROES.length, 6);
  for (const h of HEROES) assert.equal(h.abilities.length, 4);
  assert.equal(ITEMS.length, 16);
  assert.equal(RECIPES.length, 6);
  assert.equal(BASIC_ITEMS.length, 10);
  for (const r of RECIPES) for (const p of ITEMS[r].parts) assert.ok(BASIC_ITEMS.includes(p), 'recipes are made of basic items');
  const map = buildMap();
  for (let team = 0; team < 2; team++) for (let lane = 0; lane < 3; lane++) {
    assert.equal(map.towers.filter((t) => t.team === team && t.lane === lane).length, 5);
  }
  // Lanes are walkable end to end.
  for (const L of map.lanes) {
    const p = findPath(L[0][0], L[0][1], L[L.length - 1][0], L[L.length - 1][1]);
    assert.ok(p && p.length, 'lane path exists');
  }
});

test('thornwood: bot matches are deterministic and progress', () => {
  const a = botGame(3, 20 * 60 * 8);
  const b = botGame(3, 20 * 60 * 8);
  assert.deepEqual(a.hashes, b.hashes);
  assert.equal(hash(a.s), hash(b.s));
  const lv = a.s.heroes.map((h) => h.level);
  assert.ok(Math.min(...lv) >= 3, `heroes level up (${lv})`);
  assert.ok(a.s.heroes.some((h) => h.items.some((i) => i >= 0)), 'bots buy items');
  assert.ok(a.s.heroes.reduce((n, h) => n + h.lastHits, 0) > 20, 'bots last-hit creeps');
});

test('thornwood: commands round-trip', () => {
  assert.deepEqual(decodeCmd(encode.move(1234, 5678)), { op: C.MOVE, x: 1234, y: 5678 });
  assert.deepEqual(decodeCmd(encode.attack(42)), { op: C.ATTACK, target: 42 });
  assert.deepEqual(decodeCmd(encode.cast(2)), { op: C.CAST, slot: 2 });
  assert.deepEqual(decodeCmd(encode.cast(1, 77)), { op: C.CAST, slot: 1, target: 77 });
  assert.deepEqual(decodeCmd(encode.cast(3, { x: 10, y: 20 })), { op: C.CAST, slot: 3, x: 10, y: 20 });
  assert.deepEqual(decodeCmd(encode.buy(13)), { op: C.BUY, item: 13 });
  assert.equal(decodeCmd(new Uint8Array([99])), null);
  assert.equal(decodeCmd(new Uint8Array([C.MOVE, 1])), null);
});

test('thornwood: recipes use carried parts and buy the rest', () => {
  const s = init({ seed: 1, picks: [0], teams: [0] }, [{}]);
  const h = s.heroes[0];
  h.gold = 5000;
  // Warblade = 2× Short Blade + Quick Gloves + fee; carrying one blade.
  step(s, [{ slot: 0, data: encode.buy(0) }]);
  assert.deepEqual(h.items, [0, -1, -1, -1]);
  const plan = buyPlan(h, 10);
  assert.equal(plan.cost, ITEMS[10].cost + ITEMS[0].cost + ITEMS[5].cost);
  const before = h.gold;
  step(s, [{ slot: 0, data: encode.buy(10) }]);
  assert.deepEqual(h.items, [10, -1, -1, -1]);
  assert.ok(Math.abs(h.gold - (before - plan.cost)) <= 1, 'paid the plan (plus at most 1 passive gold)');
  assert.equal(plan.cost + ITEMS[0].cost, itemPrice(10));
  assert.equal(h.st.dmg, HEROES[0].dmg + ITEMS[10].dmg);
  // Full inventory: a recipe with none of its parts can't fit.
  h.items = [1, 1, 1, 1];
  assert.equal(buyPlan(h, 13).err, 'Inventory full');
  // ...but one whose parts are carried can.
  assert.ok(!buyPlan(h, 11).err || buyPlan(h, 11).err === 'Not enough gold');
  // Away from the fountain, no shopping.
  h.items = [-1, -1, -1, -1];
  h.x = 48 * T; h.y = 48 * T;
  step(s, [{ slot: 0, data: encode.buy(0) }]);
  assert.deepEqual(h.items, [-1, -1, -1, -1]);
  assert.ok(s.events.some((e) => e.k === 'err'));
});

test('thornwood: abilities — learning rules, mana, cooldown, stun', () => {
  const s = init({ seed: 2, picks: [2], teams: [0] }, [{}]); // Mossmage
  const h = s.heroes[0];
  assert.equal(castError(h, 0), 'Not learned');
  assert.ok(!canLevel(h, 3), 'no ultimate before level 6');
  step(s, [{ slot: 0, data: encode.level(0) }]);
  assert.equal(h.ab[0], 1);
  assert.ok(!canLevel(h, 0), 'one point at level 1');
  // Put an enemy hero in range and aim the Spark Bolt skill shot at it.
  const foe = s.heroes[3];
  foe.x = h.x + 400; foe.y = h.y; foe.ctrl = 0; // keep the bot from moving it
  s.players[0].left = false;
  const mana = h.mana, hp = foe.hp;
  step(s, [{ slot: 0, data: encode.cast(0, { x: foe.x, y: foe.y }) }]);
  assert.equal(h.mana, mana - HEROES[2].abilities[0].mana[0] + 0);
  assert.ok(h.abcd[0] > 0);
  for (let i = 0; i < 20; i++) step(s, []);
  assert.ok(foe.hp < hp, 'bolt hits');
  assert.equal(castError(h, 0), 'On cooldown');
});

/** A hero (type) and an enemy hero 600 sub-tiles apart along the mid lane, with the hero's skill shot learned. */
function shotSetup(type) {
  const s = init({ seed: 5, picks: [type], teams: [0] }, [{}]);
  // Mid lane, just before the river: no towers in reach.
  const [[x0, y0], [x1, y1]] = buildMap().lanes[1], l = Math.hypot(x1 - x0, y1 - y0);
  const ux = (x1 - x0) / l, uy = (y1 - y0) / l;
  const ax = Math.round(x0 + (x1 - x0) * 0.42), ay = Math.round(y0 + (y1 - y0) * 0.42);
  const h = s.heroes[0], foe = s.heroes[3], ally = s.heroes[4];
  for (const o of s.heroes) if (o !== h) o.ctrl = 0; // nobody else moves on their own
  h.x = ax; h.y = ay;
  foe.x = Math.round(ax + ux * 600); foe.y = Math.round(ay + uy * 600);
  ally.x = Math.round(ax + ux * 760 + uy * 60); ally.y = Math.round(ay + uy * 760 - ux * 60);
  const slot = HEROES[type].abilities.findIndex((a) => a.kind === 'line');
  h.ab[slot] = 1;
  const cast = () => step(s, [{ slot: 0, data: encode.cast(slot, { x: foe.x, y: foe.y }) }]);
  const run = (n = 30) => { for (let i = 0; i < n; i++) step(s, []); };
  return { s, h, foe, ally, slot, cast, run, ux, uy, ax, ay };
}

test('thornwood: every hero has exactly one skill shot, each with its own effect', () => {
  const effects = HEROES.map((hd) => hd.abilities.filter((a) => a.kind === 'line').map((a) => a.hit));
  for (const e of effects) assert.equal(e.length, 1);
  assert.equal(new Set(effects.flat()).size, HEROES.length);
});

test('thornwood: skill shot effects', () => {
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  { // Bramblewarden: Vine Lash pulls the target in.
    const t = shotSetup(0), hp = t.foe.hp;
    t.cast(); t.run();
    assert.ok(t.foe.hp < hp);
    assert.ok(d(t.h, t.foe) < 200, `pulled next to the warden (${d(t.h, t.foe)})`);
  }
  { // Ashfeather: Piercing Arrow hits both heroes in the line.
    const t = shotSetup(1), a = t.foe.hp, b = t.ally.hp;
    t.cast(); t.run();
    assert.ok(t.foe.hp < a && t.ally.hp < b);
  }
  { // Mossmage: Spark Bolt bursts and catches the hero behind.
    const t = shotSetup(2), b = t.ally.hp;
    t.cast(); t.run();
    assert.ok(t.ally.hp < b, 'blast splashes');
  }
  { // Fernsong: Dream Seed puts the first one hit to sleep, not the one behind.
    const t = shotSetup(3), b = t.ally.hp;
    t.cast(); t.run(16);
    assert.ok(t.foe.st.stun || t.foe.buffs.some((x) => x.stun));
    assert.equal(t.ally.hp, b);
  }
  { // Tusk: Boulder Toss knocks the target further away.
    const t = shotSetup(4), before = d(t.h, t.foe);
    t.cast(); t.run();
    assert.ok(d(t.h, t.foe) > before + 200, `knocked back (${before} -> ${d(t.h, t.foe)})`);
  }
  { // Duskfang: Shadow Dagger takes her to the target.
    const t = shotSetup(5);
    t.cast(); t.run(12);
    assert.ok(d(t.h, t.foe) < 250, `jumped to the target (${d(t.h, t.foe)})`);
  }
});

test('thornwood: towers are protected in order; core opens after a base tower', () => {
  const s = init({ seed: 4, picks: [0], teams: [0] }, [{}]);
  const towers = s.ents.filter((e) => e.kind === K_TOWER && e.team === 1 && e.lane === 1).sort((a, b) => a.tier - b.tier);
  assert.ok(!isInvulnerable(s, towers[0]));
  assert.ok(isInvulnerable(s, towers[1]));
  const core = s.ents.find((e) => e.kind === K_CORE && e.team === 1);
  assert.ok(isInvulnerable(s, core));
  for (const t of towers) { t.hp = 1; t.alive = false; }
  step(s, []);
  // Recompute happens when a tower is killed by damage; force it by killing one through the sim.
  // Killing any tower through the sim refreshes the protection (mid's base tower is already gone).
  const t5 = s.ents.find((e) => e.kind === K_TOWER && e.team === 1 && e.lane === 0 && e.tier === 1);
  const h = s.heroes[0];
  t5.hp = 1; h.x = t5.x - 200; h.y = t5.y;
  step(s, [{ slot: 0, data: encode.attack(t5.id) }]);
  for (let i = 0; i < 60 && t5.alive; i++) step(s, []);
  assert.ok(!t5.alive);
  assert.ok(!isInvulnerable(s, core), 'core opens once a lane’s base tower is down');
});

test('thornwood: a leaving player becomes a bot; a team with no humans left loses', () => {
  const s = init({ seed: 5, picks: [1, 4], teams: [0, 1] }, [{}, {}]);
  const h = s.byId.get(s.players[0].hero);
  assert.equal(h.ctrl, 0);
  step(s, [{ slot: 0, data: encode.surrender() }]);
  assert.equal(h.ctrl, -1);
  assert.ok(s.over);
  assert.equal(s.winner, 1);
  assert.deepEqual(placings(s), [2, 1]);
});

test('thornwood: move orders path around trees', () => {
  const s = init({ seed: 6, picks: [5], teams: [0] }, [{}]);
  const h = s.heroes[0];
  // Somewhere across the jungle.
  const gx = 28 * T, gy = 57 * T;
  step(s, [{ slot: 0, data: encode.move(gx, gy) }]);
  assert.equal(h.order.t, O_MOVE);
  for (let i = 0; i < 20 * 40 && h.order.t === O_MOVE; i++) step(s, []);
  assert.ok(Math.hypot(h.x - gx, h.y - gy) < 2 * T, `arrived (${h.x},${h.y})`);
  assert.ok(s.ents.some((e) => e.kind === K_CREEP) && s.heroes.every((x) => x.kind === K_HERO));
});

test('thornwood: tutorial keeps the enemy heroes home until released', () => {
  const s = init({ seed: 9, picks: [1], teams: [0], tutorial: true }, [{}]);
  assert.deepEqual(s.passive, [1]);
  const home = s.heroes.filter((h) => h.team === 1).map((h) => [h.x, h.y]);
  const ally = s.heroes.find((h) => h.team === 0 && h.ctrl < 0), a0 = [ally.x, ally.y];
  for (let i = 0; i < 400; i++) step(s, []);
  s.heroes.filter((h) => h.team === 1).forEach((h, i) => assert.ok(Math.hypot(h.x - home[i][0], h.y - home[i][1]) < 2 * T, 'enemy stays in base'));
  assert.ok(Math.hypot(ally.x - a0[0], ally.y - a0[1]) > 5 * T, 'allied bots still play');
  s.passive = [];
  for (let i = 0; i < 400; i++) step(s, []);
  assert.ok(s.heroes.filter((h) => h.team === 1).some((h, i) => Math.hypot(h.x - home[i][0], h.y - home[i][1]) > 5 * T), 'released');
});
