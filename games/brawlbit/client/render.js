// Brawlbit rendering: procedural pixel-art fighters (posed skeletons drawn
// with chunky outlined limbs), a parallax night street, effects and the HUD.
// Everything here is presentation only; the simulation lives in sim.js.
import { FX, ST, PH, MV, Moves, Chars, IN, RoundFrames, IntroFrames } from './sim.js';

export const VIEW_W = 384, VIEW_H = 216, FLOOR_Y = 196;

/** Per-character look. */
export const LOOKS = [
  { // Rook: street brawler, red jacket, white headband
    scale: 1, limb: 5, torso: 11, skin: '#e3a678', top: '#d8343f', top2: '#9e1f2b', legs: '#2b3a67', shoe: '#f2efe6',
    hair: '#1c1420', band: '#f4f0e6', glove: '#f4f0e6', accent: '#ffd166', spark: ['#9fe7ff', '#3fa9ff', '#ffffff'],
  },
  { // Vex: kickboxer, teal top, pink ponytail
    scale: 0.94, limb: 4, torso: 9, skin: '#9a5f3e', top: '#25b8a8', top2: '#167a70', legs: '#1d1a2f', shoe: '#e83f6f',
    hair: '#ff6fb5', band: null, glove: '#e83f6f', accent: '#2ec4b6', spark: ['#ffd0f0', '#ff6fb5', '#ffffff'],
  },
  { // Mallet: heavyweight, purple tank, beard
    scale: 1.14, limb: 7, torso: 15, skin: '#f0c08a', top: '#6b3fa0', top2: '#4a2a72', legs: '#5a3b26', shoe: '#2a1d14',
    hair: '#3a2416', band: null, glove: '#c9852f', accent: '#ffb347', spark: ['#ffe2a8', '#ff9f1c', '#ffffff'],
  },
];

/** Second-player colours for mirror matches. */
const ALT = [
  { top: '#3f6fd8', top2: '#24438e', legs: '#2a2a2a', shoe: '#ffd166', band: '#ffd166', glove: '#ffd166' },
  { top: '#f2c14e', top2: '#b08420', legs: '#3b1f4a', shoe: '#7a5cff', hair: '#7a5cff', glove: '#7a5cff' },
  { top: '#2f8f4e', top2: '#1d5e33', legs: '#2b2b3a', shoe: '#111111', hair: '#a8a8a8', glove: '#8f8f8f' },
];

const OUTLINE = '#120d1d';

// --- poses ----------------------------------------------------------------------
// Angles in degrees: 0 = straight down, 90 = forward, 180 = up. Arm/leg entries
// are [upper, lower relative to upper]. hip: hip height (px), lean: torso tilt
// forward, dx: hip offset forward, rot: whole-body rotation (lying down).

/** @typedef {{hip: number, lean: number, dx?: number, head?: number, fa: number[], ba: number[], fl: number[], bl: number[], rot?: number}} Pose */

