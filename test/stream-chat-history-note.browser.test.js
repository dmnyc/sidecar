'use strict';

// A NOTE IN A STREAM'S CHAT GOES AFTER THE LAST MESSAGE, NOT UNDER THE BOX. "Some chat
// relays are unavailable. Retrying…", "No earlier messages found." and the rest were shown at
// the foot of the form, so the form grew: the message box and Send jumped up while you typed,
// and back down when the note went seven seconds later. Now they sit at the end of the
// message list, and the form keeps its height. The real chat script in Chrome, with a fake
// relay that has no messages, so the chat says "No earlier messages found.", and a send that
// fails, so it says "Could not send.".

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();

function page(theme) {
  return `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8">
<link rel="stylesheet" href="file://${ROOT}/styles.css"><link rel="stylesheet" href="file://${ROOT}/streams.css">
${theme === 'speakeasy' ? '' : `<link rel="stylesheet" href="file://${ROOT}/themes/${theme}.css">`}</head>
<body style="width:360px;height:700px;margin:0">
<div id="stream-dock" style="height:40px"></div><div id="stream-info"></div>
<script>
window.WebSocket = class {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen && this.onopen({}); }, 0); }
  send(data) { const m = JSON.parse(data); if (m[0] === 'REQ') setTimeout(() => this._in(['EOSE', m[1]]), 0); }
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
  const item = { key: '30311:' + host + ':show', relays: [], host };
  const core = window.SidecarCore.installComposer(new Proxy({}, { get: (_, k) => (k === 'nip05' ? undefined : () => {}) }));
  window.SidecarStreamChatAccount = {
    identity: () => ({ pubkey: 'b'.repeat(64), name: 'Dani' }), readable: () => true,
    prepare: async () => {}, muted: () => false, cachedProfiles: () => new Map(),
    createMentionEditor: (o) => core.createMentionEditor(o),
    profile: () => {}, zap: () => {}, send: async (t) => t, showAccounts: () => {},
  };
  const view = window.SidecarStreamChat.mount(null, () => item, () => true, () => {});
  const pane = () => document.getElementById('stream-chat-panel');
  const form = () => pane().querySelector('.stream-chat-form');
  view.sync();
  view.open();
  await wait(50);
  out.formBefore = form().getBoundingClientRect().height;
  // The first page comes back empty.
  for (let i = 0; i < 40 && !/No earlier messages/.test(pane().textContent); i++) await wait(100);
  const note = [...pane().querySelectorAll('.stream-chat-status')].find((n) => /No earlier messages/.test(n.textContent));
  out.noteFound = !!note;
  out.inLog = !!note && note.parentElement === pane().querySelector('.stream-chat-log');
  out.lastInLog = !!note && note === pane().querySelector('.stream-chat-log').lastElementChild;
  out.inForm = !!note && !!note.closest('.stream-chat-form');
  out.formDuring = form().getBoundingClientRect().height;
  out.noteHeight = note ? note.getBoundingClientRect().height : 0;
  // A note about sending goes there too: none is left under the box.
  out.formStatus = form().querySelectorAll('.stream-chat-status').length;
  form().requestSubmit();
  for (let i = 0; i < 40 && !/Could not send/.test(pane().querySelector('.stream-chat-log').textContent); i++) await wait(50);
  const sent = pane().querySelector('.stream-chat-log > .stream-chat-status');
  out.sendNote = sent ? sent.textContent : null;
  out.sendLast = !!sent && sent === pane().querySelector('.stream-chat-log').lastElementChild;
  out.formAfterSend = form().getBoundingClientRect().height;
  const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify(out); document.body.append(pre);
})().catch((e) => { const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify({ error: String(e && e.stack || e) }); document.body.append(pre); });
</script></body></html>`;
}

function measure(theme) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-chat-note-'));
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file, page(theme));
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

for (const theme of ['speakeasy', 'turnstile', 'ben-day']) {
  test(`${theme}: a note sits after the last message, and the message box does not move`, opts, () => {
    const r = measure(theme);
    assert.equal(r.noteFound, true, 'the chat never said there were no earlier messages');
    assert.equal(r.inForm, false, 'the note is under the message box');
    assert.equal(r.inLog, true, 'the note is not in the message list');
    assert.equal(r.lastInLog, true, 'the note is not after the last message');
    assert.ok(r.noteHeight > 0, 'the note is not shown');
    assert.equal(r.formDuring, r.formBefore, 'the form changed height while the note was up');
    assert.equal(r.formStatus, 0, 'there is still a note strip under the message box');
    assert.match(r.sendNote || '', /^Could not send/, 'a note about sending is not in the message list');
    assert.equal(r.sendLast, true, 'the note about sending is not after the last message');
    assert.equal(r.formAfterSend, r.formBefore, 'the form changed height with a note about sending');
  });
}
