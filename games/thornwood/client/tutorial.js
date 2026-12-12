// Thornwood tutorial: a guided match. Each step is a tooltip that points at a
// part of the HUD or at a place in the world, and moves on once the player has
// done what it asks (or clicked Next, for steps that only explain; those pause
// the match). Enemy heroes stay in their base (sim `passive`) until the step
// that introduces hero fights. Contextual tips (low health, tower aggro, …)
// pop up once each, during and after the steps.
import { T, HEROES, TEAM_NAMES } from './defs.js';
import { buildMap } from './map.js';
import { K_CREEP, K_TOWER, canLevel } from './sim.js';

/** Hero the tutorial puts you in: ranged, with a simple piercing skill shot. */
export const TUTORIAL_HERO = 1;
const BOOTS = 4;

const dist = (a, x, y) => Math.hypot(a.x / T - x, a.y / T - y);

/** A point along our mid lane, `frac` of the way from our base to theirs (tiles). */
function midLane(team, frac) {
  const map = buildMap(), pts = map.lanes[1].map(([x, y]) => [x / T, y / T]);
  const [cx, cy] = map.cores[team].map((v) => v / T);
  if (Math.hypot(pts[0][0] - cx, pts[0][1] - cy) > Math.hypot(pts[pts.length - 1][0] - cx, pts[pts.length - 1][1] - cy)) pts.reverse();
  const [a, b] = [pts[0], pts[pts.length - 1]];
  return { x: a[0] + (b[0] - a[0]) * frac, z: a[1] + (b[1] - a[1]) * frac };
}

function nearest(s, me, pred) {
  let best = null, bd = Infinity;
  for (const e of s.ents) if (e.alive && pred(e)) { const d = Math.hypot(e.x - me.x, e.y - me.y); if (d < bd) { bd = d; best = e; } }
  return best;
}

/**
 * Step fields: title, text(t) → string, anchor(t) → HUD anchor name, world(t) →
 * {x, z} in tiles, info (pause the match and wait for Next), enter(t), done(t).
 * `t` is the Tutorial (t.s state, t.me hero, t.g game).
 */
