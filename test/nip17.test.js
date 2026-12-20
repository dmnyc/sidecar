'use strict';

// Unit tests for NIP-17 / NIP-59 Private Direct Messages (nip17.js + signer.js).
// Covers:
//   - Three-layer NIP-59 crypto round-trip (1:1, self-DM, multi-p group DM)
//   - Ephemeral wrap keys, randomized timestamps [now - 2 days, now], absence of NIP-70 '-' tag
//   - SidecarSigner.getConversationKey cache reuse without polluting cache with ephemeral keys
//   - Strict unwrap verification (wrap sig, seal sig, impersonation, rumor id, non-participant, wrong kind)
//   - kind:10050 DM relay list parsing, building, private-address filtering, and delivery/inbox fallbacks
//   - Multi-relay deduplication (seenWrapIds + canonical rumor.id)
//   - Unread tracking with watermark + readIds (same-second messages never swallowed)
//   - Recipient input parsing (npub, nprofile with relay hints, nostr:, hex) and candidate filtering

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function loadNip17Context() {
  const ctx = vm.createContext({
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    URL,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Uint8Array,
    Uint32Array,
  });
  ctx.self = ctx;
  ctx.window = ctx;
  ctx.globalThis = ctx;
  for (const file of ['nostr-tools.js', 'relay-policy.js', 'signer.js', 'nip17.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
  }
  const parseInRealm = vm.runInContext('JSON.parse', ctx);
  return {
    NT: ctx.NostrTools,
    POLICY: ctx.SidecarRelayPolicy,
    SIGNER: ctx.SidecarSigner,
    NIP17: ctx.SidecarNip17,
    inRealm: (v) => parseInRealm(JSON.stringify(v)),
  };
}

const plain = (v) => JSON.parse(JSON.stringify(v));

function makeKeypair(NT, hexByte) {
  const sk = new Uint8Array(32).fill(hexByte);
  const pk = NT.getPublicKey(sk);
  return { sk, pk };
}

test('1:1 NIP-17 round-trip: wraps for recipient and self, randomized timestamps, no NIP-70 tag', () => {
  const { NT, NIP17, inRealm } = loadNip17Context();
  const alice = makeKeypair(NT, 0x11);
  const bob = makeKeypair(NT, 0x22);
  const now = 1750000000;

  const built = NIP17.buildDirectMessageWraps({
    senderPrivBytes: alice.sk,
    senderPubkey: alice.pk,
    recipientPubkeys: [bob.pk],
    content: 'Hello Bob — private NIP-17!',
    createdAt: now,
    now,
  });

  // Canonical kind:14 rumor (unsigned).
  assert.equal(built.rumor.kind, 14);
  assert.equal(built.rumor.pubkey, alice.pk);
  assert.equal(built.rumor.sig, undefined);
  assert.equal(built.rumor.created_at, now);
  assert.deepEqual(plain(built.rumor.tags), [['p', bob.pk]]);
  assert.equal(built.rumor.id, NT.getEventHash(inRealm({
    pubkey: alice.pk,
    created_at: now,
    kind: 14,
    tags: [['p', bob.pk]],
    content: 'Hello Bob — private NIP-17!',
  })));

  // Recipient wrap + self-copy wrap.
  assert.equal(built.recipientWraps.length, 1);
  assert.equal(built.recipientWraps[0].targetPubkey, bob.pk);
  const recWrap = built.recipientWraps[0].wrap;
  const selfWrap = built.selfWrap;

  for (const [label, wrap, targetPk] of [['recipient', recWrap, bob.pk], ['self', selfWrap, alice.pk]]) {
    assert.equal(wrap.kind, 1059, label + ' kind');
    assert.ok(NT.verifyEvent(wrap), label + ' outer signature valid');
    assert.notEqual(wrap.pubkey, alice.pk, label + ' uses fresh ephemeral key');
    assert.notEqual(wrap.pubkey, bob.pk, label + ' ephemeral key != peer');
    assert.deepEqual(plain(wrap.tags), [['p', targetPk]], label + ' tagged with p only');
    assert.ok(!wrap.tags.some((t) => t[0] === '-'), label + ' must NOT include NIP-70 "-" tag');
    assert.ok(wrap.created_at >= now - NIP17.TWO_DAYS_SEC && wrap.created_at <= now,
      label + ' randomized timestamp within [now - 2 days, now]');
    assert.ok(!wrap.content.includes('Hello Bob'), label + ' content is encrypted');
  }
  assert.notEqual(recWrap.pubkey, selfWrap.pubkey, 'distinct ephemeral keys for recipient and self wraps');

  // Bob unwraps recipientWrap; Alice unwraps selfWrap (e.g. on another device).
  const bobView = NIP17.unwrapGiftWrap(recWrap, bob.sk, bob.pk);
  const aliceView = NIP17.unwrapGiftWrap(selfWrap, alice.sk, alice.pk);

  assert.equal(bobView.id, built.rumor.id);
  assert.equal(bobView.pubkey, alice.pk);
  assert.equal(bobView.content, 'Hello Bob — private NIP-17!');
  assert.equal(bobView.created_at, now);
  assert.equal(bobView.threadId, alice.pk);
  assert.equal(bobView.isGroup, false);

  assert.equal(aliceView.id, built.rumor.id);
  assert.equal(aliceView.pubkey, alice.pk);
  assert.equal(aliceView.content, 'Hello Bob — private NIP-17!');
  assert.equal(aliceView.threadId, bob.pk);
  assert.equal(aliceView.isGroup, false);
});

test('self-DM emits only selfWrap and uses self pubkey as threadId', () => {
  const { NT, NIP17 } = loadNip17Context();
  const alice = makeKeypair(NT, 0x33);
  const built = NIP17.buildDirectMessageWraps({
    senderPrivBytes: alice.sk,
    senderPubkey: alice.pk,
    recipientPubkeys: [alice.pk],
    content: 'Note to myself',
  });
  assert.equal(built.recipientWraps.length, 0);
  const unwrapped = NIP17.unwrapGiftWrap(built.selfWrap, alice.sk, alice.pk);
  assert.equal(unwrapped.threadId, alice.pk);
  assert.equal(unwrapped.isGroup, false);
  assert.equal(unwrapped.content, 'Note to myself');
});

test('multi-p group DM unwraps cleanly with deterministic shared group threadId', () => {
  const { NT, NIP17 } = loadNip17Context();
  const alice = makeKeypair(NT, 0x41);
  const bob = makeKeypair(NT, 0x42);
  const carol = makeKeypair(NT, 0x43);

  const built = NIP17.buildDirectMessageWraps({
    senderPrivBytes: alice.sk,
    senderPubkey: alice.pk,
    recipientPubkeys: [bob.pk, carol.pk],
    content: 'Group hello!',
    subject: 'Project Alpha',
  });

  assert.equal(built.recipientWraps.length, 2);
  const bobView = NIP17.unwrapGiftWrap(built.recipientWraps[0].wrap, bob.sk, bob.pk);
  const carolView = NIP17.unwrapGiftWrap(built.recipientWraps[1].wrap, carol.sk, carol.pk);
  const aliceView = NIP17.unwrapGiftWrap(built.selfWrap, alice.sk, alice.pk);

  assert.equal(bobView.isGroup, true);
  assert.equal(bobView.subject, 'Project Alpha');
  assert.equal(bobView.threadId, carolView.threadId);
  assert.equal(bobView.threadId, aliceView.threadId);
  assert.ok(bobView.threadId.startsWith('group:'));
  assert.deepEqual(plain(bobView.participants), [alice.pk, bob.pk, carol.pk].sort());
});

test('SidecarSigner.getConversationKey integrates cleanly for seal encryption/decryption', () => {
  const { NT, SIGNER, NIP17 } = loadNip17Context();
  const alice = makeKeypair(NT, 0x51);
  const bob = makeKeypair(NT, 0x52);
  let calls = 0;
  const aliceConv = (peer) => { calls++; return SIGNER.getConversationKey(alice.sk, alice.pk, peer); };
  const bobConv = (peer) => SIGNER.getConversationKey(bob.sk, bob.pk, peer);

  const built = NIP17.buildDirectMessageWraps({
    senderPrivBytes: alice.sk,
    senderPubkey: alice.pk,
    recipientPubkeys: [bob.pk],
    content: 'Cached conv key test',
    getConvKey: aliceConv,
  });
  assert.equal(calls, 2, 'called once for bob seal and once for self seal, never for ephemeral wraps');

  const msg = NIP17.unwrapGiftWrap(built.recipientWraps[0].wrap, bob.sk, bob.pk, { getConvKey: bobConv });
  assert.equal(msg.content, 'Cached conv key test');
  // Re-calling returns the identical cached Uint8Array reference.
  assert.strictEqual(SIGNER.getConversationKey(bob.sk, bob.pk, alice.pk), SIGNER.getConversationKey(bob.sk, bob.pk, alice.pk));
});

test('unwrapGiftWrap strictly rejects impersonation, bad signatures, tampered rumor id, and non-participants', () => {
  const { NT, NIP17, inRealm } = loadNip17Context();
  const alice = makeKeypair(NT, 0x61);
  const bob = makeKeypair(NT, 0x62);
  const mallory = makeKeypair(NT, 0x63);

  // 1. Impersonation: Mallory signs kind:13 seal claiming rumor.pubkey === alice.pk
  const forgedRumor = NIP17.createRumor({
    senderPubkey: alice.pk,
    recipientPubkeys: [bob.pk],
    content: 'Impersonated message',
  });
  const forgedSeal = NIP17.createSeal(forgedRumor, mallory.sk, bob.pk);
  const forgedWrap = NIP17.createGiftWrap(forgedSeal, bob.pk);
  assert.throws(
    () => NIP17.unwrapGiftWrap(forgedWrap, bob.sk, bob.pk),
    /Impersonation rejected/
  );

  // 2. Tampered outer gift-wrap signature (even when spread-copied from finalized wrap)
  const legit = NIP17.buildDirectMessageWraps({
    senderPrivBytes: alice.sk,
    senderPubkey: alice.pk,
    recipientPubkeys: [bob.pk],
    content: 'Legit',
  });
  const badWrapSig = { ...legit.recipientWraps[0].wrap, sig: '00'.repeat(64) };
  assert.throws(
    () => NIP17.unwrapGiftWrap(badWrapSig, bob.sk, bob.pk),
    /Invalid gift wrap signature/
  );

  // 3. Tampered inner seal signature
  const legitRumor = NIP17.createRumor({ senderPubkey: alice.pk, recipientPubkeys: [bob.pk], content: 'Hi' });
  const badSeal = { ...NIP17.createSeal(legitRumor, alice.sk, bob.pk), sig: 'ff'.repeat(64) };
  const wrapWithBadSeal = NIP17.createGiftWrap(badSeal, bob.pk);
  assert.throws(
    () => NIP17.unwrapGiftWrap(wrapWithBadSeal, bob.sk, bob.pk),
    /Invalid seal signature/
  );

  // 4. Tampered canonical rumor.id
  const tamperedRumor = { ...legitRumor, id: 'aa'.repeat(32) };
  const sealWithBadRumorId = NIP17.createSeal(tamperedRumor, alice.sk, bob.pk);
  const wrapWithBadRumorId = NIP17.createGiftWrap(sealWithBadRumorId, bob.pk);
  assert.throws(
    () => NIP17.unwrapGiftWrap(wrapWithBadRumorId, bob.sk, bob.pk),
    /Invalid rumor id/
  );

  // 5. Non-participant: rumor is addressed only to Mallory, wrapped to Bob
  const nonPartRumor = NIP17.createRumor({
    senderPubkey: alice.pk,
    recipientPubkeys: [mallory.pk],
    content: 'Not for Bob',
  });
  const nonPartSeal = NIP17.createSeal(nonPartRumor, alice.sk, bob.pk);
  const nonPartWrap = NIP17.createGiftWrap(nonPartSeal, bob.pk);
  assert.throws(
    () => NIP17.unwrapGiftWrap(nonPartWrap, bob.sk, bob.pk),
    /not a participant/
  );

  // 6. Wrong outer event kind
  const wrongKind = NT.finalizeEvent(inRealm({ kind: 1, created_at: 1700000000, tags: [], content: 'nope' }), alice.sk);
  assert.throws(
    () => NIP17.unwrapGiftWrap(wrongKind, bob.sk, bob.pk),
    /Expected kind 1059/
  );
});

test('kind:10050 DM relay parsing, building, private-address filtering, and routing fallbacks', () => {
  const { NIP17, POLICY } = loadNip17Context();

  const tags = [
    ['relay', 'wss://Inbox.Example.com/'],
    ['relay', 'wss://inbox.example.com'],
    ['relay', 'ws://127.0.0.1:7777'],
    ['relay', 'wss://192.168.1.5'],
    ['relay', 'wss://secret.onion'],
    ['relay', 'https://not-a-relay.example'],
    ['r', 'wss://ignored-wrong-tag.example'],
  ];

  // Peer parsing filters private/local/ws:// addresses by default.
  assert.deepEqual(plain(NIP17.parseDmRelays(tags)), ['wss://inbox.example.com']);
  // Owner parsing can opt in to allowPrivate for self-hosted / local test relays.
  assert.deepEqual(plain(NIP17.parseDmRelays(tags, { allowPrivate: true })), [
    'wss://inbox.example.com',
    'ws://127.0.0.1:7777',
    'wss://192.168.1.5',
    'wss://secret.onion',
  ]);

  const ev = NIP17.buildDmRelayEvent(['wss://dm1.example.com/', 'wss://dm2.example.com', 'wss://dm1.example.com'], 1750000123);
  assert.equal(ev.kind, 10050);
  assert.equal(ev.created_at, 1750000123);
  assert.equal(ev.content, '');
  assert.deepEqual(plain(ev.tags), [
    ['relay', 'wss://dm1.example.com'],
    ['relay', 'wss://dm2.example.com'],
  ]);

  // Delivery routing priority: 10050 -> 10002 -> fallback.
  assert.deepEqual(plain(NIP17.resolveDeliveryRelays({
    peerDmRelays: ['wss://peer-dm.example.com'],
    peerNip65Read: ['wss://peer-read.example.com'],
    fallbackRelays: ['wss://fallback.example.com'],
    isPrivateAddress: POLICY.isPrivateAddress,
  })), { relays: ['wss://peer-dm.example.com'], source: '10050' });

  assert.deepEqual(plain(NIP17.resolveDeliveryRelays({
    peerDmRelays: ['ws://127.0.0.1:9999'], // rejected private address -> falls back to 10002
    peerNip65Read: ['wss://peer-read.example.com'],
    fallbackRelays: ['wss://fallback.example.com'],
    isPrivateAddress: POLICY.isPrivateAddress,
  })), { relays: ['wss://peer-read.example.com'], source: '10002' });

  assert.deepEqual(plain(NIP17.resolveDeliveryRelays({
    peerDmRelays: [],
    peerNip65Read: [],
    fallbackRelays: ['wss://fallback.example.com'],
    isPrivateAddress: POLICY.isPrivateAddress,
  })), { relays: ['wss://fallback.example.com'], source: 'fallback' });

  // Inbox routing priority: own 10050 -> own 10002 -> configured.
  assert.deepEqual(plain(NIP17.resolveInboxRelays({
    ownDmRelays: ['ws://127.0.0.1:8888'],
    ownNip65Read: ['wss://read.example.com'],
    configuredRead: ['wss://cfg.example.com'],
  })), { relays: ['ws://127.0.0.1:8888'], source: '10050' });

  assert.deepEqual(plain(NIP17.resolveInboxRelays({
    ownDmRelays: [],
    ownNip65Read: ['wss://read.example.com'],
    configuredRead: ['wss://cfg.example.com'],
  })), { relays: ['wss://read.example.com'], source: '10002' });
});

test('multi-relay deduplication and watermark + readIds same-second unread tracking', () => {
  const { NT, NIP17 } = loadNip17Context();
  const me = makeKeypair(NT, 0x71).pk;
  const peer = makeKeypair(NT, 0x72).pk;

  let store = NIP17.emptyAccountStore();

  // Two messages from peer in the EXACT same second (t = 1000), plus one sent by me.
  const m1 = { id: 'a'.repeat(64), pubkey: peer, created_at: 1000, threadId: peer, participants: [me, peer].sort(), content: 'First' };
  const m2 = { id: 'b'.repeat(64), pubkey: peer, created_at: 1000, threadId: peer, participants: [me, peer].sort(), content: 'Second same-second' };
  const mOwn = { id: 'c'.repeat(64), pubkey: me, created_at: 1001, threadId: peer, participants: [me, peer].sort(), content: 'My reply' };

  // Deliver m1 twice (e.g. from two different relays with different wrapIds).
  let res = NIP17.mergeMessages(store, [m1, m1]);
  store = NIP17.recordSeenWrapIds(res.store, ['wrap-1', 'wrap-2', 'wrap-1']);
  assert.equal(res.added.length, 1);
  assert.equal(store.messages.length, 1);
  assert.deepEqual(plain(store.seenWrapIds), ['wrap-1', 'wrap-2']);
  assert.equal(NIP17.countTotalUnread(store, me), 1);

  // Mark thread read after seeing m1 (watermark = 1000, readIds = [m1.id]).
  store = NIP17.markThreadRead(store, peer, me);
  assert.equal(store.threads[peer].watermark, 1000);
  assert.deepEqual(plain(store.threads[peer].readIds), [m1.id]);
  assert.equal(NIP17.countTotalUnread(store, me), 0);

  // Now m2 arrives with the EXACT SAME created_at === 1000, plus own message mOwn.
  // Because readIds only contains m1.id, m2 MUST still count as unread (never swallowed),
  // while mOwn (sent by me) is NEVER counted unread.
  res = NIP17.mergeMessages(store, [m2, mOwn]);
  store = res.store;
  assert.equal(res.added.length, 2);
  assert.equal(NIP17.countTotalUnread(store, me), 1);
  assert.equal(NIP17.isMessageUnread(m1, me, store.threads[peer]), false);
  assert.equal(NIP17.isMessageUnread(m2, me, store.threads[peer]), true);
  assert.equal(NIP17.isMessageUnread(mOwn, me, store.threads[peer]), false);

  // Mark read again -> both m1.id and m2.id are in readIds at watermark 1000.
  store = NIP17.markThreadRead(store, peer, me);
  assert.equal(NIP17.countTotalUnread(store, me), 0);
  assert.ok(store.threads[peer].readIds.includes(m1.id));
  assert.ok(store.threads[peer].readIds.includes(m2.id));

  // Summaries sort newest-first.
  const summaries = NIP17.buildThreadSummaries(store, me);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].threadId, peer);
  assert.equal(summaries[0].lastMessage.id, mOwn.id);
  assert.equal(summaries[0].unreadCount, 0);
});

