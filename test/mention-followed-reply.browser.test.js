'use strict';

// TYPING THE NAME OF SOMEONE YOU FOLLOW FINDS THEM, and replying, the person answered comes
// first. Replying to a followed person whose display name is "Gaby" (name "Gabriela"),
// "@gab" offered strangers from the name search ("Gary …", "Gabi") and never her: with more
// follows than a relay returns for one filter, the follow list was read with one filter, so
// whoever's profile fell past the relay's cap had no name, and the full-size composer also
// kept only the first 400 follows. Run in the real extension, in the panel and in the
// full-size composer, against a relay that caps a filter at 500 results the way public ones do.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 240000 };

const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, console, URL, queueMicrotask });
ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), ctx);
// A person of our own making: a fresh key and a signed kind 0.
function person(meta, createdAt) {
  // Built inside the context, so nostr-tools sees its own Array.
  const ev = JSON.parse(vm.runInContext(`JSON.stringify(NostrTools.finalizeEvent(JSON.parse(${JSON.stringify(JSON.stringify({ kind: 0, created_at: createdAt, tags: [], content: JSON.stringify(meta) }))}), NostrTools.generateSecretKey()))`, ctx));
  return { pubkey: ev.pubkey, profile: ev };
}

const FILLERS = 650; // more follows than the relay returns for one filter

async function setUp() {
  const now = Math.floor(Date.now() / 1000);
  // The name search, answered by a relay holding only strangers with names like hers.
  const search = await _internals.startRelay({ tls: _internals.localCert() });
  for (const [i, display_name] of ['Gary Nava (Unofficial)', 'Gary Hinson (Unofficial)', 'Green Screen Gary [bot]', 'Gabi', 'Gary Leland'].entries()) {
    search.events.push(person({ display_name }, now - 100 - i).profile);
  }
  const x = await startExtension({
    relayOptions: { maxFilterLimit: 500 },
    settings: { nameSearch: 'default' },
    chromeArgs: [`--host-resolver-rules=MAP search.brainstorm.world 127.0.0.1:${search.port}`],
  });
  x.search = search;
  // Followed long ago, profiles unchanged since: older than every filler's.
  x.put({ kind: 0, created_at: now - 900000, tags: [], content: JSON.stringify({ display_name: 'Gaby', name: 'Gabriela', nip05: 'gabriela@primal.net' }) }, 'cal');
  x.put({ kind: 0, created_at: now - 800000, tags: [], content: JSON.stringify({ name: 'Gabe' }) }, 'bea');
  // Tagged in the note being answered, and not followed.
  x.put({ kind: 0, created_at: now - 700000, tags: [], content: JSON.stringify({ name: 'Dottie' }) }, 'dan');
  const fillers = [];
  for (let i = 0; i < FILLERS; i++) {
    const p = person({ name: 'Filler ' + i }, now - 1000 + (i % 500));
    x.relay.events.push(p.profile);
    fillers.push(p.pubkey);
  }
  // A follow list grows at its end, so the people followed most recently come last.
  x.put({ kind: 3, created_at: now - 600, tags: [...fillers, x.bea, x.cal].map((pk) => ['p', pk]), content: '' }, 'me');
  const note = x.put({ kind: 1, created_at: now - 300, tags: [['p', x.dan]], content: 'A note to reply to' }, 'cal');
  return { x, note };
}

// The names in the @ dropdown once it has settled: the search spinner gone and the list unchanged for a beat.
async function suggestions(page, typed) {
  await page.evaluate(`(() => { const e = [...document.querySelectorAll('.compose-editor')].pop(); e.focus(); document.execCommand('insertText', false, ${JSON.stringify(typed)}); })()`);
  let last = null, same = 0;
  for (let i = 0; i < 120; i++) {
    const now = await page.evaluate(`(() => { const d = document.querySelector('.ac-dropdown'); if (!d || d.querySelector('.ac-loading')) return null; return JSON.stringify([...d.querySelectorAll('.ac-item-name')].map((n) => n.textContent)); })()`);
    if (now && now === last) { if (++same >= 6) return JSON.parse(now); } else { same = 0; last = now; }
    await sleep(250);
  }
  throw new Error('the @ dropdown never settled: ' + last);
}
async function clear(page) {
  await page.evaluate(`(() => { const e = [...document.querySelectorAll('.compose-editor')].pop(); e.focus(); document.execCommand('selectAll'); document.execCommand('delete'); })()`);
  await sleep(300);
}

async function check(page, where) {
  let names = await suggestions(page, 'Thanks, @gab');
  assert.equal(names[0], '@Gaby', `${where}: the followed person being answered is not first for "@gab": ${names.join(', ')}`);
  assert.equal(names[1], '@Gabe', `${where}: the other follow does not come next: ${names.join(', ')}`);
  assert.ok(names.includes('@Gabi'), `${where}: the name search's results are gone: ${names.join(', ')}`);
  await clear(page);
  names = await suggestions(page, 'Thanks, @gaby');
  assert.equal(names[0], '@Gaby', `${where}: "@gaby" does not offer Gaby first: ${names.join(', ')}`);
  await clear(page);
  // Her other name finds her too.
  names = await suggestions(page, '@gabri');
  assert.equal(names[0], '@Gaby', `${where}: her other name does not find her: ${names.join(', ')}`);
  await clear(page);
  // Someone the note tags, not followed, comes first as well.
  names = await suggestions(page, '@dot');
  assert.equal(names[0], '@Dottie', `${where}: the person tagged in the note is not offered: ${names.join(', ')}`);
  await clear(page);
}

test('replying in the panel, a followed person past the relay’s cap and the people in the thread come first', opts, async (t) => {
  let x, note;
  try { ({ x, note } = await setUp()); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    // A reply asked for from a page, taken up as the panel opens.
    await x.evaluate(`chrome.storage.session.set({ sidecar_reply_request: { text: ${JSON.stringify(note.id)}, event: ${JSON.stringify(note)}, fromPage: true, windowId: null, at: Date.now() } }).then(() => true)`);
    await x.reload();
    await x.waitFor(`!!document.querySelector('#modal .reply-target') && !!document.querySelector('#modal .compose-editor')`, 20000);
    await check(x, 'panel');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); x.search && x.search.close(); }
});

test('replying in the full-size composer, the same people come first', opts, async (t) => {
  let x, note;
  try { ({ x, note } = await setUp()); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {
      [pk + '|r:' + note.id]: { text: '', media: [], savedAt: Date.now(), replyTo: { id: note.id, pubkey: note.pubkey, kind: 1, tags: note.tags, content: note.content } },
    } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html?reply=${note.id}`);
    for (let i = 0; i < 80; i++) {
      if (await tab.evaluate(`!!document.querySelector('#compose-reply-target:not(.hidden)') && !!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`)) break;
      await sleep(250);
    }
    await check(tab, 'full-size composer');
  } finally { x.close(); x.search && x.search.close(); }
});
