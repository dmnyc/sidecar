'use strict';

// The podcast feed reader, run on feeds written for these tests: one that uses the Podcasting
// 2.0 tags a player reads (and the mistakes real feeds make), and hostile ones.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const P = require(path.join(ROOT, 'podcast-core.js'));
const VALUE_SHOW = fs.readFileSync(path.join(__dirname, 'fixtures/podcasts/value-show.xml'), 'utf8');
const FEED = 'https://workbench.example/feed.xml';

test('a feed with a stray &nbsp;, a bare & and an undeclared podcast: prefix still reads', () => {
  const { show, episodes, error } = P.parseFeed(VALUE_SHOW, { feedUrl: FEED });
  assert.equal(error, undefined);
  assert.equal(show.title, 'The Workbench Hour');
  assert.equal(show.description, 'Two people & a lathe talk about making things.', 'the &nbsp; read, then spaced like any other');
  assert.equal(show.author, 'Ada & Grace');
  assert.equal(show.guid, '2d8f8c4e-6a1b-5c3d-9e7f-0a1b2c3d4e5f');
  assert.equal(show.key, 'guid:2d8f8c4e-6a1b-5c3d-9e7f-0a1b2c3d4e5f');
  assert.equal(show.image, 'https://cdn.workbench.example/art/show.jpg', 'an http image is asked for over https');
  assert.equal(show.link, 'https://workbench.example/show');
  assert.equal(show.language, 'en-us');
  assert.equal(show.newFeedUrl, 'https://feeds.workbench.example/hour.xml');
  assert.equal(episodes[0].title, "Episode 2: Tom & Jerry's lathe");
});

test('episodes come newest first, deduplicated, with the unplayable and the live item left out', () => {
  const { episodes } = P.parseFeed(VALUE_SHOW, { feedUrl: FEED });
  assert.deepEqual(episodes.map(ep => ep.guid), ['wb-0002', 'wb-bonus', 'wb-0001', 'wb-trailer']);
  assert.equal(episodes.find(ep => ep.guid === 'wb-0001').url, 'https://media.workbench.example/ep1.mp3', 'the first of two items with one guid wins');
  assert.ok(!episodes.some(ep => /Live from the shop|Nothing to play/.test(ep.title)));
  const bonus = episodes.find(ep => ep.guid === 'wb-bonus');
  assert.equal(bonus.url, 'https://media.workbench.example/bonus.mp3', 'a default audio alternate stands in for a missing enclosure');
  assert.equal(bonus.episodeType, 'bonus');
  assert.equal(episodes.at(-1).published, 0, 'the undated episode goes last');
});

test('an episode carries what the player and the later payment work need', () => {
  const ep = P.parseFeed(VALUE_SHOW, { feedUrl: FEED }).episodes[0];
  assert.equal(ep.key, 'guid:2d8f8c4e-6a1b-5c3d-9e7f-0a1b2c3d4e5f#wb-0002');
  assert.equal(ep.url, 'http://media.workbench.example/ep2.mp3', 'the enclosure keeps its own address; playback tries https first');
  assert.equal(ep.type, 'audio/mpeg');
  assert.equal(ep.length, 59572000);
  assert.equal(ep.duration, 3723);
  assert.equal(ep.published, Date.UTC(2026, 11, 8, 10));
  assert.equal(ep.image, 'https://cdn.workbench.example/art/ep2.jpg');
  assert.equal(ep.link, 'https://workbench.example/show/2');
  assert.equal(ep.description, 'We turn a spindle.\nLinks:\n\n\u2022 One & two\n\u2022 Three');
  assert.equal(ep.season, 1);
  assert.equal(ep.episode, 2);
  assert.deepEqual(ep.chapters, { url: 'https://workbench.example/ep2/chapters.json', type: 'application/json+chapters' });
  assert.deepEqual(ep.transcripts, [{ url: 'https://workbench.example/ep2/transcript.vtt', type: 'text/vtt', language: 'en', rel: 'captions' }]);
  assert.deepEqual(ep.persons.map(p => [p.name, p.role]), [['Ada', 'host'], ['Linus', 'guest']]);
  assert.deepEqual(ep.alternates.map(a => [a.type, a.sources]), [
    ['audio/opus', ['https://media.workbench.example/ep2.opus']],
    ['application/x-mpegurl', ['https://media.workbench.example/ep2/master.m3u8']],
  ]);
  const plain = P.parseFeed(VALUE_SHOW, { feedUrl: FEED }).episodes.find(e => e.guid === 'wb-0001');
  assert.equal(plain.description, 'Escaped HTML, as most feeds write it.');
  assert.equal(plain.duration, 1834);
});

