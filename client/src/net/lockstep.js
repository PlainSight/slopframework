import { BinaryReader, BinaryWriter, OP } from './codec.js';
import { Emitter } from '../core/events.js';

/**
 * A deterministic simulation for lockstep. `step` runs one sim tick and must
 * depend only on (state, cmds): integer math, seeded RNG, no clocks, no
 * Math.sin/cos/exp (their results differ between browsers).
 * @template S
 * @typedef {object} LockstepSim
 * @property {(params: any, slots: {slot: number, id: string, name: string}[]) => S} init
 * @property {(state: S, cmds: LockstepCmd[]) => void} step  mutates state; cmds only on a turn's first tick
 * @property {(state: S) => number} [hash]
 */

/** @typedef {{slot: number, data: Uint8Array}} LockstepCmd  empty data = surrender (or the player left) */

/**
 * @typedef {{waiting: {slot: number, name: string, state: 'dropped'|'syncing', until: number}[]}} LockstepPause
 * @typedef {{startAt: number, turnRate: number, slot: number,
 *   slots: {slot: number, id: string, name: string}[], params: any, hashEvery?: number,
 *   log?: string, logTurns?: number, pause?: LockstepPause}} LockstepStart
 */

/**
 * Client half of the command-relay lockstep model (server: Room.StartLockstep).
 *
 * The server clocks turns and relays commands; every client runs the same
 * deterministic sim over the same turn stream. Commands sent with `send` are
 * stamped by the server with the next turn it finalises, so their latency is
 * one round trip plus up to one turn. The local sim plays received turns a
 * little behind real time (a jitter buffer) and simply waits if one is late.
 *
 * Observers who join mid-match receive the turn log and fast-forward through
 * it (time-budgeted per frame; `catchingUp` is true meanwhile).
 *
 * Dropped players (server RejoinWindow): the server stops finalising turns, so
 * every client simply runs out of turns and freezes at the same point;
 * `paused` holds who is being waited for. A player who reconnects gets a new
 * "ls.start" with the log (GameClient rejoins automatically), fast-forwards,
 * then tells the server it is ready; "ls.resume" moves the turn clock so play
 * continues where it stopped.
 *
 * Usage: create on "ls.start", call `update()` every render frame, draw
 * `state` (interpolate with `alpha` between the previous and current tick).
 *
 * Events: "tick" (tick), "desync" ({turn}), "end" (result), "pause" (LockstepPause),
 * "resume" ({startAt, resumeAt})
 * @template S
 */
export class LockstepSession extends Emitter {
  /**
   * @param {import('./connection.js').GameClient} client
   * @param {LockstepSim<S>} sim
   * @param {LockstepStart} start
   * @param {{ticksPerTurn?: number, bufferMs?: number, catchUpMs?: number}} [opts]
   */
  constructor(client, sim, start, { ticksPerTurn = 1, bufferMs = 60, catchUpMs = 10 } = {}) {
    super();
    this.client = client;
    this.sim = sim;
    this.slot = start.slot;
    this.slots = start.slots;
    this.params = start.params;
    this.startAt = start.startAt;
    this.turnMs = 1000 / start.turnRate;
    this.ticksPerTurn = ticksPerTurn;
    this.tickMs = this.turnMs / ticksPerTurn;
    this.hashEvery = start.hashEvery || 0;
    this.bufferMs = bufferMs;
    this.catchUpMs = catchUpMs;
    this.state = sim.init(start.params, start.slots);
    /** Sim ticks applied. */
    this.tick = 0;
    /** Turns received contiguously from 0 (turns < this are known). */
    this.known = 0;
    /** @type {Map<number, LockstepCmd[]>} received turns not yet applied (only those with commands) */
    this._turns = new Map();
    /** @type {Set<number>} received turns beyond `known` (out of order) */
    this._early = new Set();
    /** Fraction (0..1) of the way from tick-1 to tick for rendering. */
    this.alpha = 1;
    this.ended = false;
    /** @type {any} */
    this.result = null;
    this.stats = { stalls: 0, desyncs: 0, cmdsSent: 0 };
    /** @type {LockstepPause|null} who play is waiting for (a dropped or rejoining player) */
    this.paused = start.pause || null;
    /** Server time at which play continues after a pause (0 = not resuming). */
    this.resumeAt = 0;
    /** Turns replayed from the log (no hashes are sent for them). */
    this.replayTurns = start.logTurns || 0;
    // A player (not an observer) starting from a log is rejoining: say when caught up.
    // (The log can be an empty string when no one has sent a command yet: its turn count still counts.)
    const fromLog = start.log != null || start.logTurns != null;
    this._readyPending = fromLog && start.slot >= 0;
    if (fromLog) this._loadLog(start.log || '', start.logTurns || 0);

    this._offTurn = client.onOp(OP.LS_TURN, (d) => this._onTurn(d));
    this._offPause = client.on('ls.pause', (/** @type {LockstepPause} */ p) => { this.paused = p; this.resumeAt = 0; this.emit('pause', p); });
    this._offResume = client.on('ls.resume', (d) => { this.startAt = d.startAt; this.resumeAt = d.resumeAt; this.paused = null; this.emit('resume', d); });
    this._offDesync = client.on('ls.desync', (d) => { this.stats.desyncs++; this.emit('desync', d); });
    this._offEnd = client.on('ls.end', (r) => { this.result = r; this.dispose(); this.emit('end', r); });
  }

