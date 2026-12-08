// Kartwheel rendering: low-poly track, scenery and karts built with
// MeshBuilder, a chase camera, and a 2D minimap.
import { Mesh, MeshBuilder, mat4, rng } from '../lib/slop/index.js';
import { ITEM } from './sim.js';

export const KART_COLORS = ['#e83f6f', '#2ec4b6', '#ffd166', '#7a5cff', '#ff8c42', '#4cc9f0'];
export const SKY = '#8fd3ff';

/** Right-hand normal of segment i. */
const right = (t, i) => [-t.TZ[i], t.TX[i]];

/** Point at lateral offset lat from centre point i, at height y. */
function edge(t, i, lat, y) {
  // Average the normals of the two segments meeting at point i for smooth edges.
  const p = (i - 1 + t.N) % t.N;
  let rx = -t.TZ[i] - t.TZ[p], rz = t.TX[i] + t.TX[p];
  const l = Math.hypot(rx, rz) || 1;
  rx /= l; rz /= l;
  // Keep the road width constant through bends.
  const cos = rx * -t.TZ[i] + rz * t.TX[i];
  const s = lat / Math.max(0.5, cos);
  return [t.X[i] + rx * s, y, t.Z[i] + rz * s];
}

/** Build all static meshes for a track. */
export function buildTrack(gl, t) {
  const road = new MeshBuilder();
  const N = t.N;
  const L = (lat, y) => Array.from({ length: N }, (_, i) => edge(t, i, lat, y));
  // Road surface in subtle bands, with a checkered start line.
  road.ribbon(L(-t.HalfW, 0.02), L(t.HalfW, 0.02), (i) => (Math.floor(i / 4) % 2 ? '#5b5d70' : '#555769'), true);
  for (let c = 0; c < 8; c++) {
    for (let r = 0; r < 2; r++) {
      const a = -t.HalfW + (c * 2 * t.HalfW) / 8, b = a + (2 * t.HalfW) / 8;
      const p0 = edge(t, 0, a, 0.03), p1 = edge(t, 0, b, 0.03);
      const [fx, fz] = [t.TX[0], t.TZ[0]];
      const o0 = r * 1.2, o1 = o0 + 1.2;
      const col = (c + r) % 2 ? '#111111' : '#f4f4f4';
      road.quad([p0[0] + fx * o0, 0.03, p0[2] + fz * o0], [p1[0] + fx * o0, 0.03, p1[2] + fz * o0], [p1[0] + fx * o1, 0.03, p1[2] + fz * o1], [p0[0] + fx * o1, 0.03, p0[2] + fz * o1], col);
    }
  }
  // Kerbs and grass shoulders.
  const kerb = (i) => (i % 2 ? '#e8e8e8' : '#d8343f');
  road.ribbon(L(t.HalfW, 0.04), L(t.HalfW + 1.3, 0.04), kerb, true);
  road.ribbon(L(-t.HalfW - 1.3, 0.04), L(-t.HalfW, 0.04), kerb, true);
  road.ribbon(L(t.HalfW + 1.3, 0.01), L(t.Edge, 0.01), () => '#4a9442', true);
  road.ribbon(L(-t.Edge, 0.01), L(-t.HalfW - 1.3, 0.01), () => '#4a9442', true);
  // Barriers (drawn double-sided).
  for (const side of [-1, 1]) {
    const lo = L(side * t.Edge, 0), hi = L(side * t.Edge, 0.9);
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      road.quad(lo[i], lo[j], hi[j], hi[i], Math.floor(i / 2) % 2 ? '#f4f4f4' : '#2e86de');
    }
    const top = L(side * (t.Edge + 0.4), 0.9);
    road.ribbon(side > 0 ? hi : top, side > 0 ? top : hi, () => '#d0d0d0', true);
  }
  const roadMesh = road.build(gl);

  // Boost pads: glowing chevrons.
  const pads = new MeshBuilder();
  for (const p of t.Pads) {
    for (let k = 0; k < p.Len; k++) {
      const i = (p.Seg + k) % N;
      const [rx, rz] = right(t, i), fx = t.TX[i], fz = t.TZ[i];
      const cx = t.X[i] + rx * p.Lat, cz = t.Z[i] + rz * p.Lat;
      for (let c = 0; c < 2; c++) {
        const o = c * t.Len[i] * 0.5, w = 2.2;
        const tip = [cx + fx * (o + 2), 0.05, cz + fz * (o + 2)];
        const l = [cx - rx * w + fx * o, 0.05, cz - rz * w + fz * o];
        const r = [cx + rx * w + fx * o, 0.05, cz + rz * w + fz * o];
        const m = [cx + fx * (o + 0.9), 0.05, cz + fz * (o + 0.9)];
        pads.tri(l, m, tip, '#ffb020').tri(m, r, tip, '#ffb020');
      }
      const a = edge(t, i, p.Lat - 2.6, 0.035), b = edge(t, i, p.Lat + 2.6, 0.035);
      const j = (i + 1) % N, c2 = edge(t, j, p.Lat + 2.6, 0.035), d = edge(t, j, p.Lat - 2.6, 0.035);
      pads.quad(a, b, c2, d, '#7a2d00');
    }
  }
  const padMesh = pads.build(gl);

  // Scenery: trees, rocks and distant hills (deterministic placement).
  const sc = new MeshBuilder();
  const rand = rng(1234);
  const nearTrack = (x, z, d) => {
    for (let i = 0; i < N; i += 2) if ((t.X[i] - x) ** 2 + (t.Z[i] - z) ** 2 < d * d) return true;
    return false;
  };
  let trees = 0;
  for (let n = 0; n < 1200 && trees < 260; n++) {
    const x = (rand() - 0.5) * 360, z = (rand() - 0.5) * 360;
    if (nearTrack(x, z, t.Edge + 3)) continue;
    trees++;
    const h = 3 + rand() * 4, s = 0.8 + rand() * 0.8;
    const green = ['#2f7d3a', '#3c9447', '#2a6b33', '#4caf50'][Math.floor(rand() * 4)];
    sc.box(x, h * 0.2, z, 0.5 * s, h * 0.4, 0.5 * s, '#6b4226');
    const tier = (y0, r, hh) => {
      const top = [x, y0 + hh, z];
      const ring = [0, 1, 2, 3, 4].map((k) => [x + Math.cos(k * 1.2566) * r, y0, z + Math.sin(k * 1.2566) * r]);
      for (let k = 0; k < 5; k++) sc.tri(ring[(k + 1) % 5], ring[k], top, green);
    };
    tier(h * 0.3, 2.0 * s, h * 0.55);
    tier(h * 0.6, 1.4 * s, h * 0.45);
  }
  for (let n = 0; n < 40; n++) {
    const x = (rand() - 0.5) * 300, z = (rand() - 0.5) * 300;
    if (nearTrack(x, z, t.Edge + 2)) continue;
    const s = 0.6 + rand() * 1.6;
    sc.box(x, s * 0.3, z, s * 1.4, s * 0.8, s, '#8a8f98', rand() * 3);
  }
  // Ring of low-poly hills on the horizon.
  for (let k = 0; k < 28; k++) {
    const a = (k / 28) * Math.PI * 2, r = 330 + rand() * 60;
    const cx = Math.cos(a) * r, cz = Math.sin(a) * r, h = 40 + rand() * 70, w = 60 + rand() * 50;
    const top = [cx, h, cz];
    const pts = [0, 1, 2, 3, 4, 5].map((q) => [cx + Math.cos(q * 1.047 + a) * w, 0, cz + Math.sin(q * 1.047 + a) * w]);
    for (let q = 0; q < 6; q++) sc.tri(pts[(q + 1) % 6], pts[q], top, q % 2 ? '#6aa86b' : '#5d9a60');
  }
  // Grandstand by the start line.
  {
    const i = 4, [rx, rz] = right(t, i);
    const yaw = Math.atan2(t.TX[i], t.TZ[i]);
    for (let s = 0; s < 4; s++) {
      const off = -(t.Edge + 4 + s * 1.6);
      sc.box(t.X[i] + rx * off, 0.6 + s * 0.8, t.Z[i] + rz * off, 1.6, 1.2 + s * 1.6, 26, s % 2 ? '#c9c9d6' : '#b0b0c0', yaw);
    }
    const off = -(t.Edge + 9);
    sc.box(t.X[i] + rx * off, 6, t.Z[i] + rz * off, 3, 0.4, 28, '#e83f6f', yaw);
  }
  // Start gantry.
  {
    const i = 0, [rx, rz] = right(t, i);
    const yaw = Math.atan2(t.TX[i], t.TZ[i]);
    for (const s of [-1, 1]) sc.box(t.X[i] + rx * s * (t.Edge - 0.5), 3, t.Z[i] + rz * s * (t.Edge - 0.5), 0.6, 6, 0.6, '#30303a', yaw);
    sc.box(t.X[i], 6.2, t.Z[i], 2 * t.Edge, 1.2, 0.8, '#1f1f28', yaw);
  }
  const sceneryMesh = sc.build(gl);
  const ground = Mesh.plane(gl, 900, 900, 1, 1);
  return { roadMesh, padMesh, sceneryMesh, ground };
}

