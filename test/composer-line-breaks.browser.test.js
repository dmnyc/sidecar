'use strict';

// WHAT IS PUBLISHED HAS THE LINES THE EDITOR SHOWS. A reply written as two lines with a blank
// line between them went out with the blank line gone. Chrome had left the last line as bare
// text after the blocks above it (`<div>Cheers</div><div><br></div>My clankers`), which it
// draws on a line of its own, and serializeEditor read it as more of the block before it.
// An empty block inside another (`<div><div><br></div></div>`), which the panel's editor makes,
// was read as one line more than it shows. A fuzz of real key presses found both: it compared
// the lines serializeEditor writes with the lines the editor draws.
//
// Each case is checked against the editor itself: its drawn height in lines must equal the
// number of lines serializeEditor writes, so the expectation is what a person sees.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };

// [name, editor HTML as Chrome left it, the text it must publish]
const SHAPES = [
  ['a line typed after the blocks above it', '<div>Cheers 🍻🫂</div><div><br></div>My clankers', 'Cheers 🍻🫂\n\nMy clankers'],
  ['bare text after one block', '<div>one</div>two', 'one\ntwo'],
  ['a break after a block', '<div>one</div><br>two', 'one\n\ntwo'],
  ['an empty block inside a block', 'one<div><div><br></div></div>', 'one\n'],
  ['text, then blocks (unchanged)', 'one<div><br></div><div>two</div>', 'one\n\ntwo'],
  ['breaks only (unchanged)', 'one<br><br>two', 'one\n\ntwo'],
  ['a zero-height empty block between lines', 'Top<div></div><div>Bot</div>', 'Top\nBot'],
  ['a zero-height empty block at the end', 'Top<div></div>', 'Top'],
  ['a text node ending in newline before a block', 'Top\n<div>Bot</div>', 'Top\nBot'],
  ['a text node ending in newline before a blank line and block', 'Top\n<div><br></div><div>Bot</div>', 'Top\n\nBot'],
  ['a trailing break followed by an empty inline wrapper', '<div>Hello<br><span></span></div><div>World</div>', 'Hello\nWorld'],
  ['a break inside an inline wrapper before text', 'one<span><br></span>two', 'one\ntwo'],
  ['a newline that ends a block\u2019s text', '<div>one\n</div><div><br></div><div>two</div>', 'one\n\ntwo'],
  ['a block holding only a newline', '<div>one</div><div>\n</div><div>two</div>', 'one\n\ntwo'],
  ['a newline that ends an inline wrapper in a block', '<div><span>one\n</span></div><div>two</div>', 'one\ntwo'],
  ['a separator beside a newline', 'one\u2028\n\ntwo', 'one\n\ntwo'],
];

// Text pasted from another app, with the invisible separators (U+2028, U+2029) some of them copy
// beside a newline: [name, clipboard, the text it must publish and preview].
const NPUB = 'nostr:npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6';
const PASTES = [
  ['separator, then a blank line', 'one\u2028\n\ntwo', 'one\n\ntwo'],
  ['separator alone on the blank line', 'one\n\u2028\ntwo', 'one\n\ntwo'],
  ['separator after the newline', 'one\n\u2029two', 'one\ntwo'],
  ['separator in place of a newline', 'one\u2028two', 'one\ntwo'],
  ['two paragraphs, separators only', 'one\u2029\u2029two', 'one\n\ntwo'],
  ['Windows line ends with separators', 'one\u2028\r\n\r\ntwo', 'one\n\ntwo'],
  ['with a mention', `Thanks ${NPUB}\u2028\n\ntwo`, `Thanks ${NPUB}\n\ntwo`],
  ['with a mention, plain blank lines', `one\n\n${NPUB}\n\ntwo`, `one\n\n${NPUB}\n\ntwo`],
];

// Key presses that leave a line as bare text after a block, as the reply was written:
// the second line first, then the first line typed above it.
const KEYS = [['type', 'My clankers'], ['key', 'ArrowLeft', { meta: true, commands: ['moveToBeginningOfLine'] }],
  ['key', 'Enter'], ['key', 'Enter'], ['key', 'ArrowUp'], ['key', 'ArrowUp'], ['type', 'Cheers 🍻🫂']];

const measure = (ED) => `(() => {
  const ed = document.querySelector('${ED}'); const cs = getComputedStyle(ed);
  ed.style.minHeight = '0'; ed.style.height = 'auto'; ed.style.maxHeight = 'none';
  const h = ed.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  ed.style.minHeight = ''; ed.style.height = ''; ed.style.maxHeight = '';
  return { text: SidecarCore.serializeEditor(ed), drawn: Math.round(h / parseFloat(cs.lineHeight)), html: ed.innerHTML };
})()`;

