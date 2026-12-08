// The 3D world behind the boards: a nebula sky, an "equalizer" landscape of
// columns that ripples outward when lines are cleared, and drifting cubes.
import { Camera, Mesh, FullscreenPass, hsl, damp, rng } from '../lib/slop/index.js';

const SKY = `
in vec2 vUv;
out vec4 fragColor;
uniform float uTime;
uniform vec3 uTint;
uniform float uDanger;
uniform float uPulse;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; } return v; }
void main() {
  vec2 uv = vUv;
  float t = uTime * 0.03;
  float n = fbm(uv * vec2(3.0, 2.0) + vec2(t, -t * 0.5));
  float bands = fbm(vec2(uv.x * 2.0 + n * 1.5 - t * 2.0, uv.y * 6.0 + n));
  vec3 base = mix(vec3(0.01, 0.01, 0.03), vec3(0.03, 0.02, 0.07), uv.y);
  vec3 aur = mix(uTint, vec3(1.0, 0.2, 0.25), uDanger) * pow(bands, 3.0) * (0.6 + 0.6 * uPulse) * smoothstep(0.2, 0.9, uv.y);
  float stars = step(0.997, hash(floor(uv * vec2(900.0, 500.0)))) * (0.5 + 0.5 * sin(uTime * 3.0 + uv.x * 50.0));
  fragColor = vec4(base + aur * 0.9 + stars * 0.6 * uv.y, 1.0);
}`;

export class Environment {
  /** @param {import('../lib/slop/index.js').App} app */
  constructor(app) {
    this.app = app;
    const gl = app.gl;
    this.sky = new FullscreenPass(gl, SKY);
    this.camera = new Camera();
    this.camera.fov = 55 * Math.PI / 180;
    this.camera.far = 220;
    this.column = Mesh.box(gl, 1, 1, 1);
    this.cube = Mesh.box(gl, 1, 1, 1);
    this.N = 34;
    this.colData = new Float32Array(this.N * this.N * 16);
    const r = rng(7);
    this.floaters = Array.from({ length: 160 }, () => ({
      a: r() * Math.PI * 2, rad: 18 + r() * 40, y: 4 + r() * 22, s: 0.4 + r() * 1.4,
      spin: (r() - 0.5) * 1.2, speed: 0.02 + r() * 0.05, hue: r(),
    }));
    this.cubeData = new Float32Array(this.floaters.length * 16);
    this.pulse = 0;
    /** @type {{t: number, strength: number}[]} */
    this.waves = [];
    this.danger = 0;
    this.hue = 200;
    this.time = 0;
    this.speed = 1;
  }

  /** Line clear / attack: send a ripple through the landscape. @param {number} strength 0..1+ */
  burst(strength) {
    this.pulse = Math.min(1.5, this.pulse + strength);
    this.waves.push({ t: 0, strength });
    if (this.waves.length > 6) this.waves.shift();
  }

  /**
   * @param {number} dt
   * @param {{danger?: number, level?: number}} [mood] danger 0..1 from stack height
   */
  update(dt, mood = {}) {
    this.time += dt * this.speed;
    this.pulse = damp(this.pulse, 0, 2.5, dt);
    this.danger = damp(this.danger, mood.danger || 0, 3, dt);
    const targetHue = 200 + ((mood.level || 1) - 1) * 23;
    this.hue = damp(this.hue, targetHue, 0.5, dt);
    for (const w of this.waves) w.t += dt;
    this.waves = this.waves.filter((w) => w.t < 6);
  }

  draw() {
    const app = this.app, gl = app.gl, t = this.time;
    const tint = hsl(this.hue, 0.8, 0.55);
    this.sky.draw({ uTime: t, uTint: tint.slice(0, 3), uDanger: this.danger, uPulse: this.pulse });

    const cam = this.camera;
    const orbit = t * 0.04;
    cam.position[0] = Math.sin(orbit) * 30;
    cam.position[2] = Math.cos(orbit) * 30;
    cam.position[1] = 11 + Math.sin(t * 0.13) * 2;
    cam.target[0] = 0; cam.target[1] = 4; cam.target[2] = 0;

    const r3d = app.r3d;
    const fogC = [0.02, 0.015, 0.05];
    r3d.fog = { color: fogC, near: 25, far: 75 };
    r3d.ambient = { sky: [0.25, 0.25, 0.4], ground: [0.05, 0.03, 0.08] };
    r3d.light = { dir: [-0.3, -0.9, -0.3], color: [0.6, 0.6, 0.8] };
    r3d.begin(cam, app.aspect);

    // Equalizer landscape.
    const N = this.N, d = this.colData, half = (N - 1) / 2;
    let k = 0;
    const base = hsl(this.hue, 0.7, 0.35), hot = hsl(340, 0.9, 0.55);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = (i - half) * 2.2, z = (j - half) * 2.2;
      const dist = Math.hypot(x, z);
      let h = 0.6 + 0.5 * Math.sin(dist * 0.35 - t * 0.9) * Math.sin(x * 0.2 + t * 0.3) + 0.4;
      for (const w of this.waves) {
        const front = w.t * 22;
        h += w.strength * 5 * Math.exp(-((dist - front) ** 2) / 18) * Math.exp(-w.t * 0.6);
      }
      h = Math.max(0.15, h);
      const mixd = Math.min(1, this.danger * 0.8 + Math.max(0, h - 2) * 0.15);
      d[k++] = x; d[k++] = h / 2 - 1; d[k++] = z; d[k++] = Math.max(0, h - 1.2) * 0.25 + this.pulse * 0.15;
      d[k++] = 1.9; d[k++] = h; d[k++] = 1.9; d[k++] = 0;
      d[k++] = base[0] + (hot[0] - base[0]) * mixd; d[k++] = base[1] + (hot[1] - base[1]) * mixd; d[k++] = base[2] + (hot[2] - base[2]) * mixd; d[k++] = 1;
      d[k++] = 0; d[k++] = 0; d[k++] = 0; d[k++] = 0;
    }
    this.column.setInstances(d);
    r3d.drawInstanced(this.column, {});

    // Drifting cubes.
    const c = this.cubeData;
    k = 0;
    for (const f of this.floaters) {
      const a = f.a + t * f.speed;
      const col = hsl(this.hue + f.hue * 120 - 60, 0.85, 0.6);
      const sc = f.s * (1 + this.pulse * 0.3);
      c[k++] = Math.cos(a) * f.rad; c[k++] = f.y + Math.sin(t * 0.5 + f.a * 3) * 1.5; c[k++] = Math.sin(a) * f.rad; c[k++] = 0.6 + this.pulse * 0.8;
      c[k++] = sc; c[k++] = sc; c[k++] = sc; c[k++] = 0;
      c[k++] = col[0]; c[k++] = col[1]; c[k++] = col[2]; c[k++] = 1;
      c[k++] = t * f.spin; c[k++] = t * f.spin * 0.7; c[k++] = 0; c[k++] = 0;
    }
    this.cube.setInstances(c);
    r3d.drawInstanced(this.cube, {});
    r3d.end();
    gl.disable(gl.DEPTH_TEST);
  }
}
