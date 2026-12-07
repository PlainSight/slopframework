import { BinaryReader, OP } from './codec.js';

/**
 * Buffers SNAPSHOT frames from a state-synced room and samples them with a
 * small delay so playback is smooth despite network jitter.
 *
 * @template S
 * @example
 * const snaps = new SnapshotBuffer(client, { tickRate: 60, decode: (bytes) => decodeMyState(bytes) });
 * // each frame:
 * const { a, b, t } = snaps.sample(); // interpolate between a.state and b.state by t
 */
export class SnapshotBuffer {
  /**
   * @param {import('./connection.js').GameClient} client
   * @param {{tickRate: number, decode: (payload: Uint8Array, tick: number) => S, size?: number, extraDelayMs?: number}} opts
   */
  constructor(client, { tickRate, decode, size = 32, extraDelayMs }) {
    this.client = client;
    this.tickMs = 1000 / tickRate;
    this.decode = decode;
    this.size = size;
    this.extraDelayMs = extraDelayMs;
    /** @type {{tick: number, time: number, state: S}[]} */
    this.buf = [];
    /** @type {{lat: number, at: number}[]} */
    this._lat = [];
    this._interval = 50;
    this._off = client.onOp(OP.SNAPSHOT, (d) => this.push(d));
  }

  dispose() { this._off(); }

  /** @param {Uint8Array} data payload after the opcode */
  push(data) {
    const r = new BinaryReader(data);
    const tick = r.u32();
    const state = this.decode(r.rest(), tick);
    const now = this.client.serverNow();
    // Map ticks to time via the least-delayed recent arrival (removes jitter).
    const lat = now - tick * this.tickMs;
    this._lat.push({ lat, at: now });
    while (this._lat.length > 1 && now - this._lat[0].at > 3000) this._lat.shift();
    const last = this.buf[this.buf.length - 1];
    if (last && tick <= last.tick) return;
    if (last) this._interval += ((tick - last.tick) * this.tickMs - this._interval) * 0.1;
    this.buf.push({ tick, time: 0, state });
    if (this.buf.length > this.size) this.buf.shift();
  }

  /** Most recent snapshot or null. */
  get latest() { return this.buf.length ? this.buf[this.buf.length - 1] : null; }

  /** Current playback delay in ms. */
  get delay() { return this.extraDelayMs ?? this._interval * 2 + this.client.jitter * 2; }

  /**
   * Sample the buffer at serverNow - delay.
   * @returns {{a: {tick: number, state: S}|null, b: {tick: number, state: S}|null, t: number}}
   */
  sample() {
    if (!this.buf.length) return { a: null, b: null, t: 0 };
    let minLat = Infinity;
    for (const l of this._lat) minLat = Math.min(minLat, l.lat);
    const renderTick = (this.client.serverNow() - minLat - this.delay) / this.tickMs;
    let a = this.buf[0], b = this.buf[0];
    for (let i = 0; i < this.buf.length; i++) {
      if (this.buf[i].tick <= renderTick) a = this.buf[i];
      if (this.buf[i].tick >= renderTick) { b = this.buf[i]; break; }
      b = this.buf[i];
    }
    const t = b.tick === a.tick ? 0 : Math.max(0, Math.min(1, (renderTick - a.tick) / (b.tick - a.tick)));
    return { a, b, t };
  }
}
