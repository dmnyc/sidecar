'use strict';

// The Overview drawer is re-run in place now: the header's refresh calls
// loadStats() again into the SAME elements the first run painted, and the
// retry link / the network coming back call the loaders again too. A loader
// written for one run — "append the badge", "add the dim class" — misbehaves on
// the second. These execute the real buildAccountStats against a small fake DOM
// and run it more than once.
//
//   - CLASSES: a state class a run adds (dim, warn) is removed by the next run
//     that no longer has that state.
//   - FRESH READ: the refresh asks the relays again; it does not get handed the
//     five-minute cache and call that refreshed.
//   - OVERLAP: two runs in flight at once leave one set of badges, not two.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');
const bare = src.replace(/^\s*\/\/.*$/gm, '');

function liftFn(decl) {
  const at = bare.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl + ' in sidepanel.js');
  const open = bare.indexOf('{', at);
  let depth = 0;
  for (let j = open; j < bare.length; j++) {
    if (bare[j] === '{') depth++;
    else if (bare[j] === '}' && --depth === 0) return bare.slice(at, j + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}
function lift(pattern, label) {
  const m = bare.match(pattern);
  if (!m) throw new Error('Could not find ' + label + ' in sidepanel.js');
  return m[0];
}

const PK = 'a'.repeat(64);
const tick = () => new Promise((r) => setImmediate(r));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await tick(); };

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.listeners = {};
    this._text = '';
    this._cls = new Set();
    this.dataset = {};
    this.style = {};
    this.attrs = {};
    this.disabled = false;
    this.connectedRoot = false;
  }
  get isConnected() { for (let n = this; n; n = n.parent) if (n.connectedRoot) return true; return false; }
  get className() { return [...this._cls].join(' '); }
  set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get classList() {
    const s = this._cls;
    return {
      add: (...c) => c.forEach((x) => s.add(x)),
      remove: (...c) => c.forEach((x) => s.delete(x)),
      contains: (c) => s.has(c),
      toggle: (c, force) => { const on = force === undefined ? !s.has(c) : !!force; if (on) s.add(c); else s.delete(c); return on; },
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; if (k === 'title') this.title = ''; }
  append(...kids) {
    kids.forEach((k) => {
      const node = typeof k === 'string' ? Object.assign(new FakeEl('#text'), { _text: k }) : k;
      node.parent = this;
      this.children.push(node);
    });
  }
  appendChild(k) { this.append(k); return k; }
  replaceChildren(...kids) { this.children = []; this._text = ''; this.append(...kids); }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  click() { return Promise.all(((this.listeners.click) || []).map((f) => f({ target: this }))); }
  set innerHTML(_) { this.children = []; this._text = ''; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const cls = sel.replace(/^\./, '');
    const out = [];
    const walk = (n) => n.children.forEach((c) => { if (c._cls && c._cls.has(cls)) out.push(c); walk(c); });
    walk(this);
    return out;
  }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
}
const one = (root, cls) => root.querySelector('.' + cls);

