// Blockfall client: menus, lobby, rollback versus, spectating, solo practice.
import {
  createApp, GameClient, identity, RollbackSession, SnapshotBuffer, AccountWidget, BinaryReader,
  createTheme, defaultTheme, alpha,
} from '../lib/slop/index.js';
import { blockfallSim, newMatch, step, IN, READY_FRAMES, W, H, HIDDEN, decodeSnapshot } from './sim.js';
import { drawBoard, viewOfSim, viewOfSnapshot, Particles, Popups, COLORS } from './render.js';
import { Environment } from './env.js';

const theme = createTheme(defaultTheme, {
  font: '"Trebuchet MS", system-ui, sans-serif',
  colors: { primary: '#ff4fd8', primaryHover: '#ff7ae2', accent: '#3dc2ff', focus: '#ffe14f', panel: '#0d0f1cf0', selection: '#ff4fd844' },
});

const app = await createApp({ clearColor: '#05060b', theme });
const { ui, input, audio } = app;
const env = new Environment(app);
const id = identity();
const client = new GameClient({ game: 'blockfall' });
const account = new AccountWidget(id);
const particles = new Particles();
const popups = new Popups();

input.bind('left', ['ArrowLeft', 'KeyA', 'Pad:Left', 'Pad:LStickLeft']);
input.bind('right', ['ArrowRight', 'KeyD', 'Pad:Right', 'Pad:LStickRight']);
input.bind('soft', ['ArrowDown', 'KeyS', 'Pad:Down', 'Pad:LStickDown']);
input.bind('hard', ['Space', 'Pad:Up', 'Pad:Y']);
input.bind('cw', ['ArrowUp', 'KeyX', 'KeyW', 'Pad:A']);
input.bind('ccw', ['KeyZ', 'ControlLeft', 'KeyQ', 'Pad:B']);
input.bind('hold', ['KeyC', 'ShiftLeft', 'ShiftRight', 'Pad:LB', 'Pad:RB']);

function inputBits() {
  if (ui.wantsKeyboard) return 0;
  let b = 0;
  if (input.active('left')) b |= IN.LEFT;
  if (input.active('right')) b |= IN.RIGHT;
  if (input.active('soft')) b |= IN.SOFT;
  if (input.active('hard')) b |= IN.HARD;
  if (input.active('cw')) b |= IN.CW;
  if (input.active('ccw')) b |= IN.CCW;
  if (input.active('hold')) b |= IN.HOLD;
  return b;
}

// --- state ------------------------------------------------------------------------

/** @type {'connecting'|'menu'|'lobby'|'play'|'spectate'|'solo'|'rooms'|'leaderboard'|'account'|'controls'} */
let screen = 'connecting';
let connectError = '';
let statusMsg = '';
let joinCode = '';
let busy = false;
/** @type {RollbackSession<any>|null} */
let session = null;
/** @type {{slot: number, id: string, name: string}[]} */
let matchSlots = [];
/** @type {SnapshotBuffer<any>|null} */
let snaps = null;
let spectating = false;
/** @type {any[]|null} */
let lastResults = null;
let confirmLeave = false;
let showDebug = false;
let desyncs = 0;
/** @type {any[]} */
let rooms = [];
/** @type {any} */
let leaderboard = null;
/** @type {any} */
let solo = null;
let soloAcc = 0;
/** per-slot previous stats for effects */
let prevStats = [];
const fx = { flash: [], shake: [] };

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

client.on('reconnecting', () => { statusMsg = 'Connection lost — reconnecting…'; });
client.on('open', () => { statusMsg = ''; });
client.on('room', (r) => {
  if (!r && ['lobby', 'play', 'spectate'].includes(screen)) {
    endSession();
    screen = 'menu';
  }
});
client.on('rb.start', (start) => {
  matchSlots = start.slots;
  lastResults = null;
  prevStats = [];
  if (start.slot < 0) return; // spectators use snapshots
  endSession();
  session = new RollbackSession(client, blockfallSim, start);
  session.on('desync', (d) => { desyncs++; console.warn('desync', d); });
  session.on('end', (r) => { lastResults = r.results; });
  confirmLeave = false;
  screen = 'play';
});
client.on('rb.end', (r) => {
  lastResults = r.results;
  if (screen === 'play') { screen = 'lobby'; ui.blockInput(1.5); }
});

