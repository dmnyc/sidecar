'use strict';

// What counts as a wallet's recovery phrase (seed-words.js), and what ordinary text must not
// set off. Both secret checks ask it: signing-policy.js in the worker, sealed-summary.js on the
// approval cards.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { hasPhrase, WORDS } = require('../seed-words.js');
require('../sealed-summary.js');
require('../signing-policy.js');
const ctx = vm.createContext({ TextEncoder, TextDecoder, crypto: globalThis.crypto });
vm.runInContext('self = globalThis;' + read('nip06.js') + ';__n = SidecarNip06', ctx);
const N = ctx.__n;

const TWELVE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const words = TWELVE.split(' ');

test('the list is the one nip06.js makes keys from', () => {
  assert.equal(WORDS.length, 2048);
  assert.equal(WORDS.join(' '), [...N.wordlist].join(' '));
});

test('a phrase is found however an app keeps it', () => {
  for (const text of [
    TWELVE, '  ' + TWELVE.toUpperCase() + '\n', words.join('\n'), words.join(', '),
    words.map((w, i) => `${i + 1}. ${w}`).join('\n'),
    JSON.stringify({ mnemonic: TWELVE, version: 1 }), JSON.stringify({ words }),
    JSON.stringify({ seed: words.join('\n') }), JSON.stringify(words, null, 2),
    JSON.stringify(JSON.stringify({ mnemonic: TWELVE })),
    'My wallet: ' + TWELVE + ' (keep it safe)',
  ]) assert.equal(hasPhrase(text), true, text);
  for (const bytes of [16, 20, 24, 28, 32]) {
    for (let i = 0; i < 40; i++) {
      const m = N.entropyToMnemonic(new Uint8Array(crypto.randomBytes(bytes)), N.wordlist);
      assert.equal(hasPhrase(m), true, m);
      assert.equal(hasPhrase(JSON.stringify(m.split(' '))), true, m);
    }
  }
});

test('ordinary text is not one', () => {
  const topics = ['music', 'art', 'food', 'travel', 'garden', 'coffee', 'winter', 'ocean', 'piano', 'movie', 'soccer', 'dog'];
  for (const text of [
    '', words.slice(0, 11).join(' '), topics.join(', '), JSON.stringify(topics), JSON.stringify(topics.map((x) => ['t', x])),
    'this morning we will walk around the lake then visit the old market before lunch and maybe catch a movie when it gets dark',
    JSON.stringify({ theme: 'dark', relay: 'wss://a.example', music: true, video: false }),
    'aa'.repeat(5000),
  ]) assert.equal(hasPhrase(text), false, text.slice(0, 80));
  for (const x of [null, undefined, 5, {}]) assert.equal(hasPhrase(x), false);
});

test('both checks name it and neither repeats it; a key beside it still comes first', () => {
  const summary = globalThis.SidecarSealedSummary;
  const policy = globalThis.SidecarSigningPolicy;
  const wallet = 'nostr+walletconnect://' + 'd'.repeat(64) + '?secret=' + 'e'.repeat(64);
  for (const text of [TWELVE, JSON.stringify({ mnemonic: TWELVE }), JSON.stringify({ wallet, mnemonic: TWELVE })]) {
    for (const found of [summary.describe(text), summary.findEmbeddedSecret(text), policy.findEmbeddedSecret(text)]) {
      assert.deepEqual(found, { kind: 'seed' });
    }
  }
  const key = 'nsec1' + 'q'.repeat(58) + ' ' + TWELVE;
  assert.equal(summary.findEmbeddedSecret(key).kind, 'private-key');
  assert.equal(policy.findEmbeddedSecret(key).kind, 'private-key');
});

test('a long text is checked quickly', () => {
  // The second is the slow case: list words with commas between them, none of it a phrase.
  for (const text of ['some plain words here '.repeat(50000), 'music, '.repeat(150000)]) {
    const t = Date.now();
    hasPhrase(text);
    assert.ok(Date.now() - t < 1000, (Date.now() - t) + ' ms');
  }
});
