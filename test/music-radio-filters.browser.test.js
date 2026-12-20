'use strict';

// THE FILTER BUTTON IN MUSIC AND RADIO. The real extension in Chrome, with the Wavlake relay and
// Radio Browser answered by a local stand-in. Each tab's search row ends in the stream list's
// sliders button: genre and length (Music) or genre and country (Radio) sit behind it, a filter
// that is on fills its knobs, and while it is shut a line says what is showing, with Show all.
// Music's views (Recent, Following, Releases) stay out, with the jukebox as an icon at their end;
// Radio's + shows the row for adding a station by link. The panels start shut each session, and
// only the filters themselves are kept.
//
//     node --test test/music-radio-filters.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const chromeOnly = opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only');

const STATIONS = [
  { stationuuid: 's1', name: 'Copper Kettle Jazz', url_resolved: 'https://radio.example/jazz.mp3', codec: 'MP3', bitrate: 128, countrycode: 'JP', tags: 'jazz' },
  { stationuuid: 's2', name: 'Harbor Rock FM', url_resolved: 'https://radio.example/rock.mp3', codec: 'MP3', bitrate: 128, countrycode: 'FR', tags: 'rock' },
];
function radioBrowser(req, res) {
  const url = new URL(req.url, 'https://x');
  const body = url.pathname === '/json/tags' ? [{ name: 'jazz', stationcount: 500 }, { name: 'rock', stationcount: 400 }]
    : url.pathname === '/json/countries' ? [{ name: 'Japan', iso_3166_1: 'JP', stationcount: 300 }, { name: 'France', iso_3166_1: 'FR', stationcount: 200 }]
      : url.pathname === '/json/stations/search' ? STATIONS
        : null;
  res.writeHead(body ? 200 : 404, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(body || {}));
}

// The stand-in answers the Wavlake relays over wss and Radio Browser over https.
async function start() {
  const fake = await _internals.startRelay({ tls: _internals.localCert(), http: radioBrowser });
  const hosts = ['relay.wavlake.com', 'search.wavlake.com', 'de1.api.radio-browser.info', 'fi1.api.radio-browser.info'];
  let x;
  try {
    x = await startExtension({ settings: { liveVideoEnabled: true }, chromeArgs: ['--host-resolver-rules=' + hosts.map((h) => `MAP ${h} 127.0.0.1:${fake.port}`).join(', ')] });
  } catch (e) { fake.close(); throw e; }
  const close = x.close;
  x.close = () => { close(); fake.close(); };
  const now = Math.floor(Date.now() / 1000);
  const genres = ['jazz', 'rock', 'folk'];
  for (let i = 0; i < 6; i++) {
    fake.events.push(x.sign({ kind: 36787, created_at: now - i * 60, content: '', tags: [['d', 't' + i], ['title', 'Track ' + i], ['artist', 'A'],
      ['url', 'https://cdn.example/' + i + '.mp3'], ['client', 'wavlake'], ['duration', '200'], ['t', genres[i % 3]]] }, 'bea'));
  }
  return x;
}

async function openTab(x, tab) {
  await x.evaluate(`(() => { const q = (s) => document.querySelector(s); if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click(); return true; })()`);
  await x.waitFor(`!!document.querySelector('.stream-category-tabs [data-category="${tab}"]')`, 20000);
  await x.evaluate(`document.querySelector('.stream-category-tabs [data-category="${tab}"]').click()`);
}

const STATE = `JSON.stringify((() => {
  const q = (s) => document.querySelector(s);
  const vis = (el) => !!el && !el.hidden && el.getClientRects().length > 0;
  const controls = q('.stream-music-controls');
  const row = controls && controls.querySelector('.stream-directory-search-row');
  const music = row && row.querySelector('[aria-controls="stream-music-filters"]');
  const radio = row && row.querySelector('[aria-controls="stream-radio-filters"]');
  const add = row && row.querySelector('[aria-controls="stream-radio-add"]');
  const jukebox = q('.stream-music-jukebox');
  const note = controls && [...controls.querySelectorAll('.stream-directory-filter-note')].find(vis);
  return {
    rowSearch: vis(row && row.querySelector('.stream-music-search')),
    music: vis(music), musicExpanded: music && music.getAttribute('aria-expanded'),
    musicKnobs: music ? [...music.querySelectorAll('circle')].map((c) => c.getAttribute('fill')) : [],
    musicRow: vis(q('#stream-music-filters')), genre: vis(q('.stream-music-genre-trigger')), length: vis(q('.stream-music-length')),
    lengthValue: q('.stream-music-length') && q('.stream-music-length').value,
    genreLabel: q('.stream-music-genre-trigger-label') && q('.stream-music-genre-trigger-label').textContent,
    pills: vis(q('.stream-music-controls .stream-music-subfilters')),
    jukebox: vis(jukebox), jukeboxInPills: !!jukebox && !!jukebox.closest('.stream-music-subfilters') && jukebox.parentNode.lastElementChild === jukebox,
    jukeboxLabel: jukebox && jukebox.getAttribute('aria-label'), jukeboxTitle: jukebox && jukebox.title,
    jukeboxText: jukebox && jukebox.textContent.trim(), jukeboxPressed: jukebox && jukebox.getAttribute('aria-pressed'),
    radio: vis(radio), radioExpanded: radio && radio.getAttribute('aria-expanded'),
    radioKnobs: radio ? [...radio.querySelectorAll('circle')].map((c) => c.getAttribute('fill')) : [],
    radioRow: vis(q('#stream-radio-filters')), country: q('.stream-radio-country') && q('.stream-radio-country').value,
    add: vis(add), addLabel: add && add.getAttribute('aria-label'), addExpanded: add && add.getAttribute('aria-expanded'), addForm: vis(q('#stream-radio-add')),
    order: row ? [...row.children].filter(vis).map((el) => el.matches('.stream-music-search') ? 'search' : el === add ? 'add' : 'filters') : [],
    note: note ? note.textContent : null,
  };
})())`;

