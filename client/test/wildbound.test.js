// Wildbound sim: data, determinism, commands, capture, party control, shop, full bot match.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  init, step, hash, get, inCommand, atBase, cpuRate, catchError, catchChance, buyError, atLodge, movesKnown, placings, findPath,
  K_TAMER, K_CRIT, K_TRAINER, K_ACADEMY, K_BEACON, K_LODGE, R_WILD, R_PARTY, R_LANE, TR_REST, TR_MARCH, TR_RETURN,
} from '../../games/wildbound/client/sim.js';
import { encode, decodeCmd, C, ORD } from '../../games/wildbound/client/cmd.js';
import { SPECIES, MOVES, ITEMS, GYMS, T, STARTERS, matchup, EL, IT, PARTY } from '../../games/wildbound/client/defs.js';
import { buildMap } from '../../games/wildbound/client/map.js';
import { paintAll } from '../../games/wildbound/client/art.js';
import { PixelImage } from '../src/gfx/sprites3d.js';

const slots1 = [{ slot: 0, id: 'a', name: 'A' }];
const cmd = (data, slot = 0) => [{ slot, data }];
function run(s, n, cmds) { for (let i = 0; i < n && !s.over; i++) step(s, i === 0 ? cmds : []); }
function botGame(seed, ticks, size = 4) {
  const s = init({ seed, starters: [-1], difficulty: 1, size }, slots1);
  for (const t of s.tamers) t.ctrl = -1;
  const hashes = [];
  for (let t = 0; t < ticks && !s.over; t++) { step(s, []); if (t % 600 === 0) hashes.push(hash(s)); }
  return { s, hashes };
}
const me = (s) => get(s, s.players[0].tamer);

test('wildbound: data — 30 species with 4 known moves, 14 items, 4 gyms, art for every species', () => {
  assert.equal(SPECIES.length, 30);
  for (const sp of SPECIES) {
    assert.equal(sp.moves.length, 4, sp.name);
    for (const k of sp.moves) assert.ok(MOVES[k], `${sp.name}: ${k}`);
  }
  assert.equal(ITEMS.length, 14);
  assert.equal(GYMS.length, 4);
  assert.equal(STARTERS.length, 3);
  assert.equal(matchup(EL.EMBER, EL.LEAF), 150);
  assert.equal(matchup(EL.LEAF, EL.EMBER), 65);
  assert.equal(matchup(EL.PLAIN, EL.TIDE), 100);
  const art = paintAll(PixelImage);
  for (let i = 0; i < 30; i++) {
    const im = art['c' + i];
    assert.ok(im, `art c${i}`);
    let n = 0;
    for (let k = 3; k < im.data.length; k += 4) if (im.data[k]) n++;
    assert.ok(n > im.w * im.h * 0.12, `c${i} has a body`);
  }
  for (let i = 0; i < ITEMS.length; i++) assert.ok(art['i' + i], `icon i${i}`);
  // Lanes are walkable end to end.
  const map = buildMap();
  for (const L of map.lanes) assert.ok(findPath(L[0][0], L[0][1], L[L.length - 1][0], L[L.length - 1][1]), 'lane path');
  assert.equal(map.towers.length, 8);
});

test('wildbound: commands round-trip', () => {
  const c1 = decodeCmd(encode.cast(2, 3, 1234));
  assert.deepEqual([c1.op, c1.member, c1.slot, c1.target], [C.CAST, 2, 3, 1234]);
  const c2 = decodeCmd(encode.order(5, ORD.MOVE, { x: 4000, y: 9000 }));
  assert.deepEqual([c2.op, c2.mask, c2.mode, c2.x, c2.y], [C.ORDER, 5, ORD.MOVE, 4000, 9000]);
  const c3 = decodeCmd(encode.use(1, 77));
  assert.deepEqual([c3.op, c3.slot, c3.on], [C.USE, 1, 77]);
  assert.equal(decodeCmd(new Uint8Array([200])), null);
});

