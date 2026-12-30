'use strict';

// THE REAL EXTENSION, RUNNING. Not a page with its worker faked: the unpacked extension loaded
// into a real Chrome, its real service worker holding a real keystore, its real side panel page
// talking to it, and a relay it reads from that is a socket on localhost.
//
// Why this exists. The browser tests next to it fake the worker and the relay pool and lift
// functions out of the panel, which is right for a decision inside one function and blind to
// everything between functions: what the worker answers, how the panel's own boot order and
// caches and timers interact, what chrome.tabs really does with a call. A report that "clicking
// does nothing" lives in exactly that gap, and could not be reproduced from the other side of it.
//
// How. Branded Chrome ignores --load-extension, so the extension is loaded the way automation
// tools do it: Extensions.loadUnpacked over a --remote-debugging-pipe. The panel is opened as a
// tab (chrome-extension://<id>/sidepanel.html), which runs the same document and scripts the side
// panel does, and is driven by Runtime.evaluate. The relay is a hand-rolled WebSocket server
// speaking just enough of NIP-01 (REQ, EVENT, CLOSE) to be read from.
//
// Nothing here touches the network or the user's browser: a fresh profile in a temp directory, a
// relay on 127.0.0.1, and an account made from a secret key written below.

const { spawn } = require('node:child_process');
const http = require('node:http');
const crypto = require('node:crypto');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = process.env.EXTENSION_ROOT || path.join(__dirname, '..', '..');   // EXTENSION_ROOT: a scratch copy, to prove a test fails on old code
const CHROME = require('./chrome-path').findChrome(); // never the Chrome you browse with: see helpers/chrome-path.js

const SK = { me: '05'.repeat(32), bea: '06'.repeat(32), cal: '07'.repeat(32), dan: '08'.repeat(32) };
const PIN = 'testpin1234';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- signing: nostr-tools, run in its own context so it sees its own Array and Uint8Array ----
let _nt = null;
function nostrTools() {
  if (_nt) return _nt;
  const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, console, URL, queueMicrotask });
  ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'nostr-tools.js'), 'utf8'), ctx);
  vm.runInContext(`
    const bytes = (hex) => Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));
    this.__sign = (json, sk) => NostrTools.finalizeEvent(JSON.parse(json), bytes(sk));
    this.__pk = (sk) => NostrTools.getPublicKey(bytes(sk));
    this.__decode = (code) => JSON.stringify(NostrTools.nip19.decode(code));
  `, ctx);
  _nt = {
    sign: (template, who) => JSON.parse(JSON.stringify(ctx.__sign(JSON.stringify(template), SK[who]))),
    pubkey: (who) => ctx.__pk(SK[who]),
    decode: (code) => JSON.parse(ctx.__decode(code)),
  };
  return _nt;
}

