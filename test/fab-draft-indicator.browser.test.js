'use strict';

// Real-extension verification for the local drafts indicator on #compose-fab and
// #saved-drafts-menu-count: appears live when drafts are saved across note/reply/
// longform stores, switches cleanly per account, and clears when drafts are removed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 90000 };

async function badgeState(x) {
  return x.evaluate(`(() => {
    const fab = document.getElementById('compose-fab');
    const badge = document.getElementById('compose-fab-badge');
    const dot = badge && badge.querySelector('.fab-drafts-dot');
    const menuCount = document.getElementById('saved-drafts-menu-count');
    return {
      open: badge ? badge.dataset.open : null,
      text: dot ? dot.textContent.trim() : null,
      menuText: menuCount ? menuCount.textContent.trim() : null,
      menuHidden: menuCount ? menuCount.classList.contains('hidden') : null,
      title: fab ? fab.title : null,
      ariaLabel: fab ? fab.getAttribute('aria-label') : null,
    };
  })()`);
}

test('FAB draft badge tracks local drafts live across stores and accounts', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();

    // Initially no drafts -> badge closed, menu count hidden, plain Compose label.
    await x.waitFor(`document.getElementById('compose-fab-badge')?.dataset.open === 'false'`);
    let st = await badgeState(x);
    assert.equal(st.open, 'false');
    assert.equal(st.menuHidden, true);
    assert.equal(st.title, 'Compose');

    // Save a note draft via the encrypted store -> badge updates live without reload.
    await x.message({
      type: 'SIDECAR_SECRET_SET',
      store: 'drafts',
      value: { [x.me]: { text: 'Draft one', media: [], savedAt: Date.now() } },
    });
    await x.waitFor(`document.getElementById('compose-fab-badge')?.dataset.open === 'true' && document.querySelector('.fab-drafts-dot')?.textContent.trim() === '1'`);
    st = await badgeState(x);
    assert.equal(st.text, '1');
    assert.equal(st.menuHidden, false);
    assert.equal(st.menuText, '1');
    assert.match(st.title, /1 saved draft/);
    assert.equal(st.ariaLabel, st.title);

    // Add a reply draft + an article draft -> count updates live to 3.
    await x.message({
      type: 'SIDECAR_SECRET_SET',
      store: 'drafts',
      value: {
        [x.me]: { text: 'Draft one', media: [], savedAt: Date.now() },
        [x.me + '|r:' + 'e'.repeat(64)]: { text: 'Reply draft', media: [], savedAt: Date.now() },
      },
    });
    await x.message({
      type: 'SIDECAR_SECRET_SET',
      store: 'longform',
      value: { [x.me]: { article: { title: 'Longform', body: 'Words', savedAt: Date.now() } } },
    });
    await x.waitFor(`document.querySelector('.fab-drafts-dot')?.textContent.trim() === '3'`);
    st = await badgeState(x);
    assert.equal(st.open, 'true');
    assert.equal(st.menuText, '3');
    assert.match(st.title, /3 saved drafts/);

    // Switch to a second account with 0 drafts -> badge hides immediately.
    const added = await x.message({ type: 'SIDECAR_ADD_ACCOUNT', generate: true, name: 'Second' });
    const otherPk = added && added.result && added.result.pubkey;
    assert.ok(otherPk, 'generated second account');
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: otherPk });
    await x.waitFor(`document.getElementById('compose-fab-badge')?.dataset.open === 'false'`);
    st = await badgeState(x);
    assert.equal(st.open, 'false');
    assert.equal(st.menuHidden, true);
    assert.equal(st.title, 'Compose');

    // Switch back to first account -> badge returns with 3.
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    await x.waitFor(`document.getElementById('compose-fab-badge')?.dataset.open === 'true' && document.querySelector('.fab-drafts-dot')?.textContent.trim() === '3'`);

    // Clear all local drafts -> badge closes and label resets.
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} });
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'longform', value: {} });
    await x.waitFor(`document.getElementById('compose-fab-badge')?.dataset.open === 'false'`);
    st = await badgeState(x);
    assert.equal(st.open, 'false');
    assert.equal(st.menuHidden, true);
    assert.equal(st.title, 'Compose');

    await sleep(250);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
