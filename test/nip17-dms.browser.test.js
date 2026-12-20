'use strict';

// END-TO-END NIP-17 / NIP-59 PRIVATE DIRECT MESSAGES against the REAL Chrome extension:
//   - Silent NIP-42 AUTH (kind 22242) on a private DM inbox relay with zero approval popup
//   - Publishing own kind:10050 DM inbox relays via the UI modal
//   - Receiving incoming NIP-17 gift wraps (kind 1059) -> unread badge -> thread decrypt -> read clears badge
//   - Strict rejection of impersonated/tampered gift wraps (never rendered)
//   - Sending a reply -> publishes encrypted recipient wrap + self-copy wrap (distinct ephemeral keys,
//     no NIP-70 '-' tag, no plaintext on relay, both decryptable by their intended parties)
//   - Strictly internal scrolling inside #dm-message-list with pinned header and composer
//   - Encrypted-at-rest persistence (sidecar_dms_enc) across sidepanel reload with zero plaintext in storage
//   - Clean state teardown on lock and strict per-account isolation across account switches

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');
const { startNip42Relay } = require('./manual/nip42-relay');

const ROOT = path.join(__dirname, '..');
const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const click = (selector) =>
  `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.click(); return true; })()`;

async function until(fn, ms = 15000, label = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(150);
  }
  throw new Error('timed out waiting for: ' + label);
}

const getState = (port) => new Promise((resolve, reject) => {
  http.get('http://127.0.0.1:' + port + '/state', (r) => {
    let b = '';
    r.on('data', (d) => { b += d; });
    r.on('end', () => resolve(JSON.parse(b)));
  }).on('error', reject);
});

function loadNip17Helper() {
  const ctx = vm.createContext({
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    URL,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Uint8Array,
    Uint32Array,
  });
  ctx.self = ctx;
  ctx.window = ctx;
  ctx.globalThis = ctx;
  for (const file of ['nostr-tools.js', 'relay-policy.js', 'nip17.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
  }
  const parseInRealm = vm.runInContext('JSON.parse', ctx);
  const bytesFromHex = (hex) => Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));
  const plain = (v) => JSON.parse(JSON.stringify(v));
  return {
    NT: ctx.NostrTools,
    NIP17: ctx.SidecarNip17,
    bytesFromHex,
    inRealm: (v) => parseInRealm(JSON.stringify(v)),
    plain,
  };
}

