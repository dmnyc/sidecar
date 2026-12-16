'use strict';

// Issue #500 item 3: "Check my note" queries each relay we sent a post to by event id
// and reports which ones are actually serving it, catching relays that return OK and
// silently drop the event.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const coreSrc = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const composeSrc = fs.readFileSync(path.join(ROOT, 'compose.js'), 'utf8');
const panelSrc = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');

function lift(src, sig) {
  const start = src.indexOf(sig);
  if (start === -1) throw new Error('missing ' + sig);
  // Skip parameter list (which may contain destructuring braces) before counting body braces.
  let p = src.indexOf('(', start), pd = 0;
  for (; p < src.length; p++) {
    if (src[p] === '(') pd++;
    else if (src[p] === ')' && --pd === 0) break;
  }
  const body = src.indexOf('{', p);
  let d = 0, i = body;
  for (; i < src.length; i++) {
    if (src[i] === '{') d++;
    else if (src[i] === '}' && --d === 0) break;
  }
  return src.slice(start, i + 1);
}

const fill = (s, v) => (v ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => v[k]) : s);
const tn = (one, other, n, v) => fill(n === 1 ? one : other, Object.assign({ count: n }, v));

function mkEl(tag) {
  const e = {
    tag,
    children: [],
    parentNode: null,
    classes: new Set(),
    listeners: {},
    textContent: '',
    open: false,
    disabled: false,
    title: '',
    href: '',
  };
  e.classList = {
    add: (...c) => c.forEach((x) => x.split(/\s+/).filter(Boolean).forEach((k) => e.classes.add(k))),
    remove: (c) => e.classes.delete(c),
    toggle: (c, on) => (on ? e.classes.add(c) : e.classes.delete(c)),
    contains: (c) => e.classes.has(c),
  };
  e.append = (...kids) => {
    for (const k of kids) {
      if (!k) continue;
      if (typeof k === 'object') k.parentNode = e;
      e.children.push(k);
    }
  };
  e.insertBefore = (node, ref) => {
    const idx = e.children.indexOf(ref);
    node.parentNode = e;
    if (idx === -1) e.children.push(node);
    else e.children.splice(idx, 0, node);
    return node;
  };
  e.replaceChild = (next, prev) => {
    const idx = e.children.indexOf(prev);
    if (idx === -1) throw new Error('replaceChild: prev not found');
    next.parentNode = e;
    prev.parentNode = null;
    e.children[idx] = next;
    return prev;
  };
  e.replaceWith = (next) => {
    if (e.parentNode) e.parentNode.replaceChild(next, e);
  };
  e.contains = (target) => {
    if (target === e) return true;
    return e.children.some((c) => typeof c === 'object' && c.contains && c.contains(target));
  };
  e.addEventListener = (type, fn) => { e.listeners[type] = fn; };
  Object.defineProperty(e, 'innerHTML', {
    get: () => '',
    set: () => {
      for (const c of e.children) if (c && typeof c === 'object') c.parentNode = null;
      e.children = [];
    },
  });
  return e;
}

const h = (tag, props, kids) => {
  const e = mkEl(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (k === 'className') e.classList.add(v);
      e[k] = v;
    }
  }
  if (kids) e.append(...kids);
  return e;
};

const texts = (n) => [n.textContent, ...(n.children || []).flatMap(texts)].filter(Boolean);

function loadCoreApi() {
  const ctx = vm.createContext({
    h, t: fill, tn, URL, Map, Set, Array, Object, Promise, String, Error,
    setTimeout, clearTimeout,
  });
  vm.runInContext([
    coreSrc.slice(coreSrc.indexOf('  const PUBLISH_CAP_MS'), coreSrc.indexOf('  async function publishToRelays({')),
    lift(coreSrc, 'function groupRefusals('),
    lift(coreSrc, 'function refusalLines('),
    lift(coreSrc, 'function acceptedLine('),
    lift(coreSrc, 'function relayReportNode('),
    'const CHECK_CAP_MS = 6000;',
    lift(coreSrc, 'function checkPublishedEvent('),
    lift(coreSrc, 'function relayCheckNode('),
    'this.api = { publishRefusal, relayReportNode, checkPublishedEvent, relayCheckNode };',
  ].join('\n'), ctx);
  return ctx.api;
}

// ---- unit tests: checkPublishedEvent & relayCheckNode ----