test('the value block keeps only recipients that can be paid, and reads splits and fees', () => {
  const { show, episodes } = P.parseFeed(VALUE_SHOW, { feedUrl: FEED });
  assert.equal(show.value.type, 'lightning');
  assert.equal(show.value.method, 'keysend');
  assert.equal(show.value.suggestedMsats, 5000, 'suggested is bitcoin per minute: 0.00000005 is 5 sats');
  assert.deepEqual(show.value.recipients, [
    { name: 'Ada', type: 'node', address: '02' + 'a'.repeat(64), split: 60, fee: false },
    { name: 'Grace', type: 'lnaddress', address: 'grace@wallet.example', split: 40, fee: false },
    { name: 'Host Co', type: 'node', address: '03' + 'b'.repeat(64), split: 3, fee: true, customKey: '696969', customValue: 'eChoVKtO1KujpAA5HCoB' },
  ]);
  const value = episodes[0].value;
  assert.equal(value.suggestedMsats, 10000);
  assert.deepEqual(value.timeSplits.map(s => [s.startTime, s.duration, s.remotePercentage]), [[120, 60, 100], [600, 180, 100]],
    'sorted by start, a percentage above 100 held at 100, a negative start dropped');
  assert.deepEqual(value.timeSplits[1].remoteItem, { feedGuid: '7c3b2a19-0000-5000-8000-000000000001', itemGuid: 'song-7', feedUrl: '', medium: 'music' });
  assert.equal(value.timeSplits[0].recipients[0].name, 'Linus');
  assert.equal(episodes.find(ep => ep.guid === 'wb-0001').value, null, 'an episode without its own block falls back to the show, at the caller');
});

test('suggested amounts are read exactly, and nonsense is zero', () => {
  assert.equal(P.suggestedMsats('0.00000005000'), 5000);
  assert.equal(P.suggestedMsats('0.00000000001'), 1);
  assert.equal(P.suggestedMsats('1'), 100000000000);
  for (const bad of ['', '-1', '5e-8', 'abc', '0', '1.2.3']) assert.equal(P.suggestedMsats(bad), 0, bad);
});

test('a DOCTYPE cannot inflate a feed: its entities are never expanded', () => {
  const lol = '<!DOCTYPE rss [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]>';
  const xml = lol + '<rss><channel><title>&c;</title><item><title>&c;</title><guid>1</guid><enclosure url="https://a.example/1.mp3"/></item></channel></rss>';
  const { show, episodes } = P.parseFeed(xml, { feedUrl: 'https://a.example/rss' });
  assert.equal(show.title, '&c;');
  assert.equal(episodes[0].title, '&c;');
});

