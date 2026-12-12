import { Shader } from './gl.js';
import { mat4, vec3 } from './math.js';
import { rgba } from './color.js';

const VS = `
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec4 aColor;
layout(location=3) in vec2 aUv;
layout(location=4) in vec4 aIPos;    // instance xyz + emissive
layout(location=5) in vec4 aIScale;  // instance xyz scale
layout(location=6) in vec4 aIColor;  // instance colour
layout(location=7) in vec4 aIRot;    // instance euler xyz
uniform mat4 uViewProj;
uniform mat4 uModel;
uniform mat4 uShadowVP;
out vec3 vNormal; out vec4 vColor; out vec2 vUv; out vec3 vWorld; out float vEmissive; out vec4 vShadow;
mat3 euler(vec3 r) {
  vec3 c = cos(r), s = sin(r);
  return mat3(
    c.y*c.z, c.y*s.z, -s.y,
    s.x*s.y*c.z - c.x*s.z, s.x*s.y*s.z + c.x*c.z, s.x*c.y,
    c.x*s.y*c.z + s.x*s.z, c.x*s.y*s.z - s.x*c.z, c.x*c.y);
}
void main() {
  mat3 r = euler(aIRot.xyz);
  vec3 local = r * (aPos * aIScale.xyz) + aIPos.xyz;
  vec4 world = uModel * vec4(local, 1.0);
  vWorld = world.xyz;
  vNormal = normalize(mat3(uModel) * (r * (aNormal / aIScale.xyz)));
  vColor = aColor * aIColor;
  vUv = aUv;
  vEmissive = aIPos.w;
  vShadow = uShadowVP * world;
  gl_Position = uViewProj * world;
}`;

// Shadow pass: depth only.
const FS_DEPTH = `void main() {}`;

// Sprites: camera-facing quads anchored at their bottom centre. Same instance
// layout as meshes: [x, y, z, emissive,  w, h, flipX, 0,  r, g, b, a,  u0, v0, u1, v1].
const VS_SPRITE = `
layout(location=0) in vec3 aPos;     // corner: x in -0.5..0.5, y in 0..1
layout(location=4) in vec4 aIPos;
layout(location=5) in vec4 aIScale;
layout(location=6) in vec4 aIColor;
layout(location=7) in vec4 aIUv;
uniform mat4 uViewProj;
uniform mat4 uShadowVP;
uniform vec3 uBillRight;
uniform vec3 uBillUp;
uniform vec3 uSpriteNormal;
out vec3 vNormal; out vec4 vColor; out vec2 vUv; out vec3 vWorld; out float vEmissive; out vec4 vShadow;
void main() {
  vec3 world = aIPos.xyz + uBillRight * (aPos.x * aIScale.x) + uBillUp * (aPos.y * aIScale.y);
  float u = aIScale.z > 0.5 ? 0.5 - aPos.x : aPos.x + 0.5;
  vUv = vec2(mix(aIUv.x, aIUv.z, u), mix(aIUv.w, aIUv.y, aPos.y));
  vWorld = world;
  vNormal = uSpriteNormal;
  vColor = aIColor;
  vEmissive = aIPos.w;
  vShadow = uShadowVP * vec4(world, 1.0);
  gl_Position = uViewProj * vec4(world, 1.0);
}`;
const FS_DEPTH_TEX = `
in vec2 vUv;
uniform sampler2D uTex;
uniform float uAlphaTest;
void main() { if (texture(uTex, vUv).a < uAlphaTest) discard; }`;

