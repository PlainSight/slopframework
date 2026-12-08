// Snapshot decoding (mirror of race.encode in games/kartwheel/server/server.go).
import { BinaryReader } from '../lib/slop/index.js';

export const RACE = Object.freeze({ COUNTDOWN: 0, ON: 1 });
export const EV = Object.freeze({ PICKUP: 1, SPIN: 2, USE: 3, FINISH: 4 });
export const COUNTDOWN_TICKS = 180;

/**
 * @typedef {import('./sim.js').Kart & {place: number, finishT: number}} NetKart
 * @typedef {{phase: number, tick: number, karts: NetKart[], objects: {kind: number, x: number, z: number}[],
 *   boxes: number, events: {kind: number, kart: number}[]}} Snapshot
 */

/** @param {Uint8Array} bytes @returns {Snapshot} */
export function decodeSnapshot(bytes) {
  const r = new BinaryReader(bytes);
  const phase = r.u8(), tick = r.u32(), n = r.u8();
  const karts = [];
  for (let i = 0; i < n; i++) {
    const k = {
      X: r.f64(), Z: r.f64(), VX: r.f64(), VZ: r.f64(), HX: r.f64(), HZ: r.f64(),
      Seg: r.u16(), Lat: r.f64(), Lap: r.u8(), CP: r.u8(), Drift: r.i8(), DriftT: r.u16(),
      BoostT: r.u8(), SpinT: r.u8(), Item: r.u8(), Prev: r.u32(), Fire: 0, Done: false, Off: false, place: 0, finishT: 0,
    };
    const flags = r.u8();
    k.Done = !!(flags & 1); k.Off = !!(flags & 2);
    k.place = r.u8();
    k.finishT = r.u32();
    karts.push(k);
  }
  const objects = [];
  const no = r.u8();
  for (let i = 0; i < no; i++) objects.push({ kind: r.u8(), x: r.f32(), z: r.f32() });
  const boxes = r.u32();
  const events = [];
  const ne = r.u8();
  for (let i = 0; i < ne; i++) events.push({ kind: r.u8(), kart: r.u8() });
  return { phase, tick, karts, objects, boxes, events };
}

/** Interpolate a kart between two snapshots for display. */
export function lerpKart(a, b, t) {
  if (!a) return b;
  const k = { ...b };
  k.X = a.X + (b.X - a.X) * t;
  k.Z = a.Z + (b.Z - a.Z) * t;
  k.VX = a.VX + (b.VX - a.VX) * t;
  k.VZ = a.VZ + (b.VZ - a.VZ) * t;
  const hx = a.HX + (b.HX - a.HX) * t, hz = a.HZ + (b.HZ - a.HZ) * t, l = Math.hypot(hx, hz) || 1;
  k.HX = hx / l; k.HZ = hz / l;
  return k;
}
