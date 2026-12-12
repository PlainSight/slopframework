import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PixelImage, SpriteAtlas } from '../src/gfx/sprites3d.js';

test('sprites3d: PixelImage shapes, shading and outline', () => {
  const im = new PixelImage(12, 12);
  im.ellipse(6, 6, 4, 4, '#ff0000');
  assert.ok(im.solid(6, 6) && !im.solid(0, 0));
  im.shade('#ff0000', '#ffffff', '#000080');
  assert.equal(im.get(6, 6), 0xff0000ff, 'interior keeps the base colour');
  assert.equal(im.get(6, 2), 0xffffffff, 'top edge is lit');
  assert.equal(im.get(6, 9), 0x000080ff, 'bottom edge is dark');
  im.outline('#101010');
  assert.equal(im.get(6, 1), 0x101010ff, 'outline above the top');
  assert.equal(im.get(0, 0), 0, 'corner stays empty');
  const p = new PixelImage(8, 4).rect(0, 0, 2, 4, '#00ff00').mirror();
  assert.ok(p.solid(7, 0) && p.solid(6, 3) && !p.solid(4, 0));
});

test('sprites3d: SpriteAtlas packs frames with gutters', () => {
  const a = new PixelImage(4, 6).rect(0, 0, 4, 6, '#ff0000');
  const b = new PixelImage(3, 3).rect(0, 0, 3, 3, '#0000ff');
  const at = new SpriteAtlas(null, { a, b }, { width: 16 });
  const fa = at.frames.a, fb = at.frames.b;
  assert.equal(fa.w, 4); assert.equal(fb.h, 3);
  const px = (u, v) => { const i = (Math.floor(v * at.height) * at.width + Math.floor(u * at.width)) * 4; return [at.data[i], at.data[i + 1], at.data[i + 2]]; };
  assert.deepEqual(px(fa.u0, fa.v0), [255, 0, 0]);
  assert.deepEqual(px(fb.u0, fb.v0), [0, 0, 255]);
  // Gutter pixel left of b repeats its edge.
  const i = (Math.floor(fb.v0 * at.height) * at.width + Math.floor(fb.u0 * at.width) - 1) * 4;
  assert.equal(at.data[i + 2], 255);
});
