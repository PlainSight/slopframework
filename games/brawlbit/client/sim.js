// Brawlbit deterministic simulation: a line-by-line mirror of
// games/brawlbit/sim/sim.go. Integer-only; positions in 1/256 px.
// Any change here must be made in the Go version too (test vectors check it).

export const FX = 256;
export const IN = Object.freeze({ LEFT: 1, RIGHT: 2, UP: 4, DOWN: 8, LIGHT: 16, HEAVY: 32, FORFEIT: 0x80000000 });

export const StageL = 20 * FX, StageR = 492 * FX, MaxGap = 280 * FX, PushHalf = 13 * FX;
const Gravity = 128, Friction = 48;
export const RoundFrames = 60 * 60, IntroFrames = 90, KOFrames = 150, WinsNeeded = 2, MaxRounds = 5;
const HistLen = 24, BufFrames = 6;
export const ChargeTime = 30, ChargeGrace = 10;
/** Special input kinds (see sim.go). The uppercut (MV.Rise) is always a down-up charge. */
export const SPIN = Object.freeze({ QCF: 0, HCF: 1, ChargeBF: 2 });

export const ST = Object.freeze({ Idle: 0, Walk: 1, Crouch: 2, JumpSquat: 3, Air: 4, Land: 5, Attack: 6, Hit: 7, Block: 8, Knock: 9, Down: 10, GetUp: 11, KO: 12, Win: 13 });
export const PH = Object.freeze({ Intro: 0, Fight: 1, KO: 2, Done: 3 });
const KindMid = 0, KindLow = 1, KindOverhead = 2;
export const MV = Object.freeze({ StL: 0, StH: 1, CrL: 2, CrH: 3, JL: 4, JH: 5, Spark: 6, Rise: 7, Dash: 8, Quake: 9 });

const mv = (o) => ({ Startup: 0, Active: 0, Recovery: 0, Damage: 0, Hitstun: 0, Blockstun: 0, X0: 0, X1: 0, Y0: 0, Y1: 0, Kind: KindMid, Knockdown: false, Push: 0, Invuln: 0, MoveVX: 0, Proj: false, ProjSpeed: 0, ProjLife: 0, ProjY0: 0, ProjY1: 0, ...o });

export const Moves = [
  mv({ Startup: 4, Active: 3, Recovery: 7, Damage: 40, Hitstun: 13, Blockstun: 9, X0: 10, X1: 38, Y0: 46, Y1: 58, Push: 384 }),
  mv({ Startup: 8, Active: 4, Recovery: 17, Damage: 85, Hitstun: 19, Blockstun: 13, X0: 12, X1: 46, Y0: 40, Y1: 56, Push: 640 }),
  mv({ Startup: 5, Active: 3, Recovery: 8, Damage: 35, Hitstun: 12, Blockstun: 8, X0: 10, X1: 38, Y0: 14, Y1: 26, Kind: KindLow, Push: 320 }),
  mv({ Startup: 9, Active: 4, Recovery: 22, Damage: 75, Hitstun: 20, Blockstun: 12, X0: 8, X1: 50, Y0: 0, Y1: 12, Kind: KindLow, Knockdown: true, Push: 512 }),
  mv({ Startup: 4, Active: 8, Recovery: 4, Damage: 45, Hitstun: 14, Blockstun: 9, X0: 6, X1: 30, Y0: 20, Y1: 40, Kind: KindOverhead, Push: 320 }),
  mv({ Startup: 7, Active: 6, Recovery: 6, Damage: 80, Hitstun: 17, Blockstun: 12, X0: 8, X1: 40, Y0: 10, Y1: 34, Kind: KindOverhead, Push: 512 }),
  mv({ Startup: 13, Active: 1, Recovery: 28, Damage: 70, Hitstun: 18, Blockstun: 14, Proj: true, ProjSpeed: 1024, ProjLife: 140, ProjY0: 38, ProjY1: 52, Push: 512 }),
  mv({ Startup: 3, Active: 9, Recovery: 28, Damage: 110, Hitstun: 24, Blockstun: 16, X0: 4, X1: 28, Y0: 20, Y1: 84, Knockdown: true, Invuln: 6, Push: 448 }),
  mv({ Startup: 8, Active: 12, Recovery: 18, Damage: 80, Hitstun: 18, Blockstun: 12, X0: 8, X1: 40, Y0: 30, Y1: 50, MoveVX: 1280, Push: 640 }),
  mv({ Startup: 16, Active: 1, Recovery: 26, Damage: 90, Hitstun: 20, Blockstun: 14, Kind: KindLow, Knockdown: true, Proj: true, ProjSpeed: 640, ProjLife: 70, ProjY0: 0, ProjY1: 14, Push: 512 }),
];

