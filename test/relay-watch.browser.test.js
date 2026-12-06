'use strict';

// THE PERIODIC RELAY CHECK, against the real extension. The account's published list holds
// the test relay and a relay that refuses connections. Earlier checks, half a day ago, are
// seeded in storage (time cannot be waited out here); the panel's own check then probes
// both, records the dead one's second failure, and the Profile tab names it, calmly, with
// Replace it and Keep it. Replace takes it off the list, opens the suggestions and leaves
// the change to Publish; Keep it sets the run aside. The live relay is never named.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const H = 60 * 60 * 1000;

// A port with nothing listening: connections are refused at once.
const deadPort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

async function setUp(t) {
  let x;
  try { x = await startExtension({ settings: process.env.WATCH_SETTINGS ? JSON.parse(process.env.WATCH_SETTINGS) : {} }); } catch (e) { if (e.skip) { t.skip(e.message); return null; } throw e; }
  const dead = `ws://127.0.0.1:${await deadPort()}`;
  const now = Math.floor(Date.now() / 1000);
  x.put({ kind: 10002, created_at: now - 3600, tags: [['r', x.relay.url], ['r', dead]], content: '' }, 'me');
  // The first failure, 13 hours ago, and a check due now.
  await x.evaluate(`chrome.storage.local.set({ sidecar_relay_watch: { [${JSON.stringify(x.me)}]: { checkedAt: Date.now() - 7 * ${H}, relays: { [${JSON.stringify(dead)}]: { first: Date.now() - 13 * ${H}, last: Date.now() - 13 * ${H}, fails: 1, kept: false } } } } }).then(() => 1)`);
  await x.reload();
  // The check skips a hidden panel, and the test's panel starts behind.
  await x.front();
  await x.evaluate(`document.querySelector('.tab[data-tab="profile"]').click()`);
  await x.waitFor(`document.querySelectorAll('.nip65-row').length === 2`, 30000); // the published list, in any language
  return { x, dead };
}
const card = `document.querySelector('.nip65-watch-card')`;

