'use strict';

// The special editions: themes worn only for part of the year (seasons.js).
//
// Three things have to hold for one to work, and each fails silently when it does not:
//
//   THE CALENDAR   an edition resolves on the days of its window and on no others, so it
//                  arrives and leaves by itself without anyone opening the panel.
//   THE OVERLAY    wearing one never touches the account's own theme, so when it comes
//                  off (or the season ends) the account is back in exactly what it chose.
//   THE PLUMBING   every place that validates or resolves a theme knows the edition.
//                  An allowlist that misses it renders the default; a resolver that
//                  misses it shows the panel in October and the approval window in plain
//                  Speakeasy beside it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function seasons() {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(read('seasons.js'), ctx);
  return ctx.SidecarSeasons;
}
const S = seasons();
const day = (iso) => new Date(iso + 'T12:00:00');

// ---- the calendar ---------------------------------------------------------------------

test('Phantom Bouquet is worn from November 9 through December 6, both days included', () => {
  assert.equal(S.inSeason('phantom-bouquet', new Date('2026-11-08T23:59:59')), false);
  assert.equal(S.inSeason('phantom-bouquet', new Date('2026-11-09T00:00:00')), true, 'arrives as Sleepy Hollow leaves');
  assert.equal(S.inSeason('phantom-bouquet', new Date('2026-11-30T23:59:59')), true, 'runs on into December');
  assert.equal(S.inSeason('phantom-bouquet', new Date('2026-12-06T23:59:59')), true, 'lasts the whole of its last day');
  assert.equal(S.inSeason('phantom-bouquet', new Date('2026-12-07T00:00:00')), false);
  assert.equal(S.seasonId('phantom-bouquet', day('2027-11-20')), 'phantom-bouquet:2027');
});

test('no two editions are ever in season on the same day', () => {
  for (let d = new Date(2026, 0, 1, 12); d.getFullYear() === 2026; d.setDate(d.getDate() + 1)) {
    const open = S.current(d).map((e) => e.key);
    assert.ok(open.length <= 1, d.toDateString() + ' has ' + open.join(' and '));
  }
});

test('Aurora Borealis is worn from December 7 through January 17, across New Year', () => {
  assert.equal(S.inSeason('borealis', day('2026-12-06')), false, 'not offered before December 7');
  assert.equal(S.inSeason('borealis', day('2026-12-07')), true);
  assert.equal(S.inSeason('borealis', new Date('2026-12-07T00:00:00')), true, 'arrives at local midnight');
  assert.equal(S.inSeason('borealis', new Date('2026-12-31T23:59:59')), true, 'wears on New Year\u2019s Eve');
  assert.equal(S.inSeason('borealis', new Date('2027-01-01T00:00:00')), true, 'and still wears past midnight');
  assert.equal(S.inSeason('borealis', new Date('2027-01-17T23:59:59')), true, 'lasts the whole of its last day');
  assert.equal(S.inSeason('borealis', new Date('2027-01-18T00:00:00')), false, 'expires at midnight as January 18 begins');
  // The year an edition belongs to is the year its window OPENED, wrap and all: a
  // January wearing is the December window's season, keyed to 2026.
  assert.equal(S.seasonId('borealis', day('2026-12-20')), 'borealis:2026');
  assert.equal(S.seasonId('borealis', day('2027-01-10')), 'borealis:2026');
  assert.equal(S.seasonId('borealis', day('2027-12-20')), 'borealis:2027', 'and next winter is its own season');
});

test('Sleepy Hollow is worn from October 1 through November 8, both days included', () => {
  assert.equal(S.inSeason('sleepy-hollow', day('2026-09-30')), false);
  assert.equal(S.inSeason('sleepy-hollow', day('2026-10-01')), true);
  assert.equal(S.inSeason('sleepy-hollow', new Date('2026-10-01T00:00:00')), true, 'arrives at local midnight');
  assert.equal(S.inSeason('sleepy-hollow', new Date('2026-11-08T23:59:59')), true, 'lasts the whole of its last day');
  assert.equal(S.inSeason('sleepy-hollow', new Date('2026-11-09T00:00:00')), false, 'expires at midnight as November 9 begins');
  assert.equal(S.inSeason('sleepy-hollow', day('2027-10-15')), true, 'it comes back every year');
});