export const Chars = [
  { Name: 'Rook', Walk: 448, Back: 352, JumpVY: 2432, JumpVX: 704, Health: 1000, Power: 100, Special: MV.Spark, SpecialIn: SPIN.QCF },
  { Name: 'Vex', Walk: 576, Back: 448, JumpVY: 2560, JumpVX: 832, Health: 900, Power: 92, Special: MV.Dash, SpecialIn: SPIN.ChargeBF },
  { Name: 'Mallet', Walk: 320, Back: 256, JumpVY: 2240, JumpVX: 576, Health: 1150, Power: 118, Special: MV.Quake, SpecialIn: SPIN.HCF },
];

const div = (a, b) => Math.trunc(a / b);
const abs = Math.abs;
const sign = (v) => (v < 0 ? -1 : v > 0 ? 1 : 0);

/**
 * @typedef {{Char: number, X: number, Y: number, VX: number, VY: number, Facing: number,
 *   State: number, SFrame: number, Move: number, MFrame: number, MoveHit: boolean, Health: number,
 *   Stun: number, Combo: number, ComboDmg: number, Hist: number[], HistPos: number, Prev: number,
 *   Buf: number, BufT: number, ChgB: number, ChgBG: number, ChgD: number, ChgDG: number}} Fighter
 * @typedef {{Active: boolean, X: number, VX: number, Life: number, Move: number}} Projectile
 * @typedef {{Frame: number, Phase: number, PhaseT: number, Round: number, Timer: number, Hitstop: number,
 *   Wins: number[], Winner: number, RoundWin: number, F: Fighter[], P: Projectile[], Events: number,
 *   HitX: number, HitY: number}} Match
 */

/** @param {number} ch @returns {Fighter} */
function newFighter(ch) {
  return { Char: ch, X: 0, Y: 0, VX: 0, VY: 0, Facing: 0, State: 0, SFrame: 0, Move: -1, MFrame: 0, MoveHit: false,
    Health: Chars[ch].Health, Stun: 0, Combo: 0, ComboDmg: 0, Hist: new Array(HistLen).fill(0), HistPos: 0, Prev: 0, Buf: 0, BufT: 0,
    ChgB: 0, ChgBG: 0, ChgD: 0, ChgDG: 0 };
}
const newProj = () => ({ Active: false, X: 0, VX: 0, Life: 0, Move: 0 });
const clampChar = (c) => (c < 0 || c >= Chars.length || !Number.isInteger(c) ? 0 : c);

/** @param {number} c0 @param {number} c1 @returns {Match} */
export function newMatch(c0, c1) {
  const m = { Frame: 0, Phase: 0, PhaseT: 0, Round: 0, Timer: 0, Hitstop: 0, Wins: [0, 0], Winner: -1, RoundWin: -1,
    F: [newFighter(clampChar(c0)), newFighter(clampChar(c1))], P: [newProj(), newProj()], Events: 0, HitX: 0, HitY: 0 };
  startRound(m);
  return m;
}

/** @param {Match} m */
function startRound(m) {
  m.Round++;
  m.Phase = PH.Intro; m.PhaseT = 0;
  m.Timer = RoundFrames;
  m.Hitstop = 0;
  for (let i = 0; i < 2; i++) {
    const f = newFighter(m.F[i].Char);
    f.X = 200 * FX;
    f.Facing = 1;
    if (i === 1) { f.X = 312 * FX; f.Facing = -1; }
    m.F[i] = f;
    m.P[i] = newProj();
  }
}

/** @param {number} input @param {number} facing */
export function numpad(input, facing) {
  let h = 0;
  if (input & IN.LEFT) h--;
  if (input & IN.RIGHT) h++;
  h *= facing;
  let v = 0;
  if (input & IN.DOWN) v = -1; else if (input & IN.UP) v = 1;
  return 5 + h + v * 3;
}

