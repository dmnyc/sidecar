'use strict';

// "When a new version is available, it won't let you sign in." An update restarts the
// extension: the vault locks, and every open tab's content script is cut off. The worker
// injects a fresh copy into the tab (reconnectOpenTabs), and the cut-off copy stands aside
// for it (handOff in content.js), giving it two seconds to answer before telling the page
// "Sidecar was updated — reload this page".
//
// Two seconds is enough for a request Sidecar answers by itself, and never enough for the
// first one after an update: the vault is locked, so the answer waits on a PIN and a tap.
// The page was told to reload while the unlock card was still up, and the request the
// person then approved went nowhere.
//
// The update is the browser's own restart, not a fake: Extensions.loadUnpacked on the
// loaded path, which is what chrome://extensions' Reload does and what Chrome reports to
// the extension as an update. A real store update reaches the same state by the same
// restart.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');

// A copy of the extension, loaded from a folder of its own, so the test can raise its
// version and reload it: the update, as Chrome delivers one (onInstalled says 'update' and
// carries the version it came from). EXTENSION_ROOT still picks what is copied, to run the
// test against old code.
const SOURCE = process.env.EXTENSION_ROOT || path.join(__dirname, '..');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-update-'));
const SKIP = new Set(['.git', 'node_modules', 'test', 'dist', 'store', 'docs', 'screenshots', 'scripts']);
fs.cpSync(SOURCE, ROOT, { recursive: true, filter: (src) => !SKIP.has(path.basename(src)) || path.dirname(src) !== SOURCE });
process.env.EXTENSION_ROOT = ROOT;
process.on('exit', () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const signNote = (content) =>
  `window.nostr.signEvent({ kind: 1, content: ${JSON.stringify(content)}, tags: [], created_at: Math.floor(Date.now() / 1000) })`;

test('the first sign-in after an update waits for the unlock instead of telling the page to reload', opts, async (t) => {
  // https, because the worker only reconnects https tabs, as a real client is.
  const site = https.createServer(_internals.localCert(), (q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>client</title><p>client'); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const port = site.address().port;
  let x;
  try { x = await startExtension({ chromeArgs: [`--host-resolver-rules=MAP client.test 127.0.0.1:${port}`] }); }
  catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const panel = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await sleep(2500);
    const page = await x.openPage(`https://client.test:${port}/`);
    await page.evaluate('new Promise((r) => { const t = setInterval(() => { if (window.nostr) { clearInterval(t); r(true); } }, 50); })');
    const call = (id, expr) => page.evaluate(`(window.__r = window.__r || {}, window.__r[${JSON.stringify(id)}] = { s: 'pending' },
      (${expr}).then((v) => { window.__r[${JSON.stringify(id)}] = { s: 'ok', v }; }, (e) => { window.__r[${JSON.stringify(id)}] = { s: 'err', e: String((e && e.message) || e) }; }), true)`, { wait: false });
    const result = (id) => page.evaluate(`window.__r[${JSON.stringify(id)}]`);

    // Signed in before the update, as anyone using a client is.
    await call('login', 'window.nostr.getPublicKey()');
    for (let i = 0; i < 60 && !(await panel.evaluate(`!document.getElementById('view-approval').classList.contains('hidden')`)); i++) await sleep(150);
    await new Promise((r) => setTimeout(r, 700)); // a card takes no yes for its first 0.6 s
    await panel.evaluate(`document.getElementById('approval-allow').click()`);
    for (let i = 0; i < 40 && (await result('login')).s === 'pending'; i++) await sleep(100);
    assert.equal((await result('login')).s, 'ok', 'signed in before the update');

    // The update: a higher version in the same place, reloaded.
    const manifestFile = path.join(ROOT, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const NEW_VERSION = manifest.version + '.1';
    manifest.version = NEW_VERSION;
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
    const { id } = await x.browser('Extensions.loadUnpacked', { path: ROOT });
    assert.equal(id, x.extId, 'the same extension came back');
    let back = false;
    for (let i = 0; i < 50 && !back; i++) {
      await sleep(200);
      try { back = await x.worker(`chrome.storage.session.get('contentScriptsReconnected').then((o) => !!o.contentScriptsReconnected)`); } catch (_) { /* starting */ }
    }
    assert.ok(back, 'the new worker started and reconnected the open tabs');
    await sleep(500);

    // The lock screen says what locked it.
    const lock = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    let lede = '';
    for (let i = 0; i < 60 && !/updated/i.test(lede); i++) {
      await sleep(150);
      lede = await lock.evaluate(`(() => { const v = document.getElementById('view-lock'); return v && !v.classList.contains('hidden') ? v.querySelector('.lede').textContent : ''; })()`);
    }
    assert.equal(lede, `Sidecar updated to ${NEW_VERSION}. Enter your PIN to unlock.`);
    await lock.close();
    await sleep(500);

    // The first sign-in after it, from the tab that was open all along.
    await call('after', signNote('first note after the update'));

    // Sidecar asks for the PIN (the update locked the vault)...
    let prompt = null;
    for (let i = 0; i < 60 && !prompt; i++) {
      await sleep(150);
      const tg = (await x.targets()).find((g) => g.type === 'page' && g.url.startsWith(`chrome-extension://${x.extId}/prompt.html`));
      if (tg) prompt = await x.attachTarget(tg.targetId);
    }
    assert.ok(prompt, 'Sidecar asked to unlock and approve');
    await prompt.waitFor(`!!document.getElementById('pin') && !document.getElementById('unlock').classList.contains('hidden')`);
    // ...saying why: the update, not a timeout.
    assert.equal(await prompt.waitFor(`(() => { const l = document.querySelector('#unlock label').textContent; return /updated/i.test(l) && l; })()`),
      `Sidecar updated to ${NEW_VERSION}. Enter your PIN or passphrase to continue.`);

    // ...and the page is still waiting for the answer while the person types it.
    await sleep(3000);
    assert.deepEqual(await result('after'), { s: 'pending' }, 'the page was answered before the person could unlock');

    await prompt.evaluate(`(() => { const p = document.getElementById('pin'); p.value = ${JSON.stringify(_internals.PIN)}; p.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await prompt.waitFor(`!document.getElementById('allow').disabled`);
    await new Promise((r) => setTimeout(r, 700)); // a card takes no yes for its first 0.6 s
    await prompt.evaluate(`document.getElementById('allow').click()`);

    let r;
    for (let i = 0; i < 80; i++) { r = await result('after'); if (r.s !== 'pending') break; await sleep(100); }
    assert.equal(r.s, 'ok', 'the approved note reached the page: ' + JSON.stringify(r));
    assert.equal(r.v.content, 'first note after the update');
    assert.equal(r.v.pubkey, x.me);

    // Unlocked once, the update is old news: the next lock reads as any other.
    assert.equal(await x.worker(`chrome.storage.local.get('unlockAfterUpdate').then((o) => o.unlockAfterUpdate ?? null)`), null);
  } finally { x.close(); site.close(); }
});
