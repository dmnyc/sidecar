'use strict';

// DRAFTS ON RELAYS (NIP-37). A draft saved to relays is a kind 31234 whose content is the
// unsigned event Post would build, NIP-44 encrypted to the account's own key, sent to the
// private relays its kind 10013 lists. These run composer-core's codec and its relay
// controller for real, against nostr-tools' own NIP-44 and signatures standing in for the
// worker, and an in-memory relay standing in for the network.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { withI18n } = require('./helpers/i18n');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function loadCore() {
  const ctx = {
    console, setTimeout, clearTimeout, URL, TextEncoder, TextDecoder,
    navigator: { language: 'en' }, crypto: require('node:crypto').webcrypto,
    localStorage: { getItem: () => null, setItem: () => {} },
    document: { documentElement: { lang: 'en', setAttribute() {}, dir: '' }, querySelectorAll: () => [] },
    chrome: { runtime: { getURL: (p) => p } },
  };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('nostr-tools.js'), ctx);
  vm.runInContext(read('i18n.js'), ctx);
  vm.runInContext(read('longform-events.js'), ctx);
  vm.runInContext(read('composer-core.js'), ctx);
  return ctx;
}
const core = loadCore();
const SC = core.SidecarCore;
const NT = core.NostrTools;
const plain = (x) => JSON.parse(JSON.stringify(x)); // across the vm's realm
// And the other way: nostr-tools checks an event is a plain object of ITS realm.
const vmParse = vm.runInContext('JSON.parse', core);
const inRealm = (x) => vmParse(JSON.stringify(x));
const sign = (template) => NT.finalizeEvent(inRealm(template), SK);

const SK = NT.generateSecretKey();
const PK = NT.getPublicKey(SK);
const ALICE = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const NOTE = '1'.repeat(64);
const ROOT_ID = '2'.repeat(64);
const COMMENT = '3'.repeat(64);

// The worker's three owner messages, done the way the worker does them, plus the store.
function fakeWorld({ settings = {}, store = {}, accountRelays, known = null } = {}) {
  const relay = [];     // every event published, in order
  let gone = {};        // the drafts posted or deleted whose relay copy is not yet blanked
  let offline = false;  // every publish fails, as with the relays unreachable just then
  const published = []; // { relays, event }
  const calls = [];
  let answers = { answered: true, complete: true };
  const ck = NT.nip44.v2.utils.getConversationKey(SK, PK);
  const call = async (msg) => {
    calls.push(msg.type);
    switch (msg.type) {
      case 'SIDECAR_OWNER_ENCRYPT':
        assert.equal(msg.nip, 44); assert.equal(msg.peer, PK); assert.equal(msg.expectedPubkey, PK);
        return NT.nip44.v2.encrypt(msg.plaintext, ck);
      case 'SIDECAR_OWNER_DECRYPT':
        assert.equal(msg.nip, 44); assert.equal(msg.peer, PK);
        return NT.nip44.v2.decrypt(msg.ciphertext, ck);
      case 'SIDECAR_OWNER_SIGN':
        assert.equal(msg.expectedPubkey, PK);
        return sign(msg.event);
      case 'SIDECAR_GET_SETTINGS': return settings;
      case 'SIDECAR_GET_ACCOUNT_RELAYS':
        assert.equal(msg.pubkey, PK);
        return accountRelays || {
          'wss://write.example': { read: true, write: true },
          'wss://two.example': { read: true, write: true },
          'wss://read.example': { read: true, write: false },
        };
      case 'SIDECAR_SECRET_GET': return JSON.parse(JSON.stringify(store));
      case 'SIDECAR_SECRET_SET': store = JSON.parse(JSON.stringify(msg.value)); return true;
      default: throw new Error('unexpected ' + msg.type);
    }
  };
  const io = {
    call, NT,
    // As a relay answers: newest first, nothing after `until`, no more than `limit`.
    query: async (relays, filter) => ({
      events: answers.answered ? relay.filter((ev) => filter.kinds.includes(ev.kind)
        && (!filter.authors || filter.authors.includes(ev.pubkey))
        && (!filter['#a'] || ev.tags.some((tg) => tg[0] === 'a' && filter['#a'].includes(tg[1])))
        && (filter.until === undefined || ev.created_at <= filter.until))
        .sort((a, b) => b.created_at - a.created_at).slice(0, filter.limit || 1000) : [],
      ...answers,
    }),
    publish: async (relays, event) => { if (offline) throw new Error('offline'); published.push({ relays, event }); relay.push(event); return relays.length; },
    readRelays: async () => ['wss://write.example'],
    writeRelays: async () => ['wss://write.example'],
    warn: (m) => calls.push('warn:' + m),
    knownRelayList: async () => known,
    relayListChanged: (pk) => calls.push('changed:' + pk),
    goneStore: { get: async () => JSON.parse(JSON.stringify(gone)), set: async (g) => { gone = JSON.parse(JSON.stringify(g)); } },
  };
  return {
    io, relay, published, calls,
    get store() { return store; },
    get gone() { return gone; },
    setOffline: (v) => { offline = v; },
    setAnswers: (a) => { answers = a; },
    controller: SC.installRelayDrafts(io),
  };
}

const privateList = (urls) => sign({
  kind: 10013, created_at: 1000, tags: [],
  content: NT.nip44.v2.encrypt(JSON.stringify(urls.map((u) => ['relay', u])), NT.nip44.v2.utils.getConversationKey(SK, PK)),
});

// ---- the codec ----

test('a note marked sensitive keeps its content warning through a relay draft', () => {
  const draft = { text: 'Spoilers ahead', media: [], sensitive: true };
  const ev = plain(SC.draftToEvent(draft, { selfPubkey: PK, NT, now: 5 }));
  assert.deepEqual(ev.tags.filter((tg) => tg[0] === 'content-warning'), [['content-warning', '']], 'the draft went out without its NIP-36 tag');
  assert.deepEqual(plain(SC.draftFromEvent(ev, PK)), draft, 'the flag did not come back from the relay');
  // Another client's warning, with a reason, still reads as sensitive.
  const theirs = { ...ev, tags: [...ev.tags.filter((tg) => tg[0] !== 'content-warning'), ['content-warning', 'spoilers']] };
  assert.equal(SC.draftFromEvent(theirs, PK).sensitive, true);
  // Unmarked stays unmarked, and turning the flag on changes what the relay copy is compared by.
  assert.equal(SC.draftFromEvent(plain(SC.draftToEvent({ text: 'x', media: [] }, { selfPubkey: PK, NT, now: 5 })), PK).sensitive, undefined);
  assert.notEqual(SC.draftSum(draft), SC.draftSum({ ...draft, sensitive: false }), 'flagging a draft did not mark its relay copy changed');
  assert.equal(SC.draftSum({ text: 'a', media: [] }), SC.draftSum({ text: 'a', media: [], sensitive: false }), 'an unflagged draft must keep its old sum');
});

test('a plain note goes out and comes back the same', () => {
  const npub = NT.nip19.npubEncode(ALICE);
  const draft = { text: 'Hello nostr:' + npub, media: [] };
  const ev = SC.draftToEvent(draft, { selfPubkey: PK, NT, now: 5 });
  assert.equal(ev.kind, 1);
  assert.equal(ev.created_at, 5);
  assert.equal(ev.content, 'Hello nostr:' + npub);
  assert.deepEqual(plain(ev.tags), [['client', 'Sidecar'], ['p', ALICE]], 'the client tag and the mention, as Post writes them');
  assert.deepEqual(plain(SC.draftFromEvent(plain(ev), PK)), draft);
  // Settings' client-tag opt-out reaches the draft too.
  assert.deepEqual(plain(SC.draftToEvent(draft, { selfPubkey: PK, NT, now: 5, clientTag: false }).tags), [['p', ALICE]]);
});

test('hashtags become t tags in the draft, in the order Post writes them', () => {
  const npub = NT.nip19.npubEncode(ALICE);
  const draft = { text: 'Testing the #EditorLab with nostr:' + npub + ' #nostr', media: [{ url: 'https://img.example/a.jpg', isVideo: false, alt: 'a cat' }] };
  const ev = plain(SC.draftToEvent(draft, { selfPubkey: PK, NT, now: 5 }));
  assert.deepEqual(ev.tags.map((tg) => tg[0]), ['client', 'p', 't', 't', 'imeta']);
  assert.deepEqual(ev.tags.filter((tg) => tg[0] === 't'), [['t', 'editorlab'], ['t', 'nostr']]);
  // The tags come from the words, so the draft opens again exactly as written.
  assert.deepEqual(plain(SC.draftFromEvent(ev, PK)), draft);
});

test('a reply with pictures, a described image and a video comes back with its target and its strip', () => {
  const ref = 'nostr:' + NT.nip19.neventEncode({ id: 'c'.repeat(64), author: BOB, relays: [] });
  const target = { id: NOTE, pubkey: ALICE, kind: 1, tags: [['e', ROOT_ID, '', 'root'], ['p', BOB]], content: 'the note' };
  const media = [
    { url: 'https://img.example/a.jpg', isVideo: false, alt: 'a cat on a mat' },
    { url: 'https://img.example/b.png', isVideo: false },
    { url: 'https://vid.example/c.mp4', isVideo: true, mime: 'video/mp4', dim: '640x480' },
    { quote: ref },
  ];
  const draft = { text: 'Look at these', media, replyTo: target };
  const ev = plain(SC.draftToEvent(draft, { selfPubkey: PK, NT, now: 9 }));
  assert.equal(ev.kind, 1);
  assert.deepEqual(ev.tags.slice(0, 2), [['e', ROOT_ID, '', 'root'], ['e', NOTE, '', 'reply', ALICE]], 'threading leads');
  assert.ok(ev.tags.some((tg) => tg[0] === 'imeta' && tg.includes('alt a cat on a mat')));
  assert.ok(ev.tags.some((tg) => tg[0] === 'q' && tg[1] === 'c'.repeat(64)));
  assert.equal(ev.content, SC.composeNoteContent('Look at these', media));

  const back = plain(SC.draftFromEvent(ev, PK));
  assert.equal(back.text, 'Look at these');
  assert.deepEqual(back.media, media, 'the strip, in its order, with the alt and the video facts');
  assert.equal(back.replyTo.id, NOTE);
  assert.equal(back.replyTo.pubkey, ALICE);
  // And it threads the way it did: Post would build the same reply tags from it.
  const rebuilt = plain(SC.replyTags(back.replyTo, PK));
  assert.equal(rebuilt.kind, 1);
  assert.deepEqual(rebuilt.tags.filter((tg) => tg[0] === 'e'), [['e', ROOT_ID, '', 'root'], ['e', NOTE, '', 'reply', ALICE]]);
  assert.deepEqual(new Set(rebuilt.tags.filter((tg) => tg[0] === 'p').map((tg) => tg[1])), new Set([ALICE, BOB]));
});

