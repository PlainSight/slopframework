import { BinaryReader, BinaryWriter, OP, INPUT_FORFEIT, decodeInputHistory } from './codec.js';
import { Emitter } from '../core/events.js';

/**
 * A deterministic simulation usable with rollback. `step` must depend only on
 * (state, inputs): integer math, seeded RNG, no clocks.
 * @template S
 * @typedef {object} RollbackSim
 * @property {(params: any) => S} init
 * @property {(state: S, inputs: number[]) => void} step  mutates state
 * @property {(state: S) => S} clone
 * @property {(state: S) => number} [hash]  must match the server's hash
 */

/**
 * @typedef {{startAt: number, tickRate: number, slot: number,
 *   slots: {slot: number, id: string, name: string}[], params: any,
 *   history?: string, historyFrames?: number}} RollbackStart
 * `history` (base64, run-length encoded) is sent to spectators who join a
 * session mid-way when the server enables RollbackConfig.Spectators.
 */

/**
 * Client half of the server-clocked rollback model (see docs/DESIGN.md).
 *
 * Usage: on the "rb.start" event create a session (synchronously, so no
 * frames are missed), then call `session.update(localInputBits)` every render
 * frame and draw `session.state`.
 *
 * Spectators (slot -1) simulate the confirmed input stream. When joining
 * mid-match they first replay the history; `catchingUp` is true meanwhile.
 *
 * `inputDelay` (frames) applies local input that many frames later. Inputs
 * then reach the server earlier, so the session runs less far ahead and
 * mispredicts less: 1-2 frames is typical for fighting games.
 *
 * Events: "desync" ({frame, local, server}), "end" (result)
 *
 * @template S
 */
export class RollbackSession extends Emitter {
  /**
   * @param {import('./connection.js').GameClient} client
   * @param {RollbackSim<S>} sim
   * @param {RollbackStart} start
   * @param {{maxPredict?: number, redundancy?: number, targetSlack?: number, inputDelay?: number, catchUpPerFrame?: number}} [opts]
   */
  constructor(client, sim, start, { maxPredict = 45, redundancy = 8, targetSlack = 2, inputDelay = 0, catchUpPerFrame = 1200 } = {}) {
    super();
    this.client = client;
    this.sim = sim;
    this.slot = start.slot;
    this.slots = start.slots;
    this.params = start.params;
    this.startAt = start.startAt;
    this.frameMs = 1000 / start.tickRate;
    this.n = start.slots.length;
    this.maxPredict = maxPredict;
    this.redundancy = redundancy;
    this.targetSlack = targetSlack;
    this.inputDelay = Math.max(0, inputDelay | 0);
    this.catchUpPerFrame = catchUpPerFrame;

    /** State after `confirmed` canonical frames. */
    this.confirmedState = sim.init(start.params);
    /** Number of canonical frames applied. */
    this.confirmed = 0;
    /** Number of frames simulated locally (>= confirmed). */
    this.frame = 0;
    /** Predicted state after `frame` frames: draw this. */
    this.state = sim.clone(this.confirmedState);
    this._predFrame = 0;
    this._dirty = false;

    /** @type {Map<number, number>} local input per frame */
    this._local = new Map();
    this._lastLocal = 0;
    /** last canonical input per slot (used to predict remote slots) */
    this._lastInputs = new Array(this.n).fill(0);
    /** @type {Map<number, number[]>} out-of-order canonical frames */
    this._future = new Map();
    /** @type {Map<number, number>} server hashes awaiting comparison */
    this._hashes = new Map();
    for (let f = 0; f < this.inputDelay; f++) this._local.set(f, 0);
    if (start.history) {
      const hist = decodeInputHistory(start.history, this.n);
      for (let f = 0; f < hist.length; f++) this._future.set(f, hist[f]);
    }

    /** Smoothed slack (frames our input arrived early), for display. */
    this.slack = targetSlack;
    /** @type {number[]} recent slack samples; we steer on their minimum */
    this._slackWin = [];
    this.lead = targetSlack + 1 + (client.rtt / 2) / this.frameMs;
    this.stats = { rollbacks: 0, resimFrames: 0, desyncs: 0, stalls: 0 };
    this.ended = false;
    /** @type {any} */
    this.result = null;

    this._offFrame = client.onOp(OP.RB_FRAME, (d) => this._onFrame(d));
    this._offHash = client.onOp(OP.RB_HASH, (d) => this._onHash(d));
    this._offEnd = client.on('rb.end', (r) => { this.result = r; this.dispose(); this.emit('end', r); });
  }

  /** Remove network listeners. */
  dispose() {
    this.ended = true;
    this._offFrame(); this._offHash(); this._offEnd();
  }

  /** Estimated frame the server is currently finalising (fractional). */
  serverFrame() { return (this.client.serverNow() - this.startAt) / this.frameMs; }

