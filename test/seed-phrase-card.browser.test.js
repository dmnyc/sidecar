'use strict';

// A wallet's recovery phrase, encrypted to your account by the app that made the wallet and
// read back by a Trusted site, against the REAL extension. It used to come back with no card.
// It must ask on a calm card in its own words, on both approval surfaces, and an Allow must
// cover that phrase and no other. The rules are in security-hardening-primal.test.js; this runs
// the path a click takes, which is also what proves seed-words.js is loaded in the worker, the
// panel and the popup.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 240000 };
const SK_ME = '05'.repeat(32); // the harness's own account, "me"
const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const SECOND = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';

// Sealed outside Sidecar, as a backup on the relays is: NIP-44, from the account to itself.
function sealToSelf(plaintexts) {
  const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, console, URL, setTimeout, clearTimeout, queueMicrotask });
  ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), ctx);
  ctx.__in = JSON.stringify({ sk: SK_ME, plaintexts });
  return JSON.parse(vm.runInContext(`(() => {
    const { sk, plaintexts } = JSON.parse(__in);
    const b = Uint8Array.from(sk.match(/../g).map((h) => parseInt(h, 16)));
    const key = NostrTools.nip44.v2.utils.getConversationKey(b, NostrTools.getPublicKey(b));
    return JSON.stringify(plaintexts.map((p) => NostrTools.nip44.v2.encrypt(p, key)));
  })()`, ctx));
}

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

for (const language of ['en', 'ar', 'en-XA']) {
  test(`your own recovery phrase asks on its own calm card, panel and popup (${language})`, opts, async (t) => {
    const site = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>wallet app</title><p>wallet app'); });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    let x;
    try { x = await startExtension(language === 'en' ? {} : { settings: { language } }); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.reload(); // the panel opened before the language was set
      const page = await x.openPage(`http://127.0.0.1:${site.address().port}/`);
      // Polled from here: a wait inside the page dies with it if it is still loading.
      let ready = false;
      for (let i = 0; i < 100 && !ready; i++) { ready = await page.evaluate('!!window.nostr').catch(() => false); if (!ready) await x.sleep(100); }
      assert.ok(ready, 'the page never got window.nostr');
      let n = 0;
      const call = async (expr) => {
        const id = 'c' + (++n);
        await page.evaluate(`(window.__r = window.__r || {}, window.__r.${id} = { state: 'pending' }, (${expr}).then((v) => { window.__r.${id} = { state: 'ok', v }; }, (e) => { window.__r.${id} = { state: 'err', e: String(e && e.message || e) }; }), true)`, { wait: false });
        return id;
      };
      const result = async (id) => {
        const end = Date.now() + 10000;
        while (Date.now() < end) {
          const r = await page.evaluate(`window.__r && window.__r.${id}`);
          if (r && r.state !== 'pending') return r;
          await x.sleep(100);
        }
        return { state: 'pending' };
      };
      const cardUp = () => x.waitFor(face(PANEL), 10000);
      const press = async (id) => {
        await x.sleep(700); // a card takes no yes for its first 0.6 s
        await x.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
        await x.waitFor(`document.getElementById('view-approval').classList.contains('hidden')`, 8000);
      };

      const login = await call('window.nostr.getPublicKey()');
      await cardUp();
      await press('approval-trust');
      assert.equal((await result(login)).state, 'ok');

      const [ct, ct2] = sealToSelf([JSON.stringify({ mnemonic: PHRASE }), SECOND]);
      const read = (c) => `window.nostr.nip44.decrypt(${JSON.stringify(x.me)}, ${JSON.stringify(c)})`;

      const first = await call(read(ct));
      const c = await cardUp();
      const pending = (await x.message({ type: 'SIDECAR_GET_PENDING' })).result;
      assert.equal(JSON.stringify(pending).includes('sausage'), false, 'the request carries the phrase');
      const popup = await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${pending.head.id}`);
      await popup.viewport({ width: 380, height: 640, scale: 1 });
      let q;
      for (let i = 0; i < 100 && !(q && q.note); i++) { await x.sleep(100); q = await popup.evaluate(face(POPUP)); }
      if (process.env.SIDECAR_SHOT_DIR) {
        await x.screenshot(path.join(process.env.SIDECAR_SHOT_DIR, `seed-panel-${language}.png`));
        await popup.screenshot(path.join(process.env.SIDECAR_SHOT_DIR, `seed-popup-${language}.png`), { width: 380, height: 640 });
      }
      for (const [who, f] of [['panel', c], ['popup', q]]) {
        assert.equal(f.danger, false, who + ': a red warning for your own phrase');
        assert.equal(f.allowDisabled, false, who);
        assert.equal(f.trust, false, who + ': Trust is offered');
        assert.equal(f.text.includes('sausage'), false, who + ': the phrase is on the card');
        assert.deepEqual(f.out, [], who + ': text runs past its box');
        assert.equal(f.wide, false, who + ': the page scrolls sideways');
        assert.ok(f.note, who + ': no note');
        if (language === 'en') {
          assert.match(f.ask, /wants to read your wallet’s recovery phrase/, who);
          assert.match(f.note, /can take everything in the wallet/, who);
          assert.equal(f.allow, 'Allow', who);
        } else {
          assert.doesNotMatch(f.ask + f.note, /recovery phrase|everything in the wallet/, who + ': left in English');
        }
      }
      await popup.close();
      if (language !== 'en') { await press('approval-reject'); return; }

      await press('approval-allow');
      assert.equal((await result(first)).v, JSON.stringify({ mnemonic: PHRASE }));

      // The same phrase again: no card. Another one: its own card, and a refusal gives nothing.
      assert.equal((await result(await call(read(ct)))).state, 'ok');
      const other = await call(read(ct2));
      const o = await cardUp();
      assert.match(o.ask, /recovery phrase/);
      await press('approval-reject');
      const no = await result(other);
      assert.equal(no.state, 'err');
      assert.equal(JSON.stringify(no).includes('acoustic'), false);

      // In a public note it is the red, locked warning, Trusted or not.
      const note = await call(`window.nostr.signEvent({ kind: 1, content: ${JSON.stringify('hi ' + PHRASE)}, tags: [], created_at: 1700000000 })`);
      const w = await cardUp();
      assert.equal(w.danger, true);
      assert.equal(w.allowDisabled, true);
      assert.match(w.text, /a recovery phrase/);
      if (process.env.SIDECAR_SHOT_DIR) await x.screenshot(path.join(process.env.SIDECAR_SHOT_DIR, 'seed-note.png'));
      await press('approval-reject');
      assert.equal((await result(note)).state, 'err');
      assert.deepEqual(x.errors, []);
    } finally { x.close(); site.close(); }
  });
}