test('a kind 1111 comment keeps its NIP-22 root and scope, and opens as a 1111 again', () => {
  // A comment answering a comment, rooted on a web page: the shape replyTags builds.
  const parent = {
    id: COMMENT, pubkey: ALICE, kind: 1111,
    tags: [['I', 'https://example.com/post'], ['K', 'web'], ['i', 'https://example.com/post'], ['k', 'web'], ['p', BOB]],
    content: 'first!',
  };
  const draft = { text: 'Second.', media: [], replyTo: parent };
  const ev = plain(SC.draftToEvent(draft, { selfPubkey: PK, NT, now: 3 }));
  assert.equal(ev.kind, 1111);
  const scope = ev.tags.filter((tg) => ['I', 'K', 'E', 'A', 'P'].includes(tg[0]));
  assert.deepEqual(scope, [['I', 'https://example.com/post'], ['K', 'web']]);

  const back = plain(SC.draftFromEvent(ev, PK));
  assert.equal(back.text, 'Second.');
  assert.equal(back.replyTo.id, COMMENT);
  assert.equal(back.replyTo.kind, 1111);
  const rebuilt = plain(SC.replyTags(back.replyTo, PK));
  assert.equal(rebuilt.kind, 1111, 'still a comment, not a kind 1 reply');
  // Every threading tag the draft carried is in what Post would build from the opened one.
  for (const tg of ev.tags.filter((x) => ['I', 'K', 'E', 'A', 'P', 'e', 'k'].includes(x[0]))) {
    assert.ok(rebuilt.tags.some((r) => JSON.stringify(r) === JSON.stringify(tg)), 'kept ' + JSON.stringify(tg));
  }
});

test('a comment rooted on a note keeps its E, K and P root tags', () => {
  const inner = {
    kind: 1111, created_at: 1, content: 'deep in the thread',
    tags: [['E', ROOT_ID, 'wss://r.example', BOB], ['K', '1'], ['P', BOB], ['e', COMMENT, '', ALICE], ['k', '1111'], ['p', ALICE]],
  };
  const back = plain(SC.draftFromEvent(inner, PK));
  const rebuilt = plain(SC.replyTags(back.replyTo, PK));
  assert.equal(rebuilt.kind, 1111);
  assert.deepEqual(rebuilt.tags.slice(0, 3), [['E', ROOT_ID, 'wss://r.example', BOB], ['K', '1'], ['P', BOB]]);
  assert.ok(rebuilt.tags.some((tg) => tg[0] === 'e' && tg[1] === COMMENT));
});

test('what this composer cannot continue is not opened as something else', () => {
  // A top-level comment on a kind 1 note: replyTags would answer it as kind 1.
  assert.equal(SC.draftFromEvent({ kind: 1111, content: 'x', tags: [['E', NOTE, '', ALICE], ['K', '1'], ['e', NOTE, '', ALICE], ['k', '1']] }, PK), null);
  // A comment on a web page with no parent event: nothing to reply to here.
  assert.equal(SC.draftFromEvent({ kind: 1111, content: 'x', tags: [['I', 'https://a.example'], ['K', 'web'], ['i', 'https://a.example'], ['k', 'web']] }, PK), null);
  // Long-form, and polls: not kinds this composer drafts.
  assert.equal(SC.draftFromEvent({ kind: 30023, content: '# hi', tags: [] }, PK), null);
  assert.equal(SC.draftToEvent({ text: 'Q?', poll: { options: ['a', 'b'] } }, { selfPubkey: PK, NT, now: 1 }), null);
});

test('content that only looks like attachments stays text', () => {
  // A link that is not a picture is the person's words, not the strip.
  const ev = { kind: 1, tags: [], content: 'Read this\n\nhttps://example.com/article' };
  assert.deepEqual(plain(SC.draftFromEvent(ev, PK)), { text: 'Read this\n\nhttps://example.com/article', media: [] });
  // Two quotes in a row are two notes, and the strip holds one.
  const q1 = 'nostr:' + NT.nip19.noteEncode('d'.repeat(64));
  const q2 = 'nostr:' + NT.nip19.noteEncode('e'.repeat(64));
  const two = { kind: 1, tags: [], content: 'Both\n\n' + q1 + '\n' + q2 };
  assert.deepEqual(plain(SC.draftFromEvent(two, PK)).media, []);
});

// ---- reading back ----

const wrap = (d, k, created_at, content, extra) => ({
  kind: 31234, pubkey: PK, id: d + created_at, created_at, content,
  tags: [['d', d], ['k', String(k)], ...(extra || [])],
});

test('newest per d wins, blanked ones are deleted, expired ones are gone, other kinds are counted', () => {
  const now = 10000;
  const { live, otherKinds } = SC.liveRelayDrafts([
    wrap('a', 1, 100, 'old'), wrap('a', 1, 200, 'new'),        // newest copy wins
    wrap('b', 1, 100, 'there'), wrap('b', 1, 300, ''),         // blanked later: deleted
    wrap('c', 1, 500, 'expired', [['expiration', '9000']]),     // NIP-40, past
    wrap('d', 1111, 400, 'live', [['expiration', '20000']]),
    wrap('e', 9802, 600, 'a highlight'),                        // counted, not listed
    wrap('f', 1, 50, 'gone', [['expiration', '20000']]), wrap('f', 1, 60, '', [['expiration', '20000']]),
    { ...wrap('g', 1, 700, 'someone else'), pubkey: ALICE },    // not ours
  ], PK, now);
  assert.deepEqual(plain(live.map((ev) => ev.content)), ['live', 'new']);
  assert.equal(otherKinds, 1);
});

test('a blank on one relay beats an older copy on another', () => {
  const { live } = SC.liveRelayDrafts([wrap('x', 1, 300, ''), wrap('x', 1, 299, 'still here?')], PK, 1000);
  assert.equal(live.length, 0);
});

// ---- the private relay list ----

test('the 10013 content parses to its relay tags, and anything malformed fails closed', () => {
  assert.deepEqual(plain(SC.parsePrivateRelayList(JSON.stringify([['relay', 'wss://p.example'], ['relay', 'wss://p.example'], ['other', 'x'], ['relay', 'not a url']]))), ['wss://p.example']);
  assert.throws(() => SC.parsePrivateRelayList('not json'));
  assert.throws(() => SC.parsePrivateRelayList(JSON.stringify({ relay: 'wss://p.example' })));
});

test('no list where every relay answered is "none"; nobody answering is "unreachable", never "none"', async () => {
  const w = fakeWorld();
  assert.equal((await w.controller.privateRelays(PK, true)).status, 'none');
  w.setAnswers({ answered: false, complete: true });
  assert.equal((await w.controller.privateRelays(PK, true)).status, 'unreachable');
  w.setAnswers({ answered: true, complete: false });
  assert.equal((await w.controller.privateRelays(PK, true)).status, 'unreachable', 'a relay still out might hold the list');
});

test('a list that will not decrypt or parse is unreadable, and nothing offers to write over it', async () => {
  const w = fakeWorld();
  w.relay.push(sign({ kind: 10013, created_at: 1, tags: [], content: 'garbage' }));
  assert.equal((await w.controller.privateRelays(PK, true)).status, 'unreadable');
  const e = await w.controller.save(PK, { text: 'hi', media: [] }).catch((x) => x);
  assert.equal(e.relayStatus, 'unreadable');
  assert.ok(!w.published.length, 'nothing was published');
});

test('saving with no private relays says so, and set-up publishes a 10013 to the write relays', async () => {
  const w = fakeWorld();
  const e = await w.controller.save(PK, { text: 'hi', media: [] }).catch((x) => x);
  assert.equal(e.relayStatus, 'none');
  assert.equal(e.message, 'No private relays for drafts yet.');
  await w.controller.setUp(PK, ['wss://write.example', 'wss://two.example']);
  const list = w.published[0];
  assert.equal(list.event.kind, 10013);
  assert.deepEqual(plain(list.event.tags), []);
  assert.deepEqual(plain(list.relays), ['wss://write.example'], 'NIP-37: the write relays');
  const ck = NT.nip44.v2.utils.getConversationKey(SK, PK);
  assert.deepEqual(JSON.parse(NT.nip44.v2.decrypt(list.event.content, ck)), [['relay', 'wss://write.example'], ['relay', 'wss://two.example']]);
});

// ---- a first relay list (NIP-65) ----

const relayList = (author, tags) => ({ ...sign({ kind: 10002, created_at: 5, tags, content: '' }), pubkey: author });
const publishedLists = (w) => w.published.filter((p) => p.event.kind === 10002);

test('the account\'s relay list: none only when every relay answered and none holds one', async () => {
  const w = fakeWorld();
  assert.equal((await w.controller.relayListStatus(PK)).status, 'none');
  w.setAnswers({ answered: false, complete: true });
  assert.equal((await w.controller.relayListStatus(PK)).status, 'unreachable');
  w.setAnswers({ answered: true, complete: false });
  assert.equal((await w.controller.relayListStatus(PK)).status, 'unreachable', 'a relay still out might hold it');
  w.setAnswers({ answered: true, complete: true });
  // A relay is not obliged to honor the author filter.
  w.io.query = async () => ({ events: [relayList(ALICE, [['r', 'wss://hers.example']])], answered: true, complete: true });
  assert.equal((await w.controller.relayListStatus(PK)).status, 'unreachable', 'somebody else\'s list says nothing about this account');
  w.io.query = async (relays, filter) => ({ events: w.relay.filter((ev) => filter.kinds.includes(ev.kind) && ev.pubkey === PK), answered: true, complete: true });
  w.relay.push(sign({ kind: 10002, created_at: 6, tags: [['r', 'wss://mine.example']], content: '' }));
  assert.equal((await w.controller.relayListStatus(PK)).status, 'ok');
});

test('a list the page already remembers counts as one, without asking a relay', async () => {
  const w = fakeWorld({ known: { read: ['wss://old.example'], write: ['wss://old.example'] } });
  w.io.query = async () => { throw new Error('no relay should be asked'); };
  assert.equal((await w.controller.relayListStatus(PK)).status, 'ok');
});

