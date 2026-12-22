'use strict';

// THE STREAM DIRECTORY'S SEARCH AND FILTER. The real extension in Chrome: under the
// Live, Music, Radio tabs, the row of views ends in a filter button and a magnifier, which
// unfolds the search field below it. The button opens a row of pills
// (All, Video, Audio rooms); a filter that is on colors the button's icon and fills its knobs,
// and while the pills are closed a line says what is showing, with a way back to everything.
// The search narrows the list by title as you type.
//
//     node --test test/stream-directory-filter.browser.test.js

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

// The video / audio room filter is off in this build (STREAM_KIND_FILTER in streams.js). Its test
// stays, and runs again on its own once the switch is turned back on.
const KIND_FILTER = /const STREAM_KIND_FILTER = true;/.test(fs.readFileSync(path.join(process.env.EXTENSION_ROOT || path.join(__dirname, '..'), 'streams.js'), 'utf8'));

test('the directory filter shows only audio rooms, says so, and search narrows the list', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') || (!KIND_FILTER && 'the video and audio room filter is off in this build') }, async (t) => {
  let x;
  try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    // The directory reads public relays, which the harness sends to its local indexer relay.
    const announce = (template) => x.indexer.events.push(x.sign(template, 'bea'));
    announce({ kind: 30311, created_at: now - 60, content: '', tags: [['d', 'pier'], ['title', 'Morning talk at the pier'],
      ['service', 'https://rooms.example/pier'], ['streaming', 'https://rooms.example/pier'], ['status', 'live'],
      ['L', 'com.example'], ['l', 'audiospace', 'com.example']] });
    announce({ kind: 30311, created_at: now - 50, content: '', tags: [['d', 'harbor'], ['title', 'Harbor cam at dusk'],
      ['streaming', 'https://video.example/harbor.m3u8'], ['status', 'live'], ['t', 'boats']] });
    await x.evaluate(`(() => { const q = (s) => document.querySelector(s); if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click(); return true; })()`);
    const titles = () => x.evaluate(`JSON.stringify([...document.querySelectorAll('#stream-list .stream-result-title')].map((el) => el.textContent))`).then(JSON.parse);
    await x.waitFor(`(() => { const t = [...document.querySelectorAll('#stream-list .stream-result-title')].map((el) => el.textContent); return t.includes('Morning talk at the pier') && t.includes('Harbor cam at dusk'); })()`, 20000);

    const state = () => x.evaluate(`JSON.stringify((() => {
      const q = (s) => document.querySelector(s);
      const button = q('.stream-directory-filter-toggle');
      const pills = button && document.getElementById(button.getAttribute('aria-controls'));
      const note = q('.stream-directory-filter-note');
      const vis = (el) => !!el && !el.hidden && el.getClientRects().length > 0;
      return {
        search: vis(q('.stream-live-head .stream-search-toggle')) && !vis(q('.stream-directory-search .stream-music-search')),
        searchAfterTabs: !!q('.stream-live-head') && !!(q('.stream-category-tabs').compareDocumentPosition(q('.stream-live-head')) & Node.DOCUMENT_POSITION_FOLLOWING),
        expanded: button && button.getAttribute('aria-expanded'),
        pills: vis(pills),
        pressed: pills ? [...pills.querySelectorAll('.stream-music-subfilter')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent) : [],
        fills: button ? [...button.querySelectorAll('circle')].map((c) => c.getAttribute('fill')) : [],
        note: vis(note) ? note.textContent : null,
      };
    })())`).then(JSON.parse);

    let s = await state();
    assert.equal(s.search, true, 'no magnifier, or the field is not folded away');
    assert.equal(s.searchAfterTabs, true, 'the search row is not under the category tabs, as in Music');
    assert.equal(s.pills, false, 'the filter pills show before the filter button is tapped');
    assert.equal(s.expanded, 'false');
    assert.deepEqual(s.fills, ['none', 'none'], 'the knobs are filled with no filter on');

    await x.evaluate(`document.querySelector('.stream-directory-filter-toggle').click()`);
    s = await state();
    assert.equal(s.pills, true, 'the filter button did not open the pills');
    assert.equal(s.expanded, 'true');
    assert.deepEqual(s.pressed, ['All']);

    await x.evaluate(`[...document.querySelectorAll('.stream-directory-filters .stream-music-subfilter')].find((b) => b.textContent === 'Audio rooms').click()`);
    assert.deepEqual(await titles(), ['Morning talk at the pier'], 'Audio rooms still lists video');
    s = await state();
    assert.deepEqual(s.pressed, ['Audio rooms']);
    assert.deepEqual(s.fills, ['currentColor', 'currentColor'], 'the knobs are not filled with a filter on');
    assert.equal(s.note, null, 'the note shows while the pills are open');

    await x.evaluate(`document.querySelector('.stream-directory-filter-toggle').click()`);
    s = await state();
    assert.equal(s.pills, false);
    assert.match(s.note || '', /Showing audio rooms/, 'no note says only rooms are showing');
    assert.match(s.note || '', /Show all/);

    await x.evaluate(`document.querySelector('.stream-directory-filter-note button').click()`);
    s = await state();
    assert.equal(s.note, null, 'Show all left the note up');
    assert.deepEqual(s.fills, ['none', 'none'], 'Show all left the knobs filled');
    assert.deepEqual((await titles()).sort(), ['Harbor cam at dusk', 'Morning talk at the pier'], 'Show all did not bring every stream back');

    // Search narrows by title and by category, as you type.
    await x.evaluate(`document.querySelector('.stream-search-toggle').click()`);
    await x.evaluate(`(() => { const i = document.querySelector('.stream-directory-search .stream-music-search'); i.value = 'HARBOR'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await x.waitFor(`document.querySelectorAll('#stream-list .stream-result-title').length === 1`, 5000);
    assert.deepEqual(await titles(), ['Harbor cam at dusk']);
    await x.evaluate(`(() => { const i = document.querySelector('.stream-directory-search .stream-music-search'); i.value = 'nothing like this'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await x.waitFor(`/No streams match your search/.test(document.querySelector('#stream-list .stream-empty')?.textContent || '')`, 5000);

    // Music has its own search: the directory's row is not on that tab.
    const music = await x.evaluate(`!!document.querySelector('.stream-category-tabs [data-category="music"]')`);
    if (music) {
      await x.evaluate(`document.querySelector('.stream-category-tabs [data-category="music"]').click()`);
      const hidden = await x.evaluate(`(() => { const r = document.querySelector('.stream-directory-search'); return !r || r.hidden || !r.getClientRects().length; })()`);
      assert.equal(hidden, true, 'the stream search shows on the Music tab');
    }
  } finally {
    if (x) x.close();
  }
});

// With the filter off: no filter button beside the search, every stream listed, and the search
// still narrows the list by title.
test('with the filter off, the magnifier stands alone, unfolds the search, and folding it brings the list back', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') || (KIND_FILTER && 'the filter is on in this build') }, async (t) => {
  let x;
  try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const announce = (template) => x.indexer.events.push(x.sign(template, 'bea'));
    announce({ kind: 30311, created_at: now - 60, content: '', tags: [['d', 'pier'], ['title', 'Morning talk at the pier'],
      ['service', 'https://rooms.example/pier'], ['streaming', 'https://rooms.example/pier'], ['status', 'live'],
      ['L', 'com.example'], ['l', 'audiospace', 'com.example']] });
    announce({ kind: 30311, created_at: now - 50, content: '', tags: [['d', 'harbor'], ['title', 'Harbor cam at dusk'],
      ['streaming', 'https://video.example/harbor.m3u8'], ['status', 'live']] });
    await x.evaluate(`(() => { const q = (s) => document.querySelector(s); if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click(); return true; })()`);
    const titles = () => x.evaluate(`JSON.stringify([...document.querySelectorAll('#stream-list .stream-result-title')].map((el) => el.textContent))`).then(JSON.parse);
    await x.waitFor(`document.querySelectorAll('#stream-list .stream-result-title').length === 2`, 20000);
    const vis = (sel) => x.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.hidden && el.getClientRects().length > 0; })()`);
    const field = '.stream-directory-search .stream-music-search', glass = '.stream-live-head .stream-search-toggle';
    const has = (sel) => x.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(sel)})`);
    const attr = (name) => x.evaluate(`document.querySelector('.stream-search-toggle').getAttribute(${JSON.stringify(name)})`);
    assert.equal(await vis(glass), true, 'no magnifier');
    assert.equal(await vis(field), false, 'the search field is not folded away');
    assert.deepEqual([await attr('aria-expanded'), await attr('aria-label')], ['false', 'Search streams']);
    await x.evaluate(`document.querySelector('.stream-search-toggle').click()`);
    assert.equal(await vis(field), true, 'the magnifier did not unfold the field');
    assert.equal(await has(field), true, 'the field did not take focus');
    assert.deepEqual([await attr('aria-expanded'), await attr('aria-label')], ['true', 'Close search']);
    assert.equal(await vis('.stream-live-head .stream-directory-filter-toggle'), false, 'the filter button shows with the filter off');
    assert.equal(await vis('.stream-directory-filters'), false);
    assert.equal(await vis('.stream-directory-search .stream-directory-filter-note'), false);
    assert.deepEqual((await titles()).sort(), ['Harbor cam at dusk', 'Morning talk at the pier']);
    await x.evaluate(`(() => { const i = document.querySelector('.stream-directory-search .stream-music-search'); i.value = 'pier'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await x.waitFor(`document.querySelectorAll('#stream-list .stream-result-title').length === 1`, 5000);
    assert.deepEqual(await titles(), ['Morning talk at the pier']);
    // Words in the field keep it open from one view to the next, and Escape clears and folds it,
    // leaving the list up.
    const pick = (view) => x.evaluate(`document.querySelector('.stream-live-views [data-view="${view}"]').click()`);
    await pick('upcoming'); await pick('live');
    assert.equal(await vis(field), true, 'a search in use folded away');
    assert.deepEqual(await titles(), ['Morning talk at the pier']);
    await x.evaluate(`document.querySelector('${field}').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    assert.equal(await vis(field), false, 'Escape did not fold the field');
    assert.equal(await has(glass), true, 'focus did not go back to the magnifier');
    assert.equal(await vis('#stream-directory'), true, 'Escape closed the list too');
    assert.deepEqual((await titles()).sort(), ['Harbor cam at dusk', 'Morning talk at the pier'], 'folding left the list narrowed');
    // An empty field folds on its own when the view changes.
    await x.evaluate(`document.querySelector('.stream-search-toggle').click()`);
    await pick('upcoming');
    assert.equal(await vis(field), false, 'an empty field stayed open in another view');
    // Favorites with nothing in it offers no search.
    await x.evaluate(`document.getElementById('stream-saved-toggle').click()`);
    assert.equal(await vis(glass), false, 'empty Favorites offers a search');
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});
