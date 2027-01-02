'use strict';

// Unit tests for unified NIP-78 settings sync (settings-sync.js + background.js hooks).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const S = require(path.join(ROOT, 'settings-sync.js'));
const BG_SRC = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
const HTML_SRC = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');

const PK_A = 'aa'.repeat(32);
const PK_B = 'bb'.repeat(32);

function baseEvent(overrides = {}) {
  return {
    id: '11'.repeat(32),
    kind: 30078,
    pubkey: PK_A,
    created_at: 1700000000,
    tags: [['d', S.SETTINGS_SYNC_DTAG], ['encryption', 'nip44']],
    content: 'v2_nip44_ciphertext_placeholder',
    sig: '22'.repeat(64),
    ...overrides,
  };
}

test('validateEventEnvelope enforces kind, pubkey, sig, clock skew, d tag, nip44, size, and tombstone', () => {
  const now = 1700000000;
  assert.deepEqual(S.validateEventEnvelope(baseEvent(), PK_A, () => true, now), { ok: true, empty: false });
  assert.equal(S.validateEventEnvelope(baseEvent({ kind: 1 }), PK_A, () => true, now).ok, false);
  assert.equal(S.validateEventEnvelope(baseEvent({ pubkey: PK_B }), PK_A, () => true, now).ok, false);
  assert.equal(S.validateEventEnvelope(baseEvent(), PK_A, () => false, now).ok, false);
  assert.equal(S.validateEventEnvelope(baseEvent({ created_at: now + 61 }), PK_A, () => true, now).ok, false);
  assert.equal(S.validateEventEnvelope(baseEvent({ created_at: now + 60 }), PK_A, () => true, now).ok, true);
  assert.equal(S.validateEventEnvelope(baseEvent({ tags: [['d', 'other'], ['encryption', 'nip44']] }), PK_A, () => true, now).ok, false);
  assert.equal(S.validateEventEnvelope(baseEvent({ tags: [['d', S.SETTINGS_SYNC_DTAG], ['d', S.SETTINGS_SYNC_DTAG], ['encryption', 'nip44']] }), PK_A, () => true, now).ok, false);
  assert.equal(S.validateEventEnvelope(baseEvent({ tags: [['d', S.SETTINGS_SYNC_DTAG]] }), PK_A, () => true, now).ok, false);
  assert.equal(S.validateEventEnvelope(baseEvent({ tags: [['d', S.SETTINGS_SYNC_DTAG], ['encryption', 'nip04']] }), PK_A, () => true, now).ok, false);
  assert.equal(S.validateEventEnvelope(baseEvent({ content: 'x'.repeat(S.SETTINGS_SYNC_MAX_BYTES + 1) }), PK_A, () => true, now).ok, false);

  // Empty tombstone is valid without an encryption tag.
  const tomb = baseEvent({ tags: [['d', S.SETTINGS_SYNC_DTAG]], content: '' });
  assert.deepEqual(S.validateEventEnvelope(tomb, PK_A, () => true, now), { ok: true, empty: true });
});

