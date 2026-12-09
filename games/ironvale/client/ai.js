// Ironvale CPU opponent. Runs locally (offline games only) and plays through
// the same command encoding as a person, so the sim treats it identically.
// It reads the whole state (no fog) but only acts on what it could know.
import { T, UNITS, BLDS, WORKER, BASIC, RAIDER, SIEGE, FLYER, B_MAIN, B_SUPPLY, B_EXTRACT, B_PROD, B_TECH, SUPPLY_CAP, mainOf, workerOf } from './defs.js';
import { K_UNIT, K_BLD, K_ORE, K_VENT, O_IDLE, O_GATHER, O_BUILD, O_CONSTRUCT, O_AMOVE, O_ATTACK, canPlace, techOK } from './sim.js';
import { encode } from './cmd.js';

const LEVELS = {
  easy: { every: 30, workers: 12, wave: 8, waveGrow: 2, tech: false, expand: false, prod: 1, prodAt: 10 },
  normal: { every: 16, workers: 18, wave: 12, waveGrow: 4, tech: true, expand: false, prod: 2, prodAt: 10 },
  hard: { every: 8, workers: 24, wave: 14, waveGrow: 6, tech: true, expand: true, prod: 3, prodAt: 10 },
};

/**
 * Strategies override the level's plan. `rush`: few workers, two early
 * production buildings, basic units only, attack early and keep reinforcing.
 */
const STRATEGIES = {
  standard: {},
  rush: { workers: 10, prodAt: 7, prod: 2, wave: 5, waveGrow: 0, tech: false, expand: false, extractor: false, basicOnly: true, reinforce: true },
};

export class CPU {
  /**
   * @param {number} slot
   * @param {'easy'|'normal'|'hard'} level
   * @param {{strategy?: 'standard'|'rush', apm?: number}} [o] apm: action budget
   *   per minute (each command is one action, whatever it orders); unlimited if unset.
   */
  constructor(slot, level = 'normal', { strategy = 'standard', apm = 0 } = {}) {
    this.slot = slot;
    this.level = level;
    this.strategy = strategy;
    this.L = { extractor: true, ...(LEVELS[level] || LEVELS.normal), ...(STRATEGIES[strategy] || {}) };
    this.wave = this.L.wave;
    this.attacking = false;
    this.lastAttack = 0;
    this.apm = apm;
    this.tokens = 0;
    this.lastThink = -1;
    /** Commands actually issued, and ticks played (for measuring APM). */
    this.actions = 0;
    this.dropped = 0;
  }

  /** Measured actions per minute so far. */
  measuredAPM(s) { return s.tick > 0 ? (this.actions * 1200) / s.tick : 0; }

  /** Called every tick; returns commands to send (usually none). */
  think(s) {
    if (s.over || (s.tick + this.slot * 3) % this.L.every !== 0) return [];
    const p = this.slot, P = s.players[p];
    if (!P.alive) return [];
    this.s = s;
    const out = this.plan(s);
    if (this.apm > 0) {
      // Token bucket: apm/60 actions per second, bursts up to two seconds' worth.
      const dt = this.lastThink < 0 ? this.L.every : s.tick - this.lastThink;
      this.tokens = Math.min(Math.max(2, this.apm / 30), this.tokens + (this.apm * dt) / 1200);
      const n = Math.min(out.length, Math.floor(this.tokens));
      this.dropped += out.length - n;
      out.length = n;
      this.tokens -= n;
    }
    this.lastThink = s.tick;
    this.actions += out.length;
    return out;
  }