/** @param {Fighter} f @param {number[]} seq @param {number} window */
function motion(f, seq, window) {
  let k = seq.length - 1;
  for (let age = 0; age < window && k >= 0; age++) {
    const d = f.Hist[(f.HistPos - 1 - age + HistLen * 2) % HistLen];
    if (d === seq[k] || (k === seq.length - 1 && seq[k] === 6 && d === 9)) {
      if (k === seq.length - 1 && age > 4) return false;
      k--;
    }
  }
  return k < 0;
}
const motionQCF = [2, 3, 6], motionHCF = [4, 2, 6];

/** Charge counters for one direction group, returned as [held, grace]. */
function charge(held, n, g) {
  if (held) return [n + 1, 0];
  if (n >= ChargeTime) g = ChargeGrace; else if (g > 0) g--;
  return [0, g];
}
/** @param {Fighter} f */
export const chargedB = (f) => f.ChgB >= ChargeTime || f.ChgBG > 0;
/** @param {Fighter} f */
export const chargedD = (f) => f.ChgD >= ChargeTime || f.ChgDG > 0;

/** Special move for a button press, or -1. @param {Fighter} f @param {any} ch */
function special(f, ch) {
  const cur = f.Hist[(f.HistPos - 1 + HistLen) % HistLen];
  if (chargedD(f) && cur >= 7) return MV.Rise;
  switch (ch.SpecialIn) {
    case SPIN.QCF: if (motion(f, motionQCF, 16)) return ch.Special; break;
    case SPIN.HCF: if (motion(f, motionHCF, 20)) return ch.Special; break;
    case SPIN.ChargeBF: if (chargedB(f) && (cur === 6 || cur === 3)) return ch.Special; break;
  }
  return -1;
}

/** @param {Fighter} f */
export function actionable(f) { return f.State === ST.Idle || f.State === ST.Walk || f.State === ST.Crouch; }
/** @param {Fighter} f @param {number} s */
function setState(f, s) { f.State = s; f.SFrame = 0; }
/** @param {Fighter} f @param {number} id */
function startMove(f, id) {
  f.Move = id; f.MFrame = 0; f.MoveHit = false;
  if (f.State !== ST.Air) { setState(f, ST.Attack); f.VX = 0; }
}

/** @param {Match} m @param {number[]} inputs */
export function step(m, inputs) {
  const inp = [0, 0];
  for (let i = 0; i < 2 && i < inputs.length; i++) {
    inp[i] = (inputs[i] & ~IN.FORFEIT) >>> 0;
    if ((inputs[i] & IN.FORFEIT) !== 0 && m.Phase !== PH.Done) {
      m.Winner = 1 - i;
      m.Phase = PH.Done; m.PhaseT = 0;
    }
  }
  m.Frame++;
  m.Events = 0;
  if (m.Phase === PH.Done) { m.PhaseT++; return; }
  for (let i = 0; i < 2; i++) {
    const f = m.F[i];
    const d = numpad(inp[i], f.Facing);
    f.Hist[f.HistPos] = d;
    f.HistPos = (f.HistPos + 1) % HistLen;
    [f.ChgB, f.ChgBG] = charge(d === 1 || d === 4 || d === 7, f.ChgB, f.ChgBG);
    [f.ChgD, f.ChgDG] = charge(d <= 3, f.ChgD, f.ChgDG);
    const pressed = inp[i] & ~f.Prev & (IN.LIGHT | IN.HEAVY);
    f.Prev = inp[i];
    if (pressed !== 0) { f.Buf = pressed; f.BufT = BufFrames; }
    else if (f.BufT > 0) { f.BufT--; if (f.BufT === 0) f.Buf = 0; }
  }
  if (m.Hitstop > 0) { m.Hitstop--; return; }
  m.PhaseT++;
  if (m.Phase === PH.Intro) {
    if (m.PhaseT >= IntroFrames) { m.Phase = PH.Fight; m.PhaseT = 0; }
  } else if (m.Phase === PH.Fight) {
    if (m.Timer > 0) m.Timer--;
  }
  const canAct = m.Phase === PH.Fight;
  for (let i = 0; i < 2; i++) control(m, i, inp[i], canAct);
  for (let i = 0; i < 2; i++) physics(m, i);
  separate(m);
  projectiles(m);
  hits(m);
  roundLogic(m);
}

