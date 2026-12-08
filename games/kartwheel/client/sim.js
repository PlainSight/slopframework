// Kartwheel shared kart physics: a line-by-line mirror of
// games/kartwheel/sim/sim.go (test vectors check they agree).
// Only + - * / and sqrt, so Go and JS compute the same numbers.

export const IN = Object.freeze({ LEFT: 1, RIGHT: 2, GAS: 4, BRAKE: 8, DRIFT: 16, ITEM: 32 });
export const ITEM = Object.freeze({ NONE: 0, TURBO: 1, OIL: 2, BOUNCER: 3 });

export const DT = 1 / 60;
const Accel = 17, BoostAccel = 40;
export const MaxSpeed = 24, BoostSpeed = 34;
const OffMaxSpeed = 11, ReverseMax = 7, TurnRate = 2.3, Grip = 0.8, DriftGrip = 0.93;
// Go folds constant products exactly; these are the single-rounded equivalents.
const BRAKE_DT = 32 / 60, HALF_ACCEL_DT = 8.5 / 60;
export const Laps = 3, SpinFrames = 70, MiniTurbo1 = 50, MiniTurbo2 = 110, KartRadius = 1.1;

const course = [
  [0, 0], [0, -60], [12, -100], [48, -118], [86, -104], [100, -70], [86, -38], [56, -20],
  [58, 4], [84, 22], [112, 40], [118, 80], [92, 110], [48, 116], [10, 100], [-8, 70],
  [-40, 60], [-80, 74], [-112, 56], [-118, 16], [-96, -12], [-56, -8], [-30, 20], [-8, 30],
];
const subdiv = 12;

function catmull(p0, p1, p2, p3, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * ((2 * p1) + (p2 - p0) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (3 * p1 - p0 - 3 * p2 + p3) * u3);
}

/**
 * @typedef {{N: number, X: number[], Z: number[], TX: number[], TZ: number[], Len: number[], HalfW: number,
 *   Edge: number, Pads: {Seg: number, Len: number, Lat: number}[], BoxSegs: number[], Total: number}} Track
 */

/** @returns {Track} */
export function defaultTrack() {
  const n = course.length;
  const t = { N: 0, X: [], Z: [], TX: [], TZ: [], Len: [], HalfW: 7, Edge: 13, Pads: [], BoxSegs: [], Total: 0 };
  for (let i = 0; i < n; i++) {
    const p0 = course[(i - 1 + n) % n], p1 = course[i], p2 = course[(i + 1) % n], p3 = course[(i + 2) % n];
    for (let s = 0; s < subdiv; s++) {
      const u = s / subdiv;
      t.X.push(catmull(p0[0], p1[0], p2[0], p3[0], u));
      t.Z.push(catmull(p0[1], p1[1], p2[1], p3[1], u));
    }
  }
  t.N = t.X.length;
  for (let i = 0; i < t.N; i++) {
    const j = (i + 1) % t.N;
    const dx = t.X[j] - t.X[i], dz = t.Z[j] - t.Z[i];
    const l = Math.sqrt(dx * dx + dz * dz);
    t.TX.push(dx / l); t.TZ.push(dz / l); t.Len.push(l);
    t.Total += l;
  }
  t.Pads = [{ Seg: 30, Len: 3, Lat: 0 }, { Seg: 100, Len: 3, Lat: -3.5 }, { Seg: 160, Len: 3, Lat: 3.5 }, { Seg: 236, Len: 3, Lat: 0 }];
  t.BoxSegs = [60, 130, 200, 262];
  return t;
}

/** @returns {[number, number, number]} seg, frac, lat */
export function locate(t, x, z, hint) {
  let best = Infinity, seg = 0, frac = 0, lat = 0;
  for (let d = -4; d <= 8; d++) {
    const i = (((hint + d) % t.N) + t.N) % t.N;
    const px = x - t.X[i], pz = z - t.Z[i];
    const along = px * t.TX[i] + pz * t.TZ[i];
    let f = along / t.Len[i];
    if (f < 0) f = 0; else if (f > 1) f = 1;
    const side = px * (-t.TZ[i]) + pz * t.TX[i];
    const ex = px - t.TX[i] * t.Len[i] * f, ez = pz - t.TZ[i] * t.Len[i] * f;
    const dist = ex * ex + ez * ez;
    if (dist < best) { best = dist; seg = i; frac = f; lat = side; }
  }
  return [seg, frac, lat];
}

/**
 * @typedef {{X: number, Z: number, VX: number, VZ: number, HX: number, HZ: number, Seg: number, Lat: number,
 *   Lap: number, CP: number, Drift: number, DriftT: number, BoostT: number, SpinT: number, Item: number,
 *   Fire: number, Prev: number, Done: boolean, Off: boolean}} Kart
 */

/** @returns {Kart} */
export function newKart() {
  return { X: 0, Z: 0, VX: 0, VZ: 0, HX: 0, HZ: 1, Seg: 0, Lat: 0, Lap: 0, CP: 0, Drift: 0, DriftT: 0, BoostT: 0, SpinT: 0, Item: 0, Fire: 0, Prev: 0, Done: false, Off: false };
}

/** @param {Track} t @param {number} slot @returns {Kart} */
export function grid(t, slot) {
  const seg = t.N - 2 - Math.floor(slot / 2) * 2;
  const lat = slot % 2 === 1 ? 3 : -3;
  const rx = -t.TZ[seg], rz = t.TX[seg];
  return { ...newKart(), X: t.X[seg] + rx * lat, Z: t.Z[seg] + rz * lat, HX: t.TX[seg], HZ: t.TZ[seg], Seg: seg, Lat: lat };
}

export const speedOf = (k) => k.VX * k.HX + k.VZ * k.HZ;

