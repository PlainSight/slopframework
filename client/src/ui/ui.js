import { defaultTheme } from './theme.js';
import { alpha, mix } from '../gfx/color.js';

/**
 * @typedef {import('./theme.js').Theme} Theme
 * @typedef {{x: number, y: number, w: number, h: number}} Rect
 * @typedef {'center'|'top'|'bottom'|'left'|'right'|'top-left'|'top-right'|'bottom-left'|'bottom-right'} Anchor
 * @typedef {{x?: number, y?: number, w?: number, h?: number|'auto', anchor?: Anchor, title?: string,
 *   padding?: number, background?: boolean, overlay?: boolean}} PanelOptions
 */

const inside = (r, x, y) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
const DEAD_POINTER = { x: -1e9, y: -1e9, down: false, pressed: false, released: false, wheel: 0, active: false, type: 'mouse' };

/**
 * Immediate-mode UI drawn with Batch2D. Call widgets every frame; they return
 * their interaction result.
 *
 * @example
 * ui.panel('menu', { w: 320, title: 'Main menu' }, () => {
 *   if (ui.button('Play', { primary: true })) start();
 *   name = ui.textField('name', name, { placeholder: 'Your name' });
 *   ui.row(2, () => { ui.button('A'); ui.button('B'); });
 * });
 *
 * Keyboard / gamepad: Tab / arrows / d-pad move focus, Enter / A activates.
 */
export class UI {
  /**
   * @param {{batch: import('../gfx/batch2d.js').Batch2D, input: import('../input/input.js').Input,
   *   textInput?: import('./textinput.js').TextInputBridge, theme?: Theme}} o
   */
  constructor({ batch, input, textInput, theme }) {
    this.batch = batch;
    this.input = input;
    this.text = textInput || null;
    /** @type {Theme} */
    this.theme = theme || defaultTheme;
    this.width = 0; this.height = 0; this.time = 0;
    /** @type {string|null} widget under the pointer when pressed */
    this.active = null;
    /** @type {string|null} keyboard/gamepad focus */
    this.focus = null;
    this.navMode = false;
    /** id of a text field whose Enter was pressed this frame */
    this.submitted = null;
    /** true when the pointer is over UI (games should ignore clicks) */
    this.wantsPointer = false;
    /** true when a text field has keyboard focus */
    this.wantsKeyboard = false;
    /** @type {string[]} */
    this._focusables = [];
    /** @type {string[]} */
    this._prevFocusables = [];
    this._activate = false;
    this._navDelta = 0;
    /** @type {any[]} */
    this._stack = [];
    /** @type {Map<string, number>} measured panel content heights */
    this._heights = new Map();
    /** @type {{id: string, value: string, opts: any, rect: number[], r: Rect}[]} */
    this._fields = [];
    this._prevFields = [];
    /** @type {Map<string, string>} last value returned per text field */
    this._fieldValues = new Map();
    this._blockUntil = 0;
    if (this.text) this.text.hitTest = (x, y) => {
      for (const f of this._prevFields) if (inside(f.r, x, y)) return f;
      return null;
    };
  }

