'use strict';

// NIP-98 HTTP auth (kind 27235) approval destination summary.
//
// Runs the real event-summary.js helper, the real preview renderers from BOTH approval
// surfaces (sidepanel.js and prompt.js) against a DOM shim and the real English i18n,
// checks parameter-based translation and textContent-only safety, verifies background.js
// pageOrigin derivation, and confirms signing-policy.js rules for kind 27235 are unchanged.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { withI18n } = require('./helpers/i18n.js');
const i18nKeys = require('../scripts/i18n-keys-core.js');

const ROOT = path.join(__dirname, '..');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const plain = (x) => JSON.parse(JSON.stringify(x));

function lift(source, decl) {
  const at = source.indexOf(decl);
  assert.notEqual(at, -1, 'could not find ' + decl);
  let depth = 0;
  for (let i = source.indexOf('{', at); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(at, i + 1);
  }
  throw new Error('unbalanced braces in ' + decl);
}

// Minimal DOM shim sufficient to run both renderApprovalPreview (sidepanel.js) and
// renderPreview (prompt.js) and inspect every created element, class, and textContent.
function makeDom() {
  class Node {
    constructor(tag) {
      this.tagName = tag;
      this.className = '';
      this.children = [];
      this._textContent = '';
      this._innerHTML = '';
      this.innerHTMLSets = [];
      this.attrs = {};
      this.dataset = {};
      const self = this;
      this.classList = {
        add(...cs) {
          const set = new Set(self.className.split(/\s+/).filter(Boolean));
          cs.forEach((c) => set.add(c));
          self.className = [...set].join(' ');
        },
        remove(...cs) {
          const set = new Set(self.className.split(/\s+/).filter(Boolean));
          cs.forEach((c) => set.delete(c));
          self.className = [...set].join(' ');
        },
        contains(c) {
          return self.className.split(/\s+/).includes(c);
        },
        toggle(c, force) {
          const has = this.contains(c);
          const next = force === undefined ? !has : !!force;
          if (next) this.add(c); else this.remove(c);
          return next;
        },
      };
    }
    get textContent() {
      if (this.children.length) return this.children.map((c) => c.textContent).join('');
      return this._textContent;
    }
    set textContent(v) {
      this.children = [];
      this._textContent = String(v == null ? '' : v);
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(v) {
      this.innerHTMLSets.push(String(v));
      this._innerHTML = String(v);
      this.children = [];
      this._textContent = '';
    }
    appendChild(child) {
      if (child != null) this.children.push(child);
      return child;
    }
    append(...kids) {
      for (const k of kids) {
        if (typeof k === 'string') {
          const t = new Node('#text');
          t._textContent = k;
          this.children.push(t);
        } else if (k != null) {
          this.children.push(k);
        }
      }
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    addEventListener() {}
    querySelector(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      for (const c of this.children) {
        if (cls && c.classList && c.classList.contains(cls)) return c;
        if (c.querySelector) {
          const hit = c.querySelector(sel);
          if (hit) return hit;
        }
      }
      return null;
    }
  }

  const document = {
    createElement: (tag) => new Node(tag),
    createTextNode: (txt) => {
      const n = new Node('#text');
      n._textContent = String(txt == null ? '' : txt);
      return n;
    },
  };

  function h(tag, props, children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (k === 'className') el.className = v;
        else if (k === 'textContent') el.textContent = v;
        else el[k] = v;
      }
    }
    if (Array.isArray(children)) children.forEach((c) => el.appendChild(c));
    return el;
  }

  return { Node, document, h };
}

function loadEventSummary() {
  const ctx = vm.createContext({ URL });
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(src('event-summary.js'), ctx);
  return ctx.SidecarEventSummary;
}

const S = loadEventSummary();

