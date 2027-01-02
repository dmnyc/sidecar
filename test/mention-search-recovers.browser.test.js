'use strict';

// THE SEARCH BEHIND THE @ LIST, when things are not ideal. A connection that went quiet used to
// make the list vanish for half a minute with nothing said; clicking back into the editor after an
// unfinished @name did not bring the list back; someone whose profile was open in the panel was
// not offered by half their name; and a search relay's loose matches filled the list with people
// sharing nothing with what was typed. Run in the real extension, with a search relay of our own.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, console, URL, queueMicrotask });
ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), ctx);
const person = (meta) => JSON.parse(vm.runInContext(`JSON.stringify(NostrTools.finalizeEvent(JSON.parse(${JSON.stringify(JSON.stringify({ kind: 0, created_at: Math.floor(Date.now() / 1000) - 500, tags: [], content: JSON.stringify(meta) }))}), NostrTools.generateSecretKey()))`, ctx));

// What the list shows: names, then the line under them, or null while it is closed or searching.
const LIST = `(() => { const d = document.querySelector('.ac-dropdown, #search-results:not(.hidden)'); if (!d || !d.children.length || d.querySelector('.ac-loading')) return null;
  return [...d.querySelectorAll('.ac-item-name')].map((n) => n.textContent).concat([...d.querySelectorAll('.ac-note')].map((n) => n.textContent)).join('|'); })()`;
async function settled(page, ms = 9000) {
  const from = Date.now();
  let last = null, since = Date.now();
  while (Date.now() - from < ms) {
    const now = await page.evaluate(LIST);
    if (now !== last) { last = now; since = Date.now(); }
    // Longer than the pause before a search starts, so this is the list after the search.
    if (now !== null && Date.now() - since > 700) return now;
    await sleep(100);
  }
  return last;
}
const clear = (page) => page.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.execCommand('selectAll'); document.execCommand('delete'); })()`);
async function at(page, name) { await clear(page); await sleep(250); await page.evaluate(`document.execCommand('insertText', false, ${JSON.stringify('@' + name)})`); return settled(page); }

test('the @ list recovers from a quiet connection, says when a search fails, and knows who was just opened', opts, async (t) => {
  const search = await _internals.startRelay({ tls: _internals.localCert() });
  for (const name of ['nvk', 'Delete', 'Canna Bis']) search.events.push(person({ name }));
  let x;
  try {
    x = await startExtension({ settings: { nameSearch: 'default' }, chromeArgs: [`--host-resolver-rules=MAP search.brainstorm.world 127.0.0.1:${search.port}`] });
  } catch (e) { search.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    x.relay.events.push(search.events[2]); // where the panel's profile sheet looks
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    for (let i = 0; i < 60; i++) {
      if (await tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`)) break;
      await sleep(200);
    }
    await tab.evaluate(`(() => { window.__socks = new Set(); const send = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { if (this.__dead) return; if (/brainstorm/.test(this.url)) __socks.add(this); return send.call(this, d); }; })()`);

    assert.equal(await at(tab, 'nvk'), '@nvk', 'only who was typed');
    assert.equal(await at(tab, 'zzqq'), 'No one found. Try the full name.');

    // The open connection goes quiet: still open, carrying nothing.
    await at(tab, 'nvk');
    await tab.evaluate(`__socks.forEach((s) => { s.__dead = true; s.onmessage = null; })`);
    const from = Date.now();
    assert.equal(await at(tab, 'nvk'), '@nvk', 'the search did not come back on a new connection');
    assert.ok(Date.now() - from < 6000, 'it took ' + (Date.now() - from) + 'ms');

    // Away and back to the unfinished name.
    await tab.evaluate(`document.querySelector('.compose-editor').blur()`);
    await sleep(500);
    assert.equal(await tab.evaluate(`!!document.querySelector('.ac-dropdown')`), false);
    await tab.evaluate(`document.querySelector('.compose-editor').focus()`);
    assert.equal(await settled(tab), '@nvk', 'the list did not come back with the caret');

    // Opened in the panel, then offered in the tab by half the name.
    assert.equal(await at(tab, 'canna'), '@Canna Bis');
    await x.evaluate(`document.querySelector('#search-btn').click(); document.querySelector('#search-input').value = 'canna'; document.querySelector('#search-input').dispatchEvent(new Event('input', { bubbles: true }))`);
    assert.equal(await settled(x), 'Canna Bis');
    await x.evaluate(`document.querySelector('#search-results .ac-item').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`);
    await x.waitFor(`document.querySelector('#modal .peek-name')?.textContent === 'Canna Bis'`, 10000);

    // The search relay is gone: the person just opened is still there, and the line says the rest.
    search.close();
    await tab.evaluate(`__socks.forEach((s) => s.close())`);
    await sleep(300);
    assert.equal(await at(tab, 'can'), '@Canna Bis|Couldn’t search Nostr.');
    assert.equal(await at(tab, 'nvk'), 'Couldn’t search Nostr.');
    assert.equal(await at(tab, 'nv'), 'Couldn’t search Nostr.', 'a failed search silenced the next key');

    // Kept for this account alone, and gone with an erase.
    const KEYS = `chrome.storage.session.get(null).then((s) => JSON.stringify(Object.keys(s).filter((k) => k.startsWith('sidecar_recent_people:'))))`;
    const me = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    assert.deepEqual(JSON.parse(await x.evaluate(KEYS)), ['sidecar_recent_people:' + me]);
    await x.message({ type: 'SIDECAR_RESET_ALL' });
    assert.deepEqual(JSON.parse(await tab.evaluate(KEYS)), []);
  } finally { x.close(); search.close(); }
});
