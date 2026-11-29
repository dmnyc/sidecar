'use strict';

// A TEXT FILE DROPPED ON A COMPOSER LOADS ITS WORDS. A .txt or .md file let go over a note's
// field, the full-size composer's or an article's body comes in where it was dropped: as text
// in a note, as markdown in an article. A file over 1 MB, or one that is not UTF-8 text, is
// refused with a line saying so. Real drops of real files from disk (DevTools drag events),
// against the real extension.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-drop-'));
const file = (name, data) => { const p = path.join(dir, name); fs.writeFileSync(p, data); return p; };
const NOTE = file('note.txt', '﻿Hello from a file\r\nsecond line\n\n');
const DOC = file('doc.md', '## A heading\n\nSome **bold** words.\n');
const BIG = file('big.txt', 'x'.repeat(1024 * 1024 + 10));
const BINARY = file('binary.txt', Buffer.from([0x48, 0x69, 0xff, 0xfe, 0x00, 0x01]));

// Let go of these files over the middle of the element.
async function dropFiles(tab, selector, files) {
  const at = await tab.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + Math.min(b.height / 2, 20) }; })()`);
  for (const type of ['dragEnter', 'dragOver', 'drop']) await tab.cdp('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data: { items: [], files, dragOperationsMask: 1 } });
  await sleep(600);
}
const errorToasts = (tab) => tab.evaluate(`[...document.querySelectorAll('#toasts .toast-error')].map((e) => e.textContent.trim())`);

test('a text file dropped on a composer loads its words, and a file it cannot read says so', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    // The panel's composer.
    const panel = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await panel.viewport({ width: 380, height: 820, scale: 1 });
    for (let i = 0; i < 40 && !(await panel.evaluate(`!!document.getElementById('compose-fab')`)); i++) await sleep(250);
    await sleep(800);
    await panel.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
    await panel.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(800);
    await panel.evaluate(`(() => { const b = [...document.querySelectorAll('#modal button')].find((b) => b.textContent.trim() === 'Start fresh'); if (b) b.click(); })()`);
    const ED = '#modal .compose-editor';
    for (let i = 0; i < 40 && !(await panel.evaluate(`!!document.querySelector('${ED}')`)); i++) await sleep(250);
    // Empty, as a new account's first-post suggestion would otherwise be around the drop point.
    await panel.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.innerHTML = ''; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await dropFiles(panel, ED, [NOTE]);
    assert.equal(await panel.evaluate(`SidecarCore.serializeEditor(document.querySelector('${ED}'))`), 'Hello from a file\nsecond line',
      'a dropped text file did not load into the note');

    await dropFiles(panel, ED, [BIG]);
    await dropFiles(panel, ED, [BINARY]);
    assert.deepEqual(await errorToasts(panel), ['Couldn’t load big.txt: only plain text under 1 MB.', 'Couldn’t load binary.txt: only plain text under 1 MB.'],
      'a file too large, or not text, was not refused aloud');
    assert.equal(await panel.evaluate(`SidecarCore.serializeEditor(document.querySelector('${ED}'))`), 'Hello from a file\nsecond line',
      'a refused file changed the note');

    // The full-size composer: a note, then an article's body, which takes markdown as it is.
    const compose = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    for (let i = 0; i < 60 && !(await compose.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting') && !!window.SidecarLongform`)); i++) await sleep(250);
    await sleep(500);
    await compose.evaluate(`(() => { const ed = document.querySelector('.compose-editor'); ed.innerHTML = ''; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await dropFiles(compose, '.compose-editor', [DOC]);
    assert.equal(await compose.evaluate(`SidecarCore.serializeEditor(document.querySelector('.compose-editor'))`), '## A heading\n\nSome **bold** words.',
      'a dropped markdown file did not load into the full-size note');

    await compose.evaluate(`SidecarLongform.setMode('article')`); await sleep(500);
    await compose.evaluate(`(() => { const b = document.querySelector('.lf-body'); b.value = 'Intro.'; b.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await dropFiles(compose, '.lf-body', [DOC]);
    const body = await compose.evaluate(`document.querySelector('.lf-body').value`);
    assert.match(body, /## A heading\n\nSome \*\*bold\*\* words\./, 'a dropped markdown file did not load into the article');
    assert.match(body, /Intro\./, 'the article lost what was already written');

    await dropFiles(compose, '.lf-body', [BIG]);
    assert.ok((await compose.evaluate(`[...document.querySelectorAll('.lf-img-err')].map((e) => e.textContent)`)).includes('Couldn’t load big.txt: only plain text under 1 MB.'), 'the article did not say why the file was refused');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