/** Race distance in segments (for placings). */
export function progress(t, k) {
  const [, f] = locate(t, k.X, k.Z, k.Seg);
  let seg = k.Seg;
  if (k.CP === 0 && seg > Math.trunc(t.N / 2)) seg -= t.N; // still behind the line
  return k.Lap * t.N + seg + f;
}

function rotate(hx, hz, a) {
  const a2 = a * a;
  const c = 1 - a2 / 2 + a2 * a2 / 24;
  const s = a - a2 * a / 6;
  const nx = hx * c - hz * s;
  const nz = hx * s + hz * c;
  const l = Math.sqrt(nx * nx + nz * nz);
  return [nx / l, nz / l];
}

/**
 * Advance one kart by one tick (mutates k).
 * @param {Kart} k @param {number} input @param {Track} t @param {boolean} racing
 */
export function stepKart(k, input, t, racing) {
  let inp = input >>> 0;
  k.Fire = ITEM.NONE;
  if (!racing || k.Done) inp = k.Done ? IN.GAS : 0;
  let pressed = inp & ~k.Prev;
  k.Prev = inp;
  let steer = 0;
  if (inp & IN.LEFT) steer -= 1;
  if (inp & IN.RIGHT) steer += 1;
  if (k.SpinT > 0) {
    k.SpinT--;
    steer = 0; inp = 0; pressed = 0;
    k.Drift = 0; k.DriftT = 0;
  }

  let fwd = k.VX * k.HX + k.VZ * k.HZ;
  let latV = k.VX * (-k.HZ) + k.VZ * k.HX;

  if ((pressed & IN.ITEM) && k.Item !== ITEM.NONE) {
    if (k.Item === ITEM.TURBO) k.BoostT = 80; else k.Fire = k.Item;
    k.Item = ITEM.NONE;
  }

  if (k.Drift === 0 && (inp & IN.DRIFT) && (pressed & IN.DRIFT) && steer !== 0 && fwd > 9) {
    k.Drift = steer < 0 ? -1 : 1;
    k.DriftT = 0;
  }
  if (k.Drift !== 0) {
    if (!(inp & IN.DRIFT) || fwd < 6) {
      if (k.DriftT >= MiniTurbo2) k.BoostT = Math.max(k.BoostT, 70);
      else if (k.DriftT >= MiniTurbo1) k.BoostT = Math.max(k.BoostT, 40);
      k.Drift = 0; k.DriftT = 0;
    } else k.DriftT++;
  }

  let sf = Math.abs(fwd) / 8;
  if (sf > 1) sf = 1;
  let turn = steer;
  if (k.Drift !== 0) turn = k.Drift * 0.75 + steer * 0.55;
  if (fwd < 0) turn = -turn;
  if (turn !== 0 && sf > 0) [k.HX, k.HZ] = rotate(k.HX, k.HZ, turn * TurnRate * sf * DT);

  let maxV = MaxSpeed;
  let acc = Accel;
  if (k.BoostT > 0) { k.BoostT--; maxV = BoostSpeed; acc = BoostAccel; }
  else if (k.Off) maxV = OffMaxSpeed;
  if (k.BoostT > 0) fwd += acc * DT;
  else if ((inp & IN.GAS) && !(inp & IN.BRAKE)) fwd += acc * DT;
  else if (inp & IN.BRAKE) {
    if (fwd > 0) fwd -= BRAKE_DT; else fwd -= HALF_ACCEL_DT;
  } else fwd *= 0.985;
  if (k.SpinT > 0) fwd *= 0.95;
  if (fwd > maxV) {
    fwd -= (fwd - maxV) * 0.08;
    if (k.BoostT > 0 && fwd > maxV) fwd = maxV;
  }
  if (fwd < -ReverseMax) fwd = -ReverseMax;
  let grip = Grip;
  if (k.Drift !== 0) grip = DriftGrip;
  latV *= grip;
  k.VX = k.HX * fwd + (-k.HZ) * latV;
  k.VZ = k.HZ * fwd + k.HX * latV;
  k.X += k.VX * DT;
  k.Z += k.VZ * DT;

  const prevSeg = k.Seg;
  const [seg, , lat] = locate(t, k.X, k.Z, k.Seg);
  k.Seg = seg; k.Lat = lat;
  k.Off = Math.abs(lat) > t.HalfW;
  if (Math.abs(lat) > t.Edge - KartRadius) {
    const lim = t.Edge - KartRadius;
    let push = lat - lim;
    if (lat < 0) push = lat + lim;
    const rx = -t.TZ[seg], rz = t.TX[seg];
    k.X -= rx * push;
    k.Z -= rz * push;
    const vr = k.VX * rx + k.VZ * rz;
    if ((vr > 0 && lat > 0) || (vr < 0 && lat < 0)) {
      k.VX -= rx * vr * 1.5;
      k.VZ -= rz * vr * 1.5;
      k.VX *= 0.9;
      k.VZ *= 0.9;
    }
    k.Lat = lat > 0 ? lim : -lim;
  }

  for (const p of t.Pads) {
    const d = (seg - p.Seg + t.N) % t.N;
    if (d < p.Len && Math.abs(lat - p.Lat) < 2.6) k.BoostT = Math.max(k.BoostT, 50);
  }

  const third = Math.trunc(t.N / 3);
  if (k.CP === 0 && seg >= third && seg < third + 20) k.CP = 1;
  if (k.CP === 1 && seg >= 2 * third && seg < 2 * third + 20) k.CP = 3;
  if (prevSeg >= t.N - 10 && seg < 10) {
    if (k.CP === 3 && !k.Done) {
      k.Lap++;
      k.CP = 0;
      if (k.Lap >= Laps) k.Done = true;
    }
  }
}

export const cloneKart = (k) => ({ ...k });