  /** Start a UI frame. The App calls this. */
  begin(dt, width, height) {
    this.width = width; this.height = height; this.time += dt;
    this.batch.hard = this._pixel;
    this._prevFocusables = this._focusables; this._focusables = [];
    this._prevFields = this._fields; this._fields = [];
    this._stack.length = 0;
    this.submitted = null;
    this.wantsPointer = false;
    const inp = this.input;
    this._navDelta = 0;
    this._activate = false;
    this._back = false;
    if (this.text) {
      for (const k of this.text.keys) {
        if (k === 'Tab' || k === 'ArrowDown') this._navDelta = 1;
        else if (k === 'Shift+Tab' || k === 'ArrowUp') this._navDelta = -1;
        else if (k === 'Enter') this.submitted = this.text.field;
        else if (k === 'Escape' || k === 'Blur') { if (k === 'Escape') this.text.blur(); this.text.field = null; }
        if (k !== 'Blur') this.navMode = k !== 'Enter' || this.navMode;
      }
      this.text.keys.length = 0;
    }
    if (!this.wantsKeyboard) {
      if (inp.pressed('Tab')) this._navDelta = inp.isDown('ShiftLeft') || inp.isDown('ShiftRight') ? -1 : 1;
      if (inp.pressed('ui_down')) this._navDelta = 1;
      if (inp.pressed('ui_up')) this._navDelta = -1;
      if (inp.pressed('ui_accept')) this._activate = true;
      if (inp.pressed('ui_back')) this._back = true;
    }
    if (this.time < this._blockUntil) { this._navDelta = 0; this._activate = false; this._back = false; }
    if (this._navDelta || this._activate) this.navMode = true;
    if (inp.pointer.pressed) this.navMode = false;
    if (this._navDelta && this._prevFocusables.length) {
      const list = this._prevFocusables;
      const i = this.focus ? list.indexOf(this.focus) : -1;
      this.focus = list[(i + this._navDelta + list.length) % list.length];
      if (i === -1 && this._navDelta < 0) this.focus = list[list.length - 1];
      if (this.text && this.text.field && this.text.field !== this.focus) this.text.blur();
    }
    if (inp.pointer.pressed && this.text && this.text.field) {
      const hit = this._prevFields.find((f) => inside(f.r, inp.pointer.x, inp.pointer.y));
      if (!hit) this.text.blur();
    }
    this.wantsKeyboard = !!(this.text && this.text.field);
  }

  /** End the UI frame. The App calls this. */
  end() {
    if (this.focus && !this._focusables.includes(this.focus)) this.focus = null;
    if (this.input.pointer.released) this.active = null;
  }

  /**
   * Ignore UI input (clicks, navigation, activation) for a short time, e.g.
   * right after gameplay ends so mashed game keys don't press menu buttons.
   * @param {number} seconds
   */
  blockInput(seconds) { this._blockUntil = this.time + seconds; this.focus = null; this.active = null; }

  /** Pointer as widgets see it (inactive while input is blocked). */
  _pointer() { return this.time < this._blockUntil ? DEAD_POINTER : this.input.pointer; }

  /** True if Escape / gamepad B was pressed this frame (and no text field consumed it). */
  back() { return !!this._back; }

  // --- layout ------------------------------------------------------------------------

  get _c() { return this._stack[this._stack.length - 1]; }

  /** Allocate a layout rect of height h in the current container. @returns {Rect} */
  alloc(h, span = 1) {
    const c = this._c;
    if (!c) return { x: 0, y: 0, w: this.width, h };
    const row = c.row;
    if (row) {
      const w = row.colW * span + row.gap * (span - 1);
      const r = { x: row.x + row.i * (row.colW + row.gap), y: row.y, w, h };
      row.i += span;
      row.h = Math.max(row.h, h);
      return r;
    }
    const r = { x: c.x, y: c.y, w: c.w, h };
    c.y += h + this.theme.gap;
    return r;
  }

  /**
   * Begin a panel. Content is laid out vertically. Height 'auto' uses last frame's content height.
   * @param {string} id @param {PanelOptions} [o]
   */
  beginPanel(id, o = {}) {
    const t = this.theme;
    const pad = o.padding ?? t.padding;
    const w = Math.min(o.w ?? 360, this.width - 16);
    const titleH = o.title ? t.titleSize * 1.6 : 0;
    const h = typeof o.h === 'number' ? o.h : (this._heights.get(id) ?? 200);
    const anchor = o.anchor || 'center';
    let x = (this.width - w) / 2, y = (this.height - h) / 2;
    if (anchor.includes('left')) x = 8;
    if (anchor.includes('right')) x = this.width - w - 8;
    if (anchor.startsWith('top')) y = 8;
    if (anchor.startsWith('bottom')) y = this.height - h - 8;
    x = Math.round(x + (o.x || 0)); y = Math.round(y + (o.y || 0));
    const b = this.batch;
    if (o.overlay) b.rect(0, 0, this.width, this.height, t.colors.overlay);
    if (o.background !== false && this._pixel) {
      const u = t.bevel || 2;
      b.rect(x + u * 3, y + u * 3, w, h, '#00000088');
      this.bevel(x, y, w, h, t.colors.panel);
      b.rectOutline(x + u * 3, y + u * 3, w - u * 6, h - u * 6, t.colors.panelBorder, u);
    } else if (o.background !== false) {
      if (t.shadow) b.rect(x - 2, y + 6, w + 4, h + 4, '#00000055', t.radius + 6);
      b.rect(x, y, w, h, t.colors.panel, t.radius);
      b.rectOutline(x, y, w, h, t.colors.panelBorder, 1, t.radius);
    }
    if (o.title) b.text(o.title, x + pad, y + pad, { size: t.titleSize, weight: 700, font: t.font, color: t.colors.title });
    const p = this._pointer();
    if (inside({ x, y, w, h }, p.x, p.y)) this.wantsPointer = true;
    this._stack.push({ id, x: x + pad, y: y + pad + titleH, top: y, w: w - pad * 2, pad, row: null, autoH: o.h === undefined || o.h === 'auto' });
  }