const FS = `
in vec3 vNormal; in vec4 vColor; in vec2 vUv; in vec3 vWorld; in float vEmissive; in vec4 vShadow;
uniform vec4 uColor;
uniform float uEmissive;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uSky;
uniform vec3 uGround;
uniform vec3 uFogColor;
uniform vec2 uFog;      // near, far (far <= near disables)
uniform vec3 uCamPos;
uniform bool uUseTex;
uniform bool uUnlit;
uniform float uAlphaTest;  // discard fragments with alpha below this (0 = off)
uniform sampler2D uTex;
uniform bool uShadowOn;
uniform float uShadowSoft;   // texel size of the shadow map
uniform float uShadowDark;   // 0 = shadows only remove direct light; 1 = also dim ambient fully
uniform float uShadowStrength; // how much direct light a shadow removes (1 = all)
uniform highp sampler2DShadow uShadowMap;
out vec4 fragColor;
float shadowAt(vec3 n) {
  vec3 p = vShadow.xyz / vShadow.w * 0.5 + 0.5;
  if (p.x <= 0.0 || p.y <= 0.0 || p.x >= 1.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  float bias = mix(0.0025, 0.0006, clamp(dot(n, -uLightDir), 0.0, 1.0));
  float s = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
    s += texture(uShadowMap, vec3(p.xy + vec2(float(x), float(y)) * uShadowSoft, p.z - bias));
  return s / 9.0;
}
void main() {
  vec4 base = uColor * vColor;
  if (uUseTex) base *= texture(uTex, vUv);
  if (base.a < uAlphaTest) discard;
  vec3 n = normalize(vNormal);
  vec3 lit;
  if (uUnlit) {
    lit = base.rgb;
  } else {
    float diff = max(dot(n, -uLightDir), 0.0);
    vec3 amb = mix(uGround, uSky, n.y * 0.5 + 0.5);
    if (uShadowOn) {
      float sh = shadowAt(n);
      diff *= mix(1.0, sh, uShadowStrength);
      amb *= mix(1.0, sh, uShadowDark);
    }
    lit = base.rgb * (amb + uLightColor * diff);
  }
  lit += base.rgb * (uEmissive + vEmissive);
  if (uFog.y > uFog.x) {
    float d = distance(vWorld, uCamPos);
    lit = mix(lit, uFogColor, smoothstep(uFog.x, uFog.y, d));
  }
  fragColor = vec4(lit, base.a);
}`;

/**
 * @typedef {{positions: ArrayLike<number>, normals?: ArrayLike<number>, colors?: ArrayLike<number>,
 *   uvs?: ArrayLike<number>, indices?: ArrayLike<number>, dynamic?: boolean}} MeshData
 * @typedef {{color?: import('./color.js').ColorLike, emissive?: number, texture?: import('./gl.js').Texture,
 *   unlit?: boolean, transparent?: boolean, cull?: boolean, depthWrite?: boolean, additive?: boolean,
 *   castShadow?: boolean, receiveShadow?: boolean, alphaTest?: number, normal?: number[]}} Material
 * castShadow defaults to true for opaque lit materials and false for transparent, additive or unlit ones;
 * receiveShadow defaults to true.
 */