/** @type {Record<string, Pose>} */
const P = {
  idle: { hip: 30, lean: 6, fa: [35, 115], ba: [15, 125], fl: [16, -14], bl: [-16, -8] },
  idle2: { hip: 29, lean: 8, fa: [38, 112], ba: [18, 122], fl: [17, -17], bl: [-15, -11] },
  walkA: { hip: 30, lean: 8, fa: [40, 110], ba: [10, 125], fl: [28, -10], bl: [-24, -16] },
  walkB: { hip: 31, lean: 8, fa: [30, 118], ba: [22, 118], fl: [-10, -30], bl: [12, -4] },
  crouch: { hip: 17, lean: 22, fa: [50, 100], ba: [30, 115], fl: [80, -105], bl: [-15, -120] },
  jump: { hip: 34, lean: 4, fa: [120, 40], ba: [100, 50], fl: [70, -110], bl: [20, -95] },
  land: { hip: 22, lean: 18, fa: [40, 100], ba: [20, 110], fl: [55, -85], bl: [-25, -70] },
  stL: { hip: 30, lean: 10, dx: 2, fa: [90, 0], ba: [15, 125], fl: [18, -14], bl: [-20, -6] },
  stH: { hip: 29, lean: 20, dx: 5, fa: [95, 0], ba: [-25, 60], fl: [30, -20], bl: [-30, 0] },
  stHwind: { hip: 30, lean: -6, dx: -2, fa: [10, 140], ba: [30, 110], fl: [12, -12], bl: [-18, -6] },
  crL: { hip: 17, lean: 22, fa: [85, 0], ba: [30, 115], fl: [80, -105], bl: [-15, -120] },
  crH: { hip: 13, lean: -10, dx: 2, fa: [60, 40], ba: [-40, 50], fl: [92, 0], bl: [-60, -80] },
  jL: { hip: 34, lean: 10, fa: [120, 40], ba: [100, 50], fl: [95, -110], bl: [10, -80] },
  jH: { hip: 34, lean: -12, fa: [140, 20], ba: [60, 60], fl: [60, 0], bl: [-5, -90] },
  spark0: { hip: 28, lean: -8, dx: -3, fa: [-20, 90], ba: [-30, 100], fl: [20, -20], bl: [-24, -4] },
  spark1: { hip: 28, lean: 16, dx: 4, fa: [92, 0], ba: [85, 5], fl: [32, -20], bl: [-28, 0] },
  rise0: { hip: 22, lean: 18, fa: [60, 80], ba: [20, 100], fl: [60, -80], bl: [-20, -60] },
  rise1: { hip: 40, lean: -4, fa: [172, 0], ba: [20, 60], fl: [30, -50], bl: [-5, -10] },
  dash: { hip: 30, lean: -22, fa: [150, 40], ba: [40, 80], fl: [88, 0], bl: [-30, -70] },
  quake0: { hip: 32, lean: -10, fa: [175, -10], ba: [168, -10], fl: [18, -10], bl: [-18, -6] },
  quake1: { hip: 20, lean: 40, dx: 4, fa: [70, 0], ba: [62, 0], fl: [45, -60], bl: [-30, -50] },
  hit: { hip: 29, lean: -22, dx: -3, head: -20, fa: [-30, 60], ba: [-50, 40], fl: [10, -10], bl: [-25, -5] },
  block: { hip: 29, lean: -4, dx: -1, fa: [55, 120], ba: [45, 128], fl: [14, -14], bl: [-18, -8] },
  blockLow: { hip: 17, lean: 12, fa: [55, 115], ba: [45, 125], fl: [80, -105], bl: [-15, -120] },
  knock: { hip: 26, lean: -55, head: -20, fa: [-100, 30], ba: [-80, 20], fl: [60, -20], bl: [30, -40] },
  down: { hip: 6, lean: -88, dx: -10, head: -5, fa: [-150, 20], ba: [-170, 10], fl: [90, 0], bl: [80, -10], rot: 0 },
  win: { hip: 31, lean: 0, fa: [176, 6], ba: [30, -60], fl: [14, -6], bl: [-14, -4] },
};

const lerp = (a, b, t) => a + (b - a) * t;
/** @param {Pose} a @param {Pose} b @param {number} t @returns {Pose} */
function blend(a, b, t) {
  const l2 = (x, y) => [lerp(x[0], y[0], t), lerp(x[1], y[1], t)];
  return { hip: lerp(a.hip, b.hip, t), lean: lerp(a.lean, b.lean, t), dx: lerp(a.dx || 0, b.dx || 0, t), head: lerp(a.head || 0, b.head || 0, t),
    fa: l2(a.fa, b.fa), ba: l2(a.ba, b.ba), fl: l2(a.fl, b.fl), bl: l2(a.bl, b.bl) };
}

