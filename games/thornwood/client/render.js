// Thornwood renderer: an orthographic isometric camera over a low-poly
// forest. Terrain is a faceted height field (terrain.js: the river runs in a
// sunken bed under translucent water, the forest rolls into hills); trees and
// bushes are instanced; characters are part rigs from models.js; the sun casts
// shadow-mapped shadows; fog of war is a dark translucent grid on top.
import { Mesh, MeshBuilder, Camera } from '../lib/slop/index.js';
import { T, MAP, HEROES, CREEPS, NEUTRALS, TEAM_COLORS, TOWER } from './defs.js';
import { buildMap, cellNoise, C_RIVER, C_CLEARING, B_TREE } from './map.js';
import { Heights, terrainData, MARGIN, WATER } from './terrain.js';
import { K_HERO, K_CREEP, K_NEUTRAL, K_TOWER, K_CORE, K_FOUNTAIN } from './sim.js';
import { PartBatch, makeModels } from './models.js';

const N = MAP;
const hex = (c) => { const n = parseInt(c.slice(1, 7), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
export const TEAM_RGB = TEAM_COLORS.map(hex);

// --- camera -----------------------------------------------------------------------------------------

/** Isometric view: follows a point, rotated so the player's base is at the bottom. */
export class View {
  constructor() {
    this.cam = new Camera();
    this.cam.near = 0.1; this.cam.far = 200;
    this.x = 12; this.z = 84;     // look-at point, world units (tiles)
    this.zoom = 8.5;              // ortho half-height in tiles
    this.team = 0;
    this.pitch = 48 * Math.PI / 180;
    this.w = 1; this.h = 1;
    /** Ground height at (x, z), for picking; set by the scene. @type {(x: number, z: number) => number} */
    this.heightAt = () => 0;
  }
  /** Horizontal forward direction (towards the enemy) in world xz. */
  get fwd() { return this.team === 0 ? [Math.SQRT1_2, -Math.SQRT1_2] : [-Math.SQRT1_2, Math.SQRT1_2]; }
  update(w, h) {
    this.w = w; this.h = h;
    const [fx, fz] = this.fwd, D = 60, c = Math.cos(this.pitch), s = Math.sin(this.pitch);
    this.cam.ortho = this.zoom;
    this.cam.target = [this.x, 0, this.z];
    this.cam.position = [this.x - fx * c * D, s * D, this.z - fz * c * D];
    this.cam.update(w / h);
  }
  /** Screen pixel → ground point (world tiles) or null. */
  ground(px, py) {
    const r = this.cam.ray((px / this.w) * 2 - 1, 1 - (py / this.h) * 2);
    if (Math.abs(r.dir[1]) < 1e-5) return null;
    // Intersect the height field: start on the y = 0 plane and settle onto the
    // terrain (gentle slopes under a steep view converge in a few steps).
    let t = -r.origin[1] / r.dir[1], x = 0, z = 0;
    for (let i = 0; i < 6; i++) {
      x = r.origin[0] + r.dir[0] * t; z = r.origin[2] + r.dir[2] * t;
      t = (this.heightAt(x, z) - r.origin[1]) / r.dir[1];
    }
    return [r.origin[0] + r.dir[0] * t, r.origin[2] + r.dir[2] * t];
  }
  /** World point on the ground (+ height above it) → screen pixels. */
  screenAt(x, h, z) { return this.screen(x, this.heightAt(x, z) + h, z); }
  /** World point → screen pixels. */
  screen(x, y, z) {
    const p = this.cam.project(x, y, z);
    return [(p[0] + 1) / 2 * this.w, (1 - p[1]) / 2 * this.h];
  }
  /** Move the camera by screen-space pixels (drag: pass the negated mouse delta). */
  pan(dx, dy) {
    const [fx, fz] = this.fwd, k = (2 * this.zoom) / this.h, sp = Math.sin(this.pitch);
    const rx = -fz, rz = fx; // screen right on the ground
    this.x += (rx * dx - fx * dy / sp) * k;
    this.z += (rz * dx - fz * dy / sp) * k;
  }
  clamp() { this.x = Math.max(4, Math.min(N - 4, this.x)); this.z = Math.max(4, Math.min(N - 4, this.z)); }
}

// --- fog of war -----------------------------------------------------------------------------------

/** Team vision on the tile grid. */
export class Fog {
  constructor() { this.vis = new Uint8Array(N * N); this.team = -1; }
  update(s, team) {
    this.team = team;
    this.vis.fill(0);
    if (team < 0) { this.vis.fill(1); return; }
    for (const e of s.ents) {
      if (!e.alive || e.team !== team) continue;
      const r = e.kind === K_HERO ? 9 : e.kind === K_CREEP ? 6 : e.kind === K_FOUNTAIN ? 11 : 9;
      const cx = e.x / T, cy = e.y / T;
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(N - 1, Math.ceil(cy + r)); y++) {
        for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(N - 1, Math.ceil(cx + r)); x++) {
          const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
          if (dx * dx + dy * dy <= r * r) this.vis[y * N + x] = 1;
        }
      }
    }
  }
  /** Is the sim point visible? */
  sees(x, y) {
    const cx = Math.floor(x / T), cy = Math.floor(y / T);
    return cx >= 0 && cy >= 0 && cx < N && cy < N && this.vis[cy * N + cx] === 1;
  }
}

// --- static world meshes ---------------------------------------------------------------------------

