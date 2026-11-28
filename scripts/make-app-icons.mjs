/*
 * Renders the installable app icons from the same mark as /favicon.svg.
 *
 * The mark is a kiln cross-section: an ink chamber, the ash shelf, the cobalt
 * fire, drawn on the 32px grid favicon.svg uses. Rasterizing it here (no
 * browser, no image dependency) keeps the icons identical to the SVG, and the
 * maskable variant keeps its content inside Android's safe zone.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";

const INK = [0x14, 0x15, 0x18];
const ASH = [0xf8, 0xf8, 0xf4];
const GLAZE = [0x25, 0x47, 0xff];
const OUT = "public/icons";

/** Shapes on the 32px grid, as [x, y, w, h, radius, colour]. */
const MARKS = [
  [7, 21, 18, 3, 1, ASH],
  [7, 7, 7, 7, 1, GLAZE],
];

function inRoundRect(x, y, [rx, ry, w, h, r]) {
  if (x < rx || y < ry || x > rx + w || y > ry + h) return false;
  const left = rx + r;
  const right = rx + w - r;
  const top = ry + r;
  const bottom = ry + h - r;
  const corner = (cx, cy) => Math.hypot(x - cx, y - cy) <= r;
  if (x < left && y < top) return corner(left, top);
  if (x > right && y < top) return corner(right, top);
  if (x < left && y > bottom) return corner(left, bottom);
  if (x > right && y > bottom) return corner(right, bottom);
  return true;
}

/** Pixel colour at a point in the 32-unit grid, or null for the ink ground. */
function sample(x, y) {
  for (const shape of MARKS) if (inRoundRect(x, y, shape)) return shape[5];
  return null;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Draws the mark centred on the ink ground, scaled to `scale` of the grid. */
function render(size, scale) {
  const offset = 16 - 16 * scale;
  const shapes = MARKS.map(([x, y, w, h, r, colour]) => [
    offset + x * scale,
    offset + y * scale,
    w * scale,
    h * scale,
    r * scale,
    colour,
  ]);
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 4; // 4x4 supersampling for clean edges at every size
  const unit = 32 / size;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = (px + (sx + 0.5) / samples) * unit;
          const y = (py + (sy + 0.5) / samples) * unit;
          let colour = null;
          for (const shape of shapes) {
            if (inRoundRect(x, y, shape)) colour = shape[5];
          }
          const [cr, cg, cb] = colour || INK;
          r += cr;
          g += cg;
          b += cb;
        }
      }
      const count = samples * samples;
      const index = (py * size + px) * 4;
      rgba[index] = Math.round(r / count);
      rgba[index + 1] = Math.round(g / count);
      rgba[index + 2] = Math.round(b / count);
      rgba[index + 3] = 255;
    }
  }
  return png(size, rgba);
}

const targets = [
  { file: "icon-192.png", size: 192, scale: 0.78 },
  { file: "icon-512.png", size: 512, scale: 0.78 },
  { file: "apple-touch-icon-180.png", size: 180, scale: 0.78 },
  // Android masks maskable icons to a circle: keep the mark in the middle 60%.
  { file: "icon-maskable-512.png", size: 512, scale: 0.5 },
];

await mkdir(OUT, { recursive: true });
for (const target of targets) {
  await writeFile(`${OUT}/${target.file}`, render(target.size, target.scale));
  console.log(`${OUT}/${target.file} ${target.size}x${target.size}`);
}
