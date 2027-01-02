'use strict';

// WHICH OF FIVE PEOPLE WITH ONE NAME IS THE ONE YOU MEAN. Searching a well-known name returns a
// column of the same name and picture. In the panel's search and in the @ list, the person your
// network knows comes first and is marked, each row shows the address it claims, and only the one
// its domain vouches for wears the domain's mark and a check. Run in the real extension, against a
// search relay full of copies and a web server that counts what it is asked.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };
const SHOTS = process.env.SIDECAR_SHOTS || '';

const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, console, URL, queueMicrotask });
ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), ctx);
function person(meta, createdAt) {
  const ev = JSON.parse(vm.runInContext(`JSON.stringify(NostrTools.finalizeEvent(JSON.parse(${JSON.stringify(JSON.stringify({ kind: 0, created_at: createdAt, tags: [], content: JSON.stringify(meta) }))}), NostrTools.generateSecretKey()))`, ctx));
  return { pubkey: ev.pubkey, profile: ev };
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function setUp() {
  const now = Math.floor(Date.now() / 1000);
  const asked = [];
  const real = person({ name: 'Amethyst', nip05: '_@harbor.test' }, now - 900);
  const copies = [
    person({ name: 'Amethyst', nip05: '_@harbor.test' }, now - 100),
    person({ name: 'Amethyst', nip05: 'amethyst@silent.test' }, now - 101),
    person({ name: 'Amethyst', nip05: 'amethyst@harbor.test/path' }, now - 102),
    person({ name: 'Amethyst', nip05: 'Verified ✓' }, now - 103),
    person({ name: 'Amethyst Is A Very Long Name That Runs Past The Edge', nip05: 'a-very-long-local-part-indeed@harbor.test' }, now - 104),
  ];
  const web = await _internals.startRelay({ tls: _internals.localCert(), http: (req, res) => {
    asked.push(req.headers.host.split(':')[0] + req.url);
    if (/silent/.test(req.headers.host)) return; // never answers
    if (/nostr\.json/.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ names: { _: real.pubkey } })); return; }
    res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG);
  } });
  const search = await _internals.startRelay({ tls: _internals.localCert() });
  for (const p of [...copies, real]) search.events.push(p.profile);
  const x = await startExtension({
    settings: { nameSearch: 'default' },
    chromeArgs: [`--host-resolver-rules=MAP search.brainstorm.world 127.0.0.1:${search.port}, MAP harbor.test 127.0.0.1:${web.port}, MAP silent.test 127.0.0.1:${web.port}`],
  });
  x.put({ kind: 0, created_at: now - 500, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
  x.put({ kind: 3, created_at: now - 400, tags: [['p', x.bea]], content: '' }, 'me');
  const me = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
  await x.evaluate(`chrome.storage.local.set({ [SidecarWot.STORE]: { sets: { ${JSON.stringify(me)}: { pubkey: ${JSON.stringify(me)}, algo: SidecarWot.ALGO, keys: ${JSON.stringify([me, x.bea, real.pubkey].map((k) => k.slice(0, 16)))}, seen: 3, qualified: 1, ts: Date.now(), used: Date.now() } } } }).then(() => true)`);
  await x.reload();
  // In front and at the panel's width: a row is asked about when it is seen, and a hidden page shows none.
  const shot = path.join(require('node:os').tmpdir(), `sidecar-rows-${process.pid}.png`);
  await x.screenshot(shot); fs.rmSync(shot, { force: true });
  return { x, real, asked, done: () => { x.close(); search.close(); web.close(); } };
}

const ROWS = (box) => `[...document.querySelectorAll('${box} .ac-item')].map((r) => {
  const q = (s) => r.querySelector(s); const b = r.getBoundingClientRect();
  return { name: q('.ac-item-name').textContent, addr: q('.ac-item-addr-text') ? q('.ac-item-addr-text').textContent : '',
    trust: q('.ac-item-trust') ? q('.ac-item-trust').textContent : '', check: !!q('.nip05-badge.nip05-ok'), mark: !!q('.nip05-favicon.ok'),
    inside: [...r.querySelectorAll('.ac-item-who, .ac-item-trust, .ac-item-actions, .nip05-badge')].every((e) => { const c = e.getBoundingClientRect(); return c.left >= b.left && c.right <= b.right + 0.5; }) };
})`;
async function until(fn, ms = 20000) {
  const end = Date.now() + ms; let v;
  while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(150); }
  return v;
}

function checkRows(rows, at, where) {
  const say = where + ': ' + JSON.stringify(rows);
  assert.equal(rows.length, 6, say);
  assert.equal(rows[0].name, at + 'Amethyst', say);
  assert.equal(rows[0].trust, 'Your network', say);
  assert.equal(rows[0].addr, 'harbor.test', say);
  assert.ok(rows[0].check && rows[0].mark, 'the vouched-for address has no check or mark. ' + say);
  for (const r of rows.slice(1)) assert.ok(!r.check && !r.mark && !r.trust, 'a copy looks vouched for. ' + say);
  assert.ok(rows.slice(1).some((r) => r.addr === 'harbor.test'), 'the copied address is shown as plain text. ' + say);
  assert.ok(!rows.some((r) => /path|Verified/.test(r.addr)), 'something that is not an address is shown. ' + say);
  assert.ok(rows.every((r) => r.inside), 'something runs past its row. ' + say);
}
function checkAsked(asked, where) {
  const json = asked.filter((u) => /nostr\.json/.test(u));
  // Two people claim one address, so it is asked for each of them, once.
  assert.ok(json.length >= 2 && json.length <= 4, where + ': ' + json.join('\n'));
  assert.ok(json.filter((u) => /name=_$/.test(u)).length <= 2, where + ' asked again for the same answer: ' + json.join('\n'));
  assert.ok(!asked.some((u) => /\/path/.test(u)), where);
}

