/**
 * Bridges canvas-drawn text fields to one hidden <input> so that mobile
 * keyboards, IME composition, paste and password managers work. This is the
 * single DOM element the framework uses besides the canvas.
 */
export class TextInputBridge {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    const el = document.createElement('input');
    el.id = 'slop-text-input';
    el.name = 'slop-text-input';
    el.setAttribute('autocomplete', 'off');
    el.setAttribute('autocapitalize', 'off');
    el.setAttribute('spellcheck', 'false');
    Object.assign(el.style, {
      position: 'fixed', left: '0px', top: '0px', width: '1px', height: '1px', opacity: '0',
      border: '0', padding: '0', margin: '0', fontSize: '16px', pointerEvents: 'none', zIndex: '-1',
    });
    document.body.appendChild(el);
    this.el = el;
    this.canvas = canvas;
    /** @type {string|null} id of the UI field bound to the input */
    this.field = null;
    /** @type {string[]} keys the UI should handle (Tab, Shift+Tab, Enter, Escape, ArrowUp, ArrowDown) */
    this.keys = [];
    /** @type {(x: number, y: number) => ({id: string, value: string, opts: any, rect: number[]} | null)} */
    this.hitTest = () => null;

    el.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') { e.preventDefault(); this.keys.push(e.shiftKey ? 'Shift+Tab' : 'Tab'); }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); this.keys.push('Enter'); }
      else if (e.key === 'Escape') { this.keys.push('Escape'); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); this.keys.push(e.key); }
    });
    el.addEventListener('blur', () => { if (this.field) this.keys.push('Blur'); });
    // Focus synchronously inside the pointer gesture so mobile keyboards open.
    const hitAt = (/** @type {MouseEvent} */ e) => {
      const r = canvas.getBoundingClientRect();
      return this.hitTest(e.clientX - r.left, e.clientY - r.top);
    };
    canvas.addEventListener('pointerdown', (e) => {
      const hit = hitAt(e);
      if (hit) this.focus(hit.id, hit.value, hit.opts, hit.rect);
    }, true);
    // The canvas is focusable (tabIndex 0), so the browser's default mousedown
    // action would move focus back to it and blur the input we just focused.
    // Touch taps fire a compatibility mousedown too, so this covers them.
    canvas.addEventListener('mousedown', (e) => { if (hitAt(e)) e.preventDefault(); }, true);
  }

  /** @param {string} id @param {string} value @param {{password?: boolean, maxLength?: number, autocomplete?: string}} opts @param {number[]} rect */
  focus(id, value, opts, rect) {
    const el = this.el;
    this.field = id;
    el.type = opts.password ? 'password' : 'text';
    el.maxLength = opts.maxLength || 256;
    el.setAttribute('autocomplete', opts.autocomplete || 'off');
    // A meaningful name helps password managers pair username + password.
    el.name = opts.autocomplete && opts.autocomplete !== 'off' ? opts.autocomplete : id;
    el.value = value;
    const r = this.canvas.getBoundingClientRect();
    el.style.left = `${r.left + rect[0]}px`;
    el.style.top = `${r.top + rect[1]}px`;
    el.focus({ preventScroll: true });
    const n = value.length;
    try { el.setSelectionRange(n, n); } catch { /* type=password in some browsers */ }
  }

  blur() {
    this.field = null;
    this.el.blur();
  }

  get value() { return this.el.value; }
  set value(v) { this.el.value = v; }
  get caret() { return this.el.selectionStart ?? this.el.value.length; }
  get selection() { return [this.el.selectionStart ?? 0, this.el.selectionEnd ?? 0]; }
}