test('a window that crosses New Year belongs to the year it opened', () => {
  // None ships yet; the New Year edition will. Added to a copy of the list, not the real one.
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(read('seasons.js'), ctx);
  const s = ctx.SidecarSeasons;
  s.EDITIONS.push({ key: 'test-new-year', name: 'Test', mode: 'dark', from: [12, 26], to: [1, 7] });
  assert.equal(s.seasonId('test-new-year', day('2026-12-25')), null);
  assert.equal(s.seasonId('test-new-year', day('2026-12-26')), 'test-new-year:2026');
  assert.equal(s.seasonId('test-new-year', day('2027-01-07')), 'test-new-year:2026', 'January is still last year\'s season');
  assert.equal(s.seasonId('test-new-year', day('2027-01-08')), null);
});

test('the season id names one edition in one year, which is what the card is shown once for', () => {
  assert.equal(S.seasonId('sleepy-hollow', day('2026-10-20')), 'sleepy-hollow:2026');
  assert.equal(S.seasonId('sleepy-hollow', day('2027-10-20')), 'sleepy-hollow:2027');
  assert.equal(S.seasonId('sleepy-hollow', day('2026-12-01')), null);
  assert.equal(S.seasonId('no-such-edition', day('2026-10-20')), null);
});

test('a developer date stands in for today, and nothing else does', () => {
  assert.equal(S.now({ devDate: '2026-10-20' }).getMonth(), 9);
  assert.equal(S.now({ devDate: '2026-10-20' }).getDate(), 20);
  for (const junk of ['', 'tomorrow', '2026-10', 20261020, null, undefined]) {
    const before = Date.now();
    const got = S.now({ devDate: junk }).getTime();
    assert.ok(got >= before - 1000 && got <= Date.now() + 1000, JSON.stringify(junk) + ' was taken as a date');
  }
});

test('a year half typed into the developer date is not taken as a calendar', () => {
  // Chrome's date field keeps "0002" while a year is being typed, and new Date(2, ...) is 1902.
  for (const half of ['0002-12-10', '0020-12-10', '1999-12-10']) {
    const before = Date.now();
    const got = S.now({ devDate: half }).getTime();
    assert.ok(got >= before - 1000 && got <= Date.now() + 1000, half + ' was taken as a date');
  }
  assert.equal(S.now({ devDate: '2000-01-01' }).getFullYear(), 2000);
});

// ---- the overlay ------------------------------------------------------------------------

test('an edition resolves for the account wearing it, in season, and for no one else', () => {
  const settings = { theme: 'nixie', themeBy: { alice: 'bauhaus' }, seasonalBy: { alice: 'sleepy-hollow' } };
  assert.equal(S.resolve(settings, 'alice', day('2026-10-20')), 'sleepy-hollow');
  assert.equal(S.resolve(settings, 'bob', day('2026-10-20')), null, 'it dressed an account that never put it on');
  assert.equal(S.resolve(settings, 'alice', day('2026-11-09')), null, 'the season ended and it is still on');
  assert.equal(S.resolve(settings, '', day('2026-10-20')), null, 'the lock screen knows no account yet');
  assert.equal(S.resolve({ seasonalBy: { alice: 'speakeasy' } }, 'alice', day('2026-10-20')), null,
    'an ordinary theme stored as an edition resolved');
  assert.equal(S.resolve(null, 'alice'), null);
});

