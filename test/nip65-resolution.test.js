'use strict';

// Unit coverage for the NIP-65 lookup's three-way answer: published, absent, or
// unknown-because-the-relays-did-not-answer.
//
// The bug this pins down: getNip65 raced the lookup against a 6s timeout and returned
// plain `null` for BOTH "this account has published no relay list" and "the relays never
// replied". Two callers then did the wrong thing with that null, and both failures were
// silent:
//
//   * postRelays, in NIP-65-only mode, returned an EMPTY publish list. The note went
//     nowhere and the user was told "No relays configured (add some in Settings)" —
//     advice that is wrong twice over, since the relays were configured and it was the
//     lookup that failed.
//
//   * loadNip65Editor fell through to the app's GLOBAL configured relay map (one setting
//     shared by every account) and labeled it "Loaded from your current relay list." One
//     click of Publish would then have signed those defaults over a real, published
//     kind:10002 — a replaceable event, so the real list is simply gone.
//
// The distinction already existed inside the function as `gotEvent`; it was discarded at
// the return. These tests exist so it cannot be discarded again.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');

// Brace-matched rather than regex-terminated: several of these functions contain nested
// blocks that a non-greedy /\n  \}/ would stop at, lifting half a function that still
// parses and quietly tests nothing.
function lift(decl) {
  const at = source.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl + ' in sidepanel.js');
  const open = source.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return source.slice(at, i + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}

function liftLine(pattern, label) {
  const m = source.match(pattern);
  if (!m) throw new Error('Could not find ' + label + ' in sidepanel.js');
  return m[0];
}

// deps.event      the kind:10002 the pool returns, or null for "answered, nothing there"
// deps.timeout    true = the pool never resolves, so the 6s race wins
// deps.unreachable true = the pool resolves at once with no relay having answered
// deps.stored     what is already in chrome.storage.local under sidecar_nip65
// deps.only       nip65-only mode for the active account
// deps.configured the global relay map behind SIDECAR_GET_RELAYS
const { withI18n } = require('./helpers/i18n.js');
function harness(deps = {}) {
  const store = deps.stored ? { sidecar_nip65: deps.stored } : {};
  const authRefreshes = [];
  let repaints = 0;
  let fakeNow = deps.now || null;
  const Clock = fakeNow ? { now: () => fakeNow() } : Date;
  const ctx = {
    console,
    Date: Clock,
    document: deps.document || { visibilityState: 'visible' },
    refreshAuthRelays: async (pk) => { authRefreshes.push(pk); },
    repaintNip65: () => { repaints++; },
    Promise,
    Array,
    Set,
    Map,
    Error,
    Symbol,
    // structuredClone on both sides, or the mock hands back a live reference and a
    // dropped write still looks like it landed.
    chrome: {
      runtime: {},
      storage: {
        local: {
          get: (key, cb) => cb(structuredClone(store[key] !== undefined ? { [key]: store[key] } : {})),
          set: (obj, cb) => {
            Object.assign(store, structuredClone(obj));
            cb();
          },
        },
      },
    },
    // The 6s race is real time in the source, so a "timeout" here is a promise that
    // simply never settles; setTimeout is left as the host's.
    setTimeout,
    // deps.unreachable: every relay failed to connect, which the real pool reports fast
    // and empty. It must not read as "answered, nothing there".
    poolQueryAnswered: () => (deps.timeout ? new Promise(() => {})
      : Promise.resolve(deps.unreachable ? { events: [], answered: false }
        : { events: deps.event ? [deps.event] : [], answered: true })),
    relayUrls: async (writableOnly) => (writableOnly ? ['wss://configured-write'] : ['wss://configured']),
    nip65OnlyFor: async () => !!deps.only,
    call: async (msg) => {
      if (msg.type === 'SIDECAR_GET_RELAYS') {
        // One read-only relay and one writable, so postRelays is seen to honor write:false.
        return deps.configured || {
          'wss://configured': { read: true, write: false },
          'wss://configured-write': { read: true, write: true },
        };
      }
      throw new Error('unexpected ' + msg.type);
    },
    state: { activePubkey: 'a'.repeat(64) },
  };
  withI18n(ctx);
  vm.createContext(ctx);
  // The shared relay rule, loaded the way the panel loads it (self.SidecarRelayPolicy).
  ctx.self = ctx;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'relay-policy.js'), 'utf8'), ctx);
  vm.runInContext(
    [
      liftLine(/const NIP65_TTL = [^;]+;/, 'NIP65_TTL'),
      liftLine(/const NIP65_STORE = '[^']*';/, 'NIP65_STORE'),
      liftLine(/const NIP65_TIMED_OUT = Symbol\([^)]*\);/, 'NIP65_TIMED_OUT'),
      liftLine(/const NIP65_INDEXER_GRACE_MS = \d+;/, 'NIP65_INDEXER_GRACE_MS'),
      liftLine(/const NIP65_INDEXER_GRACE_AFTER_MS = \d+;/, 'NIP65_INDEXER_GRACE_AFTER_MS'),
      liftLine(/let nip65IndexersQuietAt = 0;/, 'nip65IndexersQuietAt'),
      liftLine(/const NIP65_INDEXER_QUIET_MS = [^;]+;/, 'NIP65_INDEXER_QUIET_MS'),
      liftLine(/const nip65Cache = new Map\(\);[^\n]*/, 'nip65Cache'),
      liftLine(/const nip65FetchedAt = new Map\(\);[^\n]*/, 'nip65FetchedAt'),
      liftLine(/const nip65Inflight = new Map\(\);/, 'nip65Inflight'),
      lift('function sameNip65List('),
      lift('function isNip65Fresh('),
      lift('async function loadNip65Store('),
      liftLine(/let nip65Writes = Promise\.resolve\(\);/, 'nip65Writes'),
      lift('function rememberNip65('),
      lift('async function recallNip65('),
      lift('function forgetNip65('),
      lift('async function getNip65Info('),
      lift('async function lookupNip65Info('),
      lift('async function getNip65('),
      lift('function syncNip65FromStorage('),
      liftLine(/let nip65RefreshInFlight = false;/, 'nip65RefreshInFlight'),
      lift('function refreshStaleNip65('),
      lift('class RelayListUnavailable'),
      lift('async function postRelays('),
      lift('async function loadNip65Editor('),
      'globalThis.NIP65_TTL = NIP65_TTL;',
      'globalThis.nip65Cache = nip65Cache;',
      "Object.defineProperty(globalThis, 'nip65IndexersQuietAt', { get: () => nip65IndexersQuietAt, set: (v) => { nip65IndexersQuietAt = v; } });",
      'globalThis.NIP65_INDEXER_QUIET_MS = NIP65_INDEXER_QUIET_MS;',
      'globalThis.nip65FetchedAt = nip65FetchedAt;',
      'globalThis.getNip65Info = getNip65Info;',
      'globalThis.getNip65 = getNip65;',
      'globalThis.postRelays = postRelays;',
      'globalThis.loadNip65Editor = loadNip65Editor;',
      'globalThis.recallNip65 = recallNip65;',
      'globalThis.forgetNip65 = forgetNip65;',
      'globalThis.syncNip65FromStorage = syncNip65FromStorage;',
      'globalThis.refreshStaleNip65 = refreshStaleNip65;',
      'globalThis.__store = () => store;',
    ].join('\n'),
    ctx
  );
  ctx.__rawStore = store;
  ctx.__authRefreshes = authRefreshes;
  ctx.__repaints = () => repaints;
  return ctx;
}