test('hostile content stays text, and hostile addresses are dropped', () => {
  const xml = `<rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel>
    <title>Evil \u202eshow\u202c</title>
    <link>javascript:alert(1)</link>
    <image><url>https://user:pass@cdn.example/a.jpg</url></image>
    <item><title>Local</title><guid>1</guid><enclosure url="http://192.168.1.10/a.mp3"/></item>
    <item><title>Metadata</title><guid>2</guid><enclosure url="http://169.254.169.254/latest"/></item>
    <item><title>Onion</title><guid>3</guid><enclosure url="https://abc.onion/a.mp3"/></item>
    <item><title>Data</title><guid>4</guid><enclosure url="data:audio/mp3;base64,AAAA"/></item>
    <item><title>OK &lt;img src=x onerror=alert(1)&gt;</title><guid>5</guid><link>javascript:alert(1)</link>
      <description><![CDATA[<img src=x onerror=alert(1)><style>body{}</style><iframe src="https://x"></iframe>Hi]]></description>
      <itunes:duration>99999999</itunes:duration>
      <enclosure url="https://media.example/ok.mp3"/></item>
  </channel></rss>`;
  const { show, episodes } = P.parseFeed(xml, { feedUrl: 'https://evil.example/rss' });
  assert.equal(show.title, 'Evil show', 'direction overrides are taken out');
  assert.equal(show.link, '');
  assert.equal(show.image, '');
  assert.deepEqual(episodes.map(ep => ep.guid), ['5']);
  assert.equal(episodes[0].title, 'OK <img src=x onerror=alert(1)>', 'a title is text: shown, never run');
  assert.equal(episodes[0].description, 'Hi');
  assert.equal(episodes[0].link, '');
  assert.equal(episodes[0].duration, 0, 'a duration over a week is not believed');
});

