// Network simulation of the rollback model: a JS model of the Go relay
// (server/game/rollback.go) plus real RollbackSession clients over links with
// latency and jitter. Verifies convergence and zero desyncs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RollbackSession } from '../src/net/rollback.js';
import { Emitter } from '../src/core/events.js';
import { BinaryWriter, BinaryReader, OP } from '../src/net/codec.js';
import { blockfallSim, IN } from '../../games/blockfall/client/sim.js';

let now = 0; // simulated server ms

class Link {
  constructor(latency, jitter, rand) { this.latency = latency; this.jitter = jitter; this.rand = rand; this.q = []; this.last = 0; }
  send(msg) {
    const at = Math.max(this.last, now + this.latency + this.rand() * this.jitter);
    this.last = at;
    this.q.push({ at, msg });
  }
  deliver(fn) { while (this.q.length && this.q[0].at <= now) fn(this.q.shift().msg); }
}

class FakeClient extends Emitter {
  constructor(up, oneWay) { super(); this.up = up; this.ops = new Map(); this.rtt = oneWay * 2; this.jitter = 5; }
  serverNow() { return now; }
  sendRaw(b) { this.up.send(b.slice()); }
  onOp(op, fn) { this.ops.set(op, fn); return () => this.ops.delete(op); }
  receive(b) { const fn = this.ops.get(b[0]); if (fn) fn(b.subarray(1)); }
}

