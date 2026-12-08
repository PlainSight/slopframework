// Blockfall simulation — an exact mirror of games/blockfall/sim/sim.go.
// Any change here must be made there too; client/test/blockfall.test.js replays
// the Go-generated vectors to prove they agree.

export const W = 10, H = 24, HIDDEN = 4, READY_FRAMES = 120, NEXT_SHOWN = 5;
export const IN = { LEFT: 1, RIGHT: 2, SOFT: 4, HARD: 8, CW: 16, CCW: 32, HOLD: 64, FORFEIT: 0x80000000 };
const DAS = 10, ARR = 2, LOCK_DELAY = 30, MAX_RESETS = 15, MAX_GARBAGE = 8;
export const GARBAGE = 8;
export const PI = 1, PO = 2, PT = 3, PS = 4, PZ = 5, PJ = 6, PL = 7;

const BASE = [
  [],
  [0, 1, 1, 1, 2, 1, 3, 1],
  [1, 0, 2, 0, 1, 1, 2, 1],
  [1, 0, 0, 1, 1, 1, 2, 1],
  [1, 0, 2, 0, 0, 1, 1, 1],
  [0, 0, 1, 0, 1, 1, 2, 1],
  [0, 0, 0, 1, 1, 1, 2, 1],
  [2, 0, 0, 1, 1, 1, 2, 1],
];
const BOX = [0, 4, 4, 3, 3, 3, 3, 3];

/** SHAPES[type][rot] = [x0,y0,x1,y1,x2,y2,x3,y3] */
export const SHAPES = [[]];
for (let t = 1; t <= 7; t++) {
  const rots = [BASE[t].slice()];
  for (let r = 1; r < 4; r++) {
    const prev = rots[r - 1], next = [];
    for (let i = 0; i < 4; i++) {
      const x = prev[i * 2], y = prev[i * 2 + 1];
      if (t === PO) next.push(x, y); else next.push(BOX[t] - 1 - y, x);
    }
    rots.push(next);
  }
  SHAPES.push(rots);
}

const KICKS_JLSTZ = [
  [[0, 0, -1, 0, -1, 1, 0, -2, -1, -2], [0, 0, 1, 0, 1, 1, 0, -2, 1, -2]],
  [[0, 0, 1, 0, 1, -1, 0, 2, 1, 2], [0, 0, 1, 0, 1, -1, 0, 2, 1, 2]],
  [[0, 0, 1, 0, 1, 1, 0, -2, 1, -2], [0, 0, -1, 0, -1, 1, 0, -2, -1, -2]],
  [[0, 0, -1, 0, -1, -1, 0, 2, -1, 2], [0, 0, -1, 0, -1, -1, 0, 2, -1, 2]],
];
const KICKS_I = [
  [[0, 0, -2, 0, 1, 0, -2, -1, 1, 2], [0, 0, -1, 0, 2, 0, -1, 2, 2, -1]],
  [[0, 0, -1, 0, 2, 0, -1, 2, 2, -1], [0, 0, 2, 0, -1, 0, 2, 1, -1, -2]],
  [[0, 0, 2, 0, -1, 0, 2, 1, -1, -2], [0, 0, 1, 0, -2, 0, 1, -2, -2, 1]],
  [[0, 0, 1, 0, -2, 0, 1, -2, -2, 1], [0, 0, -2, 0, 1, 0, -2, -1, 1, 2]],
];
const GRAVITY = [48, 43, 38, 33, 28, 23, 18, 13, 8, 6, 5, 5, 5, 4, 4, 4, 3, 3, 3, 2];
const ATTACK = [0, 0, 1, 2, 4];
const COMBO = [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5];
const SCORE = [0, 100, 300, 500, 800];

/** mulberry32 step on a {s} holder; returns u32. */
function rnext(r) {
  r.s = (r.s + 0x6d2b79f5) >>> 0;
  let t = r.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}

/**
 * @typedef {object} Board
 * @property {Uint8Array} cells
 * @property {number} type @property {number} rot @property {number} x @property {number} y
 * @property {number} hold @property {boolean} holdUsed @property {number[]} queue
 * @property {{s: number}} bag @property {{s: number}} grng
 * @property {number} gravity @property {number} lock @property {number} resets @property {number} lowestY
 * @property {number} dasDir @property {number} das @property {number} arr @property {number} prev
 * @property {boolean} alive @property {number} place @property {number[]} incoming
 * @property {number} lines @property {number} score @property {number} level @property {number} combo
 * @property {boolean} b2b @property {number} pieces @property {number} sent @property {number} received
 * @property {number} lastClear @property {number} lastClearFrame @property {number} target
 */