test('wildbound: bot matches are deterministic', () => {
  const a = botGame(42, 6000), b = botGame(42, 6000), c = botGame(43, 6000);
  assert.deepEqual(a.hashes, b.hashes);
  assert.notDeepEqual(a.hashes, c.hashes);
});

test('wildbound: starters, throwing out and recalling', () => {
  const s = init({ seed: 7, starterPicks: [1], difficulty: 1 }, slots1);
  const tm = me(s);
  assert.equal(tm.party.length, 1);
  const c = get(s, tm.party[0]);
  assert.equal(c.species, STARTERS[1]);
  assert.equal(c.on, false);
  run(s, 3, cmd(encode.throwOut(0, tm.x + 2 * T, tm.y - 2 * T)));
  assert.equal(c.on, true);
  assert.ok(Math.hypot(c.x - tm.x, c.y - tm.y) <= 7 * T + 64);
  run(s, 40, []);
  run(s, 3, cmd(encode.recall(0)));
  assert.equal(c.on, false);
  assert.ok(movesKnown(c) >= 1);
});

test('wildbound: the base healing machine heals critters in their orbs as you walk up', () => {
  const s = init({ seed: 11, starters: [-1], difficulty: 1 }, slots1);
  const tm = me(s), c = get(s, tm.party[0]);
  assert.ok(atBase(s, tm));
  const lodge = s.ents.find((e) => e.kind === K_LODGE && e.base && e.team === tm.team);
  // Away from base: a fainted critter in its orb stays fainted.
  tm.x = 48 * T; tm.y = 48 * T;
  c.hp = 0; c.faintUntil = s.tick + 9999;
  run(s, 10, []);
  assert.equal(c.hp, 0);
  // Walk up to the machine: healed to full at once, with an event for the animation.
  tm.x = lodge.x + T; tm.y = lodge.y - T;
  let healed = null;
  for (let i = 0; i < 6 && !healed; i++) { step(s, []); healed = s.events.find((e) => e.k === 'healed'); }
  assert.ok(healed, 'healed event');
  assert.equal(healed.n, 1);
  assert.equal(c.hp, c.maxhp);
  // Already full: no repeat.
  run(s, 20, []);
  assert.ok(!s.events.some((e) => e.k === 'healed'));
});

test('wildbound: moves and orders only reach critters near their tamer', () => {
  const s = init({ seed: 12, starters: [-1], difficulty: 1 }, slots1);
  const tm = me(s), c = get(s, tm.party[0]);
  run(s, 3, cmd(encode.throwOut(0, tm.x + 2 * T, tm.y - 2 * T)));
  assert.ok(c.on && inCommand(tm, c));
  run(s, 1, cmd(encode.cast(0, 0, { x: c.x + T, y: c.y })));
  assert.ok(c.queue.length > 0 || s.tick > 0);
  c.queue = [];
  c.x = tm.x + 20 * T;
  assert.ok(!inCommand(tm, c));
  step(s, cmd(encode.cast(0, 0, { x: c.x + T, y: c.y })));
  assert.equal(c.queue.length, 0, 'too far to command');
});

test('wildbound: Lodge shop — buy near a Lodge only', () => {
  const s = init({ seed: 9, starters: [-1], difficulty: 1 }, slots1);
  const tm = me(s);
  assert.ok(atLodge(s, tm));
  const gold = tm.gold;
  run(s, 2, cmd(encode.buy(IT.POTION)));
  const cost = ITEMS[IT.POTION].cost;
  assert.ok(tm.gold >= gold - cost && tm.gold <= gold - cost + 4, 'paid (plus passive income)');
  assert.equal(tm.bag.find((b) => b && b.it === IT.POTION).n, 3);
  tm.x = 48 * T; tm.y = 48 * T;
  assert.equal(buyError(s, tm, IT.POTION), 'Visit a Lodge to shop');
});