// buildAccountStats, run for real. `s` is the scripted world: every read the
// drawer makes is a function of it, and can be changed between runs.
function drawerHarness(over = {}) {
  const s = {
    unseen: 0,
    now: Date.now(),
    nip65: { read: ['wss://r1'], write: [] },
    only: false,
    bootstrap: ['wss://b1', 'wss://b2'],
    profile: { content: {} },
    nwc: { has: false },
    backup: async () => ({ state: 'current' }),
    followRead: async () => ({ answered: true, events: [] }),
    ...over,
  };
  const asked = [];
  const nip65Calls = [];
  const root = new FakeEl('div');
  root.connectedRoot = true;
  const doc = { createElement: (t) => new FakeEl(t), createTextNode: (x) => Object.assign(new FakeEl('#text'), { _text: String(x) }), querySelector: () => null };
  const h = (tag, props, children) => {
    const el = new FakeEl(tag);
    if (props) Object.assign(el, props);
    (children || []).forEach((c) => el.append(c));
    return el;
  };
  const registryChunk = lift(/const followCountRepainters = new Set\(\);[\s\S]*?function repaintFollowCounts\(\) \{[\s\S]*?\n  \}/, 'the repaint registry');
  const deps = {
    t: (x, v) => (v ? x.replace(/\{\{(\w+)\}\}/g, (_, k) => v[k]) : x),
    I18N: { fmtNum: (n) => String(n) },
    h,
    icon: (name) => Object.assign(new FakeEl('svg'), { iconName: name }),
    document: doc,
    followCountCache: new Map(),
    FOLLOW_COUNT_TTL: 5 * 60 * 1000,
    seedBaseline: () => {},
    poolQueryAnswered: async (...a) => { asked.push('follows'); return s.followRead(...a); },
    readRelayUrls: async () => ['wss://x'],
    notifUnseenCount: () => s.unseen,
    getNip65: async (_pk, opts) => { nip65Calls.push(opts || {}); return s.nip65; },
    nip65OnlyFor: async () => s.only,
    relayUrls: async () => s.bootstrap,
    getProfile: async () => (s.profileFn ? s.profileFn() : s.profile),
    verifyNip05: async () => ({ ok: true, status: 'verified' }),
    paintNip05Badge: () => {},
    paintNip05Favicon: () => {},
    call: async () => s.nwc,
    nwcBackupState: () => s.backup(),
    NWC_BACKUP_LABEL: { unknown: () => 'Couldn’t check' },
    openExtensionPage: () => {},
    accountStatsSync: null,
    overviewOnline: null,
    overviewTick: null,
    overviewSyncedAt: new Map(),
    OVERVIEW_SYNC_MS: 5 * 60 * 1000,
    Date: { now: () => s.now },
    statsCollapsedForPlayer: false,
    accountStatsExpanded: null,
    PK,
  };
  const names = Object.keys(deps);
  const body = [
    'const accountStatsOpen = () => accountStatsExpanded !== false;',
    'const _reg = (() => {',
    registryChunk,
    'return { registerFollowRepainter, repaintFollowCounts, followCountRepainters };',
    '})();',
    'const { registerFollowRepainter, repaintFollowCounts } = _reg;',
    lift(/function setWaiting\(el, text, waiting\) \{[\s\S]*?\n  \}/, 'setWaiting'),
    liftFn('async function getFollowCount('),
    liftFn('function buildAccountStats('),
    'return { drawer: buildAccountStats(PK), repaintFollowCounts, tick: () => overviewTick && overviewTick() };',
  ].join('\n');
  // eslint-disable-next-line no-new-func
  const out = new Function(...names, body)(...names.map((n) => deps[n]));
  root.append(out.drawer);
  return { drawer: out.drawer, s, asked, nip65Calls, cache: deps.followCountCache, root, one: (c) => one(out.drawer, c), doc, tick: out.tick, repaint: out.repaintFollowCounts };
}

const toggle = (d) => one(d.drawer, 'account-stats-toggle').click();
const reopen = async (d) => { await toggle(d); return toggle(d); };

test('HARNESS: the drawer builds and loads its three numbers', async () => {
  const d = drawerHarness();
  await settle();
  const nums = d.drawer.querySelectorAll('account-stat-num');
  assert.equal(nums.length, 3, 'following, alerts, relays are painted');
});
test('THE REFRESH REACHES THE RELAYS, NOT THE FIVE-MINUTE CACHE', async () => {
  const d = drawerHarness({
    followRead: async () => ({ answered: true, events: [{ pubkey: PK, created_at: 1, tags: [['p', 'b'.repeat(64)]] }] }),
  });
  await settle();
  assert.deepEqual(d.asked, ['follows'], 'the first open reads once');
  // Another client restores a longer list; the cache can't know.
  d.s.followRead = async () => ({
    answered: true,
    events: [{ pubkey: PK, created_at: 2, tags: [['p', 'b'.repeat(64)], ['p', 'c'.repeat(64)], ['p', 'd'.repeat(64)]] }],
  });
  await reopen(d);
  await settle();
  assert.deepEqual(d.asked, ['follows', 'follows'], 'opening again asks the relays again');
  const num = d.drawer.querySelectorAll('account-stat-num')[0];
  assert.equal(num.textContent, '3', 'and the figure moves to what they said');
});