/** @param {Match} m @param {number} i @param {number} input @param {boolean} canAct */
function control(m, i, input, canAct) {
  const f = m.F[i], o = m.F[1 - i], ch = Chars[f.Char];
  f.SFrame++;
  if (f.Move >= 0) {
    f.MFrame++;
    const mvd = Moves[f.Move];
    if (mvd.Proj && f.MFrame === mvd.Startup && !m.P[i].Active) {
      m.P[i] = { Active: true, X: f.X + 24 * FX * f.Facing, VX: mvd.ProjSpeed * f.Facing, Life: mvd.ProjLife, Move: f.Move };
    }
    if (mvd.MoveVX !== 0) {
      if (f.MFrame > mvd.Startup && f.MFrame <= mvd.Startup + mvd.Active) f.VX = mvd.MoveVX * f.Facing;
      else f.VX = 0;
    }
    if (f.MFrame >= mvd.Startup + mvd.Active + mvd.Recovery) {
      f.Move = -1;
      if (f.State === ST.Attack) setState(f, ST.Idle);
    }
  }
  switch (f.State) {
    case ST.Hit: case ST.Block:
      f.Stun--;
      if (f.Stun <= 0) setState(f, ST.Idle);
      break;
    case ST.Land:
      f.Stun--;
      if (f.Stun <= 0) setState(f, ST.Idle);
      break;
    case ST.Down:
      f.Stun--;
      if (f.Stun <= 0) {
        if (m.Phase === PH.KO && f.Health <= 0) setState(f, ST.KO);
        else { setState(f, ST.GetUp); f.Stun = 14; }
      }
      break;
    case ST.GetUp:
      f.Stun--;
      if (f.Stun <= 0) setState(f, ST.Idle);
      break;
    case ST.JumpSquat:
      // Down-charge, up, then the button a few frames late still uppercuts.
      if (canAct && f.Buf !== 0 && chargedD(f)) {
        f.Buf = 0; f.BufT = 0;
        startMove(f, MV.Rise);
        return;
      }
      if (f.SFrame >= 4) {
        let dir = 0;
        if (input & IN.LEFT) dir--;
        if (input & IN.RIGHT) dir++;
        f.VX = dir * ch.JumpVX;
        f.VY = ch.JumpVY;
        f.Y = 1;
        setState(f, ST.Air);
      }
      break;
    case ST.Air:
      if (canAct && f.Move < 0 && f.Buf !== 0) {
        let id = MV.JL;
        if (f.Buf & IN.HEAVY) id = MV.JH;
        f.Buf = 0; f.BufT = 0;
        startMove(f, id);
      }
      break;
  }
  if (f.State !== ST.Hit && f.State !== ST.Block && f.Combo > 0 && f.State !== ST.Knock && f.State !== ST.Down) {
    f.Combo = 0; f.ComboDmg = 0;
  }
  if (m.Phase === PH.KO && f.Health > 0 && actionable(f) && m.PhaseT > 50) {
    setState(f, ST.Win);
    f.VX = 0;
    return;
  }
  if (!actionable(f)) return;
  if (o.X > f.X) f.Facing = 1; else if (o.X < f.X) f.Facing = -1;
  if (!canAct) {
    f.VX = 0;
    if (f.State !== ST.Idle) setState(f, ST.Idle);
    return;
  }
  if (f.Buf !== 0) {
    const heavy = (f.Buf & IN.HEAVY) !== 0;
    f.Buf = 0; f.BufT = 0;
    let sp = special(f, ch);
    if (sp >= 0 && Moves[sp].Proj && m.P[i].Active) sp = -1;
    if (sp >= 0) startMove(f, sp);
    else if ((input & IN.DOWN) !== 0 && heavy) startMove(f, MV.CrH);
    else if ((input & IN.DOWN) !== 0) startMove(f, MV.CrL);
    else if (heavy) startMove(f, MV.StH);
    else startMove(f, MV.StL);
    return;
  }
  if (input & IN.UP) { setState(f, ST.JumpSquat); f.VX = 0; return; }
  if (input & IN.DOWN) {
    if (f.State !== ST.Crouch) setState(f, ST.Crouch);
    f.VX = 0;
    return;
  }
  let dir = 0;
  if (input & IN.LEFT) dir--;
  if (input & IN.RIGHT) dir++;
  if (dir === 0) {
    f.VX = 0;
    if (f.State !== ST.Idle) setState(f, ST.Idle);
    return;
  }
  if (dir === f.Facing) f.VX = dir * ch.Walk; else f.VX = dir * ch.Back;
  if (f.State !== ST.Walk) setState(f, ST.Walk);
}