/**
 * @typedef {{frame: number, seed: number, players: Board[], alive: number, over: boolean, winner: number}} Match
 */

function newBoard(i, seed) {
  /** @type {Board} */
  const b = {
    cells: new Uint8Array(W * H), type: 0, rot: 0, x: 0, y: 0, hold: 0, holdUsed: false, queue: [],
    bag: { s: seed >>> 0 }, grng: { s: (seed ^ Math.imul(i + 1, 0x9e3779b9)) >>> 0 },
    gravity: 0, lock: 0, resets: 0, lowestY: 0, dasDir: 0, das: 0, arr: 0, prev: 0,
    alive: true, place: 0, incoming: [], lines: 0, score: 0, level: 1, combo: -1, b2b: false,
    pieces: 0, sent: 0, received: 0, lastClear: 0, lastClearFrame: 0, target: i,
  };
  refill(b);
  spawn(b, pop(b));
  return b;
}

function refill(b) {
  while (b.queue.length < 7) {
    const bag = [1, 2, 3, 4, 5, 6, 7];
    for (let i = 6; i > 0; i--) {
      const j = rnext(b.bag) % (i + 1);
      const t = bag[i]; bag[i] = bag[j]; bag[j] = t;
    }
    b.queue.push(...bag);
  }
}

function pop(b) { const t = b.queue.shift(); refill(b); return /** @type {number} */ (t); }

/** Cell at x,y; out of bounds is solid (9), above the top is empty. */
export function cell(b, x, y) {
  if (x < 0 || x >= W || y >= H) return 9;
  if (y < 0) return 0;
  return b.cells[y * W + x];
}

export function fits(b, t, r, x, y) {
  const s = SHAPES[t][r];
  for (let i = 0; i < 4; i++) if (cell(b, x + s[i * 2], y + s[i * 2 + 1]) !== 0) return false;
  return true;
}

function spawn(b, t) {
  b.type = t; b.rot = 0; b.x = 3; b.y = 3;
  b.gravity = 0; b.lock = 0; b.resets = 0; b.lowestY = b.y;
  return fits(b, t, 0, b.x, b.y);
}

function touchedLock(b) { if (b.resets < MAX_RESETS) { b.lock = 0; b.resets++; } }

function move(b, dx) {
  if (fits(b, b.type, b.rot, b.x + dx, b.y)) { b.x += dx; touchedLock(b); return true; }
  return false;
}

function rotate(b, dir) {
  if (b.type === PO) return false;
  let to = (b.rot + 1) & 3, d = 0;
  if (dir < 0) { to = (b.rot + 3) & 3; d = 1; }
  const k = (b.type === PI ? KICKS_I : KICKS_JLSTZ)[b.rot][d];
  for (let i = 0; i < 5; i++) {
    const nx = b.x + k[i * 2], ny = b.y - k[i * 2 + 1];
    if (fits(b, b.type, to, nx, ny)) { b.x = nx; b.y = ny; b.rot = to; touchedLock(b); return true; }
  }
  return false;
}

/** Row the current piece would hard-drop to. */
export function ghostY(b) {
  let y = b.y;
  while (fits(b, b.type, b.rot, b.x, y + 1)) y++;
  return y;
}

/** @param {number} n players @param {number} seed u32 @returns {Match} */
export function newMatch(n, seed) {
  const players = [];
  for (let i = 0; i < n; i++) players.push(newBoard(i, seed));
  return { frame: 0, seed: seed >>> 0, players, alive: n, over: false, winner: -1 };
}

function kill(m, slot) {
  const b = m.players[slot];
  if (!b.alive) return;
  b.alive = false;
  b.place = m.alive;
  m.alive--;
  if ((m.players.length > 1 && m.alive <= 1) || m.alive === 0) {
    m.over = true;
    m.players.forEach((p, i) => { if (p.alive) { p.place = 1; m.winner = i; } });
  }
}

