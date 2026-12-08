// Brawlbit client: chunky pixel menus, character select, online rollback duels,
// spectating, and offline Versus CPU / Local Versus / Training.
import {
  createApp, GameClient, identity, RollbackSession, AccountWidget, PixelView, pixelTheme, createTheme,
} from '../lib/slop/index.js';
import { brawlbitSim, newMatch, step, attackBox, FX, IN, ST, PH, MV, Moves, Chars, RoundFrames, ChargeTime } from './sim.js';
import {
  VIEW_W, VIEW_H, FLOOR_Y, LOOKS, poseFor, drawFighter, drawShadow, drawStage, drawProjectile,
  Effects, drawHUD, drawBanner, drawBoxes,
} from './render.js';
import { CPU } from './ai.js';

const app = await createApp({ clearColor: '#05040a', theme: pixelTheme });
const { ui, input, audio } = app;
const view = new PixelView(app.gl, { width: VIEW_W, height: VIEW_H });
const id = identity();
const client = new GameClient({ game: 'brawlbit' });
const account = new AccountWidget(id);
const fx = new Effects();

// --- input ------------------------------------------------------------------------

// Single-player controls accept both layouts; local versus splits them.
const SOLO = {
  left: ['ArrowLeft', 'KeyA', 'Pad:Left', 'Pad:LStickLeft'], right: ['ArrowRight', 'KeyD', 'Pad:Right', 'Pad:LStickRight'],
  up: ['ArrowUp', 'KeyW', 'Pad:Up', 'Pad:LStickUp'], down: ['ArrowDown', 'KeyS', 'Pad:Down', 'Pad:LStickDown'],
  light: ['KeyJ', 'KeyZ', 'KeyF', 'Pad:X', 'Pad:A'], heavy: ['KeyK', 'KeyX', 'KeyG', 'Pad:Y', 'Pad:B'],
};
const P1 = {
  left: ['KeyA', 'Pad:Left', 'Pad:LStickLeft'], right: ['KeyD', 'Pad:Right', 'Pad:LStickRight'],
  up: ['KeyW', 'Pad:Up', 'Pad:LStickUp'], down: ['KeyS', 'Pad:Down', 'Pad:LStickDown'],
  light: ['KeyF', 'Pad:X', 'Pad:A'], heavy: ['KeyG', 'Pad:Y', 'Pad:B'],
};
const P2 = {
  left: ['ArrowLeft'], right: ['ArrowRight'], up: ['ArrowUp'], down: ['ArrowDown'],
  light: ['KeyK', 'Numpad1'], heavy: ['KeyL', 'Numpad2'],
};
for (const [pre, set] of [['s_', SOLO], ['p1_', P1], ['p2_', P2]]) {
  for (const [k, codes] of Object.entries(set)) input.bind(pre + k, codes);
}

/** @param {'s_'|'p1_'|'p2_'} pre */
function bitsFor(pre) {
  if (ui.wantsKeyboard) return 0;
  let b = 0;
  if (input.active(pre + 'left')) b |= IN.LEFT;
  if (input.active(pre + 'right')) b |= IN.RIGHT;
  if (input.active(pre + 'up')) b |= IN.UP;
  if (input.active(pre + 'down')) b |= IN.DOWN;
  if (input.active(pre + 'light')) b |= IN.LIGHT;
  if (input.active(pre + 'heavy')) b |= IN.HEAVY;
  return b;
}

// --- chunky theme: the UI uses the same pixel size as the game view -----------------

let unit = 3;
let themeUnit = 0;
function updateTheme() {
  unit = Math.max(2, view.rect.scale || 2);
  if (unit === themeUnit) return;
  themeUnit = unit;
  ui.theme = createTheme(pixelTheme, {
    fontSize: 8 * unit, titleSize: 8 * unit, padding: 6 * unit, gap: 3 * unit, rowHeight: 15 * unit, bevel: unit,
  });
}
/** view pixels -> CSS px for panel sizes */
const px = (n) => Math.round(n * unit);

// --- state ------------------------------------------------------------------------

/** @type {'connecting'|'menu'|'select'|'lobby'|'play'|'results'|'local'|'rooms'|'leaderboard'|'account'|'controls'} */
let screen = 'connecting';
let connectError = '';
let statusMsg = '';
let busy = false;
let joinCode = '';
let showDebug = false;
let showBoxes = false;
let desyncs = 0;
let confirmLeave = false;
/** @type {RollbackSession<any>|null} */
let session = null;
/** @type {{slot: number, id: string, name: string}[]} */
let slots = [];
/** last online match state, kept for the results screen */
let lastState = null;
/** @type {any} */
let lastResult = null;
/** @type {any[]} */
let rooms = [];
/** @type {any} */
let leaderboard = null;
const hud = { drain: [1, 1] };

/**
 * Offline match.
 * @type {{kind: 'cpu'|'local'|'training'|'attract', m: any, cpus: (CPU|null)[], names: string[], acc: number, paused: boolean, chars: number[], level: string, doneAt: number}|null}
 */
let local = null;
/** Attract-mode match behind the menus. */
let attract = null;

