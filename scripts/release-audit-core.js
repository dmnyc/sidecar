'use strict';

// Dev-only: scripts/ is stripped from the packaged extension by scripts/package.sh.
// Pure helpers for scripts/release-audit.mjs so the release size & cleanup checks are
// deterministic, fast, zero-dependency, and unit-testable.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { allKeys } = require('./i18n-keys-core.js');
const { auditCatalog } = require('./i18n-coverage-core.js');

// Mirror scripts/package.sh exclusions so the audit measures what actually ships.
const EXCLUDED_TOP_DIRS = new Set([
  'scripts', 'assets', 'test', 'docs', 'dist', 'store', 'node_modules', 'local-backups',
]);
const EXCLUDED_TOP_FILES = new Set(['package.json', 'package-lock.json']);

function isPackagedPath(relPath) {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return false;
  const parts = norm.split('/');
  const top = parts[0];
  if (top.startsWith('.') || parts.some((p) => p.startsWith('.'))) return false;
  if (parts.length === 1) {
    if (EXCLUDED_TOP_FILES.has(top)) return false;
    if (top.endsWith('.md')) return false;
    return true;
  }
  if (EXCLUDED_TOP_DIRS.has(top)) return false;
  return true;
}

function listTrackedFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  return out.split('\0').filter(Boolean);
}

function readVendorFiles(root) {
  const p = path.join(root, 'scripts', 'vendor-hashes.sha256');
  const set = new Set();
  if (!fs.existsSync(p)) return set;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.trim().match(/^[0-9a-f]+\s+(.+)$/);
    if (m) set.add(m[1].trim());
  }
  return set;
}

// Parse raster dimensions from file headers (PNG, JPEG, WebP, GIF) with zero external deps.
function readImageDimensions(buf, ext) {
  const e = ext.toLowerCase();
  if (e === '.png' && buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), format: 'png' };
  }
  if ((e === '.jpg' || e === '.jpeg') && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), format: 'jpeg' };
      }
      if (marker === 0xd9 || marker === 0xda) break;
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      i += 2 + len;
    }
    return { width: null, height: null, format: 'jpeg' };
  }
  if (e === '.webp' && buf.length >= 30 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    const chunk = buf.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X') {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { width, height, format: 'webp(VP8X)' };
    }
    if (chunk === 'VP8L' && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, format: 'webp(lossless)' };
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, format: 'webp(lossy)' };
    }
    return { width: null, height: null, format: 'webp' };
  }
  if (e === '.gif' && buf.length >= 10 && buf.subarray(0, 3).toString('ascii') === 'GIF') {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), format: 'gif' };
  }
  return null;
}

function measureComments(src, ext) {
  const lines = src.split('\n');
  const isCss = ext === '.css';
  const blocks = [];
  const kept = [];
  let inBlock = false;
  let curStart = -1;
  let curCount = 0;
  let curPreview = '';
  let commentLineCount = 0;

  const flush = () => {
    if (curCount >= 20) {
      blocks.push({ start: curStart, end: curStart + curCount - 1, lines: curCount, preview: curPreview });
    }
    curStart = -1;
    curCount = 0;
    curPreview = '';
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = raw.trim();
    let isComment = false;
    if (inBlock) {
      isComment = true;
      if (t.includes('*/')) inBlock = false;
    } else if (!isCss && t.startsWith('//')) {
      isComment = true;
    } else if (t.startsWith('/*')) {
      isComment = true;
      if (!t.includes('*/')) inBlock = true;
    }

    if (isComment) {
      commentLineCount++;
      if (curStart === -1) {
        curStart = i + 1;
        curPreview = t.replace(/^(\/\/|\/\*|\*)+\s*/, '').slice(0, 80);
      }
      curCount++;
    } else {
      flush();
      kept.push(raw);
    }
  }
  flush();

  const rawBuf = Buffer.from(src, 'utf8');
  const codeBuf = Buffer.from(kept.join('\n'), 'utf8');
  const rawCmp = zlib.deflateRawSync(rawBuf, { level: 6 }).length;
  const codeCmp = zlib.deflateRawSync(codeBuf, { level: 6 }).length;
  return {
    totalLines: lines.length,
    commentLines: commentLineCount,
    rawBytes: rawBuf.length,
    commentRawBytes: rawBuf.length - codeBuf.length,
    compressedBytes: rawCmp,
    commentCompressedBytes: Math.max(0, rawCmp - codeCmp),
    largeBlocks: blocks,
  };
}

const STALE_MARKER_RE = /\b(TODO|FIXME|XXX|HACK|DEPRECATED|REMOVE\s+AFTER)\b/i;

function findStaleMarkers(src, relPath) {
  const hits = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(STALE_MARKER_RE);
    if (m) {
      hits.push({ file: relPath, line: i + 1, marker: m[1].toUpperCase(), text: lines[i].trim().slice(0, 100) });
    }
  }
  return hits;
}

function collectSourceCorpus(root, packagedFiles) {
  const parts = [];
  for (const rel of packagedFiles) {
    const ext = path.extname(rel).toLowerCase();
    if (ext === '.js' || ext === '.css' || ext === '.html' || ext === '.json') {
      if (rel.startsWith('locales/') || rel.startsWith('_locales/')) continue;
      parts.push(fs.readFileSync(path.join(root, rel), 'utf8'));
    }
  }
  return parts.join('\n');
}

