// Generates the PWA icon set (pure Node — no image deps).
//   pwa-192x192.png, pwa-512x512.png       transparent background
//   pwa-512x512-maskable.png               full-bleed #0a0e1a, moon inside safe zone
//   apple-touch-icon.png                   180x180, opaque background
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, crc32 } from "node:zlib";

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
mkdirSync(outDir, { recursive: true });

const BG = [10, 14, 26, 255]; // #0a0e1a
const MOON = [232, 236, 247, 255]; // #e8ecf7

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function drawCrescent(size, { opaque }) {
  const SS = 4; // supersampling factor for antialiasing
  const S = size * SS;
  const big = Buffer.alloc(S * S * 4);

  const cx = S / 2;
  const cy = S / 2;
  const outerR = S * (opaque ? 0.3 : 0.36);
  const innerR = outerR * 0.88;
  const icx = cx + outerR * 0.48;
  const icy = cy - outerR * 0.4;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      const px = opaque ? BG : [0, 0, 0, 0];
      const dOuter = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const dInner = Math.hypot(x + 0.5 - icx, y + 0.5 - icy);
      const color = dOuter <= outerR && dInner > innerR ? MOON : px;
      big[i] = color[0];
      big[i + 1] = color[1];
      big[i + 2] = color[2];
      big[i + 3] = color[3];
    }
  }

  // box-downsample with correct alpha un-premultiply
  const out = Buffer.alloc(size * size * 4);
  const n = SS * SS;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * S + (x * SS + sx)) * 4;
          const a = big[i + 3];
          sa += a;
          sr += big[i] * a;
          sg += big[i + 1] * a;
          sb += big[i + 2] * a;
        }
      }
      const avgA = sa / n;
      const o = (y * size + x) * 4;
      out[o] = avgA > 0 ? Math.round(sr / n / avgA) : 0;
      out[o + 1] = avgA > 0 ? Math.round(sg / n / avgA) : 0;
      out[o + 2] = avgA > 0 ? Math.round(sb / n / avgA) : 0;
      out[o + 3] = Math.round(avgA);
    }
  }
  return out;
}

const targets = [
  ["pwa-192x192.png", 192, { opaque: false }],
  ["pwa-512x512.png", 512, { opaque: false }],
  ["pwa-512x512-maskable.png", 512, { opaque: true }],
  ["apple-touch-icon.png", 180, { opaque: true }],
];

for (const [name, size, opts] of targets) {
  const file = path.join(outDir, name);
  writeFileSync(file, encodePng(size, drawCrescent(size, opts)));
  console.log(`wrote ${file} (${size}x${size}${opts.opaque ? ", opaque" : ""})`);
}