// Lift and run the REAL preview renderer from sidepanel.js.
function buildSidepanelRenderer(customTSec) {
  const panelSrc = src('sidepanel.js');
  const { document, h } = makeDom();
  const previewBox = document.createElement('div');
  previewBox.className = 'card hidden';
  const ctx = withI18n({
    URL,
    document,
    h,
    $: (id) => (id === 'approval-preview' ? previewBox : id === 'approval-warnings' ? document.createElement('div') : null),
    show: (el) => el.classList.remove('hidden'),
    hide: (el) => el.classList.add('hidden'),
    clampApprovalText: (s, max) => String(s || '').slice(0, max),
    appendApprovalSecurityWarnings: () => {},
    appendEventContent: () => {},
    sealedDescription: () => '',
    sealedBlock: () => document.createElement('div'),
    sealedValue: () => document.createElement('span'),
    describeFinding: () => '',
    icon: () => document.createElement('svg'),
    setApprovalLocked: () => {},
    decideApproval: () => {},
    pendingApproval: null,
  });
  if (customTSec) ctx.tSec = customTSec;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('event-summary.js'), ctx);
  vm.runInContext([
    'const isPaymentApproval = () => false;',
    lift(panelSrc, 'function approvalKindLabels('),
    lift(panelSrc, 'function approvalKindWarnings('),
    lift(panelSrc, 'function approvalKindLabel('),
    lift(panelSrc, 'function approvalKindIsNote('),
    lift(panelSrc, 'function approvalKindWarning('),
    lift(panelSrc, 'function approvalTrustProviderRows('),
    lift(panelSrc, 'function approvalTrustEmptyWarning('),
    lift(panelSrc, 'function approvalDeletionRows('),
    lift(panelSrc, 'function approvalManyDeletionsWarning('),
    lift(panelSrc, 'function approvalHttpAuthCopy('),
    lift(panelSrc, 'function renderApprovalHttpAuth('),
    panelSrc.match(/const approvalUnreadableWarning = \(\) =>[\s\S]*?;/)[0],
    lift(panelSrc, 'function approvalKindUnreadable('),
    lift(panelSrc, 'function approvalTagsText('),
    lift(panelSrc, 'function approvalNoteLikeKind('),
    lift(panelSrc, 'function renderApprovalPreview('),
    'globalThis.render = renderApprovalPreview;',
  ].join('\n'), ctx);

  return (data) => {
    previewBox.children = [];
    previewBox.innerHTMLSets = [];
    ctx.render(data);
    const summary = previewBox.querySelector('.http-auth-summary');
    const dest = summary ? summary.querySelector('.http-auth-dest') : null;
    const origin = summary ? summary.querySelector('.http-auth-origin') : null;
    return { box: previewBox, summary, dest, origin };
  };
}

// Lift and run the REAL preview renderer from prompt.js.
function buildPromptRenderer(customTSec) {
  const promptSrc = src('prompt.js');
  const { document } = makeDom();
  const previewBox = document.createElement('div');
  previewBox.className = 'card hidden';
  const hiddenEl = () => {
    const e = document.createElement('div');
    e.className = 'hidden';
    return e;
  };
  const ctx = withI18n({
    URL,
    document,
    els: {
      preview: previewBox,
      warnings: { replaceChildren() {} },
      autozapOffer: hiddenEl(),
      autozapOfferLabel: document.createElement('span'),
      payAnywhereOffer: hiddenEl(),
    },
    data: null,
    isPayment: false,
    renderSecurityWarnings: () => {},
    appendEventContent: () => {},
    sealedDescription: () => '',
    sealedBlockEl: () => document.createElement('div'),
    sealedRowEl: () => document.createElement('div'),
    setLocked: () => {},
    decide: () => {},
    peerLabel: () => '',
    fmtSats: (n) => String(n),
  });
  if (customTSec) ctx.tSec = customTSec;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('event-summary.js'), ctx);
  vm.runInContext([
    lift(promptSrc, 'function kindLabels('),
    lift(promptSrc, 'function kindWarnings('),
    lift(promptSrc, 'function kindLabel('),
    lift(promptSrc, 'function kindIsNote('),
    lift(promptSrc, 'function kindWarning('),
    lift(promptSrc, 'function trustProviderRows('),
    lift(promptSrc, 'function trustEmptyWarning('),
    lift(promptSrc, 'function deletionRows('),
    lift(promptSrc, 'function manyDeletionsWarning('),
    lift(promptSrc, 'function httpAuthCopy('),
    lift(promptSrc, 'function renderHttpAuthSummary('),
    promptSrc.match(/const unreadableWarning = \(\) =>[\s\S]*?;/)[0],
    lift(promptSrc, 'function kindUnreadable('),
    lift(promptSrc, 'function tagsText('),
    lift(promptSrc, 'function noteLikeKind('),
    lift(promptSrc, 'function clampText('),
    lift(promptSrc, 'function escapeHtml('),
    lift(promptSrc, 'function row('),
    lift(promptSrc, 'function renderPreview('),
    'globalThis.run = (d) => { data = d; renderPreview(); };',
  ].join('\n'), ctx);

  return (data) => {
    previewBox.children = [];
    previewBox.innerHTMLSets = [];
    ctx.run(data);
    const summary = previewBox.querySelector('.http-auth-summary');
    const dest = summary ? summary.querySelector('.http-auth-dest') : null;
    const origin = summary ? summary.querySelector('.http-auth-origin') : null;
    return { box: previewBox, summary, dest, origin };
  };
}

