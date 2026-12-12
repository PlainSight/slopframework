// Wildbound client: menus, starter and outfit pick, solo vs the Finest Four (offline), online
// co-op for up to four tamers over the lockstep relay (bots fill empty
// places inside the sim), watching bots, the 3D view with pixel-art
// billboards, and the interface: party cards, queued moves, bag, Lodge shop
// and storage, captures, minimap and scoreboard.
import {
  createApp, GameClient, identity, AccountWidget, LockstepSession, LocalLockstep, Texture, ChipMusic,
  createTheme, pixelTheme,
} from '../lib/slop/index.js';
import {
  wildboundSim, K_TAMER, K_CRIT, K_TRAINER, K_ACADEMY, TR_MARCH, TR_RETURN, K_BEACON, K_LODGE, R_PARTY, R_LANE, R_WILD, R_GYM, R_GUARD, NEUTRAL,
  movesKnown, moveError, moveOf, hostile, isProtected, atLodge, atBase, inCommand, buyError, catchError, catchChance, catchHp, placings,
} from './sim.js';
import { encode, ORD } from './cmd.js';
import {
  T, MAP, TICK_RATE, TICKS_PER_TURN, TEAM_COLORS, TEAM_NAMES, ELEMENTS, RARITY, SPECIES, ITEMS, GYMS, STARTERS,
  DIFFICULTY, MOVE_LEVELS, MAX_LEVEL, MOVES, xpToNext, matchup, moveTarget, MV, PARTY, CATCH_HP, RIVALS, LOOKS, THROW_RANGE, ORB_RANGE,
} from './defs.js';
import { TEMPLATE_NAMES, PALETTE_COLORS } from './art.js';
import { SONGS } from './music.js';
import { buildMap, C_LANE, C_RIVER, C_BASE, C_TALL, C_CLEARING, B_TREE, B_BUILDING } from './map.js';
import { View, Fog, Scene, EL_RGB, spriteHeight } from './render.js';

// The chunky pixel theme from the library (as in Brawlbit), at 2× font pixels.
const theme = createTheme(pixelTheme, {
  fontSize: 16, titleSize: 24, padding: 14, gap: 8, rowHeight: 34, bevel: 2,
  colors: { overlay: '#0b0914aa' },
});
const app = await createApp({ clearColor: [0.06, 0.1, 0.08], theme, pointerLock: true });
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
// Music and sound-effect volumes (0..1), kept between visits.
for (const [k, d] of [['music', 0.6], ['sfx', 1]]) audio.setVolume(k, Number(localStorage.getItem('wildbound.vol.' + k) ?? d));
/** Two sliders for the music and sound-effect volumes. */
function volumeSliders() {
  const pct = (v) => `${Math.round(v * 100)}%`;
  for (const [k, name] of [['music', 'Music'], ['sfx', 'Sound']]) {
    const v = ui.slider(name, audio.volumes[k], 0, 1, { step: 0.05, format: pct });
    if (v !== audio.volumes[k]) { audio.setVolume(k, v); localStorage.setItem('wildbound.vol.' + k, String(v)); if (k === 'sfx') sfx.click(); }
  }
}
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
  /** The healing machine: a click per orb dropping into the tray, then a bell chime (ding, ding, ding-a-ling, ding). */
  heal: (n) => {
    const k = Math.min(6, n);
    for (let i = 0; i < k; i++) audio.tone({ freq: 1200, duration: 0.03, delay: 0.22 * i, volume: 0.04, type: 'square' });
    const t0 = 0.22 * k + 0.25, bell = (st, at, dur) => {
      const f = 988 * 2 ** (st / 12);
      audio.tone({ freq: f, duration: dur, delay: t0 + at, volume: 0.07, type: 'triangle' });
      audio.tone({ freq: f * 2, duration: dur * 0.6, delay: t0 + at, volume: 0.02, type: 'sine' });
    };
    bell(0, 0, 0.18); bell(0, 0.22, 0.18); bell(-4, 0.44, 0.09); bell(0, 0.53, 0.09); bell(5, 0.66, 0.5);
  },
};

// --- game setup ----------------------------------------------------------------------------------------

