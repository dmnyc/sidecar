'use strict';

// On this day waits for the first account. Its Post this opens the composer, which has no one
// to post as before an account exists, and on the welcome screen the card sat where the
// "Keystore created" toast lands. Against the REAL extension: a fresh keystore with no account
// shows no card even with an entry for today, and the first account brings it in.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

// An entry for today, whatever today is, so the test does not depend on the calendar.
const PIN_TODAY = `(() => {
  const list = window.SIDECAR_ON_THIS_DAY;
  const now = new Date();
  list[String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0')] =
    [{ year: 1520, text: 'Magellan sailed out of his treacherous strait and reached the open waters of the Pacific.' }];
  const toggle = document.getElementById('otd-toggle');
  toggle.checked = true; toggle.dispatchEvent(new Event('change'));
})()`;
const card = (x) => x.evaluate(`(() => { const o = document.getElementById('otd'); return { shown: !o.classList.contains('hidden'), text: o.textContent }; })()`);

test('On this day stays off the welcome screen until the first account exists', opts, async (t) => {
  let x;
  try { x = await startExtension({ bare: true }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.waitFor(`!document.getElementById('view-onboarding').classList.contains('hidden')`, 15000);
    await x.evaluate(`(() => {
      const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
      set('ob-pin', 'correct horse 42'); set('ob-pin2', 'correct horse 42');
      document.getElementById('ob-submit').click();
    })()`);
    await x.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'OK, got it')`, 15000);
    await x.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'OK, got it').click()`);
    await x.waitFor(`!document.getElementById('add-generate').closest('.add-actions').classList.contains('hidden')`, 15000);

    await x.evaluate(PIN_TODAY);
    await sleep(300);
    assert.deepEqual(await card(x), { shown: false, text: '' }, 'the welcome screen shows On this day');

    const r = await x.message({ type: 'SIDECAR_ADD_ACCOUNT', secret: '07'.repeat(32) });
    assert.ok(r && r.ok, JSON.stringify(r));
    await x.waitFor(`document.querySelectorAll('#account-list .item[data-pubkey]').length === 1`, 30000);
    await sleep(300);
    const after = await card(x);
    assert.equal(after.shown, true, 'the first account does not bring On this day in');
    assert.match(after.text, /Magellan/);
    assert.deepEqual(x.errors, []);
  } finally {
    x.close();
  }
});