const PK = 'a'.repeat(64);
const listEvent = {
  pubkey: PK,
  created_at: 1,
  tags: [
    ['r', 'wss://declared-both'],
    ['r', 'wss://declared-read', 'read'],
    ['r', 'wss://declared-write', 'write'],
  ],
};
const REMEMBERED = { read: ['wss://old-read'], write: ['wss://old-write'], at: 123 };

// ---- the three-way answer ------------------------------------------------------

test('a relay list that comes back is resolved and not stale', async () => {
  const ctx = harness({ event: listEvent });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, true);
  assert.equal(info.stale, false);
  assert.deepEqual([...info.list.write], ['wss://declared-both', 'wss://declared-write']);
});

test('relays that answer with nothing is resolved — the account has no list', async () => {
  const ctx = harness({ event: null });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, true, 'an answer of "none" is still an answer');
  assert.equal(info.list, null);
});

test('a lookup that times out is NOT resolved', async () => {
  const ctx = harness({ timeout: true });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, false, 'the whole point: a timeout is not evidence of absence');
});

test('a timeout falls back to the last list we genuinely saw, flagged stale', async () => {
  const ctx = harness({ timeout: true, stored: { [PK]: REMEMBERED } });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, false);
  assert.equal(info.stale, true);
  assert.deepEqual([...info.list.write], ['wss://old-write']);
});

test('a successful lookup is remembered for the next failure', async () => {
  const ctx = harness({ event: listEvent });
  await ctx.getNip65Info(PK);
  const kept = await ctx.recallNip65(PK);
  assert.deepEqual([...kept.write], ['wss://declared-both', 'wss://declared-write']);
});

test('a remembered list belonging to another account is never served for this one', async () => {
  const ctx = harness({ timeout: true, stored: { ['b'.repeat(64)]: REMEMBERED } });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.list, null, 'the store is keyed per pubkey');
  assert.equal(info.stale, false);
});

// ---- offline: the pool answers fast, and nobody actually answered ---------------
//
// The browser test that found this: offline, the configured half resolved empty in
// milliseconds, read as "this account has no list", was cached for the session, and
// deleted the remembered list from disk.

test('OFFLINE IS NOT "NO RELAY LIST"', async () => {
  const ctx = harness({ unreachable: true });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, false, 'no relay answered, so nothing is known');
});

