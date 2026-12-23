'use strict';

// Signing policy hardening (Phase 1):
//   1. Canonical high-risk kind rules stay in 100% agreement across signing-policy.js,
//      relax-grants.js, kind-grants.js, and replaceable-baseline.js.
//   2. Unknown 64-hex event.pubkey hints fail closed instead of silently signing as
//      another account.
//   3. Silent auto-allow paths (NIP-42 relay auth, Auto Zaps, shared-host app-data
//      sync) require the host to already be authorized for the signing account.
//   4. Standing per-kind grants saved before a host became shared are suppressed when
//      sharedIdentity is active (the client did not name the author).
//   5. On a shared host with "Always sign as active account" enabled, an unauthorized
//      globally active account forces confirmation rather than silently falling back
//      to a different account's binding.
//   6. lockKeystore clears sealedText, SEAL_SWEEP_ALARM, and in-memory coalesce grants
//      (contentGrants, decryptGrants, pubkeyGrants).
//   7. SIDECAR_OWNER_SIGN fails closed without expectedPubkey / asPubkey, updates
//      BASELINE.record after signing tracked kinds, and zero first-party callers omit
//      expectedPubkey / asPubkey.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function loadPolicy() {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(read('seed-words.js'), ctx);
  vm.runInContext(read('signing-policy.js'), ctx);
  return ctx.SidecarSigningPolicy;
}

function loadWithChrome(files) {
  const ctx = {
    chrome: {
      storage: {
        local: { get: (_k, cb) => cb({}), set: (_o, cb) => cb && cb() },
        session: { get: (_k, cb) => cb({}), set: (_o, cb) => cb && cb() },
      },
      alarms: { create() {}, clear() {}, getAll: async () => [] },
      runtime: { sendMessage: () => Promise.resolve() },
    },
  };
  vm.createContext(ctx);
  for (const f of files) vm.runInContext(read(f), ctx);
  return ctx;
}

function stripComments(src) {
  return src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
}

function lift(source, decl) {
  const at = source.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl);
  const open = source.indexOf('{', source.indexOf(')', at));
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(at, i + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}

const PK_A = 'a'.repeat(64);
const PK_B = 'b'.repeat(64);
const PK_C = 'c'.repeat(64);

// ---- 1. Canonical high-risk kind rules & cross-module agreement ----------------

test('high-risk kinds are uniformly blocked from relax, standing grants, and batching', () => {
  const POLICY = loadPolicy();
  const highRisk = [
    0, 3,                         // profile, follows
    5, 62,                        // NIP-09 deletion, NIP-62 request to vanish
    9734,                         // NIP-57 zap request
    10000, 10002, 10003, 10040, 10050, 10063, 19999, // NIP-01 replaceable range
    22242,                        // NIP-42 relay auth
    23194, 23195, 24133,          // NWC + NIP-46 bunker control
  ];
  for (const k of highRisk) {
    assert.equal(POLICY.isHighRiskKind(k), true, 'kind ' + k + ' must be high risk');
    assert.equal(POLICY.neverRelaxes(k), true, 'kind ' + k + ' must never relax');
    assert.equal(POLICY.isGrantableKind(k), false, 'kind ' + k + ' must never carry a standing grant');
    assert.equal(POLICY.isBatchableKind(k), false, 'kind ' + k + ' must never batch');
  }

  const ordinary = [1, 4, 6, 7, 14, 1068, 1111, 9802, 30023, 30078];
  for (const k of ordinary) {
    assert.equal(POLICY.isHighRiskKind(k), false, 'ordinary kind ' + k + ' should not be high risk');
    assert.equal(POLICY.neverRelaxes(k), false, 'ordinary kind ' + k + ' should stay relaxable');
    assert.equal(POLICY.isGrantableKind(k), true, 'ordinary kind ' + k + ' should stay grantable');
    assert.equal(POLICY.isBatchableKind(k), true, 'ordinary kind ' + k + ' should stay batchable');
  }

  // Encrypt/decrypt carry kind === null: relaxable, not a signEvent kind grant or signEvent kind batch.
  assert.equal(POLICY.neverRelaxes(null), false);
  assert.equal(POLICY.neverRelaxes(undefined), false);
  assert.equal(POLICY.isGrantableKind(null), false);
  assert.equal(POLICY.isBatchableKind(null), false);
});

