// Thornwood client: menus, hero pick, skirmish vs bots, a guided tutorial,
// online 1v1/2v2/3v3 over the lockstep relay (bots fill the empty places,
// inside the sim), spectating (online matches or bots offline), the isometric
// 3D view and the MOBA interface (abilities, items, shop, minimap).
import {
  createApp, GameClient, identity, AccountWidget, LockstepSession, LocalLockstep, Texture,
  createTheme, defaultTheme,
} from '../lib/slop/index.js';
import {
  thornwoodSim, K_HERO, K_CREEP, K_NEUTRAL, K_TOWER, K_CORE, K_FOUNTAIN,
  castError, targetMode, canLevel, buyPlan, atShop, placings, isInvulnerable,
} from './sim.js';
import { encode } from './cmd.js';
import {
  T, MAP, HEROES, ITEMS, CREEPS, NEUTRALS, TICK_RATE, TICKS_PER_TURN, XP_LEVELS, MAX_LEVEL, TEAM_COLORS, TEAM_NAMES,
  STAT_NAMES, itemPrice, RECIPES, BASIC_ITEMS, A,
} from './defs.js';
import { buildMap, C_LANE, C_RIVER, C_BASE, B_TREE } from './map.js';
import { View, Fog, Scene, CAST_COLORS } from './render.js';
import { Tutorial, TUTORIAL_HERO } from './tutorial.js';

const theme = createTheme(defaultTheme, {
  font: '"Segoe UI", system-ui, sans-serif',
  radius: 6,
  colors: {
    panel: '#101a12f0', panelBorder: '#7ed95755', primary: '#3f8a4f', primaryHover: '#4fa560', accent: '#ffd23f',
    focus: '#ffd23f', button: '#1f2b21', buttonHover: '#2b3b2e', selection: '#7ed95733', title: '#e8f5d0',
  },
});
const app = await createApp({ clearColor: [0.05, 0.08, 0.06], theme });
const { ui, input, audio, gl, r3d } = app;
const id = identity();
const client = new GameClient({ game: 'thornwood' });
const account = new AccountWidget(id);
const scene = new Scene(gl);
r3d.light = { dir: [0.45, -0.85, 0.35], color: [1.0, 0.95, 0.82] };
r3d.ambient = { sky: [0.5, 0.56, 0.62], ground: [0.22, 0.24, 0.18] };
r3d.fog = { color: [0.05, 0.08, 0.06], near: 0, far: 0 };

// --- app state ---------------------------------------------------------------------------------------

/** @type {'connecting'|'menu'|'skirmish'|'lobby'|'rooms'|'leaderboard'|'controls'|'account'|'game'} */
let screen = 'connecting';
let connectError = '';
let statusMsg = '';
let busy = false;
let joinCode = '';
let rooms = [];
let leaderboard = null;
const skirmish = { hero: 0, team: 0 };
const KINDS = { duel: { label: '1v1', players: 2 }, team2: { label: '2v2', players: 4 }, team3: { label: '3v3', players: 6 } };
let onlineMode = 'team3';
let showDebug = false;
/** The match on screen. */
let G = null;
/** Bots-only match behind the menus. */
let attract = null;

async function connect() {
  screen = 'connecting';
  connectError = '';
  try { await id.me(); await client.connect(); screen = 'menu'; } catch (e) { connectError = e.message || String(e); }
}
async function act(fn) {
  if (busy) return;
  busy = true; statusMsg = '';
  try { await fn(); } catch (e) { statusMsg = e.message || String(e); }
  busy = false;
}

client.on('reconnecting', () => { if (!(G && G.disconnected)) statusMsg = 'Connection lost — reconnecting…'; });
client.on('open', (welcome) => {
  statusMsg = '';
  if (G && G.disconnected && !welcome.rejoin) { endGame(); screen = 'menu'; statusMsg = 'The match ended while you were disconnected.'; }
});
client.on('rejoinfailed', (e) => { if (G && G.disconnected) { endGame(); screen = 'menu'; } statusMsg = `Could not rejoin: ${e.message}`; });
client.on('room', (r) => {
  if (r) return;
  if (screen === 'lobby') screen = 'menu';
  if (!G || isOffline(G) || G.kind === 'attract') return;
  if (!client.connected && G.kind === 'online' && !G.sess.ended && !G.sess.state.over) { G.disconnected = true; return; }
  endGame();
});
client.on('ls.start', (start) => startOnline(start));

// --- sound -------------------------------------------------------------------------------------------

let lastSfx = 0;
const sfx = {
  hit: () => { const n = performance.now(); if (n - lastSfx < 60) return; lastSfx = n; audio.noise({ duration: 0.04, volume: 0.04, freq: 1400 }); },
  cast: (hero) => audio.tone({ freq: 300 + hero * 90, duration: 0.18, volume: 0.07, type: 'triangle', slide: 1.8 }),
  boom: () => audio.noise({ duration: 0.45, volume: 0.12, freq: 260 }),
  gold: () => audio.tone({ freq: 1320, duration: 0.05, volume: 0.04, type: 'square' }),
  buy: () => [0, 5].forEach((st, i) => audio.tone({ freq: 880 * 2 ** (st / 12), duration: 0.07, delay: i * 0.06, volume: 0.06, type: 'triangle' })),
  level: () => [0, 4, 7, 12].forEach((st, i) => audio.tone({ freq: 523 * 2 ** (st / 12), duration: 0.09, delay: i * 0.06, volume: 0.07, type: 'triangle' })),
  error: () => audio.tone({ freq: 180, duration: 0.15, volume: 0.07, type: 'square' }),
  click: () => audio.tone({ freq: 900, duration: 0.03, volume: 0.04, type: 'square' }),
  die: () => [7, 3, 0].forEach((st, i) => audio.tone({ freq: 330 * 2 ** (st / 12), duration: 0.25, delay: i * 0.15, volume: 0.08, type: 'triangle' })),
  win: () => [0, 4, 7, 12].forEach((st, i) => audio.tone({ freq: 523 * 2 ** (st / 12), duration: 0.2, delay: i * 0.14, volume: 0.1, type: 'triangle' })),
  tower: () => audio.tone({ freq: 110, duration: 0.5, volume: 0.1, type: 'sawtooth', slide: 0.5 }),
};

// --- game setup ----------------------------------------------------------------------------------------

function newGame(kind, sess, slot, names) {
  const s = sess.state;
  const P = slot >= 0 ? s.players[slot] : null;
  const g = {
    kind, sess, slot, names, team: P ? P.team : 0, hero: P ? P.hero : 0,
    view: new View(), fog: new Fog(),
    sel: 0, hover: 0, aim: null, /** pending ability target: {slot} | {attack: true} */
    msgs: [], markers: [], shop: false, menu: false, lock: false, pan: null,
    ended: false, reported: false, result: null, seenOver: false, fogAt: -1, minimap: null,
    lastLevel: 1, watchTeam: -1,
    anchors: {},            // HUD rectangles by name, for the tutorial's pointers
    follow: 0,              // spectators: hero id the camera follows (0 = none)
    director: slot < 0,     // spectators: the camera finds the action by itself
    tut: null,              // Tutorial, in tutorial matches
  };
  g.view.team = g.team;
  const h = heroOf(g);
  if (h) { g.view.x = h.x / T; g.view.z = h.y / T; }
  sess.on('tick', () => onTick(g));
  return g;
}

/** Player names by slot plus bot names for heroes without a player. */
function heroName(g, h) {
  if (h.ctrl >= 0 && g.names[h.ctrl]) return g.names[h.ctrl];
  const P = g.sess.state.players.find((p) => p && p.hero === h.id);
  if (P && g.names[P.slot]) return `${g.names[P.slot]} (bot)`;
  return `${HEROES[h.type].name} (bot)`;
}

function startCPU() {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const me = id.account ? id.account.name : 'You';
  const slots = [{ slot: 0, id: 'me', name: me }];
  const params = { seed, picks: [skirmish.hero], teams: [skirmish.team], mode: 'skirmish' };
  const sess = new LocalLockstep(thornwoodSim, { params, slots, slot: 0, tickRate: TICK_RATE, ticksPerTurn: TICKS_PER_TURN });
  endGame();
  G = newGame('cpu', sess, 0, [me]);
  screen = 'game';
}

/** Guided tutorial: you play Ashfeather; enemy heroes stay home until the tutorial lets them out. */
function startTutorial() {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const me = id.account ? id.account.name : 'You';
  const slots = [{ slot: 0, id: 'me', name: me }];
  const params = { seed, picks: [TUTORIAL_HERO], teams: [0], mode: 'tutorial', tutorial: true };
  const sess = new LocalLockstep(thornwoodSim, { params, slots, slot: 0, tickRate: TICK_RATE, ticksPerTurn: TICKS_PER_TURN });
  endGame();
  G = newGame('tutorial', sess, 0, [me]);
  G.tut = new Tutorial(G, heroOf);
  screen = 'game';
}

/** Spectate a bots-only match offline, with speed controls. */
function startSpectate() {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const slots = [{ slot: 0, id: 'p0', name: 'Bot' }];
  const sess = new LocalLockstep(thornwoodSim, { params: { seed, picks: [-1], teams: [0] }, slots, slot: -1, tickRate: TICK_RATE, ticksPerTurn: TICKS_PER_TURN });
  for (const h of sess.state.heroes) h.ctrl = -1;
  endGame();
  G = newGame('spectate', sess, -1, []);
  G.view.x = 48; G.view.z = 48;
  screen = 'game';
}

function startOnline(start) {
  endGame();
  const sess = new LockstepSession(client, thornwoodSim, start, { ticksPerTurn: TICKS_PER_TURN });
  G = newGame(start.slot < 0 ? 'watch' : 'online', sess, start.slot, start.slots.map((s) => s.name));
  sess.on('desync', () => pushMsg('Desync detected — this match may not be rated.', '#ff8a5c'));
  sess.on('end', (res) => { if (G && G.sess === sess) G.result = res; });
  screen = 'game';
}

function endGame() {
  if (!G) return;
  G.sess.dispose();
  G = null;
  scene.corpses = []; scene.fx = []; scene.texts = []; scene.anim.clear();
}

function startAttract() {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const slots = [{ slot: 0, id: 'p0', name: 'Bot' }];
  const sess = new LocalLockstep(thornwoodSim, { params: { seed, picks: [-1], teams: [0] }, slots, slot: -1, tickRate: TICK_RATE, ticksPerTurn: TICKS_PER_TURN });
  for (const h of sess.state.heroes) h.ctrl = -1;
  sess.speed = 3;
  attract = newGame('attract', sess, -1, []);
  attract.watchTeam = -1;
  attract.view.zoom = 9;
}

