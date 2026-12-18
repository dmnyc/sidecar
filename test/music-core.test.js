'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SidecarMusic = require('../music-core');
const SidecarStreams = require('../stream-core');
const SidecarStreamChat = require('../stream-chat');

function loadNostrTools() {
  const ctx = { TextEncoder, TextDecoder, URL, crypto: crypto.webcrypto, Uint8Array, Object, Array };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'nostr-tools.js'), 'utf8'), ctx);
  return ctx.NostrTools;
}

const NT = loadNostrTools();
const ARTIST = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const TRACK_D = 'wavlake:track:1';
const TRACK_ADDR = `36787:${ARTIST}:${TRACK_D}`;
const RELEASE_ADDR = `34139:${ARTIST}:album:2026`;

function sampleTrackEvent(overrides = {}) {
  return {
    id: '1'.repeat(64),
    pubkey: ARTIST,
    kind: 36787,
    created_at: 1700000000,
    content: 'Verse 1\nChorus',
    tags: [
      ['d', TRACK_D],
      ['title', 'Lightning Jam'],
      ['artist', 'The Plebs'],
      ['url', 'https://stream.wavlake.com/v1/audio/track-1.mp3'],
      ['image', 'https://cdn.wavlake.com/art/track-1.jpg'],
      ['duration', '185'],
      ['access_mode', 'free'],
      ['a', RELEASE_ADDR, 'wss://relay.wavlake.com'],
      ['r', 'https://wavlake.com/track/naddr1test'],
      ['t', 'music'],
      ['t', 'Rock'],
      ['t', 'Indie'],
    ],
    ...overrides,
  };
}

test('parseTrack parses free, honor, and paywall kind:36787 events and handles colon d-tags', () => {
  const free = SidecarMusic.parseTrack(sampleTrackEvent());
  assert.equal(free.kind, 36787);
  assert.equal(free.key, TRACK_ADDR);
  assert.equal(free.title, 'Lightning Jam');
  assert.equal(free.artist, 'The Plebs');
  assert.equal(free.duration, 185);
  assert.equal(free.accessMode, 'free');
  assert.equal(free.isPreview, false);
  assert.equal(free.previewDuration, null);
  assert.equal(free.releaseAddress, RELEASE_ADDR);
  assert.equal(free.wavlakeHosted, true);
  assert.equal(free.relays[0], SidecarMusic.WAVLAKE_RELAY);
  assert.deepEqual(free.categories, ['Rock', 'Indie']);
  assert.equal(free.lyrics, 'Verse 1\nChorus');

  const paywall = SidecarMusic.parseTrack(sampleTrackEvent({
    tags: [
      ['d', 'paid-1'],
      ['title', 'Paid Cut'],
      ['audio', 'https://stream.wavlake.com/v1/audio/paid-1'],
      ['access_mode', 'paywall'],
      ['price', '100', 'wlc', 'stream'],
    ],
  }));
  assert.equal(paywall.accessMode, 'paywall');
  assert.equal(paywall.isPreview, true);
  assert.equal(paywall.previewDuration, 40);
  assert.equal(paywall.url, 'https://stream.wavlake.com/v1/audio/paid-1');
  assert.deepEqual(paywall.price, { amount: '100', currency: 'wlc', unit: 'stream' });

  const honor = SidecarMusic.parseTrack(sampleTrackEvent({
    tags: [['d', 'h1'], ['url', 'https://artist.example/song.mp3'], ['access_mode', 'honor']],
  }));
  assert.equal(honor.accessMode, 'honor');
  assert.equal(honor.isPreview, false);
  assert.equal(honor.wavlakeHosted, false);

  // Rejects bad kind, bad pubkey, future timestamp, missing d, unsafe URLs.
  assert.equal(SidecarMusic.parseTrack(sampleTrackEvent({ kind: 30311 })), null);
  assert.equal(SidecarMusic.parseTrack(sampleTrackEvent({ pubkey: 'bad' })), null);
  assert.equal(SidecarMusic.parseTrack(sampleTrackEvent({ created_at: Math.floor(Date.now() / 1000) + 900 })), null);
  assert.equal(SidecarMusic.parseTrack(sampleTrackEvent({ tags: [['title', 'No D']] })), null);
  const unsafe = SidecarMusic.parseTrack(sampleTrackEvent({
    tags: [['d', 'x'], ['url', 'javascript:alert(1)'], ['image', 'http://insecure.example/a.png']],
  }));
  assert.equal(unsafe.url, null);
  assert.equal(unsafe.image, null);
});

test('parseRelease parses kind:34139 albums/playlists and deduplicates 36787 track refs', () => {
  const rel = SidecarMusic.parseRelease({
    id: '2'.repeat(64),
    pubkey: ARTIST,
    kind: 34139,
    created_at: 1700000100,
    content: 'Debut album',
    tags: [
      ['d', 'album:2026'],
      ['title', 'First Light'],
      ['artist', 'The Plebs'],
      ['t', 'album'],
      ['a', TRACK_ADDR, 'wss://relay.wavlake.com'],
      ['a', TRACK_ADDR, 'wss://relay.wavlake.com'],
      ['a', `36787:${ARTIST}:track-2`],
      ['a', `30311:${ARTIST}:not-a-track`],
    ],
  });
  assert.equal(rel.kind, 34139);
  assert.equal(rel.key, RELEASE_ADDR);
  assert.equal(rel.isAlbum, true);
  assert.equal(rel.wavlakeHosted, true);
  assert.deepEqual(rel.trackKeys, [TRACK_ADDR, `36787:${ARTIST}:track-2`]);
});

