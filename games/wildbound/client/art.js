// Wildbound pixel art, painted in code: 30 critters, tamers, orbs and item
// icons. Each body part is painted on its own layer, shaded (light upper-left
// edge, dark lower-right) and outlined, then layered back to front, which gives
// the chunky handheld look with inner outlines. Critters face left, three-quarter
// view; the renderer mirrors them when they walk right.
// paintAll(PixelImage) takes the image class so it also runs under Node (previews).

/** @typedef {any} Img */

const OUT = '#20182a';

function hex(c) { const n = parseInt(c.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function toHex(r, g, b) { return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join(''); }
/** Lighten (t > 0, towards a warm white) or darken (t < 0, towards a cool dark). */
function tone(c, t) {
  const [r, g, b] = hex(c);
  if (t > 0) return toHex(r + (255 - r) * t, g + (250 - g) * t, b + (230 - b) * t);
  t = -t;
  return toHex(r * (1 - t) + 30 * t, g * (1 - t) + 20 * t, b * (1 - t) + 50 * t);
}
const L = (c) => tone(c, 0.38), D = (c) => tone(c, -0.32);

/** A sprite under construction. */
class Sprite {
  /** back: paint the view from behind (no face, belly or muzzle; parts marked `face` are skipped). */
  constructor(PI, w, h = w, back = false) {
    this.PI = PI; this.w = w; this.h = h; this.img = new PI(w, h); this.back = back;
    /** @type {Map<string, string>} colours repainted in the back view (a pale belly becomes the body colour) */
    this.swaps = new Map();
  }
  /** In the back view, paint `from` as `to`. */
  swap(from, to) { if (this.back && from && to) this.swaps.set(from, to); return this; }
  /**
   * Paint one part on its own layer, shade its colours and outline it, then put it in front of what is there.
   * @param {(l: Img) => void} draw @param {string[]} colors colours to shade @param {{outline?: string|null, depth?: number}} [o]
   */
  part(draw, colors, o = {}) {
    if (this.back && o.face) return this;
    const l = new this.PI(this.w, this.h);
    if (this.swaps.size) { const set = l.set.bind(l), sw = this.swaps; l.set = (x, y, c) => set(x, y, typeof c === 'string' && sw.has(c) ? sw.get(c) : c); }
    draw(l);
    for (const c of colors) l.shade(c, L(c), D(c), o.depth || 1);
    if (o.outline !== null) l.outline(o.outline || OUT);
    this.img.blit(l);
    return this;
  }
  /** Detail pixels on top (no shading). */
  px(pts, c) { if (!this.back) for (const [x, y] of pts) this.img.set(x, y, c); return this; }
  /** An eye: 'dot' (2 tall), 'big' (3×3 with a shine), 'slit', 'happy' (closed arc), 'glow'. */
  eye(x, y, style = 'dot', c = OUT) {
    const I = this.img;
    if (this.back) return this;
    if (style === 'dot') { I.set(x, y, c); I.set(x, y + 1, c); I.set(x, y, '#ffffff'); I.set(x, y + 1, c); }
    else if (style === 'big') { I.rect(x, y, 2, 3, c); I.set(x, y, '#ffffff'); I.set(x - 1, y + 1, c); I.set(x + 2, y + 1, c); }
    else if (style === 'slit') { I.set(x, y, c); I.set(x + 1, y, c); I.set(x, y + 1, c); }
    else if (style === 'happy') { I.set(x - 1, y + 1, c); I.set(x, y, c); I.set(x + 1, y + 1, c); }
    else if (style === 'glow') { I.rect(x, y, 2, 2, c); I.set(x, y, '#ffffff'); }
    return this;
  }
}

// Shape helpers on a layer.
const tri = (l, a, b, c, col) => l.poly([a, b, c], col);
const blob = (l, cx, cy, rx, ry, c) => l.ellipse(cx, cy, rx, ry, c);

// --- critters ------------------------------------------------------------------------------------

/** Four-legged critter facing left. */
function quad(sp, o) {
  const { cx = 16, by = 29, body = [7, 5], head = 6, c, belly, legLen = 4, ears, tail } = o;
  const bx = cx + 2, byc = by - legLen - body[1] + 1, hx = cx - body[0] + 1, hy = byc - 3;
  sp.swap(belly, c).swap(o.muzzle, c);
  if (tail) sp.part(tail, [c, o.tailColor || c]);
  // Far legs (darker).
  sp.part((l) => { l.rect(bx + body[0] - 4, by - legLen - 1, 2, legLen + 1, D(c)); l.rect(bx - body[0] + 3, by - legLen - 1, 2, legLen + 1, D(c)); }, [D(c)]);
  sp.part((l) => { blob(l, bx, byc, body[0], body[1], c); if (belly) blob(l, bx - 1, byc + 2, body[0] - 2, body[1] - 2, belly); }, belly ? [c, belly] : [c]);
  sp.part((l) => { l.rect(bx + body[0] - 6, by - legLen, 2, legLen, c); l.rect(bx - body[0] + 1, by - legLen, 2, legLen, c); }, [c]);
  if (ears) sp.part((l) => ears(l, hx, hy), [o.earColor || c]);
  sp.part((l) => { blob(l, hx, hy, head, head - 1, c); if (o.muzzle) blob(l, hx - head + 2, hy + 2, 3, 2, o.muzzle); }, o.muzzle ? [c, o.muzzle] : [c]);
  return { hx, hy, bx, by: byc };
}

/** Upright critter: round body, stubby feet, a head on top (or none for chibi blobs). */
function biped(sp, o) {
  const { cx = 16, by = 29, body = [7, 7], c, belly, head = 0, feet = c } = o;
  const byc = by - body[1] - 1;
  sp.swap(belly, c);
  sp.part((l) => { blob(l, cx - 4, by - 1, 3, 2, feet); blob(l, cx + 4, by - 1, 3, 2, feet); }, [feet]);
  sp.part((l) => { blob(l, cx, byc, body[0], body[1], c); if (belly) blob(l, cx - 1, byc + 2, body[0] - 3, body[1] - 3, belly); }, belly ? [c, belly] : [c]);
  let hy = byc;
  if (head) { hy = byc - body[1] - head + 3; sp.part((l) => blob(l, cx - 1, hy, head + 1, head, c), [c]); }
  return { cx, hy, by: byc };
}

/** Round bird facing left. */
function bird(sp, o) {
  const { cx = 16, by = 29, body = [8, 7], c, belly, wing = D(o.c), beak = '#f2b33d' } = o;
  const byc = by - body[1] - 2;
  sp.swap(belly, c);
  sp.part((l) => { l.rect(cx - 3, by - 3, 1, 3, beak); l.rect(cx + 2, by - 3, 1, 3, beak); l.rect(cx - 4, by - 1, 3, 1, beak); l.rect(cx + 1, by - 1, 3, 1, beak); }, [], { outline: null });
  if (o.tail) sp.part(o.tail, [c]);
  sp.part((l) => { blob(l, cx, byc, body[0], body[1], c); if (belly) blob(l, cx - 2, byc + 2, body[0] - 3, body[1] - 3, belly); }, belly ? [c, belly] : [c]);
  sp.part((l) => l.poly([[cx + 1, byc - 1], [cx + body[0] + 2, byc + 1], [cx + body[0] - 1, byc + 5], [cx + 1, byc + 4]], wing), [wing]);
  sp.part((l) => tri(l, [cx - body[0] - 3, byc - 1], [cx - body[0] + 2, byc - 3], [cx - body[0] + 2, byc + 1], beak), [beak], { face: true });
  return { cx, by: byc };
}

const SPECIES_ART = [
  // 0 Pipkit — fox cub
  (sp) => {
    const c = '#e8a25a';
    const p = quad(sp, {
      c, belly: '#fbe3c0', muzzle: '#fbe3c0', body: [7, 5], head: 6,
      ears: (l, hx, hy) => { tri(l, [hx - 6, hy - 2], [hx - 4, hy - 10], [hx - 1, hy - 4], c); tri(l, [hx + 1, hy - 4], [hx + 4, hy - 10], [hx + 5, hy - 2], c); },
      tail: (l) => { l.poly([[24, 17], [30, 10], [31, 15], [26, 21]], c); l.poly([[29, 10], [31, 9], [31, 13]], '#fbe3c0'); },
    });
    sp.eye(p.hx - 3, p.hy - 1, 'big').px([[p.hx - 6, p.hy + 2]], OUT);
  },
  // 1 Burrowl — owl
  (sp) => {
    const c = '#9a7350';
    const p = bird(sp, { c, belly: '#e9d3a8', body: [9, 8], beak: '#f2c14e' });
    sp.part((l) => { tri(l, [p.cx - 7, p.by - 6], [p.cx - 5, p.by - 11], [p.cx - 2, p.by - 7], c); tri(l, [p.cx + 2, p.by - 7], [p.cx + 5, p.by - 11], [p.cx + 7, p.by - 6], c); }, [c]);
    sp.part((l) => { blob(l, p.cx - 4, p.by - 2, 3, 3, '#f7ecd0'); blob(l, p.cx + 3, p.by - 2, 3, 3, '#f7ecd0'); }, ['#f7ecd0'], { face: true });
    sp.eye(p.cx - 5, p.by - 3, 'big').eye(p.cx + 2, p.by - 3, 'big');
  },
  // 2 Mossmole — mole with a leaf tuft
  (sp) => {
    const c = '#7a5a48';
    const p = biped(sp, { c, belly: '#c9a07e', body: [9, 7], feet: '#e8a4a0' });
    sp.part((l) => { blob(l, p.cx - 8, p.by + 1, 3, 2, '#e8a4a0'); }, ['#e8a4a0']);
    sp.part((l) => { l.poly([[p.cx - 1, p.by - 6], [p.cx - 6, p.by - 13], [p.cx - 1, p.by - 11]], '#5fc24a'); l.poly([[p.cx, p.by - 6], [p.cx + 6, p.by - 14], [p.cx + 2, p.by - 9]], '#5fc24a'); l.line(p.cx, p.by - 6, p.cx, p.by - 10, '#3f8a34'); }, ['#5fc24a']);
    sp.eye(p.cx - 5, p.by - 2, 'happy').eye(p.cx + 1, p.by - 2, 'happy').px([[p.cx - 10, p.by], [p.cx - 10, p.by + 1]], OUT);
  },
  // 3 Puddlepup — water puppy
  (sp) => {
    const c = '#5aa8e8';
    const p = quad(sp, {
      c, belly: '#d6efff', muzzle: '#d6efff', body: [7, 5], head: 6,
      ears: (l, hx, hy) => { blob(l, hx - 6, hy + 1, 2, 4, '#3b6fb0'); blob(l, hx + 5, hy, 2, 4, '#3b6fb0'); }, earColor: '#3b6fb0',
      tail: (l) => { l.poly([[24, 18], [29, 12], [31, 13], [27, 20]], c); },
    });
    sp.px([[p.hx - 1, p.hy - 6], [p.hx, p.hy - 7], [p.hx + 1, p.hy - 6]], '#3b6fb0');
    sp.eye(p.hx - 3, p.hy - 1, 'big').px([[p.hx - 6, p.hy + 2], [p.hx - 5, p.hy + 4], [p.hx - 4, p.hy + 4]], OUT);
  },
  // 4 Cindermouse — mouse with a flame tail
  (sp) => {
    const c = '#d8584a';
    const p = quad(sp, {
      c, belly: '#ffd7a8', body: [7, 5], head: 6, legLen: 3,
      ears: (l, hx, hy) => { blob(l, hx - 4, hy - 6, 3, 3, c); blob(l, hx + 4, hy - 6, 3, 3, c); },
      tail: (l) => { l.line(23, 22, 28, 15, '#a33a32', 2); blob(l, 28, 11, 3, 4, '#ffb52e'); blob(l, 28, 12, 2, 2, '#fff0a0'); },
      tailColor: '#ffb52e',
    });
    sp.px([[p.hx - 4, p.hy - 6], [p.hx + 4, p.hy - 6]], '#ffb0a0');
    sp.eye(p.hx - 3, p.hy - 1, 'big').px([[p.hx - 7, p.hy + 1]], '#ff9090');
  },
  // 5 Zapbug — beetle
  (sp) => {
    const c = '#f2cf3a';
    sp.part((l) => { for (let i = 0; i < 3; i++) { l.line(9 + i * 6, 22, 7 + i * 6, 28, OUT); l.line(13 + i * 6, 22, 15 + i * 6, 28, OUT); } }, [], { outline: null });
    sp.part((l) => blob(l, 17, 20, 10, 7, c), [c]);
    sp.part((l) => { l.line(17, 13, 17, 26, '#8a6a10'); blob(l, 12, 19, 2, 2, '#2a2a40'); blob(l, 22, 19, 2, 2, '#2a2a40'); }, [], { outline: null });
    sp.part((l) => blob(l, 7, 20, 4, 4, '#3a3a50'), ['#3a3a50']);
    sp.part((l) => { l.line(5, 17, 2, 10, OUT); l.line(7, 16, 8, 9, OUT); }, [], { outline: null });
    sp.px([[2, 10], [8, 9]], '#fff36a').eye(5, 19, 'glow', '#fff36a');
  },
  // 6 Pebblit — rock blob
  (sp) => {
    const c = '#a39a8a';
    sp.part((l) => { l.poly([[5, 28], [4, 18], [9, 10], [18, 8], [26, 12], [28, 20], [27, 28]], c); }, [c], { depth: 2 });
    sp.part((l) => { blob(l, 20, 13, 3, 2, '#8a8070'); blob(l, 9, 22, 2, 2, '#8a8070'); }, ['#8a8070'], { outline: null });
    sp.part((l) => { blob(l, 10, 30, 3, 1.5, '#7a7062'); blob(l, 22, 30, 3, 1.5, '#7a7062'); }, ['#7a7062']);
    sp.eye(10, 17, 'big').eye(17, 17, 'big').px([[12, 23], [13, 24], [14, 24], [15, 23]], OUT);
  },
  // 7 Breezel — weasel with a wind tail
  (sp) => {
    const c = '#f0f2f4';
    const p = quad(sp, {
      c, belly: '#ffffff', body: [8, 4], head: 5, legLen: 3, cx: 15,
      ears: (l, hx, hy) => { tri(l, [hx - 4, hy - 3], [hx - 3, hy - 8], [hx, hy - 4], c); tri(l, [hx + 1, hy - 4], [hx + 3, hy - 8], [hx + 4, hy - 3], c); },
      tail: (l) => { l.poly([[23, 20], [27, 14], [31, 11], [29, 16], [31, 18], [26, 22]], '#9fd9e6'); },
      tailColor: '#9fd9e6',
    });
    sp.px([[p.hx - 4, p.hy - 5], [p.hx + 3, p.hy - 5]], '#9fd9e6');
    sp.eye(p.hx - 2, p.hy - 1, 'slit').px([[p.hx - 5, p.hy + 1]], OUT);
  },
  // 8 Frostling — snow spirit
  (sp) => {
    const c = '#dff4ff';
    sp.part((l) => { l.poly([[16, 2], [19, 9], [26, 8], [22, 14], [27, 21], [19, 20], [16, 29], [13, 20], [5, 21], [10, 14], [6, 8], [13, 9]], '#9fd7f7'); }, ['#9fd7f7']);
    sp.part((l) => blob(l, 16, 16, 7, 7, c), [c]);
    sp.eye(12, 14, 'big', '#2a4a8a').eye(18, 14, 'big', '#2a4a8a').px([[15, 19], [16, 20], [17, 19]], '#2a4a8a').px([[10, 18], [22, 18]], '#ffc0d0');
  },
  // 9 Gloomoth — moth
  (sp) => {
    const c = '#6b4a9a';
    sp.part((l) => { blob(l, 8, 13, 7, 8, c); blob(l, 24, 13, 7, 8, c); blob(l, 9, 24, 5, 4, '#4f3578'); blob(l, 23, 24, 5, 4, '#4f3578'); }, [c, '#4f3578']);
    sp.part((l) => { blob(l, 8, 12, 3, 3, '#d8b8ff'); blob(l, 24, 12, 3, 3, '#d8b8ff'); }, ['#d8b8ff'], { outline: null });
    sp.part((l) => blob(l, 16, 18, 4, 8, '#3a2a50'), ['#3a2a50']);
    sp.part((l) => { l.line(14, 10, 11, 4, OUT); l.line(18, 10, 21, 4, OUT); }, [], { outline: null });
    sp.eye(14, 14, 'glow', '#ff6ad5').eye(17, 14, 'glow', '#ff6ad5');
  },
  // 10 Snailstem — snail with a sapling
  (sp) => {
    sp.part((l) => { l.poly([[3, 29], [5, 22], [10, 20], [28, 25], [29, 29]], '#d8c27a'); }, ['#d8c27a']);
    sp.part((l) => { l.rect(4, 14, 4, 10, '#d8c27a'); }, ['#d8c27a']);
    sp.part((l) => { blob(l, 19, 19, 8, 8, '#a8683a'); }, ['#a8683a']);
    sp.part((l) => { l.line(13, 19, 19, 14, '#6a3a20'); l.line(19, 14, 24, 19, '#6a3a20'); l.line(24, 19, 19, 23, '#6a3a20'); }, [], { outline: null });
    sp.part((l) => { l.line(19, 11, 19, 6, '#6a4a2a', 1); blob(l, 16, 5, 3, 2, '#5fc24a'); blob(l, 22, 4, 3, 2, '#5fc24a'); }, ['#5fc24a']);
    sp.part((l) => { l.line(4, 13, 3, 9, OUT); l.line(7, 13, 8, 9, OUT); }, [], { outline: null });
    sp.eye(4, 16, 'dot').px([[3, 21], [4, 22]], OUT);
  },
  // 11 Minnowink — hopping fish
  (sp) => {
    const c = '#f08a4a';
    sp.part((l) => { l.poly([[22, 16], [30, 9], [29, 17], [30, 25], [22, 19]], '#ffd0a0'); }, ['#ffd0a0']);
    sp.part((l) => blob(l, 14, 17, 10, 7, c), [c]);
    sp.part((l) => { blob(l, 13, 20, 7, 3, '#fff0d8'); }, ['#fff0d8'], { outline: null, face: true });
    sp.part((l) => { l.poly([[12, 10], [16, 4], [19, 11]], '#ffd0a0'); l.poly([[13, 24], [12, 29], [17, 25]], '#ffd0a0'); }, ['#ffd0a0']);
    sp.eye(7, 13, 'big').px([[4, 19], [5, 20]], OUT);
  },
  // 12 Emberhound — fire dog
  (sp) => {
    const c = '#c8452c';
    const p = quad(sp, {
      c, belly: '#3a2630', muzzle: '#f4c48a', body: [8, 6], head: 6, legLen: 5,
      ears: (l, hx, hy) => { tri(l, [hx - 5, hy - 2], [hx - 2, hy - 10], [hx, hy - 3], '#3a2630'); tri(l, [hx + 1, hy - 3], [hx + 5, hy - 9], [hx + 5, hy - 1], '#3a2630'); }, earColor: '#3a2630',
      tail: (l) => { l.poly([[24, 19], [29, 9], [31, 12], [27, 20]], '#ffb52e'); blob(l, 29, 9, 2, 3, '#ffe27a'); }, tailColor: '#ffb52e',
    });
    sp.part((l) => { l.poly([[p.hx + 2, p.hy - 6], [p.hx + 8, p.hy - 10], [p.hx + 6, p.hy - 4]], '#ffb52e'); }, ['#ffb52e']);
    sp.eye(p.hx - 3, p.hy - 1, 'slit', '#ffe27a').px([[p.hx - 7, p.hy + 1], [p.hx - 6, p.hy + 4], [p.hx - 5, p.hy + 4]], OUT);
  },
  // 13 Voltail — slate squirrel with a crackling cyan tail
  (sp) => {
    const c = '#6a7088';
    sp.part((l) => { l.poly([[19, 24], [22, 14], [19, 12], [25, 4], [30, 7], [26, 11], [29, 13], [23, 26]], '#5ae0f0'); }, ['#5ae0f0']);
    const p = biped(sp, { c, belly: '#c8d0e0', body: [6, 6], head: 6, cx: 13, feet: '#4a5068' });
    sp.part((l) => { tri(l, [p.cx - 7, p.hy - 1], [p.cx - 7, p.hy - 8], [p.cx - 3, p.hy - 5], c); tri(l, [p.cx + 1, p.hy - 5], [p.cx + 5, p.hy - 8], [p.cx + 5, p.hy - 1], c); }, [c]);
    sp.px([[p.cx - 7, p.hy - 7], [p.cx + 5, p.hy - 7]], '#5ae0f0').px([[27, 4], [31, 9], [18, 13]], '#e8ffff');
    sp.eye(p.cx - 5, p.hy - 2, 'big').eye(p.cx + 1, p.hy - 2, 'big').px([[p.cx - 2, p.hy + 3], [p.cx - 1, p.hy + 3]], OUT);
  },
  // 14 Boulderback — armadillo
  (sp) => {
    const c = '#8a7a64';
    sp.part((l) => { l.rect(7, 25, 3, 5, '#6e5f4c'); l.rect(20, 25, 3, 5, '#6e5f4c'); }, ['#6e5f4c']);
    sp.part((l) => { blob(l, 6, 22, 5, 4, '#d8b890'); }, ['#d8b890']);
    sp.part((l) => { blob(l, 17, 18, 11, 9, c); }, [c], { depth: 2 });
    sp.part((l) => { for (let i = 0; i < 4; i++) l.line(10 + i * 5, 10, 9 + i * 5, 26, '#5a4c3a'); }, [], { outline: null });
    sp.part((l) => { l.rect(11, 25, 3, 5, '#d8b890'); l.rect(24, 25, 3, 5, '#d8b890'); }, ['#d8b890']);
    sp.part((l) => { tri(l, [5, 18], [7, 13], [9, 18], '#d8b890'); }, ['#d8b890']);
    sp.eye(4, 20, 'dot').px([[1, 23], [2, 23]], OUT);
  },
  // 15 Gustling — hawk chick
  (sp) => {
    const c = '#b07a4a';
    const p = bird(sp, {
      c, belly: '#f2e2c8', body: [8, 7], beak: '#ffcf3a', wing: '#7a4a2a',
      tail: (l) => { l.poly([[22, 20], [30, 22], [29, 25], [22, 24]], c); },
    });
    sp.part((l) => { l.poly([[p.cx - 3, p.by - 7], [p.cx, p.by - 12], [p.cx + 1, p.by - 6]], '#7a4a2a'); }, ['#7a4a2a']);
    sp.px([[p.cx - 7, p.by - 3], [p.cx - 6, p.by - 4], [p.cx - 5, p.by - 4], [p.cx - 4, p.by - 3]], OUT).eye(p.cx - 6, p.by - 2, 'slit');
  },
  // 16 Rimehorn — frosty deer
  (sp) => {
    const c = '#8fb8d8';
    const p = quad(sp, {
      c, belly: '#e8f6ff', muzzle: '#e8f6ff', body: [8, 5], head: 5, legLen: 6,
      tail: (l) => blob(l, 26, 16, 2, 2, '#e8f6ff'), tailColor: '#e8f6ff',
    });
    sp.part((l) => {
      l.line(p.hx - 2, p.hy - 4, p.hx - 5, p.hy - 11, '#d8f2ff', 2); l.line(p.hx - 4, p.hy - 8, p.hx - 8, p.hy - 10, '#d8f2ff');
      l.line(p.hx + 2, p.hy - 4, p.hx + 5, p.hy - 12, '#d8f2ff', 2); l.line(p.hx + 4, p.hy - 9, p.hx + 8, p.hy - 11, '#d8f2ff');
    }, ['#d8f2ff']);
    sp.eye(p.hx - 2, p.hy - 1, 'big').px([[p.hx - 5, p.hy + 2]], OUT);
  },
  // 17 Shadecat — black cat
  (sp) => {
    const c = '#3a3050';
    const p = quad(sp, {
      c, belly: '#5a4a78', body: [7, 5], head: 6, legLen: 4,
      ears: (l, hx, hy) => { tri(l, [hx - 6, hy - 1], [hx - 5, hy - 9], [hx - 1, hy - 4], c); tri(l, [hx + 1, hy - 4], [hx + 5, hy - 9], [hx + 6, hy - 1], c); },
      tail: (l) => { l.line(23, 20, 28, 14, c, 2); l.line(28, 14, 27, 7, c, 2); l.line(27, 7, 30, 5, c, 2); },
    });
    sp.px([[p.hx - 5, p.hy - 6], [p.hx + 4, p.hy - 6]], '#a77bdb');
    sp.eye(p.hx - 4, p.hy - 1, 'slit', '#ffe04a').eye(p.hx + 1, p.hy - 1, 'slit', '#ffe04a').px([[p.hx - 2, p.hy + 3]], '#ff8ab0');
  },
  // 18 Lilypadder — frog on a lily pad
  (sp) => {
    sp.part((l) => { blob(l, 16, 27, 13, 3, '#3f9a4a'); l.poly([[16, 27], [22, 24], [24, 26]], '#2a2030'); }, ['#3f9a4a'], { outline: '#1f5a2a' });
    const c = '#5ac8b8';
    sp.swap('#e8fff0', c);
    sp.part((l) => { blob(l, 16, 19, 9, 7, c); blob(l, 15, 22, 6, 3, '#e8fff0'); }, [c, '#e8fff0']);
    sp.part((l) => { blob(l, 10, 12, 3, 3, c); blob(l, 21, 12, 3, 3, c); }, [c]);
    sp.part((l) => { blob(l, 23, 4, 3, 3, '#ff9ad0'); blob(l, 23, 4, 1, 1, '#ffe07a'); }, ['#ff9ad0']);
    sp.eye(9, 11, 'big').eye(20, 11, 'big').px([[12, 20], [13, 21], [17, 21], [18, 20], [14, 21], [15, 21], [16, 21]], OUT);
  },
  // 19 Thornbear — bear cub with thorny back
  (sp) => {
    const c = '#8a5a3a';
    sp.part((l) => { for (let i = 0; i < 4; i++) tri(l, [17 + i * 3, 12 + i * 2], [22 + i * 3, 6 + i * 2], [21 + i * 3, 14 + i * 2], '#5fc24a'); }, ['#5fc24a']);
    const p = biped(sp, { c, belly: '#d8b08a', body: [8, 7], head: 6, cx: 15 });
    sp.part((l) => { blob(l, p.cx - 7, p.hy - 5, 3, 3, c); blob(l, p.cx + 5, p.hy - 5, 3, 3, c); }, [c]);
    sp.part((l) => blob(l, p.cx - 2, p.hy + 3, 3, 2, '#d8b08a'), ['#d8b08a']);
    sp.eye(p.cx - 5, p.hy - 1, 'dot').eye(p.cx + 1, p.hy - 1, 'dot').px([[p.cx - 3, p.hy + 2], [p.cx - 2, p.hy + 2]], OUT).px([[p.cx + 6, p.hy + 9], [p.cx + 7, p.hy + 10]], '#e04a6a');
  },
  // 20 Flarefly — firefly
  (sp) => {
    sp.part((l) => { blob(l, 11, 10, 6, 4, '#ffe8d0'); blob(l, 21, 9, 6, 4, '#ffe8d0'); }, ['#ffe8d0'], { outline: '#c8a080' });
    sp.part((l) => { blob(l, 16, 20, 6, 8, '#ff9a3a'); blob(l, 17, 24, 5, 5, '#fff07a'); }, ['#ff9a3a', '#fff07a']);
    sp.part((l) => blob(l, 13, 12, 5, 5, '#5a3a2a'), ['#5a3a2a']);
    sp.part((l) => { l.line(11, 7, 8, 2, OUT); l.line(14, 7, 15, 2, OUT); }, [], { outline: null });
    sp.eye(10, 11, 'glow', '#ffe04a').eye(14, 11, 'glow', '#ffe04a');
  },
  // 21 Magmaw — lava lizard (40 px)
  (sp) => {
    const c = '#5a3a3a';
    sp.part((l) => { l.poly([[28, 24], [38, 16], [39, 21], [31, 30]], c); }, [c]);
    const p = quad(sp, { c, belly: '#ff8a3a', muzzle: '#7a4a4a', body: [11, 6], head: 8, legLen: 6, cx: 18, by: 38 });
    sp.part((l) => { for (let i = 0; i < 4; i++) tri(l, [14 + i * 5, p.by - 5], [17 + i * 5, p.by - 11], [19 + i * 5, p.by - 5], '#ff6a2a'); }, ['#ff6a2a']);
    sp.part((l) => { l.line(p.bx - 6, p.by + 1, p.bx + 3, p.by - 1, '#ffd24a'); l.line(p.bx + 3, p.by - 1, p.bx + 8, p.by + 2, '#ffd24a'); }, [], { outline: null });
    sp.eye(p.hx - 4, p.hy - 2, 'slit', '#ffd24a').px([[p.hx - 9, p.hy + 3], [p.hx - 8, p.hy + 4], [p.hx - 7, p.hy + 4], [p.hx - 6, p.hy + 4]], '#ff6a2a');
  },
  // 22 Tidalisk — river serpent (40 px)
  (sp) => {
    const c = '#2f7fc8';
    sp.swap('#bfe8ff', c);
    sp.part((l) => { blob(l, 25, 34, 12, 4, c); blob(l, 30, 28, 6, 5, c); }, [c]);
    sp.part((l) => { l.poly([[10, 34], [12, 18], [18, 18], [20, 34]], c); blob(l, 14, 33, 5, 2, '#bfe8ff'); l.rect(13, 20, 4, 13, '#bfe8ff'); }, [c, '#bfe8ff']);
    sp.part((l) => { l.poly([[18, 8], [24, 4], [22, 12], [27, 11], [20, 16]], '#8ad8ff'); }, ['#8ad8ff']);
    sp.part((l) => { blob(l, 14, 13, 8, 6, c); blob(l, 8, 15, 4, 3, '#bfe8ff'); }, [c, '#bfe8ff']);
    sp.eye(10, 11, 'slit', '#ffe04a').px([[5, 16], [6, 17], [7, 17]], OUT).px([[37, 26], [38, 24], [36, 23]], '#8ad8ff');
  },
  // 23 Oakenward — walking stump (40 px)
  (sp) => {
    const c = '#8a6040';
    sp.part((l) => { l.rect(9, 32, 6, 6, '#6a4a30'); l.rect(24, 32, 6, 6, '#6a4a30'); }, ['#6a4a30']);
    sp.part((l) => { l.poly([[8, 34], [9, 14], [30, 14], [31, 34]], c); }, [c], { depth: 2 });
    sp.part((l) => { for (let i = 0; i < 4; i++) l.line(12 + i * 5, 17, 12 + i * 5, 33, '#6a4a30'); }, [], { outline: null });
    sp.part((l) => { blob(l, 19, 14, 11, 3, '#d8b080'); blob(l, 19, 14, 6, 1.5, '#b88a5a'); }, ['#d8b080']);
    sp.part((l) => { blob(l, 12, 7, 7, 5, '#4fb84a'); blob(l, 24, 6, 8, 6, '#4fb84a'); blob(l, 19, 3, 6, 3, '#4fb84a'); }, ['#4fb84a']);
    sp.part((l) => { l.line(8, 22, 2, 26, c, 3); l.line(31, 22, 37, 25, c, 3); }, [c]);
    sp.eye(13, 21, 'glow', '#c8ff7a').eye(23, 21, 'glow', '#c8ff7a').px([[15, 27], [16, 28], [17, 28], [18, 28], [19, 28], [20, 27]], OUT);
  },
  // 24 Stormwing — thunder bird (40 px)
  (sp) => {
    const c = '#3a4a8a';
    sp.part((l) => { l.poly([[22, 16], [38, 4], [36, 12], [39, 13], [30, 22]], '#f2d04a'); }, ['#f2d04a']);
    const p = bird(sp, { c, belly: '#a8c0ff', body: [10, 9], beak: '#f2d04a', wing: '#f2d04a', cx: 18, by: 38, tail: (l) => { l.poly([[26, 30], [38, 34], [36, 37], [26, 34]], c); } });
    sp.part((l) => { l.poly([[p.cx - 4, p.by - 9], [p.cx - 2, p.by - 17], [p.cx, p.by - 11], [p.cx + 3, p.by - 16], [p.cx + 3, p.by - 8]], '#f2d04a'); }, ['#f2d04a']);
    sp.eye(p.cx - 8, p.by - 3, 'slit', '#ffffff');
  },
  // 25 Frostfang — pale wolf (40 px)
  (sp) => {
    const c = '#cfe2f0';
    const p = quad(sp, {
      c, belly: '#ffffff', muzzle: '#ffffff', body: [11, 6], head: 7, legLen: 7, cx: 18, by: 38,
      ears: (l, hx, hy) => { tri(l, [hx - 6, hy - 2], [hx - 4, hy - 11], [hx - 1, hy - 4], c); tri(l, [hx + 1, hy - 4], [hx + 4, hy - 11], [hx + 6, hy - 2], c); },
      tail: (l) => { l.poly([[30, 25], [38, 17], [39, 23], [32, 29]], '#8ab8e0'); }, tailColor: '#8ab8e0',
    });
    sp.part((l) => { for (let i = 0; i < 3; i++) tri(l, [p.bx - 6 + i * 5, p.by - 5], [p.bx - 4 + i * 5, p.by - 11], [p.bx - 1 + i * 5, p.by - 5], '#8ab8e0'); }, ['#8ab8e0']);
    sp.eye(p.hx - 4, p.hy - 1, 'slit', '#3a8ad8').px([[p.hx - 8, p.hy + 2], [p.hx - 7, p.hy + 4], [p.hx - 6, p.hy + 4]], OUT).px([[p.hx - 6, p.hy + 5]], '#ffffff');
  },
  // 26 Nightveil — ghostly veil (40 px)
  (sp) => {
    const c = '#4a3a78';
    sp.part((l) => { l.poly([[20, 3], [32, 10], [34, 24], [37, 36], [31, 32], [27, 37], [22, 31], [17, 37], [12, 31], [6, 36], [7, 24], [9, 10]], c); }, [c], { depth: 2 });
    sp.part((l) => { blob(l, 20, 15, 7, 5, '#1a1028'); }, [], { outline: null, face: true });
    sp.part((l) => { l.line(9, 20, 3, 25, c, 2); l.line(33, 20, 38, 16, c, 2); }, [c]);
    sp.eye(16, 14, 'glow', '#7af0ff').eye(22, 14, 'glow', '#7af0ff').px([[6, 30], [33, 8], [12, 6]], '#c8a8ff');
  },
  // 27 Solarion — sun lion (48 px)
  (sp) => {
    const c = '#f2b84a';
    sp.part((l) => { l.line(34, 30, 44, 22, c, 2); blob(l, 44, 20, 3, 3, '#ff7a2a'); }, [c, '#ff7a2a']);
    const p = quad(sp, { c, belly: '#ffe8b0', muzzle: '#ffe8b0', body: [13, 7], head: 8, legLen: 8, cx: 22, by: 46 });
    sp.part((l) => { for (let k = 0; k < 10; k++) { const a = (k / 10) * Math.PI * 2; l.poly([[p.hx + Math.cos(a) * 6, p.hy + Math.sin(a) * 6], [p.hx + Math.cos(a + 0.3) * 13, p.hy + Math.sin(a + 0.3) * 13], [p.hx + Math.cos(a + 0.6) * 6, p.hy + Math.sin(a + 0.6) * 6]], '#ff7a2a'); } blob(l, p.hx, p.hy, 9, 9, '#ff9a3a'); }, ['#ff7a2a', '#ff9a3a']);
    sp.part((l) => { blob(l, p.hx, p.hy, 7, 6, c); blob(l, p.hx - 4, p.hy + 3, 4, 3, '#ffe8b0'); }, [c, '#ffe8b0']);
    sp.eye(p.hx - 5, p.hy - 2, 'slit', '#c83a1a').eye(p.hx + 1, p.hy - 2, 'slit', '#c83a1a').px([[p.hx - 5, p.hy + 3], [p.hx - 4, p.hy + 3]], OUT).px([[p.hx - 4, p.hy - 9], [p.hx - 3, p.hy - 10], [p.hx - 2, p.hy - 9]], '#fff6a0');
  },
  // 28 Tempestral — silver storm bird with cloud wings (48 px)
  (sp) => {
    const c = '#dfe6f4', cloud = '#6a7690';
    sp.part((l) => {
      for (const [x, y, r] of [[30, 18, 6], [37, 13, 6], [43, 9, 4], [26, 24, 5]]) l.ellipse(x, y, r, r - 1, cloud);
      for (const [x, y, r] of [[18, 18, 6], [11, 13, 6], [5, 9, 4], [22, 24, 5]]) l.ellipse(x, y, r, r - 1, cloud);
    }, [cloud]);
    const p = bird(sp, { c, belly: '#b8f0ff', body: [11, 11], beak: '#8a96b0', wing: cloud, cx: 24, by: 46, tail: (l) => { l.poly([[30, 36], [44, 40], [43, 45], [30, 42]], '#8ae8ff'); } });
    sp.part((l) => { l.poly([[p.cx - 3, p.by - 10], [p.cx - 1, p.by - 18], [p.cx + 3, p.by - 11]], '#8ae8ff'); }, ['#8ae8ff']);
    sp.part((l) => { l.line(40, 16, 37, 21, '#ffffff'); l.line(37, 21, 40, 22, '#ffffff'); l.line(40, 22, 37, 27, '#ffffff'); }, [], { outline: null });
    sp.eye(p.cx - 9, p.by - 4, 'slit', '#2a6ad8');
  },
  // 29 Eclipsar — eclipse panther (48 px)
  (sp) => {
    const c = '#2a2040';
    sp.part((l) => { blob(l, 30, 12, 9, 9, '#ffd84a'); blob(l, 33, 10, 8, 8, '#120c1e'); }, ['#ffd84a'], { outline: '#3a2a50' });
    sp.part((l) => { l.line(34, 32, 44, 26, c, 3); l.line(44, 26, 46, 18, c, 3); }, [c]);
    const p = quad(sp, {
      c, belly: '#4a3a6a', body: [13, 6], head: 7, legLen: 9, cx: 22, by: 46,
      ears: (l, hx, hy) => { tri(l, [hx - 7, hy - 1], [hx - 6, hy - 11], [hx - 2, hy - 5], c); tri(l, [hx + 2, hy - 5], [hx + 6, hy - 11], [hx + 7, hy - 1], c); },
    });
    sp.part((l) => { l.line(p.bx - 10, p.by - 2, p.bx + 8, p.by - 4, '#a77bdb'); l.line(p.hx - 2, p.hy - 6, p.hx + 4, p.hy - 2, '#a77bdb'); }, [], { outline: null });
    sp.eye(p.hx - 5, p.hy - 1, 'slit', '#ffd84a').eye(p.hx + 1, p.hy - 1, 'slit', '#ffd84a').px([[p.hx - 3, p.hy + 3]], '#a77bdb');
  },
];
/** Canvas size by rarity. */
const SIZE = [32, 32, 40, 48];

// --- people ----------------------------------------------------------------------------------------

/** Player palettes: primary, secondary, legs, hair, skin, shoes, accent. */
const PALETTES = [
  { a: '#3a86e0', b: '#f2f2f2', c: '#34385a', hair: '#5a3a2a', skin: '#f4c8a0', shoe: '#e04848', acc: '#ffd23f' },
  { a: '#3aa86a', b: '#f4e8c0', c: '#5a4a3a', hair: '#e8c060', skin: '#e8b890', shoe: '#7a4a2a', acc: '#ff8a3a' },
  { a: '#8a5ad8', b: '#2a2a3a', c: '#3a3a4a', hair: '#2a2a3a', skin: '#c89070', shoe: '#f2f2f2', acc: '#5ae0f0' },
  { a: '#f2a83a', b: '#3a6ac8', c: '#6a4a8a', hair: '#c85a3a', skin: '#8a5a3a', shoe: '#2a2a3a', acc: '#e84a8a' },
];
/** Player templates (outfits), each worn in any palette. */
const TEMPLATES = [
  { name: 'Trekker', make: (q) => ({ hat: 'cap', hatC: q.a, hatB: q.b, hair: 'short', top: 'jacket', topC: q.a, inner: q.b, legs: 'pants', legC: q.c }) },
  { name: 'Scout', make: (q) => ({ hat: 'beanie', hatC: q.acc, hair: 'long', top: 'hoodie', topC: q.a, inner: q.b, legs: 'pants', legC: q.c, scarf: q.acc, pack: tone(q.c, 0.25) }) },
  { name: 'Ranger', make: (q) => ({ hat: 'brim', hatC: '#c8a060', hatB: q.a, hair: 'ponytail', top: 'vest', topC: q.a, inner: q.b, legs: 'shorts', legC: q.c, sock: q.shoe }) },
  { name: 'Ace', make: (q) => ({ hat: 'goggles', hatC: q.acc, hair: 'spiky', top: 'tank', topC: q.a, inner: q.b, legs: 'pants', legC: q.c, gloves: q.b }) },
];
export const TEMPLATE_NAMES = TEMPLATES.map((t) => t.name);
export const PALETTE_COLORS = PALETTES.map((q) => q.a);

/** The Finest Four: dark, tall and imposing. */
const RIVAL_LOOKS = [
  // Vesper: violet gown, towering collar, silver hair.
  { hat: 'none', hair: 'long', hairC: '#d8d8f0', skin: '#e8d8e8', top: 'coat', topC: '#2a1838', inner: '#8a2a8a', legs: 'gown', legC: '#1e1028', shoe: '#120a18', cape: '#1a0e24', capeIn: '#a03ab0', collar: '#3a2050', face: 'glow', eye: '#ff6ad5', gem: '#ff6ad5' },
  // Morwen: navy greatcoat with a white fur collar and an ice crown.
  { hat: 'crown', hatC: '#a8e8ff', hair: 'long', hairC: '#9ad0f0', skin: '#dfe8f0', top: 'coat', topC: '#1a2440', inner: '#4a7ab8', legs: 'gown', legC: '#141a30', shoe: '#0e1220', fur: '#f0f6ff', cape: '#121a30', capeIn: '#5ab0e8', face: 'glow', eye: '#7af0ff' },
  // Corvin: black feathered coat, gold epaulettes, slicked crest, visor.
  { hat: 'visor', hatC: '#ffd23f', hair: 'crest', hairC: '#1a1a24', skin: '#c8a080', top: 'coat', topC: '#1a1a22', inner: '#ffd23f', legs: 'pants', legC: '#22222c', shoe: '#0c0c10', cape: '#14141c', capeIn: '#e8c02a', epaulettes: '#ffd23f', collar: '#24242e' },
  // Ignatius: broad black longcoat lined red, a gold crown and chains, a flame of red hair.
  { hat: 'crown', hatC: '#ffc83a', hair: 'spiky', hairC: '#e8452a', skin: '#b87a5a', top: 'coat', topC: '#1c1214', inner: '#c8302a', legs: 'pants', legC: '#2a1a1a', shoe: '#100808', cape: '#180e10', capeIn: '#e84a2a', chains: '#ffc83a', collar: '#2a1418', face: 'glow', eye: '#ffb030' },
];
/** Gym leaders, in their element's colours. */
const GYM_LOOKS = [
  { hat: 'goggles', hatC: '#ffd06a', hair: 'spiky', hairC: '#ff7a3d', skin: '#f4c8a0', top: 'tank', topC: '#a83a2a', inner: '#ffb030', legs: 'pants', legC: '#4a2a2a', shoe: '#2a1a1a', gloves: '#ffb030' },
  { hat: 'none', hair: 'long', hairC: '#2a3a6a', skin: '#e8b890', top: 'jacket', topC: '#2a5aa8', inner: '#bfe8ff', legs: 'shorts', legC: '#1a3a6a', shoe: '#4aa8ff', sock: '#f2f2f2' },
  { hat: 'brim', hatC: '#7a5a30', hatB: '#6fd34f', hair: 'ponytail', hairC: '#7a4a2a', skin: '#c89070', top: 'vest', topC: '#3a7a3a', inner: '#e8f0d0', legs: 'pants', legC: '#4a3a2a', shoe: '#3a2a1a' },
  { hat: 'cap', hatC: '#ffd93d', hatB: '#2a2a3a', hair: 'short', hairC: '#ffe8a0', skin: '#f4d0b0', top: 'jacket', topC: '#5a5a7a', inner: '#ffd93d', legs: 'pants', legC: '#2a2a3a', shoe: '#ffd93d' },
];
/** Lane trainers: Tamer cadets (cap and shorts) and the Finest heirs (blazer, bow tie, nose in the air). */
const CADET = { hat: 'cap', hatC: '#3a86e0', hatB: '#f2f2f2', hair: 'short', hairC: '#6a4a2a', skin: '#f4c8a0', top: 'tee', topC: '#ffd23f', inner: '#e8a020', legs: 'shorts', legC: '#3a6ac8', sock: '#f8f8f8', shoe: '#e04848' };
const HEIR = { hat: 'none', hair: 'slick', hairC: '#f0d070', skin: '#f4d8c0', top: 'blazer', topC: '#2a2450', inner: '#f8f8f8', bow: '#c83a4a', legs: 'shorts', legC: '#8a8a98', sock: '#2a2450', shoe: '#5a3a22', face: 'smug', crest: '#ffd23f' };

/** Every look by index: 0-15 players (template × 4 + palette), 16-19 rivals, 20-23 gym leaders, 24 cadet, 25 heir. */
export const PEOPLE = [];
TEMPLATES.forEach((t) => PALETTES.forEach((q) => PEOPLE.push({ skin: q.skin, hairC: q.hair, shoe: q.shoe, ...t.make(q) })));
PEOPLE.push(...RIVAL_LOOKS, ...GYM_LOOKS, CADET, HEIR);

const ORB_IN_HAND = '#7ad86a';

/**
 * A 16×24 person. frame: 0 standing, 1 and 2 walking, 3 throwing (an orb raised overhead).
 * back: seen from behind (hair, the back of the hat, cape and backpack over the body).
 */
function person(PI, P, frame, back) {
  const sp = new Sprite(PI, 16, 24);
  const step = frame === 1 ? 1 : frame === 2 ? -1 : 0, thr = frame === 3;
  const skin = P.skin, hair = P.hairC || '#3a2a2a', topC = P.topC, legC = P.legC, shoe = P.shoe || '#2a2a3a';
  const shortSleeve = P.top === 'tee' || P.top === 'tank';
  const sleeve = P.top === 'vest' ? P.inner : topC;
  // Behind the body (front view): cape and a high collar.
  if (!back && P.cape) sp.part((l) => { l.poly([[3, 10], [13, 10], [15.6, 23.6], [0.4, 23.6]], P.cape); l.poly([[1.6, 20], [3, 12], [3.6, 23.6], [0.8, 23.6]], P.capeIn); l.poly([[14.4, 20], [13, 12], [12.4, 23.6], [15.2, 23.6]], P.capeIn); }, [P.cape, P.capeIn]);
  if (!back && P.collar) sp.part((l) => { l.poly([[0.5, 2], [5, 9], [5, 12], [2, 11]], P.collar); l.poly([[15.5, 2], [11, 9], [11, 12], [14, 11]], P.collar); }, [P.collar]);
  // Legs and shoes.
  const L1 = 4 - (step > 0 ? 1 : 0), L2 = 4 - (step < 0 ? 1 : 0);
  if (P.legs === 'gown') {
    sp.part((l) => l.poly([[4, 16], [12, 16], [14 + step * 0.6, 23.6], [2 + step * 0.6, 23.6]], legC), [legC]);
  } else {
    sp.part((l) => {
      l.rect(5, 18, 2, L1, legC); l.rect(9, 18, 2, L2, legC);
      if (P.legs === 'shorts') { l.rect(5, 20, 2, L1 - 2, P.sock || skin); l.rect(9, 20, 2, L2 - 2, P.sock || skin); }
    }, [legC]);
    sp.part((l) => { l.rect(4 - (step > 0 ? 1 : 0), 21 + (step > 0 ? -1 : 0), 3, 2, shoe); l.rect(9 + (step < 0 ? 1 : 0), 21 + (step < 0 ? -1 : 0), 3, 2, shoe); }, [shoe]);
  }
  // Body and arms (a long coat flares to the knees).
  sp.part((l) => {
    if (P.top === 'coat') l.poly([[4, 11], [12, 11], [13.5, 21], [2.5, 21]], topC); else l.rect(4, 11, 8, 8, topC);
    if (P.top === 'tank') { l.rect(4, 11, 1, 2, skin); l.rect(11, 11, 1, 2, skin); }
    l.rect(3, 12, 1, 5, sleeve);
    if (thr) l.rect(12, 5, 1, 7, sleeve); else l.rect(12, 12, 1, 5, sleeve);
    if (P.top === 'hoodie' && back) l.ellipse(8, 11.5, 3.5, 2, topC);
  }, [topC, sleeve]);
  // Shirt fronts, hands, sleeves.
  sp.part((l) => {
    if (!back) {
      if (P.top === 'jacket') l.rect(7, 11, 2, 7, P.inner);
      else if (P.top === 'vest') l.rect(7, 11, 2, 7, P.inner);
      else if (P.top === 'hoodie') { l.rect(5, 15, 6, 1, tone(topC, -0.25)); l.set(7, 12, P.inner); l.set(8, 12, P.inner); l.set(7, 13, P.inner); l.set(8, 13, P.inner); }
      else if (P.top === 'tee' || P.top === 'tank') l.rect(4, 14, 8, 1, P.inner);
      else if (P.top === 'blazer') { l.poly([[6, 11], [10, 11], [8, 15.5]], P.inner); if (P.crest) l.set(10, 13, P.crest); }
      else if (P.top === 'coat') { l.rect(7, 11, 2, 10, P.inner); for (const y of [13, 15, 17]) l.set(8, y, P.chains || '#e8c870'); }
    }
    const hand = P.gloves || skin;
    if (shortSleeve) { l.rect(3, 14, 1, 3, skin); if (!thr) l.rect(12, 14, 1, 3, skin); else l.rect(12, 5, 1, 3, skin); }
    l.rect(2, 16 + step, 2, 2, hand);
    if (thr) l.rect(12, 3, 2, 2, hand); else l.rect(12, 16 - step, 2, 2, hand);
  }, [], { outline: null });
  if (!back && P.bow) sp.part((l) => { l.rect(6, 11, 1, 2, P.bow); l.rect(9, 11, 1, 2, P.bow); l.rect(7, 11, 2, 1, P.bow); }, [], { outline: null });
  if (!back && P.chains) sp.part((l) => { l.line(4, 12, 7, 16, P.chains); l.line(11, 12, 9, 15, P.chains); }, [], { outline: null });
  if (P.pack && !back) sp.part((l) => { l.rect(5, 11, 1, 5, P.pack); l.rect(10, 11, 1, 5, P.pack); }, [], { outline: null });
  if (P.fur) sp.part((l) => l.ellipse(8, 11, 5.5, 1.8, P.fur), [P.fur]);
  if (P.epaulettes) sp.part((l) => { l.rect(2, 11, 3, 2, P.epaulettes); l.rect(11, 11, 3, 2, P.epaulettes); }, [P.epaulettes]);
  // Head and hair.
  sp.part((l) => {
    l.ellipse(8, 7, 4.5, 4.5, skin);
    if (back) l.ellipse(8, 7, 4.5, 4.5, hair);
    const h = P.hair;
    if (h !== 'slick' && h !== 'crest') { l.rect(4, 3, 8, 3, hair); l.rect(5, 2, 6, 1, hair); l.rect(3, 5, 2, 5, hair); l.rect(11, 5, 2, 5, hair); }
    if (h === 'long') { l.rect(3, 9, 2, 4, hair); l.rect(11, 9, 2, 4, hair); if (back) l.rect(4, 10, 8, 3, hair); }
    if (h === 'spiky') { tri(l, [3.5, 4], [4, 0], [7, 3], hair); tri(l, [6, 3], [8.5, -0.5], [10, 3], hair); tri(l, [9, 3], [12.5, 0.5], [12.5, 5], hair); }
    if (h === 'ponytail') { l.ellipse(back ? 8 : 13, back ? 12 : 9, 1.5, 3, hair); }
    if (h === 'slick') { l.ellipse(8, 4.5, 4.8, 2.6, hair); l.rect(3, 5, 2, 3, hair); l.rect(11, 5, 2, 3, hair); }
    if (h === 'crest') { l.ellipse(8, 4.5, 4.6, 2.4, hair); l.poly([[6, 3], [9, -0.5], [13, 1], [10, 4]], hair); }
  }, [skin, hair]);
  // Hats.
  const hc = P.hatC;
  if (P.hat === 'cap') sp.part((l) => { l.rect(4, 1, 8, 4, hc); if (!back) { l.rect(2, 4, 12, 2, hc); l.rect(5, 2, 6, 2, P.hatB || hc); } else l.rect(7, 4, 2, 1, hair); }, [hc]);
  else if (P.hat === 'beanie') sp.part((l) => { l.ellipse(8, 3, 5, 3, hc); l.rect(3, 4, 10, 2, tone(hc, 0.25)); l.ellipse(8, 0, 1.6, 1.4, '#f8f8f8'); }, [hc]);
  else if (P.hat === 'brim') sp.part((l) => { l.rect(5, 0, 6, 4, hc); l.rect(0, 4, 16, 1, hc); l.rect(5, 3, 6, 1, P.hatB || hc); }, [hc]);
  else if (P.hat === 'goggles') sp.part((l) => { l.rect(3, 4, 10, 1, '#3a3a4a'); if (!back) { l.rect(4, 3, 3, 2, hc); l.rect(9, 3, 3, 2, hc); } }, [hc]);
  else if (P.hat === 'crown') sp.part((l) => { l.rect(4, 2, 8, 2, hc); for (const x of [4, 7, 8, 11]) l.rect(x, 0, 1, 2, hc); l.set(6, 1, hc); l.set(9, 1, hc); }, [hc]);
  else if (P.hat === 'visor' && !back) sp.part((l) => { l.rect(3, 6, 10, 2, hc); }, [hc]);
  // Face.
  if (!back) {
    const I = sp.img;
    if (P.face === 'smug') { I.set(5, 8, OUT); I.set(6, 8, OUT); I.set(9, 8, OUT); I.set(10, 8, OUT); I.set(8, 10, '#c87060'); I.set(9, 10, '#c87060'); I.set(7, 9, tone(skin, -0.2)); }
    else if (P.face === 'glow') { I.set(6, 7, P.eye); I.set(9, 7, P.eye); I.set(6, 8, OUT); I.set(9, 8, OUT); I.set(5, 6, OUT); I.set(10, 6, OUT); I.set(7, 10, '#6a3a4a'); I.set(8, 10, '#6a3a4a'); }
    else if (P.hat !== 'visor') { I.set(6, 7, OUT); I.set(6, 8, OUT); I.set(9, 7, OUT); I.set(9, 8, OUT); I.set(7, 10, '#c87060'); I.set(8, 10, '#c87060'); }
    if (P.gem) { I.set(7, 12, P.gem); I.set(8, 12, P.gem); }
  }
  if (back && P.collar) sp.part((l) => l.rect(3, 9, 10, 3, P.collar), [P.collar]);
  if (P.scarf) sp.part((l) => { l.rect(4, 11, 8, 2, P.scarf); l.rect(back ? 5 : 9, 13, 2, 3, P.scarf); }, [P.scarf]);
  if (back && P.pack) sp.part((l) => { l.rect(4, 11, 8, 6, P.pack); l.rect(4, 11, 8, 2, tone(P.pack, -0.2)); }, [P.pack]);
  if (back && P.cape) sp.part((l) => { l.poly([[3, 10], [13, 10], [14.6, 23.4], [1.4, 23.4]], P.cape); l.poly([[8, 13], [10, 16], [8, 19], [6, 16]], P.capeIn); }, [P.cape]);
  if (back && P.fur) sp.part((l) => l.ellipse(8, 10.5, 5.5, 1.8, P.fur), [P.fur]);
  // The orb about to be thrown.
  if (thr) sp.part((l) => l.ellipse(13, 1.8, 1.8, 1.8, ORB_IN_HAND), [ORB_IN_HAND]).px([[12, 1]], '#ffffff');
  return sp.img;
}

// --- orbs and item icons --------------------------------------------------------------------------

// Lure orbs: tinted glass lanterns with a glowing core and a brass cap, by tier.
const ORB_COLORS = ['#7ad86a', '#b8d0e8', '#f2c84a', '#b07aff'];
function orb(PI, c, size = 12) {
  const sp = new Sprite(PI, size, size), m = size / 2, r = size / 2 - 1.5;
  sp.part((l) => { l.ellipse(m, m + 0.5, r, r, c); }, [c]);
  sp.part((l) => { l.ellipse(m, m + 0.5, Math.max(1, r * 0.45), Math.max(1, r * 0.45), '#fffbe0'); }, [], { outline: null });
  sp.part((l) => { l.rect(m - Math.max(1, size / 6), 0.5, Math.max(2, size / 3), Math.max(1, size / 6), '#c8963a'); }, ['#c8963a']);
  sp.px([[Math.round(m - r * 0.55), Math.round(m - r * 0.35)]], '#ffffff');
  return sp.img;
}
function icon(PI, draw) { const sp = new Sprite(PI, 16, 16); draw(sp); return sp.img; }
const ITEM_ICONS = [
  (PI) => orb(PI, ORB_COLORS[0], 16), (PI) => orb(PI, ORB_COLORS[1], 16), (PI) => orb(PI, ORB_COLORS[2], 16), (PI) => orb(PI, ORB_COLORS[3], 16),
  (PI) => icon(PI, (sp) => { sp.part((l) => { l.rect(5, 1, 6, 3, '#c8c8d8'); l.poly([[3, 6], [13, 6], [14, 14], [2, 14]], '#d8f0ff'); l.rect(3, 9, 11, 5, '#ff5a8a'); }, ['#ff5a8a', '#d8f0ff']); }),
  (PI) => icon(PI, (sp) => { sp.part((l) => { l.rect(5, 1, 6, 3, '#c8c8d8'); l.poly([[3, 6], [13, 6], [14, 14], [2, 14]], '#d8f0ff'); l.rect(3, 8, 11, 6, '#b05aff'); }, ['#b05aff', '#d8f0ff']); }),
  (PI) => icon(PI, (sp) => { sp.part((l) => { l.poly([[8, 1], [10, 6], [15, 7], [11, 10], [12, 15], [8, 12], [4, 15], [5, 10], [1, 7], [6, 6]], '#ffd84a'); }, ['#ffd84a']); }),
  (PI) => icon(PI, (sp) => { sp.part((l) => { l.ellipse(8, 8, 6.5, 6.5, '#e84a4a'); }, ['#e84a4a']); sp.img.ellipse(8, 8, 3, 3, null); }),
  (PI) => icon(PI, (sp) => { sp.part((l) => { l.poly([[8, 1], [14, 4], [13, 11], [8, 15], [3, 11], [2, 4]], '#9aa8b8'); }, ['#9aa8b8']); }),
  (PI) => icon(PI, (sp) => { sp.part((l) => { l.poly([[2, 14], [6, 6], [13, 1], [10, 9], [4, 15]], '#a6e3e9'); }, ['#a6e3e9']); }),
  (PI) => icon(PI, (sp) => { sp.part((l) => { for (const [x, y] of [[5, 5], [11, 5], [5, 11], [11, 11]]) l.ellipse(x, y, 3.5, 3.5, '#4fc24a'); l.line(8, 8, 9, 15, '#3a7a2a'); }, ['#4fc24a']); }),
  (PI) => icon(PI, (sp) => { sp.part((l) => { l.ellipse(8, 8, 6.5, 6.5, '#7ad8ff'); l.ellipse(6, 6, 2.5, 2.5, '#e8faff'); }, ['#7ad8ff']); }),
  (PI) => icon(PI, (sp) => { sp.part((l) => { l.ellipse(5, 6, 4, 4, '#ff5a7a'); l.ellipse(11, 6, 4, 4, '#ff5a7a'); l.poly([[1, 7], [15, 7], [8, 15]], '#ff5a7a'); }, ['#ff5a7a']); }),
  (PI) => icon(PI, (sp) => { sp.part((l) => { l.ellipse(8, 8, 6.5, 6.5, '#ffd84a'); l.ellipse(8, 8, 3.5, 3.5, '#f2b82a'); }, ['#ffd84a']); }),
];

/** Element badge icons (8×8 symbols) for the HUD. */
function badge(PI, el, color) {
  const sp = new Sprite(PI, 12, 12);
  sp.part((l) => { l.poly([[6, 1], [11, 4], [10, 10], [6, 11], [2, 10], [1, 4]], color); }, [color]);
  return sp.img;
}

/**
 * Paint everything: species `c0`..`c29` (front) and `cb0`..`cb29` (back), people `t{look}_{frame}` (frames 0-3
 * front: stand, walk, walk, throw; 4-7 the same from behind; looks as in PEOPLE), orbs `orb0`..`orb3`,
 * items `i0`..`i13`, badges `b0`..`b3`.
 * @param {any} PI the PixelImage class
 * @returns {Record<string, any>}
 */
export function paintAll(PI) {
  /** @type {Record<string, any>} */
  const out = {};
  SPECIES_ART.forEach((draw, i) => {
    const rar = i >= 27 ? 3 : i >= 21 ? 2 : i >= 12 ? 1 : 0;
    for (const back of [false, true]) {
      const sp = new Sprite(PI, SIZE[rar], SIZE[rar], back);
      draw(sp);
      out[(back ? 'cb' : 'c') + i] = sp.img;
    }
  });
  PEOPLE.forEach((P, i) => { for (let f = 0; f < 8; f++) out[`t${i}_${f}`] = person(PI, P, f & 3, f >= 4); });
  ORB_COLORS.forEach((c, i) => { out['orb' + i] = orb(PI, c, 10); });
  ITEM_ICONS.forEach((f, i) => { out['i' + i] = f(PI); });
  ['#ff7a3d', '#4aa8ff', '#6fd34f', '#ffd93d'].forEach((c, i) => { out['b' + i] = badge(PI, i, c); });
  return out;
}
export const SPECIES_COUNT = SPECIES_ART.length;
