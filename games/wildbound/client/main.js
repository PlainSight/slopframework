// Wildbound client: menus, starter and outfit pick, solo vs the Umbral Four (offline), online
// co-op for up to four tamers over the lockstep relay (bots fill empty
// places inside the sim), watching bots, the 3D view with pixel-art
// billboards, and the interface: party cards, queued moves, bag, Lodge shop
// and storage, captures, minimap and scoreboard.
import {
  createApp, GameClient, identity, AccountWidget, LockstepSession, LocalLockstep, Texture, ChipMusic,
  createTheme, defaultTheme,
} from '../lib/slop/index.js';
import {
  wildboundSim, K_TAMER, K_CRIT, K_TRAINER, K_ACADEMY, TR_MARCH, TR_RETURN, K_BEACON, K_LODGE, R_PARTY, R_LANE, R_WILD, R_GYM, NEUTRAL,
  movesKnown, moveError, moveOf, hostile, isProtected, atLodge, buyError, catchError, catchChance, placings,
} from './sim.js';
import { encode, ORD } from './cmd.js';
import {
  T, MAP, TICK_RATE, TICKS_PER_TURN, TEAM_COLORS, TEAM_NAMES, ELEMENTS, RARITY, SPECIES, ITEMS, GYMS, STARTERS,
  DIFFICULTY, MOVE_LEVELS, MAX_LEVEL, MOVES, xpToNext, matchup, moveTarget, MV, PARTY, CATCH_HP, RIVALS, LOOKS,
} from './defs.js';
import { TEMPLATE_NAMES, PALETTE_COLORS } from './art.js';
import { SONGS } from './music.js';
import { buildMap, C_LANE, C_RIVER, C_BASE, C_TALL, C_CLEARING, B_TREE, B_BUILDING } from './map.js';
import { View, Fog, Scene, EL_RGB, spriteHeight } from './render.js';

const theme = createTheme(defaultTheme, {
  font: '"Trebuchet MS", "Segoe UI", system-ui, sans-serif',
  radius: 8,
  colors: {
    panel: '#14213af0', panelBorder: '#7fc8ff66', primary: '#2f7fd0', primaryHover: '#3f95ea', accent: '#ffd23f',
    focus: '#ffd23f', button: '#22324e', buttonHover: '#2e4266', selection: '#7fc8ff33', title: '#f4f0d8',
  },
});
const app = await createApp({ clearColor: [0.06, 0.1, 0.08], theme });
const { ui, input, audio, gl, r3d } = app;
const id = identity();
const client = new GameClient({ game: 'wildbound' });
const account = new AccountWidget(id);
const scene = new Scene(gl);
r3d.light = { dir: [0.45, -0.85, 0.35], color: [1.0, 0.96, 0.86] };
r3d.ambient = { sky: [0.58, 0.62, 0.68], ground: [0.26, 0.28, 0.2] };
r3d.fog = { color: [0.06, 0.1, 0.08], near: 0, far: 0 };
const atlasTex = /** @type {Texture} */ (scene.atlas.texture);

// --- app state ---------------------------------------------------------------------------------------

/** @type {'connecting'|'menu'|'solo'|'lobby'|'controls'|'account'|'game'} */
let screen = 'connecting';
let connectError = '';
let statusMsg = '';
let busy = false;
let joinCode = '';
const solo = { starter: 0, difficulty: 1, look: 0 };
let showDebug = false;
let G = null;
// Music: roaming, long grass or battle, by what our tamer is doing (M toggles it).
const music = new ChipMusic(audio);
for (const [k, v] of Object.entries(SONGS)) music.add(k, v);
music.enabled = localStorage.getItem('wildbound.music') !== 'off';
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
  hit: () => { const n = performance.now(); if (n - lastSfx < 70) return; lastSfx = n; audio.noise({ duration: 0.04, volume: 0.035, freq: 1500 }); },
  cast: (el) => audio.tone({ freq: 280 + el * 70, duration: 0.16, volume: 0.06, type: 'triangle', slide: 1.7 }),
  boom: () => audio.noise({ duration: 0.4, volume: 0.1, freq: 280 }),
  throwOrb: () => audio.tone({ freq: 500, duration: 0.25, volume: 0.06, type: 'sine', slide: 2.2 }),
  wobble: () => audio.tone({ freq: 330, duration: 0.08, volume: 0.05, type: 'square' }),
  caught: () => [0, 4, 7, 12, 16].forEach((st, i) => audio.tone({ freq: 523 * 2 ** (st / 12), duration: 0.1, delay: i * 0.07, volume: 0.08, type: 'square' })),
  escape: () => [5, 0].forEach((st, i) => audio.tone({ freq: 392 * 2 ** (st / 12), duration: 0.12, delay: i * 0.09, volume: 0.07, type: 'square' })),
  out: () => audio.tone({ freq: 700, duration: 0.12, volume: 0.06, type: 'triangle', slide: 1.5 }),
  recall: () => audio.tone({ freq: 900, duration: 0.14, volume: 0.05, type: 'triangle', slide: 0.5 }),
  buy: () => [0, 5].forEach((st, i) => audio.tone({ freq: 880 * 2 ** (st / 12), duration: 0.07, delay: i * 0.06, volume: 0.06, type: 'triangle' })),
  level: () => [0, 4, 7, 12].forEach((st, i) => audio.tone({ freq: 523 * 2 ** (st / 12), duration: 0.09, delay: i * 0.06, volume: 0.07, type: 'square' })),
  badge: () => [0, 4, 7, 12, 7, 12, 16].forEach((st, i) => audio.tone({ freq: 440 * 2 ** (st / 12), duration: 0.12, delay: i * 0.09, volume: 0.08, type: 'square' })),
  error: () => audio.tone({ freq: 180, duration: 0.15, volume: 0.07, type: 'square' }),
  click: () => audio.tone({ freq: 900, duration: 0.03, volume: 0.04, type: 'square' }),
  faint: () => [7, 3, 0].forEach((st, i) => audio.tone({ freq: 330 * 2 ** (st / 12), duration: 0.2, delay: i * 0.12, volume: 0.07, type: 'triangle' })),
  win: () => [0, 4, 7, 12, 16, 19, 24].forEach((st, i) => audio.tone({ freq: 523 * 2 ** (st / 12), duration: 0.16, delay: i * 0.1, volume: 0.09, type: 'square' })),
  lose: () => [7, 5, 3, 0].forEach((st, i) => audio.tone({ freq: 330 * 2 ** (st / 12), duration: 0.3, delay: i * 0.2, volume: 0.08, type: 'triangle' })),
  tower: () => audio.tone({ freq: 110, duration: 0.5, volume: 0.1, type: 'sawtooth', slide: 0.5 }),
};

// --- game setup ----------------------------------------------------------------------------------------

function newGame(kind, sess, slot, names) {
  const s = sess.state;
  const P = slot >= 0 ? s.players[slot] : null;
  const g = {
    kind, sess, slot, names, team: 0, tamer: P ? P.tamer : 0,
    view: new View(), fog: new Fog(),
    sel: [0],                 // selected party members (indices); the first is "primary"
    hover: 0, inspect: 0, aim: null,
    msgs: [], markers: [], shop: false, menu: false, lock: false, pan: null,
    ended: false, reported: false, result: null, seenOver: false, fogAt: -1, minimap: null,
    follow: 0, director: slot < 0, catching: new Map(),
  };
  const me = tamerOf(g);
  if (me) { g.view.x = me.x / T; g.view.z = me.y / T; }
  sess.on('tick', () => onTick(g));
  return g;
}

const tamerOf = (g) => (g.slot >= 0 ? g.sess.state.byId.get(g.tamer) : null);
const isOffline = (g) => g.kind === 'solo' || g.kind === 'spectate';
const viewerTeam = (g) => (g.slot >= 0 ? 0 : -1);
const party = (s, tm) => (tm ? tm.party.map((pid) => s.byId.get(pid)) : []);
const primary = (g) => { const tm = tamerOf(g); return tm ? g.sess.state.byId.get(tm.party[g.sel[0]]) : null; };
const selMask = (g) => g.sel.reduce((m, i) => m | (1 << i), 0);

function tamerName(g, tm) {
  if (tm.ctrl >= 0 && g.names[tm.ctrl]) return g.names[tm.ctrl];
  if (tm.team === 1) return RIVALS[tm.k].name;
  const P = g.sess.state.players.find((p) => p && p.tamer === tm.id);
  if (P && g.names[P.slot]) return `${g.names[P.slot]} (bot)`;
  return ['Ranger Ada', 'Ranger Bo', 'Ranger Cy', 'Ranger Di'][tm.k];
}
function critName(e) { return SPECIES[e.species].name; }

function startSolo() {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const me = id.account ? id.account.name : 'You';
  const slots = [{ slot: 0, id: 'me', name: me }];
  const params = { seed, starters: [STARTERS[solo.starter]], looks: [solo.look], difficulty: solo.difficulty };
  const sess = new LocalLockstep(wildboundSim, { params, slots, slot: 0, tickRate: TICK_RATE, ticksPerTurn: TICKS_PER_TURN });
  endGame();
  G = newGame('solo', sess, 0, [me]);
  pushMsg(`${RIVALS[0].name} of the Umbral Four challenges you! Catch critters in the long grass, then break their Beacon.`, '#ffe680');
  screen = 'game';
}

function startSpectate() {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const slots = [{ slot: 0, id: 'p0', name: 'Bot' }];
  const sess = new LocalLockstep(wildboundSim, { params: { seed, starters: [-1], difficulty: 1, size: 4 }, slots, slot: -1, tickRate: TICK_RATE, ticksPerTurn: TICKS_PER_TURN });
  for (const t of sess.state.tamers) t.ctrl = -1;
  endGame();
  G = newGame('spectate', sess, -1, []);
  G.view.x = 48; G.view.z = 48; G.view.zoom = 11;
  screen = 'game';
}

function startOnline(start) {
  endGame();
  const sess = new LockstepSession(client, wildboundSim, start, { ticksPerTurn: TICKS_PER_TURN });
  G = newGame(start.slot < 0 ? 'watch' : 'online', sess, start.slot, start.slots.map((s) => s.name));
  sess.on('desync', () => pushMsg('Desync detected — this match may not count.', '#ff8a5c'));
  sess.on('end', (res) => { if (G && G.sess === sess) G.result = res; });
  screen = 'game';
}

function endGame() {
  if (!G) return;
  G.sess.dispose();
  G = null;
  scene.ghosts = []; scene.fx = []; scene.texts = []; scene.anim.clear();
}

function startAttract() {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const slots = [{ slot: 0, id: 'p0', name: 'Bot' }];
  const sess = new LocalLockstep(wildboundSim, { params: { seed, starters: [-1], difficulty: 1, size: 4 }, slots, slot: -1, tickRate: TICK_RATE, ticksPerTurn: TICKS_PER_TURN });
  for (const t of sess.state.tamers) t.ctrl = -1;
  sess.speed = 2;
  attract = newGame('attract', sess, -1, []);
  attract.view.zoom = 7;
}

