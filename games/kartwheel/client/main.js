// Kartwheel client: menus, lobby, online races with client-side prediction
// (own kart) and interpolation (everyone else), spectating, and offline
// time trials.
import {
  createApp, GameClient, identity, AccountWidget, SnapshotBuffer, InputPredictor, CorrectionSmoother,
  Camera, createTheme, defaultTheme, mat4,
} from '../lib/slop/index.js';
import { defaultTrack, grid, stepKart, speedOf, IN, ITEM, DT, Laps, MaxSpeed } from './sim.js';
import { decodeSnapshot, lerpKart, RACE, EV, COUNTDOWN_TICKS } from './net.js';
import {
  buildTrack, buildKart, buildProps, drawKart, drawWorldItems, ChaseCam, drawMinimap, drawItemIcon,
  KART_COLORS, SKY, ITEM_NAMES,
} from './render.js';

const theme = createTheme(defaultTheme, {
  font: '"Trebuchet MS", system-ui, sans-serif',
  colors: { primary: '#ff6b35', primaryHover: '#ff8a5c', accent: '#2ec4b6', focus: '#ffd166', panel: '#14213df0', selection: '#ff6b3544' },
});
const app = await createApp({ clearColor: SKY, theme });
const { ui, input, audio, r3d, gl } = app;
const id = identity();
const client = new GameClient({ game: 'kartwheel' });
const account = new AccountWidget(id);

const track = defaultTrack();
const meshes = buildTrack(gl, track);
const kartMeshes = KART_COLORS.map((c) => buildKart(gl, c));
const props = buildProps(gl);
const boxPositions = [];
for (let i = 0; i < track.BoxSegs.length * 3; i++) {
  const seg = track.BoxSegs[Math.floor(i / 3)], lat = (i % 3 - 1) * 4.5;
  boxPositions.push([track.X[seg] - track.TZ[seg] * lat, track.Z[seg] + track.TX[seg] * lat]);
}
const camera = new Camera();
const chase = new ChaseCam();
r3d.fog = { color: [0.56, 0.83, 1], near: 120, far: 420 };
r3d.light = { dir: [-0.35, -0.85, -0.4], color: [1, 0.96, 0.88] };
r3d.ambient = { sky: [0.55, 0.62, 0.72], ground: [0.25, 0.3, 0.2] };

// --- input ------------------------------------------------------------------------

input.bind('k_left', ['ArrowLeft', 'KeyA', 'Pad:Left', 'Pad:LStickLeft']);
input.bind('k_right', ['ArrowRight', 'KeyD', 'Pad:Right', 'Pad:LStickRight']);
input.bind('k_gas', ['ArrowUp', 'KeyW', 'Pad:A', 'Pad:RT']);
input.bind('k_brake', ['ArrowDown', 'KeyS', 'Pad:B', 'Pad:LT']);
input.bind('k_drift', ['Space', 'ShiftLeft', 'ShiftRight', 'Pad:RB']);
input.bind('k_item', ['KeyE', 'KeyJ', 'ControlLeft', 'Pad:X', 'Pad:LB']);

/** Debug autopilot (window.__kartwheel.autopilot = true): steer at the centre line ahead. */
let autopilot = false;
function autopilotBits(k) {
  const i = (k.Seg + 6) % track.N;
  const dx = track.X[i] - k.X, dz = track.Z[i] - k.Z, l = Math.hypot(dx, dz) || 1;
  const side = (-k.HZ * dx + k.HX * dz) / l;
  return IN.GAS | (side > 0.05 ? IN.RIGHT : side < -0.05 ? IN.LEFT : 0) | (k.Item ? IN.ITEM : 0);
}

function inputBits() {
  if (autopilot) {
    const k = race?.me || trial?.kart;
    if (k) return autopilotBits(k) & ~(k.Prev & IN.ITEM);
  }
  if (ui.wantsKeyboard) return 0;
  let b = 0;
  if (input.isDown('k_left')) b |= IN.LEFT;
  if (input.isDown('k_right')) b |= IN.RIGHT;
  if (input.isDown('k_gas')) b |= IN.GAS;
  if (input.isDown('k_brake')) b |= IN.BRAKE;
  if (input.isDown('k_drift')) b |= IN.DRIFT;
  if (input.isDown('k_item')) b |= IN.ITEM;
  return b;
}