test('recipient input parsing (npub, nprofile with relay hints, nostr:, hex) and filtering', () => {
  const { NT, NIP17 } = loadNip17Context();
  const pk = makeKeypair(NT, 0x81).pk;
  const npub = NT.nip19.npubEncode(pk);
  const nprofile = NT.nip19.nprofileEncode({
    pubkey: pk,
    relays: ['wss://hint.example.com/', 'ws://127.0.0.1:9000'],
  });

  assert.deepEqual(plain(NIP17.parseRecipientInput(pk.toUpperCase())), { pubkey: pk, relays: [] });
  assert.deepEqual(plain(NIP17.parseRecipientInput(npub)), { pubkey: pk, relays: [] });
  assert.deepEqual(plain(NIP17.parseRecipientInput('nostr:' + npub)), { pubkey: pk, relays: [] });
  assert.deepEqual(plain(NIP17.parseRecipientInput(nprofile)), { pubkey: pk, relays: ['wss://hint.example.com'] });
  assert.equal(NIP17.parseRecipientInput('not-a-pubkey'), null);

  const pk2 = makeKeypair(NT, 0x82).pk;
  const list = [
    { pubkey: pk, name: 'Alice Satoshi', nip05: 'alice@example.com', npub },
    { pubkey: pk2, name: 'Bob Builder', nip05: 'bob@nostr.org', npub: NT.nip19.npubEncode(pk2) },
  ];
  assert.equal(NIP17.filterRecipientCandidates(list, 'alice').length, 1);
  assert.equal(NIP17.filterRecipientCandidates(list, 'nostr.org')[0].pubkey, pk2);
  assert.equal(NIP17.filterRecipientCandidates(list, '').length, 2);
});

