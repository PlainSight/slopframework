// Game directory: lists games from games.json with live player counts, and
// hosts the shared account panel. Built with the same library as the games.
import { createApp, identity, AccountWidget, FullscreenPass, alpha } from './lib/slop/index.js';

const app = await createApp({ clearColor: '#07080d' });
const { ui } = app;
const id = identity();
const account = new AccountWidget(id);
/** @type {{name: string, title: string, description: string, players: string, color?: string, status?: any}[]} */
let games = [];
let error = '';
let showAccount = false;

const bg = new FullscreenPass(app.gl, `
in vec2 vUv; out vec4 fragColor; uniform float uTime; uniform vec2 uResolution;
void main() {
  vec2 p = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
  float g = 0.0;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    vec2 c = 0.45 * vec2(sin(uTime * 0.11 * (fi + 1.0) + fi), cos(uTime * 0.07 * (fi + 2.0) + fi * 2.0));
    g += 0.035 / length(p - c);
  }
  vec3 col = vec3(0.02, 0.025, 0.05) + g * vec3(0.25, 0.3, 0.6);
  vec2 grid = abs(fract(p * 12.0) - 0.5);
  col += 0.025 * smoothstep(0.48, 0.5, max(grid.x, grid.y));
  fragColor = vec4(col, 1.0);
}`);

async function load() {
  try {
    const res = await fetch('games.json', { cache: 'no-store' });
    games = (await res.json()).games || [];
    error = '';
    refreshStatus();
  } catch (e) { error = 'Could not load the game list.'; }
}

async function refreshStatus() {
  await Promise.all(games.map(async (g) => {
    try { g.status = await (await fetch(`${g.name}/status`, { cache: 'no-store' })).json(); } catch { g.status = null; }
  }));
}

load();
id.me().catch(() => {});
setInterval(refreshStatus, 10_000);

app.run(({ width, height }) => {
  bg.draw({ uTime: app.time });
  const b = app.batch;
  const top = Math.max(24, height * 0.08);
  // Panels are centred in the space below the header (title + subtitle).
  const below = (top + 90) / 2;
  b.text('Games', width / 2, top, { size: 44, weight: 800, align: 'center', color: '#ffffff' });
  const acc = id.account;
  if (acc) b.text(`Signed in as ${acc.name}${acc.claimed ? '' : ' (guest)'}`, width / 2, top + 58, { size: 15, align: 'center', color: '#9aa3b8' });

  if (showAccount) {
    ui.panel('account', { w: 400, title: 'Account', y: below }, () => {
      account.draw(ui);
      ui.separator();
      if (ui.button('Back') || ui.back()) showAccount = false;
    });
    return;
  }

  ui.panel('games', { w: Math.min(560, width - 24), y: below }, () => {
    if (error) ui.label(error, { color: ui.theme.colors.danger });
    if (!games.length && !error) ui.label('Loading…', { dim: true });
    const b = ui.batch; // draw inside the panel (UI layer)
    for (const g of games) {
      const r = ui.alloc(104);
      const c = g.color || '#4f7cff';
      b.rect(r.x, r.y, 6, r.h, c, 3);
      b.text(g.title || g.name, r.x + 20, r.y + 8, { size: 22, weight: 800, color: '#ffffff' });
      b.text(g.description || '', r.x + 20, r.y + 40, { size: 14, color: '#aab2c5', maxWidth: r.w - 150 });
      const online = g.status ? `${g.status.players} online` : 'offline';
      b.text(`${g.players || ''} players · ${online}`, r.x + 20, r.y + 84, { size: 12, color: alpha(c, 0.9) });
      const btn = { x: r.x + r.w - 110, y: r.y + 32, w: 110, h: 40 };
      const p = app.input.pointer;
      const hover = p.x >= btn.x && p.x < btn.x + btn.w && p.y >= btn.y && p.y < btn.y + btn.h;
      b.rect(btn.x, btn.y, btn.w, btn.h, hover ? alpha(c, 1) : alpha(c, 0.8), 10);
      b.text('Play', btn.x + btn.w / 2, btn.y + btn.h / 2, { size: 16, weight: 700, align: 'center', baseline: 'middle', color: '#ffffff' });
      if (hover && p.released) location.href = `${g.name}/`;
    }
    ui.separator();
    if (ui.button('Account')) showAccount = true;
  });
});