test('a document that is not an RSS feed says so', () => {
  assert.equal(P.parseFeed('').error, 'empty-feed');
  assert.equal(P.parseFeed('<!doctype html><html><body>Not here</body></html>').error, 'not-a-feed');
  assert.equal(P.parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title></feed>').error, 'not-a-feed');
  assert.equal(P.parseFeed('<rss><title>no channel</title></rss>').error, 'not-a-feed');
});

test('the XML reader survives unclosed tags, stray closers, raw HTML and a lone <', () => {
  const xml = '<rss><channel><title>A < B</title></bogus>'
    + '<item><title>One<guid>g1</guid><enclosure url="https://m.example/1.mp3"><pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate>'
    + '<description><p>Raw <b>HTML</b> &amp; more</p><p>Second</p></description></item>'
    + '<item><title>Two</title><guid>g2</guid><enclosure url="https://m.example/2.mp3"></enclosure></item></channel>';
  const { show, episodes } = P.parseFeed(xml, { feedUrl: 'https://m.example/rss' });
  assert.equal(show.title, 'A < B');
  assert.deepEqual(episodes.map(ep => [ep.title, ep.guid, ep.url]), [['One', 'g1', 'https://m.example/1.mp3'], ['Two', 'g2', 'https://m.example/2.mp3']],
    'a title left open closes at the next tag; an enclosure left open does not swallow the episode');
  assert.equal(episodes[0].published, Date.UTC(2026, 11, 8, 10));
  assert.equal(episodes[0].description, 'Raw HTML & more\nSecond', 'HTML that was never escaped is still read as notes');
  // Nesting far deeper than any feed: the reader neither recurses nor gives up on the rest.
  const deep = '<rss><channel><title>Deep</title>' + '<x>'.repeat(5000) + '</channel></rss>';
  assert.equal(P.parseFeed(deep, { feedUrl: 'https://m.example/rss' }).show.title, 'Deep');
});

test('durations and dates in the shapes feeds write them', () => {
  assert.equal(P.parseDuration('1:02:03'), 3723);
  assert.equal(P.parseDuration('62:03'), 3723);
  assert.equal(P.parseDuration('3723'), 3723);
  assert.equal(P.parseDuration('3723.6'), 3724);
  assert.equal(P.parseDuration('00:00:00'), 0);
  for (const bad of ['', 'abc', '-5', '1:2:3:4', '1:99']) assert.equal(P.parseDuration(bad), 0, bad);
  assert.equal(P.parseDate('Tue, 08 Dec 2026 10:00:00 +0000'), Date.UTC(2026, 11, 8, 10));
  assert.equal(P.parseDate('2026-12-08T10:00:00Z'), Date.UTC(2026, 11, 8, 10));
  assert.equal(P.parseDate('Dienstag, 08 Dec 2026 10:00:00 GMT'), Date.UTC(2026, 11, 8, 10), 'a day name in another language is skipped');
  assert.equal(P.parseDate('someday'), 0);
});

test('feed addresses: https only, the podcast schemes read, private and credentialed ones refused', () => {
  assert.equal(P.safeFeedUrl('http://example.com/rss'), 'https://example.com/rss');
  assert.equal(P.safeFeedUrl('feed://example.com/rss'), 'https://example.com/rss');
  assert.equal(P.safeFeedUrl('feed:https://example.com/rss'), 'https://example.com/rss');
  assert.equal(P.safeFeedUrl('pcast://example.com/rss'), 'https://example.com/rss');
  assert.equal(P.safeFeedUrl('itpc://example.com/rss'), 'https://example.com/rss');
  assert.equal(P.safeFeedUrl('  example.com/feed.xml '), 'https://example.com/feed.xml');
  assert.equal(P.safeFeedUrl('https://example.com/rss#frag'), 'https://example.com/rss');
  for (const bad of ['', 'not a url', 'javascript:alert(1)', 'file:///etc/passwd', 'https://localhost/rss', 'https://10.0.0.1/rss',
    'https://user:pw@example.com/rss', 'https://example.onion/rss', 'ftp://example.com/rss', 'https://[::1]/rss']) {
    assert.equal(P.safeFeedUrl(bad), null, bad);
  }
  assert.equal(P.feedKey('http://Example.com/Shows/rss/'), 'example.com/Shows/rss');
  assert.equal(P.feedKey('https://example.com/rss?auth=abc'), 'example.com/rss?auth=abc', 'a private feed keeps its token');
  assert.deepEqual(P.mediaCandidates('http://media.example/a.mp3'), ['https://media.example/a.mp3', 'http://media.example/a.mp3']);
  assert.deepEqual(P.mediaCandidates('https://media.example/a.mp3'), ['https://media.example/a.mp3']);
  assert.deepEqual(P.mediaCandidates('http://127.0.0.1/a.mp3'), []);
});

test('feed bytes are decoded by BOM, then the server, then the XML declaration', () => {
  const latin1 = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><rss><channel><title>Caf\xe9</title></channel></rss>', 'latin1');
  assert.match(P.decodeFeedBytes(new Uint8Array(latin1)), /Café/);
  const utf8 = new Uint8Array(Buffer.from('<rss><channel><title>Café</title></channel></rss>', 'utf8'));
  assert.match(P.decodeFeedBytes(utf8, 'application/rss+xml; charset=utf-8'), /Café/);
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from('<rss/>', 'utf8')]);
  assert.equal(P.decodeFeedBytes(bom, 'text/xml; charset=iso-8859-1').replace(/^\ufeff/, ''), '<rss/>');
});

function fakeResponse(body, { status = 200, contentType = 'application/rss+xml', contentLength, url, redirected = false } = {}) {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  const headers = new Map([['content-type', contentType]]);
  if (contentLength !== undefined) headers.set('content-length', String(contentLength));
  let sent = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    redirected,
    headers: { get: name => headers.get(name.toLowerCase()) ?? null },
    body: { getReader: () => ({ read: async () => { if (sent) return { done: true }; sent = true; return { done: false, value: bytes }; }, cancel: async () => {} }) },
  };
}

test('fetchFeed asks the show host directly, anonymously, and parses what comes back', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([url, init]); return fakeResponse(VALUE_SHOW, { url }); };
  const res = await P.fetchFeed('http://workbench.example/feed.xml', { fetchImpl });
  assert.equal(res.error, undefined);
  assert.equal(res.show.title, 'The Workbench Hour');
  assert.equal(res.show.feedUrl, 'https://workbench.example/feed.xml');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://workbench.example/feed.xml');
  assert.equal(calls[0][1].credentials, 'omit');
  assert.equal(calls[0][1].referrerPolicy, 'no-referrer');
});

