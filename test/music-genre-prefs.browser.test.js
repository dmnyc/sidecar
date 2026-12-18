'use strict';

// YOUR GENRES COME BACK, AND THE SETS YOU PLAY ARE ONE TAP AWAY. The genre filter lived only in
// memory, so every visit started from All genres and a favorite mix took a tap per genre. The
// filter and the length now persist on this device, and the sets you start the jukebox with (two
// genres or more, the last four) sit at the top of the genre menu.
// The real panel scripts in Chrome, with the Wavlake relay faked by signed tracks.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();
const KEEP = ['i18n.js', 'nostr-tools.js', 'stream-core.js?v=cocktail-names', 'music-core.js', 'radio-core.js', 'stream-details.js', 'streams.js'];

function run(stored, steps) {
  const store = { sidecar_settings: { liveVideoEnabled: true } };
  if (stored) store.sidecar_music_genres = stored;
  let html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8').replace('<head>', `<head><base href="file://${ROOT}/"><script>
window.__errs=[];addEventListener('error',e=>__errs.push(String(e.message)));addEventListener('unhandledrejection',e=>__errs.push('rej:'+String(e.reason&&e.reason.stack||e.reason)));
window.__store=${JSON.stringify(store)};
window.chrome={runtime:{getURL:p=>p,sendMessage:()=>Promise.resolve()},storage:{local:{get:(k,cb)=>{const o={};for(const x of [].concat(k))if(x in __store)o[x]=JSON.parse(JSON.stringify(__store[x]));if(cb){cb(o);return;}return Promise.resolve(o);},set:async o=>Object.assign(__store,JSON.parse(JSON.stringify(o)))},onChanged:{addListener(){}}}};
window.fetch=async()=>new Response('{}',{status:404});
</script>`).replace(/<script src="([^"]*)"[^>]*><\/script>/g, (m, src) => (KEEP.includes(src) ? m : ''));
  html = html.replace('</body>', `<script>
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const G=['rock','electronic','folk','jazz','pop','punk'];
const now=Math.floor(Date.now()/1000), SK=NostrTools.generateSecretKey();
const EV=Array.from({length:12},(_,i)=>NostrTools.finalizeEvent({kind:36787,created_at:now-i*60,content:'',
  tags:[['d','t'+i],['title','Track '+i],['artist','A'],['url','https://cdn.example/'+i+'.mp3'],['client','wavlake'],['duration','200'],['t',G[i%6]],['t',G[(i+1)%6]]]},SK));
SidecarStreams.relayPage=async(pool,url,filter,signal,timeout,onEvent)=>{const ev=(filter.kinds||[]).includes(36787)?EV:[];ev.forEach(e=>onEvent&&onEvent(e));return {events:ev,complete:true};};
const q=s=>document.querySelector(s), qa=s=>[...document.querySelectorAll(s)];
const state=()=>({label:q('.stream-music-genre-trigger-label')?.textContent, length:q('.stream-music-length')?.value,
  recent:qa('.stream-music-genre-set').map(b=>({text:b.textContent,pressed:b.getAttribute('aria-pressed')})),
  recentHidden:q('.stream-music-genre-recent')?.hidden, saved:__store.sidecar_music_genres||null});
(async()=>{try{
  await SidecarI18n.ready; await wait(300);
  q('#stream-entry').click(); await wait(300);
  q('[data-category="music"]').click(); await wait(800);
  q('.stream-music-genre-trigger').click(); await wait(300);
  const out={};
  ${steps}
  out.errs=__errs; document.title='R:'+JSON.stringify(out);
}catch(e){document.title='R:'+JSON.stringify({fail:String(e.stack),errs:__errs});}})();
</script></body>`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-genres-'));
  const file = path.join(dir, 'panel.html');
  fs.writeFileSync(file, html);
  const r = spawnSync(CHROME, ['--headless=new', '--hide-scrollbars', '--window-size=500,900', '--allow-file-access-from-files',
    '--virtual-time-budget=12000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60000 });
  fs.rmSync(dir, { recursive: true, force: true });
  const m = r.stdout.match(/<title>R:([\s\S]*?)<\/title>/);
  assert.ok(m, 'the page never reported');
  const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  assert.equal(out.fail, undefined, out.fail);
  assert.deepEqual(out.errs, []);
  return out;
}

test('the last genre filter and length come back, with recent sets at the top of the menu', { skip: !CHROME }, () => {
  const out = run({ genres: ['rock', 'folk'], minDuration: 120, recent: [['rock', 'folk'], ['jazz', 'pop']] }, 'out.start=state();');
  assert.equal(out.start.label, '2 genres', 'the genre filter did not come back');
  assert.equal(out.start.length, '120', 'the length filter did not come back');
  assert.equal(out.start.recentHidden, false);
  assert.deepEqual(out.start.recent, [{ text: 'Rock · Folk', pressed: 'true' }, { text: 'Jazz · Pop', pressed: 'false' }]);
});

test('tapping a recent set selects exactly that set and saves it', { skip: !CHROME }, () => {
  const out = run({ genres: ['rock'], recent: [['rock', 'folk'], ['jazz', 'pop']] },
    "qa('.stream-music-genre-set')[1].click(); await wait(600); out.after=state();");
  assert.equal(out.after.label, '2 genres');
  assert.deepEqual(out.after.recent.map(r => r.pressed), ['false', 'true']);
  assert.deepEqual(out.after.saved.genres, ['jazz', 'pop']);
  assert.deepEqual(out.after.saved.recent, [['rock', 'folk'], ['jazz', 'pop']], 'choosing a set is not playing it');
});

test('starting the jukebox with two genres or more puts that set first', { skip: !CHROME }, () => {
  const out = run({ genres: [], recent: [['jazz', 'pop']] }, `
    for (const g of ['punk','electronic']) { q('.stream-music-genre-option[data-genre="'+g+'"]').click(); await wait(150); }
    q('.stream-music-jukebox').click(); await wait(1200); out.after=state();`);
  assert.deepEqual(out.after.saved.recent, [['punk', 'electronic'], ['jazz', 'pop']]);
  assert.deepEqual(out.after.recent.map(r => r.text), ['Punk · Electronic', 'Jazz · Pop']);
});

test('one genre is not a set; nothing stored shows no Recent row', { skip: !CHROME }, () => {
  const out = run(null, `
    q('.stream-music-genre-option[data-genre="rock"]').click(); await wait(150);
    q('.stream-music-jukebox').click(); await wait(1200); out.after=state();`);
  assert.deepEqual(out.after.saved.recent, []);
  assert.deepEqual(out.after.saved.genres, ['rock']);
  assert.equal(out.after.recentHidden, true);
});