function endSession() {
  if (session) { session.dispose(); session = null; }
}

function startSnapshots() {
  if (snaps) snaps.dispose();
  snaps = new SnapshotBuffer(client, { tickRate: 60, decode: (b) => decodeSnapshot(new BinaryReader(b)) });
}

async function act(fn) {
  if (busy) return;
  busy = true;
  statusMsg = '';
  try { await fn(); } catch (e) { statusMsg = e.message || String(e); }
  busy = false;
}

// --- sound -----------------------------------------------------------------------

const sfx = {
  move: () => audio.tone({ freq: 220, duration: 0.02, volume: 0.04, type: 'triangle' }),
  lock: () => audio.tone({ freq: 140, duration: 0.04, volume: 0.08, type: 'triangle', slide: 0.6 }),
  clear: (n) => [0, 1, 2, 3].slice(0, n + 1).forEach((i) => audio.tone({ freq: 440 * 2 ** ((i * 4) / 12), duration: 0.08, delay: i * 0.06, volume: 0.1, type: 'square' })),
  garbage: () => audio.noise({ duration: 0.25, volume: 0.25, freq: 500 }),
  ko: () => audio.tone({ freq: 300, duration: 0.5, volume: 0.15, type: 'sawtooth', slide: 0.2 }),
  beep: (hi) => audio.tone({ freq: hi ? 880 : 440, duration: 0.12, volume: 0.12, type: 'square' }),
  click: () => audio.tone({ freq: 660, duration: 0.03, volume: 0.06, type: 'triangle' }),
};

// --- layout ------------------------------------------------------------------------

/**
 * Lay out one big board (mine) plus opponents on the sides, or a grid for spectating.
 * @returns {{own: {x:number,y:number,s:number}|null, others: {slot:number,x:number,y:number,s:number}[]}}
 */
function layout(n, mine, width, height) {
  const others = [];
  const slots = [...Array(n).keys()].filter((i) => i !== mine);
  if (mine >= 0) {
    const s = Math.floor(Math.min((height - 110) / (H - HIDDEN), (width * 0.55) / (W + 14)));
    const bw = W * s;
    const own = { x: Math.round(width / 2 - bw / 2), y: Math.round((height - (H - HIDDEN) * s) / 2) + 10, s };
    const sideW = (width - bw - s * 12) / 2 - 24;
    const left = slots.slice(0, Math.ceil(slots.length / 2)), right = slots.slice(left.length);
    [[left, 0], [right, 1]].forEach(([list, side]) => {
      const k = list.length;
      if (!k) return;
      const rows = Math.min(k, 2), cols = Math.ceil(k / rows);
      const cs = Math.max(6, Math.floor(Math.min(sideW / cols / (W + 1.6), (height - 90) / rows / (H - HIDDEN + 2.6), s * 0.6)));
      const cellW = (W + 1.6) * cs, cellH = (H - HIDDEN + 2.6) * cs;
      const x0 = side === 0 ? own.x - s * 6 - 30 - cols * cellW : own.x + bw + s * 6 + 30;
      const y0 = height / 2 - (rows * cellH) / 2 + 10;
      list.forEach((slot, i) => {
        const c = side === 0 ? cols - 1 - Math.floor(i / rows) : Math.floor(i / rows);
        others.push({ slot, x: Math.round(x0 + c * cellW + cs * 0.8), y: Math.round(y0 + (i % rows) * cellH), s: cs });
      });
    });
    return { own, others };
  }
  const cols = Math.min(n, 4), rows = Math.ceil(n / cols);
  const s = Math.floor(Math.min((width - 40) / cols / (W + 3), (height - 120) / rows / (H - HIDDEN + 3)));
  const cellW = (W + 3) * s, cellH = (H - HIDDEN + 3) * s;
  for (let i = 0; i < n; i++) {
    others.push({ slot: i, x: Math.round(width / 2 - (cols * cellW) / 2 + (i % cols) * cellW + s * 1.5), y: Math.round(70 + Math.floor(i / cols) * cellH), s });
  }
  return { own: null, others };
}

