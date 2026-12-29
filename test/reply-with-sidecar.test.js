'use strict';

// REPLY WITH SIDECAR. A post found in a client's link or address is opened in the panel's
// composer as a reply, written as the account in use there. These run the pieces lifted
// from the source: the link reader against the real nostr-tools, the fetch by address
// against a stub, and the right-click handler against a stub browser.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const core = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const bg = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');

vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'nostr-tools.js'), 'utf8'), { filename: 'nostr-tools.js' });
const NT = globalThis.NostrTools;

function lift(decl, src) {
  const at = src.indexOf(decl);
  assert.ok(at !== -1, 'no ' + decl);
  const open = src.indexOf('{', src.indexOf(')', at));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('unbalanced ' + decl);
}

const ID = 'ab'.repeat(32);
const AUTHOR = 'cd'.repeat(32);

function coreApi() {
  const ctx = { NT, String, Number, Object, Set, Promise, setTimeout };
  vm.createContext(ctx);
  vm.runInContext([
    lift('function findPostRef(text, NT)', core),
    lift('async function fetchEventRef(ref, via)', core),
    lift('function shelvedQuoteOf(all, pubkey, quote)', core),
    'globalThis.api = { findPostRef, fetchEventRef, shelvedQuoteOf };',
  ].join('\n'), ctx);
  return ctx.api;
}
const plain = (x) => JSON.parse(JSON.stringify(x));

test('a post is read from any client’s address, by note, nevent or naddr, and a profile is not a post', () => {
  const { findPostRef } = coreApi();
  const note = NT.nip19.noteEncode(ID);
  const nevent = NT.nip19.neventEncode({ id: ID, relays: ['wss://hint.example'], author: AUTHOR });
  const naddr = NT.nip19.naddrEncode({ kind: 30023, pubkey: AUTHOR, identifier: 'apple-pie', relays: ['wss://r.example'] });
  const byId = { id: ID, relays: [], author: null };
  assert.deepEqual(plain(findPostRef(`https://primal.net/e/${note}`, NT)), byId);
  assert.deepEqual(plain(findPostRef(`https://jumble.social/notes/${nevent}`, NT)), { id: ID, relays: ['wss://hint.example'], author: AUTHOR });
  assert.deepEqual(plain(findPostRef(`https://njump.me/${nevent}?ref=x#top`, NT)), { id: ID, relays: ['wss://hint.example'], author: AUTHOR });
  assert.deepEqual(plain(findPostRef(`nostr:${note}`, NT)), byId);
  assert.deepEqual(plain(findPostRef(`https://zap.cooking/recipe/${naddr}`, NT)), {
    address: { kind: 30023, pubkey: AUTHOR, identifier: 'apple-pie' }, relays: ['wss://r.example'], author: AUTHOR,
  });
  // Something that only looks like one is passed over for the real one after it.
  assert.deepEqual(plain(findPostRef(`https://example.com/keynote1abc/${note}`, NT)), byId);
  assert.equal(findPostRef(`https://jumble.social/users/${NT.nip19.npubEncode(AUTHOR)}`, NT), null);
  assert.equal(findPostRef('https://example.com/about', NT), null);
  assert.equal(findPostRef('', NT), null);
});

test('a post by address is asked for by kind, author and d tag, and only that one is taken', async () => {
  const { fetchEventRef } = coreApi();
  const ref = { address: { kind: 30023, pubkey: AUTHOR, identifier: 'apple-pie' }, relays: ['wss://hint.example'], author: AUTHOR };
  let asked = [];
  const via = (ev, older) => ({
    ownRelays: () => ['wss://own.example'],
    outboxOf: async () => ['wss://outbox.example'],
    get: async (relays, filter) => { asked.push({ relays, filter }); return relays.includes('wss://outbox.example') && older ? older : ev; },
  });
  const pie = { id: ID, kind: 30023, pubkey: AUTHOR, created_at: 200, tags: [['d', 'apple-pie']], content: '' };
  assert.equal(await fetchEventRef(ref, via(pie)), pie);
  assert.deepEqual(plain(asked[0].filter), { kinds: [30023], authors: [AUTHOR], '#d': ['apple-pie'] });
  assert.deepEqual(plain(asked.map((q) => q.relays)), [['wss://hint.example', 'wss://own.example'], ['wss://outbox.example']]);
  // Both are waited for, and the newer version wins whichever relay had it.
  asked = [];
  assert.equal(await fetchEventRef(ref, via(pie, { ...pie, created_at: 100 })), pie, 'an older version won');
  asked = [];
  const newer = { ...pie, id: 'ef'.repeat(32), created_at: 300 };
  assert.equal(await fetchEventRef(ref, via(pie, newer)), newer, 'the author’s newer version lost');
  assert.equal(await fetchEventRef(ref, via({ ...pie, tags: [['d', 'cherry-pie']] })), null, 'another d tag was taken');
  assert.equal(await fetchEventRef(ref, via({ ...pie, pubkey: 'ee'.repeat(32) })), null, 'another author was taken');
});