  endPanel() {
    const c = this._stack.pop();
    if (c && c.autoH) this._heights.set(c.id, Math.ceil(c.y - this.theme.gap + c.pad - c.top));
  }

  /** @param {string} id @param {PanelOptions} o @param {() => void} fn */
  panel(id, o, fn) { this.beginPanel(id, o); try { fn(); } finally { this.endPanel(); } }

  /** Lay out the next widgets in `cols` equal columns. */
  beginRow(cols = 2, gap = this.theme.gap) {
    const c = this._c;
    if (!c) return;
    c.row = { x: c.x, y: c.y, i: 0, h: 0, gap, colW: (c.w - gap * (cols - 1)) / cols };
  }

  endRow() {
    const c = this._c;
    if (!c || !c.row) return;
    c.y = c.row.y + c.row.h + this.theme.gap;
    c.row = null;
  }

  /** @param {number} cols @param {() => void} fn */
  row(cols, fn) { this.beginRow(cols); try { fn(); } finally { this.endRow(); } }

  /** Vertical gap. */
  space(h = this.theme.gap) { this.alloc(Math.max(0, h - this.theme.gap)); }

  separator() {
    const r = this.alloc(1);
    this.batch.rect(r.x, r.y, r.w, 1, this.theme.colors.panelBorder);
  }

  _id(label, o) { return (this._c ? this._c.id : '') + '/' + (o && o.id ? o.id : label); }

  _focusable(id) { this._focusables.push(id); return this.focus === id; }

  _focusRing(r, radius) {
    if (this._pixel) {
      const u = this.theme.bevel || 2;
      this.batch.rectOutline(r.x - u * 2, r.y - u * 2, r.w + u * 4, r.h + u * 4, this.theme.colors.focus, u, 0);
      return;
    }
    this.batch.rectOutline(r.x - 3, r.y - 3, r.w + 6, r.h + 6, this.theme.colors.focus, 2, radius + 3);
  }

  /** True when the theme uses the chunky pixel style. */
  get _pixel() { return this.theme.style === 'pixel'; }

  /**
   * Pixel-style bevelled box: dark outline, light top/left edge, dark
   * bottom/right edge. `inset` swaps the edges (pressed buttons, fields).
   * @param {number} x @param {number} y @param {number} w @param {number} h
   * @param {import('../gfx/color.js').ColorLike} base @param {boolean} [inset]
   */
  bevel(x, y, w, h, base, inset = false) {
    const b = this.batch, u = this.theme.bevel || 2;
    const hi = mix(base, '#ffffff', 0.22), lo = mix(base, '#000000', 0.4);
    b.rect(x, y, w, h, this.theme.colors.outline || '#000000');
    b.rect(x + u, y + u, w - u * 2, h - u * 2, base);
    b.rect(x + u, y + u, w - u * 2, u, inset ? lo : hi);
    b.rect(x + u, y + u, u, h - u * 2, inset ? lo : hi);
    b.rect(x + u, y + h - u * 2, w - u * 2, u, inset ? hi : lo);
    b.rect(x + w - u * 2, y + u, u, h - u * 2, inset ? hi : lo);
  }

  // --- widgets -----------------------------------------------------------------------

