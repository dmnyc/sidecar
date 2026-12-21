'use strict';

// THE PODCASTS TAB, END TO END. The real panel scripts in Chrome, with a feed served by a fake
// fetch and the audio element stubbed so no request leaves the page: adding a show, the Latest
// and Shows views, playing an episode in the deck, the saved place, the speed button, picking up
// where the listener left off, OPML in, and the two-tap unsubscribe.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();
const KEEP = ['i18n.js', 'nostr-tools.js', 'private-host.js', 'stream-core.js?v=cocktail-names', 'music-core.js', 'radio-core.js', 'podcast-core.js', 'stream-details.js', 'streams.js'];
const FEED = fs.readFileSync(path.join(__dirname, 'fixtures', 'podcasts', 'value-show.xml'), 'utf8');
const FEED_URL = 'https://feeds.workbench.example/rss.xml';
const SHOWS_KEY = 'sidecar_podcast_shows';
const POSITIONS_KEY = 'sidecar_podcast_positions';
const RATE_KEY = 'sidecar_podcast_rate';
// JSON for a value inside an inline script: a feed's own "<script" or "<!--" would end it early.
const js = value => JSON.stringify(value).replace(/</g, '\\u003c');

function run(steps, extraStore = {}) {
  const store = { sidecar_settings: { liveVideoEnabled: true }, ...extraStore };
  let html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8').replace('<head>', `<head><base href="file://${ROOT}/"><script>
window.__errs=[];addEventListener('error',e=>__errs.push(String(e.message)));addEventListener('unhandledrejection',e=>__errs.push('rej:'+String(e.reason&&e.reason.stack||e.reason)));
window.__store=${JSON.stringify(store)};
const __read=k=>{const o={};for(const x of [].concat(k))if(x in __store)o[x]=JSON.parse(JSON.stringify(__store[x]));return o;};
window.chrome={runtime:{getURL:p=>p,sendMessage:()=>Promise.resolve()},storage:{local:{get:(k,cb)=>{const o=__read(k);if(cb){cb(o);return;}return Promise.resolve(o);},
  set:async o=>Object.assign(__store,JSON.parse(JSON.stringify(o)))},onChanged:{addListener(fn){(window.__onChanged=window.__onChanged||[]).push(fn);}}}};
window.__feeds={${js(FEED_URL)}:${js(FEED)}};
window.__fetched=[];
window.fetch=async(u)=>{__fetched.push(String(u));const body=__feeds[String(u)];
  return body==null?new Response('nope',{status:404}):new Response(body,{status:200,headers:{'content-type':'application/rss+xml; charset=utf-8'}});};
</script>`).replace(/<script src="([^"]*)"[^>]*><\/script>/g, (m, src) => (KEEP.includes(src) ? m : ''));
  html = html.replace('</body>', `<script>
const wait=ms=>new Promise(r=>setTimeout(r,ms));
// Reading a file or a response body is real work, not a timer, so a fixed wait can end before
// it does on a busy machine: wait for what it produces instead.
const until=async(fn,what,ms=8000)=>{for(let i=0;i<ms/50;i++){if(fn())return;await wait(50);}throw new Error('timed out waiting for '+what);};
SidecarStreams.relayPage=async()=>({events:[],complete:true});
// The audio element keeps its place and source in plain properties, so nothing is fetched.
const audio=document.getElementById('stream-audio');
const A={src:'',t:0,paused:true,rate:1,defaultRate:1};
Object.defineProperties(audio,{
  src:{get:()=>A.src,set:v=>{A.src=String(v);A.t=0;},configurable:true},
  currentTime:{get:()=>A.t,set:v=>{A.t=Number(v);},configurable:true},
  duration:{get:()=>3600,configurable:true},
  paused:{get:()=>A.paused,configurable:true},
  playbackRate:{get:()=>A.rate,set:v=>{A.rate=Number(v);},configurable:true},
  defaultPlaybackRate:{get:()=>A.defaultRate,set:v=>{A.defaultRate=Number(v);},configurable:true},
});
audio.play=()=>{A.paused=false;audio.dispatchEvent(new Event('play'));return Promise.resolve();};
audio.pause=()=>{if(A.paused)return;A.paused=true;audio.dispatchEvent(new Event('pause'));};
audio.load=()=>{};
const q=s=>document.querySelector(s);
const qa=s=>[...document.querySelectorAll(s)];
const rows=()=>qa('#stream-list .stream-podcast-row .stream-result-title').map(e=>e.textContent);
const click=s=>{const el=typeof s==='string'?q(s):s;if(!el)throw new Error('missing '+s);el.click();};
const button=text=>qa('#stream-directory button').find(b=>b.textContent===text);
const dock=()=>q('#stream-dock');
const shown=id=>{const el=document.getElementById(id);return !!el&&!el.hidden&&getComputedStyle(el).display!=='none';};
(async()=>{try{
  await SidecarI18n.ready; await wait(300);
  click('#stream-entry'); await wait(300);
  click('[data-category="podcasts"]'); await wait(500);
  const out={};
  ${steps}
  out.errs=__errs; document.title='R:'+JSON.stringify(out);
}catch(e){document.title='R:'+JSON.stringify({fail:String(e.stack),errs:__errs});}})();
</script></body>`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-podcast-tab-'));
  const file = path.join(dir, 'panel.html');
  fs.writeFileSync(file, html);
  const r = spawnSync(CHROME, ['--headless=new', '--hide-scrollbars', '--window-size=500,900', '--allow-file-access-from-files',
    '--virtual-time-budget=15000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60000 });
  fs.rmSync(dir, { recursive: true, force: true });
  const m = r.stdout.match(/<title>R:([\s\S]*?)<\/title>/);
  assert.ok(m, 'the page never reported');
  const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  assert.equal(out.fail, undefined, out.fail);
  assert.deepEqual(out.errs, []);
  return out;
}

// A show already added, with its episodes cached, as a returning listener has it.
const ADD_SHOW = `
  click('.stream-podcast-controls .stream-radio-add-toggle'); await wait(100);
  if(!shown('stream-podcast-add'))throw new Error('+ did not open the add row');
  const box=q('#stream-podcast-add input[type="text"]');
  box.value=${JSON.stringify(FEED_URL)};
  q('#stream-podcast-add').requestSubmit();
  await until(()=>q('#stream-list .stream-podcast-detail h3')&&rows().length,'the show page');`;

test('the tab starts empty and says how to add a show', { skip: !CHROME }, () => {
  const out = run(`out.tab=q('[data-category="podcasts"]').getAttribute('aria-label')||q('[data-category="podcasts"]').title;
    out.empty=qa('#stream-list .stream-empty').map(p=>p.textContent);
    out.fetched=__fetched.slice();`);
  assert.equal(out.tab, 'Podcasts');
  assert.deepEqual(out.empty, ['Add a show by its feed address, or import an OPML file from another podcast app.']);
  assert.deepEqual(out.fetched, [], 'nothing is fetched until a show is added');
});

test('adding a feed opens the show, and its episodes join Latest under its name', { skip: !CHROME }, () => {
  const out = run(`${ADD_SHOW}
    out.page=q('#stream-list .stream-podcast-detail h3')?.textContent;
    out.pageRows=rows();
    out.pageMeta=q('#stream-list .stream-podcast-row .stream-podcast-meta')?.textContent;
    click('#stream-list .stream-podcast-detail .stream-history-back'); await wait(200);
    out.latest=rows();
    out.meta=q('#stream-list .stream-podcast-row .stream-podcast-meta')?.textContent;
    out.stored=__store[${JSON.stringify(SHOWS_KEY)}];
    click(qa('[data-podcast-view]').find(b=>b.dataset.podcastView==='shows')); await wait(300);
    out.shows=rows();
    out.exportLabel=button('Export OPML')?.textContent;`);
  const EPISODES = [
    "Episode 2: Tom & Jerry's lathe",
    'Bonus: no enclosure, an alternate instead',
    'Episode 1: Hello',
    'Undated trailer',
  ];
  assert.equal(out.page, 'The Workbench Hour');
  assert.deepEqual(out.pageRows, EPISODES);
  assert.doesNotMatch(out.pageMeta, /Workbench/, 'a show page does not repeat its own name on every row');
  assert.deepEqual(out.latest, EPISODES);
  assert.match(out.meta, /^The Workbench Hour · /);
  assert.equal(out.stored.length, 1);
  assert.equal(out.stored[0].feedUrl, FEED_URL);
  assert.equal(out.stored[0].title, 'The Workbench Hour');
  assert.deepEqual(out.shows, ['The Workbench Hour']);
  assert.equal(out.exportLabel, 'Export OPML');
});

test('an episode plays in the deck with skip and speed controls, and its place is saved', { skip: !CHROME }, () => {
  const out = run(`${ADD_SHOW}
    click(qa('#stream-list .stream-podcast-row button').find(b=>b.textContent.includes('Episode 1: Hello'))); await wait(300);
    out.classes=[...dock().classList].filter(c=>c.startsWith('stream-')).sort();
    out.src=audio.src;
    out.title=q('#stream-title')?.textContent;
    out.shown={back:shown('stream-music-back'),forward:shown('stream-music-forward'),rate:shown('stream-music-rate'),
      prev:shown('stream-music-prev'),next:shown('stream-music-next'),zap:shown('stream-zap'),chat:shown('stream-chat-toggle')};
    out.backLabel=q('#stream-music-back').getAttribute('aria-label');
    out.rate=q('#stream-music-rate').textContent;
    A.t=600; audio.pause(); await wait(100);
    out.saved=__store[${JSON.stringify(POSITIONS_KEY)}];
    out.rowAfterPause=qa('#stream-list .stream-podcast-row').find(r=>r.textContent.includes('Episode 1: Hello'))?.querySelector('.stream-podcast-meta')?.textContent;
    click('#stream-music-forward'); out.afterForward=A.t;
    click('#stream-music-back'); out.afterBack=A.t;
    click('#stream-music-rate'); await wait(100);
    out.rateAfter=q('#stream-music-rate').textContent; out.playbackRate=A.rate;
    out.storedRate=__store[${JSON.stringify(RATE_KEY)}];
    click('#stream-stop'); await wait(200);
    out.stoppedClasses=[...dock().classList].filter(c=>c==='stream-podcast'||c==='stream-music');
    out.stoppedRate=A.rate;
    out.shownAfterStop={back:shown('stream-music-back'),rate:shown('stream-music-rate')};`);
  assert.ok(out.classes.includes('stream-podcast') && out.classes.includes('stream-music'), out.classes.join(' '));
  assert.ok(!out.classes.includes('stream-radio'));
  assert.equal(out.src, 'https://media.workbench.example/ep1.mp3');
  assert.equal(out.title, 'Episode 1: Hello');
  assert.deepEqual(out.shown, { back: true, forward: true, rate: true, prev: false, next: false, zap: false, chat: false });
  assert.equal(out.backLabel, 'Back 15 seconds');
  assert.equal(out.rate, '1×');
  const key = Object.keys(out.saved)[0];
  assert.match(key, /#wb-0001$/);
  assert.equal(out.saved[key].t, 600);
  assert.match(out.rowAfterPause || '', /50 min left$/, 'a pause brings the row\'s time left up to date');
  assert.equal(out.afterForward, 630);
  assert.equal(out.afterBack, 615);
  assert.equal(out.rateAfter, '1.25×');
  assert.equal(out.playbackRate, 1.25);
  assert.equal(out.storedRate, 1.25);
  assert.deepEqual(out.stoppedClasses, []);
  assert.equal(out.stoppedRate, 1, 'stopping an episode leaves the next track at normal speed');
  assert.deepEqual(out.shownAfterStop, { back: false, rate: false });
});

test('a saved place is picked up a few seconds early, and the saved speed is used', { skip: !CHROME }, () => {
  // The first run adds the show and records where the listener stopped; the second starts from
  // what that run left in storage, as reopening the panel would.
  const first = run(`${ADD_SHOW}
    click(qa('#stream-list .stream-podcast-row button').find(b=>b.textContent.includes('Episode 1: Hello'))); await wait(300);
    A.t=600; audio.pause(); await wait(50);
    click('#stream-music-rate'); click('#stream-music-rate'); await wait(50);
    click('#stream-stop'); await wait(100);
    out.store=JSON.parse(JSON.stringify(__store));`);
  const store = first.store;
  delete store.sidecar_settings;
  const out = run(`await until(()=>rows().length===4,'the cached episodes');
    out.row=qa('#stream-list .stream-podcast-row').find(r=>r.textContent.includes('Episode 1: Hello'))?.querySelector('.stream-podcast-meta')?.textContent;
    out.bar=!!qa('#stream-list .stream-podcast-row').find(r=>r.textContent.includes('Episode 1: Hello'))?.querySelector('.stream-podcast-progress');
    click(qa('#stream-list .stream-podcast-row button').find(b=>b.textContent.includes('Episode 1: Hello'))); await wait(200);
    audio.dispatchEvent(new Event('loadedmetadata')); await wait(50);
    out.t=A.t; out.rate=q('#stream-music-rate').textContent; out.playbackRate=A.rate;`, store);
  assert.match(out.row, /left$/, 'the row says how much is left');
  assert.equal(out.bar, true);
  assert.equal(out.t, 595);
  assert.equal(out.rate, '1.5×');
  assert.equal(out.playbackRate, 1.5);
});

test('an OPML file from another app adds its shows', { skip: !CHROME }, () => {
  const opml = `<?xml version="1.0"?><opml version="2.0"><body><outline text="feeds">
    <outline type="rss" text="The Workbench Hour" xmlUrl="${FEED_URL}"/>
    <outline type="rss" text="Gone" xmlUrl="https://gone.example/feed"/>
    <outline type="rss" text="Local" xmlUrl="http://192.168.1.2/feed"/>
  </outline></body></opml>`;
  const out = run(`click('.stream-podcast-controls .stream-radio-add-toggle'); await wait(100);
    const input=q('#stream-podcast-add input[type="file"]');
    const dt=new DataTransfer(); dt.items.add(new File([${js(opml)}],'subs.opml',{type:'text/x-opml'}));
    input.files=dt.files; input.dispatchEvent(new Event('change'));
    await until(()=>qa('#stream-list .stream-podcast-row').length===2&&!q('#stream-list[aria-busy="true"]')&&qa('#stream-list .stream-podcast-row').some(r=>r.textContent.includes('Could not check')),'the imported shows, checked');
    out.stored=(__store[${JSON.stringify(SHOWS_KEY)}]||[]).map(s=>s.feedUrl).sort();
    out.status=q('#stream-list .stream-podcast-status')?.textContent||'';
    out.shows=qa('#stream-list .stream-podcast-row').map(r=>r.querySelector('.stream-result-title').textContent+' | '+r.querySelector('.stream-podcast-meta').textContent).sort();
    click(qa('[data-podcast-view]').find(b=>b.dataset.podcastView==='latest')); await wait(200);
    out.latest=rows().length;`);
  assert.deepEqual(out.stored, ['https://gone.example/feed', FEED_URL].sort(), 'a private address is never added');
  assert.equal(out.status, 'Added 2 shows.');
  assert.deepEqual(out.shows, ['Gone | Could not check this feed', 'The Workbench Hour | Ada & Grace · Dec 8']);
  assert.equal(out.latest, 4);
});

test('unsubscribing takes a second tap, and the show and its episodes go', { skip: !CHROME }, () => {
  const out = run(`${ADD_SHOW}
    click(qa('[data-podcast-view]').find(b=>b.dataset.podcastView==='shows')); await wait(200);
    click('#stream-list .stream-podcast-row button'); await wait(500);
    out.heading=q('#stream-list .stream-podcast-detail h3')?.textContent;
    out.episodes=rows().length;
    click('#stream-list .stream-podcast-unsubscribe'); await wait(50);
    out.armed=q('#stream-list .stream-podcast-unsubscribe').textContent;
    out.storedWhileArmed=__store[${JSON.stringify(SHOWS_KEY)}].length;
    click('#stream-list .stream-podcast-unsubscribe'); await wait(200);
    out.stored=__store[${JSON.stringify(SHOWS_KEY)}];
    out.empty=qa('#stream-list .stream-empty').map(p=>p.textContent);`);
  assert.equal(out.heading, 'The Workbench Hour');
  assert.equal(out.episodes, 4);
  assert.equal(out.armed, 'Tap again to unsubscribe');
  assert.equal(out.storedWhileArmed, 1);
  assert.deepEqual(out.stored, []);
  assert.deepEqual(out.empty, ['Add a show by its feed address, or import an OPML file from another podcast app.']);
});

test('another open panel: its shows are taken in, and its saved places merged with these', { skip: !CHROME }, () => {
  const out = run(`${ADD_SHOW}
    const change=(changes)=>{for(const fn of window.__onChanged||[])fn(JSON.parse(JSON.stringify(changes)),'local');};
    click(qa('#stream-list .stream-podcast-row button').find(b=>b.textContent.includes('Episode 1: Hello'))); await wait(200);
    A.t=600; audio.pause(); await wait(50);
    const mine=__store[${JSON.stringify(POSITIONS_KEY)}];
    const key=Object.keys(mine)[0];
    // The other panel played Episode 2 and heard less of Episode 1, earlier: both are kept, and
    // Episode 1 keeps this panel's newer place.
    const ep2=key.replace(/#wb-0001$/,'#wb-0002');
    change({${JSON.stringify(POSITIONS_KEY)}:{newValue:{[key]:{t:30,d:3600,at:1,done:false},[ep2]:{t:120,d:3723,at:Date.now(),done:false}}}});
    await wait(100);
    click('#stream-stop'); await wait(100);
    out.positions=__store[${JSON.stringify(POSITIONS_KEY)}];
    out.key=key; out.ep2=ep2;
    // The other panel unsubscribed: the list follows.
    click('#stream-entry'); await wait(200);
    change({${JSON.stringify(SHOWS_KEY)}:{newValue:[]}}); await wait(300);
    out.empty=qa('#stream-list .stream-empty').map(p=>p.textContent);`);
  assert.equal(out.positions[out.key].t, 600, 'this panel’s newer place for Episode 1 stands');
  assert.equal(out.positions[out.ep2].t, 120, 'the other panel’s place for Episode 2 is kept');
  assert.deepEqual(out.empty, ['Add a show by its feed address, or import an OPML file from another podcast app.']);
});
