'use strict';

// NIP-05 verification has six outcomes, not two (#179).
//
// verifyNip05 returned a bare boolean, so the badge read "Couldn't verify" for all of
// them — and got the severity backwards in BOTH directions at once. Someone offline saw
// an alarming badge on a perfectly good NIP-05. Someone whose handle had come to resolve
// to a different key saw the same mild warning, and no reason to act, when that is the
// one state here worth interrupting a person over.
//
// The distinction the whole fix rests on is verdict versus ignorance:
//   ok / mismatch / absent        — the domain answered; this IS the answer
//   http / malformed / unreachable — we never got one; says nothing about the person
//
// `known` carries that, and the badge colors follow it rather than following ok/!ok.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
// The checker and the mark are in nip05.js; the badge and the profiles that wear them, in the panel.
const panel = fs.readFileSync(path.join(ROOT, 'nip05.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

function lift(pattern, label) {
  const m = panel.match(pattern);
  if (!m) throw new Error('Could not find ' + label);
  return m[0];
}

const ME = 'a'.repeat(64);
const SOMEONE_ELSE = 'b'.repeat(64);

// `responder` stands in for the domain.
function harness(responder) {
  const ctx = {
    fetch: responder,
    AbortSignal: { timeout: () => ({}) },
    Map, Date, Object, Error, JSON, Promise, String, encodeURIComponent,
  };
  ctx.root = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'private-host.js'), 'utf8'), ctx);
  vm.runInContext(
    '(function () {\n' +
      lift(/  const NIP05_TIMEOUT = \d+;[\s\S]*?\n  async function checkNip05\(nip05, pubkey\) \{[\s\S]*?\n  \}/, 'checkNip05') +
      '\n' + lift(/  function nip05Domain\(nip05\) \{[\s\S]*?\n  \}/, 'nip05Domain') + '\n' + lift(/  function publicDomain\(nip05\) \{[\s\S]*?\n  \}/, 'publicDomain') +
      '\n' +
      lift(/  async function verifyNip05\(nip05, pubkey, opts\) \{[\s\S]*?\n  \}/, 'verifyNip05') +
      '\nthis.check = checkNip05; this.verify = verifyNip05; this.cache = _nip05Cache;\n}).call(this)',
    ctx
  );
  return ctx;
}
const serves = (body, ok = true, status = 200) => async () => ({
  ok, status, json: async () => body,
});

test('a matching record verifies', async () => {
  const c = harness(serves({ names: { alice: ME } }));
  const r = await c.check('alice@example.com', ME);
  assert.equal(r.status, 'ok');
  assert.equal(r.ok, true);
  assert.equal(r.known, true);
});

test('THE POINTING-ELSEWHERE CASE IS ITS OWN VERDICT', async () => {
  // The one the old badge buried. The domain answered, it knows this name, and it says
  // someone else. That is a finding about the identifier, not a failure to check it.
  const c = harness(serves({ names: { alice: SOMEONE_ELSE } }));
  const r = await c.check('alice@example.com', ME);
  assert.equal(r.status, 'mismatch');
  assert.equal(r.known, true, 'we KNOW this — it must not be lumped with "could not check"');
  assert.equal(r.found, SOMEONE_ELSE);
});

test('a name the domain does not list is also a verdict', async () => {
  const c = harness(serves({ names: { bob: SOMEONE_ELSE } }));
  const r = await c.check('alice@example.com', ME);
  assert.equal(r.status, 'absent');
  assert.equal(r.known, true);
});

test('NOT REACHING THE DOMAIN IS NOT A VERDICT', async () => {
  // Offline, DNS, TLS, timeout. The old code returned false here, which put an alarming
  // badge on a NIP-05 that may be perfectly fine.
  const c = harness(async () => { throw new TypeError('Failed to fetch'); });
  const r = await c.check('alice@example.com', ME);
  assert.equal(r.status, 'unreachable');
  assert.equal(r.known, false, 'this says nothing about the person and must not look like it does');
});

