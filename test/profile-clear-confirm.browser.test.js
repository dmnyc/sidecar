'use strict';

// CLEARING A PROFILE, ASKED ABOUT FIRST. Emptying the fields in the edit sheet used to end in
// the wipe check's refusal, shown as an error with no way through, so a profile could not be
// cleared from Sidecar at all. Now the refusal is a question in the button's place: what goes,
// with Publish anyway and Cancel. Cancel publishes nothing; any change to the form takes the
// question away; Publish anyway sends the empty profile.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

test('every profile field can be cleared, after a confirmation', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const t0 = Math.floor(Date.now() / 1000) - 60;
    x.put({ kind: 0, created_at: t0, tags: [], content: JSON.stringify({
      name: 'tester', display_name: 'Tester', about: 'a bio', picture: 'https://img.example.com/a.png',
      banner: 'https://img.example.com/b.png', nip05: 'tester@example.com', lud16: 'tester@example.com', website: 'https://example.com',
    }) }, 'me');
    await x.reload();
    await x.evaluate(`document.querySelector('.tab[data-tab="profile"]').click()`);
    await x.waitFor(`!!document.querySelector('.profile-edit-cta')`, 15000);
    await x.evaluate(`document.querySelector('.profile-edit-cta').click()`);
    await x.waitFor(`!document.getElementById('view-profile-edit').classList.contains('hidden')`, 5000);
    await x.waitFor(`[...document.querySelectorAll('#profile-edit-body textarea')].some((e) => e.value === 'a bio')`, 10000);

    const clearAll = `(() => {
      for (const el of document.querySelectorAll('#profile-edit-body input[type=text], #profile-edit-body textarea')) {
        el.value = '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return true;
    })()`;
    const view = `(() => {
      const row = document.querySelector('#profile-edit-body .profile-clear-confirm');
      const actions = document.querySelector('#profile-edit-body .actions');
      return {
        asking: !!row && !row.hidden && getComputedStyle(row).display !== 'none',
        button: !!actions && !actions.hidden && getComputedStyle(actions).display !== 'none',
        msg: row ? row.querySelector('.confirm-msg').textContent : '',
        answers: row ? [...row.querySelectorAll('button')].map((b) => b.textContent) : [],
        err: (document.querySelector('#profile-edit-body .error') || {}).textContent || '',
      };
    })()`;
    const press = (label) => x.evaluate(`[...document.querySelectorAll('#profile-edit-body button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
    const published = () => x.relay.events.filter((e) => e.kind === 0 && e.pubkey === x.me && e.created_at > t0);

    await x.evaluate(clearAll);
    await press('Publish profile');
    await x.waitFor(`(${view}).asking`, 10000);
    let v = await x.evaluate(view);
    assert.equal(v.button, false, 'Publish profile still beside the question');
    assert.match(v.msg, /^Clears your .*bio.*\.$/);
    assert.deepEqual(v.answers, ['Publish anyway', 'Cancel']);
    assert.equal(v.err, '', 'the refusal also shows as an error');
    assert.equal(published().length, 0, 'published before the answer');

    // Cancel: nothing published, the button is back.
    await press('Cancel');
    v = await x.evaluate(view);
    assert.equal(v.asking, false);
    assert.equal(v.button, true);

    // Asked again, then a change to the form takes the question away.
    await press('Publish profile');
    await x.waitFor(`(${view}).asking`, 10000);
    await x.evaluate(`(() => { const ta = document.querySelector('#profile-edit-body textarea'); ta.value = 'x'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    v = await x.evaluate(view);
    assert.equal(v.asking, false, 'the question outlived a change to what it describes');
    assert.equal(v.button, true);
    await sleep(300);
    assert.equal(published().length, 0);

    // Cleared again and confirmed: the empty profile goes out.
    await x.evaluate(clearAll);
    await press('Publish profile');
    await x.waitFor(`(${view}).asking`, 10000);
    await press('Publish anyway');
    for (let i = 0; i < 150 && !published().length; i++) await sleep(100);
    assert.equal(published().length, 1, 'Publish anyway published nothing');
    assert.deepEqual(JSON.parse(published()[0].content), {});
    await x.waitFor(`document.getElementById('view-profile-edit').classList.contains('hidden')`, 5000);

    // The cleared name is gone from the account too: the profile page and the account
    // labels fall back to a placeholder, as for an account that never had a name.
    const acct = async () => (await x.message({ type: 'SIDECAR_GET_STATE' })).result.accounts.find((a) => a.pubkey === x.me);
    const after = await acct();
    assert.notEqual(after.name, 'Tester', 'the account kept the cleared name');
    assert.equal(after.placeholderName, true);
    assert.equal(after.picture, '');
    await x.waitFor(`!!document.querySelector('.profile-name')`, 10000);
    await x.waitFor(`document.querySelector('.profile-name').textContent === ${JSON.stringify(after.name)}`, 10000);
    assert.ok(!(await x.evaluate(`document.body.innerText.includes('Tester')`)), 'Tester still shows somewhere in the panel');

    // Saving again with no name keeps the same placeholder, not a new one per save.
    await x.evaluate(`document.querySelector('.profile-edit-cta').click()`);
    await x.waitFor(`!document.getElementById('view-profile-edit').classList.contains('hidden')`, 5000);
    await x.evaluate(`(() => { const ta = document.querySelector('#profile-edit-body textarea'); ta.value = 'new bio'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await press('Publish profile');
    await x.waitFor(`document.getElementById('view-profile-edit').classList.contains('hidden')`, 10000);
    assert.equal((await acct()).name, after.name, 'a save without a name drew a new placeholder');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