test('sanitizePayload strictly allowlists values, rejects unsafe customClients, and preserves unknown cross-client keys', () => {
  const raw = {
    v: 1,
    appUpdatedAt: 1700000100,
    accountUpdatedAt: 1700000200,
    app: {
      language: 'es',
      fiatCurrency: 'eur',
      largeSendSats: 999999999,
      replyMode: 'panel',
      noteCountdownSecs: 5,
      autoLockMinutes: 30,
      showClientTag: false,
      // Local-only / sensitive fields must NEVER enter sanitized app output
      panelZoom: 1.5,
      autoZapBy: { [PK_A]: { on: true, perZap: 100, daily: 500 } },
      devIndicator: true,
      // Bad values
      customClients: {
        'custom:good.example': {
          label: 'Good Client',
          url: 'https://good.example/e/{id}',
          profile: 'https://good.example/p/{id}',
          urlForm: 'nevent',
          profileForm: 'npub',
        },
        'custom:evil.example': {
          label: 'Evil',
          url: 'javascript:alert(1)',
          profile: 'https://evil.example/p/{id}',
        },
        'custom:http.example': {
          label: 'Plain HTTP',
          url: 'http://http.example/e/{id}',
          profile: 'https://http.example/p/{id}',
        },
        'custom:spoofed.example': {
          label: 'Mismatched Key',
          url: 'https://actual.example/e/{id}',
          profile: 'https://actual.example/p/{id}',
        },
      },
      // Cross-client future key (e.g. sidecar-ios)
      iosHaptics: true,
    },
    account: {
      theme: 'art-deco', // alias -> industria
      seasonal: 'sleepy-hollow:2026',
      defaultClient: 'custom:good.example',
      defaultZapSats: 500000, // clamped to 9999
      defaultZapMessage: '  Thanks!\n\tGreat post!  ',
      powBits: 22,
      notifWotFilter: false,
      notifBootstrapOff: true,
      nip65Only: true,
      reactionUse: { '🔥': { n: 5, at: 1700000150 }, '👍': { n: 0, at: 0 } },
      iosSwipeAction: 'zap',
    },
  };

  const clean = S.sanitizePayload(raw, {
    validFiat: ['USD', 'EUR', 'GBP'],
    validLanguages: ['en', 'es', 'de'],
    validClients: ['njump', 'primal'],
  });

  assert.equal(clean.v, 1);
  assert.equal(clean.app.language, 'es');
  assert.equal(clean.app.fiatCurrency, 'EUR');
  assert.equal(clean.app.largeSendSats, 10000000);
  assert.equal(clean.app.replyMode, 'panel');
  assert.equal(clean.app.autoLockMinutes, 30);
  assert.equal(clean.app.showClientTag, false);
  assert.equal(Object.keys(clean.app.customClients).length, 1);
  assert.equal(clean.app.customClients['custom:good.example'].label, 'Good Client');
  assert.equal('panelZoom' in clean.app, false);
  assert.equal('autoZapBy' in clean.app, false);
  assert.equal('devIndicator' in clean.app, false);

  assert.equal(clean.account.theme, 'industria');
  assert.equal(clean.account.seasonal, 'sleepy-hollow:2026');
  assert.equal(clean.account.defaultClient, 'custom:good.example');
  assert.equal(clean.account.defaultZapSats, 9999);
  assert.equal(clean.account.defaultZapMessage, 'Thanks! Great post!');
  assert.equal(clean.account.powBits, 22);
  assert.equal(clean.account.notifWotFilter, false);
  assert.equal(clean.account.notifBootstrapOff, true);
  assert.equal(clean.account.nip65Only, true);
  assert.deepEqual(clean.account.reactionUse, { '🔥': { n: 5, at: 1700000150 } });

  // Unknown keys are preserved cleanly for outbound round-tripping
  assert.equal(clean.unknownApp.iosHaptics, true);
  assert.equal(clean.unknownAccount.iosSwipeAction, 'zap');

  // Invalid version returns null
  assert.equal(S.sanitizePayload({ v: 99, app: {}, account: {} }), null);

  // Array-form reactionUse (from mobile clients) normalizes into object map
  const fromIos = S.sanitizePayload({ v: 1, app: {}, account: { reactionUse: ['🤙', '⚡', '🤙'] } });
  assert.deepEqual(Object.keys(fromIos.account.reactionUse), ['🤙', '⚡']);
});

test('buildOutboundPayload merges preserved unknown keys without overwriting local keys', () => {
  const out = S.buildOutboundPayload({
    localApp: { fiatCurrency: 'USD', showClientTag: true },
    localAccount: { theme: 'metropolis', defaultZapMessage: 'gm!' },
    appUpdatedAt: 1700000500,
    accountUpdatedAt: 1700000600,
    lastRemote: {
      unknownApp: { iosHaptics: true, fiatCurrency: 'SHOULD_NOT_WIN' },
      unknownAccount: { iosSwipeAction: 'zap', theme: 'SHOULD_NOT_WIN' },
    },
  });
  assert.equal(out.app.iosHaptics, true);
  assert.equal(out.app.fiatCurrency, 'USD');
  assert.equal(out.account.iosSwipeAction, 'zap');
  assert.equal(out.account.theme, 'metropolis');
});

test('computeRestorePatch resolves app and account timestamps independently', () => {
  const remote = S.sanitizePayload({
    v: 1,
    appUpdatedAt: 200,
    accountUpdatedAt: 50,
    app: { replyMode: 'panel', fiatCurrency: 'JPY' },
    account: { theme: 'nixie', defaultZapSats: 42, reactionUse: { '🔥': { n: 3, at: 50 } } },
  });

  // Case 1: Fresh browser gets both app and account
  const fresh = S.computeRestorePatch({ remote, localMeta: { appUpdatedAt: 0, accountUpdatedAt: 0 }, isFreshInstall: true });
  assert.equal(fresh.applyApp, true);
  assert.equal(fresh.applyAccount, true);
  assert.equal(fresh.appPatch.replyMode, 'panel');
  assert.equal(fresh.appPatch.replyInOverlay, false);
  assert.equal(fresh.accountPatch.theme, 'nixie');
  assert.equal('reactionUse' in fresh.accountPatch, false);
  assert.deepEqual(fresh.reactionUse, { '🔥': { n: 3, at: 50 } });

  // Case 2: Local account is newer (100 > 50), remote app is newer (200 > 150)
  const partial = S.computeRestorePatch({ remote, localMeta: { appUpdatedAt: 150, accountUpdatedAt: 100 }, isFreshInstall: false });
  assert.equal(partial.applyApp, true);
  assert.equal(partial.applyAccount, false);
  assert.equal(partial.accountPatch, null);
  assert.equal(partial.reactionUse, null);
  assert.equal(partial.nextAppUpdatedAt, 200);
  assert.equal(partial.nextAccountUpdatedAt, 100);

  // Case 3: Local is equal or newer on both -> no-op
  const noop = S.computeRestorePatch({ remote, localMeta: { appUpdatedAt: 200, accountUpdatedAt: 50 }, isFreshInstall: false });
  assert.equal(noop.applyApp, false);
  assert.equal(noop.applyAccount, false);
});