/** Offline character select. */
const sel = { kind: /** @type {'cpu'|'local'|'training'} */ ('cpu'), picks: [0, 1], locked: [false, false], level: 'normal', t: 0, _cpuAt: 0, _goAt: 0 };
/** My pick in the online lobby (sent to the server). */
let myPick = 0;

async function connect() {
  screen = 'connecting';
  connectError = '';
  try {
    await id.me();
    await client.connect();
    screen = 'menu';
  } catch (e) {
    connectError = e.message || String(e);
  }
}

client.on('reconnecting', () => { statusMsg = 'CONNECTION LOST - RECONNECTING'; });
client.on('open', () => { statusMsg = ''; });
client.on('room', (r) => {
  if (!r && ['lobby', 'play', 'results'].includes(screen)) { endSession(); screen = 'menu'; }
});
client.on('rb.start', (start) => {
  endSession();
  slots = start.slots;
  lastResult = null;
  hud.drain = [1, 1];
  // A little input delay hides most rollbacks at typical latencies.
  session = new RollbackSession(client, brawlbitSim, start, { inputDelay: 2 });
  session.on('desync', (d) => { desyncs++; console.warn('desync', d); });
  confirmLeave = false;
  screen = 'play';
});
client.on('rb.end', (res) => {
  lastResult = res;
  if (session) lastState = session.state;
  if (screen === 'play') { screen = 'results'; ui.blockInput(1); }
});

function endSession() {
  if (session) { session.dispose(); session = null; }
}

async function act(fn) {
  if (busy) return;
  busy = true;
  statusMsg = '';
  try { await fn(); } catch (e) { statusMsg = (e.message || String(e)).toUpperCase(); }
  busy = false;
}

// --- sound -----------------------------------------------------------------------

const sfx = {
  hit: (heavy) => {
    audio.noise({ duration: heavy ? 0.16 : 0.08, volume: heavy ? 0.3 : 0.2, freq: heavy ? 700 : 1400 });
    audio.tone({ freq: heavy ? 110 : 180, duration: 0.08, volume: 0.15, type: 'square', slide: 0.5 });
  },
  block: () => audio.tone({ freq: 900, duration: 0.05, volume: 0.08, type: 'square', slide: 0.7 }),
  ko: () => { audio.noise({ duration: 0.6, volume: 0.35, freq: 400 }); audio.tone({ freq: 220, duration: 0.7, volume: 0.15, type: 'sawtooth', slide: 0.25 }); },
  announce: (hi) => audio.tone({ freq: hi ? 784 : 523, duration: 0.15, volume: 0.12, type: 'square' }),
  move: () => audio.tone({ freq: 440, duration: 0.03, volume: 0.06, type: 'square' }),
  pick: () => [0, 1].forEach((i) => audio.tone({ freq: 523 * 2 ** (i * 7 / 12), duration: 0.08, delay: i * 0.07, volume: 0.1, type: 'square' })),
};

// --- match drawing ---------------------------------------------------------------

let fxFrame = -1;
let lastBanner = '';

/** Spawn effects and sounds from a match's per-frame events. */
function matchEvents(m, quiet) {
  if (m.Frame === fxFrame) return;
  fxFrame = m.Frame;
  const ev = m.Events;
  if (ev & 1) {
    const heavy = !!(ev & 8);
    fx.burst(m.HitX, m.HitY, heavy ? '#ffd166' : '#ffffff', heavy ? 16 : 9, heavy ? 3.5 : 2.5);
    fx.shake = Math.max(fx.shake, heavy ? 4 : 2);
    if (!quiet) sfx.hit(heavy);
  }
  if (ev & 2) { fx.burst(m.HitX, m.HitY, '#7fd8ff', 6, 2); if (!quiet) sfx.block(); }
  if (ev & 4) { fx.burst(m.HitX, m.HitY, '#ff4d4d', 30, 4.5); fx.shake = 8; if (!quiet) sfx.ko(); }
  for (const f of m.F) if (f.State === ST.Down && f.SFrame === 1) fx.dust(f.X / FX);
  const banner = m.Phase === PH.Intro ? (m.PhaseT < 60 ? 'round' : 'fight') : m.Phase === PH.Done ? 'done' : '';
  if (banner !== lastBanner && banner && !quiet) sfx.announce(banner === 'fight');
  lastBanner = banner;
}

let camX = 256;

/**
 * Draw a match into the pixel view.
 * @param {any} m @param {string[]} names @param {{hud?: boolean, banner?: boolean, quiet?: boolean, boxes?: boolean}} [o]
 */
