'use strict';

// Unified NIP-78 settings persistence (kind 30078, d = "sidecar:settings", NIP-44 self-encrypted).
//
// Pure core module — zero Chrome/DOM/network dependencies so it runs in both the panel
// (window.SidecarSettingsSync) and Node unit tests (require('./settings-sync.js')).
//
// Security contract:
//   - Only allowlisted preference keys ever leave the device or enter local storage.
//   - Keys, PINs, site permissions, standing grants, Auto Zaps / WebLN budgets, NWC
//     connections, panelZoom, dev flags, and activity logs are structurally excluded.
//   - Every restored value is clamped and validated before touching sidecar_settings.
//   - Unknown keys inside `app` / `account` are preserved across round-trips so
//     Chrome, Firefox, and sidecar-ios never erase each other's platform-specific keys.
//
// Two browsers, one event:
//   - Every write carries, inside the ciphertext, the writer that made it (`writerId`, one
//     per browser profile), the browser session (`sessionId`), and the event it was merged
//     from (`baseEventId`). None of it is in a tag, so a relay cannot count someone's devices.
//   - Every write also carries a timestamp per setting (`appFieldAt`, `accountFieldAt`), so
//     a merge keeps the newest value of each setting instead of the newest whole bucket.
//     An edit to the theme on one browser and to the zap amount on another both survive.
//   - Quick reactions are usage counts, so they are combined, never replaced.