test('a relay failing over half a day is named on the Profile tab, and Replace it leaves the change to Publish', opts, async (t) => {
  const s = await setUp(t);
  if (!s) return;
  const { x, dead } = s;
  try {
    // The panel's check runs 20 s after it opens.
    await x.waitFor(`!${card}.hidden`, 60000);
    if (process.env.WATCH_SHOT) {
      await x.evaluate(`(() => { const b = [...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Not now'); if (b) b.click(); ${card}.scrollIntoView({ block: 'start' }); return 1; })()`);
      await sleep(400);
      await x.screenshot(process.env.WATCH_SHOT, { width: 360, height: 640 });
      return;
    }
    const host = dead.replace(/^ws:\/\//, '');
    assert.equal(await x.evaluate(`${card}.querySelector('.lud16-sync-title').textContent`), `${host} isn’t answering`);
    assert.match(await x.evaluate(`${card}.querySelector('.lud16-sync-msg').textContent`), /^No answer since .+\. You can swap it for another relay, or keep it\.$/);
    const store = await x.evaluate(`chrome.storage.local.get('sidecar_relay_watch').then((o) => o.sidecar_relay_watch[${JSON.stringify(x.me)}])`);
    assert.deepEqual(Object.keys(store.relays), [dead], 'the live relay was recorded as failing');
    assert.equal(store.relays[dead].fails, 2);

    await x.evaluate(`[...${card}.querySelectorAll('button')].find((b) => b.textContent === 'Replace it').click()`);
    assert.equal(await x.evaluate(`${card}.hidden`), true);
    assert.ok(!(await x.evaluate(`[...document.querySelectorAll('.nip65-row')].some((r) => r.textContent.includes(${JSON.stringify(host)}))`)), 'the relay is still on the list');
    assert.equal(await x.evaluate(`document.querySelector('.nip65-suggest').hidden`), false, 'the suggestions did not open');
    assert.equal(await x.evaluate(`document.querySelector('.nip65-status').textContent`), 'Not published yet Publish');
    assert.equal([...x.relay.events, ...x.indexer.events].filter((e) => e.kind === 10002 && e.pubkey === x.me && e.created_at > Math.floor(Date.now() / 1000) - 60).length, 0, 'Replace it published on its own');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('Keep it sets the relay aside', opts, async (t) => {
  const s = await setUp(t);
  if (!s) return;
  const { x, dead } = s;
  try {
    await x.waitFor(`!${card}.hidden`, 60000);
    await x.evaluate(`[...${card}.querySelectorAll('button')].find((b) => b.textContent === 'Keep it').click()`);
    await x.waitFor(`${card}.hidden`, 5000);
    const store = await x.evaluate(`chrome.storage.local.get('sidecar_relay_watch').then((o) => o.sidecar_relay_watch[${JSON.stringify(x.me)}])`);
    assert.equal(store.relays[dead].kept, true);
    // Drawn again, it stays away.
    await x.evaluate(`document.querySelector('.tab[data-tab="accounts"]').click()`);
    await sleep(300);
    await x.evaluate(`document.querySelector('.tab[data-tab="profile"]').click()`);
    await x.waitFor(`document.querySelectorAll('.nip65-row').length === 2`, 20000);
    await sleep(500);
    assert.equal(await x.evaluate(`${card}.hidden`), true, 'a kept relay came back');
  } finally { x.close(); }
});

// A list of dead relays only, failing for 13 h (and 14 h for the first), checked now.
async function setUpDead(t, { live = false, chromeArgs = [] } = {}) {
  let x;
  try { x = await startExtension({ chromeArgs }); } catch (e) { if (e.skip) { t.skip(e.message); return null; } throw e; }
  const d1 = `ws://127.0.0.1:${await deadPort()}`;
  const d2 = `ws://127.0.0.1:${await deadPort()}`;
  const now = Math.floor(Date.now() / 1000);
  x.put({ kind: 10002, created_at: now - 3600, tags: [...(live ? [['r', x.relay.url]] : []), ['r', d1], ['r', d2]], content: '' }, 'me');
  const seed = (url, h) => `[${JSON.stringify(url)}]: { first: Date.now() - ${h} * ${H}, last: Date.now() - ${h} * ${H}, fails: 1, kept: false }`;
  await x.evaluate(`chrome.storage.local.set({ sidecar_relay_watch: { [${JSON.stringify(x.me)}]: { checkedAt: Date.now() - 7 * ${H}, relays: { ${seed(d1, 14)}, ${seed(d2, 13)} } } } }).then(() => 1)`);
  await x.reload();
  await x.front();
  await x.evaluate(`document.querySelector('.tab[data-tab="profile"]').click()`);
  await x.waitFor(`document.querySelectorAll('.nip65-row').length === ${live ? 3 : 2}`, 30000);
  return { x, d1, d2 };
}
const recorded = (x) => x.evaluate(`chrome.storage.local.get('sidecar_relay_watch').then((o) => o.sidecar_relay_watch[${JSON.stringify(x.me)}])`);

test('two relays failing: the card says 1 of 2, and the second follows the first', opts, async (t) => {
  const s = await setUpDead(t, { live: true });
  if (!s) return;
  const { x, d1, d2 } = s;
  try {
    await x.waitFor(`!${card}.hidden`, 60000);
    const title = `${card}.querySelector('.lud16-sync-title')`;
    assert.match(await x.evaluate(`${title}.textContent`), new RegExp(`^${d1.replace(/^ws:\/\//, '').replace(/\./g, '\\.')} isn’t answering1 of 2$`), 'the longest failing first, with its count');
    await x.evaluate(`[...${card}.querySelectorAll('button')].find((b) => b.textContent === 'Keep it').click()`);
    await x.waitFor(`${title}.textContent.startsWith(${JSON.stringify(d2.replace(/^ws:\/\//, ''))})`, 5000);
    assert.equal(await x.evaluate(`${card}.querySelector('.nip65-watch-count').hidden`), true, 'a count on the last one');
  } finally { x.close(); }
});

test('every relay failing while the control answers: the relays are down, and recorded', opts, async (t) => {
  const s = await setUpDead(t);
  if (!s) return;
  const { x, d1, d2 } = s;
  try {
    await x.waitFor(`!${card}.hidden`, 60000);
    const r = await recorded(x);
    assert.equal(r.relays[d1].fails, 2);
    assert.equal(r.relays[d2].fails, 2);
  } finally { x.close(); }
});

test('every relay failing and the control too: the connection, not the relays, so nothing is recorded', opts, async (t) => {
  // The control is the first lookup relay not on the list: purplepag.es, sent to a dead port.
  const s = await setUpDead(t, { chromeArgs: [`--host-resolver-rules=MAP purplepag.es 127.0.0.1:${await deadPort()}`] });
  if (!s) return;
  const { x, d1 } = s;
  try {
    await sleep(45000); // the check runs 20 s after the panel opens; give it time to finish
    const r = await recorded(x);
    assert.equal(r.relays[d1].fails, 1, 'a round the connection failed was counted');
    assert.equal(await x.evaluate(`${card}.hidden`), true);
  } finally { x.close(); }
});