const CLEAR_NAMES = ['', 'SINGLE', 'DOUBLE', 'TRIPLE', 'QUAD'];

/** Spawn effects by diffing board stats frame to frame. */
function effects(slot, b, rect, isMe) {
  const p = prevStats[slot];
  prevStats[slot] = { lines: b.lines, incoming: b.incoming, alive: b.alive, combo: b.combo, x: b.x, rot: b.rot, sent: b.sent, cells: b.cellsCount };
  if (!p) return;
  const bw = W * rect.s, bh = (H - HIDDEN) * rect.s;
  if (b.lines > p.lines) {
    const n = b.lines - p.lines;
    fx.flash[slot] = 1;
    particles.burst(rect.x, rect.y + bh * 0.55, bw, bh * 0.45, isMe ? 30 * n : 10 * n, COLORS[1 + ((b.lines * 3) % 7)]);
    if (isMe) {
      sfx.clear(n);
      popups.add(CLEAR_NAMES[n] || `${n} LINES`, rect.x + bw / 2, rect.y + bh * 0.45, n === 4 ? '#ffe14f' : '#ffffff', 34);
      if (b.combo >= 1) popups.add(`COMBO x${b.combo}`, rect.x + bw / 2, rect.y + bh * 0.55, '#3dc2ff', 24);
      env.burst(0.4 + n * 0.25);
    } else env.burst(0.15 * n);
  }
  if (b.incoming < p.incoming && b.lines === p.lines) {
    fx.shake[slot] = 10;
    if (isMe) sfx.garbage();
  }
  if (p.alive && !b.alive) {
    particles.burst(rect.x, rect.y, bw, bh, 40, '#ff4060');
    if (isMe) sfx.ko();
    env.burst(0.8);
  }
  if (isMe && b.alive && (b.cellsCount !== p.cells)) sfx.lock();
}

function countCells(cells) { let n = 0; for (let i = 0; i < cells.length; i++) if (cells[i]) n++; return n; }

/** Draw a set of boards from views; returns danger of own board. */
function drawBoards(views, names, mine, width, height) {
  const L = layout(views.length, mine, width, height);
  let danger = 0;
  const all = [...(L.own ? [{ slot: mine, ...L.own }] : []), ...L.others];
  for (const r of all) {
    const v = views[r.slot];
    if (!v) continue;
    v.cellsCount = countCells(v.cells);
    effects(r.slot, v, r, r.slot === mine);
    const d = drawBoard(app.batch, v, r.x, r.y, r.s, {
      theme, name: names[r.slot], side: mine >= 0 ? r.slot !== mine : true,
      flash: fx.flash[r.slot] || 0, shake: fx.shake[r.slot] || 0, highlight: r.slot === mine,
    });
    if (r.slot === mine || (mine < 0 && r.slot === 0)) danger = d;
  }
  return { danger, own: L.own };
}

function countdownLabel(frame) {
  if (frame >= READY_FRAMES + 40) return '';
  if (frame >= READY_FRAMES) return 'GO!';
  return String(3 - Math.floor(frame / (READY_FRAMES / 3)));
}

let lastBeep = '';
function countdownBeep(label) {
  if (label && label !== lastBeep) sfx.beep(label === 'GO!');
  lastBeep = label;
}

// --- screens ---------------------------------------------------------------------

