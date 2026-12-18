'use strict';

// A FAILED RADIO SEARCH SAYS IT FAILED, AND ONLY THAT. The error line read "Could not search radio
// stations" while the empty list under it also said "No stations match these filters", as if the
// search had run and come back empty. The real panel scripts in Chrome, with Radio Browser faked.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();
const KEEP = ['i18n.js', 'nostr-tools.js', 'stream-core.js?v=cocktail-names', 'music-core.js', 'radio-core.js', 'stream-details.js', 'streams.js'];

function run(steps) {
  const store = { sidecar_settings: { liveVideoEnabled: true } };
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
window.__searchFails=true;
const ST=[{id:'s1',name:'Copper Kettle Jazz',url:'https://radio.example/a.mp3',codec:'MP3',bitrate:192,countrycode:'FR',tags:['jazz']}];
SidecarRadio.searchRadioStations=async()=>{await wait(50);if(__searchFails)throw new Error('offline');return ST.map(s=>({...s}));};
const q=s=>document.querySelector(s);
const state=()=>({error:q('#stream-save-error')?.textContent||'',empty:[...document.querySelectorAll('#stream-list .stream-empty')].map(p=>p.textContent)});
(async()=>{try{
  await SidecarI18n.ready; await wait(300);
  q('#stream-entry').click(); await wait(300);
  q('[data-category="radio"]').click(); await wait(800);
  const out={};
  ${steps}
  out.errs=__errs; document.title='R:'+JSON.stringify(out);
}catch(e){document.title='R:'+JSON.stringify({fail:String(e.stack),errs:__errs});}})();
</script></body>`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-radio-err-'));
  const file = path.join(dir, 'panel.html');
  fs.writeFileSync(file, html);
  const r = spawnSync(CHROME, ['--headless=new', '--hide-scrollbars', '--window-size=500,900', '--allow-file-access-from-files',
    '--virtual-time-budget=10000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60000 });
  fs.rmSync(dir, { recursive: true, force: true });
  const m = r.stdout.match(/<title>R:([\s\S]*?)<\/title>/);
  assert.ok(m, 'the page never reported');
  const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  assert.equal(out.fail, undefined, out.fail);
  assert.deepEqual(out.errs, []);
  return out;
}

test('a failed search shows its error and no empty-list text', { skip: !CHROME }, () => {
  const out = run('out.failed=state();');
  assert.equal(out.failed.error, 'Could not search radio stations. Try again.');
  assert.deepEqual(out.failed.empty, [], 'the empty-list text claimed the search came back empty');
});

test('a search after the failure clears it and lists what it finds', { skip: !CHROME }, () => {
  const out = run(`__searchFails=false;
    const box=q('input[placeholder="Search radio stations…"]'); box.value='jazz'; box.dispatchEvent(new Event('input',{bubbles:true}));
    await wait(900); out.after=state();
    out.listText=q('#stream-list').textContent;`);
  assert.equal(out.after.error, '');
  assert.match(out.listText, /Copper Kettle Jazz/);
});

test('the way out of the list is named for where it goes', { skip: !CHROME }, () => {
  const out = run("out.hide=q('#stream-directory .stream-directory-hide')?.textContent;");
  assert.equal(out.hide, 'Back to Sidecar panel');
});
