'use strict';

// The balance on the Send sheet, in the real extension with a pretend wallet: there with the
// sheet, kept up to date while it is open, gone while balances are hidden, and in sats whatever
// unit the balance is shown in.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites, sleep } = require('./helpers/sites.js');
const { pretendWallet } = require('./helpers/wallet.js');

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
    await x.waitFor(`(document.querySelector('.wallet-balance') || {}).textContent === '54,321'`, 20000);

    // Already known: there with the sheet, and the wallet is not asked again.
    const asked = w.asked;
    await x.evaluate(send);
    assert.equal(await x.evaluate(says(54321)), true);
    assert.match(await x.evaluate(`${LINE}.textContent`), /^Balance: 54,321 sats$/);
    await sleep(500);
    assert.equal(w.asked, asked, 'a fresh balance was asked for again');
    if (process.env.SHOTS) await x.screenshot(process.env.SHOTS + '/send.png');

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

    // In BTC on the wallet card, still sats here, where the amounts are typed in sats.
    await x.evaluate(`document.querySelector('.wallet-balance').click()`);
    await x.waitFor(`document.querySelector('.wallet-unit').textContent === 'BTC'`, 5000);
    await x.evaluate(send);
    assert.match(await x.evaluate(`${LINE}.textContent`), /^Balance: 60,000 sats$/);
    await x.evaluate(cancel);

    // From the pinned bar, on another tab, before this wallet has ever answered: no figure, and
    // no dash left behind once it is clear none is coming.
    w.silent = true;
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { pinBalanceBar: true } });
    await x.reload();
    await x.evaluate(`document.querySelector('.tab[data-tab="accounts"]').click()`);
    await x.waitFor(`document.getElementById('pinned-send').offsetParent`, 10000);
    await x.evaluate(`document.getElementById('pinned-send').click()`);
    assert.match(await x.evaluate(`${LINE}.textContent`), /···/);
    w.silent = false;
    await x.waitFor(`!${shown} || ${says(60000)}`, 45000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
