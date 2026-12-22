'use strict';

// LIVE, MUSIC, RADIO, AND LIVE'S THREE VIEWS. The real extension in Chrome: the directory's tab
// bar holds three tabs spread evenly, and Live holds Now, Replays and Upcoming as pills, Now
// first. Replays lists only streams with a replay, without saying so on each row, and ends in a
// row that counts the streams that ended without one and opens them. The filter and search
// apply in every view, and Live goes back to the view it was left on.
//
//     node --test test/stream-live-views.browser.test.js

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
// The video / audio room filter is off in this build (STREAM_KIND_FILTER in streams.js); its part
// of this test runs again once the switch is turned back on.
const KIND_FILTER = /const STREAM_KIND_FILTER = true;/.test(fs.readFileSync(path.join(process.env.EXTENSION_ROOT || path.join(__dirname, '..'), 'streams.js'), 'utf8'));

test('Live holds Now, Replays and Upcoming; Replays folds the streams without a replay into one row', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
  let x;
  try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const announce = (who, d, title, status, extra, ago) => x.indexer.events.push(x.sign({ kind: 30311, created_at: now - ago, content: '',
      tags: [['d', d], ['title', title], ['status', status], ...extra] }, who));
    announce('bea', 'harbor', 'Harbor cam at dusk', 'live', [['streaming', 'https://video.example/harbor.m3u8']], 60);
    announce('dan', 'pier', 'Morning talk at the pier', 'live', [['service', 'https://rooms.example/pier'], ['l', 'audiospace', 'com.example']], 40);
    announce('bea', 'meetup', 'Nostr design meetup', 'ended', [['recording', 'https://video.example/r1.mp4'], ['ends', String(now - 86000)]], 86000);
    announce('cal', 'workshop', 'Lightning workshop', 'ended', [['recording', 'https://video.example/r2.mp4'], ['ends', String(now - 180000)]], 180000);
    announce('cal', 'roomrec', 'Recorded room', 'ended', [['service', 'https://rooms.example/rec'], ['l', 'audiospace', 'com.example'], ['recording', 'https://video.example/r3.mp4'], ['ends', String(now - 90000)]], 90000);
    announce('dan', 'jam', 'Late night jam', 'ended', [['image', 'https://img.example/jam.png'], ['ends', String(now - 45000)]], 45000);
    announce('dan', 'chat', 'Coffee chat', 'ended', [['summary', 'Talk'], ['ends', String(now - 290000)]], 290000);
    announce('bea', 'call', 'Weekly builders call', 'planned', [['starts', String(now + 86400)]], 1000);

    await x.evaluate(`(() => { const q = (s) => document.querySelector(s); if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click(); return true; })()`);
    await x.waitFor(`[...document.querySelectorAll('#stream-list .stream-result-title')].some((el) => el.textContent === 'Harbor cam at dusk')`, 20000);

    const state = () => x.evaluate(`JSON.stringify((() => {
      const q = (s) => document.querySelector(s);
      const vis = (el) => !!el && !el.hidden && el.getClientRects().length > 0;
      const tabs = [...document.querySelectorAll('.stream-category-tabs > button')];
      const views = q('.stream-live-views');
      const ended = q('#stream-ended-toggle');
      return {
        tabs: tabs.map((b) => b.dataset.category),
        pressedTab: tabs.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.category),
        widths: tabs.map((b) => Math.round(b.getBoundingClientRect().width)),
        views: vis(views) ? [...views.children].map((b) => b.textContent) : null,
        pressedView: views ? [...views.children].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent) : [],
        viewsBeforeList: !!views && !!(views.compareDocumentPosition(q('#stream-list')) & Node.DOCUMENT_POSITION_FOLLOWING),
        searchEndsRow: !!views && (() => { const v = [...views.children].pop().getBoundingClientRect(), b = q('.stream-search-toggle').getBoundingClientRect(); return b.left >= v.right && b.top < v.bottom && b.bottom > v.top; })(),
        // Views are words: nothing drawn around a choice, the chosen one in the gold the tab wears.
        viewLook: views ? [...views.children].map((b) => { const cs = getComputedStyle(b); return { border: cs.borderTopWidth, bg: cs.backgroundColor, color: cs.color }; }) : [],
        gold: getComputedStyle(tabs.find((b) => b.getAttribute('aria-pressed') === 'true')).color,
        titles: [...document.querySelectorAll('#stream-list .stream-result-title')].map((el) => el.textContent),
        lines: [...document.querySelectorAll('#stream-list .stream-result-time')].map((el) => el.textContent),
        empty: q('#stream-list .stream-empty')?.textContent || null,
        ended: vis(ended) ? { label: ended.querySelector('.stream-ended-label').textContent, count: ended.querySelector('.stream-ended-count').textContent, name: ended.getAttribute('aria-label'), expanded: ended.getAttribute('aria-expanded') } : null,
        more: vis(q('#stream-more-toggle')),
        fold: vis(q('#stream-more-list')) ? [...q('#stream-more-list').querySelectorAll('.stream-result-title')].map((el) => el.textContent) : null,
        search: vis(q('.stream-search-toggle')),
      };
    })())`).then(JSON.parse);
    const pick = (label) => x.evaluate(`[...document.querySelectorAll('.stream-live-views button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);

    // Three tabs, spread evenly, Live pressed, and Now pressed under it.
    let s = await state();
    assert.deepEqual(s.tabs, ['live', 'music', 'radio'], 'the tab bar is not Live, Music, Radio');
    assert.deepEqual(s.pressedTab, ['live']);
    assert.ok(Math.max(...s.widths) - Math.min(...s.widths) <= 1, 'the tabs are not spread evenly: ' + s.widths.join(', '));
    assert.deepEqual(s.views, ['Now', 'Replays', 'Upcoming'], 'no Now / Replays / Upcoming pills under Live');
    assert.deepEqual(s.pressedView, ['Now']);
    assert.equal(s.viewsBeforeList, true);
    assert.equal(s.searchEndsRow, true, 'the magnifier is not at the end of the views\' row');
    for (const look of s.viewLook) {
      assert.equal(look.border, '0px', 'a view is drawn as a pill');
      assert.match(look.bg, /rgba\(0, 0, 0, 0\)|transparent/, 'a view has a background');
    }
    assert.equal(s.viewLook[0].color, s.gold, 'the chosen view is not in gold');
    assert.notEqual(s.viewLook[1].color, s.gold, 'an unchosen view is in gold');
    assert.deepEqual(s.titles.sort(), ['Harbor cam at dusk', 'Morning talk at the pier']);
    assert.equal(s.ended, null, 'Now ends in the replay row');

    // Replays: streams with a replay, no "Replay available" on each, and the rest behind one row.
    await pick('Replays');
    await x.waitFor(`[...document.querySelectorAll('#stream-list .stream-result-title')].some((el) => el.textContent === 'Lightning workshop')`, 20000);
    await x.waitFor(`!document.getElementById('stream-ended-toggle').hidden`, 20000);
    s = await state();
    assert.deepEqual(s.pressedTab, ['live'], 'Replays is not under the Live tab');
    assert.deepEqual(s.pressedView, ['Replays']);
    assert.deepEqual(s.titles.sort(), ['Lightning workshop', 'Nostr design meetup', 'Recorded room']);
    assert.ok(!s.lines.some((line) => /Replay available|No recording/.test(line)), 'a Replays row still says whether it has a replay: ' + s.lines.join(' | '));
    assert.deepEqual(s.ended, { label: 'Ended without a replay', count: '2', name: '2 streams ended without a replay', expanded: 'false' });
    assert.equal(s.more, false, 'More shows beside the row that does its job');
    assert.equal(s.fold, null);
    await x.evaluate(`document.getElementById('stream-ended-toggle').click()`);
    s = await state();
    assert.equal(s.ended.expanded, 'true');
    assert.deepEqual(s.fold.sort(), ['Coffee chat', 'Late night jam'], 'the row did not open the streams that ended without a replay');

    if (KIND_FILTER) {
      // The filter is one segmented bar. Replays offers All and Video only, since rooms are not
      // recorded, and Video narrows it.
      const seg = () => x.evaluate(`JSON.stringify([...document.querySelectorAll('.stream-directory-filters .stream-music-subfilter')].filter((b) => !b.hidden && b.getClientRects().length).map((b) => b.textContent))`).then(JSON.parse);
      const choose = (label) => x.evaluate(`[...document.querySelectorAll('.stream-directory-filters .stream-music-subfilter')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
      await x.evaluate(`document.querySelector('.stream-directory-filter-toggle').click()`);
      assert.deepEqual(await seg(), ['All', 'Video'], 'Replays offers Audio rooms');
      const bar = await x.evaluate(`(() => { const b = document.querySelector('.stream-directory-filters'); const cs = getComputedStyle(b); const r = b.getBoundingClientRect(); const kids = [...b.children].filter((k) => !k.hidden).map((k) => k.getBoundingClientRect()); return { border: cs.borderTopWidth, oneRow: kids.every((k) => Math.abs(k.top - kids[0].top) < 1), inside: kids.every((k) => k.left >= r.left && k.right <= r.right), kidBorder: getComputedStyle(b.children[0]).borderTopWidth }; })()`);
      assert.deepEqual(bar, { border: '1px', oneRow: true, inside: true, kidBorder: '0px' }, 'the filter is not one outlined bar of segments');
      await choose('Video');
      s = await state();
      assert.deepEqual(s.titles.sort(), ['Lightning workshop', 'Nostr design meetup'], 'Video did not narrow Replays');

      // Upcoming offers Audio rooms again, with its own empty sentence.
      await pick('Upcoming');
      assert.deepEqual(await seg(), ['All', 'Video', 'Audio rooms']);
      await choose('Audio rooms');
      s = await state();
      assert.deepEqual(s.pressedView, ['Upcoming']);
      assert.match(s.empty || '', /No upcoming audio rooms found/);
      // Audio rooms reads as All in Replays, and comes back on leaving it.
      await pick('Replays');
      s = await state();
      assert.deepEqual(s.titles.sort(), ['Lightning workshop', 'Nostr design meetup', 'Recorded room'], 'Audio rooms emptied Replays');
      assert.equal(await x.evaluate(`document.querySelector('.stream-directory-filters [aria-pressed="true"]').textContent`), 'All');
      await pick('Upcoming');
      assert.equal(await x.evaluate(`document.querySelector('.stream-directory-filters [aria-pressed="true"]').textContent`), 'Audio rooms');
      await choose('All');
      s = await state();
      assert.deepEqual(s.titles, ['Weekly builders call']);
      assert.equal(s.ended, null);
      assert.equal(s.search, true, 'no search row on Upcoming');
    } else {
      // No filter: Upcoming lists what is planned, with no filter button beside the search.
      assert.equal(await x.evaluate(`(() => { const b = document.querySelector('.stream-directory-filter-toggle'); return !!b && !b.hidden && b.getClientRects().length > 0; })()`), false, 'the filter button shows with the filter off');
      await pick('Upcoming');
      s = await state();
      assert.deepEqual(s.pressedView, ['Upcoming']);
      assert.deepEqual(s.titles, ['Weekly builders call']);
      assert.equal(s.ended, null);
      assert.equal(s.search, true, 'no search row on Upcoming');
    }

    // Music, then back to Live: the view it was left on.
    await x.evaluate(`document.querySelector('.stream-category-tabs [data-category="music"]').click()`);
    s = await state();
    assert.deepEqual(s.pressedTab, ['music']);
    assert.equal(s.views, null, 'Live\'s pills show on Music');
    await x.evaluate(`document.querySelector('.stream-category-tabs [data-category="live"]').click()`);
    s = await state();
    assert.deepEqual(s.pressedTab, ['live']);
    assert.deepEqual(s.pressedView, ['Upcoming'], 'Live did not go back to the view it was left on');
    assert.deepEqual(s.titles, ['Weekly builders call']);

    // Saved lists every saved stream, so the views step aside.
    await x.evaluate(`document.getElementById('stream-saved-toggle').click()`);
    s = await state();
    assert.equal(s.views, null, 'Live\'s pills show over Saved');
    await x.evaluate(`document.getElementById('stream-saved-toggle').click()`);
    s = await state();
    assert.deepEqual(s.pressedView, ['Upcoming']);
  } finally {
    if (x) x.close();
  }
});