function drawTitle(width, y) {
  const word = 'BLOCKFALL';
  const size = Math.min(84, width / 10);
  const total = app.batch.measureText(word, { size, weight: 900, font: theme.font }).width;
  let x = width / 2 - total / 2;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    const c = COLORS[1 + (i % 7)];
    const bob = Math.sin(app.time * 2 + i * 0.5) * 4;
    app.batch.setBlend('add');
    app.batch.glow(x + size * 0.3, y + bob + size * 0.4, size * 0.9, alpha(c, 0.18));
    app.batch.setBlend('alpha');
    x += app.batch.text(ch, x, y + bob, { size, weight: 900, font: theme.font, color: c });
  }
}

function menuScreen(width, height) {
  drawTitle(width, Math.max(30, height * 0.12));
  ui.panel('menu', { w: 380, y: 50 }, () => {
    const acc = id.account;
    ui.label(acc ? `Playing as ${acc.name}` : '', { dim: true, align: 'center' });
    if (ui.button('Quick Match', { primary: true })) act(async () => { await client.quickMatch('versus'); screen = 'lobby'; });
    if (ui.button('Create Private Room')) act(async () => { await client.createRoom('versus', true); screen = 'lobby'; });
    ui.row(2, () => {
      joinCode = ui.textField('code', joinCode.toUpperCase(), { placeholder: 'Room code', maxLength: 5 });
      if (ui.button('Join') || ui.submitted === 'code') act(async () => { await client.joinRoom(joinCode); screen = 'lobby'; });
    });
    if (ui.button('Browse & Watch Matches')) { screen = 'rooms'; refreshRooms(); }
    if (ui.button('Solo Practice')) startSolo();
    ui.row(2, () => {
      if (ui.button('Leaderboard')) { screen = 'leaderboard'; loadLeaderboard(); }
      if (ui.button('Account')) screen = 'account';
    });
    if (ui.button('Controls')) screen = 'controls';
    if (busy) ui.label('Working…', { dim: true, align: 'center' });
  });
}

async function refreshRooms() {
  try { rooms = await client.listRooms('versus'); } catch (e) { statusMsg = e.message; }
}

async function loadLeaderboard() {
  leaderboard = null;
  try {
    const [top, me] = await Promise.all([client.rpc('leaderboard'), client.rpc('profile')]);
    leaderboard = { top, me };
  } catch (e) { statusMsg = e.message; }
}

function roomsScreen() {
  ui.panel('rooms', { w: 460, title: 'Matches' }, () => {
    if (!rooms.length) ui.label('No public rooms right now. Start one with Quick Match!', { dim: true });
    for (const r of rooms) {
      const label = `${r.players}/${r.max} players · ${r.phase}`;
      if (ui.selectable(label, false, { id: r.id, right: r.phase === 'lobby' && r.open ? 'Join' : 'Watch' })) {
        if (r.phase === 'lobby' && r.open) act(async () => { await client.joinRoom(r.id); screen = 'lobby'; });
        else act(async () => { await client.spectate(r.id); spectating = true; startSnapshots(); screen = 'spectate'; });
      }
    }
    ui.row(2, () => {
      if (ui.button('Refresh')) refreshRooms();
      if (ui.button('Back') || ui.back()) screen = 'menu';
    });
  });
}

function leaderboardScreen() {
  ui.panel('lb', { w: 480, title: 'Leaderboard' }, () => {
    if (!leaderboard) { ui.label('Loading…', { dim: true }); }
    else {
      const me = leaderboard.me;
      ui.label(`You: ${me.rating} rating · ${me.games} games · ${me.wins} wins · best ${me.bestLines} lines`, { dim: true, size: 14 });
      ui.separator();
      if (!leaderboard.top.length) ui.label('No rated matches yet.', { dim: true });
      leaderboard.top.forEach((r, i) => {
        ui.selectable(`${i + 1}. ${r.name}`, id.account && r.id === id.account.id, { id: 'lb' + i, right: `${r.rating}  (${r.wins}/${r.games})` });
      });
    }
    if (ui.button('Back') || ui.back()) screen = 'menu';
  });
}

