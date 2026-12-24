'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SidecarRadio = require(path.join(ROOT, 'radio-core.js'));

const WFMU_PLS = `[playlist]
numberofentries=4
Title1=WFMU - Freeform Radio the Way it Oughta Be
File1=http://stream0.wfmu.org/freeform-high.aac
Title2=WFMU - Freeform Radio the Way it Oughta Be
File2=http://stream0.wfmu.org/freeform-128k
Title3=WFMU - Freeform Radio the Way it Oughta Be - Backup 1
File3=http://stream2.wfmu.org/freeform-high.aac
Title4=WFMU - Freeform Radio the Way it Oughta Be - Backup 2
File4=http://stream2.wfmu.org/freeform-128k
`;

test('safeRadioUrl rejects private, loopback, onion, credentials, and non-http(s) URLs', () => {
  assert.equal(SidecarRadio.safeRadioUrl('https://stream0.wfmu.org/freeform-high.aac'), 'https://stream0.wfmu.org/freeform-high.aac');
  assert.equal(SidecarRadio.safeRadioUrl('http://stream0.wfmu.org/freeform-high.aac'), null);
  assert.equal(SidecarRadio.safeRadioUrl('http://stream0.wfmu.org/freeform-high.aac', { allowHttp: true }), 'http://stream0.wfmu.org/freeform-high.aac');

  for (const bad of [
    'http://localhost/stream.mp3',
    'https://127.0.0.1/stream.mp3',
    'https://192.168.1.5/stream.mp3',
    'https://10.0.0.1/stream.mp3',
    'https://169.254.169.254/latest',
    'https://[::1]/stream.mp3',
    'https://radio.local/live.mp3',
    'https://radio.onion/live.mp3',
    'https://user:pass@stream0.wfmu.org/live.mp3',
    'javascript:alert(1)',
    'file:///etc/passwd',
  ]) {
    assert.equal(SidecarRadio.safeRadioUrl(bad, { allowHttp: true }), null, `expected rejected: ${bad}`);
  }
});

test('canonicalUrl normalizes protocol, host case, default ports, trailing slashes, and tracking params', () => {
  assert.equal(
    SidecarRadio.canonicalUrl('http://STREAM0.WFMU.ORG:80/freeform-128k/?utm_source=tunein&cb=123#play'),
    'stream0.wfmu.org/freeform-128k'
  );
  assert.equal(
    SidecarRadio.canonicalUrl('https://stream0.wfmu.org:443/freeform-128k'),
    'stream0.wfmu.org/freeform-128k'
  );
  assert.equal(
    SidecarRadio.canonicalUrl('https://stream.example.com:8000/mount?b=2&a=1'),
    'stream.example.com:8000/mount?a=1&b=2'
  );
});

test('parsePls parses WFMU .pls with HTTPS-first failover candidates and skips unsafe hosts', () => {
  const parsed = SidecarRadio.parsePls(WFMU_PLS + 'File5=http://192.168.1.10/secret.mp3\n');
  assert.equal(parsed.title, 'WFMU - Freeform Radio the Way it Oughta Be');
  assert.equal(parsed.streams[0].url, 'https://stream0.wfmu.org/freeform-high.aac');
  assert.equal(parsed.streams[1].url, 'http://stream0.wfmu.org/freeform-high.aac');
  assert.ok(parsed.streams.some(s => s.url === 'https://stream2.wfmu.org/freeform-128k'));
  assert.equal(parsed.streams.some(s => s.url.includes('192.168.1.10')), false);
});

test('parseM3u handles plain M3U station lists and detects live HLS manifests', () => {
  const plain = SidecarRadio.parseM3u('#EXTM3U\n#EXTINF:-1,SomaFM Groove Salad\nhttps://ice2.somafm.com/groovesalad-128-aac\n');
  assert.equal(plain.isHls, false);
  assert.equal(plain.title, 'SomaFM Groove Salad');
  assert.deepEqual(plain.streams.map(s => s.url), ['https://ice2.somafm.com/groovesalad-128-aac']);

  const hls = SidecarRadio.parseM3u('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=128000\nchunklist.m3u8\n');
  assert.equal(hls.isHls, true);
});

