'use strict';

// "BUILDING NETWORK…" ENDS WHEN THE BUILD DOES, WHICHEVER ACCOUNT IS ON SCREEN. A build that
// finished for an account switched away from left the panel saying "building" with no build
// running, and the bar at the foot read "Building network…" for good, with no count, over a
// bell already sorting by the account's own network. Against the REAL extension.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep, _internals: { SK } } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

const FOLLOWS = Array.from({ length: 12 }, (_, i) => 'h' + i);
FOLLOWS.forEach((name, i) => { SK[name] = (0x60 + i).toString(16).padStart(2, '0').repeat(32); });
SK.zed = '3f'.repeat(32);
SK.other = '5e'.repeat(32);
const isBatch = (filters) => filters.some((f) => (f.kinds || []).includes(3) && (f.authors || []).length > 1);
const barText = `(() => { const b = document.getElementById('network-status'); return b && !b.classList.contains('hidden') ? b.textContent.replace(/\\s+/g, ' ').trim() : ''; })()`;
const setStore = (x, v) => x.evaluate(`new Promise((r) => chrome.storage.local.set({ sidecar_wot: ${JSON.stringify(v)} }, r))`);

test('a build that ends for the account switched away from does not leave the bar saying “Building network…”', opts, async (t) => {
  // Me's follow lists come back slowly, so its build is still running at the switch, and
  // finishes a few seconds after it.
  const meFollows = new Set();
  const delay = (filters) => (isBatch(filters) && filters.some((f) => (f.authors || []).some((a) => meFollows.has(a))) ? 4000 : 0);
  let x;
  try { x = await startExtension({ relayDelayMs: delay }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const pk = (who) => x.nt.pubkey(who);
    FOLLOWS.forEach((f) => meFollows.add(pk(f)));
    x.put({ kind: 3, created_at: now - 9000, tags: FOLLOWS.map((f) => ['p', pk(f)]), content: '' }, 'me');
    FOLLOWS.forEach((f) => x.put({ kind: 3, created_at: now - 8000, tags: [['p', pk('zed')]], content: '' }, f));
    const other = pk('other');
    await x.message({ type: 'SIDECAR_ADD_ACCOUNT', secret: SK.other, name: 'Other' });
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    // Other's network is kept, so it is read back at the switch rather than built.
    const ms = Date.now();
    await setStore(x, { sets: { [other]: { pubkey: other, algo: 2, keys: ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', other.slice(0, 16)], seen: 2, qualified: 0, ts: ms - 60000, used: ms - 60000 } } });
    await x.reload();
    await x.waitFor(`${barText}.includes('Building network')`, 20000);

    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: other });
    await x.waitFor(`(document.getElementById('acct-btn') || {}).title.includes('Other')`, 10000);
    await x.waitFor(`/Your network: 3 people/.test((document.getElementById('wot-status') || {}).textContent || '')`, 15000);

    // Me's build ends off screen (a batch takes four seconds), and well after it, the bar is
    // down and stays down.
    await sleep(14000);
    const seen = [];
    for (let i = 0; i < 10; i++) { const b = await x.evaluate(barText); if (b) seen.push(b); await sleep(200); }
    assert.deepEqual(seen.filter((b) => /Building network/.test(b)), [], 'the bar still says it is building: ' + JSON.stringify(seen.slice(0, 2)));
    assert.match(await x.evaluate(`document.getElementById('wot-status').textContent`), /Your network: 3 people/, 'Settings lost Other’s network');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('switching back to an account whose network is loaded, while another account’s build runs, leaves no bar behind when it ends', opts, async (t) => {
  // Other's follow lists come back slowly, so its build is still running when the panel
  // switches back to Me, whose network is already loaded.
  const otherFollows = new Set();
  const delay = (filters) => (isBatch(filters) && filters.some((f) => (f.authors || []).some((a) => otherFollows.has(a))) ? 4000 : 0);
  let x;
  try { x = await startExtension({ relayDelayMs: delay }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const pk = (who) => x.nt.pubkey(who);
    FOLLOWS.forEach((f) => otherFollows.add(pk(f)));
    const other = pk('other');
    x.put({ kind: 3, created_at: now - 9000, tags: FOLLOWS.map((f) => ['p', pk(f)]), content: '' }, 'other');
    FOLLOWS.forEach((f) => x.put({ kind: 3, created_at: now - 8000, tags: [['p', pk('zed')]], content: '' }, f));
    x.put({ kind: 3, created_at: now - 9000, tags: [['p', pk('zed')]], content: '' }, 'me');
    await x.message({ type: 'SIDECAR_ADD_ACCOUNT', secret: SK.other, name: 'Other' });
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    // Me's network is kept, and loaded when the panel opens.
    const ms = Date.now();
    await setStore(x, { sets: { [x.me]: { pubkey: x.me, algo: 2, keys: ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', x.me.slice(0, 16)], seen: 2, qualified: 0, ts: ms - 60000, used: ms - 60000 } } });
    await x.reload();
    await x.waitFor(`/Your network: 3 people/.test((document.getElementById('wot-status') || {}).textContent || '')`, 20000);

    // To Other, whose network has to be built, and back to Me while it runs.
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: other });
    await x.waitFor(`${barText}.includes('Building network')`, 20000);
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    await x.waitFor(`(document.getElementById('acct-btn') || {}).title.includes('Me') || !(document.getElementById('acct-btn') || {}).title.includes('Other')`, 10000);

    // Other's build ends off screen. Then anything that draws the status, the bell here.
    await sleep(14000);
    await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
    await sleep(1500);
    const seen = [];
    for (let i = 0; i < 10; i++) { const b = await x.evaluate(barText); if (b) seen.push(b); await sleep(200); }
    assert.deepEqual(seen.filter((b) => /Building network/.test(b)), [], 'the bar still says it is building: ' + JSON.stringify(seen.slice(0, 2)));
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// A build whose relay stops answering: twenty seconds without a batch back, and the bar
// offers Retry and Cancel in place of its count.
async function stalledBuild(t) {
  let batches = 0;
  const delay = (filters) => { if (isBatch(filters)) { batches++; return 60000; } return 0; };
  let x;
  try { x = await startExtension({ relayDelayMs: delay }); } catch (e) { if (e.skip) { t.skip(e.message); return null; } throw e; }
  const now = Math.floor(Date.now() / 1000);
  const pk = (who) => x.nt.pubkey(who);
  x.put({ kind: 3, created_at: now - 9000, tags: FOLLOWS.map((f) => ['p', pk(f)]), content: '' }, 'me');
  await x.reload();
  await x.waitFor(`${barText}.includes('Building network')`, 20000);
  assert.equal(await x.evaluate(`!!document.querySelector('#network-status .network-status-actions:not(.hidden)')`), false, 'Retry and Cancel came up before the build had a chance');
  await x.waitFor(`!!document.querySelector('#network-status .network-status-actions:not(.hidden)')`, 26000);
  return { x, batches: () => batches };
}

test('a build that stops moving offers Cancel, which takes the bar down and starts nothing', opts, async (t) => {
  const r = await stalledBuild(t);
  if (!r) return;
  const { x, batches } = r;
  try {
    const before = batches();
    await x.evaluate(`document.querySelector('#network-status .network-status-actions button[aria-label="Cancel"]').click()`);
    await x.waitFor(`!${barText}`, 3000);
    await sleep(5000);
    assert.equal(await x.evaluate(barText), '', 'the bar came back');
    assert.equal(batches(), before, 'a cancelled build was started again');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a build that stops moving offers Retry, which starts the build again', opts, async (t) => {
  const r = await stalledBuild(t);
  if (!r) return;
  const { x, batches } = r;
  try {
    const before = batches();
    await x.evaluate(`document.querySelector('#network-status .network-status-actions button[aria-label="Retry"]').click()`);
    await x.waitFor(`${barText}.includes('Building network') && !!document.querySelector('#network-status .network-status-actions.hidden')`, 5000);
    for (let i = 0; i < 30 && batches() === before; i++) await sleep(200);
    assert.ok(batches() > before, 'Retry did not ask for the follow lists again');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('Rebuild network in Settings starts a new build even while one has hung', opts, async (t) => {
  // The relay holds every batch, so the build is still running when Rebuild is pressed.
  let batches = 0;
  const delay = (filters) => { if (isBatch(filters)) { batches++; return 60000; } return 0; };
  let x;
  try { x = await startExtension({ relayDelayMs: delay }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 3, created_at: now - 9000, tags: FOLLOWS.map((f) => ['p', x.nt.pubkey(f)]), content: '' }, 'me');
    await x.reload();
    await x.waitFor(`${barText}.includes('Building network')`, 20000);
    for (let i = 0; i < 30 && !batches; i++) await sleep(200);
    const before = batches;
    await x.evaluate(`document.getElementById('settings-btn').click()`);
    await sleep(800);
    await x.evaluate(`(() => { const s = document.querySelector('[data-section="notifications"]'); if (!s.classList.contains('open')) s.querySelector('.settings-section-toggle').click(); })()`);
    await sleep(400);
    await x.evaluate(`document.getElementById('wot-rebuild').click()`);
    for (let i = 0; i < 30 && batches === before; i++) await sleep(200);
    assert.ok(batches > before, 'Rebuild network did not start a new build');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
