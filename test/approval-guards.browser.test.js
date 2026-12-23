'use strict';

// Four ways a site used to get a yes nobody gave it, in the real extension with a pretend wallet:
// a forgotten site's budget, a removed account's trust, and a double-click on either card.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites, sleep } = require('./helpers/sites.js');
const { pretendWallet, invoice } = require('./helpers/wallet.js');

const opts = { timeout: 120000 };
const pay = (n) => `window.webln.enable().then(() => window.webln.sendPayment('${invoice(n)}'))`;
const note = (text) => `window.nostr.signEvent({ kind: 1, content: '${text}', tags: [], created_at: Math.floor(Date.now() / 1000) })`;

async function start(t) {
  const w = pretendWallet('0a'.repeat(32));
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) { t.skip(e.message); return null; } throw e; }
  const uri = w.connection(x.relay.url, '0c'.repeat(32));
  await x.message({ type: 'SIDECAR_SET_NWC', pubkey: x.me, uri, nwc: uri, connection: uri });
  await x.reload();
  const page = await x.openPage('https://one.test/');
  await x.front();
  const head = async () => (await x.ok({ type: 'SIDECAR_GET_PENDING' })).head;
  // 'asked' when a card came up (and is turned down), 'silent' when the page got its answer without one.
  const outcome = async (expression) => {
    const answer = await x.ask(page, expression);
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(50)) {
      if (await head()) { await x.message({ type: 'SIDECAR_REJECT_ALL_PENDING' }); await answer(); return 'asked'; }
      const r = await page.evaluate('window.__r');
      if (r) return r.error || 'silent';
    }
    return 'nothing';
  };
  const signedIn = await x.ask(page, 'window.nostr.getPublicKey()');
  for (let h; !(h = await head()); await sleep(50)) { /* the login card */ }
  await x.message({ type: 'SIDECAR_PROMPT_RESULT', id: (await head()).id, action: 'once', extra: {} });
  await signedIn();
  return { x, w, page, head, outcome };
}

test('a forgotten site loses its budget and wallet reading; a removed account loses its trust', opts, async (t) => {
  const s = await start(t); if (!s) return;
  const { x, w, outcome, head, page } = s;
  try {
    await x.ok({ type: 'SIDECAR_SET_BUDGET', host: 'one.test', budgetSats: 1000, perPaymentSats: 0 });
    assert.equal(await outcome(pay(10)), 'silent', 'a budget still pays without a card');
    const read = await x.ask(page, 'window.webln.getBalance()');
    for (let i = 0; i < 100 && !(await head()); i++) await sleep(50);
    await x.message({ type: 'SIDECAR_PROMPT_RESULT', id: (await head()).id, action: 'once', extra: {} });
    await read();
    assert.equal(await outcome('window.webln.getBalance()'), 'silent');
    await x.ok({ type: 'SIDECAR_REMOVE_HOST', host: 'one.test' });
    w.paid.length = 0;
    assert.equal(await outcome(pay(11)), 'asked', 'a forgotten site spent from its old budget');
    assert.equal(w.paid.length, 0);
    assert.equal(await outcome('window.webln.getBalance()'), 'asked', 'a forgotten site read the balance');

    await x.ok({ type: 'SIDECAR_SET_LEVEL', host: 'one.test', level: 'trusted' });
    assert.equal(await outcome(note('trusted')), 'silent');
    await x.ok({ type: 'SIDECAR_REMOVE_SITE_ACCOUNT', host: 'one.test', pubkey: x.me });
    assert.equal(await outcome(note('removed')), 'asked', 'a removed account stayed trusted');
  } finally { x.close(); }
});

test('a double-click on a payment answers one card, in the panel and in the popup', opts, async (t) => {
  const s = await start(t); if (!s) return;
  const { x, w, page, head } = s;
  try {
    const click = async (tab, id, n) => {
      const [cx, cy] = await tab.evaluate(`(() => { const b = document.getElementById('${id}').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await tab.cdp('Input.dispatchMouseEvent', { type, x: cx, y: cy, button: 'left', clickCount: n });
    };
    const attach = async (part) => x.attachTarget((await x.targets()).find((g) => g.url.includes(part)).targetId);
    const panel = await attach('sidepanel.html');
    // Two payments waiting, so the second card takes the first one's place under the pointer.
    const two = async () => {
      w.paid.length = 0;
      await page.evaluate(`(${pay(10)}).catch(() => {}); setTimeout(() => (${pay(4999)}).catch(() => {}), 300); 0`);
      await x.waitFor(`document.getElementById('approval-allow').offsetParent`);
      await sleep(900);
    };
    await two();
    const first = (await head()).id;
    await click(panel, 'approval-allow', 1);
    for (let i = 0; i < 60; i++) { const h = await head(); if (h && h.id !== first) break; await sleep(25); }
    await x.waitFor(`/4,999/.test(document.getElementById('approval-allow').textContent)`);
    await click(panel, 'approval-allow', 2);
    await sleep(900);
    assert.equal(w.paid.length, 1, 'the second click paid the next card');
    await click(panel, 'approval-allow', 1);
    for (let i = 0; i < 60 && w.paid.length < 2; i++) await sleep(50);
    assert.equal(w.paid.length, 2, 'a deliberate press still pays');

    // The large payment's two presses are not one double-click, and the popup holds the same way.
    w.paid.length = 0;
    await page.evaluate(`(${pay(6000)}).catch(() => {}); 0`);
    await x.waitFor(`document.getElementById('approval-allow').offsetParent`);
    const { id } = await head();
    await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${encodeURIComponent(id)}`);
    const popup = await attach('prompt.html');
    await popup.waitFor(`document.getElementById('allow').offsetParent && document.getElementById('allow').textContent.trim()`);
    await popup.cdp('Page.bringToFront');
    const words = () => popup.evaluate(`document.getElementById('allow').textContent.trim()`);
    await sleep(900);
    const before = await words();
    await click(popup, 'allow', 1);
    const armed = await words();
    assert.notEqual(armed, before, 'the first press asks for the second');
    await click(popup, 'allow', 2);
    await sleep(500);
    assert.equal(w.paid.length, 0, 'a double-click confirmed a large payment');
    await sleep(500);
    await click(popup, 'allow', 1);
    for (let i = 0; i < 60 && !w.paid.length; i++) await sleep(50);
    assert.equal(w.paid.length, 1, 'the second press, taken on its own, pays');
  } finally { x.close(); }
});
