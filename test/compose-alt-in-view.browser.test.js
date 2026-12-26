'use strict';

// DESCRIBING A PICTURE IS NOT DONE UNDER THE FLOATING BAR. On a long note the description
// field opens between the attachments and the footer. It pushed the footer below the window,
// the footer floated, and the bar covered the field that had just opened. Opening it now takes
// the page to its end, where the footer is back in its place below the field.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };
const IMG = 'https://image.example/long-note.jpg';
const ED = '.compose-editor';
const scrollTo = (y) => `(() => { window.scrollTo(0, ${y}); window.dispatchEvent(new Event('scroll')); })()`;

const state = `(() => {
  const dock = document.getElementById('compose-dock');
  const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
  return {
    docked: dock.classList.contains('is-docked'), dock: box('#compose-dock'), h: innerHeight,
    row: box('.compose-alt-row'), field: box('.compose-alt-text'), save: box('.compose-alt-save'),
    focused: document.activeElement === document.querySelector('.compose-alt-text'),
  };
})()`;

test('full-size composer: the description field opens clear of the floating bar', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1280, height: 800, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await sleep(600);
    // The test page draws no frames, so no smooth scroll either: frames are timed here, and
    // asked as someone who prefers less motion, the page jumps.
    await tab.evaluate(`(() => {
      window.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 16);
      const mm = window.matchMedia.bind(window); window.matchMedia = (q) => /reduced-motion/.test(q) ? { matches: true } : mm(q);
    })()`);

    await tab.evaluate(`document.querySelector('${ED}').focus()`);
    for (let i = 0; i < 30; i++) { await tab.type('Line ' + i + ' of a long note that keeps going.'); await tab.press('Enter'); }
    await tab.evaluate(`(async () => { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([${JSON.stringify(IMG)}], { type: 'text/plain' }) })]); })()`);
    await tab.press('v', { meta: true, commands: ['paste'] });
    await sleep(300);
    await tab.evaluate(`document.querySelector('.attach-row .attach-accept').click()`);
    await sleep(400);

    // From the end of the page, where the footer is in its place; and from further up, with the
    // bar floating and the picture just above it.
    const starts = {
      'the end of the page': 'document.scrollingElement.scrollHeight',
      'the picture just above the bar': `scrollY + document.getElementById('compose-thumbs').getBoundingClientRect().bottom - (innerHeight - document.getElementById('compose-dock').offsetHeight - 8)`,
    };
    for (const [from, y] of Object.entries(starts)) {
      await tab.evaluate(scrollTo(y));
      await sleep(200);
      await tab.evaluate(`document.querySelector('#compose-thumbs .compose-thumb-alt').click()`);
      // A background page's timers can run only once a second, so it is given a few.
      let s;
      for (let i = 0; i < 16; i++) {
        await sleep(250);
        await tab.evaluate(`window.dispatchEvent(new Event('scroll'))`);
        s = await tab.evaluate(state);
        if (s.focused && !s.docked) break;
      }
      const seen = JSON.stringify(s);
      assert.ok(s.focused, `from ${from}: the field is not ready to type in: ${seen}`);
      assert.ok(s.row.top >= 0, `from ${from}: the field's row starts above the window: ${seen}`);
      assert.ok(s.save.bottom <= s.dock.top, `from ${from}: the bar covers the description: ${seen}`);
      assert.equal(s.docked, false, `from ${from}: the footer is not back in its place: ${seen}`);
      // Shut again by the same chip, for the next start.
      await tab.evaluate(`document.querySelector('#compose-thumbs .compose-thumb-alt').click()`);
      await sleep(150);
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('panel composer: the whole description row is in view, Save included', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const ED = '#modal .compose-editor';
    const tab = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await tab.viewport({ width: 360, height: 780, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.getElementById('compose-fab')`)); i++) await sleep(250);
    await sleep(1500);
    await tab.evaluate(`(() => {
      window.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 16);
      const mm = window.matchMedia.bind(window); window.matchMedia = (q) => /reduced-motion/.test(q) ? { matches: true } : mm(q);
    })()`);
    await tab.evaluate(`document.getElementById('compose-fab').click()`); await sleep(600);
    await tab.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(1200);
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}')`)); i++) await sleep(250);
    await tab.evaluate(`document.querySelector('${ED}').focus()`);
    for (let i = 0; i < 30; i++) { await tab.type('Line ' + i); await tab.press('Enter'); }
    await tab.evaluate(`(async () => { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([${JSON.stringify(IMG)}], { type: 'text/plain' }) })]); })()`);
    await tab.press('v', { meta: true, commands: ['paste'] });
    await sleep(300);
    await tab.evaluate(`document.querySelector('#modal .attach-row .attach-accept').click()`);
    await sleep(500);
    await tab.evaluate(`document.querySelector('#modal .compose-thumb-alt').click()`);
    const look = `(() => {
      const row = document.querySelector('#modal .compose-alt-row');
      let sheet = row.parentElement;
      while (sheet && !(sheet.scrollHeight > sheet.clientHeight && /auto|scroll/.test(getComputedStyle(sheet).overflowY))) sheet = sheet.parentElement;
      const r = row.getBoundingClientRect(), s = sheet.getBoundingClientRect();
      return { row: [Math.round(r.top), Math.round(r.bottom)], sheet: [Math.round(s.top), Math.round(s.bottom)],
        focused: document.activeElement === row.querySelector('.compose-alt-text'), whole: r.top >= s.top && r.bottom <= s.bottom };
    })()`;
    let s;
    for (let i = 0; i < 16; i++) { await sleep(250); s = await tab.evaluate(look); if (s.focused && s.whole) break; }
    assert.ok(s.focused, 'the field is not ready to type in: ' + JSON.stringify(s));
    assert.ok(s.whole, 'part of the description row is out of sight: ' + JSON.stringify(s));
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