test('fetchFeed refuses what is too large, a redirect to a private host, a failed status and a hang', async () => {
  const big = new Uint8Array(1024 * 1024);
  assert.equal((await P.fetchFeed(FEED, { fetchImpl: async () => fakeResponse(big), maxBytes: 1000 })).error, 'too-large', 'an honest-free stream is cut off');
  assert.equal((await P.fetchFeed(FEED, { fetchImpl: async () => fakeResponse('<rss/>', { contentLength: 99999999 }), maxBytes: 1000 })).error, 'too-large');
  assert.equal((await P.fetchFeed(FEED, { fetchImpl: async () => fakeResponse(VALUE_SHOW, { url: 'https://192.168.0.2/feed', redirected: true }) })).error, 'fetch-failed');
  assert.equal((await P.fetchFeed(FEED, { fetchImpl: async () => fakeResponse('nope', { status: 404 }) })).error, 'fetch-failed');
  assert.equal((await P.fetchFeed(FEED, { fetchImpl: async () => fakeResponse('<html><body>Login</body></html>') })).error, 'not-a-feed');
  assert.equal((await P.fetchFeed('https://localhost/feed', { fetchImpl: async () => { throw new Error('must not fetch'); } })).error, 'invalid-url');
  const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  assert.equal((await P.fetchFeed(FEED, { fetchImpl: hang, timeoutMs: 20 })).error, 'timeout');
  const ctl = new AbortController();
  const pending = P.fetchFeed(FEED, { fetchImpl: hang, signal: ctl.signal, timeoutMs: 5000 });
  ctl.abort();
  assert.equal((await pending).error, 'aborted');
});

test('fetchShowFeed follows a move only when the new address answers, and only once', async () => {
  const MOVED = 'https://feeds.workbench.example/hour.xml';
  const moveTo = (xml, to) => xml.replace(/<itunes:new-feed-url>[^<]*<\/itunes:new-feed-url>/, `<itunes:new-feed-url>${to}</itunes:new-feed-url>`);
  // The new address answers: the show is kept there, and the episodes are the new feed's.
  const newer = moveTo(VALUE_SHOW, FEED).replace('<title>The Workbench Hour</title>', '<title>The Workbench Hour (new home)</title>');
  let calls = [];
  let res = await P.fetchShowFeed(FEED, { fetchImpl: async url => { calls.push(url); return url === MOVED ? fakeResponse(newer, { url }) : fakeResponse(VALUE_SHOW, { url }); } });
  assert.deepEqual(calls, [FEED, MOVED], 'it names the old address back, and that is not followed again');
  assert.equal(res.show.feedUrl, MOVED);
  assert.equal(res.show.title, 'The Workbench Hour (new home)');
  assert.equal(res.show.newFeedUrl, '');
  assert.equal(res.movedFrom, FEED);
  // The new address is dead, or not a feed: the show stays where it was.
  for (const dead of [fakeResponse('nope', { status: 404 }), fakeResponse('<html><body>Parked</body></html>')]) {
    res = await P.fetchShowFeed(FEED, { fetchImpl: async url => (url === MOVED ? dead : fakeResponse(VALUE_SHOW, { url })) });
    assert.equal(res.error, undefined);
    assert.equal(res.show.feedUrl, FEED);
    assert.equal(res.show.newFeedUrl, '');
    assert.equal(res.movedFrom, undefined);
  }
  // A move to the address it already has, or to a private one, is no move.
  for (const to of [FEED, 'https://192.168.1.4/feed.xml']) {
    calls = [];
    res = await P.fetchShowFeed(FEED, { fetchImpl: async url => { calls.push(url); return fakeResponse(moveTo(VALUE_SHOW, to), { url }); } });
    assert.deepEqual(calls, [FEED]);
    assert.equal(res.show.feedUrl, FEED);
  }
});

