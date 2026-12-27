'use strict';

// A STREAM'S CHAT DOES NOT CONNECT TO A PRIVATE ADDRESS THE STREAM NAMES. A stream event lists
// the relays its chat lives on, and the streamer writes that list: it can name an address on
// the viewer's own network. The chat's pool asks the panel's check (self.SidecarAllowRelay)
// before it connects, and skips what the check refuses; without a panel, as before, it asks
// nothing and connects everywhere. The real chat script and the real nostr-tools pool in
// Chrome, with a fake WebSocket that records where it was sent.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();

function page(withCheck) {
  return `<!doctype html><html data-theme="speakeasy"><head><meta charset="utf-8">
<link rel="stylesheet" href="file://${ROOT}/styles.css"><link rel="stylesheet" href="file://${ROOT}/streams.css"></head>
<body style="width:360px;height:700px;margin:0">
<div id="stream-dock" style="height:40px"></div><div id="stream-info"></div>
<script>
window.__opened = [];
window.WebSocket = class {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) { window.__opened.push(url); this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen && this.onopen({}); }, 0); }
  send(data) { const m = JSON.parse(data); if (m[0] === 'REQ') setTimeout(() => this._in(['EOSE', m[1]]), 0); }
  close() { this.readyState = 3; this.onclose && this.onclose({ code: 1000 }); }
  _in(a) { this.onmessage && this.onmessage({ data: JSON.stringify(a) }); }
};
</script>
<script src="file://${ROOT}/i18n.js"></script><script src="file://${ROOT}/nostr-tools.js"></script>
<script src="file://${ROOT}/relay-policy.js"></script>
<script src="file://${ROOT}/emoji-data.js"></script><script src="file://${ROOT}/composer-core.js"></script>
<script src="file://${ROOT}/stream-core.js"></script><script src="file://${ROOT}/stream-chat.js"></script>
<script>
${withCheck ? "globalThis.SidecarAllowRelay = (url) => !self.SidecarRelayPolicy.isPrivateAddress(url);" : ''}
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const item = { key: '30311:' + 'a'.repeat(64) + ':show', relays: ['ws://192.168.1.5:7777', 'wss://chat.example.com'], host: 'a'.repeat(64) };
  const core = window.SidecarCore.installComposer(new Proxy({}, { get: (_, k) => (k === 'nip05' ? undefined : () => {}) }));
  window.SidecarStreamChatAccount = {
    identity: () => null, readable: () => true, prepare: async () => {}, muted: () => false, cachedProfiles: () => new Map(),
    createMentionEditor: (o) => core.createMentionEditor(o), profile: () => {}, zap: () => {}, send: async (t) => t, showAccounts: () => {},
  };
  const view = window.SidecarStreamChat.mount(null, () => item, () => true, () => {});
  view.sync(); view.open();
  await wait(1500);
  const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify({ opened: [...new Set(window.__opened)] }); document.body.append(pre);
})().catch((e) => { const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify({ error: String(e && e.stack || e) }); document.body.append(pre); });
</script></body></html>`;
}

function measure(withCheck) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-chat-private-'));
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file, page(withCheck));
  try {
    const r = spawnSync(CHROME, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--allow-file-access-from-files',
      `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=15000', '--window-size=420,900',
      '--dump-dom', `file://${file}`,
    ], { encoding: 'utf8', timeout: 60000 });
    const m = /<pre id="result">([\s\S]*?)<\/pre>/.exec(r.stdout || '');
    assert.ok(m, 'Chrome did not report: ' + (r.stderr || '').slice(0, 300));
    const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
    assert.ok(!out.error, out.error);
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 90000 };

test('with the panel’s check, the chat skips the private address the stream names and reads the rest', opts, () => {
  const { opened } = measure(true);
  assert.ok(!opened.some((u) => u.includes('192.168.1.5')), 'connected to a private address: ' + JSON.stringify(opened));
  assert.ok(opened.some((u) => u.includes('chat.example.com')), 'did not read the stream’s public relay: ' + JSON.stringify(opened));
});

test('with no panel to ask, the chat connects as it always did', opts, () => {
  const { opened } = measure(false);
  assert.ok(opened.some((u) => u.includes('192.168.1.5')));
});