function drawMatch(b, m, names, o = {}) {
  matchEvents(m, o.quiet);
  const mid = (m.F[0].X + m.F[1].X) / 2 / FX;
  const target = Math.max(VIEW_W / 2, Math.min(512 - VIEW_W / 2, mid));
  camX += (target - camX) * 0.25;
  const shakeX = fx.shake > 0.5 ? Math.round((Math.random() - 0.5) * fx.shake) : 0;
  const cx = Math.round(camX) - shakeX;
  const toScreen = (wx) => wx - cx + VIEW_W / 2;
  drawStage(b, cx, app.time);
  for (let i = 0; i < 2; i++) drawShadow(b, toScreen(m.F[i].X / FX), m.F[i].Y / FX, m.F[i].Char);
  // The attacking fighter is drawn on top.
  const order = m.F[1].State === ST.Attack && m.F[0].State !== ST.Attack ? [0, 1] : [1, 0];
  for (const i of order) {
    const f = m.F[i];
    const flash = (f.State === ST.Hit || f.State === ST.Knock) && m.Hitstop > 0 && Math.floor(app.time * 30) % 2 === 0;
    drawFighter(b, Math.round(toScreen(f.X / FX)), Math.round(FLOOR_Y - f.Y / FX), poseFor(f, app.time), f.Char, f.Facing || (i ? -1 : 1), { flash, alt: i === 1 && m.F[0].Char === f.Char });
  }
  for (let i = 0; i < 2; i++) {
    const p = m.P[i];
    if (p.Active) drawProjectile(b, p, Math.round(toScreen(p.X / FX)), app.time, m.F[i].Char);
  }
  fx.draw(b, toScreen);
  if (o.boxes) drawBoxes(b, m, toScreen, attackBox);
  if (o.hud !== false) {
    drawHUD(b, m, names, hud);
    if (o.banner !== false) drawBanner(b, m, names);
  }
}

// --- offline play -----------------------------------------------------------------

function newAttract() {
  const c0 = Math.floor(Math.random() * 3), c1 = (c0 + 1 + Math.floor(Math.random() * 2)) % 3;
  return { kind: 'attract', m: newMatch(c0, c1), cpus: [new CPU(0, 'hard'), new CPU(1, 'normal')], names: [], acc: 0, paused: false, chars: [c0, c1], level: 'hard', doneAt: 0 };
}

/** Advance an offline match in fixed 60 Hz steps. */
function runLocal(L, dt) {
  if (L.paused) { L.acc = 0; return; }
  L.acc = Math.min(L.acc + dt, 0.1);
  while (L.acc >= 1 / 60) {
    L.acc -= 1 / 60;
    const ins = [0, 0];
    for (let i = 0; i < 2; i++) {
      const cpu = L.cpus[i];
      if (cpu) ins[i] = cpu.think(L.m);
      else if (L.kind === 'local') ins[i] = bitsFor(i === 0 ? 'p1_' : 'p2_');
      else ins[i] = bitsFor('s_');
    }
    step(L.m, ins);
    if (L.kind === 'training') trainingRules(L.m);
    fx.update();
  }
}

/** Training: endless timer, health refills once a combo ends. */
function trainingRules(m) {
  m.Timer = RoundFrames;
  for (const f of m.F) {
    if (f.State <= ST.Crouch && f.SFrame > 40 && f.Health < Chars[f.Char].Health) f.Health = Chars[f.Char].Health;
  }
}

function startLocal(kind, chars, level) {
  const cpus = [null, null];
  const me = id.account ? id.account.name : 'YOU';
  let names = [me, 'CPU'];
  if (kind === 'cpu') cpus[1] = new CPU(1, level);
  if (kind === 'training') { const d = new CPU(1, 'dummy'); cpus[1] = d; names = [me, 'DUMMY']; }
  if (kind === 'local') names = ['PLAYER 1', 'PLAYER 2'];
  local = { kind, m: newMatch(chars[0], chars[1]), cpus, names, acc: 0, paused: false, chars, level, doneAt: 0 };
  hud.drain = [1, 1];
  fx.parts.length = 0;
  screen = 'local';
}

function localScreen(b, dt) {
  const L = local;
  if (!L) { screen = 'menu'; return; }
  runLocal(L, dt);
  drawMatch(b, L.m, L.names, { boxes: showBoxes || L.kind === 'training' && trainingBoxes });
  if (L.kind === 'training') trainingInfo(b, L.m);
}

let trainingBoxes = true;

function trainingInfo(b, m) {
  const f = m.F[0];
  // Charge meters, so the [↓] and [←] charges can be learned.
  const meter = (label, n, g, y) => {
    const full = n >= ChargeTime || g > 0;
    b.text(label, 8, y, { size: 8, color: full ? '#ffd166' : '#9c95bd' });
    b.rect(28, y + 2, 40, 4, '#2a2540');
    b.rect(28, y + 2, Math.round(40 * Math.min(1, full ? 1 : n / ChargeTime)), 4, full ? '#ffd166' : '#6c63a8');
  };
  meter('[↓]', f.ChgD, f.ChgDG, 40);
  meter('[←]', f.ChgB, f.ChgBG, 50);
  if (f.Move >= 0) {
    const mv = Moves[f.Move];
    b.text(`STARTUP ${mv.Startup}  ACTIVE ${mv.Active}  RECOVERY ${mv.Recovery}  DMG ${mv.Damage}`, VIEW_W / 2, VIEW_H - 10, { size: 8, align: 'center', color: '#9c95bd' });
  }
}