test('a first list names the bootstrap relays with their read and write marks, and is signed by the owner', async () => {
  const w = fakeWorld();
  const res = await w.controller.publishRelayList(PK);
  const [one] = publishedLists(w);
  assert.ok(one, 'a kind 10002 went out');
  assert.deepEqual(plain(one.event.tags), [['r', 'wss://write.example'], ['r', 'wss://two.example'], ['r', 'wss://read.example', 'read']]);
  assert.equal(one.event.content, '');
  assert.deepEqual(plain(one.relays), ['wss://write.example', 'wss://two.example', 'wss://read.example']);
  assert.deepEqual(plain(res.write), ['wss://write.example', 'wss://two.example']);
  assert.ok(w.calls.includes('changed:' + PK), 'the page is told to drop what it cached');
  assert.ok(w.calls.includes('SIDECAR_OWNER_SIGN'));
});

test('a first list is never published over one that exists', async () => {
  const w = fakeWorld();
  w.relay.push(sign({ kind: 10002, created_at: 6, tags: [['r', 'wss://mine.example']], content: '' }));
  const e = await w.controller.publishRelayList(PK).catch((x) => x);
  assert.equal(e.relayStatus, 'exists');
  assert.equal(e.message, 'You already have a relay list.');
  assert.ok(!publishedLists(w).length, 'nothing was published');
});

test('the check is made again at publish time: a list that turned up after the card was drawn stops it', async () => {
  const w = fakeWorld();
  assert.equal((await w.controller.relayListStatus(PK)).status, 'none');
  w.relay.push(sign({ kind: 10002, created_at: 6, tags: [['r', 'wss://mine.example']], content: '' }));
  const e = await w.controller.publishRelayList(PK).catch((x) => x);
  assert.equal(e.relayStatus, 'exists');
  assert.ok(!publishedLists(w).length);
});

test('with no answer, or a relay still out, or a remembered list, nothing is published', async () => {
  for (const [label, setup] of [
    ['nobody answered', (w) => w.setAnswers({ answered: false, complete: true })],
    ['a relay is still out', (w) => w.setAnswers({ answered: true, complete: false })],
  ]) {
    const w = fakeWorld();
    setup(w);
    const e = await w.controller.publishRelayList(PK).catch((x) => x);
    assert.equal(e.relayStatus, 'unreachable', label);
    assert.ok(!publishedLists(w).length, label);
  }
  const w = fakeWorld({ known: { read: [], write: ['wss://old.example'] } });
  assert.equal((await w.controller.publishRelayList(PK).catch((x) => x)).relayStatus, 'exists');
  assert.ok(!publishedLists(w).length);
});

test('an account that turned the bootstrap relays off is offered nothing to publish', async () => {
  for (const accountRelays of [{}, { 'wss://read.example': { read: true, write: false } }]) {
    const w = fakeWorld({ accountRelays });
    assert.equal(await w.controller.publishRelayList(PK).catch(() => 'refused'), 'refused');
    assert.ok(!publishedLists(w).length);
  }
});

// ---- the whole trip ----

test('save, read back on another machine, open: the same draft, pointed at its relay copy', async () => {
  const w = fakeWorld({ store: { [PK]: { text: 'Draft one', media: [], savedAt: 1 } } });
  w.relay.push(privateList(['wss://private.example']));
  const ptr = await w.controller.saveEntry(PK, { key: PK, draft: w.store[PK] });
  const wrapEv = w.published[0].event;
  assert.deepEqual(plain(w.published[0].relays), ['wss://private.example'], 'to the private relays only');
  assert.equal(wrapEv.kind, 31234);
  assert.equal(wrapEv.tags.find((tg) => tg[0] === 'k')[1], '1');
  assert.equal(wrapEv.tags.find((tg) => tg[0] === 'd')[1], ptr.d);
  assert.ok(Number(wrapEv.tags.find((tg) => tg[0] === 'expiration')[1]) > wrapEv.created_at);
  assert.ok(!wrapEv.content.includes('Draft one'), 'encrypted');
  assert.equal(w.store[PK].relay.d, ptr.d, 'the local slot remembers where its copy is');
  assert.ok(!w.calls.includes('warn'), 'no approval card, no warning');

  // Another browser: the same relays, an empty store.
  const other = fakeWorld();
  other.relay.push(...w.relay);
  const res = await other.controller.list(PK);
  assert.equal(res.status, 'ok');
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].draft.text, 'Draft one');
  const opened = await other.controller.adopt(PK, res.items[0]);
  assert.equal(opened.key, PK);
  assert.equal(other.store[PK].text, 'Draft one');
  assert.equal(other.store[PK].relay.d, ptr.d);
});

test('a second save replaces the first: same d, newer', async () => {
  const w = fakeWorld({ store: { [PK]: { text: 'v1', media: [], savedAt: 1 } } });
  w.relay.push(privateList(['wss://private.example']));
  const first = await w.controller.saveEntry(PK, { key: PK, draft: w.store[PK] });
  const second = await w.controller.saveEntry(PK, { key: PK, draft: { ...w.store[PK], text: 'v2' } });
  assert.equal(second.d, first.d);
  assert.ok(second.at > first.at);
  const res = await w.controller.list(PK);
  assert.deepEqual(plain(res.items.map((it) => it.draft.text)), ['v2']);
});

// One decrypt is the private relay list; the rest are drafts.
const decrypts = (w) => w.calls.filter((c) => c === 'SIDECAR_OWNER_DECRYPT').length;
async function twoOnRelays() {
  const w = fakeWorld({ store: { [PK]: { text: 'One', media: [], savedAt: 1 }, [PK + '|s1']: { text: 'Two', media: [], savedAt: 1 } } });
  w.relay.push(privateList(['wss://private.example']));
  for (const key of [PK, PK + '|s1']) await w.controller.saveEntry(PK, { key, draft: w.store[key] });
  const read = async () => { const before = decrypts(w); const res = await w.controller.list(PK); return { opened: decrypts(w) - before - 1, texts: plain(res.items.map((it) => it.draft.text)).sort() }; };
  return { w, read };
}

test('a relay draft is decrypted once: only an edited one is opened again', async () => {
  const { w, read } = await twoOnRelays();
  assert.deepEqual(await read(), { opened: 2, texts: ['One', 'Two'] });
  assert.deepEqual(await read(), { opened: 0, texts: ['One', 'Two'] });
  await w.controller.saveEntry(PK, { key: PK, draft: { ...w.store[PK], text: 'One, edited' } });
  assert.deepEqual(await read(), { opened: 1, texts: ['One, edited', 'Two'] });
});

test('nothing opened is kept after a lock or an account switch, not even by a read still running', async () => {
  const { w, read } = await twoOnRelays();
  await read();
  assert.ok(w.controller.lastList(PK));
  w.controller.forgetOpened();
  assert.equal(w.controller.lastList(PK), null);
  assert.equal((await read()).opened, 2);

  w.controller.forgetOpened();
  const running = w.controller.list(PK);
  w.controller.forgetOpened(); // locked while it runs
  await running;
  assert.equal(w.controller.lastList(PK), null);
  assert.equal((await read()).opened, 2);

  await w.controller.list(BOB).catch(() => {}); // another account's read drops this one's
  assert.equal((await read()).opened, 2);
});

test('a relay draft that failed to open is tried again', async () => {
  const { w, read } = await twoOnRelays();
  const call = w.io.call;
  let fail = true;
  w.io.call = async (m) => {
    if (fail && m.type === 'SIDECAR_OWNER_DECRYPT' && w.relay.some((ev) => ev.kind === 31234 && ev.content === m.ciphertext)) { w.calls.push(m.type); throw new Error('not now'); }
    return call(m);
  };
  assert.deepEqual(await read(), { opened: 2, texts: [] });
  fail = false;
  assert.deepEqual(await read(), { opened: 2, texts: ['One', 'Two'] });
});

test('drafts of other kinds and ones this composer cannot open are counted, not listed', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  const ck = NT.nip44.v2.utils.getConversationKey(SK, PK);
  const sealed = (inner, d, k) => sign({ kind: 31234, created_at: 50, tags: [['d', d], ['k', String(k)]],
    content: NT.nip44.v2.encrypt(JSON.stringify(inner), ck) });
  w.relay.push(sealed({ kind: 9802, content: 'A passage', tags: [] }, 'highlight', 9802));
  w.relay.push(sealed({ kind: 1111, content: 'on a page', tags: [['I', 'https://a.example'], ['K', 'web'], ['i', 'https://a.example'], ['k', 'web']] }, 'web', 1111));
  w.relay.push(sealed({ kind: 1, content: 'fine', tags: [] }, 'note', 1));
  const res = await w.controller.list(PK);
  assert.deepEqual(plain(res.items.map((it) => it.d)), ['note']);
  assert.equal(res.otherKinds, 1);
  assert.equal(res.unopenable, 1);
});

test('no private relay answering the draft read is "unreachable", not an empty list', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  await w.controller.privateRelays(PK, true);
  const realQuery = w.io.query;
  w.io.query = async (relays, filter) => (filter.kinds[0] === 31234 ? { events: [], answered: false, complete: true } : realQuery(relays, filter));
  assert.equal((await w.controller.list(PK)).status, 'unreachable');
});

// ONE PAGE PER RELAY IS NOT ENOUGH, and neither is "nothing new" counted across relays: a
// relay whose first page repeated another's stopped there, and what only it held further
// back was never read.
test('a relay whose first page repeats another’s still pages on to what only it holds', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  await w.controller.privateRelays(PK, true);
  const ck = NT.nip44.v2.utils.getConversationKey(SK, PK);
  const wrapAt = (text, d, at) => sign({ kind: 31234, created_at: at, tags: [['d', d], ['k', '1']], content: NT.nip44.v2.encrypt(JSON.stringify({ kind: 1, content: text, tags: [] }), ck) });
  const shared = Array.from({ length: 50 }, (_, i) => wrapAt('shared ' + i, 's' + i, 10000 + i));
  const onlyB = wrapAt('Only on the write relay', 'only-b', 5000);
  const held = { 'wss://private.example': shared, 'wss://write.example': [...shared, onlyB] };
  const realQuery = w.io.query;
  w.io.query = async (relays, filter) => {
    if (filter.kinds[0] !== 31234) return realQuery(relays, filter);
    if (relays[0] === 'wss://write.example') await new Promise((r) => setTimeout(r, 10)); // answers second
    // Each relay's own cap is 50, under the 200 asked for.
    const events = (held[relays[0]] || []).filter((ev) => filter.until === undefined || ev.created_at <= filter.until)
      .sort((a, b) => b.created_at - a.created_at).slice(0, 50);
    return { events, answered: true, complete: true };
  };
  const res = await w.controller.list(PK);
  assert.equal(res.status, 'ok');
  assert.ok(res.items.some((it) => it.d === 'only-b'), 'the draft only the second relay held, past its first page, was never read');
  assert.equal(res.items.length, 51);
});