test('an edition is worn for the season it was put on in, and does not come back next year', () => {
  // The farewell that clears the stored choice runs only for the account open in the
  // panel, so a second account nobody opens between seasons still holds the value next
  // October. Recording the season keeps it from dressing that account again by itself.
  const worn = { seasonalBy: { alice: 'sleepy-hollow:2026' } };
  assert.equal(S.resolve(worn, 'alice', day('2026-10-20')), 'sleepy-hollow');
  assert.equal(S.resolve(worn, 'alice', day('2027-10-20')), null, 'last year\'s edition came back by itself');
  assert.equal(S.resolve({ seasonalBy: { alice: 'sleepy-hollow:2027' } }, 'alice', day('2026-10-20')), null);
  // A bare key, written before the season was recorded, still counts for the open season.
  assert.equal(S.resolve({ seasonalBy: { alice: 'sleepy-hollow' } }, 'alice', day('2026-10-20')), 'sleepy-hollow');
  assert.equal(S.keyOf('sleepy-hollow:2026'), 'sleepy-hollow');
  assert.equal(S.keyOf(undefined), '');
});

function panelResolver() {
  const src = read('sidepanel.js');
  const at = src.indexOf('function resolveTheme(');
  const body = src.slice(at, src.indexOf('\n  }\n', at) + 4);
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(read('seasons.js'), ctx);
  ctx.SEASONS = ctx.SidecarSeasons;
  vm.runInContext(body + '\nglobalThis.out = resolveTheme;', ctx);
  return ctx.out;
}

test('THE PANEL WEARS IT OVER THE ACCOUNT\'S OWN THEME, AND THE OWN THEME COMES BACK', () => {
  const r = panelResolver();
  const worn = { theme: 'nixie', themeBy: { alice: 'bauhaus' }, seasonalBy: { alice: 'sleepy-hollow' } };
  assert.equal(r({ ...worn, devDate: '2026-10-20' }, 'alice'), 'sleepy-hollow');
  assert.equal(r({ ...worn, devDate: '2026-11-09' }, 'alice'), 'bauhaus', 'the account\'s own theme did not come back');
  assert.equal(r({ ...worn, devDate: '2026-10-20' }, 'bob'), 'nixie');
});

test('putting one on or taking it off never writes the account\'s own theme', () => {
  const bg = read('background.js');
  const at = bg.indexOf("case 'SIDECAR_SET_SEASONAL_FOR': {");
  assert.ok(at !== -1, 'the background has no way to put an edition on');
  const h = bg.slice(at, bg.indexOf('break;', at));
  assert.match(h, /seasonalBy: map/);
  assert.doesNotMatch(h, /themeBy|theme: message/, 'wearing an edition writes the account\'s own theme');
  // Only an edition's key can be stored here: an ordinary theme name in seasonalBy would
  // never resolve, and an arbitrary string should not be written at all.
  assert.match(h, /if \(message\.theme && !SidecarSeasons\.isSeasonal\(message\.theme\)\) throw/);
});

test('the background stores the season, and refuses an edition out of season', async () => {
  const bg = read('background.js');
  const at = bg.indexOf("case 'SIDECAR_SET_SEASONAL_FOR': {");
  const body = bg.slice(bg.indexOf('{', at) + 1, bg.indexOf('break;', at));
  const run = async (stored, message) => {
    let saved = null;
    const ctx = {
      SidecarSeasons: S, message,
      sget: async () => ({ sidecar_settings: structuredClone(stored) }),
      sset: async (o) => { saved = structuredClone(o.sidecar_settings); },
    };
    vm.createContext(ctx);
    await vm.runInContext('(async () => { let result;' + body + '})()', ctx);
    return saved;
  };
  const inSeason = await run({ devDate: '2026-10-20' }, { pubkey: 'alice', theme: 'sleepy-hollow' });
  assert.equal(inSeason.seasonalBy.alice, 'sleepy-hollow:2026');
  await assert.rejects(run({ devDate: '2026-12-01' }, { pubkey: 'alice', theme: 'sleepy-hollow' }), /out of season/);
  const off = await run({ seasonalBy: { alice: 'sleepy-hollow:2026', bob: 'sleepy-hollow:2026' } }, { pubkey: 'alice', theme: '' });
  assert.deepEqual(off.seasonalBy, { bob: 'sleepy-hollow:2026' });
});

