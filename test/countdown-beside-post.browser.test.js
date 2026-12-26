'use strict';

// THE SEND COUNTDOWN SITS BESIDE POST. It was a row in the composer's ••• menu, where nothing on
// screen said Post would wait until it was pressed and didn't send. A clock button now shows the
// seconds, or the clock alone when the countdown is off, and opens only that setting: the
// account's one, shared by both composers, a comment on a page, and Settings.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };
const stored = `chrome.storage.local.get('sidecar_settings').then((r) => { const s = r.sidecar_settings || {}; return [s.noteCountdown !== false, s.noteCountdownSecs || 15]; })`;
const wait = (root) => `(() => {
  const w = document.querySelector('${root} .compose-wait');
  if (!w) return null;
  const cs = getComputedStyle(w);
  return { text: w.textContent, label: w.getAttribute('aria-label'), expanded: w.getAttribute('aria-expanded'), shown: cs.display !== 'none' && cs.visibility !== 'hidden' };
})()`;
const surface = `(() => {
  const s = document.querySelector('.compose-more-layer:not(.is-closing) .compose-more-surface');
  if (!s) return null;
  const r = s.getBoundingClientRect();
  return {
    title: s.querySelector('.compose-more-title').textContent, name: s.getAttribute('aria-label'),
    rows: [...s.querySelectorAll('[data-option]')].map((e) => e.dataset.option),
    pills: [...s.querySelectorAll('[data-countdown-secs]')].map((e) => e.textContent),
    on: [...s.querySelectorAll('[data-countdown-secs].is-active')].map((e) => e.textContent),
    sub: s.querySelector('.compose-more-copy span').textContent,
    onScreen: r.top >= 0 && r.left >= 0 && Math.round(r.right) <= innerWidth && Math.round(r.bottom) <= innerHeight,
  };
})()`;
const until = async (read, ok) => { let v; for (let i = 0; i < 24; i++) { v = await read(); if (ok(v)) return v; await sleep(250); } return v; };

