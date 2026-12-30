'use strict';

// HOW THE PANEL FINDS A POST BY ITS ID, for Reply with Sidecar and Quote with Sidecar: its own
// wrapper from sidepanel.js over composer-core's fetchEventRef, against stub relays.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
// The fetch is composer-core's, shared with the expanded tab.
const core = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');

vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'nostr-tools.js'), 'utf8'), { filename: 'nostr-tools.js' });
const NT = globalThis.NostrTools;

function lift(decl, src = panel) {
  const at = src.indexOf(decl);
  assert.ok(at !== -1, 'no ' + decl);
  const open = src.indexOf('{', src.indexOf(')', at));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('unbalanced ' + decl);
}

const ID = 'ab'.repeat(32);
const AUTHOR = 'cd'.repeat(32);

// The panel's own wrappers, as sidepanel.js declares them, over the core's functions.
const CORE_FNS = [lift('async function fetchEventRef(ref, via)', core)];
const WRAPPERS = [
  panel.match(/const fetchPostRef = \(ref\) => [\s\S]*?\n  \}\);/)[0],
].join('\n').replace(/window\.SidecarCore\./g, '');

// The pool's subscription, as the lookup by id uses it: each relay set asked is recorded, and
// `answer()` is what they send before closing.
const subscription = (answer, asked) => (relays, filters, params) => {
  if (asked) asked.push({ relays: [...relays], filter: filters[0] });
  Promise.resolve().then(() => { const ev = answer(); if (ev) params.onevent(ev); params.onclose(); });
  return { close() {} };
};

function sandbox(extra = {}) {
  const ctx = { NT, String, Set, Promise, setTimeout, ...extra };
  vm.createContext(ctx);
  vm.runInContext([
    ...CORE_FNS, WRAPPERS,
    'globalThis.api = { fetchEventRef: fetchPostRef };',
  ].join('\n'), ctx);
  return ctx.api;
}

test('the event is asked of its hints, the configured relays and its author\'s outbox, and must be the one asked for', async () => {
  const asked = [];
  let answer = { id: ID, pubkey: AUTHOR, kind: 1, tags: [], content: 'hi' };
  const api = sandbox({
    relayUrls: async () => ['wss://mine.example'],
    getNip65: async () => ({ write: ['wss://outbox.example', 'wss://mine.example'] }),
    poolSubscribeAllEose: subscription(() => answer, asked),
  });
  const got = await api.fetchEventRef({ id: ID, relays: ['wss://hint.example'], author: AUTHOR });
  assert.equal(got.id, ID);
  await new Promise((r) => setTimeout(r, 0));
  // The hints and the configured relays at once; the author's own after, without repeats.
  assert.deepEqual(asked.map((q) => q.relays), [['wss://hint.example', 'wss://mine.example'], ['wss://outbox.example']]);
  assert.deepEqual([...asked[0].filter.ids], [ID]);
  answer = { id: 'ef'.repeat(32) };
  assert.equal(await api.fetchEventRef({ id: ID, relays: [], author: null }), null, 'another event was accepted');
});