// --- per tick ------------------------------------------------------------------------------------------

function onTick(g) {
  const s = g.sess.state;
  if (g.sess.catchingUp) return;
  if (g === G || g === attract) scene.events(s, s.events, g.fog, app.time);
  if (g.kind === 'attract') return;
  const me = tamerOf(g);
  const mine = (ownerId) => me && ownerId === me.id;
  const ally = (team) => team === 0;
  for (const ev of s.events) {
    switch (ev.k) {
      case 'cast': { const c = s.byId.get(ev.id); if (c && onScreen(g, c.x, c.y)) sfx.cast(c.el); break; }
      case 'boom': if (onScreen(g, ev.x, ev.y)) sfx.boom(); break;
      case 'dmg': if (me && mine(s.byId.get(ev.id)?.owner)) sfx.hit(); break;
      case 'throwOrb': if (mine(ev.owner)) sfx.throwOrb(); break;
      case 'capture': if (mine(ev.owner)) { g.catching.set(ev.id, { chance: ev.chance, t: app.time }); sfx.wobble(); } break;
      case 'bounce': if (mine(ev.owner)) { pushMsg('Too strong! Weaken it below 40% health first.', '#ff9a6a'); sfx.error(); } break;
      case 'miss': if (mine(ev.owner)) pushMsg('The orb missed.', '#cccccc'); break;
      case 'caught': {
        g.catching.delete(ev.id);
        const tm = s.byId.get(ev.owner);
        if (mine(ev.owner)) {
          sfx.caught();
          const stored = tm && !tm.party.includes(ev.id);
          pushMsg(`Gotcha! ${SPECIES[ev.species].name} was caught!${stored ? ' (sent to Lodge storage)' : ''}`, '#8affb0');
        } else if (tm) pushMsg(`${tamerName(g, tm)} caught a ${SPECIES[ev.species].name}`, ally(ev.team) ? '#a8d8ff' : '#ffb0a0');
        break;
      }
      case 'escape': g.catching.delete(ev.id); if (mine(ev.owner)) { sfx.escape(); pushMsg('Oh no! It broke free!', '#ffb06a'); } break;
      case 'out': if (mine(ev.owner)) sfx.out(); break;
      case 'recall': if (mine(ev.owner)) sfx.recall(); break;
      case 'buy': if (mine(ev.owner)) sfx.buy(); break;
      case 'faint': if (mine(ev.owner)) { sfx.faint(); const c = s.byId.get(ev.id); pushMsg(`${c ? critName(c) : 'Your critter'} fainted!`, '#ff8a8a'); } break;
      case 'wake': if (mine(ev.owner)) { const c = s.byId.get(ev.id); pushMsg(`${c ? critName(c) : 'Your critter'} is ready again.`, '#a8ffb8'); } break;
      case 'level': if (mine(ev.owner)) { sfx.level(); const c = s.byId.get(ev.id); if (c) pushMsg(`${critName(c)} grew to level ${ev.level}!`, '#c9a8ff'); } break;
      case 'learn': if (mine(ev.owner)) { const c = s.byId.get(ev.id); if (c) pushMsg(`${critName(c)} learned ${moveOf(c, ev.slot).name}! (${'QWER'[ev.slot]})`, '#ffe680'); } break;
      case 'down': {
        const tm = s.byId.get(ev.id);
        if (!tm) break;
        if (me && tm.id === me.id) { pushMsg('You were knocked down! Back at the Lodge soon.', '#ff6b6b'); sfx.lose(); }
        else pushMsg(`${tamerName(g, tm)} was knocked down`, ally(tm.team) ? '#ff9a9a' : '#9affb0');
        break;
      }
      case 'overtime': pushMsg('Overtime! The base Lodges stop guarding, and the Beacons crack more easily.', '#ffd23f'); sfx.tower(); break;
      case 'tower': pushMsg(ev.team === 0 ? `Our ${['west', 'south'][ev.lane]} academy has fallen! Its trainers move to the next one.` : `Umbral ${['west', 'south'][ev.lane]} academy destroyed!`, ev.team === 0 ? '#ff8a8a' : '#8affb0'); sfx.tower(); break;
      case 'badge': {
        const name = GYMS[ev.badge].badge;
        if (ev.team === 0) { pushMsg(`The ${name} is ours! ${GYMS[ev.badge].tip}`, '#ffd23f'); sfx.badge(); }
        else pushMsg(`The Umbral Four won the ${name}.`, '#ffb0a0');
        break;
      }
      case 'gymOpen': if (s.tick > 20) pushMsg(`${GYMS[buildMap().gyms[ev.gym].gym].name} is taking challengers again.`, '#e0d0a0'); break;
      case 'legend': pushMsg('A legendary critter has appeared at the shrine!', '#ffc93d'); sfx.badge(); break;
      case 'left': { const tm = s.byId.get(ev.id); pushMsg(`${tm ? tamerName(g, tm) : 'A player'} left — a bot takes over`, '#cccccc'); break; }
    }
  }
}

function pushMsg(text, color = '#ffffff') {
  if (!G) return;
  G.msgs.push({ text, color, t: app.time });
  if (G.msgs.length > 5) G.msgs.shift();
}
const onScreen = (g, x, y) => { const [sx, sy] = g.view.screenAt(x / T, 0, y / T); return sx > -40 && sy > -40 && sx < g.view.w + 40 && sy < g.view.h + 40; };
function send(g, data) {
  if (g.slot < 0 || g.disconnected || g.sess.paused || g.sess.state.over) return;
  g.sess.send(data);
}
function fail(msg) { pushMsg(msg, '#ff6b6b'); sfx.error(); }

/** Is this entity drawn for the viewer? */
function shown(g, e) {
  if (!e.alive || !e.on) return false;
  if (e.kind >= K_ACADEMY) return true;
  return g.fog.team < 0 || e.team === g.fog.team || g.fog.sees(e.x, e.y);
}

/** The unit under the screen point (by its sprite), or null. */
function pick(g, px, py, filter) {
  const s = g.sess.state, v = g.view, a = g.sess.alpha;
  const ppt = v.h / (2 * v.zoom);
  let best = null, bd = Infinity;
  for (const e of s.ents) {
    if (!shown(g, e) || e.kind === K_LODGE) continue;
    if (filter && !filter(e)) continue;
    const x = (e.px + (e.x - e.px) * a) / T, z = (e.py + (e.y - e.py) * a) / T;
    const hgt = spriteHeight(scene, e);
    const [sx, sy] = v.screen(x, scene.gy(x, z) + hgt * 0.5, z);
    const rx = ppt * Math.max(0.45, (e.radius / T) * 1.3), ry = Math.max(rx, ppt * hgt * 0.55);
    const dx = (px - sx) / rx, dy = (py - sy) / ry, d = dx * dx + dy * dy;
    if (d < 1 && d < bd) { bd = d; best = e; }
  }
  return best;
}
const attackable = (s, e) => (o) => hostile(e, o) && o.kind !== K_LODGE && !((o.kind === K_ACADEMY || o.kind === K_BEACON) && isProtected(s, o));

function centerOnMe(g) {
  const me = tamerOf(g);
  if (me && me.on) { g.view.x = me.x / T; g.view.z = me.y / T; }
}

// --- input -------------------------------------------------------------------------------------------

const MOVE_KEYS = ['KeyQ', 'KeyW', 'KeyE', 'KeyR'];
const BAG_KEYS = ['Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9'];
const SPEEDS = [1, 2, 4, 8];

function gameInput(g, dt, hud) {
  const v = g.view, p = input.pointer, s = g.sess.state;
  const shift = input.isDown('ShiftLeft') || input.isDown('ShiftRight');
  const me = tamerOf(g);
  // Camera.
  const speed = 900 * dt, x0 = v.x, z0 = v.z;
  if (input.isDown('ArrowLeft')) v.pan(-speed, 0);
  if (input.isDown('ArrowRight')) v.pan(speed, 0);
  if (input.isDown('ArrowUp')) v.pan(0, -speed);
  if (input.isDown('ArrowDown')) v.pan(0, speed);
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
  if (g.slot < 0) spectatorInput(g, panned);
  else {
    if (input.pressed('KeyY')) { g.lock = !g.lock; pushMsg(g.lock ? 'Camera locked to you (Y)' : 'Camera unlocked (Y)', '#cccccc'); }
    if (input.isDown('Space') || g.lock) centerOnMe(g);
  }
  v.clamp();
  if (input.pressed('KeyB')) g.shop = !g.shop;
  if (input.pressed('Escape')) {
    if (g.aim) g.aim = null;
    else if (g.shop) g.shop = false;
    else g.menu = !g.menu;
  }
  if (input.pressed('F10')) g.menu = !g.menu;
  const overHud = hud.hit(p.x, p.y);
  g.hover = overHud ? 0 : (pick(g, p.x, p.y)?.id ?? 0);
  if (!me) {
    if (input.pressed('Mouse0') && !overHud) g.inspect = g.hover;
    return;
  }

  // Party selection: 1-3 select, Shift adds, ` selects everyone.
  for (let i = 0; i < PARTY; i++) if (input.pressed(`Digit${i + 1}`) && i < me.party.length) selectMember(g, i, shift);
  if (input.pressed('Backquote')) g.sel = me.party.map((_, i) => i);
  // Moves of the primary critter, queued (up to three).
  for (let i = 0; i < 4; i++) if (input.pressed(MOVE_KEYS[i])) beginMove(g, me, i, p.x, p.y);
  if (input.pressed('KeyF')) toggleOut(g, me, [g.sel[0]]);
  if (input.pressed('KeyG')) toggleOut(g, me, g.sel);
  if (input.pressed('KeyT')) { const c = primary(g); if (c) { send(g, encode.auto(g.sel[0], !c.auto)); pushMsg(`${critName(c)}: auto moves ${c.auto ? 'off' : 'on'} (T)`, '#cccccc'); } }
  if (input.pressed('KeyH')) { send(g, encode.order(selMask(g), ORD.FOLLOW)); pushMsg('Heel! Following you.', '#cccccc'); }
  if (input.pressed('KeyA')) g.aim = { kind: 'order' };
  if (input.pressed('KeyS')) { send(g, encode.stop()); g.aim = null; }
  for (let i = 0; i < BAG_KEYS.length; i++) if (input.pressed(BAG_KEYS[i])) useBag(g, me, i, p.x, p.y);

  if (overHud) return;
  const gp = v.ground(p.x, p.y);
  if (!gp) return;
  const wx = gp[0] * T, wy = gp[1] * T;
  if (input.pressed('Mouse0')) {
    if (g.aim) { finishAim(g, me, p.x, p.y, wx, wy); return; }
    const t = pick(g, p.x, p.y);
    if (t && t.kind === K_CRIT && t.owner === me.id) selectMember(g, me.party.indexOf(t.id), shift);
    else g.inspect = t ? t.id : 0;
  }
  if (input.pressed('Mouse2')) {
    if (g.aim) { g.aim = null; return; }
    const t = pick(g, p.x, p.y, attackable(s, me));
    if (t) {
      const out = g.sel.filter((i) => s.byId.get(me.party[i])?.on);
      if (!out.length) { fail('Send a critter out first (F)'); return; }
      send(g, encode.order(selMask(g), ORD.ATTACK, t.id));
      g.markers.push({ x: t.x, y: t.y, t: app.time, c: [1, 0.3, 0.3] });
    } else {
      send(g, encode.move(wx, wy));
      g.markers.push({ x: wx, y: wy, t: app.time, c: [0.5, 1, 0.5] });
    }
  }
}