const STEPS = [
  {
    title: 'Welcome to Thornwood',
    info: true,
    text: (t) => `Two teams of three heroes fight over three lanes. You are ${HEROES[t.me.type].name}, a ranged marksman on the ${TEAM_NAMES[t.me.team]} side (blue). Destroy the enemy Heartwood, the great crystal in their base, to win.\n\nThe enemy heroes will wait in their base until you have learned the basics.`,
  },
  {
    title: 'Buy your first item',
    text: () => 'You start with 600 gold. Open the shop with B (or the Shop button) and buy Swift Boots for extra speed.\nYou can only buy near your fountain, where you start.',
    anchor: (t) => (t.g.shop ? `item${BOOTS}` : 'shopButton'),
    done: (t) => t.me.items.includes(BOOTS),
    leave: (t) => { t.g.shop = false; },
  },
  {
    title: 'Learn an ability',
    text: () => 'Each level gives you a skill point. Learn Piercing Arrow: click the + above it, or press Ctrl+Q.\nHover over an ability to read what it does.',
    anchor: (t) => (canLevel(t.me, 0) ? 'plus0' : 'ability0'),
    done: (t) => t.me.ab.some((l) => l > 0),
  },
  {
    title: 'Move',
    text: () => 'Right-click the ground to walk. Head to the marker on the middle lane; your hero finds its own way around trees.',
    world: (t) => t.data.goal,
    enter: (t) => { t.data.goal = midLane(t.me.team, 0.2); },
    done: (t) => t.me.alive && dist(t.me, t.data.goal.x, t.data.goal.z) < 2.5,
  },
  {
    title: 'The camera',
    text: () => 'Move the mouse to a screen edge (or use the arrow keys) to look around, scroll to zoom, and drag with the middle button.\nHold Space to jump back to your hero, or press Y to lock the camera on it. Try one of them.',
    done: (t) => t.data.cam,
    enter: (t) => { t.data.cam = false; },
    next: true,
  },
  {
    title: 'Last-hit creeps',
    text: (t) => `Creeps march down every lane every 30 seconds. Gold goes to whoever lands the killing blow: right-click an enemy creep when its health is low (or just keep attacking).\nLast hits: ${t.me.lastHits - t.data.lh0} / 3`,
    world: (t) => { const c = nearest(t.s, t.me, (e) => e.kind === K_CREEP && e.team !== t.me.team); return c ? { x: c.x / T, z: c.y / T, unit: true } : midLane(t.me.team, 0.42); },
    enter: (t) => { t.data.lh0 = t.me.lastHits; },
    done: (t) => t.me.lastHits - t.data.lh0 >= 3,
  },
  {
    title: 'Skill shots',
    text: () => 'Press Q, aim with the mouse (the strip on the ground shows the path) and click. Piercing Arrow flies straight and hits every enemy in its line, so line it up through several creeps.\nEvery hero has a skill shot with its own effect: pulls, knock-backs, sleep…',
    anchor: () => 'ability0',
    done: (t) => t.me.abcd[0] > 0,
  },
  {
    title: 'Towers',
    info: true,
    text: () => 'Five towers guard each lane. They hit hard, and they switch to you if you attack one of their heroes nearby, so let your creeps soak the shots.\nA tower is protected until the one in front of it falls; the Heartwood opens once a base tower is down.',
    world: (t) => { const tw = nearest(t.s, t.me, (e) => e.kind === K_TOWER && e.team !== t.me.team); return tw ? { x: tw.x / T, z: tw.y / T, unit: true } : null; },
  },
  {
    title: 'Levels',
    text: (t) => (t.me.level < 2
      ? 'Stay close when enemy creeps die to earn experience. Reach level 2.'
      : 'You have a skill point. Learn another ability (Ctrl+W, Ctrl+E or the + buttons). Your ultimate, R, unlocks at level 6.'),
    anchor: (t) => { for (let i = 0; i < 4; i++) if (canLevel(t.me, i)) return `plus${i}`; return 'portrait'; },
    done: (t) => t.me.level >= 2 && t.me.points === 0,
  },
  {
    title: 'Enemy heroes',
    info: true,
    enter: (t) => { t.s.passive = []; },
    text: () => 'The enemy heroes are leaving their base! Right-click a hero to attack it; save your skill shot and abilities for heroes.\nKilling a hero pays a big bounty. If you die, you respawn at your fountain after a short wait.',
  },
  {
    title: 'The jungle',
    info: true,
    text: () => 'Neutral camps of spiders, gnomes and capshrooms sit in the forest between the lanes. Clear them for gold and experience.\nThe Moss Dragons by the river are tough, but they give gold to your whole team.',
    world: (t) => {
      const c = buildMap().camps.filter((k) => k.kind !== 'dragon').map((k) => ({ x: k.x / T, z: k.y / T }))
        .sort((a, b) => Math.hypot(a.x - t.me.x / T, a.z - t.me.y / T) - Math.hypot(b.x - t.me.x / T, b.z - t.me.y / T))[0];
      return c || null;
    },
  },
  {
    title: 'Items and healing',
    info: true,
    anchor: () => 'items',
    text: () => 'Your fountain heals you quickly, so walk back when you are low on health or mana.\nYou have four item slots. Combined items (lower half of the shop) are built from basic ones: buy the parts as you go and the shop uses them.',
  },
  {
    title: 'Map and score',
    info: true,
    anchor: () => 'minimap',
    text: () => 'The minimap shows your team and the enemies you can see. Click it to move the camera, or right-click it to walk there.\nHold Tab for the scoreboard, and press Esc for the menu.',
  },
  {
    title: 'You are ready',
    info: true,
    finish: true,
    text: () => 'Push a lane with your allies and destroy the enemy Heartwood. Tips will still pop up when something important happens. Good luck!',
  },
];

/** One-off tips, checked every frame once the guided steps don't need the player's attention. */
const TIPS = [
  { id: 'lowhp', when: (t) => t.me.alive && t.me.hp < t.me.maxhp * 0.3, text: 'Low health! Walk back to your fountain to heal.' },
  { id: 'dead', when: (t) => !t.me.alive, text: 'You were slain. You respawn at your fountain; use the time to shop.' },
  { id: 'tower', when: (t) => t.s.ents.some((e) => e.kind === K_TOWER && e.alive && e.team !== t.me.team && e.tgt === t.me.id), text: 'An enemy tower is shooting you: step back out of its range!' },
  { id: 'rich', when: (t) => t.me.gold >= 1000, text: 'You have over 1000 gold. Visit your fountain and buy an item.' },
  { id: 'ult', when: (t) => t.me.level >= 6 && !t.me.ab[3], text: 'Level 6: your ultimate is ready to learn (Ctrl+R).' },
  { id: 'mana', when: (t) => t.me.alive && t.me.ab.some((l) => l) && t.me.mana < 40, text: 'Out of mana: it refills slowly over time, and quickly at your fountain.' },
];