function menuWorld({ panelOpen = false } = {}) {
  const w = { opened: [], stored: null, posted: [] };
  const ctx = {
    replyModePref: 'panel', // background.js keeps it at module level; 'panel' is the path these tests take
    chrome: {
      sidePanel: { open: (o) => { w.opened.push(o); return Promise.resolve(); } },
      storage: { session: { set: async (o) => { w.stored = o; } } },
    },
    panelPort: panelOpen ? { postMessage: (m) => w.posted.push(m) } : null,
    String, Date, Promise,
  };
  vm.createContext(ctx);
  vm.runInContext(lift('function startReply(info, tab)', bg) + '\nglobalThis.startReply = startReply;', ctx);
  w.startReply = ctx.startReply;
  return w;
}

test('the right-click opens the panel in the click itself, and leaves the link for it with its window', async () => {
  const w = menuWorld();
  w.startReply({ menuItemId: 'sidecar-reply-link', linkUrl: 'https://jumble.social/notes/nevent1x', pageUrl: 'https://jumble.social/' }, { id: 7, windowId: 3 });
  assert.deepEqual(plain(w.opened), [{ tabId: 7 }], 'the panel was not opened before anything was awaited');
  await new Promise((r) => setImmediate(r));
  const req = w.stored.sidecar_reply_request;
  assert.equal(req.text, 'https://jumble.social/notes/nevent1x');
  assert.equal(req.windowId, 3);
  assert.ok(Date.now() - req.at < 5000);
  assert.deepEqual(w.posted, [], 'no panel was open to tell');
});

test('an open panel is told at once', async () => {
  const w = menuWorld({ panelOpen: true });
  w.startReply({ menuItemId: 'sidecar-reply-link', linkUrl: 'https://primal.net/e/note1y' }, { id: 9, windowId: 4 });
  await new Promise((r) => setImmediate(r));
  assert.equal(w.stored.sidecar_reply_request.text, 'https://primal.net/e/note1y');
  assert.deepEqual(plain(w.posted), [{ type: 'SIDECAR_REPLY_REQUEST' }]);
});

test('the menu offers link replies across the web and page replies strictly scoped to Nostr client hosts', () => {
  assert.match(bg, /id: 'sidecar-reply-link', title: t\('Reply with Sidecar'\), contexts: \['link'\], targetUrlPatterns: REPLY_URL_PATTERNS/);
  assert.match(bg, /id: 'sidecar-reply-page',[\s\S]*?contexts: \['page', 'link', 'image', 'video', 'selection'\],[\s\S]*?documentUrlPatterns: patterns/);
  // hostToMatchPattern strips ports (required by Chrome/Firefox match patterns) and rejects invalid hosts
  const ctx = { String };
  vm.createContext(ctx);
  vm.runInContext(lift('function hostToMatchPattern(raw)', bg) + '\nglobalThis.h2p = hostToMatchPattern;', ctx);
  assert.equal(ctx.h2p('primal.net'), '*://primal.net/*');
  assert.equal(ctx.h2p('127.0.0.1:8080'), '*://127.0.0.1/*');
  assert.equal(ctx.h2p('*.iris.to'), '*://*.iris.to/*');
  assert.equal(ctx.h2p('bad host/path'), null);
});

