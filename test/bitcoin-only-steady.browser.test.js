'use strict';

// The wallet card while the chart button says "1 BTC = 1 BTC", in the real extension: in every
// theme the card, its label, its unit and its buttons stay where they were.
// SHOTS=<dir> also draws both.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startWithSites } = require('./helpers/sites.js');
const { pretendWallet } = require('./helpers/wallet.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const THEMES = fs.readdirSync(path.join(__dirname, '..', 'themes')).filter((f) => f.endsWith('.css') && f !== 'patterns.css').map((f) => f.slice(0, -4));

test('the wallet card does not move while it says Bitcoin only', { timeout: 120000 }, async (t) => {
  const w = pretendWallet('0a'.repeat(32), { balance: 54321 });
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const uri = w.connection(x.relay.url, '0c'.repeat(32));
    await x.message({ type: 'SIDECAR_SET_NWC', pubkey: x.me, uri, nwc: uri, connection: uri });
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { fiatDisabled: true } });
    await x.screenshot(require('node:os').devNull, { width: 360, height: 900 }); // room for the full card, which says it
    await x.reload();
    await x.front();
    await x.evaluate(`document.querySelector('.tab[data-tab="wallet"]').click()`);
    await x.waitFor(`(document.querySelector('.wallet-card .wallet-balance') || {}).textContent === '54,321'`, 20000);
    const places = `(() => { const c = document.querySelector('.wallet-card').getBoundingClientRect();
      return [c.height, ...['.wallet-bal-label', '.wallet-unit', '.wallet-units-btn'].map((s) => document.querySelector(s).getBoundingClientRect().top - c.top)].map((n) => Math.round(n * 2) / 2); })()`;
    const press = () => x.evaluate(`document.querySelector('.wallet-chart-btn').click()`);
    if (process.env.SHOTS) await x.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style>.fab,#first-post-balloon,#dev-badge,[class*=settings-sync-notice]{display:none!important}</style>')`);
    const moved = [];
    for (const th of THEMES) {
      await x.evaluate(`document.documentElement.setAttribute('data-theme', '${th}')`);
      await wait(350); // its face, and the size transition
      const before = await x.evaluate(places);
      if (process.env.SHOTS && th === 'borealis') await x.screenshot(process.env.SHOTS + '/before.png', { width: 360, height: 900 });
      await press();
      assert.equal(await x.evaluate(`document.querySelector('.wallet-card .wallet-balance').classList.contains('btc-joke')`), true, th);
      await wait(250);
      const during = await x.evaluate(places);
      if (process.env.SHOTS && th === 'borealis') await x.screenshot(process.env.SHOTS + '/during.png', { width: 360, height: 900 });
      if (during.some((n, i) => Math.abs(n - before[i]) > 1)) moved.push(th + ' ' + before + ' -> ' + during);
      if (await x.evaluate(`document.querySelector('.wallet-card .wallet-balance').classList.contains('btc-joke')`)) await press();
    }
    assert.deepEqual(moved, []);

    // Borealis stands every figure on water: the Bitcoin-only line has its reflection as the
    // balance does, and keeps it while balances are hidden, when the balance's own is gone.
    await x.evaluate(`document.documentElement.setAttribute('data-theme', 'borealis')`);
    const water = `(() => { const g = document.querySelector('.wallet-card .wallet-balance .bal-glyph'); if (!g) return 'no figure';
      const c = getComputedStyle(g, '::after'); return c.display !== 'none' && c.content.includes(g.textContent) && c.filter.includes('borealis-reflection-water'); })()`;
    assert.equal(await x.evaluate(water), true, 'the balance');
    await press();
    assert.equal(await x.evaluate(water), true, 'Bitcoin only');
    await press();
    await x.evaluate(`document.querySelector('.wallet-card').parentElement.classList.add('balances-hidden')`);
    assert.equal(await x.evaluate(water), false, 'the hidden balance');
    await press();
    assert.equal(await x.evaluate(water), true, 'Bitcoin only, balances hidden');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
