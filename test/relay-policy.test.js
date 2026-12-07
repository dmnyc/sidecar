'use strict';

// getRelays() TELLS A CLIENT THE ACCOUNT'S RELAYS, BY THE RULE THE PANEL POSTS BY (#274).
//
// Reported from real use: posts failed in Jumble on a relay outside the account's NIP-65
// set, with the account set to use only its own relays. The panel honored that setting;
// getRelays(), which the client asked, returned the bootstrap set regardless. Both now
// come from relay-policy.js, and the background answers from the account's last known
// list, which it keeps current by saving every kind:10002 it signs.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const ctx = { self: {} };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(read('relay-policy.js'), ctx);
const P = ctx.self.SidecarRelayPolicy;

const plain = (o) => JSON.parse(JSON.stringify(o));
const LIST = { read: ['wss://mine-read', 'wss://mine-both'], write: ['wss://mine-both', 'wss://mine-write'] };
const CONFIGURED = {
  'wss://boot': { read: true, write: true },
  'wss://boot-readonly': { read: true, write: false },
};

// ---- the rule -------------------------------------------------------------------------

test('BOOTSTRAP OFF WITH A LIST: THE DECLARED RELAYS AND NOTHING ELSE', () => {
  const m = plain(P.relayMap({ list: LIST, configured: CONFIGURED, bootstrap: false }));
  assert.deepEqual(m, {
    'wss://mine-read': { read: true, write: false },
    'wss://mine-both': { read: true, write: true },
    'wss://mine-write': { read: false, write: true },
  });
});

test('BOOTSTRAP OFF WITH NO LIST KNOWN: NOTHING, NOT THE RELAYS IT OPTED OUT OF', () => {
  assert.deepEqual(plain(P.relayMap({ list: null, configured: CONFIGURED, bootstrap: false })), {});
});

test('bootstrap on with a list: declared first, then the bootstrap set', () => {
  const m = P.relayMap({ list: LIST, configured: CONFIGURED, bootstrap: true });
  assert.deepEqual(Object.keys(m), ['wss://mine-read', 'wss://mine-both', 'wss://mine-write', 'wss://boot', 'wss://boot-readonly']);
  assert.deepEqual(plain(P.writeRelays(m)), ['wss://mine-both', 'wss://mine-write', 'wss://boot']);
});

test('bootstrap on with no list: the bootstrap set, as before', () => {
  assert.deepEqual(plain(P.relayMap({ list: null, configured: CONFIGURED, bootstrap: true })), CONFIGURED);
});

test('a relay in both sets keeps the union of its flags', () => {
  const m = P.relayMap({ list: { read: ['wss://boot-readonly'], write: [] }, configured: { 'wss://boot-readonly': { read: false, write: true } }, bootstrap: true });
  assert.deepEqual(plain(m), { 'wss://boot-readonly': { read: true, write: true } });
});

test('a bootstrap relay marked write:false is never a write target', () => {
  const m = P.relayMap({ list: null, configured: CONFIGURED, bootstrap: true });
  assert.deepEqual(plain(P.writeRelays(m)), ['wss://boot']);
});

test('a kind:10002 reads the way NIP-65 says', () => {
  assert.deepEqual(plain(P.listFromTags([
    ['r', 'wss://both'], ['r', 'wss://r', 'read'], ['r', 'wss://w', 'write'],
    ['p', 'x'], ['r'], ['r', 'wss://odd', 'sometimes'],
  ])), { read: ['wss://both', 'wss://r'], write: ['wss://both', 'wss://w'] });
  assert.equal(P.listFromTags([]), null, 'a list naming no relay is no list');
  assert.equal(P.listFromTags(undefined), null);
});

// ---- the background -------------------------------------------------------------------

