#!/usr/bin/env node
'use strict';
// Builds the store screenshots from the real extension: one set of five, for Chrome and Firefox.
//
//   node scripts/store-screenshots/run.js [--vault FILE | --fixture-accounts] [--out DIR | --release X.Y.Z]
//
// --vault FILE        decrypt the demo vault (asks for its export password, hidden, unless
//                     SIDECAR_DEMO_VAULT_PASSWORD holds it) so the demo accounts have their
//                     real keys. Defaults to the file named in SIDECAR_DEMO_VAULT, else
//                     ~/Sidecar Backups/sidecar-demo-cast/vault.json.
// --fixture-accounts  no vault: fixed test keys, enough to check a layout. Never for a release.
// --out DIR           where the PNGs go (default ~/.local/share/sidecar-images/captures/<time>).
// --release X.Y.Z     the final set, ready to upload, in store/screenshots-X.Y.Z with capture-info.json.
//                     It refuses test keys and a vault key that is not the person's, and says which
//                     images are new since the last set there.
//
// Dev-only: scripts/ is stripped from the packaged extension by scripts/package.sh.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { capturePanels, openVault, loadGlobals } = require('./capture.js');
const { compose } = require('./compose.js');
const imageCore = require('../image-publish-core.js');
const { manifest } = require('./layout.js');
const { previousSet, statusOf } = require('./select.js');

const ROOT = path.resolve(__dirname, '..', '..');

function gitHead() {
  try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (_) { return 'unknown'; }
}
function treeDirty() {
  try { return execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT, encoding: 'utf8' }).trim() !== ''; } catch (_) { return true; }
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const release = opt('--release');
  const fixtures = args.includes('--fixture-accounts');
  if (release && !/^\d+\.\d+\.\d+$/.test(release)) throw new Error('--release takes a version such as 1.17.1');
  if (release && fixtures) throw new Error('A release set needs the real demo keys: leave out --fixture-accounts and open the vault');
  const files = manifest.images.map((im) => im.file);
  const storeDir = path.join(ROOT, 'store');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = release
    ? path.join(storeDir, 'screenshots-' + release)
    : path.resolve(opt('--out') || path.join(os.homedir(), '.local', 'share', 'sidecar-images', 'captures', stamp));

  loadGlobals();
  let vaultAccounts = null;
  if (!fixtures) {
    const file = opt('--vault') || process.env.SIDECAR_DEMO_VAULT || path.join(os.homedir(), 'Sidecar Backups', 'sidecar-demo-cast', 'vault.json');
    const password = process.env.SIDECAR_DEMO_VAULT_PASSWORD || await imageCore.promptPassword('Demo vault password: ');
    vaultAccounts = await openVault(file, password);
    console.log('Vault opened: ' + vaultAccounts.map((a) => a.name).join(', '));
  }

  const work = release ? fs.mkdtempSync(path.join(os.tmpdir(), 'store-shots-run-')) : out;
  try {
    const { shots, usedVault, fromVault, fixtureKeys, mismatched } = await capturePanels({ outDir: path.join(work, 'panels'), vaultAccounts, log: (m) => console.log('  ' + m) });
    if (mismatched.length) {
      console.log('WARNING: the vault\'s key for ' + mismatched.join(', ') + ' is not the public key that person has. Check you opened the right vault.');
      if (release) throw new Error('A release set cannot use a key that is not the person\'s');
    }
    if (release && !usedVault) throw new Error('The demo accounts\' real keys did not all come from the vault, so a public key in the images would be a test key');

    fs.mkdirSync(out, { recursive: true });
    for (const image of manifest.images) compose({ out: path.join(out, image.file), image, sources: shots });

    console.log('Keys from the vault: ' + (fromVault.join(', ') || 'none') + (fixtureKeys.length ? '  |  test keys: ' + fixtureKeys.join(', ') : ''));
    if (!usedVault) console.log('Test keys were used, so the public keys shown are not the real demo accounts\'.');
    if (!release) { console.log('Wrote five images to ' + out); return; }

    const previous = previousSet(storeDir, release, files);
    const status = statusOf(files, out, previous && path.join(storeDir, 'screenshots-' + previous));
    const info = { version: release, capturedAt: new Date().toISOString(), commit: gitHead(), treeDirty: treeDirty(), keysFromVault: fromVault, testKeys: fixtureKeys, comparedWith: previous, status };
    fs.writeFileSync(path.join(out, 'capture-info.json'), JSON.stringify(info, null, 2) + '\n');
    if (info.treeDirty) console.log('WARNING: the working tree has uncommitted changes, so these images may show something that is not in the release.');
    console.log('\nThe set is in ' + path.relative(ROOT, out) + (previous ? ', compared with ' + previous : '') + ':');
    for (const f of files) console.log('  ' + f + '  ' + status[f]);
  } finally {
    if (release) fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error('Error: ' + e.message); process.exitCode = 1; });
