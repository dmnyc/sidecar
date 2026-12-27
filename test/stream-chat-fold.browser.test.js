'use strict';

// A FOLDED MESSAGE AND MUTE, IN THE CHAT ITSELF. When the panel's spam check names a message
// (bridge().judge), the chat folds it in its place into a "Likely spam" band that opens on a
// tap: demoted, not hidden, and the conversation keeps its order. Each message offers Mute,
// which takes two taps, as in the bell, and calls the panel's writer for that author. A muted
// person's messages stay out, as they always have. The real chat script in Chrome, with a
// fake relay and a stub of the panel's side.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();

function page() {
  return `<!doctype html><html data-theme="speakeasy"><head><meta charset="utf-8">
<link rel="stylesheet" href="file://${ROOT}/styles.css"><link rel="stylesheet" href="file://${ROOT}/streams.css"></head>
<body style="width:360px;height:700px;margin:0">
<div id="stream-dock" style="height:40px"></div><div id="stream-info"></div>
<script>
window.__msgs = [];
window.WebSocket = class {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen && this.onopen({}); }, 0); }
  send(data) {
    const m = JSON.parse(data);
    if (m[0] !== 'REQ') return;
    setTimeout(() => {
      if ((m[2].kinds || []).includes(1311)) for (const e of window.__msgs) this._in(['EVENT', m[1], e]);
      this._in(['EOSE', m[1]]);
    }, 0);
  }
  close() { this.readyState = 3; this.onclose && this.onclose({ code: 1000 }); }
  _in(a) { this.onmessage && this.onmessage({ data: JSON.stringify(a) }); }
};
</script>
<script src="file://${ROOT}/i18n.js"></script><script src="file://${ROOT}/nostr-tools.js"></script>
<script>
const sk = () => NostrTools.generateSecretKey();
const keys = { spammer: sk(), friend: sk(), muted: sk() };
const msg = (who, content, ago) => NostrTools.finalizeEvent({ kind: 1311, created_at: Math.floor(Date.now() / 1000) - ago, tags: [['a', '30311:' + 'a'.repeat(64) + ':show']], content }, keys[who]);
window.__msgs.push(msg('friend', 'first, from a friend', 50), msg('spammer', 'join my channel now', 40), msg('muted', 'from someone muted', 30), msg('friend', 'last, from a friend', 20));
</script>
<script src="file://${ROOT}/emoji-data.js"></script><script src="file://${ROOT}/composer-core.js"></script>
<script src="file://${ROOT}/stream-core.js"></script><script src="file://${ROOT}/stream-chat.js"></script>
<script>
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const item = { key: '30311:' + 'a'.repeat(64) + ':show', relays: [], host: 'a'.repeat(64) };
  const spammer = NostrTools.getPublicKey(keys.spammer), mutedPk = NostrTools.getPublicKey(keys.muted);
  const core = window.SidecarCore.installComposer(new Proxy({}, { get: (_, k) => (k === 'nip05' ? undefined : () => {}) }));
  out.muteCalls = [];
  window.SidecarStreamChatAccount = {
    identity: () => ({ pubkey: 'b'.repeat(64), name: 'Dani' }), readable: () => true,
    prepare: async () => {}, muted: (e) => e.pubkey === mutedPk, cachedProfiles: () => new Map(),
    createMentionEditor: (o) => core.createMentionEditor(o),
    profile: () => {}, zap: () => {}, send: async (t) => t, showAccounts: () => {},
    // The check takes a moment, as the real one does while its model loads.
    judge: async (events) => { await new Promise((r) => setTimeout(r, 1000)); return events.filter((e) => e.pubkey === spammer).map((e) => e.id); },
    vouched: (pk) => pk !== spammer,
    // Signing and sending a mute list takes a moment; the chat does not wait for it.
    mute: async (pk, noteId, name) => { out.muteCalls.push(pk); out.muteArgs = [pk, noteId, name]; await new Promise((r) => setTimeout(r, 1500)); return true; },
  };
  const view = window.SidecarStreamChat.mount(null, () => item, () => true, () => {});
  const pane = () => document.getElementById('stream-chat-panel');
  const order = () => [...pane().querySelectorAll('.stream-chat-log > article, .stream-chat-log > .stream-chat-spam-row')].map((n) => n.classList.contains('stream-chat-spam-row') ? 'FOLD:' + n.textContent.trim() : n.querySelector('.stream-chat-body')?.textContent.trim());
  // The fold is a band across the whole list, ruled above and below, so it is not read as a
  // note on the message above; no name, no fill; its two words faint, in one color and one weight.
  const foldBand = () => {
    const r = pane().querySelector('.stream-chat-spam-row'), log = pane().querySelector('.stream-chat-log');
    if (!r) return null;
    const cs = getComputedStyle(r), a = getComputedStyle(r.firstElementChild), b = getComputedStyle(r.querySelector('.stream-chat-spam-show'));
    const rb = r.getBoundingClientRect(), lb = log.getBoundingClientRect();
    return { name: !!r.querySelector('.stream-chat-name'), top: cs.borderTopStyle, bottom: cs.borderBottomStyle,
      fullWidth: Math.abs(rb.left - lb.left) < 1 && Math.abs(rb.right - lb.right) < 1,
      plain: cs.backgroundColor === 'rgba(0, 0, 0, 0)', faint: Number(cs.opacity) < 0.7, sameColor: a.color === b.color, sameWeight: a.fontWeight === b.fontWeight };
  };
  view.sync(); view.open();
  // Before the check answers: the friend's messages are up, the stranger's is held back.
  for (let i = 0; i < 40 && !order().length; i++) await wait(25);
  out.early = order();
  for (let i = 0; i < 40 && !pane().querySelector('.stream-chat-spam-row'); i++) await wait(100);
  out.folded = order();
  out.foldBand = foldBand();
  out.debug = { msgs: pane().querySelectorAll('.stream-chat-message').length, text: pane().querySelector('.stream-chat-log').textContent.slice(0, 300) };
  if (!pane().querySelector('.stream-chat-spam-show')) throw new Error('no fold: ' + JSON.stringify(out));
  pane().querySelector('.stream-chat-spam-show').click();
  await wait(100);
  out.shown = order();
  // Mute the friend's first message's author: one tap arms, the second mutes.
  const mute = pane().querySelector('.stream-chat-message .stream-chat-mute');
  out.muteLabel = mute && mute.getAttribute('aria-label');
  mute.click(); await wait(50);
  out.afterOne = out.muteCalls.length;
  // "Tap again to mute" is shown beside the button, on the same line, not under the box.
  const armedRow = () => { const m = pane().querySelector('.stream-chat-message .stream-chat-mute'), a = m.closest('.stream-chat-message').querySelector('.stream-chat-mute-armed');
    if (!a || !a.getClientRects().length) return null;
    const ab = a.getBoundingClientRect(), mb = m.getBoundingClientRect();
    return { others: [...m.parentElement.querySelectorAll('.icon-btn')].filter((b) => b !== m && b.getClientRects().length).length, text: a.textContent, sameLine: Math.abs((ab.top + ab.bottom) / 2 - (mb.top + mb.bottom) / 2) < 4, before: ab.right <= mb.left + 1, shown: getComputedStyle(m.parentElement).opacity === '1' }; };
  out.armedRow = armedRow();
  out.formNotes = pane().querySelectorAll('.stream-chat-form .stream-chat-status:not(:empty)').length;
  pane().querySelector('.stream-chat-message .stream-chat-mute').click(); await wait(100);
  out.afterTwo = out.muteCalls.length;
  out.friendRightAway = order().filter((m) => /from a friend/.test(m || '')).length;
  await wait(1600);
  out.doneNote = [...pane().querySelectorAll('.stream-chat-status')].map((n) => n.textContent).join('');
  out.armedAfter = !!pane().querySelector('.stream-chat-message.mute-armed');
  const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify(out); document.body.append(pre);
})().catch((e) => { const pre = document.createElement('pre'); pre.id = 'result'; pre.textContent = JSON.stringify({ error: String(e && e.stack || e) }); document.body.append(pre); });
</script></body></html>`;
}