test('NIP-17 DMs end-to-end: NIP-42 AUTH, receive/reject, send + self-copy, scroll, encrypted reload, lock & switch isolation', opts, async (t) => {
  const relay = await startNip42Relay();
  let x;
  try {
    x = await startExtension();
  } catch (e) {
    relay.close();
    if (e.skip) return t.skip(e.message);
    throw e;
  }

  try {
    const { NIP17, bytesFromHex, inRealm, plain } = loadNip17Helper();
    const skMe = bytesFromHex(_internals.SK.me);
    const skBea = bytesFromHex(_internals.SK.bea);
    const skCal = bytesFromHex(_internals.SK.cal);
    const now = Math.floor(Date.now() / 1000);

    // Point the account's configured relay to the NIP-42 private relay.
    await x.message({ type: 'SIDECAR_SET_RELAYS', relays: { [relay.url]: { read: true, write: true } } });

    // Seed Bea's kind:10050 DM relay list and kind:0 profile on the test relay.
    relay.put(inRealm(x.nt.sign({
      kind: 10050,
      created_at: now - 30,
      tags: [['relay', relay.url]],
      content: '',
    }, 'bea')));
    relay.put(inRealm(x.nt.sign({
      kind: 0,
      created_at: now - 30,
      tags: [],
      content: JSON.stringify({ name: 'Bea', about: 'Testing private DMs' }),
    }, 'bea')));

    // Seed one legitimate NIP-17 DM from Bea to Me.
    const beaIncoming = NIP17.buildDirectMessageWraps({
      senderPrivBytes: skBea,
      senderPubkey: x.bea,
      recipientPubkeys: [x.me],
      content: 'Hello from Bea over NIP-17!',
      createdAt: now - 20,
      now,
    });
    relay.put(inRealm(plain(beaIncoming.recipientWraps[0].wrap)));

    // Seed one forged/impersonated gift wrap: Cal signs a seal claiming rumor.pubkey === Bea.
    const forgedRumor = NIP17.createRumor({
      senderPubkey: x.bea,
      recipientPubkeys: [x.me],
      content: 'FORGED IMPERSONATION MESSAGE',
      createdAt: now - 15,
    });
    const forgedSeal = NIP17.createSeal(forgedRumor, skCal, x.me, { now });
    const forgedWrap = NIP17.createGiftWrap(forgedSeal, x.me, { now });
    relay.put(inRealm(plain(forgedWrap)));

    // Reload panel so boot connects to the NIP-42 relay, silently AUTH's, and subscribes to kind:1059.
    await x.reload();

    // 1. Silent NIP-42 AUTH succeeded with zero approval popup, and unread badge shows "1".
    await x.waitFor(`(() => {
      const b = document.querySelector('#dm-btn .dm-badge');
      return b && !b.classList.contains('hidden') && b.textContent.trim() === '1';
    })()`, 15000);

    const authState = await getState(relay.port);
    assert.ok(
      authState.log.some((l) => l.kind === 'auth' && /accepted/.test(l.text)),
      'relay should have accepted NIP-42 AUTH: ' + JSON.stringify(authState.log)
    );
    assert.deepEqual(authState.authed, [x.me]);
    assert.equal(
      await x.evaluate(`document.getElementById('view-approval') && !document.getElementById('view-approval').classList.contains('hidden')`),
      false,
      'NIP-42 AUTH on DM relay must not raise an approval card'
    );

    // 2. Open DM inbox via #dm-btn: legitimate message is shown, forged impersonation is absent.
    assert.ok(await x.evaluate(click('#dm-btn')));
    await x.waitFor(`!document.getElementById('view-dms').classList.contains('hidden')`);
    await x.waitFor(`document.getElementById('dm-thread-list').innerText.includes('Hello from Bea over NIP-17!')`);
    const inboxText = await x.evaluate(`document.getElementById('view-dms').innerText`);
    assert.ok(!inboxText.includes('FORGED IMPERSONATION MESSAGE'), 'impersonated gift wrap must never render');

    // 3. Configure & publish own kind:10050 DM inbox relay via UI modal.
    assert.ok(await x.evaluate(click('#dm-relays-btn')));
    await x.waitFor(`!!document.getElementById('dm-relay-url-input')`);
    await x.evaluate(`(() => {
      const inp = document.getElementById('dm-relay-url-input');
      inp.value = ${JSON.stringify(relay.url)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('dm-relay-add-btn').click();
    })()`);
    await x.waitFor(`document.querySelector('#modal .dm-relays-list').innerText.includes(${JSON.stringify(relay.url)})`);
    assert.ok(await x.evaluate(click('#dm-relays-save-btn')));
    const published10050 = await until(
      () => relay.events().find((e) => e.kind === 10050 && e.pubkey === x.me),
      15000,
      'own kind:10050 DM relay list on relay'
    );
    assert.ok(
      published10050.tags.some((tg) => tg[0] === 'relay' && tg[1] === relay.url),
      'published kind:10050 should list the configured DM inbox relay'
    );
    // Wait for modal to close automatically after publish.
    await x.waitFor(`document.getElementById('modal-overlay').classList.contains('hidden')`, 10000);

    // 4. Open Bea's thread -> decrypted plaintext visible & unread badge clears.
    assert.ok(await x.evaluate(click('#dm-thread-list .dm-thread-row')));
    await x.waitFor(`!document.getElementById('dm-thread-pane').classList.contains('hidden')`);
    await x.waitFor(`document.getElementById('dm-message-list').innerText.includes('Hello from Bea over NIP-17!')`);
    await x.waitFor(`document.querySelector('#dm-btn .dm-badge').classList.contains('hidden')`, 5000);

    // 5. Send a reply -> verify recipient wrap + self-copy wrap on relay, no plaintext, no NIP-70 '-' tag.
    const wrapsBefore = new Set(relay.events().filter((e) => e.kind === 1059).map((e) => e.id));
    await x.evaluate(`(() => {
      const inp = document.getElementById('dm-input');
      inp.value = 'Reply back to Bea securely!';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('dm-composer').requestSubmit();
    })()`);

    await x.waitFor(`document.getElementById('dm-message-list').innerText.includes('Reply back to Bea securely!')`);
    const newWraps = await until(() => {
      const added = relay.events().filter((e) => e.kind === 1059 && !wrapsBefore.has(e.id));
      return added.length >= 2 ? added : null;
    }, 15000, 'recipient + self gift wraps published to relay');

    const toBea = newWraps.find((e) => e.tags.some((tg) => tg[0] === 'p' && tg[1] === x.bea));
    const toSelf = newWraps.find((e) => e.tags.some((tg) => tg[0] === 'p' && tg[1] === x.me));
    assert.ok(toBea, 'missing recipient kind:1059 gift wrap for Bea');
    assert.ok(toSelf, 'missing self-copy kind:1059 gift wrap for Me');
    assert.notEqual(toBea.pubkey, x.me, 'recipient wrap must use ephemeral pubkey');
    assert.notEqual(toSelf.pubkey, x.me, 'self wrap must use ephemeral pubkey');
    assert.notEqual(toBea.pubkey, toSelf.pubkey, 'recipient and self wraps must use distinct ephemeral pubkeys');
    assert.ok(!toBea.tags.some((tg) => tg[0] === '-'), 'recipient wrap must NOT have NIP-70 "-" tag');
    assert.ok(!toSelf.tags.some((tg) => tg[0] === '-'), 'self wrap must NOT have NIP-70 "-" tag');
    assert.ok(!toBea.content.includes('Reply back to Bea'), 'recipient wrap content must be encrypted');
    assert.ok(!toSelf.content.includes('Reply back to Bea'), 'self wrap content must be encrypted');

    // Verify independent NIP-17 unwrap by Bea (recipient wrap) and by Me (self-copy wrap).
    const beaDecrypted = NIP17.unwrapGiftWrap(inRealm(plain(toBea)), skBea, x.bea);
    assert.equal(beaDecrypted.pubkey, x.me);
    assert.equal(beaDecrypted.content, 'Reply back to Bea securely!');

    const selfDecrypted = NIP17.unwrapGiftWrap(inRealm(plain(toSelf)), skMe, x.me);
    assert.equal(selfDecrypted.pubkey, x.me);
    assert.equal(selfDecrypted.content, 'Reply back to Bea securely!');
    assert.equal(selfDecrypted.id, beaDecrypted.id, 'both wraps share canonical kind:14 rumor id');

    // 6. Verify encrypted-at-rest storage (no plaintext in chrome.storage.local) and persistence across reload.
    await sleep(500); // allow debounced persistDmStore to flush
    const storageDump = await x.evaluate(`new Promise((res) => chrome.storage.local.get(null, (all) => res(JSON.stringify(all))))`);
    assert.ok(storageDump.includes('sidecar_dms_enc'), 'encrypted DM store key sidecar_dms_enc must be persisted');
    assert.ok(!storageDump.includes('Hello from Bea over NIP-17!'), 'incoming DM plaintext must NEVER appear unencrypted in chrome.storage.local');
    assert.ok(!storageDump.includes('Reply back to Bea securely!'), 'outgoing DM plaintext must NEVER appear unencrypted in chrome.storage.local');

    await x.reload();
    assert.ok(await x.evaluate(click('#dm-btn')));
    await x.waitFor(`!document.getElementById('view-dms').classList.contains('hidden')`);
    await x.waitFor(`document.getElementById('dm-thread-list').innerText.includes('Reply back to Bea securely!')`);
    assert.ok(await x.evaluate(click('#dm-thread-list .dm-thread-row')));
    await x.waitFor(`document.getElementById('dm-message-list').innerText.includes('Hello from Bea over NIP-17!')`);
    await x.waitFor(`document.getElementById('dm-message-list').innerText.includes('Reply back to Bea securely!')`);

    // 7. Internal scroll geometry check: seed 18 more messages so #dm-message-list overflows,
    //    verify header and composer stay pinned inside viewport and only #dm-message-list scrolls.
    for (let i = 1; i <= 18; i++) {
      const extra = NIP17.buildDirectMessageWraps({
        senderPrivBytes: skBea,
        senderPubkey: x.bea,
        recipientPubkeys: [x.me],
        content: `Scroll check message #${i} — keeping header and composer pinned cleanly.`,
        createdAt: now + i,
        now: now + i,
      });
      relay.put(inRealm(plain(extra.recipientWraps[0].wrap)));
    }
    // Go back to inbox to trigger refresh, then reopen thread (or refresh right from sub).
    assert.ok(await x.evaluate(click('#dm-thread-back')));
    await x.waitFor(`!document.getElementById('dm-inbox-pane').classList.contains('hidden')`);
    assert.ok(await x.evaluate(click('#dm-refresh-btn')));
    await x.waitFor(`document.getElementById('dm-thread-list').innerText.includes('Scroll check message #18')`, 15000);
    assert.ok(await x.evaluate(click('#dm-thread-list .dm-thread-row')));
    await x.waitFor(`document.getElementById('dm-message-list').innerText.includes('Scroll check message #18')`);

    const geom = await x.evaluate(`(() => {
      const list = document.getElementById('dm-message-list');
      const header = document.querySelector('#dm-thread-pane .dm-thread-header');
      const composer = document.getElementById('dm-composer');
      const lr = list.getBoundingClientRect();
      const hr = header.getBoundingClientRect();
      const cr = composer.getBoundingClientRect();
      return {
        scrollHeight: list.scrollHeight,
        clientHeight: list.clientHeight,
        scrollTop: list.scrollTop,
        docScrollTop: document.documentElement.scrollTop,
        innerHeight: window.innerHeight,
        headerTop: hr.top,
        headerBottom: hr.bottom,
        listTop: lr.top,
        listBottom: lr.bottom,
        composerTop: cr.top,
        composerBottom: cr.bottom,
      };
    })()`);
    assert.ok(geom.scrollHeight > geom.clientHeight, 'message list should overflow internally: ' + JSON.stringify(geom));
    assert.ok(geom.scrollTop > 0, 'message list should auto-scroll to newest messages: ' + JSON.stringify(geom));
    assert.equal(geom.docScrollTop, 0, 'document root must not scroll when DM list scrolls');
    assert.ok(geom.headerTop >= -1 && geom.headerBottom <= geom.listTop + 2, 'thread header must remain pinned above list: ' + JSON.stringify(geom));
    assert.ok(geom.composerTop >= geom.listBottom - 2 && geom.composerBottom <= geom.innerHeight + 2, 'composer must remain pinned inside viewport below list: ' + JSON.stringify(geom));

    // 8. Visit peer profile from thread header -> Profile Peek Sheet opens -> Message button returns to thread.
    assert.ok(await x.evaluate(click('#dm-thread-peer')));
    await x.waitFor(`!document.getElementById('modal-overlay').classList.contains('hidden') && document.getElementById('modal').innerText.includes('Bea')`, 10000);
    await x.waitFor(`!!document.querySelector('#modal .peek-dm-btn')`, 5000);
    assert.ok(await x.evaluate(click('#modal .peek-dm-btn')));
    await x.waitFor(`document.getElementById('modal-overlay').classList.contains('hidden')`, 5000);
    await x.waitFor(`!document.getElementById('dm-thread-pane').classList.contains('hidden')`, 5000);

    // 9. Hide conversation via thread overflow menu -> disappears from main inbox, appears under Hidden & blocked, unhide restores it.
    assert.ok(await x.evaluate(click('#dm-thread-more-btn')));
    await x.waitFor(`!document.getElementById('dm-thread-menu').classList.contains('hidden')`, 5000);
    assert.ok(await x.evaluate(click('#dm-thread-menu [data-dm-action="hide"]')));
    await x.waitFor(`!document.getElementById('dm-inbox-pane').classList.contains('hidden')`, 5000);
    await x.waitFor(`!!document.getElementById('dm-hidden-toggle') && document.querySelectorAll('#dm-thread-list > .dm-thread-row-wrap').length === 0`, 5000);
    assert.ok(await x.evaluate(click('#dm-hidden-toggle')));
    await x.waitFor(`!!document.querySelector('#dm-hidden-list .dm-thread-row')`, 5000);
    assert.ok(await x.evaluate(click('#dm-hidden-list .dm-row-more-btn')));
    await x.waitFor(`!!document.querySelector('#dm-hidden-list [data-dm-action="unhide"]')`, 5000);
    assert.ok(await x.evaluate(click('#dm-hidden-list [data-dm-action="unhide"]')));
    await x.waitFor(`document.querySelectorAll('#dm-thread-list > .dm-thread-row-wrap').length === 1 && !document.getElementById('dm-hidden-toggle')`, 5000);

    // 10. Block user via inbox row menu -> publishes NIP-51 kind:10000 mute, moves thread to Hidden & blocked,
    //     suppresses unread badge for new incoming messages, and unblocking restores the thread.
    assert.ok(await x.evaluate(click('#dm-thread-list > .dm-thread-row-wrap .dm-row-more-btn')));
    await x.waitFor(`!!document.querySelector('#dm-thread-list [data-dm-action="block"]')`, 5000);
    assert.ok(await x.evaluate(click('#dm-thread-list [data-dm-action="block"]')));
    await until(() => relay.events().find((e) => e.kind === 10000 && e.pubkey === x.me), 15000, 'NIP-51 kind:10000 mute list published');
    await x.waitFor(`!!document.getElementById('dm-hidden-toggle') && document.querySelectorAll('#dm-thread-list > .dm-thread-row-wrap').length === 0`, 10000);

    // Send another DM from blocked Bea -> badge stays hidden and inbox stays clean.
    const blockedMsg = NIP17.buildDirectMessageWraps({
      senderPrivBytes: skBea,
      senderPubkey: x.bea,
      recipientPubkeys: [x.me],
      content: 'Message while blocked should stay quiet',
      createdAt: now + 50,
      now: now + 50,
    });
    relay.put(inRealm(plain(blockedMsg.recipientWraps[0].wrap)));
    assert.ok(await x.evaluate(click('#dm-refresh-btn')));
    await sleep(800);
    assert.equal(await x.evaluate(`document.querySelector('#dm-btn .dm-badge').classList.contains('hidden')`), true, 'blocked sender must not trigger unread DM badge');

    // Open Blocked thread from drawer -> verify blocked banner -> Unblock restores thread to main inbox.
    assert.ok(await x.evaluate(click('#dm-hidden-toggle')));
    await x.waitFor(`!!document.querySelector('#dm-hidden-list .dm-thread-row')`, 5000);
    assert.ok(await x.evaluate(click('#dm-hidden-list .dm-thread-row')));
    await x.waitFor(`!document.getElementById('dm-blocked-banner').classList.contains('hidden')`, 5000);
    assert.ok(await x.evaluate(click('#dm-blocked-banner button')));
    await x.waitFor(`document.getElementById('dm-blocked-banner').classList.contains('hidden')`, 15000);

    // 11. Topbar + tab-bar Search layout check: closing DMs keeps #dm-btn inline with no overflow at 360px
    //     and #search-btn in <nav class="tabs"> opens #search-bar cleanly.
    assert.ok(await x.evaluate(click('#dm-thread-close')));
    await x.waitFor(`!document.getElementById('view-main').classList.contains('hidden')`, 5000);
    const barState = await x.evaluate(`(() => {
      const dm = document.getElementById('dm-btn');
      const more = document.getElementById('topbar-more-btn');
      const search = document.getElementById('search-btn');
      return {
        dmInTopbar: !!dm && dm.closest('.topbar-actions') !== null && !dm.closest('#topbar-more-menu'),
        moreHidden: !!more && more.classList.contains('hidden'),
        searchInTabs: !!search && search.closest('nav.tabs') !== null,
      };
    })()`);
    assert.equal(barState.dmInTopbar, true, 'DM button should stay inline in the topbar at 360px');
    assert.equal(barState.moreHidden, true, 'topbar overflow button should remain hidden at 360px');
    assert.equal(barState.searchInTabs, true, 'search button should sit in the tab bar');
    assert.ok(await x.evaluate(click('#search-btn')));
    await x.waitFor(`!document.getElementById('search-bar').classList.contains('hidden')`, 5000);
    assert.ok(await x.evaluate(click('#search-close')));

    // 12. Lock teardown: locking clears rendered DM DOM and hides #view-dms and badge.
    await x.message({ type: 'SIDECAR_LOCK' });
    await x.waitFor(`!document.getElementById('view-lock').classList.contains('hidden')`, 10000);
    const lockedDom = await x.evaluate(`({
      dmViewHidden: document.getElementById('view-dms').classList.contains('hidden'),
      threadListHtml: document.getElementById('dm-thread-list').innerHTML,
      msgListHtml: document.getElementById('dm-message-list').innerHTML,
      badgeHidden: document.querySelector('#dm-btn .dm-badge').classList.contains('hidden'),
    })`);
    assert.equal(lockedDom.dmViewHidden, true, '#view-dms must close on lock');
    assert.equal(lockedDom.threadListHtml, '', '#dm-thread-list DOM must be cleared on lock');
    assert.equal(lockedDom.msgListHtml, '', '#dm-message-list DOM must be cleared on lock');
    assert.equal(lockedDom.badgeHidden, true, 'unread DM badge must be hidden on lock');

    // 9. Account switch isolation: unlock via UI, add Cal, switch to Cal -> zero threads/messages from Me.
    await x.evaluate(`(() => {
      const inp = document.getElementById('unlock-pin');
      inp.value = ${JSON.stringify(_internals.PIN)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('unlock-form').requestSubmit();
    })()`);
    await x.waitFor(`!document.getElementById('view-main').classList.contains('hidden')`, 10000);
    const addedCal = await x.message({ type: 'SIDECAR_ADD_ACCOUNT', secret: _internals.SK.cal, name: 'Cal' });
    assert.ok(addedCal && addedCal.ok, 'adding Cal account failed: ' + JSON.stringify(addedCal));
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.cal });
    await x.reload();
    assert.ok(await x.evaluate(click('#dm-btn')));
    await x.waitFor(`!document.getElementById('view-dms').classList.contains('hidden')`);
    await sleep(400);
    const calInboxText = await x.evaluate(`document.getElementById('dm-thread-list').innerText`);
    assert.ok(!calInboxText.includes('Hello from Bea over NIP-17!'), 'Cal must never see Me\'s DM threads');
    assert.ok(!calInboxText.includes('Reply back to Bea securely!'), 'Cal must never see Me\'s sent messages');
    assert.equal(
      await x.evaluate(`document.querySelector('#dm-btn .dm-badge').classList.contains('hidden')`),
      true,
      'Cal should have no unread DM badge'
    );

    // Switch back to Me -> Me's DM history is restored.
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    await x.reload();
    assert.ok(await x.evaluate(click('#dm-btn')));
    await x.waitFor(`!document.getElementById('view-dms').classList.contains('hidden')`);
    await x.waitFor(`document.getElementById('dm-thread-list').innerText.includes('Message while blocked should stay quiet')`, 10000);

    assert.deepEqual(x.errors, [], 'unexpected runtime errors in sidepanel: ' + JSON.stringify(x.errors));
  } finally {
    x.close();
    relay.close();
  }
});