function accountScreen() {
  ui.panel('account', { w: 400, title: 'Account' }, () => {
    account.draw(ui);
    ui.separator();
    if (ui.button('Back') || ui.back()) {
      screen = 'menu';
      // Reconnect so the game server sees a changed name or account.
      const acc = id.account;
      if (acc && client.player && (acc.id !== client.player.id || acc.name !== client.player.name)) {
        client.close();
        connect();
      }
    }
  });
}

function controlsScreen() {
  ui.panel('controls', { w: 440, title: 'Controls' }, () => {
    const rows = [
      ['Move', '← → / A D / D-pad'], ['Soft drop', '↓ / S'], ['Hard drop', 'Space / D-pad up / Y'],
      ['Rotate right', '↑ / X / W / A'], ['Rotate left', 'Z / Q / Ctrl / B'], ['Hold', 'C / Shift / LB RB'],
      ['Leave match', 'Esc'], ['Network stats', 'F3'],
    ];
    for (const [a, k] of rows) ui.selectable(a, false, { id: a, right: k });
    ui.label('Clearing 2+ lines sends garbage to an opponent. Clearing lines also cancels garbage heading your way.', { dim: true, size: 14 });
    if (ui.button('Back') || ui.back()) screen = 'menu';
  });
}

function resultsList(results) {
  const sorted = [...results].sort((a, b) => a.place - b.place);
  for (const r of sorted) {
    const delta = r.delta ? ` ${r.delta > 0 ? '+' : ''}${r.delta}` : '';
    ui.selectable(`#${r.place}  ${r.name}`, id.account && r.id === id.account.id, { id: 'res' + r.slot, right: `${r.lines} lines · ${r.rating || ''}${delta}` });
  }
}

function lobbyScreen() {
  const room = client.room;
  if (!room) { screen = 'menu'; return; }
  const meta = room.meta || {};
  const me = room.players.find((p) => client.player && p.id === client.player.id);
  ui.panel('lobby', { w: 440, title: room.private ? `Room ${room.code}` : 'Quick Match' }, () => {
    if (room.private) ui.label(`Share the code ${room.code} with friends.`, { dim: true, size: 14 });
    if (spectating) ui.label('You are spectating.', { color: theme.colors.accent });
    const results = room.phase === 'results' || lastResults ? (meta.results || lastResults) : null;
    if (results && results.length) {
      ui.label('Results', { weight: 800 });
      resultsList(results);
      ui.separator();
    }
    ui.label(`Players (${room.players.length}/${room.max})`, { weight: 800 });
    for (const p of room.players) {
      const tags = [p.id === meta.host ? 'host' : '', p.ready ? 'ready' : ''].filter(Boolean).join(' · ');
      ui.selectable(p.name, client.player && p.id === client.player.id, { id: 'p' + p.id, right: tags });
    }
    if (room.spectators) ui.label(`${room.spectators} watching`, { dim: true, size: 14 });
    if (room.phase === 'playing') ui.label('Match in progress…', { color: theme.colors.accent, align: 'center' });
    else if (meta.countdown > 0) ui.label(`Starting in ${Math.ceil(meta.countdown)}…`, { color: theme.colors.focus, align: 'center', size: 20, weight: 800 });
    else if (room.players.length < 2) ui.label('Waiting for another player…', { dim: true, align: 'center' });
    else ui.label('Everyone ready? The match starts when all players are ready.', { dim: true, size: 14, align: 'center' });
    ui.row(me && me.id === meta.host && room.private ? 3 : 2, () => {
      if (me && room.phase === 'lobby' && ui.button(me.ready ? 'Not ready' : 'Ready', { primary: !me.ready })) client.send('ready', { ready: !me.ready });
      if (me && me.id === meta.host && room.private && room.phase === 'lobby' && ui.button('Start')) client.send('start');
      if (ui.button('Leave') || ui.back()) act(async () => { await client.leaveRoom(); spectating = false; lastResults = null; screen = 'menu'; });
    });
  });
}

