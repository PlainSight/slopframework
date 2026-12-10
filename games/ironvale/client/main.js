// Ironvale client: menus, skirmish vs CPU, online 1v1 over the lockstep relay,
// observers (who fast-forward through the turn log when joining mid-match),
// and the RTS interface (selection, commands, build placement, HUD).
import {
  createApp, GameClient, identity, AccountWidget, LockstepSession, LocalLockstep, Texture,
  createTheme, defaultTheme,
} from '../lib/slop/index.js';
import { ironvaleSim, K_UNIT, K_BLD, K_ORE, K_VENT, O_IDLE, O_CONSTRUCT, canPlace, techOK, placings } from './sim.js';
import { encode } from './cmd.js';
import { T, UNITS, BLDS, RACES, SLOT_COLORS, TICK_RATE, TICKS_PER_TURN, WORKER, B_EXTRACT, buildList } from './defs.js';
import { CPU } from './ai.js';
import { View, Fog, FX, Minimap, drawWorld, drawUnitBody, hpBar, initSprites, buildingBox, unitLift } from './render.js';

const theme = createTheme(defaultTheme, {
  font: '"Segoe UI", system-ui, sans-serif',
  radius: 4,
  colors: {
    panel: '#161b14f2', panelBorder: '#e8a33d55', primary: '#c7782a', primaryHover: '#e08e3a', accent: '#7ed957',
    focus: '#ffd23f', button: '#2a3126', buttonHover: '#36402f', selection: '#e8a33d44', title: '#f3e2c2',
  },
});
const app = await createApp({ clearColor: [0.04, 0.06, 0.04], theme });
const { ui, input, audio, gl } = app;
const id = identity();
const client = new GameClient({ game: 'ironvale' });
const account = new AccountWidget(id);
const BAR = 168; // HUD bar height
initSprites(gl, Texture);

// --- app state ------------------------------------------------------------------------

/** @type {'connecting'|'menu'|'skirmish'|'lobby'|'rooms'|'leaderboard'|'controls'|'account'|'game'} */
let screen = 'connecting';
let connectError = '';
let statusMsg = '';
let busy = false;
let joinCode = '';
let rooms = [];
let leaderboard = null;
/** Skirmish setup. cpuRace -1 = random per CPU. */
const skirmish = { mode: '1v1', race: 0, cpuRace: -1, level: 'normal' };
/** Match modes: room kind on the server, players, teams by slot (null = everyone for themselves). */
const MODES = {
  '1v1': { kind: 'match', label: '1v1', players: 2, teams: null },
  '2v2': { kind: 'team', label: '2v2', players: 4, teams: [0, 1, 0, 1] },
  ffa3: { kind: 'ffa', label: 'FFA (3)', players: 3, teams: null },
  ffa4: { kind: 'ffa', label: 'FFA (4)', players: 4, teams: null },
};
const KIND_LABEL = { match: '1v1', team: '2v2', ffa: 'Free-for-all' };
let onlineMode = 'match';
let showDebug = false;

/** The match being shown (local, online, observed, or the menu's attract game). */
let G = null;
/** Background CPU-vs-CPU game behind the menus. */
let attract = null;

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

async function act(fn) {
  if (busy) return;
  busy = true;
  statusMsg = '';
  try { await fn(); } catch (e) { statusMsg = e.message || String(e); }
  busy = false;
}

client.on('reconnecting', () => { if (!(G && G.disconnected)) statusMsg = 'Connection lost — reconnecting…'; });
client.on('open', (welcome) => {
  statusMsg = '';
  // We were in a match when the connection dropped. If the server isn't
  // holding our slot any more (the match ended, or we were away too long), it's over.
  if (G && G.disconnected && !welcome.rejoin) { endGame(); screen = 'menu'; statusMsg = 'The match ended while you were disconnected.'; }
});
client.on('rejoinfailed', (e) => { if (G && G.disconnected) { endGame(); screen = 'menu'; } statusMsg = `Could not rejoin: ${e.message}`; });
client.on('room', (r) => {
  if (r) return;
  if (screen === 'lobby') screen = 'menu';
  if (!G || G.kind === 'cpu' || G.kind === 'attract') return;
  // Connection dropped mid-match: keep the game on screen while we reconnect and rejoin
  // (the server pauses the match for up to a minute). Observers just leave.
  if (!client.connected && G.kind === 'online' && !G.sess.ended && !G.sess.state.over) { G.disconnected = true; return; }
  endGame();
});
// A lockstep match starts (or we joined one as an observer): create the
// session right away so no turns are missed.
client.on('ls.start', (start) => startOnline(start));

// --- sound ----------------------------------------------------------------------------------

let lastShotSfx = 0;
const sfx = {
  shot: (kind) => {
    const now = performance.now();
    if (now - lastShotSfx < 45) return;
    lastShotSfx = now;
    if (kind === 'melee') audio.noise({ duration: 0.05, volume: 0.05, freq: 900 });
    else if (kind === 'shell') audio.tone({ freq: 110, duration: 0.25, volume: 0.08, type: 'sawtooth', slide: 0.5 });
    else audio.noise({ duration: 0.04, volume: 0.05, freq: 2600 });
  },
  boom: (big) => audio.noise({ duration: big ? 0.6 : 0.25, volume: big ? 0.16 : 0.08, freq: big ? 220 : 500 }),
  ready: () => [0, 7].forEach((st, i) => audio.tone({ freq: 660 * 2 ** (st / 12), duration: 0.08, delay: i * 0.07, volume: 0.07, type: 'triangle' })),
  built: () => [0, 4, 7].forEach((st, i) => audio.tone({ freq: 523 * 2 ** (st / 12), duration: 0.1, delay: i * 0.08, volume: 0.08, type: 'triangle' })),
  error: () => audio.tone({ freq: 180, duration: 0.15, volume: 0.08, type: 'square' }),
  click: () => audio.tone({ freq: 900, duration: 0.03, volume: 0.04, type: 'square' }),
  alert: () => [0, 0].forEach((_, i) => audio.tone({ freq: 440, duration: 0.12, delay: i * 0.18, volume: 0.1, type: 'square' })),
  win: () => [0, 4, 7, 12].forEach((st, i) => audio.tone({ freq: 523 * 2 ** (st / 12), duration: 0.2, delay: i * 0.14, volume: 0.1, type: 'triangle' })),
  lose: () => [7, 3, 0].forEach((st, i) => audio.tone({ freq: 330 * 2 ** (st / 12), duration: 0.3, delay: i * 0.2, volume: 0.1, type: 'triangle' })),
};

// --- game setup -------------------------------------------------------------------------------

function newGame(kind, sess, slot, names) {
  const s = sess.state;
  const g = {
    kind, sess, slot, names, cpus: [],
    view: new View(), fog: new Fog(s.W, s.H), fx: new FX(), minimap: new Minimap(gl, Texture),
    /** @type {Set<number>} */ sel: new Set(), groups: new Array(10).fill(null).map(() => []),
    mode: /** @type {null|'attack'|'build'|'rally'} */ (null), buildType: -1, buildMenu: false,
    angles: new Map(), msgs: [], pings: [], markers: [],
    ended: false, reported: false, result: null, menu: false,
    drag: null, pan: null, lastClick: { t: 0, id: -1 }, lastGroup: { n: -1, t: 0 },
    vision: -1, hover: -1, lastAlert: -10, fogDirty: true, minimapAt: 0, seenOver: false,
    /** we were eliminated but the match goes on */ out: false, outShown: false,
  };
  sess.on('tick', () => onTick(g));
  // Start the camera on our base (observers: player 1's).
  const home = s.ents.find((e) => e.kind === K_BLD && e.owner === Math.max(0, slot));
  g.view.w = app.width; g.view.h = app.height;
  if (home) g.view.centerOn(home.x, home.y, BAR);
  return g;
}

function startCPU() {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const mode = MODES[skirmish.mode];
  const me = id.account ? id.account.name : 'You';
  const races = [skirmish.race], slots = [{ slot: 0, id: 'me', name: me }];
  for (let i = 1; i < mode.players; i++) {
    races.push(skirmish.cpuRace >= 0 ? skirmish.cpuRace : Math.random() < 0.5 ? 0 : 1);
    const ally = mode.teams && mode.teams[i] === mode.teams[0];
    slots.push({ slot: i, id: 'cpu' + i, name: `${ally ? 'Ally' : 'CPU'} ${i} (${skirmish.level})` });
  }
  const params = { seed, races, teams: mode.teams || races.map((_, i) => i), mode: skirmish.mode };
  const sess = new LocalLockstep(ironvaleSim, { params, slots, slot: 0, tickRate: TICK_RATE, ticksPerTurn: TICKS_PER_TURN });
  endGame();
  G = newGame('cpu', sess, 0, slots.map((s) => s.name));
  for (let i = 1; i < mode.players; i++) G.cpus.push(new CPU(i, skirmish.level));
  screen = 'game';
}

