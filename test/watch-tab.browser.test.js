'use strict';

// WATCH IN A TAB. The panel's player cannot go fullscreen (Chrome's side panel has none to
// give; Firefox's sidebar refuses it), so its video moves to watch.html, a tab dressed like
// the expanded composer. The real extension in Chrome: a video played in the panel is handed
// over with its place, the panel stops, and a second hand-over plays in the same tab instead
// of opening another. Runs in Firefox too, where a refused fullscreen opens the tab:
//
//     SIDECAR_BROWSER=firefox node --test test/watch-tab.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };

// A short clip with a real duration, made here so the repository carries no video. Without
// ffmpeg the clip is a stand-in that never loads, and the test checks the hand-over alone.
function makeClip(dir) {
  const file = path.join(dir, 'clip.webm');
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '20',
    '-c:v', 'libvpx', '-b:v', '100k', file], { encoding: 'utf8' });
  return r.status === 0 && fs.existsSync(file) ? fs.readFileSync(file) : null;
}
function cert(dir) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  return { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
}
function serve(clip, dir) {
  const srv = https.createServer(cert(dir), (req, res) => {
    const body = clip || Buffer.from('not a video');
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const headers = { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' };
    if (range) {
      const start = Number(range[1]), end = range[2] ? Number(range[2]) : body.length - 1;
      res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${body.length}`, 'content-length': end - start + 1 });
      res.end(body.subarray(start, end + 1));
    } else {
      res.writeHead(200, { ...headers, 'content-length': body.length });
      res.end(body);
    }
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res(srv)));
}

// The panel plays an address typed into its stream box, as a person would.
const playInPanel = (url, name) => `(async () => {
  const q = (s) => document.querySelector(s);
  if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click();
  await new Promise((r) => setTimeout(r, 300));
  if (q('#stream-url-toggle').getAttribute('aria-expanded') !== 'true') q('#stream-url-toggle').click();
  q('#stream-url').value = ${JSON.stringify(url)};
  q('#stream-url-name').value = ${JSON.stringify(name)};
  q('#stream-form').requestSubmit();
  return true;
})()`;

async function watchTargets(x) {
  if (FIREFOX) return [];
  return (await x.targets()).filter((t) => t.type === 'page' && t.url.endsWith('/watch.html'));
}

test('Watch in a tab hands the panel’s video to watch.html, with its place', { ...opts, skip: opts.skip || (FIREFOX && 'Chrome only: Firefox runs the refused-fullscreen test below') }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-watch-'));
  const clip = makeClip(dir);
  const srv = await serve(clip, dir);
  let x;
  try {
    try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    await x.reload();
    // A page in the background has its media held back, as a hidden tab does.
    await x.front();
    const base = `https://127.0.0.1:${srv.address().port}/clip.webm`;
    await x.evaluate(playInPanel(base, 'Garden cam'));
    await x.waitFor(`!document.getElementById('stream-watch-tab').hidden`);
    let place = 0;
    if (clip) {
      await x.waitFor(`Number.isFinite(document.getElementById('stream-video').duration)`, 15000);
      await x.evaluate(`document.getElementById('stream-video').currentTime = 7`);
      place = 7;
    }
    await x.evaluate(`document.getElementById('stream-watch-tab').click()`);
    let tabs = [];
    for (let i = 0; i < 80 && !tabs.length; i++) { tabs = await watchTargets(x); if (!tabs.length) await sleep(100); }
    assert.equal(tabs.length, 1, 'no watch tab opened');
    const tab = await x.attachTarget(tabs[0].targetId);
    const got = JSON.parse(await tab.waitFor(`(() => { const v = document.getElementById('watch-video');
      return v.getAttribute('src') && JSON.stringify({ src: v.getAttribute('src'), title: document.getElementById('watch-title').textContent,
        cue: document.getElementById('watch-cue-label').textContent, theme: document.documentElement.dataset.theme,
        controls: v.controls, booting: document.documentElement.classList.contains('compose-booting') }); })()`));
    assert.deepEqual(got, { src: base, title: 'Garden cam', cue: 'Video', theme: 'speakeasy', controls: true, booting: false });
    if (clip) {
      const at = await tab.waitFor(`(() => { const v = document.getElementById('watch-video'); return v.currentTime > 6 && v.currentTime; })()`, 15000);
      assert.ok(at >= place - 1, 'the tab did not pick up where the panel was: ' + at);
    }
    // The panel stopped: one thing plays at a time.
    const panel = JSON.parse(await x.evaluate(`JSON.stringify({ dock: document.getElementById('stream-dock').hidden, src: document.getElementById('stream-video').getAttribute('src') })`));
    assert.deepEqual(panel, { dock: true, src: null });

    // A second hand-over plays in the tab already open.
    const second = base + '?second';
    await x.evaluate(playInPanel(second, 'Harbor cam'));
    await x.waitFor(`!document.getElementById('stream-watch-tab').hidden`);
    await x.evaluate(`document.getElementById('stream-watch-tab').click()`);
    await tab.waitFor(`document.getElementById('watch-video').getAttribute('src') === ${JSON.stringify(second)} && document.getElementById('watch-title').textContent === 'Harbor cam'`);
    assert.equal((await watchTargets(x)).length, 1, 'a second watch tab opened');
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the watch tab says so when nothing was handed to it', { ...opts, skip: opts.skip || (FIREFOX && 'Chrome only') }, async (t) => {
  let x;
  try {
    try { x = await startExtension({ bare: true }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    const page = await x.openPage(`chrome-extension://${x.extId}/watch.html`);
    await sleep(800);
    const got = JSON.parse(await page.evaluate(`JSON.stringify({ title: document.getElementById('watch-title').textContent, video: document.getElementById('watch-video').hidden, cue: document.getElementById('watch-cue').hidden })`));
    assert.deepEqual(got, { title: 'Nothing is playing', video: true, cue: true });
  } finally {
    if (x) x.close();
  }
});

// The page's own markup in the reader's language, and laid out right to left for Arabic: the
// close button's name comes from data-i18n, which only applyDom fills, and applyDom is also
// what sets <html dir>.
test('the watch tab reads in the chosen language, right to left for Arabic', { ...opts, skip: opts.skip || (FIREFOX && 'Chrome only') }, async (t) => {
  let x;
  try {
    try { x = await startExtension({ bare: true, settings: { language: 'ar' } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    const page = await x.openPage(`chrome-extension://${x.extId}/watch.html`);
    await sleep(800);
    const got = JSON.parse(await page.evaluate(`JSON.stringify({ dir: document.documentElement.dir, lang: document.documentElement.lang, close: document.getElementById('watch-x').title })`));
    assert.deepEqual(got, { dir: 'rtl', lang: 'ar', close: require('../locales/ar.json').Close });
  } finally {
    if (x) x.close();
  }
});

// Firefox's player keeps a fullscreen button the sidebar refuses. Asked for without a press, a
// tab refuses it the same way, which is how the test stands in for the button.
test('a refused fullscreen in Firefox opens the watch tab', { ...opts, skip: opts.skip || (!FIREFOX && 'Firefox only: SIDECAR_BROWSER=firefox') }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-watch-'));
  const srv = await serve(makeClip(dir), dir);
  let x;
  try {
    try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    await x.reload();
    const url = `https://127.0.0.1:${srv.address().port}/clip.webm`;
    await x.evaluate(playInPanel(url, 'Garden cam'));
    await x.waitFor(`!document.getElementById('stream-watch-tab').hidden`);
    const refused = await x.evaluate(`document.getElementById('stream-video').requestFullscreen().then(() => 'granted', (e) => 'refused')`);
    assert.equal(refused, 'refused');
    await x.waitFor(`document.getElementById('stream-dock').hidden`);
    const stored = await x.evaluate(`chrome.storage.session.get('sidecar_watch_request').then((o) => o.sidecar_watch_request)`);
    assert.equal(stored.url, url);
    assert.equal(stored.title, 'Garden cam');
    // The watch tab is open and answers the panel's question.
    const here = await x.evaluate(`new Promise((res) => { const c = new BroadcastChannel('sidecar-watch');
      const timer = setTimeout(() => { c.close(); res(null); }, 4000);
      c.onmessage = (e) => { if (e.data && e.data.type === 'here') { clearTimeout(timer); c.close(); res(e.data); } };
      setTimeout(() => c.postMessage({ type: 'ping' }), 1500); })`);
    assert.ok(here && Number.isInteger(here.tabId), 'no watch tab answered');
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
