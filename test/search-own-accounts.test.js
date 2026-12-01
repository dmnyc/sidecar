'use strict';

// Own Sidecar accounts (active + secondary) must always appear in local search and
// @-mention candidates, ranked above follows and strangers, without waiting for a
// follow list or a search relay's web-of-trust floor.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const coreSrc = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const panelSrc = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');

function loadCore() {
  const ctx = {
    console, Set, Map, Array, Object, Number, String, RegExp, Date, Math, JSON, Promise,
    URL, URLSearchParams, TextEncoder, TextDecoder,
    window: {}, self: {}, globalThis: {},
    document: { createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, append() {} }) },
    SidecarI18n: { t: (s) => s, tn: (s, p, n) => (n === 1 ? s : p) },
    I18N: { t: (s) => s, tn: (s, p, n) => (n === 1 ? s : p) },
    t: (s) => s,
    tn: (s, p, n) => (n === 1 ? s : p),
  };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(coreSrc, ctx);
  return ctx.window.SidecarCore;
}

function lift(src, decl) {
  const start = src.indexOf(decl);
  assert.ok(start > -1, 'missing ' + decl);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}

test('ownAccountCandidates returns active and secondary accounts with cached kind:0 aliases', () => {
  const core = loadCore();
  const pkA = 'a'.repeat(64);
  const pkB = 'b'.repeat(64);
  const pkC = 'c'.repeat(64);
  const profiles = {
    [pkA]: {
      name: 'Scrubby 🧼🫧',
      picture: 'https://img.example/scrubby.png',
      content: { display_name: 'Scrubby 🧼🫧', name: 'scrubby', nip05: 'scrubby@example.com' },
    },
  };
  const out = core.ownAccountCandidates([
    { pubkey: pkA, name: 'Scrubby 🧼🫧', picture: 'https://img.example/a.png' },
    { pubkey: pkB, name: 'Daniel', picture: '' },
    { pubkey: pkC, name: '' }, // nameless account without cached profile is skipped
    { pubkey: pkA, name: 'Duplicate' }, // deduped
  ], (pk) => profiles[pk] || null);

  assert.equal(out.length, 2);
  assert.equal(out[0].pubkey, pkA);
  assert.equal(out[0].name, 'Scrubby 🧼🫧');
  assert.equal(out[0].picture, 'https://img.example/a.png');
  assert.ok(core.personMatches(out[0], 'scrubby'));
  assert.ok(core.personMatches(out[0], 'scrubby@example.com'));
  assert.equal(out[1].pubkey, pkB);
  assert.equal(out[1].name, 'Daniel');
  assert.ok(core.personMatches(out[1], 'dan'));
});

test('mergeCandidates preserves own-account priority and merges aliases without duplicates', () => {
  const core = loadCore();
  const pkA = 'a'.repeat(64);
  const pkB = 'b'.repeat(64);
  const merged = core.mergeCandidates(
    [{ pubkey: pkA, name: 'Scrubby 🧼🫧', picture: null, aka: [] }],
    [
      { pubkey: pkB, name: 'Bob', picture: 'https://img.example/b.png', aka: ['bob@nostr.example'] },
      { pubkey: pkA, name: 'Scrubby', picture: 'https://img.example/s.png', aka: ['scrubby@example.com'] },
    ],
  );
  assert.deepEqual(Array.from(merged, (c) => c.pubkey), [pkA, pkB]);
  assert.equal(merged[0].name, 'Scrubby 🧼🫧');
  assert.equal(merged[0].picture, 'https://img.example/s.png');
  assert.deepEqual(Array.from(merged[0].aka), ['scrubby@example.com']);
});

test('trustTier and rankByTrust place own Sidecar accounts above follows and network matches', () => {
  const ctx = {
    console, Set, Map, Array, Object, Number, String,
    state: { activePubkey: 'me', accounts: [{ pubkey: 'me', name: 'Scrubby' }, { pubkey: 'alt', name: 'Alt' }] },
    _wotSet: new Set(['vouched']),
    _wotPubkey: 'me',
    self: { SidecarWot: { inNetwork: (set, pk) => set.has(pk) } },
  };
  vm.createContext(ctx);
  vm.runInContext([lift(panelSrc, 'function trustTier('), lift(panelSrc, 'function rankByTrust(')].join('\n') +
    '\nglobalThis.out = { trustTier, rankByTrust };', ctx);
  const { trustTier, rankByTrust } = ctx.out;

  const followed = new Set(['friend']);
  assert.equal(trustTier('me', followed), 4);
  assert.equal(trustTier('alt', followed), 3);
  assert.equal(trustTier('friend', followed), 2);
  assert.equal(trustTier('vouched', followed), 1);
  assert.equal(trustTier('stranger', followed), 0);

  const ranked = rankByTrust([
    { pubkey: 'stranger', name: 'S' },
    { pubkey: 'vouched', name: 'V' },
    { pubkey: 'friend', name: 'F' },
    { pubkey: 'alt', name: 'Alt' },
    { pubkey: 'me', name: 'Scrubby' },
  ], [{ pubkey: 'friend', name: 'F' }]);
  assert.deepEqual(ranked.map((c) => c.pubkey), ['me', 'alt', 'friend', 'vouched', 'stranger']);
});