function measure() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-chat-fold-'));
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

test('a message the spam check names folds in its place, opens on a tap, and a muted person stays out', opts, () => {
  const r = measure();
  assert.deepEqual(r.early, ['first, from a friend', 'last, from a friend'], 'the stranger’s message was drawn before the check answered');
  assert.deepEqual(r.folded, ['first, from a friend', 'FOLD:Likely spamShow message', 'last, from a friend']);
  assert.deepEqual(r.foldBand, { name: false, top: 'dotted', bottom: 'dotted', fullWidth: true, plain: true, faint: true, sameColor: true, sameWeight: true }, 'the fold is not a quiet ruled band across the list');
  assert.deepEqual(r.shown, ['first, from a friend', 'join my channel now', 'last, from a friend']);
});

test('Mute takes two taps and mutes the message’s author', opts, () => {
  const r = measure();
  assert.match(r.muteLabel || '', /^Mute /);
  assert.equal(r.afterOne, 0, 'one tap muted');
  assert.deepEqual(r.armedRow, { others: 0, text: 'Tap again to mute', sameLine: true, before: true, shown: true }, 'Tap again to mute is not beside the button');
  assert.equal(r.formNotes, 0, 'the first tap put a note under the message box');
  assert.equal(r.armedAfter, false, 'the row still asks for a second tap after muting');
  assert.equal(r.afterTwo, 1, 'the second tap did not mute');
  // The panel says "Muted" and asks why, with the message the mute was made over; the chat
  // does not say it a second time.
  assert.equal(r.doneNote, '', 'the chat repeated the panel’s Muted line');
  assert.match(String(r.muteArgs && r.muteArgs[1]), /^[0-9a-f]{64}$/, 'the message was not sent with the mute');
  assert.ok(r.muteArgs && r.muteArgs[2], 'the name was not sent with the mute');
  assert.equal(r.friendRightAway, 0, 'the muted person’s messages stayed until the mute list was sent');
});
