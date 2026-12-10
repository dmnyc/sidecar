'use strict';

// Search discovery and relevance ranking:
// - Follows whose NIP-05 or Lightning address merely shares a provider domain
//   (e.g. `john@getalby.com`, `bob@primal.net`, `carol@snort.social`) must NOT
//   bury direct name matches like Alby, Primal, or Snort.
// - Direct follows must still outrank impersonators in the same match band
//   (e.g. followed `Sidecar 🍸` still beats stranger `sidecar`).
// - Strong local matches (exact/prefix/word) must beat weak substring follows
//   regardless of kind:3 follow-list order, and >8 local matches must not starve
//   global results out of the scrollable dropdown.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const coreSrc = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');

function loadCore() {
  const ctx = {
    console, Set, Map, Array, Object, Number, String, RegExp, Date, Math, JSON, Promise,
    URL, URLSearchParams, TextEncoder, TextDecoder,
    window: {}, self: {}, globalThis: {},
    document: { createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, append() {} }) },
    SidecarI18n: { t: (s) => s, tn: (s, p, n) => (n === 1 ? s : p) },
    I18N: { t: (s) => s, tn: (s, p, n) => (n === 1 ? s : p) },
    t: (s) => s,
    tn: (s, p, n) => (n === 1 ? s : p),
  };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(coreSrc, ctx);
  return ctx.window.SidecarCore;
}

const mkCand = (pubkey, name, meta = {}) => ({
  pubkey,
  name,
  picture: null,
  aka: loadCore().personAka(Object.assign({ display_name: name }, meta)),
});

test('personMatchScore distinguishes direct name/handle matches from address-domain-only matches', () => {
  const core = loadCore();
  const cand = (name, meta = {}) => ({ pubkey: 'a'.repeat(64), name, aka: core.personAka(Object.assign({ display_name: name }, meta)) });

  // Direct word-start matches (Band 2, scores 3..6)
  assert.equal(core.personMatchScore(cand('Alby', { nip05: 'hello@getalby.com' }), 'alby'), 6);
  assert.equal(core.personMatchScore(cand('★ᗐ乢ᐯ★', { nip05: 'doc@harbor.test' }), 'doc'), 5);
  assert.equal(core.personMatchScore(cand('✦✦✦', { lud16: 'quill@pay.test' }), 'quill'), 5);
  assert.equal(core.personMatchScore(cand('Alby Zapper'), 'alby'), 4);
  assert.equal(core.personMatchScore(cand('Sidecar 🍸'), 'sidecar'), 4);
  assert.equal(core.personMatchScore(cand('Snort', { nip05: '_@snort.social' }), 'snort'), 6);
  assert.equal(core.personMatchScore(cand('★', { nip05: '_@snort.social' }), 'snort'), 4, 'root _@domain is a direct identity');
  assert.equal(core.personMatchScore(cand('Plain Dan'), 'dan'), 3);
  assert.equal(core.personMatchScore(cand('TheDaniel'), 'daniel'), 3, 'camelCase boundary counts as word start');
  assert.equal(core.personMatchScore(cand('BlackJack'), 'jack'), 3, 'camelCase boundary counts as word start');

  // Mid-word substring (Band 1, score 2)
  assert.equal(core.personMatchScore(cand('Jordan'), 'dan'), 2);
  assert.equal(core.personMatchScore(cand('Flapjack'), 'jack'), 2);

  // Address domain-only match (Band 0, score 1) — still matches, never crowds out direct names
  assert.equal(core.personMatchScore(cand('John Balkam', { lud16: 'john@getalby.com' }), 'alby'), 1);
  assert.equal(core.personMatchScore(cand('★ᗐ乢ᐯ★', { nip05: 'doc@harbor.test' }), 'harbor'), 1);
  assert.equal(core.personMatches(cand('★ᗐ乢ᐯ★', { nip05: 'doc@harbor.test' }), 'harbor'), true);

  // Explicit address/domain query (contains @ or .) matches directly
  assert.equal(core.personMatchScore(cand('John Balkam', { lud16: 'john@getalby.com' }), 'john@getalby.com'), 5);
  assert.ok(core.personMatchScore(cand('John Balkam', { lud16: 'john@getalby.com' }), 'getalby.com') >= 3);

  // Non-match
  assert.equal(core.personMatchScore(cand('Plain Dan'), 'zzqx'), 0);
  assert.equal(core.personMatches(cand('Plain Dan'), 'zzqx'), false);
});