test('resolveStationInput upgrades .pls URL to HTTPS when fetching and supports local file text', async () => {
  let fetchedUrl = '';
  const fromUrl = await SidecarRadio.resolveStationInput('http://wfmu.org/wfmu.pls', {
    fetchImpl: async (url) => {
      fetchedUrl = url;
      return { ok: true, text: async () => WFMU_PLS };
    },
  });
  assert.equal(fetchedUrl, 'https://wfmu.org/wfmu.pls');
  assert.equal(fromUrl.error, undefined);
  assert.equal(fromUrl.station.name, 'WFMU - Freeform Radio the Way it Oughta Be');
  assert.equal(fromUrl.station.url, 'https://stream0.wfmu.org/freeform-high.aac');
  assert.equal(fromUrl.station.sourceUrl, 'http://wfmu.org/wfmu.pls');
  assert.ok(fromUrl.station.candidates.length >= 4);

  const fromFile = await SidecarRadio.resolveStationInput('', { fileText: WFMU_PLS, fileName: 'wfmu.pls' });
  assert.equal(fromFile.error, undefined);
  assert.equal(fromFile.station.name, 'WFMU - Freeform Radio the Way it Oughta Be');
  assert.equal(fromFile.station.url, 'https://stream0.wfmu.org/freeform-high.aac');

  const hlsDirect = await SidecarRadio.resolveStationInput('https://live.example.org/radio/index.m3u8');
  assert.equal(hlsDirect.error, undefined);
  assert.equal(hlsDirect.station.hls, true);

  const bad = await SidecarRadio.resolveStationInput('http://127.0.0.1:8000/stream');
  assert.equal(bad.error, 'invalid-url');
});

test('dedupeStations deduplicates pasted .pls stations against Radio Browser search results', async () => {
  const { station: pastedWfmu } = await SidecarRadio.resolveStationInput('http://wfmu.org/wfmu.pls', {
    fetchImpl: async () => ({ ok: true, text: async () => WFMU_PLS }),
  });

  const searchResults = [
    SidecarRadio.normalizeRadioBrowserStation({
      stationuuid: 'uuid-1',
      name: 'WFMU 91.1 FM',
      url: 'https://stream0.wfmu.org/freeform-high.aac',
      url_resolved: 'https://stream0.wfmu.org/freeform-high.aac',
      favicon: 'https://cdn-profiles.tunein.com/s27581/images/logog.png',
      tags: 'freeform,indie',
      countrycode: 'US',
      codec: 'AAC+',
      bitrate: 256,
    }),
    SidecarRadio.normalizeRadioBrowserStation({
      stationuuid: 'uuid-2',
      name: 'WFMU Ichiban',
      url: 'https://stream0.wfmu.org/ichiban.mp3',
      url_resolved: 'https://stream0.wfmu.org/ichiban.mp3',
      tags: 'rock,garage',
      countrycode: 'US',
      codec: 'MP3',
      bitrate: 128,
    }),
  ];

  const { saved, results } = SidecarRadio.dedupeStations([pastedWfmu], searchResults, 'wfmu');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'WFMU - Freeform Radio the Way it Oughta Be');
  // The overlapping freeform-high.aac search result is deduped out, while Ichiban stays.
  assert.deepEqual(results.map(r => r.name), ['WFMU Ichiban']);
});