test('background.js marks sync dirty only for synced settings and applies remote patches without dirtying or touching autoZapBy', async () => {
  const start = BG_SRC.indexOf('const SETTINGS_SYNC_KEY =');
  const end = BG_SRC.indexOf('// ---- encrypted local stores', start);
  const helpersSrc = BG_SRC.slice(start, end);

  const setSettingsStart = BG_SRC.indexOf("      case 'SIDECAR_SET_SETTINGS': {");
  const getPermsIdx = BG_SRC.indexOf("      case 'SIDECAR_GET_PERMISSIONS':", setSettingsStart);
  const casesSrc = BG_SRC.slice(setSettingsStart, getPermsIdx);

  const store = {
    sidecar_settings: {
      autoZapBy: { [PK_A]: { on: true, perZap: 21, daily: 100 } },
      panelZoom: 1.25,
    },
  };
  const sget = async (k) => (k ? { [k]: store[k] } : { ...store });
  const sset = async (obj) => { Object.assign(store, obj); };

  const ctx = vm.createContext({
    sget, sset,
    KS: { getActivePubkey: async () => PK_A },
    POW_BITS: [16, 20, 22, 24],
    resolveReplyMode: (s) => s.replyMode || (s.replyInOverlay === false ? 'panel' : 'overlay'),
    largeSendLimit: (s) => Math.min(10000000, Math.max(1, Number(s.largeSendSats) || 5000)),
    sanitizeZapMessage: (raw) => (typeof raw === 'string' ? raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200) : ''),
    activeOverlayFrames: new Map(),
    hideOverlayInTab: () => {},
    createPayMenu: () => {},
    refreshReplyPageMenu: () => {},
    pushPageSettings: () => {},
    bumpAutoLock: () => {},
    AUTO_LOCK_ALARM: 'sidecar-auto-lock',
    chrome: { alarms: { clear: async () => {} } },
    self: { SidecarI18n: { reload: async () => {} } },
    RELAX: { revokeOtherAccounts: async () => {} },
    syncRelaxBadge: () => {},
    replyModePref: 'overlay',
    crypto: globalThis.crypto,
    Set, Math, Number, Object, Array, Date,
  });

  vm.runInContext(helpersSrc + `
    async function dispatch(message) {
      let result;
      switch (message.type) {
        ${casesSrc}
      }
      return result;
    }
  `, ctx);

  // 1. Local-only settings NEVER mark sync dirty
  await ctx.dispatch({ type: 'SIDECAR_SET_SETTINGS', settings: { panelZoom: 1.5, settingsSectionsOpen: { theme: true }, devIndicator: false } });
  assert.equal(store.sidecar_settings_sync, undefined, 'local-only settings must not mark sync dirty');

  // 2. Synced app setting DOES mark sync dirty
  await ctx.dispatch({ type: 'SIDECAR_SET_SETTINGS', settings: { fiatCurrency: 'EUR' } });
  assert.equal(store.sidecar_settings_sync.dirty[PK_A], true);
  assert.ok(store.sidecar_settings_sync.appUpdatedAt > 0);

  // 3. Applying synced settings restores values, clears dirty, and NEVER touches autoZapBy or panelZoom
  const applied = await ctx.dispatch({
    type: 'SIDECAR_APPLY_SYNCED_SETTINGS',
    pubkey: PK_A,
    appPatch: { fiatCurrency: 'GBP', showClientTag: false, autoZapBy: { [PK_A]: { on: false, perZap: 999, daily: 999 } }, panelZoom: 0.5 },
    accountPatch: { theme: 'metropolis', defaultZapSats: 100, defaultZapMessage: 'gm!', nip65Only: true },
    reactionUse: { '⚡': { n: 4, at: 1700000100 } },
    nextAppUpdatedAt: 1700009999,
    nextAccountUpdatedAt: 1700009999,
    lastPullAt: 1700009999,
    clearDirty: true,
    noticeShown: true,
  });
  assert.equal(applied.ok, true);
  assert.equal(store.sidecar_settings.fiatCurrency, 'GBP');
  assert.equal(store.sidecar_settings.showClientTag, false);
  assert.equal(store.sidecar_settings.themeBy[PK_A], 'metropolis');
  assert.equal(store.sidecar_settings.zapDefaultBy[PK_A], 100);
  assert.equal(store.sidecar_settings.zapMessageBy[PK_A], 'gm!');
  assert.equal(store.sidecar_settings.nip65OnlyBy[PK_A], true);
  assert.deepEqual(store.sidecar_settings.autoZapBy, { [PK_A]: { on: true, perZap: 21, daily: 100 } }, 'autoZapBy must stay untouched');
  assert.equal(store.sidecar_settings.panelZoom, 1.5, 'panelZoom must stay untouched');
  assert.deepEqual(store['sidecar_reaction_use:' + PK_A], { '⚡': { n: 4, at: 1700000100 } });
  assert.equal(store.sidecar_settings_sync.dirty[PK_A], false);
  assert.equal(store.sidecar_settings_sync.noticeShown, true);
});