test('OFFLINE NEVER DELETES THE REMEMBERED LIST', async () => {
  const ctx = harness({ unreachable: true, stored: { [PK]: REMEMBERED } });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.stale, true, 'it serves the remembered list instead');
  assert.deepEqual([...info.list.read], ['wss://old-read']);
  await ctx.getNip65Info(PK); // and again, in case a write was queued
  assert.notEqual(await ctx.recallNip65(PK), null, 'the list that carries the account through the outage is still on disk');
});

test('offline is not cached: the next call asks again', async () => {
  const ctx = harness({ stored: { [PK]: REMEMBERED } });
  sweep(ctx, { 'wss://configured': 'unreachable', 'wss://old-read': 'unreachable' });
  assert.equal((await ctx.getNip65Info(PK)).resolved, false);
  sweep(ctx, { 'wss://configured': listEvent });
  const back = await ctx.getNip65Info(PK);
  assert.equal(back.resolved, true, 'once the network is back, the real answer comes through');
});

// ---- postRelays: the failure that lost notes -----------------------------------

test('nip65-only with an unresolved lookup and nothing remembered refuses to publish', async () => {
  const ctx = harness({ timeout: true, only: true });
  await assert.rejects(() => ctx.postRelays(), /Could not load your relay list/);
});

test('the refusal never resolves to an empty relay list', async () => {
  const ctx = harness({ timeout: true, only: true });
  const targets = await ctx.postRelays().catch(() => 'threw');
  assert.equal(targets, 'threw', 'returning [] is what published notes into the void');
});

test('nip65-only with a remembered list publishes to the declared relays', async () => {
  const ctx = harness({ timeout: true, only: true, stored: { [PK]: REMEMBERED } });
  assert.deepEqual([...(await ctx.postRelays())], ['wss://old-write']);
});

test('nip65-only never falls back to the relays the account opted out of', async () => {
  const ctx = harness({ timeout: true, only: true, stored: { [PK]: REMEMBERED } });
  const targets = await ctx.postRelays();
  assert.ok(!targets.includes('wss://configured-write'), 'that would break the setting silently');
});

test('without nip65-only a fresh account still publishes to configured relays', async () => {
  const ctx = harness({ event: null });
  assert.deepEqual([...(await ctx.postRelays())], ['wss://configured-write']);
});

test('without nip65-only the declared and configured sets are unioned', async () => {
  const ctx = harness({ event: listEvent });
  const targets = await ctx.postRelays();
  assert.deepEqual([...targets], ['wss://declared-both', 'wss://declared-write', 'wss://configured-write']);
});

// ---- the editor: the failure that could overwrite a real list -------------------

test('a published list is labeled published', async () => {
  const ctx = harness({ event: listEvent });
  const res = await ctx.loadNip65Editor(PK);
  assert.equal(res.state, 'published');
  assert.equal(res.relays.length, 3);
});

test('an unresolved lookup with nothing remembered yields no relays at all', async () => {
  const ctx = harness({ timeout: true });
  const res = await ctx.loadNip65Editor(PK);
  assert.equal(res.state, 'unknown');
  assert.deepEqual([...res.relays], [], 'pre-filling here is what let defaults overwrite a real list');
});

test('an unresolved lookup never shows the global configured map', async () => {
  const ctx = harness({
    timeout: true,
    configured: { 'wss://someone-elses': { read: true, write: true } },
  });
  const res = await ctx.loadNip65Editor(PK);
  assert.ok(
    !res.relays.some((r) => r.url === 'wss://someone-elses'),
    'sidecar_relays is one global setting, not this account'
  );
});

test('a remembered list is offered but marked as remembered', async () => {
  const ctx = harness({ timeout: true, stored: { [PK]: REMEMBERED } });
  const res = await ctx.loadNip65Editor(PK);
  assert.equal(res.state, 'remembered');
  assert.equal(res.relays.length, 2);
});

test('a genuinely unpublished account is seeded from vetted starter relays, and says so', async () => {
  const ctx = harness({ event: null });
  const res = await ctx.loadNip65Editor(PK);
  assert.equal(res.state, 'none', 'there is no list to overwrite, so seeding is safe here');
  assert.deepEqual(
    [...res.relays].map((r) => r.url),
    [...ctx.SidecarRelayPolicy.starterRelaysFor(PK)],
    'this account\'s pick from the pool, the same three the setup card ticked'
  );
  assert.equal(res.relays.length, ctx.SidecarRelayPolicy.STARTER_PICK);
  assert.ok(res.relays.every((r) => r.read && r.write));
});

test('read and write markers survive the round trip into editor rows', async () => {
  const ctx = harness({ event: listEvent });
  const res = await ctx.loadNip65Editor(PK);
  const byUrl = Object.fromEntries(res.relays.map((r) => [r.url, r]));
  assert.deepEqual(
    [byUrl['wss://declared-read'].read, byUrl['wss://declared-read'].write],
    [true, false]
  );
  assert.deepEqual(
    [byUrl['wss://declared-both'].read, byUrl['wss://declared-both'].write],
    [true, true]
  );
});

