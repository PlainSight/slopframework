// Ironvale sim: determinism, combat timing, economy and command validation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { init, step, hash, spawnUnit, K_UNIT, K_BLD, O_GATHER } from '../../games/ironvale/client/sim.js';
import { encode, decodeCmd, C } from '../../games/ironvale/client/cmd.js';
import { UNITS, T, BASIC } from '../../games/ironvale/client/defs.js';
import { CPU } from '../../games/ironvale/client/ai.js';

function cpuGame(seed, races, level, maxMin = 14) {
  const s = init({ seed, races }, [{}, {}]);
  const cpus = [new CPU(0, level), new CPU(1, level)];
  let pend = [];
  const hashes = [];
  for (let t = 0; t < 20 * 60 * maxMin && !s.over; t++) {
    for (const c of cpus) for (const d of c.think(s)) pend.push({ slot: c.slot, data: d });
    let cmds = [];
    if (t % 2 === 0) { cmds = pend; pend = []; }
    step(s, cmds);
    if (t % 600 === 0) hashes.push(hash(s));
  }
  return { s, hashes };
}

test('ironvale: CPU vs CPU games finish and are deterministic', () => {
  const a = cpuGame(5, [0, 1], 'normal');
  const b = cpuGame(5, [0, 1], 'normal');
  assert.ok(a.s.over && a.s.winner >= 0, `game ended (tick ${a.s.tick})`);
  assert.deepEqual(a.hashes, b.hashes);
  assert.equal(hash(a.s), hash(b.s));
});

test('ironvale: basic-unit mirror fights take about 12 seconds', () => {
  for (const type of UNITS.map((u, i) => i).filter((i) => UNITS[i].role === BASIC)) {
    const s = init({ seed: 5, races: [UNITS[type].race, UNITS[type].race] }, [{}, {}]);
    for (const e of s.ents) if (e.kind === K_UNIT) e.alive = false;
    const hq = (p) => s.ents.find((e) => e.kind === K_BLD && e.owner === p);
    const a = spawnUnit(s, type, 0, hq(0)), b = spawnUnit(s, type, 1, hq(1));
    a.x = 31 * T; a.y = 20 * T; b.x = a.x + UNITS[type].range + 2 * UNITS[type].radius - 10; b.y = a.y;
    let t = 0;
    while (a.alive && b.alive && t < 2400) { step(s, []); t++; }
    const sec = t / 20;
    assert.ok(sec >= 10 && sec <= 14, `${UNITS[type].name} mirror took ${sec}s`);
  }
});

test('ironvale: workers gather and deliver ore', () => {
  const s = init({ seed: 3, races: [0, 1] }, [{}, {}]);
  const cmds = [0, 1].map((p) => {
    const ws = s.ents.filter((e) => e.alive && e.kind === K_UNIT && e.owner === p);
    const hq = s.ents.find((e) => e.kind === K_BLD && e.owner === p);
    const ore = s.ents.filter((e) => e.kind === 2).sort((x, y) => Math.hypot(x.x - hq.x, x.y - hq.y) - Math.hypot(y.x - hq.x, y.y - hq.y))[0];
    return { slot: p, data: encode.gather(ws.map((w) => w.id), ore.id) };
  });
  for (let t = 0; t < 1200; t++) step(s, t === 0 ? cmds : []);
  for (const P of s.players) assert.ok(P.ore > 250, `ore after a minute: ${P.ore}`);
  assert.ok(s.ents.some((e) => e.alive && e.kind === K_UNIT && e.order.t === O_GATHER));
});

test('ironvale: commands are validated (no controlling enemy units, costs enforced)', () => {
  const s = init({ seed: 3, races: [0, 0] }, [{}, {}]);
  const enemy = s.ents.find((e) => e.alive && e.kind === K_UNIT && e.owner === 1);
  const hq0 = s.ents.find((e) => e.kind === K_BLD && e.owner === 0);
  step(s, [{ slot: 0, data: encode.move([enemy.id], 10, 10) }, { slot: 0, data: encode.train(hq0.id, 3) }]);
  for (let t = 0; t < 40; t++) step(s, []);
  assert.equal(enemy.order.t, 0, 'enemy unit ignored my move');
  assert.equal(hq0.prod.length, 0, 'HQ cannot train a Mortar');
  // Too poor for a second Rigger after the first (50 ore start).
  step(s, [{ slot: 0, data: encode.train(hq0.id, 0) }, { slot: 0, data: encode.train(hq0.id, 0) }]);
  assert.equal(hq0.prod.length, 1);
  // Surrender ends the game.
  step(s, [{ slot: 1, data: encode.surrender() }]);
  assert.ok(s.over);
  assert.equal(s.winner, 0);
});

test('ironvale: command encoding round-trips', () => {
  const d = decodeCmd(encode.move([1, 200, 70000], 1234, 4321, true));
  assert.deepEqual(d, { op: C.MOVE, queue: true, x: 1234, y: 4321, ids: [1, 200, 70000] });
  assert.deepEqual(decodeCmd(encode.build(9, 3, 40, 41)), { op: C.BUILD, queue: false, worker: 9, type: 3, tx: 40, ty: 41 });
  assert.deepEqual(decodeCmd(encode.rally([5], 10, 20, -1)), { op: C.RALLY, x: 10, y: 20, target: -1, ids: [5] });
  assert.equal(decodeCmd(Uint8Array.of(C.MOVE, 1)), null, 'truncated command rejected');
});