function buildFogMesh(gl, H) {
  const positions = [], normals = [], colors = [], indices = [];
  for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) {
    positions.push(x, Math.max(WATER, H.vertex(x, y)) + 0.05, y); normals.push(0, 1, 0); colors.push(0.02, 0.03, 0.06, 0);
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const a = y * (N + 1) + x, b = a + 1, c = a + N + 1, d = c + 1;
    indices.push(a, c, b, b, c, d);
  }
  const m = new Mesh(gl, { positions, normals, colors, indices, dynamic: true });
  m.fogColors = new Float32Array(colors);
  return m;
}

/** Radial shape into a MeshBuilder (cone when rTop = 0). */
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
  // Faceted bush ball: an octahedron, squashed.
  const v = [[r, 0, 0], [-r, 0, 0], [0, r * 0.8, 0], [0, -r * 0.5, 0], [0, 0, r], [0, 0, -r]].map((p) => [x + p[0], y + p[1], z + p[2]]);
  const f = [[0, 2, 4], [4, 2, 1], [1, 2, 5], [5, 2, 0], [4, 3, 0], [1, 3, 4], [5, 3, 1], [0, 3, 5]];
  for (const [a, b, c] of f) mb.tri(v[a], v[b], v[c], color);
}

function buildTreeMeshes(gl) {
  const pine = new MeshBuilder();
  radial(pine, 0, 0, 0, 5, 0.12, 0.09, 0.6, '#5a3d24');
  radial(pine, 0, 0.45, 0, 7, 0.75, 0, 1.1, '#2f6b35', 0.2);
  radial(pine, 0, 0.95, 0, 7, 0.58, 0, 0.95, '#37793c', 0.6);
  radial(pine, 0, 1.4, 0, 7, 0.4, 0, 0.8, '#3f8744', 0.1);
  const tall = new MeshBuilder();
  radial(tall, 0, 0, 0, 5, 0.12, 0.09, 0.8, '#5a3d24');
  radial(tall, 0, 0.6, 0, 6, 0.6, 0, 1.2, '#24573a', 0.3);
  radial(tall, 0, 1.2, 0, 6, 0.48, 0, 1.1, '#2b6643', 0.8);
  radial(tall, 0, 1.75, 0, 6, 0.34, 0, 0.95, '#33744a', 0.2);
  const oak = new MeshBuilder();
  radial(oak, 0, 0, 0, 5, 0.16, 0.11, 0.9, '#6b4a2a');
  blob(oak, 0, 1.25, 0, 0.75, '#4f8f3a');
  blob(oak, 0.35, 1.05, 0.2, 0.5, '#5a9c40');
  blob(oak, -0.3, 1.1, -0.25, 0.5, '#46803a');
  blob(oak, 0, 1.65, 0, 0.45, '#63a646');
  const bush = new MeshBuilder();
  blob(bush, 0, 0.18, 0, 0.32, '#4a8a3a'); blob(bush, 0.2, 0.14, 0.1, 0.22, '#55963e'); blob(bush, -0.16, 0.13, -0.1, 0.2, '#3f7a34');
  const flower = new MeshBuilder();
  for (let i = 0; i < 4; i++) { const a = i * 1.7; blob(flower, Math.cos(a) * 0.18, 0.05, Math.sin(a) * 0.18, 0.06, ['#ffd166', '#ff8fab', '#ffffff', '#c77dff'][i]); }
  const rock = new MeshBuilder();
  blob(rock, 0, 0.1, 0, 0.3, '#8d9188'); blob(rock, 0.22, 0.06, 0.12, 0.16, '#7d8178');
  const shroom = new MeshBuilder();
  radial(shroom, 0, 0, 0, 5, 0.04, 0.04, 0.12, '#efe6d2'); radial(shroom, 0, 0.1, 0, 6, 0.12, 0, 0.08, '#d94a3a');
  return { pine: pine.build(gl), tall: tall.build(gl), oak: oak.build(gl), bush: bush.build(gl), flower: flower.build(gl), rock: rock.build(gl), shroom: shroom.build(gl) };
}

/** Per-cell decoration list: trees on blocked cells, bushes/flowers/rocks on open grass. */
function buildDecor(map, H) {
  const items = [];
  const M = MARGIN; // forest beyond the playable edge
  for (let y = -M; y < N + M; y++) for (let x = -M; x < N + M; x++) {
    const inside = x >= 0 && y >= 0 && x < N && y < N;
    const i = inside ? y * N + x : -1, n = cellNoise(x, y, 77), n2 = cellNoise(x, y, 91), n3 = cellNoise(x, y, 13);
    const jx = (n2 - 0.5) * 0.5, jy = (n3 - 0.5) * 0.5;
    if (!inside) {
      if (n3 > 0.15) items.push({ kind: n < 0.45 ? 'pine' : n < 0.75 ? 'tall' : 'oak', x: x + 0.5 + jx, y: y + 0.5 + jy, s: 0.9 + n2 * 0.6, r: n3 * 6.28, tint: 0.7 + n * 0.25, cell: -1 });
      continue;
    }
    if (map.blocked[i] === B_TREE) {
      const kind = n < 0.45 ? 'pine' : n < 0.75 ? 'tall' : 'oak';
      items.push({ kind, x: x + 0.5 + jx, y: y + 0.5 + jy, s: 0.85 + n2 * 0.5, r: n3 * 6.28, tint: 0.85 + n * 0.3, cell: i });
    } else if (map.blocked[i] === 0 && (map.kind[i] === 0 || map.kind[i] === C_CLEARING)) {
      if (n > 0.86) items.push({ kind: 'bush', x: x + 0.5 + jx, y: y + 0.5 + jy, s: 0.8 + n2 * 0.6, r: n3 * 6.28, tint: 1, cell: i });
      else if (n > 0.8) items.push({ kind: 'flower', x: x + 0.5 + jx, y: y + 0.5 + jy, s: 1, r: n3 * 6.28, tint: 1, cell: i });
      else if (n > 0.77) items.push({ kind: 'rock', x: x + 0.5 + jx, y: y + 0.5 + jy, s: 0.7 + n2 * 0.6, r: n3 * 6.28, tint: 1, cell: i });
      else if (n > 0.75) items.push({ kind: 'shroom', x: x + 0.5 + jx, y: y + 0.5 + jy, s: 1 + n2, r: n3 * 6.28, tint: 1, cell: i });
    }
  }
  for (const d of items) d.h = H.at(d.x, d.y) - 0.05;
  return items;
}

