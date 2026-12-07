// Small WebAudio wrapper: sample playback, procedural tones/noise, volume groups.
// The AudioContext is created on the first user gesture (browser autoplay rules).

/**
 * @example
 * await audio.load('hit', '/games/x/hit.ogg');
 * audio.play('hit', { volume: 0.5, rate: 1.2 });
 * audio.tone({ freq: 660, duration: 0.08, type: 'square' });
 */
export class Audio {
  constructor() {
    /** @type {AudioContext|null} */
    this.ctx = null;
    /** @type {Map<string, AudioBuffer>} */
    this.buffers = new Map();
    /** @type {Map<string, string>} */
    this._pendingUrls = new Map();
    this.volumes = { master: 0.8, sfx: 1, music: 0.6 };
    this.muted = false;
    const unlock = () => { this._ensure(); if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }

  _ensure() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AC) return null;
    const ctx = /** @type {AudioContext} */ (new AC());
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    this.music = ctx.createGain(); this.music.connect(this.master);
    this._applyVolumes();
    for (const [name, url] of this._pendingUrls) this.load(name, url);
    this._pendingUrls.clear();
    return ctx;
  }

  _applyVolumes() {
    if (!this.ctx) return;
    this.master.gain.value = this.muted ? 0 : this.volumes.master;
    this.sfx.gain.value = this.volumes.sfx;
    this.music.gain.value = this.volumes.music;
  }

  /** @param {'master'|'sfx'|'music'} group @param {number} v 0..1 */
  setVolume(group, v) { this.volumes[group] = v; this._applyVolumes(); }
  /** @param {boolean} m */
  setMuted(m) { this.muted = m; this._applyVolumes(); }

  /** Load and decode a sound (deferred until the context exists). @param {string} name @param {string} url */
  async load(name, url) {
    if (!this.ctx) { this._pendingUrls.set(name, url); return; }
    const res = await fetch(url);
    this.buffers.set(name, await this.ctx.decodeAudioData(await res.arrayBuffer()));
  }

  /**
   * @param {string} name
   * @param {{volume?: number, rate?: number, pan?: number, loop?: boolean, group?: 'sfx'|'music'}} [o]
   */
  play(name, o = {}) {
    const ctx = this.ctx, buf = this.buffers.get(name);
    if (!ctx || !buf) return null;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = !!o.loop;
    src.playbackRate.value = o.rate ?? 1;
    const g = ctx.createGain();
    g.gain.value = o.volume ?? 1;
    src.connect(g);
    /** @type {AudioNode} */
    let out = g;
    if (o.pan) { const p = ctx.createStereoPanner(); p.pan.value = o.pan; g.connect(p); out = p; }
    out.connect(o.group === 'music' ? this.music : this.sfx);
    src.start();
    return { stop: () => { try { src.stop(); } catch { /* already stopped */ } } };
  }

  /**
   * Procedural blip.
   * @param {{freq?: number, type?: OscillatorType, duration?: number, volume?: number, slide?: number,
   *   attack?: number, release?: number, delay?: number, pan?: number}} [o]
   */
  tone(o = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + (o.delay || 0);
    const dur = o.duration ?? 0.1, atk = o.attack ?? 0.005, rel = o.release ?? 0.06;
    const osc = ctx.createOscillator();
    osc.type = o.type || 'square';
    osc.frequency.setValueAtTime(o.freq ?? 440, t);
    if (o.slide) osc.frequency.exponentialRampToValueAtTime(Math.max(20, (o.freq ?? 440) * o.slide), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(o.volume ?? 0.15, t + atk);
    g.gain.setValueAtTime(o.volume ?? 0.15, t + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + rel);
    osc.connect(g);
    if (o.pan) { const p = ctx.createStereoPanner(); p.pan.value = o.pan; g.connect(p); p.connect(this.sfx); } else g.connect(this.sfx);
    osc.start(t);
    osc.stop(t + dur + rel + 0.02);
  }

  /** Filtered noise burst (impacts, whooshes). @param {{duration?: number, volume?: number, freq?: number, delay?: number}} [o] */
  noise(o = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const dur = o.duration ?? 0.2, t = ctx.currentTime + (o.delay || 0);
    const len = Math.ceil(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = o.freq ?? 1200;
    const g = ctx.createGain();
    g.gain.value = o.volume ?? 0.2;
    src.connect(f); f.connect(g); g.connect(this.sfx);
    src.start(t);
  }
}
