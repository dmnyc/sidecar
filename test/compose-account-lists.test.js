'use strict';

// TAGGING IN THE FULL-SIZE COMPOSER FINDS WHO THE PANEL FINDS. It read the account's follow list
// and its search relays (kind 10007) from Settings' relays alone, so for an account that keeps
// both on the relays it declares, the @ dropdown had neither. This runs compose.js's own
// functions, with the real search module, against relays that hold each list in one place only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const src = read('compose.js');
function between(from, to) {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  if (a === -1 || b === -1) throw new Error('markers not found: ' + from);
  return src.slice(a, b);
}

const ME = 'a'.repeat(64), PAL = 'b'.repeat(64);
const SETTINGS = 'wss://settings.test', OWN = 'wss://own.test', SEARCH = 'wss://search.test';

function build({ holds, settingsRelaysOff = false }) {
  const asked = [];
  const answer = (relays, filter) => {
    for (const url of relays) asked.push([url, filter.kinds[0]]);
    return relays.flatMap((url) => holds[url] || []).filter((e) => filter.kinds.includes(e.kind) && (!filter.authors || filter.authors.includes(e.pubkey)));
  };
  const ctx = vm.createContext({ console, URL, setTimeout, clearTimeout, asked });
  ctx.self = ctx; ctx.window = ctx;
  vm.runInContext(read('relay-policy.js'), ctx);
  vm.runInContext(read('name-search.js'), ctx);
  ctx.thePool = {
    get: async (relays, filter) => answer(relays, filter)[0] || null,
    querySync: async (relays, filter) => answer(relays, filter),
    subscribeMany: (relays, filter, h) => { const got = answer(relays, filter); setTimeout(() => { got.forEach((e) => h.onevent && h.onevent(e)); if (h.oneose) h.oneose(); }, 0); return { close() {} }; },
  };
  ctx.call = async ({ type, pubkey }) => {
    const configured = { [SETTINGS]: { read: true, write: true } };
    if (type === 'SIDECAR_GET_RELAYS') return configured;
    assert.equal(type, 'SIDECAR_GET_ACCOUNT_RELAYS');
    assert.equal(pubkey, ME);
    return ctx.SidecarRelayPolicy.relayMap({ list: { read: [], write: [OWN] }, configured, bootstrap: !settingsRelaysOff });
  };
  ctx.chrome = { storage: { local: { get: (_k, cb) => cb({ sidecar_settings: { nameSearch: 'account' } }) }, onChanged: { addListener() {} } } };
  ctx.SC = { personAka: () => [], personNip05: () => '', queryProfilesBatched: async (query, relays, authors) => new Map((await query(relays, { kinds: [0], authors })).map((e) => [e.pubkey, e])) };
  return vm.runInContext(`(() => {
    const NT = { verifyEvent: () => true, nip19: { npubEncode: (p) => p } };
    const state = { activePubkey: '${ME}' };
    const profileCache = new Map();
    let followCache = null;
    const shortNpub = (s) => s, t = (s) => s, h = () => ({}), pool = () => thePool;
    const metaName = (m) => m.name || null;
    ${between('  async function relayUrls(writableOnly)', "  // ---- drafts on relays (NIP-37), this page's end")}
    ${between('  let followLoad = null;', '  // ---- the global name search')}
    ${between('  const NS = window.SidecarNameSearch;', '  const na = {')}
    return { getFollowList, naPlan, naSetting, asked };
  })()`, ctx);
}

const follows = { kind: 3, pubkey: ME, created_at: 2, content: '', tags: [['p', PAL]] };
const pal = { kind: 0, pubkey: PAL, created_at: 1, content: JSON.stringify({ name: 'Pal' }), tags: [] };
const searchRelays = { kind: 10007, pubkey: ME, created_at: 2, content: '', tags: [['relay', SEARCH]] };

test('a follow list on the account’s own relay is found', async () => {
  const c = build({ holds: { [OWN]: [follows, pal] } });
  assert.equal((await c.getFollowList()).map((p) => p.name).join(), 'Pal');
});

test('so is its list of search relays, and the search is on', async () => {
  const c = build({ holds: { [OWN]: [searchRelays] } });
  assert.equal(await c.naSetting(), true, 'the account’s search relays were not found');
  assert.ok(JSON.stringify(await c.naPlan()).includes('search.test'));
});

test('one on a public indexer is found', async () => {
  const c = build({ holds: { 'wss://purplepag.es': [follows, pal] } });
  assert.equal((await c.getFollowList()).length, 1);
});

test('Settings’ relays still answer, unless the account turned them off', async () => {
  const on = build({ holds: { [SETTINGS]: [follows, pal] } });
  assert.equal((await on.getFollowList()).length, 1);
  const off = build({ holds: { [SETTINGS]: [follows, pal] }, settingsRelaysOff: true });
  assert.equal((await off.getFollowList()).length, 0);
  await off.naPlan();
  assert.equal(off.asked.some(([url]) => url === SETTINGS), false, 'a relay the account turned off was asked');
});
