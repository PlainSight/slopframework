// Wildbound renderer: an orthographic three-quarter camera over a low-poly
// forest (terrain.js), with every character a pixel-art billboard (art.js →
// SpriteAtlas → SpriteBatch3D) standing in the 3D world, casting shadows.
// Buildings, projectiles and effects are low-poly parts (parts.js); long grass
// and trees are instanced meshes; fog of war is a dark sheet over the ground.
import { Mesh, MeshBuilder, Camera, PixelImage, SpriteAtlas, SpriteBatch3D, Texture } from '../lib/slop/index.js';
import { T, MAP, TEAM_COLORS, ELEMENTS, MOVES, MV, GYMS, ACADEMY, SPECIES, LOOKS, EL } from './defs.js';
import { buildMap, cellNoise, C_RIVER, C_CLEARING, C_TALL, B_TREE } from './map.js';
import { Heights, terrainData, groundTexture, MARGIN, WATER } from './terrain.js';
import { K_TAMER, K_CRIT, K_TRAINER, K_ACADEMY, K_BEACON, K_LODGE, R_PARTY, R_LANE, R_WILD, R_GYM, NEUTRAL, laneSide } from './sim.js';
import { PartBatch } from './parts.js';
import { paintAll } from './art.js';

const N = MAP;
const hex = (c) => { const n = parseInt(c.slice(1, 7), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
export const TEAM_RGB = TEAM_COLORS.map(hex);
export const EL_RGB = ELEMENTS.map((e) => hex(e.color));
/** World units per sprite pixel. */
export const CRIT_SCALE = 1 / 24, TAMER_SCALE = 1 / 19;
/** Sprite scale for a person: the Finest Four loom larger, lane trainers are kids. */
export const personScale = (look) => TAMER_SCALE * (look >= LOOKS.rival && look < LOOKS.gym ? 1.2 : look >= LOOKS.cadet ? 0.8 : 1);
// The camera looks along FWD (into the screen); RIGHT is screen right (both on the ground plane).
const FWD = [Math.SQRT1_2, -Math.SQRT1_2], RIGHT = [Math.SQRT1_2, Math.SQRT1_2];

// --- camera -----------------------------------------------------------------------------------------

/** Three-quarter view looking from the Tamers' base (bottom left) towards the Rivals'. */
export class View {
  constructor() {
    this.cam = new Camera();
    this.cam.near = 0.1; this.cam.far = 200;
    this.x = 12; this.z = 84;
    this.zoom = 7;
    this.pitch = 50 * Math.PI / 180;
    this.w = 1; this.h = 1;
    /** @type {(x: number, z: number) => number} */
    this.heightAt = () => 0;
  }
  get fwd() { return [Math.SQRT1_2, -Math.SQRT1_2]; }
  /** Screen-right on the ground. */
  get right() { const [fx, fz] = this.fwd; return [-fz, fx]; }
  update(w, h) {
    this.w = w; this.h = h;
    const [fx, fz] = this.fwd, D = 60, c = Math.cos(this.pitch), s = Math.sin(this.pitch);
    this.cam.ortho = this.zoom;
    this.cam.target = [this.x, 0, this.z];
    this.cam.position = [this.x - fx * c * D, s * D, this.z - fz * c * D];
    this.cam.update(w / h);
  }
  ground(px, py) {
    const r = this.cam.ray((px / this.w) * 2 - 1, 1 - (py / this.h) * 2);
    if (Math.abs(r.dir[1]) < 1e-5) return null;
    let t = -r.origin[1] / r.dir[1];
    for (let i = 0; i < 6; i++) {
      const x = r.origin[0] + r.dir[0] * t, z = r.origin[2] + r.dir[2] * t;
      t = (this.heightAt(x, z) - r.origin[1]) / r.dir[1];
    }
    return [r.origin[0] + r.dir[0] * t, r.origin[2] + r.dir[2] * t];
  }
  screenAt(x, h, z) { return this.screen(x, this.heightAt(x, z) + h, z); }
  screen(x, y, z) {
    const p = this.cam.project(x, y, z);
    return [(p[0] + 1) / 2 * this.w, (1 - p[1]) / 2 * this.h];
  }
  pan(dx, dy) {
    const [fx, fz] = this.fwd, k = (2 * this.zoom) / this.h, sp = Math.sin(this.pitch);
    const [rx, rz] = this.right;
    this.x += (rx * dx - fx * dy / sp) * k;
    this.z += (rz * dx - fz * dy / sp) * k;
  }
  clamp() { this.x = Math.max(4, Math.min(N - 4, this.x)); this.z = Math.max(4, Math.min(N - 4, this.z)); }
}

// --- fog of war -------------------------------------------------------------------------------------

export class Fog {
  constructor() { this.vis = new Uint8Array(N * N); this.team = 0; }
  /** @param {number} team -1 sees everything */
  update(s, team) {
    this.team = team;
    this.vis.fill(0);
    if (team < 0) { this.vis.fill(1); return; }
    for (const e of s.ents) {
      if (!e.alive || e.team !== team || (!e.on && e.kind <= K_TRAINER)) continue;
      const r = e.kind === K_TAMER ? 9 : e.kind === K_CRIT ? 7 : e.kind === K_TRAINER ? 5 : e.kind === K_LODGE ? 11 : 9;
      const cx = e.x / T, cy = e.y / T;
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(N - 1, Math.ceil(cy + r)); y++) {
        for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(N - 1, Math.ceil(cx + r)); x++) {
          const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
          if (dx * dx + dy * dy <= r * r) this.vis[y * N + x] = 1;
        }
      }
    }
  }
  sees(x, y) {
    const cx = Math.floor(x / T), cy = Math.floor(y / T);
    return cx >= 0 && cy >= 0 && cx < N && cy < N && this.vis[cy * N + cx] === 1;
  }
}

// --- static meshes ------------------------------------------------------------------------------------

function radial(mb, x, y, z, sides, rBot, rTop, h, color, rot = 0) {
  for (let i = 0; i < sides; i++) {
    const a0 = rot + (i / sides) * Math.PI * 2, a1 = rot + ((i + 1) / sides) * Math.PI * 2;
    const p = (a, r, yy) => [x + Math.cos(a) * r, yy, z + Math.sin(a) * r];
    if (rTop > 0) mb.quad(p(a0, rBot, y), p(a0, rTop, y + h), p(a1, rTop, y + h), p(a1, rBot, y), color);
    else mb.tri(p(a0, rBot, y), [x, y + h, z], p(a1, rBot, y), color);
    mb.tri(p(a1, rBot, y), p(a0, rBot, y), [x, y, z], color);
  }
}
function blob(mb, x, y, z, r, color) {
  const v = [[r, 0, 0], [-r, 0, 0], [0, r * 0.8, 0], [0, -r * 0.5, 0], [0, 0, r], [0, 0, -r]].map((p) => [x + p[0], y + p[1], z + p[2]]);
  const f = [[0, 2, 4], [4, 2, 1], [1, 2, 5], [5, 2, 0], [4, 3, 0], [1, 3, 4], [5, 3, 1], [0, 3, 5]];
  for (const [a, b, c] of f) mb.tri(v[a], v[b], v[c], color);
}

function buildDecorMeshes(gl) {
  const pine = new MeshBuilder();
  radial(pine, 0, 0, 0, 5, 0.12, 0.09, 0.6, '#5a3d24');
  radial(pine, 0, 0.45, 0, 7, 0.75, 0, 1.1, '#2f7a3a', 0.2);
  radial(pine, 0, 0.95, 0, 7, 0.58, 0, 0.95, '#38884a', 0.6);
  radial(pine, 0, 1.4, 0, 7, 0.4, 0, 0.8, '#43984f', 0.1);
  const round = new MeshBuilder();
  radial(round, 0, 0, 0, 5, 0.16, 0.11, 0.9, '#6b4a2a');
  blob(round, 0, 1.25, 0, 0.8, '#4f9a3a');
  blob(round, 0.35, 1.05, 0.2, 0.55, '#5aa840');
  blob(round, -0.3, 1.1, -0.25, 0.5, '#46883a');
  blob(round, 0, 1.7, 0, 0.45, '#68b646');
  const fruit = new MeshBuilder();
  radial(fruit, 0, 0, 0, 5, 0.15, 0.1, 0.8, '#6b4a2a');
  blob(fruit, 0, 1.15, 0, 0.75, '#3f8a3a');
  blob(fruit, 0, 1.55, 0, 0.5, '#4c9c40');
  for (let i = 0; i < 5; i++) { const a = i * 1.3; blob(fruit, Math.cos(a) * 0.55, 1.05 + (i % 2) * 0.3, Math.sin(a) * 0.55, 0.09, i % 2 ? '#ff6a5a' : '#ffb03a'); }
  const bush = new MeshBuilder();
  blob(bush, 0, 0.18, 0, 0.32, '#4a9a3a'); blob(bush, 0.2, 0.14, 0.1, 0.22, '#55a63e'); blob(bush, -0.16, 0.13, -0.1, 0.2, '#3f8a34');
  const flower = new MeshBuilder();
  for (let i = 0; i < 4; i++) { const a = i * 1.7; blob(flower, Math.cos(a) * 0.18, 0.05, Math.sin(a) * 0.18, 0.06, ['#ffd166', '#ff8fab', '#ffffff', '#c77dff'][i]); }
  const rock = new MeshBuilder();
  blob(rock, 0, 0.1, 0, 0.3, '#9a9e94'); blob(rock, 0.22, 0.06, 0.12, 0.16, '#8a8e84');
  // Long grass: a tuft of thin blades (double-sided).
  const grass = new MeshBuilder();
  for (let i = 0; i < 7; i++) {
    const a = i * 2.39, r = 0.08 + (i % 3) * 0.1, x = Math.cos(a) * r, z = Math.sin(a) * r, h = 0.45 + (i % 4) * 0.08;
    const w = 0.07, lean = 0.12, dx = Math.cos(a + 1.57) * w, dz = Math.sin(a + 1.57) * w;
    const c = i % 2 ? '#3f9a32' : '#58b23c';
    grass.tri([x - dx, 0, z - dz], [x + dx, 0, z + dz], [x + Math.cos(a) * lean, h, z + Math.sin(a) * lean], c);
  }
  return { pine: pine.build(gl), round: round.build(gl), fruit: fruit.build(gl), bush: bush.build(gl), flower: flower.build(gl), rock: rock.build(gl), grass: grass.build(gl) };
}