// --- per tick ------------------------------------------------------------------------------------------

function onTick(g) {
  const s = g.sess.state;
  if (g.sess.catchingUp) return;
  const visible = g.kind === 'attract' ? null : g;
  if (visible === g || g === attract) scene.events(s, s.events, g.fog, app.time);
  if (g.kind === 'attract') return;
  const me = heroOf(g);
  for (const ev of s.events) {
    switch (ev.k) {
      case 'err': if (me && ev.id === me.id) { pushMsg(ev.msg, '#ff6b6b'); sfx.error(); } break;
      case 'cast': if (onScreen(g, ev.x, ev.y)) sfx.cast(ev.hero); break;
      case 'boom': if (onScreen(g, ev.x, ev.y)) sfx.boom(); break;
      case 'hit': if (me && (ev.src === me.id || ev.id === me.id)) sfx.hit(); break;
      case 'gold': if (me && ev.id === me.id && ev.n < 100) sfx.gold(); break;
      case 'buy': if (me && ev.id === me.id) sfx.buy(); break;
      case 'kill': {
        const v = s.byId.get(ev.victim), k = s.byId.get(ev.killer);
        if (!v) break;
        const ally = v.team === g.team;
        const col = g.slot < 0 ? (k ? TEAM_COLORS[k.team] : '#cccccc') : ally ? '#ff8a8a' : '#8affb0';
        pushMsg(k ? `${heroName(g, k)} slew ${heroName(g, v)}` : `${heroName(g, v)} was slain`, col);
        if (me && v.id === me.id) sfx.die();
        break;
      }
      case 'tower':
        if (g.slot < 0) pushMsg(`A ${TEAM_NAMES[ev.team]} tower has fallen (${['top', 'mid', 'bot'][ev.lane]}, tier ${ev.tier})`, TEAM_COLORS[1 - ev.team]);
        else pushMsg(`${ev.team === g.team ? 'Our' : 'An enemy'} tower has fallen (${['top', 'mid', 'bot'][ev.lane]}, tier ${ev.tier})`, ev.team === g.team ? '#ff8a8a' : '#8affb0');
        sfx.tower();
        break;
      case 'msg': if (ev.text === 'dragon') pushMsg(g.slot < 0 ? `${TEAM_NAMES[ev.team]} slew a Moss Dragon` : ev.team === g.team ? 'Our team slew the Moss Dragon!' : 'The enemy slew the Moss Dragon', '#c9f27a'); break;
      case 'left': pushMsg(`${g.names[ev.slot] || 'A player'} left — a bot takes over`, '#cccccc'); break;
    }
  }
  if (me && me.level > g.lastLevel) { g.lastLevel = me.level; sfx.level(); }
}

function pushMsg(text, color = '#ffffff') {
  if (!G) return;
  G.msgs.push({ text, color, t: app.time });
  if (G.msgs.length > 5) G.msgs.shift();
}

const heroOf = (g) => (g.slot >= 0 ? g.sess.state.byId.get(g.hero) : null);
/** Matches that run locally (no server): skirmish, tutorial, watching bots. */
const isOffline = (g) => g.kind === 'cpu' || g.kind === 'tutorial' || g.kind === 'spectate';
/** The hero whose panel is shown: ours, or the one a spectator follows. */
const shownHero = (g) => heroOf(g) || (g.slot < 0 && g.follow ? g.sess.state.byId.get(g.follow) : null);
const onScreen = (g, x, y) => { const [sx, sy] = g.view.screenAt(x / T, 0, y / T); return sx > -40 && sy > -40 && sx < g.view.w + 40 && sy < g.view.h + 40; };
const viewerTeam = (g) => (g.slot >= 0 ? g.team : g.watchTeam);
function send(g, data) {
  if (g.slot < 0 || g.disconnected || g.sess.paused || g.sess.state.over) return;
  g.sess.send(data);
}
const entHeight = (e) => (e.kind === K_TOWER ? 3.4 : e.kind === K_CORE ? 3.2 : e.kind === K_FOUNTAIN ? 2 : e.kind === K_NEUTRAL && NEUTRALS[e.type].boss ? 2.4 : e.kind === K_HERO ? 1.25 : e.kind === K_NEUTRAL && NEUTRALS[e.type].big ? 1.2 : 0.95);

/** Unit under the screen point (by its on-screen body), or null. */
function pick(g, px, py, filter) {
  const s = g.sess.state, v = g.view, a = g.sess.alpha;
  const ppt = v.h / (2 * v.zoom); // pixels per tile
  let best = null, bd = Infinity;
  for (const e of s.ents) {
    if (!e.alive || e.kind === K_FOUNTAIN) continue;
    if (e.team !== viewerTeam(g) && viewerTeam(g) >= 0 && e.kind <= K_NEUTRAL && !g.fog.sees(e.x, e.y)) continue;
    if (filter && !filter(e)) continue;
    const x = (e.px + (e.x - e.px) * a) / T, z = (e.py + (e.y - e.py) * a) / T;
    const hgt = entHeight(e);
    const [sx, sy] = v.screen(x, scene.gy(x, z) + hgt * 0.5, z);
    const rx = ppt * ((e.radius / T) * 1.3 + 0.25), ry = Math.max(rx, ppt * hgt * 0.55);
    const dx = (px - sx) / rx, dy = (py - sy) / ry, d = dx * dx + dy * dy;
    if (d < 1 && d < bd) { bd = d; best = e; }
  }
  return best;
}

function centerOnHero(g) {
  const h = heroOf(g);
  if (h && h.alive) { g.view.x = h.x / T; g.view.z = h.y / T; }
}

// --- input -------------------------------------------------------------------------------------------

const ABILITY_KEYS = ['KeyQ', 'KeyW', 'KeyE', 'KeyR'];

function gameInput(g, dt, hud) {
  const v = g.view, p = input.pointer, s = g.sess.state;
  const ctrl = input.isDown('ControlLeft') || input.isDown('ControlRight') || input.isDown('MetaLeft');
  const me = heroOf(g);
  // Camera.
  const speed = 900 * dt, x0 = v.x, z0 = v.z;
  if (input.isDown('ArrowLeft')) v.pan(-speed, 0);
  if (input.isDown('ArrowRight')) v.pan(speed, 0);
  if (input.isDown('ArrowUp')) v.pan(0, -speed);
  if (input.isDown('ArrowDown')) v.pan(0, speed);
  // Edge panning (not while a spectator's camera is following someone: drag, arrows or F free it).
  if (p.active && p.type === 'mouse' && document.hasFocus() && !g.pan && !g.lock && !(g.slot < 0 && (g.follow || g.director))) {
    const e = 6;
    if (p.x <= e) v.pan(-speed, 0); if (p.x >= v.w - e) v.pan(speed, 0);
    if (p.y <= e) v.pan(0, -speed); if (p.y >= v.h - e) v.pan(0, speed);
  }
  if (input.pressed('Mouse1')) g.pan = { x: p.x, y: p.y };
  if (g.pan) {
    if (!input.isDown('Mouse1')) g.pan = null;
    else { v.pan(g.pan.x - p.x, g.pan.y - p.y); g.pan = { x: p.x, y: p.y }; }
  }
  const panned = v.x !== x0 || v.z !== z0;
  if (p.wheel && !hud.hit(p.x, p.y)) v.zoom = Math.max(5, Math.min(14, v.zoom * (p.wheel > 0 ? 1.1 : 0.9)));
  if (g.tut) g.tutKeys = { space: input.isDown('Space'), y: input.pressed('KeyY'), pan: panned || !!p.wheel };
  if (g.slot < 0) spectatorInput(g, panned);
  else {
    if (input.pressed('KeyY')) { g.lock = !g.lock; pushMsg(g.lock ? 'Camera locked to your hero (Y)' : 'Camera unlocked (Y)', '#cccccc'); }
    if (input.isDown('Space') || g.lock) centerOnHero(g);
  }
  v.clamp();
  if (input.pressed('KeyB')) g.shop = !g.shop;
  if (input.pressed('Escape')) {
    if (g.aim) g.aim = null;
    else if (g.shop) g.shop = false;
    else g.menu = !g.menu;
  }
  if (input.pressed('F10')) g.menu = !g.menu;
  if (!me) return;

  // Abilities: Q/W/E/R cast (target with the mouse), Ctrl+key learns.
  for (let i = 0; i < 4; i++) {
    if (!input.pressed(ABILITY_KEYS[i])) continue;
    if (ctrl) { if (canLevel(me, i)) send(g, encode.level(i)); continue; }
    beginCast(g, me, i);
  }
  if (input.pressed('KeyA')) g.aim = { attack: true };
  if (input.pressed('KeyS')) { send(g, encode.stop()); g.aim = null; }

  const overHud = hud.hit(p.x, p.y);
  g.hover = overHud ? 0 : (pick(g, p.x, p.y)?.id ?? 0);
  if (overHud) return;
  const gp = v.ground(p.x, p.y);
  if (!gp) return;
  const wx = gp[0] * T, wy = gp[1] * T;
  if (input.pressed('Mouse0')) {
    if (g.aim) { finishAim(g, me, p.x, p.y, wx, wy); return; }
    const t = pick(g, p.x, p.y);
    g.sel = t ? t.id : 0;
  }
  if (input.pressed('Mouse2')) {
    if (g.aim) { g.aim = null; return; }
    const t = pick(g, p.x, p.y, (e) => e.team !== me.team && !(e.kind >= K_TOWER && isInvulnerable(s, e)));
    if (t) { send(g, encode.attack(t.id)); g.markers.push({ x: t.x, y: t.y, t: app.time, c: [1, 0.3, 0.3] }); }
    else { send(g, encode.move(wx, wy)); g.markers.push({ x: wx, y: wy, t: app.time, c: [0.5, 1, 0.5] }); }
  }
}

const HERO_KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'];
const SPEEDS = [1, 2, 4, 8];