/** Kart mesh for a colour (model space: +z forward, origin at ground centre). */
export function buildKart(gl, color) {
  const mb = new MeshBuilder();
  const dark = '#22222c';
  mb.box(0, 0.42, 0, 1.3, 0.3, 2.1, color);           // chassis
  mb.box(0, 0.55, 0.85, 1.0, 0.22, 0.6, color);       // nose
  mb.box(0, 0.62, -0.95, 1.5, 0.12, 0.35, dark);      // rear wing
  mb.box(0, 0.45, -0.95, 0.12, 0.3, 0.2, dark);
  mb.box(0, 0.68, -0.3, 0.8, 0.35, 0.7, '#2d2d38');   // seat
  for (const [x, z] of [[-0.75, 0.75], [0.75, 0.75], [-0.78, -0.72], [0.78, -0.72]]) {
    const big = z < 0 ? 1.15 : 1;
    mb.box(x, 0.3 * big, z, 0.38, 0.6 * big, 0.6 * big, dark);
    mb.box(x + Math.sign(x) * 0.2, 0.3 * big, z, 0.02, 0.25, 0.25, '#bbbbbb');
  }
  // Driver.
  mb.box(0, 1.0, -0.25, 0.6, 0.55, 0.45, color);      // body
  mb.box(0, 1.45, -0.2, 0.5, 0.45, 0.5, '#f4f4f4');   // helmet
  mb.box(0, 1.45, 0.06, 0.42, 0.18, 0.02, '#1a1a24'); // visor
  return mb.build(gl);
}