function startOnline(start) {
  endGame();
  const sess = new LockstepSession(client, ironvaleSim, start, { ticksPerTurn: TICKS_PER_TURN });
  G = newGame(start.slot < 0 ? 'watch' : 'online', sess, start.slot, start.slots.map((s) => s.name));
  sess.on('desync', () => pushMsg('Desync detected — this match may not be rated.', '#ff8a5c'));
  sess.on('end', (res) => { if (G && G.sess === sess) G.result = res; });
  screen = 'game';
}

function endGame() {
  if (!G) return;
  G.sess.dispose();
  G = null;
}

function startAttract() {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const mode = MODES[['1v1', '1v1', '2v2', 'ffa4'][Math.floor(Math.random() * 4)]];
  const races = [], slots = [];
  for (let i = 0; i < mode.players; i++) { races.push(Math.random() < 0.5 ? 0 : 1); slots.push({ slot: i, id: 'p' + i, name: 'P' + (i + 1) }); }
  const params = { seed, races, teams: mode.teams || races.map((_, i) => i) };
  const sess = new LocalLockstep(ironvaleSim, { params, slots, slot: -1, tickRate: TICK_RATE, ticksPerTurn: TICKS_PER_TURN });
  sess.speed = 2;
  attract = newGame('attract', sess, -1, slots.map((x) => x.name));
  attract.cpus = slots.map((x) => new CPU(x.slot, 'hard'));
  attract.view.zoom = 0.8;
}

// --- per-tick: events, CPU, fog -----------------------------------------------------------------

function onTick(g) {
  const s = g.sess.state;
  for (const c of g.cpus) for (const d of c.think(s)) g.sess.send(d, c.slot);
  // Put our starting workers to work on the nearest ore.
  if (!g.autoGather && g.slot >= 0 && g.kind !== 'attract' && !(g.sess.replayTurns > 0)) {
    g.autoGather = true;
    const ws = s.ents.filter((e) => e.alive && e.kind === K_UNIT && e.owner === g.slot);
    let ore = null, bd = Infinity;
    for (const e of s.ents) if (e.alive && e.kind === K_ORE && ws.length) { const d = Math.hypot(e.x - ws[0].x, e.y - ws[0].y); if (d < bd) { bd = d; ore = e; } }
    if (ore && ws.length) g.sess.send(encode.gather(ws.map((w) => w.id), ore.id, false));
  }
  g.fogDirty = true;
  if (g.sess.catchingUp) return;
  const mine = (o) => o === g.slot;
  for (const ev of s.events) {
    switch (ev.k) {
      case 'shot': {
        g.fx.shot(s, ev);
        const a = s.ents[ev.a];
        if (a) g.angles.set(a.id, Math.atan2(ev.y - a.y, ev.x - a.x));
        if (onScreen(g, ev.x, ev.y) && g.kind !== 'attract') sfx.shot(a && UNITS[a.type].range > 200 ? (UNITS[a.type].splash && a.type === 3 ? 'shell' : 'gun') : 'melee');
        const t = s.ents[ev.t];
        if (t && mine(t.owner) && !onScreen(g, t.x, t.y) && app.time - g.lastAlert > 8) {
          g.lastAlert = app.time;
          g.pings.push({ x: t.x, y: t.y, t: app.time });
          pushMsg(t.kind === K_BLD ? 'Your base is under attack!' : 'Your forces are under attack!', '#ff8a5c');
          sfx.alert();
        }
        break;
      }
      case 'die':
        g.fx.death(ev);
        g.sel.delete(ev.id);
        if (onScreen(g, ev.x, ev.y) && g.kind !== 'attract' && (ev.kind === K_UNIT || ev.kind === K_BLD)) sfx.boom(ev.kind === K_BLD);
        break;
      case 'err': if (mine(ev.p)) { pushMsg(ev.msg, '#ff6b6b'); sfx.error(); } break;
      case 'trained': if (mine(ev.owner)) sfx.ready(); break;
      case 'built': if (mine(ev.owner)) { sfx.built(); pushMsg(`${BLDS[ev.type].name} complete`, '#7ed957'); } break;
      case 'morph': g.sel.delete(ev.id); break;
      case 'out':
        if (ev.p === g.slot) { g.out = true; g.sel.clear(); g.mode = null; }
        else if (g.kind !== 'attract') pushMsg(`${g.names[ev.p]} has been eliminated`, SLOT_COLORS[ev.p]);
        break;
      case 'over': break;
    }
  }
}

function pushMsg(text, color = '#ffffff') {
  if (!G) return;
  G.msgs.push({ text, color, t: app.time });
  if (G.msgs.length > 4) G.msgs.shift();
}

const onScreen = (g, x, y) => { const v = g.view, px = v.px(x, y), py = v.py(x, y); return px > -20 && py > -20 && px < v.w + 20 && py < v.h - BAR + 20; };

// --- helpers ------------------------------------------------------------------------------------

const ent = (g, i) => g.sess.state.ents[i];
const isMine = (g, e) => e && e.owner === g.slot && g.slot >= 0 && !g.out;
/** Is e an enemy of the local player (anything owned, for observers)? */
const isEnemy = (g, e) => e && e.owner >= 0 && (g.slot < 0 || e.team !== g.sess.state.players[g.slot].team);
/** Slots on the local player's team (including themselves). */
const allies = (g) => (g.slot < 0 ? [] : g.sess.state.players.map((P, i) => (P.team === g.sess.state.players[g.slot].team ? i : -1)).filter((i) => i >= 0));
const teamOf = (g, slot) => g.sess.state.players[slot].team;
/** Display name of a winning team. */
function winnerName(g, team) {
  const s = g.sess.state;
  const names = s.players.map((P, i) => (P.team === team ? g.names[i] : null)).filter(Boolean);
  return names.join(' & ');
}
function selected(g) {
  const out = [];
  for (const i of g.sel) { const e = ent(g, i); if (e && e.alive && !(e.kind === K_UNIT && e.inside && !isMine(g, e))) out.push(e); else g.sel.delete(i); }
  return out;
}
const myUnits = (g) => selected(g).filter((e) => e.kind === K_UNIT && isMine(g, e));
const myBlds = (g) => selected(g).filter((e) => e.kind === K_BLD && isMine(g, e));

/** Entity under the screen point (units first, by their sprite), or null. */
function pick(g, px, py) {
  const s = g.sess.state, v = g.view, a = g.sess.alpha, z = v.zoom;
  let best = null, bd = Infinity;
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_UNIT || e.inside || !g.fog.sees(e)) continue;
    const x = e.px + (e.x - e.px) * a, y = e.py + (e.y - e.py) * a;
    // Sprite body: centred about 14 px above the feet.
    const ex = v.px(x, y), ey = v.py(x, y) - (unitLift(e.type) + 14) * z;
    const r = Math.max(14, (UNITS[e.type].radius / T) * 40) * z;
    const d = Math.hypot((ex - px) * 1.1, ey - py);
    if (d < r && d < bd) { bd = d; best = e; }
  }
  if (best) return best;
  // Buildings: their screen block (front ones first); then resources on the ground.
  let bb = null, bdep = -Infinity;
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_BLD || !g.fog.sees(e)) continue;
    const r = buildingBox(v, e);
    if (px >= r.x0 && px <= r.x1 && py >= r.y0 && py <= r.y1 && e.tx + e.ty > bdep) { bdep = e.tx + e.ty; bb = e; }
  }
  if (bb) return bb;
  const wx = v.wx(px, py) / T, wy = v.wy(px, py) / T;
  for (const e of s.ents) {
    if (!e.alive || (e.kind !== K_ORE && e.kind !== K_VENT)) continue;
    const m = e.kind === K_ORE ? 0.4 : 0;
    if (wx >= e.tx - m && wx < e.tx + e.w + m && wy >= e.ty - m && wy < e.ty + e.h + m && g.fog.sees(e)) return e;
  }
  return null;
}

function send(g, data) {
  // No orders while the match is paused (they would all land at once on resume).
  if (g.slot < 0 || g.out || g.disconnected || g.sess.paused) return;
  g.sess.send(data);
}

function centerOnSelection(g) {
  const sel = selected(g);
  if (!sel.length) return;
  g.view.centerOn(sel.reduce((n, e) => n + e.x, 0) / sel.length, sel.reduce((n, e) => n + e.y, 0) / sel.length, BAR);
}

// --- commands ---------------------------------------------------------------------------------------

