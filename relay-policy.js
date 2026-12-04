// Sidecar — which relays an account uses, in one place (isolated module).
//
// THE BUG THIS EXISTS FOR (#274). The panel decided where its own posts went, and
// decided it correctly: the account's declared (NIP-65) relays, plus the bootstrap set
// unless "Use bootstrap relays" was off. getRelays(), the NIP-07 call a connected client
// makes to ask the same question, ignored all of it and returned the bootstrap set. So
// the setting worked for posts made in the panel and did nothing for the client the user
// actually posts from, and posts failed in Jumble on a relay the user had excluded.
//
// Both answers now come from relayMap below. It lives here, loaded by the background and
// the panel alike, because the failure it fixes was two copies of one rule, and a second
// copy of the fix would drift the same way.
//
// All built-in relay sets live here too — bootstrap defaults, new-account starter relays,
// and public metadata/NIP-65 indexers — so the worker, panel, composer, thread view,
// streams, relay-doctor, and the PRIVACY.md drift test all read one source of truth.
//
// Pure: no storage, no network. Callers bring the inputs.

(function () {
  // Public relays that index replaceable identity/list kinds (kind:0 profiles, kind:3
  // follow lists, kind:10002 relay lists). Queried for metadata discovery so a single
  // indexer outage never breaks profile or follow-list loading.
  const INDEXER_RELAYS = Object.freeze([
    'wss://purplepag.es',
    'wss://profiles.nostr1.com',
    'wss://user.kindpag.es',
  ]);

  // Indexers queried specifically for NIP-65 (kind:10002) relay-list discovery and
  // publication. Adds Coracle's dedicated NIP-65/NIP-51 indexer alongside the general
  // metadata indexers above.
  const NIP65_INDEXER_RELAYS = Object.freeze([
    'wss://purplepag.es',
    'wss://indexer.coracle.social',
    'wss://profiles.nostr1.com',
    'wss://user.kindpag.es',
  ]);

  // Vetted open read+write relays offered as a starter NIP-65 (kind:10002) relay list
  // for brand-new accounts (within NIP-65's 2–4 relay recommendation).
  const STARTER_RELAYS = Object.freeze([
    'wss://relay.primal.net',
    'wss://relay.ditto.pub',
    'wss://relay.nostr.net',
    'wss://nostr.data.haus',
  ]);

  // Default bootstrap relays used before an account publishes its own NIP-65 list (or
  // while "Use bootstrap relays" is on). Measured for liveness and follow-list retention;
  // relay.nos.social keeps lists reliably so it is read-only.
  const DEFAULT_RELAYS = Object.freeze({
    'wss://relay.primal.net': Object.freeze({ read: true, write: true }),
    'wss://relay.ditto.pub': Object.freeze({ read: true, write: true }),
    'wss://relay.nostr.net': Object.freeze({ read: true, write: true }),
    'wss://nostr.data.haus': Object.freeze({ read: true, write: true }),
    'wss://relay.nos.social': Object.freeze({ read: true, write: false }),
  });

  function normUrl(url) {
    return String(url || '').trim().replace(/\/+$/, '').toLowerCase();
  }

  const INDEXER_SET = new Set(NIP65_INDEXER_RELAYS.map(normUrl));
  function isIndexerUrl(url) {
    return INDEXER_SET.has(normUrl(url));
  }

  function starterRelayList() {
    return STARTER_RELAYS.map((url) => ({ url, read: true, write: true }));
  }

  function defaultRelayMap() {
    const out = {};
    for (const [url, flags] of Object.entries(DEFAULT_RELAYS)) {
      out[url] = { read: flags.read, write: flags.write };
    }
    return out;
  }

  function sameRelayMap(a, b) {
    const ak = Object.keys(a || {}).map(normUrl).sort();
    const bk = Object.keys(b || {}).map(normUrl).sort();
    if (ak.length !== bk.length) return false;
    const am = new Map(Object.entries(a || {}).map(([u, f]) => [normUrl(u), f || {}]));
    const bm = new Map(Object.entries(b || {}).map(([u, f]) => [normUrl(u), f || {}]));
    for (let i = 0; i < ak.length; i++) {
      if (ak[i] !== bk[i]) return false;
      const fa = am.get(ak[i]);
      const fb = bm.get(bk[i]);
      if ((fa.read !== false) !== (fb.read !== false)) return false;
      if ((fa.write !== false) !== (fb.write !== false)) return false;
    }
    return true;
  }

  // A kind:10002's r tags as { read, write }, or null when it names no relay. An r tag
  // with no marker is both.
  function listFromTags(tags) {
    const read = [];
    const write = [];
    for (const t of tags || []) {
      if (!Array.isArray(t) || t[0] !== 'r' || !t[1]) continue;
      const marker = t[2];
      if (!marker) { read.push(t[1]); write.push(t[1]); }
      else if (marker === 'read') read.push(t[1]);
      else if (marker === 'write') write.push(t[1]);
    }
    return read.length || write.length ? { read, write } : null;
  }

  // The account's relays as NIP-07 getRelays() reports them: { [url]: { read, write } }.
  //
  //   list        the declared relay list, { read, write }, or null when none is known
  //   configured  the bootstrap set, Settings' relay map: { [url]: { read, write } }
  //   bootstrap   "Use bootstrap relays" for this account (false = NIP-65 only)
  //
  //                      list known            no list known
  //   bootstrap on       declared + bootstrap  bootstrap
  //   bootstrap off      declared only         nothing
  //
  // Nothing, not the bootstrap set, when the switch is off and no list is known: those
  // are exactly the relays this account asked not to use. A client told nothing falls
  // back to its own relays; a client told the wrong ones publishes there.
  //
  // Declared relays come first, so a caller taking the keys in order gets the account's
  // own relays ahead of the fallback.
  function relayMap({ list, configured, bootstrap }) {
    const out = {};
    const add = (url, read, write) => {
      const cur = out[url] || { read: false, write: false };
      out[url] = { read: cur.read || read, write: cur.write || write };
    };
    if (list) {
      for (const u of list.read || []) add(u, true, false);
      for (const u of list.write || []) add(u, false, true);
    }
    if (bootstrap) {
      // The same reading the panel has always given Settings' map: a relay is written
      // to unless marked write:false, and read from unless marked read:false.
      for (const [u, f] of Object.entries(configured || {})) {
        add(u, !f || f.read !== false, !f || f.write !== false);
      }
    }
    return out;
  }

  // The write half, in order: where a post goes.
  function writeRelays(map) {
    return Object.keys(map).filter((u) => map[u].write);
  }

  // The read half, in order: where to look for what others send this account, its
  // inbox. Notifications read here, so a reply delivered to a declared read relay (which
  // is where a NIP-65 client sends it) is seen even when no bootstrap relay carries it.
  function readRelays(map) {
    return Object.keys(map).filter((u) => map[u].read);
  }

  // AN ADDRESS NOBODY ELSE SHOULD SEND THIS BROWSER TO. Someone's relay list is theirs to
  // write, and it named addresses on the reader's own network: a private or shared-address
  // IP (a home router, a tailnet), localhost, a .local or .onion name, or plain ws://, which
  // is unencrypted. Opening a connection there from a stranger's list probes the reader's
  // network for them, and an onion address cannot open in an ordinary browser anyway. True
  // for those; the caller still lets the account's own relays through, since some people
  // run one at home.
  function isPrivateAddress(url) {
    let u;
    try { u = new URL(String(url)); } catch (_) { return false; } // junk never connects anyway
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

  const api = {
    INDEXER_RELAYS,
    NIP65_INDEXER_RELAYS,
    STARTER_RELAYS,
    DEFAULT_RELAYS,
    isIndexerUrl,
    starterRelayList,
    defaultRelayMap,
    sameRelayMap,
    listFromTags,
    relayMap,
    writeRelays,
    readRelays,
    isPrivateAddress,
  };
  if (typeof self !== 'undefined') self.SidecarRelayPolicy = api;
  if (typeof globalThis !== 'undefined') globalThis.SidecarRelayPolicy = api;
})();