test('relax-grants.js and kind-grants.js agree with signing-policy.js both standalone and wired', () => {
  const POLICY = loadPolicy();
  const standaloneRelax = loadWithChrome(['relax-grants.js']).SidecarRelax;
  const standaloneKinds = loadWithChrome(['kind-grants.js']).SidecarKindGrants;
  const wired = loadWithChrome(['signing-policy.js', 'relax-grants.js', 'kind-grants.js', 'replaceable-baseline.js']);

  const probe = [null, 0, 1, 3, 4, 5, 6, 7, 14, 62, 1111, 9734, 10000, 10002, 10003, 10040, 10050, 10063, 19999, 20000, 22242, 23194, 23195, 24133, 30023, 30078];
  for (const k of probe) {
    assert.equal(standaloneRelax.neverRelaxes(k), POLICY.neverRelaxes(k), 'standalone relax drifted on kind ' + k);
    assert.equal(wired.SidecarRelax.neverRelaxes(k), POLICY.neverRelaxes(k), 'wired relax drifted on kind ' + k);
    assert.equal(standaloneKinds.isGrantableKind(k), POLICY.isGrantableKind(k), 'standalone kind-grants drifted on kind ' + k);
    assert.equal(wired.SidecarKindGrants.isGrantableKind(k), POLICY.isGrantableKind(k), 'wired kind-grants drifted on kind ' + k);
    if (k != null && wired.SidecarBaseline.isTracked(k)) {
      assert.equal(POLICY.isHighRiskKind(k), true, 'baseline tracked kind ' + k + ' is not high-risk in policy');
    }
  }
});

// ---- 2. Author pubkey validation -----------------------------------------------

test('pubkey hex validation accepts 64-hex (case-insensitive) and ignores empty or non-hex', () => {
  const POLICY = loadPolicy();
  assert.equal(POLICY.normalizePubkeyHex(PK_A), PK_A);
  assert.equal(POLICY.normalizePubkeyHex('  ' + PK_A.toUpperCase() + '  '), PK_A);
  assert.equal(POLICY.normalizePubkeyHex(''), null);
  assert.equal(POLICY.normalizePubkeyHex(null), null);
  assert.equal(POLICY.normalizePubkeyHex('not-a-pubkey'), null);
  assert.equal(POLICY.normalizePubkeyHex('a'.repeat(63)), null);
  assert.equal(POLICY.normalizePubkeyHex('a'.repeat(65)), null);
});

