// Keyboard, pointer and gamepad input with named action bindings.
//
// Codes: keyboard uses KeyboardEvent.code ("KeyA", "ArrowLeft", "Space"),
// mouse buttons are "Mouse0".."Mouse2", gamepad buttons are "Pad:A", "Pad:B",
// "Pad:X", "Pad:Y", "Pad:LB", "Pad:RB", "Pad:LT", "Pad:RT", "Pad:Back",
// "Pad:Start", "Pad:LS", "Pad:RS", "Pad:Up", "Pad:Down", "Pad:Left", "Pad:Right",
// and stick directions "Pad:LStickLeft" / Right / Up / Down.

const PAD_BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'LS', 'RS', 'Up', 'Down', 'Left', 'Right'];
const PREVENT = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab']);

/**
 * @example
 * input.bind('left', ['ArrowLeft', 'KeyA', 'Pad:Left', 'Pad:LStickLeft']);
 * if (input.pressed('left')) moveLeft();
 */
export class Input {
  /** @param {HTMLElement} [element] element receiving pointer events (canvas) */
  constructor(element) {
    /** @type {Set<string>} */ this.down = new Set();
    /** @type {Set<string>} */ this._pressed = new Set();
    /** @type {Set<string>} */ this._released = new Set();
    /** @type {Map<string, string[]>} */ this.bindings = new Map();
    /** Typed characters this frame (for games; UI text fields use the hidden input). */
    this.typed = '';
    /** locked: the pointer is locked to the element (see lockPointer); x/y then follow the mouse's movement, kept inside the element. */
    this.pointer = { x: 0, y: 0, down: false, pressed: false, released: false, wheel: 0, active: false, type: 'mouse', locked: false };
    /** When true, a click on the element while the page is fullscreen re-locks the pointer (set by App.setFullscreen). */
    this.autoLock = false;
    this._padPrev = new Set();
    this.element = element;
    /** @type {Set<string>} key combos whose browser default is suppressed (see capture) */
    this._capture = new Set();
    /** When true, keyboard events are ignored by the game (a text field has focus). */
    this.textFocused = () => {
      const a = document.activeElement;
      return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
    };

    // Capture phase, so the game sees keys before anything else on the page.
    window.addEventListener('keydown', (e) => {
      if (this.textFocused()) return;
      if (PREVENT.has(e.code) || this._capture.has(Input.combo(e))) e.preventDefault();
      if (!this.down.has(e.code)) this._pressed.add(e.code);
      this.down.add(e.code);
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) this.typed += e.key;
    }, { capture: true });
    window.addEventListener('keyup', (e) => { this.down.delete(e.code); this._released.add(e.code); });
    window.addEventListener('blur', () => { for (const c of this.down) this._released.add(c); this.down.clear(); });