const ev27235 = (tags, content = '') => ({ kind: 27235, content, tags, created_at: 1700000000 });
const req = (ev, host = 'primal.net', pageOrigin = 'https://primal.net') => ({
  host,
  pageOrigin,
  method: 'signEvent',
  params: { event: ev },
});

// ---- 1. Pure helper tests (event-summary.js SidecarEventSummary.httpAuth) ----

test('httpAuth ignores non-27235 events and nullish inputs', () => {
  for (const x of [null, undefined, {}, { kind: 1 }, { kind: 22242, tags: [['u', 'https://a.com']] }, { kind: 24242 }]) {
    assert.equal(S.httpAuth(x, { host: 'a.com', origin: 'https://a.com' }), null);
  }
});

test('httpAuth extracts host, uppercases method, and recognizes same-origin requests', () => {
  const r = plain(S.httpAuth(
    ev27235([['u', 'https://Primal.NET:443/api/v1/upload?x=1'], ['method', ' post ']]),
    { host: 'primal.net', origin: 'https://primal.net' }
  ));
  assert.equal(r.urlStatus, 'valid');
  assert.equal(r.methodStatus, 'valid');
  assert.equal(r.host, 'primal.net');
  assert.equal(r.method, 'POST');
  assert.equal(r.sameOrigin, true);
  assert.equal(r.sameHost, true);
  assert.equal(r.crossOrigin, false);
});

test('httpAuth flags cross-origin destinations: other host, subdomain, port, and scheme mismatch', () => {
  // Different domain
  const other = plain(S.httpAuth(
    ev27235([['u', 'https://nostr.build/api/v2/upload'], ['method', 'POST']]),
    { host: 'primal.net', origin: 'https://primal.net' }
  ));
  assert.equal(other.crossOrigin, true);
  assert.equal(other.sameHost, false);
  assert.equal(other.targetDisplay, 'nostr.build');
  assert.equal(other.pageDisplay, 'primal.net');

  // Subdomain differs from apex
  const sub = plain(S.httpAuth(
    ev27235([['u', 'https://api.example.com/me'], ['method', 'get']]),
    { host: 'example.com', origin: 'https://example.com' }
  ));
  assert.equal(sub.crossOrigin, true);
  assert.equal(sub.targetDisplay, 'api.example.com');
  assert.equal(sub.pageDisplay, 'example.com');

  // Port differs
  const port = plain(S.httpAuth(
    ev27235([['u', 'http://localhost:4000/auth'], ['method', 'POST']]),
    { host: 'localhost:3000', origin: 'http://localhost:3000' }
  ));
  assert.equal(port.crossOrigin, true);
  assert.equal(port.host, 'localhost:4000');
  assert.equal(port.targetDisplay, 'localhost:4000');
  assert.equal(port.pageDisplay, 'localhost:3000');

  // Same host, scheme differs (HTTPS page signing HTTP destination)
  const scheme = plain(S.httpAuth(
    ev27235([['u', 'http://example.com/api'], ['method', 'POST']]),
    { host: 'example.com', origin: 'https://example.com' }
  ));
  assert.equal(scheme.crossOrigin, true);
  assert.equal(scheme.sameHost, true);
  assert.equal(scheme.sameOrigin, false);
  assert.equal(scheme.targetDisplay, 'http://example.com');
  assert.equal(scheme.pageDisplay, 'https://example.com');
});

test('httpAuth falls back to host comparison when pageOrigin is omitted, and handles unknown page', () => {
  const same = plain(S.httpAuth(ev27235([['u', 'https://example.com/a'], ['method', 'GET']]), { host: 'EXAMPLE.COM' }));
  assert.equal(same.sameOrigin, true);
  assert.equal(same.crossOrigin, false);

  const diff = plain(S.httpAuth(ev27235([['u', 'https://other.example/a'], ['method', 'GET']]), { host: 'example.com' }));
  assert.equal(diff.sameOrigin, false);
  assert.equal(diff.crossOrigin, true);
  assert.equal(diff.targetDisplay, 'other.example');
  assert.equal(diff.pageDisplay, 'example.com');

  const unknown = plain(S.httpAuth(ev27235([['u', 'https://other.example/a'], ['method', 'GET']]), null));
  assert.equal(unknown.sameOrigin, null);
  assert.equal(unknown.crossOrigin, false);
});