test('NIP-17 DMs UX: Mark all read + WCAG pill contrast, rich links/tags/mentions, click-to-view media & OG previews, connected composer, and clean failure UX', opts, async (t) => {
  const relay = await startNip42Relay();
  let x;
  try {
    x = await startExtension();
  } catch (e) {
    relay.close();
    if (e.skip) return t.skip(e.message);
    throw e;
  }

  try {
    const { NT, NIP17, bytesFromHex, inRealm, plain } = loadNip17Helper();
    const skMe = bytesFromHex(_internals.SK.me);
    const skBea = bytesFromHex(_internals.SK.bea);
    const skCal = bytesFromHex(_internals.SK.cal);
    const now = Math.floor(Date.now() / 1000);

    // Point the account's configured relay to the NIP-42 private relay and switch to Borealis theme.
    await x.message({ type: 'SIDECAR_SET_RELAYS', relays: { [relay.url]: { read: true, write: true } } });
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { theme: 'borealis' } });

    // Seed profiles and kind:10050 DM relays on the live relay.
    relay.put(inRealm(x.nt.sign({
      kind: 0, created_at: now - 100, tags: [],
      content: JSON.stringify({ name: 'Bea' }),
    }, 'bea')));
    relay.put(inRealm(x.nt.sign({
      kind: 0, created_at: now - 100, tags: [],
      content: JSON.stringify({ name: 'Cal' }),
    }, 'cal')));
    relay.put(inRealm(x.nt.sign({
      kind: 10050, created_at: now - 50,
      tags: [['relay', relay.url]],
      content: '',
    }, 'me')));
    relay.put(inRealm(x.nt.sign({
      kind: 10050, created_at: now - 50,
      tags: [['relay', relay.url]],
      content: '',
    }, 'bea')));

    // Send 2 unread DMs from Bea & Cal BEFORE reload so boot subscribes and decrypts both.
    const calNpub = NT.nip19.npubEncode(x.cal);
    const richContent = `Check https://sidecar.top/guide with #nostr and nostr:${calNpub}\nhttps://image.nostr.build/secret.png`;
    const richRumorBase = inRealm({
      pubkey: x.bea,
      created_at: now - 5,
      kind: NIP17.KIND_DM,
      tags: [['p', x.me], ['t', 'bitcoin']],
      content: richContent,
    });
    const richRumor = inRealm({ ...plain(richRumorBase), id: NT.getEventHash(richRumorBase) });
    const richSeal = NIP17.createSeal(richRumor, skBea, x.me, { now: now - 5 });
    const richWrap = NIP17.createGiftWrap(richSeal, x.me, { now: now - 5 });
    relay.put(inRealm(plain(richWrap)));

    const calWrap = NIP17.buildDirectMessageWraps({
      senderPrivBytes: skCal,
      senderPubkey: x.cal,
      recipientPubkeys: [x.me],
      content: 'Second unread thread from Cal',
      createdAt: now - 2,
      now: now - 2,
    });
    relay.put(inRealm(plain(calWrap.recipientWraps[0].wrap)));

    await x.reload();

    // Intercept SIDECAR_FETCH_OG in the sidepanel so OG link preview rendering is deterministic.
    await x.evaluate(`(() => {
      const orig = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (msg, cb) => {
        if (msg && msg.type === 'SIDECAR_FETCH_OG' && msg.url === 'https://sidecar.top/guide') {
          const res = {
            ok: true,
            result: {
              site: 'Sidecar',
              title: 'NIP-17 Private Messaging Guide',
              description: 'End-to-end encrypted direct messages in Sidecar.',
              image: 'https://example.test/og-thumb.png',
            },
          };
          if (typeof cb === 'function') { setTimeout(() => cb(res), 0); return; }
          return Promise.resolve(res);
        }
        return orig(msg, cb);
      };
    })()`);

    // 1. Open DM inbox -> check unread pill WCAG AA contrast (>= 4.5:1) on Borealis & test Mark all read.
    assert.ok(await x.evaluate(click('#dm-btn')));
    await x.waitFor(`!document.getElementById('view-dms').classList.contains('hidden')`);
    await x.waitFor(`document.querySelectorAll('#dm-thread-list .dm-unread-pill').length === 2`, 15000);
    await x.waitFor(`!document.getElementById('dm-mark-all-read-btn').classList.contains('hidden')`, 5000);

    const contrast = await x.evaluate(`(() => {
      const pill = document.querySelector('#dm-thread-list .dm-unread-pill');
      const cs = getComputedStyle(pill);
      const parse = (s) => (s.match(/\\d+(\\.\\d+)?/g) || [0, 0, 0]).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => {
        const f = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const l1 = lum(parse(cs.color));
      const l2 = lum(parse(cs.backgroundColor));
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      return { color: cs.color, bg: cs.backgroundColor, ratio };
    })()`);
    assert.ok(contrast.ratio >= 4.5, 'dm-unread-pill must pass WCAG AA 4.5:1 on Borealis: ' + JSON.stringify(contrast));

    assert.ok(await x.evaluate(click('#dm-mark-all-read-btn')));
    await x.waitFor(`document.querySelectorAll('#dm-thread-list .dm-unread-pill').length === 0`, 5000);
    assert.equal(await x.evaluate(`document.getElementById('dm-mark-all-read-btn').classList.contains('hidden')`), true, 'Mark all read should hide once unread count is 0');
    assert.equal(await x.evaluate(`document.querySelector('#dm-btn .dm-badge').classList.contains('hidden')`), true, 'Topbar DM badge should clear after Mark all read');

    // 1b. Open the inbox row overflow menu -> verify transparent icon-btn trigger and compact 15px menu icons.
    const rowMenuCheck = await x.evaluate(`(() => {
      const btn = document.querySelector('#dm-thread-list .dm-row-more-btn');
      if (!btn) return null;
      const btnBg = getComputedStyle(btn).backgroundColor;
      const btnSvg = btn.querySelector('svg')?.getBoundingClientRect();
      btn.click();
      const menu = btn.parentElement.querySelector('.dm-action-menu');
      const menuRect = menu ? menu.getBoundingClientRect() : null;
      const svgs = menu ? [...menu.querySelectorAll('.dm-action-item svg')].map((s) => {
        const r = s.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      }) : [];
      btn.click(); // close again
      return {
        hasIconBtn: btn.classList.contains('icon-btn'),
        btnBg,
        btnSvgW: btnSvg ? Math.round(btnSvg.width) : 0,
        menuW: menuRect ? Math.round(menuRect.width) : 0,
        menuH: menuRect ? Math.round(menuRect.height) : 0,
        svgs,
      };
    })()`);
    assert.ok(rowMenuCheck && rowMenuCheck.hasIconBtn, 'dm-row-more-btn should wear icon-btn class');
    assert.equal(rowMenuCheck.btnBg, 'rgba(0, 0, 0, 0)', 'dm-row-more-btn resting background should be transparent');
    assert.ok(rowMenuCheck.btnSvgW >= 14 && rowMenuCheck.btnSvgW <= 18, 'dm-row-more-btn svg should be ~16px: ' + JSON.stringify(rowMenuCheck));
    assert.ok(rowMenuCheck.svgs.length >= 3, 'action menu should render icons');
    for (const s of rowMenuCheck.svgs) {
      assert.ok(s.w >= 13 && s.w <= 17 && s.h >= 13 && s.h <= 17, 'dm-action-item svg must stay ~15px: ' + JSON.stringify(rowMenuCheck));
    }
    assert.ok(rowMenuCheck.menuH > 80 && rowMenuCheck.menuH <= 220, 'dm-action-menu height should stay compact: ' + JSON.stringify(rowMenuCheck));

    // 1c. Inbox message preview must resolve nostr:npub mentions to @username (never raw nostr:npub1...).
    await x.waitFor(`(() => {
      const row = [...document.querySelectorAll('#dm-thread-list .dm-thread-row')]
        .find((r) => r.innerText.includes('Bea'));
      const snip = row?.querySelector('.dm-row-snippet')?.textContent || '';
      return snip.includes('@Cal') && !snip.includes('nostr:npub1');
    })()`, 10000);

    // 2 & 3. Open Bea's rich thread -> verify hashtags, links, mentions, working OG link preview,
    //        AND explicit click-to-view privacy gates for attached & preview images.
    assert.ok(await x.evaluate(`(() => {
      const row = [...document.querySelectorAll('#dm-thread-list .dm-thread-row')]
        .find((r) => r.innerText.includes('Bea'));
      if (!row) return false;
      row.click();
      return true;
    })()`));
    await x.waitFor(`!document.getElementById('dm-thread-pane').classList.contains('hidden')`);
    await x.waitFor(`document.querySelector('#dm-message-list .dm-link-card .link-card-title')?.textContent === 'NIP-17 Private Messaging Guide'`, 10000);

    const richBefore = await x.evaluate(`(() => {
      const bubble = document.querySelector('#dm-message-list .dm-bubble');
      return {
        links: [...bubble.querySelectorAll('a.dm-link')].map((a) => a.href),
        hashtags: [...bubble.querySelectorAll('button.dm-hashtag')].map((b) => b.dataset.tag),
        mentions: [...bubble.querySelectorAll('button.dm-mention')].map((b) => b.dataset.pubkey),
        mediaGates: bubble.querySelectorAll('.dm-media-gate').length,
        ogImgGate: !!bubble.querySelector('.dm-link-card-img-gate'),
        imgCount: bubble.querySelectorAll('img').length,
        videoCount: bubble.querySelectorAll('video').length,
        cardTitle: bubble.querySelector('.dm-link-card .link-card-title')?.textContent || '',
      };
    })()`);
    assert.deepEqual(richBefore.links, ['https://sidecar.top/guide']);
    assert.deepEqual(richBefore.hashtags, ['nostr', 'bitcoin']);
    assert.deepEqual(richBefore.mentions, [x.cal]);
    assert.equal(richBefore.mediaGates, 1, 'attached image URL must render a click-to-view gate');
    assert.equal(richBefore.ogImgGate, true, 'OG link preview image must also be gated behind explicit click');
    assert.equal(richBefore.imgCount, 0, 'ZERO images may auto-load in a DM before user explicitly chooses to view them');
    assert.equal(richBefore.videoCount, 0);
    assert.equal(richBefore.cardTitle, 'NIP-17 Private Messaging Guide');

    // Click View image -> attached image loads with referrerpolicy="no-referrer", then Hide image collapses it.
    assert.ok(await x.evaluate(click('#dm-message-list .dm-media-gate .dm-media-reveal-btn')));
    await x.waitFor(`!!document.querySelector('#dm-message-list img.dm-media-img')`, 5000);
    const revealedImg = await x.evaluate(`(() => {
      const img = document.querySelector('#dm-message-list img.dm-media-img');
      return { src: img.src, referrerPolicy: img.referrerPolicy };
    })()`);
    assert.equal(revealedImg.src, 'https://image.nostr.build/secret.png');
    assert.equal(revealedImg.referrerPolicy, 'no-referrer');
    assert.ok(await x.evaluate(click('#dm-message-list .dm-media-hide-btn')));
    await x.waitFor(`!document.querySelector('#dm-message-list img.dm-media-img')`, 5000);

    // Click Show preview image -> OG thumbnail loads with referrerpolicy="no-referrer".
    assert.ok(await x.evaluate(click('#dm-message-list .dm-link-card-img-gate')));
    await x.waitFor(`!!document.querySelector('#dm-message-list img.dm-link-card-img')`, 5000);
    assert.equal(
      await x.evaluate(`document.querySelector('#dm-message-list img.dm-link-card-img').referrerPolicy`),
      'no-referrer'
    );

    // Clicking the @mention opens Cal's Profile Peek Sheet.
    assert.ok(await x.evaluate(click('#dm-message-list button.dm-mention')));
    await x.waitFor(`!document.getElementById('modal-overlay').classList.contains('hidden') && document.getElementById('modal').innerText.includes('Cal')`, 5000);
    assert.ok(await x.evaluate(click('#modal-overlay')));
    await x.waitFor(`document.getElementById('modal-overlay').classList.contains('hidden')`, 5000);

    // 4. Connected composer bar geometry matches .stream-chat-form (flush input + button, equal height, 0 inner radii).
    const composerGeom = await x.evaluate(`(() => {
      const inp = document.getElementById('dm-input');
      const btn = document.getElementById('dm-send-btn');
      const ir = inp.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      const ics = getComputedStyle(inp);
      const bcs = getComputedStyle(btn);
      return {
        gap: Math.abs(br.left - ir.right),
        heightDiff: Math.abs(br.height - ir.height),
        inputRightRadius: ics.borderTopRightRadius + '/' + ics.borderBottomRightRadius,
        btnLeftRadius: bcs.borderTopLeftRadius + '/' + bcs.borderBottomLeftRadius,
      };
    })()`);
    assert.ok(composerGeom.gap <= 1, 'DM send button must connect flush to textarea: ' + JSON.stringify(composerGeom));
    assert.ok(composerGeom.heightDiff <= 1, 'DM send button and textarea must share height: ' + JSON.stringify(composerGeom));
    assert.equal(composerGeom.inputRightRadius, '0px/0px');
    assert.equal(composerGeom.btnLeftRadius, '0px/0px');

    // 5. Failed delivery UX: shut down relay so send fails -> verify NO duplicate bubble,
    //    NO "saved as a draft" / "your note" copy, clean Retry + Dismiss buttons, and Dismiss clears error.
    relay.close();
    await x.evaluate(`(() => {
      const inp = document.getElementById('dm-input');
      inp.value = 'Testing failed DM UX';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('dm-composer').requestSubmit();
    })()`);
    await x.waitFor(`!!document.querySelector('#dm-message-list .dm-msg.is-failed')`, 25000);

    const failState = await x.evaluate(`(() => {
      const bubbles = [...document.querySelectorAll('#dm-message-list .dm-bubble')]
        .filter((b) => b.textContent.includes('Testing failed DM UX'));
      const errEl = document.getElementById('dm-send-error');
      const failed = document.querySelector('#dm-message-list .dm-msg.is-failed');
      return {
        matchingBubbles: bubbles.length,
        errVisible: !errEl.classList.contains('hidden'),
        errText: errEl.textContent,
        hasRetry: !!failed.querySelector('.dm-msg-retry'),
        hasDismiss: !!failed.querySelector('.dm-msg-dismiss'),
      };
    })()`);
    assert.equal(failState.matchingBubbles, 1, 'Failed DM must render once with no duplicate self-echo: ' + JSON.stringify(failState));
    assert.equal(failState.errVisible, true);
    assert.ok(!/saved as a draft|your note/i.test(failState.errText), 'DM error must never mention note drafts: ' + failState.errText);
    assert.equal(failState.hasRetry, true);
    assert.equal(failState.hasDismiss, true);

    // Dismiss removes the failed bubble and clears the error banner.
    assert.ok(await x.evaluate(click('#dm-message-list .dm-msg.is-failed .dm-msg-dismiss')));
    await x.waitFor(`!document.querySelector('#dm-message-list .dm-msg.is-failed')`, 5000);
    assert.equal(await x.evaluate(`document.getElementById('dm-send-error').classList.contains('hidden')`), true, 'Dismissing the only failed DM must clear #dm-send-error');

    assert.deepEqual(x.errors, [], 'unexpected runtime errors in sidepanel: ' + JSON.stringify(x.errors));
  } finally {
    x.close();
    try { relay.close(); } catch (_) {}
  }
});

