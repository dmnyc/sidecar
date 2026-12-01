#!/usr/bin/env node
// Pre-release package size, media bloat, dead-asset, and comment-cleanup audit.
// Dev-only: scripts/ is stripped from the packaged extension by scripts/package.sh.
//
// Usage:
//   npm run release-audit
//   node scripts/release-audit.mjs [--json]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import core from './release-audit-core.js';

const { auditPackage } = core;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const asJson = process.argv.includes('--json');

const fmtKB = (b) => (b / 1024).toFixed(1) + ' KB';
const fmtMB = (b) => (b / 1e6).toFixed(2) + ' MB';

function latestDistZip(root) {
  const dirs = [path.join(root, 'dist'), path.join(root, 'dist', 'archive')];
  const found = [];
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.isFile() && /^sidecar-.*-chrome\.zip$/.test(ent.name)) {
        found.push(path.join(d, ent.name));
      } else if (ent.isDirectory()) {
        const sub = path.join(d, ent.name);
        for (const f of fs.readdirSync(sub)) {
          if (/^sidecar-.*-chrome\.zip$/.test(f)) found.push(path.join(sub, f));
        }
      }
    }
  }
  found.sort();
  return found.length ? found[found.length - 1] : null;
}

const report = auditPackage(ROOT);
const prevZip = latestDistZip(ROOT);
const prevZipSize = prevZip ? fs.statSync(prevZip).size : null;

if (asJson) {
  console.log(JSON.stringify({ ...report, prevZip: prevZip ? path.relative(ROOT, prevZip) : null, prevZipSize }, null, 2));
  process.exit(0);
}

console.log('=== Sidecar Release Size & Cleanup Audit ===\n');
console.log(`Tracked packaged files: ${report.totalFiles}  (note: seasonal art pruning at tag time may reduce further)`);
console.log(`Estimated total: ${fmtMB(report.totalCompressed)} compressed (${fmtMB(report.totalRaw)} raw)`);
if (prevZip && prevZipSize != null) {
  const delta = report.totalCompressed - prevZipSize;
  const sign = delta >= 0 ? '+' : '';
  console.log(`Latest dist zip: ${path.relative(ROOT, prevZip)} (${fmtMB(prevZipSize)}; raw-deflate delta ${sign}${fmtKB(delta)})`);
}

console.log('\n--- Package groups (by compressed size) ---');
for (const g of report.groups) {
  const pct = ((g.compressed / report.totalCompressed) * 100).toFixed(1).padStart(4);
  console.log(`  ${g.group.padEnd(16)} files=${String(g.files).padStart(3)}  raw=${fmtKB(g.raw).padStart(9)}  cmp=${fmtKB(g.compressed).padStart(9)} (${pct}%)`);
}

console.log('\n--- Oversized directory icons (>128px or >10 KB) ---');
if (!report.oversizedIcons.length) {
  console.log('  none');
} else {
  for (const item of report.oversizedIcons) {
    console.log(`  ${fmtKB(item.raw).padStart(8)}  ${item.file}  [${item.reasons.join(', ')}]`);
  }
}

console.log('\n--- Large help screenshots (>60 KB) ---');
if (!report.largeScreenshots.length) {
  console.log('  none');
} else {
  for (const item of report.largeScreenshots) {
    const dim = item.dims && item.dims.width ? `${item.dims.width}x${item.dims.height} ${item.dims.format}` : 'webp';
    console.log(`  ${fmtKB(item.raw).padStart(8)}  ${item.file}  [${dim}]`);
  }
}

console.log('\n--- Theme media candidates (legacy rasters / SVGs >30 KB) ---');
if (!report.themeMediaFindings.length) {
  console.log('  none');
} else {
  for (const item of report.themeMediaFindings) {
    console.log(`  ${fmtKB(item.raw).padStart(8)}  ${item.file}  [${item.reason}]`);
  }
}

console.log('\n--- Unreferenced assets ---');
if (!report.unreferencedAssets.length) {
  console.log('  none');
} else {
  for (const item of report.unreferencedAssets) {
    console.log(`  ${fmtKB(item.raw).padStart(8)}  ${item.file}`);
  }
}

console.log('\n--- Orphaned locale keys ---');
if (!report.orphanLocaleKeys.length) {
  console.log('  none');
} else {
  const totalOrphans = report.orphanLocaleKeys.reduce((n, x) => n + x.count, 0);
  console.log(`  ${totalOrphans} orphaned entries across ${report.orphanLocaleKeys.length} locale files`);
  for (const x of report.orphanLocaleKeys.slice(0, 5)) {
    console.log(`  ${x.locale}: ${x.count} (e.g. ${x.keys.slice(0, 3).map((k) => JSON.stringify(k)).join(', ')})`);
  }
}

const totalCommentRaw = report.commentStats.reduce((n, x) => n + x.commentRawBytes, 0);
const totalCommentCmp = report.commentStats.reduce((n, x) => n + x.commentCompressedBytes, 0);
console.log(`\n--- Comment weight (first-party JS/CSS: ${fmtKB(totalCommentCmp)} cmp / ${fmtKB(totalCommentRaw)} raw) ---`);
for (const c of report.commentStats.slice(0, 10)) {
  const pct = c.rawBytes ? ((c.commentRawBytes / c.rawBytes) * 100).toFixed(0).padStart(2) : ' 0';
  console.log(`  ${fmtKB(c.commentCompressedBytes).padStart(8)} cmp  (${pct}% raw)  ${c.file}  [${c.largeBlocks.length} blocks >=20 lines]`);
}

const allBlocks = report.commentStats
  .flatMap((c) => c.largeBlocks.map((b) => ({ file: c.file, ...b })))
  .sort((a, b) => b.lines - a.lines);
console.log(`\n--- Largest contiguous comment blocks (>=20 lines; ${allBlocks.length} total, showing top 15) ---`);
for (const b of allBlocks.slice(0, 15)) {
  console.log(`  ${String(b.lines).padStart(3)} lines  ${b.file}:${b.start}-${b.end}  ${b.preview}`);
}

console.log(`\n--- Stale/temporary markers in shipped code (${report.staleMarkers.length}) ---`);
for (const m of report.staleMarkers.slice(0, 20)) {
  console.log(`  ${m.file}:${m.line}  [${m.marker}] ${m.text}`);
}