function localOverlay() {
  const L = local;
  if (!L) return;
  const m = L.m;
  if (L.kind === 'training') {
    ui.panel('train', { w: px(100), anchor: 'right', y: px(10) }, () => {
      ui.label('DUMMY', { dim: true });
      const d = /** @type {CPU} */ (L.cpus[1]);
      const opts = [['stand', 'STAND'], ['crouch', 'CROUCH'], ['block', 'BLOCK'], ['jump', 'JUMP'], ['cpu', 'FIGHT BACK']];
      for (const [k, label] of opts) {
        const on = k === 'cpu' ? d.level !== 'dummy' : d.level === 'dummy' && d.dummy === k;
        if (ui.selectable(label, on, { id: 'd' + k })) {
          if (k === 'cpu') d.level = 'normal'; else { d.level = 'dummy'; d.dummy = k; }
        }
      }
      trainingBoxes = ui.checkbox('HITBOXES', trainingBoxes);
    });
  }
  if (m.Phase === PH.Done && !L.doneAt) L.doneAt = app.time;
  if (L.doneAt && app.time - L.doneAt > 2.2) {
    if (L.kind === 'training') { startLocal('training', L.chars, L.level); return; }
    ui.panel('again', { w: px(150), title: 'MATCH OVER', y: px(40) }, () => {
      if (ui.button('REMATCH', { primary: true })) startLocal(L.kind, L.chars, L.level);
      if (ui.button('CHARACTER SELECT')) openSelect(L.kind);
      if (ui.button('MAIN MENU') || ui.back()) { local = null; screen = 'menu'; }
    });
    return;
  }
  if (ui.back()) L.paused = !L.paused;
  if (L.paused) {
    ui.panel('pause', { w: px(140), title: 'PAUSED' }, () => {
      if (ui.button('RESUME', { primary: true })) L.paused = false;
      if (ui.button('RESTART')) startLocal(L.kind, L.chars, L.level);
      if (ui.button('CHARACTER SELECT')) openSelect(L.kind);
      if (ui.button('MAIN MENU')) { local = null; screen = 'menu'; }
    });
  }
}

// --- character select ------------------------------------------------------------

const CARD_W = 60, CARD_GAP = 8, CARD_Y = 140;
const cardX = (i) => VIEW_W / 2 + (i - 1) * (CARD_W + CARD_GAP) - CARD_W / 2;
const SPECIAL_NAMES = { [MV.Spark]: 'SPARK SHOT', [MV.Dash]: 'RUSH DASH', [MV.Quake]: 'GROUND QUAKE' };
// [X] = hold X for half a second (charge). Every fighter also has the rising upper: [↓] ↑ + ATK.
const SPECIAL_HINT = { [MV.Spark]: '↓↘→ + ATK', [MV.Dash]: '[←] → + ATK', [MV.Quake]: '←↙↓↘→ + ATK' };

function openSelect(kind) {
  sel.kind = kind;
  sel.locked = [false, false];
  sel.t = 0;
  sel.picks = [sel.picks[0] || 0, kind === 'local' ? 1 : Math.floor(Math.random() * 3)];
  local = null;
  screen = 'select';
}

/** Card index under the pointer, or -1. */
function cardAtPointer() {
  if (!input.pointer.active) return -1;
  const p = view.toLocal(input.pointer.x, input.pointer.y);
  for (let i = 0; i < 3; i++) if (p.x >= cardX(i) && p.x < cardX(i) + CARD_W && p.y >= CARD_Y && p.y < CARD_Y + 56) return i;
  return -1;
}

/**
 * Draw the select screen.
 * @param {number[]} picks @param {boolean[]} locked @param {string[]} labels cursor labels ('1P', 'CPU', ...)
 * @param {boolean[]} present whether each side has a player
 */
