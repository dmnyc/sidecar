'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  isPackagedPath,
  readImageDimensions,
  measureComments,
  findStaleMarkers,
  auditPackage,
} = require('../scripts/release-audit-core.js');

const ROOT = path.join(__dirname, '..');

test('isPackagedPath mirrors scripts/package.sh exclusions', () => {
  assert.equal(isPackagedPath('sidepanel.js'), true);
  assert.equal(isPackagedPath('icons/icon128.png'), true);
  assert.equal(isPackagedPath('NOTICE'), true);
  assert.equal(isPackagedPath('README.md'), false);
  assert.equal(isPackagedPath('BROWSER_PARITY.md'), false);
  assert.equal(isPackagedPath('package.json'), false);
  assert.equal(isPackagedPath('scripts/release-audit.mjs'), false);
  assert.equal(isPackagedPath('docs/i18n-design.md'), false);
  assert.equal(isPackagedPath('test/pow.test.js'), false);
  assert.equal(isPackagedPath('.github/workflows/verify-vendor.yml'), false);
  assert.equal(isPackagedPath('icons/.DS_Store'), false);
});

test('readImageDimensions parses PNG, JPEG, and WebP headers', () => {
  const png = fs.readFileSync(path.join(ROOT, 'icons', 'icon128.png'));
  const dPng = readImageDimensions(png, '.png');
  assert.ok(dPng && dPng.width > 0 && dPng.height > 0 && dPng.format === 'png');

  // The start of a 64x48 baseline JPEG: no .jpg ships in the package.
  const jpg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108003000400301220002110103110100', 'hex');
  const dJpg = readImageDimensions(jpg, '.jpg');
  assert.deepEqual([dJpg.width, dJpg.height, dJpg.format], [64, 48, 'jpeg']);

  const webp = fs.readFileSync(path.join(ROOT, 'screenshots', 'theme-gallery.webp'));
  const dWebp = readImageDimensions(webp, '.webp');
  assert.ok(dWebp && dWebp.width > 0 && dWebp.height > 0 && dWebp.format.startsWith('webp'));
});

test('measureComments counts standalone comments and flags large contiguous blocks', () => {
  const lines = [
    ...Array.from({ length: 22 }, (_, i) => '// history line ' + i),
    'const x = 1;',
    '/* short */',
    'const y = 2;',
  ];
  const res = measureComments(lines.join('\n'), '.js');
  assert.equal(res.commentLines, 23);
  assert.equal(res.largeBlocks.length, 1);
  assert.equal(res.largeBlocks[0].start, 1);
  assert.equal(res.largeBlocks[0].end, 22);
  assert.equal(res.largeBlocks[0].lines, 22);
});

test('findStaleMarkers finds TODO/FIXME/DEPRECATED markers with line numbers', () => {
  const hits = findStaleMarkers('const a = 1;\n// TODO: remove after 1.19\nconst b = 2;', 'demo.js');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].line, 2);
  assert.equal(hits[0].marker, 'TODO');
});

test('auditPackage runs cleanly on the repository and release checklist wires it', () => {
  const report = auditPackage(ROOT);
  assert.ok(report.totalFiles > 200);
  assert.ok(report.totalCompressed > 1_000_000);
  assert.ok(report.groups.some((g) => g.group === 'fonts'));
  assert.ok(report.groups.some((g) => g.group === 'icons'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['release-audit'], 'node scripts/release-audit.mjs');

  const checklist = fs.readFileSync(path.join(ROOT, 'BROWSER_PARITY.md'), 'utf8');
  assert.match(checklist, /npm run release-audit/);
});