// --- state ------------------------------------------------------------------------

/** @type {'connecting'|'menu'|'lobby'|'race'|'trial'|'rooms'|'leaderboard'|'account'|'controls'} */
let screen = 'connecting';
let connectError = '';
let statusMsg = '';
let busy = false;
let joinCode = '';
let showDebug = false;
let confirmLeave = false;
/** @type {any[]} */
let rooms = [];
/** @type {any} */
let leaderboard = null;

/**
 * The online race in progress.
 * @type {null | {slot: number, racers: any[], snaps: SnapshotBuffer<any>, pred: InputPredictor|null,
 *   me: any, smooth: CorrectionSmoother, roomTick: number, raceTick: number, acc: number, evTick: number,
 *   watch: number, last: any, corrections: number}}
 */
let race = null;
/** Offline time trial. */
let trial = null;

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
  if (!r) { endRace(); if (['lobby', 'race'].includes(screen)) screen = 'menu'; }
});

async function act(fn) {
  if (busy) return;
  busy = true;
  statusMsg = '';
  try { await fn(); } catch (e) { statusMsg = e.message || String(e); }
  busy = false;
}

// --- sound -------------------------------------------------------------------------

const sfx = {
  beep: (hi) => audio.tone({ freq: hi ? 880 : 440, duration: hi ? 0.4 : 0.15, volume: 0.12, type: 'square' }),
  pickup: () => [0, 1, 2].forEach((i) => audio.tone({ freq: 660 * 2 ** (i * 4 / 12), duration: 0.06, delay: i * 0.05, volume: 0.08, type: 'triangle' })),
  boost: () => audio.noise({ duration: 0.35, volume: 0.15, freq: 1800 }),
  spin: () => audio.tone({ freq: 500, duration: 0.5, volume: 0.12, type: 'sawtooth', slide: 0.3 }),
  use: () => audio.tone({ freq: 300, duration: 0.1, volume: 0.1, type: 'square', slide: 1.6 }),
  finish: () => [0, 4, 7, 12].forEach((s, i) => audio.tone({ freq: 523 * 2 ** (s / 12), duration: 0.18, delay: i * 0.12, volume: 0.12, type: 'square' })),
  bump: () => audio.noise({ duration: 0.08, volume: 0.12, freq: 300 }),
};

// --- online race ---------------------------------------------------------------------

function startRace() {
  const room = client.room;
  const racers = room.meta.racers;
  const playing = room.players.some((p) => client.player && p.id === client.player.id);
  const slot = playing ? racers.findIndex((r) => client.player && r.id === client.player.id) : -1;
  endRace();
  race = {
    slot, racers,
    snaps: new SnapshotBuffer(client, { tickRate: 60, decode: (b) => decodeSnapshot(b) }),
    pred: slot >= 0 ? new InputPredictor(client, { redundancy: 6 }) : null,
    me: null, smooth: new CorrectionSmoother(2, { rate: 8, snap: 6 }),
    roomTick: -1, raceTick: 0, acc: 0, evTick: -1, watch: 0, last: null, corrections: 0,
  };
  chase.init = false;
  confirmLeave = false;
  screen = 'race';
}

function endRace() {
  if (!race) return;
  race.snaps.dispose();
  race.pred?.dispose();
  race = null;
}

/** Rewind the predicted kart to the newest snapshot and replay unacked inputs. */
function reconcile(R) {
  const latest = R.snaps.latest;
  if (!latest || latest.tick === R.roomTick) return;
  R.roomTick = latest.tick;
  R.raceTick = latest.state.tick;
  R.last = latest.state;
  if (!R.pred) return;
  const server = latest.state.karts[R.slot];
  if (!server) return;
  const own = { ...server };
  const ack = R.pred.ackFor(latest.tick);
  const raceTick = latest.state.tick;
  const ok = R.pred.replay(latest.tick, (inp, seq) => stepKart(own, inp, track, raceTick + ((seq - ack) | 0) > COUNTDOWN_TICKS));
  if (!R.me) { R.me = own; return; }
  if (!ok) return;
  const before = [R.me.X, R.me.Z];
  if (Math.abs(before[0] - own.X) > 1e-6 || Math.abs(before[1] - own.Z) > 1e-6) R.corrections++;
  R.smooth.correct(before, [own.X, own.Z]);
  R.me = own;
}