test('upsertStation updates overlapping stations in place without duplicating and removeStation deletes them', () => {
  const first = SidecarRadio.normalizeSavedStation({
    name: 'My WFMU',
    url: 'https://stream0.wfmu.org/freeform-128k',
    candidates: ['https://stream0.wfmu.org/freeform-128k'],
  });
  const duplicate = SidecarRadio.normalizeSavedStation({
    name: 'WFMU 91.1',
    url: 'http://stream0.wfmu.org/freeform-128k/',
    image: 'https://wfmu.org/logo.png',
    candidates: ['https://stream0.wfmu.org/freeform-128k'],
  });

  const list1 = SidecarRadio.upsertStation([], first, { now: 100 });
  const list2 = SidecarRadio.upsertStation(list1, duplicate, { now: 200 });
  assert.equal(list2.length, 1);
  assert.equal(list2[0].image, 'https://wfmu.org/logo.png');

  const afterRemove = SidecarRadio.removeStation(list2, first);
  assert.equal(afterRemove.length, 0);
});

test('searchRadioStations fails over mirrors, augments with tag search, and dedupes results', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('https://de1.api.radio-browser.info')) throw new Error('mirror down');
    if (url.includes('name=jazz')) {
      return {
        ok: true,
        json: async () => [
          { stationuuid: '1', name: 'Jazz FM', url_resolved: 'https://jazz.example.org/live.mp3', codec: 'MP3', bitrate: 128 },
        ],
      };
    }
    return {
      ok: true,
      json: async () => [
        { stationuuid: '1-dup', name: 'Jazz FM Duplicate', url_resolved: 'https://jazz.example.org/live.mp3/', codec: 'MP3', bitrate: 128 },
        { stationuuid: '2', name: 'Smooth Jazz', url_resolved: 'https://smooth.example.org/live.aac', codec: 'AAC', bitrate: 192 },
      ],
    };
  };

  const results = await SidecarRadio.searchRadioStations('jazz', { fetchImpl, limit: 10 });
  assert.ok(calls.some(u => u.includes('de1.api.radio-browser.info')));
  assert.ok(calls.some(u => u.includes('fi1.api.radio-browser.info')));
  assert.deepEqual(results.map(r => r.name), ['Jazz FM', 'Smooth Jazz']);
});

test('station logos: the listed icon from any HTTPS host, directories included; not HTTP, private hosts or avatar generators', () => {
  // A directory logo is shown as listed: a wrong one is a wrong entry, fixed in Radio Browser.
  // (A station not on radio-logo-fixes.js, so its listed icon is what shows.)
  const listed = SidecarRadio.normalizeRadioBrowserStation({
    stationuuid: '00000000-0000-4000-8000-000000000001',
    name: 'Example FM',
    url_resolved: 'https://stream.example-fm.org/live.aac',
    homepage: 'https://example-fm.org/',
    favicon: 'https://cdn-profiles.tunein.com/s28808/images/logod.jpg',
  });
  assert.equal(listed.image, 'https://cdn-profiles.tunein.com/s28808/images/logod.jpg');

  for (const good of [
    'https://wfmu.org/images/wfmu_logo_94.gif',
    'https://static.files.bbci.co.uk/logo.png',
    'https://static.wixstatic.com/media/abc.png',
    'https://d1abcd.cloudfront.net/logo.png',
    'https://image.nostr.build/abc.png',
    'https://static.mytuner.mobi/media/tvos_radios/abc.png',
  ]) assert.equal(SidecarRadio.trustedStationImage(good), good, good);

  for (const bad of [
    'https://ui-avatars.com/api/?name=KX',
    'http://wfmu.org/logo.png',
    'https://192.168.1.20/logo.png',
    'javascript:alert(1)',
  ]) assert.equal(SidecarRadio.trustedStationImage(bad), null, bad);
});

