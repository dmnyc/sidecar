'use strict';

// AN APPROVAL TAKES THE KEYBOARD. The card covers the whole panel, yet focus stayed where it
// was behind it, and Tab walked the panel's header under the card before it reached Allow
// or Reject. Now focus goes into the card when it appears (the card itself, never Allow, so
// a stray Enter approves nothing), Tab stays inside it, and focus comes back once it is
// answered. Real key presses.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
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

test('an approval takes focus into its card, keeps Tab inside, and gives focus back when answered', opts, async (t) => {
  const site = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>c</title><p>c'); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  let x;
  try { x = await startExtension(); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const p = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await p.viewport({ width: 360, height: 780, scale: 1 });
    for (let i = 0; i < 40 && !(await p.evaluate(`!!document.getElementById('bookmarks-btn') && !document.getElementById('view-main').classList.contains('hidden')`)); i++) await sleep(250);
    await sleep(800);
    await p.evaluate(`document.getElementById('bookmarks-btn').focus()`);

    const page = await x.openPage(`http://127.0.0.1:${site.address().port}/`);
    await page.evaluate('new Promise((r) => { const t = setInterval(() => { if (window.nostr) { clearInterval(t); r(true); } }, 50); })');
    await page.evaluate(`(window.__r = 'pending', window.nostr.getPublicKey().then(() => { window.__r = 'ok'; }, (e) => { window.__r = 'err'; }), true)`, { wait: false });
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { await sleep(150); up = await p.evaluate(`!document.getElementById('view-approval').classList.contains('hidden')`); }
    assert.ok(up, 'the approval came up in the panel');
    await sleep(300);

    const card = await p.evaluate(`(() => { const c = document.querySelector('#view-approval .approval-card');
      return { focused: document.activeElement === c, role: c.getAttribute('role'), modal: c.getAttribute('aria-modal'),
        named: (c.getAttribute('aria-labelledby') || '').split(' ').every((id) => document.getElementById(id)) }; })()`);
    assert.deepEqual(card, { focused: true, role: 'dialog', modal: 'true', named: true });

    // Enter on the card itself answers nothing.
    await press(p, 'Enter');
    await sleep(400);
    assert.equal(await page.evaluate('window.__r'), 'pending', 'an Enter on the card approved the request');
    assert.equal(await p.evaluate(`!document.getElementById('view-approval').classList.contains('hidden')`), true);

    const inside = `document.getElementById('view-approval').contains(document.activeElement)`;
    for (let i = 0; i < 14; i++) {
      await press(p, 'Tab');
      assert.equal(await p.evaluate(inside), true, `Tab ${i + 1} left the approval`);
    }
    for (let i = 0; i < 8; i++) {
      await press(p, 'Tab', true);
      assert.equal(await p.evaluate(inside), true, `Shift+Tab ${i + 1} left the approval`);
    }

    // Answered from the keyboard: Reject, then focus is back where it was.
    await p.evaluate(`document.getElementById('approval-reject').focus()`);
    await press(p, 'Enter');
    let gone = false;
    for (let i = 0; i < 40 && !gone; i++) { await sleep(100); gone = await p.evaluate(`document.getElementById('view-approval').classList.contains('hidden')`); }
    assert.ok(gone, 'the approval closed');
    assert.equal(await page.evaluate('window.__r'), 'err', 'Reject rejected');
    assert.equal(await p.evaluate(`document.activeElement === document.getElementById('bookmarks-btn')`), true, 'focus came back');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); site.close(); }
});