// ---- cleanup ----

test('posting or deleting a draft with a relay copy blanks it: same d, newer, empty', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  await w.controller.forget(PK, { text: 'gone', relay: { d: 'sidecar-1', k: 1111, at: 4000000000 } });
  const blank = w.published.at(-1).event;
  assert.equal(blank.kind, 31234);
  assert.equal(blank.content, '');
  assert.deepEqual(plain(blank.tags.slice(0, 2)), [['d', 'sidecar-1'], ['k', '1111']]);
  assert.ok(blank.created_at > 4000000000, 'newer than the copy it blanks, even one from a fast clock');
});

test('a draft never saved to relays costs nothing when it goes', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  assert.equal(await w.controller.forget(PK, { text: 'local only' }), false);
  assert.equal(await w.controller.forget(PK, null), false);
  assert.deepEqual(w.published, []);
  assert.ok(!w.calls.includes('SIDECAR_OWNER_SIGN'));
});

test('a copy that cannot be blanked is a quiet warning, never an error', async () => {
  const w = fakeWorld();
  w.setAnswers({ answered: false, complete: true });
  assert.equal(await w.controller.forget(PK, { relay: { d: 'x', k: 1, at: 1 } }), false);
  assert.ok(w.calls.some((c) => c.startsWith('warn:')));
});

// A post whose blank did not land: the copy on the relays is still live, and it used to come
// back in "On your relays" as a draft one tap from going out twice. It is written down before
// the blank is tried, kept out of the list, and blanked when the list is next read.
test('a posted draft whose blank failed is hidden from the list and blanked when it is next read', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  const ptr = await w.controller.save(PK, { text: 'Went out', media: [] }, null);
  w.setOffline(true);
  assert.equal(await w.controller.forget(PK, { text: 'Went out', relay: ptr }), false);
  assert.deepEqual(w.gone[PK].map((x) => x.d), [ptr.d], 'not written down');

  w.setOffline(false);
  const res = await w.controller.list(PK);
  assert.equal(res.status, 'ok');
  assert.ok(!res.items.some((it) => it.d === ptr.d), 'the posted draft is listed as unposted');
  for (let i = 0; i < 20 && !(w.gone[PK] && w.gone[PK][0].sent); i++) await new Promise((r) => setTimeout(r, 5));
  const blank = w.published.at(-1).event;
  assert.equal(blank.content, '');
  assert.equal(blank.tags[0][1], ptr.d);
  assert.ok(w.gone[PK][0].sent, 'not marked sent after the blank landed');
  assert.ok(!(await w.controller.list(PK)).items.some((it) => it.d === ptr.d));
});

test('a blank that lands is marked sent and kept, and a newer copy under the same d is shown and kept', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  const ptr = await w.controller.save(PK, { text: 'Posted', media: [] }, null);
  assert.equal(await w.controller.forget(PK, { relay: ptr }), true);
  assert.deepEqual(plain(w.gone[PK].map((x) => [x.d, !!x.sent])), [[ptr.d, true]]);

  // Failed this time, then saved again under the same d by another app, later.
  const ptr2 = await w.controller.save(PK, { text: 'Second', media: [] }, null);
  w.setOffline(true);
  await w.controller.forget(PK, { relay: ptr2 });
  w.setOffline(false);
  const later = Math.floor(Date.now() / 1000) + 5000;
  await w.controller.save(PK, { text: 'Written again elsewhere', media: [] }, { d: ptr2.d, at: later });
  const published = w.published.length;
  const res = await w.controller.list(PK);
  assert.ok(res.items.some((it) => it.d === ptr2.d && it.draft.text === 'Written again elsewhere'), 'the newer draft is hidden');
  for (let i = 0; i < 20 && w.gone[PK].some((x) => x.d === ptr2.d); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(w.published.length, published, 'the newer draft was blanked');
  assert.deepEqual(plain(w.gone[PK].map((x) => x.d)), [ptr.d], 'the newer draft’s line was not struck off, or the sent one was');
});

// A BLANK LANDS WHEN ONE RELAY TAKES IT. One that was offline then keeps the old copy, and a
// read where only it answers used to bring the deleted draft back.
test('a sent blank still hides the copy a lagging relay kept, and is not sent again', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  const ptr = await w.controller.save(PK, { text: 'Posted', media: [] }, null);
  const stale = w.relay.find((ev) => ev.kind === 31234 && ev.tags[0][1] === ptr.d);
  assert.equal(await w.controller.forget(PK, { relay: ptr }), true);
  const realQuery = w.io.query;
  w.io.query = async (relays, filter) => (filter.kinds[0] === 31234 ? { events: [stale], answered: true, complete: true } : realQuery(relays, filter));
  const before = w.published.length;
  const res = await w.controller.list(PK);
  assert.equal(res.status, 'ok');
  assert.ok(!res.items.some((it) => it.d === ptr.d), 'the deleted draft came back from the relay that missed its blank');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(w.published.length, before, 'the blank was sent again');
  assert.deepEqual(plain(w.gone[PK].map((x) => x.d)), [ptr.d]);
});

test('a line older than a relay keeps a draft is dropped the next time one is written', async () => {
  const old = Math.floor(Date.now() / 1000) - SC.RELAY_DRAFT_TTL_SECS - 60;
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  await w.io.goneStore.set({ [PK]: [{ d: 'ancient', k: 1, at: 1, gone: old, sent: old }] });
  const ptr = await w.controller.save(PK, { text: 'Posted', media: [] }, null);
  await w.controller.forget(PK, { relay: ptr });
  assert.deepEqual(plain(w.gone[PK].map((x) => x.d)), [ptr.d]);
});

// DELETED WHILE IT SAVED: the copy that just went out had nothing pointing at it, so it was
// never blanked and showed in "On your relays" as a draft still to post.
test('a draft deleted while it saves to relays has the copy it just sent blanked', async () => {
  const w = fakeWorld({ store: { [PK]: { text: 'Going', media: [], savedAt: 1 } } });
  w.relay.push(privateList(['wss://private.example']));
  const realPublish = w.io.publish;
  w.io.publish = async (relays, ev) => {
    if (ev.kind === 31234 && ev.content) await w.io.call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} }); // deleted meanwhile
    return realPublish(relays, ev);
  };
  const ptr = await w.controller.saveEntry(PK, { key: PK, draft: w.store[PK] });
  const last = w.published.at(-1).event;
  assert.equal(last.content, '', 'the copy that went out was left on the relays');
  assert.equal(last.tags[0][1], ptr.d);
  assert.deepEqual(plain(w.store), {}, 'the deleted draft came back');
  assert.ok(!(await w.controller.list(PK)).items.some((it) => it.d === ptr.d));
});

// ACCOUNT SWITCHED MID-WAY: the relays are asked for by the account the work started for.
test('every relay lookup names the account it is for', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  const asked = [];
  w.io.readRelays = async (pk) => { asked.push(pk); return ['wss://write.example']; };
  w.io.writeRelays = async (pk) => { asked.push(pk); return ['wss://write.example']; };
  await w.controller.list(PK);
  await w.controller.setUp(PK, ['wss://private.example']);
  await w.controller.relayListStatus(PK);
  assert.ok(asked.length >= 3, 'the lookups were not made');
  assert.deepEqual([...new Set(asked)], [PK], 'a relay lookup did not say which account');
});

// ---- deleted in another app ----
//
// A draft saved to relays from here, then posted or deleted elsewhere, loses its local copy
// (or, edited since, its cloud) the next time the list is read, whichever way it was deleted.

const ck = () => NT.nip44.v2.utils.getConversationKey(SK, PK);
const wrapOf = (d, at, content) => sign({ kind: 31234, created_at: at, tags: [['d', d], ['k', '1']], content });
async function savedHere(text = 'Saved here') {
  const w = fakeWorld({ store: { [PK]: { text, media: [], savedAt: 1 } } });
  w.relay.push(privateList(['wss://private.example']));
  const ptr = await w.controller.saveEntry(PK, { key: PK, draft: w.store[PK] });
  assert.equal(w.store[PK].relay.d, ptr.d);
  return { w, ptr };
}

test('a newer blank under its d removes the local copy saved there', async () => {
  const { w, ptr } = await savedHere();
  w.relay.push(wrapOf(ptr.d, ptr.at + 10, ''));
  const res = await w.controller.list(PK);
  assert.equal(res.status, 'ok');
  assert.equal(res.reconciled, 1);
  assert.equal(w.store[PK], undefined, 'the deleted draft is still here, still "Saved to your relays"');
});

test('a wrap that decrypts to nothing, or to an empty note, removes it too', async () => {
  for (const plaintext of [' ', JSON.stringify({ kind: 1, content: '', tags: [] })]) {
    const { w, ptr } = await savedHere();
    w.relay.push(wrapOf(ptr.d, ptr.at + 10, NT.nip44.v2.encrypt(plaintext, ck())));
    await w.controller.list(PK);
    assert.equal(w.store[PK], undefined, 'kept after a blank of ' + JSON.stringify(plaintext));
  }
});

test('a kind 5 naming its d removes it, with no wrap left on the relay', async () => {
  const { w, ptr } = await savedHere();
  // A relay that honors NIP-09 drops the wraps; the kind 5 is all that is left.
  for (let i = w.relay.length - 1; i >= 0; i--) if (w.relay[i].kind === 31234) w.relay.splice(i, 1);
  w.relay.push(sign({ kind: 5, created_at: ptr.at + 10, tags: [['a', '31234:' + PK + ':' + ptr.d], ['k', '31234']], content: '' }));
  const res = await w.controller.list(PK);
  assert.equal(res.reconciled, 1);
  assert.equal(w.store[PK], undefined);
});

test('a wrap a kind 5 covers is not listed, on a relay that kept it', async () => {
  const other = fakeWorld();
  other.relay.push(privateList(['wss://private.example']));
  const ptr = await other.controller.save(PK, { text: 'Deleted with a kind 5', media: [] }, null);
  other.relay.push(sign({ kind: 5, created_at: ptr.at + 10, tags: [['a', '31234:' + PK + ':' + ptr.d]], content: '' }));
  // Only d's a local copy points at are asked about, so this browser has one.
  other.io.call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [PK + '|s:1']: { text: 'x', media: [], relay: { ...ptr, sum: 'edited' } } } });
  const res = await other.controller.list(PK);
  assert.ok(!res.items.some((it) => it.d === ptr.d), 'a draft deleted by a kind 5 is listed');
});