test('stationMonogram extracts clean call signs and initials for fallback station tiles', () => {
  assert.equal(SidecarRadio.stationMonogram('WFMU 91.1 FM'), 'WFMU');
  assert.equal(SidecarRadio.stationMonogram('SWR3'), 'SWR3');
  assert.equal(SidecarRadio.stationMonogram('BBC World Service'), 'BBC');
  assert.equal(SidecarRadio.stationMonogram('Classic Vinyl HD'), 'CV');
  assert.equal(SidecarRadio.stationMonogram('The Jazz Station'), 'JS');
  assert.equal(SidecarRadio.stationMonogram('Radio Armisa'), 'AR');
  assert.equal(SidecarRadio.stationMonogram('!!!', 'https://stream0.wfmu.org/live'), 'WF');
});

test('Radio UI wiring: dedicated badge status row, caret-safe filter selects, icon category tabs, and station monograms', () => {
  const html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'streams.css'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'streams.js'), 'utf8');

  assert.match(html, /<script src="radio-core\.js"><\/script>/);
  assert.match(html, /id="stream-music-status"[\s\S]*id="stream-music-badge"/);
  assert.match(html, /id="stream-radio-live"/);
  assert.match(css, /\.stream-music-status\s*\{/);
  assert.match(css, /\.stream-music-select\s*\{[^}]*width:\s*auto/);
  assert.doesNotMatch(css, /\.stream-music-select\s*\{[^}]*background\s*:/);
  assert.match(css, /\.stream-category-icon\s*\{/);
  assert.match(css, /\.stream-category-label\s*\{[^}]*display:\s*none/);
  assert.match(css, /\.stream-radio-monogram\s*\{/);
  assert.match(js, /\['music',t\('Music'\)\]\]:\[\]\),\.\.\.\(musicCore && radioCore\?\[\['radio',t\('Radio'\)\]\]:\[\]\)/);
  assert.match(js, /function categoryTabIcon\(/);
  assert.doesNotMatch(js, /\['stations', t\('Stations'\)\]/, 'Stations is the Radio tab now, not a chip in the Music filters');
  assert.match(js, /radioCore\.dedupeStations\(/);
  assert.match(js, /radioCore\.stationMonogram/);
});

// ---- now playing, recently played, genre and country browsing --------------------

function id3(frames, version = 3) {
  const enc = (id, payload) => {
    const body = Buffer.from(payload);
    const head = Buffer.alloc(10);
    head.write(id, 0, 'latin1');
    if (version === 4) {
      const n = body.length;
      head[4] = (n >> 21) & 127; head[5] = (n >> 14) & 127; head[6] = (n >> 7) & 127; head[7] = n & 127;
    } else head.writeUInt32BE(body.length, 4);
    return Buffer.concat([head, body]);
  };
  const body = Buffer.concat(frames.map(([id, payload]) => enc(id, payload)));
  const head = Buffer.from([0x49, 0x44, 0x33, version, 0, 0, 0, 0, 0, 0]);
  const n = body.length;
  head[6] = (n >> 21) & 127; head[7] = (n >> 14) & 127; head[8] = (n >> 7) & 127; head[9] = n & 127;
  return new Uint8Array(Buffer.concat([head, body]));
}
const utf8 = (text) => Buffer.concat([Buffer.from([3]), Buffer.from(text, 'utf8')]);
const utf16 = (text) => Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(text, 'utf16le')]);

test('ID3 now playing: title and artist frames, v2.3 and v2.4, UTF-8 and UTF-16', () => {
  assert.equal(SidecarRadio.nowPlayingFromId3(id3([['TIT2', utf8('So What')], ['TPE1', utf8('Miles Davis')]])), 'Miles Davis – So What');
  assert.equal(SidecarRadio.nowPlayingFromId3(id3([['TIT2', utf16('Café Society')]], 4)), 'Café Society');
  // A TXXX free-text frame carrying the ICY form, as some HLS encoders send it.
  const txxx = Buffer.concat([Buffer.from([3]), Buffer.from('StreamTitle\0', 'utf8'), Buffer.from("StreamTitle='Nina Simone - Sinnerman';", 'utf8')]);
  assert.equal(SidecarRadio.nowPlayingFromId3(id3([['TXXX', txxx]])), 'Nina Simone - Sinnerman');
});

