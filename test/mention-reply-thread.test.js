'use strict';

// The two helpers behind @ suggestions in a reply, run directly: who is in the thread a reply
// answers, and the follows' profiles read in batches no relay cuts short.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadCore() {
  const ctx = {
    console, Set, Map, Array, Object, Number, String, RegExp, Date, Math, JSON, Promise,
    URL, URLSearchParams, TextEncoder, TextDecoder,
    document: { createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, append() {} }) },
    t: (s) => s,
    tn: (s, p, n) => (n === 1 ? s : p),
    I18N: { t: (s) => s, tn: (s, p, n) => (n === 1 ? s : p) },
    SidecarI18n: { t: (s) => s, tn: (s, p, n) => (n === 1 ? s : p) },
  };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'composer-core.js'), 'utf8'), ctx);
  return ctx.window.SidecarCore;
}
const core = loadCore();
const pk = (n) => n.toString(16).padStart(64, '0');

test('the thread is the author, then the tagged people, without you, deduplicated and capped', () => {
  const me = pk(1);
  const out = core.replyThreadPubkeys({ pubkey: pk(2), tags: [['p', pk(3)], ['e', pk(9)], ['p', me], ['p', pk(2)], ['p', 'nope'], ['p', pk(4)]] }, me);
  assert.deepEqual([...out], [pk(2), pk(3), pk(4)]);
  assert.equal(out.isAuthor, true);
  const many = core.replyThreadPubkeys({ pubkey: pk(2), tags: Array.from({ length: 100 }, (_, i) => ['p', pk(100 + i)]) }, me);
  assert.equal(many.length, 20);
  // Replying to yourself: the tagged people, none of them the author.
  const own = core.replyThreadPubkeys({ pubkey: me, tags: [['p', pk(3)]] }, me);
  assert.deepEqual([...own], [pk(3)]);
  assert.equal(own.isAuthor, false);
  assert.deepEqual([...core.replyThreadPubkeys(null, me)], []);
});

test('follows’ profiles are asked in batches no larger than a relay returns, and the newest wins', async () => {
  const ids = Array.from({ length: 650 }, (_, i) => pk(1000 + i));
  const asked = [];
  // A relay that returns at most 500 per filter, and holds two versions of one profile.
  const querySync = async (relays, filter) => {
    asked.push(filter.authors.length);
    const out = filter.authors.map((a) => ({ kind: 0, pubkey: a, created_at: 10, content: '{}' }));
    if (filter.authors.includes(ids[649])) out.push({ kind: 0, pubkey: ids[649], created_at: 20, content: '{"name":"new"}' });
    out.push({ kind: 0, pubkey: pk(5), created_at: 30, content: '{}' }); // not asked for
    return out.slice(0, 500);
  };
  const got = await core.queryProfilesBatched(querySync, ['wss://r'], ids, {});
  assert.ok(asked.every((n) => n <= 200), 'a batch was larger than 200: ' + asked);
  assert.equal(asked.reduce((a, b) => a + b, 0), 650);
  assert.equal(got.size, 650, 'some follows came back without a profile');
  assert.equal(got.get(ids[649]).created_at, 20);
  assert.equal(got.has(pk(5)), false);
});