function selectMember(g, i, add) {
  if (i < 0) return;
  if (add) {
    if (g.sel.includes(i)) { if (g.sel.length > 1) g.sel = g.sel.filter((k) => k !== i); }
    else g.sel = [...g.sel, i];
  } else if (g.sel.length === 1 && g.sel[0] === i && app.time - (g.lastSel || 0) < 0.35) {
    const c = primary(g);
    if (c && c.on) { g.view.x = c.x / T; g.view.z = c.y / T; }
  } else g.sel = [i];
  g.lastSel = app.time;
  sfx.click();
}

/** Send selected critters out at the cursor, or call them back if they are out. */
function toggleOut(g, me, members) {
  const s = g.sess.state, p = input.pointer;
  const gp = g.view.ground(p.x, p.y) || [me.x / T, me.y / T];
  members.forEach((i, k) => {
    const c = s.byId.get(me.party[i]);
    if (!c) return;
    if (c.on) { send(g, encode.recall(i)); return; }
    if (c.hp <= 0) { fail(`${critName(c)} has fainted — use a Revive or wait.`); return; }
    if (!me.on) { fail('You are down'); return; }
    const off = (k - (members.length - 1) / 2) * 1.2;
    send(g, encode.throwOut(i, (gp[0] + off) * T, (gp[1] - off) * T));
  });
}

function beginMove(g, me, slot, px, py) {
  const s = g.sess.state, c = primary(g);
  if (!c) return;
  if (slot >= movesKnown(c)) { fail(`${critName(c)} learns this move at level ${MOVE_LEVELS[slot]}`); return; }
  if (!c.on) { fail(`${critName(c)} is in its orb — press F to send it out`); return; }
  const mv = moveOf(c, slot), need = moveTarget(mv);
  if (need === 'none') { send(g, encode.cast(g.sel[0], slot)); return; }
  const t = pick(g, px, py, attackable(s, c));
  if (need === 'unit' && t) { send(g, encode.cast(g.sel[0], slot, t.id)); g.markers.push({ x: t.x, y: t.y, t: app.time, c: EL_RGB[mv.el] }); return; }
  g.aim = { kind: 'move', member: g.sel[0], slot };
}

function useBag(g, me, slot, px, py) {
  const s = g.sess.state, b = me.bag[slot];
  if (!b) return;
  const I = ITEMS[b.it];
  if (I.kind === 'held') { pushMsg(`${I.name} works while carried.`, '#cccccc'); return; }
  if (I.kind === 'orb') {
    const t = pick(g, px, py, (e) => e.kind === K_CRIT && e.role === R_WILD);
    if (t) { throwOrb(g, me, slot, t); return; }
    g.aim = { kind: 'orb', bag: slot };
    return;
  }
  const members = party(s, me);
  let i = g.sel[0];
  if (I.kind === 'revive' && !(members[i] && members[i].hp <= 0)) i = members.findIndex((c) => c.hp <= 0);
  if (I.kind === 'potion' && !(members[i] && members[i].hp > 0 && members[i].hp < members[i].maxhp)) i = members.findIndex((c) => c.hp > 0 && c.hp < c.maxhp);
  if (i < 0 || !members[i]) { fail(I.kind === 'revive' ? 'Nobody has fainted' : 'Your party is at full health'); return; }
  send(g, encode.use(slot, i));
}
function throwOrb(g, me, slot, t) {
  const err = catchError(g.sess.state, me, t);
  if (err) { fail(err); return; }
  send(g, encode.use(slot, t.id));
}

function finishAim(g, me, px, py, wx, wy) {
  const s = g.sess.state, aim = g.aim;
  g.aim = null;
  if (aim.kind === 'orb') {
    const t = pick(g, px, py, (e) => e.kind === K_CRIT && e.role === R_WILD);
    if (!t) { fail('Throw it at a wild critter'); g.aim = aim; return; }
    throwOrb(g, me, aim.bag, t);
    return;
  }
  if (aim.kind === 'order') {
    const t = pick(g, px, py, attackable(s, me));
    send(g, t ? encode.order(selMask(g), ORD.ATTACK, t.id) : encode.order(selMask(g), ORD.MOVE, { x: wx, y: wy }));
    g.markers.push({ x: wx, y: wy, t: app.time, c: t ? [1, 0.3, 0.3] : [1, 0.9, 0.3] });
    return;
  }
  const c = s.byId.get(me.party[aim.member]);
  if (!c) return;
  const mv = moveOf(c, aim.slot), need = moveTarget(mv);
  const t = pick(g, px, py, attackable(s, c));
  if (need === 'unit') {
    if (!t) { fail('Target an enemy'); g.aim = aim; return; }
    send(g, encode.cast(aim.member, aim.slot, t.id));
  } else send(g, encode.cast(aim.member, aim.slot, t && mv.kind !== MV.LINE ? t.id : { x: t ? t.x : wx, y: t ? t.y : wy }));
  g.markers.push({ x: wx, y: wy, t: app.time, c: EL_RGB[mv.el] });
}

function spectatorInput(g, panned) {
  const s = g.sess.state;
  if (panned) { g.follow = 0; g.director = false; }
  for (let i = 0; i < 8; i++) if (input.pressed(`Digit${i + 1}`)) { const t = s.tamers[i]; if (!t) continue; g.follow = g.follow === t.id ? 0 : t.id; g.director = false; }
  if (input.pressed('KeyF')) { g.follow = 0; g.director = false; }
  if (input.pressed('KeyD')) { g.director = !g.director; if (g.director) g.follow = 0; }
  if (g.kind === 'spectate') {
    if (input.pressed('KeyP')) g.sess.paused = !g.sess.paused;
    const i = SPEEDS.indexOf(g.sess.speed);
    if (input.pressed('Equal') || input.pressed('NumpadAdd')) g.sess.speed = SPEEDS[Math.min(SPEEDS.length - 1, i + 1)];
    if (input.pressed('Minus') || input.pressed('NumpadSubtract')) g.sess.speed = SPEEDS[Math.max(0, i - 1)];
  }
}
function spectatorCamera(g, dt) {
  const s = g.sess.state, v = g.view;
  let tx = null, tz = null;
  const f = g.follow && s.byId.get(g.follow);
  if (f) { tx = f.x / T; tz = f.y / T; }
  else if (g.director) {
    let best = null, bd = Infinity;
    for (const a of s.tamers) for (const b of s.tamers) if (a.on && b.on && a.team !== b.team) { const d = Math.hypot(a.x - b.x, a.y - b.y); if (d < bd) { bd = d; best = [(a.x + b.x) / 2, (a.y + b.y) / 2]; } }
    if (best) { tx = best[0] / T; tz = best[1] / T; }
  }
  if (tx === null) return;
  const k = f ? Math.min(1, dt * 6) : Math.min(1, dt * 0.8);
  v.x += (tx - v.x) * k; v.z += (tz - v.z) * k;
}

// --- HUD helpers ---------------------------------------------------------------------------------------