test('ID3 now playing: junk and truncated input give nothing and never throw', () => {
  assert.equal(SidecarRadio.nowPlayingFromId3(new Uint8Array([1, 2, 3])), '');
  assert.equal(SidecarRadio.nowPlayingFromId3(null), '');
  const good = id3([['TIT2', utf8('A long enough title')]]);
  assert.equal(SidecarRadio.nowPlayingFromId3(good.subarray(0, 14)), '');
  // Only PRIV frames (HLS timestamps): no title.
  assert.equal(SidecarRadio.nowPlayingFromId3(id3([['PRIV', Buffer.from('com.apple.streaming.transportStreamTimestamp\0\0\0\0\0\0\0\0\0', 'latin1')]])), '');
});

test('cleanNowPlaying drops empty, placeholder and station-name titles, and caps length', () => {
  assert.equal(SidecarRadio.cleanNowPlaying(" - "), '');
  assert.equal(SidecarRadio.cleanNowPlaying('Unknown'), '');
  assert.equal(SidecarRadio.cleanNowPlaying('WFMU', 'wfmu'), '');
  assert.equal(SidecarRadio.cleanNowPlaying('a\u0000b\n c'), 'a b c');
  assert.equal([...SidecarRadio.cleanNowPlaying('x'.repeat(500))].length, 200);
});

test('Icecast status: the source whose mount matches the stream, else the only one', () => {
  const json = { icestats: { source: [
    { listenurl: 'http://ice.example:8000/low', title: 'Wrong' },
    { listenurl: 'http://ice.example:8000/live', artist: 'Nina Simone', title: 'Sinnerman' },
  ] } };
  assert.equal(SidecarRadio.parseIcecastStatus(json, 'https://ice.example/live'), 'Nina Simone – Sinnerman');
  assert.equal(SidecarRadio.parseIcecastStatus(json, 'https://ice.example/other'), '', 'two sources and no match: say nothing rather than guess');
  assert.equal(SidecarRadio.parseIcecastStatus({ icestats: { source: { listenurl: 'x', title: 'Solo - Song' } } }, 'https://ice.example/any'), 'Solo - Song');
  assert.equal(SidecarRadio.parseIcecastStatus({ icestats: { source: { title: 'Station Name', server_name: 'Station Name' } } }, 'https://a/b'), '');
  assert.equal(SidecarRadio.parseIcecastStatus({}, 'https://a/b'), '');
  assert.equal(SidecarRadio.parseIcecastStatus(null, 'https://a/b'), '');
});

test('Icecast status page: same host as the stream, HTTPS only, no private hosts', () => {
  assert.equal(SidecarRadio.icecastStatusUrl('https://ice.example.com:8443/live.mp3?x=1'), 'https://ice.example.com:8443/status-json.xsl');
  assert.equal(SidecarRadio.icecastStatusUrl('http://ice.example.com/live'), '');
  assert.equal(SidecarRadio.icecastStatusUrl('https://192.168.1.10/live'), '');
  assert.equal(SidecarRadio.icecastStatusUrl('not a url'), '');
});

test('recently played: newest first, one entry per station, capped', () => {
  let list = [];
  for (let i = 0; i < 12; i++) list = SidecarRadio.pushRecentStation(list, { url: `https://s${i}.example/live`, name: `S${i}` }, { now: 1000 + i });
  assert.equal(list.length, SidecarRadio.MAX_RECENT_STATIONS);
  assert.equal(list[0].name, 'S11');
  list = SidecarRadio.pushRecentStation(list, { url: 'https://s8.example/live/', name: 'S8 again' }, { now: 5000 });
  assert.equal(list[0].url.replace(/\/$/, ''), 'https://s8.example/live');
  assert.equal(list.filter((st) => st.name.startsWith('S8')).length, 1, 'the same stream is one entry');
  assert.equal(list[0].savedAt, 5000);
  assert.equal(list.length, SidecarRadio.MAX_RECENT_STATIONS);
});