test('background.js fails closed when signEvent stamps an unknown 64-hex pubkey', () => {
  const bg = stripComments(read('background.js'));
  const at = bg.indexOf('const requestedAuthor = POLICY.normalizePubkeyHex(rawAuthor);');
  assert.ok(at > -1, 'handleNostrRpc stopped normalizing requestedAuthor via POLICY');
  const slice = bg.slice(at, at + 500);
  assert.match(slice, /else if \(requestedAuthor\) \{\s*throw new Error\('The requested signing account is not in Sidecar'\);/);
});

// ---- 3. Host authorization & auto-allow matrix ---------------------------------

test('isHostAuthorized requires pubkey to be in authorizedAccounts or boundPubkey', () => {
  const POLICY = loadPolicy();
  assert.equal(POLICY.isHostAuthorized([], null, PK_A), false);
  assert.equal(POLICY.isHostAuthorized(null, null, PK_A), false);
  assert.equal(POLICY.isHostAuthorized([PK_B], PK_B, PK_A), false);
  assert.equal(POLICY.isHostAuthorized([PK_A], null, PK_A), true);
  assert.equal(POLICY.isHostAuthorized([], PK_A, PK_A), true);
  assert.equal(POLICY.isHostAuthorized([PK_A, PK_B], PK_B, PK_A), true);
  assert.equal(POLICY.isHostAuthorized([PK_A], PK_A, null), false);
});

test('unconnected sites cannot silently obtain NIP-42 auth, Auto Zaps, or app-data signatures', () => {
  const POLICY = loadPolicy();
  const base = {
    hostAuthorized: false,
    destructive: false,
    sharedIdentity: false,
    isRelayAuth: false,
    appDataExempt: false,
    sharedHost: false,
    zapAutoEligible: false,
    kindGrantHas: false,
    coalesced: false,
    decryptCoalesced: false,
    pubkeyCoalesced: false,
    relaxActive: false,
    status: 'ask',
  };

  // Unconnected NIP-42 relay auth MUST ask.
  const relayUnauth = POLICY.evaluateAutoAllow({ ...base, isRelayAuth: true });
  assert.equal(relayUnauth.relayAuthAutoAllow, false);
  assert.equal(relayUnauth.needApproval, true);

  // Authorized NIP-42 relay auth skips the prompt.
  const relayAuth = POLICY.evaluateAutoAllow({ ...base, isRelayAuth: true, hostAuthorized: true });
  assert.equal(relayAuth.relayAuthAutoAllow, true);
  assert.equal(relayAuth.needApproval, false);

  // Unconnected Auto Zap MUST ask.
  const zapUnauth = POLICY.evaluateAutoAllow({ ...base, zapAutoEligible: true });
  assert.equal(zapUnauth.zapAutoSign, false);
  assert.equal(zapUnauth.needApproval, true);

  // Authorized Auto Zap signs without asking.
  const zapAuth = POLICY.evaluateAutoAllow({ ...base, zapAutoEligible: true, hostAuthorized: true });
  assert.equal(zapAuth.zapAutoSign, true);
  assert.equal(zapAuth.needApproval, false);

  // Unconnected shared-host app-data sync MUST ask.
  const appUnauth = POLICY.evaluateAutoAllow({ ...base, appDataExempt: true, sharedHost: true });
  assert.equal(appUnauth.appDataAutoAllow, false);
  assert.equal(appUnauth.needApproval, true);

  // Authorized shared-host app-data sync auto-allows.
  const appAuth = POLICY.evaluateAutoAllow({ ...base, appDataExempt: true, sharedHost: true, hostAuthorized: true });
  assert.equal(appAuth.appDataAutoAllow, true);
  assert.equal(appAuth.needApproval, false);
});

// ---- 4. Stale standing kind grant suppressed on shared host --------------------

test('a pre-existing standing kind grant does not silently bypass sharedIdentity', () => {
  const POLICY = loadPolicy();
  const base = {
    hostAuthorized: true,
    destructive: false,
    isRelayAuth: false,
    appDataExempt: false,
    sharedHost: true,
    zapAutoEligible: false,
    kindGrantHas: true,
    coalesced: false,
    decryptCoalesced: false,
    pubkeyCoalesced: false,
    relaxActive: false,
    status: 'ask',
  };

  // Client did NOT name author on shared host (sharedIdentity: true) -> grant suppressed, MUST confirm.
  const shared = POLICY.evaluateAutoAllow({ ...base, sharedIdentity: true });
  assert.equal(shared.kindGrantActive, false);
  assert.equal(shared.needApproval, true);

  // Non-shared host OR named-author on shared host (sharedIdentity: false) -> grant still works.
  const single = POLICY.evaluateAutoAllow({ ...base, sharedIdentity: false });
  assert.equal(single.kindGrantActive, true);
  assert.equal(single.needApproval, false);

  // Destructive overwrite always overrides every auto-allow flag.
  const wipe = POLICY.evaluateAutoAllow({
    ...base,
    sharedIdentity: false,
    destructive: true,
    relaxActive: true,
    zapAutoEligible: true,
    appDataExempt: true,
    status: 'allow',
  });
  assert.equal(wipe.needApproval, true);
  assert.equal(wipe.kindGrantActive, false);
  assert.equal(wipe.zapAutoSign, false);
  assert.equal(wipe.appDataAutoAllow, false);
});

// ---- 5. alwaysActive with unauthorized globalActive forces confirm -------------

test('shouldForceConfirmForAlwaysActive forces confirmation when active account is not authorized on host', () => {
  const POLICY = loadPolicy();
  assert.equal(POLICY.shouldForceConfirmForAlwaysActive(false, [PK_A, PK_B], PK_C), false);
  assert.equal(POLICY.shouldForceConfirmForAlwaysActive(true, [PK_A, PK_B], PK_A), false);
  assert.equal(POLICY.shouldForceConfirmForAlwaysActive(true, [PK_A, PK_B], PK_C), true);
  assert.equal(POLICY.shouldForceConfirmForAlwaysActive(true, [], PK_C), true);
  assert.equal(POLICY.shouldForceConfirmForAlwaysActive(true, [PK_A, PK_B], null), true);
});

// ---- 6. lockKeystore clears sealedText & in-memory coalesce grants -------------

test('lockKeystore clears sealedText, its sweep alarm, and all in-memory coalesce grants', async () => {
  const bg = read('background.js');
  const clearedAlarms = [];
  const sealedText = new Map([['h|pk|ct', { text: 'secret dm', at: Date.now() }]]);
  const contentGrants = new Map([['h|pk|30078', Date.now() + 60000]]);
  const decryptGrants = new Map([['h|pk', Date.now() + 60000]]);
  const pubkeyGrants = new Map([['h|pk', Date.now() + 20000]]);
  const ctx = {
    KS: { lock: async () => {} },
    SIGNER: { clearCache() {} },
    RELAX: { revokeAll: () => Promise.resolve() },
    ZAPREQ: { clear: () => Promise.resolve() },
    markPendingUnlocks() {}, closeSwNwc() {}, syncRelaxBadge() {},
    AUTO_LOCK_ALARM: 'sidecar-auto-lock',
    SEAL_SWEEP_ALARM: 'sidecar-seal-sweep',
    AWAY_SINCE_KEY: 'away',
    LOCK_REASON_KEY: 'reason',
    WEBLN_READ_GRANT_KEY: 'webln',
    qrSecret: 'nsec1secret',
    qrScan: { target: 'lnbc1...' },
    sealedText, contentGrants, decryptGrants, pubkeyGrants,
    chrome: {
      runtime: { lastError: undefined, sendMessage: () => Promise.resolve() },
      alarms: { clear: (name) => clearedAlarms.push(name) },
      storage: { session: { remove(_k, cb) { if (cb) cb(); }, set: () => Promise.resolve() } },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(lift(bg, 'async function lockKeystore(') + ';this.lockKeystore = lockKeystore;', ctx);
  await ctx.lockKeystore(false);
  assert.equal(sealedText.size, 0, 'sealedText plaintext survived lock');
  assert.equal(contentGrants.size, 0, 'contentGrants survived lock');
  assert.equal(decryptGrants.size, 0, 'decryptGrants survived lock');
  assert.equal(pubkeyGrants.size, 0, 'pubkeyGrants survived lock');
  assert.equal(ctx.qrSecret, null);
  assert.equal(ctx.qrScan, null);
  assert.ok(clearedAlarms.includes('sidecar-seal-sweep'), 'seal sweep alarm was not cleared');
});

// ---- 7. SIDECAR_OWNER_SIGN hardening & zero unguarded first-party callers ------

test('SIDECAR_OWNER_SIGN records new replaceable baseline after signing tracked kinds', () => {
  const bg = stripComments(read('background.js'));
  const start = bg.indexOf("case 'SIDECAR_OWNER_SIGN': {");
  const end = bg.indexOf('\n      case ', start + 1);
  const block = bg.slice(start, end);
  assert.match(block, /if \(!ownerPk\) throw new Error\('Missing expectedPubkey for owner sign'\);/);
  const signAt = block.indexOf('KS.ownerSign(message.event, message.expectedPubkey)');
  const recAt = block.indexOf('BASELINE.record(result.pubkey, result, result.created_at || 0)');
  assert.ok(signAt > -1 && recAt > signAt, 'BASELINE.record must run after owner signing');
});

test('every first-party SIDECAR_OWNER_SIGN call site passes expectedPubkey or asPubkey', () => {
  const files = ['sidepanel.js', 'compose.js', 'composer-core.js', 'highlight.js', 'thread.js'];
  for (const file of files) {
    const src = stripComments(read(file));
    const re = /type:\s*['"]SIDECAR_OWNER_SIGN['"][^}]*\}/g;
    let m;
    while ((m = re.exec(src))) {
      // Handle nested object literals like `event: { ... }` by scanning to the matching `}` of the message object.
      const msgStart = src.lastIndexOf('{', m.index);
      let depth = 0;
      let msgEnd = -1;
      for (let i = msgStart; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) { msgEnd = i + 1; break; }
      }
      const snippet = src.slice(msgStart, msgEnd);
      assert.ok(
        /\bexpectedPubkey\b|\basPubkey\b/.test(snippet),
        file + ' has an unguarded SIDECAR_OWNER_SIGN without expectedPubkey/asPubkey: ' + snippet
      );
    }
  }
});
