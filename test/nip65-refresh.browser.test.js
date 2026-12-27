'use strict';

// NIP-65 relay list refresh against the REAL extension:
//   - manual refresh in the Profile tab's Relays editor picks up external kind:10002 edits
//   - opening the Profile tab fetches fresh so edits made elsewhere aren't overwritten
//   - Overview drawer's refresh button forces a live NIP-65 lookup and repaints the count
//   - signing a kind:10002 through the background (as a web client does) syncs the open
//     panel's cache and Overview relay count immediately via storage.onChanged
//   - the Relays heading + refresh button row fits cleanly in English, Arabic (RTL), and en-XA
//
// NIP65_SHOTS=<dir> writes PNG screenshots at panel width (360px) for visual inspection.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
const SHOTS = process.env.NIP65_SHOTS || '';

const click = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`;

test('NIP-65 external edits refresh from the editor, overview refresh, and background signs', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await x.evaluate(`document.querySelector('.nip65-setting')?.scrollIntoView({ block: 'start' })`);
    await sleep(150);
    await x.screenshot(path.join(SHOTS, name + '.png'));
  };
  try {
    const t0 = Math.floor(Date.now() / 1000);
    // v1: one declared relay on the mock relay before the panel loads.
    x.put({ kind: 10002, created_at: t0, tags: [['r', 'wss://v1.example.com']], content: '' }, 'me');
    await x.reload();

    // Overview drawer shows 1 declared relay.
    await x.waitFor(`document.querySelectorAll('.account-stat-num')[2]?.textContent === '1'`, 15000);

    // Open Profile tab -> Relays editor loads v1 and shows the Refresh button.
    assert.ok(await x.evaluate(click('.tab[data-tab=profile]')));
    await x.waitFor(`[...document.querySelectorAll('.nip65-url')].map((e) => e.textContent).join(',') === 'wss://v1.example.com'`, 15000);
    await shot('relays-default');

    // External edit (v2): another client publishes a newer list with two relays.
    x.put({
      kind: 10002,
      created_at: t0 + 10,
      tags: [['r', 'wss://v1.example.com'], ['r', 'wss://v2.example.com', 'write']],
      content: '',
    }, 'me');

    // Click the Relays refresh icon button -> editor picks up v2 in place.
    assert.ok(await x.evaluate(click('.nip65-refresh')));
    await x.waitFor(`[...document.querySelectorAll('.nip65-url')].map((e) => e.textContent).join(',') === 'wss://v1.example.com,wss://v2.example.com'`, 15000);

    // Back on Overview: the relay count already repainted to 2 (from the updated cache).
    assert.ok(await x.evaluate(click('.tab[data-tab=accounts]')));
    await x.waitFor(`document.querySelectorAll('.account-stat-num')[2]?.textContent === '2'`, 15000);

    // External edit (v3): three relays -> folding and opening the Overview forces a live lookup.
    x.put({
      kind: 10002,
      created_at: t0 + 20,
      tags: [
        ['r', 'wss://v1.example.com'],
        ['r', 'wss://v2.example.com'],
        ['r', 'wss://v3.example.com', 'read'],
      ],
      content: '',
    }, 'me');
    for (let i = 0; i < 2; i++) assert.ok(await x.evaluate(click('.account-stats-toggle')));
    await x.waitFor(`document.querySelectorAll('.account-stat-num')[2]?.textContent === '3'`, 15000);

    // External edit (v4): opening the Profile tab fetches fresh without reloading the panel.
    // Include a trailing slash on one tag (common in kind:10002 events from other clients)
    // to verify duplicate detection normalizes both sides.
    x.put({
      kind: 10002,
      created_at: t0 + 30,
      tags: [['r', 'wss://v4-a.example.com/'], ['r', 'wss://v4-b.example.com']],
      content: '',
    }, 'me');
    assert.ok(await x.evaluate(click('.tab[data-tab=profile]')));
    await x.waitFor(`[...document.querySelectorAll('.nip65-url')].map((e) => e.textContent).join(',') === 'wss://v4-a.example.com/,wss://v4-b.example.com'`, 15000);

    // Trying to add a relay already in the NIP-65 list warns instead of silently clearing,
    // including when the published entry had a trailing slash and the user types a bare host.
    const dupNip65 = await x.evaluate(`(() => {
      const s = document.querySelector('.nip65-setting');
      const inp = s.querySelector('input[type="text"]');
      const btn = s.querySelector('.row-actions button');
      const errEl = s.querySelector('.error');
      inp.value = 'v4-a.example.com';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      btn.click();
      return {
        err: errEl?.textContent || '',
        warn: errEl?.classList.contains('warn') || false,
        val: inp.value,
        count: s.querySelectorAll('.nip65-url').length,
      };
    })()`);
    assert.equal(dupNip65.err, 'That relay is already in your list.');
    assert.equal(dupNip65.warn, true, 'duplicate notice uses warn tone, not destructive red');
    assert.equal(dupNip65.val, 'wss://v4-a.example.com');
    assert.equal(dupNip65.count, 2, 'no duplicate row added');
    await shot('relays-duplicate-warn');

    // Editing the input clears the warning immediately.
    const clearedErr = await x.evaluate(`(() => {
      const s = document.querySelector('.nip65-setting');
      const inp = s.querySelector('input[type="text"]');
      inp.value = 'wss://brand-new.example.com';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return s.querySelector('.error')?.textContent || '';
    })()`);
    assert.equal(clearedErr, '', 'warning clears when the user edits the field');

    // Relay URLs in Profile -> Relays click to copy without polluting the system clipboard.
    await x.evaluate(`(() => {
      window.__copiedRelays = [];
      navigator.clipboard.writeText = (s) => { window.__copiedRelays.push(s); return Promise.resolve(); };
    })()`);
    const copyNip65 = await x.evaluate(`(async () => {
      const btn = document.querySelector('.nip65-url');
      const before = btn.textContent;
      const aria = btn.getAttribute('aria-label');
      btn.click();
      await new Promise((r) => setTimeout(r, 30));
      return {
        tag: btn.tagName,
        before,
        aria,
        during: btn.textContent,
        copiedClass: btn.classList.contains('is-copied'),
        clipboard: window.__copiedRelays.slice(),
      };
    })()`);
    assert.equal(copyNip65.tag, 'BUTTON');
    assert.equal(copyNip65.before, 'wss://v4-a.example.com/');
    assert.equal(copyNip65.aria, 'Copy wss://v4-a.example.com/');
    assert.equal(copyNip65.during, 'Copied ✓');
    assert.equal(copyNip65.copiedClass, true);
    assert.deepEqual(copyNip65.clipboard, ['wss://v4-a.example.com/']);
    await x.waitFor(`document.querySelector('.nip65-url')?.textContent === 'wss://v4-a.example.com/'`, 4000);

    // Settings bootstrap relays also warn on duplicate relay add and click to copy.
    assert.ok(await x.evaluate(click('#settings-btn')));
    await x.waitFor(`!document.getElementById('view-settings').classList.contains('hidden')`, 15000);
    await x.evaluate(`document.querySelectorAll('#view-settings .settings-section').forEach((s) => s.classList.add('open'))`);
    await x.waitFor(`document.querySelectorAll('#relay-list .item').length > 0`, 15000);
    const copySettings = await x.evaluate(`(async () => {
      const btn = document.querySelector('#relay-list .relay-url-copy');
      const before = btn.textContent;
      btn.click();
      await new Promise((r) => setTimeout(r, 30));
      return {
        tag: btn.tagName,
        before,
        during: btn.textContent,
        copiedClass: btn.classList.contains('is-copied'),
        lastCopied: window.__copiedRelays[window.__copiedRelays.length - 1],
      };
    })()`);
    assert.equal(copySettings.tag, 'BUTTON');
    assert.equal(copySettings.during, 'Copied ✓');
    assert.equal(copySettings.copiedClass, true);
    assert.equal(copySettings.lastCopied, copySettings.before);
    await x.waitFor(`document.querySelector('#relay-list .relay-url-copy')?.textContent === ${JSON.stringify(copySettings.before)}`, 4000);
    const dupSettings = await x.evaluate(`(async () => {
      const existing = document.querySelector('#relay-list .item-sub')?.textContent?.trim();
      const before = document.querySelectorAll('#relay-list .item').length;
      const inp = document.getElementById('relay-input');
      const errEl = document.getElementById('relay-add-error');
      inp.value = existing + '/';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('relay-add').click();
      for (let i = 0; i < 40; i++) {
        const text = errEl?.textContent || '';
        if (text) return { err: text, warn: errEl.classList.contains('warn'), before, after: document.querySelectorAll('#relay-list .item').length };
        await new Promise((r) => setTimeout(r, 25));
      }
      return { err: errEl?.textContent || '', warn: errEl?.classList.contains('warn') || false, before, after: document.querySelectorAll('#relay-list .item').length };
    })()`);
    assert.equal(dupSettings.err, 'That relay is already in your list.');
    assert.equal(dupSettings.warn, true, 'Settings duplicate notice uses warn tone');
    assert.equal(dupSettings.after, dupSettings.before, 'Settings does not add a duplicate relay');
    assert.ok(await x.evaluate(click('#settings-close')));
    await x.waitFor(`document.getElementById('view-settings').classList.contains('hidden')`, 15000);

    // Back on Overview, sign a kind:10002 through the background (as a web client would):
    // storage.onChanged updates the open panel's cache and Overview count immediately.
    assert.ok(await x.evaluate(click('.tab[data-tab=accounts]')));
    await x.waitFor(`document.querySelectorAll('.account-stat-num')[2]?.textContent === '2'`, 15000);
    const signed = await x.message({
      type: 'SIDECAR_OWNER_SIGN',
      expectedPubkey: x.me,
      event: {
        kind: 10002,
        created_at: t0 + 40,
        tags: [
          ['r', 'wss://web-1.example.com'],
          ['r', 'wss://web-2.example.com'],
          ['r', 'wss://web-3.example.com'],
          ['r', 'wss://web-4.example.com'],
        ],
        content: '',
      },
    });
    assert.ok(signed && signed.ok, 'background signed kind:10002');
    await x.waitFor(`document.querySelectorAll('.account-stat-num')[2]?.textContent === '4'`, 15000);

    // Check heading + refresh layout across English, Arabic (RTL), and pseudo-locale (en-XA).
    for (const [locale, rtl] of [['en', false], ['ar', true], ['en-XA', false]]) {
      await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { language: locale } });
      await x.reload();
      assert.ok(await x.evaluate(click('.tab[data-tab=profile]')));
      await x.waitFor(`!!document.querySelector('.nip65-title-row .nip65-refresh')`, 15000);
      await x.waitFor(`!document.querySelector('.nip65-refresh').classList.contains('spinning')`, 15000);
      const geom = await x.evaluate(`(() => {
        const rect = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
        const aria = document.querySelector('.nip65-refresh').getAttribute('aria-label');
        return { setting: rect('.nip65-setting'), row: rect('.nip65-title-row'), h3: rect('.nip65-title-row h3'), btn: rect('.nip65-refresh'), aria, dir: document.documentElement.dir };
      })()`);
      assert.ok(geom.aria && geom.aria.length > 0, `${locale}: refresh button has an accessible name`);
      assert.ok(geom.btn.width >= 24 && geom.btn.height >= 24, `${locale}: refresh button keeps its metrics`);
      assert.ok(geom.btn.left >= geom.setting.left - 1 && geom.btn.right <= geom.setting.right + 1, `${locale}: refresh button inside setting`);
      assert.ok(geom.h3.left >= geom.setting.left - 1 && geom.h3.right <= geom.setting.right + 1, `${locale}: heading inside setting`);
      if (rtl) {
        assert.equal(geom.dir, 'rtl');
        assert.ok(geom.btn.right <= geom.h3.left + 1, 'Arabic: refresh button sits to the left of the heading without overlapping');
      } else {
        assert.ok(geom.h3.right <= geom.btn.left + 1, `${locale}: refresh button sits to the right of the heading without overlapping`);
      }
      if (locale !== 'en') await shot('relays-' + locale);
    }
  } finally { x.close(); }
});

test('landing on Profile -> Relays shows no empty-list or missing-write-relay warning while loading', opts, async (t) => {
  let x;
  try { x = await startExtension({ relayDelayMs: 600 }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const t0 = Math.floor(Date.now() / 1000);
    x.put({ kind: 10002, created_at: t0, tags: [['r', 'wss://slow-load.example.com']], content: '' }, 'me');
    await x.reload();

    // Open Profile tab while the relay lookup takes 600ms — long enough for loadRelayIcons()
    // (local storage) to resolve first, which previously triggered renderRows() on an empty array.
    assert.ok(await x.evaluate(click('.tab[data-tab=profile]')));
    await x.waitFor(`!!document.querySelector('.nip65-setting')`, 15000);
    await sleep(150);

    const mid = await x.evaluate(`(() => ({
      spinning: document.querySelector('.nip65-refresh')?.classList.contains('spinning') || false,
      status: document.querySelector('.nip65-status')?.textContent || '',
      listText: document.querySelector('.nip65-list')?.textContent?.trim() || '',
      warnText: document.querySelector('.nip65-warn')?.textContent?.trim() || '',
      publishDisabled: document.querySelector('.nip65-publish button')?.disabled ?? null,
    }))()`);
    assert.equal(mid.spinning, true, 'lookup should still be in flight during the check');
    assert.equal(mid.listText, '', 'must not flash "No relays yet" while loading');
    assert.equal(mid.warnText, '', 'must not flash "No write relays selected" while loading');
    assert.equal(mid.publishDisabled, true, 'Publish stays disabled until initial load finishes');

    // Once the relay answers, the rows appear cleanly. The list shown is the published one,
    // so Publish stays held until something changes (relay-publish-unchanged.browser.test.js).
    await x.waitFor(`[...document.querySelectorAll('.nip65-url')].map((e) => e.textContent).join(',') === 'wss://slow-load.example.com'`, 15000);
    const done = await x.evaluate(`(() => ({
      warnText: document.querySelector('.nip65-warn')?.textContent?.trim() || '',
      publishDisabled: document.querySelector('.nip65-publish button')?.disabled ?? null,
    }))()`);
    assert.equal(done.warnText, '');
    assert.equal(done.publishDisabled, true, 'Publish offered for the list already published');
    await x.evaluate(`document.querySelector('.nip65-row input[type=checkbox]').click()`);
    assert.equal(await x.evaluate(`document.querySelector('.nip65-publish button').disabled`), false, 'a change left Publish held');
  } finally { x.close(); }
});