/** GPU mesh with optional per-instance data. */
export class Mesh {
  /** @param {WebGL2RenderingContext} gl @param {MeshData} d */
  constructor(gl, d) {
    this.gl = gl;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const n = d.positions.length / 3;
    /** @type {Record<number, WebGLBuffer>} vertex buffers by attribute location */
    this.buffers = {};
    const buf = (loc, data, size) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), d.dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      this.buffers[loc] = b;
      return b;
    };
    buf(0, d.positions, 3);
    if (d.normals) buf(1, d.normals, 3); else gl.vertexAttrib3f(1, 0, 1, 0);
    if (d.colors) buf(2, d.colors, 4);
    if (d.uvs) buf(3, d.uvs, 2);
    this.hasColors = !!d.colors;
    this.hasUvs = !!d.uvs;
    this.count = n;
    this.indexed = !!d.indices;
    if (d.indices) {
      const ib = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(d.indices), gl.STATIC_DRAW);
      this.count = d.indices.length;
    }
    this.instanceBuffer = null;
    this.instanceCount = 0;
    gl.bindVertexArray(null);
  }

  /**
   * Replace vertex colours (4 floats per vertex), e.g. for a fog-of-war layer.
   * The mesh must have been created with colors (and ideally dynamic: true).
   * @param {Float32Array} colors
   */
  updateColors(colors) {
    const gl = this.gl;
    if (!this.buffers[2]) throw new Error('mesh has no colour buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[2]);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, colors);
  }

  /**
   * Upload per-instance data: 16 floats per instance
   * [x, y, z, emissive,  sx, sy, sz, 0,  r, g, b, a,  rotX, rotY, rotZ, 0].
   * @param {Float32Array} data @param {number} [count]
   */
  setInstances(data, count = data.length / 16) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    if (!this.instanceBuffer) {
      this.instanceBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
      for (let i = 0; i < 4; i++) {
        gl.enableVertexAttribArray(4 + i);
        gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, 64, i * 16);
        gl.vertexAttribDivisor(4 + i, 1);
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * 16), gl.DYNAMIC_DRAW);
    gl.bindVertexArray(null);
    this.instanceCount = count;
  }

  /** Axis-aligned box centred on the origin. */
  static box(gl, w = 1, h = 1, d = 1) {
    const x = w / 2, y = h / 2, z = d / 2;
    /** @type {[number[], number[][]][]} */
    const faces = [
      [[1, 0, 0], [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]]],
      [[-1, 0, 0], [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]]],
      [[0, 1, 0], [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]]],
      [[0, -1, 0], [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]]],
      [[0, 0, 1], [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]]],
      [[0, 0, -1], [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]]],
    ];
    const positions = [], normals = [], uvs = [], indices = [];
    faces.forEach(([n, vs], i) => {
      for (const v of vs) { positions.push(...v); normals.push(...n); }
      uvs.push(0, 1, 1, 1, 1, 0, 0, 0);
      const b = i * 4;
      indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
    });
    return new Mesh(gl, { positions, normals, uvs, indices });
  }

  /** Flat plane on XZ facing +Y, optionally subdivided. */
  static plane(gl, w = 1, d = 1, segX = 1, segZ = 1) {
    const positions = [], normals = [], uvs = [], indices = [];
    for (let j = 0; j <= segZ; j++) for (let i = 0; i <= segX; i++) {
      positions.push((i / segX - 0.5) * w, 0, (j / segZ - 0.5) * d);
      normals.push(0, 1, 0);
      uvs.push(i / segX, j / segZ);
    }
    for (let j = 0; j < segZ; j++) for (let i = 0; i < segX; i++) {
      const a = j * (segX + 1) + i, b = a + 1, c = a + segX + 1, e = c + 1;
      indices.push(a, c, b, b, c, e);
    }
    return new Mesh(gl, { positions, normals, uvs, indices });
  }

  /** UV sphere. */
  static sphere(gl, r = 0.5, seg = 24, rings = 16) {
    const positions = [], normals = [], uvs = [], indices = [];
    for (let j = 0; j <= rings; j++) {
      const v = j / rings, phi = v * Math.PI;
      for (let i = 0; i <= seg; i++) {
        const u = i / seg, th = u * Math.PI * 2;
        const nx = Math.sin(phi) * Math.cos(th), ny = Math.cos(phi), nz = Math.sin(phi) * Math.sin(th);
        positions.push(nx * r, ny * r, nz * r);
        normals.push(nx, ny, nz);
        uvs.push(u, v);
      }
    }
    for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i, b = a + seg + 1;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
    return new Mesh(gl, { positions, normals, uvs, indices });
  }
}

/**
 * Perspective camera, or orthographic when ortho > 0 (ortho = half the view
 * height in world units; handy for isometric views). Call update(aspect)
 * before rendering.
 */
export class Camera {
  constructor() {
    this.position = vec3.create(0, 2, 6);
    this.target = vec3.create(0, 0, 0);
    this.up = vec3.create(0, 1, 0);
    this.fov = 60 * Math.PI / 180;
    this.near = 0.1;
    this.far = 500;
    /** Orthographic half-height in world units; 0 = perspective. */
    this.ortho = 0;
    this.view = mat4.create();
    this.proj = mat4.create();
    this.viewProj = mat4.create();
  }
  /** @param {number} aspect */
  update(aspect) {
    mat4.lookAt(this.view, this.position, this.target, this.up);
    if (this.ortho > 0) {
      const h = this.ortho, w = h * aspect;
      mat4.ortho(this.proj, -w, w, -h, h, this.near, this.far);
    } else mat4.perspective(this.proj, this.fov, aspect, this.near, this.far);
    mat4.multiply(this.viewProj, this.proj, this.view);
    return this;
  }