function newGame(kind, sess, slot, names) {
  const s = sess.state;
  const P = slot >= 0 ? s.players[slot] : null;
  const g = {
    kind, sess, slot, names, team: 0, tamer: P ? P.tamer : 0,
    view: new View(), fog: new Fog(),
    sel: [0],                 // selected party members (indices); the first is "primary"
    hover: 0, aim: null, cmd: -1, // cmd: the party card whose command menu is open
    msgs: [], markers: [], shopHidden: false, menu: false, lock: false, pan: null,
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
  pushMsg(`${RIVALS[0].name} of the Finest Four challenges you! Catch critters in the long grass, then break their Beacon.`, '#ffe680');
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
      case 'miss': if (mine(ev.owner)) pushMsg('The orb missed and was lost.', '#cccccc'); break;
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
      case 'escape': g.catching.delete(ev.id); if (mine(ev.owner)) { sfx.escape(); pushMsg('Oh no! It broke free — the orb is lost.', '#ffb06a'); } break;
      case 'out': if (mine(ev.owner)) sfx.out(); break;
      case 'recall': if (mine(ev.owner)) sfx.recall(); break;
      case 'healed': if (mine(ev.owner)) { sfx.heal(ev.n); pushMsg('Your critters are fully healed!', '#a8ffb8'); } break;
      case 'buy': if (mine(ev.owner)) sfx.buy(); break;
      case 'faint': if (mine(ev.owner)) { sfx.faint(); const c = s.byId.get(ev.id); pushMsg(`${c ? critName(c) : 'Your critter'} fainted! Revive it at the base (or use a Revive).`, '#ff8a8a'); } break;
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
      case 'tower': pushMsg(ev.team === 0 ? `Our ${['west', 'south'][ev.lane]} academy has fallen! Its trainers move to the next one.` : `Finest ${['west', 'south'][ev.lane]} academy destroyed!`, ev.team === 0 ? '#ff8a8a' : '#8affb0'); sfx.tower(); break;
      case 'badge': {
        const name = GYMS[ev.badge].badge;
        if (ev.team === 0) { pushMsg(`The ${name} is ours! ${GYMS[ev.badge].tip}`, '#ffd23f'); sfx.badge(); }
        else pushMsg(`The Finest Four won the ${name}.`, '#ffb0a0');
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
  if (input.pressed('KeyB')) g.shopHidden = !g.shopHidden;
  if (input.pressed('Escape')) {
    if (g.aim) g.aim = null;
    else if (g.cmd >= 0) g.cmd = -1;
    else g.menu = !g.menu;
  }
  if (input.pressed('F10')) g.menu = !g.menu;
  const overHud = hud.hit(p.x, p.y);
  g.hover = overHud ? 0 : (pick(g, p.x, p.y)?.id ?? 0);
  if (!me) return;

  // Party selection: 1-3 select, Shift adds, ` selects everyone.
  for (let i = 0; i < PARTY; i++) {
    if (!input.pressed(`Digit${i + 1}`)) continue;
    if (i >= me.party.length) startCatch(g, me);
    else if (shift) selectMember(g, i, true);
    else clickMember(g, me, i);
  }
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
    if (t && t.kind === K_CRIT && t.owner === me.id) {
      const i = me.party.indexOf(t.id);
      if (shift) selectMember(g, i, true); else clickMember(g, me, i);
    } else g.cmd = -1;
  }
  if (input.pressed('Mouse2')) {
    if (g.aim) { g.aim = null; return; }
    const t = pick(g, p.x, p.y, attackable(s, me));
    if (t) {
      const out = g.sel.filter((i) => s.byId.get(me.party[i])?.on);
      if (!out.length) { fail('Send a critter out first'); return; }
      if (!out.some((i) => near(me, s.byId.get(me.party[i])))) { fail('Your critters are too far away to hear you'); return; }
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
    if (c.on) { if (near(me, c)) send(g, encode.recall(i)); else fail(`${critName(c)} is too far away to recall`); return; }
    if (c.hp <= 0) { fail(`${critName(c)} has fainted — revive it at the base or use a Revive.`); return; }
    if (!me.on) { fail('You are down'); return; }
    const off = (k - (members.length - 1) / 2) * 1.2;
    send(g, encode.throwOut(i, (gp[0] + off) * T, (gp[1] - off) * T));
  });
}

function beginMove(g, me, slot, px, py) {
  const s = g.sess.state, c = primary(g);
  if (!c) return;
  if (slot >= movesKnown(c)) { fail(`${critName(c)} learns this move at level ${MOVE_LEVELS[slot]}`); return; }
  if (!c.on) { fail(`${critName(c)} is in its orb — click its card to send it out`); return; }
  if (!near(me, c)) { fail(`${critName(c)} is too far away to hear you`); return; }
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
    if (!t) {
      const other = pick(g, px, py, (e) => e.kind === K_CRIT);
      fail(other ? (other.role === R_GYM ? 'Gym critters can’t be caught' : 'That critter belongs to a trainer — only wild critters can be caught') : 'Click a wild critter');
      g.aim = aim;
      return;
    }
    throwOrb(g, me, aim.bag, t);
    return;
  }
  if (aim.kind === 'send') {
    send(g, encode.throwOut(aim.member, wx, wy));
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

// --- HUD (pixel style) -----------------------------------------------------------------------------------
// The in-game interface is deliberately small: three party cards at the
// bottom centre (orb shut = in its orb, orb open = out), a command menu that
// pops up over a card when its critter is close enough to hear you, a little
// bag beside them, and things that only appear when they matter: the shop
// beside a Lodge, storage at the healing centre, a tooltip over whatever the
// cursor is on. Everything is drawn with the library's pixel font (8 = 1×)
// and bevelled boxes (ui.bevel) in the pixel theme's colours.

const fmtTime = (ticks) => { const sec = Math.floor(ticks / TICK_RATE); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
const KEYS = ['Q', 'W', 'E', 'R'];
const PC = pixelTheme.colors;
const PAL = {
  panel: PC.panel, raised: PC.button, hover: PC.buttonHover, sunk: '#1b1630', ink: PC.outline, text: PC.text, dim: PC.dim,
  gold: PC.title, good: PC.success, bad: PC.danger, accent: PC.accent, hot: PC.primary,
};
/** Pixel font sizes: 8 = 1×, 16 = 2×. */
const S1 = 8, S2 = 16;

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
/** Mix a #rrggbb colour towards white (t > 0) or black (t < 0). */
function shade(hex, t) {
  const n = parseInt(hex.slice(1, 7), 16), to = t > 0 ? 255 : 0, k = Math.abs(t);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (to - v) * k));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}
const bevels = new Map();
/** A bevelled box in the pixel style (the same look as ui.bevel, drawn into the game batch). */
function box(x, y, w, h, base = PAL.panel, inset = false) {
  const b = app.batch, u = 2;
  x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
  let c = bevels.get(base);
  if (!c) { c = { hi: shade(base, 0.22), lo: shade(base, -0.4) }; bevels.set(base, c); }
  b.rect(x, y, w, h, PAL.ink);
  b.rect(x + u, y + u, w - u * 2, h - u * 2, base);
  b.rect(x + u, y + u, w - u * 2, u, inset ? c.lo : c.hi);
  b.rect(x + u, y + u, u, h - u * 2, inset ? c.lo : c.hi);
  b.rect(x + u, y + h - u * 2, w - u * 2, u, inset ? c.hi : c.lo);
  b.rect(x + w - u * 2, y + u, u, h - u * 2, inset ? c.hi : c.lo);
}
/** A flat bar with a dark outline. */
function bar(b, x, y, w, h, f, col) {
  b.rect(x, y, w, h, PAL.ink);
  b.rect(x + 1, y + 1, w - 2, h - 2, PAL.sunk);
  if (f > 0) b.rect(x + 1, y + 1, Math.max(1, Math.round((w - 2) * Math.min(1, f))), h - 2, col);
}
const hpCol = (f) => (f > 0.5 ? '#5cdb5c' : f > 0.2 ? '#f2c84a' : '#ff4d4d');
/** Text with a 1-pixel drop shadow, for text over the 3D view. */
function shadowText(b, t, x, y, o) {
  const u = o.size >= S2 ? 2 : 1;
  b.text(t, x + u, y + u, { ...o, color: '#000000aa' });
  b.text(t, x, y, o);
}
const textW = (t, size) => app.batch.measureText(t, { size, font: 'pixel' }).width;
/** A small element tag. */
function elChip(b, el, x, y) {
  const E = ELEMENTS[el], t = E.name.toUpperCase(), w = textW(t, S1) + 6;
  b.rect(x, y, w, 11, PAL.ink);
  b.rect(x + 1, y + 1, w - 2, 9, E.color);
  b.text(t, x + 3, y + 2, { size: S1, color: '#14101f' });
  return w;
}
/** Pixel tooltip: a title and lines, kept on screen. */
function tooltip(b, title, lines, x, bottom) {
  const w = Math.max(textW(title, S2), ...lines.map((l) => textW(l.replace(/^!/, ''), S1))) + 20;
  const h = 30 + lines.length * 12, X = Math.max(4, Math.min(app.width - w - 4, x)), Y = Math.max(4, bottom - h);
  box(X, Y, w, h, PAL.sunk);
  b.text(title, X + 10, Y + 8, { size: S2, color: PAL.gold });
  lines.forEach((l, i) => b.text(l.replace(/^!/, ''), X + 10, Y + 28 + i * 12, { size: S1, color: l.startsWith('!') ? '#ffb06a' : PAL.text }));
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

// Orb icons, 12×12 pixels: shut (in its orb), open (out), fainted, empty slot.
const ORB_SHUT = [
  '....kkkk....', '..kkrrrrkk..', '.krrrrrrhrk.', '.krrrrrrrrk.', 'krrrrrrrrrrk', 'kkkkkwwkkkkk',
  'kwwwkwwkwwwk', 'kwwwwkkwwwwk', '.kwwwwwwwwk.', '.kwwwwwwwwk.', '..kkwwwwkk..', '....kkkk....',
];
const ORB_OPEN = [
  '.kkkkkkk....', 'krrrrrrhk...', 'krrrrrrrrk..', 'kkkkkkkkkk..', '...yy.y.y...', '..y.yyy.y...',
  'kkkkkwwkkkkk', 'kwwwkwwkwwwk', 'kwwwwkkwwwwk', '.kwwwwwwwwk.', '..kkwwwwkk..', '....kkkk....',
];
const ORB_PAL = { k: '#08060f', r: '#e8473f', h: '#ffb0a0', w: '#f4f0e6', y: '#fff3a0' };
const ORB_DIM = { k: '#08060f', r: '#6b5a6e', h: '#8a7a8e', w: '#9c95bd', y: '#fff3a0' };
const ORB_EMPTY = { k: '#4a4060', r: '#29224a', h: '#29224a', w: '#29224a', y: '#29224a' };
function pix(b, rows, x, y, s, pal) {
  x = Math.round(x); y = Math.round(y);
  rows.forEach((row, j) => { for (let i = 0; i < row.length; i++) { const c = row[i]; if (c !== '.') b.rect(x + i * s, y + j * s, s, s, pal[c]); } });
}
/** A gold coin, 8×8 pixels at scale s. */
function coin(b, x, y, s) {
  pix(b, ['..kkkk..', '.kggggk.', 'kgghgggk', 'kghggggk', 'kggggggk', 'kggggggk', '.kggggk.', '..kkkk..'], x, y, s, { k: '#5a3a08', g: '#ffd166', h: '#fff3c0' });
}

/** Is party member c close enough to take commands? */
const near = (me, c) => !!(me && c && c.on && inCommand(me, c));

function drawHUD(g, width, height) {
  const b = app.batch, s = g.sess.state, p = input.pointer, me = tamerOf(g);
  const rects = [];
  const hit = (x, y, w, h) => { rects.push({ x, y, w, h }); return p.x >= x && p.x < x + w && p.y >= y && p.y < y + h; };
  drawTopBar(g, b, width, hit);
  // Minimap, bottom left.
  const mm = Math.min(168, Math.round(height * 0.22)), mx = 12, my = height - mm - 12;
  drawMinimap(g, b, mx, my, mm);
  if (hit(mx - 4, my - 4, mm + 8, mm + 8)) {
    const wx = ((p.x - mx) / mm) * MAP, wy = ((p.y - my) / mm) * MAP;
    if (input.isDown('Mouse0') && !g.aim) { g.view.x = wx; g.view.z = wy; if (g.slot < 0) { g.follow = 0; g.director = false; } }
    if (input.pressed('Mouse2') && me) send(g, encode.move(wx * T, wy * T));
  }
  if (me) {
    const party0 = drawParty(g, b, me, width, height, hit);
    drawBag(g, b, me, party0, height, hit);
    if (me.on && atLodge(s, me) && !g.shopHidden) drawShop(g, b, me, width, height, hit);
    if (!me.on) {
      const left = Math.ceil((me.respawnAt - s.tick) / TICK_RATE), t = `KNOCKED DOWN — BACK IN ${left}S`, w = textW(t, S2) + 32;
      box(width / 2 - w / 2, 56, w, 34, '#4a1424');
      b.text(t, width / 2, 65, { size: S2, align: 'center', color: '#ffb0b0' });
    }
  }
  if (g.slot < 0) drawSpectatorBar(g, b, hit);
  // Messages under the top bar.
  g.msgs = g.msgs.filter((m) => app.time - m.t < 6);
  let my2 = me && !me.on ? 100 : 60;
  for (const m of g.msgs) {
    const size = textW(m.text, S2) < width - 120 ? S2 : S1;
    shadowText(b, m.text, width / 2, my2, { size, align: 'center', color: m.color });
    my2 += size + 6;
  }
  const overHud = (x, y) => rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
  if (!overHud(p.x, p.y) && !g.aim) drawHoverTip(g, b);
  if (input.isDown('Tab')) drawScoreboard(g, b, width, height);
  return { hit: overHud };
}

function drawTopBar(g, b, width, hit) {
  const s = g.sess.state, tw = 420, tx = Math.round(width / 2 - tw / 2), th = 44;
  box(tx, -3, tw, th + 3);
  hit(tx, 0, tw, th);
  b.text(fmtTime(s.tick), width / 2, 7, { size: S2, align: 'center', color: PAL.gold });
  b.text(DIFFICULTY[s.diff].name.toUpperCase(), width / 2, 27, { size: S1, align: 'center', color: PAL.dim });
  for (const t of [0, 1]) {
    const T0 = s.teams[t], left = t === 0;
    const acad = s.ents.filter((e) => e.kind === K_ACADEMY && e.team === t && e.alive).length;
    const ex = left ? tx + 12 : tx + tw - 12;
    b.text(TEAM_NAMES[t].toUpperCase(), ex, 7, { size: S1, align: left ? 'left' : 'right', color: TEAM_COLORS[t] });
    b.text(`${T0.kos} KO · ${acad}/4 ACAD`, ex, 27, { size: S1, align: left ? 'left' : 'right', color: PAL.text });
    for (let i = 0; i < 4; i++) {
      const bx = left ? tx + 96 + i * 16 : tx + tw - 110 - (3 - i) * 16, got = T0.badges[i];
      sprite(b, 'b' + i, bx, 5, 14, 14, { color: got ? '#ffffff' : '#ffffff2a' });
      if (hit(bx, 5, 14, 14)) tooltip(b, `${GYMS[i].badge}${got ? '' : ' (not won)'}`, [GYMS[i].name, GYMS[i].tip], bx - 40, 140);
    }
  }
}

/** The three party cards; returns their right edge (the bag sits beside them). */
function drawParty(g, b, me, width, height, hit) {
  const s = g.sess.state, members = party(s, me);
  const cw = 184, ch = 64, gap = 8, totalW = PARTY * cw + (PARTY - 1) * gap;
  const x0 = Math.round(Math.max(196, width / 2 - totalW / 2)), y0 = height - ch - 12;
  g.sel = g.sel.filter((i) => i < members.length);
  if (!g.sel.length) g.sel = [0];
  if (g.cmd >= 0 && !near(me, members[g.cmd])) g.cmd = -1;
  let tip = null;
  for (let i = 0; i < PARTY; i++) {
    const x = x0 + i * (cw + gap), y = y0, c = members[i];
    const over = hit(x, y, cw, ch), open = g.cmd === i;
    box(x, y, cw, ch, open ? PAL.raised : over ? '#332a5c' : PAL.panel);
    if (open || (g.sel.includes(i) && c)) b.rectOutline(x - 1, y - 1, cw + 2, ch + 2, open ? PAL.gold : PAL.gold + '88', 2);
    b.text(String(i + 1), x + 6, y + 5, { size: S1, color: PAL.gold + 'aa' });
    if (!c) {
      // Catching needs an orb from a Lodge; without one the slot just waits.
      const orb = bestOrb(me), aiming = g.aim && g.aim.kind === 'orb';
      pix(b, ORB_SHUT, x + 10, y + 16, 3, orb >= 0 ? ORB_PAL : ORB_EMPTY);
      b.text('EMPTY', x + 56, y + 16, { size: S2, color: PAL.dim });
      b.text(aiming ? 'CLICK A WILD CRITTER' : orb >= 0 ? `CLICK TO CATCH (${me.bag[orb].n})` : 'BUY AN ORB TO CATCH', x + 56, y + 38, { size: S1, color: aiming ? PAL.gold : orb >= 0 ? '#a8ffb8' : PAL.dim });
      if (over) {
        tip = orb >= 0
          ? { title: 'Catch a critter', lines: [`Throws your ${ITEMS[me.bag[orb].it].name}: weaken a wild critter`, `below ${CATCH_HP}% health (level 1–2: any health),`, 'then click it.', '!The orb is used up even if the catch fails', '!Only wild critters can be caught'], x }
          : { title: 'No orbs', lines: ['Orbs are sold at Lodges, and they are costly.', 'Each throw uses one up, caught or not.'], x };
        if (input.pressed('Mouse0')) startCatch(g, me);
      }
      continue;
    }
    const fainted = c.hp <= 0, far = c.on && !near(me, c);
    // Orb: open while the critter is out, shut while it's inside; the critter shows beside it.
    pix(b, c.on ? ORB_OPEN : ORB_SHUT, x + 8, y + 14, 2, fainted ? ORB_DIM : ORB_PAL);
    sprite(b, 'c' + c.species, x + 34, y + 10, 44, 44, { flip: true, color: fainted ? '#4a4458' : c.on ? '#ffffff' : '#ffffff70' });
    const tx = x + 82, tw = cw - 90;
    b.text(critName(c).toUpperCase(), tx, y + 7, { size: S1, color: RARITY[c.rarity].color });
    b.text(`LV${c.level}`, tx, y + 19, { size: S1, color: PAL.text });
    elChip(b, c.el, tx + 34, y + 17);
    const hf = c.hp / c.maxhp;
    bar(b, tx, y + 32, tw, 7, hf, hpCol(hf));
    const xf = c.level >= MAX_LEVEL ? 1 : c.xp / xpToNext(c.level);
    bar(b, tx, y + 39, tw, 3, xf, '#7fb8ff');
    const st = fainted ? 'FAINTED' : far ? 'TOO FAR' : c.on ? (c.queue.length ? `OUT · ${c.queue.length} QUEUED` : 'OUT') : 'IN ORB';
    b.text(st, tx, y + 48, { size: S1, color: fainted ? '#ff8a8a' : far ? '#ffb06a' : c.on ? '#a8ffb8' : PAL.dim });
    // Move readiness pips.
    const known = movesKnown(c);
    for (let k = 0; k < 4; k++) {
      const ready = k < known && s.tick >= c.mcd[k];
      b.rect(x + cw - 10 - (3 - k) * 7, y + 50, 5, 5, k >= known ? '#1b1630' : ready ? ELEMENTS[moveOf(c, k).el].color : '#4a4060');
    }
    if (over) {
      if (input.pressed('Mouse0')) clickMember(g, me, i);
      tip = {
        title: critName(c),
        lines: [SPECIES[c.species].blurb, fainted ? '!Fainted: rest at the healing centre' : far ? '!Too far away to hear you: walk closer' : c.on ? 'Click for moves and recall' : 'Click, then click the ground to send it out'],
        x,
      };
    }
  }
  if (g.cmd >= 0) drawCommandMenu(g, b, me, x0 + g.cmd * (cw + gap) + cw / 2, y0 - 8, hit);
  else if (tip) tooltip(b, tip.title, tip.lines, tip.x, y0 - 8);
  return x0 + totalW;
}

/** Click on party card i. */
function clickMember(g, me, i) {
  const s = g.sess.state, c = s.byId.get(me.party[i]);
  sfx.click();
  g.sel = [i];
  if (!c) return;
  if (c.hp <= 0) { fail(`${critName(c)} has fainted — rest at the healing centre`); return; }
  if (!c.on) {
    if (!me.on) { fail('You are down'); return; }
    g.cmd = -1; g.aim = { kind: 'send', member: i };
    return;
  }
  if (!near(me, c)) { fail(`${critName(c)} is too far away to hear you`); return; }
  g.cmd = g.cmd === i ? -1 : i;
}

/** Throw mode for an empty slot: the best orb in the bag. */
/** Bag slot of the best orb carried, or -1. */
function bestOrb(me) {
  let best = -1;
  me.bag.forEach((it, i) => { if (it && ITEMS[it.it].kind === 'orb' && (best < 0 || ITEMS[it.it].mult > ITEMS[me.bag[best].it].mult)) best = i; });
  return best;
}
function startCatch(g, me) {
  const best = bestOrb(me);
  if (best < 0) { fail('You need an orb to catch — buy one at a Lodge'); return; }
  sfx.click();
  g.cmd = -1;
  g.aim = { kind: 'orb', bag: best };
}

/** Moves, recall and auto for the critter whose card is open; centred over (cx, bottom). */
function drawCommandMenu(g, b, me, cx, bottom, hit) {
  const s = g.sess.state, i = g.cmd, c = s.byId.get(me.party[i]);
  const bw = 150, bh = 36, gap = 6, w = bw * 2 + gap * 3, h = 18 + (bh + gap) * 2 + 24 + 22;
  const x = Math.round(Math.max(8, Math.min(app.width - w - 8, cx - w / 2))), y = Math.round(bottom - h);
  box(x, y, w, h, PAL.sunk);
  hit(x, y, w, h);
  b.text(`${critName(c).toUpperCase()} · MOVES`, x + gap + 2, y + 6, { size: S1, color: PAL.gold });
  const known = movesKnown(c);
  let tipMv = null;
  for (let k = 0; k < 4; k++) {
    const bx = x + gap + (k % 2) * (bw + gap), by = y + 18 + Math.floor(k / 2) * (bh + gap), mv = moveOf(c, k), have = k < known;
    const over = hit(bx, by, bw, bh), aiming = g.aim && g.aim.kind === 'move' && g.aim.slot === k;
    box(bx, by, bw, bh, !have ? '#1b1630' : aiming ? PAL.hover : over ? PAL.hover : PAL.raised, aiming);
    b.rect(bx + 2, by + 2, 4, bh - 4, have ? ELEMENTS[mv.el].color : '#4a4060');
    b.text(KEYS[k], bx + 11, by + 6, { size: S2, color: have ? PAL.gold : PAL.dim });
    b.text(have ? mv.name.toUpperCase() : `LEARNS AT LV${MOVE_LEVELS[k]}`, bx + 28, by + 7, { size: S1, color: have ? PAL.text : PAL.dim });
    if (have) b.text(`${ELEMENTS[mv.el].name} ${mv.kind}`.toUpperCase(), bx + 28, by + 21, { size: S1, color: ELEMENTS[mv.el].color });
    const cd = c.mcd[k] - s.tick;
    if (have && cd > 0) {
      const f = Math.min(1, cd / mv.cdT);
      b.rect(bx + 2, by + 2 + Math.round((bh - 4) * (1 - f)), bw - 4, Math.round((bh - 4) * f), '#00000088');
      b.text(String(Math.ceil(cd / TICK_RATE)), bx + bw - 8, by + 11, { size: S2, align: 'right', color: '#ffffff' });
    }
    const q = c.queue.filter((qq) => qq.slot === k).length;
    if (q) b.text('•'.repeat(q), bx + bw - 8, by + 24, { size: S1, align: 'right', color: PAL.gold });
    if (over) {
      tipMv = { mv, have, k, bx, by };
      if (input.pressed('Mouse0') && have) { sfx.click(); beginMove(g, me, k, -1, -1); }
    }
  }
  const ry = y + 18 + (bh + gap) * 2, bw2 = (w - gap * 4) / 3;
  const btn = (k, label, on) => {
    const bx = x + gap + k * (bw2 + gap), over = hit(bx, ry, bw2, 24);
    box(bx, ry, bw2, 24, on ? PAL.hot : over ? PAL.hover : PAL.raised, on);
    b.text(label, bx + bw2 / 2, ry + 8, { size: S1, align: 'center', color: PAL.text });
    return over && input.pressed('Mouse0');
  };
  if (btn(0, 'RECALL (F)', false)) { sfx.click(); send(g, encode.recall(i)); g.cmd = -1; }
  if (btn(1, c.auto ? 'AUTO: ON' : 'AUTO: OFF', c.auto)) { sfx.click(); send(g, encode.auto(i, !c.auto)); }
  if (btn(2, 'HEEL (H)', false)) { sfx.click(); send(g, encode.order(1 << i, ORD.FOLLOW)); }
  b.text('PICK A MOVE, THEN A TARGET · QUEUES 3', x + w / 2, ry + 31, { size: S1, align: 'center', color: PAL.dim });
  if (tipMv) {
    const t = g.hover && s.byId.get(g.hover);
    const lines = tipMv.have ? moveLines(tipMv.mv) : [`Learned at level ${MOVE_LEVELS[tipMv.k]}`, ...moveLines(tipMv.mv)];
    if (t && t.kind === K_CRIT && tipMv.mv.pow) { const wd = effWord(tipMv.mv.el, t.el); if (wd) lines.push(`!${wd} against ${critName(t)}`); }
    tooltip(b, tipMv.mv.name, lines, tipMv.bx, y - 6);
  }
}

function drawBag(g, b, me, x0, height, hit) {
  const s = g.sess.state, sz = 30, gap = 4, x = x0 + 14, y = height - 12 - (sz * 2 + gap) - 22, w = sz * 3 + gap * 2 + 12, h = sz * 2 + gap + 34;
  box(x - 6, y - 6, w, h);
  hit(x - 6, y - 6, w, h);
  coin(b, x, y - 1, 1);
  b.text(String(me.gold), x + 12, y, { size: S1, color: PAL.gold });
  b.text('BAG', x + w - 12, y, { size: S1, align: 'right', color: PAL.dim });
  const lodge = atLodge(s, me);
  let tip = null;
  me.bag.forEach((it, i) => {
    const bx = x + (i % 3) * (sz + gap), by = y + 14 + Math.floor(i / 3) * (sz + gap);
    const aiming = g.aim && g.aim.kind === 'orb' && g.aim.bag === i;
    box(bx, by, sz, sz, aiming ? PAL.hover : PAL.sunk, true);
    if (aiming) b.rectOutline(bx - 1, by - 1, sz + 2, sz + 2, PAL.gold, 2);
    b.text(String(i + 4), bx + 3, by + 3, { size: S1, color: PAL.dim });
    if (!it) return;
    sprite(b, 'i' + it.it, bx + 4, by + 4, sz - 8, sz - 8);
    if (ITEMS[it.it].stack) b.text(String(it.n), bx + sz - 3, by + sz - 11, { size: S1, align: 'right', color: '#ffffff' });
    if (hit(bx, by, sz, sz)) {
      tip = { it: it.it, x: bx };
      if (input.pressed('Mouse0')) useBag(g, me, i, -1, -1);
      if (input.pressed('Mouse2')) { if (lodge) send(g, encode.sell(i)); else fail('Sell items at a Lodge'); }
    }
  });
  if (tip) {
    const I = ITEMS[tip.it];
    tooltip(b, I.name, [I.tip, I.kind === 'orb' ? 'Click, then a weakened wild critter' : I.kind === 'held' ? 'Works while carried' : 'Used on your selected critter', ...(lodge ? ['Right-click: sell'] : [])], tip.x - 80, y - 10);
  }
}

/** The shop, only beside a Lodge; at the healing centre it also holds storage. */
function drawShop(g, b, me, width, height, hit) {
  const s = g.sess.state, base = atBase(s, me), cols = 4, isz = 36, gap = 8;
  const w = cols * (isz + gap) + gap + 16, storeRows = base ? 1 : 0;
  const h = 34 + 2 * (16 + 2 * (isz + 20)) + (storeRows ? 30 + isz + 8 : 0) + 32;
  const x = width - w - 12, y = Math.max(56, Math.round(height / 2 - h / 2 - 40));
  box(x, y, w, h);
  hit(x, y, w, h);
  b.text(base ? 'HEALING CENTRE' : 'WAYSTATION', x + 12, y + 10, { size: S2, color: PAL.gold });
  let tip = null, yy = y + 34;
  const section = (label, list) => {
    b.text(label, x + 12, yy, { size: S1, color: PAL.dim });
    list.forEach((it, k) => {
      const ix = x + 8 + gap + (k % cols) * (isz + gap), iy = yy + 14 + Math.floor(k / cols) * (isz + 20);
      const err = buyError(s, me, it), over = hit(ix, iy, isz, isz + 14);
      box(ix, iy, isz, isz, over ? PAL.hover : PAL.sunk, !over);
      sprite(b, 'i' + it, ix + 5, iy + 5, isz - 10, isz - 10);
      b.text(String(ITEMS[it].cost), ix + isz / 2, iy + isz + 4, { size: S1, align: 'center', color: err === 'Not enough gold' ? '#ff8080' : PAL.gold });
      if (over) {
        tip = { it, err, x: ix };
        if (input.pressed('Mouse0')) { if (err) fail(err); else send(g, encode.buy(it)); }
      }
    });
    yy += 16 + 2 * (isz + 20);
  };
  section('ORBS · MEDICINE', [0, 1, 2, 3, 4, 5, 6]);
  section('HELD ITEMS · WHOLE PARTY', [7, 8, 9, 10, 11, 12, 13]);
  if (base) {
    b.text(me.storage.length ? 'STORAGE · CLICK TO SWAP' : 'STORAGE · EMPTY', x + 12, yy, { size: S1, color: PAL.dim });
    me.storage.forEach((r, i) => {
      const sx = x + 8 + gap + (i % cols) * (isz + gap), sy = yy + 14;
      if (i >= cols) return;
      const over = hit(sx, sy, isz, isz);
      box(sx, sy, isz, isz, over ? PAL.hover : PAL.sunk, !over);
      sprite(b, 'c' + r.species, sx + 2, sy + 2, isz - 4, isz - 4, { flip: true });
      b.text(String(r.level), sx + isz - 3, sy + isz - 10, { size: S1, align: 'right', color: '#ffffff' });
      if (over) {
        const sp = SPECIES[r.species], c = primary(g);
        tooltip(b, `${sp.name} · Lv ${r.level}`, [`${ELEMENTS[sp.el].name} · ${RARITY[sp.rarity].name} · ${sp.role}`, sp.blurb, c ? `Swaps with ${critName(c)} (in its orb)` : 'Swaps with your selected critter'], sx - 260, sy - 6);
        if (input.pressed('Mouse0') && c) { if (c.on) fail(`Recall ${critName(c)} first`); else send(g, encode.swap(g.sel[0], i)); }
      }
    });
    yy += 30 + isz + 8;
  }
  b.text(base ? 'CRITTERS IN ORBS HEAL HERE' : 'RIGHT-CLICK BAG ITEMS TO SELL', x + w / 2, y + h - 26, { size: S1, align: 'center', color: base ? '#a8ffb8' : PAL.dim });
  b.text('B: HIDE THIS', x + w / 2, y + h - 14, { size: S1, align: 'center', color: PAL.dim });
  if (tip) {
    const I = ITEMS[tip.it];
    tooltip(b, `${I.name} (${I.cost})`, [I.tip, tip.err ? '!' + tip.err : 'Click to buy'], tip.x - 300, Math.min(app.height - 160, input.pointer.y + 40));
  }
}

/** A small card by the cursor for whatever it's over. */
function drawHoverTip(g, b) {
  const s = g.sess.state, e = g.hover && s.byId.get(g.hover);
  if (!e || !shown(g, e)) return;
  let title = '', sub = '', hint = '', hintCol = '#ffe680';
  const me = tamerOf(g);
  if (e.kind === K_CRIT) {
    title = critName(e);
    sub = [e.role === R_WILD ? 'Wild' : e.role === R_GYM ? 'Gym leader’s' : e.role === R_GUARD ? 'Academy leader’s' : e.role === R_LANE ? `${TEAM_NAMES[e.team]} lane` : `${tamerName(g, s.byId.get(e.owner))}’s`, ELEMENTS[e.el].name, `Lv ${e.level}`].join(' · ');
    if (e.role === R_WILD && me) {
      const pct = Math.floor(e.hp * 100 / e.maxhp), orb = me.bag.find((it) => it && ITEMS[it.it].kind === 'orb');
      if (pct > catchHp(e)) hint = `Weaken below ${catchHp(e)}% to catch`;
      else { hint = orb ? `Catchable! ${catchChance(e, orb.it)}% with a ${ITEMS[orb.it].name}` : 'Catchable — buy orbs at a Lodge'; hintCol = '#8affb0'; }
    } else if (e.role !== R_WILD && e.role !== R_PARTY) hint = '';
    else if (e.role === R_PARTY && e.owner !== g.tamer) hint = 'Owned — can’t be caught';
    if (e.capture) { hint = `Catching… ${e.capture.chance}%`; hintCol = PAL.gold; }
  } else if (e.kind === K_TAMER) { title = tamerName(g, e); sub = e.team === 1 ? `${RIVALS[e.k].title} · Finest Four` : 'Tamer'; }
  else if (e.kind === K_TRAINER) {
    const c = s.byId.get(e.crit);
    title = e.team === 0 ? 'Academy cadet' : 'Finest heir';
    sub = e.state === TR_MARCH && c ? `with ${critName(c)} Lv ${c.level}` : e.state === TR_RETURN ? 'heading back to the academy' : 'resting';
  } else if (e.kind === K_ACADEMY) {
    const home = s.ents.filter((o) => o.kind === K_TRAINER && o.home === e.id).length;
    title = `${TEAM_NAMES[e.team]} academy`; sub = `${home} trainers · ${isProtected(s, e) ? 'protected' : 'can be attacked'}`;
  } else if (e.kind === K_BEACON) { title = `${TEAM_NAMES[e.team]} Beacon`; sub = isProtected(s, e) ? 'protected until an inner academy falls' : 'destroy it to win!'; }
  else if (e.kind === K_LODGE) { title = e.base ? 'Healing centre' : 'Waystation'; sub = e.base ? 'walk up to heal critters in their orbs · shop' : 'shop · rest'; }
  const p = input.pointer, w = Math.max(textW(title, S1), textW(sub, S1), textW(hint, S1)) + 16, h = hint ? 46 : 34;
  const x = Math.min(app.width - w - 4, p.x + 18), y = Math.min(app.height - h - 4, p.y + 18);
  box(x, y, w, h, PAL.sunk);
  b.text(title.toUpperCase(), x + 8, y + 6, { size: S1, color: e.team === 0 ? '#9fd3ff' : e.team === 1 ? '#ff9a9a' : '#f2d08a' });
  b.text(sub, x + 8, y + 17, { size: S1, color: PAL.text });
  if (e.kind !== K_LODGE) bar(b, x + 8, y + 27, w - 16, 4, e.hp / e.maxhp, hpCol(e.hp / e.maxhp));
  if (hint) b.text(hint, x + 8, y + 34, { size: S1, color: hintCol });
}

function drawSpectatorBar(g, b, hit) {
  const x = 12, y = 12, w = 300, offline = g.kind === 'spectate', h = offline ? 74 : 46;
  box(x, y, w, h);
  hit(x, y, w, h);
  b.text('WATCHING', x + 10, y + 9, { size: S2, color: PAL.gold });
  b.text('1-8 FOLLOW · D AUTO · TAB', x + w - 10, y + 12, { size: S1, align: 'right', color: PAL.dim });
  const f = g.follow && g.sess.state.byId.get(g.follow);
  b.text((f ? `Following ${tamerName(g, f)}` : g.director ? 'Auto camera' : 'Free camera').toUpperCase(), x + 10, y + 30, { size: S1, color: PAL.text });
  if (offline) {
    const chip = (cx, label, on) => {
      const over = hit(cx, y + 44, 48, 22);
      box(cx, y + 44, 48, 22, on ? PAL.hot : over ? PAL.hover : PAL.raised, on);
      b.text(label, cx + 24, y + 51, { size: S1, align: 'center', color: PAL.text });
      return over && input.pressed('Mouse0');
    };
    if (chip(x + 10, g.sess.paused ? 'PLAY' : 'PAUSE', !!g.sess.paused)) g.sess.paused = !g.sess.paused;
    SPEEDS.forEach((sp, i) => { if (chip(x + 64 + i * 54, `${sp}X`, g.sess.speed === sp)) g.sess.speed = sp; });
  }
}

function drawScoreboard(g, b, width, height) {
  const s = g.sess.state, w = 720, h = 420, x = Math.round(width / 2 - w / 2), y = Math.round(height / 2 - h / 2 - 30);
  box(x, y, w, h, PAL.sunk);
  for (let t = 0; t < 2; t++) {
    const ty = y + 14 + t * 204;
    b.text(`${TEAM_NAMES[t]} · ${s.teams[t].kos} KO · ${s.teams[t].towers} academies taken · ${s.teams[t].badges.reduce((a, v) => a + v, 0)} badges`.toUpperCase(), x + 16, ty, { size: S1, color: TEAM_COLORS[t] });
    s.tamers.filter((tm) => tm.team === t).forEach((tm, k) => {
      const ry = ty + 18 + k * 44;
      sprite(b, `t${tm.look}_0`, x + 14, ry, 24, 36);
      b.text(tamerName(g, tm).toUpperCase(), x + 44, ry + 4, { size: S1, color: tm.id === g.tamer ? PAL.gold : PAL.text });
      b.text(`${tm.kos} KO · ${tm.catches} CAUGHT · ${tm.deaths} DOWN${tm.on ? '' : ' (DOWN)'}`, x + 44, ry + 18, { size: S1, color: PAL.dim });
      party(s, tm).forEach((c, j) => {
        const px = x + 250 + j * 130;
        sprite(b, 'c' + c.species, px, ry, 36, 36, { flip: true, color: c.hp > 0 ? '#ffffff' : '#555566' });
        b.text(critName(c).toUpperCase(), px + 40, ry + 6, { size: S1, color: RARITY[c.rarity].color });
        b.text(`LV${c.level}`, px + 40, ry + 18, { size: S1, color: PAL.text });
      });
      if (tm.storage.length) b.text(`+${tm.storage.length} STORED`, x + w - 12, ry + 12, { size: S1, align: 'right', color: PAL.dim });
    });
  }
}

function drawMinimap(g, b, x, y, sz) {
  const s = g.sess.state;
  if (!g.minimap) g.minimap = makeMinimapTexture();
  box(x - 5, y - 5, sz + 10, sz + 10);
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
      b.text(k ? `${k.chance}%` : '…', sx, sy - 4, { size: 8, weight: 900, align: 'center', color: '#ffd23f' });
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
      b.text(String(e.level), sx - w / 2 - 11, sy - 1, { size: 8, weight: 800, align: 'center', color: '#ffffff' });
      b.circle(sx + w / 2 + 6, sy + 2, 4, ELEMENTS[e.el].color);
      if (e.role === R_WILD) {
        if (e.rarity >= 2) b.text(RARITY[e.rarity].name, sx, sy - 15, { size: 8, weight: 800, align: 'center', color: RARITY[e.rarity].color });
        if (e.hp * 100 <= e.maxhp * catchHp(e) && me) {
          const pulse = 0.6 + 0.4 * Math.sin(app.time * 8);
          sprite(b, orb ? 'orb' + orb.it : 'orb0', sx + w / 2 + 12, sy - 6, 14, 14, { color: `rgba(255,255,255,${pulse})` });
        }
      }
    }
    if (tamer) b.text(tamerName(g, e).toUpperCase(), sx, sy - 12, { size: 8, weight: 700, align: 'center', color: '#ffffffcc' });
    if (big && isProtected(s, e)) b.text('protected', sx, sy - 14, { size: 8, align: 'center', color: '#ffffff88' });
  }
  scene.texts = scene.texts.filter((t) => app.time - t.t0 < 1.1);
  for (const t of scene.texts) {
    const k = (app.time - t.t0) / 1.1;
    const [sx, sy] = v.screen(t.x, t.y + k * 0.7, t.z);
    const al = Math.round((1 - k * k) * 255).toString(16).padStart(2, '0');
    const size = t.size >= 14 ? 16 : 8, u = size / 8;
    b.text(t.text.toUpperCase(), sx + u, sy + u, { size, align: 'center', color: '#000000' + al });
    b.text(t.text.toUpperCase(), sx, sy, { size, align: 'center', color: t.color + al });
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
    } else if (g.aim.kind === 'orb') range = { x: me.x / T, y: me.y / T, r: ORB_RANGE };
    else if (g.aim.kind === 'send') range = { x: me.x / T, y: me.y / T, r: THROW_RANGE };
  }
  const sel = me ? g.sel.map((i) => me.party[i]).filter(Boolean) : [];
  app.batch.flush();
  scene.draw(r3d, s, g.view, { fog: g.fog, alpha: g.sess.alpha, now: app.time, dt, me: g.tamer, sel: interactive ? sel : [], hover: g.hover, targeting, range, aimLine });
  drawBars(g);
  if (!interactive) return;
  if (g.sess.catchingUp && !g.disconnected) {
    const b = app.batch;
    box(width / 2 - 160, height / 2 - 30, 320, 60);
    b.text('CATCHING UP…', width / 2, height / 2 - 8, { size: 16, align: 'center', color: '#f4f0e6' });
    return;
  }
  const hud = drawHUD(g, width, height);
  if (g.aim) {
    const p = input.pointer;
    const label = g.aim.kind === 'orb' ? 'Throw an orb at a wild critter' : g.aim.kind === 'send' ? `Send out ${critName(s.byId.get(me.party[g.aim.member]))}` : g.aim.kind === 'order' ? 'Go! (point or target)' : moveOf(s.byId.get(me.party[g.aim.member]), g.aim.slot).name;
    shadowText(app.batch, label.toUpperCase(), p.x + 16, p.y + 14, { size: 8, color: '#ffd166' });
    shadowText(app.batch, 'RIGHT-CLICK: CANCEL', p.x + 16, p.y + 26, { size: 8, color: '#9c95bd' });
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
  const h = 30 + lines.length * 20, y = 100;
  box(width / 2 - 260, y, 520, h);
  lines.forEach((t, i) => b.text(t.toUpperCase(), width / 2, y + 12 + i * 22, { size: i === 0 ? 16 : 8, align: 'center', color: i === 0 ? '#ffd166' : '#f4f0e6' }));
}

