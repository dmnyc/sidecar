'use strict';

// NEW DRAFT. Every account has one note slot, so there was no way to put a note on hold
// and write another: the only button that looked like it, the panel's Start fresh, deleted
// the note. New draft, in Saved drafts in the panel and the full-size composer alike, sets
// the note aside there and opens an empty one; Start fresh sets a note aside too. The shelf
// is never trimmed (it used to drop the oldest past 20 without a word): New draft stops at
// the limit, and a fill bar at the top of Saved drafts shows how near it is.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };

const drafts = `chrome.runtime.sendMessage({ type: 'SIDECAR_SECRET_GET', store: 'drafts' }).then((r) => r.result || {})`;
// The note slot is the bare pubkey; the notes set aside are pubkey|n:time.
const shape = `${drafts}.then((all) => {
  const note = Object.keys(all).find((k) => !k.includes('|'));
  const aside = Object.keys(all).filter((k) => k.includes('|n:')).map((k) => all[k].text).sort();
  return { note: note ? all[note].text : null, aside };
})`;
const typeInto = (sel, text) => `(() => { const e = document.querySelector('${sel}'); e.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, ${JSON.stringify(text)}); })()`;
const toasts = `[...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent.trim()).join(' | ')`;

async function openTab(x, hash = '') {
  const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html${hash}`);
  await tab.viewport({ width: 1280, height: 900, scale: 1 });
  for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
  await sleep(900);
  return tab;
}

test('full-size composer: New draft puts the note on hold, and picking it brings it back', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await openTab(x);
    await tab.evaluate(typeInto('.compose-editor', 'First note'));
    await sleep(900);
    await tab.evaluate(`document.getElementById('compose-drafts-btn').click()`); await sleep(900);
    // No note set aside yet: no meter.
    assert.equal(await tab.evaluate(`!!document.querySelector('#compose-drafts-pane .draft-shelf')`), false);
    await tab.evaluate(`document.querySelector('#compose-drafts-pane .drafts-new').click()`); await sleep(900);
    assert.equal(await tab.evaluate(`document.querySelector('.compose-editor').textContent.trim()`), '', 'the editor is not empty');
    assert.match(await tab.evaluate(toasts), /Your draft is in Saved drafts\./);
    assert.deepEqual(await tab.evaluate(shape), { note: null, aside: ['First note'] });

    await tab.evaluate(typeInto('.compose-editor', 'Second note'));
    await sleep(900);
    await tab.evaluate(`document.getElementById('compose-drafts-btn').click()`); await sleep(900);
    assert.equal(await tab.evaluate(`document.querySelector('#compose-drafts-pane .draft-shelf-label').textContent`), 'Notes set aside: 1 of 50');
    // Both are kept, the one on screen and the one on hold.
    assert.deepEqual(await tab.evaluate(shape), { note: 'Second note', aside: ['First note'] });

    // Picked, the note on hold comes back and the other goes aside in its place.
    await tab.evaluate(`(() => { const row = [...document.querySelectorAll('#compose-drafts-pane .saved-draft-open')].find((r) => r.textContent.includes('First note')); row.click(); })()`);
    await sleep(1200);
    assert.equal(await tab.evaluate(`document.querySelector('.compose-editor').textContent.trim()`), 'First note');
    assert.deepEqual(await tab.evaluate(shape), { note: 'First note', aside: ['Second note'] });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('full-size composer: at the limit the meter says so and New draft keeps the note where it is', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    let tab = await openTab(x);
    await tab.evaluate(typeInto('.compose-editor', 'Current note'));
    await sleep(900);
    // Forty set aside: the warning. Then fifty: full.
    const seed = (n) => `${drafts}.then((all) => {
      const pk = Object.keys(all).find((k) => !k.includes('|'));
      for (let i = 0; i < ${n}; i++) all[pk + '|n:' + (1000 + i)] = { text: 'Held ' + i, media: [], savedAt: 1000 + i };
      return chrome.runtime.sendMessage({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
    })`;
    await tab.evaluate(seed(40));
    await tab.evaluate(`document.getElementById('compose-drafts-btn').click()`); await sleep(900);
    let meter = await tab.evaluate(`(() => { const m = document.querySelector('#compose-drafts-pane .draft-shelf'); return { cls: m.className, warn: (m.querySelector('.draft-shelf-warn') || {}).textContent || '', now: m.querySelector('[role=meter]').getAttribute('aria-valuenow') }; })()`);
    assert.deepEqual(meter, { cls: 'draft-shelf is-warn', warn: 'Almost full. Delete notes you no longer need.', now: '40' });

    await tab.evaluate(seed(50).split('1000 + i').join('5000 + i'));
    await tab.close();
    tab = await openTab(x, '#drafts');
    meter = await tab.evaluate(`(() => { const m = document.querySelector('#compose-drafts-pane .draft-shelf'); return { cls: m.className, warn: m.querySelector('.draft-shelf-warn').textContent }; })()`);
    assert.deepEqual(meter, { cls: 'draft-shelf is-full', warn: 'Saved drafts is full. Delete a note to start another.' });
    await tab.evaluate(`document.querySelector('#compose-drafts-pane .drafts-new').click()`); await sleep(900);
    assert.match(await tab.evaluate(toasts), /Saved drafts is full\./);
    const after = await tab.evaluate(shape);
    assert.equal(after.note, 'Current note', 'the note on screen moved or went missing');
    assert.equal(after.aside.length, 90, 'a note set aside was deleted');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('panel: Start fresh sets the note aside instead of deleting it, and New draft does the same', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const ED = '#modal .compose-editor';
    const openComposer = async () => {
      await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
      await x.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(1200);
    };
    await openComposer();
    await x.evaluate(typeInto(ED, 'Kept note'));
    await sleep(900);
    // Nothing set aside yet: no meter, and nothing in its place.
    await x.evaluate(`document.querySelector('#modal .compose-drafts-btn:not(.drafts-in-tab)').click()`); await sleep(1000);
    assert.deepEqual(await x.evaluate(`({ meter: !!document.querySelector('#modal .draft-shelf'), stray: [...document.getElementById('modal').childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent) })`), { meter: false, stray: [] });
    await x.evaluate(`document.querySelector('#modal .drafts-back').click()`); await sleep(500);
    await x.evaluate(`document.querySelector('#modal .modal-x').click()`); await sleep(900);

    await openComposer();
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent.trim() === 'Start fresh').click()`);
    await sleep(900);
    assert.equal(await x.evaluate(`document.querySelector('${ED}').textContent.trim()`), '');
    assert.deepEqual(await x.evaluate(shape), { note: null, aside: ['Kept note'] });

    await x.evaluate(typeInto(ED, 'Another note'));
    await sleep(900);
    await x.evaluate(`document.querySelector('#modal .compose-drafts-btn:not(.drafts-in-tab)').click()`); await sleep(1000);
    assert.equal(await x.evaluate(`document.querySelector('#modal .draft-shelf-label').textContent`), 'Notes set aside: 1 of 50');
    await x.evaluate(`document.querySelector('#modal .drafts-new').click()`); await sleep(1500);
    assert.equal(await x.evaluate(`document.querySelector('${ED}').textContent.trim()`), '');
    assert.deepEqual(await x.evaluate(shape), { note: null, aside: ['Another note', 'Kept note'] });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// NEW NOTE FROM THE PANEL while the full-size composer holds the note. It used to focus the
// tab and say the draft was already open there, with no way to start another from the
// panel; now the tab sets its note aside and opens an empty one, and a second tap with the
// tab already empty sets nothing aside.
test('panel: New note while the tab holds the note sets it aside there and starts another', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await openTab(x);
    await tab.evaluate(typeInto('.compose-editor', 'Tab note'));
    await sleep(900);
    // Past the first-post tip, whose New note opens with words of its own.
    await x.evaluate(`document.getElementById('first-post-balloon').classList.add('hidden')`);
    const newNote = async () => {
      await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
      await x.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(1800);
    };
    await newNote();
    assert.equal(await tab.evaluate(`document.querySelector('.compose-editor').textContent.trim()`), '', 'the tab kept the old note on screen');
    assert.match(await tab.evaluate(toasts), /Your draft is in Saved drafts\./);
    assert.deepEqual(await tab.evaluate(shape), { note: null, aside: ['Tab note'] });
    // The panel opened no composer of its own beside the tab, and did not say "already open".
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .compose-editor')`), false);
    assert.doesNotMatch(await x.evaluate(toasts), /already open in a tab/);

    // Again with the tab empty: nothing new goes aside.
    await newNote();
    assert.deepEqual(await tab.evaluate(shape), { note: null, aside: ['Tab note'] });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// WORDS OF THEIR OWN: On this day's share, while the tab holds a note, opens them in a fresh
// note there and sets the old one aside; it used to say the draft was already open and
// drop them. Skipped on a date with no On this day entry.
test('panel: sharing On this day while the tab holds a note opens it fresh there', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    if (!(await x.evaluate(`!!document.querySelector('.otd-share')`))) return t.skip('no On this day entry today');
    const tab = await openTab(x);
    await tab.evaluate(typeInto('.compose-editor', 'Tab note'));
    await sleep(900);
    await x.evaluate(`document.querySelector('.otd-share').click()`); await sleep(1800);
    assert.match(await tab.evaluate(`document.querySelector('.compose-editor').textContent`), /^On this day in \d+:/);
    const got = await tab.evaluate(shape);
    assert.deepEqual(got.aside, ['Tab note']);
    assert.match(got.note, /^On this day in \d+:/);
    assert.doesNotMatch(await x.evaluate(toasts), /already open in a tab/);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// The same with Write in a tab on and no tab open yet: the words open in a fresh note and the
// one in progress goes aside, instead of the tab opening on the old note without them.
test('panel: with Write in a tab on, On this day over a note in progress sets it aside', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    if (!(await x.evaluate(`!!document.querySelector('.otd-share')`))) return t.skip('no On this day entry today');
    // A note in progress in the note slot, written as the panel's composer would.
    await x.evaluate(`(async () => {
      const st = await chrome.runtime.sendMessage({ type: 'SIDECAR_GET_STATE' });
      const pk = (st.result || st).activePubkey;
      const all = (await chrome.runtime.sendMessage({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })).result || {};
      all[pk] = { text: 'Old note', media: [], savedAt: Date.now() };
      await chrome.runtime.sendMessage({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
      await chrome.runtime.sendMessage({ type: 'SIDECAR_SET_SETTINGS', settings: { composeInTab: true } });
    })()`);
    await x.evaluate(`document.querySelector('.otd-share').click()`); await sleep(1800);
    const got = await x.evaluate(shape);
    assert.deepEqual(got.aside, ['Old note']);
    assert.match(got.note, /^On this day in \d+:/);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