/** Spectator controls: follow a hero, auto camera, vision, and (offline) pause and speed. */
function spectatorInput(g, panned) {
  const s = g.sess.state;
  if (panned) { g.follow = 0; g.director = false; }
  HERO_KEYS.forEach((k, i) => { if (input.pressed(k)) followHero(g, s.heroes[i]); });
  if (input.pressed('KeyF')) { g.follow = 0; g.director = false; }
  if (input.pressed('KeyD')) { g.director = !g.director; if (g.director) g.follow = 0; }
  if (input.pressed('KeyV')) g.watchTeam = g.watchTeam >= 1 ? -1 : g.watchTeam + 1;
  if (input.isDown('Space') && g.follow) { const h = s.byId.get(g.follow); if (h) { g.view.x = h.x / T; g.view.z = h.y / T; } }
  if (g.kind === 'spectate') {
    if (input.pressed('KeyP')) g.sess.paused = !g.sess.paused;
    const i = SPEEDS.indexOf(g.sess.speed);
    if (input.pressed('Equal') || input.pressed('NumpadAdd')) g.sess.speed = SPEEDS[Math.min(SPEEDS.length - 1, i + 1)];
    if (input.pressed('Minus') || input.pressed('NumpadSubtract')) g.sess.speed = SPEEDS[Math.max(0, i - 1)];
  }
}
function followHero(g, h) {
  if (!h) return;
  g.follow = g.follow === h.id ? 0 : h.id;
  g.director = false;
  if (g.follow) { g.view.x = h.x / T; g.view.z = h.y / T; }
}

/** Spectator camera: glide after the followed hero, or (director) after the nearest hero fight. */
function spectatorCamera(g, dt) {
  const s = g.sess.state, v = g.view;
  let tx = null, tz = null;
  const f = g.follow && s.byId.get(g.follow);
  if (f) { tx = (f.px + (f.x - f.px) * g.sess.alpha) / T; tz = (f.py + (f.y - f.py) * g.sess.alpha) / T; }
  else if (g.director) {
    let best = null, bd = Infinity;
    for (const a of s.heroes) for (const b of s.heroes) if (a.alive && b.alive && a.team !== b.team) { const d = Math.hypot(a.x - b.x, a.y - b.y); if (d < bd) { bd = d; best = [(a.x + b.x) / 2, (a.y + b.y) / 2]; } }
    if (best) { tx = best[0] / T; tz = best[1] / T; }
  }
  if (tx === null) return;
  const k = f ? Math.min(1, dt * 8) : Math.min(1, dt * 0.8);
  v.x += (tx - v.x) * k; v.z += (tz - v.z) * k;
}

function beginCast(g, me, slot) {
  const err = castError(me, slot);
  if (err) { pushMsg(err === 'Not learned' ? 'Learn it first (Ctrl+key or the + button)' : err, '#ff6b6b'); sfx.error(); return; }
  const ab = HEROES[me.type].abilities[slot];
  if (targetMode(ab) === 'none') { send(g, encode.cast(slot)); return; }
  g.aim = { slot };
}

function finishAim(g, me, px, py, wx, wy) {
  const aim = g.aim;
  g.aim = null;
  if (aim.attack) {
    const t = pick(g, px, py, (e) => e.team !== me.team);
    if (t) send(g, encode.attack(t.id)); else send(g, encode.amove(wx, wy));
    g.markers.push({ x: wx, y: wy, t: app.time, c: [1, 0.3, 0.3] });
    return;
  }
  const ab = HEROES[me.type].abilities[aim.slot];
  const mode = targetMode(ab);
  if (mode === 'enemy') {
    const t = pick(g, px, py, (e) => e.team !== me.team && e.kind <= K_NEUTRAL);
    if (!t) { pushMsg('Target an enemy unit', '#ff6b6b'); sfx.error(); g.aim = aim; return; }
    send(g, encode.cast(aim.slot, t.id));
  } else if (mode === 'ally') {
    const t = pick(g, px, py, (e) => e.team === me.team && e.kind === K_HERO);
    send(g, encode.cast(aim.slot, t ? t.id : me.id));
  } else if (ab.kind === A.LINE) {
    // Skill shots fly along the ground: with the cursor on an enemy's body, aim at its feet.
    const t = pick(g, px, py, (e) => e.team !== me.team && e.kind <= K_NEUTRAL);
    send(g, encode.cast(aim.slot, t ? { x: t.x, y: t.y } : { x: wx, y: wy }));
  } else send(g, encode.cast(aim.slot, { x: wx, y: wy }));
}

// --- HUD ---------------------------------------------------------------------------------------------

const fmtTime = (ticks) => { const sec = Math.floor(ticks / TICK_RATE); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
const KEYS = ['Q', 'W', 'E', 'R'];

/** Little procedural item icon. */
function itemIcon(b, i, x, y, sz) {
  const I = ITEMS[i], c = I.color, cx = x + sz / 2, cy = y + sz / 2, r = sz * 0.3;
  b.rect(x, y, sz, sz, '#1a2419', 5);
  b.circle(cx, cy, sz * 0.42, c + '22');
  switch (I.icon) {
    case 'blade': case 'sword': b.line(cx - r, cy + r, cx + r, cy - r, c, sz * (I.icon === 'sword' ? 0.14 : 0.1)); b.line(cx - r * 0.6, cy + r * 0.1, cx - r * 0.1, cy + r * 0.6, '#8a6a3a', sz * 0.08); break;
    case 'vest': case 'mail': b.rect(cx - r, cy - r * 0.8, r * 2, r * 1.8, c, 4); b.rect(cx - r * 0.25, cy - r * 0.8, r * 0.5, r * 0.6, '#1a2419'); break;
    case 'heart': b.circle(cx - r * 0.4, cy - r * 0.2, r * 0.55, c); b.circle(cx + r * 0.4, cy - r * 0.2, r * 0.55, c); b.circle(cx, cy + r * 0.3, r * 0.55, c); break;
    case 'crystal': b.line(cx, cy - r * 1.1, cx, cy + r * 1.1, c, sz * 0.25); b.circle(cx, cy, r * 0.35, '#ffffffaa'); break;
    case 'boots': case 'wings': b.rect(cx - r * 0.6, cy - r, r * 0.8, r * 1.6, c, 3); b.rect(cx - r * 0.6, cy + r * 0.3, r * 1.6, r * 0.6, c, 3); if (I.icon === 'wings') b.line(cx + r * 0.3, cy - r * 0.6, cx + r * 1.1, cy - r * 1.1, '#ffffff', 3); break;
    case 'gloves': b.circle(cx, cy + r * 0.2, r * 0.8, c); b.rect(cx - r * 0.7, cy - r, r * 1.4, r * 0.8, c, 3); break;
    case 'ring': b.ring(cx, cy, r * 0.8, c, sz * 0.1); b.circle(cx, cy - r * 0.8, r * 0.3, '#ffffff'); break;
    case 'charm': b.circle(cx, cy + r * 0.2, r * 0.7, c); b.line(cx, cy - r * 0.5, cx, cy - r * 1.2, '#c9c9c9', 2); break;
    case 'tome': b.rect(cx - r, cy - r, r * 2, r * 2, c, 3); b.line(cx, cy - r, cx, cy + r, '#1a2419', 2); break;
    case 'fang': b.line(cx - r * 0.3, cy - r, cx, cy + r, c, sz * 0.18); b.line(cx + r * 0.4, cy - r, cx + r * 0.2, cy + r * 0.6, c, sz * 0.12); break;
    case 'staff': b.line(cx - r, cy + r, cx + r * 0.6, cy - r * 0.6, '#8a6a3a', sz * 0.09); b.circle(cx + r * 0.7, cy - r * 0.7, r * 0.45, c); break;
    case 'axe': b.line(cx - r, cy + r, cx + r * 0.5, cy - r * 0.5, '#8a6a3a', sz * 0.09); b.circle(cx + r * 0.4, cy - r * 0.6, r * 0.6, c); break;
    case 'shield': b.circle(cx, cy, r * 1.05, c); b.circle(cx, cy, r * 0.5, '#ffffff66'); break;
    default: b.circle(cx, cy, r, c);
  }
  if (I.parts) b.rectOutline(x + 1, y + 1, sz - 2, sz - 2, '#ffd23f88', 1.5, 5);
}

function statLines(I) {
  return Object.keys(STAT_NAMES).filter((k) => I[k]).map((k) => `+${k === 'hpr' || k === 'mpr' ? (I[k] / 10).toFixed(1) + '/s' : I[k]} ${STAT_NAMES[k]}`);
}

/** Ability icon: coloured disc with a simple glyph by kind. */
function abilityIcon(b, heroType, slot, x, y, sz, dim) {
  const ab = HEROES[heroType].abilities[slot], c = CAST_COLORS[heroType];
  const col = `rgb(${c.map((v) => Math.round(v * (dim ? 90 : 230))).join(',')})`;
  b.rect(x, y, sz, sz, dim ? '#141a14' : '#1d2a1e', 6);
  b.circle(x + sz / 2, y + sz / 2, sz * 0.34, col);
  const cx = x + sz / 2, cy = y + sz / 2, r = sz * 0.2, w = dim ? '#666666' : '#ffffff';
  switch (ab.kind) {
    case A.NUKE: b.line(cx - r, cy + r, cx + r, cy - r, w, 3); b.circle(cx + r, cy - r, 4, w); break;
    case A.LINE: b.line(cx - r * 1.3, cy, cx + r * 1.3, cy, w, 3); b.line(cx + r * 0.6, cy - r * 0.6, cx + r * 1.3, cy, w, 3); b.line(cx + r * 0.6, cy + r * 0.6, cx + r * 1.3, cy, w, 3); break;
    case A.AREA: case A.ZONE: b.ring(cx, cy, r * 1.1, w, 2.5); b.circle(cx, cy, r * 0.4, w); break;
    case A.NOVA: for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; b.line(cx + Math.cos(a) * r * 0.5, cy + Math.sin(a) * r * 0.5, cx + Math.cos(a) * r * 1.3, cy + Math.sin(a) * r * 1.3, w, 2.5); } break;
    case A.BLINK: b.circle(cx - r * 0.8, cy + r * 0.5, 3, w); b.circle(cx + r * 0.8, cy - r * 0.5, 5, w); break;
    case A.DASH: case A.CHARGE: for (let i = 0; i < 3; i++) b.line(cx - r * 1.2 + i * r * 0.6, cy - r * 0.8, cx - r * 0.4 + i * r * 0.6, cy, w, 2.5), b.line(cx - r * 0.4 + i * r * 0.6, cy, cx - r * 1.2 + i * r * 0.6, cy + r * 0.8, w, 2.5); break;
    case A.BUFF: b.line(cx, cy + r * 1.2, cx, cy - r * 1.2, w, 3); b.line(cx - r * 0.8, cy - r * 0.4, cx, cy - r * 1.2, w, 3); b.line(cx + r * 0.8, cy - r * 0.4, cx, cy - r * 1.2, w, 3); break;
    case A.HEAL: b.rect(cx - r * 0.3, cy - r * 1.1, r * 0.6, r * 2.2, w); b.rect(cx - r * 1.1, cy - r * 0.3, r * 2.2, r * 0.6, w); break;
    case A.SHIELD: b.ring(cx, cy, r * 1.1, w, 3); b.line(cx, cy - r, cx, cy + r, w, 2); break;
  }
}