  /**
   * World-space ray through a point in normalized device coordinates
   * (x, y in -1..1, y up). Call after update().
   * @returns {{origin: number[], dir: number[]}}
   */
  ray(nx, ny) {
    const inv = mat4.invert(new Float32Array(16), this.viewProj);
    const un = (z) => {
      const x = inv[0] * nx + inv[4] * ny + inv[8] * z + inv[12];
      const y = inv[1] * nx + inv[5] * ny + inv[9] * z + inv[13];
      const zz = inv[2] * nx + inv[6] * ny + inv[10] * z + inv[14];
      const w = inv[3] * nx + inv[7] * ny + inv[11] * z + inv[15];
      return [x / w, y / w, zz / w];
    };
    const a = un(-1), b = un(1);
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(d[0], d[1], d[2]) || 1;
    return { origin: a, dir: [d[0] / l, d[1] / l, d[2] / l] };
  }

  /**
   * Project a world point to normalized device coordinates [x, y, depth].
   * Call after update().
   */
  project(x, y, z) {
    const m = this.viewProj;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w, (m[2] * x + m[6] * y + m[10] * z + m[14]) / w];
  }
}

const IDENTITY = mat4.create();

/**
 * Forward renderer: hemisphere ambient + one directional light + fog, with
 * optional shadow mapping for the directional light.
 * @example
 * r3d.begin(camera, aspect);
 * r3d.draw(cube, mat4.fromTRS(m, [0, 1, 0], [0, t, 0]), { color: '#f80' });
 * r3d.drawInstanced(cube, { emissive: 0.2 });
 */
