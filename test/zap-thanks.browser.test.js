'use strict';

// Thanking someone for a zap, in the real extension: the heart on a zap's row, the picker that
// starts with a thank-you, the event that leaves and where it goes, and the other end of it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

// Bea's relay is served over TLS under a public-looking name: see bell-own-reactions.browser.test.js.
function makeCert() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=bea-reads.test'], { stdio: 'ignore' });
  const cert = { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
  fs.rmSync(dir, { recursive: true, force: true });
  return cert;
}

test('THANK SOMEONE FOR A ZAP from its row in the bell', opts, async (t) => {
  let x;
  const c = await _internals.startRelay({ tls: makeCert() }); // Bea reads here
  const cUrl = 'wss://bea-reads.test/';
  try { x = await startExtension({ chromeArgs: ['--ignore-certificate-errors', '--host-resolver-rules=MAP bea-reads.test 127.0.0.1:' + c.port] }); } catch (e) { c.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const nt = _internals.nostrTools();
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.bea], ['p', x.cal], ['p', x.dan]], content: '' }, 'me');
    x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
    x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name: 'Cal' }) }, 'cal');
    x.put({ kind: 10002, created_at: now - 9000, tags: [['r', cUrl, 'read']], content: '' }, 'bea');
    const mine = x.put({ kind: 1, created_at: now - 7200, tags: [], content: 'A note of mine' }, 'me');
    // Dan's key stands in for the wallet service that writes receipts.
    const zap = (by, sats, extra, at) => {
      const req = nt.sign({ kind: 9734, created_at: at - 1, tags: [['e', mine.id], ['p', x.me], ['amount', String(sats * 1000)], ['relays', cUrl], ...extra], content: '' }, by);
      return x.put({ kind: 9735, created_at: at, tags: [['e', mine.id], ['p', x.me], ['description', JSON.stringify(req)]], content: '' }, 'dan');
    };
    const fromBea = zap('bea', 21, [], now - 500);
    zap('cal', 42, [['anon']], now - 400);
    // The other end: Cal thanks me for a zap I sent.
    x.put({ kind: 7, created_at: now - 300, tags: [['e', 'e'.repeat(64), '', x.dan], ['p', x.me], ['k', '9735']], content: '🧡' }, 'cal');
    await x.reload();

    const row = (text) => `[...document.querySelectorAll('#modal .notif-item')].find((r) => r.textContent.includes(${JSON.stringify(text)}))`;
    for (let i = 0; i < 20; i++) {
      await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
      await sleep(1500);
      if (await x.evaluate(`!!${row('zapped 21 sats')} && !!${row('zapped 42 sats')} && !!${row('reacted to your zap')}`)) break;
      await x.evaluate(`(() => { const m = document.querySelector('#modal .modal-x'); if (m) m.click(); })()`);
      await sleep(800);
    }
    const seen = await x.evaluate(`({
      bea: [...${row('zapped 21 sats')}.querySelectorAll('.notif-act')].map((b) => b.getAttribute('aria-label')),
      anon: ${row('zapped 42 sats')}.querySelectorAll('.notif-act').length,
      thanks: ${row('reacted to your zap')}.textContent.includes('Cal'),
      notNote: !${row('reacted to your zap')}.textContent.includes('reacted to your note'),
    })`);
    assert.deepEqual(seen, { bea: ['React'], anon: 0, thanks: true, notNote: true });

    // At both widths the heart sits inside the row, at its full size.
    for (const w of [320, 390]) {
      const file = process.env.SHOT ? process.env.SHOT + '-' + w + '.png' : path.join(os.tmpdir(), 'zap-thanks-' + process.pid + '.png');
      await x.screenshot(file, { width: w, height: 760 }); // the panel at that width, settled
      if (!process.env.SHOT) fs.rmSync(file, { force: true });
      const fit = await x.evaluate(`(() => { const r = ${row('zapped 21 sats')}.getBoundingClientRect(), b = ${row('zapped 21 sats')}.querySelector('.notif-act').getBoundingClientRect(); return Math.round(b.width) >= 30 && b.left >= r.left && b.right <= r.right && b.bottom <= r.bottom; })()`);
      assert.equal(fit, true, 'the heart does not fit at ' + w);
    }

    await x.evaluate(`${row('zapped 21 sats')}.querySelector('.notif-act').click()`);
    await x.waitFor(`!!document.querySelector('.emoji-quick-cell')`, 8000);
    const quick = await x.evaluate(`[...document.querySelectorAll('.emoji-quick-cell')].map((b) => b.textContent)`);
    assert.deepEqual(quick.slice(0, 3), ['🙏', '🧡', '⚡']);
    assert.equal(quick.length, 8);
    if (process.env.SHOT) await x.screenshot(process.env.SHOT + '-picker.png', { width: 360, height: 760 });
    await x.evaluate(`document.querySelector('.emoji-quick-cell').click()`);

    const isThanks = (e) => e.kind === 7 && e.pubkey === x.me;
    for (let i = 0; i < 40 && !(c.events.some(isThanks) && x.relay.events.some(isThanks)); i++) await sleep(300);
    const own = x.relay.events.find(isThanks);
    assert.ok(own, 'the reaction never reached your own relay');
    assert.ok(c.events.some((e) => e.id === own.id), 'the reaction never reached the relay the zapper reads');
    assert.equal(own.content, '🙏');
    assert.deepEqual(own.tags.find((g) => g[0] === 'e'), ['e', fromBea.id, cUrl, x.dan]);
    assert.equal(own.tags.filter((g) => g[0] === 'p').length, 1);
    assert.equal(own.tags.find((g) => g[0] === 'p')[1], x.bea);
    assert.deepEqual(own.tags.find((g) => g[0] === 'k'), ['k', '9735']);

    await x.waitFor(`!!${row('zapped 21 sats')}.querySelector('.notif-act.reacted')`, 8000);
    assert.equal(await x.evaluate(`${row('zapped 21 sats')}.querySelector('.notif-reacted').textContent`), '🙏');
    if (process.env.SHOT) await x.screenshot(process.env.SHOT + '-row.png', { width: 320, height: 760 });

    // The Library's list of your reactions names the zapper, not the wallet service.
    await x.evaluate(`document.querySelector('#modal .modal-x').click()`);
    await x.evaluate(`document.getElementById('bookmarks-btn').click()`);
    await x.waitFor(`!!document.querySelector('#modal [role="tab"][aria-label^="Reactions"]')`, 8000);
    await x.evaluate(`document.querySelector('#modal [role="tab"][aria-label^="Reactions"]').click()`);
    await x.waitFor(`!!document.querySelector('#modal .cm-reaction-who')`, 15000);
    assert.deepEqual(await x.evaluate(`[document.querySelector('#modal .cm-reaction-who').textContent, document.querySelector('#modal .cm-reaction-gist').textContent]`), ['Bea', 'Zap receipt']);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); c.close(); }
});