/** Pose for a move at a given frame: wind up -> strike -> recover. */
function movePose(f, base) {
  const mv = Moves[f.Move], t = f.MFrame;
  const strike = { [MV.StL]: P.stL, [MV.StH]: P.stH, [MV.CrL]: P.crL, [MV.CrH]: P.crH, [MV.JL]: P.jL, [MV.JH]: P.jH,
    [MV.Spark]: P.spark1, [MV.Rise]: P.rise1, [MV.Dash]: P.dash, [MV.Quake]: P.quake1 }[f.Move];
  const wind = { [MV.StH]: P.stHwind, [MV.Spark]: P.spark0, [MV.Rise]: P.rise0, [MV.Quake]: P.quake0, [MV.Dash]: P.crouch }[f.Move] || base;
  if (t <= mv.Startup) return blend(base, wind, Math.min(1, t / Math.max(1, mv.Startup * 0.6)));
  if (t <= mv.Startup + mv.Active + 2) return strike;
  return blend(strike, base, Math.min(1, (t - mv.Startup - mv.Active - 2) / Math.max(1, mv.Recovery * 0.8)));
}

/** @param {any} f fighter @param {number} time seconds (idle animation) */
export function poseFor(f, time) {
  const crouching = (f.Prev & IN.DOWN) !== 0;
  switch (f.State) {
    case ST.Walk: { const ph = (f.SFrame / 9) % 2; return ph < 1 ? blend(P.walkA, P.walkB, ph) : blend(P.walkB, P.walkA, ph - 1); }
    case ST.Crouch: return f.SFrame < 3 ? blend(P.idle, P.crouch, f.SFrame / 3) : P.crouch;
    case ST.JumpSquat: return P.land;
    case ST.Air: return f.Move >= 0 ? movePose(f, P.jump) : P.jump;
    case ST.Land: return P.land;
    case ST.Attack: return movePose(f, f.Move === MV.CrL || f.Move === MV.CrH ? P.crouch : P.idle);
    case ST.Hit: return P.hit;
    case ST.Block: return crouching ? P.blockLow : P.block;
    case ST.Knock: return P.knock;
    case ST.Down: case ST.KO: return P.down;
    case ST.GetUp: return blend(P.down, P.idle, Math.min(1, f.SFrame / 12));
    case ST.Win: return P.win;
  }
  const b = (Math.sin(time * 5) + 1) / 2;
  return blend(P.idle, P.idle2, b);
}

// --- drawing ----------------------------------------------------------------------

const DEG = Math.PI / 180;

/**
 * Draw a fighter. (x, y) is the feet position on screen; s = pixel scale
 * (1 in the pixel view, larger for menu portraits).
 * @param {import('../lib/slop/index.js').Batch2D} b
 * @param {Pose} pose @param {number} ch @param {number} facing
 * @param {{flash?: boolean, s?: number, alt?: boolean}} [o]
 */
