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
