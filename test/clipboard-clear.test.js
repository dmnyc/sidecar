'use strict';

// Clearing a copied secret off the clipboard (sidepanel.js). It used to be a timer, which could
// not clear while the panel lacked the focus, and could wipe something else when it had it. Now
// it is a press on a card that stays until it is answered. These hold the card to that: it
// comes with a secret, never clears by itself, says so when it cleared, stays when clearing
// failed, and goes when another copy has replaced the secret.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');
const SECRET = 'nsec1testsecretvalue000000000000000000000000';

function harness() {
  const from = source.indexOf('  // ---- clearing a copied secret off the clipboard ----');
  const to = source.indexOf('  }, true);\n', from) + '  }, true);\n'.length;
  assert.ok(from > 0 && to > from, 'the clipboard card is gone from sidepanel.js');
  const writes = []; const toasts = []; const timers = []; const cards = []; const listeners = {};
  const el = (tag, props = {}, kids = []) => ({
    tag, ...props, kids, on: {}, classes: new Set(), isConnected: true,
    classList: { add(c) { this.o.classes.add(c); } }, addEventListener(n, fn) { this.on[n] = fn; }, remove() { this.isConnected = false; },
  });
  const h = (tag, props, kids) => { const e = el(tag, props, kids); e.classList = { add: (c) => e.classes.add(c) }; return e; };
  const ctx = {
    navigator: { clipboard: { writeText: async (s) => { if (ctx.refuse) throw new Error('Document is not focused'); writes.push(s); } } },
    h, icon: () => el('svg'), t: (s, v = {}) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => v[k]),
    toast: (m, type) => toasts.push([m, type]),
    setTimeout: (fn, ms) => { timers.push(ms); fn(); },
    requestAnimationFrame: (fn) => fn(),
    window: { getSelection: () => ({ anchorNode: ctx.anchor || null }) },
    document: { activeElement: null, getElementById: () => ({ appendChild: (c) => cards.push(c) }), addEventListener: (n, fn) => { listeners[n] = fn; } },
  };
  vm.createContext(ctx);
  vm.runInContext(source.slice(from, to) + '\nthis.copyPlain = copyPlain; this.copySecret = copySecret;', ctx);
  const up = () => cards.filter((c) => c.isConnected);
  const button = (label) => up()[0].kids[1].kids.find((b) => b.textContent === label);
  return { ctx, writes, toasts, timers, up, copyEvent: () => listeners.copy(), press: (label) => button(label).on.click() };
}

test('copying a secret puts up the card and clears nothing by itself', async () => {
  const x = harness();
  await x.ctx.copySecret(SECRET, 'Private key');
  assert.deepEqual(x.writes, [SECRET]);
  assert.equal(x.up().length, 1);
  assert.equal(x.up()[0].kids[0].kids[1].textContent, 'Private key copied. Clear your clipboard after pasting.');
  assert.deepEqual(x.timers, [], 'a timer is a clear nobody asked for');
});

test('Clear clipboard clears it, says so, and takes the card away', async () => {
  const x = harness();
  await x.ctx.copySecret(SECRET, 'Private key');
  await x.press('Clear clipboard');
  assert.deepEqual(x.writes, [SECRET, '']);
  assert.deepEqual(x.toasts, [['Clipboard cleared', 'success']]);
  assert.equal(x.up().length, 0);
});

test('a clear that failed says so and keeps the card', async () => {
  const x = harness();
  await x.ctx.copySecret(SECRET, 'Private key');
  x.ctx.refuse = true;
  await x.press('Clear clipboard');
  assert.deepEqual(x.writes, [SECRET]);
  assert.equal(x.toasts[0][1], 'error');
  assert.equal(x.up().length, 1, 'the secret is still there, so the way to clear it must be too');
  x.ctx.refuse = false;
  await x.press('Clear clipboard');
  assert.deepEqual(x.writes, [SECRET, '']);
});

test('Dismiss only puts the card away', async () => {
  const x = harness();
  await x.ctx.copySecret(SECRET, 'Private key');
  await x.press('Dismiss');
  assert.deepEqual(x.writes, [SECRET]);
  assert.equal(x.up().length, 0);
});

test('another copy has replaced the secret, so the card goes', async () => {
  const x = harness();
  await x.ctx.copySecret(SECRET, 'Private key');
  await x.ctx.copyPlain('npub1publicvalue');
  assert.equal(x.up().length, 0);
  await x.ctx.copySecret(SECRET, 'Private key');
  x.copyEvent();
  assert.equal(x.up().length, 0);
});

test('a copy that failed, or a selection of the secret itself, leaves the card up', async () => {
  const x = harness();
  await x.ctx.copySecret(SECRET, 'Private key');
  x.ctx.refuse = true;
  await assert.rejects(x.ctx.copyPlain('npub1publicvalue'));
  assert.equal(x.up().length, 1);
  x.ctx.anchor = { nodeType: 3, parentElement: { closest: (s) => (s === '.secret-box' ? {} : null) } };
  x.copyEvent();
  assert.equal(x.up().length, 1);
});

test('a second secret replaces the first card', async () => {
  const x = harness();
  await x.ctx.copySecret(SECRET, 'Private key');
  await x.ctx.copySecret('nostr+walletconnect://x', 'Connection');
  assert.equal(x.up().length, 1);
  assert.match(x.up()[0].kids[0].kids[1].textContent, /^Connection copied/);
});
