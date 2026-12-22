'use strict';

// WRITE IN THE PANEL: the way back from Expand. The full-size composer's head holds a button
// beside Close that opens the panel, hands the note back to the panel's composer and closes
// the tab, so the same draft goes on in the panel. Only for a note or a reply (kind 1), which
// the panel's composer writes too: a poll, an article or a recipe has no form in the panel,
// so the button is not there for them.
// The real extension in Chrome.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const opts = { skip: !CHROME ? 'no browser found' : FIREFOX ? 'Chrome only: the tab is found by its DevTools target' : false, timeout: 120000 };

async function composeTabs(x) {
  return (await x.targets()).filter((tg) => tg.type === 'page' && /\/compose\.html/.test(tg.url));
}
const booted = `!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`;
const popinShown = `(() => { const b = document.getElementById('compose-popin'); return !!b && !b.classList.contains('hidden') && getComputedStyle(b).display !== 'none'; })()`;

test('Write in the panel takes the note back to the panel composer and closes the tab', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    // The panel's composer, a note typed, then Expand, the corner's pop-out.
    await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
    await x.evaluate(`document.getElementById('compose-note-btn').click()`);
    await x.waitFor(`!!document.querySelector('#modal .compose-editor')`, 10000);
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .compose-expand svg path[d^="M14.22 3.0H21.0"]')`), true, 'the panel composer’s Expand wears the pop-out');
    await x.evaluate(`(() => { const e = document.querySelector('#modal .compose-editor'); e.focus(); document.execCommand('insertText', false, 'Round trip note'); })()`);
    await sleep(900);
    await x.evaluate(`document.querySelector('#modal .compose-expand').click()`);
    let tabs = [];
    for (let i = 0; i < 80 && !tabs.length; i++) { tabs = await composeTabs(x); if (!tabs.length) await sleep(100); }
    assert.equal(tabs.length, 1, 'Expand opened the full-size composer');
    const tab = await x.attachTarget(tabs[0].targetId);
    await tab.waitFor(booted, 15000);
    await tab.waitFor(`document.querySelector('.compose-editor').textContent.includes('Round trip note')`, 10000);
    await tab.waitFor(popinShown, 5000);
    assert.equal(await tab.evaluate(`document.getElementById('compose-popin').getAttribute('aria-label')`), 'Write in the panel');
    // Back.
    await tab.evaluate(`document.getElementById('compose-popin').click()`);
    let left = 1;
    for (let i = 0; i < 60 && left; i++) { left = (await composeTabs(x)).length; if (left) await sleep(100); }
    assert.equal(left, 0, 'the tab closes once it has handed the note back');
    await x.waitFor(`(() => { const e = document.querySelector('#modal .compose-editor'); return !!e && e.textContent.includes('Round trip note'); })()`, 10000);
    const handoff = await x.evaluate(`chrome.storage.session.get('sidecar_compose_return').then((g) => !!g.sidecar_compose_return)`);
    assert.equal(handoff, false, 'the handoff is taken once');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('no way back to the panel for a poll, an article or a recipe', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    for (let i = 0; i < 60 && !(await tab.evaluate(booted)); i++) await sleep(250);
    await sleep(600);
    assert.equal(await tab.evaluate(popinShown), true, 'a note has the way back');
    // The drafts folder and Close keep their slots clear of it.
    const gap = JSON.parse(await tab.evaluate(`JSON.stringify((() => {
      const r = (id) => document.getElementById(id).getBoundingClientRect();
      return { x: r('compose-x').left, popin: [r('compose-popin').left, r('compose-popin').right] };
    })())`));
    assert.ok(gap.popin[1] <= gap.x, 'the pop-in sits beside Close, not over it');
    for (const mode of ['article', 'recipe']) {
      await tab.evaluate(`window.SidecarLongform.setMode(${JSON.stringify(mode)})`); await sleep(300);
      assert.equal(await tab.evaluate(popinShown), false, `no pop-in for ${mode === 'article' ? 'an article' : 'a recipe'}`);
    }
    await tab.evaluate(`window.SidecarLongform.setMode('note')`); await sleep(300);
    assert.equal(await tab.evaluate(popinShown), true, 'back on a note, it returns');
    const poll = await x.openPage(`chrome-extension://${x.extId}/compose.html?poll`);
    for (let i = 0; i < 60 && !(await poll.evaluate(booted)); i++) await sleep(250);
    await sleep(600);
    assert.equal(await poll.evaluate(popinShown), false, 'no pop-in for a poll');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a reply goes back as the same reply, still answering its note', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const id = 'ab'.repeat(32), author = 'cd'.repeat(32);
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {
      [pk + '|r:' + id]: { text: 'A reply on its way', media: [], savedAt: Date.now(), replyTo: { id, pubkey: author, kind: 1, tags: [], content: 'The note being answered' } },
    } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html?reply=${id}`);
    for (let i = 0; i < 60 && !(await tab.evaluate(booted)); i++) await sleep(250);
    await sleep(600);
    assert.equal(await tab.evaluate(popinShown), true, 'a reply has the way back');
    assert.equal(await tab.evaluate(`document.getElementById('compose-popin').getAttribute('aria-label')`), 'Reply in the panel');
    await tab.evaluate(`document.getElementById('compose-popin').click()`);
    let left = 1;
    for (let i = 0; i < 60 && left; i++) { left = (await composeTabs(x)).length; if (left) await sleep(100); }
    assert.equal(left, 0, 'the tab closes');
    await x.waitFor(`(() => { const e = document.querySelector('#modal .compose-editor'); return !!e && e.textContent.includes('A reply on its way') && !!document.querySelector('#modal .reply-target'); })()`, 10000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
