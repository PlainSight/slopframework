// Ironvale unit sprites: small pixel-art creature spritesheets, painted in code
// at load time (no image assets). Chibi proportions, big shiny eyes, dark
// coloured outlines and three-tone ball shading.
//
// A sheet is one RGBA image per team colour:
//   row = type * 2 + facing (0: facing the camera, 1: facing away)
//   col = frame: 0-1 idle, 2-5 walk, 6-7 attack
// Sprites face right; draw mirrored for leftward facings. Every cell is
// CELL x CELL px with the ground contact point at (ANCHOR_X, ANCHOR_Y).
// Pure JS (no DOM), so tools can export the sheets as PNG.
import { UNITS } from './defs.js';

export const CELL = 32;
export const ANCHOR_X = 16, ANCHOR_Y = 28;
export const FRAMES = { idle: [0, 1], walk: [2, 3, 4, 5], attack: [6, 7] };
const COLS = 8;

// --- colour helpers -----------------------------------------------------------------------------

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a, b, t) => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));
const INK = hex('#140c1e'), WHITE = [255, 255, 255];
/** A material: base colour with its shade, light and outline tones. */
const mat = (h) => { const c = hex(h); return { base: c, shade: mix(c, hex('#1d1030'), 0.38), light: mix(c, WHITE, 0.42), line: mix(c, INK, 0.72) }; };

// --- painter --------------------------------------------------------------------------------------

/** Pixel painter for one cell; colours are [r, g, b]; draws in cell px with float centres. */
class Painter {
  constructor() { this.px = new Uint8ClampedArray(CELL * CELL * 4); }
  set(x, y, c) {
    x |= 0; y |= 0;
    if (x < 0 || y < 0 || x >= CELL || y >= CELL) return;
    const i = (y * CELL + x) * 4;
    this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2]; this.px[i + 3] = 255;
  }
  get(x, y) { const i = (y * CELL + x) * 4; return this.px[i + 3] ? [this.px[i], this.px[i + 1], this.px[i + 2]] : null; }
  ellipse(cx, cy, rx, ry, c) {
    if (rx <= 0 || ry <= 0) return;
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
        if (dx * dx + dy * dy <= 1) this.set(x, y, c);
      }
    }
  }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c); }
  line(x0, y0, x1, y1, c, w = 1) {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
    for (let k = 0; k <= n; k++) {
      const x = x0 + ((x1 - x0) * k) / n, y = y0 + ((y1 - y0) * k) / n;
      if (w <= 1) this.set(x, y, c); else this.ellipse(x, y, w / 2, w / 2, c);
    }
  }
  /** Outlined, three-tone shaded ball. */
  ball(cx, cy, rx, ry, m, o = {}) {
    this.ellipse(cx, cy, rx + 1, ry + 1, m.line);
    this.ellipse(cx, cy, rx, ry, m.shade);
    this.ellipse(cx - 0.6, cy - 0.8, rx - 0.8, ry - 1, m.base);
    if (!o.matte) this.ellipse(cx - rx * 0.38, cy - ry * 0.42, Math.max(0.7, rx * 0.24), Math.max(0.7, ry * 0.2), m.light);
  }
  /** Outlined box (for mechanical parts). */
  box(x, y, w, h, m) {
    this.rect(x - 1, y - 1, w + 2, h + 2, m.line);
    this.rect(x, y, w, h, m.shade);
    this.rect(x, y, w, Math.max(1, h - 1), m.base);
    this.rect(x, y, w, 1, m.light);
  }
  /** Big shiny anime eye: size 1 (2x3) or 2 (3x4). */
  eye(x, y, size = 1, c = INK) {
    const w = size + 1, h = size + 2;
    this.rect(x, y, w, h, c);
    this.set(x, y, WHITE);
    if (size > 1) this.set(x + 1, y, WHITE);
    this.set(x + w - 1, y + h - 1, mix(c, WHITE, 0.35));
  }
  /** Rosy cheek. */
  cheek(x, y, c = [255, 140, 160]) { this.set(x, y, c); this.set(x + 1, y, c); }
}

