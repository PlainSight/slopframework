// Wildbound command encoding: the bytes relayed by the lockstep server. Each
// player controls one tamer and its party; the sim validates everything
// (ranges, gold, cooldowns, shop distance), so a client can only do what the
// UI could. Self-contained (no library import) so the sim runs under Node tests.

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

export const C = Object.freeze({
  MOVE: 1,     // tamer walks to a point
  ORDER: 2,    // party members (bit mask) attack a unit, move to a point, or follow the tamer
  CAST: 3,     // queue a move for one party member (at a unit, a point, or no target)
  THROW: 4,    // send a party member out at a point
  RECALL: 5,   // call a party member back into its orb
  AUTO: 6,     // a party member uses its moves on its own (on/off)
  BUY: 7, SELL: 8,
  USE: 9,      // use a bag item: an orb at a wild critter, a potion/revive on a party member
  SWAP: 10,    // exchange a party member with one in storage (at a Lodge)
  STOP: 11,    // tamer stops; party drops its orders and follows
});
export const ORD = Object.freeze({ FOLLOW: 0, ATTACK: 1, MOVE: 2 });

const u16 = (v) => Math.max(0, Math.min(65535, Math.round(v)));
const target = (w, t) => {
  if (t == null) w.u8(0);
  else if (typeof t === 'number') w.u8(1).varu(t);
  else w.u8(2).u16(u16(t.x)).u16(u16(t.y));
  return w;
};
const readTarget = (r, o) => {
  const mode = r.u8();
  if (mode === 1) o.target = r.varu();
  else if (mode === 2) { o.x = r.u16(); o.y = r.u16(); }
  return o;
};

export const encode = {
  move: (x, y) => new Writer().u8(C.MOVE).u16(u16(x)).u16(u16(y)).finish(),
  /** @param {number} mask party bits @param {number} mode ORD.* @param {number|{x:number,y:number}|null} [t] */
  order: (mask, mode, t = null) => target(new Writer().u8(C.ORDER).u8(mask).u8(mode), t).finish(),
  cast: (member, slot, t = null) => target(new Writer().u8(C.CAST).u8(member).u8(slot), t).finish(),
  throwOut: (member, x, y) => new Writer().u8(C.THROW).u8(member).u16(u16(x)).u16(u16(y)).finish(),
  recall: (member) => new Writer().u8(C.RECALL).u8(member).finish(),
  auto: (member, on) => new Writer().u8(C.AUTO).u8(member).u8(on ? 1 : 0).finish(),
  buy: (item) => new Writer().u8(C.BUY).u8(item).finish(),
  sell: (slot) => new Writer().u8(C.SELL).u8(slot).finish(),
  /** Use bag slot on a unit id (orb) or a party member index (potion, revive). */
  use: (slot, on) => new Writer().u8(C.USE).u8(slot).varu(on).finish(),
  swap: (member, stored) => new Writer().u8(C.SWAP).u8(member).u8(stored).finish(),
  stop: () => new Writer().u8(C.STOP).finish(),
  /** Leave the match: a bot takes over the tamer. */
  surrender: () => new Uint8Array(0),
};

/** @param {Uint8Array} data @returns {any|null} */
export function decodeCmd(data) {
  try {
    const r = new Reader(data);
    const op = r.u8();
    switch (op) {
      case C.MOVE: return { op, x: r.u16(), y: r.u16() };
      case C.ORDER: return readTarget(r, { op, mask: r.u8(), mode: r.u8() });
      case C.CAST: return readTarget(r, { op, member: r.u8(), slot: r.u8() });
      case C.THROW: return { op, member: r.u8(), x: r.u16(), y: r.u16() };
      case C.RECALL: return { op, member: r.u8() };
      case C.AUTO: return { op, member: r.u8(), on: r.u8() === 1 };
      case C.BUY: return { op, item: r.u8() };
      case C.SELL: return { op, slot: r.u8() };
      case C.USE: return { op, slot: r.u8(), on: r.varu() };
      case C.SWAP: return { op, member: r.u8(), stored: r.u8() };
      case C.STOP: return { op };
    }
  } catch { /* malformed */ }
  return null;
}