/** @param {Match} m @param {number} i */
function physics(m, i) {
  const f = m.F[i];
  f.X += f.VX;
  if (f.State === ST.Air || f.State === ST.Knock) {
    f.Y += f.VY;
    f.VY -= Gravity;
    if (f.Y <= 0) {
      f.Y = 0; f.VY = 0;
      if (f.State === ST.Knock) {
        f.VX = 0;
        setState(f, ST.Down);
        f.Stun = 40;
      } else {
        f.VX = 0;
        let lag = 3;
        if (f.Move >= 0) lag = 8;
        f.Move = -1;
        setState(f, ST.Land);
        f.Stun = lag;
      }
    }
  } else if (f.State === ST.Hit || f.State === ST.Block || f.State === ST.Down) {
    if (f.VX > 0) f.VX = Math.max(0, f.VX - Friction);
    else if (f.VX < 0) f.VX = Math.min(0, f.VX + Friction);
  }
  if (f.X < StageL) f.X = StageL;
  if (f.X > StageR) f.X = StageR;
}

/** @param {Match} m */
function separate(m) {
  const a = m.F[0], b = m.F[1];
  let dx = b.X - a.X;
  if (abs(dx) > MaxGap) {
    const over = abs(dx) - MaxGap;
    if (dx > 0) { a.X += div(over, 2); b.X -= over - div(over, 2); }
    else { a.X -= div(over, 2); b.X += over - div(over, 2); }
  }
  if (a.State === ST.Down || b.State === ST.Down || abs(a.Y - b.Y) > 60 * FX) return;
  dx = b.X - a.X;
  if (abs(dx) >= PushHalf * 2) return;
  const push = PushHalf * 2 - abs(dx);
  let dir = sign(dx);
  if (dir === 0) { dir = 1; if (a.Facing < 0) dir = -1; }
  a.X -= dir * div(push, 2);
  b.X += dir * (push - div(push, 2));
  for (const f of [a, b]) {
    if (f.X < StageL) { const d = StageL - f.X; a.X += d; b.X += d; }
    if (f.X > StageR) { const d = f.X - StageR; a.X -= d; b.X -= d; }
  }
}

/** @param {Fighter} f @returns {number[]|null} [x0,x1,y0,y1] */
function hurtbox(f) {
  if (f.State === ST.Down || f.State === ST.GetUp || f.State === ST.KO || f.State === ST.Knock) return null;
  if (f.Move >= 0 && Moves[f.Move].Invuln > 0 && f.MFrame <= Moves[f.Move].Invuln) return null;
  let top = 72;
  if (f.State === ST.Crouch || f.Move === MV.CrL || f.Move === MV.CrH) top = 46;
  let bottom = 0;
  if (f.State === ST.Air) { bottom = 8; top = 68; }
  return [f.X - 11 * FX, f.X + 11 * FX, f.Y + bottom * FX, f.Y + top * FX];
}

const overlap = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;

/** @param {Match} m @param {number} i @returns {number[]|null} */
export function attackBox(m, i) {
  const f = m.F[i];
  if (f.Move < 0 || f.MoveHit) return null;
  const mvd = Moves[f.Move];
  if (mvd.Proj || f.MFrame <= mvd.Startup || f.MFrame > mvd.Startup + mvd.Active) return null;
  let x0 = f.X + mvd.X0 * FX * f.Facing, x1 = f.X + mvd.X1 * FX * f.Facing;
  if (x0 > x1) [x0, x1] = [x1, x0];
  return [x0, x1, f.Y + mvd.Y0 * FX, f.Y + mvd.Y1 * FX];
}