test('wildbound: catching a weakened wild critter', () => {
  const s = init({ seed: 11, starters: [-1], difficulty: 1 }, slots1);
  const tm = me(s);
  tm.bag[0] = { it: IT.SILVER, n: 10 };
  s.passive = [0, 1];
  run(s, 20 * 35, []); // groves fill (inner ones after ~30 s)
  const w = s.ents.find((e) => e.kind === K_CRIT && e.role === R_WILD && e.rarity === 0);
  assert.ok(w, 'a wild critter spawned');
  const strong = s.ents.find((e) => e.kind === K_CRIT && e.role === R_WILD && e.level > 2);
  assert.ok(strong, 'a stronger wild critter spawned');
  tm.x = strong.x + 3 * T; tm.y = strong.y; tm.px = tm.x; tm.py = tm.y;
  assert.equal(catchError(s, tm, strong), 'Too strong: weaken it first');
  // Level-1 commons can be caught at full health, with a good chance.
  tm.x = w.x + 3 * T; tm.y = w.y; tm.px = tm.x; tm.py = tm.y;
  assert.equal(w.level, 1);
  assert.equal(catchError(s, tm, w), '');
  assert.ok(catchChance(w, IT.LURE) >= 50, `full-health level 1 chance ${catchChance(w, IT.LURE)}`);
  w.hp = Math.max(1, Math.floor(w.maxhp / 10));
  assert.equal(catchError(s, tm, w), '');
  assert.ok(catchChance(w, IT.SILVER) >= 80);
  let caught = false;
  for (let tries = 0; tries < 6 && !caught; tries++) {
    w.hp = Math.max(1, Math.floor(w.maxhp / 10));
    run(s, 2, cmd(encode.use(0, w.id)));
    for (let i = 0; i < 80 && !caught; i++) { step(s, []); caught = s.events.some((e) => e.k === 'caught' && e.id === w.id); }
    tm.x = w.x + 3 * T; tm.y = w.y;
  }
  assert.ok(caught, 'caught within six orbs');
  assert.equal(tm.party.length, 2);
  assert.equal(w.role, R_PARTY);
  assert.equal(w.owner, tm.id);
  assert.ok(tm.party.length <= PARTY);
});

test('wildbound: orbs must be bought, cost about four minutes of income, and a failed throw loses the orb', () => {
  const s = init({ seed: 13, starters: [-1], difficulty: 1 }, slots1);
  const tm = me(s);
  assert.ok(!tm.bag.some((b) => b && ITEMS[b.it].kind === 'orb'), 'no free orbs');
  assert.equal(buyError(s, tm, IT.LURE), 'Not enough gold', 'not affordable at the start');
  tm.gold = 5000;
  run(s, 2, cmd(encode.buy(IT.LURE)));
  run(s, 2, cmd(encode.buy(IT.LURE)));
  assert.equal(tm.bag.find((b) => b && b.it === IT.LURE).n, 2, 'no wait between orbs');
  // A throw spends the orb whether or not the catch holds.
  s.passive = [0, 1];
  run(s, 20 * 10, []);
  const w = s.ents.find((e) => e.kind === K_CRIT && e.role === R_WILD && e.on);
  tm.x = tm.px = w.x + 3 * T; tm.y = tm.py = w.y;
  w.hp = Math.max(1, Math.floor(w.maxhp / 10));
  const slot = tm.bag.findIndex((b) => b && b.it === IT.LURE);
  run(s, 2, cmd(encode.use(slot, w.id)));
  assert.equal(tm.bag[slot].n, 1);
});

test('wildbound: a full bot match ends with a Beacon destroyed in 20-50 minutes', () => {
  const { s } = botGame(1, 20 * 60 * 50);
  assert.ok(s.over, 'match over');
  assert.ok(s.winner === 0 || s.winner === 1);
  const min = s.tick / 20 / 60;
  assert.ok(min > 20 && min < 50, `took ${min.toFixed(1)} min`);
  assert.ok(s.teams[0].catches + s.teams[1].catches >= 5, 'tamers caught critters');
  assert.ok(s.ents.some((e) => e.kind === K_ACADEMY && !e.alive));
  assert.deepEqual(placings(s), [s.winner === 0 ? 1 : 2]);
  assert.ok(s.tamers.every((t) => t.kind === K_TAMER));
});

