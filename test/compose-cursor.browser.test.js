'use strict';

// A NOTE OPENS READY TO TYPE. The panel's composer focused its editor while its sheet was still
// hidden, which does nothing, so every new note needed a click first. Real typing, after no click.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

test('typing goes into a note as soon as it opens', { skip: CHROME ? false : 'no Chrome found', timeout: 120000 }, async (t) => {
  let ext;
  try { ext = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const x = await ext.openPage(`chrome-extension://${ext.extId}/sidepanel.html`);
    x.waitFor = async (cond, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await x.evaluate(`!!(${cond})`)) return; throw new Error('never: ' + cond); };
    await x.viewport({ width: 360, height: 780, scale: 1 });
    await x.waitFor(`!!document.getElementById('compose-fab') && !document.getElementById('view-main').classList.contains('hidden')`, 10000);
    await sleep(800);
    const ED = `document.querySelector('#modal .compose-editor')`;
    const type = (text) => x.cdp('Input.insertText', { text });
    const text = () => x.evaluate(`SidecarCore.serializeEditor(${ED})`);
    const open = async () => { await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400); await x.evaluate(`document.getElementById('compose-note-btn').click()`); };
    const shut = async () => { await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent.trim() === 'Cancel').click()`); await x.waitFor(`!${ED}`, 5000); await sleep(300); };

    await open(); await x.waitFor(ED, 5000); await sleep(200);
    const first = await text(); // a new account's first note comes with words of its own
    await type(' Hello'); assert.equal(await text(), first + ' Hello');
    await sleep(700); await shut();

    // A saved draft asks first, then goes on after its last word.
    await open(); await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => b.textContent.trim() === 'Resume draft')`, 5000);
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent.trim() === 'Resume draft').click()`);
    await x.waitFor(ED, 5000); await sleep(200);
    await type(' again'); assert.equal(await text(), first + ' Hello again');

    // Back from Preview, too.
    const tab = (name) => x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent.trim() === '${name}').click()`);
    await tab('Preview'); await sleep(200); await tab('Write'); await sleep(200);
    await type('!'); assert.equal(await text(), first + ' Hello again!');
  } finally { await ext.close(); }
});