test('a copy edited since it was saved is kept, without its pointer', async () => {
  const { w, ptr } = await savedHere();
  await w.io.call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [PK]: { ...w.store[PK], text: 'Edited after saving' } } });
  w.relay.push(wrapOf(ptr.d, ptr.at + 10, ''));
  await w.controller.list(PK);
  assert.equal(w.store[PK].text, 'Edited after saving');
  assert.equal(w.store[PK].relay, undefined, 'the edited copy still points at a deleted relay draft');
});

test('a draft open in a composer is never deleted by the read, only unpointed', async () => {
  const { w, ptr } = await savedHere();
  w.relay.push(wrapOf(ptr.d, ptr.at + 10, ''));
  const res = await w.controller.list(PK, { keep: [PK] });
  assert.equal(res.reconciled, 1);
  assert.equal(w.store[PK].text, 'Saved here', 'the draft on screen went from the store');
  assert.equal(w.store[PK].relay, undefined);
});

test('a delete older than the copy, or a draft saved again since, changes nothing', async () => {
  // Older: deleted, then saved again from here under the same d.
  const { w, ptr } = await savedHere();
  w.relay.push(sign({ kind: 5, created_at: ptr.at - 10, tags: [['a', '31234:' + PK + ':' + ptr.d]], content: '' }));
  const res = await w.controller.list(PK);
  assert.equal(res.reconciled, 0);
  assert.equal(w.store[PK].relay.d, ptr.d);
  // Saved again elsewhere after a kind 5: the newer copy wins, and the local one stays.
  const b = await savedHere();
  b.w.relay.push(sign({ kind: 5, created_at: b.ptr.at + 10, tags: [['a', '31234:' + PK + ':' + b.ptr.d]], content: '' }));
  await b.w.controller.save(PK, { text: 'Saved again elsewhere', media: [] }, { d: b.ptr.d, at: b.ptr.at + 20 });
  const again = await b.w.controller.list(PK);
  assert.ok(again.items.some((it) => it.d === b.ptr.d && it.draft.text === 'Saved again elsewhere'));
  assert.equal(b.w.store[PK].relay.d, b.ptr.d);
});

test('a kind 5 by someone else, or naming another kind, deletes nothing', async () => {
  const { w, ptr } = await savedHere();
  w.relay.push(sign({ kind: 5, created_at: ptr.at + 10, tags: [['a', '30023:' + PK + ':' + ptr.d]], content: '' }));
  await w.controller.list(PK);
  assert.equal(w.store[PK].relay.d, ptr.d);
  const OTHER_SK = NT.generateSecretKey();
  const forged = NT.finalizeEvent(inRealm({ kind: 5, created_at: ptr.at + 10, tags: [['a', '31234:' + PK + ':' + ptr.d]], content: '' }), OTHER_SK);
  assert.deepEqual(plain(SC.relayDraftDeletions([forged], PK)), []);
  assert.deepEqual(plain(SC.relayDraftDeletions([sign({ kind: 5, created_at: 9, tags: [['a', '31234:' + ALICE + ':x']], content: '' })], PK)), []);
});

// ---- opening into the store ----

test('opening a relay note sets the note in progress aside; a busy reply slot is not written over', () => {
  const all = { [PK]: { text: 'my note', media: [], savedAt: 1 } };
  const item = { d: 'x', k: 1, at: 100, draft: { text: 'from relays', media: [] } };
  const res = plain(SC.adoptRelayDraft(all, PK, item, 2000));
  assert.equal(res.key, PK);
  assert.ok(res.shelved && res.shelved.startsWith(PK + '|n:'));
  assert.equal(all[res.shelved].text, 'my note');
  assert.equal(all[PK].text, 'from relays');
  assert.equal(all[PK].relay.d, 'x');

  const replyTo = { id: NOTE, pubkey: ALICE, kind: 1, tags: [], content: '' };
  const busy = { [PK + '|r:' + NOTE]: { text: 'my own reply', media: [], replyTo } };
  assert.equal(SC.adoptRelayDraft(busy, PK, { d: 'y', k: 1, at: 5, draft: { text: 'theirs', media: [], replyTo } }, 1).refused, true);
  assert.equal(busy[PK + '|r:' + NOTE].text, 'my own reply');
});

test('a 1111 opened from relays lands in its reply slot with its scope intact', () => {
  const inner = {
    kind: 1111, created_at: 1, content: 'reply',
    tags: [['I', 'https://example.com/x'], ['K', 'web'], ['P', BOB], ['e', COMMENT, '', ALICE], ['k', '1111'], ['p', ALICE]],
  };
  const draft = SC.draftFromEvent(inner, PK);
  const all = {};
  const res = SC.adoptRelayDraft(all, PK, { d: 'z', k: 1111, at: 7, draft }, 1);
  assert.equal(res.key, PK + '|r:' + COMMENT);
  const tags = plain(SC.replyTags(all[res.key].replyTo, PK));
  assert.equal(tags.kind, 1111);
  assert.deepEqual(tags.tags.slice(0, 3), [['I', 'https://example.com/x'], ['K', 'web'], ['P', BOB]]);
});

test('an older local copy of the same relay draft gives way, unless it was edited', () => {
  const ptr = (at, draft) => ({ d: 'same', k: 1, at, sum: SC.draftSum(draft) });
  const untouched = { text: 'v1', media: [] };
  const all = { [PK + '|n:5']: { ...untouched, relay: ptr(10, untouched) } };
  SC.adoptRelayDraft(all, PK, { d: 'same', k: 1, at: 20, draft: { text: 'v2', media: [] } }, 30);
  assert.deepEqual(Object.keys(all), [PK], 'the stale copy went');

  const edited = { [PK + '|n:5']: { text: 'v1 plus my edits', media: [], relay: ptr(10, untouched) } };
  SC.adoptRelayDraft(edited, PK, { d: 'same', k: 1, at: 20, draft: { text: 'v2', media: [] } }, 30);
  assert.equal(edited[PK + '|n:5'].text, 'v1 plus my edits', 'kept');
  assert.equal(edited[PK + '|n:5'].relay, undefined, 'and no longer speaks for the relay copy');
  assert.equal(edited[PK].relay.d, 'same');
});

test('a relay draft already here is not listed twice', () => {
  const all = { [PK]: { text: 'x', relay: { d: 'q', at: 50 } } };
  assert.equal(SC.relayDraftIsLocal(all, PK, { d: 'q', at: 50 }), true);
  assert.equal(SC.relayDraftIsLocal(all, PK, { d: 'q', at: 51 }), false, 'a newer copy elsewhere is offered');
  assert.equal(SC.relayDraftIsLocal(all, PK, { d: 'other', at: 1 }), false);
});

// ---- the list rows ----

function fakeEl(tag) {
  const classes = new Set();
  const el = {
    tag, children: [], listeners: {}, isConnected: true, disabled: false, textContent: '', title: '',
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle() {} },
    append(...kids) { el.children.push(...kids); },
    setAttribute() {},
    removeAttribute() {},
    addEventListener(type, fn) { el.listeners[type] = fn; },
    click() { return el.listeners.click && el.listeners.click(); },
  };
  Object.defineProperty(el, 'className', { set(v) { v.split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); } });
  return el;
}
const findAll = (el, cls, out = []) => {
  if (el.classList && el.classList.contains(cls)) out.push(el);
  for (const k of el.children || []) findAll(k, cls, out);
  return out;
};
function lift(name) {
  const src = read('composer-core.js');
  const at = src.indexOf('  function ' + name + '(');
  assert.ok(at > -1, name + ' is gone from composer-core.js');
  return src.slice(at, src.indexOf('\n  }\n', at) + 4);
}
function listCtx() {
  const ctx = withI18n({
    console, Date, setTimeout, clearTimeout,
    h: (tag, props, kids) => { const el = fakeEl(tag); Object.assign(el, props || {}); (kids || []).forEach((k) => el.append(k)); return el; },
    icon: () => fakeEl('svg'), relTime: () => '5m ago', stripDraftMediaUrls: (text) => text || '',
    pictureCount: () => 0,
  });
  vm.createContext(ctx);
  vm.runInContext(['draftRefsAsText', 'draftSnippet', 'draftKindLabel', 'relayMark', 'relaySaveBtn', 'buildSavedDraftList'].map(lift).join('\n') + '\nthis.build = buildSavedDraftList;', ctx);
  return ctx;
}

test('rows get the cloud beside the trash; the open draft has only the cloud; a relay row only the trash', async () => {
  const { build } = listCtx();
  const saved = [];
  const picked = [];
  const list = build({
    entries: [
      { key: PK, draft: { text: 'on screen' }, current: true },
      { key: PK + '|n:1', draft: { text: 'set aside', relay: { d: 'q' } } },
      { key: 'relay:z', draft: { text: 'from relays', savedAt: 1 }, relayItem: { d: 'z' } },
      { key: PK + '|n:2', draft: { text: '', poll: { options: ['a', 'b'] } } },
    ],
    onPick: (e) => picked.push(e.key), onCurrent: () => picked.push('current'),
    onSave: async (e) => { saved.push(e.key); }, onDelete: async () => {},
  });
  const rows = findAll(list, 'saved-draft');
  const icons = rows.map((r) => r.children.slice(1).map((b) => (b.classList.contains('saved-draft-cloud') ? 'cloud' : 'trash')));
  assert.deepEqual(icons, [['cloud'], ['cloud', 'trash'], ['trash'], ['trash']], 'two icons at most, and none on a poll');
  assert.equal(findAll(rows[1], 'saved-draft-mark').length, 1, 'a row with a relay copy is marked');
  assert.equal(findAll(rows[2], 'saved-draft-mark').length, 1, 'and so is a relay row');
  await rows[1].children[1].click();
  assert.deepEqual(saved, [PK + '|n:1']);
  rows[0].children[0].click();
  assert.deepEqual(picked, ['current'], 'the open draft goes back to the editor');
  rows[2].children[1].click();
  assert.equal(findAll(rows[2], 'saved-draft-label')[0].textContent, 'Delete it from your relays?');
});

// ---- the pages ----