test('retrying drops the remembered list so the next load is a real lookup', async () => {
  const ctx = harness({ timeout: true, stored: { [PK]: REMEMBERED } });
  assert.notEqual(await ctx.recallNip65(PK), null);
  await ctx.forgetNip65(PK);
  assert.equal(await ctx.recallNip65(PK), null);
});

// ---- the lookup sweep: where a fresh session is allowed to ask ------------------
//
// A cold cache plus an account whose kind:10002 lives only outside the configured set
// was unreachable: the lookup never asked anywhere it had not been told to. The relays
// remembered from an earlier session (read AND write: lists get PUBLISHED to write
// relays) now get a lookup of their own.
//
// Its OWN lookup, not a merged relay set. get() waits for every relay it asked, so one
// remembered relay that hangs would push a merged query past the 6s race; a timeout is
// never cached, so every later call would sit out the full six seconds all session.

// A pool that answers per relay set: `byFirst` maps the first relay of a query to what
// that query returns ('hang' for a promise that never settles).
function sweep(ctx, byFirst) {
  const seen = [];
  ctx.poolQueryAnswered = async (relays, filter, params) => {
    seen.push([...relays]);
    const r = byFirst[relays[0]];
    // A hung relay set still honors the pool's `until` cutoff, as the real pool does.
    if (r === 'hang') return params && params.until
      ? params.until.then(() => ({ events: [], answered: false }))
      : new Promise(() => {});
    if (r === 'unreachable') return { events: [], answered: false };
    return { events: r ? [r] : [], answered: true };
  };
  return seen;
}

const newer = { ...listEvent, created_at: 2, tags: [['r', 'wss://newer']] };

test('a fresh session sweeps configured, NIP-65 indexers, and remembered relays as SEPARATE lookups', async () => {
  const ctx = harness({ stored: { [PK]: REMEMBERED } });
  const seen = sweep(ctx, {});
  await ctx.getNip65Info(PK);
  const indexers = [...ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS];
  assert.deepEqual(seen, [['wss://configured'], indexers, ['wss://old-read', 'wss://old-write']]);
});

test('with nothing remembered the sweep asks configured and NIP-65 indexers separately', async () => {
  const ctx = harness();
  const seen = sweep(ctx, {});
  await ctx.getNip65Info(PK);
  const indexers = [...ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS];
  assert.deepEqual(seen, [['wss://configured'], indexers]);
});

test('another account\'s remembered list stays out of this lookup', async () => {
  const ctx = harness({ stored: { ['b'.repeat(64)]: REMEMBERED } });
  const seen = sweep(ctx, {});
  await ctx.getNip65Info(PK);
  const indexers = [...ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS];
  assert.deepEqual(seen, [['wss://configured'], indexers]);
});

test('a remembered relay that is also configured is asked once, in the configured half', async () => {
  const ctx = harness({ stored: { [PK]: { read: ['wss://configured'], write: ['wss://old-write'], at: 1 } } });
  const seen = sweep(ctx, {});
  await ctx.getNip65Info(PK);
  const indexers = [...ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS];
  assert.deepEqual(seen, [['wss://configured'], indexers, ['wss://old-write']]);
});

test('a list findable ONLY on the NIP-65 indexers is found even when configured relays hang', async () => {
  const ctx = harness();
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  sweep(ctx, { 'wss://configured': 'hang', [firstIndexer]: listEvent });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, true);
  assert.equal(info.stale, false);
  assert.deepEqual([...info.list.write], ['wss://declared-both', 'wss://declared-write']);
  assert.notEqual(await ctx.recallNip65(PK), null);
});

test('a hanging indexer half never blocks an answer from configured relays', async () => {
  const ctx = harness();
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  sweep(ctx, { 'wss://configured': listEvent, [firstIndexer]: 'hang' });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, true);
  assert.deepEqual([...info.list.read], ['wss://declared-both', 'wss://declared-read']);
});

test('a hanging indexer half costs only its short grace once configured relays return the list', async () => {
  const ctx = harness();
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  sweep(ctx, { 'wss://configured': listEvent, [firstIndexer]: 'hang' });
  const t0 = Date.now();
  const info = await ctx.getNip65Info(PK);
  const ms = Date.now() - t0;
  assert.equal(info.resolved, true);
  assert.ok(ms < 2500, `settled in ${ms}ms, not the six-second window`);
});

test('right after the indexers were found silent, the next lookup waits only the short grace', async () => {
  const ctx = harness();
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  sweep(ctx, { 'wss://configured': listEvent, [firstIndexer]: 'hang' });
  const t0 = Date.now();
  await ctx.getNip65Info(PK);
  const first = Date.now() - t0;
  const t1 = Date.now();
  await ctx.getNip65Info(PK, { force: true });
  const second = Date.now() - t1;
  assert.ok(first >= 900, `the first lookup gives the indexers their full grace (${first}ms)`);
  assert.ok(second < 700, `the second does not pay it again (${second}ms)`);
});

