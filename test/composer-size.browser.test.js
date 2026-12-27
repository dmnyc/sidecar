'use strict';

// A LARGER FULL-SIZE COMPOSER. Four arrows in the card's corner make it wider and taller and
// bring it back; the tab opens at the size it was left at, before it paints. The card keeps a gap
// above and below and Post stays in the window. The button is not there in a window without the
// room, and the corner's buttons never overlap, whichever of them are showing.
// The real extension in Chrome.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const opts = { skip: !CHROME ? 'no browser found' : FIREFOX ? 'Chrome only: sizes the window through DevTools' : false, timeout: 120000 };
const booted = `!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`;
const box = `JSON.stringify((() => {
  const r = (s) => document.querySelector(s).getBoundingClientRect();
  const c = r('.compose-sheet');
  return { w: c.width, h: c.height, above: c.top - r('.compose-topbar').bottom, below: innerHeight - c.bottom,
    editor: r('.compose-editor-lg').height, post: r('#compose-post').bottom,
    docked: document.getElementById('compose-dock').classList.contains('is-docked') };
})())`;
const label = `document.getElementById('compose-size').getAttribute('aria-label')`;
const shown = `getComputedStyle(document.getElementById('compose-size')).display !== 'none'`;
const toggle = `document.getElementById('compose-size').click()`;
// Every corner button that is showing, and the account bar, as [left, right].
const corner = `JSON.stringify([...document.querySelectorAll('.compose-sheet > .modal-x, .compose-head .compose-account')]
  .map((b) => b.getBoundingClientRect()).filter((r) => r.width).map((r) => [r.left, r.right]).sort((a, b) => a[0] - b[0]))`;