function gameOverlay(g) {
  const s = g.sess.state;
  if (g.ended) {
    const won = s.winner === 0;
    const title = s.over ? (s.winner < 0 ? 'Draw' : g.slot < 0 ? `${TEAM_NAMES[s.winner]} win` : won ? 'Victory!' : 'Defeat') : 'Match over';
    ui.panel('over', { w: 480, title, overlay: true }, () => {
      ui.label(s.over ? (s.winner < 0 ? 'Time ran out.' : won ? 'The Finest Four’s Beacon is shattered. Well played, tamers!' : 'Our Beacon has fallen.') : 'The match has ended.', { dim: true, size: 8 });
      for (const tm of s.tamers.filter((t) => t.team === 0)) {
        ui.selectable(tamerName(g, tm), tm.id === g.tamer, { id: 't' + tm.id, right: `${tm.catches} caught · ${tm.kos} KO · ${party(s, tm).map((c) => `${critName(c)} ${c.level}`).join(', ')}` });
      }
      ui.label(`Badges: ${s.teams[0].badges.map((v, i) => (v ? GYMS[i].badge : null)).filter(Boolean).join(', ') || 'none'}`, { dim: true, size: 8 });
      ui.label(`Game time ${fmtTime(s.tick)} · ${DIFFICULTY[s.diff].name}`, { dim: true, size: 8 });
      if (g.kind === 'online' && !g.result) ui.label('Waiting for the server to confirm…', { dim: true, size: 8 });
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
      volumeSliders();
      if (isOffline(g)) {
        if (ui.button(g.sess.paused ? 'Unpause' : 'Pause')) g.sess.paused = !g.sess.paused;
        const speeds = g.kind === 'spectate' ? SPEEDS : [1, 1.5, 2];
        ui.row(speeds.length, () => { for (const sp of speeds) if (ui.button(sp === g.sess.speed ? `[${sp}x]` : `${sp}x`)) g.sess.speed = sp; });
      }
      if (g.slot >= 0 && !s.over && g.kind === 'online' && ui.button('Leave (a bot takes over)')) { g.sess.send(encode.surrender()); g.menu = false; }
      if (ui.button(isOffline(g) ? 'Quit to menu' : 'Leave match')) leaveMatch(g);
      ui.label(g.slot < 0 ? '1-8: follow a tamer · D: auto camera · Tab: scores' + (g.kind === 'spectate' ? ' · P: pause · -/+: speed' : '') : CONTROLS_SHORT, { dim: true, size: 8 });
    });
  }
}
const CONTROLS_SHORT = 'Right-click: walk / attack · click a card or 1-3: critter menu · Q W E R: moves · F: send out / recall · 4-9: bag · Tab: scores';

