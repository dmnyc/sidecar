'use strict';

// A key from dice or coins: the derivation is pinned to published vectors so it can never
// drift, and the fairness checks are run on sequences built to trip each one.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const D = require(path.join(ROOT, 'dice-entropy.js'));

// The vendored bundle, loaded the way a page loads it.
const ctx = { TextEncoder, TextDecoder, Uint8Array, crypto: globalThis.crypto };
ctx.self = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'nip06.js'), 'utf8') + ';self.SidecarNip06 = SidecarNip06;', ctx);
const N6 = ctx.SidecarNip06;

const SEEDSIGNER_ROLLS = '655152231316521321611331544441236164664431121534415633526456254462245546236542364246312613322234612';
const SEEDSIGNER_WORDS = 'eyebrow obvious such suggest poet seven breeze blame virtual frown dynamic donor harsh pigeon express broccoli easy apology scatter force recipe shadow claim radio';
const rolls = (s) => [...s].map(Number);

test('SeedSigner’s 99-roll dice vector gives its 24 words', async () => {
  const words = await D.wordsFor('dice', rolls(SEEDSIGNER_ROLLS), N6);
  assert.equal(words.join(' '), SEEDSIGNER_WORDS);
});

test('NIP-06’s first vector gives its key, through the same bundle', () => {
  const key = N6.privateKeyFromSeedWords('leader monkey parrot ring guide accident before fence cannon height naive bean');
  assert.equal(Buffer.from(key).toString('hex'), '7f7ff03d123792d6ac594bfa67bf6d0c0ab55b6b1fdb6249303fe861f1ccba9a');
  assert.equal(N6.validateWords(SEEDSIGNER_WORDS), true);
  assert.equal(N6.validateWords(SEEDSIGNER_WORDS.replace('radio', 'radar')), false);
});

test('the entropy is the SHA-256 of the digits, which shasum reproduces', async () => {
  const e = await D.entropyOf('dice', rolls(SEEDSIGNER_ROLLS));
  const want = require('node:crypto').createHash('sha256').update(SEEDSIGNER_ROLLS).digest('hex');
  assert.equal(Buffer.from(e).toString('hex'), want);
});

test('the same results give the same words, and one changed result changes them', async () => {
  const a = await D.wordsFor('dice', rolls(SEEDSIGNER_ROLLS), N6);
  const b = await D.wordsFor('dice', rolls(SEEDSIGNER_ROLLS), N6);
  assert.deepEqual(a, b);
  const changed = rolls(SEEDSIGNER_ROLLS); changed[50] = changed[50] === 6 ? 1 : changed[50] + 1;
  assert.notDeepEqual(await D.wordsFor('dice', changed, N6), a);
});

test('coins: heads 1 and tails 0, 256 flips', async () => {
  const flips = Array.from({ length: 256 }, (_, i) => (i * 7 + (i >> 3)) % 2);
  const words = await D.wordsFor('coin', flips, N6);
  assert.equal(words.length, 24);
  const want = require('node:crypto').createHash('sha256').update(flips.join('')).digest('hex');
  assert.equal(Buffer.from(await D.entropyOf('coin', flips)).toString('hex'), want);
});

test('too few results, or a value that is not a face, is refused', async () => {
  await assert.rejects(D.wordsFor('dice', rolls(SEEDSIGNER_ROLLS).slice(0, 98), N6), /99/);
  await assert.rejects(D.wordsFor('coin', new Array(255).fill(1), N6), /256/);
  for (const bad of [0, 7, 2.5, NaN]) {
    const r = rolls(SEEDSIGNER_ROLLS); r[3] = bad;
    await assert.rejects(D.wordsFor('dice', r, N6), /die roll/);
  }
  const c = new Array(256).fill(0); c[9] = 2;
  await assert.rejects(D.wordsFor('coin', c, N6), /coin flip/);
});

test('extra results are hashed too', async () => {
  const more = rolls(SEEDSIGNER_ROLLS).concat([3]);
  const words = await D.wordsFor('dice', more, N6);
  assert.equal(words.length, 24);
  assert.notEqual(words.join(' '), SEEDSIGNER_WORDS);
});

test('the fairness checks pass honest-looking results and flag each kind of bad one', () => {
  assert.deepEqual(D.assess('dice', rolls(SEEDSIGNER_ROLLS)), []);
  assert.deepEqual(D.assess('dice', rolls(SEEDSIGNER_ROLLS).slice(0, 50)), [], 'nothing is judged before the set is full');
  const noSix = rolls(SEEDSIGNER_ROLLS).map((v) => (v === 6 ? 5 : v));
  assert.ok(D.assess('dice', noSix).includes('missing-face'));
  const held = rolls(SEEDSIGNER_ROLLS); for (let i = 10; i < 18; i++) held[i] = 4;
  assert.ok(D.assess('dice', held).includes('long-run'));
  const ones = rolls(SEEDSIGNER_ROLLS).map((v, i) => (i % 2 ? 1 : v));
  assert.ok(D.assess('dice', ones).includes('lopsided'));

  const fair = Array.from({ length: 256 }, (_, i) => (i * 5 + (i >> 2)) % 2);
  assert.deepEqual(D.assess('coin', fair), []);
  const run = fair.slice(); for (let i = 100; i < 120; i++) run[i] = 1;
  assert.ok(D.assess('coin', run).includes('long-run'));
  const heads = fair.map((v, i) => (i % 3 ? 1 : v));
  assert.ok(D.assess('coin', heads).includes('lopsided'));
});

test('bits climb to 256 and stop there', () => {
  assert.equal(D.bitsFor('coin', 100), 100);
  assert.ok(Math.abs(D.bitsFor('dice', 99) - 255.9) < 0.1);
  assert.equal(D.bitsFor('dice', 120), 256);
});
