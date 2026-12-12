// A tiny chiptune sequencer: songs written as text patterns, played on
// pulse, triangle and noise voices through a soft low-pass filter (the low-fi
// handheld sound), with cross-fades between songs. Notes are scheduled a
// little ahead of the WebAudio clock, so playback does not depend on the frame rate.

/**
 * A channel's pattern is a string of steps separated by spaces (bars may be split with |, which is ignored):
 * a note such as C4, F#5 or Bb3 starts a note, `-` holds the previous one, `.` is silence.
 * Drum channels (wave 'drums') use k (kick), s (snare), h (hat) and `.`.
 * Each channel loops on its own length, so a short drum bar repeats under a long melody.
 * @typedef {{wave: 'pulse12'|'pulse25'|'pulse50'|'triangle'|'drums', vol?: number, notes: string, release?: number, vibrato?: number}} ChipChannel
 * @typedef {{bpm: number, stepsPerBeat?: number, channels: ChipChannel[], volume?: number}} ChipSong
 */

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** Frequency of a note name like A4, C#5, Eb3 (A4 = 440 Hz). */
export function noteFreq(name) {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note ${name}`);
  const midi = 12 * (Number(m[3]) + 1) + NOTE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Parse a pattern into notes: [{at, len, v}] in steps, plus the pattern length. */
export function parsePattern(text) {
  const toks = text.split(/\s+/).filter((t) => t && t !== '|');
  /** @type {{at: number, len: number, v: string}[]} */
  const out = [];
  let cur = null;
  toks.forEach((t, i) => {
    if (t === '-') { if (cur) cur.len++; return; }
    cur = null;
    if (t === '.') return;
    cur = { at: i, len: 1, v: t };
    out.push(cur);
  });
  return { notes: out, length: toks.length };
}

export class ChipMusic {
  /** @param {import('./audio.js').Audio} audio its `music` group is the output */
  constructor(audio) {
    this.audio = audio;
    /** @type {Map<string, any>} */
    this.songs = new Map();
    this.current = '';
    /** @type {any[]} songs playing (the current one, and others fading out) */
    this.playing = [];
    this.enabled = true;
    this.waves = null;
    this.timer = 0;
  }

  /** @param {string} name @param {ChipSong} song */
  add(name, song) {
    for (const c of song.channels) parsePattern(c.notes).notes.forEach((n) => { if (c.wave !== 'drums') noteFreq(n.v); });
    this.songs.set(name, song);
    return this;
  }

  _setup() {
    const ctx = this.audio._ensure();
    if (!ctx || this.waves) return ctx;
    // Pulse waves of a few duty cycles, band-limited to a handful of harmonics (soft, not harsh).
    const pulse = (duty) => {
      const n = 24, re = new Float32Array(n), im = new Float32Array(n);
      for (let k = 1; k < n; k++) re[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * duty) * Math.pow(0.86, k);
      return ctx.createPeriodicWave(re, im);
    };
    this.waves = { pulse12: pulse(0.125), pulse25: pulse(0.25), pulse50: pulse(0.5) };
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 3200;
    this.filter.Q.value = 0.4;
    this.filter.connect(/** @type {GainNode} */ (this.audio.music));
    const len = ctx.sampleRate * 0.5;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return ctx;
  }

  /** Switch to a song (cross-fading from the one playing); '' fades to silence. */
  play(name, fade = 1.5) {
    if (name === this.current) return;
    this.current = name;
    const ctx = this._setup();
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const p of this.playing) if (!p.ending) {
      p.ending = t + fade;
      p.gain.gain.cancelScheduledValues(t);
      p.gain.gain.setValueAtTime(p.gain.gain.value, t);
      p.gain.gain.linearRampToValueAtTime(0, t + fade);
    }
    const song = this.songs.get(name);
    if (song && this.enabled) {
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(song.volume ?? 1, t + Math.min(fade, 1));
      gain.connect(this.filter);
      const chans = song.channels.map((c) => ({ ...c, ...parsePattern(c.notes) }));
      const stepDur = 60 / song.bpm / (song.stepsPerBeat || 2);
      this.playing.push({ song, chans, gain, stepDur, start: t + 0.05, next: 0, ending: 0 });
    }
    if (!this.timer) this.timer = setInterval(() => this.pump(), 40);
  }

  /** Turn music on or off (keeps the current song name, so it resumes). */
  setEnabled(on) {
    if (on === this.enabled) return;
    this.enabled = on;
    const name = this.current;
    this.current = '\u0000';
    this.play(on ? name : '', 0.4);
    this.current = name;
  }

  /** Schedule the notes of the next ~0.3 s. Runs on a timer; harmless to call more often. */
  pump() {
    const ctx = this.audio.ctx;
    if (!ctx) return;
    const now = ctx.currentTime, until = now + 0.3;
    this.playing = this.playing.filter((p) => {
      if (p.ending && now > p.ending + 0.1) { p.gain.disconnect(); return false; }
      return true;
    });
    if (!this.playing.length && this.timer) { clearInterval(this.timer); this.timer = 0; return; }
    for (const p of this.playing) {
      while (p.start + p.next * p.stepDur < until) {
        const at = p.start + p.next * p.stepDur;
        if (!p.ending || at < p.ending) for (const c of p.chans) {
          const step = p.next % c.length;
          for (const n of c.notes) if (n.at === step) this._note(ctx, p, c, n, Math.max(at, now));
        }
        p.next++;
      }
    }
  }

  _note(ctx, p, c, n, t) {
    const vol = c.vol ?? 0.08, dur = n.len * p.stepDur;
    if (c.wave === 'drums') { this._drum(ctx, p.gain, n.v, t, vol); return; }
    const osc = ctx.createOscillator();
    if (c.wave === 'triangle') osc.type = 'triangle'; else osc.setPeriodicWave(this.waves[c.wave] || this.waves.pulse50);
    osc.frequency.setValueAtTime(noteFreq(n.v), t);
    const g = ctx.createGain();
    const rel = c.release ?? 0.05, hold = Math.max(0.02, dur - rel * 0.5);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.006);
    g.gain.linearRampToValueAtTime(vol * 0.7, t + Math.min(hold, 0.12));
    g.gain.setValueAtTime(vol * 0.7, t + hold);
    g.gain.linearRampToValueAtTime(0, t + hold + rel);
    if (c.vibrato && dur > 0.3) {
      const lfo = ctx.createOscillator(), lg = ctx.createGain();
      lfo.frequency.value = 5.5; lg.gain.value = noteFreq(n.v) * c.vibrato;
      lfo.connect(lg); lg.connect(osc.frequency);
      lfo.start(t + 0.15); lfo.stop(t + hold + rel + 0.05);
    }
    osc.connect(g); g.connect(p.gain);
    osc.start(t); osc.stop(t + hold + rel + 0.05);
  }

  _drum(ctx, out, kind, t, vol) {
    const g = ctx.createGain();
    g.connect(out);
    if (kind === 'k') {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(140, t);
      osc.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      g.gain.setValueAtTime(vol * 2.2, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(g); osc.start(t); osc.stop(t + 0.18);
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = kind === 'h' ? 'highpass' : 'bandpass';
    f.frequency.value = kind === 'h' ? 6000 : 1600;
    const len = kind === 'h' ? 0.035 : 0.09;
    g.gain.setValueAtTime(vol * (kind === 'h' ? 0.6 : 1.2), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    src.connect(f); f.connect(g);
    src.start(t, Math.random() * 0.3); src.stop(t + len + 0.02);
  }
}