function heroBadge(b, type, x, y, r, team, dead) {
  b.circle(x, y, r + 2, TEAM_COLORS[team]);
  b.circle(x, y, r, dead ? '#222222' : '#1d2a1e');
  const c = CAST_COLORS[type];
  b.circle(x, y, r * 0.6, `rgb(${c.map((v) => Math.round(v * (dead ? 80 : 220))).join(',')})`);
  b.text(HEROES[type].name[0], x, y - r * 0.42, { size: r * 0.9, weight: 900, align: 'center', color: dead ? '#777777' : '#0d150e' });
}

function drawHUD(g, width, height) {
  const b = app.batch, s = g.sess.state, p = input.pointer, me = heroOf(g);
  const rects = [];
  g.anchors = {};
  const hit = (x, y, w, h) => { rects.push({ x, y, w, h }); return p.x >= x && p.x < x + w && p.y >= y && p.y < y + h; };
  // Top bar: score, time, heroes.
  const tw = 560, tx = width / 2 - tw / 2;
  b.rect(tx, 0, tw, 46, '#0c140ddd', 8);
  hit(tx, 0, tw, 46);
  const myT = g.slot >= 0 ? g.team : 0;
  b.text(String(s.teams[myT].kills), width / 2 - 34, 8, { size: 24, weight: 900, align: 'right', color: TEAM_COLORS[myT] });
  b.text(String(s.teams[1 - myT].kills), width / 2 + 34, 8, { size: 24, weight: 900, color: TEAM_COLORS[1 - myT] });
  b.text(fmtTime(s.tick), width / 2, 12, { size: 15, weight: 700, align: 'center', color: '#e8f5d0' });
  for (const h of s.heroes) {
    const side = h.team === myT ? -1 : 1, k = h.hero % 3;
    const hx = width / 2 + side * (90 + k * 50), hy = 22;
    heroBadge(b, h.type, hx, hy, 16, h.team, !h.alive);
    if (g.slot < 0) {
      // Spectators: click a badge (or press 1-6) to follow that hero.
      if (h.id === g.follow) b.ring(hx, hy, 19, '#ffd23f', 2.5);
      b.text(String(h.hero + 1), hx - 13, hy - 20, { size: 10, weight: 800, color: '#ffffff88' });
      if (hit(hx - 18, hy - 18, 36, 36) && input.pressed('Mouse0')) followHero(g, h);
    }
    b.text(String(h.level), hx + 12, hy + 4, { size: 11, weight: 800, color: '#ffd23f' });
    if (!h.alive) b.text(String(Math.ceil((h.respawnAt - s.tick) / TICK_RATE)), hx, hy - 8, { size: 14, weight: 900, align: 'center', color: '#ff8a8a' });
  }
  if (g.slot < 0) {
    // Spectators see both teams' net worth (gold plus items).
    const worth = [0, 1].map((t) => s.heroes.filter((h) => h.team === t).reduce((a, h) => a + h.gold + h.items.reduce((c, it) => c + (it >= 0 ? itemPrice(it) : 0), 0), 0));
    const lead = worth[0] - worth[1], k = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
    b.rect(width / 2 - 120, 46, 240, 20, '#0c140dcc', 6);
    b.text(k(worth[0]), width / 2 - 110, 49, { size: 12, weight: 700, color: TEAM_COLORS[0] });
    b.text(k(worth[1]), width / 2 + 110, 49, { size: 12, weight: 700, align: 'right', color: TEAM_COLORS[1] });
    b.text(lead === 0 ? 'even' : `${TEAM_NAMES[lead > 0 ? 0 : 1]} +${k(Math.abs(lead))}`, width / 2, 49, { size: 12, weight: 700, align: 'center', color: '#ffe680' });
  }
  // Minimap.
  const mm = Math.min(200, Math.round(height * 0.26)), mx = 10, my = height - mm - 10;
  drawMinimap(g, b, mx, my, mm);
  g.anchors.minimap = { x: mx, y: my, w: mm, h: mm };
  if (hit(mx, my, mm, mm)) {
    const [u, w] = [(p.x - mx) / mm, (p.y - my) / mm];
    const flip = g.team === 1 && g.slot >= 0;
    const wx = (flip ? 1 - u : u) * MAP, wy = (flip ? 1 - w : w) * MAP;
    if (input.isDown('Mouse0') && !g.aim) { g.view.x = wx; g.view.z = wy; if (g.slot < 0) { g.follow = 0; g.director = false; } }
    if (input.pressed('Mouse2') && me) { send(g, encode.move(wx * T, wy * T)); }
  }
  const shown = shownHero(g);
  if (shown) drawHeroPanel(g, b, shown, width, height, hit, !me);
  if (g.slot < 0) drawSpectatorBar(g, b, width, hit);
  if (g.shop && me) drawShop(g, b, me, width, height, hit);
  // Selected unit (not ours).
  const sel = s.byId.get(g.sel);
  if (sel && sel.alive && sel.id !== g.hero) {
    const w = 230, x = mx + mm + 12, y = height - 70;
    b.rect(x, y, w, 60, '#0c140de6', 6);
    hit(x, y, w, 60);
    b.text(unitName(g, sel), x + 10, y + 7, { size: 14, weight: 700, color: sel.team === myT ? '#9fd3ff' : sel.team < 0 ? '#e0c080' : '#ff9a9a', maxWidth: w - 20 });
    b.rect(x + 10, y + 30, w - 20, 10, '#000000aa', 3);
    b.rect(x + 10, y + 30, (w - 20) * Math.max(0, sel.hp / sel.maxhp), 10, '#5fd35f', 3);
    b.text(`${sel.hp} / ${sel.maxhp}${sel.kind === K_HERO ? ` · L${sel.level}` : ''}${isInvulnerable(s, sel) ? ' · protected' : ''}`, x + 10, y + 42, { size: 11, color: '#c9d6bd' });
  }
  // Messages.
  g.msgs = g.msgs.filter((m) => app.time - m.t < 5);
  g.msgs.forEach((m, i) => b.text(m.text, width / 2, 70 + i * 22, { size: 16, weight: 700, align: 'center', color: m.color }));
  // Scoreboard.
  if (input.isDown('Tab')) drawScoreboard(g, b, width, height);
  return { hit: (x, y) => rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) };
}

/** Spectator controls, top left: vision, camera, and (offline) pause and speed. */
function drawSpectatorBar(g, b, width, hit) {
  const p = input.pointer, x = 10, y = 10, w = 300;
  const offline = g.kind === 'spectate';
  const h = offline ? 108 : 78;
  b.rect(x, y, w, h, '#0c140de6', 8);
  b.rectOutline(x, y, w, h, '#7ed95744', 1, 8);
  hit(x, y, w, h);
  b.text('SPECTATING', x + 12, y + 8, { size: 12, weight: 900, color: '#ffd23f' });
  b.text('Tab: scores · 1-6: follow', x + w - 12, y + 9, { size: 11, align: 'right', color: '#8a9a80' });
  const chip = (cx, cy, cw, label, on) => {
    const over = hit(cx, cy, cw, 24);
    b.rect(cx, cy, cw, 24, on ? '#3f8a4f' : over ? '#2b3b2e' : '#1f2b21', 5);
    b.text(label, cx + cw / 2, cy + 5, { size: 12, weight: 700, align: 'center', color: '#e8f5d0' });
    return over && input.pressed('Mouse0');
  };
  const vision = g.watchTeam < 0 ? 'Both teams' : TEAM_NAMES[g.watchTeam];
  if (chip(x + 10, y + 28, 136, `Vision: ${vision} [V]`, false)) g.watchTeam = g.watchTeam >= 1 ? -1 : g.watchTeam + 1;
  const f = g.follow && g.sess.state.byId.get(g.follow);
  const cam = f ? `Following ${HEROES[f.type].name}` : g.director ? 'Auto camera [D]' : 'Free camera [D]';
  if (chip(x + 154, y + 28, 136, cam, g.director || !!f)) { if (f) { g.follow = 0; g.director = true; } else g.director = !g.director; }
  b.text(f ? 'F: free camera · Space: centre' : 'Drag / edges / arrows to look around', x + 12, y + 58, { size: 11, color: '#8a9a80' });
  if (offline) {
    const sess = g.sess;
    if (chip(x + 10, y + 76, 70, sess.paused ? 'Play [P]' : 'Pause [P]', !!sess.paused)) sess.paused = !sess.paused;
    SPEEDS.forEach((sp, i) => { if (chip(x + 88 + i * 50, y + 76, 44, `${sp}x`, sess.speed === sp)) sess.speed = sp; });
  }
  void p; void width;
}

function unitName(g, e) {
  if (e.kind === K_HERO) return `${heroName(g, e)} · ${HEROES[e.type].name}`;
  if (e.kind === K_CREEP) return `${TEAM_NAMES[e.team]} ${CREEPS[e.type].name.split(' ')[1]}`;
  if (e.kind === K_NEUTRAL) return NEUTRALS[e.type].name;
  if (e.kind === K_TOWER) return `${TEAM_NAMES[e.team]} tower · ${['top', 'mid', 'bot'][e.lane]} T${e.tier}`;
  if (e.kind === K_CORE) return `${TEAM_NAMES[e.team]} Heartwood (core)`;
  return 'Fountain';
}