const fmtTime = (ticks) => { const sec = Math.floor(ticks / TICK_RATE); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
const KEYS = ['Q', 'W', 'E', 'R'];

/** Draw an atlas sprite into a box at an integer scale where possible. */
function sprite(b, name, x, y, w, h, o = {}) {
  const f = scene.frames[name];
  if (!f) return;
  let k = Math.min(w / f.w, h / f.h);
  if (k >= 1) k = Math.floor(k);
  const dw = f.w * k, dh = f.h * k;
  b.image(atlasTex, Math.round(x + (w - dw) / 2), Math.round(y + (h - dh) / 2), dw, dh, {
    sx: f.u0 * atlasTex.width, sy: f.v0 * atlasTex.height, sw: f.w, sh: f.h, flipX: o.flip, color: o.color,
  });
}
function elChip(b, el, x, y, small = false) {
  const E = ELEMENTS[el], w = small ? 40 : 50, h = small ? 14 : 16;
  b.rect(x, y, w, h, E.color, h / 2);
  b.text(E.name.toUpperCase(), x + w / 2, y + (small ? 1 : 2), { size: small ? 9 : 10, weight: 900, align: 'center', color: '#1a1a24' });
  return w;
}
function bar(b, x, y, w, h, f, col, bg = '#00000099') {
  b.rect(x, y, w, h, bg, h / 2);
  if (f > 0) b.rect(x, y, Math.max(h, w * Math.min(1, f)), h, col, h / 2);
}
const hpCol = (f) => (f > 0.5 ? '#4fd35f' : f > 0.2 ? '#f2c84a' : '#e84f4f');
function tooltip(b, title, lines, x, bottom, w) {
  const h = 30 + lines.length * 18, y = bottom - h;
  b.rect(x, y, w, h, '#0e1830f4', 6);
  b.rectOutline(x, y, w, h, '#7fc8ff66', 1, 6);
  b.text(title, x + 10, y + 7, { size: 14, weight: 800, color: '#f4f0d8' });
  lines.forEach((l, i) => b.text(l, x + 10, y + 28 + i * 18, { size: 12, color: l.startsWith('!') ? '#ffb06a' : '#c8d4e8', maxWidth: w - 20 }));
}
/** Matchup words for an element against a defender element. */
function effWord(a, d) { const m = matchup(a, d); return m > 100 ? 'super effective' : m < 100 ? 'not very effective' : ''; }

function moveLines(mv) {
  const out = [`${ELEMENTS[mv.el].name} · ${mv.kind}${mv.pow ? ` · power ${mv.pow}` : ''} · ${mv.cd}s`];
  const fx = [];
  if (mv.burn) fx.push('burns'); if (mv.slow) fx.push(`slows ${mv.slow[0]}%`); if (mv.stun) fx.push(`stuns ${mv.stun}s`);
  if (mv.knock) fx.push('knocks back'); if (mv.pull) fx.push('pulls in'); if (mv.drain) fx.push(`drains ${mv.drain}%`);
  if (mv.weaken) fx.push(`weakens defence ${mv.weaken[0]}%`); if (mv.pierce) fx.push('passes through');
  if (mv.heal) fx.push(`heals ${mv.heal}%${mv.radius ? ' around it' : ''}`); if (mv.buff) fx.push(`+${mv.buff.atk || mv.buff.spd}% ${mv.buff.atk ? 'attack' : 'speed'} for ${mv.buff.dur}s`);
  if (mv.kind === MV.SHIELD) fx.push(`shield ${mv.shield}% health`);
  if (fx.length) out.push(fx.join(', '));
  return out;
}

// --- HUD ---------------------------------------------------------------------------------------------

function drawHUD(g, width, height) {
  const b = app.batch, s = g.sess.state, p = input.pointer, me = tamerOf(g);
  const rects = [];
  const hit = (x, y, w, h) => { rects.push({ x, y, w, h }); return p.x >= x && p.x < x + w && p.y >= y && p.y < y + h; };
  // Top bar: time, team scores and badges.
  const tw = 520, tx = width / 2 - tw / 2;
  b.rect(tx, 0, tw, 50, '#0e1830dd', 8);
  hit(tx, 0, tw, 50);
  b.text(fmtTime(s.tick), width / 2, 6, { size: 17, weight: 800, align: 'center', color: '#f4f0d8' });
  b.text(`${DIFFICULTY[s.diff].name}`, width / 2, 28, { size: 11, align: 'center', color: '#8fa0c0' });
  for (const t of [0, 1]) {
    const T0 = s.teams[t], dir = t === 0 ? -1 : 1, cx = width / 2 + dir * 70;
    const towers = s.ents.filter((e) => e.kind === K_ACADEMY && e.team === t && e.alive).length;
    b.text(TEAM_NAMES[t], cx, 5, { size: 13, weight: 800, align: t === 0 ? 'right' : 'left', color: TEAM_COLORS[t] });
    b.text(`${T0.kos} KO · ${towers}/4 academies · ${T0.catches} caught`, cx, 24, { size: 11, align: t === 0 ? 'right' : 'left', color: '#c8d4e8' });
    for (let i = 0; i < 4; i++) {
      const bx = t === 0 ? tx + 8 + i * 22 : tx + tw - 26 - (3 - i) * 22;
      const got = T0.badges[i];
      b.rect(bx - 1, 13, 20, 20, '#00000066', 4);
      sprite(b, 'b' + i, bx + 1, 15, 16, 16, { color: got ? '#ffffff' : '#ffffff26' });
      if (hit(bx - 1, 13, 20, 20)) tooltip(b, `${GYMS[i].badge}${got ? '' : ' (not won)'}`, [GYMS[i].name, GYMS[i].tip], Math.min(width - 270, bx), 120, 260);
    }
  }
  // Minimap.
  const mm = Math.min(200, Math.round(height * 0.26)), mx = 10, my = height - mm - 10;
  drawMinimap(g, b, mx, my, mm);
  if (hit(mx, my, mm, mm)) {
    const wx = ((p.x - mx) / mm) * MAP, wy = ((p.y - my) / mm) * MAP;
    if (input.isDown('Mouse0') && !g.aim) { g.view.x = wx; g.view.z = wy; if (g.slot < 0) { g.follow = 0; g.director = false; } }
    if (input.pressed('Mouse2') && me) send(g, encode.move(wx * T, wy * T));
  }
  if (me) {
    drawParty(g, b, me, width, height, hit);
    drawBag(g, b, me, width, height, hit);
    if (g.shop) drawShop(g, b, me, width, hit);
    if (atLodge(s, me) && me.storage.length) drawStorage(g, b, me, width, height, hit);
    if (!me.on) {
      const left = Math.ceil((me.respawnAt - s.tick) / TICK_RATE);
      b.rect(width / 2 - 170, 96, 340, 40, '#2a0e14dd', 8);
      b.text(`Knocked down — back in ${left}s`, width / 2, 106, { size: 17, weight: 800, align: 'center', color: '#ff9a9a' });
    } else if (atLodge(s, me) && !g.shop) {
      b.rect(width / 2 - 150, 58, 300, 26, '#0e1830dd', 6);
      b.text('At a Lodge: B to shop · critters rest here', width / 2, 63, { size: 13, weight: 700, align: 'center', color: '#a8ffb8' });
    }
  }
  if (g.slot < 0) drawSpectatorBar(g, b, hit);
  drawInspect(g, b, width, height, mx + mm + 12, hit);
  // Messages.
  g.msgs = g.msgs.filter((m) => app.time - m.t < 6);
  g.msgs.forEach((m, i) => b.text(m.text, width / 2, 92 + i * 22 + (me && !me.on ? 50 : 0), { size: 16, weight: 800, align: 'center', color: m.color }));
  if (input.isDown('Tab')) drawScoreboard(g, b, width, height);
  return { hit: (x, y) => rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) };
}

function drawParty(g, b, me, width, height, hit) {
  const s = g.sess.state, p = input.pointer, members = party(s, me);
  const cw = 188, ch = 92, gap = 8, n = PARTY, totalW = n * cw + (n - 1) * gap;
  const x0 = Math.max(220, width / 2 - totalW / 2 - 90), y0 = height - ch - 10;
  g.sel = g.sel.filter((i) => i < members.length);
  if (!g.sel.length) g.sel = [0];
  let tip = null;
  for (let i = 0; i < n; i++) {
    const x = x0 + i * (cw + gap), y = y0, c = members[i];
    const selected = g.sel.includes(i), prim = g.sel[0] === i;
    b.rect(x, y, cw, ch, selected ? '#1c2c4cf2' : '#0e1830ee', 8);
    b.rectOutline(x, y, cw, ch, prim ? '#ffd23f' : selected ? '#ffd23f88' : '#7fc8ff44', prim ? 2 : 1, 8);
    const over = hit(x, y, cw, ch);
    b.text(String(i + 1), x + 6, y + 4, { size: 11, weight: 900, color: '#ffd23f' });
    if (!c) { b.text('Empty — catch a critter!', x + cw / 2, y + ch / 2 - 8, { size: 12, align: 'center', color: '#6a7a98' }); continue; }
    const fainted = c.hp <= 0;
    b.rect(x + 8, y + 18, 60, 60, '#00000044', 6);
    sprite(b, 'c' + c.species, x + 8, y + 18, 60, 60, { color: fainted ? '#555566' : c.on ? '#ffffff' : '#b8c0d0', flip: true });
    b.text(critName(c), x + 74, y + 5, { size: 13, weight: 800, color: RARITY[c.rarity].color, maxWidth: cw - 82 });
    b.rect(x + 8, y + 64, 34, 14, '#000000aa', 4);
    b.text(`Lv ${c.level}`, x + 25, y + 64, { size: 11, weight: 800, align: 'center', color: '#f4f0d8' });
    elChip(b, c.el, x + 74, y + 23, true);
    const st = fainted ? `fainted ${Math.max(0, Math.ceil((c.faintUntil - s.tick) / TICK_RATE))}s` : c.on ? (c.auto ? 'out · auto' : 'out · manual') : 'in orb';
    b.text(st, x + 120, y + 24, { size: 10, weight: 700, color: fainted ? '#ff8a8a' : c.on ? '#a8ffb8' : '#a8b8d8' });
    const hf = c.hp / c.maxhp;
    bar(b, x + 74, y + 42, cw - 82, 9, hf, hpCol(hf));
    b.text(`${c.hp}/${c.maxhp}`, x + 74 + (cw - 82) / 2, y + 41, { size: 9, weight: 800, align: 'center', color: '#ffffff' });
    const xf = c.level >= MAX_LEVEL ? 1 : c.xp / xpToNext(c.level);
    bar(b, x + 74, y + 54, cw - 82, 4, xf, '#7fb8ff');
    // Move cooldown pips.
    const known = movesKnown(c);
    for (let k = 0; k < 4; k++) {
      const mx = x + 74 + k * 27, my = y + 63;
      const ready = k < known && s.tick >= c.mcd[k];
      b.rect(mx, my, 24, 10, k >= known ? '#222a3a' : ready ? ELEMENTS[moveOf(c, k).el].color : '#3a4258', 3);
    }
    if (c.queue.length) b.text(`queued ${c.queue.length}`, x + cw - 8, y + 76, { size: 10, align: 'right', color: '#ffe680' });
    // Out/recall and auto buttons.
    const bx = x + 74, by = y + 76;
    const btn = (lx, w, label, on) => {
      const ov = hit(lx, by, w, 14);
      b.rect(lx, by, w, 14, on ? '#2f7fd0' : ov ? '#2e4266' : '#22324e', 4);
      b.text(label, lx + w / 2, by + 1, { size: 10, weight: 800, align: 'center', color: '#f4f0d8' });
      return ov && input.pressed('Mouse0');
    };
    if (btn(bx, 50, c.on ? 'Recall' : 'Send', false)) { g.sel = [i]; toggleOut(g, me, [i]); }
    if (btn(bx + 54, 40, 'Auto', c.auto)) send(g, encode.auto(i, !c.auto));
    if (over) {
      if (input.pressed('Mouse0') && p.y < by) selectMember(g, i, input.isDown('ShiftLeft') || input.isDown('ShiftRight'));
      tip = { c, x };
    }
  }
  // Move bar for the primary critter.
  const c = members[g.sel[0]];
  if (c) {
    const bw = 128, bh = 46, mx0 = x0, my0 = y0 - bh - 10;
    const known = movesKnown(c);
    for (let k = 0; k < 4; k++) {
      const x = mx0 + k * (bw + 8), y = my0, mv = moveOf(c, k), have = k < known;
      const col = ELEMENTS[mv.el].color;
      b.rect(x, y, bw, bh, have ? '#14213af0' : '#0e1424e0', 8);
      b.rect(x, y, 6, bh, have ? col : '#333a48', 3);
      b.rectOutline(x, y, bw, bh, g.aim && g.aim.kind === 'move' && g.aim.slot === k ? '#ffd23f' : '#7fc8ff44', g.aim && g.aim.slot === k ? 2 : 1, 8);
      b.text(KEYS[k], x + 14, y + 5, { size: 13, weight: 900, color: '#ffd23f' });
      b.text(have ? mv.name : `Lv ${MOVE_LEVELS[k]}`, x + 30, y + 5, { size: 13, weight: 800, color: have ? '#f4f0d8' : '#5a6a88', maxWidth: bw - 36 });
      if (have) b.text(`${ELEMENTS[mv.el].name} · ${mv.kind}`, x + 30, y + 25, { size: 10, color: col });
      const cd = c.mcd[k] - s.tick;
      if (have && cd > 0) {
        const f = cd / mv.cdT;
        b.rect(x, y + bh * (1 - f), bw, bh * f, '#00000088', 6);
        b.text(String(Math.ceil(cd / TICK_RATE)), x + bw - 10, y + 14, { size: 16, weight: 900, align: 'right', color: '#ffffff' });
      }
      const q = c.queue.filter((qq) => qq.slot === k).length;
      if (q) b.text('•'.repeat(q), x + bw - 8, y + 30, { size: 12, weight: 900, align: 'right', color: '#ffe680' });
      if (hit(x, y, bw, bh)) {
        const t = g.inspect && g.sess.state.byId.get(g.inspect);
        const lines = have ? moveLines(mv) : [`Learned at level ${MOVE_LEVELS[k]}`, ...moveLines(mv)];
        if (t && t.kind === K_CRIT && mv.pow) { const w = effWord(mv.el, t.el); if (w) lines.push(`!${w} against ${critName(t)}`); }
        tooltip(b, mv.name, lines, x, y - 6, 280);
        if (input.pressed('Mouse0') && have) beginMove(g, tamerOf(g), k, -1, -1);
      }
    }
    b.text(`${critName(c)} · click a move or press Q/W/E/R, then a target · queues up to 3`, mx0, my0 - 18, { size: 11, color: '#8fa0c0' });
  }
  if (tip && !tip.c.on && tip.c.hp > 0) tooltip(b, critName(tip.c), [SPECIES[tip.c.species].blurb, 'F: send out at the cursor · 1-3: select'], tip.x, y0 - 64, 260);
}