const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const pastePlain = async (tab, ED, text) => {
  await tab.evaluate(`document.querySelector('${ED}').focus()`);
  if (FIREFOX) {
    await tab.browserEval(`(() => { const t = Cc['@mozilla.org/widget/transferable;1'].createInstance(Ci.nsITransferable); t.init(null);
      t.addDataFlavor('text/plain'); const s = Cc['@mozilla.org/supports-string;1'].createInstance(Ci.nsISupportsString); s.data = ${JSON.stringify(text)};
      t.setTransferData('text/plain', s); Services.clipboard.setData(t, null, Ci.nsIClipboard.kGlobalClipboard); return true; })()`);
  } else {
    await tab.evaluate(`(async () => { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([${JSON.stringify(text)}], { type: 'text/plain' }) })]); })()`);
  }
  await tab.press('v', { meta: true, commands: ['paste'] });
  await sleep(180);
};

for (const PAGE of ['compose', 'panel']) {
  const ED = PAGE === 'panel' ? '#modal .compose-editor' : '.compose-editor';
  const WRAP = PAGE === 'panel' ? '#modal .compose-editor-wrap' : '.compose-editor-wrap';
  test(`the ${PAGE === 'panel' ? 'panel' : 'full-size'} composer publishes the lines it shows`, opts, async (t) => {
    let x;
    try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    const fails = [];
    try {
      // Pastes stay text here; attaching at once is attach-on-paste.browser.test.js's.
      await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { autoAttachLinks: false } });
      const tab = await x.openPage(`chrome-extension://${x.extId}/${PAGE === 'panel' ? 'sidepanel' : 'compose'}.html`);
      if (PAGE === 'panel') {
        await tab.viewport({ width: 380, height: 820, scale: 1 });
        for (let i = 0; i < 40 && !(await tab.evaluate(`!!document.getElementById('compose-fab')`)); i++) await sleep(250);
        await sleep(800);
        await tab.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
        await tab.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(800);
      }
      for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
      await sleep(600);
      for (const [name, html, want] of SHAPES) {
        await tab.evaluate(`document.querySelector('${ED}').innerHTML = ${JSON.stringify(html)}`);
        const got = await tab.evaluate(measure(ED));
        if (got.text !== want) fails.push(`${name}: published ${JSON.stringify(got.text)}, not ${JSON.stringify(want)}`);
        if (got.drawn !== want.split('\n').length) fails.push(`${name}: the editor draws ${got.drawn} lines, the case expects ${want.split('\n').length}`);
      }
      await tab.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.innerHTML = ''; ed.focus(); ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      for (const st of KEYS) { if (st[0] === 'key') await tab.press(st[1], st[2] || {}); else await tab.type(st[1]); await sleep(90); }
      await sleep(150);
      const typed = await tab.evaluate(measure(ED));
      if (typed.text !== 'Cheers 🍻🫂\n\nMy clankers') fails.push(`typed: published ${JSON.stringify(typed.text)} from ${typed.html}`);
      if (typed.drawn !== 3) fails.push(`typed: the editor draws ${typed.drawn} lines (${typed.html})`);

      for (const [name, clip, want] of PASTES) {
        await tab.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.innerHTML = ''; ed.focus(); ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await pastePlain(tab, ED, clip);
        const lines = want.split('\n').length;
        const got = await tab.evaluate(measure(ED));
        if (got.text !== want) fails.push(`paste, ${name}: published ${JSON.stringify(got.text)} from ${got.html}`);
        if (got.drawn !== lines) fails.push(`paste, ${name}: the editor draws ${got.drawn} lines, not ${lines} (${got.html})`);
      }

      // Pasting an image link on its own line and attaching it must not leave an invisible
      // empty <div></div> that shows up as an extra blank line in Preview.
      const IMG = 'https://example.com/pic.png';
      await tab.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.innerHTML = ''; ed.focus(); ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await tab.type('Top'); await tab.press('Enter');
      await pastePlain(tab, ED, IMG);
      await tab.press('Enter'); await tab.type('Bot'); await sleep(120);
      await tab.evaluate(`document.querySelector('${WRAP} .attach-accept').click()`); await sleep(150);
      const midAttach = await tab.evaluate(measure(ED));
      if (midAttach.text !== 'Top\nBot') fails.push(`attach mid-line: published ${JSON.stringify(midAttach.text)} from ${midAttach.html}`);
      if (midAttach.drawn !== 2) fails.push(`attach mid-line: the editor draws ${midAttach.drawn} lines (${midAttach.html})`);
      if (midAttach.html.includes('<div></div>')) fails.push(`attach mid-line: left empty div (${midAttach.html})`);

      // Same on the last line when the user keeps typing underneath after attaching.
      await tab.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.innerHTML = ''; ed.focus(); ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await tab.type('Top'); await tab.press('Enter');
      await pastePlain(tab, ED, 'https://example.com/pic2.png');
      await tab.evaluate(`document.querySelector('${WRAP} .attach-accept').click()`); await sleep(150);
      await tab.evaluate(`document.querySelector('${ED}').focus()`);
      await tab.press('Enter'); await tab.type('More'); await sleep(120);
      const endAttach = await tab.evaluate(measure(ED));
      if (endAttach.text !== 'Top\nMore') fails.push(`attach last-line: published ${JSON.stringify(endAttach.text)} from ${endAttach.html}`);
      if (endAttach.drawn !== 2) fails.push(`attach last-line: the editor draws ${endAttach.drawn} lines (${endAttach.html})`);

      // Pasting a link whose clipboard text ends in \n and then pressing Enter must draw
      // and serialize the same number of lines (Firefox inserts a literal \n text node).
      await tab.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.innerHTML = ''; ed.focus(); ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await pastePlain(tab, ED, 'https://example.com/a\n');
      await tab.press('Enter'); await tab.type('Next'); await sleep(120);
      const trailNl = await tab.evaluate(measure(ED));
      if (trailNl.text.split('\n').length !== trailNl.drawn) {
        fails.push(`trailing-nl paste: published ${JSON.stringify(trailNl.text)} (${trailNl.text.split('\n').length} lines) vs drawn ${trailNl.drawn} (${trailNl.html})`);
      }

      // And in a <br>-hydrated DOM (restored draft / after Remove tracking tags).
      const brCases = [
        ['br middle line', `Top<br>${IMG}<br>Bot`, 'Top\nBot'],
        ['br first line', `${IMG}<br>Bot`, 'Bot'],
        ['br last line', `Top<br>${IMG}`, 'Top'],
        ['br glued to words', `Look ${IMG}<br>Bot`, 'Look \nBot'],
      ];
      for (const [name, html, want] of brCases) {
        const got = await tab.evaluate(`(() => {
          const ed = document.querySelector('${ED}');
          ed.innerHTML = ${JSON.stringify(html)};
          SidecarCore.removeUrlFromEditor(ed, ${JSON.stringify(IMG)});
          return SidecarCore.serializeEditor(ed);
        })()`);
        if (got !== want) fails.push(`removeUrlFromEditor (${name}): got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      }

      // In Preview, a link whose OG fetch misses must not eat the newline or space after it.
      for (const [name, input, wantText] of [
        ['preview link newline', 'Top\nhttps://example.invalid/no-og\nBot', 'Top\nhttps://example.invalid/no-og\nBot'],
        ['preview link inline space', 'See https://example.invalid/no-og here', 'See https://example.invalid/no-og here'],
      ]) {
        await tab.evaluate(`(() => {
          const ed = document.querySelector('${ED}');
          ed.innerHTML = '';
          ed.focus();
          ed.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await pastePlain(tab, ED, input);
        if (PAGE === 'compose') await tab.evaluate(`document.getElementById('tab-preview').click()`);
        else await tab.evaluate(`document.querySelectorAll('#modal .compose-tabs button')[1].click()`);
        const sel = PAGE === 'compose' ? '#compose-preview .preview-body' : '#modal .compose-preview .preview-body';
        for (let i = 0; i < 40 && (await tab.evaluate(`!!document.querySelector('${sel} .link-card.loading')`)); i++) await sleep(150);
        const got = await tab.evaluate(`document.querySelector('${sel}')?.textContent || ''`);
        if (PAGE === 'compose') await tab.evaluate(`document.getElementById('tab-write').click()`);
        else await tab.evaluate(`document.querySelectorAll('#modal .compose-tabs button')[0].click()`);
        await sleep(80);
        if (got !== wantText) fails.push(`${name}: preview rendered ${JSON.stringify(got)}, want ${JSON.stringify(wantText)}`);
      }

      // The same text as a draft saved before this was fixed and opened again, and as a note
      // shown in Preview. Last, because it gives the composer stand-in page services.
      for (const [name, clip, want] of PASTES) {
        const text = clip.replace(/\r\n/g, '\n');
        const lines = want.split('\n').length;
        await tab.evaluate(`(() => {
          const c = SidecarCore.installComposer(new Proxy({}, { get: (_, k) => (k === 'NT' ? window.NostrTools : k === 'fetchPreviewProfile' ? async () => null : () => null) }));
          c.hydrateEditorFromText(document.querySelector('${ED}'), ${JSON.stringify(text)});
          const d = document.createElement('div');
          c.renderNoteText(d, ${JSON.stringify(text)});
          window.__shown = d.textContent.split('\\n').length;
        })()`);
        const again = await tab.evaluate(measure(ED));
        if (again.text !== want || again.drawn !== lines) fails.push(`draft, ${name}: ${again.drawn} lines drawn, published ${JSON.stringify(again.text)}`);
        const shown = await tab.evaluate('window.__shown');
        if (shown !== lines) fails.push(`preview, ${name}: ${shown} lines, not ${lines}`);
      }

      assert.deepEqual(fails, []);
      assert.deepEqual(x.errors, []);
    } finally { x.close(); }
  });
}
