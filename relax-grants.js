// Sidecar — timed "relax approvals" grant (isolated module).
//
// A user-initiated, time-bounded auto-approve for a (host, account): the escape
// hatch from the shared-host per-sign confirm, and a middle rung between "Allow
// once" and "Trust this site" on any ask-tier site. Unlike the coalesce grants in
// background.js (in-memory, 60s), this window is user-chosen in minutes and must
// outlive a service-worker restart, so it lives in chrome.storage.session with a
// chrome.alarm firing the revoke.
//
// ONE WINDOW PER SITE AND ACCOUNT. By default only one ACCOUNT holds windows at a
// time: opening one ends any other account's, and switching accounts or posting on
// a site as another account ends them (background.js, relaxPerAccount). Settings can
// keep a timer for each account instead, and then they coexist. The panel's bar
// shows the active account's window and lists the rest. Revoked early on lock, on
// forgetting the site, and on detaching it from a wrong identity.
//
// Isolated (like keystore.js / permissions.js) so it can be unit-tested directly
// against a chrome mock — see test/relax-grant.test.js.

(function () {
  'use strict';

  const STORAGE_KEY = 'sidecar_relax_grants';
  const ALARM_PREFIX = 'sidecar-relax:';
  const MAX_MS = 30 * 60 * 1000;      // hard cap, matching the prompt's presets
  const DEFAULT_MS = 30 * 60 * 1000;  // fallback when a decision carries no duration — the row's only window
  const POLICY = (typeof globalThis !== 'undefined' && globalThis.SidecarSigningPolicy) || null;
  // Kinds that hand control of the account/wallet to another app or device. These
  // never relax — a per-sign confirm is exactly what gates them, even mid-window.
  const CONTROL_KINDS = POLICY ? POLICY.CONTROL_KINDS : new Set([24133, 23194, 23195]);

  // Replaceable kinds whose new version WHOLLY REPLACES the old, with no merge and no
  // undo: 0 (profile), 3 (follows), 10000 (mutes), 10040 (trust providers), plus the
  // entire NIP-01 replaceable range (10000-19999: relay lists, bookmarks, DM relays,
  // file servers, etc.). Deletions (5, 62), zap requests (9734), and relay auth (22242)
  // never relax either — delegating to SidecarSigningPolicy keeps relax windows,
  // standing kind grants, and multi-event batches in lockstep, with matching fallback
  // literals here so standalone chrome-mock unit tests stay dependency-free.
  const REPLACEABLE_KINDS = POLICY ? POLICY.BASELINE_REPLACEABLE_KINDS : new Set([0, 3, 10000, 10040]);
  const DELETION_KINDS = POLICY ? POLICY.DELETION_KINDS : new Set([5, 62]);
  const PAYMENT_KINDS = POLICY ? POLICY.PAYMENT_KINDS : new Set([9734]);
  const AUTH_KINDS = POLICY ? POLICY.AUTH_KINDS : new Set([22242]);
  const isReplaceableKindFn = POLICY
    ? POLICY.isReplaceableKind
    : (k) => k != null && (REPLACEABLE_KINDS.has(k) || (k >= 10000 && k < 20000));

  function sgetS(keys) {
    return new Promise((r) => chrome.storage.session.get(keys, r));
  }
  function ssetS(obj) {
    return new Promise((r) => chrome.storage.session.set(obj, r));
  }
  function broadcast() {
    try { chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event: 'relaxChanged' }).catch(() => {}); } catch (_) {}
  }

  function key(host, pubkey) { return host + '|' + pubkey; }
  function splitKey(k) {
    const i = k.indexOf('|');
    return i < 0 ? null : { host: k.slice(0, i), pubkey: k.slice(i + 1) };
  }

  async function map() {
    return (await sgetS(STORAGE_KEY))[STORAGE_KEY] || {};
  }

  async function has(host, pubkey) {
    const m = await map();
    const v = m[key(host, pubkey)];
    if (!v) return false;
    if (Date.now() >= v.exp) { await deleteKey(key(host, pubkey)); return false; } // lazy self-expire
    return true;
  }

  async function grant(host, pubkey, ms) {
    const dur = Math.min(ms || 0, MAX_MS);
    if (dur <= 0) return;
    const k = key(host, pubkey);
    // Per-account windows COEXIST. Wiping the map here — the old single-window
    // rule — made a second profile's approval silently revoke the first
    // profile's still-running window, which re-armed the prompt on every
    // identity flip, however many times you approved. Re-granting the same key
    // replaces its entry and its alarm (chrome.alarms.create with a taken name
    // replaces it: extends, never stacks); other keys keep their own expiry
    // alarms, and onAlarm drops each as it lapses.
    const m = await map();
    m[k] = { exp: Date.now() + dur, dur };
    await ssetS({ [STORAGE_KEY]: m });
    chrome.alarms.create(ALARM_PREFIX + k, { delayInMinutes: dur / 60000 });
    broadcast();
  }

  async function deleteKey(k) {
    const m = await map();
    if (m[k] == null) return;
    delete m[k];
    await ssetS({ [STORAGE_KEY]: m });
    broadcast();
  }

  async function revoke(host, pubkey) {
    const k = key(host, pubkey);
    try { await chrome.alarms.clear(ALARM_PREFIX + k); } catch (_) {}
    await deleteKey(k);
  }

  async function revokeForHost(host) {
    const prefix = host + '|';
    const m = await map();
    let changed = false;
    for (const k of Object.keys(m)) {
      if (k.startsWith(prefix)) { delete m[k]; changed = true; }
    }
    if (!changed) return;
    await ssetS({ [STORAGE_KEY]: m });
    try {
      const alarms = await chrome.alarms.getAll();
      for (const a of alarms) {
        if (a.name.startsWith(ALARM_PREFIX + prefix)) chrome.alarms.clear(a.name);
      }
    } catch (_) {}
    broadcast();
  }

  // Every window but this account's: the one-account-at-a-time default.
  async function revokeOtherAccounts(pubkey) {
    const m = await map();
    const gone = Object.keys(m).filter((k) => { const p = splitKey(k); return p && p.pubkey !== pubkey; });
    if (!gone.length) return;
    for (const k of gone) delete m[k];
    await ssetS({ [STORAGE_KEY]: m });
    for (const k of gone) { try { await chrome.alarms.clear(ALARM_PREFIX + k); } catch (_) {} }
    broadcast();
  }

  async function revokeAll() {
    await ssetS({ [STORAGE_KEY]: {} });
    try {
      const alarms = await chrome.alarms.getAll();
      for (const a of alarms) {
        if (a.name.startsWith(ALARM_PREFIX)) chrome.alarms.clear(a.name);
      }
    } catch (_) {}
    broadcast();
  }

  // Active grants for the panel status bar; drops expired entries on the way out.
  // One entry per (host, account) — a busy multi-profile session can hold several.
  // Soonest expiry first, so the status bar, its Restart button and the action badge
  // all speak about the same window.
  async function active() {
    const m = await map();
    const now = Date.now();
    const out = [];
    const expired = [];
    for (const k of Object.keys(m)) {
      const v = m[k];
      if (now >= v.exp) { expired.push(k); continue; }
      const parts = splitKey(k);
      if (parts) out.push({ host: parts.host, pubkey: parts.pubkey, expiresAt: v.exp, duration: v.dur });
    }
    if (expired.length) {
      for (const k of expired) delete m[k];
      await ssetS({ [STORAGE_KEY]: m });
    }
    return out.sort((a, b) => a.expiresAt - b.expiresAt);
  }

  // chrome.alarms.onAlarm handler hook: if this is one of our expiry alarms,
  // drop the grant and return true (handled). Safe to call for any alarm name.
  function onAlarm(name) {
    if (typeof name === 'string' && name.startsWith(ALARM_PREFIX)) {
      deleteKey(name.slice(ALARM_PREFIX.length));
      return true;
    }
    return false;
  }

  // Of the active windows, the one the panel's bar and the toolbar badge speak about:
  // the active account's (its soonest, when it has several sites), else the soonest.
  function shownFor(grants, activePubkey) {
    const list = grants || [];
    return list.find((g) => g.pubkey === activePubkey) || list[0] || null;
  }

  const api = {
    shownFor,
    STORAGE_KEY, ALARM_PREFIX, MAX_MS, DEFAULT_MS, CONTROL_KINDS, REPLACEABLE_KINDS,
    DELETION_KINDS, PAYMENT_KINDS, AUTH_KINDS,
    has, grant, revoke, revokeForHost, revokeOtherAccounts, revokeAll, active, onAlarm,
    isControlKind: (k) => k != null && CONTROL_KINDS.has(k),
    isReplaceableKind: (k) => isReplaceableKindFn(k),
    // The single question the callers ask: may a relax window ever cover this kind?
    // Both call sites (background.js's relaxEligible and prompt.js's offer gate) go
    // through this, so the two can't drift — the bug this fixes was exactly a gate
    // that existed in one place and not the other.
    neverRelaxes: (k) => POLICY
      ? POLICY.neverRelaxes(k)
      : (k != null && (
          CONTROL_KINDS.has(k) ||
          isReplaceableKindFn(k) ||
          DELETION_KINDS.has(k) ||
          PAYMENT_KINDS.has(k) ||
          AUTH_KINDS.has(k)
        )),
  };
  if (typeof self !== 'undefined') self.SidecarRelax = api;
  if (typeof globalThis !== 'undefined') globalThis.SidecarRelax = api;
})();