// --- creature designs ---------------------------------------------------------------------------

const METAL = mat('#9aa3b0'), DARK = mat('#565d69'), ORANGE = mat('#f0a23a'), VISOR = mat('#6fe3ff'), GLASS = mat('#bff6ff');
const FLESH = mat('#8a63a0'), LARVA = mat('#c49bd2'), FROG = mat('#58a38c'), JELLY = mat('#c36cb0'), PLUM = mat('#5c3f6e'), BONE = mat('#e8dcb5'), GLOW = mat('#86e05a'), SAC = mat('#b3f06a'), PINK = mat('#ff9fb8');

/**
 * Each design paints one frame. f: {front, bob, step (-1|0|1), atk (0|1|2), wing}
 * where step is the walk leg phase and atk the attack pose. tm: team material.
 */
const DESIGNS = {
  // Forge ----------------------------------------------------------------------
  Rigger(p, f, tm) {
    const y = 20 - f.bob;
    // feet
    p.box(11 + f.step, 25, 3, 2, DARK); p.box(17 - f.step, 25, 3, 2, DARK);
    // wrench arm (behind when facing away)
    const arm = () => { const up = f.atk ? -5 : 0; p.line(20, y + 2, 24, y - 1 + up, ORANGE.line, 3); p.line(20, y + 2, 24, y - 1 + up, ORANGE.base, 1); p.ball(24.5, y - 2 + up, 1.6, 1.6, ORANGE, { matte: true }); };
    if (!f.front) arm();
    p.ball(15.5, y, 6.5, 6, METAL);
    // antenna
    p.line(15, y - 6, 14, y - 10, DARK.line); p.ball(14, y - 11, 1.3, 1.3, tm);
    if (f.front) {
      p.box(11, y - 3, 10, 4, VISOR); p.rect(12, y - 2, 8, 2, VISOR.base);
      p.eye(13, y - 3, 1, hex('#11324a')); p.eye(17, y - 3, 1, hex('#11324a'));
      p.rect(13, y + 3, 6, 1, tm.base);
      arm();
    } else {
      p.box(12, y - 1, 7, 4, tm); p.set(15, y + 1, METAL.light);
    }
  },
  Trooper(p, f, tm) {
    const y = 15 - f.bob;
    p.box(12 + f.step, 24, 3, 3, DARK); p.box(17 - f.step, 24, 3, 3, DARK);
    p.ball(16, 21, 4.5, 3.5, METAL);
    const gun = () => {
      const k = f.atk ? 1 : 0;
      p.box(17 - k, 19, 9, 2, DARK);
      if (f.atk === 1) { p.ellipse(27.5, 20, 2.2, 1.8, hex('#fff2a8')); p.set(27, 20, WHITE); }
    };
    if (!f.front) gun();
    // big helmeted head
    p.ball(16, y, 7, 6.5, tm);
    if (f.front) {
      p.box(11, y - 1, 11, 4, DARK); p.rect(12, y, 9, 2, VISOR.shade);
      p.eye(14, y - 1, 1, VISOR.light); p.eye(18, y - 1, 1, VISOR.light);
      p.rect(15, y - 6, 3, 2, METAL.light);
      gun();
    } else {
      p.rect(13, y - 3, 6, 2, tm.light); p.box(14, y + 2, 4, 2, METAL);
    }
  },
  Outrider(p, f, tm) {
    const y = 18 - (f.step & 1 ? 0 : f.bob);
    // wheels
    for (const wx of [9, 22]) { p.ball(wx, 24, 3.2, 3.2, DARK, { matte: true }); p.set(wx + (f.step > 0 ? 1 : -1), 24, METAL.light); p.set(wx, 24, METAL.base); }
    // exhaust puff
    if (f.step) p.ellipse(4 - (f.step > 0 ? 1 : 0), y + 3, 1.6, 1.3, hex('#c9c3bb'));
    // beetle shell
    p.ball(15.5, y, 10, 5.5, tm);
    p.line(8, y - 2, 22, y - 2, tm.light);
    if (f.front) {
      p.ball(24, y + 1, 4, 3.6, METAL);
      p.eye(23, y - 1, 1); p.eye(26, y - 1, 1);
      p.set(27, y + 2, PINK.base);
      if (f.atk) { p.line(28, y + 3, 31, y + 3, METAL.light); p.line(28, y + 1, 31, y + 1, hex('#9fe8ff')); }
    } else {
      p.box(12, y - 6, 6, 2, ORANGE);
      p.ball(23, y + 1, 3, 3, METAL, { matte: true });
    }
  },
  Mortar(p, f, tm) {
    const y = 19 - f.bob;
    // stubby legs
    for (const [lx, ph] of [[8, 1], [12, -1], [19, 1], [23, -1]]) p.box(lx + (f.step * ph > 0 ? 1 : 0), 24, 3, 3, DARK);
    // cannon
    const recoil = f.atk === 1 ? 2 : 0;
    p.line(13 + recoil, y - 4 + recoil, 7 + recoil, y - 13 + recoil, DARK.line, 5);
    p.line(13 + recoil, y - 4 + recoil, 7 + recoil, y - 13 + recoil, DARK.base, 3);
    p.ball(7 + recoil, y - 13 + recoil, 2.2, 2.2, DARK, { matte: true }); p.set(7 + recoil, y - 13 + recoil, INK);
    if (f.atk === 2) { p.ellipse(5, y - 17, 3, 2.4, hex('#d8d2c8')); p.ellipse(8, y - 19, 2, 1.6, hex('#eee9e1')); }
    // turtle shell
    p.ball(15.5, y, 10, 7, METAL);
    p.rect(8, y + 1, 16, 2, tm.base); p.rect(8, y + 1, 16, 1, tm.light);
    p.set(12, y - 3, METAL.light); p.set(18, y - 4, METAL.light);
    if (f.front) {
      p.ball(25, y + 2, 4, 3.6, tm);
      p.eye(24, y, 1); p.eye(27, y, 1); p.cheek(26, y + 3);
    }
  },
  Hawk(p, f, tm) {
    const y = 15 - f.bob;
    const wing = (side) => {
      const up = f.wing ? -5 : 2;
      p.line(16 + side * 4, y, 16 + side * 13, y + up, METAL.line, 5);
      p.line(16 + side * 4, y, 16 + side * 12, y + up, METAL.base, 3);
      p.set(16 + side * 12, y + up, METAL.light);
    };
    wing(-1);
    p.ball(16, y + 1, 7.5, 7, tm);
    // tail fins
    p.box(13, y + 8, 2, 3, DARK); p.box(17, y + 8, 2, 3, DARK);
    wing(1);
    // rotor
    p.line(11, y - 9, 21, y - 9, f.wing ? METAL.light : METAL.shade); p.rect(15, y - 8, 2, 2, DARK.base);
    if (f.front) {
      p.eye(13, y - 1, 2); p.eye(18, y - 1, 2);
      p.ball(21.5, y + 3, 2, 1.5, ORANGE, { matte: true });
      if (f.atk === 1) p.ellipse(25, y + 4, 2, 2, hex('#fff2a8'));
    } else {
      p.box(13, y - 2, 6, 3, METAL);
    }
  },
  // Bloom ----------------------------------------------------------------------
  Grub(p, f, tm) {
    // inchworm: segments rise alternately
    const lift = (k) => (f.step === 0 ? f.bob * (k === 1 ? 1 : 0) : (k % 2 === (f.step > 0 ? 0 : 1) ? 2 : 0));
    p.ball(8, 23 - lift(0), 4, 3.5, LARVA);
    p.set(8, 21 - lift(0), tm.base);
    p.ball(13.5, 22 - lift(1), 4.5, 4, LARVA);
    p.set(13, 19 - lift(1), tm.base); p.set(14, 19 - lift(1), tm.light);
    const hy = 19 - lift(2) - (f.atk ? 1 : 0);
    p.ball(20, hy, 6, 5.5, LARVA);
    // feelers
    p.line(19, hy - 5, 17, hy - 9, LARVA.line); p.set(17, hy - 10, GLOW.base);
    p.line(22, hy - 5, 24, hy - 9, LARVA.line); p.set(24, hy - 10, GLOW.base);
    if (f.front) {
      p.eye(18, hy - 2, 1); p.eye(22, hy - 2, 1); p.cheek(23, hy + 2, PINK.light);
      if (f.atk) p.rect(20, hy + 2, 2, 1, INK);
    } else {
      p.rect(18, hy - 3, 4, 2, tm.base);
    }
  },
  Biter(p, f, tm) {
    const y = 19 - f.bob - (f.atk === 1 ? 2 : 0);
    p.box(11 + f.step, 25, 3, 2, PLUM); p.box(18 - f.step, 25, 3, 2, PLUM);
    p.ball(16, y, 8, 7.5, FLESH);
    // ear spikes
    p.ellipse(10, y - 7, 1.5, 2.5, PLUM.line); p.ellipse(10, y - 7, 0.8, 1.8, PLUM.base);
    p.ellipse(20, y - 8, 1.5, 2.5, PLUM.line); p.ellipse(20, y - 8, 0.8, 1.8, PLUM.base);
    if (f.front) {
      // huge grin with fangs
      const open = f.atk ? 4 : 2;
      p.ellipse(18, y + 2, 6, open, hex('#3a1530'));
      p.ellipse(18, y + 2 + open * 0.5, 3, open * 0.4, PINK.shade);
      for (const fx of [14, 17, 20, 22]) { p.set(fx, y + 1 - (open > 2 ? 1 : 0), WHITE); p.set(fx, y + 2 - (open > 2 ? 1 : 0), BONE.base); }
      p.eye(14, y - 5, 1); p.eye(19, y - 5, 1);
      p.ellipse(13, y + 4, 3, 2, tm.base);
    } else {
      p.ellipse(15, y - 2, 4, 3, tm.base); p.ellipse(14, y - 3, 2, 1.2, tm.light);
    }
  },
  Spitter(p, f, tm) {
    const y = 21 - f.bob;
    // frog legs
    p.ellipse(9 + f.step, 25, 3, 2, FROG.line); p.ellipse(9 + f.step, 25, 2, 1.2, FROG.base);
    p.ellipse(22 - f.step, 25, 3, 2, FROG.line); p.ellipse(22 - f.step, 25, 2, 1.2, FROG.base);
    p.ball(15.5, y, 9, 6, FROG);
    // eye bumps
    p.ball(11, y - 6, 3, 3, FROG); p.ball(19, y - 6, 3, 3, FROG);
    if (f.front) {
      const sac = f.atk === 1 ? 4.5 : 3;
      p.ball(18, y + 2, sac + 0.5, sac, SAC);
      p.eye(10, y - 7, 1); p.eye(18, y - 7, 1);
      p.line(12, y - 1, 22, y - 1, FROG.line);
      p.rect(9, y + 1, 3, 2, tm.base);
      if (f.atk === 2) { p.ball(26, y - 2, 2, 2, GLOW); p.set(28, y - 3, SAC.light); }
    } else {
      p.ellipse(15, y - 1, 5, 3, tm.base); p.set(13, y - 2, tm.light); p.set(17, y - 1, tm.light);
    }
  },
  Brute(p, f, tm) {
    const lunge = f.atk === 1 ? 2 : 0;
    const y = 17 - f.bob;
    for (const [lx, ph] of [[7, 1], [12, -1], [19, 1], [24, -1]]) p.box(lx + (f.step * ph > 0 ? 1 : 0), 24, 3, 4, PLUM);
    p.ball(15, y + 1, 12, 9, PLUM);
    // armour plates
    p.ball(12, y - 3, 7, 4, BONE); p.ball(19, y - 2, 6, 3.5, BONE);
    p.set(10, y - 4, WHITE);
    p.rect(9, y + 5, 12, 2, tm.base); p.rect(9, y + 5, 12, 1, tm.light);
    if (f.front) {
      const hx = 25 + lunge, hy = y + 3 + lunge;
      p.ball(hx, hy, 5, 4.5, PLUM);
      // horn
      p.line(hx + 2, hy - 2, hx + 5, hy - 8, BONE.line, 3); p.line(hx + 2, hy - 2, hx + 5, hy - 8, BONE.base, 1);
      p.eye(hx - 3, hy - 2, 1, hex('#c8102e')); p.line(hx - 4, hy - 3, hx - 1, hy - 2, INK);
      p.rect(hx - 1, hy + 2, 3, 1, BONE.light);
    }
  },
  Gloom(p, f, tm) {
    const y = 13 - f.bob;
    // tentacles wave
    for (let k = 0; k < 4; k++) {
      const tx = 10 + k * 4, sway = ((k + (f.wing ? 1 : 0)) % 2 ? 1 : -1);
      p.line(tx, y + 5, tx + sway, y + 10, GLOW.line, 3);
      p.line(tx, y + 5, tx + sway, y + 10, GLOW.base, 1);
      p.set(tx + sway, y + 11, GLOW.light);
    }
    // cap
    p.ball(16, y, 9, 7, JELLY);
    p.rect(8, y + 4, 17, 2, PLUM.base);
    for (const [sx, sy] of [[11, y - 4], [19, y - 5], [15, y - 2]]) p.ellipse(sx, sy, 1.4, 1.1, tm.light);
    if (f.front) {
      // sleepy eyes
      p.rect(12, y + 1, 3, 1, INK); p.rect(18, y + 1, 3, 1, INK); p.set(12, y, INK); p.set(20, y, INK);
      p.cheek(11, y + 3, PINK.light); p.cheek(20, y + 3, PINK.light);
      if (f.atk === 1) p.ellipse(16, y + 12, 3, 2, hex('#b6ff8a'));
    }
  },
};