function playScreen(width, height, dt) {
  if (!session) { screen = 'lobby'; return 0; }
  session.update(confirmLeave ? 0 : inputBits());
  const m = session.state;
  const views = m.players.map(viewOfSim);
  const names = matchSlots.map((s) => s.name);
  const { danger, own } = drawBoards(views, names, session.slot, width, height);
  const label = countdownLabel(m.frame);
  countdownBeep(label);
  if (label && own) app.batch.text(label, own.x + (W * own.s) / 2, own.y + ((H - HIDDEN) * own.s) / 2, { size: own.s * 3, weight: 900, font: theme.font, align: 'center', baseline: 'middle', color: '#ffffff' });
  if (ui.back() && !confirmLeave) confirmLeave = true;
  if (confirmLeave) {
    ui.panel('leave', { w: 320, title: 'Leave match?' }, () => {
      ui.label('The match keeps running. Leaving counts as a loss.', { dim: true, size: 14 });
      ui.row(2, () => {
        if (ui.button('Stay', { primary: true }) || ui.back()) confirmLeave = false;
        if (ui.button('Leave')) act(async () => { endSession(); await client.leaveRoom(); screen = 'menu'; });
      });
    });
  }
  if (showDebug) debugOverlay();
  return danger;
}

function spectateScreen(width, height) {
  const room = client.room;
  if (!room) { screen = 'menu'; return 0; }
  if (room.phase !== 'playing' || !snaps || !snaps.latest) { lobbyScreen(); return 0; }
  const { b } = snaps.sample();
  if (!b) return 0;
  const views = b.state.players.map(viewOfSnapshot);
  const slots = matchSlots.length ? matchSlots : (room.meta && room.meta.slots) || [];
  const names = slots.map((s) => s.name);
  const { danger } = drawBoards(views, names, -1, width, height);
  app.batch.text('SPECTATING', width / 2, 30, { size: 22, weight: 800, font: theme.font, align: 'center', color: theme.colors.accent });
  ui.panel('specbar', { w: 200, anchor: 'bottom', padding: 10, background: false }, () => {
    if (ui.button('Leave') || ui.back()) act(async () => { await client.leaveRoom(); spectating = false; snaps?.dispose(); snaps = null; screen = 'menu'; });
  });
  return danger;
}

function startSolo() {
  solo = newMatch(1, (Math.random() * 2 ** 32) >>> 0);
  soloAcc = 0;
  prevStats = [];
  matchSlots = [{ slot: 0, id: '', name: id.account ? id.account.name : 'You' }];
  confirmLeave = false;
  screen = 'solo';
}

function soloScreen(width, height, dt) {
  soloAcc += dt;
  const bits = confirmLeave ? 0 : inputBits();
  let n = 0;
  while (soloAcc >= 1 / 60 && n++ < 5) { step(solo, [bits]); soloAcc -= 1 / 60; }
  const { danger, own } = drawBoards(solo.players.map(viewOfSim), [matchSlots[0].name], 0, width, height);
  const label = countdownLabel(solo.frame);
  countdownBeep(label);
  if (label && own) app.batch.text(label, own.x + (W * own.s) / 2, own.y + ((H - HIDDEN) * own.s) / 2, { size: own.s * 3, weight: 900, font: theme.font, align: 'center', baseline: 'middle', color: '#ffffff' });
  if (solo.over && !solo.endedAt) { solo.endedAt = app.time; ui.blockInput(1.2); }
  if (solo.over) {
    ui.panel('solo-over', { w: 320, title: 'Game over' }, () => {
      const b = solo.players[0];
      ui.label(`${b.lines} lines · score ${b.score}`, { align: 'center' });
      ui.row(2, () => {
        if (ui.button('Again', { primary: true })) startSolo();
        if (ui.button('Menu') || ui.back()) screen = 'menu';
      });
    });
  } else {
    if (ui.back()) confirmLeave = !confirmLeave;
    if (confirmLeave) {
      ui.panel('pause', { w: 300, title: 'Paused' }, () => {
        soloAcc = 0;
        if (ui.button('Resume', { primary: true })) confirmLeave = false;
        if (ui.button('Restart')) startSolo();
        if (ui.button('Menu')) screen = 'menu';
      });
    }
  }
  return danger;
}

