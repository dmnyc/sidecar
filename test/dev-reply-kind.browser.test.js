'use strict';

// The demo event kind selector on a reply, in the real extension: a dev build only. A post is
// pasted into a note, Reply instead answers it, and the selector sends the reply as the kind it
// would not have taken: a comment (1111) on a note, and a note (1) on an article. It says so
// beside the post, and with the switch off the selector is not there.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), { filename: 'nostr-tools.js' });
const nip19 = globalThis.NostrTools.nip19;
const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 100000 };

async function pasteAndAnswer(x, ref) {
  await x.evaluate(`document.getElementById('compose-fab').click()`);
  await sleep(400);
  await x.evaluate(`[...document.querySelectorAll('button, [role="menuitem"]')].find((b) => b.textContent.trim() === 'Compose a note').click()`);
  await x.waitFor(`!!document.querySelector('#modal .compose-editor')`, 15000);
  await x.evaluate(`(() => {
    const ed = document.querySelector('#modal .compose-editor'); ed.focus();
    document.execCommand('selectAll'); document.execCommand('delete');
    const data = new DataTransfer(); data.setData('text/plain', ${JSON.stringify(ref)});
    ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  await x.waitFor(`!!document.querySelector('#modal .quote-block .mode-switch-btn')`, 15000);
  await x.evaluate(`document.querySelector('#modal .mode-switch-btn').click()`);
  await x.waitFor(`!!document.querySelector('#modal .reply-target:not(.quote-block) .reply-target-kind')`, 15000);
}
const kindLabel = (x) => x.evaluate(`document.querySelector('#modal .reply-target-kind').textContent`);

async function sendAs(x, kind, text) {
  await x.evaluate(`(() => {
    const sel = document.getElementById('compose-dev-kind');
    sel.value = '${kind}'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#modal .compose-editor').focus();
    document.execCommand('insertText', false, ${JSON.stringify(text)});
  })()`);
  await sleep(300);
  assert.equal(await kindLabel(x), 'kind ' + kind, 'the reply does not say it goes out as the chosen kind');
  await x.evaluate(`[...document.querySelectorAll('#modal button.primary')].find((b) => b.textContent === 'Reply').click()`);
  let sent = null;
  for (let i = 0; i < 40 && !sent; i++) { sent = x.relay.events.find((e) => e.pubkey === x.me && e.content === text); if (!sent) await sleep(250); }
  assert.ok(sent, 'nothing reached the relay');
  assert.equal(sent.kind, kind);
  return sent;
}

test('a reply to a pasted post goes out as the kind chosen in the selector', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { devComposerKinds: true, noteCountdown: false } });
    const now = Math.floor(Date.now() / 1000);
    const article = x.put({ kind: 30023, created_at: now - 3600, tags: [['d', 'essay'], ['title', 'An essay']], content: 'Long form.' }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 3600, tags: [], content: 'A plain note' }, 'bea');
    await x.reload();

    await pasteAndAnswer(x, nip19.noteEncode(note.id));
    assert.equal(await kindLabel(x), 'kind 1');
    const comment = await sendAs(x, 1111, 'A comment on the note');
    const tag = (name) => (comment.tags.find((tg) => tg[0] === name) || [])[1];
    assert.deepEqual([tag('E'), tag('K'), tag('e'), tag('k')], [note.id, '1', note.id, '1']);

    await sleep(1500);
    await x.evaluate(`(() => { const b = document.querySelector('#modal .modal-x'); if (b) b.click(); })()`);
    await sleep(800);
    await pasteAndAnswer(x, nip19.naddrEncode({ kind: 30023, pubkey: x.bea, identifier: 'essay', relays: [] }));
    assert.equal(await kindLabel(x), 'kind 1111');
    const reply = await sendAs(x, 1, 'A note on the essay');
    assert.ok(reply.tags.some((tg) => tg[0] === 'e' && tg[1] === article.id), 'the reply is not threaded to the article');

    // The switch off: a reply takes its own kind, and there is nothing to choose.
    await sleep(1500);
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { devComposerKinds: false } });
    await x.reload();
    await pasteAndAnswer(x, nip19.noteEncode(note.id));
    assert.equal(await x.evaluate(`!!document.getElementById('compose-dev-kind')`), false);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