test('choosing a theme of your own takes an edition off, wherever it is chosen', () => {
  const src = read('sidepanel.js');
  const pick = src.slice(src.indexOf('const selectedTheme = card.dataset.theme;'));
  assert.match(pick.slice(0, 2400), /SIDECAR_SET_SEASONAL_FOR', pubkey: state\.activePubkey, theme: seasonal \? selectedTheme : ''/);
  const modal = src.slice(src.indexOf('function themeOverrideModal('));
  assert.match(modal.slice(0, 5000), /SIDECAR_SET_SEASONAL_FOR', pubkey: a\.pubkey, theme: ''/,
    'the account menu sets a theme the edition then hides');
});

// ---- the plumbing -------------------------------------------------------------------------

test('every place that resolves a theme resolves the edition first', () => {
  assert.match(read('sidepanel.js'), /const seasonal = SEASONS\.resolve\(settings, pubkey\);\n\s*if \(seasonal\) return seasonal;/);
  assert.match(read('compose.js'), /let name = window\.SidecarSeasons\.resolve\(settings, pubkey\)\n\s*\|\| \(by && pubkey && by\[pubkey\]\)/);
  const bg = read('background.js');
  assert.match(bg, /theme: SidecarSeasons\.resolve\(promptSettings, activePubkey\)\n\s*\|\| \(promptSettings\.themeBy/,
    'the approval window does not wear the edition the panel is wearing');
  // The pay card resolves for the account the SITE is bound to, never the active one; see
  // test/per-account-theme.test.js for why. The edition follows the same rule.
  assert.match(bg, /cardTheme: SidecarSeasons\.resolve\(st, cardAccount\) \|\|/);
});

test('every allowlist of theme names takes the editions from the one list', () => {
  assert.match(read('sidepanel.js'), /const validThemes = \[[^\]]*\]\.concat\(SEASONS\.KEYS\);/);
  assert.match(read('compose.js'), /const VALID_THEMES = \[[^\]]*\]\n\s*\.concat\(window\.SidecarSeasons\.KEYS\);/);
  assert.match(read('prompt.js'), /const THEMES = \[[^\]]*\]\n\s*\.concat\(window\.SidecarSeasons\.KEYS\);/);
  // content.js runs in a page and does not load seasons.js, so it names each edition.
  const card = read('content.js').match(/const CARD_THEMES = new Set\(\[([^\]]*)\]\)/)[1];
  for (const key of S.KEYS) assert.ok(card.includes("'" + key + "'"), key + ' is missing from CARD_THEMES');
});

test('THE ACCOUNT MENU OFFERS WHAT CAN BE WORN ALL YEAR, NOT THE EDITIONS', () => {
  // An edition chosen there would vanish at the end of its season with no say in it. The
  // gallery's own slot is where one is put on.
  const labels = read('sidepanel.js').match(/const THEME_LABELS = \[([\s\S]*?)\];/)[1];
  for (const key of S.KEYS) assert.ok(!labels.includes("'" + key + "'"), key + ' is in THEME_LABELS');
});