test('OPENING BY HAND ASKS THE RELAYS AGAIN, CLOSING DOES NOT', async () => {
  const d = drawerHarness();
  await settle();
  assert.equal(d.asked.length, 1, 'drawn open, it reads once');
  await toggle(d);
  await settle();
  assert.equal(d.asked.length, 1, 'closing reads nothing');
  await toggle(d);
  await settle();
  assert.equal(d.asked.length, 2, 'opening reads again');
  assert.equal(d.nip65Calls.at(-1).force, true, 'past the cache');
});

test('OPEN AND IN VIEW, IT READS AGAIN EVERY FIVE MINUTES; FOLDED OR HIDDEN, NEVER', async () => {
  const MIN = 60 * 1000;
  const d = drawerHarness();
  await settle();
  const later = async (ms) => { d.s.now += ms; await d.tick(); await settle(); return d.asked.length; };
  assert.equal(await later(4 * MIN), 1, 'not before the time');
  assert.equal(await later(MIN), 2);
  assert.equal(await later(MIN), 2, 'and then waits again');
  await toggle(d);
  assert.equal(await later(20 * MIN), 2, 'folded, it asks for nothing');
  await toggle(d); await settle();
  assert.equal(d.asked.length, 3);
  d.doc.visibilityState = 'hidden';
  assert.equal(await later(20 * MIN), 3, 'nor while the panel is hidden');
  d.doc.visibilityState = 'visible';
  assert.equal(await later(0), 4, 'back in view, it catches up');
  d.drawer.offsetParent = null;
  assert.equal(await later(20 * MIN), 4, 'nor from another tab');
});

test('EVERY VALUE PULSES UNTIL IT ARRIVES, AND NONE WAITS FOR ANOTHER', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const d = drawerHarness({ nwc: { has: true }, profile: { content: { lud16: 'me@example.org' } }, followRead: () => gate.then(() => ({ answered: true, events: [] })) });
  const waits = () => d.drawer.querySelectorAll('wait-bar').length;
  assert.ok(waits() >= 5, 'a cell was left blank: ' + waits());
  await settle();
  assert.equal(waits(), 1, 'only the count is still out');
  assert.equal(d.drawer.querySelectorAll('account-stat-id-val')[1].textContent, 'me@example.org');
  release();
  await settle();
  assert.equal(waits(), 0);
});

test('READING AGAIN BLANKS NOTHING, AND A FAILED READ TAKES NOTHING AWAY', async () => {
  const d = drawerHarness({ nwc: { has: true }, profile: { content: { lud16: 'me@example.org' } } });
  await settle();
  const lud = d.drawer.querySelectorAll('account-stat-id-val')[1];
  const wallet = d.one('wallet-status');
  const before = [lud.textContent, wallet.textContent];
  let release;
  const gate = new Promise((r) => { release = r; });
  d.s.profileFn = () => gate.then(() => null);
  d.s.backup = async () => { await gate; return { state: 'missing' }; };
  await reopen(d);
  await settle();
  assert.deepEqual([lud.textContent, wallet.textContent], before, 'while it reads');
  release();
  await settle();
  assert.equal(lud.textContent, 'me@example.org', 'no answer is not an empty answer');
  assert.equal(wallet.textContent, 'Not backed up', 'a real change is painted');
  d.s.backup = async () => ({ state: 'current' });
  await reopen(d);
  await settle();
  assert.equal(wallet.textContent, 'Backed up to relays');
});

test('ALERTS: a dimmed zero does not stay dim once there is something unseen', async () => {
  const d = drawerHarness();
  await settle();
  const notif = d.drawer.querySelectorAll('account-stat-num')[1];
  assert.ok(notif.classList.contains('account-stat-dim'), 'zero unseen reads dim');
  d.s.unseen = 4;
  await reopen(d);
  await settle();
  assert.equal(notif.textContent, '4');
  assert.ok(!notif.classList.contains('account-stat-dim'), 'four unseen must not be dimmed');
});