test('an indexer that answers puts the full grace back', async () => {
  const ctx = harness();
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  let indexersUp = false;
  ctx.poolQueryAnswered = async (relays, filter, params) => {
    if (relays[0] === 'wss://configured') return { events: [listEvent], answered: true };
    if (relays[0] === firstIndexer) {
      const cut = params.until.then(() => ({ events: [], answered: false }));
      if (!indexersUp) return cut;
      return Promise.race([cut, new Promise((r) => setTimeout(() => r({ events: [newer], answered: true }), 600))]);
    }
    return { events: [], answered: true };
  };
  await ctx.getNip65Info(PK); // silent with the full grace: the short grace is armed
  indexersUp = true;
  // Back, but slower than the short grace: this lookup cuts them off again.
  const missed = await ctx.getNip65Info(PK, { force: true });
  assert.deepEqual([...missed.list.read], ['wss://declared-both', 'wss://declared-read']);
  // That cut does not re-arm the short grace, so once it lapses the full grace returns.
  ctx.nip65IndexersQuietAt -= ctx.NIP65_INDEXER_QUIET_MS;
  const info = await ctx.getNip65Info(PK, { force: true });
  assert.deepEqual([...info.list.read], ['wss://newer']);
});

test('an indexer that answers inside the short grace puts the full grace back at once', async () => {
  const ctx = harness();
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  let indexersUp = false;
  ctx.poolQueryAnswered = async (relays, filter, params) => {
    if (relays[0] === 'wss://configured') return { events: [listEvent], answered: true };
    if (relays[0] === firstIndexer) {
      if (!indexersUp) return params.until.then(() => ({ events: [], answered: false }));
      return { events: [], answered: true };
    }
    return { events: [], answered: true };
  };
  await ctx.getNip65Info(PK);
  assert.ok(ctx.nip65IndexersQuietAt > 0);
  indexersUp = true;
  await ctx.getNip65Info(PK, { force: true });
  assert.equal(ctx.nip65IndexersQuietAt, 0);
});

test('an indexer that answers inside the grace still brings a newer list', async () => {
  const ctx = harness();
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  ctx.poolQueryAnswered = async (relays) => {
    if (relays[0] === 'wss://configured') return { events: [listEvent], answered: true };
    if (relays[0] === firstIndexer) {
      await new Promise((r) => setTimeout(r, 500));
      return { events: [newer], answered: true };
    }
    return { events: [], answered: true };
  };
  const info = await ctx.getNip65Info(PK);
  assert.deepEqual([...info.list.read], ['wss://newer']);
});

test('a list one indexer already sent survives the cutoff while another indexer stays silent', async () => {
  const ctx = harness();
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  // The indexer half as the real pool reports it at the cutoff: one indexer sent a newer
  // list, the others never finished, so the read is cut short with that event in hand.
  ctx.poolQueryAnswered = async (relays, filter, params) => {
    if (relays[0] === 'wss://configured') return { events: [listEvent], answered: true };
    if (relays[0] === firstIndexer) {
      assert.ok(params && params.until, 'the indexer half is given a cutoff');
      await params.until;
      return { events: [newer], answered: true, complete: false };
    }
    return { events: [], answered: true };
  };
  const t0 = Date.now();
  const info = await ctx.getNip65Info(PK);
  assert.ok(Date.now() - t0 < 2500);
  assert.deepEqual([...info.list.read], ['wss://newer']);
});

test('when configured relays say "no list", a slower indexer still gets its full window', async () => {
  const ctx = harness();
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  ctx.poolQueryAnswered = async (relays) => {
    if (relays[0] === firstIndexer) {
      await new Promise((r) => setTimeout(r, 1800));
      return { events: [listEvent], answered: true };
    }
    return { events: [], answered: true };
  };
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, true);
  assert.notEqual(info.list, null, 'the list the indexer held, not the starter list');
  assert.deepEqual([...info.list.write], ['wss://declared-both', 'wss://declared-write']);
});

test('empty indexers never declare "no list" when configured relays hang', async () => {
  const ctx = harness({ stored: { [PK]: REMEMBERED } });
  const firstIndexer = ctx.SidecarRelayPolicy.NIP65_INDEXER_RELAYS[0];
  sweep(ctx, { 'wss://configured': 'hang', [firstIndexer]: null, 'wss://old-read': null });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, false);
  assert.equal(info.stale, true);
  assert.deepEqual([...info.list.read], ['wss://old-read']);
});

test('A HANGING REMEMBERED RELAY CANNOT SINK A LOOKUP THE CONFIGURED SET ANSWERED', async () => {
  // The regression a merged relay set would cause: configured answers, a remembered
  // relay hangs, and the whole lookup times out. Split, the configured answer stands
  // (after the remembered half's own timeout) and is cached for the session.
  const ctx = harness({ stored: { [PK]: REMEMBERED } });
  sweep(ctx, { 'wss://configured': listEvent, 'wss://old-read': 'hang' });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, true);
  assert.equal(info.stale, false);
  assert.deepEqual([...info.list.read], ['wss://declared-both', 'wss://declared-read']);
  const again = await ctx.getNip65Info(PK);
  assert.equal(again.resolved, true, 'cached: the next call does not wait again');
});