test('OPML from other apps: nested folders, episode outlines and duplicates', () => {
  const opml = `<?xml version="1.0" encoding="utf-8"?>
<opml version="1.0"><head><title>Exported</title></head><body>
  <outline text="feeds">
    <outline type="rss" text="Show &amp; Tell" xmlUrl="http://show.example/rss" />
    <outline type="rss" text="Show &amp; Tell again" xmlUrl="https://SHOW.example/rss/" />
    <outline text="A folder"><outline type="rss" title="Nested" text="ignored" xmlurl="https://nested.example/feed"/></outline>
    <outline type="rss" text="Has episodes" xmlUrl="https://overcast.example/feed">
      <outline type="podcast-episode" title="An episode" enclosureUrl="https://overcast.example/1.mp3"/>
    </outline>
    <outline type="rss" text="Private" xmlUrl="http://localhost/feed" />
    <outline type="rss" text="No address" />
  </outline>
</body></opml>`;
  assert.deepEqual(P.parseOpml(opml).feeds, [
    { feedUrl: 'https://show.example/rss', title: 'Show & Tell' },
    { feedUrl: 'https://nested.example/feed', title: 'Nested' },
    { feedUrl: 'https://overcast.example/feed', title: 'Has episodes' },
  ]);
  assert.equal(P.parseOpml('<rss/>').error, 'not-opml');
  assert.equal(P.parseOpml('x'.repeat(P.MAX_OPML_BYTES + 1)).error, 'too-large');
});

test('exported OPML escapes what a feed wrote and reads back the same', () => {
  const shows = [
    { feedUrl: 'https://a.example/rss?x=1&y=2', title: 'Quotes " and <tags> & \'apostrophes\'', link: 'https://a.example' },
    { feedUrl: 'https://b.example/feed', title: '' },
    { feedUrl: 'https://localhost/never', title: 'Dropped' },
  ];
  const xml = P.buildOpml(shows, { now: Date.UTC(2026, 11, 21) });
  assert.ok(!xml.includes('<tags>'));
  assert.match(xml, /<dateCreated>Mon, 21 Dec 2026 00:00:00 GMT<\/dateCreated>/);
  assert.deepEqual(P.parseOpml(xml).feeds, [
    { feedUrl: 'https://a.example/rss?x=1&y=2', title: 'Quotes " and <tags> & \'apostrophes\'' },
    { feedUrl: 'https://b.example/feed', title: 'https://b.example/feed' },
  ]);
});

