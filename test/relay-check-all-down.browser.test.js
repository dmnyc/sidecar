'use strict';

// EVERY RELAY DOWN AT ONCE IS NOT ABOUT THE RELAYS. Check relay health used to mark each one
// Unreachable when the connection, or a browser out of WebSockets, was the reason. Now one line
// says so. One dead relay among live ones is still named.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

test('a check where every relay fails says so once, and one dead relay is still named', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    x.put({ kind: 10002, created_at: Math.floor(Date.now() / 1000), tags: [['r', 'wss://one.example.com'], ['r', 'wss://two.example.com']], content: '' }, 'me');
    await x.reload();
    await x.evaluate(`document.querySelector('.tab[data-tab=profile]').click()`);
    await x.waitFor(`document.querySelectorAll('.nip65-row').length === 2 && document.querySelector('.nip65-status').textContent === 'Loaded from your published relay list.'`, 15000);
    // The sockets, as the check sees them: which addresses answer is up to the test.
    await x.evaluate(`(() => {
      window.__up = [];
      const RH = self.SidecarRelayHealth, audit = RH.audit;
      class WS { constructor(url) { setTimeout(() => (window.__up.some((u) => url.startsWith(u)) ? this.onopen() : this.onerror()), 10); } send(m) { const [t, id] = JSON.parse(m); if (t === 'REQ') setTimeout(() => this.onmessage({ data: JSON.stringify(['EOSE', id]) }), 5); } close() {} }
      RH.audit = (urls, pk, o) => audit(urls, pk, { ...o, WebSocket: WS, fetch: async () => { throw new Error('offline'); } });
    })()`);
    const check = async () => {
      await x.evaluate(`document.querySelector('.nip65-check').click()`);
      await x.waitFor(`!document.querySelector('.nip65-check').disabled`, 10000);
      return x.evaluate(`(() => { const n = document.querySelector('.nip65-check-note'); return { note: n.hidden ? '' : n.textContent, rows: document.querySelector('.nip65-row').parentElement.textContent }; })()`);
    };
    const all = await check();
    assert.match(all.note, /^None of your relays answered\. .*too many connections open/);
    assert.doesNotMatch(all.rows, /Unreachable/);
    await x.evaluate(`window.__up = ['wss://one.example.com']; 0`);
    const one = await check();
    assert.equal(one.note, '');
    assert.match(one.rows, /Unreachable/);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