function drawBag(g, b, me, width, height, hit) {
  const s = g.sess.state, sz = 44, gap = 6, x0 = width - (sz + gap) * 3 - 10, y0 = height - (sz + gap) * 2 - 34;
  b.rect(x0 - 8, y0 - 28, (sz + gap) * 3 + 10, (sz + gap) * 2 + 60, '#0e1830ee', 8);
  hit(x0 - 8, y0 - 28, (sz + gap) * 3 + 10, (sz + gap) * 2 + 60);
  b.text(`◉ ${me.gold}`, x0, y0 - 22, { size: 15, weight: 900, color: '#ffd23f' });
  b.text('Bag · 4-9', x0 + (sz + gap) * 3 - 8, y0 - 20, { size: 11, align: 'right', color: '#8fa0c0' });
  let tip = null;
  const lodge = atLodge(s, me);
  me.bag.forEach((it, i) => {
    const x = x0 + (i % 3) * (sz + gap), y = y0 + Math.floor(i / 3) * (sz + gap);
    b.rect(x, y, sz, sz, '#1c2a44', 6);
    if (g.aim && g.aim.kind === 'orb' && g.aim.bag === i) b.rectOutline(x - 2, y - 2, sz + 4, sz + 4, '#ffd23f', 2, 7);
    b.text(String(i + 4), x + 3, y + 1, { size: 9, weight: 900, color: '#ffd23f99' });
    if (!it) return;
    sprite(b, 'i' + it.it, x + 6, y + 6, sz - 12, sz - 12);
    if (ITEMS[it.it].stack) b.text(`×${it.n}`, x + sz - 3, y + sz - 14, { size: 11, weight: 900, align: 'right', color: '#ffffff' });
    if (hit(x, y, sz, sz)) {
      tip = { it: it.it, x, y };
      if (input.pressed('Mouse0')) useBag(g, me, i, -1, -1);
      if (input.pressed('Mouse2')) { if (lodge) send(g, encode.sell(i)); else fail('Sell items at a Lodge'); }
    }
  });
  b.text(lodge ? 'Right-click: sell' : 'Click or key to use', x0, y0 + (sz + gap) * 2 + 2, { size: 10, color: '#6a7a98' });
  if (tip) { const I = ITEMS[tip.it]; tooltip(b, I.name, [I.tip, I.kind === 'orb' ? 'Then click a weakened wild critter' : I.kind === 'held' ? 'Works while carried' : 'Used on your selected critter'], Math.min(width - 290, tip.x - 120), tip.y - 8, 280); }
}

function drawShop(g, b, me, width, hit) {
  const s = g.sess.state, cols = 4, isz = 50, gap = 10, w = cols * (isz + gap) + gap + 20, h = 380;
  const x = width - w - 12, y = 58;
  b.rect(x, y, w, h, '#0e1830f4', 10);
  b.rectOutline(x, y, w, h, '#7fc8ff55', 1, 10);
  hit(x, y, w, h);
  b.text('Lodge Shop', x + 14, y + 10, { size: 18, weight: 800, color: '#f4f0d8' });
  const here = atLodge(s, me);
  b.text(here ? 'Click to buy' : 'Visit a Lodge to buy', x + w - 14, y + 14, { size: 12, align: 'right', color: here ? '#8affb0' : '#ff9a9a' });
  let tip = null;
  const section = (label, list, y0) => {
    b.text(label, x + 14, y0, { size: 12, weight: 700, color: '#8fa0c0' });
    list.forEach((it, k) => {
      const ix = x + 10 + gap + (k % cols) * (isz + gap), iy = y0 + 20 + Math.floor(k / cols) * (isz + 24);
      b.rect(ix, iy, isz, isz, '#1c2a44', 6);
      sprite(b, 'i' + it, ix + 5, iy + 5, isz - 10, isz - 10);
      const err = buyError(s, me, it);
      b.text(String(ITEMS[it].cost), ix + isz / 2, iy + isz + 3, { size: 11, weight: 700, align: 'center', color: err === 'Not enough gold' ? '#ff8080' : '#ffe680' });
      if (hit(ix, iy, isz, isz + 16)) {
        b.rectOutline(ix - 2, iy - 2, isz + 4, isz + 4, '#ffd23f', 2, 6);
        tip = { it, err };
        if (input.pressed('Mouse0')) { if (err) fail(err); else send(g, encode.buy(it)); }
      }
    });
  };
  section('Orbs and medicine', [0, 1, 2, 3, 4, 5, 6], y + 40);
  section('Held items · help your whole party', [7, 8, 9, 10, 11, 12, 13], y + 40 + 20 + 2 * (isz + 24) + 6);
  if (tip) {
    const I = ITEMS[tip.it];
    tooltip(b, `${I.name} (${I.cost})`, [I.tip, tip.err ? '!' + tip.err : 'Click to buy'], x - 290, Math.min(app.height - 160, input.pointer.y + 60), 280);
  }
}

function drawStorage(g, b, me, width, height, hit) {
  const s = g.sess.state, n = me.storage.length, sz = 52, w = n * (sz + 6) + 16, x = width / 2 - w / 2 + 40, y = height - 92 - 10 - 46 - 10 - 26 - 74;
  b.rect(x, y, w, 70, '#0e1830ee', 8);
  hit(x, y, w, 70);
  b.text('Lodge storage — click to swap with your selected critter (in its orb)', x + 8, y + 3, { size: 10, color: '#8fa0c0', maxWidth: Math.max(w, 400) });
  me.storage.forEach((r, i) => {
    const sx = x + 8 + i * (sz + 6), sy = y + 16;
    b.rect(sx, sy, sz, sz, '#1c2a44', 6);
    sprite(b, 'c' + r.species, sx + 2, sy + 2, sz - 4, sz - 4, { flip: true });
    b.text(`${r.level}`, sx + sz - 3, sy + sz - 13, { size: 10, weight: 900, align: 'right', color: '#ffffff' });
    if (hit(sx, sy, sz, sz)) {
      const sp = SPECIES[r.species];
      tooltip(b, `${sp.name} · Lv ${r.level}`, [`${ELEMENTS[sp.el].name} · ${RARITY[sp.rarity].name} · ${sp.role}`, sp.blurb], sx, sy - 6, 260);
      if (input.pressed('Mouse0')) {
        const c = primary(g);
        if (!c) return;
        if (c.on) fail(`Recall ${critName(c)} first (F)`); else send(g, encode.swap(g.sel[0], i));
      }
    }
  });
}

function drawInspect(g, b, width, height, x, hit) {
  const s = g.sess.state, e = g.inspect && s.byId.get(g.inspect);
  if (!e || !shown(g, e)) return;
  const w = 250, h = e.kind === K_CRIT ? 96 : 56, y = height - h - 10 - (tamerOf(g) ? 160 : 0);
  b.rect(x, y, w, h, '#0e1830e6', 8);
  hit(x, y, w, h);
  let title = '', sub = '';
  if (e.kind === K_CRIT) {
    title = critName(e);
    sub = [e.role === R_WILD ? 'Wild' : e.role === R_GYM ? 'Gym leader’s' : e.role === R_LANE ? `${TEAM_NAMES[e.team]} lane` : `${tamerName(g, s.byId.get(e.owner))}’s`, RARITY[e.rarity].name, `Lv ${e.level}`].join(' · ');
    b.rect(x + 6, y + 6, 50, 50, '#00000044', 6);
    sprite(b, 'c' + e.species, x + 6, y + 6, 50, 50, { flip: true });
  } else if (e.kind === K_TAMER) { title = tamerName(g, e); sub = e.team === 1 ? `${RIVALS[e.k].title} · Umbral Four` : 'Tamer'; }
  else if (e.kind === K_TRAINER) {
    const c = s.byId.get(e.crit);
    title = e.team === 0 ? 'Academy cadet' : 'Umbral heir';
    sub = e.state === TR_MARCH && c ? `with ${critName(c)} Lv ${c.level}` : e.state === TR_RETURN ? 'heading back to the academy' : 'resting';
  }
  else if (e.kind === K_ACADEMY) {
    const home = s.ents.filter((o) => o.kind === K_TRAINER && o.home === e.id).length;
    title = `${TEAM_NAMES[e.team]} academy`; sub = `${home} trainers · ${isProtected(s, e) ? 'protected by the academy in front' : 'can be attacked'}`;
  }
  else if (e.kind === K_BEACON) { title = `${TEAM_NAMES[e.team]} Beacon`; sub = isProtected(s, e) ? 'protected until an inner academy falls' : 'destroy it to win!'; }
  const tx = e.kind === K_CRIT ? x + 62 : x + 10;
  b.text(title, tx, y + 6, { size: 14, weight: 800, color: e.team === 0 ? '#9fd3ff' : e.team === 1 ? '#ff9a9a' : '#f2d08a', maxWidth: w - (tx - x) - 8 });
  b.text(sub, tx, y + 24, { size: 11, color: '#c8d4e8', maxWidth: w - (tx - x) - 8 });
  const hf = e.hp / e.maxhp;
  bar(b, tx, y + 40, w - (tx - x) - 10, 9, hf, hpCol(hf));
  if (e.kind === K_CRIT) {
    elChip(b, e.el, x + 8, y + 62, true);
    const me = tamerOf(g), c = primary(g);
    let line = '';
    if (e.role === R_WILD && me) {
      const pct = Math.floor(e.hp * 100 / e.maxhp);
      const orb = me.bag.find((it) => it && ITEMS[it.it].kind === 'orb');
      line = pct > CATCH_HP ? `Weaken below ${CATCH_HP}% to catch` : orb ? `Catchable! ${catchChance(e, orb.it)}% with a ${ITEMS[orb.it].name}` : 'Catchable — buy orbs at a Lodge';
    }
    if (c && e.team !== 0) {
      const best = Math.max(...SPECIES[c.species].moves.slice(0, movesKnown(c)).map((k) => (MOVES[k].pow ? matchup(MOVES[k].el, e.el) : 100)));
      if (best > 100) line = line || `${critName(c)} has a super effective move!`;
    }
    b.text(line, x + 54, y + 63, { size: 11, weight: 700, color: line.startsWith('Catchable!') ? '#8affb0' : '#ffe680', maxWidth: w - 60 });
    if (e.capture) b.text(`Catching… ${e.capture.chance}%`, x + 8, y + 80, { size: 11, weight: 800, color: '#ffd23f' });
  }
  void width;
}