function leaveMatch(g) {
  const offline = isOffline(g);
  endGame();
  if (offline) screen = client.connected ? 'menu' : 'connecting';
  else act(async () => { await client.leaveRoom(); screen = 'menu'; });
}

// --- menus ---------------------------------------------------------------------------------------------

function drawTitle(width, y) {
  const b = app.batch;
  b.text('WILDBOUND', width / 2 + 4, y + 5, { size: 64, weight: 900, align: 'center', color: '#00000088' });
  b.text('WILDBOUND', width / 2, y, { size: 64, weight: 900, align: 'center', color: '#ffd23f' });
  b.text('Catch critters · win badges · break the Finest Four’s Beacon', width / 2, y + 78, { size: 16, align: 'center', color: '#e8f0ff' });
}

function menuScreen(width, height) {
  drawTitle(width, height * 0.07);
  ui.panel('menu', { w: 380, y: 70 }, () => {
    const acc = id.account;
    ui.label(acc ? `Tamer ${acc.name}` : '', { dim: true, align: 'center' });
    if (ui.button('Play Solo (with bot allies)', { primary: true })) screen = 'solo';
    ui.label('Co-op online · up to 4 tamers vs the Finest Four', { dim: true, size: 8 });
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
    volumeSliders();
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
    ui.bevel(Math.round(x), r.y, Math.round(w), r.h, on ? PAL.hover : over ? PAL.raised : PAL.sunk, !on);
    if (on) b.rectOutline(Math.round(x) - 1, r.y - 1, Math.round(w) + 2, r.h + 2, PAL.gold, 2);
    sprite(b, 'c' + sp, x + w / 2 - 48, r.y + 6, 96, 96, { flip: true });
    b.text(S.name.toUpperCase(), x + w / 2, r.y + 106, { size: 8, align: 'center', color: PAL.text });
    const ew = textW(ELEMENTS[S.el].name.toUpperCase(), 8) + 6;
    elChip(b, S.el, Math.round(x + w / 2 - ew / 2), r.y + 124);
    if (over && input.pressed('Mouse0')) out = i;
  });
  const S = SPECIES[STARTERS[Math.max(0, current)]];
  ui.label(`${S.name}: ${S.role} — ${S.blurb}`, { dim: true, size: 8 });
  ui.label(S.moves.map((k, i) => `${KEYS[i]} ${MOVES[k].name}`).join(' · '), { size: 8, color: '#ffe680' });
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
  const w = (r.w - 120 - 18) / 4;
  for (let i = 0; i < 4; i++) {
    const x = r.x + i * (w + 6), on = tpl === i;
    const over = p.x >= x && p.x < x + w && p.y >= r.y && p.y < r.y + r.h;
    ui.bevel(Math.round(x), r.y, Math.round(w), r.h, on ? PAL.hover : over ? PAL.raised : PAL.sunk, !on);
    if (on) b.rectOutline(Math.round(x) - 1, r.y - 1, Math.round(w) + 2, r.h + 2, PAL.gold, 2);
    const look = i * LOOKS.palettes + pal, f = Math.floor(app.time * 2) % 4 === 3 ? 4 : 0;
    sprite(b, `t${look}_${f}`, x + w / 2 - 24, r.y + 4, 48, 72);
    b.text(TEMPLATE_NAMES[i].toUpperCase(), x + w / 2, r.y + 78, { size: 8, align: 'center', color: PAL.text });
    if (over && input.pressed('Mouse0')) out = look;
  }
  for (let j = 0; j < 4; j++) {
    const x = r.x + r.w - 110 + (j % 2) * 56, y = r.y + 4 + Math.floor(j / 2) * 44, on = pal === j;
    const over = p.x >= x && p.x < x + 50 && p.y >= y && p.y < y + 40;
    ui.bevel(x, y, 50, 40, PALETTE_COLORS[j], false);
    if (on || over) b.rectOutline(x - 1, y - 1, 52, 42, on ? PAL.gold : '#ffffff', 2);
    if (over && input.pressed('Mouse0')) out = tpl * LOOKS.palettes + j;
  }
  return out;
}

