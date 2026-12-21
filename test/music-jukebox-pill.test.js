'use strict';

// THE PLAYER SUMS UP THE JUKEBOX IN ONE PILL. The genre filter under the list already shows
// every genre as a removable chip, so the player used to repeat them all, two rows deep with
// a "+1". It now shows one pill: the genre's name, a count, "Favorites" or "All genres",
// listing the genres on hover, and opening the list's genre menu when tapped.
// These run the real functions out of streams.js against a small stub DOM.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'streams.js'), 'utf8');
const start = source.indexOf('  let musicBadgePill = null;');
const CODE = source.slice(start, source.indexOf('  function syncJukeboxUi()', start));

function el(tag = 'span') {
  const node = {
    tagName: tag, hidden: false, children: [], childNodes: [], parentNode: null, attrs: {}, listeners: {},
    textContent: '', title: '', className: '', type: '',
    classList: { contains: (c) => (node._classes || []).includes(c) },
    setAttribute(k, v) { node.attrs[k] = String(v); }, getAttribute(k) { return node.attrs[k] ?? null; },
    removeAttribute(k) { delete node.attrs[k]; },
    addEventListener(type, fn) { node.listeners[type] = fn; },
    append(...kids) { for (const k of kids) { k.parentNode = node; node.children.push(k); node.childNodes.push(k); } },
    replaceChildren(...kids) { for (const k of node.children) k.parentNode = null; node.children = []; node.childNodes = []; node.append(...kids); },
    querySelector: () => null,
  };
  return node;
}

function harness(over = {}) {
  const calls = [];
  // The Music tab's own click handler resets favorites, release detail and saved streams.
  const musicTab = { click() { calls.push('musicTab'); ctx.tab = 'music'; ctx.musicFavoritesOnly = false; ctx.musicReleaseDetail = null; ctx.savedOnly = false; } };
  const ctx = {
    document: { createElement: (tag) => el(tag) },
    musicBadge: el(), musicStatusRow: el('div'), musicSourceBadge: el(), musicDeckJukeboxBtn: el('button'),
    musicMode: true, radioMode: false, podcastMode: false, jukeboxMode: true, jukeboxFavorites: false,
    selectedEvent: { wavlakeHosted: false }, musicGenres: new Set(), musicStatusSig: '',
    musicCore: { formatGenreLabel: (g) => g.replace(/(^|-)\w/g, (m) => m.toUpperCase()) },
    musicGenreBtn: Object.assign(el('button'), { focus() { calls.push('focusGenres'); } }), musicGenrePanelOpen: false,
    musicFavoritesOnly: false, musicReleaseDetail: null, savedOnly: false, tab: 'music',
    currentTab: () => ctx.tab,
    directory: Object.assign(el('div'), { hidden: true, _classes: [] }),
    filters: Object.assign(el('div'), { querySelector: (sel) => (sel === '[data-category="music"]' ? musicTab : null) }),
    toggleFeed() { calls.push('toggleFeed'); ctx.directory.hidden = false; ctx.directory._classes = ['is-open']; },
    setGenrePanelOpen(open) { calls.push(`genrePanel:${open}`); ctx.musicGenrePanelOpen = open; },
    paintGenrePicker() { calls.push('paintGenrePicker'); },
    layout() {}, wavlakeLogoIcon: () => el('svg'),
    t: (s, v) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => v[k]),
    tn: (one, other, n) => (n === 1 ? one : other).replace('{{count}}', n),
    ...over,
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return { ctx, calls };
}

const pills = (ctx) => ctx.musicBadge.children;

test('several genres show as one counted pill that lists them on hover', () => {
  const { ctx } = harness({ musicGenres: new Set(['folk', 'rock', 'indie-rock']) });
  ctx.syncMusicStatusRow();
  assert.equal(pills(ctx).length, 1, 'the player repeats every genre again');
  assert.equal(pills(ctx)[0].textContent, '3 genres');
  assert.equal(pills(ctx)[0].title, 'Folk, Rock, Indie-Rock');
  assert.equal(pills(ctx)[0].tagName, 'button');
});

test('one genre shows its name; none shows All genres; favorites shows Favorites', () => {
  const one = harness({ musicGenres: new Set(['folk']) });
  one.ctx.syncMusicStatusRow();
  assert.equal(pills(one.ctx)[0].textContent, 'Folk');
  const none = harness();
  none.ctx.syncMusicStatusRow();
  assert.equal(pills(none.ctx)[0].textContent, 'All genres');
  const fav = harness({ jukeboxFavorites: true, musicGenres: new Set(['folk']) });
  fav.ctx.syncMusicStatusRow();
  assert.equal(pills(fav.ctx)[0].textContent, 'Favorites');
});

test('stopping the jukebox removes the pill; restarting reuses it', () => {
  const { ctx } = harness({ musicGenres: new Set(['folk']) });
  ctx.syncMusicStatusRow();
  const first = pills(ctx)[0];
  ctx.jukeboxMode = false; ctx.syncMusicStatusRow();
  assert.equal(pills(ctx).length, 0);
  assert.equal(ctx.musicBadge.hidden, true);
  ctx.jukeboxMode = true; ctx.musicGenres.add('rock'); ctx.syncMusicStatusRow();
  assert.equal(pills(ctx)[0], first);
  assert.equal(first.textContent, '2 genres');
});

test('tapping the pill opens the list and its genre menu', () => {
  const { ctx, calls } = harness({ musicGenres: new Set(['folk', 'rock']) });
  ctx.syncMusicStatusRow();
  pills(ctx)[0].listeners.click();
  assert.deepEqual(calls, ['toggleFeed', 'genrePanel:true', 'paintGenrePicker', 'focusGenres']);
  assert.equal(pills(ctx)[0].getAttribute('aria-label'), null, 'the visible text is the name voice control hears');
});

for (const [view, state] of [['favorites', { musicFavoritesOnly: true }], ['a release', { musicReleaseDetail: { key: 'r' } }], ['saved streams', { savedOnly: true }], ['the Radio tab', { tab: 'radio' }]]) {
  test(`tapping the pill from ${view} goes to the Music tab's genre filter, not a menu over that view`, () => {
    const { ctx, calls } = harness({ musicGenres: new Set(['folk', 'rock']), ...state });
    ctx.directory.hidden = false; ctx.directory._classes = ['is-open'];
    ctx.syncMusicStatusRow();
    pills(ctx)[0].listeners.click();
    assert.deepEqual(calls, ['musicTab', 'genrePanel:true', 'paintGenrePicker', 'focusGenres']);
  });
}

test('tapping the pill on the Music tab itself does not click the tab again', () => {
  const { ctx, calls } = harness({ musicGenres: new Set(['folk', 'rock']) });
  ctx.directory.hidden = false; ctx.directory._classes = ['is-open'];
  ctx.syncMusicStatusRow();
  pills(ctx)[0].listeners.click();
  assert.deepEqual(calls, ['genrePanel:true', 'paintGenrePicker', 'focusGenres']);
});

test('tapping the Favorites pill opens the list without the genre menu', () => {
  const { ctx, calls } = harness({ jukeboxFavorites: true });
  ctx.syncMusicStatusRow();
  pills(ctx)[0].listeners.click();
  assert.deepEqual(calls, ['toggleFeed']);
});