test('SIDECAR_OWNER_SIGN skips Recent activity for silent sidecar:settings kind 30078 events only', async () => {
  const start = BG_SRC.indexOf("      case 'SIDECAR_OWNER_SIGN': {");
  const end = BG_SRC.indexOf("      case 'SIDECAR_OWNER_ENCRYPT':", start);
  const block = BG_SRC.slice(start, end);

  const logged = [];
  const ctx = vm.createContext({
    POLICY: { findKeyOrConnection: (s) => (/nsec1/.test(s || '') ? { kind: 'private-key' } : null) },
    KS: {
      isLocked: () => false,
      getActivePubkey: async () => PK_A,
      ownerSign: async (ev, expectedPk) => ({ ...ev, id: 'aa'.repeat(32), pubkey: expectedPk || PK_A, sig: 'bb'.repeat(64) }),
      ownerSignAs: async (ev, asPk) => ({ ...ev, id: 'aa'.repeat(32), pubkey: asPk, sig: 'bb'.repeat(64) }),
    },
    BASELINE: {
      check: async () => null,
      isTracked: () => false,
      record: async () => {},
    },
    rememberPublishedRelays: async () => {},
    OWNER_ACTIVITY_SKIP_KINDS: new Set([22242, 27235, 31234]),
    normalizeOwnerSignEvent: (ev) => ev,
    normalizeKind: (k) => Number(k),
    isDestructiveWrite: () => false,
    logActivity: async (entry) => { logged.push(entry); },
    bumpAutoLock: () => {},
    Array, Date, Error,
  });

  const helperStart = BG_SRC.indexOf('function isSilentSettingsSyncEvent(');
  const helperEnd = BG_SRC.indexOf('\n}\n', helperStart) + 3;
  vm.runInContext(BG_SRC.slice(helperStart, helperEnd), ctx);
  vm.runInContext(`
    async function run(message) {
      let result;
      switch (message.type) {
        ${block}
      }
      return result;
    }
  `, ctx);

  // Silent settings sync event -> NOT logged
  await ctx.run({
    type: 'SIDECAR_OWNER_SIGN',
    expectedPubkey: PK_A,
    silentActivity: true,
    event: { kind: 30078, created_at: 1700000000, tags: [['d', 'sidecar:settings'], ['encryption', 'nip44']], content: 'cipher' },
  });
  assert.equal(logged.length, 0, 'silent settings sync event must not clutter Recent activity');

  // Non-silent kind 30078 (e.g. NWC backup) -> still logged
  await ctx.run({
    type: 'SIDECAR_OWNER_SIGN',
    expectedPubkey: PK_A,
    event: { kind: 30078, created_at: 1700000000, tags: [['d', 'sidecar:nwc-backup']], content: 'cipher' },
  });
  assert.equal(logged.length, 1);

  // Silent flag on non-settings event (kind 1) -> still logged!
  await ctx.run({
    type: 'SIDECAR_OWNER_SIGN',
    expectedPubkey: PK_A,
    silentActivity: true,
    event: { kind: 1, created_at: 1700000000, tags: [], content: 'hello' },
  });
  assert.equal(logged.length, 2);

  // The kind 5 that asks relays to delete the settings event -> NOT logged
  await ctx.run({
    type: 'SIDECAR_OWNER_SIGN',
    expectedPubkey: PK_A,
    silentActivity: true,
    event: { kind: 5, created_at: 1700000000, tags: [['a', '30078:' + PK_A + ':sidecar:settings'], ['k', '30078']], content: '' },
  });
  assert.equal(logged.length, 2, 'deleting synced settings must not clutter Recent activity');

  // A kind 5 for anything else, even marked silent -> still logged
  await ctx.run({
    type: 'SIDECAR_OWNER_SIGN',
    expectedPubkey: PK_A,
    silentActivity: true,
    event: { kind: 5, created_at: 1700000000, tags: [['a', '30078:' + PK_A + ':sidecar:nwc-backup']], content: '' },
  });
  assert.equal(logged.length, 3);
  await ctx.run({
    type: 'SIDECAR_OWNER_SIGN',
    expectedPubkey: PK_A,
    silentActivity: true,
    event: { kind: 5, created_at: 1700000000, tags: [['a', '30078:' + PK_A + ':sidecar:settings'], ['e', 'cc'.repeat(32)]], content: '' },
  });
  assert.equal(logged.length, 4, 'a kind 5 that also deletes a note is not a settings-sync write');
});