function drawSelect(b, picks, locked, labels, present, title = 'CHOOSE YOUR FIGHTER') {
  drawStage(b, 256, app.time);
  b.rect(0, 0, VIEW_W, VIEW_H, '#0b0914b0');
  b.text(title, VIEW_W / 2 + 1, 9, { size: 16, align: 'center', color: '#08060f' });
  b.text(title, VIEW_W / 2, 8, { size: 16, align: 'center', color: '#ffd166' });
  // big previews
  for (let s = 0; s < 2; s++) {
    const ch = picks[s];
    const x = s === 0 ? 52 : VIEW_W - 52;
    if (!present[s]) {
      b.text('WAITING...', x, 90, { size: 8, align: 'center', color: '#9c95bd' });
      continue;
    }
    const pose = locked[s] ? poseFor({ State: ST.Win, SFrame: 30, Move: -1, MFrame: 0, Prev: 0 }, app.time) : poseFor({ State: ST.Idle, SFrame: 0, Move: -1, MFrame: 0, Prev: 0 }, app.time);
    b.rect(x - 22, 127, 44, 3, '#00000066');
    drawFighter(b, x, 128, pose, ch, s === 0 ? 1 : -1, { s: 1.05, alt: s === 1 && picks[0] === ch });
    const c = Chars[ch], col = s === 0 ? '#e83f6f' : '#2ec4b6';
    b.text(c.Name.toUpperCase(), x, 28, { size: 16, align: 'center', color: LOOKS[ch].accent });
    b.text(labels[s], x, 44, { size: 8, align: 'center', color: col });
    // stats
    const stats = [['PWR', c.Power / 120], ['SPD', c.Walk / 600], ['HP', c.Health / 1200]];
    stats.forEach(([n, v], k) => {
      const sy = 136 + k * 9, sx = x - 30;
      b.text(n, sx, sy, { size: 8, color: '#9c95bd' });
      b.rect(sx + 22, sy + 1, 38, 5, '#08060f');
      b.rect(sx + 23, sy + 2, Math.round(36 * v), 3, col);
    });
    b.text(SPECIAL_NAMES[c.Special], x, 166, { size: 8, align: 'center', color: '#f4f0e6' });
    b.text(SPECIAL_HINT[c.Special], x, 175, { size: 8, align: 'center', color: '#9c95bd' });
    if (locked[s]) {
      const blink = Math.floor(app.time * 4) % 2;
      b.rect(x - 26, 186, 52, 12, '#08060f');
      b.text('READY', x, 188, { size: 8, align: 'center', color: blink ? '#ffd166' : '#ffffff' });
    }
  }
  // cards
  for (let i = 0; i < 3; i++) {
    const x = cardX(i);
    b.rect(x - 1, CARD_Y - 1, CARD_W + 2, 58, '#08060f');
    b.gradientRect(x, CARD_Y, CARD_W, 56, '#3b2459', '#1a1230');
    drawFighter(b, x + CARD_W / 2, CARD_Y + 52, poseFor({ State: ST.Idle, SFrame: 0, Move: -1, MFrame: 0, Prev: 0 }, app.time + i), i, 1, { s: 0.62 });
    b.text(Chars[i].Name.toUpperCase(), x + CARD_W / 2, CARD_Y + 59, { size: 8, align: 'center', color: '#f4f0e6' });
    for (let s = 0; s < 2; s++) {
      if (!present[s] || picks[s] !== i) continue;
      const col = s === 0 ? '#e83f6f' : '#2ec4b6';
      const pulse = locked[s] ? 0 : Math.floor(app.time * 6) % 2;
      const o = s === 0 ? 0 : 3;
      b.rectOutline(x - 2 - o + pulse, CARD_Y - 2 - o + pulse, CARD_W + 4 + o * 2 - pulse * 2, 60 + o * 2 - pulse * 2, col, 2);
      b.rect(x + (s === 0 ? 0 : CARD_W - 16), CARD_Y - 10 - o, 16, 9, col);
      b.text(s === 0 ? '1P' : labels[s] === 'CPU' ? 'CP' : '2P', x + (s === 0 ? 8 : CARD_W - 8), CARD_Y - 9 - o, { size: 8, align: 'center', color: '#08060f' });
    }
  }
}

function selectScreen(b) {
  sel.t++;
  const local2 = sel.kind === 'local';
  const ctl = local2 ? ['p1_', 'p2_'] : ['s_', null];
  for (let s = 0; s < 2; s++) {
    const pre = ctl[s];
    if (!pre || sel.locked[s]) continue;
    if (input.pressed(pre + 'left')) { sel.picks[s] = (sel.picks[s] + 2) % 3; sfx.move(); }
    if (input.pressed(pre + 'right')) { sel.picks[s] = (sel.picks[s] + 1) % 3; sfx.move(); }
    if (input.pressed(pre + 'light') || (s === 0 && input.pressed('Enter'))) { sel.locked[s] = true; sfx.pick(); }
  }
  // Mouse picks for player 1.
  const hover = cardAtPointer();
  if (hover >= 0 && !sel.locked[0] && !ui.wantsPointer) {
    if (sel.picks[0] !== hover) { sel.picks[0] = hover; sfx.move(); }
    if (input.pointer.pressed) { sel.locked[0] = true; sfx.pick(); }
  }
  if (!local2 && sel.locked[0] && !sel.locked[1]) {
    // CPU "thinks" for a moment, then locks.
    if (sel.t % 8 === 0) sel.picks[1] = Math.floor(Math.random() * 3);
    if (!sel._cpuAt) sel._cpuAt = sel.t + 30;
    if (sel.t >= sel._cpuAt) { sel.locked[1] = true; sel._cpuAt = 0; sfx.pick(); }
  }
  const labels = ['1P', local2 ? '2P' : sel.kind === 'training' ? 'DUMMY' : 'CPU'];
  drawSelect(b, sel.picks, sel.locked, labels, [true, true]);
  if (sel.locked[0] && sel.locked[1]) {
    if (!sel._goAt) sel._goAt = sel.t + 40;
    if (sel.t >= sel._goAt) { sel._goAt = 0; startLocal(sel.kind, sel.picks.slice(), sel.level); }
  }
}

function selectOverlay() {
  ui.panel('selbar', { w: px(sel.kind === 'cpu' ? 250 : 120), anchor: 'bottom', background: false, padding: 0 }, () => {
    ui.row(sel.kind === 'cpu' ? 4 : 1, () => {
      if (sel.kind === 'cpu') {
        for (const lv of ['easy', 'normal', 'hard']) {
          if (ui.button(lv.toUpperCase(), { primary: sel.level === lv })) sel.level = lv;
        }
      }
      if (ui.button('BACK') || ui.back()) {
        if (sel.locked[0] && !sel.locked[1]) sel.locked[0] = false;
        else screen = 'menu';
      }
    });
  });
}