// --- the scene --------------------------------------------------------------------------------------

/**
 * Everything 3D: owns meshes, models and effects; draw(s, view, opts) renders a frame.
 */
export class Scene {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl;
    this.map = buildMap();
    this.H = new Heights(this.map);
    this.terrain = new Mesh(gl, terrainData(this.H));
    {
      // Water surface over the sunken river cells (and their banks).
      const wb = new MeshBuilder(), c = '#3f9cc4';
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
    // Forest floor beyond the terrain: four quads framing it.
    const sk = new MeshBuilder(), E = 80, c = '#24401f', a = -MARGIN, b = N + MARGIN;
    sk.quad([a - E, 0, a - E], [a - E, 0, b + E], [a, 0, b + E], [a, 0, a - E], c);
    sk.quad([b, 0, a - E], [b, 0, b + E], [b + E, 0, b + E], [b + E, 0, a - E], c);
    sk.quad([a, 0, a - E], [a, 0, a], [b, 0, a], [b, 0, a - E], c);
    sk.quad([a, 0, b], [a, 0, b + E], [b, 0, b + E], [b, 0, b], c);
    this.skirt = sk.build(gl);
    this.fogMesh = buildFogMesh(gl, this.H);
    this.trees = buildTreeMeshes(gl);
    this.decor = buildDecor(this.map, this.H);
    this.decorCount = {};
    this.treeData = {};
    for (const k of Object.keys(this.trees)) this.treeData[k] = new Float32Array(16 * 4096);
    this.solid = new PartBatch(gl);
    this.glow = new PartBatch(gl);
    this.models = makeModels();
    this.anim = new Map();   // ent id -> {yaw, walk, lastX, lastY}
    this.corpses = [];       // dying units, from 'die' events
    this.fx = [];            // particles
    this.texts = [];         // floating numbers
    this.fogAt = -1;
    this.sleepy = new Set(); // ids put to sleep by a Dream Seed (drawn with z's instead of stars)
  }

  /** Feed sim events (once per tick) for corpses and effects. */
  events(s, evs, fog, now) {
    for (const e of evs) {
      switch (e.k) {
        case 'die': {
          if (e.kind === K_FOUNTAIN) break;
          const a = this.anim.get(e.id);
          this.corpses.push({ kind: e.kind, type: e.type, team: e.team, x: e.x, y: e.y, yaw: a ? a.yaw : 0, t0: now, id: e.id });
          this.burst(e.x / T, 0.5, e.y / T, e.kind >= K_TOWER ? 40 : 10, e.kind >= K_TOWER ? [0.8, 0.7, 0.6] : [0.9, 0.2, 0.2], e.kind >= K_TOWER ? 0.25 : 0.1, e.kind >= K_TOWER ? 6 : 3);
          break;
        }
        case 'cast': {
          const col = CAST_COLORS[e.hero] || [1, 1, 1];
          this.burst(e.x / T, 0.6, e.y / T, 14, col, 0.08, 3);
          break;
        }
        case 'blink': this.burst(e.x0 / T, 0.5, e.y0 / T, 18, [0.75, 0.6, 1], 0.08, 4); this.burst(e.x / T, 0.5, e.y / T, 18, [0.75, 0.6, 1], 0.08, 4); break;
        case 'boom': this.burst(e.x / T, 0.3, e.y / T, 40, CAST_COLORS[e.hero] || [1, 0.6, 0.2], 0.12, (e.r / T) * 3); break;
        case 'hit': if (e.n > 0 && fog.sees(...this.posOf(s, e.id))) this.burst(...this.pos3(s, e.id, 0.6), 3, [1, 0.85, 0.6], 0.05, 1.5); break;
        case 'heal': { const p = this.pos3(s, e.id, 0.8); this.burst(p[0], p[1], p[2], 10, [0.5, 1, 0.5], 0.07, 1.5); break; }
        case 'shot': {
          const col = CAST_COLORS[e.hero] || [1, 1, 1], x = e.x / T, z = e.y / T;
          if (e.effect === 'blast') this.burst(x, 0.4, z, 40, col, 0.12, (e.r / T) * 3);
          else if (e.effect === 'knock') this.burst(x, 0.3, z, 24, [0.62, 0.5, 0.38], 0.12, 3);
          else if (e.effect === 'sleep') { this.burst(x, 1.0, z, 16, col, 0.08, 1.2); this.sleepy.add(e.id); }
          else this.burst(x, 0.6, z, 14, col, 0.08, 2.5);
          break;
        }
        case 'gold': this.texts.push({ x: e.x / T, y: 1.4 + this.gy(e.x / T, e.y / T), z: e.y / T, text: `+${e.n}`, color: '#ffd23f', t0: now, id: e.id }); break;
      }
    }
  }
  posOf(s, id) { const e = s.byId.get(id); return e ? [e.x, e.y] : [-1, -1]; }
  /** Entity position with a height above the ground (for burst()). */
  pos3(s, id, h) { const e = s.byId.get(id); return e ? [e.x / T, h, e.y / T] : [-99, -99, -99]; }
  /** Where something stands at world (x, z): the ground, or wading in the river. */
  gy(x, z) { return this.H.stand(x, z); }

