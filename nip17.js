// Sidecar — NIP-17 / NIP-59 Private Direct Messages (isolated pure module).
//
// Shared by the service worker (background.js) and the sidepanel (sidepanel.js),
// and directly unit-testable in Node. All cryptographic operations use NostrTools
// (nostr-tools.js) and accept an optional peer conversation-key cache callback
// from SidecarSigner so ECDH keys for real peers are reused while ephemeral
// gift-wrap keys are never cached.
//
// Protocol summary:
//   - Kind 14 (Rumor): unsigned chat message with ['p', recipientPubkey] tags and
//     canonical id = getEventHash(rumor). Multi-'p' group threads are supported
//     deterministically on unwrap and reply.
//   - Kind 13 (Seal): NIP-44 encrypted rumor JSON, signed by sender, with
//     created_at randomized in [now - 2 days, now] and empty tags [].
//   - Kind 1059 (Gift Wrap): NIP-44 encrypted seal JSON, signed by a fresh
//     ephemeral keypair, tagged ['p', targetPubkey] (NO NIP-70 '-' tag so wraps
//     work across standard public and inbox relays), created_at randomized in
//     [now - 2 days, now].
//   - Kind 10050 (DM Relay List): replaceable list of ['relay', 'wss://...'] tags
//     declaring an account's preferred DM inbox relays.