test('the clock beside Post shows and sets the countdown, in both composers and a comment', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1100, height: 760, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!window.SidecarLongform && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    const onPage = () => tab.evaluate(wait('.compose-foot'));
    assert.deepEqual(await until(onPage, (w) => w && w.shown), { text: '15s', label: 'Send countdown: 15s', expanded: 'false', shown: true });
    const beside = await tab.evaluate(`document.querySelector('.compose-wait').nextElementSibling.id`);
    assert.equal(beside, 'compose-post');

    // It opens its own setting and nothing else.
    await tab.evaluate(`document.querySelector('.compose-wait').click()`);
    const s = await tab.evaluate(surface);
    assert.deepEqual(s, { title: 'Send countdown', name: 'Send countdown', rows: ['countdown'], pills: ['5s', '10s', '15s', '25s', '30s'], on: ['15s'], sub: 'You have 15s to cancel.', onScreen: true });
    assert.equal((await onPage()).expanded, 'true');
    await tab.evaluate(`document.querySelector('[data-countdown-secs="30"]').click()`);
    assert.equal((await onPage()).text, '30s');
    assert.deepEqual(await until(() => tab.evaluate(stored), (v) => v[1] === 30), [true, 30]);
    // Off: the clock stays, as the way back on.
    await tab.evaluate(`document.querySelector('.compose-more-surface .compose-ios-switch').click()`);
    assert.deepEqual(await until(() => tab.evaluate(stored), (v) => !v[0]), [false, 30]);
    assert.deepEqual(await onPage(), { text: '', label: 'Send countdown: off', expanded: 'true', shown: true });
    assert.equal((await tab.evaluate(surface)).sub, 'Posts immediately when you press Post');
    // Escape shuts it and hands focus back to the clock.
    await tab.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    assert.equal(await tab.evaluate(`document.activeElement.classList.contains('compose-wait')`), true);
    // No dot on •••: it is not an option of this post.
    assert.equal(await tab.evaluate(`document.querySelector('.compose-more-dot').classList.contains('hidden')`), true);

    // Articles and recipes are reviewed without a countdown; a poll waits as a note does.
    for (const [kind, shown] of [['article', false], ['recipe', false], ['poll', true], ['note', true]]) {
      await tab.evaluate(`[...document.querySelectorAll('.lf-mode-row [role="tab"], .lf-mode-row button')].find((b) => new RegExp('^${kind}$', 'i').test(b.textContent.trim())).click()`);
      const w = await until(onPage, (v) => v.shown === shown);
      assert.equal(w.shown, shown, `${kind}: the clock is ${shown ? 'missing' : 'showing'}`);
    }

    // Saved drafts has nothing to post, so neither button is there.
    await tab.evaluate(`document.querySelector('.compose-editor').focus()`); await tab.type('A note'); await sleep(900);
    await tab.evaluate(`document.getElementById('compose-drafts-btn').click()`);
    if (await tab.evaluate(`document.getElementById('compose-post').classList.contains('hidden')`)) {
      assert.equal((await onPage()).shown, false, 'the clock shows over Saved drafts');
      await until(() => tab.evaluate(`!!document.querySelector('.compose-drafts-back')`), Boolean);
      await tab.evaluate(`document.querySelector('.compose-drafts-back').click()`);
      assert.equal((await onPage()).shown, true);
    } else assert.fail('Saved drafts did not open');

    // The panel's composer: the same setting, followed when it changes in the other one.
    await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(600);
    await x.evaluate(`document.getElementById('compose-note-btn').click()`);
    const inPanel = () => x.evaluate(wait('#modal'));
    assert.deepEqual(await until(inPanel, (w) => w && w.shown), { text: '', label: 'Send countdown: off', expanded: 'false', shown: true });
    await tab.evaluate(`document.querySelector('.compose-wait').click()`);
    await tab.evaluate(`document.querySelector('.compose-more-surface .compose-ios-switch').click()`);
    assert.equal((await until(inPanel, (w) => w.text === '30s')).text, '30s', 'the panel did not follow the change');
    // Beside Post on one row, neither squeezed.
    const row = await x.evaluate(`(() => { const [w, p] = document.querySelector('#modal .compose-post-row').children; const a = w.getBoundingClientRect(), b = p.getBoundingClientRect(); return { apart: b.left >= a.right, level: Math.abs((a.top + a.bottom) - (b.top + b.bottom)) < 3, post: p.scrollWidth <= p.clientWidth, half: b.width > (a.width + b.width) / 2 }; })()`);
    assert.deepEqual(row, { apart: true, level: true, post: true, half: true });
    // The character count is at the end of the Write / Preview row, after the saved check.
    await x.evaluate(`(() => { document.querySelector('#modal .compose-editor').focus(); document.execCommand('insertText', false, ' and more'); })()`);
    await until(() => x.evaluate(`!!document.querySelector('#modal .compose-saved svg')`), Boolean);
    const count = await x.evaluate(`(() => { const bar = document.querySelector('#modal .compose-tabs'); const c = bar.lastElementChild; const b = bar.getBoundingClientRect(), r = c.getBoundingClientRect(), k = bar.querySelector('.compose-saved').getBoundingClientRect(); return { last: c.classList.contains('compose-count'), says: /^\\d+ characters$/.test(c.textContent), atEnd: b.right - r.right < 8, before: k.right <= r.left, one: document.querySelectorAll('#modal .compose-count').length }; })()`);
    assert.deepEqual(count, { last: true, says: true, atEnd: true, before: true, one: 1 });
    // Where a language's words leave no room for it, the number alone, and never past the edge.
    await x.screenshot(require('node:path').join(require('node:os').tmpdir(), 'sidecar-countdown-panel.png')); // at the panel's own width from here
    const tight = await x.evaluate(`(() => { const bar = document.querySelector('#modal .compose-tabs'); bar.children[1].textContent = 'Предпросмотр текста'; document.querySelector('#modal .compose-editor').focus(); document.execCommand('insertText', false, '!'); const c = bar.lastElementChild; return { says: /^\\d+$/.test(c.textContent), title: /^\\d+ characters$/.test(c.title), fits: bar.scrollWidth <= bar.clientWidth }; })()`);
    assert.deepEqual(tight, { says: true, title: true, fits: true });
    // ••• has no countdown row.
    await x.evaluate(`document.querySelector('#modal .compose-more-btn').click()`);
    assert.equal((await x.evaluate(surface)).rows.includes('countdown'), false);
    // A comment on a page waits by the same setting, so it has the clock and none of •••.
    await x.reload();
    await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(600);
    await x.evaluate(`document.getElementById('comment-btn').click()`);
    assert.equal((await until(inPanel, (w) => w && w.shown)).text, '30s', 'no clock on a comment');
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .compose-more-btn')`), false);
    await x.evaluate(`document.querySelector('#modal .compose-wait').click()`);
    assert.deepEqual((await x.evaluate(surface)).rows, ['countdown']);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