export class Renderer3D {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl;
    this.shader = new Shader(gl, VS, FS);
    this.light = { dir: vec3.normalize([0, 0, 0], [-0.4, -1, -0.3]), color: [0.9, 0.9, 0.85] };
    this.ambient = { sky: [0.35, 0.38, 0.45], ground: [0.12, 0.1, 0.1] };
    this.fog = { color: [0.05, 0.05, 0.08], near: 0, far: 0 };
    this.camera = null;
    /**
     * Shadow settings: darkness 0..1 also dims ambient light in shadow;
     * strength 0..1 is how much direct light a shadow blocks; blur spreads
     * the soft edge (in shadow-map texels).
     */
    this.shadow = { darkness: 0.45, strength: 1, blur: 1 };
    /** @type {{fbo: WebGLFramebuffer, tex: WebGLTexture, size: number, viewProj: Float32Array, valid: boolean} | null} */
    this._shadow = null;
    this._shadowPass = false;
    this._depth = null;
    // A 1×1 depth texture keeps the shadow sampler valid while shadows are off.
    this._noShadow = this._depthTexture(1);
    /** @type {Shader|null} */ this._sprite = null;
    /** @type {Shader|null} */ this._spriteDepth = null;
  }

  _depthTexture(size) {
    const gl = this.gl, tex = /** @type {WebGLTexture} */ (gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  /**
   * Turn on shadows from the directional light (a depth map of size×size).
   * Each frame, render casters between beginShadows() and endShadows()
   * before begin(); draws in that pass only write depth.
   * @param {{size?: number, darkness?: number, strength?: number, blur?: number}} [opts]
   */
  enableShadows(opts = {}) {
    const gl = this.gl, size = opts.size || 2048;
    if (opts.darkness !== undefined) this.shadow.darkness = opts.darkness;
    if (opts.strength !== undefined) this.shadow.strength = opts.strength;
    if (opts.blur !== undefined) this.shadow.blur = opts.blur;
    if (this._shadow && this._shadow.size === size) return this;
    const tex = this._depthTexture(size);
    const fbo = /** @type {WebGLFramebuffer} */ (gl.createFramebuffer());
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!this._depth) this._depth = new Shader(gl, VS, FS_DEPTH);
    this._shadow = { fbo, tex, size, viewProj: mat4.create(), valid: false };
    return this;
  }

  /**
   * Start the shadow pass: the light's view covers a sphere of `radius`
   * world units around `center`. Snapped to shadow-map texels, so shadows
   * don't shimmer while the camera moves.
   * @param {number[]} center @param {number} radius
   */
  beginShadows(center, radius) {
    const sh = this._shadow;
    if (!sh) throw new Error('beginShadows: call enableShadows() first');
    const gl = this.gl, d = this.light.dir;
    const eye = [center[0] - d[0] * radius * 2, center[1] - d[1] * radius * 2, center[2] - d[2] * radius * 2];
    const up = Math.abs(d[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
    const view = mat4.lookAt(mat4.create(), eye, center, up);
    const proj = mat4.ortho(mat4.create(), -radius, radius, -radius, radius, 0.01, radius * 4);
    const vp = mat4.multiply(sh.viewProj, proj, view);
    // Snap the world origin to a whole texel.
    const half = sh.size / 2, ox = vp[12] * half, oy = vp[13] * half;
    proj[12] += (Math.round(ox) - ox) / half; proj[13] += (Math.round(oy) - oy) / half;
    mat4.multiply(sh.viewProj, proj, view);
    this._viewport = /** @type {Int32Array} */ (gl.getParameter(gl.VIEWPORT));
    gl.bindFramebuffer(gl.FRAMEBUFFER, sh.fbo);
    gl.viewport(0, 0, sh.size, sh.size);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.BLEND);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 3);
    /** @type {Shader} */ (this._depth).use().set({ uViewProj: sh.viewProj, uShadowVP: sh.viewProj });
    this._shadowPass = true;
    return this;
  }

  endShadows() {
    const gl = this.gl, v = this._viewport;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (v) gl.viewport(v[0], v[1], v[2], v[3]);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    this._shadowPass = false;
    if (this._shadow) this._shadow.valid = true;
    return this;
  }

  /** @param {Camera} camera @param {number} aspect */
  begin(camera, aspect) {
    const gl = this.gl;
    this.camera = camera.update(aspect);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    const sh = this._shadow && this._shadow.valid ? this._shadow : null;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sh ? sh.tex : this._noShadow);
    gl.activeTexture(gl.TEXTURE0);
    this.shader.use().set({
      uViewProj: camera.viewProj, uLightDir: this.light.dir, uLightColor: this.light.color,
      uSky: this.ambient.sky, uGround: this.ambient.ground, uFogColor: this.fog.color,
      uFog: [this.fog.near, this.fog.far], uCamPos: camera.position, uTex: 0,
      uShadowMap: 1, uShadowVP: sh ? sh.viewProj : IDENTITY, uShadowOn: !!sh,
      uShadowSoft: sh ? this.shadow.blur / sh.size : 0, uShadowDark: this.shadow.darkness,
      uShadowStrength: this.shadow.strength,
    });
    this._shadowsOn = !!sh;
    if (sh) sh.valid = false; // the next frame needs a fresh shadow pass
    return this;
  }

  /** In the shadow pass: should this material cast? Sets the model matrix if so. */
  _caster(m, model) {
    if (!(m.castShadow ?? !(m.transparent || m.additive || m.unlit))) return false;
    const gl = this.gl;
    /** @type {Shader} */ (this._depth).set({ uModel: model });
    if (m.cull === false) gl.disable(gl.CULL_FACE); else { gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); }
    return true;
  }

  /** @param {Material} m */
  _material(m, model) {
    const gl = this.gl;
    this.shader.set({
      uShadowOn: this._shadowsOn && m.receiveShadow !== false,
      uModel: model, uColor: rgba(m.color || '#ffffff'), uEmissive: m.emissive || 0,
      uUseTex: !!m.texture, uUnlit: !!m.unlit, uAlphaTest: m.alphaTest || 0,
    });
    if (m.texture) m.texture.bind(0);
    if (m.cull === false) gl.disable(gl.CULL_FACE); else { gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); }
    if (m.transparent || m.additive) {
      gl.enable(gl.BLEND);
      if (m.additive) gl.blendFunc(gl.SRC_ALPHA, gl.ONE); else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    } else gl.disable(gl.BLEND);
    gl.depthMask(m.depthWrite ?? !(m.transparent || m.additive));
  }

  _defaults(mesh) {
    const gl = this.gl;
    if (!mesh.hasColors) gl.vertexAttrib4f(2, 1, 1, 1, 1);
    if (!mesh.hasUvs) gl.vertexAttrib2f(3, 0, 0);
  }

  /**
   * Draw one mesh.
   * @param {Mesh} mesh @param {Float32Array} [model] @param {Material} [material]
   */
  draw(mesh, model = IDENTITY, material = {}) {
    const gl = this.gl;
    if (this._shadowPass) { if (!this._caster(material, model)) return; } else this._material(material, model);
    gl.bindVertexArray(mesh.vao);
    this._defaults(mesh);
    if (mesh.instanceBuffer) for (let i = 4; i < 8; i++) gl.disableVertexAttribArray(i);
    gl.vertexAttrib4f(4, 0, 0, 0, 0);
    gl.vertexAttrib4f(5, 1, 1, 1, 1);
    gl.vertexAttrib4f(6, 1, 1, 1, 1);
    gl.vertexAttrib4f(7, 0, 0, 0, 0);
    if (mesh.indexed) gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
    else gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    if (mesh.instanceBuffer) for (let i = 4; i < 8; i++) gl.enableVertexAttribArray(i);
    gl.bindVertexArray(null);
  }

  /**
   * Draw all instances set with mesh.setInstances().
   * @param {Mesh} mesh @param {Material} [material] @param {Float32Array} [model]
   */
  drawInstanced(mesh, material = {}, model = IDENTITY) {
    if (!mesh.instanceCount) return;
    const gl = this.gl;
    if (this._shadowPass) { if (!this._caster(material, model)) return; } else this._material(material, model);
    gl.bindVertexArray(mesh.vao);
    this._defaults(mesh);
    if (mesh.indexed) gl.drawElementsInstanced(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0, mesh.instanceCount);
    else gl.drawArraysInstanced(gl.TRIANGLES, 0, mesh.count, mesh.instanceCount);
    gl.bindVertexArray(null);
  }

  /**
   * Draw a SpriteBatch3D: textured quads facing `camera` (the frame's camera;
   * pass it explicitly in the shadow pass, which runs before begin()). Cut-out
   * pixels (alpha below material.alphaTest, default 0.5) are discarded, so
   * sprites write depth and cast shaped shadows like any opaque mesh.
   * @param {import('./sprites3d.js').SpriteBatch3D} batch @param {Material} [material]
   * @param {Camera} [camera]
   */
  drawSprites(batch, material = {}, camera = this.camera || undefined) {
    if (!batch.count || !camera) return;
    const gl = this.gl, v = camera.view;
    const right = [v[0], v[4], v[8]], up = [v[1], v[5], v[9]];
    const m = { cull: false, alphaTest: 0.5, castShadow: true, ...material, texture: batch.texture };
    if (!this._sprite) {
      this._sprite = new Shader(gl, VS_SPRITE, FS);
      this._spriteDepth = new Shader(gl, VS_SPRITE, FS_DEPTH_TEX);
    }
    batch.upload();
    let sh;
    if (this._shadowPass) {
      if (m.castShadow === false) return;
      sh = /** @type {Shader} */ (this._spriteDepth).use();
      sh.set({ uViewProj: /** @type {any} */ (this._shadow).viewProj, uShadowVP: IDENTITY, uBillRight: right, uBillUp: up,
        uSpriteNormal: [0, 1, 0], uTex: 0, uAlphaTest: m.alphaTest });
      m.texture.bind(0);
      gl.disable(gl.CULL_FACE);
    } else {
      sh = /** @type {Shader} */ (this._sprite).use();
      const sv = this._shadowsOn ? /** @type {any} */ (this._shadow).viewProj : IDENTITY;
      sh.set({
        uViewProj: camera.viewProj, uLightDir: this.light.dir, uLightColor: this.light.color,
        uSky: this.ambient.sky, uGround: this.ambient.ground, uFogColor: this.fog.color,
        uFog: [this.fog.near, this.fog.far], uCamPos: camera.position, uTex: 0, uShadowMap: 1,
        uShadowVP: sv, uShadowSoft: this._shadowsOn ? this.shadow.blur / /** @type {any} */ (this._shadow).size : 0,
        uShadowDark: this.shadow.darkness, uShadowStrength: this.shadow.strength, uShadowOn: this._shadowsOn && m.receiveShadow !== false,
        uBillRight: right, uBillUp: up, uSpriteNormal: m.normal || [0, 1, 0],
        uColor: rgba(m.color || '#ffffff'), uEmissive: m.emissive || 0, uUseTex: true, uUnlit: !!m.unlit,
        uAlphaTest: m.alphaTest,
      });
      m.texture.bind(0);
      gl.disable(gl.CULL_FACE);
      if (m.transparent || m.additive) {
        gl.enable(gl.BLEND);
        if (m.additive) gl.blendFunc(gl.SRC_ALPHA, gl.ONE); else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      } else gl.disable(gl.BLEND);
      gl.depthMask(m.depthWrite ?? !(m.transparent || m.additive));
    }
    gl.bindVertexArray(batch.mesh.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_INT, 0, batch.count);
    gl.bindVertexArray(null);
    // Hand the program back to the mesh shader for following draws.
    if (this._shadowPass) /** @type {Shader} */ (this._depth).use(); else this.shader.use();
  }

  /** Restore state for 2D drawing. */
  end() {
    const gl = this.gl;
    gl.depthMask(true);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
  }
}

