'use strict';

// AN UNTOUCHED TAB WRITES NOTHING. The full-size composer saved its draft every time the tab
// was hidden or closed, whether or not anything had been typed, so a draft posted or deleted
// in the panel while the tab sat open came straight back the moment you switched away. Text
// typed and not yet written (the 400ms debounce) is still saved when the tab is hidden.
//
//     node --test test/compose-untouched-draft.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
const stored = async (x) => (await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })).result || {};
async function until(tab, expr) {
  for (let i = 0; i < 60; i++) { if (await tab.evaluate(expr)) return; await sleep(250); }
  throw new Error('timed out: ' + expr);
}

test('a draft deleted in the panel stays deleted when the untouched tab is hidden or closed, and new typing is still saved', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text: 'Already posted', media: [], savedAt: Date.now() } } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await until(tab, `(document.querySelector('.compose-editor') || {}).innerText === 'Already posted' && !document.documentElement.classList.contains('compose-booting')`);
    await sleep(800);

    // Posted from the panel meanwhile: its slot is gone.
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} });
    await x.front(); // the tab is hidden
    await sleep(1200);
    assert.deepEqual(await stored(x), {}, 'hiding the untouched tab brought the deleted draft back');
    await tab.evaluate(`window.dispatchEvent(new Event('beforeunload'))`);
    await sleep(800);
    assert.deepEqual(await stored(x), {}, 'closing the untouched tab brought the deleted draft back');

    // Typed, then hidden inside the debounce: the new text is written.
    await tab.cdp('Page.bringToFront');
    await tab.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.getSelection().selectAllChildren(e); document.getSelection().collapseToEnd(); document.execCommand('insertText', false, ' and more'); return true; })()`);
    await x.front();
    await sleep(1200);
    assert.match(String((await stored(x))[pk] && (await stored(x))[pk].text), /Already posted and more/, 'text typed before the tab was hidden was not saved');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the panel composer closed untouched does not write back a draft posted elsewhere, and keeps an edit', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    const open = async () => {
      await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
      await x.evaluate(`document.getElementById('compose-note-btn').click()`);
      const resume = `[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Resume draft')`;
      await x.waitFor(`!!${resume} || !!document.querySelector('#modal .compose-editor')`);
      if (await x.evaluate(`!!${resume}`)) await x.evaluate(`${resume}.click()`);
      await x.waitFor(`!!document.querySelector('#modal .compose-editor')`);
      await sleep(800);
    };
    const close = () => x.evaluate(`document.querySelector('#modal .modal-x:not(.compose-expand)').click()`);
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text: 'Posted in the tab', media: [], savedAt: Date.now() } } });
    await open();
    assert.equal(await x.evaluate(`document.querySelector('#modal .compose-editor').innerText.trim()`), 'Posted in the tab');
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} }); // posted in the tab meanwhile
    await close();
    await sleep(1200);
    assert.deepEqual(await stored(x), {}, 'closing the untouched panel composer brought the posted draft back');

    // An edit made just before closing is still kept.
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text: 'Keep', media: [], savedAt: Date.now() } } });
    await open();
    await x.evaluate(`(() => { const e = document.querySelector('#modal .compose-editor'); e.focus(); document.getSelection().selectAllChildren(e); document.getSelection().collapseToEnd(); document.execCommand('insertText', false, ' this'); return true; })()`);
    await close();
    await sleep(1200);
    assert.match(String(((await stored(x))[pk] || {}).text), /Keep this/, 'an edit made before closing was lost');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// ONCE SAVED, AN EDIT IS NOT UNSAVED. The debounce's timer id outlived the save it ran, so
// after the first edit every hide or close counted as "something not yet written" and wrote
// the draft again, bringing back one posted or deleted elsewhere since.

test('the tab, edited and saved, does not write back a draft deleted in the panel when hidden', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text: 'Base', media: [], savedAt: Date.now() } } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await until(tab, `(document.querySelector('.compose-editor') || {}).innerText === 'Base' && !document.documentElement.classList.contains('compose-booting')`);
    await sleep(800);
    await tab.cdp('Page.bringToFront');
    await tab.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.getSelection().selectAllChildren(e); document.getSelection().collapseToEnd(); document.execCommand('insertText', false, ' edited'); return true; })()`);
    for (let i = 0; i < 40 && !/edited/.test(String(((await stored(x))[pk] || {}).text)); i++) await sleep(250);
    assert.match(String(((await stored(x))[pk] || {}).text), /Base edited/, 'the debounce did not save the edit');

    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} }); // posted from the panel meanwhile
    await x.front(); // the tab is hidden
    await sleep(1200);
    assert.deepEqual(await stored(x), {}, 'hiding the tab brought back a draft deleted after its edit was saved');
    await tab.evaluate(`window.dispatchEvent(new Event('beforeunload'))`);
    await sleep(800);
    assert.deepEqual(await stored(x), {}, 'closing the tab brought back a draft deleted after its edit was saved');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the panel composer, edited and saved, does not write back a draft posted elsewhere when closed', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text: 'Panel base', media: [], savedAt: Date.now() } } });
    await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
    await x.evaluate(`document.getElementById('compose-note-btn').click()`);
    const resume = `[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Resume draft')`;
    await x.waitFor(`!!${resume} || !!document.querySelector('#modal .compose-editor')`);
    if (await x.evaluate(`!!${resume}`)) await x.evaluate(`${resume}.click()`);
    await x.waitFor(`!!document.querySelector('#modal .compose-editor')`);
    await sleep(800);
    await x.evaluate(`(() => { const e = document.querySelector('#modal .compose-editor'); e.focus(); document.getSelection().selectAllChildren(e); document.getSelection().collapseToEnd(); document.execCommand('insertText', false, ' edited'); return true; })()`);
    for (let i = 0; i < 40 && !/edited/.test(String(((await stored(x))[pk] || {}).text)); i++) await sleep(250);
    assert.match(String(((await stored(x))[pk] || {}).text), /Panel base edited/, 'the debounce did not save the edit');

    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} }); // posted in the tab meanwhile
    await x.evaluate(`document.querySelector('#modal .modal-x:not(.compose-expand)').click()`);
    await sleep(1200);
    assert.deepEqual(await stored(x), {}, 'closing the panel composer brought back a draft posted after its edit was saved');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
