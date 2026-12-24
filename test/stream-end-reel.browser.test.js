'use strict';

// THE END REEL IN THE REAL PLAYERS. A live stream that stops used to leave the browser's spinner
// turning over a black box; now a film loop rolls over the video, LIVE says Ended and its lamp
// goes out (end-reel.js). The real extension in Chrome, playing a live HLS stream served here,
// made with ffmpeg so the repository carries no video:
//   - the broadcaster closes the playlist, the stream plays out, and the reel rolls;
//   - the playlist stops growing, the player waits out the stall time, the reel rolls, and when
//     the playlist grows again the stream takes the screen back;
//   - a stream that cannot be loaded at all gets the reel under its message;
//   - the watch tab does the same as the panel.
// The panel's cases run in Firefox too:
//
//     SIDECAR_BROWSER=firefox node --test test/stream-end-reel.browser.test.js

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
const opts = { skip: !CHROME ? 'no browser found' : !FFMPEG ? 'no ffmpeg to make the stream' : false, timeout: 180000 };

// Eight one-second H.264 segments, as a live encoder would cut them.
function makeSegments(dir) {
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '10', '-keyint_min', '10', '-sc_threshold', '0',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_filename', path.join(dir, 'seg%d.ts'), path.join(dir, 'vod.m3u8')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return Array.from({ length: 8 }, (_, i) => fs.readFileSync(path.join(dir, `seg${i}.ts`)));
}
function cert(dir) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  return { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
}
// The broadcast: `upTo` segments are out, and `closed` puts the end on the playlist.
function serve(segments, dir) {
  const cast = { upTo: 3, closed: false };
  const srv = https.createServer(cert(dir), (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    const seg = /^\/seg(\d+)\.ts/.exec(req.url);
    if (req.url.startsWith('/live.m3u8')) {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:1', '#EXT-X-MEDIA-SEQUENCE:0'];
      for (let i = 0; i < cast.upTo; i++) lines.push('#EXTINF:1.000,', `seg${i}.ts`);
      if (cast.closed) lines.push('#EXT-X-ENDLIST');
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

const panelState = `JSON.stringify((() => {
  const q = (s) => document.querySelector(s), v = q('#stream-video'), reel = q('.end-reel'), dock = q('#stream-dock');
  const rv = v.getBoundingClientRect(), rr = reel && reel.getBoundingClientRect();
  return { reel: !!reel && !reel.hidden, ended: dock.classList.contains('stream-ended'), label: q('.stream-live-label').textContent,
    message: q('#stream-message').hidden ? '' : q('#stream-message').textContent, watchTab: !q('#stream-watch-tab').hidden,
    glowing: q('#stream-entry').classList.contains('is-streaming'),
    covers: !!rr && Math.abs(rr.top - rv.top) < 1 && Math.abs(rr.left - rv.left) < 1 && Math.abs(rr.width - rv.width) < 1 && Math.abs(rr.height - rv.height) < 1 && rv.height > 50,
    drawn: !!reel && painted(reel.querySelector('canvas')) };
  // Lit pixels across the middle row: the leader's gray or the picture, not a blank canvas.
  function painted(c) {
    if (!c.width || !c.height) return false;
    const row = c.getContext('2d').getImageData(0, c.height >> 1, c.width, 1).data;
    let lit = 0;
    for (let i = 0; i < row.length; i += 4) if (row[i] > 24) lit++;
    return lit > c.width / 4;
  }
})())`;

async function withStream(t, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-reel-'));
  const { srv, cast } = await serve(makeSegments(dir), dir);
  let x;
  try {
    try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    await x.reload();
    if (x.front) await x.front();   // Chrome: a page in the background has its media held back
    await run(x, cast, `https://127.0.0.1:${srv.address().port}`);
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a live stream whose broadcaster closes it rolls the reel in the panel', opts, (t) => withStream(t, async (x, cast, base) => {
  await x.evaluate(playInPanel(base + '/live.m3u8', 'Night desk'));
  await x.waitFor(`(() => { const v = document.getElementById('stream-video'); return !v.paused && v.currentTime > 0.5; })()`, 15000);
  const playing = JSON.parse(await x.evaluate(panelState));
  assert.equal(playing.reel, false);
  assert.equal(playing.label, 'Live');
  assert.equal(playing.glowing, true);
  cast.closed = true;
  await x.waitFor(`!document.querySelector('.end-reel').hidden`, 20000);
  const ended = JSON.parse(await x.evaluate(panelState));
  assert.deepEqual(ended, { reel: true, ended: true, label: 'Ended', message: '', watchTab: false, glowing: false, covers: true, drawn: true });
  // Another stream takes the player back from the reel.
  await x.evaluate(`document.getElementById('stream-stop').click()`);
  const stopped = JSON.parse(await x.evaluate(panelState));
  assert.equal(stopped.reel, false);
  assert.equal(stopped.ended, false);
}));

test('a live stream that stops growing rolls the reel after the stall, and gives the screen back when it grows again', opts, (t) => withStream(t, async (x, cast, base) => {
  await x.evaluate(playInPanel(base + '/live.m3u8', 'Night desk'));
  await x.waitFor(`(() => { const v = document.getElementById('stream-video'); return !v.paused && v.currentTime > 0.5; })()`, 15000);
  // Three seconds of stream and nothing after: the player runs dry and waits.
  await x.waitFor(`document.getElementById('stream-message').textContent === 'Buffering…'`, 15000);
  const waiting = JSON.parse(await x.evaluate(panelState));
  assert.equal(waiting.reel, false, 'a wait is buffering until the stall time has passed');
  await x.waitFor(`!document.querySelector('.end-reel').hidden`, 30000);
  const ended = JSON.parse(await x.evaluate(panelState));
  assert.deepEqual(ended, { reel: true, ended: true, label: 'Ended', message: '', watchTab: false, glowing: false, covers: true, drawn: true });
  cast.upTo = 8;
  await x.waitFor(`document.querySelector('.end-reel').hidden`, 20000);
  const back = JSON.parse(await x.evaluate(panelState));
  assert.equal(back.ended, false);
  assert.equal(back.label, 'Live');
  assert.equal(back.watchTab, true);
}));

test('a stream that cannot be loaded gets the reel under its message', opts, (t) => withStream(t, async (x, cast, base) => {
  await x.evaluate(playInPanel(base + '/gone.m3u8', 'Gone'));
  await x.waitFor(`!document.querySelector('.end-reel').hidden`, 20000);
  const failed = JSON.parse(await x.evaluate(panelState));
  assert.equal(failed.message, 'Stream unavailable. Choose another stream or try again.');
  assert.equal(failed.label, 'Live', 'a failure is not an ending: the message says what happened');
  assert.equal(failed.ended, false);
  assert.equal(failed.watchTab, true, 'the tab is still there to try it in');
  assert.equal(failed.glowing, false, 'nothing is playing');
  assert.equal(failed.covers, true);
}));

test('the watch tab rolls the reel when its live stream ends', { ...opts, skip: opts.skip || (FIREFOX && 'Chrome only: the tab is found by its DevTools target') }, (t) => withStream(t, async (x, cast, base) => {
  await x.evaluate(playInPanel(base + '/live.m3u8', 'Night desk'));
  await x.waitFor(`!document.getElementById('stream-watch-tab').hidden && !document.getElementById('stream-video').paused`, 15000);
  await x.evaluate(`document.getElementById('stream-watch-tab').click()`);
  let tabs = [];
  for (let i = 0; i < 80 && !tabs.length; i++) {
    tabs = (await x.targets()).filter((tg) => tg.type === 'page' && tg.url.endsWith('/watch.html'));
    if (!tabs.length) await sleep(100);
  }
  assert.equal(tabs.length, 1, 'no watch tab opened');
  const tab = await x.attachTarget(tabs[0].targetId);
  await tab.waitFor(`(() => { const v = document.getElementById('watch-video'); return !v.paused && v.currentTime > 0.5; })()`, 15000);
  cast.closed = true;
  await tab.waitFor(`!document.querySelector('.end-reel').hidden`, 20000);
  const got = JSON.parse(await tab.evaluate(`JSON.stringify((() => {
    const v = document.getElementById('watch-video'), reel = document.querySelector('.end-reel');
    const rv = v.getBoundingClientRect(), rr = reel.getBoundingClientRect();
    return { cue: document.getElementById('watch-cue-label').textContent, kind: document.getElementById('watch-cue').dataset.kind,
      radius: reel.style.borderRadius, covers: Math.abs(rr.top - rv.top) < 1 && Math.abs(rr.width - rv.width) < 1 && Math.abs(rr.height - rv.height) < 1 && rv.height > 50 };
  })())`));
  assert.deepEqual(got, { cue: 'Ended', kind: 'ended', radius: '10px', covers: true });
}));