// ---- a relay: REQ, EVENT, CLOSE, over a WebSocket server written by hand ----
//
// `tls` ({ key, cert }) makes it a wss:// server and `http` ((req, res) => void) answers plain GETs, which is how
// a store-screenshot run serves a person's picture from a hostname Chrome has been told to send here.
// `onEvent(event, { push, events })` sees each event a client publishes, after it is stored: a pretend wallet answers there.
// `okFor(event)`, when given, shapes the relay's answer to a published event: { delayMs, ok,
// message }. A slow or refusing relay, for what the panel shows while it waits and when it fails.
// `maxFilterLimit` caps what one filter returns, newest first, as public relays do (500 is a common
// limit): a REQ naming more people than that gets back only some of them.
function startRelay({ delayMs = 0, tls = null, http: onHttp = null, onEvent = null, okFor = null, maxFilterLimit = 0 } = {}) {
  const events = [];
  const log = [];
  const live = new Set();   // open subscriptions, so an event arriving later is pushed to them
  const matches = (e, f) => {
    if (f.ids && !f.ids.includes(e.id)) return false;
    if (f.authors && !f.authors.includes(e.pubkey)) return false;
    if (f.kinds && !f.kinds.includes(e.kind)) return false;
    if (f.since && e.created_at < f.since) return false;
    if (f.until && e.created_at > f.until) return false;
    for (const k of Object.keys(f)) {
      if (k[0] === '#' && !e.tags.some((t) => t[0] === k.slice(1) && f[k].includes(t[1]))) return false;
    }
    return true;
  };
  const frame = (text) => {
    const p = Buffer.from(text);
    let head;
    if (p.length < 126) head = Buffer.from([0x81, p.length]);
    else if (p.length < 65536) head = Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
    else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(p.length), 2); }
    return Buffer.concat([head, p]);
  };
  // A new event: kept, and sent to every open subscription whose filter it matches.
  function push(ev) {
    events.push(ev);
    for (const e of live) if (e.filters.some((f) => matches(ev, f))) e.send(['EVENT', e.sub, ev]);
  }
  const handler = (q, r) => { if (onHttp) onHttp(q, r); else { r.writeHead(426); r.end(); } };
  const server = tls ? require('node:https').createServer(tls, handler) : http.createServer(handler);
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '
      + crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
    const send = (arr) => { try { socket.write(frame(JSON.stringify(arr))); } catch (_) { /* a closed socket */ } };
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 15;
        let len = buf[1] & 127;
        let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + 4 + len) return;
        const mask = buf.slice(off, off + 4);
        const data = Buffer.from(buf.slice(off + 4, off + 4 + len));
        for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
        buf = buf.slice(off + 4 + len);
        if (op === 8) { socket.end(); return; }
        if (op !== 1) continue;
        let msg;
        try { msg = JSON.parse(data.toString('utf8')); } catch (_) { continue; }
        if (msg[0] === 'REQ') {
          const [, sub, ...filters] = msg;
          log.push(filters);
          const answer = () => {
            for (const f of filters) {
              let hit = events.filter((e) => matches(e, f)).sort((a, b) => b.created_at - a.created_at);
              if (f.limit) hit = hit.slice(0, f.limit);
              if (maxFilterLimit) hit = hit.slice(0, maxFilterLimit);
              for (const e of hit) send(['EVENT', sub, e]);
            }
            send(['EOSE', sub]);
          };
          const wait = typeof delayMs === 'function' ? delayMs(filters) : delayMs;
          if (wait) setTimeout(answer, wait); else answer();
          const entry = { send, sub, filters, socket };
          live.add(entry);
        } else if (msg[0] === 'CLOSE') {
          for (const e of [...live]) if (e.socket === socket && e.sub === msg[1]) live.delete(e);
        } else if (msg[0] === 'EVENT') {
          const how = (okFor && okFor(msg[1])) || {};
          const ev = msg[1];
          const answer = () => {
            if (how.ok === false) { send(['OK', ev.id, false, how.message || 'blocked: refused']); return; }
            push(ev);
            send(['OK', ev.id, true, '']);
            if (onEvent) { try { onEvent(ev, { push, events }); } catch (_) { /* a hook must not break the relay */ } }
          };
          if (how.delayMs) setTimeout(answer, how.delayMs); else answer();
        }
      }
    });
    socket.on('close', () => { for (const e of [...live]) if (e.socket === socket) live.delete(e); });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ events, log, push, port: server.address().port, url: (tls ? 'wss://' : 'ws://') + '127.0.0.1:' + server.address().port, close: () => server.close() });
  }));
}

// ---- Chrome over a debugging pipe ----
// EVERY CHROME THIS PROCESS STARTED, killed when it exits. A test that hits its time limit is
// abandoned mid-await, so its finally never closes Chrome; npm test passes --test-force-exit so
// the file still ends, and this takes its browser with it instead of leaving it running.
const liveChromes = new Set();
process.on('exit', () => { for (const p of liveChromes) { try { p.kill('SIGKILL'); } catch (_) { /* gone */ } } });

function launchChrome(userDataDir, extraArgs = []) {
  const proc = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', `--user-data-dir=${userDataDir}`,
    '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', ...extraArgs, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  liveChromes.add(proc);
  proc.on('exit', () => liveChromes.delete(proc));
  const toChrome = proc.stdio[3];
  const fromChrome = proc.stdio[4];
  let n = 0;
  const pending = new Map();
  const listeners = [];
  let buf = '';
  fromChrome.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(JSON.stringify(msg.error))); else res(msg.result);
      } else listeners.forEach((f) => f(msg));
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = ++n;
    pending.set(id, { res, rej });
    toChrome.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
  return { proc, send, on: (f) => listeners.push(f), kill: () => { try { proc.kill('SIGKILL'); } catch (_) { /* gone */ } } };
}