test('Quote with Sidecar sits right under Reply, and its request says it is a quote', async () => {
  for (const at of ['link', 'page']) {
    const reply = bg.indexOf(`id: 'sidecar-reply-${at}',`);
    const next = bg.slice(reply + 10).match(/id: 'sidecar-(?!reply)[a-z]+-(?:link|page)'/);
    assert.equal(next && next[0], `id: 'sidecar-quote-${at}'`, 'something else follows Reply');
  }
  const ask = async (menuItemId) => {
    const w = menuWorld();
    w.startReply({ menuItemId, linkUrl: 'https://jumble.social/notes/nevent1x' }, { id: 7, windowId: 3 });
    await new Promise((r) => setImmediate(r));
    return w.stored.sidecar_reply_request;
  };
  assert.equal((await ask('sidecar-quote-link')).quote, true);
  assert.equal((await ask('sidecar-quote-page')).quote, true);
  assert.equal((await ask('sidecar-quote-page')).fromPage, true);
  assert.equal((await ask('sidecar-reply-link')).quote, false);
});

test('a quote over the page finds its own unfinished draft, and no other', () => {
  const { shelvedQuoteOf } = coreApi();
  const q = 'nostr:nevent1aaa';
  const all = {
    me: { text: 'the note in progress', media: [{ quote: q }] },
    'me|n:100': { text: 'older', media: [{ quote: q }] },
    'me|n:200': { text: 'newer', media: [{ url: 'https://a/b.png' }, { quote: q }] },
    'me|n:300': { text: 'another post', media: [{ quote: 'nostr:nevent1bbb' }] },
    'you|n:400': { text: 'another account', media: [{ quote: q }] },
  };
  assert.equal(shelvedQuoteOf(all, 'me', q), '200');
  assert.equal(shelvedQuoteOf(all, 'me', 'nostr:nevent1ccc'), null);
  assert.equal(shelvedQuoteOf(null, 'me', q), null);
});

test('page right-clicks resolve via the tab and never fall back to pageUrl when nothing is under the cursor', async () => {
  const runWithTab = (tabResult) => {
    const w = { opened: [], stored: null, posted: [] };
    const ctx = {
    replyModePref: 'panel', // background.js keeps it at module level; 'panel' is the path these tests take
      chrome: {
        sidePanel: { open: (o) => { w.opened.push(o); return Promise.resolve(); } },
        tabs: { sendMessage: (_id, _msg, cb) => cb({ ok: true, result: tabResult }) },
        storage: { session: { set: async (o) => { w.stored = o; } } },
        runtime: { lastError: null },
      },
      panelPort: { postMessage: (m) => w.posted.push(m) },
      String, Date, Promise, setTimeout, clearTimeout,
    };
    vm.createContext(ctx);
    vm.runInContext(lift('function startReply(info, tab)', bg) + '\n' + lift('function sendTabTopMessage(tabId, msg, cb)', bg) + '\nglobalThis.startReply = startReply;', ctx);
    return { w, startReply: ctx.startReply };
  };
  // Resolved feed card -> hands over exact event & id
  const hit = runWithTab({ id: ID, event: { id: ID, kind: 1 } });
  hit.startReply({ menuItemId: 'sidecar-reply-page', pageUrl: 'https://jumble.social/notes/nevent1wrong' }, { id: 5, windowId: 2 });
  assert.deepEqual(plain(hit.w.opened), [{ tabId: 5 }], 'panel opened synchronously before awaiting tab');
  await new Promise((r) => setImmediate(r));
  assert.equal(hit.w.stored.sidecar_reply_request.text, ID);
  assert.equal(hit.w.stored.sidecar_reply_request.event.id, ID);
  assert.equal(hit.w.stored.sidecar_reply_request.fromPage, true);

  // Unresolved chrome/header click -> empty text, NEVER pageUrl!
  const miss = runWithTab(null);
  miss.startReply({ menuItemId: 'sidecar-reply-page', pageUrl: 'https://jumble.social/notes/nevent1wrong' }, { id: 6, windowId: 2 });
  await new Promise((r) => setImmediate(r));
  assert.equal(miss.w.stored.sidecar_reply_request.text, '');
  assert.equal(miss.w.stored.sidecar_reply_request.event, null);
  assert.equal(miss.w.stored.sidecar_reply_request.fromPage, true);
});