function mulberry(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** JS mirror of game.EncodeInputHistory, base64 as sent in rb.start. */
function encodeHistory(rows) {
  const w = new BinaryWriter(64);
  for (let f = 0; f < rows.length;) {
    let run = 1;
    while (f + run < rows.length && rows[f + run].every((v, i) => v === rows[f][i])) run++;
    w.varu(run);
    for (const v of rows[f]) w.varu(v);
    f += run;
  }
  return btoa(String.fromCharCode(...w.finish()));
}

/**
 * Simulate a 2-player session plus a spectator that joins at frame 1500.
 * @param {{inputDelay?: number}} opts
 */
function runSession({ inputDelay = 0 } = {}) {
  now = 0;
  const rand = mulberry(42);
  const tickMs = 1000 / 60;
  const startAt = 300;
  const params = { seed: 99, players: 2 };
  const lat = [40, 110]; // one-way ms
  const clients = lat.map((l, i) => {
    const up = new Link(l, 25, rand), down = new Link(l, 25, rand);
    const c = new FakeClient(up, l);
    const s = new RollbackSession(c, blockfallSim, { startAt, tickRate: 60, slot: i, slots: [{ slot: 0 }, { slot: 1 }], params }, { inputDelay });
    return { c, up, down, s, held: 0, timer: 0, late: 0, rand: mulberry(100 + i) };
  });

  // --- server model -----------------------------------------------------------
  const auth = blockfallSim.init(params);
  const ring = clients.map(() => new Map());
  const last = clients.map(() => 0);
  const latest = clients.map(() => -1);
  let next = 0;
  const serverHashes = new Map();
  const history = [];
  /** @type {any} */
  let spec = null;

  const onInput = (i, b) => {
    const r = new BinaryReader(b.subarray(1));
    const first = r.u32(), n = r.u8();
    for (let k = 0; k < n; k++) {
      const v = r.u32(), f = first + k;
      if (f >= next && f < next + 240) ring[i].set(f, v);
      else if (f < next && k === n - 1) clients[i].late++;
    }
    latest[i] = Math.max(latest[i], first + n - 1);
  };

  const serverStep = () => {
    const f = next;
    const ins = clients.map((_, i) => {
      if (ring[i].has(f)) { last[i] = ring[i].get(f); ring[i].delete(f); }
      return last[i];
    });
    clients.forEach((cl, i) => {
      const w = new BinaryWriter(16);
      w.u8(OP.RB_FRAME).u32(f).i16(Math.max(-32768, Math.min(32767, latest[i] - f))).u8(ins.length);
      for (const v of ins) w.u32(v);
      cl.down.send(w.finish().slice());
    });
    history.push(ins);
    if (spec) {
      const w = new BinaryWriter(16);
      w.u8(OP.RB_FRAME).u32(f).i16(0).u8(ins.length);
      for (const v of ins) w.u32(v);
      spec.down.send(w.finish().slice());
    }
    next++;
    blockfallSim.step(auth, ins);
    serverHashes.set(f, blockfallSim.hash(auth));
    if ((f + 1) % 60 === 0) {
      const w = new BinaryWriter(9);
      w.u8(OP.RB_HASH).u32(f).u32(blockfallSim.hash(auth));
      for (const cl of clients) cl.down.send(w.finish().slice());
    }
  };

  // --- run ----------------------------------------------------------------------
  const frames = 3600;
  const buttons = [IN.LEFT, IN.RIGHT, IN.CW, IN.CCW, IN.HARD, IN.SOFT, IN.HOLD, 0, 0, 0];
  let desyncs = 0;
  for (const cl of clients) cl.s.on('desync', () => desyncs++);
  for (now = 0; now < startAt + frames * tickMs; now += 4) {
    while (startAt + next * tickMs <= now) serverStep();
    if (!spec && next === 1500) {
      const down = new Link(60, 25, rand);
      const c = new FakeClient(new Link(60, 0, rand), 60);
      const s = new RollbackSession(c, blockfallSim, { startAt, tickRate: 60, slot: -1, slots: [{ slot: 0 }, { slot: 1 }], params, history: encodeHistory(history) }, { catchUpPerFrame: 400 });
      spec = { c, down, s, sawCatchUp: s.catchingUp };
    }
    if (spec) {
      spec.down.deliver((b) => spec.c.receive(b));
      if (Math.round(now) % 16 === 0) spec.s.update(0);
    }
    clients.forEach((cl, i) => {
      cl.up.deliver((b) => onInput(i, b));
      cl.down.deliver((b) => cl.c.receive(b));
      if ((cl.timer -= 4) <= 0) { cl.held = buttons[Math.floor(cl.rand() * buttons.length)]; cl.timer = 30 + cl.rand() * 120; }
      if (Math.round(now) % 16 === 0) cl.s.update(cl.held); // ~60Hz render
    });
  }

  for (const [i, cl] of clients.entries()) {
    const s = cl.s;
    assert.ok(s.confirmed > frames - 30, `client ${i} confirmed ${s.confirmed}`);
    assert.equal(blockfallSim.hash(s.confirmedState), serverHashes.get(s.confirmed - 1), `client ${i} confirmed state differs from server`);
    assert.ok(s.frame >= s.confirmed, 'local frame ahead of confirmed');
    assert.ok(cl.late < frames * 0.02, `client ${i} late inputs: ${cl.late}`);
    assert.ok(s.slack > 0 && s.slack < 10, `client ${i} slack ${s.slack.toFixed(2)}`);
  }
  assert.equal(desyncs, 0);
  return { clients, spec, serverHashes, frames };
}

test('rollback clients converge with the authoritative sim under latency and jitter', () => {
  runSession();
});

test('input delay keeps convergence and reduces resimulation', () => {
  const base = runSession({ inputDelay: 0 });
  const delayed = runSession({ inputDelay: 2 });
  const resim = (r) => r.clients.reduce((a, c) => a + c.s.stats.resimFrames, 0);
  assert.ok(resim(delayed) < resim(base), `resim with delay ${resim(delayed)} vs ${resim(base)}`);
});

test('a spectator joining mid-match catches up from the input history', () => {
  const { spec, serverHashes, frames } = runSession();
  assert.ok(spec.sawCatchUp, 'spectator should start in catch-up');
  assert.ok(!spec.s.catchingUp, 'spectator finished catching up');
  assert.ok(spec.s.confirmed > frames - 30, `spectator confirmed ${spec.s.confirmed}`);
  assert.equal(blockfallSim.hash(spec.s.confirmedState), serverHashes.get(spec.s.confirmed - 1));
});