  dispose() {
    this.ended = true;
    this._offTurn(); this._offDesync(); this._offEnd(); this._offPause(); this._offResume();
  }

  get spectating() { return this.slot < 0; }

  /** True while replaying a backlog (a late-joining observer). */
  get catchingUp() {
    if (this.paused) return this.known * this.ticksPerTurn - this.tick > 8;
    return this.targetTick() - this.tick > 8;
  }

  /** Ticks the server has finalised the turns for, in real time (fractional). */
  serverTick() { return (this.client.serverNow() - this.startAt) / this.tickMs; }

  /** The tick we aim to have simulated now: real time minus latency and the jitter buffer. */
  targetTick() {
    const lag = (this.client.rtt / 2 + this.bufferMs) / this.tickMs + this.ticksPerTurn;
    return this.serverTick() - lag;
  }

  /**
   * Send a command (applied by every client on the turn the server assigns).
   * Spectators cannot send. Empty data surrenders.
   * @param {Uint8Array} data
   */
  send(data) {
    if (this.slot < 0 || this.ended) return;
    const w = new BinaryWriter(data.length + 1);
    w.u8(OP.LS_CMD).bytes(data);
    this.client.sendRaw(w.finish());
    this.stats.cmdsSent++;
  }

  /** Advance the sim towards real time using the turns received so far. */
  update() {
    if (this.paused) {
      // Nothing new will arrive: play out the turns we have, with a bigger budget.
      const goal = this.known * this.ticksPerTurn, t0 = performance.now();
      while (this.tick < goal && performance.now() - t0 < this.catchUpMs * 3) this._stepTick();
      this.alpha = 1;
      this._checkReady();
      return;
    }
    const target = this.targetTick();
    const avail = this.known * this.ticksPerTurn;
    const goal = Math.min(Math.floor(target), avail);
    const t0 = performance.now();
    const budget = goal - this.tick > 4 ? this.catchUpMs : Infinity;
    let n = 0;
    while (this.tick < goal) {
      this._stepTick();
      if (++n >= 4 && performance.now() - t0 > budget) break;
    }
    if (this.tick >= avail && target > avail + 1) this.stats.stalls++;
    this.alpha = this.tick < Math.floor(target) ? 1 : Math.max(0, Math.min(1, target - (this.tick - 1)));
    this._checkReady();
  }

  _checkReady() {
    if (this._readyPending && this.tick >= this.replayTurns * this.ticksPerTurn) {
      this._readyPending = false;
      this.client.send('ls.ready');
    }
  }