test('sidepanel.html loads settings-sync.js before sidepanel.js and includes Settings sync UI controls', () => {
  const syncScriptIdx = HTML_SRC.indexOf('<script src="settings-sync.js"></script>');
  const panelScriptIdx = HTML_SRC.indexOf('<script src="sidepanel.js"></script>');
  assert.ok(syncScriptIdx > 0 && panelScriptIdx > syncScriptIdx, 'settings-sync.js must load before sidepanel.js');
  assert.match(HTML_SRC, /id="settings-sync-toggle"/);
  assert.match(HTML_SRC, /id="settings-sync-status"/);
  assert.match(HTML_SRC, /id="settings-sync-now"/);
  assert.match(HTML_SRC, /id="settings-sync-delete"/);
});

// ---- per-setting merge and writer identity ----

const WRITER_A = 'a1'.repeat(16);
const WRITER_B = 'b2'.repeat(16);

function remoteFrom(raw) {
  return S.sanitizePayload({ v: 1, ...raw });
}

test('mergeSettings keeps both browsers’ edits to different settings', () => {
  // Browser B changed the zap amount at 300; browser A changed the theme at 400. Under the
  // old bucket rule A's newer account bucket would have carried its stale zap amount over B's.
  const remote = remoteFrom({
    writerId: WRITER_B,
    accountUpdatedAt: 300,
    accountFieldAt: { defaultZapSats: 300, theme: 100 },
    account: { theme: 'speakeasy', defaultZapSats: 500 },
  });
  const merge = S.mergeSettings({
    remote,
    local: { app: {}, account: { theme: 'nixie', defaultZapSats: 21 } },
    localMeta: { accountFieldAt: { theme: 400 }, legacyAccountAt: 1 },
    writerId: WRITER_A,
  });
  assert.deepEqual(merge.accountPatch, { defaultZapSats: 500 }, 'B’s zap amount comes in');
  assert.equal(merge.localAhead, true, 'A’s newer theme is owed to the relay');
  assert.deepEqual(merge.remoteWon, ['account.defaultZapSats']);
  assert.equal(merge.accountFieldAt.defaultZapSats, 300, 'the adopted stamp is recorded');
});

test('mergeSettings resolves a same-setting conflict the same way on both browsers', () => {
  const mk = (writerId, theme) => remoteFrom({ writerId, accountFieldAt: { theme: 500 }, account: { theme } });
  // On A, looking at B's event:
  const onA = S.mergeSettings({
    remote: mk(WRITER_B, 'bauhaus'),
    local: { app: {}, account: { theme: 'nixie' } },
    localMeta: { accountFieldAt: { theme: 500 } },
    writerId: WRITER_A,
  });
  // On B, looking at A's event:
  const onB = S.mergeSettings({
    remote: mk(WRITER_A, 'nixie'),
    local: { app: {}, account: { theme: 'bauhaus' } },
    localMeta: { accountFieldAt: { theme: 500 } },
    writerId: WRITER_B,
  });
  // B's writer id sorts higher, so both end on bauhaus.
  assert.deepEqual(onA.accountPatch, { theme: 'bauhaus' });
  assert.equal(onB.accountPatch, null);
  assert.equal(onB.localAhead, true);

  // A strictly newer edit wins regardless of writer id.
  const newer = S.mergeSettings({
    remote: mk(WRITER_B, 'bauhaus'),
    local: { app: {}, account: { theme: 'nixie' } },
    localMeta: { accountFieldAt: { theme: 501 } },
    writerId: WRITER_A,
  });
  assert.equal(newer.accountPatch, null);
  assert.equal(newer.localAhead, true);
});

test('mergeSettings combines quick-reaction counts instead of replacing them', () => {
  const remote = remoteFrom({
    writerId: WRITER_B,
    account: { reactionUse: { '🔥': { n: 5, at: 100 }, '⚡': { n: 1, at: 90 } } },
  });
  const merge = S.mergeSettings({
    remote,
    local: { app: {}, account: { reactionUse: { '🔥': { n: 2, at: 200 }, '🤙': { n: 3, at: 150 } } } },
    localMeta: {},
    writerId: WRITER_A,
  });
  assert.deepEqual(merge.reactionUse, {
    '🔥': { n: 5, at: 200 },
    '🤙': { n: 3, at: 150 },
    '⚡': { n: 1, at: 90 },
  });
  assert.equal(merge.localAhead, true, '🤙 is not on the relay yet');
  assert.equal(merge.accountPatch, null, 'reactions never ride in the account patch');
});

