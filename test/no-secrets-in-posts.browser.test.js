'use strict';

// A PRIVATE KEY OR A WALLET CONNECTION NEVER GETS INTO A POST. Pasted or dropped into either
// composer it is refused and named; typed, or already in a draft, the post is not signed. The
// fields made for them still take them, and ordinary text about them is ordinary text.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };
const HEX = 'ab'.repeat(32);
const WALLET = `nostr+walletconnect://${HEX}?relay=wss%3A%2F%2Frelay.example&secret=${'cd'.repeat(32)}`;
const SIGNER = `bunker://${HEX}?relay=wss%3A%2F%2Frelay.example&secret=abc`;
const NSEC = 'nsec1' + 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'.repeat(2).slice(0, 58);
const PROSE = 'A nostr+walletconnect:// link or an nsec1… is a secret.';

const WHERE = {
  panel: { page: 'sidepanel', ED: '#modal .compose-editor', view: { width: 360, height: 820, scale: 1 } },
  tab: { page: 'compose', ED: '.compose-editor', view: { width: 1280, height: 800, scale: 1 } },
};

for (const where of ['panel', 'tab']) {
  test(where + ': a key or a wallet connection is refused on paste and drop, and never signed', opts, async (t) => {
    let x;
    try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.reload();
      const { page, ED, view } = WHERE[where];
      const tab = await x.openPage(`chrome-extension://${x.extId}/${page}.html`);
      await tab.viewport(view);
      if (where === 'panel') {
        for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.getElementById('compose-fab')`)); i++) await sleep(250);
        await sleep(1200);
        await tab.evaluate(`document.getElementById('compose-fab').click()`); await sleep(500);
        await tab.evaluate(`document.getElementById('compose-note-btn').click()`);
      }
      for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
      await sleep(900);
      const clear = () => tab.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.innerHTML = ''; ed.focus(); ed.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('toasts').textContent = ''; })()`);
      const paste = async (text) => {
        await tab.evaluate(`(async () => { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([${JSON.stringify(text)}], { type: 'text/plain' }) })]); })()`);
        await tab.press('v', { meta: true, commands: ['paste'] });
        await sleep(250);
      };
      const state = () => tab.evaluate(`({ text: SidecarCore.serializeEditor(document.querySelector('${ED}')).trim(), toast: document.getElementById('toasts').textContent })`);

      for (const [text, word] of [[WALLET, 'wallet connection'], ['Here it is: ' + WALLET + ' thanks', 'wallet connection'], [NSEC, 'secret key'], [NSEC.slice(0, 40), 'secret key'], [SIGNER, 'remote signer']]) {
        await clear();
        await paste(text);
        const s = await state();
        assert.equal(s.text, '', 'it went in');
        assert.ok(s.toast.includes(word), 'nothing says why: ' + s.toast);
      }
      assert.equal(await tab.evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);

      await clear();
      await tab.evaluate(`(() => { const d = new DataTransfer(); d.setData('text/plain', ${JSON.stringify(WALLET)});
        document.querySelector('${ED}').dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); })()`);
      await sleep(250);
      let s = await state();
      assert.deepEqual([s.text, s.toast.includes('wallet connection')], ['', true], 'dropped');

      await clear();
      await paste(PROSE);
      s = await state();
      assert.deepEqual([s.text, s.toast], [PROSE, ''], 'writing about one is fine');

      // Typed, it reaches the worker, which will not sign it.
      if (where === 'tab') {
        await clear();
        await tab.type('My wallet ' + WALLET); await sleep(300);
        await tab.evaluate(`chrome.runtime.sendMessage({ type: 'SIDECAR_SET_SETTINGS', settings: { noteCountdown: false } })`);
        await tab.evaluate(`document.getElementById('compose-post').click()`);
        for (let i = 0; i < 40 && !(await state()).toast.includes('Not posted'); i++) await sleep(250);
        s = await state();
        assert.ok(s.toast.includes('Not posted'), 'posted, or refused without saying so: ' + JSON.stringify(s));
        assert.ok(s.text.includes('My wallet'), 'the words were lost');
      }
    } finally { x.close(); }
  });
}

test('the fields made for a key and for a wallet connection take their own, and not the other', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await sleep(2000);
    // The guard goes by the class each real field has (importAccountModal, the connect sheet).
    const refused = (cls, text) => tab.evaluate(`(() => {
      const el = document.createElement('input'); el.className = ${JSON.stringify(cls)}; document.body.append(el);
      const d = new DataTransfer(); d.setData('text/plain', ${JSON.stringify(text)});
      const e = new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true });
      el.dispatchEvent(e); el.remove(); return e.defaultPrevented;
    })()`);
    assert.deepEqual([await refused('nsec-field', NSEC), await refused('nwc-input', WALLET)], [false, false]);
    assert.deepEqual([await refused('nsec-field', WALLET), await refused('nwc-input', NSEC), await refused('', WALLET)], [true, true, true]);
  } finally { x.close(); }
});

test('the worker signs nothing Sidecar wrote that holds one, in the text or a tag', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await sleep(1500);
    const sign = (event) => tab.evaluate(`(async () => {
      const ask = (m) => new Promise((r) => chrome.runtime.sendMessage(m, r));
      const who = (await ask({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
      const r = await ask({ type: 'SIDECAR_OWNER_SIGN', expectedPubkey: who, event: { created_at: 1, tags: [], content: '', ...${JSON.stringify(event)} } });
      return [!!(r.ok && r.result.sig), r.errorKey || ''];
    })()`);
    const no = [false, 'secret-in-event'];
    assert.deepEqual(await sign({ kind: 1, content: 'hello\n' + WALLET }), no);
    assert.deepEqual(await sign({ kind: 1, content: 'hello\n' + NSEC }), no);
    assert.deepEqual(await sign({ kind: 1, content: SIGNER }), no);
    assert.deepEqual(await sign({ kind: 1068, content: 'Which?', tags: [['option', 'a', NSEC]] }), no);
    assert.deepEqual(await sign({ kind: 1, content: PROSE }), [true, '']);
    assert.deepEqual(await sign({ kind: 1, content: 'butter sugar salt egg onion pepper cheese rice olive cream corn lemon' }), [true, ''], 'a list of plain words');
  } finally { x.close(); }
});