test('subscriptions: one entry per show, matched by guid or by feed address, newest first', () => {
  let list = [];
  list = P.upsertShow(list, { feedUrl: 'http://one.example/rss', title: 'One' }, { now: 1 });
  list = P.upsertShow(list, { feedUrl: 'https://two.example/rss', title: 'Two', guid: '11111111-2222-5333-8444-555555555555' }, { now: 2 });
  assert.deepEqual(list.map(s => s.title), ['Two', 'One']);
  // The same show at a new address, known by its guid: updated in place, the address followed.
  list = P.upsertShow(list, { feedUrl: 'https://moved.example/rss', title: 'Two (moved)', guid: '11111111-2222-5333-8444-555555555555' }, { now: 3 });
  assert.deepEqual(list.map(s => [s.title, s.feedUrl, s.addedAt]), [['Two (moved)', 'https://moved.example/rss', 2], ['One', 'https://one.example/rss', 1]]);
  // An OPML entry for a show already there by address changes nothing but what it adds.
  list = P.upsertShow(list, { feedUrl: 'https://ONE.example/rss/', title: '' });
  assert.equal(list.length, 2);
  assert.equal(list[1].title, 'One');
  assert.equal(P.findShow(list, { feedUrl: 'https://one.example/rss' }).title, 'One');
  list = P.removeShow(list, { feedUrl: 'http://one.example/rss' });
  assert.deepEqual(list.map(s => s.title), ['Two (moved)']);
  assert.deepEqual(P.normalizeShows([null, 5, { feedUrl: 'javascript:x' }, { feedUrl: 'https://ok.example/rss', image: 'javascript:x' }]),
    [{ feedUrl: 'https://ok.example/rss', guid: '', title: '', author: '', image: '', link: '', addedAt: 0, key: 'feed:ok.example/rss' }]);
  const many = Array.from({ length: P.MAX_SHOWS + 5 }, (_, i) => ({ feedUrl: `https://s${i}.example/rss` }));
  const full = P.normalizeShows(many);
  assert.equal(full.length, P.MAX_SHOWS);
  const after = P.upsertShow(full, { feedUrl: 'https://one-more.example/rss' });
  assert.equal(after.length, P.MAX_SHOWS);
  assert.ok(!P.findShow(after, { feedUrl: 'https://one-more.example/rss' }), 'a full list takes no new show');
  assert.ok(P.findShow(after, { feedUrl: 'https://s199.example/rss' }), 'and drops none of the ones there');
  assert.equal(P.upsertShow(full, { feedUrl: 'https://s0.example/rss', title: 'Renamed' })[0].title, 'Renamed', 'a show already there is still updated');
});

test('the episode cache keeps a trimmed newest few per subscribed show', () => {
  const { show, episodes } = P.parseFeed(VALUE_SHOW, { feedUrl: FEED });
  const shows = P.upsertShow([], show);
  const entry = P.cacheEntry(episodes, { now: 5 });
  assert.equal(entry.fetchedAt, 5);
  assert.equal(entry.episodes.length, 4);
  assert.ok(!('value' in entry.episodes[0]) && !('alternates' in entry.episodes[0]), 'only what a row needs is stored');
  const cache = P.normalizeCache({ [show.key]: entry, 'feed:gone.example/rss': entry, junk: 7 }, shows);
  assert.deepEqual(Object.keys(cache), [show.key], 'an unsubscribed show\'s episodes go');
  const latest = P.latestEpisodes(cache, shows, { limit: 2 });
  assert.deepEqual(latest.map(ep => [ep.guid, ep.showTitle]), [['wb-0002', 'The Workbench Hour'], ['wb-bonus', 'The Workbench Hour']]);
  const long = P.slimEpisode({ ...episodes[0], description: 'x'.repeat(5000) });
  assert.ok(long.description.length <= 400);
  assert.equal(P.slimEpisode({ ...episodes[0], url: 'javascript:alert(1)' }), null);
});

test('saved places: resume a little before, finished near the end, oldest dropped first', () => {
  let pos = {};
  pos = P.recordPosition(pos, 'ep1', { position: 120.4, duration: 3600, now: 10 });
  assert.deepEqual(pos.ep1, { t: 120, d: 3600, at: 10, done: false });
  assert.equal(P.resumePoint(pos.ep1), 115);
  assert.equal(P.resumePoint({ t: 10, d: 3600, done: false }), 0, 'the first seconds are not worth a jump');
  pos = P.recordPosition(pos, 'ep1', { position: 3580, duration: 3600, now: 11 });
  assert.equal(pos.ep1.done, true);
  assert.equal(P.resumePoint(pos.ep1), 0, 'a finished episode starts again from the top');
  assert.equal(P.progressOf(pos.ep1), 1);
  pos = P.recordPosition(pos, 'short', { position: 50, duration: 120, now: 12 });
  assert.equal(pos.short.done, false, 'thirty seconds left of two minutes is not the end');
  pos = P.recordPosition(pos, 'live', { position: 40, duration: NaN, now: 13 });
  assert.deepEqual(pos.live, { t: 40, d: 0, at: 13, done: false });
  pos = P.recordPosition(pos, 'ended', { position: 3, duration: 0, ended: true, now: 14 });
  assert.equal(pos.ended.done, true);
  assert.deepEqual(Object.keys(P.clearPosition(pos, 'ep1')).sort(), ['ended', 'live', 'short']);
  let many = {};
  for (let i = 0; i < P.MAX_POSITIONS + 3; i++) many = P.recordPosition(many, 'k' + i, { position: 30, duration: 600, now: 1000 + i });
  assert.equal(Object.keys(many).length, P.MAX_POSITIONS);
  assert.ok(!('k0' in many) && 'k' + (P.MAX_POSITIONS + 2) in many);
  assert.deepEqual(P.normalizePositions({ a: { t: -1 }, b: 'x', c: { t: 5, d: 10, at: 1, done: 'yes' } }), { c: { t: 5, d: 10, at: 1, done: false } });
});