/** The hero panel; read-only (no buttons) when a spectator looks at someone else's hero. */
function drawHeroPanel(g, b, me, width, height, hit, readOnly = false) {
  const s = g.sess.state, p = input.pointer, d = HEROES[me.type];
  const pw = 600, ph = 132, px = width / 2 - pw / 2, py = height - ph - 6;
  b.rect(px, py, pw, ph, '#0c140df0', 10);
  b.rectOutline(px, py, pw, ph, readOnly ? TEAM_COLORS[me.team] + '88' : '#7ed95744', 1, 10);
  hit(px, py, pw, ph);
  g.anchors.portrait = { x: px + 14, y: py + 12, w: 76, h: 100 };
  if (readOnly) b.text(heroName(g, me), px + pw / 2, py - 20, { size: 14, weight: 800, align: 'center', color: TEAM_COLORS[me.team] });
  // Portrait, level and XP ring.
  heroBadge(b, me.type, px + 52, py + 50, 34, me.team, !me.alive);
  const xp0 = XP_LEVELS[me.level - 1], xp1 = XP_LEVELS[Math.min(MAX_LEVEL - 1, me.level)];
  const xf = me.level >= MAX_LEVEL ? 1 : (me.xp - xp0) / Math.max(1, xp1 - xp0);
  b.rect(px + 14, py + 92, 76, 6, '#000000aa', 3);
  b.rect(px + 14, py + 92, 76 * xf, 6, '#b48cff', 3);
  b.text(`Level ${me.level}`, px + 52, py + 102, { size: 12, weight: 800, align: 'center', color: '#e0d0ff' });
  b.text(d.name, px + 52, py + 116, { size: 11, align: 'center', color: '#9fb08f' });
  // Ability buttons.
  const bs = 58, ax = px + 110, ay = py + 14;
  let tip = null;
  for (let i = 0; i < 4; i++) {
    const x = ax + i * (bs + 10), y = ay;
    const lvl = me.ab[i], ab = d.abilities[i];
    const err = castError(me, i);
    abilityIcon(b, me.type, i, x, y, bs, !lvl);
    const cd = me.abcd[i];
    if (cd > 0) {
      const f = cd / (ab.cd[Math.max(0, lvl - 1)] * TICK_RATE);
      b.rect(x, y, bs, bs * f, '#000000b0', 6);
      b.text(String(Math.ceil(cd / TICK_RATE)), x + bs / 2, y + bs / 2 - 10, { size: 18, weight: 900, align: 'center', color: '#ffffff' });
    } else if (lvl && err === 'Not enough mana') b.rect(x, y, bs, bs, '#1a3a8a88', 6);
    if (g.aim && g.aim.slot === i) b.rectOutline(x - 2, y - 2, bs + 4, bs + 4, '#ffd23f', 2.5, 7);
    b.text(KEYS[i], x + 5, y + 3, { size: 12, weight: 900, color: '#ffd23f' });
    if (lvl) b.text(String(ab.mana[lvl - 1]), x + bs - 4, y + bs - 15, { size: 11, align: 'right', color: '#8fc2ff' });
    for (let k = 0; k < 3; k++) b.rect(x + 8 + k * 15, y + bs + 4, 12, 4, k < lvl ? '#ffd23f' : '#333a33', 2);
    g.anchors[`ability${i}`] = { x, y, w: bs, h: bs };
    const hov = hit(x, y, bs, bs + 10);
    if (hov) { tip = { i, x }; if (input.pressed('Mouse0') && !readOnly) beginCast(g, me, i); }
    if (canLevel(me, i) && !readOnly) {
      const lx = x + bs / 2 - 11, ly = y - 26;
      g.anchors[`plus${i}`] = { x: lx, y: ly, w: 22, h: 22 };
      const lh = hit(lx, ly, 22, 22);
      b.rect(lx, ly, 22, 22, lh ? '#ffe680' : '#ffd23f', 11);
      b.text('+', lx + 11, ly + 1, { size: 18, weight: 900, align: 'center', color: '#1a2419' });
      if (lh && input.pressed('Mouse0')) { send(g, encode.level(i)); sfx.click(); }
    }
  }
  // HP / mana bars.
  const bx = ax, bw = 4 * bs + 30, by = py + 92;
  b.rect(bx, by, bw, 16, '#000000aa', 4);
  b.rect(bx, by, bw * Math.max(0, me.hp / me.maxhp), 16, '#3fbf4f', 4);
  if (me.shield > 0) b.rect(bx, by, Math.min(bw, bw * me.shield / me.maxhp), 4, '#ffffff', 2);
  b.text(`${me.hp} / ${me.maxhp}`, bx + bw / 2, by + 1, { size: 12, weight: 700, align: 'center', color: '#ffffff' });
  b.rect(bx, by + 19, bw, 12, '#000000aa', 4);
  b.rect(bx, by + 19, bw * Math.max(0, me.mana / me.st.mana), 12, '#3f7fdf', 4);
  b.text(`${me.mana} / ${me.st.mana}`, bx + bw / 2, by + 18, { size: 11, weight: 700, align: 'center', color: '#ffffff' });
  // Items 2×2 + gold + shop button.
  const isz = 42, ix = px + pw - 2 * (isz + 6) - 12, iy = py + 12;
  g.anchors.items = { x: ix, y: iy, w: 2 * isz + 6, h: 2 * isz + 6 };
  let itemTip = null;
  for (let k = 0; k < 4; k++) {
    const x = ix + (k % 2) * (isz + 6), y = iy + Math.floor(k / 2) * (isz + 6);
    const it = me.items[k];
    if (it >= 0) itemIcon(b, it, x, y, isz); else b.rect(x, y, isz, isz, '#141a14', 5);
    b.rectOutline(x, y, isz, isz, '#7ed95733', 1, 5);
    if (hit(x, y, isz, isz) && it >= 0) {
      itemTip = { it, x, sell: !readOnly };
      if (input.pressed('Mouse2') && !readOnly) { if (atShop(s, me)) { send(g, encode.sell(k)); sfx.click(); } else pushMsg('Sell items at your fountain', '#ff6b6b'); }
    }
  }
  b.circle(ix + 8, py + 112, 6, '#ffd23f');
  b.text(String(me.gold), ix + 18, py + 104, { size: 15, weight: 800, color: '#ffe680' });
  const sx = ix + isz + 10, sy = py + 102, sw = isz + 2;
  if (!readOnly) {
    g.anchors.shopButton = { x: sx, y: sy, w: sw, h: 22 };
    const sh = hit(sx, sy, sw, 22);
    b.rect(sx, sy, sw, 22, g.shop ? '#3f8a4f' : sh ? '#2b3b2e' : '#1f2b21', 5);
    b.text('Shop', sx + sw / 2, sy + 4, { size: 12, weight: 700, align: 'center', color: '#e8f5d0' });
    if (sh && input.pressed('Mouse0')) g.shop = !g.shop;
  }
  if (me.points > 0 && !readOnly) b.text(`${me.points} skill point${me.points > 1 ? 's' : ''} — Ctrl+Q/W/E/R`, px + pw / 2, py - 20, { size: 13, weight: 700, align: 'center', color: '#ffd23f' });
  if (!me.alive && !readOnly) b.text(`Respawning in ${Math.ceil((me.respawnAt - s.tick) / TICK_RATE)}…`, width / 2, height / 2 - 60, { size: 30, weight: 900, align: 'center', color: '#ff8a8a' });
  // Tooltips.
  if (tip) {
    const ab = d.abilities[tip.i], L = Math.max(1, me.ab[tip.i]);
    const lines = [ab.tip];
    const fmt = (arr) => arr.map((v, k) => (k === L - 1 ? `[${v}]` : String(v))).join(' / ');
    if (ab.dmg.some((v) => v)) lines.push(`${ab.kind === A.HEAL || ab.kind === A.SHIELD ? 'Amount' : 'Damage'}: ${fmt(ab.dmg)}${ab.kind === A.ZONE ? ' per second' : ''}${ab.magic ? '' : ' (physical)'}`);
    if (ab.heal) lines.push(`Heal per second: ${fmt(ab.heal)}`);
    if (ab.stun.some((v) => v)) lines.push(`Stun: ${fmt(ab.stun)} s`);
    if (ab.slow) lines.push(`Slow: ${ab.slow}%`);
    if (ab.buff) for (const [k, v] of Object.entries(ab.buff)) lines.push(`${({ armor: 'Armour', hpr: 'Regen /s', as: 'Attack speed %', ms: 'Move speed', dmg: 'Damage', ls: 'Lifesteal %', evasion: 'Evasion %', poison: 'Poison /s' })[k]}: ${fmt(k === 'hpr' ? v.map((x) => x / 10) : v)}`);
    if (ab.dur[0]) lines.push(`Duration: ${ab.dur[0]} s`);
    lines.push(`Cooldown ${fmt(ab.cd)} s · Mana ${fmt(ab.mana)}${ab.ult ? ' · Ultimate (levels 6/9/12)' : ''}`);
    tooltip(b, `${ab.name} [${KEYS[tip.i]}]`, lines, Math.min(width - 330, tip.x - 40), py - 14, 320);
  }
  if (itemTip) {
    const I = ITEMS[itemTip.it];
    tooltip(b, I.name, [...statLines(I), I.tip, itemTip.sell && atShop(s, me) ? 'Right-click to sell (half price)' : ''].filter(Boolean), Math.min(width - 270, itemTip.x - 60), py - 14, 260);
  }
}

/** Tooltip drawn upwards from (x, bottom). */
function tooltip(b, title, lines, x, bottom, w) {
  const h = 30 + lines.length * 18;
  const y = bottom - h;
  b.rect(x, y, w, h, '#0a110bf4', 6);
  b.rectOutline(x, y, w, h, '#7ed95766', 1, 6);
  b.text(title, x + 10, y + 7, { size: 14, weight: 800, color: '#e8f5d0' });
  lines.forEach((l, i) => b.text(l, x + 10, y + 28 + i * 18, { size: 12, color: '#c9d6bd', maxWidth: w - 20 }));
}

function drawShop(g, b, me, width, height, hit) {
  const s = g.sess.state, p = input.pointer;
  const cols = 4, isz = 54, gap = 10, w = cols * (isz + gap) + gap + 20, h = 470;
  const x = width - w - 12, y = 56;
  b.rect(x, y, w, h, '#0c140df4', 10);
  b.rectOutline(x, y, w, h, '#7ed95755', 1, 10);
  hit(x, y, w, h);
  g.anchors.shop = { x, y, w, h };
  b.text('Shop', x + 14, y + 10, { size: 18, weight: 800, color: '#e8f5d0' });
  const here = atShop(s, me);
  b.text(here ? 'Click to buy' : 'Return to your fountain to buy', x + w - 14, y + 14, { size: 12, align: 'right', color: here ? '#8affb0' : '#ff9a9a' });
  let tip = null;
  const section = (label, list, y0) => {
    b.text(label, x + 14, y0, { size: 12, weight: 700, color: '#9fb08f' });
    list.forEach((it, k) => {
      const ix = x + 10 + gap + (k % cols) * (isz + gap), iy = y0 + 20 + Math.floor(k / cols) * (isz + 26);
      itemIcon(b, it, ix, iy, isz);
      g.anchors[`item${it}`] = { x: ix, y: iy, w: isz, h: isz };
      const plan = buyPlan(me, it);
      b.text(String(plan.cost ?? itemPrice(it)), ix + isz / 2, iy + isz + 3, { size: 11, weight: 700, align: 'center', color: plan.err === 'Not enough gold' ? '#ff8080' : '#ffe680' });
      if (hit(ix, iy, isz, isz + 16)) {
        b.rectOutline(ix - 2, iy - 2, isz + 4, isz + 4, '#ffd23f', 2, 6);
        tip = { it, plan };
        if (input.pressed('Mouse0')) {
          if (!here) { pushMsg('Return to your fountain to buy', '#ff6b6b'); sfx.error(); } else if (plan.err) { pushMsg(plan.err, '#ff6b6b'); sfx.error(); } else send(g, encode.buy(it));
        }
      }
    });
  };
  section('Basic items', BASIC_ITEMS, y + 40);
  section('Combined items · uses the parts you carry', RECIPES, y + 40 + 20 + 3 * (isz + 26));
  if (tip) {
    const I = ITEMS[tip.it];
    const lines = [...statLines(I), I.tip];
    if (I.parts) lines.push(`Recipe: ${I.parts.map((q) => ITEMS[q].name).join(' + ')} + ${I.cost} gold`);
    lines.push(tip.plan.err ? tip.plan.err : `Costs you ${tip.plan.cost} gold now`);
    tooltip(b, `${I.name} (${itemPrice(tip.it)})`, lines, x - 290, Math.min(height - 160, p.y + 60), 280);
  }
}

