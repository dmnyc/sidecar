'use strict';

// THE PANEL'S SHEETS ARE DIALOGS. Every sheet in the panel (the composer, the library, the
// wallet's, Settings' confirms) renders into #modal, which was a plain div: no dialog role,
// focus left behind the overlay when one opened, Tab walking out of it into the panel, and
// the panel behind it still live. Now it is an aria-modal dialog named by its heading, focus
// goes in on open and back to what opened it on close, Tab wraps inside it, and the views
// behind it are inert while it is up, all but the status bars at its foot, which stay in
// sight and in use under a sheet. Real key presses.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const KEYS = { Tab: ['Tab', 9], Enter: ['Enter', 13, '\r'] };
async function press(page, k, shift = false) {
  const [code, vk, text] = KEYS[k];
  const mods = shift ? 8 : 0;
  await page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(text ? { text } : {}) });
  await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods });
  await sleep(60);
}
const IN_MODAL = `document.getElementById('modal').contains(document.activeElement)`;

async function panelPage(x) {
  const p = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
  await p.viewport({ width: 360, height: 780, scale: 1 });
  for (let i = 0; i < 40 && !(await p.evaluate(`!!document.getElementById('bookmarks-btn') && !document.getElementById('view-main').classList.contains('hidden')`)); i++) await sleep(250);
  await sleep(800);
  return p;
}

test('a panel sheet opened from the keyboard is a dialog with focus inside, the panel behind it inert, and focus back on close', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const p = await panelPage(x);
    await p.evaluate(`document.getElementById('bookmarks-btn').focus()`);
    await press(p, 'Enter');
    await sleep(500);
    const open = await p.evaluate(`(() => {
      const m = document.getElementById('modal');
      const label = m.getAttribute('aria-labelledby');
      return {
        shown: !document.getElementById('modal-overlay').classList.contains('hidden'),
        role: m.getAttribute('role'), modal: m.getAttribute('aria-modal'),
        named: !!(label && document.getElementById(label) && document.getElementById(label).textContent.trim()),
        focusInside: m.contains(document.activeElement),
        behindInert: document.querySelector('#view-main > main.content').inert && document.querySelector('#view-main > nav.tabs').inert,
        barsLive: ['payment-status', 'relax-status'].every((id) => !document.getElementById(id).inert),
      };
    })()`);
    assert.deepEqual(open, { shown: true, role: 'dialog', modal: 'true', named: true, focusInside: true, behindInert: true, barsLive: true });

    for (let i = 0; i < 25; i++) {
      await press(p, 'Tab');
      assert.equal(await p.evaluate(IN_MODAL), true, `Tab ${i + 1} left the sheet`);
    }
    for (let i = 0; i < 10; i++) {
      await press(p, 'Tab', true);
      assert.equal(await p.evaluate(IN_MODAL), true, `Shift+Tab ${i + 1} left the sheet`);
    }

    await p.evaluate(`document.querySelector('#modal .modal-x').focus()`);
    await press(p, 'Enter');
    await sleep(500);
    const closed = await p.evaluate(`({
      hidden: document.getElementById('modal-overlay').classList.contains('hidden'),
      back: document.activeElement === document.getElementById('bookmarks-btn'),
      behindInert: [...document.getElementById('view-main').children].some((c) => c.inert),
    })`);
    assert.deepEqual(closed, { hidden: true, back: true, behindInert: false });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('Tab stays inside the panel composer', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const p = await panelPage(x);
    await p.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
    await p.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(900);
    assert.equal(await p.evaluate(IN_MODAL), true, 'opening the composer left focus behind it');
    await p.evaluate(`document.querySelector('#modal .compose-editor').focus()`);
    for (let i = 0; i < 30; i++) {
      await press(p, 'Tab');
      assert.equal(await p.evaluate(IN_MODAL), true, `Tab ${i + 1} left the composer`);
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// AN APPROVAL CLOSES THE SHEET (showApproval), and the button that opened the sheet is under
// the approval card by then: focus is not sent back behind the card, and does not stay on
// the emptied sheet either.
test('an approval that closes a sheet leaves focus neither on the sheet nor behind the card', opts, async (t) => {
  const http = require('node:http');
  const site = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>c</title><p>c'); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  let x;
  try { x = await startExtension(); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const p = await panelPage(x);
    await p.evaluate(`document.getElementById('bookmarks-btn').focus()`);
    await press(p, 'Enter');
    await sleep(500);
    assert.equal(await p.evaluate(IN_MODAL), true);
    const page = await x.openPage(`http://127.0.0.1:${site.address().port}/`);
    await page.evaluate('new Promise((r) => { const t = setInterval(() => { if (window.nostr) { clearInterval(t); r(true); } }, 50); })');
    await page.evaluate('(window.nostr.getPublicKey().catch(() => {}), true)', { wait: false });
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { await sleep(150); up = await p.evaluate(`!document.getElementById('view-approval').classList.contains('hidden')`); }
    assert.ok(up, 'the approval came up in the panel');
    await sleep(600); // the sheet's close runs on a timer
    const where = await p.evaluate(`(() => { const a = document.activeElement;
      return { onSheet: !!a && (a.id === 'modal' || !!a.closest('#modal')), behind: !!a && a.id === 'bookmarks-btn' }; })()`);
    assert.deepEqual(where, { onSheet: false, behind: false });
  } finally { x.close(); site.close(); }
});
