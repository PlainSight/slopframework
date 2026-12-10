import { Shader } from './gl.js';
import { FontAtlas } from './font.js';
import { PixelFont, PIXEL_ADVANCE, PIXEL_GLYPH_H, PIXEL_LINE } from './pixelfont.js';
import { packColor } from './color.js';

const VS = `
layout(location=0) in vec2 aPos;
layout(location=1) in vec2 aUv;
layout(location=2) in vec4 aColor;
layout(location=3) in vec4 aShape;
layout(location=4) in float aMode;
uniform vec2 uView;
out vec2 vUv; out vec4 vColor; out vec4 vShape; out float vMode;
void main() {
  vUv = aUv; vColor = aColor; vShape = aShape; vMode = aMode;
  gl_Position = vec4(aPos.x / uView.x * 2.0 - 1.0, 1.0 - aPos.y / uView.y * 2.0, 0.0, 1.0);
}`;

const FS = `
in vec2 vUv; in vec4 vColor; in vec4 vShape; in float vMode;
uniform sampler2D uTex;
uniform float uHard;
out vec4 fragColor;
float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
void main() {
  if (vMode < 0.5) {
    fragColor = texture(uTex, vUv) * vColor;
  } else if (vMode < 2.5) {
    float d = sdRoundBox(vUv, vShape.xy, vShape.z);
    if (vMode > 1.5) d = abs(d + vShape.w * 0.5) - vShape.w * 0.5;
    float w = max(fwidth(d), 1e-4);
    float cov = uHard > 0.5 ? step(d, 0.0) : clamp(0.5 - d / w, 0.0, 1.0);
    fragColor = vec4(vColor.rgb, vColor.a * cov);
  } else {
    float r = length(vUv / vShape.xy);
    float a = 1.0 - smoothstep(0.0, 1.0, r);
    fragColor = vec4(vColor.rgb, vColor.a * a * a);
  }
  if (fragColor.a <= 0.002) discard;
}`;

const FLOATS = 10; // per vertex: pos2 uv2 color1 shape4 mode1
const MODE_TEX = 0, MODE_FILL = 1, MODE_OUTLINE = 2, MODE_GLOW = 3;

/**
 * @typedef {import('./color.js').ColorLike} ColorLike
 * @typedef {{size?: number, font?: string, weight?: string|number, color?: ColorLike,
 *   align?: 'left'|'center'|'right', baseline?: 'top'|'middle'|'alphabetic'|'bottom',
 *   maxWidth?: number, lineHeight?: number, alpha?: number}} TextOptions
 */

/**
 * Deferred 2D renderer for shapes, sprites and text in CSS-pixel coordinates
 * (origin top-left, y down). Calls record geometry; `flush()` draws everything
 * recorded so far in order. Shapes are antialiased signed-distance quads
 * (or hard-edged with `hard: true`, for pixel art).
 *
 * Text uses any CSS font through the glyph atlas, or the built-in bitmap
 * font with `font: 'pixel'` (sizes are snapped to whole font pixels).
 *
 * @example
 * batch.rect(10, 10, 100, 40, '#334', 8);
 * batch.text('Hello', 60, 30, { size: 18, align: 'center', baseline: 'middle' });
 * batch.flush();
 */