function drawScoreboard(g, b, width, height) {
  const s = g.sess.state, w = 640, h = 330, x = width / 2 - w / 2, y = height / 2 - h / 2 - 40;
  b.rect(x, y, w, h, '#0a110bf4', 10);
  b.rectOutline(x, y, w, h, '#7ed95755', 1, 10);
  for (let t = 0; t < 2; t++) {
    const ty = y + 14 + t * 155;
    b.text(`${TEAM_NAMES[t]} · ${s.teams[t].kills} kills · ${s.teams[t].towers} towers`, x + 16, ty, { size: 15, weight: 800, color: TEAM_COLORS[t] });
    [['K / D / A', 300], ['CS', 372], ['Gold', 432], ['Items', 544]].forEach(([l, cx]) => b.text(l, x + cx, ty + 2, { size: 12, align: 'center', color: '#9fb08f' }));
    s.heroes.filter((hh) => hh.team === t).forEach((hh, k) => {
      const ry = ty + 26 + k * 40;
      heroBadge(b, hh.type, x + 34, ry + 14, 14, t, !hh.alive);
      b.text(`${heroName(g, hh)}`, x + 56, ry + 2, { size: 13, weight: 700, color: hh.id === g.hero ? '#ffd23f' : '#e8f5d0', maxWidth: 190 });
      b.text(`${HEROES[hh.type].name} · L${hh.level}`, x + 56, ry + 18, { size: 11, color: '#9fb08f' });
      b.text(`${hh.kills} / ${hh.deaths} / ${hh.assists}`, x + 300, ry + 8, { size: 13, align: 'center', color: '#e8f5d0' });
      b.text(String(hh.lastHits), x + 372, ry + 8, { size: 13, align: 'center', color: '#e8f5d0' });
      b.text(String(hh.gold), x + 432, ry + 8, { size: 13, align: 'center', color: '#ffe680' });
      hh.items.forEach((it, j) => { if (it >= 0) itemIcon(b, it, x + 476 + j * 36, ry, 30); else b.rect(x + 476 + j * 36, ry, 30, 30, '#141a14', 4); });
    });
  }
}

function drawMinimap(g, b, x, y, sz) {
  const s = g.sess.state;
  if (!g.minimap) g.minimap = makeMinimapTexture();
  b.rect(x - 4, y - 4, sz + 8, sz + 8, '#0c140de6', 6);
  const flip = g.team === 1 && g.slot >= 0;
  b.image(g.minimap, x, y, sz, sz, flip ? { flipX: true, flipY: true } : {});
  const P = (wx, wy) => { let u = wx / (MAP * T), v = wy / (MAP * T); if (flip) { u = 1 - u; v = 1 - v; } return [x + u * sz, y + v * sz]; };
  const vt = viewerTeam(g);
  for (const e of s.ents) {
    if (!e.alive || e.kind === K_FOUNTAIN) continue;
    if (vt >= 0 && e.team !== vt && e.kind <= K_NEUTRAL && !g.fog.sees(e.x, e.y)) continue;
    const [px, py] = P(e.x, e.y);
    const col = e.team < 0 ? '#e0c080' : TEAM_COLORS[e.team];
    if (e.kind === K_HERO) { b.circle(px, py, 5.5, '#000000'); b.circle(px, py, 4.5, e.id === g.hero ? '#ffd23f' : col); }
    else if (e.kind === K_TOWER || e.kind === K_CORE) b.rect(px - 3.5, py - 3.5, 7, 7, col, e.kind === K_CORE ? 1 : 2);
    else b.circle(px, py, e.kind === K_NEUTRAL ? 2.2 : 1.6, col);
  }
  // Camera footprint.
  const v = g.view, c = [[0, 0], [v.w, 0], [v.w, v.h], [0, v.h]].map(([sx, sy]) => v.ground(sx, sy)).filter(Boolean);
  if (c.length === 4) for (let i = 0; i < 4; i++) { const a = P(c[i][0] * T, c[i][1] * T), bb = P(c[(i + 1) % 4][0] * T, c[(i + 1) % 4][1] * T); b.line(a[0], a[1], bb[0], bb[1], '#ffffffaa', 1.2); }
}

function makeMinimapTexture() {
  const map = buildMap(), N = MAP, data = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    let c = [70, 120, 56];
    if (map.blocked[i] === B_TREE) c = [34, 72, 38];
    else if (map.kind[i] === C_LANE) c = [168, 140, 94];
    else if (map.kind[i] === C_RIVER) c = [60, 130, 170];
    else if (map.kind[i] === C_BASE) c = [150, 150, 140];
    data.set([c[0], c[1], c[2], 255], i * 4);
  }
  return new Texture(gl, { width: N, height: N, data }, { filter: 'linear' });
}

/** Health bars and floating numbers over units (2D, after the 3D pass). */
function drawBars(g) {
  const b = app.batch, s = g.sess.state, v = g.view, a = g.sess.alpha, vt = viewerTeam(g);
  const ppt = v.h / (2 * v.zoom);
  for (const e of s.ents) {
    if (!e.alive || e.kind === K_FOUNTAIN) continue;
    if (vt >= 0 && e.team !== vt && e.kind <= K_NEUTRAL && !g.fog.sees(e.x, e.y)) continue;
    const x = (e.px + (e.x - e.px) * a) / T, z = (e.py + (e.y - e.py) * a) / T;
    const [sx, sy] = v.screen(x, scene.gy(x, z) + entHeight(e) + 0.25, z);
    if (sx < -60 || sy < -60 || sx > v.w + 60 || sy > v.h + 60) continue;
    const hero = e.kind === K_HERO, big = e.kind >= K_TOWER;
    const w = (hero ? 1.4 : big ? 2.2 : 0.8) * ppt * 0.9, h = hero ? 8 : big ? 7 : 4;
    const ally = vt >= 0 ? e.team === vt : e.team === 0;
    const col = e.id === g.hero ? '#ffd23f' : e.team < 0 ? '#e0b050' : ally ? '#4fd35f' : '#e84f4f';
    b.rect(sx - w / 2 - 1, sy - 1, w + 2, h + 2, '#000000bb', 2);
    b.rect(sx - w / 2, sy, w * Math.max(0, e.hp / e.maxhp), h, col, 2);
    if (e.shield > 0) b.rect(sx - w / 2, sy, Math.min(w, w * e.shield / e.maxhp), 2, '#ffffff', 1);
    if (hero) {
      b.rect(sx - w / 2, sy + h + 1, w * Math.max(0, e.mana / e.st.mana), 3, '#5f9fff', 1);
      b.rect(sx - w / 2 - 18, sy - 3, 16, 14, '#000000bb', 3);
      b.text(String(e.level), sx - w / 2 - 10, sy - 2, { size: 11, weight: 800, align: 'center', color: '#ffd23f' });
      b.text(heroName(g, e), sx, sy - 16, { size: 11, weight: 700, align: 'center', color: '#ffffffcc' });
    }
    if (big && isInvulnerable(s, e)) b.text('protected', sx, sy - 14, { size: 10, align: 'center', color: '#ffffff88' });
  }
  // Floating gold for the local hero.
  scene.texts = scene.texts.filter((t) => app.time - t.t0 < 1.2);
  for (const t of scene.texts) {
    if (t.id !== g.hero && g.kind !== 'attract') continue;
    const k = (app.time - t.t0) / 1.2;
    const [sx, sy] = v.screen(t.x, t.y + k * 0.8, t.z);
    b.text(t.text, sx, sy, { size: 14, weight: 800, align: 'center', color: t.color + Math.round((1 - k) * 255).toString(16).padStart(2, '0') });
  }
  // Order markers.
  g.markers = g.markers.filter((m) => app.time - m.t < 0.5);
  for (const m of g.markers) {
    const k = (app.time - m.t) / 0.5, [sx, sy] = v.screenAt(m.x / T, 0.05, m.y / T);
    b.ring(sx, sy, (1 - k) * 16 + 4, `rgba(${m.c.map((c) => Math.round(c * 255)).join(',')},${1 - k})`, 2.5);
  }
}

// --- frame ---------------------------------------------------------------------------------------------