test('two panels saving places: the newer entry for each episode wins', () => {
  const mine = { a: { t: 100, d: 600, at: 50, done: false }, b: { t: 10, d: 600, at: 10, done: false } };
  const theirs = { a: { t: 20, d: 600, at: 40, done: false }, b: { t: 300, d: 600, at: 60, done: false }, c: { t: 5, d: 600, at: 5, done: false } };
  assert.deepEqual(P.mergePositions(mine, theirs), {
    b: { t: 300, d: 600, at: 60, done: false },
    a: { t: 100, d: 600, at: 50, done: false },
    c: { t: 5, d: 600, at: 5, done: false },
  });
});

test('a show that gains a guid takes its saved places with it', () => {
  const positions = {
    'feed:workbench.example/feed.xml#wb-0001': { t: 600, d: 1834, at: 1, done: false },
    'feed:workbench.example/feed.xml#wb-0002': { t: 30, d: 3723, at: 2, done: false },
    'guid:abc#wb-0002': { t: 90, d: 3723, at: 3, done: false },
    'feed:other.example/rss#x': { t: 5, d: 60, at: 4, done: false },
  };
  const moved = P.moveShowPositions(positions, 'feed:workbench.example/feed.xml', 'guid:abc');
  assert.deepEqual(Object.keys(moved).sort(), ['feed:other.example/rss#x', 'guid:abc#wb-0001', 'guid:abc#wb-0002']);
  assert.equal(moved['guid:abc#wb-0001'].t, 600);
  assert.equal(moved['guid:abc#wb-0002'].t, 90, 'a place already under the new key is kept');
  assert.equal(P.moveShowPositions(positions, 'guid:none', 'guid:abc'), positions, 'nothing to move returns the same map');
  assert.equal(P.moveShowPositions(positions, 'guid:abc', 'guid:abc'), positions);
});

test('playback speed steps through the offered rates and wraps', () => {
  assert.equal(P.nextRate(1), 1.25);
  assert.equal(P.nextRate(2), 0.75);
  assert.equal(P.nextRate('junk'), 1.25, 'an unknown rate is read as normal speed');
  assert.equal(P.normalizeRate(3), 1);
});

test('text helpers: one line for titles, paragraphs for notes, nothing cut mid-character', () => {
  assert.equal(P.cleanLine('  a\n\tb  '), 'a b');
  assert.equal(P.cleanLine('x'.repeat(10), 5), 'xxxx\u2026');
  const emoji = '\ud83c\udf99'.repeat(10);
  const cutEmoji = P.cleanLine(emoji, 6);
  assert.ok(!/[\ud800-\udbff]\u2026$/.test(cutEmoji), 'no lone high surrogate before the ellipsis');
  assert.equal(P.htmlToText('<p>One</p><p>Two<br>Three</p>'), 'One\nTwo\nThree');
  assert.equal(P.decodeEntities('&amp;lt; &#x1F399; &#0; &bogus; &nbsp;'), '&lt; \ud83c\udf99 \ufffd &bogus; \u00a0');
});