test('every page that applies a theme loads the calendar before its own script', () => {
  for (const page of ['sidepanel.html', 'compose.html', 'prompt.html', 'watch.html']) {
    const scripts = [...read(page).matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
    const at = scripts.indexOf('seasons.js');
    assert.ok(at !== -1, page + ' does not load seasons.js');
    const own = scripts.indexOf(page.replace('.html', '.js'));
    assert.ok(own > at, page + ' runs its script before seasons.js');
  }
  const bg = read('background.js');
  assert.match(bg, /importScripts\([^)]*'seasons\.js'/);
  const scripts = JSON.parse(read('manifest.json')).background.scripts;
  assert.ok(scripts.indexOf('seasons.js') !== -1 && scripts.indexOf('seasons.js') < scripts.indexOf('background.js'),
    'Firefox runs the background without the calendar');
});

test('every edition ships its sheet, and every page that links themes links it', () => {
  for (const ed of S.EDITIONS) {
    assert.ok(fs.existsSync(path.join(ROOT, 'themes', ed.key + '.css')), 'no themes/' + ed.key + '.css');
    assert.ok(['dark', 'light'].includes(ed.mode), ed.key + ' has no gallery half');
    for (const page of ['sidepanel.html', 'compose.html', 'prompt.html', 'help.html', 'wallets.html', 'welcome.html', 'watch.html']) {
      assert.ok(read(page).includes('href="themes/' + ed.key + '.css"'), page + ' does not link ' + ed.key + '.css');
    }
    const light = read('composer-core.js').match(/const LIGHT_THEMES = new Set\(\[([^\]]*)\]\)/)[1];
    assert.equal(light.includes("'" + ed.key + "'"), ed.mode === 'light', ed.key + ' is in the wrong half of LIGHT_THEMES');
  }
});

// ---- the card ----------------------------------------------------------------------------

test('THE CARD IS OFFERED ONCE A SEASON, AND NOT IN THE LAST FEW DAYS', () => {
  const src = read('sidepanel.js');
  const fn = src.slice(src.indexOf('function maybeShowSeasonCard('), src.indexOf('const farewellSaid'));
  assert.match(fn, /settings\.seasonalOffers === false\) return;/, 'the setting does not stop the card');
  assert.match(fn, /const id = SEASONS\.seasonId\(ed\.key, now\);/);
  assert.match(fn, /\(got\[SEASON_CARD_SEEN\] \|\| \[\]\)\.includes\(id\)\) return;/, 'an answered card comes back');
  assert.match(fn, /end - now > SEASON_CARD_QUIET_DAYS \* 86400000/);
  // The buttons have words, so they take their own row under the content (CLAUDE.md).
  assert.match(fn, /h\('div', \{ className: 'season-card-actions' \}, \[wear, later\]\)/);
  // Both answers are remembered, not just the yes.
  assert.match(fn, /later\.addEventListener\('click', done\);/);
});