function gameFrame(g, width, height, dt, interactive) {
  const s = g.sess.state;
  g.sess.update();
  g.view.update(width, height);
  if (s.tick !== g.fogAt && !g.sess.catchingUp) {
    if (Math.abs(s.tick - g.fogAt) >= 4) { g.fogAt = s.tick; g.fog.update(s, viewerTeam(g)); scene.updateFog(g.fog); }
  }
  if (interactive && g.slot < 0) spectatorCamera(g, dt);
  if (interactive && g.tut && !g.menu) g.tut.update(app.time, g.tutKeys || {});
  // Ability aim preview.
  const me = heroOf(g);
  let targeting = null, range = 0, aimLine = null;
  if (interactive && me && g.aim && g.aim.slot !== undefined) {
    const ab = HEROES[me.type].abilities[g.aim.slot];
    range = ab.range;
    const gp = g.view.ground(input.pointer.x, input.pointer.y);
    if (gp && ab.kind === A.LINE) {
      // Skill shot: show its path from the hero towards the cursor (or the enemy under it), at full range.
      const t = pick(g, input.pointer.x, input.pointer.y, (e) => e.team !== me.team && e.kind <= K_NEUTRAL);
      const ax = t ? t.x / T : gp[0], az = t ? t.y / T : gp[1];
      const hx = me.x / T, hz = me.y / T, dx = ax - hx, dz = az - hz, d = Math.hypot(dx, dz) || 1;
      aimLine = { x: hx, z: hz, dx: dx / d, dz: dz / d, len: ab.range / T, width: ab.width / T, color: CAST_COLORS[me.type] };
      range = 0;
    } else if (gp && (ab.radius && targetMode(ab) === 'point')) targeting = { x: gp[0], y: gp[1], r: ab.radius / T, color: CAST_COLORS[me.type] };
    if (ab.self && ab.radius) targeting = { x: me.x / T, y: me.y / T, r: ab.radius / T, color: CAST_COLORS[me.type] };
  } else if (interactive && me && g.aim && g.aim.attack) range = HEROES[me.type].range + me.radius;
  app.batch.flush();
  scene.draw(r3d, s, g.view, { fog: g.fog, alpha: g.sess.alpha, tick: s.tick, now: app.time, dt, sel: g.sel, hover: g.hover, myHero: g.slot >= 0 ? g.hero : g.follow, spectator: g.slot < 0, targeting, range, aimLine, marks: g.tut && !g.ended ? g.tut.marks() : null });
  drawBars(g);
  if (!interactive) return;
  if (g.sess.catchingUp && !g.disconnected) {
    const b = app.batch;
    b.rect(width / 2 - 160, height / 2 - 30, 320, 60, '#0c140dee', 6);
    b.text('Catching up…', width / 2, height / 2 - 10, { size: 18, weight: 700, align: 'center', color: '#e8f5d0' });
    return;
  }
  let hud = drawHUD(g, width, height);
  if (g.tut && !g.menu && !g.ended) {
    const p = input.pointer, tut = g.tut;
    tut.draw(app.batch, width, height, app.time, { x: p.x, y: p.y, pressed: (k) => input.pressed(k) }, g.anchors, (x, y, z) => g.view.screenAt(x, y, z));
    const base = hud;
    hud = { hit: (x, y) => base.hit(x, y) || (!!tut.rect && x >= tut.rect.x && x < tut.rect.x + tut.rect.w && y >= tut.rect.y && y < tut.rect.y + tut.rect.h) };
  }
  if (g.aim) {
    const p = input.pointer;
    const label = g.aim.attack ? 'Attack' : HEROES[me.type].abilities[g.aim.slot].name;
    app.batch.text(label, p.x + 16, p.y + 14, { size: 13, weight: 700, color: '#ffd23f' });
  }
  pauseBanner(g, width, height);
  if (!g.menu && !g.ended && !ui.wantsKeyboard) gameInput(g, dt, hud);
  else if (input.pressed('Escape') || input.pressed('F10')) g.menu = false;
  if (s.over && !g.seenOver) {
    g.seenOver = true;
    if (g.kind === 'online' && !g.reported) { g.reported = true; client.send('result', { winner: s.winner, places: placings(s) }); }
    if (g.slot >= 0) (s.winner === g.team ? sfx.win : sfx.die)();
    setTimeout(() => { if (G === g && !g.dismissed) g.ended = true; }, 2500);
  }
  if (G === g && g.result && !g.ended && !g.dismissed) g.ended = true;
}