function drawSpectatorBar(g, b, hit) {
  const x = 10, y = 10, w = 300, offline = g.kind === 'spectate', h = offline ? 84 : 54;
  b.rect(x, y, w, h, '#0e1830e6', 8);
  hit(x, y, w, h);
  b.text('WATCHING', x + 12, y + 8, { size: 12, weight: 900, color: '#ffd23f' });
  b.text('1-8 follow · D auto cam · Tab', x + w - 12, y + 9, { size: 11, align: 'right', color: '#8fa0c0' });
  const f = g.follow && g.sess.state.byId.get(g.follow);
  b.text(f ? `Following ${tamerName(g, f)}` : g.director ? 'Auto camera' : 'Free camera', x + 12, y + 30, { size: 12, color: '#c8d4e8' });
  if (offline) {
    const chip = (cx, label, on) => {
      const over = hit(cx, y + 52, 46, 24);
      b.rect(cx, y + 52, 46, 24, on ? '#2f7fd0' : over ? '#2e4266' : '#22324e', 5);
      b.text(label, cx + 23, y + 57, { size: 12, weight: 700, align: 'center', color: '#f4f0d8' });
      return over && input.pressed('Mouse0');
    };
    if (chip(x + 10, g.sess.paused ? 'Play' : 'Pause', !!g.sess.paused)) g.sess.paused = !g.sess.paused;
    SPEEDS.forEach((sp, i) => { if (chip(x + 62 + i * 52, `${sp}x`, g.sess.speed === sp)) g.sess.speed = sp; });
  }
}

function drawScoreboard(g, b, width, height) {
  const s = g.sess.state, w = 700, h = 420, x = width / 2 - w / 2, y = height / 2 - h / 2 - 30;
  b.rect(x, y, w, h, '#0b1428f4', 10);
  b.rectOutline(x, y, w, h, '#7fc8ff55', 1, 10);
  for (let t = 0; t < 2; t++) {
    const ty = y + 12 + t * 204;
    b.text(`${TEAM_NAMES[t]} · ${s.teams[t].kos} KOs · ${s.teams[t].towers} academies taken · ${s.teams[t].badges.reduce((a, v) => a + v, 0)} badges`, x + 16, ty, { size: 15, weight: 800, color: TEAM_COLORS[t] });
    s.tamers.filter((tm) => tm.team === t).forEach((tm, k) => {
      const ry = ty + 24 + k * 44;
      sprite(b, `t${tm.look}_0`, x + 14, ry, 24, 36);
      b.text(tamerName(g, tm), x + 44, ry + 2, { size: 13, weight: 700, color: tm.id === g.tamer ? '#ffd23f' : '#f4f0d8', maxWidth: 170 });
      b.text(`${tm.kos} KO · ${tm.catches} caught · ${tm.deaths} down${tm.on ? '' : ' (down)'}`, x + 44, ry + 20, { size: 11, color: '#8fa0c0' });
      party(s, tm).forEach((c, j) => {
        const px = x + 240 + j * 120;
        sprite(b, 'c' + c.species, px, ry, 38, 38, { flip: true, color: c.hp > 0 ? '#ffffff' : '#555566' });
        b.text(critName(c), px + 40, ry + 4, { size: 11, weight: 700, color: RARITY[c.rarity].color, maxWidth: 80 });
        b.text(`Lv ${c.level}`, px + 40, ry + 20, { size: 11, color: '#c8d4e8' });
      });
      if (tm.storage.length) b.text(`+${tm.storage.length} stored`, x + w - 12, ry + 12, { size: 11, align: 'right', color: '#8fa0c0' });
    });
  }
}

function drawMinimap(g, b, x, y, sz) {
  const s = g.sess.state;
  if (!g.minimap) g.minimap = makeMinimapTexture();
  b.rect(x - 4, y - 4, sz + 8, sz + 8, '#0e1830e6', 6);
  b.image(g.minimap, x, y, sz, sz);
  const P = (wx, wy) => [x + (wx / (MAP * T)) * sz, y + (wy / (MAP * T)) * sz];
  const map = buildMap();
  for (const gy of map.gyms) {
    const [px, py] = P(gy.hallX, gy.hallY), c = ELEMENTS[GYMS[gy.gym].el].color;
    b.rect(px - 4, py - 4, 8, 8, s.gyms[gy.id].open ? c : '#555566', 2);
  }
  for (const e of s.ents) {
    if (!shown(g, e)) continue;
    const [px, py] = P(e.x, e.y);
    const col = e.team >= 0 ? TEAM_COLORS[e.team] : e.team === NEUTRAL ? '#e8e8e8' : e.role === R_GYM ? '#ff9a3a' : RARITY[e.rarity].color;
    if (e.kind === K_TRAINER) continue;
    if (e.kind === K_TAMER) { b.circle(px, py, 5, '#000000'); b.circle(px, py, 4, e.id === g.tamer ? '#ffd23f' : col); }
    else if (e.kind === K_ACADEMY || e.kind === K_BEACON) b.rect(px - 3.5, py - 3.5, 7, 7, col, e.kind === K_BEACON ? 1 : 2);
    else if (e.kind === K_LODGE) b.rect(px - 3, py - 3, 6, 6, '#a8ffb8', 1);
    else b.circle(px, py, e.role === R_WILD && e.rarity >= 2 ? 3 : 1.7, col);
  }
  const v = g.view, c = [[0, 0], [v.w, 0], [v.w, v.h], [0, v.h]].map(([sx, sy]) => v.ground(sx, sy)).filter(Boolean);
  if (c.length === 4) for (let i = 0; i < 4; i++) { const a = P(c[i][0] * T, c[i][1] * T), bb = P(c[(i + 1) % 4][0] * T, c[(i + 1) % 4][1] * T); b.line(a[0], a[1], bb[0], bb[1], '#ffffffaa', 1.2); }
}

function makeMinimapTexture() {
  const map = buildMap(), N = MAP, data = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    let c = [92, 150, 66];
    if (map.blocked[i] === B_TREE) c = [36, 82, 42];
    else if (map.blocked[i] === B_BUILDING) c = [150, 150, 140];
    else if (map.kind[i] === C_LANE) c = [190, 164, 112];
    else if (map.kind[i] === C_RIVER) c = [70, 150, 200];
    else if (map.kind[i] === C_BASE) c = [160, 160, 150];
    else if (map.kind[i] === C_TALL) c = [52, 116, 40];
    else if (map.kind[i] === C_CLEARING) c = [120, 170, 80];
    data.set([c[0], c[1], c[2], 255], i * 4);
  }
  return new Texture(gl, { width: N, height: N, data }, { filter: 'linear' });
}

