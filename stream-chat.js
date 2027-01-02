/* NIP-53 stream chat (kind 1311) & NIP-22 music comments (kind 1111). The player owns visibility; the panel owns identity and signing. */
(function (root) {
  'use strict';
  // A pool of relay connections that all close when the pool does (ws-guard.js).
  function relayPool() {
    const guard = globalThis.SidecarWsGuard;
    const pool = new NostrTools.SimplePool({
      websocketImplementation: guard?.impl(),
      allowConnectingToRelay: (url) => (typeof globalThis.SidecarAllowRelay === 'function' ? globalThis.SidecarAllowRelay(url) : true),
    });
    return guard ? guard.tend(pool) : pool;
  }
  const isMusicAddress = value => /^(?:36787|34139):[a-f0-9]{64}:.+$/.test(value || '');
  const addressOK = value => /^30311:[a-f0-9]{64}:.*$/.test(value || '') || isMusicAddress(value);
  // A relay hint is kept only when it is a plain wss:// URL: it goes into a signed event.
  const hintOK = value => typeof value === 'string' && /^wss:\/\/[^\s"'<>\\]{1,200}$/i.test(value);
  function template(address, content, reply, decode=root.NostrTools?.nip19.decode, relay='', opts) {
    if (!addressOK(address) || typeof content !== 'string' || !content.trim() || content.length > 4000) throw new Error('Invalid chat message');
    const hint = hintOK(relay) ? relay : '';
    if (isMusicAddress(address)) {
      const match = /^(36787|34139):([a-f0-9]{64}):([\s\S]+)$/.exec(address);
      const rootKind = match[1], rootPubkey = match[2];
      const hasReply = !!(reply && /^[a-f0-9]{64}$/.test(reply.id) && /^[a-f0-9]{64}$/.test(reply.pubkey));
      const tags = [
        hint ? ['A', address, hint] : ['A', address],
        ['K', rootKind],
        hint ? ['P', rootPubkey, hint] : ['P', rootPubkey],
      ];
      if (hasReply) {
        tags.push(hint ? ['e', reply.id, hint] : ['e', reply.id], ['k', '1111'], hint ? ['p', reply.pubkey, hint] : ['p', reply.pubkey]);
      } else {
        tags.push(hint ? ['a', address, hint] : ['a', address], ['k', rootKind], hint ? ['p', rootPubkey, hint] : ['p', rootPubkey]);
      }
      if (opts && Number.isSafeInteger(opts.timestamp) && opts.timestamp >= 0 && opts.timestamp <= 86400) {
        tags.push(['timestamp', String(opts.timestamp)]);
      }
      if (decode) for (const part of contentParts(content, decode)) if (part.pubkey && !tags.some(tag => tag[0] === 'p' && tag[1] === part.pubkey)) tags.push(['p', part.pubkey]);
      return { kind: 1111, created_at: Math.floor(Date.now() / 1000), content: content.trim(), tags };
    }
    const tags = [hint ? ['a', address, hint] : ['a', address]];
    if (reply && /^[a-f0-9]{64}$/.test(reply.id) && /^[a-f0-9]{64}$/.test(reply.pubkey)) tags.push(hint ? ['e', reply.id, hint] : ['e', reply.id], ['p', reply.pubkey]);
    if(decode)for(const part of contentParts(content,decode))if(part.pubkey && !tags.some(tag=>tag[0]==='p' && tag[1]===part.pubkey))tags.push(['p',part.pubkey]);
    return {kind:1311, created_at:Math.floor(Date.now()/1000), content:content.trim(), tags};
  }
  class Messages {
    constructor(address) { this.address=address;this.isMusic=isMusicAddress(address);this.events=new Map(); }
    accept(event, verify) {
      const expectedKind = this.isMusic ? 1111 : 1311;
      const matchesScope = this.isMusic
        ? (event?.tags?.some(t => Array.isArray(t) && (t[0] === 'A' || t[0] === 'a') && t[1] === this.address) && !event.tags.some(t => Array.isArray(t) && t[0] === 'h'))
        : event?.tags?.some(t => Array.isArray(t) && t[0] === 'a' && t[1] === this.address);
      if (event?.kind!==expectedKind || !Array.isArray(event.tags) || !matchesScope || typeof event.content!=='string' || event.content.length>4000 || !Number.isSafeInteger(event.created_at) || event.created_at<0 || event.created_at>Date.now()/1000+60 || this.events.has(event.id) || !verify(event)) return false;
      this.events.set(event.id,event);
      if(this.events.size>1000)this.events.delete(this.rows()[0].id);
      return true;
    }
    rows() { return [...this.events.values()].sort((a,b)=>a.created_at-b.created_at || a.id.localeCompare(b.id)); }
  }
  // NIP-25: a relay hint and the author on the e tag, the hint on the p.
  function reactionTemplate(target,content,relay=''){
    if((target?.kind!==1311 && target?.kind!==1111) || !/^[a-f0-9]{64}$/.test(target.id) || !/^[a-f0-9]{64}$/.test(target.pubkey) || typeof content!=='string' || !content.trim() || content.length>64)throw new Error('Invalid reaction');
    const hint=hintOK(relay)?relay:'';
    return {kind:7,created_at:Math.floor(Date.now()/1000),content:content.trim(),tags:[['e',target.id,hint,target.pubkey],hint?['p',target.pubkey,hint]:['p',target.pubkey],['k',String(target.kind)]]};
  }
  class Reactions {
    constructor(){this.events=new Map();}
    accept(event,messages,verify){
      if(event?.kind!==7 || !Array.isArray(event.tags) || event.tags.some(t=>!Array.isArray(t)) || typeof event.content!=='string' || event.content.length>64 || !Number.isSafeInteger(event.created_at) || event.created_at<0 || event.created_at>Date.now()/1000+60 || this.events.has(event.id) || this.events.size>=10000)return false;
      const target=messages.get(event.tags.filter(t=>t[0]==='e').at(-1)?.[1]);
      const recipient=event.tags.filter(t=>t[0]==='p').at(-1)?.[1];
      if(!target || (recipient && recipient!==target.pubkey) || !verify(event))return false;
      this.events.set(event.id,event);return true;
    }
    groups(id,pubkey,muted=()=>false){
      const groups=new Map();
      for(const event of this.events.values()){
        if(event.tags.filter(t=>t[0]==='e').at(-1)?.[1]!==id || muted(event))continue;
        const content=event.content.trim(),key=content==='+' || !content?'❤️':content;
        // Count a person's repeated copies of the same reaction once.
        const group=groups.get(key) || {content:key,authors:new Set(),mine:false};
        group.authors.add(event.pubkey);group.mine ||= event.pubkey===pubkey;groups.set(key,group);
      }
      return [...groups.values()].map(g=>({content:g.content,count:g.authors.size,mine:g.mine})).sort((a,b)=>b.count-a.count || a.content.localeCompare(b.content));
    }
  }
  // Unlike querySync, preserve the distinction between an empty EOSE and failure.
  async function readPage(pool, sources, filter, signal, timeout=6500) {
    const core=root.SidecarStreams || (typeof require==='function'?require('./stream-core'):null);
    const results=await Promise.all(sources.map(relay=>core.relayPage(pool,relay,filter,signal,timeout)));
    return {events:[...new Map(results.flatMap(r=>r.events).map(e=>[e.id,e])).values()],complete:results.every(r=>r.complete),answered:results.filter(r=>r.complete).length};
  }
  // Tokenize without interpreting user content as markup.
  function contentParts(content, decode) {
    const parts=[];let last=0;
    const pattern=/https?:\/\/[^\s<>]+|(?:nostr:)?(?:npub|nprofile|note|nevent|naddr)1[02-9ac-hj-np-z]+|(?<![\p{L}\p{N}_])#[\p{L}\p{N}_]+/gu;
    for(const match of content.matchAll(pattern)){
      if(match.index>last)parts.push({text:content.slice(last,match.index)});
      let text=match[0],part={text};
      if(/^https?:/.test(text)){
        const clean=text.replace(/[.,!?;:)]+$/,'');
        try{const url=new URL(clean),path=url.pathname==='/'?'':url.pathname;part={text:url.host+(path.length>36?path.slice(0,36)+'…':path+(url.search?'…':'')),href:clean};}catch(_){}
        parts.push(part);if(clean.length<text.length)parts.push({text:text.slice(clean.length)});
      }else if(text.startsWith('#'))parts.push({text,hashtag:text.slice(1)});
      else {
        const entity=text.replace(/^nostr:/,'');
        try{const d=decode(entity);part={text,entity,type:d.type,pubkey:d.type==='npub'?d.data:d.type==='nprofile'?d.data.pubkey:null};}catch(_){}
        parts.push(part);
      }
      last=match.index+text.length;
    }
    if(last<content.length)parts.push({text:content.slice(last)});
    return parts;
  }
  // A link the chat draws as a picture: https only, a picture's file ending, or one of the hosts
  // that serve nothing else and leave the ending off (a GIF from a nostr.build picker).
  function imageHref(href){
    try{
      const url=new URL(href);if(url.protocol!=='https:')return false;
      return /\.(?:jpe?g|png|gif|webp|avif)$/i.test(url.pathname) || /^(?:i|image|gifs)\.nostr\.build$/i.test(url.hostname);
    }catch(_){return false;}
  }
  function recentRows(messages,zaps,limit=50) {
    return [...new Map([...messages,...zaps].map(e=>[e.id,e])).values()]
      .sort((a,b)=>b.created_at-a.created_at || b.id.localeCompare(a.id)).slice(0,limit);
  }
  // Never let contenteditable import clipboard HTML or image/file nodes.
  function pastePlainText(event,insert) {
    event.preventDefault();event.stopPropagation();
    const text=event.clipboardData?.getData('text/plain') || '';
    if(text)insert(text);
  }
  function commentZapContext(event,nameFor=key=>SidecarStreams.cocktailName(key)){
    const context=document.createElement('div');context.className='stream-comment-zap-context';
    const label=document.createElement('strong');label.textContent=SidecarI18n.t('Zap comment');
    const excerpt=document.createElement('blockquote');excerpt.textContent=contentParts(event.content,NostrTools.nip19.decode).map(part=>part.pubkey?'@'+nameFor(part.pubkey):part.entity?(part.type==='naddr'?SidecarI18n.t('Linked event'):SidecarI18n.t('Linked note')):part.text).join('');excerpt.dir='auto';excerpt.title=event.content;
    context.append(label,excerpt);return context;
  }
  // `opts` places the chat somewhere other than the panel: `toggleSlot` takes its button,
  // `host` its pane, and `inline` leaves the pane in the page's flow instead of sizing it
  // over the panel. Zap, mute and a person's profile are offered only where the bridge
  // provides them, so a page without the panel's sheets shows no button that does nothing.
  // The player's bolt (#stream-zap), for a page that has no player to copy it from.
  const BOLT='<svg viewBox="0 0 55 94" fill="currentColor" aria-hidden="true"><path d="M35.563 0V40.406H54.969L21.016 93.75V51.719H0L35.563 0Z"/></svg>';
  function mount(directory, getItem, allowed, onOpen, getZaps=()=>[], getTopZappers=()=>[], opts={}) {
    const {t}=SidecarI18n;
    const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n;};
    const toggle=el('button','icon-btn');toggle.type='button';toggle.id='stream-chat-toggle';
    toggle.setAttribute('aria-label',t('Stream chat'));toggle.title=t('Stream chat');
    toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls','stream-chat-panel');
    toggle.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5z"/></svg>';
    (opts.toggleSlot || document.getElementById('stream-info')).append(toggle);
    const pane=el('section','stream-chat');pane.id='stream-chat-panel';pane.setAttribute('aria-label',t('Stream chat'));pane.hidden=true;
    const older=el('button','ghost',t('Older messages')),log=el('div','stream-chat-log'),newer=el('button','ghost',t('New messages'));
    const leaders=el('div','stream-top-zappers');leaders.setAttribute('aria-label',t('Top zappers'));leaders.setAttribute('role','region');leaders.tabIndex=0;leaders.hidden=true;
    newer.hidden=true;log.setAttribute('aria-label',t('Stream chat'));
    const form=el('form','stream-chat-form'),identity=el('div','stream-chat-identity'),replyLabel=el('div','stream-chat-reply'),send=el('button','primary');
    let input=el('textarea'),mentionEditor=null,emoji=null;
    const identityRow=el('div','stream-chat-identity-row'),hideChat=el('button','icon-btn stream-chat-hide');
    const stampToggle=el('button','stream-chat-stamp-toggle');
    stampToggle.type='button';stampToggle.hidden=true;stampToggle.setAttribute('aria-pressed','false');
    let stampArmed=false;
    function updateStampToggle(){
      const music=isMusicAddress(getItem()?.key);
      stampToggle.hidden=!music || !account || !allowed();
      if(stampToggle.hidden)return;
      const audio=document.getElementById('stream-audio');
      const sec=Math.max(0,Math.floor(audio?.currentTime || 0));
      const label=root.SidecarMusic?.formatDuration(sec) || '0:00';
      stampToggle.textContent=t('@ {{time}}',{time:label});
      stampToggle.setAttribute('aria-pressed',String(stampArmed));
      stampToggle.title=stampArmed?t('Remove track timestamp'):t('Tag current time ({{time}})',{time:label});
      stampToggle.setAttribute('aria-label',stampToggle.title);
    }
    stampToggle.onclick=()=>{stampArmed=!stampArmed;updateStampToggle();input.focus();};
    document.getElementById('stream-audio')?.addEventListener('timeupdate',()=>{if(!pane.hidden && !stampToggle.hidden)updateStampToggle();});
    const currentStamp=()=>{
      if(!stampArmed || !isMusicAddress(model?.address))return undefined;
      const audio=document.getElementById('stream-audio');
      return {timestamp:Math.max(0,Math.floor(audio?.currentTime || 0))};
    };
    hideChat.type='button';hideChat.title=t('Hide chat');hideChat.setAttribute('aria-label',t('Hide chat'));hideChat.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 15 12 9 18 15"/></svg>';hideChat.onclick=()=>{show(false);toggle.focus();};identityRow.append(identity,stampToggle,hideChat);
    const draftText=()=>mentionEditor?mentionEditor.getText():input.value;
    const clearDraft=()=>{if(mentionEditor)mentionEditor.setText('');else input.value='';};
    send.setAttribute('aria-label',t('Send'));send.title=t('Send');send.innerHTML='<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7M12 5v14"/></svg>';
    input.maxLength=4000;input.rows=2;input.placeholder=t('Write a message');input.setAttribute('aria-label',t('Write a message'));input.required=true;
    const replyText=el('span'),cancelReply=el('button','icon-btn');
    cancelReply.type='button';cancelReply.setAttribute('aria-label',t('Cancel reply'));cancelReply.title=t('Cancel reply');
    cancelReply.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
    replyLabel.append(replyText,cancelReply);replyLabel.hidden=true;send.type='submit';form.append(identityRow,replyLabel,input,send);pane.append(leaders,log,newer,form);(opts.host || document.body).append(pane);
    let pool=null,sub=null,model=null,run=0,reply=null,account=null,busy=false,historyBusy=false,profiles=new Map(),abort=null,retryTimer=null,paintTimer=null;
    let retryAttempt=0,visibleLimit=50,profileRetry=null,noticeTimer=null,reactions=new Reactions(),reactionPicker=null,reactionTimer=null;
    // The spam check (bridge().judge): messages it folded, messages asked about already, and
    // folded ones opened with Show message. A fold stays in place, so the conversation keeps
    // its order, and opens on a tap: demoted, never hidden.
    const spamIds=new Set(),judgedIds=new Set(),revealedIds=new Set();let muteArmed=null;
    // People muted from here, by the account that muted them: their messages go at the second
    // tap, while the mute list is still being signed and sent, and come back if that fails.
    const mutingNow=new Map();
    const mutedHere=e=>!!account && mutingNow.get(e.pubkey)===account;
    function disarmMute(){if(!muteArmed)return;clearTimeout(muteArmed.timer);log.querySelector('#stream-chat-'+muteArmed.id)?.classList.remove('mute-armed');muteArmed=null;}
    const reactionTargets=new Set(),reactionSubs=[],reactionPending=new Set();
    // Every note the chat has to give (history, sending, reacting, muting) goes at the end of
    // the message list, after the last message, never in a strip under the message box: shown
    // there a note was easy to miss, and it grew the form, so the box and Send jumped up and
    // back down when the note went. Re-placed by paint(), which rebuilds the list.
    const historyNote=el('p','stream-chat-status stream-chat-history');historyNote.setAttribute('role','status');historyNote.setAttribute('aria-live','polite');
    function placeHistoryNote(){if(log.lastChild!==historyNote)log.append(historyNote);}
    function setNotice(text,duration=0){
      clearTimeout(noticeTimer);noticeTimer=null;
      const atBottom=log.scrollHeight-log.scrollTop-log.clientHeight<40;
      historyNote.textContent=text;placeHistoryNote();
      if(text && duration)noticeTimer=setTimeout(()=>{noticeTimer=null;historyNote.textContent='';},duration);
      if(text && atBottom)log.scrollTop=log.scrollHeight;
    }
    // A history note waits while a note about something you did is up. `stay` for "Looking
    // for messages…", which stays until the first page answers it.
    function historyNotice(text,{stay=false}={}){if(!busy && !noticeTimer)setNotice(text,text && !stay?7000:0);}
    function revealLatest(){newer.hidden=true;log.scrollTop=log.scrollHeight;}
    const profileAttempts=new Map();
    const sessions=new Map(),expanded=new Set(),shownImages=new Set();
    let profilePending=new Set(),profileQueue=new Set(),profileWorkers=0,profilePaintTimer=null,profileScrollTimer=null;
    const changedProfiles=new Set(),avatarNodes=new Map();let leaderSignature=null;
    const bridge=()=>root.SidecarStreamChatAccount;
    function sizeChat(){
      if(pane.hidden || opts.inline)return;
      const top=document.getElementById('stream-dock').getBoundingClientRect().bottom;
      let bottom=window.innerHeight;
      for(const id of ['relax-status','mining-status']){
        const bar=document.getElementById(id);
        if(bar && bar.getClientRects().length && !bar.classList.contains('hidden'))bottom=Math.min(bottom,bar.getBoundingClientRect().top);
      }
      pane.style.top=top+'px';pane.style.height=Math.max(0,bottom-top)+'px';
    }
    const sizeObserver=new ResizeObserver(sizeChat);
    for(const id of ['stream-dock','relax-status','mining-status']){const node=document.getElementById(id);if(node){sizeObserver.observe(node);new MutationObserver(sizeChat).observe(node,{attributes:true,attributeFilter:['class','hidden']});}}
    window.addEventListener('resize',sizeChat);
    const sources=()=>{
      const item=getItem();
      const extra=isMusicAddress(item?.key)?['wss://relay.wavlake.com']:[];
      return [...new Set([...(item?.relays || []),...extra,'wss://relay.damus.io','wss://relay.primal.net','wss://relay.ditto.pub','wss://nostr.wine','wss://relay.snort.social'])];
    };
    function stop(){run++;emoji?.close();clearTimeout(profileScrollTimer);clearTimeout(profilePaintTimer);profilePaintTimer=null;changedProfiles.clear();reactionPicker?.remove();reactionPicker=null;clearTimeout(reactionTimer);reactionTimer=null;reactionSubs.splice(0).forEach(s=>s.close());reactionTargets.clear();clearTimeout(noticeTimer);noticeTimer=null;historyNote.textContent='';disarmMute();judgedIds.clear();heldIds.clear();abort?.abort();clearTimeout(retryTimer);clearTimeout(profileRetry);clearTimeout(paintTimer);paintTimer=null;mentionEditor?.close();sub?.close();sub=null;pool?.destroy();pool=null;}
    function clearReply(){reply=null;replyLabel.hidden=true;}
    cancelReply.onclick=()=>{clearReply();input.focus();};
    function syncAccount(){
      const current=bridge()?.identity();
      if(account!==current?.pubkey){account=current?.pubkey || null;reactionPicker?.remove();reactionPicker=null;clearDraft();mentionEditor?.close();clearReply();}
      // Locked and signed out are different: the first is a password away, the second needs an
      // account. Signed out, the composer is gone and this line is the way to one: it closes the
      // chat and lands on the Accounts tab, where an account is added.
      const signedOut=!current && allowed();
      form.classList.toggle('is-signed-out',signedOut);
      if(signedOut){
        // The same borderless gold link, with the same arrow, as "Add wallet →" and the zap sheet's
        // "Connect a wallet to zap from here →": one errand, one way of saying it.
        const link=el('button','stream-chat-signup account-stat-add-link',t('Add an account to chat →'));link.type='button';
        link.onclick=()=>{show(false);bridge()?.showAccounts?.();};
        identity.replaceChildren(link);
      }else identity.textContent=current?t('Posting as {{name}}',{name:current.name}):t('Unlock to chat');
      const disabled=!account || busy || !allowed();
      input.disabled=send.disabled=disabled;
      if(mentionEditor){input.contentEditable=String(!disabled);input.setAttribute('aria-disabled',String(disabled));}
      if(emoji){emoji.addBtn.disabled=disabled;if(disabled)emoji.close();}
      updateStampToggle();
      return current;
    }
    // Zap is offered only to someone it can reach: not yourself, and only once their profile
    // is known to name a lightning address (lud16 or lud06). Unknown yet, there is no button;
    // it appears when the profile comes in (updateProfileNodes).
    const canZap=key=>{
      if(!account || key===account)return false;
      const content=profiles.get(key)?.content;
      return !!content && typeof content==='object' && [content.lud16,content.lud06].some(v=>typeof v==='string' && !!v.trim());
    };
    const displayName=key=>{const name=profiles.get(key)?.name;return (typeof name==='string' && name.trim()) || SidecarStreams.cocktailName(key);};
    function avatar(picture,slot){
      let frame=avatarNodes.get(slot);
      if(!frame){frame=el('span','stream-chat-avatar');frame.setAttribute('aria-hidden','true');avatarNodes.set(slot,frame);if(avatarNodes.size>1500)avatarNodes.delete(avatarNodes.keys().next().value);}
      const url=SidecarStreams.httpsUrl(picture) || '';
      if(frame.dataset.picture===url)return frame;
      frame.dataset.picture=url;frame.replaceChildren();
      if(url){
        const image=el('img');image.alt='';image.referrerPolicy='no-referrer';image.hidden=true;image.decoding='async';
        image.onload=()=>{image.hidden=false;};image.onerror=()=>image.remove();image.src=url;frame.append(image);
      }
      return frame;
    }
    const profileKeys=events=>events.flatMap(e=>[e.pubkey,...contentParts(e.content || '',NostrTools.nip19.decode).map(p=>p.pubkey).filter(Boolean)]);
    function seedProfiles(events){
      const keys=[...new Set([...getTopZappers().map(e=>e.pubkey),...profileKeys(events)])];
      for(const [key,p] of bridge()?.cachedProfiles?.(keys) || [])if(!profiles.has(key))receivedProfile(key,p,run);
    }
    function updateProfileNodes(){
      profilePaintTimer=null;if(pane.hidden)return;
      const atBottom=log.scrollHeight-log.scrollTop-log.clientHeight<40;
      for(const author of log.querySelectorAll('.stream-chat-author')){
        const key=author.dataset.pubkey;if(!changedProfiles.has(key))continue;
        author.querySelector('.stream-chat-name').textContent=displayName(key);author.title=displayName(key);
        author.prepend(avatar(profiles.get(key)?.picture,author.dataset.avatarSlot));
      }
      for(const link of log.querySelectorAll('a[data-pubkey]'))if(changedProfiles.has(link.dataset.pubkey))link.textContent='@'+displayName(link.dataset.pubkey);
      for(const button of leaders.children){const key=button.dataset.pubkey;if(!changedProfiles.has(key))continue;
        button.title=t('{{name}} · {{sats}} sats',{name:displayName(key),sats:SidecarI18n.fmtNum(Number(button.dataset.sats))});button.setAttribute('aria-label',button.title);button.prepend(avatar(profiles.get(key)?.picture,'leader:'+key));
      }
      // A profile that brought a lightning address, or took one away, changes a Zap button.
      const zapChanged=[...log.querySelectorAll('[data-zap-for]')].some(row=>changedProfiles.has(row.dataset.zapFor) && (row.dataset.zap==='1')!==canZap(row.dataset.zapFor));
      changedProfiles.clear();mentionEditor?.refreshSuggestions?.();if(atBottom)revealLatest();
      if(zapChanged)paint(true);
    }
    function receivedProfile(key,profile,token){
      if(token!==run || profiles.get(key)===profile)return;profiles.set(key,profile);changedProfiles.add(key);
      if(!profilePaintTimer)profilePaintTimer=setTimeout(updateProfileNodes,50);
    }
    // Pictures go to `images` instead of the text, for mediaBlock to draw under it.
    function richText(node,content,images){
      for(const part of contentParts(content,NostrTools.nip19.decode)){
        if(!part.href && !part.entity && !part.hashtag){node.append(document.createTextNode(part.text));continue;}
        if(images && part.href && imageHref(part.href)){images.push(part);continue;}
        const link=el('a',part.href?'stream-chat-link stream-chat-url':'stream-chat-link');link.target='_blank';link.rel='noopener noreferrer';
        link.href=part.href || (part.hashtag?'https://primal.net/search/'+encodeURIComponent('#'+part.hashtag):'https://njump.me/'+part.entity);
        link.textContent=part.pubkey?'@'+displayName(part.pubkey):part.entity?(part.type==='naddr'?t('Linked event'):t('Linked note')):part.text;
        if(part.hashtag && bridge()?.openHashtag){
          bridge().hashtagUrl(part.hashtag).then(url=>{link.href=url;}).catch(()=>{});
          link.onclick=e=>{if(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)return;e.preventDefault();bridge().openHashtag(part.hashtag).catch(()=>{});};
        }
        // Signed out there is no profile sheet to open, so the mention stays an ordinary link.
        if(part.pubkey){link.dataset.pubkey=part.pubkey;if(account && bridge()?.profile)link.onclick=e=>{e.preventDefault();bridge()?.profile(part.pubkey);};}
        node.append(link);
      }
    }
    // A message's pictures, under its words. From you, your follows or your network they load
    // at once; from anyone else nothing is fetched (that would tell their server you are
    // reading) until Show image is tapped, which holds for that message from then on. Tapped,
    // a picture opens in the composer's lightbox (composer-core.js), never as its raw address
    // in a tab. A picture that will not load goes back to being its link.
    function mediaBlock(images,event){
      const box=el('div','stream-chat-media');
      const linkFor=part=>{const a=el('a','stream-chat-link stream-chat-url',part.text);a.href=part.href;a.target='_blank';a.rel='noopener noreferrer';return a;};
      const picture=part=>{
        const a=el('button','stream-chat-image');a.type='button';a.setAttribute('aria-label',t('View image'));
        a.onclick=e=>{e.preventDefault();e.stopPropagation();root.SidecarCore?.openMediaLightbox?.(part.href,false);};
        const img=el('img');img.alt='';img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';
        img.onerror=()=>a.replaceWith(linkFor(part));img.src=part.href;a.append(img);return a;
      };
      const trusted=event.pubkey===account || !!bridge()?.trusted?.(event.pubkey);
      for(const part of images){
        const key=event.id+' '+part.href;
        if(trusted || shownImages.has(key)){box.append(picture(part));continue;}
        const show=el('button','stream-chat-image-hidden',t('Show image'));show.type='button';show.title=part.href;
        show.onclick=()=>{shownImages.add(key);show.replaceWith(picture(part));};
        box.append(show);
      }
      return box;
    }
    const shownRows=()=>recentRows(model?.rows() || [],getZaps(),1000).filter(e=>!bridge()?.muted(e) && !mutedHere(e));
    const visibleRows=()=>shownRows().slice(0,visibleLimit).reverse();
    // Older messages either reveals rows already loaded or asks the relays for more. Once every
    // relay has answered with less than a page, the thread's start is loaded and the button goes.
    const showOlder=()=>!model?.reachedStart || shownRows().length>visibleLimit;
    async function react(event,content,who=bridge()?.identity()?.pubkey){
      if(!allowed() || !who || bridge()?.identity()?.pubkey!==who)return;
      const key=who+':'+event.id+':'+content,token=run;
      if(reactionPending.has(key) || reactions.groups(event.id,who).some(g=>g.content===content && g.mine))return;
      reactionPending.add(key);setNotice(t('Sending reaction…'));
      try{
        const signed=await bridge().react(event,content,sources(),who);
        if(token!==run || bridge()?.identity()?.pubkey!==who)return;
        if(!reactions.accept(signed,model.events,NostrTools.verifyEvent) && !reactions.events.has(signed.id))throw new Error('Invalid reaction');
        paint();setNotice(''); // the reaction under the message says it; only a failure is a note
      }catch(_){if(token===run && bridge()?.identity()?.pubkey===who)setNotice(t('Could not send reaction. Try again.'),7000);}
      finally{reactionPending.delete(key);}
    }
    function watchReactions(){
      if(!pool)return;
      const ids=visibleRows().filter(e=>(e.kind===1311 || e.kind===1111) && !reactionTargets.has(e.id)).map(e=>e.id),token=run;
      for(let i=0;i<ids.length;i+=25){
        const batch=ids.slice(i,i+25);batch.forEach(id=>reactionTargets.add(id));
        reactionSubs.push(pool.subscribeMany(sources(),{kinds:[7],'#e':batch,limit:1000},{onevent:event=>{
          if(token!==run || !reactions.accept(event,model.events,NostrTools.verifyEvent) || reactionTimer)return;
          reactionTimer=setTimeout(()=>{reactionTimer=null;if(token===run)paint();},150);
        }}));
      }
    }
    function paintLeaders(){
      const left=leaders.scrollLeft,focused=leaders.contains(document.activeElement)?document.activeElement.dataset.pubkey:null;
      const top=getTopZappers(),signature=top.map(e=>e.pubkey+':'+e.sats).join('|');
      if(signature===leaderSignature)return;leaderSignature=signature;leaders.replaceChildren();leaders.hidden=!top.length;
      for(const entry of top){
        const name=displayName(entry.pubkey),button=el('button','stream-top-zapper');button.type='button';button.dataset.pubkey=entry.pubkey;button.dataset.sats=entry.sats;
        button.title=t('{{name}} · {{sats}} sats',{name,sats:SidecarI18n.fmtNum(entry.sats)});button.setAttribute('aria-label',button.title);
        button.onclick=()=>bridge()?.profile(entry.pubkey);button.disabled=!account || !bridge()?.profile;
        button.append(avatar(profiles.get(entry.pubkey)?.picture,'leader:'+entry.pubkey));
        button.append(el('span',null,'⚡ '+SidecarI18n.fmtNum(entry.sats,{notation:'compact',maximumFractionDigits:1})));leaders.append(button);
      }
      leaders.scrollLeft=left;
      if(focused)[...leaders.children].find(node=>node.dataset.pubkey===focused)?.focus({preventScroll:true});
    }
    // Each shown message is asked about once; a fold found later repaints in place.
    // A stranger's message waits, out of the list, until the check answers, so spam is never
    // drawn and then folded over. You and the people the panel already vouches for are not
    // held. The check fails open: no answer in four seconds, and the messages show as they are.
    const heldIds=new Set();
    function judgeVisible(){
      const ask=visibleRows().filter(e=>(e.kind===1311 || e.kind===1111) && !judgedIds.has(e.id));
      if(!ask.length || !bridge()?.judge)return;
      ask.forEach(e=>judgedIds.add(e.id));const token=run;
      const held=ask.filter(e=>e.pubkey!==account && !bridge().vouched?.(e.pubkey));held.forEach(e=>heldIds.add(e.id));
      let done=false;
      const release=ids=>{
        if(done || token!==run)return;done=true;clearTimeout(timer);
        if(Array.isArray(ids))for(const id of ids)spamIds.add(id);
        // Released at the foot of a list you were reading the end of, they show there: kept in
        // place only for someone scrolled back, as a fold found later is.
        const atBottom=log.scrollHeight-log.scrollTop-log.clientHeight<40;
        held.forEach(e=>heldIds.delete(e.id));paint(!atBottom);
      };
      const timer=held.length?setTimeout(()=>release(null),4000):null;
      Promise.resolve(bridge().judge(ask)).then(ids=>{
        if(done){if(token!==run || !Array.isArray(ids))return;let changed=false;for(const id of ids)if(!spamIds.has(id)){spamIds.add(id);changed=true;}if(changed)paint(true);return;}
        if(held.length || (Array.isArray(ids) && ids.length))release(ids);else done=true;
      }).catch(()=>release(null));
    }
    function paint(preservePosition=false){
      if(!model)return;
      const atBottom=!preservePosition && log.scrollHeight-log.scrollTop-log.clientHeight<40,top=log.scrollTop;
      const anchor=[...log.querySelectorAll('article')].find(el=>el.getBoundingClientRect().bottom>log.getBoundingClientRect().top);
      const anchorId=anchor?.id,anchorOffset=anchor?.getBoundingClientRect().top;
      seedProfiles(visibleRows());paintLeaders();
      judgeVisible();
      log.replaceChildren(...(showOlder()?[older]:[]));let day='';const clamps=[];
      for(const event of visibleRows()){
        if(heldIds.has(event.id))continue;
        const date=new Date(event.created_at*1000),stamp=date.toDateString();
        if(day!==stamp){day=stamp;log.append(el('div','stream-chat-day',SidecarI18n.fmtDate(date,{year:'numeric',month:'short',day:'numeric'})));}
        if(spamIds.has(event.id) && !revealedIds.has(event.id)){
          // Folded into a band across the whole list, ruled above and below, so it reads as a
          // message of its own and not as a note on the one above it. No name or picture.
          const row=el('div','stream-chat-spam-row'),label=el('span','',t('Likely spam')),open=el('button','stream-chat-spam-show',t('Show message'));
          row.id='stream-chat-'+event.id;open.type='button';open.onclick=()=>{revealedIds.add(event.id);paint(true);};
          row.append(label,open);log.append(row);continue;
        }
        const row=el('article','stream-chat-message'),head=el('div','stream-chat-head'),profile=profiles.get(event.pubkey);
        row.id='stream-chat-'+event.id;
        const author=el('button','stream-chat-author');author.type='button';author.dataset.pubkey=event.pubkey;author.dataset.avatarSlot='message:'+event.id;author.onclick=()=>bridge()?.profile(event.pubkey);author.disabled=!account || !bridge()?.profile;
        const name=el('span','stream-chat-name',displayName(event.pubkey));name.dir='auto';author.append(name);author.title=displayName(event.pubkey);
        author.prepend(avatar(profile?.picture,author.dataset.avatarSlot));
        const time=el('time','stream-chat-time',SidecarI18n.fmtDate(date,{hour:'numeric',minute:'2-digit'}));time.dateTime=date.toISOString();time.title=SidecarI18n.fmtDate(date,{dateStyle:'full',timeStyle:'short'});
        const answer=el('button','icon-btn stream-chat-answer');answer.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 5-7 6 7 6M3 11h10a8 8 0 0 1 8 8"/></svg>';answer.type='button';answer.setAttribute('aria-label',t('Reply'));answer.onclick=()=>{reply=event;replyText.textContent=t('Replying to {{name}}',{name:profile?.name || author.textContent});replyLabel.hidden=false;input.focus();};
        const zap=el('button','icon-btn stream-chat-zap-action');zap.type='button';zap.setAttribute('aria-label',(event.kind===9735?t('Zap author'):t('Zap comment')));zap.title=zap.getAttribute('aria-label');
        const bolt=document.getElementById('stream-zap')?.querySelector('svg');if(bolt)zap.append(bolt.cloneNode(true));else zap.innerHTML=BOLT;zap.onclick=()=>{if(allowed())bridge()?.zap(event);};
        const actions=el('div','stream-chat-actions');actions.append(answer);
        // A zap row's Zap zaps the person who sent it, a message's the message.
        const zapsBy=event.kind===9735?bridge()?.zapRecipient:bridge()?.zap;
        if(zapsBy && account){row.dataset.zapFor=event.pubkey;row.dataset.zap=canZap(event.pubkey)?'1':'0';if(canZap(event.pubkey))actions.append(zap);}
        // Mute, from the message: tap, then tap again within four seconds, as in the bell.
        if((event.kind===1311 || event.kind===1111) && account && event.pubkey!==account && bridge()?.mute){
          const who=profile?.name || displayName(event.pubkey),mute=el('button','icon-btn stream-chat-mute');mute.type='button';
          mute.setAttribute('aria-label',t('Mute {{name}}',{name:who}));mute.title=mute.getAttribute('aria-label');
          mute.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="m23 9-6 6M17 9l6 6"/></svg>';
          // The first tap says so beside the button, in the message's own row, where you are
          // looking; the row keeps its actions up until the four seconds run out.
          const armed=el('span','stream-chat-mute-armed',t('Tap again to mute'));armed.setAttribute('role','status');
          if(muteArmed?.id===event.id)row.classList.add('mute-armed');
          mute.onclick=async()=>{
            if(muteArmed?.id!==event.id){disarmMute();muteArmed={id:event.id,timer:setTimeout(disarmMute,4000)};row.classList.add('mute-armed');return;}
            disarmMute();const by=account;mutingNow.set(event.pubkey,by);paint(true);
            try{const added=await bridge()?.mute(event.pubkey,event.id,who,sources()[0]);if(added===false)setNotice(t('Already muted'),2500);}
            catch(e){if(mutingNow.get(event.pubkey)===by)mutingNow.delete(event.pubkey);setNotice(e?.message || t('Could not mute'),7000);paint(true);}
          };
          actions.append(armed,mute);
        }
        const reactButton=el('button','icon-btn');reactButton.type='button';reactButton.title=t('React');reactButton.setAttribute('aria-label',t('React'));
        reactButton.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/></svg>';
        reactButton.onclick=()=>{const who=syncAccount()?.pubkey;if(!who || !allowed())return;reactionPicker?.remove();reactionPicker=bridge()?.pickReaction?.(pane,content=>react(event,content,who));};
        actions.prepend(reactButton);
        head.append(author);
        const stampSec=model.isMusic ? root.SidecarMusic?.timestampTag(event) : null;
        if(stampSec!=null){
          const formatted=root.SidecarMusic.formatDuration(stampSec);
          const cue=el('button','stream-chat-timestamp',t('@ {{time}}',{time:formatted}));cue.type='button';
          cue.title=t('Jump to {{time}}',{time:formatted});cue.setAttribute('aria-label',cue.title);
          cue.onclick=()=>window.dispatchEvent(new CustomEvent('sidecar-music-seek',{detail:{seconds:stampSec}}));
          head.append(cue);
        }
        head.append(time);row.append(head);
        const body=el('p','stream-chat-body'),images=[];body.dir='auto';richText(body,event.content,images);
        if(event.kind===9735){
          row.classList.add('stream-chat-zap');answer.remove();
          const amount=el('span','stream-chat-zap-amount',t('⚡ {{amount}} sats',{amount:SidecarI18n.fmtNum(event.sats)}));
          head.insertBefore(amount,time);
          if(event.content.trim()){body.title=event.content;body.tabIndex=0;row.append(body);}
          zap.onclick=()=>{if(allowed())bridge()?.zapRecipient?.(event.pubkey);};
          // Its only action is Zap, when there is one to offer.
          if(zap.parentNode===actions){actions.replaceChildren(zap);row.append(actions);}
        }else{
          const parentId=event.tags.find(tag=>tag[0]==='e' && tag[3]==='reply')?.[1] || event.tags.find(tag=>tag[0]==='e')?.[1];
          if(/^[a-f0-9]{64}$/.test(parentId || '')){
            const parent=model.events.get(parentId),preview=el('a','stream-chat-parent');
            preview.href=parent?'#stream-chat-'+parentId:'https://njump.me/'+NostrTools.nip19.noteEncode(parentId);
            if(!parent){preview.target='_blank';preview.rel='noopener noreferrer';}
            preview.textContent=parent?t('↳ {{name}}: {{message}}',{name:displayName(parent.pubkey),message:parent.content.replace(/(?:nostr:)?(?:npub|nprofile|note|nevent|naddr)1[02-9ac-hj-np-z]+/g,t('Linked reference'))}):t('↳ Linked reply');
            row.append(preview);
          }
          row.append(body);
        }
        if(images.length)row.append(mediaBlock(images,event));
        const more=el('button','stream-chat-more',(expanded.has(event.id)?t('Less'):t('More')));more.type='button';more.setAttribute('aria-expanded',String(expanded.has(event.id)));more.hidden=true;
        row.classList.toggle('is-expanded',expanded.has(event.id));
        more.onclick=()=>{const open=!expanded.has(event.id);if(open)expanded.add(event.id);else expanded.delete(event.id);row.classList.toggle('is-expanded',open);more.textContent=(open?t('Less'):t('More'));more.setAttribute('aria-expanded',String(open));};
        if(event.kind!==9735){
          const chips=el('div','stream-chat-reactions');
          for(const group of reactions.groups(event.id,account,e=>bridge()?.muted(e) || mutedHere(e))){
            const chip=el('button','stream-chat-reaction',group.content+' '+SidecarI18n.fmtNum(group.count));chip.type='button';
            chip.setAttribute('aria-pressed',String(group.mine));chip.title=(group.mine?t('You reacted {{reaction}}',{reaction:group.content}):t('React {{reaction}}',{reaction:group.content}));chip.setAttribute('aria-label',chip.title);chip.disabled=group.mine || !account;chip.onclick=()=>react(event,group.content);chips.append(chip);
          }
          // Reply, react and zap all need an account, so a signed-out reader gets the message alone.
          row.append(more,chips);if(account)row.append(actions);clamps.push({body,more,event});
        }
        log.append(row);
      }
      placeHistoryNote();
      // Measure only after insertion so short messages never acquire a More button.
      for(const {body,more,event} of clamps)more.hidden=!expanded.has(event.id) && body.scrollHeight<=body.clientHeight+1 && body.scrollWidth<=body.clientWidth+1;
      if(atBottom)log.scrollTop=log.scrollHeight;
      else {const retained=anchorId && document.getElementById(anchorId);log.scrollTop=retained?top+retained.getBoundingClientRect().top-anchorOffset:top;}
      watchReactions();
    }
    function hydrate(events,token){
      if(token!==run || !pool)return;
      const viewport=log.getBoundingClientRect(),rowsById=new Map(visibleRows().map(e=>['stream-chat-'+e.id,e]));
      const visible=[...log.querySelectorAll('article')].filter(n=>{const r=n.getBoundingClientRect();return r.bottom>viewport.top && r.top<viewport.bottom;}).map(n=>rowsById.get(n.id)).filter(Boolean);
      const leaderKeys=[...leaders.children].filter(n=>{const r=n.getBoundingClientRect(),v=leaders.getBoundingClientRect();return r.right>v.left && r.left<v.right;}).map(n=>n.dataset.pubkey);
      const keys=[...new Set([...profileKeys(visible.reverse()),...leaderKeys,...profileKeys([...events].reverse())])];
      for(const [key,p] of bridge()?.cachedProfiles?.(keys) || [])if(!profiles.has(key))receivedProfile(key,p,token);
      profileQueue=new Set([...keys,...profileQueue].filter(k=>!profiles.has(k) && !profilePending.has(k) && (profileAttempts.get(k) || 0)<2));
      drainProfiles(token);
    }
    function drainProfiles(token){
      if(token!==run || !pool)return;
      while(profileWorkers<2 && profileQueue.size){
        const batch=[...profileQueue].slice(0,12),pending=profilePending,activePool=pool,signal=abort.signal;
        batch.forEach(k=>{profileQueue.delete(k);pending.add(k);profileAttempts.set(k,(profileAttempts.get(k) || 0)+1);});profileWorkers++;
        const onProfile=(key,p)=>receivedProfile(key,p,token);
        const indexers=(typeof self!=='undefined' && self.SidecarRelayPolicy && self.SidecarRelayPolicy.INDEXER_RELAYS) || ['wss://purplepag.es'];
        const request=bridge()?.profiles?bridge().profiles(batch,onProfile,signal):SidecarStreams.profileBatch({pool:activePool,sources:[...indexers,...sources()],keys:batch,signal,verify:NostrTools.verifyEvent,onProfile});
        Promise.resolve(request).then(found=>{if(token===run)for(const [key,p] of found || [])if(p)onProfile(key,p);}).catch(()=>{}).finally(()=>{
          batch.forEach(k=>pending.delete(k));if(token!==run)return;profileWorkers--;
          drainProfiles(token);
          if(batch.some(k=>!profiles.has(k) && (profileAttempts.get(k) || 0)<2)){
            clearTimeout(profileRetry);profileRetry=setTimeout(()=>hydrate(visibleRows(),token),10000);
          }
        });
      }
    }
    async function history(latest=false){
      if(historyBusy || !pool)return;if(model.events.size>=1000){historyNotice(t('This chat has too many messages to load further history.'));return;}historyBusy=true;older.disabled=true;const token=run;
      try{
        const first=latest?null:model.rows()[0];
        const filter=model.isMusic ? {kinds:[1111],'#A':[model.address]} : {kinds:[1311],'#a':[model.address]};
        // Drain the inclusive boundary before moving back a second.
        if(first){
          const boundaryPage=await readPage(pool,sources(),{...filter,since:first.created_at,until:first.created_at,limit:1000},abort.signal);
          const boundary=boundaryPage.events;
          if(token!==run)return;
          boundary.forEach(e=>model.accept(e,NostrTools.verifyEvent));
          if(boundary.length>=1000){paint();historyNotice(t('This chat has too many messages to load further history.'));return;}
        }
        const page=await readPage(pool,sources(),{...filter,...(first?{until:first.created_at-1}:{}),limit:50},abort.signal);
        const events=page.events;
        if(token!==run)return;
        events.forEach(e=>model.accept(e,NostrTools.verifyEvent));if(page.complete && events.length<50)model.reachedStart=true;paint();
        historyNotice(!page.complete?t('Some chat relays are unavailable. Retrying…'):events.length?'':model.isMusic?t('No comments yet.'):t('No earlier messages found.'));hydrate(visibleRows(),token);
        if(!page.complete)retryTimer=setTimeout(()=>{if(token===run)history(true);},Math.min(60000,10000*2**retryAttempt++));else retryAttempt=0;
      }catch(_){if(token===run)historyNotice(t('Could not load chat. Try again.'));}
      finally{if(token===run){historyBusy=false;older.disabled=false;}}
    }
    older.type='button';older.onclick=()=>{visibleLimit+=50;paint(true);hydrate(visibleRows(),run);history();};newer.type='button';newer.onclick=revealLatest;
    async function open(){
      stop();retryAttempt=0;visibleLimit=50;profileAttempts.clear();abort=new AbortController();const key=getItem().key;
      // A timestamp armed for one track is not carried to the next one's comment box.
      if(model && model.address!==key && stampArmed){stampArmed=false;updateStampToggle();}
      model=sessions.get(key) || new Messages(key);sessions.set(key,model);reactions=new Reactions();
      if(sessions.size>10)sessions.delete(sessions.keys().next().value);
      profilePending=new Set();profileQueue=new Set();profileWorkers=0;leaders.scrollLeft=0;log.replaceChildren();log.scrollTop=0;paint();historyNotice(model.isMusic?t('Looking for comments…'):t('Looking for messages…'),{stay:true});historyBusy=false;
      pool=relayPool();const token=run;
      syncAccount();try{await bridge()?.prepare();}catch(_){}if(token!==run)return;
      const since=Math.floor(Date.now()/1000)-10;
      await history(true);if(token!==run)return;
      const subFilter=model.isMusic ? {kinds:[1111],'#A':[model.address],since} : {kinds:[1311],'#a':[model.address],since};
      sub=pool.subscribeMany(sources(),subFilter,{onevent:event=>{
        if(token!==run || !model.accept(event,NostrTools.verifyEvent))return;
        const atBottom=log.scrollHeight-log.scrollTop-log.clientHeight<40;paint();if(!atBottom)newer.hidden=false;hydrate([event],token);
      }});
    }
    // Reading the newest message, you stay on it when the list's box changes size: the watch
    // tab moving between its layouts, or the panel growing or shrinking. Scrolled back, you stay put.
    let pinned=true;
    log.addEventListener('scroll',()=>{pinned=log.scrollHeight-log.scrollTop-log.clientHeight<40;},{passive:true});
    new ResizeObserver(()=>{if(pinned)log.scrollTop=log.scrollHeight;}).observe(log);
    log.addEventListener('scroll',()=>{clearTimeout(profileScrollTimer);profileScrollTimer=setTimeout(()=>{if(!pane.hidden)hydrate([],run);},120);},{passive:true});
    leaders.addEventListener('scroll',()=>{if(!pane.hidden)hydrate([],run);},{passive:true});
    leaders.addEventListener('keydown',event=>{if(event.target!==leaders)return;if(event.key==='ArrowRight' || event.key==='ArrowLeft'){event.preventDefault();leaders.scrollBy({left:(event.key==='ArrowRight'?1:-1)*120});}});
    root.addEventListener('sidecar-stream-zaps',()=>{
      if(pane.hidden || paintTimer)return;
      const token=run;paintTimer=setTimeout(()=>{paintTimer=null;if(token!==run)return;paint();hydrate(visibleRows(),token);},150);
    });
    function applySurfaceLabels(openState){
      const music=isMusicAddress(getItem()?.key);
      const toggleLabel=music?(openState?t('Close comments'):t('Track comments')):(openState?t('Close chat'):t('Stream chat'));
      toggle.setAttribute('aria-label',toggleLabel);toggle.title=toggleLabel;
      pane.setAttribute('aria-label',music?t('Track comments'):t('Stream chat'));
      log.setAttribute('aria-label',music?t('Track comments'):t('Stream chat'));
      hideChat.title=music?t('Hide comments'):t('Hide chat');hideChat.setAttribute('aria-label',hideChat.title);
      const placeholder=music?t('Write a comment'):t('Write a message');
      if(mentionEditor){input.dataset.placeholder=placeholder;input.setAttribute('aria-label',placeholder);}
      else {input.placeholder=placeholder;input.setAttribute('aria-label',placeholder);}
    }
    function show(chat){
      chat=chat && allowed() && addressOK(getItem()?.key);
      if(chat && !pane.hidden)return;
      if(chat)onOpen?.();
      pane.hidden=!chat;document.documentElement.classList.toggle('stream-chat-active',!!chat);
      toggle.setAttribute('aria-expanded',String(!!chat));
      applySurfaceLabels(!!chat);
      if(chat){
        if(!mentionEditor && bridge()?.createMentionEditor){
          mentionEditor=bridge().createMentionEditor({placeholder:isMusicAddress(getItem()?.key)?t('Write a comment'):t('Write a message'),candidates:()=>[...profiles].map(([pubkey,p])=>({pubkey,...p})),onChange:()=>{send.disabled=!account || busy || !allowed() || draftText().length>4000;}});
          input.replaceWith(mentionEditor.wrap);input=mentionEditor.editor;
          input.setAttribute('role','textbox');input.setAttribute('aria-label',isMusicAddress(getItem()?.key)?t('Write a comment'):t('Write a message'));input.setAttribute('aria-multiline','true');
          mentionEditor.wrap.classList.add('stream-chat-editor');
          // Paste and drop come in as plain text through the shared editor (createMentionEditor);
          // it has no onFiles here, so a dropped or pasted file is refused.
          input.addEventListener('keydown',event=>{if(event.key==='Escape' && mentionEditor.wrap.querySelector('.ac-dropdown'))event.stopPropagation();},true);
        }
        // The composer's own emoji picker, so both offer the same table and the same search.
        // Its button sits in the identity row, beside Hide chat; the picker opens between that
        // row and the editor, where it pushes the log up and leaves the editor where it is.
        if(!emoji && root.SidecarCore?.buildEmojiPicker){
          emoji=root.SidecarCore.buildEmojiPicker({onPick:ch=>mentionEditor.insertText(ch),onClose:()=>input.focus()});
          emoji.addBtn.classList.add('stream-chat-emoji');
          identityRow.insertBefore(emoji.addBtn,hideChat);identityRow.after(emoji.wrap);
          syncAccount();
        }
        applySurfaceLabels(true);
        sizeChat();open();
      }else stop();
    }
    toggle.onclick=()=>show(pane.hidden);
    document.addEventListener('keydown',event=>{if(event.key==='Escape' && !pane.hidden){if(reply){clearReply();input.focus();event.preventDefault();}else{show(false);toggle.focus();}}});
    form.onsubmit=async event=>{
      event.preventDefault();const who=syncAccount();if(!who || busy || !allowed())return;
      const token=run,content=draftText();
      if(globalThis.SidecarSecretGuard?.kindOf(content)){setNotice(globalThis.SidecarSecretGuard.notPosted(),7000);return;}
      busy=true;syncAccount();setNotice(t('Sending…'));
      try{
        const stampOpts=typeof currentStamp==='function'?currentStamp():undefined;
        const signed=await bridge().send(template(model.address,content,reply,undefined,'',stampOpts),sources(),who.pubkey);
        if(token!==run || account!==who.pubkey)return;
        model.accept(signed,NostrTools.verifyEvent);
        if(!model.events.has(signed.id))throw new Error('Signed message was not accepted');
        clearDraft();mentionEditor?.close();clearReply();if(typeof stampArmed==='boolean'){stampArmed=false;updateStampToggle?.();}paint();setNotice(t('Sent'),2500);revealLatest();
      }catch(_){if(token===run)setNotice(t('Could not send. Check your account and connection, then try again.'),7000);}
      finally{busy=false;syncAccount();if(token===run && account===who.pubkey)input.focus();}
    };
    root.addEventListener('sidecar-chat-account',()=>{syncAccount();if(!allowed()){show(false);return;}if(!pane.hidden){bridge()?.prepare().then(paint).catch(()=>{});paint();}});
    // The follow list arrived after the messages did: pictures from follows can show now.
    root.addEventListener('sidecar-chat-trust',()=>{if(!pane.hidden && allowed())paint();});
    return {sync(){toggle.hidden=!addressOK(getItem()?.key) || !allowed();if(toggle.hidden){show(false);clearDraft();mentionEditor?.close();clearReply();stampArmed=false;}applySurfaceLabels(!pane.hidden);syncAccount();},open(){show(true);},close(){show(false);},destroy:stop};
  }
  const api={template,Messages,reactionTemplate,Reactions,readPage,contentParts,recentRows,pastePlainText,commentZapContext,mount};root.SidecarStreamChat=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);