function smartCommand(g, px, py, queue) {
  const s = g.sess.state;
  const wx = Math.round(g.view.wx(px, py)), wy = Math.round(g.view.wy(px, py));
  if (wx < 0 || wy < 0 || wx >= s.W * T || wy >= s.H * T) return;
  const units = myUnits(g), blds = myBlds(g);
  const t = pick(g, px, py);
  if (units.length) {
    const ids = units.map((u) => u.id);
    const workers = units.filter((u) => UNITS[u.type].role === WORKER).map((u) => u.id);
    if (t && isEnemy(g, t) && t.kind !== K_ORE) {
      const tAir = t.kind === K_UNIT && UNITS[t.type].air;
      const can = units.filter((u) => (tAir ? UNITS[u.type].hitsAir : UNITS[u.type].hitsGround));
      if (can.length) send(g, encode.attack(can.map((u) => u.id), t.id, queue));
      const rest = ids.filter((i) => !can.some((u) => u.id === i));
      if (rest.length) send(g, encode.move(rest, wx, wy, queue));
      g.markers.push({ x: t.x, y: t.y, t: app.time, c: '#ff4f4f' });
      return;
    }
    const isRes = t && (t.kind === K_ORE || (t.kind === K_BLD && isMine(g, t) && BLDS[t.type].role === B_EXTRACT && t.done));
    if (isRes && workers.length) {
      send(g, encode.gather(workers, t.id, queue));
      const rest = ids.filter((i) => !workers.includes(i));
      if (rest.length) send(g, encode.move(rest, wx, wy, queue));
      g.markers.push({ x: t.x, y: t.y, t: app.time, c: '#5fd3ff' });
      return;
    }
    if (t && t.kind === K_BLD && isMine(g, t) && !t.done && workers.length && s.players[g.slot].race === 0) {
      send(g, encode.build(workers[0], t.type, t.tx, t.ty, queue));
      return;
    }
    send(g, encode.move(ids, wx, wy, queue));
    g.markers.push({ x: wx, y: wy, t: app.time, c: '#7dff7d' });
    return;
  }
  if (blds.length) setRally(g, px, py);
}

function setRally(g, px, py) {
  const blds = myBlds(g).filter((b) => BLDS[b.type].trains.length);
  if (!blds.length) return;
  const wx = Math.round(g.view.wx(px, py)), wy = Math.round(g.view.wy(px, py));
  const t = pick(g, px, py);
  const target = t && (t.kind === K_ORE || (t.kind === K_BLD && isMine(g, t) && BLDS[t.type].role === B_EXTRACT)) ? t.id : -1;
  send(g, encode.rally(blds.map((b) => b.id), wx, wy, target));
  g.markers.push({ x: wx, y: wy, t: app.time, c: '#ffd23f' });
}

function attackAt(g, px, py, queue) {
  const units = myUnits(g);
  if (!units.length) return;
  const t = pick(g, px, py);
  const ids = units.map((u) => u.id);
  if (t && isEnemy(g, t)) send(g, encode.attack(ids, t.id, queue));
  else send(g, encode.amove(ids, Math.round(g.view.wx(px, py)), Math.round(g.view.wy(px, py)), queue));
  g.markers.push({ x: g.view.wx(px, py), y: g.view.wy(px, py), t: app.time, c: '#ff4f4f' });
}

/** Tile origin for placing building type b with the cursor at (px, py). */
function placeTile(g, b, px, py) {
  const d = BLDS[b];
  const s = g.sess.state;
  let tx = Math.round(g.view.wx(px, py) / T - d.w / 2), ty = Math.round(g.view.wy(px, py) / T - d.h / 2);
  if (d.role === B_EXTRACT) {
    // Snap to the nearest vent.
    let best = null, bd = Infinity;
    for (const e of s.ents) if (e.alive && e.kind === K_VENT) { const dd = Math.hypot(e.tx - tx, e.ty - ty); if (dd < bd) { bd = dd; best = e; } }
    if (best && bd < 4) { tx = best.tx; ty = best.ty; }
  }
  return [tx, ty];
}

function placementError(g, b, tx, ty) {
  const s = g.sess.state, d = BLDS[b], P = s.players[g.slot];
  for (let y = ty; y < ty + d.h; y++) for (let x = tx; x < tx + d.w; x++) if (x < 0 || y < 0 || x >= s.W || y >= s.H || !g.fog.explored[y * s.W + x]) return 'Unexplored';
  return canPlace(s, g.slot, b, tx, ty) || techOK(s, g.slot, b) || (P.ore < d.ore ? 'Not enough ore' : P.flux < d.flux ? 'Not enough flux' : '');
}

function placeBuilding(g, px, py, queue) {
  const b = g.buildType;
  const [tx, ty] = placeTile(g, b, px, py);
  const err = placementError(g, b, tx, ty);
  if (err) { pushMsg(err, '#ff6b6b'); sfx.error(); return false; }
  const workers = myUnits(g).filter((u) => UNITS[u.type].role === WORKER && u.order.t !== O_CONSTRUCT);
  if (!workers.length) return false;
  const cx = (tx + BLDS[b].w / 2) * T, cy = (ty + BLDS[b].h / 2) * T;
  workers.sort((a, c) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(c.x - cx, c.y - cy));
  send(g, encode.build(workers[0].id, b, tx, ty, queue));
  sfx.click();
  return true;
}

// --- command card --------------------------------------------------------------------------------

/**
 * Buttons for the current selection.
 * @returns {{key: string, label: string, icon?: any, ore?: number, flux?: number, tip: string, err?: string, run: () => void}[]}
 */
function cardButtons(g) {
  if (g.slot < 0 || g.out) return [];
  const s = g.sess.state, P = s.players[g.slot];
  const units = myUnits(g), blds = myBlds(g);
  const out = [];
  if (units.length) {
    const workers = units.filter((u) => UNITS[u.type].role === WORKER);
    if (g.buildMenu && workers.length) {
      for (const b of buildList(P.race)) {
        const d = BLDS[b];
        out.push({ key: d.key, label: d.name, bld: b, ore: d.ore, flux: d.flux, tip: d.desc, err: techOK(s, g.slot, b), run: () => { g.mode = 'build'; g.buildType = b; } });
      }
      out.push({ key: 'Escape', label: 'Back', tip: 'Back to commands', run: () => { g.buildMenu = false; } });
      return out;
    }
    out.push({ key: 'M', label: 'Move', tip: 'Move, ignoring enemies (or right-click)', run: () => { g.mode = 'move'; } });
    out.push({ key: 'S', label: 'Stop', tip: 'Stop and stand ground', run: () => send(g, encode.stop(units.map((u) => u.id))) });
    out.push({ key: 'H', label: 'Hold', tip: 'Hold position: attack only what is in range', run: () => send(g, encode.hold(units.map((u) => u.id))) });
    out.push({ key: 'A', label: 'Attack', tip: 'Attack-move: fight anything on the way', run: () => { g.mode = 'attack'; } });
    if (workers.length) {
      out.push({ key: 'G', label: 'Gather', tip: 'Gather from an ore node or your extractor', run: () => { g.mode = 'gather'; } });
      out.push({ key: 'B', label: 'Build', tip: 'Build a structure', run: () => { g.buildMenu = true; } });
    }
    return out;
  }
  if (blds.length) {
    const b = blds[0];
    if (!b.done) {
      out.push({ key: 'Escape', label: 'Cancel', tip: 'Cancel construction (75% refund)', run: () => send(g, encode.cancel(b.id)) });
      return out;
    }
    const d = BLDS[b.type];
    for (const t of d.trains) {
      const u = UNITS[t];
      out.push({ key: u.key, label: u.name, unit: t, ore: u.ore, flux: u.flux, supply: u.supply, tip: u.desc, run: () => {
        // Queue at the least busy selected building of this type.
        const cands = blds.filter((x) => x.done && x.type === b.type).sort((x, y) => x.prod.length - y.prod.length);
        send(g, encode.train(cands[0].id, t));
      } });
    }
    if (d.trains.length) {
      out.push({ key: 'Y', label: 'Rally', tip: 'Set where new units go (or right-click)', run: () => { g.mode = 'rally'; } });
      if (b.prod.length) out.push({ key: 'Escape', label: 'Cancel', tip: 'Cancel the last queued unit (full refund)', run: () => send(g, encode.cancel(b.id)) });
    }
  }
  return out;
}

// --- input ----------------------------------------------------------------------------------------