test('mergeReactionUse keeps the most used when the union is over the cap', () => {
  const a = {};
  const b = {};
  for (let i = 0; i < 30; i++) a['a' + i] = { n: i + 1, at: i };
  for (let i = 0; i < 30; i++) b['b' + i] = { n: i + 100, at: i };
  const out = S.mergeReactionUse(a, b, 40);
  assert.equal(Object.keys(out).length, 40);
  for (let i = 0; i < 30; i++) assert.ok(out['b' + i], 'every higher count survives');
  assert.equal(out.a0, undefined, 'the least used goes first');
});

test('mergeSettings reads an event from before per-setting stamps as one bucket edit', () => {
  // No appFieldAt: every app setting in it counts as edited at appUpdatedAt (300).
  const legacy = remoteFrom({ appUpdatedAt: 300, app: { fiatCurrency: 'JPY', showClientTag: false } });
  const merge = S.mergeSettings({
    remote: legacy,
    local: { app: { fiatCurrency: 'EUR', showClientTag: true }, account: {} },
    localMeta: { appFieldAt: { showClientTag: 400 }, legacyAppAt: 1 },
    writerId: WRITER_A,
  });
  assert.deepEqual(merge.appPatch, { fiatCurrency: 'JPY' }, 'the older-stamped local value gives way');
  assert.equal(merge.localAhead, true, 'the newer local edit is kept and owed');
});

test('mergeSettings on a fresh install takes everything the relay has', () => {
  const remote = remoteFrom({
    writerId: WRITER_B,
    appFieldAt: { replyMode: 50 },
    app: { replyMode: 'panel', fiatCurrency: 'EUR' },
    account: { theme: 'nixie' },
  });
  const merge = S.mergeSettings({
    remote,
    local: { app: { replyMode: 'overlay', fiatCurrency: 'USD' }, account: { theme: 'speakeasy' } },
    localMeta: { legacyAppAt: 0, legacyAccountAt: 0 },
    writerId: WRITER_A,
  });
  assert.deepEqual(merge.appPatch, { replyMode: 'panel', fiatCurrency: 'EUR', replyInOverlay: false });
  assert.deepEqual(merge.accountPatch, { theme: 'nixie' });
  assert.equal(merge.localAhead, false);
});

test('mergeSettings marks a setting the relay lacks as owed, and an identical copy as settled', () => {
  const remote = remoteFrom({ writerId: WRITER_B, appFieldAt: { fiatCurrency: 10 }, app: { fiatCurrency: 'EUR' } });
  const same = S.mergeSettings({
    remote,
    local: { app: { fiatCurrency: 'EUR' }, account: {} },
    localMeta: { appFieldAt: { fiatCurrency: 10 } },
    writerId: WRITER_A,
  });
  assert.equal(same.localAhead, false);
  assert.equal(same.appPatch, null);
  const extra = S.mergeSettings({
    remote,
    local: { app: { fiatCurrency: 'EUR', nameSearch: 'follows' }, account: {} },
    localMeta: { appFieldAt: { fiatCurrency: 10 } },
    writerId: WRITER_A,
  });
  assert.equal(extra.localAhead, true);
});

test('buildOutboundPayload carries the writer, session, base event and per-setting stamps', () => {
  const out = S.buildOutboundPayload({
    localApp: { fiatCurrency: 'USD' },
    localAccount: { theme: 'nixie' },
    appUpdatedAt: 100,
    accountUpdatedAt: 100,
    writerId: WRITER_A,
    sessionId: 'c3'.repeat(8),
    baseEventId: 'dd'.repeat(32),
    appFieldAt: { fiatCurrency: 250, language: 999 },
    accountFieldAt: { theme: 1 },
  });
  assert.equal(out.writerId, WRITER_A);
  assert.equal(out.sessionId, 'c3'.repeat(8));
  assert.equal(out.baseEventId, 'dd'.repeat(32));
  assert.deepEqual(out.appFieldAt, { fiatCurrency: 250 }, 'only settings in the payload, and no ancient stamps');
  assert.deepEqual(out.accountFieldAt, {});
  assert.equal(out.appUpdatedAt, 250, 'the bucket is the newest of its settings for older readers');
  assert.equal(out.accountUpdatedAt, 100);

  // A round trip through sanitizePayload keeps them; bad ones are dropped.
  const back = S.sanitizePayload(JSON.parse(JSON.stringify(out)));
  assert.equal(back.writerId, WRITER_A);
  assert.equal(back.baseEventId, 'dd'.repeat(32));
  assert.deepEqual(back.appFieldAt, { fiatCurrency: 250 });
  const bad = S.sanitizePayload({ v: 1, writerId: 'nope', sessionId: '<x>', baseEventId: 7, appFieldAt: { panelZoom: 5, fiatCurrency: -1 }, app: {}, account: {} });
  assert.equal(bad.writerId, null);
  assert.equal(bad.sessionId, null);
  assert.equal(bad.baseEventId, null);
  assert.deepEqual(bad.appFieldAt, {});
  assert.equal(S.sanitizePayload({ v: 1, app: {}, account: {} }).appFieldAt, null, 'absent maps stay absent');
});