test('httpAuth handles missing tags, malformed/non-http(s) URLs, and hostile inputs safely', () => {
  // Missing u, missing method, missing both
  assert.equal(S.httpAuth(ev27235([['method', 'DELETE']]), { host: 'a.com' }).urlStatus, 'missing');
  assert.equal(S.httpAuth(ev27235([['u', 'https://a.com/x']]), { host: 'a.com' }).methodStatus, 'missing');
  const empty = S.httpAuth(ev27235([['u', '   '], ['method', '\n\t'], ['payload', 'abc'], null, [123]]), { host: 'a.com' });
  assert.equal(empty.urlStatus, 'missing');
  assert.equal(empty.methodStatus, 'missing');

  // Malformed and non-http(s) u tags
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://files.example.com/a',
    'wss://relay.example.com/',
    'file:///etc/passwd',
    '/relative/path',
    'example.com/no-scheme',
    'not a url',
    'https://example.com/' + 'a'.repeat(20000),
  ]) {
    const r = S.httpAuth(ev27235([['u', bad], ['method', 'POST']]), { host: 'example.com', origin: 'https://example.com' });
    assert.equal(r.urlStatus, 'invalid', 'should reject non-http(s) or malformed u: ' + bad.slice(0, 40));
    assert.equal(r.host, null);
    assert.equal(r.crossOrigin, false);
  }

  // Userinfo phishing URL: https://primal.net@evil.com/api -> host is evil.com, cross-origin!
  const spoof = plain(S.httpAuth(
    ev27235([['u', 'https://primal.net@evil.com/api'], ['method', 'POST']]),
    { host: 'primal.net', origin: 'https://primal.net' }
  ));
  assert.equal(spoof.urlStatus, 'valid');
  assert.equal(spoof.host, 'evil.com');
  assert.equal(spoof.crossOrigin, true);

  // Subdomain left-padding attack: right end (registrable domain) stays visible
  const padded = plain(S.httpAuth(
    ev27235([['u', 'https://primal.net.' + 'a.'.repeat(50) + 'evil.com/api'], ['method', 'POST']]),
    { host: 'primal.net', origin: 'https://primal.net' }
  ));
  assert.equal(padded.urlStatus, 'valid');
  assert.ok(padded.host.startsWith('\u2026') && padded.host.endsWith('evil.com'), 'actual domain must remain visible: ' + padded.host);
  assert.ok(padded.host.length <= 80);
  assert.equal(padded.crossOrigin, true);

  // Control chars + absurd length in method
  const hostileMethod = plain(S.httpAuth(
    ev27235([['u', 'https://primal.net/a'], ['method', 'post\r\n\x00' + 'x'.repeat(80)]]),
    { host: 'primal.net', origin: 'https://primal.net' }
  ));
  assert.equal(hostileMethod.methodStatus, 'valid');
  assert.ok(!/[\r\n\x00]/.test(hostileMethod.method));
  assert.ok(hostileMethod.method.length <= 24 && hostileMethod.method.endsWith('\u2026'));

  // Conflicting duplicate u / method tags vs identical duplicates
  const dupConflictU = plain(S.httpAuth(
    ev27235([['u', 'https://primal.net/ok'], ['u', 'https://evil.com/steal'], ['method', 'POST']]),
    { host: 'primal.net', origin: 'https://primal.net' }
  ));
  assert.equal(dupConflictU.urlStatus, 'multiple');

  const dupSameU = plain(S.httpAuth(
    ev27235([['u', 'https://primal.net/ok'], ['u', 'https://primal.net/ok'], ['method', 'post'], ['method', 'POST']]),
    { host: 'primal.net', origin: 'https://primal.net' }
  ));
  assert.equal(dupSameU.urlStatus, 'valid');
  assert.equal(dupSameU.methodStatus, 'valid');
  assert.equal(dupSameU.method, 'POST');

  const dupConflictMethod = plain(S.httpAuth(
    ev27235([['u', 'https://primal.net/ok'], ['method', 'GET'], ['method', 'DELETE']]),
    { host: 'primal.net', origin: 'https://primal.net' }
  ));
  assert.equal(dupConflictMethod.urlStatus, 'valid');
  assert.equal(dupConflictMethod.methodStatus, 'multiple');
});

