/* Public NIP-53 discovery. No account, signing, or wallet state belongs here. */
(function (root) {
  'use strict';
  // Same cocktail vocabulary as new accounts; stable per public key so a
  // participant does not change aliases when history or profile data reloads.
  const COCKTAILS = ['Negroni', 'Martini', 'Manhattan', 'Boulevardier', 'Sidecar', 'Daiquiri',
    'Margarita', 'Sazerac', 'Aviation', 'Gimlet', 'Cosmopolitan', 'Vesper', 'Bellini', 'Mojito',
    'Paloma', 'Spritz', 'Mule', 'Sour', 'Highball', 'Collins', 'Julep', 'Cobbler', 'Americano',
    'Bramble', 'Gibson', 'Stinger', 'Hurricane', 'Gascogne', 'Martinez', 'Bijou'];
  const ADJECTIVES = ['Velvet', 'Smoky', 'Golden', 'Midnight', 'Gilded', 'Bitter', 'Spiced',
    'Twilight', 'Crimson', 'Amber', 'Dry', 'Vintage', 'Frosted', 'Burnt', 'Silken', 'Oaked',
    'Sparkling', 'Top-Shelf', 'Neat', 'Mahogany', 'Botanical', 'Barrel-Aged', 'Hush', 'Last-Call'];
  function cocktailName(pubkey) {
    let hash=2166136261;
    for(const char of String(pubkey || ''))hash=Math.imul(hash ^ char.charCodeAt(0),16777619)>>>0;
    return ADJECTIVES[hash % ADJECTIVES.length]+' '+COCKTAILS[Math.floor(hash/ADJECTIVES.length) % COCKTAILS.length];
  }

  function httpsUrl(value) {
    try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch (_) { return null; }
  }
  // What was typed into the stream box: a video address, or the naddr of a stream announcement
  // (kind 30311), with or without a nostr: in front. `decode` is nip19.decode. Anything else is an
  // error the caller can word: 'not-a-stream' for a well-formed naddr of another kind, 'invalid'
  // for the rest.
  function parseStreamAddress(text, decode) {
    const value = String(text || '').trim().replace(/^nostr:/i, '');
    if (!value) return null;
    if (/^naddr1[0-9a-z]+$/i.test(value)) {
      let data;
      try {
        const result = decode(value);
        if (!result || result.type !== 'naddr') return { error: 'invalid' };
        data = result.data;
      } catch (_) { return { error: 'invalid' }; }
      if (data.kind !== 30311) return { error: 'not-a-stream' };
      if (!/^[a-f0-9]{64}$/.test(data.pubkey) || typeof data.identifier !== 'string') return { error: 'invalid' };
      const relays = (Array.isArray(data.relays) ? data.relays : []).filter(url => typeof url === 'string' && url.startsWith('wss://')).slice(0, 6);
      return { naddr: { pubkey: data.pubkey, identifier: data.identifier, relays } };
    }
    const url = httpsUrl(value);
    return url ? { url } : { error: 'invalid' };
  }
  // The address of a stream announcement (kind 30311), in the shape nip19.naddrEncode takes, or null
  // for a stream with no event behind it (a saved video link). A stream's key is
  // "30311:<author>:<d>"; the d tag may itself hold colons, so only the first two are the separators.
  function streamAddress(item) {
    const match = /^30311:([a-f0-9]{64}):([\s\S]+)$/.exec(String(item?.key || ''));
    if (!match) return null;
    const relays = (Array.isArray(item.relays) ? item.relays : []).filter(url => typeof url === 'string' && url.startsWith('wss://')).slice(0, 3);
    return { kind: 30311, pubkey: match[1], identifier: match[2], relays };
  }
  function parse(event, now = Date.now() / 1000) {
    if (!event || event.kind !== 30311 || !Array.isArray(event.tags) || !/^[a-f0-9]{64}$/.test(event.pubkey) || !Number.isFinite(event.created_at) || event.created_at > now + 60) return null;
    const tag = key => event.tags.find(t => Array.isArray(t) && t[0] === key)?.[1];
    const timestamp = key => /^\d+$/.test(tag(key) || '') && Number.isSafeInteger(Number(tag(key))) && Number(tag(key)) > 0 && Number(tag(key)) <= 8640000000000 ? Number(tag(key)) : null;
    const d = tag('d');
    if (typeof d !== 'string') return null;
    // AN AUDIO ROOM, NOT A VIDEO. Some apps announce their talk rooms as live activities and label
    // them so (`l` "audiospace"): their streaming address is the room's web page, which the
    // player cannot play. The room keeps its page as its url, marked, so it opens in a tab.
    const room = event.tags.some(t => Array.isArray(t) && t[0] === 'l' && t[1] === 'audiospace');
    return { key: `30311:${event.pubkey}:${d}`, id: event.id, updated: event.created_at,
      title: String(tag('title') || 'Untitled livestream').slice(0, 240),
      url: room ? httpsUrl(tag('service')) || httpsUrl(tag('streaming')) : httpsUrl(tag('streaming')), room, recording: httpsUrl(tag('recording')), status: tag('status'), image: httpsUrl(tag('image')), thumb: httpsUrl(tag('thumb')),
      summary: String(tag('summary') || '').slice(0,12000),
      starts: timestamp('starts'), ends: timestamp('ends') && timestamp('ends') <= now ? timestamp('ends') : null,
      categories: event.tags.filter(t=>Array.isArray(t) && t[0]==='t' && typeof t[1]==='string').slice(0,12).map(t=>t[1].slice(0,80)),
      live: tag('status') === 'live' && now - event.created_at < 3600,
      viewers: /^\d+$/.test(tag('current_participants') || '') && Number.isSafeInteger(Number(tag('current_participants'))) ? Number(tag('current_participants')) : null,
      relays: event.tags.filter(t => Array.isArray(t) && t[0] === 'relays').flatMap(t => t.slice(1)).filter(u => typeof u === 'string' && u.startsWith('wss://')).slice(0,6),
      host: event.tags.find(t => Array.isArray(t) && t[0] === 'p' && typeof t[3] === 'string' && t[3].toLowerCase() === 'host' && /^[a-f0-9]{64}$/.test(t[1]))?.[1] || event.pubkey };
  }
  class Directory {
    constructor(limit = 300) { this.events = new Map(); this.limit = limit; this.verified = new Map(); }
    accept(event, now) {
      const item = parse(event, now); if (!item) return false;
      const old = this.events.get(item.key);
      if (old && (old.updated > item.updated || (old.updated === item.updated && old.id <= item.id))) return false;
      this.events.set(item.key, item);
      if (this.events.size > this.limit) this.events.delete([...this.events].sort((a,b) => a[1].updated-b[1].updated)[0][0]);
      return true;
    }
    upcoming(now = Date.now()/1000) {
      return [...this.events.values()].filter(e => e.status === 'planned' && (!e.starts || e.starts >= now))
        .sort((a,b) => (a.starts || Infinity) - (b.starts || Infinity) || b.updated - a.updated);
    }
    // An ended room without a recording has nothing to open: its page is an empty room.
    past() {
      return [...this.events.values()].filter(e => e.status === 'ended' && !(e.room && !e.recording))
        .sort((a,b) => (b.ends || b.updated) - (a.ends || a.updated));
    }
    isLive(item, now = Date.now()/1000) {
      return item?.status==='live' && !!item.url && (now-item.updated<3600 || !item.room && this.verified.has(item.url) && now-this.verified.get(item.url)<180);
    }
    live(now = Date.now()/1000) {
      const seen=new Set();
      return [...this.events.values()].filter(e=>this.isLive(e,now)).sort((a,b)=>b.updated-a.updated)
        .filter(e=>{if(seen.has(e.url))return false;seen.add(e.url);return true;});
    }
  }
  // Probe only playlists, never video segments. A responding but frozen playlist
  // is not evidence of a live stream; its media sequence must advance.
  async function advancingPlaylist(url, signal, request=fetch, pause) {
    if(!httpsUrl(url) || signal?.aborted)return false;
    const controller=new AbortController(),cancel=()=>controller.abort();
    signal?.addEventListener('abort',cancel,{once:true});
    const timer=setTimeout(cancel,20000);
    const wait=pause || (ms=>new Promise((resolve,reject)=>{
      const stop=()=>{clearTimeout(id);reject(new Error('Aborted'));};
      const id=setTimeout(()=>{controller.signal.removeEventListener('abort',stop);resolve();},ms);
      controller.signal.addEventListener('abort',stop,{once:true});
      if(controller.signal.aborted)stop();
    }));
    async function read(target,depth=0){
      if(!httpsUrl(target))throw new Error('Unsafe playlist');
      const response=await request(target,{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'});
      if(!response.ok)throw new Error('Unavailable playlist');
      const base=response.url || target;
      if(!httpsUrl(base))throw new Error('Unsafe redirect');
      const body=await response.text();
      if(body.length>262144 || !body.trimStart().startsWith('#EXTM3U') || body.includes('#EXT-X-ENDLIST'))throw new Error('Not live HLS');
      const lines=body.split(/\r?\n/).map(line=>line.trim());
      const master=lines.findIndex(line=>line.startsWith('#EXT-X-STREAM-INF:'));
      if(master>=0){
        const child=lines.slice(master+1).find(line=>line && !line.startsWith('#'));
        if(depth>=2 || !child)throw new Error('Invalid master playlist');
        return read(new URL(child,base).href,depth+1);
      }
      const sequence=body.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)\s*$/m);
      if(!sequence || !body.includes('#EXTINF:'))throw new Error('No live sequence');
      return {url:base,sequence:BigInt(sequence[1]),delay:Math.min(10000,Math.max(4000,Number(body.match(/^#EXT-X-TARGETDURATION:(\d+)/m)?.[1] || 4)*1000+500))};
    }
    try{const first=await read(url);await wait(first.delay);if(controller.signal.aborted)return false;const second=await read(first.url);return second.sequence>first.sequence;}
    catch(_){return false;}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
  }
  function bookmark(item) {
    const url = httpsUrl(item?.url);
    const address = /^(?:30311|36787):[a-f0-9]{64}:/.test(item?.key || '') ? item.key : null;
    if (!url && !address) return null;
    const key = address || 'url:' + url;
    return { key, url, title:String(item.title || (url ? new URL(url).hostname : 'Untitled livestream')).slice(0,240),
      image:httpsUrl(item.image), host:/^[a-f0-9]{64}$/.test(item.host || '') ? item.host : null,
      relays:(Array.isArray(item.relays) ? item.relays : []).filter(u => typeof u === 'string' && u.startsWith('wss://')).slice(0,6) };
  }
  async function zapProvider(pool, sources, host, signal, request = fetch) {
    const newest = async (kind, urls) => {
      const events = await pool.querySync(urls, {kinds:[kind], authors:[host]}, {abort:signal,maxWait:5000});
      return events.filter(e=>e.kind===kind && e.pubkey===host).sort((a,b)=>b.created_at-a.created_at || String(a.id).localeCompare(String(b.id)))[0];
    };
    let [profile, relayList] = await Promise.all([newest(0,sources),newest(10002,sources)]);
    if (signal.aborted) throw new Error('Aborted');
    const declared=(relayList?.tags || []).filter(t=>t[0]==='r' && typeof t[1]==='string' && t[1].startsWith('wss://')).map(t=>t[1]).slice(0,6);
    for(const url of declared)if(!sources.includes(url))sources.push(url);
    if (!profile && declared.length) profile=await newest(0,declared);
    if (signal.aborted) throw new Error('Aborted');
    const content=JSON.parse(profile?.content || '{}');
    const parts=typeof content.lud16==='string' && content.lud16.split('@');
    if(!parts || parts.length!==2 || !parts[0] || !/^[a-z0-9.-]+$/i.test(parts[1]))throw new Error('No zap provider');
    const fetchAbort=new AbortController();
    const cancel=()=>fetchAbort.abort();
    signal.addEventListener('abort',cancel,{once:true});
    const timeout=setTimeout(cancel,8000);
    try {
      const response=await request('https://'+parts[1]+'/.well-known/lnurlp/'+encodeURIComponent(parts[0]),{signal:fetchAbort.signal,credentials:'omit',referrerPolicy:'no-referrer'});
      if(!response.ok)throw new Error('Provider unavailable');
      const meta=await response.json();
      if(!meta.allowsNostr || !/^[a-f0-9]{64}$/.test(meta.nostrPubkey))throw new Error('Invalid zap provider');
      return meta;
    } finally {clearTimeout(timeout);signal.removeEventListener('abort',cancel);}
  }
  // Pool-level oneose also runs on connection failure/CLOSED. Use the relay directly,
  // and expire our deadline before the library's synthetic EOSE timeout can fire.
  function relayPage(pool,url,filter,signal,timeout=6500,onEvent){
    return new Promise(resolve=>{
      const events=[];let sub,done=false;
      const finish=complete=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);sub?.close();resolve({events,complete});};
      const abort=()=>finish(false),timer=setTimeout(abort,timeout);
      if(signal?.aborted){abort();return;}
      // ensureRelay skips the pool's allowConnectingToRelay, which every other pool call asks:
      // asked here too, so a private address a stream names is not connected to. Not asked is
      // not unavailable: it settles as complete, with nothing in it.
      if(pool.allowConnectingToRelay?.(url,['read',[filter]])===false){finish(true);return;}
      signal?.addEventListener('abort',abort,{once:true});
      pool.ensureRelay(url,{connectionTimeout:timeout}).then(relay=>{
        if(done)return;
        sub=relay.subscribe([filter],{eoseTimeout:timeout+1000,onevent:event=>{if(done)return;events.push(event);onEvent?.(event);},oneose:()=>finish(true),onclose:()=>finish(false)});
        if(done)sub.close();
      }).catch(abort);
    });
  }
  async function profileBatch({pool,sources,keys,signal,verify,onProfile,timeout=4000}){
    const wanted=new Set(keys),found=new Map();
    const accept=event=>{
      if(signal?.aborted || event?.kind!==0 || !wanted.has(event.pubkey) || !Number.isSafeInteger(event.created_at) || event.created_at<0 || event.created_at>Date.now()/1000+60 || !verify(event))return;
      const previous=found.get(event.pubkey);
      if(previous && (previous.created_at>event.created_at || (previous.created_at===event.created_at && previous.id>=event.id)))return;
      try{
        const data=JSON.parse(event.content);
        if(!data || typeof data!=='object')return;
        const profile={name:[data.display_name,data.displayName,data.name].find(x=>typeof x==='string' && x.trim()) || '',picture:httpsUrl(data.picture) || '',created_at:event.created_at,id:event.id,content:data};
        found.set(event.pubkey,profile);onProfile?.(event.pubkey,profile);
      }catch(_){}
    };
    await Promise.all([...new Set(sources)].map(url=>relayPage(pool,url,{kinds:[0],authors:[...wanted],limit:Math.max(100,wanted.size)},signal,timeout,accept)));
    // Some relays let old versions of one profile crowd out other authors.
    // Two fallback reads at a time, and paint every result as soon as it arrives.
    const indexers=(typeof globalThis!=='undefined' && globalThis.SidecarRelayPolicy && globalThis.SidecarRelayPolicy.INDEXER_RELAYS) || ['wss://purplepag.es'];
    const missing=[...wanted].filter(key=>!found.has(key));let next=0;
    await Promise.all(Array.from({length:Math.min(2,missing.length)},async()=>{
      while(next<missing.length && !signal?.aborted){const key=missing[next++];await Promise.all(indexers.map(url=>relayPage(pool,url,{kinds:[0],authors:[key],limit:1},signal,2500,accept)));}
    }));
    return found;
  }
  // Scan relays independently: one relay's recent page must not truncate another's history.
  // Zap receipts are spread across relays, and the first scan's few relays hold only part of them.
  // After the stream is playing, a second scan reads a short list of relays that hold many, plus
  // the ones the zap requests themselves ask for, and the total grows as they answer.
  const ZAP_ARCHIVE_RELAYS = ['wss://nostr21.com', 'wss://relay.ditto.pub', 'wss://nostr-01.yakihonne.com', 'wss://relay.nostr.net', 'wss://soloco.nl'];
  // A relay URL worth connecting to for this: wss, a real hostname, nothing that points inward.
  function zapRelayUrl(value) {
    try {
      if (typeof value !== 'string' || value.length > 100) return null;
      const u = new URL(value.trim());
      const host = u.hostname.toLowerCase();
      if (u.protocol !== 'wss:' || u.username || u.password || u.port || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
      if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[') || /(^|\.)(localhost|local|internal|onion|lan|home|test|invalid|example)$/.test(host)) return null;
      return 'wss://' + host;
    } catch (_) { return null; }
  }
  // The relays a receipt's zap request asks to be published to, as clean URLs.
  function relayHints(request) {
    const found = [];
    for (const tag of Array.isArray(request?.tags) ? request.tags : []) {
      if (!Array.isArray(tag) || tag[0] !== 'relays') continue;
      for (const value of tag.slice(1, 21)) { const url = zapRelayUrl(value); if (url) found.push(url); }
    }
    return [...new Set(found)];
  }
  // The relays for the second scan: the archive list first, then the most requested ones, each not
  // already scanned, at most `limit` in all.
  function extraZapRelays({ known = [], hints = new Map(), archive = ZAP_ARCHIVE_RELAYS, limit = 10, hintLimit = 5 }) {
    const seen = new Set(known.map(zapRelayUrl).filter(Boolean));
    const out = [];
    for (const url of archive.map(zapRelayUrl)) if (url && !seen.has(url) && out.length < limit) { seen.add(url); out.push(url); }
    const ranked = [...hints].map(([url, n]) => [zapRelayUrl(url), n]).filter(([url]) => url).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    let taken = 0;
    for (const [url] of ranked) { if (taken >= hintLimit || out.length >= limit) break; if (seen.has(url)) continue; seen.add(url); out.push(url); taken++; }
    return out;
  }
  async function zapHistory({sources, query, accept, filter, signal, pageSize=250, maxPages=80}) {
    const results=await Promise.all(sources.map(async relay=>{
      let until=filter.until ?? Math.floor(Date.now()/1000), pages=0;
      try {
        while(!signal.aborted && pages++<maxPages) {
          const page=await query(relay,{...filter,until,limit:pageSize});
          const events=Array.isArray(page)?page:page.events;
          if(signal.aborted)return 'failed';
          if(!events.length)return Array.isArray(page) || page.complete ? 'done' : 'failed';
          const valid=events.filter(e=>Number.isSafeInteger(e.created_at) && e.created_at<=until && e.created_at>=0);
          if(!valid.length)return 'failed';
          for(const event of valid)await accept(event);
          if(!Array.isArray(page) && !page.complete)return 'failed';
          const oldest=Math.min(...valid.map(e=>e.created_at));
          // Drain the boundary second before advancing, including ties across pages.
          const boundaryPage=await query(relay,{...filter,since:oldest,until:oldest,limit:1000});
          const boundary=Array.isArray(boundaryPage)?boundaryPage:boundaryPage.events;
          if(signal.aborted)return 'failed';
          for(const event of boundary)await accept(event);
          if(!Array.isArray(boundaryPage) && !boundaryPage.complete)return 'failed';
          if(boundary.length>=1000)return 'capped'; // Cannot prove this second was exhausted.
          if(oldest===0 || (filter.since!=null && oldest<=filter.since))return 'done';
          until=oldest-1;
        }
      } catch (_) { return 'failed'; }
      // The loop ended on its page limit: the history is longer than a scan will walk.
      return signal.aborted ? 'failed' : 'capped';
    }));
    // 'done' is a relay that walked its whole history. 'capped' is one that stopped at a limit
    // with more behind it, which is what makes a long stream's total hard to pin down, and is
    // not the same as 'failed', a relay that timed out or closed on us.
    return {
      complete:!signal.aborted && results.every(r=>r==='done'),
      answered:results.filter(r=>r==='done').length,
      truncated:results.some(r=>r==='capped'),
    };
  }
  // The mark after a zap total. An ellipsis says the history is still loading, and a stream with
  // no zaps to show is blank once it has loaded: a dash reads as a value, and an empty count is
  // not one.
  // An ellipsis says the history is still loading. Once it has
  // loaded, a total that can be trusted is shown as it is, with no mark: a short stream
  // that reads 1,000 sats does not need a caveat. A "+" says it is at least this much, and
  // it is kept for the totals that are hard to pin down: a history longer than a scan will
  // walk (a relay stopped at its limit with more behind it), or too few relays finishing a
  // clean pass to call it a count. A relay that merely times out does not by itself put a
  // plus on a total, because the list includes relays that hold no zap receipts at all.
  const ZAP_QUORUM = 2;
  function zapTotalUncertain({ answered, truncated }) {
    return !!truncated || (answered || 0) < ZAP_QUORUM;
  }
  function zapTotalMark({ count, loading, answered, truncated }) {
    if (!count || loading) return '';
    return zapTotalUncertain({ answered, truncated }) ? '+' : '';
  }
  // A provider-signed receipt is counted only after its signed request and invoice agree.
  function invoiceDetails(raw) {
    if (typeof raw !== 'string' || raw.length > 20000 || (raw !== raw.toLowerCase() && raw !== raw.toUpperCase())) return null;
    const inv = raw.toLowerCase(), sep = inv.lastIndexOf('1');
    const match = /^lnbc(\d+)([munp]?)$/.exec(inv.slice(0, sep));
    if (!match) return null;
    const factors = { '':100000000000n, m:100000000n, u:100000n, n:100n, p:1n };
    let amount = BigInt(match[1]) * factors[match[2]];
    if (match[2] === 'p') { if (amount % 10n) return null; amount /= 10n; }
    if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
    const words = [...inv.slice(sep+1)].map(c => alphabet.indexOf(c));
    if (words.some(w => w < 0) || words.length < 117) return null;
    let check = 1;
    const step = v => { const top=check>>>25; check=((check&0x1ffffff)<<5)^v; [0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3].forEach((g,i)=>{if((top>>>i)&1)check^=g;}); };
    const prefix=inv.slice(0,sep);
    for(const c of prefix)step(c.charCodeAt(0)>>>5); step(0);
    for(const c of prefix)step(c.charCodeAt(0)&31); for(const w of words)step(w);
    if(check!==1)return null;
    // Tag 1 is the payment hash. A description is either committed to as a hash (tag 23, what
    // NIP-57 asks a zap invoice for) or written out in full (tag 13, which some providers
    // use whenever the zap carries a comment). Both are read; ZapTotals decides what each is worth.
    const hashes={}; let plain=null; const end=words.length-110;
    for(let i=7;i<end;) {
      if(i+3>end)return null;
      const type=words[i], length=words[i+1]*32+words[i+2]; i+=3;
      if(i+length>end)return null;
      if(type===13) {
        if(plain!==null)return null;
        let bits=0,value=0; const bytes=[];
        for(const w of words.slice(i,i+length)){value=(value<<5)|w;bits+=5;if(bits>=8){bits-=8;bytes.push((value>>>bits)&255);value&=(1<<bits)-1;}}
        if(value!==0)return null;
        try { plain=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(bytes)); } catch (_) { return null; }
      }
      if(type===1 || type===23) {
        if(length!==52 || hashes[type])return null;
        let bits=0,value=0; const bytes=[];
        for(const w of words.slice(i,i+length)){value=(value<<5)|w;bits+=5;if(bits>=8){bits-=8;bytes.push((value>>>bits)&255);}}
        if((value & ((1<<bits)-1))!==0)return null;
        hashes[type]=bytes.map(b=>b.toString(16).padStart(2,'0')).join('');
      }
      i+=length;
    }
    return hashes[1] && (hashes[23] || plain!==null) ? {msats:Number(amount), paymentHash:hashes[1], descriptionHash:hashes[23] || null, description:plain} : null;
  }
  class ZapTotals {
    constructor() { this.payments=new Set(); this.msats=0; this.count=0; this.authors=new Map(); }
    async accept(receipt, {address, recipient, provider, verify, digest}) {
      try {
        const one=(event,key)=>{const tags=event.tags.filter(t=>Array.isArray(t)&&t[0]===key);return tags.length===1?tags[0][1]:null;};
        const matchesAddress=(event)=>{
          const tags=event.tags.filter(t=>Array.isArray(t)&&t[0]==='a').map(t=>t[1]);
          if(!address.startsWith('36787:'))return tags.length===1 && tags[0]===address;
          const trackTags=tags.filter(v=>typeof v==='string' && v.startsWith('36787:'));
          const releaseTags=tags.filter(v=>typeof v==='string' && /^34139:[a-f0-9]{64}:.+$/.test(v));
          return trackTags.length===1 && trackTags[0]===address && releaseTags.length<=1 && tags.length===trackTags.length+releaseTags.length;
        };
        const releaseOf=(event)=>event.tags.filter(t=>Array.isArray(t)&&t[0]==='a'&&typeof t[1]==='string'&&/^34139:[a-f0-9]{64}:.+$/.test(t[1])).map(t=>t[1])[0]||null;
        if(receipt.kind!==9735 || receipt.pubkey!==provider || !verify(receipt))return false;
        if(!matchesAddress(receipt) || one(receipt,'p')!==recipient)return false;
        const description=one(receipt,'description'), request=JSON.parse(description);
        if(request.kind!==9734 || !verify(request) || !matchesAddress(request) || one(request,'p')!==recipient)return false;
        if(address.startsWith('36787:')){const recRel=releaseOf(receipt);if(recRel && recRel!==releaseOf(request))return false;}
        const invoice=invoiceDetails(one(receipt,'bolt11'));
        if(!invoice || this.payments.has(invoice.paymentHash))return false;
        const requested=one(request,'amount');
        if(requested!=null && (!/^\d+$/.test(requested) || BigInt(requested)!==BigInt(invoice.msats)))return false;
        // A hash must be the request's. An invoice that carries the description in full instead
        // (Alby does when a zap has a comment) cannot be tied to the request, and it is counted
        // anyway, as Zap.stream counts it: the receipt is the provider's own signature, and
        // NIP-57 asks a client to check the provider, the amount and the request, not the hash.
        if(invoice.descriptionHash && await digest(description)!==invoice.descriptionHash)return false;
        if(this.payments.has(invoice.paymentHash) || !Number.isSafeInteger(this.msats+invoice.msats))return false;
        this.payments.add(invoice.paymentHash);this.msats+=invoice.msats;this.count++;
        this.authors.set(request.pubkey,(this.authors.get(request.pubkey) || 0)+invoice.msats);return true;
      } catch (_) { return false; }
    }
  }
  function mergeBookmarks(local,remote) {
    return [...new Map([...remote,...local].map(bookmark).filter(Boolean).map(item=>[item.key,item])).values()];
  }
  function encodeBookmarks(items) {
    const clean=mergeBookmarks(items,[]);
    const result=JSON.stringify({version:1,streams:clean});
    if(clean.length>200 || result.length>40000)throw new Error('Too many stream bookmarks');
    return result;
  }
  function decodeBookmarks(text) {
    if(typeof text!=='string' || text.length>40000)throw new Error('Invalid stream backup');
    const data=JSON.parse(text);
    if(data.version!==1 || !Array.isArray(data.streams) || data.streams.length>200)throw new Error('Invalid stream backup');
    if(data.streams.some(item=>!bookmark(item)))throw new Error('Invalid stream bookmark');
    return mergeBookmarks(data.streams,[]);
  }
  // ONE STREAM'S ZAPS, read the same way wherever its chat is shown: the panel's player and
  // the watch tab. The provider's lightning address first, then the receipts, kind 9735, live
  // from now and back through the history, then a second scan of more relays once the first
  // has answered. Every receipt `session.totals` accepts becomes a row in `session.rows`,
  // which the chat draws beside the messages, and its sender counts toward the top zappers.
  // `onState` is told how far it has got (for the panel's total), `onReceipts` that rows came
  // in, at most every 100ms. A failure to find the provider throws, for the caller to retry.
  // `streams` is this module, replaceable in a test.
  const ZAP_EXTRA_DEADLINE=30000, ZAP_EXTRA_BATCH=5;
  const STREAM_RELAYS=['wss://relay.damus.io','wss://relay.primal.net','wss://relay.ditto.pub'];
  function zapSources(item,relays=STREAM_RELAYS){
    // Receipt archives are separate from the small live-discovery relay set.
    const indexers=(typeof globalThis!=='undefined' && globalThis.SidecarRelayPolicy && globalThis.SidecarRelayPolicy.INDEXER_RELAYS) || ['wss://purplepag.es'];
    return [...new Set([...item.relays || [],...relays,...indexers,'wss://nostr.wine','wss://relay.snort.social'])];
  }
  function zapSession(){ return {totals:new ZapTotals(),provider:null,rows:new Map()}; }
  async function watchZaps({item,session,pool,signal,sources=zapSources(item),verify,request=fetch,current=()=>!signal.aborted,onState=()=>{},onReceipts=()=>{},
    schedule=(fn,ms)=>{const id=setTimeout(fn,ms);signal.addEventListener('abort',()=>clearTimeout(id),{once:true});},
    digest=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,'0')).join(''),
    streams=api}) {
    const S=streams;
    const state={loading:true,extending:!session.extended,partial:true,answered:0,truncated:false};
    let receiptPaintTimer=null, receiptAnimate=false;
    const hints=new Map();
    signal.addEventListener('abort',()=>clearTimeout(receiptPaintTimer),{once:true});
    const paint=(animate=false)=>{ if(current())onState(state,animate); };
    const scheduleReceiptPaint=animate=>{
      receiptAnimate ||= animate;
      if(receiptPaintTimer!==null)return;
      receiptPaintTimer=setTimeout(()=>{
        receiptPaintTimer=null;if(!current())return;
        onReceipts(state,receiptAnimate);receiptAnimate=false;
      },100);
    };
    paint();
    try {
      const meta=await S.zapProvider(pool,sources,item.host,signal,request);
      if(!current())return;
      if(session.provider && session.provider!==meta.nostrPubkey){session.totals=new S.ZapTotals();session.rows=new Map();}
      session.provider=meta.nostrPubkey;
      const started=Math.floor(Date.now()/1000);
      const accept=async(receipt,animate=false)=>{
        if(!current())return;
        const accepted=await session.totals.accept(receipt,{address:item.key,recipient:item.host,provider:meta.nostrPubkey,verify,digest});
        if(accepted){
          const request=JSON.parse(receipt.tags.find(t=>t[0]==='description')[1]);
          const invoice=S.invoiceDetails(receipt.tags.find(t=>t[0]==='bolt11')[1]);
          for(const url of S.relayHints(request))hints.set(url,(hints.get(url)||0)+1);
          const reqTs=(request.tags||[]).find(tag=>tag[0]==='timestamp' && /^\d+$/.test(String(tag[1]||'')));
          const rowTags=reqTs && !receipt.tags.some(tag=>tag[0]==='timestamp') ? [...receipt.tags, reqTs] : receipt.tags;
          session.rows.set(receipt.id,{id:receipt.id,kind:9735,pubkey:request.pubkey,content:request.content || '',created_at:receipt.created_at,tags:rowTags,sats:invoice.msats/1000});
          if(session.rows.size>1000){const oldest=[...session.rows.values()].sort((a,b)=>a.created_at-b.created_at || a.id.localeCompare(b.id))[0];session.rows.delete(oldest.id);}
          if(current())scheduleReceiptPaint(animate);
        }
      };
      const filter={kinds:[9735],'#a':[item.key],'#p':[item.host]};
      const query=(relay,request)=>S.relayPage(pool,relay,request,signal);
      const subscribe=()=>pool.subscribeMany(sources,{...filter,since:started},{abort:signal,onevent:receipt=>{accept(receipt,!state.loading&&receipt.created_at>=started).catch(()=>{});}});
      let live=subscribe();
      let watermark=started;
      const recover=async()=>{
        const before=Math.floor(Date.now()/1000);
        const result=await S.zapHistory({sources,query,accept,filter:state.partial?filter:{...filter,since:Math.max(0,watermark-2)},signal});
        if(!current())return;
        state.loading=false;state.partial=!result.complete;state.answered=result.answered;state.truncated=!!result.truncated;if(!state.partial)watermark=before;paint();
        schedule(()=>{if(!current())return;live.close();live=subscribe();recover().catch(()=>{});},60000);
      };
      // The second scan reads more relays once the first has answered, so the player is never kept
      // waiting on it. It pulses the total until it is done or its deadline passes.
      const extend=async()=>{
        if(!current())return;
        const more=session.extended ? [] : S.extraZapRelays({known:sources,hints});
        if(!more.length){state.extending=false;paint();return;}
        const stop=new AbortController(),abort=()=>stop.abort();
        signal.addEventListener('abort',abort,{once:true});
        const cap=setTimeout(abort,ZAP_EXTRA_DEADLINE);
        try {
          for(let i=0;i<more.length && !stop.signal.aborted;i+=ZAP_EXTRA_BATCH) {
            const result=await S.zapHistory({sources:more.slice(i,i+ZAP_EXTRA_BATCH),query:(relay,request)=>S.relayPage(pool,relay,request,stop.signal),accept,filter,signal:stop.signal});
            if(!current())return;
            state.answered+=result.answered;state.truncated=state.truncated || !!result.truncated;paint();
          }
          if(!stop.signal.aborted)session.extended=true;
        } finally {
          clearTimeout(cap);signal.removeEventListener('abort',abort);
          if(current()){state.extending=false;paint();}
        }
      };
      await recover();
      await extend();
    } catch (error) {
      state.loading=false;state.extending=false;state.partial=true;paint();
      throw error;
    }
  }
  function topZappers(totals,limit=10) {
    return [...(totals?.authors || [])].map(([pubkey,msats])=>({pubkey,sats:msats/1000}))
      .sort((a,b)=>b.sats-a.sats || a.pubkey.localeCompare(b.pubkey)).slice(0,limit);
  }
  function runtime(starts,now=Date.now()/1000) {
    if(!Number.isSafeInteger(starts) || starts<=0 || starts>now)return null;
    const minutes=Math.floor((now-starts)/60);
    return {days:Math.floor(minutes/1440),hours:Math.floor(minutes/60)%24,minutes:minutes%60};
  }
  // A stream that is there to try the setup, not to be watched, so the list can fold it away.
  // Two signs. The word "test" in the title (a whole word, so "contest" and "latest" pass).
  // And, for an ended stream, nothing at all to open: no recording, no picture, no description.
  // That is what a setup check leaves behind, and a past stream with nothing to replay or look
  // at is not worth a row. A live or planned stream with no picture is ordinary, so the second
  // sign never applies to those.
  function looksLikeTest(item) {
    if (!item) return false;
    if (/\btest(?:s|ing|er)?\b/i.test(item.title || '')) return true;
    return item.status === 'ended' && !item.recording && !item.image && !item.thumb && !item.summary;
  }
  // What the directory keeps behind its More button rather than in the list. In Replays (the
  // 'past' view) every row in the list has a replay, so a stream that ended without one joins
  // them there, behind the "Ended without a replay" row that stands in for More in that view.
  const behindMore = (item, view) => !!item && (item.title === 'Untitled livestream' || looksLikeTest(item) || (view === 'past' && !item.recording));
  // THE DIRECTORY'S FILTER AND SEARCH. `type` keeps every stream ('all'), only video ('video')
  // or only audio rooms ('rooms'); `isRoom` says which an item is, since a saved bookmark does not
  // carry the mark itself. `query` keeps the items whose title, summary, categories or host's
  // name hold every word of it, in any case; `hostName` gives the name when it is known.
  function filterItems(items, { type = 'all', query = '', isRoom = item => !!item?.room, hostName = () => '' } = {}) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    return (Array.isArray(items) ? items : []).filter(item => {
      if (!item) return false;
      if (type === 'rooms' && !isRoom(item)) return false;
      if (type === 'video' && isRoom(item)) return false;
      if (!words.length) return true;
      const text = [item.title, item.summary, ...(Array.isArray(item.categories) ? item.categories : []), hostName(item)]
        .filter(v => typeof v === 'string').join('\n').toLowerCase();
      return words.every(word => text.includes(word));
    });
  }
  // MOVING A VIDEO BETWEEN THE PANEL AND THE WATCH TAB WITHOUT A GAP. A playing video cannot be
  // passed from one page to another, so the second page has to load it again. The first plays on
  // while it does: handOver keeps it going, and takeOver loads the other in silence, catches it
  // up, and only then has the first stop, taking over its place and its volume. The two talk on a
  // BroadcastChannel, under the id of the hand-over. If the other never comes, the first stops
  // after HANDOFF_MS; if the first is gone, the other plays on its own.
  const HANDOFF_MS = 8000;
  const HANDOFF_CHANNEL = 'sidecar-video-handoff';
  // `date` is the clock time of the frame showing, for the live streams that carry one.
  const videoState = (video, date) => ({ position: video.currentTime, date: Number(date && date()) || 0, muted: video.muted, volume: video.volume });
  // Resolves when the video has been taken over, or has waited long enough. `release` stops this
  // player; it runs before the other is told to be heard, so the two never sound together.
  function handOver({ id, video, date, release, ms = HANDOFF_MS }) {
    return new Promise((resolve) => {
      if (typeof BroadcastChannel !== 'function') { release(); resolve(false); return; }
      const channel = new BroadcastChannel(HANDOFF_CHANNEL);
      const done = (taken) => { clearTimeout(timer); channel.close(); resolve(taken); };
      const timer = setTimeout(() => { release(); done(false); }, ms);
      channel.addEventListener('message', (e) => {
        if (!e.data || e.data.id !== id) return;
        if (e.data.type === 'where') channel.postMessage({ type: 'state', id, ...videoState(video, date) });
        if (e.data.type !== 'ready') return;
        const state = videoState(video, date);
        release();
        channel.postMessage({ type: 'state', id, ...state });
        done(true);
      });
    });
  }
  const quieted = new WeakMap(); // video -> the sound to give back, and to which hand-over
  // Called once the video has been given its source. `alive` turns false when something else plays.
  async function takeOver({ id, video, live, position = 0, date, alive, ms = HANDOFF_MS }) {
    const before = quieted.get(video);
    const mine = { sound: before ? before.sound : { muted: video.muted, volume: video.volume } };
    quieted.set(video, mine);
    video.muted = true;
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(HANDOFF_CHANNEL) : null;
    const ask = (type) => new Promise((resolve) => {
      if (!channel) { resolve(null); return; }
      const done = (value) => { clearTimeout(timer); channel.removeEventListener('message', hear); resolve(value); };
      const hear = (e) => { if (e.data && e.data.type === 'state' && e.data.id === id) done(e.data); };
      const timer = setTimeout(() => done(null), 400);
      channel.addEventListener('message', hear);
      channel.postMessage({ type, id });
    });
    const end = Date.now() + ms;
    const until = async (test) => {
      while (alive() && !video.error && !test()) {
        if (Date.now() > end) return false;
        await new Promise((r) => setTimeout(r, 40));
      }
      return alive() && !video.error;
    };
    const loaded = (at) => { for (let i = 0; i < video.buffered.length; i++) if (at >= video.buffered.start(i) && at < video.buffered.end(i) - 0.3) return true; return false; };
    const seek = (at) => { try { video.currentTime = at; } catch (_) { /* not seekable: it plays from where it is */ } };
    let sound = mine.sound;
    try {
      if (!(await until(() => video.readyState >= 1))) return;
      if (!live) {
        const at = await ask('where');
        const place = at ? at.position : position;
        if (alive() && place > 1) seek(place);
      }
      await until(() => !video.paused && !video.seeking && video.readyState >= 3);
      if (!alive()) return;
      const last = await ask('ready');
      if (!last || !alive()) return;
      sound = last;
      // The loading took a moment: catch up with where the other stopped, if that part is here.
      // A live stream lines up by the clock times it carries, and otherwise stays at its own edge.
      const own = live ? Number(date && date()) || 0 : 0;
      const target = !live ? last.position : last.date && own ? video.currentTime + (last.date - own) / 1000 : NaN;
      if (Math.abs(target - video.currentTime) > 0.2 && loaded(target)) seek(target);
    } finally {
      if (channel) channel.close();
      if (quieted.get(video) === mine) { quieted.delete(video); video.volume = sound.volume; video.muted = sound.muted; }
    }
  }
  const api = { handOver, takeOver, filterItems, looksLikeTest, behindMore, parseStreamAddress, streamAddress, advancingPlaylist, mergeBookmarks, encodeBookmarks, decodeBookmarks, topZappers, runtime, cocktailName, httpsUrl, parse, bookmark, zapProvider, relayPage, profileBatch, zapHistory, zapTotalMark, zapTotalUncertain, ZAP_QUORUM, zapRelayUrl, relayHints, extraZapRelays, ZAP_ARCHIVE_RELAYS, Directory, invoiceDetails, ZapTotals, watchZaps, zapSession, zapSources, STREAM_RELAYS, ZAP_EXTRA_DEADLINE, ZAP_EXTRA_BATCH };
  if (typeof module !== 'undefined') module.exports = api;
  root.SidecarStreams = api;
})(globalThis);
