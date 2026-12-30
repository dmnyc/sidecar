'use strict';

// A BALANCE TOO LONG FOR ITS LINE IS SHORTENED, never broken over two and never rounded up: on
// the home screen's wallet row, the slim card and the full one. The exact amount is on hover,
// except while balances are hidden.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { startWithSites } = require('./helpers/sites.js');
const { pretendWallet } = require('./helpers/wallet.js');

test('a long balance is shortened to fit its line', { timeout: 100000 }, async (t) => {
  const w = pretendWallet('0a'.repeat(32), { balance: 1239999999999 });
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const size = (width, height) => x.screenshot(os.devNull, { width, height });
  const fig = (box) => x.evaluate(`(() => { const e = document.querySelector('${box}');
    return [e.textContent, e.title, e.offsetHeight < 60]; })()`);
  try {
    const uri = w.connection(x.relay.url, '0c'.repeat(32));
    await x.message({ type: 'SIDECAR_SET_NWC', pubkey: x.me, uri, nwc: uri, connection: uri });
    await size(320, 900);
    await x.reload(); await x.front();
    await x.waitFor(`(document.querySelector('.account-wallet-amt') || {}).textContent === '1.23T'`, 20000);
    assert.deepEqual(await fig('.account-wallet-amt'), ['1.23T', '1,239,999,999,999 sats', true]);

    await x.evaluate(`document.getElementById('tabbtn-wallet').click()`);
    await x.waitFor(`(document.querySelector('.wallet-card .wallet-balance') || {}).textContent === '1.23T'`, 20000);
    assert.deepEqual(await fig('.wallet-card .wallet-balance'), ['1.23T', '1,239,999,999,999 sats', true]);

    // Hidden, the hover says nothing about it.
    await x.evaluate(`document.querySelector('.wallet-card .wallet-eye').click()`);
    await x.waitFor(`document.getElementById('hidebalance-toggle').checked`, 5000);
    for (const box of ['.wallet-card .wallet-balance', '.account-wallet-amt']) assert.doesNotMatch((await fig(box))[1], /\d/, box);
    await x.evaluate(`document.querySelector('.wallet-card .wallet-eye').click()`);
    await x.waitFor(`document.querySelector('.wallet-card .wallet-balance').title.startsWith('1,239')`, 5000);

    // With room, the whole amount; narrow again, short again.
    await size(700, 900);
    await x.waitFor(`document.querySelector('.wallet-card .wallet-balance').textContent === '1,239,999,999,999'`, 5000);
    await size(320, 480); // slim
    await x.waitFor(`document.querySelector('.wallet-card').classList.contains('tight') && document.querySelector('.wallet-card .account-wallet-amt').textContent === '1.23T'`, 5000);

    // In BTC, places go first.
    await size(320, 900);
    await x.waitFor(`!document.querySelector('.wallet-card').classList.contains('compact')`, 5000);
    await x.evaluate(`document.querySelector('.wallet-card .wallet-balance').click()`);
    await x.waitFor(`document.querySelector('.wallet-card .wallet-balance').textContent === '12399.9999'`, 5000);
    assert.deepEqual(x.errors, []);
  } finally { await x.close(); }
});
