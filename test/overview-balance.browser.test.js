'use strict';

// The two wallet display settings, in the real extension with a pretend wallet: the balance in
// the Overview (off unless asked for) and the profile pictures on zaps (on unless turned off).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites, sleep } = require('./helpers/sites.js');
const { pretendWallet, zapRequest, pubOf, signProfile } = require('./helpers/wallet.js');

const opts = { timeout: 120000 };
const PIC = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const tab = (n) => `document.querySelector('.tab[data-tab="${n}"]').click()`;
const ROW = `document.querySelector('.overview-balance')`;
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

test('the balance is in the Overview only when asked for, masked with the rest, and gone while pinned', opts, async (t) => {
  const s = await start(t); if (!s) return;
  const { x, w } = s;
  try {
    assert.equal(await x.evaluate(shown), false, 'shown without being asked for');
    assert.equal(w.asked, 0, 'the wallet was asked for a balance nobody shows');

    await flip(x, 'overviewbalance-toggle');
    await x.waitFor(`${shown} && ${ROW}.textContent.replace(/\\D/g, '') === '54321'`, 15000);
    assert.match(await x.evaluate(`${ROW}.textContent`), /sats$/);
    assert.equal((await x.ok({ type: 'SIDECAR_GET_SETTINGS' })).overviewBalance, true);

    // It is still there after the panel is opened again.
    await x.reload();
    await x.evaluate(tab('accounts'));
    await x.waitFor(`${shown} && ${ROW}.textContent.replace(/\\D/g, '') === '54321'`, 20000);
    assert.ok(await x.evaluate(`document.querySelector('.account-stats-body').scrollWidth <= document.querySelector('.account-stats-body').clientWidth`));
    if (process.env.SHOT) await x.screenshot(process.env.SHOT);

    // Hide balances covers it.
    const figure = `getComputedStyle(${ROW}.querySelector('.overview-balance-amt')).visibility`;
    assert.equal(await x.evaluate(figure), 'visible');
    await flip(x, 'hidebalance-toggle');
    await x.waitFor(`${figure} === 'hidden'`, 5000);
    await flip(x, 'hidebalance-toggle');
    await x.waitFor(`${figure} === 'visible'`, 5000);

    // The pinned bar shows the same figure, so the row steps aside for it.
    await flip(x, 'pinbalance-toggle');
    await x.waitFor(`!${shown}`, 5000);
    await flip(x, 'pinbalance-toggle');
    await x.waitFor(shown, 5000);

    await x.evaluate(`${ROW}.click()`);
    assert.equal(await x.evaluate(`document.querySelector('.tab.active').dataset.tab`), 'wallet');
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
