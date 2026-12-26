'use strict';

// THE FLOATING BAR SHOWS WHOLE PICTURES ON ONE ROW, at any width and with any number of them.
// The strip used to scroll sideways, so its last picture was cut in half. Now the last one
// that fits is dimmed and counts the rest. Post is half the row, the same size docked or not
// and whatever it says.
//
//     node --test test/compose-dock-fit.browser.test.js
//     SIDECAR_BROWSER=firefox node --test test/compose-dock-fit.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 240000 };
const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const SHOTS = !FIREFOX && process.env.SIDECAR_SHOTS;
// A picture far wider than its tile: Firefox once measured the strip by it.
const BIG = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="3000"><rect width="4000" height="3000" fill="teal"/></svg>')}`;

const STATE = `(() => {
  const dock = document.getElementById('compose-dock'), strip = document.getElementById('compose-dock-strip');
  const box = (el) => el.getBoundingClientRect(), d = box(dock), s = box(strip), post = box(document.getElementById('compose-post'));
  const wait = document.querySelector('.compose-wait'), w = box(wait);
  const shown = [...strip.children].filter((x) => box(x).width);
  return { width: innerWidth, docked: dock.classList.contains('is-docked'), all: strip.children.length, shown: shown.length,
    cut: shown.filter((x) => { const r = box(x); return r.left < s.left - 0.5 || r.right > s.right + 0.5 || Math.round(r.width) !== 44; }).length,
    more: shown.map((x) => x.dataset.more).filter(Boolean),
    last: shown.length ? !!shown[shown.length - 1].dataset.more : false,
    height: Math.round(d.height), post: Math.round(post.width * 10) / 10,
    oneRow: Math.abs((post.top + post.bottom) - (s.top + s.bottom)) < 4 && Math.abs((post.top + post.bottom) - (w.top + w.bottom)) < 4,
    besideWait: Math.abs((post.top + post.bottom) - (w.top + w.bottom)) < 4,
    inside: post.right <= d.right + 0.5 && post.left >= d.left && w.left >= d.left,
    over: post.left < w.right - 0.5 || w.left < s.right - 0.5 };
})()`;

test('the floating bar shows whole pictures and a count, on one row', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    for (const count of [1, 4, 10]) {
      const media = Array.from({ length: count }, (_, i) => ({ url: 'https://pics.example/' + i + '.jpg' }));
      const text = Array.from({ length: 60 }, (_, i) => 'Line ' + i).join('\n');
      await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text, media, savedAt: Date.now() } } });
      const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
      for (let i = 0; i < 60 && (await tab.evaluate(`document.querySelectorAll('#compose-dock-strip .compose-dock-tile').length`)) !== count; i++) await sleep(250);
      await tab.evaluate(`document.querySelectorAll('#compose-dock-strip img').forEach((im) => { im.src = ${JSON.stringify(BIG)}; })`);
      for (const width of [1280, 1024, 390, 360]) {
        const at = count + ' at ' + width + ': ';
        await tab.viewport({ width, height: 800, scale: 1 });
        await sleep(200);
        await tab.evaluate(`(() => { document.scrollingElement.scrollTop = 0; window.dispatchEvent(new Event('scroll')); })()`);
        if (SHOTS) await tab.screenshot(path.join(SHOTS, `dock-${count}-${width}.png`), { width, height: 800 });
        await sleep(250);
        const s = await tab.evaluate(STATE);
        if (process.env.SHOW) console.log(at, JSON.stringify(s));
        // Firefox's window stops narrowing before a phone's width.
        assert.ok(s.width === width || FIREFOX, at + 'the page is ' + s.width + ' wide');
        assert.deepEqual({ docked: s.docked, all: s.all, cut: s.cut, oneRow: s.oneRow, inside: s.inside, over: s.over },
          { docked: true, all: count, cut: 0, oneRow: true, inside: true, over: false }, at + JSON.stringify(s));
        assert.ok(s.shown >= 1, at + 'a picture shows');
        assert.deepEqual(s.more, s.shown < count ? ['+' + (count - s.shown)] : [], at + 'the count is what is left out');
        assert.equal(s.last, s.shown < count, at + 'and is on the last one');
        // Post: the same whatever it says, and the same back in the card.
        const label = await tab.evaluate(`(() => { const p = document.getElementById('compose-post'), was = p.textContent; p.textContent = 'Stop mining'; const w = p.getBoundingClientRect().width; p.textContent = was; return Math.round(w * 10) / 10; })()`);
        assert.equal(label, s.post, at + 'Post changed size with its label');
        await tab.evaluate(`(() => { document.scrollingElement.scrollTop = 1e6; window.dispatchEvent(new Event('scroll')); })()`);
        await sleep(200);
        const home = await tab.evaluate(STATE);
        assert.equal(home.docked, false, at + 'back in the card');
        assert.ok(home.besideWait, at + 'the clock is beside Post in the card');
        assert.ok(Math.abs(home.post - s.post) <= 2, at + `Post is ${s.post} docked and ${home.post} in the card`);
        if (SHOTS && count === 4) await tab.screenshot(path.join(SHOTS, `home-${width}.png`), { width, height: 800 });
      }
      await tab.close();
    }
  } finally { await x.close(); }
});