  /** Particles at height y above the ground at (x, z). */
  burst(x, y, z, n, col, size, speed) {
    const floor = this.gy(x, z);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = (0.3 + Math.random()) * speed;
      this.fx.push({ x, y: y + floor, z, floor: floor + 0.05, vx: Math.cos(a) * v, vy: Math.random() * speed * 0.8 + 0.5, vz: Math.sin(a) * v, life: 0.4 + Math.random() * 0.4, t: 0, col, size: size * (0.6 + Math.random() * 0.8) });
    }
    if (this.fx.length > 1500) this.fx.splice(0, this.fx.length - 1500);
  }

  /** Update the fog layer colours from team vision. */
  updateFog(fog) {
    const c = this.fogMesh.fogColors;
    for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) {
      let v = 0;
      for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
        const cx = x + dx, cy = y + dy;
        if (cx >= 0 && cy >= 0 && cx < N && cy < N) v += fog.vis[cy * N + cx];
      }
      c[(y * (N + 1) + x) * 4 + 3] = 0.5 * (1 - v / 4);
    }
    this.fogMesh.updateColors(c);
  }

  /**
   * Render the world.
   * @param {any} s sim state @param {View} view
   * @param {{fog: Fog, alpha: number, tick: number, now: number, dt: number, sel: number, hover: number, myHero: number, spectator?: boolean,
   *   targeting?: {x: number, y: number, r: number, color: number[]}|null, range?: number,
   *   marks?: {x: number, z: number, unit?: boolean}[]|null,
   *   aimLine?: {x: number, z: number, dx: number, dz: number, len: number, width: number, color: number[]}|null}} o
   * @param {import('../lib/slop/index.js').Renderer3D} r3d
   */
  draw(r3d, s, view, o) {
    const { fog, alpha, now } = o;
    const gl = this.gl;
    this.fxTime = now;
    view.heightAt = (x, z) => this.H.at(x, z);
    if (!this.shadowsReady) { r3d.enableShadows({ size: 2048, darkness: 0.55 }); this.shadowsReady = true; }
    // The sun sits behind the camera's left shoulder whichever side we play, so
    // shadows fall to the right and a little away from the viewer.
    const [fx, fz] = view.fwd, rx = -fz, rz = fx;
    const lx = fx * 0.3 + rx * 0.62, lz = fz * 0.3 + rz * 0.62, ll = Math.hypot(lx, 1, lz);
    r3d.light.dir = [lx / ll, -1 / ll, lz / ll];

    // Build this frame's instances.
    const me = s.byId.get(o.myHero);
    this.prepareDecor(view, fog, me && me.alive ? [(me.px + (me.x - me.px) * alpha) / T, (me.py + (me.y - me.py) * alpha) / T] : null);
    this.solid.begin();
    this.glow.begin();
    this.drawEntities(s, view, o);
    this.drawProjectiles(s, alpha, now);
    this.drawZones(s, now);
    this.drawRings(s, o, now);
    this.drawFx(o.dt);
    this.solid.upload();
    this.glow.upload();

    // Shadow pass: everything solid, over the visible ground.
    const aspect = view.w / view.h;
    const R = Math.hypot(view.zoom * aspect, view.zoom / Math.sin(view.pitch)) + 3;
    r3d.beginShadows([view.x, this.H.at(view.x, view.z), view.z], R);
    r3d.draw(this.terrain);
    this.renderDecor(r3d);
    this.solid.render(r3d);
    r3d.endShadows();

    r3d.begin(view.cam, aspect);
    r3d.draw(this.terrain, undefined, {});
    r3d.draw(this.skirt, undefined, { cull: false });
    // Water: a translucent sheet over the sunken river bed, bobbing gently.
    const wm = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, Math.sin(now * 0.8) * 0.012, 0, 1]);
    r3d.draw(this.water, wm, { color: [1, 1, 1, 0.62], transparent: true, emissive: 0.08 });
    this.renderDecor(r3d);
    this.solid.render(r3d);
    // Fog darkening on the ground, then glowing effects over everything.
    r3d.draw(this.fogMesh, undefined, { transparent: true, unlit: true, depthWrite: false });
    this.glow.render(r3d, { additive: true, unlit: true, cull: false });
    r3d.end();
    gl.disable(gl.BLEND);
  }

  prepareDecor(view, fog, focus) {
    // Cull to a generous box around the camera target.
    const R = view.zoom * (view.w / view.h) * 1.6 + 6;
    const [fx, fz] = view.fwd;
    const cnt = {};
    for (const k in this.trees) cnt[k] = 0;
    for (const d of this.decor) {
      if (Math.abs(d.x - view.x) > R || Math.abs(d.y - view.z) > R) continue;
      const lit = d.cell >= 0 && fog.vis[d.cell] ? 1 : 0.55;
      let arr = this.treeData[d.kind];
      const n = cnt[d.kind];
      if ((n + 1) * 16 > arr.length) { const na = new Float32Array(arr.length * 2); na.set(arr); arr = this.treeData[d.kind] = na; }
      const o = n * 16, t = d.tint * lit;
      // Trees standing between the camera and our hero are cut down to stumps.
      let sy = d.s;
      if (focus) {
        const rx = d.x - focus[0], rz = d.y - focus[1];
        const back = -(rx * fx + rz * fz), side = Math.abs(rx * fz - rz * fx);
        if (back > -0.6 && back < 3.2 && side < 1.3) sy = d.s * 0.22;
      }
      arr[o] = d.x; arr[o + 1] = d.h; arr[o + 2] = d.y; arr[o + 3] = 0;
      arr[o + 4] = d.s; arr[o + 5] = sy; arr[o + 6] = d.s; arr[o + 7] = 0;
      arr[o + 8] = t; arr[o + 9] = t; arr[o + 10] = t; arr[o + 11] = 1;
      arr[o + 12] = 0; arr[o + 13] = d.r; arr[o + 14] = 0; arr[o + 15] = 0;
      cnt[d.kind] = n + 1;
    }
    for (const k in this.trees) this.trees[k].setInstances(this.treeData[k], cnt[k]);
  }
  renderDecor(r3d) { for (const k in this.trees) r3d.drawInstanced(this.trees[k], {}); }

  /** Model, scale and pose for an entity. */
  modelFor(kind, type) {
    const M = this.models;
    if (kind === K_HERO) return { m: M.heroes[HEROES[type].look], scale: 1.0, ranged: !HEROES[type].melee };
    if (kind === K_CREEP) return { m: M.creeps[type], scale: 1.0, ranged: !CREEPS[type].melee };
    if (kind === K_NEUTRAL) {
      const d = NEUTRALS[type];
      if (d.model === 'spider') return d.big ? { m: M.neutrals.spiderBig, scale: 1.7 } : { m: M.neutrals.spider, scale: 1.0 };
      if (d.model === 'gnome') return d.caster ? { m: M.neutrals.hexer, scale: 1.1, ranged: true } : { m: M.neutrals.gnome, scale: 1.2 };
      if (d.model === 'shroom') return { m: M.neutrals.shroom, scale: 1.3 };
      return { m: M.neutrals.dragon, scale: 1.5 };
    }
    if (kind === K_TOWER) return { m: M.tower, scale: 1.0 };
    if (kind === K_CORE) return { m: M.core, scale: 1.0 };
    return { m: M.fountain, scale: 1.0 };
  }

  drawEntities(s, view, o) {
    const { fog, alpha, now, tick } = o;
    const seen = new Set();
    for (const e of s.ents) {
      if (!e.alive) continue;
      seen.add(e.id);
      const x = (e.px + (e.x - e.px) * alpha) / T, z = (e.py + (e.y - e.py) * alpha) / T;
      const vis = e.team === fog.team || e.kind >= K_TOWER || fog.sees(e.x, e.y);
      if (!vis) continue;
      if (Math.abs(x - view.x) > view.zoom * 3 + 6 || Math.abs(z - view.z) > view.zoom * 3 + 6) continue;
      let a = this.anim.get(e.id);
      if (!a) { a = { yaw: e.team === 1 ? Math.PI * 0.75 : -Math.PI * 0.25, walk: 0, lx: e.x, ly: e.y, moving: 0 }; this.anim.set(e.id, a); }
      // Facing: towards the attack/cast target, else the movement direction.
      const dx = e.x - e.px, dy = e.y - e.py;
      const moving = dx * dx + dy * dy > 4;
      a.moving = moving ? now : a.moving;
      let want = null;
      const atk = tick - e.atkAt < 14, cast = tick - e.castAt < 10;
      const tg = (atk || cast) && e.tgt ? s.byId.get(e.tgt) : null;
      if (tg) want = Math.atan2(tg.x - e.x, tg.y - e.y);
      else if (moving) want = Math.atan2(dx, dy);
      if (want !== null && e.kind <= K_NEUTRAL) {
        let d = want - a.yaw;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        a.yaw += d * Math.min(1, o.dt * 14);
      }
      const walking = now - a.moving < 0.12;
      if (walking) a.walk += o.dt;
      const { m, scale, ranged } = this.modelFor(e.kind, e.type);
      const p = { anim: 'idle', t: now + e.id * 0.37, k: 0, ranged };
      if (cast && e.kind === K_HERO) { p.anim = 'cast'; p.k = (tick - e.castAt + alpha) / 10; }
      else if (atk) { p.anim = 'attack'; p.k = Math.min(1, (tick - e.atkAt + alpha) / 14); }
      else if (walking) { p.anim = 'walk'; p.t = a.walk; }
      const flash = e.kind <= K_NEUTRAL && s.events.some((ev) => ev.k === 'hit' && ev.id === e.id) ? 0.35 : 0;
      const light = fog.sees(e.x, e.y) || e.team === fog.team ? 1 : 0.6;
      const stunned = e.buffs.some((b) => b.stun);
      const yaw = e.kind === K_TOWER || e.kind === K_CORE || e.kind === K_FOUNTAIN ? 0 : a.yaw;
      const gy = e.kind >= K_TOWER ? this.H.at(x, z) : this.gy(x, z);
      m.draw(this.solid, x, gy, z, yaw, scale, p, { team: TEAM_RGB[e.team] || [0.7, 0.7, 0.7], light, flash });
      if (stunned) {
        const asleep = this.sleepy.has(e.id);
        for (let i = 0; i < 3; i++) {
          const an = now * 4 + i * 2.1;
          if (asleep) { const ph = (now * 0.8 + i / 3) % 1; this.glow.push('box', x + ph * 0.4, gy + 1.2 * scale + ph * 0.8, z, 0.12 * (1 - ph * 0.5), 0.12 * (1 - ph * 0.5), 0.02, 0.7, 0.8, 1, 1, 0, 0, 0.6, 1); }
          else this.glow.push('ball', x + Math.cos(an) * 0.25, gy + 1.25 * scale, z + Math.sin(an) * 0.25, 0.08, 0.08, 0.08, 1, 0.9, 0.3, 1, 0, 0, 0, 1);
        }
      } else this.sleepy.delete(e.id);
      if (e.shield > 0) this.glow.push('ball', x, gy + 0.55, z, 1.1, 1.3, 1.1, 0.2, 0.5, 0.25, 0.35, 0, now, 0, 0.3);
      for (const b of e.buffs) if (b.slow && !b.stun) { this.glow.push('ring', x, gy + 0.05, z, 0.8, 1, 0.8, 0.2, 0.4, 0.9, 0.5, 0, 0, 0, 0.5); break; }
    }
    for (const id of this.anim.keys()) if (!seen.has(id) && !s.byId.has(id)) this.anim.delete(id);
    // Corpses: play the death, then sink.
    this.corpses = this.corpses.filter((c) => now - c.t0 < (c.kind >= K_TOWER ? 1e9 : 2.2));
    for (const c of this.corpses) {
      if (!fog.sees(c.x, c.y) && c.team !== fog.team && c.kind < K_TOWER) continue;
      const { m, scale } = this.modelFor(c.kind, c.type);
      const k = Math.min(1, (now - c.t0) / 1.0);
      const sink = c.kind < K_TOWER ? Math.max(0, now - c.t0 - 1.4) * 0.6 : 0;
      m.draw(this.solid, c.x / T, (c.kind >= K_TOWER ? this.H.at(c.x / T, c.y / T) : this.gy(c.x / T, c.y / T)) - sink, c.y / T, c.kind >= K_TOWER ? 0 : c.yaw, scale, { anim: 'die', t: now, k }, { team: c.kind >= K_TOWER ? [0.35, 0.35, 0.35] : TEAM_RGB[c.team] || [0.7, 0.7, 0.7], light: 0.8 });
    }
  }

  drawProjectiles(s, alpha, now) {
    for (const p of s.projs) {
      const px = p.px ?? p.x, py = p.py ?? p.y;
      const x = (px + (p.x - px) * alpha) / T, z = (py + (p.y - py) * alpha) / T;
      const y = this.gy(x, z) + p.z / T + 0.25;
      let col = [1, 0.9, 0.5], size = 0.14, glow = 1;
      if (p.kind === K_TOWER) { col = TEAM_RGB[p.team]; size = 0.3; }
      else if (p.kind === K_FOUNTAIN) { col = TEAM_RGB[p.team]; size = 0.35; }
      else if (p.kind === K_CREEP) { col = [1, 0.8, 0.3]; size = 0.1; }
      else if (p.kind === K_NEUTRAL) { const d = NEUTRALS[p.type]; col = d.boss ? [0.6, 1, 0.3] : [0.8, 0.5, 1]; size = d.boss ? 0.45 : 0.15; }
      else if (p.kind === K_HERO) {
        col = CAST_COLORS[p.type] || col;
        size = p.spell || p.line ? 0.32 : 0.14;
        if (HEROES[p.type].look === 'archer' && p.attack) {
          // An arrow, pointing where it flies.
          const t = s.byId.get(p.tgt);
          const yaw = t ? Math.atan2(t.x - p.x, t.y - p.y) : 0;
          this.solid.push('box', x, y, z, 0.03, 0.03, 0.5, 0.45, 0.3, 0.15, 1, 0, yaw, 0);
          this.glow.push('ball', x, y, z, 0.1, 0.1, 0.1, 1, 0.9, 0.6, 0.6, 0, 0, 0, 1);
          continue;
        }
        if (p.line) { this.drawShot(s, p, x, y, z, col, now); continue; }
      }
      this.glow.push('ball', x, y, z, size, size, size, col[0] * glow, col[1] * glow, col[2] * glow, 1, now * 3, now * 2, 0, 1);
      this.glow.push('ball', x, y, z, size * 2, size * 2, size * 2, col[0] * 0.4, col[1] * 0.4, col[2] * 0.4, 0.5, 0, 0, 0, 1);
    }
  }

  /** Skill shots: each effect has its own look. */
  drawShot(s, p, x, y, z, col, now) {
    const yaw = Math.atan2(p.dx, p.dy), sx = Math.sin(yaw), sz = Math.cos(yaw);
    const trail = (n, step, r0, k = 1) => {
      for (let i = 1; i <= n; i++) { const r = r0 * (1 - i / (n + 1)); this.glow.push('ball', x - sx * i * step, y, z - sz * i * step, r, r, r, col[0] * k, col[1] * k, col[2] * k, 0.8, 0, 0, 0, 1); }
    };
    switch (p.effect) {
      case 'pierce': // a long arrow
        this.solid.push('box', x, y, z, 0.05, 0.05, 1.0, 0.55, 0.4, 0.22, 1, 0, yaw, 0);
        this.solid.push('cone', x + sx * 0.55, y, z + sz * 0.55, 0.09, 0.2, 0.09, 0.85, 0.85, 0.9, 1, Math.PI / 2, yaw, 0);
        trail(4, 0.28, 0.16);
        break;
      case 'pull': { // a thorned vine reaching back to the warden
        const src = s.byId.get(p.src);
        if (src && src.alive) {
          const ox = src.x / T, oz = src.y / T, d = Math.hypot(x - ox, z - oz), n = Math.max(1, Math.floor(d / 0.3));
          for (let i = 0; i <= n; i++) {
            const t = i / n, vx = ox + (x - ox) * t, vz = oz + (z - oz) * t, w = Math.sin(t * 9 - now * 12) * 0.06;
            this.solid.push('box', vx + sz * w, this.gy(vx, vz) + 0.75 + (y - this.gy(x, z) - 0.75) * t, vz - sx * w, 0.07, 0.07, 0.34, 0.25, 0.5, 0.2, 1, 0, yaw, 0);
            if (i % 3 === 0) this.solid.push('cone', vx, this.gy(vx, vz) + 0.82, vz, 0.04, 0.1, 0.04, 0.55, 0.75, 0.3, 1, 0, 0, 0);
          }
        }
        this.solid.push('ball', x, y, z, 0.16, 0.16, 0.16, 0.35, 0.65, 0.25, 1, now * 5, 0, 0);
        break;
      }
      case 'blast': // a crackling bolt
        this.glow.push('ball', x, y, z, 0.3, 0.3, 0.3, col[0], col[1], col[2], 1, now * 7, now * 5, 0, 1);
        this.glow.push('ball', x, y, z, 0.55, 0.55, 0.55, col[0] * 0.35, col[1] * 0.35, col[2] * 0.35, 0.5, 0, 0, 0, 1);
        trail(5, 0.22, 0.22, 0.8);
        break;
      case 'sleep': { // a drifting seed puff
        const b = Math.sin(now * 9 + p.left * 0.01) * 0.12;
        this.solid.push('ball', x, y + b, z, 0.1, 0.13, 0.1, 0.55, 0.4, 0.3, 1, 0, 0, 0);
        for (let i = 0; i < 6; i++) { const a = now * 3 + i * 1.05; this.glow.push('ball', x + Math.cos(a) * 0.18, y + b + 0.12 + Math.sin(a * 1.3) * 0.05, z + Math.sin(a) * 0.18, 0.05, 0.05, 0.05, col[0], col[1], col[2], 1, 0, 0, 0, 1); }
        trail(3, 0.3, 0.12, 0.6);
        break;
      }
      case 'knock': // a tumbling boulder
        this.solid.push('ball', x, y + 0.05, z, 0.34, 0.3, 0.34, 0.55, 0.5, 0.44, 1, now * 9, yaw, 0.4);
        this.solid.push('ball', x + 0.1, y + 0.18, z - 0.05, 0.16, 0.14, 0.16, 0.42, 0.55, 0.3, 1, now * 9, yaw, 0);
        break;
      case 'jump': // a spinning dagger in a violet streak
        this.solid.push('box', x, y, z, 0.05, 0.03, 0.45, 0.85, 0.85, 0.95, 1, 0, yaw + now * 25, 0, 0.3);
        trail(6, 0.2, 0.14, 0.9);
        break;
      default:
        this.glow.push('ball', x, y, z, 0.3, 0.3, 0.3, col[0], col[1], col[2], 1, 0, 0, 0, 1);
    }
  }

  drawZones(s, now) {
    for (const z of s.zones) {
      const col = CAST_COLORS[z.hero] || [1, 0.5, 0.2], r = (z.radius / T) * 2;
      const x = z.x / T, y = z.y / T, g = this.H.at(x, y);
      if (z.burst) {
        // Warning circle that fills up until the blast.
        const left = Math.max(0, z.at - s.tick), k = 1 - left / Math.max(1, (z.at - (z.t0 ?? z.at - 20)));
        this.glow.push('cyl', x, g + 0.06, y, r, 0.02, r, col[0] * 0.4, col[1] * 0.4, col[2] * 0.4, 0.5, 0, 0, 0, 0.5);
        this.glow.push('cyl', x, g + 0.07, y, r * Math.max(0.1, Math.min(1, k)), 0.02, r * Math.max(0.1, Math.min(1, k)), col[0] * 0.6, col[1] * 0.6, col[2] * 0.6, 0.6, 0, 0, 0, 0.5);
        if (z.hero === 2 && z.slot === 3) {
          // Cataclysm: a falling star.
          const h = Math.max(0, left / 20) * 8;
          this.glow.push('ball', x + h * 0.3, g + 0.5 + h, y - h * 0.3, 0.7, 0.7, 0.7, 1, 0.8, 0.4, 1, now * 5, 0, 0, 1);
        }
        continue;
      }
      this.glow.push('cyl', x, g + 0.06, y, r, 0.03, r, col[0] * 0.35, col[1] * 0.35, col[2] * 0.35, 0.45, 0, now * 0.5, 0, 0.6);
      // Falling arrows / rising motes.
      for (let i = 0; i < 6; i++) {
        const a = i * 2.4 + Math.floor(now * 3 + i) * 1.7, rr = ((i * 0.37 + now * 0.7) % 1) * r * 0.45;
        const ph = (now * 2 + i * 0.3) % 1;
        const yy = z.dps ? 2.5 * (1 - ph) : ph * 1.5;
        this.glow.push('ball', x + Math.cos(a) * rr, g + yy, y + Math.sin(a) * rr, 0.09, z.dps ? 0.35 : 0.09, 0.09, col[0], col[1], col[2], 1, 0, 0, 0, 1);
      }
    }
  }

  drawRings(s, o, now) {
    // Team rings under heroes; selection / hover rings.
    for (const h of s.heroes) {
      if (!h.alive) continue;
      if (h.team !== o.fog.team && !o.fog.sees(h.x, h.y)) continue;
      const x = (h.px + (h.x - h.px) * o.alpha) / T, z = (h.py + (h.y - h.py) * o.alpha) / T;
      const c = TEAM_RGB[h.team], mine = h.id === o.myHero;
      this.glow.push('ring', x, this.gy(x, z) + 0.05, z, mine ? 1.0 : 0.85, 1, mine ? 1.0 : 0.85, c[0] * (mine ? 0.8 : 0.45), c[1] * (mine ? 0.8 : 0.45), c[2] * (mine ? 0.8 : 0.45), 1, 0, 0, 0, 1);
    }
    for (const [id, col] of [[o.hover, [0.6, 0.6, 0.6]], [o.sel, [1, 0.85, 0.3]]]) {
      const e = id && s.byId.get(id);
      if (!e || !e.alive) continue;
      const r = (e.radius / T) * 2.6 + 0.2;
      this.glow.push('ring', e.x / T, this.gy(e.x / T, e.y / T) + 0.06, e.y / T, r, 1, r, col[0] * 0.6, col[1] * 0.6, col[2] * 0.6, 1, 0, 0, 0, 1);
    }
    if (o.range) {
      const h = s.byId.get(o.myHero);
      if (h && h.alive) { const r = (o.range / T) * 2; this.glow.push('ring', h.x / T, this.gy(h.x / T, h.y / T) + 0.04, h.y / T, r, 1, r, 0.15, 0.25, 0.4, 1, 0, 0, 0, 1); }
    }
    if (o.targeting) {
      const t = o.targeting, c = t.color;
      this.glow.push('ring', t.x, this.gy(t.x, t.y) + 0.08, t.y, t.r * 2, 1, t.r * 2, c[0] * 0.5, c[1] * 0.5, c[2] * 0.5, 1, 0, 0, 0, 1);
    }
    if (o.marks) for (const m of o.marks) {
      // Tutorial goal: a pulsing ring with a beam of light.
      const g = this.gy(m.x, m.z), k = 0.5 + 0.5 * Math.sin(now * 5), r = m.unit ? 1.6 : 2.2;
      this.glow.push('ring', m.x, g + 0.06, m.z, r + k * 0.4, 1, r + k * 0.4, 0.9, 0.75, 0.2, 1, 0, 0, 0, 1);
      this.glow.push('ring', m.x, g + 0.07, m.z, r * 0.6, 1, r * 0.6, 0.6, 0.5, 0.12, 1, 0, 0, 0, 1);
      if (!m.unit) this.glow.push('cyl', m.x, g + 1.5, m.z, 0.22, 3, 0.22, 0.35, 0.3, 0.08, 0.5, 0, 0, 0, 1);
    }
    if (o.aimLine) {
      // Skill-shot aim: a strip along the ground from the hero to its full range.
      const a = o.aimLine, c = a.color, n = Math.max(1, Math.round(a.len / 0.4)), yaw = Math.atan2(a.dx, a.dz);
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n, x = a.x + a.dx * a.len * t, z = a.z + a.dz * a.len * t;
        const k = i === n - 1 ? 0.45 : 0.16 + 0.06 * Math.sin(this.fxTime * 8 - i * 0.7);
        this.glow.push('box', x, this.H.at(x, z) + 0.07, z, a.width * 2, 0.02, (a.len / n) * 0.92, c[0] * k, c[1] * k, c[2] * k, 1, 0, yaw, 0, 1);
      }
    }
    // Tower range when the local hero is close (players only).
    const me = s.byId.get(o.myHero);
    if (me && me.alive && !o.spectator) for (const e of s.ents) {
      if (!e.alive || e.kind !== K_TOWER || e.team === me.team) continue;
      const d = Math.hypot(e.x - me.x, e.y - me.y);
      if (d > TOWER.range + 3 * T) continue;
      const r = (TOWER.range / T) * 2 + 0.6, hot = e.tgt === me.id;
      this.glow.push('ring', e.x / T, this.H.at(e.x / T, e.y / T) + 0.05, e.y / T, r, 1, r, hot ? 0.6 : 0.3, hot ? 0.1 : 0.1, 0.1, 1, 0, 0, 0, 1);
    }
  }

  drawFx(dt) {
    const keep = [];
    for (const p of this.fx) {
      p.t += dt;
      if (p.t >= p.life) continue;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.vy -= 3 * dt;
      if (p.y < p.floor) { p.y = p.floor; p.vy *= -0.3; }
      const k = 1 - p.t / p.life, sz = p.size * k;
      this.glow.push('ball', p.x, p.y, p.z, sz, sz, sz, p.col[0] * k, p.col[1] * k, p.col[2] * k, 1, 0, 0, 0, 1);
      keep.push(p);
    }
    this.fx = keep;
  }
}

/** Effect colour per hero type. */
export const CAST_COLORS = [
  [0.55, 0.85, 0.3],  // Bramblewarden: leaf green
  [1, 0.75, 0.35],    // Ashfeather: amber
  [0.4, 1, 0.75],     // Mossmage: spirit green
  [1, 0.6, 0.85],     // Fernsong: blossom pink
  [1, 0.35, 0.25],    // Tusk: blood red
  [0.7, 0.5, 1],      // Duskfang: violet
];