test('checkPublishedEvent separates serving, silent-drop (EOSE), refused, and timed-out relays', async () => {
  const api = loadCoreApi();
  const closed = [];
  const res = await api.checkPublishedEvent({
    id: 'ev123',
    capMs: 60,
    relays: ['wss://good.example', 'wss://drop.example', 'wss://refused.example', 'wss://slow.example', 'wss://good.example'],
    subscribe: (url, filter, params) => {
      assert.equal(JSON.stringify(filter), JSON.stringify({ ids: ['ev123'], limit: 1 }));
      const sub = { close: (reason) => closed.push([url, reason]) };
      if (url === 'wss://good.example') {
        queueMicrotask(() => params.onevent({ id: 'ev123', content: 'hi' }));
      } else if (url === 'wss://drop.example') {
        queueMicrotask(() => params.oneose());
      } else if (url === 'wss://refused.example') {
        // Reproduces nostr-tools handleClose calling oneose synchronously before onclose.
        queueMicrotask(() => {
          params.oneose();
          params.onclose(['restricted: read-only']);
        });
      }
      // wss://slow.example never answers -> hits capMs timeout
      return sub;
    },
  });

  assert.deepEqual([...res.serving], ['wss://good.example']);
  assert.deepEqual([...res.missing], ['wss://drop.example']);
  assert.deepEqual(Array.from(res.failed, (f) => [f.url, f.code]), [
    ['wss://refused.example', 'refused'],
    ['wss://slow.example', 'timeout'],
  ]);
  assert.equal(res.total, 4, 'duplicate relay URLs are checked once');
  assert.equal(closed.length, 4, 'every subscription is closed once settled');
});

test('checkPublishedEvent ignores unrelated events and handles empty input cleanly', async () => {
  const api = loadCoreApi();
  const empty = await api.checkPublishedEvent({ id: '', relays: ['wss://a'], subscribe: () => {} });
  assert.deepEqual({ ...empty, serving: [...empty.serving], missing: [...empty.missing], failed: [...empty.failed] },
    { serving: [], missing: [], failed: [], total: 0 });

  const res = await api.checkPublishedEvent({
    id: 'want-id',
    capMs: 50,
    relays: ['wss://wrong.example'],
    subscribe: (_url, _filter, params) => {
      queueMicrotask(() => {
        params.onevent({ id: 'other-id' });
        params.oneose();
      });
      return { close() {} };
    },
  });
  assert.deepEqual([...res.serving], []);
  assert.deepEqual([...res.missing], ['wss://wrong.example']);
});

test('relayCheckNode renders an open details report with per-relay statuses', () => {
  const api = loadCoreApi();
  const node = api.relayCheckNode({
    serving: ['wss://relay.damus.io/'],
    missing: ['wss://silent.example/'],
    failed: [
      { url: 'wss://paid.example/', code: 'payment', text: 'payment required' },
      { url: 'wss://slow.example/', code: 'timeout', text: '' },
      { url: 'wss://gate.example/', code: 'refused', text: 'restricted: read-only' },
    ],
    total: 5,
  });
  assert.equal(node.tag, 'details');
  assert.equal(node.open, true);
  assert.equal(node.children[0].textContent, 'Found on 1 of 5 relays.');
  const rows = node.children[1].children;
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => [r.children[1].textContent, r.children[2].textContent]), [
    ['relay.damus.io', 'Serving'],
    ['silent.example', 'Not found'],
    ['paid.example', 'Payment required'],
    ['slow.example', 'Timed out'],
    ['gate.example', 'Refused'],
  ]);
  assert.equal(rows[4].children[2].title, 'restricted: read-only');

  const single = api.relayCheckNode({ serving: ['wss://solo.example'], missing: [], failed: [], total: 1 });
  assert.equal(single.children[0].textContent, 'Found on 1 of 1 relay.');
});

// ---- real local WebSocket relays + real nostr-tools SimplePool ----

const wsFrame = (text) => {
  const p = Buffer.from(text);
  let head;
  if (p.length < 126) head = Buffer.from([0x81, p.length]);
  else if (p.length < 65536) head = Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(p.length), 2); }
  return Buffer.concat([head, p]);
};

