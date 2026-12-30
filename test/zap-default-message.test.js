'use strict';

// Saved default zap message, per account:
//  - Sanitized on the way in (background) and on the way out (panel): single line, trimmed,
//    capped at 200 chars.
//  - Per-account isolation via sidecar_settings.zapMessageBy[pubkey], never global.
//  - Pre-filled on both zap surfaces (profile/stream/comment and bell/peek), with an inline
//    saver that stays hidden with zero height when idle.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const bg = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');

function liftFrom(src, decl) {
  const at = src.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl);
  let paren = 0;
  let i = src.indexOf('(', at);
  for (; i < src.length; i++) {
    if (src[i] === '(') paren++;
    else if (src[i] === ')' && --paren === 0) break;
  }
  const open = src.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(at, j + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}

function panelHelpers(initialDefault = '', activePubkey = 'aa'.repeat(32)) {
  const calls = [];
  const toasts = [];
  const fields = { 'default-zap-message': { value: initialDefault } };
  const classes = new Set(['hidden']);
  const btn = {
    textContent: '',
    listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    classList: {
      toggle(name, on) { on ? classes.add(name) : classes.delete(name); },
      contains: (n) => classes.has(n),
    },
  };
  const ctx = {
    ZAP_MESSAGE_MAX: 200,
    defaultZapMessage: initialDefault,
    state: { activePubkey },
    $: (id) => fields[id] || null,
    h: () => btn,
    t: (s) => s,
    call: async (msg) => { calls.push(msg); return { ok: true }; },
    toast: (msg, kind) => { toasts.push({ msg, kind }); },
  };
  vm.createContext(ctx);
  vm.runInContext(
    liftFrom(panel, 'function sanitizeZapMessage(') + '\n' +
    liftFrom(panel, 'function resolveZapMessage(') + '\n' +
    liftFrom(panel, 'function reportsFailure(') + '\n' +
    liftFrom(panel, 'function zapMessageSaver(') + '\n' +
    'globalThis.out = { sanitizeZapMessage, resolveZapMessage, zapMessageSaver, getDefault: () => defaultZapMessage };',
    ctx
  );
  return { ...ctx.out, btn, calls, toasts, fields };
}

function bgHandlerHarness() {
  const store = { sidecar_settings: {} };
  const fnStart = bg.indexOf('const ZAP_MESSAGE_MAX = 200;');
  assert.ok(fnStart !== -1, 'ZAP_MESSAGE_MAX not found in background.js');
  const fnEnd = bg.indexOf('\nconst AUTOZAP_ABS_MAX', fnStart);
  const fnSrc = bg.slice(fnStart, fnEnd);

  const caseStart = bg.indexOf("case 'SIDECAR_SET_ZAP_MESSAGE_FOR': {");
  assert.ok(caseStart !== -1, 'SIDECAR_SET_ZAP_MESSAGE_FOR not found in background.js');
  const caseEnd = bg.indexOf("\n      case 'SIDECAR_SET_SETTINGS':", caseStart);
  const caseSrc = bg.slice(caseStart, caseEnd);

  const ctx = vm.createContext({
    sget: async (k) => ({ [k]: store[k] }),
    sset: async (obj) => { Object.assign(store, obj); },
  });
  vm.runInContext(`
    ${fnSrc}
    this.run = async function (message) {
      let result;
      switch ('SIDECAR_SET_ZAP_MESSAGE_FOR') {
        ${caseSrc}
      }
      return result;
    };
  `, ctx);
  return { run: ctx.run, store };
}

test('sanitizeZapMessage trims, flattens whitespace, caps at 200 chars, and ignores non-strings', () => {
  const { sanitizeZapMessage } = panelHelpers();
  assert.equal(sanitizeZapMessage(undefined), '');
  assert.equal(sanitizeZapMessage(null), '');
  assert.equal(sanitizeZapMessage(123), '');
  assert.equal(sanitizeZapMessage('   '), '');
  assert.equal(sanitizeZapMessage('  Thanks!\n\t⚡  '), 'Thanks! ⚡');
  assert.equal(sanitizeZapMessage('a'.repeat(250)).length, 200);
});