/** Effects and sounds for snapshot events (each snapshot once). */
function raceEvents(R) {
  for (const s of R.snaps.buf) {
    if (s.tick <= R.evTick) continue;
    R.evTick = s.tick;
    for (const e of s.state.events) {
      const mine = e.kart === R.slot;
      if (e.kind === EV.PICKUP && mine) sfx.pickup();
      if (e.kind === EV.SPIN && (mine || R.slot < 0)) sfx.spin();
      if (e.kind === EV.USE && mine) sfx.use();
      if (e.kind === EV.FINISH && mine) sfx.finish();
    }
  }
}

let lastCount = '';
function countdownText(raceTick) {
  if (raceTick < COUNTDOWN_TICKS) return String(3 - Math.floor(raceTick / 60));
  if (raceTick < COUNTDOWN_TICKS + 60) return 'GO!';
  return '';
}

function raceScreen(width, height, dt) {
  const R = race;
  if (!R) { screen = 'lobby'; return; }
  reconcile(R);
  raceEvents(R);
  // Fixed-rate input sampling and prediction.
  R.acc = Math.min(R.acc + dt, 0.25);
  while (R.acc >= DT) {
    R.acc -= DT;
    if (!R.pred) continue;
    const bits = confirmLeave ? 0 : inputBits();
    const seq = R.pred.push(bits);
    if (R.me) {
      const prevBoost = R.me.BoostT, prevV = Math.hypot(R.me.VX, R.me.VZ);
      stepKart(R.me, bits, track, R.raceTick + ((seq - R.pred.ack) | 0) > COUNTDOWN_TICKS);
      if (R.me.BoostT > prevBoost + 5) sfx.boost();
      if (prevV - Math.hypot(R.me.VX, R.me.VZ) > 4) sfx.bump();
    }
  }
  R.smooth.update(dt);
  const { a, b, t } = R.snaps.sample();
  if (!b) { drawSky(width, height); app.batch.text('Waiting for the race…', width / 2, height / 2, { size: 22, align: 'center', color: '#ffffff' }); return; }
  const karts = b.state.karts.map((k, i) => lerpKart(a?.state.karts[i], k, t));
  if (R.me && R.slot >= 0) karts[R.slot] = { ...R.me, X: R.me.X + R.smooth.offset[0], Z: R.me.Z + R.smooth.offset[1] };
  // Spectators follow the leader (or cycle with left/right).
  if (R.slot < 0) {
    if (input.pressed('k_left')) R.watch = (R.watch + karts.length - 1) % karts.length;
    if (input.pressed('k_right')) R.watch = (R.watch + 1) % karts.length;
  }
  const focus = R.slot >= 0 ? R.slot : R.watch;
  drawWorld(karts, b.state, focus, dt, width, height);
  const last = R.last || b.state;
  const ct = countdownText(R.raceTick);
  if (ct !== lastCount && ct) sfx.beep(ct === 'GO!');
  lastCount = ct;
  drawHUD(width, height, karts, focus, R.slot >= 0 ? R.me : karts[focus], last, R.racers, ct, R.raceTick);
  if (showDebug && R.pred) debugOverlay(R);
}

function drawSky(width, height) {
  app.batch.gradientRect(0, 0, width, height, '#6cc4ff', '#c9ecff');
}

function drawWorld(karts, state, focus, dt, width, height) {
  drawSky(width, height);
  app.batch.flush();
  const k = karts[focus];
  if (k) chase.update(camera, k, dt, k.BoostT > 0);
  r3d.begin(camera, width / height);
  r3d.draw(meshes.ground, mat4.create(), { color: '#67b357' });
  r3d.draw(meshes.sceneryMesh, mat4.create(), { cull: false });
  r3d.draw(meshes.roadMesh, mat4.create(), { cull: false });
  r3d.draw(meshes.padMesh, mat4.create(), { emissive: 0.5 + Math.sin(app.time * 8) * 0.25, cull: false });
  drawWorldItems(r3d, props, boxPositions, state.boxes, state.objects, app.time);
  karts.forEach((kk, i) => drawKart(r3d, kartMeshes[i % kartMeshes.length], props, kk, app.time, { seed: i }));
  r3d.end();
}