function startMockRelay(mode, decoyEvent) {
  const stored = [];
  const sockets = new Set();
  const server = http.createServer((_q, r) => { r.writeHead(426); r.end(); });
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    const key = req.headers['sec-websocket-key'];
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '
      + crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
    const send = (arr) => { try { socket.write(wsFrame(JSON.stringify(arr))); } catch (_) {} };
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
        if (msg[0] === 'EVENT') {
          const ev = msg[1];
          if (mode === 'serving') {
            stored.push(ev);
            send(['OK', ev.id, true, '']);
          } else if (mode === 'silent-drop' || mode === 'wrong-event') {
            // Claims OK, then drops the event!
            send(['OK', ev.id, true, '']);
          } else if (mode === 'refuse') {
            send(['OK', ev.id, false, 'restricted: read-only']);
          }
          // mode === 'hang': never replies
        } else if (msg[0] === 'REQ') {
          const [, sub, filter] = msg;
          if (mode === 'serving') {
            for (const ev of stored) {
              if (!filter.ids || filter.ids.includes(ev.id)) send(['EVENT', sub, ev]);
            }
            send(['EOSE', sub]);
          } else if (mode === 'silent-drop') {
            send(['EOSE', sub]);
          } else if (mode === 'wrong-event') {
            if (decoyEvent) send(['EVENT', sub, decoyEvent]);
            send(['EOSE', sub]);
          } else if (mode === 'refuse') {
            send(['CLOSED', sub, 'restricted: read-only']);
          }
          // mode === 'hang': never replies
        }
      }
    });
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => sockets.delete(socket));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({
      url: 'ws://127.0.0.1:' + server.address().port,
      close: () => new Promise((r) => {
        for (const s of sockets) { try { s.destroy(); } catch (_) {} }
        server.close(() => r());
      }),
    });
  }));
}

test('real nostr-tools SimplePool against 5 local WS relays: serving, silent-drop, refused, timeout, wrong-id', async () => {
  const ntCtx = vm.createContext({
    crypto: globalThis.crypto,
    WebSocket: globalThis.WebSocket,
    TextEncoder, TextDecoder, setTimeout, clearTimeout, console, URL,
  });
  ntCtx.self = ntCtx; ntCtx.window = ntCtx; ntCtx.globalThis = ntCtx;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'nostr-tools.js'), 'utf8'), ntCtx);
  const NT = ntCtx.NostrTools;

  const [signed, decoy] = vm.runInContext(`(() => {
    const sk = NostrTools.generateSecretKey();
    const now = Math.floor(Date.now() / 1000);
    return [
      NostrTools.finalizeEvent({ kind: 1, created_at: now, tags: [], content: 'hello relays' }, sk),
      NostrTools.finalizeEvent({ kind: 1, created_at: now - 5, tags: [], content: 'unrelated' }, sk),
    ];
  })()`, ntCtx);

  const relays = await Promise.all([
    startMockRelay('serving'),
    startMockRelay('silent-drop'),
    startMockRelay('refuse'),
    startMockRelay('hang'),
    startMockRelay('wrong-event', decoy),
  ]);
  const pool = new NT.SimplePool({ enableReconnect: false });
  const api = loadCoreApi();

  try {
    const urls = relays.map((r) => r.url);
    // Publish to the first 3 + wrong-event (hang would stall publish; we only need signed event on serving).
    await Promise.allSettled(pool.publish([urls[0], urls[1], urls[2], urls[4]], signed));

    const norm = (u) => NT.utils.normalizeURL(u);
    const res = await api.checkPublishedEvent({
      pool,
      relays: urls,
      id: signed.id,
      capMs: 350,
      normalize: norm,
    });

    assert.deepEqual([...res.serving], [norm(urls[0])], 'relay 0 serves the event');
    assert.deepEqual([...res.missing], [norm(urls[1]), norm(urls[4])], 'silent-drop and wrong-event relays report missing');
    assert.deepEqual(Array.from(res.failed, (f) => [f.url, f.code]), [
      [norm(urls[2]), 'refused'],
      [norm(urls[3]), 'timeout'],
    ], 'refused and hung relays report refused and timeout');
    assert.equal(res.total, 5);
  } finally {
    try { pool.close(relays.map((r) => r.url)); } catch (_) {}
    await Promise.all(relays.map((r) => r.close()));
  }
});

// ---- compose.js showPosted wiring ----

