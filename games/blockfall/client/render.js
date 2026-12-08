// 2D board rendering for Blockfall (own board, opponents, previews, effects).
import { SHAPES, W, H, HIDDEN, ghostY, incomingTotal } from './sim.js';
import { shade, alpha, rgba } from '../lib/slop/index.js';

/** Original palette (index = piece type, 8 = garbage). */
export const COLORS = ['#000000', '#ff4fd8', '#ffe14f', '#4fffb0', '#7d6bff', '#ff7a3d', '#3dc2ff', '#c6ff4f', '#5b6275'];

/**
 * Normalised view of a board from either the local sim or a spectator snapshot.
 * @typedef {{cells: Uint8Array, type: number, rot: number, x: number, y: number, ghost: number, hold: number,
 *   queue: number[], incoming: number, alive: boolean, place: number, lines: number, score: number,
 *   level: number, combo: number, sent: number}} BoardView
 */

/** @returns {BoardView} */
export function viewOfSim(b) {
  return {
    cells: b.cells, type: b.type, rot: b.rot, x: b.x, y: b.y, ghost: b.alive ? ghostY(b) : b.y, hold: b.hold,
    queue: b.queue, incoming: incomingTotal(b), alive: b.alive, place: b.place, lines: b.lines,
    score: b.score, level: b.level, combo: b.combo, sent: b.sent,
  };
}

/** @returns {BoardView} */
export function viewOfSnapshot(p) {
  return {
    cells: p.cells, type: p.type, rot: p.rot, x: p.x, y: p.y, ghost: p.ghost, hold: p.hold, queue: p.queue,
    incoming: p.incomingTotal, alive: p.alive, place: p.place, lines: p.lines, score: p.score, level: p.level,
    combo: p.combo, sent: p.sent,
  };
}

/** Draw one block cell with bevel highlights. */
export function drawCell(batch, x, y, s, type, a = 1) {
  const c = COLORS[type];
  const r = Math.max(1, s * 0.18);
  batch.rect(x + 1, y + 1, s - 2, s - 2, alpha(shade(c, 0.55), a), r);
  batch.gradientRect(x + 2, y + 2, s - 4, s - 4, alpha(shade(c, 1.15), a), alpha(c, a), r * 0.8);
  if (s >= 10) batch.rect(x + s * 0.22, y + s * 0.18, s * 0.56, Math.max(1, s * 0.12), alpha('#ffffff', 0.35 * a), s * 0.06);
}

/** Draw a piece shape (for hold / next previews) centred in a box. */
export function drawPreview(batch, type, cx, cy, s, a = 1) {
  if (!type) return;
  const sh = SHAPES[type][0];
  let minX = 9, maxX = -9, minY = 9, maxY = -9;
  for (let i = 0; i < 4; i++) {
    minX = Math.min(minX, sh[i * 2]); maxX = Math.max(maxX, sh[i * 2]);
    minY = Math.min(minY, sh[i * 2 + 1]); maxY = Math.max(maxY, sh[i * 2 + 1]);
  }
  const ox = cx - ((maxX - minX + 1) * s) / 2, oy = cy - ((maxY - minY + 1) * s) / 2;
  for (let i = 0; i < 4; i++) drawCell(batch, ox + (sh[i * 2] - minX) * s, oy + (sh[i * 2 + 1] - minY) * s, s, type, a);
}

/**
 * Draw a full board.
 * @param {import('../lib/slop/index.js').Batch2D} batch
 * @param {BoardView} v
 * @param {number} x left of the playfield
 * @param {number} y top of the visible playfield
 * @param {number} s cell size
 * @param {{name?: string, side?: boolean, flash?: number, shake?: number, theme: any, label?: string, highlight?: boolean}} o
 */
