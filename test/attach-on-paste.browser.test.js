'use strict';

// A PICTURE LINK PASTED AT THE END OF A NOTE IS ATTACHED, in both composers: alt text and
// Memeify live on the thumbnail, and a pasted link had neither until a button above the
// editor was found. The link can go back to the text, by its button or by Undo. Where
// attaching would move the picture it is offered instead, and the offer reads the text, so a
// link that was typed, came in a longer paste or sat in a draft is offered too, and in
// Preview. Settings can turn the attaching off.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };
const GIF = 'https://image.example/thinking.gif';
const CLIP = 'https://image.example/clip.mp4';

const WHERE = {
  panel: { ED: '#modal .compose-editor', IN: '#modal', TABS: '#modal .compose-tab', PANE: '#modal .compose-preview', THUMBS: '#modal .compose-thumbs .compose-thumb' },
  tab: { ED: '.compose-editor', IN: 'body', TABS: '#compose-tabs .compose-tab', PANE: '#compose-preview', THUMBS: '#compose-thumbs .compose-thumb' },
};

for (const where of ['panel', 'tab']) {
  test(where + ': a picture link pasted at the end is attached, can go back, and is offered elsewhere', opts, async (t) => {
    let x;
    try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.reload();
      const { ED, IN, TABS, PANE, THUMBS } = WHERE[where];
      const open = async () => {
        const tab = await x.openPage(`chrome-extension://${x.extId}/${where === 'panel' ? 'sidepanel' : 'compose'}.html`);
        await tab.viewport(where === 'panel' ? { width: 360, height: 820, scale: 1 } : { width: 1280, height: 800, scale: 1 });
        if (where === 'panel') {
          for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.getElementById('compose-fab')`)); i++) await sleep(250);
          await sleep(1200);
          await tab.evaluate(`document.getElementById('compose-fab').click()`); await sleep(500);
          await tab.evaluate(`document.getElementById('compose-note-btn').click()`);
        }
        for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
        await sleep(900);
        return tab;
      };
      const tab = await open();
      const paste = async (text) => {
        await tab.evaluate(`(async () => { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([${JSON.stringify(text)}], { type: 'text/plain' }) })]); })()`);
        await tab.press('v', { meta: true, commands: ['paste'] });
        await sleep(250);
      };
      const state = () => tab.evaluate(`(() => {
        const shown = (e) => !!(e && e.getClientRects().length);
        const row = document.querySelector('${IN} .attach-row');
        return {
          text: SidecarCore.serializeEditor(document.querySelector('${ED}')),
          thumbs: document.querySelectorAll('${THUMBS}').length,
          alt: !!document.querySelector('${THUMBS} .compose-thumb-alt'),
          meme: !!document.querySelector('${THUMBS} .compose-thumb-meme'),
          offer: shown(row.querySelector('.attach-accept')) ? row.querySelector('.attach-accept').textContent : '',
          url: row.querySelector('.attach-accept').title,
          keep: shown(row.querySelector('.attach-keep')),
          preview: shown(document.querySelector('${PANE}')),
          above: shown(document.querySelector('${PANE}')) && row.getBoundingClientRect().bottom <= document.querySelector('${PANE}').getBoundingClientRect().top,
          fits: document.documentElement.scrollWidth <= innerWidth,
        };
      })()`);
      const press = (sel) => tab.evaluate(`document.querySelector('${IN} ${sel}').click()`);
      const go = async (i) => { await tab.evaluate(`document.querySelectorAll('${TABS}')[${i}].click()`); await sleep(200); };
      const clear = async () => {
        await tab.evaluate(`(() => { let b; while ((b = document.querySelector('${THUMBS} .compose-thumb-x'))) b.click();
          const ed = document.querySelector('${ED}'); ed.innerHTML = ''; ed.focus(); ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await sleep(100);
      };
      await clear(); // a first note opens with words in it
      await sleep(200);

      // Into an empty note: attached, with everything a thumbnail has.
      await paste(GIF);
      let s = await state();
      assert.deepEqual([s.text.trim(), s.thumbs, s.alt, s.meme, s.keep, s.offer, s.fits], ['', 1, true, true, true, '', true], JSON.stringify(s));
      // Back to text, and it stays there: no second asking for the same link.
      await press('.attach-keep'); await sleep(1000);
      s = await state();
      assert.deepEqual([s.text, s.thumbs, s.keep, s.offer], [GIF, 0, false, ''], 'Keep pasted link');

      // After words on the same line; typing on puts the way back away.
      await clear();
      await tab.type('So true '); await paste(GIF);
      s = await state();
      assert.deepEqual([s.text.trim(), s.thumbs, s.keep], ['So true', 1, true]);
      await tab.type('x'); await sleep(100);
      s = await state();
      assert.deepEqual([s.text, s.thumbs, s.keep], ['So true x', 1, false]);

      // Undo straight after is the same as the button, and puts it where it was pasted.
      await clear();
      await tab.type('So true '); await paste(CLIP);
      assert.equal((await state()).thumbs, 1, 'a video too');
      await tab.press('z', { meta: true, commands: ['undo'] }); await sleep(250);
      s = await state();
      assert.deepEqual([s.text, s.thumbs, s.keep], ['So true ' + CLIP, 0, false], 'Undo');

      // Preview draws that one as a picture, so it has the button; Write leaves it alone.
      assert.equal((await state()).offer, '');
      await go(1);
      assert.equal((await state()).offer, 'Attach this video', 'a link after words, in Preview');
      await go(0);
      assert.equal((await state()).offer, '');

      // With text after it, attaching would move the picture: offered, not done.
      await clear();
      await tab.type('Above'); await tab.press('Enter'); await tab.press('Enter'); await tab.type('Below');
      await tab.press('ArrowUp'); await sleep(100);
      await paste(GIF);
      s = await state();
      assert.ok(s.text.includes(GIF), 'the link moved out of the middle of the note: ' + s.text);
      assert.deepEqual([s.thumbs, s.offer, s.keep], [0, 'Attach this image', false]);
      // Turned down, it stays down while writing, and Preview asks again above the picture.
      await press('.attach-x'); await sleep(900);
      assert.equal((await state()).offer, '');
      await go(1);
      s = await state();
      assert.deepEqual([s.preview, s.offer, s.above], [true, 'Attach this image', true], JSON.stringify(s));
      await go(0);
      assert.equal((await state()).offer, '', 'the offer came back to the editor');
      await go(1);
      await press('.attach-accept'); await sleep(300);
      s = await state();
      assert.deepEqual([s.thumbs, s.text.includes(GIF), s.offer], [1, false, '']);
      if (where === 'panel') assert.equal(s.preview, false, 'the thumbnail is in Write, and Preview is still up');
      await go(0);

      // Typed: offered after a pause, and not for an address still being typed.
      await clear();
      await tab.type(GIF);
      for (let i = 0; i < 20 && !(await state()).offer; i++) await sleep(200); // a hidden page's timers run late
      assert.deepEqual([(await state()).offer, (await state()).url], ['Attach this image', GIF]);
      await tab.type('x'); await sleep(100);
      assert.equal((await state()).offer, '', 'the offer holds half an address');

      // Several in one paste: each in turn, in order.
      await clear();
      await paste('Two:\n' + GIF + '\n' + CLIP);
      await sleep(900);
      assert.equal((await state()).offer, 'Attach this image');
      await press('.attach-accept'); await sleep(200);
      s = await state();
      assert.deepEqual([s.thumbs, s.offer], [1, 'Attach this video']);
      await press('.attach-accept'); await sleep(200);
      s = await state();
      assert.deepEqual([s.thumbs, s.offer, s.text.trim()], [2, '', 'Two:']);

      // In code it is being shown, not posted.
      await clear();
      await paste('```\n' + GIF + '\n```'); await sleep(1000);
      assert.equal((await state()).offer, '');

      // Pasted into it too, while the closing fence or backtick is still to be written, or below.
      for (const [name, before] of [['an open block', ['```']], ['an open block with a language', ['Look:', '```html', '<img>']]]) {
        await clear();
        for (const line of before) { await tab.type(line); await tab.press('Enter'); }
        await paste(GIF); await sleep(900);
        s = await state();
        assert.deepEqual([s.text, s.thumbs, s.keep, s.offer], [[...before, GIF].join('\n'), 0, false, ''], name);
      }
      await clear();
      await tab.type('Use `'); await paste(GIF); await sleep(300);
      s = await state();
      assert.deepEqual([s.text, s.thumbs, s.keep, s.offer], ['Use `' + GIF, 0, false, ''], 'after an open backtick');
      await clear();
      await tab.type('```'); await tab.press('Enter'); await tab.press('Enter'); await tab.type('```');
      await tab.press('ArrowUp'); await sleep(100);
      await paste(GIF); await sleep(900);
      s = await state();
      assert.deepEqual([s.text, s.thumbs, s.offer], ['```\n' + GIF + '\n```', 0, ''], 'inside a closed block');
      // Code that is closed is over: below it, and after it on the line, a link is attached.
      await clear();
      for (const line of ['```', 'code', '```']) { await tab.type(line); await tab.press('Enter'); }
      await paste(GIF);
      s = await state();
      assert.deepEqual([s.text.trim(), s.thumbs, s.keep], ['```\ncode\n```', 1, true], 'below a closed block');
      await clear();
      await tab.type('Use `this` '); await paste(GIF);
      assert.equal((await state()).thumbs, 1, 'after closed inline code');

      // http has a row of its own, which reads the text: not attached on paste.
      await clear();
      await paste(GIF.replace('https', 'http'));
      assert.equal((await state()).thumbs, 0);

      // Off in Settings: the link stays and is offered, as before.
      await clear();
      await tab.evaluate(`chrome.runtime.sendMessage({ type: 'SIDECAR_SET_SETTINGS', settings: { autoAttachLinks: false } })`);
      await tab.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.blur(); ed.focus(); })()`); await sleep(300);
      await paste(GIF);
      s = await state();
      assert.deepEqual([s.text, s.thumbs, s.offer, s.keep], [GIF, 0, 'Attach this image', false], 'the setting is off');

      // And that draft, opened again, still offers it.
      await sleep(1200);
      let again = tab;
      if (where === 'tab') again = await open();
      else {
        await tab.press('Escape'); await sleep(600);
        await tab.evaluate(`document.getElementById('compose-fab').click()`); await sleep(500);
        await tab.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(1200);
        await tab.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Resume draft')?.click()`); await sleep(1000);
      }
      const offered = await again.evaluate(`(() => { const e = document.querySelector('${IN} .attach-accept'); return [SidecarCore.serializeEditor(document.querySelector('${ED}')), !!(e && e.getClientRects().length)]; })()`);
      assert.deepEqual(offered, [GIF, true], 'a draft opened again');
      assert.deepEqual(x.errors, []);
    } finally { x.close(); }
  });
}

test('Settings, Posting: the switch is on by default and saves', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await sleep(2000);
    await tab.evaluate(`document.getElementById('settings-btn').click()`); await sleep(800);
    const on = `document.getElementById('autoattach-toggle').checked`;
    const saved = async () => tab.evaluate(`chrome.storage.local.get('sidecar_settings').then((s) => s.sidecar_settings.autoAttachLinks)`);
    assert.equal(await tab.evaluate(on), true);
    await tab.evaluate(`document.getElementById('autoattach-toggle').click()`); await sleep(400);
    assert.equal(await tab.evaluate(on), false);
    assert.equal(await saved(), false);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
