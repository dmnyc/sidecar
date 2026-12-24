'use strict';

// Opening a Settings section folds the one above it, and the page shrinks by that much. The
// section you pressed has to be on screen afterwards, heading first, in the real extension.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, sleep } = require('./helpers/real-extension.js');

test('an opened settings section starts at its heading', { timeout: 90000 }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.front();
    await x.evaluate(`document.getElementById('settings-btn').click()`);
    await x.waitFor(`!document.getElementById('view-settings').classList.contains('hidden')`);
    // Where a section sits against the scrolling area: 0 is its top edge.
    const at = (key) => x.evaluate(`(() => {
      const s = document.querySelector('.settings-section[data-section="${key}"]');
      const c = s.closest('.content');
      const a = s.getBoundingClientRect(); const b = c.getBoundingClientRect();
      return { top: Math.round(a.top - b.top), bottom: Math.round(a.bottom - b.bottom), scroll: Math.round(c.scrollTop), open: s.classList.contains('open'), end: c.scrollTop + c.clientHeight >= c.scrollHeight - 2 };
    })()`);
    // As a person does: scroll to the heading, then press it.
    const press = async (key) => {
      await x.evaluate(`(() => { const b = document.querySelector('.settings-section[data-section="${key}"] .settings-section-toggle'); b.scrollIntoView({ block: 'center' }); b.click(); })()`);
      await sleep(250);
      return at(key);
    };
    assert.equal((await at('appearance')).open, true);
    // Down the page, each one below the section that folds.
    for (const key of ['notifications', 'posting', 'apps', 'wallet', 'relays', 'security']) {
      const p = await press(key);
      assert.equal(p.open, true, key);
      assert.ok(p.top >= -1, `${key} opened with its heading ${-p.top}px above the screen`);
      assert.ok(p.top <= 1 || p.bottom <= 1 || p.end, `${key} runs off the bottom with room above it: ${JSON.stringify(p)}`);
    }
    // And back up to the longest.
    const up = await press('appearance');
    assert.ok(Math.abs(up.top) <= 1, JSON.stringify(up));

    // Folding a section moves nothing on purpose, and one that already fits stays put.
    await press('appearance');
    await x.evaluate(`document.querySelector('.settings-section').closest('.content').scrollTop = 0`);
    const before = await at('notifications');
    await x.evaluate(`document.querySelector('.settings-section[data-section="notifications"] .settings-section-toggle').click()`);
    await sleep(250);
    const after = await at('notifications');
    if (after.bottom <= 0) assert.equal(after.top, before.top, 'a section that fits was moved');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// The links that open Settings at a section (this one, and the bell's) name what they lead to,
// so arriving with it off the screen is the same fault by another door.
test('a link to a settings section arrives at its heading', { timeout: 90000 }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.front();
    // An older install: no auto-lock choice stored, so the one-time notice shows.
    await x.evaluate(`new Promise((res) => chrome.storage.local.get('sidecar_settings', (r) => {
      const s = r.sidecar_settings; delete s.autoLockMinutes; delete s.autoLockNoticeShown;
      chrome.storage.local.set({ sidecar_settings: s }, res);
    }))`);
    await x.reload();
    const link = `[...document.querySelectorAll('button')].find((b) => b.textContent === 'Auto-lock settings')`;
    await x.waitFor(`!!${link}`, 15000);
    // Settings as it was left: scrolled to the end of its longest section.
    await x.evaluate(`document.getElementById('settings-btn').click()`);
    await x.waitFor(`!document.getElementById('view-settings').classList.contains('hidden')`);
    await x.evaluate(`(() => { const c = document.querySelector('.settings-section').closest('.content'); c.scrollTop = c.scrollHeight; })()`);
    await x.evaluate(`${link}.click()`);
    await sleep(600);
    const at = await x.evaluate(`(() => {
      const s = document.querySelector('.settings-section[data-section="security"]');
      const c = s.closest('.content');
      const a = s.getBoundingClientRect(); const b = c.getBoundingClientRect();
      return { open: s.classList.contains('open'), top: Math.round(a.top - b.top), bottom: Math.round(a.bottom - b.bottom), end: c.scrollTop + c.clientHeight >= c.scrollHeight - 2 };
    })()`);
    assert.equal(at.open, true);
    assert.ok(at.top >= -1, `the link landed ${-at.top}px past the heading`);
    assert.ok(at.top <= 1 || at.bottom <= 1 || at.end, `the link left the section running off the bottom: ${JSON.stringify(at)}`);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