(function (root) {
  'use strict';

  const KIND_SEAL = 13;
  const KIND_DM = 14;
  const KIND_GIFT_WRAP = 1059;
  const KIND_DM_RELAYS = 10050;
  const TWO_DAYS_SEC = 2 * 24 * 60 * 60; // 172800s
  const HEX64 = /^[0-9a-f]{64}$/i;
  const MAX_MESSAGES_PER_ACCOUNT = 500;
  const MAX_SEEN_WRAP_IDS = 2000;

  function nt() {
    const lib = root.NostrTools || (typeof self !== 'undefined' && self.NostrTools) || globalThis.NostrTools;
    if (!lib) throw new Error('NostrTools not loaded');
    return lib;
  }

  function normHex(v) {
    if (typeof v !== 'string') return '';
    const s = v.trim().toLowerCase();
    return HEX64.test(s) ? s : '';
  }

  function normRelayUrl(raw, opts) {
    if (typeof raw !== 'string') return '';
    let s = raw.trim();
    if (!s || s.length > 256 || /\s/.test(s)) return '';
    if (opts && opts.defaultScheme) {
      if (/^https:\/\//i.test(s)) s = 'wss://' + s.slice(8);
      else if (/^http:\/\//i.test(s)) s = 'ws://' + s.slice(7);
      else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'wss://' + s;
    }
    let u;
    try { u = new URL(s); } catch (_) { return ''; }
    if (u.protocol !== 'wss:' && u.protocol !== 'ws:') return '';
    if (u.username || u.password) return '';
    // Normalize scheme + host lowercase and strip trailing slashes on empty path.
    const cleanPath = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${cleanPath}${u.search || ''}`;
  }

  function defaultIsPrivateAddress(url) {
    const policy = root.SidecarRelayPolicy || (typeof self !== 'undefined' && self.SidecarRelayPolicy) || globalThis.SidecarRelayPolicy;
    if (policy && typeof policy.isPrivateAddress === 'function') return policy.isPrivateAddress(url);
    let u;
    try { u = new URL(String(url)); } catch (_) { return false; }
    if (u.protocol !== 'wss:') return true;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || /\.(localhost|local|onion|internal|lan|home\.arpa)$/.test(host)) return true;
    const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
      const a = +v4[1], b = +v4[2];
      return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
    }
    if (host.includes(':')) {
      return host === '::1' || host === '::' || /^f[cd][0-9a-f]{0,2}:/.test(host) || /^fe[89ab][0-9a-f]?:/.test(host) || host.startsWith('::ffff:');
    }
    return false;
  }

  // Uniform random integer in [0, maxInclusive] using Web Crypto rejection sampling.
  function randomInt(maxInclusive) {
    const range = maxInclusive + 1;
    if (range <= 1) return 0;
    const cryptoApi = root.crypto || globalThis.crypto;
    const limit = Math.floor(0x100000000 / range) * range;
    const buf = new Uint32Array(1);
    let val = 0;
    do {
      cryptoApi.getRandomValues(buf);
      val = buf[0];
    } while (val >= limit);
    return val % range;
  }

  // Randomize timestamp in [now - 2 days, now] per NIP-59.
  function randomPastTimestamp(nowSec) {
    const base = typeof nowSec === 'number' && Number.isFinite(nowSec)
      ? Math.floor(nowSec)
      : Math.floor(Date.now() / 1000);
    return Math.max(0, base - randomInt(TWO_DAYS_SEC));
  }

  // ---- NIP-17 / NIP-59 Cryptography ----

  // Build an unsigned kind:14 rumor with canonical id = getEventHash(rumor).
  function createRumor({ senderPubkey, recipientPubkeys, content, createdAt, replyTo, subject }) {
    const NT = nt();
    const sender = normHex(senderPubkey);
    if (!sender) throw new Error('Invalid senderPubkey');
    const rawRecips = Array.isArray(recipientPubkeys) ? recipientPubkeys : [recipientPubkeys];
    const recips = [];
    const seen = new Set();
    for (const r of rawRecips) {
      const h = normHex(r);
      if (h && !seen.has(h)) { seen.add(h); recips.push(h); }
    }
    if (!recips.length) throw new Error('At least one valid recipientPubkey is required');
    const text = String(content == null ? '' : content);
    if (!text.length) throw new Error('Message content cannot be empty');

    const tags = recips.map((pk) => ['p', pk]);
    const replyId = normHex(replyTo);
    if (replyId) tags.push(['e', replyId]);
    const cleanSubject = typeof subject === 'string' ? subject.trim().slice(0, 120) : '';
    if (cleanSubject) tags.push(['subject', cleanSubject]);

    const ts = typeof createdAt === 'number' && Number.isFinite(createdAt)
      ? Math.floor(createdAt)
      : Math.floor(Date.now() / 1000);

    const unsigned = {
      pubkey: sender,
      created_at: ts,
      kind: KIND_DM,
      tags,
      content: text,
    };
    const id = NT.getEventHash(unsigned);
    return { id, ...unsigned };
  }

  // Encrypt a rumor into a kind:13 Seal signed by sender with a randomized past timestamp.
  function createSeal(rumor, senderPrivBytes, targetPubkey, opts) {
    const NT = nt();
    const target = normHex(targetPubkey);
    if (!target) throw new Error('Invalid targetPubkey for seal');
    const getConvKey = opts && typeof opts.getConvKey === 'function' ? opts.getConvKey : null;
    const convKey = getConvKey ? getConvKey(target) : NT.nip44.getConversationKey(senderPrivBytes, target);
    const ciphertext = NT.nip44.encrypt(JSON.stringify(rumor), convKey);
    const sealTemplate = {
      kind: KIND_SEAL,
      created_at: randomPastTimestamp(opts && opts.now),
      tags: [],
      content: ciphertext,
    };
    return NT.finalizeEvent(sealTemplate, senderPrivBytes);
  }

  // Encrypt a seal into a kind:1059 Gift Wrap signed by a fresh ephemeral keypair.
  // Deliberately omits NIP-70 ['-'] so wraps work across standard public/inbox relays.
  function createGiftWrap(seal, targetPubkey, opts) {
    const NT = nt();
    const target = normHex(targetPubkey);
    if (!target) throw new Error('Invalid targetPubkey for gift wrap');
    const ephemeralSk = NT.generateSecretKey();
    const convKey = NT.nip44.getConversationKey(ephemeralSk, target);
    const ciphertext = NT.nip44.encrypt(JSON.stringify(seal), convKey);
    const wrapTemplate = {
      kind: KIND_GIFT_WRAP,
      created_at: randomPastTimestamp(opts && opts.now),
      tags: [['p', target]],
      content: ciphertext,
    };
    return NT.finalizeEvent(wrapTemplate, ephemeralSk);
  }

  // Create one canonical rumor plus gift wraps for every recipient AND a self-copy
  // (unless messaging self, in which case only selfWrap is emitted).
  function buildDirectMessageWraps({
    senderPrivBytes,
    senderPubkey,
    recipientPubkeys,
    content,
    createdAt,
    replyTo,
    subject,
    getConvKey,
    now,
  }) {
    const sender = normHex(senderPubkey);
    if (!sender) throw new Error('Invalid senderPubkey');
    const rawRecips = Array.isArray(recipientPubkeys) ? recipientPubkeys : [recipientPubkeys];
    const cleanRecips = [];
    const seen = new Set();
    for (const r of rawRecips) {
      const h = normHex(r);
      if (h && !seen.has(h)) { seen.add(h); cleanRecips.push(h); }
    }
    if (!cleanRecips.length) throw new Error('At least one valid recipientPubkey is required');

    // For multi-party threads, keep non-self recipients in rumor p tags (or [sender] if self-DM).
    const otherRecips = cleanRecips.filter((pk) => pk !== sender);
    const rumorRecipients = otherRecips.length ? otherRecips : [sender];
    const rumor = createRumor({
      senderPubkey: sender,
      recipientPubkeys: rumorRecipients,
      content,
      createdAt,
      replyTo,
      subject,
    });

    const wrapOpts = { getConvKey, now };
    const recipientWraps = otherRecips.map((targetPubkey) => {
      const seal = createSeal(rumor, senderPrivBytes, targetPubkey, wrapOpts);
      const wrap = createGiftWrap(seal, targetPubkey, wrapOpts);
      return { targetPubkey, wrap };
    });

    const selfSeal = createSeal(rumor, senderPrivBytes, sender, wrapOpts);
    const selfWrap = createGiftWrap(selfSeal, sender, wrapOpts);

    return { rumor, recipientWraps, selfWrap };
  }

  // Extract sorted unique 64-hex participant pubkeys from a rumor (sender + all p tags).
  function participantsOfRumor(rumor) {
    const set = new Set();
    const sender = normHex(rumor && rumor.pubkey);
    if (sender) set.add(sender);
    for (const tag of (rumor && Array.isArray(rumor.tags) ? rumor.tags : [])) {
      if (Array.isArray(tag) && tag[0] === 'p') {
        const pk = normHex(tag[1]);
        if (pk) set.add(pk);
      }
    }
    return [...set].sort();
  }

  // Deterministic thread key shared across all devices and clients:
  //   - 1:1 DM: peer's 64-hex pubkey
  //   - Self DM (note-to-self): selfPubkey
  //   - Group DM (>2 participants): 'group:' + sorted participant pubkeys joined by ','
  function threadKeyForParticipants(participants, selfPubkey) {
    const me = normHex(selfPubkey);
    const unique = [...new Set((participants || []).map(normHex).filter(Boolean))].sort();
    const others = unique.filter((pk) => pk !== me);
    if (others.length === 0) return me;
    if (others.length === 1) return others[0];
    return 'group:' + unique.join(',');
  }

  function threadKeyForRumor(rumor, selfPubkey) {
    return threadKeyForParticipants(participantsOfRumor(rumor), selfPubkey);
  }

  // Strict NIP-59 / NIP-17 unwrap with full signature, impersonation, canonical-id,
  // and participant verification.
  function unwrapGiftWrap(wrap, selfPrivBytes, selfPubkey, opts) {
    const NT = nt();
    const me = normHex(selfPubkey);
    if (!me) throw new Error('Invalid selfPubkey');
    if (!wrap || typeof wrap !== 'object') throw new Error('Invalid gift wrap event');
    if (wrap.kind !== KIND_GIFT_WRAP) throw new Error('Expected kind 1059 gift wrap');
    if (!normHex(wrap.pubkey) || typeof wrap.content !== 'string') throw new Error('Malformed gift wrap');
    const cleanWrap = {
      id: wrap.id,
      pubkey: wrap.pubkey,
      created_at: wrap.created_at,
      kind: wrap.kind,
      tags: wrap.tags,
      content: wrap.content,
      sig: wrap.sig,
    };
    if (!NT.verifyEvent(cleanWrap)) throw new Error('Invalid gift wrap signature');

    // Outer wrap uses an ephemeral keypair: compute ECDH directly without polluting
    // SidecarSigner's long-lived peer conversation-key cache.
    const wrapConvKey = NT.nip44.getConversationKey(selfPrivBytes, wrap.pubkey);
    let seal;
    try {
      seal = JSON.parse(NT.nip44.decrypt(wrap.content, wrapConvKey));
    } catch (_) {
      throw new Error('Failed to decrypt gift wrap');
    }

    if (!seal || typeof seal !== 'object') throw new Error('Malformed seal');
    if (seal.kind !== KIND_SEAL) throw new Error('Expected kind 13 seal');
    const sealPubkey = normHex(seal.pubkey);
    if (!sealPubkey || typeof seal.content !== 'string') throw new Error('Malformed seal');
    const cleanSeal = {
      id: seal.id,
      pubkey: seal.pubkey,
      created_at: seal.created_at,
      kind: seal.kind,
      tags: seal.tags,
      content: seal.content,
      sig: seal.sig,
    };
    if (!NT.verifyEvent(cleanSeal)) throw new Error('Invalid seal signature');

    // Inner seal uses the real sender's key: use cached conversation key when supplied.
    const getConvKey = opts && typeof opts.getConvKey === 'function' ? opts.getConvKey : null;
    const sealConvKey = getConvKey ? getConvKey(sealPubkey) : NT.nip44.getConversationKey(selfPrivBytes, sealPubkey);
    let rumor;
    try {
      rumor = JSON.parse(NT.nip44.decrypt(seal.content, sealConvKey));
    } catch (_) {
      throw new Error('Failed to decrypt seal');
    }

    if (!rumor || typeof rumor !== 'object') throw new Error('Malformed rumor');
    if (rumor.kind !== KIND_DM) throw new Error('Unsupported rumor kind');
    const rumorPubkey = normHex(rumor.pubkey);
    if (!rumorPubkey) throw new Error('Invalid rumor pubkey');
    if (rumorPubkey !== sealPubkey) throw new Error('Impersonation rejected: rumor.pubkey !== seal.pubkey');
    if (typeof rumor.content !== 'string') throw new Error('Invalid rumor content');
    if (typeof rumor.created_at !== 'number' || !Number.isFinite(rumor.created_at)) throw new Error('Invalid rumor created_at');
    if (!Array.isArray(rumor.tags) || !rumor.tags.every((t) => Array.isArray(t) && t.every((v) => typeof v === 'string'))) {
      throw new Error('Invalid rumor tags');
    }

    const canonicalId = NT.getEventHash({
      pubkey: rumorPubkey,
      created_at: rumor.created_at,
      kind: rumor.kind,
      tags: rumor.tags,
      content: rumor.content,
    });
    if (normHex(rumor.id) !== canonicalId) {
      throw new Error('Invalid rumor id');
    }

    const participants = participantsOfRumor(rumor);
    if (!participants.includes(me)) {
      throw new Error('Local account is not a participant');
    }

    const subjectTag = rumor.tags.find((t) => t[0] === 'subject' && t[1]);
    const replyTag = rumor.tags.find((t) => t[0] === 'e' && normHex(t[1]));

    return {
      id: canonicalId,
      wrapId: normHex(wrap.id) || String(wrap.id || ''),
      pubkey: rumorPubkey,
      created_at: Math.floor(rumor.created_at),
      kind: KIND_DM,
      content: rumor.content,
      tags: rumor.tags,
      participants,
      threadId: threadKeyForParticipants(participants, me),
      isGroup: participants.length > 2,
      subject: subjectTag ? String(subjectTag[1]).trim().slice(0, 120) : '',
      replyTo: replyTag ? normHex(replyTag[1]) : '',
    };
  }

  // ---- kind:10050 DM Relay List & Routing ----

  function parseDmRelays(tags, opts) {
    const allowPrivate = !!(opts && opts.allowPrivate);
    const isPrivate = (opts && typeof opts.isPrivateAddress === 'function')
      ? opts.isPrivateAddress
      : defaultIsPrivateAddress;
    const out = [];
    const seen = new Set();
    for (const t of tags || []) {
      if (!Array.isArray(t) || t[0] !== 'relay' || !t[1]) continue;
      const url = normRelayUrl(t[1]);
      if (!url || seen.has(url)) continue;
      if (!allowPrivate && isPrivate(url)) continue;
      seen.add(url);
      out.push(url);
    }
    return out;
  }

  function buildDmRelayEvent(relays, createdAt) {
    const clean = [];
    const seen = new Set();
    for (const r of relays || []) {
      const url = normRelayUrl(r);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      clean.push(url);
    }
    return {
      kind: KIND_DM_RELAYS,
      created_at: typeof createdAt === 'number' && Number.isFinite(createdAt)
        ? Math.floor(createdAt)
        : Math.floor(Date.now() / 1000),
      tags: clean.map((u) => ['relay', u]),
      content: '',
    };
  }

  function filterRelays(relays, { allowPrivate = false, isPrivateAddress = defaultIsPrivateAddress } = {}) {
    const out = [];
    const seen = new Set();
    for (const r of relays || []) {
      const url = normRelayUrl(r);
      if (!url || seen.has(url)) continue;
      if (!allowPrivate && isPrivateAddress(url)) continue;
      seen.add(url);
      out.push(url);
    }
    return out;
  }

  // Resolve where to deliver a gift wrap for a peer:
  //   1. Peer's NIP-17 DM relays (kind:10050)
  //   2. Peer's NIP-65 read relays (kind:10002)
  //   3. Sidecar's fallback relay pool
  function resolveDeliveryRelays({ peerDmRelays, peerNip65Read, fallbackRelays, isPrivateAddress, allowPrivate = false } = {}) {
    const check = typeof isPrivateAddress === 'function' ? isPrivateAddress : defaultIsPrivateAddress;
    const dm = filterRelays(peerDmRelays, { allowPrivate, isPrivateAddress: check });
    if (dm.length) return { relays: dm, source: '10050' };
    const nip65 = filterRelays(peerNip65Read, { allowPrivate, isPrivateAddress: check });
    if (nip65.length) return { relays: nip65, source: '10002' };
    const fb = filterRelays(fallbackRelays, { allowPrivate: true, isPrivateAddress: check });
    return { relays: fb, source: 'fallback' };
  }

  // Resolve where the local account reads (and self-copies) its own gift wraps:
  //   1. Own NIP-17 DM relays (kind:10050)
  //   2. Own NIP-65 read relays (kind:10002)
  //   3. Configured / bootstrap read relays
  function resolveInboxRelays({ ownDmRelays, ownNip65Read, configuredRead } = {}) {
    const dm = filterRelays(ownDmRelays, { allowPrivate: true });
    if (dm.length) return { relays: dm, source: '10050' };
    const nip65 = filterRelays(ownNip65Read, { allowPrivate: true });
    if (nip65.length) return { relays: nip65, source: '10002' };
    const cfg = filterRelays(configuredRead, { allowPrivate: true });
    return { relays: cfg, source: 'fallback' };
  }

  // ---- Per-account cache, dedup, read watermarks + readIds ----

  function emptyAccountStore() {
    return { messages: [], seenWrapIds: [], threads: {}, hiddenThreads: {}, lastSyncAt: 0 };
  }

  function cloneAccountStore(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const threads = {};
    if (src.threads && typeof src.threads === 'object') {
      for (const [tid, st] of Object.entries(src.threads)) {
        if (!st || typeof st !== 'object') continue;
        threads[tid] = {
          watermark: typeof st.watermark === 'number' && Number.isFinite(st.watermark) ? st.watermark : 0,
          readIds: Array.isArray(st.readIds) ? st.readIds.filter((x) => typeof x === 'string') : [],
        };
      }
    }
    const hiddenThreads = {};
    if (src.hiddenThreads && typeof src.hiddenThreads === 'object') {
      for (const [tid, ts] of Object.entries(src.hiddenThreads)) {
        if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) hiddenThreads[tid] = ts;
      }
    }
    return {
      messages: Array.isArray(src.messages) ? src.messages.slice() : [],
      seenWrapIds: Array.isArray(src.seenWrapIds) ? src.seenWrapIds.filter((x) => typeof x === 'string') : [],
      threads,
      hiddenThreads,
      lastSyncAt: typeof src.lastSyncAt === 'number' && Number.isFinite(src.lastSyncAt) ? src.lastSyncAt : 0,
    };
  }

  function hasMuted(mutedPubkeys, pubkey) {
    if (!mutedPubkeys) return false;
    const pk = normHex(pubkey);
    if (!pk) return false;
    if (typeof mutedPubkeys.has === 'function') return mutedPubkeys.has(pk);
    if (Array.isArray(mutedPubkeys)) return mutedPubkeys.includes(pk);
    return false;
  }

  function isThreadHidden(rawStore, threadId) {
    return !!(rawStore && rawStore.hiddenThreads && rawStore.hiddenThreads[threadId] > 0);
  }

  function isThreadMuted(participants, selfPubkey, mutedPubkeys) {
    if (!mutedPubkeys) return false;
    const me = normHex(selfPubkey);
    const peers = (participants || []).map(normHex).filter((pk) => pk && pk !== me);
    if (!peers.length) return false;
    return peers.every((pk) => hasMuted(mutedPubkeys, pk));
  }

  function hideThread(rawStore, threadId, selfPubkey, nowSec) {
    const store = markThreadRead(rawStore, threadId, selfPubkey);
    const ts = typeof nowSec === 'number' && Number.isFinite(nowSec) && nowSec > 0
      ? Math.floor(nowSec)
      : Math.floor(Date.now() / 1000);
    store.hiddenThreads[threadId] = ts;
    return store;
  }

  function unhideThread(rawStore, threadId) {
    const store = cloneAccountStore(rawStore);
    if (store.hiddenThreads && Object.prototype.hasOwnProperty.call(store.hiddenThreads, threadId)) {
      delete store.hiddenThreads[threadId];
    }
    return store;
  }

  function mergeMessages(rawStore, incoming, opts) {
    const maxMessages = (opts && opts.maxMessages) || MAX_MESSAGES_PER_ACCOUNT;
    const store = cloneAccountStore(rawStore);
    const byId = new Map();
    for (const m of store.messages) {
      if (m && m.id) byId.set(m.id, m);
    }
    const added = [];
    for (const m of incoming || []) {
      if (!m || !m.id) continue;
      if (byId.has(m.id)) continue;
      byId.set(m.id, m);
      added.push(m);
    }
    const all = [...byId.values()].sort((a, b) => (a.created_at - b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    store.messages = all.length > maxMessages ? all.slice(all.length - maxMessages) : all;
    return { store, added };
  }

  function recordSeenWrapIds(rawStore, wrapIds, opts) {
    const maxSeen = (opts && opts.maxSeen) || MAX_SEEN_WRAP_IDS;
    const store = cloneAccountStore(rawStore);
    const set = new Set(store.seenWrapIds);
    for (const id of wrapIds || []) {
      if (typeof id === 'string' && id && !set.has(id)) {
        set.add(id);
        store.seenWrapIds.push(id);
      }
    }
    if (store.seenWrapIds.length > maxSeen) {
      store.seenWrapIds = store.seenWrapIds.slice(store.seenWrapIds.length - maxSeen);
    }
    return store;
  }

  function isMessageUnread(msg, selfPubkey, threadState) {
    if (!msg || !msg.id) return false;
    const me = normHex(selfPubkey);
    if (normHex(msg.pubkey) === me) return false; // own messages are never unread
    const wm = threadState && typeof threadState.watermark === 'number' ? threadState.watermark : 0;
    const readIds = threadState && Array.isArray(threadState.readIds) ? threadState.readIds : [];
    if (msg.created_at > wm) return true;
    if (msg.created_at === wm) return !readIds.includes(msg.id);
    return false;
  }

  function countThreadUnread(messages, threadId, selfPubkey, threadsMap, opts) {
    const st = threadsMap && threadsMap[threadId];
    const mutedPubkeys = opts && opts.mutedPubkeys;
    let n = 0;
    for (const m of messages || []) {
      if (m.threadId !== threadId) continue;
      if (hasMuted(mutedPubkeys, m.pubkey)) continue;
      if (isMessageUnread(m, selfPubkey, st)) n++;
    }
    return n;
  }

  function countTotalUnread(rawStore, selfPubkey, opts) {
    if (!rawStore || !Array.isArray(rawStore.messages) || !rawStore.messages.length) return 0;
    const threads = rawStore.threads || {};
    const hidden = rawStore.hiddenThreads || {};
    const mutedPubkeys = opts && opts.mutedPubkeys;
    let total = 0;
    for (const m of rawStore.messages) {
      if (hidden[m.threadId] > 0) continue;
      if (hasMuted(mutedPubkeys, m.pubkey)) continue;
      if (isThreadMuted(m.participants, selfPubkey, mutedPubkeys)) continue;
      if (isMessageUnread(m, selfPubkey, threads[m.threadId])) total++;
    }
    return total;
  }

  // Mark every incoming message currently in `threadId` as read, keeping both
  // `watermark` (max created_at) and `readIds` (every read message ID at created_at === watermark)
  // so another message arriving in the exact same second is NEVER swallowed.
  function markThreadRead(rawStore, threadId, selfPubkey) {
    const store = cloneAccountStore(rawStore);
    const me = normHex(selfPubkey);
    const prev = store.threads[threadId] || { watermark: 0, readIds: [] };
    let maxTs = prev.watermark || 0;
    const incoming = store.messages.filter((m) => m.threadId === threadId && normHex(m.pubkey) !== me);
    for (const m of incoming) {
      if (m.created_at > maxTs) maxTs = m.created_at;
    }
    const readIdSet = new Set(maxTs === prev.watermark ? prev.readIds : []);
    for (const m of incoming) {
      if (m.created_at === maxTs && m.id) readIdSet.add(m.id);
    }
    store.threads[threadId] = {
      watermark: maxTs,
      readIds: [...readIdSet],
    };
    return store;
  }

  // Mark every visible (non-hidden, non-muted) thread's incoming messages as read,
  // preserving per-thread watermark + readIds semantics so a new message arriving
  // in the exact same second later is still detected as unread.
  function markAllThreadsRead(rawStore, selfPubkey, opts) {
    let store = cloneAccountStore(rawStore);
    const me = normHex(selfPubkey);
    if (!me || !store.messages.length) return store;
    const hidden = store.hiddenThreads || {};
    const mutedPubkeys = opts && opts.mutedPubkeys;
    const threadIds = new Set();
    for (const m of store.messages) {
      if (!m || !m.threadId) continue;
      if (hidden[m.threadId] > 0) continue;
      if (isThreadMuted(m.participants, me, mutedPubkeys)) continue;
      if (normHex(m.pubkey) === me) continue;
      if (hasMuted(mutedPubkeys, m.pubkey)) continue;
      threadIds.add(m.threadId);
    }
    for (const tid of threadIds) {
      store = markThreadRead(store, tid, me);
    }
    return store;
  }

  // Group decrypted messages into thread summaries sorted newest-first.
  // When `opts.mutedPubkeys` is given, muted senders' messages are ignored for unread counts
  // and previews, and threads whose peers are all muted are flagged `isMuted: true`.
  // Hidden threads are flagged `isHidden: true`. By default (unless `opts.includeHidden`
  // or `opts.includeMuted` is true), muted/hidden threads are excluded from the main inbox.
  function buildThreadSummaries(rawStore, selfPubkey, opts) {
    const store = cloneAccountStore(rawStore);
    const me = normHex(selfPubkey);
    const mutedPubkeys = opts && opts.mutedPubkeys;
    const includeHidden = !!(opts && opts.includeHidden);
    const includeMuted = !!(opts && opts.includeMuted);
    const groups = new Map();
    for (const m of store.messages) {
      const senderMuted = hasMuted(mutedPubkeys, m.pubkey);
      let g = groups.get(m.threadId);
      if (!g) {
        const parts = Array.isArray(m.participants) && m.participants.length
          ? m.participants.slice()
          : [normHex(m.pubkey), me].filter(Boolean);
        const peers = parts.filter((pk) => pk !== me);
        const muted = isThreadMuted(parts, me, mutedPubkeys);
        const hidden = isThreadHidden(store, m.threadId);
        g = {
          threadId: m.threadId,
          participants: parts,
          peers: peers.length ? peers : [me],
          isGroup: !!m.isGroup || peers.length > 1,
          isMuted: muted,
          isHidden: hidden,
          subject: m.subject || '',
          lastMessage: m,
          unreadCount: 0,
          messageCount: 0,
        };
        groups.set(m.threadId, g);
      }
      g.messageCount++;
      if (m.subject) g.subject = m.subject;
      // For a group thread with a muted member, prefer non-muted messages as the preview.
      if (!senderMuted || g.isMuted) {
        if (m.created_at >= g.lastMessage.created_at || (hasMuted(mutedPubkeys, g.lastMessage.pubkey) && !g.isMuted)) {
          g.lastMessage = m;
        }
      }
      if (!senderMuted && !g.isHidden && !g.isMuted && isMessageUnread(m, me, store.threads[m.threadId])) {
        g.unreadCount++;
      }
    }
    return [...groups.values()]
      .filter((g) => (includeHidden || !g.isHidden) && (includeMuted || !g.isMuted))
      .sort((a, b) => (b.lastMessage.created_at - a.lastMessage.created_at)
      || (a.threadId < b.threadId ? -1 : a.threadId > b.threadId ? 1 : 0));
  }

  // Parse a user-entered recipient identifier: npub1..., nprofile1..., or 64-char hex.
  function parseRecipientInput(raw) {
    const s = String(raw || '').trim().replace(/^nostr:/i, '');
    if (!s) return null;
    if (HEX64.test(s)) return { pubkey: s.toLowerCase(), relays: [] };
    try {
      const NT = nt();
      const decoded = NT.nip19.decode(s);
      if (decoded.type === 'npub' && HEX64.test(decoded.data)) {
        return { pubkey: decoded.data.toLowerCase(), relays: [] };
      }
      if (decoded.type === 'nprofile' && decoded.data && HEX64.test(decoded.data.pubkey)) {
        const relays = Array.isArray(decoded.data.relays)
          ? filterRelays(decoded.data.relays, { allowPrivate: false })
          : [];
        return { pubkey: decoded.data.pubkey.toLowerCase(), relays };
      }
    } catch (_) {}
    return null;
  }

  // Filter known profiles/follows by display name, nip05, npub, or hex substring.
  function filterRecipientCandidates(candidates, query, limit = 20) {
    const q = String(query || '').trim().toLowerCase();
    const seen = new Set();
    const out = [];
    for (const c of candidates || []) {
      const pk = normHex(c && c.pubkey);
      if (!pk || seen.has(pk)) continue;
      seen.add(pk);
      if (q) {
        const hay = `${c.name || ''} ${c.displayName || ''} ${c.nip05 || ''} ${c.npub || ''} ${pk}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push({ ...c, pubkey: pk });
      if (out.length >= limit) break;
    }
    return out;
  }

  const api = {
    KIND_SEAL,
    KIND_DM,
    KIND_GIFT_WRAP,
    KIND_DM_RELAYS,
    TWO_DAYS_SEC,
    MAX_MESSAGES_PER_ACCOUNT,
    MAX_SEEN_WRAP_IDS,
    normHex,
    normRelayUrl,
    randomPastTimestamp,
    createRumor,
    createSeal,
    createGiftWrap,
    buildDirectMessageWraps,
    unwrapGiftWrap,
    participantsOfRumor,
    threadKeyForParticipants,
    threadKeyForRumor,
    parseDmRelays,
    buildDmRelayEvent,
    resolveDeliveryRelays,
    resolveInboxRelays,
    emptyAccountStore,
    cloneAccountStore,
    isThreadHidden,
    isThreadMuted,
    hideThread,
    unhideThread,
    mergeMessages,
    recordSeenWrapIds,
    isMessageUnread,
    countThreadUnread,
    countTotalUnread,
    markThreadRead,
    markAllThreadsRead,
    buildThreadSummaries,
    parseRecipientInput,
    filterRecipientCandidates,
  };

  if (typeof self !== 'undefined') self.SidecarNip17 = api;
  if (typeof globalThis !== 'undefined') globalThis.SidecarNip17 = api;
})(typeof self !== 'undefined' ? self : this);
