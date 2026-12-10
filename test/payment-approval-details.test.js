'use strict';

// Unit tests for BOLT11 metadata decoding (description, description_hash, payee node)
// and hidden-tab origin resolution in background.js.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bgSrc = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');

function extractFn(src, name) {
  const re = new RegExp(`function ${name}\\s*\\(`);
  const m = re.exec(src);
  assert.ok(m, `could not locate function ${name} in background.js`);
  let i = src.indexOf('{', m.index);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(m.index, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

const ctx = { TextDecoder, Uint8Array };
vm.createContext(ctx);
vm.runInContext([
  "const BECH32_CHARS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';",
  "const toHex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');",
  extractFn(bgSrc, 'hiddenTabIdFrom'),
  extractFn(bgSrc, 'bolt11Field'),
  extractFn(bgSrc, 'bolt11PaymentHash'),
  extractFn(bgSrc, 'bolt11Description'),
  extractFn(bgSrc, 'bolt11HasDescriptionHash'),
  extractFn(bgSrc, 'bolt11Payee'),
].join('\n'), ctx);

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bytesToWords(bytes) {
  const words = [];
  let acc = 0, bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) { bits -= 5; words.push((acc >>> bits) & 31); }
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  return words;
}
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function encodeTag(tag, words) {
  return [tag, (words.length >> 5) & 31, words.length & 31, ...words];
}
function makeInvoice({ hrp = 'lnbc50u', tags = [] } = {}) {
  const data = [1, 0, 0, 0, 0, 0, 0]; // 7-word timestamp
  for (const [tag, bytes] of tags) data.push(...encodeTag(tag, bytesToWords(bytes)));
  for (let i = 0; i < 104 + 6; i++) data.push(0); // sig + checksum placeholder
  return hrp + '1' + data.map((w) => CHARSET[w]).join('');
}

test('bolt11Description decodes UTF-8 description (tag 13) including non-ASCII', () => {
  const msg = 'Primal Pro — café renewal ⚡';
  const inv = makeInvoice({
    tags: [
      [1, new Uint8Array(32).fill(0xaa)],
      [13, new TextEncoder().encode(msg)],
    ],
  });
  assert.equal(ctx.bolt11Description(inv), msg);
  assert.equal(ctx.bolt11HasDescriptionHash(inv), false);
});

test('bolt11HasDescriptionHash detects 32-byte h tag (tag 23) and rejects short ones', () => {
  const withHash = makeInvoice({ tags: [[23, new Uint8Array(32).fill(0x42)]] });
  const badHash = makeInvoice({ tags: [[23, new Uint8Array(16).fill(0x42)]] });
  const bare = makeInvoice({ tags: [[1, new Uint8Array(32).fill(0x11)]] });
  assert.equal(ctx.bolt11HasDescriptionHash(withHash), true);
  assert.equal(ctx.bolt11Description(withHash), '');
  assert.equal(ctx.bolt11HasDescriptionHash(badHash), false);
  assert.equal(ctx.bolt11HasDescriptionHash(bare), false);
});

test('bolt11Payee decodes 33-byte compressed pubkey (tag 19) and rejects malformed keys', () => {
  const pub = '02a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff01';
  const inv = makeInvoice({ tags: [[19, hexToBytes(pub)]] });
  assert.equal(ctx.bolt11Payee(inv), pub);

  const badPrefix = makeInvoice({ tags: [[19, hexToBytes('04' + pub.slice(2))]] });
  assert.equal(ctx.bolt11Payee(badPrefix), '');

  const shortKey = makeInvoice({ tags: [[19, new Uint8Array(32).fill(2)]] });
  assert.equal(ctx.bolt11Payee(shortKey), '');
});

test('synthetic test invoices decode safely without throwing', () => {
  const synthetic = 'lnbc2120n1p' + 'q'.repeat(200) + 'xyz0234567';
  assert.equal(ctx.bolt11Description(synthetic), '');
  assert.equal(ctx.bolt11HasDescriptionHash(synthetic), false);
  assert.equal(ctx.bolt11Payee(synthetic), '');
});

test('hiddenTabIdFrom returns tabId only when inView is explicitly false', () => {
  assert.equal(ctx.hiddenTabIdFrom({ tabId: 42, inView: false }), 42);
  assert.equal(ctx.hiddenTabIdFrom({ tabId: 42, inView: true }), null);
  assert.equal(ctx.hiddenTabIdFrom({ tabId: null, inView: false }), null);
  assert.equal(ctx.hiddenTabIdFrom(null), null);
  assert.equal(ctx.hiddenTabIdFrom(undefined), null);
});