test('Alby is #1 even when 10+ follows use @getalby.com lightning/NIP-05 addresses', () => {
  const core = loadCore();
  const follows = [];
  for (let i = 0; i < 12; i++) {
    follows.push({
      pubkey: String(i).padStart(64, '1'),
      name: `Followed User ${i}`,
      aka: core.personAka({ display_name: `Followed User ${i}`, lud16: `user${i}@getalby.com`, nip05: `user${i}@getalby.com` }),
      tier: 2,
    });
  }
  const alby = {
    pubkey: '4657dfe8965be8980a93072bcfb5e59a65124406db0f819215ee78ba47934b3e',
    name: 'Alby',
    aka: core.personAka({ display_name: 'Alby', name: 'Alby', nip05: 'hello@getalby.com' }),
    tier: 1, // Your network (not followed)
  };
  const albyZapper = {
    pubkey: '79f00d3f5a190000000000000000000000000000000000000000000000000000',
    name: 'Alby Zapper',
    aka: core.personAka({ display_name: 'Alby Zapper', nip05: 'zapper@getalby.com' }),
    tier: 0, // stranger
  };

  const merged = [...follows.slice(0, 8), alby, albyZapper];
  const ranked = core.rankPersonCandidates(merged, 'alby', (c) => c.tier);

  assert.equal(ranked[0].pubkey, alby.pubkey, 'Alby must be first');
  assert.equal(ranked[1].pubkey, albyZapper.pubkey, 'Alby Zapper must be second');
  assert.equal(ranked[2].tier, 2, 'domain-only follows come after direct name matches');
});

test('impersonator protection holds: followed prefix match beats stranger exact match in the same band', () => {
  const core = loadCore();
  const realSidecar = {
    pubkey: 'c'.repeat(64),
    name: 'Sidecar 🍸',
    aka: core.personAka({ display_name: 'Sidecar 🍸', nip05: '_@sidecar.top' }),
    tier: 2, // Following
  };
  const impersonator = {
    pubkey: 'd'.repeat(64),
    name: 'sidecar',
    aka: core.personAka({ name: 'sidecar' }),
    tier: 0, // Stranger
  };
  const ranked = core.rankPersonCandidates([impersonator, realSidecar], 'sidecar', (c) => c.tier);
  assert.equal(ranked[0].pubkey, realSidecar.pubkey, 'followed account with emoji beats exact-name stranger impersonator');
});

test('follows are ordered by match strength within the same trust tier regardless of follow-list order', () => {
  const core = loadCore();
  const candidates = [
    mkCand('1'.repeat(64), 'Jordan'),      // substring (band 1, score 2)
    mkCand('2'.repeat(64), 'Brendan'),     // substring (band 1, score 2)
    mkCand('3'.repeat(64), 'Plain Dan'),   // word boundary (band 2, score 3)
    mkCand('4'.repeat(64), 'Daniel'),      // prefix (band 2, score 4)
    mkCand('5'.repeat(64), 'Dan'),         // exact (band 2, score 6)
  ];
  const ranked = core.rankPersonCandidates(candidates, 'dan', () => 2);
  assert.deepEqual(ranked.map((c) => c.name), ['Dan', 'Daniel', 'Plain Dan', 'Jordan', 'Brendan']);
});

test('many direct local matches do not starve global results after capping locals at 8', () => {
  const core = loadCore();
  const locals = [];
  for (let i = 0; i < 12; i++) {
    locals.push({
      pubkey: String(i).padStart(64, '2'),
      name: `Bitcoin Member ${i}`,
      aka: [`bitcoin member ${i}`],
      tier: 2,
    });
  }
  const globalExact = {
    pubkey: '9'.repeat(64),
    name: 'Bitcoin',
    aka: ['bitcoin'],
    tier: 1,
  };
  const localTop = core.rankPersonCandidates(locals, 'bitcoin', (c) => c.tier).slice(0, 8);
  const merged = [...localTop, globalExact];
  const ranked = core.rankPersonCandidates(merged, 'bitcoin', (c) => c.tier);
  assert.equal(ranked.length, 9);
  assert.ok(ranked.some((c) => c.pubkey === globalExact.pubkey), 'global result must remain reachable');
  assert.equal(ranked[0].tier, 2, 'followed direct matches still lead');
});
