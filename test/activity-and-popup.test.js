'use strict';

// Two things that failed quietly: Activity dropping an entry when two were written at once, and
// an approval window Chrome refused to place, which left a request on a card nobody could see.
// The real functions from background.js, with storage and windows faked.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
function lift(decl) {
  const at = src.indexOf(decl);
  assert.ok(at !== -1, decl + ' is gone');
  let depth = 0;
  for (let i = src.indexOf('{', src.indexOf(')', at)); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('unbalanced ' + decl);
}

function activity(start = []) {
  const store = { sidecar_activity: start };
  const slow = () => new Promise((r) => setTimeout(r, 1));
  const ctx = vm.createContext({
    Promise, ACTIVITY_KEY: 'sidecar_activity', ACTIVITY_MAX: 200,
    sget: async (k) => { await slow(); return { [k]: structuredClone(store[k]) }; },
    sset: async (o) => { await slow(); if (ctx.full) { ctx.full = false; throw new Error('quota'); } Object.assign(store, structuredClone(o)); },
  });
  const chained = src.includes('function changeActivity(');
  vm.runInContext((chained ? 'let activityTurn = Promise.resolve();\n' + lift('function changeActivity(') + '\n' + lift('function logActivity(') : lift('async function logActivity(')) + '\nthis.logActivity = logActivity; this.changeActivity = typeof changeActivity === "function" ? changeActivity : null;', ctx);
  return { ctx, list: () => store.sidecar_activity };
}

test('fifty entries written at once are all kept, newest first', async () => {
  const a = activity();
  await Promise.all(Array.from({ length: 50 }, (_, n) => a.ctx.logActivity({ n })));
  assert.deepEqual(a.list().map((e) => e.n), Array.from({ length: 50 }, (_, i) => 49 - i));
});

test('clearing one account waits its turn, and the list stays capped', async () => {
  const a = activity(Array.from({ length: 200 }, (_, n) => ({ n, pubkey: 'a' })));
  await Promise.all([
    a.ctx.logActivity({ n: 'b1', pubkey: 'b' }),
    a.ctx.changeActivity((all) => all.filter((e) => e.pubkey !== 'a')),
    a.ctx.logActivity({ n: 'b2', pubkey: 'b' }),
  ]);
  assert.deepEqual(a.list().map((e) => e.n), ['b2', 'b1']);
  for (let i = 0; i < 205; i++) a.ctx.logActivity({ n: i });
  await a.ctx.logActivity({ n: 'last' });
  assert.equal(a.list().length, 200);
});

test('a write that failed does not stop the ones after it', async () => {
  const a = activity();
  a.ctx.full = true;
  await assert.rejects(a.ctx.logActivity({ n: 1 }), /quota/);
  await a.ctx.logActivity({ n: 2 });
  assert.deepEqual(a.list().map((e) => e.n), [2]);
});

test('every writer of the log goes through the one queue', () => {
  const writes = src.match(/\[ACTIVITY_KEY\]: /g) || [];
  assert.equal(writes.length, 1, 'a write outside changeActivity can still drop an entry');
});

function popup(refuse) {
  const asked = [];
  const ctx = vm.createContext({
    Promise, Math, POPUP_W: 400, POPUP_H: 600, popupWindowId: null, dlog() {},
    popupPlacement: async () => ({ left: -3000, top: 50 }),
    chrome: { runtime: { lastError: undefined }, windows: {
      create(o, cb) {
        asked.push({ ...o });
        const no = refuse(o);
        ctx.chrome.runtime.lastError = no ? { message: 'Invalid value for bounds.' } : undefined;
        cb(no ? undefined : { id: 7 });
        ctx.chrome.runtime.lastError = undefined;
      },
      get(id, o, cb) { cb({ tabs: [{ id: 3 }] }); },
      update(id, o, cb) { asked.push({ ...o }); const no = refuse(o); ctx.chrome.runtime.lastError = no ? { message: 'Invalid value for bounds.' } : undefined; if (cb) cb(); ctx.chrome.runtime.lastError = undefined; },
    }, tabs: { update() {} } },
  });
  vm.runInContext(lift('function createPopup(') + '\n' + lift('function navigatePopup(') + '\nthis.createPopup = createPopup; this.navigatePopup = navigatePopup;', ctx);
  return { ctx, asked };
}

test('a place Chrome refuses is given up, not the window', async () => {
  const p = popup((o) => o.left != null);
  await p.ctx.createPopup('prompt.html?id=1');
  assert.equal(p.ctx.popupWindowId, 7, 'nobody would have seen the card');
  assert.equal(p.asked.length, 2);
  assert.equal(p.asked[1].url, 'prompt.html?id=1');
  assert.equal(p.asked[1].focused, true);
});

test('a place Chrome accepts opens one window; one it cannot open at all still settles', async () => {
  const good = popup(() => false);
  await good.ctx.createPopup('x');
  assert.deepEqual([good.ctx.popupWindowId, good.asked.length], [7, 1]);
  const bad = popup(() => true);
  await bad.ctx.createPopup('x');
  assert.deepEqual([bad.ctx.popupWindowId, bad.asked.length], [null, 2]);
});

test('a window used again still comes to the front when its new place is refused', async () => {
  const p = popup((o) => o.left != null);
  p.ctx.popupWindowId = 7;
  assert.equal(await p.ctx.navigatePopup('x'), true);
  assert.deepEqual(p.asked.at(-1), { focused: true });
});