test('station search sends the genre as an exact tag and the country as a code', async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url); return { ok: true, json: async () => [] }; };
  await SidecarRadio.searchRadioStations('', { fetchImpl, tag: 'Jazz', country: 'de', hosts: ['https://rb.example'] });
  assert.match(urls[0], /[?&]tag=jazz&tagExact=true/);
  assert.match(urls[0], /[?&]countrycode=DE/);
  urls.length = 0;
  await SidecarRadio.searchRadioStations('kexp', { fetchImpl, tag: 'rock', hosts: ['https://rb.example'] });
  assert.equal(urls.length, 1, 'a chosen genre is not widened by the tag fallback');
  urls.length = 0;
  await SidecarRadio.searchRadioStations('', { fetchImpl, tag: '<script>', country: 'XYZ', hosts: ['https://rb.example'] });
  assert.doesNotMatch(urls[0], /tag=|countrycode=/, 'malformed filters are dropped');
});

test('genre and country lists keep real entries only', async () => {
  const fetchImpl = async (url) => ({ ok: true, json: async () => url.includes('/tags')
    ? [{ name: 'pop', stationcount: 5000 }, { name: 'usa', stationcount: 4500 }, { name: 'united states', stationcount: 4000 }, { name: 'music', stationcount: 3800 },
       { name: 'radio', stationcount: 3000 }, { name: 'western-europe', stationcount: 2000 }, { name: 'estación', stationcount: 900 }, { name: 'jazz', stationcount: 900 },
       { name: 'hiphop', stationcount: 300 }, { name: 'hip hop', stationcount: 700 }, { name: 'reggae', stationcount: 12 }]
    : [{ name: 'Germany', iso_3166_1: 'DE', stationcount: 3000 }, { name: 'Nowhere', iso_3166_1: '', stationcount: 900 }, { name: 'Tiny', iso_3166_1: 'TV', stationcount: 2 }] });
  const tags = await SidecarRadio.fetchRadioTags({ fetchImpl, hosts: ['https://rb.example'] });
  assert.deepEqual(tags.map((x) => x.value), ['pop', 'jazz', 'hip hop'], 'places and filler words are not genres; spellings fold to the most used; too few stations hides one');
  assert.deepEqual(tags.map((x) => x.genre), ['pop', 'jazz', 'hiphop']);
  assert.equal(SidecarRadio.radioGenreOf('hiphop'), 'hiphop');
  assert.equal(SidecarRadio.radioGenreOf('usa'), '');
  const countries = await SidecarRadio.fetchRadioCountries({ fetchImpl, hosts: ['https://rb.example'] });
  assert.deepEqual(countries.map((x) => x.code), ['DE']);
});

test('every curated genre has a translated label in the player', () => {
  const streams = fs.readFileSync(path.join(ROOT, 'streams.js'), 'utf8');
  const block = streams.slice(streams.indexOf('const RADIO_GENRE_LABELS = {'), streams.indexOf('function radioTagLabel('));
  for (const { genre } of SidecarRadio.RADIO_GENRES) {
    assert.match(block, new RegExp(`(^|[\\s{,'])${genre.replace(/[^a-z0-9]/g, '')}'?: \\(\\) => t\\('`), `no label for ${genre}`);
  }
});