    const el = element || window;
    const pos = (/** @type {PointerEvent} */ e) => {
      const r = element ? element.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      if (this.pointer.locked) {
        // The system cursor is hidden and still: move a virtual one by the mouse's motion.
        this.pointer.x = Math.max(0, Math.min(r.width - 1, this.pointer.x + (e.movementX || 0)));
        this.pointer.y = Math.max(0, Math.min(r.height - 1, this.pointer.y + (e.movementY || 0)));
      } else {
        this.pointer.x = e.clientX - r.left;
        this.pointer.y = e.clientY - r.top;
      }
      this.pointer.type = e.pointerType;
      this.pointer.active = true;
    };
    el.addEventListener('pointermove', (e) => pos(/** @type {PointerEvent} */ (e)));
    el.addEventListener('pointerdown', (e) => {
      const pe = /** @type {PointerEvent} */ (e);
      if (this.autoLock && !this.pointer.locked && document.fullscreenElement && pe.pointerType === 'mouse') this.lockPointer(true);
      pos(pe);
      const code = 'Mouse' + pe.button;
      if (!this.down.has(code)) this._pressed.add(code);
      this.down.add(code);
      if (pe.button === 0) { this.pointer.down = true; this.pointer.pressed = true; }
      if (element && element.setPointerCapture) element.setPointerCapture(pe.pointerId);
    });
    const up = (e) => {
      const pe = /** @type {PointerEvent} */ (e);
      pos(pe);
      const code = 'Mouse' + pe.button;
      this.down.delete(code);
      this._released.add(code);
      if (pe.button === 0) { this.pointer.down = false; this.pointer.released = true; }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => { this.pointer.wheel += /** @type {WheelEvent} */ (e).deltaY; }, { passive: true });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => { this.pointer.locked = !!element && document.pointerLockElement === element; });

    this.bind('ui_up', ['ArrowUp', 'Pad:Up', 'Pad:LStickUp']);
    this.bind('ui_down', ['ArrowDown', 'Pad:Down', 'Pad:LStickDown']);
    this.bind('ui_left', ['ArrowLeft', 'Pad:Left', 'Pad:LStickLeft']);
    this.bind('ui_right', ['ArrowRight', 'Pad:Right', 'Pad:LStickRight']);
    this.bind('ui_accept', ['Enter', 'NumpadEnter', 'Pad:A']);
    this.bind('ui_back', ['Escape', 'Pad:B']);
  }

  /**
   * Stop the browser acting on these key combos while the game has the page
   * (e.g. Ctrl+1..9 switching tabs, F1 opening help, F3 opening find). A combo
   * is a KeyboardEvent.code with modifiers in the order Ctrl, Alt, Shift,
   * Meta: "F1", "Ctrl+Digit1", "Ctrl+Shift+KeyS", "Meta+Digit1".
   *
   * Browsers refuse a few shortcuts outright (Chrome/Firefox: new/close tab
   * or window, Ctrl+Tab, Ctrl+PageUp/Down...). Those only reach the page in
   * fullscreen with a keyboard lock: see App.setFullscreen.
   * @param {...string} combos
   */
  capture(...combos) { for (const c of combos) this._capture.add(c); return this; }

  /** Stop capturing combos. @param {...string} combos */
  release(...combos) { for (const c of combos) this._capture.delete(c); return this; }

  /** The capture() name of a key event. @param {KeyboardEvent} e */
  static combo(e) {
    return (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + (e.metaKey ? 'Meta+' : '') + e.code;
  }

  /**
   * Lock (or release) the mouse pointer to the element. While locked the
   * system cursor is hidden and cannot reach the screen edges (so browser
   * overlays such as Chrome's fullscreen exit button never appear); pointer.x/y
   * follow the mouse's movement and the App draws a cursor there. Locking must
   * come from a user gesture; the browser releases it on Escape (except under a
   * keyboard lock) or when the page loses focus.
   * @param {boolean} on
   */
  lockPointer(on) {
    const el = /** @type {any} */ (this.element);
    if (!el || !el.requestPointerLock) return;
    if (!on) { if (document.pointerLockElement === el) document.exitPointerLock(); return; }
    if (document.pointerLockElement === el) return;
    try { const p = el.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch { /* not allowed now */ }
  }

  /** Bind an action name to input codes (replaces existing). @param {string} action @param {string[]} codes */
  bind(action, codes) { this.bindings.set(action, codes); return this; }

  /** Is a code or action currently held? @param {string} name */
  isDown(name) {
    const codes = this.bindings.get(name);
    if (!codes) return this.down.has(name);
    for (const c of codes) if (this.down.has(c)) return true;
    return false;
  }

  /** Was a code or action pressed this frame? @param {string} name */
  pressed(name) {
    const codes = this.bindings.get(name);
    if (!codes) return this._pressed.has(name);
    for (const c of codes) if (this._pressed.has(c)) return true;
    return false;
  }

  /** Was a code or action released this frame? @param {string} name */
  released(name) {
    const codes = this.bindings.get(name);
    if (!codes) return this._released.has(name);
    for (const c of codes) if (this._released.has(c)) return true;
    return false;
  }

  /** Held or pressed this frame (catches taps shorter than a frame). @param {string} name */
  active(name) { return this.isDown(name) || this.pressed(name); }

  /** Poll gamepads; call once at the start of each frame (the app does this). */
  update() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const now = new Set();
    for (const p of pads) {
      if (!p || !p.connected) continue;
      p.buttons.forEach((b, i) => { if (b.pressed && PAD_BUTTONS[i]) now.add('Pad:' + PAD_BUTTONS[i]); });
      const [ax = 0, ay = 0] = p.axes;
      if (ax < -0.5) now.add('Pad:LStickLeft');
      if (ax > 0.5) now.add('Pad:LStickRight');
      if (ay < -0.5) now.add('Pad:LStickUp');
      if (ay > 0.5) now.add('Pad:LStickDown');
    }
    for (const c of now) if (!this._padPrev.has(c)) { this._pressed.add(c); this.down.add(c); }
    for (const c of this._padPrev) if (!now.has(c)) { this._released.add(c); this.down.delete(c); }
    this._padPrev = now;
  }

  /** Clear per-frame state; call at the end of each frame (the app does this). */
  endFrame() {
    this._pressed.clear();
    this._released.clear();
    this.pointer.pressed = false;
    this.pointer.released = false;
    this.pointer.wheel = 0;
    this.typed = '';
  }
}