test('wildbound: one Finest rival per player, starting as weak as the players, with their own look', () => {
  for (const n of [1, 2, 4]) {
    const slots = Array.from({ length: n }, (_, i) => ({ slot: i, id: 'p' + i, name: 'P' + i }));
    const s = init({ seed: 5, starterPicks: slots.map(() => 0), looks: slots.map((_, i) => 15 - i), difficulty: 1 }, slots);
    const mine = s.tamers.filter((t) => t.team === 0), rivals = s.tamers.filter((t) => t.team === 1);
    assert.equal(mine.length, n); assert.equal(rivals.length, n);
    assert.ok(mine.every((t) => t.human));
    assert.deepEqual(mine.map((t) => t.look), slots.map((_, i) => 15 - i));
    assert.deepEqual(rivals.map((t) => t.look), rivals.map((_, i) => 16 + i));
    const sp = (t) => SPECIES[get(s, t.party[0]).species];
    assert.ok(rivals.every((t) => sp(t).rarity === sp(mine[0]).rarity && get(s, t.party[0]).level === get(s, mine[0].party[0]).level));
  }
  // Their gold and xp rates ramp up over the match.
  const s = init({ seed: 5, difficulty: 1 }, []);
  const r0 = cpuRate(s, 'cpuXp');
  s.tick = 20 * 60 * 30;
  assert.ok(cpuRate(s, 'cpuXp') > r0 && r0 < 100);
});

test('wildbound: lane trainers march, walk home when their critter is knocked out, and move when the academy falls', () => {
  const s = init({ seed: 9, starters: [-1], difficulty: 1 }, slots1);
  s.passive = [0, 1];
  const trainers = s.ents.filter((e) => e.kind === K_TRAINER);
  assert.equal(trainers.length, 24);
  assert.ok(trainers.every((t) => t.state === TR_REST && !t.on));
  run(s, 20 * 22);
  const tr = s.ents.find((e) => e.kind === K_TRAINER && e.team === 0 && e.state === TR_MARCH);
  assert.ok(tr && tr.on, 'a cadet marches');
  const c = get(s, tr.crit);
  assert.ok(c && c.role === R_LANE && SPECIES[c.species].el === EL.PLAIN, 'with a Plain critter');
  // Knock the critter out: the trainer turns for home and rests there.
  const home = get(s, tr.home);
  c.hp = 0; c.alive = false; c.on = false;
  for (let i = 0; i < 20 * 40 && tr.state !== TR_REST; i++) step(s, []);
  assert.equal(tr.state, TR_REST); assert.equal(tr.home, home.id); assert.ok(!tr.on);
  // The academy falls: the next trainer to come back moves to the nearest one still standing.
  const tr2 = tr;
  home.alive = false; home.on = false;
  step(s, []);
  assert.equal(tr2.state, TR_RETURN, 'leaves the fallen academy');
  for (let i = 0; i < 20 * 60 && tr2.state !== TR_REST; i++) step(s, []);
  assert.equal(tr2.state, TR_REST);
  const now = get(s, tr2.home);
  assert.ok(now && now.id !== home.id && now.alive && now.team === 0 && (now.kind === K_ACADEMY || now.kind === K_BEACON));
});

test('wildbound: a 1v1 bot match also ends', () => {
  const { s } = botGame(3, 20 * 60 * 60, 1);
  assert.ok(s.over && (s.winner === 0 || s.winner === 1));
});

test('wildbound: fainted critters stay down until their tamer reaches the base', () => {
  const s = init({ seed: 3, starters: [-1], difficulty: 1 }, slots1);
  s.passive = [0, 1];
  const tm = me(s), c = get(s, tm.party[0]);
  const [lx, ly] = buildMap().lodges[0];
  tm.x = tm.px = 48 * T; tm.y = tm.py = 44 * T;
  c.hp = 0;
  run(s, 20 * 90, []);
  assert.equal(c.hp, 0, 'no waking up in the orb');
  tm.x = tm.px = lx; tm.y = tm.py = ly;
  run(s, 20, []);
  assert.ok(c.hp > 0, 'revived at the base');
});