// EVERY control in the list, in every tab, with its own ring: the list scrolls, and its clip
// used to cut a ring drawn outside a control at its edge, the views' most of all.
test('no control in the stream list has its focus ring cut off', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
  let x;
  try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const p = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await p.viewport({ width: 360, height: 640, scale: 1 }); await sleep(1500);
    await p.evaluate(`document.querySelector('#stream-entry').click()`); await sleep(1200);
    const audit = () => p.evaluate(`JSON.stringify((() => {
      const box = document.querySelector('.stream-directory-content'), cut = []; let n = 0;
      for (const el of box.querySelectorAll('button, input, select, a[href]')) {
        if (!el.getClientRects().length || el.disabled) continue;
        el.focus({ focusVisible: true });
        const cs = getComputedStyle(el);
        const ring = cs.outlineStyle === 'none' ? 0 : Math.max(0, parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset));
        if (!ring) continue;
        n++;
        const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
        const room = Math.min(r.left - ring - b.left, b.left + box.clientWidth - r.right - ring);
        if (room < -0.1) cut.push((el.textContent || el.className).trim() + ' ' + room.toFixed(1));
      }
      return { n, cut };
    })())`).then(JSON.parse);
    for (const tab of ['live', 'music', 'radio']) {
      await p.evaluate(`document.querySelector('.stream-category-tabs [data-category="${tab}"]').click()`); await sleep(400);
      const got = await audit();
      assert.ok(got.n > 0, `${tab}: the check found no rings to measure`);
      assert.deepEqual(got.cut, [], `${tab}: focus rings cut off by the list`);
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
