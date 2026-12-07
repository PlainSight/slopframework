import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newMatch, step, hash, clone } from '../../games/blockfall/client/sim.js';

const vectors = JSON.parse(readFileSync(new URL('../../games/blockfall/sim/testdata/vectors.json', import.meta.url), 'utf8'));

for (const v of vectors) {
  test(`JS sim matches Go vector: ${v.name}`, () => {
    const m = newMatch(v.players, v.seed);
    v.inputs.forEach((row, f) => {
      step(m, row);
      const h = hash(m);
      if (h !== v.hashes[f]) assert.fail(`hash mismatch at frame ${f}: js=${h} go=${v.hashes[f]}`);
    });
    assert.equal(m.frame, v.final.frame);
    assert.equal(m.over, v.final.over);
    assert.equal(m.winner, v.final.winner);
    assert.deepEqual(m.players.map((p) => p.lines), v.final.lines);
    assert.deepEqual(m.players.map((p) => p.sent), v.final.sent);
  });
}

test('clone is deep', () => {
  const v = vectors[1];
  const a = newMatch(v.players, v.seed);
  for (let f = 0; f < 600; f++) step(a, v.inputs[f]);
  const b = clone(a);
  for (let f = 600; f < 900; f++) step(a, v.inputs[f]);
  const c = clone(b);
  for (let f = 600; f < 900; f++) step(b, v.inputs[f]);
  assert.equal(hash(a), hash(b));
  assert.notEqual(hash(c), hash(b));
});