/** @param {Match} m @param {number} d @param {number} kind @param {number} attackerX */
function blocking(m, d, kind, attackerX) {
  const f = m.F[d];
  if (!(actionable(f) || f.State === ST.Block) || f.Y > 0) return false;
  let away = IN.LEFT;
  if (attackerX < f.X) away = IN.RIGHT;
  if ((f.Prev & away) === 0) return false;
  const crouch = (f.Prev & IN.DOWN) !== 0;
  if (kind === KindLow) return crouch;
  if (kind === KindOverhead) return !crouch;
  return true;
}

/** @param {Match} m */
function projectiles(m) {
  const a = m.P[0], b = m.P[1];
  if (a.Active && b.Active && abs(a.X - b.X) < 16 * FX && Moves[a.Move].ProjY0 < Moves[b.Move].ProjY1 && Moves[b.Move].ProjY0 < Moves[a.Move].ProjY1) {
    a.Active = false; b.Active = false;
    m.Events |= 2;
    m.HitX = div(div(a.X + b.X, 2), FX); m.HitY = 40;
  }
  for (let i = 0; i < 2; i++) {
    const p = m.P[i];
    if (!p.Active) continue;
    p.X += p.VX;
    p.Life--;
    if (p.Life <= 0 || p.X < StageL - 40 * FX || p.X > StageR + 40 * FX) p.Active = false;
  }
}

/** @param {Match} m */
function hits(m) {
  /** @type {any[]} */
  const hit = [null, null];
  for (let i = 0; i < 2; i++) {
    const d = m.F[1 - i];
    const hb = hurtbox(d);
    if (!hb) continue;
    const [hx0, hx1, hy0, hy1] = hb;
    const ab = attackBox(m, i);
    if (ab && overlap(ab[0], ab[1], hx0, hx1) && overlap(ab[2], ab[3], hy0, hy1)) {
      hit[1 - i] = { move: m.F[i].Move, attackerX: m.F[i].X, facing: m.F[i].Facing,
        x: div(div(Math.max(ab[0], hx0) + Math.min(ab[1], hx1), 2), FX), y: div(div(Math.max(ab[2], hy0) + Math.min(ab[3], hy1), 2), FX) };
      m.F[i].MoveHit = true;
      continue;
    }
    const p = m.P[i];
    if (p.Active) {
      const mvd = Moves[p.Move];
      const px0 = p.X - 8 * FX, px1 = p.X + 8 * FX;
      if (overlap(px0, px1, hx0, hx1) && overlap(mvd.ProjY0 * FX, mvd.ProjY1 * FX, hy0, hy1)) {
        hit[1 - i] = { move: p.Move, attackerX: p.X - p.VX * 4, facing: sign(p.VX), x: div(p.X, FX), y: div(mvd.ProjY0 + mvd.ProjY1, 2) };
        p.Active = false;
      }
    }
  }
  for (let d = 0; d < 2; d++) if (hit[d]) applyHit(m, d, hit[d]);
}

/** @param {Match} m @param {number} d @param {any} h */
function applyHit(m, d, h) {
  const f = m.F[d], a = m.F[1 - d], mvd = Moves[h.move];
  m.HitX = h.x; m.HitY = h.y;
  if (blocking(m, d, mvd.Kind, h.attackerX)) {
    setState(f, ST.Block);
    f.Move = -1;
    f.Stun = mvd.Blockstun;
    f.VX = div(h.facing * mvd.Push, 2);
    m.Events |= 2;
    if (m.Hitstop < 5) m.Hitstop = 5;
    return;
  }
  const scale = Math.max(40, 100 - 10 * f.Combo);
  const dmg = div(div(div(mvd.Damage * Chars[a.Char].Power, 100) * scale, 100), 1);
  f.Health -= dmg;
  f.Combo++;
  f.ComboDmg += dmg;
  f.Move = -1;
  m.Events |= 1;
  let stop = 8;
  if (mvd.Damage >= 75) { m.Events |= 8; stop = 11; }
  if (m.Hitstop < stop) m.Hitstop = stop;
  if (mvd.Knockdown || f.Health <= 0 || f.State === ST.Air) {
    setState(f, ST.Knock);
    f.VX = h.facing * 640;
    f.VY = 1600;
    if (f.Y <= 0) f.Y = 1;
  } else {
    setState(f, ST.Hit);
    f.Stun = mvd.Hitstun;
    f.VX = h.facing * mvd.Push;
  }
  if ((f.X <= StageL + 2 * FX || f.X >= StageR - 2 * FX) && a.State !== ST.Air && !mvd.Proj) a.X -= h.facing * mvd.Push * 6;
  if (f.Health <= 0) f.Health = 0;
}

