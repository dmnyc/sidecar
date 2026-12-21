'use strict';

// THE YULE LOG IN THE PLAYER. For the week up to Christmas a card sits above the Live list and
// lights a looping fire in the stream player; the rest of the year there is no card. The real
// panel scripts in Chrome, with the date set through the bug menu's pretend date.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();
const KEEP = ['i18n.js', 'nostr-tools.js', 'seasons.js', 'yule-core.js', 'stream-core.js?v=cocktail-names', 'stream-chat.js', 'stream-details.js', 'streams.js'];

function run(devDate, steps) {
  const store = { sidecar_settings: { liveVideoEnabled: true, devDate } };
  let html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8').replace('<head>', `<head><base href="file://${ROOT}/"><script>
window.__errs=[];addEventListener('error',e=>__errs.push(String(e.message)));addEventListener('unhandledrejection',e=>__errs.push('rej:'+String(e.reason&&e.reason.stack||e.reason)));
window.__store=${JSON.stringify(store)};
const __read=k=>{const o={};for(const x of [].concat(k))if(x in __store)o[x]=JSON.parse(JSON.stringify(__store[x]));return o;};
window.chrome={runtime:{getURL:p=>p,sendMessage:()=>Promise.resolve()},storage:{local:{get:(k,cb)=>{const o=__read(k);if(cb){cb(o);return;}return Promise.resolve(o);},
  set:async o=>Object.assign(__store,JSON.parse(JSON.stringify(o)))},onChanged:{addListener(){}}}};
window.fetch=async()=>new Response('{}',{status:404});
</script>`).replace(/<script src="([^"]*)"[^>]*><\/script>/g, (m, src) => (KEEP.includes(src) ? m : ''));
  html = html.replace('</body>', `<script>
const wait=ms=>new Promise(r=>setTimeout(r,ms));
SidecarStreams.relayPage=async()=>({events:[],complete:true});
HTMLMediaElement.prototype.play=function(){return Promise.resolve();};
const q=s=>document.querySelector(s);
(async()=>{try{
  await SidecarI18n.ready; await wait(300);
  q('#stream-entry').click(); await wait(600);
  const out={};
  ${steps}
  out.errs=__errs; document.title='R:'+JSON.stringify(out);
}catch(e){document.title='R:'+JSON.stringify({fail:String(e.stack),errs:__errs});}})();
</script></body>`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-yule-'));
  const file = path.join(dir, 'panel.html');
  fs.writeFileSync(file, html);
  const r = spawnSync(CHROME, ['--headless=new', '--hide-scrollbars', '--window-size=500,900', '--allow-file-access-from-files',
    '--autoplay-policy=no-user-gesture-required', '--virtual-time-budget=8000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60000 });
  fs.rmSync(dir, { recursive: true, force: true });
  const m = r.stdout.match(/<title>R:([\s\S]*?)<\/title>/);
  assert.ok(m, 'the page never reported');
  const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  assert.equal(out.fail, undefined, out.fail);
  assert.deepEqual(out.errs, []);
  return out;
}

const card = "const c=q('.stream-yule-card'); out.card = c && !c.hidden && c.offsetParent !== null ? c.textContent : null;";

test('in the week, a card above the Live list lights a looping fire in the player', { skip: !CHROME }, () => {
  const out = run('2026-12-20', `${card}
    q('.stream-yule-card').click(); await wait(400);
    const v=q('#stream-video'), dock=q('#stream-dock');
    out.title=q('#stream-title').textContent; out.loop=v.loop; out.src=v.getAttribute('src');
    out.yule=dock.classList.contains('stream-yule'); out.label=q('.stream-live-label').textContent;
    out.hostShown=!q('#stream-info').hidden;
    q('#stream-stop').click(); await wait(200);
    out.afterLoop=v.loop; out.afterYule=dock.classList.contains('stream-yule');`);
  assert.match(out.card, /Yule log/);
  assert.equal(out.title, 'Yule log');
  assert.equal(out.loop, true, 'the fire loops');
  assert.equal(out.src, require('../yule-core.js').VIDEO_URL);
  assert.equal(out.yule, true);
  assert.equal(out.label, 'Fireside');
  assert.equal(out.hostShown, false, 'no host row, so no zap button');
  assert.equal(out.afterLoop, false, 'a stream played next must not loop');
  assert.equal(out.afterYule, false);
});

test('Christmas Day still has the fire; the day after does not', { skip: !CHROME }, () => {
  assert.match(run('2026-12-25', card).card, /Yule log/);
  assert.equal(run('2026-12-26', card).card, null);
  assert.equal(run('2026-12-17', card).card, null);
});

test('the Home card asks the player to light the fire, which it does only in the week', { skip: !CHROME }, () => {
  const steps = "window.dispatchEvent(new CustomEvent('sidecar-play-yule')); await wait(400); out.title=q('#stream-title').textContent; out.loop=q('#stream-video').loop;";
  const inWeek = run('2026-12-21', steps);
  assert.equal(inWeek.title, 'Yule log');
  assert.equal(inWeek.loop, true);
  const after = run('2026-12-27', steps);
  assert.notEqual(after.title, 'Yule log', 'an old card or a stale tab cannot light it after Christmas');
});

test('while the fire burns, the broadcast mast in the topbar is a flame, and only then', { skip: !CHROME }, () => {
  const out = run('2026-12-20', `
    const v=q('#stream-video'), e=q('#stream-entry');
    const shown = () => ({ fire: e.classList.contains('is-fireside'), flame: getComputedStyle(q('.stream-entry-flame')).display !== 'none', mast: getComputedStyle(e.querySelector('svg:not(.stream-entry-flame)')).display !== 'none' });
    const playing = (on) => { Object.defineProperty(v, 'paused', { configurable: true, get: () => !on }); v.dispatchEvent(new Event(on ? 'playing' : 'pause')); };
    out.idle = shown();
    q('.stream-yule-card').click(); await wait(300);
    playing(true); out.burning = shown();
    playing(false); out.paused = shown();
    playing(true); q('#stream-stop').click(); await wait(200); out.stopped = shown();`);
  assert.deepEqual(out.idle, { fire: false, flame: false, mast: true });
  assert.deepEqual(out.burning, { fire: true, flame: true, mast: false });
  assert.deepEqual(out.paused, { fire: false, flame: false, mast: true }, 'paused, the mast comes back');
  assert.deepEqual(out.stopped, { fire: false, flame: false, mast: true });
});

test('the player’s own mute and volume run the crackle, so it needs no button of its own', { skip: !CHROME }, () => {
  const out = run('2026-12-20', `
    const calls = [];
    SidecarYule.createCrackle = () => ({ running: false, start() { this.running = true; calls.push('start'); }, stop() { this.running = false; calls.push('stop'); }, setVolume(v) { calls.push(v); } });
    const v = q('#stream-video');
    q('.stream-yule-card').click(); await wait(300);
    Object.defineProperty(v, 'paused', { configurable: true, get: () => false });
    v.dispatchEvent(new Event('playing')); await wait(50);
    v.muted = true; await wait(50);
    v.muted = false; v.volume = 0.4; await wait(50);
    out.calls = calls;
    out.ownButton = !!document.querySelector('#stream-dock .stream-yule-mute, #stream-yule-mute');`);
  assert.ok(out.calls.includes('start'), 'the crackle starts with the fire');
  const i = out.calls.indexOf(0);
  assert.ok(i > -1, 'muting the player silences the crackle');
  assert.ok(out.calls.slice(i).includes(0.4), 'and its volume slider sets the crackle’s level');
  assert.equal(out.ownButton, false);
});

test('starting the fire after music hands the media keys back, so pause works and the hub forgets the track', { skip: !CHROME }, () => {
  const out = run('2026-12-20', `
    const ms = navigator.mediaSession, set = {};
    const orig = ms.setActionHandler.bind(ms);
    ms.setActionHandler = (action, fn) => { set[action] = fn; try { orig(action, fn); } catch (_) {} };
    // What a Wavlake track leaves behind.
    ms.setActionHandler('pause', () => {}); ms.setActionHandler('nexttrack', () => {});
    ms.metadata = new MediaMetadata({ title: 'An old track' });
    q('.stream-yule-card').click(); await wait(300);
    out.pause = set.pause; out.next = set.nexttrack; out.meta = ms.metadata && ms.metadata.title;`);
  assert.equal(out.pause, null, 'the music pause handler still holds the key');
  assert.equal(out.next, null);
  assert.equal(out.meta ?? null, null, 'the hub still shows the old track');
});