const DIGITS = ['Digit0', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9'];
// Keep the browser's hands off our hotkeys: Ctrl/Cmd+digit (switch tab),
// F1 (help), F3 (find), F10 (menu bar).
input.capture('F1', 'F3', 'F10', ...DIGITS.flatMap((d) => [`Ctrl+${d}`, `Meta+${d}`, `Shift+${d}`, `Ctrl+Shift+${d}`]));

function gameInput(g, dt, hud) {
  const v = g.view, p = input.pointer, s = g.sess.state;
  const ctrl = input.isDown('ControlLeft') || input.isDown('ControlRight') || input.isDown('MetaLeft');
  const shift = input.isDown('ShiftLeft') || input.isDown('ShiftRight');
  // Camera: arrows, edge scroll, middle-drag, wheel zoom.
  const speed = 900 * dt / v.zoom;
  if (input.isDown('ArrowLeft')) v.x -= speed;
  if (input.isDown('ArrowRight')) v.x += speed;
  if (input.isDown('ArrowUp')) v.y -= speed;
  if (input.isDown('ArrowDown')) v.y += speed;
  if (p.active && p.type === 'mouse' && document.hasFocus() && !g.drag) {
    const e = 6;
    if (p.x <= e) v.x -= speed; if (p.x >= v.w - e) v.x += speed;
    if (p.y <= e) v.y -= speed; if (p.y >= v.h - e) v.y += speed;
  }
  if (input.pressed('Mouse1')) g.pan = { x: p.x, y: p.y, vx: v.x, vy: v.y };
  if (g.pan) {
    if (!input.isDown('Mouse1')) g.pan = null;
    else { v.x = g.pan.vx - (p.x - g.pan.x) / v.zoom; v.y = g.pan.vy - (p.y - g.pan.y) / v.zoom; }
  }
  if (p.wheel && p.y < v.h - BAR) {
    v.zoomAt(p.x, p.y, Math.max(0.5, Math.min(2.5, v.zoom * (p.wheel > 0 ? 0.9 : 1.1))));
  }
  v.clamp(s.W, s.H, BAR);
  if (input.pressed('Space')) {
    const home = s.ents.find((e) => e.alive && e.kind === K_BLD && e.owner === Math.max(0, g.slot) && BLDS[e.type].role === 0) || s.ents.find((e) => e.alive && e.kind === K_BLD && e.owner === Math.max(0, g.slot));
    if (home) v.centerOn(home.x, home.y, BAR);
  }
  if ((g.slot < 0 || g.out) && input.pressed('Tab')) g.vision = g.vision >= s.players.length - 1 ? -1 : g.vision + 1;

  // Control groups.
  for (let n = 0; n <= 9; n++) {
    if (!input.pressed(DIGITS[n])) continue;
    if (ctrl && g.slot >= 0) { g.groups[n] = selected(g).filter((e) => isMine(g, e)).map((e) => e.id); continue; }
    if (shift && g.slot >= 0) { for (const e of selected(g)) if (isMine(g, e) && !g.groups[n].includes(e.id)) g.groups[n].push(e.id); continue; }
    const ids = g.groups[n].filter((i) => ent(g, i)?.alive);
    if (!ids.length) continue;
    g.sel = new Set(ids);
    g.buildMenu = false;
    if (g.lastGroup.n === n && app.time - g.lastGroup.t < 0.4) centerOnSelection(g);
    g.lastGroup = { n, t: app.time };
  }
  if (input.pressed('F1') && g.slot >= 0) {
    const idle = s.ents.filter((e) => e.alive && e.kind === K_UNIT && e.owner === g.slot && UNITS[e.type].role === WORKER && e.order.t === O_IDLE);
    if (idle.length) { const k = (g.idleIdx = ((g.idleIdx || 0) + 1) % idle.length); g.sel = new Set([idle[k].id]); centerOnSelection(g); }
    else pushMsg('No idle workers', '#cccccc');
  }

  // Command card hotkeys.
  const buttons = cardButtons(g);
  if (!ctrl) {
    for (const bt of buttons) {
      const code = bt.key === 'Escape' ? 'Escape' : 'Key' + bt.key;
      if (input.pressed(code) && !(bt.key === 'Escape' && g.mode)) { runButton(g, bt); break; }
    }
  }
  if (input.pressed('Escape') && g.mode) { g.mode = null; }
  else if (input.pressed('F10') || (input.pressed('Escape') && !buttons.some((b) => b.key === 'Escape') && !g.mode)) g.menu = !g.menu;

  // Mouse over the HUD is handled by the HUD.
  const overHud = p.y >= v.h - BAR || hud.hit(p.x, p.y);
  g.hover = overHud ? -1 : (pick(g, p.x, p.y)?.id ?? -1);
  if (overHud && !g.drag) return;

  // Left button.
  if (input.pressed('Mouse0')) {
    if (g.mode === 'build') { if (placeBuilding(g, p.x, p.y, shift) && !shift) { g.mode = null; g.buildMenu = false; } return; }
    if (g.mode === 'attack') { attackAt(g, p.x, p.y, shift); if (!shift) g.mode = null; return; }
    if (g.mode === 'move') { const u = myUnits(g); if (u.length) send(g, encode.move(u.map((x) => x.id), Math.round(v.wx(p.x, p.y)), Math.round(v.wy(p.x, p.y)), shift)); g.markers.push({ x: v.wx(p.x, p.y), y: v.wy(p.x, p.y), t: app.time, c: '#7dff7d' }); if (!shift) g.mode = null; return; }
    if (g.mode === 'gather') { smartCommand(g, p.x, p.y, shift); g.mode = null; return; }
    if (g.mode === 'rally') { setRally(g, p.x, p.y); g.mode = null; return; }
    g.drag = { x: p.x, y: p.y };
  }
  if (g.drag && !input.isDown('Mouse0')) {
    const d = g.drag;
    g.drag = null;
    const boxed = Math.abs(p.x - d.x) > 6 || Math.abs(p.y - d.y) > 6;
    g.buildMenu = false;
    if (boxed) boxSelect(g, Math.min(d.x, p.x), Math.min(d.y, p.y), Math.max(d.x, p.x), Math.max(d.y, p.y), shift);
    else clickSelect(g, p.x, p.y, shift, ctrl);
  }
  if (input.pressed('Mouse2')) {
    if (g.mode) { g.mode = null; return; }
    smartCommand(g, p.x, p.y, shift);
  }
}

function runButton(g, bt) {
  if (bt.err) { pushMsg(bt.err, '#ff6b6b'); sfx.error(); return; }
  sfx.click();
  bt.run();
}

function boxSelect(g, x0, y0, x1, y1, add) {
  const s = g.sess.state, v = g.view, a = g.sess.alpha;
  const hits = [];
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_UNIT || e.inside || !g.fog.sees(e)) continue;
    if (g.slot >= 0 && e.owner !== g.slot) continue;
    const x = e.px + (e.x - e.px) * a, y = e.py + (e.y - e.py) * a;
    const px = v.px(x, y), py = v.py(x, y) - (unitLift(e.type) + 8) * v.zoom;
    if (px >= x0 && px <= x1 && py >= y0 && py <= y1) hits.push(e.id);
  }
  if (!hits.length) return;
  if (!add) g.sel.clear();
  for (const i of hits) g.sel.add(i);
}

function clickSelect(g, px, py, add, ctrl) {
  const e = pick(g, px, py);
  if (!e) { if (!add) g.sel.clear(); return; }
  const dbl = g.lastClick.id === e.id && app.time - g.lastClick.t < 0.35;
  g.lastClick = { id: e.id, t: app.time };
  if ((dbl || ctrl) && e.kind === K_UNIT && isMine(g, e)) {
    // All of this type on screen.
    const s = g.sess.state, v = g.view;
    if (!add) g.sel.clear();
    for (const o of s.ents) if (o.alive && o.kind === K_UNIT && o.owner === e.owner && o.type === e.type && !o.inside && onScreen(g, o.x, o.y)) g.sel.add(o.id);
    void v;
    return;
  }
  if (add && isMine(g, e) && selected(g).every((o) => isMine(g, o))) { if (g.sel.has(e.id)) g.sel.delete(e.id); else g.sel.add(e.id); return; }
  g.sel = new Set([e.id]);
}

// --- HUD --------------------------------------------------------------------------------------------

function fmtTime(ticks) { const sec = Math.floor(ticks / TICK_RATE); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; }