export function drawFighter(b, x, y, pose, ch, facing, o = {}) {
  const L = o.alt ? { ...LOOKS[ch], ...ALT[ch] } : LOOKS[ch], s = (o.s || 1) * L.scale;
  const flash = o.flash;
  const col = (c) => (flash ? '#ffffff' : c);
  const dir = (deg) => [Math.sin(deg * DEG) * facing, Math.cos(deg * DEG)];
  const rot = (pose.rot || 0);
  const hipX = x + (pose.dx || 0) * s * facing, hipY = y - pose.hip * s;
  const ld = pose.lean + rot;
  const torsoLen = 22 * s;
  const chestX = hipX + Math.sin(ld * DEG) * torsoLen * facing, chestY = hipY - Math.cos(ld * DEG) * torsoLen;
  const limb = (ox, oy, [a1, a2], l1, l2) => {
    const d1 = dir(a1), d2 = dir(a1 + a2);
    const kx = ox + d1[0] * l1 * s, ky = oy + d1[1] * l1 * s;
    return [ox, oy, kx, ky, kx + d2[0] * l2 * s, ky + d2[1] * l2 * s];
  };
  const armF = limb(chestX, chestY + 2 * s, pose.fa, 11, 11);
  const armB = limb(chestX - 2 * s * facing, chestY + 2 * s, pose.ba, 11, 11);
  const legF = limb(hipX + 2 * s * facing, hipY, pose.fl, 14, 15);
  const legB = limb(hipX - 2 * s * facing, hipY, pose.bl, 14, 15);
  const lw = L.limb * s, ow = lw + 2 * (o.s || 1);
  const seg = (p, c1, c2, w, end) => {
    b.line(p[0], p[1], p[2], p[3], OUTLINE, w + 2 * (o.s || 1));
    b.line(p[2], p[3], p[4], p[5], OUTLINE, w + 2 * (o.s || 1));
    b.line(p[0], p[1], p[2], p[3], col(c1), w);
    b.line(p[2], p[3], p[4], p[5], col(c2), w);
    if (end) { b.circle(p[4], p[5], w * 0.75 + (o.s || 1), OUTLINE); b.circle(p[4], p[5], w * 0.75, col(end)); }
  };
  // legs end in a short foot pointing the way the shin is bent (or forward)
  const leg = (p) => {
    seg(p, L.legs, L.legs, lw + s, null);
    const fx = p[4] + 5 * s * facing, fy = p[5] + (p[5] >= y - 2 ? 0 : 1 * s);
    b.line(p[4] - s * facing, p[5], fx, fy, OUTLINE, lw + 2 * (o.s || 1));
    b.line(p[4] - s * facing, p[5], fx, fy, col(L.shoe), lw);
  };
  const darker = (c) => c; // keep palette flat; back limbs use top2/legs
  // back limbs
  seg(armB, L.top2, L.skin, lw, L.glove);
  leg(legB);
  // torso
  b.line(hipX, hipY, chestX, chestY, OUTLINE, L.torso * s + 2 * (o.s || 1));
  b.line(hipX, hipY, chestX, chestY, col(L.top), L.torso * s);
  b.line(hipX, hipY, hipX + (chestX - hipX) * 0.25, hipY + (chestY - hipY) * 0.25, col(L.legs), L.torso * s * 0.9);
  // front leg
  leg(legF);
  // head
  const hd = ld + (pose.head || 0);
  const hx = chestX + Math.sin(hd * DEG) * 8 * s * facing, hy = chestY - Math.cos(hd * DEG) * 8 * s;
  const hr = 6.5 * s;
  b.circle(hx, hy, hr + (o.s || 1), OUTLINE);
  b.circle(hx, hy, hr, col(L.skin));
  // hair / details
  if (ch === 0) {
    b.rect(hx - hr, hy - hr, hr * 2, hr * 0.8, col(L.hair));
    b.line(hx - hr * facing * 0.2, hy - hr * 0.9, hx - hr * facing * 1.4, hy - hr * 1.3, col(L.hair), 3 * s);
    b.rect(hx - hr, hy - hr * 0.3, hr * 2, 2 * s, col(L.band));
    b.line(hx - hr * facing, hy - hr * 0.2, hx - hr * facing * 1.9, hy + hr * 0.4, col(L.band), 2 * s);
  } else if (ch === 1) {
    b.rect(hx - hr, hy - hr, hr * 2, hr * 0.7, col(L.hair));
    b.line(hx - hr * facing * 0.6, hy - hr * 0.5, hx - hr * facing * 2.2, hy + hr * 0.9, OUTLINE, 5 * s);
    b.line(hx - hr * facing * 0.6, hy - hr * 0.5, hx - hr * facing * 2.2, hy + hr * 0.9, col(L.hair), 3 * s);
  } else {
    b.rect(hx - hr * 0.9, hy + hr * 0.1, hr * 1.8, hr * 0.85, col(L.hair));
  }
  // eye
  b.rect(hx + hr * 0.35 * facing - s, hy - hr * 0.2, 2 * s, 2 * s, OUTLINE);
  // front arm last (in front of body)
  seg(armF, L.top, L.skin, lw, L.glove);
  void darker; void ow;
}

/** Ground shadow under a fighter. */
export function drawShadow(b, x, heightPx, ch) {
  const w = (18 - Math.min(10, heightPx / 10)) * LOOKS[ch].scale;
  b.rect(Math.round(x - w), FLOOR_Y - 1, Math.round(w * 2), 3, '#0a0812aa');
}

