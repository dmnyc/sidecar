'use strict';

// A secret inside somebody's message, in the popup window and the panel, against the real extension.
// Calm for a key that is not yours, red for the key to an account saved here, and both fit a
// 320 px window in the longest languages. wallet-read-card.browser.test.js covers the answers.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startWithSites, sleep } = require('./helpers/sites');
const { CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 100000 };

// The same reading of either surface; `out` lists what is wider than the box it sits in.
const face = (p) => `(() => {
  const v = document.querySelector(${JSON.stringify(p.root)});
  if (!v || v.classList.contains('hidden')) return null;
  const el = (id) => document.getElementById(id);
  const shown = (e) => !!e && !e.closest('.hidden') && e.getClientRects().length > 0;
  const ask = el(${JSON.stringify(p.ask)}), note = el(${JSON.stringify(p.note)}), allow = el(${JSON.stringify(p.allow)});
  if (!shown(allow)) return null;
  return {
    ask: ask.textContent, note: shown(note) ? note.textContent : '',
    allow: allow.textContent.trim(), allowDisabled: allow.disabled,
    trust: shown(el(${JSON.stringify(p.trust)})),
    danger: !!v.querySelector('.destructive-warn'),
    text: v.innerText,
    out: [ask, note, allow].filter((e) => shown(e) && e.scrollWidth > e.clientWidth + 1).map((e) => e.id),
    wide: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})()`;
const PANEL = { root: '#view-approval', ask: 'approval-ask', note: 'approval-consent-note', allow: 'approval-allow', trust: 'approval-trust' };
const POPUP = { root: 'body', ask: 'ask', note: 'decrypt-note', allow: 'allow', trust: 'trust' };

for (const language of ['en', 'de', 'el', 'ar']) {
  test(`a secret in a message, panel and popup (${language})`, opts, async (t) => {
    let x;
    try { x = await startWithSites(language === 'en' ? {} : { settings: { language } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.reload(); // the panel opened before the language was set
      const page = await x.openPage('https://one.test/');
      await x.front();
      const head = async () => (await x.ok({ type: 'SIDECAR_GET_PENDING' })).head;
      const cardUp = async () => { for (let i = 0; i < 150; i++) { const h = await head(); if (h) return h; await sleep(50); } throw new Error('no card'); };
      const signedIn = await x.ask(page, 'window.nostr.getPublicKey()');
      await x.message({ type: 'SIDECAR_PROMPT_RESULT', id: (await cardUp()).id, action: 'trust', extra: {} });
      await signedIn();

      const made = await x.worker(`(async () => {
        const T = NostrTools, k = T.generateSecretKey(), to = T.nip44.getConversationKey(k, ${JSON.stringify(x.me)});
        const theirs = T.nip19.nsecEncode(k), mine = T.nip19.nsecEncode(await KS.getPrivkey(${JSON.stringify(x.me)}));
        return { from: T.getPublicKey(k), theirs: T.nip44.encrypt(JSON.stringify({ secret: theirs }), to), mine: T.nip44.encrypt(mine, to) };
      })()`);
      for (const which of ['theirs', 'mine']) {
        const answer = await x.ask(page, `window.nostr.nip44.decrypt(${JSON.stringify(made.from)}, ${JSON.stringify(made[which])})`);
        const pending = await cardUp();
        assert.equal(JSON.stringify(pending).includes('nsec1'), false, 'the request carries the key');
        const panel = await x.waitFor(face(PANEL), 10000);
        const popup = await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${encodeURIComponent(pending.id)}`);
        await popup.viewport({ width: 320, height: 640, scale: 1 });
        let q;
        for (let i = 0; i < 100 && !(q && q.ask && (q.note || q.danger)); i++) { await sleep(100); q = await popup.evaluate(face(POPUP)); }
        if (process.env.SIDECAR_SHOT_DIR) await popup.screenshot(path.join(process.env.SIDECAR_SHOT_DIR, `popup-${which}-${language}.png`), { width: 320, height: 640 });
        for (const [who, f] of [['panel', panel], ['popup', q]]) {
          const at = `${who}, ${which}`;
          assert.equal(f.danger, which === 'mine', at);
          assert.equal(f.allowDisabled, which === 'mine', at);
          assert.equal(!!f.note, which === 'theirs', at);
          assert.equal(f.trust, false, at + ': Trust is offered');
          assert.deepEqual(f.out, [], at + ': text runs past its box');
          assert.equal(f.wide, false, at + ': scrolls sideways');
          if (language === 'en') {
            assert.equal(f.ask, 'wants to read a message that contains a private key', at);
            if (which === 'theirs') assert.match(f.note, /^It isn’t the key to any of your saved accounts\. Apps open/, at);
            else assert.match(f.text, /This message contains your own private key/, at);
          } else {
            assert.doesNotMatch(f.text, /private key|saved accounts|control the account|\bWith\b/, at + ': left in English');
          }
        }
        await popup.close();
        await x.message({ type: 'SIDECAR_REJECT_ALL_PENDING' });
        assert.ok((await answer()).error);
      }
    } finally { x.close(); }
  });
}