// Reply and Quote come and go together.
const linkItems = (visible) => ['sidecar-reply-link', 'sidecar-quote-link'].map((id) => ({ id, props: { visible } }));

test('duplicate Reply with Sidecar entries are prevented on linked cards in both Firefox (onShown) and Chrome (active-tab host)', async () => {
  // 1. Firefox: contextMenus.onShown hides sidecar-reply-link whenever sidecar-reply-page is also shown
  let onShownCb = null;
  let onHiddenCb = null;
  const ffUpdates = [];
  let ffRefreshes = 0;
  const ffMenus = {
    onShown: { addListener: (cb) => { onShownCb = cb; } },
    onHidden: { addListener: (cb) => { onHiddenCb = cb; } },
    update: (id, props) => { ffUpdates.push({ id, props }); return Promise.resolve(); },
    refresh: () => { ffRefreshes++; return Promise.resolve(); },
  };
  const ffCtx = {
    replyModePref: 'panel', // background.js keeps it at module level; 'panel' is the path these tests take
    browser: { contextMenus: ffMenus },
    chrome: { contextMenus: ffMenus, runtime: {} },
    Array, Promise,
  };
  vm.createContext(ffCtx);
  vm.runInContext([
    'const FIREFOX_MENUS = browser.contextMenus; let _replyLinkHiddenByOnShown = false;',
    lift('function installReplyMenuDedup()', bg),
    'installReplyMenuDedup();',
  ].join('\n'), ffCtx);
  assert.equal(typeof onShownCb, 'function', 'Firefox onShown listener not installed');
  // zap.stream card (<a href="/naddr1..."><img></a>) activates both link and image -> both items in menuIds
  onShownCb({ menuIds: ['sidecar-pay-qr', 'sidecar-reply-link', 'sidecar-reply-page'] });
  assert.deepEqual(plain(ffUpdates), [...linkItems(false)]);
  assert.equal(ffRefreshes, 1);
  // Closing the menu restores sidecar-reply-link for non-Nostr sites
  onHiddenCb();
  assert.deepEqual(plain(ffUpdates), [
    ...linkItems(false),
    ...linkItems(true),
  ]);
  // Non-Nostr site link only has sidecar-reply-link -> untouched
  onShownCb({ menuIds: ['sidecar-reply-link'] });
  assert.equal(ffUpdates.length, 4);
  assert.equal(ffRefreshes, 1);

  // 2. Chrome (no onShown): hides sidecar-reply-link on Nostr client tabs, restores on non-Nostr tabs
  const chUpdates = [];
  const chCtx = {
    replyModePref: 'panel', // background.js keeps it at module level; 'panel' is the path these tests take
    chrome: {
      contextMenus: { update: (id, props, cb) => { chUpdates.push({ id, props }); if (cb) cb(); } },
      runtime: { lastError: null },
    },
    URL, String, Promise,
    replyPagePatterns: async () => ['*://zap.stream/*', '*://*.flotilla.social/*', '*://primal.net/*'],
  };
  vm.createContext(chCtx);
  vm.runInContext([
    'const FIREFOX_MENUS = null; let _replyLinkMenuVisible = null;',
    lift('function urlMatchesReplyPatterns(url, patterns)', bg),
    lift('function syncReplyLinkMenuForUrl(url, patternsPromise)', bg),
    'globalThis.matchUrl = urlMatchesReplyPatterns; globalThis.sync = syncReplyLinkMenuForUrl;',
  ].join('\n'), chCtx);
  assert.equal(chCtx.matchUrl('https://zap.stream/', ['*://zap.stream/*']), true);
  assert.equal(chCtx.matchUrl('https://group.flotilla.social/spaces', ['*://*.flotilla.social/*']), true);
  assert.equal(chCtx.matchUrl('https://flotilla.social/', ['*://*.flotilla.social/*']), true);
  assert.equal(chCtx.matchUrl('https://github.com/org/repo', ['*://zap.stream/*']), false);

  chCtx.sync('https://zap.stream/');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(plain(chUpdates), [...linkItems(false)]);
  // Same visibility state is a no-op
  chCtx.sync('https://primal.net/home');
  await new Promise((r) => setImmediate(r));
  assert.equal(chUpdates.length, 2);
  // Switching to a non-Nostr tab restores link replies across the web
  chCtx.sync('https://news.ycombinator.com/');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(plain(chUpdates), [
    ...linkItems(false),
    ...linkItems(true),
  ]);
});