test('hidden threads and muted/blocked senders are excluded from unread badge and default inbox summaries', () => {
  const { NT, NIP17 } = loadNip17Context();
  const me = makeKeypair(NT, 0x91).pk;
  const alice = makeKeypair(NT, 0x92).pk;
  const troll = makeKeypair(NT, 0x93).pk;
  const carol = makeKeypair(NT, 0x94).pk;

  let store = NIP17.emptyAccountStore();
  store = NIP17.mergeMessages(store, [
    { id: '1'.repeat(64), pubkey: alice, created_at: 2000, threadId: alice, participants: [me, alice].sort(), content: 'Hi from Alice' },
    { id: '2'.repeat(64), pubkey: troll, created_at: 2005, threadId: troll, participants: [me, troll].sort(), content: 'Spam from Troll' },
    { id: '3'.repeat(64), pubkey: carol, created_at: 2010, threadId: carol, participants: [me, carol].sort(), content: 'Hi from Carol' },
  ]).store;

  assert.equal(NIP17.countTotalUnread(store, me), 3);
  assert.equal(NIP17.buildThreadSummaries(store, me).length, 3);

  // Hiding Carol clears her unread count and removes her from default summaries.
  store = NIP17.hideThread(store, carol, me, 2020);
  assert.equal(NIP17.isThreadHidden(store, carol), true);
  assert.equal(NIP17.countTotalUnread(store, me), 2);
  assert.deepEqual(plain(NIP17.buildThreadSummaries(store, me).map((s) => s.threadId)), [troll, alice]);

  // Even if Carol sends another message while hidden, it stays hidden and does not bump badge.
  store = NIP17.mergeMessages(store, [
    { id: '4'.repeat(64), pubkey: carol, created_at: 2030, threadId: carol, participants: [me, carol].sort(), content: 'Still hidden' },
  ]).store;
  assert.equal(NIP17.countTotalUnread(store, me), 2);

  // Muting Troll excludes Troll from unread badge and default inbox summaries.
  const muted = new Set([troll]);
  assert.equal(NIP17.isThreadMuted([me, troll], me, muted), true);
  assert.equal(NIP17.isThreadMuted([me, alice], me, muted), false);
  assert.equal(NIP17.countTotalUnread(store, me, { mutedPubkeys: muted }), 1);
  assert.deepEqual(plain(NIP17.buildThreadSummaries(store, me, { mutedPubkeys: muted }).map((s) => s.threadId)), [alice]);

  // Including hidden & muted exposes isHidden / isMuted flags for the collapsible drawer.
  const all = NIP17.buildThreadSummaries(store, me, { mutedPubkeys: muted, includeHidden: true, includeMuted: true });
  assert.equal(all.length, 3);
  const byId = Object.fromEntries(all.map((s) => [s.threadId, s]));
  assert.equal(byId[carol].isHidden, true);
  assert.equal(byId[carol].isMuted, false);
  assert.equal(byId[troll].isMuted, true);
  assert.equal(byId[troll].isHidden, false);
  assert.equal(byId[alice].isHidden, false);
  assert.equal(byId[alice].isMuted, false);

  // Unhiding Carol restores her thread cleanly.
  store = NIP17.unhideThread(store, carol);
  assert.equal(NIP17.isThreadHidden(store, carol), false);
  assert.deepEqual(plain(NIP17.buildThreadSummaries(store, me, { mutedPubkeys: muted }).map((s) => s.threadId)), [carol, alice]);
});