// THE PUBLIC INDEXERS ARE STAND-INS, ALWAYS. The panel asks them for profiles, follow lists
// and relay lists, and publishes relay lists to them. The test keys above are well known, and
// the live indexers hold real lists for them: answered from the internet, a test's own relay
// lost to a stranger's newer list, and a test that published sent its list out into the world.
// So every indexer hostname is sent to one local relay that starts empty (`x.indexer`), which
// is what the real ones hold for a new account. A caller's own --host-resolver-rules come
// first (Chrome keeps one such flag, and its first matching rule wins), so a test that maps or
// blocks an indexer itself still can.
let _cert = null;
function localCert() {
  if (_cert) return _cert;
  const { execFileSync } = require('node:child_process');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(d, 'k.pem'), '-out', path.join(d, 'c.pem'), '-days', '2', '-subj', '/CN=indexer.test'], { stdio: 'ignore' });
  _cert = { key: fs.readFileSync(path.join(d, 'k.pem')), cert: fs.readFileSync(path.join(d, 'c.pem')) };
  fs.rmSync(d, { recursive: true, force: true });
  return _cert;
}
function indexerHosts() {
  try {
    require(path.join(ROOT, 'relay-policy.js'));
    const P = globalThis.SidecarRelayPolicy || {};
    // The starter relays too: a new account's setup publishes to them, and a test must never
    // reach the live ones.
    const urls = [...(P.INDEXER_RELAYS || []), ...(P.NIP65_INDEXER_RELAYS || []), ...(P.STARTER_RELAYS || [])];
    if (urls.length) return [...new Set(urls.map((u) => new URL(u).hostname))];
  } catch (_) { /* an older build */ }
  return ['purplepag.es']; // its only indexer before relay-policy.js listed them
}
function withIndexersLocal(args, port, { liveIndexers = false } = {}) {
  // A store-screenshot run with a live client keeps them live: the client in the same browser
  // reads the real indexers and starter relays, and Chrome's resolver rules cover every page.
  if (liveIndexers) return args.slice();
  const rules = indexerHosts().map((h) => `MAP ${h} 127.0.0.1:${port}`);
  const out = args.slice();
  const at = out.findIndex((a) => a.startsWith('--host-resolver-rules='));
  if (at === -1) out.push('--host-resolver-rules=' + rules.join(', '));
  else out[at] = out[at] + ', ' + rules.join(', ');
  if (!out.includes('--ignore-certificate-errors')) out.push('--ignore-certificate-errors');
  return out;
}