export function drawBoard(batch, v, x, y, s, o) {
  const t = o.theme, C = t.colors;
  const bw = W * s, bh = (H - HIDDEN) * s;
  const shakeX = o.shake ? (Math.random() - 0.5) * o.shake : 0;
  batch.push().translate(shakeX, 0);
  // Danger = how high the stack is.
  let top = H;
  for (let i = 0; i < v.cells.length; i++) if (v.cells[i]) { top = Math.floor(i / W); break; }
  const danger = Math.max(0, Math.min(1, (HIDDEN + 8 - top) / 8));
  const frame = danger > 0 ? rgba([1, 0.25 + 0.4 * (1 - danger), 0.3, 0.5 + 0.5 * danger]) : (o.highlight ? C.accent : '#ffffff30');

  batch.rect(x - 6, y - 6, bw + 12, bh + 12, '#05060bdd', 10);
  batch.rectOutline(x - 6, y - 6, bw + 12, bh + 12, frame, o.highlight ? 2 : 1.5, 10);
  // Grid.
  for (let i = 1; i < W; i++) batch.rect(x + i * s, y, 1, bh, '#ffffff08');
  for (let j = 1; j < H - HIDDEN; j++) batch.rect(x, y + j * s, bw, 1, '#ffffff08');

  batch.pushClip(x, y - s * 2, bw, bh + s * 2);
  for (let row = HIDDEN - 2; row < H; row++) {
    for (let col = 0; col < W; col++) {
      const c = v.cells[row * W + col];
      if (c) drawCell(batch, x + col * s, y + (row - HIDDEN) * s, s, c, v.alive ? 1 : 0.35);
    }
  }
  if (v.alive && v.type) {
    const sh = SHAPES[v.type][v.rot];
    if (!o.side) {
      for (let i = 0; i < 4; i++) {
        const gx = x + (v.x + sh[i * 2]) * s, gy = y + (v.ghost + sh[i * 2 + 1] - HIDDEN) * s;
        batch.rectOutline(gx + 2, gy + 2, s - 4, s - 4, alpha(COLORS[v.type], 0.55), 2, s * 0.18);
      }
    }
    for (let i = 0; i < 4; i++) drawCell(batch, x + (v.x + sh[i * 2]) * s, y + (v.y + sh[i * 2 + 1] - HIDDEN) * s, s, v.type);
  }
  batch.popClip();

  if (o.flash) batch.rect(x, y, bw, bh, alpha('#ffffff', o.flash * 0.25), 4);

  // Incoming garbage meter.
  if (v.incoming > 0) {
    const mh = Math.min(bh, v.incoming * s);
    batch.rect(x - 14, y + bh - mh, 6, mh, '#ff4060', 3);
  }

  if (!o.side) {
    // Hold (left) and next queue (right).
    const ps = s * 0.62;
    const txt = { size: Math.max(11, s * 0.5), font: t.font, weight: 700, color: C.dim };
    batch.text('HOLD', x - 20 - ps * 2.2, y, { ...txt, align: 'center' });
    batch.rect(x - 20 - ps * 4.4, y + s * 0.8, ps * 4.4, ps * 3.2, '#05060bcc', 8);
    drawPreview(batch, v.hold, x - 20 - ps * 2.2, y + s * 0.8 + ps * 1.6, ps);
    batch.text('NEXT', x + bw + 20 + ps * 2.2, y, { ...txt, align: 'center' });
    batch.rect(x + bw + 20, y + s * 0.8, ps * 4.4, ps * 3.1 * 5, '#05060bcc', 8);
    for (let i = 0; i < 5; i++) drawPreview(batch, v.queue[i], x + bw + 20 + ps * 2.2, y + s * 0.8 + ps * (1.55 + i * 3.1), i === 0 ? ps : ps * 0.8, i === 0 ? 1 : 0.8);
    const stat = { size: Math.max(12, s * 0.55), font: t.font, weight: 600, color: C.text };
    const sx = x - 20 - ps * 4.4, sy = y + s * 0.8 + ps * 3.2 + 24;
    batch.text(`LINES  ${v.lines}`, sx, sy, stat);
    batch.text(`LEVEL  ${v.level}`, sx, sy + stat.size * 1.5, stat);
    batch.text(`SCORE`, sx, sy + stat.size * 3, { ...stat, color: C.dim });
    batch.text(String(v.score), sx, sy + stat.size * 4.3, { ...stat, size: stat.size * 1.2 });
    if (v.sent) batch.text(`SENT  ${v.sent}`, sx, sy + stat.size * 6, stat);
  }

  if (o.name) {
    batch.text(o.name, x + bw / 2, y + bh + 14, { size: o.side ? 13 : 16, font: t.font, weight: 700, align: 'center', color: v.alive ? C.text : C.dim });
  }
  if (!v.alive) {
    batch.rect(x, y + bh / 2 - s * 1.4, bw, s * 2.8, '#000000aa');
    batch.text(v.place ? `#${v.place}` : 'KO', x + bw / 2, y + bh / 2, { size: s * 1.4, font: t.font, weight: 800, align: 'center', baseline: 'middle', color: v.place === 1 ? '#ffe14f' : '#ffffff' });
  }
  if (o.label) batch.text(o.label, x + bw / 2, y + bh / 2, { size: s * 1.2, font: t.font, weight: 800, align: 'center', baseline: 'middle', color: '#ffffff' });
  batch.pop();
  return danger;
}

/** Simple particle system for celebrations. */
export class Particles {
  constructor() { /** @type {{x:number,y:number,vx:number,vy:number,life:number,max:number,size:number,color:any}[]} */ this.p = []; }
  burst(x, y, w, h, n, color) {
    for (let i = 0; i < n; i++) {
      this.p.push({ x: x + Math.random() * w, y: y + Math.random() * h, vx: (Math.random() - 0.5) * 420, vy: -Math.random() * 420 - 80,
        life: 0, max: 0.6 + Math.random() * 0.7, size: 3 + Math.random() * 5, color });
    }
  }
  update(dt) {
    for (const q of this.p) { q.life += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 900 * dt; q.vx *= 0.98; }
    this.p = this.p.filter((q) => q.life < q.max);
  }
  draw(batch) {
    batch.setBlend('add');
    for (const q of this.p) {
      const k = 1 - q.life / q.max;
      batch.glow(q.x, q.y, q.size * 3, alpha(q.color, 0.5 * k));
      batch.circle(q.x, q.y, q.size * k, alpha('#ffffff', k));
    }
    batch.setBlend('alpha');
  }
}

/** Floating text popups ("QUAD!", "COMBO x3"). */
export class Popups {
  constructor() { /** @type {{text: string, x: number, y: number, life: number, color: string, size: number}[]} */ this.p = []; }
  add(text, x, y, color = '#ffffff', size = 28) { this.p.push({ text, x, y, life: 0, color, size }); }
  update(dt) { for (const q of this.p) q.life += dt; this.p = this.p.filter((q) => q.life < 1.4); }
  draw(batch, theme) {
    for (const q of this.p) {
      const k = q.life / 1.4;
      const sc = 1 + Math.max(0, 0.3 - q.life) * 2;
      batch.text(q.text, q.x, q.y - k * 50, { size: q.size * sc, font: theme.font, weight: 800, align: 'center', baseline: 'middle', color: q.color, alpha: 1 - k * k });
    }
  }
}
