'use strict';

// THE WATCH TAB'S CHAT FOLDS SPAM AS THE PANEL'S DOES. The real extension in Chrome, with the
// test relay over TLS standing in for the stream's chat relay: a stranger's message that is
// only a link to a bot's note is folded into "Likely spam" in the tab, the same link from
// someone you follow shows as it is, and Show message opens the fold. The rules, the model
// and the note lookup are the panel's (spam-check.js); the bundle is from the model's
// reference set, as in stream-chat-spam.browser.test.js.
//
// WATCH_SPAM_SHOTS=<dir> also writes the tab with the fold, wide and at 360px.
//
//     node --test test/watch-chat-spam.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep, _internals: { SK } } = require('./helpers/real-extension');
SK.eve = '7e'.repeat(32);

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const CHAT_HOSTS = ['chat.test', 'relay.damus.io', 'relay.primal.net', 'relay.ditto.pub', 'nostr.wine', 'relay.snort.social'];
const BOT = fs.readFileSync(path.join(__dirname, 'fixtures', 'nspam', 'parity_fixtures.jsonl'), 'utf8')
  .trim().split('\n').map((l) => JSON.parse(l))[13];

function cert() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-chat-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(d, 'k.pem'), '-out', path.join(d, 'c.pem'), '-days', '2', '-subj', '/CN=chat.test'], { stdio: 'ignore' });
  const out = { key: fs.readFileSync(path.join(d, 'k.pem')), cert: fs.readFileSync(path.join(d, 'c.pem')) };
  fs.rmSync(d, { recursive: true, force: true });
  return out;
}

async function until(fn, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const v = await fn();
    if (v) return v;
  }
  return fn();
}

test('a stranger’s link to a spam note is folded in the watch tab’s chat; a follow’s is not', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
  assert.equal(BOT.label, 1);
  let x;
  try {
    x = await startExtension({
      settings: { liveVideoEnabled: true },
      relayOptions: { tls: cert() },
      chromeArgsFor: (relay) => ['--host-resolver-rules=' + CHAT_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${relay.port}`).join(', ')],
    });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const address = `30311:${x.bea}:harbor`;
    // You follow Cal. Dan wrote the bot's note; Eve, a stranger, and Cal both post only a link to it.
    x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.cal]], content: '' }, 'me');
    const linked = x.put({ kind: 1, created_at: now - 3000, tags: [], content: BOT.notes[0].content }, 'dan');
    const link = 'https://brainstorm.world/' + await x.evaluate(`NostrTools.nip19.neventEncode({ id: ${JSON.stringify(linked.id)} })`);
    x.put({ kind: 1311, created_at: now - 180, tags: [['a', address]], content: 'Hello from the pier' }, 'bea');
    const spam = x.put({ kind: 1311, created_at: now - 120, tags: [['a', address]], content: link }, 'eve');
    const friend = x.put({ kind: 1311, created_at: now - 60, tags: [['a', address]], content: link }, 'cal');

    await x.evaluate(`chrome.storage.session.set({ sidecar_watch_request: {
      id: 'spam-1', url: 'https://127.0.0.1:9/none.webm', kind: 'live', title: 'Morning at the harbor',
      chat: { address: ${JSON.stringify(address)}, relays: ['wss://chat.test'] }, at: Date.now() } })`);
    const page = await x.openPage(`chrome-extension://${x.extId}/watch.html`);
    await page.viewport({ width: 1345, height: 960, scale: 1 });

    const read = () => page.evaluate(`(() => {
      const log = document.querySelector('#watch-chat .stream-chat-log');
      const row = (id) => document.getElementById('stream-chat-' + id);
      const kind = (id) => !row(id) ? 'none' : row(id).classList.contains('stream-chat-spam-row') ? 'folded' : 'shown';
      return JSON.stringify({ text: log ? log.textContent : '', spam: kind(${JSON.stringify(spam.id)}), friend: kind(${JSON.stringify(friend.id)}) });
    })()`).then(JSON.parse);

    const settled = await until(async () => { const r = await read(); return /Hello from the pier/.test(r.text) && r.spam !== 'none' && r.friend !== 'none' && r; }, 30000);
    assert.ok(settled, 'the chat never showed all three messages: ' + JSON.stringify(await read()));
    await sleep(1500);
    const r = await read();
    assert.equal(r.spam, 'folded', 'a stranger’s link to a spam note was not folded in the tab');
    assert.equal(r.friend, 'shown', 'the same link from someone you follow was folded');
    assert.match(r.text, /Likely spam/);

    if (process.env.WATCH_SPAM_SHOTS) {
      fs.mkdirSync(process.env.WATCH_SPAM_SHOTS, { recursive: true });
      await page.screenshot(path.join(process.env.WATCH_SPAM_SHOTS, 'watch-spam-wide.png'), { width: 1345, height: 960, scale: 2 });
      await page.screenshot(path.join(process.env.WATCH_SPAM_SHOTS, 'watch-spam-360.png'), { width: 360, height: 900, scale: 2 });
      await page.viewport({ width: 1345, height: 960, scale: 1 });
    }

    // Opened with Show message, it is the message again.
    await page.evaluate(`document.querySelector('#stream-chat-${spam.id} .stream-chat-spam-show').click()`);
    const opened = await until(async () => { const o = await read(); return o.spam === 'shown' && o; }, 5000);
    assert.ok(opened, 'Show message did not open the fold');
    assert.ok(opened.text.includes('brainstorm.world') || opened.text.includes('nevent1'), 'the opened message does not show its link');
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});
