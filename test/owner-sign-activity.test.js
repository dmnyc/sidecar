'use strict';

// Sidecar's own composer and account actions (SIDECAR_OWNER_SIGN) should appear in
// Recent activity alongside NIP-07 website signatures, labeled as host 'Sidecar',
// while keeping noisy background auth and encrypted-draft plumbing out of the log
// and keeping 'Sidecar' out of Connected sites.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const bg = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');

function extractOwnerSignHarness({
  activePubkey = 'aa'.repeat(32),
  baselineFinding = null,
  logThrows = false,
} = {}) {
  const skipStart = bg.indexOf('const OWNER_ACTIVITY_SKIP_KINDS = new Set([');
  assert.ok(skipStart !== -1, 'OWNER_ACTIVITY_SKIP_KINDS not found in background.js');
  const skipEnd = bg.indexOf(']);', skipStart) + 3;
  const skipDecl = bg.slice(skipStart, skipEnd);

  const caseStart = bg.indexOf("case 'SIDECAR_OWNER_SIGN': {");
  assert.ok(caseStart !== -1, 'SIDECAR_OWNER_SIGN handler not found in background.js');
  const caseEnd = bg.indexOf("\n      case 'SIDECAR_OWNER_ENCRYPT':", caseStart);
  assert.ok(caseEnd !== -1, 'end of SIDECAR_OWNER_SIGN handler not found');
  const caseSrc = bg.slice(caseStart, caseEnd);

  // The handler asks this helper whether a write is settings-sync plumbing.
  const silentStart = bg.indexOf('function isSilentSettingsSyncEvent(');
  assert.ok(silentStart !== -1, 'isSilentSettingsSyncEvent not found in background.js');
  const silentDecl = bg.slice(silentStart, bg.indexOf('\n}\n', silentStart) + 3);

  const logged = [];
  const recordedBaselines = [];
  const rememberedRelays = [];
  let signSeq = 0;

  const makeSigned = (event, pubkey) => ({
    id: (++signSeq).toString(16).padStart(64, '0'),
    pubkey,
    created_at: event.created_at || 1700000000,
    kind: event.kind,
    tags: event.tags || [],
    content: event.content || 'secret body',
    sig: 'ff'.repeat(64),
  });

  const ctx = vm.createContext({
    Set,
    Date,
    Error,
    POLICY: { findKeyOrConnection: (s) => (/nsec1/.test(s || '') ? { kind: 'private-key' } : null) },
    KS: {
      isLocked: () => false,
      ownerSign: async (ev, expectedPk) => {
        if (expectedPk !== activePubkey) throw new Error('Account changed');
        return makeSigned(ev, activePubkey);
      },
      ownerSignAs: async (ev, asPk) => makeSigned(ev, asPk),
    },
    BASELINE: {
      check: async () => baselineFinding,
      isTracked: (k) => k === 0 || k === 3 || k === 10000,
      record: async (pk, ev, at) => { recordedBaselines.push({ pk, kind: ev.kind, at }); },
    },
    rememberSignedRelayList: async (ev) => { rememberedRelays.push(ev.id); },
    stepUpPin: async () => {},
    logActivity: async (entry) => {
      if (logThrows) throw new Error('storage full');
      logged.push(entry);
    },
  });

  const wrapped = `
    ${skipDecl}
    ${silentDecl}
    this.OWNER_ACTIVITY_SKIP_KINDS = OWNER_ACTIVITY_SKIP_KINDS;
    this.runOwnerSign = async function (message) {
      let result;
      switch ('SIDECAR_OWNER_SIGN') {
        ${caseSrc}
      }
      return result;
    };
  `;
  vm.runInContext(wrapped, ctx, { filename: 'owner-sign-harness.js' });
  return {
    OWNER_ACTIVITY_SKIP_KINDS: ctx.OWNER_ACTIVITY_SKIP_KINDS,
    runOwnerSign: ctx.runOwnerSign,
    logged,
    recordedBaselines,
    rememberedRelays,
  };
}

test('logs intentional Sidecar-authored events with host Sidecar and event id, without content/tags/sig', async () => {
  const pk = '11'.repeat(32);
  const hx = extractOwnerSignHarness({ activePubkey: pk });

  const userKinds = [0, 1, 3, 5, 6, 7, 1068, 1111, 9802, 10000, 10002, 30023, 30078];
  for (const kind of userKinds) {
    const signed = await hx.runOwnerSign({
      event: { kind, content: 'private or public content', tags: [['t', 'nostr']] },
      expectedPubkey: pk,
    });
    const entry = hx.logged[hx.logged.length - 1];
    assert.equal(entry.host, 'Sidecar', `kind ${kind} should log with host Sidecar`);
    assert.equal(entry.method, 'signEvent');
    assert.equal(entry.kind, kind);
    assert.equal(entry.pubkey, pk);
    assert.equal(entry.id, signed.id);
    assert.equal(typeof entry.ts, 'number');
    assert.equal('content' in entry, false, 'content must never be stored in activity log');
    assert.equal('tags' in entry, false, 'tags must never be stored in activity log');
    assert.equal('sig' in entry, false, 'sig must never be stored in activity log');
  }
  assert.equal(hx.logged.length, userKinds.length);
});