test('parseMusicAddress decodes track/release naddrs and wavlake.com URLs while deferring live streams', () => {
  const trackNaddr = NT.nip19.naddrEncode({ kind: 36787, pubkey: ARTIST, identifier: TRACK_D, relays: ['wss://relay.damus.io'] });
  const releaseNaddr = NT.nip19.naddrEncode({ kind: 34139, pubkey: ARTIST, identifier: 'album:2026', relays: [] });
  const streamNaddr = NT.nip19.naddrEncode({ kind: 30311, pubkey: ARTIST, identifier: 'live-show', relays: [] });

  const fromNaddr = SidecarMusic.parseMusicAddress(`nostr:${trackNaddr}`, NT.nip19.decode);
  assert.equal(fromNaddr.naddr.kind, 36787);
  assert.equal(fromNaddr.naddr.identifier, TRACK_D);

  const fromWavlake = SidecarMusic.parseMusicAddress(`https://wavlake.com/track/${trackNaddr}`, NT.nip19.decode);
  assert.equal(fromWavlake.naddr.kind, 36787);
  assert.equal(fromWavlake.naddr.relays[0], SidecarMusic.WAVLAKE_RELAY);

  const fromRelease = SidecarMusic.parseMusicAddress(releaseNaddr, NT.nip19.decode);
  assert.equal(fromRelease.naddr.kind, 34139);

  // Non-music coordinates & non-wavlake URLs return null so parseStreamAddress handles them.
  assert.equal(SidecarMusic.parseMusicAddress(streamNaddr, NT.nip19.decode), null);
  assert.equal(SidecarMusic.parseMusicAddress('https://example.com/live.m3u8', NT.nip19.decode), null);
  assert.deepEqual(SidecarMusic.parseMusicAddress('https://wavlake.com/track/naddr1bad', NT.nip19.decode), { error: 'invalid' });

  const link = SidecarMusic.wavlakeTrackUrl(SidecarMusic.parseTrack(sampleTrackEvent()), NT.nip19.naddrEncode);
  assert.equal(link, 'https://wavlake.com/track/naddr1test');
  const synth = SidecarMusic.wavlakeTrackUrl(SidecarMusic.parseTrack(sampleTrackEvent({ tags: [['d', 't2'], ['url', 'https://stream.wavlake.com/a.mp3']] })), NT.nip19.naddrEncode);
  assert.match(synth, /^https:\/\/wavlake\.com\/track\/naddr1[0-9a-z]+$/);
});

test('MusicDirectory deduplicates replaceable tracks, filters free/authors, and formats timestamps', () => {
  const dir = new SidecarMusic.MusicDirectory(10);
  const older = sampleTrackEvent({ created_at: 100 });
  const newer = sampleTrackEvent({ created_at: 200, tags: [...sampleTrackEvent().tags.filter((t) => t[0] !== 'title'), ['title', 'Updated Jam']] });
  const paywall = sampleTrackEvent({ id: '3'.repeat(64), pubkey: OTHER, created_at: 150, tags: [['d', 'p1'], ['url', 'https://stream.wavlake.com/p1'], ['access_mode', 'paywall']] });

  assert.equal(dir.accept(older), true);
  assert.equal(dir.accept(newer), true);
  assert.equal(dir.accept(older), false);
  assert.equal(dir.accept(paywall), true);

  assert.equal(dir.tracks.get(TRACK_ADDR).title, 'Updated Jam');
  assert.equal(dir.listTracks().length, 2);
  assert.equal(dir.listTracks({ freeOnly: true }).length, 1);
  assert.equal(dir.listTracks({ authors: new Set([OTHER]) }).length, 1);

  assert.equal(SidecarMusic.formatDuration(0), '0:00');
  assert.equal(SidecarMusic.formatDuration(83), '1:23');
  assert.equal(SidecarMusic.formatDuration(3661), '1:01:01');
  assert.equal(SidecarMusic.timestampTag({ tags: [['timestamp', '83']] }), 83);
  assert.equal(SidecarMusic.timestampTag({ tags: [['timestamp', 'bad']] }), null);
});

test('stream-core bookmark accepts 36787 tracks and ZapTotals validates single & dual-a music zaps', async () => {
  const track = SidecarMusic.parseTrack(sampleTrackEvent());
  const bm = SidecarStreams.bookmark(track);
  assert.equal(bm.key, TRACK_ADDR);
  assert.equal(bm.title, 'Lightning Jam');

  const sender = NT.generateSecretKey();
  const server = NT.generateSecretKey();
  const digest = (s) => crypto.createHash('sha256').update(s).digest('hex');

  function makeInvoice(description) {
    const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
    const words = (hex) => {
      let bits = 0, value = 0; const out = [];
      for (const b of Buffer.from(hex, 'hex')) {
        value = (value << 8) | b; bits += 8;
        while (bits >= 5) { bits -= 5; out.push((value >>> bits) & 31); }
      }
      if (bits) out.push((value << (5 - bits)) & 31);
      return out;
    };
    const data = [...Array(7).fill(0), 1, 1, 20, ...words('12'.repeat(32)), 23, 1, 20, ...words(digest(description)), ...Array(104).fill(0)];
    const prefix = 'lnbc210n';
    let chk = 1;
    const step = (v) => {
      const top = chk >>> 25;
      chk = ((chk & 0x1ffffff) << 5) ^ v;
      [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((top >>> i) & 1) chk ^= g; });
    };
    for (const c of prefix) step(c.charCodeAt(0) >>> 5);
    step(0);
    for (const c of prefix) step(c.charCodeAt(0) & 31);
    for (const w of data) step(w);
    for (let i = 0; i < 6; i++) step(0);
    chk ^= 1;
    return prefix + '1' + [...data, ...Array.from({ length: 6 }, (_, i) => (chk >>> (5 * (5 - i))) & 31)].map((w) => alphabet[w]).join('');
  }

  function makeMusicReceipt(requestATags, receiptATags, time = 1) {
    const req = NT.finalizeEvent({
      kind: 9734,
      created_at: time,
      content: 'Great riff!',
      tags: [['p', ARTIST], ...requestATags, ['timestamp', '42']],
    }, sender);
    const desc = JSON.stringify(req);
    return NT.finalizeEvent({
      kind: 9735,
      created_at: time,
      content: '',
      tags: [['p', ARTIST], ...receiptATags, ['description', desc], ['bolt11', makeInvoice(desc)]],
    }, server);
  }

  const opts = { address: TRACK_ADDR, recipient: ARTIST, provider: NT.getPublicKey(server), verify: (e) => NT.verifyEvent(e), digest };

  // Single 36787 a-tag accepted.
  const t1 = new SidecarStreams.ZapTotals();
  assert.equal(await t1.accept(makeMusicReceipt([['a', TRACK_ADDR]], [['a', TRACK_ADDR]], 1), opts), true);
  assert.equal(t1.msats, 21000);

  // Dual a-tag (36787 track + 34139 release) accepted.
  const t2 = new SidecarStreams.ZapTotals();
  assert.equal(await t2.accept(makeMusicReceipt(
    [['a', TRACK_ADDR], ['a', RELEASE_ADDR]],
    [['a', TRACK_ADDR], ['a', RELEASE_ADDR]],
    2,
  ), opts), true);
  assert.equal(t2.msats, 21000);

  // Rejects duplicate 36787 a-tag, extra foreign a-tag, or mismatched release a-tag.
  const t3 = new SidecarStreams.ZapTotals();
  assert.equal(await t3.accept(makeMusicReceipt([['a', TRACK_ADDR], ['a', TRACK_ADDR]], [['a', TRACK_ADDR], ['a', TRACK_ADDR]], 3), opts), false);
  assert.equal(await t3.accept(makeMusicReceipt([['a', TRACK_ADDR], ['a', `30311:${ARTIST}:show`]], [['a', TRACK_ADDR], ['a', `30311:${ARTIST}:show`]], 4), opts), false);
  assert.equal(await t3.accept(makeMusicReceipt([['a', TRACK_ADDR], ['a', RELEASE_ADDR]], [['a', TRACK_ADDR], ['a', `34139:${ARTIST}:other`]], 5), opts), false);
});