// Starts everything and returns a handle. Throws an error with .skip = true when this Chrome cannot load an unpacked
// extension over the pipe, which the tests turn into a skip rather than a failure.
//
// Options for a store-screenshot run: `bare` stops before a keystore exists (the first-run screens);
// `chromeArgs` are extra command-line flags; `relayOptions` go to the relay (see startRelay);
// `chromeArgsFor(relay)` builds flags that need the relay's port; `liveIndexers` leaves the
// public indexers and starter relays on the real network (never for a test, see withIndexersLocal).
async function startExtension({ relayDelayMs = 0, settings = {}, bare = false, chromeArgs = [], chromeArgsFor = null, relayOptions = {}, liveIndexers = false } = {}) {
  if (!CHROME) { const e = new Error('no Chrome found'); e.skip = true; throw e; }
  const relay = await startRelay({ delayMs: relayDelayMs, ...relayOptions });
  const indexer = await startRelay({ tls: localCert() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-real-'));
  const chrome = launchChrome(path.join(dir, 'profile'), withIndexersLocal([...chromeArgs, ...(chromeArgsFor ? chromeArgsFor(relay) : [])], indexer.port, { liveIndexers }));
  const cleanup = () => { chrome.kill(); relay.close(); indexer.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ } };
  try {
    await sleep(2000);
    let extId;
    try { extId = (await chrome.send('Extensions.loadUnpacked', { path: ROOT })).id; }
    catch (e) { const err = new Error('this Chrome cannot load an unpacked extension: ' + e.message); err.skip = true; throw err; }

    const errors = [];
    let session = null;
    const attach = async (url) => {
      const { targetId } = await chrome.send('Target.createTarget', { url });
      const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
      await chrome.send('Runtime.enable', {}, sessionId);
      return { targetId, sessionId };
    };
    chrome.on((m) => {
      if (session && m.sessionId === session.sessionId && m.method === 'Runtime.exceptionThrown') {
        errors.push((m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || m.params.exceptionDetails.text).split('\n')[0]);
      }
    });
    session = await attach(`chrome-extension://${extId}/sidepanel.html`);
    const evaluate = async (expression) => {
      const r = await chrome.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session.sessionId);
      if (r.exceptionDetails) throw new Error('page threw: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
      return r.result.value;
    };
    const message = (m) => evaluate(`new Promise((res) => chrome.runtime.sendMessage(${JSON.stringify(m)}, (r) => res(r)))`);
    const waitFor = async (expression, ms = 8000) => {
      const end = Date.now() + ms;
      let last;
      while (Date.now() < end) {
        try { last = await evaluate(expression); } catch (e) { last = undefined; }
        if (last) return last;
        await sleep(100);
      }
      throw new Error('timed out waiting for: ' + expression + ' (last: ' + JSON.stringify(last) + ')');
    };
    await sleep(1000);

    const nt = nostrTools();
    const me = nt.pubkey('me');
    const handle = {
      extId, relay, indexer, errors, nt, me, bea: nt.pubkey('bea'), cal: nt.pubkey('cal'), dan: nt.pubkey('dan'),
      sleep, evaluate, message, waitFor,
      // A browser-level DevTools command (Extensions.*, Target.*), for a test that acts as the browser does:
      // reloading the extension the way an update does, for one.
      browser: (method, params = {}) => chrome.send(method, params),
      sign: (template, who) => nt.sign(template, who),
      // An event on the relay, signed by `who`.
      put: (template, who) => { const e = nt.sign(template, who); relay.events.push(e); return e; },
      // The same, arriving now: open subscriptions are sent it as it happens, as when another device publishes.
      push: (template, who) => { const e = nt.sign(template, who); relay.push(e); return e; },
      // An expression run in the extension's service worker, for what only a browser's own UI starts there
      // (a right-click menu item): the test calls the same function the click would.
      // List all CDP targets (pages, OOPIF iframes, service workers) and attach to any existing target.
      targets: async () => (await chrome.send('Target.getTargets', { filter: [{ type: 'page' }, { type: 'iframe' }, { type: 'service_worker' }] })).targetInfos || [],
      attachTarget: async (targetId) => {
        const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
        await chrome.send('Runtime.enable', {}, sessionId);
        return {
          cdp: (method, params = {}) => chrome.send(method, params, sessionId),
          targetId,
          sessionId,
          evaluate: async (expression, { wait = true } = {}) => {
            const r = await chrome.send('Runtime.evaluate', { expression, awaitPromise: wait, returnByValue: true }, sessionId);
            if (r.exceptionDetails) throw new Error('target threw: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
            return r.result.value;
          },
          waitFor: async (expression, ms = 10000) => {
            const end = Date.now() + ms;
            let last;
            while (Date.now() < end) {
              try {
                const r = await chrome.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
                if (!r.exceptionDetails && r.result && r.result.value) return r.result.value;
                last = r.result && r.result.value;
              } catch (_) {}
              await sleep(100);
            }
            throw new Error('timed out waiting for target expr: ' + expression + ' (last: ' + JSON.stringify(last) + ')');
          },
        };
      },
      worker: async (expression) => {
        const { targetInfos } = await chrome.send('Target.getTargets', {});
        const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extId}/`));
        if (!sw) throw new Error('the service worker is not running');
        const { sessionId } = await chrome.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true });
        const r = await chrome.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error('worker threw: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
        return r.result.value;
      },
      // A web page in a tab of its own, the extension's content scripts running in it as in any page.
      // `evaluate(expression, { wait })` runs in the page; with wait: false it does not wait for a promise,
      // which is how a page starts a request (window.nostr...) that only ends when a person answers it.
      openPage: async (url) => {
        const page = await attach(url);
        // Handed back once the page has left about:blank and finished loading. A tab starts out blank and is
        // then navigated, and a script sent in between ran in the blank page and failed with "Execution
        // context was destroyed": the full suite lost a test to it now and then. A page that is still
        // loading after 15 seconds (a live client) is handed back as it is.
        for (const end = Date.now() + 15000; Date.now() < end; await sleep(50)) {
          try {
            const r = await chrome.send('Runtime.evaluate', { expression: "location.href !== 'about:blank' && document.readyState === 'complete'", returnByValue: true }, page.sessionId);
            if (r.result && r.result.value === true) break;
          } catch (_) { /* the context went with a navigation: ask the next one */ }
        }
        return {
          evaluate: async (expression, { wait = true } = {}) => {
            const r = await chrome.send('Runtime.evaluate', { expression, awaitPromise: wait, returnByValue: true }, page.sessionId);
            if (r.exceptionDetails) throw new Error('page threw: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
            return r.result.value;
          },
          // Press an element that lives inside a CLOSED shadow root, as the extension's in-page cards do: page script
          // cannot see into one, but the DevTools protocol can. Returns false when nothing matches.
          clickInShadow: async (selector) => {
            const { root } = await chrome.send('DOM.getDocument', { depth: -1, pierce: true }, page.sessionId);
            const seen = [root];
            for (let i = 0; i < seen.length; i++) {
              const n = seen[i];
              for (const c of [...(n.children || []), ...(n.shadowRoots || []), ...(n.contentDocument ? [n.contentDocument] : [])]) seen.push(c);
            }
            for (const n of seen) {
              if (n.nodeType !== 11) continue;   // a shadow root is a document fragment
              let hit = null;
              try { hit = await chrome.send('DOM.querySelector', { nodeId: n.nodeId, selector }, page.sessionId); } catch (_) { continue; }
              if (!hit || !hit.nodeId) continue;
              const { object } = await chrome.send('DOM.resolveNode', { nodeId: hit.nodeId }, page.sessionId);
              await chrome.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.click(); }' }, page.sessionId);
              return true;
            }
            return false;
          },
          // A real mouse click at a point in the page, by the DevTools input domain. Unlike element.click(), it counts as
          // a user gesture, which is what the clipboard and similar APIs ask for.
          clickAt: async (x, y) => {
            await chrome.send('Page.bringToFront', {}, page.sessionId);
            for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
              await chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 }, page.sessionId);
            }
          },
          // A real key press, by the DevTools input domain, so the browser's own editing runs
          // (what a caret does at a pill, at a line start) rather than a script's guess at it.
          // A key as a person presses it. `shift`, `alt`, `ctrl` and `meta` hold modifiers down;
          // `commands` names the editing commands the key stands for (DeleteWordBackward,
          // MoveLeftAndModifySelection, SelectAll, Undo…), which is how Chrome on a Mac is told
          // what Option+Backspace or Cmd+Z mean when the key comes from DevTools.
          press: async (key, { shift = false, alt = false, ctrl = false, meta = false, commands } = {}) => {
            const KEYS = { Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, Home: 36, End: 35, Enter: 13, Tab: 9, a: 65, b: 66, c: 67, i: 73, k: 75, v: 86, x: 88, z: 90 };
            const code = KEYS[key];
            const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
            const base = { key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers };
            await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...(commands ? { commands } : {}) }, page.sessionId);
            if (key === 'Enter' && !modifiers) await chrome.send('Input.dispatchKeyEvent', { type: 'char', text: '\r', key }, page.sessionId);
            await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, page.sessionId);
          },
          // Text as a keyboard (or an input method) delivers it: beforeinput, input, the lot.
          type: async (text) => { await chrome.send('Input.insertText', { text }, page.sessionId); },
          // The size of a browser window, from now on: for a page that lays itself out for the width it has while
          // it is being used, not only when it is photographed.
          viewport: async ({ width = 1280, height = 800, scale = 2 } = {}) => {
            await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }, page.sessionId);
          },
          // A picture of the page at the size of a browser window, as a PNG file.
          screenshot: async (file, { width = 1280, height = 800, scale = 2 } = {}) => {
            await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }, page.sessionId);
            await chrome.send('Page.bringToFront', {}, page.sessionId);
            await sleep(1200);
            const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page.sessionId);
            fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
          },
          // Any DevTools call on this page, for what the helpers above do not cover (drag and drop, input methods).
          cdp: (method, params = {}) => chrome.send(method, params, page.sessionId),
          close: () => chrome.send('Target.closeTarget', { targetId: page.targetId }),
        };
      },
      // The panel, reloaded: what opening it again after a reload is.
      reload: async () => { await evaluate('location.reload()'); await sleep(2500); await waitFor(`!document.getElementById('view-main').classList.contains('hidden')`, 15000); },
      // Every call the panel makes to chrome.tabs and chrome.windows, from now on, in order.
      recordTabs: () => evaluate(`(() => { window.__calls = []; for (const [o, n] of [[chrome.tabs, 'create'], [chrome.tabs, 'update'], [chrome.tabs, 'query'], [chrome.windows, 'update']]) { if (o[n].__wrapped) continue; const orig = o[n].bind(o); const w = (...a) => { __calls.push({ call: n, args: a.filter((x) => typeof x !== 'function') }); return orig(...a); }; w.__wrapped = true; o[n] = w; } })()`),
      calls: () => evaluate('JSON.parse(JSON.stringify(window.__calls || []))'),
      clearCalls: () => evaluate('window.__calls = []'),
      // The panel brought to the front, as it is when you use it: a hidden page's timers are held back.
      front: () => chrome.send('Page.bringToFront', {}, session.sessionId),
      size: ({ width = 360, height = 780 } = {}) => chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false }, session.sessionId),
      // A picture of the panel at its real width, as a PNG file: for looking at a change where it is seen.
      screenshot: async (file, { width = 360, height = 780 } = {}) => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false }, session.sessionId);
        await chrome.send('Page.bringToFront', {}, session.sessionId);
        await sleep(1200);
        const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, session.sessionId);
        require('fs').writeFileSync(file, Buffer.from(shot.data, 'base64'));
      },
      close: cleanup,
    };
    // A real account, signed in, reading from and writing to the local relay.
    //
    // AUTO-LOCK OFF FIRST. The worker locks the keystore when the system reports itself idle or
    // locked, and a new keystore auto-locks at thirty minutes. A Mac whose screen is asleep says
    // "locked" at any moment, which locked the account between one message and the next. Settings
    // written before the keystore exists win over its defaults, and 0 means never on a timer.
    await message({ type: 'SIDECAR_SET_SETTINGS', settings: { autoLockMinutes: 0, autoLockNoticeShown: true, ...(bare ? settings : {}) } });
    if (bare) return handle;
    const init = await message({ type: 'SIDECAR_INIT', pin: PIN });
    if (!init || !init.ok) throw new Error('keystore init failed: ' + JSON.stringify(init));
    let add = await message({ type: 'SIDECAR_ADD_ACCOUNT', secret: SK.me, name: 'Tester' });
    if (add && !add.ok && /locked/i.test(add.error || '')) {
      await message({ type: 'SIDECAR_UNLOCK', pin: PIN });
      add = await message({ type: 'SIDECAR_ADD_ACCOUNT', secret: SK.me, name: 'Tester' });
    }
    if (!add || !add.ok) throw new Error('adding the account failed: ' + JSON.stringify(add));
    await message({ type: 'SIDECAR_SET_RELAYS', relays: { [relay.url]: { read: true, write: true } } });
    await message({ type: 'SIDECAR_SET_SETTINGS', settings: { seasonalOffers: false, literaryQuotes: true, ...settings } });
    // Fixture seeding is not a user preference change — clear settings-sync dirty state so
    // unrelated browser/screenshot tests don't see a first-change opt-out toast on boot.
    await evaluate(`new Promise((res) => chrome.storage.local.remove('sidecar_settings_sync', res))`);
    return handle;
  } catch (e) {
    cleanup();
    throw e;
  }
}

module.exports = { startExtension, CHROME, sleep, _internals: { startRelay, nostrTools, SK, PIN, withIndexersLocal, indexerHosts, localCert } };

// SIDECAR_BROWSER=firefox runs the same tests in Firefox (real-extension-firefox.js).
if (process.env.SIDECAR_BROWSER === 'firefox') module.exports = { ...module.exports, ...require('./real-extension-firefox.js') };
