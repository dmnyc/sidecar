'use strict';

// A mention pill that starts a line, in the real extension, with real key presses: the caret
// can stand in front of it, and Backspace there or Delete at the end of the line above joins
// the two lines and keeps the pill. Before the fix Chrome had no caret position in front of
// the pill: Backspace took a letter of the line above, Delete took the line break and the
// pill with it, and the left arrow jumped over both.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 90000 };

// The editor as a saved draft comes back into it: a line, a break, a pill, its space.
const BUILD = `(() => {
  const ed = document.querySelector('.compose-editor');
  ed.innerHTML = '';
  ed.append(document.createTextNode('If your media uploads hit'), document.createElement('br'));
  const pill = document.createElement('span');
  pill.className = 'mention-pill'; pill.contentEditable = 'false';
  pill.dataset.bech32 = 'nostr:npub1example'; pill.textContent = '@nostr.build';
  ed.append(pill, document.createTextNode('\\u00a0'));
  ed.focus();
  ed.dispatchEvent(new Event('input', { bubbles: true }));
})()`;
// What a person sees: the anchor is invisible, so it is left out.
const SHOWN = `document.querySelector('.compose-editor').innerHTML.replace(/\\u200B/g, '').replace(/<span[^>]*>/g, '<pill>').replace(/<\\/span>/g, '</pill>')`;
const caret = (tab, expr) => tab.evaluate(`(() => { const ed = document.querySelector('.compose-editor'); const r = document.createRange(); ${expr}; r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
const JOINED = 'If your media uploads hit<pill>@nostr.build</pill>&nbsp;';

async function openCompose(x) {
  const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
  for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
  await sleep(500);
  return tab;
}

test('a pill that starts a line can be joined to the line above, and is kept', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await openCompose(x);

    // The left arrow from after the pill stops in front of it, on its line.
    await tab.evaluate(BUILD);
    await caret(tab, `r.setStart(ed.lastChild, 0)`);
    await tab.press('ArrowLeft');
    await sleep(100);
    assert.equal(await tab.evaluate(`(() => { const r = getSelection().getRangeAt(0); const ed = document.querySelector('.compose-editor'); return r.startContainer.previousSibling === ed.querySelector('br') || r.startContainer === ed.querySelector('br').nextSibling; })()`), true,
      'the caret could not stand in front of the pill');
    // Backspace there joins the lines.
    await tab.press('Backspace');
    await sleep(150);
    assert.equal(await tab.evaluate(SHOWN), JOINED, 'Backspace in front of the pill');

    // Delete at the end of the line above does the same, and keeps the pill.
    await tab.evaluate(BUILD);
    await caret(tab, `r.setStart(ed.firstChild, ed.firstChild.length)`);
    await tab.press('Delete');
    await sleep(150);
    assert.equal(await tab.evaluate(SHOWN), JOINED, 'Delete at the end of the line above');

    // Typing in front of the pill writes there, and the anchor never reaches the saved text.
    await tab.evaluate(BUILD);
    await caret(tab, `r.setStart(ed.childNodes[2], ed.childNodes[2].length)`);
    await tab.evaluate(`document.execCommand('insertText', false, 'Hi ')`);
    await sleep(700);
    assert.equal(await tab.evaluate(SHOWN), 'If your media uploads hit<br>Hi <pill>@nostr.build</pill>&nbsp;');
    const saved = await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' }).catch(() => null);
    assert.ok(!JSON.stringify(saved || {}).includes('\\u200b') && !JSON.stringify(saved || {}).includes('\u200B'), 'the anchor was saved with the draft');

    // Forward Delete on the line above a pill-starting line must pull the pill up across EVERY
    // line-break encoding browsers produce: literal \n (Shift+Enter / paste), <div> blocks,
    // bare pills after a <div>, empty text / style-span wrappers, and Backspace symmetrically.
    const SHAPES = [
      ['literal newline in same text node', `ed.append(T('above\\n'), P(), T('\\u00a0word')); set(ed.firstChild, 5)`, 'above^[@derekross] word'],
      ['separate literal newline text node', `ed.append(T('above'), T('\\n'), P(), T('\\u00a0word')); set(ed.firstChild, 5)`, 'above^[@derekross] word'],
      ['blank line via literal newline', `ed.append(T('\\n'), P(), T('\\u00a0word')); set(ed.firstChild, 0)`, '^[@derekross] word'],
      ['blank line above pill via double newline', `ed.append(T('above\\n\\n'), P(), T('\\u00a0word')); set(ed.firstChild, 6)`, 'above\n^[@derekross] word'],
      ['bare text above <div>pill</div>', `ed.append(T('above'), D(P(), T('\\u00a0word'))); set(ed.firstChild, 5)`, 'above^[@derekross] word'],
      ['<div>above</div> above bare pill', `ed.append(D(T('above')), P(), T('\\u00a0word')); set(ed.firstChild.firstChild, 5)`, 'above^[@derekross] word'],
      ['<div>above</div> above anchored bare pill', `ed.append(D(T('above')), T('\\u200B'), P(), T('\\u00a0word')); set(ed.firstChild.firstChild, 5)`, 'above^[@derekross] word'],
      ['blank <div><br></div> above bare pill', `ed.append(D(BR()), P(), T('\\u00a0word')); set(ed.firstChild, 0)`, '^[@derekross] word'],
      ['blank <br> above <div>pill</div>', `ed.append(BR(), D(T('\\u200B'), P(), T('\\u00a0word'))); set(ed, 0)`, '^[@derekross] word'],
      ['Chrome merge-span anchor before pill', `const s=document.createElement('span'); s.style.backgroundColor='rgba(0,0,0,0)'; s.textContent='\\u200B'; ed.append(T('above'), D(s, P(), T('\\u00a0word'))); set(ed.firstChild, 5)`, 'above^[@derekross] word'],
      ['<br> followed by empty text node and pill', `ed.append(T('above'), BR(), T(''), P(), T('\\u00a0word')); set(ed.firstChild, 5)`, 'above^[@derekross] word'],
      ['Backspace at start of pill line after literal newline', `ed.append(T('above\\n'), T('\\u200B'), P(), T('\\u00a0word')); set(ed.childNodes[1], 1)`, 'above^[@derekross] word', { key: 'Backspace' }],
      ['Backspace at start of bare pill line after <div>', `ed.append(D(T('above')), T('\\u200B'), P(), T('\\u00a0word')); set(ed.childNodes[1], 1)`, 'above^[@derekross] word', { key: 'Backspace' }],
      ['Backspace at start of <div> pill line after bare text', `ed.append(T('above'), D(T('\\u200B'), P(), T('\\u00a0word'))); set(ed.childNodes[1].firstChild, 1)`, 'above^[@derekross] word', { key: 'Backspace' }],
    ];
    for (const [label, setup, want, keyOpts] of SHAPES) {
      await tab.evaluate(`(() => {
        const ed = document.querySelector('.compose-editor');
        ed.innerHTML = '';
        const T = (s) => document.createTextNode(s);
        const BR = () => document.createElement('br');
        const D = (...c) => { const d = document.createElement('div'); d.append(...c); return d; };
        const P = () => { const p = document.createElement('span'); p.className='mention-pill'; p.contentEditable='false'; p.dataset.bech32='nostr:npub1example'; p.textContent='@derekross'; return p; };
        const set = (n, o) => { const r = document.createRange(); r.setStart(n, o); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); };
        ed.focus();
        ${setup};
      })()`);
      await sleep(50);
      await tab.press(keyOpts ? keyOpts.key : 'Delete', keyOpts || {});
      await sleep(80);
      await tab.type('^');
      await sleep(60);
      const got = await tab.evaluate(`(() => {
        const ed = document.querySelector('.compose-editor');
        return {
          hasPill: !!ed.querySelector('.mention-pill'),
          shown: ed.innerHTML
            .replace(/\\u200B/g, '')
            .replace(/<span[^>]*data-bech32[^>]*>([^<]*)<\\/span>/g, '[$1]')
            .replace(/<span[^>]*>([^<]*)<\\/span>/g, '$1')
            .replace(/&nbsp;/g, ' ')
            .replace(/<\\/?div>/g, ''),
          ser: SidecarCore.serializeEditor(ed),
        };
      })()`);
      assert.equal(got.hasPill, true, `${label}: pill must survive (got ${got.shown})`);
      assert.equal(got.shown, want, `${label}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got.shown)}`);
      assert.ok(!got.ser.includes('\u200B'), `${label}: serializer never leaks anchor`);
      assert.ok(got.ser.includes('nostr:npub1example'), `${label}: serializer keeps mention bech32`);
    }

    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