/** Frame parameters for column c. */
function frameOf(col, front) {
  const f = { front, bob: 0, step: 0, atk: 0, wing: 0 };
  if (col <= 1) { f.bob = col; f.wing = col; }
  else if (col <= 5) { const k = col - 2; f.step = [1, 0, -1, 0][k]; f.bob = k % 2 ? 1 : 0; f.wing = k % 2; }
  else { f.atk = col - 5; f.wing = col - 6; }
  return f;
}

/**
 * Paint the full sheet for a team colour.
 * @param {string} teamHex e.g. '#4aa3ff'
 * @returns {{width: number, height: number, data: Uint8ClampedArray}}
 */
export function paintSheet(teamHex) {
  const width = COLS * CELL, height = UNITS.length * 2 * CELL;
  const data = new Uint8ClampedArray(width * height * 4);
  const tm = mat(teamHex);
  UNITS.forEach((u, type) => {
    const design = DESIGNS[u.name];
    for (let facing = 0; facing < 2; facing++) {
      for (let col = 0; col < COLS; col++) {
        const p = new Painter();
        design(p, frameOf(col, facing === 0), tm);
        const ox = col * CELL, oy = (type * 2 + facing) * CELL;
        for (let y = 0; y < CELL; y++) data.set(p.px.subarray(y * CELL * 4, (y + 1) * CELL * 4), ((oy + y) * width + ox) * 4);
      }
    }
  });
  return { width, height, data };
}

/** Source rect of a frame in the sheet. */
export function frameRect(type, back, col) {
  return { sx: col * CELL, sy: (type * 2 + (back ? 1 : 0)) * CELL, sw: CELL, sh: CELL };
}
