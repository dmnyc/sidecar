'use strict';

// What a trusted site may erase without a card, in the real extension: a few things an hour, and
// never the whole account. Counted across requests, so fifty at once are not fifty first ones.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites, sleep } = require('./helpers/sites.js');

const id = (n) => n.toString(16).padStart(64, '0');
const sign = (kind, tags) => `window.nostr.signEvent({ kind: ${kind}, content: '', tags: ${JSON.stringify(tags)}, created_at: Math.floor(Date.now() / 1000) })`;
const del = (from, count) => sign(5, Array.from({ length: count }, (_, i) => ['e', id(from + i)]));

test('deletions and Request to Vanish on a trusted site', { timeout: 120000 }, async (t) => {
  let x;
  try { x = await startWithSites(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const pending = () => x.ok({ type: 'SIDECAR_GET_PENDING' });
    const head = async () => (await pending()).head;
    const waitHead = async (not) => { for (let i = 0; i < 160; i++) { const h = await head(); if (h && h.id !== not) return h; await sleep(50); } throw new Error('no card'); };
    const say = (cardId, action) => x.message({ type: 'SIDECAR_PROMPT_RESULT', id: cardId, action, extra: {} });
    const one = await x.openPage('https://one.test/');
    await x.front();
    const signedIn = await x.ask(one, 'window.nostr.getPublicKey()');
    await say((await waitHead()).id, 'once');
    await signedIn();
    await x.ok({ type: 'SIDECAR_SET_LEVEL', host: 'one.test', level: 'trusted' });

    // One post: silent, as before.
    assert.ok((await (await x.ask(one, del(1, 1)))()).ok);
    assert.equal(await head(), null);

    // Vanish: always a card, locked until it is read.
    const gone = await x.ask(one, sign(62, [['relay', 'ALL_RELAYS']]));
    const v = await waitHead();
    await x.waitFor(`document.querySelector('#approval-warnings .destructive-warn')`);
    assert.equal(await x.evaluate(`document.getElementById('approval-allow').disabled`), true);
    assert.match(await x.evaluate(`document.getElementById('approval-preview').innerText`), /All relays/);
    if (process.env.SHOTS) await x.screenshot(process.env.SHOTS + '/vanish.png');
    // The popup's card says and locks the same.
    const popup = await x.openPage(await x.evaluate(`chrome.runtime.getURL('prompt.html?id=${v.id}')`));
    for (let i = 0; i < 100 && !await popup.evaluate(`!!document.querySelector('.destructive-warn')`); i++) await sleep(50);
    assert.match(await popup.evaluate(`document.body.innerText`), /All relays/);
    assert.equal(await popup.evaluate(`document.getElementById('allow').disabled`), true);
    await say(v.id, 'reject');
    assert.match((await gone()).error, /rejected/);

    // One request naming more than the limit.
    const many = await x.ask(one, del(100, 25));
    const m = await waitHead(v.id);
    assert.equal(m.data.deletionCount, 25);
    await x.waitFor(`/deleting a lot/.test(document.getElementById('approval-preview').innerText)`);
    if (process.env.SHOTS) await x.screenshot(process.env.SHOTS + '/many.png');
    await say(m.id, 'once');
    assert.ok((await many()).ok);

    // Thirty at once, one each. The card above started the count over: ten go through, then one
    // card covers itself and the next ten, and so on. Never thirty cards, and never none.
    await one.evaluate(`window.__done = []; for (let i = 0; i < 30; i++) window.nostr.signEvent({ kind: 5, content: '', tags: [['e', (1000 + i).toString(16).padStart(64, '0')]], created_at: Math.floor(Date.now() / 1000) }).then(() => __done.push('ok'), () => __done.push('no')); 0`);
    const done = async (n) => { for (let i = 0; i < 160; i++) { if (await one.evaluate('window.__done.length') >= n) break; await sleep(50); } await sleep(300); return one.evaluate('JSON.stringify(window.__done)').then(JSON.parse); };
    const first = await waitHead(m.id);
    assert.equal((await done(10)).length, 10, 'the limit is counted across requests');
    await say(first.id, 'once');
    assert.equal((await done(21)).length, 21, 'one yes covers its own and the next ten');
    await say((await waitHead(first.id)).id, 'reject');
    const all = await done(30);
    assert.deepEqual([all.filter((r) => r === 'ok').length, all.filter((r) => r === 'no').length], [21, 9], 'one no covers everything waiting');
    assert.equal(await head(), null);

    // Still over the limit, and another kind of event is not affected.
    const after = await x.ask(one, del(5000, 1));
    await say((await waitHead()).id, 'reject');
    assert.ok((await after()).error);
    assert.ok((await (await x.ask(one, sign(7, [['e', id(1)]])))()).ok);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// The popup, where the next card is picked while the ones waiting are still being answered.
test('a card that settles the ones behind it opens no window for them', { timeout: 60000 }, async (t) => {
  let x;
  try { x = await startWithSites(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.evaluate(`location.href = chrome.runtime.getURL('help.html')`); // no panel
    await sleep(1000);
    await x.worker(`self.__shown = []; for (const f of ['createPopup', 'navigatePopup']) { const was = self[f]; self[f] = (url, ...a) => { __shown.push(url.split('id=')[1]); return was(url, ...a); }; } 0`);
    const shown = () => x.worker('__shown.slice()');
    const next = async (n) => { for (let i = 0; i < 160; i++) { const s = await shown(); if (s.length >= n) return s[n - 1]; await sleep(50); } throw new Error('no window ' + n); };
    const say = (cardId, action) => x.message({ type: 'SIDECAR_PROMPT_RESULT', id: cardId, action, extra: {} });
    const one = await x.openPage('https://one.test/');
    const signedIn = await x.ask(one, 'window.nostr.getPublicKey()');
    await say(await next(1), 'once');
    await signedIn();
    await x.ok({ type: 'SIDECAR_SET_LEVEL', host: 'one.test', level: 'trusted' });
    // Ten go through, and twenty wait.
    await one.evaluate(`window.__done = 0; for (let i = 0; i < 30; i++) window.nostr.signEvent({ kind: 5, content: '', tags: [['e', (1000 + i).toString(16).padStart(64, '0')]], created_at: Math.floor(Date.now() / 1000) }).catch(() => {}).then(() => { __done++; }); 0`);
    await say(await next(2), 'once'); // itself and the next ten
    await say(await next(3), 'reject'); // everything still waiting
    await sleep(1800);
    assert.equal(await one.evaluate('window.__done'), 30);
    assert.equal((await shown()).length, 3, 'a window opened for a request already answered');
  } finally { x.close(); }
});