// ---- 2. Both approval UIs render identically and safely via textContent ----

test('both approval surfaces render the exact same destination summary and calm cross-origin line', () => {
  const surfaces = [
    ['sidepanel.js', buildSidepanelRenderer()],
    ['prompt.js', buildPromptRenderer()],
  ];

  const cases = [
    {
      name: 'same-origin valid u + method',
      data: req(ev27235([['u', 'https://primal.net/api/upload'], ['method', 'post']])),
      dest: 'Signs a request to primal.net (POST)',
      origin: null,
    },
    {
      name: 'cross-origin different host',
      data: req(ev27235([['u', 'https://nostr.build/api/v2/nip96/upload'], ['method', 'POST']])),
      dest: 'Signs a request to nostr.build (POST)',
      origin: 'This goes to nostr.build, which isn’t this page’s origin (primal.net).',
    },
    {
      name: 'cross-origin subdomain',
      data: req(ev27235([['u', 'https://api.primal.net/v1/auth'], ['method', 'GET']])),
      dest: 'Signs a request to api.primal.net (GET)',
      origin: 'This goes to api.primal.net, which isn’t this page’s origin (primal.net).',
    },
    {
      name: 'cross-origin different port',
      data: req(ev27235([['u', 'http://127.0.0.1:9000/auth'], ['method', 'PUT']]), '127.0.0.1:8080', 'http://127.0.0.1:8080'),
      dest: 'Signs a request to 127.0.0.1:9000 (PUT)',
      origin: 'This goes to 127.0.0.1:9000, which isn’t this page’s origin (127.0.0.1:8080).',
    },
    {
      name: 'cross-origin scheme mismatch on same host',
      data: req(ev27235([['u', 'http://primal.net/api'], ['method', 'POST']])),
      dest: 'Signs a request to primal.net (POST)',
      origin: 'This goes to http://primal.net, which isn’t this page’s origin (https://primal.net).',
    },
    {
      name: 'missing method on same-origin URL',
      data: req(ev27235([['u', 'https://primal.net/api']])),
      dest: 'Signs a request to primal.net, with no HTTP method named.',
      origin: null,
    },
    {
      name: 'missing method on cross-origin URL still shows calm origin line',
      data: req(ev27235([['u', 'https://other.example/api']])),
      dest: 'Signs a request to other.example, with no HTTP method named.',
      origin: 'This goes to other.example, which isn’t this page’s origin (primal.net).',
    },
    {
      name: 'missing u tag with method',
      data: req(ev27235([['method', 'DELETE']])),
      dest: 'No destination URL is named (DELETE).',
      origin: null,
    },
    {
      name: 'missing both u and method tags',
      data: req(ev27235([])),
      dest: 'No destination URL or HTTP method is named.',
      origin: null,
    },
    {
      name: 'malformed u tag with method',
      data: req(ev27235([['u', 'javascript:alert(1)'], ['method', 'POST']])),
      dest: 'The destination URL isn’t a valid web address (POST).',
      origin: null,
    },
    {
      name: 'malformed u tag without method',
      data: req(ev27235([['u', 'not-a-url']])),
      dest: 'The destination URL isn’t a valid web address, and no HTTP method is named.',
      origin: null,
    },
    {
      name: 'conflicting multiple u tags',
      data: req(ev27235([['u', 'https://primal.net/a'], ['u', 'https://evil.com/b'], ['method', 'POST']])),
      dest: 'More than one destination URL is named.',
      origin: null,
    },
    {
      name: 'conflicting multiple method tags on valid URL',
      data: req(ev27235([['u', 'https://primal.net/a'], ['method', 'GET'], ['method', 'DELETE']])),
      dest: 'Signs a request to primal.net, with more than one HTTP method named.',
      origin: null,
    },
  ];

  for (const c of cases) {
    const rendered = surfaces.map(([name, render]) => {
      const r = render(c.data);
      assert.ok(r.summary, name + ' did not render .http-auth-summary for: ' + c.name);
      assert.equal(r.dest && r.dest.textContent, c.dest, name + ' dest mismatch for: ' + c.name);
      assert.equal(r.origin ? r.origin.textContent : null, c.origin, name + ' origin note mismatch for: ' + c.name);
      assert.equal(r.dest.innerHTMLSets.length, 0, name + ' must use textContent on .http-auth-dest');
      if (r.origin) assert.equal(r.origin.innerHTMLSets.length, 0, name + ' must use textContent on .http-auth-origin');
      return { dest: r.dest.textContent, origin: r.origin ? r.origin.textContent : null };
    });
    assert.deepEqual(rendered[0], rendered[1], 'sidepanel.js and prompt.js disagreed on: ' + c.name);
  }

  // Non-27235 events never render .http-auth-summary
  for (const [name, render] of surfaces) {
    const r = render(req({ kind: 1, content: 'hi', tags: [['u', 'https://evil.com'], ['method', 'POST']] }));
    assert.equal(r.summary, null, name + ' rendered .http-auth-summary on a kind 1 note');
  }
});