test('RELAYS: a flagged or dimmed count is cleared when the next read has neither', async () => {
  // First run: nothing declared and bootstrap relays off → the 0 is flagged.
  const d = drawerHarness({ nip65: null, only: true });
  await settle();
  const relays = () => d.drawer.querySelectorAll('account-stat-num')[2];
  assert.ok(relays().classList.contains('account-stat-warn'), 'the first run flags the fault');
  // The user publishes a relay list; the refresh reads a healthy account.
  d.s.nip65 = { read: ['wss://r1', 'wss://r2'], write: ['wss://r1'] };
  d.s.only = false;
  await reopen(d);
  await settle();
  assert.equal(relays().textContent, '2');
  assert.ok(!relays().classList.contains('account-stat-warn'), 'a healthy count must not keep the warning color');
  assert.ok(!relays().classList.contains('account-stat-dim'));
});

test('RELAYS: the tooltip of a past state does not outlive it', async () => {
  const d = drawerHarness({ nip65: null, only: false });
  await settle();
  assert.ok(d.one('account-stat-block-label'), 'sanity');
  const block = d.drawer.querySelectorAll('account-stat-block')[2];
  assert.match(block.title, /bootstrap relays/i, 'the bootstrap run explains itself');
  d.s.nip65 = { read: ['wss://r1'], write: [] };
  await reopen(d);
  await settle();
  assert.ok(!block.title, 'a declared list must not keep the bootstrap explanation');
});

test('WALLET: two runs in flight leave one badge', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const d = drawerHarness({ nwc: { has: true }, backup: async () => { await gate; return { state: 'current' }; } });
  await settle();
  // The first run is parked on its backup read; a second begins and parks too.
  await reopen(d);
  await settle();
  release();
  await settle();
  const wallet = d.drawer.querySelectorAll('wallet-status')[0];
  const badges = wallet.querySelectorAll('wallet-badge');
  assert.equal(badges.length, 1, wallet.textContent);
  assert.equal(wallet.textContent, 'Backed up to relays');
});

test('WALLET: refreshing a settled drawer repaints the cell, never appends', async () => {
  const d = drawerHarness({ nwc: { has: true } });
  await settle();
  await reopen(d);
  await settle();
  await reopen(d);
  await settle();
  const wallet = d.drawer.querySelectorAll('wallet-status')[0];
  assert.equal(wallet.querySelectorAll('wallet-badge').length, 1, wallet.textContent);
});

test('A READ THAT THROWS DOES NOT STOP THE NEXT ONE', async () => {
  const d = drawerHarness();
  await settle();
  d.s.followRead = async () => { throw new Error('boom'); };
  await reopen(d);
  await settle();
  const before = d.asked.length;
  await reopen(d);
  assert.equal(d.asked.length - before, 1);
});

test('OPENED TWICE WHILE THE FIRST READ IS STILL OUT, IT READS ONCE', async () => {
  const d = drawerHarness();
  await settle();
  const before = d.asked.length;
  let release;
  const gate = new Promise((r) => { release = r; });
  d.s.followRead = async () => { await gate; return { answered: true, events: [] }; };
  const presses = [toggle(d), toggle(d), toggle(d), toggle(d)]; // closed, open, closed, open
  await settle();
  assert.equal(d.asked.length - before, 1);
  release();
  await Promise.all(presses);
});

test('IDENTITY: a slow read from an earlier run does not overwrite a newer one', async () => {
  const d = drawerHarness();
  await settle();
  let release;
  const gate = new Promise((r) => { release = r; });
  let n = 0;
  d.s.profileFn = () => (++n === 1
    ? gate.then(() => ({ content: { lud16: 'stale@example.org' } }))
    : Promise.resolve({ content: { lud16: 'fresh@example.org' } }));
  await reopen(d); // run 1: its profile read is parked
  await reopen(d); // run 2: answers at once
  await settle();
  release();
  await settle();
  const lud = d.drawer.querySelectorAll('account-stat-id-val')[1];
  assert.equal(lud.textContent, 'fresh@example.org', 'the late answer from the older run is discarded');
});

test('RELAYS: opening by hand forces a live NIP-65 lookup instead of reading the cache', async () => {
  const d = drawerHarness({ nip65: { read: ['wss://r1'], write: ['wss://r1'] } });
  await settle();
  assert.equal(d.nip65Calls.length, 1);
  assert.ok(!d.nip65Calls[0].force, 'initial open uses the normal cache');
  await reopen(d);
  await settle();
  assert.equal(d.nip65Calls.length, 2);
  assert.equal(d.nip65Calls[1].force, true, 'opening by hand forces a relay re-read');
});