test('both composers blank the relay copy when a draft is posted or deleted', () => {
  const panel = read('sidepanel.js');
  const page = read('compose.js');
  // The panel's post and Start fresh both go through clearComposeDraft.
  assert.match(panel, /const removed = all\[key\];\s*delete all\[key\];[\s\S]{0,120}relayDrafts\.forget\(String\(key\)\.split\('\|'\)\[0\], removed\);/);
  // Saved drafts' trash, in both.
  assert.match(panel, /const removed = now\[entry\.key\];\s*delete now\[entry\.key\];[\s\S]{0,140}relayDrafts\.forget\(pubkey, removed\);/);
  assert.match(page, /const removed = now\[entry\.key\];\s*delete now\[entry\.key\];[\s\S]{0,140}relayDrafts\.forget\(pubkey, removed\);/);
  // The tab's post: the slot read before it is cleared, blanked after.
  assert.match(page, /const postedSlot = \(await readAllDrafts\(\)\)\[dkey\];[\s\S]{0,600}await persistDraft\(\);\s*relayDrafts\.forget\(state\.activePubkey, postedSlot\);/);
});

test('the panel\'s autosave keeps the pointer to the relay copy', async () => {
  // Run, not read: saveComposeDraft rebuilds the slot from the editor on every save.
  const src = read('sidepanel.js');
  const at = src.indexOf('  function saveComposeDraft(');
  let depth = 0; let end = -1;
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) { end = i + 1; break; }
  }
  let store = { [PK]: { text: 'old', media: [], relay: { d: 'keep', k: 1, at: 1 } } };
  const ctx = {
    Date,
    call: async (m) => (m.type === 'SIDECAR_SECRET_GET' ? JSON.parse(JSON.stringify(store)) : (store = m.value)),
    pruneReplyDrafts() {},
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(at, end) + '\nthis.save = saveComposeDraft;', ctx);
  await ctx.save(PK, { text: 'new words', media: [] });
  assert.equal(store[PK].text, 'new words');
  assert.deepEqual(plain(store[PK].relay), { d: 'keep', k: 1, at: 1 });
});

test('the owner signs its own drafts: no approval card, and every call names the account', () => {
  const core = read('composer-core.js');
  const install = core.slice(core.indexOf('  function installRelayDrafts('), core.indexOf('  function buildRelayDraftsPane('));
  assert.match(install, /type: 'SIDECAR_OWNER_SIGN', event, expectedPubkey: pubkey/);
  assert.match(install, /type: 'SIDECAR_OWNER_ENCRYPT', nip: 44, peer: pubkey, expectedPubkey: pubkey/);
  assert.match(install, /type: 'SIDECAR_OWNER_DECRYPT', nip: 44, peer: pubkey, expectedPubkey: pubkey/);
});

// ---- drafts another client keeps, read from the account's write relays ----

// A draft the way Wisp writes it: on the write relays, no private list, a d and a k and nothing else,
// the inner event with a pubkey and no id or signature.
const wispDraft = (d, text, at = 60) => sign({
  kind: 31234, created_at: at, tags: [['d', d], ['k', '1']],
  content: NT.nip44.v2.encrypt(JSON.stringify({ kind: 1, pubkey: PK, created_at: at, tags: [], content: text }), NT.nip44.v2.utils.getConversationKey(SK, PK)),
});

test('drafts are read from the write relays as well as the private ones, each asked once', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  w.io.writeRelays = async () => ['wss://write.example', 'wss://PRIVATE.example/'];
  const asked = [];
  const real = w.io.query;
  w.io.query = async (relays, filter) => { if (filter.kinds[0] === 31234) asked.push(plain(relays)); return real(relays, filter); };
  const res = await w.controller.list(PK);
  assert.equal(res.status, 'ok');
  assert.deepEqual(asked, [['wss://private.example'], ['wss://write.example']], 'each relay asked on its own, the private ones first, a second spelling of one already named left out');
});

test('with no private relay list at all, the write relays are still read and another client\'s drafts open', async () => {
  const w = fakeWorld();
  w.relay.push(wispDraft('uuid-1', 'Written in the other app'));
  const res = await w.controller.list(PK);
  assert.equal(res.status, 'ok', 'no list is not a reason to read nothing');
  assert.deepEqual(plain(res.items.map((it) => it.draft.text)), ['Written in the other app']);
  assert.equal(res.unopenable, 0);
  assert.equal(res.items[0].wide, true);
  // Saving is another matter: it still wants a private list.
  await assert.rejects(() => w.controller.save(PK, { text: 'x', media: [] }), (e) => e.relayStatus === 'none');
});

test('nothing to read from, not even a write relay, says there are no private relays', async () => {
  const w = fakeWorld();
  w.io.writeRelays = async () => [];
  assert.equal((await w.controller.list(PK)).status, 'none');
});

test('a private relay list another client wrote, as {"relays": […]} or as urls, is read', () => {
  assert.deepEqual(plain(SC.parsePrivateRelayList('{"relays":["wss://a.example","wss://b.example"]}')), ['wss://a.example', 'wss://b.example']);
  assert.deepEqual(plain(SC.parsePrivateRelayList('["wss://a.example"]')), ['wss://a.example']);
  assert.deepEqual(plain(SC.parsePrivateRelayList('[["relay","wss://a.example"]]')), ['wss://a.example']);
  assert.throws(() => SC.parsePrivateRelayList('not json'));
  assert.throws(() => SC.parsePrivateRelayList('{"relays":"wss://a.example"}'));
  assert.throws(() => SC.parsePrivateRelayList('42'));
});

test('a draft another client blanked, which opens to an empty string, is deleted, not unopenable', async () => {
  const w = fakeWorld();
  w.relay.push(wispDraft('gone', 'x'));
  w.relay.push(wispDraft('kept', 'Still here', 61));
  const real = w.io.call;
  const blankCt = w.relay.find((e) => e.tags[0][1] === 'gone').content;
  w.io.call = async (msg) => (msg.type === 'SIDECAR_OWNER_DECRYPT' && msg.ciphertext === blankCt ? '' : real(msg));
  const res = await w.controller.list(PK);
  assert.deepEqual(plain(res.items.map((it) => it.draft.text)), ['Still here']);
  assert.equal(res.unopenable, 0);
});

test('deleting a draft read from the write relays blanks it there, and one saved here only where it was sent', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  w.relay.push(wispDraft('uuid-2', 'Other app'));
  const res = await w.controller.list(PK);
  const item = res.items[0];
  await w.controller.blank(PK, item);
  const wide = w.published[w.published.length - 1];
  assert.deepEqual(plain(wide.relays), ['wss://private.example', 'wss://write.example'], 'where it was read');
  assert.equal(wide.event.tags.find((tg) => tg[0] === 'd')[1], 'uuid-2');
  await w.controller.forget(PK, { text: 'mine', relay: { d: 'sidecar-9', k: 1, at: 4000000000 } });
  assert.deepEqual(plain(w.published[w.published.length - 1].relays), ['wss://private.example'], 'a draft saved here is blanked where it was sent');
  // Opened here, it keeps the mark, so posting it later blanks the other app's copy too.
  const opened = await w.controller.adopt(PK, item);
  assert.equal(w.store[opened.key].relay.wide, true);
});

// A relay that holds hundreds of drafts answers a limit with the newest, and a deleted draft's
// empty copy is one of them. Cut at one page, the empty copy of an old draft falls off the
// end while a relay that never heard of the delete still holds the live one.
test('every page of a relay is read, so a delete far back still wins over a stale copy elsewhere', async () => {
  const w = fakeWorld();
  const stale = wispDraft('stale', 'Deleted, but this relay never heard', 400);
  const blank = sign({ kind: 31234, created_at: 500, content: '', tags: [['d', 'stale'], ['k', '1']] });
  // 260 newer empty copies in front of the blank: more than one page of 200.
  const crowd = [];
  for (let i = 0; i < 260; i++) crowd.push(sign({ kind: 31234, created_at: 1000 + i, content: '', tags: [['d', 'old-' + i], ['k', '1']] }));
  const byRelay = {
    'wss://full.example': [blank, ...crowd],
    'wss://stale.example': [stale],
  };
  w.io.writeRelays = async () => Object.keys(byRelay);
  const asked = [];
  w.io.query = async (relays, filter) => {
    if (filter.kinds[0] !== 31234) return { events: [], answered: true, complete: true };
    asked.push({ url: relays[0], until: filter.until });
    const evs = (byRelay[relays[0]] || [])
      .filter((ev) => filter.until === undefined || ev.created_at <= filter.until)
      .sort((a, b) => b.created_at - a.created_at).slice(0, Math.min(filter.limit, 200));
    return { events: evs, answered: true, complete: true };
  };
  const res = await w.controller.list(PK);
  assert.equal(res.status, 'ok');
  assert.deepEqual(plain(res.items.map((it) => it.draft.text)), [], 'the draft that was deleted is not listed');
  assert.ok(asked.filter((a) => a.url === 'wss://full.example').length >= 2, 'the busy relay was asked for a second page');
  assert.ok(asked.some((a) => a.until !== undefined), 'asked from before the oldest event it had sent');
  assert.equal(asked.filter((a) => a.url === 'wss://stale.example').length, 1, 'a short answer ends it: the quiet relay is asked once');
});

test('a wrap that opens to an empty note is a deleted draft, not an empty row or an unopenable one', async () => {
  const w = fakeWorld();
  w.relay.push(wispDraft('gone', '', 70));
  w.relay.push(wispDraft('kept', 'Still here', 60));
  const res = await w.controller.list(PK);
  assert.deepEqual(plain(res.items.map((it) => it.draft.text)), ['Still here']);
  assert.equal(res.unopenable, 0);
});

// ---- pictures kept in this browser until the draft leaves it ----

test('a draft with staged pictures uploads them before it is saved to relays, and keeps their URLs', async () => {
  const staged = { localId: 'stA', isVideo: false, mime: 'image/png', alt: 'a cat', name: 'cat.png' };
  const w = fakeWorld({ store: { [PK]: { text: 'With a picture', media: [staged, { url: 'https://img.example/b.png', isVideo: false }], savedAt: 1 } } });
  w.relay.push(privateList(['wss://private.example']));
  const order = [];
  w.io.finalizeMedia = async (pubkey, media) => {
    order.push('upload:' + pubkey);
    assert.equal(w.published.length, 0, 'nothing went to the relays before the pictures were up');
    for (const m of media) if (m.localId) { m.url = 'https://up.example/' + m.localId + '.png'; m.mime = 'image/png'; delete m.localId; }
  };
  const ptr = await w.controller.saveEntry(PK, { key: PK, draft: w.store[PK] });
  assert.deepEqual(order, ['upload:' + PK], 'uploaded as the account the draft is saved for');
  assert.ok(ptr.d);
  // The copy on the relays opens on another machine with the picture's URL in it.
  const other = fakeWorld();
  other.relay.push(...w.relay);
  const res = await other.controller.list(PK);
  assert.deepEqual(plain(res.items[0].draft.media.map((m) => m.url)), ['https://up.example/stA.png', 'https://img.example/b.png']);
  assert.equal(res.items[0].draft.media[0].alt, 'a cat');
  // And the local slot points at the uploaded file now, so Post does not send it again.
  assert.equal(w.store[PK].media[0].url, 'https://up.example/stA.png');
  assert.equal(w.store[PK].media[0].localId, undefined);
  assert.equal(w.store[PK].media[0].alt, 'a cat');
});