const ORD = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');

function fmtTime(ticks) {
  const ms = Math.max(0, Math.round(ticks * 1000 / 60));
  const m = Math.floor(ms / 60000), s = Math.floor(ms / 1000) % 60, cs = Math.floor(ms / 10) % 100;
  return `${m}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function outlined(text, x, y, o) {
  const b = app.batch;
  b.text(text, x + 2, y + 3, { ...o, color: '#00000088' });
  b.text(text, x, y, o);
}

function drawHUD(width, height, karts, focus, me, last, racers, countText, raceTick) {
  const b = app.batch;
  const sk = last.karts[focus];
  if (me && sk) {
    const place = sk.place || 1;
    outlined(ORD(place), 24, height - 110, { size: 72, weight: 900, color: place === 1 ? '#ffd166' : '#ffffff' });
    outlined(`/${karts.length}`, 24 + b.measureText(ORD(place), { size: 72, weight: 900 }).width + 6, height - 70, { size: 28, weight: 800, color: '#ffffffcc' });
    const lap = Math.min(Laps, me.Lap + 1);
    outlined(me.Done ? 'FINISHED' : `LAP ${lap}/${Laps}`, 24, 20, { size: 32, weight: 900, color: '#ffffff' });
    outlined(fmtTime(Math.max(0, (sk.Done ? sk.finishT : raceTick - COUNTDOWN_TICKS))), 24, 58, { size: 22, weight: 700, color: '#ffffffdd' });
    // Item slot.
    const s = 84, ix = width / 2 - s / 2, iy = 16;
    b.rect(ix - 4, iy - 4, s + 8, s + 8, '#00000066', 14);
    b.rect(ix, iy, s, s, '#ffffff22', 12);
    if (me.Item) {
      drawItemIcon(b, me.Item, width / 2, iy + s / 2, s);
      b.text(ITEM_NAMES[me.Item], width / 2, iy + s + 10, { size: 13, weight: 800, align: 'center', color: '#ffffff' });
    }
    // Speed and boost.
    const v = Math.max(0, speedOf(me)) * 3.6;
    outlined(`${Math.round(v)}`, width - 230, height - 92, { size: 44, weight: 900, color: me.BoostT > 0 ? '#ffb020' : '#ffffff', align: 'right' });
    b.text('km/h', width - 226, height - 70, { size: 14, color: '#ffffffcc' });
    if (me.Drift) {
      const c = me.DriftT >= 110 ? '#ff8c1a' : me.DriftT >= 50 ? '#4cc9f0' : '#ffffff88';
      b.rect(width - 330, height - 40, Math.min(1, me.DriftT / 110) * 110, 8, c, 4);
    }
    if (me.SpinT > 0) outlined('SPUN OUT!', width / 2, height * 0.3, { size: 36, weight: 900, align: 'center', color: '#ff4d4d' });
    if (me.Done && sk.Done) outlined(`${ORD(sk.place)} PLACE!`, width / 2, height * 0.26, { size: 56, weight: 900, align: 'center', color: '#ffd166' });
  }
  // Standings.
  const order = last.karts.map((k, i) => ({ i, place: k.place })).sort((x, y) => x.place - y.place);
  order.forEach((o, n) => {
    const y = 110 + n * 26, name = racers[o.i]?.name || `Racer ${o.i + 1}`;
    b.rect(20, y, 190, 22, o.i === focus ? '#ffffff44' : '#00000044', 6);
    b.rect(20, y, 6, 22, KART_COLORS[o.i % KART_COLORS.length], 3);
    b.text(`${o.place}. ${name}${racers[o.i]?.bot ? ' ·' : ''}`, 32, y + 4, { size: 14, weight: 700, color: '#ffffff' });
  });
  const mm = Math.min(180, height * 0.3);
  drawMinimap(b, track, karts, focus, width - mm - 20, height - mm - 110, mm);
  if (countText) outlined(countText, width / 2, height * 0.32, { size: 110, weight: 900, align: 'center', color: countText === 'GO!' ? '#5cdb5c' : '#ffd166' });
}

function debugOverlay(R) {
  const p = R.pred;
  const lines = [
    `fps ${app.fps.toFixed(0)}  rtt ${client.rtt.toFixed(0)}ms ±${client.jitter.toFixed(0)}`,
    `pending inputs ${p.pending}  ack ${p.ack}  sent ${p.stats.sent}`,
    `corrections ${R.corrections}  offset ${Math.hypot(...R.smooth.offset).toFixed(2)}m`,
    `snapshot delay ${R.snaps.delay.toFixed(0)}ms`,
  ];
  app.batch.rect(width0() / 2 - 180, 120, 360, lines.length * 18 + 12, '#000000aa', 6);
  lines.forEach((l, i) => app.batch.text(l, width0() / 2 - 172, 126 + i * 18, { size: 13, font: 'ui-monospace, monospace', color: '#9fffd0' }));
}
const width0 = () => app.width;

function raceOverlay() {
  const room = client.room;
  const R = race;
  if (room && room.phase === 'results' && room.meta.result) {
    resultsPanel(room.meta.result);
    return;
  }
  if (room && room.phase === 'lobby') { endRace(); screen = 'lobby'; return; }
  if (R && R.slot < 0) {
    ui.panel('specbar', { w: 360, anchor: 'bottom', background: false, padding: 10 }, () => {
      ui.label('Spectating · ←/→ to switch racer', { align: 'center' });
      if (ui.button('Leave') || ui.back()) act(async () => { endRace(); await client.leaveRoom(); screen = 'menu'; });
    });
    return;
  }
  if (ui.back()) confirmLeave = !confirmLeave;
  if (confirmLeave) {
    ui.panel('leave', { w: 320, title: 'Leave race?' }, () => {
      ui.label('A bot takes over your kart.', { dim: true });
      ui.row(2, () => {
        if (ui.button('Keep racing', { primary: true })) confirmLeave = false;
        if (ui.button('Leave')) act(async () => { endRace(); await client.leaveRoom(); screen = 'menu'; });
      });
    });
  }
}

function resultsPanel(res) {
  ui.panel('results', { w: 460, title: 'Results' }, () => {
    for (const p of res.players) {
      const me = client.player && p.id === client.player.id;
      const d = Math.round(p.delta || 0);
      const right = `${p.timeMs ? fmtTime(p.timeMs * 60 / 1000) : 'DNF'}${res.rated && !p.bot ? `  ${Math.round(p.rating)} (${d >= 0 ? '+' : ''}${d})` : ''}`;
      ui.selectable(`${ORD(p.place)}  ${p.name}${p.bot ? ' (bot)' : ''}`, !!me, { id: 'r' + p.slot, right });
    }
    ui.label(res.rated ? 'Rated race' : 'Unrated (ratings need two or more people)', { dim: true, size: 13 });
    ui.label('Back to the lobby shortly…', { dim: true, size: 13 });
  });
}

// --- lobby & menus -------------------------------------------------------------------

let orbit = 0;
/** Slow flyover of the track behind menus. */
function attract(width, height, dt) {
  drawSky(width, height);
  app.batch.flush();
  orbit += dt * 0.05;
  camera.position = [Math.cos(orbit) * 150, 70, Math.sin(orbit) * 150];
  camera.target = [0, 0, 0];
  camera.fov = 55 * Math.PI / 180;
  camera.far = 900;
  r3d.begin(camera, width / height);
  r3d.draw(meshes.ground, mat4.create(), { color: '#67b357' });
  r3d.draw(meshes.sceneryMesh, mat4.create(), { cull: false });
  r3d.draw(meshes.roadMesh, mat4.create(), { cull: false });
  r3d.draw(meshes.padMesh, mat4.create(), { emissive: 0.6, cull: false });
  drawWorldItems(r3d, props, boxPositions, 0xffff, [], app.time);
  // A few karts parade around.
  for (let i = 0; i < 4; i++) {
    const f = (app.time * 0.04 + i * 0.03) % 1, seg = Math.floor(f * track.N), nx = (seg + 1) % track.N, u = f * track.N - seg;
    const k = { X: track.X[seg] + (track.X[nx] - track.X[seg]) * u, Z: track.Z[seg] + (track.Z[nx] - track.Z[seg]) * u, HX: track.TX[seg], HZ: track.TZ[seg], VX: 0, VZ: 0, SpinT: 0, Drift: 0, BoostT: 0, DriftT: 0 };
    drawKart(r3d, kartMeshes[i], props, k, app.time, { seed: i });
  }
  r3d.end();
}

function drawTitle(width, y) {
  const word = 'KARTWHEEL';
  const size = Math.min(88, width / 9);
  const total = app.batch.measureText(word, { size, weight: 900, font: theme.font }).width;
  let x = width / 2 - total / 2;
  for (let i = 0; i < word.length; i++) {
    const bob = Math.sin(app.time * 2.5 + i * 0.5) * 4;
    const c = KART_COLORS[i % KART_COLORS.length];
    app.batch.text(word[i], x + 4, y + bob + 5, { size, weight: 900, font: theme.font, color: '#00000055' });
    x += app.batch.text(word[i], x, y + bob, { size, weight: 900, font: theme.font, color: c });
  }
}

function menuScreen(width, height) {
  drawTitle(width, Math.max(24, height * 0.08));
  ui.panel('menu', { w: 380, y: 60 }, () => {
    const acc = id.account;
    ui.label(acc ? `Racing as ${acc.name}` : '', { dim: true, align: 'center' });
    if (ui.button('Quick Race', { primary: true })) act(async () => { await client.quickMatch('race'); screen = 'lobby'; });
    if (ui.button('Create Private Room')) act(async () => { await client.createRoom('race', true); screen = 'lobby'; });
    ui.row(2, () => {
      joinCode = ui.textField('code', joinCode.toUpperCase(), { placeholder: 'Room code', maxLength: 5 });
      if (ui.button('Join') || ui.submitted === 'code') act(async () => { await client.joinRoom(joinCode); screen = 'lobby'; });
    });
    if (ui.button('Time Trial (offline)')) startTrial();
    if (ui.button('Watch Races')) { screen = 'rooms'; refreshRooms(); }
    ui.row(2, () => {
      if (ui.button('Leaderboard')) { screen = 'leaderboard'; loadLeaderboard(); }
      if (ui.button('Account')) screen = 'account';
    });
    if (ui.button('Controls')) screen = 'controls';
  });
}

function lobbyScreen() {
  const room = client.room;
  if (!room) { screen = 'menu'; return; }
  const meta = room.meta || {};
  const me = room.players.find((p) => client.player && p.id === client.player.id);
  ui.panel('lobby', { w: 440, title: room.private ? `Room ${room.code}` : 'Quick Race' }, () => {
    if (room.private) ui.label(`Share the code ${room.code} with friends.`, { dim: true, size: 14 });
    if (!me) ui.label('You are spectating.', { color: theme.colors.accent });
    if (meta.result && room.phase !== 'playing') {
      ui.label('Last race', { weight: 800 });
      for (const p of meta.result.players.slice(0, 3)) ui.selectable(`${ORD(p.place)}  ${p.name}`, false, { id: 'lr' + p.slot, right: p.timeMs ? fmtTime(p.timeMs * 60 / 1000) : 'DNF' });
      ui.separator();
    }
    ui.label(`Racers (${room.players.length}/${room.max})`, { weight: 800 });
    room.players.forEach((p, i) => {
      const tags = [p.id === meta.host ? 'host' : '', p.ready ? 'ready' : ''].filter(Boolean).join(' · ');
      ui.selectable(p.name, client.player && p.id === client.player.id, { id: 'p' + p.id, right: tags });
    });
    ui.label(`${Math.max(0, room.max - room.players.length)} bots will fill the grid.`, { dim: true, size: 14 });
    if (room.phase === 'playing') ui.label('Race in progress — you can watch.', { color: theme.colors.accent, align: 'center' });
    else if (meta.countdown > 0) ui.label(`Starting in ${Math.ceil(meta.countdown)}…`, { color: theme.colors.focus, align: 'center', size: 20, weight: 800 });
    else ui.label('Ready up to start.', { dim: true, size: 14, align: 'center' });
    ui.row(me && me.id === meta.host && room.private ? 3 : 2, () => {
      if (me && room.phase === 'lobby' && ui.button(me.ready ? 'Not ready' : 'Ready', { primary: !me.ready })) client.send('ready', { ready: !me.ready });
      if (me && me.id === meta.host && room.private && room.phase === 'lobby' && ui.button('Start')) client.send('start');
      if (ui.button('Leave') || ui.back()) act(async () => { await client.leaveRoom(); screen = 'menu'; });
    });
  });
}

async function refreshRooms() {
  try { rooms = await client.listRooms('race'); } catch (e) { statusMsg = e.message; }
}

async function loadLeaderboard() {
  leaderboard = null;
  try {
    const [top, me] = await Promise.all([client.rpc('leaderboard'), client.rpc('profile')]);
    leaderboard = { top, me };
  } catch (e) { statusMsg = e.message; }
}

function roomsScreen() {
  ui.panel('rooms', { w: 460, title: 'Races' }, () => {
    if (!rooms.length) ui.label('No public races right now.', { dim: true });
    for (const r of rooms) {
      const open = r.phase === 'lobby' && r.open;
      if (ui.selectable(`${r.players}/${r.max} racers · ${r.phase}`, false, { id: r.id, right: open ? 'Join' : 'Watch' })) {
        if (open) act(async () => { await client.joinRoom(r.id); screen = 'lobby'; });
        else act(async () => { await client.spectate(r.id); screen = 'lobby'; });
      }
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
      const me = leaderboard.me;
      ui.label(`You: ${Math.round(me.rating)} · ${me.games} races · ${me.wins} wins`, { dim: true, size: 14 });
      ui.label(`Best time trial: ${bestTrial() ? fmtTime(bestTrial()) : '—'}`, { dim: true, size: 14 });
      ui.separator();
      if (!leaderboard.top.length) ui.label('No rated races yet.', { dim: true });
      leaderboard.top.forEach((r, i) => ui.selectable(`${i + 1}. ${r.name}`, !!id.account && r.id === id.account.id, { id: 'lb' + i, right: `${Math.round(r.rating)}  (${r.wins}/${r.games})` }));
    }
    if (ui.button('Back') || ui.back()) screen = 'menu';
  });
}

function controlsScreen() {
  ui.panel('controls', { w: 440, title: 'Controls' }, () => {
    const rows = [
      ['Steer', '← → / A D / stick'], ['Accelerate', '↑ / W / A button'], ['Brake / reverse', '↓ / S / B button'],
      ['Drift (hold while turning)', 'Space / Shift / RB'], ['Use item', 'E / J / Ctrl / X'], ['Leave', 'Esc'], ['Network stats', 'F3'],
    ];
    for (const [a, k] of rows) ui.selectable(a, false, { id: a, right: k });
    ui.label('Hold drift through a corner and release for a mini-turbo: blue sparks for a short boost, orange for a long one. Orange pads boost you too.', { dim: true, size: 14 });
    if (ui.button('Back') || ui.back()) screen = 'menu';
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

// --- time trial -------------------------------------------------------------------------

const bestTrial = () => Number(localStorage.getItem('kartwheel.best') || 0);

function startTrial() {
  trial = { kart: grid(track, 0), tick: 0, acc: 0, laps: [], lapStart: COUNTDOWN_TICKS, paused: false, best: bestTrial(), newBest: false };
  chase.init = false;
  screen = 'trial';
}

function trialScreen(width, height, dt) {
  const T = trial;
  if (!T.paused) {
    T.acc = Math.min(T.acc + dt, 0.25);
    while (T.acc >= DT) {
      T.acc -= DT;
      T.tick++;
      const lap = T.kart.Lap, wasDone = T.kart.Done, boost = T.kart.BoostT;
      stepKart(T.kart, inputBits(), track, T.tick > COUNTDOWN_TICKS);
      if (T.kart.BoostT > boost + 5) sfx.boost();
      if (T.kart.Lap > lap) { T.laps.push(T.tick - T.lapStart); T.lapStart = T.tick; }
      if (T.kart.Done && !wasDone) {
        T.total = T.tick - COUNTDOWN_TICKS;
        sfx.finish();
        if (!T.best || T.total < T.best) { localStorage.setItem('kartwheel.best', String(T.total)); T.newBest = true; }
      }
    }
  } else T.acc = 0;
  const ct = countdownText(T.tick);
  if (ct !== lastCount && ct) sfx.beep(ct === 'GO!');
  lastCount = ct;
  drawWorld([T.kart], { boxes: 0, objects: [] }, 0, dt, width, height);
  const b = app.batch;
  const k = T.kart;
  outlined(k.Done ? 'FINISHED' : `LAP ${Math.min(Laps, k.Lap + 1)}/${Laps}`, 24, 20, { size: 32, weight: 900, color: '#ffffff' });
  outlined(fmtTime(k.Done ? T.total : Math.max(0, T.tick - COUNTDOWN_TICKS)), 24, 58, { size: 26, weight: 800, color: '#ffffff' });
  T.laps.forEach((l, i) => b.text(`Lap ${i + 1}  ${fmtTime(l)}`, 24, 96 + i * 20, { size: 15, weight: 700, color: '#ffffffdd' }));
  if (T.best) b.text(`Best  ${fmtTime(T.best)}`, 24, 96 + T.laps.length * 20, { size: 15, weight: 700, color: '#ffd166' });
  const v = Math.max(0, speedOf(k)) * 3.6;
  outlined(`${Math.round(v)}`, width - 230, height - 92, { size: 44, weight: 900, color: k.BoostT > 0 ? '#ffb020' : '#ffffff', align: 'right' });
  b.text('km/h', width - 226, height - 70, { size: 14, color: '#ffffffcc' });
  const mm = Math.min(180, height * 0.3);
  drawMinimap(b, track, [k], 0, width - mm - 20, height - mm - 110, mm);
  if (ct) outlined(ct, width / 2, height * 0.32, { size: 110, weight: 900, align: 'center', color: ct === 'GO!' ? '#5cdb5c' : '#ffd166' });
  void MaxSpeed;
}

function trialOverlay() {
  const T = trial;
  if (T.kart.Done) {
    ui.panel('trialdone', { w: 340, title: T.newBest ? 'New best time!' : 'Finished' }, () => {
      ui.label(fmtTime(T.total), { align: 'center', size: 28, weight: 800 });
      if (ui.button('Again', { primary: true })) startTrial();
      if (ui.button('Menu') || ui.back()) { trial = null; screen = client.connected ? 'menu' : 'connecting'; }
    });
    return;
  }
  if (ui.back()) T.paused = !T.paused;
  if (T.paused) {
    ui.panel('pause', { w: 300, title: 'Paused' }, () => {
      if (ui.button('Resume', { primary: true })) T.paused = false;
      if (ui.button('Restart')) startTrial();
      if (ui.button('Menu')) { trial = null; screen = client.connected ? 'menu' : 'connecting'; }
    });
  }
}

// --- frame -------------------------------------------------------------------------------

/** @type {any} */ (window).__kartwheel = { client, get race() { return race; }, get screen() { return screen; }, get trial() { return trial; }, startTrial,
  get autopilot() { return autopilot; }, set autopilot(v) { autopilot = !!v; },
};

connect();

app.run(({ dt, width, height }) => {
  if (input.pressed('F3')) showDebug = !showDebug;
  // Join the race view whenever our room starts one (from the lobby, menus or a spectate).
  const room = client.room;
  if (room && room.phase === 'playing' && room.meta?.racers && !race && screen !== 'trial') startRace();
  switch (screen) {
    case 'race': raceScreen(width, height, dt); raceOverlay(); break;
    case 'trial': trialScreen(width, height, dt); trialOverlay(); break;
    default: {
      attract(width, height, dt);
      switch (screen) {
        case 'connecting':
          drawTitle(width, height * 0.12);
          ui.panel('connecting', { w: 340 }, () => {
            if (connectError) {
              ui.label('Could not connect', { weight: 800 });
              ui.label(connectError, { dim: true, size: 14 });
              if (ui.button('Retry', { primary: true })) connect();
              if (ui.button('Time Trial (offline)')) startTrial();
            } else ui.label('Connecting…', { align: 'center' });
          });
          break;
        case 'menu': menuScreen(width, height); break;
        case 'lobby': lobbyScreen(); break;
        case 'rooms': roomsScreen(); break;
        case 'leaderboard': leaderboardScreen(); break;
        case 'controls': controlsScreen(); break;
        case 'account': accountScreen(); break;
      }
    }
  }
  if (statusMsg) {
    const w = app.batch.measureText(statusMsg, { size: 14 }).width + 32;
    app.batch.rect(width / 2 - w / 2, height - 44, w, 32, '#000000cc', 8);
    app.batch.text(statusMsg, width / 2, height - 28, { size: 14, align: 'center', baseline: 'middle', color: '#ffd0d6' });
  }
});