test('a list findable ONLY on the remembered relays is found', async () => {
  const ctx = harness({ stored: { [PK]: REMEMBERED } });
  sweep(ctx, { 'wss://configured': 'hang', 'wss://old-read': listEvent });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, true);
  assert.deepEqual([...info.list.write], ['wss://declared-both', 'wss://declared-write']);
});

test('when both halves answer, the newer list wins', async () => {
  for (const [c, r] of [[listEvent, newer], [newer, listEvent]]) {
    const ctx = harness({ stored: { [PK]: REMEMBERED } });
    sweep(ctx, { 'wss://configured': c, 'wss://old-read': r });
    const info = await ctx.getNip65Info(PK);
    assert.deepEqual([...info.list.read], ['wss://newer']);
  }
});

test('the remembered half can add a list but never declare "no list"', async () => {
  // Configured hangs, remembered answers empty: that is not evidence the account has no
  // list (its old relays may simply have dropped it), so the answer stays unresolved and
  // falls back to the remembered list.
  const ctx = harness({ stored: { [PK]: REMEMBERED } });
  sweep(ctx, { 'wss://configured': 'hang', 'wss://old-read': null });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, false);
  assert.equal(info.stale, true);
  assert.deepEqual([...info.list.read], ['wss://old-read']);
});

// ---- one account's list, and only one lookup for it at a time --------------------

test('A RELAY LIST SIGNED BY SOMEONE ELSE IS NOT THIS ACCOUNT\'S LIST', async () => {
  const ctx = harness();
  ctx.poolQueryAnswered = async () => ({ events: [{ ...listEvent, pubkey: 'm'.repeat(64), created_at: 9 }], answered: true });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.list, null, 'a crossed event must not stand in for the list');
});

test('a crossed event cannot outrank the real one by being newer', async () => {
  const ctx = harness();
  const crossed = { ...listEvent, pubkey: 'm'.repeat(64), created_at: 9, tags: [['r', 'wss://not-yours']] };
  ctx.poolQueryAnswered = async () => ({ events: [crossed, listEvent], answered: true });
  const info = await ctx.getNip65Info(PK);
  assert.deepEqual([...info.list.write], ['wss://declared-both', 'wss://declared-write']);
});

test('A REPLY OF ONLY SOMEONE ELSE\'S LIST IS NO ANSWER, AND ERASES NOTHING (#388)', async () => {
  // Read as "no list", it was cached for the session and deleted the remembered list.
  const ctx = harness({ stored: { [PK]: REMEMBERED } });
  ctx.poolQueryAnswered = async () => ({ events: [{ ...listEvent, pubkey: 'm'.repeat(64) }], answered: true });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, false, 'nothing was said about this account');
  assert.equal(info.stale, true, 'so the remembered list stands in');
  assert.deepEqual([...info.list.read], ['wss://old-read']);
  assert.notEqual(await ctx.recallNip65(PK), null, 'and it is still on disk');
  ctx.poolQueryAnswered = async () => ({ events: [listEvent], answered: true });
  assert.equal((await ctx.getNip65Info(PK)).resolved, true, 'not cached: the next lookup asks again');
});

test('an honest empty answer with nothing crossed is still "no list"', async () => {
  const ctx = harness();
  ctx.poolQueryAnswered = async () => ({ events: [], answered: true });
  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, true);
  assert.equal(info.list, null);
});

test('CONCURRENT CALLERS SHARE ONE LOOKUP', async () => {
  // The overview asks for the same list from three places as it opens. Before the first
  // answer was cached, each ran its own: three identical REQs per relay.
  const ctx = harness();
  let queries = 0;
  ctx.poolQueryAnswered = async () => { queries++; return { events: [listEvent], answered: true }; };
  const all = await Promise.all([ctx.getNip65Info(PK), ctx.getNip65Info(PK), ctx.getNip65Info(PK)]);
  assert.equal(queries, 2, 'one lookup (configured + indexer halves, nothing remembered), not six');
  for (const info of all) assert.equal(info.resolved, true);
});

test('a finished lookup is not reused: the next miss asks again', async () => {
  const ctx = harness();
  let queries = 0;
  ctx.poolQueryAnswered = async () => { queries++; return { events: [], answered: false }; };
  await ctx.getNip65Info(PK);
  await ctx.getNip65Info(PK);
  assert.equal(queries, 4, 'an unresolved lookup is never cached, in flight or otherwise');
});

