import { Texture } from './gl.js';

/**
 * @typedef {{page: number, u0: number, v0: number, u1: number, v1: number,
 *   w: number, h: number, xoff: number, yoff: number, adv: number}} Glyph
 * All sizes in device pixels.
 */

/**
 * Runtime glyph atlas. Glyphs are rasterised on demand from any CSS font with
 * an offscreen 2D canvas and packed into RGBA atlas pages (white + alpha).
 * Web fonts must be loaded before use: `await document.fonts.load('16px MyFont')`.
 */
export class FontAtlas {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {{pageSize?: number, smooth?: boolean}} [opts] smooth=false for pixel fonts
   */
  constructor(gl, { pageSize = 1024, smooth = true } = {}) {
    this.gl = gl;
    this.pageSize = pageSize;
    this.smooth = smooth;
    /** @type {Texture[]} */
    this.pages = [];
    /** @type {Map<string, Glyph>} */
    this.glyphs = new Map();
    /** @type {Map<string, {ascent: number, descent: number}>} */
    this._metrics = new Map();
    this._x = 0; this._y = 0; this._row = 0;
    const mk = (w, h) => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));
    this._measure = /** @type {CanvasRenderingContext2D} */ (mk(8, 8).getContext('2d'));
    this._scratch = mk(64, 64);
    this._sctx = /** @type {CanvasRenderingContext2D} */ (this._scratch.getContext('2d', { willReadFrequently: false }));
    this._newPage();
  }

  _newPage() {
    const s = this.pageSize;
    this.pages.push(new Texture(this.gl, { width: s, height: s, data: new Uint8Array(s * s * 4) }, { filter: this.smooth ? 'linear' : 'nearest' }));
    this._x = 1; this._y = 1; this._row = 0;
  }

  /** @param {string} family @param {string|number} weight @param {number} px */
  static css(family, weight, px) { return `${weight} ${px}px ${family}`; }

  /** Ascent/descent (device px) for a font string. @param {string} font */
  metrics(font) {
    let m = this._metrics.get(font);
    if (m) return m;
    const ctx = this._measure;
    ctx.font = font;
    const tm = ctx.measureText('Mgjy');
    const px = parseFloat(font.split(' ').find((p) => p.endsWith('px')) || '16');
    m = {
      ascent: tm.fontBoundingBoxAscent ?? px * 0.8,
      descent: tm.fontBoundingBoxDescent ?? px * 0.2,
    };
    this._metrics.set(font, m);
    return m;
  }

  /** Advance width (device px) of a string. @param {string} font @param {string} s */
  advance(font, s) {
    let w = 0;
    for (const ch of s) w += this.glyph(font, ch).adv;
    return w;
  }

  /**
   * @param {string} font CSS font string with px size (device px)
   * @param {string} ch a single code point
   * @returns {Glyph}
   */
  glyph(font, ch) {
    const key = font + '\u0000' + ch;
    let g = this.glyphs.get(key);
    if (g) return g;
    const ctx = this._measure;
    ctx.font = font;
    const tm = ctx.measureText(ch);
    const pad = 2;
    const left = Math.ceil(tm.actualBoundingBoxLeft || 0);
    const right = Math.ceil(tm.actualBoundingBoxRight || tm.width);
    const asc = Math.ceil(tm.actualBoundingBoxAscent || 0);
    const desc = Math.ceil(tm.actualBoundingBoxDescent || 0);
    const w = left + right + pad * 2;
    const h = asc + desc + pad * 2;
    if (ch.trim() === '' || w <= pad * 2 || h <= pad * 2) {
      g = { page: 0, u0: 0, v0: 0, u1: 0, v1: 0, w: 0, h: 0, xoff: 0, yoff: 0, adv: tm.width };
      this.glyphs.set(key, g);
      return g;
    }
    const S = this.pageSize;
    if (this._x + w + 1 > S) { this._x = 1; this._y += this._row + 1; this._row = 0; }
    if (this._y + h + 1 > S) this._newPage();
    const x = this._x, y = this._y;
    this._x += w + 1;
    this._row = Math.max(this._row, h);

    const c = this._scratch;
    c.width = w; c.height = h; // also clears
    const sc = this._sctx;
    sc.font = font;
    sc.textBaseline = 'alphabetic';
    sc.fillStyle = '#fff';
    sc.fillText(ch, pad + left, pad + asc);
    const gl = this.gl;
    const page = this.pages.length - 1;
    gl.bindTexture(gl.TEXTURE_2D, this.pages[page].tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, /** @type {any} */ (c));
    g = { page, u0: x / S, v0: y / S, u1: (x + w) / S, v1: (y + h) / S, w, h, xoff: -left - pad, yoff: -asc - pad, adv: tm.width };
    this.glyphs.set(key, g);
    return g;
  }
}
