'use strict';
// Draws an image: Sidecar's own backdrop, type and logo, a headline, and the captured panels.
// Chrome does the drawing, so the page is plain HTML.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..', '..');
const { CHROME } = require(path.join(ROOT, 'test', 'helpers', 'real-extension.js'));
const { manifest, slotsFor, textBox } = require('./layout.js');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const fileUrl = (p) => 'file://' + path.resolve(p).split(path.sep).map(encodeURIComponent).join('/');
const own = (p) => fileUrl(path.join(ROOT, p));

// `sources`: { scene name: PNG file }.
function pageFor(image, sources) {
  const { width, height } = manifest.canvas;
  const text = textBox(image);
  const panels = slotsFor(image).map((s) => `<img class="panel${s.dim ? ' dim' : ''}" src="${esc(fileUrl(sources[s.role]))}" style="left:${s.x}px;top:${s.y}px;width:${s.w}px;height:${s.h}px">`).join('\n');
  return `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Playfair; font-weight: 700; src: url(${own('fonts/playfair-700.woff2')}); }
@font-face { font-family: Manrope; font-weight: 500; src: url(${own('fonts/manrope-500.woff2')}); }
* { box-sizing: border-box; margin: 0; }
body { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; color: #f1e8f8; font-family: Manrope; background:
  radial-gradient(620px 420px at 100% 104%, rgba(234, 119, 47, .3), rgba(234, 119, 47, .08) 50%, transparent 75%),
  radial-gradient(900px 520px at 30% -12%, rgba(88, 48, 170, .55), transparent 70%),
  url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='38' height='38'%3E%3Cpath d='M0 19 19 0 38 19 19 38Z' fill='none' stroke='%23a78bfa' stroke-opacity='.1'/%3E%3C/svg%3E"), #0d0220; }
.words { position: absolute; left: ${text.x}px; width: ${text.w}px; height: 100%; display: flex; flex-direction: column; justify-content: center; }
h1 { font: 700 62px/1.08 Playfair; letter-spacing: -.01em; text-wrap: balance; }
p { font-size: 23px; line-height: 1.45; color: #c3b2e4; margin-top: 22px; text-wrap: balance; }
.logo { position: absolute; left: ${text.x}px; bottom: 60px; height: 52px; }
.panel { position: absolute; display: block; border-radius: 16px; box-shadow: 0 0 0 1px rgba(189, 161, 255, .28), 0 30px 70px rgba(0, 0, 0, .65); }
.dim { filter: brightness(.72); }
</style><body>${panels}
<div class="words"><h1>${esc(image.title)}</h1><p>${esc(image.text)}</p></div>
<img class="logo" src="${own('icons/sidecar-logo.svg')}"></body>`;
}

function compose({ out, image, sources }) {
  if (!CHROME) throw new Error('No Chrome found to draw the image');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-'));
  const html = path.join(dir, 'page.html');
  fs.writeFileSync(html, pageFor(image, sources));
  const r = spawnSync(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--force-device-scale-factor=1', '--allow-file-access-from-files',
    // Without these Chrome can take the picture with part of the backdrop not drawn yet.
    '--run-all-compositor-stages-before-draw', '--virtual-time-budget=2000',
    `--window-size=${manifest.canvas.width},${manifest.canvas.height}`, `--user-data-dir=${path.join(dir, 'profile')}`, `--screenshot=${path.resolve(out)}`, fileUrl(html),
  ], { stdio: 'ignore' });
  fs.rmSync(dir, { recursive: true, force: true });
  if (r.status !== 0 || !fs.existsSync(out)) throw new Error('Chrome did not write ' + out);
  return out;
}

module.exports = { compose, pageFor };