/**
 * Builds flat-shaded, vertex-coloured meshes from triangles, quads and boxes —
 * handy for low-poly props, vehicles and procedural tracks. Faces are
 * counter-clockwise when seen from the front.
 *
 * @example
 * const mb = new MeshBuilder();
 * mb.box(0, 0.3, 0, 1.2, 0.4, 2, '#e83f6f');
 * mb.quad([-1, 0, 1], [1, 0, 1], [1, 0, -1], [-1, 0, -1], '#3a3');
 * const mesh = mb.build(gl);
 */
export class MeshBuilder {
  constructor() {
    /** @type {number[]} */ this.positions = [];
    /** @type {number[]} */ this.normals = [];
    /** @type {number[]} */ this.colors = [];
    this._color = [1, 1, 1, 1];
  }

  /** Set the colour for following faces. @param {import('./color.js').ColorLike} c */
  color(c) { this._color = Array.from(rgba(c)); return this; }

  /** @param {number[]} a @param {number[]} b @param {number[]} c @param {import('./color.js').ColorLike} [color] */
  tri(a, b, c, color) {
    const col = color !== undefined ? rgba(color) : this._color;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const p of [a, b, c]) {
      this.positions.push(p[0], p[1], p[2]);
      this.normals.push(nx, ny, nz);
      this.colors.push(col[0], col[1], col[2], col[3]);
    }
    return this;
  }

  /** Quad a-b-c-d (counter-clockwise). */
  quad(a, b, c, d, color) { return this.tri(a, b, c, color).tri(a, c, d, color); }

  /**
   * Box centred at (x, y, z), rotated by rotY radians about the vertical axis.
   * @param {import('./color.js').ColorLike} [color] @param {number} [rotY]
   */
  box(x, y, z, w, h, d, color, rotY = 0) {
    const c = Math.cos(rotY), s = Math.sin(rotY);
    const P = (px, py, pz) => [x + px * c + pz * s, y + py, z - px * s + pz * c];
    const hx = w / 2, hy = h / 2, hz = d / 2;
    const v = [P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, hy, -hz), P(-hx, hy, -hz), P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, hy, hz), P(-hx, hy, hz)];
    this.quad(v[4], v[5], v[6], v[7], color); // +z
    this.quad(v[1], v[0], v[3], v[2], color); // -z
    this.quad(v[5], v[1], v[2], v[6], color); // +x
    this.quad(v[0], v[4], v[7], v[3], color); // -x
    this.quad(v[7], v[6], v[2], v[3], color); // top
    this.quad(v[0], v[1], v[5], v[4], color); // bottom
    return this;
  }

  /**
   * A strip between two polylines (e.g. a road between its left and right
   * edges, ordered along the direction of travel). colorAt(i) colours segment i.
   * @param {number[][]} left @param {number[][]} right
   * @param {(i: number) => import('./color.js').ColorLike} [colorAt] @param {boolean} [closed]
   */
  ribbon(left, right, colorAt, closed = false) {
    const n = left.length, segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % n;
      this.quad(left[i], right[i], right[j], left[j], colorAt ? colorAt(i) : undefined);
    }
    return this;
  }

  /** Number of vertices so far. */
  get vertexCount() { return this.positions.length / 3; }

  /** Upload to the GPU. @param {WebGL2RenderingContext} gl */
  build(gl) { return new Mesh(gl, { positions: this.positions, normals: this.normals, colors: this.colors }); }
}
