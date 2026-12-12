// Thin WebGL2 helpers: context, shaders with typed uniform setters, textures,
// render targets and fullscreen shader passes.

/**
 * Create a WebGL2 context or throw a readable error.
 * @param {HTMLCanvasElement} canvas
 * @param {WebGLContextAttributes} [attrs]
 * @returns {WebGL2RenderingContext}
 */
export function createGL(canvas, attrs = {}) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false, ...attrs });
  if (!gl) throw new Error('WebGL2 is not available in this browser.');
  return gl;
}

function compile(gl, type, src) {
  const sh = /** @type {WebGLShader} */ (gl.createShader(type));
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    const numbered = src.split('\n').map((l, i) => `${String(i + 1).padStart(3)}: ${l}`).join('\n');
    gl.deleteShader(sh);
    throw new Error(`Shader compile error:\n${log}\n${numbered}`);
  }
  return sh;
}

/**
 * A linked program with cached uniform setters.
 * @example
 * const s = new Shader(gl, vs, fs);
 * s.use().set({ uTime: t, uColor: [1, 0, 0, 1], uTex: 0 });
 */
export class Shader {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {string} vs vertex source (GLSL ES 3.00; "#version 300 es" added if missing)
   * @param {string} fs fragment source
   * @param {Record<string, number>} [attribLocations] explicit attribute locations
   */
  constructor(gl, vs, fs, attribLocations = {}) {
    this.gl = gl;
    const pre = (s) => (s.trimStart().startsWith('#version') ? s : '#version 300 es\nprecision highp float;\n' + s);
    const p = /** @type {WebGLProgram} */ (gl.createProgram());
    const v = compile(gl, gl.VERTEX_SHADER, pre(vs));
    const f = compile(gl, gl.FRAGMENT_SHADER, pre(fs));
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    for (const [name, loc] of Object.entries(attribLocations)) gl.bindAttribLocation(p, loc, name);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Shader link error: ' + gl.getProgramInfoLog(p));
    gl.deleteShader(v);
    gl.deleteShader(f);
    this.program = p;
    /** @type {Map<string, {loc: WebGLUniformLocation, type: number, size: number}>} */
    this.uniforms = new Map();
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = /** @type {WebGLActiveInfo} */ (gl.getActiveUniform(p, i));
      const name = info.name.replace(/\[0\]$/, '');
      this.uniforms.set(name, { loc: /** @type {WebGLUniformLocation} */ (gl.getUniformLocation(p, info.name)), type: info.type, size: info.size });
    }
  }

  use() { this.gl.useProgram(this.program); return this; }

  /**
   * Set uniforms by name; unknown names are ignored. Types come from the shader.
   * @param {Record<string, any>} values
   */
  set(values) {
    const gl = this.gl;
    for (const k in values) {
      const u = this.uniforms.get(k);
      if (!u) continue;
      const v = values[k];
      switch (u.type) {
        case gl.FLOAT: u.size > 1 ? gl.uniform1fv(u.loc, v) : gl.uniform1f(u.loc, v); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, v); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, v); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(u.loc, v); break;
        case gl.INT: case gl.BOOL: case gl.SAMPLER_2D: case gl.SAMPLER_CUBE: case gl.SAMPLER_2D_SHADOW:
          u.size > 1 ? gl.uniform1iv(u.loc, v) : gl.uniform1i(u.loc, typeof v === 'boolean' ? +v : v); break;
        case gl.INT_VEC2: gl.uniform2iv(u.loc, v); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, v); break;
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(u.loc, false, v); break;
        default: throw new Error(`Shader.set: unsupported uniform type for ${k}`);
      }
    }
    return this;
  }

  dispose() { this.gl.deleteProgram(this.program); }
}

/**
 * @typedef {{filter?: 'linear'|'nearest', wrap?: 'clamp'|'repeat', mipmaps?: boolean, flipY?: boolean}} TextureOptions
 */

/** A 2D RGBA texture. */
export class Texture {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {TexImageSource | {width: number, height: number, data?: ArrayBufferView|null}} source
   * @param {TextureOptions} [opts]
   */
  constructor(gl, source, opts = {}) {
    this.gl = gl;
    this.tex = /** @type {WebGLTexture} */ (gl.createTexture());
    this.opts = opts;
    this.width = 0;
    this.height = 0;
    this.update(source);
  }

