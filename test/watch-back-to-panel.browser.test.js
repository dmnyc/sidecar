'use strict';

// WATCH IN THE PANEL: the way back from the watch tab. Its head holds a button beside Close that
// opens the panel, hands the video back to the panel's player and closes the tab, so the same
// video plays on in the panel, at the place it had reached when it has an end. Once a live
// stream has ended in the tab, the button steps aside, as the panel's Watch in a tab does.
// And the stream box's fields keep their focus ring whole: the list scrolls, and its clip
// used to cut the 2px ring off at both edges.
// The real extension in Chrome, playing HLS made here with ffmpeg.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
const opts = { skip: !CHROME ? 'no browser found' : !FFMPEG ? 'no ffmpeg to make the stream' : FIREFOX ? 'Chrome only: the tab is found by its DevTools target' : false, timeout: 180000 };

// Twelve one-second segments, served as a finished video (/vod.m3u8) and as a broadcast
// (/live.m3u8) that grows until `closed` ends it.
function makeSegments(dir) {
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '12',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '10', '-keyint_min', '10', '-sc_threshold', '0',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_filename', path.join(dir, 'seg%d.ts'), path.join(dir, 'vod.m3u8')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return Array.from({ length: 12 }, (_, i) => fs.readFileSync(path.join(dir, `seg${i}.ts`)));
}
function cert(dir) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  return { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
}
function serve(segments, dir) {
  const cast = { upTo: 4, closed: false };
  const srv = https.createServer(cert(dir), (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    const seg = /^\/seg(\d+)\.ts/.exec(req.url);
    const live = req.url.startsWith('/live.m3u8');
    if (live || req.url.startsWith('/vod.m3u8')) {
      const upTo = live ? cast.upTo : segments.length;
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:1', '#EXT-X-MEDIA-SEQUENCE:0'];
      for (let i = 0; i < upTo; i++) lines.push('#EXTINF:1.000,', `seg${i}.ts`);
      if (!live || cast.closed) lines.push('#EXT-X-ENDLIST');
      res.writeHead(200, { ...cors, 'content-type': 'application/vnd.apple.mpegurl' });
      res.end(lines.join('\n') + '\n');
    } else if (seg && segments[seg[1]]) {
      res.writeHead(200, { ...cors, 'content-type': 'video/mp2t', 'content-length': segments[seg[1]].length });
      res.end(segments[seg[1]]);
    } else {
      res.writeHead(404, cors);
      res.end();
    }
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ srv, cast })));
}

const openStreamBox = `(async () => {
  const q = (s) => document.querySelector(s);
  if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click();
  await new Promise((r) => setTimeout(r, 300));
  if (q('#stream-url-toggle').getAttribute('aria-expanded') !== 'true') q('#stream-url-toggle').click();
  await new Promise((r) => setTimeout(r, 300));
  return true;
})()`;
const playInPanel = (url, name) => `(async () => {
  await ${openStreamBox};
  const q = (s) => document.querySelector(s);
  q('#stream-url').value = ${JSON.stringify(url)};
  q('#stream-url-name').value = ${JSON.stringify(name)};
  q('#stream-form').requestSubmit();
  return true;
})()`;