// --- online lobby -----------------------------------------------------------------

function lobbyScreen(b) {
  const room = client.room;
  if (!room) { screen = 'menu'; return; }
  const meta = room.meta || {};
  const players = room.players.slice(0, 2);
  const me = players.find((p) => client.player && p.id === client.player.id);
  const picks = [0, 1].map((s) => (players[s] ? (meta.picks?.[players[s].id] ?? 0) : 0));
  const locked = [0, 1].map((s) => !!players[s]?.ready);
  const labels = players.map((p) => p.name.toUpperCase().slice(0, 12));
  if (me && room.phase === 'lobby' && !me.ready) {
    let pick = meta.picks?.[me.id] ?? myPick;
    if (input.pressed('s_left')) { pick = (pick + 2) % 3; sfx.move(); }
    if (input.pressed('s_right')) { pick = (pick + 1) % 3; sfx.move(); }
    const hover = cardAtPointer();
    if (hover >= 0 && input.pointer.pressed && !ui.wantsPointer) { pick = hover; sfx.move(); }
    if (pick !== (meta.picks?.[me.id] ?? -1)) { myPick = pick; client.send('pick', { char: pick }); meta.picks = { ...(meta.picks || {}), [me.id]: pick }; }
    if (input.pressed('s_light')) { client.send('ready', { ready: true }); sfx.pick(); }
  }
  let title = room.private ? `ROOM ${room.code}` : 'QUICK MATCH';
  if (meta.countdown > 0) title = `STARTING IN ${Math.ceil(meta.countdown)}`;
  drawSelect(b, picks, locked, [labels[0] || '', labels[1] || ''], [!!players[0], !!players[1]], title);
}

function lobbyOverlay() {
  const room = client.room;
  if (!room) return;
  const meta = room.meta || {};
  const me = room.players.find((p) => client.player && p.id === client.player.id);
  const host = me && me.id === meta.host && room.private;
  ui.panel('lobbybar', { w: px(200), anchor: 'bottom', background: false, padding: 0 }, () => {
    if (room.players.length < 2) ui.label(room.private ? `SHARE CODE ${room.code}` : 'LOOKING FOR AN OPPONENT...', { align: 'center', color: ui.theme.colors.accent });
    else if (room.phase === 'playing') ui.label('MATCH IN PROGRESS', { align: 'center', color: ui.theme.colors.accent });
    if (room.spectators) ui.label(`${room.spectators} WATCHING`, { align: 'center', dim: true });
    ui.row(host ? 3 : 2, () => {
      if (me && room.phase === 'lobby' && ui.button(me.ready ? 'WAIT' : 'READY', { primary: !me.ready })) client.send('ready', { ready: !me.ready });
      if (host && room.phase === 'lobby' && ui.button('START')) client.send('start');
      if (ui.button('LEAVE') || ui.back()) act(async () => { await client.leaveRoom(); screen = 'menu'; });
    });
  });
}

// --- online play -------------------------------------------------------------------

function playScreen(b) {
  if (!session) { screen = 'lobby'; return; }
  session.update(confirmLeave || session.slot < 0 ? 0 : bitsFor('s_'));
  const m = session.state;
  drawMatch(b, m, slots.map((s) => s.name), { boxes: showBoxes });
  if (session.slot < 0) {
    b.rect(VIEW_W / 2 - 34, VIEW_H - 13, 68, 11, '#08060fcc');
    b.text(session.catchingUp ? 'CATCHING UP' : 'SPECTATING', VIEW_W / 2, VIEW_H - 11, { size: 8, align: 'center', color: '#2ec4b6' });
  }
}

function playOverlay() {
  if (!session) return;
  if (session.slot < 0) {
    if (ui.back()) act(async () => { endSession(); await client.leaveRoom(); screen = 'menu'; });
    return;
  }
  if (ui.back() && !confirmLeave) confirmLeave = true;
  if (confirmLeave) {
    ui.panel('leave', { w: px(150), title: 'FORFEIT?' }, () => {
      ui.label('LEAVING COUNTS AS A LOSS.', { dim: true });
      ui.row(2, () => {
        if (ui.button('STAY', { primary: true }) || ui.back()) confirmLeave = false;
        if (ui.button('LEAVE')) act(async () => { endSession(); await client.leaveRoom(); screen = 'menu'; });
      });
    });
  }
}

function resultsScreen(b) {
  if (lastState) drawMatch(b, lastState, slots.map((s) => s.name), { quiet: true, banner: false });
}

function resultsOverlay() {
  const r = lastResult;
  ui.panel('results', { w: px(190), title: 'RESULTS', y: px(24) }, () => {
    if (r) {
      const winner = r.winner === 2 ? 'DRAW' : `${(r.players[r.winner]?.name || '').toUpperCase()} WINS`;
      ui.label(winner, { align: 'center', color: ui.theme.colors.title });
      r.players.forEach((p, i) => {
        const d = Math.round(p.delta);
        const right = r.rated ? `${Math.round(p.rating)} ${d >= 0 ? '+' : ''}${d}` : `${r.wins[i]} WINS`;
        ui.selectable(`${p.name.toUpperCase().slice(0, 10)} (${Chars[p.char]?.Name.toUpperCase() || '?'})`, !!client.player && p.id === client.player.id, { id: 'r' + i, right });
      });
      if (!r.rated) ui.label('UNRATED MATCH', { dim: true, align: 'center' });
    }
    ui.row(2, () => {
      if (ui.button('CONTINUE', { primary: true }) || ui.back()) screen = client.room ? 'lobby' : 'menu';
      if (ui.button('LEAVE')) act(async () => { await client.leaveRoom(); screen = 'menu'; });
    });
  });
}

