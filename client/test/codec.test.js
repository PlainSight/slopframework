import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BinaryWriter, BinaryReader } from '../src/net/codec.js';

test('codec round trip', () => {
  const w = new BinaryWriter(2);
  w.u8(250).i8(-5).u16(65000).i16(-1234).u32(0xdeadbeef).i32(-7).f32(1.5).f64(Math.PI).varu(300).varu(2 ** 40).str('héllo').bool(true);
  const r = new BinaryReader(w.finish());
  assert.equal(r.u8(), 250);
  assert.equal(r.i8(), -5);
  assert.equal(r.u16(), 65000);
  assert.equal(r.i16(), -1234);
  assert.equal(r.u32(), 0xdeadbeef);
  assert.equal(r.i32(), -7);
  assert.equal(r.f32(), 1.5);
  assert.equal(r.f64(), Math.PI);
  assert.equal(r.varu(), 300);
  assert.equal(r.varu(), 2 ** 40);
  assert.equal(r.str(), 'héllo');
  assert.equal(r.bool(), true);
  assert.equal(r.remaining, 0);
  assert.throws(() => r.u8());
});

test('varint matches Go encoding', () => {
  // Go: binary.AppendUvarint(nil, 300) == [0xac, 0x02]
  assert.deepEqual([...new BinaryWriter().varu(300).finish()], [0xac, 0x02]);
});
