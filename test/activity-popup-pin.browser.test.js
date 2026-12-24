'use strict';

// In the real extension: a burst of signatures is all in Activity, an approval window whose
// place Chrome refuses still opens, and a PIN changed as Sidecar locks leaves it able to sign.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites, sleep, PIN } = require('./helpers/sites.js');

const opts = { timeout: 120000 };
const note = (text) => `window.nostr.signEvent({ kind: 1, content: '${text}', tags: [], created_at: Math.floor(Date.now() / 1000) })`;

test('a burst of signatures is all in Activity; a refused window place still opens; a PIN changed while locked can sign', opts, async (t) => {
  let x;
  try { x = await startWithSites(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const page = await x.openPage('https://one.test/');
    await x.front();
    const login = await x.ask(page, 'window.nostr.getPublicKey()');
    await x.waitFor(`document.getElementById('approval-allow').offsetParent`);
    await sleep(900);
    await x.evaluate(`document.getElementById('approval-trust').click()`);
    assert.ok((await login()).ok);

    await x.ok({ type: 'SIDECAR_CLEAR_ACTIVITY' });
    const burst = await (await x.ask(page, `Promise.all(Array.from({ length: 20 }, (_, i) => window.nostr.signEvent({ kind: 1, content: 'note ' + i, tags: [], created_at: Math.floor(Date.now() / 1000) }))).then((r) => r.length)`))();
    assert.equal(burst.ok, 20);
    await sleep(500);
    const list = await x.ok({ type: 'SIDECAR_GET_ACTIVITY' });
    assert.equal(list.filter((e) => e.method === 'signEvent').length, 20, 'signatures are missing from Activity');

    // Far off every screen, which Chrome refuses.
    const sw = await x.attachTarget((await x.targets()).find((g) => g.type === 'service_worker' && g.url.includes(x.extId)).targetId);
    const id = await sw.evaluate(`(async () => {
      const was = popupPlacement; popupPlacement = async () => ({ left: -30000, top: -30000 });
      try { await createPopup(chrome.runtime.getURL('help.html?window'), null); } finally { popupPlacement = was; }
      const id = popupWindowId; popupWindowId = null; return id;
    })()`);
    assert.equal(typeof id, 'number', 'the approval window never opened');
    assert.ok((await x.targets()).some((g) => g.url.includes('help.html?window')));

    await x.ok({ type: 'SIDECAR_LOCK' });
    await x.ok({ type: 'SIDECAR_CHANGE_PIN', oldPin: PIN, newPin: 'newtestpin77' });
    assert.equal((await x.ok({ type: 'SIDECAR_GET_STATE' })).locked, false);
    await x.front();
    const signed = await (await x.ask(page, note('after the new PIN')))();
    assert.ok(signed.ok && signed.ok.sig, 'counted as unlocked but could not sign: ' + JSON.stringify(signed));
    // And a wrong old PIN while locked changes nothing.
    await x.ok({ type: 'SIDECAR_LOCK' });
    assert.equal((await x.message({ type: 'SIDECAR_CHANGE_PIN', oldPin: 'wrongpin0000', newPin: 'another55555' })).ok, false);
    assert.equal((await x.ok({ type: 'SIDECAR_GET_STATE' })).locked, true);
    assert.equal((await x.ok({ type: 'SIDECAR_UNLOCK', pin: 'newtestpin77' })).status, 'ok');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
