'use strict';

// THE BALANCE CARD, WHERE THERE IS NO ROOM FOR IT. In a short tab it starts slim, as the home
// screen's wallet row, a tap opens it, and it is full again once there is room. Scrolling slims it as before.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { startWithSites } = require('./helpers/sites.js');
const { pretendWallet } = require('./helpers/wallet.js');

const has = (c) => `document.querySelector('#tab-wallet .wallet-card').classList.contains('${c}')`;
const scroller = `document.querySelector('.content')`;

test('the balance card makes way in a short tab', { timeout: 100000 }, async (t) => {
  const w = pretendWallet('0a'.repeat(32), { balance: 59522 });
  w.history = Array.from({ length: 14 }, (_, i) => ({ type: 'incoming', amount: 21000, settled_at: 1700000000 + i, payment_hash: String(i).padStart(64, '0') }));
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const size = (height, name, width = 390) => x.screenshot(name && process.env.CARD_SHOTS ? path.join(process.env.CARD_SHOTS, name + '.png') : os.devNull, { width, height });
  const top = () => x.evaluate(`${scroller}.scrollTo(0, 0)`);
  try {
    const uri = w.connection(x.relay.url, '0c'.repeat(32));
    await x.message({ type: 'SIDECAR_SET_NWC', pubkey: x.me, uri, nwc: uri, connection: uri });
    await size(900);
    await x.reload(); await x.front();
    await x.evaluate(`document.getElementById('tabbtn-wallet').click()`);
    await x.waitFor(`document.querySelectorAll('#tab-wallet .tx-row').length > 5`, 20000);
    await x.waitFor(`!${has('compact')}`, 5000);

    // Room taken away, as the player does: slim at the top, with nothing held open below it.
    await size(480);
    await x.waitFor(`${has('compact')} && ${has('tight')}`, 5000);
    await size(480, 'card-tight'); await size(480, 'card-tight-320', 320);
    assert.equal(await x.evaluate(`document.querySelector('.wallet-spacer').offsetHeight`), 0);
    // The eye, Send and Receive are in the row, so the large pair is not drawn as well.
    const drawn = (sel) => x.evaluate(`[...document.querySelectorAll('#tab-wallet ${sel}')].filter((b) => b.offsetWidth).length`);
    assert.deepEqual([await drawn('.wallet-card button'), await drawn('.wallet-actions button')], [3, 0]);
    await x.evaluate(`document.querySelector('#tab-wallet .wallet-mini').click()`);
    await x.waitFor(`document.documentElement.classList.contains('modal-open')`, 5000);
    assert.equal(await x.evaluate(has('tight')), true, 'a button in the row does not open the card');
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Cancel').click()`);
    await x.waitFor(`!document.documentElement.classList.contains('modal-open')`, 5000);
    // A tap opens it in place.
    await x.evaluate(`document.querySelector('.wallet-card').click()`);
    assert.equal(await x.evaluate(has('compact')), false);
    assert.equal(await drawn('.wallet-actions button'), 2);
    // Scrolled past, it is slim without moving the page; back at the top it stays slim.
    await new Promise((r) => setTimeout(r, 300)); // its size eases
    const tall = await x.evaluate(`${scroller}.scrollHeight`);
    await x.evaluate(`${scroller}.scrollTo(0, 200)`);
    await x.waitFor(`${has('compact')} && !${has('tight')}`, 5000);
    await new Promise((r) => setTimeout(r, 300)); // its padding eases
    assert.ok(Math.abs(await x.evaluate(`${scroller}.scrollHeight`) - tall) <= 2);
    await top(); await x.waitFor(has('tight'), 5000);
    assert.equal(await drawn('.wallet-actions button'), 0);

    // Built while there is no room, it never shows full first.
    await x.evaluate(`document.getElementById('tabbtn-activity')?.click() || document.querySelector('.tab[data-tab="activity"]').click()`);
    await x.evaluate(`window.__full = 0; new MutationObserver(() => { const c = document.querySelector('#tab-wallet .wallet-card'); if (c && !c.classList.contains('compact')) __full++; }).observe(document.getElementById('tab-wallet'), { childList: true, subtree: true }); document.getElementById('tabbtn-wallet').click()`);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await x.evaluate('__full'), 0);

    // Room again, and it is full, and scrolling slims it as it always has.
    await size(900);
    await x.waitFor(`!${has('compact')}`, 5000);
    await size(700); await x.evaluate(`${scroller}.scrollTo(0, 200)`);
    await x.waitFor(`${has('compact')} && !${has('tight')}`, 5000);
    await top(); await x.waitFor(`!${has('compact')}`, 5000);
  } finally { await x.close(); }
});
