#!/usr/bin/env node
'use strict';
// Does the store gallery need a new pass? Draws the gallery twice, from the last release and from
// this commit, and compares the pictures. Exits 0 when every image comes out the same, 1 when one changed,
// and 2 when it could not tell.
//
//   node scripts/store-screenshots/needed.js [TAG [REF]] [--files-only]
//
// TAG is the release the live gallery was made for (default: the latest v* tag), REF the commit to
// judge (default: HEAD).
//
// Both drawings use today's capture scripts, the same test keys, the same pretend wallet and the
// same plain stand-in for the client's page, so the only thing that differs between them is the
// extension itself. Two drawings of one tree come out the same to the pixel, so a difference here
// is a change in what the gallery shows, and no difference means the live set still shows the
// product. A list of changed files cannot say that: a quote, a date entry or a shared rule in
// styles.css reaches the panel without its file looking like interface, and most of a change to
// styles.css never reaches the five pictures.
//
// What it does not see: the client's own page beside the two approval cards (a live site, not
// ours), and a change to what the capture photographs (run.js, capture.js, the layout), which
// moves both drawings alike. It says so when the capture changed.
//
// --files-only   skip the drawing and list the interface files that changed: a quick guess, not
//                an answer.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');

const INTERFACE = [
  /^sidepanel\.(html|js)$/,
  /^styles\.css$/,
  /^(welcome|wallets|prompt|compose|thread|highlight)\.(html|css|js)$/,
  /^themes\//,
  /^icons\//,
  /^fonts\//,
];
// The capture itself: a change here moves both drawings alike, so the comparison cannot see it.
// The checker, its README and the recipes for a live client draw nothing here, so they are not on it.
const CAPTURE = [/^scripts\/store-screenshots\/(run|capture|compose|layout|personas|wallet-sim)\.js$/, /^scripts\/store-screenshots\/manifest\.json$/, /^test\/helpers\/real-extension\.js$/];

const interfaceFiles = (files) => files.filter((f) => INTERFACE.some((re) => re.test(f)));
const captureFiles = (files) => files.filter((f) => CAPTURE.some((re) => re.test(f)));

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

// Every picture a run writes into `dir`: the five gallery images for each browser, and the scenes
// they are made of. Names are relative to `dir`.
function picturesIn(dir) {
  const { manifest } = require('./layout.js');
  const gallery = manifest.images.flatMap((im) => [im.file, path.join('firefox', im.file)]);
  const panels = path.join(dir, 'panels');
  const scenes = fs.existsSync(panels) ? fs.readdirSync(panels).filter((f) => f.endsWith('.png')).sort().map((f) => path.join('panels', f)) : [];
  return { gallery, scenes };
}

// Compares two runs. Returns { gallery: [{ name, same, pixels, scenes }], scenes: [...] }. A picture
// missing from either side counts as changed. A gallery image is changed when it differs or when
// any scene drawn into it does: the scenes are drawn at twice the size they are shown, and a real
// change (the coupe redrawn in a logo's corner) can shrink under the allowance once scaled down.
function compareRuns(before, after) {
  const { pixelDifference, SAME_PIXELS, rolesOf } = require('./select.js');
  const { manifest } = require('./layout.js');
  const one = (name) => {
    const a = path.join(before, name), b = path.join(after, name);
    if (!fs.existsSync(a) || !fs.existsSync(b)) return { name, same: false, pixels: Infinity, missing: !fs.existsSync(a) ? 'before' : 'after' };
    const { pixels } = pixelDifference(a, b);
    return { name, same: pixels <= SAME_PIXELS, pixels };
  };
  const names = picturesIn(after);
  const sceneNames = [...new Set([...picturesIn(before).scenes, ...names.scenes])].sort();
  const scenes = sceneNames.map(one);
  const sceneOf = Object.fromEntries(scenes.map((r) => [path.basename(r.name, '.png'), r]));
  const gallery = names.gallery.map((name) => {
    const image = manifest.images.find((im) => im.file === path.basename(name));
    const moved = rolesOf(image).map((role) => sceneOf[role]).filter((r) => r && !r.same).map((r) => path.basename(r.name, '.png'));
    const row = one(name);
    return { ...row, same: row.same && !moved.length, scenes: moved };
  });
  return { gallery, scenes };
}