function soloScreen() {
  ui.panel('solo', { w: 560, title: 'Play Solo' }, () => {
    ui.label(`You against ${RIVALS[0].name} ${RIVALS[0].title} of the Finest Four. Pick your first partner:`, { dim: true, size: 8 });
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
    if (room.private) ui.label(`Share the code ${room.code} with your friends.`, { dim: true, size: 8 });
    if (meta.result) ui.label(`Last match: ${meta.result.winner === 0 ? 'victory' : meta.result.winner === 1 ? 'defeat' : 'draw'} (${meta.result.reason})`, { dim: true, size: 8 });
    ui.label(`Tamers (${room.players.length}/${room.max}) — one of the Finest Four rises for each of you`, { size: 8, color: TEAM_COLORS[0] });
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
      else ui.label(`Difficulty: ${DIFFICULTY[diff].name} (the host chooses)`, { dim: true, size: 8 });
    }
    if (room.phase === 'playing') ui.label('Match in progress.', { color: theme.colors.accent, align: 'center' });
    else if (meta.countdown > 0) ui.label(`Starting in ${Math.ceil(meta.countdown)}…`, { color: theme.colors.focus, align: 'center', size: 16, weight: 800 });
    else ui.label('Ready up to start.', { dim: true, size: 8, align: 'center' });
    ui.row(me && me.id === meta.host && room.private ? 3 : 2, () => {
      if (me && room.phase === 'lobby' && ui.button(me.ready ? 'Not ready' : 'Ready', { primary: !me.ready })) client.send('ready', { ready: !me.ready });
      if (me && me.id === meta.host && room.private && room.phase === 'lobby' && ui.button('Start')) client.send('start');
      if (ui.button('Leave') || ui.back()) act(async () => { await client.leaveRoom(); screen = 'menu'; });
    });
  });
}

