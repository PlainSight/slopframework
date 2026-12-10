// Export Ironvale unit spritesheets as PNG for inspection.
//
//   node games/ironvale/tools/sprites.mjs [outDir] [--scale 4]
//
// Writes one sheet per team colour (rows: unit × facing; columns: idle, walk,
// attack frames) on a checkered backdrop, scaled up with nearest neighbour.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { paintSheet } from '../client/sprites.js';
import { SLOT_COLORS } from '../client/defs.js';

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--')) || 'sprites-out';
const scale = +(args[args.indexOf('--scale') + 1] || 4) || 4;

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function png(w, h, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync(out, { recursive: true });
SLOT_COLORS.forEach((col, i) => {
  const s = paintSheet(col);
  const W = s.width * scale, H = s.height * scale;
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const si = (((y / scale) | 0) * s.width + ((x / scale) | 0)) * 4, di = (y * W + x) * 4;
      const a = s.data[si + 3] / 255, bg = ((x >> 4) + (y >> 4)) & 1 ? 70 : 84;
      for (let k = 0; k < 3; k++) img[di + k] = s.data[si + k] * a + bg * (1 - a);
      img[di + 3] = 255;
    }
  }
  const file = `${out}/ironvale-units-p${i + 1}.png`;
  writeFileSync(file, png(W, H, img));
  console.log(file, `${s.width}x${s.height} → ${W}x${H}`);
});
