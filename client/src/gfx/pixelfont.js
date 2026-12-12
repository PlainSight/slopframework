import { Texture } from './gl.js';

// 5x7 capitals-only bitmap font. Each glyph is 7 base-32 digits, one per row
// (5 bits, MSB = leftmost pixel). Lowercase is drawn as uppercase. Also
// arrows, a few symbols, and · × — … ’ for ordinary UI text.
const CHARS = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:;!?'\"-+=*/\\()[]<>_#%&@$^|~`{}\u2190\u2192\u2191\u2193\u25b6\u25c0\u2665\u2605\u2198\u2199\u2197\u2196\u2022\u00b7\u00d7\u2014\u2026\u2019";
const DATA = "0000000ehhvhhhuhhuhhuehgggheuhhhhhuvgguggvvggugggehgnhhfhhhvhhhe44444e72222ichikokihggggggvhrllhhhhhpljhhehhhhheuhhugggehhhliduhhukihfgge11uv444444hhhhhhehhhhha4hhhlllahha4ahhhha4444v1248gvehjlphe4c4444eeh1248vv2421he26aiv22vgu11he68guhhev124888ehhehheehhf12c00000cc0000c480cc0cc00cc0c484444404eh124044480000aaa0000000v000044v44000v0v0004lel4001248g00g8421024888428422248e88888ee22222e248g8428421248000000vaavavaaop248j3cik8lidehnlnge4fke5u44ah00004444444008l20084000003448443o44244o048v840042v2404el44400444le48cefec826eue620avve4044veah00g85370012kos007358g00sok21000eee0000040000ha4ah0000v000000000l4480000";

/** Font pixels: glyph cell advance, glyph height and line height. */
export const PIXEL_ADVANCE = 6, PIXEL_GLYPH_H = 7, PIXEL_LINE = 8;
const COLS = 16;

/**
 * Built-in bitmap font for chunky pixel-art text. Use it by passing
 * `font: 'pixel'` to Batch2D text calls (or a theme with font 'pixel').
 * Text is drawn at whole multiples of the font pixel so it stays crisp:
 * `size` is the line height in CSS px (8 = 1x, 16 = 2x, 24 = 3x...).
 */
export class PixelFont {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    const rows = Math.ceil(CHARS.length / COLS);
    const W = COLS * PIXEL_ADVANCE, H = rows * PIXEL_LINE;
    const px = new Uint8Array(W * H * 4);
    /** @type {Map<string, number>} */
    this.index = new Map();
    let i = 0;
    for (const ch of CHARS) {
      this.index.set(ch, i);
      const cx = (i % COLS) * PIXEL_ADVANCE, cy = Math.floor(i / COLS) * PIXEL_LINE;
      for (let y = 0; y < PIXEL_GLYPH_H; y++) {
        const bits = parseInt(DATA[i * 7 + y], 32);
        for (let x = 0; x < 5; x++) {
          if (!(bits & (16 >> x))) continue;
          const o = ((cy + y) * W + cx + x) * 4;
          px[o] = px[o + 1] = px[o + 2] = px[o + 3] = 255;
        }
      }
      i++;
    }
    this.width = W; this.height = H;
    this.texture = new Texture(gl, { width: W, height: H, data: px }, { filter: 'nearest' });
  }

  /** Atlas cell for a character (uv rect), or null for blanks. @param {string} ch */
  cell(ch) {
    let i = this.index.get(ch);
    if (i === undefined) i = this.index.get(ch.toUpperCase());
    if (i === undefined) i = this.index.get('?');
    if (i === 0) return null; // space
    const idx = /** @type {number} */ (i);
    const x = (idx % COLS) * PIXEL_ADVANCE, y = Math.floor(idx / COLS) * PIXEL_LINE;
    return { u0: x / this.width, v0: y / this.height, u1: (x + 5) / this.width, v1: (y + PIXEL_GLYPH_H) / this.height };
  }

  /**
   * Device pixels per font pixel for a CSS size.
   * @param {number} size CSS px line height @param {number} dpr
   */
  static scale(size, dpr) { return Math.max(1, Math.round((size * dpr) / PIXEL_LINE)); }
}
