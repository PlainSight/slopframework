import test from 'node:test';
import assert from 'node:assert/strict';
import { InputPredictor, CorrectionSmoother } from '../src/net/predict.js';
import { BinaryReader, BinaryWriter, OP } from '../src/net/codec.js';

/** Fake client: records sent frames, lets the test deliver binary ops. */
function fakeClient() {
  const subs = new Map();
  return {
    sent: [],
    sendRaw(b) { this.sent.push(b.slice()); },
    onOp(op, fn) { if (!subs.has(op)) subs.set(op, new Set()); subs.get(op).add(fn); return () => subs.get(op).delete(fn); },
    deliver(op, payload) { for (const fn of subs.get(op) || []) fn(payload); },
  };
}

const step = (s, inp) => { s.v += (inp & 1 ? 1 : 0) - (inp & 2 ? 1 : 0); s.x += s.v; };

test('prediction matches the server with latency and packet loss', () => {
  const c = fakeClient();
  const pred = new InputPredictor(c, { redundancy: 4 });
  const me = { x: 0, v: 0 };
  const server = { state: { x: 0, v: 0 }, inputs: new Map(), next: -1, ack: 0 };
  const LAT = 6; // ticks each way
  /** @type {{at: number, bytes: Uint8Array}[]} */
  const toServer = [];
  /** @type {{at: number, op: number, payload: Uint8Array}[]} */
  const toClient = [];
  let rng = 7;
  const rand = () => ((rng = (rng * 1103515245 + 12345) >>> 0) / 2 ** 32);
  let corrections = 0;

  for (let tick = 0; tick < 600; tick++) {
    // client step
    const inp = Math.floor(tick / 40) % 3 === 0 ? 1 : Math.floor(tick / 40) % 3 === 1 ? 2 : 0;
    pred.push(inp);
    step(me, inp);
    const pkt = c.sent.pop();
    if (rand() > 0.15) toServer.push({ at: tick + LAT, bytes: pkt }); // 15% loss
    // server receives
    while (toServer.length && toServer[0].at <= tick) {
      const r = new BinaryReader(toServer.shift().bytes);
      assert.equal(r.u8(), OP.INPUT);
      const first = r.u32(), n = r.u8();
      for (let i = 0; i < n; i++) server.inputs.set(first + i, r.varu());
      if (server.next < 0) server.next = first;
    }
    // server tick: apply one input (repeat-last when starved, like the Go queue)
    if (server.next >= 0) {
      if (server.inputs.has(server.next)) {
        server.last = server.inputs.get(server.next);
        server.ack = server.next++;
      }
      step(server.state, server.last ?? 0);
    }
    if (tick % 3 === 0 && server.next >= 0) {
      const a = new BinaryWriter(4); a.u32(server.ack);
      const s = new BinaryWriter(12); s.u32(tick).f32(server.state.x).f32(server.state.v);
      toClient.push({ at: tick + LAT, op: OP.INPUT_ACK, payload: a.finish() }, { at: tick + LAT, op: OP.SNAPSHOT, payload: s.finish(), state: { ...server.state }, tick });
    }
    // client receives
    while (toClient.length && toClient[0].at <= tick) {
      const m = toClient.shift();
      c.deliver(m.op, m.payload);
      if (m.op === OP.SNAPSHOT) {
        const re = { ...m.state };
        assert.ok(pred.replay(m.tick, (i) => step(re, i)));
        if (re.x !== me.x || re.v !== me.v) corrections++;
        me.x = re.x; me.v = re.v;
      }
    }
  }
  // Starvation from lost packets causes a few corrections, but most snapshots agree.
  assert.ok(corrections < 20, `corrections ${corrections}`);
  assert.ok(pred.pending > 0 && pred.pending < 30, `pending ${pred.pending}`);
});

test('correction smoother decays', () => {
  const s = new CorrectionSmoother(2, { rate: 10 });
  s.correct([1, 1], [0, 0]);
  assert.deepEqual(s.offset, [1, 1]);
  for (let i = 0; i < 60; i++) s.update(1 / 60);
  assert.ok(Math.abs(s.offset[0]) < 0.001);
  const t = new CorrectionSmoother(1, { snap: 5 });
  t.correct([10], [0]);
  assert.equal(t.offset[0], 0);
});
