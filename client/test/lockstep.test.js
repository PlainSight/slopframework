// Network simulation of the lockstep relay: a JS model of server/game/lockstep.go
// plus real LockstepSession clients over jittery links, and an observer that
// joins mid-match and fast-forwards through the log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LockstepSession, LocalLockstep } from '../src/net/lockstep.js';
import { Emitter } from '../src/core/events.js';
import { BinaryWriter, BinaryReader, OP } from '../src/net/codec.js';

let now = 0;

class Link {
  constructor(latency, jitter, rand) { this.latency = latency; this.jitter = jitter; this.rand = rand; this.q = []; this.last = 0; }
  send(msg) { const at = Math.max(this.last, now + this.latency + this.rand() * this.jitter); this.last = at; this.q.push({ at, msg }); }
  deliver(fn) { while (this.q.length && this.q[0].at <= now) fn(this.q.shift().msg); }
}

class FakeClient extends Emitter {
  constructor(up, oneWay) { super(); this.up = up; this.ops = new Map(); this.rtt = oneWay * 2; }
  serverNow() { return now; }
  sendRaw(b) { this.up.send(b.slice()); }
  onOp(op, fn) { this.ops.set(op, fn); return () => this.ops.delete(op); }
  receive(b) { const fn = this.ops.get(b[0]); if (fn) fn(b.subarray(1)); }
}