/** Draws the HUD and handles its clicks. Returns a hit-tester for the world input. */
function drawHUD(g, width, height) {
  const b = app.batch, s = g.sess.state, p = input.pointer;
  const y0 = height - BAR;
  const rects = [];
  // Top bar.
  const watching = g.slot < 0 || g.out;
  const viewer = !watching ? g.slot : g.vision;
  b.rect(0, 0, width, 34, '#0d110cdd');
  rects.push({ x: 0, y: 0, w: width, h: 34 });
  if (viewer >= 0) {
    resBar(b, width - 420, 8, s.players[viewer], SLOT_COLORS[viewer], watching ? g.names[viewer] : '');
  } else if (s.players.length === 2) {
    s.players.forEach((P, i) => resBar(b, width / 2 - 360 + i * 470, 8, P, SLOT_COLORS[i], g.names[i]));
  } else {
    // Compact: one panel row per player under the bar.
    s.players.forEach((P, i) => {
      const y = 40 + i * 22;
      b.rect(width - 300, y - 2, 292, 21, '#0d110ccc', 3);
      b.text(g.names[i], width - 292, y, { size: 13, weight: 700, color: P.alive ? SLOT_COLORS[i] : '#666666', maxWidth: 110 });
      if (P.alive) b.text(`${P.ore} ore · ${P.flux} flux · ${P.used}/${P.cap}`, width - 14, y, { size: 13, align: 'right', color: '#c9d6bd' });
      else b.text('eliminated', width - 14, y, { size: 13, align: 'right', color: '#666666' });
    });
  }
  b.text(fmtTime(s.tick), 16, 9, { size: 16, weight: 700, color: '#f3e2c2' });
  if (watching && g.kind !== 'attract') b.text(`${g.out ? 'Eliminated — spectating' : 'Observing'} · Tab: vision (${g.vision < 0 ? 'all' : g.names[g.vision]})`, 16, 42, { size: 13, color: '#9fb08f' });
  else if (g.kind !== 'attract' && s.players.length > 2) {
    // Teammates / opponents at a glance.
    s.players.forEach((P, i) => {
      if (i === g.slot) return;
      const ally = P.team === teamOf(g, g.slot);
      b.text(`${ally ? 'Ally' : 'Enemy'}: ${g.names[i]}${P.alive ? '' : ' (out)'}`, 120 + (i - (i > g.slot ? 1 : 0)) * 200, 10, { size: 13, color: P.alive ? SLOT_COLORS[i] : '#666666', maxWidth: 190 });
    });
  }
  if (g.kind === 'online' && showDebug) b.text(`turns ${g.sess.known} tick ${g.sess.tick} stalls ${g.sess.stats.stalls} rtt ${client.rtt | 0}ms`, 80, 10, { size: 12, color: '#9fb08f' });
  // Bottom bar.
  b.rect(0, y0, width, BAR, '#141912f2');
  b.rect(0, y0, width, 2, '#e8a33d66');
  rects.push({ x: 0, y: y0, w: width, h: BAR });
  // Minimap.
  const mm = BAR - 20, mx = 10, my = y0 + 10;
  if (app.frameCount - g.minimapAt > 8) { g.minimapAt = app.frameCount; g.minimap.refresh(s, g.fog); }
  g.minimap.draw(b, s, g.view, mx, my, mm, g.pings, app.time, BAR);
  const inMini = p.x >= mx && p.x < mx + mm && p.y >= my && p.y < my + mm;
  if (inMini && (input.isDown('Mouse0') && !g.drag)) {
    g.view.centerOn(((p.x - mx) / mm) * s.W * T, ((p.y - my) / mm) * s.H * T, BAR);
  }
  if (inMini && input.pressed('Mouse2') && g.slot >= 0 && !g.out) {
    const wx = Math.round(((p.x - mx) / mm) * s.W * T), wy = Math.round(((p.y - my) / mm) * s.H * T);
    const units = myUnits(g);
    if (units.length) send(g, encode.move(units.map((u) => u.id), wx, wy, input.isDown('ShiftLeft')));
    else if (myBlds(g).length) send(g, encode.rally(myBlds(g).map((x) => x.id), wx, wy, -1));
  }
  // Selection panel.
  const sx = mx + mm + 20, sw = Math.max(200, width - sx - 3 * 64 - 40);
  drawSelection(g, b, sx, y0 + 12, sw, BAR - 24);
  // Command card: 3 columns.
  const buttons = cardButtons(g);
  const bs = 58, cx0 = width - 3 * (bs + 6) - 10, cy0 = y0 + 10;
  let tip = null;
  buttons.forEach((bt, i) => {
    const bx = cx0 + (i % 3) * (bs + 6), by = cy0 + Math.floor(i / 3) * (bs + 6);
    const hover = p.x >= bx && p.x < bx + bs && p.y >= by && p.y < by + bs;
    const P = s.players[g.slot];
    const poor = (bt.ore || 0) > P.ore || (bt.flux || 0) > P.flux;
    const active = (bt.label === 'Attack' && g.mode === 'attack') || (bt.bld === g.buildType && g.mode === 'build');
    b.rect(bx, by, bs, bs, active ? '#5a4420' : hover ? '#3a4433' : '#262d22', 4);
    b.rectOutline(bx, by, bs, bs, bt.err ? '#55555588' : '#e8a33d55', 1, 4);
    if (bt.unit !== undefined) drawUnitBody(b, bt.unit, bx + bs / 2, by + bs / 2 - 4, 13, -0.6, SLOT_COLORS[g.slot], app.time);
    else if (bt.bld !== undefined) miniBuilding(b, bt.bld, bx + bs / 2, by + bs / 2 - 4, SLOT_COLORS[g.slot]);
    else b.text(bt.label, bx + bs / 2, by + bs / 2 - 6, { size: 13, weight: 700, align: 'center', baseline: 'middle', color: '#f3e2c2' });
    b.text(bt.key === 'Escape' ? 'Esc' : bt.key, bx + 5, by + 3, { size: 11, weight: 800, color: '#ffd23f' });
    if (bt.ore !== undefined) b.text(`${bt.ore}${bt.flux ? '/' + bt.flux : ''}`, bx + bs / 2, by + bs - 14, { size: 11, align: 'center', color: poor ? '#ff8080' : '#c9d6bd' });
    rects.push({ x: bx, y: by, w: bs, h: bs });
    if (hover) {
      tip = bt;
      if (input.pressed('Mouse0')) runButton(g, bt);
    }
  });
  if (tip) {
    const tw = 280, tx = Math.min(width - tw - 8, cx0 - 40), ty = y0 - 92;
    b.rect(tx, ty, tw, 84, '#0d110cf2', 4);
    b.rectOutline(tx, ty, tw, 84, '#e8a33d66', 1, 4);
    b.text(`${tip.label}  [${tip.key === 'Escape' ? 'Esc' : tip.key}]`, tx + 10, ty + 8, { size: 14, weight: 700, color: '#f3e2c2' });
    const cost = tip.ore !== undefined ? `${tip.ore} ore${tip.flux ? ` · ${tip.flux} flux` : ''}${tip.supply ? ` · ${tip.supply} supply` : ''}` : '';
    if (cost) b.text(cost, tx + 10, ty + 28, { size: 12, color: '#9fd3ff' });
    b.text(tip.err || tip.tip, tx + 10, ty + (cost ? 46 : 30), { size: 12, color: tip.err ? '#ff8080' : '#c9d6bd', maxWidth: tw - 20 });
  }
  // Messages.
  g.msgs = g.msgs.filter((m) => app.time - m.t < 4);
  g.msgs.forEach((m, i) => b.text(m.text, width / 2, y0 - 40 - (g.msgs.length - 1 - i) * 22, { size: 16, weight: 700, align: 'center', color: m.color }));
  return { hit: (x, y) => rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) };
}

function resBar(b, x, y, P, color, name) {
  if (name) b.text(name, x - 10, y + 1, { size: 14, weight: 700, color, align: 'right' });
  b.rect(x, y + 3, 12, 12, '#5fd3ff', 2);
  b.text(String(P.ore), x + 18, y, { size: 15, weight: 700, color: '#e6f6ff' });
  b.circle(x + 106, y + 9, 6, '#b45cff');
  b.text(String(P.flux), x + 118, y, { size: 15, weight: 700, color: '#f0e0ff' });
  b.rect(x + 206, y + 3, 12, 12, color, 6);
  b.text(`${P.used}/${P.cap}`, x + 224, y, { size: 15, weight: 700, color: P.used >= P.cap ? '#ff8080' : '#f3e2c2' });
}

function miniBuilding(b, type, cx, cy, tc) {
  const d = BLDS[type], forge = d.race === 0;
  const w = 12 + d.w * 6, h = 12 + d.h * 6;
  if (forge) { b.rect(cx - w / 2, cy - h / 2, w, h, '#4d535d', 3); b.rect(cx - w / 2 + 3, cy - h / 2 + 3, w - 6, h - 6, '#8c939f', 2); b.rect(cx - 4, cy - 4, 8, 8, tc, 2); }
  else { b.circle(cx, cy, w / 2, '#47324f'); b.circle(cx, cy, w / 2 - 3, '#7c5a8a'); b.circle(cx, cy, 4, tc); }
}

