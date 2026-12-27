'use strict';

// The panel chat's box to write in was a fixed two lines, 64px, empty or not, taller than the
// watch tab's. This builds the real chat (stream-chat.js, the real composer-core.js editor and
// the real styles) in a real Chrome at the panel's width and measures it: one line at rest,
// growing to three as lines are written, then scrolling, with Send as tall as the box.
//
// Needs a Chrome or Chromium binary (CHROME_PATH, or one of the usual places); without one
// it skips, like the other browser tests.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = process.env.STREAM_CHAT_BOX_ROOT || path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome(); // never the Chrome you browse with: see helpers/chrome-path.js

function page() {
  return `<!doctype html><html data-theme="speakeasy"><head><meta charset="utf-8">
<link rel="stylesheet" href="file://${ROOT}/styles.css"><link rel="stylesheet" href="file://${ROOT}/streams.css"></head>
<body style="width:360px;height:700px;margin:0">
<div id="stream-dock" style="height:40px"></div><div id="stream-info"></div>
<script src="file://${ROOT}/i18n.js"></script><script src="file://${ROOT}/nostr-tools.js"></script>
<script src="file://${ROOT}/emoji-data.js"></script><script src="file://${ROOT}/composer-core.js"></script>
<script src="file://${ROOT}/stream-core.js"></script><script src="file://${ROOT}/stream-chat.js"></script>
<script>
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const author = 'a'.repeat(64);
  const core = window.SidecarCore.installComposer(new Proxy({}, { get: (_, k) => (k === 'nip05' ? undefined : () => {}) }));
  window.SidecarStreamChatAccount = {
    identity: () => ({ pubkey: 'b'.repeat(64), name: 'Dani' }),
    prepare: async () => {}, muted: () => false, cachedProfiles: () => new Map(),
    createMentionEditor: (o) => core.createMentionEditor(o),
    send: async (t) => t,
  };
  const item = { key: '30311:' + author + ':show', relays: [], host: author };
  const view = window.SidecarStreamChat.mount(null, () => item, () => true, () => {});
  const pane = () => document.getElementById('stream-chat-panel');
  view.open();
  await wait(50);
  const editor = pane().querySelector('.compose-editor');
  const send = pane().querySelector('.stream-chat-form > .primary');
  const size = () => { const e = editor.getBoundingClientRect(), s = send.getBoundingClientRect(); return { box: Math.round(e.height), send: Math.round(s.height), sendTop: Math.round(s.top - e.top), scrolls: editor.scrollHeight > editor.clientHeight + 1 }; };
  out.empty = size();
  editor.focus();
  const lines = (n) => { editor.replaceChildren(); for (let i = 0; i < n; i++) { const d = document.createElement('div'); d.textContent = 'line ' + (i + 1); editor.append(d); } editor.dispatchEvent(new Event('input', { bubbles: true })); };
  lines(2); await wait(50); out.two = size();
  lines(3); await wait(50); out.three = size();
  lines(8); await wait(50); out.eight = size();
  lines(0); await wait(50); out.cleared = size();
  const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify(out); document.body.append(pre);
})().catch((e) => { const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify({ error: String(e && e.stack || e) }); document.body.append(pre); });
</script></body></html>`;
}

function measure() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-chat-box-'));
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file, page());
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

test('THE PANEL CHAT BOX IS ONE LINE AT REST AND GROWS TO THREE, SEND MATCHING IT', opts, () => {
  const r = measure();
  assert.ok(r.empty.box >= 38 && r.empty.box <= 42, `one line at rest, not two (${r.empty.box}px)`);
  assert.ok(r.two.box > r.empty.box, `it grows as a second line is written (${r.two.box}px)`);
  assert.ok(r.three.box > r.two.box && r.three.box <= 82, `three lines show in full (${r.three.box}px)`);
  assert.equal(r.eight.box, r.three.box, 'past three lines it stops growing');
  assert.equal(r.eight.scrolls, true, 'and scrolls instead');
  assert.equal(r.cleared.box, r.empty.box, 'emptied, it is one line again');
  for (const k of ['empty', 'two', 'three', 'eight']) {
    assert.ok(Math.abs(r[k].send - r[k].box) <= 1 && Math.abs(r[k].sendTop) <= 1, `${k}: Send is as tall as the box beside it (${r[k].send} vs ${r[k].box})`);
  }
});