/** @param {Match} m */
function roundLogic(m) {
  if (m.Phase === PH.Fight) {
    const k0 = m.F[0].Health <= 0, k1 = m.F[1].Health <= 0, timeUp = m.Timer === 0;
    if (!k0 && !k1 && !timeUp) return;
    if (k0 && k1) m.RoundWin = 2;
    else if (k1) m.RoundWin = 0;
    else if (k0) m.RoundWin = 1;
    else {
      const r0 = div(m.F[0].Health * 1000, Chars[m.F[0].Char].Health);
      const r1 = div(m.F[1].Health * 1000, Chars[m.F[1].Char].Health);
      m.RoundWin = r0 > r1 ? 0 : r1 > r0 ? 1 : 2;
    }
    if (m.RoundWin < 2) m.Wins[m.RoundWin]++;
    m.Phase = PH.KO; m.PhaseT = 0;
    m.Events |= 4;
  } else if (m.Phase === PH.KO) {
    if (m.PhaseT < KOFrames) return;
    if (m.Wins[0] >= WinsNeeded) m.Winner = 0;
    else if (m.Wins[1] >= WinsNeeded) m.Winner = 1;
    else if (m.Round >= MaxRounds) {
      m.Winner = 2;
      if (m.Wins[0] > m.Wins[1]) m.Winner = 0; else if (m.Wins[1] > m.Wins[0]) m.Winner = 1;
    }
    if (m.Winner >= 0) { m.Phase = PH.Done; m.PhaseT = 0; return; }
    startRound(m);
  }
}

/** FNV-1a over the full state (mirrors Match.Hash). @param {Match} m */
export function hash(m) {
  let h = 2166136261 >>> 0;
  const mix = (v) => {
    let u = (v | 0) >>> 0;
    for (let k = 0; k < 4; k++) { h = Math.imul((h ^ (u & 0xff)) >>> 0, 16777619) >>> 0; u >>>= 8; }
  };
  const b = (v) => (v ? 1 : 0);
  mix(m.Frame); mix(m.Phase); mix(m.PhaseT); mix(m.Round); mix(m.Timer); mix(m.Hitstop);
  mix(m.Wins[0]); mix(m.Wins[1]); mix(m.Winner); mix(m.RoundWin);
  for (let i = 0; i < 2; i++) {
    const f = m.F[i];
    for (const v of [f.Char, f.X, f.Y, f.VX, f.VY, f.Facing, f.State, f.SFrame, f.Move, f.MFrame, b(f.MoveHit), f.Health, f.Stun, f.Combo, f.ComboDmg, f.HistPos, f.Prev, f.Buf, f.BufT, f.ChgB, f.ChgBG, f.ChgD, f.ChgDG]) mix(v);
    for (const d of f.Hist) mix(d);
    const p = m.P[i];
    mix(b(p.Active)); mix(p.X); mix(p.VX); mix(p.Life); mix(p.Move);
  }
  return h >>> 0;
}

/** @param {Match} m @returns {Match} */
export function clone(m) {
  return {
    ...m, Wins: m.Wins.slice(),
    F: m.F.map((f) => ({ ...f, Hist: f.Hist.slice() })),
    P: m.P.map((p) => ({ ...p })),
  };
}

/** Adapter for RollbackSession. params: {chars: [c0, c1]} */
export const brawlbitSim = {
  /** @param {{chars?: number[]}} params */
  init: (params) => newMatch((params.chars || [0, 0])[0], (params.chars || [0, 0])[1]),
  step: (/** @type {Match} */ s, /** @type {number[]} */ inputs) => step(s, inputs),
  clone,
  hash,
};
