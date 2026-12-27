'use strict';

// OLDER MESSAGES GOES ONCE THE START OF THE THREAD IS LOADED. It was drawn on every paint, so a
// track with one comment showed "Older messages" above it, with nothing older to load. It now
// stays only while there may be more: hidden rows already loaded, a full page from the relays,
// or a relay that never answered. The real chat script in Chrome, on a Wavlake track, with fake
// relays holding signed kind 1111 comments.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();

function page({ count, silentRelay = '' }) {
  return `<!doctype html><html data-theme="speakeasy"><head><meta charset="utf-8">
<link rel="stylesheet" href="file://${ROOT}/styles.css"><link rel="stylesheet" href="file://${ROOT}/streams.css"></head>
<body style="width:360px;height:700px;margin:0">
<div id="stream-dock" style="height:40px"></div><div id="stream-info"></div>
<script>
window.__events = [];
window.WebSocket = class {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen && this.onopen({}); }, 0); }
  send(data) {
    const m = JSON.parse(data);
    if (m[0] !== 'REQ') return;
    // A relay that never answers: its page is never complete.
    if (this.url.replace(/\\/$/, '') === ${JSON.stringify(silentRelay)}) return;
    const f = m[2] || {};
    setTimeout(() => {
      if ((f.kinds || []).includes(1111) && f.since == null) {
        const until = f.until == null ? Infinity : f.until;
        window.__events.filter((e) => e.created_at <= until).sort((a, b) => b.created_at - a.created_at)
          .slice(0, f.limit || 500).forEach((e) => this._in(['EVENT', m[1], e]));
      }
      this._in(['EOSE', m[1]]);
    }, 0);
  }
  close() { this.readyState = 3; this.onclose && this.onclose({ code: 1000 }); }
  _in(a) { this.onmessage && this.onmessage({ data: JSON.stringify(a) }); }
};
</script>
<script src="file://${ROOT}/i18n.js"></script><script src="file://${ROOT}/nostr-tools.js"></script>
<script src="file://${ROOT}/emoji-data.js"></script><script src="file://${ROOT}/composer-core.js"></script>
<script src="file://${ROOT}/stream-core.js"></script><script src="file://${ROOT}/stream-chat.js"></script>
<script>
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const host = 'a'.repeat(64);
  const address = '36787:' + host + ':track';
  const sk = NostrTools.generateSecretKey();
  const now = Math.floor(Date.now() / 1000);
  for (let i = 0; i < ${count}; i++) {
    window.__events.push(NostrTools.finalizeEvent({ kind: 1111, created_at: now - 600 - i * 60, content: 'Comment ' + i,
      tags: [['A', address], ['K', '36787'], ['P', host], ['a', address], ['k', '36787'], ['p', host]] }, sk));
  }
  const item = { key: address, relays: [], host };
  const core = window.SidecarCore.installComposer(new Proxy({}, { get: (_, k) => (k === 'nip05' ? undefined : () => {}) }));
  window.SidecarStreamChatAccount = {
    identity: () => ({ pubkey: 'b'.repeat(64), name: 'Dani' }), readable: () => true,
    prepare: async () => {}, muted: () => false, cachedProfiles: () => new Map(),
    createMentionEditor: (o) => core.createMentionEditor(o),
    profile: () => {}, zap: () => {}, send: async (t) => t, showAccounts: () => {},
  };
  const view = window.SidecarStreamChat.mount(null, () => item, () => true, () => {});
  const log = () => document.querySelector('#stream-chat-panel .stream-chat-log');
  view.sync();
  view.open();
  for (let i = 0; i < 120 && !log()?.querySelector('article'); i++) await wait(100);
  await wait(8000);
  out.comments = log().querySelectorAll('article').length;
  out.older = [...log().querySelectorAll('button')].some((b) => b.textContent === 'Older messages');
  const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify(out); document.body.append(pre);
})().catch((e) => { const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify({ error: String(e && e.stack || e) }); document.body.append(pre); });
</script></body></html>`;
}

function run(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-chat-older-'));
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file, page(opts));
  try {
    const r = spawnSync(CHROME, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--allow-file-access-from-files',
      `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=30000', '--window-size=420,900',
      '--dump-dom', `file://${file}`,
    ], { encoding: 'utf8', timeout: 90000 });
    const m = /<pre id="result">([\s\S]*?)<\/pre>/.exec(r.stdout || '');
    assert.ok(m, 'Chrome did not report: ' + (r.stderr || '').slice(0, 300));
    const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
    assert.ok(!out.error, out.error);
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

test('one comment, every relay answered: no Older messages button', opts, () => {
  const r = run({ count: 1 });
  assert.equal(r.comments, 1);
  assert.equal(r.older, false, 'Older messages is offered with nothing older to load');
});

test('a full page of comments: Older messages stays, there may be more', opts, () => {
  const r = run({ count: 60 });
  assert.equal(r.comments, 50);
  assert.equal(r.older, true, 'Older messages is gone though the relays returned a full page');
});

test('a relay that never answered: Older messages stays, its comments may be older', opts, () => {
  const r = run({ count: 1, silentRelay: 'wss://relay.damus.io' });
  assert.equal(r.comments, 1);
  assert.equal(r.older, true, 'a missing relay hid Older messages');
});