test('the panel’s search', opts, async (t) => {
  let w; try { w = await setUp(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const { x, asked } = w;
  try {
    await x.evaluate(`document.getElementById('search-btn').click()`);
    // Typed a letter at a time, as people do.
    for (const s of ['am', 'ame', 'amet', 'amethys', 'amethyst']) {
      await x.evaluate(`(() => { const i = document.getElementById('search-input'); i.value = '${s}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(60);
    }
    await until(async () => (await x.evaluate(ROWS('#search-results'))).some((r) => r.check && r.mark && r.trust));
    checkRows(await x.evaluate(ROWS('#search-results')), '', 'search');
    // Scroll to the end: the rest are asked only now.
    await x.evaluate(`(() => { const b = document.getElementById('search-results'); b.scrollTop = b.scrollHeight; })()`);
    await sleep(800);
    checkRows(await x.evaluate(ROWS('#search-results')), '', 'search, scrolled');
    checkAsked(asked, 'search');
    await x.evaluate(`document.getElementById('search-results').scrollTop = 0`);
    if (SHOTS) for (const [name, js] of [['default', ''], ...['ben-day', 'cast-iron', 'phantom-bouquet', 'par-avion'].map((n) => [n, `document.documentElement.dataset.theme = '${n}'`]), ['rtl', `document.documentElement.dir = 'rtl'`]]) {
      await x.evaluate(js + ';0'); await sleep(200); await x.screenshot(path.join(SHOTS, 'search-' + name + '.png'));
    }
    assert.deepEqual(x.errors, []);
  } finally { w.done(); }
});

test('the @ list in the full-size composer', opts, async (t) => {
  let w; try { w = await setUp(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const { x, asked } = w;
  try {
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await until(() => tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`));
    await tab.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.execCommand('insertText', false, 'Hello @amethyst'); })()`);
    await until(async () => (await tab.evaluate(ROWS('.ac-dropdown'))).some((r) => r.check && r.mark && r.trust));
    checkRows(await tab.evaluate(ROWS('.ac-dropdown')), '@', 'composer');
    assert.equal(await tab.evaluate(`document.querySelector('.ac-dropdown .ac-item').classList.contains('active')`), true, 'the one your network knows is the one Enter picks');
    await sleep(500);
    checkAsked(asked, 'composer');
    if (SHOTS) await tab.screenshot(path.join(SHOTS, 'composer.png'));
  } finally { w.done(); }
});

test('the panel touching its kept network mid-search does not take “Your network” off the list', opts, async (t) => {
  let w; try { w = await setUp(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const { x } = w;
  try {
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await until(() => tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`));
    await sleep(3000); // past the panel's own first write
    // Written between the key and the search's answer, as the panel does when it reads its network.
    await tab.evaluate(`(async () => { const e = document.querySelector('.compose-editor'); e.focus(); document.execCommand('insertText', false, 'Hello @amethyst');
      await new Promise((r) => setTimeout(r, 120));
      const all = await chrome.storage.local.get(SidecarWot.STORE); for (const s of Object.values(all[SidecarWot.STORE].sets)) s.used = Date.now() + 1;
      await chrome.storage.local.set(all); })()`);
    await until(async () => (await tab.evaluate(ROWS('.ac-dropdown'))).some((r) => r.trust), 5000);
    checkRows(await until(async () => { const r = await tab.evaluate(ROWS('.ac-dropdown')); return r.some((y) => y.mark) ? r : null; }, 6000) || await tab.evaluate(ROWS('.ac-dropdown')), '@', 'composer');
  } finally { w.done(); }
});

test('the @ list in the panel’s own composer', opts, async (t) => {
  let w; try { w = await setUp(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const { x } = w;
  try {
    await until(() => x.evaluate(`!document.getElementById('compose-fab').disabled`));
    await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
    await x.evaluate(`document.getElementById('compose-note-btn').click()`);
    await until(() => x.evaluate(`!!document.querySelector('#modal .compose-editor')`));
    await x.evaluate(`(() => { const e = document.querySelector('#modal .compose-editor'); e.focus(); document.execCommand('insertText', false, 'Hello @amethyst'); })()`);
    await until(async () => (await x.evaluate(ROWS('#modal .ac-dropdown'))).some((r) => r.check && r.mark && r.trust));
    checkRows(await x.evaluate(ROWS('#modal .ac-dropdown')), '@', 'panel composer');
    if (SHOTS) await x.screenshot(path.join(SHOTS, 'panel-composer.png'));
    assert.deepEqual(x.errors, []);
  } finally { w.done(); }
});
