'use strict';

// The two wallet display settings, in the real extension with a pretend wallet: the balance, Send
// and Receive on the active account's card, and the profile pictures on zaps. Both are on unless
// turned off. SHOTS=<dir> also draws the card in every theme.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites, sleep } = require('./helpers/sites.js');
const { pretendWallet, zapRequest, pubOf, signProfile } = require('./helpers/wallet.js');

const opts = { timeout: 120000 };
const PIC = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const tab = (n) => `document.querySelector('.tab[data-tab="${n}"]').click()`;
const ROW = `document.querySelector('.account-wallet-open')`;
const shown = `(!!${ROW} && ${ROW}.offsetParent !== null)`;

async function start(t, { connection, history } = {}) {
  const w = pretendWallet('0a'.repeat(32), { balance: 54321 });
  if (history) w.history = history;
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) { t.skip(e.message); return null; } throw e; }
  const uri = (connection || ((c) => c))(w.connection(x.relay.url, '0c'.repeat(32)));
  await x.message({ type: 'SIDECAR_SET_NWC', pubkey: x.me, uri, nwc: uri, connection: uri });
  await x.reload();
  await x.front();
  await x.evaluate(tab('accounts'));
  await x.waitFor(`!!document.querySelector('.account-stats')`, 15000);
  if (await x.evaluate(`document.querySelector('.account-stats').classList.contains('collapsed')`)) await x.evaluate(`document.querySelector('.account-stats-toggle').click()`);
  await x.waitFor(`document.querySelectorAll('.wallet-badge').length > 0`, 20000);
  return { x, w };
}
// The way a person does it: Settings, the switch, and back.
async function flip(x, id) {
  await x.evaluate(`document.getElementById('settings-btn').click()`);
  await x.waitFor(`!document.getElementById('view-settings').classList.contains('hidden')`, 5000);
  await sleep(300);
  await x.evaluate(`document.getElementById('${id}').click()`);
  await sleep(200);
  await x.evaluate(`document.getElementById('settings-close').click()`);
  await x.waitFor(`!document.getElementById('view-main').classList.contains('hidden')`, 5000);
}