function mulberry(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// A toy deterministic sim: each command byte is added to its slot's total,
// and every tick mixes the totals into a running hash.
const toySim = {
  init: () => ({ tot: [0, 0], h: 1, ticks: 0, surrendered: -1 }),
  step: (s, cmds) => {
    for (const c of cmds) {
      if (c.data.length === 0) s.surrendered = c.slot;
      for (const b of c.data) s.tot[c.slot] += b;
    }
    s.h = (Math.imul(s.h ^ s.tot[0], 16777619) + s.tot[1] + s.ticks) >>> 0;
    s.ticks++;
  },
  hash: (s) => s.h,
};

test('lockstep: clients and a late observer agree; latency is about one round trip', () => {
  now = 0;
  const rand = mulberry(7);
  const TICK_MS = 50, TURN_EVERY = 2; // 20 Hz sim, 10 Hz turns
  const lat = [35, 80];
  const ups = lat.map((l) => new Link(l, 25, rand));
  const downs = lat.map((l) => new Link(l, 25, rand));
  const clients = lat.map((l, i) => new FakeClient(ups[i], l));
  const start = { startAt: 300, turnRate: 1000 / (TICK_MS * TURN_EVERY), slots: [{ slot: 0 }, { slot: 1 }], params: {}, hashEvery: 10 };
  const sessions = clients.map((c, i) => new LockstepSession(c, toySim, { ...start, slot: i }, { ticksPerTurn: TURN_EVERY }));

  // Server model.
  const pending = [[], []];
  const log = new BinaryWriter(64);
  let logLast = -1, next = 0;
  const hashes = new Map();
  let desyncs = 0;
  const serverRecv = (slot, b) => {
    if (b[0] === OP.LS_CMD) pending[slot].push(b.subarray(1));
    if (b[0] === OP.LS_HASH) {
      const r = new BinaryReader(b.subarray(1));
      const t = r.u32(), h = r.u32();
      const m = hashes.get(t) || new Map();
      m.set(slot, h); hashes.set(t, m);
      if (m.size === 2 && m.get(0) !== m.get(1)) desyncs++;
    }
  };
  let obs = null, obsDown = null;
  const sentAt = new Map(); // command payload -> send time, for latency
  const latencies = [];
  const issued = [0, 0];
  for (const s of sessions) s.on('tick', () => {});

  for (let ms = 0; ms < 60000; ms += 1) {
    now = ms;
    ups.forEach((u, i) => u.deliver((b) => serverRecv(i, b)));
    // Server finalises a turn every TURN_EVERY ticks.
    if (ms >= start.startAt && (ms - start.startAt) % (TICK_MS * TURN_EVERY) === 0) {
      const w = new BinaryWriter(16);
      w.u8(OP.LS_TURN).u32(next);
      const cmds = [];
      for (let i = 0; i < 2; i++) { for (const c of pending[i]) cmds.push([i, c]); pending[i] = []; }
      w.u8(cmds.length);
      for (const [i, c] of cmds) w.u8(i).varu(c.length).bytes(c);
      const b = w.finish().slice();
      if (cmds.length) { log.varu(next - logLast); logLast = next; log.bytes(b.subarray(5)); }
      downs.forEach((d) => d.send(b));
      if (obsDown) obsDown.send(b);
      next++;
    }
    downs.forEach((d, i) => d.deliver((b) => clients[i].receive(b)));
    if (obsDown) obsDown.deliver((b) => obs.client.receive(b));
    if (ms % 16 === 0) {
      for (let i = 0; i < 2; i++) {
        const s = sessions[i];
        s.update();
        // Each player issues a command every ~0.7 s; measure when it executes.
        if ((ms / 16) % 44 === i * 3 && !s._lastIssued && ms > 500 && ms < 55000) {
          const v = (issued[i]++ % 200) + 1;
          sentAt.set(`${i}:${v}:${issued[i]}`, ms);
          s._lastIssued = { key: `${i}:${v}:${issued[i]}`, before: s.state.tot[i] };
          s.send(Uint8Array.of(v));
        }
        if (s._lastIssued && s.state.tot[i] !== s._lastIssued.before) {
          latencies.push(ms - sentAt.get(s._lastIssued.key));
          s._lastIssued = null;
        }
      }
      if (obs) obs.s.update();
    }
    // Observer joins at 20 s with the log so far.
    if (ms === 20000) {
      const c = new FakeClient(new Link(50, 10, rand), 50);
      obsDown = new Link(50, 10, rand);
      const st = { ...start, slot: -1, log: btoa(String.fromCharCode(...log.finish())), logTurns: next };
      obs = { client: c, s: new LockstepSession(c, toySim, st, { ticksPerTurn: TURN_EVERY }) };
    }
  }
  const [a, b] = sessions;
  assert.ok(a.tick > 1000, `sim advanced (${a.tick})`);
  assert.equal(desyncs, 0, 'no hash mismatches');
  assert.ok(Math.abs(a.tick - b.tick) < 8 && Math.abs(a.tick - obs.s.tick) < 8, `ticks ${a.tick} ${b.tick} ${obs.s.tick}`);
  assert.ok(!obs.s.catchingUp, 'observer caught up');
  const avg = latencies.reduce((x, y) => x + y, 0) / latencies.length;
  assert.ok(latencies.length > 100, `latencies measured (${latencies.length})`);
  assert.ok(avg < 400, `average command latency ${avg.toFixed(0)}ms`);
});

test('lockstep: observer state matches players exactly at the same tick', () => {
  // Deterministic replay check: feed the same turn stream to three sessions
  // with different arrival timing and compare hashes tick by tick.
  now = 0;
  const turns = [];
  const rand = mulberry(3);
  for (let t = 0; t < 400; t++) {
    const w = new BinaryWriter(16);
    w.u8(OP.LS_TURN).u32(t);
    const n = rand() < 0.3 ? 1 + Math.floor(rand() * 3) : 0;
    w.u8(n);
    for (let k = 0; k < n; k++) { const len = Math.floor(rand() * 3); w.u8(k % 2).varu(len); for (let j = 0; j < len; j++) w.u8(Math.floor(rand() * 255)); }
    turns.push(w.finish().slice());
  }
  const mk = () => { const c = new FakeClient({ send() {} }, 0); return { c, s: new LockstepSession(c, toySim, { startAt: 0, turnRate: 10, slot: 0, slots: [{}, {}], params: {} }, { ticksPerTurn: 2, bufferMs: 0 }) }; };
  const x = mk(), y = mk();
  const hx = [], hy = [];
  x.s.on('tick', () => hx.push(toySim.hash(x.s.state)));
  y.s.on('tick', () => hy.push(toySim.hash(y.s.state)));
  for (const t of turns) x.c.receive(t);
  // y gets them out of order in pairs
  for (let i = 0; i < turns.length; i += 2) { if (turns[i + 1]) y.c.receive(turns[i + 1]); y.c.receive(turns[i]); }
  now = 1e6;
  x.s.update(); y.s.update();
  while (x.s.tick < 800) x.s.update();
  while (y.s.tick < 800) y.s.update();
  assert.equal(x.s.tick, 800);
  assert.deepEqual(hx, hy);
});

test('LocalLockstep queues commands for the next turn and logs them', () => {
  const l = new LocalLockstep(toySim, { params: {}, slots: [{}, {}], tickRate: 20, ticksPerTurn: 2 });
  l.send(Uint8Array.of(5));
  l.send(Uint8Array.of(7), 1);
  l._last -= 200; // pretend 200 ms passed
  l.update();
  assert.equal(l.tick, 4);
  assert.deepEqual(l.state.tot, [5, 7]);
  assert.equal(l.log.length, 1);
});

test('lockstep: a pause freezes everyone; a rejoining player fast-forwards and play resumes in step', () => {
  now = 0;
  const TURN_MS = 100;
  const sent = [];
  const mk = (slot) => {
    const c = new FakeClient({ send: (b) => sent.push([slot, b]) }, 20);
    c.send = (e) => sent.push([slot, e]);
    return c;
  };
  const start = { startAt: 0, turnRate: 1000 / TURN_MS, slots: [{ slot: 0 }, { slot: 1 }], params: {}, hashEvery: 5 };
  const ca = mk(0);
  const a = new LockstepSession(ca, toySim, { ...start, slot: 0 }, { ticksPerTurn: 2 });
  const log = new BinaryWriter(64);
  let logLast = -1, next = 0;
  const turn = (cmds, clients) => {
    const w = new BinaryWriter(16);
    w.u8(OP.LS_TURN).u32(next).u8(cmds.length);
    for (const [i, c] of cmds) w.u8(i).varu(c.length).bytes(c);
    const b = w.finish().slice();
    if (cmds.length) { log.varu(next - logLast); logLast = next; log.bytes(b.subarray(5)); }
    for (const c of clients) c.receive(b);
    next++;
  };
  // 3 s of play with a command now and then.
  for (now = 0; now < 3000; now += 10) {
    if (now % TURN_MS === 0) turn(now % 700 === 0 ? [[now % 1400 ? 1 : 0, Uint8Array.of(now / 100)]] : [], [ca]);
    a.update();
  }
  // Slot 1 drops: no more turns. A plays out what it has and then waits, without "catching up".
  ca.emit('ls.pause', { waiting: [{ slot: 1, name: 'B', state: 'dropped', until: 60000 }] });
  for (let i = 0; i < 200; i++) { now += 10; a.update(); }
  assert.equal(a.tick, next * 2, 'played every received turn');
  assert.equal(a.catchingUp, false);
  const frozen = a.tick;
  for (let i = 0; i < 200; i++) { now += 10; a.update(); }
  assert.equal(a.tick, frozen, 'frozen while paused');
  // B rejoins with the log and catches up, then says it is ready.
  const cb = mk(1);
  const b = new LockstepSession(cb, toySim, { ...start, slot: 1, log: btoa(String.fromCharCode(...log.finish())), logTurns: next, pause: { waiting: [{ slot: 1, name: 'B', state: 'syncing', until: 90000 }] } }, { ticksPerTurn: 2 });
  for (let i = 0; i < 50 && b.tick < frozen; i++) b.update();
  assert.equal(b.tick, frozen);
  assert.equal(b.sim.hash(b.state), a.sim.hash(a.state));
  assert.ok(sent.some(([s, e]) => s === 1 && e === 'ls.ready'), 'B reported ready');
  assert.ok(!sent.some(([s, m]) => s === 1 && m instanceof Uint8Array && m[0] === OP.LS_HASH), 'no hashes for replayed turns');
  // Resume: the server moves the clock so turn `next` lands 1 s from now.
  const resumeAt = now + 1000;
  for (const c of [ca, cb]) c.emit('ls.resume', { startAt: resumeAt - next * TURN_MS, resumeAt });
  assert.equal(a.paused, null);
  const stop = now + 3000;
  for (; now < stop; now += 10) {
    if (now >= resumeAt && (now - resumeAt) % TURN_MS === 0) turn(now % 500 === 0 ? [[1, Uint8Array.of(9)]] : [], [ca, cb]);
    a.update(); b.update();
  }
  assert.ok(a.tick > frozen + 20, 'play resumed');
  assert.ok(Math.abs(a.tick - b.tick) <= 2, `in step (${a.tick} vs ${b.tick})`);
  while (a.tick < b.tick) a._stepTick();
  while (b.tick < a.tick) b._stepTick();
  assert.equal(a.sim.hash(a.state), b.sim.hash(b.state));
  assert.equal(a.stats.stalls, 0, 'no stalls counted around the pause');
});

test('lockstep: an observer joining before any command (empty log) still follows new turns', () => {
  now = 0;
  const c = new FakeClient(new Link(0, 0, () => 0), 0);
  const start = { startAt: 0, turnRate: 10, slots: [{ slot: 0 }, { slot: 1 }], params: {}, slot: -1, log: '', logTurns: 23 };
  const s = new LockstepSession(c, toySim, start, { ticksPerTurn: 2 });
  assert.equal(s.known, 23, 'turns 0..22 are known (all empty)');
  const w = new BinaryWriter(16);
  w.u8(OP.LS_TURN).u32(23).u8(1).u8(0).varu(1).bytes(Uint8Array.of(5));
  c.receive(w.finish());
  assert.equal(s.known, 24);
  now = 10000;
  s.update();
  assert.ok(s.tick >= 48, `sim advanced (${s.tick})`);
  assert.equal(s.state.tot[0], 5);
});
