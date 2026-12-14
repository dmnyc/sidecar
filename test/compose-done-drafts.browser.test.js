'use strict';

// The full-size composer's receipt leads to Saved drafts: beside Write another, Open saved
// drafts starts the page over on its list, as the panel's "Open saved drafts" does. The
// relay side is stood in for, as in longform-publish.browser.test.js.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 90000 };

const ready = `!!document.querySelector('.compose-editor') && !!window.SidecarLongform && !!window.SidecarComposePublish && !document.documentElement.classList.contains('compose-booting')`;
const STUB = `(() => {
  const api = window.SidecarComposePublish;
  api.findOwn = async () => [];
  api.send = async (template) => ({ signed: { ...template, id: 'f'.repeat(64), pubkey: api.pubkey() }, report: { accepted: ['wss://relay.example/'], failed: [], total: 1 } });
})()`;
const type = (sel, text) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); document.execCommand('insertText', false, ${JSON.stringify(text)}); })()`;

test('the receipt opens Saved drafts on a fresh page', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    for (let i = 0; i < 60 && !(await tab.evaluate(ready)); i++) await sleep(250);
    await sleep(500);
    await tab.evaluate(STUB);
    await tab.evaluate(`[...document.querySelectorAll('.compose-mode')].find((b) => b.textContent.trim() === 'Article').click()`);
    await tab.evaluate(type('.lf-article .lf-title', 'A title'));
    await tab.evaluate(type('.lf-article .lf-body', 'Some words.'));
    await sleep(200);
    await tab.evaluate(`document.getElementById('compose-post').click()`);
    for (let i = 0; i < 40 && (await tab.evaluate(`document.getElementById('compose-countdown').classList.contains('hidden')`)); i++) await sleep(100);
    await tab.evaluate(`[...document.querySelectorAll('#compose-countdown button')].find((b) => b.textContent === 'Publish').click()`);
    for (let i = 0; i < 40 && !(await tab.evaluate(`!!document.querySelector('.compose-done-drafts')`)); i++) await sleep(150);

    // Both ways on, in one row, Write another first.
    assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll('.compose-done-more button')].map((b) => b.textContent)`), ['Write another', 'Open saved drafts']);
    await tab.evaluate(`window.__receiptPage = true`);
    await tab.evaluate(`document.querySelector('.compose-done-drafts').click()`);

    // A fresh page (the marker set on the old one is gone), on the list, the receipt gone.
    let fresh = false;
    for (let i = 0; i < 60 && !fresh; i++) {
      await sleep(250);
      try { fresh = await tab.evaluate(`!window.__receiptPage && (${ready})`); } catch (_) { /* mid-reload */ }
    }
    assert.ok(fresh, 'the page did not start over');
    await sleep(900);
    assert.equal(await tab.evaluate(`document.getElementById('compose-drafts-pane').classList.contains('hidden')`), false, 'Saved drafts is not showing');
    assert.equal(await tab.evaluate(`!!document.querySelector('.compose-done')`), false, 'the receipt is still up');
    assert.equal(await tab.evaluate(`document.querySelector('#compose-drafts-pane .drafts-back').textContent.trim()`), 'Go to composer');
    // The marker leaves the address, so a reload comes back to the composer.
    assert.equal(await tab.evaluate(`location.hash`), '');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