  /**
   * Text label (wraps to the container width).
   * @param {string} text
   * @param {{size?: number, color?: string, align?: 'left'|'center'|'right', dim?: boolean, weight?: number|string}} [o]
   */
  label(text, o = {}) {
    const t = this.theme, size = o.size || t.fontSize;
    const c = this._c;
    const maxW = c ? (c.row ? c.row.colW : c.w) : this.width;
    const m = this.batch.measureText(text, { size, font: t.font, weight: o.weight || t.weight, maxWidth: maxW });
    const r = this.alloc(Math.max(m.height, size * 1.25));
    const x = o.align === 'center' ? r.x + r.w / 2 : o.align === 'right' ? r.x + r.w : r.x;
    this.batch.text(text, x, r.y, {
      size, font: t.font, weight: o.weight || t.weight, maxWidth: maxW, align: o.align,
      color: o.color || (o.dim ? t.colors.dim : t.colors.text),
    });
    return r;
  }

  /** Large heading. @param {string} text @param {{align?: 'left'|'center'|'right'}} [o] */
  heading(text, o = {}) { return this.label(text, { size: this.theme.titleSize, weight: 700, color: this.theme.colors.title, ...o }); }

  /**
   * @param {string} label
   * @param {{id?: string, primary?: boolean, danger?: boolean, disabled?: boolean, height?: number, size?: number}} [o]
   * @returns {boolean} true when clicked / activated
   */
  button(label, o = {}) {
    const t = this.theme, C = t.colors;
    const r = this.alloc(o.height || t.rowHeight);
    const id = this._id(label, o);
    const p = this._pointer();
    const hover = !o.disabled && p.active && inside(r, p.x, p.y);
    const focused = !o.disabled && this._focusable(id);
    let clicked = false;
    if (hover && p.pressed) { this.active = id; this.focus = id; }
    if (this.active === id && p.released && hover) clicked = true;
    if (focused && this._activate) clicked = true;
    const pressed = this.active === id && hover && p.down;
    let bg = o.primary ? C.primary : o.danger ? C.danger : C.button;
    if (hover || (focused && this.navMode)) bg = o.primary ? C.primaryHover : o.danger ? C.danger : C.buttonHover;
    if (pressed) bg = C.buttonActive;
    const b = this.batch;
    if (this._pixel) this.bevel(r.x, r.y, r.w, r.h, o.disabled ? mix(bg, '#000000', 0.35) : bg, pressed);
    else b.rect(r.x, r.y + (pressed ? 1 : 0), r.w, r.h, o.disabled ? alpha(bg, 0.4) : bg, t.radius);
    if (focused && this.navMode) this._focusRing(r, t.radius);
    b.text(label, r.x + r.w / 2, r.y + r.h / 2 + (pressed ? 1 : 0), {
      size: o.size || t.fontSize, font: t.font, weight: t.weight, align: 'center', baseline: 'middle',
      color: o.disabled ? C.dim : o.primary ? C.primaryText : C.buttonText,
    });
    return clicked;
  }

  /**
   * Selectable list row. Returns true when clicked.
   * @param {string} label @param {boolean} selected @param {{id?: string, right?: string}} [o]
   */
  selectable(label, selected, o = {}) {
    const t = this.theme, C = t.colors;
    const r = this.alloc(t.rowHeight * 0.85);
    const id = this._id(label, o);
    const p = this._pointer();
    const hover = p.active && inside(r, p.x, p.y);
    const focused = this._focusable(id);
    let clicked = false;
    if (hover && p.pressed) { this.active = id; this.focus = id; }
    if (this.active === id && p.released && hover) clicked = true;
    if (focused && this._activate) clicked = true;
    if (selected) this.batch.rect(r.x, r.y, r.w, r.h, C.selection, t.radius * 0.6);
    else if (hover || (focused && this.navMode)) this.batch.rect(r.x, r.y, r.w, r.h, C.buttonHover, t.radius * 0.6);
    const ty = r.y + r.h / 2;
    this.batch.text(label, r.x + 10, ty, { size: t.fontSize, font: t.font, weight: t.weight, baseline: 'middle', color: C.text });
    if (o.right) this.batch.text(o.right, r.x + r.w - 10, ty, { size: t.fontSize, font: t.font, weight: t.weight, baseline: 'middle', align: 'right', color: C.dim });
    return clicked;
  }

