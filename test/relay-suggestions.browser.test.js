'use strict';

// SUGGESTED RELAYS ON THE PROFILE TAB. Choosing what to add to a relay list meant knowing a
// relay's address already. The editor now opens a list of the starter pool, leaving out
// what the list already has, and each + goes through the Add button's own path: the relay
// is probed before it joins, so a suggestion that has gone down is asked about, not slipped
// in. The starter relays are mapped to a local relay (helpers/real-extension.js), so the
// probe answers and nothing here reaches a live one.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

test('the suggestions list the pool minus the list, and + adds through the probe', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    await x.evaluate(`document.getElementById('add-generate').click()`);
    await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => /saved it/.test(b.textContent))`, 15000);
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => /saved it/.test(b.textContent)).click()`);
    await x.waitFor(`!!document.querySelector('#modal .setup-modal')`, 10000);
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    const pool = await x.evaluate(`self.SidecarRelayPolicy.STARTER_RELAYS`);
    await x.evaluate(`document.querySelector('#modal .modal-x').click()`);
    // Then the printed backup sheet is offered; declined, the panel behind is live again.
    await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => b.textContent.trim() === 'Not now')`, 10000);
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent.trim() === 'Not now').click()`);
    await x.waitFor(`document.getElementById('modal-overlay').classList.contains('hidden')`, 10000);
    // Nothing is published, so the editor shows no relays: the card, and the suggestions open.
    await x.waitFor(`!!document.querySelector('.nip65-starter-card:not([hidden])')`, 30000);
    assert.equal(await x.evaluate(`document.querySelectorAll('.nip65-row').length`), 0, 'rows shown for a list that does not exist');
    assert.equal(await x.evaluate(`document.querySelector('.nip65-list').getBoundingClientRect().height`), 0, 'the empty list still draws its frame');

    const toggle = `document.querySelector('.nip65-suggest-toggle')`;
    const panel = `document.querySelector('.nip65-suggest')`;
    const offered = `[...document.querySelectorAll('.nip65-suggest-url')].map((e) => e.title)`;
    const status = `document.querySelector('.nip65-status').textContent`;
    const card = `!document.querySelector('.nip65-starter-card').hidden`;
    // UNDER THE ADD BOX. Just over the field, the toggle read as its label.
    assert.ok(await x.evaluate(`(() => { const add = document.querySelector('.nip65-setting .row-actions'); const tg = ${toggle}; return !!(add.compareDocumentPosition(tg) & Node.DOCUMENT_POSITION_FOLLOWING) && tg.getBoundingClientRect().top - add.getBoundingClientRect().bottom >= 12; })()`), 'Suggested relays is not under the add box, with room between');
    assert.equal(await x.evaluate(`${panel}.hidden`), false, 'with no list, the suggestions start closed');
    assert.equal(await x.evaluate(`${toggle}.getAttribute('aria-expanded')`), 'true');
    assert.deepEqual(await x.evaluate(offered), pool, 'the whole pool, since the list is empty');
    assert.equal(await x.evaluate(status), '');

    // + on one: probed, added as a row, gone from the suggestions, and the card gives way to
    // a status line saying the list is not published.
    const want = pool[pool.length - 1];
    const host = want.replace(/^wss:\/\//, '');
    assert.equal(await x.evaluate(`document.querySelector('.nip65-suggest-row .icon-btn').getAttribute('aria-label')`), 'Add ' + pool[0].replace(/^wss:\/\//, ''));
    await x.evaluate(`[...document.querySelectorAll('.nip65-suggest-row')].find((r) => r.querySelector('.nip65-suggest-url').title === ${JSON.stringify(want)}).querySelector('.icon-btn').click()`);
    await x.waitFor(`document.querySelectorAll('.nip65-row').length === 1`, 20000);
    assert.ok(await x.evaluate(`[...document.querySelectorAll('.nip65-row')].some((r) => r.textContent.includes(${JSON.stringify(host)}))`));
    assert.ok(!(await x.evaluate(offered)).includes(want), 'an added relay is still suggested');
    assert.equal(await x.evaluate(`document.querySelector('.nip65-setting input[type=text]').value`), '', 'the field kept the address');
    assert.equal(await x.evaluate(card), false, 'the no-list card stayed over a list with a relay on it');
    assert.equal(await x.evaluate(status), 'Not published yet Publish', 'the line lost its Publish');
    // Removing it again brings the card back.
    await x.evaluate(`document.querySelector('.nip65-row .nip65-rm').click()`);
    assert.equal(await x.evaluate(card), true);
    assert.equal(await x.evaluate(status), '');
    assert.equal(x.relay.events.filter((e) => e.kind === 10002).length + x.indexer.events.filter((e) => e.kind === 10002).length, 0, 'something was published');

    // Four is enough: the add that brings the list to four folds the suggestions away and
    // leaves focus on the toggle; reopened, a fifth add leaves it open.
    const addSuggested = async (n) => {
      const url = await x.evaluate(`document.querySelector('.nip65-suggest-url').title`);
      await x.evaluate(`document.querySelector('.nip65-suggest-row .icon-btn').click()`);
      await x.waitFor(`document.querySelectorAll('.nip65-row').length === ${n}`, 20000);
      return url;
    };
    for (let n = 1; n <= 3; n++) {
      await addSuggested(n);
      assert.equal(await x.evaluate(`${panel}.hidden`), false, `folded at ${n}`);
    }
    await addSuggested(4);
    assert.equal(await x.evaluate(`${panel}.hidden`), true, 'still open at four');
    assert.equal(await x.evaluate(`${toggle}.getAttribute('aria-expanded')`), 'false');
    assert.equal(await x.evaluate(`document.activeElement === ${toggle}`), true, 'focus was left nowhere');
    await x.evaluate(`${toggle}.click()`);
    const fifth = await addSuggested(5);
    assert.equal(await x.evaluate(`${panel}.hidden`), false, 'folded again on the fifth');

    // The line's own Publish sends the list, as the button at the foot does.
    await x.evaluate(`document.querySelector('.nip65-status .explore-link').click()`);
    const lists = () => [...x.relay.events, ...x.indexer.events].filter((e) => e.kind === 10002 && e.pubkey === pk);
    for (let i = 0; i < 150 && !lists().length; i++) await sleep(100);
    assert.equal(lists().length > 0, true, 'Publish on the line published nothing');
    assert.ok(lists()[0].tags.some((tg) => tg[0] === 'r' && tg[1].replace(/\/$/, '') === fifth.replace(/\/$/, '')));
    assert.equal(lists()[0].tags.filter((tg) => tg[0] === 'r').length, 5);
    await x.waitFor(`document.querySelector('.nip65-status').textContent === 'Published ✓'`, 10000);
    // Opening the list asked no suggested relay anything: only the + did, for its one relay.
    assert.deepEqual(x.errors, []);

    // EVERY THEME PAINTS THE SUGGESTIONS AS IT PAINTS THE LIST. The box once asked for a
    // color no theme defines, so it had none: its rows sat on the dots, the tiles, the sky.
    // It is the relay list's own kind of panel now, so whatever a theme does to that list
    // (a fill, a keyline, a drop) it does to this box as well.
    const themes = await x.evaluate(`[...new Set([...document.styleSheets].map((s) => (s.href || '').match(/themes\\/([a-z-]+)\\.css$/)).filter(Boolean).map((m) => m[1]).filter((n) => n !== 'patterns'))]`);
    assert.ok(themes.length >= 20, 'the theme style sheets were not found: ' + themes.join(','));
    const look = (sel) => `(() => { const c = getComputedStyle(document.querySelector('${sel}')); return [c.backgroundColor, c.backgroundImage, c.borderTopWidth, c.borderTopStyle, c.borderTopColor, c.boxShadow].join(' | '); })()`;
    const before = await x.evaluate(`document.documentElement.getAttribute('data-theme')`);
    try {
      for (const name of themes) {
        await x.evaluate(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(name)})`);
        await sleep(30);
        const [list, box] = [await x.evaluate(look('.nip65-list')), await x.evaluate(look('.nip65-suggest'))];
        assert.equal(box, list, `${name}: Suggested relays is not drawn like the relay list`);
        assert.ok(!/^rgba\(0, 0, 0, 0\) \| none/.test(box), `${name}: Suggested relays has no fill`);
        if (process.env.SUGGEST_SHOT_DIR) {
          await x.evaluate(`(() => { const b = [...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Not now'); if (b) b.click(); return 1; })()`);
          await x.evaluate(`${toggle}.scrollIntoView({ block: 'start' })`);
          await sleep(300);
          await x.screenshot(require('path').join(process.env.SUGGEST_SHOT_DIR, name + '.png'), { width: 360, height: 760 });
        }
      }
    } finally {
      await x.evaluate(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(before)})`);
    }
    if (process.env.SUGGEST_SHOT) {
      // The backup-sheet offer comes up over it after the setup; out of the way for the picture.
      await x.evaluate(`(() => { const b = [...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Not now'); if (b) b.click(); return 1; })()`);
      await sleep(600);
      await x.evaluate(`${toggle}.scrollIntoView({ block: 'start' })`);
      await sleep(400);
      await x.screenshot(process.env.SUGGEST_SHOT, { width: 360, height: 760 });
    }
  } finally { x.close(); }
});
