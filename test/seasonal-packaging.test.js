'use strict';

// The seasonal packaging gate: an edition's art ships only in a release tagged inside
// its window (scripts/seasonal-packaging.cjs, which scripts/package.sh runs on the
// staged tree). The calendar itself is seasons.test.js's subject; this file holds the
// packaging half — which edition's art survives which tag date, that the art glob
// cannot eat anything but art, and that a stage built from this very tree loses the
// right files. Windows are read from seasons.js the way the helper reads them, so a
// window change that forgets this file fails here.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const gate = require('../scripts/seasonal-packaging.cjs');

const ROOT = path.join(__dirname, '..');

function makeStage() {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-seasonal-'));
  fs.mkdirSync(path.join(stage, 'themes'));
  fs.copyFileSync(path.join(ROOT, 'seasons.js'), path.join(stage, 'seasons.js'));
  return stage;
}

function writeStage(stage, files) {
  for (const f of files) fs.writeFileSync(path.join(stage, f), 'x');
}

const list = (stage, dir) => fs.existsSync(path.join(stage, dir)) ? fs.readdirSync(path.join(stage, dir)) : [];

test('the gate strips exactly the editions out of season on the tag date', () => {
  const stage = makeStage();
  writeStage(stage, [
    'themes/sleepy-hollow-hollow.svg', 'themes/sleepy-hollow-tree-wide.svg', 'themes/sleepy-hollow.css',
    'themes/phantom-bouquet-floor.avif', 'themes/phantom-bouquet-drift-1.avif', 'themes/phantom-bouquet.css',
    'themes/patterns.css',
  ]);

  // A release tagged in October carries Sleepy Hollow and no Phantom Bouquet — the
  // branch carrying the new edition cannot leak it into an out-of-season hotfix.
  let removed = gate.stripOutOfSeasonArt(stage, '2026-10-06');
  assert.deepEqual(removed.sort(), ['themes/phantom-bouquet-drift-1.avif', 'themes/phantom-bouquet-floor.avif']);
  assert.deepEqual(list(stage, 'themes').sort(),
    ['patterns.css', 'phantom-bouquet.css', 'sleepy-hollow-hollow.svg', 'sleepy-hollow-tree-wide.svg', 'sleepy-hollow.css']);

  // The handoff day: the Phantom Bouquet release is the one Sleepy Hollow leaves.
  const stage2 = makeStage();
  writeStage(stage2, [
    'themes/sleepy-hollow-hollow.svg', 'themes/sleepy-hollow.css',
    'themes/phantom-bouquet-floor.avif', 'themes/phantom-bouquet.css',
  ]);
  removed = gate.stripOutOfSeasonArt(stage2, '2026-11-09');
  assert.deepEqual(removed, ['themes/sleepy-hollow-hollow.svg']);
  assert.deepEqual(list(stage2, 'themes').sort(), ['phantom-bouquet-floor.avif', 'phantom-bouquet.css', 'sleepy-hollow.css']);

  // After both windows close, neither ships.
  const stage3 = makeStage();
  writeStage(stage3, ['themes/sleepy-hollow-hollow.svg', 'themes/phantom-bouquet-floor.avif']);
  removed = gate.stripOutOfSeasonArt(stage3, '2026-12-07');
  assert.deepEqual(removed.sort(), ['themes/phantom-bouquet-floor.avif', 'themes/sleepy-hollow-hollow.svg']);
});

test('the handoff ships one edition per build, never both — a day missed beats an overlap', () => {
  const both = ['themes/sleepy-hollow-hollow.svg', 'themes/sleepy-hollow.css',
    'themes/phantom-bouquet-floor.avif', 'themes/phantom-bouquet.css'];

  // Sleepy Hollow's LAST day. A build tagged November 8 is still Sleepy Hollow's, and
  // carries no Phantom Bouquet art — the new edition misses this build entirely rather
  // than riding beside the one it replaces. The maintainer's rule (2026-10-06): rather
  // miss a day than have both special editions ship in the same build.
  const lastDay = makeStage();
  writeStage(lastDay, both);
  let removed = gate.stripOutOfSeasonArt(lastDay, '2026-11-08');
  assert.deepEqual(removed, ['themes/phantom-bouquet-floor.avif']);
  assert.ok(fs.existsSync(path.join(lastDay, 'themes', 'sleepy-hollow-hollow.svg')), 'Sleepy Hollow art must survive its own last day');

  // Phantom Bouquet's first. The swap is total: what one day ships whole, the next
  // ships not at all.
  const firstDay = makeStage();
  writeStage(firstDay, both);
  removed = gate.stripOutOfSeasonArt(firstDay, '2026-11-09');
  assert.deepEqual(removed, ['themes/sleepy-hollow-hollow.svg']);
  assert.ok(fs.existsSync(path.join(firstDay, 'themes', 'phantom-bouquet-floor.avif')), 'Phantom Bouquet art must ride its own first day');
});

