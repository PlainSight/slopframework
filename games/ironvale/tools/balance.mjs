// Ironvale balance runner: CPU vs CPU series with an equal action budget.
//
//   node games/ironvale/tools/balance.mjs [--strategy rush] [--vs rush|standard]
//        [--games 20] [--apm 120] [--level hard] [--max 20] [--cross]
//
// --cross skips the mirror matchups.
//
// Every seed is played twice with the seats swapped, so map position can't
// favour a race. Prints wins per race, game length, measured APM and a few
// economy/army numbers per race and matchup (mirrors included as a baseline).
import { init, step } from '../client/sim.js';
import { CPU } from '../client/ai.js';
import { UNITS, RACES } from '../client/defs.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]] : a), []));
const games = +(args.games || 20), apm = +(args.apm || 120), level = args.level || 'hard', maxMin = +(args.max || 20);
const strat = args.strategy || 'rush', vs = args.vs || strat;

function play(seed, races, strategies) {
  const s = init({ seed, races }, [{}, {}]);
  const cpus = [0, 1].map((i) => new CPU(i, level, { strategy: strategies[i], apm }));
  let pend = [], contact = -1;
  const made = [{}, {}];
  while (!s.over && s.tick < 1200 * maxMin) {
    for (const c of cpus) for (const d of c.think(s)) pend.push({ slot: c.slot, data: d });
    step(s, s.tick % 2 === 0 ? pend.splice(0) : []);
    for (const ev of s.events) {
      if (ev.k === 'shot' && contact < 0) { const a = s.ents[ev.a]; if (a && UNITS[a.type].role !== 0) contact = s.tick; }
      if (ev.k === 'trained') made[ev.owner][UNITS[ev.type].name] = (made[ev.owner][UNITS[ev.type].name] || 0) + 1;
    }
  }
  return {
    winner: s.over ? s.winner : -1, min: s.tick / 1200, contact: contact / 1200,
    apm: cpus.map((c) => c.measuredAPM(s)), dropped: cpus.map((c) => c.dropped),
    players: s.players.map((P) => ({ mined: P.mined, killed: P.killed, lost: P.lost })), made,
  };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const fmt = (x, d = 1) => x.toFixed(d);

function series(raceA, raceB, label) {
  const rows = [];
  for (let g = 0; g < games; g++) {
    const seed = 1000 + g * 7919;
    // Seat swap: A in slot 0, then A in slot 1.
    for (const swap of [false, true]) {
      const races = swap ? [raceB, raceA] : [raceA, raceB];
      const strategies = swap ? [vs, strat] : [strat, vs];
      const r = play(seed, races, strategies);
      const a = swap ? 1 : 0, b = 1 - a;
      rows.push({ ...r, aWon: r.winner === a, bWon: r.winner === b, A: { apm: r.apm[a], ...r.players[a], made: r.made[a] }, B: { apm: r.apm[b], ...r.players[b], made: r.made[b] } });
    }
  }
  const n = rows.length;
  const aw = rows.filter((r) => r.aWon).length, bw = rows.filter((r) => r.bWon).length;
  const nameA = `${RACES[raceA].name}(${strat})`, nameB = `${RACES[raceB].name}(${vs})`;
  const units = (side) => {
    const tot = {};
    for (const r of rows) for (const [k, v] of Object.entries(r[side].made)) tot[k] = (tot[k] || 0) + v;
    return Object.entries(tot).map(([k, v]) => `${k} ${fmt(v / n)}`).join(', ');
  };
  console.log(`\n== ${label}: ${nameA} vs ${nameB} — ${n} games`);
  console.log(`  wins: ${nameA} ${aw} (${fmt((100 * aw) / n, 0)}%)  ${nameB} ${bw} (${fmt((100 * bw) / n, 0)}%)  unfinished ${n - aw - bw}`);
  console.log(`  length ${fmt(mean(rows.map((r) => r.min)))} min, first army contact ${fmt(mean(rows.filter((r) => r.contact >= 0).map((r) => r.contact)), 2)} min`);
  for (const [side, nm] of [['A', nameA], ['B', nameB]]) {
    console.log(`  ${nm.padEnd(18)} APM ${fmt(mean(rows.map((r) => r[side].apm)), 0).padStart(4)}  mined ${fmt(mean(rows.map((r) => r[side].mined)), 0).padStart(5)}  killed ${fmt(mean(rows.map((r) => r[side].killed)), 0).padStart(3)}  lost ${fmt(mean(rows.map((r) => r[side].lost)), 0).padStart(3)}  built: ${units(side)}`);
  }
  return { aw, bw, n };
}

console.log(`Ironvale balance: ${strat} vs ${vs}, level ${level}, APM budget ${apm}, ${games} seeds × 2 seats`);
const t0 = Date.now();
if (!args.cross) {
  series(0, 0, 'mirror');
  series(1, 1, 'mirror');
}
series(0, 1, 'cross');
if (strat !== vs) series(1, 0, 'cross');
console.log(`\n(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
