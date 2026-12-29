'use strict';

// REPLYING TO ⇄ QUOTING. A reply can be made a quote of the same post and back, and nothing
// written is lost on the way: the words, the pictures, the warning and the difficulty move
// with the draft, and whatever was in the slot it moves to is set aside, never written over.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const ctx = {
  console, setTimeout, clearTimeout, URL, TextEncoder, TextDecoder,
  navigator: { language: 'en' }, crypto: require('node:crypto').webcrypto,
  localStorage: { getItem: () => null, setItem: () => {} },
  document: { documentElement: { lang: 'en', setAttribute() {}, dir: '' }, querySelectorAll: () => [] },
  chrome: { runtime: { getURL: (p) => p } },
};
ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['nostr-tools.js', 'i18n.js', 'composer-core.js']) vm.runInContext(read(f), ctx);
const SC = ctx.SidecarCore;
const plain = (x) => JSON.parse(JSON.stringify(x));

const PK = 'f'.repeat(64);
const post = { id: 'a'.repeat(64), pubkey: 'c'.repeat(64), kind: 1, tags: [['t', 'bread']], content: 'Sourdough?' };
const ref = 'nostr:' + SC.replyTargetEntity(post, ctx.NostrTools.nip19);
const other = 'nostr:' + SC.replyTargetEntity({ ...post, id: 'b'.repeat(64) }, ctx.NostrTools.nip19);
const RK = PK + '|r:' + post.id;
const pic = { url: 'https://x.example/a.jpg', alt: 'A loaf' };
const open = (o) => ({ text: 'Yes please', media: [pic], sensitive: true, pow: { on: true, bits: 18 }, ...o });

test('a reply made a quote and back again is the draft it started as', () => {
  const relay = { d: 'x', k: 1, at: 5, sum: '1' };
  const all = { [RK]: { text: 'old', media: [], replyTo: post, relay, expandRelays: ['wss://r'], savedAt: 1 } };
  const q = plain(SC.replyToQuote(all, PK, open(), post, ref, 9));
  assert.deepEqual(q, { key: PK, note: null, shelved: false });
  assert.deepEqual(plain(all), { [PK]: { ...open(), media: [pic, { quote: ref, post }], relay, savedAt: 9 } });

  const r = plain(SC.quoteToReply(all, PK, PK, all[PK], 10));
  assert.deepEqual(r, { key: RK, replyTo: post, shelved: false });
  assert.deepEqual(plain(all), { [RK]: { ...open(), replyTo: post, relay, savedAt: 10 } });
});

test('a note in progress is set aside; one holding only a quote is replaced, as the Quote button does', () => {
  const all = { [PK]: { text: 'My other note', media: [], savedAt: 1 } };
  assert.equal(SC.replyToQuote(all, PK, open(), post, ref, 9).shelved, true);
  assert.equal(all[PK + '|n:9'].text, 'My other note');
  assert.equal(all[PK].text, 'Yes please');
  const bare = { [PK]: { text: '', media: [{ quote: other }], savedAt: 1 } };
  assert.equal(SC.replyToQuote(bare, PK, open(), post, ref, 9).shelved, false);
  assert.deepEqual(Object.keys(bare), [PK]);
});

test('over a page the quote gets a slot of its own and the note in progress is not touched', () => {
  const all = { [PK]: { text: 'My other note', media: [], savedAt: 1 }, [PK + '|n:9']: { text: 'Aside', media: [], savedAt: 1 } };
  const res = plain(SC.replyToQuote(all, PK, open(), post, ref, 9, true));
  assert.deepEqual(res, { key: PK + '|n:10', note: '10', shelved: false });
  assert.equal(all[PK].text, 'My other note');
  assert.equal(all[PK + '|n:9'].text, 'Aside');
  assert.equal(all[PK + '|n:10'].text, 'Yes please');
});

test('an older reply to the same post goes to Saved drafts, where it can be switched back', () => {
  const all = { [PK]: {}, [RK]: { text: 'First try', media: [], replyTo: post, expandRelays: ['wss://r'], savedAt: 1 } };
  const res = SC.quoteToReply(all, PK, PK, open({ media: [{ quote: ref, post }, pic] }), 9);
  assert.equal(res.shelved, true);
  assert.equal(all[RK].text, 'Yes please');
  assert.deepEqual(plain(all[RK].media), [pic]);
  assert.deepEqual(plain(all[PK + '|n:9']), { text: 'First try', media: [{ quote: ref, post }], savedAt: 9 });
  assert.equal(all[PK], undefined);
});

test('a reply that already quoted another note keeps that quote, at the end of its words', () => {
  const all = {};
  SC.replyToQuote(all, PK, open({ media: [pic, { quote: other }] }), post, ref, 9);
  assert.equal(all[PK].text, 'Yes please\n\n' + other);
  assert.deepEqual(plain(all[PK].media), [pic, { quote: ref, post }]);
  // Quoting the very post it answers is the same quote, not a second one.
  const same = {};
  SC.replyToQuote(same, PK, open({ media: [{ quote: ref }] }), post, ref, 9);
  assert.equal(same[PK].text, 'Yes please');
  assert.deepEqual(plain(same[PK].media), [{ quote: ref, post }]);
});

test('a pasted quote is a quote and nothing else, and so is one with a broken post', () => {
  const all = { [PK]: { text: 'x', media: [{ quote: ref }], savedAt: 1 } };
  const before = plain(all);
  assert.equal(SC.quoteToReply(all, PK, PK, all[PK], 9), null);
  assert.deepEqual(plain(all), before);
  for (const bad of [null, {}, { ...post, id: 'zz' }, { ...post, pubkey: 3 }, { ...post, kind: '1' }]) {
    assert.equal(SC.switchablePost(bad), null);
    assert.deepEqual(plain(SC.quoteEntryFor(ref, bad)), { quote: ref });
  }
});