function debugOverlay() {
  const s = session;
  const lines = [
    `fps ${app.fps.toFixed(0)}  rtt ${client.rtt.toFixed(0)}ms ±${client.jitter.toFixed(0)}`,
    s ? `frame ${s.frame}  confirmed ${s.confirmed}  ahead ${s.frame - s.confirmed}` : '',
    s ? `lead ${s.lead.toFixed(1)}  slack ${s.slack.toFixed(1)}  rollbacks ${s.stats.rollbacks}  resim ${s.stats.resimFrames}` : '',
    `desyncs ${desyncs}${s ? '  stalls ' + s.stats.stalls : ''}`,
  ].filter(Boolean);
  app.batch.rect(8, 8, 360, lines.length * 18 + 12, '#000000aa', 6);
  lines.forEach((l, i) => app.batch.text(l, 16, 14 + i * 18, { size: 13, font: 'ui-monospace, monospace', color: '#9fffd0' }));
}

// --- frame ---------------------------------------------------------------------------

// Debug/test hook (used by the end-to-end test; handy in the console too).
/** @type {any} */ (window).__blockfall = { client, get session() { return session; }, get screen() { return screen; }, get desyncs() { return desyncs; } };

connect();

app.run(({ dt, width, height }) => {
  if (input.pressed('F3')) showDebug = !showDebug;
  for (const k of Object.keys(fx.flash)) fx.flash[k] = Math.max(0, fx.flash[k] - dt * 4);
  for (const k of Object.keys(fx.shake)) fx.shake[k] = Math.max(0, fx.shake[k] - dt * 40);

  let danger = 0, level = 1;
  if (session && screen === 'play') level = session.state.players[Math.max(0, session.slot)]?.level || 1;
  if (solo && screen === 'solo') level = solo.players[0].level;
  env.draw();

  switch (screen) {
    case 'connecting':
      drawTitle(width, height * 0.2);
      ui.panel('connecting', { w: 340 }, () => {
        if (connectError) {
          ui.label('Could not connect', { weight: 800 });
          ui.label(connectError, { dim: true, size: 14 });
          if (ui.button('Retry', { primary: true })) connect();
          if (ui.button('Solo Practice (offline)')) startSolo();
        } else ui.label('Connecting…', { align: 'center' });
      });
      break;
    case 'menu': menuScreen(width, height); break;
    case 'rooms': roomsScreen(); break;
    case 'leaderboard': leaderboardScreen(); break;
    case 'account': accountScreen(); break;
    case 'controls': controlsScreen(); break;
    case 'lobby': lobbyScreen(); break;
    case 'play': danger = playScreen(width, height, dt); break;
    case 'spectate': danger = spectateScreen(width, height); break;
    case 'solo': danger = soloScreen(width, height, dt); break;
  }

  particles.update(dt);
  popups.update(dt);
  particles.draw(app.batch);
  popups.draw(app.batch, theme);
  env.update(dt, { danger, level });

  if (statusMsg) {
    const w = app.batch.measureText(statusMsg, { size: 14 }).width + 32;
    app.batch.rect(width / 2 - w / 2, height - 44, w, 32, '#000000cc', 8);
    app.batch.text(statusMsg, width / 2, height - 28, { size: 14, align: 'center', baseline: 'middle', color: '#ffd0d6' });
  }
  if (client.connected && !['play', 'solo'].includes(screen)) {
    app.batch.text(`${client.rtt.toFixed(0)} ms`, width - 12, 10, { size: 12, align: 'right', color: '#ffffff66' });
  }
});