test('sanitizePayload accepts the name-search source and a wss relay only', () => {
  const ok = S.sanitizePayload({ v: 1, app: { nameSearch: 'custom', nameSearchRelay: 'wss://relay.example.com' }, account: {} });
  assert.equal(ok.app.nameSearch, 'custom');
  assert.equal(ok.app.nameSearchRelay, 'wss://relay.example.com');
  const cleared = S.sanitizePayload({ v: 1, app: { nameSearchRelay: '' }, account: {} });
  assert.equal(cleared.app.nameSearchRelay, '');
  const bad = S.sanitizePayload({ v: 1, app: { nameSearch: 'everyone', nameSearchRelay: 'https://evil.example' }, account: {} });
  assert.equal('nameSearch' in bad.app, false);
  assert.equal('nameSearchRelay' in bad.app, false);
  assert.equal(S.sanitizePayload({ v: 1, app: { nameSearchRelay: 'wss://' + 'a'.repeat(300) }, account: {} }).app.nameSearchRelay, undefined);
  assert.ok(S.APP_SYNC_KEYS.includes('nameSearch') && S.APP_SYNC_KEYS.includes('nameSearchRelay'));
});

test('classifyRemote tells another browser’s write from this one’s', () => {
  const last = { eventId: 'e1'.repeat(32) };
  assert.deepEqual(S.classifyRemote({ eventId: 'e1'.repeat(32), remote: { writerId: WRITER_B }, lastRemote: last, writerId: WRITER_A }),
    { isNew: false, isForeign: false }, 'the event this browser already has');
  assert.deepEqual(S.classifyRemote({ eventId: 'e2'.repeat(32), remote: { writerId: WRITER_B }, lastRemote: last, writerId: WRITER_A }),
    { isNew: true, isForeign: true });
  assert.deepEqual(S.classifyRemote({ eventId: 'e2'.repeat(32), remote: { writerId: WRITER_A }, lastRemote: last, writerId: WRITER_A }),
    { isNew: true, isForeign: false }, 'this browser’s own write it lost track of');
  assert.deepEqual(S.classifyRemote({ eventId: 'e2'.repeat(32), remote: { writerId: null }, lastRemote: last, writerId: WRITER_A }),
    { isNew: true, isForeign: true }, 'an older writer that cannot say who it is');
});

test('isForeignTombstone stops sync only for a removal made elsewhere after the last sync', () => {
  const tomb = (id, at) => ({ id, created_at: at, content: '' });
  const last = { eventId: 'e1'.repeat(32), createdAt: 500 };
  assert.equal(S.isForeignTombstone({ event: tomb('e2'.repeat(32), 600), lastRemote: last }), true);
  assert.equal(S.isForeignTombstone({ event: tomb('e2'.repeat(32), 400), lastRemote: last }), false, 'older than what was synced');
  assert.equal(S.isForeignTombstone({ event: tomb('e2'.repeat(32), 600), lastRemote: null }), false, 'this browser removed it, or never synced');
  assert.equal(S.isForeignTombstone({ event: { id: 'e2'.repeat(32), created_at: 600, content: 'x' }, lastRemote: last }), false);
});

