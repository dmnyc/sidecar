'use strict';

// In the real extension: a copied key leaves a card that clears the clipboard when pressed, and
// Sidecar locks on coming back to a computer that slept through the auto-lock time.
// The clipboard is a stand-in, so a test run never touches the one you are using.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startExtension, sleep, _internals } = require('./helpers/real-extension.js');

const button = (label, root = 'document') => `[...${root}.querySelectorAll('button')].find((b) => b.offsetParent && b.textContent.trim() === ${JSON.stringify(label)})`;

test('a copied key: the card stays until you clear it, survives a refusal, and goes with another copy', { timeout: 90000 }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload(); // the account list is drawn on opening
    await x.front();
    x.cdp = (await x.attachTarget((await x.targets()).find((g) => g.url.includes('sidepanel.html')).targetId)).cdp;
    await x.evaluate(`(() => { window.__clip = []; window.__refuse = false; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (s) => { if (window.__refuse) throw new Error('Document is not focused'); __clip.push(s); } } }); })()`);
    const reveal = async () => {
      await x.evaluate(`document.querySelector('#account-list .item[data-pubkey] .item-actions .icon-btn').click()`);
      const open = `[...document.querySelectorAll('#modal button, #modal [role=menuitem]')].find((b) => /Back up private key/.test(b.textContent))`;
      await x.waitFor('!!' + open);
      await x.evaluate(open + '.click()');
      await x.waitFor(`document.querySelector('#modal input[type=password]')`);
      await x.evaluate(`(() => { const p = document.querySelector('#modal input[type=password]'); p.value = ${JSON.stringify(_internals.PIN)}; p.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await x.evaluate(button('Reveal') + '.click()');
      await x.waitFor(button('Copy nsec'));
      await x.evaluate(button('Copy nsec') + '.click()');
      await x.waitFor(`document.querySelector('.clipboard-card.show')`);
    };
    const card = `document.querySelector('.clipboard-card:not(.is-closing)')`;
    await reveal();
    assert.match(await x.evaluate('__clip[0]'), /^nsec1/);
    assert.equal(await x.evaluate(card + `.querySelector('.settings-sync-notice-title').textContent`), 'nsec copied. Clear your clipboard after pasting.');
    if (process.env.SIDECAR_SHOT_DIR) await x.screenshot(path.join(process.env.SIDECAR_SHOT_DIR, 'clipboard-card.png'));
    // Never over the sheet's own buttons, in the longest translation and at a short height too.
    const words = require('node:fs').readdirSync(path.join(__dirname, '..', 'locales')).map((f) => { const l = require('../locales/' + f); return [l['{{what}} copied. Clear your clipboard after pasting.'], l['Clear clipboard'], l.Dismiss]; }).filter((w) => w[0]);
    assert.ok(words.length >= 21);
    for (const height of [780, 560]) {
      await x.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      const bad = await x.evaluate(`(() => { const c = ${card}; const [title, clear, keep] = [c.querySelector('.settings-sync-notice-title'), c.querySelector('#clipboard-clear-btn'), c.querySelector('.ghost')]; const was = [title.textContent, clear.textContent, keep.textContent]; const bad = [];
        for (const w of ${JSON.stringify(words)}) { title.textContent = w[0].replace('{{what}}', 'ncryptsec'); clear.textContent = w[1]; keep.textContent = w[2]; const top = c.getBoundingClientRect().top; const m = document.getElementById('modal').getBoundingClientRect(); if (top < m.bottom || c.scrollWidth > c.clientWidth) bad.push([w[0], Math.round(top), Math.round(m.bottom)]); }
        [title.textContent, clear.textContent, keep.textContent] = was; return bad; })()`);
      assert.deepEqual(bad, [], 'covers the sheet at ' + height);
    }
    await sleep(1500);
    assert.equal(await x.evaluate('__clip.length'), 1, 'nothing clears by itself');

    await x.evaluate('__refuse = true'); await x.evaluate(`document.getElementById('clipboard-clear-btn').click()`); await sleep(400);
    assert.ok(await x.evaluate('!!' + card), 'the card left with the key still on the clipboard');
    await x.evaluate('__refuse = false'); await x.evaluate(`document.getElementById('clipboard-clear-btn').click()`);
    await x.waitFor('!' + card);
    assert.deepEqual(await x.evaluate('__clip.slice(1)'), ['']);
    assert.ok(await x.evaluate(`[...document.querySelectorAll('#toasts .toast')].some((e) => e.textContent === 'Clipboard cleared')`));
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('waking after the auto-lock time locks; coming back sooner does not', { timeout: 90000 }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { autoLockMinutes: 15 } });
    const sw = await x.attachTarget((await x.targets()).find((g) => g.type === 'service_worker' && g.url.includes(x.extId)).targetId);
    const locked = async () => (await x.message({ type: 'SIDECAR_GET_STATE' })).result.locked;
    const away = (min) => sw.evaluate(`chrome.storage.session.set({ [AWAY_SINCE_KEY]: Date.now() - ${min} * 60000 })`);
    const unlock = () => x.message({ type: 'SIDECAR_UNLOCK', pin: _internals.PIN });

    await away(10); await sw.evaluate(`onSystemIdleState('active')`);
    assert.equal(await locked(), false);
    await away(300); await sw.evaluate(`onSystemIdleState('active')`); await sleep(200);
    assert.equal(await locked(), true, 'still unlocked after five hours asleep');
    // Unlocking starts afresh: it must not lock again on the old absence.
    await away(300); assert.equal((await unlock()).result.status, 'ok');
    await sleep(300); await sw.evaluate(`onSystemIdleState('active')`);
    assert.equal(await locked(), false, 'locked again straight after the PIN');
    await sw.evaluate(`onAutoLockAlarm({ scheduledTime: Date.now() - 300 * 60000 })`); await sleep(200);
    assert.equal(await locked(), true, 'a timer five hours late means it was asleep');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