export class Tutorial {
  /** @param {any} g the game (local lockstep) @param {() => any} heroOf */
  constructor(g, heroOf) {
    this.g = g;
    this.heroOf = heroOf;
    this.i = -1;
    this.data = {};
    this.seen = new Set();
    this.tip = null;     // {text, t0}
    this.done = false;
    this.rect = null;    // panel rectangle (blocks world clicks)
    this.go(0);
  }
  get s() { return this.g.sess.state; }
  get me() { return this.heroOf(this.g); }
  get step() { return STEPS[this.i]; }

  go(i) {
    if (this.step && this.step.leave) this.step.leave(this);
    this.i = i;
    const st = this.step;
    if (!st) { this.done = true; this.g.sess.paused = false; return; }
    if (st.enter) st.enter(this);
    this.g.sess.paused = !!st.info;
    this.t0 = performance.now();
  }
  next() { this.go(this.i + 1); }
  skip() { this.s.passive = []; this.go(STEPS.length); }

  /** Per frame: check the step's goal and the contextual tips. `keys` = {space, y} pressed this frame. */
  update(now, keys) {
    const me = this.me;
    if (!me) return;
    const st = this.step;
    if (keys.space || keys.y || keys.pan) this.data.cam = true;
    if (st && st.done && st.done(this)) this.next();
    // Tips wait while a step that pauses the match is up.
    if (st && st.info) return;
    if (this.tip && now - this.tip.t0 > 6) this.tip = null;
    if (!this.tip) for (const tp of TIPS) {
      if (this.seen.has(tp.id) || !tp.when(this)) continue;
      this.seen.add(tp.id);
      this.tip = { text: tp.text, t0: now };
      break;
    }
  }

  /** World markers for the scene: [{x, z}] in tiles. */
  marks() {
    const st = this.step;
    if (!st || !st.world || !this.me) return [];
    const w = st.world(this);
    return w ? [w] : [];
  }