test('full-size composer receipt checks all published relays and swaps report in-place', async () => {
  const api = loadCoreApi();
  const sheet = mkEl('div');
  const queried = [];
  let relayState = 'first';

  const fakePool = {
    subscribeMany: ([url], filter, params) => {
      queried.push({ url, filter, hasAuth: typeof params.onauth === 'function' });
      queueMicrotask(() => {
        if (url === 'wss://good.example' || (relayState === 'second' && url === 'wss://drop.example')) {
          params.onevent({ id: filter.ids[0] });
        } else {
          params.oneose();
        }
      });
      return { close() {} };
    },
  };

  const copied = [];
  const confirmed = [];
  const ctx = vm.createContext({
    receiptShown: false,
    document: { querySelector: () => sheet, createElement: (tag) => mkEl(tag) },
    navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
    setTimeout: () => 1,
    clearTimeout: () => {},
    state: { activePubkey: 'pk' },
    call: async () => ({}),
    composer: { resolveClient: () => ({ url: (n) => 'https://client.example/' + n, label: 'Client' }) },
    neventFor: async () => 'nevent1abc',
    pool: () => fakePool,
    signAuth: async (e) => e,
    NT: { utils: { normalizeURL: (u) => u } },
    h, icon: () => mkEl('svg'), t: fill, tn,
    window: { location: { replace() {} }, close() {} },
    location: { pathname: '/compose.html', search: '' },
    history: { replaceState() {} },
    // The button's own "Copied" is the core's confirmAt, which has its own browser test;
    // here it is enough that the copy asks for it on this button.
    SC: { ...api, confirmAt: (el, o) => confirmed.push([el, o]) },
  });
  vm.runInContext(lift(composeSrc, 'async function showPosted(') + '\nthis.f = showPosted;', ctx);

  await ctx.f(
    { id: 'note-1', pubkey: 'pk', kind: 1 },
    { accepted: ['wss://good.example'], failed: [{ url: 'wss://drop.example', code: 'timeout', text: '' }], total: 2 },
    'note'
  );

  const closeX = sheet.children.find((k) => k.classes.has('compose-x'));
  assert.ok(closeX, 'corner X close button appears on the receipt');
  assert.equal(closeX.id, 'compose-x');
  assert.equal(closeX.title, 'Close this tab');
  const actions = sheet.children.find((k) => k.classes.has('compose-done-actions'));
  // The bottom row of quiet links: Write another, then Open saved drafts.
  const moreRow = sheet.children.find((k) => k.classes.has('compose-done-more'));
  assert.ok(moreRow, 'the quiet links row sits at the bottom of the receipt');
  const againBtn = moreRow.children.find((k) => k.classes.has('compose-cancel'));
  assert.ok(againBtn, 'Write another sits in the bottom subtle link slot');
  assert.equal(againBtn.textContent, 'Write another');
  assert.ok(moreRow.children.find((k) => k.classes.has('compose-done-drafts')), 'Open saved drafts sits beside it');
  assert.ok(sheet.children.indexOf(actions) < sheet.children.indexOf(moreRow), 'Write another sits below the action buttons');
  const linksRow = sheet.children.find((k) => k.classes.has('compose-done-links'));
  assert.ok(linksRow, 'utility links row appears on the receipt');
  assert.ok(sheet.children.indexOf(linksRow) < sheet.children.indexOf(actions), 'links row sits above the action buttons');
  const checkBtn = linksRow.children.find((k) => k.classes.has('compose-done-check'));
  assert.ok(checkBtn, 'Check my note text link appears in the receipt links row');
  assert.equal(checkBtn.textContent, 'Check my note');
  const copyBtn = linksRow.children.find((k) => k.classes.has('compose-done-copy'));
  assert.ok(copyBtn, 'Copy event ID text link sits alongside Check my note');
  assert.equal(copyBtn.textContent, 'Copy event ID');
  copyBtn.listeners.click();
  await Promise.resolve();
  assert.deepEqual(copied, ['nevent1abc']);
  assert.equal(confirmed.length, 1, 'the copy says so on its own button');
  assert.equal(confirmed[0][0], copyBtn);
  assert.equal(confirmed[0][1].label, 'Copied');
  assert.equal(confirmed[0][1].cls, 'is-copied');

  await checkBtn.listeners.click();
  assert.equal(checkBtn.disabled, false);
  assert.equal(checkBtn.textContent, 'Check again');
  assert.deepEqual(queried.map((q) => q.url), ['wss://good.example', 'wss://drop.example']);
  assert.ok(queried.every((q) => q.hasAuth), 'check queries carry onauth');

  const details = sheet.children.find((k) => k.classes.has('relay-check-report'));
  assert.ok(details && details.open, 'report swapped in-place with an open check report');
  assert.equal(details.children[0].textContent, 'Found on 1 of 2 relays.');

  // Clicking "Check again" updates the report in-place.
  relayState = 'second';
  await checkBtn.listeners.click();
  const updated = sheet.children.find((k) => k.classes.has('relay-check-report'));
  assert.equal(updated.children[0].textContent, 'Found on 2 of 2 relays.');
  assert.equal(sheet.children.filter((k) => k.classes.has('relay-check-report')).length, 1, 'no duplicate reports');
});

