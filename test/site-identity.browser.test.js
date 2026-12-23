'use strict';

// Whose permissions a page gets, in the real extension: not the https site's when it came over
// plain http, and nobody's when it is served sandboxed. And what counts as being here: answering
// a card, not a request a trusted site makes by itself.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites, sleep } = require('./helpers/sites.js');

const event = (kind, content, tags = []) => `window.nostr.signEvent({ kind: ${kind}, content: ${JSON.stringify(content)}, tags: ${JSON.stringify(tags)}, created_at: Math.floor(Date.now() / 1000) })`;

test('plain http, sandboxed pages, auto-lock and batches', { timeout: 120000 }, async (t) => {
  let x;
  try { x = await startWithSites(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const head = async () => (await x.ok({ type: 'SIDECAR_GET_PENDING' })).head;
    const waitHead = async () => { for (let i = 0; i < 160; i++) { const h = await head(); if (h) return h; await sleep(50); } throw new Error('no card'); };
    const say = (id, action) => x.message({ type: 'SIDECAR_PROMPT_RESULT', id, action, extra: {} });
    const outcome = async (page, expression) => {
      const answer = await x.ask(page, expression);
      for (const end = Date.now() + 8000; Date.now() < end; await sleep(50)) {
        const h = await head();
        if (h) { await x.message({ type: 'SIDECAR_REJECT_ALL_PENDING' }); await answer(); return 'asked as ' + h.data.host; }
        const r = await page.evaluate('window.__r');
        if (r) return r.error || 'silent';
      }
      return 'nothing';
    };
    const one = await x.openPage('https://one.test/');
    await x.front();
    const signedIn = await x.ask(one, 'window.nostr.getPublicKey()');
    await say((await waitHead()).id, 'once');
    await signedIn();
    await x.ok({ type: 'SIDECAR_SET_LEVEL', host: 'one.test', level: 'trusted' });
    assert.equal(await outcome(one, event(1, 'hi')), 'silent', 'the trusted site itself');

    const plain = await x.openPage('http://one.test/');
    await x.front();
    assert.equal(await outcome(plain, event(1, 'net')), 'asked as http://one.test');
    const box = await x.openPage('https://one.test/sandboxed');
    await x.front();
    assert.match(await outcome(box, event(1, 'up')), /sandboxed/);

    // Plain http keeps its own standing once it is given one.
    await x.ok({ type: 'SIDECAR_SET_LEVEL', host: 'http://one.test', level: 'trusted' });
    assert.equal(await outcome(plain, event(1, 'net again')), 'silent');

    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { autoLockMinutes: 30 } });
    await sleep(300);
    const due = () => x.worker(`chrome.alarms.getAll().then((a) => JSON.stringify(a.filter((z) => /lock/i.test(z.name)).map((z) => z.scheduledTime)))`);
    const before = await due();
    assert.equal(await outcome(one, event(1, 'still here')), 'silent');
    await sleep(300);
    assert.equal(await due(), before, 'a request nobody saw put off auto-lock');
    await x.ok({ type: 'SIDECAR_SET_LEVEL', host: 'one.test', level: 'ask' });
    const asked = await x.ask(one, event(1, 'answered'));
    await say((await waitHead()).id, 'once');
    await asked();
    await sleep(300);
    assert.notEqual(await due(), before, 'answering a card is being here');

    const both = async (a, b) => {
      await one.evaluate(`${a}.catch(() => {}); ${b}.catch(() => {}); 0`);
      await waitHead(); await sleep(700);
      const h = await head();
      return h.groupIds.length;
    };
    const login = (p) => event(27235, '', [['u', 'https://bank.example/' + p], ['method', 'DELETE']]);
    assert.equal(await both(login('a'), login('b')), 1, 'two logins were approved as one');
    await x.message({ type: 'SIDECAR_REJECT_ALL_PENDING' });
    await sleep(300);
    assert.equal(await both(event(1, 'first note'), event(1, 'second note', [['t', 'only-in-the-tags']])), 2, 'notes still batch');
    await x.waitFor(`document.querySelectorAll('#approval-batch-list .batch-member').length === 2`);
    await x.evaluate(`document.querySelectorAll('#approval-batch-list .batch-member')[1].querySelector('.details-link').click()`);
    const shown = await x.evaluate(`document.querySelectorAll('#approval-batch-list .batch-member')[1].innerText`);
    assert.match(shown, /only-in-the-tags/, 'a batched event’s tags cannot be read before signing it');
    await x.message({ type: 'SIDECAR_REJECT_ALL_PENDING' });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