test('no tag date in any year can leave two editions\u2019 art in one build', () => {
  // The gate keys on one date and the windows are disjoint, so both-editions-in-one-
  // build cannot happen by construction. This is that construction, swept over two
  // full years of tag dates — the same claim seasons.test.js makes for wearing, made
  // here for shipping.
  const stage = makeStage();
  const seasons = gate.loadSeasons(stage);
  for (let y = 2026; y <= 2027; y++) {
    for (let m = 0; m < 12; m++) {
      for (let d = 1, days = new Date(y, m + 1, 0).getDate(); d <= days; d++) {
        const date = new Date(y, m, d, 12);
        const open = seasons.EDITIONS.filter((e) => seasons.inSeason(e.key, date)).map((e) => e.key);
        assert.ok(open.length <= 1, y + '-' + (m + 1) + '-' + d + ' has ' + open.join(' and '));
      }
    }
  }
});

test('the gate is idempotent — a second run removes nothing', () => {
  const stage = makeStage();
  writeStage(stage, ['themes/phantom-bouquet-floor.avif']);
  assert.equal(gate.stripOutOfSeasonArt(stage, '2026-10-06').length, 1);
  assert.deepEqual(gate.stripOutOfSeasonArt(stage, '2026-10-06'), []);
  assert.deepEqual(list(stage, 'themes'), []);
  assert.ok(!fs.existsSync(path.join(stage, 'themes', 'phantom-bouquet-floor.avif')));
});

test('the art glob matches art and only art, for every edition on the books', () => {
  const stage = makeStage(); // seasons.js from the working tree, themes/ from it too
  for (const f of fs.readdirSync(path.join(ROOT, 'themes'))) fs.copyFileSync(path.join(ROOT, 'themes', f), path.join(stage, 'themes', f));
  const seasons = gate.loadSeasons(stage);
  const keys = seasons.EDITIONS.map((e) => e.key);

  // No key may be a dash-prefix of another, or the shorter key's glob would eat the
  // longer key's files on a day the longer one is in season and the shorter is not.
  for (const a of keys) for (const b of keys) {
    if (a !== b) assert.ok(!b.startsWith(a + '-'), `edition key ${b} collides with ${a}'s art glob`);
  }

  for (const key of keys) {
    const css = path.join(ROOT, 'themes', key + '.css');
    assert.ok(fs.existsSync(css), `themes/${key}.css is missing — the gate keeps stylesheets, so one must exist`);
    const art = gate.artFiles(stage, key);
    assert.ok(art.length > 0, `themes/${key}-* matched nothing — either the art moved or the key drifted from its files`);
    for (const rel of art) {
      assert.ok(rel.startsWith('themes/' + key + '-') && !rel.endsWith('.css'), rel + ' is not art');
      assert.notEqual(rel, 'themes/' + key + '.css');
    }
  }
});

