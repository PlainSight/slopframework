// Wildbound low-poly parts: unit primitives (box, ball, cone, cylinder, ring...)
// drawn as instances, one instanced draw per primitive per frame. Buildings,
// projectiles and effects are assembled from these each frame.
import { MeshBuilder } from '../lib/slop/index.js';

// --- primitives ---------------------------------------------------------------------------------

/** Unit-sized flat-shaded primitives, centred on the origin. */
function buildPrims(gl) {
  const P = {};
  P.box = new MeshBuilder().box(0, 0, 0, 1, 1, 1, '#ffffff').build(gl);
  // Low-poly ball: icosahedron, subdivided once.
  {
    const t = (1 + Math.sqrt(5)) / 2;
    let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
    let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    const norm = (p) => { const l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l * 0.5, p[1] / l * 0.5, p[2] / l * 0.5]; };
    v = v.map(norm);
    const mid = (a, b) => norm([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
    const mb = new MeshBuilder();
    for (const [a, b, c] of f) {
      const A = v[a], B = v[b], C = v[c], ab = mid(A, B), bc = mid(B, C), ca = mid(C, A);
      mb.tri(A, ab, ca, '#fff').tri(B, bc, ab, '#fff').tri(C, ca, bc, '#fff').tri(ab, bc, ca, '#fff');
    }
    P.ball = mb.build(gl);
  }
  const radial = (sides, rTop, rBot, cap = true) => {
    const mb = new MeshBuilder();
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
      const p = (a, r, y) => [Math.cos(a) * r, y, Math.sin(a) * r];
      if (rTop > 0) mb.quad(p(a0, rBot, -0.5), p(a0, rTop, 0.5), p(a1, rTop, 0.5), p(a1, rBot, -0.5), '#fff');
      else mb.tri(p(a0, rBot, -0.5), [0, 0.5, 0], p(a1, rBot, -0.5), '#fff');
      if (cap) mb.tri(p(a0, rBot, -0.5), p(a1, rBot, -0.5), [0, -0.5, 0], '#fff');
      if (cap && rTop > 0) mb.tri(p(a1, rTop, 0.5), p(a0, rTop, 0.5), [0, 0.5, 0], '#fff');
    }
    return mb.build(gl);
  };
  P.cone = radial(7, 0, 0.5);
  P.cyl = radial(7, 0.5, 0.5);
  P.pyr = radial(4, 0, 0.5);
  P.frust = radial(6, 0.32, 0.5);
  // Flat ring (annulus) in the XZ plane, facing up: selection and range circles.
  {
    const mb = new MeshBuilder(), n = 40, ri = 0.44;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const P0 = (a, r) => [Math.cos(a) * r, 0, Math.sin(a) * r];
      mb.quad(P0(a0, ri), P0(a1, ri), P0(a1, 0.5), P0(a0, 0.5), '#fff');
    }
    P.ring = mb.build(gl);
  }
  return P;
}

// --- the instance batch ---------------------------------------------------------------------------

/** Collects part instances for the frame; one instanced draw per primitive. */
export class PartBatch {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.prims = buildPrims(gl);
    this.data = {};
    this.count = {};
    for (const k of Object.keys(this.prims)) { this.data[k] = new Float32Array(16 * 512); this.count[k] = 0; }
  }
  begin() { for (const k in this.count) this.count[k] = 0; }
  /** Push one instance. rot = shader euler (x, y, z: R = Rz·Ry·Rx). */
  push(prim, x, y, z, sx, sy, sz, r, g, b, a, rx, ry, rz, emissive = 0) {
    let d = this.data[prim];
    const n = this.count[prim];
    if ((n + 1) * 16 > d.length) { const nd = new Float32Array(d.length * 2); nd.set(d); d = this.data[prim] = nd; }
    const o = n * 16;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = emissive;
    d[o + 4] = sx; d[o + 5] = sy; d[o + 6] = sz; d[o + 7] = 0;
    d[o + 8] = r; d[o + 9] = g; d[o + 10] = b; d[o + 11] = a;
    d[o + 12] = rx; d[o + 13] = ry; d[o + 14] = rz; d[o + 15] = 0;
    this.count[prim] = n + 1;
  }
  /** Send the pushed instances to the GPU (once per frame, before render()). */
  upload() {
    for (const k in this.prims) this.prims[k].setInstances(this.data[k], this.count[k]);
  }
  /** Draw the uploaded instances (may be called twice: shadow pass, then colour). @param {import('../lib/slop/index.js').Renderer3D} r3d */
  render(r3d, material = {}) {
    for (const k in this.prims) if (this.count[k]) r3d.drawInstanced(this.prims[k], material);
  }
  /** upload() + render(). @param {import('../lib/slop/index.js').Renderer3D} r3d */
  flush(r3d, material = {}) { this.upload(); this.render(r3d, material); }
}