  _stepTick() {
    const turn = Math.floor(this.tick / this.ticksPerTurn);
    const first = this.tick % this.ticksPerTurn === 0;
    let cmds = NO_CMDS;
    if (first) {
      cmds = this._turns.get(turn) || NO_CMDS;
      this._turns.delete(turn);
    }
    this.sim.step(this.state, cmds);
    this.tick++;
    this.emit('tick', this.tick);
    if (this.tick % this.ticksPerTurn === 0 && this.hashEvery > 0 && this.slot >= 0 && this.sim.hash && (turn + 1) % this.hashEvery === 0 && turn >= this.replayTurns) {
      const w = new BinaryWriter(9);
      w.u8(OP.LS_HASH).u32(turn).u32(this.sim.hash(this.state) >>> 0);
      this.client.sendRaw(w.finish());
    }
  }

  /** @param {Uint8Array} d */
  _onTurn(d) {
    const r = new BinaryReader(d);
    const turn = r.u32();
    const cmds = readCmds(r);
    if (turn < this.known) return;
    if (cmds.length) this._turns.set(turn, cmds);
    this._early.add(turn);
    while (this._early.has(this.known)) { this._early.delete(this.known); this.known++; }
  }

  /** @param {string} b64 @param {number} turns */
  _loadLog(b64, turns) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const r = new BinaryReader(bytes);
    let turn = -1;
    while (r.remaining > 0) {
      turn += r.varu();
      this._turns.set(turn, readCmds(r));
    }
    this.known = turns;
  }
}

/** @type {LockstepCmd[]} */
const NO_CMDS = [];

/** @param {BinaryReader} r @returns {LockstepCmd[]} */
function readCmds(r) {
  const n = r.u8();
  const out = [];
  for (let i = 0; i < n; i++) {
    const slot = r.u8();
    const len = r.varu();
    out.push({ slot, data: r.bytes(len).slice() });
  }
  return out;
}

/**
 * Runs a LockstepSim offline (vs CPU, replays) with the same interface as
 * LockstepSession: `send` queues a command for the next turn.
 * @template S
 */
export class LocalLockstep extends Emitter {
  /**
   * @param {LockstepSim<S>} sim
   * @param {{params: any, slots: {slot: number, id: string, name: string}[], slot?: number, tickRate: number, ticksPerTurn?: number}} o
   */
  constructor(sim, { params, slots, slot = 0, tickRate, ticksPerTurn = 1 }) {
    super();
    this.sim = sim;
    this.slot = slot;
    this.slots = slots;
    this.params = params;
    this.tickMs = 1000 / tickRate;
    this.ticksPerTurn = ticksPerTurn;
    this.state = sim.init(params, slots);
    this.tick = 0;
    this.alpha = 1;
    this.speed = 1;
    this.paused = false;
    this.ended = false;
    /** @type {LockstepCmd[]} */
    this._pending = [];
    /** Every turn with commands, for saving a replay: [turn, cmds][] */
    this.log = /** @type {[number, LockstepCmd[]][]} */ ([]);
    this._acc = 0;
    this._last = performance.now();
  }

  get spectating() { return false; }
  get catchingUp() { return false; }

  /** Queue a command from `slot` (defaults to the local player) for the next turn. */
  send(data, slot = this.slot) { this._pending.push({ slot, data }); }

  update() {
    const now = performance.now();
    const dt = Math.min(250, now - this._last);
    this._last = now;
    if (this.paused || this.ended) return;
    this._acc += dt * this.speed;
    while (this._acc >= this.tickMs) {
      this._acc -= this.tickMs;
      let cmds = NO_CMDS;
      if (this.tick % this.ticksPerTurn === 0 && this._pending.length) {
        cmds = this._pending;
        this._pending = [];
        this.log.push([this.tick / this.ticksPerTurn, cmds]);
      }
      this.sim.step(this.state, cmds);
      this.tick++;
      this.emit('tick', this.tick);
    }
    this.alpha = this._acc / this.tickMs;
  }

  dispose() { this.ended = true; }
}