test('the card grows both ways, comes back, and opens as it was left', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const url = `chrome-extension://${x.extId}/compose.html`;
    const size = async (p, width, height = 900) => { await p.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await sleep(200); };
    const shot = async (p, name) => {
      if (!process.env.SHOTS) return;
      const { data } = await p.cdp('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
    };
    const open = async (q = '') => {
      const p = await x.openPage(url + q);
      p.waitFor = async (expr, ms = 10000) => {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await p.evaluate(expr)) return;
        throw new Error('timed out waiting for: ' + expr);
      };
      p.read = async (expr) => JSON.parse(await p.evaluate(expr));
      p.clear = async (what) => {
        const list = await p.read(corner);
        for (let i = 1; i < list.length; i++) assert.ok(list[i - 1][1] <= list[i][0] + 0.5, `${what}: nothing in the corner overlaps ${JSON.stringify(list)}`);
      };
      return p;
    };
    const tab = await open();
    await size(tab, 1400);
    await tab.waitFor(booted, 15000);
    await tab.waitFor(shown, 5000);
    await tab.evaluate(`document.getElementById('compose-drafts-btn').classList.remove('hidden')`);
    const rest = await tab.read(box);
    assert.equal(rest.w, 720);
    assert.equal(await tab.evaluate(label), 'Expand');
    await tab.clear('a note');
    await shot(tab, 'rest');
    await tab.evaluate(toggle);
    const big = await tab.read(box);
    assert.equal(big.w, 960);
    assert.ok(big.editor > rest.editor + 100, `the writing area takes the height: ${rest.editor} to ${big.editor}`);
    assert.equal(await tab.evaluate(label), 'Collapse');
    await tab.clear('a large note');
    await shot(tab, 'big');

    // A gap above and below, Post in the window, at every height; and no tower on a tall one.
    for (const h of [640, 760, 900, 1100, 1500]) {
      await size(tab, 1400, h);
      const b = await tab.read(box);
      if (h >= 760) {
        assert.ok(b.above >= 20 && b.below >= 20, `a gap at ${h}: ${JSON.stringify(b)}`);
        assert.ok(!b.docked && b.post < h, `Post in its place at ${h}`);
      } else assert.ok(b.above >= 20, `a gap above at ${h}`);
      assert.ok(b.h <= 881, `no taller than 880 at ${h}`);
      await shot(tab, `big-h${h}`);
    }
    await size(tab, 1400);

    // Preview does not move the card.
    await tab.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.execCommand('insertText', false, 'A short note'); document.getElementById('tab-preview').click(); })()`);
    await sleep(400);
    const seen = await tab.read(box);
    assert.ok(Math.abs(seen.h - big.h) <= 1, `Preview keeps the height: ${big.h}, ${seen.h}`);
    await shot(tab, 'big-preview');
    await tab.evaluate(`document.getElementById('tab-write').click()`);

    // Saved drafts has no Post, so no foot; it comes back where it was.
    const foot = `(() => { const s = document.querySelector('.compose-sheet').getBoundingClientRect(), d = document.querySelector('.compose-foot').getBoundingClientRect(); return Math.round(s.bottom - d.bottom); })()`;
    for (const at of ['large', 'small']) {
      const was = await tab.evaluate(foot);
      await tab.evaluate(`document.getElementById('compose-drafts-btn').click()`);
      await tab.waitFor(`!document.getElementById('compose-drafts-pane').classList.contains('hidden')`, 5000);
      await sleep(200);
      assert.equal(await tab.evaluate(`getComputedStyle(document.querySelector('.compose-foot')).display`), 'none', `no empty foot under the list, ${at}`);
      await tab.evaluate(`document.getElementById('tab-write').click()`); await sleep(200);
      assert.equal(await tab.evaluate(foot), was, `the foot comes back where it was, ${at}`);
      await tab.evaluate(toggle);
    }

    // A long note: the floating Post bar is as wide as the card, before and after.
    await tab.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.execCommand('insertText', false, Array(60).fill('A line of the note').join('\\n')); scrollTo(0, 0); })()`);
    const bar = `(() => { const d = document.getElementById('compose-dock'); return d.classList.contains('is-docked') ? d.getBoundingClientRect().width : 0; })()`;
    await tab.waitFor(`${bar} === 960`, 5000);
    await tab.evaluate(toggle);
    await tab.waitFor(`${bar} === 720`, 5000);
    await tab.evaluate(toggle);

    for (const mode of ['article', 'recipe']) {
      await tab.evaluate(`window.SidecarLongform.setMode(${JSON.stringify(mode)})`); await sleep(300);
      assert.equal((await tab.read(box)).w, 960, mode);
      await tab.clear(mode);
      assert.equal(await tab.evaluate(`document.getElementById('compose-slot').offsetHeight`), 0, `${mode}: the note’s editor stays away`);
      if (mode === 'article') assert.equal(await tab.evaluate(`document.querySelector('.lf-body').offsetHeight`), 520, 'an article’s writing box is taller');
      await shot(tab, `big-${mode}`);
    }

    // Where there is no room the button goes, for each form by what it can use.
    await size(tab, 700, 1000);
    assert.equal(await tab.evaluate(shown), false, 'a recipe only widens');
    await tab.clear('a recipe in a tall window');
    await tab.evaluate(`window.SidecarLongform.setMode('note')`); await sleep(300);
    assert.equal(await tab.evaluate(shown), true, 'a note in a tall window can still grow');
    await tab.clear('a note in a tall window');
    await shot(tab, 'big-tall');
    await size(tab, 700, 700);
    assert.equal(await tab.evaluate(shown), false, 'no button in a small window');
    await tab.clear('a small window');

    // Kept as a setting that settings sync carries. A poll keeps its own height.
    const setting = async () => (await x.message({ type: 'SIDECAR_GET_SETTINGS' }));
    const kept = async () => { const r = await setting(); return (r.result || r).composeLarge; };
    assert.equal(await kept(), true);
    assert.ok(await x.evaluate(`chrome.storage.local.get('sidecar_settings_sync').then((g) => (g.sidecar_settings_sync.appFieldAt || {}).composeLarge > 0)`), 'marked for sync');
    // The setting decides, not the copy kept for the first paint: a browser it was synced to has none.
    await tab.evaluate(`localStorage.removeItem('sidecar_compose_big')`);
    const next = await open('?poll');
    await size(next, 1400);
    await next.waitFor(booted, 15000); await sleep(400);
    const poll = await next.read(box);
    assert.equal(poll.w, 960, 'the next tab opens large');
    assert.ok(poll.editor < 200, `a poll’s question stays short: ${poll.editor}`);
    await shot(next, 'big-poll');
    await next.evaluate(toggle);
    await size(tab, 1400);
    await tab.waitFor(`${label} === 'Expand'`, 5000); // the other open tab follows
    assert.equal((await tab.read(box)).w, 720);
    assert.equal(await kept(), false);
    // From another browser: applied by settings sync, to a tab already open.
    await x.message({ type: 'SIDECAR_APPLY_SYNCED_SETTINGS', pubkey: x.me, appPatch: { composeLarge: true } });
    await tab.waitFor(`${label} === 'Collapse'`, 5000);
    assert.equal((await tab.read(box)).w, 960);

    // The receipt is the size of what it says, not of the card that was written in.
    await tab.evaluate(`document.querySelector('.compose-sheet').classList.add('is-mining')`);
    assert.equal(await tab.evaluate(shown), false, 'not while mining');
    assert.equal(await tab.evaluate(`getComputedStyle(document.querySelector('.compose-sheet')).minHeight`), 'auto');
    await tab.evaluate(`document.querySelector('.compose-sheet').classList.remove('is-mining')`);

    if (process.env.SHOTS) {
      await tab.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, 'A short note'); })()`); await sleep(900);
      const th = await open();
      await size(th, 1400); await th.waitFor(booted, 15000);
      for (const name of (process.env.THEMES || '').split(',').filter(Boolean)) {
        await th.evaluate(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(name)})`); await sleep(400);
        await shot(th, `theme-${name}`);
      }
      await th.evaluate(`document.documentElement.setAttribute('dir', 'rtl')`); await sleep(200);
      await shot(th, 'rtl');
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