  /** @param {TexImageSource | {width: number, height: number, data?: ArrayBufferView|null}} source */
  update(source) {
    const gl = this.gl, o = this.opts;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!o.flipY);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const isImageData = typeof ImageData !== 'undefined' && source instanceof ImageData;
    if (!isImageData && (source.constructor === Object || 'data' in source)) {
      const s = /** @type {{width: number, height: number, data?: ArrayBufferView|null}} */ (source);
      this.width = s.width; this.height = s.height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, s.width, s.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, s.data || null);
    } else {
      const s = /** @type {any} */ (source);
      this.width = s.width || s.videoWidth; this.height = s.height || s.videoHeight;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, s);
    }
    const nearest = o.filter === 'nearest';
    const wrap = o.wrap === 'repeat' ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
    if (o.mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearest ? gl.NEAREST_MIPMAP_NEAREST : gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
    }
    return this;
  }

  /** @param {number} [unit] */
  bind(unit = 0) {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.tex);
    return this;
  }

  dispose() { this.gl.deleteTexture(this.tex); }
}

/**
 * Load an image URL into a Texture.
 * @param {WebGL2RenderingContext} gl
 * @param {string} url
 * @param {TextureOptions} [opts]
 */
export async function loadTexture(gl, url, opts = {}) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode();
  return new Texture(gl, img, opts);
}

/** An offscreen colour (+ optional depth) target for post-processing or pixel-art upscaling. */
export class RenderTarget {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {number} width
   * @param {number} height
   * @param {{depth?: boolean} & TextureOptions} [opts]
   */
  constructor(gl, width, height, opts = {}) {
    this.gl = gl;
    this.opts = opts;
    this.fb = /** @type {WebGLFramebuffer} */ (gl.createFramebuffer());
    this.texture = new Texture(gl, { width, height }, opts);
    this.depth = opts.depth ? gl.createRenderbuffer() : null;
    this.resize(width, height);
  }

  /** @param {number} width @param {number} height */
  resize(width, height) {
    const gl = this.gl;
    width = Math.max(1, width | 0); height = Math.max(1, height | 0);
    if (width === this.width && height === this.height) return;
    this.width = width; this.height = height;
    this.texture.update({ width, height });
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture.tex, 0);
    if (this.depth) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Render into this target until unbind(). */
  bind() {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.fb);
    this.gl.viewport(0, 0, this.width, this.height);
    return this;
  }

  /** Restore the default framebuffer with the given viewport size (device px). */
  unbind(width, height) {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    this.gl.viewport(0, 0, width, height);
  }

  dispose() {
    this.gl.deleteFramebuffer(this.fb);
    this.texture.dispose();
    if (this.depth) this.gl.deleteRenderbuffer(this.depth);
  }
}

const FULLSCREEN_VS = `
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Runs a fragment shader over the whole viewport. The shader receives
 * `in vec2 vUv` plus uniforms `uTime` and `uResolution` (device px), and must
 * write `out vec4 fragColor`.
 * @example
 * const sky = new FullscreenPass(gl, `in vec2 vUv; out vec4 fragColor; uniform float uTime;
 *   void main(){ fragColor = vec4(vUv, 0.5 + 0.5*sin(uTime), 1.0); }`);
 * sky.draw({ uTime: t });
 */
export class FullscreenPass {
  /** @param {WebGL2RenderingContext} gl @param {string} fragmentSource */
  constructor(gl, fragmentSource) {
    this.gl = gl;
    this.shader = new Shader(gl, FULLSCREEN_VS, fragmentSource);
    this.vao = gl.createVertexArray();
  }

  /**
   * @param {Record<string, any>} [uniforms]
   * @param {Record<string, Texture>} [textures] sampler name -> texture
   */
  draw(uniforms = {}, textures = {}) {
    const gl = this.gl;
    // Avoid gl.getParameter here: it is a synchronous GPU round trip.
    this.shader.use().set({ uResolution: [gl.drawingBufferWidth, gl.drawingBufferHeight], ...uniforms });
    let unit = 0;
    for (const [name, tex] of Object.entries(textures)) {
      tex.bind(unit);
      this.shader.set({ [name]: unit++ });
    }
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }
}