  /** Everything the CPU would like to do now, most important first. */
  plan(s) {
    const p = this.slot, P = s.players[p];
    const out = [];
    const sec = { eco: [], workers: [], supply: [], build: [], prod: [], ctl: [] };
    const mine = s.ents.filter((e) => e.alive && e.owner === p);
    const units = mine.filter((e) => e.kind === K_UNIT);
    const blds = mine.filter((e) => e.kind === K_BLD);
    const workers = units.filter((u) => UNITS[u.type].role === WORKER);
    const army = units.filter((u) => UNITS[u.type].role !== WORKER);
    const mains = blds.filter((b) => BLDS[b.type].role === B_MAIN);
    const main = mains.find((b) => b.done) || mains[0];
    if (!main) return out;
    const race = P.race;
    let push = (c) => push(c);
    const section = (name) => { push = (c) => sec[name].push(c); };
    const sink = { push: (c) => push(c) };
    const cost = (role) => BLDS[typeOf(role)];
    const count = (role) => blds.filter((b) => BLDS[b.type].role === role).length;
    const pendingBuild = (role) => workers.some((w) => w.order.t === O_BUILD && BLDS[w.order.b].role === role) || blds.some((b) => !b.done && BLDS[b.type].role === role);
    const typeOf = (role) => BLDS.findIndex((b) => b.race === race && b.role === role);
    let ore = P.ore, flux = P.flux;
    // Danger: a hostile army heading our way that outnumbers ours. Stop teching and droning and
    // spend everything on units until it is dealt with.
    let near = 0;
    for (const e of s.ents) {
      if (!e.alive || e.kind !== K_UNIT || e.owner < 0 || e.team === P.team || UNITS[e.type].role === WORKER) continue;
      if (Math.hypot(e.x - main.x, e.y - main.y) < 28 * T) near += UNITS[e.type].supply;
    }
    const danger = near > 0 && near >= army.reduce((n, u) => n + UNITS[u.type].supply, 0) * 0.8;

    // 1. Economy: idle workers mine; extractors get three each.
    section('eco');
    const extractors = blds.filter((b) => b.done && BLDS[b.type].role === B_EXTRACT);
    for (const ex of extractors) {
      const on = workers.filter((w) => w.order.t === O_GATHER && w.order.res === ex.id).length;
      if (on < 3) {
        const w = workers.find((w) => w.order.t === O_GATHER && s.ents[w.order.res]?.kind === K_ORE && w.carry === 0);
        if (w) push(encode.gather([w.id], ex.id));
      }
    }
    const idle = workers.filter((w) => w.order.t === O_IDLE);
    for (const w of idle) {
      const drop = nearestOf(mains.filter((b) => b.done), w) || main;
      const node = this.pickOre(s, drop);
      if (node) push(encode.gather([w.id], node.id));
    }
    // 5. Army production (first, when in danger).
    const produce = () => {
      section('prod');
      for (const b of blds) {
        if (!b.done || !BLDS[b.type].trains.length || BLDS[b.type].role === B_MAIN || b.prod.length >= 2) continue;
        const t = this.pickUnit(s, b, army);
        if (t >= 0 && ore >= UNITS[t].ore && flux >= UNITS[t].flux && P.used + UNITS[t].supply <= P.cap) {
          push(encode.train(b.id, t));
          ore -= UNITS[t].ore; flux -= UNITS[t].flux;
        }
      }
    };
    if (danger) produce();
    // 2. Workers.
    section('workers');
    const wantWorkers = Math.min(this.L.workers * mains.filter((b) => b.done).length, this.L.workers + 8);
    for (const m of mains) {
      if (m.done && m.prod.length === 0 && !danger && workers.length < wantWorkers && ore >= 50 && P.used < P.cap) {
        push(encode.train(m.id, workerOf(race)));
        ore -= 50;
      }
    }
    // 3. Supply.
    section('supply');
    const prodCount = count(B_PROD) + count(B_TECH);
    if (P.cap < SUPPLY_CAP && P.cap - P.used <= 2 + prodCount * 2 && !pendingBuild(B_SUPPLY) && ore >= cost(B_SUPPLY).ore) {
      if (this.build(s, sink, workers, main, typeOf(B_SUPPLY))) ore -= cost(B_SUPPLY).ore;
    }
    // Forge structures stall when their Rigger dies: send another to finish them.
    if (race === 0) {
      for (const b of blds) {
        if (b.done) continue;
        const cur = s.ents[b.builder];
        if (cur && cur.alive && cur.order.t === O_CONSTRUCT && cur.order.id === b.id) continue;
        if (workers.some((w) => w.order.t === O_BUILD && w.order.tx === b.tx && w.order.ty === b.ty)) continue;
        const w = this.freeWorker(workers, b.x, b.y);
        if (w) push(encode.build(w.id, b.type, b.tx, b.ty));
      }
    }
    // 4. Build order.
    section('build');
    const wantProd = this.L.prod + (P.mined > 4000 ? 1 : 0);
    const prodOre = cost(B_PROD).ore;
    if (workers.length >= this.L.prodAt && count(B_PROD) < 1 && ore >= prodOre && !pendingBuild(B_PROD)) {
      if (this.build(s, sink, workers, main, typeOf(B_PROD))) ore -= prodOre;
    } else if (danger) {
      // Hold: no tech or expansion; a second production building if ore is piling up.
      if (count(B_PROD) < 2 && ore >= prodOre + 100 && !pendingBuild(B_PROD) && this.build(s, sink, workers, main, typeOf(B_PROD))) ore -= prodOre;
    } else if (this.L.extractor && workers.length >= 13 && count(B_EXTRACT) < (this.L.tech ? 1 + (mains.length > 1 ? 1 : 0) : 1) && ore >= cost(B_EXTRACT).ore && !pendingBuild(B_EXTRACT)) {
      if (this.buildExtractor(s, sink, workers, main, typeOf(B_EXTRACT))) ore -= cost(B_EXTRACT).ore;
    } else if (this.L.tech && count(B_PROD) >= 1 && blds.some((b) => b.done && BLDS[b.type].role === B_PROD) && count(B_TECH) < 1 && ore >= cost(B_TECH).ore && flux >= cost(B_TECH).flux && !pendingBuild(B_TECH)) {
      if (this.build(s, sink, workers, main, typeOf(B_TECH))) { ore -= cost(B_TECH).ore; flux -= cost(B_TECH).flux; }
    } else if (count(B_PROD) < wantProd && ore >= (this.L.basicOnly ? prodOre : prodOre + 100) && !pendingBuild(B_PROD)) {
      if (this.build(s, sink, workers, main, typeOf(B_PROD))) ore -= prodOre;
    } else if (this.L.expand && mains.length < 2 && s.tick > 20 * 240 && ore >= BLDS[typeOf(B_MAIN)].ore && !pendingBuild(B_MAIN)) {
      const site = this.expansionSite(s, main);
      if (site) {
        const w = this.freeWorker(workers, site[0] * T, site[1] * T);
        if (w) { push(encode.build(w.id, typeOf(B_MAIN), site[0], site[1])); ore -= BLDS[typeOf(B_MAIN)].ore; }
      }
    }
    if (!danger) produce();
    // 6. Army control.
    this.workers = workers;
    this.control(s, sec.ctl, army, blds, main);
    // Priority when actions are scarce: fight, produce, workers, supply, build, then mining.
    return [...sec.ctl, ...sec.prod, ...sec.workers, ...sec.supply, ...sec.build, ...sec.eco];
  }