test('radio-logo-fixes.js: well formed, loaded by the panel, and applied before the listed icon', () => {
  const fixes = require(path.join(ROOT, 'radio-logo-fixes.js'));
  assert.ok(Array.isArray(fixes) && fixes.length > 0);
  const seen = new Set();
  for (const fix of fixes) {
    assert.match(fix.station, /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|https?:\/\/\S+)$/i, `station must be a Radio Browser UUID or a stream URL: ${fix.station}`);
    assert.match(fix.logo, /^https:\/\/\S+$/, `logo must be HTTPS: ${fix.logo}`);
    assert.ok(typeof fix.why === 'string' && fix.why.trim(), `say why: ${fix.station}`);
    assert.ok(!seen.has(fix.station.toLowerCase()), `listed twice: ${fix.station}`);
    seen.add(fix.station.toLowerCase());
  }
  const html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');
  assert.ok(html.indexOf('src="radio-logo-fixes.js"') !== -1, 'the panel loads the fixes');

  // WFMU's listed TuneIn icon (s27581, another station) gives way to the fix, for a search
  // result and for a station saved before the fix existed.
  const wfmu = SidecarRadio.normalizeRadioBrowserStation({
    stationuuid: '18972386-6d5e-47d0-8524-665f0b5cf90c',
    name: 'WFMU 91.1 FM',
    url_resolved: 'https://stream0.wfmu.org/freeform-extrahigh-primary.aac',
    favicon: 'https://cdn-profiles.tunein.com/s27581/images/logog.png',
  });
  assert.equal(wfmu.image, 'https://wfmu.org/images/wfmu_logo_94.gif');
  const saved = SidecarRadio.normalizeSavedStation({ ...wfmu, image: 'https://cdn-profiles.tunein.com/s27581/images/logog.png' });
  assert.equal(saved.image, 'https://wfmu.org/images/wfmu_logo_94.gif');
  // A station not on the list keeps its listed icon.
  const other = SidecarRadio.normalizeRadioBrowserStation({ stationuuid: 'other', name: 'Other', url_resolved: 'https://other.example/live', favicon: 'https://other.example/logo.png' });
  assert.equal(other.image, 'https://other.example/logo.png');
});

// A playlist or status page is read up to a limit and no further, whatever content-length says.
test('readLimitedText stops at the limit, with or without a content-length', async () => {
  const streamOf = (chunks) => ({ getReader() { let i = 0; return { read: async () => i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }, cancel: async () => { this.canceled = true; } }; } });
  const enc = (s) => new TextEncoder().encode(s);
  const small = { headers: { get: () => null }, body: streamOf([enc('[play'), enc('list]')]) };
  assert.equal(await SidecarRadio.readLimitedText(small, 100), '[playlist]');
  const endless = { headers: { get: () => null }, body: streamOf([enc('x'.repeat(60)), enc('x'.repeat(60))]) };
  assert.equal(await SidecarRadio.readLimitedText(endless, 100), null, 'a body past the limit with no content-length was read whole');
  const declared = { headers: { get: (k) => (k === 'content-length' ? '999999' : null) }, body: streamOf([enc('x')]) };
  assert.equal(await SidecarRadio.readLimitedText(declared, 100), null);
  const plain = { text: async () => 'hello' };
  assert.equal(await SidecarRadio.readLimitedText(plain, 100), 'hello');
  assert.equal(await SidecarRadio.readLimitedText({ text: async () => 'x'.repeat(101) }, 100), null);
});

test('a playlist that redirected to a private or local address is refused', async () => {
  const pls = '[playlist]\nFile1=https://stream.example.org/live\nTitle1=Example\nNumberOfEntries=1\n';
  const answer = (url, redirected) => async () => ({ ok: true, redirected, url, headers: { get: () => null }, text: async () => pls });
  const local = await SidecarRadio.resolveStationInput('https://radio.example.org/live.pls', { fetchImpl: answer('https://192.168.1.10/live.pls', true) });
  assert.equal(local.error, 'playlist-fetch-failed', 'a playlist that redirected to a LAN address was used');
  const elsewhere = await SidecarRadio.resolveStationInput('https://radio.example.org/live.pls', { fetchImpl: answer('https://cdn.example.net/live.pls', true) });
  assert.ok(elsewhere.station, 'a playlist that redirected to another public host was refused');
});