test('background.js stamps each setting, guards in-flight pushes, and migrates old state once', async () => {
  const start = BG_SRC.indexOf('const SETTINGS_SYNC_KEY =');
  const end = BG_SRC.indexOf('// ---- encrypted local stores', start);
  const helpersSrc = BG_SRC.slice(start, end);
  const setSettingsStart = BG_SRC.indexOf("      case 'SIDECAR_SET_SETTINGS': {");
  const getPermsIdx = BG_SRC.indexOf("      case 'SIDECAR_GET_PERMISSIONS':", setSettingsStart);
  const casesSrc = BG_SRC.slice(setSettingsStart, getPermsIdx);

  const store = {
    sidecar_settings: {},
    // State written by the previous release: bucket stamps only, an edit still unsent.
    sidecar_settings_sync: {
      enabled: true,
      appUpdatedAt: 1000,
      accountUpdatedAt: { [PK_A]: 900, [PK_B]: 800 },
      dirty: { [PK_A]: true },
    },
  };
  const session = {};
  const sget = async (k) => (k ? { [k]: store[k] } : { ...store });
  const sset = async (obj) => { Object.assign(store, JSON.parse(JSON.stringify(obj))); };
  const ctx = vm.createContext({
    sget, sset,
    KS: { getActivePubkey: async () => PK_A },
    POW_BITS: [16, 20, 22, 24],
    resolveReplyMode: (s) => s.replyMode || (s.replyInOverlay === false ? 'panel' : 'overlay'),
    largeSendLimit: (s) => Math.min(10000000, Math.max(1, Number(s.largeSendSats) || 5000)),
    sanitizeZapMessage: (raw) => (typeof raw === 'string' ? raw.trim() : ''),
    activeOverlayFrames: new Map(),
    hideOverlayInTab: () => {},
    createPayMenu: () => {},
    refreshReplyPageMenu: () => {},
    pushPageSettings: () => {},
    bumpAutoLock: () => {},
    AUTO_LOCK_ALARM: 'sidecar-auto-lock',
    chrome: {
      alarms: { clear: async () => {} },
      storage: { session: { get: async (k) => ({ [k]: session[k] }), set: async (o) => Object.assign(session, o) } },
    },
    self: { SidecarI18n: { reload: async () => {} } },
    RELAX: { revokeOtherAccounts: async () => {} },
    syncRelaxBadge: () => {},
    replyModePref: 'overlay',
    crypto: globalThis.crypto,
    Set, Math, Number, Object, Array, Date, JSON,
  });
  vm.runInContext(helpersSrc + `
    async function dispatch(message) {
      let result;
      switch (message.type) {
        ${casesSrc}
      }
      return result;
    }
  `, ctx);

  // Migration: a writer id is made once; the unsent edit keeps its bucket stamp, an
  // account with nothing waiting reads as ancient.
  const first = await ctx.dispatch({ type: 'SIDECAR_GET_SETTINGS_SYNC' });
  assert.match(first.writerId, /^[0-9a-f]{32}$/);
  assert.match(first.sessionId, /^[0-9a-f]{16}$/);
  assert.equal(first.legacyAppAt, 1000);
  assert.equal(first.legacyAccountAt[PK_A], 900);
  assert.equal(first.legacyAccountAt[PK_B], 1);
  const again = await ctx.dispatch({ type: 'SIDECAR_GET_SETTINGS_SYNC' });
  assert.equal(again.writerId, first.writerId, 'the writer id is stable');
  assert.equal(again.sessionId, first.sessionId, 'the session id is stable within a session');

  // Each setting gets its own stamp; replyInOverlay stamps replyMode.
  await ctx.dispatch({ type: 'SIDECAR_SET_SETTINGS', settings: { fiatCurrency: 'EUR', replyInOverlay: false, panelZoom: 1.2 } });
  let st = store.sidecar_settings_sync;
  assert.ok(st.appFieldAt.fiatCurrency >= 1000);
  assert.equal(st.appFieldAt.replyMode, st.appFieldAt.fiatCurrency);
  assert.equal('panelZoom' in st.appFieldAt, false);
  assert.equal('replyInOverlay' in st.appFieldAt, false);

  // Onboarding's theme through SIDECAR_SET_SETTINGS is the active account's theme.
  await ctx.dispatch({ type: 'SIDECAR_SET_SETTINGS', settings: { theme: 'nixie' } });
  st = store.sidecar_settings_sync;
  assert.ok(st.accountFieldAt[PK_A].theme > 0);
  assert.equal('theme' in st.appFieldAt, false);

  // Reaction use marks its own stamp.
  await ctx.dispatch({ type: 'SIDECAR_UPDATE_SETTINGS_SYNC', markAccountDirty: true, changedKeys: ['reactionUse'], pubkey: PK_A });
  st = store.sidecar_settings_sync;
  assert.ok(st.accountFieldAt[PK_A].reactionUse > 0);

  // In-flight guard: a push that started at seq N does not clear an edit made at N+1.
  const seqAtStart = st.writeSeq[PK_A];
  await ctx.dispatch({ type: 'SIDECAR_SET_SETTINGS', settings: { hideBalances: true } });
  await ctx.dispatch({ type: 'SIDECAR_UPDATE_SETTINGS_SYNC', pubkey: PK_A, clearDirtyIfSeq: seqAtStart });
  assert.equal(store.sidecar_settings_sync.dirty[PK_A], true, 'the mid-flight edit is still owed');
  await ctx.dispatch({ type: 'SIDECAR_UPDATE_SETTINGS_SYNC', pubkey: PK_A, clearDirtyIfSeq: store.sidecar_settings_sync.writeSeq[PK_A] });
  assert.equal(store.sidecar_settings_sync.dirty[PK_A], false);

  // Stamps adopted from the relay never move backwards.
  const fiatAt = store.sidecar_settings_sync.appFieldAt.fiatCurrency;
  await ctx.dispatch({
    type: 'SIDECAR_APPLY_SYNCED_SETTINGS',
    pubkey: PK_A,
    appPatch: { showClientTag: false },
    appFieldAt: { showClientTag: fiatAt + 50, fiatCurrency: 5 },
    accountFieldAt: { theme: 7 },
  });
  st = store.sidecar_settings_sync;
  assert.equal(st.appFieldAt.showClientTag, fiatAt + 50);
  assert.equal(st.appFieldAt.fiatCurrency, fiatAt);
  assert.ok(st.accountFieldAt[PK_A].theme > 7);
  assert.equal(store.sidecar_settings.showClientTag, false);
});
