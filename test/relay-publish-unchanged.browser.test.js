'use strict';

// PUBLISH ONLY WHAT CHANGED. With a published relay list loaded and nothing changed,
// Publish relay list has nothing to send, so it is held back. A change lets it through;
// changing it back is no change, so it is held again and the line says the list is
// published. After a publish, the list on screen is the published one, held again.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

test('Publish relay list is held while the list matches the published one', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const t0 = Math.floor(Date.now() / 1000);
    x.put({ kind: 10002, created_at: t0, tags: [['r', 'wss://one.example.com'], ['r', 'wss://two.example.com/', 'read']], content: '' }, 'me');
    await x.reload();
    await x.evaluate(`document.querySelector('.tab[data-tab=profile]').click()`);
    await x.waitFor(`document.querySelectorAll('.nip65-row').length === 2 && document.querySelector('.nip65-status').textContent === 'Loaded from your published relay list.'`, 15000);

    const btn = `document.querySelector('.nip65-publish button')`;
    // Held, and saying why: the label names the state, and changes back with the list.
    const held = async () => {
      const [disabled, label] = await x.evaluate(`[${btn}.disabled, ${btn}.textContent]`);
      assert.equal(label, disabled ? 'Relay list published' : 'Publish relay list', 'the label does not match the state');
      return disabled;
    };
    const status = () => x.evaluate(`document.querySelector('.nip65-status').textContent`);
    const writeBox = `document.querySelectorAll('.nip65-row')[0].querySelectorAll('input[type=checkbox]')[1]`;
    const toggleWrite = () => x.evaluate(`(() => { const c = ${writeBox}; c.click(); return c.checked; })()`);

    assert.equal(await held(), true, 'Publish is offered for the list already published');

    // A change: Publish is offered, and the line says the change is not published.
    assert.equal(await toggleWrite(), false);
    assert.equal(await held(), false, 'a change left Publish held');
    assert.equal(await status(), 'Not published yet Publish');

    // Changing it back is no change.
    assert.equal(await toggleWrite(), true);
    assert.equal(await held(), true, 'Publish still offered after the change was undone');
    assert.equal(await status(), 'Loaded from your published relay list.');

    // Removing a relay is a change; publishing it makes it the published list.
    await x.evaluate(`document.querySelectorAll('.nip65-row')[1].querySelector('.nip65-rm').click()`);
    assert.equal(await held(), false);
    await x.evaluate(`${btn}.click()`);
    await x.waitFor(`document.querySelector('.nip65-status').textContent === 'Published ✓'`, 15000);
    await sleep(100);
    assert.equal(await held(), true, 'Publish offered again right after publishing');
    const lists = [...x.relay.events, ...x.indexer.events].filter((e) => e.kind === 10002 && e.created_at > t0);
    assert.ok(lists.length > 0, 'nothing was published');
    assert.deepEqual(lists[0].tags.filter((tg) => tg[0] === 'r').map((tg) => tg[1]), ['wss://one.example.com']);

    // And back again after a change and its undo, the line keeps the publish.
    assert.equal(await toggleWrite(), false);
    assert.equal(await held(), false);
    assert.equal(await toggleWrite(), true);
    assert.equal(await held(), true);
    assert.equal(await status(), 'Published ✓');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