async function withStream(t, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-back-'));
  const { srv, cast } = await serve(makeSegments(dir), dir);
  let x;
  try {
    try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    await x.reload();
    if (x.front) await x.front();
    await run(x, cast, `https://127.0.0.1:${srv.address().port}`);
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
async function watchTabs(x) {
  return (await x.targets()).filter((tg) => tg.type === 'page' && tg.url.endsWith('/watch.html'));
}
async function openTab(x) {
  await x.evaluate(`document.getElementById('stream-watch-tab').click()`);
  let tabs = [];
  for (let i = 0; i < 80 && !tabs.length; i++) { tabs = await watchTabs(x); if (!tabs.length) await sleep(100); }
  assert.equal(tabs.length, 1, 'no watch tab opened');
  return x.attachTarget(tabs[0].targetId);
}

test('Watch in the panel brings a video back to the panel at its place, and closes the tab', opts, (t) => withStream(t, async (x, cast, base) => {
  const url = base + '/vod.m3u8';
  await x.evaluate(playInPanel(url, 'Evening film'));
  await x.waitFor(`!document.getElementById('stream-watch-tab').hidden && !document.getElementById('stream-video').paused`, 15000);
  const tab = await openTab(x);
  await tab.waitFor(`(() => { const v = document.getElementById('watch-video'); return !v.paused && v.currentTime > 0.5; })()`, 15000);
  assert.equal(await tab.evaluate(`document.getElementById('watch-to-panel').hidden`), false, 'the way back shows while a video plays');
  // Five seconds in, then back.
  await tab.evaluate(`(() => { const v = document.getElementById('watch-video'); v.currentTime = 5; return true; })()`);
  await tab.waitFor(`document.getElementById('watch-video').currentTime >= 5`, 5000);
  await tab.evaluate(`document.getElementById('watch-to-panel').click()`);
  let left = 1;
  for (let i = 0; i < 50 && left; i++) { left = (await watchTabs(x)).length; if (left) await sleep(100); }
  assert.equal(left, 0, 'the tab closes once it has handed the video back');
  await x.waitFor(`(() => { const v = document.getElementById('stream-video'); return !!v.currentSrc && v.currentTime >= 4.5; })()`, 15000);
  const got = JSON.parse(await x.evaluate(`JSON.stringify((() => {
    const q = (s) => document.querySelector(s), v = q('#stream-video');
    return { src: !!v.currentSrc, at: v.currentTime, title: q('#stream-title') ? q('#stream-title').textContent : '' };
  })())`));
  assert.ok(got.at >= 4.5, `the video picks up where the tab was, not from the start (${got.at})`);
  assert.match(got.title, /Evening film/);
  const left2 = await x.evaluate(`chrome.storage.session.get('sidecar_watch_return').then((g) => !!g.sidecar_watch_return)`);
  assert.equal(left2, false, 'the handoff is taken once');
}));

test('once a live stream ends in the tab, the way back steps aside', opts, (t) => withStream(t, async (x, cast, base) => {
  await x.evaluate(playInPanel(base + '/live.m3u8', 'Night desk'));
  await x.waitFor(`!document.getElementById('stream-watch-tab').hidden && !document.getElementById('stream-video').paused`, 15000);
  const tab = await openTab(x);
  await tab.waitFor(`(() => { const v = document.getElementById('watch-video'); return !v.paused && v.currentTime > 0.5; })()`, 15000);
  assert.equal(await tab.evaluate(`document.getElementById('watch-to-panel').hidden`), false);
  cast.closed = true;
  await tab.waitFor(`!document.querySelector('.end-reel').hidden`, 20000);
  assert.equal(await tab.evaluate(`document.getElementById('watch-to-panel').hidden`), true, 'nothing to hand back once it has ended');
}));

test('the stream box fields keep their whole focus ring inside the scrolling list', { ...opts, skip: CHROME ? false : 'no browser found' }, async (t) => {
  let x;
  try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    // The panel at its own width, in a page of its own, where focus shows as it does there.
    const p = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await p.viewport({ width: 360, height: 780, scale: 1 }); await sleep(2500);
    await p.evaluate(openStreamBox);
    await sleep(600);
    for (const id of ['stream-url', 'stream-url-name']) {
      const got = JSON.parse(await p.evaluate(`JSON.stringify((() => {
        const i = document.getElementById(${JSON.stringify(id)}); i.focus();
        const cs = getComputedStyle(i), r = i.getBoundingClientRect();
        const ring = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset);
        const clip = document.querySelector('.stream-directory-content').getBoundingClientRect();
        const round = (n) => Math.round(n * 100) / 100;
        return { ring, left: round(r.left - ring - clip.left), right: round(clip.right - (r.right + ring)), shown: r.width > 100 };
      })())`));
      assert.equal(got.shown, true);
      assert.ok(got.ring >= 2, 'the field shows a focus ring');
      assert.ok(got.left >= 0 && got.right >= 0, `#${id}'s ring is cut off by the list (${got.left}px, ${got.right}px)`);
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