function draw(extensionRoot, out, backdrop, label) {
  console.log('Drawing the gallery from ' + label + '…');
  const r = spawnSync(process.execPath, [
    path.join(__dirname, 'run.js'), '--fixture-accounts', '--out', out,
    '--backdrop-login', backdrop, '--backdrop-pay', backdrop,
  ], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, EXTENSION_ROOT: extensionRoot } });
  if (r.status !== 0) throw new Error('drawing ' + label + ' failed:\n' + ((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-12).join('\n'));
}

function describe(row) {
  if (row.missing) return row.name + '  (no picture ' + row.missing + ')';
  const size = row.pixels === Infinity ? 'a different size' : row.pixels.toLocaleString('en-US') + ' pixels';
  return row.name + '  (' + size + (row.scenes && row.scenes.length ? '; ' + row.scenes.join(', ') : '') + ')';
}

function main() {
  const args = process.argv.slice(2);
  const refs = args.filter((a) => !a.startsWith('--'));
  const tag = refs[0] || git(['describe', '--tags', '--abbrev=0', '--match', 'v*']);
  const ref = refs[1] || 'HEAD';
  const changed = git(['diff', '--name-only', tag + '..' + ref]).split('\n').filter(Boolean);
  const hits = interfaceFiles(changed);
  console.log(hits.length
    ? 'Interface files changed since ' + tag + ' (' + hits.length + '):\n  ' + hits.join('\n  ')
    : 'No interface files changed since ' + tag + '.');

  if (args.includes('--files-only')) {
    console.log('\n--files-only is a guess from file names. Run without it to compare the pictures.');
    if (hits.length) process.exitCode = 1;
    return;
  }

  const capture = captureFiles(changed);
  const head = git(['rev-parse', '--short', ref]);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-needed-'));
  const trees = { before: path.join(tmp, 'before-tree'), after: path.join(tmp, 'after-tree') };
  const runs = { before: path.join(tmp, 'before'), after: path.join(tmp, 'after') };
  try {
    git(['worktree', 'add', '--detach', '--quiet', trees.before, tag]);
    git(['worktree', 'add', '--detach', '--quiet', trees.after, ref]);
    // One plain picture stands in for the client's page in both runs, so images 4 and 5 differ only
    // where Sidecar's own approval cards do.
    const { compose } = require('./compose.js');
    const backdrop = compose({ out: path.join(tmp, 'client-page.png'), width: 1280, height: 910, plate: '#111111', items: [] });
    console.log('');
    draw(trees.before, runs.before, backdrop, tag);
    draw(trees.after, runs.after, backdrop, ref === 'HEAD' ? 'HEAD (' + head + ')' : ref + ' (' + head + ')');

    const { gallery, scenes } = compareRuns(runs.before, runs.after);
    const differ = gallery.filter((r) => !r.same);
    console.log('');
    if (!differ.length) {
      console.log('Every gallery image comes out the same at ' + head + ' as at ' + tag + ' (' + gallery.length + ' compared). The live set still shows the product.');
    } else {
      const keep = path.join(os.homedir(), '.local', 'share', 'sidecar-images', 'captures', 'needed-' + tag + '-' + head + '-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19));
      fs.mkdirSync(keep, { recursive: true });
      fs.cpSync(runs.before, path.join(keep, tag), { recursive: true });
      fs.cpSync(runs.after, path.join(keep, head), { recursive: true });
      console.log('Gallery images that changed since ' + tag + ' (' + differ.length + ' of ' + gallery.length + '):\n  ' + differ.map(describe).join('\n  '));
      const sceneDiffer = scenes.filter((r) => !r.same);
      if (sceneDiffer.length) console.log('In these scenes:\n  ' + sceneDiffer.map((r) => describe({ ...r, name: path.basename(r.name, '.png') })).join('\n  '));
      console.log('\nBoth drawings are in ' + keep + ' to compare.');
      console.log('The store gallery needs a pass: make the set on the release commit and upload the images that changed.');
      process.exitCode = 1;
    }
    if (capture.length) {
      console.log('\nThe capture itself changed since ' + tag + ', and that moves both drawings alike, so it is not measured here:\n  ' + capture.join('\n  '));
      console.log('If it changes what the pictures show, the gallery needs a pass anyway.');
      if (!differ.length) process.exitCode = 1;
    }
  } finally {
    for (const t of Object.values(trees)) { try { git(['worktree', 'remove', '--force', t]); } catch (_) { /* never added */ } }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try { main(); } catch (e) { console.error('Could not tell: ' + e.message); process.exitCode = 2; }
}
module.exports = { interfaceFiles, captureFiles, compareRuns, INTERFACE };
