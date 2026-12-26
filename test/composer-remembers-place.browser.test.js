'use strict';

// THE COMPOSER OPENS WHERE IT WAS LAST PUT. The panel's pop-out makes the tab the place notes
// open, the tab's pop-in makes it the panel again, and the other ways into the tab (the …
// menu's row for polls and articles, Saved drafts) choose nothing.
// The real extension in Chrome.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const opts = { skip: !CHROME ? 'no browser found' : FIREFOX ? 'Chrome only: the tab is found by its DevTools target' : false, timeout: 180000 };
const booted = `!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`;

test('the pop-out and the pop-in decide where the next note opens, and nothing else does', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tabs = async () => (await x.targets()).filter((tg) => tg.type === 'page' && /\/compose\.html/.test(tg.url));
    const inTab = async () => (await x.message({ type: 'SIDECAR_GET_SETTINGS' })).result.composeInTab === true;
    const waitTabs = async (n) => { for (let i = 0; i < 80; i++) { const l = await tabs(); if (l.length === n) return l; await sleep(100); } return tabs(); };
    const compose = async () => {
      await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
      await x.evaluate(`document.getElementById('compose-note-btn').click()`);
    };
    // A draft left by the step before asks first; resuming it is how a person goes on.
    const inPanel = () => x.waitFor(`(() => {
      if (document.querySelector('#modal .compose-editor')) return true;
      const b = [...document.querySelectorAll('#modal button')].find((e) => e.textContent.trim() === 'Resume draft');
      if (b) b.click();
      return false;
    })()`, 10000);
    const attach = async () => { const [tg] = await waitTabs(1); assert.ok(tg, 'a tab opened'); const tab = await x.attachTarget(tg.targetId); await tab.waitFor(booted, 15000); return tab; };
    const shut = async (tab) => { await tab.evaluate(`setTimeout(() => window.close(), 0)`); assert.equal((await waitTabs(0)).length, 0); };

    assert.equal(await inTab(), false, 'the panel to begin with');
    // The … menu's row goes to the tab for a poll or an article, and chooses nothing.
    await compose(); await inPanel();
    await x.evaluate(`document.querySelector('#modal .compose-more-btn, #modal [aria-label="More options"]').click()`);
    await x.waitFor(`!!document.querySelector('[data-option="expand"]')`, 5000);
    await x.evaluate(`document.querySelector('[data-option="expand"]').click()`);
    await shut(await attach());
    assert.equal(await inTab(), false, 'the … menu is no choice');
    // Nor does Saved drafts' own.
    await compose(); await inPanel();
    await x.waitFor(`!!document.querySelector('#modal .compose-drafts-btn:not(.hidden)')`, 5000);
    await x.evaluate(`document.querySelector('#modal .compose-drafts-btn').click()`);
    await x.waitFor(`!!document.querySelector('#modal .drafts-in-tab')`, 5000);
    await x.evaluate(`document.querySelector('#modal .drafts-in-tab').click()`);
    await shut(await attach());
    assert.equal(await inTab(), false, 'Saved drafts is no choice');

    // The pop-out is.
    await compose(); await inPanel();
    await x.evaluate(`document.querySelector('#modal .compose-expand').click()`);
    await shut(await attach());
    assert.equal(await inTab(), true, 'the pop-out chooses the tab');
    await compose();
    const tab = await attach();
    // The next note opens in the tab, not the panel. Waited for: the sheet Expand closed clears on
    // a timer, slow in a background tab. A composer that opened here would stay.
    await x.waitFor(`!document.querySelector('#modal .compose-editor')`, 5000);

    // The foot without its switch: Post at the far end, nothing outside the card.
    for (const [w, mode] of [[1280, 'note'], [1280, 'article'], [1280, 'recipe'], [600, 'note'], [400, 'note'], [400, 'article']]) {
      await tab.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 860, deviceScaleFactor: 1, mobile: false });
      await tab.evaluate(`window.SidecarLongform.setMode(${JSON.stringify(mode)})`); await sleep(350);
      const at = JSON.parse(await tab.evaluate(`JSON.stringify((() => { const f = document.querySelector('.compose-foot').getBoundingClientRect(), p = document.getElementById('compose-post').getBoundingClientRect(); return { gap: Math.round(f.right - p.right), h: Math.round(f.height), over: document.documentElement.scrollWidth - innerWidth }; })())`));
      if (process.env.SHOTS) fs.writeFileSync(`${process.env.SHOTS}/${mode}-${w}.png`, Buffer.from((await tab.cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      assert.ok(Math.abs(at.gap) <= 1 && at.over <= 0, `${mode} at ${w}: ${JSON.stringify(at)}`);
    }
    await tab.evaluate(`window.SidecarLongform.setMode('note')`); await sleep(300);
    // The character count ends the Write / Preview row, after the saved check, as in the panel.
    for (const w of [1280, 400]) {
      await tab.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 860, deviceScaleFactor: 1, mobile: false });
      await tab.evaluate(`(() => { document.querySelector('.compose-editor').focus(); document.execCommand('insertText', false, ' more'); })()`);
      await tab.waitFor(`!!document.querySelector('#compose-saved svg')`, 5000); await sleep(200);
      const c = JSON.parse(await tab.evaluate(`JSON.stringify((() => { const b = document.getElementById('compose-tabs').getBoundingClientRect(), n = document.getElementById('compose-count'), r = n.getBoundingClientRect(), k = document.getElementById('compose-saved').getBoundingClientRect(); return { says: /^\\d+$/.test(n.textContent) && n.title === n.textContent + ' characters', end: b.right - r.right < 8, after: k.right <= r.left, in: r.top >= b.top && r.bottom <= b.bottom }; })())`));
      if (process.env.SHOTS) fs.writeFileSync(`${process.env.SHOTS}/count-${w}.png`, Buffer.from((await tab.cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      assert.deepEqual(c, { says: true, end: true, after: true, in: true }, 'at ' + w);
    }
    await tab.evaluate(`document.getElementById('compose-drafts-btn').click()`); await sleep(400);
    if (process.env.SHOTS) fs.writeFileSync(`${process.env.SHOTS}/drafts-400.png`, Buffer.from((await tab.cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    await tab.evaluate(`document.getElementById('tab-write').click()`); await sleep(300);

    // And the pop-in is the way back.
    await tab.waitFor(`!document.getElementById('compose-popin').classList.contains('hidden')`, 5000);
    await tab.evaluate(`document.getElementById('compose-popin').click()`);
    assert.equal((await waitTabs(0)).length, 0, 'the tab closes');
    await inPanel();
    assert.equal(await inTab(), false, 'the pop-in chooses the panel');
    await x.reload();
    await compose(); await inPanel();
    assert.equal((await tabs()).length, 0, 'the next note opens in the panel');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