function auditPackage(root, opts = {}) {
  const tracked = opts.files || listTrackedFiles(root);
  const packaged = tracked.filter(isPackagedPath).filter((rel) => fs.existsSync(path.join(root, rel)));
  const vendor = readVendorFiles(root);

  const groups = new Map();
  const entries = [];
  let totalRaw = 0;
  let totalCmp = 0;

  for (const rel of packaged) {
    const buf = fs.readFileSync(path.join(root, rel));
    const cmp = zlib.deflateRawSync(buf, { level: 6 }).length;
    const grp = rel.includes('/') ? rel.split('/')[0] : '(root)';
    const g = groups.get(grp) || { group: grp, files: 0, raw: 0, compressed: 0 };
    g.files++;
    g.raw += buf.length;
    g.compressed += cmp;
    groups.set(grp, g);
    totalRaw += buf.length;
    totalCmp += cmp;
    entries.push({ file: rel, raw: buf.length, compressed: cmp });
  }

  // Media audit
  const oversizedIcons = [];
  const largeScreenshots = [];
  const themeMediaFindings = [];
  const unreferencedAssets = [];
  const corpus = collectSourceCorpus(root, packaged);

  for (const rel of packaged) {
    const ext = path.extname(rel).toLowerCase();
    const isMedia = ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.svg', '.woff2', '.woff', '.ttf', '.otf'].includes(ext);
    if (!isMedia) continue;

    const full = path.join(root, rel);
    const buf = fs.readFileSync(full);
    const dims = readImageDimensions(buf, ext);

    if (rel.startsWith('icons/apps/') || rel.startsWith('icons/wallets/')) {
      const reasons = [];
      if (dims && (dims.width > 128 || dims.height > 128)) reasons.push(dims.width + 'x' + dims.height + ' (>128px)');
      if (buf.length > 10240) reasons.push((buf.length / 1024).toFixed(1) + ' KB (>10 KB)');
      if (reasons.length) oversizedIcons.push({ file: rel, raw: buf.length, dims, reasons });
    } else if (rel.startsWith('screenshots/')) {
      if (buf.length > 60000) largeScreenshots.push({ file: rel, raw: buf.length, dims });
    } else if (rel.startsWith('themes/')) {
      if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
        themeMediaFindings.push({ file: rel, raw: buf.length, reason: 'legacy raster (' + ext.slice(1) + '), check WebP/AVIF' });
      } else if (ext === '.svg' && buf.length > 30000) {
        themeMediaFindings.push({ file: rel, raw: buf.length, reason: 'large SVG (' + (buf.length / 1024).toFixed(1) + ' KB raw)' });
      }
    }

    // Reference check for icons/, screenshots/, themes/, fonts/
    if (rel.startsWith('icons/') || rel.startsWith('screenshots/') || rel.startsWith('themes/') || rel.startsWith('fonts/')) {
      const base = path.basename(rel);
      // Manifest/theme/directory code references either the relative path or basename.
      if (!corpus.includes(rel) && !corpus.includes(base)) {
        unreferencedAssets.push({ file: rel, raw: buf.length });
      }
    }
  }

  // Comment & stale marker audit on first-party JS and CSS
  const commentStats = [];
  const staleMarkers = [];
  for (const rel of packaged) {
    const ext = path.extname(rel).toLowerCase();
    if ((ext !== '.js' && ext !== '.css') || vendor.has(rel)) continue;
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    const stat = measureComments(src, ext);
    commentStats.push({ file: rel, ...stat });
    staleMarkers.push(...findStaleMarkers(src, rel));
  }

  // Orphan locale keys
  const keys = allKeys(root);
  const orphanLocaleKeys = [];
  const locDir = path.join(root, 'locales');
  if (fs.existsSync(locDir)) {
    for (const name of fs.readdirSync(locDir).sort()) {
      if (!name.endsWith('.json')) continue;
      const code = name.slice(0, -5);
      const catalog = JSON.parse(fs.readFileSync(path.join(locDir, name), 'utf8'));
      const res = auditCatalog(code, catalog, keys);
      if (res.unknown.length) {
        orphanLocaleKeys.push({ locale: code, count: res.unknown.length, keys: res.unknown });
      }
    }
  }

  return {
    totalFiles: packaged.length,
    totalRaw,
    totalCompressed: totalCmp,
    groups: [...groups.values()].sort((a, b) => b.compressed - a.compressed),
    largestFiles: entries.sort((a, b) => b.compressed - a.compressed).slice(0, 20),
    oversizedIcons: oversizedIcons.sort((a, b) => b.raw - a.raw),
    largeScreenshots: largeScreenshots.sort((a, b) => b.raw - a.raw),
    themeMediaFindings: themeMediaFindings.sort((a, b) => b.raw - a.raw),
    unreferencedAssets: unreferencedAssets.sort((a, b) => b.raw - a.raw),
    commentStats: commentStats.sort((a, b) => b.commentCompressedBytes - a.commentCompressedBytes),
    staleMarkers,
    orphanLocaleKeys,
  };
}

module.exports = {
  isPackagedPath,
  readImageDimensions,
  measureComments,
  findStaleMarkers,
  auditPackage,
};