function buildDecor(map, H) {
  const items = [];
  const M = MARGIN;
  const tree = (n) => (n < 0.45 ? 'pine' : n < 0.88 ? 'round' : 'fruit');
  for (let y = -M; y < N + M; y++) for (let x = -M; x < N + M; x++) {
    const inside = x >= 0 && y >= 0 && x < N && y < N;
    const i = inside ? y * N + x : -1, n = cellNoise(x, y, 77), n2 = cellNoise(x, y, 91), n3 = cellNoise(x, y, 13);
    const jx = (n2 - 0.5) * 0.5, jy = (n3 - 0.5) * 0.5;
    if (!inside) {
      if (n3 > 0.15) items.push({ kind: tree(n), x: x + 0.5 + jx, y: y + 0.5 + jy, s: 0.9 + n2 * 0.6, r: n3 * 6.28, tint: 0.7 + n * 0.25, cell: -1 });
      continue;
    }
    if (map.blocked[i] === B_TREE) {
      items.push({ kind: tree(n), x: x + 0.5 + jx, y: y + 0.5 + jy, s: 0.85 + n2 * 0.5, r: n3 * 6.28, tint: 0.85 + n * 0.3, cell: i });
    } else if (map.blocked[i] === 0 && map.kind[i] === C_TALL) {
      for (let k = 0; k < 3; k++) {
        const a = cellNoise(x * 3 + k, y, 41), b = cellNoise(x, y * 3 + k, 43);
        items.push({ kind: 'grass', x: x + 0.15 + a * 0.7, y: y + 0.15 + b * 0.7, s: 0.9 + a * 0.5, r: b * 6.28, tint: 0.8 + a * 0.35, cell: i, grass: true });
      }
    } else if (map.blocked[i] === 0 && (map.kind[i] === 0 || map.kind[i] === C_CLEARING)) {
      if (n > 0.87) items.push({ kind: 'bush', x: x + 0.5 + jx, y: y + 0.5 + jy, s: 0.8 + n2 * 0.6, r: n3 * 6.28, tint: 1, cell: i });
      else if (n > 0.8) items.push({ kind: 'flower', x: x + 0.5 + jx, y: y + 0.5 + jy, s: 1, r: n3 * 6.28, tint: 1, cell: i });
      else if (n > 0.77) items.push({ kind: 'rock', x: x + 0.5 + jx, y: y + 0.5 + jy, s: 0.7 + n2 * 0.6, r: n3 * 6.28, tint: 1, cell: i });
    }
  }
  for (const d of items) d.h = H.at(d.x, d.y) - 0.03;
  return items;
}

function buildFogMesh(gl, H) {
  const positions = [], normals = [], colors = [], indices = [];
  for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) {
    positions.push(x, Math.max(WATER, H.vertex(x, y)) + 0.06, y); normals.push(0, 1, 0); colors.push(0.02, 0.03, 0.08, 0);
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const a = y * (N + 1) + x, b = a + 1, c = a + N + 1, d = c + 1;
    indices.push(a, c, b, b, c, d);
  }
  const m = new Mesh(gl, { positions, normals, colors, indices, dynamic: true });
  m.fogColors = new Float32Array(colors);
  return m;
}

// --- the scene ----------------------------------------------------------------------------------------