function drawSelection(g, b, x, y, w, h) {
  const sel = selected(g);
  if (!sel.length) {
    b.text(g.slot >= 0 && !g.out ? 'Drag to select units · right-click to command · B to build with workers' : 'Click a unit or building to inspect it', x + 4, y + 8, { size: 13, color: '#7e8c72', maxWidth: w });
    return;
  }
  if (sel.length === 1) {
    const e = sel[0];
    const tc = SLOT_COLORS[e.owner] || '#cccccc';
    b.rect(x, y, 96, 96, '#0d110c', 4);
    if (e.kind === K_UNIT) drawUnitBody(b, e.type, x + 48, y + 48, 30, -0.6, tc, app.time);
    else if (e.kind === K_BLD) miniBuilding(b, e.type, x + 48, y + 48, tc);
    else b.circle(x + 48, y + 48, 24, e.kind === K_ORE ? '#5fd3ff' : '#b45cff');
    const name = e.kind === K_UNIT ? UNITS[e.type].name : e.kind === K_BLD ? BLDS[e.type].name : e.kind === K_ORE ? 'Ore' : 'Flux vent';
    b.text(name, x + 110, y + 2, { size: 18, weight: 700, color: '#f3e2c2' });
    if (e.kind === K_UNIT || e.kind === K_BLD) {
      const maxHp = e.kind === K_UNIT ? UNITS[e.type].hp : BLDS[e.type].hp;
      b.text(`${e.hp} / ${maxHp}`, x + 110, y + 26, { size: 13, color: '#c9d6bd' });
      hpBar(b, x + 200, y + 31, 120, e.hp / maxHp);
      if (e.owner >= 0) b.text(g.names[e.owner] || '', x + 110, y + 44, { size: 12, color: tc });
    }
    if (e.kind === K_UNIT) {
      const d = UNITS[e.type];
      b.text(`dmg ${d.dmg}${d.splash ? ' splash' : ''} · armor ${d.armor} · range ${d.range > 200 ? (d.range / T).toFixed(0) : 'melee'} · ${d.air ? 'air' : 'ground'}${d.hitsAir ? ' · hits air' : ''}`, x + 110, y + 62, { size: 12, color: '#9fb08f' });
      const o = e.order;
      const what = ['Idle', 'Moving', 'Attack-moving', 'Attacking', 'Holding', o.ph === 2 ? 'Returning cargo' : 'Gathering', 'Going to build', 'Constructing'][o.t] || '';
      b.text(what + (e.carry ? ` · carrying ${e.carry} ${e.carryFlux ? 'flux' : 'ore'}` : ''), x + 110, y + 80, { size: 12, color: '#7e8c72' });
    } else if (e.kind === K_BLD) {
      if (!e.done) {
        b.text(`Building… ${Math.floor((e.prog / BLDS[e.type].time) * 100)}%`, x + 110, y + 62, { size: 13, color: '#ffd23f' });
      } else if (e.prod.length && isMine(g, e)) {
        e.prod.forEach((t, i) => {
          const bx = x + 110 + i * 46;
          b.rect(bx, y + 60, 42, 42, '#0d110c', 3);
          drawUnitBody(b, t, bx + 21, y + 81, 12, -0.6, SLOT_COLORS[e.owner], app.time);
          if (i === 0) b.rect(bx, y + 98, 42 * (e.pprog / UNITS[t].time), 4, '#4aa3ff');
        });
      } else b.text(BLDS[e.type].desc, x + 110, y + 62, { size: 12, color: '#9fb08f', maxWidth: w - 120 });
    } else b.text(`${e.amount} remaining`, x + 110, y + 26, { size: 13, color: '#c9d6bd' });
    return;
  }
  // Group: portraits, click one to select just it.
  const cols = Math.max(1, Math.floor(w / 46));
  sel.slice(0, cols * 3).forEach((e, i) => {
    const bx = x + (i % cols) * 46, by = y + Math.floor(i / cols) * 46;
    b.rect(bx, by, 42, 42, '#0d110c', 3);
    if (e.kind === K_UNIT) drawUnitBody(b, e.type, bx + 21, by + 19, 12, -0.6, SLOT_COLORS[e.owner], app.time);
    else miniBuilding(b, e.type, bx + 21, by + 19, SLOT_COLORS[e.owner]);
    const maxHp = e.kind === K_UNIT ? UNITS[e.type].hp : BLDS[e.type].hp;
    hpBar(b, bx + 3, by + 35, 36, e.hp / maxHp);
    const p = input.pointer;
    if (input.pressed('Mouse0') && p.x >= bx && p.x < bx + 42 && p.y >= by && p.y < by + 42) {
      if (input.isDown('ShiftLeft')) g.sel.delete(e.id); else g.sel = new Set([e.id]);
    }
  });
  if (sel.length > cols * 3) b.text(`+${sel.length - cols * 3}`, x + w - 30, y + h - 18, { size: 13, color: '#c9d6bd' });
}

// --- game frame -------------------------------------------------------------------------------------

function gameFrame(g, width, height, dt, interactive) {
  const s = g.sess.state;
  g.view.w = width; g.view.h = height;
  g.sess.update();
  if (g.fogDirty && !g.sess.catchingUp) {
    g.fogDirty = false;
    // Players share vision with their team; observers (and eliminated players) pick a player or see all.
    const watching = g.slot < 0 || g.out;
    const viewer = !watching ? allies(g) : g.vision >= 0 ? s.players.map((P, i) => (P.team === teamOf(g, g.vision) ? i : -1)).filter((i) => i >= 0) : [];
    g.fog.update(s, viewer, watching && g.vision < 0);
  }
  // Facing from movement.
  for (const e of s.ents) {
    if (!e.alive || e.kind !== K_UNIT) continue;
    const dx = e.x - e.px, dy = e.y - e.py;
    if (dx * dx + dy * dy > 16 && e.shot < 0) g.angles.set(e.id, Math.atan2(dy, dx));
  }
  g.fx.update(dt);
  const b = app.batch;
  g.markers = g.markers.filter((m) => app.time - m.t < 0.5);
  // Ground marks (flat px under the iso transform): rally lines, order lines, command markers.
  const overlay = (b, F) => {
    for (const e of selected(g)) {
      if (e.kind === K_BLD && e.rally && isMine(g, e)) {
        b.line(F.sx(e.x), F.sy(e.y), F.sx(e.rally.x), F.sy(e.rally.y), '#ffd23f99', 2.5);
        b.ring(F.sx(e.rally.x), F.sy(e.rally.y), 7, '#ffd23f', 3);
      }
      if (e.kind === K_UNIT && isMine(g, e) && (e.order.x !== undefined)) b.line(F.sx(e.x), F.sy(e.y), F.sx(e.order.x), F.sy(e.order.y), e.order.t === 2 ? '#ff4f4f55' : '#7dff7d44', 2);
    }
    for (const m of g.markers) { const k = (app.time - m.t) / 0.5; b.ring(F.sx(m.x), F.sy(m.y), 18 * (1 - k) + 4, m.c, 3); }
  };
  const o = { fog: g.fog, slot: g.slot, alpha: g.sess.alpha, sel: g.sel, angles: g.angles, time: app.time, hover: g.hover, overlay };
  drawWorld(b, s, g.view, o);
  g.fx.draw(b, g.view, g.fog);
  if (!interactive) return;
  // Placement ghost.
  const p = input.pointer;
  if (g.mode === 'build' && p.y < height - BAR) {
    const d = BLDS[g.buildType];
    const [tx, ty] = placeTile(g, g.buildType, p.x, p.y);
    const ok = !placementError(g, g.buildType, tx, ty);
    const F = 32;
    g.view.ground(b);
    b.rect(tx * F, ty * F, d.w * F, d.h * F, ok ? '#7dff7d44' : '#ff4f4f55', 3);
    b.rectOutline(tx * F, ty * F, d.w * F, d.h * F, ok ? '#7dff7d' : '#ff4f4f', 2.5, 3);
    b.resetTransform();
  }
  if (g.drag) {
    const x0 = Math.min(g.drag.x, p.x), y0 = Math.min(g.drag.y, p.y);
    b.rect(x0, y0, Math.abs(p.x - g.drag.x), Math.abs(p.y - g.drag.y), '#7dff7d18');
    b.rectOutline(x0, y0, Math.abs(p.x - g.drag.x), Math.abs(p.y - g.drag.y), '#7dff7d', 1);
  }
  const hud = drawHUD(g, width, height);
  if (g.mode && p.y < height - BAR) b.text({ attack: 'Attack', move: 'Move', gather: 'Gather', rally: 'Rally', build: BLDS[g.buildType]?.name }[g.mode] || '', p.x + 14, p.y + 14, { size: 13, weight: 700, color: g.mode === 'attack' ? '#ff6b6b' : '#ffd23f' });
  if (pauseBanner(g, width, height)) { /* drawn */ }
  if (g.sess.catchingUp && !g.disconnected) {
    const target = g.sess.paused ? g.sess.known * TICKS_PER_TURN : g.sess.targetTick ? g.sess.targetTick() : g.sess.tick;
    const f = Math.min(1, g.sess.tick / Math.max(1, target));
    b.rect(width / 2 - 160, height / 2 - 30, 320, 60, '#0d110cee', 6);
    b.text(`Catching up… ${Math.floor(f * 100)}%`, width / 2, height / 2 - 18, { size: 16, weight: 700, align: 'center', color: '#f3e2c2' });
    b.rect(width / 2 - 140, height / 2 + 8, 280 * f, 8, '#e8a33d', 3);
    return;
  }
  if (!g.menu && !g.ended && !ui.wantsKeyboard) gameInput(g, dt, hud);
  else if (input.pressed('Escape') || input.pressed('F10')) g.menu = false;
  // Match over (from our own sim): report it, celebrate.
  if (s.over && !g.seenOver) {
    g.seenOver = true;
    if (g.kind === 'online' && !g.reported) { g.reported = true; client.send('result', { winner: s.winner >= 0 ? s.winner : -1, places: placings(s) }); }
    if (g.slot >= 0 && !g.out) (s.winner === teamOf(g, g.slot) ? sfx.win : sfx.lose)();
    setTimeout(() => { if (G === g && !g.dismissed) g.ended = true; }, 1500);
  }
  if (G === g && g.result && !g.ended && !g.dismissed) g.ended = true; // server ended it (surrender / leave / timeout)
  if (g.out && !g.outShown && !s.over) { g.outShown = true; sfx.lose(); }
}