test('the farewell clears the stored choice once the calendar has taken it off', () => {
  const src = read('sidepanel.js');
  const fn = src.slice(src.indexOf('function maybeSayFarewell('), src.indexOf('function paintSpecialEditions('));
  assert.match(fn, /const key = SEASONS\.keyOf\(/);
  assert.match(fn, /if \(!key \|\| !SEASONS\.isSeasonal\(key\) \|\| SEASONS\.resolve\(settings, pk\)\) return;/,
    'the farewell fires while the edition is still in season');
  assert.match(fn, /SIDECAR_SET_SEASONAL_FOR', pubkey: pk, theme: ''/);
});

// THE GOODBYE IS FOR AN EDITION THAT HAS GONE, not one that is back. Run against stub calls:
// a choice left over from an earlier season comes off either way, and only out of season
// does the panel say it is over.
async function farewell({ worn, devDate }) {
  const src = read('sidepanel.js');
  const fn = src.slice(src.indexOf('const farewellSaid'), src.indexOf('// The gallery\'s special-edition slot'));
  const calls = [], toasts = [];
  const ctx = {
    S, state: { activePubkey: 'alice' },
    call: async (m) => { calls.push(m); return {}; },
    toast: (msg) => toasts.push(msg),
    t: (x, v) => x.replace(/\{\{(\w+)\}\}/g, (_, k) => v[k]),
    I18N: { fmtDate: (d) => ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getMonth()] },
  };
  vm.createContext(ctx);
  vm.runInContext('const SEASONS = S;\n' + fn + '\nthis.go = (s) => maybeSayFarewell(s);', ctx);
  ctx.go({ devDate, seasonalBy: { alice: worn } });
  await new Promise((r) => setTimeout(r, 0));
  return { cleared: calls.some((m) => m.type === 'SIDECAR_SET_SEASONAL_FOR' && m.theme === ''), toasts };
}

test('a choice from an earlier season comes off quietly when the edition is in season again', async () => {
  assert.deepEqual(await farewell({ worn: 'borealis:2025', devDate: '2026-12-10' }), { cleared: true, toasts: [] },
    'told the edition was over while it is in season');
  assert.deepEqual(await farewell({ worn: 'sleepy-hollow:2025', devDate: '2026-10-20' }), { cleared: true, toasts: [] });
});

test('out of season the farewell still says so, and a choice for this season is left alone', async () => {
  assert.deepEqual(await farewell({ worn: 'borealis:2026', devDate: '2027-01-20' }),
    { cleared: true, toasts: ['Aurora Borealis is over for this year. It comes back in December.'] });
  assert.deepEqual(await farewell({ worn: 'borealis:2026', devDate: '2026-12-10' }), { cleared: false, toasts: [] });
});

test('new interface text goes through t()', () => {
  const src = read('sidepanel.js');
  const block = src.slice(src.indexOf('// ---- special editions: the seasonal themes'), src.indexOf('// ---- web of trust'));
  for (const s of ["t('Wear it')", "t('Not now')", "t('Special edition theme')", "t('Until {{date}}'", "t('Back to {{theme}}'"]) {
    assert.ok(block.includes(s), s + ' is not translated');
  }
  assert.doesNotMatch(block, /innerHTML/);
});

// BESIDE THE UPDATE CARD, NOT BEHIND IT. Everybody meets a new edition through an update,
// and the season card used to wait for the update card to be dismissed, which hid the offer
// until the panel happened to redraw. Run against stub storage and a stub page.
function seasonCardPage({ seen = [], updateCardUp = false } = {}) {
  const src = read('sidepanel.js');
  const fn = src.slice(src.indexOf('function maybeShowSeasonCard('), src.indexOf('const farewellSaid'));
  const byId = new Map();
  class El {
    constructor(props = {}) { Object.assign(this, props); this.dataset = {}; this.parent = null; }
    append() {} addEventListener() {} remove() {}
    querySelector() { return new El(); }
    insertAdjacentElement(where, el) {
      if (where === 'afterbegin') { this.kids.unshift(el); el.parent = this; }
      else { const kids = this.parent.kids; kids.splice(kids.indexOf(this) + 1, 0, el); el.parent = this.parent; }
      if (el.id) byId.set(el.id, el);
      return el;
    }
  }
  const content = new El(); content.kids = [];
  if (updateCardUp) content.insertAdjacentElement('afterbegin', new El({ id: 'version-card' }));
  const store = { seasonCardSeen: seen, versionCard: updateCardUp ? { to: '1.15.6' } : undefined };
  const ctx = {
    S, state: { activePubkey: 'alice' }, SEASON_CARD_SEEN: 'seasonCardSeen', SEASON_CARD_QUIET_DAYS: 3,
    $: (id) => byId.get(id) || null,
    h: (tag, props) => new El(props), t: (x) => x, icon: () => new El(), toast: () => {},
    seasonUntil: () => 'November 8', mountThemePreview: () => {}, scaleThemePreview: () => {},
    wearEdition: async () => {},
    document: { querySelector: () => content },
    chrome: { storage: { local: {
      get: (keys, cb) => cb({ ...store }),
      set: () => {},
    } } },
  };
  vm.createContext(ctx);
  vm.runInContext('const SEASONS = S;\n' + fn + '\nmaybeShowSeasonCard({ devDate: "2026-10-10" });', ctx);
  return content.kids.map((k) => k.id);
}

test('the season card stands under the update card instead of waiting behind it', () => {
  assert.deepEqual(seasonCardPage({ updateCardUp: true }), ['version-card', 'season-card'],
    'with the update card up, the season card was withheld or drawn above it');
  assert.deepEqual(seasonCardPage(), ['season-card']);
  assert.deepEqual(seasonCardPage({ seen: ['sleepy-hollow:2026'] }), [], 'an answered card came back');
});