  /** True once frame 0 has been reached locally. */
  get started() { return this.frame > 0; }

  /** True while a late-joining spectator is replaying history. */
  get catchingUp() { return this._future.size > this.catchUpPerFrame; }

  /**
   * Advance local frames that are due, send inputs, and update `state`.
   * @param {number} input local input bitmask for any frames simulated now
   */
  update(input) {
    if (this.ended) return;
    if (this.slot < 0) { this._drain(this.catchUpPerFrame); this._resim(); return; } // spectator: confirmed only
    input >>>= 0;
    const target = Math.floor(this.serverFrame() + this.lead);
    let added = 0;
    const budget = target - this.frame > 30 ? 240 : 8;
    while (this.frame < target && added < budget) {
      if (this.frame - this.confirmed >= this.maxPredict) { this.stats.stalls++; break; }
      this._local.set(this.frame + this.inputDelay, input);
      this._lastLocal = input;
      this.frame++;
      added++;
    }
    if (added > 0) this._sendInputs();
    this._resim();
  }

  _sendInputs() {
    const end = this.frame + this.inputDelay;
    const first = Math.max(this.confirmed, end - this.redundancy);
    const count = end - first;
    if (count <= 0) return;
    const w = new BinaryWriter(6 + count * 4);
    w.u8(OP.RB_INPUT).u32(first).u8(count);
    for (let f = first; f < end; f++) w.u32(this._local.get(f) ?? this._lastLocal);
    this.client.sendRaw(w.finish());
  }

  /** inputs used to predict frame f */
  _predicted(f) {
    const ins = this._lastInputs.slice();
    if (this.slot >= 0 && !(ins[this.slot] & INPUT_FORFEIT)) ins[this.slot] = this._local.get(f) ?? this._lastLocal;
    return ins;
  }

  _resim() {
    const target = Math.max(this.frame, this.confirmed);
    if (this._dirty || this._predFrame < this.confirmed) {
      if (this._predFrame > this.confirmed) this.stats.rollbacks++;
      this.state = this.sim.clone(this.confirmedState);
      this._predFrame = this.confirmed;
      this._dirty = false;
    }
    while (this._predFrame < target) {
      this.sim.step(this.state, this._predicted(this._predFrame));
      this._predFrame++;
      this.stats.resimFrames++;
    }
  }

  /** @param {Uint8Array} d */
  _onFrame(d) {
    const r = new BinaryReader(d);
    const f = r.u32();
    const slack = r.i16();
    const n = r.u8();
    const inputs = new Array(n);
    for (let i = 0; i < n; i++) inputs[i] = r.u32();

    // Steer our lead so that even our latest-arriving inputs are ~targetSlack
    // frames early. Using the windowed minimum keeps bursty senders (slow
    // frames, jittery links) from producing late inputs.
    this.slack += (slack - this.slack) * 0.1;
    this._slackWin.push(slack);
    if (this._slackWin.length > 30) this._slackWin.shift();
    let minSlack = Infinity;
    for (const v of this._slackWin) if (v < minSlack) minSlack = v;
    this.minSlack = minSlack;
    this.lead += Math.max(-0.05, Math.min(0.1, (this.targetSlack - minSlack) * 0.01));
    this.lead = Math.max(0, Math.min(this.maxPredict - 2, this.lead));

    if (f < this.confirmed) return;
    this._future.set(f, inputs);
    this._drain(this.slot < 0 ? this.catchUpPerFrame : Infinity);
    if (this.frame < this.confirmed) this.frame = this.confirmed;
  }

  /** Apply queued canonical frames in order (at most `max`). @param {number} max */
  _drain(max) {
    let n = 0;
    while (n < max && this._future.has(this.confirmed)) {
      n++;
      const ins = /** @type {number[]} */ (this._future.get(this.confirmed));
      this._future.delete(this.confirmed);
      this.sim.step(this.confirmedState, ins);
      this._lastInputs = ins;
      this._local.delete(this.confirmed);
      this.confirmed++;
      this._dirty = true;
      this._checkHash();
    }
    if (this.frame < this.confirmed) this.frame = this.confirmed;
  }

  /** @param {Uint8Array} d */
  _onHash(d) {
    const r = new BinaryReader(d);
    const f = r.u32();
    this._hashes.set(f, r.u32());
    this._checkHash();
  }

  _checkHash() {
    if (!this.sim.hash) return;
    const f = this.confirmed - 1;
    const h = this._hashes.get(f);
    if (h === undefined) return;
    this._hashes.delete(f);
    const local = this.sim.hash(this.confirmedState) >>> 0;
    if (local !== h) {
      this.stats.desyncs++;
      this.emit('desync', { frame: f, local, server: h });
    }
  }
}