/** Health bars, names and catch hints over units (2D, after the 3D pass). */
function drawBars(g) {
  const b = app.batch, s = g.sess.state, v = g.view, a = g.sess.alpha;
  const ppt = v.h / (2 * v.zoom), me = tamerOf(g);
  const orb = me && me.bag.find((it) => it && ITEMS[it.it].kind === 'orb');
  for (const e of s.ents) {
    if (!shown(g, e) || e.kind === K_LODGE || e.kind === K_TRAINER) continue;
    const x = (e.px + (e.x - e.px) * a) / T, z = (e.py + (e.y - e.py) * a) / T;
    const [sx, sy] = v.screen(x, scene.gy(x, z) + spriteHeight(scene, e) + 0.2, z);
    if (sx < -60 || sy < -60 || sx > v.w + 60 || sy > v.h + 60) continue;
    if (e.kind === K_CRIT && e.capture) {
      const k = g.catching.get(e.id);
      b.text(k ? `${k.chance}%` : '…', sx, sy - 4, { size: 13, weight: 900, align: 'center', color: '#ffd23f' });
      continue;
    }
    const big = e.kind >= K_ACADEMY, tamer = e.kind === K_TAMER;
    const w = (big ? 2.2 : tamer ? 1.2 : e.role === R_LANE ? 0.7 : 1.0) * ppt * 0.9, h = big ? 7 : tamer ? 6 : 5;
    const col = e.id === g.tamer ? '#ffd23f' : e.team === 0 ? '#4fd35f' : e.team === 1 ? '#e84f4f' : e.role === R_GYM ? '#ff9a3a' : '#f2d04a';
    b.rect(sx - w / 2 - 1, sy - 1, w + 2, h + 2, '#000000bb', 2);
    b.rect(sx - w / 2, sy, w * Math.max(0, e.hp / e.maxhp), h, col, 2);
    if (e.kind === K_CRIT && e.shield > 0) b.rect(sx - w / 2, sy, Math.min(w, w * e.shield / e.maxhp), 2, '#ffffff', 1);
    if (e.kind === K_CRIT && e.role !== R_LANE) {
      b.rect(sx - w / 2 - 20, sy - 3, 18, 12, '#000000bb', 3);
      b.text(String(e.level), sx - w / 2 - 11, sy - 3, { size: 10, weight: 800, align: 'center', color: '#ffffff' });
      b.circle(sx + w / 2 + 6, sy + 2, 4, ELEMENTS[e.el].color);
      if (e.role === R_WILD) {
        if (e.rarity >= 2) b.text(RARITY[e.rarity].name, sx, sy - 15, { size: 10, weight: 800, align: 'center', color: RARITY[e.rarity].color });
        if (e.hp * 100 <= e.maxhp * CATCH_HP && me) {
          const pulse = 0.6 + 0.4 * Math.sin(app.time * 8);
          sprite(b, orb ? 'orb' + orb.it : 'orb0', sx + w / 2 + 12, sy - 6, 14, 14, { color: `rgba(255,255,255,${pulse})` });
        }
      }
    }
    if (tamer) b.text(tamerName(g, e), sx, sy - 15, { size: 11, weight: 700, align: 'center', color: '#ffffffcc' });
    if (big && isProtected(s, e)) b.text('protected', sx, sy - 14, { size: 10, align: 'center', color: '#ffffff88' });
  }
  scene.texts = scene.texts.filter((t) => app.time - t.t0 < 1.1);
  for (const t of scene.texts) {
    const k = (app.time - t.t0) / 1.1;
    const [sx, sy] = v.screen(t.x, t.y + k * 0.7, t.z);
    const al = Math.round((1 - k * k) * 255).toString(16).padStart(2, '0');
    b.text(t.text, sx + 1, sy + 1, { size: t.size, weight: 900, align: 'center', color: '#000000' + al });
    b.text(t.text, sx, sy, { size: t.size, weight: 900, align: 'center', color: t.color + al });
  }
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
  if (s.tick !== g.fogAt && !g.sess.catchingUp && Math.abs(s.tick - g.fogAt) >= 4) {
    g.fogAt = s.tick; g.fog.update(s, viewerTeam(g)); scene.updateFog(g.fog);
  }
  if (interactive && g.slot < 0) spectatorCamera(g, dt);
  if (interactive && g.slot >= 0 && !g.centered) { const t = tamerOf(g); if (t) { g.view.x = t.x / T; g.view.z = t.y / T; } if (s.tick > 20) g.centered = true; }
  // Aim previews.
  const me = tamerOf(g);
  let targeting = null, range = null, aimLine = null;
  if (interactive && me && g.aim) {
    const p = input.pointer, gp = g.view.ground(p.x, p.y);
    if (g.aim.kind === 'move') {
      const c = s.byId.get(me.party[g.aim.member]);
      if (c && c.on) {
        const mv = moveOf(c, g.aim.slot), col = EL_RGB[mv.el];
        range = { x: c.x / T, y: c.y / T, r: (mv.range || 0) };
        if (gp && mv.kind === MV.LINE) {
          const hx = c.x / T, hz = c.y / T, dx = gp[0] - hx, dz = gp[1] - hz, d = Math.hypot(dx, dz) || 1;
          aimLine = { x: hx, z: hz, dx: dx / d, dz: dz / d, len: mv.range, width: mv.width, color: col };
          range = null;
        } else if (gp && mv.kind === MV.BLAST) targeting = { x: gp[0], y: gp[1], r: mv.radius, color: col };
      }
    } else if (g.aim.kind === 'orb') range = { x: me.x / T, y: me.y / T, r: 7 };
  }
  const sel = me ? g.sel.map((i) => me.party[i]).filter(Boolean) : [];
  app.batch.flush();
  scene.draw(r3d, s, g.view, { fog: g.fog, alpha: g.sess.alpha, now: app.time, dt, me: g.tamer, sel: interactive ? sel : [], hover: g.hover, targeting, range, aimLine });
  drawBars(g);
  if (!interactive) return;
  if (g.sess.catchingUp && !g.disconnected) {
    const b = app.batch;
    b.rect(width / 2 - 160, height / 2 - 30, 320, 60, '#0e1830ee', 6);
    b.text('Catching up…', width / 2, height / 2 - 10, { size: 18, weight: 700, align: 'center', color: '#f4f0d8' });
    return;
  }
  const hud = drawHUD(g, width, height);
  if (g.aim) {
    const p = input.pointer;
    const label = g.aim.kind === 'orb' ? 'Throw orb at a wild critter' : g.aim.kind === 'order' ? 'Go! (point or target)' : moveOf(s.byId.get(me.party[g.aim.member]), g.aim.slot).name;
    app.batch.text(label, p.x + 16, p.y + 14, { size: 13, weight: 800, color: '#ffd23f' });
  }
  pauseBanner(g, width);
  if (!g.menu && !g.ended && !ui.wantsKeyboard) gameInput(g, dt, hud);
  else if (input.pressed('Escape') || input.pressed('F10')) g.menu = false;
  if (s.over && !g.seenOver) {
    g.seenOver = true;
    if (g.kind === 'online' && !g.reported) { g.reported = true; client.send('result', { winner: s.winner, places: placings(s) }); }
    if (g.slot >= 0) (s.winner === 0 ? sfx.win : sfx.lose)();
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
  b.rect(width / 2 - 230, y, 460, h, '#0e1830ee', 6);
  lines.forEach((t, i) => b.text(t, width / 2, y + 12 + i * 24, { size: i === 0 ? 20 : 15, weight: i === 0 ? 800 : 500, align: 'center', color: i === 0 ? '#ffd23f' : '#e6eaf2' }));
}

function gameOverlay(g) {
  const s = g.sess.state;
  if (g.ended) {
    const won = s.winner === 0;
    const title = s.over ? (s.winner < 0 ? 'Draw' : g.slot < 0 ? `${TEAM_NAMES[s.winner]} win` : won ? 'Victory!' : 'Defeat') : 'Match over';
    ui.panel('over', { w: 480, title, overlay: true }, () => {
      ui.label(s.over ? (s.winner < 0 ? 'Time ran out.' : won ? 'The Umbral Four’s Beacon is shattered. Well played, tamers!' : 'Our Beacon has fallen.') : 'The match has ended.', { dim: true, size: 14 });
      for (const tm of s.tamers.filter((t) => t.team === 0)) {
        ui.selectable(tamerName(g, tm), tm.id === g.tamer, { id: 't' + tm.id, right: `${tm.catches} caught · ${tm.kos} KO · ${party(s, tm).map((c) => `${critName(c)} ${c.level}`).join(', ')}` });
      }
      ui.label(`Badges: ${s.teams[0].badges.map((v, i) => (v ? GYMS[i].badge : null)).filter(Boolean).join(', ') || 'none'}`, { dim: true, size: 13 });
      ui.label(`Game time ${fmtTime(s.tick)} · ${DIFFICULTY[s.diff].name}`, { dim: true, size: 13 });
      if (g.kind === 'online' && !g.result) ui.label('Waiting for the server to confirm…', { dim: true, size: 13 });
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
    ui.panel('pause', { w: 340, title: 'Menu', overlay: true }, () => {
      if (ui.button('Resume', { primary: true })) g.menu = false;
      if (ui.button(app.fullscreen ? 'Exit fullscreen' : 'Fullscreen')) app.setFullscreen();
      if (isOffline(g)) {
        if (ui.button(g.sess.paused ? 'Unpause' : 'Pause')) g.sess.paused = !g.sess.paused;
        const speeds = g.kind === 'spectate' ? SPEEDS : [1, 1.5, 2];
        ui.row(speeds.length, () => { for (const sp of speeds) if (ui.button(sp === g.sess.speed ? `[${sp}x]` : `${sp}x`)) g.sess.speed = sp; });
      }
      if (g.slot >= 0 && !s.over && g.kind === 'online' && ui.button('Leave (a bot takes over)')) { g.sess.send(encode.surrender()); g.menu = false; }
      if (ui.button(isOffline(g) ? 'Quit to menu' : 'Leave match')) leaveMatch(g);
      ui.label(g.slot < 0 ? '1-8: follow a tamer · D: auto camera · Tab: scores' + (g.kind === 'spectate' ? ' · P: pause · -/+: speed' : '') : CONTROLS_SHORT, { dim: true, size: 12 });
    });
  }
}
const CONTROLS_SHORT = 'Right-click: walk / your critters attack · 1-3: select critter · F: send out / recall · Q W E R: queue a move · 4-9: bag · B: shop · Tab: scores';

function leaveMatch(g) {
  const offline = isOffline(g);
  endGame();
  if (offline) screen = client.connected ? 'menu' : 'connecting';
  else act(async () => { await client.leaveRoom(); screen = 'menu'; });
}

// --- menus ---------------------------------------------------------------------------------------------

function drawTitle(width, y) {
  const b = app.batch;
  b.text('WILDBOUND', width / 2 + 4, y + 5, { size: 68, weight: 900, align: 'center', color: '#00000088' });
  b.text('WILDBOUND', width / 2, y, { size: 68, weight: 900, align: 'center', color: '#ffd23f' });
  b.text('Catch critters · win badges · break the Umbral Four’s Beacon', width / 2, y + 78, { size: 18, align: 'center', color: '#e8f0ff' });
}

function menuScreen(width, height) {
  drawTitle(width, height * 0.07);
  ui.panel('menu', { w: 380, y: 70 }, () => {
    const acc = id.account;
    ui.label(acc ? `Tamer ${acc.name}` : '', { dim: true, align: 'center' });
    if (ui.button('Play Solo (with bot allies)', { primary: true })) screen = 'solo';
    ui.label('Co-op online · up to 4 tamers vs the Umbral Four', { dim: true, size: 13 });
    ui.row(2, () => {
      if (ui.button('Quick Co-op')) act(async () => { await client.quickMatch('coop'); screen = 'lobby'; });
      if (ui.button('Private Room')) act(async () => { await client.createRoom('coop', true); screen = 'lobby'; });
    });
    ui.row(2, () => {
      joinCode = ui.textField('code', joinCode.toUpperCase(), { placeholder: 'Room code', maxLength: 5 });
      if (ui.button('Join') || ui.submitted === 'code') act(async () => { await client.joinRoom(joinCode); screen = 'lobby'; });
    });
    ui.row(2, () => {
      if (ui.button('Watch Bots')) startSpectate();
      if (ui.button('How to Play')) screen = 'controls';
    });
    ui.row(2, () => {
      if (ui.button('Account')) screen = 'account';
      if (ui.button(app.fullscreen ? 'Exit fullscreen' : 'Fullscreen')) app.setFullscreen();
    });
  });
}

/** Three starter cards; returns the clicked index or -1. */
function starterPicker(current) {
  let out = -1;
  const r = ui.alloc(150);
  const b = ui.batch, p = input.pointer, w = (r.w - 16) / 3; // the UI layer, above panel backgrounds
  STARTERS.forEach((sp, i) => {
    const x = r.x + i * (w + 8), S = SPECIES[sp], on = current === i;
    const over = p.x >= x && p.x < x + w && p.y >= r.y && p.y < r.y + r.h;
    b.rect(x, r.y, w, r.h, on ? '#2a4a7a' : over ? '#22324e' : '#18243c', 8);
    b.rectOutline(x, r.y, w, r.h, on ? '#ffd23f' : '#7fc8ff44', on ? 2 : 1, 8);
    sprite(b, 'c' + sp, x + w / 2 - 48, r.y + 6, 96, 96, { flip: true });
    b.text(S.name, x + w / 2, r.y + 104, { size: 14, weight: 800, align: 'center', color: '#f4f0d8' });
    elChip(b, S.el, x + w / 2 - 25, r.y + 124);
    if (over && input.pressed('Mouse0')) out = i;
  });
  const S = SPECIES[STARTERS[Math.max(0, current)]];
  ui.label(`${S.name}: ${S.role} — ${S.blurb}`, { dim: true, size: 13 });
  ui.label(S.moves.map((k, i) => `${KEYS[i]} ${MOVES[k].name}`).join(' · '), { size: 12, color: '#ffe680' });
  return out;
}

/** A player's outfit in the lobby: their choice, else the default for their place. */
function lookOf(meta, p, room) {
  const lk = (meta.looks || {})[p.id];
  return lk >= 0 ? lk : Math.max(0, room.players.indexOf(p)) % LOOKS.templates * LOOKS.palettes;
}
/** Four outfits and four colours; returns the chosen look (template × 4 + palette) or -1. */
function outfitPicker(current) {
  let out = -1;
  const r = ui.alloc(92);
  const b = ui.batch, p = input.pointer, tpl = Math.floor(current / LOOKS.palettes), pal = current % LOOKS.palettes;
  const w = (r.w - 120) / 4;
  for (let i = 0; i < 4; i++) {
    const x = r.x + i * (w + 6), on = tpl === i;
    const over = p.x >= x && p.x < x + w && p.y >= r.y && p.y < r.y + r.h;
    b.rect(x, r.y, w, r.h, on ? '#2a4a7a' : over ? '#22324e' : '#18243c', 8);
    b.rectOutline(x, r.y, w, r.h, on ? '#ffd23f' : '#7fc8ff44', on ? 2 : 1, 8);
    const look = i * LOOKS.palettes + pal, f = Math.floor(app.time * 2) % 4 === 3 ? 4 : 0;
    sprite(b, `t${look}_${f}`, x + w / 2 - 24, r.y + 4, 48, 72);
    b.text(TEMPLATE_NAMES[i], x + w / 2, r.y + 74, { size: 11, weight: 700, align: 'center', color: '#f4f0d8' });
    if (over && input.pressed('Mouse0')) out = look;
  }
  for (let j = 0; j < 4; j++) {
    const x = r.x + r.w - 110 + (j % 2) * 56, y = r.y + 4 + Math.floor(j / 2) * 44, on = pal === j;
    const over = p.x >= x && p.x < x + 50 && p.y >= y && p.y < y + 40;
    b.rect(x, y, 50, 40, PALETTE_COLORS[j], 6);
    b.rectOutline(x, y, 50, 40, on ? '#ffd23f' : over ? '#ffffff' : '#00000066', on ? 3 : 1, 6);
    if (over && input.pressed('Mouse0')) out = tpl * LOOKS.palettes + j;
  }
  return out;
}

function soloScreen() {
  ui.panel('solo', { w: 560, title: 'Play Solo' }, () => {
    ui.label(`You against ${RIVALS[0].name} ${RIVALS[0].title} of the Umbral Four. Pick your first partner:`, { dim: true, size: 14 });
    const k = starterPicker(solo.starter);
    if (k >= 0) solo.starter = k;
    const lk = outfitPicker(solo.look);
    if (lk >= 0) solo.look = lk;
    ui.label('Difficulty', { weight: 800 });
    ui.row(3, () => DIFFICULTY.forEach((d, i) => { if (ui.button(d.name, { primary: solo.difficulty === i })) solo.difficulty = i; }));
    ui.row(2, () => {
      if (ui.button('Start', { primary: true })) startSolo();
      if (ui.button('Back') || ui.back()) screen = client.connected ? 'menu' : 'connecting';
    });
  });
}

function lobbyScreen() {
  const room = client.room;
  if (!room) { screen = 'menu'; return; }
  const meta = room.meta || {};
  const me = room.players.find((p) => client.player && p.id === client.player.id);
  ui.panel('lobby', { w: 580, title: room.private ? `Private co-op · ${room.code}` : 'Quick Co-op' }, () => {
    if (room.private) ui.label(`Share the code ${room.code} with your friends.`, { dim: true, size: 14 });
    if (meta.result) ui.label(`Last match: ${meta.result.winner === 0 ? 'victory' : meta.result.winner === 1 ? 'defeat' : 'draw'} (${meta.result.reason})`, { dim: true, size: 14 });
    ui.label(`Tamers (${room.players.length}/${room.max}) — one of the Umbral Four rises for each of you`, { size: 14, color: TEAM_COLORS[0] });
    for (const p of room.players) {
      const pk = (meta.picks || {})[p.id];
      const tags = [pk >= 0 ? SPECIES[STARTERS[pk]].name : 'random', p.id === meta.host ? 'host' : '', p.ready ? 'ready' : ''].filter(Boolean).join(' · ');
      ui.selectable(p.name, !!me && p.id === me.id, { id: 'p' + p.id, right: tags });
    }
    const diff = meta.difficulty ?? 1;
    if (me && room.phase === 'lobby') {
      const k = starterPicker((meta.picks || {})[me.id] ?? 0);
      if (k >= 0) client.send('starter', { starter: k });
      const lk = outfitPicker(lookOf(meta, me, room));
      if (lk >= 0) client.send('look', { look: lk });
      if (me.id === meta.host) ui.row(3, () => DIFFICULTY.forEach((d, i) => { if (ui.button(d.name, { primary: diff === i })) client.send('difficulty', { difficulty: i }); }));
      else ui.label(`Difficulty: ${DIFFICULTY[diff].name} (the host chooses)`, { dim: true, size: 13 });
    }
    if (room.phase === 'playing') ui.label('Match in progress.', { color: theme.colors.accent, align: 'center' });
    else if (meta.countdown > 0) ui.label(`Starting in ${Math.ceil(meta.countdown)}…`, { color: theme.colors.focus, align: 'center', size: 20, weight: 800 });
    else ui.label('Ready up to start.', { dim: true, size: 14, align: 'center' });
    ui.row(me && me.id === meta.host && room.private ? 3 : 2, () => {
      if (me && room.phase === 'lobby' && ui.button(me.ready ? 'Not ready' : 'Ready', { primary: !me.ready })) client.send('ready', { ready: !me.ready });
      if (me && me.id === meta.host && room.private && room.phase === 'lobby' && ui.button('Start')) client.send('start');
      if (ui.button('Leave') || ui.back()) act(async () => { await client.leaveRoom(); screen = 'menu'; });
    });
  });
}

function controlsScreen() {
  ui.panel('controls', { w: 640, title: 'How to Play' }, () => {
    ui.label('You are a tamer: you carry up to three critters in orbs, send them out to fight, and call them back. Academy trainers march down the west and south lanes with their critters, and walk home to their academy when it is knocked out; destroy the Umbral Four’s two academies in a lane, then their Beacon. About 30 minutes a match.', { size: 13, dim: true });
    const rows = [
      ['Walk / attack', 'Right-click ground / an enemy (your selected critters attack)'],
      ['Select critters', '1 2 3 · Shift adds · ` selects all · double-tap to look'],
      ['Send out / recall', 'F (selected) · G (all selected) — thrown at the cursor'],
      ['Moves', 'Q W E R, then a target — queue up to three'],
      ['Orders', 'A then click: go there / attack · H: heel · T: auto moves · S: stop'],
      ['Bag', '4-9 or click: orbs (then a wild critter), potions, revives'],
      ['Shop and storage', 'B at a Lodge · swap critters with storage there'],
      ['Camera', 'Edges / arrows / middle-drag / wheel · Space: you · Y: lock'],
      ['Music', 'M: on / off (it changes for roaming, long grass and battles)'],
    ];
    for (const [a, k] of rows) ui.selectable(a, false, { id: a, right: k });
    ui.label('Catching: weaken a wild critter in the long grass below 40% health, then throw an orb. Better orbs and weaker targets catch more often. Rare critters glow blue, legendaries appear at the central shrine.', { size: 13, dim: true });
    ui.label('Elements: moves deal 150% against elements they are strong against and 65% against resistant ones (Ember > Leaf, Tide > Ember, Leaf > Tide, Volt > Tide…). Win gym battles for badges that boost your whole team.', { size: 13, dim: true });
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
  let best = null, bd = Infinity;
  for (const a of s.tamers) for (const b of s.tamers) if (a.on && b.on && a.team !== b.team) { const d = Math.hypot(a.x - b.x, a.y - b.y); if (d < bd) { bd = d; best = a; } }
  if (!best) best = s.tamers.find((t) => t.on);
  if (best) { g.view.x += (best.x / T - g.view.x) * Math.min(1, dt * 0.5); g.view.z += (best.y / T - g.view.z) * Math.min(1, dt * 0.5); }
  gameFrame(g, width, height, dt, false);
  app.batch.rect(0, 0, width, height, '#04081066');
}

// --- main loop -------------------------------------------------------------------------------------------

/** @type {any} */ (window).__wildbound = {
  client, get G() { return G; }, get attract() { return attract; }, get screen() { return screen; }, go: (v) => { screen = v; }, startSolo, startSpectate, solo, encode, scene, music,
};

connect();

/** Pick the song for the moment: a fight near our tamer, long grass under it, or roaming. */
function updateMusic(now) {
  if (input.pressed('KeyM') && !ui.wantsKeyboard) {
    music.setEnabled(!music.enabled);
    localStorage.setItem('wildbound.music', music.enabled ? 'on' : 'off');
    if (G) pushMsg(music.enabled ? 'Music on' : 'Music off (M)', '#c8d4e8');
  }
  if (!G || screen !== 'game') { music.play('roam'); return; }
  const s = G.sess.state, me = tamerOf(G) || s.byId.get(G.follow);
  if (!me || s.over) { music.play('roam'); return; }
  const recent = (e) => e && e.on && (s.tick - e.hitAt < 40 || (e.kind === K_CRIT && s.tick - e.atkAt < 40));
  if (recent(me) || party(s, me).some(recent)) G.battleUntil = now + 6;
  const cell = Math.floor(me.y / T) * MAP + Math.floor(me.x / T);
  music.play(now < (G.battleUntil || 0) ? 'battle' : MAP_KIND[cell] === C_TALL ? 'grass' : 'roam');
}
const MAP_KIND = buildMap().kind;

app.run(({ dt, width, height }) => {
  if (input.pressed('F3')) showDebug = !showDebug;
  updateMusic(app.time);
  if (screen === 'game' && G) {
    gameFrame(G, width, height, dt, true);
    gameOverlay(G);
    if (showDebug) app.batch.text(`fps ${Math.round(1 / Math.max(dt, 1e-3))} ents ${G.sess.state.ents.length} tick ${G.sess.state.tick}`, 10, 10, { size: 12, color: '#9fffd0' });
  } else {
    if (screen === 'game') screen = client.connected ? 'menu' : 'connecting';
    attractFrame(width, height, dt);
    switch (screen) {
      case 'connecting':
        drawTitle(width, height * 0.1);
        ui.panel('connecting', { w: 340 }, () => {
          if (connectError) {
            ui.label('Could not connect', { weight: 800 });
            ui.label(connectError, { dim: true, size: 14 });
            if (ui.button('Retry', { primary: true })) connect();
            if (ui.button('Play Solo (offline)')) screen = 'solo';
            if (ui.button('Watch Bots (offline)')) startSpectate();
          } else ui.label('Connecting…', { align: 'center' });
        });
        break;
      case 'menu': menuScreen(width, height); break;
      case 'solo': soloScreen(); break;
      case 'lobby': lobbyScreen(); break;
      case 'controls': controlsScreen(); break;
      case 'account': accountScreen(); break;
    }
  }
  if (statusMsg) ui.panel('status', { w: 420, anchor: 'top', background: true, padding: 10 }, () => ui.label(statusMsg, { align: 'center', size: 14 }));
});