  /**
   * Draw the tooltip.
   * @param {any} b Batch2D @param {{x:number,y:number,pressed:(k:string)=>boolean}} ptr
   * @param {Record<string, {x:number,y:number,w:number,h:number}>} anchors HUD rectangles by name
   * @param {(x:number, y:number, z:number) => number[]} toScreen world (tiles) → screen
   */
  draw(b, width, height, now, ptr, anchors, toScreen) {
    this.rect = null;
    const st = this.step, me = this.me;
    const pulse = 0.5 + 0.5 * Math.sin(now * 5);
    if (this.tip) {
      const k = Math.min(1, (6 - (now - this.tip.t0)) * 2);
      const w = Math.min(520, b.measureText(this.tip.text, { size: 14, weight: 700 }).width + 64), x = width / 2 - w / 2, y = 186;
      b.rect(x, y, w, 36, `rgba(40,32,8,${0.92 * k})`, 18);
      b.rectOutline(x, y, w, 36, `rgba(255,210,63,${0.8 * k})`, 1.5, 18);
      b.circle(x + 20, y + 18, 9, `rgba(255,210,63,${k})`);
      b.text('!', x + 20, y + 9, { size: 14, weight: 900, align: 'center', color: '#2a2108' });
      b.text(this.tip.text, x + 38, y + 9, { size: 14, weight: 700, color: `rgba(255,240,200,${k})` });
    }
    if (!st || !me) return;
    // Where the tooltip points.
    const name = st.anchor ? st.anchor(this) : null;
    const a = name ? anchors[name] : null;
    const w3 = st.world ? st.world(this) : null;
    let target = null;
    if (a) target = { x: a.x + a.w / 2, y: a.y, rect: a };
    else if (w3) { const [sx, sy] = toScreen(w3.x, w3.unit ? 1.4 : 0.3, w3.z); target = { x: sx, y: sy, world: true }; }
    // Panel.
    const W = 380, pad = 16;
    const text = st.text(this);
    const th = b.measureText(text, { size: 14, maxWidth: W - pad * 2, lineHeight: 1.35 }).height;
    const btnH = st.info || st.next ? 34 : 0;
    const H = pad + 18 + 26 + th + 14 + btnH + (btnH ? 10 : 0) + pad - 6;
    let x, y;
    if (a && name.startsWith('item') && anchors.shop) { x = anchors.shop.x - W - 24; y = Math.max(70, a.y - 20); }
    else if (a) { x = Math.max(10, Math.min(width - W - 10, a.x + a.w / 2 - W / 2)); y = a.y - H - 40; if (y < 56) y = Math.min(height - H - 10, a.y + a.h + 40); }
    else if (w3) { x = width - W - 16; y = 70; }
    else { x = width / 2 - W / 2; y = Math.max(70, height * 0.22); }
    if (st.info && !a && !w3) b.rect(0, 0, width, height, '#00000055');
    b.rect(x - 2, y + 4, W + 4, H + 4, '#00000066', 12);
    b.rect(x, y, W, H, '#0b150df7', 10);
    b.rectOutline(x, y, W, H, `rgba(255,210,63,${0.55 + 0.3 * pulse})`, 2, 10);
    this.rect = { x, y, w: W, h: H };
    b.text(`TUTORIAL · ${this.i + 1} / ${STEPS.length}`, x + pad, y + pad - 2, { size: 11, weight: 800, color: '#9fd06f' });
    // Skip link.
    const skipW = 92, skipX = x + W - pad - skipW, skipY = y + pad - 4;
    const overSkip = ptr.x >= skipX && ptr.x < skipX + skipW && ptr.y >= skipY && ptr.y < skipY + 18;
    if (!st.finish) b.text('Skip tutorial', skipX + skipW, skipY + 2, { size: 11, align: 'right', color: overSkip ? '#ffffff' : '#8a9a80' });
    b.text(st.title, x + pad, y + pad + 16, { size: 19, weight: 800, color: '#ffd23f' });
    b.text(text, x + pad, y + pad + 44, { size: 14, maxWidth: W - pad * 2, lineHeight: 1.35, color: '#e2ecd6' });
    let clicked = null;
    if (btnH) {
      const bw = st.finish ? 140 : 110, bx = x + W - pad - bw, by = y + H - pad - btnH + 6;
      const over = ptr.x >= bx && ptr.x < bx + bw && ptr.y >= by && ptr.y < by + btnH;
      b.rect(bx, by, bw, btnH, over ? '#4fa560' : '#3f8a4f', 6);
      b.text(st.finish ? 'Start playing' : st.info ? 'Next' : 'Skip step', bx + bw / 2, by + 8, { size: 15, weight: 800, align: 'center', color: '#ffffff' });
      if (over && ptr.pressed('Mouse0')) clicked = 'next';
      if (st.info) b.text('Enter', bx - 10, by + 10, { size: 11, align: 'right', color: '#8a9a80' });
      if (st.info && ptr.pressed('Enter')) clicked = 'next';
    } else b.text('Do it to continue', x + W - pad, y + H - pad - 10, { size: 11, align: 'right', color: '#8a9a80' });
    if (!st.finish && overSkip && ptr.pressed('Mouse0')) clicked = 'skip';
    // Pointer: a highlight around the HUD element, or a marker over the world spot.
    if (target) {
      if (target.rect) {
        const r = target.rect, g = 4 + pulse * 4;
        b.rectOutline(r.x - g, r.y - g, r.w + g * 2, r.h + g * 2, '#ffd23f', 3, 8);
      }
      const onScreen = target.x > 20 && target.y > 20 && target.x < width - 20 && target.y < height - 20;
      if (onScreen && target.rect && x + W < target.rect.x) {
        // Panel sits to the left (shop items): point sideways.
        const r = target.rect;
        arrow(b, x + W, Math.min(y + H - 20, Math.max(y + 20, r.y + r.h / 2)), r.x - 10, r.y + r.h / 2, '#ffd23f');
      } else if (onScreen) {
        const fy = y + H < target.y ? y + H : y, fx = Math.max(x + 20, Math.min(x + W - 20, target.x));
        const ty = target.rect ? (fy < target.y ? target.y - 10 : target.y + target.rect.h + 10) : target.y - 18 - pulse * 8;
        arrow(b, fx, fy, target.x, ty, '#ffd23f');
        if (target.world) b.ring(target.x, target.y + 6, 10 + pulse * 6, '#ffd23f', 2.5);
      } else {
        // Off screen: an arrow at the edge, pointing the way.
        const cx = width / 2, cy = height / 2, dx = target.x - cx, dy = target.y - cy;
        const k = Math.min((width / 2 - 50) / Math.abs(dx || 1e-6), (height / 2 - 70) / Math.abs(dy || 1e-6));
        const ex = cx + dx * k, ey = cy + dy * k, l = Math.hypot(dx, dy) || 1;
        arrow(b, ex - (dx / l) * 50, ey - (dy / l) * 50, ex, ey, '#ffd23f');
      }
    }
    if (clicked === 'next') this.next();
    if (clicked === 'skip') this.skip();
  }
}

function arrow(b, x0, y0, x1, y1, color) {
  const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1, ux = dx / l, uy = dy / l;
  b.line(x0, y0, x1, y1, color, 3);
  const s = 12;
  b.line(x1, y1, x1 - ux * s - uy * s * 0.6, y1 - uy * s + ux * s * 0.6, color, 3);
  b.line(x1, y1, x1 - ux * s + uy * s * 0.6, y1 - uy * s - ux * s * 0.6, color, 3);
}

export const TUTORIAL_STEPS = STEPS.length;
