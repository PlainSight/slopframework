// Chiptune sequencer: note names and pattern parsing (playback needs WebAudio).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteFreq, parsePattern } from '../src/audio/chiptune.js';

test('chiptune: note frequencies', () => {
  assert.equal(noteFreq('A4'), 440);
  assert.ok(Math.abs(noteFreq('C4') - 261.63) < 0.01);
  assert.equal(noteFreq('C#5'), noteFreq('Db5'));
  assert.ok(Math.abs(noteFreq('A5') / noteFreq('A4') - 2) < 1e-9);
  assert.throws(() => noteFreq('H2'));
});

test('chiptune: patterns — holds, rests and bar lines', () => {
  const p = parsePattern('C4 - - . | E4 G4 - .');
  assert.equal(p.length, 8);
  assert.deepEqual(p.notes, [{ at: 0, len: 3, v: 'C4' }, { at: 4, len: 1, v: 'E4' }, { at: 5, len: 2, v: 'G4' }]);
  assert.deepEqual(parsePattern('k . h s').notes.map((n) => n.v), ['k', 'h', 's']);
});