function pauseBanner(g, width) {
  const sess = g.sess, b = app.batch;
  let lines = null;
  if (g.disconnected) lines = ['Connection lost', 'Reconnecting… the match is paused for up to a minute.'];
  else if (sess.paused && sess.paused.waiting && sess.paused.waiting.length) {
    lines = ['Match paused'];
    for (const w of sess.paused.waiting) {
      const left = Math.max(0, Math.ceil((w.until - client.serverNow()) / 1000));
      if (w.slot === g.slot) lines.push('Catching up…');
      else if (w.state === 'dropped') lines.push(`Waiting for ${w.name} to reconnect · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
      else lines.push(`${w.name} reconnected and is catching up…`);
    }
  } else if (sess.resumeAt && client.serverNow() < sess.resumeAt) lines = ['Resuming', `in ${Math.ceil((sess.resumeAt - client.serverNow()) / 1000)}…`];
  if (!lines) return;
  const h = 34 + lines.length * 22, y = 100;
  b.rect(width / 2 - 230, y, 460, h, '#0c140dee', 6);
  lines.forEach((t, i) => b.text(t, width / 2, y + 12 + i * 24, { size: i === 0 ? 20 : 15, weight: i === 0 ? 800 : 500, align: 'center', color: i === 0 ? '#ffd23f' : '#e6eaf2' }));
}

function gameOverlay(g) {
  const s = g.sess.state;
  if (g.ended) {
    const res = g.result;
    const won = g.slot >= 0 && s.winner === g.team;
    const title = s.over ? (g.slot < 0 ? `${TEAM_NAMES[s.winner]} wins` : won ? 'Victory!' : 'Defeat') : res ? (res.winner === g.team ? 'Victory!' : 'Match over') : 'Match over';
    ui.panel('over', { w: 460, title, overlay: true }, () => {
      ui.label(s.over ? `${TEAM_NAMES[s.winner]} destroyed the enemy Heartwood.` : 'The match has ended.', { dim: true, size: 14 });
      for (const h of s.heroes) ui.selectable(`${heroName(g, h)} · ${HEROES[h.type].name}`, h.id === g.hero, { id: 'h' + h.id, right: `${h.kills}/${h.deaths}/${h.assists} · L${h.level}` });
      if (res && res.players) res.players.forEach((rp) => { if (res.rated) ui.label(`${rp.name}: ${Math.round(rp.rating)} (${rp.delta >= 0 ? '+' : ''}${Math.round(rp.delta)})`, { size: 13, dim: true }); });
      if (g.kind === 'online' && !res) ui.label('Waiting for the server to confirm…', { dim: true, size: 14 });
      ui.label(`Game time ${fmtTime(s.tick)}`, { dim: true, size: 14 });
      ui.row(2, () => {
        if (ui.button('Look around')) { g.ended = false; g.dismissed = true; }
        if (ui.button(isOffline(g) ? 'Menu' : 'Back to lobby', { primary: true })) {
          const offline = isOffline(g);
          endGame();
          screen = offline ? (client.connected ? 'menu' : 'connecting') : client.room ? 'lobby' : 'menu';
        }
      });
    });
    return;
  }
  if (g.menu) {
    ui.panel('pause', { w: 320, title: 'Menu', overlay: true }, () => {
      if (ui.button('Resume', { primary: true })) g.menu = false;
      if (ui.button(app.fullscreen ? 'Exit fullscreen' : 'Fullscreen')) app.setFullscreen();
      if (g.kind === 'cpu' || g.kind === 'spectate') {
        if (ui.button(g.sess.paused ? 'Unpause' : 'Pause')) g.sess.paused = !g.sess.paused;
        const speeds = g.kind === 'spectate' ? SPEEDS : [1, 1.5, 2];
        ui.row(speeds.length, () => { for (const sp of speeds) if (ui.button(sp === g.sess.speed ? `[${sp}x]` : `${sp}x`)) g.sess.speed = sp; });
      }
      if (g.tut && !g.tut.done && ui.button('Skip tutorial')) { g.tut.skip(); g.menu = false; }
      if (g.kind === 'tutorial' && ui.button('Restart tutorial')) { startTutorial(); return; }
      if (g.slot >= 0 && !s.over && ui.button(isOffline(g) ? 'Surrender' : 'Leave (a bot takes over)')) { g.sess.send(encode.surrender()); g.menu = false; }
      if (ui.button(isOffline(g) ? 'Quit to menu' : 'Leave match')) leaveMatch(g);
      ui.label(g.slot < 0
        ? '1-6 or click a hero: follow · D: auto camera · F: free camera · V: vision · Tab: scores' + (g.kind === 'spectate' ? ' · P: pause · -/+: speed' : '')
        : 'Right-click: move / attack · Q W E R: abilities · Ctrl+key: learn · B: shop · Tab: scores · Space/Y: camera', { dim: true, size: 12 });
    });
  }
}

function leaveMatch(g) {
  const offline = isOffline(g);
  endGame();
  if (offline) screen = client.connected ? 'menu' : 'connecting';
  else act(async () => { await client.leaveRoom(); screen = 'menu'; });
}

// --- menus ---------------------------------------------------------------------------------------------

function drawTitle(width, y) {
  const b = app.batch;
  b.text('THORNWOOD', width / 2 + 3, y + 4, { size: 64, weight: 900, align: 'center', color: '#00000088' });
  b.text('THORNWOOD', width / 2, y, { size: 64, weight: 900, align: 'center', color: '#9be36b' });
  b.text('Three lanes · six heroes · one forest', width / 2, y + 74, { size: 18, align: 'center', color: '#d6e8c4' });
}

function menuScreen(width, height) {
  drawTitle(width, height * 0.08);
  ui.panel('menu', { w: 380, y: 60 }, () => {
    const acc = id.account;
    ui.label(acc ? `Warden ${acc.name}` : '', { dim: true, align: 'center' });
    if (ui.button('Play vs Bots', { primary: true })) screen = 'skirmish';
    ui.row(2, () => {
      if (ui.button('Tutorial')) startTutorial();
      if (ui.button('Watch Bots')) startSpectate();
    });
    ui.label('Online (bots fill empty places)', { dim: true, size: 13 });
    ui.row(3, () => { for (const k of Object.keys(KINDS)) if (ui.button(KINDS[k].label, { primary: onlineMode === k })) onlineMode = k; });
    ui.row(2, () => {
      if (ui.button('Quick Match')) act(async () => { await client.quickMatch(onlineMode); screen = 'lobby'; });
      if (ui.button('Private Match')) act(async () => { await client.createRoom(onlineMode, true); screen = 'lobby'; });
    });
    ui.row(3, () => {
      joinCode = ui.textField('code', joinCode.toUpperCase(), { placeholder: 'Room code', maxLength: 5 });
      if (ui.button('Join') || ui.submitted === 'code') act(async () => { await client.joinRoom(joinCode); screen = 'lobby'; });
      if (ui.button('Watch')) act(async () => { await client.spectate(joinCode); screen = 'lobby'; });
    });
    if (ui.button('Watch Matches')) { screen = 'rooms'; refreshRooms(); }
    ui.row(2, () => {
      if (ui.button('Leaderboard')) { screen = 'leaderboard'; loadLeaderboard(); }
      if (ui.button('Account')) screen = 'account';
    });
    ui.row(2, () => {
      if (ui.button('How to Play')) screen = 'controls';
      if (ui.button(app.fullscreen ? 'Exit fullscreen' : 'Fullscreen')) app.setFullscreen();
    });
  });
}

/** Hero picker rows: returns the clicked hero or -1. */
function heroPicker(current) {
  let out = -1;
  ui.row(3, () => HEROES.forEach((h, i) => { if (ui.button(h.name, { primary: current === i })) out = i; }));
  const h = HEROES[current] || HEROES[0];
  ui.label(`${h.role} · ${h.melee ? 'melee' : 'ranged'} — ${h.blurb}`, { dim: true, size: 13 });
  ui.label(h.abilities.map((a, i) => `${KEYS[i]} ${a.name}`).join(' · '), { size: 12, color: '#c9f27a' });
  return out;
}

function skirmishScreen() {
  ui.panel('skirmish', { w: 560, title: 'Play vs Bots' }, () => {
    ui.label('3 vs 3: you and two bot allies against three bots.', { dim: true, size: 14 });
    ui.label('Your hero', { weight: 800 });
    const k = heroPicker(skirmish.hero);
    if (k >= 0) skirmish.hero = k;
    ui.label('Your side', { weight: 800 });
    ui.row(2, () => TEAM_NAMES.forEach((n, i) => { if (ui.button(n, { primary: skirmish.team === i })) skirmish.team = i; }));
    ui.row(2, () => {
      if (ui.button('Start', { primary: true })) startCPU();
      if (ui.button('Back') || ui.back()) screen = client.connected ? 'menu' : 'connecting';
    });
  });
}

function lobbyScreen() {
  const room = client.room;
  if (!room) { screen = 'menu'; return; }
  const meta = room.meta || {};
  const me = room.players.find((p) => client.player && p.id === client.player.id);
  const kind = (KINDS[room.kind] || { label: room.kind }).label;
  ui.panel('lobby', { w: 560, title: room.private ? `Private ${kind} · ${room.code}` : `Quick Match · ${kind}` }, () => {
    if (room.private) ui.label(`Share the code ${room.code} with your friends.`, { dim: true, size: 14 });
    if (!me) ui.label('You are observing.', { color: theme.colors.accent });
    if (meta.result) {
      const r = meta.result;
      ui.label(`Last match: ${r.winner >= 0 ? TEAM_NAMES[r.winner] + ' won' : 'draw'} (${r.reason})`, { dim: true, size: 14 });
    }
    const teams = meta.teams || {};
    for (const t of [0, 1]) {
      const members = room.players.filter((p) => (teams[p.id] ?? 0) === t);
      ui.label(`${TEAM_NAMES[t]} (${members.length}/${room.max / 2}) — bots fill the rest`, { size: 14, color: TEAM_COLORS[t] });
      for (const p of members) {
        const pk = (meta.picks || {})[p.id];
        const tags = [pk >= 0 ? HEROES[pk].name : 'random', p.id === meta.host ? 'host' : '', p.ready ? 'ready' : ''].filter(Boolean).join(' · ');
        ui.selectable(p.name, !!me && p.id === me.id, { id: 'p' + p.id, right: tags });
      }
    }
    if (me && room.phase === 'lobby') {
      ui.label('Your hero', { weight: 800 });
      const k = heroPicker((meta.picks || {})[me.id] ?? 0);
      if (k >= 0) client.send('hero', { hero: k });
      const mine = teams[me.id] ?? 0;
      if (ui.button(`Switch to ${TEAM_NAMES[1 - mine]}`)) client.send('team', { team: 1 - mine });
    }
    if (room.phase === 'playing') ui.label('Match in progress.', { color: theme.colors.accent, align: 'center' });
    else if (meta.countdown > 0) ui.label(`Starting in ${Math.ceil(meta.countdown)}…`, { color: theme.colors.focus, align: 'center', size: 20, weight: 800 });
    else ui.label(room.players.length < 2 ? 'Waiting for another player…' : 'Ready up to start.', { dim: true, size: 14, align: 'center' });
    ui.row(me && me.id === meta.host && room.private ? 3 : 2, () => {
      if (me && room.phase === 'lobby' && ui.button(me.ready ? 'Not ready' : 'Ready', { primary: !me.ready })) client.send('ready', { ready: !me.ready });
      if (me && me.id === meta.host && room.private && room.phase === 'lobby' && ui.button('Start')) client.send('start');
      if (ui.button('Leave') || ui.back()) act(async () => { await client.leaveRoom(); screen = 'menu'; });
    });
  });
}

async function refreshRooms() {
  try {
    const lists = await Promise.all(Object.keys(KINDS).map((k) => client.listRooms(k).then((l) => (l || []).map((r) => ({ ...r, kind: r.kind || k })))));
    rooms = lists.flat();
  } catch (e) { statusMsg = e.message; }
}
async function loadLeaderboard() {
  try { const [top, me] = await Promise.all([client.rpc('leaderboard'), client.rpc('profile')]); leaderboard = { top: top || [], me }; } catch (e) { statusMsg = e.message; }
}

function roomsScreen() {
  ui.panel('rooms', { w: 460, title: 'Matches' }, () => {
    if (!rooms.length) ui.label('No public matches right now.', { dim: true });
    for (const r of rooms) {
      if (ui.selectable(`${(KINDS[r.kind] || { label: r.kind }).label} · ${r.players}/${r.max} players · ${r.phase}`, false, { id: r.code, right: 'watch' })) act(async () => { await client.spectate(r.code); screen = 'lobby'; });
    }
    ui.row(2, () => {
      if (ui.button('Refresh')) refreshRooms();
      if (ui.button('Back') || ui.back()) screen = 'menu';
    });
  });
}

function leaderboardScreen() {
  ui.panel('lb', { w: 460, title: 'Leaderboard' }, () => {
    if (!leaderboard) ui.label('Loading…', { dim: true });
    else {
      if (!leaderboard.top.length) ui.label('No rated matches yet.', { dim: true });
      leaderboard.top.forEach((r, i) => ui.selectable(`${i + 1}. ${r.name}`, !!id.account && r.id === id.account.id, { id: r.id, right: `${Math.round(r.rating)} · ${r.wins}/${r.games}` }));
    }
    if (ui.button('Back') || ui.back()) screen = 'menu';
  });
}

function controlsScreen() {
  ui.panel('controls', { w: 600, title: 'How to Play' }, () => {
    ui.label('Push down the lanes with your creeps, destroy the five towers in a lane (each is protected until the one before it falls), then the enemy Heartwood. Last-hit creeps for gold, buy items at your fountain, and level up to 12.', { size: 14, dim: true });
    const rows = [
      ['Move / attack', 'Right-click the ground / an enemy'],
      ['Attack-move / stop', 'A then click · S'],
      ['Abilities', 'Q W E R (then click a target) · Esc / right-click cancels'],
      ['Learn abilities', 'Ctrl+Q/W/E/R or the + buttons (ultimate at 6, 9, 12)'],
      ['Shop', 'B · buy at your fountain · right-click an item to sell'],
      ['Camera', 'Edges / arrows / middle-drag / wheel · Space: hero · Y: lock'],
      ['Scoreboard / menu', 'Hold Tab · F10 or Esc'],
      ['Spectating', '1-6: follow a hero · D: auto camera · V: vision'],
    ];
    for (const [a, k] of rows) ui.selectable(a, false, { id: a, right: k });
    ui.label('Jungle camps (spiders, gnomes, capshrooms) give gold and XP; the Moss Dragons give gold to the whole team.', { size: 13, dim: true });
    if (ui.button('Play the Tutorial', { primary: true })) startTutorial();
    if (ui.button('Back') || ui.back()) screen = client.connected ? 'menu' : 'connecting';
  });
}

function accountScreen() {
  ui.panel('account', { w: 400, title: 'Account' }, () => {
    account.draw(ui);
    ui.separator();
    if (ui.button('Back') || ui.back()) {
      screen = 'menu';
      const acc = id.account;
      if (acc && client.player && (acc.id !== client.player.id || acc.name !== client.player.name)) { client.close(); connect(); }
    }
  });
}

function attractFrame(width, height, dt) {
  if (!attract || (attract.sess.state.over && attract.sess.state.tick > (attract.overAt ||= attract.sess.state.tick + 300))) { if (attract) attract.sess.dispose(); startAttract(); }
  const g = attract, s = g.sess.state;
  // Follow the fight: the hero nearest to an enemy hero.
  let best = null, bd = Infinity;
  for (const a of s.heroes) for (const b of s.heroes) if (a.alive && b.alive && a.team !== b.team) { const d = Math.hypot(a.x - b.x, a.y - b.y); if (d < bd) { bd = d; best = a; } }
  if (best) { g.view.x += (best.x / T - g.view.x) * Math.min(1, dt * 0.5); g.view.z += (best.y / T - g.view.z) * Math.min(1, dt * 0.5); }
  gameFrame(g, width, height, dt, false);
  app.batch.rect(0, 0, width, height, '#04080566');
}

// --- main loop -------------------------------------------------------------------------------------------

/** @type {any} */ (window).__thornwood = {
  client, get G() { return G; }, get attract() { return attract; }, get screen() { return screen; }, startCPU, startTutorial, startSpectate, skirmish, encode, scene, defs: { HEROES },
};

connect();

app.run(({ dt, width, height }) => {
  if (input.pressed('F3')) showDebug = !showDebug;
  if (screen === 'game' && G) {
    gameFrame(G, width, height, dt, true);
    gameOverlay(G);
    if (showDebug) app.batch.text(`fps ${Math.round(1 / Math.max(dt, 1e-3))} ents ${G.sess.state.ents.length} tick ${G.sess.state.tick}`, 10, 10, { size: 12, color: '#9fffd0' });
  } else {
    if (screen === 'game') screen = client.connected ? 'menu' : 'connecting';
    attractFrame(width, height, dt);
    switch (screen) {
      case 'connecting':
        drawTitle(width, height * 0.12);
        ui.panel('connecting', { w: 340 }, () => {
          if (connectError) {
            ui.label('Could not connect', { weight: 800 });
            ui.label(connectError, { dim: true, size: 14 });
            if (ui.button('Retry', { primary: true })) connect();
            if (ui.button('Play vs Bots (offline)')) screen = 'skirmish';
            if (ui.button('Tutorial (offline)')) startTutorial();
            if (ui.button('Watch Bots (offline)')) startSpectate();
          } else ui.label('Connecting…', { align: 'center' });
        });
        break;
      case 'menu': menuScreen(width, height); break;
      case 'skirmish': skirmishScreen(); break;
      case 'lobby': lobbyScreen(); break;
      case 'rooms': roomsScreen(); break;
      case 'leaderboard': leaderboardScreen(); break;
      case 'controls': controlsScreen(); break;
      case 'account': accountScreen(); break;
    }
  }
  if (statusMsg) ui.panel('status', { w: 420, anchor: 'top', background: true, padding: 10 }, () => ui.label(statusMsg, { align: 'center', size: 14 }));
});