test('a retry after forgetNip65 starts its own lookup instead of joining the old one', async () => {
  const ctx = harness();
  let queries = 0;
  const releases = [];
  ctx.poolQueryAnswered = () => {
    queries++;
    if (queries <= 2) return new Promise((r) => { releases.push(r); });
    return Promise.resolve({ events: [listEvent], answered: true });
  };
  const first = ctx.getNip65Info(PK);
  await ctx.forgetNip65(PK);
  const second = await ctx.getNip65Info(PK);
  assert.equal(queries, 4);
  assert.equal(second.resolved, true);
  for (const release of releases) release({ events: [], answered: false });
  await first;
});

// ---- the source guards ---------------------------------------------------------

// Comment stripping, line-based ON PURPOSE.
//
// The obvious /\/\*[\s\S]*?\*\// sweep is unusable against this file: a comment on
// sidepanel.js:7727 mentions the host permission "(https://*/*)", whose "/*" opens a
// block comment that then runs to the next "*/" 160k characters later. More than half
// the source vanishes and every doesNotMatch below passes vacuously.
//
// Dropping whole-line comments is enough here — the prose that trips these guards is
// always on its own line — and it cannot eat code.
function stripComments(src) {
  return src
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l))
    .join('\n');
}

const body = stripComments(source);

test('the editor no longer claims a fallback is your current relay list', () => {
  assert.doesNotMatch(
    body,
    /Loaded from your current relay list/,
    'that wording covered both a real list and a failed lookup'
  );
});

test('postRelays reads the resolved flag rather than a bare list', () => {
  const fn = lift('async function postRelays(');
  assert.match(fn, /getNip65Info\(/);
  assert.match(fn, /info\.resolved/);
});

test('loadNip65Editor only reaches for the global relay map once a lookup succeeded', () => {
  const fn = lift('async function loadNip65Editor(');
  const guard = fn.indexOf('if (!info.resolved)');
  const fallback = fn.indexOf('SIDECAR_GET_RELAYS');
  assert.ok(guard !== -1 && guard < fallback, 'the unresolved bail must come first');
});

// ---- the write race ------------------------------------------------------------

test('two accounts resolving at once do not clobber each other in the store', async () => {
  // Switching accounts while the first lookup is still in flight lands both writes on
  // the same shared object. Unserialized, both read the same snapshot and the second
  // set() silently drops the first account's entry.
  const ctx = harness();
  // Each account's own list: the lookup now ignores an event by anyone else, so one
  // shared fixture authored by A would leave B with no list to store.
  ctx.poolQueryAnswered = async (relays, filter) => ({ events: [{ ...listEvent, pubkey: filter.authors[0] }], answered: true });
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);
  await Promise.all([ctx.getNip65Info(A), ctx.getNip65Info(B)]);
  assert.notEqual(await ctx.recallNip65(A), null, 'account A was dropped by account B');
  assert.notEqual(await ctx.recallNip65(B), null, 'account B was dropped by account A');
});

// ---- TTL expiry, forced refresh, periodic re-check, and storage sync -----------

test('A CACHED LIST EXPIRES AFTER NIP65_TTL AND PICKS UP EXTERNAL EDITS', async () => {
  let now = 1_000_000;
  const ctx = harness({ now: () => now });
  let current = listEvent;
  let queries = 0;
  ctx.poolQueryAnswered = async () => { queries++; return { events: [current], answered: true }; };

  const first = await ctx.getNip65Info(PK);
  assert.deepEqual([...first.list.write], ['wss://declared-both', 'wss://declared-write']);
  // One lookup asks the configured relays and the NIP-65 indexers side by side.
  const afterFirst = queries;
  assert.ok(afterFirst >= 1);

  // Within TTL: served from cache without touching the relays.
  now += ctx.NIP65_TTL - 1000;
  current = { ...listEvent, created_at: 2, tags: [['r', 'wss://external-edit']] };
  const cached = await ctx.getNip65Info(PK);
  assert.equal(queries, afterFirst, 'still fresh within NIP65_TTL');
  assert.deepEqual([...cached.list.write], ['wss://declared-both', 'wss://declared-write']);

  // Past TTL: queries relays again, adopts the external edit, and updates auth relays & UI.
  now += 2000;
  const refreshed = await ctx.getNip65Info(PK);
  assert.equal(refreshed.resolved, true);
  assert.deepEqual([...refreshed.list.write], ['wss://external-edit']);
  assert.ok(queries > afterFirst, 'queried relays after TTL expired');
  assert.deepEqual(ctx.__authRefreshes, [PK], 'active account auth allowlist refreshed on change');
  assert.equal(ctx.__repaints(), 1, 'registered relay repainters notified on change');
});

test('force:true bypasses a fresh cache for both getNip65Info and loadNip65Editor', async () => {
  let now = 1_000_000;
  const ctx = harness({ now: () => now });
  let current = listEvent;
  ctx.poolQueryAnswered = async () => ({ events: [current], answered: true });

  await ctx.getNip65Info(PK);
  current = { ...listEvent, created_at: 5, tags: [['r', 'wss://fresh-from-other-client']] };

  const editorRes = await ctx.loadNip65Editor(PK, { force: true });
  assert.equal(editorRes.state, 'published');
  assert.deepEqual([...editorRes.relays.map((r) => r.url)], ['wss://fresh-from-other-client']);
});