// --- menus --------------------------------------------------------------------------

function drawTitle(b, y) {
  const word = 'BRAWLBIT';
  const size = 32, adv = 6 * (size / 8);
  let x = VIEW_W / 2 - (word.length * adv) / 2;
  for (let i = 0; i < word.length; i++) {
    const bob = Math.round(Math.sin(app.time * 3 + i * 0.6) * 2);
    b.text(word[i], x + 3, y + bob + 3, { size, color: '#08060f' });
    b.text(word[i], x, y + bob, { size, color: i < 5 ? '#e83f6f' : '#ffd166' });
    x += adv;
  }
  b.text('A ROLLBACK FIGHTING GAME', VIEW_W / 2, y + 36, { size: 8, align: 'center', color: '#9c95bd' });
}

function attractScreen(b, dt, title = true) {
  if (!attract || (attract.doneAt && app.time - attract.doneAt > 3)) attract = newAttract();
  runLocal(attract, dt);
  if (attract.m.Phase === PH.Done && !attract.doneAt) attract.doneAt = app.time;
  drawMatch(b, attract.m, [], { hud: false, quiet: true });
  b.rect(0, 0, VIEW_W, VIEW_H, '#0b0914a0');
  if (title) drawTitle(b, 14);
}

function menuOverlay() {
  ui.panel('menu', { w: px(150), y: px(28) }, () => {
    const acc = id.account;
    if (ui.button('QUICK MATCH', { primary: true })) act(async () => { await client.quickMatch('duel'); screen = 'lobby'; });
    if (ui.button('PRIVATE ROOM')) act(async () => { await client.createRoom('duel', true); screen = 'lobby'; });
    ui.row(2, () => {
      joinCode = ui.textField('code', joinCode.toUpperCase(), { placeholder: 'CODE', maxLength: 5 });
      if (ui.button('JOIN') || ui.submitted === 'code') act(async () => { await client.joinRoom(joinCode); screen = 'lobby'; });
    });
    if (ui.button('VERSUS CPU')) openSelect('cpu');
    ui.row(2, () => {
      if (ui.button('LOCAL VS')) openSelect('local');
      if (ui.button('TRAINING')) openSelect('training');
    });
    ui.row(2, () => {
      if (ui.button('WATCH')) { screen = 'rooms'; refreshRooms(); }
      if (ui.button('RANKS')) { screen = 'leaderboard'; loadLeaderboard(); }
    });
    ui.row(2, () => {
      if (ui.button('CONTROLS')) screen = 'controls';
      if (ui.button('ACCOUNT')) screen = 'account';
    });
    if (acc) ui.label(acc.name.toUpperCase(), { dim: true, align: 'center' });
  });
}

function offlineMenuOverlay() {
  ui.panel('connecting', { w: px(160), y: px(28) }, () => {
    if (connectError) {
      ui.label('OFFLINE', { color: ui.theme.colors.danger, align: 'center' });
      if (ui.button('RETRY', { primary: true })) connect();
      if (ui.button('VERSUS CPU')) openSelect('cpu');
      if (ui.button('LOCAL VS')) openSelect('local');
      if (ui.button('TRAINING')) openSelect('training');
    } else ui.label('CONNECTING...', { align: 'center' });
  });
}

async function refreshRooms() {
  try { rooms = await client.listRooms('duel'); } catch (e) { statusMsg = String(e.message).toUpperCase(); }
}

async function loadLeaderboard() {
  leaderboard = null;
  try {
    const [top, me] = await Promise.all([client.rpc('leaderboard'), client.rpc('profile')]);
    leaderboard = { top, me };
  } catch (e) { statusMsg = String(e.message).toUpperCase(); }
}

function roomsOverlay() {
  ui.panel('rooms', { w: px(220), title: 'MATCHES' }, () => {
    if (!rooms.length) ui.label('NO MATCHES RIGHT NOW.', { dim: true });
    for (const r of rooms.slice(0, 6)) {
      const open = r.phase === 'lobby' && r.open;
      if (ui.selectable(`${r.players}/${r.max}  ${r.phase.toUpperCase()}`, false, { id: r.id, right: open ? 'JOIN' : 'WATCH' })) {
        if (open) act(async () => { await client.joinRoom(r.id); screen = 'lobby'; });
        else act(async () => { await client.spectate(r.id); screen = 'lobby'; });
      }
    }
    ui.row(2, () => {
      if (ui.button('REFRESH')) refreshRooms();
      if (ui.button('BACK') || ui.back()) screen = 'menu';
    });
  });
}