test('an upload that fails stops the save; what went up before it stays on the local slot', async () => {
  const w = fakeWorld({ store: { [PK]: { text: 'Two', media: [{ localId: 'stA', isVideo: false }, { localId: 'stB', isVideo: false }], savedAt: 1 } } });
  w.relay.push(privateList(['wss://private.example']));
  w.io.finalizeMedia = async (pubkey, media) => {
    media[0].url = 'https://up.example/a.png';
    delete media[0].localId;
    throw new Error('Upload failed (500)');
  };
  await assert.rejects(w.controller.saveEntry(PK, { key: PK, draft: w.store[PK] }), /Upload failed/);
  assert.equal(w.published.length, 0, 'no draft without its pictures');
  assert.equal(w.store[PK].media[0].url, 'https://up.example/a.png');
  assert.equal(w.store[PK].media[1].localId, 'stB');
});

test('a staged picture never reaches the relays by another route', async () => {
  const w = fakeWorld({ store: { [PK]: { text: 'x', media: [{ localId: 'stA', isVideo: false }], savedAt: 1 } } });
  w.relay.push(privateList(['wss://private.example']));
  await assert.rejects(w.controller.save(PK, w.store[PK], null), /Upload the pictures/);
  // Without an uploader the save is refused rather than sent missing the picture.
  await assert.rejects(w.controller.saveEntry(PK, { key: PK, draft: w.store[PK] }), /Upload the pictures/);
  assert.equal(w.published.length, 0);
});

// ---- recipes and articles ----
//
// Zap Cooking keeps recipe and article drafts on relays as kind 30023 in the same wrap. These
// were counted as "kinds Sidecar does not draft yet" while Sidecar's own never left the
// browser, so the two apps' lists had nothing in common.

const EV = core.window.SidecarLongformEvents;
const sealedAs = (inner, { d, type, at = 50, k = 30023 }) => sign({ kind: 31234, created_at: at,
  tags: [['d', d], ['k', String(k)], ...(type ? [['draft-type', type]] : [])],
  content: inner === '' ? '' : NT.nip44.v2.encrypt(JSON.stringify(inner), NT.nip44.v2.utils.getConversationKey(SK, PK)) });
// As their app writes one (src/lib/nip37DraftService.ts, buildRecipeMarkdown and buildRecipeTags).
const THEIRS = {
  kind: 30023, created_at: 50, pubkey: PK,
  content: ['Bright and quick.', '', "## Chef's Notes", 'Use ripe tomatoes.', '', '## Ingredients', '- 1 cup orzo', '- 2 tomatoes', '',
    '## Directions', '1. Boil the orzo.', '2. Add the rest.', '', '## Wine', 'Something white.'].join('\n'),
  tags: [['r', 'https://example.com/soup'], ['title', 'Tomato Orzo Soup'], ['image', 'https://example.com/a.jpg'], ['image', 'https://example.com/b.jpg'],
    ['t', 'zapcooking-main dish'], ['t', 'zapcooking-soup'], ['preptime', '10 min'], ['cooktime', '20 min'], ['servings', '4']],
};
const RECIPE = { title: 'Dip', summary: 'Creamy.', photos: [{ url: 'https://example.com/dip.jpg', alt: 'A bowl' }], notes: 'Chill it.\n\nServe cold.',
  prep: '5 min', cook: '10 min', servings: '6', ingredients: ['1 cup cream', '2 oz parmesan'], directions: ['Mix.', 'Chill\nfor an hour.'],
  categories: ['Main Dish'], source: 'https://example.com/dip', savedAt: 7 };

test('a recipe draft from Zap Cooking opens with every part in its field', () => {
  const { kind, draft: { keep, ...draft } } = plain(EV.longformDraft(THEIRS, 'recipe'));
  assert.equal(kind, 'recipe');
  assert.deepEqual(keep, { content: THEIRS.content }); // a section with no field here: its text as it was
  assert.deepEqual(draft, {
    title: 'Tomato Orzo Soup', summary: 'Bright and quick.',
    photos: [{ url: 'https://example.com/a.jpg' }, { url: 'https://example.com/b.jpg' }],
    notes: 'Use ripe tomatoes.\n\n**Wine**\nSomething white.', // no field of ours: kept in the notes
    prep: '10 min', cook: '20 min', servings: '4',
    ingredients: ['1 cup orzo', '2 tomatoes'], directions: ['Boil the orzo.', 'Add the rest.'],
    categories: ['main dish', 'soup'], source: 'https://example.com/soup',
  });
  // Without the tag it is known by what it holds, and an article is not taken for one.
  assert.equal(EV.longformDraft(THEIRS, '').kind, 'recipe');
  assert.equal(EV.longformDraft({ kind: 30023, content: '# Hi', tags: [['title', 'x']] }, '').kind, 'article');
});

test('a recipe and an article saved from here come back the same', () => {
  const back = plain(EV.longformDraft(EV.recipeDraftEvent(RECIPE, 9, SC.imetaTagsForMedia ? SC.imetaTagsForMedia(RECIPE.photos) : []), 'recipe')).draft;
  const { savedAt: _s, ...want } = RECIPE;
  assert.deepEqual({ ...back, photos: back.photos.map((p) => p.url) }, { ...want, photos: ['https://example.com/dip.jpg'], directions: ['Mix.', 'Chill for an hour.'], categories: ['main dish'] });
  const art = { title: 'T', summary: 'S', cover: [{ url: 'https://example.com/c.jpg' }], topics: ['nostr', 'food'], body: '# One\n\n## Ingredients\n\nText', editOf: 'my-piece', editPublishedAt: '123' };
  assert.deepEqual(plain(EV.longformDraft(EV.articleDraftEvent(art, 9), 'article')).draft, art);
});

// A draft that updates a published recipe, with the parts only their app reads.
const THEIR_TAGS = [['published_at', '1700000000'], ['d', 'tomato-orzo-soup'],
  ['zapcooking-exact', '{"otherSections":[{"after":"directions","text":"## Story\\nMine."}]}', 'ab'.repeat(32)], ['later', 'x', 'y'], ['t', 'dinner']];
const UPDATES = { ...THEIRS, tags: [...THEIRS.tags.slice(0, 1), ...THEIR_TAGS, ...THEIRS.tags.slice(1), ['client', 'Zap Cooking']] };
const has = (ev, tg) => ev.tags.some((x) => JSON.stringify(x) === JSON.stringify(tg));

test('what only the other app reads goes back as it came', async () => {
  const w = fakeWorld({ store: {} });
  w.relay.push(privateList(['wss://private.example']));
  w.relay.push(sealedAs(UPDATES, { d: 'draft_1', type: 'recipe' }));
  const key = NT.nip44.v2.utils.getConversationKey(SK, PK);
  const sent = () => JSON.parse(NT.nip44.v2.decrypt(w.published.at(-1).event.content, key));
  const { items: [item] } = await w.controller.list(PK);
  assert.equal(EV.updatesPublished(item.draft), true);
  await w.controller.adoptLongform(PK, item);
  await w.controller.saveLongform(PK, { kind: 'recipe' });
  let out = sent();
  for (const tg of THEIR_TAGS) assert.ok(has(out, tg), tg[0]);
  assert.equal(out.pubkey, PK);
  assert.equal(out.content, THEIRS.content, 'text nobody changed was written again');
  assert.ok(!has(out, ['client', 'Zap Cooking']));

  // Changed, set aside, picked again and saved twice: still there, and only once.
  let mine = w.store[PK];
  mine.recipe.ingredients.push('Salt');
  mine.aside = [{ ...RECIPE, kind: 'recipe', id: '1' }];
  SC.pickLongform(mine, '1', 2);
  assert.equal(EV.updatesPublished(mine.recipe), false);
  SC.pickLongform(mine, mine.aside[0].id, 3);
  assert.equal(mine.recipe.title, 'Tomato Orzo Soup');
  await w.controller.saveLongform(PK, { kind: 'recipe' });
  await w.controller.saveLongform(PK, { kind: 'recipe' });
  out = sent();
  assert.match(out.content, /- 2 tomatoes\n- Salt\n/);
  for (const name of ['d', 'published_at', 'zapcooking-exact', 'later', 'title', 'r']) assert.equal(out.tags.filter((x) => x[0] === name).length, 1, name);
  w.controller.forgetOpened();
  assert.deepEqual(plain((await w.controller.list(PK)).items[0].draft.keep.tags), THEIR_TAGS);
});

test('text the form changed is written again, each part on its own', () => {
  const { draft } = EV.longformDraft({ ...UPDATES, content: '## Details\n- Prep time: 5 min\n\n' + THEIRS.content + '\nOriginal recipe: https://example.com/soup' }, 'recipe');
  draft.prep = '5 min';
  const save = (o) => EV.recipeDraftEvent({ ...draft, ...o }, 9).content;
  assert.equal(save({}), draft.keep.content);
  assert.equal(save({ title: 'New name', photos: [] }), draft.keep.content);
  for (const o of [{ summary: 'x' }, { notes: 'x' }, { ingredients: [] }, { directions: ['x'] }, { prep: '' }, { source: '' }]) {
    assert.notEqual(save(o), draft.keep.content, JSON.stringify(o));
  }
});

test('only a draft from a published recipe is held back, and an article keeps its own extras', () => {
  assert.equal(EV.updatesPublished(RECIPE), false);
  assert.equal(EV.updatesPublished(undefined), false);
  assert.equal(EV.updatesPublished(EV.longformDraft(THEIRS, 'recipe').draft), false);
  assert.equal(EV.updatesPublished(EV.longformDraft({ ...THEIRS, tags: [...THEIRS.tags, ['d', 'planned']] }, 'recipe').draft), false);
  const extras = [['d', 'my-slug'], ['t', 'zapreads'], ['zapcooking-format', 'markdown'], ['imeta', 'url https://example.com/in-the-text.jpg', 'alt A pan']];
  const ev = { kind: 30023, content: 'Hi', tags: [['title', 'T'], ['image', 'https://example.com/c.jpg'], ['imeta', 'url https://example.com/c.jpg', 'alt C'], ['t', 'food'], ...extras] };
  const { draft } = EV.longformDraft(ev, 'article');
  assert.deepEqual(plain(draft.keep.tags), extras);
  assert.deepEqual(plain(draft.topics), ['food']);
  const out = EV.articleDraftEvent(draft, 9, [['imeta', 'url https://example.com/c.jpg', 'alt C']]);
  for (const tg of extras) assert.ok(has(out, tg), tg[0]);
  // One being edited has its address in the form already.
  const edit = EV.longformDraft({ ...ev, tags: [...ev.tags, ['published_at', '5']] }, 'article').draft;
  assert.equal(EV.articleDraftEvent(edit, 9).tags.filter((x) => x[0] === 'd').length, 1);
});