  pickUnit(s, b, army) {
    const opts = BLDS[b.type].trains;
    const n = (role) => army.filter((u) => UNITS[u.type].role === role).length;
    const r = (s.tick / this.L.every + b.id) % 7;
    if (BLDS[b.type].role === B_TECH) return opts[r < 4 ? 0 : 1];
    if (this.L.basicOnly) return opts[0];
    // Mostly basics, some raiders; keep a few anti-air capable units.
    if (n(BASIC) < 6 || r < 4) return opts[0];
    return opts[1];
  }

  pickOre(s, drop) {
    // The ore node near this base with the fewest gatherers.
    let best = null, bv = Infinity;
    for (const e of s.ents) {
      if (!e.alive || e.kind !== K_ORE) continue;
      const d = Math.hypot(e.x - drop.x, e.y - drop.y);
      if (d > 10 * T) continue;
      let on = 0;
      for (const w of s.ents) if (w.alive && w.kind === K_UNIT && w.owner === this.slot && w.order.t === O_GATHER && w.order.res === e.id) on++;
      const v = on * 1000 + d / T;
      if (v < bv) { bv = v; best = e; }
    }
    if (best) return best;
    // Base mined out: nearest ore anywhere.
    for (const e of s.ents) if (e.alive && e.kind === K_ORE) { const d = Math.hypot(e.x - drop.x, e.y - drop.y); if (d < bv) { bv = d; best = e; } }
    return best;
  }