/** Pause / reconnect banner for online matches. Returns true if one is shown. */
function pauseBanner(g, width, height) {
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
  } else if (sess.resumeAt && client.serverNow() < sess.resumeAt) {
    lines = ['Resuming', `in ${Math.ceil((sess.resumeAt - client.serverNow()) / 1000)}…`];
  }
  if (!lines) return false;
  const h = 34 + lines.length * 22;
  const y = 90;
  b.rect(width / 2 - 230, y, 460, h, '#0d110cee', 6);
  b.rectOutline(width / 2 - 230, y, 460, h, '#e8a33d88', 1, 6);
  lines.forEach((t, i) => b.text(t, width / 2, y + 12 + i * 24, { size: i === 0 ? 20 : 15, weight: i === 0 ? 800 : 500, align: 'center', color: i === 0 ? '#ffd23f' : '#e6eaf2' }));
  return true;
}

function gameOverlay(g) {
  const s = g.sess.state;
  if (g.ended) {
    const res = g.result;
    const winner = res ? res.winner : s.winner;
    const title = g.slot < 0 ? (winner >= 0 ? `${winnerName(g, winner)} win${s.players.filter((P) => P.team === winner).length > 1 ? '' : 's'}` : 'Draw') : winner === teamOf(g, g.slot) ? 'Victory' : winner < 0 ? 'Draw' : 'Defeat';
    const places = placings(s);
    ui.panel('over', { w: 460, title, overlay: true }, () => {
      if (res && res.reason && res.reason !== 'destroyed') ui.label({ surrender: 'By surrender.', left: 'The other player left.', timeout: 'Time limit reached.', disputed: 'The players disagreed on the result (desync) — unrated.' }[res.reason] || '', { dim: true });
      s.players.map((P, i) => i).sort((a, b) => places[a] - places[b] || a - b).forEach((i) => {
        const P = s.players[i];
        const tag = s.players.length > 2 ? `#${places[i]} ` : '';
        ui.selectable(`${tag}${g.names[i]} · ${RACES[P.race].name}`, i === g.slot, { id: 'pl' + i, right: `mined ${P.mined} · kills ${P.killed} · lost ${P.lost}` });
      });
      if (res && res.players) res.players.forEach((rp, i) => { if (res.rated) ui.label(`${rp.name}: ${Math.round(rp.rating)} (${rp.delta >= 0 ? '+' : ''}${Math.round(rp.delta)})`, { size: 14, color: i === g.slot ? theme.colors.accent : theme.colors.dim }); });
      if (g.kind === 'online' && !res) ui.label('Waiting for the server to confirm…', { dim: true, size: 14 });
      ui.label(`Game time ${fmtTime(s.tick)}`, { dim: true, size: 14 });
      ui.row(2, () => {
        if (ui.button('Keep watching')) { g.ended = false; g.dismissed = true; }
        if (ui.button(g.kind === 'cpu' ? 'Menu' : 'Back to lobby', { primary: true })) {
          const kind = g.kind;
          endGame();
          screen = kind === 'cpu' ? (client.connected ? 'menu' : 'connecting') : client.room ? 'lobby' : 'menu';
        }
      });
    });
    return;
  }
  if (g.out && g.outShown === true && !s.over && !g.outAck) {
    ui.panel('out', { w: 380, title: 'Defeated' }, () => {
      ui.label('You have been eliminated. The match goes on without you.', { dim: true, size: 14 });
      ui.row(2, () => {
        if (ui.button('Keep watching', { primary: true })) g.outAck = true;
        if (ui.button(g.kind === 'cpu' ? 'Quit to menu' : 'Leave match')) leaveMatch(g);
      });
    });
    return;
  }
  if (g.menu) {
    ui.panel('pause', { w: 320, title: 'Menu', overlay: true }, () => {
      if (ui.button('Resume', { primary: true })) g.menu = false;
      if (ui.button(app.fullscreen ? 'Exit fullscreen' : 'Fullscreen')) app.setFullscreen();
      if (g.kind === 'cpu') {
        if (ui.button(g.sess.paused ? 'Unpause' : 'Pause')) g.sess.paused = !g.sess.paused;
        ui.row(3, () => {
          for (const sp of [1, 1.5, 2]) if (ui.button(sp === g.sess.speed ? `[${sp}x]` : `${sp}x`)) g.sess.speed = sp;
        });
      }
      if (g.slot >= 0 && !g.out && !s.over && ui.button('Surrender')) {
        g.menu = false;
        g.sess.send(encode.surrender());
      }
      if (ui.button(g.kind === 'cpu' ? 'Quit to menu' : 'Leave match')) leaveMatch(g);
      ui.label('Space: home · F1: idle worker · Ctrl+1-9: groups', { dim: true, size: 12 });
    });
  }
}

function leaveMatch(g) {
  const kind = g.kind;
  endGame();
  if (kind === 'cpu') screen = client.connected ? 'menu' : 'connecting';
  else act(async () => { await client.leaveRoom(); screen = 'menu'; });
}

// --- menus ----------------------------------------------------------------------------------------

function drawTitle(width, y) {
  const b = app.batch;
  b.text('IRONVALE', width / 2 + 3, y + 4, { size: 64, weight: 900, align: 'center', color: '#00000088' });
  b.text('IRONVALE', width / 2, y, { size: 64, weight: 900, align: 'center', color: '#e8a33d' });
  b.text('Forge vs Bloom · real-time strategy', width / 2, y + 74, { size: 18, align: 'center', color: '#c9d6bd' });
}