function controlsScreen() {
  ui.panel('controls', { w: 640, title: 'How to Play' }, () => {
    ui.label('You are a tamer: you carry up to three critters in orbs, send them out to fight, and call them back. Academy trainers march down the west and south lanes with their critters, and walk home to their academy when it is knocked out; destroy the Finest Four’s two academies in a lane, then their Beacon. About 30 minutes a match.', { size: 8, dim: true });
    const rows = [
      ['Walk / attack', 'Right-click ground / an enemy (your selected critters attack)'],
      ['Party cards', 'Click a card or press 1 2 3: moves and recall when it is near you'],
      ['Send out', 'Click a shut orb, then the ground · F: at the cursor'],
      ['Catch', 'Click an empty orb, then a weakened wild critter'],
      ['Moves', 'Q W E R or the card menu, then a target — queue up to three'],
      ['Orders', 'A then click: go there / attack · H: heel · T: auto moves · S: stop'],
      ['Bag', '4-9 or click: orbs (then a wild critter), potions, revives'],
      ['Lodges', 'The shop opens beside a Lodge (B hides it) · the healing centre at base heals critters in orbs'],
      ['Camera', 'Edges / arrows / middle-drag / wheel · Space: you · Y: lock'],
      ['Music', 'M: on / off (it changes for roaming, long grass and battles)'],
    ];
    for (const [a, k] of rows) ui.selectable(a, false, { id: a, right: k });
    ui.label('Catching: weaken a wild critter in the long grass below 40% health, then throw an orb from an empty party card. Orbs are expensive (a Lure Orb is about four minutes of earnings), and a throw uses the orb up even if the critter breaks free. Better orbs and weaker targets catch more often. Rare critters glow blue, legendaries appear at the central shrine.', { size: 8, dim: true });
    ui.label('Elements: moves deal 150% against elements they are strong against and 65% against resistant ones (Ember > Leaf, Tide > Ember, Leaf > Tide, Volt > Tide…). Win gym battles for badges that boost your whole team.', { size: 8, dim: true });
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
  client, get G() { return G; }, get attract() { return attract; }, get screen() { return screen; }, go: (v) => { screen = v; }, startSolo, startSpectate, solo, encode, scene, music, app,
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
    if (showDebug) app.batch.text(`fps ${Math.round(1 / Math.max(dt, 1e-3))} ents ${G.sess.state.ents.length} tick ${G.sess.state.tick}`, 10, 10, { size: 8, color: '#9fffd0' });
  } else {
    if (screen === 'game') screen = client.connected ? 'menu' : 'connecting';
    attractFrame(width, height, dt);
    switch (screen) {
      case 'connecting':
        drawTitle(width, height * 0.1);
        ui.panel('connecting', { w: 340 }, () => {
          if (connectError) {
            ui.label('Could not connect', { weight: 800 });
            ui.label(connectError, { dim: true, size: 8 });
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
  if (statusMsg) ui.panel('status', { w: 420, anchor: 'top', background: true, padding: 10 }, () => ui.label(statusMsg, { align: 'center', size: 8 }));
});
