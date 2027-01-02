// Sidecar service worker — NIP-07 signer backend.
//
// Loads the crypto/keystore/permissions/signer modules and routes:
//   1. Page RPCs (window.nostr.* from a web page, via content.js) — gated by per-host
//      permission and the keystore lock; opens an approval/unlock popup when needed.
//   2. Side-panel & prompt control messages (init/unlock/lock/account management, etc.).
//
// Decrypted private keys live only in the keystore's in-memory map here. If this worker
// is killed (MV3 ~30s idle), that map is gone and the keystore re-locks — a feature.
//
// Chrome runs this file as a service worker and pulls its deps in via importScripts;
// Firefox has no MV3 service workers and runs it as an event page (a window, where
// importScripts doesn't exist) with the same files already loaded, in the same order,
// via manifest background.scripts. Both suspend after ~30s idle, so the
// survive-restart machinery below applies equally to both.

if (typeof importScripts === 'function') {
  importScripts('i18n.js', 'private-host.js', 'nostr-tools.js', 'ws-guard.js', 'crypto.js', 'bitcoin.js', 'keystore.js', 'permissions.js', 'signer.js', 'wallet-budgets.js', 'nwc-client.js', 'seed-words.js', 'signing-policy.js', 'relax-grants.js', 'kind-grants.js', 'replaceable-baseline.js', 'zap-requests.js', 'relay-policy.js', 'seasons.js');
}

const KS = self.SidecarKeystore;
const PERMS = self.SidecarPermissions;
const SIGNER = self.SidecarSigner;
const BUDGETS = self.SidecarBudgets;
const NWC = self.SidecarNWC;
const POLICY = self.SidecarSigningPolicy;
const { siteKey } = self.SidecarPrivateHost;
// The site a page's message comes from. A page served sandboxed keeps the address of whoever
// serves it but is not that site (its origin is 'null'), so it is nobody.
const senderSite = (sender) => (!sender || sender.origin === 'null' ? '' : siteKey(sender.url));
const RELAX = self.SidecarRelax;
const KINDS = self.SidecarKindGrants;
const BASELINE = self.SidecarBaseline;
const ZAPREQ = self.SidecarZapRequests;

// Default bootstrap relays live in relay-policy.js so the worker, panel, relay-doctor,
// and PRIVACY.md drift check share one source of truth.
const DEFAULT_RELAYS = self.SidecarRelayPolicy.DEFAULT_RELAYS;

const AUTO_LOCK_ALARM = 'sidecar-auto-lock';
// Idle auto-lock, in minutes. Applied only when the user has never touched the
// Settings dropdown — an explicit choice (including "When browser closes", stored as 0)
// is always respected once saved, even one the dropdown no longer offers. Keys shouldn't stay decrypted indefinitely in a
// browser that's left open; this only fires on true inactivity (bumpAutoLock is
// called on every sign/pay/unlock, and the alarm checks the computer's own idle time
// before it locks), so normal active use never hits it.
const DEFAULT_AUTO_LOCK_MINUTES = 15;
// What a brand-new keystore starts with, written to its settings as an explicit choice.
// Kept apart from the fallback above on purpose: that one still applies to keystores
// that never chose, and raising it would loosen their lock without asking.
const NEW_KEYSTORE_AUTO_LOCK_MINUTES = 30;
function resolveSettings(sidecar_settings) {
  return { autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES, ...(sidecar_settings || {}) };
}

// The forms an address can be written in. composer-core's parseClientLink produces
// these names and noteEntityFor / profileEntityFor consume them.
const CUSTOM_NOTE_FORMS = ['hex', 'note', 'nevent-short', 'nevent'];
const CUSTOM_PROFILE_FORMS = ['hex', 'npub', 'nprofile'];

// A custom client that is gone must not keep a seat. Resolution already falls back
// for a key that names nothing, so scrubbing changes no behavior — what it changes is
// the truth of the maps: a leftover choice would snap back to life the moment a
// client reappears under the same key, with nobody choosing it again.
function scrubClientChoice(settings, key) {
  if (settings.defaultClient === key) delete settings.defaultClient;
  const by = settings.defaultClientBy;
  if (by) for (const pk of Object.keys(by)) if (by[pk] === key) delete by[pk];
}

// The host to offer "Use Sidecar for Lightning payments" for, or '' for no offer. One
// offer at a time and never again once answered; a person who already opted in has
// nothing to be offered. A page can send the notice for itself, so the worst a forged
// one buys is a card naming that page, which the person can wave off for good.
function weblnOfferHost(settings, host) {
  if (!host || !settings) return '';
  if (settings.weblnTakeover === true || settings.weblnOfferDismissed === true) return '';
  if (settings.weblnOfferHost) return '';
  return host;
}

// The offer that is due to be shown: the remembered host, once there is a wallet to
// pay with. Before one is added the question has no meaning, and it used to appear
// over the very screen that creates the keystore. The host is kept meanwhile, so a page
// seen during setup still gets its offer after the first wallet is added.
function weblnOfferPending(settings, hasWallet) {
  if (!hasWallet || !settings) return '';
  if (settings.weblnTakeover === true || settings.weblnOfferDismissed === true) return '';
  return typeof settings.weblnOfferHost === 'string' ? settings.weblnOfferHost : '';
}
async function pendingWeblnOffer(settings) {
  let has = false;
  try { has = await KS.hasAnyNwc(); } catch (_) {}
  return weblnOfferPending(settings, has);
}
async function announceWeblnOffer() {
  const { sidecar_settings } = await sget('sidecar_settings');
  const host = await pendingWeblnOffer(sidecar_settings);
  if (host && panelPort) { try { panelPort.postMessage({ type: 'SIDECAR_WEBLN_OFFER', host }); } catch (_) {} }
}

// NIP-13 difficulty, as the four rungs the panel offers. Mirrored from POW_LEVELS in
// sidepanel.js and pinned to it by test, because this is the copy that decides what gets
// STORED and the panel's is only what gets drawn.
const POW_BITS = [16, 18, 20, 22];
const POW_DEFAULT_BITS = 18;

// ---- storage helpers ----
function sget(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}
function sset(obj) {
  return new Promise((resolve) => chrome.storage.local.set(obj, resolve));
}

async function getConfiguredRelays() {
  return (await sget('sidecar_relays')).sidecar_relays || RELAY_POLICY.defaultRelayMap();
}

// ---- getRelays(): the account's relays, not Sidecar's (#274) ----
//
// A client asks getRelays() where to publish, and was told the bootstrap set whatever
// the account declared or chose. The answer now comes from relay-policy.js, the rule
// the panel posts by, for the account the site is bound to.
//
// From the panel's LAST KNOWN relay list, not a live lookup. Clients ask as they log
// in and wait on the answer, and the worker has no relay pool to ask with. That list
// is kept current from both sides: the panel saves every list it resolves, and the
// background saves every kind:10002 it signs (rememberSignedRelayList below), so an
// edit made in any client lands here the moment it is signed.
const RELAY_POLICY = self.SidecarRelayPolicy;
const NIP65_STORE = 'sidecar_nip65'; // { [pubkey]: { read, write, at } }, shared with the panel

async function relaysForAccount(pubkey) {
  const got = await sget(['sidecar_relays', 'sidecar_settings', NIP65_STORE]);
  const configured = got.sidecar_relays || DEFAULT_RELAYS;
  const settings = got.sidecar_settings || {};
  const nip65Only = !!(pubkey && settings.nip65OnlyBy && settings.nip65OnlyBy[pubkey]);
  const rec = pubkey && got[NIP65_STORE] && got[NIP65_STORE][pubkey];
  const list = rec && Array.isArray(rec.read) && Array.isArray(rec.write) && (rec.read.length || rec.write.length)
    ? { read: rec.read, write: rec.write }
    : null;
  return RELAY_POLICY.relayMap({ list, configured, bootstrap: !nip65Only });
}

// Serialized for the same reason the panel's writes are: every write is a
// read-modify-write of one object shared by every account.
let nip65StoreWrites = Promise.resolve();
function rememberSignedRelayList(ev) {
  if (!ev || ev.kind !== 10002 || !/^[0-9a-f]{64}$/.test(ev.pubkey || '')) return nip65StoreWrites;
  const list = RELAY_POLICY.listFromTags(ev.tags);
  nip65StoreWrites = nip65StoreWrites.then(async () => {
    const all = { ...((await sget(NIP65_STORE))[NIP65_STORE] || {}) };
    if (list) all[ev.pubkey] = { read: list.read, write: list.write, at: Date.now() };
    else delete all[ev.pubkey]; // a published empty list is a real "no list"
    await sset({ [NIP65_STORE]: all });
  }).catch(() => {});
  return nip65StoreWrites;
}

// ---- SSRF guard for server-side fetches (link previews) ----
// The service worker fetch bypasses CORS and can reach the user's private
// network, so refuse hostnames that resolve to loopback / private / link-local
// space (incl. cloud metadata at 169.254.169.254) and non-http(s) schemes.
const { isPrivateHostname } = self.SidecarPrivateHost;

// Validate a URL intended for a server-side fetch. Returns the parsed URL or null.
function safeFetchUrl(raw) {
  let u;
  try { u = new URL(raw); } catch (_) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null; // no embedded credentials
  if (isPrivateHostname(u.hostname)) return null;
  return u;
}

// ---- per-site account binding ----
// A web client caches the pubkey from its last getPublicKey() and has no way to
// learn about an account switch. So we PIN each host to the account it logged in
// with: session-shaped requests (signEvent, nip04/nip44, relay auth) keep signing
// as the bound identity regardless of which account is globally active.
// getPublicKey() is the exception: it's a login — the site is asking "who are you
// now?" — so it follows the globally-active account and re-pairs the host to it
// (see handleNostrRpc). Log out of a site, switch accounts in the panel, log back
// in, and the site follows; open sessions on other sites never desync.
const SITE_ACCTS_KEY = 'sidecar_site_accounts';

async function getSiteAccount(host) {
  return ((await sget(SITE_ACCTS_KEY))[SITE_ACCTS_KEY] || {})[host] || null;
}
async function getAllSiteAccounts() {
  return (await sget(SITE_ACCTS_KEY))[SITE_ACCTS_KEY] || {};
}
async function setSiteAccount(host, pubkey) {
  const all = (await sget(SITE_ACCTS_KEY))[SITE_ACCTS_KEY] || {};
  if (all[host] === pubkey) return; // no-op when already bound (called on every RPC)
  all[host] = pubkey;
  await sset({ [SITE_ACCTS_KEY]: all });
}
// A payment or a wallet read pairs a site that has no account yet, and never moves one that
// has. Its account was worked out when it began, and the person may have picked another for the
// site since: on this payment's own card, on another one, or in the panel.
async function pairSiteIfUnpaired(host, pubkey) {
  const bound = await getSiteAccount(host);
  if (bound && (await KS.hasAccount(bound))) return;
  await setSiteAccount(host, pubkey);
}
async function clearSiteAccount(host) {
  const all = (await sget(SITE_ACCTS_KEY))[SITE_ACCTS_KEY] || {};
  delete all[host];
  await sset({ [SITE_ACCTS_KEY]: all });
}
async function clearSiteAccountsForPubkey(pubkey) {
  const all = (await sget(SITE_ACCTS_KEY))[SITE_ACCTS_KEY] || {};
  let changed = false;
  for (const h of Object.keys(all)) if (all[h] === pubkey) { delete all[h]; changed = true; }
  if (changed) await sset({ [SITE_ACCTS_KEY]: all });
  await removeAuthorizedAccountEverywhere(pubkey);
}

// ---- multi-login safeguard: accounts that have signed in per host ----
// The binding above is a single account per host. But multi-login clients
// (Jumble, YakiHonne, Ditto, …) keep several sessions on ONE host and only tell
// us which account they mean at getPublicKey (login) — never at signing time,
// and their event templates carry no pubkey. So once 2+ of your accounts have
// used a host, the single binding can silently reflect the wrong slot. We track
// the SET of accounts that have acted on each host; a host with 2+ is "shared",
// and content signs there confirm who's posting when the binding and your active
// account disagree (see handleNostrRpc).
const SITE_AUTHZ_KEY = 'sidecar_site_authorized';

// ---- opt-out of the multi-login safeguard, per host ----
//
// The safeguard above is right by default and wrong for a particular user: one who runs
// a single client, switches identity in Sidecar rather than in the client, and would
// rather Sidecar just sign as whatever is active than be asked every time. Their argument
// is sound as far as it goes. Sidecar cannot see which slot the client has selected, and
// they are volunteering to be the one who keeps the two in step.
//
// HOST-SCOPED, NOT ACCOUNT-SCOPED, and that is not an implementation detail. "Do not ask
// me which account on this host" is a claim about the host. Storing it per account would
// let account A opt out while account B has not, on the one host where the whole point is
// that several accounts share it, and the request would be answered differently depending
// on which of them happened to be bound.
//
// WHAT IT COSTS, so nobody has to guess later: with this on, a client displaying account
// A while Sidecar is switched to B will publish as B, with no prompt. On Nostr that is
// public and irreversible. The setting exists because a user asked for it with their eyes
// open; the UI says this in as many words, and it is off everywhere until turned on.
const SITE_ALWAYS_ACTIVE_KEY = 'sidecar_site_always_active';

async function getAllAlwaysActive() {
  return (await sget(SITE_ALWAYS_ACTIVE_KEY))[SITE_ALWAYS_ACTIVE_KEY] || {};
}
async function isAlwaysActiveHost(host) {
  return (await getAllAlwaysActive())[host] === true;
}
async function setAlwaysActiveHost(host, on) {
  const all = await getAllAlwaysActive();
  if (on) all[host] = true;
  else delete all[host];
  await sset({ [SITE_ALWAYS_ACTIVE_KEY]: all });
}
// Forgetting a site forgets this with it: a host the user has erased must not keep a
// standing instruction to skip the check if they ever visit it again.
async function clearAlwaysActiveHost(host) {
  const all = await getAllAlwaysActive();
  if (!(host in all)) return;
  delete all[host];
  await sset({ [SITE_ALWAYS_ACTIVE_KEY]: all });
}

// Per-host opt-out for Lightning invoice/payment prompts ("Not expecting this?
// Disable invoices on this site."). Keeps window.nostr signing working while
// silencing WebLN and page-detected invoice prompts on that host until re-enabled
// under Activity -> Connected sites (or cleared when the site is forgotten).
const SITE_INVOICES_DISABLED_KEY = 'sidecar_invoices_disabled';

async function getAllInvoicesDisabled() {
  return (await sget(SITE_INVOICES_DISABLED_KEY))[SITE_INVOICES_DISABLED_KEY] || {};
}
async function isInvoicesDisabled(host) {
  return !!host && (await getAllInvoicesDisabled())[host] === true;
}
async function setInvoicesDisabled(host, disabled) {
  if (!host) return;
  const all = await getAllInvoicesDisabled();
  if (disabled) all[host] = true;
  else delete all[host];
  await sset({ [SITE_INVOICES_DISABLED_KEY]: all });
  if (disabled) {
    // Reject any other queued payment prompts from this host so a burst of
    // unsolicited invoices stops immediately instead of surfacing one by one.
    const toDrop = queue
      .filter((e) => e.host === host && e.scope === 'webln' && (e.method === 'sendPayment' || e.method === 'keysend'))
      .map((e) => e.id);
    for (const id of toDrop) settlePrompt(id, 'reject');
  }
  if (chrome.tabs) {
    chrome.tabs.query({}, (tabs) => {
      for (const t of tabs || []) {
        if (t.id == null) continue;
        const th = siteKey(t.url);
        if (th === host) {
          chrome.tabs.sendMessage(
            t.id,
            // The page compares its own location.host, which has no scheme.
            { type: 'SIDECAR_EVENT', event: 'invoices-disabled-changed', host: new URL(t.url).host, disabled: !!disabled },
            () => void chrome.runtime.lastError
          );
        }
      }
    });
  }
}
async function clearInvoicesDisabled(host) {
  if (!host) return;
  const all = await getAllInvoicesDisabled();
  if (!(host in all)) return;
  await setInvoicesDisabled(host, false);
}

async function getAllAuthorized() {
  return (await sget(SITE_AUTHZ_KEY))[SITE_AUTHZ_KEY] || {};
}
// Accounts on `host` that STILL EXIST (a deleted account can't make a host shared).
async function getAuthorizedAccounts(host) {
  const list = (await getAllAuthorized())[host] || [];
  const existing = [];
  for (const pk of list) if (await KS.hasAccount(pk)) existing.push(pk);
  return existing;
}
async function addAuthorizedAccount(host, pubkey) {
  const all = await getAllAuthorized();
  const list = all[host] || [];
  if (list.includes(pubkey)) return;
  list.push(pubkey);
  all[host] = list;
  await sset({ [SITE_AUTHZ_KEY]: all });
}
async function removeAuthorizedAccount(host, pubkey) {
  const all = await getAllAuthorized();
  if (!all[host]) return;
  all[host] = all[host].filter((pk) => pk !== pubkey);
  if (!all[host].length) delete all[host];
  await sset({ [SITE_AUTHZ_KEY]: all });
}
async function removeAuthorizedAccountEverywhere(pubkey) {
  const all = await getAllAuthorized();
  let changed = false;
  for (const h of Object.keys(all)) {
    const next = all[h].filter((pk) => pk !== pubkey);
    if (next.length !== all[h].length) { changed = true; if (next.length) all[h] = next; else delete all[h]; }
  }
  if (changed) await sset({ [SITE_AUTHZ_KEY]: all });
}
async function clearAuthorizedForHost(host) {
  const all = await getAllAuthorized();
  if (!all[host]) return;
  delete all[host];
  await sset({ [SITE_AUTHZ_KEY]: all });
}

// Resolve which account a host signs as: its valid binding, else the active
// account. Does NOT persist — we bind only after a request actually succeeds
// (see handleNostrRpc), so rejected/unused sites leave no stale binding.
async function resolveSiteAccount(host) {
  const bound = await getSiteAccount(host);
  if (bound && (await KS.hasAccount(bound))) return bound;
  return KS.getActivePubkey();
}

// ---- signing activity log (newest first, capped) ----
const ACTIVITY_KEY = 'sidecar_activity';
const ACTIVITY_MAX = 200;
// Background plumbing and encrypted-draft kinds that SIDECAR_OWNER_SIGN signs
// automatically on the user's behalf. Skipping them keeps Recent activity
// focused on intentional user actions and avoids leaking draft timing into the
// unencrypted activity log.
const OWNER_ACTIVITY_SKIP_KINDS = new Set([
  22242, // NIP-42 relay auth
  24242, // Blossom upload / delete auth
  27235, // NIP-98 HTTP auth
  31234, // NIP-37 encrypted relay drafts
]);
// One change at a time: two entries written at once each read the same list, and the second
// write dropped the first one's entry.
let activityTurn = Promise.resolve();
function changeActivity(fn) {
  const run = activityTurn.then(async () => {
    await sset({ [ACTIVITY_KEY]: fn((await sget(ACTIVITY_KEY))[ACTIVITY_KEY] || []) });
  });
  activityTurn = run.catch(() => {});
  return run;
}
function logActivity(entry) {
  return changeActivity((cur) => [entry, ...cur].slice(0, ACTIVITY_MAX));
}

// ---- NIP-78 settings sync metadata (sidecar_settings_sync) ----
// Stored separately from sidecar_settings so timestamp/dirty bookkeeping never triggers
// sidecar_settings change listeners. Only allowlisted preference changes mark sync dirty;
// local-only settings (panelZoom, settingsSectionsOpen, dev*, autoZapBy, etc.) never do.
const SETTINGS_SYNC_KEY = 'sidecar_settings_sync';
const SYNCED_APP_SETTING_KEYS = new Set([
  'language', 'seasonalOffers', 'reduceBalanceMotion', 'onThisDay', 'literaryQuotes', 'zapFlash',
  'fiatCurrency', 'fiatDisabled', 'hideBalances', 'autoHideBalances',
  'walletCard', 'zapPictures', 'largeSendSats', 'btcSweep', 'customClients', 'reuseClientTab', 'showPayButton',
  'payPillAnywhere', 'weblnTakeover', 'composeInTab', 'composeLarge', 'replyMode', 'replyInOverlay',
  'noteCountdown', 'noteCountdownSecs', 'showClientTag', 'videoImeta', 'imageBlurhash', 'autoAttachLinks',
  'muteReasonPrompt', 'liveVideoEnabled', 'autoLockMinutes', 'confirmDataSync', 'relaxPerAccount',
  'nameSearch', 'nameSearchRelay',
  'theme', 'defaultClient',
]);
// The settings a sidecar_settings key stands for in the synced event. Most are themselves;
// replyInOverlay is the older spelling of replyMode, and theme / defaultClient written
// through SIDECAR_SET_SETTINGS (onboarding, before an account has its own) are account
// settings of the active account.
const SYNC_APP_FIELD_FOR = { replyInOverlay: 'replyMode' };
const SYNC_ACCOUNT_FIELDS_FROM_SETTINGS = new Set(['theme', 'defaultClient']);
const SETTINGS_SYNC_SESSION_KEY = 'sidecar_settings_sync_session';
function randomHex(bytes) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// This browser session's id: kept in session storage, so it outlives the service worker
// going idle but not a browser restart. Two windows of one profile share it; a copied
// profile, which shares the writer id, does not.
async function getSettingsSyncSessionId() {
  try {
    const got = await chrome.storage.session.get(SETTINGS_SYNC_SESSION_KEY);
    if (got && typeof got[SETTINGS_SYNC_SESSION_KEY] === 'string') return got[SETTINGS_SYNC_SESSION_KEY];
    const id = randomHex(8);
    await chrome.storage.session.set({ [SETTINGS_SYNC_SESSION_KEY]: id });
    return id;
  } catch (_) {
    return null;
  }
}
// Per-setting stamps arrived after the bucket stamps. A browser upgrading has no record of
// when each setting changed, so every setting it has not touched since reads as one legacy
// stamp: the bucket's own when an edit was still waiting to be pushed (that edit must not
// be lost), otherwise 1, older than any real edit, so the relay's copy of anything changed
// elsewhere wins. Worked out once and stored, since dirty changes afterwards.
function migrateSettingsSyncState(raw) {
  if (raw.fieldAtV === 1) return null;
  const dirty = raw.dirty || {};
  const anyDirty = Object.values(dirty).some(Boolean);
  const appAt = Number(raw.appUpdatedAt) || 0;
  const legacyAccountAt = {};
  for (const [pk, at] of Object.entries(raw.accountUpdatedAt || {})) {
    const n = Number(at) || 0;
    legacyAccountAt[pk] = n ? (dirty[pk] ? n : 1) : 0;
  }
  return {
    ...raw,
    fieldAtV: 1,
    writerId: typeof raw.writerId === 'string' && /^[0-9a-f]{32}$/.test(raw.writerId) ? raw.writerId : randomHex(16),
    legacyAppAt: appAt ? (anyDirty ? appAt : 1) : 0,
    legacyAccountAt,
    appFieldAt: {},
    accountFieldAt: {},
    writeSeq: {},
  };
}
async function getSettingsSyncState() {
  let raw = (await sget(SETTINGS_SYNC_KEY))[SETTINGS_SYNC_KEY] || {};
  const migrated = migrateSettingsSyncState(raw);
  if (migrated) {
    raw = migrated;
    await sset({ [SETTINGS_SYNC_KEY]: raw });
  }
  return {
    enabled: raw.enabled !== false,
    noticeShown: raw.noticeShown === true,
    appUpdatedAt: Number(raw.appUpdatedAt) || 0,
    accountUpdatedAt: { ...(raw.accountUpdatedAt || {}) },
    dirty: { ...(raw.dirty || {}) },
    lastSyncedAt: { ...(raw.lastSyncedAt || {}) },
    lastPullAt: { ...(raw.lastPullAt || {}) },
    lastRemote: { ...(raw.lastRemote || {}) },
    fieldAtV: 1,
    writerId: raw.writerId,
    legacyAppAt: Number(raw.legacyAppAt) || 0,
    legacyAccountAt: { ...(raw.legacyAccountAt || {}) },
    appFieldAt: { ...(raw.appFieldAt || {}) },
    accountFieldAt: Object.fromEntries(Object.entries(raw.accountFieldAt || {}).map(([pk, m]) => [pk, { ...(m || {}) }])),
    writeSeq: { ...(raw.writeSeq || {}) },
  };
}
async function markSettingsSyncDirty(scope, pubkey, changedKeys) {
  try {
    const st = await getSettingsSyncState();
    const now = Math.floor(Date.now() / 1000);
    const targetPk = pubkey || (await KS.getActivePubkey());
    const keys = Array.isArray(changedKeys) ? changedKeys : [];
    if (scope === 'app' || scope === 'both') {
      st.appUpdatedAt = Math.max(now, (st.appUpdatedAt || 0) + 1);
      for (const k of keys) {
        if (scope === 'both' && SYNC_ACCOUNT_FIELDS_FROM_SETTINGS.has(k)) continue;
        if (!SYNCED_APP_SETTING_KEYS.has(k) && k !== 'customClients') continue;
        st.appFieldAt[SYNC_APP_FIELD_FOR[k] || k] = st.appUpdatedAt;
      }
    }
    if ((scope === 'account' || scope === 'both') && targetPk) {
      st.accountUpdatedAt[targetPk] = Math.max(now, (Number(st.accountUpdatedAt[targetPk]) || 0) + 1);
      const m = st.accountFieldAt[targetPk] || (st.accountFieldAt[targetPk] = {});
      for (const k of keys) {
        if (scope === 'both' && !SYNC_ACCOUNT_FIELDS_FROM_SETTINGS.has(k)) continue;
        m[k] = st.accountUpdatedAt[targetPk];
      }
    }
    if (targetPk) {
      st.dirty[targetPk] = true;
      // Counts edits, so a push that started before this one cannot mark it as sent.
      st.writeSeq[targetPk] = (Number(st.writeSeq[targetPk]) || 0) + 1;
    }
    await sset({ [SETTINGS_SYNC_KEY]: st });
  } catch (_) {}
}
// Records stamps taken from the relay's copy: never moves a stamp backwards.
function adoptSettingsSyncStamps(st, pk, appFieldAt, accountFieldAt) {
  for (const [k, v] of Object.entries(appFieldAt || {})) {
    const n = Number(v) || 0;
    if (n > (Number(st.appFieldAt[k]) || 0)) st.appFieldAt[k] = n;
  }
  if (pk && accountFieldAt && typeof accountFieldAt === 'object') {
    const m = st.accountFieldAt[pk] || (st.accountFieldAt[pk] = {});
    for (const [k, v] of Object.entries(accountFieldAt)) {
      const n = Number(v) || 0;
      if (n > (Number(m[k]) || 0)) m[k] = n;
    }
  }
}
async function clearSettingsSyncForPubkey(pubkey) {
  if (!pubkey) return;
  try {
    const st = await getSettingsSyncState();
    delete st.accountUpdatedAt[pubkey];
    delete st.dirty[pubkey];
    delete st.lastSyncedAt[pubkey];
    delete st.lastPullAt[pubkey];
    delete st.lastRemote[pubkey];
    delete st.accountFieldAt[pubkey];
    delete st.legacyAccountAt[pubkey];
    delete st.writeSeq[pubkey];
    await sset({ [SETTINGS_SYNC_KEY]: st });
  } catch (_) {}
}
// A Sidecar-made write that belongs to settings sync, signed in the background: the
// kind 30078 settings event itself, and the kind 5 that asks relays to delete it. Neither
// is something the person did on a page, so neither goes in Recent activity.
function isSilentSettingsSyncEvent(ev, message) {
  if (!message || message.silentActivity !== true) return false;
  if (!ev || !Array.isArray(ev.tags)) return false;
  if (ev.kind === 30078) {
    const dTags = ev.tags.filter((t) => Array.isArray(t) && t[0] === 'd');
    return dTags.length === 1 && dTags[0][1] === 'sidecar:settings';
  }
  if (ev.kind === 5) {
    const coord = '30078:' + ev.pubkey + ':sidecar:settings';
    const aTags = ev.tags.filter((t) => Array.isArray(t) && t[0] === 'a');
    const eTags = ev.tags.filter((t) => Array.isArray(t) && t[0] === 'e');
    return aTags.length === 1 && aTags[0][1] === coord && !eTags.length;
  }
  return false;
}

// ---- encrypted local stores (drafts, payment metadata) — audit M5/S1 ----
// These two used to sit in chrome.storage.local as plaintext anyone with the
// profile could read. They now live as { v: 1, enc: {iv, ct} } envelopes sealed
// with the keystore's notes key (see keystore.js — one blob that changePin
// re-wraps). All reads and writes route through here, so the panel never touches
// key material, and while LOCKED the answer is simply "nothing" — the composer
// and wallet history are unreachable locked anyway, and a locked fallback to the
// legacy plaintext would keep the exposure this exists to close.
const CRYPTO = self.SidecarCrypto;
const SECRET_STORES = {
  drafts: { v1: 'sidecar_drafts_enc', legacy: 'sidecar_compose_drafts' },
  paymeta: { v1: 'sidecar_pay_meta_enc', legacy: 'sidecar_pay_meta' },
  // Article and recipe drafts (longform.js), per account. Kept apart from the note drafts
  // above so they never appear in Saved drafts or open in the note editor. Never had a
  // plaintext predecessor; the legacy key is only there because secretGet reads one.
  longform: { v1: 'sidecar_longform_enc', legacy: 'sidecar_longform_drafts' },
};
// Add one entry to the encrypted pay-meta store, mirroring the panel's savePayMeta:
// same 300-entry cap, same oldest-first eviction, same merge-don't-clobber. Two writers
// on one store, so the cap has to live in both — a background write that ignored it
// would grow the store without bound between panel writes.
//
// Fails silently and on purpose: this is a caption for a payment that has already
// settled. A locked keystore (secretPut cannot write) or a storage error must never
// surface as a payment error, and the caller is inside the post-payment block where
// nothing is allowed to throw at the page.
const PAY_META_MAX = 300;
async function savePayMetaEntry(invoice, meta) {
  if (!invoice || !meta) return;
  try {
    // NULL IS NOT EMPTY, and the difference is destructive. secretGet returns {} for a
    // store that is genuinely empty, and null when it could not read one — locked, no
    // notes key, or a CORRUPT ENVELOPE, which it deliberately leaves on disk because a
    // future build may recover it. Treating null as {} and writing would encrypt a
    // one-entry store straight over that envelope and take every recorded payment with
    // it. So a failed read means we do not write; the payment simply goes unlabeled.
    const all = await secretGet('paymeta');
    if (!all || typeof all !== 'object') return;
    all[invoice] = Object.assign({}, all[invoice], meta, { ts: Date.now() });
    const keys = Object.keys(all);
    if (keys.length > PAY_META_MAX) {
      keys
        .sort((a, b) => (all[a].ts || 0) - (all[b].ts || 0))
        .slice(0, keys.length - PAY_META_MAX)
        .forEach((k) => delete all[k]);
    }
    await secretPut('paymeta', all);
  } catch (_) {}
}

async function secretGet(name) {
  const cfg = SECRET_STORES[name];
  if (!cfg) throw new Error('Unknown secret store');
  if (KS.isLocked()) return null;
  const key = await KS.getNotesKey();
  if (!key) return null;
  const rec = (await sget(cfg.v1))[cfg.v1];
  if (rec && rec.enc) {
    try {
      return JSON.parse(await CRYPTO.decryptString(key, rec.enc));
    } catch (_) {
      // Corrupt envelope: never delete it (a future build may recover it), but a
      // still-present legacy copy means the migration's remove never landed —
      // fall back to it rather than showing the user an empty draft over data
      // that still exists. Data beats the exposure edge case here.
      const legacy = (await sget(cfg.legacy))[cfg.legacy];
      if (legacy && Object.keys(legacy).length) return legacy;
      return null;
    }
  }
  // No envelope yet: migrate the legacy plaintext exactly once — the encrypted
  // copy is written (and confirmed) BEFORE the plaintext is removed.
  const legacy = (await sget(cfg.legacy))[cfg.legacy];
  if (!legacy || !Object.keys(legacy).length) return {};
  await secretPut(name, legacy);
  await chrome.storage.local.remove(cfg.legacy);
  return legacy;
}
async function secretPut(name, value) {
  const cfg = SECRET_STORES[name];
  if (!cfg) throw new Error('Unknown secret store');
  if (KS.isLocked()) throw new Error('Sidecar is locked');
  const key = await KS.getNotesKey();
  const enc = await CRYPTO.encryptString(key, JSON.stringify(value || {}));
  await sset({ [cfg.v1]: { v: 1, enc } });
}

// ---- debug log (dev builds only) ----
// An in-memory ring buffer for the dev bug button's debug panel — separate
// from the user-facing Activity log above (which tracks signed events/
// payments per account). This is internal diagnostics: message dispatch,
// timings, and uncaught errors. In-memory only, so it resets on a service
// worker restart (~30s idle) — same tradeoff as the keystore re-locking.
// Chrome: the Web Store injects `update_url` when it packages a release, so its
// absence reliably means an unpacked dev load. Firefox/AMO never injects one, so
// that heuristic would flag every production install as dev — there, start closed
// and let management.getSelf() (async; getSelf is exempt from the "management"
// permission) flip it on for temporary about:debugging loads only.
let IS_DEV_BUILD = (() => {
  if (typeof browser !== 'undefined') return false; // Firefox: resolved async below
  try { return !chrome.runtime.getManifest().update_url; } catch (_) { return false; }
})();
// 600, not 300: a network build logs a line per batch of follow lists, and a manual pass
// over several accounts would otherwise push its own beginning out of the log.
const DEBUG_LOG_MAX = 600;
const QUIET_READS = new Set(['SIDECAR_GET_SETTINGS', 'SIDECAR_GET_RELAYS']);
// The network trace kept in storage. A pass over every account's network is a few hundred
// lines, and this holds several such passes.
const NETWORK_LOG_MAX = 2000;
const debugLog = [];
function dlog(level, tag, msg, data) {
  if (!IS_DEV_BUILD) return;
  debugLog.push({ ts: Date.now(), level, tag, msg, data });
  if (debugLog.length > DEBUG_LOG_MAX) debugLog.shift();
  if (panelPort) { try { panelPort.postMessage({ type: 'SIDECAR_LOG_UPDATED' }); } catch (_) {} }
}
// ---- the page an uninstall opens ----
// The browser opens it in a new tab once Sidecar is removed: a short page that asks, if
// you so desire, why. The address is bare on purpose, with no version, install ID or
// anything else about the browser it came from. Set each time the worker starts, so an
// update or a restart keeps it; the browser remembers it between starts anyway.
const UNINSTALL_URL = 'https://sidecar.top/uninstall';
try {
  const set = chrome.runtime.setUninstallURL && chrome.runtime.setUninstallURL(UNINSTALL_URL);
  if (set && set.catch) set.catch(() => {});
} catch (_) { /* a browser without it opens nothing, which is fine */ }

// ---- side panel open on toolbar click ----
// The version an update brought, until the first unlock after it. Read by sidepanel.js
// and prompt.js, which say so where the PIN is asked for.
const UPDATED_UNLOCK_KEY = 'unlockAfterUpdate';

chrome.runtime.onInstalled.addListener((details) => {
  if (chrome.sidePanel) chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  createPayMenu();
  if (details.reason === 'install') {
    chrome.storage.local.remove('firstPostTipDismissed');
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  }
  // THE ONE SIGNAL THAT KNOWS AN UPDATE FROM A FRESH INSTALL, which is the whole
  // difficulty with a "what's new" card. Comparing a stored version against the running
  // one cannot tell them apart: a new install has no stored version and neither does a
  // browser that cleared storage, and showing somebody release notes for software they
  // have never opened is the one case this must not do. onInstalled says which happened,
  // and carries what they came from.
  //
  // Written by the worker rather than the panel because this fires once, at update, and
  // the panel may not be open for hours. The panel reads it, shows the card, and clears
  // it; until then it survives restarts, which is what makes the card reliable rather
  // than something you had to be watching to catch.
  if (details.reason === 'update') {
    clearForgottenBudgets().catch(() => {});
    const to = chrome.runtime.getManifest().version;
    // A downgrade is not news. It happens when a build is rolled back or sideloaded over
    // a newer one, and "what's new" pointing backwards would be a lie.
    if (!details.previousVersion || isNewerVersion(to, details.previousVersion)) {
      // UPDATED_UNLOCK_KEY: the update locked the vault, and the lock screen and the PIN
      // field on an approval say why until the first unlock clears it (SIDECAR_UNLOCK).
      // Apart from versionCard, which waits for the panel's card to be dismissed.
      chrome.storage.local.set({ versionCard: { to, from: details.previousVersion || null } });
      chrome.storage.local.set({ [UPDATED_UNLOCK_KEY]: to });
    }
  }
});

// ---- reconnect tabs that outlived an extension restart ----
// An update, a disable/enable, or the browser repairing the install cuts every open tab's
// content script off from the extension, and the browser does not inject fresh ones into
// tabs that were already open. A client tab kept open for days (Jumble) then failed every
// signature with "Sidecar was updated — reload this page", on days with no release at all,
// until the user reloaded it.
//
// storage.session is cleared by exactly those restarts (and by a browser restart), and
// survives the worker's ordinary idle shutdowns, so an empty marker means this worker is
// the first since one. It then pings each open tab: only a content script still connected
// to the extension can answer, and a tab that cannot gets a fresh copy. The MAIN-world
// provider (nostr-provider.js) is page script and survives, so it is not re-injected; the
// old content.js stands aside for the new one (see handOff in content.js).
const RECONNECT_MARKER = 'contentScriptsReconnected';
async function reconnectOpenTabs() {
  if (!chrome.scripting || !chrome.storage.session) return;
  const got = await chrome.storage.session.get(RECONNECT_MARKER);
  if (got[RECONNECT_MARKER]) return;
  await chrome.storage.session.set({ [RECONNECT_MARKER]: true });
  // Loaded tabs only: one still loading gets the manifest's own injection, and a
  // discarded one reloads from scratch when it comes back.
  const tabs = await chrome.tabs.query({ url: 'https://*/*', status: 'complete', discarded: false });
  await Promise.all(tabs.map(async (tab) => {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'SIDECAR_PING' });
    } catch (_) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      } catch (_) { /* a page the browser does not let extensions touch */ }
    }
  }));
}
reconnectOpenTabs().catch(() => {});

// Numeric compare, part by part, so 1.14.0 beats 1.9.1. A string compare gets that pair
// backwards, and it is exactly the pair this will meet.
function isNewerVersion(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}
chrome.action.onClicked.addListener((tab) => {
  if (chrome.sidePanel) {
    chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  } else if (typeof browser !== 'undefined' && browser.sidebarAction) {
    // Firefox sidebar. toggle() only works when called synchronously from the
    // user-input handler — no awaits before this line.
    browser.sidebarAction.toggle();
  }
});

// ============================================================================
// Approval / unlock prompt queue — an OBSERVABLE, no-loss request queue.
// ============================================================================
// Every request needing approval/unlock is registered synchronously (never lost
// behind an invisible promise chain), mirrored to chrome.storage.session (which
// survives service-worker eviction but clears on browser restart — exactly a
// request's max lifetime), and shown one-at-a-time by an idempotent head-pointer
// (driveDisplay) rather than a promise mutex. A never-resolving display can't
// wedge the queue: reverting a shown entry to `queued` on a panel-port blip just
// re-drives. The resolve callbacks (which fulfill the live page request) live in
// memory only; an entry whose callback is gone after an SW restart becomes a
// dismissible "interrupted" tombstone — never signable, never pretending to be.
//
// Entry: { id, host, method, kind, scope, data, ts, deadline,
//          state: 'queued'|'showing'|'interrupted', display: 'none'|'panel'|'popup' }
const queue = [];               // ordered, observable (in-memory; metadata mirrored to session)
const callbacks = new Map();    // id -> { resolve, settled }  (in-memory only; the live page channel)
let popupWindowId = null;       // the reusable prompt popup window
let panelPort = null;           // the side panel's long-lived port while it's open
let panelWindowId = null;       // the browser window the open panel lives in (window-correct routing)
let graceTimer = null;          // panel-disconnect grace before falling back to a popup
const REQUEST_TTL = 175000;     // < content.js's 180s page timeout, so we never surface a dead request
const TOMBSTONE_TTL = 600000;   // interrupted tombstones self-clear after 10 min
// How long the panel gets to confirm it actually PUT THE APPROVAL ON SCREEN.
//
// Only one entry may be 'showing' at a time — driveOnce returns early while one is —
// so an entry that is marked showing but never rendered blocks every later request
// silently: no prompt, no Activity entry, and the page waits out its own 180s timeout.
// The popup surface cannot do this because creating a window either works or throws;
// the panel surface was fire-and-forget, trusting a broadcast to be rendered.
//
// Generous, because it only has to cover a panel that is alive and busy — a panel that
// is gone fails panelServesWindow instead and never gets here.
const PANEL_ACK_MS = 1500;
const QUEUE_SESSION_KEY = 'sidecar_prompt_queue';
const QUEUE_KEEPALIVE_ALARM = 'sidecar-queue-keepalive';

// dlog() reads panelPort (declared above) to ping the panel on a new entry, so
// this must run after that declaration — the Chrome-path log call is synchronous.
function startDebugLog() {
  dlog('info', 'bg', 'Background started', { version: chrome.runtime.getManifest().version });
  // The upload and network entries the worker forgot when it last slept, back in the log,
  // oldest first.
  try {
    chrome.storage.local.get(['sidecar_upload_log', 'sidecar_network_log'], (o) => {
      const saved = [
        ...(Array.isArray(o && o.sidecar_upload_log) ? o.sidecar_upload_log : []),
        ...(Array.isArray(o && o.sidecar_network_log) ? o.sidecar_network_log : []),
      ];
      const have = new Set(debugLog.map((e) => e.ts + '|' + e.msg));
      const missing = saved.filter((e) => e && !have.has(e.ts + '|' + e.msg));
      if (missing.length) {
        debugLog.unshift(...missing);
        debugLog.sort((a, b) => a.ts - b.ts);
        while (debugLog.length > DEBUG_LOG_MAX) debugLog.shift();
      }
    });
  } catch (_) {}
  self.addEventListener('error', (e) => {
    dlog('error', 'bg', 'Uncaught error', { message: e.message, filename: e.filename, lineno: e.lineno });
  });
  self.addEventListener('unhandledrejection', (e) => {
    dlog('error', 'bg', 'Unhandled rejection', { reason: String((e.reason && e.reason.message) || e.reason) });
  });
}
if (IS_DEV_BUILD) {
  startDebugLog();
} else if (typeof browser !== 'undefined') {
  // Firefox: the answer arrives async, so the first moments of logs are dropped —
  // failing closed beats showing dev UI to every AMO install.
  try {
    browser.management.getSelf().then((info) => {
      if (info.installType !== 'development') return;
      IS_DEV_BUILD = true;
      startDebugLog();
    }).catch(() => {});
  } catch (_) {}
}

// ---- session mirror (metadata only — no callbacks, no signable material) ----
function qGet() {
  return new Promise((r) => chrome.storage.session.get(QUEUE_SESSION_KEY, (x) => r(x[QUEUE_SESSION_KEY])));
}
function sanitizeEntry(e) {
  return {
    id: e.id, host: e.host, method: e.method, kind: e.kind, scope: e.scope,
    ts: e.ts, deadline: e.deadline, state: e.state,
    accountName: e.data ? e.data.accountName : e.accountName,
  };
}
function qPersist() {
  chrome.storage.session.set({ [QUEUE_SESSION_KEY]: queue.map(sanitizeEntry) }, () => void chrome.runtime.lastError);
}
// A bare "queue changed" ping — the panel re-queries SIDECAR_GET_PENDING (pull
// model: the background is the single source of truth, no push/pull desync).
function broadcastQueue() {
  if (!panelPort) return;
  try { panelPort.postMessage({ type: 'SIDECAR_QUEUE_UPDATED' }); } catch (_) {}
}
function liveEntries() { return queue.filter((e) => e.state !== 'interrupted'); }

// A content sign (note/reaction/DM/profile/app-data — not relay auth) that can be
// batched. Apps like Primal fire a burst of these on load (e.g. several kind:30078
// app-data syncs); confirming each separately is pure nag and trains users to
// click through. We batch only entries that share host + signing account + KIND —
// same-kind means a site can't slip a different event type into a batch, and the
// card names the kind + count so the user sees exactly what they're approving.
function isBatchableEntry(e) {
  if (e.state === 'interrupted' || !e.data) return false;
  if (e.data.destructive || e.data.suspicious || e.data.secretWarning) return false;
  const m = e.method;
  const p = e.data.params;
  const ev = p && (p.event || p);
  const policy = globalThis.SidecarSigningPolicy;
  if (m === 'signEvent') {
    if (isNip42AuthEvent(ev)) return false;
    if (globalThis.SidecarBaseline.isTracked(e.kind)) return false;
    if (policy ? !policy.isBatchableKind(e.kind) : e.kind === 9734) return false;
    // A login (NIP-98, Blossom) or a deletion says what it does in its tags, and so does any
    // event with no text: each gets its own card, which spells it out.
    if (e.kind === 27235 || e.kind === 24242 || (policy && policy.isDeletionKind(e.kind))) return false;
    if (!ev || typeof ev.content !== 'string' || !ev.content.trim()) return false;
    if (policy && policy.isSensitiveAppDataEvent && policy.isSensitiveAppDataEvent(ev)) return false;
    if (policy && policy.checkSuspiciousSignEvent &&
        policy.checkSuspiciousSignEvent(ev, { activePubkey: e.data.activePubkey })) return false;
    return true;
  }
  if (m === 'nip04.encrypt' || m === 'nip44.encrypt') {
    const peer = p && typeof p.pubkey === 'string' ? p.pubkey.trim().toLowerCase() : '';
    const me = String(e.data.activePubkey || '').trim().toLowerCase();
    const isSelf = !!peer && !!me && peer === me;
    if (!isSelf && policy && policy.findEmbeddedSecret && policy.findEmbeddedSecret(p && p.plaintext)) {
      return false;
    }
    return true;
  }
  return false;
}
function batchKeyOf(e) {
  // Kind alone is not a kind for encrypts: nip04.encrypt and nip44.encrypt both carry
  // kind === null, and one click must never approve across two different methods (G2).
  // The method rides in the key for everything, which for signEvent is a no-op.
  return e.host + '|' + (e.data && e.data.activePubkey) + '|' + e.method + '|' + e.kind;
}

// What the panel needs to render ONE member of a batch: enough to describe what this
// particular click would sign or seal (M1). A batch card that previews only the head
// lets a site describe one note and get a second, unseen one signed by the same click.
function memberViewOf(e) {
  const p = e.data && e.data.params;
  const m = { id: e.id, method: e.method, kind: e.kind };
  if (e.method === 'signEvent') {
    const ev = p && (p.event || p);
    m.content = ev && typeof ev.content === 'string' ? ev.content : '';
    m.unreadable = !ev || ev.content == null;
    m.event = ev; // its tags too, for the row's Show details
  } else {
    m.plaintext = p && typeof p.plaintext === 'string' ? p.plaintext : '';
    m.peer = p && p.pubkey;
  }
  return m;
}

// What the panel renders from (metadata only, plus the head's full data).
let lastPendingSig = '';
function pendingView() {
  const head = queue.find((e) => e.state === 'showing' && e.display === 'panel') || null;
  // Group the head with other live queued entries sharing host+account+kind.
  let groupIds = head ? [head.id] : [];
  if (head && isBatchableEntry(head)) {
    const key = batchKeyOf(head);
    for (const e of queue) {
      if (e === head) continue;
      if (e.state === 'queued' && isBatchableEntry(e) && batchKeyOf(e) === key) groupIds.push(e.id);
    }
  }
  const inGroup = new Set(groupIds);
  // Every member of the offered batch, described well enough to be reviewed WITHOUT
  // opening anything (M1). Head included, in queue order, so the card lists exactly
  // what "Allow all (N)" will settle and nothing else can hide behind the head.
  const members = head && isBatchableEntry(head)
    ? queue.filter((e) => inGroup.has(e.id)).map(memberViewOf)
    : [];
  const waiting = queue.filter((e) => e.state !== 'interrupted' && e !== head && !inGroup.has(e.id))
    .map((e) => ({ id: e.id, host: e.host, method: e.method, kind: e.kind, accountName: e.data && e.data.accountName, ts: e.ts }));
  const interrupted = queue.filter((e) => e.state === 'interrupted')
    .map((e) => ({ id: e.id, host: e.host, method: e.method, kind: e.kind, ts: e.ts }));
  return {
    head: head ? { id: head.id, data: head.data, groupIds, members } : null,
    waiting, interrupted,
  };
}

// ---- keepalive (best-effort; correctness rests on the queue + reconcile) ----
let keepaliveOn = false;
// Payments in flight. An approved payment outlives the queue entry that authorized
// it: settleEntry() splices the entry and resolves the prompt, and only THEN does
// the NWC round trip begin. Without this counter, liveEntries() is already empty at
// that moment, so approving a payment cleared the keepalive alarm at exactly the
// instant the money was about to move — leaving the worker eligible for recycling
// during a wait that can run to the full 30s NWC timeout. See issue #138.
let payInFlight = 0;
// The queue alarm fires at most every 30s, which is a coin-flip against MV3's own
// ~30s idle timeout — fine for a prompt the user is looking at, not good enough to
// carry a payment. Touching a chrome API on a shorter cycle is the documented way to
// hold the worker up, so payments get a real heartbeat rather than a hopeful alarm.
let payHeartbeat = null;
function startPayHeartbeat() {
  if (payHeartbeat) return;
  payHeartbeat = setInterval(() => {
    try { chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError); } catch (_) {}
  }, 20000);
}
function stopPayHeartbeat() {
  if (!payHeartbeat) return;
  clearInterval(payHeartbeat);
  payHeartbeat = null;
}
function ensureKeepalive() {
  if (keepaliveOn) return;
  keepaliveOn = true;
  chrome.alarms.create(QUEUE_KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
}
function stopKeepaliveIfIdle() {
  if (liveEntries().length) return;
  if (payInFlight > 0) return; // never go idle with money in the air
  if (!keepaliveOn) return;
  keepaliveOn = false;
  chrome.alarms.clear(QUEUE_KEEPALIVE_ALARM);
}

// ---- panel port lifecycle ----
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sidepanel') return;
  panelPort = port;
  // Which window this panel lives in — a side panel is per-window, so a request
  // from a DIFFERENT window must not surface its approval here (see driveOnce).
  // The panel reports its window id right after connecting; seed it from the
  // port sender when Chrome provides one, else leave it unknown until the report.
  panelWindowId = (port.sender && port.sender.tab && port.sender.tab.windowId != null)
    ? port.sender.tab.windowId : null;
  clearTimeout(graceTimer);
  driveDisplay(); // re-surface anything waiting for a panel
  port.onMessage.addListener((msg) => {
    if (msg && msg.type === 'panelWindow' && typeof msg.windowId === 'number') {
      panelWindowId = msg.windowId;
      driveDisplay(); // window now known — re-evaluate a possibly wrong-window surface
    }
  });
  port.onDisconnect.addListener(() => {
    if (panelPort !== port) return;
    panelPort = null;
    panelWindowId = null;
    // Revert (do NOT reject) anything showing in the panel — Chrome recycles this
    // port ~every 5 min; auto-rejecting here is the classic silent event loss.
    // The callback stays live; a reconnect re-surfaces it, a real close falls back
    // to a popup after a short grace.
    for (const e of queue) {
      if (e.display === 'panel' && e.state === 'showing') { e.state = 'queued'; e.display = 'none'; }
    }
    qPersist();
    clearTimeout(graceTimer);
    graceTimer = setTimeout(() => { if (!panelPort) driveDisplay(); }, 1500);
  });
});

// A page RPC can wake a fresh worker before the open panel has reconnected its
// port. Give it a brief window before falling back to a popup.
function waitForPanelPort(ms) {
  if (panelPort) return Promise.resolve(panelPort);
  return new Promise((resolve) => {
    const deadline = Date.now() + ms;
    const tick = () => {
      if (panelPort || Date.now() >= deadline) return resolve(panelPort);
      setTimeout(tick, 40);
    };
    tick();
  });
}

// Dev-log view of the whole queue: what is in it, in order, and whether each entry could
// ever join a batch. Answers "did the requests pile up, or arrive one at a time?" without
// opening the worker. Metadata only, never event content.
function queueSnapshot() {
  return queue.map((e) => ({
    m: e.method, k: e.kind, host: e.host, state: e.state, display: e.display,
    batchable: isBatchableEntry(e),
  }));
}

// ---- T1: accept a request. Synchronous registration; never blocks. ----
// `askedAt` is when the page asked, for a payment that waited behind another before it got here:
// the page's own clock has been running since then.
function openPrompt(data, originWindowId, askedAt) {
  // Security-flagged prompts and sensitive app-data (kind:30078 wallet/NWC) never
  // offer standing grants, relax shortcuts, or Trust nudges.
  if (data && (data.suspicious || data.secretWarning || data.sensitiveAppData)) {
    data.canKindGrant = false;
    data.graduatedOffer = null;
    data.relaxHint = false;
    if (data.suspicious || data.secretWarning) data.nudgeTrust = false;
  }
  // Fast path: the keystore may have unlocked via an earlier approval. Collapse a
  // now-redundant pure-unlock request without queuing anything.
  if (data && data.needUnlock && !KS.isLocked()) {
    data.needUnlock = false;
    if (!data.needApproval) return Promise.resolve({ action: 'once' });
  }
  return new Promise((resolve) => {
    const id = 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    const now = Date.now();
    const deadline = (askedAt || now) + REQUEST_TTL;
    const ev = data.method === 'signEvent' ? (data.params && (data.params.event || data.params)) : null;
    queue.push({
      id, host: data.host, method: data.method, scope: data.scope || 'nostr',
      kind: ev ? ev.kind : null, data, ts: now, deadline,
      state: 'queued', display: 'none',
      // The window the requesting page lives in, so the approval surfaces on the
      // window the user is actually looking at (see driveOnce). undefined ⇒ unknown.
      originWindowId: originWindowId != null ? originWindowId : undefined,
    });
    callbacks.set(id, { resolve, settled: false });
    dlog('info', 'queue', 'request queued', { host: data.host, method: data.method, kind: ev ? ev.kind : null, depth: queue.length, queue: queueSnapshot() });
    // Take the card away the moment its time is up. The keepalive alarm, up to 30 seconds
    // late, is the fallback.
    setTimeout(driveDisplay, Math.max(0, deadline - now) + 50);
    ensureKeepalive();
    qPersist();
    broadcastQueue();
    driveDisplay();
  });
}

// ---- popup window helpers ----
const POPUP_W = 440, POPUP_H = 660;
function closePopupWindow() {
  if (popupWindowId == null) return;
  const wid = popupWindowId;
  popupWindowId = null;
  chrome.windows.remove(wid).catch(() => {});
}
// Where to center the prompt popup: over the window the requesting page lives in
// (originWindowId), so it never opens on a window/monitor the user isn't looking
// at. Falls back to the last-focused window when the origin is unknown, and to
// Chrome's default placement when even that has no usable bounds.
function popupPlacement(originWindowId) {
  return new Promise((resolve) => {
    const place = (win) => {
      if (chrome.runtime.lastError || !win || win.left == null || win.width == null) return resolve({});
      resolve({
        left: Math.round(win.left + (win.width - POPUP_W) / 2),
        top: win.top != null && win.height != null ? Math.round(win.top + (win.height - POPUP_H) / 3) : undefined,
      });
    };
    if (originWindowId != null) {
      // Resolve against the origin window; if it's gone, fall back to current.
      chrome.windows.get(originWindowId, (win) => {
        if (chrome.runtime.lastError || !win) chrome.windows.getCurrent(place);
        else place(win);
      });
    } else {
      chrome.windows.getCurrent(place);
    }
  });
}
function createPopup(url, originWindowId) {
  return new Promise((resolve) => {
    popupPlacement(originWindowId).then(({ left, top }) => {
      const open = (at, then) => chrome.windows.create({ url, type: 'popup', width: POPUP_W, height: POPUP_H, ...at, focused: true }, (win) => {
        then(win, chrome.runtime.lastError);
      });
      const done = (win, err) => {
        if (!win) dlog('error', 'queue', 'the approval window did not open', { error: err && err.message });
        popupWindowId = win ? win.id : null;
        resolve();
      };
      // Chrome refuses a place that is mostly off the screen, as when the page's window hangs off
      // an edge. Then let it choose the place: a card nobody sees cannot be answered.
      open({ left, top }, (win, err) => (win ? done(win) : open({}, done)));
    });
  });
}
function navigatePopup(url, originWindowId) {
  return new Promise((resolve) => {
    chrome.windows.get(popupWindowId, { populate: true }, (win) => {
      const tab = win && win.tabs && win.tabs[0];
      if (chrome.runtime.lastError || !tab) return resolve(false);
      chrome.tabs.update(tab.id, { url });
      // Reposition over the origin window too — the reused popup may have been
      // created over a different window than this request came from.
      popupPlacement(originWindowId).then(({ left, top }) => {
        const upd = { focused: true };
        if (left != null) upd.left = left;
        if (top != null) upd.top = top;
        chrome.windows.update(popupWindowId, upd, () => {
          // Refused for its place, as in createPopup: still bring it to the front.
          if (chrome.runtime.lastError) chrome.windows.update(popupWindowId, { focused: true }, () => void chrome.runtime.lastError);
          resolve(true);
        });
      });
    });
  });
}
// Use the panel only when we're NOT confident it's in a different window than
// the request came from. Unknowns default to "yes" so the panel-first behavior
// is preserved for the common single-window case; we divert to a popup only on a
// definite window mismatch.
//
// That optimism used to be load-bearing: guessing wrong meant the entry sat 'showing'
// on a panel that never rendered it, and the queue stopped draining. It is now merely
// a preference — the PANEL_ACK_MS deadline takes the entry back and re-routes it to a
// popup when the panel does not confirm. So a wrong guess costs a second and a half,
// not every subsequent signature.
function panelServesWindow(originWindowId) {
  if (!panelPort) return false;
  if (originWindowId == null || panelWindowId == null) return true;
  return panelWindowId === originWindowId;
}

// What a page hears when its request ends without a yes. A request nobody answered in time
// is not one the user turned down: saying "You rejected this request" for it told a site,
// and anyone reading its console, that a card left open over a coffee had been refused.
// English, like every error a page receives (apps match on them).
function rejectionError(decision) {
  return new Error(decision && decision.reason === 'timeout'
    ? 'The request timed out waiting for approval in Sidecar'
    : 'You rejected this request');
}

// ---- T6: expire a request past its deadline (or drop a stale tombstone) ----
function expireEntry(id, reason) {
  const i = queue.findIndex((e) => e.id === id);
  if (i >= 0) queue.splice(i, 1);
  const cb = callbacks.get(id);
  callbacks.delete(id);
  if (cb && !cb.settled) { cb.settled = true; cb.resolve({ action: 'reject', reason: reason || 'expired' }); }
}

// ---- head-pointer: idempotent, re-entrant, self-healing ----
let driving = false;
let driveAgain = false;
async function driveDisplay() {
  if (driving) { driveAgain = true; return; }
  driving = true;
  try {
    do { driveAgain = false; await driveOnce(); } while (driveAgain);
  } finally { driving = false; }
}
async function driveOnce() {
  const now = Date.now();
  // Sweep expired live requests and stale tombstones.
  for (const e of [...queue]) {
    if (e.state === 'interrupted') { if (now - e.ts > TOMBSTONE_TTL) expireEntry(e.id); }
    else if (now > e.deadline) expireEntry(e.id, 'timeout');
  }

  // If something's already showing on a valid surface, we're done — unless the
  // surface no longer fits: the panel closed (or turned out to be in a different
  // window than the request), or a popup can now hand off to a same-window panel.
  const showing = queue.find((e) => e.state === 'showing');
  if (showing) {
    if (showing.display === 'panel' && !panelServesWindow(showing.originWindowId)) {
      // Panel gone, or we've since learned it's in the wrong window — pull it
      // back and let the popup path (below) take over on the right window.
      showing.state = 'queued'; showing.display = 'none';
    } else if (
      showing.display === 'popup' &&
      // NOT one the panel already failed to render. The head-picking below sends a
      // panelFailed entry straight back to a popup, so handing it to the panel here
      // means it bounces: popup opens, this branch takes it back, the popup opens
      // again — forever, with the page's promise never settling and a window
      // flickering. That is the shape of "waiting for something that never finishes".
      !showing.panelFailed &&
      panelServesWindow(showing.originWindowId)
    ) {
      showing.state = 'queued'; showing.display = 'none'; // revert BEFORE closing so onRemoved won't reject it
      closePopupWindow();
    } else if (
      showing.display === 'panel' &&
      !showing.acked &&
      showing.shownAt != null &&
      now - showing.shownAt > PANEL_ACK_MS
    ) {
      // The panel was handed this and never confirmed it rendered. Take it back and
      // let the popup path below have it — a surface whose success we can observe.
      // Without this the entry stays 'showing' forever and the queue never drains.
      showing.state = 'queued';
      showing.display = 'none';
      showing.panelFailed = true; // don't hand it back to the panel and loop
    } else { return; }
  }

  // Pick the oldest live queued entry with a still-live callback.
  const head = queue.find((e) => e.state === 'queued' && callbacks.has(e.id) && !callbacks.get(e.id).settled);
  if (!head) {
    if (popupWindowId != null) closePopupWindow();
    qPersist(); broadcastQueue(); stopKeepaliveIfIdle();
    return;
  }

  // Re-collapse a now-redundant unlock (keystore may have unlocked while queued).
  if (head.data.needUnlock && !KS.isLocked()) {
    head.data.needUnlock = false;
    if (!head.data.needApproval) { settlePrompt(head.id, 'once'); driveAgain = true; return; }
  }

  // Re-collapse a now-redundant approval: a relax window may have opened for
  // this host+account (via another queued request settling 'relax') while this
  // one was still waiting its turn — see the relaxEligible comment in
  // handleNostrRpc for why the check has to be repeated here rather than once
  // up front. Never short-circuits a still-needed unlock.
  if (head.data.needApproval && !head.data.needUnlock && head.data.relaxEligible &&
      !head.data.destructive && !head.data.suspicious && !head.data.secretWarning &&
      (await RELAX.has(head.host, head.data.activePubkey))) {
    settlePrompt(head.id, 'once', { uncounted: true }); // never shown, so never an approval to count
    driveAgain = true;
    return;
  }

  // Choose a surface. Prefer the panel — but only when it isn't in a different
  // window than the page that made the request; briefly wait for a reconnecting
  // panel before falling back to a popup positioned over the origin window.
  const origin = head.originWindowId;
  if (!panelPort) await waitForPanelPort(600);
  // Answered while we waited: one card can settle the ones behind it (settleDeletionCard).
  // Opening a window for it would flash up a request that has gone.
  if (!callbacks.has(head.id) || callbacks.get(head.id).settled) { driveAgain = true; return; }
  if (panelServesWindow(origin) && !head.panelFailed) {
    head.state = 'showing'; head.display = 'panel';
    dlog('info', 'queue', 'showing on panel', { host: head.host, method: head.method, kind: head.kind, depth: queue.length });
    head.shownAt = Date.now();
    head.acked = false; // set by SIDECAR_APPROVAL_SHOWN when the panel renders it
    qPersist(); broadcastQueue();
    // Nothing else would re-enter driveOnce if the panel stays silent, so the
    // deadline has to schedule its own wake-up.
    setTimeout(() => { driveDisplay(); }, PANEL_ACK_MS + 50);
  } else {
    head.state = 'showing'; head.display = 'popup';
    dlog('info', 'queue', 'showing in popup (no Reject all there)', { host: head.host, method: head.method, kind: head.kind, depth: queue.length });
    qPersist();
    const url = chrome.runtime.getURL('prompt.html?id=' + head.id);
    if (popupWindowId != null) { if (!(await navigatePopup(url, origin))) { popupWindowId = null; await createPopup(url, origin); } }
    else await createPopup(url, origin);
    broadcastQueue();
  }
}

// ---- T5: user closed the popup without deciding = reject that one entry ----
chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId !== popupWindowId) return;
  popupWindowId = null;
  const e = queue.find((x) => x.display === 'popup' && x.state === 'showing');
  if (e) settlePrompt(e.id, 'reject');
  else driveDisplay();
});

// ---- T3: resolve a request by explicit decision ----

// Whether the card's "Always sign" (the graduated row) came back pressed. settlePrompt
// resolves with Object.assign({ action }, extra), so the card's flags sit ON the decision
// (decision.enableAutoZap, decision.budgetSats and the rest). The first cut of this read
// decision.extra.alwaysKind, which never exists, so a ticked box was ignored on every
// card and no grant was ever saved. Only 'once' carries it; 'trust' chose a broader tier.
function kindGrantWanted(decision) {
  return !!decision && decision.action === 'once' && decision.alwaysKind === true;
}

function settlePrompt(id, action, extra) {
  const cb = callbacks.get(id);
  if (!cb || cb.settled) return; // the `settled` guard makes any double-result a no-op → can't double-sign
  const entry = queue.find((e) => e.id === id); // capture before splicing, for decrypt coalescing
  // TOO LATE TO SAY YES. The page has been told, or is about to be, that this timed out, and
  // will ask again if it still wants it: acting on both pays or posts twice.
  if (entry && Date.now() > entry.deadline && action !== 'reject' && action !== 'disable_invoices') {
    expireEntry(id, 'timeout');
    qPersist();
    broadcastQueue();
    stopKeepaliveIfIdle();
    driveDisplay();
    return;
  }
  cb.settled = true;
  callbacks.delete(id);
  const i = queue.findIndex((e) => e.id === id);
  if (i >= 0) queue.splice(i, 1);
  dlog('info', 'queue', 'request settled', {
    host: entry && entry.host, method: entry && entry.method, kind: entry && entry.kind,
    action, coalesced: !!(extra && extra.coalesced), depth: queue.length,
  });
  qPersist();
  cb.resolve(Object.assign({ action }, extra || {}));

  // Decrypt-burst coalescing: one decision on the first decrypt covers the whole
  // same-host, same-account burst (see grantDecrypt). Skip when this settle is
  // itself a coalesced sibling, a self-decrypt (params.pubkey === activePubkey),
  // or a post-decrypt secret confirmation, so reading DMs never opens a window for
  // silently self-decrypting stored wallet/signer secrets.
  if (entry && entry.data && DECRYPT_METHODS.has(entry.method) && !(extra && extra.coalesced) && !entry.data.secretWarning) {
    const { host, activePubkey, params } = entry.data;
    const peer = params && typeof params.pubkey === 'string' ? params.pubkey.trim().toLowerCase() : '';
    const isSelf = !!peer && !!activePubkey && peer === String(activePubkey).trim().toLowerCase();
    if (host && activePubkey && !isSelf) {
      if (action === 'reject') {
        flushDecryptSiblings(host, activePubkey, 'reject');
      } else if (action === 'once' || action === 'trust') {
        grantDecrypt(host, activePubkey);
        flushDecryptSiblings(host, activePubkey, 'once');
      }
    }
  }

  // Login-burst coalescing: one decision on the first getPublicKey covers the rest of that
  // host + account's backlog (see grantPubkey). A coalesced sibling never re-triggers it.
  if (entry && entry.data && entry.method === 'getPublicKey' && !(extra && extra.coalesced)) {
    const { host, activePubkey } = entry.data;
    if (host && activePubkey) {
      if (action === 'reject') {
        flushPubkeySiblings(host, activePubkey, 'reject');
      } else if (action === 'once' || action === 'trust') {
        // The account picked in the switcher rides with the approval, but only if the card
        // offered it: the window follows the account that ends up answering.
        const picked = extra && extra.switchToPubkey;
        const offered = picked && Array.isArray(entry.data.otherAccounts) &&
          entry.data.otherAccounts.some((a) => a.pubkey === picked);
        grantPubkey(host, offered ? picked : activePubkey);
        flushPubkeySiblings(host, activePubkey, 'once', offered ? { switchToPubkey: picked } : undefined);
      }
    }
  }

  broadcastQueue();
  stopKeepaliveIfIdle();
  driveDisplay();
}

// ---- T7: on SW startup, rebuild the queue as interrupted tombstones ----
// Their callbacks (and the page channels) are gone, so they can never sign — the
// pages already failed via content.js's lastError/180s. Surface them honestly.
async function reconcileQueue() {
  const saved = await qGet();
  if (!Array.isArray(saved) || !saved.length) return;
  const now = Date.now();
  let added = false;
  for (const m of saved) {
    if (callbacks.has(m.id) || queue.some((e) => e.id === m.id)) continue;
    if (now - m.ts > TOMBSTONE_TTL) continue;
    queue.push({ id: m.id, host: m.host, method: m.method, kind: m.kind, scope: m.scope,
      accountName: m.accountName, data: null, ts: m.ts, deadline: m.deadline,
      state: 'interrupted', display: 'none' });
    added = true;
  }
  if (added) { qPersist(); broadcastQueue(); }
}
reconcileQueue();

// ---- deletions on a trusted site (signing-policy.js, chargeDeletions) ----
// In session storage, so the count outlives this worker's naps.
const DELETE_LOG_KEY = 'sidecar_deletion_log'; // `host|pubkey` -> [{ t, n }]
// One at a time: a page firing fifty at once must not have each one read the same count.
let deletionTurn = Promise.resolve();
function withDeletionLog(fn) {
  const run = deletionTurn.then(async () => {
    const all = (await sgetSession(DELETE_LOG_KEY))[DELETE_LOG_KEY] || {};
    const out = fn(all);
    await ssetSession({ [DELETE_LOG_KEY]: all });
    return out;
  });
  deletionTurn = run.catch(() => {});
  return run;
}
// True when these deletions need a card. Counted here when they do not.
function deletionsNeedCard(host, pubkey, count) {
  return withDeletionLog((all) => {
    const key = host + '|' + pubkey;
    const r = globalThis.SidecarSigningPolicy.chargeDeletions(all[key], count, Date.now());
    all[key] = r.log;
    return r.ask;
  });
}
// The card was answered. A yes starts the count over, and the ones waiting behind it go
// through until it runs out again, as the card said. A no covers everything waiting.
async function settleDeletionCard(action, host, pubkey) {
  const waiting = () => queue.filter((e) => e.state !== 'interrupted' && e.data &&
    e.data.manyDeletions && e.host === host && e.data.activePubkey === pubkey);
  if (action === 'reject') {
    for (const e of waiting()) settlePrompt(e.id, 'reject', { swept: true });
    return;
  }
  await withDeletionLog((all) => { delete all[host + '|' + pubkey]; });
  for (const e of waiting()) {
    if (await deletionsNeedCard(host, pubkey, e.data.manyDeletions.count)) continue;
    settlePrompt(e.id, 'once', { uncounted: true, swept: true });
  }
}

// ---- app-data burst coalescing ----
// Clients like Primal fire a SERIES of app-data (NIP-78, kind:30078) signs on
// load/account-switch — sync settings, home feeds, membership — each awaited, so
// they never share the queue and can't be batched. On a shared host every one
// forces its own confirm, which is both maddening and self-defeating (it trains
// users to reflex-approve). After the user explicitly confirms one such sign, we
// auto-approve further signs of the SAME low-stakes kind, SAME account, SAME host
// for a short window. Scoped tightly: only these app-config kinds (a site
// spamming its own kind:30078 is harmless — it's app-namespaced data, not a note
// or DM), only the account the user just confirmed, and only briefly. A different
// kind, account, or host still confirms; the window is short enough that a
// realistic client account-switch can't slip inside it.
const COALESCE_KINDS = new Set([30078]);
const COALESCE_WINDOW_MS = 60000;
const contentGrants = new Map(); // `host|pubkey|kind` -> expiry ms

// ---- "you keep approving this": the Trust nudge and the graduated offer ----
// A tally of one-time approvals, used two ways. A sign card asks one question, "may this
// happen?", and only earns the second, "should it stop asking?", once the same site has
// asked the same account for the same KIND a few times: then the next card for that kind
// grows one row offering to stop (the standing kind grant, or on a shared-identity host
// the 30-minute window). Every other card that offers Trust (a login, a decrypt, an
// encrypt) keeps the older line pointing at Trust after a few approvals of any of those.
// So a sign tally is keyed host|pubkey|kind and everything else host|pubkey; the two
// never feed each other, because Trust is not on a sign card to point at.
//
// chrome.storage.session, NOT a Map — same reasoning as relax-grants.js spells out.
// The MV3 service worker is evicted after ~30s idle, and the gap between two
// approvals is however long the user takes, so an in-memory tally resets between
// almost every pair and never reaches the threshold. (That was the first cut of this,
// and it simply never fired.) The 60s coalesce grants above can stay in memory
// precisely because their window is shorter than the eviction timer.
//
// Session storage also has exactly the retention this wants: survives eviction,
// clears on browser restart. It catches a habit within one browsing session rather
// than accumulating a record of which sites someone uses.
const APPROVE_NUDGE_AFTER = 3;
const APPROVE_COUNT_KEY = 'sidecar_approve_counts';
function sgetSession(keys) {
  return new Promise((resolve) => chrome.storage.session.get(keys, resolve));
}
function ssetSession(obj) {
  return new Promise((resolve) => chrome.storage.session.set(obj, resolve));
}
// `kind` absent: the Trust nudge's tally for the pair. Present: one sign kind's tally.
function approveCountKey(host, pubkey, kind) {
  return host + '|' + pubkey + (kind == null ? '' : '|' + kind);
}
async function approveCountMap() {
  return (await sgetSession(APPROVE_COUNT_KEY))[APPROVE_COUNT_KEY] || {};
}
async function approveCount(host, pubkey, kind) {
  return (await approveCountMap())[approveCountKey(host, pubkey, kind)] || 0;
}
async function bumpApproveCount(host, pubkey, kind) {
  const m = await approveCountMap();
  const k = approveCountKey(host, pubkey, kind);
  m[k] = (m[k] || 0) + 1;
  await ssetSession({ [APPROVE_COUNT_KEY]: m });
}
async function shouldNudgeTrust(host, pubkey) {
  return (await approveCount(host, pubkey)) >= APPROVE_NUDGE_AFTER;
}
// Taking the offer (or turning it down) settles one kind's question, so its tally starts
// over. Trusting or blocking settles every question for the pair, so `kind` absent clears
// the pair's own tally and every kind tally under it.
async function clearApproveCount(host, pubkey, kind) {
  const m = await approveCountMap();
  if (kind != null) {
    delete m[approveCountKey(host, pubkey, kind)];
  } else {
    const pair = approveCountKey(host, pubkey);
    for (const k of Object.keys(m)) if (k === pair || k.startsWith(pair + '|')) delete m[k];
  }
  await ssetSession({ [APPROVE_COUNT_KEY]: m });
}
// Forgetting a site erases what it earned, and the tally is part of that: left behind, the
// first card after a Forget would carry the earned row (and on a one-account host, Always
// sign) for a site the user had just wiped. Every account's tally for the host, every kind.
async function clearApproveCountsForHost(host) {
  const m = await approveCountMap();
  const prefix = host + '|';
  for (const k of Object.keys(m)) if (k.startsWith(prefix)) delete m[k];
  await ssetSession({ [APPROVE_COUNT_KEY]: m });
}
async function clearAllApproveCounts() {
  await ssetSession({ [APPROVE_COUNT_KEY]: {} });
}
// What the graduated row offers on this card, or null. `eligible` is graduatedCapable
// (and an approval actually being asked); the row appears once this kind has collected
// APPROVE_NUDGE_AFTER one-time approvals from this host for this account, never before.
async function graduatedOfferFor(eligible, host, pubkey, kind, sharedIdentity) {
  if (!eligible) return null;
  const count = await approveCount(host, pubkey, kind);
  if (count < APPROVE_NUDGE_AFTER) return null;
  return { mode: sharedIdentity ? 'relax' : 'always', count };
}
// Count one decided card toward the tallies above. `graduated` is whether this sign card
// could carry the graduated row (graduatedCapable, with an approval actually asked).
//
// `uncounted` marks a settle that is not its own approval: a sibling swept by a fresh
// grant, a member of a batch after its first (one batch card is one approval), or a
// request re-collapsed into a relax window that opened while it waited.
//
// Sign cards count per kind, and only the kinds the graduated row can serve. Taking the
// offer (the grant or the window) or turning it down ("Not now") settles the question, so
// that kind's count starts over; a plain Sign adds one; a rejection counts for nothing.
// Everything else feeds the Trust nudge as before: only 'once', since 'relax' or 'trust'
// IS acting on that advice, and a getPublicKey settled by the login-burst flush is the
// same one approval, not another.
async function recordApprovalTally(method, decision, host, pubkey, kind, graduated) {
  if (!decision || decision.uncounted === true) return;
  if (method === 'signEvent') {
    if (!graduated) return;
    const settled = decision.declineGraduated === true || kindGrantWanted(decision) ||
      (decision.action !== 'once' && decision.action !== 'reject');
    if (settled) await clearApproveCount(host, pubkey, kind);
    else if (decision.action === 'once') await bumpApproveCount(host, pubkey, kind);
    return;
  }
  if (method === 'getPublicKey' && decision.coalesced === true) return;
  if (decision.action === 'once') await bumpApproveCount(host, pubkey);
}
function grantKey(host, pubkey, kind) { return host + '|' + pubkey + '|' + kind; }
function hasContentGrant(host, pubkey, kind) {
  const exp = contentGrants.get(grantKey(host, pubkey, kind));
  if (!exp) return false;
  if (Date.now() >= exp) { contentGrants.delete(grantKey(host, pubkey, kind)); return false; }
  return true;
}
function grantContent(host, pubkey, kind) {
  contentGrants.set(grantKey(host, pubkey, kind), Date.now() + COALESCE_WINDOW_MS);
}

// Every short-lived "yes" a site has earned in this worker's memory: the app-data window above,
// the login-burst window above and the decrypt-burst window below. Forgetting a site ends them,
// along with its saved tier, grants and binding. Left running, one more sign inside the window
// went through with no card and quietly bound the forgotten site again.
//
// With `pubkey`, that account's alone. The keys are host|pubkey, and host|pubkey|kind for content.
function forgetStandingApprovals(host, pubkey) {
  const pair = host + '|' + (pubkey || '');
  for (const grants of [contentGrants, decryptGrants, pubkeyGrants]) {
    for (const k of [...grants.keys()]) if (k.startsWith(pair)) grants.delete(k);
  }
}

// EVERYTHING ONE ACCOUNT HAS ALLOWED ONE SITE, taken back in one place, for "Forget this site"
// (every account) and "Remove from this site" (one). Each used to keep its own list, and each
// list was short: a forgotten site went on spending its budget and reading the balance, and a
// removed account stayed trusted. Anything new a site can be granted belongs here.
async function revokeSiteForAccount(host, pubkey) {
  await PERMS.removeHost(pubkey, host);
  await KINDS.revokeForHost(pubkey, host);
  await BUDGETS.revoke(pubkey, host);
  await revokeWeblnRead(host, pubkey);
  await RELAX.revoke(host, pubkey);
  await forgetSecretReleases(host, pubkey);
  await clearApproveCount(host, pubkey);
  forgetStandingApprovals(host, pubkey);
}

// Once, after the update that made "Forget this site" take the budget too: budgets left behind
// by sites already forgotten. A site with no account bound, none signed in and no tier is one
// Sidecar lists nowhere, so nobody could find its budget to revoke it. At worst a site that was
// never signed in to asks once more.
const BUDGET_SWEEP_KEY = 'sidecar_forgotten_budgets_cleared';
async function clearForgottenBudgets() {
  if ((await sget(BUDGET_SWEEP_KEY))[BUDGET_SWEEP_KEY]) return;
  const bound = await getAllSiteAccounts();
  const signedIn = await getAllAuthorized();
  for (const { pubkey } of (await KS.getState()).accounts) {
    const tiers = await PERMS.getAll(pubkey);
    for (const host of Object.keys(await BUDGETS.getAll(pubkey))) {
      if (!bound[host] && !(signedIn[host] || []).length && !(tiers && tiers[host])) await BUDGETS.revoke(pubkey, host);
    }
  }
  await sset({ [BUDGET_SWEEP_KEY]: true });
}

// ---- decrypt-burst coalescing ----
// A client loading a DM inbox can fire dozens of nip04/nip44.decrypt calls at
// once — one per event it's trying to read (and a sloppy one, like gamestr.io,
// sprays them at every event, most of which aren't even addressed to you). At
// the default "ask" tier that's one prompt per message: a signer flood. So the
// user's decision on the FIRST decrypt covers the whole same-host, same-account
// burst: allow flushes the already-queued siblings through and opens a short
// window so late arrivals skip the prompt too; reject drops the burst. Scoped
// tightly — only decrypt methods, only that host+account, only briefly, and the
// window is set solely by the explicit approval (never extended by the
// auto-approved siblings), so the decryption-oracle exposure stays bounded. This
// still requires a real first approval, so it never silently decrypts for a site
// you haven't OK'd — much narrower than "Trust this site".
const DECRYPT_METHODS = new Set(['nip04.decrypt', 'nip44.decrypt']);
const DECRYPT_WINDOW_MS = 60000;
const decryptGrants = new Map(); // `host|pubkey` -> expiry ms
function decryptGrantKey(host, pubkey) { return host + '|' + pubkey; }
function hasDecryptGrant(host, pubkey) {
  const exp = decryptGrants.get(decryptGrantKey(host, pubkey));
  if (!exp) return false;
  if (Date.now() >= exp) { decryptGrants.delete(decryptGrantKey(host, pubkey)); return false; }
  return true;
}
function grantDecrypt(host, pubkey) {
  decryptGrants.set(decryptGrantKey(host, pubkey), Date.now() + DECRYPT_WINDOW_MS);
}
// Propagate one decrypt decision to the rest of the same-host, same-account burst
// already sitting in the queue. `coalesced: true` on the resolution marks these
// as auto-approved so they don't re-trigger the grant/flush (bounded window).
function flushDecryptSiblings(host, pubkey, action) {
  const me = String(pubkey || '').trim().toLowerCase();
  for (const e of [...queue]) {
    if (e.state === 'interrupted' || !e.data) continue;
    if (!DECRYPT_METHODS.has(e.method)) continue;
    if (e.data.host !== host || e.data.activePubkey !== pubkey) continue;
    if (e.data.secretWarning) continue;
    const peer = e.data.params && typeof e.data.params.pubkey === 'string'
      ? e.data.params.pubkey.trim().toLowerCase() : '';
    if (peer && peer === me) continue; // never coalesce self-decrypts
    const cb = callbacks.get(e.id);
    if (cb && !cb.settled) settlePrompt(e.id, action, { coalesced: true });
  }
}

// ---- login-burst coalescing (getPublicKey) ----
// A web app often asks for the public key from every component that mounts, so opening one
// site queued seventeen identical "wants to see your public key" cards (pollerama.fun).
// Every one of them returns the same npub, so there is nothing for a second card to show
// and nothing hidden behind the first: the user's answer to one covers the rest of that
// host's queue for that account. Approve (or Trust) settles the waiting siblings as 'once'
// and carries the account chosen in the switcher with them; Reject drops them all.
//
// A late arrival from the same load gets a short window, set only by an explicit approval
// (never extended by a coalesced sibling). It is far shorter than the decrypt window on
// purpose: every getPublicKey is a login, the one moment someone can pick another account,
// and a deliberate sign-out and back in a minute later must still get its card.
const PUBKEY_WINDOW_MS = 20000;
const pubkeyGrants = new Map(); // `host|pubkey` -> expiry ms
function pubkeyGrantKey(host, pubkey) { return host + '|' + pubkey; }
function hasPubkeyGrant(host, pubkey) {
  const exp = pubkeyGrants.get(pubkeyGrantKey(host, pubkey));
  if (!exp) return false;
  if (Date.now() >= exp) { pubkeyGrants.delete(pubkeyGrantKey(host, pubkey)); return false; }
  return true;
}
function grantPubkey(host, pubkey) {
  pubkeyGrants.set(pubkeyGrantKey(host, pubkey), Date.now() + PUBKEY_WINDOW_MS);
}
// Settle the rest of the same-host, same-account getPublicKey backlog with one decision.
// `coalesced: true` marks them so they neither extend the window nor count as approvals.
function flushPubkeySiblings(host, pubkey, action, extra) {
  for (const e of [...queue]) {
    if (e.state === 'interrupted' || !e.data) continue;
    if (e.method !== 'getPublicKey') continue;
    if (e.data.host !== host || e.data.activePubkey !== pubkey) continue;
    const cb = callbacks.get(e.id);
    if (cb && !cb.settled) settlePrompt(e.id, action, Object.assign({}, extra, { coalesced: true }));
  }
}

// Timed "relax approvals" grant lives in relax-grants.js (loaded via
// importScripts above, exposed as RELAX / self.SidecarRelax) so it can be unit-
// tested in isolation — see test/relax-grant.test.js. It's the user-opted escape
// hatch from the shared-host per-sign confirm; see that module for the full
// safety rationale (per-(host,pubkey) scoping, control-kind exclusion, and the
// re-login/lock revocation hooks wired into handleNostrRpc and lockKeystore).

// ============================================================================
// Page RPC handling (window.nostr.*)
// ============================================================================

// A genuine NIP-42 AUTH event (kind 22242): its only tags are `relay` and
// `challenge`, its content is empty (per spec), and its timestamp is close to
// now. We auto-approve only these — a kind-22242 event carrying arbitrary tags,
// content, or a skewed created_at is treated as a normal signing request that
// needs the user's approval, so the exemption can't be used as a silent oracle.
const NIP42_MAX_CLOCK_SKEW = 600; // seconds
function isNip42AuthEvent(ev) {
  if (!ev || ev.kind !== 22242 || !Array.isArray(ev.tags)) return false;
  let hasRelay = false;
  let hasChallenge = false;
  for (const t of ev.tags) {
    if (!Array.isArray(t) || typeof t[0] !== 'string') return false;
    if (t[0] === 'relay') {
      if (typeof t[1] !== 'string' || !t[1]) return false;
      hasRelay = true;
    } else if (t[0] === 'challenge') {
      if (typeof t[1] !== 'string' || !t[1]) return false;
      hasChallenge = true;
    } else {
      return false; // any other tag ⇒ not a plain auth event
    }
  }
  if (!hasRelay || !hasChallenge) return false;
  if (ev.content != null && ev.content !== '') return false;
  if (ev.created_at != null) {
    const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(ev.created_at));
    if (!Number.isFinite(skew) || skew > NIP42_MAX_CLOCK_SKEW) return false;
  }
  return true;
}

// ---- signEvent request shape ----
// NIP-07 says signEvent takes an event template, and pages get that wrong in ways
// that used to surface at the worst possible moment. A page that sent the event as a
// JSON string, positionally in an array, or not at all produced an approval card
// reading "Kind —" with no tag count and no content preview — nothing for the user to
// judge — and then, AFTER they approved, nostr-tools threw "can't serialize event with
// wrong or missing properties" from inside the signer. The site reported an opaque
// failure and the user went and posted from another client.
//
// So the shape is settled here, before anything is queued. A prompt that cannot say
// what it is signing is worse than a refusal.
//
// Liberal about three unambiguous mistakes, because the alternative is a dead end for
// something we can read perfectly well:
//   - the event may arrive as params.event, as params itself, or as a JSON string
//     (pages ported from NIP-46, where params is [json], do this);
//   - a numeric-string kind ("1") is coerced to a number. This one is the quiet
//     hazard: it LABELS correctly by accident (object keys stringify, so
//     APPROVAL_KIND_LABELS["1"] hits) while silently taking the wrong branch in every
//     kind check we make — COALESCE_KINDS.has, RELAX.neverRelaxes, the 9734 zap test,
//     isNip42AuthEvent's 22242, and BASELINE's TRACKED.has. That last one is the
//     destructive-overwrite guard, so a kind:"3" follow-list wipe would skip its
//     warning entirely;
//   - absent created_at / tags / content are filled in, never overwritten. A client
//     that deliberately backdates an event keeps its timestamp.
//
// Anything still unreadable throws, with a message the page can show its user.
//
// Returns a fresh { event } — the object that gets queued, previewed, AND signed, so
// the approval card and the signature can never describe different events. Junk keys
// the page sent alongside are dropped (nothing downstream reads them for signEvent).
function normalizeTagValue(v) {
  if (v == null) return ''; // ['p', pk, undefined] → an empty relay hint, which is what it meant
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null; // objects/arrays have no sane string form — better to refuse than sign "[object Object]"
}
function normalizeSignEventParams(params) {
  let ev = params && (params.event || params);
  if (typeof ev === 'string') {
    try { ev = JSON.parse(ev); } catch (_) {
      throw new Error("signEvent: the event isn't valid JSON");
    }
  }
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
    throw new Error('signEvent: expected an event object (NIP-07 signEvent takes one event)');
  }
  const rawKind = typeof ev.kind === 'string' && /^\d+$/.test(ev.kind.trim()) ? Number(ev.kind.trim()) : ev.kind;
  if (!Number.isInteger(rawKind) || rawKind < 0) {
    throw new Error('signEvent: event.kind must be a non-negative integer');
  }
  const rawTags = ev.tags == null ? [] : ev.tags;
  if (!Array.isArray(rawTags)) throw new Error('signEvent: event.tags must be an array');
  const tags = [];
  for (const t of rawTags) {
    if (!Array.isArray(t)) throw new Error('signEvent: every entry in event.tags must be an array');
    const out = [];
    for (const v of t) {
      const s = normalizeTagValue(v);
      if (s === null) throw new Error('signEvent: tag values must be strings');
      out.push(s);
    }
    tags.push(out);
  }
  if (ev.content != null && typeof ev.content !== 'string') {
    throw new Error('signEvent: event.content must be a string');
  }
  const created_at = ev.created_at == null ? Math.floor(Date.now() / 1000) : ev.created_at;
  if (!Number.isInteger(created_at)) {
    throw new Error('signEvent: event.created_at must be a Unix timestamp in seconds');
  }
  // Spread first so a client-stamped pubkey (the applesauce author hint read below)
  // survives, then overwrite with the normalized fields.
  return { event: Object.assign({}, ev, { kind: rawKind, tags, content: ev.content == null ? '' : ev.content, created_at }) };
}

// A shape fingerprint for a REFUSED request, recorded to Activity so a recurrence
// documents itself. The original report of this failure arrived with no payload to
// look at, because a refusal left no trace anywhere: the page got the error and
// Sidecar remembered nothing (dlog is dev-builds only).
//
// Types and structure ONLY. No content, no tag values, no pubkeys — we refused to sign
// this thing, so keeping a copy of it would be the wrong trade. The kind value is the
// one exception: a bare event kind identifies nobody and is the single most useful
// field for working out which client sent it.
function describeSignEventShape(params) {
  const shapeOf = (v) =>
    v === undefined ? 'missing' : v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
  const out = { params: shapeOf(params), event: shapeOf(params && params.event) };
  const ev = params && (params.event || params);
  if (ev && typeof ev === 'object' && !Array.isArray(ev)) {
    out.kind = shapeOf(ev.kind);
    out.tags = shapeOf(ev.tags);
    out.content = shapeOf(ev.content);
    out.created_at = shapeOf(ev.created_at);
    if (typeof ev.kind === 'number') out.kindValue = ev.kind;
    else if (typeof ev.kind === 'string' && ev.kind.length <= 12) out.kindValue = ev.kind;
  }
  return out;
}

// ---- what we just sealed, so the NEXT prompt can say what is in it ----
//
// An app that encrypts something is almost always about to ask us to sign the event
// carrying it (#305: "the event signing request only shows the encrypted payload"). We
// hold the plaintext at encrypt time and threw it away; keeping it for a moment lets the
// second card show what the first one sealed, instead of 400 characters of base64.
//
// Deliberately narrow, because this is plaintext held in memory:
//   - keyed by host AND account AND the exact ciphertext, so one site can never see what
//     another sealed, and a different account's text is a different key;
//   - in the service worker only, which MV3 evicts after about 30 seconds idle, so it is
//     gone long before it could be called a store. A sign that arrives after eviction
//     falls back to showing ciphertext, which is exactly today's behavior;
//   - capped, size-limited, and swept by the minute even while the worker stays warm.
const SEAL_METHODS = new Set(['nip04.encrypt', 'nip44.encrypt']);
const SEAL_TTL_MS = 120000;
const SEAL_MAX = 20;
// Page-written text, so without a cap a hostile page could park megabytes here under
// repeat encrypts. Every approval surface clamps its display far below this, and anything
// longer simply gets the ciphertext fallback, which is the ordinary sign card anyway.
const SEAL_MAX_CHARS = 2048;
const SEAL_SWEEP_ALARM = 'sidecar-seal-sweep';
const sealedText = new Map();
const sealKey = (host, pubkey, ciphertext) => host + '|' + pubkey + '|' + ciphertext;

function sweepSealed(now = Date.now()) {
  for (const [k, v] of sealedText) {
    if (now - v.at > SEAL_TTL_MS) sealedText.delete(k);
  }
}

// The TTL is enforced on read, so a warm worker that nobody re-asks would otherwise hold
// plaintexts for as long as it happens to live. One repeating minute alarm bounds that.
// Alarms survive a worker restart where the map does not, so the first tick after a
// restart finds an empty map and clears itself; no stale alarm outlives its purpose.
function armSealSweep() {
  if (sealedText.size && globalThis.chrome && globalThis.chrome.alarms) {
    globalThis.chrome.alarms.create(SEAL_SWEEP_ALARM, { periodInMinutes: 1 });
  }
}

function rememberSealed(host, pubkey, ciphertext, plaintext, toSelf) {
  if (!host || !pubkey || !ciphertext || typeof plaintext !== 'string' || !plaintext) return;
  if (plaintext.length > SEAL_MAX_CHARS) return; // oversized: the fallback is ciphertext
  sweepSealed(); // a write is also a chance to drop what time already killed
  sealedText.set(sealKey(host, pubkey, ciphertext), { text: plaintext, toSelf: !!toSelf, at: Date.now() });
  // Oldest out first: a Map iterates in insertion order, and re-setting a key moves it.
  while (sealedText.size > SEAL_MAX) sealedText.delete(sealedText.keys().next().value);
  armSealSweep();
}

function recallSealedInfo(host, pubkey, ciphertext) {
  const hit = sealedText.get(sealKey(host, pubkey, ciphertext));
  if (!hit) return null;
  if (Date.now() - hit.at > SEAL_TTL_MS) {
    sealedText.delete(sealKey(host, pubkey, ciphertext));
    return null;
  }
  return { text: hit.text, toSelf: !!hit.toSelf };
}

function recallSealed(host, pubkey, ciphertext) {
  const hit = sealedText.get(sealKey(host, pubkey, ciphertext));
  if (!hit) return '';
  if (Date.now() - hit.at > SEAL_TTL_MS) {
    sealedText.delete(sealKey(host, pubkey, ciphertext));
    return '';
  }
  return hit.text;
}

// A SITE THAT ALREADY HOLDS A SECRET IS NOT ASKED AGAIN TO READ IT BACK. The decrypt gate
// below stops a wallet connection, signer link or private key on its way to the page. A
// wallet app keeps its connection encrypted to the account and decrypts it on every load,
// so the gate asked on every visit, and once for each of the several reads a login makes.
// Handing the page a secret it already holds tells it nothing new, so the gate remembers
// which secrets each site has held, per account: one it encrypted itself, or one the user
// allowed once. Only a fingerprint is kept, a SHA-256 of host, account and the decrypted
// text, never the text; for the account's own wallets, the mark
// SECRET_RELEASE_WALLET covers all of them, and only the user's Allow sets it (see walletHere):
// a site that encrypted one wallet holds that one, not the others. A different secret, another
// site or another account still asks, and forgetting the site, blocking it or removing
// the account forgets these too.
const SECRET_RELEASE_KEY = 'sidecar_secret_releases';
const SECRET_RELEASE_PER_PAIR = 16;
const SECRET_RELEASE_PAIRS = 256;
// Stored in a pair's list in place of a fingerprint: the site may read this account's own
// wallet connections, by the calm card's Allow. Versions up to 1.21.1 stored 'wallet' here
// without asking, so that mark is no longer read and those sites are asked about once.
const SECRET_RELEASE_WALLET = 'own-wallets';
// The cards already on screen, so reads made at the same moment wait on one answer.
const secretReleasesAsking = new Map();

// The name a card gives one of the accounts saved here: its own, or its short npub.
function accountLabel(accounts, pubkey) {
  const a = (accounts || []).find((x) => x.pubkey === pubkey);
  const npub = self.NostrTools.nip19.npubEncode(pubkey);
  return (a && a.name) || npub.slice(0, 10) + '…' + npub.slice(-6);
}
async function secretFingerprint(host, pubkey, text) {
  const bytes = new TextEncoder().encode(host + '\n' + pubkey + '\n' + text);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}
async function secretReleaseMap() {
  const m = (await sget(SECRET_RELEASE_KEY))[SECRET_RELEASE_KEY];
  return m && typeof m === 'object' ? m : {};
}
async function hasSecretRelease(host, pubkey, fp) {
  const list = (await secretReleaseMap())[host + '|' + pubkey];
  return Array.isArray(list) && list.includes(fp);
}
async function rememberSecretRelease(host, pubkey, fp) {
  const m = await secretReleaseMap();
  const k = host + '|' + pubkey;
  const list = (Array.isArray(m[k]) ? m[k] : []).filter((x) => x !== fp);
  list.push(fp);
  delete m[k]; // re-added last, so the oldest pair is the first key
  // The user's Allow for the account's wallets is never pushed out by what a site encrypts.
  const kept = list.slice(-SECRET_RELEASE_PER_PAIR);
  if (list.includes(SECRET_RELEASE_WALLET) && !kept.includes(SECRET_RELEASE_WALLET)) kept[0] = SECRET_RELEASE_WALLET;
  m[k] = kept;
  const keys = Object.keys(m);
  for (const old of keys.slice(0, Math.max(0, keys.length - SECRET_RELEASE_PAIRS))) delete m[old];
  await sset({ [SECRET_RELEASE_KEY]: m });
}
// The people opened lately in the panel (recent-people.js keeps them, per account, in
// session storage): one account's, or everyone's when Sidecar is erased.
async function forgetRecentPeople(pubkey) {
  const prefix = 'sidecar_recent_people:';
  try {
    const keys = pubkey ? [prefix + pubkey] : Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith(prefix));
    if (keys.length) await chrome.storage.session.remove(keys);
  } catch (_) { /* nothing kept */ }
}

// host and pubkey both given: one pair. Only host: every account on it. Only pubkey: every
// site for that account.
async function forgetSecretReleases(host, pubkey) {
  const m = await secretReleaseMap();
  for (const k of Object.keys(m)) {
    const cut = k.lastIndexOf('|');
    const h = k.slice(0, cut);
    const pk = k.slice(cut + 1);
    if ((host == null || h === host) && (pubkey == null || pk === pubkey)) delete m[k];
  }
  await sset({ [SECRET_RELEASE_KEY]: m });
}

async function handleNostrRpc(method, params, host, sendResponse, originWindowId, origin) {
  try {
    if (!host) throw new Error('Missing host');
    await KS.ensureLoaded(); // rehydrate unlocked session if the SW was restarted
    if (!(await KS.isInitialized())) throw new Error('Sidecar has no accounts set up yet');

    let signKind = null;
    let signEvent = null;
    if (method === 'signEvent') {
      // Throws on an unreadable event — before the queue, the prompt, and the key.
      try {
        params = normalizeSignEventParams(params);
      } catch (e) {
        // Leave a trace before rethrowing. `rejected` marks a request Sidecar itself
        // refused on shape; it is NOT a user rejection (those aren't logged — nothing
        // reached the key, and the user already knows they said no).
        const shape = describeSignEventShape(params);
        dlog('warn', 'bg', 'Refused an unreadable signEvent', { host, reason: e.message, shape });
        try {
          await logActivity({ ts: Date.now(), host, method, kind: null, rejected: e.message, shape });
        } catch (_) { /* bookkeeping must not change the answer the page gets */ }
        throw e;
      }
      signEvent = params.event;
      signKind = signEvent.kind; // guaranteed an integer from here down
    }

    // The identity this request signs as. getPublicKey is a login: it
    // establishes identity, so it follows the globally-active account (and, on
    // success, re-pairs the host to it below). Everything session-shaped —
    // signEvent, nip04/nip44, relay auth — stays pinned to the account the host
    // logged in with, so open sessions never desync on a panel account switch.
    //
    // One exception: applesauce-based clients (noStrudel and friends) stamp the
    // intended author's pubkey on the event template. That's the client
    // explicitly naming which identity it wants, so when it names another
    // account we hold, honor it — the requested account's own per-site
    // permissions still gate the signature below, so a site can never quietly
    // reach an identity that hasn't approved it.
    //
    // NAMING AND SWITCHING ARE TWO DIFFERENT FACTS, and only one of them used to be
    // recorded. authorSwitched answers "did we have to move off the binding", which is
    // what the relay-auth exemption and the re-pin below want. The shared-identity
    // confirm wants the other question, "did the client say who it means", and reading
    // it off authorSwitched meant a client that named the SAME account as the binding
    // was treated as having named nothing: we would confirm, and default the signature
    // to the globally active account, which is the one identity the client just told us
    // it did not want. noStrudel stamps the author today, so that is a live path to a
    // post published under an account the client explicitly asked us not to use.
    let activePubkey;
    let authorSwitched = false;
    let authorNamed = false;
    let relaxJustGrantedFor = null; // the account a 'relax' decision on this request opened a window for
    let pickedSwitch = false; // the user picked another account on this request's card (one-shot, see below)
    const boundPubkey = await getSiteAccount(host);
    if (method === 'getPublicKey') {
      activePubkey = await KS.getActivePubkey();
    } else {
      activePubkey = await resolveSiteAccount(host);
      const rawAuthor = signEvent && typeof signEvent.pubkey === 'string' ? signEvent.pubkey.trim() : '';
      const requestedAuthor = POLICY.normalizePubkeyHex(rawAuthor);
      if (requestedAuthor && (await KS.hasAccount(requestedAuthor))) {
        authorNamed = true;
        if (requestedAuthor !== activePubkey) {
          activePubkey = requestedAuthor;
          authorSwitched = true;
        }
      } else if (requestedAuthor) {
        // The client explicitly stamped a 64-hex pubkey that Sidecar does not hold.
        // Fail closed rather than silently falling back to another account.
        throw new Error('The requested signing account is not in Sidecar');
      }
    }
    if (!activePubkey) throw new Error('No active Sidecar account');

    // `let`, not `const`: the shared-identity block below can swap activePubkey to
    // the active account, and the permission status must follow the account that
    // will actually sign (see the recompute there).
    let status = await PERMS.getPermissionStatus(activePubkey, host, method); // allow | reject | ask
    if (status === 'reject') throw new Error('This site is blocked in Sidecar');

    // NIP-42 relay auth (kind 22242) is an automatic, ephemeral connection-auth
    // event that relays request frequently; an interactive prompt for it
    // guarantees client-side timeouts ("Signer did not respond in time"). Treat
    // it as pre-approved for any non-blocked site ALREADY authorized for this
    // account — an unvisited site must still ask before learning the user's
    // pubkey or obtaining a signed NIP-42 proof. Only a *well-formed* auth event
    // qualifies (see isNip42AuthEvent): relay + challenge tags only, near-current
    // timestamp, no arbitrary payload. An auth event naming a DIFFERENT account
    // than the site's binding never gets the exemption.
    const isRelayAuth = method === 'signEvent' && !authorSwitched && isNip42AuthEvent(signEvent);

    // Multi-login safeguard. A "content sign" — a note, reaction, DM, or profile
    // edit, but NOT relay auth — carries your identity publicly. On a host where
    // 2+ of your accounts have signed in (a multi-login client), the single
    // binding can't be trusted to match the slot the client is showing, and the
    // client never names the account at signing time.
    //
    // Critically, this ALWAYS confirms on a shared host — not just when the
    // binding and active account disagree. A binding/active AGREEMENT is not
    // evidence of correctness: the client's own switcher can flip which slot is
    // selected with zero signal to Sidecar, so "our two guesses match" can still
    // both be wrong relative to what the page is showing (e.g. Jumble displaying
    // account A while Sidecar's binding and active account both happen to be B —
    // there is no disagreement for us to detect, yet the post would go out under
    // the wrong identity). Only an explicit confirm from the user closes that
    // gap, since only the user can see the client's UI.
    const isContentSign =
      (method === 'signEvent' && !isRelayAuth) ||
      method === 'nip04.encrypt' || method === 'nip44.encrypt';

    // App-data sync (NIP-78, kind:30078 &c. — the COALESCE_KINDS set) is
    // replaceable, app-namespaced state, NOT an attributable social post: no
    // client renders it in a feed as "you said X", and a wrong-account write is
    // low-value and self-healing (the next sync overwrites it). The shared-
    // identity confirm below exists to stop a note/reaction/DM going out under
    // the wrong identity — a risk app-data doesn't carry — so we exempt it: it
    // never triggers that confirm, and on a shared host (where "Trust this site"
    // is hidden, so it can't be elevated out of the ask tier any other way) it
    // auto-allows outright for already-authorized accounts. A block still applies,
    // the account still resolves to the site's binding, and every sign is still
    // logged to Activity. Users who want to see each one can turn the exemption
    // off with the "Confirm background app-data syncs" setting.
    const sensitiveAppData =
      method === 'signEvent' && !isRelayAuth && POLICY.isSensitiveAppDataEvent(signEvent);
    const isAppDataSync =
      method === 'signEvent' && !isRelayAuth && !sensitiveAppData && signKind != null && COALESCE_KINDS.has(signKind);
    const appDataExempt =
      isAppDataSync &&
      ((await sget('sidecar_settings')).sidecar_settings || {}).confirmDataSync !== true;

    let sharedIdentity = false;
    let authorizedPool = null;
    // Whether 2+ of your accounts have logged into this host (a multi-login
    // client). Drives both the shared-identity confirm and the app-data
    // auto-allow, so we resolve it once for either content sign or exempt sync.
    let sharedHost = false;
    let authorized = isRelayAuth ? await getAuthorizedAccounts(host) : null;
    // Read once, up here, because it settles whether this host is a multi-login client
    // for EVERY content sign — the graduated row keys on that fact, and a client naming
    // the author must not hide it: a named-author sign skips the who's-posting confirm,
    // so keying the row on the confirm would let a shared client earn a standing grant
    // past the very check the host's shape exists to keep. The switch says "Don't ask
    // which account" over a note reading "Posts may not match the client", and a client
    // stamping the author is precisely the case that note is about, so honoring the
    // stamp there would answer the opposite of what was turned on. The read is
    // content-signs-only, so nothing else pays for it.
    const alwaysActive = isContentSign ? await isAlwaysActiveHost(host) : false;
    if (isContentSign || appDataExempt) {
      authorized = await getAuthorizedAccounts(host);
      sharedHost = authorized.length >= 2;
      if ((alwaysActive || !authorNamed) && sharedHost && isContentSign && !appDataExempt) {
        // The opt-out suppresses the CONFIRM and nothing else. It must not touch
        // sharedHost, which also drives appDataAutoAllow below: clearing that would make
        // app-data signs start asking, which is more prompts rather than fewer and the
        // exact opposite of what this setting is for.
        sharedIdentity = !alwaysActive;
        if (sharedIdentity) authorizedPool = authorized;
        // Default to the active account when it's authorized here — that's the
        // one the user just deliberately chose in Sidecar, and the one our own
        // guidance tells them to keep in sync with the client's selected slot.
        // The opt-out takes this same account; all it skips is being asked.
        const globalActive = await KS.getActivePubkey();
        if (authorized.includes(globalActive) && globalActive !== activePubkey) {
          activePubkey = globalActive;
          // `status` above was computed for the binding account; re-evaluate it
          // for the account we just swapped to and honor a block on THIS account.
          // Without this, a site blocked for the active account could still be
          // signed via the default swap (the explicit-switch path already
          // re-checks; this closes the default-path gap).
          status = await PERMS.getPermissionStatus(activePubkey, host, method);
          if (status === 'reject') throw new Error('This site is blocked in Sidecar');
        }
        if (POLICY.shouldForceConfirmForAlwaysActive(alwaysActive, authorized, globalActive)) {
          // The user enabled "Always sign as active account", but the globally active
          // account has never been authorized on this host. Never silently fall back
          // to a different account's binding — confirm instead.
          sharedIdentity = true;
          authorizedPool = authorized;
        }
      }
    }

    // Whether `activePubkey` has already been authorized on this host (either in
    // `authorized` or currently pinned as `boundPubkey`). Silent auto-allow paths
    // (NIP-42 relay auth, Auto Zaps, shared-host app-data sync) require this so an
    // arbitrary website the user never logged into cannot silently obtain signatures.
    const hostAuthorized = POLICY.isHostAuthorized(authorized, boundPubkey, activePubkey);

    // Self-peer detection for nip04/nip44 encrypt & decrypt. Self-decrypts are
    // never coalesced (so reading peer DMs never opens a silent window to read
    // self-encrypted wallet/signer settings), and encrypting a secret to a
    // third-party pubkey triggers an explicit exfiltration warning.
    const peerPubkey = params && typeof params.pubkey === 'string'
      ? POLICY.normalizePubkeyHex(params.pubkey.trim())
      : '';
    const isSelfPeer = !!peerPubkey && peerPubkey === activePubkey;

    // Suspicious signEvent tripwire (script/XSS worm payloads and embedded wallet,
    // remote-signer, or private-key secrets in event content or recently sealed
    // plaintext). Overrides every silent allow path.
    const sealedInfo =
      method === 'signEvent' && params && params.event && typeof params.event.content === 'string'
        ? recallSealedInfo(host, activePubkey, params.event.content)
        : null;
    const suspicious = method === 'signEvent' && !isRelayAuth
      ? POLICY.checkSuspiciousSignEvent(signEvent, {
          sealedPlaintext: sealedInfo ? sealedInfo.text : '',
          sealedToSelf: sealedInfo ? sealedInfo.toSelf : false,
          activePubkey,
        })
      : null;

    // Pre-encrypt exfiltration gate: encrypting a wallet connection, remote signer,
    // or private key to a DIFFERENT pubkey always requires explicit acknowledgement.
    let secretWarning = null;
    if (SEAL_METHODS.has(method) && !isSelfPeer && params && typeof params.plaintext === 'string') {
      const foundSecret = POLICY.findEmbeddedSecret(params.plaintext);
      if (foundSecret) {
        secretWarning = { direction: 'encrypt', kind: foundSecret.kind };
      }
    }
    const hasSecurityWarning = !!(suspicious || secretWarning);

    // App-data burst coalescing: if the user just confirmed this exact
    // (host, account, kind) app-data sign, auto-approve the rest of the serial
    // burst without re-nagging. Only bypasses the confirm/ask — never a block
    // (that already threw above) or an unlock. (When the sync exemption above is
    // active this rarely fires — an exempt sync isn't confirmed to begin with —
    // but it still covers the non-shared "ask" host, where a deliberate ask tier
    // is honored and the exemption's auto-allow doesn't apply.)
    const coalesced = isContentSign && !sensitiveAppData && !hasSecurityWarning &&
      signKind != null && COALESCE_KINDS.has(signKind) &&
      hasContentGrant(host, activePubkey, signKind);
    if (coalesced) sharedIdentity = false;

    const needsKey = SIGNER.needsPrivateKey(method);
    const needUnlock = needsKey && KS.isLocked();
    // A RELAY LOGIN FROM A TAB NOBODY IS LOOKING AT DOES NOT ASK FOR THE PIN. Relays ask for
    // NIP-42 auth on every connection, so a client tab restored at browser start, or sitting
    // on another desktop, put up an unlock window that came from nowhere: there was no tab
    // to be seen, and the relays it held open waited on it. Declined quietly instead; the
    // client logs in again on its next connection once Sidecar is unlocked. A relay login
    // from the tab in front still asks, and so does anything a person does.
    if (isRelayAuth && needUnlock && origin && origin.inView === false) {
      dlog('info', 'nip07', 'Relay auth declined while locked: the tab is not in view', { host });
      throw new Error('Sidecar is locked');
    }
    // An exempt app-data sync auto-allows on a shared host for an already-authorized
    // account — the only place it otherwise couldn't escape the ask tier. On a
    // non-shared host it stays on the normal ask tier + coalescing, so a deliberate
    // "ask" is still honored.
    const appDataAutoAllow = appDataExempt && sharedHost && hostAuthorized;
    // Decrypt-burst coalescing: within the short window opened by an explicit
    // decrypt approval (see grantDecrypt), further decrypts from the same host +
    // account skip the prompt. Never applies to self-decrypts (params.pubkey ===
    // activePubkey) so reading peer DMs can never open a silent window to decrypt
    // self-encrypted wallet/signer settings. Never bypasses a block or an unlock.
    const decryptCoalesced = DECRYPT_METHODS.has(method) && !isSelfPeer &&
      hasDecryptGrant(host, activePubkey);
    // Login-burst window (see grantPubkey): the same promise for getPublicKey. Same limits.
    const pubkeyCoalesced = method === 'getPublicKey' && hasPubkeyGrant(host, activePubkey);
    // Timed "relax approvals" window: a user-opted auto-approve for this
    // (host, account). Like the coalesce grants it only bypasses the prompt —
    // never a block (already threw above) or an unlock (still required below).
    // High-risk kinds (control, replaceable, deletions, payments, auth) never relax,
    // so the worst abuse still gets a per-sign confirm even mid-window.
    // Split from relaxActive (below) so the "kind of request relax ever covers"
    // half can ride along on the queued entry — see driveOnce()'s re-collapse,
    // which re-checks RELAX.has() right before a prompt surfaces.
    const relaxEligible = isContentSign && !RELAX.neverRelaxes(signKind);
    const relaxActive = relaxEligible && !hasSecurityWarning && (await RELAX.has(host, activePubkey));
    if (relaxActive) sharedIdentity = false;

    // Persistent per-kind auto-approve (#482): a standing grant saved from the
    // graduated row's "Always sign". Sign-event kinds only, and only kinds a grant
    // may ever cover (isGrantableKind — never control, replaceable, deletion,
    // zap-request, or auth kinds). Split from kindGrantActive (below) so the
    // "does a grant cover this kind" half is computed once for the payload flag too.
    const kindGrantEligible = method === 'signEvent' && !isRelayAuth &&
      KINDS.isGrantableKind(signKind);
    const signDTag = kindGrantEligible ? KINDS.dTagOf(signEvent) : null;

    // Destructive-overwrite check. Kinds 0/3/10000 REPLACE their previous version, so
    // a client publishing a short or empty list wipes the real one everywhere. Compare
    // against what Sidecar last signed and, if this looks like a wipe, always confirm —
    // even on a trusted site and even mid relax window, on the same reasoning that
    // exempts the account/wallet-control kinds: losing your whole follow list is not
    // something to auto-approve. Purely local state, so it costs no network time.
    // Fails open (null) — it can raise a confirm, never suppress one.
    //
    // From a site, a follow list that grows by hundreds at once is checked too (growth):
    // it is the shape a client's account mix-up takes, one account's follows signed as
    // another's. And with more than one account the finding names this one, so "Drops
    // Sidecar's follows" cannot be read as your main account's. Only for the tracked
    // kinds, so no other sign pays for the account lookup.
    let destructive = null;
    if (method === 'signEvent' && !isRelayAuth && BASELINE.isTracked(signKind)) {
      let name = '';
      try {
        const accts = ((await KS.getState()) || {}).accounts || [];
        const acct = accts.length > 1 ? accts.find((x) => x.pubkey === activePubkey) : null;
        name = (acct && acct.name) || '';
      } catch (_) {}
      destructive = await BASELINE.check(activePubkey, signEvent, { growth: true, name });
    }

    // A zap request within the auto-zap caps signs without asking (on an already-
    // authorized host), so "auto-approve zaps" covers the whole zap rather than just
    // its second half. See autoZapMaySign.
    const zapAutoEligible = method === 'signEvent' && signKind === 9734
      ? await autoZapMaySign(signEvent, activePubkey)
      : false;

    // A standing grant for this (host, account, kind[, d]) signs without asking,
    // EXCEPT on a shared host when the client did not name the author (sharedIdentity
    // is true): a grant saved before a second account logged in must never silently
    // bypass the multi-login safeguard. Sensitive app-data (30078 wallet/NWC) and
    // security-flagged requests never silently bypass via standing kind grants.
    const kindGrantHas = kindGrantEligible && !destructive && !sensitiveAppData && !hasSecurityWarning &&
      (await KINDS.has(host, activePubkey, signKind, signDTag));

    // A trusted site deletes without a card, up to a limit: past it, one card for the run. A
    // Request to Vanish always gets one, since nothing brings the account's events back.
    const vanish = method === 'signEvent' && signKind === 62;
    let manyDeletions = null;
    const deletionCount = method === 'signEvent' && signKind === 5 ? POLICY.deletionCount(signEvent) : null;
    if (deletionCount && status === 'allow' && !sharedIdentity &&
        await deletionsNeedCard(host, activePubkey, deletionCount)) {
      manyDeletions = { count: deletionCount, max: POLICY.DELETE_LIMIT };
    }

    const autoPolicy = POLICY.evaluateAutoAllow({
      alwaysAsk: vanish || !!manyDeletions,
      hostAuthorized,
      destructive,
      suspicious: hasSecurityWarning,
      sharedIdentity,
      isRelayAuth,
      appDataExempt,
      sharedHost,
      zapAutoEligible,
      kindGrantHas,
      coalesced,
      decryptCoalesced,
      pubkeyCoalesced,
      relaxActive,
      status,
    });
    const needApproval = autoPolicy.needApproval;

    // THE GRADUATED OFFER. A sign card asks only "may this happen?"; "should it stop
    // asking?" is earned by repetition, per (host, account, kind). Only kinds that can carry
    // a standing grant ever take part, by the same eligibility the grant handler enforces
    // (KINDS.isGrantableKind: never profiles, follow/mute and other replaceable lists,
    // deletions, zap requests, relay auth or wallet control), and never on a destructive
    // overwrite. A kind that can never be granted never shows the row and never counts.
    //
    // What the row offers follows the HOST, not the card. On a host where two or more
    // accounts are signed in, the row never offers a standing grant: a grant would sign
    // past the who's-posting check, and a client naming the author skips that very check
    // (sharedIdentity is false for it), so an Always offer there would let a shared
    // client earn a permanent sign-as-one-identity grant. The row offers the 30-minute
    // window instead — every grantable kind can also relax (RELAX.neverRelaxes names a
    // subset of what isGrantableKind refuses), so the window is always available where
    // the grant was. On a one-account host the row offers the grant, as before.
    // Sign events only: encrypt and decrypt cards never carry the row or the hint,
    // whatever their count against the pair.
    const graduatedCapable = method === 'signEvent' &&
      (sharedHost ? relaxEligible : kindGrantEligible) && !destructive;

    // Every getPublicKey is a login, and a login is the safe moment to pick an
    // identity: whatever pubkey we return is the identity the site adopts from
    // here on, so offering the account switcher in the prompt can't desync
    // anything. A shared-identity content sign also offers the switcher — scoped
    // to the accounts that have actually logged into this host. Other session
    // methods never offer it: their identity is fixed by the binding.
    const canOfferAccountSwitch = method === 'getPublicKey' || sharedIdentity;

    // Set below when this very request opens a relax window, so the rebind
    // block further down (which drops a now-stale relax window on an account
    // change) can tell "stale window for the account we're leaving" apart from
    // "the window we just opened for the account we're arriving at" — see there.

    // Once unlocked, signing only needs site approval — no PIN re-entry.
    if (needApproval || needUnlock) {
      // Read once — the payload below needs both the theme and the auto-lock choice.
      const promptSettings = (await sget('sidecar_settings')).sidecar_settings || {};
      const st = await KS.getState();
      const acct = st.accounts.find((a) => a.pubkey === activePubkey);
      const otherAccounts = canOfferAccountSwitch
        ? st.accounts
            .filter((a) => a.pubkey !== activePubkey)
            // Shared-identity: you can only post as an account that's logged into
            // this host — never silently introduce a new identity to the site.
            .filter((a) => !sharedIdentity || authorizedPool.includes(a.pubkey))
            .map((a) => ({
              pubkey: a.pubkey,
              npub: self.NostrTools.nip19.npubEncode(a.pubkey),
              name: a.name || '',
              picture: a.picture || '',
            }))
        : null;
      // Accounts offerable in the "wrong account" escape: exactly the ones the switcher
      // above CANNOT offer. Two exclusions, for two different reasons.
      //
      // The resolved signer (activePubkey) — detaching to re-pick the identity already on
      // screen is a no-op with extra steps.
      //
      // Anything already in `otherAccounts` — that's the switcher's own list, and those
      // accounts can be picked up there without canceling anything. Subtracting it keeps
      // the two lists disjoint, so the prompt never shows the same account twice under two
      // different actions. Derived from `otherAccounts` itself rather than re-deriving the
      // condition, so the two stay complementary if that filter ever changes.
      //
      // This is what closes the gap that shipped first: on a SHARED host the switcher is
      // scoped to accounts already authorized here (never silently introduce a new identity
      // to a site), and the escape used to be suppressed on shared hosts because "the real
      // switcher is already showing". Both guards are individually right, and together they
      // left a user with three accounts and two signed in unable to reach the third at all.
      //
      // The GLOBALLY active account sorts first. On a host pinned to someone else it's
      // both the likeliest pick and the one the user already chose in Sidecar, so it
      // shouldn't be buried in an eight-row list.
      const globalActivePubkey = await KS.getActivePubkey();
      const offeredInSwitcher = new Set((otherAccounts || []).map((a) => a.pubkey));
      const escapeAccounts = st.accounts
        .filter((a) => a.pubkey !== activePubkey && !offeredInSwitcher.has(a.pubkey))
        .map((a) => ({
          pubkey: a.pubkey,
          npub: self.NostrTools.nip19.npubEncode(a.pubkey),
          name: a.name || '',
          picture: a.picture || '',
          active: a.pubkey === globalActivePubkey,
        }));
      escapeAccounts.sort((x, y) => (y.active ? 1 : 0) - (x.active ? 1 : 0));

      // For encrypt/decrypt, translate the counterparty's hex pubkey to an npub so
      // the prompt can show a recognizable identity instead of raw hex. Pure offline
      // encoding — no relay lookup. Falls back to the raw hex if it isn't valid.
      let peerNpub = null;
      if (params && params.pubkey && /\.(encrypt|decrypt)$/.test(method)) {
        try { peerNpub = self.NostrTools.nip19.npubEncode(params.pubkey); } catch (_) {}
      }
      // If this is a sign whose content we sealed moments ago, hand the plaintext to the
      // card. Only ever to the PROMPT, never back to the page, and only for the same host
      // and account that asked us to encrypt it.
      const sealed =
        method === 'signEvent' && params && params.event && typeof params.event.content === 'string'
          ? recallSealed(host, activePubkey, params.event.content)
          : '';
      const decision = await openPrompt({
        host,
        // The asking tab, when it is not the one in view: the card says so and can bring it
        // forward, so a request is never from nowhere.
        hiddenTabId: origin && origin.inView === false && origin.tabId != null ? origin.tabId : null,
        method,
        params,
        // Exact page origin derived from sender.url (scheme + host + port), used by both
        // approval surfaces to check whether a kind 27235 HTTP-auth destination matches
        // the asking page's own origin.
        pageOrigin: (origin && origin.pageOrigin) || '',
        sealed,
        peerNpub,
        activePubkey,
        npub: self.NostrTools.nip19.npubEncode(activePubkey),
        accountName: (acct && acct.name) || '',
        accountPicture: (acct && acct.picture) || '',
        needUnlock,
        needApproval,
        sharedIdentity,
        relaxEligible,
        // May THIS card save the standing per-kind grant (#482)? Computed by the
        // same eligibility the grant handler enforces, so the offer and the write
        // cannot drift. The cards act on it only through the graduated row's
        // "Always sign" (graduatedOffer, mode 'always'). The `d` tag rides along
        // so both surfaces can say what future requests the grant would cover
        // (one record, when the event carries a `d`). Never on a shared-identity
        // card: there the per-sign confirm is the guard, and a grant would sign
        // past the very check the card exists for.
        canKindGrant: kindGrantEligible && !destructive && !sharedIdentity && !sharedHost,
        kindDTag: signDTag,
        // The shared caption's count: how many accounts have signed in to this
        // host (0 when the host isn't shared, or the ask is a pure unlock).
        sharedCount: sharedIdentity ? (authorizedPool ? authorizedPool.length : 0) : 0,
        // True once this (host, account) has been approved one-time a few times over —
        // the prompt turns it into a line pointing at Trust. Suppressed while a
        // destructive warning is showing: that screen is asking for full attention on
        // what's about to be lost, and "trust this site to stop asking" is the last
        // advice it should be carrying.
        //
        // And only on a card that offers Trust at all. A sign card never does (its own
        // offer is graduatedOffer below), a shared-identity confirm hides the button
        // (trusting the site cannot stop a question asked on every sign), and so does a
        // pure unlock (nothing to approve), so a nudge there points at nothing.
        nudgeTrust: method !== 'signEvent' && !destructive && !sharedIdentity && needApproval && (await shouldNudgeTrust(host, activePubkey)),
        // The graduated row (see graduatedCapable): null, or what to offer and how many
        // one-time approvals of this kind earned it. Never on a pure unlock.
        graduatedOffer: await graduatedOfferFor(graduatedCapable && needApproval, host, activePubkey, signKind, sharedHost),
        // The quiet shortcut, asks 2 and 3 of a kind: the row's relax path offered
        // earlier and quieter, for anyone already in a run of same-kind signs. Never on
        // the first ask of a kind (first contact stays pristine: one button, one exit),
        // never once the earned row is up (that is the loud version of the same
        // question), and the UIs hide it on batch cards (a batch is settled whole).
        // Clicking it is a 'relax' decision like any other: the window opens, this card
        // signs, and the kind's count starts over.
        relaxHint: !!(graduatedCapable && needApproval &&
          (await approveCount(host, activePubkey, signKind)) >= 1),
        // The "wrong account" escape: offer the account list on any content sign where
        // the user holds more than one account and no switcher is already on screen.
        //
        // Deliberately NOT gated on detecting that the account is "pinned" (a binding,
        // or a client-stamped author). The first cut tried that and it was wrong twice
        // over. Pin detection can only ever REMOVE a working way out, and it misses the
        // case that matters most: a client showing account A while Sidecar's active
        // account is B, with nothing pinned and nothing stamped. Sidecar cannot see the
        // client's UI, so it cannot detect that at all — only the user can, and this is
        // the control they need in order to say so.
        //
        // The cost of being generous is one muted collapsed line on prompts that did not
        // need it. The cost of being clever was no route out at all.
        //
        // isContentSign already excludes relay auth (see its definition), so there is no
        // separate !isRelayAuth term. sharedIdentity means the real switcher is already
        // showing, and two account pickers on one signing screen is worse than none.
        // No !sharedIdentity term and no account-count term: both are now implied by
        // escapeAccounts being non-empty. When the switcher already covers every other
        // account the subtraction empties this list on its own, so the escape disappears
        // without needing to reason about shared hosts separately.
        wrongAccountEscape: isContentSign && escapeAccounts.length > 0,
        allAccounts: escapeAccounts,
        // The popup window loads every theme stylesheet but has no settings access of
        // its own, so without this it renders whatever the default is — Speakeasy
        // purple over someone's Brownstone panel. Carried on the payload rather than
        // fetched in prompt.js so the window paints themed on first frame instead of
        // flashing the default.
        // THE ACCOUNT'S theme, not the global one. This window is about a specific
        // identity, and it is the surface where picking the wrong one costs
        // something — so it is the most valuable place for a per-account theme to
        // show, not an afterthought. Falls back to the global for an account that
        // has never chosen. (Duplicated rather than shared: the panel, this worker
        // and the content script are three documents with no module system between
        // them, the same reasoning as the theme lists in each.)
        // A special edition this account has put on, while it is in season, sits over
        // that (seasons.js), so the window matches the panel through the season too.
        theme: SidecarSeasons.resolve(promptSettings, activePubkey)
          || (promptSettings.themeBy && promptSettings.themeBy[activePubkey])
          || promptSettings.theme || 'speakeasy',
        // Auto-lock is off, so this unlock is the once-per-browser-session one rather
        // than an idle timeout. The UI says so — otherwise "Never" looks broken to
        // someone who set it and is then asked for a PIN the next morning.
        autoLockNever: resolveSettings(promptSettings).autoLockMinutes === 0,
        manyDeletions, // null, or { count, max }
        deletionCount, // how many things a kind 5 names, for the card's row
        destructive, // null, or { kind, type, from, to, lost, fields, message }
        suspicious, // null, or { type: 'script-injection' | 'secret-leak', secretKind? }
        secretWarning, // null, or { direction: 'encrypt', kind }; a read's comes later, once it is decrypted
        sensitiveAppData,
        level: await PERMS.getLevel(activePubkey, host),
        otherAccounts: otherAccounts && otherAccounts.length ? otherAccounts : null,
      }, originWindowId);
      if (manyDeletions && !decision.swept && !decision.reason &&
          (decision.action === 'reject' || decision.action === 'once')) {
        await settleDeletionCard(decision.action, host, activePubkey);
      }
      if (decision.action === 'reject') {
        // A rejection counts for nothing, but "Not now" then Reject still turned the
        // offer down, so recordApprovalTally starts that kind's count over.
        await recordApprovalTally(method, decision, host, activePubkey, signKind, graduatedCapable && needApproval);
        throw rejectionError(decision);
      }

      // Security-flagged cards can only be approved once (or rejected/blocked/detached):
      // never let them mint Trust, a relax window, or a standing kind grant, or count
      // toward the graduated tally. Sensitive 30078 app-data never mints a kind grant.
      if (hasSecurityWarning && decision && decision.action !== 'block' && decision.action !== 'detach') {
        decision.action = 'once';
        decision.alwaysKind = false;
        decision.grantContent = false;
        decision.uncounted = true;
      } else if (sensitiveAppData && decision && decision.alwaysKind) {
        decision.alwaysKind = false;
        decision.uncounted = true;
      }

      // Resolve a chosen switch-to account BEFORE block/trust, so those apply to
      // the account actually signing, not the one the prompt originally opened with.
      if (
        canOfferAccountSwitch &&
        decision.switchToPubkey &&
        decision.switchToPubkey !== activePubkey &&
        otherAccounts &&
        otherAccounts.some((a) => a.pubkey === decision.switchToPubkey)
      ) {
        const switchedStatus = await PERMS.getPermissionStatus(decision.switchToPubkey, host, method);
        if (switchedStatus === 'reject') throw new Error('This site is blocked in Sidecar for that account');
        activePubkey = decision.switchToPubkey;
        pickedSwitch = true;
        // A pick on a shared-identity confirm is one-shot: it names the signer for THIS
        // event and nothing more. "Confirm who's posting each time" is a promise, and
        // depositing the user on the picked account after one signature breaks it — the
        // globally active account stays where the user left it. Login cards are the
        // exception: there the pick sets the client's identity up, and sticky is the point.
        if (method === 'getPublicKey') await switchActive(activePubkey);
      }

      // "Wrong account" escape: detach this host from the account it's pinned to, make
      // the chosen account active, and REJECT this signature.
      //
      // DETACH (clear the binding), not rebind (write a new one). This is the same
      // primitive behind Settings -> Sites -> "Use <account>" (switchSiteModal in
      // sidepanel.js), so both routes leave identical state and there's one behavior to
      // reason about rather than two. Clearing means the next getPublicKey re-pairs the
      // host to whatever is active — which is why setActive below is the line that
      // actually decides who the user comes back as, not the clear.
      //
      // Deliberately not "sign this one as them": the event the client built carries the
      // pubkey the client still has cached, so signing it under another identity yields
      // one correct event and then silent reverts on the next. Rejecting means the client
      // re-asks after the user reconnects, at which point getPublicKey runs and both
      // sides agree on the identity for real.
      if (decision.action === 'detach') {
        const target = decision.detachPubkey;
        if (!target || !(await KS.hasAccount(target))) {
          throw new Error('That account is no longer available');
        }
        if ((await PERMS.getPermissionStatus(target, host, method)) === 'reject') {
          throw new Error('This site is blocked in Sidecar for that account');
        }
        await clearSiteAccount(host);
        await switchActive(target);
        // The relax window was earned by the identity we're leaving. Left standing it
        // would auto-approve the next request for the one arriving — a grant the user
        // never gave to that account.
        await RELAX.revokeForHost(host);
        syncRelaxBadge();
        const tgt = st.accounts.find((a) => a.pubkey === target);
        throw new Error(
          'Detached ' + host + '. Switch to ' + ((tgt && tgt.name) || 'that account') +
          ' there or sign in with it — the site is still using the old identity.'
        );
      }

      if (decision.action === 'block') {
        await clearApproveCount(host, activePubkey);
        await PERMS.setLevel(activePubkey, host, 'blocked');
        await forgetSecretReleases(host, activePubkey);
        throw new Error('This site is now blocked');
      }
      if (decision.action === 'trust') {
        await clearApproveCount(host, activePubkey);
        await PERMS.setLevel(activePubkey, host, 'trusted');
      }
      // The standing per-kind grant (#482): the graduated row's "Always sign"
      // turned this one approval into a grant for (host, account, kind[, d]).
      // Validated against the same eligibility the row was offered under — a decision
      // surface cannot mint a grant for a kind no card may offer it on (and
      // 'trust' supersedes it: a broader tier was chosen, so the flag is only
      // honored on 'once'). Granted for the account that actually signs, which
      // is why this sits after the switcher resolution above.
      if (kindGrantWanted(decision) && kindGrantEligible && !destructive && !sharedHost) {
        await KINDS.grant(host, activePubkey, signKind, signDTag);
        // The burst queued behind this card is the exact nuisance the grant
        // exists for: settle the matching entries now instead of walking the
        // person through one prompt per sibling. Same shape as driveOnce()'s
        // relax re-collapse — settlePrompt('once') lets each entry proceed
        // through its own handleNostrRpc (unlock, logging, baseline), and the
        // settled guard makes an already-decided entry a no-op. The queue was
        // just emptied from under a possibly-visible card, so re-drive the
        // surface (next head, or close a stale popup) and ping the panel.
        // `uncounted`: a swept sibling is this one approval, not another toward the tally.
        const swept = KINDS.matchTargets(queue, host, activePubkey, signKind, signDTag);
        for (const id of swept) settlePrompt(id, 'once', { uncounted: true });
        if (swept.length) { driveDisplay(); broadcastQueue(); }
      }
      // Tally the one-time approvals so the card can eventually offer to stop asking.
      await recordApprovalTally(method, decision, host, activePubkey, signKind, graduatedCapable && needApproval);
      // 'relax' → open a timed auto-approve window for this (host, account), then
      // proceed like 'once'. The risk acceptance happened in the prompt UI.
      if (decision.action === 'relax') {
        // ONE SIGNING ACCOUNT AT A TIME, by default: opening a window for this account
        // ends any other account's, on every site.
        if (!(await relaxPerAccount())) await RELAX.revokeOtherAccounts(activePubkey);
        await RELAX.grant(host, activePubkey, decision.relaxMs || RELAX.DEFAULT_MS);
        relaxJustGrantedFor = activePubkey;
        syncRelaxBadge();
        // The moment-cue: the bar and the badge carry the state, but a window that
        // starts while the eyes are on the client is easy to miss. Say it out loud,
        // the same way a payment in flight announces itself.
        const accts = ((await KS.getState()) || {}).accounts || [];
        const who = accts.find((x) => x.pubkey === activePubkey);
        chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event: 'relaxStarted',
          host, name: (who && who.name) || '' }).catch(() => {});
      }
      // 'once' | 'trust' | 'relax' → proceed (after a successful unlock, if one was needed)
    }

    let result;
    if (method === 'getRelays') {
      result = await relaysForAccount(activePubkey);
    } else {
      const privBytes = needsKey ? await KS.getPrivkey(activePubkey) : null;
      result = await SIGNER.perform(method, params, privBytes, activePubkey);
    }
    // Post-decrypt secret gate: inspect the decrypted plaintext BEFORE returning it
    // to the page. If it contains a wallet connection, remote signer, or private key,
    // require explicit user acknowledgement (overriding Trusted, decrypt coalescing,
    // and relax) without ever displaying the raw secret on the card. Asked once per
    // secret, site and account (see SECRET_RELEASE_KEY), and for an account's own wallet
    // once per site, on a calm card (walletHere).
    if (DECRYPT_METHODS.has(method) && typeof result === 'string') {
      const decryptedSecret = POLICY.findEmbeddedSecret(result);
      // YOUR OWN WALLET GETS A CALM CARD, ONCE PER SITE.
      // A wallet app keeps its connection, or a backup of it on the relays, encrypted to the
      // account, and restoring it is what logging in there is for. The read is usually
      // expected, so the card only asks whether it was: one card covers every wallet the site
      // reads (a login checks several backups), and an Allow covers the site from then on.
      // It is still a card, past Trusted and Auto-sign, because a compromised client that
      // never used your wallet reads it the same way. A page can still be signed in from
      // another signer, or from before the site was forgotten, so its first request here is
      // this read: the card just allowed for it, or Trust, counts as a login does, by the rule
      // that records the site below (mayAuthorize).
      // WHOSE KEY IT IS DECIDES THE COLOR. Red is for the key to one of the accounts saved here:
      // whoever reads that has the account. Every other secret (a wallet connection or signer link
      // in a message, a key that is not yours) turns up in ordinary use, as an app opens the
      // messages of the account that signed in, so it gets a calm card, asked once for that text.
      // It is still a card, past Trusted and Auto-sign: a compromised client asks the same way.
      const holder = decryptedSecret
        ? POLICY.whosePrivateKey(result, (nsec) => {
          const key = self.NostrTools.nip19.decode(nsec);
          return key.type === 'nsec' ? self.NostrTools.getPublicKey(key.data) : '';
        }, ((await KS.getState()).accounts || []).map((a) => a.pubkey))
        : { own: '', whose: '' };
      const walletHere = !!decryptedSecret && !holder.own && decryptedSecret.kind === 'wallet' &&
        isSelfPeer && (hostAuthorized || needApproval || status === 'allow');
      // YOUR OWN RECOVERY PHRASE GETS A CALM CARD TOO, in its own words: an app that made you a
      // wallet reads it each time it opens that wallet. The Allow covers that phrase alone and
      // never the next one, because a phrase that got out cannot be revoked.
      const seedHere = !!decryptedSecret && !holder.own && decryptedSecret.kind === 'seed' &&
        isSelfPeer && (hostAuthorized || needApproval || status === 'allow');
      const ownFp = decryptedSecret ? await secretFingerprint(host, activePubkey, result) : '';
      const releaseFp = walletHere ? SECRET_RELEASE_WALLET : ownFp;
      // This very text, held before, or covered by the Allow for the account's wallets.
      const released = !!decryptedSecret &&
        ((await hasSecretRelease(host, activePubkey, ownFp)) || (walletHere && (await hasSecretRelease(host, activePubkey, releaseFp))));
      const releaseKey = host + '|' + activePubkey + '|' + releaseFp;
      // A read of the same secret already on a card waits on that card's answer.
      let asking = decryptedSecret && !released ? secretReleasesAsking.get(releaseKey) : null;
      if (decryptedSecret && !released && !asking && !(await hasSecretRelease(host, activePubkey, releaseFp))) {
        // Looked again after the await: another read may have put the card up meanwhile.
        asking = secretReleasesAsking.get(releaseKey);
        if (!asking) {
          // Set before anything awaits, so a read arriving meanwhile finds this card. The
          // answer is acted on inside, before the card is let go, so a read arriving just
          // after an Allow finds the secret already remembered.
          asking = (async () => {
            const releaseSettings = (await sget('sidecar_settings')).sidecar_settings || {};
            const releaseSt = await KS.getState();
            const releaseAcct = releaseSt.accounts.find((a) => a.pubkey === activePubkey);
            let releasePeerNpub = null;
            if (params && params.pubkey) {
              try { releasePeerNpub = self.NostrTools.nip19.npubEncode(params.pubkey); } catch (_) {}
            }
            const decision = await openPrompt({
              host,
              hiddenTabId: origin && origin.inView === false && origin.tabId != null ? origin.tabId : null,
              method,
              // Never pass decrypted plaintext or ciphertext secret material to the card.
              params: params && params.pubkey ? { pubkey: params.pubkey } : {},
              peerNpub: releasePeerNpub,
              activePubkey,
              npub: self.NostrTools.nip19.npubEncode(activePubkey),
              accountName: (releaseAcct && releaseAcct.name) || '',
              accountPicture: (releaseAcct && releaseAcct.picture) || '',
              needUnlock: false,
              needApproval: true,
              sharedIdentity: false,
              relaxEligible: false,
              canKindGrant: false,
              kindDTag: null,
              sharedCount: 0,
              nudgeTrust: false,
              graduatedOffer: null,
              relaxHint: false,
              wrongAccountEscape: false,
              allAccounts: [],
              theme: SidecarSeasons.resolve(releaseSettings, activePubkey)
                || (releaseSettings.themeBy && releaseSettings.themeBy[activePubkey])
                || releaseSettings.theme || 'speakeasy',
              autoLockNever: resolveSettings(releaseSettings).autoLockMinutes === 0,
              destructive: null,
              suspicious: null,
              secretWarning: holder.own
                ? { direction: 'decrypt', kind: 'private-key', name: accountLabel(releaseSt.accounts, holder.own) }
                : walletHere ? { direction: 'read-wallet', kind: 'wallet' }
                  : seedHere ? { direction: 'read-seed', kind: 'seed' }
                    : { direction: 'read-secret', kind: decryptedSecret.kind, whose: decryptedSecret.kind === 'private-key' ? holder.whose : '' },
              level: await PERMS.getLevel(activePubkey, host),
              otherAccounts: null,
            }, originWindowId);
            if (decision.action === 'block') {
              await clearApproveCount(host, activePubkey);
              await PERMS.setLevel(activePubkey, host, 'blocked');
              await forgetSecretReleases(host, activePubkey);
            } else if (decision.action === 'once') {
              await rememberSecretRelease(host, activePubkey, releaseFp);
            }
            return decision;
          })();
          secretReleasesAsking.set(releaseKey, asking);
          const settle = () => { if (secretReleasesAsking.get(releaseKey) === asking) secretReleasesAsking.delete(releaseKey); };
          asking.then(settle, settle);
        }
      }
      if (asking) {
        const releaseDecision = await asking;
        if (releaseDecision.action === 'block') throw new Error('This site is now blocked');
        if (releaseDecision.action !== 'once') throw rejectionError(releaseDecision);
      }
    }
    // A secret the site just encrypted is one it already holds: reading it back later is
    // not asked about (see SECRET_RELEASE_KEY). That is this text alone: a trusted site
    // encrypts without a card, so it must not earn a read of anything it did not supply.
    const sealedSecretKind = SEAL_METHODS.has(method) && typeof result === 'string' && params &&
      typeof params.plaintext === 'string' ? POLICY.findEmbeddedSecret(params.plaintext) : null;
    if (sealedSecretKind) {
      try {
        await rememberSecretRelease(host, activePubkey, await secretFingerprint(host, activePubkey, params.plaintext));
      } catch (_) {}
    }
    // An app that encrypts something is usually about to ask us to sign the event
    // carrying it, a second later, and that second approval could only ever show the
    // ciphertext. Remember what we just sealed so the sign card can say what is inside.
    // See rememberSealed for why this is safe and why it forgets quickly.
    if (SEAL_METHODS.has(method) && typeof result === 'string') {
      const finalPeer = params && typeof params.pubkey === 'string'
        ? POLICY.normalizePubkeyHex(params.pubkey.trim())
        : '';
      rememberSealed(host, activePubkey, result, params && params.plaintext, !!finalPeer && finalPeer === activePubkey);
    }

    // The user approved this replaceable overwrite, so it becomes the new baseline —
    // otherwise a deliberate list cut would keep re-warning against the old size on
    // every subsequent edit. Recorded from the SIGNED event so created_at is the one
    // that actually went out. Best-effort: a bookkeeping failure must not fail a sign
    // that already succeeded.
    if (method === 'signEvent' && !isRelayAuth && result && BASELINE.isTracked(result.kind)) {
      try { await BASELINE.record(activePubkey, result, result.created_at || 0); } catch (_) {}
    }

    // A relay list signed in a client is the account's list from now on, so the next
    // getRelays() reports it. Recorded on signing, like the baseline above: the client
    // publishes it, and a list signed and then never sent is rare and self-correcting,
    // since the panel's next lookup overwrites this with what the relays hold.
    if (method === 'signEvent' && result && result.kind === 10002) await rememberSignedRelayList(result);

    // A zap request the user just authorized. Remember it so the payment that follows
    // can be recognized as that zap (see zap-requests.js). Best-effort, same as above.
    if (method === 'signEvent' && !isRelayAuth && result && result.kind === 9734) {
      try { await ZAPREQ.record(host, activePubkey, result); } catch (_) {}
    }

    // Pin this host to the account it just successfully used. Only an explicit
    // identity choice may MOVE an existing binding: a login (getPublicKey) or a
    // template that named its author (authorSwitched). A session-shaped request
    // that resolved against the old binding but completed after a re-login
    // (a pending approval, an in-flight batch of DM decrypts) must not write
    // the old account back over the new one. Following an honored author keeps
    // the site's implicit requests (nip04/nip44) on the identity the client
    // last exercised.
    // A confirmed default (no pick) may move the binding too. A picked account may
    // not: the pick is one-shot, and the binding stays with the identity the user
    // came in with.
    const mayAuthorize = method === 'getPublicKey' || needApproval || status === 'allow' || hostAuthorized;
    if (mayAuthorize) {
      if (method === 'getPublicKey' || authorSwitched || (sharedIdentity && !pickedSwitch) ||
          !(await getSiteAccount(host))) {
        // A re-login or a post as another account moves the binding, and ends the
        // site's 30-minute windows unless Settings keeps a timer for each account (see
        // SIDECAR_SET_ACTIVE). Not the window this very request just opened for the
        // account arriving: that one is the window the user just asked for.
        const prevBound = await getSiteAccount(host);
        await setSiteAccount(host, activePubkey);
        if (prevBound && prevBound !== activePubkey && relaxJustGrantedFor !== activePubkey &&
            !(await relaxPerAccount())) {
          await RELAX.revokeForHost(host); syncRelaxBadge();
        }
      }
      // Record every account that acts on a host, so a second one makes it "shared".
      await addAuthorizedAccount(host, activePubkey);
    }

    // The user just explicitly confirmed a low-stakes app-data sign — coalesce the
    // rest of the serial burst (same host/account/kind) for a short window so a
    // client's on-load sync doesn't fire a modal per subkey. Only on an explicit
    // confirm (needApproval), never extended by the coalesced signs themselves,
    // so exposure stays bounded.
    if (isContentSign && !sensitiveAppData && !hasSecurityWarning && signKind != null && COALESCE_KINDS.has(signKind) && needApproval && !coalesced) {
      grantContent(host, activePubkey, signKind);
    }

    // The event id, so an entry can be VERIFIED rather than merely believed.
    //
    // The log recorded that something was signed — host, kind, time — and never what.
    // "Trust them, but verify the last hundred" was exactly the thing it could not
    // support. The id is 32 bytes, it is the only field that makes an entry checkable
    // against a relay, and it carries no content, so it needs none of the decisions
    // that storing the event itself would (see #280).
    //
    // Only present for signEvent; getPublicKey and the encrypt/decrypt methods produce
    // no event and no id.
    logActivity({
      ts: Date.now(), host, method, kind: signKind, pubkey: activePubkey,
      id: result && typeof result.id === 'string' ? result.id : undefined,
    });

    sendResponse({ ok: true, result });
  } catch (e) {
    // `destructive` rides along when the wipe check refused an owner sign, so the
    // panel can name what would be lost instead of relaying a bare sentence and
    // asking the user to take it on faith.
    sendResponse({ ok: false, error: e.message, destructive: e.destructive || undefined });
  }
}

// ============================================================================
// Page WebLN handling (window.webln.*) — backed by the account's NWC wallet
// ============================================================================
// The NWC client runs here in the SW (it only needs NostrTools + WebSocket), so
// WebLN works whether or not the side panel is open.
// ---- scanned key: one-shot hand-off from the QR window ----
//
// MV3 side panels can't surface the camera permission prompt (no address bar to
// anchor it to), so the scan runs in its own popup window and hands the key back
// through here. Parked rather than broadcast: runtime.sendMessage with no target
// reaches every extension context, and an nsec shouldn't depend on ours being the
// only listener.
//
// Module-level and never persisted on purpose — writing it to storage would leave
// a key recoverable from disk or surviving a crash, which is the whole thing we're
// avoiding. Single-use (claim clears it), cleared on lock, and TTL-checked at claim
// time. An unclaimed scan (window closed, user walked away) does sit in SW memory
// until the worker is evicted — no timer runs while idle — which is the accepted
// trade for not keeping an alarm alive for a 90-second hand-off.
const QR_SECRET_TTL_MS = 90000;
let qrSecret = null; // { value, at } | null
let qrScan = null; // { value, at } | null — a scanned receive QR (an address or bitcoin: URI), same one-parking rule
let swNwc = null; // { client, pubkey }
async function getSwNwc(pubkey) {
  if (swNwc && swNwc.pubkey === pubkey) return swNwc.client;
  if (swNwc) { try { swNwc.client.close(); } catch (_) {} swNwc = null; swNwcMethods = null; }
  const connection = await KS.getNwc(pubkey); // requires unlocked
  if (!connection) return null;
  // Controls for the "is it this relay, or is it the browser?" check when a wallet
  // request times out. Deliberately the user's OWN configured relays: they are already
  // contacted routinely, so probing them tells no new host anything.
  try {
    if (NWC.setControlRelays) NWC.setControlRelays(Object.keys(await getConfiguredRelays()));
  } catch (_) {}
  swNwc = { client: NWC.makeClient(connection), pubkey };
  swNwcMethods = null; // a new client is a new connection; re-ask what it supports
  return swNwc.client;
}
function closeSwNwc() {
  if (swNwc) { try { swNwc.client.close(); } catch (_) {} swNwc = null; }
  swNwcMethods = null;
}

// What the connected wallet says it can do — the NIP-47 `methods` list from get_info.
//
// Nothing used to read this: getInfo reported a hardcoded four to every page regardless
// of the wallet behind it. That is fine while Sidecar implements everything it advertises,
// and wrong for pay_keysend, which plenty of wallets do not have. A page that is told
// keysend works takes its keysend branch and fails at payment time instead of falling back
// to an invoice — which is the shape of the bug this whole feature came from.
//
// Cached per client because it is a relay round trip and the answer does not change for a
// connection; dropped whenever the client is (closeSwNwc), so a reconnect re-asks. A
// wallet that answers nothing usable caches [] and is treated as "unknown", never as "no".
let swNwcMethods = null; // string[] | null
async function getWalletMethods(pubkey) {
  if (swNwcMethods) return swNwcMethods;
  const c = await getSwNwc(pubkey);
  if (!c) return [];
  let list = [];
  try {
    const info = (await c.getInfo()) || {};
    list = parseNwcMethods(info.methods);
  } catch (_) { /* leave it unknown rather than caching a failure as a denial */ }
  swNwcMethods = list;
  return list;
}

// NIP-47 says get_info returns `methods` as an array, and it usually is — but Alby's own
// info endpoint hands back one comma-separated string, and a wallet is free to do the
// same over the wire. Reading only the array shape would treat every such wallet as having
// no methods at all, which (given walletHasKeysend below) is the difference between
// offering keysend and refusing it on a wallet that supports it perfectly well.
function parseNwcMethods(methods) {
  if (Array.isArray(methods)) return methods.map((m) => String(m).trim().toLowerCase()).filter(Boolean);
  if (typeof methods === 'string') return methods.split(/[\s,]+/).map((m) => m.trim().toLowerCase()).filter(Boolean);
  return [];
}

// Does the wallet advertise pay_keysend?
//
// UNKNOWN IS NOT NO. An empty list means the wallet told us nothing usable — it answered
// in a shape we do not read, or get_info failed — and refusing on that basis would block
// keysend on a wallet that supports it. This gate exists to save someone from approving a
// payment that cannot succeed, not to be the authority on what a wallet can do; when there
// is no evidence either way the wallet answers for itself, which it does cleanly with a
// walletDenied NOT_IMPLEMENTED.
async function walletHasKeysend(pubkey) {
  const m = await getWalletMethods(pubkey);
  if (!m.length) return true; // no evidence — let the wallet speak
  return m.includes('pay_keysend');
}

const msatToSat = (m) => Math.floor((m || 0) / 1000);

// Parse the sat amount out of a BOLT11 invoice's human-readable part, without a
// full decoder. Returns null for amountless invoices (caller must then prompt).
function invoiceSats(bolt11) {
  if (!bolt11) return null;
  // The amount is everything between the network and the LAST '1', which separates the
  // prefix from the data (bech32 data never contains a '1'). Reading digits from the start
  // without that anchor took the separator as a digit and the data's first letter (almost
  // always 'p', the timestamp) as the unit: a 1 BTC invoice, "lnbc11p…", read as 11
  // pico-bitcoin, 0 sats, and an invoice with no amount, "lnbc1p…", read as 0 rather than
  // unknown. Same reading as msatsFromBolt11 in sidepanel.js.
  const s = String(bolt11).replace(/^lightning:/i, '').trim().toLowerCase();
  const sep = s.lastIndexOf('1');
  if (sep < 1) return null;
  const m = /^ln(?:bc|tb|bcrt)(\d+)([munp]?)$/.exec(s.slice(0, sep));
  if (!m) return null; // no digits: an invoice with no amount, or not an invoice
  const digits = m[1];
  const mult = m[2];
  // BOLT11 amount is in BTC * multiplier; convert to sats (1 BTC = 1e8 sats).
  const FACTOR = { m: 1e5, u: 1e2, n: 1e-1, p: 1e-4, '': 1e8 };
  return Math.round(Number(digits) * FACTOR[mult]);
}

// ---- WebLN read consent ----
// Balance, node info, and invoice creation used to run with NO consent moment
// whenever the keystore was unlocked: the old gate only checked unlock, so any
// page — including one never approved at any tier — could silently read the
// wallet balance, and the first call bound the host to the account, so no prompt
// could ever appear later either. Reads now ask once per (host, account) and the
// approval is remembered for the rest of the session. Session storage (not a
// Map, not local): survives SW eviction, dies with the browser, and lockKeystore
// clears it — an unlock is not consent to spend the whole session's reads.
// Trusted sites stay silent, matching how the tier treats every other method.
const WEBLN_READ_GRANT_KEY = 'sidecar_webln_read_grants';
async function hasWeblnReadGrant(host, pubkey) {
  const m = (await sgetSession(WEBLN_READ_GRANT_KEY))[WEBLN_READ_GRANT_KEY] || {};
  return !!m[host + '|' + pubkey];
}
async function grantWeblnRead(host, pubkey) {
  const m = (await sgetSession(WEBLN_READ_GRANT_KEY))[WEBLN_READ_GRANT_KEY] || {};
  m[host + '|' + pubkey] = 1;
  await ssetSession({ [WEBLN_READ_GRANT_KEY]: m });
}
async function revokeWeblnRead(host, pubkey) {
  const m = (await sgetSession(WEBLN_READ_GRANT_KEY))[WEBLN_READ_GRANT_KEY] || {};
  delete m[host + '|' + pubkey];
  await ssetSession({ [WEBLN_READ_GRANT_KEY]: m });
}
function hiddenTabIdFrom(origin) {
  return origin && origin.inView === false && origin.tabId != null ? origin.tabId : null;
}
async function weblnReadGate(host, method, pubkey, originWindowId, origin) {
  if ((await PERMS.getLevel(pubkey, host)) === 'trusted') return;
  if (await hasWeblnReadGrant(host, pubkey)) return;
  const st = await KS.getState();
  const acct = st.accounts.find((a) => a.pubkey === pubkey);
  const decision = await openPrompt({
    scope: 'webln',
    host,
    hiddenTabId: hiddenTabIdFrom(origin),
    method: 'webln.' + method,
    npub: self.NostrTools.nip19.npubEncode(pubkey),
    accountName: (acct && acct.name) || '',
    accountPicture: (acct && acct.picture) || '',
    needUnlock: KS.isLocked(),
    needApproval: true,
  }, originWindowId);
  if (decision.action === 'reject') throw rejectionError(decision);
  if (decision.action === 'trust') await PERMS.setLevel(pubkey, host, 'trusted');
  if (KS.isLocked()) throw new Error('Keystore is locked');
  await grantWeblnRead(host, pubkey);
}

async function handleWeblnRpc(method, params, host, sendResponse, originWindowId, origin) {
  try {
    if (!host) throw new Error('Missing host');
    await KS.ensureLoaded();
    if (!(await KS.isInitialized())) throw new Error('Sidecar has no accounts set up yet');
    const pubkey = await resolveSiteAccount(host);
    if (!pubkey) throw new Error('No active Sidecar account');

    // A site blocked for signing is blocked for payments too.
    if ((await PERMS.getLevel(pubkey, host)) === 'blocked') throw new Error('This site is blocked in Sidecar');

    if (await isInvoicesDisabled(host)) {
      if (method === 'isEnabled') {
        sendResponse({ ok: true, result: { enabled: false } });
        return;
      }
      throw new Error('Invoices are disabled for this site in Sidecar');
    }

    const hasWallet = await KS.hasNwc(pubkey);

    // isEnabled reports whether this host already has an active WebLN budget or
    // session read grant, without disclosing wallet presence to ungranted pages.
    // Pages that explicitly call webln.enable() still set their in-page enabled
    // flag in nostr-provider.js when enable() succeeds.
    if (method === 'isEnabled') {
      let enabled = false;
      if (hasWallet) {
        const budget = await BUDGETS.getBudget(pubkey, host);
        enabled = (await hasWeblnReadGrant(host, pubkey)) || !!(budget && budget.budgetSats > 0);
      }
      sendResponse({ ok: true, result: { enabled } });
      return;
    }
    if (!hasWallet) throw new Error('No wallet connected in Sidecar');
    if (method === 'enable') {
      sendResponse({ ok: true, result: { enabled: true } });
      return;
    }

    let result;
    if (method === 'getInfo') {
      await weblnReadGate(host, method, pubkey, originWindowId, origin);
      const c = await getSwNwc(pubkey);
      const info = (await c.getInfo()) || {};
      // Prime the capability cache off the round trip we just paid for.
      swNwcMethods = parseNwcMethods(info.methods);
      // Report the four Sidecar implements unconditionally, and ADD keysend only when the
      // wallet actually has pay_keysend.
      //
      // Deliberately a union rather than a translation of the wallet's list. Sidecar
      // provides these four whatever an NWC connection happens to be scoped to, and clients
      // (Bitcoin Connect, the Alby SDK) branch on this array to decide which UI to show —
      // so deriving it wholesale would hide working receive flows on a connection scoped to
      // pay_invoice. Only keysend needs the honesty, because it is the one method Sidecar
      // cannot provide on its own.
      const methods = ['getInfo', 'makeInvoice', 'sendPayment', 'getBalance'];
      if ((swNwcMethods || []).includes('pay_keysend')) methods.push('keysend');
      result = {
        node: { alias: info.alias || 'Sidecar wallet', pubkey: info.pubkey || '', color: info.color || '' },
        methods,
        supports: ['lightning'],
      };
    } else if (method === 'getBalance') {
      await weblnReadGate(host, method, pubkey, originWindowId, origin);
      const c = await getSwNwc(pubkey);
      const b = await c.getBalance();
      result = { balance: msatToSat(b && b.balance), currency: 'sats' };
    } else if (method === 'makeInvoice') {
      await weblnReadGate(host, method, pubkey, originWindowId, origin);
      const c = await getSwNwc(pubkey);
      const sats = parseInt(params && params.amount, 10);
      if (!sats || sats < 1) throw new Error('A positive amount is required to make an invoice');
      const res = await c.makeInvoice(sats * 1000, (params && params.memo) || '');
      const invoice = res && (res.invoice || res.payment_request || res.bolt11);
      if (!invoice) throw new Error('Wallet returned no invoice');
      result = { paymentRequest: invoice };
    } else if (method === 'sendPayment') {
      result = await weblnSendPayment(params, host, pubkey, originWindowId, origin);
    } else if (method === 'keysend') {
      result = await weblnKeysend(params, host, pubkey, originWindowId, origin);
    } else {
      throw new Error('Sidecar does not support webln.' + method);
    }

    // Answer the page FIRST, then do bookkeeping. setSiteAccount is a storage read
    // plus a write, and it used to sit between a completed payment and the reply —
    // so if MV3 recycled the worker in that gap the sats had already moved, the
    // Activity log already had it, and the page's webln.sendPayment promise was left
    // hanging forever. That's issue #138: a stuck Bitcoin Connect modal on a payment
    // that demonstrably succeeded (valid preimage, balance decremented).
    sendResponse({ ok: true, result });
    // Fire-and-forget: the binding is useful but must never be able to cost the page
    // its answer. A failure here is invisible and self-heals on the next request.
    // Not for a payment, which does its own pairing: only it knows what was picked on the card.
    if (method !== 'sendPayment') pairSiteIfUnpaired(host, pubkey).catch(() => {});
  } catch (e) {
    sendResponse({ ok: false, error: e.message });
  }
}

// ---- keysend (window.webln.keysend) ----
//
// A spontaneous payment: no invoice, just a node pubkey, an amount, and optional TLV
// records riding along in the onion. Podcasting 2.0 boosts are built on it — the value
// split names node pubkeys and the boostagram travels in record 7629169 (blip-0010).

// The boostagram record: a JSON blob with the podcast, episode and the listener's message.
const TLV_BOOSTAGRAM = 7629169;
// The keysend preimage record. A PAGE MUST NEVER SET THIS.
//
// Keysend works by the sender putting the preimage in the onion, so whoever writes this
// record chooses the payment hash. Sidecar generates its own (see keysendPreimage) and
// depends on knowing sha256(preimage) to confirm the payment afterwards — a page that
// could set it would both break that confirmation and choose the hash of a spend it asked
// someone else to pay for. Rejected outright rather than overwritten, so a page that tries
// gets an error instead of a silently different payment.
const TLV_KEYSEND_PREIMAGE = 5482373484;
// Custom TLV types live above 65535; LND rejects anything lower outright.
const TLV_MIN_TYPE = 65536;
const TLV_MAX_RECORDS = 16;
// Bounds on absurdity, NOT on what the network will carry.
//
// These started at 512 and 900 bytes, reasoning from the ~1300-byte onion payload — and
// refused real boosts on the first live test. A boostagram is not a message; it is a
// blip-0010 record carrying the show, the episode, three GUIDs, a boost link, the app
// name, the sender and a signature, and a realistic one runs past 900 bytes with a
// fourteen-character message in it. Sidecar refusing that did not protect anyone: the site
// caught the error and fell back to LNURL, so the boost went out with no keysend and no
// boostagram, which is the outcome this feature exists to prevent.
//
// The wallet is the authority on what fits in the onion, the same way it is the authority
// on whether a payment settled. These numbers only stop a page pushing megabytes into a
// spend path; anything a real client sends is far below them, and anything above is the
// wallet's to refuse.
const TLV_MAX_VALUE_BYTES = 8192;
const TLV_MAX_TOTAL_BYTES = 16384;
// THE MOST SIDECAR PAYS AT ONCE, for a keysend as for an invoice: the same 99,999,999 as
// SidecarNWC.MAX_PAY_SATS (nwc-client.js), written out so the keysend tests can lift it;
// test/payment-limit.test.js holds the two together. Over it, the page is told no and the
// person is shown a card saying Sidecar can't pay it (refusePayment).
const KEYSEND_MAX_SATS = 99999999;

const toHex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');

// What the page is told when it asks for a payment Sidecar won't make: more than it pays, or
// an invoice that states no amount, which Sidecar has no way to agree to. English, as every
// error a page reads is: apps match on them.
const OVER_LIMIT_MESSAGE = "Sidecar can't pay more than 99,999,999 sats at once";
const NO_AMOUNT_MESSAGE = "Sidecar can't pay an invoice with no amount";
// The card that says so, where a payment card would have opened. Not awaited: the page has
// its answer already, and the card only tells the person why nothing was paid. It carries no
// amount and no account, and its one button, Close, settles nothing but itself.
// `reason`: 'over-limit' or 'no-amount', which picks the sentence the card shows.
function refusePayment(host, method, originWindowId, reason, origin) {
  openPrompt({
    scope: 'webln',
    host,
    hiddenTabId: hiddenTabIdFrom(origin),
    method,
    refused: reason || 'over-limit',
    maxSats: KEYSEND_MAX_SATS,
    needUnlock: false,
    needApproval: true,
  }, originWindowId)
    .catch(() => {});
}

// Validate what the page sent and translate it to NIP-47 shape. Throws with a message the
// page will see. Runs BEFORE the payment lock and before any prompt: bad input should
// never take the lock, wake the heartbeat, or put a card in front of the user.
//
// Nothing upstream of here checks any of this. content.js only routes by scope and the
// message router only re-derives the host, so `params` arrives exactly as the page wrote
// it — including the amount that the budget check is about to trust.
function normalizeKeysend(params) {
  const p = params || {};

  const destination = String(p.destination == null ? '' : p.destination).trim();
  // 33-byte compressed secp256k1 point. A site that confuses a nostr key for a node key
  // sends 64 characters; catch that here rather than letting the wallet puzzle over it.
  if (!/^0[23][0-9a-f]{64}$/i.test(destination)) {
    throw new Error('keysend needs a 66-character node public key as `destination`');
  }

  // Number(), not parseInt(): WebLN allows a stringified integer, and parseInt('0.5') is 0
  // while parseInt('1e6') is 1 — both of which would spend a different amount than the page
  // asked for, in the direction of "silently wrong" rather than "rejected".
  const sats = Number(p.amount);
  if (!Number.isFinite(sats) || !Number.isInteger(sats) || sats < 1) {
    throw new Error('keysend needs a whole number of sats, at least 1');
  }
  if (sats > KEYSEND_MAX_SATS) {
    const e = new Error(OVER_LIMIT_MESSAGE);
    e.overLimit = true;
    throw e;
  }

  const records = [];
  let total = 0;
  const custom = p.customRecords;
  if (custom != null) {
    if (typeof custom !== 'object' || Array.isArray(custom)) {
      throw new Error('customRecords must be an object of TLV records');
    }
    for (const key of Object.keys(custom)) {
      if (!Object.prototype.hasOwnProperty.call(custom, key)) continue;
      const type = Number(key);
      if (!Number.isSafeInteger(type) || type < TLV_MIN_TYPE) {
        throw new Error('customRecords keys must be TLV types of ' + TLV_MIN_TYPE + ' or above');
      }
      if (type === TLV_KEYSEND_PREIMAGE) {
        throw new Error('customRecords may not set the keysend preimage record');
      }
      const value = custom[key];
      if (typeof value !== 'string') throw new Error('customRecords values must be strings');
      const bytes = new TextEncoder().encode(value);
      if (bytes.length > TLV_MAX_VALUE_BYTES) {
        throw new Error(
          'customRecords value for ' + type + ' is ' + bytes.length +
            ' bytes; the limit is ' + TLV_MAX_VALUE_BYTES
        );
      }
      total += bytes.length;
      // WebLN hands these over as the text they are; NIP-47 wants the bytes as hex. Getting
      // this wrong does not fail the payment — it delivers a boostagram nobody can read.
      records.push({ type, value: toHex(bytes) });
      if (records.length > TLV_MAX_RECORDS) throw new Error('Too many customRecords');
    }
  }
  if (total > TLV_MAX_TOTAL_BYTES) {
    throw new Error(
      'customRecords total ' + total + ' bytes; the limit is ' + TLV_MAX_TOTAL_BYTES
    );
  }

  return { destination, sats, records };
}

// Pull the human-readable bits out of the boostagram so the approval card can say what is
// being paid for instead of showing 66 characters of hex.
//
// Everything here is written by the page and verified by nobody: it is a caption, never a
// claim Sidecar is making. Parsed defensively — it may not be JSON, may be an array, may
// have any field missing or of the wrong type — because a malformed boostagram must cost
// a card its detail, not its ability to render.
function boostagramFrom(records) {
  try {
    const rec = (records || []).find((r) => r.type === TLV_BOOSTAGRAM);
    if (!rec) return null;
    const bytes = new Uint8Array((rec.value.match(/../g) || []).map((h) => parseInt(h, 16)));
    const obj = JSON.parse(new TextDecoder().decode(bytes));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
    const out = {
      podcast: str(obj.podcast),
      episode: str(obj.episode),
      message: str(obj.message),
      senderName: str(obj.sender_name),
      // blip-0010's action: 'boost', 'stream', 'lsat', 'auto'. Worth keeping because a
      // stream tick and a boost look identical otherwise, and they should not be recorded
      // the same way — see the pay-meta note in payKeysendLocked.
      action: str(obj.action).toLowerCase(),
    };
    return out.podcast || out.episode || out.message || out.senderName ? out : null;
  } catch (_) {
    return null;
  }
}

// A preimage of our own, so the payment can be confirmed afterwards.
//
// Keysend needs a sender-generated preimage regardless, and NIP-47 lets the caller supply
// it. Supplying ours is what buys the safety net: payment_hash is sha256(preimage), so we
// know it BEFORE the request goes out and the existing lookup_invoice watcher works on a
// payment that has no invoice at all. Let the wallet generate one instead and there is
// nothing to poll — silence would be indistinguishable from failure, which is exactly the
// mistake the rejection contract in nwc-client.js exists to prevent.
//
// Not every backend honours a supplied preimage (LDK- and Phoenix-based ones may not).
// Where it is ignored the lookup simply never matches and the payment falls back to being
// a single point of failure — the same place pay_invoice was before #138, and still never
// a false "failed".
async function keysendPreimage() {
  const bytes = CRYPTO.randomBytes(32);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return { preimage: toHex(bytes), paymentHash: toHex(hash) };
}

async function weblnSendPayment(params, host, pubkey, originWindowId, origin) {
  const invoice = (params && (params.paymentRequest || params.invoice)) || '';
  return payInvoiceCore(invoice, host, pubkey, params && params.memo, originWindowId, false, { origin });
}

// Minimal BOLT11 tagged-field reader — bech32, no deps.
const BECH32_CHARS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
// Read one BOLT11 tagged field as raw bytes; null when absent or malformed.
function bolt11Field(invoice, wantTag) {
  try {
    const s = String(invoice).toLowerCase();
    const sep = s.lastIndexOf('1');
    if (sep < 1) return null;
    const words = [];
    for (const c of s.slice(sep + 1)) {
      const v = BECH32_CHARS.indexOf(c);
      if (v < 0) return null;
      words.push(v);
    }
    const body = words.slice(0, words.length - 6); // drop checksum
    const end = body.length - 104; // signature occupies the final 104 words
    let i = 7; // skip the 35-bit timestamp
    while (i + 3 <= end) {
      const tag = body[i];
      const len = body[i + 1] * 32 + body[i + 2];
      const start = i + 3;
      if (start + len > end) break;
      if (tag === wantTag) {
        let acc = 0, bits = 0;
        const bytes = [];
        for (let k = start; k < start + len; k++) {
          acc = (acc << 5) | body[k];
          bits += 5;
          if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); }
        }
        return new Uint8Array(bytes);
      }
      i = start + len;
    }
  } catch (_) {}
  return null;
}
// The 'p' field — the one identifier that lets us ask a wallet, after the fact,
// whether an invoice was actually paid.
function bolt11PaymentHash(invoice) {
  const b = bolt11Field(invoice, 1); // 'p'
  if (!b || b.length !== 32) return '';
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
// The 'd' field — short UTF-8 description of what the invoice is for.
function bolt11Description(invoice) {
  const b = bolt11Field(invoice, 13); // 'd'
  if (!b || !b.length) return '';
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(b).replace(/\0+$/, '').trim();
  } catch (_) {
    return '';
  }
}
// The 'h' field — 32-byte SHA-256 description_hash (used by LNURL-pay and NIP-57 zaps,
// where the real description is committed to rather than carried in the invoice).
function bolt11DescriptionHash(invoice) {
  const b = bolt11Field(invoice, 23); // 'h'
  if (!b || b.length !== 32) return '';
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
function bolt11HasDescriptionHash(invoice) {
  const b = bolt11Field(invoice, 23); // 'h'
  return !!(b && b.length === 32);
}
// The 'n' field — explicit 33-byte compressed payee node public key, when present.
function bolt11Payee(invoice) {
  const b = bolt11Field(invoice, 19); // 'n'
  if (!b || b.length !== 33) return '';
  if (b[0] !== 2 && b[0] !== 3) return '';
  return toHex(b);
}

// ---- payment serialization + auto-zap aggregate cap ----
// Payments run one-at-a-time per account: without this, a burst of concurrent
// webln.sendPayment calls could each pass the budget / auto-zap check before any
// of them records a debit (a check-then-pay-then-record race that lets a site
// overspend its limit). Auto-zaps additionally count against a rolling daily
// total, so a signed-in site can't drain the wallet by firing many zaps that are
// each under the per-zap cap — the per-zap limit alone bounds nothing in aggregate.
const PAY_DAY_MS = 24 * 60 * 60 * 1000;
const AUTOZAP_DAILY_MULTIPLE = 100; // default daily cap = 100× the per-zap cap when unset
// Hard ceilings on the no-confirmation path. Auto-zap spends with nothing to click,
// so the limits that bound it shouldn't be whatever was last typed into a text field:
// a stray zero on that input would otherwise widen the automatic path by 10×. Above
// these, zaps fall back to a normal approval — which is the right behavior for an
// amount large enough to want a second look.
// What enabling auto-zap from a payment card sets it to. The panel mirrors this as
// AUTOZAP_DEFAULT_MAX for its own input default.
const AUTOZAP_DEFAULT_MAX = 100;
// Matches ZAP_DEFAULT_MAX in sidepanel.js: a preset is for the zaps you send without
// thinking, so four digits is the range worth having one tap away.
const ZAP_DEFAULT_ABS_MAX = 9999;
// Matches the maxLength=200 of zap note inputs across the panel. Strips line breaks
// and tabs so a pasted multi-line string stays single-line in the form and zap request.
const ZAP_MESSAGE_MAX = 200;
function sanitizeZapMessage(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, ZAP_MESSAGE_MAX);
}
const AUTOZAP_ABS_MAX = 1000; // sats, per zap
// A SINGLE PAYMENT THIS LARGE ALWAYS SHOWS THE CARD. A budget is an allowance for small
// payments made without asking; no budget covers one of these, whatever it has left, and
// the card then takes two presses (prompt.js, and the panel's approval card). Auto-zap
// cannot reach it: AUTOZAP_ABS_MAX sits well under it. Same value as LARGE_SEND_SATS in
// sidepanel.js and prompt.js; test/large-send-pages.test.js holds the three together.
const LARGE_SEND_SATS = 5000;
function largeSendLimit(settings) {
  const n = Math.floor(Number(settings && settings.largeSendSats));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, KEYSEND_MAX_SATS) : LARGE_SEND_SATS;
}
const AUTOZAP_ABS_DAILY_MAX = 100000; // sats, rolling day

// AUTO ZAPS BELONG TO AN ACCOUNT. settings.autoZapBy = { [pubkey]: { on, perZap, daily } }.
// A wallet is connected per account, so a switch that lets one wallet pay without asking
// must not turn the same thing on for every other account's wallet, and one account's
// zaps must not use up another's daily allowance. There is no fallback to the old shared
// fields: an account that never turned Auto Zaps on asks, the same rule as zapDefaultBy.
function autoZapOwn(settings, pubkey) {
  const by = settings && settings.autoZapBy;
  const own = by && pubkey ? by[pubkey] : null;
  return own && typeof own === 'object' ? own : null;
}
function autoZapOn(settings, pubkey) {
  const own = autoZapOwn(settings, pubkey);
  return !!(own && own.on === true);
}

// The auto-zap limits in force for an account, clamped. Applied on READ as well as on
// write, so a value stored before these ceilings existed can't outlive them. Returns
// zeros when the setting is off, which every caller treats as "ask".
function autoZapLimits(settings, pubkey) {
  const own = autoZapOwn(settings, pubkey);
  if (!own || own.on !== true) return { perZap: 0, daily: 0 };
  const perZap = Math.min(Math.max(0, Number(own.perZap) || 0), AUTOZAP_ABS_MAX);
  const set = Number(own.daily);
  const daily = Math.min(
    set > 0 ? set : perZap * AUTOZAP_DAILY_MULTIPLE,
    AUTOZAP_ABS_DAILY_MAX
  );
  return { perZap, daily };
}
// Each account's rolling day of auto-zaps: { [pubkey]: { spent, resetAt } }.
const AUTOZAP_WINDOW_KEY = 'sidecar_autozap_windows';
// Where the one shared day was kept before auto-zaps were per account.
const LEGACY_AUTOZAP_WINDOW_KEY = 'sidecar_autozap_window';
const payLocks = new Map(); // pubkey -> tail of the serialized payment chain
function withPayLock(pubkey, fn) {
  const prev = payLocks.get(pubkey) || Promise.resolve();
  const run = prev.then(fn, fn); // run whether or not the previous payment threw
  payLocks.set(pubkey, run.then(() => {}, () => {})); // keep the chain alive; swallow on the tail
  return run;
}
async function autoZapWindow(pubkey) {
  const all = (await sget(AUTOZAP_WINDOW_KEY))[AUTOZAP_WINDOW_KEY] || {};
  const w = pubkey ? all[pubkey] : null;
  const now = Date.now();
  if (!w || !w.resetAt || now >= w.resetAt) return { spent: 0, resetAt: now + PAY_DAY_MS };
  return { spent: Number(w.spent) || 0, resetAt: w.resetAt };
}
// Serialized: the map is shared by every account, and two accounts' zaps settling
// together would otherwise each write back a copy missing the other's.
let autoZapWindowWrites = Promise.resolve();
function recordAutoZap(pubkey, sats) {
  if (!pubkey) return autoZapWindowWrites;
  autoZapWindowWrites = autoZapWindowWrites.then(async () => {
    const { spent, resetAt } = await autoZapWindow(pubkey);
    const all = { ...((await sget(AUTOZAP_WINDOW_KEY))[AUTOZAP_WINDOW_KEY] || {}) };
    all[pubkey] = { spent: spent + Math.max(0, Math.floor(sats || 0)), resetAt };
    await sset({ [AUTOZAP_WINDOW_KEY]: all });
  }).catch(() => {});
  return autoZapWindowWrites;
}
function reserveAutoZap(pubkey, sats, dailyMax) {
  const amt = Math.floor(Number(sats) || 0);
  const cap = Math.floor(Number(dailyMax) || 0);
  if (!pubkey || amt <= 0 || cap <= 0) return Promise.resolve(false);
  const run = autoZapWindowWrites.then(async () => {
    const { spent, resetAt } = await autoZapWindow(pubkey);
    if (spent + amt > cap) return false;
    const all = { ...((await sget(AUTOZAP_WINDOW_KEY))[AUTOZAP_WINDOW_KEY] || {}) };
    all[pubkey] = { spent: spent + amt, resetAt };
    await sset({ [AUTOZAP_WINDOW_KEY]: all });
    return true;
  });
  autoZapWindowWrites = run.then(() => {}, () => {});
  return run;
}
function refundAutoZap(pubkey, sats) {
  const amt = Math.floor(Number(sats) || 0);
  if (!pubkey || amt <= 0) return autoZapWindowWrites;
  autoZapWindowWrites = autoZapWindowWrites.then(async () => {
    const { spent, resetAt } = await autoZapWindow(pubkey);
    const all = { ...((await sget(AUTOZAP_WINDOW_KEY))[AUTOZAP_WINDOW_KEY] || {}) };
    all[pubkey] = { spent: Math.max(0, spent - amt), resetAt };
    await sset({ [AUTOZAP_WINDOW_KEY]: all });
  }).catch(() => {});
  return autoZapWindowWrites;
}

// ONCE, FROM THE SHARED SETTING. Auto Zaps that were on for everyone stay on for the
// account in use at the update, with its limits and what it has spent today, and no
// other account inherits them. Marked done by autoZapBy existing at all, even empty.
// The old fields are left in storage and simply not read, as zapDefaultBy did.
const autoZapMigrated = (async () => {
  try {
    const got = await sget(['sidecar_settings', LEGACY_AUTOZAP_WINDOW_KEY, 'sidecar_active_pubkey']);
    const s = got.sidecar_settings || {};
    if (s.autoZapBy) return;
    const pk = got.sidecar_active_pubkey;
    const by = {};
    if (s.autoZap === true && /^[0-9a-f]{64}$/.test(pk || '')) {
      by[pk] = { on: true, perZap: s.autoZapMaxSats, daily: s.autoZapDailyMaxSats };
      const w = got[LEGACY_AUTOZAP_WINDOW_KEY];
      if (w && w.resetAt) await sset({ [AUTOZAP_WINDOW_KEY]: { [pk]: { spent: Number(w.spent) || 0, resetAt: w.resetAt } } });
    }
    const latest = (await sget('sidecar_settings')).sidecar_settings || {};
    if (!latest.autoZapBy) await sset({ sidecar_settings: { ...latest, autoZapBy: by } });
    await new Promise((r) => chrome.storage.local.remove(LEGACY_AUTOZAP_WINDOW_KEY, r));
  } catch (_) {}
})();

// Auto-zap covers BOTH gates of a zap: signing the kind:9734 request, and paying the
// invoice the lnurl server returns for it. Raising the cap only ever silenced the
// second one, which is why a small zap could still stop to ask — the signing prompt is
// governed by the site's permission tier and the shared-host override, not by any
// wallet setting.
//
// A zap request carries its own `amount` tag, so the very same per-zap and daily caps
// can be applied at signing time. This check is advisory: the payment path re-checks
// and is the thing that actually records the spend, so the caps are still enforced
// there even if several requests get signed before any of them is paid.
//
// Like relax mode, this overrides the shared-host confirm — and unlike relax mode it
// is bounded by an amount, not just a clock. Fails closed on anything unexpected.
async function autoZapMaySign(ev, pubkey) {
  try {
    if (!ev || ev.kind !== 9734) return false;
    if (KS.isLocked()) return false;
    await autoZapMigrated;
    const settings = (await sget('sidecar_settings')).sidecar_settings || {};
    const { perZap: zapMax, daily: dailyMax } = autoZapLimits(settings, pubkey);
    if (zapMax <= 0) return false;
    const tag = Array.isArray(ev.tags) ? ev.tags.find((t) => Array.isArray(t) && t[0] === 'amount') : null;
    const msat = tag ? Number(tag[1]) : 0;
    // NIP-57 makes `amount` optional, and a request that declares no amount can't be
    // held to a cap. Ask for those.
    if (!Number.isFinite(msat) || msat <= 0) return false;
    const sats = Math.round(msat / 1000);
    if (sats > zapMax) return false;
    if (dailyMax <= 0) return false;
    const { spent } = await autoZapWindow(pubkey);
    return spent + sats <= dailyMax;
  } catch (_) {
    return false;
  }
}

// The page-invoice card asks this before it appears: is this invoice simply the one
// for a zap the user already authorized here? Jumble and other Bitcoin Connect clients
// render a QR rather than calling window.webln, so the card — not the approval prompt —
// is what stands between picking an amount and paying.
//
// Answers true only when an unconsumed zap request signed on THIS host and account,
// for THIS exact amount, is waiting, and the auto-zap caps allow it. Then there is
// nothing left to confirm. Every other case returns false and the card appears.
//
// Peeks rather than claims: payInvoiceCore does the real, single-use claim, and
// consuming the record here would make it prompt instead.
//
// `host` MUST come from the sender's URL, never from the message body — see the call
// site in the router.
async function tryZapAutopay(invoiceRaw, host, originWindowId, tabId) {
  const no = (why) => {
    dlog('info', 'zap', 'auto-pay declined', { why, host });
    return { handled: false, paid: false };
  };
  const inv = String(invoiceRaw || '');
  if (!host || !inv) return no('no host or invoice');
  if (KS.isLocked()) return no('keystore locked');
  const who = await resolveSiteAccount(host);
  if (!who) return no('no account resolved for ' + host);
  await autoZapMigrated;
  const settings = (await sget('sidecar_settings')).sidecar_settings || {};
  const { perZap: cap } = autoZapLimits(settings, who);
  if (cap <= 0) return no('auto-approve zaps is off for this account, or the per-zap cap is 0');
  const amt = invoiceSats(inv);
  if (amt == null) return no('invoice has no amount');
  if (amt > cap) return no(amt + ' sats exceeds the ' + cap + ' cap');
  if (!bolt11HasDescriptionHash(inv)) {
    return no('invoice has no NIP-57 description_hash (h tag)');
  }
  // Auto-pay only on sites we are actually connected to. The card renders only
  // on connected sites (content.js gates on the site binding), and a zap request
  // record can only exist for a host whose signing the user approved — but this
  // is the function that moves money, so it must not depend on a UI gate or an
  // emergent property to be safe. A site never signed into has no binding at all,
  // and resolveSiteAccount's fall-back-to-the-active-account must never stand in
  // for a connection: an invoice pasted onto any page stays a prompt, however far
  // under the auto-zap cap it sits.
  const bound = await getSiteAccount(host);
  if (!bound || bound !== who) return no('not connected to ' + host);
  if ((await PERMS.getLevel(who, host)) === 'blocked') return no('site is blocked');
  if (!(await ZAPREQ.peek(host, who, amt))) {
    return no('no zap request signed here matches ' + amt + ' sats (' + amt * 1000 + ' msat)');
  }
  // Put the corner indicator up first. Money moving with nothing on screen is the wrong
  // trade even when the user opted out of being asked, and it means a failure has
  // somewhere to be reported instead of vanishing.
  notifyTabAutopaying(tabId, inv);
  try {
    const r = await payInvoiceCore(inv, host, who, undefined, originWindowId);
    notifyTabPaid(tabId, inv, r && r.preimage);
    return { handled: true, paid: true };
  } catch (e) {
    // Still handled. The indicator is up, and a failure is the one thing in this flow
    // that is a decision again, so the content script trades it back for a card carrying
    // the reason and a retry.
    notifyTabPayFailed(tabId, inv, e && e.message);
    return { handled: true, paid: false };
  }
}

// Ask the wallet whether an invoice actually settled. Called ONLY to resolve a
// pay_invoice whose outcome we couldn't hear — never to decide whether to pay.
// lookup_invoice is read-only, so this can't double-spend.
//
// A payment can still be in flight when we first ask (a slow route is the very
// reason the response was missed), so poll briefly rather than taking one "not yet"
// as a no. An explicit 'failed' is authoritative and stops early.
const naptime = (ms) => new Promise((r) => setTimeout(r, ms));
// Holding the preimage proves a payment out. For one coming in it proves nothing: some wallets
// give the preimage of an invoice they made before anyone has paid it.
const invSettled = (inv) => !!(inv && (inv.settled_at || inv.state === 'settled' || (inv.preimage && inv.type !== 'incoming')));
const invFailed = (inv) => !!(inv && (inv.state === 'failed' || inv.state === 'expired'));

// The unix second a BOLT11 invoice stops being payable: its 35-bit timestamp plus its expiry tag
// ('x', default one hour), or null when it cannot be read. Local, so an expired invoice can be
// named as expired without asking the wallet anything.
function invoiceExpiresAt(invoice) {
  try {
    const s = String(invoice).toLowerCase();
    const sep = s.lastIndexOf('1');
    if (sep < 1) return null;
    const words = [];
    for (const c of s.slice(sep + 1)) {
      const v = BECH32_CHARS.indexOf(c);
      if (v < 0) return null;
      words.push(v);
    }
    const body = words.slice(0, words.length - 6); // drop the checksum
    const end = body.length - 104; // the signature occupies the final 104 words
    if (end < 7) return null;
    let timestamp = 0;
    for (let i = 0; i < 7; i++) timestamp = timestamp * 32 + body[i];
    let expiry = 3600;
    let i = 7;
    while (i + 3 <= end) {
      const tag = body[i];
      const len = body[i + 1] * 32 + body[i + 2];
      const start = i + 3;
      if (start + len > end) break;
      if (tag === 6) { // 'x'
        let n = 0;
        for (let k = start; k < start + len; k++) n = n * 32 + body[k];
        expiry = n;
      }
      i = start + len;
    }
    return timestamp + expiry;
  } catch (_) {
    return null;
  }
}

// A wallet's "no" is often written for its own logs. For an already-paid invoice one answers
// "The transaction requested was not found.", which tells the person nothing true about their
// invoice. When the wallet refused, work out the real reason where that can be done safely:
// an expired invoice is read off the invoice itself, an already-paid one is confirmed with a
// read-only lookup, and anything else keeps the wallet's own words. A refusal still means the
// money stayed put; this only changes what is said about it, and a failed lookup changes nothing.
const REFUSAL_LOOKUP_MS = 5000;
async function explainRefusal(err, invoice, client, nowMs) {
  if (!err || !err.walletDenied) return err;
  const refusal = (message) => {
    const e = new Error(message);
    e.walletDenied = true;
    e.walletMessage = err.message;
    return e;
  };
  dlog('info', 'pay', 'wallet refused', { code: err.code, message: err.message });
  const expiresAt = invoiceExpiresAt(invoice);
  if (expiresAt != null && (nowMs == null ? Date.now() : nowMs) / 1000 >= expiresAt) {
    return refusal('This invoice has expired.');
  }
  const notFound = err.code === 'NOT_FOUND' || /not (be )?found/i.test(err.message || '');
  if (!notFound) return err;
  const hash = bolt11PaymentHash(invoice);
  let timer;
  try {
    const inv = await Promise.race([
      client.lookupInvoice(hash ? { payment_hash: hash } : { invoice }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('lookup timed out')), REFUSAL_LOOKUP_MS); }),
    ]);
    if (invSettled(inv)) return refusal('This invoice has already been paid.');
    if (inv && inv.state === 'expired') return refusal('This invoice has expired.');
  } catch (_) {
    // The wallet could not say. Fall through to the cautious wording below.
  } finally {
    clearTimeout(timer);
  }
  return refusal('The invoice may already be paid or no longer valid.');
}

// When to stop trusting silence. Most zaps settle in a few seconds; past that the
// ephemeral response is more likely lost than late, and the wallet's own record is
// both faster and more truthful than waiting out the 30s NWC timeout.
const LOOKUP_START_MS = 8000;
// NIP-47 defines a RATE_LIMITED error ("sending commands too fast"), so poll at a
// pace that answers quickly without giving the wallet a reason to start refusing.
const LOOKUP_EVERY_MS = 5000;
// How long to keep asking after pay_invoice has given up. A payment that outran the
// NWC timeout is usually a slow route still completing, so it's worth a bounded wait
// rather than immediately reporting a failure we haven't verified.
const CONFIRM_GRACE_MS = 12000;

// Pay, and watch the wallet's own ledger at the same time.
//
// pay_invoice alone is a single point of failure: the kind:23195 reply is ephemeral,
// so if it goes missing the request just sits there until the 30s timeout, and the
// page waits the whole time for an answer that already exists. Polling lookup_invoice
// in parallel from 8s means the usual outcome is "we found out at ~8s" rather than
// "we gave up at 30s" — and what we report is what the wallet actually did.
//
// One watcher serves both jobs: racing the payment, and confirming an indeterminate
// failure afterwards. Running a second poller for the latter would just double the
// traffic to the wallet relay. lookup_invoice is read-only, so watching a payment
// alongside it can never cause a second one.
// Parameterized over the payment rather than taking a BOLT11, so a keysend — which has no
// invoice and no recipient-issued payment hash — gets the same watcher. `send` is the
// wallet call, `lookupArg` is what identifies the payment to lookup_invoice afterwards
// (for keysend, sha256 of the preimage Sidecar supplied; see keysendPreimage).
async function payAndConfirm(c, { send, lookupArg }) {
  const arg = lookupArg;
  let stop = false;
  let deadline = Infinity; // tightened once the payment call gives up

  const paying = send().then(
    (res) => ({ kind: 'paid', res }),
    (err) => ({ kind: 'error', err })
  );

  const watching = (async () => {
    await naptime(LOOKUP_START_MS);
    let attempt = 0;
    while (!stop && Date.now() < deadline) {
      try {
        attempt++;
        const inv = await c.lookupInvoice(arg);
        dlog('info', 'pay', 'lookup_invoice', { attempt, state: inv && inv.state, type: inv && inv.type });
        if (invSettled(inv)) return { kind: 'paid', res: inv };
        if (invFailed(inv)) return { kind: 'error', err: new Error('The payment failed') };
      } catch (e) {
        // Early on the wallet may not know this invoice yet ("not found"), and the
        // lookup can fail on the same connection that lost the reply. Keep watching.
        dlog('info', 'pay', 'lookup_invoice failed', { attempt, error: (e && e.message) || String(e) });
      }
      await naptime(LOOKUP_EVERY_MS);
    }
    return { kind: 'unknown' };
  })();

  try {
    const first = await Promise.race([paying, watching]);
    if (first.kind === 'paid') return first.res;
    // The wallet gave a definitive no. Nothing moved, so don't go looking.
    if (first.kind === 'error' && first.err && first.err.walletDenied) throw first.err;
    // Indeterminate. Let the watcher already in flight run on a little longer.
    dlog('info', 'pay', 'no usable answer from the payment call; confirming', {
      error: (first.err && first.err.message) || first.kind,
      graceMs: CONFIRM_GRACE_MS,
    });
    deadline = Date.now() + CONFIRM_GRACE_MS;
    const second = await watching;
    if (second.kind === 'paid') {
      dlog('info', 'pay', 'rescued — wallet confirms the payment settled');
      return second.res;
    }
    // The one outcome worth finding in a log later: we are about to tell the page a
    // payment failed without the wallet ever having confirmed it either way.
    dlog('error', 'pay', 'reporting failure; wallet never confirmed a settlement', {
      error: (first.err && first.err.message) || 'unknown',
    });
    // Drop the cached client so the NEXT attempt builds a fresh socket.
    //
    // This is the actual fix for the reported failure. getSwNwc caches on pubkey with
    // no health check, and the only invalidations were lock / SET_NWC / CLEAR_NWC — so
    // a dead socket was reused forever and every retry burned the full 30s timeout.
    // Recovery only happened by accident, when the service worker was evicted and
    // cleared the module-level cache; that's why "it worked after I waited".
    //
    // Safe here: we've already exhausted pay_invoice AND the lookup_invoice grace
    // window, so nothing is in flight on this client. Only reached on an
    // indeterminate outcome — a walletDenied answer returns above and keeps the
    // working connection, since the wallet plainly reached us.
    closeSwNwc();
    throw first.err || (second.kind === 'error' ? second.err : new Error('Payment status unknown'));
  } finally {
    stop = true;
  }
}

// Shared payment core: budget-gate (prompt if needed), pay via NWC, decrement
// budget, log, and notify the panel. Used by window.webln.sendPayment AND the
// "Pay with Sidecar" context menu. Assumes the caller resolved `pubkey` and
// checked the account/site is usable. Serialized per account (see withPayLock).
// Hold the worker up for the whole payment, approval prompt included. Shared by every
// spend path so the keepalive/heartbeat pairing exists once rather than once per caller.
function withPayInFlight(fn) {
  payInFlight++;
  ensureKeepalive();
  startPayHeartbeat();
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      payInFlight--;
      if (payInFlight === 0) stopPayHeartbeat();
      stopKeepaliveIfIdle();
    });
}

// Run post-payment bookkeeping OFF the caller's path, but not where the worker can sleep
// through it. These writes used to be awaited between a settled payment and the page
// hearing about it, so a recycled worker left the sats gone and the page's promise hanging
// (#138). They still must not be droppable — a lost budget debit lets the next payment
// through on a stale count — hence the payInFlight bracket rather than a bare call.
function settleTail(work) {
  payInFlight++;
  work()
    .catch(() => {})
    .then(() => {
      payInFlight--;
      if (payInFlight === 0) stopPayHeartbeat();
      stopKeepaliveIfIdle();
    });
}

// One flourish per host per burst.
//
// A boost is several keysends in a row and streaming sats fire one a minute, while
// notifyTabsPaidByHost does a settings read plus a full chrome.tabs.query on every call.
// Four identical lightning strikes in two seconds is not four times the delight. Leading
// edge: the first one still lands immediately.
const FLASH_DEBOUNCE_MS = 1500;
const flashPending = new Map(); // host -> timer
function flashPaidByHost(host) {
  if (!host || flashPending.has(host)) return;
  flashPending.set(host, setTimeout(() => flashPending.delete(host), FLASH_DEBOUNCE_MS));
  notifyTabsPaidByHost(host).catch(() => {});
}

// `opts.bind === false` pays without pairing the site to the account afterwards. The pay
// card on a site that was never signed into Sidecar (a BTCPay checkout) passes it: binding
// it there would make that site "connected", so it would list under Connected sites and
// its next invoice would get the full-screen card by itself.
// The account the person picked on the payment card to pay from instead, or '' when they
// did not pick one. Only an account the card OFFERED counts: the decision is a plain object
// from an extension page, and a value naming any other account (or none) must pay as the
// site's own, never as something it was not given a chance to approve.
function payFromChoice(decision, offered) {
  const want = decision && decision.payFromPubkey;
  if (typeof want !== 'string' || !/^[0-9a-f]{64}$/.test(want)) return '';
  return Array.isArray(offered) && offered.some((a) => a && a.pubkey === want) ? want : '';
}

// A payment that waited its turn past the page's own timeout is not made, not even from a
// budget: the page has been told it failed, and may have asked again.
function assertStillWaiting(askedAt) {
  if (Date.now() > askedAt + REQUEST_TTL) throw rejectionError({ reason: 'timeout' });
}
function payInvoiceCore(invoiceRaw, host, pubkey, memo, originWindowId, offerAutoZap, opts) {
  const askedAt = Date.now(); // before the lock, which can hold this behind another payment's card
  return withPayInFlight(() =>
    withPayLock(pubkey, () => payInvoiceLocked(invoiceRaw, host, pubkey, memo, originWindowId, offerAutoZap, opts, askedAt))
  );
}
async function payInvoiceLocked(invoiceRaw, host, pubkey, memo, originWindowId, offerAutoZap, opts, askedAt) {
  assertStillWaiting(askedAt);
  const origin = opts && opts.origin;
  if (await isInvoicesDisabled(host)) throw new Error('Invoices are disabled for this site in Sidecar');
  const invoice = String(invoiceRaw || '').replace(/^lightning:/i, '').trim();
  if (!invoice) throw new Error('No invoice provided');
  if (!/^ln(bc|tb)[0-9]/i.test(invoice)) throw new Error('Not a BOLT11 Lightning invoice');
  const sats = invoiceSats(invoice);
  // Over the most Sidecar pays: no payment card and no Pay button, a card saying so, and the
  // page told no. Before the budgets and Auto Zaps, which could never cover it anyway.
  if (sats != null && sats > KEYSEND_MAX_SATS) {
    refusePayment(host, 'sendPayment', originWindowId, 'over-limit', origin);
    throw new Error(OVER_LIMIT_MESSAGE);
  }
  // NO AMOUNT, NO PAYMENT. The wallet would be the one to choose what leaves it, and there is
  // no figure on any card to agree to. The same refusal, saying why.
  if (sats == null) {
    refusePayment(host, 'sendPayment', originWindowId, 'no-amount', origin);
    throw new Error(NO_AMOUNT_MESSAGE);
  }

  // Pay without a prompt when unlocked and either the site's budget covers a known
  // amount (without a conflicting recent zap request), or "auto-approve zaps" is on
  // and this is a genuine NIP-57 zap invoice (with description_hash) within limits.
  const invoiceDesc = bolt11Description(invoice);
  const hasDescriptionHash = bolt11HasDescriptionHash(invoice);
  const payee = bolt11Payee(invoice);
  const displayMemo = String(memo || '').trim() || invoiceDesc;

  await autoZapMigrated;
  const settings = (await sget('sidecar_settings')).sidecar_settings || {};
  const largeSendSats = largeSendLimit(settings);
  const unlocked = !KS.isLocked() && sats != null;

  // READ BEFORE THE CLAIM BELOW, which consumes the record on the auto-zap path — after
  // it, there is nothing left to read. Only attach a zap label ("Zap to @alice") when
  // the invoice actually carries a NIP-57 description_hash ('h' tag): a swapped static
  // or regular invoice lacking 'h' must never be mislabeled as a zap to the intended person.
  const zapInfo = hasDescriptionHash && sats != null
    ? await ZAPREQ.labelFor(host, pubkey, sats, invoice).catch(() => null)
    : null;
  const zapRecipient = (zapInfo && zapInfo.recipient) || '';
  // The note the zap landed on, so the history can link to it; '' on a profile zap.
  const zapEvent = (zapInfo && zapInfo.event) || '';

  // Guard site budgets against inflated zap swaps: if the user just signed a
  // kind:9734 zap request on this (host, pubkey) for a DIFFERENT amount within
  // ~30s (and no pending zap matches `sats`), refuse silent site-budget auto-pay
  // so the user sees the payment card with a clear mismatch warning.
  const zapAmountMismatch = sats != null && ZAPREQ && typeof ZAPREQ.hasRecentMismatch === 'function'
    ? await ZAPREQ.hasRecentMismatch(host, pubkey, sats).catch(() => false)
    : false;

  const budgetOk = unlocked && sats < largeSendSats && (await BUDGETS.covers(pubkey, host, sats));
  // Reserve from the site's budget INSIDE withPayLock BEFORE sending (audit W1),
  // matching payKeysendLocked so concurrent sendPayment calls see the reduced balance
  // immediately. Never silently spend a site budget on a mismatched zap swap.
  // Refunded only on a pre-send error or wallet-proven refusal.
  let budgetReserved = budgetOk && !zapAmountMismatch &&
    (typeof BUDGETS.reserve === 'function' ? await BUDGETS.reserve(pubkey, host, sats) : true);

  // Auto-zap is gated by BOTH a per-zap cap and a rolling daily aggregate cap, each
  // held under a hard ceiling (see autoZapLimits), AND requires a NIP-57 h tag.
  const { perZap: zapMax, daily: zapDailyMax } = autoZapLimits(settings, pubkey);
  dlog('info', 'pay', 'invoice request', {
    host,
    sats,
    inView: origin ? origin.inView : null,
    tabId: origin ? origin.tabId : null,
    hasMemo: !!displayMemo,
    hasDescriptionHash,
    hasPayee: !!payee,
    hasZap: !!zapRecipient,
    zapAmountMismatch,
  });
  let autoZapReserved = false;
  // Claim only if the payment actually needs it, carries a NIP-57 description_hash,
  // fits the per-zap cap, and fits the rolling daily cap. Reserve the daily cap
  // INSIDE withPayLock (audit W3) so concurrent zaps cannot race past zapDailyMax.
  if (!budgetReserved && unlocked && hasDescriptionHash && zapMax > 0 && sats <= zapMax && zapDailyMax > 0) {
    const { spent } = await autoZapWindow(pubkey);
    if (spent + sats <= zapDailyMax && (await ZAPREQ.claim(host, pubkey, sats, invoice))) {
      autoZapReserved = typeof reserveAutoZap === 'function'
        ? await reserveAutoZap(pubkey, sats, zapDailyMax)
        : true;
    }
  }
  const zapOk = autoZapReserved;
  const autoOk = budgetReserved || zapOk;

  // Set when the person picks another account on the card. `pubkey` is rebound to it below, so
  // the wallet call, the budget, the activity log and the binding all follow the account that
  // actually pays. bindPayer is the separate, unticked-by-default choice to keep it.
  let switchedPayer = false;
  let bindPayer = false;
  if (!autoOk) {
    const st = await KS.getState();
    const acct = st.accounts.find((a) => a.pubkey === pubkey);
    // The other accounts that could pay this: only those with a wallet connected, because a
    // card that offered an account which then failed with "no wallet" would be worse than none.
    const payFromOptions = [];
    for (const a of st.accounts) {
      if (a.pubkey === pubkey) continue;
      let hasWallet = false;
      try { hasWallet = await KS.hasNwc(a.pubkey); } catch (_) {}
      if (hasWallet) {
        payFromOptions.push({
          pubkey: a.pubkey,
          npub: self.NostrTools.nip19.npubEncode(a.pubkey),
          name: a.name || '',
          picture: a.picture || '',
        });
      }
    }
    let zapRecipientNpub = '';
    if (zapRecipient) {
      try { zapRecipientNpub = self.NostrTools.nip19.npubEncode(zapRecipient); } catch (_) {}
    }
    const decision = await openPrompt({
      scope: 'webln',
      host,
      hiddenTabId: hiddenTabIdFrom(origin),
      method: 'sendPayment',
      npub: self.NostrTools.nip19.npubEncode(pubkey),
      accountName: (acct && acct.name) || '',
      accountPicture: (acct && acct.picture) || '',
      payerPubkey: pubkey,
      payFromOptions,
      amountSats: sats, // null for amountless invoices
      largeSendSats,
      memo: displayMemo,
      hasDescriptionHash,
      payee,
      zapRecipient,
      zapRecipientNpub,
      zapAmountMismatch,
      invoice: invoice.length > 8192 ? invoice.slice(0, 8192) : invoice,
      needUnlock: KS.isLocked(),
      needApproval: true,
      // The card offered to switch automatic zaps on. It is confirmed HERE, on
      // Sidecar's own surface, and written only if the user approves the payment —
      // a page must not be able to enable automatic spending on its own say-so.
      // Offered only when it would actually cover this payment, so the amount in
      // front of the user is one the setting would have handled.
      offerAutoZap:
        offerAutoZap && !autoZapOn(settings, pubkey) && sats != null && sats <= AUTOZAP_DEFAULT_MAX
          ? AUTOZAP_DEFAULT_MAX
          : 0,
      // "Show on unconnected sites", asked HERE and never on the page, for the reason the
      // auto-zap offer is: a switch that lets Sidecar act on every website must not be
      // one a website can flip, even by arranging a click. Unticked by default, because
      // nobody asked for it yet: the card only said Sidecar could pay.
      offerPayAnywhere: !!(opts && opts.offerPayAnywhere) && settings.payPillAnywhere !== true,
    }, originWindowId, askedAt);
    if (decision.action === 'disable_invoices') {
      await setInvoicesDisabled(host, true);
      throw new Error('Invoices are disabled for this site in Sidecar');
    }
    if (decision.action === 'reject') {
      throw decision.reason === 'timeout' ? rejectionError(decision) : new Error('You rejected this payment');
    }
    if (KS.isLocked()) throw new Error('Keystore is locked');
    // Paying from another account. Chosen on Sidecar's own card, so a page cannot ask for it,
    // and only from the accounts the card offered. Every later line, the budget below
    // included, then belongs to the account that pays.
    const payFrom = payFromChoice(decision, payFromOptions);
    if (payFrom) {
      const prevBound = await getSiteAccount(host);
      switchedPayer = true;
      bindPayer = decision.bindPayer === true;
      pubkey = payFrom;
      // Ticking "all further payments" is a choice made on the card, so it stands whether or not
      // this payment then succeeds: an invoice that turns out to be paid already says nothing
      // about which account the person wants for the site. Signing binds only after success
      // because that binding is implicit; this one is not.
      if (bindPayer) {
        await setSiteAccount(host, pubkey);
        if (prevBound && prevBound !== pubkey) { await RELAX.revokeForHost(host); syncRelaxBadge(); }
      }
    }
    // Approved with the offer still ticked → turn it on, at the documented defaults.
    // Reached only from an approval on an extension page; a rejected or dismissed
    // prompt leaves the setting alone.
    // For the account that pays, which the card may just have switched to.
    if (decision.enableAutoZap) {
      const prev = (await sget('sidecar_settings')).sidecar_settings || {};
      const by = { ...(prev.autoZapBy || {}) };
      by[pubkey] = { on: true, perZap: AUTOZAP_DEFAULT_MAX, daily: AUTOZAP_DEFAULT_MAX * AUTOZAP_DAILY_MULTIPLE };
      await sset({ sidecar_settings: { ...prev, autoZapBy: by } });
    }
    // Approved with "Offer Sidecar on sites like this" ticked → Show on unconnected sites.
    if (decision.enablePayAnywhere) {
      const prev = (await sget('sidecar_settings')).sidecar_settings || {};
      const merged = { ...prev, payPillAnywhere: true };
      await sset({ sidecar_settings: merged });
      pushPageSettings(merged);
    }
    // 'budget' → remember an allowance for this site before paying, and reserve this
    // payment inside withPayLock so concurrent follow-ups see the reduced remainder.
    if (decision.action === 'budget' && decision.budgetSats) {
      await BUDGETS.setBudget(pubkey, host, {
        budgetSats: decision.budgetSats,
        perPaymentSats: decision.perPaymentSats || 0,
      });
      budgetReserved = typeof BUDGETS.reserve === 'function'
        ? await BUDGETS.reserve(pubkey, host, sats)
        : false;
    }
  }

  // Authorized, whether that took a prompt or a site budget covered it silently. Nothing
  // is left but the wallet call, so a page card waiting on this one can stop holding the
  // page down. A no-op for every payment that did not come from one.
  notifyTabAuthorized(invoice);

  let c;
  try {
    c = await getSwNwc(pubkey);
  } catch (e) {
    if (budgetReserved && typeof BUDGETS.refund === 'function') await BUDGETS.refund(pubkey, host, sats);
    if (autoZapReserved && typeof refundAutoZap === 'function') await refundAutoZap(pubkey, sats);
    throw e;
  }
  if (!c) {
    if (budgetReserved && typeof BUDGETS.refund === 'function') await BUDGETS.refund(pubkey, host, sats);
    if (autoZapReserved && typeof refundAutoZap === 'function') await refundAutoZap(pubkey, sats);
    throw new Error('No wallet connected in Sidecar');
  }
  // The money is authorized and the wallet is real: the flight is genuinely going
  // out, so the panel's payment bar picks it up here rather than at settle (#495).
  // `zap` picks the bar's verb the same way the page pill does.
  tellPanelPayment('paymentStarted', { sats, host, zap: !!zapRecipient });
  // Never report a payment as failed on the strength of not having heard back.
  // Publishing the NIP-47 request is what commits the money; hearing the reply is a
  // separate thing that can fail on its own (a slow route outrunning the 30s timeout,
  // a relay blip losing the ephemeral kind:23195, an undecryptable response). Each of
  // those used to surface to the page as an error while the sats were gone, or hang
  // it for the full 180s — issue #138. The wallet is the only authority on what
  // actually happened, so payAndConfirm asks it rather than inferring from silence.
  const hash = bolt11PaymentHash(invoice);
  let res;
  try {
    res = await payAndConfirm(c, {
      send: () => c.payInvoice(invoice),
      lookupArg: hash ? { payment_hash: hash } : { invoice },
    });
  } catch (e) {
    // Refund reservations ONLY on wallet-proven refusal (matching payKeysendLocked):
    // timeouts and dropped replies are indeterminate, so keeping the debit prevents
    // spending past the cap when a payment may still have settled.
    if (e && e.walletDenied) {
      if (budgetReserved && typeof BUDGETS.refund === 'function') await BUDGETS.refund(pubkey, host, sats);
      if (autoZapReserved && typeof refundAutoZap === 'function') await refundAutoZap(pubkey, sats);
    }
    // The bar shows the same explained reason the page gets, not the wallet's bare error.
    const refusal = await explainRefusal(e, invoice, c);
    tellPanelPayment('paymentSettled', { ok: false, sats, error: refusal && refusal.message });
    throw refusal;
  }
  const preimage = res && (res.preimage || res.payment_preimage);

  // ---- the money has moved; from here nothing may delay the caller ----
  // Everything below is bookkeeping. It used to be awaited one item at a time
  // BEFORE returning, which meant several storage round-trips sat between a
  // settled payment and the page hearing about it. If MV3 recycled the worker in
  // that window the sats were gone, the balance was right, the Activity log had the
  // entry — and the page's promise never resolved. See issue #138: a Bitcoin
  // Connect modal stuck on "waiting" for a payment with a valid preimage.
  //
  // These still run, and still run in order where order matters (budget accounting
  // must not be dropped or the spend under-counts). They just no longer stand
  // between the payment and the reply.
  // Counted as still in flight until the bookkeeping lands. Without this the
  // heartbeat stopped the moment the payment resolved — while these writes were
  // still pending — so a worker recycled in that gap would drop the budget debit
  // and the auto-zap daily total. Both are spending limits: dropping them lets the
  // next payment through on a stale count. The reply is not delayed by this; only
  // the worker's eligibility to sleep is.
  settleTail(async () => {
    // Budget and auto-zap reservations were already debited inside withPayLock
    // before the payment was sent. Only decrement here for manually approved
    // payments that did not reserve up front (e.g. above perPaymentSats/largeSendSats).
    if (sats != null && !budgetReserved) await BUDGETS.consume(pubkey, host, sats);
    if (zapOk && !budgetOk && !autoZapReserved && sats != null) await recordAutoZap(pubkey, sats);
    // Who this zap paid, keyed by invoice like the rest of payMeta, so the wallet list
    // can say "Zap to alice" instead of "Sent". Bookkeeping, so it sits here with the
    // rest of it — after the money moved and off the caller's path.
    if (zapRecipient || zapEvent) {
      await savePayMetaEntry(invoice, Object.assign(
        zapRecipient ? { zapPubkey: zapRecipient } : null, zapEvent ? { zapEvent } : null));
    }
    // A pick made on the card was dealt with when it was approved: a one-time pick leaves the
    // site paired with the account it had, and "all further payments" paired it then. Only a
    // payment the card did not change binds here, as it always did.
    if (!switchedPayer && !(opts && opts.bind === false)) await pairSiteIfUnpaired(host, pubkey);
  });
  logActivity({ ts: Date.now(), host, method: 'webln.sendPayment', amountSats: sats, pubkey });
  // Tell an open side panel to refresh its balance/history, and retire the payment
  // bar's flight (#495).
  chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event: 'walletChanged' }).catch(() => {});
  tellPanelPayment('paymentSettled', { ok: true, sats });
  // Let the paying page celebrate (the content script's lightning strike). This is the
  // WebLN path — a zap from a client's own UI, where notifyTabPaid isn't otherwise
  // called because there's no "Pay with Sidecar" card involved. Best-effort: the page
  // may have navigated away, and a missing flourish is not an error.
  notifyTabsPaidByHost(host).catch(() => {}); // deliberately not awaited — a flourish must not delay the reply
  return { preimage: preimage || '', sats };
}

// ---- panel payment bar (#495) ----
// The panel shows ONE pending-payment bar for every payment path. Panel-side payments
// (Send form, zaps) feed it directly; these broadcasts are the website paths' feed, so
// a payment started from a page rides the bar for its whole flight instead of surfacing
// only at the settled walletChanged refresh. Best-effort: no panel, no problem.
function tellPanelPayment(event, fields) {
  try { chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event, ...fields }).catch(() => {}); } catch (_) {}
}

// ---- keysend spend path ----
//
// A SEPARATE function rather than a mode of payInvoiceLocked, and deliberately so. Half of
// that function's body is BOLT11-shaped (invoiceSats drives the amount, the auto-zap
// allowance, the prompt copy and the return value), and the other half must never run for
// a keysend at all — see the ZAPREQ note below. A shared function with a `kind` flag would
// put that rule behind a boolean; keeping the paths apart makes it structural, because the
// identifiers simply are not in scope here.
function payKeysendCore(ks, host, pubkey, originWindowId, origin) {
  const askedAt = Date.now();
  return withPayInFlight(() => withPayLock(pubkey, () => payKeysendLocked(ks, host, pubkey, originWindowId, origin, askedAt)));
}

// WHY THERE IS NO AUTO-ZAP PATH HERE.
//
// ZAPREQ.claim matches a signed zap request on host + account + exact amount within a
// three-minute window, and on NOTHING about where the money goes — it does not need to,
// because a zap's destination is fixed by the recipient's lnurl server, not by the caller.
// A keysend's destination is whatever pubkey the page names. Let a keysend claim a zap
// record and a site that got someone to approve signing a 21-sat zap request for @alice
// could immediately keysend 21 sats to a node of its choosing, silently, spending an
// approval that was for somebody else.
//
// ZAPREQ.recipientFor is out for the same reason even though it only writes a label: it is
// amount-only too, so a boost of 21 or 100 or 1000 sats near a same-sized zap request would
// be recorded as "Zap to alice" for money that went elsewhere — a false entry in someone's
// financial record. Keysend is budget-or-prompt, and that is all.
async function payKeysendLocked(ks, host, pubkey, originWindowId, origin, askedAt) {
  assertStillWaiting(askedAt);
  if (await isInvoicesDisabled(host)) throw new Error('Invoices are disabled for this site in Sidecar');
  const boost = boostagramFrom(ks.records);

  // Reserve inside the lock and BEFORE the spend.
  //
  // The invoice path checks the budget, pays, then debits in its bookkeeping tail — which
  // lands after the lock has already released. That ordering survives payments at human
  // pace and fails on a boost, which fires one keysend per split back to back: each
  // check reads a balance the previous split has not debited yet, so four of them clear a
  // budget with room for two. Reserving spends the allowance before the request goes out,
  // so the next split sees what is actually left.
  const settings = (await sget('sidecar_settings')).sidecar_settings || {};
  const largeSendSats = largeSendLimit(settings);
  let reserved = !KS.isLocked() && ks.sats < largeSendSats && (await BUDGETS.reserve(pubkey, host, ks.sats));

  if (!reserved) {
    const st = await KS.getState();
    const acct = st.accounts.find((a) => a.pubkey === pubkey);
    const decision = await openPrompt({
      scope: 'webln',
      host,
      hiddenTabId: hiddenTabIdFrom(origin),
      method: 'keysend',
      npub: self.NostrTools.nip19.npubEncode(pubkey),
      accountName: (acct && acct.name) || '',
      accountPicture: (acct && acct.picture) || '',
      amountSats: ks.sats,
      largeSendSats,
      destination: ks.destination,
      // Page-supplied and verified by nobody — a caption, never a claim Sidecar is making.
      // The card labels it as coming from the site for exactly that reason.
      boost: boost || null,
      needUnlock: KS.isLocked(),
      needApproval: true,
    }, originWindowId, askedAt);
    if (decision.action === 'disable_invoices') {
      await setInvoicesDisabled(host, true);
      throw new Error('Invoices are disabled for this site in Sidecar');
    }
    if (decision.action === 'reject') {
      throw decision.reason === 'timeout' ? rejectionError(decision) : new Error('You rejected this payment');
    }
    if (KS.isLocked()) throw new Error('Keystore is locked');
    if (decision.action === 'budget' && decision.budgetSats) {
      await BUDGETS.setBudget(pubkey, host, {
        budgetSats: decision.budgetSats,
        perPaymentSats: decision.perPaymentSats || 0,
      });
      // Debit this payment from the allowance just set, so the splits queued behind it see
      // what is left rather than the full amount. This is the path that turns one approval
      // into one boost instead of one approval per split.
      reserved = await BUDGETS.reserve(pubkey, host, ks.sats);
    }
  }

  const c = await getSwNwc(pubkey);
  if (!c) throw new Error('No wallet connected in Sidecar');
  tellPanelPayment('paymentStarted', { sats: ks.sats, host, zap: false });

  // Our own preimage, so there is something to confirm against afterwards — a keysend has
  // no invoice and no recipient-issued hash. See keysendPreimage.
  const { preimage: sent, paymentHash } = await keysendPreimage();
  const req = { amount: ks.sats * 1000, pubkey: ks.destination, preimage: sent };
  if (ks.records.length) req.tlv_records = ks.records;

  let res;
  try {
    res = await payAndConfirm(c, {
      send: () => c.payKeysend(req),
      lookupArg: { payment_hash: paymentHash },
    });
  } catch (e) {
    // Hand the reservation back ONLY when the wallet explicitly refused. That is the one
    // outcome the rejection contract proves left the money where it was; a timeout or a
    // dropped reply is indeterminate, and crediting a budget for a payment that may well
    // have settled is how a site spends past its limit. Leaving it debited over-counts,
    // which is the direction that costs nobody anything.
    if (reserved && e && e.walletDenied) await BUDGETS.refund(pubkey, host, ks.sats);
    tellPanelPayment('paymentSettled', { ok: false, sats: ks.sats, error: e && e.message });
    throw e;
  }
  // The wallet echoes the preimage; ours is the fallback, and they should agree.
  const preimage = (res && (res.preimage || res.payment_preimage)) || sent;
  // What the route actually cost, on top of what was reserved.
  //
  // Reserving happens before the payment, so it can only book the amount — the fee is not
  // known until the wallet answers. Ignoring it is defensible for a zap, which routes to a
  // well-connected LSP for a rounding error. It is not defensible here: a keysend goes to
  // whatever node a podcast's value split names, and the first live boost paid a 1 sat fee
  // on a 1 sat leg. Left unbooked, a spending limit drifts by the whole routing cost of
  // every boost, in the direction of letting more through.
  //
  // Rounded up, and only against a budget that was actually reserved from — a payment the
  // user approved by hand has no allowance to debit.
  const feeSats = Math.ceil((Number(res && res.fees_paid) || 0) / 1000);

  // ---- the money has moved; from here nothing may delay the caller ----
  settleTail(async () => {
    if (reserved && feeSats > 0) await BUDGETS.consume(pubkey, host, feeSats);
    // Caption the payment, but ONLY when there is a boostagram worth keeping.
    //
    // Streaming sats emit a keysend a minute and carry the show's name on every one, so
    // going by "is there a boostagram" would write a row a minute and roll the 300-entry
    // store over in five hours — evicting the zap labels it exists for (#253). A boost is
    // something a person did once and may want to find again; a stream tick is not.
    //
    // Keyed by payment hash because a keysend has no invoice. savePayMetaEntry's first
    // argument is a key whatever its parameter happens to be called.
    if (boost && boost.action !== 'stream') {
      await savePayMetaEntry(paymentHash, {
        keysend: true,
        dest: ks.destination,
        podcast: boost.podcast,
        episode: boost.episode,
        message: boost.message,
      });
    }
    await pairSiteIfUnpaired(host, pubkey);
  });
  logActivity({ ts: Date.now(), host, method: 'webln.keysend', amountSats: ks.sats, pubkey });
  chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event: 'walletChanged' }).catch(() => {});
  tellPanelPayment('paymentSettled', { ok: true, sats: ks.sats });
  // Debounced: a boost is several of these in a row (see flashPaidByHost).
  flashPaidByHost(host);
  return { preimage, sats: ks.sats };
}

async function weblnKeysend(params, host, pubkey, originWindowId, origin) {
  // Validate before the lock, the heartbeat and any prompt. Nothing upstream checks this —
  // content.js routes by scope and the router only re-derives the host — so bad input from
  // a page should cost nothing and put no card in front of anyone.
  let ks;
  try { ks = normalizeKeysend(params); } catch (e) {
    if (e && e.overLimit) refusePayment(host, 'keysend', originWindowId, 'over-limit', origin);
    throw e;
  }
  // And ask the wallet whether it can do this at all before spending someone's attention on
  // an approval. Skipped while locked, because reading the connection needs an unlock; in
  // that case the wallet answers for itself after the prompt. An unknown method list is
  // treated as capable, never as incapable — see walletHasKeysend.
  if (!KS.isLocked() && !(await walletHasKeysend(pubkey))) {
    throw new Error("Your wallet doesn't support keysend payments");
  }
  return payKeysendCore(ks, host, pubkey, originWindowId, origin);
}

// ============================================================================
// "Pay with Sidecar" — pay an invoice found on a page (context menu)
// ============================================================================
function notify(message) {
  chrome.notifications.create(
    {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: 'Sidecar',
      message: String(message),
    },
    () => void chrome.runtime.lastError
  );
}

// Notifications use the extension locale; payment responses sent to websites keep
// their protocol-facing English errors. A cold service worker may still be loading
// its locale when a payment finishes.
async function notifyPaymentSent(sats) {
  const I18N = self.SidecarI18n;
  await I18N.ready;
  notify(sats != null
    ? I18N.tSec('Payment sent — {{amount}} sats', { amount: I18N.fmtNum(sats) })
    : I18N.tSec('Payment sent'));
}

// Translate known failures only at the notification boundary. Unknown wallet or
// network details are data; preserve them, and never change the error sent to a page.
async function notifyPaymentFailure(error) {
  const I18N = self.SidecarI18n;
  await I18N.ready;
  const { tSec } = I18N;
  const reason = typeof error === 'string' ? error : error?.message;
  let message;
  switch (reason) {
    case 'Sidecar has no accounts set up yet': message = tSec('Sidecar has no accounts set up yet'); break;
    case 'No active Sidecar account': message = tSec('No active Sidecar account'); break;
    case 'This site is blocked in Sidecar': message = tSec('This site is blocked in Sidecar'); break;
    case 'No wallet connected in Sidecar': message = tSec('No wallet connected in Sidecar'); break;
    case 'You rejected this payment': message = tSec('You rejected this payment'); break;
    case 'The request timed out waiting for approval in Sidecar': message = tSec('The payment wasn’t approved in time'); break;
    case 'Keystore is locked': message = tSec('Keystore is locked'); break;
    case 'No invoice provided': message = tSec('No invoice provided'); break;
    case 'Not a BOLT11 Lightning invoice': message = tSec('Not a BOLT11 Lightning invoice'); break;
    case 'No image to read': message = tSec('No image to read'); break;
    case 'Not a readable image URL': message = tSec('Not a readable image URL'); break;
    case 'No QR code found in that image': message = tSec('No QR code found in that image'); break;
    case 'That QR is not a Lightning invoice': message = tSec('That QR is not a Lightning invoice'); break;
    case 'No Lightning invoice found in the selection.': message = tSec('No Lightning invoice found in the selection.'); break;
    case undefined:
    case '':
    case 'Payment failed': message = tSec('Payment failed'); break;
    default: {
      const clean = String(reason).replace(/\s+/g, ' ').trim();
      const noisy = !clean || clean.length > 140
        || /(?:^|\s)--[a-z][a-z0-9._-]*/i.test(clean)
        || /\bUsage:\s|\s\|\s|\bexited\b[^.]{0,40}\bcode\s+\d+|\bexit\s+(?:code|status)\s+\d+/i.test(clean)
        || /\b(?:rpc error|grpc|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ECONNRESET|TypeError|ReferenceError|SyntaxError)\b/i.test(clean)
        || /\bat\s+\S+\s*\([^)]*:\d+/.test(clean)
        || /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/.test(clean)
        || /^\s*[\x5b\x7b<]|<\/?[a-z][^>]*>/i.test(clean)
        || (clean.match(/:\s/g) || []).length >= 2
        || clean.split(/\s+/).some((w) => { const b = w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''); return b.length >= 20 && /[A-Za-z]/.test(b) && /\d/.test(b); });
      message = noisy ? tSec('Payment failed') : tSec('Payment failed: {{reason}}', { reason: clean });
    }
  }
  notify(message);
}

// Tell a tab a page invoice was paid, so its "Pay with Sidecar" pill clears
// (the invoice link often lingers in the DOM after the modal shows "Paid").
// Tell the tabs on `host` that a payment settled, so the content script can throw its
// lightning strike. Scoped to the paying host — never broadcast to every open tab, or
// an unrelated page would flash for a payment that had nothing to do with it. Carries
// no invoice: this is a visual cue, and the pay-card dismissal keys off the invoice via
// notifyTabPaid instead.
async function notifyTabsPaidByHost(host) {
  if (!host || !chrome.tabs) return;
  // Gate here rather than in the content script: the page-facing settings read is
  // deliberately clamped to showPayButton (see SIDECAR_GET_SETTINGS above), and
  // widening it would hand every visited site another config bit to fingerprint.
  // Default on — only an explicit false disables it.
  const settings = (await sget('sidecar_settings')).sidecar_settings || {};
  if (settings.zapFlash === false) return;
  // Reduce motion covers this one too. It is read HERE for the same reason the line
  // above is: the page-facing settings read is clamped to showPayButton on purpose, and
  // handing every visited site another config bit to fingerprint would be a worse trade
  // than the flash itself.
  if (settings.reduceBalanceMotion === true) return;
  try {
    chrome.tabs.query({}, (tabs) => {
      void chrome.runtime.lastError;
      for (const t of tabs || []) {
        const h = siteKey(t.url);
        if (h !== host || t.id == null) continue;
        chrome.tabs.sendMessage(t.id, { type: 'SIDECAR_EVENT', event: 'paidflash' }, () => void chrome.runtime.lastError);
      }
    });
  } catch (_) {}
}

// WHICH TAB IS WAITING ON WHICH INVOICE, so payInvoiceLocked can say when a payment is
// actually authorized without a seventh positional argument threaded through three
// functions that already take six. Registered by the SIDECAR_PAY_PAGE_INVOICE handler,
// which is the only caller whose tab has a card on it, and dropped when that payment
// settles either way. Every other spend path leaves it empty and the notify is a no-op.
const payTabs = new Map(); // normalized invoice -> { tabId, invoice: the string the tab knows }
const payKey = (inv) => String(inv || '').replace(/^lightning:/i, '').trim().toLowerCase();

// Tell a tab its payment cleared approval and the wallet call is going out.
//
// THE POINT OF THIS EVENT IS THE WINDOW BEFORE IT. Between pressing Pay and approving in
// Sidecar, the page is still live: its own payment modal is up, its "Connect Wallet to
// Pay" button routes back into Sidecar through the injected window.webln, and its QR can
// be scanned by a phone. The card covers all of that, which is half of what it is for, so
// it has to stay up for as long as the decision is out. This is what tells it the decision
// landed and it can hand over to the corner indicator, which is also the first moment
// "Sending" is a true thing to say.
function notifyTabAuthorized(invoice) {
  const e = payTabs.get(payKey(invoice));
  if (e && e.tabId != null && chrome.tabs) {
    chrome.tabs.sendMessage(
      e.tabId,
      { type: 'SIDECAR_EVENT', event: 'authorized', invoice: e.invoice },
      () => void chrome.runtime.lastError
    );
  }
}

// Tell a tab an auto-zap is going out, so it shows in the corner instead of money moving
// with nothing on screen. Sent BEFORE the payment. An auto-zap is never prompted, so it
// has no approval window to wait through and goes straight to the in-flight indicator.
function notifyTabAutopaying(tabId, invoice) {
  if (tabId != null && chrome.tabs) {
    chrome.tabs.sendMessage(tabId, { type: 'SIDECAR_EVENT', event: 'autopaying', invoice }, () => void chrome.runtime.lastError);
  }
}

// `preimage` is what proves the payment to the page. Bitcoin Connect clients hand it
// to their onPaid callback, so the content script needs it to close a modal that has
// no other way of learning the invoice settled — see the bridge in nostr-provider.js.
function notifyTabPaid(tabId, invoice, preimage) {
  if (tabId != null && chrome.tabs) {
    chrome.tabs.sendMessage(
      tabId,
      { type: 'SIDECAR_EVENT', event: 'paid', invoice, preimage: String(preimage || '') },
      () => void chrome.runtime.lastError
    );
  }
}

// Tell a tab a page-invoice payment failed, so it offers a retry instead of leaving the
// person with nothing. Lands on the card while the decision is still out, and reopens it
// from the corner indicator once the payment is past that.
function notifyTabPayFailed(tabId, invoice, error) {
  if (tabId != null && chrome.tabs) {
    chrome.tabs.sendMessage(
      tabId,
      { type: 'SIDECAR_EVENT', event: 'payfailed', invoice, error: String(error || 'Payment failed') },
      () => void chrome.runtime.lastError
    );
  }
}

// The pay settings every open page's content script keeps a copy of, pushed so a change
// takes effect without a reload. Only the pay card's own switches, the same set the
// clamped GET_SETTINGS hands a page.
// Whether the card on a page offers to turn Auto Zaps on: for the account that page
// pays from, as SIDECAR_GET_SETTINGS answers it. null when the tab's host is unknown,
// and the card then keeps the value it has.
async function pageAutoZapOffer(settings, url) {
  const host = siteKey(url);
  if (!host) return null;
  let who = null;
  try { who = await resolveSiteAccount(host); } catch (_) {}
  return autoZapOn(settings, who) ? 0 : AUTOZAP_DEFAULT_MAX;
}

function pushPageSettings(merged) {
  if (!chrome.tabs) return;
  chrome.tabs.query({}, (tabs) => {
    for (const t of tabs) {
      if (t.id != null) pageAutoZapOffer(merged, t.url).then((offer) => {
        const msg = {
            type: 'SIDECAR_EVENT',
            event: 'settings',
            showPayButton: merged.showPayButton,
            payPillAnywhere: merged.payPillAnywhere === true,
            payOfferDismissed: merged.payOfferDismissed === true,
            payFirstOfferDone: merged.payFirstOfferDone === true,
            // "Use Sidecar for Lightning payments" (#501) rides the same push so a
            // toggle takes over (or hands back) without a page reload. content.js
            // relays it to the MAIN-world provider as a config message.
            weblnTakeover: merged.weblnTakeover === true,
        };
        // Keep the card's auto-zap offer in step: turning the setting on in Settings
        // should retire the offer without a page reload.
        if (offer != null) msg.autoZapOffer = offer;
        chrome.tabs.sendMessage(t.id, msg, () => void chrome.runtime.lastError);
      });
    }
  });
}

// Resolve the account/wallet for the page, then pay via the shared core.
// `offerPayAnywhere`: the card was the "Sidecar can pay this invoice" offer on a site not
// signed in with Sidecar, so the approval asks whether to show it on sites like this.
async function payFromPage(invoiceRaw, host, originWindowId, offerAutoZap, offerPayAnywhere) {
  await KS.ensureLoaded();
  if (!(await KS.isInitialized())) throw new Error('Sidecar has no accounts set up yet');
  // Read before resolving: whether the site was bound decides whether paying binds it.
  const wasBound = !!(await getSiteAccount(host));
  const pubkey = await resolveSiteAccount(host);
  if (!pubkey) throw new Error('No active Sidecar account');
  if ((await PERMS.getLevel(pubkey, host)) === 'blocked') throw new Error('This site is blocked in Sidecar');
  if (!(await KS.hasNwc(pubkey))) throw new Error('No wallet connected in Sidecar');
  return payInvoiceCore(invoiceRaw, host, pubkey, undefined, originWindowId, offerAutoZap, {
    bind: wasBound,
    offerPayAnywhere: !wasBound && offerPayAnywhere === true,
  });
}

// First BOLT11 invoice inside a blob of text (selection, link, decoded QR).
function extractInvoice(text) {
  const m = /ln(?:bc|tb)[0-9][a-z0-9]+/i.exec(String(text || '').replace(/^lightning:/i, ''));
  return m ? m[0].toLowerCase() : '';
}

// Decode a QR <img> entirely in the worker: fetch it, draw to an OffscreenCanvas,
// run jsQR. jsQR is heavy (~250KB) so it's imported lazily, only on first QR pay.
let jsqrReady = false;
function ensureJsQR() {
  // Firefox (event page) has no importScripts — jsqr.js is loaded up front via
  // manifest background.scripts there, so it's already on self.
  if (!jsqrReady) {
    if (typeof importScripts === 'function') importScripts('jsqr.js');
    jsqrReady = true;
  }
  return self.jsQR;
}
async function invoiceFromQrImage(srcUrl) {
  if (!srcUrl) throw new Error('No image to read');
  // The SW fetch is CORS-exempt, so the right-clicked image URL passes the same
  // SSRF guard as every other server-side fetch (see safeFetchUrl). Without this,
  // a crafted image URL pointing at an internal service turns "decode this QR"
  // into a private-network probe. A URL the guard rejects fails the pay, exactly
  // like any other unreadable QR.
  const safe = safeFetchUrl(srcUrl);
  if (!safe) throw new Error('Not a readable image URL');
  const blob = await (await fetch(safe)).blob();
  const bmp = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  const data = ctx.getImageData(0, 0, bmp.width, bmp.height);
  const res = ensureJsQR()(data.data, data.width, data.height);
  if (!res || !res.data) throw new Error('No QR code found in that image');
  const invoice = extractInvoice(res.data);
  if (!invoice) throw new Error('That QR is not a Lightning invoice');
  return invoice;
}

// Built-in Nostr client hosts (from welcome.js, help.html, and VIEW_CLIENTS) where the
// page/image/video/selection "Reply with Sidecar" menu item is offered immediately — even
// before signing in or observing WebSocket frames. Paired sites, custom clients, and any
// origin where nostr-provider.js observes signed Nostr events are merged in dynamically so
// non-Nostr sites stay completely clean.
const BUILTIN_REPLY_HOSTS = [
  'primal.net', 'iris.to', '*.iris.to', 'jumble.social', 'coracle.social',
  'nostrudel.ninja', 'zap.cooking', 'yakihonne.com', 'ditto.pub',
  'nostrvault.app', 'noornote.app', 'snort.social', 'nostter.app',
  'razr.social', 'grimoire.rocks', 'jank.army', 'mycircl.xyz',
  'mynostrspace.com', 'nostr-proto.org', 'divine.video', 'nostu.be',
  'zap.stream', 'nostrhub.io', 'njump.me', 'flotilla.social',
  '*.flotilla.social', 'nostria.app',
];
const NOSTR_HOSTS_KEY = 'sidecar_nostr_hosts';
const MAX_OBSERVED_NOSTR_HOSTS = 60;

function hostToMatchPattern(raw) {
  const h = String(raw || '').trim().toLowerCase().replace(/:\d+$/, '');
  if (!h || !/^(?:\*\.)?[a-z0-9.-]+$/.test(h)) return null;
  return '*://' + h + '/*';
}

let _replyPagePatternsCache = null;
async function replyPagePatterns() {
  if (typeof _replyPagePatternsCache !== 'undefined' && Array.isArray(_replyPagePatternsCache)) {
    return _replyPagePatternsCache;
  }
  const set = new Set();
  for (const h of BUILTIN_REPLY_HOSTS) {
    const p = hostToMatchPattern(h);
    if (p) set.add(p);
  }
  try {
    const got = await sget(['sidecar_settings', 'sidecar_permissions', NOSTR_HOSTS_KEY]);
    const custom = (got.sidecar_settings && got.sidecar_settings.customClients) || {};
    for (const entry of Object.values(custom)) {
      try {
        const p = hostToMatchPattern(new URL(entry && entry.url).hostname);
        if (p) set.add(p);
      } catch (_) {}
    }
    const perms = got.sidecar_permissions || {};
    for (const byHost of Object.values(perms)) {
      if (!byHost || typeof byHost !== 'object') continue;
      for (const h of Object.keys(byHost)) {
        const p = hostToMatchPattern(h.replace(/^http:\/\//, '')); // a plain-http site's key (siteKey)
        if (p) set.add(p);
      }
    }
    const seen = Array.isArray(got[NOSTR_HOSTS_KEY]) ? got[NOSTR_HOSTS_KEY] : [];
    for (const h of seen) {
      const p = hostToMatchPattern(h);
      if (p) set.add(p);
    }
  } catch (_) {}
  const out = Array.from(set);
  if (typeof _replyPagePatternsCache !== 'undefined') _replyPagePatternsCache = out;
  return out;
}

function urlMatchesReplyPatterns(url, patterns) {
  let host = '';
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    host = u.hostname.toLowerCase();
  } catch (_) { return false; }
  if (!host) return false;
  for (const pat of patterns) {
    const m = pat.match(/^\*:\/\/([^/]+)\/\*$/);
    if (!m) continue;
    const h = m[1];
    if (h.startsWith('*.')) {
      const base = h.slice(2);
      if (host === base || host.endsWith('.' + base)) return true;
    } else if (host === h) {
      return true;
    }
  }
  return false;
}

const FIREFOX_MENUS =
  (typeof browser !== 'undefined' && browser.contextMenus && browser.contextMenus.onShown && typeof browser.contextMenus.refresh === 'function')
    ? browser.contextMenus
    : (chrome.contextMenus && chrome.contextMenus.onShown && typeof chrome.contextMenus.refresh === 'function' ? chrome.contextMenus : null);

let _replyLinkMenuVisible = null;
function syncReplyLinkMenuForUrl(url, patternsPromise) {
  if (replyModePref === 'off') return;
  if (FIREFOX_MENUS || !chrome.contextMenus || typeof chrome.contextMenus.update !== 'function') return;
  const apply = (patterns) => {
    if (replyModePref === 'off') return;
    const visible = !urlMatchesReplyPatterns(url, patterns);
    if (visible === _replyLinkMenuVisible) return;
    _replyLinkMenuVisible = visible;
    try {
      // Quote with Sidecar sits under Reply and is offered in the same places.
      for (const id of ['sidecar-reply-link', 'sidecar-quote-link']) {
        chrome.contextMenus.update(id, { visible }, () => void chrome.runtime.lastError);
      }
    } catch (_) {}
  };
  if (!patternsPromise && typeof _replyPagePatternsCache !== 'undefined' && Array.isArray(_replyPagePatternsCache)) {
    apply(_replyPagePatternsCache);
    return;
  }
  (patternsPromise || replyPagePatterns()).then(apply).catch(() => {});
}

function syncReplyLinkMenuForActiveTab(patternsPromise) {
  if (replyModePref === 'off') return;
  if (FIREFOX_MENUS || !chrome.tabs || typeof chrome.tabs.query !== 'function') return;
  try {
    chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
      void chrome.runtime.lastError;
      const tab = Array.isArray(tabs) ? tabs[0] : null;
      syncReplyLinkMenuForUrl(tab && tab.url, patternsPromise);
    });
  } catch (_) {}
}

function refreshReplyPageMenu() {
  if (typeof _replyPagePatternsCache !== 'undefined') _replyPagePatternsCache = null;
  if (replyModePref === 'off') return;
  if (!chrome.contextMenus || typeof chrome.contextMenus.update !== 'function') return;
  const p = replyPagePatterns();
  p.then((patterns) => {
    if (replyModePref === 'off') return;
    try {
      for (const id of ['sidecar-reply-page', 'sidecar-quote-page']) {
        chrome.contextMenus.update(id, { documentUrlPatterns: patterns }, () => void chrome.runtime.lastError);
      }
    } catch (_) {}
    syncReplyLinkMenuForActiveTab(Promise.resolve(patterns));
  }).catch(() => {});
}

// REPLY WITH SIDECAR, from the right-click menu on any post/reply in a Nostr client or on
// a link to a post anywhere on the web.
// ---- Reply with Sidecar: hybrid in-tab overlay state & one-shot tokens ----
//
// Three modes via sidecar_settings.replyMode:
//   - 'overlay' (default): mounts reply-overlay.html in a closed-Shadow-DOM overlay iframe
//     right above the open tab when unlocked on an http(s) page (falls back to the panel
//     when locked, on non-http(s) tabs, or on builds without reply-overlay.html in WAR).
//   - 'panel': classic backup behavior — opens the side panel reply composer.
//   - 'off': hides the right-click "Reply with Sidecar" items and disables startReply().
// A hostile site cannot clickjack or probe the iframe: reply-overlay.html in a subframe
// stays completely inert unless it redeems a 128-bit one-shot token minted strictly inside
// startReply() (triggered by browser contextMenus.onClicked) and bound to tabId + frameId
// + documentId (persisted in storage.session so MV3 service worker sleep never drops it).
const REPLY_OVERLAY_PREFIX = 'sidecar_reply_overlay_';
const REPLY_OVERLAY_FRAMES_KEY = 'sidecar_reply_overlay_frames';
const REPLY_OVERLAY_TTL_MS = 60 * 1000;
const REPLY_OVERLAY_FRAME_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const pendingOverlayTokens = new Map();
const activeOverlayFrames = new Map(); // tabId -> { frameId, documentId, replyId, at }
let overlayFramesHydrated = false;
const ksBoot = (typeof KS !== 'undefined' && KS && typeof KS.ensureLoaded === 'function')
  ? KS.ensureLoaded().then(() => {}, () => {})
  : Promise.resolve();

function resolveReplyMode(settings) {
  const m = settings && settings.replyMode;
  if (m === 'overlay' || m === 'panel' || m === 'off') return m;
  if (settings && settings.replyInOverlay === false) return 'panel';
  return 'overlay';
}
function hasReplyOverlayWar() {
  try {
    if (!chrome.runtime || typeof chrome.runtime.getManifest !== 'function') return true;
    const m = chrome.runtime.getManifest();
    const war = m && Array.isArray(m.web_accessible_resources) ? m.web_accessible_resources : [];
    // Firefox hands the manifest back with each resource as an absolute path ("/reply-overlay.html"),
    // Chrome as written, so a leading slash is not a different file.
    return war.some((e) => e && Array.isArray(e.resources) && e.resources.some((r) => String(r).replace(/^\/+/, '') === 'reply-overlay.html'));
  } catch (_) {
    return true;
  }
}

let replyModePref = 'overlay';
const replyModeReady = sget('sidecar_settings').then(({ sidecar_settings }) => {
  replyModePref = resolveReplyMode(sidecar_settings);
  return replyModePref;
}).catch(() => replyModePref);

async function overlayFramesSave() {
  if (!(chrome.storage && chrome.storage.session)) return;
  const now = Date.now();
  const obj = {};
  for (const [tid, entry] of activeOverlayFrames.entries()) {
    if (entry && now - (entry.at || 0) < REPLY_OVERLAY_FRAME_MAX_AGE_MS) {
      obj[String(tid)] = entry;
    }
  }
  try { await chrome.storage.session.set({ [REPLY_OVERLAY_FRAMES_KEY]: obj }); } catch (_) {}
}
async function overlayFramesLoad() {
  if (chrome.storage && chrome.storage.session) {
    try {
      const got = await chrome.storage.session.get(REPLY_OVERLAY_FRAMES_KEY);
      const raw = got && got[REPLY_OVERLAY_FRAMES_KEY];
      if (raw && typeof raw === 'object') {
        const now = Date.now();
        for (const [k, entry] of Object.entries(raw)) {
          const tid = Number(k);
          if (!Number.isFinite(tid) || !entry || typeof entry.frameId !== 'number') continue;
          if (now - (entry.at || 0) >= REPLY_OVERLAY_FRAME_MAX_AGE_MS) continue;
          if (!activeOverlayFrames.has(tid)) activeOverlayFrames.set(tid, entry);
        }
      }
    } catch (_) {}
  }
  overlayFramesHydrated = true;
}
function overlayFrameMatches(tabId, sender) {
  if (tabId == null || !sender) return false;
  const claimed = activeOverlayFrames.get(tabId);
  if (!claimed || claimed.frameId !== sender.frameId) return false;
  if (claimed.documentId && sender.documentId && claimed.documentId !== sender.documentId) return false;
  return true;
}
async function overlayFrameSet(tabId, entry) {
  if (tabId == null) return;
  if (!overlayFramesHydrated) await overlayFramesLoad();
  activeOverlayFrames.set(tabId, entry);
  await overlayFramesSave();
}
async function overlayFrameDelete(tabId) {
  if (tabId == null) return;
  if (!overlayFramesHydrated) await overlayFramesLoad();
  activeOverlayFrames.delete(tabId);
  await overlayFramesSave();
}

void overlayFramesLoad();

if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.sidecar_settings) {
      const prevMode = replyModePref;
      replyModePref = resolveReplyMode(changes.sidecar_settings.newValue || {});
      if ((prevMode === 'off') !== (replyModePref === 'off')) {
        if (replyModePref === 'off') {
          for (const tid of [...activeOverlayFrames.keys()]) hideOverlayInTab(tid);
        }
        createPayMenu();
      }
    }
  });
}
if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => { void overlayFrameDelete(tabId); });
}

async function overlayPut(token, rec) {
  pendingOverlayTokens.set(token, rec);
  if (chrome.storage && chrome.storage.session) {
    try {
      const all = await chrome.storage.session.get(null);
      const stale = Object.keys(all).filter((k) =>
        k.startsWith(REPLY_OVERLAY_PREFIX) && !(all[k] && Date.now() - all[k].at < REPLY_OVERLAY_TTL_MS));
      if (stale.length) await chrome.storage.session.remove(stale);
      await chrome.storage.session.set({ [REPLY_OVERLAY_PREFIX + token]: rec });
    } catch (_) {}
  }
}
async function overlayTake(token) {
  if (!/^[0-9a-f]{32}$/.test(token || '')) return null;
  const mem = pendingOverlayTokens.get(token) || null;
  pendingOverlayTokens.delete(token);
  let rec = mem;
  if (chrome.storage && chrome.storage.session) {
    try {
      const key = REPLY_OVERLAY_PREFIX + token;
      if (!rec) rec = (await chrome.storage.session.get(key))[key] || null;
      await chrome.storage.session.remove(key);
    } catch (_) {}
  }
  return rec && Date.now() - rec.at < REPLY_OVERLAY_TTL_MS ? rec : null;
}
function sendTabTopMessage(tabId, msg, cb) {
  if (!(chrome.tabs && typeof chrome.tabs.sendMessage === 'function') || tabId == null) return;
  try {
    if (chrome.tabs.sendMessage.length === 3) {
      chrome.tabs.sendMessage(tabId, msg, cb);
    } else {
      chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }, cb);
    }
  } catch (_) {
    if (typeof cb === 'function') cb(undefined);
  }
}
// The slot of a note set aside, by its time (composer-core shelveNoteDraft): digits or nothing.
function noteStamp(v) {
  return typeof v === 'string' && /^\d{1,16}$/.test(v) ? v : null;
}
function hideOverlayInTab(tabId) {
  if (tabId == null) return;
  void overlayFrameDelete(tabId);
  sendTabTopMessage(tabId, { type: 'SIDECAR_HIDE_REPLY_OVERLAY' }, () => void chrome.runtime.lastError);
}

// The panel is opened FIRST, synchronously inside the click handler when falling back to
// the panel: Chrome lets a side panel open only from a user gesture, and Firefox's
// sidebar only before anything is awaited. On an http(s) tab with the reply overlay
// enabled, we resolve the clicked post and mount the overlay right above the open tab
// (prompting to unlock first if Sidecar is locked, then opening the overlay right away).
//
// QUOTE WITH SIDECAR takes the same road with `quote` set: the post is found the same way, and
// the composer opens a new note with it attached instead of a reply to it.
function startReply(info, tab) {
  if (replyModePref === 'off') return;
  const openPanel = () => {
    try {
      if (chrome.sidePanel && tab && tab.id != null) chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
      else if (typeof browser !== 'undefined' && browser.sidebarAction) browser.sidebarAction.open().catch(() => {});
    } catch (_) {}
  };
  const item = String((info && info.menuItemId) || '');
  const fromPage = item === 'sidecar-reply-page' || item === 'sidecar-quote-page';
  const quote = item === 'sidecar-quote-page' || item === 'sidecar-quote-link';
  const linkUrl = String((info && info.linkUrl) || '');
  const mediaUrl = String((info && info.srcUrl) || '');
  const windowId = tab && tab.windowId != null ? tab.windowId : null;
  const tabUrl = String((tab && tab.url) || (info && info.pageUrl) || '');
  const canOverlay = !!(
    typeof KS !== 'undefined' &&
    typeof overlayPut === 'function' &&
    (typeof hasReplyOverlayWar !== 'function' || hasReplyOverlayWar()) &&
    chrome.tabs && typeof chrome.tabs.sendMessage === 'function' &&
    tab && tab.id != null &&
    /^https?:\/\//i.test(tabUrl)
  );
  const wantOverlay = canOverlay && replyModePref === 'overlay';
  if (!wantOverlay) openPanel();

  const deliver = (text, event) => {
    const request = { text: String(text || ''), event: event || null, fromPage, quote, windowId, at: Date.now() };
    chrome.storage.session.set({ sidecar_reply_request: request }).then(() => {
      if (panelPort) { try { panelPort.postMessage({ type: 'SIDECAR_REPLY_REQUEST' }); } catch (_) {} }
    }).catch(() => {});
  };

  const launchOverlay = async (text, event) => {
    try {
      await ksBoot;
      const settings = (await sget('sidecar_settings')).sidecar_settings || {};
      const mode = typeof resolveReplyMode === 'function'
        ? resolveReplyMode(settings)
        : (settings.replyInOverlay === false ? 'panel' : 'overlay');
      if (mode === 'off') return;
      if (mode !== 'overlay') {
        openPanel();
        deliver(text, event);
        return;
      }
      if (KS.isLocked()) {
        const st = typeof KS.getState === 'function' ? await KS.getState().catch(() => null) : null;
        if (!st || !st.initialized || !st.activePubkey || typeof openPrompt !== 'function') {
          openPanel();
          deliver(text, event);
          return;
        }
        const acct = (st.accounts || []).find((a) => a.pubkey === st.activePubkey);
        let hostLabel = 'Sidecar';
        try { const u = new URL(tabUrl); if (u.host) hostLabel = u.host; } catch (_) {}
        let npub = '';
        try { npub = self.NostrTools && self.NostrTools.nip19 ? self.NostrTools.nip19.npubEncode(st.activePubkey) : ''; } catch (_) {}
        const decision = await openPrompt({
          host: hostLabel,
          method: 'reply',
          activePubkey: st.activePubkey,
          npub,
          accountName: (acct && acct.name) || '',
          accountPicture: (acct && acct.picture) || '',
          theme: (typeof SidecarSeasons !== 'undefined' && SidecarSeasons.resolve(settings, st.activePubkey))
            || (settings.themeBy && settings.themeBy[st.activePubkey])
            || settings.theme || 'speakeasy',
          autoLockNever: typeof resolveSettings === 'function' ? resolveSettings(settings).autoLockMinutes === 0 : false,
          needUnlock: true,
          needApproval: false,
        }, windowId);
        if (!decision || decision.action === 'reject' || KS.isLocked()) return;
      }
      const activePk = await KS.getActivePubkey();
      if (!activePk) {
        openPanel();
        deliver(text, event);
        return;
      }
      const token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
      await overlayPut(token, { tabId: tab.id, windowId, text: String(text || ''), event: event || null, fromPage, quote, at: Date.now() });
      const shown = await new Promise((resolve) => {
        const tmr = setTimeout(() => resolve(false), 1200);
        sendTabTopMessage(tab.id, { type: 'SIDECAR_SHOW_REPLY_OVERLAY', token, quote }, (resp) => {
          const err = chrome.runtime.lastError;
          clearTimeout(tmr);
          resolve(!err && !!(resp && resp.ok));
        });
      });
      if (!shown) {
        await overlayTake(token);
        openPanel();
        deliver(text, event);
      }
    } catch (_) {
      openPanel();
      deliver(text, event);
    }
  };

  if (chrome.tabs && typeof chrome.tabs.sendMessage === 'function' && tab && tab.id != null) {
    let settled = false;
    const finish = (resp) => {
      if (settled) return;
      settled = true;
      const res = resp && resp.ok && resp.result ? resp.result : null;
      const text = (res && (res.ref || res.id)) || linkUrl || '';
      const ev = (res && res.event) || null;
      if (wantOverlay) { void launchOverlay(text, ev); return; }
      deliver(text, ev);
    };
    const timer = setTimeout(() => finish(null), 600);
    sendTabTopMessage(tab.id, { type: 'SIDECAR_RESOLVE_REPLY_TARGET', linkUrl, mediaUrl }, (resp) => {
      void chrome.runtime.lastError;
      clearTimeout(timer);
      finish(resp);
    });
    return;
  }
  deliver(linkUrl || '', null);
}

function createPayMenu() {
  if (!chrome.contextMenus) return;
  // Failures surface synchronously (throw, Firefox) or via lastError in the
  // callback (Chrome) — cover both so one bad item can't take out the menu.
  const create = (props, onFail) => {
    try {
      chrome.contextMenus.create(props, () => {
        if (chrome.runtime.lastError && onFail) onFail();
      });
    } catch (_) { if (onFail) onFail(); }
  };
  chrome.contextMenus.removeAll(() => {
    // Only on lightning: links (not every link), on any text selection, and on
    // QR images. (Canvas/SVG QRs have no image context — a later pass.)
    // Both browsers document targetUrlPatterns as accepting any URL scheme, but
    // if a build ever rejects the lightning: pattern, fall back to a pattern-less
    // link item — the click handler's extractInvoice already fails safe on
    // non-lightning links with a "no invoice found" notice.
    const I18N = self.SidecarI18n;
    Promise.all([
      Promise.resolve(I18N.ready),
      typeof replyModeReady !== 'undefined' ? replyModeReady : Promise.resolve(replyModePref),
    ]).then(() => {
      const { t, tSec } = I18N;
      create(
        { id: 'sidecar-pay-link', title: tSec('Pay this invoice with Sidecar'), contexts: ['link'], targetUrlPatterns: ['lightning:*'] },
        () => create({ id: 'sidecar-pay-link', title: tSec('Pay this invoice with Sidecar'), contexts: ['link'] })
      );
      create({ id: 'sidecar-pay-selection', title: tSec('Pay Lightning invoice with Sidecar'), contexts: ['selection'] });
      create({ id: 'sidecar-pay-qr', title: tSec('Pay QR code with Sidecar'), contexts: ['image'] });
      // NIP-84: quote a selected passage as a kind:9802 highlight.
      create({ id: 'sidecar-highlight', title: t('Highlight with Sidecar'), contexts: ['selection'] });
      if (replyModePref === 'off') return;
      // Links that name a post: a client's note page (/notes/nevent1…, /e/note1…), njump,
      // a recipe or article by naddr, plus known 64-hex post routes on Nostr clients.
      const REPLY_URL_PATTERNS = [
        '*://*/*note1*', '*://*/*nevent1*', '*://*/*naddr1*',
        '*://nostr-proto.org/thread/*', '*://divine.video/video/*',
      ];
      create(
        { id: 'sidecar-reply-link', title: t('Reply with Sidecar'), contexts: ['link'], targetUrlPatterns: REPLY_URL_PATTERNS },
        () => create({ id: 'sidecar-reply-link', title: t('Reply with Sidecar'), contexts: ['link'] })
      );
      create(
        { id: 'sidecar-quote-link', title: t('Quote with Sidecar'), contexts: ['link'], targetUrlPatterns: REPLY_URL_PATTERNS },
        () => create({ id: 'sidecar-quote-link', title: t('Quote with Sidecar'), contexts: ['link'] })
      );
      // Anywhere on a Nostr client page (feed cards, comments, replies, photos, videos,
      // selections) — scoped by documentUrlPatterns to known, paired, custom, and observed
      // Nostr client hosts so non-Nostr sites stay clean.
      if (typeof _replyPagePatternsCache !== 'undefined') _replyPagePatternsCache = null;
      if (typeof _replyLinkMenuVisible !== 'undefined') _replyLinkMenuVisible = null;
      if (typeof _replyLinkHiddenByOnShown !== 'undefined') _replyLinkHiddenByOnShown = false;
      if (typeof replyPagePatterns === 'function') {
        replyPagePatterns().then((patterns) => {
          if (replyModePref === 'off' || !patterns.length) return;
          create({
            id: 'sidecar-reply-page',
            title: t('Reply with Sidecar'),
            contexts: ['page', 'link', 'image', 'video', 'selection'],
            documentUrlPatterns: patterns,
          });
          create({
            id: 'sidecar-quote-page',
            title: t('Quote with Sidecar'),
            contexts: ['page', 'link', 'image', 'video', 'selection'],
            documentUrlPatterns: patterns,
          });
          if (typeof syncReplyLinkMenuForActiveTab === 'function') {
            syncReplyLinkMenuForActiveTab(Promise.resolve(patterns));
          }
        }).catch(() => {});
      }
    });
  });
}

// ---- highlights (NIP-84) ----
//
// The selection is read from the page itself rather than from info.selectionText, which
// collapses every line break into a space and so would flatten a quoted list or verse.
// selectionText stays the fallback for the pages scripts cannot run in (the web store,
// the PDF viewer, other extensions' pages).
//
// What was selected is parked in storage.session under a random id and the popup is
// handed only the id. The page URL and the passage never travel in a query string,
// where they would sit in the window's history.
const HIGHLIGHT_PREFIX = 'sidecar_hl_';
const HIGHLIGHT_TTL_MS = 60 * 60 * 1000;
const HIGHLIGHT_MAX_CHARS = 20000; // a bound on what is stored; the page trims further
const memHighlights = new Map(); // only where storage.session is missing

function highlightSourceUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.hash = ''; // text fragments (#:~:text=) and anchors are where you were, not what it is
    return u.href;
  } catch (_) { return null; }
}

async function readSelectionIn(tab, frameId) {
  if (!chrome.scripting || !tab || tab.id == null) return null;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [frameId || 0] },
      func: () => {
        const sel = window.getSelection();
        const text = sel ? sel.toString() : '';
        let context = '';
        if (sel && sel.rangeCount) {
          let node = sel.getRangeAt(0).commonAncestorContainer;
          if (node && node.nodeType !== 1) node = node.parentElement;
          const block = node && node.closest
            ? node.closest('p, li, blockquote, dd, td, figcaption, pre, h1, h2, h3, h4, h5, h6') || node
            : null;
          if (block) context = block.innerText || block.textContent || '';
        }
        return { text, context };
      },
    });
    return res && res.result ? res.result : null;
  } catch (_) {
    return null;
  }
}

async function highlightPut(id, value) {
  if (chrome.storage.session) {
    const all = await chrome.storage.session.get(null);
    const stale = Object.keys(all).filter((k) =>
      k.startsWith(HIGHLIGHT_PREFIX) && !(all[k] && Date.now() - all[k].at < HIGHLIGHT_TTL_MS));
    if (stale.length) await chrome.storage.session.remove(stale);
    await chrome.storage.session.set({ [HIGHLIGHT_PREFIX + id]: value });
  } else {
    memHighlights.set(id, value);
  }
}
async function highlightGet(id) {
  if (!/^[0-9a-f]{32}$/.test(id || '')) return null;
  const v = chrome.storage.session
    ? (await chrome.storage.session.get(HIGHLIGHT_PREFIX + id))[HIGHLIGHT_PREFIX + id]
    : memHighlights.get(id);
  return v && Date.now() - v.at < HIGHLIGHT_TTL_MS ? v : null;
}
async function highlightDrop(id) {
  if (!/^[0-9a-f]{32}$/.test(id || '')) return;
  if (chrome.storage.session) await chrome.storage.session.remove(HIGHLIGHT_PREFIX + id);
  else memHighlights.delete(id);
}

async function startHighlight(info, tab) {
  const { t } = self.SidecarI18n;
  try { await openHighlight(info, tab, t); }
  catch (e) { notify((e && e.message) || t('Could not start the highlight.')); }
}
async function openHighlight(info, tab, t) {
  const url = highlightSourceUrl(info.pageUrl || (tab && tab.url) || '');
  if (!url) return notify(t('Highlights can only be made on web pages.'));
  const read = await readSelectionIn(tab, info.frameId);
  const text = ((read && read.text) || info.selectionText || '').slice(0, HIGHLIGHT_MAX_CHARS);
  if (!text.trim()) return notify(t('Select some text on the page first.'));
  const context = ((read && read.context) || '').slice(0, HIGHLIGHT_MAX_CHARS);
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await highlightPut(id, { text, context, url, title: (tab && tab.title) || '', at: Date.now() });
  const { left, top } = await popupPlacement(tab && tab.windowId != null ? tab.windowId : undefined);
  chrome.windows.create(
    { url: chrome.runtime.getURL('highlight.html?id=' + id), type: 'popup', width: POPUP_W, height: POPUP_H, left, top, focused: true },
    () => void chrome.runtime.lastError
  );
}
chrome.runtime.onStartup && chrome.runtime.onStartup.addListener(createPayMenu);

// Prevent duplicate "Reply with Sidecar" entries when a Nostr client renders a linked
// image/video/selection (e.g. zap.stream cards: <a href="/naddr1..."><img></a>), which
// matches both sidecar-reply-page (host-scoped) and sidecar-reply-link (web-wide link).
// Firefox exposes contextMenus.onShown + refresh() for exact per-menu deduplication;
// Chrome hides sidecar-reply-link whenever the active tab is already a Nostr client host
// (where sidecar-reply-page covers page, link, image, video, and selection as one item).
// Quote with Sidecar has the same two items and is hidden and shown with them.
let _replyLinkHiddenByOnShown = false;
function installReplyMenuDedup() {
  if (FIREFOX_MENUS) {
    const showLinkItems = (visible) => {
      for (const id of ['sidecar-reply-link', 'sidecar-quote-link']) {
        try { Promise.resolve(FIREFOX_MENUS.update(id, { visible })).catch(() => {}); } catch (_) {}
      }
    };
    FIREFOX_MENUS.onShown.addListener((info) => {
      if (replyModePref === 'off') return;
      const ids = Array.isArray(info && info.menuIds) ? info.menuIds : [];
      if (ids.includes('sidecar-reply-page') && ids.includes('sidecar-reply-link')) {
        _replyLinkHiddenByOnShown = true;
        showLinkItems(false);
        try { Promise.resolve(FIREFOX_MENUS.refresh()).catch(() => {}); } catch (_) {}
      } else if (_replyLinkHiddenByOnShown && !ids.includes('sidecar-reply-page')) {
        _replyLinkHiddenByOnShown = false;
        showLinkItems(true);
        try { Promise.resolve(FIREFOX_MENUS.refresh()).catch(() => {}); } catch (_) {}
      }
    });
    if (FIREFOX_MENUS.onHidden) {
      FIREFOX_MENUS.onHidden.addListener(() => {
        if (replyModePref === 'off' || !_replyLinkHiddenByOnShown) return;
        _replyLinkHiddenByOnShown = false;
        showLinkItems(true);
      });
    }
    return;
  }
  if (chrome.tabs) {
    chrome.tabs.onActivated && chrome.tabs.onActivated.addListener(({ tabId }) => {
      try {
        chrome.tabs.get(tabId, (tab) => {
          void chrome.runtime.lastError;
          if (tab) syncReplyLinkMenuForUrl(tab.url);
        });
      } catch (_) {}
    });
    chrome.tabs.onUpdated && chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (tab && tab.active && (changeInfo.url || changeInfo.status === 'loading')) {
        syncReplyLinkMenuForUrl(changeInfo.url || tab.url);
      }
    });
  }
  if (chrome.windows && chrome.windows.onFocusChanged) {
    chrome.windows.onFocusChanged.addListener((winId) => {
      if (winId !== chrome.windows.WINDOW_ID_NONE) syncReplyLinkMenuForActiveTab();
    });
  }
}
installReplyMenuDedup();
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes && changes.sidecar_permissions) {
      refreshReplyPageMenu();
    }
  });
}

chrome.contextMenus &&
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    const host = siteKey(info.pageUrl || (tab && tab.url));
    const originWindowId = tab && tab.windowId != null ? tab.windowId : undefined;
    const pay = (getInvoice) =>
      Promise.resolve(getInvoice)
        .then((inv) => payFromPage(inv, host, originWindowId).then((r) => ({ r, inv })))
        .then(({ r, inv }) => {
          void notifyPaymentSent(r.sats);
          notifyTabPaid(tab && tab.id, inv, r.preimage);
        })
        .catch((e) => { void notifyPaymentFailure(e); });

    if (info.menuItemId === 'sidecar-highlight') {
      startHighlight(info, tab);
      return;
    }
    if (['sidecar-reply-link', 'sidecar-reply-page', 'sidecar-quote-link', 'sidecar-quote-page'].includes(info.menuItemId)) {
      startReply(info, tab);
      return;
    }
    if (info.menuItemId === 'sidecar-pay-qr') {
      pay(invoiceFromQrImage(info.srcUrl));
    } else if (info.menuItemId === 'sidecar-pay-link' || info.menuItemId === 'sidecar-pay-selection') {
      const invoice = extractInvoice(info.linkUrl || info.selectionText);
      if (!invoice) { void notifyPaymentFailure('No Lightning invoice found in the selection.'); return; }
      pay(invoice);
    }
  });

// ============================================================================
// Keystore control messages (from side panel and prompt)
// ============================================================================

// ---- unlock throttle + auto-wipe guard ----
// Persisted (survives service-worker death / browser restart), so an attacker
// can't reset the counter by killing the worker. After MAX_UNLOCK_FAILS
// consecutive bad PINs the keystore self-erases (Passport-style), with an
// escalating delay between tries so a genuine user can't blow through the budget
// by accident and offline brute force stays infeasible. Reset on any success.
const MAX_UNLOCK_FAILS = 21;
function unlockDelayMs(fails) {
  if (fails < 10) return 0;                    // first 10 tries: no wait (generous typo grace)
  return Math.min(60000, (fails - 9) * 5000);  // then 5s, 10s, … capped at 60s
}
async function loadUnlockGuard() {
  const g = (await sget('sidecar_unlock_guard')).sidecar_unlock_guard;
  return g && typeof g.fails === 'number' ? g : { fails: 0, lastAt: 0 };
}
const saveUnlockGuard = (g) => sset({ sidecar_unlock_guard: g });
const clearUnlockGuard = () => new Promise((res) => chrome.storage.local.remove('sidecar_unlock_guard', res));

// A card queued while the keystore was unlocked carries no PIN field, and the idle
// auto-lock can fire while it sits unanswered — reading the page is not "activity" as
// bumpAutoLock counts it. Approved as-is, the request walks to the sign and dies on
// requireUnlocked(): the page hears "Keystore is locked", nothing signs, and the only
// way out is detouring into the panel. The card is the better place to ask. Marking
// every pending entry that now needs an unlock re-renders the showing one with its PIN
// field (the panel re-renders on the broadcast; the popup listens for the lock), so the
// approval unlocks inline — the same card a request gets that arrived while already
// locked. getPublicKey and getRelays need no key material, so those cards stay
// PIN-less; a payment gates on the lock in its own path, so webln entries are marked.
function markPendingUnlocks() {
  let touched = false;
  for (const e of queue) {
    if (!e.data || e.data.needUnlock) continue;
    if (e.scope !== 'webln' && !SIGNER.needsPrivateKey(e.method)) continue;
    e.data.needUnlock = true;
    touched = true;
  }
  if (touched) { qPersist(); broadcastQueue(); }
}

async function lockKeystore(auto = false) {
  await KS.lock();
  SIGNER.clearCache();
  markPendingUnlocks();
  closeSwNwc();
  qrSecret = null; // a scanned key must not outlive the unlocked session
  qrScan = null; // a scanned destination is account work too; clear it with the key
  // Plaintext previews of sealed DMs and short-lived in-memory coalesce grants must
  // never survive a lock (even if the service worker stays warm across re-unlock).
  if (typeof sealedText !== 'undefined') sealedText.clear();
  if (typeof SEAL_SWEEP_ALARM !== 'undefined') chrome.alarms.clear(SEAL_SWEEP_ALARM);
  if (typeof contentGrants !== 'undefined') contentGrants.clear();
  if (typeof decryptGrants !== 'undefined') decryptGrants.clear();
  if (typeof pubkeyGrants !== 'undefined') pubkeyGrants.clear();
  chrome.alarms.clear(AUTO_LOCK_ALARM);
  chrome.storage.session.remove(AWAY_SINCE_KEY, () => void chrome.runtime.lastError);
  // Written before the 'locked' event below, so a panel that reacts to it finds the reason.
  await chrome.storage.session.set({ [LOCK_REASON_KEY]: auto ? 'auto' : 'manual' }).catch(() => {});
  // A lock ends any active relax window: the keys are gone, so auto-approving
  // signs makes no sense, and idle auto-lock is exactly the "walked away" case
  // where a lingering auto-sign shouldn't survive.
  RELAX.revokeAll().then(syncRelaxBadge);
  // Same reasoning for pending zap requests: they authorize a payment to go out with
  // no prompt, so a locked keystore must not leave any of them spendable.
  ZAPREQ.clear().catch(() => {});
  // And the WebLN read grants: they are consent to query the wallet, which only
  // means anything while unlocked. Clearing them means the next balance read
  // after a re-unlock asks again.
  chrome.storage.session.remove(WEBLN_READ_GRANT_KEY, () => void chrome.runtime.lastError);
  // Tell any open panel/popup to drop to the unlock screen immediately — otherwise
  // it keeps showing whatever was open (e.g. the composer) and only discovers the
  // lock on its next action, which then fails with a "locked" error. `auto` marks an
  // idle-timeout lock (vs. manual lock / wipe / reset, which show their own message)
  // so the panel can toast why it suddenly jumped to the unlock screen.
  chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event: 'locked', auto }).catch(() => {});
}

function bumpAutoLock() {
  sget('sidecar_settings').then(({ sidecar_settings }) => {
    const minutes = resolveSettings(sidecar_settings).autoLockMinutes;
    if (minutes > 0 && !KS.isLocked()) {
      chrome.alarms.create(AUTO_LOCK_ALARM, { delayInMinutes: minutes });
      setIdleDetection(minutes);
      // Using Sidecar means you are here: any away time recorded before now is over. Unless it
      // was already the whole setting, which is left for the check about to run to lock on.
      awayTooLong(minutes).then((over) => {
        if (!over) chrome.storage.session.remove(AWAY_SINCE_KEY, () => void chrome.runtime.lastError);
      }).catch(() => {});
    }
  });
}

// The idle auto-lock measures time away from the computer, not time since Sidecar last
// signed: someone reading in a client for half an hour signs nothing and is still at the
// keyboard. chrome.idle reports the system's own input idle time. The alarm above still
// fires the setting's minutes after Sidecar's last use; it then asks how long the computer
// has been idle, locks if that is the whole setting, and otherwise checks again later.
// The idle and screen-lock events below record when you went away and lock without
// waiting for Sidecar's alarm when they can.
//
// Chrome answers idle questions only up to 4 hours (it clamps the interval), so for the 8-
// and 24-hour settings “idle for 4 hours” is where the away time starts counting, and the
// lock comes when the full setting has passed since then. A locked screen counts as away
// from the moment it locked. Where chrome.idle is missing or fails, the state reads as
// idle for the whole setting, which is the old rule: lock when the alarm fires.
const IDLE_RECHECK_MINUTES = 1;
const IDLE_MAX_SECONDS = 4 * 60 * 60;
const AWAY_SINCE_KEY = 'sidecar_away_since';
// WHY the keystore last locked, for the lock screen: 'manual' (the lock button) or 'auto' (the
// idle timer). Session storage is cleared when the browser closes, so an empty slot on a
// locked panel is how the lock screen knows the browser closed.
const LOCK_REASON_KEY = 'sidecar_lock_reason';
function idleSeconds(minutes) { return Math.min(IDLE_MAX_SECONDS, Math.max(15, Math.round(minutes * 60))); }
function setIdleDetection(minutes) {
  try {
    if (chrome.idle && typeof chrome.idle.setDetectionInterval === 'function') {
      chrome.idle.setDetectionInterval(idleSeconds(minutes));
    }
  } catch (_) { /* no idle events: the alarm still locks */ }
}
function systemIdleState(minutes) {
  return new Promise((resolve) => {
    try {
      if (!chrome.idle || typeof chrome.idle.queryState !== 'function') return resolve(null);
      chrome.idle.queryState(idleSeconds(minutes), (state) => {
        resolve(chrome.runtime.lastError || !state ? null : state);
      });
    } catch (_) { resolve(null); }
  });
}
// Whether the away time on record is already the whole setting. A computer that slept through
// the lock time says “active” on the key press that wakes it, before any timer has run, so
// coming back is not by itself a reason to forget how long you were gone.
async function awayTooLong(minutes, now = Date.now()) {
  const since = (await sgetSession(AWAY_SINCE_KEY))[AWAY_SINCE_KEY];
  return typeof since === 'number' && now - since >= minutes * 60000;
}
// state: 'active' | 'idle' | 'locked', or null when chrome.idle could not say.
async function checkAutoLock(minutes, state, now = Date.now()) {
  if (state === 'active') {
    if (await awayTooLong(minutes, now)) { lockKeystore(true); return; }
    await chrome.storage.session.remove(AWAY_SINCE_KEY);
    chrome.alarms.create(AUTO_LOCK_ALARM, { delayInMinutes: IDLE_RECHECK_MINUTES });
    setIdleDetection(minutes);
    return;
  }
  if (state === null) { lockKeystore(true); return; }
  const stored = (await sgetSession(AWAY_SINCE_KEY))[AWAY_SINCE_KEY];
  // 'idle' means no input for idleSeconds(minutes), so you left at least that long ago.
  const away = Math.min(
    typeof stored === 'number' ? stored : now,
    state === 'idle' ? now - idleSeconds(minutes) * 1000 : now,
  );
  const left = away + minutes * 60000 - now;
  if (left <= 0) { lockKeystore(true); return; }
  await ssetSession({ [AWAY_SINCE_KEY]: away });
  chrome.alarms.create(AUTO_LOCK_ALARM, { delayInMinutes: Math.max(IDLE_RECHECK_MINUTES, left / 60000) });
}
async function onAutoLockAlarm(alarm) {
  // Re-check the live setting at fire time: an alarm armed under an older
  // choice (before the user switched to Never) must not lock.
  const { sidecar_settings } = await sget('sidecar_settings');
  const minutes = resolveSettings(sidecar_settings).autoLockMinutes;
  if (!(minutes > 0)) return;
  // An alarm this late means the computer was asleep. With no screen lock first there is no away
  // time on record, but it was away for at least as long as the alarm is late.
  if (alarm && Date.now() - alarm.scheduledTime >= minutes * 60000) { lockKeystore(true); return; }
  await checkAutoLock(minutes, await systemIdleState(minutes));
}
// 'idle' arrives once the computer has had no input for the detection interval, which
// bumpAutoLock sets to the auto-lock time (at most 4 hours); 'locked' when the screen
// locks. "When browser closes" (0) is left alone: it never locked on a timer.
async function onSystemIdleState(state) {
  if (state !== 'idle' && state !== 'locked' && state !== 'active') return;
  await KS.ensureLoaded(); // the event may be what woke this worker
  if (KS.isLocked()) return;
  const { sidecar_settings } = await sget('sidecar_settings');
  const minutes = resolveSettings(sidecar_settings).autoLockMinutes;
  if (!(minutes > 0)) return;
  if (state === 'active') {
    if (await awayTooLong(minutes)) { lockKeystore(true); return; }
    await chrome.storage.session.remove(AWAY_SINCE_KEY);
    return;
  }
  await checkAutoLock(minutes, state);
}
if (chrome.idle && chrome.idle.onStateChanged) {
  chrome.idle.onStateChanged.addListener((state) => { onSystemIdleState(state).catch(() => {}); });
}

// Reflect an active relax window on the toolbar icon badge (remaining minutes),
// so auto-sign is visible EVEN WHEN THE SIDE PANEL IS CLOSED — the panel's
// bottom bar is the detailed view; the badge is the always-on "something's
// active" signal, and clicking the icon opens the panel to that bar. A 1-min
// alarm ticks the countdown down; both clear when no window is live.
const RELAX_BADGE_ALARM = 'sidecar-relax-badge';
// Settings → Auto-sign with multiple accounts → "Keep a 30-minute timer for each account". Off by default: one
// account signs without asking at a time.
async function relaxPerAccount() {
  return ((await sget('sidecar_settings')).sidecar_settings || {}).relaxPerAccount === true;
}

// SWITCHING ENDS THE 30-MINUTE WINDOWS, wherever it is done from, unless Settings keeps a
// timer for each account (relaxPerAccount, off by default). Two accounts each able to sign
// without asking is how a multi-account client's slot mix-up goes out under the wrong
// account with no card; one at a time, the wrong one still asks. Only on a real change:
// tapping the account already active must not end its window.
async function switchActive(pubkey) {
  const before = await KS.getActivePubkey();
  const state = await KS.setActive(pubkey);
  if (before && before !== pubkey && !(await relaxPerAccount())) await RELAX.revokeAll();
  syncRelaxBadge(); // the badge follows the active account's window
  return state;
}

function syncRelaxBadge() {
  RELAX.active().then(async (grants) => {
    if (grants && grants.length) {
      // The window the panel's bar shows: the active account's, else the one that lapses
      // next (active() sorts soonest-first).
      const shown = RELAX.shownFor(grants, await KS.getActivePubkey().catch(() => null));
      const mins = Math.max(0, Math.round((shown.expiresAt - Date.now()) / 60000));
      chrome.action.setBadgeText({ text: String(mins) });
      chrome.action.setBadgeBackgroundColor({ color: '#cba14e' });
      if (chrome.action.setBadgeTextColor) chrome.action.setBadgeTextColor({ color: '#1a0a33' });
      chrome.alarms.create(RELAX_BADGE_ALARM, { periodInMinutes: 1 });
    } else {
      chrome.action.setBadgeText({ text: '' });
      chrome.alarms.clear(RELAX_BADGE_ALARM);
    }
  }).catch(() => {});
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_LOCK_ALARM) {
    onAutoLockAlarm(alarm).catch(() => {});
  }
  // A relax window expired — RELAX.onAlarm drops the grant and returns true.
  // Alarms persist across a service-worker restart, so this fires even if the
  // worker idled for the whole window.
  else if (RELAX.onAlarm(alarm.name)) {
    syncRelaxBadge(); // a window expired — drop the badge
  }
  // Tick the toolbar countdown down each minute while a window is active.
  else if (alarm.name === RELAX_BADGE_ALARM) syncRelaxBadge();
  // Best-effort heartbeat while the approval queue is non-empty: sweeps expired
  // requests and re-drives the display so nothing stalls if the SW was napping.
  else if (alarm.name === QUEUE_KEEPALIVE_ALARM) driveDisplay();
  // Time-based expiry for remembered seal plaintexts while the worker stays warm.
  // The map dies with the worker; when it is gone the alarm has nothing left to sweep
  // and retires itself instead of ticking forever.
  else if (alarm.name === SEAL_SWEEP_ALARM) {
    sweepSealed();
    if (!sealedText.size) chrome.alarms.clear(SEAL_SWEEP_ALARM);
  }
  // Recovery words the dice page left for the panel and nobody came for: gone at their
  // expiry, not at the browser's close. dice.js sets the alarm when it parks them.
  else if (alarm.name === DICE_WORDS_ALARM) dropExpiredDiceWords().catch(() => {});
});

// ---- recovery words from the dice page ----
// dice.html parks the 24 words in storage.session (memory only, and out of reach of
// content scripts) for the panel, which shows them and adds the account. Ten minutes,
// because rolling takes a while and the panel may have to be unlocked first; the panel
// discards anything older unread. Keep the names in step with dice.js and sidepanel.js.
const DICE_WORDS_KEY = 'sidecar_dice_words';
const DICE_WORDS_TTL = 10 * 60 * 1000;
const DICE_WORDS_ALARM = 'sidecar-dice-words-expiry';
async function dropExpiredDiceWords() {
  const got = await chrome.storage.session.get(DICE_WORDS_KEY);
  const rec = got && got[DICE_WORDS_KEY];
  if (rec && !(Date.now() - (rec.at || 0) < DICE_WORDS_TTL)) await chrome.storage.session.remove(DICE_WORDS_KEY);
}

// ---- step-up PIN gate (reveal nsec/NWC, PIN-confirmed owner ops, change PIN) ----
// The PIN is the keystore's ONE credential, so two rules follow:
//   1. A correct PIN is never refused just because auto-lock fired while a modal
//      was open (the panel can be a beat behind the background's lock state).
//      If the keystore is locked, a verified PIN unlocks it and the operation
//      proceeds — exactly as if it had been typed on the unlock screen. The old
//      behavior ("Keystore is locked" thrown at a correct PIN) forced a manual
//      lock/unlock round trip.
//   2. A wrong PIN here costs the same as a wrong PIN on the unlock screen.
//      Step-up attempts share the persisted unlock guard (escalating delays,
//      self-wipe on the 21st strike) — otherwise VERIFY_PIN / reveal / change-PIN
//      would be unthrottled oracles for brute-forcing the very PIN that guard
//      protects.
// guardPinAttempt wraps any PIN-checking `attempt` (which must throw
// /incorrect .*pin/i on a bad PIN) in that shared accounting. Throws
// human-readable errors — the step-up modals display e.message as-is.
async function guardPinAttempt(attempt) {
  const guard = await loadUnlockGuard();
  const waitMs = unlockDelayMs(guard.fails) - (Date.now() - guard.lastAt);
  if (waitMs > 0) throw Object.assign(new Error('Too many attempts — try again in ' + Math.ceil(waitMs / 1000) + 's'), { errorKey: 'pin-cooldown', errorParams: { seconds: Math.ceil(waitMs / 1000) } });
  let result;
  try {
    result = await attempt();
  } catch (e) {
    if (!/incorrect (current )?pin/i.test(e.message || '')) throw e; // not a PIN verdict (e.g. not initialized)
    const fails = guard.fails + 1;
    if (fails >= MAX_UNLOCK_FAILS) {
      // Final strike: same erase as the unlock screen (in-memory + all persisted data).
      await lockKeystore();
      await new Promise((res) => chrome.storage.local.clear(() => res())); await forgetRecentPeople();
      throw new Error('Too many failed attempts — Sidecar has been erased');
    }
    await saveUnlockGuard({ fails, lastAt: Date.now() });
    const remaining = MAX_UNLOCK_FAILS - fails;
    if (remaining <= 5) {
      throw Object.assign(new Error(e.message + ' — ' + remaining + (remaining === 1 ? ' attempt' : ' attempts') + ' left before Sidecar erases itself'), { errorKey: 'pin-remaining', errorParams: { count: remaining } });
    }
    throw e;
  }
  await clearUnlockGuard();
  return result;
}
async function stepUpPin(pin) {
  if (typeof pin !== 'string' || !pin) throw new Error('PIN required');
  await guardPinAttempt(async () => {
    if (KS.isLocked()) {
      await KS.unlock(pin); // throws 'Incorrect PIN' on a bad one
      await chrome.storage.session.remove(AWAY_SINCE_KEY); // you are here: nothing older counts
      bumpAutoLock();
    } else if (!(await KS.verifyPin(pin))) {
      throw new Error('Incorrect PIN');
    }
  });
}

// `sender` is load-bearing: SIDECAR_GET_NWC gates on it. It has to be threaded
// through from the listener — this function is a top-level declaration, so it
// does NOT close over the listener's `sender`, and reading one here without a
// parameter is a ReferenceError, not an undefined.
async function handleControl(message, sender, sendResponse) {
  try {
    await KS.ensureLoaded(); // reflect a session unlock that survived SW restart
    let result;
    switch (message.type) {
      case 'SIDECAR_CARD_FONT': {
        // The lettering face for a pay card whose theme letters it (Ben Day's Bangers),
        // handed to the content script as bytes, only when such a card opens. The card
        // lives in the page and cannot use a font declared in its own shadow root, and
        // listing the file as web-accessible would let any site fetch it to detect
        // Sidecar. The file is the same one fonts.css loads, public in the repo.
        // A lettered theme's faces, chosen from this fixed list by the theme's name and the
        // face's role, so a page can only ever receive one of these files, never a path it
        // names. A request with no theme or face is from a content script older than the
        // list, which only knew Ben Day's lettering.
        const CARD_FONTS = {
          'ben-day': { lettering: 'fonts/bangers.woff2' },
          turnstile: { lettering: 'fonts/pathway-gothic-one.woff2', figures: 'fonts/archivo-expanded-800.woff2' },
        };
        const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
        const theme = message.theme === undefined ? 'ben-day' : message.theme;
        const face = message.face === undefined ? 'lettering' : message.face;
        if (!own(CARD_FONTS, theme) || !own(CARD_FONTS[theme], face)) throw new Error('No card lettering for that theme');
        const buf = await (await fetch(chrome.runtime.getURL(CARD_FONTS[theme][face]))).arrayBuffer();
        const u8 = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        result = btoa(bin);
        break;
      }
      case 'SIDECAR_GET_STATE':
        result = await KS.getState();
        // With the accounts, so the wallet's row is there from the first paint and not a moment after.
        result.hasWallet = await KS.hasNwc(result.activePubkey).catch(() => false);
        break;
      case 'SIDECAR_ACTIVITY':
        // Panel-side activity (e.g. actively composing a note) counts as use, so
        // re-arm the idle auto-lock timer — otherwise it can fire mid-compose,
        // since typing never round-trips to the background. No-ops when locked or
        // when auto-lock is off/Never (bumpAutoLock guards both).
        bumpAutoLock();
        result = { ok: true };
        break;
      case 'SIDECAR_INIT': {
        result = await KS.initialize(message.pin);
        // A new keystore starts at 30 minutes as an explicit setting (and needs no
        // migration notice) — the "no stored value" state is reserved for keystores
        // that predate the 15-minute default, and stays at 15.
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        await sset({
          sidecar_settings: { autoLockMinutes: NEW_KEYSTORE_AUTO_LOCK_MINUTES, autoLockNoticeShown: true, ...prev },
        });
        bumpAutoLock();
        break;
      }
      case 'SIDECAR_UNLOCK': {
        // CONTRACT: resolves { ok:true, result:{ status } } — it does NOT throw
        // ok:false for a wrong PIN. `status` is one of:
        //   'ok'        → unlocked; result.state is the keystore state
        //   'bad'       → wrong PIN; result.remaining, result.nextWaitMs
        //   'throttled' → in cooldown; result.waitMs, result.remaining
        //   'wiped'     → 21st strike, all data erased
        //   'error'     → unexpected (e.g. keystore not initialized); result.error
        // Every caller must branch on result.status — NOT on the outer `ok`
        // envelope (which is now always true). Callers:
        //   • sidepanel.js  unlock-form submit handler
        //   • sidepanel.js  approval submit (in-panel signing/pay prompt)
        //   • prompt.js     approval popup submit
        // Throttle + auto-wipe are enforced here (trusted context), not the UI.
        const guard = await loadUnlockGuard();
        const waitMs = unlockDelayMs(guard.fails) - (Date.now() - guard.lastAt);
        if (waitMs > 0) {
          result = { status: 'throttled', waitMs, remaining: MAX_UNLOCK_FAILS - guard.fails };
          break;
        }
        try {
          const state = await KS.unlock(message.pin);
          await chrome.storage.session.remove(AWAY_SINCE_KEY); // you are here: nothing older counts
          await clearUnlockGuard();
          bumpAutoLock();
          chrome.storage.local.remove(UPDATED_UNLOCK_KEY).catch(() => {});
          // The mirror of the `locked` broadcast above. Another extension page can be
          // sitting on a locked store waiting to be told otherwise: the expanded composer
          // holds a written note and a Post button it has turned into Unlock, and without
          // this it learns nothing until it is focused. A page that unlocks in the panel
          // beside it is never focused.
          chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event: 'unlocked' }).catch(() => {});
          result = { status: 'ok', state };
        } catch (e) {
          // Only a wrong PIN counts toward the erase. Anything else (no keystore, an account that
          // can't be read) happens however right the PIN is.
          if (!/incorrect (current )?pin/i.test(e.message || '')) { result = { status: 'error', error: e.message }; break; }
          const fails = guard.fails + 1;
          if (fails >= MAX_UNLOCK_FAILS) {
            // Final strike: erase everything (in-memory + all persisted data).
            await lockKeystore();
            await new Promise((res) => chrome.storage.local.clear(() => res())); await forgetRecentPeople();
            result = { status: 'wiped' };
          } else {
            await saveUnlockGuard({ fails, lastAt: Date.now() });
            result = { status: 'bad', remaining: MAX_UNLOCK_FAILS - fails, nextWaitMs: unlockDelayMs(fails) };
          }
        }
        break;
      }
      case 'SIDECAR_LOCK':
        await lockKeystore();
        result = await KS.getState();
        break;
      case 'SIDECAR_FETCH_OG': {
        // Fetch a URL from the SW (no CORS restriction) and parse OG/meta tags.
        // Returns { title, description, image, site } or null on failure.
        const ogTarget = safeFetchUrl(message.url);
        if (!ogTarget) { result = null; break; }
        const ogUrl = ogTarget.href;
        try {
          const resp = await fetch(ogUrl, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
          if (!resp.ok) { result = null; break; }
          // A redirect can bounce a public URL onto the private network; reject if
          // the final response landed on a blocked host.
          const finalUrl = safeFetchUrl(resp.url || ogUrl);
          if (!finalUrl) { result = null; break; }
          const ct = resp.headers.get('content-type') || '';
          if (!ct.includes('text/html')) { result = null; break; }
          const html = await resp.text();
          const pick = (html, ...patterns) => {
            for (const p of patterns) { const m = html.match(p); if (m) return m[1].trim(); }
            return null;
          };
          result = {
            title: pick(html,
              /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"'<>]+)["']/i,
              /<meta[^>]+content=["']([^"'<>]+)["'][^>]+property=["']og:title["']/i,
              /<title[^>]*>([^<]{1,200})<\/title>/i),
            description: pick(html,
              /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"'<>]+)["']/i,
              /<meta[^>]+content=["']([^"'<>]+)["'][^>]+property=["']og:description["']/i,
              /<meta[^>]+name=["']description["'][^>]+content=["']([^"'<>]+)["']/i,
              /<meta[^>]+content=["']([^"'<>]+)["'][^>]+name=["']description["']/i),
            image: pick(html,
              /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"'<>]+)["']/i,
              /<meta[^>]+content=["']([^"'<>]+)["'][^>]+property=["']og:image["']/i),
            site: pick(html,
              /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"'<>]+)["']/i,
              /<meta[^>]+content=["']([^"'<>]+)["'][^>]+property=["']og:site_name["']/i),
          };
          if (!result.title && !result.description) result = null;
        } catch (_) { result = null; }
        break;
      }
      case 'SIDECAR_RESET_ALL':
        // Wipe everything: in-memory keys/session/wallet (lockKeystore) plus all
        // persisted data (keystore, accounts, permissions, relays, settings, site
        // bindings, activity, NWC connections, budgets). Unrecoverable.
        await lockKeystore();
        await new Promise((res) => chrome.storage.local.clear(() => res())); await forgetRecentPeople();
        result = true;
        break;
      case 'SIDECAR_ADD_ACCOUNT':
        if (message.generate) result = await KS.generateAccount(message.name);
        else result = await KS.importSecret(message.secret, message.name);
        break;
      case 'SIDECAR_REMOVE_ACCOUNT': {
        // Removing deletes the only copy of the key on this device, so it takes the PIN, as
        // revealing the key does. Checked here, not in the sheet, so no caller can skip it.
        await stepUpPin(message.pin);
        result = await KS.removeAccount(message.pubkey);
        await PERMS.clearAccount(message.pubkey);
        await BUDGETS.clearAccount(message.pubkey);
        await KINDS.clearAccount(message.pubkey); // and its standing per-kind grants
        await forgetSecretReleases(null, message.pubkey); // and the secrets sites may read back
        await clearSiteAccountsForPubkey(message.pubkey);
        await BASELINE.forget(message.pubkey); // don't leave overwrite baselines behind
        await forgetRecentPeople(message.pubkey); // the people it opened lately
        await new Promise((r) => chrome.storage.local.remove('sidecar_reaction_use:' + message.pubkey, r)); // its quick-reaction row
        { // its Auto Zaps, zap defaults, and what they spent today
          const prev = (await sget('sidecar_settings')).sidecar_settings || {};
          let next = null;
          for (const key of [
            'autoZapBy', 'zapDefaultBy', 'zapMessageBy', 'themeBy', 'seasonalBy', 'defaultClientBy',
            'powBy', 'notifWotFilterBy', 'notifBootstrapOffBy', 'nip65OnlyBy',
          ]) {
            if (prev[key] && Object.prototype.hasOwnProperty.call(prev[key], message.pubkey)) {
              const by = { ...prev[key] };
              delete by[message.pubkey];
              next = { ...(next || prev), [key]: by };
            }
          }
          if (next) await sset({ sidecar_settings: next });
          await recordAutoZap(null);
          const windows = { ...((await sget(AUTOZAP_WINDOW_KEY))[AUTOZAP_WINDOW_KEY] || {}) };
          if (windows[message.pubkey]) { delete windows[message.pubkey]; await sset({ [AUTOZAP_WINDOW_KEY]: windows }); }
        }
        await clearSettingsSyncForPubkey(message.pubkey);
        await changeActivity((acts) => acts.filter((e) => e.pubkey !== message.pubkey));
        break;
      }
      case 'SIDECAR_RENAME_ACCOUNT':
        result = await KS.renameAccount(message.pubkey, message.name);
        break;
      case 'SIDECAR_REORDER_ACCOUNTS':
        result = await KS.reorderAccounts(message.pubkeys);
        break;
      case 'SIDECAR_SET_PROFILE':
        result = await KS.setProfile(message.pubkey, { name: message.name, picture: message.picture, clearName: !!message.clearName });
        break;
      case 'SIDECAR_SET_ACTIVE': {
        result = await switchActive(message.pubkey);
        break;
      }
      case 'SIDECAR_CHANGE_PIN':
        // changePin verifies the old PIN itself (and works from either lock
        // state); guardPinAttempt adds the shared throttle/wipe accounting.
        result = await guardPinAttempt(async () => {
          const wasLocked = KS.isLocked(); // it can lock while the form is open
          const changed = await KS.changePin(message.oldPin, message.newPin);
          if (!wasLocked) return changed;
          // changePin opens the keystore without loading the accounts, which would count as
          // unlocked and sign nothing. Unlock it properly.
          const state = await KS.unlock(message.newPin);
          bumpAutoLock();
          chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event: 'unlocked' }).catch(() => {});
          return state;
        });
        break;
      case 'SIDECAR_VERIFY_PIN':
        // Step-up re-auth for sensitive ops (reveal nsec/NWC, publish profile).
        // A plain wrong PIN keeps the { valid:false } contract; throttle/wipe/
        // near-wipe warnings throw so the modal shows why (callers render e.message).
        try {
          await stepUpPin(message.pin);
          result = { valid: true };
        } catch (e) {
          if ((e.message || '') === 'Incorrect PIN') result = { valid: false };
          else throw e;
        }
        break;
      case 'SIDECAR_REVEAL_NSEC': {
        // Extract private data — always step-up PIN, even while unlocked. If
        // auto-lock won a race with the modal, the verified PIN unlocks instead
        // of the old illogical "correct PIN, but locked" rejection.
        await stepUpPin(message.pin);
        const bytes = await KS.getPrivkey(message.pubkey);
        result = { nsec: self.NostrTools.nip19.nsecEncode(bytes) };
        break;
      }

      // ---- owner actions: sign/encrypt with the ACTIVE account's key ----
      // The panel builds events; signing happens here so the key never leaves the SW.
      case 'SIDECAR_OWNER_SIGN': {
        if (message.pin != null) await stepUpPin(message.pin); // unlocks if auto-lock raced the modal
        else if (KS.isLocked()) throw new Error('Keystore is locked');

        // Fail closed when a first-party caller omits the intended signing account.
        // Without an explicit expectedPubkey / asPubkey, an account switch mid-flight
        // would silently sign and publish the event under whichever account is active.
        const ownerPk = message.asPubkey || message.expectedPubkey;
        if (!ownerPk) throw new Error('Missing expectedPubkey for owner sign');

        // NOTHING WRITTEN IN SIDECAR GOES OUT WITH A KEY IN IT. The pages refuse one that is
        // pasted (secret-guard.js); this is every other way in: typed, in an old draft, or
        // selected on a page. What is meant to hold one is encrypted before it gets here.
        const written = [message.event && message.event.content, ...((message.event && message.event.tags) || []).flat()];
        if (written.some((s) => POLICY.findKeyOrConnection(s))) {
          throw Object.assign(new Error('This event holds a private key or a secret connection'), { errorKey: 'secret-in-event' });
        }

        // THE SAME WIPE CHECK SITES GET. Until this existed, BASELINE.check ran in
        // exactly one place — the NIP-07 request path — so a website publishing a
        // truncating kind 0/3/10000 was always stopped for confirmation while
        // Sidecar's own writes went through unexamined. That is the wrong way
        // round: the whole argument for doing follows and mutes in Sidecar rather
        // than leaving them to a client is that our own path is more careful, and
        // it cannot be more careful while being the one path with no check.
        //
        // Fails CLOSED, unlike the site path. There the verdict feeds a prompt the
        // background is already about to raise; here there is no site, no
        // permission tier and no prompt to attach to, so the signature is refused
        // and the panel is handed the finding to confirm against. A caller that
        // means it comes back with confirmedDestructive.
        if (!message.confirmedDestructive) {
          const finding = await BASELINE.check(ownerPk, message.event);
          if (finding) {
            const err = new Error(finding.message);
            err.destructive = finding;
            throw err;
          }
        }

        // asPubkey signs as an explicitly selected keystore account (composer account
        // picker); expectedPubkey keeps the active-account fail-closed guard (KS.ownerSign).
        result = message.asPubkey
          ? await KS.ownerSignAs(message.event, message.asPubkey)
          : await KS.ownerSign(message.event, message.expectedPubkey);
        // Log intentional Sidecar-authored signatures in Recent activity alongside
        // NIP-07 signatures (skipping background auth / encrypted-draft plumbing and
        // silent background NIP-78 settings syncs).
        const isSilentSettingsSync = isSilentSettingsSyncEvent(result, message);
        if (result && !OWNER_ACTIVITY_SKIP_KINDS.has(result.kind) && !isSilentSettingsSync) {
          try {
            await logActivity({
              ts: Date.now(),
              host: 'Sidecar',
              method: 'signEvent',
              kind: result.kind,
              pubkey: result.pubkey || ownerPk,
              id: typeof result.id === 'string' ? result.id : undefined,
            });
          } catch (_) {}
        }
        // Update the replaceable-event baseline after an owner sign too, so a follow,
        // mute, or profile write made in Sidecar doesn't leave a stale baseline behind.
        if (result && BASELINE.isTracked(result.kind)) {
          try { await BASELINE.record(result.pubkey, result, result.created_at || 0); } catch (_) {}
        }
        // The panel's relay editor signs here. Saving it now keeps a client's next
        // getRelays() current without waiting for the panel's next lookup.
        if (result && result.kind === 10002) await rememberSignedRelayList(result);
        break;
      }
      case 'SIDECAR_OWNER_ENCRYPT': {
        if (KS.isLocked()) throw new Error('Keystore is locked');
        const pk = await KS.getActivePubkey();
        if (message.expectedPubkey && message.expectedPubkey !== pk) throw new Error('Account changed');
        const peer = message.peer || pk; // default: encrypt to self (backups)
        if (sender && typeof sender.frameId === 'number' && sender.frameId !== 0 && peer !== pk) {
          throw new Error('Not allowed from this context');
        }
        const m = message.nip === 44 ? 'nip44.encrypt' : 'nip04.encrypt';
        result = await SIGNER.perform(m, { pubkey: peer, plaintext: message.plaintext }, await KS.getPrivkey(pk), pk);
        break;
      }
      case 'SIDECAR_OWNER_DECRYPT': {
        if (KS.isLocked()) throw new Error('Keystore is locked');
        const pk = await KS.getActivePubkey();
        if (message.expectedPubkey && message.expectedPubkey !== pk) throw new Error('Account changed');
        const peer = message.peer || pk;
        if (sender && typeof sender.frameId === 'number' && sender.frameId !== 0 && peer !== pk) {
          throw new Error('Not allowed from this context');
        }
        const m = message.nip === 44 ? 'nip44.decrypt' : 'nip04.decrypt';
        result = await SIGNER.perform(m, { pubkey: peer, ciphertext: message.ciphertext }, await KS.getPrivkey(pk), pk);
        break;
      }
      case 'SIDECAR_GET_RELAYS':
        result = await getConfiguredRelays();
        break;
      // Extension-only discovery, using the same per-account policy as NIP-07.
      // Include both halves: an account publishes its Blossom list to write relays.
      case 'SIDECAR_GET_ACCOUNT_RELAYS':
        result = await relaysForAccount(message.pubkey || await KS.getActivePubkey());
        break;
      // The highlight popup's passage, and where the active account writes. Extension
      // pages only, like everything outside CONTENT_OK: a page that could read this
      // would learn what you selected on another site.
      case 'SIDECAR_HIGHLIGHT_GET': {
        const hl = await highlightGet(message.id);
        if (!hl) throw new Error('Highlight expired'); // the popup says it in the reader's language
        const pk = await KS.getActivePubkey();
        const map = await relaysForAccount(pk);
        result = { ...hl, relays: Object.keys(map || {}).filter((u) => map[u] && map[u].write !== false) };
        break;
      }
      case 'SIDECAR_HIGHLIGHT_DROP':
        await highlightDrop(message.id);
        result = true;
        break;
      case 'SIDECAR_SET_RELAYS':
        if (message.relays === null) {
          await new Promise((resolve) => chrome.storage.local.remove('sidecar_relays', resolve));
          result = RELAY_POLICY.defaultRelayMap();
        } else {
          await sset({ sidecar_relays: message.relays });
          result = message.relays;
        }
        break;
      case 'SIDECAR_GET_SETTINGS': {
        const raw = (await sget('sidecar_settings')).sidecar_settings || {};
        // autoLockDefaulted: the user has never chosen an auto-lock value, so the
        // resolved 15 minutes is the migration default. The panel uses this to
        // show existing users a one-time notice that auto-lock is now on.
        result = { ...resolveSettings(raw), autoLockDefaulted: !('autoLockMinutes' in raw) };
        break;
      }
      // NIP-65-only is PER ACCOUNT, so it lives in a pubkey-keyed map rather than as a
      // flag on the settings object. Merged here rather than in the panel because
      // SIDECAR_SET_SETTINGS merges shallowly — a panel sending the whole map would
      // clobber other accounts' values, and two panels racing would lose one.
      //
      // It has to be per account because the setting fails closed: an account with no
      // published relay list gets an empty publish set. One global flag would silently
      // stop a second account from posting at all.
      case 'SIDECAR_SET_NIP65_ONLY': {
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.nip65OnlyBy || {}) };
        if (message.on) map[message.pubkey] = true;
        else delete map[message.pubkey];
        await sset({ sidecar_settings: { ...prev, nip65OnlyBy: map } });
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('account', message.pubkey, ['nip65Only']);
        result = { ok: true };
        break;
      }
      // Whether an account with bootstrap relays off still reads its notifications from
      // them. Stored as the accounts that said NO, so absent is on: everyone who had turned
      // bootstrap relays off before this existed gets the coverage back on update. Same
      // shape and reason as SIDECAR_SET_NIP65_ONLY above.
      // Whether the bell sorts by the account's network: { [pubkey]: on }. Edited here
      // for the reason the maps around it are: SIDECAR_SET_SETTINGS merges shallowly, and
      // a panel sending the whole map would overwrite another account's choice.
      case 'SIDECAR_SET_NOTIF_WOT_FILTER': {
        if (!message.pubkey || !/^[0-9a-f]{64}$/.test(message.pubkey)) {
          result = { ok: false, error: 'No account to set this for' };
          break;
        }
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.notifWotFilterBy || {}) };
        map[message.pubkey] = message.on === true;
        await sset({ sidecar_settings: { ...prev, notifWotFilterBy: map } });
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('account', message.pubkey, ['notifWotFilter']);
        result = { ok: true };
        break;
      }
      case 'SIDECAR_SET_NOTIF_BOOTSTRAP': {
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.notifBootstrapOffBy || {}) };
        if (message.on) delete map[message.pubkey];
        else map[message.pubkey] = true;
        await sset({ sidecar_settings: { ...prev, notifBootstrapOffBy: map } });
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('account', message.pubkey, ['notifBootstrapOff']);
        result = { ok: true };
        break;
      }
      // Same shape and the same reason as SIDECAR_SET_NIP65_ONLY above: the map has to be
      // edited in the background, because SIDECAR_SET_SETTINGS merges shallowly and a
      // panel sending the whole map would clobber another account's choice.
      //
      // Absent means "use the global theme", so an account that has never picked one
      // follows the global and changing the global still moves everyone who has not
      // chosen for themselves.
      // PROOF OF WORK IS PER ACCOUNT, in a pubkey-keyed map for the same reason the two
      // below are: SIDECAR_SET_SETTINGS merges shallowly, so a panel sending the whole map
      // would clobber another account's choice and two panels racing would lose one.
      //
      // It has to be per account because what it costs is a judgment about one identity.
      // A public account that relays throttle is worth 22 bits a post; the account used
      // twice a week is not, and one global number cannot be right for both.
      //
      // ABSENT MEANS OFF, and the bits are the whole value: there is no separate enabled
      // flag to fall out of step with the level. Pinned to the four rungs here rather than
      // only where the chip is drawn, because this is the number the miner then trusts and
      // an arbitrary one is a mine that either costs nothing or never finishes.
      case 'SIDECAR_SET_POW': {
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.powBy || {}) };
        const bits = Number(message.bits);
        if (POW_BITS.includes(bits)) map[message.pubkey] = bits;
        else delete map[message.pubkey];
        await sset({ sidecar_settings: { ...prev, powBy: map } });
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('account', message.pubkey, ['powBits']);
        result = { ok: true };
        break;
      }
      case 'SIDECAR_SET_THEME_FOR': {
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.themeBy || {}) };
        if (message.theme) map[message.pubkey] = message.theme;
        else delete map[message.pubkey];
        await sset({ sidecar_settings: { ...prev, themeBy: map } });
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('account', message.pubkey, ['theme']);
        result = { ok: true };
        break;
      }
      // A special edition worn over this account's own theme (seasons.js), or taken off
      // with an empty theme. Kept apart from themeBy so the account's own choice is still
      // there when the season ends, and validated against the list so nothing but an
      // edition's key can be stored here. Stored as the season it was put on in
      // ("sleepy-hollow:2026"), so it never comes back by itself next year.
      case 'SIDECAR_SET_SEASONAL_FOR': {
        if (message.theme && !SidecarSeasons.isSeasonal(message.theme)) throw new Error('Not a special edition');
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const season = message.theme ? SidecarSeasons.seasonId(message.theme, SidecarSeasons.now(prev)) : null;
        if (message.theme && !season) throw new Error('That special edition is out of season');
        const map = { ...(prev.seasonalBy || {}) };
        if (message.theme) map[message.pubkey] = season;
        else delete map[message.pubkey];
        await sset({ sidecar_settings: { ...prev, seasonalBy: map } });
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('account', message.pubkey, ['seasonal']);
        result = { ok: true };
        break;
      }
      // Same again, and additive for the same reason: an account that never picks a client
      // keeps following defaultClient.
      case 'SIDECAR_SET_CLIENT_FOR': {
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.defaultClientBy || {}) };
        if (message.client) map[message.pubkey] = message.client;
        else delete map[message.pubkey]; // back to following the global
        await sset({ sidecar_settings: { ...prev, defaultClientBy: map } });
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('account', message.pubkey, ['defaultClient']);
        result = { ok: true };
        break;
      }
      // The user's own clients (settings.customClients), written from Settings → Apps &
      // browsing. Same read-modify-write-here rule as SIDECAR_SET_CLIENT_FOR: a panel
      // sending the whole map would clobber a client another panel added a moment ago.
      // The panel owns the trust boundary — it reads the links the user pasted and the
      // user confirms what it found — and the key is derived here from the note link's
      // host, so a custom entry can never shadow a built-in key. replaceKey carries an
      // edit whose host moved: the old entry goes, and the choices that named it come
      // back to the default rather than waiting to snap to the new client nobody chose.
      case 'SIDECAR_SET_CUSTOM_CLIENT': {
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.customClients || {}) };
        const key = 'custom:' + new URL(message.url).host;
        const moved = message.replaceKey && message.replaceKey !== key;
        if (moved) delete map[message.replaceKey];
        // How each address is written, from the links the user pasted. Only a form the
        // opener knows is kept: an unknown one would pass addresses through untouched,
        // which is the right failure, but a stored value should still be one we wrote.
        const entry = { label: message.label, url: message.url, profile: message.profile };
        if (CUSTOM_NOTE_FORMS.includes(message.urlForm)) entry.urlForm = message.urlForm;
        if (CUSTOM_PROFILE_FORMS.includes(message.profileForm)) entry.profileForm = message.profileForm;
        map[key] = entry;
        const next = { ...prev, customClients: map };
        if (moved) scrubClientChoice(next, message.replaceKey);
        await sset({ sidecar_settings: next });
        refreshReplyPageMenu();
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('app', null, ['customClients']);
        result = { ok: true, key };
        break;
      }
      case 'SIDECAR_REMOVE_CUSTOM_CLIENT': {
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.customClients || {}) };
        delete map[message.key];
        const next = { ...prev, customClients: map };
        scrubClientChoice(next, message.key);
        await sset({ sidecar_settings: next });
        refreshReplyPageMenu();
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('app', null, ['customClients']);
        result = { ok: true };
        break;
      }
      // The zap amount offered as the fourth preset, PER ACCOUNT. A brand account tipping
      // in hundreds and a personal one in tens is the normal case, and one global number
      // made the second borrow the first's habit.
      //
      // Merged here rather than in the panel for the same reason as the map above:
      // SIDECAR_SET_SETTINGS merges shallowly, so a panel sending the whole map would
      // clobber another account's amount and two panels racing would lose one.
      //
      // Clamped where it is STORED as well as where it is typed. The panel clamps on read
      // too, but this is the value every zap form then offers, and a number that reached
      // storage by any other route should not be able to sit in front of a Send button.
      case 'SIDECAR_SET_AUTOZAP_FOR': {
        // THIS ACCOUNT's Auto Zaps, and nobody else's. Fails closed without a pubkey, as
        // the zap amount does. The limits are held under their ceilings here, not just in
        // the panel that draws the inputs: this is the value every payment gate trusts.
        if (!message.pubkey || !/^[0-9a-f]{64}$/.test(message.pubkey)) {
          result = { ok: false, error: 'No account to set Auto Zaps for' };
          break;
        }
        await autoZapMigrated;
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const by = { ...(prev.autoZapBy || {}) };
        const perZap = Math.min(Math.max(1, Number(message.perZap) || 1), AUTOZAP_ABS_MAX);
        const daily = Math.min(Math.max(perZap, Number(message.daily) || perZap * AUTOZAP_DAILY_MULTIPLE), AUTOZAP_ABS_DAILY_MAX);
        by[message.pubkey] = { on: message.on === true, perZap, daily };
        const merged = { ...prev, autoZapBy: by };
        await sset({ sidecar_settings: merged });
        pushPageSettings(merged);
        result = { ok: true };
        break;
      }
      // "Show tab" on an approval card: the tab that asked, brought to the front with its
      // window. Extension pages only (it is not in CONTENT_OK).
      case 'SIDECAR_SHOW_TAB': {
        const id = Number(message.tabId);
        const tab = Number.isInteger(id) ? await chrome.tabs.get(id).catch(() => null) : null;
        if (!tab) { result = { ok: false, error: 'That tab is closed' }; break; }
        await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        const win = await chrome.windows.get(tab.windowId).catch(() => null);
        await chrome.windows.update(tab.windowId, win && win.state === 'minimized' ? { state: 'normal', focused: true } : { focused: true }).catch(() => {});
        result = { ok: true };
        break;
      }
      case 'SIDECAR_SET_ZAP_DEFAULT_FOR': {
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.zapDefaultBy || {}) };
        const sats = Math.min(Math.max(1, Math.floor(Number(message.sats) || 0)), ZAP_DEFAULT_ABS_MAX);
        // FAILS CLOSED without a pubkey. There is no global for this any more — an amount
        // set for one account leaking into every other one is what the old
        // settings.defaultZapSats fallback did, and it was reported — so a write with
        // nobody to attribute it to is refused rather than parked somewhere shared.
        if (!message.pubkey) {
          result = { ok: false, error: 'No account to set a zap amount for' };
          break;
        }
        if (message.sats) {
          map[message.pubkey] = sats;
          await sset({ sidecar_settings: { ...prev, zapDefaultBy: map } });
        } else {
          // Falsy sats clears the entry rather than storing a zero, so the account goes
          // back to the built-in 21 — the same clearing shape the maps above use.
          delete map[message.pubkey];
          await sset({ sidecar_settings: { ...prev, zapDefaultBy: map } });
        }
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('account', message.pubkey, ['defaultZapSats']);
        result = { ok: true };
        break;
      }
      case 'SIDECAR_SET_ZAP_MESSAGE_FOR': {
        if (!message.pubkey || !/^[0-9a-f]{64}$/.test(message.pubkey)) {
          result = { ok: false, error: 'No account to set a zap message for' };
          break;
        }
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const map = { ...(prev.zapMessageBy || {}) };
        const clean = sanitizeZapMessage(message.message);
        if (clean) map[message.pubkey] = clean;
        else delete map[message.pubkey];
        await sset({ sidecar_settings: { ...prev, zapMessageBy: map } });
        if (typeof markSettingsSyncDirty === 'function') await markSettingsSyncDirty('account', message.pubkey, ['defaultZapMessage']);
        result = { ok: true, message: clean };
        break;
      }
      case 'SIDECAR_SET_SETTINGS': {
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const merged = { ...prev, ...message.settings };
        // Auto Zaps are set per account (SIDECAR_SET_AUTOZAP_FOR), never through here: a
        // panel sending the whole map would overwrite another account's.
        delete merged.autoZapBy;
        if (prev.autoZapBy) merged.autoZapBy = prev.autoZapBy;
        if (message.settings && ('replyMode' in message.settings || 'replyInOverlay' in message.settings)) {
          const prevMode = resolveReplyMode(prev);
          const nextMode = 'replyMode' in message.settings
            ? resolveReplyMode(merged)
            : (message.settings.replyInOverlay === false ? 'panel' : 'overlay');
          merged.replyMode = nextMode;
          merged.replyInOverlay = nextMode === 'overlay';
          replyModePref = nextMode;
          if ((prevMode === 'off') !== (nextMode === 'off')) {
            if (nextMode === 'off') {
              for (const tid of [...activeOverlayFrames.keys()]) hideOverlayInTab(tid);
            }
            createPayMenu();
          }
        }
        if (message.settings && 'largeSendSats' in message.settings) {
          merged.largeSendSats = largeSendLimit(message.settings);
        }
        await sset({ sidecar_settings: merged });
        if (merged.language !== prev.language) {
          await self.SidecarI18n.reload();
          createPayMenu();
        }
        // Apply an auto-lock change immediately: drop any alarm armed under the
        // old value, then re-arm from the new one (no-op when Never or locked).
        // Without this the change only took effect on the next sign/pay/unlock —
        // enabling auto-lock and walking away would never actually lock.
        if (message.settings && 'autoLockMinutes' in message.settings) {
          await chrome.alarms.clear(AUTO_LOCK_ALARM);
          bumpAutoLock();
        }
        // Turning "Keep a 30-minute timer for each account" off leaves the active account's windows
        // and ends the rest, so the one-account rule holds from that moment.
        if (prev.relaxPerAccount === true && merged.relaxPerAccount !== true) {
          await RELAX.revokeOtherAccounts(await KS.getActivePubkey());
          syncRelaxBadge();
        }
        // Push the pay-pill setting to content scripts so it toggles live.
        pushPageSettings(merged);
        if (message.settings && typeof markSettingsSyncDirty === 'function') {
          const changedKeys = Object.keys(message.settings);
          if (changedKeys.some((k) => SYNCED_APP_SETTING_KEYS.has(k))) {
            const hasAcct = changedKeys.includes('theme') || changedKeys.includes('defaultClient');
            await markSettingsSyncDirty(hasAcct ? 'both' : 'app', null, changedKeys);
          }
        }
        result = merged;
        break;
      }
      case 'SIDECAR_GET_SETTINGS_SYNC': {
        result = await getSettingsSyncState();
        result.sessionId = await getSettingsSyncSessionId();
        break;
      }
      case 'SIDECAR_UPDATE_SETTINGS_SYNC': {
        if (message.markAccountDirty && message.pubkey && /^[0-9a-f]{64}$/.test(message.pubkey)) {
          const keys = Array.isArray(message.changedKeys) ? message.changedKeys : ['reactionUse'];
          await markSettingsSyncDirty('account', message.pubkey, keys);
          result = await getSettingsSyncState();
          break;
        }
        const st = await getSettingsSyncState();
        if (typeof message.enabled === 'boolean') st.enabled = message.enabled;
        if (typeof message.noticeShown === 'boolean') st.noticeShown = message.noticeShown;
        const pk = message.pubkey && /^[0-9a-f]{64}$/.test(message.pubkey) ? message.pubkey : null;
        if (pk) {
          if (typeof message.dirty === 'boolean') st.dirty[pk] = message.dirty;
          // A push clears dirty only if nothing was edited while it was in flight.
          if (Number.isFinite(message.clearDirtyIfSeq) && (Number(st.writeSeq[pk]) || 0) === message.clearDirtyIfSeq) {
            st.dirty[pk] = false;
          }
          adoptSettingsSyncStamps(st, pk, message.appFieldAt, message.accountFieldAt);
          if ('lastSyncedAt' in message) {
            if (message.lastSyncedAt) st.lastSyncedAt[pk] = Number(message.lastSyncedAt) || 0;
            else delete st.lastSyncedAt[pk];
          }
          if ('lastPullAt' in message) {
            if (message.lastPullAt) st.lastPullAt[pk] = Number(message.lastPullAt) || 0;
            else delete st.lastPullAt[pk];
          }
          if ('lastRemote' in message) {
            if (message.lastRemote) st.lastRemote[pk] = message.lastRemote;
            else delete st.lastRemote[pk];
          }
        }
        if (message.bumpTimestamps && pk) {
          const now = Math.floor(Date.now() / 1000);
          st.appUpdatedAt = Math.max(now, (st.appUpdatedAt || 0) + 1);
          st.accountUpdatedAt[pk] = Math.max(now, (Number(st.accountUpdatedAt[pk]) || 0) + 1);
        }
        await sset({ [SETTINGS_SYNC_KEY]: st });
        result = st;
        break;
      }
      case 'SIDECAR_APPLY_SYNCED_SETTINGS': {
        const pk = message.pubkey;
        if (!pk || !/^[0-9a-f]{64}$/.test(pk)) {
          result = { ok: false, error: 'No account to restore settings for' };
          break;
        }
        const prev = (await sget('sidecar_settings')).sidecar_settings || {};
        const merged = { ...prev };
        let touchedSettings = false;
        let customClientsChanged = false;
        if (message.appPatch && typeof message.appPatch === 'object') {
          for (const [k, v] of Object.entries(message.appPatch)) {
            if (!SYNCED_APP_SETTING_KEYS.has(k) && k !== 'replyInOverlay') continue;
            merged[k] = v;
            touchedSettings = true;
            if (k === 'customClients') customClientsChanged = true;
          }
          if ('replyMode' in message.appPatch) {
            const prevMode = resolveReplyMode(prev);
            const nextMode = resolveReplyMode(merged);
            merged.replyMode = nextMode;
            merged.replyInOverlay = nextMode === 'overlay';
            replyModePref = nextMode;
            if ((prevMode === 'off') !== (nextMode === 'off')) {
              if (nextMode === 'off') {
                for (const tid of [...activeOverlayFrames.keys()]) hideOverlayInTab(tid);
              }
              createPayMenu();
            }
          }
          if ('largeSendSats' in message.appPatch) {
            merged.largeSendSats = largeSendLimit(merged);
          }
        }
        if (message.accountPatch && typeof message.accountPatch === 'object') {
          const ap = message.accountPatch;
          const setOrDel = (mapKey, val, keepFn) => {
            const map = { ...(merged[mapKey] || {}) };
            if (keepFn(val)) map[pk] = val;
            else delete map[pk];
            merged[mapKey] = map;
            touchedSettings = true;
          };
          if ('theme' in ap) setOrDel('themeBy', ap.theme, (v) => typeof v === 'string' && !!v);
          if ('seasonal' in ap) setOrDel('seasonalBy', ap.seasonal, (v) => typeof v === 'string' && !!v);
          if ('defaultClient' in ap) setOrDel('defaultClientBy', ap.defaultClient, (v) => typeof v === 'string' && !!v);
          if ('defaultZapSats' in ap) setOrDel('zapDefaultBy', ap.defaultZapSats, (v) => Number.isFinite(v) && v >= 1);
          if ('defaultZapMessage' in ap) {
            const clean = sanitizeZapMessage(ap.defaultZapMessage);
            setOrDel('zapMessageBy', clean, (v) => !!v);
          }
          if ('powBits' in ap) setOrDel('powBy', ap.powBits, (v) => POW_BITS.includes(Number(v)));
          if ('notifWotFilter' in ap) {
            const map = { ...(merged.notifWotFilterBy || {}) };
            map[pk] = ap.notifWotFilter === true;
            merged.notifWotFilterBy = map;
            touchedSettings = true;
          }
          if ('notifBootstrapOff' in ap) setOrDel('notifBootstrapOffBy', ap.notifBootstrapOff === true, (v) => v === true);
          if ('nip65Only' in ap) setOrDel('nip65OnlyBy', ap.nip65Only === true, (v) => v === true);
        }
        if (touchedSettings) {
          // Never touch Auto Zaps during remote sync restore.
          delete merged.autoZapBy;
          if (prev.autoZapBy) merged.autoZapBy = prev.autoZapBy;
          await sset({ sidecar_settings: merged });
          if (merged.language !== prev.language) {
            await self.SidecarI18n.reload();
            createPayMenu();
          }
          if (customClientsChanged) refreshReplyPageMenu();
          if (merged.autoLockMinutes !== prev.autoLockMinutes) {
            await chrome.alarms.clear(AUTO_LOCK_ALARM);
            bumpAutoLock();
          }
          if (prev.relaxPerAccount === true && merged.relaxPerAccount !== true) {
            await RELAX.revokeOtherAccounts(await KS.getActivePubkey());
            syncRelaxBadge();
          }
          pushPageSettings(merged);
        }
        if (message.reactionUse && typeof message.reactionUse === 'object') {
          await sset({ ['sidecar_reaction_use:' + pk]: message.reactionUse });
        }
        const st = await getSettingsSyncState();
        if (Number.isFinite(message.nextAppUpdatedAt) && message.nextAppUpdatedAt > (st.appUpdatedAt || 0)) {
          st.appUpdatedAt = message.nextAppUpdatedAt;
        }
        if (Number.isFinite(message.nextAccountUpdatedAt) && message.nextAccountUpdatedAt > (Number(st.accountUpdatedAt[pk]) || 0)) {
          st.accountUpdatedAt[pk] = message.nextAccountUpdatedAt;
        }
        if ('lastRemote' in message) {
          if (message.lastRemote) st.lastRemote[pk] = message.lastRemote;
          else delete st.lastRemote[pk];
        }
        adoptSettingsSyncStamps(st, pk, message.appFieldAt, message.accountFieldAt);
        if (message.lastPullAt) st.lastPullAt[pk] = Number(message.lastPullAt) || 0;
        if (message.lastSyncedAt) st.lastSyncedAt[pk] = Number(message.lastSyncedAt) || 0;
        if (message.clearDirty) st.dirty[pk] = false;
        if (typeof message.noticeShown === 'boolean') st.noticeShown = message.noticeShown;
        await sset({ [SETTINGS_SYNC_KEY]: st });
        result = { ok: true, settings: merged, sync: st };
        break;
      }
      case 'SIDECAR_GET_PERMISSIONS':
        result = await PERMS.getAll(await KS.getActivePubkey());
        break;
      case 'SIDECAR_GET_KIND_GRANTS':
        // The active account's standing per-kind grants (#482), for the site
        // rows in the Activity tab to list and revoke.
        result = await KINDS.listFor(await KS.getActivePubkey());
        break;
      case 'SIDECAR_REMOVE_KIND_GRANT':
        // (host, pubkey, kind, d): the module's order. The other calls below take (pubkey, host),
        // which is how this one came to be written the wrong way round and revoke nothing.
        await KINDS.revoke(message.host, await KS.getActivePubkey(), message.kind, message.d);
        result = true;
        break;
      case 'SIDECAR_SET_LEVEL': {
        // The active account's tier, unless the caller names another: a tier belongs to an
        // (account, host) pair, and the shared-site sheet sets one per signed-in account
        // without making the user switch accounts first. A named account must exist: a
        // tier written for a key Sidecar does not hold would sit in storage unreachable.
        let target = await KS.getActivePubkey();
        if (message.pubkey != null) {
          if (!(await KS.hasAccount(message.pubkey))) throw new Error('Unknown account');
          target = message.pubkey;
        }
        result = await PERMS.setLevel(target, message.host, message.level);
        // A blocked site loses the secrets it was allowed to read back (SECRET_RELEASE_KEY).
        if (message.level === 'blocked') await forgetSecretReleases(message.host, target);
        break;
      }
      case 'SIDECAR_GET_SITE_LEVELS': {
        // pubkey -> tier, for each account signed in on this host (a deleted account is
        // already left out), so the shared-site sheet can show every account's tier.
        const levels = {};
        for (const pk of await getAuthorizedAccounts(message.host)) levels[pk] = await PERMS.getLevel(pk, message.host);
        result = levels;
        break;
      }
      case 'SIDECAR_REMOVE_HOST':
        // Every account's, not only the active one's: the site is what is being forgotten.
        for (const { pubkey } of (await KS.getState()).accounts) await revokeSiteForAccount(message.host, pubkey);
        result = await PERMS.getAll(await KS.getActivePubkey());
        await clearSiteAccount(message.host); // forget the binding so a re-login can pick a new account
        await clearAuthorizedForHost(message.host); // and the shared-identity history
        await clearAlwaysActiveHost(message.host); // and any standing instruction to skip the check
        await clearInvoicesDisabled(message.host); // and any per-site invoice opt-out
        forgetStandingApprovals(message.host); // and the short in-memory approve windows
        await clearApproveCountsForHost(message.host); // and the tally that earns the graduated row
        await forgetSecretReleases(message.host); // and the secrets it may read back without a card
        await RELAX.revokeForHost(message.host); // and a timed Auto-sign window, which outlived the forget
        syncRelaxBadge();
        break;
      case 'SIDECAR_GET_SITE_BINDINGS':
        result = await getAllSiteAccounts();
        break;
      case 'SIDECAR_GET_ALWAYS_ACTIVE':
        // host -> true for hosts where the user has opted out of the shared-identity
        // confirm. Read by the Activity tab to draw the toggle in its true state.
        result = await getAllAlwaysActive();
        break;
      case 'SIDECAR_SET_ALWAYS_ACTIVE':
        await setAlwaysActiveHost(message.host, message.on === true);
        result = true;
        break;
      case 'SIDECAR_GET_INVOICES_DISABLED':
        result = await getAllInvoicesDisabled();
        break;
      case 'SIDECAR_SET_INVOICES_DISABLED':
        await setInvoicesDisabled(message.host, message.disabled === true);
        result = true;
        break;
      case 'SIDECAR_GET_SITE_AUTHORIZED':
        // host -> [pubkeys that have signed in there]; a host with 2+ is "shared".
        result = await getAllAuthorized();
        break;
      case 'SIDECAR_REMOVE_SITE_ACCOUNT':
        // Drop one account from a host's authorized set (e.g. "I don't use this
        // account here anymore"). Collapsing back to one account stops the
        // shared-identity confirms. If it was the current binding, forget that too
        // so the next login re-pairs cleanly.
        await revokeSiteForAccount(message.host, message.pubkey);
        syncRelaxBadge();
        await removeAuthorizedAccount(message.host, message.pubkey);
        if ((await getSiteAccount(message.host)) === message.pubkey) {
          await clearSiteAccount(message.host);
        }
        result = true;
        break;
      case 'SIDECAR_CLEAR_BINDING':
        // Detach only the account binding (leaves the bound account's
        // permissions intact) so a re-login on that site picks a new account.
        await clearSiteAccount(message.host);
        result = true;
        break;
      case 'SIDECAR_FORGET_ALL_SITES':
        // The bulk "Forget all sites" (Activity tab) — one sweep of every
        // host↔identity record that pane exists to show: permission tiers for
        // every account, account bindings, shared-identity history, and the site
        // rows of the activity log (audit M6/S2 — otherwise these are permanent,
        // and the site maps are uncapped). Accounts, keys, wallets, and compose
        // drafts are not touched; the next visit to any site starts from a clean
        // ask. The log is cleared for ALL accounts, unlike the per-account Clear
        // history button, because every row in it is a site record.
        await PERMS.clearAll();
        await KINDS.clearAll();
        await BUDGETS.clearAll();
        await ssetSession({ [WEBLN_READ_GRANT_KEY]: {} });
        await sset({ [SITE_ACCTS_KEY]: {}, [SITE_AUTHZ_KEY]: {}, [SITE_ALWAYS_ACTIVE_KEY]: {}, [SITE_INVOICES_DISABLED_KEY]: {}, [SECRET_RELEASE_KEY]: {} });
        await changeActivity(() => []);
        // The short approve windows end with everything else: the in-memory app-data,
        // decrypt and login-burst windows, and any timed Auto-sign window.
        contentGrants.clear();
        decryptGrants.clear();
        pubkeyGrants.clear();
        await clearAllApproveCounts(); // and every tally that earns the graduated row
        await RELAX.revokeAll();
        syncRelaxBadge();
        result = true;
        break;
      // The page-invoice card asks before it appears: is this invoice simply the one
      // for a zap the user already authorized here? Jumble and other Bitcoin Connect
      // clients render a QR rather than calling window.webln, so the card — not the
      // approval prompt — is what stands between picking an amount and paying. When
      // the invoice matches a zap request signed moments ago on this same host and
      // account, for this exact amount, and the auto-zap caps allow it, there is
      // nothing left to confirm: pay it and let the card stay away.
      //
      // Peek rather than claim — payInvoiceCore does the real, single-use claim, and
      // consuming the record here would make it prompt instead.
      case 'SIDECAR_GET_ACTIVITY': {
        const me = await KS.getActivePubkey();
        const all = (await sget(ACTIVITY_KEY))[ACTIVITY_KEY] || [];
        result = all.filter((e) => e.pubkey === me);
        break;
      }
      case 'SIDECAR_CLEAR_ACTIVITY': {
        const me = await KS.getActivePubkey();
        await changeActivity((all) => all.filter((e) => e.pubkey !== me));
        result = [];
        break;
      }
      // Encrypted local stores (drafts, pay-meta). Extension-page only by virtue
      // of the sender gate — a web page must never read or plant either.
      case 'SIDECAR_SECRET_GET':
        result = await secretGet(message.store);
        break;
      case 'SIDECAR_SECRET_SET':
        await secretPut(message.store, message.value);
        result = true;
        break;
      case 'SIDECAR_CLAIM_REPLY_OVERLAY': {
        const tabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
        if (tabId == null) throw new Error('No tab for reply overlay');
        const rec = await overlayTake(String(message.token || ''));
        if (!rec || rec.tabId !== tabId) throw new Error('Invalid or expired reply overlay token');
        await overlayFrameSet(tabId, {
          frameId: sender.frameId || 0,
          documentId: sender.documentId || null,
          replyId: null,
          note: null,
          at: Date.now(),
        });
        result = { text: rec.text || '', event: rec.event || null, fromPage: !!rec.fromPage, quote: !!rec.quote };
        break;
      }
      case 'SIDECAR_REGISTER_REPLY_OVERLAY_SLOT': {
        const tabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
        if (tabId != null && !activeOverlayFrames.has(tabId)) await overlayFramesLoad();
        const entry = tabId != null ? activeOverlayFrames.get(tabId) : null;
        const rid = typeof message.replyId === 'string' && /^[0-9a-f]{64}$/i.test(message.replyId)
          ? message.replyId.toLowerCase() : null;
        if (entry && entry.frameId === (sender.frameId || 0)) {
          entry.replyId = rid;
          entry.note = noteStamp(message.note);
          await overlayFramesSave();
        }
        result = true;
        break;
      }
      case 'SIDECAR_CLOSE_REPLY_OVERLAY': {
        const tabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
        hideOverlayInTab(tabId);
        result = true;
        break;
      }
      case 'SIDECAR_EXPAND_REPLY_OVERLAY': {
        const tabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
        const winId = sender && sender.tab && sender.tab.windowId != null ? sender.tab.windowId : null;
        const tabIdx = sender && sender.tab && typeof sender.tab.index === 'number' ? sender.tab.index + 1 : undefined;
        hideOverlayInTab(tabId);
        const rid = typeof message.replyId === 'string' && /^[0-9a-f]{64}$/i.test(message.replyId)
          ? message.replyId.toLowerCase() : null;
        const showDrafts = message.showDrafts === true;
        // A quote written over the page is a note set aside; the tab brings it into the note slot.
        const note = noteStamp(message.note);
        const url = chrome.runtime.getURL('compose.html')
          + (showDrafts ? '#drafts' : rid ? '?reply=' + rid : note ? '?note=' + note : '');
        let opened = false;
        if (chrome.runtime && typeof chrome.runtime.getContexts === 'function') {
          const base = chrome.runtime.getURL('compose.html');
          const ctxs = await chrome.runtime.getContexts({ contextTypes: ['TAB'] }).catch(() => []);
          const existing = (ctxs || []).find((c) => {
            if (!c || !c.documentUrl || c.tabId == null || c.tabId < 0) return false;
            if (typeof c.frameId === 'number' && c.frameId !== 0) return false;
            if (c.documentUrl.split(/[?#]/)[0] !== base) return false;
            try { if (new URL(c.documentUrl).searchParams.get('overlay') === '1') return false; } catch (_) {}
            return true;
          });
          if (existing) {
            let into = existing.windowId;
            if (winId != null && existing.windowId !== winId && chrome.tabs && chrome.tabs.move) {
              try { await chrome.tabs.move(existing.tabId, { windowId: winId, index: -1 }); into = winId; } catch (_) {}
            }
            if (chrome.tabs && chrome.tabs.update) {
              try { await chrome.tabs.update(existing.tabId, { active: true }); } catch (_) {}
            }
            if (into != null && chrome.windows && chrome.windows.update) {
              try { await chrome.windows.update(into, { focused: true }); } catch (_) {}
            }
            try { chrome.runtime.sendMessage({ type: 'SIDECAR_COMPOSE_OPEN', replyId: rid, note, showDrafts, reload: true }, () => void chrome.runtime.lastError); } catch (_) {}
            opened = true;
          }
        }
        if (!opened && chrome.tabs && typeof chrome.tabs.create === 'function') {
          const createOpts = { url, active: true };
          if (winId != null) createOpts.windowId = winId;
          if (tabIdx != null) createOpts.index = tabIdx;
          await chrome.tabs.create(createOpts);
        }
        result = true;
        break;
      }
      case 'SIDECAR_CLOSE_REPLY_OVERLAY_FOR_SLOT': {
        const want = typeof message.replyId === 'string' && /^[0-9a-f]{64}$/i.test(message.replyId)
          ? message.replyId.toLowerCase() : null;
        const wantNote = noteStamp(message.note);
        if (want || wantNote) {
          if (!overlayFramesHydrated) await overlayFramesLoad();
          for (const [tid, entry] of [...activeOverlayFrames.entries()]) {
            if (entry && ((want && entry.replyId === want) || (wantNote && entry.note === wantNote))) hideOverlayInTab(tid);
          }
        }
        result = true;
        break;
      }
      // ---- QR scan hand-off (see the qrSecret notes above) ----
      case 'SIDECAR_OPEN_QR_SCANNER': {
        // Its own window, NOT the shared approval popup — reusing popupWindowId
        // would let a scan and a signing prompt evict each other. ?mode=address
        // flips the scanner from backup-sheet keys to receive QRs (the rescue
        // sweep's destination); scan-qr.js reads the query string.
        const query = message.mode === 'address' ? '?mode=address' : '';
        // A new destination scan starts empty: a value an earlier scan parked
        // and nobody claimed must not fill this one's field.
        if (message.mode === 'address') qrScan = null;
        await new Promise((res) => {
          chrome.windows.create(
            { url: chrome.runtime.getURL('scan-qr.html') + query, type: 'popup', width: 420, height: 560, focused: true },
            () => { void chrome.runtime.lastError; res(); }
          );
        });
        result = { ok: true };
        break;
      }
      case 'SIDECAR_QR_SECRET':
        // Parked here rather than broadcast: sendMessage with no target fans out to
        // every extension context, and an nsec must not rely on ours being the only
        // listener. Rejected unless it decodes as a key.
        if (typeof message.value === 'string' && /^(nsec|ncryptsec)1[a-z0-9]{20,}$/i.test(message.value.trim())) {
          qrSecret = { value: message.value.trim().toLowerCase(), at: Date.now() };
          result = { ok: true };
        } else {
          result = { ok: false };
        }
        break;
      case 'SIDECAR_QR_SECRET_CLAIM': {
        // Single-use AND time-boxed: read out, then clear unconditionally, so a
        // stale value can never be claimed twice.
        const parked = qrSecret;
        qrSecret = null;
        const fresh = parked && Date.now() - parked.at <= QR_SECRET_TTL_MS;
        result = { value: fresh ? parked.value : null };
        break;
      }
      // The scanner's ADDRESS mode (scan-qr.html?mode=address): the rescue
      // sweep card fills its destination from any wallet's receive QR. Raw
      // text on purpose — bitcoin: URIs, bare addresses, whatever the wallet
      // encodes; the panel does the parsing and shows what it made of it. Not
      // in CONTENT_OK, so the sender gate already confines this to our pages.
      case 'SIDECAR_QR_SCAN':
        // Never a key: a backup sheet scanned here by mistake would land in the
        // destination field, on screen, which is everything the key scan's own
        // one-claim parking exists to prevent.
        if (typeof message.value === 'string' && message.value.trim() && message.value.length <= 500 &&
            !/(?:nsec|ncryptsec)1[a-z0-9]{20,}/i.test(message.value)) {
          qrScan = { value: message.value.trim(), at: Date.now() };
          result = { ok: true };
        } else {
          result = { ok: false };
        }
        break;
      case 'SIDECAR_QR_SCAN_CLAIM': {
        const parkedScan = qrScan;
        qrScan = null;
        const freshScan = parkedScan && Date.now() - parkedScan.at <= QR_SECRET_TTL_MS;
        result = { value: freshScan ? parkedScan.value : null };
        break;
      }
      // Sign the rescue sweep. The panel sends the unsigned transaction and, per
      // input, the coin's value and form — never a hash, never a key or script.
      // signSweepTx derives the spent scripts from the active account's own
      // pubkey and computes every SIGHASH_ALL message itself, so this signs
      // only key-path spends of that account's two Taproot outputs. Never bytes
      // a caller chose: the untweaked form signs under the Nostr key itself,
      // and a signature over chosen bytes would be one over any event id.
      case 'SIDECAR_BTC_SIGN_INPUTS': {
        if (!self.SidecarBitcoin) throw new Error('The bitcoin module is not loaded');
        const active = await KS.getActivePubkey();
        if (message.pubkey !== active) throw new Error('Sidecar switched accounts; reopen the Wallet tab.');
        const privBytes = await KS.getPrivkey(active); // throws if locked
        result = { sigs: await self.SidecarBitcoin.signSweepTx(privBytes, active, message.sweep) };
        break;
      }
      // Throw away every relay connection the worker holds. Recovery from browser
      // socket exhaustion: nothing in the UI could rebuild connections, so the only
      // way back was quitting Chrome. This cannot fix a browser drained by another
      // tab — the budget is shared — but it frees Sidecar's own share, which IS the
      // fix when Sidecar is the one holding them.
      case 'SIDECAR_RESET_CONNECTIONS': {
        closeSwNwc(); // the wallet client rebuilds against a fresh pool on next use
        result = { ok: true };
        break;
      }
      case 'SIDECAR_SET_NWC':
        await KS.setNwc(message.pubkey, message.connection);
        closeSwNwc(); // rebuild against the new connection on next use
        announceWeblnOffer().catch(() => {}); // a first wallet is what the offer was waiting for
        result = { ok: true };
        break;
      case 'SIDECAR_GET_NWC': {
        // The raw connection string, for building the in-memory wallet client.
        // The side panel is the one legitimate consumer — it ends up holding the
        // parsed secret inside that client no matter what, so restricting by
        // sender buys nothing there — but no OTHER extension page has any reason
        // to see the string: display code uses SIDECAR_NWC_META, backup code uses
        // the SIDECAR_NWC_BACKUP_* helpers below, and human-visible export goes
        // through SIDECAR_REVEAL_NWC's PIN step-up.
        // Read `sender` defensively rather than `typeof sender.url`: typeof only
        // makes a BARE undeclared name safe, so the property access was itself a
        // ReferenceError whenever sender was missing — which is how this gate
        // spent 1.9.0 rejecting the side panel too.
        const senderUrl = sender ? sender.url : null;
        const from = typeof senderUrl === 'string' ? senderUrl : '';
        if (from !== chrome.runtime.getURL('sidepanel.html')) {
          throw new Error('Not allowed from this context');
        }
        result = { connection: await KS.getNwc(message.pubkey) };
        break;
      }
      case 'SIDECAR_REVEAL_NWC': {
        // Export the raw connection string — always step-up PIN, even while
        // unlocked. Locked + verified PIN unlocks (see stepUpPin).
        await stepUpPin(message.pin);
        result = { connection: await KS.getNwc(message.pubkey) };
        break;
      }
      case 'SIDECAR_NWC_META': {
        // Metadata-only view of the stored connection: presence + lightning
        // address. Never returns the string itself (see SIDECAR_GET_NWC above).
        // An undecryptable record reports as no wallet rather than throwing: this
        // is the display path, and the useful answer for someone whose connection
        // was lost to the pre-fix PIN change is the "connect a wallet" affordance,
        // which re-pairing overwrites cleanly. `unreadable` distinguishes it from
        // a genuinely empty slot for anything that wants to say so.
        let connection = null;
        let unreadable = false;
        try {
          connection = await KS.getNwc(message.pubkey);
        } catch (e) {
          if (e && e.code === 'NWC_UNREADABLE') unreadable = true;
          else throw e;
        }
        let lud16 = null;
        if (connection) {
          try {
            const q = connection.split('?')[1];
            const v = q && new URLSearchParams(q).get('lud16');
            lud16 = v && v.includes('@') ? v.trim() : null;
          } catch (_) {}
        }
        result = { has: !!connection, unreadable, lud16 };
        break;
      }
      case 'SIDECAR_NWC_BACKUP_CIPHERTEXT': {
        // Relay backup, step 1: encrypt the stored connection to its own account.
        // Runs here so the raw string never crosses to a page just to be
        // re-encrypted. NIP-44 only, no NIP-04 fallback: this is a spendable
        // secret, and silently downgrading the encryption because the first
        // attempt errored is the wrong failure mode — let the caller surface
        // the error instead.
        if (KS.isLocked()) throw new Error('Keystore is locked');
        const pk = await KS.getActivePubkey();
        if (message.expectedPubkey && message.expectedPubkey !== pk) throw new Error('Account changed');
        const connection = await KS.getNwc(pk);
        if (!connection) throw new Error('No wallet connected to back up');
        result = {
          ciphertext: await SIGNER.perform('nip44.encrypt', { pubkey: pk, plaintext: connection }, await KS.getPrivkey(pk), pk),
          algo: 'nip44',
        };
        break;
      }
      case 'SIDECAR_NWC_BACKUP_MATCHES': {
        // Relay backup, step 2: does a backup ciphertext decrypt to the stored
        // connection? Compared here so the string stays in the worker. `has`
        // lets the caller distinguish "no local wallet" (unknown) from a real
        // mismatch (stale).
        if (KS.isLocked()) throw new Error('Keystore is locked');
        const pk = await KS.getActivePubkey();
        const m = message.nip === 4 ? 'nip04.decrypt' : 'nip44.decrypt';
        const backed = await SIGNER.perform(m, { pubkey: pk, ciphertext: message.ciphertext }, await KS.getPrivkey(pk), pk);
        const connection = await KS.getNwc(pk);
        result = { has: !!connection, matches: !!connection && String(backed || '').trim() === connection.trim() };
        break;
      }
      case 'SIDECAR_HAS_NWC':
        result = { has: await KS.hasNwc(message.pubkey) };
        break;
      case 'SIDECAR_CLEAR_NWC':
        await KS.clearNwc(message.pubkey);
        closeSwNwc();
        result = { ok: true };
        break;
      case 'SIDECAR_GET_BUDGETS':
        result = await BUDGETS.getAll(await KS.getActivePubkey());
        break;
      case 'SIDECAR_SET_BUDGET':
        result = await BUDGETS.setBudget(await KS.getActivePubkey(), message.host, {
          budgetSats: message.budgetSats,
          perPaymentSats: message.perPaymentSats,
        });
        break;
      case 'SIDECAR_REVOKE_BUDGET':
        result = await BUDGETS.revoke(await KS.getActivePubkey(), message.host);
        break;
      default:
        throw new Error('Unknown control message: ' + message.type);
    }
    sendResponse({ ok: true, result });
  } catch (e) {
    // `destructive` rides along when the wipe check refused SIDECAR_OWNER_SIGN, as it
    // does from the site path: without it the panel's call() has nothing to read, and
    // a caller can only relay a bare sentence instead of offering the confirmation.
    sendResponse({ ok: false, error: e.message, errorKey: e.errorKey, errorParams: e.errorParams, destructive: e.destructive || undefined });
  }
}

// ============================================================================
// Message router
// ============================================================================
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) {
    sendResponse({ ok: false, error: 'Invalid message' });
    return false;
  }

  // SIDECAR_EVENT IS A BROADCAST, NOT A REQUEST. The worker emits it to whichever
  // extension pages are open, and a page emitting one reaches the worker too, where it
  // would fall through the switch below and come back as "Unknown control message" plus a
  // line in the dev log. Ignored here so any page can use the channel to tell the panel
  // something without answering to this listener for it.
  if (message.type === 'SIDECAR_EVENT') return false;

  // ---- debug log: trace every dispatched message + its outcome/timing ----
  // Central instrumentation point — covers page RPCs, control messages, and
  // prompt/queue traffic alike. Deliberately logs only type/method/host/timing/
  // error-message, never message bodies or response payloads, so PINs, nsecs,
  // NWC strings, and signed event content never land in the log.
  // Not the network log's own messages either: each would add a line about adding a line.
  if (IS_DEV_BUILD && message.type !== 'SIDECAR_GET_DEBUG_LOG' && message.type !== 'SIDECAR_CLEAR_DEBUG_LOG' && message.type !== 'SIDECAR_NETWORK_LOG') {
    const t0 = Date.now();
    const rawSendResponse = sendResponse;
    sendResponse = (resp) => {
      try {
        // The panel reads its settings and relays several times a second while it works, and
        // those lines filled the 600-line log in four minutes, pushing out the trace it was
        // opened to read. Logged only when they fail.
        if (QUIET_READS.has(message.type) && !(resp && resp.ok === false)) return rawSendResponse(resp);
        dlog(resp && resp.ok === false ? 'error' : 'info', 'msg', message.type, {
          method: message.method, host: message.host,
          ms: Date.now() - t0,
          error: resp && resp.ok === false ? resp.error : undefined,
        });
      } catch (_) {}
      return rawSendResponse(resp);
    };
  }

  // The window the requesting page lives in — used to surface the approval on
  // the window the user is actually looking at (see driveOnce), not wherever a
  // pinned panel or the last-focused window happens to be.
  const originWindowId = sender && sender.tab && sender.tab.windowId != null ? sender.tab.windowId : undefined;

  // ---- sender gate (defense in depth) ----
  // A web page can't reach chrome.runtime messaging at all (no
  // externally_connectable), and our content script only ever forwards the types
  // in CONTENT_OK. But the keystore/wallet/owner-crypto/prompt handlers below are
  // the crown jewels, so we ALSO hard-require an extension-page origin for
  // everything a content script doesn't legitimately need — the identity check is
  // whether the sender's URL is under OUR extension origin, taken from
  // runtime.getURL (chrome-extension://<id>/ on Chrome, moz-extension://<uuid>/ on
  // Firefox — so this is correct on both). A content script carries the web page's
  // URL instead. NOT sender.tab (prompt.html and welcome.html are extension pages
  // that DO have a tab). This way no future content-script bug can pivot a hostile
  // page into signing, key reveal, decryption, unlock, or settling an approval.
  const EXT_URL_PREFIX = chrome.runtime.getURL('/');
  const fromExtPage = !!sender && (
    (typeof sender.url === 'string' && sender.url.startsWith(EXT_URL_PREFIX)) ||
    (typeof sender.origin === 'string' && sender.origin + '/' === EXT_URL_PREFIX)
  );
  // A reply overlay is an extension-origin iframe mounted inside a web tab (frameId !== 0).
  // Restrict subframe extension senders to the narrow reply-composer surface only, require
  // an active token-claimed overlay session bound to that exact tab + frame, and never allow
  // PIN unlock, key export, settings writes, approval settling, or arbitrary signing kinds.
  const isExtSubframe = fromExtPage && !!sender && typeof sender.frameId === 'number' && sender.frameId !== 0;
  if (isExtSubframe) {
    const OVERLAY_OK = new Set([
      'SIDECAR_CLAIM_REPLY_OVERLAY',
      'SIDECAR_REGISTER_REPLY_OVERLAY_SLOT',
      'SIDECAR_CLOSE_REPLY_OVERLAY',
      'SIDECAR_EXPAND_REPLY_OVERLAY',
      'SIDECAR_GET_STATE',
      'SIDECAR_GET_SETTINGS',
      'SIDECAR_GET_RELAYS',
      'SIDECAR_GET_ACCOUNT_RELAYS',
      'SIDECAR_SECRET_GET',
      'SIDECAR_SECRET_SET',
      'SIDECAR_OWNER_SIGN',
      'SIDECAR_OWNER_ENCRYPT',
      'SIDECAR_OWNER_DECRYPT',
      'SIDECAR_FETCH_OG',
      'SIDECAR_ACTIVITY',
      'SIDECAR_UPLOAD_LOG',
    ]);
    // Reply-safe signing kinds: notes (1), deletions (5), NIP-22 comments (1111),
    // NIP-37 private relay list (10013) & drafts (31234), NIP-42 relay auth (22242),
    // Blossom upload auth (24242), and NIP-98 HTTP auth (27235).
    const OVERLAY_SIGN_KINDS = new Set([1, 5, 1111, 10013, 22242, 24242, 27235, 31234]);
    const tabId = sender.tab && sender.tab.id != null ? sender.tab.id : null;
    const storeOk = (message.type !== 'SIDECAR_SECRET_GET' && message.type !== 'SIDECAR_SECRET_SET')
      || message.store === 'drafts';
    const signOk = message.type !== 'SIDECAR_OWNER_SIGN'
      || (message.pin == null && !!message.event && OVERLAY_SIGN_KINDS.has(Number(message.event.kind)));
    if (!OVERLAY_OK.has(message.type) || !storeOk || !signOk) {
      sendResponse({ ok: false, error: 'Not allowed from this context' });
      return false;
    }
    const matchesInMem = (tid) => {
      const c = tid != null ? activeOverlayFrames.get(tid) : null;
      return !!c && c.frameId === sender.frameId && (!c.documentId || !sender.documentId || c.documentId === sender.documentId);
    };
    const sessionOk = message.type === 'SIDECAR_CLAIM_REPLY_OVERLAY'
      || message.type === 'SIDECAR_CLOSE_REPLY_OVERLAY'
      || matchesInMem(tabId);
    if (!sessionOk) {
      if (tabId != null && typeof overlayFramesLoad === 'function' && typeof handleControl === 'function') {
        overlayFramesLoad().then(() => {
          if (!matchesInMem(tabId)) {
            sendResponse({ ok: false, error: 'Not allowed from this context' });
            return;
          }
          if (message.type === 'SIDECAR_UPLOAD_LOG') {
            sendResponse({ ok: true, result: true });
            return;
          }
          handleControl(message, sender, sendResponse);
        }).catch(() => {
          sendResponse({ ok: false, error: 'Not allowed from this context' });
        });
        return true;
      }
      sendResponse({ ok: false, error: 'Not allowed from this context' });
      return false;
    }
  }
  // SIDECAR_TRY_ZAP_AUTOPAY belongs here for the same reason SIDECAR_PAY_PAGE_INVOICE
  // does — the page-invoice card lives in the content script — and it is strictly
  // more restrictive than that one: it pays only when auto-zap is on, the amount is
  // inside both caps, and an unconsumed zap request signed on THIS host and account
  // for THIS exact amount is waiting. A content script can't forge that record; only
  // a signature the user authorized through Sidecar creates one.
  const CONTENT_OK = new Set([
    'SIDECAR_NOSTR_RPC', 'SIDECAR_WEBLN_RPC', 'SIDECAR_PAY_PAGE_INVOICE',
    'SIDECAR_TRY_ZAP_AUTOPAY',
    'SIDECAR_IS_CONNECTED', 'SIDECAR_GET_SETTINGS', 'SIDECAR_SET_SETTINGS',
    // Another wallet holds window.webln on this page (#501). Records an offer; changes nothing.
    'SIDECAR_WEBLN_OTHER_PRESENT',
    // Passive observer saw signed Nostr events on this page; adds sender's host to reply menu.
    'SIDECAR_NOSTR_EVENTS_SEEN',
    // The first-time offer's "Pay on any page". Records a question for the panel; changes no setting.
    'SIDECAR_PAY_ANYWHERE_ASK',
    // The pay card's lettering face: a public font file, and nothing else.
    'SIDECAR_CARD_FONT',
  ]);
  if (!fromExtPage && !CONTENT_OK.has(message.type)) {
    sendResponse({ ok: false, error: 'Not allowed from this context' });
    return false;
  }
  if (!fromExtPage && message.type === 'SIDECAR_SET_SETTINGS') {
    // Clamp a web-origin settings write to the pay-card toggle only — never
    // autozap, budgets, autolock, or any other setting. Plus "Show on unconnected
    // sites", and only ever to OFF: a card's "Don't show this prompt again" on such a
    // site switches it off, and no page may switch Sidecar on for the rest of the web.
    const s = message.settings || {};
    const clamped = {};
    if ('showPayButton' in s) clamped.showPayButton = !!s.showPayButton;
    if (s.payPillAnywhere === false) clamped.payPillAnywhere = false;
    // "Don't ask again" on the offer card: a page may only make Sidecar quieter.
    if (s.payOfferDismissed === true) clamped.payOfferDismissed = true;
    // The first-time offer was answered, whichever way. Only ever to true.
    if (s.payFirstOfferDone === true) clamped.payFirstOfferDone = true;
    message = { type: 'SIDECAR_SET_SETTINGS', settings: clamped };
  }
  if (!fromExtPage && message.type === 'SIDECAR_GET_SETTINGS') {
    // Clamp the read side the same way: a visited page gets the pay-card toggle
    // and nothing else. The full object would tell it the auto-lock timing (how
    // long an unattended unlocked keystore stays warm) plus budget/autozap
    // config it has no business fingerprinting.
    const cardHost = senderSite(sender);
    Promise.all([sget('sidecar_settings'), getSiteAccount(cardHost)]).then(async ([{ sidecar_settings }, bound]) => {
      // Plus whether the auto-zap offer is worth showing on the payment card. This
      // reveals nothing the card doesn't already imply — if auto-zap were on and
      // covered the amount, no card would have appeared at all. The cap is a product
      // constant, not the user's configuration.
      const st = sidecar_settings || {};
      // And the theme for the payment card: the one worn by THE ACCOUNT THIS SITE IS
      // BOUND TO, resolved here so the map itself never crosses into a content script.
      //
      // The bound account, not the active one, and that is the whole trick. This site
      // authenticated that account and holds its pubkey already, so its theme tells the
      // site nothing it does not know — whereas the ACTIVE account can be a different
      // identity the site has never seen, and a card that changed colour when the user
      // switched would be a switch detector any page could poll.
      //
      // It is also less of a fingerprint than the single global this replaced: two sites
      // bound to two different accounts used to see one shared value, which correlated
      // those accounts as one person. Now they see each account's own theme.
      const by = st.themeBy || {};
      // And whether there is a wallet to pay WITH. Reported for the bound account for the
      // same reason the theme is, and readable while locked because hasNwc only checks
      // that an entry exists.
      //
      // This is the gate on offering anything at all. Reported by a user who had just
      // imported a key, had configured no wallet, and was met by a payment card for an
      // invoice a site put on the page: there was no outcome that card could have
      // produced except alarm. It costs one bit of fingerprint (a page that can get an
      // invoice on screen learns whether you have a wallet), which is worth less than
      // offering people a payment they cannot make.
      let hasWallet = false;
      let payer = null;
      try { payer = await resolveSiteAccount(cardHost); hasWallet = await KS.hasNwc(payer); } catch (_) {}
      // A SITE WITH NO BOUND ACCOUNT wears the theme of the account that would pay from
      // it, which is the active one (resolveSiteAccount). It had fallen back to the
      // onboarding default, so on a BTCPay checkout the card came up in a theme none of
      // the accounts wore. What the page could learn from that (which of your themes is
      // active, and when it changes) is kept from it by the card's closed shadow root
      // (content.js): the colors are drawn where the page's scripts cannot read them.
      const cardAccount = bound || payer;
      sendResponse({
        ok: true,
        result: {
          showPayButton: st.showPayButton,
          // Whether a site not signed in with Sidecar may show the corner pill. The
          // content script's own business; the page never sees it.
          payPillAnywhere: st.payPillAnywhere === true,
          // The offer card's "Don't ask again", so a dismissed offer stays dismissed.
          payOfferDismissed: st.payOfferDismissed === true,
          payFirstOfferDone: st.payFirstOfferDone === true,
          autoZapOffer: autoZapOn(st, cardAccount) ? 0 : AUTOZAP_DEFAULT_MAX,
          cardTheme: SidecarSeasons.resolve(st, cardAccount) || (cardAccount && by[cardAccount]) || st.theme || '',
          hasWallet,
          // "Use Sidecar for Lightning payments" (#501): the content script relays it
          // to the page-world provider on every load, so a saved ON survives a reload
          // (the live push alone only reached pages that were already open). The page
          // can already read the relayed message, so this adds no new reader.
          weblnTakeover: st.weblnTakeover === true,
        },
      });
    });
    return true;
  }

  // Page RPC from content script. The host MUST come from the sender's own URL,
  // never from the message body — the same rule the payment/card handlers below
  // state. content.js does send its own location.host today, but if a future
  // content-script refactor ever forwards a page-influenced host, trusting the
  // body here would let a page act under another host's trust tier, relax
  // window, or decrypt grant. Derive it; ignore the body field.
  if (message.type === 'SIDECAR_NOSTR_RPC' || message.type === 'SIDECAR_WEBLN_RPC') {
    if (sender && sender.origin === 'null') {
      sendResponse({ ok: false, error: 'Sidecar does not work in a sandboxed page' });
      return false;
    }
    const rpcHost = senderSite(sender);
    let rpcOrigin = '';
    try {
      const u = new URL((sender && sender.url) || '');
      rpcOrigin = u.origin && u.origin !== 'null' ? u.origin : '';
    } catch (_) {}
    const fn = message.type === 'SIDECAR_NOSTR_RPC' ? handleNostrRpc : handleWeblnRpc;
    // Whether the asking tab can be seen: in front in its window, and its page visible (a
    // window on another desktop, minimized or covered reports hidden). The visibility comes
    // from the content script's own world; a page that faked it would only get the prompt
    // it gets today.
    const tab = sender && sender.tab;
    const origin = {
      tabId: tab && tab.id != null ? tab.id : null,
      inView: !!(tab && tab.active) && message.visible === true,
      pageOrigin: rpcOrigin,
    };
    fn(message.method, message.params, rpcHost, sendResponse, originWindowId, origin);
    return true;
  }
  // "Pay with Sidecar" pill clicked on a page.
  // Has this (trusted) host ever connected to Sidecar's signer? The content
  // script uses this to scope the "Pay with Sidecar" card to nostr clients the
  // user is actually signed into — a live invoice elsewhere is almost always noise.
  if (message.type === 'SIDECAR_IS_CONNECTED') {
    const h = senderSite(sender);
    Promise.all([getSiteAccount(h), isInvoicesDisabled(h)])
      .then(([pk, disabled]) => sendResponse({ ok: true, connected: !!pk, invoicesDisabled: disabled }))
      .catch(() => sendResponse({ ok: true, connected: false, invoicesDisabled: false }));
    return true; // async response
  }

  // Another wallet answers Lightning on this page. The person is told once, in the
  // panel, and the answer lands in SIDECAR_WEBLN_OFFER_ANSWER below, which a page
  // cannot send. The host comes from the sender's own URL like the handlers around it.
  // A tab observed signed Nostr events (WS / Worker / fetch). Take the hostname strictly
  // from sender.url (never from the page), remember it in a bounded list, and expand the
  // page-level "Reply with Sidecar" menu to cover that host.
  if (message.type === 'SIDECAR_NOSTR_EVENTS_SEEN') {
    let h = '';
    try {
      const u = new URL((sender && sender.url) || '');
      if (u.protocol === 'https:' || u.hostname === 'localhost' || u.hostname === '127.0.0.1') {
        h = u.hostname.toLowerCase();
      }
    } catch (_) {}
    if (!h || !hostToMatchPattern(h)) { sendResponse({ ok: false }); return false; }
    sget(NOSTR_HOSTS_KEY).then(async (got) => {
      const list = Array.isArray(got[NOSTR_HOSTS_KEY]) ? got[NOSTR_HOSTS_KEY] : [];
      if (!list.includes(h)) {
        const next = [...list, h].slice(-MAX_OBSERVED_NOSTR_HOSTS);
        await sset({ [NOSTR_HOSTS_KEY]: next });
        refreshReplyPageMenu();
      }
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'SIDECAR_WEBLN_OTHER_PRESENT') {
    const h = senderSite(sender);
    sget('sidecar_settings').then(async ({ sidecar_settings }) => {
      const prev = sidecar_settings || {};
      if (weblnOfferHost(prev, h)) {
        await sset({ sidecar_settings: { ...prev, weblnOfferHost: h } });
        await announceWeblnOffer();
      }
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  // What the panel should be showing now: the host to offer for, or '' while there is
  // none or no wallet has been added yet.
  if (message.type === 'SIDECAR_WEBLN_OFFER_GET') {
    sget('sidecar_settings')
      .then(({ sidecar_settings }) => pendingWeblnOffer(sidecar_settings))
      .then((host) => sendResponse({ ok: true, result: host }))
      .catch(() => sendResponse({ ok: true, result: '' }));
    return true;
  }
  // The person's answer to the offer, from the panel. "Use Sidecar" turns the setting
  // on; either answer retires the offer for good, so it is made once, not nagged.
  if (message.type === 'SIDECAR_WEBLN_OFFER_ANSWER') {
    sget('sidecar_settings').then(async ({ sidecar_settings }) => {
      const prev = sidecar_settings || {};
      const merged = { ...prev, weblnOfferHost: null, weblnOfferDismissed: true };
      if (message.use === true) merged.weblnTakeover = true;
      await sset({ sidecar_settings: merged });
      pushPageSettings(merged);
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }

  // "Pay on any page", chosen on the first-time offer card. A page can send this for itself,
  // so it only RAISES A QUESTION in the panel, naming the page; the setting is turned on by
  // SIDECAR_PAY_ANYWHERE_ANSWER below, which a page cannot send. The panel is opened when
  // the browser lets us (the click that brought us here is a user gesture); if not, the
  // question waits there until it is opened.
  if (message.type === 'SIDECAR_PAY_ANYWHERE_ASK') {
    const h = senderSite(sender);
    const tabId = sender && sender.tab && sender.tab.id;
    sget('sidecar_settings').then(async ({ sidecar_settings }) => {
      const prev = sidecar_settings || {};
      if (h && prev.payPillAnywhere !== true) {
        await sset({ sidecar_settings: { ...prev, payFirstOfferDone: true, payAnywhereAskHost: h } });
        if (panelPort) { try { panelPort.postMessage({ type: 'SIDECAR_PAY_ANYWHERE_ASK', host: h }); } catch (_) {} }
        else if (chrome.sidePanel && tabId != null) chrome.sidePanel.open({ tabId }).catch(() => {});
      }
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  // The person's answer, from the panel. "Turn on" is Show on unconnected sites; either
  // answer ends the question.
  if (message.type === 'SIDECAR_PAY_ANYWHERE_ANSWER') {
    sget('sidecar_settings').then(async ({ sidecar_settings }) => {
      const prev = sidecar_settings || {};
      const merged = { ...prev, payAnywhereAskHost: null, payFirstOfferDone: true };
      if (message.use === true) merged.payPillAnywhere = true;
      await sset({ sidecar_settings: merged });
      pushPageSettings(merged);
      // The page that asked is holding its card for this answer; tell every tab it came.
      if (chrome.tabs) {
        chrome.tabs.query({}, (tabs) => {
          for (const t of tabs) {
            if (t.id != null) {
              chrome.tabs.sendMessage(t.id, { type: 'SIDECAR_EVENT', event: 'payanywhere-answered', use: message.use === true }, () => void chrome.runtime.lastError);
            }
          }
        });
      }
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }

  // Is a side panel currently connected? The welcome page uses this to decide
  // whether to nudge the user to open/pin Sidecar from the toolbar.
  if (message.type === 'SIDECAR_PANEL_OPEN') {
    waitForPanelPort(300).then((port) => sendResponse({ ok: true, open: !!port }));
    return true; // async response
  }

  // Card auto-pay probe. Host comes from the sender's own URL, like the handlers
  // around it — a content script must not be able to name a different site and spend
  // against its zap approvals.
  if (message.type === 'SIDECAR_TRY_ZAP_AUTOPAY') {
    const h = senderSite(sender);
    tryZapAutopay(message.invoice, h, originWindowId, sender && sender.tab && sender.tab.id)
      .then((r) => sendResponse({ ok: true, result: r }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true; // async response
  }

  if (message.type === 'SIDECAR_PAY_PAGE_INVOICE') {
    const tabId = sender && sender.tab && sender.tab.id;
    const host = senderSite(sender);
    if (!host) { sendResponse({ ok: false, error: 'Missing host' }); return false; }
    // Registered for the length of this payment so notifyTabAuthorized can find the tab.
    // Keyed by the invoice rather than the tab, because that is what payInvoiceLocked has
    // in hand when the decision clears.
    const key = payKey(message.invoice);
    payTabs.set(key, { tabId, invoice: message.invoice });
    payFromPage(message.invoice, host, originWindowId, message.enableAutoZap === true, message.offerPayAnywhere === true)
      .then((r) => {
        payTabs.delete(key);
        void notifyPaymentSent(r.sats);
        notifyTabPaid(tabId, message.invoice, r.preimage);
      })
      .catch((e) => {
        payTabs.delete(key);
        const m = (e && e.message) || 'Payment failed';
        void notifyPaymentFailure(e);
        notifyTabPayFailed(tabId, message.invoice, m);
      });
    sendResponse({ ok: true });
    return false;
  }

  // Prompt window asking for its context, or returning a decision.
  if (message.type === 'SIDECAR_GET_PROMPT_DATA') {
    const e = queue.find((x) => x.id === message.id);
    sendResponse(e && e.data && callbacks.has(e.id)
      ? { ok: true, data: e.data }
      : { ok: false, error: 'Prompt expired' });
    return false;
  }
  // Answering a card is what counts as being here, for auto-lock. A request a site makes on its
  // own, which nobody sees, does not: a page that signs every minute kept Sidecar unlocked.
  if (message.type === 'SIDECAR_PROMPT_RESULT') {
    bumpAutoLock();
    const entry = message.action === 'disable_invoices' ? queue.find((x) => x.id === message.id) : null;
    settlePrompt(message.id, message.action, message.extra);
    if (entry && entry.host && entry.scope === 'webln') {
      setInvoicesDisabled(entry.host, true)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: true }));
      return true;
    }
    sendResponse({ ok: true });
    return false;
  }
  // Batch decision: apply the same action (+ account choice) to a group of
  // same-site/same-account/same-kind content signs the user approved together.
  if (message.type === 'SIDECAR_PROMPT_RESULT_BATCH') {
    bumpAutoLock();
    // One card, one decision: only the first member counts toward the approval tally.
    (message.ids || []).forEach((id, i) => {
      settlePrompt(id, message.action, i === 0 ? message.extra : Object.assign({}, message.extra, { uncounted: true }));
    });
    sendResponse({ ok: true });
    return false;
  }
  // Active "relax approvals" windows — the panel banner queries these, and the
  // "End now" button revokes one. Extension-page only (not in CONTENT_OK).
  if (message.type === 'SIDECAR_GET_RELAX') {
    RELAX.active().then((result) => sendResponse({ ok: true, result }));
    return true; // async response
  }
  // The panel seeds an overwrite baseline from a version it fetched off relays, so a
  // fresh install isn't blind until its first sign of that kind. recordIfNewer means a
  // late-arriving older relay copy can't clobber what Sidecar itself just signed.
  // Extension-page only (not in CONTENT_OK) — a page must never write these.
  if (message.type === 'SIDECAR_SEED_BASELINE') {
    BASELINE.recordIfNewer(message.pubkey, message.event, (message.event && message.event.created_at) || 0)
      .then((updated) => sendResponse({ ok: true, result: updated }))
      .catch(() => sendResponse({ ok: true, result: false }));
    return true; // async response
  }
  if (message.type === 'SIDECAR_REVOKE_RELAX') {
    RELAX.revoke(message.host, message.pubkey).then(() => { syncRelaxBadge(); sendResponse({ ok: true }); });
    return true; // async response
  }
  // Panel's restart button on the relax status bar. Wind the shown window (the
  // soonest to lapse: active() sorts that way, and the bar shows grants[0]) back to
  // its full stored duration — a re-grant extends rather than stacks and re-arms the
  // expiry alarm (relax-grants.js), so this is grant() with the grant's own numbers.
  // Host and pubkey come from the stored grant, never the message: at most this can
  // reset a window that is already open, not start one for an arbitrary site.
  if (message.type === 'SIDECAR_RESTART_RELAX') {
    RELAX.active().then(async (grants) => {
      // The window the bar is showing, named by the panel; else the one that ends first.
      const g = grants.find((x) => x.host === message.host && x.pubkey === message.pubkey) || grants[0];
      if (!g) { sendResponse({ ok: false }); return; }
      await RELAX.grant(g.host, g.pubkey, g.duration);
      syncRelaxBadge();
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true; // async response
  }
  // Observable-queue queries/actions (see the approval-queue section up top).
  if (message.type === 'SIDECAR_GET_PENDING') {
    const view = pendingView();
    // What the card is about to be drawn from: whether the "N more waiting" strip (and with
    // it Reject all) will exist, and how big the batch is. Logged only when it changes, since
    // the panel asks on every queue broadcast.
    const sig = (view.head ? view.head.id + ':' + view.head.groupIds.length : '-') + '|' + view.waiting.length;
    if (sig !== lastPendingSig) {
      lastPendingSig = sig;
      dlog('info', 'queue', 'card offered', {
        head: view.head ? { host: view.head.data && view.head.data.host, method: view.head.data && view.head.data.method, batch: view.head.groupIds.length } : null,
        waiting: view.waiting.length,
        backlogStrip: view.waiting.length > 0,
      });
    }
    sendResponse({ ok: true, result: view });
    return false;
  }
  // The panel confirming it put an approval on screen. Without this the panel is a
  // surface we hand work to and never hear about again — and an entry marked 'showing'
  // that was never rendered blocks every later request (see PANEL_ACK_MS).
  if (message.type === 'SIDECAR_APPROVAL_SHOWN') {
    const e = queue.find((x) => x.id === message.id);
    if (e && e.state === 'showing' && e.display === 'panel') e.acked = true;
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'SIDECAR_REJECT_ALL_PENDING') {
    dlog('info', 'queue', 'reject all', { depth: queue.length });
    for (const e of [...queue]) {
      if (e.state === 'interrupted') continue;
      if (callbacks.has(e.id)) settlePrompt(e.id, 'reject');
      else { const i = queue.indexOf(e); if (i >= 0) queue.splice(i, 1); }
    }
    closePopupWindow();
    qPersist(); broadcastQueue(); stopKeepaliveIfIdle();
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'SIDECAR_DISMISS_INTERRUPTED') {
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].state === 'interrupted') queue.splice(i, 1);
    qPersist(); broadcastQueue();
    sendResponse({ ok: true });
    return false;
  }
  // Dev bug button's debug panel — reads the in-memory trace log. Gated to
  // extension pages only (not in CONTENT_OK above), and IS_DEV_BUILD means
  // debugLog is always empty on a Web Store install anyway.
  // Upload decisions from the composers (composer-core's uploadLog). Unpacked builds only,
  // like every dlog entry, and kept in storage as well, because the worker forgets its log
  // when it sleeps and an upload is often looked into minutes later.
  // The panel's network builds (see wotLog in sidepanel.js): which relays answered each batch
  // of follow lists, which stayed silent, which never connected, and how each build ended.
  // Unpacked builds only, and kept in storage like the upload entries, since a build runs
  // for minutes and the worker can sleep in the middle of one.
  if (message.type === 'SIDECAR_NETWORK_LOG') {
    if (IS_DEV_BUILD) {
      const level = ['info', 'warn', 'error'].includes(message.level) ? message.level : 'info';
      const entry = { ts: Date.now(), level, tag: 'network', msg: String(message.msg || '').slice(0, 300), data: message.data || null };
      debugLog.push(entry);
      if (debugLog.length > DEBUG_LOG_MAX) debugLog.shift();
      if (panelPort) { try { panelPort.postMessage({ type: 'SIDECAR_LOG_UPDATED' }); } catch (_) {} }
      chrome.storage.local.get('sidecar_network_log', (o) => {
        const prev = Array.isArray(o && o.sidecar_network_log) ? o.sidecar_network_log : [];
        chrome.storage.local.set({ sidecar_network_log: prev.concat([entry]).slice(-NETWORK_LOG_MAX) }, () => { void chrome.runtime.lastError; });
      });
    }
    sendResponse({ ok: true, result: true });
    return false;
  }
  if (message.type === 'SIDECAR_UPLOAD_LOG') {
    if (IS_DEV_BUILD) {
      const level = ['info', 'warn', 'error'].includes(message.level) ? message.level : 'info';
      const entry = { ts: Date.now(), level, tag: 'upload', msg: String(message.msg || '').slice(0, 200), data: message.data || null };
      debugLog.push(entry);
      if (debugLog.length > DEBUG_LOG_MAX) debugLog.shift();
      chrome.storage.local.get('sidecar_upload_log', (o) => {
        const prev = Array.isArray(o && o.sidecar_upload_log) ? o.sidecar_upload_log : [];
        const next = prev.concat([entry]).slice(-30);
        chrome.storage.local.set({ sidecar_upload_log: next }, () => { void chrome.runtime.lastError; });
      });
    }
    sendResponse({ ok: true, result: true });
    return false;
  }
  // With the whole saved network trace merged in, oldest first: the in-memory log holds 600
  // lines of everything, and a long session pushes its first builds out of it.
  if (message.type === 'SIDECAR_GET_DEBUG_LOG') {
    chrome.storage.local.get('sidecar_network_log', (o) => {
      const saved = Array.isArray(o && o.sidecar_network_log) ? o.sidecar_network_log : [];
      const have = new Set(debugLog.map((e) => e.ts + '|' + e.msg));
      const merged = debugLog.concat(saved.filter((e) => e && !have.has(e.ts + '|' + e.msg)));
      merged.sort((a, b) => a.ts - b.ts);
      sendResponse({ ok: true, result: merged });
    });
    return true;
  }
  if (message.type === 'SIDECAR_CLEAR_DEBUG_LOG') {
    debugLog.length = 0;
    // And the saved upload and network entries, or they would be back the next time the
    // worker starts.
    chrome.storage.local.remove(['sidecar_upload_log', 'sidecar_network_log'], () => { void chrome.runtime.lastError; });
    sendResponse({ ok: true, result: [] });
    return false;
  }

  // Everything else is a keystore/config control message.
  handleControl(message, sender, sendResponse);
  return true;
});