test('A FAILED REFRESH AFTER EXPIRY KEEPS THE REMEMBERED LIST INTACT', async () => {
  let now = 1_000_000;
  const ctx = harness({ now: () => now });
  ctx.poolQueryAnswered = async () => ({ events: [listEvent], answered: true });

  await ctx.getNip65Info(PK);
  now += ctx.NIP65_TTL + 1000;
  // Go offline during the refresh.
  ctx.poolQueryAnswered = async () => ({ events: [], answered: false });

  const info = await ctx.getNip65Info(PK);
  assert.equal(info.resolved, false);
  assert.equal(info.stale, true);
  assert.deepEqual([...info.list.write], ['wss://declared-both', 'wss://declared-write']);
  assert.notEqual(await ctx.recallNip65(PK), null, 'remembered list stays on disk');

  const ed = await ctx.loadNip65Editor(PK, { force: true });
  assert.equal(ed.state, 'remembered', 'editor shows last known list rather than unknown');
});

test('a changed list for ANOTHER pubkey never overwrites the active account auth allowlist', async () => {
  let now = 1_000_000;
  const OTHER = 'b'.repeat(64);
  const ctx = harness({ now: () => now });
  let current = { ...listEvent, pubkey: OTHER, created_at: 1 };
  ctx.poolQueryAnswered = async () => ({ events: [current], answered: true });

  await ctx.getNip65Info(OTHER);
  now += ctx.NIP65_TTL + 1000;
  current = { ...listEvent, pubkey: OTHER, created_at: 2, tags: [['r', 'wss://theirs-new']] };
  await ctx.getNip65Info(OTHER);
  assert.deepEqual(ctx.__authRefreshes, [], 'must not touch authRelays for a non-active pubkey');
  assert.equal(ctx.__repaints(), 0);
});

test('refreshStaleNip65 re-reads only when visible, unlocked, active, and expired', async () => {
  let now = 1_000_000;
  const doc = { visibilityState: 'hidden' };
  const ctx = harness({ now: () => now, document: doc });
  let current = listEvent;
  let queries = 0;
  ctx.poolQueryAnswered = async () => { queries++; return { events: [current], answered: true }; };

  await ctx.getNip65Info(PK);
  const before = queries;
  now += ctx.NIP65_TTL + 1000;
  current = { ...listEvent, created_at: 2, tags: [['r', 'wss://updated-elsewhere']] };

  // Hidden: must skip.
  ctx.refreshStaleNip65();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(queries, before, 'no polling while hidden');

  // Locked: must skip.
  doc.visibilityState = 'visible';
  ctx.state.locked = true;
  ctx.refreshStaleNip65();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(queries, before, 'no polling while locked');

  // Visible + unlocked + expired: refreshes and picks up the new list.
  ctx.state.locked = false;
  ctx.refreshStaleNip65();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(queries > before, 'polled once expired and visible');
  assert.deepEqual([...ctx.nip65Cache.get(PK).write], ['wss://updated-elsewhere']);

  // Immediately fresh again: next tick is a no-op.
  const after = queries;
  ctx.refreshStaleNip65();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(queries, after, 'fresh entry is not polled again');
});

test('syncNip65FromStorage updates nip65Cache immediately when background signs a kind:10002', () => {
  let now = 2_000_000;
  const ctx = harness({ now: () => now });
  ctx.nip65Cache.set(PK, { read: ['wss://old'], write: ['wss://old'] });
  ctx.nip65FetchedAt.set(PK, now - 10_000);

  // Background writes a newer list to sidecar_nip65.
  ctx.syncNip65FromStorage(
    { [PK]: { read: ['wss://old'], write: ['wss://old'], at: now - 10_000 } },
    { [PK]: { read: ['wss://signed-in-web-client'], write: ['wss://signed-in-web-client'], at: now } }
  );
  assert.deepEqual([...ctx.nip65Cache.get(PK).write], ['wss://signed-in-web-client']);
  assert.equal(ctx.nip65FetchedAt.get(PK), now);
  assert.deepEqual(ctx.__authRefreshes, [PK]);
  assert.equal(ctx.__repaints(), 1);

  // Older storage echo must not overwrite a newer in-memory resolution.
  ctx.syncNip65FromStorage(
    {},
    { [PK]: { read: ['wss://stale-echo'], write: ['wss://stale-echo'], at: now - 5_000 } }
  );
  assert.deepEqual([...ctx.nip65Cache.get(PK).write], ['wss://signed-in-web-client']);

  // Deleting an entry (e.g. an empty kind:10002 signed elsewhere) invalidates the cache.
  ctx.syncNip65FromStorage(
    { [PK]: { read: ['wss://signed-in-web-client'], write: ['wss://signed-in-web-client'], at: now } },
    {}
  );
  assert.equal(ctx.nip65Cache.has(PK), false);
  assert.equal(ctx.nip65FetchedAt.has(PK), false);
});