test('findPostRef decodes post-shaped 64-hex routes while refusing profile hexes and unrelated hashes', () => {
  const { findPostRef } = coreApi();
  const byId = { id: ID, relays: [], author: null };
  assert.deepEqual(plain(findPostRef('https://nostr-proto.org/thread/' + ID, NT)), byId);
  assert.deepEqual(plain(findPostRef('https://divine.video/video/' + ID + '?autoplay=1', NT)), byId);
  assert.deepEqual(plain(findPostRef('https://client.example/?note=' + ID, NT)), byId);
  assert.equal(findPostRef('https://primal.net/p/' + AUTHOR, NT), null, 'profile hex was taken as a post');
  assert.equal(findPostRef('https://github.com/org/repo/commit/' + ID, NT), null, 'git commit hash was taken as a post');
  assert.equal(findPostRef('https://mempool.space/tx/' + ID, NT), null, 'bitcoin txid was taken as a post');
});

test('verifyHandedEvent accepts valid Schnorr-signed events and rejects tampered or forged ones', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
  const v = new Function('NT', lift('function verifyHandedEvent(ev)', panel) + '\nreturn verifyHandedEvent;')(NT);
  const sk = Uint8Array.from('05'.repeat(32).match(/../g).map((h) => parseInt(h, 16)));
  const real = NT.finalizeEvent({ kind: 1, created_at: 1700000000, tags: [['t', 'sidecar']], content: 'real note' }, sk);
  const accepted = v(real);
  assert.ok(accepted && accepted.id === real.id && accepted.content === 'real note', 'valid event was rejected');
  assert.deepEqual(accepted.tags, [['t', 'sidecar']]);
  // Even when a caller spreads a pre-verified event (copying nostr-tools' cached
  // [Symbol(verified)] flag), tampering with content or sig must be caught.
  assert.equal(v({ ...real, content: 'tampered!' }), null, 'tampered content was accepted');
  assert.equal(v({ ...real, sig: '00'.repeat(64) }), null, 'forged signature was accepted');
  assert.equal(v({ ...real, tags: 'not-an-array' }), null, 'malformed tags were accepted');
  assert.equal(v(null), null);
});

test('only a post is answered: never a feed, a list, app data or a profile', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(panel.match(/  const NOT_POSTS = new Set\([^\n]*\n/)[0] + lift('function isReplyablePost(ev)', panel) + '\nglobalThis.ok = isReplyablePost;', ctx);
  for (const k of [1, 20, 1111, 9802, 30023, 30311, 34235]) assert.equal(ctx.ok({ kind: k }), true, 'kind ' + k + ' was refused');
  for (const k of [0, 3, 6, 7, 9735, 10000, 10002, 30000, 30003, 30078, 31890, 39089]) assert.equal(ctx.ok({ kind: k }), false, 'kind ' + k + ' was answered');
});

test('by id, the first relay that has it is the answer, not the slowest', async () => {
  const { fetchEventRef } = coreApi();
  const note = { id: ID, kind: 1, pubkey: AUTHOR, tags: [], content: 'hi' };
  const t0 = Date.now();
  const got = await fetchEventRef({ id: ID, relays: ['wss://hint.example'], author: AUTHOR }, {
    ownRelays: () => [],
    // The author's relay list takes its time; the hint already has the note.
    outboxOf: () => new Promise((r) => setTimeout(() => r(['wss://slow.example']), 3000)),
    get: async (relays) => (relays.includes('wss://hint.example') ? note : null),
  });
  assert.equal(got, note);
  assert.ok(Date.now() - t0 < 1000, 'it waited for the author’s relay list');
});

