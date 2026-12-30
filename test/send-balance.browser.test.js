'use strict';

// The balance on the Send sheet, in the real extension with a pretend wallet: there with the
// sheet, kept up to date while it is open, gone while balances are hidden, and in sats whatever
// unit the balance is shown in.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites, sleep } = require('./helpers/sites.js');
const { pretendWallet } = require('./helpers/wallet.js');

// A bitcoin price without the network, for the figure in dollars.
const answerPrices = `(() => {
  const real = window.fetch;
  window.fetch = async (url, init) => /price/.test(String(url)) && !String(url).startsWith('chrome-extension')
    ? new Response(JSON.stringify({ USD: 100000, data: { amount: '100000' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    : real(url, init);
})()`;
const LINE = `document.querySelector('#modal .send-balance')`;
const shown = `(!!${LINE} && ${LINE}.offsetParent !== null)`;
const says = (n) => `${shown} && ${LINE}.textContent.replace(/\\D/g, '') === '${n}'`;
const cancel = `[...document.querySelectorAll('#modal .actions button')].pop().click()`;
const send = `document.querySelector('.wallet-actions .primary, #tab-wallet button.primary').click()`;

test('the Send sheet says what there is to send', { timeout: 120000 }, async (t) => {
  const w = pretendWallet('0a'.repeat(32), { balance: 54321 });
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const uri = w.connection(x.relay.url, '0c'.repeat(32));
    await x.message({ type: 'SIDECAR_SET_NWC', pubkey: x.me, uri, nwc: uri, connection: uri });
    await x.reload();
    await x.front();
    await x.evaluate(`document.querySelector('.tab[data-tab="wallet"]').click()`);
    await x.waitFor(`(document.querySelector('.wallet-card .wallet-balance') || {}).textContent === '54,321'`, 20000);

    // Already known: there with the sheet, and the wallet is not asked again.
    // Counted once the tab's own reads are in: the home row asks as the panel opens, and the tab after it.
    for (let last = -1; last !== w.asked;) { last = w.asked; await sleep(800); }
    const asked = w.asked;
    await x.evaluate(send);
    assert.equal(await x.evaluate(says(54321)), true);
    assert.match(await x.evaluate(`${LINE}.textContent`), /^Balance: 54,321 sats$/);
    await sleep(500);
    assert.equal(w.asked, asked, 'a fresh balance was asked for again');
    if (process.env.SHOTS) await x.screenshot(process.env.SHOTS + '/send.png');
    // The comment starts at two lines and grows until all of it is in view, then shrinks back.
    const box = `(() => { const e = document.querySelector('#modal .send-comment'); return [e.tagName, e.offsetHeight, e.scrollHeight <= e.clientHeight, e.value.length]; })()`;
    const say = (text) => x.evaluate(`(() => { const e = document.querySelector('#modal .send-comment'); e.focus(); e.select(); document.execCommand('insertText', false, ${JSON.stringify(text)}); })()`);
    // It is there once there is someone to pay.
    assert.equal((await x.evaluate(box))[1], 0, 'a comment was offered with nobody to pay');
    await x.evaluate(`(() => { const e = document.getElementById('send-to'); e.value = 'bea@pay.test'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(300);
    const empty = await x.evaluate(box);
    assert.ok(empty[0] === 'TEXTAREA' && empty[1] >= 60 && empty[1] < 80 && empty[2], empty.join());
    await say('Thank you for the lovely dinner, and for the drinks after it. 🍸⚡ '.repeat(5).slice(0, 280));
    const long = await x.evaluate(box);
    assert.ok(long[1] > empty[1] + 60 && long[2] && long[3] > 270, long.join());
    for (const width of [360, 320]) {
      await x.screenshot(process.env.SHOTS ? process.env.SHOTS + '/long-' + width + '.png' : require('node:os').devNull, { width, height: 760 });
      const [, height, whole] = await x.evaluate(box);
      assert.ok(whole && height > empty[1] + 60, width + ': ' + height);
      const tight = await x.evaluate(`(() => { const e = document.querySelector('#modal .send-comment'), c = e.cloneNode(); c.value = e.value; c.style.cssText = 'height:0;min-height:0;overflow:hidden;visibility:hidden;position:absolute;width:' + e.offsetWidth + 'px'; e.after(c); const n = c.scrollHeight; c.remove(); return e.clientHeight - n; })()`);
      assert.ok(Math.abs(tight) <= 2, width + ': ' + tight + 'px to spare');
    }
    // The buttons are still within reach when the panel is short.
    await x.screenshot(require('node:os').devNull, { width: 360, height: 460 });
    assert.equal(await x.evaluate(`(() => { const b = [...document.querySelectorAll('#modal .actions button')].pop(); b.scrollIntoView(); const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`), true);
    await x.screenshot(require('node:os').devNull, { width: 360, height: 760 });
    await say(' ');
    assert.equal((await x.evaluate(box))[1], empty[1]);

    // Money arriving while it is open.
    w.balance = 60000;
    await w.notify(x.relay, '0c'.repeat(32), 'payment_received', { amount: 5679000 });
    await x.waitFor(says(60000), 10000);

    // Hidden while it is open, and when it is opened again.
    await x.evaluate(`document.querySelector('.wallet-eye').click()`);
    await x.waitFor(`!${shown}`, 5000);
    await x.evaluate(cancel);
    await sleep(400);
    await x.evaluate(send);
    assert.equal(await x.evaluate(shown), false, 'a hidden balance was on the Send sheet');
    await x.evaluate(cancel);
    await sleep(400);
    await x.evaluate(`document.querySelector('.wallet-eye').click()`);

    // The two-arrow button steps through the units, back to where it began.
    const unit = `document.querySelector('.wallet-unit').textContent`;
    await x.evaluate(`document.querySelector('.wallet-units-btn').click()`);
    await x.waitFor(`${unit} === 'BTC'`, 5000);
    await x.evaluate(answerPrices);
    await x.evaluate(`document.querySelector('.wallet-units-btn').click()`);
    await x.waitFor(`${unit} === 'USD'`, 5000);
    await x.evaluate(`document.querySelector('.wallet-units-btn').click()`);
    await x.waitFor(`${unit} === 'sats'`, 5000);

    // In BTC on the wallet card, still sats here, where the amounts are typed in sats.
    await x.evaluate(`document.querySelector('.wallet-card .wallet-balance').click()`);
    await x.waitFor(`document.querySelector('.wallet-unit').textContent === 'BTC'`, 5000);
    await x.evaluate(send);
    assert.match(await x.evaluate(`${LINE}.textContent`), /^Balance: 60,000 sats$/);
    await x.evaluate(cancel);

    // From the active account's card, before this wallet has ever answered: no figure, and
    // no dash left behind once it is clear none is coming.
    w.silent = true;
    await x.reload();
    await x.evaluate(`document.querySelector('.tab[data-tab="accounts"]').click()`);
    await x.waitFor(`(document.querySelector('.account-wallet-btn') || {}).offsetParent`, 10000);
    await x.evaluate(`document.querySelector('.account-wallet-btn').click()`);
    assert.match(await x.evaluate(`${LINE}.textContent`), /···/);
    w.silent = false;
    await x.waitFor(`!${shown} || ${says(60000)}`, 45000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
