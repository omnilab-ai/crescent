// Generates the Project Crescent icon set from the app mark (pure Node, no image
// deps). The mark is the same one in web/src/components/BrandMark.tsx and
// web/public/favicon.svg: a night-navy rounded tile carrying an ice-white
// crescent glyph, glyph edge = 15/26 of the tile, tile radius = 9/26.
//
//   pwa-192x192.png, pwa-512x512.png   transparent outside the tile (any-purpose)
//   pwa-512x512-maskable.png           full-bleed #0b1a2b, tile inside the 40%
//                                      safe radius so Android's mask never clips it
//   apple-touch-icon.png               180x180, opaque navy, tile a touch larger
//                                      (iOS applies its own squircle)
//
// Run with:  node scripts/gen-icons.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, crc32 } from "node:zlib";

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
mkdirSync(outDir, { recursive: true });

// --- the mark, as values (kept in step with BrandMark.tsx / favicon.svg) -----
const TILE_FROM = [11, 26, 43]; // #0b1a2b  linear-gradient(160deg, …)
const TILE_TO = [22, 50, 76]; // #16324c
const GLYPH_INK = [220, 234, 255]; // #dceaff
const GLYPH_RATIO = 15 / 26; // glyph edge ÷ tile edge
const RADIUS_RATIO = 9 / 26; // tile corner radius ÷ tile edge
const BACKDROP = [11, 26, 43, 255]; // #0b1a2b, the tile's dark half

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

/** Coverage of a rounded square centred in a tile of edge `tile`, radius `r`. */
function insideRoundedSquare(px, py, tile, radius) {
  const half = tile / 2;
  const dx = Math.abs(px) - (half - radius);
  const dy = Math.abs(py) - (half - radius);
  if (dx <= 0 || dy <= 0) return Math.abs(px) <= half && Math.abs(py) <= half;
  return dx * dx + dy * dy <= radius * radius;
}

/**
 * The crescent: a disc of radius r centred on the tile, with an offset disc of
 * radius 0.88r bitten out of its upper-right — the two-arc construction the SVG
 * path in BrandMark.tsx draws.
 *
 * The bite leaves the visible ink 1.3% left of the tile centre, so the glyph is
 * nudged back to sit optically centred (measured on the rendered 192px icon).
 */
const GLYPH_NUDGE = 0.014;

function insideCrescent(px, py, glyph) {
  const r = glyph / 2;
  const biteR = r * 0.88;
  const bx = r * 0.48;
  const by = -r * 0.4;
  const x = px - glyph * GLYPH_NUDGE;
  const inDisc = x * x + py * py <= r * r;
  const inBite = (x - bx) * (x - bx) + (py - by) * (py - by) <= biteR * biteR;
  return inDisc && !inBite;
}

/**
 * @param size      canvas edge in px
 * @param tileFrac  tile edge as a fraction of the canvas
 * @param backdrop  false → transparent outside the tile ("any-purpose" icon)
 */
function drawMark(size, { tileFrac, backdrop }) {
  const SS = 4; // supersampling for antialiasing
  const S = size * SS;
  const tile = S * tileFrac;
  const radius = tile * RADIUS_RATIO;
  const glyph = tile * GLYPH_RATIO;

  const big = Buffer.alloc(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      // pixel centre, relative to the canvas centre
      const px = x + 0.5 - S / 2;
      const py = y + 0.5 - S / 2;

      if (!backdrop && !insideRoundedSquare(px, py, tile, radius)) continue;

      // tile face: 160deg navy gradient → t grows to the right and down
      const t = Math.min(1, Math.max(0, (px / tile + 0.5) * 0.55 + (py / tile + 0.5) * 0.45));
      let r = TILE_FROM[0] + (TILE_TO[0] - TILE_FROM[0]) * t;
      let g = TILE_FROM[1] + (TILE_TO[1] - TILE_FROM[1]) * t;
      let b = TILE_FROM[2] + (TILE_TO[2] - TILE_FROM[2]) * t;
      if (!backdrop) {
        // outside the tile the alpha is 0, so keep the face colour for the
        // antialiased edge instead of premultiplying it later
      }

      if (insideCrescent(px, py, glyph)) {
        r = GLYPH_INK[0];
        g = GLYPH_INK[1];
        b = GLYPH_INK[2];
      }

      big[i] = r;
      big[i + 1] = g;
      big[i + 2] = b;
      big[i + 3] = 255;
    }
  }

  // box-downsample: average colour, alpha from coverage vs the backdrop
  const out = Buffer.alloc(size * size * 4);
  const n = SS * SS;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * S + (x * SS + sx)) * 4;
          sr += big[i];
          sg += big[i + 1];
          sb += big[i + 2];
          sa += big[i + 3];
        }
      }
      const alpha = sa / n; // 0 outside the tile, 255 on the face
      const o = (y * size + x) * 4;
      if (backdrop) {
        // opaque canvas: the tile sits on the navy backdrop, so blend it in
        const cover = alpha / 255;
        out[o] = Math.round(sr / n * cover + BACKDROP[0] * (1 - cover));
        out[o + 1] = Math.round(sg / n * cover + BACKDROP[1] * (1 - cover));
        out[o + 2] = Math.round(sb / n * cover + BACKDROP[2] * (1 - cover));
        out[o + 3] = 255;
      } else {
        out[o] = Math.round(sr / n);
        out[o + 1] = Math.round(sg / n);
        out[o + 2] = Math.round(sb / n);
        out[o + 3] = Math.round(alpha);
      }
    }
  }
  return out;
}

const targets = [
  // any-purpose: the tile fills the canvas, exactly like favicon.svg
  ["pwa-192x192.png", 192, { tileFrac: 1, backdrop: false }],
  ["pwa-512x512.png", 512, { tileFrac: 1, backdrop: false }],
  // maskable: tile edge ≤ 0.56 of the canvas keeps its corners inside the 40%
  // safe radius (half-diagonal = 0.56·√2/2 ≈ 0.40)
  ["pwa-512x512-maskable.png", 512, { tileFrac: 0.56, backdrop: true }],
  // iOS masks the square itself, so the tile may sit a little larger
  ["apple-touch-icon.png", 180, { tileFrac: 0.84, backdrop: true }],
];

for (const [name, size, opts] of targets) {
  const file = path.join(outDir, name);
  writeFileSync(file, encodePng(size, drawMark(size, opts)));
  console.log(
    `wrote ${file} (${size}x${size}, tile ${Math.round(opts.tileFrac * 100)}%${opts.backdrop ? ", opaque" : ""})`
  );
}
