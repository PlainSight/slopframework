import { RenderTarget } from './gl.js';
import { Batch2D } from './batch2d.js';
import { rgba } from './color.js';

/**
 * A low-resolution canvas for pixel-art games: draw into `batch` at a fixed
 * logical resolution (e.g. 320x180), then `present()` scales it up by a whole
 * number onto the screen (letterboxed), with nearest-neighbour filtering.
 * Shapes are hard-edged and the 'pixel' font is the default.
 *
 * @example
 * const view = new PixelView(app.gl, { width: 320, height: 180 });
 * app.run(() => {
 *   const b = view.begin('#1a1c2c');
 *   b.rect(10, 10, 40, 20, '#ff004d');
 *   b.text('HELLO', 160, 90, { size: 8, align: 'center' });
 *   view.end();
 *   view.present(app.batch, app.width, app.height, app.dpr);
 * });
 */
export class PixelView {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {{width: number, height: number, integer?: boolean, depth?: boolean}} o
   *   integer=false allows fractional scaling to fill more of the screen
   */
  constructor(gl, o) {
    this.gl = gl;
    this.width = o.width; this.height = o.height;
    this.integer = o.integer !== false;
    this.target = new RenderTarget(gl, o.width, o.height, { filter: 'nearest', depth: !!o.depth });
    /** Batch that draws into the low-res target (logical px, hard edges, pixel font). */
    this.batch = new Batch2D(gl, { defaultFont: 'pixel', hard: true });
    this.batch.resize(o.width, o.height, 1);
    this.batch.targetHeight = o.height;
    /** Where the view was last presented, in CSS px. */
    this.rect = { x: 0, y: 0, w: o.width, h: o.height, scale: 1 };
  }

  /** Change the logical resolution. @param {number} w @param {number} h */
  resize(w, h) {
    this.width = w; this.height = h;
    this.target.resize(w, h);
    this.batch.resize(w, h, 1);
    this.batch.targetHeight = h;
  }

  /**
   * Bind the target and clear it. Returns the batch to draw with.
   * @param {import('./color.js').ColorLike} [clear]
   */
  begin(clear = '#000000') {
    const gl = this.gl, c = rgba(clear);
    this.target.bind();
    gl.clearColor(c[0], c[1], c[2], c[3]);
    gl.clear(gl.COLOR_BUFFER_BIT | (this.target.depth ? gl.DEPTH_BUFFER_BIT : 0));
    return this.batch;
  }

  /** Flush the batch and restore the default framebuffer. */
  end() {
    const gl = this.gl;
    this.batch.flush();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  }

  /**
   * Draw the view scaled up and centred on the screen.
   * @param {Batch2D} screen batch drawing to the canvas (e.g. app.batch)
   * @param {number} sw screen width (CSS px) @param {number} sh screen height
   * @param {number} dpr device pixel ratio
   */
  present(screen, sw, sh, dpr) {
    let s = Math.min((sw * dpr) / this.width, (sh * dpr) / this.height);
    if (this.integer && s >= 1) s = Math.floor(s);
    const w = (this.width * s) / dpr, h = (this.height * s) / dpr;
    const x = Math.round(((sw - w) / 2) * dpr) / dpr, y = Math.round(((sh - h) / 2) * dpr) / dpr;
    this.rect = { x, y, w, h, scale: s / dpr };
    screen.image(this.target.texture, x, y, w, h, { flipY: true });
    return this.rect;
  }

  /** Screen (CSS px) to view coordinates. @param {number} x @param {number} y */
  toLocal(x, y) {
    const r = this.rect;
    return { x: (x - r.x) / r.scale, y: (y - r.y) / r.scale };
  }
}
