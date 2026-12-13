'use strict';

// "DRAFT SAVED" WHEN THE FULL-SIZE COMPOSER'S TAB IS CLOSED. The page saves as it goes and
// cannot speak once it is gone, so the side panel says it: a composer tab with something
// in its draft, closed in the panel's window, gets "Draft saved" in the panel. An empty
// one gets nothing.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };
const ED = '.compose-editor';

const toasts = `[...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent.trim())`;

async function openComposer(x) {
  const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
  for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
  await sleep(600);
  return tab;
}

test('closing the full-size composer with a draft in it says "Draft saved" in the panel, and an empty one says nothing', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();

    // Both tabs must share the panel's window for the panel to speak for them.
    const same = async (tab) => {
      const panelWin = await x.evaluate(`new Promise((r) => chrome.windows.getCurrent((w) => r(w.id)))`);
      const tabWin = await tab.evaluate(`new Promise((r) => chrome.windows.getCurrent((w) => r(w.id)))`);
      return panelWin === tabWin;
    };

    // 1. An empty composer, closed: nothing to say.
    const empty = await openComposer(x);
    assert.ok(await same(empty), 'the composer opened in another window than the panel');
    await sleep(500);
    await empty.close();
    await sleep(1500);
    assert.deepEqual((await x.evaluate(toasts)).filter((s) => s === 'Draft saved'), [], 'an empty draft was announced as saved');

    // 2. A composer with words in it, closed: the panel says the draft was kept.
    const tab = await openComposer(x);
    await tab.evaluate(`document.querySelector('${ED}').focus()`);
    await tab.type('A thought to finish later');
    // The page saves on a short debounce; let it land, as it would before anyone closes.
    let saved = '';
    for (let i = 0; i < 30 && !saved.includes('finish later'); i++) {
      await sleep(200);
      const all = (await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })).result || {};
      saved = Object.values(all).map((d) => (d && d.text) || '').join('|');
    }
    assert.match(saved, /finish later/, 'the draft never saved');
    await tab.close();
    await x.waitFor(`(${toasts}).includes('Draft saved')`, 5000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