// --- stage --------------------------------------------------------------------------

function hashf(n) { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); }

/**
 * Night street stage with parallax. camX = world x (px) at the view centre.
 * @param {import('../lib/slop/index.js').Batch2D} b
 */
export function drawStage(b, camX, time) {
  b.gradientRect(0, 0, VIEW_W, FLOOR_Y, '#120c2a', '#3b2459');
  // stars
  for (let i = 0; i < 60; i++) {
    const sx = Math.floor((hashf(i) * 900 - camX * 0.05) % VIEW_W + VIEW_W) % VIEW_W, sy = Math.floor(hashf(i + 99) * 90);
    if ((Math.floor(time * 2 + i) % 7) !== 0) b.rect(sx, sy, 1, 1, i % 5 ? '#c9c2ff' : '#ffffff');
  }
  // moon
  b.circle(300 - camX * 0.04, 38, 16, '#fff2c7');
  b.circle(306 - camX * 0.04, 34, 14, '#2a1b49');
  // far skyline
  const layer = (par, baseY, hMin, hMax, color, win, seed) => {
    const off = camX * par;
    for (let i = -2; i < 18; i++) {
      const bx = Math.floor(i * 34 - (off % 34)), k = i + Math.floor(off / 34) + seed;
      const h = hMin + Math.floor(hashf(k) * (hMax - hMin)), w = 26 + Math.floor(hashf(k + 7) * 10);
      b.rect(bx, baseY - h, w, h, color);
      if (win) {
        for (let wy = baseY - h + 6; wy < baseY - 6; wy += 7) {
          for (let wx = bx + 4; wx < bx + w - 4; wx += 6) {
            const lit = hashf(k * 31 + wx * 3 + wy) > 0.62;
            if (lit) b.rect(wx, wy, 3, 3, (Math.floor(time * 0.5 + wx + wy) % 23 === 0) ? '#3b2459' : win);
          }
        }
      }
    }
  };
  layer(0.25, 150, 30, 80, '#24183f', null, 0);
  layer(0.5, 170, 30, 90, '#1a1230', '#ffcf6b', 50);
  // neon sign
  const sx = 210 - camX * 0.5 + 192;
  const on = Math.floor(time * 3) % 9 !== 0;
  b.rect(sx - 2, 96, 64, 18, '#0d0a18');
  b.text('BRAWL', sx + 30, 100, { size: 8, align: 'center', color: on ? '#ff4fd8' : '#4a2550' });
  // street
  b.rect(0, FLOOR_Y - 14, VIEW_W, 14, '#2a2340');
  b.rect(0, FLOOR_Y - 14, VIEW_W, 2, '#4a3f6b');
  b.rect(0, FLOOR_Y, VIEW_W, VIEW_H - FLOOR_Y, '#191428');
  const off = camX % 48;
  for (let i = -1; i < 10; i++) b.rect(Math.floor(i * 48 - off), FLOOR_Y + 8, 24, 3, '#3a3156');
  // street lamps
  for (let i = -1; i < 4; i++) {
    const lx = Math.floor(i * 160 - ((camX * 1) % 160) + 80);
    b.rect(lx, FLOOR_Y - 90, 3, 76, '#0d0a18');
    b.rect(lx - 6, FLOOR_Y - 92, 15, 4, '#0d0a18');
    b.setBlend('add');
    b.glow(lx + 1, FLOOR_Y - 86, 30, '#ffcf6b33');
    b.setBlend('alpha');
    b.rect(lx - 3, FLOOR_Y - 88, 9, 2, '#ffe9a8');
  }
}