export class Batch2D {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {{font?: FontAtlas, defaultFont?: string, hard?: boolean}} [opts]
   */
  constructor(gl, opts = {}) {
    this.gl = gl;
    this.shader = new Shader(gl, VS, FS);
    this.font = opts.font || new FontAtlas(gl);
    this.defaultFont = opts.defaultFont || 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    this.width = 1; this.height = 1; this.dpr = 1;
    /** Hard (aliased) shape edges, for pixel art. */
    this.hard = !!opts.hard;
    /** Height in device px of the framebuffer being drawn to (0 = canvas). Set when drawing into a RenderTarget. */
    this.targetHeight = 0;
    /** @type {PixelFont|null} */
    this._pixelFont = null;
    this._cap = 4096; // quads
    this._data = new ArrayBuffer(this._cap * 4 * FLOATS * 4);
    this._f = new Float32Array(this._data);
    this._u = new Uint32Array(this._data);
    this._quads = 0;
    /** @type {{tex: WebGLTexture|null, blend: string, clip: number[]|null, start: number, count: number}[]} */
    this._cmds = [];
    this._tex = null;
    this._blend = 'alpha';
    /** @type {number[][]} */
    this._clips = [];
    this._m = [1, 0, 0, 1, 0, 0];
    /** @type {number[][]} */
    this._stack = [];
    this.vao = gl.createVertexArray();
    this.vbo = gl.createBuffer();
    this.ibo = gl.createBuffer();
    this._iboQuads = 0;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const stride = FLOATS * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, stride, 16);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 20);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 36);
    gl.bindVertexArray(null);
    const white = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    this._white = white;
  }

  /** Set the viewport in CSS px and the device pixel ratio. */
  resize(width, height, dpr = 1) { this.width = width; this.height = height; this.dpr = dpr; }

  // --- transform -------------------------------------------------------------------

  push() { this._stack.push(this._m.slice()); return this; }
  pop() { const m = this._stack.pop(); if (m) this._m = m; return this; }
  resetTransform() { this._m = [1, 0, 0, 1, 0, 0]; return this; }
  /**
   * Replace the current transform with the affine matrix (a, b, c, d, e, f):
   * x' = a·x + c·y + e, y' = b·x + d·y + f. Any affine map works, e.g. an
   * isometric ground plane: setTransform(z, z / 2, -z, z / 2, ox, oy).
   */
  setTransform(a, b, c, d, e, f) { this._m = [a, b, c, d, e, f]; return this; }
  /** Post-multiply the current transform by (a, b, c, d, e, f). */
  transform(a, b, c, d, e, f) {
    const [m0, m1, m2, m3, m4, m5] = this._m;
    this._m = [m0 * a + m2 * b, m1 * a + m3 * b, m0 * c + m2 * d, m1 * c + m3 * d, m0 * e + m2 * f + m4, m1 * e + m3 * f + m5];
    return this;
  }
  /** The current transform as [a, b, c, d, e, f]. */
  getTransform() { return this._m.slice(); }
  translate(x, y) { const m = this._m; m[4] += m[0] * x + m[2] * y; m[5] += m[1] * x + m[3] * y; return this; }
  scale(sx, sy = sx) { const m = this._m; m[0] *= sx; m[1] *= sx; m[2] *= sy; m[3] *= sy; return this; }
  rotate(rad) {
    const m = this._m, c = Math.cos(rad), s = Math.sin(rad);
    const [a, b, cc, d] = m;
    m[0] = a * c + cc * s; m[1] = b * c + d * s; m[2] = cc * c - a * s; m[3] = d * c - b * s;
    return this;
  }

  // --- state -----------------------------------------------------------------------

  /** 'alpha' (default) or 'add' for additive glow effects. @param {'alpha'|'add'} mode */
  setBlend(mode) { this._blend = mode; return this; }

  /** Clip subsequent drawing to a rect (CSS px, current translation applied). */
  pushClip(x, y, w, h) {
    const m = this._m;
    let r = [x * m[0] + m[4], y * m[3] + m[5], w * m[0], h * m[3]];
    const top = this._clips[this._clips.length - 1];
    if (top) {
      const x0 = Math.max(r[0], top[0]), y0 = Math.max(r[1], top[1]);
      const x1 = Math.min(r[0] + r[2], top[0] + top[2]), y1 = Math.min(r[1] + r[3], top[1] + top[3]);
      r = [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
    }
    this._clips.push(r);
    return this;
  }
  popClip() { this._clips.pop(); return this; }

  // --- recording ---------------------------------------------------------------------

  _cmd(tex) {
    const clip = this._clips.length ? this._clips[this._clips.length - 1] : null;
    const last = this._cmds[this._cmds.length - 1];
    const t = tex === undefined ? (last ? last.tex : this._white) : tex;
    if (last && last.tex === t && last.blend === this._blend && last.clip === clip) return;
    this._cmds.push({ tex: t, blend: this._blend, clip, start: this._quads, count: 0 });
  }

  _grow() {
    this._cap *= 2;
    const d = new ArrayBuffer(this._cap * 4 * FLOATS * 4);
    new Float32Array(d).set(this._f);
    this._data = d; this._f = new Float32Array(d); this._u = new Uint32Array(d);
  }

  /**
   * Low-level quad: 4 corners (local coordinates lx/ly are passed to the shader as uv for shapes).
   * corners: [x,y,u,v] × 4 in order TL, TR, BR, BL (pre-transform).
   */
  _quad(c, colors, shape, mode, tex) {
    this._cmd(tex);
    if (this._quads >= this._cap) this._grow();
    const m = this._m, f = this._f, u = this._u;
    let o = this._quads * 4 * FLOATS;
    for (let i = 0; i < 4; i++) {
      const x = c[i * 4], y = c[i * 4 + 1];
      f[o] = m[0] * x + m[2] * y + m[4];
      f[o + 1] = m[1] * x + m[3] * y + m[5];
      f[o + 2] = c[i * 4 + 2];
      f[o + 3] = c[i * 4 + 3];
      u[o + 4] = typeof colors === 'number' ? colors : colors[i];
      f[o + 5] = shape[0]; f[o + 6] = shape[1]; f[o + 7] = shape[2]; f[o + 8] = shape[3];
      f[o + 9] = mode;
      o += FLOATS;
    }
    this._quads++;
    this._cmds[this._cmds.length - 1].count++;
  }

  _shape(x, y, w, h, color, radius, thickness, mode, colorBottom) {
    const hx = w / 2, hy = h / 2, cx = x + hx, cy = y + hy, p = 1;
    const r = Math.max(0, Math.min(radius, hx, hy));
    const top = packColor(color);
    const bot = colorBottom === undefined ? top : packColor(colorBottom);
    this._quad([
      cx - hx - p, cy - hy - p, -hx - p, -hy - p,
      cx + hx + p, cy - hy - p, hx + p, -hy - p,
      cx + hx + p, cy + hy + p, hx + p, hy + p,
      cx - hx - p, cy + hy + p, -hx - p, hy + p,
    ], bot === top ? top : [top, top, bot, bot], [hx, hy, r, thickness], mode, undefined);
  }

  /** Filled (rounded) rectangle. */
  rect(x, y, w, h, color, radius = 0) { this._shape(x, y, w, h, color, radius, 0, MODE_FILL); return this; }

  /** Rectangle outline of the given thickness (drawn inside the rect). */
  rectOutline(x, y, w, h, color, thickness = 1, radius = 0) { this._shape(x, y, w, h, color, radius, thickness, MODE_OUTLINE); return this; }

  /** Vertical gradient rectangle. */
  gradientRect(x, y, w, h, top, bottom, radius = 0) { this._shape(x, y, w, h, top, radius, 0, MODE_FILL, bottom); return this; }

  circle(cx, cy, r, color) { this._shape(cx - r, cy - r, r * 2, r * 2, color, r, 0, MODE_FILL); return this; }

  ring(cx, cy, r, color, thickness = 2) { this._shape(cx - r, cy - r, r * 2, r * 2, color, r, thickness, MODE_OUTLINE); return this; }

  /** Soft radial glow (pairs well with setBlend('add')). */
  glow(cx, cy, r, color) {
    const c = packColor(color);
    this._quad([cx - r, cy - r, -r, -r, cx + r, cy - r, r, -r, cx + r, cy + r, r, r, cx - r, cy + r, -r, r], c, [r, r, 0, 0], MODE_GLOW, undefined);
    return this;
  }

  /** Line segment with round caps. */
  line(x1, y1, x2, y2, color, width = 1) {
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1e-6;
    const hx = len / 2 + width / 2, hy = width / 2, p = 1;
    const ux = dx / len, uy = dy / len, vx = -uy, vy = ux;
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
    const pt = (lx, ly) => [cx + ux * lx + vx * ly, cy + uy * lx + vy * ly, lx, ly];
    this._quad([...pt(-hx - p, -hy - p), ...pt(hx + p, -hy - p), ...pt(hx + p, hy + p), ...pt(-hx - p, hy + p)],
      packColor(color), [hx, hy, hy, 0], MODE_FILL, undefined);
    return this;
  }

  /**
   * Draw a texture (or a sub-rectangle of it).
   * @param {import('./gl.js').Texture} tex
   * @param {{sx?: number, sy?: number, sw?: number, sh?: number, color?: ColorLike, flipX?: boolean, flipY?: boolean}} [o]
   *   flipY for render-target textures (stored bottom-up)
   */
  image(tex, x, y, w = tex.width, h = tex.height, o = {}) {
    const sx = o.sx || 0, sy = o.sy || 0, sw = o.sw ?? tex.width, sh = o.sh ?? tex.height;
    let u0 = sx / tex.width, u1 = (sx + sw) / tex.width;
    let v0 = sy / tex.height, v1 = (sy + sh) / tex.height;
    if (o.flipX) [u0, u1] = [u1, u0];
    if (o.flipY) [v0, v1] = [v1, v0];
    this._quad([x, y, u0, v0, x + w, y, u1, v0, x + w, y + h, u1, v1, x, y + h, u0, v1],
      packColor(o.color || '#ffffff'), [0, 0, 0, 0], MODE_TEX, tex.tex);
    return this;
  }

  /** The built-in bitmap font (created on first use). */
  get pixelFont() { return this._pixelFont || (this._pixelFont = new PixelFont(this.gl)); }

  /** @param {TextOptions} o */
  _isPixel(o) { return (o.font || this.defaultFont) === 'pixel'; }

  /** CSS px per font pixel for a pixel-font size. @param {number} size */
  pixelUnit(size) { return PixelFont.scale(size, this.dpr) / this.dpr; }

  /** @param {string} str @param {number} unit @param {number} [maxWidth] */
  _pixelLines(str, unit, maxWidth) {
    const out = [];
    const maxChars = maxWidth ? Math.max(1, Math.floor((maxWidth / unit + 1) / PIXEL_ADVANCE)) : Infinity;
    for (const para of String(str).split('\n')) {
      if (maxChars === Infinity) { out.push(para); continue; }
      let line = '';
      for (const word of para.split(' ')) {
        const tryLine = line ? line + ' ' + word : word;
        if (line && tryLine.length > maxChars) { out.push(line); line = word; } else line = tryLine;
      }
      out.push(line);
    }
    return out;
  }

  /** @param {string} line @param {number} unit */
  _pixelWidth(line, unit) { const n = [...line].length; return n ? (n * PIXEL_ADVANCE - 1) * unit : 0; }

  _fontCss(o) {
    const px = Math.max(1, Math.round((o.size || 16) * this.dpr));
    return { css: FontAtlas.css(o.font || this.defaultFont, o.weight || 500, px), px };
  }

  /** Split text into lines honouring \n and maxWidth (CSS px). */
  _lines(str, css, maxWidth) {
    const out = [];
    for (const para of String(str).split('\n')) {
      if (!maxWidth) { out.push(para); continue; }
      const maxDev = maxWidth * this.dpr;
      let line = '';
      for (const word of para.split(' ')) {
        const tryLine = line ? line + ' ' + word : word;
        if (line && this.font.advance(css, tryLine) > maxDev) { out.push(line); line = word; } else line = tryLine;
      }
      out.push(line);
    }
    return out;
  }

  /**
   * Measure text in CSS px.
   * @param {string} str @param {TextOptions} [o]
   */
  measureText(str, o = {}) {
    if (this._isPixel(o)) {
      const unit = this.pixelUnit(o.size || 16);
      const lines = this._pixelLines(str, unit, o.maxWidth);
      let w = 0;
      for (const l of lines) w = Math.max(w, this._pixelWidth(l, unit));
      return { width: w, height: lines.length * PIXEL_LINE * unit * (o.lineHeight || 1.25), lines: lines.length };
    }
    const { css } = this._fontCss(o);
    const lines = this._lines(str, css, o.maxWidth);
    const size = o.size || 16;
    let w = 0;
    for (const l of lines) w = Math.max(w, this.font.advance(css, l) / this.dpr);
    return { width: w, height: lines.length * size * (o.lineHeight || 1.25), lines: lines.length };
  }

  /**
   * Draw text. Returns the width drawn (CSS px).
   * @param {string} str @param {number} x @param {number} y @param {TextOptions} [o]
   */
  text(str, x, y, o = {}) {
    if (this._isPixel(o)) return this._pixelText(str, x, y, o);
    const { css } = this._fontCss(o);
    const dpr = this.dpr, size = o.size || 16, lh = size * (o.lineHeight || 1.25);
    const met = this.font.metrics(css);
    const asc = met.ascent / dpr, desc = met.descent / dpr;
    const lines = this._lines(str, css, o.maxWidth);
    const total = (lines.length - 1) * lh;
    let by = y;
    switch (o.baseline || 'top') {
      case 'top': by = y + asc; break;
      case 'middle': by = y + (asc - desc) / 2 - total / 2; break;
      case 'bottom': by = y - desc - total; break;
    }
    const color = packColor(o.color || '#ffffff', o.alpha ?? 1);
    let maxW = 0;
    for (const line of lines) {
      const w = this.font.advance(css, line) / dpr;
      maxW = Math.max(maxW, w);
      let px = x;
      if (o.align === 'center') px = x - w / 2; else if (o.align === 'right') px = x - w;
      // Snap to device pixels for crisp glyphs when unrotated.
      px = Math.round(px * dpr) / dpr;
      const py = Math.round(by * dpr) / dpr;
      for (const ch of line) {
        const g = this.font.glyph(css, ch);
        if (g.w > 0) {
          const gx = px + g.xoff / dpr, gy = py + g.yoff / dpr, gw = g.w / dpr, gh = g.h / dpr;
          this._quad([gx, gy, g.u0, g.v0, gx + gw, gy, g.u1, g.v0, gx + gw, gy + gh, g.u1, g.v1, gx, gy + gh, g.u0, g.v1],
            color, [0, 0, 0, 0], MODE_TEX, this.font.pages[g.page].tex);
        }
        px += g.adv / dpr;
      }
      by += lh;
    }
    return maxW;
  }

  /** @param {string} str @param {number} x @param {number} y @param {TextOptions} o */
  _pixelText(str, x, y, o) {
    const pf = this.pixelFont, dpr = this.dpr;
    const unit = this.pixelUnit(o.size || 16);
    const lh = PIXEL_LINE * unit * (o.lineHeight || 1.25);
    const lines = this._pixelLines(str, unit, o.maxWidth);
    const total = (lines.length - 1) * lh, gh = PIXEL_GLYPH_H * unit;
    let by = y;
    switch (o.baseline || 'top') {
      case 'middle': by = y - gh / 2 - total / 2; break;
      case 'alphabetic': by = y - gh; break;
      case 'bottom': by = y - gh - total; break;
    }
    const color = packColor(o.color || '#ffffff', o.alpha ?? 1);
    let maxW = 0;
    for (const line of lines) {
      const w = this._pixelWidth(line, unit);
      maxW = Math.max(maxW, w);
      let px = x;
      if (o.align === 'center') px = x - w / 2; else if (o.align === 'right') px = x - w;
      px = Math.round(px * dpr) / dpr;
      const py = Math.round(by * dpr) / dpr;
      for (const ch of line) {
        const c = pf.cell(ch);
        if (c) {
          const gw = 5 * unit;
          this._quad([px, py, c.u0, c.v0, px + gw, py, c.u1, c.v0, px + gw, py + gh, c.u1, c.v1, px, py + gh, c.u0, c.v1],
            color, [0, 0, 0, 0], MODE_TEX, pf.texture.tex);
        }
        px += PIXEL_ADVANCE * unit;
      }
      by += lh;
    }
    return maxW;
  }

  // --- output --------------------------------------------------------------------

  _ensureIndices(quads) {
    if (quads <= this._iboQuads) return;
    let n = Math.max(1024, this._iboQuads);
    while (n < quads) n *= 2;
    const idx = new Uint32Array(n * 6);
    for (let i = 0, v = 0; i < n * 6; i += 6, v += 4) {
      idx[i] = v; idx[i + 1] = v + 1; idx[i + 2] = v + 2; idx[i + 3] = v; idx[i + 4] = v + 2; idx[i + 5] = v + 3;
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this._iboQuads = n;
  }

  /** Draw everything recorded since the last flush, then clear the recording. */
  flush() {
    const gl = this.gl;
    if (this._quads === 0) { this._cmds.length = 0; return; }
    gl.bindVertexArray(this.vao);
    this._ensureIndices(this._quads);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this._f.subarray(0, this._quads * 4 * FLOATS), gl.STREAM_DRAW);
    this.shader.use().set({ uView: [this.width, this.height], uTex: 0, uHard: this.hard ? 1 : 0 });
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
    const H = this.targetHeight || gl.drawingBufferHeight, dpr = this.dpr;
    for (const c of this._cmds) {
      if (!c.count) continue;
      if (c.blend === 'add') gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
      else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (c.clip) {
        gl.enable(gl.SCISSOR_TEST);
        const [x, y, w, h] = c.clip;
        gl.scissor(Math.floor(x * dpr), Math.floor(H - (y + h) * dpr), Math.ceil(w * dpr), Math.ceil(h * dpr));
      } else gl.disable(gl.SCISSOR_TEST);
      gl.bindTexture(gl.TEXTURE_2D, c.tex || this._white);
      gl.drawElements(gl.TRIANGLES, c.count * 6, gl.UNSIGNED_INT, c.start * 24);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
    this._quads = 0;
    this._cmds.length = 0;
  }
}