test('a host that answers badly is separated from one that answers wrongly', async () => {
  const notFound = await harness(serves({}, false, 404)).check('alice@example.com', ME);
  assert.equal(notFound.status, 'http');
  assert.equal(notFound.known, false);
  assert.equal(notFound.code, 404);

  const badJson = await harness(async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad'); } }))
    .check('alice@example.com', ME);
  assert.equal(badJson.status, 'malformed');
  assert.equal(badJson.known, false);

  const noNames = await harness(serves({ nope: 1 })).check('alice@example.com', ME);
  assert.equal(noNames.status, 'malformed');
});

test('the local part is matched case-insensitively, the key exactly', async () => {
  const c = harness(serves({ names: { Alice: ME } }));
  assert.equal((await c.check('alice@example.com', ME)).status, 'ok', 'name lookup is case-insensitive');
  // But the pubkey compare stays exact — a case-folded key comparison would be a way to
  // pass verification with a key that is not yours.
  const d = harness(serves({ names: { alice: ME.toUpperCase() } }));
  assert.equal((await d.check('alice@example.com', ME)).status, 'mismatch');
});

test('a bare domain verifies as the "_" name', async () => {
  const c = harness(serves({ names: { _: ME } }));
  assert.equal((await c.check('example.com', ME)).status, 'ok');
});

test('it is cached, and a failure to reach expires much sooner', async () => {
  // The overview drawer is expanded by default, so every render used to fire a request at
  // a third-party domain — telling that host when the user is active, and how often.
  let calls = 0;
  const c = harness(async () => { calls++; return { ok: true, status: 200, json: async () => ({ names: { alice: ME } }) }; });
  await c.verify('alice@example.com', ME);
  await c.verify('alice@example.com', ME);
  await c.verify('alice@example.com', ME);
  assert.equal(calls, 1, 'three renders, one request');

  const TTL = Number(panel.match(/const NIP05_TTL = ([^;]+);/)[1].replace(/[^0-9*]/g, '').split('*').reduce((a, b) => a * b));
  const UNKNOWN = Number(panel.match(/const NIP05_TTL_UNKNOWN = ([^;]+);/)[1].replace(/[^0-9*]/g, '').split('*').reduce((a, b) => a * b));
  assert.ok(UNKNOWN < TTL, 'someone on a train must not carry a stale "unreachable" for the full TTL');
});

test('a timeout is set — the badge cannot hang forever', () => {
  const fn = lift(/  async function checkNip05\(nip05, pubkey\) \{[\s\S]*?\n  \}/, 'checkNip05');
  assert.match(fn, /AbortSignal\.timeout\(NIP05_TIMEOUT\)/);
});

// ---- how it reaches the badge ----------------------------------------------------

test('severity follows certainty, not just failure', () => {
  const map = panel.match(/const NIP05_BADGE = \{[\s\S]*?\n  \};/)[0];
  // The verdict against you is the loud one.
  assert.match(map, /mismatch:\s*\{\s*cls: 'nip05-alarm',\s*glyph: 'alert'/);
  // Not reaching the host is neutral AND a different shape, so it cannot be misread as a
  // finding about the identifier.
  for (const s of ['http', 'malformed', 'unreachable']) {
    assert.ok(new RegExp(s + ":\\s*\\{\\s*cls: 'nip05-unknown',\\s*glyph: 'help'").test(map), s + ' must be neutral');
  }
  assert.match(map, /\bok:\s*\{\s*cls: 'nip05-ok',\s*glyph: 'verified'/);
});

test('the three severities are visually distinct, and themeable', () => {
  assert.match(css, /\.nip05-badge\.nip05-alarm \{ color: var\(--red\); \}/);
  assert.match(css, /\.nip05-badge\.nip05-unknown \{ color: var\(--muted\); \}/);
  assert.match(css, /\.nip05-badge\.nip05-ok \{ color: var\(--gold\); \}/);
});

test('no caller decides the badge for itself any more', () => {
  // Both surfaces — the overview drawer and the Profile tab — rendered their own
  // ok/!ok badge. Two places to get the new severity wrong is one too many.
  //
  // The count is a proxy for centralisation, not a cap on surfaces: the peek sheet
  // is a legitimate third caller, and the thing being guarded is that each one
  // DELEGATES rather than deciding severity itself. The doesNotMatch below is the
  // assertion that actually enforces it; this one just keeps the number honest.
  assert.doesNotMatch(panel, /nip05-ok' : 'nip05-bad'/);
  // Seven now, not four: each caller appears twice — the initial paint, and the
  // repaint its badge tap triggers (the badge is the refresh; see the revalidate
  // tests below). Still one definition, still three delegating surfaces.
  assert.equal((panel.match(/paintNip05Badge\(/g) || []).length, 7, 'one definition, three callers');
});

test('the check revalidates instead of trusting the HTTP cache', async () => {
  // THE BUG THIS RUNS ON: nodestrich.com serves its nostr.json with a 48-hour
  // max-age, so a handle added to the list after the browser first cached the
  // file read as "the domain doesn't list this name" for two days — across every
  // panel reload, because the HTTP cache outlives the page. The in-memory TTL
  // below still rate-limits disclosures; the fetch itself must say no-cache,
  // which revalidates against the server instead of serving stale.
  let seen;
  const c = harness(async (url, opts) => {
    seen = opts;
    return { ok: true, status: 200, json: async () => ({ names: { alice: ME } }) };
  });
  const r = await c.check('alice@example.com', ME);
  assert.equal(r.status, 'ok');
  assert.equal(seen && seen.cache, 'no-cache', 'the HTTP cache answered a check that has to be a check');
});

test('verify caches by default, and force really checks again', async () => {
  let calls = 0;
  const c = harness(async () => {
    calls++;
    return { ok: true, status: 200, json: async () => ({ names: { alice: ME } }) };
  });
  await c.verify('alice@example.com', ME);
  await c.verify('alice@example.com', ME);
  assert.equal(calls, 1, 'the TTL cache exists so re-renders do not re-fire at the domain');
  await c.verify('alice@example.com', ME, { force: true });
  assert.equal(calls, 2, 'the badge tap must mean a real check, not a re-read of the last one');
});

test('the badge is the refresh, and resolution revalidates too', () => {
  assert.match(panel, /function paintNip05Badge\(badge, res, recheck\)/);
  assert.match(panel, /badge\.addEventListener\('click', recheck\)/);
  // Both consumers of a nostr.json — the account verify and the search resolve —
  // must revalidate: a stale answer there is not a wrong badge, it is the wrong
  // person.
  assert.equal((panel.match(/cache: 'no-cache'/g) || []).length, 2);
});

test('ONLY A PUBLIC DOMAIN IS EVER ASKED: search checks addresses strangers wrote', async () => {
  let asked = 0;
  const c = harness(async () => { asked++; return { ok: true, status: 200, json: async () => ({ names: { alice: ME } }) }; });
  for (const bad of ['alice@evil.com/path', 'alice@localhost', 'alice@host:8080', 'alice@evil.com:8080', 'alice@127.0.0.1',
    'alice@nas.local', 'alice@metadata.google.internal', 'alice@x@evil.com', 'alice@evil.com?x=', '@', '', null, 42]) {
    const r = await c.check(bad, ME);
    assert.equal(r.status, 'malformed', String(bad));
    assert.equal(r.ok, false);
  }
  assert.equal(asked, 0, 'a request was made');
});

test('a redirect is refused, as NIP-05 asks', async () => {
  let seen;
  const c = harness(async (_u, o) => { seen = o; throw new TypeError('redirected'); });
  assert.equal((await c.check('alice@example.com', ME)).status, 'unreachable');
  assert.equal(seen.redirect, 'error');
});

test('two askers at once share one request', async () => {
  let calls = 0; let answer;
  const c = harness(() => { calls++; return new Promise((r) => { answer = () => r({ ok: true, status: 200, json: async () => ({ names: { alice: ME } }) }); }); });
  const both = Promise.all([c.verify('alice@example.com', ME), c.verify('alice@example.com', ME)]);
  await new Promise((r) => setTimeout(r, 5));
  answer();
  assert.deepEqual((await both).map((r) => r.status), ['ok', 'ok']);
  assert.equal(calls, 1);
});
