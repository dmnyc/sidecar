'use strict';

// The full-size composer's review counts down along a bar: it reaches empty as the note goes out,
// Post now stands where Post stood on the larger card, and a long note scrolls inside its own frame
// instead of pushing the buttons off. The real extension in Chrome.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const opts = { skip: !CHROME ? 'no browser found' : FIREFOX ? 'Chrome only: sizes the window through DevTools' : false, timeout: 120000 };
const read = `JSON.stringify((() => {
  const r = (s) => { const e = document.querySelector(s); return e ? e.getBoundingClientRect() : null; };
  const c = r('.compose-sheet'), pane = '#compose-countdown ', post = r(pane + '.primary'), track = r(pane + '.countdown-track'), fill = r(pane + '.countdown-fill'), num = r(pane + '.countdown-num');
  return { card: c.height, cardBottom: innerHeight - c.bottom, post: post && post.bottom, postRight: post && c.right - post.right, left: track && track.left, track: track && track.width, share: track && fill.width / track.width,
    num: document.querySelector(pane + '.countdown-num') && document.querySelector(pane + '.countdown-num').textContent, numRight: num && num.right,
    note: r(pane + '.countdown-preview') && r(pane + '.countdown-preview').height };
})())`;

test('the bar runs down as the note waits, and Post now holds Post’s place', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { noteCountdown: true, noteCountdownSecs: 5, composeLarge: true } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    const size = async (width, height) => { await tab.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await sleep(150); };
    const until = async (expr, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await tab.evaluate(expr)) return; throw new Error('timed out: ' + expr); };
    const shot = async (name) => { if (process.env.SHOTS) fs.writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from((await tab.cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
    const write = (text) => tab.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, ${JSON.stringify(text)}); })()`);
    const review = async () => { await tab.evaluate(`document.getElementById('compose-post').click()`); await until(`!!document.querySelector('#compose-countdown:not(.hidden) .countdown-line')`); };
    const cancel = async () => { await tab.evaluate(`document.querySelector('#compose-countdown .ghost').click()`); await until(`document.getElementById('compose-countdown').classList.contains('hidden')`); };
    const at = async () => JSON.parse(await tab.evaluate(read));
    await size(1400, 900);
    await until(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`, 15000);

    await write('A short note, on its way out.');
    await sleep(500);
    const postWas = await tab.evaluate(`document.getElementById('compose-post').getBoundingClientRect().bottom`);
    await review();
    const first = await at();
    assert.equal(first.num, '5');
    assert.ok(first.share > 0.7, `starts full: ${first.share}`);
    assert.ok(first.track > 400, `the bar takes the room: ${first.track}`);
    assert.ok(Math.abs(first.post - postWas) <= 3, `Post now is where Post was: ${postWas}, ${first.post}`);
    await sleep(2100);
    const later = await at();
    assert.ok(later.share < first.share - 0.25, `runs down: ${first.share} to ${later.share}`);
    assert.ok(Math.abs(later.left - first.left) <= 1, 'the bar stays where it began');
    await shot('cd-big');
    await cancel();

    // A long note: its frame scrolls and the buttons stay in the window.
    await write(Array(80).fill('A line of the note').join('\n')); await sleep(400);
    await review(); await tab.evaluate('scrollTo(0, 0)');
    const long = await at();
    assert.ok(long.post < 900 && long.cardBottom > 0, `a long note keeps its buttons in sight: ${JSON.stringify(long)}`);
    await shot('cd-long');
    await cancel();

    // The regular card, and a narrow window, where the bar takes its own row.
    await tab.evaluate(`document.getElementById('compose-size').click()`);
    await write('A short note, on its way out.'); await sleep(400);
    await review(); await sleep(900);
    assert.ok((await at()).track > 200);
    await shot('cd-small');
    await size(420, 800);
    const slim = await at();
    assert.ok(slim.track > 250 && slim.postRight >= 0, `a narrow window: ${JSON.stringify(slim)}`);
    await shot('cd-narrow');
    await cancel();
    await size(1400, 900);

    if (process.env.SHOTS) {
      await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { noteCountdownSecs: 30, composeLarge: true } });
      await review(); await sleep(6000);
      for (const th of process.env.THEMES.split(',')) { await tab.evaluate(`document.documentElement.dataset.theme='${th}'`); await sleep(1100); await shot('cdt-' + th); }
      await tab.evaluate(`document.documentElement.dir='rtl'`); await sleep(200); await shot('cdt-zrtl');
      await cancel();
      await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { noteCountdownSecs: 5 } });
    }

    // Left alone, it goes out as the bar empties.
    await review();
    let low = 1;
    for (const end = Date.now() + 9000; Date.now() < end; await sleep(60)) {
      const now = await at();
      if (now.share === null || now.num === null) break;
      low = Math.min(low, now.share);
    }
    assert.ok(low < 0.1, `empty by the time it posts: ${low}`);
    for (let i = 0; i < 100 && !x.relay.events.some((e) => e.kind === 1 && e.content === 'A short note, on its way out.'); i++) await sleep(100);
    assert.ok(x.relay.events.some((e) => e.kind === 1 && e.content === 'A short note, on its way out.'), 'the note went out by itself');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