/** Simple meshes for items and effects. */
export function buildProps(gl) {
  const box = Mesh.box(gl, 1.4, 1.4, 1.4);
  const sphere = Mesh.sphere(gl, 0.6, 12, 8);
  const flat = Mesh.sphere(gl, 1, 14, 6);
  const cube = Mesh.box(gl, 1, 1, 1);
  return { box, sphere, flat, cube };
}

const tmp = mat4.create();

/** Interpolated kart pose for drawing. */
export function drawKart(r3d, mesh, props, k, time, o = {}) {
  let yaw = Math.atan2(k.HX, k.HZ);
  if (k.SpinT > 0) yaw += (k.SpinT / 70) * Math.PI * 4;
  if (k.Drift) yaw += k.Drift * 0.32;
  const bob = Math.sin(time * 30 + (o.seed || 0)) * 0.02 * Math.min(1, Math.hypot(k.VX, k.VZ) / 10);
  r3d.draw(mesh, mat4.fromTRS(tmp, [k.X, bob, k.Z], [0, yaw, k.Drift ? -k.Drift * 0.06 : 0]), {});
  // Shadow blob.
  r3d.draw(props.flat, mat4.fromTRS(tmp, [k.X, 0.025, k.Z], [0, yaw, 0], [0.9, 0.01, 1.3]), { color: '#00000066', transparent: true, unlit: true });
  const bx = -k.HX, bz = -k.HZ;
  if (k.BoostT > 0) {
    for (let i = 0; i < 2; i++) {
      const f = 0.6 + Math.random() * 0.6;
      r3d.draw(props.cube, mat4.fromTRS(tmp, [k.X + bx * (1.25 + f * 0.3) + k.HZ * (i ? 0.35 : -0.35), 0.45, k.Z + bz * (1.25 + f * 0.3) - k.HX * (i ? 0.35 : -0.35)], [0, yaw, 0], [0.22, 0.22, 0.5 * f]),
        { color: i ? '#ffb020' : '#ff5a1f', emissive: 1.2, additive: true, unlit: true });
    }
  }
  if (k.Drift && k.DriftT > 20) {
    const col = k.DriftT >= 110 ? '#ff8c1a' : k.DriftT >= 50 ? '#4cc9f0' : '#dddddd';
    for (const s of [-1, 1]) {
      const sx = k.X + bx * 0.8 + k.HZ * s * 0.8 + (Math.random() - 0.5) * 0.3, sz = k.Z + bz * 0.8 - k.HX * s * 0.8 + (Math.random() - 0.5) * 0.3;
      r3d.draw(props.cube, mat4.fromTRS(tmp, [sx, 0.15, sz], [time * 20, time * 13, 0], 0.18), { color: col, emissive: 1.5, additive: true, unlit: true });
    }
  }
}

/** Item boxes, oil slicks and bouncers. */
export function drawWorldItems(r3d, props, boxes, boxMask, objects, time) {
  boxes.forEach(([x, z], i) => {
    if (!(boxMask & (1 << i))) return;
    const y = 1.1 + Math.sin(time * 3 + i) * 0.15;
    const hue = ['#ffd166', '#2ec4b6', '#e83f6f', '#7a5cff'][Math.floor(time * 4 + i) % 4];
    r3d.draw(props.box, mat4.fromTRS(tmp, [x, y, z], [time * 1.3 + i, time * 2 + i, 0.3]), { color: hue, emissive: 0.35, transparent: true });
  });
  for (const o of objects) {
    if (o.kind === ITEM.OIL) {
      r3d.draw(props.flat, mat4.fromTRS(tmp, [o.x, 0.04, o.z], [0, o.x, 0], [1.6, 0.02, 1.3]), { color: '#15121c' });
    } else if (o.kind === ITEM.BOUNCER) {
      const s = 1 + Math.sin(time * 25) * 0.1;
      r3d.draw(props.sphere, mat4.fromTRS(tmp, [o.x, 0.7 + Math.abs(Math.sin(time * 8)) * 0.6, o.z], [0, 0, 0], s), { color: '#ff4d4d', emissive: 0.4 });
    }
  }
}