test('stream-chat builds and validates NIP-22 kind:1111 comments and reactions for music addresses', () => {
  const top = SidecarStreamChat.template(TRACK_ADDR, 'Love the chorus!', null, undefined, 'wss://relay.wavlake.com', { timestamp: 83 });
  assert.equal(top.kind, 1111);
  assert.equal(top.content, 'Love the chorus!');
  assert.deepEqual(top.tags, [
    ['A', TRACK_ADDR, 'wss://relay.wavlake.com'],
    ['K', '36787'],
    ['P', ARTIST, 'wss://relay.wavlake.com'],
    ['a', TRACK_ADDR, 'wss://relay.wavlake.com'],
    ['k', '36787'],
    ['p', ARTIST, 'wss://relay.wavlake.com'],
    ['timestamp', '83'],
  ]);
  assert.equal(top.tags.some((t) => t[0] === 'h'), false, 'NIP-22 comments must not carry an h tag');

  const parent = { id: 'c'.repeat(64), pubkey: OTHER, kind: 1111 };
  const reply = SidecarStreamChat.template(TRACK_ADDR, 'Same!', parent, undefined, 'wss://relay.wavlake.com');
  assert.equal(reply.kind, 1111);
  assert.deepEqual(reply.tags, [
    ['A', TRACK_ADDR, 'wss://relay.wavlake.com'],
    ['K', '36787'],
    ['P', ARTIST, 'wss://relay.wavlake.com'],
    ['e', parent.id, 'wss://relay.wavlake.com'],
    ['k', '1111'],
    ['p', parent.pubkey, 'wss://relay.wavlake.com'],
  ]);

  const model = new SidecarStreamChat.Messages(TRACK_ADDR);
  assert.equal(model.accept({ ...top, id: 'm1', created_at: 10 }, () => true), true);
  assert.equal(model.accept({ ...top, id: 'm2', kind: 1311, created_at: 11 }, () => true), false);
  assert.equal(model.accept({ ...top, id: 'm3', created_at: 12, tags: [...top.tags, ['h', 'bad']] }, () => true), false);
  assert.equal(model.accept({ ...top, id: 'm4', created_at: 13, tags: [['A', `36787:${ARTIST}:other`]] }, () => true), false);

  const rxn = SidecarStreamChat.reactionTemplate({ id: 'e'.repeat(64), pubkey: OTHER, kind: 1111 }, '🔥');
  assert.equal(rxn.kind, 7);
  assert.deepEqual(rxn.tags, [['e', 'e'.repeat(64), '', OTHER], ['p', OTHER], ['k', '1111']]);
});

test('sidepanel SidecarStreamChatAccount & zap helpers handle kind:1111 comments and music zaps', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
  const bridgeSrc = source.slice(
    source.indexOf('  window.SidecarStreamChatAccount ='),
    source.indexOf("  window.addEventListener('sidecar-stream-zap'"),
  );
  const signed = [];
  const published = [];
  const bridgeCtx = {
    window: { SidecarStreamChat, SidecarStreams, SidecarMusic },
    state: { activePubkey: ARTIST, accounts: [] },
    $: () => ({ classList: { contains: () => true } }),
    cachedProfile: () => null,
    NT: { nip19: { npubEncode: (x) => x }, verifyEvent: () => true },
    postRelays: async () => ['wss://relay.example'],
    call: async (msg) => { signed.push(msg); return { ...msg.event, pubkey: msg.expectedPubkey }; },
    publishToRelays: async (...args) => published.push(args),
    openProfileSheet: (...args) => { bridgeCtx.profileArgs = args; },
    setTimeout: () => 0,
    followListCache: null,
    followListPubkey: null,
    getFollowList: async () => {
      bridgeCtx.followListCache = [{ pubkey: OTHER }];
      bridgeCtx.followListPubkey = ARTIST;
      return bridgeCtx.followListCache;
    },
  };
  vm.runInNewContext(bridgeSrc, bridgeCtx);
  const bridge = bridgeCtx.window.SidecarStreamChatAccount;

  const comment = SidecarStreamChat.template(TRACK_ADDR, 'Sick bassline', null, undefined, '', { timestamp: 45 });
  await bridge.send(comment, ['wss://relay.wavlake.com'], ARTIST);
  assert.equal(signed[0].event.kind, 1111);
  assert.deepEqual(signed[0].event.tags.find((t) => t[0] === 'A'), ['A', TRACK_ADDR, 'wss://relay.wavlake.com']);
  assert.deepEqual(signed[0].event.tags.find((t) => t[0] === 'timestamp'), ['timestamp', '45']);
  assert.equal(published.length, 1);

  bridge.zap({ ...comment, id: 'd'.repeat(64), pubkey: OTHER });
  assert.equal(bridgeCtx.profileArgs[0], OTHER);
  assert.equal(bridgeCtx.profileArgs[1].chatEvent.kind, 1111);

  assert.deepEqual([...(await bridge.follows())], [OTHER]);

  // Slice mergeStreamZapRelays and attachStreamZapTags from sidepanel.js.
  const helperStart = source.indexOf('function mergeStreamZapRelays(');
  const helperEnd = source.indexOf('async function zapInvoice(', helperStart);
  const helperCtx = {};
  vm.createContext(helperCtx);
  vm.runInContext(source.slice(helperStart, helperEnd), helperCtx);

  const relays = [...helperCtx.mergeStreamZapRelays(['wss://relay.damus.io'], {
    address: TRACK_ADDR,
    relays: ['wss://relay.wavlake.com', 'http://bad.example'],
  })];
  assert.equal(relays[0], 'wss://relay.wavlake.com');
  assert.ok(relays.includes('wss://relay.damus.io'));
  assert.equal(relays.includes('http://bad.example'), false);

  const musicZap = { tags: [['p', ARTIST]] };
  helperCtx.attachStreamZapTags(musicZap, {
    id: '1'.repeat(64),
    address: TRACK_ADDR,
    releaseAddress: RELEASE_ADDR,
    timestamp: 92,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(musicZap.tags)), [
    ['p', ARTIST],
    ['a', TRACK_ADDR],
    ['a', RELEASE_ADDR],
    ['e', '1'.repeat(64)],
    ['k', '36787'],
    ['timestamp', '92'],
  ]);

  const liveZap = { tags: [['p', ARTIST]] };
  helperCtx.attachStreamZapTags(liveZap, {
    id: '2'.repeat(64),
    address: `30311:${ARTIST}:show`,
    releaseAddress: RELEASE_ADDR,
    timestamp: 10,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(liveZap.tags)), [
    ['p', ARTIST],
    ['a', `30311:${ARTIST}:show`],
    ['e', '2'.repeat(64)],
    ['k', '30311'],
  ]);
});

