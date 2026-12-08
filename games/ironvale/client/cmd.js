// Ironvale command encoding: the bytes relayed by the lockstep server.
// The sim validates everything (ownership, costs), so a hacked client can
// only send commands it could also give through the UI.
// Self-contained (no library import) so the sim also runs under Node tests.

class BinaryWriter {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 255); return this; }
  u16(v) { this.b.push(v & 255, (v >> 8) & 255); return this; }
  varu(v) { do { let x = v % 128; v = Math.floor(v / 128); if (v > 0) x |= 128; this.b.push(x); } while (v > 0); return this; }
  finish() { return Uint8Array.from(this.b); }
}

class BinaryReader {
  constructor(d) { this.d = d; this.p = 0; }
  u8() { if (this.p >= this.d.length) throw new RangeError('short'); return this.d[this.p++]; }
  u16() { return this.u8() | (this.u8() << 8); }
  varu() { let v = 0, m = 1, b; do { b = this.u8(); v += (b & 127) * m; m *= 128; } while (b & 128 && m < 2 ** 35); return v; }
}

export const C = Object.freeze({ MOVE: 1, AMOVE: 2, ATTACK: 3, STOP: 4, HOLD: 5, GATHER: 6, BUILD: 7, TRAIN: 8, CANCEL: 9, RALLY: 10 });

const MAX_IDS = 255;

/** @param {number[]} ids */
function writeIds(w, ids) {
  const n = Math.min(MAX_IDS, ids.length);
  w.varu(n);
  for (let i = 0; i < n; i++) w.varu(ids[i]);
}

export const encode = {
  move: (ids, x, y, queue = false) => { const w = new BinaryWriter(16); w.u8(C.MOVE).u8(queue ? 1 : 0).u16(x).u16(y); writeIds(w, ids); return w.finish(); },
  amove: (ids, x, y, queue = false) => { const w = new BinaryWriter(16); w.u8(C.AMOVE).u8(queue ? 1 : 0).u16(x).u16(y); writeIds(w, ids); return w.finish(); },
  attack: (ids, target, queue = false) => { const w = new BinaryWriter(16); w.u8(C.ATTACK).u8(queue ? 1 : 0).varu(target); writeIds(w, ids); return w.finish(); },
  stop: (ids) => { const w = new BinaryWriter(16); w.u8(C.STOP); writeIds(w, ids); return w.finish(); },
  hold: (ids) => { const w = new BinaryWriter(16); w.u8(C.HOLD); writeIds(w, ids); return w.finish(); },
  gather: (ids, target, queue = false) => { const w = new BinaryWriter(16); w.u8(C.GATHER).u8(queue ? 1 : 0).varu(target); writeIds(w, ids); return w.finish(); },
  build: (worker, type, tx, ty, queue = false) => { const w = new BinaryWriter(12); w.u8(C.BUILD).u8(queue ? 1 : 0).varu(worker).u8(type).u8(tx).u8(ty); return w.finish(); },
  train: (bld, type) => { const w = new BinaryWriter(8); w.u8(C.TRAIN).varu(bld).u8(type); return w.finish(); },
  cancel: (bld) => { const w = new BinaryWriter(8); w.u8(C.CANCEL).varu(bld); return w.finish(); },
  rally: (ids, x, y, target = -1) => { const w = new BinaryWriter(16); w.u8(C.RALLY).u16(x).u16(y).varu(target + 1); writeIds(w, ids); return w.finish(); },
  surrender: () => new Uint8Array(0),
};

/** @param {Uint8Array} data @returns {any|null} */
export function decodeCmd(data) {
  try {
    const r = new BinaryReader(data);
    const op = r.u8();
    const ids = () => { const n = Math.min(MAX_IDS, r.varu()); const out = []; for (let i = 0; i < n; i++) out.push(r.varu()); return out; };
    switch (op) {
      case C.MOVE: case C.AMOVE: { const queue = r.u8() === 1; const x = r.u16(), y = r.u16(); return { op, queue, x, y, ids: ids() }; }
      case C.ATTACK: case C.GATHER: { const queue = r.u8() === 1; const target = r.varu(); return { op, queue, target, ids: ids() }; }
      case C.STOP: case C.HOLD: return { op, ids: ids() };
      case C.BUILD: { const queue = r.u8() === 1; return { op, queue, worker: r.varu(), type: r.u8(), tx: r.u8(), ty: r.u8() }; }
      case C.TRAIN: return { op, bld: r.varu(), type: r.u8() };
      case C.CANCEL: return { op, bld: r.varu() };
      case C.RALLY: { const x = r.u16(), y = r.u16(); const target = r.varu() - 1; return { op, x, y, target, ids: ids() }; }
    }
  } catch { /* malformed */ }
  return null;
}
