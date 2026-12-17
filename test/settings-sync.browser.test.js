'use strict';

// Real-Chrome end-to-end test for unified NIP-78 settings sync (kind:30078, d="sidecar:settings"):
//   1. First synced setting change shows the one-time opt-out notice; clicking "Don't sync"
//      cancels the publish (0 kind:30078 events on relay) and disables sync.
//   2. Re-enabling sync and changing theme, default zap amount, default zap message,
//      fiat currency, custom client, and reaction use publishes a real NIP-44 self-encrypted
//      kind:30078 event to the relay (plaintext hidden, NOT logged in Recent activity).
//   3. A brand-new Browser B instance logging in with the same key automatically restores
//      all synced preferences from that relay event while keeping local-only fields
//      (panelZoom, autoZapBy) untouched.
//   4. Clicking "Remove from relays" publishes an empty kind:30078 tombstone + kind:5 delete
//      while keeping local settings intact.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const click = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`;

test('NIP-78 settings sync: first-change opt-out, encrypted push, cross-browser restore, and relay removal', opts, async (t) => {
  let browserA;
  try {
    browserA = await startExtension();
  } catch (e) {
    if (e.skip) return t.skip(e.message);
    throw e;
  }

  let syncedEvent = null;
  try {
    // startExtension() seeds fixture settings via SIDECAR_SET_SETTINGS; clear sync metadata
    // so Browser A starts in the exact clean state of a fresh user install.
    await browserA.evaluate(`new Promise((res) => chrome.storage.local.remove('sidecar_settings_sync', res))`);
    await browserA.reload();
    const me = browserA.me;

    // Seed local-only settings that must NEVER sync across browsers.
    await browserA.message({
      type: 'SIDECAR_SET_SETTINGS',
      settings: { panelZoom: 1.35 },
    });
    await browserA.message({
      type: 'SIDECAR_SET_AUTOZAP_FOR',
      pubkey: me,
      on: true,
      perZap: 42,
      daily: 200,
    });
    await sleep(300);

    // Local-only writes must NOT trigger the first-change opt-out notice or dirty state.
    const noticeAfterLocalOnly = await browserA.evaluate(`!!document.querySelector('.toast.settings-sync-notice')`);
    assert.equal(noticeAfterLocalOnly, false, 'local-only settings must not show the sync opt-out notice');

    // 1. First synced setting change -> opt-out notice appears within the 6s grace window.
    await browserA.message({ type: 'SIDECAR_SET_THEME_FOR', pubkey: me, theme: 'metropolis' });
    await browserA.waitFor(`!!document.querySelector('#settings-sync-optout-btn')`, 5000);

    // Click "Don't sync" during the grace window -> cancels publish & disables sync.
    assert.ok(await browserA.evaluate(click('#settings-sync-optout-btn')), 'opt-out button did not click');
    await sleep(500);

    const syncAfterOptOut = (await browserA.message({ type: 'SIDECAR_GET_SETTINGS_SYNC' })).result;
    assert.equal(syncAfterOptOut.enabled, false, 'sync should be disabled after clicking Don’t sync');
    assert.equal(syncAfterOptOut.noticeShown, true, 'noticeShown should be recorded after opt-out');
    const publishedAfterOptOut = browserA.relay.events.filter((e) => e.kind === 30078 && e.tags.some((t) => t[0] === 'd' && t[1] === 'sidecar:settings'));
    assert.equal(publishedAfterOptOut.length, 0, 'opting out during grace window must prevent any relay publish');

    // 2. Re-enable sync from Settings UI, configure several synced preferences, and trigger Sync now.
    assert.ok(await browserA.evaluate(click('#settings-btn')), 'Settings did not open');
    assert.ok(await browserA.evaluate(click('[data-section="security"] .settings-section-toggle')), 'Security section did not open');
    await browserA.waitFor(`document.getElementById('settings-sync-toggle') && document.getElementById('settings-sync-toggle').checked === false`);

    await browserA.message({ type: 'SIDECAR_SET_ZAP_DEFAULT_FOR', pubkey: me, sats: 100 });
    await browserA.message({ type: 'SIDECAR_SET_ZAP_MESSAGE_FOR', pubkey: me, message: 'Cheers from Browser A!' });
    await browserA.message({ type: 'SIDECAR_SET_SETTINGS', settings: { fiatCurrency: 'EUR', showClientTag: false, replyMode: 'panel' } });
    await browserA.message({
      type: 'SIDECAR_SET_CUSTOM_CLIENT',
      label: 'My Client',
      url: 'https://myclient.example/e/{id}',
      profile: 'https://myclient.example/p/{id}',
      urlForm: 'nevent',
      profileForm: 'npub',
    });
    // Record a quick-reaction emoji use in local storage and mark dirty.
    await browserA.evaluate(`new Promise((res) => chrome.storage.local.set({ ['sidecar_reaction_use:' + ${JSON.stringify(me)}]: { '🔥': { n: 7, at: 1700000123 } } }, res))`);

    // Turn sync back on via the checkbox in Settings.
    await browserA.evaluate(`(() => { const el = document.getElementById('settings-sync-toggle'); el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);

    // Wait for the encrypted kind:30078 settings event to arrive on Browser A's relay.
    const waitPublished = async () => {
      const end = Date.now() + 10000;
      while (Date.now() < end) {
        const hits = browserA.relay.events.filter((e) => e.kind === 30078 && e.pubkey === me && e.content && e.tags.some((tg) => tg[0] === 'd' && tg[1] === 'sidecar:settings'));
        if (hits.length) return hits[hits.length - 1];
        await sleep(150);
      }
      return null;
    };
    syncedEvent = await waitPublished();
    assert.ok(syncedEvent, 'enabling sync should publish an encrypted kind:30078 sidecar:settings event');
    assert.ok(syncedEvent.tags.some((tg) => tg[0] === 'encryption' && tg[1] === 'nip44'), 'must tag encryption=nip44');
    assert.equal(syncedEvent.content.includes('metropolis'), false, 'payload must be encrypted (theme leaked in plaintext)');
    assert.equal(syncedEvent.content.includes('Cheers from Browser A!'), false, 'payload must be encrypted (zap message leaked in plaintext)');

    // Silent settings sync must NOT spam Recent activity.
    const activity = (await browserA.message({ type: 'SIDECAR_GET_ACTIVITY' })).result;
    const noisy = (activity || []).filter((a) => a.kind === 30078);
    assert.equal(noisy.length, 0, 'silent settings sync publishes must not appear in Recent activity');

    // 4. Test "Remove from relays" on Browser A after capturing syncedEvent for Browser B.
    assert.ok(await browserA.evaluate(click('#settings-sync-delete')), 'Remove from relays button did not open modal');
    await browserA.waitFor(`!!document.querySelector('#modal .danger')`, 3000);
    assert.ok(await browserA.evaluate(click('#modal .danger')), 'Confirm remove did not click');

    const waitTombstone = async () => {
      const end = Date.now() + 8000;
      while (Date.now() < end) {
        const tomb = browserA.relay.events.find((e) => e.kind === 30078 && e.pubkey === me && e.content === '' && e.tags.some((tg) => tg[0] === 'd' && tg[1] === 'sidecar:settings'));
        if (tomb) return tomb;
        await sleep(100);
      }
      return null;
    };
    const tomb = await waitTombstone();
    assert.ok(tomb, 'Remove from relays should publish an empty kind:30078 tombstone');
    const delReq = browserA.relay.events.find((e) => e.kind === 5 && e.pubkey === me && e.tags.some((tg) => tg[0] === 'a' && tg[1] === '30078:' + me + ':sidecar:settings'));
    assert.ok(delReq, 'Remove from relays should also send a NIP-09 kind:5 deletion request');

    // Local settings on Browser A must remain untouched after relay removal.
    const localAfterDel = (await browserA.message({ type: 'SIDECAR_GET_SETTINGS' })).result;
    assert.equal(localAfterDel.themeBy[me], 'metropolis');
    assert.equal(localAfterDel.zapMessageBy[me], 'Cheers from Browser A!');
  } finally {
    browserA.close();
  }

  // 3. Brand-new Browser B instance with the same key restores everything automatically from the relay!
  let browserB;
  try {
    browserB = await startExtension();
  } catch (e) {
    if (e.skip) return t.skip(e.message);
    throw e;
  }

  try {
    const me = browserB.me;
    // Clear fixture sync metadata so Browser B boots as a genuine fresh browser login.
    await browserB.evaluate(`new Promise((res) => chrome.storage.local.remove('sidecar_settings_sync', res))`);
    // Seed Browser B's relay with the exact NIP-44 event published by Browser A.
    browserB.relay.events.push(syncedEvent);
    // Boot Browser B's panel -> pullSettingsSync runs automatically on unlocked boot.
    await browserB.reload();

    await browserB.waitFor(`document.documentElement.dataset.theme === 'metropolis'`, 10000);

    const restored = (await browserB.message({ type: 'SIDECAR_GET_SETTINGS' })).result;
    assert.equal(restored.themeBy[me], 'metropolis', 'theme should restore on Browser B');
    assert.equal(restored.zapDefaultBy[me], 100, 'default zap amount should restore on Browser B');
    assert.equal(restored.zapMessageBy[me], 'Cheers from Browser A!', 'default zap message should restore on Browser B');
    assert.equal(restored.fiatCurrency, 'EUR', 'fiat currency should restore on Browser B');
    assert.equal(restored.showClientTag, false, 'showClientTag should restore on Browser B');
    assert.equal(restored.replyMode, 'panel', 'replyMode should restore on Browser B');
    assert.equal(restored.replyInOverlay, false, 'replyInOverlay should stay in sync with replyMode');
    assert.ok(restored.customClients && restored.customClients['custom:myclient.example'], 'custom client should restore on Browser B');
    assert.equal(restored.customClients['custom:myclient.example'].label, 'My Client');

    // Local-only fields must NOT have synced across browsers!
    assert.equal(restored.panelZoom, undefined, 'panelZoom must remain device-local');
    assert.equal(restored.autoZapBy && restored.autoZapBy[me], undefined, 'Auto Zaps must remain device-local');

    // Quick-reaction emoji usage should also restore.
    const reactionUse = await browserB.evaluate(`new Promise((res) => chrome.storage.local.get('sidecar_reaction_use:' + ${JSON.stringify(me)}, (g) => res(g['sidecar_reaction_use:' + ${JSON.stringify(me)}])))`);
    assert.deepEqual(reactionUse, { '🔥': { n: 7, at: 1700000123 } }, 'reactionUse should restore on Browser B');

    assert.deepEqual(browserB.errors, [], 'Browser B should restore cleanly with zero runtime errors');
  } finally {
    browserB.close();
  }
});
