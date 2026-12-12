// Pixel-art sprites in a 3D scene: paint small images in code (PixelImage),
// pack them into one texture (SpriteAtlas), and draw them as camera-facing,
// alpha-tested billboards (SpriteBatch3D + Renderer3D.drawSprites) that sit
// on the ground, write depth and cast shaped shadows.
import { Texture } from './gl.js';
import { Mesh } from './renderer3d.js';
import { rgba } from './color.js';

/** @typedef {import('./color.js').ColorLike} ColorLike */

/** Colour → [r, g, b, a] bytes. @param {ColorLike} c */
function bytes(c) {
  const v = rgba(c);
  return [Math.round(v[0] * 255), Math.round(v[1] * 255), Math.round(v[2] * 255), Math.round(v[3] * 255)];
}

/**
 * A small RGBA image painted in code: shapes, then an outline and edge
 * shading, for chunky handheld-style sprites. Coordinates are pixels, (0, 0)
 * top left. Works without WebGL (tests, tools).
 * @example
 * const im = new PixelImage(24, 24);
 * im.ellipse(12, 14, 8, 7, '#f6a54a');
 * im.shade('#f6a54a', '#ffd394', '#c06a2a');
 * im.outline('#2a1a10');
 */
export class PixelImage {
  /** @param {number} w @param {number} h */
  constructor(w, h) {
    this.w = w; this.h = h;
    this.data = new Uint8Array(w * h * 4);
  }

  /** @returns {number} packed 0xRRGGBBAA, 0 if empty or outside */
  get(x, y) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0;
    const i = (y * this.w + x) * 4, d = this.data;
    return ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0;
  }
  /** Is the pixel painted (alpha > 0)? */
  solid(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h && this.data[(y * this.w + x) * 4 + 3] > 0; }

  /** @param {ColorLike|null} c null clears */
  set(x, y, c) {
    x |= 0; y |= 0;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return this;
    const i = (y * this.w + x) * 4, b = c === null ? [0, 0, 0, 0] : bytes(c);
    this.data[i] = b[0]; this.data[i + 1] = b[1]; this.data[i + 2] = b[2]; this.data[i + 3] = b[3];
    return this;
  }

  rect(x, y, w, h, c) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.set(i, j, c);
    return this;
  }

  /** Filled ellipse centred at (cx, cy) (half-pixel centres allowed). */
  ellipse(cx, cy, rx, ry, c) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) this.set(x, y, c);
    }
    return this;
  }

  /** Filled polygon (even-odd) through pixel-space points [[x, y], ...]. */
  poly(pts, c) {
    let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity;
    for (const p of pts) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); }
    for (let y = Math.floor(y0); y <= Math.ceil(y1); y++) for (let x = Math.floor(x0); x <= Math.ceil(x1); x++) {
      const px = x + 0.5, py = y + 0.5;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i], b = pts[j];
        if ((a[1] > py) !== (b[1] > py) && px < ((b[0] - a[0]) * (py - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
      }
      if (inside) this.set(x, y, c);
    }
    return this;
  }

  /** Line (Bresenham), optionally thicker. */
  line(x0, y0, x1, y1, c, width = 1) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      if (width > 1) this.rect(x0 - ((width - 1) >> 1), y0 - ((width - 1) >> 1), width, width, c); else this.set(x0, y0, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
    return this;
  }

  /** Mirror the left half onto the right (for symmetric designs). */
  mirror() {
    const half = this.w >> 1;
    for (let y = 0; y < this.h; y++) for (let x = 0; x < half; x++) {
      const a = (y * this.w + x) * 4, b = (y * this.w + (this.w - 1 - x)) * 4;
      for (let k = 0; k < 4; k++) this.data[b + k] = this.data[a + k];
    }
    return this;
  }

  /**
   * Shade every pixel of colour `base`: pixels on its upper-left edge become
   * `light`, those on its lower-right edge (up to `depth` px in) `dark`.
   * The edge is wherever the neighbour is not `base` (another colour or empty).
   */
  shade(base, light, dark, depth = 1) {
    const key = packOf(base), L = light == null ? null : bytes(light), D = bytes(dark);
    /** @type {[number, number, number[]][]} */
    const out = [];
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (this.get(x, y) !== key) continue;
      let isDark = false;
      for (let k = 1; k <= depth && !isDark; k++) if (this.get(x + k, y + k) !== key || this.get(x, y + k) !== key) isDark = true;
      const isLight = !isDark && (this.get(x - 1, y - 1) !== key || this.get(x, y - 1) !== key);
      if (isDark) out.push([x, y, D]); else if (isLight && L) out.push([x, y, L]);
    }
    for (const [x, y, b] of out) {
      const j = (y * this.w + x) * 4;
      this.data[j] = b[0]; this.data[j + 1] = b[1]; this.data[j + 2] = b[2]; this.data[j + 3] = b[3];
    }
    return this;
  }

  /** Draw a 1 px outline in empty pixels next to painted ones (4-neighbours, or 8 with diagonal). */
  outline(c, diagonal = false) {
    const marks = [];
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (this.solid(x, y)) continue;
      let n = this.solid(x - 1, y) || this.solid(x + 1, y) || this.solid(x, y - 1) || this.solid(x, y + 1);
      if (!n && diagonal) n = this.solid(x - 1, y - 1) || this.solid(x + 1, y - 1) || this.solid(x - 1, y + 1) || this.solid(x + 1, y + 1);
      if (n) marks.push(x, y);
    }
    for (let i = 0; i < marks.length; i += 2) this.set(marks[i], marks[i + 1], c);
    return this;
  }

  /** Replace one colour with another everywhere. */
  recolor(from, to) {
    const key = packOf(from), b = bytes(to);
    for (let i = 0; i < this.data.length; i += 4) {
      const d = this.data;
      if ((((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0) === key) { d[i] = b[0]; d[i + 1] = b[1]; d[i + 2] = b[2]; d[i + 3] = b[3]; }
    }
    return this;
  }

  /** Copy another image onto this one at (dx, dy), skipping empty pixels; optionally mirrored. */
  blit(src, dx = 0, dy = 0, flipX = false) {
    for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
      const sx = flipX ? src.w - 1 - x : x, i = (y * src.w + sx) * 4;
      if (!src.data[i + 3]) continue;
      const tx = dx + x, ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= this.w || ty >= this.h) continue;
      const j = (ty * this.w + tx) * 4;
      for (let k = 0; k < 4; k++) this.data[j + k] = src.data[i + k];
    }
    return this;
  }

  clone() { const c = new PixelImage(this.w, this.h); c.data.set(this.data); return c; }
}

