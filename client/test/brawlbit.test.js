// Replays the Go-generated Brawlbit vectors through the JS mirror.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newMatch, step, hash, clone } from '../../games/brawlbit/client/sim.js';

const vectors = JSON.parse(readFileSync(new URL('../../games/brawlbit/sim/testdata/vectors.json', import.meta.url), 'utf8'));

for (const v of vectors) {
  test(`brawlbit vector: ${v.name}`, () => {
    const m = newMatch(v.chars[0], v.chars[1]);
    let hi = 0;
    for (let i = 0; i < v.inputs.length; i++) {
      step(m, v.inputs[i]);
      if ((i + 1) % 30 === 0) {
        assert.equal(hash(m), v.hashes[hi], `hash mismatch after frame ${i + 1}`);
        hi++;
      }
    }
    assert.equal(hash(m), v.final);
    assert.equal(m.Winner, v.winner);
    assert.equal(m.Frame, v.frames);
  });
}

test('brawlbit clone is deep', () => {
  const m = newMatch(0, 1);
  const c = clone(m);
  step(c, [2, 1]);
  c.F[0].Hist[0] = 99;
  assert.notEqual(hash(m), hash(c));
  assert.equal(m.F[0].Hist[0], 0);
});
