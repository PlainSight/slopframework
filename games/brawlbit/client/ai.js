// Brawlbit CPU opponent. Runs outside the simulation (offline modes only), so
// it may use Math.random. It reads the match state and returns input bits for
// one frame, queueing multi-frame sequences for motion specials and combos.
import { FX, IN, ST, MV, Moves, Chars, SPIN, ChargeTime, chargedB, chargedD } from './sim.js';

/** @typedef {'easy'|'normal'|'hard'} Level */

const LEVELS = {
  easy: { react: 22, block: 0.25, anti: 0.15, aggro: 0.35, combo: 0.2, special: 0.15 },
  normal: { react: 13, block: 0.55, anti: 0.45, aggro: 0.55, combo: 0.5, special: 0.3 },
  hard: { react: 7, block: 0.85, anti: 0.8, aggro: 0.7, combo: 0.85, special: 0.4 },
};

/** Numpad direction (5 = neutral, 6 = forward) to raw input bits for a facing. */
export function dirBits(n, facing) {
  let b = 0;
  if (n <= 3) b |= IN.DOWN;
  if (n >= 7) b |= IN.UP;
  const col = (n - 1) % 3; // 0 back, 1 neutral, 2 forward
  const fwd = facing > 0 ? IN.RIGHT : IN.LEFT, back = facing > 0 ? IN.LEFT : IN.RIGHT;
  if (col === 0) b |= back;
  if (col === 2) b |= fwd;
  return b;
}

export class CPU {
  /**
   * @param {number} slot which fighter this CPU controls
   * @param {Level|'dummy'} level
   */
  constructor(slot, level = 'normal') {
    this.slot = slot;
    this.level = level;
    /** @type {{dir: number, btn: number, n: number}[]} queued steps (numpad dir, button bits, frames) */
    this.queue = [];
    this.wait = 0;
    this.hold = 5; // held direction while idle-deciding
    /** Training dummy behaviour: 'stand' | 'crouch' | 'block' | 'jump' */
    this.dummy = 'stand';
  }

  /** @param {any} m match @returns {number} input bits */
  think(m) {
    const me = m.F[this.slot], op = m.F[1 - this.slot];
    const facing = me.Facing || (op.X > me.X ? 1 : -1);
    if (this.level === 'dummy') return this._dummy(m, me, op, facing);
    if (m.Phase !== 1) { this.queue.length = 0; return 0; }

    // Sequences in progress take priority.
    if (this.queue.length) {
      const q = this.queue[0];
      if (--q.n <= 0) this.queue.shift();
      return dirBits(q.dir, facing) | q.btn;
    }

    const L = LEVELS[/** @type {Level} */ (this.level)];
    const d = Math.abs(op.X - me.X) / FX;
    const threat = this._threat(m, me, op, d);

    // Defence is checked every frame but succeeds only with the level's chance
    // (rolled once per threat so it doesn't flicker).
    if (threat) {
      if (this._threatRoll === undefined) this._threatRoll = Math.random();
      if (threat === 'air' && this._threatRoll < L.anti && me.State <= ST.Crouch && d < 70) {
        if (chargedD(me)) {
          // Down-charge uppercut: release up with the button.
          this.queue.push({ dir: 8, btn: IN.HEAVY, n: 2 }, { dir: 5, btn: 0, n: 4 });
          this._threatRoll = undefined;
          return dirBits(8, facing) | IN.HEAVY;
        }
      }
      // A charge that is nearly ready is worth keeping through a jump-in.
      if (threat === 'air' && me.ChgD > ChargeTime * 0.6 && this._threatRoll < L.anti) return dirBits(1, facing);
      if (this._threatRoll < L.block) return dirBits(threat === 'low' ? 1 : 4, facing);
    } else this._threatRoll = undefined;

    // Punish / combo follow-ups when the opponent is stunned close by.
    if (op.State === ST.Hit && d < 50 && me.State <= ST.Crouch && Math.random() < L.combo * 0.25) {
      this._combo(me);
      return 0;
    }

    if (this.wait > 0) { this.wait--; return dirBits(this.hold, facing); }
    this.wait = L.react + Math.floor(Math.random() * L.react);
    this.hold = 5;

    const ch = Chars[me.Char];
    const r = Math.random();
    if (d > 150) {
      if (ch.Special === MV.Spark && r < L.special * 1.5 && !m.P[this.slot].Active) this._special(me, IN.HEAVY);
      else if (ch.Special === MV.Quake && r < L.special && !m.P[this.slot].Active && d < 230) this._special(me, IN.HEAVY);
      else this.hold = r < 0.85 ? 6 : 9;
    } else if (d > 60) {
      if (ch.Special === MV.Dash && r < L.special && d < 120) this._special(me, IN.LIGHT);
      else if (ch.Special === MV.Spark && r < L.special && !m.P[this.slot].Active) this._special(me, IN.LIGHT);
      else if (r < L.anti * 0.25) { this.hold = 1; this.wait = Math.max(this.wait, ChargeTime + 4); } // crouch, building a down-charge
      else if (r < L.aggro * 0.3) this.hold = 9;
      else if (r < L.aggro) this.hold = 6;
      else if (r < L.aggro + 0.15) this.hold = 4;
      else this.hold = 5;
    } else {
      // Close range: pick a normal, a combo, or back off.
      if (r < L.combo * 0.4) this._combo(me);
      else if (r < 0.55) this._press([5, 2, 5, 2][Math.floor(Math.random() * 4)], Math.random() < 0.6 ? IN.LIGHT : IN.HEAVY);
      else if (r < 0.7) this.hold = 4;
      else if (r < 0.8) this.hold = 1;
      else if (r < 0.88) this.hold = 7;
      else this.hold = 6;
      this.wait = Math.floor(this.wait / 2);
      if (this.hold === 1) this.wait = ChargeTime + 4 + Math.floor(Math.random() * 20); // crouch long enough to charge the upper
    }
    return dirBits(this.hold, facing);
  }