/** Advance one frame. @param {Match} m @param {number[]} inputs */
export function step(m, inputs) {
  if (m.over) return;
  m.frame++;
  if (m.frame <= READY_FRAMES) {
    m.players.forEach((b, i) => {
      if (i < inputs.length) {
        b.prev = (inputs[i] & ~IN.FORFEIT) >>> 0;
        if (inputs[i] & IN.FORFEIT) kill(m, i);
      }
    });
    return;
  }
  for (let i = 0; i < m.players.length; i++) {
    const b = m.players[i];
    if (!b.alive || m.over) continue;
    const input = i < inputs.length ? inputs[i] >>> 0 : 0;
    if (input & IN.FORFEIT) { kill(m, i); continue; }
    stepBoard(m, i, input);
  }
}

function stepBoard(m, slot, input) {
  const b = m.players[slot];
  const pressed = (input & ~b.prev) >>> 0;
  b.prev = input;

  if (pressed & IN.HOLD && !b.holdUsed) {
    const cur = b.type;
    let next = b.hold;
    if (next === 0) next = pop(b);
    b.hold = cur; b.holdUsed = true;
    if (!spawn(b, next)) { kill(m, slot); return; }
  }
  if (pressed & IN.CW) rotate(b, 1);
  if (pressed & IN.CCW) rotate(b, -1);

  if (pressed & IN.LEFT) { move(b, -1); b.dasDir = -1; b.das = 0; b.arr = 0; }
  else if (pressed & IN.RIGHT) { move(b, 1); b.dasDir = 1; b.das = 0; b.arr = 0; }
  else {
    const held = (b.dasDir === -1 && (input & IN.LEFT)) || (b.dasDir === 1 && (input & IN.RIGHT));
    if (!held) {
      b.dasDir = 0; b.das = 0; b.arr = 0;
      if (input & IN.LEFT) b.dasDir = -1; else if (input & IN.RIGHT) b.dasDir = 1;
    } else {
      b.das++;
      if (b.das >= DAS) {
        if (b.das === DAS) { move(b, b.dasDir); b.arr = 0; }
        else if (++b.arr >= ARR) { move(b, b.dasDir); b.arr = 0; }
      }
    }
  }

  if (pressed & IN.HARD) {
    const gy = ghostY(b);
    b.score += 2 * (gy - b.y);
    b.y = gy;
    lock(m, slot);
    return;
  }

  let fall = false;
  if (input & IN.SOFT) { fall = true; b.gravity = 0; }
  else {
    b.gravity++;
    if (b.gravity >= GRAVITY[Math.min(b.level - 1, 19)]) { b.gravity = 0; fall = true; }
  }
  if (fall && fits(b, b.type, b.rot, b.x, b.y + 1)) {
    b.y++;
    if (input & IN.SOFT) b.score++;
    if (b.y > b.lowestY) { b.lowestY = b.y; b.resets = 0; }
    b.lock = 0;
  }
  if (!fits(b, b.type, b.rot, b.x, b.y + 1)) {
    b.lock++;
    if (b.lock >= LOCK_DELAY) lock(m, slot);
  } else b.lock = 0;
}

function lock(m, slot) {
  const b = m.players[slot];
  const s = SHAPES[b.type][b.rot];
  for (let i = 0; i < 4; i++) {
    const x = b.x + s[i * 2], y = b.y + s[i * 2 + 1];
    if (y >= 0 && y < H && x >= 0 && x < W) b.cells[y * W + x] = b.type;
  }
  b.pieces++;
  b.holdUsed = false;

  let cleared = 0;
  for (let y = H - 1; y >= 0;) {
    let full = true;
    for (let x = 0; x < W; x++) if (b.cells[y * W + x] === 0) { full = false; break; }
    if (!full) { y--; continue; }
    cleared++;
    b.cells.copyWithin(W, 0, y * W);
    b.cells.fill(0, 0, W);
  }

  if (cleared > 0) {
    b.combo++;
    let attack = ATTACK[cleared];
    if (cleared === 4) { if (b.b2b) attack++; b.b2b = true; } else b.b2b = false;
    attack += COMBO[Math.min(b.combo, 11)];
    let empty = true;
    for (let i = 0; i < b.cells.length; i++) if (b.cells[i] !== 0) { empty = false; break; }
    if (empty) attack += 10;
    b.lines += cleared;
    b.level = 1 + Math.floor(b.lines / 10);
    b.score += SCORE[cleared] * b.level + 50 * b.combo * b.level;
    b.lastClear = cleared; b.lastClearFrame = m.frame;
    while (attack > 0 && b.incoming.length > 0) {
      if (b.incoming[0] <= attack) { attack -= b.incoming[0]; b.incoming.shift(); }
      else { b.incoming[0] -= attack; attack = 0; }
    }
    if (attack > 0) {
      const t = nextTarget(m, slot);
      if (t >= 0) { m.players[t].incoming.push(attack); b.sent += attack; }
    }
  } else {
    b.combo = -1;
    if (!applyGarbage(b)) { kill(m, slot); return; }
  }
  if (!spawn(b, pop(b))) kill(m, slot);
}

