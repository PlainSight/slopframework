import { Emitter } from '../core/events.js';
import { BinaryReader, BinaryWriter, OP } from './codec.js';
import { identity as sharedIdentity, siteURL } from './identity.js';

/**
 * @typedef {{slot: number, id: string, name: string, ready: boolean}} RoomPlayer
 * @typedef {{id: string, code: string, kind: string, private: boolean, phase: string,
 *   open: boolean, max: number, players: RoomPlayer[], spectators: number, meta: any}} RoomInfo
 */

/**
 * WebSocket connection to one game server, mirroring server/game.
 *
 * Events:
 *  - "open" (welcome), "close" ({code, reason}), "reconnecting" (attempt)
 *  - every server push event by name, e.g. "room.update" (RoomInfo), "rb.start", "rb.end"
 *  - "room" (RoomInfo|null) whenever the current room changes
 *
 * @example
 * const client = new GameClient({ game: 'blockfall' });
 * await client.connect();
 * const room = await client.rpc('room.quick', { kind: 'versus' });
 */
export class GameClient extends Emitter {
  /**
   * @param {{game: string, url?: string, identity?: import('./identity.js').Identity, reconnect?: boolean, autoRejoin?: boolean}} opts
   */
  constructor({ game, url, identity, reconnect = true, autoRejoin = true }) {
    super();
    /** Rejoin a match that is holding our slot (server welcome "rejoin") on connect. */
    this.autoRejoin = autoRejoin;
    this.game = game;
    const proto = globalThis.location && location.protocol === 'https:' ? 'wss:' : 'ws:';
    this.url = url || (globalThis.location ? `${proto}//${location.host}${siteURL(game + '/ws')}` : '');
    this.identity = identity || sharedIdentity();
    this.reconnect = reconnect;
    /** @type {WebSocket|null} */
    this.ws = null;
    this.connected = false;
    /** @type {{id: string, name: string}|null} */
    this.player = null;
    /** @type {RoomInfo|null} */
    this.room = null;
    /** Smoothed round-trip time in ms. */
    this.rtt = 0;
    /** Round-trip jitter estimate in ms. */
    this.jitter = 0;
    this._offset = 0; // serverNow = performance.now() + offset
    /** @type {{rtt: number, offset: number}[]} */
    this._samples = [];
    this._rpcId = 0;
    /** @type {Map<number, {resolve: Function, reject: Function, timer: any}>} */
    this._pending = new Map();
    /** @type {Map<number, Set<Function>>} */
    this._binary = new Map();
    /** @type {Map<number, Set<Function>>} */
    this._user = new Map();
    this._closed = false;
    this._attempt = 0;
    this._pingTimer = null;

    this.on('room.update', (/** @type {RoomInfo} */ info) => { this.room = info; this.emit('room', info); });
    this.on('room.left', (d) => { if (!this.room || this.room.id === d.id) { this.room = null; this.emit('room', null); } });
  }

  /** Server time (unix ms) estimated from ping/pong clock sync. */
  serverNow() { return performance.now() + this._offset; }