  /**
   * Single-line text field. Returns the (possibly edited) value; check
   * `ui.submitted === id` for Enter.
   * @param {string} id
   * @param {string} value
   * @param {{placeholder?: string, password?: boolean, maxLength?: number, autocomplete?: string, label?: string}} [o]
   * @returns {string}
   */
  textField(id, value, o = {}) {
    const t = this.theme, C = t.colors;
    if (o.label) this.label(o.label, { dim: true, size: t.fontSize * 0.85 });
    const r = this.alloc(t.rowHeight);
    const fid = this._id(id, { id });
    const bridge = this.text;
    const focusedNav = this._focusable(fid);
    const field = { id: fid, value, opts: o, rect: [r.x, r.y, r.w, r.h], r };
    this._fields.push(field);
    // Keyboard navigation onto the field focuses the hidden input.
    if (bridge && focusedNav && this.navMode && bridge.field !== fid) bridge.focus(fid, value, o, field.rect);
    const editing = !!bridge && bridge.field === fid;
    if (editing) {
      this.focus = fid;
      const last = this._fieldValues.get(fid);
      if (last !== undefined && value !== last) bridge.value = value; // program changed it
      value = bridge.value;
      if (this.submitted === bridge.field) this.submitted = id;
    }
    this._fieldValues.set(fid, value);
    const b = this.batch;
    if (this._pixel) {
      this.bevel(r.x, r.y, r.w, r.h, C.field, true);
      if (editing) b.rectOutline(r.x, r.y, r.w, r.h, C.focus, t.bevel || 2);
    } else {
      b.rect(r.x, r.y, r.w, r.h, C.field, t.radius * 0.7);
      b.rectOutline(r.x, r.y, r.w, r.h, editing ? C.focus : C.fieldBorder, editing ? 2 : 1, t.radius * 0.7);
    }
    const shown = o.password ? '•'.repeat(value.length) : value;
    const pad = 12, ty = r.y + r.h / 2;
    const fo = { size: t.fontSize, font: t.font, weight: 500, baseline: /** @type {'middle'} */ ('middle'), color: C.text };
    b.pushClip(r.x + 4, r.y, r.w - 8, r.h);
    let scroll = 0;
    if (editing && bridge) {
      const caretText = shown.slice(0, bridge.caret);
      const cx = b.measureText(caretText, fo).width;
      scroll = Math.max(0, cx - (r.w - pad * 2));
      const [s0, s1] = bridge.selection;
      if (s1 > s0) {
        const x0 = b.measureText(shown.slice(0, s0), fo).width, x1 = b.measureText(shown.slice(0, s1), fo).width;
        b.rect(r.x + pad + x0 - scroll, r.y + 8, x1 - x0, r.h - 16, C.selection);
      }
      if (Math.floor(this.time * 2) % 2 === 0) {
        if (this._pixel) { const u = b.pixelUnit(t.fontSize); b.rect(r.x + pad + cx - scroll + u, ty - 3.5 * u, 5 * u, 7 * u, alpha(C.text, 0.7)); }
        else b.rect(r.x + pad + cx - scroll, r.y + 9, 2, r.h - 18, C.text);
      }
    }
    if (shown) b.text(shown, r.x + pad - scroll, ty, fo);
    else if (o.placeholder) b.text(o.placeholder, r.x + pad, ty, { ...fo, color: C.dim });
    b.popClip();
    return value;
  }