test('markAllThreadsRead marks all visible threads read and preserves same-second watermark semantics', () => {
  const { NT, NIP17 } = loadNip17Context();
  const me = makeKeypair(NT, 0xa1).pk;
  const alice = makeKeypair(NT, 0xa2).pk;
  const bob = makeKeypair(NT, 0xa3).pk;

  let store = NIP17.emptyAccountStore();
  store = NIP17.mergeMessages(store, [
    { id: 'a'.repeat(64), pubkey: alice, created_at: 3000, threadId: alice, participants: [me, alice].sort(), content: 'A1' },
    { id: 'b'.repeat(64), pubkey: bob, created_at: 3005, threadId: bob, participants: [me, bob].sort(), content: 'B1' },
  ]).store;
  assert.equal(NIP17.countTotalUnread(store, me), 2);

  store = NIP17.markAllThreadsRead(store, me);
  assert.equal(NIP17.countTotalUnread(store, me), 0);
  assert.equal(store.threads[alice].watermark, 3000);
  assert.ok(store.threads[alice].readIds.includes('a'.repeat(64)));
  assert.equal(store.threads[bob].watermark, 3005);
  assert.ok(store.threads[bob].readIds.includes('b'.repeat(64)));

  // A new message arriving in the exact same second is still counted unread.
  store = NIP17.mergeMessages(store, [
    { id: 'c'.repeat(64), pubkey: bob, created_at: 3005, threadId: bob, participants: [me, bob].sort(), content: 'B2 same sec' },
  ]).store;
  assert.equal(NIP17.countTotalUnread(store, me), 1);
});


