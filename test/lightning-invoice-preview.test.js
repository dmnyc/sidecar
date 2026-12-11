'use strict';

// LIGHTNING INVOICES IN COMPOSER AND NOTE PREVIEWS.
//
// Pasting a BOLT11 invoice into a note should preview as an interactive invoice card
// (matching ZapCooking web's LightningInvoiceCard format: amount, memo, expiry badge,
// Copy, Pay, and inline QR) rather than a 250-character bech32 wall of text.
//
// False positives and corrupted checksums must fall back to the raw text so note
// content is never silently dropped, and invoices inside URLs or code blocks stay URLs
// or code.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createInvoice } = require('../scripts/store-screenshots/wallet-sim.js');

const ROOT = path.join(__dirname, '..');
const coreSrc = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const composeHtml = fs.readFileSync(path.join(ROOT, 'compose.html'), 'utf8');
const panelHtml = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');

const RE_SRC = coreSrc.match(/const PREVIEW_RE = (\/.*\/gi);/)[1];
function tokenize(text) {
  const ctx = { out: [], text };
  vm.createContext(ctx);
  vm.runInContext(
    'const RE = ' + RE_SRC + '; let m; RE.lastIndex = 0;' +
    'while ((m = RE.exec(text)) !== null) {' +
    '  out.push([m[1] ? "url" : m[2] ? "bech" : m[3] ? "fence" : m[4] ? "inline" : "ln", m[0], m[5] || null]);' +
    '}',
    ctx
  );
  return ctx.out.map((x) => [...x]);
}

function loadCore() {
  const ctx = {
    window: {},
    TextDecoder,
    URL,
    URLSearchParams,
    Uint8Array,
    Set,
    Map,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Date,
    Promise,
    Error,
    RegExp,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    document: { createElement: () => ({}), createTextNode: (t) => ({ nodeType: 3, textContent: t }) },
    Node: { TEXT_NODE: 3 },
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.SidecarI18n = {
    t: (s, vars) => (vars ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k])) : s),
    tn: (a, b, n) => (n === 1 ? a : b).replace('{{count}}', String(n)),
    fmtNum: (n) => Number(n).toLocaleString('en-US'),
  };
  vm.createContext(ctx);
  vm.runInContext(coreSrc, ctx);
  return ctx.window.SidecarCore;
}

const SC = loadCore();

// BOLT11 spec vector: amountless donation (signed at 1496314658, long expired).
const AMOUNTLESS_EXPIRED = 'lnbc1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq8rkx3yf5tcsyz3d73gafnh3cax9rn449d9p5uxz9ezhhypd0elx87sjle52x86fux2ypatgddc6k63n7erqz25le42c4u4ecky03ylcqca784w';
const FUTURE_NOW = Math.floor(Date.now() / 1000) + 60;
const ACTIVE_INV = createInvoice({ sats: 2100, description: 'Espresso & croissant', expirySeconds: 3600, now: FUTURE_NOW });
const CORRUPT_INV = ACTIVE_INV.slice(0, -1) + (ACTIVE_INV.endsWith('q') ? 'p' : 'q');

test('PREVIEW_RE matches bare, lightning:-prefixed, nostr:-prefixed, and uppercase BOLT11 invoices in m[5]', () => {
  assert.deepEqual(tokenize(ACTIVE_INV), [['ln', ACTIVE_INV, ACTIVE_INV]]);
  assert.deepEqual(tokenize('lightning:' + ACTIVE_INV), [['ln', 'lightning:' + ACTIVE_INV, ACTIVE_INV]]);
  assert.deepEqual(tokenize('nostr:' + ACTIVE_INV), [['ln', 'nostr:' + ACTIVE_INV, ACTIVE_INV]]);
  assert.deepEqual(tokenize(ACTIVE_INV.toUpperCase()), [['ln', ACTIVE_INV.toUpperCase(), ACTIVE_INV.toUpperCase()]]);
  // Testnet and regtest prefixes also match.
  const lntb = 'lntb100n1' + 'q'.repeat(60);
  const lnbcrt = 'lnbcrt100n1' + 'q'.repeat(60);
  assert.equal(tokenize(lntb)[0][0], 'ln');
  assert.equal(tokenize(lnbcrt)[0][0], 'ln');
});

test('URLs, fenced code, and inline backticks take precedence over BOLT11 invoices', () => {
  const inUrl = 'https://pay.example/' + ACTIVE_INV;
  assert.deepEqual(tokenize(inUrl).map((x) => x[0]), ['url']);

  const inFence = '```\n' + ACTIVE_INV + '\n```';
  assert.deepEqual(tokenize(inFence).map((x) => x[0]), ['fence']);

  const inInline = '`' + ACTIVE_INV + '`';
  assert.deepEqual(tokenize(inInline).map((x) => x[0]), ['inline']);

  // Prose with a real invoice before a code block renders both in order.
  const mixed = 'Pay here:\n' + ACTIVE_INV + '\n```\n' + ACTIVE_INV + '\n```';
  assert.deepEqual(tokenize(mixed).map((x) => x[0]), ['ln', 'fence']);
});

test('decodeBolt11 handles prefixes, amount, amountless, description, expiry, and rejects corrupt checksums', () => {
  const d = SC.decodeBolt11(ACTIVE_INV);
  assert.equal(d.sats, 2100);
  assert.equal(d.description, 'Espresso & croissant');
  assert.equal(d.expiry, 3600);
  assert.equal(d.expiresAt, FUTURE_NOW + 3600);

  assert.equal(SC.decodeBolt11('lightning:' + ACTIVE_INV).sats, 2100);
  assert.equal(SC.decodeBolt11('nostr:' + ACTIVE_INV).sats, 2100);
  assert.equal(SC.decodeBolt11(ACTIVE_INV.toUpperCase()).description, 'Espresso & croissant');

  const dAmt = SC.decodeBolt11(AMOUNTLESS_EXPIRED);
  assert.equal(dAmt.sats, null);
  assert.equal(dAmt.description, 'Please consider supporting this project');

  assert.equal(SC.decodeBolt11(CORRUPT_INV), null, '1-char typo must fail BIP-173 checksum');
  assert.equal(SC.decodeBolt11('lnbc1' + 'q'.repeat(80)), null, 'garbage matching regex must fail decode');
});

test('both renderNotePreview and renderNoteText delegate m[5] to lightningInvoiceEl', () => {
  const noteText = coreSrc.slice(coreSrc.indexOf('function renderNoteText('), coreSrc.indexOf('const PREVIEW_RE'));
  const preview = coreSrc.slice(coreSrc.indexOf('function renderNotePreview('));
  assert.match(noteText, /lightningInvoiceEl\(m\[5\], m\[0\]\)/);
  assert.match(preview.slice(0, 4500), /lightningInvoiceEl\(m\[5\], m\[0\]\)/);
});

test('both compose.html and sidepanel.html load QR scripts before composer-core.js', () => {
  for (const [name, html] of [['compose.html', composeHtml], ['sidepanel.html', panelHtml]]) {
    const qrGen = html.indexOf('<script src="qrcode-generator.js"></script>');
    const qr = html.indexOf('<script src="qr.js"></script>');
    const core = html.indexOf('<script src="composer-core.js"></script>');
    assert.ok(qrGen !== -1, `${name} missing qrcode-generator.js`);
    assert.ok(qr !== -1, `${name} missing qr.js`);
    assert.ok(qrGen < qr && qr < core, `${name} must load qrcode-generator.js -> qr.js before composer-core.js`);
  }
});