/** Projectile drawing. */
export function drawProjectile(b, p, sx, time, ch) {
  const mvd = Moves[p.Move];
  const y = FLOOR_Y - (mvd.ProjY0 + mvd.ProjY1) / 2;
  const L = LOOKS[ch];
  if (p.Move === MV.Quake) {
    for (let i = 0; i < 4; i++) {
      const rx = sx - Math.sign(p.VX) * i * 7, h = 6 + ((i + Math.floor(time * 20)) % 3) * 3;
      b.rect(Math.round(rx - 3), FLOOR_Y - h, 6, h, i === 0 ? '#ffb347' : '#8a5a2b');
    }
    return;
  }
  b.setBlend('add');
  b.glow(sx, y, 20, L.spark[1] + '88');
  b.setBlend('alpha');
  const r = 6 + (Math.floor(time * 20) % 2);
  b.circle(sx, y, r + 1, OUTLINE);
  b.circle(sx, y, r, L.spark[1]);
  b.circle(sx, y, r - 3, L.spark[0]);
  for (let i = 1; i < 4; i++) b.rect(Math.round(sx - Math.sign(p.VX) * (8 + i * 6)), Math.round(y - 1 + Math.sin(time * 30 + i) * 2), 4 - i, 2, L.spark[1]);
}

// --- effects --------------------------------------------------------------------------

export class Effects {
  constructor() { /** @type {any[]} */ this.parts = []; this.shake = 0; }
  /** @param {number} x @param {number} y world px (y up from floor) */
  burst(x, y, color, n = 10, speed = 3) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = speed * (0.4 + Math.random());
      this.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 14 + Math.random() * 10, color, size: Math.random() < 0.3 ? 3 : 2 });
    }
  }
  dust(x) {
    for (let i = 0; i < 6; i++) this.parts.push({ x: x + (Math.random() - 0.5) * 20, y: 2, vx: (Math.random() - 0.5) * 1.5, vy: Math.random() * 1.2, life: 16, color: '#8a80a8', size: 2 });
  }
  update() {
    for (const p of this.parts) { p.x += p.vx; p.y += p.vy; p.vy -= 0.15; p.life--; }
    this.parts = this.parts.filter((p) => p.life > 0);
    this.shake *= 0.85;
  }
  /** @param {(x: number) => number} toScreen world px -> screen x */
  draw(b, toScreen) {
    for (const p of this.parts) b.rect(Math.round(toScreen(p.x)), Math.round(FLOOR_Y - p.y), p.size, p.size, p.color);
  }
}

// --- HUD --------------------------------------------------------------------------------

/**
 * @param {import('../lib/slop/index.js').Batch2D} b
 * @param {any} m match @param {string[]} names @param {{drain: number[]}} hud
 */
export function drawHUD(b, m, names, hud) {
  const barW = 150, barH = 9, top = 10;
  for (let i = 0; i < 2; i++) {
    const f = m.F[i], max = Chars[f.Char].Health;
    const frac = Math.max(0, f.Health / max);
    hud.drain[i] = Math.max(frac, (hud.drain[i] ?? 1) - 0.006);
    if (hud.drain[i] < frac) hud.drain[i] = frac;
    const x = i === 0 ? 10 : VIEW_W - 10 - barW;
    b.rect(x - 2, top - 2, barW + 4, barH + 4, OUTLINE);
    b.rect(x, top, barW, barH, '#3a1020');
    const dw = Math.round(barW * hud.drain[i]), hw = Math.round(barW * frac);
    const col = frac > 0.5 ? '#ffd166' : frac > 0.25 ? '#ff9f1c' : '#ff4d4d';
    if (i === 0) { b.rect(x + barW - dw, top, dw, barH, '#e83f6f'); b.rect(x + barW - hw, top, hw, barH, col); }
    else { b.rect(x, top, dw, barH, '#e83f6f'); b.rect(x, top, hw, barH, col); }
    b.rect(x, top, barW, 2, '#ffffff44');
    const name = (names[i] || Chars[f.Char].Name).toUpperCase().slice(0, 14);
    b.text(name, i === 0 ? x : x + barW, top + barH + 4, { size: 8, align: i === 0 ? 'left' : 'right', color: '#f4f0e6' });
    b.text(Chars[f.Char].Name.toUpperCase(), i === 0 ? x : x + barW, top + barH + 13, { size: 8, align: i === 0 ? 'left' : 'right', color: LOOKS[f.Char].accent });
    for (let w = 0; w < 2; w++) {
      const px = i === 0 ? x + barW - 8 - w * 10 : x + w * 10 + 2;
      b.rect(px, top + barH + 5, 6, 6, OUTLINE);
      b.rect(px + 1, top + barH + 6, 4, 4, m.Wins[i] > w ? '#ffd166' : '#2a2340');
    }
    if (f.Combo >= 2 && (f.State === ST.Hit || f.State === ST.Knock)) {
      const cx = i === 0 ? VIEW_W - 70 : 70;
      b.text(`${f.Combo} HITS`, cx, 60, { size: 16, align: 'center', color: '#ffd166' });
      b.text(`${f.ComboDmg} DMG`, cx, 78, { size: 8, align: 'center', color: '#f4f0e6' });
    }
  }
  const secs = Math.ceil(m.Timer / 60);
  b.rect(VIEW_W / 2 - 14, top - 4, 28, 20, OUTLINE);
  b.text(String(secs).padStart(2, '0'), VIEW_W / 2, top - 1, { size: 16, align: 'center', color: secs <= 10 ? '#ff4d4d' : '#f4f0e6' });
}