function menuScreen(width, height) {
  drawTitle(width, height * 0.1);
  ui.panel('menu', { w: 380, y: 70 }, () => {
    const acc = id.account;
    ui.label(acc ? `Commander ${acc.name}` : '', { dim: true, align: 'center' });
    if (ui.button('Play vs CPU', { primary: true })) screen = 'skirmish';
    ui.label('Online', { dim: true, size: 13 });
    ui.row(3, () => {
      for (const kind of ['match', 'team', 'ffa']) if (ui.button(KIND_LABEL[kind], { primary: onlineMode === kind })) onlineMode = kind;
    });
    ui.row(2, () => {
      if (ui.button('Quick Match')) act(async () => { await client.quickMatch(onlineMode); screen = 'lobby'; });
      if (ui.button('Private Match')) act(async () => { await client.createRoom(onlineMode, true); screen = 'lobby'; });
    });
    ui.row(2, () => {
      joinCode = ui.textField('code', joinCode.toUpperCase(), { placeholder: 'Room code', maxLength: 5 });
      if (ui.button('Join') || ui.submitted === 'code') act(async () => { await client.joinRoom(joinCode); screen = 'lobby'; });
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

function skirmishScreen() {
  ui.panel('skirmish', { w: 460, title: 'Play vs CPU' }, () => {
    ui.label('Mode', { weight: 800 });
    ui.row(4, () => Object.entries(MODES).forEach(([k, m]) => { if (ui.button(m.label, { primary: skirmish.mode === k })) skirmish.mode = k; }));
    ui.label({ '1v1': 'You against one CPU.', '2v2': 'You and a CPU ally against two CPUs, on a four-player map.', ffa3: 'Everyone for themselves: you and two CPUs on a four-player map.', ffa4: 'Everyone for themselves: you and three CPUs.' }[skirmish.mode], { dim: true, size: 14 });
    ui.label('Your race', { weight: 800 });
    ui.row(2, () => RACES.forEach((r, i) => { if (ui.button(r.name, { primary: skirmish.race === i })) skirmish.race = i; }));
    ui.label(RACES[skirmish.race].blurb, { dim: true, size: 14 });
    ui.label('CPU races', { weight: 800 });
    ui.row(3, () => {
      if (ui.button('Random', { primary: skirmish.cpuRace < 0 })) skirmish.cpuRace = -1;
      RACES.forEach((r, i) => { if (ui.button(r.name, { primary: skirmish.cpuRace === i })) skirmish.cpuRace = i; });
    });
    ui.label('Difficulty', { weight: 800 });
    ui.row(3, () => ['easy', 'normal', 'hard'].forEach((l) => { if (ui.button(l[0].toUpperCase() + l.slice(1), { primary: skirmish.level === l })) skirmish.level = l; }));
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
  const kind = KIND_LABEL[room.kind] || meta.mode || '';
  ui.panel('lobby', { w: 480, title: `${room.private ? `Private ${kind} · ${room.code}` : `Quick Match · ${kind}`}` }, () => {
    if (room.private) ui.label(`Share the code ${room.code} with your opponent.`, { dim: true, size: 14 });
    if (!me) ui.label('You are observing.', { color: theme.colors.accent });
    if (meta.result) {
      const r = meta.result;
      const won = (r.players || []).filter((p) => p.team === r.winner).map((p) => p.name).join(' & ');
      ui.label(`Last match: ${r.winner >= 0 ? won + ' won' : 'draw'} (${r.reason})`, { dim: true, size: 14 });
    }
    ui.label(`Players (${room.players.length}/${room.max})`, { weight: 800 });
    const teams = meta.teams;
    const row = (p) => {
      const race = RACES[(meta.picks || {})[p.id] || 0].name;
      const tags = [race, p.id === meta.host ? 'host' : '', p.ready ? 'ready' : ''].filter(Boolean).join(' · ');
      ui.selectable(p.name, !!me && p.id === me.id, { id: 'p' + p.id, right: tags });
    };
    if (teams) {
      for (const t of [0, 1]) {
        const members = room.players.filter((p) => (teams[p.id] ?? 0) === t);
        ui.label(`Team ${t + 1} (${members.length}/2)`, { size: 14, color: t === 0 ? '#9fd3ff' : '#ffb0a8' });
        members.forEach(row);
      }
    } else room.players.forEach(row);
    if (me && room.phase === 'lobby') {
      ui.label('Your race', { weight: 800 });
      const pick = (meta.picks || {})[me.id] || 0;
      ui.row(2, () => RACES.forEach((r, i) => { if (ui.button(r.name, { primary: pick === i })) client.send('race', { race: i }); }));
      if (teams) {
        const mine = teams[me.id] ?? 0;
        if (ui.button(`Switch to team ${2 - mine}`)) client.send('team', { team: 1 - mine });
      }
    }
    if (room.phase === 'playing') ui.label('Match in progress.', { color: theme.colors.accent, align: 'center' });
    else if (meta.countdown > 0) ui.label(`Starting in ${Math.ceil(meta.countdown)}…`, { color: theme.colors.focus, align: 'center', size: 20, weight: 800 });
    else {
      const need = room.kind === 'team' ? 4 : room.kind === 'ffa' ? 3 : 2;
      ui.label(room.players.length < need ? `Waiting for players (${need} needed)…` : room.kind === 'ffa' && room.players.length < 4 ? 'Ready up to start, or wait for a fourth player.' : 'Ready up to start.', { dim: true, size: 14, align: 'center' });
    }
    ui.row(me && me.id === meta.host && room.private ? 3 : 2, () => {
      if (me && room.phase === 'lobby' && ui.button(me.ready ? 'Not ready' : 'Ready', { primary: !me.ready })) client.send('ready', { ready: !me.ready });
      if (me && me.id === meta.host && room.private && room.phase === 'lobby' && ui.button('Start')) client.send('start');
      if (ui.button('Leave') || ui.back()) act(async () => { await client.leaveRoom(); screen = 'menu'; });
    });
  });
}

async function refreshRooms() {
  try {
    const lists = await Promise.all(['match', 'team', 'ffa'].map((k) => client.listRooms(k).then((l) => (l || []).map((r) => ({ ...r, kind: r.kind || k })))));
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
      const open = r.open && r.phase === 'lobby';
      if (ui.selectable(`${KIND_LABEL[r.kind] || r.kind} · ${r.players}/${r.max} players · ${r.phase}`, false, { id: r.id, right: open ? 'Join' : 'Watch' })) {
        act(async () => { if (open) await client.joinRoom(r.code || r.id); else await client.spectate(r.id); screen = 'lobby'; });
      }
    }
    ui.label('Observers joining a match in progress fast-forward through it to catch up.', { dim: true, size: 13 });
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
      const me = leaderboard.me;
      if (me) ui.label(`You: ${Math.round(me.rating)} · ${me.games} games · ${me.wins} wins`, { dim: true, size: 14 });
      if (!leaderboard.top.length) ui.label('No rated matches yet.', { dim: true });
      leaderboard.top.forEach((r, i) => ui.selectable(`${i + 1}. ${r.name}`, !!id.account && r.id === id.account.id, { id: 'lb' + i, right: `${Math.round(r.rating)}  (${r.wins}/${r.games})` }));
    }
    if (ui.button('Back') || ui.back()) screen = 'menu';
  });
}

function controlsScreen() {
  ui.panel('controls', { w: 560, title: 'How to Play' }, () => {
    ui.label('Mine ore (blue crystals) and flux (purple vents, after building an extractor on one) with your workers, build a base, train an army and destroy every enemy structure.', { size: 14, dim: true });
    const rows = [
      ['Select', 'Left-click / drag a box · Shift adds · double-click: all of a type'],
      ['Command', 'Right-click: move, attack, gather, rally'],
      ['Attack-move / Stop / Hold', 'A then click · S · H'],
      ['Build', 'Select workers, B, then the building key'],
      ['Train', 'Select a building, press the unit key · Esc cancels'],
      ['Groups', 'Ctrl+1-9 set · 1-9 select (twice: jump)'],
      ['Camera', 'Arrows / screen edges / middle-drag / wheel · Space: home'],
      ['Idle worker / Menu', 'F1 · F10 or Esc'],
      ['Fullscreen', 'From the menu · hold Esc to leave'],
    ];
    for (const [a, k] of rows) ui.selectable(a, false, { id: a, right: k });
    ui.label('Forge: armoured; a Rigger stays to build each structure. Bloom: regenerates; a Grub turns into the structure.', { size: 13, dim: true });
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

/** Menu background: a CPU-vs-CPU match with a drifting camera. */
function attractFrame(width, height, dt) {
  if (!attract || attract.sess.state.over && attract.sess.state.tick > (attract.overAt ||= attract.sess.state.tick + 200)) startAttract();
  const g = attract;
  // Follow the action: the centroid of armed units, slowly.
  const s = g.sess.state;
  let n = 0, x = 0, y = 0;
  for (const e of s.ents) if (e.alive && e.kind === K_UNIT && UNITS[e.type].role !== WORKER) { x += e.x; y += e.y; n++; }
  if (!n) { const hq = s.ents.find((e) => e.alive && e.kind === K_BLD); if (hq) { x = hq.x; y = hq.y; n = 1; } }
  if (n) {
    const v = g.view, ox = v.x, oy = v.y;
    v.centerOn(x / n, y / n);
    v.x = ox + (v.x - ox) * Math.min(1, dt * 0.4); v.y = oy + (v.y - oy) * Math.min(1, dt * 0.4);
  }
  g.view.clamp(s.W, s.H, 0);
  gameFrame(g, width, height, dt, false);
  app.batch.rect(0, 0, width, height, '#05080488');
}

// --- frame ------------------------------------------------------------------------------------------

/** @type {any} */ (window).__ironvale = {
  client, get G() { return G; }, get attract() { return attract; }, get screen() { return screen; }, startCPU, skirmish,
  encode, UNITS, BLDS, K_UNIT, K_BLD, K_ORE,
};

connect();

app.run(({ dt, width, height }) => {
  if (input.pressed('F3')) showDebug = !showDebug;
  if (screen === 'game' && G) {
    gameFrame(G, width, height, dt, true);
    gameOverlay(G);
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
            if (ui.button('Play vs CPU (offline)')) screen = 'skirmish';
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
  if (statusMsg) {
    ui.panel('status', { w: 420, anchor: 'top', background: true, padding: 10 }, () => {
      ui.label(statusMsg, { align: 'center', size: 14 });
    });
  }
});
