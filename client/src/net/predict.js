import { BinaryReader, BinaryWriter, OP } from './codec.js';

/**
 * Client-side prediction for server-authoritative rooms (Room.EnableInputQueue).
 *
 * Each local simulation tick: push() the input (it is numbered, sent with a few
 * earlier ones for loss tolerance, and kept) and step your own entity with it
 * right away. When a snapshot arrives, rewind your entity to the server's copy
 * and replay() the inputs the server hadn't applied yet. Other entities are
 * interpolated with SnapshotBuffer as usual.
 *
 * @example
 * const pred = new InputPredictor(client);
 * // fixed 60 Hz step:
 * const input = readInput();
 * pred.push(input);
 * stepKart(me, input);
 * // when a new snapshot is decoded (tick, state):
 * const mine = clone(state.karts[mySlot]);
 * if (pred.replay(tick, (inp) => stepKart(mine, inp))) me = mine;
 */
export class InputPredictor {
  /**
   * @param {import('./connection.js').GameClient} client
   * @param {{redundancy?: number, maxHistory?: number}} [o]
   */
  constructor(client, { redundancy = 6, maxHistory = 180 } = {}) {
    this.client = client;
    this.redundancy = redundancy;
    this.maxHistory = maxHistory;
    this.seq = 0;
    /** @type {{seq: number, input: number}[]} unacknowledged inputs, oldest first */
    this.history = [];
    /** Ack of the most recent snapshot. */
    this.ack = -1;
    this._pendingAck = -1;
    this._trimmed = -1;
    /** @type {Map<number, number>} snapshot tick -> ack */
    this._acks = new Map();
    this.stats = { sent: 0, replayed: 0 };
    this._offAck = client.onOp(OP.INPUT_ACK, (d) => { this._pendingAck = new BinaryReader(d).u32(); });
    this._offSnap = client.onOp(OP.SNAPSHOT, (d) => {
      if (this._pendingAck < 0) return;
      const tick = new BinaryReader(d).u32();
      this._acks.set(tick, this._pendingAck);
      this.ack = this._pendingAck;
      if (this._acks.size > 64) this._acks.delete(this._acks.keys().next().value);
      this._trim();
    });
  }

  dispose() { this._offAck(); this._offSnap(); }

  /** Inputs sent but not yet applied by the server. */
  get pending() { return this.history.length; }

  /**
   * Record and send this tick's input. Returns its sequence number.
   * @param {number} input u32 bit field
   */
  push(input) {
    const seq = (this.seq = (this.seq + 1) >>> 0);
    this.history.push({ seq, input: input >>> 0 });
    if (this.history.length > this.maxHistory) this.history.shift();
    const n = Math.min(this.redundancy, this.history.length);
    const first = this.history[this.history.length - n];
    const w = new BinaryWriter(6 + n * 5);
    w.u8(OP.INPUT).u32(first.seq).u8(n);
    for (let i = this.history.length - n; i < this.history.length; i++) w.varu(this.history[i].input);
    this.client.sendRaw(w.finish());
    this.stats.sent++;
    return seq;
  }

  /** The ack sent with a snapshot tick, or undefined if unknown. @param {number} tick */
  ackFor(tick) { return this._acks.get(tick); }

  /**
   * Replay the inputs the server had not applied when it took the snapshot at
   * `tick`. Use it with the newest snapshot. Returns false when that tick's
   * ack is unknown or older than the newest (keep the current prediction then).
   * @param {number} tick @param {(input: number, seq: number) => void} step
   */
  replay(tick, step) {
    const ack = this._acks.get(tick);
    if (ack === undefined) return false;
    // Inputs at or before the latest ack are dropped; an older snapshot can't be replayed.
    if (((ack - this._trimmed) | 0) < 0) return false;
    for (const h of this.history) {
      if (((h.seq - ack) | 0) > 0) { step(h.input, h.seq); this.stats.replayed++; }
    }
    return true;
  }

  _trim() {
    while (this.history.length && ((this.history[0].seq - this.ack) | 0) <= 0) this.history.shift();
    this._trimmed = this.ack;
  }
}

/**
 * Hides prediction corrections: when the predicted value jumps, the jump is
 * kept as an offset that decays to zero, so rendering stays smooth.
 *
 * @example
 * const smooth = new CorrectionSmoother(3);
 * // after reconciling: smooth.correct([oldX, oldY, oldZ], [newX, newY, newZ]);
 * // each frame: smooth.update(dt); drawAt(x + smooth.offset[0], ...)
 */
export class CorrectionSmoother {
  /** @param {number} n components @param {{rate?: number, snap?: number}} [o] rate = 1/s decay; snap = jumps larger than this are not smoothed */
  constructor(n, { rate = 10, snap = Infinity } = {}) {
    this.offset = new Array(n).fill(0);
    this.rate = rate;
    this.snap = snap;
  }

  /** @param {ArrayLike<number>} before @param {ArrayLike<number>} after */
  correct(before, after) {
    let d2 = 0;
    for (let i = 0; i < this.offset.length; i++) d2 += (before[i] - after[i]) ** 2;
    if (Math.sqrt(d2) > this.snap) { this.offset.fill(0); return; }
    for (let i = 0; i < this.offset.length; i++) this.offset[i] += before[i] - after[i];
  }

  /** @param {number} dt seconds */
  update(dt) {
    const k = Math.exp(-this.rate * dt);
    for (let i = 0; i < this.offset.length; i++) this.offset[i] *= k;
  }
}