/** Big centre banners (ROUND n / FIGHT! / K.O. / winner). */
export function drawBanner(b, m, names) {
  let text = '', sub = '', color = '#ffd166';
  if (m.Phase === PH.Intro) {
    text = m.PhaseT < IntroFrames - 30 ? `ROUND ${m.Round}` : 'FIGHT!';
    if (m.PhaseT >= IntroFrames - 30) color = '#ff4d4d';
  } else if (m.Phase === PH.Fight && m.PhaseT < 30) {
    text = 'FIGHT!'; color = '#ff4d4d';
  } else if (m.Phase === PH.KO) {
    const ko = m.F[0].Health <= 0 || m.F[1].Health <= 0;
    text = m.PhaseT < 70 ? (ko ? 'K.O.' : 'TIME') : m.RoundWin === 2 ? 'DRAW' : `${(names[m.RoundWin] || Chars[m.F[m.RoundWin].Char].Name).toUpperCase()}`;
    if (m.PhaseT >= 70 && m.RoundWin < 2) sub = 'WINS THE ROUND';
  } else if (m.Phase === PH.Done) {
    text = m.Winner === 2 ? 'DRAW GAME' : `${(names[m.Winner] || Chars[m.F[m.Winner].Char].Name).toUpperCase()}`;
    sub = m.Winner === 2 ? '' : 'WINS!';
  }
  if (!text) return;
  const y = 82;
  const size = text.length * 24 <= VIEW_W - 16 ? 32 : 16; // long names drop to 2x
  const ty = size === 32 ? y : y + 12;
  b.text(text, VIEW_W / 2 + size / 16, ty + size / 16, { size, align: 'center', color: OUTLINE });
  b.text(text, VIEW_W / 2, ty, { size, align: 'center', color });
  if (sub) {
    b.text(sub, VIEW_W / 2 + 1, y + 38, { size: 16, align: 'center', color: OUTLINE });
    b.text(sub, VIEW_W / 2, y + 37, { size: 16, align: 'center', color: '#f4f0e6' });
  }
}

/** Debug: hurtboxes (blue) and active hitboxes (red). */
export function drawBoxes(b, m, toScreen, attackBox) {
  for (let i = 0; i < 2; i++) {
    const f = m.F[i];
    const top = f.State === ST.Crouch || f.Move === MV.CrL || f.Move === MV.CrH ? 46 : 72;
    b.rectOutline(toScreen(f.X / FX) - 11, FLOOR_Y - f.Y / FX - top, 22, top, '#3fa9ff', 1);
    const ab = attackBox(m, i);
    if (ab) b.rectOutline(toScreen(ab[0] / FX), FLOOR_Y - ab[3] / FX, (ab[1] - ab[0]) / FX, (ab[3] - ab[2]) / FX, '#ff4d4d', 1);
  }
}

export { RoundFrames };
