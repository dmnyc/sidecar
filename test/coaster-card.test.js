'use strict';

// THE COASTER CARD ON THE HOME TAB. Off until a last day is set, which happens when Coaster is in a
// store; then it is shown once, under any other card, and either button puts it away for good. The
// real maybeShowCoasterCard against a stub page, as the Yule card's test does it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
require('../seasons.js');
const S = globalThis.SidecarSeasons;
const src = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const fn = src.slice(src.indexOf("const COASTER_CARD_UNTIL = '"), src.indexOf('// THE CALENDAR TOOK IT OFF.'));

function homePage({ until = '2027-03-31', day = '2027-01-10', store = {}, above = [], account = 'alice' } = {}) {
  const byId = new Map(), buttons = [], opened = [];
  class El {
    constructor(props = {}) { Object.assign(this, props); this.on = {}; this.kids = []; this.parent = null; }
    append() {} addEventListener(type, f) { this.on[type] = f; }
    remove() { const k = this.parent.kids; k.splice(k.indexOf(this), 1); byId.delete(this.id); }
    insertAdjacentElement(where, el) {
      if (where === 'afterbegin') { this.kids.unshift(el); el.parent = this; }
      else { const k = this.parent.kids; k.splice(k.indexOf(this) + 1, 0, el); el.parent = this.parent; }
      if (el.id) byId.set(el.id, el);
    }
  }
  const content = new El();
  for (const id of above.slice().reverse()) content.insertAdjacentElement('afterbegin', new El({ id }));
  const ctx = {
    SEASONS: S, state: { activePubkey: account }, Date,
    $: (id) => byId.get(id) || null, t: (x) => x,
    h: (tag, props) => { const el = new El(props); if (tag === 'button') buttons.push(el); return el; },
    document: { querySelector: () => content },
    chrome: { tabs: { create: ({ url }) => opened.push(url) },
      storage: { local: { get: (k, cb) => cb({ ...store }), set: (o) => Object.assign(store, o) } } },
  };
  vm.createContext(ctx);
  const arg = until === undefined || until === null ? '' : ', ' + JSON.stringify(until);
  vm.runInContext(fn + '\nmaybeShowCoasterCard(' + JSON.stringify({ devDate: day }) + arg + ');', ctx);
  return { ids: () => content.kids.map((k) => k.id), buttons, opened, store };
}

test('with no last day set there is no card', () => {
  assert.deepEqual(homePage({ until: '' }).ids(), []);
});

test('it is offered through its last day and not after', () => {
  assert.deepEqual(homePage().ids(), ['coaster-card']);
  assert.deepEqual(homePage({ day: '2027-03-31' }).ids(), ['coaster-card']);
  assert.deepEqual(homePage({ day: '2027-04-01' }).ids(), []);
});

test('it stands under the other cards, and waits for an account', () => {
  assert.deepEqual(homePage({ above: ['version-card', 'season-card', 'yule-card'] }).ids(),
    ['version-card', 'season-card', 'yule-card', 'coaster-card']);
  assert.deepEqual(homePage({ account: '' }).ids(), []);
});

test('either button puts it away for good, and See Coaster opens its page', () => {
  for (const [label, urls] of [['See Coaster', ['https://sidecar.top/coaster/']], ['Not now', []]]) {
    const page = homePage();
    page.buttons.find((b) => b.textContent === label).on.click();
    assert.deepEqual(page.ids(), [], label + ' left the card up');
    assert.deepEqual(page.opened, urls);
    assert.deepEqual(homePage({ store: page.store }).ids(), [], label + ' did not keep it away');
  }
});

test('its picture ships: it is in icons/, since assets/ is left out of the package', () => {
  const file = fn.match(/src: '([^']+)'/)[1];
  assert.match(file, /^icons\//);
  assert.ok(fs.existsSync(path.join(ROOT, file)));
});