test('stream-details renders kind:36787 track info without runtime rotation timer', () => {
  class Node {
    constructor(tag = 'div') {
      this.tag = tag; this.children = []; this.attrs = {}; this.style = {}; this.hidden = false;
      this.textContent = ''; this.offsetHeight = 20; this.classes = new Set();
      this.classList = { add: (...xs) => xs.forEach((x) => this.classes.add(x)), remove: (...xs) => xs.forEach((x) => this.classes.delete(x)) };
    }
    append(...xs) { this.children.push(...xs); }
    replaceWith() {}
    replaceChildren(...xs) { this.children = [...xs]; }
    setAttribute(k, v) { this.attrs[k] = v; }
    toggleAttribute(k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k]; }
    matches() { return false; }
    focus() {}
    getBoundingClientRect() { return { bottom: 250, top: 750 }; }
    getClientRects() { return []; }
  }
  const root = new Node(), body = new Node(), timers = new Map();
  let next = 0;
  const ctx = {
    window: { addEventListener() {} },
    document: { documentElement: root, body, hidden: false, createElement: (t) => new Node(t), getElementById: () => null, addEventListener() {} },
    innerHeight: 800,
    SidecarStreams,
    SidecarMusic,
    NostrTools: NT,
    SidecarI18n: {
      tn: (one, other, count) => (count === 1 ? one : other).replace('{{count}}', String(count)),
      t: (text, values = {}) => text.replace(/{{(\w+)}}/g, (_, key) => values[key]),
      fmtNum: String,
      fmtDate: () => 'date',
    },
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} },
    MutationObserver: class { observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '150ms' }),
    setTimeout: (fn, ms) => { timers.set(++next, { fn, ms }); return next; },
    clearTimeout: (id) => timers.delete(id),
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'stream-details.js'), 'utf8'), ctx);
  const title = new Node(), trigger = new Node(), dock = new Node();
  const view = ctx.window.SidecarStreamDetails.mount({ dock, title, trigger, allowed: () => true, onOpen() {}, onClose() {} });

  const track = SidecarMusic.parseTrack(sampleTrackEvent({
    tags: [...sampleTrackEvent().tags.filter((t) => t[0] !== 'access_mode'), ['album', 'First Light'], ['access_mode', 'paywall']],
  }));
  assert.equal(track.album, 'First Light');
  view.set(track);
  assert.equal(timers.size, 0, 'music tracks never start live-duration title rotation');
  view.toggle();
  const panel = body.children[0];
  assert.equal(panel.hidden, false);
  assert.equal(panel.children[1].textContent, 'Verse 1\nChorus');
  assert.match(panel.children[2].textContent, /The Plebs/);
  assert.match(panel.children[2].textContent, /First Light/);
  assert.match(panel.children[2].textContent, /40s preview/);
  assert.equal(panel.children[3].textContent, '#Rock · #Indie');
  const links = panel.children[4];
  assert.equal(links.hidden, false);
  assert.equal(links.children[0].hidden, false);
  assert.equal(links.children[0].href, 'https://wavlake.com/track/naddr1test');
  assert.equal(links.children[1].hidden, true, 'Share as note stays hidden when the player offers no share');

  // With a share the player says is available, the button shows, and pressing it closes the
  // sheet and runs the share once.
  let shared = 0, available = true;
  const title2 = new Node(), trigger2 = new Node();
  const shareView = ctx.window.SidecarStreamDetails.mount({ dock, title: title2, trigger: trigger2, allowed: () => true, onOpen() {}, onClose() {}, share: { available: () => available, run: () => { shared++; } } });
  shareView.set(track);
  shareView.toggle();
  const sharePanel = body.children[1];
  const shareButton = sharePanel.children[4].children[1];
  assert.equal(shareButton.hidden, false);
  assert.equal(shareButton.textContent, 'Share as note');
  shareButton.onclick();
  assert.equal(shared, 1);
  assert.equal(sharePanel.hidden, true, 'the sheet closes before the composer opens');
  available = false;
  shareView.toggle();
  assert.equal(shareButton.hidden, true, 'no account, no share button');
});

test('PRIVACY.md documents on-demand Wavlake music relays and audio host', () => {
  const privacy = fs.readFileSync(path.join(ROOT, 'PRIVACY.md'), 'utf8').toLowerCase();
  for (const host of ['relay.wavlake.com', 'search.wavlake.com', 'stream.wavlake.com']) {
    assert.ok(privacy.includes(host), `${host} must be documented in PRIVACY.md`);
  }
});

test('normalizeGenres and MusicDirectory support multi-select genre OR-filtering', () => {
  assert.deepEqual([...SidecarMusic.normalizeGenres('  Rock  ')], ['rock']);
  assert.deepEqual([...SidecarMusic.normalizeGenres(['Rock', ' jazz ', '', 'ROCK'])], ['rock', 'jazz']);
  assert.deepEqual([...SidecarMusic.normalizeGenres(new Set(['Electronic', 'Hip-Hop/Rap']))], ['electronic', 'hip-hop/rap']);
  assert.deepEqual([...SidecarMusic.normalizeGenres(null)], []);

  const dir = new SidecarMusic.MusicDirectory();
  dir.accept(sampleTrackEvent({
    id: '1'.repeat(64),
    created_at: 100,
    tags: [['d', 'rock-track'], ['title', 'Rock Anthem'], ['artist', 'Band A'], ['url', 'https://stream.wavlake.com/a.mp3'], ['duration', '180'], ['t', 'Rock']],
  }));
  dir.accept(sampleTrackEvent({
    id: '2'.repeat(64),
    created_at: 110,
    tags: [['d', 'jazz-track'], ['title', 'Late Jazz'], ['artist', 'Band B'], ['url', 'https://stream.wavlake.com/b.mp3'], ['duration', '200'], ['t', 'Jazz']],
  }));
  dir.accept(sampleTrackEvent({
    id: '3'.repeat(64),
    created_at: 120,
    tags: [['d', 'folk-track'], ['title', 'Quiet Folk'], ['artist', 'Band C'], ['url', 'https://stream.wavlake.com/c.mp3'], ['duration', '190'], ['t', 'Folk']],
  }));

  const multiTracks = dir.listTracks({ freeOnly: true, genres: new Set(['rock', 'jazz']) });
  assert.deepEqual(multiTracks.map((t) => t.title), ['Late Jazz', 'Rock Anthem']);

  const unionTracks = dir.listTracks({ freeOnly: true, genre: 'folk', genres: ['rock'] });
  assert.deepEqual(unionTracks.map((t) => t.title), ['Quiet Folk', 'Rock Anthem']);

  const allTracks = dir.listTracks({ freeOnly: true, genres: new Set() });
  assert.equal(allTracks.length, 3);

  dir.accept({
    id: '4'.repeat(64),
    pubkey: ARTIST,
    kind: 34139,
    created_at: 130,
    content: '',
    tags: [['d', 'rel-rock'], ['title', 'Rock LP'], ['a', `36787:${ARTIST}:rock-track`]],
  });
  dir.accept({
    id: '5'.repeat(64),
    pubkey: ARTIST,
    kind: 34139,
    created_at: 140,
    content: '',
    tags: [['d', 'rel-folk'], ['title', 'Folk LP'], ['a', `36787:${ARTIST}:folk-track`]],
  });
  dir.accept({
    id: '6'.repeat(64),
    pubkey: ARTIST,
    kind: 34139,
    created_at: 150,
    content: '',
    tags: [['d', 'rel-jazz'], ['title', 'Jazz LP'], ['a', `36787:${ARTIST}:jazz-track`]],
  });

  const multiReleases = dir.listReleases({ genres: ['rock', 'folk'] });
  assert.deepEqual(multiReleases.map((r) => r.title), ['Folk LP', 'Rock LP']);
});