function leaderboardOverlay() {
  ui.panel('lb', { w: px(220), title: 'RANKINGS' }, () => {
    if (!leaderboard) ui.label('LOADING...', { dim: true });
    else {
      const me = leaderboard.me;
      ui.label(`YOU  ${Math.round(me.rating)}  ${me.wins}W ${me.losses}L`, { color: ui.theme.colors.accent });
      if (!leaderboard.top.length) ui.label('NO RATED MATCHES YET.', { dim: true });
      leaderboard.top.slice(0, 8).forEach((r, i) => {
        ui.selectable(`${i + 1}. ${r.name.toUpperCase().slice(0, 12)}`, !!id.account && r.id === id.account.id, { id: 'lb' + i, right: `${Math.round(r.rating)}` });
      });
    }
    if (ui.button('BACK') || ui.back()) screen = 'menu';
  });
}

function controlsOverlay() {
  ui.panel('controls', { w: px(250), title: 'CONTROLS' }, () => {
    const rows = [
      ['MOVE / JUMP / CROUCH', 'ARROWS / WASD'], ['LIGHT ATTACK', 'J / Z / F'], ['HEAVY ATTACK', 'K / X / G'],
      ['BLOCK', 'HOLD BACK (LOW: ↙)'], ['SPECIAL', 'SEE SELECT SCREEN'], ['RISING UPPER', 'HOLD ↓, THEN ↑ + ATTACK'],
      ['CHARGE [X]', 'HOLD X FOR HALF A SECOND'],
      ['LOCAL P1', 'WASD + F G'], ['LOCAL P2', 'ARROWS + K L'], ['PAUSE / LEAVE', 'ESC'], ['NET STATS / BOXES', 'F3 / F4'],
    ];
    for (const [a, k] of rows) ui.selectable(a, false, { id: a, right: k });
    if (ui.button('BACK') || ui.back()) screen = 'menu';
  });
}

function accountOverlay() {
  ui.panel('account', { w: px(200), title: 'ACCOUNT' }, () => {
    account.draw(ui);
    ui.separator();
    if (ui.button('BACK') || ui.back()) {
      screen = 'menu';
      const acc = id.account;
      if (acc && client.player && (acc.id !== client.player.id || acc.name !== client.player.name)) { client.close(); connect(); }
    }
  });
}

function debugOverlay(b) {
  const s = session;
  const lines = [
    `FPS ${app.fps.toFixed(0)}  RTT ${client.rtt.toFixed(0)}MS`,
    s ? `FRAME ${s.frame} CONF ${s.confirmed} LEAD ${s.lead.toFixed(1)}` : '',
    s ? `ROLLBACKS ${s.stats.rollbacks} RESIM ${s.stats.resimFrames}` : '',
    `DESYNCS ${desyncs}${s ? ' STALLS ' + s.stats.stalls : ''}`,
  ].filter(Boolean);
  b.rect(2, VIEW_H - 4 - lines.length * 9, 150, lines.length * 9 + 2, '#000000aa');
  lines.forEach((l, i) => b.text(l, 4, VIEW_H - 3 - (lines.length - i) * 9, { size: 8, color: '#9fffd0' }));
}

// --- frame ---------------------------------------------------------------------------

/** @type {any} */ (window).__brawlbit = {
  client, get session() { return session; }, get screen() { return screen; }, get desyncs() { return desyncs; },
  get local() { return local; }, openSelect, startLocal,
};

connect();

app.run(({ dt, width, height }) => {
  if (input.pressed('F3')) showDebug = !showDebug;
  if (input.pressed('F4')) showBoxes = !showBoxes;
  if (screen === 'play' || screen === 'results') fx.update(); // offline matches update effects per sim step

  // 1. Game world into the low-res view.
  const b = view.begin('#05040a');
  switch (screen) {
    case 'select': selectScreen(b); break;
    case 'lobby': lobbyScreen(b); break;
    case 'play': playScreen(b); break;
    case 'results': resultsScreen(b); break;
    case 'local': localScreen(b, dt); break;
    case 'menu': case 'connecting': attractScreen(b, dt, true); break;
    default: attractScreen(b, dt, false); break;
  }
  if (showDebug) debugOverlay(b);
  view.end();
  view.present(app.batch, width, height, app.dpr);
  updateTheme();

  // 2. Chunky UI on top, at the same pixel size.
  switch (screen) {
    case 'connecting': offlineMenuOverlay(); break;
    case 'menu': menuOverlay(); break;
    case 'select': selectOverlay(); break;
    case 'lobby': lobbyOverlay(); break;
    case 'play': playOverlay(); break;
    case 'results': resultsOverlay(); break;
    case 'local': localOverlay(); break;
    case 'rooms': roomsOverlay(); break;
    case 'leaderboard': leaderboardOverlay(); break;
    case 'controls': controlsOverlay(); break;
    case 'account': accountOverlay(); break;
  }

  if (statusMsg) {
    const s = 8 * unit, w = app.batch.measureText(statusMsg, { size: s, font: 'pixel' }).width + s * 2;
    app.batch.rect(width / 2 - w / 2, height - s * 3, w, s * 2, '#08060fdd');
    app.batch.text(statusMsg, width / 2, height - s * 2.5, { size: s, font: 'pixel', align: 'center', color: '#ff8fa3' });
  }
});
