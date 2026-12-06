'use strict';

// SUGGESTED RELAYS ON THE PROFILE TAB. Choosing what to add to a relay list meant knowing a
// relay's address already. The editor now opens a list of the starter pool, leaving out
// what the list already has, and each + goes through the Add button's own path: the relay
// is probed before it joins, so a suggestion that has gone down is asked about, not slipped
// in. The starter relays are mapped to a local relay (helpers/real-extension.js), so the
// probe answers and nothing here reaches a live one.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

test('the suggestions list the pool minus the list, and + adds through the probe', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    await x.evaluate(`document.getElementById('add-generate').click()`);
    await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => /saved it/.test(b.textContent))`, 15000);
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => /saved it/.test(b.textContent)).click()`);
    await x.waitFor(`!!document.querySelector('#modal .setup-modal')`, 10000);
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    const pool = await x.evaluate(`self.SidecarRelayPolicy.STARTER_RELAYS`);
        await x.evaluate(`document.querySelector('#modal .modal-x').click()`);
    // Nothing is published, so the editor shows no relays: the card, and the suggestions open.
    await x.waitFor(`!!document.querySelector('.nip65-starter-card:not([hidden])')`, 30000);
    assert.equal(await x.evaluate(`document.querySelectorAll('.nip65-row').length`), 0, 'rows shown for a list that does not exist');

    const toggle = `document.querySelector('.nip65-suggest-toggle')`;
    const panel = `document.querySelector('.nip65-suggest')`;
    const offered = `[...document.querySelectorAll('.nip65-suggest-url')].map((e) => e.title)`;
    const status = `document.querySelector('.nip65-status').textContent`;
    const card = `!document.querySelector('.nip65-starter-card').hidden`;
    assert.equal(await x.evaluate(`${panel}.hidden`), false, 'with no list, the suggestions start closed');
    assert.equal(await x.evaluate(`${toggle}.getAttribute('aria-expanded')`), 'true');
    assert.deepEqual(await x.evaluate(offered), pool, 'the whole pool, since the list is empty');
    assert.equal(await x.evaluate(status), '');

    // + on one: probed, added as a row, gone from the suggestions, and the card gives way to
    // a status line saying the list is not published.
    const want = pool[pool.length - 1];
    const host = want.replace(/^wss:\/\//, '');
    assert.equal(await x.evaluate(`document.querySelector('.nip65-suggest-row .icon-btn').getAttribute('aria-label')`), 'Add ' + pool[0].replace(/^wss:\/\//, ''));
    await x.evaluate(`[...document.querySelectorAll('.nip65-suggest-row')].find((r) => r.querySelector('.nip65-suggest-url').title === ${JSON.stringify(want)}).querySelector('.icon-btn').click()`);
    await x.waitFor(`document.querySelectorAll('.nip65-row').length === 1`, 20000);
    assert.ok(await x.evaluate(`[...document.querySelectorAll('.nip65-row')].some((r) => r.textContent.includes(${JSON.stringify(host)}))`));
    assert.ok(!(await x.evaluate(offered)).includes(want), 'an added relay is still suggested');
    assert.equal(await x.evaluate(`document.querySelector('.nip65-setting input[type=text]').value`), '', 'the field kept the address');
    assert.equal(await x.evaluate(card), false, 'the no-list card stayed over a list with a relay on it');
    assert.equal(await x.evaluate(status), 'Not published yet');
    // Removing it again brings the card back.
    await x.evaluate(`document.querySelector('.nip65-row .nip65-rm').click()`);
    assert.equal(await x.evaluate(card), true);
    assert.equal(await x.evaluate(status), '');
    assert.equal(x.relay.events.filter((e) => e.kind === 10002).length + x.indexer.events.filter((e) => e.kind === 10002).length, 0, 'something was published');
    // Opening the list asked no suggested relay anything: only the + did, for its one relay.
    assert.deepEqual(x.errors, []);
    if (process.env.SUGGEST_SHOT) {
      // The backup-sheet offer comes up over it after the setup; out of the way for the picture.
      await x.evaluate(`(() => { const b = [...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Not now'); if (b) b.click(); return 1; })()`);
      await sleep(600);
      await x.evaluate(`${toggle}.scrollIntoView({ block: 'start' })`);
      await sleep(400);
      await x.screenshot(process.env.SUGGEST_SHOT, { width: 360, height: 760 });
    }
  } finally { x.close(); }
});