/** @param {ColorLike} c */
function packOf(c) { const b = bytes(c); return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0; }

/** @typedef {{u0: number, v0: number, u1: number, v1: number, w: number, h: number}} SpriteFrame */

/**
 * Packs named PixelImages into one texture (shelf packing, 1 px gutters
 * that repeat each image's edge, nearest filtering).
 */
export class SpriteAtlas {
  /**
   * @param {WebGL2RenderingContext|null} gl null builds the pixels only (tests)
   * @param {Record<string, PixelImage>} images @param {{width?: number}} [opts]
   */
  constructor(gl, images, opts = {}) {
    const W = opts.width || 1024, pad = 1;
    const names = Object.keys(images).sort((a, b) => images[b].h - images[a].h || (a < b ? -1 : 1));
    /** @type {Record<string, SpriteFrame>} */
    this.frames = {};
    /** @type {[string, number, number][]} */
    const place = [];
    let x = 0, y = 0, rowH = 0;
    for (const n of names) {
      const im = images[n];
      if (x + im.w + pad * 2 > W) { x = 0; y += rowH; rowH = 0; }
      place.push([n, x + pad, y + pad]);
      x += im.w + pad * 2; rowH = Math.max(rowH, im.h + pad * 2);
    }
    let H = 1;
    while (H < y + rowH) H *= 2;
    this.width = W; this.height = H;
    this.data = new Uint8Array(W * H * 4);
    for (const [n, px, py] of place) {
      const im = images[n];
      for (let j = -pad; j < im.h + pad; j++) for (let i = -pad; i < im.w + pad; i++) {
        const sx = Math.min(im.w - 1, Math.max(0, i)), sy = Math.min(im.h - 1, Math.max(0, j));
        const s = (sy * im.w + sx) * 4, d = ((py + j) * W + px + i) * 4;
        for (let k = 0; k < 4; k++) this.data[d + k] = im.data[s + k];
      }
      this.frames[n] = { u0: px / W, v0: py / H, u1: (px + im.w) / W, v1: (py + im.h) / H, w: im.w, h: im.h };
    }
    /** @type {Texture|null} */
    this.texture = gl ? new Texture(gl, { width: W, height: H, data: this.data }, { filter: 'nearest' }) : null;
  }
}

/**
 * Per-frame list of billboard sprites for Renderer3D.drawSprites. Each sprite
 * stands on its anchor point (bottom centre) and faces the camera.
 * @example
 * const batch = new SpriteBatch3D(gl, atlas.texture);
 * batch.clear();
 * batch.add(atlas.frames.hero, x, groundY, z, 1 / 16, { flip: facingLeft });
 * r3d.drawSprites(batch);
 */
export class SpriteBatch3D {
  /** @param {WebGL2RenderingContext} gl @param {Texture} texture @param {number} [capacity] */
  constructor(gl, texture, capacity = 256) {
    this.texture = texture;
    this.mesh = new Mesh(gl, {
      positions: [-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0],
      indices: [0, 1, 2, 0, 2, 3],
    });
    this.data = new Float32Array(capacity * 16);
    this.count = 0;
    this._dirty = true;
  }

  clear() { this.count = 0; this._dirty = true; return this; }

  /**
   * @param {SpriteFrame} f atlas frame
   * @param {number} x @param {number} y @param {number} z anchor (bottom centre), world units
   * @param {number} scale world units per pixel
   * @param {{flip?: boolean, color?: number[], emissive?: number, sx?: number, sy?: number}} [o]
   *   color: [r, g, b, a] tint; sx/sy stretch (squash and stretch)
   */
  add(f, x, y, z, scale, o = {}) {
    if ((this.count + 1) * 16 > this.data.length) {
      const d = new Float32Array(this.data.length * 2); d.set(this.data); this.data = d;
    }
    const d = this.data, i = this.count * 16, c = o.color || [1, 1, 1, 1];
    d[i] = x; d[i + 1] = y; d[i + 2] = z; d[i + 3] = o.emissive || 0;
    d[i + 4] = f.w * scale * (o.sx || 1); d[i + 5] = f.h * scale * (o.sy || 1); d[i + 6] = o.flip ? 1 : 0; d[i + 7] = 0;
    d[i + 8] = c[0]; d[i + 9] = c[1]; d[i + 10] = c[2]; d[i + 11] = c[3] ?? 1;
    d[i + 12] = f.u0; d[i + 13] = f.v0; d[i + 14] = f.u1; d[i + 15] = f.v1;
    this.count++;
    this._dirty = true;
    return this;
  }

  /** Upload to the GPU if changed (drawSprites calls this). */
  upload() {
    if (!this._dirty) return;
    this.mesh.setInstances(this.data, this.count);
    this._dirty = false;
  }
}