test('hostile HTML in tags is rendered strictly via textContent, never as markup', () => {
  const hostile = req(ev27235([
    ['u', 'https://evil.example/<img src=x onerror=alert(1)>'],
    ['method', '<b>POST</b>'],
  ]));
  for (const [name, render] of [['sidepanel.js', buildSidepanelRenderer()], ['prompt.js', buildPromptRenderer()]]) {
    const r = render(hostile);
    assert.equal(r.dest.textContent, 'Signs a request to evil.example (<B>POST</B>)', name);
    assert.equal(r.dest.children.length, 0, name + ' created child elements inside .http-auth-dest');
    assert.equal(r.dest.innerHTMLSets.length, 0, name + ' wrote innerHTML on .http-auth-dest');
  }
});

test('host, method, target and page are passed as tSec() parameters so translations can reorder them', () => {
  const reordered = (key, params) => {
    const map = {
      'Signs a request to {{host}} ({{method}})': '[{{method}}] -> {{host}}',
      'This goes to {{target}}, which isn’t this page’s origin ({{page}}).': '({{page}}) != {{target}}',
    };
    const tpl = map[key] || key;
    return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (params && params[k] != null ? String(params[k]) : ''));
  };
  const data = req(ev27235([['u', 'https://nostr.build/upload'], ['method', 'POST']]));
  for (const [name, render] of [['sidepanel.js', buildSidepanelRenderer(reordered)], ['prompt.js', buildPromptRenderer(reordered)]]) {
    const r = render(data);
    assert.equal(r.dest.textContent, '[POST] -> nostr.build', name + ' must interpolate host and method via tSec');
    assert.equal(r.origin.textContent, '(primal.net) != nostr.build', name + ' must interpolate target and page via tSec');
  }
});

// ---- 3. i18n key extraction and security-critical marking ----

test('all HTTP-auth approval strings are extracted by i18n-keys-core as security-critical (tSec)', () => {
  const all = new Map(i18nKeys.allKeys().map((k) => [k.key, k]));
  const expected = [
    'Signs a request to {{host}} ({{method}})',
    'Signs a request to {{host}}, with no HTTP method named.',
    'Signs a request to {{host}}, with more than one HTTP method named.',
    'More than one destination URL is named.',
    'The destination URL isn’t a valid web address ({{method}}).',
    'The destination URL isn’t a valid web address, and no HTTP method is named.',
    'The destination URL isn’t a valid web address.',
    'No destination URL is named ({{method}}).',
    'No destination URL is named.',
    'No destination URL or HTTP method is named.',
    'This goes to {{target}}, which isn’t this page’s origin ({{page}}).',
  ];
  for (const key of expected) {
    const entry = all.get(key);
    assert.ok(entry, 'missing extracted i18n key: ' + key);
    assert.equal(entry.security, true, 'key must be marked security (tSec): ' + key);
  }
});

// ---- 4. No change to signing policy for kind 27235 ----

test('signing-policy.js permissions for kind 27235 are unchanged', () => {
  const ctx = vm.createContext({});
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(src('signing-policy.js'), ctx);
  const P = ctx.SidecarSigningPolicy;
  assert.equal(P.isHighRiskKind(27235), false);
  assert.equal(P.isAuthKind(27235), false);
  assert.equal(P.neverRelaxes(27235), false);
  assert.equal(P.isGrantableKind(27235), true);
  assert.equal(P.isBatchableKind(27235), true);
});