  /** Connect (fetching an identity token first). Resolves on welcome. */
  async connect() {
    this._closed = false;
    const token = await this.identity.token(this.game);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      let welcomed = false;
      ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token, v: 1 }));
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') { this._onBinary(new Uint8Array(ev.data)); return; }
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.t === 'welcome') {
          welcomed = true;
          this.connected = true;
          this._attempt = 0;
          this.player = m.player;
          this._offset = m.time - performance.now();
          this._startPings();
          this.emit('open', m);
          resolve(m);
          // A lockstep match is holding our slot (we dropped, or reloaded the page): take it back.
          if (m.rejoin && this.autoRejoin) {
            this.emit('rejoin', m.rejoin);
            this.joinRoom(m.rejoin).catch((e) => this.emit('rejoinfailed', e));
          }
          return;
        }
        if (m.t === 'err' && !welcomed) { reject(new Error(m.err)); return; }
        this._onText(m);
      };
      ws.onclose = (ev) => {
        const wasConnected = this.connected;
        this.connected = false;
        this._stopPings();
        for (const p of this._pending.values()) { clearTimeout(p.timer); p.reject(new Error('disconnected')); }
        this._pending.clear();
        if (this.room) { this.room = null; this.emit('room', null); }
        this.emit('close', { code: ev.code, reason: ev.reason });
        if (!welcomed) reject(new Error(ev.reason || 'connection failed'));
        const replaced = ev.code === 1008 && /replaced/.test(ev.reason);
        if (wasConnected && this.reconnect && !this._closed && !replaced) this._scheduleReconnect();
      };
    });
  }

  _scheduleReconnect() {
    const delay = Math.min(10_000, 500 * 2 ** this._attempt++);
    this.emit('reconnecting', this._attempt);
    setTimeout(() => {
      if (this._closed) return;
      this.connect().catch(() => this._scheduleReconnect());
    }, delay);
  }

  /** Close for good (no reconnect). */
  close() {
    this._closed = true;
    this._stopPings();
    if (this.ws) this.ws.close(1000, 'bye');
  }

  _startPings() {
    this._stopPings();
    let quick = 5;
    const ping = () => {
      this._send({ t: 'ping', c: performance.now() });
      this._pingTimer = setTimeout(ping, quick-- > 0 ? 200 : 1000);
    };
    ping();
  }

  _stopPings() { if (this._pingTimer) clearTimeout(this._pingTimer); this._pingTimer = null; }

  _onText(m) {
    switch (m.t) {
      case 'pong': {
        const now = performance.now();
        const rtt = now - m.c;
        const offset = m.s - (m.c + rtt / 2);
        this._samples.push({ rtt, offset });
        if (this._samples.length > 12) this._samples.shift();
        // Offset from the lowest-latency recent sample is the least noisy.
        let best = this._samples[0];
        for (const s of this._samples) if (s.rtt < best.rtt) best = s;
        this._offset = best.offset;
        if (this.rtt === 0) this.rtt = rtt;
        this.jitter += (Math.abs(rtt - this.rtt) - this.jitter) * 0.2;
        this.rtt += (rtt - this.rtt) * 0.2;
        break;
      }
      case 'res': {
        const p = this._pending.get(m.id);
        if (!p) return;
        this._pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.ok) p.resolve(m.r); else p.reject(new Error(m.err));
        break;
      }
      case 'evt':
        this.emit(m.e, m.d);
        break;
      case 'err':
        console.warn('[slop] server error:', m.err);
        break;
    }
  }

  /** @param {Uint8Array} data */
  _onBinary(data) {
    if (data.length === 0) return;
    const op = data[0];
    if (op === OP.USER && data.length >= 3) {
      const type = data[1] | (data[2] << 8);
      const set = this._user.get(type);
      if (set) for (const fn of set) fn(data.subarray(3));
      return;
    }
    const set = this._binary.get(op);
    if (set) for (const fn of set) fn(data.subarray(1));
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  /**
   * Call a server RPC (server.HandleRPC or room.HandleRPC).
   * @param {string} method
   * @param {any} [args]
   * @param {{timeout?: number}} [opts]
   * @returns {Promise<any>}
   */
  rpc(method, args, { timeout = 10_000 } = {}) {
    if (!this.connected) return Promise.reject(new Error('not connected'));
    const id = ++this._rpcId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this._pending.delete(id); reject(new Error(`rpc ${method} timed out`)); }, timeout);
      this._pending.set(id, { resolve, reject, timer });
      this._send({ t: 'rpc', id, m: method, a: args });
    });
  }

  /** Send a JSON message to the current room (RoomHandler.OnMessage). @param {string} event @param {any} [data] */
  send(event, data) { this._send({ t: 'msg', e: event, d: data }); }

  /** Send a raw binary frame (first byte = opcode). @param {Uint8Array} bytes */
  sendRaw(bytes) { if (this.ws && this.ws.readyState === 1) this.ws.send(bytes); }

  /** Send a game-defined binary message (RoomHandler.OnBinary). @param {number} type u16 @param {Uint8Array} payload */
  sendBinary(type, payload) {
    const w = new BinaryWriter(3 + payload.length);
    w.u8(OP.USER).u16(type).bytes(payload);
    this.sendRaw(w.finish());
  }

  /** Relay bytes to the other room members (room must EnableRelay). @param {Uint8Array} payload */
  relay(payload) {
    const b = new Uint8Array(payload.length + 1);
    b[0] = OP.RELAY;
    b.set(payload, 1);
    this.sendRaw(b);
  }

  /**
   * Listen for relayed payloads from other members.
   * @param {(fromSlot: number, payload: Uint8Array) => void} fn
   */
  onRelay(fn) { return this.onOp(OP.RELAY, (d) => fn(d[0], d.subarray(1))); }

  /** Listen for a game-defined binary message type. @param {number} type @param {(payload: Uint8Array) => void} fn */
  onBinary(type, fn) {
    let set = this._user.get(type);
    if (!set) this._user.set(type, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  /** Low level: listen for a binary opcode (payload excludes the opcode). @param {number} op @param {(payload: Uint8Array) => void} fn */
  onOp(op, fn) {
    let set = this._binary.get(op);
    if (!set) this._binary.set(op, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  // --- room helpers -------------------------------------------------------------

  /** @param {string} kind @returns {Promise<RoomInfo>} */
  quickMatch(kind) { return this.rpc('room.quick', { kind }).then((r) => this._setRoom(r)); }
  /** @param {string} kind @param {boolean} [priv] @returns {Promise<RoomInfo>} */
  createRoom(kind, priv = false) { return this.rpc('room.create', { kind, private: priv }).then((r) => this._setRoom(r)); }
  /** @param {string} code @returns {Promise<RoomInfo>} */
  joinRoom(code) { return this.rpc('room.join', { code }).then((r) => this._setRoom(r)); }
  /** @param {string} id @returns {Promise<RoomInfo>} */
  spectate(id) { return this.rpc('room.spectate', { id }).then((r) => this._setRoom(r)); }
  leaveRoom() { return this.rpc('room.leave').then(() => this._setRoom(null)); }
  /** @param {string} [kind] */
  listRooms(kind) { return this.rpc('room.list', { kind }); }

  _setRoom(r) { this.room = r; this.emit('room', r); return r; }
}

export { BinaryReader, BinaryWriter };
