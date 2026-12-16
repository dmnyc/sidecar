'use strict';

// YOUR OWN PROFILE OPENS IN YOUR CLIENT, as everyone else's does: the Profile tab's npub row
// has the external-link button the profile sheet has, named for the client the account
// opens things in, and it opens your npub there.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 120000 };

test('the Profile tab opens your own profile in the account’s client', opts, async (t) => {
  let x;
  try { x = await startExtension({ settings: { defaultClient: 'jumble' } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload(); // drawn again with the account the helper added
    await x.evaluate(`document.getElementById('tabbtn-profile').click()`);
    let label = '';
    for (let i = 0; i < 80 && !/Jumble/.test(label); i++) {
      label = await x.evaluate(`(() => { const b = document.querySelectorAll('.profile-npub-row button')[1]; return b ? b.getAttribute('aria-label') + '|' + b.title : ''; })()`);
      await sleep(100);
    }
    assert.equal(label, 'View in Jumble|View in Jumble');
    const npub = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.accounts[0].npub;
    await x.recordTabs();
    await x.evaluate(`document.querySelectorAll('.profile-npub-row button')[1].click()`);
    let calls = [];
    for (let i = 0; i < 50 && !calls.length; i++) { calls = (await x.calls()).filter((c) => c.call === 'create' || c.call === 'update'); await sleep(100); }
    const urls = calls.map((c) => JSON.stringify(c.args));
    assert.ok(urls.some((u) => u.includes('https://jumble.social/users/' + npub)), 'opened ' + urls.join(' '));
  } finally {
    x.close();
  }
});