(function (root) {
  const SETTINGS_SYNC_DTAG = 'sidecar:settings';
  const SETTINGS_SYNC_VERSION = 1;
  const SETTINGS_SYNC_MAX_BYTES = 65536;
  const MAX_CUSTOM_CLIENTS = 20;
  const MAX_UNKNOWN_KEYS = 40;
  const MAX_REACTION_ENTRIES = 40;

  const DEFAULT_VALID_THEMES = [
    'speakeasy', 'metropolis', 'film-noir', 'brownstone', 'nixie', 'cast-iron',
    'wabi-sabi', 'constellation', 'jazz-age', 'departures', 'industria', 'aegean',
    'bauhaus', 'populuxe', 'par-avion', 'werkstatte', 'ukiyo-e', 'mycelium',
    'ben-day', 'turnstile',
  ];
  const DEFAULT_THEME_ALIASES = { 'art-deco': 'industria' };
  const DEFAULT_POW_BITS = [16, 18, 20, 22];
  const DEFAULT_AUTO_LOCK = [0, 5, 15, 30, 60, 480, 1440];
  const DEFAULT_COUNTDOWN_SECS = [5, 10, 15, 25, 30];
  const DEFAULT_NOTE_FORMS = ['hex', 'note', 'nevent-short', 'nevent'];
  const DEFAULT_PROFILE_FORMS = ['hex', 'npub', 'nprofile'];
  const DEFAULT_REPLY_MODES = ['overlay', 'panel', 'off'];
  const DEFAULT_ZAP_MAX = 9999;
  const DEFAULT_ZAP_MSG_MAX = 200;
  const DEFAULT_LARGE_SEND_MAX = 10000000;

  const APP_SYNC_KEYS = Object.freeze([
    'language',
    'seasonalOffers',
    'reduceBalanceMotion',
    'onThisDay',
    'literaryQuotes',
    'zapFlash',
    'fiatCurrency',
    'fiatDisabled',
    'hideBalances',
    'autoHideBalances',
    'pinBalanceBar',
    'overviewBalance',
    'zapPictures',
    'largeSendSats',
    'btcSweep',
    'customClients',
    'reuseClientTab',
    'showPayButton',
    'payPillAnywhere',
    'weblnTakeover',
    'composeInTab',
    'composeLarge',
    'replyMode',
    'noteCountdown',
    'noteCountdownSecs',
    'showClientTag',
    'videoImeta',
    'imageBlurhash',
    'muteReasonPrompt',
    'liveVideoEnabled',
    'autoLockMinutes',
    'confirmDataSync',
    'relaxPerAccount',
    'nameSearch',
    'nameSearchRelay',
  ]);

  const ACCOUNT_SYNC_KEYS = Object.freeze([
    'theme',
    'seasonal',
    'defaultClient',
    'defaultZapSats',
    'defaultZapMessage',
    'powBits',
    'notifWotFilter',
    'notifBootstrapOff',
    'nip65Only',
    'reactionUse',
  ]);

  const APP_KEY_SET = new Set(APP_SYNC_KEYS);
  const ACCOUNT_KEY_SET = new Set(ACCOUNT_SYNC_KEYS);
  const NAME_SEARCH_SOURCES = ['follows', 'account', 'default', 'custom'];
  const WRITER_ID_RE = /^[0-9a-f]{32}$/;
  const SESSION_ID_RE = /^[0-9a-f]{12,32}$/;
  const EVENT_ID_RE = /^[0-9a-f]{64}$/;
  // What a missing per-setting timestamp reads as, on an event that carries the maps:
  // older than any real edit, so a value nobody has touched since the upgrade never
  // overrules one somebody has.
  const ANCIENT = 1;

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function sanitizeZapMessage(raw, maxLen = DEFAULT_ZAP_MSG_MAX) {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
  }

  function sanitizeTimestamp(v) {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function validateEventEnvelope(event, expectedPubkey, verifyEventFn, nowSec = Math.floor(Date.now() / 1000)) {
    if (!event || typeof event !== 'object') return { ok: false, reason: 'Missing event' };
    if (event.kind !== 30078) return { ok: false, reason: 'Wrong kind' };
    if (!expectedPubkey || event.pubkey !== expectedPubkey) return { ok: false, reason: 'Wrong pubkey' };
    if (typeof verifyEventFn === 'function' && !verifyEventFn(event)) return { ok: false, reason: 'Invalid signature' };
    if (!Number.isFinite(event.created_at) || event.created_at > nowSec + 60) {
      return { ok: false, reason: 'Timestamp out of range' };
    }
    const tags = Array.isArray(event.tags) ? event.tags : [];
    const dTags = tags.filter((t) => Array.isArray(t) && t[0] === 'd');
    if (dTags.length !== 1 || dTags[0][1] !== SETTINGS_SYNC_DTAG) {
      return { ok: false, reason: 'Wrong d tag' };
    }
    if (typeof event.content !== 'string') return { ok: false, reason: 'Missing content' };
    if (event.content.length > SETTINGS_SYNC_MAX_BYTES) return { ok: false, reason: 'Payload too large' };
    if (event.content === '') return { ok: true, empty: true };
    const hasNip44 = tags.some((t) => Array.isArray(t) && t[0] === 'encryption' && t[1] === 'nip44');
    if (!hasNip44) return { ok: false, reason: 'Missing nip44 encryption tag' };
    return { ok: true, empty: false };
  }

  function sanitizeCustomClients(raw, caps = {}) {
    if (!isPlainObject(raw)) return undefined;
    const noteForms = caps.validNoteForms || DEFAULT_NOTE_FORMS;
    const profileForms = caps.validProfileForms || DEFAULT_PROFILE_FORMS;
    const out = {};
    let count = 0;
    for (const [rawKey, entry] of Object.entries(raw)) {
      if (count >= MAX_CUSTOM_CLIENTS) break;
      if (!isPlainObject(entry)) continue;
      if (typeof entry.url !== 'string' || typeof entry.profile !== 'string') continue;
      let u1, u2;
      try {
        u1 = new URL(entry.url);
        u2 = new URL(entry.profile);
      } catch (_) { continue; }
      if (u1.protocol !== 'https:' || u2.protocol !== 'https:') continue;
      const key = 'custom:' + u1.host;
      if (rawKey !== key) continue;
      const label = typeof entry.label === 'string'
        ? entry.label.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40)
        : u1.host;
      if (!label) continue;
      const clean = { label, url: entry.url, profile: entry.profile };
      if (typeof entry.urlForm === 'string' && noteForms.includes(entry.urlForm)) clean.urlForm = entry.urlForm;
      if (typeof entry.profileForm === 'string' && profileForms.includes(entry.profileForm)) clean.profileForm = entry.profileForm;
      out[key] = clean;
      count++;
    }
    return out;
  }

  function sanitizeReactionUse(raw, caps = {}) {
    const max = caps.reactionUseMax || MAX_REACTION_ENTRIES;
    const isEmoji = typeof caps.isPickerEmoji === 'function' ? caps.isPickerEmoji : null;
    const out = {};
    let count = 0;
    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length && count < max; i++) {
        const ch = typeof raw[i] === 'string' ? raw[i].trim() : '';
        if (!ch || ch.length > 16) continue;
        if (isEmoji && !isEmoji(ch)) continue;
        if (Object.prototype.hasOwnProperty.call(out, ch)) continue;
        out[ch] = { n: 2, at: Math.max(1, raw.length - i) };
        count++;
      }
      return out;
    }
    if (!isPlainObject(raw)) return undefined;
    for (const [ch, u] of Object.entries(raw)) {
      if (count >= max) break;
      if (!ch || ch.length > 16) continue;
      if (isEmoji && !isEmoji(ch)) continue;
      if (!isPlainObject(u)) continue;
      const n = Math.floor(Number(u.n));
      const at = Math.floor(Number(u.at));
      if (!Number.isFinite(n) || n < 1) continue;
      out[ch] = {
        n: Math.min(n, 1000000),
        at: Number.isFinite(at) && at >= 0 ? at : 0,
      };
      count++;
    }
    return out;
  }

  function captureUnknownKeys(obj, knownSet) {
    if (!isPlainObject(obj)) return {};
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(obj)) {
      if (knownSet.has(k)) continue;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (count >= MAX_UNKNOWN_KEYS) break;
      if (v === undefined) continue;
      try {
        const serialized = JSON.stringify(v);
        if (serialized && serialized.length <= 2048) {
          out[k] = JSON.parse(serialized);
          count++;
        }
      } catch (_) {}
    }
    return out;
  }

  function sanitizePayload(raw, caps = {}) {
    if (!isPlainObject(raw) || raw.v !== SETTINGS_SYNC_VERSION) return null;

    const validThemes = caps.validThemes || DEFAULT_VALID_THEMES;
    const themeAliases = caps.themeAliases || DEFAULT_THEME_ALIASES;
    const validPowBits = caps.validPowBits || DEFAULT_POW_BITS;
    const validAutoLock = caps.validAutoLock || DEFAULT_AUTO_LOCK;
    const validCountdownSecs = caps.validCountdownSecs || DEFAULT_COUNTDOWN_SECS;
    const validFiat = caps.validFiat || null;
    const validLanguages = caps.validLanguages || null;
    const validClients = caps.validClients || null;
    const zapMax = caps.zapDefaultMax || DEFAULT_ZAP_MAX;
    const zapMsgMax = caps.zapMessageMax || DEFAULT_ZAP_MSG_MAX;
    const largeSendMax = caps.largeSendMax || DEFAULT_LARGE_SEND_MAX;

    const appIn = isPlainObject(raw.app) ? raw.app : {};
    const acctIn = isPlainObject(raw.account) ? raw.account : {};
    const app = {};
    const account = {};

    // ---- app preferences ----
    if (typeof appIn.language === 'string') {
      const lang = appIn.language.trim();
      if (lang === 'auto' || (!validLanguages && /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(lang)) || (validLanguages && validLanguages.includes(lang))) {
        app.language = lang;
      }
    }
    for (const bKey of [
      'seasonalOffers', 'reduceBalanceMotion', 'onThisDay', 'literaryQuotes', 'zapFlash',
      'fiatDisabled', 'hideBalances', 'autoHideBalances', 'pinBalanceBar', 'btcSweep',
      'overviewBalance', 'zapPictures',
      'reuseClientTab', 'showPayButton', 'payPillAnywhere', 'weblnTakeover',
      'composeInTab', 'composeLarge', 'noteCountdown', 'showClientTag', 'videoImeta', 'imageBlurhash',
      'muteReasonPrompt', 'liveVideoEnabled', 'confirmDataSync', 'relaxPerAccount',
    ]) {
      if (typeof appIn[bKey] === 'boolean') app[bKey] = appIn[bKey];
    }
    if (typeof appIn.fiatCurrency === 'string') {
      const code = appIn.fiatCurrency.trim().toUpperCase();
      if ((!validFiat && /^[A-Z]{3}$/.test(code)) || (validFiat && validFiat.includes(code))) {
        app.fiatCurrency = code;
      }
    }
    if (appIn.largeSendSats != null) {
      const n = Math.floor(Number(appIn.largeSendSats));
      if (Number.isFinite(n) && n >= 1) app.largeSendSats = Math.min(n, largeSendMax);
    }
    if (appIn.customClients !== undefined) {
      const cc = sanitizeCustomClients(appIn.customClients, caps);
      if (cc) app.customClients = cc;
    }
    if (typeof appIn.replyMode === 'string' && DEFAULT_REPLY_MODES.includes(appIn.replyMode)) {
      app.replyMode = appIn.replyMode;
    }
    if (appIn.noteCountdownSecs != null) {
      const secs = Math.floor(Number(appIn.noteCountdownSecs));
      if (validCountdownSecs.includes(secs)) app.noteCountdownSecs = secs;
    }
    if (appIn.autoLockMinutes != null) {
      const mins = Math.floor(Number(appIn.autoLockMinutes));
      if (validAutoLock.includes(mins)) app.autoLockMinutes = mins;
    }
    if (typeof appIn.nameSearch === 'string' && NAME_SEARCH_SOURCES.includes(appIn.nameSearch)) {
      app.nameSearch = appIn.nameSearch;
    }
    if (typeof appIn.nameSearchRelay === 'string') {
      const r = appIn.nameSearchRelay.trim();
      if (r === '' || (r.length <= 200 && /^wss:\/\/[^\s/@]+(\/[^\s]*)?$/i.test(r))) app.nameSearchRelay = r;
    }

    // ---- account preferences ----
    if (acctIn.theme === null || acctIn.theme === '') {
      account.theme = null;
    } else if (typeof acctIn.theme === 'string') {
      const resolved = themeAliases[acctIn.theme] || acctIn.theme;
      if (validThemes.includes(resolved)) account.theme = resolved;
    }
    if (acctIn.seasonal === null || acctIn.seasonal === '') {
      account.seasonal = null;
    } else if (typeof acctIn.seasonal === 'string') {
      if (typeof caps.isValidSeasonal === 'function') {
        if (caps.isValidSeasonal(acctIn.seasonal)) account.seasonal = acctIn.seasonal;
      } else if (/^[a-z0-9-]+:\d{4}$/.test(acctIn.seasonal)) {
        account.seasonal = acctIn.seasonal;
      }
    }
    if (acctIn.defaultClient === null || acctIn.defaultClient === '') {
      account.defaultClient = null;
    } else if (typeof acctIn.defaultClient === 'string') {
      const cid = acctIn.defaultClient;
      const inCustom = !!(app.customClients && Object.prototype.hasOwnProperty.call(app.customClients, cid));
      const inBuiltin = validClients ? validClients.includes(cid) : /^[a-z0-9-]+$/.test(cid);
      if (inCustom || inBuiltin) account.defaultClient = cid;
    }
    if (acctIn.defaultZapSats === null) {
      account.defaultZapSats = null;
    } else if (acctIn.defaultZapSats != null) {
      const sats = Math.floor(Number(acctIn.defaultZapSats));
      if (Number.isFinite(sats) && sats >= 1) account.defaultZapSats = Math.min(sats, zapMax);
    }
    if (acctIn.defaultZapMessage === null || typeof acctIn.defaultZapMessage === 'string') {
      account.defaultZapMessage = sanitizeZapMessage(acctIn.defaultZapMessage || '', zapMsgMax);
    }
    if (acctIn.powBits === null) {
      account.powBits = null;
    } else if (acctIn.powBits != null) {
      const bits = Math.floor(Number(acctIn.powBits));
      if (validPowBits.includes(bits)) account.powBits = bits;
    }
    for (const bKey of ['notifWotFilter', 'notifBootstrapOff', 'nip65Only']) {
      if (typeof acctIn[bKey] === 'boolean') account[bKey] = acctIn[bKey];
    }
    if (acctIn.reactionUse !== undefined) {
      const ru = sanitizeReactionUse(acctIn.reactionUse, caps);
      if (ru) account.reactionUse = ru;
    }

    return {
      v: SETTINGS_SYNC_VERSION,
      appUpdatedAt: sanitizeTimestamp(raw.appUpdatedAt),
      accountUpdatedAt: sanitizeTimestamp(raw.accountUpdatedAt),
      writerId: typeof raw.writerId === 'string' && WRITER_ID_RE.test(raw.writerId) ? raw.writerId : null,
      sessionId: typeof raw.sessionId === 'string' && SESSION_ID_RE.test(raw.sessionId) ? raw.sessionId : null,
      baseEventId: typeof raw.baseEventId === 'string' && EVENT_ID_RE.test(raw.baseEventId) ? raw.baseEventId : null,
      appFieldAt: sanitizeFieldAt(raw.appFieldAt, APP_KEY_SET),
      accountFieldAt: sanitizeFieldAt(raw.accountFieldAt, ACCOUNT_KEY_SET),
      app,
      account,
      unknownApp: captureUnknownKeys(appIn, APP_KEY_SET),
      unknownAccount: captureUnknownKeys(acctIn, ACCOUNT_KEY_SET),
    };
  }

  // A per-setting timestamp map, or null when the event has none (a writer from before
  // per-setting merging, whose whole bucket then counts as one edit).
  function sanitizeFieldAt(raw, keySet) {
    if (!isPlainObject(raw)) return null;
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!keySet.has(k)) continue;
      const ts = sanitizeTimestamp(v);
      if (ts) out[k] = ts;
    }
    return out;
  }

  function extractLocalSnapshot(settings, reactionUse, pubkey, caps = {}) {
    const s = isPlainObject(settings) ? settings : {};
    const themeAliases = caps.themeAliases || DEFAULT_THEME_ALIASES;
    const rawApp = {};
    for (const k of APP_SYNC_KEYS) {
      if (k === 'replyMode') {
        if (typeof s.replyMode === 'string' && DEFAULT_REPLY_MODES.includes(s.replyMode)) {
          rawApp.replyMode = s.replyMode;
        } else if (typeof s.replyInOverlay === 'boolean') {
          rawApp.replyMode = s.replyInOverlay ? 'overlay' : 'panel';
        }
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(s, k) && s[k] !== undefined) {
        rawApp[k] = s[k];
      }
    }

    const rawAccount = {};
    const themeVal = (s.themeBy && pubkey && s.themeBy[pubkey]) || s.theme || null;
    rawAccount.theme = themeVal ? (themeAliases[themeVal] || themeVal) : null;
    rawAccount.seasonal = (s.seasonalBy && pubkey && s.seasonalBy[pubkey]) || null;
    rawAccount.defaultClient = (s.defaultClientBy && pubkey && s.defaultClientBy[pubkey]) || s.defaultClient || null;
    rawAccount.defaultZapSats = (s.zapDefaultBy && pubkey && s.zapDefaultBy[pubkey]) || null;
    rawAccount.defaultZapMessage = (s.zapMessageBy && pubkey && s.zapMessageBy[pubkey]) || '';
    rawAccount.powBits = (s.powBy && pubkey && s.powBy[pubkey]) || null;
    if (s.notifWotFilterBy && pubkey && Object.prototype.hasOwnProperty.call(s.notifWotFilterBy, pubkey)) {
      rawAccount.notifWotFilter = s.notifWotFilterBy[pubkey] === true;
    }
    rawAccount.notifBootstrapOff = !!(s.notifBootstrapOffBy && pubkey && s.notifBootstrapOffBy[pubkey]);
    rawAccount.nip65Only = !!(s.nip65OnlyBy && pubkey && s.nip65OnlyBy[pubkey]);
    if (reactionUse && isPlainObject(reactionUse) && Object.keys(reactionUse).length) {
      rawAccount.reactionUse = reactionUse;
    }

    const clean = sanitizePayload({
      v: SETTINGS_SYNC_VERSION,
      appUpdatedAt: 1,
      accountUpdatedAt: 1,
      app: rawApp,
      account: rawAccount,
    }, caps);
    return { app: clean.app, account: clean.account };
  }

  function buildOutboundPayload({
    localApp, localAccount, appUpdatedAt, accountUpdatedAt, lastRemote,
    writerId, sessionId, baseEventId, appFieldAt, accountFieldAt,
  }) {
    const uApp = (lastRemote && isPlainObject(lastRemote.unknownApp)) ? lastRemote.unknownApp : {};
    const uAcct = (lastRemote && isPlainObject(lastRemote.unknownAccount)) ? lastRemote.unknownAccount : {};
    const app = Object.assign({}, uApp, localApp || {});
    const account = Object.assign({}, uAcct, localAccount || {});
    const out = {
      v: SETTINGS_SYNC_VERSION,
      appUpdatedAt: sanitizeTimestamp(appUpdatedAt),
      accountUpdatedAt: sanitizeTimestamp(accountUpdatedAt),
    };
    if (typeof writerId === 'string' && WRITER_ID_RE.test(writerId)) out.writerId = writerId;
    if (typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId)) out.sessionId = sessionId;
    if (typeof baseEventId === 'string' && EVENT_ID_RE.test(baseEventId)) out.baseEventId = baseEventId;
    if (appFieldAt || accountFieldAt) {
      const pick = (map, obj, keySet) => {
        const m = {};
        for (const k of Object.keys(obj)) {
          if (!keySet.has(k)) continue;
          const ts = sanitizeTimestamp(map && map[k]);
          if (ts > ANCIENT) m[k] = ts;
        }
        return m;
      };
      out.appFieldAt = pick(appFieldAt, app, APP_KEY_SET);
      out.accountFieldAt = pick(accountFieldAt, account, ACCOUNT_KEY_SET);
      // The buckets stay for readers from before per-setting merging: each is the newest
      // of its settings, never older than what it was before.
      for (const ts of Object.values(out.appFieldAt)) if (ts > out.appUpdatedAt) out.appUpdatedAt = ts;
      for (const ts of Object.values(out.accountFieldAt)) if (ts > out.accountUpdatedAt) out.accountUpdatedAt = ts;
    }
    out.app = app;
    out.account = account;
    return out;
  }

  // JSON with sorted keys, so two equal objects compare equal whatever order they were built in.
  function stableStringify(v) {
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    if (isPlainObject(v)) {
      return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
    }
    return JSON.stringify(v === undefined ? null : v);
  }
  function sameValue(a, b) { return stableStringify(a) === stableStringify(b); }

  // Quick-reaction counts from two browsers: every emoji either used, with the larger count
  // and the later use, trimmed to the most used. Neither side's reactions are lost.
  function mergeReactionUse(a, b, max = MAX_REACTION_ENTRIES) {
    const out = {};
    for (const src of [a, b]) {
      if (!isPlainObject(src)) continue;
      for (const [ch, u] of Object.entries(src)) {
        if (!isPlainObject(u)) continue;
        const cur = out[ch];
        const n = Math.max(Number(u.n) || 0, cur ? cur.n : 0);
        const at = Math.max(Number(u.at) || 0, cur ? cur.at : 0);
        if (n >= 1) out[ch] = { n, at };
      }
    }
    const keys = Object.keys(out);
    if (keys.length <= max) return out;
    keys.sort((x, y) => (out[y].n - out[x].n) || (out[y].at - out[x].at) || (x < y ? -1 : 1));
    const trimmed = {};
    for (const k of keys.slice(0, max)) trimmed[k] = out[k];
    return trimmed;
  }

  // Merges a remote event into this browser's settings, one setting at a time.
  //
  //   remote     sanitizePayload output for the newest event on the relays
  //   local      { app, account } from extractLocalSnapshot (account.reactionUse included)
  //   localMeta  { appFieldAt, accountFieldAt, legacyAppAt, legacyAccountAt }: when this
  //              browser last changed each setting; a setting with no entry reads as the
  //              legacy stamp (0 on a fresh install, so the relay's copy is taken)
  //   writerId   this browser's writer id, for a deterministic tie-break
  //
  // For each setting the later edit wins. Equal stamps with different values go to the
  // writer whose id sorts higher, so both browsers reach the same answer instead of
  // trading values back and forth. Returns the patches to apply here, the stamps to
  // record, which settings came from the relay, and whether this browser holds anything
  // the relay does not (localAhead: a push is owed).
  function mergeSettings({ remote, local, localMeta, writerId }) {
    const meta = isPlainObject(localMeta) ? localMeta : {};
    const loc = isPlainObject(local) ? local : {};
    const result = {
      appPatch: null,
      accountPatch: null,
      reactionUse: null,
      appFieldAt: {},
      accountFieldAt: {},
      remoteWon: [],
      localAhead: false,
    };
    const remoteWins = (lTs, rTs) => {
      if (rTs !== lTs) return rTs > lTs;
      return (remote.writerId || '') > (writerId || '');
    };
    const side = (bucket, keys, remoteVals, localVals, remoteAt, remoteBucket, localAt, legacy, out) => {
      const patch = {};
      for (const k of keys) {
        if (bucket === 'account' && k === 'reactionUse') continue;
        const hasR = Object.prototype.hasOwnProperty.call(remoteVals, k);
        const hasL = Object.prototype.hasOwnProperty.call(localVals, k);
        const lTs = sanitizeTimestamp(localAt && localAt[k]) || sanitizeTimestamp(legacy);
        if (!hasR) {
          if (hasL) result.localAhead = true;
          continue;
        }
        const rTs = remoteAt ? (sanitizeTimestamp(remoteAt[k]) || ANCIENT) : sanitizeTimestamp(remoteBucket);
        if (hasL && sameValue(remoteVals[k], localVals[k])) {
          if (rTs > lTs) out[k] = rTs;
          else if (lTs > rTs) result.localAhead = true; // the relay's stamp is behind
          continue;
        }
        if (!hasL || remoteWins(lTs, rTs)) {
          patch[k] = remoteVals[k];
          out[k] = Math.max(rTs, lTs);
          result.remoteWon.push(bucket + '.' + k);
        } else {
          result.localAhead = true;
        }
      }
      return Object.keys(patch).length ? patch : null;
    };

    const rApp = isPlainObject(remote.app) ? remote.app : {};
    const lApp = isPlainObject(loc.app) ? loc.app : {};
    const rAcct = isPlainObject(remote.account) ? remote.account : {};
    const lAcct = isPlainObject(loc.account) ? loc.account : {};
    const appKeys = APP_SYNC_KEYS.filter((k) => k in rApp || k in lApp);
    const acctKeys = ACCOUNT_SYNC_KEYS.filter((k) => k in rAcct || k in lAcct);

    result.appPatch = side('app', appKeys, rApp, lApp, remote.appFieldAt, remote.appUpdatedAt,
      meta.appFieldAt, meta.legacyAppAt, result.appFieldAt);
    if (result.appPatch && result.appPatch.replyMode) {
      result.appPatch.replyInOverlay = result.appPatch.replyMode === 'overlay';
    }
    result.accountPatch = side('account', acctKeys, rAcct, lAcct, remote.accountFieldAt, remote.accountUpdatedAt,
      meta.accountFieldAt, meta.legacyAccountAt, result.accountFieldAt);

    const rRu = isPlainObject(rAcct.reactionUse) ? rAcct.reactionUse : null;
    const lRu = isPlainObject(lAcct.reactionUse) ? lAcct.reactionUse : null;
    if (rRu || lRu) {
      const merged = mergeReactionUse(lRu, rRu);
      if (!sameValue(merged, lRu || {})) {
        result.reactionUse = merged;
        result.remoteWon.push('account.reactionUse');
      }
      if (!sameValue(merged, rRu || {})) result.localAhead = true;
    }
    return result;
  }

  // What the newest event on the relays is, compared with the last one this browser saw
  // or wrote: isNew when it is a different event, isForeign when another browser wrote it
  // (or a writer too old to say who it is).
  function classifyRemote({ eventId, remote, lastRemote, writerId }) {
    const knownId = lastRemote && lastRemote.eventId;
    const isNew = !!eventId && eventId !== knownId;
    const remoteWriter = remote && remote.writerId;
    return { isNew, isForeign: isNew && (!remoteWriter || remoteWriter !== writerId) };
  }

  // An empty event newer than the copy this browser last synced, and not this browser's
  // own: somebody pressed Remove from relays elsewhere. Pushing now would put back what
  // they removed, so this browser stops syncing instead.
  function isForeignTombstone({ event, lastRemote }) {
    if (!event || event.content !== '') return false;
    if (!lastRemote || !lastRemote.eventId) return false;
    if (event.id === lastRemote.eventId) return false;
    return Number(event.created_at) >= (Number(lastRemote.createdAt) || 0);
  }

  function computeRestorePatch({ remote, localMeta, isFreshInstall }) {
    const meta = isPlainObject(localMeta) ? localMeta : {};
    const localAppAt = sanitizeTimestamp(meta.appUpdatedAt);
    const localAcctAt = sanitizeTimestamp(meta.accountUpdatedAt);

    const applyApp = !!(remote.app && Object.keys(remote.app).length && (
      (isFreshInstall && !localAppAt) ||
      (remote.appUpdatedAt > localAppAt)
    ));
    const applyAccount = !!(remote.account && Object.keys(remote.account).length && (
      !localAcctAt ||
      (remote.accountUpdatedAt > localAcctAt)
    ));

    const appPatch = applyApp ? Object.assign({}, remote.app) : null;
    if (appPatch && appPatch.replyMode) {
      appPatch.replyInOverlay = appPatch.replyMode === 'overlay';
    }

    let accountPatch = null;
    let reactionUse = null;
    if (applyAccount) {
      accountPatch = Object.assign({}, remote.account);
      if (Object.prototype.hasOwnProperty.call(accountPatch, 'reactionUse')) {
        reactionUse = accountPatch.reactionUse;
        delete accountPatch.reactionUse;
      }
    }

    return {
      applyApp,
      applyAccount,
      appPatch,
      accountPatch,
      reactionUse,
      nextAppUpdatedAt: applyApp ? Math.max(localAppAt, remote.appUpdatedAt) : localAppAt,
      nextAccountUpdatedAt: applyAccount ? Math.max(localAcctAt, remote.accountUpdatedAt) : localAcctAt,
    };
  }

  const api = {
    SETTINGS_SYNC_DTAG,
    SETTINGS_SYNC_VERSION,
    SETTINGS_SYNC_MAX_BYTES,
    APP_SYNC_KEYS,
    ACCOUNT_SYNC_KEYS,
    validateEventEnvelope,
    sanitizeCustomClients,
    sanitizeReactionUse,
    sanitizePayload,
    extractLocalSnapshot,
    buildOutboundPayload,
    computeRestorePatch,
    mergeReactionUse,
    mergeSettings,
    classifyRemote,
    isForeignTombstone,
    sameValue,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.SidecarSettingsSync = api;
})(typeof self !== 'undefined' ? self : typeof window !== 'undefined' ? window : globalThis);