test('wavlakeHosted flag distinguishes Wavlake-supplied tracks from third-party tracks', () => {
  const wavlakeTrack = SidecarMusic.parseTrack(sampleTrackEvent());
  assert.equal(wavlakeTrack.wavlakeHosted, true);

  const thirdPartyTrack = SidecarMusic.parseTrack(sampleTrackEvent({
    id: '7'.repeat(64),
    tags: [
      ['d', 'indie-self-hosted'],
      ['title', 'Self Hosted Song'],
      ['artist', 'Indie'],
      ['url', 'https://cdn.example.org/song.mp3'],
      ['duration', '185'],
      ['genre', 'Indie'],
    ],
  }));
  assert.equal(thirdPartyTrack.wavlakeHosted, false);

  const wavlakeRelease = SidecarMusic.parseRelease({
    id: '8'.repeat(64),
    pubkey: ARTIST,
    kind: 34139,
    created_at: 200,
    content: '',
    tags: [['d', 'wl-album'], ['title', 'Wavlake Album'], ['client', 'wavlake'], ['a', `36787:${ARTIST}:track-1`]],
  });
  assert.equal(wavlakeRelease.wavlakeHosted, true);

  const otherRelease = SidecarMusic.parseRelease({
    id: '9'.repeat(64),
    pubkey: ARTIST,
    kind: 34139,
    created_at: 201,
    content: '',
    tags: [['d', 'other-album'], ['title', 'Other Album'], ['a', `36787:${ARTIST}:indie-self-hosted`]],
  });
  assert.equal(otherRelease.wavlakeHosted, false);
});

