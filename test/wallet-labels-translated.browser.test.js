'use strict';

// Two places that stayed English, or half-translated, in every other language: the Overview's
// wallet badges, and a zap's From row, which repeated the whole "Zap von daisy" after "Von".

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites } = require('./helpers/sites.js');
const { pretendWallet, zapRequest, signProfile } = require('./helpers/wallet.js');

const opts = { timeout: 120000 };
const tab = (n) => `document.querySelector('.tab[data-tab="${n}"]').click()`;

test('in German, the wallet badges are German and From holds only the name', opts, async (t) => {
  const sk = '0d'.repeat(32);
  const w = pretendWallet('0a'.repeat(32));
  w.history = [{ type: 'incoming', amount: 21000, description: zapRequest(sk), settled_at: Math.floor(Date.now() / 1000) - 60, payment_hash: 'ab'.repeat(32) }];
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const uri = w.connection(x.relay.url, '0c'.repeat(32));
    await x.message({ type: 'SIDECAR_SET_NWC', pubkey: x.me, uri, nwc: uri, connection: uri });
    for (const r of [x.relay, x.indexer]) r.events.push(signProfile(sk, { name: 'daisy' }));
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { language: 'de' } });
    await x.evaluate(`localStorage.setItem(SidecarI18n.CACHE_KEY, 'de')`);
    await x.reload();
    await x.evaluate(tab('accounts'));
    await x.waitFor(`!!document.querySelector('.account-stats')`, 15000);
    if (await x.evaluate(`document.querySelector('.account-stats').classList.contains('collapsed')`)) await x.evaluate(`document.querySelector('.account-stats-toggle').click()`);
    await x.waitFor(`document.querySelectorAll('.wallet-badge').length === 2`, 25000);
    assert.deepEqual(await x.evaluate(`[...document.querySelectorAll('.wallet-badge')].map((b) => b.textContent)`), ['Verbunden', 'Nicht gesichert']);

    await x.evaluate(tab('wallet'));
    await x.waitFor(`(document.querySelector('.tx-row .tx-name') || {}).textContent === 'Zap von daisy'`, 25000);
    await x.evaluate(`document.querySelector('.tx-row .tx-head').click()`);
    assert.equal(await x.evaluate(`document.querySelector('.tx-d-row .tx-d-val, .tx-d-row span:last-child').textContent`), 'daisy');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
