// Wrap a PNG in an ICO container.
//
// electron-builder would normally convert the icon itself, but that runs through
// the same Windows tools archive this machine cannot unpack, so the build stamps
// the executable with this file instead. Windows accepts a PNG-compressed ICO
// with a single 256-or-smaller image; PNG bytes are used verbatim.

import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const [, , source, destination] = process.argv;
if (!source || !destination) {
  console.error('usage: png-to-ico.mjs <in.png> <out.ico>');
  process.exit(2);
}

const png = readFileSync(source);

// Read the image dimensions from the IHDR chunk.
const width = png.readUInt32BE(16);
const height = png.readUInt32BE(20);
if (width > 256 || height > 256) {
  console.error(`icon must be 256x256 or smaller, got ${width}x${height}`);
  process.exit(1);
}

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(1, 4); // one image

const entry = Buffer.alloc(16);
entry.writeUInt8(width === 256 ? 0 : width, 0);
entry.writeUInt8(height === 256 ? 0 : height, 1);
entry.writeUInt8(0, 2); // palette colours
entry.writeUInt8(0, 3); // reserved
entry.writeUInt16LE(1, 4); // colour planes
entry.writeUInt16LE(32, 6); // bits per pixel
entry.writeUInt32LE(png.length, 8); // size of the image data
entry.writeUInt32LE(6 + 16, 12); // offset of the image data

writeFileSync(destination, Buffer.concat([header, entry, png]));
console.log(`wrote ${destination} (${width}x${height}, ${png.length} bytes)`);