// ---- sidepanel.js showPostBanner wiring ----

test('side panel banner shows publish count upfront, places Check and Copy links on one row above Open, and renders per-relay results', async () => {
  const api = loadCoreApi();
  const banner = mkEl('div');
  const timers = { set: 0, cleared: 0 };
  const calls = [];
  const copied = [];
  const confirmed = [];

  const ctx = vm.createContext({
    $: (id) => (id === 'post-banner' ? banner : null),
    copyPlain: async (text) => { copied.push(text); },
    confirmAt: (el, o) => confirmed.push([el, o]),
    call: async () => ({}),
    resolveClient: () => ({ url: (n) => 'https://client.example/' + n, label: 'Jumble' }),
    neventFor: async () => 'nevent1xyz',
    h, icon: () => mkEl('svg'), show: () => {}, hide: () => {},
    document: { createElement: (tag) => mkEl(tag) },
    navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
    POLL_KIND: 1068, t: fill, state: { activePubkey: 'pk' },
    dismissPostBanner: () => {}, openPollResults: () => {},
    normalizeRelay: (u) => u,
    poolSubscribeMany: ([url], filter, params) => {
      calls.push({ url, filter });
      queueMicrotask(() => {
        if (url === 'wss://ok.example') params.onevent({ id: filter.ids[0] });
        else params.oneose();
      });
      return { close() {} };
    },
    setTimeout: () => { timers.set++; return 42; },
    clearTimeout: () => { timers.cleared++; },
    _postBannerTimer: null,
    window: { SidecarCore: api },
  });
  vm.runInContext(lift(panelSrc, 'async function showPostBanner(signed, isReply, report)') + '\nthis.runBanner = showPostBanner;', ctx);

  await ctx.runBanner(
    { id: 'ev-panel-1', kind: 1, pubkey: 'pk' },
    false,
    { accepted: ['wss://ok.example', 'wss://dropped.example'], failed: [], total: 2 }
  );

  assert.ok(banner.classes.has('post-banner-stacked'), 'banner stacks to show relay count, links row, and actions');
  const initialRelayRow = banner.children.find((k) => k.classes.has('post-banner-relays'));
  assert.ok(initialRelayRow, 'successful publish count is shown before clicking Check');
  assert.equal(initialRelayRow.textContent, 'Published to 2 relays.');

  const linksRow = banner.children.find((k) => k.classes.has('post-banner-links'));
  const actionsRow = banner.children.find((k) => k.classes.has('post-banner-actions'));
  assert.ok(linksRow, 'utility links row sits in the banner');
  assert.ok(banner.children.indexOf(linksRow) < banner.children.indexOf(actionsRow), 'links row sits above the Open button');
  assert.ok(!actionsRow.children.some((k) => k.classes.has('post-banner-check') || k.classes.has('post-banner-copy')), 'neither Check nor Copy is in the actions button row');

  const checkBtn = linksRow.children.find((k) => k.classes.has('post-banner-check'));
  assert.ok(checkBtn, 'Check my note text link is in the links row');
  assert.equal(checkBtn.textContent, 'Check my note');

  const copyBtn = linksRow.children.find((k) => k.classes.has('post-banner-copy'));
  assert.ok(copyBtn, 'Copy event ID text link sits alongside Check my note');
  assert.equal(copyBtn.textContent, 'Copy event ID');
  copyBtn.listeners.click();
  await Promise.resolve();
  assert.deepEqual(copied, ['nevent1xyz']);
  assert.equal(confirmed.length, 1, 'the copy says so on its own button');
  assert.equal(confirmed[0][0], copyBtn);
  assert.equal(confirmed[0][1].label, 'Copied');
  assert.equal(confirmed[0][1].cls, 'is-copied');

  const clearedBefore = timers.cleared;
  await checkBtn.listeners.click();
  assert.ok(timers.cleared > clearedBefore, 'auto-dismiss timer cancelled on click');
  assert.equal(ctx._postBannerTimer, null);
  assert.equal(checkBtn.textContent, 'Check again');
  assert.deepEqual(calls.map((c) => c.url), ['wss://ok.example', 'wss://dropped.example']);

  const reportEl = banner.children.find((k) => k.classes.has('relay-check-report'));
  assert.ok(reportEl && reportEl.classes.has('post-banner-relays') && reportEl.open);
  assert.equal(reportEl.children[0].textContent, 'Found on 1 of 2 relays.');
  assert.equal(banner.children.filter((k) => k.classes.has('post-banner-relays')).length, 1, 'replaces initial publish count in-place');
  assert.ok(banner.children.indexOf(reportEl) < banner.children.indexOf(linksRow), 'report stays above links row');
  assert.ok(banner.children.indexOf(linksRow) < banner.children.indexOf(actionsRow), 'links row stays above actions');
  assert.ok(texts(reportEl).includes('Not found'));
});