const bg = read('background.js');
function liftBg(decl) {
  const at = bg.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl);
  const open = bg.indexOf('{', at);
  let depth = 0;
  for (let j = open; j < bg.length; j++) {
    if (bg[j] === '{') depth++;
    else if (bg[j] === '}' && --depth === 0) return bg.slice(at, j + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}

const PK = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

function background(store) {
  const sget = async (keys) => {
    const out = {};
    for (const k of [].concat(keys)) if (store[k] !== undefined) out[k] = structuredClone(store[k]);
    return out;
  };
  const sset = async (obj) => { Object.assign(store, structuredClone(obj)); };
  // eslint-disable-next-line no-new-func
  return new Function('sget', 'sset', 'RELAY_POLICY', 'DEFAULT_RELAYS', `
    const NIP65_STORE = 'sidecar_nip65';
    let nip65StoreWrites = Promise.resolve();
    ${liftBg('async function relaysForAccount(')}
    ${liftBg('function rememberSignedRelayList(')}
    return { relaysForAccount, rememberSignedRelayList };`)(sget, sset, P, { 'wss://default': { read: true, write: true } });
}

test('THE BACKGROUND ANSWERS FROM THE ACCOUNT\'S SAVED LIST AND ITS OWN SWITCH', async () => {
  const store = {
    sidecar_relays: CONFIGURED,
    sidecar_settings: { nip65OnlyBy: { [PK]: true } },
    sidecar_nip65: { [PK]: { ...LIST, at: 1 }, [OTHER]: { read: ['wss://theirs'], write: ['wss://theirs'], at: 1 } },
  };
  const b = background(store);
  assert.deepEqual(Object.keys(await b.relaysForAccount(PK)), ['wss://mine-read', 'wss://mine-both', 'wss://mine-write'],
    'bootstrap off: declared only');
  assert.deepEqual(Object.keys(await b.relaysForAccount(OTHER)), ['wss://theirs', 'wss://boot', 'wss://boot-readonly'],
    'another account, switch on: its own list plus bootstrap, never the first account\'s');
});

test('an account with nothing saved: bootstrap when on, nothing when off', async () => {
  const on = background({ sidecar_relays: CONFIGURED });
  assert.deepEqual(plain(await on.relaysForAccount(PK)), CONFIGURED);
  const off = background({ sidecar_relays: CONFIGURED, sidecar_settings: { nip65OnlyBy: { [PK]: true } } });
  assert.deepEqual(plain(await off.relaysForAccount(PK)), {});
});

test('no configured relays saved yet falls back to the defaults', async () => {
  assert.deepEqual(Object.keys(await background({}).relaysForAccount(PK)), ['wss://default']);
});

test('A KIND:10002 IT SIGNS BECOMES THAT ACCOUNT\'S SAVED LIST', async () => {
  const store = { sidecar_nip65: { [OTHER]: { read: ['wss://theirs'], write: [], at: 1 } } };
  const b = background(store);
  await b.rememberSignedRelayList({ kind: 10002, pubkey: PK, tags: [['r', 'wss://new']] });
  assert.deepEqual(store.sidecar_nip65[PK].write, ['wss://new']);
  assert.deepEqual(store.sidecar_nip65[OTHER].read, ['wss://theirs'], 'other accounts untouched');
});

test('a signed empty list clears the saved one, and anything else is ignored', async () => {
  const store = { sidecar_nip65: { [PK]: { ...LIST, at: 1 } } };
  const b = background(store);
  await b.rememberSignedRelayList({ kind: 1, pubkey: PK, tags: [['r', 'wss://nope']] });
  assert.ok(store.sidecar_nip65[PK], 'a note is not a relay list');
  await b.rememberSignedRelayList({ kind: 10002, pubkey: 'not-hex', tags: [['r', 'wss://nope']] });
  assert.equal(Object.keys(store.sidecar_nip65).length, 1);
  await b.rememberSignedRelayList({ kind: 10002, pubkey: PK, tags: [] });
  assert.equal(store.sidecar_nip65[PK], undefined);
});

test('two lists signed at once both land', async () => {
  const store = {};
  const b = background(store);
  await Promise.all([
    b.rememberSignedRelayList({ kind: 10002, pubkey: PK, tags: [['r', 'wss://a']] }),
    b.rememberSignedRelayList({ kind: 10002, pubkey: OTHER, tags: [['r', 'wss://b']] }),
  ]);
  assert.ok(store.sidecar_nip65[PK] && store.sidecar_nip65[OTHER], 'serialized, so neither write drops the other');
});

test('getRelays answers for the site\'s account, and both signing paths save a list', () => {
  assert.match(bg, /if \(method === 'getRelays'\) \{\s*result = await relaysForAccount\(activePubkey\);/);
  assert.match(bg, /if \(method === 'signEvent' && result && result\.kind === 10002\) await rememberSignedRelayList\(result\);/);
  assert.match(liftBg("case 'SIDECAR_OWNER_SIGN': {"), /if \(result && result\.kind === 10002\) await rememberSignedRelayList\(result\);/);
});

// ---- loaded everywhere it is used ------------------------------------------------------

test('the module is loaded by the Chrome worker, the Firefox background and the panel', () => {
  assert.match(bg, /importScripts\([^)]*'relay-policy\.js'/);
  const manifest = JSON.parse(read('manifest.json'));
  const scripts = manifest.background.scripts;
  assert.ok(scripts.indexOf('relay-policy.js') !== -1 && scripts.indexOf('relay-policy.js') < scripts.indexOf('background.js'),
    'Firefox loads it before background.js');
  const html = read('sidepanel.html');
  assert.ok(html.indexOf('src="relay-policy.js"') !== -1 && html.indexOf('src="relay-policy.js"') < html.indexOf('src="sidepanel.js"'),
    'the panel loads it before sidepanel.js');
});

// ---- the read half: where notifications are read -----------------------------------------

test('readRelays is the inbox: declared read relays plus the bootstrap set, and nothing new', () => {
  const on = P.readRelays(P.relayMap({ list: LIST, configured: CONFIGURED, bootstrap: true }));
  assert.deepEqual(plain(on), ['wss://mine-read', 'wss://mine-both', 'wss://boot', 'wss://boot-readonly'],
    'declared read relays first, then the bootstrap relays that read');
  assert.ok(!on.includes('wss://mine-write'), 'a write-only declared relay is not an inbox');
  // Off: declared read relays alone. No list: the bootstrap set, or nothing when off.
  assert.deepEqual(plain(P.readRelays(P.relayMap({ list: LIST, configured: CONFIGURED, bootstrap: false }))),
    ['wss://mine-read', 'wss://mine-both']);
  assert.deepEqual(plain(P.readRelays(P.relayMap({ list: null, configured: CONFIGURED, bootstrap: true }))),
    ['wss://boot', 'wss://boot-readonly']);
  assert.deepEqual(plain(P.readRelays(P.relayMap({ list: null, configured: CONFIGURED, bootstrap: false }))), []);
  // Every relay it names came from the account's list or from Settings.
  const named = new Set([...LIST.read, ...LIST.write, ...Object.keys(CONFIGURED)]);
  for (const u of on) assert.ok(named.has(u), u + ' was not named by the account or Settings');
});

test('the bell subscribes on the inbox, not on the bootstrap set alone', () => {
  // A NIP-65 client delivers a reply to the recipient's declared read relays. Reading only
  // the bootstrap set missed every reply that landed on a declared relay no bootstrap
  // relay mirrored (reported 2026-09-30).
  const sp = read('sidepanel.js').replace(/^\s*\/\/.*$/gm, '');
  const fn = sp.slice(sp.indexOf('async function inboxRelays('));
  const body = fn.slice(0, fn.indexOf('\n  }\n'));
  assert.match(body, /P\.readRelays\(P\.relayMap\(\{ list: info\.list, configured, bootstrap \}\)\)/,
    'the inbox is the shared rule, not a second copy of it');
  // Bootstrap relays off still reads them for notifications unless the account said no:
  // an inbox alone missed replies other clients left on their own relays (2026-10-01).
  assert.match(body, /const bootstrap = !nip65Only \|\| await notifBootstrapFor\(pubkey\);/);
  assert.match(body, /if \(!bootstrap && !info\.resolved && !info\.stale\) return \[\];/);
  assert.doesNotMatch(body, /wss:\/\//, 'the inbox names no relay of its own');
  const init = sp.slice(sp.indexOf('async function initNotifSubs('));
  const initBody = init.slice(0, init.indexOf('\n  async function ') > 0 ? init.indexOf('\n  async function ') : 20000);
  assert.match(initBody, /const inbox = await inboxRelays\(a\.pubkey\);/);
  assert.match(initBody, /let liveRelays = inbox;/);
  assert.match(initBody, /cache\.refetch\(\{ keepLive: true \}\)/, 'startup loads history some other way than the inbox refresh');
  assert.match(initBody, /const urls = await inboxRelays\(a\.pubkey\);/, 'the refresh button reads the inbox too');
});

test('the uploader message uses the requested account and preserves its relay policy', async () => {
  const start = bg.indexOf("      case 'SIDECAR_GET_ACCOUNT_RELAYS':");
  assert.ok(start >= 0);
  const end = bg.indexOf('        break;', start) + '        break;'.length;
  const dispatch = new Function('message', 'relaysForAccount', 'KS', `return (async () => {
    let result;
    switch (message.type) { ${bg.slice(start, end)} }
    return result;
  })();`);
  const store = {
    sidecar_relays: CONFIGURED,
    sidecar_settings: { nip65OnlyBy: { [PK]: true } },
    sidecar_nip65: { [PK]: { ...LIST, at: 1 } },
  };
  const b = background(store);
  const KS = { getActivePubkey: async () => OTHER };
  const result = await dispatch({ type: 'SIDECAR_GET_ACCOUNT_RELAYS', pubkey: PK }, b.relaysForAccount, KS);
  assert.deepEqual(Object.keys(result), ['wss://mine-read', 'wss://mine-both', 'wss://mine-write']);
  assert.equal(result['wss://mine-write'].write, true);
  assert.deepEqual(plain(await dispatch({ type: 'SIDECAR_GET_ACCOUNT_RELAYS' }, b.relaysForAccount, KS)), CONFIGURED);
});

// ---- built-in relay sets, indexers, starter relays, reset-to-defaults ------------------

test('indexer, starter, and default relay helpers enforce single source of truth', () => {
  assert.ok(P.INDEXER_RELAYS.includes('wss://purplepag.es'));
  assert.ok(P.INDEXER_RELAYS.includes('wss://profiles.nostr1.com'));
  assert.ok(P.INDEXER_RELAYS.includes('wss://user.kindpag.es'));
  assert.ok(!P.INDEXER_RELAYS.includes('wss://indexer.coracle.social'),
    'indexer.coracle.social serves kind:10002 only, not kind:0 profiles');
  assert.ok(P.NIP65_INDEXER_RELAYS.includes('wss://indexer.coracle.social'));
  for (const u of P.INDEXER_RELAYS) assert.ok(P.NIP65_INDEXER_RELAYS.includes(u));
  for (const u of P.NIP65_INDEXER_RELAYS) {
    assert.equal(P.isIndexerUrl(u), true);
    assert.equal(P.isIndexerUrl(u.toUpperCase() + '/'), true);
  }
  assert.equal(P.isIndexerUrl('wss://relay.primal.net'), false);

  const PK = 'ab'.repeat(32);
  const starters = P.starterRelayList(PK);
  assert.deepEqual([...starters].map((r) => r.url), [...P.starterRelaysFor(PK)]);
  assert.ok(starters.every((r) => r.read === true && r.write === true));

  const m1 = P.defaultRelayMap();
  const m2 = P.defaultRelayMap();
  assert.notEqual(m1, m2, 'defaultRelayMap returns a fresh mutable copy');
  assert.equal(P.sameRelayMap(m1, P.DEFAULT_RELAYS), true);
  m2['wss://relay.primal.net'].write = false;
  assert.equal(P.sameRelayMap(m1, m2), false);
  assert.equal(P.sameRelayMap(
    { 'WSS://Relay.Primal.Net/': { read: true, write: true } },
    { 'wss://relay.primal.net': { read: true, write: true } }
  ), true);
});

test('SIDECAR_SET_RELAYS with relays: null clears custom override so maintained defaults apply', () => {
  const start = bg.indexOf("case 'SIDECAR_SET_RELAYS':");
  assert.ok(start > 0);
  const handler = bg.slice(start, bg.indexOf("break;", start) + 6);
  assert.match(handler, /message\.relays === null/);
  assert.match(handler, /chrome\.storage\.local\.remove\('sidecar_relays'/);
  assert.match(handler, /defaultRelayMap\(\)/);
});

test('new-account profile wizard offers starter kind:10002 relay list and enables nip65Only when published', () => {
  const sp = read('sidepanel.js');
  const start = sp.indexOf('function profileSetupWizard(');
  assert.ok(start > 0);
  const wiz = sp.slice(start, start + 14000);
  assert.match(wiz, /starterRelaysFor\(newPubkey\)/);
  assert.match(wiz, /publishNip65\(/);
  assert.match(wiz, /SIDECAR_SET_NIP65_ONLY/);
});

// NEW ACCOUNTS SPREAD OUT. Every account used to get the same four starter relays, two of
// them the largest on the network, so every new key landed on the same servers. Now the first
// of the pool is always ticked, one more comes from the widely read relays after it, and the
// third from anything but the largest, chosen by the key: the same account always gets the
// same relays (the setup card and the Profile tab's later offer agree), different accounts
// get different ones, and the largest relays are there to choose but never ticked by default.
test('starter relays: a stable per-account pick, one widely read, never the largest', () => {
  const crypto = require('node:crypto');
  const reach = [...P.STARTER_RELAYS.slice(1, 1 + P.STARTER_REACH)];
  const seen = new Map();
  const combos = new Set();
  const N = 6000;
  for (let i = 0; i < N; i++) {
    const pk = crypto.randomBytes(32).toString('hex');
    const pick = [...P.starterRelaysFor(pk)];
    assert.equal(pick.length, P.STARTER_PICK);
    assert.equal(new Set(pick).size, pick.length, 'a relay picked twice');
    assert.equal(pick[0], P.STARTER_RELAYS[0], 'the first relay is always ticked');
    assert.ok(pick.some((u) => reach.includes(u)), 'no widely read relay in ' + pick);
    assert.ok(!pick.some((u) => P.STARTER_LARGE.includes(u)), 'a largest relay ticked by default: ' + pick);
    assert.deepEqual(pick, [...P.STARTER_RELAYS.filter((u) => pick.includes(u))], 'not in pool order');
    assert.deepEqual([...P.starterRelaysFor(pk.toUpperCase())], pick, 'the same key picked differently');
    for (const u of pick) seen.set(u, (seen.get(u) || 0) + 1);
    combos.add(pick.join());
  }
  assert.deepEqual([...P.STARTER_LARGE].sort(), ['wss://relay.damus.io', 'wss://relay.ditto.pub', 'wss://relay.primal.net']);
  for (const u of P.STARTER_RELAYS.slice(1).filter((v) => !P.STARTER_LARGE.includes(v))) {
    const share = (seen.get(u) || 0) / N;
    assert.ok(share > 0.12 && share < 0.6, u + ' ticked for ' + Math.round(share * 100) + '% of accounts');
  }
  assert.equal(combos.size, 9);
});