test('a stage built from this very tree loses the right edition on each tag date', (t) => {
  const git = spawnSync('git', ['archive', 'HEAD'], { cwd: ROOT, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  if (git.error && git.error.code === 'ENOENT') { t.skip('git is not installed'); return; }
  assert.equal(git.status, 0, git.stderr.toString());

  const untar = (dir) => {
    fs.mkdirSync(dir, { recursive: true });
    const run = spawnSync('/bin/bash', ['-c', 'git archive HEAD | tar -x -C "$1"', 'untar', dir], { cwd: ROOT, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(run.status, 0, run.stderr.toString());
    return dir;
  };

  // November 9 or later: Phantom Bouquet's release — the one Sleepy Hollow leaves.
  const november = untar(fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-tag-nov-')));
  const sleepyArt = fs.readdirSync(path.join(november, 'themes'))
    .filter((f) => f.startsWith('sleepy-hollow-'))
    .reduce((s, f) => s + fs.statSync(path.join(november, 'themes', f)).size, 0);
  const stripped = gate.stripOutOfSeasonArt(november, '2026-11-09');
  const sleepyLeft = stripped.filter((f) => f.startsWith('themes/sleepy-hollow-'));
  assert.ok(stripped.length > 0, 'nothing was stripped — the gate went inert');
  assert.ok(sleepyLeft.length > 0, 'Sleepy Hollow art survives a November 9 release');
  assert.ok(fs.existsSync(path.join(november, 'themes', 'sleepy-hollow.css')), 'the stylesheet must ship even when its art does not');
  assert.ok(gate.artFiles(november, 'phantom-bouquet').length > 0, 'Phantom Bouquet art must ship in its own window');
  const kb = Math.round(sleepyArt / 1024);
  console.log(`    a November 9 release strips ${stripped.length} files (${kb} KB): ${stripped.join(', ')}`);

  // October: Sleepy Hollow's window — the edition not yet needed stays out.
  const october = untar(fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-tag-oct-')));
  const strippedOctober = gate.stripOutOfSeasonArt(october, '2026-10-06');
  assert.ok(strippedOctober.some((f) => f.startsWith('themes/phantom-bouquet-')), 'Phantom Bouquet art must not ship before its window opens');
  assert.ok(fs.existsSync(path.join(october, 'themes', 'phantom-bouquet.css')));
  assert.ok(fs.existsSync(path.join(october, 'themes', 'sleepy-hollow-tree-wide.svg')), 'Sleepy Hollow art ships in its own window');
});

test('the gate date can be named, later than the tag and not far, so the next edition is in the build', () => {
  // A release tagged Nov 7 is in store review over the Nov 9 handoff. Judged on its own
  // date it carries Sleepy Hollow and none of Phantom Bouquet, which then opens to a
  // package that cannot draw it.
  assert.equal(gate.resolveGateDate('2026-11-07', undefined), '2026-11-07', 'unset changes nothing');
  assert.equal(gate.resolveGateDate('2026-11-07', ''), '2026-11-07');
  const stage = makeStage();
  writeStage(stage, [
    'themes/sleepy-hollow-hollow.svg', 'themes/sleepy-hollow.css',
    'themes/phantom-bouquet-floor.avif', 'themes/phantom-bouquet.css',
  ]);
  const removed = gate.stripOutOfSeasonArt(stage, gate.resolveGateDate('2026-11-07', '2026-11-09'));
  assert.deepEqual(removed, ['themes/sleepy-hollow-hollow.svg'], 'the edition that starts is in, the one that ends is out');
  assert.deepEqual(list(stage, 'themes').sort(), ['phantom-bouquet-floor.avif', 'phantom-bouquet.css', 'sleepy-hollow.css']);
});

test('the named gate date fails closed: wrong shape, before the tag, or too far ahead', () => {
  assert.throws(() => gate.resolveGateDate('2026-11-07', '11/09/2026'), /YYYY-MM-DD/);
  assert.throws(() => gate.resolveGateDate('2026-11-07', '2026-11-06'), /before the tag date/);
  assert.equal(gate.resolveGateDate('2026-11-07', '2026-11-07'), '2026-11-07', 'the tag date itself is fine');
  assert.equal(gate.resolveGateDate('2026-11-07', '2026-11-21'), '2026-11-21', 'the limit is inclusive');
  assert.throws(() => gate.resolveGateDate('2026-11-07', '2026-11-22'), /the limit is 14/);
  assert.throws(() => gate.resolveGateDate('2026-11-07', '2027-11-09'), /the limit is 14/, 'a wrong year is caught');
});

test('the named gate date is read from the environment and announced, and an invalid one stops the build', () => {
  const { spawnSync } = require('node:child_process');
  const script = path.join(__dirname, '..', 'scripts', 'seasonal-packaging.cjs');
  const seasonsSrc = fs.readFileSync(path.join(__dirname, '..', 'seasons.js'), 'utf8');
  const stage = makeStage();
  fs.writeFileSync(path.join(stage, 'seasons.js'), seasonsSrc);
  writeStage(stage, ['themes/sleepy-hollow-hollow.svg', 'themes/phantom-bouquet-floor.avif']);
  const run = (date) => spawnSync(process.execPath, [script, stage, '2026-11-07'],
    { env: { ...process.env, SIDECAR_SEASON_DATE: date }, encoding: 'utf8' });
  const bad = run('2026-12-31');
  assert.equal(bad.status, 2, 'an out-of-range date is a failed build, never a quiet fallback');
  assert.match(bad.stderr, /the limit is 14/);
  assert.deepEqual(list(stage, 'themes').sort(), ['phantom-bouquet-floor.avif', 'sleepy-hollow-hollow.svg'], 'and strips nothing');
  const ok = run('2026-11-09');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /gate date 2026-11-09 \(SIDECAR_SEASON_DATE\), not the tag date 2026-11-07/);
  assert.deepEqual(list(stage, 'themes'), ['phantom-bouquet-floor.avif']);
});

test('no day of the year has two editions in season, so no package can carry both', () => {
  // The gate strips by date, so what keeps a package to one edition is that the windows never
  // overlap. Walk three years of days, leap day and New Year included.
  const seasons = gate.loadSeasons(ROOT);
  for (let d = new Date(2026, 0, 1, 12); d < new Date(2029, 0, 1, 12); d.setDate(d.getDate() + 1)) {
    const live = seasons.EDITIONS.filter((e) => seasons.inSeason(e.key, d)).map((e) => e.key);
    assert.ok(live.length <= 1, d.toDateString() + ' has ' + live.join(' and ') + ' in season at once');
  }
});

test('the gate refuses a stage that still holds two editions\' art', () => {
  const stage = makeStage();
  writeStage(stage, ['themes/sleepy-hollow-hollow.svg', 'themes/phantom-bouquet-floor.avif']);
  assert.deepEqual(gate.editionsWithArt(stage), ['sleepy-hollow', 'phantom-bouquet']);
  gate.stripOutOfSeasonArt(stage, '2026-11-09');
  assert.deepEqual(gate.editionsWithArt(stage), ['phantom-bouquet']);
  // A window that overlapped would leave both, and the command line stops there.
  const clash = makeStage();
  fs.writeFileSync(path.join(clash, 'seasons.js'),
    fs.readFileSync(path.join(ROOT, 'seasons.js'), 'utf8').replace('from: [11, 9]', 'from: [11, 1]'));
  writeStage(clash, ['themes/sleepy-hollow-hollow.svg', 'themes/phantom-bouquet-floor.avif']);
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'seasonal-packaging.cjs'), clash, '2026-11-05'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Two special editions would ship in one package/);
});

test('the Phantom Bouquet to Aurora Borealis handoff, and Aurora across New Year', () => {
  const all = ['themes/phantom-bouquet-floor.avif', 'themes/phantom-bouquet.css',
    'themes/borealis-night-wide.avif', 'themes/borealis-water-wide.png', 'themes/borealis.css'];

  // December 6, Phantom Bouquet's last day: its art ships and Aurora's does not.
  const lastDay = makeStage();
  writeStage(lastDay, all);
  assert.deepEqual(gate.stripOutOfSeasonArt(lastDay, '2026-12-06').sort(),
    ['themes/borealis-night-wide.avif', 'themes/borealis-water-wide.png']);

  // December 7: Aurora arrives and Phantom Bouquet's art leaves the package.
  const firstDay = makeStage();
  writeStage(firstDay, all);
  assert.deepEqual(gate.stripOutOfSeasonArt(firstDay, '2026-12-07'), ['themes/phantom-bouquet-floor.avif']);
  assert.deepEqual(list(firstDay, 'themes').sort(),
    ['borealis-night-wide.avif', 'borealis-water-wide.png', 'borealis.css', 'phantom-bouquet.css']);

  // A hotfix tagged in January still carries Aurora; one tagged January 18 does not.
  const january = makeStage();
  writeStage(january, all);
  assert.deepEqual(gate.stripOutOfSeasonArt(january, '2027-01-17'), ['themes/phantom-bouquet-floor.avif']);
  const after = makeStage();
  writeStage(after, all);
  assert.deepEqual(gate.stripOutOfSeasonArt(after, '2027-01-18').sort(),
    ['themes/borealis-night-wide.avif', 'themes/borealis-water-wide.png', 'themes/phantom-bouquet-floor.avif']);

  // Tagged December 6 for a store that publishes on the 7th, the named gate date
  // carries Aurora rather than the edition about to close.
  assert.equal(gate.resolveGateDate('2026-12-06', '2026-12-07'), '2026-12-07');
});
