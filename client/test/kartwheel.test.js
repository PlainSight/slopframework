import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultTrack, grid, stepKart, ITEM } from '../../games/kartwheel/client/sim.js';

const vec = JSON.parse(readFileSync(new URL('../../games/kartwheel/sim/testdata/vectors.json', import.meta.url), 'utf8'));

test('kartwheel JS physics matches Go vectors', () => {
  const t = defaultTrack();
  const k = grid(t, vec.slot);
  let exact = 0;
  vec.steps.forEach((s, i) => {
    if (i % vec.turboEvery === 0) k.Item = ITEM.TURBO;
    stepKart(k, s.in, t, true);
    const got = [k.X, k.Z, k.VX, k.VZ, k.HX, k.HZ, k.Seg, k.Lap];
    for (let j = 0; j < 8; j++) {
      assert.ok(Math.abs(got[j] - s.s[j]) <= 1e-6, `step ${i} field ${j}: ${got[j]} vs ${s.s[j]}`);
    }
    if (got.every((v, j) => v === s.s[j])) exact++;
  });
  assert.equal(exact, vec.steps.length, 'expected bit-exact agreement');
});
