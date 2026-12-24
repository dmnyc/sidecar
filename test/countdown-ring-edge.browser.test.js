'use strict';

// The review countdown's ring in the full-size composer lines up with the note's own edge.
//
// It was centered between two flexible columns, so the buttons pushed it aside by a
// different amount in each language and it met no edge at all. This lays the real
// stylesheets out in a real Chrome and measures the circle, not its box: the drawing has
// empty space around it.
//
// Needs a Chrome or Chromium binary; without one it skips, like the other browser tests.
// RING_EDGE_ROOT points it at another checkout.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = process.env.RING_EDGE_ROOT || path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();

const links = [...fs.readFileSync(path.join(ROOT, 'compose.html'), 'utf8').matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
const themes = links.filter((l) => l.startsWith('themes/') && !l.includes('patterns')).map((l) => path.basename(l, '.css'));

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
${links.map((l) => `<link rel="stylesheet" href="file://${ROOT}/${l}">`).join('\n')}
</head><body class="compose-page"><div class="compose-body"><main class="compose-sheet">
<div class="compose-countdown"><h3>Posting your note</h3><p class="hint">Review before it posts.</p>
<div class="countdown-preview"><div class="preview-body">A note</div></div>
<div class="countdown-wrap"><svg class="countdown-ring" viewBox="0 0 72 72"><circle cx="36" cy="36" r="30" class="ring-track"/></svg><div class="countdown-num">9</div></div>
<div class="actions"><button class="primary"></button><button class="ghost"></button></div></div>
</main></div><script>
const q = (s) => document.querySelector(s).getBoundingClientRect(), rows = [];
for (const theme of ${JSON.stringify(themes)}) for (const dir of ['ltr', 'rtl']) for (const words of [['Post now', 'Cancel'], ['Jetzt veröffentlichen', 'Abbrechen']]) {
  document.documentElement.dataset.theme = theme; document.documentElement.dir = dir;
  document.querySelector('.primary').textContent = words[0]; document.querySelector('.ghost').textContent = words[1];
  const box = q('.countdown-preview'), svg = q('.countdown-ring'), post = q('.primary'), cancel = q('.ghost');
  const pad = svg.width * 3 / 72; // the circle and half its stroke reach 33 of 36
  const l = svg.left + pad, r = svg.right - pad, rtl = dir === 'rtl';
  rows.push({ theme, dir, words: words[0],
    start: rtl ? box.right - r : l - box.left,
    end: rtl ? post.left - box.left : box.right - post.right,
    gap: rtl ? l - cancel.right : cancel.left - r,
    level: (svg.top + svg.bottom) / 2 - (post.top + post.bottom) / 2 });
}
const out = document.createElement('pre'); out.id = 'result'; out.textContent = JSON.stringify(rows); document.body.append(out);
</script></body></html>`;

test('the review ring meets the note’s edge, level with the buttons, in every theme and direction', { skip: CHROME ? false : 'no Chrome found', timeout: 90000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-ring-'));
  try {
    const file = path.join(dir, 'page.html');
    fs.writeFileSync(file, PAGE);
    const r = spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--allow-file-access-from-files',
      `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=2000', '--window-size=1000,900', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60000 });
    const m = /<pre id="result">([^<]*)<\/pre>/.exec(r.stdout || '');
    assert.ok(m, 'Chrome did not report: ' + (r.stderr || '').slice(0, 300));
    const rows = JSON.parse(m[1]);
    assert.equal(rows.length, themes.length * 4);
    for (const x of rows) {
      const at = `${x.theme} ${x.dir} “${x.words}”: ${JSON.stringify(x)}`;
      assert.ok(Math.abs(x.start) <= 1, 'ring off the edge, ' + at);
      assert.ok(Math.abs(x.end) <= 1, 'button off the far edge, ' + at);
      assert.ok(x.gap >= 12, 'ring against the buttons, ' + at);
      assert.ok(Math.abs(x.level) <= 1, 'not level, ' + at);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