  /**
   * @param {string} label @param {boolean} value @param {{id?: string}} [o]
   * @returns {boolean} new value
   */
  checkbox(label, value, o = {}) {
    const t = this.theme, C = t.colors;
    const r = this.alloc(t.rowHeight * 0.8);
    const id = this._id(label, o);
    const p = this._pointer();
    const hover = p.active && inside(r, p.x, p.y);
    const focused = this._focusable(id);
    if (hover && p.pressed) { this.active = id; this.focus = id; }
    if ((this.active === id && p.released && hover) || (focused && this._activate)) value = !value;
    const s = r.h * 0.7, by = r.y + (r.h - s) / 2;
    const box = { x: r.x, y: by, w: s, h: s };
    if (this._pixel) {
      this.bevel(box.x, box.y, s, s, C.field, true);
      const u = (t.bevel || 2) * 2;
      if (value) this.batch.rect(box.x + u, box.y + u, s - u * 2, s - u * 2, C.primary);
    } else {
      this.batch.rect(box.x, box.y, s, s, value ? C.primary : C.field, t.radius * 0.5);
      this.batch.rectOutline(box.x, box.y, s, s, value ? C.primary : C.fieldBorder, 1, t.radius * 0.5);
    }
    if (value && !this._pixel) {
      this.batch.line(box.x + s * 0.25, box.y + s * 0.52, box.x + s * 0.43, box.y + s * 0.7, C.primaryText, 2.5);
      this.batch.line(box.x + s * 0.43, box.y + s * 0.7, box.x + s * 0.76, box.y + s * 0.3, C.primaryText, 2.5);
    }
    if (focused && this.navMode) this._focusRing(box, t.radius * 0.5);
    this.batch.text(label, r.x + s + 10, r.y + r.h / 2, { size: t.fontSize, font: t.font, weight: t.weight, baseline: 'middle', color: C.text });
    return value;
  }

  /**
   * Horizontal slider.
   * @param {string} label @param {number} value @param {number} min @param {number} max
   * @param {{id?: string, step?: number, format?: (v: number) => string}} [o]
   * @returns {number}
   */
  slider(label, value, min, max, o = {}) {
    const t = this.theme, C = t.colors;
    const r = this.alloc(t.rowHeight);
    const id = this._id(label, o);
    const p = this._pointer();
    const labelW = r.w * 0.38;
    const track = { x: r.x + labelW, y: r.y, w: r.w - labelW - Math.max(50, t.fontSize * 4.4), h: r.h };
    const hover = p.active && inside(track, p.x, p.y);
    const focused = this._focusable(id);
    if (hover && p.pressed) { this.active = id; this.focus = id; }
    const step = o.step || (max - min) / 100;
    if (this.active === id && p.down) value = min + Math.max(0, Math.min(1, (p.x - track.x) / track.w)) * (max - min);
    if (focused && !this.wantsKeyboard) {
      if (this.input.pressed('ui_left')) value -= step;
      if (this.input.pressed('ui_right')) value += step;
    }
    value = Math.max(min, Math.min(max, Math.round(value / step) * step));
    const f = (value - min) / (max - min || 1);
    const ty = r.y + r.h / 2;
    const b = this.batch;
    b.text(label, r.x, ty, { size: t.fontSize, font: t.font, weight: t.weight, baseline: 'middle', color: C.text });
    if (this._pixel) {
      const u = t.bevel || 2;
      this.bevel(track.x, ty - u * 3, track.w, u * 6, C.track, true);
      b.rect(track.x + u, ty - u, (track.w - u * 2) * f, u * 2, C.accent);
      this.bevel(track.x + track.w * f - u * 4, ty - u * 6, u * 8, u * 12, focused && this.navMode ? C.focus : C.button);
    } else {
      b.rect(track.x, ty - 3, track.w, 6, C.track, 3);
      b.rect(track.x, ty - 3, track.w * f, 6, C.accent, 3);
      b.circle(track.x + track.w * f, ty, 9, focused && this.navMode ? C.focus : C.text);
    }
    b.text(o.format ? o.format(value) : String(Math.round(value * 100) / 100), r.x + r.w, ty,
      { size: t.fontSize * 0.9, font: t.font, weight: t.weight, baseline: 'middle', align: 'right', color: C.dim });
    return value;
  }

  /** Progress bar 0..1. @param {number} f @param {{color?: string, height?: number}} [o] */
  progress(f, o = {}) {
    const t = this.theme;
    const r = this.alloc(o.height || 10);
    if (this._pixel) {
      const u = t.bevel || 2;
      this.bevel(r.x, r.y, r.w, r.h, t.colors.track, true);
      this.batch.rect(r.x + u * 2, r.y + u * 2, (r.w - u * 4) * Math.max(0, Math.min(1, f)), r.h - u * 4, o.color || t.colors.accent);
      return;
    }
    this.batch.rect(r.x, r.y, r.w, r.h, t.colors.track, r.h / 2);
    this.batch.rect(r.x, r.y, r.w * Math.max(0, Math.min(1, f)), r.h, o.color || t.colors.accent, r.h / 2);
  }
}
