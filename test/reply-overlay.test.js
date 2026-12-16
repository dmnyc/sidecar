'use strict';

// Security and routing tests for the page-overlay Reply with Sidecar composer:
// - manifest exposes ONLY reply-overlay.html with use_dynamic_url: true
// - subframe message gate requires a one-shot token claim bound to (tabId, frameId)
// - subframe is clamped to drafts store, reply-safe signing kinds without PIN, and self-only NIP-04/44
// - startReply routes to the overlay when unlocked and replyInOverlay !== false, and falls back
//   synchronously to sidePanel when locked, disabled, or on non-http(s) tabs.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const bgSrc = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const pkgScript = fs.readFileSync(path.join(ROOT, 'scripts', 'package.sh'), 'utf8');
const composeSrc = fs.readFileSync(path.join(ROOT, 'compose.js'), 'utf8');
const longformSrc = fs.readFileSync(path.join(ROOT, 'longform.js'), 'utf8');
const sidepanelHtml = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');

function lift(sig, src) {
  const from = src.indexOf(sig);
  assert.ok(from !== -1, 'missing ' + sig);
  let i = src.indexOf('{', from), depth = 0, str = null;
  for (; i < src.length; i++) {
    const c = src[i];
    if (str) { if (c === '\\') i++; else if (c === str) str = null; continue; }
    if (c === '"' || c === "'" || c === '`') { str = c; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return src.slice(from, i + 1);
  }
  throw new Error('unbalanced ' + sig);
}

test('manifest exposes only reply-overlay.html with use_dynamic_url: true, and Firefox packager strips it', () => {
  const war = manifest.web_accessible_resources || [];
  assert.equal(war.length, 1);
  assert.deepEqual(war[0].resources, ['reply-overlay.html']);
  assert.equal(war[0].use_dynamic_url, true);
  assert.deepEqual(war[0].matches, ['https://*/*', 'http://*/*']);
  assert.match(pkgScript, /delete copy\.use_dynamic_url/);
});

test('compose.js fails closed when embedded, and longform.js exits in overlay mode', () => {
  assert.match(composeSrc, /const isSubframe = \(\(\) => \{ try \{ return window\.self !== window\.top; \}/);
  assert.match(composeSrc, /type: 'SIDECAR_CLAIM_REPLY_OVERLAY'/);
  assert.match(longformSrc, /compose-overlay.*window\.self !== window\.top/s);
  assert.match(sidepanelHtml, /id="reply-mode-select"/);
  assert.match(sidepanelHtml, /<option value="overlay"/);
  assert.match(sidepanelHtml, /<option value="panel"/);
  assert.match(sidepanelHtml, /<option value="off"/);
});

test('startReply routes http(s) tabs by replyMode (overlay/panel/off) and prompts to unlock when locked', async () => {
  function runWorld({ locked = false, unlockAccepts = true, mode = 'overlay', contentAcks = true, resolveRes = { text: 'https://njump.me/nevent1abc', event: null } } = {}) {
    let isLocked = locked;
    const w = { opened: [], tabMsgs: [], stored: null, posted: [], session: {}, prompts: [] };
    const ctx = {
      crypto, URL,
      Map, Set, Date, Promise, String, Math, Object, Number, Array, Uint8Array, setTimeout, clearTimeout,
      self: { NostrTools: null },
      sget: async () => ({ sidecar_settings: { replyMode: mode } }),
      KS: {
        isLocked: () => isLocked,
        getState: async () => ({ initialized: true, locked: isLocked, activePubkey: 'aa'.repeat(32), accounts: [{ pubkey: 'aa'.repeat(32), name: 'Tester', picture: '' }] }),
        getActivePubkey: async () => (isLocked ? null : 'aa'.repeat(32)),
      },
      ksBoot: Promise.resolve(),
      ksBooted: true,
      replyModePref: mode,
      panelPort: null,
      pendingOverlayTokens: new Map(),
      activeOverlayFrames: new Map(),
      openPrompt: async (data, winId) => {
        w.prompts.push({ data, winId });
        if (unlockAccepts) {
          isLocked = false;
          return { action: 'once' };
        }
        return { action: 'reject' };
      },
      hideOverlayInTab: (tid) => { w.tabMsgs.push({ tid, msg: { type: 'SIDECAR_HIDE_REPLY_OVERLAY' } }); },
      overlayPut: async (token, rec) => { w.session[token] = rec; ctx.pendingOverlayTokens.set(token, rec); },
      overlayTake: async (token) => { const r = ctx.pendingOverlayTokens.get(token); ctx.pendingOverlayTokens.delete(token); return r || null; },
      chrome: {
        sidePanel: { open: (o) => { w.opened.push(o); return Promise.resolve(); } },
        storage: { session: { set: async (o) => { w.stored = o; } } },
        tabs: {
          sendMessage: (tid, msg, opts, cb) => {
            if (typeof opts === 'function') { cb = opts; }
            w.tabMsgs.push({ tid, msg, opts: typeof opts === 'object' ? opts : null });
            if (msg.type === 'SIDECAR_RESOLVE_REPLY_TARGET') return cb && cb(resolveRes);
            if (msg.type === 'SIDECAR_SHOW_REPLY_OVERLAY') return cb && cb(contentAcks ? { ok: true } : null);
            return cb && cb(null);
          },
        },
        runtime: { lastError: null },
      },
    };
    vm.createContext(ctx);
    vm.runInContext(
      lift('function resolveReplyMode(settings)', bgSrc) + '\n' +
      lift('function sendTabTopMessage(tabId, msg, cb)', bgSrc) + '\n' +
      lift('function startReply(info, tab)', bgSrc) + '\nglobalThis.startReply = startReply;',
      ctx
    );
    return { w, startReply: ctx.startReply, tokens: ctx.pendingOverlayTokens };
  }

  // 1. Unlocked + default mode ('overlay') + https tab -> mounts overlay, does NOT open side panel
  {
    const { w, startReply } = runWorld();
    startReply({ menuItemId: 'sidecar-reply-link', linkUrl: 'https://njump.me/nevent1abc', pageUrl: 'https://njump.me/' }, { id: 12, windowId: 1, url: 'https://njump.me/' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(w.opened.length, 0, 'sidePanel should not open when overlay succeeds');
    const show = w.tabMsgs.find((m) => m.msg.type === 'SIDECAR_SHOW_REPLY_OVERLAY');
    assert.ok(show, 'content script should receive SIDECAR_SHOW_REPLY_OVERLAY');
    assert.equal(show.opts && show.opts.frameId, 0, 'content script messages should target frameId 0');
    assert.match(show.msg.token, /^[0-9a-f]{32}$/);
    assert.equal(w.stored, null, 'sidecar_reply_request should not be written when overlay took it');
  }

  // 2a. Locked keystore + user unlocks prompt -> prompts with method:'reply', then mounts overlay
  {
    const { w, startReply } = runWorld({ locked: true, unlockAccepts: true });
    startReply({ menuItemId: 'sidecar-reply-link', linkUrl: 'https://njump.me/nevent1abc', pageUrl: 'https://njump.me/' }, { id: 12, windowId: 1, url: 'https://njump.me/' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(w.prompts.length, 1, 'should open unlock prompt when locked');
    assert.equal(w.prompts[0].data.method, 'reply');
    assert.equal(w.prompts[0].data.needUnlock, true);
    assert.equal(w.prompts[0].data.needApproval, false);
    assert.equal(w.tabMsgs.some((m) => m.msg.type === 'SIDECAR_SHOW_REPLY_OVERLAY'), true, 'should mount overlay right after unlock');
  }

  // 2b. Locked keystore + user cancels prompt -> NEVER mounts an overlay
  {
    const { w, startReply } = runWorld({ locked: true, unlockAccepts: false });
    startReply({ menuItemId: 'sidecar-reply-link', linkUrl: 'https://njump.me/nevent1abc', pageUrl: 'https://njump.me/' }, { id: 12, windowId: 1, url: 'https://njump.me/' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(w.prompts.length, 1, 'should open unlock prompt when locked');
    assert.equal(w.tabMsgs.some((m) => m.msg.type === 'SIDECAR_SHOW_REPLY_OVERLAY'), false, 'must not mount overlay when unlock is cancelled');
  }

  // 3. replyMode === 'panel' -> opens side panel synchronously (backup option)
  {
    const { w, startReply } = runWorld({ mode: 'panel' });
    startReply({ menuItemId: 'sidecar-reply-link', linkUrl: 'https://njump.me/nevent1abc', pageUrl: 'https://njump.me/' }, { id: 12, windowId: 1, url: 'https://njump.me/' });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(JSON.parse(JSON.stringify(w.opened)), [{ tabId: 12 }]);
    assert.equal(w.tabMsgs.some((m) => m.msg.type === 'SIDECAR_SHOW_REPLY_OVERLAY'), false);
  }

  // 4. replyMode === 'off' -> does nothing at all (neither panel nor overlay)
  {
    const { w, startReply } = runWorld({ mode: 'off' });
    startReply({ menuItemId: 'sidecar-reply-link', linkUrl: 'https://njump.me/nevent1abc', pageUrl: 'https://njump.me/' }, { id: 12, windowId: 1, url: 'https://njump.me/' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(w.opened.length, 0, 'sidePanel must not open when replyMode is off');
    assert.equal(w.tabMsgs.length, 0, 'no content messages when replyMode is off');
    assert.equal(w.stored, null, 'no reply request delivered when replyMode is off');
  }

  // 5. Content script fails to ack -> falls back to panel request
  {
    const { w, startReply } = runWorld({ contentAcks: false });
    startReply({ menuItemId: 'sidecar-reply-link', linkUrl: 'https://njump.me/nevent1abc', pageUrl: 'https://njump.me/' }, { id: 12, windowId: 1, url: 'https://njump.me/' });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(w.stored && w.stored.sidecar_reply_request, 'should fall back to panel delivery if content script did not ack');
  }
});

test('subframe security gate enforces token claim, SW-restart session hydration, drafts-only store, reply-safe kinds incl. NIP-42, no PIN, and self-only crypto', async () => {
  const marker = 'const isExtSubframe = fromExtPage';
  const start = bgSrc.indexOf(marker);
  assert.ok(start !== -1, 'missing isExtSubframe gate in background.js');
  const end = bgSrc.indexOf('// SIDECAR_TRY_ZAP_AUTOPAY belongs here', start);
  assert.ok(end !== -1, 'missing gate end marker');
  const gateCode = bgSrc.slice(start, end);

  const activeOverlayFrames = new Map();
  function checkGate(message, sender, extra = {}) {
    let response = null;
    const ctx = {
      fromExtPage: true,
      sender,
      message,
      activeOverlayFrames,
      Set, Number,
      sendResponse: (r) => { response = r; },
      ...extra,
    };
    vm.createContext(ctx);
    vm.runInContext('(function() {\n' + gateCode + '\nreturn true;\n})()', ctx);
    return response;
  }

  const sub = { frameId: 9, documentId: 'doc-aaa', tab: { id: 42 } };
  const otherSub = { frameId: 10, documentId: 'doc-bbb', tab: { id: 42 } };
  const replacedDocSub = { frameId: 9, documentId: 'doc-ccc', tab: { id: 42 } };

  // Unclaimed subframe: only SIDECAR_CLAIM_REPLY_OVERLAY and SIDECAR_CLOSE_REPLY_OVERLAY pass; everything else is blocked
  assert.equal(checkGate({ type: 'SIDECAR_CLAIM_REPLY_OVERLAY', token: 'aa'.repeat(16) }, sub), null);
  assert.equal(checkGate({ type: 'SIDECAR_CLOSE_REPLY_OVERLAY' }, sub), null);
  assert.equal(checkGate({ type: 'SIDECAR_GET_STATE' }, sub).ok, false);
  assert.equal(checkGate({ type: 'SIDECAR_SECRET_GET', store: 'drafts' }, sub).ok, false);
  assert.equal(checkGate({ type: 'SIDECAR_OWNER_SIGN', event: { kind: 1 } }, sub).ok, false);

  // Claim session for (tab 42, frame 9, documentId 'doc-aaa')
  activeOverlayFrames.set(42, { frameId: 9, documentId: 'doc-aaa', replyId: null, at: Date.now() });

  // Allowed operations for claimed frame
  assert.equal(checkGate({ type: 'SIDECAR_GET_STATE' }, sub), null);
  assert.equal(checkGate({ type: 'SIDECAR_GET_SETTINGS' }, sub), null);
  assert.equal(checkGate({ type: 'SIDECAR_SECRET_GET', store: 'drafts' }, sub), null);
  assert.equal(checkGate({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} }, sub), null);
  for (const kind of [1, 5, 1111, 10013, 22242, 24242, 27235, 31234]) {
    assert.equal(checkGate({ type: 'SIDECAR_OWNER_SIGN', event: { kind } }, sub), null, 'kind ' + kind + ' should be allowed');
  }
  assert.equal(checkGate({ type: 'SIDECAR_OWNER_ENCRYPT', peer: 'me' }, sub), null);
  assert.equal(checkGate({ type: 'SIDECAR_OWNER_DECRYPT', peer: 'me' }, sub), null);

  // Different frameId OR different documentId on the SAME tab is still blocked!
  assert.equal(checkGate({ type: 'SIDECAR_GET_STATE' }, otherSub).ok, false);
  assert.equal(checkGate({ type: 'SIDECAR_GET_STATE' }, replacedDocSub).ok, false);

  // Simulated MV3 service worker sleep: memory cleared, hydrated from session storage
  activeOverlayFrames.clear();
  let dispatched = false;
  let hydratedResp = null;
  checkGate({ type: 'SIDECAR_OWNER_SIGN', event: { kind: 1 } }, sub, {
    overlayFramesLoad: async () => {
      activeOverlayFrames.set(42, { frameId: 9, documentId: 'doc-aaa', replyId: null, at: Date.now() });
    },
    handleControl: (_m, _s, send) => { dispatched = true; send({ ok: true, result: { id: 'signed' } }); },
    sendResponse: (r) => { hydratedResp = r; },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(dispatched, true, 'claimed frame must survive MV3 service worker restart via session hydration');
  assert.equal(hydratedResp && hydratedResp.ok, true);

  // Disallowed message types are hard-blocked even after claim
  for (const type of ['SIDECAR_UNLOCK', 'SIDECAR_SET_SETTINGS', 'SIDECAR_EXPORT_NSEC', 'SIDECAR_RESOLVE_APPROVAL', 'SIDECAR_EVENT', 'SIDECAR_ADD_ACCOUNT', 'SIDECAR_WIPE']) {
    assert.equal(checkGate({ type }, sub).ok, false, type + ' must be blocked from subframe');
  }

  // Non-drafts stores are hard-blocked
  for (const store of ['nwc', 'accounts', 'keys', '', null]) {
    assert.equal(checkGate({ type: 'SIDECAR_SECRET_GET', store }, sub).ok, false, 'store ' + store + ' must be blocked');
    assert.equal(checkGate({ type: 'SIDECAR_SECRET_SET', store, value: {} }, sub).ok, false, 'store ' + store + ' write must be blocked');
  }

  // PIN signing & non-reply event kinds are hard-blocked
  assert.equal(checkGate({ type: 'SIDECAR_OWNER_SIGN', pin: '123456', event: { kind: 1 } }, sub).ok, false, 'PIN signing must be blocked');
  for (const kind of [0, 3, 4, 7, 10002, 13194, 23194, 9734, 30023]) {
    assert.equal(checkGate({ type: 'SIDECAR_OWNER_SIGN', event: { kind } }, sub).ok, false, 'kind ' + kind + ' must be blocked');
  }

  // Cross-peer encrypt/decrypt clamp exists in handleControl
  assert.match(bgSrc, /case 'SIDECAR_OWNER_ENCRYPT':[\s\S]{0,400}sender\.frameId !== 0 && peer !== pk/);
  assert.match(bgSrc, /case 'SIDECAR_OWNER_DECRYPT':[\s\S]{0,400}sender\.frameId !== 0 && peer !== pk/);
});