function nextTarget(m, slot) {
  const b = m.players[slot], n = m.players.length;
  for (let i = 1; i <= n; i++) {
    const t = (b.target + i) % n;
    if (t !== slot && m.players[t].alive) { b.target = t; return t; }
  }
  return -1;
}

function applyGarbage(b) {
  let budget = MAX_GARBAGE;
  while (budget > 0 && b.incoming.length > 0) {
    let n = b.incoming[0];
    if (n > budget) n = budget;
    b.incoming[0] -= n;
    if (b.incoming[0] === 0) b.incoming.shift();
    budget -= n;
    const hole = rnext(b.grng) % W;
    for (let i = 0; i < n * W; i++) if (b.cells[i] !== 0) return false;
    b.cells.copyWithin(0, n * W);
    for (let y = H - n; y < H; y++) for (let x = 0; x < W; x++) b.cells[y * W + x] = x === hole ? 0 : GARBAGE;
    b.received += n;
  }
  return true;
}

export function incomingTotal(b) { let t = 0; for (const v of b.incoming) t += v; return t; }

/** FNV-1a over the deterministic state (matches Match.Hash in Go). @param {Match} m */
export function hash(m) {
  let h = 2166136261 >>> 0;
  const u = (v) => {
    v >>>= 0;
    for (let i = 0; i < 4; i++) { h = Math.imul(h ^ (v & 0xff), 16777619) >>> 0; v >>>= 8; }
  };
  u(m.frame);
  for (const b of m.players) {
    for (let i = 0; i < b.cells.length; i++) h = Math.imul(h ^ b.cells[i], 16777619) >>> 0;
    u(b.alive ? 1 : 0); u(b.type); u(b.rot); u(b.x | 0); u(b.y | 0); u(b.hold);
    for (let i = 0; i < NEXT_SHOWN; i++) u(b.queue[i]);
    u(incomingTotal(b)); u(b.lines); u(b.score); u(b.place);
  }
  return h >>> 0;
}

/** Deep copy (for rollback). @param {Match} m @returns {Match} */
export function clone(m) {
  return {
    ...m,
    players: m.players.map((b) => ({
      ...b, cells: b.cells.slice(), queue: b.queue.slice(), incoming: b.incoming.slice(),
      bag: { s: b.bag.s }, grng: { s: b.grng.s },
    })),
  };
}

/** RollbackSim adapter for RollbackSession. */
export const blockfallSim = {
  /** @param {{seed: number, players: number}} p */
  init: (p) => newMatch(p.players, p.seed),
  step,
  clone,
  hash,
};

/**
 * Decode a spectator snapshot (games/blockfall/server EncodeSnapshot).
 * Produces board-like objects with the fields the renderer needs.
 * @param {import('../lib/slop/index.js').BinaryReader} r
 */
export function decodeSnapshot(r) {
  const frame = r.u32(), n = r.u8(), over = r.bool(), winner = r.i8();
  const players = [];
  for (let i = 0; i < n; i++) {
    const p = {
      alive: r.bool(), place: r.u8(), type: r.u8(), rot: r.u8(), x: r.i8(), y: r.i8(), ghost: r.i8(), hold: r.u8(),
      queue: [r.u8(), r.u8(), r.u8(), r.u8(), r.u8()], incomingTotal: r.u16(), lines: r.u16(), score: r.u32(),
      sent: r.u16(), level: r.u8(), combo: r.i8(), cells: r.bytes(W * H).slice(),
    };
    players.push(p);
  }
  return { frame, over, winner, players };
}