test('resolveZapMessage isolates messages per account and never leaks across accounts', () => {
  const { resolveZapMessage } = panelHelpers();
  const pkA = 'aa'.repeat(32);
  const pkB = 'bb'.repeat(32);
  const settings = { zapMessageBy: { [pkA]: '  Great post!  ' } };
  assert.equal(resolveZapMessage(settings, pkA), 'Great post!');
  assert.equal(resolveZapMessage(settings, pkB), '');
  assert.equal(resolveZapMessage(settings, null), '');
  assert.equal(resolveZapMessage({}, pkA), '');
});

test('SIDECAR_SET_ZAP_MESSAGE_FOR fails closed without a valid pubkey and stores/clears per account', async () => {
  const pkA = '11'.repeat(32);
  const pkB = '22'.repeat(32);
  const hx = bgHandlerHarness();

  const bad1 = await hx.run({ pubkey: '', message: 'hi' });
  assert.equal(bad1.ok, false);
  const bad2 = await hx.run({ pubkey: 'not-a-pubkey', message: 'hi' });
  assert.equal(bad2.ok, false);

  const r1 = await hx.run({ pubkey: pkA, message: '  Stay\nhumble ⚡  ' });
  assert.equal(r1.ok, true);
  assert.equal(r1.message, 'Stay humble ⚡');
  assert.equal(hx.store.sidecar_settings.zapMessageBy[pkA], 'Stay humble ⚡');

  const r2 = await hx.run({ pubkey: pkB, message: 'GM' });
  assert.equal(r2.ok, true);
  assert.equal(hx.store.sidecar_settings.zapMessageBy[pkA], 'Stay humble ⚡', 'must not clobber pkA');
  assert.equal(hx.store.sidecar_settings.zapMessageBy[pkB], 'GM');

  // Clearing removes the key cleanly instead of leaving an empty string
  const r3 = await hx.run({ pubkey: pkA, message: '   ' });
  assert.equal(r3.ok, true);
  assert.equal(pkA in hx.store.sidecar_settings.zapMessageBy, false);
  assert.equal(hx.store.sidecar_settings.zapMessageBy[pkB], 'GM');
});

test('zapMessageSaver stays hidden when matching default, offers save/clear on edit, and updates Settings', async () => {
  const pk = 'cc'.repeat(32);
  const hx = panelHelpers('', pk);
  const noteEl = { value: '', listeners: {}, addEventListener(t, f) { this.listeners[t] = f; } };
  hx.zapMessageSaver(noteEl, null);

  assert.equal(hx.btn.classList.contains('hidden'), true);
  assert.equal(hx.btn.textContent, '');

  // Typing a new message shows Save message as default
  noteEl.value = 'Nice!';
  noteEl.listeners.input();
  assert.equal(hx.btn.classList.contains('hidden'), false);
  assert.equal(hx.btn.textContent, 'Save message as default');

  // Clicking saves via SIDECAR_SET_ZAP_MESSAGE_FOR and updates Settings input
  await hx.btn.listeners.click({});
  assert.equal(hx.getDefault(), 'Nice!');
  assert.equal(hx.fields['default-zap-message'].value, 'Nice!');
  assert.equal(hx.calls.length, 1);
  assert.deepEqual({ ...hx.calls[0] }, { type: 'SIDECAR_SET_ZAP_MESSAGE_FOR', pubkey: pk, message: 'Nice!' });
  assert.equal(hx.btn.classList.contains('hidden'), true);

  // Clearing the input while a default exists offers Clear default message
  noteEl.value = '';
  noteEl.listeners.input();
  assert.equal(hx.btn.classList.contains('hidden'), false);
  assert.equal(hx.btn.textContent, 'Clear default message');

  await hx.btn.listeners.click({});
  assert.equal(hx.getDefault(), '');
  assert.equal(hx.fields['default-zap-message'].value, '');
  assert.equal(hx.calls.length, 2);
  assert.deepEqual({ ...hx.calls[1] }, { type: 'SIDECAR_SET_ZAP_MESSAGE_FOR', pubkey: pk, message: '' });
  assert.equal(hx.btn.classList.contains('hidden'), true);
});

test('Settings HTML, both zap forms, and account removal wire default zap message', () => {
  assert.match(html, /id="default-zap-message"/);
  assert.match(panel, /defaultZapMessage = resolveZapMessage\(settings, state\.activePubkey\)/);
  assert.match(panel, /msgField\.value = resolveZapMessage\(settings, state\.activePubkey\)/);
  assert.match(panel, /zapMessageSaver\(note\)/);
  assert.match(panel, /zapMessageSaver\(comment, stop\)/);
  assert.match(bg, /'zapMessageBy'/);
});