test('sidepanel.html, streams.js, and streams.css wire multi-select genre picker, monochrome Wavlake mark, one-pill jukebox summary, and streaming wave pulse', () => {
  const html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'streams.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'streams.css'), 'utf8');

  assert.ok(html.includes('id="stream-music-source"'));
  assert.match(html, /id="stream-music-status"[\s\S]*id="stream-music-source"[\s\S]*id="stream-music-jukebox"[\s\S]*id="stream-music-badge"/);
  assert.match(html, /id="stream-entry"[\s\S]*class="stream-entry-wave-inner"[\s\S]*class="stream-entry-wave-outer"/);
  assert.ok(js.includes('stream-music-source'));
  assert.match(js, /function wavlakeLogoIcon\([\s\S]*fill',\s*'currentColor'/);
  assert.ok(js.includes('buildWavlakeBadge'));
  assert.ok(js.includes('buildWavlakeBadge({ iconOnly: true })'));
  assert.match(js, /function openJukeboxGenres\(/);
  assert.doesNotMatch(js, /clampMusicGenrePills|stream-music-genre-pill is-more/);
  assert.match(js, /function syncEntryStreaming\(/);
  assert.ok(js.includes('stream-music-genre-pill'));
  assert.ok(js.includes('stream-music-genre-trigger'));
  assert.ok(js.includes('stream-music-genre-panel'));
  assert.ok(js.includes('stream-music-genre-chips'));
  assert.ok(css.includes('.stream-music-source-badge'));
  assert.ok(css.includes('.stream-music-status-jukebox'));
  assert.ok(css.includes('.stream-music-genre-pill'));
  assert.ok(css.includes('.stream-wavlake-logo'));
  assert.doesNotMatch(css, /\.stream-wavlake-logo\s*\{[^}]*background\s*:\s*#fff/i);
  assert.ok(css.includes('.stream-wavlake-badge'));
  assert.ok(css.includes('.stream-wavlake-badge.is-icon-only'));
  assert.ok(css.includes('.stream-music-genre-trigger'));
  assert.ok(css.includes('.stream-music-genre-panel'));
  assert.ok(css.includes('.stream-music-genre-chips'));
  assert.ok(css.includes('#stream-entry.is-streaming .stream-entry-wave-inner'));
  assert.ok(css.includes('#stream-entry.is-streaming .stream-entry-wave-outer'));
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*#stream-entry\.is-streaming \.stream-entry-wave-inner/);
});


test('MusicDirectory filters by genre and minDuration, aggregates genres, and shuffles Jukebox tracks cleanly', () => {
  const dir = new SidecarMusic.MusicDirectory(20);
  const rockFull = sampleTrackEvent({
    id: '1'.repeat(64),
    created_at: 300,
    tags: [
      ['d', 'rock-full'], ['title', 'Full Rock'], ['artist', 'Band A'],
      ['url', 'https://stream.wavlake.com/rock-full'], ['duration', '185'],
      ['access_mode', 'free'], ['t', 'music'], ['t', 'rock'], ['t', 'indie rock'],
    ],
  });
  const rockShort = sampleTrackEvent({
    id: '2'.repeat(64),
    created_at: 310,
    tags: [
      ['d', 'rock-short'], ['title', 'Quick Riff'], ['artist', 'Band A'],
      ['url', 'https://stream.wavlake.com/rock-short'], ['duration', '25'],
      ['access_mode', 'free'], ['t', 'rock'],
    ],
  });
  const noDurSpam = sampleTrackEvent({
    id: '3'.repeat(64),
    created_at: 320,
    tags: [
      ['d', 'spam-1'], ['title', 'Bot Clip'], ['artist', 'Bot'],
      ['url', 'https://example.com/clip.wav'], ['t', 'rock'],
    ],
  });
  const edmFull = sampleTrackEvent({
    id: '4'.repeat(64),
    pubkey: OTHER,
    created_at: 290,
    tags: [
      ['d', 'edm-full'], ['title', 'Night Pulse'], ['artist', 'DJ B'],
      ['url', 'https://stream.wavlake.com/edm-full'], ['duration', '210'],
      ['access_mode', 'free'], ['t', 'dance/edm'], ['t', 'electronic'],
    ],
  });
  const paywallRock = sampleTrackEvent({
    id: '5'.repeat(64),
    pubkey: OTHER,
    created_at: 330,
    tags: [
      ['d', 'rock-paid'], ['title', 'Paid Cut'], ['artist', 'Band C'],
      ['url', 'https://stream.wavlake.com/rock-paid?preview=true'], ['duration', '200'],
      ['access_mode', 'paywall'], ['t', 'rock'],
    ],
  });
  for (const ev of [rockFull, rockShort, noDurSpam, edmFull, paywallRock]) assert.equal(dir.accept(ev), true);

  // Genre + freeOnly + minDuration filtering (missing duration excluded when minDuration > 0).
  assert.deepEqual(
    dir.listTracks({ freeOnly: true, genre: 'ROCK', minDuration: 60 }).map((t) => t.title),
    ['Full Rock'],
  );
  assert.deepEqual(
    dir.listTracks({ freeOnly: true, genre: 'rock', minDuration: 0 }).map((t) => t.title),
    ['Bot Clip', 'Quick Riff', 'Full Rock'],
  );
  assert.deepEqual(
    dir.listTracks({ freeOnly: true, minDuration: 60 }).map((t) => t.title),
    ['Full Rock', 'Night Pulse'],
  );

  // Genre aggregation + formatting.
  assert.equal(SidecarMusic.formatGenreLabel('hip-hop/rap'), 'Hip-Hop / Rap');
  assert.equal(SidecarMusic.formatGenreLabel('dance/edm'), 'Dance / EDM');
  assert.equal(SidecarMusic.formatGenreLabel('lofi'), 'Lo-Fi');
  assert.equal(SidecarMusic.formatGenreLabel('r&b/soul'), 'R&B / Soul');
  const genres = dir.genres({ freeOnly: true, minDuration: 60 });
  assert.deepEqual(genres.map((g) => g.value), ['dance/edm', 'electronic', 'indie rock', 'rock']);

  // releaseTracks filters out paywall previews & short tracks while tracking missing keys.
  const rel = {
    id: '6'.repeat(64),
    pubkey: ARTIST,
    kind: 34139,
    created_at: 400,
    content: '',
    tags: [
      ['d', 'mix-1'], ['title', 'Mix'],
      ['a', `36787:${ARTIST}:rock-full`],
      ['a', `36787:${ARTIST}:rock-short`],
      ['a', `36787:${OTHER}:rock-paid`],
      ['a', `36787:${ARTIST}:not-loaded`],
    ],
  };
  assert.equal(dir.accept(rel), true);
  const relRes = dir.releaseTracks(`34139:${ARTIST}:mix-1`, { freeOnly: true, minDuration: 60 });
  assert.deepEqual(relRes.tracks.map((t) => t.title), ['Full Rock']);
  assert.deepEqual(relRes.missing, [`36787:${ARTIST}:not-loaded`]);

  // shuffleTracks excludes paywall tracks, respects excludeKeys, and spreads consecutive artists.
  const a1 = { key: 'k1', artist: 'Alpha', url: 'https://a/1.mp3', isPreview: false };
  const a2 = { key: 'k2', artist: 'Alpha', url: 'https://a/2.mp3', isPreview: false };
  const b1 = { key: 'k3', artist: 'Beta', url: 'https://a/3.mp3', isPreview: false };
  const paid = { key: 'k4', artist: 'Gamma', url: 'https://a/4.mp3', isPreview: true };
  const shuffled = SidecarMusic.shuffleTracks([a1, a2, b1, paid], { rng: () => 0.99 });
  assert.equal(shuffled.length, 3);
  assert.equal(shuffled.some((t) => t.isPreview), false);
  assert.notEqual(shuffled[0].artist, shuffled[1].artist, 'consecutive same-artist tracks are separated when alternatives exist');
  const unseen = SidecarMusic.shuffleTracks([a1, a2, b1], { excludeKeys: new Set(['k1', 'k2']), rng: () => 0.5 });
  assert.deepEqual(unseen.map((t) => t.key), ['k3']);
  const recycled = SidecarMusic.shuffleTracks([a1, b1], { excludeKeys: new Set(['k1', 'k3']), rng: () => 0.5 });
  assert.equal(recycled.length, 2, 'falls back to full pool once all tracks have been played');
});

test('streams.js, sidepanel.html, and streams.css wire clean Wavlake catalog, Jukebox, genre/length filters, and visibility fixes', () => {
  const source = fs.readFileSync(path.join(ROOT, 'streams.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'streams.css'), 'utf8');

  assert.equal(source.includes('track.audioUrl'), false, 'parseTrack exposes track.url / track.audio, not track.audioUrl');
  assert.equal(source.includes('trackRefs'), false, 'parseRelease exposes trackKeys, not trackRefs');
  assert.match(source, /musicModel\.releaseTracks\(currentRelease,\s*\{\s*freeOnly:\s*true,\s*minDuration:\s*musicMinDuration\s*\}\)/);
  assert.match(source, /if \(track\.isPreview\)/, 'v1 playMusic must exclude preview tracks');
  assert.match(source, /WAVLAKE_RELAY/, 'catalog discovery queries the curated Wavlake relay');
  assert.match(source, /function loadMusicGenre\(/);
  assert.match(source, /function startJukebox\(/);
  assert.match(source, /window\.addEventListener\('sidecar-music-seek'/);

  assert.match(html, /id="stream-music-jukebox"/);
  assert.match(css, /#stream-dock\.stream-music \.stream-pilot\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /\.stream-directory-actions #stream-more-toggle\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
});

test('favorite track helpers normalize, deduplicate, filter, and reject previews or bad URLs', () => {
  const full = SidecarMusic.parseTrack(sampleTrackEvent({
    tags: [
      ['d', 'fav-1'],
      ['title', 'Midnight Drive'],
      ['artist', 'Synth Artist'],
      ['album', 'Neon Nights'],
      ['url', 'https://stream.wavlake.com/fav-1.mp3'],
      ['image', 'https://cdn.wavlake.com/art.jpg'],
      ['duration', '215'],
      ['access_mode', 'free'],
      ['t', 'electronic'],
      ['t', 'music'],
    ],
  }));
  const second = SidecarMusic.parseTrack(sampleTrackEvent({
    id: 'b'.repeat(64),
    pubkey: OTHER,
    tags: [
      ['d', 'fav-2'],
      ['title', 'Acoustic Morning'],
      ['artist', 'Folk Duo'],
      ['url', 'https://cdn.example.org/morning.mp3'],
      ['duration', '180'],
      ['t', 'folk'],
    ],
  }));
  const preview = SidecarMusic.parseTrack(sampleTrackEvent({
    id: 'c'.repeat(64),
    tags: [
      ['d', 'fav-paid'],
      ['title', 'Paywalled Track'],
      ['url', 'https://stream.wavlake.com/paid.mp3'],
      ['access_mode', 'paywall'],
    ],
  }));

  assert.equal(SidecarMusic.FAVORITES_STORAGE_KEY, 'sidecar_music_favorites');
  assert.equal(SidecarMusic.normalizeFavoriteTrack(preview), null);
  assert.equal(SidecarMusic.normalizeFavoriteTrack({ key: `30311:${ARTIST}:live`, url: 'https://example.com/a.m3u8' }), null);
  assert.equal(SidecarMusic.normalizeFavoriteTrack({ key: full.key, url: 'http://insecure.example/a.mp3' }), null);

  let list = [];
  list = SidecarMusic.upsertFavoriteTrack(list, full, { now: 1000 });
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'Midnight Drive');
  assert.equal(list[0].artist, 'Synth Artist');
  assert.equal(list[0].album, 'Neon Nights');
  assert.equal(list[0].duration, 215);
  assert.equal(list[0].wavlakeHosted, true);
  assert.ok(list[0].relays.includes(SidecarMusic.WAVLAKE_RELAY));
  assert.deepEqual(list[0].categories, ['electronic']);
  assert.equal(SidecarMusic.isFavoriteTrack(list, full), true);
  assert.equal(SidecarMusic.isFavoriteTrack(list, second), false);

  // Upserting second puts newest first; re-upserting first moves it to front without duplicating.
  list = SidecarMusic.upsertFavoriteTrack(list, second, { now: 2000 });
  assert.deepEqual(list.map((t) => t.key), [second.key, full.key]);
  list = SidecarMusic.upsertFavoriteTrack(list, full, { now: 3000 });
  assert.deepEqual(list.map((t) => t.key), [full.key, second.key]);

  // Previews are ignored by upsert.
  list = SidecarMusic.upsertFavoriteTrack(list, preview, { now: 4000 });
  assert.equal(list.length, 2);

  // Filtering matches title, artist, album, and genre tags.
  assert.deepEqual(SidecarMusic.filterFavoriteTracks(list, 'neon').map((t) => t.key), [full.key]);
  assert.deepEqual(SidecarMusic.filterFavoriteTracks(list, 'folk').map((t) => t.key), [second.key]);
  assert.deepEqual(SidecarMusic.filterFavoriteTracks(list, 'midnight').map((t) => t.key), [full.key]);
  assert.equal(SidecarMusic.filterFavoriteTracks(list, 'nonexistent').length, 0);

  // Removing by object or key string works cleanly.
  list = SidecarMusic.removeFavoriteTrack(list, full);
  assert.deepEqual(list.map((t) => t.key), [second.key]);
  list = SidecarMusic.removeFavoriteTrack(list, second.key);
  assert.equal(list.length, 0);
});

test('Favorites list for songs and stations is wired in sidepanel.html, streams.js, and streams.css', () => {
  const html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'streams.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'streams.css'), 'utf8');

  assert.ok(html.includes('id="stream-music-favorite"'));
  assert.ok(html.includes('id="stream-favorites-toggle"'));
  assert.doesNotMatch(js, /\['favorites', t\('Favorites'\)\]/);
  assert.match(js, /function syncDirectorySaveButtons\(/);
  assert.match(js, /function paintMusicFavorites\(/);
  assert.match(js, /function syncMusicFavoriteBtn\(/);
  assert.match(js, /function saveFavoriteTracks\(/);
  assert.ok(js.includes('musicCore.FAVORITES_STORAGE_KEY'));
  assert.ok(css.includes('#stream-favorites-toggle'));
  assert.ok(css.includes('.stream-music-favorite'));
  assert.ok(css.includes('.stream-favorites-section-head'));
  assert.ok(css.includes('.stream-favorites-action'));
  assert.ok(css.includes('.stream-host-avatar:has(> img:not([hidden]))::before'));
  assert.ok(css.includes('#stream-dock.stream-radio .stream-host-avatar:has(> #stream-host-image:not([hidden]))'));
});

test('encodeFavoritesBackup / decodeFavoritesBackup and merge helpers round-trip songs and stations safely', () => {
  const SidecarRadio = require('../radio-core');
  const songA = SidecarMusic.normalizeFavoriteTrack({
    key: `36787:${ARTIST}:fav-a`,
    title: 'Midnight Signal',
    artist: 'Nocturne',
    album: 'Night Bus',
    url: 'https://embed.wavlake.com/v1/tracks/fav-a.mp3',
    image: 'https://cdn.wavlake.com/art/fav-a.jpg',
    duration: 204,
    categories: ['Jazz', 'Electronic'],
    wavlakeHosted: true,
    savedAt: 1000,
  });
  const songB = SidecarMusic.normalizeFavoriteTrack({
    key: `36787:${OTHER}:fav-b`,
    title: 'Dawn Choir',
    artist: 'Aurora',
    url: 'https://cdn.example.com/audio/fav-b.mp3',
    duration: 180,
    savedAt: 2000,
  });
  const stationA = SidecarRadio.normalizeSavedStation({
    name: '90.7 WFUV',
    url: 'https://wfuv.org/stream.aac',
    homepage: 'https://wfuv.org',
    image: 'https://wfuv.org/logo.png',
    codec: 'AAC+',
    bitrate: 64,
    country: 'US',
    tags: ['adult album alternative'],
    savedAt: 1500,
  });

  const encoded = SidecarMusic.encodeFavoritesBackup(
    { songs: [songA, songB], stations: [stationA] },
    { normalizeStation: SidecarRadio.normalizeSavedStation },
  );
  const decoded = SidecarMusic.decodeFavoritesBackup(encoded, {
    normalizeStation: SidecarRadio.normalizeSavedStation,
  });
  assert.equal(decoded.songs.length, 2);
  assert.deepEqual(decoded.songs.map((s) => s.key), [songB.key, songA.key]);
  assert.equal(decoded.stations.length, 1);
  assert.equal(decoded.stations[0].name, '90.7 WFUV');
  assert.equal(decoded.stations[0].url, 'https://wfuv.org/stream.aac');

  // Merging deduplicates by key / station overlap and keeps newer savedAt.
  const songAUpdated = { ...songA, title: 'Midnight Signal (Remaster)', savedAt: 3000 };
  const mergedSongs = SidecarMusic.mergeFavoriteTracks([songA], [songAUpdated, songB]);
  assert.deepEqual(mergedSongs.map((s) => s.key), [songA.key, songB.key]);
  assert.equal(mergedSongs[0].title, 'Midnight Signal (Remaster)');

  const mergedStations = SidecarRadio.mergeStations(
    [stationA],
    [{ ...stationA, bitrate: 128, savedAt: 2500 }, { name: 'KEXP', url: 'https://kexp.org/live.mp3', savedAt: 500 }],
  );
  assert.equal(mergedStations.length, 2);
  assert.equal(mergedStations[0].bitrate, 128);
  assert.equal(mergedStations[1].name, 'KEXP');

  // Fail closed on corrupt / oversized / invalid entries.
  assert.throws(() => SidecarMusic.decodeFavoritesBackup(JSON.stringify({ version: 2, songs: [], stations: [] })));
  assert.throws(() => SidecarMusic.decodeFavoritesBackup(JSON.stringify({ version: 1, songs: [{ key: 'bad' }], stations: [] })));
  assert.throws(() => SidecarMusic.decodeFavoritesBackup(
    JSON.stringify({ version: 1, songs: [], stations: [{ name: 'Bad', url: 'javascript:alert(1)' }] }),
    { normalizeStation: SidecarRadio.normalizeSavedStation },
  ));
  assert.throws(() => SidecarMusic.decodeFavoritesBackup('x'.repeat(SidecarMusic.FAVORITES_BACKUP_MAX_PLAINTEXT + 1)));
});

test('SidecarAudioFavorites uses NIP-44 self-encryption on kind 30078 d=sidecar:audio-favorites and fails closed', async () => {
  const SidecarRadio = require('../radio-core');
  const source = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
  const start = source.indexOf('  window.SidecarAudioFavorites =');
  const end = source.indexOf("  window.addEventListener('sidecar-stream-zap'", start);
  assert.ok(start > 0 && end > start, 'SidecarAudioFavorites block present in sidepanel.js');
  const code = source.slice(start, end);

  const sk = NT.generateSecretKey();
  const pk = NT.getPublicKey(sk);
  const convKey = NT.nip44.v2.utils.getConversationKey(sk, pk);
  let activePubkey = pk;
  const published = [];
  let remoteEvent = null;

  const ctx = {
    window: {
      SidecarMusic,
      SidecarRadio,
      SidecarStreamChatAccount: { identity: () => (activePubkey ? { pubkey: activePubkey, name: 'alice' } : null) },
    },
    NT,
    Math,
    Date,
    Error,
    postRelays: async () => ['wss://relay.example'],
    backupReadRelays: async () => ['wss://relay.example'],
    publishToRelays: async (targets, event) => { published.push({ targets, event }); remoteEvent = event; },
    poolGet: async () => remoteEvent,
    call: async (req) => {
      if (req.type === 'SIDECAR_OWNER_ENCRYPT') {
        assert.equal(req.nip, 44);
        assert.equal(req.peer, pk);
        return NT.nip44.v2.encrypt(req.plaintext, convKey);
      }
      if (req.type === 'SIDECAR_OWNER_DECRYPT') {
        assert.equal(req.nip, 44);
        assert.equal(req.peer, pk);
        return NT.nip44.v2.decrypt(req.ciphertext, convKey);
      }
      if (req.type === 'SIDECAR_OWNER_SIGN') {
        return NT.finalizeEvent(JSON.parse(JSON.stringify(req.event)), sk);
      }
      throw new Error('Unexpected call ' + req.type);
    },
  };
  vm.runInNewContext(code, ctx);
  const bridge = ctx.window.SidecarAudioFavorites;

  const song = SidecarMusic.normalizeFavoriteTrack({
    key: `36787:${ARTIST}:priv-1`,
    title: 'Secret Track',
    url: 'https://embed.wavlake.com/v1/tracks/priv-1.mp3',
    savedAt: 4200,
  });
  const station = SidecarRadio.normalizeSavedStation({
    name: 'WFUV',
    url: 'https://wfuv.org/stream.aac',
    savedAt: 4300,
  });

  await bridge.save({ songs: [song], stations: [station] }, pk);
  assert.equal(published.length, 1);
  const ev = published[0].event;
  assert.equal(ev.kind, 30078);
  assert.deepEqual(ev.tags, [['d', 'sidecar:audio-favorites'], ['encryption', 'nip44']]);
  assert.ok(!ev.content.includes('Secret Track'), 'ciphertext must not expose track title');
  assert.ok(!ev.content.includes('WFUV'), 'ciphertext must not expose station name');

  const restored = await bridge.restore(pk);
  assert.equal(restored.songs.length, 1);
  assert.equal(restored.songs[0].key, song.key);
  assert.equal(restored.stations.length, 1);
  assert.equal(restored.stations[0].name, 'WFUV');

  // Reject wrong d-tag or missing encryption tag.
  remoteEvent = NT.finalizeEvent({
    kind: 30078,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['d', 'sidecar:stream-bookmarks'], ['encryption', 'nip44']],
    content: ev.content,
  }, sk);
  await assert.rejects(() => bridge.restore(pk), /Invalid favorites backup/);

  // Reject mid-flight account switch.
  remoteEvent = ev;
  activePubkey = OTHER;
  await assert.rejects(() => bridge.restore(pk), /Account changed/);
});

test('genre prefs: stored values are cleaned, and recent sets are distinct, newest first, capped', () => {
  const p = SidecarMusic.normalizeGenrePrefs({ genres: ['Rock', 'rock', ' folk ', 5, ''], minDuration: 45, recent: [['a', 'b'], ['b', 'a'], ['c'], 'x', ['d', 'e']] });
  assert.deepEqual(p.genres, ['rock', 'folk']);
  assert.equal(p.minDuration, 60, 'a length the menu does not offer falls back to 1m+');
  assert.deepEqual(p.recent, [['a', 'b'], ['d', 'e']]);
  assert.deepEqual(SidecarMusic.normalizeGenrePrefs('junk'), { genres: [], minDuration: 60, recent: [] });
  assert.equal(SidecarMusic.normalizeGenrePrefs({ minDuration: 0 }).minDuration, 0);
  let recent = [];
  for (const set of [['a', 'b'], ['c', 'd'], ['e', 'f'], ['g', 'h'], ['i', 'j']]) recent = SidecarMusic.recordGenreSet(recent, set);
  assert.deepEqual(recent, [['i', 'j'], ['g', 'h'], ['e', 'f'], ['c', 'd']]);
  assert.deepEqual(SidecarMusic.recordGenreSet(recent, ['F', 'e']), [['f', 'e'], ['i', 'j'], ['g', 'h'], ['c', 'd']], 'a set in another order moves to the front');
  assert.deepEqual(SidecarMusic.recordGenreSet(recent, ['solo']), recent, 'one genre is not a set');
});