test('side panel banner replaces an existing partial-publish row and ignores stale checks', async () => {
  const api = loadCoreApi();
  const banner = mkEl('div');
  let resolveSlow;
  const ctx = vm.createContext({
    $: (id) => (id === 'post-banner' ? banner : null),
    call: async () => ({}),
    resolveClient: () => ({ url: (n) => 'https://client.example/' + n, label: 'Jumble' }),
    neventFor: async () => 'nevent1xyz',
    h, icon: () => mkEl('svg'), show: () => {}, hide: () => {},
    document: { createElement: (tag) => mkEl(tag) },
    POLL_KIND: 1068, t: fill, state: { activePubkey: 'pk' },
    dismissPostBanner: () => {}, openPollResults: () => {},
    normalizeRelay: (u) => u,
    poolSubscribeMany: ([url], filter, params) => {
      if (filter.ids[0] === 'ev-partial') {
        queueMicrotask(() => {
          if (url === 'wss://a') params.onevent({ id: 'ev-partial' });
          else params.oneose();
        });
      } else {
        resolveSlow = () => params.onevent({ id: filter.ids[0] });
      }
      return { close() {} };
    },
    setTimeout: () => 9,
    clearTimeout: () => {},
    _postBannerTimer: null,
    window: { SidecarCore: api },
  });
  vm.runInContext(lift(panelSrc, 'async function showPostBanner(signed, isReply, report)') + '\nthis.runBanner = showPostBanner;', ctx);

  // 1. Partial publish starts with collapsed relayReportNode; Check my note replaces it in-place.
  await ctx.runBanner(
    { id: 'ev-partial', kind: 1, pubkey: 'pk' },
    false,
    { accepted: ['wss://a'], failed: [{ url: 'wss://b', code: 'timeout', text: '' }], total: 2 }
  );
  assert.equal(banner.children.filter((k) => k.classes.has('post-banner-relays')).length, 1);
  const btn1 = banner.children.find((k) => k.classes.has('post-banner-links')).children.find((k) => k.classes.has('post-banner-check'));
  await btn1.listeners.click();
  const relayRows = banner.children.filter((k) => k.classes.has('post-banner-relays'));
  assert.equal(relayRows.length, 1, 'replaces partial-publish details in-place without duplicating');
  assert.ok(relayRows[0].classes.has('relay-check-report'));
  assert.equal(relayRows[0].children[0].textContent, 'Found on 1 of 2 relays.');

  // 2. Stale check: start check on ev-slow, then replace the banner with ev-newer before it finishes.
  await ctx.runBanner(
    { id: 'ev-slow', kind: 1, pubkey: 'pk' },
    false,
    { accepted: ['wss://a'], failed: [], total: 1 }
  );
  const slowBtn = banner.children.find((k) => k.classes.has('post-banner-links')).children.find((k) => k.classes.has('post-banner-check'));
  const pending = slowBtn.listeners.click();
  // Replace banner with a newer note while check is still in flight.
  await ctx.runBanner(
    { id: 'ev-newer', kind: 1, pubkey: 'pk' },
    true,
    { accepted: ['wss://a'], failed: [], total: 1 }
  );
  resolveSlow();
  await pending;
  assert.equal(banner.children.filter((k) => k.classes.has('relay-check-report')).length, 0,
    'stale check must not inject its report into a newer banner');
});