  freeWorker(workers, x, y) {
    let best = null, bd = Infinity;
    for (const w of workers) {
      if (w.order.t === O_BUILD || w.order.t === O_CONSTRUCT || w.carry > 0 || w.inside) continue;
      if (w.order.t === O_GATHER && this.s.ents[w.order.res]?.kind === K_BLD) continue; // flux workers stay put
      const d = Math.hypot(w.x - x, w.y - y);
      if (d < bd) { bd = d; best = w; }
    }
    return best;
  }

  /** Place building type b near the main base, off the mineral line. */
  build(s, out, workers, main, b) {
    const spot = this.findSpot(s, main, b);
    if (!spot) return false;
    const w = this.freeWorker(workers, spot[0] * T, spot[1] * T);
    if (!w) return false;
    out.push(encode.build(w.id, b, spot[0], spot[1]));
    return true;
  }

  buildExtractor(s, out, workers, main, b) {
    let best = null, bd = Infinity;
    for (const v of s.ents) {
      if (!v.alive || v.kind !== K_VENT || v.amount <= 0 || canPlace(s, this.slot, b, v.tx, v.ty)) continue;
      const d = Math.hypot(v.x - main.x, v.y - main.y);
      if (d < bd && d < 14 * T) { bd = d; best = v; }
    }
    if (!best) return false;
    const w = this.freeWorker(workers, best.x, best.y);
    if (!w) return false;
    out.push(encode.build(w.id, b, best.tx, best.ty));
    return true;
  }

  findSpot(s, main, b) {
    const d = BLDS[b];
    if (techOK(s, this.slot, b)) return null;
    // Away from the ore line: build on the side of the main facing the map centre.
    const cx = s.W / 2, cy = s.H / 2;
    const mx = main.tx + main.w / 2, my = main.ty + main.h / 2;
    const dirx = Math.sign(cx - mx), diry = Math.sign(cy - my);
    const cands = [];
    for (let r = 3; r <= 12; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const tx = Math.round(mx + dx - d.w / 2), ty = Math.round(my + dy - d.h / 2);
      const score = r * 10 - (dx * dirx + dy * diry) * 3;
      cands.push([score, tx, ty]);
    }
    cands.sort((a, b2) => a[0] - b2[0] || a[1] - b2[1] || a[2] - b2[2]);
    for (const [, tx, ty] of cands) {
      if (canPlace(s, this.slot, b, tx, ty)) continue;
      if (!this.roomy(s, tx, ty, d.w, d.h)) continue;
      return [tx, ty];
    }
    return null;
  }

  /** Leave a one-tile walkway around structures, and stay off resource lines. */
  roomy(s, tx, ty, w, h) {
    for (let y = ty - 1; y <= ty + h; y++) for (let x = tx - 1; x <= tx + w; x++) {
      if (x < 0 || y < 0 || x >= s.W || y >= s.H) return false;
      if (s.occ[y * s.W + x] !== -1) return false;
    }
    for (const e of s.ents) {
      if (!e.alive || (e.kind !== K_ORE && e.kind !== K_VENT)) continue;
      if (e.tx + e.w + 2 > tx && e.tx - 2 < tx + w && e.ty + e.h + 2 > ty && e.ty - 2 < ty + h) return false;
    }
    return true;
  }

  expansionSite(s, main) {
    let best = null, bd = Infinity;
    for (const [x, y] of s.sites) {
      if (canPlace(s, this.slot, mainOf(s.players[this.slot].race), x, y)) continue;
      const d = Math.hypot(x * T - main.x, y * T - main.y);
      if (d < bd) { bd = d; best = [x, y]; }
    }
    return best;
  }

