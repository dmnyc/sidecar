'use strict';

// SORTING THE BELL BY YOUR NETWORK IS EACH ACCOUNT'S CHOICE. Each account keeps its own
// network, so the switch that sorts the bell by it belongs to the account too: turning it
// off for one leaves it on for the others, Settings names whose it is, and an account that
// never chose keeps what the one shared switch said before. Against the REAL extension.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep, _internals: { SK } } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };
SK.other = '5e'.repeat(32);

const openSection = `(() => { const s = document.querySelector('[data-section="notifications"]'); if (!s.classList.contains('open')) s.querySelector('.settings-section-toggle').click(); })()`;

async function openSettings(x) {
  await x.reload();
  await x.evaluate(`document.getElementById('settings-btn').click()`); await sleep(800);
  await x.evaluate(openSection); await sleep(500);
  return x.evaluate(`({ on: document.getElementById('wotfilter-toggle').checked, head: ((document.getElementById('wotfilter-scope') || {}).textContent || '').trim() })`);
}

test('turning the network sort off for one account leaves it on for another', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const other = x.nt.pubkey('other');
    await x.message({ type: 'SIDECAR_ADD_ACCOUNT', secret: SK.other, name: 'Other' });
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });

    const mine = await openSettings(x);
    assert.equal(mine.on, true, 'the sort is not on by default');
    await x.evaluate(`document.getElementById('wotfilter-toggle').click()`); await sleep(400);

    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: other });
    const theirs = await openSettings(x);
    assert.equal(theirs.on, true, 'turning the sort off for one account turned it off for the other');
    // With more than one account, Settings says whose switch it is.
    assert.match(mine.head, /^Notifications for /);
    assert.equal(theirs.head, 'Notifications for Other');

    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    assert.equal((await openSettings(x)).on, false, 'the first account’s choice was not kept');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('an account that never chose keeps what the shared switch said before', opts, async (t) => {
  let x;
  try { x = await startExtension({ settings: { notifWotFilter: false } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    assert.equal((await openSettings(x)).on, false, 'the update turned the sort back on');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
