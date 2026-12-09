import { createGL } from '../gfx/gl.js';
import { Batch2D } from '../gfx/batch2d.js';
import { FontAtlas } from '../gfx/font.js';
import { Renderer3D } from '../gfx/renderer3d.js';
import { rgba } from '../gfx/color.js';
import { Input } from '../input/input.js';
import { Audio } from '../audio/audio.js';
import { UI } from '../ui/ui.js';
import { TextInputBridge } from '../ui/textinput.js';
import { defaultTheme } from '../ui/theme.js';

/**
 * @typedef {object} AppOptions
 * @property {HTMLCanvasElement} [canvas] defaults to a new full-window canvas
 * @property {import('../ui/theme.js').Theme} [theme]
 * @property {import('../gfx/color.js').ColorLike} [clearColor]
 * @property {number} [maxPixelRatio] cap devicePixelRatio (default 2)
 * @property {string[]} [fonts] CSS font specs to load before starting, e.g. ['16px "Press Start 2P"']
 * @property {boolean} [smoothText] false for pixel fonts (nearest filtering)
 */

/**
 * @typedef {object} FrameInfo
 * @property {number} dt seconds since last frame (clamped)
 * @property {number} time seconds since start
 * @property {number} width CSS px
 * @property {number} height CSS px
 */

/**
 * Everything a game needs, wired together.
 *
 * Each frame (`app.run(frame)`): input is polled, the canvas cleared, your
 * `frame` callback runs (draw 3D with app.r3d, record 2D with app.batch, call
 * UI widgets on app.ui), then the 2D batch and the UI are drawn on top.
 *
 * @example
 * import { createApp } from '../lib/slop/index.js';
 * const app = await createApp();
 * app.run(({ dt, width, height }) => {
 *   app.batch.rect(20, 20, 100, 100, '#f80', 12);
 *   if (app.ui.button('Hello')) console.log('clicked');
 * });
 */
export class App {
  /** @param {AppOptions} [o] */
  constructor(o = {}) {
    let canvas = o.canvas;
    if (!canvas) {
      canvas = document.createElement('canvas');
      document.body.appendChild(canvas);
      Object.assign(document.documentElement.style, { height: '100%', background: '#000' });
      Object.assign(document.body.style, { margin: '0', height: '100%', overflow: 'hidden', background: '#000' });
      Object.assign(canvas.style, { display: 'block', width: '100vw', height: '100vh', touchAction: 'none', outline: 'none' });
    }
    canvas.tabIndex = 0;
    this.canvas = canvas;
    this.gl = createGL(canvas);
    this.maxPixelRatio = o.maxPixelRatio ?? 2;
    this.clearColor = rgba(o.clearColor || '#0b0d12');
    this.width = 1; this.height = 1; this.dpr = 1;
    this.fonts = new FontAtlas(this.gl, { smooth: o.smoothText !== false });
    const theme = o.theme || defaultTheme;
    /** 2D batch for game drawing (flushed after your frame callback, before UI). */
    this.batch = new Batch2D(this.gl, { font: this.fonts, defaultFont: theme.font });
    /** Separate batch for UI so it always draws last. */
    this.uiBatch = new Batch2D(this.gl, { font: this.fonts, defaultFont: theme.font });
    this.r3d = new Renderer3D(this.gl);
    this.input = new Input(canvas);
    this.audio = new Audio();
    this.textInput = new TextInputBridge(canvas);
    this.ui = new UI({ batch: this.uiBatch, input: this.input, textInput: this.textInput, theme });
    this.time = 0;
    this.frameCount = 0;
    this.fps = 60;
    this._raf = 0;
    this._resize();
    new ResizeObserver(() => this._resize()).observe(canvas);
    window.addEventListener('resize', () => this._resize());
  }

  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio);
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, r.width), h = Math.max(1, r.height);
    this.width = w; this.height = h; this.dpr = dpr;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) { this.canvas.width = pw; this.canvas.height = ph; }
    this.batch.resize(w, h, dpr);
    this.uiBatch.resize(w, h, dpr);
  }

  /** Aspect ratio for 3D cameras. */
  get aspect() { return this.width / this.height; }

  /** Is the page fullscreen? */
  get fullscreen() { return !!document.fullscreenElement; }

  /**
   * Enter or leave fullscreen. Must be called from a user gesture (a click or
   * key press). With `lockKeys` (default) it also asks for a keyboard lock
   * (Chrome/Edge), which delivers even the shortcuts browsers normally keep
   * for themselves (Ctrl+W/T/N, Ctrl+Tab, Escape) to the game; the player
   * then holds Escape to leave fullscreen. Browsers without the Keyboard Lock
   * API just go fullscreen.
   * @param {boolean} [on] default: toggle
   * @param {{lockKeys?: boolean}} [o]
   */
  async setFullscreen(on = !this.fullscreen, { lockKeys = true } = {}) {
    const kb = /** @type {any} */ (navigator).keyboard;
    if (!on) {
      if (kb && kb.unlock) kb.unlock();
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      return;
    }
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    if (lockKeys && kb && kb.lock && document.fullscreenElement) await kb.lock().catch(() => {});
    this.canvas.focus();
  }

  /**
   * Start the frame loop.
   * @param {(f: FrameInfo) => void} frame
   */
  run(frame) {
    let last = performance.now();
    const tick = (now) => {
      this._raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      this.time += dt;
      this.frameCount++;
      if (dt > 0) this.fps += (1 / dt - this.fps) * 0.05;
      const gl = this.gl;
      this.input.update();
      this.ui.begin(dt, this.width, this.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(this.clearColor[0], this.clearColor[1], this.clearColor[2], 1);
      gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      try {
        frame({ dt, time: this.time, width: this.width, height: this.height });
      } catch (e) {
        console.error(e);
      }
      this.r3d.end();
      this.batch.flush();
      this.ui.end();
      this.uiBatch.flush();
      this.input.endFrame();
    };
    this._raf = requestAnimationFrame(tick);
  }

  stop() { cancelAnimationFrame(this._raf); }
}

/**
 * Create an App, waiting for any requested web fonts first.
 * @param {AppOptions} [o]
 */
export async function createApp(o = {}) {
  if (o.fonts && document.fonts) await Promise.all(o.fonts.map((f) => document.fonts.load(f)));
  return new App(o);
}