export class Scene {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl;
    this.map = buildMap();
    this.H = new Heights(this.map);
    this.terrain = new Mesh(gl, terrainData(this.H));
    this.groundTex = new Texture(gl, groundTexture(), { filter: 'nearest', mipmaps: true });
    {
      const wb = new MeshBuilder(), c = '#4aaee0';
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        let near = false;
        for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2; dx++) {
          const cx = x + dx, cy = y + dy;
          if (cx >= 0 && cy >= 0 && cx < N && cy < N && this.map.kind[cy * N + cx] === C_RIVER) { near = true; break; }
        }
        if (near) wb.quad([x, WATER, y], [x, WATER, y + 1], [x + 1, WATER, y + 1], [x + 1, WATER, y], c);
      }
      this.water = wb.build(gl);
    }
    const sk = new MeshBuilder(), E = 80, c = '#2a5226', a = -MARGIN, b = N + MARGIN;
    sk.quad([a - E, 0, a - E], [a - E, 0, b + E], [a, 0, b + E], [a, 0, a - E], c);
    sk.quad([b, 0, a - E], [b, 0, b + E], [b + E, 0, b + E], [b + E, 0, a - E], c);
    sk.quad([a, 0, a - E], [a, 0, a], [b, 0, a], [b, 0, a - E], c);
    sk.quad([a, 0, b], [a, 0, b + E], [b, 0, b + E], [b, 0, b], c);
    this.skirt = sk.build(gl);
    this.fogMesh = buildFogMesh(gl, this.H);
    this.decorMeshes = buildDecorMeshes(gl);
    this.decor = buildDecor(this.map, this.H);
    this.decorData = {};
    for (const k of Object.keys(this.decorMeshes)) this.decorData[k] = new Float32Array(16 * 4096);
    this.solid = new PartBatch(gl);
    this.glow = new PartBatch(gl);
    // Pixel art: every sprite in one atlas.
    this.images = paintAll(PixelImage);
    this.atlas = new SpriteAtlas(gl, this.images);
    this.frames = this.atlas.frames;
    this.sprites = new SpriteBatch3D(gl, /** @type {any} */ (this.atlas.texture), 256);
    this.anim = new Map();   // ent id -> {flip, walk, moving, born, hitAt}
    this.ghosts = [];        // fading sprites: knocked out, recalled
    this.fx = [];
    this.healFx = new Map(); // base Lodge id -> {t0, n}: the healing machine's animation
    this.texts = [];         // floating numbers and words
    this.fxTime = 0;
  }

  /** Feed sim events (once per tick). */
  events(s, evs, fog, now) {
    for (const e of evs) {
      switch (e.k) {
        case 'ko': {
          if (!fog.sees(e.x, e.y)) break;
          const a = this.anim.get(e.id);
          this.ghosts.push({ frame: (a && a.back ? 'cb' : 'c') + e.species, x: e.x / T, z: e.y / T, flip: a ? a.flip : false, t0: now, dur: 0.7, kind: 'ko', scale: CRIT_SCALE });
          this.burst(e.x / T, 0.5, e.y / T, 12, [1, 1, 1], 0.07, 2);
          break;
        }
        case 'recall': {
          const c = s.byId.get(e.id); if (!c) break;
          const a = this.anim.get(e.id);
          this.ghosts.push({ frame: (a && a.back ? 'cb' : 'c') + c.species, x: e.x / T, z: e.y / T, flip: a ? a.flip : false, t0: now, dur: 0.35, kind: 'recall', scale: CRIT_SCALE, team: c.team });
          this.throwPose(s, e.owner, e.x, e.y, now);
          this.burst(e.x / T, 0.5, e.y / T, 14, TEAM_RGB[c.team] || [1, 1, 1], 0.07, 2.5);
          break;
        }
        case 'out': {
          let a = this.anim.get(e.id);
          if (!a) { a = this.newAnim(); this.anim.set(e.id, a); }
          a.born = now;
          const c = s.byId.get(e.id);
          this.throwPose(s, e.owner, e.x, e.y, now);
          // A newly thrown critter faces away from its thrower.
          const o = s.byId.get(e.owner);
          if (o) { a.back = facesAway(o.x, o.y, e.x, e.y, a.back); a.flip = facesRight(o.x, o.y, e.x, e.y, a.flip); }
          this.burst(e.x / T, 0.4, e.y / T, 18, c ? TEAM_RGB[c.team] : [1, 1, 1], 0.08, 3);
          this.burst(e.x / T, 0.4, e.y / T, 10, [1, 1, 1], 0.05, 2);
          break;
        }
        case 'cast': {
          const c = s.byId.get(e.id), mv = MOVES[e.mv];
          if (!c || !mv || !fog.sees(c.x, c.y)) break;
          const col = EL_RGB[mv.el];
          if (mv.kind === MV.NOVA) this.ringFx(c.x / T, c.y / T, mv.radius || 3, col);
          else if (mv.kind === MV.HEAL) this.burst(c.x / T, 0.8, c.y / T, 24, [0.5, 1, 0.6], 0.07, 2);
          else if (mv.kind === MV.BUFF) this.burst(c.x / T, 0.3, c.y / T, 20, col, 0.06, 1.2);
          else this.burst(c.x / T, 0.5, c.y / T, 8, col, 0.06, 2);
          const a = this.anim.get(e.id);
          if (a) a.castAt = now;
          break;
        }
        case 'boom': { const mv = MOVES[e.mv]; const col = mv ? EL_RGB[mv.el] : [1, 0.6, 0.2]; this.burst(e.x / T, 0.3, e.y / T, 40, col, 0.11, (e.r / T) * 2.5); this.ringFx(e.x / T, e.y / T, e.r / T, col); break; }
        case 'dmg': {
          const t = s.byId.get(e.id);
          if (!t || !fog.sees(t.x, t.y)) break;
          const a = this.anim.get(e.id);
          if (a) a.hitAt = now;
          if (t.kind <= K_CRIT) {
            const big = e.m > 100, weak = e.m < 100;
            this.texts.push({ x: t.x / T + (Math.random() - 0.5) * 0.4, y: this.gy(t.x / T, t.y / T) + 1.3, z: t.y / T, text: String(e.n), color: big ? '#ffb030' : weak ? '#b0b0b0' : '#ffffff', size: big ? 16 : 12, t0: now, id: e.id });
            if (big && Math.random() < 0.35) this.texts.push({ x: t.x / T, y: this.gy(t.x / T, t.y / T) + 1.8, z: t.y / T, text: 'Super effective!', color: '#ffd23f', size: 13, t0: now, id: e.id, word: true });
          }
          break;
        }
        case 'throwOrb': { const t = s.byId.get(e.tgt); if (t) this.throwPose(s, e.owner, t.x, t.y, now); break; }
        case 'healed': this.healFx.set(e.lodge, { t0: now, n: e.n }); break;
        case 'caught': this.burst(e.x / T, 0.5, e.y / T, 30, [1, 0.95, 0.5], 0.08, 2.5); break;
        case 'escape': { const t = s.byId.get(e.id); if (t) this.burst(t.x / T, 0.4, t.y / T, 16, [1, 1, 1], 0.06, 3); break; }
        case 'tower': { const t = s.byId.get(e.id); if (t) this.burst(t.x / T, 1.5, t.y / T, 50, [0.8, 0.75, 0.7], 0.2, 5); break; }
        case 'level': { const t = s.byId.get(e.id); if (t && t.on) { this.burst(t.x / T, 0.2, t.y / T, 20, [0.75, 0.6, 1], 0.06, 1.5); this.texts.push({ x: t.x / T, y: this.gy(t.x / T, t.y / T) + 1.9, z: t.y / T, text: `Lv ${e.level}!`, color: '#c9a8ff', size: 14, t0: now, id: e.id, word: true }); } break; }
        case 'item': { const t = s.byId.get(e.id); if (t && t.on) this.burst(t.x / T, 0.8, t.y / T, 16, [0.5, 1, 0.6], 0.06, 1.5); break; }
      }
    }
  }
  newAnim() { return { flip: false, back: false, walk: 0, moving: -1, born: -1, hitAt: -1, castAt: -1, throwAt: -1 }; }
  /** The one-frame throw: a person (tamer or lane trainer) raises an orb towards (x, y). */
  throwPose(s, id, x, y, now) {
    const o = s.byId.get(id);
    if (!o) return;
    let a = this.anim.get(id);
    if (!a) { a = this.newAnim(); this.anim.set(id, a); }
    a.throwAt = now; a.back = facesAway(o.x, o.y, x, y, a.back); a.flip = facesRight(o.x, o.y, x, y, a.flip);
  }
  gy(x, z) { return this.H.stand(x, z); }

  burst(x, y, z, n, col, size, speed) {
    const floor = this.gy(x, z);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = (0.3 + Math.random()) * speed;
      this.fx.push({ x, y: y + floor, z, floor: floor + 0.05, vx: Math.cos(a) * v, vy: Math.random() * speed * 0.8 + 0.5, vz: Math.sin(a) * v, life: 0.4 + Math.random() * 0.4, t: 0, col, size: size * (0.6 + Math.random() * 0.8) });
    }
    if (this.fx.length > 1500) this.fx.splice(0, this.fx.length - 1500);
  }
  /** An expanding ring on the ground. */
  ringFx(x, z, r, col) { this.fx.push({ ring: true, x, z, r, col, t: 0, life: 0.45 }); }

  updateFog(fog) {
    const c = this.fogMesh.fogColors;
    for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) {
      let v = 0;
      for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
        const cx = x + dx, cy = y + dy;
        if (cx >= 0 && cy >= 0 && cx < N && cy < N) v += fog.vis[cy * N + cx];
      }
      c[(y * (N + 1) + x) * 4 + 3] = 0.45 * (1 - v / 4);
    }
    this.fogMesh.updateColors(c);
  }

  /**
   * @param {import('../lib/slop/index.js').Renderer3D} r3d
   * @param {any} s @param {View} view
   * @param {{fog: Fog, alpha: number, now: number, dt: number, me: number, sel: number[], hover: number,
   *   targeting?: {x: number, y: number, r: number, color: number[]}|null, range?: {x: number, y: number, r: number}|null,
   *   aimLine?: {x: number, z: number, dx: number, dz: number, len: number, width: number, color: number[]}|null}} o
   */
  draw(r3d, s, view, o) {
    const { fog, now } = o;
    this.fxTime = now;
    view.heightAt = (x, z) => this.H.at(x, z);
    if (!this.shadowsReady) { r3d.enableShadows({ size: 2048, darkness: 0.25, strength: 0.7, blur: 1.8 }); this.shadowsReady = true; }
    const [fx, fz] = view.fwd, [rx, rz] = view.right;
    const lx = fx * 0.3 + rx * 0.62, lz = fz * 0.3 + rz * 0.62, ll = Math.hypot(lx, 1, lz);
    r3d.light.dir = [lx / ll, -1 / ll, lz / ll];

    this.solid.begin();
    this.glow.begin();
    this.sprites.clear();
    const trample = this.drawUnits(s, view, o);
    this.prepareDecor(view, fog, now, trample);
    this.drawStructures(s, view, o);
    this.drawProjectiles(s, o.alpha, now);
    this.drawZones(s, now);
    this.drawRings(s, o, now);
    this.drawGhosts(now);
    this.drawFx(o.dt);
    this.solid.upload();
    this.glow.upload();

    const aspect = view.w / view.h;
    const R = Math.hypot(view.zoom * aspect, view.zoom / Math.sin(view.pitch)) + 3;
    r3d.beginShadows([view.x, this.H.at(view.x, view.z), view.z], R);
    r3d.draw(this.terrain);
    this.renderDecor(r3d, true);
    this.solid.render(r3d);
    r3d.drawSprites(this.sprites, {}, view.cam);
    r3d.endShadows();

    r3d.begin(view.cam, aspect);
    r3d.draw(this.terrain, undefined, { texture: this.groundTex });
    r3d.draw(this.skirt, undefined, { cull: false });
    const wm = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, Math.sin(now * 0.8) * 0.012, 0, 1]);
    r3d.draw(this.water, wm, { color: [1, 1, 1, 0.6], transparent: true, emissive: 0.1 });
    this.renderDecor(r3d, false);
    this.solid.render(r3d);
    r3d.drawSprites(this.sprites, {}, view.cam);
    r3d.draw(this.fogMesh, undefined, { transparent: true, unlit: true, depthWrite: false });
    this.glow.render(r3d, { additive: true, unlit: true, cull: false });
    r3d.end();
    this.gl.disable(this.gl.BLEND);
  }

  prepareDecor(view, fog, now, trample) {
    const R = view.zoom * (view.w / view.h) * 1.6 + 6;
    const cnt = {};
    for (const k in this.decorMeshes) cnt[k] = 0;
    for (const d of this.decor) {
      if (Math.abs(d.x - view.x) > R || Math.abs(d.y - view.z) > R) continue;
      const lit = d.cell >= 0 && fog.vis[d.cell] ? 1 : 0.6;
      let arr = this.decorData[d.kind];
      const n = cnt[d.kind];
      if ((n + 1) * 16 > arr.length) { const na = new Float32Array(arr.length * 2); na.set(arr); arr = this.decorData[d.kind] = na; }
      const o = n * 16, t = d.tint * lit;
      let sy = d.s, sway = 0;
      if (d.grass) {
        sway = Math.sin(now * 1.7 + d.x * 0.7 + d.y * 0.4) * 0.12;
        // Grass parts around anything walking through it.
        if (trample.has(d.cell)) { sy *= 0.5; sway *= 3; }
      }
      arr[o] = d.x; arr[o + 1] = d.h; arr[o + 2] = d.y; arr[o + 3] = 0;
      arr[o + 4] = d.s; arr[o + 5] = sy; arr[o + 6] = d.s; arr[o + 7] = 0;
      arr[o + 8] = t; arr[o + 9] = t; arr[o + 10] = t; arr[o + 11] = 1;
      arr[o + 12] = sway; arr[o + 13] = d.r; arr[o + 14] = sway * 0.6; arr[o + 15] = 0;
      cnt[d.kind] = n + 1;
    }
    for (const k in this.decorMeshes) this.decorMeshes[k].setInstances(this.decorData[k], cnt[k]);
  }
  renderDecor(r3d, shadow) {
    for (const k in this.decorMeshes) {
      if (shadow && (k === 'grass' || k === 'flower')) continue;
      r3d.drawInstanced(this.decorMeshes[k], k === 'grass' ? { cull: false } : {});
    }
  }

  /** Billboards for tamers and critters; returns the set of grass cells being walked through. */
  drawUnits(s, view, o) {
    const { fog, alpha, now } = o;
    const [rx, rz] = view.right;
    const trample = new Set();
    const seen = new Set();
    for (const e of s.ents) {
      if (!e.alive || !e.on || e.kind > K_TRAINER) continue;
      seen.add(e.id);
      if (e.team !== fog.team && fog.team >= 0 && !fog.sees(e.x, e.y)) continue;
      const x = (e.px + (e.x - e.px) * alpha) / T, z = (e.py + (e.y - e.py) * alpha) / T;
      if (Math.abs(x - view.x) > view.zoom * 3 + 6 || Math.abs(z - view.z) > view.zoom * 3 + 6) continue;
      let a = this.anim.get(e.id);
      if (!a) { a = this.newAnim(); a.flip = e.team === 0; this.anim.set(e.id, a); }
      const dx = e.x - e.px, dy = e.y - e.py;
      const moving = dx * dx + dy * dy > 4;
      if (moving) a.moving = now;
      const walking = now - a.moving < 0.12;
      if (walking) a.walk += o.dt;
      // Facing: by movement on screen, or towards the target while fighting. Left/right mirrors the
      // art (which faces left); up the screen shows the back.
      const [fx, fz] = view.fwd;
      let side = 0, away = 0;
      const tg = e.tgt && s.byId.get(e.tgt);
      if (tg && e.kind === K_CRIT && s.tick - e.atkAt < 20) { side = (tg.x - e.x) * rx + (tg.y - e.y) * rz; away = (tg.x - e.x) * fx + (tg.y - e.y) * fz; }
      else if (moving) { side = dx * rx + dy * rz; away = dx * fx + dy * fz; }
      if (Math.abs(side) > 1) a.flip = side > 0;
      if (Math.abs(away) > Math.abs(side) * 0.35 && Math.abs(away) > 1) a.back = away > 0;
      const cell = Math.floor(z) * N + Math.floor(x);
      if (this.map.kind[cell] === C_TALL) trample.add(cell);
      const lit = fog.team < 0 || fog.sees(e.x, e.y) || e.team === fog.team ? 1 : 0.7;
      const flash = now - a.hitAt < 0.12 ? 0.5 : 0;
      const gy = this.gy(x, z);
      if (e.kind === K_TAMER || e.kind === K_TRAINER) {
        const throwing = now - a.throwAt < 0.28;
        const f = (throwing ? 3 : walking ? 1 + (Math.floor(a.walk * 7) % 2) : 0) + (a.back ? 4 : 0);
        const bob = walking && !throwing ? Math.abs(Math.sin(a.walk * 14)) * 0.05 : 0;
        this.sprites.add(this.frames[`t${e.look}_${f}`], x, gy + bob, z, personScale(e.look), { flip: a.flip, color: [lit, lit, lit, 1], emissive: flash });
        continue;
      }
      if (e.capture) {
        // Inside a thrown orb: it wobbles while the catch is decided.
        const k = Math.max(0, (e.capture.until - s.tick) / 32);
        const wob = Math.sin(now * 18) * 0.06 * Math.min(1, k * 2);
        this.sprites.add(this.frames['orb' + e.capture.it], x + wob * rx, gy, z + wob * rz, CRIT_SCALE * 1.3, { sx: 1 + Math.abs(wob), sy: 1 - Math.abs(wob), emissive: 0.2 + 0.2 * Math.sin(now * 10) });
        this.glow.push('ball', x, gy + 0.25, z, 0.5, 0.5, 0.5, 0.25, 0.22, 0.1, 1, 0, 0, 0, 1);
        continue;
      }
      // Squash and stretch: breathing at rest, hops while walking, a lunge when attacking or casting.
      const t = now + e.id * 0.37;
      let sx = 1, sy = 1, hop = 0, lunge = 0;
      if (walking) { const h = Math.abs(Math.sin(a.walk * 10)); hop = h * 0.12; sy = 0.94 + h * 0.1; sx = 1.04 - h * 0.06; }
      else { const b = Math.sin(t * 3) * 0.03; sy = 1 + b; sx = 1 - b * 0.6; }
      const atkK = (s.tick - e.atkAt + alpha) / 6;
      if (atkK >= 0 && atkK < 1) lunge = Math.sin(atkK * Math.PI) * 0.25;
      const castK = (now - a.castAt) / 0.3;
      if (castK >= 0 && castK < 1) { const q = Math.sin(castK * Math.PI); sy *= 1 + q * 0.15; sx *= 1 - q * 0.08; }
      const born = (now - a.born) / 0.25;
      if (born >= 0 && born < 1) { sx *= born; sy *= born; }
      const stunned = s.tick < e.stunUntil;
      if (stunned) sx *= 1 + Math.sin(now * 20) * 0.04;
      const dir = a.flip ? 1 : -1;
      const px = x + rx * lunge * dir, pz = z + rz * lunge * dir;
      const big = e.rarity >= 3 ? 1.1 : 1;
      let col = [lit, lit, lit, 1];
      if (e.burn) col = [lit, lit * 0.8, lit * 0.7, 1];
      else if (s.tick < e.slowUntil) col = [lit * 0.8, lit * 0.9, lit, 1];
      this.sprites.add(this.frames[(a.back ? 'cb' : 'c') + e.species], px, gy + hop, pz, CRIT_SCALE * big, { flip: a.flip, sx, sy, color: col, emissive: flash + (born >= 0 && born < 1 ? 1 - born : 0) });
      // Status effects.
      const fr = this.frames['c' + e.species], hgt = fr.h * CRIT_SCALE * big;
      if (stunned) for (let i = 0; i < 3; i++) { const an = now * 5 + i * 2.1; this.glow.push('ball', x + Math.cos(an) * 0.3, gy + hgt + 0.1, z + Math.sin(an) * 0.3, 0.08, 0.08, 0.08, 1, 0.9, 0.3, 1, 0, 0, 0, 1); }
      if (e.burn && Math.random() < 0.3) this.fx.push({ x: x + (Math.random() - 0.5) * 0.5, y: gy + Math.random() * hgt * 0.7, z: z + (Math.random() - 0.5) * 0.3, floor: -9, vx: 0, vy: 1.2, vz: 0, life: 0.4, t: 0, col: [1, 0.5, 0.15], size: 0.08 });
      if (e.shield > 0) this.glow.push('ball', x, gy + hgt * 0.45, z, hgt * 1.1, hgt * 1.1, hgt * 1.1, 0.15, 0.3, 0.45, 0.35, 0, now, 0, 1);
      if (s.tick < e.buffUntil) this.glow.push('ring', x, gy + 0.08 + ((now * 0.8) % 1) * hgt, z, 0.9, 1, 0.9, 0.5, 0.35, 0.1, 1, 0, 0, 0, 1);
      if (s.tick < e.weakUntil) this.glow.push('cone', x, gy + hgt + 0.25 + Math.sin(now * 6) * 0.05, z, 0.12, -0.18, 0.12, 0.5, 0.2, 0.6, 1, 0, 0, 0, 1);
    }
    for (const id of this.anim.keys()) if (!seen.has(id) && !s.byId.has(id)) this.anim.delete(id);
    // Each academy's resident leader stands at its door while their guard critter is out.
    for (const e of s.ents) {
      if (e.kind !== K_ACADEMY || !e.alive || !s.byId.get(e.guard)?.alive) continue;
      const [dx, dz] = laneSide(e), x = e.x / T + dx * 2.4 + (dz ? 1 : 0), z = e.y / T + dz * 2.4 + (dx ? 1 : 0);
      if (fog.team >= 0 && !fog.vis[Math.floor(z) * N + Math.floor(x)]) continue;
      this.sprites.add(this.frames[`t${LOOKS.gym + ((e.lane * 2 + e.tier - 1 + e.team) % 4)}_0`], x, this.gy(x, z), z, TAMER_SCALE, { flip: e.team === 0 });
    }
    // Gym leaders stand before their halls while the gym is open.
    for (const g of this.map.gyms) {
      if (!s.gyms[g.id].open) continue;
      const x = g.hallX / T - 1.9, z = g.hallY / T + 1.9;
      if (fog.team >= 0 && !fog.vis[Math.floor(z) * N + Math.floor(x)]) continue;
      this.sprites.add(this.frames[`t${LOOKS.gym + g.gym}_0`], x, this.gy(x, z), z, TAMER_SCALE, { flip: true });
    }
    return trample;
  }

  drawGhosts(now) {
    this.ghosts = this.ghosts.filter((g) => now - g.t0 < g.dur);
    for (const g of this.ghosts) {
      const k = (now - g.t0) / g.dur, f = this.frames[g.frame];
      if (!f) continue;
      const gy = this.gy(g.x, g.z);
      if (g.kind === 'ko') {
        // Knocked out: flattens and sinks.
        this.sprites.add(f, g.x, gy - k * 0.2, g.z, g.scale, { flip: g.flip, sx: 1 + k * 0.3, sy: 1 - k * 0.85, color: [1 - k * 0.5, 1 - k * 0.5, 1 - k * 0.5, 1] });
      } else {
        // Recalled: shrinks into a streak of light.
        const c = TEAM_RGB[g.team] || [1, 1, 1];
        this.sprites.add(f, g.x, gy + k * 0.3, g.z, g.scale, { flip: g.flip, sx: 1 - k, sy: 1 - k * 0.6, color: [1, 1, 1, 1], emissive: 0.6 + k * 0.4 });
        this.glow.push('cyl', g.x, gy + 1, g.z, 0.25 * (1 - k), 2, 0.25 * (1 - k), c[0], c[1], c[2], 1, 0, 0, 0, 1);
      }
    }
  }

  /** Towers, beacons, Lodges, gym halls and the shrine. */
  drawStructures(s, view, o) {
    const { now, fog } = o;
    const P = (prim, cx, cz, yaw, lx, ly, lz, sx, sy, sz, col, emis = 0, batch = this.solid, rx = 0, rz = 0) => {
      const c = Math.cos(yaw), si = Math.sin(yaw);
      batch.push(prim, cx + lx * c + lz * si, this.H.at(cx, cz) + ly, cz - lx * si + lz * c, sx, sy, sz, col[0], col[1], col[2], 1, rx, yaw, rz, emis);
    };
    const near = (x, z) => Math.abs(x - view.x) < view.zoom * 3 + 8 && Math.abs(z - view.z) < view.zoom * 3 + 8;
    const yaw = Math.PI * 0.75; // local -z faces the camera
    const stone = [0.72, 0.7, 0.66], dark = [0.45, 0.43, 0.4], wood = [0.55, 0.38, 0.22], cream = [0.92, 0.86, 0.72];
    for (const e of s.ents) {
      if (e.kind < K_ACADEMY) continue;
      const x = e.x / T, z = e.y / T;
      if (!near(x, z)) continue;
      const tc = e.team >= 0 ? TEAM_RGB[e.team] : [0.6, 0.75, 0.9];
      if (e.kind === K_ACADEMY) {
        // An academy: a schoolhouse with a team-coloured roof and a belfry whose orb fires at intruders.
        if (!e.alive) {
          for (let i = 0; i < 6; i++) P('box', x, z, i * 1.3, Math.cos(i * 2) * 0.8, 0.15, Math.sin(i * 2) * 0.6, 0.5, 0.3, 0.4, i % 2 ? cream.map((v) => v * 0.6) : dark);
          P('pyr', x, z, 0.6, 0.3, 0.2, 0.2, 1.2, 0.3, 1.0, tc.map((v) => v * 0.4));
          continue;
        }
        const k = e.tier === 2 ? 1.05 : 0.92, roof = tc.map((v) => v * 0.7), front = 0.25 - 0.9 * k;
        P('box', x, z, yaw, 0, 0.06, 0.25, 3.0 * k, 0.12, 2.1 * k, dark);
        P('box', x, z, yaw, 0, 0.72 * k, 0.25, 2.7 * k, 1.44 * k, 1.8 * k, cream);
        // Door and windows on the side facing the camera.
        P('box', x, z, yaw, 0, 0.42, front - 0.02, 0.5, 0.84, 0.06, wood);
        for (const wx of [-0.85, 0.85]) {
          P('box', x, z, yaw, wx * k, 0.85 * k, front - 0.02, 0.42, 0.36, 0.06, [0.95, 0.85, 0.55], 0.5);
          P('box', x, z, yaw, wx * k, 0.85 * k, front - 0.04, 0.46, 0.05, 0.04, wood);
        }
        // Gable roof, ridge running away from the camera so the gable end (with the belfry) faces us.
        // Slabs use a frame turned 90° so their tilt (rx, applied first) is about the ridge.
        const ang = 0.5, D = 1.35 * k + 0.15, wallTop = 1.44 * k, rise = D * Math.tan(ang);
        for (const sgn of [-1, 1]) P('box', x, z, yaw + Math.PI / 2, -0.25, wallTop + rise / 2 + 0.04, sgn * D / 2, 2.1 * k, 0.1, D / Math.cos(ang) + 0.06, roof, 0, this.solid, sgn * ang, 0);
        for (const gz of [front + 0.02, 0.25 + 0.9 * k - 0.02]) P('pyr', x, z, yaw, 0, wallTop + rise / 2, gz, 2.7 * k, rise, 0.04, cream);
        P('ball', x, z, yaw, 0, wallTop + rise * 0.4, front - 0.01, 0.34, 0.34, 0.06, tc, 0.5);
        // Belfry over the front gable.
        P('box', x, z, yaw, 0, wallTop + rise + 0.25, front + 0.45, 0.6, 0.5, 0.6, cream);
        for (const [bx, bz] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) P('box', x, z, yaw, bx, wallTop + rise + 0.68, front + 0.45 + bz, 0.08, 0.36, 0.08, wood);
        P('pyr', x, z, yaw + Math.PI / 4, 0, wallTop + rise + 0.86 + 0.28, front + 0.45, 1.0, 0.56, 1.0, roof);
        const bob = Math.sin(now * 2 + e.id) * 0.04, oy = wallTop + rise + 0.68 + bob;
        P('ball', x, z, now, 0, oy, front + 0.45, 0.3, 0.3, 0.3, tc, 0.9);
        P('ball', x, z, 0, 0, oy, front + 0.45, 0.85, 0.85, 0.85, tc.map((v) => v * 0.22), 0, this.glow);
        // Flagpole with the team pennant.
        P('box', x, z, yaw, 1.5 * k, 1.2, front + 0.1, 0.06, 2.4, 0.06, wood);
        P('box', x, z, yaw, 1.5 * k - 0.28, 2.2 + Math.sin(now * 3 + e.id) * 0.03, front + 0.1, 0.5, 0.32, 0.03, tc, 0.2);
      } else if (e.kind === K_BEACON) {
        if (!e.alive) { for (let i = 0; i < 8; i++) P('pyr', x, z, i, Math.cos(i * 2.4) * 1.1, 0.2, Math.sin(i * 2.4) * 1.1, 0.35, 0.4, 0.35, tc.map((v) => v * 0.5)); continue; }
        P('cyl', x, z, 0.4, 0, 0.2, 0, 3.4, 0.4, 3.4, dark);
        P('cyl', x, z, 0.4, 0, 0.55, 0, 2.7, 0.3, 2.7, stone);
        for (let i = 0; i < 4; i++) { const an = i * Math.PI / 2 + Math.PI / 4; P('box', x, z, an, 1.1, 1.3, 0, 0.3, 1.5, 0.3, stone); P('ball', x, z, an, 1.1, 2.1, 0, 0.32, 0.32, 0.32, tc, 0.8); }
        const bob = Math.sin(now * 1.5) * 0.15;
        P('pyr', x, z, now * 0.5, 0, 2.6 + bob, 0, 1.1, 1.4, 1.1, tc, 0.6);
        P('pyr', x, z, now * 0.5, 0, 1.65 + bob, 0, 1.1, -0.9, 1.1, tc, 0.6);
        P('ball', x, z, 0, 0, 2.3 + bob, 0, 2.2, 2.2, 2.2, tc.map((v) => v * 0.2), 0, this.glow);
      } else if (e.kind === K_LODGE && e.base) {
        this.drawHealingCentre(P, e, x, z, yaw, tc, now);
      } else if (e.kind === K_LODGE) {
        // A log lodge with a lantern sign; waystations are smaller, with a slate roof.
        const k = e.base ? 0.78 : 0.68, roof = e.base ? tc.map((v) => v * 0.75) : [0.42, 0.5, 0.6];
        P('box', x, z, yaw, 0, 0.7 * k, 0, 2.8 * k, 1.4 * k, 2.2 * k, wood);
        P('box', x, z, yaw, 0, 0.08, 0, 3.0 * k, 0.16, 2.4 * k, dark);
        P('pyr', x, z, yaw + Math.PI / 4, 0, 1.4 * k + 0.55 * k, 0, 4.2 * k, 1.1 * k, 3.4 * k, roof);
        P('box', x, z, yaw, 0.8 * k, 2.1 * k, 0.4 * k, 0.3, 0.7, 0.3, stone);
        P('box', x, z, yaw, 0, 0.45, -1.12 * k, 0.6, 0.9, 0.06, [0.35, 0.24, 0.14]);
        P('box', x, z, yaw, -0.85 * k, 0.8 * k, -1.12 * k, 0.45, 0.4, 0.06, [0.95, 0.85, 0.55], 0.6);
        P('box', x, z, yaw, 0.85 * k, 0.8 * k, -1.12 * k, 0.45, 0.4, 0.06, [0.95, 0.85, 0.55], 0.6);
        // Lantern post.
        P('box', x, z, yaw, -1.7 * k, 0.7, -1.3 * k, 0.1, 1.4, 0.1, wood);
        P('ball', x, z, yaw, -1.7 * k, 1.45, -1.3 * k, 0.28, 0.32, 0.28, [1, 0.85, 0.45], 1);
        P('ball', x, z, yaw, -1.7 * k, 1.45, -1.3 * k, 0.9, 0.9, 0.9, [0.3, 0.22, 0.08], 0, this.glow);
        if (e.base) { P('box', x, z, yaw, 1.7 * k, 1.1, -1.3 * k, 0.08, 2.2, 0.08, wood); P('box', x, z, yaw, 1.95 * k, 1.85, -1.3 * k, 0.5, 0.6, 0.04, tc); }
      }
    }
    // Towns: your own base is a village of cottages, the enemy's a block of tall city buildings.
    const home = fog.team >= 0 ? fog.team : 0;
    this.map.town.forEach((b, i) => {
      const x = b.x + b.w / 2, z = b.y + b.d / 2;
      if (!near(x, z)) return;
      if (b.team === home) this.drawHouse(P, x, z, yaw, i);
      else this.drawCityBlock(P, x, z, yaw, i);
    });
    // Gym halls: element-coloured roof and an emblem over the door. The Grove Gym is a pagoda.
    for (const g of this.map.gyms) {
      const x = g.hallX / T, z = g.hallY / T;
      if (!near(x, z)) continue;
      const el = EL_RGB[GYMS[g.gym].el], open = s.gyms[g.id].open;
      this.glow.push('ring', g.x / T, this.H.at(g.x / T, g.y / T) + 0.04, g.y / T, 7, 1, 7, el[0] * 0.25, el[1] * 0.25, el[2] * 0.25, 1, 0, 0, 0, 1);
      if (GYMS[g.gym].el === EL.LEAF) { this.drawPagoda(P, x, z, yaw, el, open); continue; }
      P('box', x, z, yaw, 0, 0.1, 0, 4.4, 0.2, 4.4, dark);
      P('box', x, z, yaw, 0, 1.1, 0, 3.8, 1.8, 3.4, cream);
      P('pyr', x, z, yaw + Math.PI / 4, 0, 2.6, 0, 5.6, 1.4, 5.0, el.map((v) => v * 0.8));
      for (const sx of [-1, 1]) P('box', x, z, yaw, sx * 1.95, 1.0, -1.75, 0.35, 2.0, 0.35, stone);
      P('box', x, z, yaw, 0, 0.6, -1.72, 0.9, 1.2, 0.08, [0.35, 0.24, 0.14]);
      P('ball', x, z, yaw, 0, 2.2, -1.75, 0.55, 0.55, 0.2, el, open ? 0.9 : 0.1);
      if (open) P('ball', x, z, yaw, 0, 2.2, -1.9, 1.2, 1.2, 1.2, el.map((v) => v * 0.25), 0, this.glow);
    }
    // The shrine: standing stones around an altar that glows while a legend is near.
    {
      const [sx0, sz0] = this.map.shrine, x = sx0 / T, z = sz0 / T;
      if (near(x, z)) {
        const live = s.groves[this.map.groves.length - 1]?.alive > 0;
        for (let i = 0; i < 7; i++) { const an = i * Math.PI * 2 / 7; P('box', x + Math.cos(an) * 5, z + Math.sin(an) * 5, an, 0, 0.8, 0, 0.6, 1.6 + (i % 2) * 0.4, 0.4, stone); }
        P('cyl', x, z, 0, 0, 0.2, 0, 1.6, 0.4, 1.6, dark);
        P('ball', x, z, now, 0, 0.75 + Math.sin(now * 2) * 0.08, 0, 0.5, 0.5, 0.5, live ? [1, 0.85, 0.4] : [0.6, 0.6, 0.7], live ? 1 : 0.2);
        if (live) P('cyl', x, z, 0, 0, 3, 0, 0.6, 6, 0.6, [0.25, 0.2, 0.08], 0, this.glow);
      }
    }
    void fog;
  }

  /**
   * The base Lodge as a healing centre: brick walls under a mint band of
   * windows, a flat roof tiled in a diamond lattice, an orange door and a
   * red-cross sign, with the healing machine standing outside. When it heals
   * a party, orbs drop into its tray one at a time and then flash together.
   */
  drawHealingCentre(P, e, x, z, yaw, tc, now) {
    const W = 2.8, D = 2.0, f = -D / 2;
    const brick = [0.86, 0.62, 0.38], mortar = [0.96, 0.86, 0.66], mint = [0.72, 0.92, 0.8], rim = [0.74, 0.86, 0.8];
    const grey = [0.4, 0.42, 0.46], tile = [0.6, 0.62, 0.67], glass = [0.18, 0.24, 0.3], orange = [0.96, 0.58, 0.16];
    P('box', x, z, yaw, 0, 0.06, 0, W + 0.3, 0.12, D + 0.3, [0.45, 0.43, 0.4]);
    // Brick lower storey with mortar courses on the front.
    P('box', x, z, yaw, 0, 0.12 + 0.43, 0, W, 0.86, D, brick);
    for (let i = 1; i <= 3; i++) P('box', x, z, yaw, 0, 0.12 + i * 0.215, f - 0.01, W, 0.035, 0.03, mortar);
    // Mint band with a row of windows.
    P('box', x, z, yaw, 0, 0.98 + 0.25, 0, W, 0.5, D, mint);
    for (let i = 0; i < 5; i++) {
      P('box', x, z, yaw, -1.1 + i * 0.55, 1.23, f - 0.02, 0.38, 0.3, 0.04, glass, 0.15);
      P('box', x, z, yaw, -1.1 + i * 0.55, 1.07, f - 0.04, 0.44, 0.04, 0.06, rim);
    }
    // Flat roof: a pale rim around grey tiles laid as diamonds (the gaps read as a crosshatch).
    P('box', x, z, yaw, 0, 1.56, 0, W + 0.2, 0.16, D + 0.2, rim);
    P('box', x, z, yaw, 0, 1.65, 0, W - 0.1, 0.04, D - 0.1, grey);
    for (let gx = -1.2; gx <= 1.21; gx += 0.4) for (let gz = -0.8; gz <= 0.81; gz += 0.4) {
      const c = Math.cos(yaw), si = Math.sin(yaw);
      const wx = x + gx * c + gz * si, wz = z - gx * si + gz * c;
      this.solid.push('box', wx, this.H.at(x, z) + 1.685, wz, 0.25, 0.035, 0.25, tile[0], tile[1], tile[2], 1, 0, yaw + Math.PI / 4, 0, 0);
    }
    // Orange door with a glass pane, and a red-cross sign beside it.
    P('box', x, z, yaw, -0.45, 0.12 + 0.42, f - 0.03, 0.62, 0.84, 0.05, orange);
    P('box', x, z, yaw, -0.45, 0.12 + 0.38, f - 0.05, 0.46, 0.7, 0.04, [0.99, 0.76, 0.38]);
    P('box', x, z, yaw, -0.45, 0.12 + 0.56, f - 0.07, 0.24, 0.16, 0.03, [0.6, 0.8, 0.86], 0.2);
    P('box', x, z, yaw, 0.55, 0.62, f - 0.03, 0.72, 0.32, 0.04, [0.97, 0.97, 0.95]);
    P('box', x, z, yaw, 0.55, 0.62, f - 0.06, 0.22, 0.07, 0.03, [0.9, 0.18, 0.2], 0.3);
    P('box', x, z, yaw, 0.55, 0.62, f - 0.06, 0.07, 0.22, 0.03, [0.9, 0.18, 0.2], 0.3);
    // Team pennant on the roof.
    P('box', x, z, yaw, 1.25, 2.05, 0.75, 0.05, 0.8, 0.05, [0.55, 0.38, 0.22]);
    P('box', x, z, yaw, 1.5, 2.3 + Math.sin(now * 3 + e.id) * 0.03, 0.75, 0.45, 0.28, 0.03, tc, 0.2);
    // The healing machine, outside on the right (screen) side, by the door.
    const mx = -2.15, mz = -0.55, body = [0.86, 0.87, 0.9], trim = [0.62, 0.64, 0.7];
    const fx = this.healFx.get(e.id), t = fx ? now - fx.t0 : 99, n = fx ? Math.min(6, fx.n) : 0;
    const settle = 0.22 * n + 0.25, active = t < settle + 1.4;
    P('box', x, z, yaw, mx, 0.3, mz, 0.8, 0.6, 0.55, body);
    P('box', x, z, yaw, mx, 0.62, mz, 0.66, 0.05, 0.42, [0.26, 0.28, 0.32]);
    P('box', x, z, yaw, mx, 0.32, mz - 0.285, 0.2, 0.06, 0.02, [0.9, 0.18, 0.2], 0.3);
    P('box', x, z, yaw, mx, 0.32, mz - 0.285, 0.06, 0.2, 0.02, [0.9, 0.18, 0.2], 0.3);
    P('box', x, z, yaw, mx, 0.92, mz + 0.27, 0.8, 0.6, 0.12, trim);
    const flash = active && t > settle ? 0.5 + 0.5 * Math.sin((t - settle) * 18) : 0;
    P('box', x, z, yaw, mx, 0.95, mz + 0.2, 0.56, 0.34, 0.03, [0.2 + flash * 0.4, 0.45 + flash * 0.4, 0.32 + flash * 0.3], 0.35 + flash * 0.6);
    for (let i = 0; i < 6; i++) {
      const sx = mx + (i % 3 - 1) * 0.2, sz = mz + (i < 3 ? -0.09 : 0.09);
      P('cyl', x, z, yaw, sx, 0.64, sz, 0.13, 0.02, 0.13, [0.12, 0.13, 0.16]);
      if (!active || i >= n || t < 0.22 * i) continue;
      const drop = Math.max(0, 0.12 - (t - 0.22 * i)) * 3;
      const em = flash > 0 ? 0.3 + flash * 0.7 : 0.1;
      P('ball', x, z, yaw, sx, 0.71 + drop, sz, 0.15, 0.15, 0.15, [0.92, 0.26, 0.26], em);
      P('ball', x, z, yaw, sx, 0.71 + drop, sz, 0.16, 0.035, 0.16, [0.97, 0.97, 0.95], em);
      if (flash > 0) P('ball', x, z, yaw, sx, 0.71, sz, 0.4, 0.4, 0.4, [0.35 * flash, 0.3 * flash, 0.22 * flash], 0, this.glow);
    }
    if (fx && !active) this.healFx.delete(e.id);
  }

  /** A flat roof of tiles laid as diamonds over a darker bed, so the gaps read as a crosshatch. */
  lattice(x, z, yaw, ly, W, D, bed, tile) {
    const c = Math.cos(yaw), si = Math.sin(yaw), g = this.H.at(x, z);
    this.solid.push('box', x, g + ly, z, W, 0.04, D, bed[0], bed[1], bed[2], 1, 0, yaw, 0, 0);
    const nx = Math.max(1, Math.round(W / 0.4)), nz = Math.max(1, Math.round(D / 0.4)), sx = W / nx, sz = D / nz;
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const lx = -W / 2 + sx * (i + 0.5), lz = -D / 2 + sz * (j + 0.5);
      this.solid.push('box', x + lx * c + lz * si, g + ly + 0.035, z - lx * si + lz * c, sx * 0.62, 0.035, sz * 0.62, tile[0], tile[1], tile[2], 1, 0, yaw + Math.PI / 4, 0, 0);
    }
  }

  /**
   * A cottage in the home village: white walls, a pale striped gable roof
   * (colour varies by house), a brown door, framed windows and a sign post.
   */
  drawHouse(P, x, z, yaw, i) {
    const W = 2.5, D = 1.9, H = 1.25, f = -D / 2;
    const roofs = [[0.62, 0.66, 0.84], [0.84, 0.5, 0.42], [0.56, 0.74, 0.56], [0.74, 0.64, 0.84]];
    const roof = roofs[i % roofs.length], line = roof.map((v) => v * 1.18), dark = roof.map((v) => v * 0.6);
    const wall = [0.95, 0.93, 0.86], trim = [0.58, 0.44, 0.3], glass = [0.42, 0.62, 0.78], door = [0.62, 0.34, 0.18];
    P('box', x, z, yaw, 0, 0.05, 0, W + 0.25, 0.1, D + 0.25, [0.62, 0.6, 0.55]);
    P('box', x, z, yaw, 0, 0.1 + H / 2, 0, W, H, D, wall);
    P('box', x, z, yaw, 0, 0.16, f - 0.01, W, 0.12, 0.03, [0.78, 0.74, 0.66]);
    // Door with a step, and a window either side with a flower box under the left one.
    P('box', x, z, yaw, 0.35, 0.1 + 0.4, f - 0.02, 0.48, 0.8, 0.05, door);
    P('box', x, z, yaw, 0.35, 0.1 + 0.4, f - 0.04, 0.06, 0.7, 0.03, door.map((v) => v * 0.7));
    P('box', x, z, yaw, 0.35, 0.05, f - 0.2, 0.62, 0.1, 0.3, [0.7, 0.68, 0.62]);
    for (const wx of [-0.65, 1.0]) {
      P('box', x, z, yaw, wx, 0.82, f - 0.02, 0.5, 0.42, 0.05, trim);
      P('box', x, z, yaw, wx, 0.82, f - 0.04, 0.4, 0.32, 0.04, glass, 0.15);
      P('box', x, z, yaw, wx, 0.82, f - 0.06, 0.4, 0.04, 0.03, trim);
      P('box', x, z, yaw, wx, 0.82, f - 0.06, 0.04, 0.32, 0.03, trim);
    }
    P('box', x, z, yaw, -0.65, 0.55, f - 0.1, 0.52, 0.1, 0.14, trim);
    for (let k = 0; k < 3; k++) P('ball', x, z, yaw, -0.82 + k * 0.17, 0.64, f - 0.1, 0.12, 0.12, 0.12, [[1, 0.5, 0.6], [1, 0.85, 0.35], [0.95, 0.95, 0.95]][k]);
    // Gable roof, ridge running left-right, eaves overhanging; pale stripes along the slope.
    const ang = 0.55, half = D / 2 + 0.25, rise = half * Math.tan(ang), slope = half / Math.cos(ang), top = 0.1 + H;
    for (const sgn of [-1, 1]) {
      P('box', x, z, yaw, 0, top + rise / 2 + 0.05, sgn * half / 2, W + 0.4, 0.1, slope, roof, 0, this.solid, -sgn * ang, 0);
      for (let k = 1; k <= 3; k++) {
        const t = k / 4, ly = top + 0.05 + rise * (1 - t) + 0.06, lz = sgn * half * t;
        P('box', x, z, yaw, 0, ly, lz, W + 0.42, 0.03, 0.05, line, 0, this.solid, -sgn * ang, 0);
      }
    }
    P('box', x, z, yaw, 0, top + rise + 0.07, 0, W + 0.46, 0.08, 0.14, dark);
    for (const sx of [-1, 1]) P('pyr', x, z, yaw + Math.PI / 2, 0, top + rise / 2, sx * W / 2, D, rise, 0.04, wall, 0, this.solid);
    // Chimney and a blank wooden sign by the path.
    P('box', x, z, yaw, -0.8, top + rise * 0.8, 0.35, 0.24, 0.6, 0.24, [0.7, 0.42, 0.32]);
    P('box', x, z, yaw, -1.55, 0.3, f - 0.45, 0.06, 0.6, 0.06, trim);
    P('box', x, z, yaw, -1.55, 0.55, f - 0.47, 0.5, 0.3, 0.05, [0.86, 0.72, 0.46]);
  }

  /**
   * A tall building in the enemy city: three storeys of pale brick with rows
   * of white-framed windows, a grey crosshatch roof inside a parapet, and a
   * door under an awning.
   */
  drawCityBlock(P, x, z, yaw, i) {
    const W = 2.6, D = 2.0, H = 3.1, f = -D / 2, floors = 3;
    const brick = [0.93, 0.82, 0.56], course = [0.8, 0.64, 0.4], frame = [0.98, 0.97, 0.93], glass = [0.22, 0.28, 0.36];
    const accent = [[0.94, 0.5, 0.2], [0.3, 0.55, 0.8], [0.8, 0.3, 0.34], [0.36, 0.66, 0.5]][i % 4];
    P('box', x, z, yaw, 0, 0.05, 0, W + 0.3, 0.1, D + 0.3, [0.62, 0.6, 0.56]);
    P('box', x, z, yaw, 0, 0.1 + H / 2, 0, W, H, D, brick);
    const fh = H / floors;
    for (let fl = 0; fl < floors; fl++) {
      const y0 = 0.1 + fl * fh;
      // A string course between floors, and brick courses on the front.
      if (fl) P('box', x, z, yaw, 0, y0, 0, W + 0.06, 0.07, D + 0.06, course);
      for (let k = 1; k < 4; k++) P('box', x, z, yaw, 0, y0 + k * fh / 4, f - 0.01, W, 0.02, 0.02, course);
      for (let wn = 0; wn < 5; wn++) {
        const wx = -1.0 + wn * 0.5;
        if (fl === 0 && (wn === 1 || wn === 2)) continue; // the door goes here
        P('box', x, z, yaw, wx, y0 + fh * 0.55, f - 0.02, 0.36, 0.48, 0.04, frame);
        P('box', x, z, yaw, wx, y0 + fh * 0.55, f - 0.04, 0.26, 0.38, 0.03, glass, 0.12);
        P('box', x, z, yaw, wx, y0 + fh * 0.55, f - 0.05, 0.26, 0.04, 0.02, frame);
      }
      for (const sx of [-1, 1]) for (let wn = 0; wn < 3; wn++) {
        P('box', x, z, yaw, sx * (W / 2 + 0.01), y0 + fh * 0.55, -0.6 + wn * 0.6, 0.04, 0.48, 0.36, frame);
        P('box', x, z, yaw, sx * (W / 2 + 0.03), y0 + fh * 0.55, -0.6 + wn * 0.6, 0.03, 0.38, 0.26, glass, 0.12);
      }
    }
    // Door, awning and a blank shop sign above it.
    P('box', x, z, yaw, -0.25, 0.1 + 0.42, f - 0.03, 0.56, 0.84, 0.05, [0.48, 0.3, 0.16]);
    P('box', x, z, yaw, -0.25, 0.1 + 0.42, f - 0.05, 0.04, 0.76, 0.03, [0.3, 0.18, 0.1]);
    P('box', x, z, yaw, -0.25, 0.98, f - 0.2, 0.9, 0.06, 0.4, accent, 0, this.solid, 0.25, 0);
    P('box', x, z, yaw, -0.25, 1.2, f - 0.03, 0.9, 0.2, 0.04, frame);
    P('box', x, z, yaw, -0.25, 1.2, f - 0.05, 0.7, 0.06, 0.02, accent);
    // Parapet and crosshatch roof.
    const top = 0.1 + H;
    P('box', x, z, yaw, 0, top + 0.08, 0, W + 0.14, 0.16, D + 0.14, [0.86, 0.84, 0.78]);
    this.lattice(x, z, yaw, top + 0.18, W - 0.12, D - 0.12, [0.36, 0.38, 0.42], [0.6, 0.62, 0.67]);
    P('box', x, z, yaw, 0.7, top + 0.45, 0.4, 0.5, 0.5, 0.5, [0.7, 0.7, 0.7]);
  }

  /**
   * The Grove Gym as a six-storey pagoda in a gold and cream palette: a
   * checkered plinth, storeys with dotted lattice panels and dark corner posts,
   * stepped, striped eaves on every storey and a spire of stacked diamonds.
   */
  drawPagoda(P, x, z, yaw, el, open) {
    const gold = [0.86, 0.66, 0.3], deep = [0.6, 0.42, 0.18], line = [0.28, 0.22, 0.14], cream = [0.96, 0.94, 0.68], dot = [0.82, 0.58, 0.24];
    // Plinth: two steps with a checker band on the front.
    P('box', x, z, yaw, 0, 0.12, 0, 4.0, 0.24, 4.0, deep);
    P('box', x, z, yaw, 0, 0.34, 0, 3.6, 0.2, 3.6, gold);
    for (let k = 0; k < 12; k++) P('box', x, z, yaw, -1.65 + k * 0.3, 0.34, -1.81, 0.15, 0.1, 0.02, line);
    for (let k = 0; k < 12; k++) P('box', x, z, yaw, -1.5 + k * 0.3, 0.29, -1.81, 0.15, 0.1, 0.02, line);
    const storeys = 6, sh = 0.95;
    let y = 0.44;
    for (let i = 0; i < storeys; i++) {
      const w = 2.9 - i * 0.24, h = i === 0 ? 1.15 : sh, f = -w / 2;
      P('box', x, z, yaw, 0, y + h / 2, 0, w, h, w, cream, 0.35);
      // Corner posts and a rail under the eaves.
      for (const [cx, cz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) P('box', x, z, yaw, cx * w / 2, y + h / 2, cz * w / 2, 0.12, h, 0.12, line);
      P('box', x, z, yaw, 0, y + h - 0.05, 0, w + 0.06, 0.08, w + 0.06, deep);
      // Dotted lattice panel (a zigzag of dots) on the front and sides.
      const n = Math.max(4, Math.round(w / 0.32)), py = y + (i === 0 ? h * 0.62 : h * 0.45);
      for (let k = 0; k < n; k++) {
        const t = -w / 2 + 0.2 + (k + 0.5) * ((w - 0.4) / n), dy = k % 2 ? 0.09 : -0.09;
        P('box', x, z, yaw, t, py + dy, f - 0.01, 0.09, 0.09, 0.02, dot, 0.3);
        P('box', x, z, yaw, -w / 2 - 0.01, py + dy, t, 0.02, 0.07, 0.07, dot, 0.3);
        P('box', x, z, yaw, w / 2 + 0.01, py + dy, t, 0.02, 0.07, 0.07, dot, 0.3);
      }
      y += h;
      // Stepped eaves: wide at the bottom, striped light and dark.
      for (let k = 0; k < 4; k++) {
        const rw = w + 0.62 - k * 0.16, rh = 0.07;
        P('box', x, z, yaw, 0, y + k * rh + rh / 2, 0, rw, rh, rw, k % 2 ? line : gold);
      }
      y += 4 * 0.07;
    }
    // Spire: a post with stacked diamonds.
    P('box', x, z, yaw, 0, y + 0.1, 0, 0.7, 0.2, 0.7, gold);
    P('cyl', x, z, yaw, 0, y + 0.6, 0, 0.07, 1.0, 0.07, deep);
    for (let k = 0; k < 4; k++) {
      const sz = 0.32 - k * 0.05, cy = y + 0.45 + k * 0.32;
      P('pyr', x, z, yaw, 0, cy, 0, sz, sz * 0.8, sz, [0.95, 0.86, 0.3], 0.15);
      P('pyr', x, z, yaw, 0, cy, 0, sz, -sz * 0.8, sz, [0.95, 0.86, 0.3], 0.15);
    }
    // Double door on the ground storey, with the element emblem above it.
    P('box', x, z, yaw, 0, 0.44 + 0.38, -1.52, 0.8, 0.76, 0.05, line);
    for (const dx of [-0.18, 0.18]) P('box', x, z, yaw, dx, 0.44 + 0.36, -1.55, 0.3, 0.66, 0.03, deep);
    P('ball', x, z, yaw, 0, 1.42, -1.53, 0.36, 0.36, 0.12, el, open ? 0.9 : 0.1);
    if (open) P('ball', x, z, yaw, 0, 1.42, -1.7, 1.0, 1.0, 1.0, el.map((v) => v * 0.25), 0, this.glow);
  }

  drawProjectiles(s, alpha, now) {
    for (const p of s.projs) {
      const px = p.px ?? p.x, py = p.py ?? p.y;
      const x = (px + (p.x - px) * alpha) / T, z = (py + (p.y - py) * alpha) / T;
      const g = this.gy(x, z);
      if (p.k === 'orb') {
        const t = s.byId.get(p.tgt);
        const d = t ? Math.hypot(t.x - p.x, t.y - p.y) / T : 0;
        this.sprites.add(this.frames['orb' + p.it], x, g + 0.4 + Math.min(1.6, d * 0.3), z, CRIT_SCALE * 1.3, { emissive: 0.3 });
        continue;
      }
      const col = p.k === 'tshot' ? TEAM_RGB[p.team] : EL_RGB[p.el ?? 0];
      if (p.k === 'line') {
        const dx = p.dx / 1024, dz = p.dy / 1024, yaw = Math.atan2(dx, dz), w = (p.width / T) * 1.6;
        this.glow.push('ball', x, g + 0.5, z, w, w * 0.7, w * 2.2, col[0], col[1], col[2], 1, 0, yaw, 0, 1);
        for (let i = 1; i <= 4; i++) { const r = w * 0.8 * (1 - i / 5); this.glow.push('ball', x - dx * i * 0.3, g + 0.5, z - dz * i * 0.3, r, r, r, col[0] * 0.7, col[1] * 0.7, col[2] * 0.7, 1, 0, 0, 0, 1); }
        continue;
      }
      const size = p.k === 'tshot' ? 0.32 : p.k === 'bolt' ? 0.28 : 0.15, y = g + (p.k === 'tshot' ? 2.4 : 0.55);
      this.glow.push('ball', x, y, z, size, size, size, col[0], col[1], col[2], 1, now * 3, now * 2, 0, 1);
      this.glow.push('ball', x, y, z, size * 2, size * 2, size * 2, col[0] * 0.35, col[1] * 0.35, col[2] * 0.35, 1, 0, 0, 0, 1);
    }
  }

  drawZones(s, now) {
    for (const zn of s.zones) {
      const mv = MOVES[zn.mv], col = mv ? EL_RGB[mv.el] : [1, 0.5, 0.2], r = (zn.r / T) * 2;
      const x = zn.x / T, y = zn.y / T, g = this.H.at(x, y);
      const total = Math.max(1, mv ? mv.delayT : 10), k = 1 - Math.max(0, zn.at - s.tick) / total;
      this.glow.push('cyl', x, g + 0.06, y, r, 0.02, r, col[0] * 0.3, col[1] * 0.3, col[2] * 0.3, 1, 0, 0, 0, 1);
      const kr = r * Math.max(0.1, Math.min(1, k));
      this.glow.push('cyl', x, g + 0.07, y, kr, 0.02, kr, col[0] * 0.5, col[1] * 0.5, col[2] * 0.5, 1, 0, 0, 0, 1);
      this.glow.push('ring', x, g + 0.08, y, r, 1, r, col[0], col[1], col[2], 1, 0, now, 0, 1);
    }
  }

  drawRings(s, o, now) {
    const { fog, alpha } = o;
    const me = s.byId.get(o.me);
    for (const e of s.ents) {
      if (!e.alive || !e.on || (e.kind !== K_TAMER && e.kind !== K_CRIT)) continue;
      if (e.team !== fog.team && fog.team >= 0 && !fog.sees(e.x, e.y)) continue;
      const x = (e.px + (e.x - e.px) * alpha) / T, z = (e.py + (e.y - e.py) * alpha) / T, g = this.gy(x, z) + 0.05;
      const r = (e.radius / T) * 2.4 + 0.15;
      if (e.kind === K_TAMER || e.role === R_PARTY) {
        const c = TEAM_RGB[e.team], mine = me && (e.id === me.id || e.owner === me.id), k = mine ? 0.8 : 0.28;
        this.glow.push('ring', x, g, z, r, 1, r, c[0] * k, c[1] * k, c[2] * k, 1, 0, 0, 0, 1);
      } else if (e.role === R_GYM) {
        this.glow.push('ring', x, g, z, r, 1, r, 0.5, 0.4, 0.1, 1, 0, 0, 0, 1);
      } else if (e.role === R_WILD && e.rarity >= 2) {
        const c = e.rarity === 3 ? [1, 0.8, 0.25] : [0.35, 0.7, 1];
        const k = 0.35 + 0.15 * Math.sin(now * 4);
        this.glow.push('ring', x, g, z, r, 1, r, c[0] * k, c[1] * k, c[2] * k, 1, 0, 0, 0, 1);
      }
    }
    for (const id of o.sel) {
      const e = s.byId.get(id);
      if (!e || !e.on) continue;
      const x = (e.px + (e.x - e.px) * alpha) / T, z = (e.py + (e.y - e.py) * alpha) / T, r = (e.radius / T) * 2.4 + 0.45;
      this.glow.push('ring', x, this.gy(x, z) + 0.06, z, r, 1, r, 0.7, 0.6, 0.15, 1, 0, 0, 0, 1);
    }
    const hv = o.hover && s.byId.get(o.hover);
    if (hv && hv.on) { const r = (hv.radius / T) * 2.4 + 0.35; this.glow.push('ring', hv.x / T, this.gy(hv.x / T, hv.y / T) + 0.06, hv.y / T, r, 1, r, 0.4, 0.4, 0.4, 1, 0, 0, 0, 1); }
    if (o.range) { const rr = o.range; this.glow.push('ring', rr.x, this.gy(rr.x, rr.y) + 0.04, rr.y, rr.r * 2, 1, rr.r * 2, 0.15, 0.25, 0.4, 1, 0, 0, 0, 1); }
    if (o.targeting) { const t = o.targeting, c = t.color; this.glow.push('ring', t.x, this.gy(t.x, t.y) + 0.08, t.y, t.r * 2, 1, t.r * 2, c[0] * 0.6, c[1] * 0.6, c[2] * 0.6, 1, 0, 0, 0, 1); }
    if (o.aimLine) {
      const a = o.aimLine, c = a.color, n = Math.max(1, Math.round(a.len / 0.4)), yaw = Math.atan2(a.dx, a.dz);
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n, x = a.x + a.dx * a.len * t, z = a.z + a.dz * a.len * t;
        const k = i === n - 1 ? 0.45 : 0.16 + 0.06 * Math.sin(this.fxTime * 8 - i * 0.7);
        this.glow.push('box', x, this.H.at(x, z) + 0.07, z, a.width * 2, 0.02, (a.len / n) * 0.92, c[0] * k, c[1] * k, c[2] * k, 1, 0, yaw, 0, 1);
      }
    }
    // Enemy tower range when our tamer is close.
    if (me && me.on) for (const e of s.ents) {
      if (!e.alive || (e.kind !== K_ACADEMY && e.kind !== K_BEACON) || e.team === me.team) continue;
      if (Math.hypot(e.x - me.x, e.y - me.y) > ACADEMY.range * T + 3 * T) continue;
      const r = ACADEMY.range * 2 + 0.6, hot = e.tgt === me.id;
      this.glow.push('ring', e.x / T, this.H.at(e.x / T, e.y / T) + 0.05, e.y / T, r, 1, r, hot ? 0.6 : 0.3, 0.1, 0.1, 1, 0, 0, 0, 1);
    }
  }

  drawFx(dt) {
    const keep = [];
    for (const p of this.fx) {
      p.t += dt;
      if (p.t >= p.life) continue;
      const k = 1 - p.t / p.life;
      if (p.ring) {
        const r = p.r * 2 * (0.3 + 0.7 * (1 - k));
        this.glow.push('ring', p.x, this.gy(p.x, p.z) + 0.1, p.z, r, 1, r, p.col[0] * k, p.col[1] * k, p.col[2] * k, 1, 0, 0, 0, 1);
        keep.push(p);
        continue;
      }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.vy -= 3 * dt;
      if (p.y < p.floor) { p.y = p.floor; p.vy *= -0.3; }
      const sz = p.size * k;
      this.glow.push('ball', p.x, p.y, p.z, sz, sz, sz, p.col[0] * k, p.col[1] * k, p.col[2] * k, 1, 0, 0, 0, 1);
      keep.push(p);
    }
    this.fx = keep;
  }
}

/** Sprite height in world units for HUD placement. */
/** Facing from a towards b: away from the camera (up the screen), and to the screen right. */
function facesAway(ax, ay, bx, by, was) { const f = (bx - ax) * FWD[0] + (by - ay) * FWD[1]; return Math.abs(f) > 2 ? f > 0 : was; }
function facesRight(ax, ay, bx, by, was) { const r = (bx - ax) * RIGHT[0] + (by - ay) * RIGHT[1]; return Math.abs(r) > 2 ? r > 0 : was; }

export function spriteHeight(scene, e) {
  if (e.kind === K_TAMER || e.kind === K_TRAINER) return 24 * personScale(e.look);
  if (e.kind === K_CRIT) { const f = scene.frames['c' + e.species]; return f.h * CRIT_SCALE * (e.rarity >= 3 ? 1.1 : 1) * 0.85; }
  if (e.kind === K_ACADEMY) return 3.4;
  if (e.kind === K_BEACON) return 3.6;
  return 2.4;
}
export { SPECIES, NEUTRAL };