test('Zap Cooking can read a recipe saved from here', () => {
  // Their parser's rules: a section starts at its heading, one "- " line per ingredient and one
  // numbered line per step, and anything else in those two is dropped.
  const ev = plain(EV.recipeDraftEvent(RECIPE, 9));
  const out = { summary: [], notes: [], ingredients: [], directions: [] };
  let at = 'summary';
  for (const line of ev.content.split('\n')) {
    const low = line.toLowerCase().trim();
    if (low.startsWith("## chef's notes")) at = 'notes';
    else if (low.startsWith('## ingredients')) at = 'ingredients';
    else if (low.startsWith('## directions')) at = 'directions';
    else if (at === 'ingredients') { if (line.startsWith('- ')) out.ingredients.push(line.slice(2)); }
    else if (at === 'directions') { const m = line.match(/^\d+[.)]\s*(.+)/); if (m) out.directions.push(m[1]); }
    else if (line.trim()) out[at].push(line);
  }
  assert.deepEqual(out, { summary: ['Creamy.'], notes: ['Chill it.', 'Serve cold.'], ingredients: RECIPE.ingredients, directions: ['Mix.', 'Chill for an hour.'] });
  assert.deepEqual(ev.tags.filter((tg) => tg[0] !== 'image'), [['r', 'https://example.com/dip'], ['title', 'Dip'], ['t', 'zapcooking-main dish'],
    ['preptime', '5 min'], ['cooktime', '10 min'], ['servings', '6']]);
});

test('recipe drafts on the relays are listed, and a deleted one is not', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  w.relay.push(sealedAs(THEIRS, { d: 'draft_1', type: 'recipe', at: 50 }));
  w.relay.push(sealedAs({ kind: 30023, content: 'Words', tags: [['title', 'Piece']] }, { d: 'draft_2', type: 'article', at: 60 }));
  w.relay.push(sealedAs(THEIRS, { d: 'draft_3', type: 'recipe', at: 50 }), sealedAs('', { d: 'draft_3', type: 'recipe', at: 70 }));
  const res = await w.controller.list(PK);
  assert.deepEqual(plain(res.items.map((it) => [it.d, it.longform, it.draft.title])), [['draft_2', 'article', 'Piece'], ['draft_1', 'recipe', 'Tomato Orzo Soup']]);
  assert.equal(res.otherKinds, 0);
});

test('opening one sets the recipe being written aside, and saving it goes back where Zap Cooking reads it', async () => {
  const w = fakeWorld({ store: { [PK]: { recipe: { ...RECIPE }, article: { title: 'Mine', body: 'x', savedAt: 3 }, thread: { keep: 1 } } } });
  w.relay.push(privateList(['wss://private.example']));
  w.relay.push(sealedAs(THEIRS, { d: 'draft_1', type: 'recipe', at: 50 }));
  // Only the write relay holds it: their app did not know of the private one.
  const query = w.io.query;
  w.io.query = async (relays, filter) => (filter.kinds[0] === 31234 && !relays.includes('wss://write.example') ? { events: [], answered: true, complete: true } : query(relays, filter));
  const { items: [item] } = await w.controller.list(PK);
  assert.deepEqual(plain(await w.controller.adoptLongform(PK, item)), { kind: 'recipe', shelved: true });
  let mine = w.store[PK];
  assert.equal(mine.recipe.title, 'Tomato Orzo Soup');
  assert.equal(mine.recipe.relay.d, 'draft_1');
  assert.deepEqual(mine.aside.map((d) => [d.kind, d.title]), [['recipe', 'Dip']]);
  assert.equal(mine.article.title, 'Mine');
  assert.deepEqual(mine.thread, { keep: 1 });

  mine.recipe.title = 'Tomato Orzo Soup, mine';
  await w.io.call({ type: 'SIDECAR_SECRET_SET', store: 'longform', value: w.store });
  await w.controller.saveLongform(PK, { kind: 'recipe' });
  const sent = w.published.at(-1);
  assert.ok(sent.relays.includes('wss://write.example') && sent.relays.includes('wss://private.example'), sent.relays.join());
  assert.deepEqual(plain(sent.event.tags.slice(0, 3)), [['d', 'draft_1'], ['k', '30023'], ['draft-type', 'recipe']]);
  assert.ok(sent.event.created_at > 50);

  // Picked again, the one set aside changes places with it.
  mine = plain(w.store[PK]);
  assert.equal(SC.pickLongform(mine, mine.aside[0].id, 99), 'recipe');
  assert.equal(mine.recipe.title, 'Dip');
  assert.deepEqual(plain(mine.aside.map((d) => [d.title, d.relay.d])), [['Tomato Orzo Soup, mine', 'draft_1']]);
});

test('one started here is saved to the private relays only', async () => {
  const w = fakeWorld({ store: { [PK]: { recipe: { ...RECIPE } } } });
  w.relay.push(privateList(['wss://private.example']));
  await w.controller.saveLongform(PK, { kind: 'recipe' });
  assert.deepEqual(plain(w.published.at(-1).relays), ['wss://private.example']);
  assert.equal(w.store[PK].recipe.relay.type, 'recipe');
  await w.controller.forget(PK, w.store[PK].recipe);
  const blank = w.published.at(-1).event;
  assert.equal(blank.content, '');
  assert.deepEqual(plain(blank.tags.filter((tg) => tg[0] === 'draft-type')), [['draft-type', 'recipe']]);
});

test('a recipe deleted in the other app keeps its words here only where they were changed', () => {
  const same = { ...RECIPE, kind: 'recipe', id: '1', relay: { d: 'a', at: 5, sum: SC.longformSum(RECIPE) } };
  const edited = { ...RECIPE, title: 'New', kind: 'recipe', id: '2', relay: { d: 'b', at: 5, sum: SC.longformSum(RECIPE) } };
  const mine = { recipe: { ...RECIPE, relay: { d: 'c', at: 5 } }, aside: [same, edited] };
  assert.equal(SC.reconcileLongform(mine, [{ d: 'a', at: 9 }, { d: 'b', at: 9 }, { d: 'c', at: 9 }]), 3);
  assert.equal(mine.recipe.relay, undefined);
  assert.equal(mine.recipe.title, 'Dip');
  assert.deepEqual(plain(mine.aside.map((d) => [d.title, !!d.relay])), [['New', false]]);
});

test('a note Zap Cooking wrote back as a recipe is listed, opened and saved as the note it was', async () => {
  const w = fakeWorld({ store: {} });
  w.relay.push(privateList(['wss://private.example']));
  const bare = (content, tags = []) => ({ kind: 30023, content, tags });
  w.relay.push(sealedAs(bare('Dark Wisp FTW\n'), { d: '7f3c9a', type: 'recipe', at: 90 }));
  w.relay.push(sealedAs(bare('There is no app\nfor everything.\n'), { d: 'sidecar-1792000000-a1b2c3', type: 'recipe', at: 80 }));
  // Real recipes, however little is in them yet.
  w.relay.push(sealedAs(bare('Only a summary\n'), { d: 'draft_1792000000000_abc1234', type: 'recipe', at: 70 }));
  w.relay.push(sealedAs(bare('## Ingredients\n- water\n'), { d: 'other-1', type: 'recipe', at: 60 }));
  w.relay.push(sealedAs(bare('', [['title', 'Soup']]), { d: 'other-2', type: 'recipe', at: 50 }));
  const { items } = await w.controller.list(PK);
  assert.deepEqual(plain(items.map((it) => [it.longform || 'note', it.draft.text || it.draft.title || it.draft.summary || it.draft.ingredients[0]])), [
    ['note', 'Dark Wisp FTW'], ['note', 'There is no app\nfor everything.'], ['recipe', 'Only a summary'], ['recipe', 'water'], ['recipe', 'Soup']]);
  await w.controller.save(PK, { text: 'Dark Wisp FTW!', media: [] }, { d: items[0].d, k: items[0].k, at: items[0].at });
  const tags = plain(w.published.at(-1).event.tags);
  assert.deepEqual(tags.slice(0, 2), [['d', '7f3c9a'], ['k', '1']]);
  assert.ok(!tags.some((tg) => tg[0] === 'draft-type'));
});

test('a recipe begun here with only a summary stays a recipe', async () => {
  const w = fakeWorld({ store: { [PK]: { recipe: { title: '', summary: 'An idea', photos: [], ingredients: [], directions: [], categories: [] } } } });
  w.relay.push(privateList(['wss://private.example']));
  const ptr = await w.controller.saveLongform(PK, { kind: 'recipe' });
  assert.match(ptr.d, /^sidecar-recipe-/);
  w.controller.forgetOpened();
  assert.deepEqual(plain((await w.controller.list(PK)).items.map((it) => [it.longform, it.draft.summary])), [['recipe', 'An idea']]);
});

test('a draft with no kind inside is read by the wrap, and an empty one is not listed or counted', async () => {
  const w = fakeWorld();
  w.relay.push(privateList(['wss://private.example']));
  // As one client writes them: the kind on the wrap only.
  w.relay.push(sealedAs({ content: 'Kept', tags: [] }, { d: 'a', k: 1, at: 90 }));
  w.relay.push(sealedAs({ content: '', tags: [] }, { d: 'b', k: 1, at: 80 }));
  w.relay.push(sealedAs({ content: '', tags: [['title', 'Soup']] }, { d: 'draft_1_a', type: 'recipe', at: 70 }));
  // One that names another kind is still not opened.
  w.relay.push(sealedAs({ kind: 7, content: '+', tags: [] }, { d: 'c', k: 1, at: 60 }));
  const res = await w.controller.list(PK);
  assert.deepEqual(plain(res.items.map((it) => [it.d, it.k, it.draft.text || it.draft.title])), [['a', 1, 'Kept'], ['draft_1_a', 30023, 'Soup']]);
  assert.equal(res.unopenable, 1);
});
