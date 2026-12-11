// Thornwood command encoding: the bytes relayed by the lockstep server. Each
// player controls one hero; the sim validates everything (range, mana, gold,
// shop distance), so a hacked client can only do what the UI could.
// Self-contained (no library import) so the sim also runs under Node tests.

class Writer {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 255); return this; }
  u16(v) { this.b.push(v & 255, (v >> 8) & 255); return this; }
  varu(v) { do { let x = v % 128; v = Math.floor(v / 128); if (v > 0) x |= 128; this.b.push(x); } while (v > 0); return this; }
  finish() { return Uint8Array.from(this.b); }
}

class Reader {
  constructor(d) { this.d = d; this.p = 0; }
  u8() { if (this.p >= this.d.length) throw new RangeError('short'); return this.d[this.p++]; }
  u16() { return this.u8() | (this.u8() << 8); }
  varu() { let v = 0, m = 1, b; do { b = this.u8(); v += (b & 127) * m; m *= 128; } while (b & 128 && m < 2 ** 35); return v; }
}

export const C = Object.freeze({ MOVE: 1, AMOVE: 2, ATTACK: 3, STOP: 4, CAST: 5, LEVEL: 6, BUY: 7, SELL: 8 });

const clampU16 = (v) => Math.max(0, Math.min(65535, Math.round(v)));

export const encode = {
  move: (x, y) => new Writer().u8(C.MOVE).u16(clampU16(x)).u16(clampU16(y)).finish(),
  amove: (x, y) => new Writer().u8(C.AMOVE).u16(clampU16(x)).u16(clampU16(y)).finish(),
  attack: (target) => new Writer().u8(C.ATTACK).varu(target).finish(),
  stop: () => new Writer().u8(C.STOP).finish(),
  /** Cast ability slot 0-3 with no target, at a unit, or at a point. */
  cast: (slot, target = null) => {
    const w = new Writer().u8(C.CAST).u8(slot);
    if (target == null) w.u8(0);
    else if (typeof target === 'number') w.u8(1).varu(target);
    else w.u8(2).u16(clampU16(target.x)).u16(clampU16(target.y));
    return w.finish();
  },
  level: (slot) => new Writer().u8(C.LEVEL).u8(slot).finish(),
  buy: (item) => new Writer().u8(C.BUY).u8(item).finish(),
  sell: (slot) => new Writer().u8(C.SELL).u8(slot).finish(),
  /** Leave the match: a bot takes over the hero. */
  surrender: () => new Uint8Array(0),
};

/** @param {Uint8Array} data @returns {any|null} */
export function decodeCmd(data) {
  try {
    const r = new Reader(data);
    const op = r.u8();
    switch (op) {
      case C.MOVE: case C.AMOVE: return { op, x: r.u16(), y: r.u16() };
      case C.ATTACK: return { op, target: r.varu() };
      case C.STOP: return { op };
      case C.CAST: {
        const slot = r.u8(), mode = r.u8();
        if (mode === 1) return { op, slot, target: r.varu() };
        if (mode === 2) return { op, slot, x: r.u16(), y: r.u16() };
        return { op, slot };
      }
      case C.LEVEL: return { op, slot: r.u8() };
      case C.BUY: return { op, item: r.u8() };
      case C.SELL: return { op, slot: r.u8() };
    }
  } catch { /* malformed */ }
  return null;
}