test('decodeNostrEventId decodes note1 and nevent1 to 64-hex and rejects non-event or invalid bech32', () => {
  const prov = fs.readFileSync(path.join(ROOT, 'nostr-provider.js'), 'utf8');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext([
    prov.match(/    const BECH32_ALPHABET = [^\n]*\n/)[0],
    prov.match(/    const BECH32_GEN = [^\n]*\n/)[0],
    lift('function decodeNostrEventId(bech)', prov),
    'globalThis.decode = decodeNostrEventId;',
  ].join('\n'), ctx);

  const note = NT.nip19.noteEncode(ID);
  const neventBare = NT.nip19.neventEncode({ id: ID });
  const neventFull = NT.nip19.neventEncode({ id: ID, relays: ['wss://relay.example', 'wss://two.example'], author: AUTHOR, kind: 1 });
  const naddr = NT.nip19.naddrEncode({ kind: 30023, pubkey: AUTHOR, identifier: 'hello' });
  const npub = NT.nip19.npubEncode(AUTHOR);

  assert.equal(ctx.decode(note), ID);
  assert.equal(ctx.decode(note.toUpperCase()), ID);
  assert.equal(ctx.decode(neventBare), ID);
  assert.equal(ctx.decode(neventFull), ID);
  assert.equal(ctx.decode(naddr), null, 'naddr must return null');
  assert.equal(ctx.decode(npub), null, 'npub must return null');
  // Flip one data character to corrupt the checksum
  const flipped = note.slice(0, -1) + (note.endsWith('q') ? 'p' : 'q');
  assert.equal(ctx.decode(flipped), null, 'corrupted checksum must be rejected');
  assert.equal(ctx.decode(''), null);
  assert.equal(ctx.decode('not-bech32'), null);
});

test('replyPagePatterns caches host patterns across tab switches and invalidates on refreshReplyPageMenu', async () => {
  const bg = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
  let storageReads = 0;
  let observedHosts = ['zap.stream'];
  const menuUpdates = [];
  const ctx = {
    replyModePref: 'panel', // background.js keeps it at module level; 'panel' is the path these tests take
    BUILTIN_REPLY_HOSTS: ['primal.net'],
    NOSTR_HOSTS_KEY: 'sidecar_nostr_hosts',
    FIREFOX_MENUS: null,
    sget: async () => {
      storageReads++;
      return { sidecar_settings: {}, sidecar_permissions: {}, sidecar_nostr_hosts: observedHosts.slice() };
    },
    chrome: {
      contextMenus: {
        update: (id, props, cb) => { menuUpdates.push({ id, props }); if (cb) cb(); },
      },
      runtime: { lastError: null },
    },
    syncReplyLinkMenuForActiveTab: () => {},
    URL, String, Promise, Set, Array, Object,
  };
  vm.createContext(ctx);
  vm.runInContext([
    lift('function hostToMatchPattern(raw)', bg),
    'let _replyPagePatternsCache = null;',
    lift('async function replyPagePatterns()', bg),
    lift('function urlMatchesReplyPatterns(url, patterns)', bg),
    'let _replyLinkMenuVisible = null;',
    lift('function syncReplyLinkMenuForUrl(url, patternsPromise)', bg),
    lift('function refreshReplyPageMenu()', bg),
    'globalThis.sync = syncReplyLinkMenuForUrl; globalThis.refresh = refreshReplyPageMenu;',
  ].join('\n'), ctx);

  // First call populates the cache from storage.
  ctx.sync('https://zap.stream/');
  await new Promise((r) => setImmediate(r));
  assert.equal(storageReads, 1);
  assert.deepEqual(plain(menuUpdates), linkItems(false));

  // Subsequent tab switches run synchronously from memory with zero extra storage reads.
  ctx.sync('https://news.ycombinator.com/');
  assert.equal(storageReads, 1, 'cached tab switch should not re-read storage');
  assert.equal(menuUpdates.length, 4, 'cached tab switch should update synchronously');
  assert.deepEqual(plain(menuUpdates.slice(2)), linkItems(true));

  // refreshReplyPageMenu invalidates the cache and picks up newly observed hosts.
  observedHosts = ['zap.stream', 'freshclient.example'];
  ctx.refresh();
  await new Promise((r) => setImmediate(r));
  assert.equal(storageReads, 2);
  ctx.sync('https://freshclient.example/home');
  assert.equal(storageReads, 2);
  assert.deepEqual(plain(menuUpdates.slice(-2)), linkItems(false));
});