  control(s, out, army, blds, main) {
    if (!army.length) return;
    // Defend: enemy units near any of our buildings.
    let threat = null;
    for (const e of s.ents) {
      if (!e.alive || e.kind !== K_UNIT || e.owner < 0 || e.team === s.players[this.slot].team) continue;
      if (blds.some((b) => Math.abs(b.x - e.x) < 12 * T && Math.abs(b.y - e.y) < 12 * T)) { threat = e; break; }
    }
    const supply = army.reduce((n, u) => n + UNITS[u.type].supply, 0);
    const idle = army.filter((u) => u.order.t === O_IDLE);
    if (threat && !this.attacking) {
      // Outnumbered: gather at the main and fight there (workers, Hall gun) instead of
      // trickling out to meet the enemy.
      let foes = 0;
      for (const e of s.ents) if (e.alive && e.kind === K_UNIT && e.owner >= 0 && e.team !== s.players[this.slot].team && UNITS[e.type].role !== WORKER && Math.hypot(e.x - threat.x, e.y - threat.y) < 10 * T) foes += UNITS[e.type].supply;
      const outnumbered = foes > supply;
      const atHome = Math.hypot(threat.x - main.x, threat.y - main.y) < 9 * T;
      const [gx, gy] = outnumbered && !atHome ? [main.x, main.y] : [threat.x, threat.y];
      const ids = army.filter((u) => u.order.t !== O_ATTACK && (u.order.t === O_IDLE || Math.hypot(u.order.x - gx, u.order.y - gy) > 3 * T)).map((u) => u.id);
      if (ids.length) out.push(encode.amove(ids, gx, gy));
      // Enemy in the base and we are outnumbered: pull the miners too (they go back to mining
      // once idle again).
      if (outnumbered && atHome) {
        const pull = this.workers.filter((w) => w.order.t === O_GATHER && !w.inside && w.carry === 0).map((w) => w.id);
        if (pull.length) out.push(encode.amove(pull, threat.x, threat.y));
      }
      return;
    }
    if (!this.attacking && supply >= this.wave) {
      this.attacking = true;
      this.lastAttack = s.tick;
      this.wave += this.L.waveGrow;
    }
    if (this.attacking) {
      if (!this.L.reinforce && supply < Math.max(4, this.wave * 0.3)) { this.attacking = false; return; }
      const target = this.enemyTarget(s);
      if (!target) return;
      // Retarget idle units every few thinks (units stopping to fight read as idle for a moment),
      // and refresh the whole wave occasionally as the target moves.
      const n = Math.floor(s.tick / this.L.every);
      const ids = n % 10 === 0 ? army.filter((u) => u.order.t === O_IDLE || u.order.t === O_AMOVE).map((u) => u.id)
        : n % 3 === 0 ? idle.map((u) => u.id) : [];
      if (ids.length) out.push(encode.amove(ids, target[0], target[1]));
      return;
    }
    // Rally idle units in front of the main base.
    if (idle.length) {
      const cx = s.W * T / 2, cy = s.H * T / 2;
      const rx = Math.round(main.x + (cx - main.x) * 0.25), ry = Math.round(main.y + (cy - main.y) * 0.25);
      const far = idle.filter((u) => Math.hypot(u.x - rx, u.y - ry) > 4 * T);
      if (far.length) out.push(encode.move(far.map((u) => u.id), rx, ry));
    }
  }

  /** The nearest known enemy structure, or their start location. */
  enemyTarget(s) {
    let best = null, bd = Infinity;
    const me = s.ents.find((e) => e.alive && e.kind === K_BLD && e.owner === this.slot);
    for (const e of s.ents) {
      if (!e.alive || e.kind !== K_BLD || e.owner < 0 || e.team === s.players[this.slot].team) continue;
      const d = me ? Math.hypot(e.x - me.x, e.y - me.y) : 0;
      if (d < bd) { bd = d; best = [e.x, e.y]; }
    }
    return best;
  }
}

function nearestOf(list, u) {
  let best = null, bd = Infinity;
  for (const e of list) { const d = Math.hypot(e.x - u.x, e.y - u.y); if (d < bd) { bd = d; best = e; } }
  return best;
}

void FLYER; void SIEGE; void RAIDER; void K_ORE;