  /** What the opponent is about to hit us with, if anything. */
  _threat(m, me, op, d) {
    const p = m.P[1 - this.slot];
    if (p.Active) {
      const pd = (me.X - p.X) * Math.sign(p.VX);
      if (pd > 0 && pd < 90 * FX) return Moves[p.Move].Kind === 1 ? 'low' : 'mid';
    }
    if (op.State === ST.Air && d < 90 && op.VY <= 0) return 'air';
    if (op.State === ST.Attack && op.Move >= 0 && d < 70) {
      const mv = Moves[op.Move];
      if (op.MFrame < mv.Startup + mv.Active) return mv.Kind === 1 ? 'low' : 'mid';
    }
    if (op.State === ST.Air && op.Move >= 0 && d < 60) return 'mid';
    return null;
  }

  _press(dir, btn) { this.queue.push({ dir, btn, n: 2 }, { dir, btn: 0, n: 3 }); }

  _qcf(btn) {
    this.queue.push({ dir: 2, btn: 0, n: 2 }, { dir: 3, btn: 0, n: 2 }, { dir: 6, btn, n: 2 }, { dir: 5, btn: 0, n: 6 });
  }

  /** Queue the character's special with its own input (QCF, half circle or back-forward charge). */
  _special(me, btn) {
    const how = Chars[me.Char].SpecialIn;
    if (how === SPIN.HCF) {
      this.queue.push({ dir: 4, btn: 0, n: 2 }, { dir: 1, btn: 0, n: 2 }, { dir: 2, btn: 0, n: 2 }, { dir: 3, btn: 0, n: 2 }, { dir: 6, btn, n: 2 }, { dir: 5, btn: 0, n: 6 });
    } else if (how === SPIN.ChargeBF) {
      if (!chargedB(me)) this.queue.push({ dir: 4, btn: 0, n: ChargeTime + 2 });
      this.queue.push({ dir: 6, btn, n: 2 }, { dir: 5, btn: 0, n: 6 });
    } else this._qcf(btn);
  }

  _combo(me) {
    const ch = Chars[me.Char];
    const r = Math.random();
    // light, light, then heavy or special — inputs land in the buffer during recovery
    this._press(2, IN.LIGHT);
    this.queue.push({ dir: 2, btn: 0, n: 7 });
    if (r < 0.5) { this._press(5, IN.LIGHT); this.queue.push({ dir: 5, btn: 0, n: 6 }); this._press(5, IN.HEAVY); }
    else if (r < 0.8 || (ch.SpecialIn === SPIN.ChargeBF && !chargedB(me))) { this._press(2, IN.HEAVY); }
    else this._special(me, IN.LIGHT);
  }

  _dummy(m, me, op, facing) {
    switch (this.dummy) {
      case 'crouch': return dirBits(2, facing);
      case 'jump': return me.State <= ST.Crouch ? dirBits(8, facing) : 0;
      case 'block': {
        const t = this._threat(m, me, op, Math.abs(op.X - me.X) / FX);
        if (t === 'low') return dirBits(1, facing);
        return t ? dirBits(4, facing) : 0;
      }
      default: return 0;
    }
  }
}
