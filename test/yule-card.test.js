'use strict';

// THE YULE LOG CARD ON THE HOME TAB. For the week up to Christmas it offers to light the fire in
// the stream player; it stays up as the way back all week, the X puts it away until next year,
// and it never shows outside the week or with live video turned off. The real
// maybeShowYuleCard, run against a stub page the way the season card's test runs its own.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
require('../seasons.js');
const S = globalThis.SidecarSeasons;
const Y = require('../yule-core.js');

function homePage({ settings = {}, seen, above = [] } = {}) {
  const src = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
  const fn = src.slice(src.indexOf("const YULE_CARD_SEEN = 'yuleCardSeen';"), src.indexOf('// THE CALENDAR TOOK IT OFF.'));
  const byId = new Map(), events = [], writes = [];
  class El {
    constructor(props = {}) { Object.assign(this, props); this.parent = null; this.on = {}; this.kids = []; }
    append() {} addEventListener(type, fn) { this.on[type] = fn; }
    remove() { const k = this.parent.kids; k.splice(k.indexOf(this), 1); byId.delete(this.id); }
    insertAdjacentElement(where, el) {
      if (where === 'afterbegin') { this.kids.unshift(el); el.parent = this; }
      else { const kids = this.parent.kids; kids.splice(kids.indexOf(this) + 1, 0, el); el.parent = this.parent; }
      if (el.id) byId.set(el.id, el);
      return el;
    }
  }
  const content = new El();
  for (const id of above.slice().reverse()) content.insertAdjacentElement('afterbegin', new El({ id }));
  const buttons = [];
  const listeners = new Set();
  const ctx = {
    SEASONS: S, window: { SidecarYule: Y, dispatchEvent: (e) => events.push(e.type) },
    CustomEvent: class { constructor(type) { this.type = type; } },
    $: (id) => byId.get(id) || null,
    h: (tag, props) => { const el = new El(props); if (tag === 'button') buttons.push(el); return el; },
    t: (x) => x, icon: () => new El(),
    document: { querySelector: () => content },
    chrome: { storage: { local: { get: (k, cb) => cb(seen ? { yuleCardSeen: seen } : {}), set: (o) => writes.push(o) },
      onChanged: { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f) } } },
  };
  vm.createContext(ctx);
  vm.runInContext(fn + '\nmaybeShowYuleCard(' + JSON.stringify(settings) + ');', ctx);
  return { ids: content.kids.map((k) => k.id), buttons, events, writes, byId, listeners };
}

test('in the week the card is on the home tab, under the update and season cards', () => {
  assert.deepEqual(homePage({ settings: { devDate: '2026-12-20' } }).ids, ['yule-card']);
  assert.deepEqual(homePage({ settings: { devDate: '2026-12-20' }, above: ['version-card', 'season-card'] }).ids,
    ['version-card', 'season-card', 'yule-card']);
});

test('outside the week, with live video off, or put away this year, there is no card', () => {
  assert.deepEqual(homePage({ settings: { devDate: '2026-12-17' } }).ids, []);
  assert.deepEqual(homePage({ settings: { devDate: '2026-12-26' } }).ids, []);
  assert.deepEqual(homePage({ settings: { devDate: '2026-12-20', liveVideoEnabled: false } }).ids, []);
  assert.deepEqual(homePage({ settings: { devDate: '2026-12-20' }, seen: '2026' }).ids, []);
  assert.deepEqual(homePage({ settings: { devDate: '2027-12-20' }, seen: '2026' }).ids, ['yule-card'], 'last year\'s X keeps it away for good');
});

test('Light the fire asks the player to play and leaves the card up; the X puts it away for the year', () => {
  const page = homePage({ settings: { devDate: '2026-12-20' } });
  const light = page.buttons.find((b) => b.textContent === 'Light the fire');
  light.on.click();
  assert.equal(page.events.join(), 'sidecar-play-yule');
  assert.ok(page.byId.get('yule-card'), 'the card stays as the way back to the fire');
  page.buttons.find((b) => b.className === 'switch-tip-x').on.click();
  assert.equal(JSON.stringify(page.writes), JSON.stringify([{ yuleCardSeen: '2026' }]));
  assert.equal(page.byId.get('yule-card'), undefined);
});

test('turning Live video off takes the card away, since the fire plays in that player', () => {
  const page = homePage({ settings: { devDate: '2026-12-20' } });
  assert.ok(page.byId.get('yule-card'));
  for (const f of [...page.listeners]) f({ sidecar_settings: { newValue: { theme: 'aegean' } } }, 'local');
  assert.ok(page.byId.get('yule-card'), 'another setting leaves it');
  for (const f of [...page.listeners]) f({ sidecar_settings: { newValue: { liveVideoEnabled: false } } }, 'local');
  assert.equal(page.byId.get('yule-card'), undefined);
  assert.equal(page.listeners.size, 0, 'and stops listening');
});

test('with Special editions’ cards switched off there is no Yule card, and switching them off takes it away', () => {
  assert.deepEqual(homePage({ settings: { devDate: '2026-12-20', seasonalOffers: false } }).ids, []);
  const page = homePage({ settings: { devDate: '2026-12-20' } });
  assert.ok(page.byId.get('yule-card'));
  for (const f of [...page.listeners]) f({ sidecar_settings: { newValue: { seasonalOffers: false } } }, 'local');
  assert.equal(page.byId.get('yule-card'), undefined);
  assert.equal(page.listeners.size, 0);
});