test('Music keeps its views out and puts genre and length behind the filter button', { ...opts, skip: chromeOnly }, async (t) => {
  let x;
  try { x = await start(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const state = () => x.evaluate(STATE).then(JSON.parse);
    await openTab(x, 'music');
    await x.waitFor(`document.querySelectorAll('#stream-list .stream-music-row').length >= 3`, 30000);

    let s = await state();
    assert.equal(s.rowSearch, true, 'no search in the Music search row');
    assert.equal(s.music, true, 'no filter button on the Music search row');
    assert.deepEqual(s.order, ['search', 'filters'], 'the Music search row is not search, then the filter button');
    assert.equal(s.radio, false, 'the Radio filter button shows in Music');
    assert.equal(s.add, false, 'Radio\u2019s + shows in Music');
    assert.equal(s.musicExpanded, 'false');
    assert.equal(s.musicRow, false, 'genre and length show before the filter button is tapped');
    assert.equal(s.genre, false);
    assert.equal(s.length, false);
    assert.equal(s.pills, true, 'Recent / Following / Releases went behind the button');
    assert.deepEqual(s.musicKnobs, ['none', 'none']);
    assert.equal(s.note, null);
    // The jukebox stays reachable: an icon at the end of the pills, a named toggle.
    assert.equal(s.jukebox, true, 'the jukebox is hidden');
    assert.equal(s.jukeboxInPills, true, 'the jukebox is not at the end of the pill row');
    assert.equal(s.jukeboxLabel, 'Jukebox mode');
    assert.equal(s.jukeboxTitle, 'Jukebox mode');
    assert.equal(s.jukeboxText, '', 'the jukebox button still has words');
    assert.equal(s.jukeboxPressed, 'false');

    await x.evaluate(`document.querySelector('[aria-controls="stream-music-filters"]').click()`);
    s = await state();
    assert.equal(s.musicExpanded, 'true');
    assert.equal(s.genre, true, 'the filter button did not show the genre button');
    assert.equal(s.length, true, 'the filter button did not show the length');

    // The length alone turns the filter on; the note waits until the panel shuts.
    await x.evaluate(`(() => { const l = document.querySelector('.stream-music-length'); l.value = '120'; l.dispatchEvent(new Event('change')); })()`);
    s = await state();
    assert.deepEqual(s.musicKnobs, ['currentColor', 'currentColor'], 'a non-default length did not fill the knobs');
    assert.equal(s.note, null, 'the note shows while the filters are open');
    await x.evaluate(`document.querySelector('[aria-controls="stream-music-filters"]').click()`);
    s = await state();
    assert.equal(s.musicRow, false);
    assert.match(s.note || '', /^Showing tracks 2m\+/, 'the length-only note');
    assert.match(s.note || '', /Show all$/);

    // A genre and the length make one sentence.
    await x.evaluate(`document.querySelector('[aria-controls="stream-music-filters"]').click()`);
    await x.evaluate(`document.querySelector('.stream-music-genre-trigger').click()`);
    await x.waitFor(`!!document.querySelector('.stream-music-genre-option[data-genre="jazz"]')`, 5000);
    await x.evaluate(`document.querySelector('.stream-music-genre-option[data-genre="jazz"]').click()`);
    await x.evaluate(`document.querySelector('[aria-controls="stream-music-filters"]').click()`);
    s = await state();
    assert.equal(s.note, 'Showing Jazz, 2m+Show all');
    assert.equal(await x.evaluate(`document.getElementById('stream-music-genre-panel').hidden`), true, 'the genre menu stayed open behind a shut filter panel');

    // Show all puts back every genre and the default length.
    await x.evaluate(`[...document.querySelectorAll('.stream-music-controls .stream-directory-filter-note')].find((n) => !n.hidden).querySelector('button').click()`);
    s = await state();
    assert.equal(s.note, null, 'Show all left the note up');
    assert.deepEqual(s.musicKnobs, ['none', 'none']);
    assert.equal(s.lengthValue, '60');
    assert.equal(s.genreLabel, 'All genres');

    // A genre on its own, then a new session: the filter comes back, the panel does not.
    await x.evaluate(`document.querySelector('[aria-controls="stream-music-filters"]').click()`);
    await x.evaluate(`document.querySelector('.stream-music-genre-trigger').click()`);
    await x.waitFor(`!!document.querySelector('.stream-music-genre-option[data-genre="rock"]')`, 5000);
    await x.evaluate(`document.querySelector('.stream-music-genre-option[data-genre="rock"]').click()`);
    assert.equal((await state()).genreLabel, 'Rock');
    await sleep(1000); // the genre filter saves after a short pause
    await x.reload(); await sleep(1500);
    await openTab(x, 'music');
    await x.waitFor(`document.querySelector('.stream-music-genre-trigger-label')?.textContent === 'Rock'`, 20000);
    s = await state();
    assert.equal(s.musicExpanded, 'false', 'the filter panel did not start shut');
    assert.equal(s.musicRow, false);
    assert.equal(s.note, 'Showing RockShow all', 'the kept genre is not named after a reload');

    // Favorites has no genre or length: the button hides rather than doing nothing.
    await x.evaluate(`document.getElementById('stream-favorites-toggle').click()`);
    s = await state();
    assert.equal(s.music, false, 'the filter button shows in Favorites');
    assert.equal(s.note, null, 'the note shows in Favorites');
    assert.equal(s.jukebox, false, 'the list\u2019s jukebox shows beside Favorites\u2019 own shuffle');
  } finally {
    if (x) x.close();
  }
});

test('Radio\u2019s search row is search, + and the filter button, each with its own row', { ...opts, skip: chromeOnly }, async (t) => {
  let x;
  try { x = await start(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const state = () => x.evaluate(STATE).then(JSON.parse);
    await openTab(x, 'radio');
    await x.waitFor(`(() => { const b = document.querySelector('[aria-controls="stream-radio-filters"]'); return !!b && !b.hidden; })()`, 30000);

    let s = await state();
    assert.deepEqual(s.order, ['search', 'add', 'filters'], 'the Radio search row is not search, +, filters');
    assert.equal(s.music, false, 'the Music filter button shows in Radio');
    assert.equal(s.addLabel, 'Add a station');
    assert.equal(s.addForm, false, 'the add-a-station row shows before + is tapped');
    assert.equal(s.radioRow, false, 'genre and country show before the filter button is tapped');
    assert.deepEqual(s.radioKnobs, ['none', 'none']);

    await x.evaluate(`document.querySelector('[aria-controls="stream-radio-add"]').click()`);
    s = await state();
    assert.equal(s.addForm, true, '+ did not show the add-a-station row');
    assert.equal(s.addExpanded, 'true');
    assert.equal(s.radioRow, false, '+ opened the filters');
    await x.evaluate(`document.querySelector('[aria-controls="stream-radio-add"]').click()`);
    s = await state();
    assert.equal(s.addForm, false, '+ did not hide the add-a-station row');

    await x.evaluate(`document.querySelector('[aria-controls="stream-radio-filters"]').click()`);
    s = await state();
    assert.equal(s.radioExpanded, 'true');
    assert.equal(s.radioRow, true, 'the filter button did not show genre and country');

    const pickCountry = (code) => x.evaluate(`(() => { const c = document.querySelector('.stream-radio-country'); c.value = '${code}'; c.dispatchEvent(new Event('change')); })()`);
    const toggle = () => x.evaluate(`document.querySelector('[aria-controls="stream-radio-filters"]').click()`);
    await x.waitFor(`[...document.querySelectorAll('.stream-radio-country option')].some((o) => o.value === 'JP')`, 10000);
    await pickCountry('JP');
    s = await state();
    assert.deepEqual(s.radioKnobs, ['currentColor', 'currentColor'], 'a country did not fill the knobs');
    assert.equal(s.note, null, 'the note shows while the filters are open');
    await toggle();
    s = await state();
    assert.equal(s.note, 'Showing stations in JapanShow all', 'the country-only note');

    await toggle();
    await x.evaluate(`document.querySelector('.stream-radio-filter-row .stream-music-genre-trigger').click()`);
    await x.waitFor(`!!document.querySelector('#stream-radio-tag-panel .stream-music-genre-option[data-genre="jazz"]')`, 5000);
    await x.evaluate(`document.querySelector('#stream-radio-tag-panel .stream-music-genre-option[data-genre="jazz"]').click()`);
    await toggle();
    s = await state();
    assert.equal(s.note, 'Showing Jazz in JapanShow all', 'the genre-and-country note');

    await toggle();
    await pickCountry('');
    await toggle();
    s = await state();
    assert.equal(s.note, 'Showing JazzShow all', 'the genre-only note');

    await x.evaluate(`[...document.querySelectorAll('.stream-music-controls .stream-directory-filter-note')].find((n) => !n.hidden).querySelector('button').click()`);
    s = await state();
    assert.equal(s.note, null, 'Show all left the note up');
    assert.deepEqual(s.radioKnobs, ['none', 'none']);
    assert.equal(s.country, '');
  } finally {
    if (x) x.close();
  }
});
