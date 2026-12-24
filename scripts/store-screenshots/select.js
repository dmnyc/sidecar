'use strict';
// Reads and compares the pictures: which images of a set are new since the last release's.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// A non-interlaced 8-bit PNG (what Chrome writes) as { width, height, channels, data }.
function readPng(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error(file + ' is not a PNG');
  let width = 0, height = 0, depth = 0, color = 0, interlace = 0; const idat = [];
  for (let at = 8; at < buf.length;) {
    const len = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8), body = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]; color = body[9]; interlace = body[12]; }
    else if (type === 'IDAT') idat.push(body);
    at += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[color];
  if (depth !== 8 || interlace || !channels) throw new Error(file + ': only 8-bit non-interlaced PNGs are compared');
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = width * channels, data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? data[y * stride + i - channels] : 0, b = y ? data[(y - 1) * stride + i] : 0, c = i >= channels && y ? data[(y - 1) * stride + i - channels] : 0;
      let v = row[i];
      if (filter === 1) v += a; else if (filter === 2) v += b; else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      data[y * stride + i] = v & 255;
    }
  }
  return { width, height, channels, data };
}

// How many pixels differ visibly (some channel by more than `delta`), as a count and a share of the image.
// Two photographs of the same screen are not byte for byte equal: a glow moves.
function pixelDifference(fileA, fileB, delta = 24) {
  const a = readPng(fileA), b = readPng(fileB);
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels) return { pixels: Infinity, share: 1 };
  let pixels = 0;
  for (let i = 0; i < a.data.length; i += a.channels) {
    for (let k = 0; k < a.channels; k++) if (Math.abs(a.data[i + k] - b.data[i + k]) > delta) { pixels++; break; }
  }
  return { pixels, share: pixels / (a.width * a.height) };
}

// The same picture, give or take the screen's own ambient motion (measured: two runs of the same screen differ by
// no pixel at all at this tolerance). By count, not by share of the image, because a real change can be tiny: the
// wallet filter's two buttons swapping places, in 1.17.2, moved about 200 pixels of a million.
const SAME_PIXELS = 16;
const sameFile = (a, b) => fs.existsSync(a) && fs.existsSync(b) && pixelDifference(a, b).pixels <= SAME_PIXELS;

const versionParts = (v) => v.split('.').map(Number);
const newer = (a, b) => { const x = versionParts(a), y = versionParts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

// The newest store/screenshots-X.Y.Z that has all of `files` and is older than `release`.
function previousSet(storeDir, release, files) {
  if (!fs.existsSync(storeDir)) return null;
  const found = fs.readdirSync(storeDir)
    .map((n) => (/^screenshots-(\d+\.\d+\.\d+)$/.exec(n) || [])[1]).filter(Boolean)
    .filter((v) => newer(v, release) < 0)
    .filter((v) => files.every((f) => fs.existsSync(path.join(storeDir, 'screenshots-' + v, f))))
    .sort(newer);
  return found.length ? found[found.length - 1] : null;
}

// Which files in `out` differ from the ones in `prevDir`: { file: 'new' | 'unchanged' }.
const statusOf = (files, out, prevDir) => Object.fromEntries(files.map((f) => [f, prevDir && sameFile(path.join(out, f), path.join(prevDir, f)) ? 'unchanged' : 'new']));

module.exports = { readPng, pixelDifference, SAME_PIXELS, sameFile, previousSet, statusOf };