test('the active account shows its balance, Send and Receive, masked with the rest, and not while pinned', opts, async (t) => {
  const s = await start(t); if (!s) return;
  const { x } = s;
  const reads = `${shown} && ${ROW}.textContent.replace(/\\D/g, '') === '54321'`;
  try {
    await x.waitFor(reads, 20000);
    assert.match(await x.evaluate(`${ROW}.textContent`), /sats$/);

    // One card: the row and what is under it touch, at the same width, and nothing sticks out.
    const seam = await x.evaluate(`(() => {
      const row = document.querySelector('.item-active').getBoundingClientRect(), rest = document.querySelector('.account-stats').getBoundingClientRect();
      const el = document.querySelector('.account-stats');
      return { gap: Math.abs(rest.top - row.bottom), left: Math.abs(rest.left - row.left), right: Math.abs(rest.right - row.right), wide: el.scrollWidth - el.clientWidth };
    })()`);
    assert.ok(seam.gap < 0.6 && seam.left < 0.6 && seam.right < 0.6 && seam.wide <= 0, JSON.stringify(seam));

    // Folding the Overview leaves the wallet where it is.
    await x.evaluate(`document.querySelector('.account-stats-toggle').click()`);
    assert.equal(await x.evaluate(`document.querySelector('.account-stats-body').offsetParent === null`), true);
    assert.equal(await x.evaluate(shown), true, 'the wallet folded away with the Overview');
    await x.evaluate(`document.querySelector('.account-stats-toggle').click()`);

    // Send and Receive open their sheets.
    for (const n of [0, 1]) {
      await x.evaluate(`document.querySelectorAll('.account-wallet-btn')[${n}].click()`);
      await x.waitFor(`document.querySelector('#modal h3') && document.querySelector('#modal h3').textContent.startsWith(document.querySelectorAll('.account-wallet-btn')[${n}].title)`, 8000);
      await x.evaluate(`document.querySelector('#modal .modal-x, #modal .ghost').click()`);
      await x.waitFor(`document.querySelector('#modal').closest('.hidden') !== null`, 5000);
    }

    // Plain, with its unit; the theme's numerals are the Wallet tab's.
    assert.deepEqual(await x.evaluate(`[${ROW}.querySelector('.account-wallet-unit').textContent, ${ROW}.querySelectorAll('.bal-glyph').length]`), ['sats', 0]);

    // The eye covers it here, and Settings knows.
    const figure = `getComputedStyle(${ROW}.querySelector('.account-wallet-amt')).visibility`;
    assert.equal(await x.evaluate(figure), 'visible');
    await x.evaluate(`document.querySelector('.account-wallet .wallet-eye').click()`);
    await x.waitFor(`${figure} === 'hidden' && document.getElementById('hidebalance-toggle').checked`, 5000);
    await x.evaluate(`document.querySelector('.account-wallet .wallet-eye').click()`);
    await x.waitFor(`${figure} === 'visible'`, 5000);

    if (process.env.SHOTS) {
      const themes = (process.env.THEMES || '').split(',').filter(Boolean);
      for (const th of themes) {
        await x.evaluate(`document.documentElement.setAttribute('data-theme', '${th}')`);
        await sleep(500);
        await x.screenshot(process.env.SHOTS + '/' + th + '.png', { width: +process.env.WIDTH || 360, height: 620 });
      }
    }

    // Turned off, it stays off when the panel is opened again.
    await flip(x, 'walletcard-toggle');
    await x.waitFor(`!${shown}`, 5000);
    await x.reload();
    await x.evaluate(tab('accounts'));
    await x.waitFor(`!!document.querySelector('.account-stats')`, 15000);
    await sleep(1500);
    assert.equal(await x.evaluate(shown), false, 'it came back on its own');
    await flip(x, 'walletcard-toggle');
    await x.waitFor(reads, 15000);

    await x.evaluate(`${ROW}.click()`);
    assert.equal(await x.evaluate(`document.querySelector('.tab.active').dataset.tab`), 'wallet');

    // No wallet, no line.
    await x.message({ type: 'SIDECAR_CLEAR_NWC', pubkey: x.me });
    await x.evaluate(tab('accounts'));
    await x.waitFor(`!${shown}`, 5000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('turning zap pictures off leaves the arrow and the name, and on brings the picture back', opts, async (t) => {
  const sk = '0d'.repeat(32);
  const now = Math.floor(Date.now() / 1000);
  const s = await start(t, { history: [{ type: 'incoming', amount: 21000, description: zapRequest(sk), settled_at: now - 60, payment_hash: 'ab'.repeat(32) }] });
  if (!s) return;
  const { x } = s;
  try {
    x.relay.events.push(signProfile(sk, { name: 'daisy', picture: PIC }));
    x.indexer.events.push(signProfile(sk, { name: 'daisy', picture: PIC }));
    await x.evaluate(tab('wallet'));
    const icon = `document.querySelector('.tx-row .tx-icon')`;
    await x.waitFor(`!!${icon} && ${icon}.classList.contains('has-av') && /daisy/.test(document.querySelector('.tx-row .tx-name').textContent)`, 25000);
    await flip(x, 'zappictures-toggle');
    await x.waitFor(`!${icon}.classList.contains('has-av')`, 5000);
    assert.equal(await x.evaluate(`${icon}.querySelectorAll('img, .tx-dir').length`), 0);
    assert.equal(await x.evaluate(`${icon}.querySelectorAll('svg').length`), 1);
    assert.match(await x.evaluate(`document.querySelector('.tx-row .tx-name').textContent`), /daisy/);
    // A fresh list keeps to it.
    await x.reload();
    await x.evaluate(tab('wallet'));
    await x.waitFor(`/daisy/.test((document.querySelector('.tx-row .tx-name') || {}).textContent || '')`, 25000);
    await sleep(500);
    assert.equal(await x.evaluate(`${icon}.classList.contains('has-av')`), false, 'the picture came back on its own');
    await flip(x, 'zappictures-toggle');
    await x.waitFor(`${icon}.classList.contains('has-av')`, 5000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the wallet row does not wait to be told there is a wallet: it is there with the account, its balance to come', opts, async (t) => {
  const s = await start(t); if (!s) return;
  const { x } = s;
  try {
    const added = await x.message({ type: 'SIDECAR_ADD_ACCOUNT', generate: true, name: 'Second' });
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: added.result.pubkey });
    await x.reload(); await x.front();
    await x.waitFor(`document.querySelectorAll('#tab-accounts .item').length === 2 && document.querySelector('.account-wallet')`, 15000);
    await sleep(500);
    assert.equal(await x.evaluate(shown), false, 'a row for an account with no wallet');
    // Nothing the panel asks about a wallet is answered.
    await x.evaluate(`(() => { const send = chrome.runtime.sendMessage.bind(chrome.runtime); chrome.runtime.sendMessage = (m, ...rest) => (/^SIDECAR_(HAS|GET)_NWC$/.test(m.type) ? new Promise(() => {}) : send(m, ...rest)); })()`);
    const press = `document.querySelector('#tab-accounts .item:not(.item-active) .item-main').click()`;
    await x.evaluate(press); await sleep(700); await x.evaluate(press); // and again to confirm
    await x.waitFor(shown, 5000);
    assert.deepEqual(await x.evaluate(`[document.querySelector('.account-wallet-amt').textContent, document.querySelectorAll('.account-wallet button').length]`), ['…', 4]);
    if (process.env.WAITING) await x.screenshot(process.env.WAITING, { width: 360, height: 640 });
  } finally { x.close(); }
});
