// Binary codec shared with the Go server (server/wire). Little-endian.

/** Binary opcodes (first byte of each binary frame). */
export const OP = Object.freeze({
  RELAY: 0x01,
  RB_INPUT: 0x10,
  RB_FRAME: 0x11,
  RB_HASH: 0x12,
  SNAPSHOT: 0x20,
  INPUT: 0x21,
  INPUT_ACK: 0x22,
  USER: 0x30,
  LS_CMD: 0x40,
  LS_TURN: 0x41,
  LS_HASH: 0x42,
});

/** Set by the server on a rollback slot whose player left. */
export const INPUT_FORFEIT = 0x80000000;

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Growable little-endian binary writer. */
export class BinaryWriter {
  /** @param {number} [capacity] */
  constructor(capacity = 64) {
    this.buf = new Uint8Array(capacity);
    this.view = new DataView(this.buf.buffer);
    this.pos = 0;
  }
  /** @param {number} n */
  ensure(n) {
    if (this.pos + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.pos + n) cap *= 2;
    const b = new Uint8Array(cap);
    b.set(this.buf.subarray(0, this.pos));
    this.buf = b;
    this.view = new DataView(b.buffer);
  }
  /** @param {number} v */ u8(v) { this.ensure(1); this.view.setUint8(this.pos, v); this.pos += 1; return this; }
  /** @param {number} v */ i8(v) { this.ensure(1); this.view.setInt8(this.pos, v); this.pos += 1; return this; }
  /** @param {boolean} v */ bool(v) { return this.u8(v ? 1 : 0); }
  /** @param {number} v */ u16(v) { this.ensure(2); this.view.setUint16(this.pos, v, true); this.pos += 2; return this; }
  /** @param {number} v */ i16(v) { this.ensure(2); this.view.setInt16(this.pos, v, true); this.pos += 2; return this; }
  /** @param {number} v */ u32(v) { this.ensure(4); this.view.setUint32(this.pos, v >>> 0, true); this.pos += 4; return this; }
  /** @param {number} v */ i32(v) { this.ensure(4); this.view.setInt32(this.pos, v, true); this.pos += 4; return this; }
  /** @param {number} v */ f32(v) { this.ensure(4); this.view.setFloat32(this.pos, v, true); this.pos += 4; return this; }
  /** @param {number} v */ f64(v) { this.ensure(8); this.view.setFloat64(this.pos, v, true); this.pos += 8; return this; }
  /** Unsigned LEB128 varint (safe up to 2^53). @param {number} v */
  varu(v) {
    do {
      let b = v % 128;
      v = Math.floor(v / 128);
      if (v > 0) b |= 0x80;
      this.u8(b);
    } while (v > 0);
    return this;
  }
  /** Varint length-prefixed UTF-8 string. @param {string} s */
  str(s) { const b = enc.encode(s); this.varu(b.length); return this.bytes(b); }
  /** @param {Uint8Array} b */
  bytes(b) { this.ensure(b.length); this.buf.set(b, this.pos); this.pos += b.length; return this; }
  /** @returns {Uint8Array} a view of the written bytes */
  finish() { return this.buf.subarray(0, this.pos); }
}

/** Little-endian binary reader. Reads past the end throw RangeError. */
export class BinaryReader {
  /** @param {Uint8Array|ArrayBuffer} data */
  constructor(data) {
    this.buf = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    this.pos = 0;
  }
  get remaining() { return this.buf.length - this.pos; }
  u8() { const v = this.view.getUint8(this.pos); this.pos += 1; return v; }
  i8() { const v = this.view.getInt8(this.pos); this.pos += 1; return v; }
  bool() { return this.u8() !== 0; }
  u16() { const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  i16() { const v = this.view.getInt16(this.pos, true); this.pos += 2; return v; }
  u32() { const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  i32() { const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  f32() { const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  f64() { const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
  varu() {
    let v = 0, mul = 1, b;
    do { b = this.u8(); v += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
    return v;
  }
  str() { const n = this.varu(); return dec.decode(this.bytes(n)); }
  /** @param {number} n */
  bytes(n) {
    if (this.pos + n > this.buf.length) throw new RangeError('BinaryReader: out of range');
    const b = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return b;
  }
  rest() { return this.bytes(this.remaining); }
}

/**
 * Decode a run-length encoded input history (server: game.EncodeInputHistory).
 * @param {Uint8Array|string} data bytes or base64
 * @param {number} n inputs per frame
 * @returns {number[][]} one array of n inputs per frame
 */
export function decodeInputHistory(data, n) {
  const bytes = typeof data === 'string' ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : data;
  const r = new BinaryReader(bytes);
  /** @type {number[][]} */
  const out = [];
  while (r.remaining > 0) {
    const run = r.varu();
    const row = new Array(n);
    for (let i = 0; i < n; i++) row[i] = r.varu() >>> 0;
    for (let k = 0; k < run; k++) out.push(row);
  }
  return out;
}
