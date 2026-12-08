import { Emitter } from '../core/events.js';

/**
 * @typedef {{id: string, name: string, username?: string, claimed: boolean}} Account
 */

/**
 * Client for the shared identity server (mounted at /id/). Every browser gets a
 * guest account automatically (long-lived cookie); players may claim it with a
 * username + password to use it on other devices.
 *
 * Events: "change" (account).
 */
/**
 * Resolve a path relative to the site root: the directory that contains lib/slop/.
 * With the default layout this is /games/, so siteURL('id') is "/games/id".
 * @param {string} path
 */
export function siteURL(path) {
  return new URL('../../../' + path, import.meta.url).pathname;
}

export class Identity extends Emitter {
  /**
   * @param {{base?: string}} [opts] base defaults to <site>/id, where <site> is the
   *   directory the library is served from (<site>/lib/slop/).
   */
  constructor({ base = siteURL('id') } = {}) {
    super();
    this.base = base.replace(/\/$/, '');
    /** @type {Account|null} */
    this.account = null;
    /** @type {Map<string, {token: string, exp: number}>} */
    this._tokens = new Map();
  }

  async _req(path, body) {
    const res = await fetch(this.base + path, body === undefined
      ? { credentials: 'same-origin' }
      : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw new Error((data && data.error) || `identity: HTTP ${res.status}`);
    return data;
  }

  _set(acc) {
    const changed = !this.account || this.account.id !== acc.id;
    this.account = acc;
    if (changed) this._tokens.clear();
    this.emit('change', acc);
    return acc;
  }

  /** Fetch (creating a guest if needed) the current account. @returns {Promise<Account>} */
  async me() { return this._set(await this._req('/api/me')); }

  /**
   * A short-lived JWT for a game (cached until shortly before expiry).
   * @param {string} game
   * @returns {Promise<string>}
   */
  async token(game) {
    const c = this._tokens.get(game);
    if (c && c.exp - Date.now() > 60_000) return c.token;
    const r = await this._req('/api/token', { aud: game });
    this._tokens.set(game, { token: r.token, exp: r.exp });
    if (!this.account || this.account.id !== r.account.id || this.account.name !== r.account.name) this._set(r.account);
    return r.token;
  }

  /** @param {string} name */
  async rename(name) { this._tokens.clear(); return this._set(await this._req('/api/rename', { name })); }

  /** Claim the current guest account. @param {string} username @param {string} password */
  async claim(username, password) {
    const hash = await Identity.hashPassword(username, password);
    return this._set(await this._req('/api/claim', { username, hash }));
  }

  /** Log in to a claimed account (replaces the current guest). @param {string} username @param {string} password */
  async login(username, password) {
    const hash = await Identity.hashPassword(username, password);
    this._tokens.clear();
    return this._set(await this._req('/api/login', { username, hash }));
  }

  /** Log out; a new guest account is created on the next call. */
  async logout() {
    await this._req('/api/logout', {});
    this._tokens.clear();
    return this.me();
  }

  /**
   * Client-side password hash: PBKDF2-SHA256, salted with host + username.
   * The server hashes this again with argon2id. Requires a secure context
   * (https or localhost).
   * @param {string} username @param {string} password
   * @returns {Promise<string>} 64 hex chars
   */
  static async hashPassword(username, password) {
    if (!globalThis.crypto || !crypto.subtle) throw new Error('Passwords need HTTPS (WebCrypto is unavailable on insecure origins).');
    const te = new TextEncoder();
    const host = globalThis.location ? location.host : '';
    const key = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(`slop:${host}:${username.trim().toLowerCase()}`), iterations: 200_000 },
      key, 256);
    return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
}

/** @type {Identity|null} */
let shared = null;
/** The page-wide Identity instance. */
export function identity() { return (shared ||= new Identity()); }
