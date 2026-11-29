'use strict';

// A RELAY LOGIN FROM A TAB NOBODY IS LOOKING AT DOES NOT ASK FOR THE PIN. After a browser
// restart Sidecar is locked, and a client tab restored behind another, or on another desktop,
// asked for NIP-42 relay auth: an unlock window came up for a page nobody could see. Now
// that request is declined quietly, the same request from the tab in front still asks, and
// any card asked from a tab out of view says so and can bring it forward. Against the REAL
// extension.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };

const auth = (relay) => `window.nostr.signEvent({ kind: 22242, content: '', created_at: Math.floor(Date.now() / 1000), tags: [['relay', '${relay}'], ['challenge', 'abc123']] })`;
const pending = async (x) => ((await x.message({ type: 'SIDECAR_GET_PENDING' })) || {}).result || null;

async function sites() {
  const mk = () => new Promise((r) => { const s = http.createServer((q, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>client</title><p>client'); }); s.listen(0, '127.0.0.1', () => r(s)); });
  return [await mk(), await mk()];
}
// Retried: a page still loading can lose its context under the first ask.
async function ready(page) {
  for (let i = 0; i < 20; i++) {
    try { return await page.evaluate('new Promise((r) => { const t = setInterval(() => { if (window.nostr) { clearInterval(t); r(true); } }, 50); })'); } catch (_) { await sleep(250); }
  }
  throw new Error('the page never got window.nostr');
}

test('locked: a relay login from a tab out of view is declined quietly; from the tab in front it asks', opts, async (t) => {
  const [a, b] = await sites();
  let x;
  try { x = await startExtension(); } catch (e) { a.close(); b.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const back = await x.openPage(`http://127.0.0.1:${a.address().port}/`);
    await ready(back);
    const front = await x.openPage(`http://127.0.0.1:${b.address().port}/`);
    await ready(front);
    assert.equal(await back.evaluate('document.visibilityState'), 'hidden', 'the first tab is not behind the second, so this proves nothing');
    await x.message({ type: 'SIDECAR_LOCK' });

    // From the tab behind: an answer at once, and nothing waiting on a person.
    const t0 = Date.now();
    const r = await back.evaluate(`${auth('wss://relay.example')}.then(() => 'signed', (e) => 'refused: ' + e.message)`);
    assert.equal(r, 'refused: Sidecar is locked');
    assert.ok(Date.now() - t0 < 5000, 'it waited');
    assert.equal(await pending(x) && (await pending(x)).head ? 'a card' : 'none', 'none', 'a PIN card came up for a tab nobody can see');

    // From the tab in front: the PIN card, as before.
    await front.evaluate(`(window.__r = ${auth('wss://relay.example')}.then(() => 'signed', (e) => 'refused: ' + e.message), true)`);
    let p = null;
    for (let i = 0; i < 40 && !(p && p.head); i++) { await sleep(150); p = await pending(x); }
    assert.ok(p && p.head, 'the tab in front got no PIN card');
    assert.equal(p.head.data.hiddenTabId == null, true, 'the tab in front was called out of view');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); a.close(); b.close(); }
});

test('a card asked from a tab out of view says so, and Show tab brings it forward', opts, async (t) => {
  const [a, b] = await sites();
  let x;
  try { x = await startExtension(); } catch (e) { a.close(); b.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const back = await x.openPage(`http://127.0.0.1:${a.address().port}/`);
    await ready(back);
    const front = await x.openPage(`http://127.0.0.1:${b.address().port}/`);
    await ready(front);
    // A login from the tab behind: a card that always asks.
    await back.evaluate('window.nostr.getPublicKey().then(() => 0, () => 0)', { wait: false });
    let p = null;
    for (let i = 0; i < 40 && !(p && p.head); i++) { await sleep(150); p = await pending(x); }
    assert.ok(p && p.head, 'no card');
    assert.equal(typeof p.head.data.hiddenTabId, 'number', 'the card does not know it came from a tab out of view');

    const popup = await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${p.head.id}`);
    await popup.evaluate(`new Promise((r) => { const t = setInterval(() => { const e = document.getElementById('host-tab'); if (e && !e.classList.contains('hidden')) { clearInterval(t); r(true); } }, 50); })`);
    assert.match(await popup.evaluate(`document.getElementById('host-tab').textContent`), /From a tab that isn’t in view\..*Show tab/);
    await popup.evaluate(`document.getElementById('host-tab-show').click()`);
    let shown = '';
    for (let i = 0; i < 40 && shown !== 'visible'; i++) { await sleep(150); shown = await back.evaluate('document.visibilityState'); }
    assert.equal(shown, 'visible', 'Show tab did not bring the tab forward');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); a.close(); b.close(); }
});
