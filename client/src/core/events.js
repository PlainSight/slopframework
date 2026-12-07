/** Minimal event emitter. `on` returns an unsubscribe function. */
export class Emitter {
  constructor() {
    /** @type {Map<string, Set<Function>>} */
    this._handlers = new Map();
  }
  /**
   * @param {string} event
   * @param {(...args: any[]) => void} fn
   * @returns {() => void} unsubscribe
   */
  on(event, fn) {
    let set = this._handlers.get(event);
    if (!set) this._handlers.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }
  /** @param {string} event @param {(...args: any[]) => void} fn */
  once(event, fn) {
    const off = this.on(event, (...a) => { off(); fn(...a); });
    return off;
  }
  /** @param {string} event @param {...any} args */
  emit(event, ...args) {
    const set = this._handlers.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(...args); } catch (e) { console.error(`[slop] handler for "${event}" threw`, e); }
    }
  }
}