test('skips noisy background auth and encrypted-draft kinds in OWNER_ACTIVITY_SKIP_KINDS', async () => {
  const pk = '22'.repeat(32);
  const hx = extractOwnerSignHarness({ activePubkey: pk });

  for (const kind of [22242, 24242, 27235, 31234]) {
    assert.equal(hx.OWNER_ACTIVITY_SKIP_KINDS.has(kind), true, `kind ${kind} should be in skip set`);
    const signed = await hx.runOwnerSign({
      event: { kind, content: 'encrypted-or-auth', tags: [] },
      expectedPubkey: pk,
    });
    assert.ok(signed && signed.id, `kind ${kind} must still sign normally`);
  }
  assert.equal(hx.logged.length, 0, 'background auth and NIP-37 draft events must not be logged');
});

test('composer account picker (asPubkey) logs under the authoring account, not the active account', async () => {
  const activePk = 'aa'.repeat(32);
  const postingPk = 'bb'.repeat(32);
  const hx = extractOwnerSignHarness({ activePubkey: activePk });

  const signed = await hx.runOwnerSign({
    event: { kind: 1, content: 'posted from secondary account', tags: [] },
    expectedPubkey: postingPk,
    asPubkey: postingPk,
  });
  assert.equal(signed.pubkey, postingPk);
  assert.equal(hx.logged.length, 1);
  assert.equal(hx.logged[0].pubkey, postingPk);
  assert.equal(hx.logged[0].host, 'Sidecar');
  assert.equal(hx.logged[0].id, signed.id);
});

test('a storage failure in logActivity never fails the signature', async () => {
  const pk = '33'.repeat(32);
  const hx = extractOwnerSignHarness({ activePubkey: pk, logThrows: true });

  const signed = await hx.runOwnerSign({
    event: { kind: 1, content: 'still signs', tags: [] },
    expectedPubkey: pk,
  });
  assert.ok(signed && signed.id);
  assert.equal(hx.logged.length, 0);
});

test('a refused destructive write is not logged as signed', async () => {
  const pk = '44'.repeat(32);
  const hx = extractOwnerSignHarness({
    activePubkey: pk,
    baselineFinding: { message: 'Removes all follows' },
  });

  await assert.rejects(
    () => hx.runOwnerSign({ event: { kind: 3, content: '', tags: [] }, expectedPubkey: pk }),
    /Removes all follows/
  );
  assert.equal(hx.logged.length, 0);
});

test('Connected sites list never derives hosts from the activity log (so Sidecar never appears there)', () => {
  const at = panel.indexOf('async function renderActivity()');
  assert.ok(at !== -1);
  const slice = panel.slice(at, at + 2200);
  const hostsMatch = slice.match(/const hosts = \[\.\.\.new Set\(\[([^\]]+)\]\)\]/);
  assert.ok(hostsMatch, 'could not locate Connected sites host list derivation in renderActivity');
  assert.doesNotMatch(hostsMatch[1], /\blog\b/, 'Connected sites must not include hosts solely from activity log');
  assert.doesNotMatch(hostsMatch[1], /lastUsed/, 'Connected sites must not include hosts solely from lastUsed');
});

test('activityRow renders a Sidecar-authored kind 1 note with Sidecar subtitle and View this event link-out', () => {
  const buttons = [];
  const node = (tag, props = {}, children = []) => ({
    tag,
    ...props,
    children: [...children],
    append(...c) { this.children.push(...c); },
    appendChild(c) { this.children.push(c); },
  });
  const ctx = vm.createContext({
    h: node,
    icon: (n) => ({ icon: n }),
    t: (s) => s,
    relTime: () => 'just now',
    liveRelTime: () => 'just now',
    METHOD_META: { signEvent: { icon: () => 'feather', label: (e) => (e.kind === 1 ? 'Signed note' : 'Signed') } },
    iconButton: (title, name, onClick) => { const b = { title, name, onClick }; buttons.push(b); return b; },
    NT: { nip19: { neventEncode: (o) => 'nevent:' + o.id } },
    preferredClient: async () => ({ url: (n) => 'https://client.example/' + n }),
    window: { open: () => {} },
    copyPlain: async () => {},
    toast: () => {},
  });
  const at = panel.indexOf('  const ACTIVITY_VIEWABLE_KINDS');
  const fnAt = panel.indexOf('function activityRow(', at);
  const end = panel.indexOf('\n  }\n', fnAt);
  vm.runInContext(panel.slice(at, end + 4) + '\nthis.row = activityRow;', ctx);

  const id = 'ef'.repeat(32);
  const row = ctx.row({ ts: Date.now(), host: 'Sidecar', method: 'signEvent', kind: 1, pubkey: 'cd'.repeat(32), id });
  assert.equal(row.title, id);
  const main = row.children[1];
  assert.equal(main.children[0].textContent, 'Signed note');
  const sub = main.children[1];
  assert.equal(sub.children[0].textContent, 'Sidecar');
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].name, 'popout');
  assert.equal(buttons[0].title, 'View this event');
});