/** Chase camera state. */
export class ChaseCam {
  constructor() { this.pos = [0, 5, -10]; this.look = [0, 0, 0]; this.fov = 70; this.init = false; }
  /** @param {import('../lib/slop/index.js').Camera} cam */
  update(cam, k, dt, boost) {
    const yaw = Math.atan2(k.HX, k.HZ);
    const back = 7.2, up = 3.1;
    const want = [k.X - Math.sin(yaw) * back, up, k.Z - Math.cos(yaw) * back];
    const look = [k.X + Math.sin(yaw) * 5, 1.0, k.Z + Math.cos(yaw) * 5];
    const a = this.init ? 1 - Math.exp(-dt * 7) : 1, b = this.init ? 1 - Math.exp(-dt * 12) : 1;
    for (let i = 0; i < 3; i++) { this.pos[i] += (want[i] - this.pos[i]) * a; this.look[i] += (look[i] - this.look[i]) * b; }
    this.init = true;
    const speed = Math.hypot(k.VX, k.VZ);
    const fov = 64 + speed * 0.35 + (boost ? 8 : 0);
    this.fov += (fov - this.fov) * (1 - Math.exp(-dt * 4));
    cam.position = this.pos;
    cam.target = this.look;
    cam.fov = this.fov * Math.PI / 180;
    cam.far = 900;
  }
}

/** Minimap of the track with kart dots. */
export function drawMinimap(b, t, karts, mine, x, y, size) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < t.N; i++) { minX = Math.min(minX, t.X[i]); maxX = Math.max(maxX, t.X[i]); minZ = Math.min(minZ, t.Z[i]); maxZ = Math.max(maxZ, t.Z[i]); }
  const s = size / Math.max(maxX - minX, maxZ - minZ);
  const ox = x + (size - (maxX - minX) * s) / 2, oy = y + (size - (maxZ - minZ) * s) / 2;
  const P = (px, pz) => [ox + (px - minX) * s, oy + (pz - minZ) * s];
  b.rect(x - 8, y - 8, size + 16, size + 16, '#00000055', 10);
  for (let i = 0; i < t.N; i++) {
    const j = (i + 1) % t.N, [ax, ay] = P(t.X[i], t.Z[i]), [bx, by] = P(t.X[j], t.Z[j]);
    b.line(ax, ay, bx, by, '#ffffffcc', 4);
  }
  const [sx, sy] = P(t.X[0], t.Z[0]);
  b.rect(sx - 4, sy - 1, 8, 2, '#111111');
  karts.forEach((k, i) => {
    if (i === mine) return;
    const [kx, ky] = P(k.X, k.Z);
    b.circle(kx, ky, 4, '#111111');
    b.circle(kx, ky, 3, KART_COLORS[i % KART_COLORS.length]);
  });
  if (mine >= 0 && karts[mine]) {
    const [kx, ky] = P(karts[mine].X, karts[mine].Z);
    b.circle(kx, ky, 6, '#ffffff');
    b.circle(kx, ky, 4.5, KART_COLORS[mine % KART_COLORS.length]);
  }
}

/** 2D icon for an item in the HUD slot. */
export function drawItemIcon(b, item, cx, cy, s) {
  if (item === ITEM.TURBO) {
    b.rect(cx - s * 0.18, cy - s * 0.32, s * 0.36, s * 0.6, '#ff8c42', 4);
    b.rect(cx - s * 0.12, cy - s * 0.4, s * 0.24, s * 0.1, '#cccccc', 2);
    b.text('T', cx, cy - s * 0.08, { size: s * 0.3, weight: 900, align: 'center', baseline: 'middle', color: '#ffffff' });
  } else if (item === ITEM.OIL) {
    b.circle(cx, cy + s * 0.05, s * 0.3, '#15121c');
    b.circle(cx - s * 0.08, cy - s * 0.02, s * 0.08, '#5a4a7a');
  } else if (item === ITEM.BOUNCER) {
    b.circle(cx, cy, s * 0.28, '#ff4d4d');
    b.circle(cx - s * 0.09, cy - s * 0.09, s * 0.07, '#ffffffaa');
  }
}

export const ITEM_NAMES = ['', 'TURBO', 'OIL SLICK', 'BOUNCER'];
