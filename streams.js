/* A persistent public player: refresh(), lock, and approval never recreate its video. */
(async () => {
  'use strict';
  // Chat, About, and bookmark controls have labels fixed at mount time.
  await SidecarI18n.ready;
  const { t, tn } = SidecarI18n;
  const root = document.getElementById('stream-dock');
  const video = document.getElementById('stream-video');
  const musicCore = typeof SidecarMusic !== 'undefined' ? SidecarMusic : null;
  const radioCore = typeof SidecarRadio !== 'undefined' ? SidecarRadio : null;
  const podcastCore = typeof SidecarPodcast !== 'undefined' ? SidecarPodcast : null;
  const musicModel = musicCore ? new musicCore.MusicDirectory(1500) : null;
  const musicDeck = document.getElementById('stream-music-deck');
  const audio = document.getElementById('stream-audio');
  const directory = document.getElementById('stream-directory');
  const list = document.getElementById('stream-list');
  const messageEl = document.getElementById('stream-message');
  const title = document.getElementById('stream-title');
  const browse = document.getElementById('stream-browse');           // LIVE: shows and hides the stream list
  const titleButton = document.getElementById('stream-title-button'); // the title: opens About stream
  const entry = document.getElementById('stream-entry');
  const feedToggle = document.getElementById('stream-feed-toggle');
  function setFeedExpanded(on) {
    feedToggle.setAttribute('aria-expanded', String(on));
    browse.setAttribute('aria-expanded', String(on));
    // Says what a tap will do: the list hides everything else in the panel while it is open.
    const feedLabel = on ? t('Hide list') : t('Show list');
    feedToggle.setAttribute('aria-label', feedLabel); feedToggle.title = feedLabel;
    entry?.setAttribute('aria-expanded', String(on));
    document.documentElement.classList.toggle('stream-directory-active',on && !root.hidden);
  }
  const expand = document.getElementById('stream-expand');
  const watchTab = document.getElementById('stream-watch-tab');
  let playingUrl = null;
  const relays = ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://relay.ditto.pub'];
  const profileImages = new Map();
  let savedStreams = [], savedOnly = false, savedRevision = 0;
  // The directory's filter ('all', 'video' or 'rooms') and search, shared by Live, Upcoming, Past
  // and Saved for as long as the panel is open. Not stored.
  let streamFilter = 'all', streamQuery = '', streamFilterBuilt = false;
  let savedRadioStations = [], radioSavedRevision = 0;
  let favoriteTracks = [], favoriteTracksRevision = 0;
  const savedStorage = typeof chrome !== 'undefined' && chrome.storage?.local;
  async function saveBookmarks(next) {
    try {
      if (savedStorage) await savedStorage.set({sidecar_saved_streams:next});
      else localStorage.setItem('sidecar_saved_streams', JSON.stringify(next));
      savedStreams=next; savedRevision++; paint();
      return true;
    } catch (_) { directoryError(t('Could not save streams. Try again.')); return false; }
  }
  async function saveFavoriteTracks(next) {
    if (!musicCore) return false;
    const clean = (Array.isArray(next) ? next : []).map(musicCore.normalizeFavoriteTrack).filter(Boolean);
    try {
      if (savedStorage) await savedStorage.set({ [musicCore.FAVORITES_STORAGE_KEY]: clean });
      else localStorage.setItem(musicCore.FAVORITES_STORAGE_KEY, JSON.stringify(clean));
      favoriteTracks = clean;
      favoriteTracksRevision++;
      if (typeof syncMusicFavoriteBtn === 'function') syncMusicFavoriteBtn();
      paint();
      return true;
    } catch (_) {
      directoryError(t('Could not save favorites. Try again.'));
      return false;
    }
  }
  async function saveRadioStations(next) {
    if (!radioCore) return false;
    const clean = (Array.isArray(next) ? next : []).map(radioCore.normalizeSavedStation).filter(Boolean);
    try {
      if (savedStorage) await savedStorage.set({ [radioCore.STORAGE_KEY]: clean });
      else localStorage.setItem(radioCore.STORAGE_KEY, JSON.stringify(clean));
      savedRadioStations = clean;
      radioSavedRevision++;
      if (typeof syncMusicFavoriteBtn === 'function') syncMusicFavoriteBtn();
      paint();
      return true;
    } catch (_) {
      directoryError(t('Could not save radio stations. Try again.'));
      return false;
    }
  }
  function directoryError(text) {
    let error = document.getElementById('stream-save-error');
    if (!error) { error=document.createElement('p');error.id='stream-save-error';error.setAttribute('role','status');(directory.querySelector('.stream-directory-content') || directory).append(error); }
    error.textContent=text;
  }
  async function openSaved(item) {
    if (musicCore && item.key.startsWith('36787:')) {
      const coord = musicCore.parseCoordinate(item.key);
      if (!coord) { directoryError(t('Could not load the saved track. Try again.')); return; }
      const run = discoveryGeneration;
      const lookup = new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
      try {
        const sources = [...new Set([...musicCore.MUSIC_RELAYS, ...(item.relays || [])])];
        const events = await lookup.querySync(sources, {kinds:[36787], authors:[coord.pubkey], '#d':[coord.identifier]}, {maxWait:5000});
        const latest = new musicCore.MusicDirectory();
        for (const event of events) {
          if (NostrTools.verifyEvent(event) && musicCore.parseTrack(event)?.key === item.key) latest.accept(event);
        }
        if (run !== discoveryGeneration || isLocked() || !enabled) return;
        const current = latest.tracks.get(item.key);
        if (current?.isPreview) {
          directoryError(t('Preview tracks are not available in this version.'));
        } else if (current) {
          for (const event of events) if (NostrTools.verifyEvent(event) && musicCore.parseTrack(event)?.key === item.key) musicModel.accept(event);
          playMusic(current, [current]);
        } else directoryError(t('Could not find that track. Check the address and try again.'));
      } catch (_) { if (run === discoveryGeneration) directoryError(t('Could not load the saved track. Try again.')); }
      finally { lookup.destroy(); }
      return;
    }
    if (!item.key.startsWith('30311:')) { play(item.url,item.title);return; }
    const run=discoveryGeneration;
    // Each pool asks the panel's check before it connects (sidepanel.js, allowRelay): not to a
    // private, local, onion or unencrypted address a streamer's event names, unless it is one
    // of your own relays. With no panel, as in a test page, it connects as before.
    const lookup=new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
    try {
      const [,author,...identifier]=item.key.split(':');
      const events=await lookup.querySync([...new Set([...relays,...item.relays])],{kinds:[30311],authors:[author],'#d':[identifier.join(':')]},{maxWait:5000});
      const latest=new SidecarStreams.Directory();
      for(const event of events) { const parsed=SidecarStreams.parse(event);if(parsed?.key===item.key)latest.accept(event); }
      if(run!==discoveryGeneration || isLocked() || !enabled)return;
      const current=latest.events.get(item.key);
      if(current){for(const event of events)if(SidecarStreams.parse(event)?.key===item.key)model.accept(event);openDirectoryItem(current);}
      else directoryError(t('This saved stream is not live or could not be reached.'));
    } catch (_) { if(run===discoveryGeneration)directoryError(t('Could not load the saved stream. Try again.')); }
    finally { lookup.destroy(); }
  }
  const model = new SidecarStreams.Directory(2000);
  let hls = null, pool = null, subscription = null, timer = null, selected = false, generation = 0, discoveryGeneration = 0, discoveryAbort = null;
  let musicMode = false, musicQueue = [], musicQueueIndex = -1, musicSeeking = false;
  let radioMode = false, radioStation = null, radioQueue = [], radioQueueIndex = -1, radioCandidateIndex = 0, radioHls = null;
  let radioNowPlaying = '', radioNowTimer = null, radioNowAbort = null, radioRecordedRun = -1;
  let recentRadioStations = [], radioRecentRevision = 0;
  // PODCASTS: a third kind of audio in the same deck, from feeds the listener adds. The shows, a
  // few recent episodes of each, where each episode was left, and the speed stay in this browser.
  let podcastMode = false, podcastEpisode = null, podcastCandidates = [], podcastCandidateIndex = 0;
  let podcastResumeAt = 0, podcastLastSave = 0;
  let podcastShows = [], podcastShowsRevision = 0, podcastCache = {}, podcastPositions = {}, podcastPositionsRevision = 0, podcastRate = 1;
  let podcastShowsWritten = '', podcastCacheWritten = '';
  let podcastView = 'latest', podcastQuery = '', podcastNotice = '';
  let podcastDetail = null, podcastDetailInfo = null, podcastDetailEpisodes = null, podcastDetailBusy = false, podcastDetailError = '', podcastDetailAbort = null;
  let podcastRefresh = null; // { abort, total } while feeds are being checked
  let podcastAddBusy = false, podcastAddOpen = false, podcastUnsubscribeArmed = false, podcastUnsubscribeTimer = null;
  let podcastControls = null, podcastSearchInput = null, podcastSubRow = null, podcastAddToggle = null, podcastAddBar = null, podcastAddInput = null, podcastAddBtn = null, podcastFileInput = null;
  const podcastFailures = new Map(); // show key -> when its feed last failed, so a dead feed is not asked every time
  const PODCAST_STALE_MS = 30 * 60 * 1000;
  const PODCAST_BACK = 15, PODCAST_FORWARD = 30;
  let radioTag = '', radioCountry = '', radioTags = null, radioCountries = null, radioFiltersLoading = false;
  let musicStatusEnabled = false;
  let jukeboxMode = false, jukeboxPending = false, jukeboxErrors = 0, jukeboxFavorites = false;
  const jukeboxHistory = new Set();
  let musicSubFilter = 'recent', musicFavoritesOnly = false, musicMinDuration = 60, musicGenrePanelOpen = false;
  const musicGenres = new Set();
  // Phase 1 keeps these on this device; relay storage (NIP-78) is the planned follow-up.
  // Nothing is written until the stored copy has been read, so a choice made first is merged
  // into what was stored, never written over it.
  let musicRecentGenreSets = [], genrePrefsTimer = null, genrePrefsLoaded = false, genrePrefsDirty = false;
  let genresTouched = false, lengthTouched = false;
  let favoritesQuery = '';
  // Music and Radio are two tabs over one state: Radio is the stations view, and Music remembers
  // which of its own filters (Recent, Following, Releases) was last open.
  let lastTrackSubFilter = 'recent';
  let musicSearch = '', musicSearchTimer = null, musicSearchResults = null, musicSearchBusy = false, musicSearchAbort = null;
  let radioSearchQuery = '', radioSearchResults = [], radioSearchBusy = false, radioSearchLoaded = false, radioSearchFailed = false, radioSearchAbort = null, radioSearchTimer = null, radioAddBusy = false;
  let musicPool = null, musicSub = null, musicAbort = null, musicLoading = false, musicLoaded = false, musicGenreLoading = false, musicGenreLoadingCount = 0, musicReleaseLoading = false, musicGeneration = 0;
  const musicFetchedGenres = new Set();
  let musicFollows = null, musicFollowsLoading = false, musicReleaseDetail = null;
  let musicGenreBtn = null, musicGenreBtnLabel = null, musicGenrePanel = null, musicGenreOptions = null, musicGenreRecent = null, musicGenreRecentSig = '', musicGenreClearBtn = null, musicGenreChips = null, musicLengthSelect = null, musicJukeboxBtn = null, musicGenreSig = '', musicStatusSig = '';
  let musicSearchInput = null, musicSubRow = null, musicFilterRow = null, radioAddBar = null, radioAddInput = null, radioAddBtn = null, radioFileInput = null;
  // The filter buttons on the Music and Radio search rows, and Radio's + (add a station by link).
  // Their panels start shut each session; only the filter values are kept.
  let musicFilterControl = null, radioFilterControl = null, radioAddToggle = null, radioAddOpen = false;
  const MUSIC_DEFAULT_MIN_DURATION = 60;
  let radioFilterRow = null, radioTagBtn = null, radioTagBtnLabel = null, radioTagPanel = null, radioTagOptions = null, radioTagClearBtn = null, radioTagChips = null, radioCountrySelect = null, radioTagPanelOpen = false, radioTagSig = '', radioCountrySig = '';
  let enabled = false;
  let selectedHost = null, selectedEvent = null, zapPool = null, zapAbort = null, zapRetryTimer = null, zapHistoryTimer = null;
  const lockView = document.getElementById('view-lock');
  const isLocked = () => lockView && !lockView.classList.contains('hidden');
  let chat = null,returnToChat=false;
  const details=window.SidecarStreamDetails?.mount({dock:root,title,trigger:titleButton,
    allowed:()=>enabled && !isLocked() && !root.classList.contains('stream-approving'),
    onOpen:()=>{returnToChat=document.documentElement.classList.contains('stream-chat-active');chat?.close();clearTimeout(feedCloseTimer);disconnect();directory.hidden=true;setFeedExpanded(false);},
    onClose:()=>{if(returnToChat)chat?.open();returnToChat=false;},
    share:{available:()=>canShare(),run:()=>shareNowPlaying()}});
  // The watch tab's player, as it reports itself (watch.js, sidecar_watch_playing): the
  // panel stops its own player when it hands the video over, and the icon still glows for it.
  let tabPlaying = null;
  function syncEntryStreaming() {
    if (!entry) return;
    const videoLive = selected && !musicMode && video && !video.paused && !video.ended;
    const audioLive = selected && musicMode && audio && !audio.paused && !audio.ended;
    entry.classList.toggle('is-streaming', Boolean(enabled && (videoLive || audioLive || tabPlaying)));
    // The fire burning in the tab turns the mast to its flame, as it does here.
    const burning = root.classList.contains('stream-yule') && !video.paused && !video.ended;
    entry.classList.toggle('is-fireside', Boolean(burning || (enabled && tabPlaying && tabPlaying.kind === 'yule')));
  }
  function syncVisibility() {
    chat?.sync();
    if(isLocked() || root.classList.contains('stream-approving'))details?.close();
    root.hidden = !enabled || !selected;
    root.classList.toggle('stream-idle', !selected);
    if (entry) { entry.hidden = !enabled; entry.disabled = !!isLocked() || root.classList.contains('stream-approving'); }
    syncEntryStreaming();
    document.getElementById('stream-zap').disabled = !!isLocked() || root.classList.contains('stream-approving');
    browse.disabled = titleButton.disabled = !!isLocked() || root.classList.contains('stream-approving');
    feedToggle.hidden = !enabled || !selected || !!isLocked() || root.classList.contains('stream-approving');
    layout();
  }

  function layout() {
    const wide = root.getBoundingClientRect().width >= 480;
    expand.hidden = !selected || !wide || musicMode;
    if (watchTab) watchTab.hidden = !selected || musicMode || radioMode || !playingUrl;
    if ((!wide || musicMode) && root.classList.contains('stream-expanded')) {
      root.classList.remove('stream-expanded'); setExpanded(false);
    }
    document.documentElement.style.setProperty('--stream-height', `${enabled && !root.hidden ? root.getBoundingClientRect().height : 0}px`);
    positionDirectory();
  }
  new ResizeObserver(layout).observe(root);
  const controls = document.querySelector?.('.stream-controls');
  if (controls) new ResizeObserver(() => {
    root.style.setProperty('--stream-control-space', Math.max(72, Math.ceil(controls.getBoundingClientRect().width) + 4) + 'px');
  }).observe(controls);
  const titleWindow = document.getElementById('stream-title-window');
  function measureTitle() {
    const overflow = Math.max(0, title.scrollWidth - titleWindow.clientWidth + 16);
    const scrolling = title.textContent.length > 0 && overflow > 16;
    titleWindow.classList.toggle('stream-title-scrolling', scrolling);
    titleWindow.style.setProperty('--stream-title-travel', `${-overflow}px`);
    titleWindow.style.setProperty('--stream-title-duration', `${Math.max(14, overflow / 12 + 6)}s`);
  }
  const titleObserver = new ResizeObserver(measureTitle);
  titleObserver.observe(titleWindow); titleObserver.observe(title);
  // EVERY STATUS MESSAGE IS SAID IN THE TOP ROW, next to LIVE, in the title's place, and none
  // on a line of its own: a line under the player grew the dock each time the player
  // connected, stalled or failed, and shrank it again after. The title gives way for as long
  // as the message lasts, nothing else in the dock moves, and the full text is in the
  // tooltip for the ones too long to fit.
  function message(text) {
    titleWindow.classList.toggle('stream-messaging', !!text);
    messageEl.hidden = !text;
    messageEl.textContent = text;
    if (text) messageEl.setAttribute('title', text); else messageEl.removeAttribute('title');
  }
  function setExpanded(on) {
    const label=on?'Collapse video':'Expand video';
    const translated=on?t('Collapse video'):t('Expand video');
    expand.setAttribute('aria-expanded',String(on));
    expand.setAttribute('aria-label',translated);
    expand.setAttribute('title',translated);
    expand.setAttribute('data-i18n-aria-label',label);
    expand.setAttribute('data-i18n-title',label);
  }
  function stop() {
    chat?.close();details?.set(null);
    // The place is kept before the audio lets go of it: stopping, switching to anything else and
    // closing the panel (pagehide) all come through here.
    if (podcastMode) savePodcastPosition();
    podcastMode = false; podcastEpisode = null; podcastCandidates = []; podcastCandidateIndex = 0; podcastResumeAt = 0;
    selectedHost = null; selectedEvent = null;
    musicMode = false; musicQueue = []; musicQueueIndex = -1; musicSeeking = false;
    radioMode = false; radioStation = null; radioQueue = []; radioQueueIndex = -1; radioCandidateIndex = 0;
    if (typeof resetRadioNowPlaying === 'function') resetRadioNowPlaying();
    if (typeof scheduleMusicStatusClear === 'function') scheduleMusicStatusClear(10000);
    jukeboxMode = false; jukeboxPending = false; jukeboxErrors = 0; jukeboxFavorites = false; jukeboxHistory.clear();
    if (typeof syncJukeboxUi === 'function') syncJukeboxUi();
    if (typeof syncMusicFavoriteBtn === 'function') syncMusicFavoriteBtn();
    document.getElementById('stream-zap').classList.remove('is-shining');
    if (typeof paintZapRoute === 'function') paintZapRoute();
    clearTimeout(zapRetryTimer); zapRetryTimer=null;
    clearTimeout(zapHistoryTimer);zapHistoryTimer=null;
    zapAbort?.abort(); zapAbort = null; zapPool?.destroy(); zapPool = null;
    document.getElementById('stream-zap-total').hidden = true;
    document.getElementById('stream-info').hidden = true;
    document.getElementById('stream-viewers').hidden = true;
    root.classList.remove('stream-pip', 'stream-music', 'stream-radio', 'stream-podcast', 'stream-audio-playing', 'stream-yule');
    yuleCrackle?.stop(); video.loop = false;
    generation++;
    if (hls) { hls.destroy(); hls = null; }
    if (radioHls) { radioHls.destroy(); radioHls = null; }
    video.pause(); video.removeAttribute('src'); video.load(); video.hidden = true;
    if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); audio.defaultPlaybackRate = 1; audio.playbackRate = 1; }
    if (typeof syncPodcastDeck === 'function') syncPodcastDeck();
    if (musicDeck) musicDeck.hidden = true;
    if (typeof setDeckMonogram === 'function') setDeckMonogram('');
    if (typeof musicStatusRow !== 'undefined' && musicStatusRow) musicStatusRow.hidden = true;
    if (typeof radioLiveRow !== 'undefined' && radioLiveRow) radioLiveRow.hidden = true;
    if (typeof musicProgressRow !== 'undefined' && musicProgressRow) musicProgressRow.hidden = false;
    if (typeof musicDeckJukeboxBtn !== 'undefined' && musicDeckJukeboxBtn) musicDeckJukeboxBtn.hidden = false;
    clearMediaSession();
    setExpanded(false);
    document.getElementById('stream-stop').hidden = true;
    selected = false; playingUrl = null; root.classList.remove('stream-playing', 'stream-expanded');
    title.textContent = ''; title.removeAttribute('title'); expand.hidden = true; message(''); syncVisibility();
  }
  function setZapDigits(output, text, animate) {
    output.classList.add('t-digit-group');
    output.classList.remove('is-animating');
    output.replaceChildren();
    const chars = Array.from(text);
    chars.forEach((ch, i) => {
      const digit = document.createElement('span');
      digit.className = 't-digit';
      digit.textContent = ch;
      digit.setAttribute('aria-hidden', 'true');
      if (i === chars.length - 2) digit.dataset.stagger = '1';
      else if (i === chars.length - 1) digit.dataset.stagger = '2';
      output.appendChild(digit);
    });
    if (animate) {
      void output.offsetHeight;
      output.classList.add('is-animating');
    }
  }
  function shineZap() {
    const bolt = document.getElementById('stream-zap');
    bolt.classList.remove('is-shining');
    void bolt.offsetHeight;
    bolt.classList.add('is-shining');
  }
  document.getElementById('stream-zap').addEventListener('animationend', () => {
    document.getElementById('stream-zap').classList.remove('is-shining');
  });
  const zapSessions=new Map();
  // The reading is shared with the watch tab (stream-core.js, watchZaps); the total over the
  // bolt, its pulse and its retry are the player's.
  async function watchZaps(item, run, attempt = 0) {
    const output=document.getElementById('stream-zap-total');
    const cacheKey=item.key+':'+item.host;
    let session=zapSessions.get(cacheKey);
    if(!session){session={totals:new SidecarStreams.ZapTotals(),provider:null,rows:new Map()};zapSessions.set(cacheKey,session);}
    if(zapSessions.size>20)zapSessions.delete(zapSessions.keys().next().value);
    const controller=zapAbort=new AbortController();
    const active=zapPool=new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
    const current=()=>run===generation && !controller.signal.aborted;
    const paint=({loading,extending,answered,truncated},animate=false)=>{
      if(!current())return;
      const value=SidecarI18n.fmtNum(session.totals.msats/1000,{notation:'compact',maximumFractionDigits:1});
      const counting=loading || extending;
      const mark=SidecarStreams.zapTotalMark({count:session.totals.count,loading:counting,answered,truncated});
      const text=session.totals.count ? value+mark : mark;
      // Nothing to show, nothing drawn: an empty total is hidden rather than left as a blank slot.
      output.hidden=!text;
      setZapDigits(output,text,animate);
      // A total still being counted pulses instead of trailing an ellipsis.
      output.classList.toggle('stream-zap-counting',counting && !!session.totals.count);
      if(animate)shineZap();
      output.title=counting ? t('Loading verified zap history…') : SidecarStreams.zapTotalUncertain({answered,truncated}) ? t('Zap history incomplete; retrying available relays.') : t('Verified zaps observed on available relays; other receipts may exist.');
      if(session.totals.count)output.title+=' '+t('{{sats}} sats · {{count}} zaps observed for this event',{sats:SidecarI18n.fmtNum(session.totals.msats/1000),count:SidecarI18n.fmtNum(session.totals.count)});
      output.setAttribute('aria-label',output.title);
    };
    try {
      await SidecarStreams.watchZaps({item,session,pool:active,signal:controller.signal,sources:SidecarStreams.zapSources(item,relays),
        verify:NostrTools.verifyEvent,request:fetch,current,onState:paint,
        onReceipts:(state,animate)=>{window.dispatchEvent(new CustomEvent('sidecar-stream-zaps'));paint(state,animate);},
        schedule:(fn,ms)=>{zapHistoryTimer=setTimeout(fn,ms);}});
    } catch (_) {
      active.destroy();if(!current())return;
      if(attempt<2)zapRetryTimer=setTimeout(()=>{zapRetryTimer=null;if(current())watchZaps(item,run,attempt+1);},[2000,5000][attempt]);
    }
  }
  function play(url, label, host, item) {
    if (!enabled || isLocked()) return;
    url = SidecarStreams.httpsUrl(url);
    if (!url) {
      // A correction, not a state: it must not keep the title of a stream that is playing fine
      // covered, so it clears itself.
      const text = t('Enter an HTTPS stream URL.');
      message(text);
      setTimeout(() => { if (messageEl.textContent === text) message(''); }, 4000);
      return;
    }
    clearTimeout(feedCloseTimer); directory.classList.remove('is-open','is-closing');
    stop(); root.append(directory); directory.classList.remove('stream-idle-directory'); const run = generation;
    playingUrl = url;
    selectedHost = host || null; selectedEvent = item || null;
    if (item && host) watchZaps(item, run);
    if (host) {
      const npub = NostrTools.nip19.npubEncode(host);
      const fallbackName = SidecarStreams.cocktailName(host);
      document.getElementById('stream-info').hidden = false;
      document.getElementById('stream-host').href = 'https://primal.net/p/' + npub;
      document.getElementById('stream-host-name').textContent = profileImages.get(host)?.name || fallbackName;
      const avatar = document.getElementById('stream-host-image'); avatar.hidden = true;
      avatar.onload = () => { if (run === generation) avatar.hidden = false; };
      avatar.onerror = () => { avatar.hidden = true; };
      profileImage(host, item?.relays).then(picture => {
        if (run !== generation) return;
        document.getElementById('stream-host-name').textContent = profileImages.get(host)?.name || fallbackName;
        paintZapRoute();
        if (picture || item?.image) avatar.src = picture || item.image;
        // A host nothing answered for gets one more ask once the miss has expired. updatePlayingProfile
        // puts the name and picture in place if it finds them.
        if (!picture && !profileImages.get(host)?.name) setTimeout(() => { if (run === generation) profileImage(host, item?.relays); }, PROFILE_MISS_MS + 500);
      });
      const viewers = document.getElementById('stream-viewers');
      viewers.hidden = item?.status === 'ended' || item?.viewers == null;
      if (!viewers.hidden) {
        viewers.textContent = SidecarI18n.fmtNum(item.viewers);
        viewers.title = t('Reported viewers');
        viewers.setAttribute('aria-label',t('Reported viewers: {{count}}', { count: SidecarI18n.fmtNum(item.viewers) }));
      }
    }

    root.querySelector('.stream-live-label').textContent = item?.status === 'ended' ? t('Replay') : t('Live');
    root.classList.toggle('stream-replay', item?.status === 'ended');
    selected = true; document.getElementById('stream-stop').hidden = false; video.hidden = false; root.classList.add('stream-playing'); expand.hidden = false;
    title.textContent = label || t('Untitled livestream'); title.setAttribute('title',title.textContent); details?.set({...item,title:title.textContent}); measureTitle(); message(t('Connecting…')); directory.hidden = true; setFeedExpanded(false); disconnect();
    syncVisibility();
    const begin = () => { if (run !== generation || !enabled) return; return video.play().catch(() => { if (run === generation) message(t('Press Play to start watching.')); }); };
    const isHls = !/\.(mp4|webm|ogv)(?:[?#]|$)/i.test(url);
    if (!isHls) { video.src = url; begin(); return; }
    loadHls().then((loaded) => {
      if (run !== generation) return;
      if (loaded && Hls.isSupported()) {
        hls = new Hls({ enableWorker: false, backBufferLength: 15, maxBufferLength: 20 });
        hls.on(Hls.Events.ERROR, (_, data) => { if (run === generation && data.fatal) message(t('Stream unavailable. Choose another stream or try again.')); });
        hls.on(Hls.Events.MANIFEST_PARSED, begin);
        hls.loadSource(url); hls.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url; begin();
      } else {
        message(loaded ? t('This browser cannot play this stream.') : t('Stream unavailable. Choose another stream or try again.'));
      }
    });
  }
  // THE YULE LOG (yule-core.js): a looping fire in the same player as a stream, for the week up
  // to Christmas. No host, so no zaps or chat; the crackle is made in Web Audio and follows the
  // video's play, pause, volume and mute, so the native controls run both.
  const yule = typeof SidecarYule !== 'undefined' ? SidecarYule : null;
  let yuleCrackle = null, yuleDevDate = null;
  // The bug menu's pretend date (seasons.js now), so the week can be looked at in any month.
  const yuleToday = () => typeof SidecarSeasons !== 'undefined' ? SidecarSeasons.now({ devDate: yuleDevDate }) : new Date();
  function playYule() {
    if (!yule || !yule.inYuleWeek(yuleToday()) || !enabled || isLocked()) return;
    play(yule.VIDEO_URL, t('Yule log'), null, null);
    if (!selected) return;
    video.loop = true;
    root.classList.add('stream-yule');
    root.querySelector('.stream-live-label').textContent = t('Fireside');
    yuleCrackle = yuleCrackle || yule.createCrackle();
    syncYuleCrackle();
  }
  function syncYuleCrackle() {
    // While the fire burns, the topbar's broadcast mast becomes a glowing flame (streams.css).
    const burning = root.classList.contains('stream-yule') && !video.paused && !video.ended;
    syncEntryStreaming();
    if (!yuleCrackle) return;
    if (!burning) { yuleCrackle.stop(); return; }
    yuleCrackle.setVolume(video.muted ? 0 : video.volume);
    if (!yuleCrackle.running) yuleCrackle.start();
  }
  for (const type of ['play', 'playing', 'pause', 'volumechange', 'ended']) video.addEventListener(type, syncYuleCrackle);
  window.addEventListener('sidecar-play-yule', () => playYule());
  // WATCH IN A TAB (watch.html). The panel cannot go fullscreen: Chrome's side panel has none
  // to give, so the button is hidden (streams.css), and Firefox's sidebar shows it and refuses.
  // So the video moves to a tab dressed like the expanded composer, where the browser's own
  // controls do fullscreen and picture-in-picture. Handed over in storage.session, which only
  // the extension's pages can read; a watch tab already open takes it and comes forward rather
  // than a second one opening. The panel stops its own player once it has handed over, so one
  // thing plays at a time, and a replay, a video or the fire picks up where it was.
  const WATCH_REQUEST_KEY = 'sidecar_watch_request';
  function findWatchTab() {
    if (typeof BroadcastChannel !== 'function') return Promise.resolve(null);
    return new Promise((resolve) => {
      const channel = new BroadcastChannel('sidecar-watch');
      const done = (value) => { clearTimeout(timer); channel.close(); resolve(value); };
      const timer = setTimeout(() => done(null), 300);
      channel.addEventListener('message', (e) => {
        if (e.data && e.data.type === 'here' && Number.isInteger(e.data.tabId)) done(e.data);
      });
      channel.postMessage({ type: 'ping' });
    });
  }
  let watchHandoff = false;
  async function watchInTab() {
    if (watchHandoff || !selected || musicMode || radioMode || !playingUrl || !enabled || isLocked()) return;
    watchHandoff = true;
    try {
      const kind = root.classList.contains('stream-yule') ? 'yule'
        : selectedEvent ? (selectedEvent.status === 'ended' ? 'replay' : 'live')
        // A typed address: a file has an end, a stream does not.
        : Number.isFinite(video.duration) ? 'video' : 'live';
      // A live stream joins at the live edge; anything with an end (a replay, a file, the fire)
      // carries its place.
      const position = kind !== 'live' && Number.isFinite(video.duration) ? video.currentTime : 0;
      const hostLink = document.getElementById('stream-host');
      const avatar = document.getElementById('stream-host-image');
      const request = {
        id: (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random(),
        url: playingUrl,
        kind,
        title: title.textContent,
        hostName: selectedHost ? document.getElementById('stream-host-name').textContent : '',
        hostHref: selectedHost && hostLink ? hostLink.href : '',
        hostPicture: selectedHost && avatar && !avatar.hidden ? avatar.src : '',
        position,
        // A stream's chat goes with it: its address and the relays it names, the tab's
        // chat reads and writes it there (watch-chat.js), and its host, whose zaps the
        // chat shows. A typed address and the fire have none.
        chat: (kind === 'live' || kind === 'replay') && /^30311:[a-f0-9]{64}:/.test(selectedEvent?.key || '')
          ? { address: selectedEvent.key, relays: (selectedEvent.relays || []).filter((u) => typeof u === 'string' && /^wss:\/\/[^\s"'<>\\]{1,200}$/i.test(u)).slice(0, 6),
            ...(/^[a-f0-9]{64}$/.test(selectedHost || '') ? { host: selectedHost } : {}),
            // The head's viewers until the tab reads the event itself, and the version a zap names.
            id: selectedEvent.id, viewers: selectedEvent.viewers, status: selectedEvent.status }
          : null,
        at: Date.now(),
      };
      try { await chrome.storage.session.set({ [WATCH_REQUEST_KEY]: request }); }
      catch (_) { message(t('Could not open a tab. Try again.')); return; }
      const open = await findWatchTab();
      if (open) {
        chrome.tabs.update(open.tabId, { active: true }, () => { void chrome.runtime.lastError; });
        if (Number.isInteger(open.windowId)) chrome.windows?.update(open.windowId, { focused: true }, () => { void chrome.runtime.lastError; });
      } else {
        const created = await new Promise((resolve) => {
          try { chrome.tabs.create({ url: chrome.runtime.getURL('watch.html') }, (tab) => { void chrome.runtime.lastError; resolve(tab || null); }); }
          catch (_) { resolve(null); }
        });
        if (!created) { message(t('Could not open a tab. Try again.')); return; }
      }
      stop(); disconnect(); directory.hidden = true; setFeedExpanded(false);
    } finally { watchHandoff = false; }
  }
  watchTab?.addEventListener('click', () => { watchInTab(); });
  // Trusted only while the tab it names is there: a tab that crashed never cleared its flag,
  // and that flag must not light the icon until the browser restarts.
  const WATCH_PLAYING_KEY = 'sidecar_watch_playing';
  let tabPlayingRead = 0;
  async function readTabPlaying(raw) {
    const run = ++tabPlayingRead;
    let next = null;
    if (raw && typeof raw === 'object' && raw.playing === true && Number.isInteger(raw.tabId)) {
      const alive = await new Promise((resolve) => {
        try { chrome.tabs.get(raw.tabId, (tab) => { void chrome.runtime.lastError; resolve(!!tab); }); } catch (_) { resolve(false); }
      });
      if (alive) next = { tabId: raw.tabId, kind: typeof raw.kind === 'string' ? raw.kind : null };
      else Promise.resolve(chrome.storage.session.remove(WATCH_PLAYING_KEY)).catch(() => {});
    }
    if (run !== tabPlayingRead) return;
    tabPlaying = next;
    syncEntryStreaming();
  }
  if (typeof chrome !== 'undefined' && chrome.storage?.session && chrome.storage.onChanged) {
    Promise.resolve(chrome.storage.session.get(WATCH_PLAYING_KEY)).then((got) => readTabPlaying(got && got[WATCH_PLAYING_KEY]), () => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'session' && changes[WATCH_PLAYING_KEY]) readTabPlaying(changes[WATCH_PLAYING_KEY].newValue);
    });
    // A tab closed without its page saying so: the flag goes with it.
    chrome.tabs?.onRemoved?.addListener((tabId) => {
      if (tabPlaying && tabPlaying.tabId === tabId) { tabPlaying = null; syncEntryStreaming(); Promise.resolve(chrome.storage.session.remove(WATCH_PLAYING_KEY)).catch(() => {}); }
    });
  }
  // Firefox's player keeps a fullscreen button the sidebar refuses. A refused fullscreen of
  // this video means someone asked for it, so they get the tab where it works.
  document.addEventListener?.('fullscreenerror', (e) => {
    if (e.target === video || e.target === document) watchInTab();
  });
  // The card at the top of the Live list, built once and shown only in the week.
  let yuleCard = null;
  function paintYuleCard() {
    const show = !!yule && yule.inYuleWeek(yuleToday()) && !savedOnly && category === 'live' && !detailItem && streamFilter !== 'rooms';
    if (!show) { if (yuleCard) yuleCard.hidden = true; return; }
    if (!yuleCard) {
      yuleCard = document.createElement('button');
      yuleCard.type = 'button'; yuleCard.className = 'stream-yule-card';
      const glyph = document.createElement('span'); glyph.className = 'stream-yule-glyph'; glyph.setAttribute('aria-hidden', 'true'); glyph.textContent = yule.cardGlyph();
      const copy = document.createElement('span'); copy.className = 'stream-yule-copy';
      const name = document.createElement('span'); name.className = 'stream-yule-title'; name.textContent = t('Yule log');
      const note = document.createElement('span'); note.className = 'stream-yule-note'; note.textContent = t('A crackling fire, through Christmas Day');
      copy.append(name, note); yuleCard.append(glyph, copy);
      yuleCard.addEventListener('click', playYule);
    }
    if (yuleCard.nextSibling !== list) list.before(yuleCard);
    yuleCard.hidden = false;
  }
  // hls.js is 1.65 MB and only a stream needs it, so it is injected on the first HLS play
  // instead of loading with the panel (the jsqr pattern in sidepanel.js). Resolves true or
  // false and never rejects; a failed load clears the memo so the next play tries again.
  let hlsPromise = null;
  function loadHls() {
    if (typeof Hls !== 'undefined') return Promise.resolve(true);
    if (hlsPromise) return hlsPromise;
    hlsPromise = new Promise((resolve) => {
      const tag = document.createElement('script');
      tag.src = 'hls.js';
      tag.onload = () => { const ok = typeof Hls !== 'undefined'; if (!ok) hlsPromise = null; resolve(ok); };
      tag.onerror = () => { hlsPromise = null; tag.remove(); resolve(false); };
      document.head.appendChild(tag);
    });
    return hlsPromise;
  }
  video.addEventListener('enterpictureinpicture', () => {
    root.classList.add('stream-pip'); layout();
  });
  video.addEventListener('leavepictureinpicture', () => {
    root.classList.remove('stream-pip'); layout();
  });
  video.addEventListener('play', syncEntryStreaming);
  video.addEventListener('playing', () => { message(''); syncEntryStreaming(); });
  video.addEventListener('pause', syncEntryStreaming);
  video.addEventListener('ended', syncEntryStreaming);
  video.addEventListener('waiting', () => { if (selected) message(t('Buffering…')); });
  video.addEventListener('error', () => { syncEntryStreaming(); if (selected && !musicMode) message(t('Stream unavailable. Choose another stream or try again.')); });

  const musicArt = document.getElementById('stream-music-art');
  const musicPrevBtn = document.getElementById('stream-music-prev');
  const musicPlayBtn = document.getElementById('stream-music-play');
  const musicNextBtn = document.getElementById('stream-music-next');
  const musicBackBtn = document.getElementById('stream-music-back');
  const musicForwardBtn = document.getElementById('stream-music-forward');
  const musicRateBtn = document.getElementById('stream-music-rate');
  const musicDeckFavoriteBtn = document.getElementById('stream-music-favorite');
  const musicDeckJukeboxBtn = document.getElementById('stream-music-jukebox');
  const musicStatusRow = document.getElementById('stream-music-status');
  const musicSourceBadge = document.getElementById('stream-music-source');
  const musicBadge = document.getElementById('stream-music-badge');
  const musicOpenLink = document.getElementById('stream-music-open');
  const musicProgressRow = musicDeck?.querySelector('.stream-music-progress') || null;
  const musicElapsed = document.getElementById('stream-music-elapsed');
  const musicSeek = document.getElementById('stream-music-seek');
  const musicDuration = document.getElementById('stream-music-duration');
  const radioLiveRow = document.getElementById('stream-radio-live');
  const radioMetaEl = document.getElementById('stream-radio-meta');
  const musicArtWell = musicArt?.parentElement || null;
  let deckMonogramEl = null;

  function setDeckMonogram(text) {
    if (!musicArtWell) return;
    const clean = String(text || '').trim();
    if (!clean) {
      musicArtWell.classList.remove('has-monogram');
      if (deckMonogramEl) deckMonogramEl.hidden = true;
      return;
    }
    if (!deckMonogramEl) {
      deckMonogramEl = document.createElement('span');
      deckMonogramEl.className = 'stream-radio-monogram';
      musicArtWell.insertBefore(deckMonogramEl, musicArt || null);
    }
    deckMonogramEl.textContent = clean;
    deckMonogramEl.setAttribute('data-len', String([...clean].length));
    deckMonogramEl.hidden = false;
    musicArtWell.classList.add('has-monogram');
  }

  function favoriteHeartIcon(filled) {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('fill', filled ? 'currentColor' : 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '2');
    icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('stroke-linejoin', 'round');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z');
    icon.append(path);
    return icon;
  }

  function syncMusicFavoriteBtn() {
    if (!musicDeckFavoriteBtn) return;
    if (!musicMode) {
      musicDeckFavoriteBtn.hidden = true;
      musicDeckFavoriteBtn.setAttribute('aria-pressed', 'false');
      return;
    }
    let canFavorite = false;
    let isFav = false;
    if (radioMode && radioStation && radioCore) {
      canFavorite = true;
      isFav = Boolean(radioCore.findMatchingStation(radioStation, savedRadioStations));
    } else if (!radioMode && selectedEvent && musicCore && !selectedEvent.isPreview) {
      canFavorite = true;
      isFav = musicCore.isFavoriteTrack(favoriteTracks, selectedEvent);
    }
    musicDeckFavoriteBtn.hidden = !canFavorite;
    musicDeckFavoriteBtn.setAttribute('aria-pressed', String(isFav));
    const label = isFav ? t('Remove from favorites') : t('Add to favorites');
    musicDeckFavoriteBtn.setAttribute('aria-label', label);
    musicDeckFavoriteBtn.title = label;
  }

  function wavlakeLogoIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'stream-wavlake-logo');
    svg.setAttribute('viewBox', '8 16 112 96');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const bar = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    bar.setAttribute('d', 'M9 19h24v79a12 12 0 0 1-24 0V19z');
    const wave = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    wave.setAttribute('d', 'M39 47h24v22l22-22h34L59.49 106.49A12 12 0 0 1 39 98V47z');
    svg.append(bar, wave);
    return svg;
  }

  function buildWavlakeBadge({ iconOnly = false } = {}) {
    const badge = document.createElement('span');
    badge.className = iconOnly ? 'stream-wavlake-badge is-icon-only' : 'stream-wavlake-badge';
    badge.title = t('Supplied by Wavlake');
    badge.setAttribute('aria-label', t('Supplied by Wavlake'));
    badge.append(wavlakeLogoIcon());
    if (!iconOnly) {
      const label = document.createElement('span');
      label.textContent = 'Wavlake';
      badge.append(label);
    }
    return badge;
  }

  function formatMusicTime(seconds) {
    if (musicCore) return musicCore.formatDuration(seconds) || '0:00';
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  }

  function hydrateFavoriteTrack(track) {
    return (musicModel && track?.key && musicModel.tracks.get(track.key)) || track;
  }

  function jukeboxCandidates() {
    if (jukeboxFavorites || musicFavoritesOnly) {
      return musicCore
        ? musicCore.filterFavoriteTracks(favoriteTracks, musicFavoritesOnly ? favoritesQuery : '').map(hydrateFavoriteTrack)
        : [];
    }
    if (!musicModel) return [];
    const authors = musicSubFilter === 'following' && musicFollows ? musicFollows : null;
    return musicModel.listTracks({ freeOnly: true, genres: musicGenres, minDuration: musicMinDuration, authors });
  }

  function buildJukeboxQueue(anchorTrack = null) {
    if (!musicCore) return anchorTrack ? [anchorTrack] : [];
    const exclude = new Set(jukeboxHistory);
    if (anchorTrack?.key) exclude.add(anchorTrack.key);
    let shuffled = musicCore.shuffleTracks(jukeboxCandidates(), { excludeKeys: exclude });
    if (anchorTrack?.key) {
      shuffled = shuffled.filter(t => t.key !== anchorTrack.key);
      return [anchorTrack, ...shuffled];
    }
    if (shuffled.length > 1 && selectedEvent?.key && shuffled[0].key === selectedEvent.key) {
      shuffled.push(shuffled.shift());
    }
    return shuffled;
  }

  // One pill sums up what the jukebox draws from; the list below holds the editable chips.
  let musicBadgePill = null;
  function jukeboxGenrePill() {
    if (musicBadgePill) return musicBadgePill;
    musicBadgePill = document.createElement('button');
    musicBadgePill.type = 'button';
    musicBadgePill.className = 'stream-music-genre-pill';
    musicBadgePill.addEventListener('click', openJukeboxGenres);
    return musicBadgePill;
  }
  function openJukeboxGenres() {
    if (directory.hidden || !directory.classList.contains('is-open')) toggleFeed();
    if (directory.hidden) return;
    // Favorites, a release or saved streams sit on the Music tab too, but hide the genre filter.
    const tab = filters.querySelector('[data-category="music"]');
    if (tab && (currentTab() !== 'music' || musicFavoritesOnly || musicReleaseDetail || savedOnly)) tab.click();
    if (jukeboxFavorites || !musicGenreBtn) return;
    if (!musicGenrePanelOpen) { setGenrePanelOpen(true); paintGenrePicker(); }
    musicGenreBtn.focus({ preventScroll: true });
  }

  function syncMusicStatusRow() {
    const wasHidden = musicStatusRow ? musicStatusRow.hidden : (musicBadge ? musicBadge.hidden : true);
    const showTrackStatus = musicMode && !radioMode && !podcastMode;
    const showWavlake = showTrackStatus && !!selectedEvent?.wavlakeHosted;
    const showJukebox = showTrackStatus && jukeboxMode;
    if (musicSourceBadge) {
      if (showWavlake) {
        if (!musicSourceBadge.childNodes.length) {
          musicSourceBadge.append(wavlakeLogoIcon());
          const label = document.createElement('span');
          label.textContent = 'Wavlake';
          musicSourceBadge.append(label);
        }
        musicSourceBadge.title = t('Supplied by Wavlake');
        musicSourceBadge.hidden = false;
      } else {
        musicSourceBadge.hidden = true;
      }
    }
    if (musicDeckJukeboxBtn) {
      musicDeckJukeboxBtn.hidden = !showTrackStatus;
    }
    const labels = showJukebox && !jukeboxFavorites && musicCore
      ? [...musicGenres].map(g => musicCore.formatGenreLabel(g)).filter(Boolean)
      : [];
    const pillText = !showJukebox ? ''
      : jukeboxFavorites ? t('Favorites')
      : labels.length === 1 ? labels[0]
      : labels.length ? tn('{{count}} genre', '{{count}} genres', labels.length)
      : t('All genres');
    const pillTitle = labels.length > 1 ? labels.join(', ') : pillText;
    const nextSig = showTrackStatus ? `${showWavlake ? 1 : 0}|${showJukebox ? 1 : 0}|${pillText}|${pillTitle}` : '';
    if (musicStatusRow) {
      musicStatusRow.hidden = !showTrackStatus;
    }
    if (musicBadge) {
      if (showJukebox) {
        const pill = jukeboxGenrePill();
        pill.textContent = pillText;
        pill.title = pillTitle;
        pill.setAttribute('aria-controls', 'stream-music-genre-panel');
        if (pill.parentNode !== musicBadge) musicBadge.replaceChildren(pill);
        musicBadge.hidden = false;
      } else {
        musicBadge.replaceChildren();
        musicBadge.hidden = true;
      }
    }
    if (musicStatusRow && (wasHidden !== musicStatusRow.hidden || nextSig !== musicStatusSig)) {
      layout();
    }
    musicStatusSig = nextSig;
  }

  function syncJukeboxUi() {
    const label = jukeboxMode ? t('Stop jukebox') : t('Jukebox mode');
    if (musicDeckJukeboxBtn) {
      musicDeckJukeboxBtn.setAttribute('aria-pressed', String(jukeboxMode));
      musicDeckJukeboxBtn.setAttribute('aria-label', label);
      musicDeckJukeboxBtn.title = label;
    }
    // The list's button is icon-only and a toggle: its name stays put and aria-pressed says it is on.
    if (musicJukeboxBtn) {
      musicJukeboxBtn.setAttribute('aria-pressed', String(jukeboxMode));
      musicJukeboxBtn.setAttribute('aria-label', t('Jukebox mode'));
      musicJukeboxBtn.title = t('Jukebox mode');
    }
    syncMusicStatusRow();
  }

  function refreshJukeboxUpcoming() {
    if (!jukeboxMode || !musicMode || radioMode || !selectedEvent) return;
    const nextQueue = buildJukeboxQueue(selectedEvent);
    if (nextQueue.length) {
      musicQueue = nextQueue;
      musicQueueIndex = 0;
    }
    syncJukeboxUi();
    paintMusicTransport();
  }

  function startJukebox(fromDirectory = false, { favorites = false } = {}) {
    if (!enabled || isLocked() || !musicCore) return;
    directoryError('');
    jukeboxMode = true;
    jukeboxFavorites = Boolean(favorites || (fromDirectory && musicFavoritesOnly));
    jukeboxErrors = 0;
    const canKeepCurrent = !fromDirectory && !jukeboxFavorites && musicMode && !radioMode && selectedEvent && !selectedEvent.isPreview;
    const queue = buildJukeboxQueue(canKeepCurrent ? selectedEvent : null);
    if (canKeepCurrent) {
      musicQueue = queue.length ? queue : [selectedEvent];
      musicQueueIndex = 0;
      jukeboxPending = false;
      recordJukeboxGenres();
      syncJukeboxUi();
      paintMusicTransport();
      return;
    }
    if (queue.length) {
      jukeboxPending = false;
      recordJukeboxGenres();
      playMusic(queue[0], queue, { keepJukebox: true, fromJukebox: true });
      return;
    }
    if (!jukeboxFavorites && (musicLoading || musicGenreLoading || !musicLoaded)) {
      jukeboxPending = true;
      syncJukeboxUi();
      directoryError(t('Loading jukebox…'));
      if (!musicPool) discoverMusic();
      else if (musicGenres.size) { for (const g of musicGenres) loadMusicGenre(g); }
      return;
    }
    jukeboxMode = false;
    jukeboxFavorites = false;
    jukeboxPending = false;
    syncJukeboxUi();
    directoryError(t('No tracks match the current filters.'));
  }

  function stopJukebox() {
    jukeboxMode = false;
    jukeboxFavorites = false;
    jukeboxPending = false;
    jukeboxErrors = 0;
    syncJukeboxUi();
    paintMusicTransport();
  }

  function maybeStartPendingJukebox() {
    if (!jukeboxPending || !jukeboxMode || !enabled || isLocked()) return;
    const queue = buildJukeboxQueue();
    if (queue.length) {
      jukeboxPending = false;
      directoryError('');
      recordJukeboxGenres();
      playMusic(queue[0], queue, { keepJukebox: true, fromJukebox: true });
    } else if (!musicLoading && !musicGenreLoading) {
      jukeboxMode = false;
      jukeboxFavorites = false;
      jukeboxPending = false;
      syncJukeboxUi();
      directoryError(t('No tracks match the current filters.'));
    }
  }

  function paintMusicTransport() {
    if (!musicMode) return;
    const playing = audio && !audio.paused && !audio.ended;
    root.classList.toggle('stream-audio-playing', !!playing);
    if (musicPlayBtn) {
      const label = playing ? t('Pause') : t('Play');
      musicPlayBtn.setAttribute('aria-label', label);
      musicPlayBtn.title = label;
    }
    if (podcastMode) { paintPodcastRate(); return; }
    if (radioMode) {
      if (musicPrevBtn) musicPrevBtn.disabled = !(radioQueueIndex > 0);
      if (musicNextBtn) musicNextBtn.disabled = !(radioQueueIndex >= 0 && radioQueueIndex + 1 < radioQueue.length);
      return;
    }
    if (musicPrevBtn) musicPrevBtn.disabled = !(musicQueueIndex > 0 || (audio && Number.isFinite(audio.currentTime) && audio.currentTime > 3));
    if (musicNextBtn) musicNextBtn.disabled = !(jukeboxMode || (musicQueueIndex >= 0 && musicQueueIndex + 1 < musicQueue.length));
  }

  function paintMusicProgress() {
    if (!musicMode || !audio) return;
    if (radioMode) { paintMusicTransport(); return; }
    const cur = Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration
      : (selectedEvent?.duration || podcastEpisode?.duration || 0);
    if (musicElapsed) musicElapsed.textContent = formatMusicTime(cur);
    if (musicDuration) musicDuration.textContent = formatMusicTime(dur);
    if (musicSeek && !musicSeeking) {
      musicSeek.max = String(Math.max(0, Math.floor(dur)));
      musicSeek.value = String(Math.min(Math.floor(dur || cur), Math.floor(cur)));
      paintSeekFill();
    }
    paintMusicTransport();
  }

  function stepMusicQueue(delta) {
    if (!musicMode) return;
    // An episode has no next track: previous and next (the media keys, a headset's double tap)
    // skip back and forward in it, as podcast players do.
    if (podcastMode) { skipPodcast(delta < 0 ? -PODCAST_BACK : PODCAST_FORWARD); return; }
    if (radioMode) {
      const nextIdx = radioQueueIndex + delta;
      if (nextIdx >= 0 && nextIdx < radioQueue.length) {
        playRadioStation(radioQueue[nextIdx], radioQueue, { queueStep: true });
      }
      return;
    }
    if (delta < 0 && audio && Number.isFinite(audio.currentTime) && audio.currentTime > 3) {
      audio.currentTime = 0;
      paintMusicProgress();
      return;
    }
    const nextIndex = musicQueueIndex + delta;
    if (nextIndex >= 0 && nextIndex < musicQueue.length) {
      playMusic(musicQueue[nextIndex], musicQueue, { keepJukebox: jukeboxMode, fromJukebox: jukeboxMode, queueStep: true });
      return;
    }
    if (delta > 0 && jukeboxMode) {
      const nextBatch = buildJukeboxQueue();
      if (nextBatch.length) {
        playMusic(nextBatch[0], nextBatch, { keepJukebox: true, fromJukebox: true, queueStep: true });
      }
    }
  }

  // Stopping hands the media keys and the browser's media hub back to the page's own element:
  // the music handlers above do nothing outside music, so left in place they swallowed play and
  // pause for a livestream or the Yule log played next, and the hub kept the old track's art.
  function clearMediaSession() {
    if (typeof navigator === 'undefined' || !navigator.mediaSession) return;
    try { navigator.mediaSession.playbackState = 'none'; } catch (_) {}
    try { navigator.mediaSession.metadata = null; } catch (_) {}
    for (const action of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward']) {
      try { navigator.mediaSession.setActionHandler(action, null); } catch (_) {}
    }
  }
  function updateMediaSession(track) {
    if (typeof navigator === 'undefined' || !navigator.mediaSession) return;
    try {
      if (typeof MediaMetadata === 'function') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title || track.name || t('Untitled track'),
          artist: track.artist || (radioMode ? t('Radio') : ''),
          album: track.album || '',
          artwork: track.image ? [{ src: track.image }] : [],
        });
      }
      navigator.mediaSession.setActionHandler('play', () => { if (musicMode && audio) audio.play().catch(() => {}); });
      navigator.mediaSession.setActionHandler('pause', () => { if (musicMode && audio) audio.pause(); });
      navigator.mediaSession.setActionHandler('previoustrack', () => stepMusicQueue(-1));
      navigator.mediaSession.setActionHandler('nexttrack', () => stepMusicQueue(1));
      navigator.mediaSession.setActionHandler('seekto', radioMode ? null : (details) => {
        if (!musicMode || radioMode || !audio || !Number.isFinite(details?.seekTime)) return;
        audio.currentTime = Math.max(0, details.seekTime);
        paintMusicProgress();
      });
    } catch (_) {}
    // Skip back and forward exist for episodes only; elsewhere they are handed back.
    for (const [action, seconds] of [['seekbackward', -PODCAST_BACK], ['seekforward', PODCAST_FORWARD]]) {
      try {
        navigator.mediaSession.setActionHandler(action, podcastMode
          ? (details) => skipPodcast(Math.sign(seconds) * (Number(details?.seekOffset) > 0 ? Number(details.seekOffset) : Math.abs(seconds)))
          : null);
      } catch (_) {}
    }
  }

  function loadRadioCandidate(run) {
    if (!radioMode || !radioStation || run !== generation || !audio) return;
    const candidates = Array.isArray(radioStation.candidates) && radioStation.candidates.length
      ? radioStation.candidates
      : [radioStation.url];
    const url = candidates[radioCandidateIndex];
    if (!url) {
      message(t('Station unavailable. Choose another station or try again.'));
      return;
    }
    if (radioHls) { radioHls.destroy(); radioHls = null; }
    const begin = () => {
      if (run !== generation || !enabled) return;
      audio.play().catch(() => { if (run === generation) message(t('Press Play to listen.')); });
    };
    const wantsHls = (radioStation.hls && radioCandidateIndex === 0) || (radioCore && radioCore.isHlsUrl(url));
    if (!wantsHls) {
      audio.src = url;
      begin();
      return;
    }
    loadHls().then(loaded => {
      if (run !== generation || !radioMode) return;
      if (loaded && Hls.isSupported()) {
        radioHls = new Hls({ enableWorker: false, backBufferLength: 15, maxBufferLength: 20 });
        radioHls.on(Hls.Events.ERROR, (_, data) => {
          if (run !== generation || !data.fatal) return;
          tryNextRadioCandidate(run);
        });
        radioHls.on(Hls.Events.MANIFEST_PARSED, begin);
        // Timed ID3 metadata, which HLS radio uses to say what is playing.
        if (Hls.Events.FRAG_PARSING_METADATA) radioHls.on(Hls.Events.FRAG_PARSING_METADATA, (_, data) => {
          if (run !== generation || !radioMode || !radioCore) return;
          for (const sample of (data?.samples || [])) {
            const text = radioCore.nowPlayingFromId3(sample?.data, radioStation?.name);
            if (text) { setRadioNowPlaying(text); break; }
          }
        });
        radioHls.loadSource(url);
        radioHls.attachMedia(audio);
      } else if (audio.canPlayType('application/vnd.apple.mpegurl')) {
        audio.src = url;
        begin();
      } else {
        tryNextRadioCandidate(run);
      }
    });
  }

  function tryNextRadioCandidate(run) {
    if (!radioMode || !radioStation || run !== generation) return;
    const candidates = Array.isArray(radioStation.candidates) && radioStation.candidates.length
      ? radioStation.candidates
      : [radioStation.url];
    if (radioCandidateIndex + 1 < candidates.length) {
      radioCandidateIndex++;
      message(t('Trying backup stream…'));
      loadRadioCandidate(run);
    } else {
      message(t('Station unavailable. Choose another station or try again.'));
    }
  }

  // ---- What the station is playing ------------------------------------------------------
  // Two sources, both from the station's own servers: the ID3 tags inside an HLS stream
  // (above, in loadRadioCandidate), and for everything else the Icecast status page on the
  // host the stream comes from, asked every 30 seconds while it plays and the panel is in
  // view. A server without one answers once with an error and is not asked again.
  function resetRadioNowPlaying() {
    if (typeof stopSongDrift === 'function') stopSongDrift();
    clearTimeout(radioNowTimer); radioNowTimer = null;
    radioNowAbort?.abort(); radioNowAbort = null;
    radioNowPlaying = '';
  }
  function paintRadioMeta() {
    if (!radioMetaEl || !radioMode || !radioStation) return;
    const metaText = radioCore ? radioCore.formatStationMeta(radioStation) : '';
    const base = metaText ? t('Live radio · {{details}}', { details: metaText }) : t('Live radio');
    const textEl = radioMetaEl.querySelector('.stream-radio-meta-text') || radioMetaEl;
    const next = radioNowPlaying || base;
    const changed = textEl.textContent !== next;
    textEl.textContent = next;
    // The song is the station's text, in whatever language and direction it was written.
    if (radioNowPlaying) textEl.dir = 'auto'; else textEl.removeAttribute('dir');
    radioMetaEl.title = radioNowPlaying ? [radioNowPlaying, base].join('\n') : base;
    radioMetaEl.classList.toggle('has-now-playing', !!radioNowPlaying);
    if (changed) scheduleSongDrift(1500);
  }

  // A SONG TOO LONG FOR ITS LINE DRIFTS ACROSS, then rests back at the start for 30
  // seconds before it goes again: long enough apart that a station left playing beside
  // your work does not keep pulling at your eye, often enough that a glance catches the
  // rest. Pointing at the line plays it at once. Nothing moves with reduced motion; the
  // tooltip has the whole title either way.
  let songDriftTimer = null, songDriftAnimation = null;
  const SONG_DRIFT_REST = 30000;
  function songMotionAllowed() {
    if (document.documentElement.matches('.reduce-motion,.reduce-balance-motion')) return false;
    try { return !matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return true; }
  }
  function stopSongDrift() {
    clearTimeout(songDriftTimer); songDriftTimer = null;
    songDriftAnimation?.cancel(); songDriftAnimation = null;
    radioMetaEl?.classList.remove('is-drifting');
  }
  function scheduleSongDrift(delay = SONG_DRIFT_REST) {
    stopSongDrift();
    if (!radioMode || !radioNowPlaying) return;
    songDriftTimer = setTimeout(driftSong, delay);
  }
  function driftSong() {
    songDriftTimer = null;
    const textEl = radioMetaEl?.querySelector('.stream-radio-meta-text');
    if (!textEl || !radioMode || !radioNowPlaying || songDriftAnimation) return;
    const playing = audio && !audio.paused;
    if (!playing || document.hidden || !songMotionAllowed() || typeof textEl.animate !== 'function') { scheduleSongDrift(); return; }
    radioMetaEl.classList.add('is-drifting');
    const overflow = Math.ceil(textEl.scrollWidth - radioMetaEl.clientWidth);
    if (overflow <= 2) { radioMetaEl.classList.remove('is-drifting'); return; } // it fits: nothing to do until the song changes
    // The overflow sits on the row's end, whatever direction the song itself is written in.
    const rtl = getComputedStyle(radioMetaEl).direction === 'rtl';
    const travel = rtl ? overflow : -overflow;
    const move = Math.max(2500, (overflow / 30) * 1000);    // about 30px a second
    const hold = 1800;
    const total = move * 2 + hold * 2;
    songDriftAnimation = textEl.animate([
      { transform: 'translateX(0)', offset: 0 },
      { transform: 'translateX(0)', offset: hold / total },
      { transform: `translateX(${travel}px)`, offset: (hold + move) / total },
      { transform: `translateX(${travel}px)`, offset: (hold * 2 + move) / total },
      { transform: 'translateX(0)', offset: 1 },
    ], { duration: total, easing: 'linear' });
    songDriftAnimation.onfinish = () => { songDriftAnimation = null; radioMetaEl.classList.remove('is-drifting'); scheduleSongDrift(); };
  }
  radioLiveRow?.addEventListener('mouseenter', () => { if (!songDriftAnimation) { clearTimeout(songDriftTimer); driftSong(); } });
  function setRadioNowPlaying(text) {
    const clean = radioCore ? radioCore.cleanNowPlaying(text, radioStation?.name) : '';
    if (clean === radioNowPlaying) return;
    radioNowPlaying = clean;
    paintRadioMeta();
    if (radioStation) updateMediaSession(clean
      ? { title: clean, artist: radioStation.name, image: radioStation.image }
      : { title: radioStation.name, artist: radioCore.formatStationMeta(radioStation) || t('Radio'), image: radioStation.image });
    scheduleMusicStatus();
  }
  // A status page that never answered is not asked again while the panel is open. One that has
  // answered before and then misses (a slow moment, a restart) is asked again on the usual beat,
  // and its last song is taken down meanwhile rather than shown, and shared, as if still playing.
  const icecastFailed = new Set(), icecastWorked = new Set();
  function startIcecastPoll(run) {
    if (!radioCore || !radioMode || !radioStation || run !== generation || radioNowTimer || radioNowAbort) return;
    const candidates = Array.isArray(radioStation.candidates) && radioStation.candidates.length ? radioStation.candidates : [radioStation.url];
    const streamUrl = candidates[radioCandidateIndex] || '';
    if (radioCore.isHlsUrl(streamUrl) || radioHls) return;
    const statusUrl = radioCore.icecastStatusUrl(streamUrl);
    if (!statusUrl || icecastFailed.has(statusUrl)) return;
    const poll = async () => {
      radioNowTimer = null;
      if (run !== generation || !radioMode) return;
      if (document.hidden || !audio || audio.paused) { radioNowTimer = setTimeout(poll, 30000); return; }
      const controller = radioNowAbort = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      let ok = false;
      try {
        const res = await fetch(statusUrl, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', headers: { Accept: 'application/json' } });
        // A status page that redirected to a private or local address is not read, the same
        // rule the playlist fetch keeps (radio-core.js resolveStationInput).
        const redirectedAway = res.redirected && res.url && !radioCore.safeRadioUrl(res.url);
        const body = res.ok && !redirectedAway ? await radioCore.readLimitedText(res, 262144) : null;
        if (body != null) {
          const json = JSON.parse(body);
          if (run !== generation) return;
          const text = radioCore.parseIcecastStatus(json, streamUrl, radioStation?.name);
          ok = !!(json && json.icestats);
          setRadioNowPlaying(text);
        }
      } catch (_) {} finally {
        clearTimeout(timeout);
        if (radioNowAbort === controller) radioNowAbort = null;
      }
      if (run !== generation || !radioMode) return;
      if (ok) { icecastWorked.add(statusUrl); radioNowTimer = setTimeout(poll, 30000); return; }
      if (!icecastWorked.has(statusUrl)) { icecastFailed.add(statusUrl); return; }
      setRadioNowPlaying('');
      radioNowTimer = setTimeout(poll, 30000);
    };
    poll();
  }

  // ---- Recently played stations ---------------------------------------------------------
  async function saveRecentRadioStations(next) {
    if (!radioCore) return;
    const clean = (Array.isArray(next) ? next : []).map(radioCore.normalizeSavedStation).filter(Boolean).slice(0, radioCore.MAX_RECENT_STATIONS);
    recentRadioStations = clean;
    radioRecentRevision++;
    try {
      if (savedStorage) await savedStorage.set({ [radioCore.RECENT_STORAGE_KEY]: clean });
      else localStorage.setItem(radioCore.RECENT_STORAGE_KEY, JSON.stringify(clean));
    } catch (_) {}
    if (musicSubFilter === 'stations' && !directory.hidden) paint();
  }
  function recordRecentStation(run) {
    if (!radioCore || !radioStation || run !== generation || radioRecordedRun === run) return;
    radioRecordedRun = run;
    saveRecentRadioStations(radioCore.pushRecentStation(recentRadioStations, radioStation));
  }

  // ---- Volume -----------------------------------------------------------------------------
  // One level for everything the deck plays, kept in this browser.
  const VOLUME_STORAGE_KEY = 'sidecar_audio_volume';
  const musicMuteBtn = document.getElementById('stream-music-mute');
  const musicVolumeBox = musicMuteBtn?.parentElement || null;
  const musicVolume = document.getElementById('stream-music-volume');
  let volumeSaveTimer = null;
  function paintVolume() {
    if (!audio) return;
    const silent = audio.muted || audio.volume === 0;
    if (musicVolume) {
      musicVolume.value = String(Math.round((audio.muted ? 0 : audio.volume) * 100));
      musicVolume.style.setProperty('--range-fill', `${musicVolume.value}%`);
    }
    if (musicMuteBtn) {
      const label = silent ? t('Unmute') : t('Mute');
      musicMuteBtn.setAttribute('aria-pressed', String(silent));
      musicMuteBtn.setAttribute('aria-label', label);
      musicMuteBtn.title = label;
    }
  }
  function saveVolume() {
    clearTimeout(volumeSaveTimer);
    volumeSaveTimer = setTimeout(() => {
      const value = { volume: Math.round((audio?.volume ?? 1) * 100) / 100, muted: !!audio?.muted };
      try {
        if (savedStorage) savedStorage.set({ [VOLUME_STORAGE_KEY]: value }).catch(() => {});
        else localStorage.setItem(VOLUME_STORAGE_KEY, JSON.stringify(value));
      } catch (_) {}
    }, 300);
  }
  function applyStoredVolume(value) {
    if (!audio || !value || typeof value !== 'object') { paintVolume(); return; }
    const v = Number(value.volume);
    if (Number.isFinite(v)) audio.volume = Math.max(0, Math.min(1, v));
    audio.muted = value.muted === true;
    paintVolume();
  }
  musicVolume?.addEventListener('input', () => {
    if (!audio) return;
    const v = Math.max(0, Math.min(100, Number(musicVolume.value) || 0)) / 100;
    audio.volume = v;
    audio.muted = v === 0;
    paintVolume();
    saveVolume();
  });
  musicMuteBtn?.addEventListener('click', () => {
    if (!audio) return;
    if (audio.muted || audio.volume === 0) {
      audio.muted = false;
      if (audio.volume === 0) audio.volume = 0.5;
    } else audio.muted = true;
    paintVolume();
    saveVolume();
  });
  audio?.addEventListener('volumechange', paintVolume);

  // ---- "Share what I'm playing" (NIP-38 music status) ----------------------------------
  // Off unless turned on in Settings. Published once a track or station has played for a
  // few seconds (so skipping through a queue does not publish each one), again when the
  // station's title changes, and refreshed before it expires for as long as it plays.
  // Stopping, or a minute paused, publishes the clear. Every status carries an expiry, so
  // one that cannot be cleared (the panel closed or locked) still ends on its own.
  let statusTimer = null, statusClearTimer = null, statusRefreshTimer = null;
  let statusLast = null; // { pubkey, sig, expiresAt }
  function musicStatusFields() {
    if (!musicMode || !audio || audio.paused) return null;
    if (radioMode && radioStation) {
      const content = radioNowPlaying ? `${radioNowPlaying} · ${radioStation.name}` : radioStation.name;
      return { content, url: radioStation.homepage || '', seconds: 900 };
    }
    if (selectedEvent && !selectedEvent.isPreview) {
      const content = [selectedEvent.title, selectedEvent.artist].filter(Boolean).join(' – ');
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (selectedEvent.duration || 0);
      const left = dur > 0 ? Math.max(0, dur - (audio.currentTime || 0)) : 600;
      return { content, url: selectedEvent.externalUrl || '', address: selectedEvent.key, seconds: Math.ceil(left) + 30 };
    }
    return null;
  }
  function scheduleMusicStatus(delay = 8000) {
    clearTimeout(statusTimer); statusTimer = null;
    if (!musicStatusEnabled) return;
    clearTimeout(statusClearTimer); statusClearTimer = null;
    const run = generation;
    statusTimer = setTimeout(() => { statusTimer = null; if (run === generation) publishMusicStatus(); }, delay);
  }
  async function publishMusicStatus() {
    const bridge = window.SidecarStreamChatAccount;
    const fields = musicStatusFields();
    const pubkey = bridge?.identity()?.pubkey;
    if (!musicStatusEnabled || !fields || !fields.content || !pubkey || typeof bridge.musicStatus !== 'function') return;
    const sig = `${fields.content}\u0000${fields.url || ''}`;
    const now = Math.floor(Date.now() / 1000);
    if (statusLast && statusLast.pubkey === pubkey && statusLast.sig === sig && statusLast.expiresAt - now > 120) return;
    const run = generation;
    try {
      const signed = await bridge.musicStatus(fields, pubkey);
      const exp = Number((signed?.tags || []).find(tag => tag[0] === 'expiration')?.[1]) || 0;
      statusLast = { pubkey, sig, expiresAt: exp };
      // Signing and publishing take seconds. Stopped, switched off, or moved to something
      // else meanwhile: the status just sent is already wrong, so it is taken down at once
      // (a paused one on the usual pause delay) rather than left up until it expires.
      if (!musicStatusEnabled || run !== generation || !musicMode) { clearMusicStatus(); return; }
      if (!audio || audio.paused) { scheduleMusicStatusClear(60000); return; }
      clearTimeout(statusRefreshTimer);
      // A station plays on with no end, so its status is renewed; a track's runs out with it.
      if (exp && radioMode) statusRefreshTimer = setTimeout(() => { if (statusLast?.sig === sig) { statusLast.expiresAt = 0; publishMusicStatus(); } }, Math.max(60, exp - now - 90) * 1000);
    } catch (_) { /* Best effort: a status that fails to publish is not worth an error. */ }
  }
  function scheduleMusicStatusClear(delay) {
    clearTimeout(statusTimer); statusTimer = null;
    clearTimeout(statusClearTimer);
    if (!statusLast) return;
    statusClearTimer = setTimeout(() => {
      statusClearTimer = null;
      if (musicMode && audio && !audio.paused) return;
      clearMusicStatus();
    }, delay);
  }
  async function clearMusicStatus() {
    clearTimeout(statusRefreshTimer); statusRefreshTimer = null;
    const last = statusLast;
    statusLast = null;
    if (!last || last.expiresAt <= Math.floor(Date.now() / 1000)) return;
    const bridge = window.SidecarStreamChatAccount;
    if (bridge?.identity()?.pubkey !== last.pubkey) return; // locked or switched: the expiry ends it
    try { await bridge.musicStatus({ content: '' }, last.pubkey); } catch (_) {}
  }
  function setMusicStatusEnabled(on) {
    const was = musicStatusEnabled;
    musicStatusEnabled = !!on;
    if (was && !musicStatusEnabled) { clearTimeout(statusTimer); statusTimer = null; clearMusicStatus(); }
    else if (!was && musicStatusEnabled && musicMode && audio && !audio.paused) scheduleMusicStatus(1000);
  }

  // ---- Share as note -------------------------------------------------------------------
  function shareText() {
    if (radioMode && radioStation) {
      const line = radioNowPlaying ? `${radioNowPlaying} · ${radioStation.name}` : radioStation.name;
      return [line, radioStation.homepage || ''].filter(Boolean).join('\n');
    }
    if (!selectedEvent || selectedEvent.kind !== 36787) return '';
    let link = selectedEvent.externalUrl || '';
    if (!link && musicCore && NostrTools?.nip19?.naddrEncode) {
      const addr = musicCore.musicAddress(selectedEvent);
      try { if (addr) link = 'nostr:' + NostrTools.nip19.naddrEncode(addr); } catch (_) {}
    }
    return [[selectedEvent.title, selectedEvent.artist].filter(Boolean).join(' – '), link].filter(Boolean).join('\n');
  }
  function canShare() {
    return !!(musicMode && window.SidecarStreamChatAccount?.identity() && typeof window.SidecarStreamChatAccount.compose === 'function' && shareText());
  }
  function shareNowPlaying() {
    const text = shareText();
    if (text && canShare()) window.SidecarStreamChatAccount.compose(text);
  }

  // A station icon under 16px is a tracking pixel or a broken placeholder, not a logo: the
  // monogram shows instead.
  function usableStationImage(img) {
    return (img?.naturalWidth || 0) >= 16 && (img?.naturalHeight || 0) >= 16;
  }
  function radioListOpen() {
    return !directory.hidden && directory.classList.contains('is-open') && directory.classList.contains('stream-idle-directory');
  }
  function playRadioStation(station, queue, opts = {}) {
    // A step through the queue (next, previous, the end of a track) still works behind the
    // lock: the deck stays on the lock screen, and public audio needs no key.
    if (!enabled || (isLocked() && !opts.queueStep) || !station || !radioCore) return;
    const candidates = Array.isArray(station.candidates) && station.candidates.length
      ? station.candidates
      : [station.url].filter(Boolean);
    if (!candidates.length) {
      directoryError(t('Station stream unavailable.'));
      return;
    }
    // A RADIO PICK LEAVES AN OPEN LIST OPEN: stations are found by trying several, and
    // tracks by playing through a genre or release, so closing it after each one meant
    // reopening and finding your place every time. A link typed into Open a stream is
    // one deliberate pick, so it still closes the list (closeList).
    const keepList = !opts.closeList && radioListOpen();
    clearTimeout(feedCloseTimer);
    if (!keepList) directory.classList.remove('is-open', 'is-closing');
    stop();
    if (!keepList) { root.append(directory); directory.classList.remove('stream-idle-directory'); }
    const run = generation;
    musicMode = true;
    radioMode = true;
    radioStation = station;
    radioCandidateIndex = 0;
    const cleanQueue = Array.isArray(queue) && queue.length ? queue.slice() : [station];
    radioQueue = cleanQueue;
    radioQueueIndex = Math.max(0, radioQueue.findIndex(s => s.key === station.key));
    selectedHost = null;
    selectedEvent = null;

    const infoBar = document.getElementById('stream-info');
    if (infoBar) infoBar.hidden = false;
    const hostLink = document.getElementById('stream-host');
    if (hostLink) {
      if (station.homepage) hostLink.href = station.homepage;
      else hostLink.removeAttribute('href');
    }
    const metaText = radioCore.formatStationMeta(station);
    const hostName = document.getElementById('stream-host-name');
    if (hostName) {
      let hostFallback = '';
      try { hostFallback = new URL(station.sourceUrl || station.url).hostname; } catch (_) {}
      hostName.textContent = metaText || hostFallback || t('Live radio');
    }
    const avatar = document.getElementById('stream-host-image');
    if (avatar) {
      avatar.hidden = true;
      avatar.onload = () => { if (run === generation) avatar.hidden = !usableStationImage(avatar); };
      avatar.onerror = () => { avatar.hidden = true; };
      if (station.image) avatar.src = station.image; else avatar.removeAttribute('src');
    }
    document.getElementById('stream-viewers').hidden = true;

    setDeckMonogram(radioCore.stationMonogram ? radioCore.stationMonogram(station.name, station.sourceUrl || station.url) : '');
    if (musicArt) {
      musicArt.hidden = true;
      musicArt.onload = () => { if (run === generation) musicArt.hidden = !usableStationImage(musicArt); };
      musicArt.onerror = () => { musicArt.hidden = true; };
      if (station.image) musicArt.src = station.image; else musicArt.removeAttribute('src');
    }
    if (musicOpenLink) {
      if (station.homepage) {
        musicOpenLink.href = station.homepage;
        musicOpenLink.title = t('Open station website');
        musicOpenLink.setAttribute('aria-label', t('Open station website'));
        musicOpenLink.hidden = false;
      } else {
        musicOpenLink.removeAttribute('href');
        musicOpenLink.hidden = true;
      }
    }
    if (musicProgressRow) musicProgressRow.hidden = true;
    if (musicDeckJukeboxBtn) musicDeckJukeboxBtn.hidden = true;
    if (radioLiveRow) radioLiveRow.hidden = false;
    paintRadioMeta();

    const liveLabel = root.querySelector('.stream-live-label');
    if (liveLabel) liveLabel.textContent = t('Radio');
    root.classList.remove('stream-replay');
    root.classList.add('stream-music', 'stream-radio', 'stream-playing');
    selected = true;
    document.getElementById('stream-stop').hidden = false;
    video.hidden = true;
    if (musicDeck) musicDeck.hidden = false;
    expand.hidden = true;
    title.textContent = station.name || t('Radio station');
    title.setAttribute('title', title.textContent);
    details?.set({
      title: station.name,
      summary: [metaText, station.sourceUrl || station.url].filter(Boolean).join('\n'),
      categories: station.tags || [],
      externalUrl: station.homepage || '',
    });
    measureTitle();
    message(t('Connecting…'));
    if (keepList) { setFeedExpanded(true); queueDirectoryPaint(); }
    else { directory.hidden = true; setFeedExpanded(false); disconnect(); }
    syncVisibility();
    syncJukeboxUi();
    syncMusicFavoriteBtn();
    paintMusicTransport();
    updateMediaSession({ title: station.name, artist: metaText || t('Radio'), image: station.image });
    loadRadioCandidate(run);
  }

  // ---- Podcasts: playback ----------------------------------------------------------------
  // An episode plays through the same audio element and deck as a track or a station. Previous
  // and next become skip back and forward, a speed button joins them, and the place is kept.
  function podcastShowFor(ep) {
    return (ep && podcastShows.find(show => show.key === ep.showKey)) || null;
  }
  function playEpisode(ep, queue, opts = {}) {
    if (!enabled || (isLocked() && !opts.queueStep) || !ep || !podcastCore) return;
    // The https address first; an http-only host is the fallback, as Radio does.
    const candidates = podcastCore.mediaCandidates(ep.url);
    if (!candidates.length) { directoryError(t('Episode audio unavailable.')); return; }
    const keepList = !opts.closeList && radioListOpen();
    clearTimeout(feedCloseTimer);
    if (!keepList) directory.classList.remove('is-open', 'is-closing');
    stop();
    if (!keepList) { root.append(directory); directory.classList.remove('stream-idle-directory'); }
    const run = generation;
    const show = podcastShowFor(ep);
    musicMode = true;
    podcastMode = true;
    podcastEpisode = ep;
    podcastCandidates = candidates;
    podcastCandidateIndex = 0;
    podcastResumeAt = podcastCore.resumePoint(podcastPositions[ep.key]);
    selectedHost = null;
    selectedEvent = null;
    const showTitle = show?.title || ep.showTitle || '';
    const showImage = show?.image || ep.showImage || '';
    const image = ep.image || showImage;
    const link = ep.link || show?.link || '';
    document.getElementById('stream-info').hidden = false;
    const hostLink = document.getElementById('stream-host');
    if (show?.link) hostLink.href = show.link; else hostLink.removeAttribute('href');
    document.getElementById('stream-host-name').textContent = showTitle || t('Podcast');
    const avatar = document.getElementById('stream-host-image');
    avatar.hidden = true;
    avatar.onload = () => { if (run === generation) avatar.hidden = false; };
    avatar.onerror = () => { avatar.hidden = true; };
    if (showImage) avatar.src = showImage; else avatar.removeAttribute('src');
    document.getElementById('stream-viewers').hidden = true;
    setDeckMonogram('');
    if (musicArt) {
      musicArt.hidden = true;
      musicArt.onload = () => { if (run === generation) musicArt.hidden = false; };
      musicArt.onerror = () => { musicArt.hidden = true; };
      if (image) musicArt.src = image; else musicArt.removeAttribute('src');
    }
    if (musicOpenLink) {
      if (link) {
        musicOpenLink.href = link;
        musicOpenLink.title = t('Open episode page');
        musicOpenLink.setAttribute('aria-label', t('Open episode page'));
        musicOpenLink.hidden = false;
      } else {
        musicOpenLink.removeAttribute('href');
        musicOpenLink.hidden = true;
      }
    }
    if (musicProgressRow) musicProgressRow.hidden = false;
    if (radioLiveRow) radioLiveRow.hidden = true;
    const liveLabel = root.querySelector('.stream-live-label');
    if (liveLabel) liveLabel.textContent = t('Podcasts');
    root.classList.remove('stream-replay', 'stream-radio');
    root.classList.add('stream-music', 'stream-podcast', 'stream-playing');
    selected = true;
    document.getElementById('stream-stop').hidden = false;
    video.hidden = true;
    if (musicDeck) musicDeck.hidden = false;
    expand.hidden = true;
    title.textContent = ep.title || t('Untitled episode');
    title.setAttribute('title', title.textContent);
    details?.set({ title: ep.title || '', summary: ep.description || '', categories: [], externalUrl: link });
    measureTitle();
    message(t('Connecting…'));
    if (keepList) { setFeedExpanded(true); queueDirectoryPaint(); }
    else { directory.hidden = true; setFeedExpanded(false); disconnect(); }
    syncVisibility();
    syncJukeboxUi();
    syncMusicFavoriteBtn();
    syncPodcastDeck();
    paintMusicProgress();
    updateMediaSession({ title: ep.title || t('Untitled episode'), artist: showTitle, image });
    loadPodcastCandidate(run);
  }
  function loadPodcastCandidate(run) {
    if (!podcastMode || run !== generation || !audio) return;
    const url = podcastCandidates[podcastCandidateIndex];
    if (!url) { message(t('Episode unavailable. Try again later.')); return; }
    // Loading a source resets the speed to the default, so the default is the chosen speed.
    audio.defaultPlaybackRate = podcastRate;
    audio.src = url;
    audio.playbackRate = podcastRate;
    audio.play().catch(() => { if (run === generation) message(t('Press Play to listen.')); });
  }
  function tryNextPodcastCandidate(run) {
    if (!podcastMode || run !== generation) return;
    podcastCandidateIndex++;
    if (podcastCandidateIndex < podcastCandidates.length) { loadPodcastCandidate(run); return; }
    message(t('Episode unavailable. Try again later.'));
  }
  // A saved place is picked up once the episode knows how long it is.
  function applyPodcastResume() {
    if (!podcastMode || !audio || !(podcastResumeAt > 0)) return;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const at = dur ? Math.min(podcastResumeAt, Math.max(0, dur - 5)) : podcastResumeAt;
    podcastResumeAt = 0;
    try { audio.currentTime = at; } catch (_) {}
    paintMusicProgress();
  }
  function skipPodcast(seconds) {
    if (!podcastMode || !audio || !Number.isFinite(audio.currentTime)) return;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Infinity;
    podcastResumeAt = 0;
    audio.currentTime = Math.max(0, Math.min(dur, audio.currentTime + seconds));
    paintMusicProgress();
  }
  function savePodcastPosition(ended = false, { repaint = false } = {}) {
    if (!podcastMode || !podcastEpisode || !podcastCore || !audio) return;
    // Until the saved place is reached the clock still reads 0, and writing that would lose it.
    if (podcastResumeAt > 0 && !ended) return;
    const position = Number(audio.currentTime);
    const prev = podcastPositions[podcastEpisode.key];
    if (!ended && (!Number.isFinite(position) || (position < 1 && !prev))) return;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : podcastEpisode.duration;
    podcastPositions = podcastCore.recordPosition(podcastPositions, podcastEpisode.key, { position, duration, ended });
    podcastLastSave = Date.now();
    podcastPositionsRevision++;
    const value = podcastPositions;
    try {
      if (savedStorage) savedStorage.set({ [podcastCore.POSITIONS_KEY]: value }).catch(() => {});
      else localStorage.setItem(podcastCore.POSITIONS_KEY, JSON.stringify(value));
    } catch (_) { /* The place is kept in memory; the next save tries again. */ }
    // The list is rebuilt when an episode becomes played, or on a pause, when the row's time
    // left is worth bringing up to date; not every ten seconds while it plays.
    if ((repaint || !!value[podcastEpisode.key]?.done !== !!prev?.done) && category === 'podcasts' && !directory.hidden) queueDirectoryPaint();
  }
  function paintPodcastRate() {
    if (!musicRateBtn) return;
    const rate = SidecarI18n.fmtNum(podcastRate);
    musicRateBtn.textContent = t('{{rate}}×', { rate });
    const label = t('Playback speed: {{rate}}×', { rate });
    musicRateBtn.setAttribute('aria-label', label);
    musicRateBtn.title = label;
  }
  function setPodcastRate(rate) {
    podcastRate = podcastCore ? podcastCore.normalizeRate(rate) : 1;
    if (audio && podcastMode) { audio.defaultPlaybackRate = podcastRate; audio.playbackRate = podcastRate; }
    paintPodcastRate();
  }
  function syncPodcastDeck() {
    for (const btn of [musicPrevBtn, musicNextBtn]) if (btn) btn.hidden = podcastMode;
    for (const btn of [musicBackBtn, musicForwardBtn, musicRateBtn]) if (btn) btn.hidden = !podcastMode;
    if (podcastMode) paintPodcastRate();
  }
  for (const [btn, label] of [
    [musicBackBtn, tn('Back {{count}} second', 'Back {{count}} seconds', PODCAST_BACK)],
    [musicForwardBtn, tn('Forward {{count}} second', 'Forward {{count}} seconds', PODCAST_FORWARD)],
  ]) {
    if (btn) { btn.setAttribute('aria-label', label); btn.title = label; }
  }
  musicBackBtn?.addEventListener('click', () => skipPodcast(-PODCAST_BACK));
  musicForwardBtn?.addEventListener('click', () => skipPodcast(PODCAST_FORWARD));
  musicRateBtn?.addEventListener('click', () => {
    if (!podcastMode || !podcastCore) return;
    setPodcastRate(podcastCore.nextRate(podcastRate));
    try {
      if (savedStorage) savedStorage.set({ [podcastCore.RATE_KEY]: podcastRate }).catch(() => {});
      else localStorage.setItem(podcastCore.RATE_KEY, JSON.stringify(podcastRate));
    } catch (_) {}
  });

  function playMusic(track, queue, opts = {}) {
    if (!enabled || (isLocked() && !opts.queueStep) || !track || !musicCore) return;
    if (track.isPreview) {
      const text = t('Preview tracks are not available in this version.');
      if (!directory.hidden) directoryError(text);
      else {
        message(text);
        setTimeout(() => { if (messageEl.textContent === text) message(''); }, 4000);
      }
      return;
    }
    const url = musicCore.httpsUrl(track.url || track.audio);
    if (!url) {
      const text = t('Track audio unavailable.');
      message(text);
      setTimeout(() => { if (messageEl.textContent === text) message(''); }, 4000);
      return;
    }
    const keepJukebox = opts.keepJukebox !== undefined ? !!opts.keepJukebox : jukeboxMode;
    const priorHistory = keepJukebox ? [...jukeboxHistory] : [];
    const priorErrors = keepJukebox ? jukeboxErrors : 0;
    const priorFavorites = keepJukebox ? jukeboxFavorites : false;
    // A RADIO PICK LEAVES AN OPEN LIST OPEN: stations are found by trying several, and
    // tracks by playing through a genre or release, so closing it after each one meant
    // reopening and finding your place every time. A link typed into Open a stream is
    // one deliberate pick, so it still closes the list (closeList).
    const keepList = !opts.closeList && radioListOpen();
    clearTimeout(feedCloseTimer);
    if (!keepList) directory.classList.remove('is-open', 'is-closing');
    // Comments open while a queue moves on stay open, on the next track's comments.
    const keepChat = !!opts.queueStep && document.documentElement.classList.contains('stream-chat-active');
    stop();
    if (!keepList) { root.append(directory); directory.classList.remove('stream-idle-directory'); }
    const run = generation;
    musicMode = true;
    jukeboxMode = keepJukebox;
    jukeboxFavorites = priorFavorites;
    jukeboxErrors = priorErrors;
    if (keepJukebox) {
      for (const k of priorHistory) jukeboxHistory.add(k);
      if (track.key) {
        jukeboxHistory.add(track.key);
        if (jukeboxHistory.size > 200) jukeboxHistory.delete(jukeboxHistory.values().next().value);
      }
    }
    const cleanQueue = Array.isArray(queue) ? queue.filter(x => x && !x.isPreview) : [];
    if (keepJukebox && !opts.fromJukebox) {
      musicQueue = buildJukeboxQueue(track);
      musicQueueIndex = 0;
    } else {
      musicQueue = cleanQueue.length ? cleanQueue.slice() : [track];
      musicQueueIndex = Math.max(0, musicQueue.findIndex(x => x.key === track.key));
    }
    const externalUrl = typeof NostrTools !== 'undefined' && NostrTools.nip19?.naddrEncode
      ? musicCore.wavlakeTrackUrl(track, addr => NostrTools.nip19.naddrEncode(addr))
      : '';
    const enriched = { ...track, externalUrl };
    selectedHost = track.host || null;
    selectedEvent = enriched;
    if (selectedHost) watchZaps(enriched, run);
    if (selectedHost) {
      const npub = NostrTools.nip19.npubEncode(selectedHost);
      const fallbackName = SidecarStreams.cocktailName(selectedHost);
      document.getElementById('stream-info').hidden = false;
      document.getElementById('stream-host').href = 'https://primal.net/p/' + npub;
      document.getElementById('stream-host-name').textContent = track.artist || profileImages.get(selectedHost)?.name || fallbackName;
      const avatar = document.getElementById('stream-host-image'); avatar.hidden = true;
      avatar.onload = () => { if (run === generation) avatar.hidden = false; };
      avatar.onerror = () => { avatar.hidden = true; };
      profileImage(selectedHost, track.relays).then(picture => {
        if (run !== generation) return;
        document.getElementById('stream-host-name').textContent = track.artist || profileImages.get(selectedHost)?.name || fallbackName;
        paintZapRoute();
        if (picture || track.image) avatar.src = picture || track.image;
      });
      document.getElementById('stream-viewers').hidden = true;
    }
    if (musicArt) {
      musicArt.hidden = true;
      musicArt.onload = () => { if (run === generation) musicArt.hidden = false; };
      musicArt.onerror = () => { musicArt.hidden = true; };
      if (track.image) musicArt.src = track.image; else musicArt.removeAttribute('src');
    }
    if (musicOpenLink) {
      if (externalUrl) {
        musicOpenLink.href = externalUrl;
        musicOpenLink.title = t('Open on Wavlake');
        musicOpenLink.setAttribute('aria-label', t('Open on Wavlake'));
        musicOpenLink.hidden = false;
      } else {
        musicOpenLink.removeAttribute('href');
        musicOpenLink.hidden = true;
      }
    }
    if (musicProgressRow) musicProgressRow.hidden = false;
    if (musicDeckJukeboxBtn) musicDeckJukeboxBtn.hidden = false;
    if (radioLiveRow) radioLiveRow.hidden = true;
    const liveLabel = root.querySelector('.stream-live-label');
    if (liveLabel) liveLabel.textContent = t('Music');
    root.classList.remove('stream-replay', 'stream-radio');
    root.classList.add('stream-music', 'stream-playing');
    selected = true;
    document.getElementById('stream-stop').hidden = false;
    video.hidden = true;
    if (musicDeck) musicDeck.hidden = false;
    expand.hidden = true;
    title.textContent = track.title || t('Untitled track');
    title.setAttribute('title', title.textContent);
    details?.set(enriched);
    measureTitle();
    message(t('Connecting…'));
    if (keepList) { setFeedExpanded(true); queueDirectoryPaint(); }
    else { directory.hidden = true; setFeedExpanded(false); disconnect(); }
    syncVisibility();
    if (keepChat) chat?.open();
    syncJukeboxUi();
    syncMusicFavoriteBtn();
    paintMusicProgress();
    updateMediaSession(enriched);
    if (audio) {
      audio.src = url;
      audio.play().catch(() => { if (run === generation) message(t('Press Play to listen.')); });
    }
  }

  if (audio) {
    audio.addEventListener('play', () => {
      if (!musicMode) return;
      paintMusicTransport();
      syncEntryStreaming();
      if (typeof navigator !== 'undefined' && navigator.mediaSession) { try { navigator.mediaSession.playbackState = 'playing'; } catch (_) {} }
    });
    audio.addEventListener('playing', () => {
      if (!musicMode) return;
      jukeboxErrors = 0;
      message('');
      paintMusicTransport();
      syncEntryStreaming();
      if (radioMode) { recordRecentStation(generation); startIcecastPoll(generation); }
      scheduleMusicStatus();
    });
    audio.addEventListener('pause', () => {
      if (!musicMode) return;
      paintMusicTransport();
      syncEntryStreaming();
      if (typeof navigator !== 'undefined' && navigator.mediaSession) { try { navigator.mediaSession.playbackState = 'paused'; } catch (_) {} }
      if (!audio.ended) scheduleMusicStatusClear(60000);
      if (podcastMode && !audio.ended) savePodcastPosition(false, { repaint: true });
    });
    audio.addEventListener('waiting', () => { if (musicMode && selected) message(t('Buffering…')); });
    audio.addEventListener('error', () => {
      syncEntryStreaming();
      if (!musicMode || !selected) return;
      if (radioMode) {
        tryNextRadioCandidate(generation);
        return;
      }
      if (podcastMode) {
        tryNextPodcastCandidate(generation);
        return;
      }
      if (jukeboxMode && jukeboxErrors < 3) {
        jukeboxErrors++;
        message(t('Skipping unavailable track…'));
        stepMusicQueue(1);
        return;
      }
      message(t('Track unavailable. Choose another track or try again.'));
    });
    audio.addEventListener('loadedmetadata', paintMusicProgress);
    audio.addEventListener('loadedmetadata', applyPodcastResume);
    // While an episode plays, its place is kept every ten seconds, so a crash or a closed window
    // loses at most that.
    audio.addEventListener('timeupdate', () => { if (podcastMode && !audio.seeking && Date.now() - podcastLastSave > 10000) savePodcastPosition(); });
    audio.addEventListener('durationchange', paintMusicProgress);
    audio.addEventListener('timeupdate', paintMusicProgress);
    audio.addEventListener('ended', () => {
      syncEntryStreaming();
      if (!musicMode || !selected) return;
      paintMusicTransport();
      if (radioMode) return;
      // An episode that ends is marked played. Nothing plays next on its own: the next episode of
      // a show is a choice, not a queue.
      if (podcastMode) { savePodcastPosition(true); return; }
      // Never cascade through abrupt micro-tracks (<5s).
      const abrupt = Number.isFinite(audio.duration) && audio.duration > 0 && audio.duration < 5;
      if (abrupt && !jukeboxMode) return;
      if (jukeboxMode) {
        if (abrupt) {
          if (jukeboxErrors >= 3) return;
          jukeboxErrors++;
        }
        stepMusicQueue(1);
        return;
      }
      if (musicQueueIndex >= 0 && musicQueueIndex + 1 < musicQueue.length) {
        playMusic(musicQueue[musicQueueIndex + 1], musicQueue, { queueStep: true });
      }
    });
  }
  musicPlayBtn?.addEventListener('click', () => {
    if (!musicMode || !audio) return;
    if (audio.paused || audio.ended) audio.play().catch(() => message(t('Press Play to listen.')));
    else audio.pause();
  });
  musicPrevBtn?.addEventListener('click', () => stepMusicQueue(-1));
  musicNextBtn?.addEventListener('click', () => stepMusicQueue(1));
  musicDeckFavoriteBtn?.addEventListener('click', () => {
    if (!musicMode) return;
    if (radioMode && radioStation && radioCore) {
      const isFav = Boolean(radioCore.findMatchingStation(radioStation, savedRadioStations));
      const next = isFav
        ? radioCore.removeStation(savedRadioStations, radioStation)
        : radioCore.upsertStation(savedRadioStations, radioStation);
      saveRadioStations(next);
      return;
    }
    if (!radioMode && selectedEvent && musicCore && !selectedEvent.isPreview) {
      const isFav = musicCore.isFavoriteTrack(favoriteTracks, selectedEvent);
      const next = isFav
        ? musicCore.removeFavoriteTrack(favoriteTracks, selectedEvent)
        : musicCore.upsertFavoriteTrack(favoriteTracks, selectedEvent);
      saveFavoriteTracks(next);
    }
  });
  musicDeckJukeboxBtn?.addEventListener('click', () => {
    if (!musicMode || radioMode || podcastMode) return;
    if (jukeboxMode) stopJukebox();
    else startJukebox(false);
  });
  // The seek bar draws its own fill (streams.css), so it is told how far along it is.
  function paintSeekFill() {
    if (!musicSeek) return;
    const max = Number(musicSeek.max) || 0;
    musicSeek.style.setProperty('--range-fill', `${max > 0 ? Math.min(100, (Number(musicSeek.value) / max) * 100) : 0}%`);
  }
  musicSeek?.addEventListener('input', () => {
    musicSeeking = true;
    paintSeekFill();
    const sec = Number(musicSeek.value);
    if (musicElapsed && Number.isFinite(sec)) musicElapsed.textContent = formatMusicTime(sec);
  });
  musicSeek?.addEventListener('change', () => {
    const sec = Number(musicSeek.value);
    musicSeeking = false;
    if (musicMode && audio && Number.isFinite(sec)) {
      audio.currentTime = Math.max(0, sec);
      paintMusicProgress();
    }
  });
  window.addEventListener('sidecar-music-seek', (event) => {
    if (!musicMode || !selected || !audio) return;
    const sec = Number(event.detail?.seconds);
    if (!Number.isFinite(sec) || sec < 0) return;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Infinity;
    audio.currentTime = Math.min(dur, sec);
    paintMusicProgress();
  });

  // THE BOLT IS DIMMED FOR SOMEONE WHO CANNOT BE PAID. The zap sheet pays a lightning address
  // (lud16) or a CLINK offer; a profile with neither opened onto no zap at all. Only a profile
  // that has arrived says so: until then the bolt looks as it always has, so a slow relay never
  // makes it flicker. aria-disabled, not disabled, so its tooltip still explains why.
  function profilePayable(content) {
    if (!content || typeof content !== 'object') return false;
    const lud16 = typeof content.lud16 === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(content.lud16.trim());
    const offer = [content.noffer, content.offer, content.clink_offer].some(v => typeof v === 'string' && /^noffer1/i.test(v.trim()));
    return lud16 || offer;
  }
  function paintZapRoute() {
    const bolt = document.getElementById('stream-zap');
    if (!bolt) return;
    const unpayable = !!selectedHost && profileImages.get(selectedHost)?.payable === false;
    bolt.classList.toggle('is-unpayable', unpayable);
    if (unpayable) {
      const label = t('{{name}} has no lightning address', { name: document.getElementById('stream-host-name').textContent || '' });
      bolt.setAttribute('aria-disabled', 'true'); bolt.setAttribute('aria-label', label); bolt.title = label;
    } else {
      bolt.removeAttribute('aria-disabled'); bolt.setAttribute('aria-label', t('Zap streamer')); bolt.title = t('Zap streamer');
    }
  }
  function updatePlayingProfile(host, record, picture) {
    if (selectedHost !== host) return;
    if (record.name && !(typeof musicMode !== 'undefined' && musicMode && selectedEvent?.artist)) document.getElementById('stream-host-name').textContent=record.name;
    paintZapRoute();
    const avatar=document.getElementById('stream-host-image');
    if (picture && avatar.getAttribute('src') !== picture) avatar.src=picture;
  }
  function profileImage(host, hints = []) {
    const cached = profileImages.get(host);
    if (cached && cached.expiresAt > Date.now()) return cached.promise;
    if (!enabled || isLocked()) return Promise.resolve(null);
    const record = { expiresAt: Infinity, promise: null, name: '', banner: null };
    record.promise = new Promise(resolve => { profileWaiting.set(host, { record, resolve, hints }); });
    profileImages.set(host, record);
    if (profileFlushTimer === null) profileFlushTimer = setTimeout(flushProfiles, PROFILE_WINDOW_MS);
    return record.promise;
  }
  // PROFILE LOOKUPS ARE BATCHED. Every row of the list and the player want a host's profile, and each
  // used to open a pool of its own: a list of twenty opened about eighty connections at once, relays
  // refused many of them, and a refused lookup read as "no profile". Asks made within a moment now
  // share one read, one request per relay for every host in it, and each host settles the moment its
  // profile arrives instead of waiting for the slowest relay. A miss is remembered for seconds, not
  // half a minute, so it cannot outlive the next try.
  const PROFILE_WINDOW_MS = 40, PROFILE_BATCH = 50, PROFILE_HIT_MS = 300000, PROFILE_NO_PICTURE_MS = 30000, PROFILE_MISS_MS = 3000, PROFILE_DECLARED_HOSTS = 4;
  const profileWaiting = new Map();
  let profileFlushTimer = null;
  async function flushProfiles() {
    profileFlushTimer = null;
    const waiting = [...profileWaiting];
    profileWaiting.clear();
    for (let at = 0; at < waiting.length; at += PROFILE_BATCH) await readProfiles(waiting.slice(at, at + PROFILE_BATCH));
  }
  async function readProfiles(entries) {
    const byHost = new Map(entries), settled = new Set();
    const settle = (host, profile) => {
      const entry = byHost.get(host);
      if (!entry) return;
      const { record, resolve } = entry;
      // The first profile to arrive settles the host. A newer version arriving later from a slower relay
      // corrects the name and picture, though not a row that has already been drawn.
      if (settled.has(host) && !(profile && profile.created_at > (record.created || 0))) return;
      const first = !settled.has(host);
      settled.add(host);
      let picture = null;
      if (profile) {
        picture = SidecarStreams.httpsUrl(profile.content?.picture);
        record.banner = SidecarStreams.httpsUrl(profile.content?.banner);
        record.name = profile.name || '';
        record.created = profile.created_at || 0;
        record.payable = profilePayable(profile.content);
      }
      record.expiresAt = Date.now() + (picture ? PROFILE_HIT_MS : profile ? PROFILE_NO_PICTURE_MS : PROFILE_MISS_MS);
      updatePlayingProfile(host, record, picture);
      if (first) resolve(picture);
    };
    // Selecting a stream closes discovery; profile resolution must finish independently.
    const pool = new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
    try {
      const hints = [...new Set(entries.flatMap(([, entry]) => entry.hints || []).filter(url => typeof url === 'string' && url.startsWith('wss://')))].slice(0, 6);
      const indexers = (typeof self !== 'undefined' && self.SidecarRelayPolicy && self.SidecarRelayPolicy.INDEXER_RELAYS) || ['wss://purplepag.es'];
      const nip65Indexers = (typeof self !== 'undefined' && self.SidecarRelayPolicy && self.SidecarRelayPolicy.NIP65_INDEXER_RELAYS) || indexers;
      const sources = [...new Set([...relays, ...indexers, ...hints])];
      const nip65Sources = [...new Set([...sources, ...nip65Indexers])];
      await SidecarStreams.profileBatch({ pool, sources, keys: [...byHost.keys()], verify: NostrTools.verifyEvent, onProfile: settle });
      // A host nobody had a profile for may publish it only to relays it declares in its own list.
      const missing = [...byHost.keys()].filter(host => !settled.has(host))
        .sort((a, b) => (b === selectedHost) - (a === selectedHost)).slice(0, PROFILE_DECLARED_HOSTS);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(2, missing.length) }, async () => {
        while (next < missing.length) {
          const host = missing[next++];
          const relayList = await pool.get(nip65Sources, { kinds: [10002], authors: [host] }, { maxWait: 3000 });
          const declared = [...new Set((relayList?.tags || []).filter(tag => tag[0] === 'r' && typeof tag[1] === 'string' && tag[1].startsWith('wss://')).map(tag => tag[1]))].filter(url => !sources.includes(url)).slice(0, 6);
          if (!declared.length) continue;
          const event = await pool.get(declared, { kinds: [0], authors: [host] }, { maxWait: 3000 });
          try {
            const content = JSON.parse(event?.content || '{}');
            if (content && typeof content === 'object') settle(host, { content, name: [content.display_name, content.displayName, content.name].find(x => typeof x === 'string' && x.trim()) || '' });
          } catch (_) {}
        }
      }));
      for (const host of byHost.keys()) settle(host, null);
    } catch (_) {
      // The lookup itself failed, which says nothing about the profile: forget it so the next ask tries again.
      for (const [host, { record, resolve }] of byHost) {
        if (settled.has(host)) continue;
        settled.add(host);
        if (profileImages.get(host) === record) profileImages.delete(host);
        resolve(null);
      }
    } finally { pool.destroy(); }
  }
  // THE DIRECTORY IS A LIST THAT SCROLLS, NOT A SET OF PAGES. Rows are revealed REVEAL_BATCH at a
  // time as the end of a list nears the bottom of the scroller, and fetched from history when
  // there are no more known ones. `reveal` is how many of each list are showing.
  const REVEAL_BATCH = 20;
  const reveal = { main: REVEAL_BATCH, more: REVEAL_BATCH };
  const listTotals = { main: 0, more: 0 };
  let category = 'live', detailItem = null, detailScroll = 0;
  const currentTab = () => category === 'music' && musicSubFilter === 'stations' && radioCore ? 'radio' : category;
  let historyLoaded = false, historyBusy = false;
  // A history scan that came back with nothing while more history remains. It is not retried on
  // its own: the list ends in a button, so the reader chooses to keep looking.
  let historyStalled = false;
  const historyCursors = new Map();
  function streamDate(value) {
    return SidecarI18n.fmtDate(new Date(value * 1000), {dateStyle:'medium',timeStyle:'short'});
  }
  function itemTiming(item) {
    if (item.status === 'planned') return item.starts ? t('Starts {{date}}', {date:streamDate(item.starts)}) : t('Start time not announced');
    if (item.status === 'ended') return item.ends ? t('Ended {{date}}', {date:streamDate(item.ends)}) : t('Ended');
    return '';
  }
  // A live audio room opens on its own site, in a new tab in this window, where the room's app
  // runs the call and Sidecar signs in and pays as on any page. The player never gets its page.
  async function openRoom(url) {
    if (!SidecarStreams.httpsUrl(url)) return;
    if (!(chrome.tabs && chrome.tabs.create)) { window.open(url, '_blank', 'noopener'); return; }
    let here = null;
    try { const w = await chrome.windows.getCurrent(); if (w && w.type === 'normal') here = w; } catch (_) { /* not in a window */ }
    chrome.tabs.create(here && here.id != null ? { url, windowId: here.id } : { url }, () => void chrome.runtime.lastError);
  }
  function openDirectoryItem(item) {
    if (item.status === 'ended' && item.recording) { play(item.recording,item.title,item.host,item); return; }
    if (item.room && model.isLive(item)) { openRoom(item.url); return; }
    if (model.isLive(item)) { play(item.url,item.title,item.host,item); return; }
    detailScroll=directoryContent.scrollTop;detailItem=item; paint(); revealContent(list); list.querySelector('.stream-history-back')?.focus();
  }
  function drawDirectoryDetails(item) {
    const content=document.createElement('section');content.className='stream-directory-detail';
    const header=document.createElement('div');header.className='stream-directory-detail-header';
    const back=document.createElement('button');back.type='button';back.className='stream-history-back ghost';back.setAttribute('aria-label',t('Back'));back.title=t('Back');
    back.innerHTML='<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 5-7 7 7 7M5 12h14"/></svg>';
    back.onclick=()=>{detailItem=null;paint();directoryContent.scrollTop=detailScroll;};
    const heading=document.createElement('h3');heading.textContent=item.title;heading.dir='auto';
    const timing=document.createElement('p');timing.className='stream-result-time';timing.textContent=itemTiming(item);
    const description=document.createElement('p');description.className='stream-directory-description';description.dir='auto';description.textContent=item.summary || t('No stream description available.');
    header.append(back,heading);content.append(header,timing,description);
    const state=document.createElement('p');state.textContent=item.status==='planned' ? t('This stream has not started yet.') : model.isLive(item) ? t('Live') : t('No recording available.');
    if((item.status==='ended' && item.recording) || (model.isLive(item))) {
      const watch=document.createElement('button');watch.type='button';watch.className='primary';watch.textContent=item.room && model.isLive(item) ? t('Join room') : t('Watch');watch.onclick=()=>openDirectoryItem(item);content.append(watch);
    }
    else content.append(state);
    const save=document.createElement('button');save.type='button';save.className='stream-bookmark icon-btn';
    const isSaved=savedStreams.some(row=>row.key===item.key);
    save.setAttribute('aria-pressed',String(isSaved));save.title=isSaved?t('Remove saved stream'):t('Save stream');save.setAttribute('aria-label',save.title);
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('fill',isSaved?'currentColor':'none');icon.setAttribute('stroke','currentColor');icon.setAttribute('stroke-width','2');icon.setAttribute('aria-hidden','true');
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M6 3h12v18l-6-4-6 4V3z');icon.append(path);save.append(icon);
    save.onclick=async()=>{const entry=SidecarStreams.bookmark(item);if(entry && await saveBookmarks(isSaved?savedStreams.filter(row=>row.key!==item.key):[...savedStreams,entry]))list.querySelector('.stream-directory-detail-header .stream-bookmark')?.focus({preventScroll:true});};
    const copyAddress=copyAddressButton(item);if(copyAddress)header.append(copyAddress);
    header.append(save);list.append(content);
  }
  async function loadHistory(reset=false) {
    if(historyBusy || !enabled || isLocked() || !pool)return;
    if(reset){historyCursors.clear();historyLoaded=false;historyStalled=false;}
    historyBusy=true;paint();
    const run=discoveryGeneration, activePool=pool, signal=discoveryAbort.signal;
    let confirmed=0;
    try {
      await Promise.all(relays.map(async relay=>{
        if(historyCursors.get(relay)===null){confirmed++;return;}
        const filter={kinds:[30311],limit:100};
        if(historyCursors.has(relay))filter.until=historyCursors.get(relay);
        const {events,complete}=await SidecarStreams.relayPage(activePool,relay,filter,signal,5000);
        if(run!==discoveryGeneration)return;
        if(complete)confirmed++;
        const valid=events.filter(event=>SidecarStreams.parse(event));
        for(const event of valid)model.accept(event);
        // Only confirmed EOSE advances the cursor; a timeout stays retryable.
        if(complete && valid.length)historyCursors.set(relay,Math.min(...valid.map(event=>event.created_at))-1);
        else if(complete && !events.length)historyCursors.set(relay,null);
      }));
      if(run===discoveryGeneration){historyLoaded=confirmed>0;directoryError(confirmed?'':t('Could not load stream history. Try again.'));}
    } catch (_) { if(run===discoveryGeneration)directoryError(t('Could not load stream history. Try again.')); }
    finally {if(run===discoveryGeneration){historyBusy=false;paint();}}
  }
  let historyPaging=false;
  function canLoadHistory() {
    return !savedOnly && category!=='live' && category!=='music' && category!=='podcasts' && model.events.size<2000 && !relays.every(relay=>historyCursors.get(relay)===null);
  }
  // Fetch the next batch of history for the list that has run out of known streams. Bounded: a
  // sparse history cannot trigger an unlimited scan, and a scan that finds nothing stops and asks.
  async function loadMoreHistory(kind) {
    if(historyBusy || historyPaging || !canLoadHistory())return;
    const run=discoveryGeneration, view=category, extra=kind==='more';
    const current=()=>run===discoveryGeneration && view===category && !savedOnly && !detailItem;
    // Counted through the filter and search, so a filter nothing matches stops and asks to keep looking.
    const known=()=>filterStreams(view==='past'?model.past():model.upcoming()).filter(item=>SidecarStreams.behindMore(item)===extra).length;
    const before=known();
    historyPaging=true;paint();
    try {
      // A relay batch may contain only duplicates or another category. Keep looking, but
      // bound each trigger.
      for(let attempt=0;attempt<5 && canLoadHistory();attempt++) {
        const cursors=JSON.stringify([...historyCursors]);
        await loadHistory();
        if(!current())return;
        if(known()>before)return;
        if(cursors===JSON.stringify([...historyCursors]))break;
      }
      if(current())historyStalled=canLoadHistory();
    } finally {historyPaging=false;paint();}
  }
  // ROWS ARE KEPT ACROSS REPAINTS. paint() runs on every discovery event, on a timer and on every
  // history load, and a list that is rebuilt each time loses the reader's place and flashes
  // every thumbnail. A row is built once per stream and reused until something it shows changes.
  const rowCache = new Map();  const rowSig = item => JSON.stringify([item.title,item.status,item.starts,item.ends,item.recording||'',item.image||'',item.thumb||'',item.host||'',savedOnly,savedStreams.some(e=>e.key===item.key)]);
  function syncRows(container, items) {
    const wanted=[];
    for(const item of items) {
      const sig=rowSig(item);let kept=rowCache.get(item.key);
      if(!kept || kept.sig!==sig){kept={sig,row:buildRow(item)};rowCache.set(item.key,kept);}
      else kept.row.refreshAvatar?.();
      wanted.push(kept.row);
    }
    // Touch only what differs, so the scroll position and the loaded images stay where they are.
    wanted.forEach((row,index)=>{const at=container.children[index];if(at!==row)container.insertBefore(row,at||null);});
    while(container.children.length>wanted.length)container.lastElementChild.remove();
  }
  function resetReveal() {
    reveal.main=reveal.more=REVEAL_BATCH;historyStalled=false;rowCache.clear();
    directoryContent.scrollTop=0;
  }
  // What closes a list: the next batch is on its way, there is a button to keep looking, or there
  // is nothing more. An empty foot still holds its place, because it is what the scroll watches.
  const foot = { main: makeFoot('main'), more: makeFoot('more') };
  function makeFoot(kind) {
    const el=document.createElement('div');el.className='stream-list-foot';el.setAttribute('role','status');el.setAttribute('data-list',kind);return el;
  }
  // endText names what the list holds: streams by default, tracks, releases or stations in
  // Music and Radio, so the end of a station list does not read as the end of the streams.
  function paintFoot(kind, total, endText) {
    const el=foot[kind];el.replaceChildren();
    if(total>reveal[kind])return;                       // more is known: the scroll will reveal it
    if(canLoadHistory()) {
      if(historyBusy || historyPaging)el.textContent=t('Loading…');
      else if(historyStalled) {
        const again=document.createElement('button');again.type='button';again.className='ghost';again.textContent=t('Keep looking');
        again.addEventListener('click',()=>{historyStalled=false;loadMoreHistory(kind);});
        el.append(again);
      }
    } else if(total>REVEAL_BATCH)el.textContent=endText || t('No more streams available.');
  }
  // Is the end of this list within reach of the bottom of the scroller?
  function nearEnd(kind) {
    const el=foot[kind];
    if(!el || el.hidden || directory.hidden || detailItem || !directoryContent.clientHeight)return false;
    return el.getBoundingClientRect().top <= directoryContent.getBoundingClientRect().bottom + 160;
  }
  function loadMore(kind) {
    if(listTotals[kind]>reveal[kind]){reveal[kind]+=REVEAL_BATCH;paint();return;}
    if(canLoadHistory() && !historyBusy && !historyPaging && !historyStalled)loadMoreHistory(kind);
  }
  let endCheck=null;
  function scheduleEndCheck() {
    if(endCheck!==null)return;
    endCheck=(typeof requestAnimationFrame==='function'?requestAnimationFrame:setTimeout)(()=>{
      endCheck=null;
      for(const kind of ['main','more'])if(nearEnd(kind)){loadMore(kind);break;}
    });
  }
  let moreOpen = false;
  let lookingForStreams = false;
  // A row's avatar. It is asked for when the row is built and again each time the row is reused,
  // until a profile has answered, because a reused row is not rebuilt: a lookup that came back
  // after the list had reconnected used to be dropped, and its row kept a blank avatar for good.
  // The avatar is this row's own to set whenever it arrives; only the player's artwork, which is
  // shared, waits on the discovery that asked for it.
  //
  // The two artwork layers under the row's thumbnail are passed in. They were once used here without
  // being given, so as soon as a profile arrived the line that set them threw a ReferenceError inside
  // the promise, silently, and a stream whose own image did not load never got its host's picture or
  // banner as a thumbnail.
  function rowAvatar(item, avatar, profileArtwork, bannerArtwork) {
    const run=discoveryGeneration;
    let answered=false, asking=false;
    return function refresh() {
      if(!item.host || answered || asking)return;
      asking=true;
      profileImage(item.host, item.relays).then(url=>{
        asking=false;
        const picture = url || item.image; // Stream artwork is preferable to an empty avatar when no profile is published.
        if(url)answered=true;
        if(picture && avatar.getAttribute('src')!==picture)avatar.src=picture;
        if(run!==discoveryGeneration)return;
        if(url)profileArtwork.src=url;
        const banner=profileImages.get(item.host)?.banner;
        if(banner)bannerArtwork.src=banner;
      });
    };
  }
  // A stream's address, copied to the clipboard as an naddr: the same thing the stream box takes, so a
  // stream can be sent to someone and opened from it. Not offered for a saved video link, which has no
  // announcement behind it. The icon turns into a tick for a moment so the copy is seen to have happened.
  function copyAddressButton(item) {
    const address = SidecarStreams.streamAddress(item) || (typeof SidecarMusic !== 'undefined' ? SidecarMusic.musicAddress(item) : null);
    if (!address) return null;
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'stream-copy icon-btn';
    const label = address.kind === 36787 ? t('Copy track address') : address.kind === 34139 ? t('Copy release address') : t('Copy stream address');
    button.title = label; button.setAttribute('aria-label', label);
    const drawIcon = done => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
      if (done) {
        const tick = document.createElementNS('http://www.w3.org/2000/svg', 'path'); tick.setAttribute('d', 'M5 13l4 4L19 7'); svg.append(tick);
      } else {
        const back = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); back.setAttribute('x', '9'); back.setAttribute('y', '9'); back.setAttribute('width', '11'); back.setAttribute('height', '11'); back.setAttribute('rx', '2');
        const front = document.createElementNS('http://www.w3.org/2000/svg', 'path'); front.setAttribute('d', 'M5 15V6a2 2 0 0 1 2-2h9');
        svg.append(back, front);
      }
      button.replaceChildren(svg);
    };
    drawIcon(false);
    let timer = null;
    button.addEventListener('click', async event => {
      event.stopPropagation();
      try {
        await navigator.clipboard.writeText(NostrTools.nip19.naddrEncode(address));
      } catch (_) { return; }
      const copied = t('Copied');
      button.title = copied; button.setAttribute('aria-label', copied);
      drawIcon(true);
      clearTimeout(timer);
      timer = setTimeout(() => { button.title = label; button.setAttribute('aria-label', label); drawIcon(false); }, 1500);
    });
    return button;
  }
  // A saved bookmark does not carry the room mark, so it is a room when the directory knows its
  // address as one, and video otherwise.
  function isRoomItem(item) {
    return !!item && (item.room === true || (savedOnly && !!model.events.get(item.key)?.room));
  }
  function filterStreams(items) {
    return SidecarStreams.filterItems(items, { type: streamFilter, query: streamQuery, isRoom: isRoomItem,
      hostName: item => (item.host && profileImages.get(item.host)?.name) || '' });
  }
  // What an empty list says when there are streams, but the filter or search keeps them all out.
  function filteredEmptyText() {
    if (streamQuery.trim()) return streamFilter === 'rooms' ? t('No audio rooms match your search.') : streamFilter === 'video' ? t('No video streams match your search.') : t('No streams match your search.');
    if (streamFilter === 'rooms') return savedOnly ? t('No saved audio rooms.') : category === 'upcoming' ? t('No upcoming audio rooms found.') : category === 'past' ? t('No past audio rooms found.') : t('No audio rooms live right now.');
    if (streamFilter === 'video') return savedOnly ? t('No saved video streams.') : category === 'upcoming' ? t('No upcoming video streams found.') : category === 'past' ? t('No past video streams found.') : t('No video streams live right now.');
    return t('No streams match your search.');
  }
  // THE FILTER BUTTON, shared by the stream list, Music and Radio. A 38px square at the end of a
  // search row, with a sliders icon: plain when nothing is filtered, gold with both knobs filled
  // when a filter is on, and outlined in gold while its panel is open. While the panel is shut and
  // a filter is on, a one-line note says what is showing, with "Show all" at its end. The panel
  // starts shut each session; the caller shows and hides its parts from `open`, and keeps the
  // filter values themselves.
  //   id       the panel's id, for aria-controls
  //   isActive () => whether a filter is on
  //   note     () => the note's sentence while a filter is on
  //   onReset  () => clears the filter ("Show all")
  //   onToggle () => repaints after the button opens or shuts the panel
  function filterToggle({ id, isActive, note, onReset, onToggle }) {
    const NS = 'http://www.w3.org/2000/svg';
    const button = document.createElement('button'); button.type = 'button'; button.className = 'stream-directory-filter-toggle';
    button.setAttribute('aria-label', t('Filters')); button.title = t('Filters');
    button.setAttribute('aria-expanded', 'false'); if (id) button.setAttribute('aria-controls', id);
    const svg = document.createElementNS(NS, 'svg'), knobs = [];
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '22', height: '22', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    const lines = document.createElementNS(NS, 'path'); lines.setAttribute('d', 'M4 7h9M17 7h3M4 17h3M11 17h9'); svg.append(lines);
    for (const [cx, cy] of [['15', '7'], ['9', '17']]) {
      const c = document.createElementNS(NS, 'circle'); c.setAttribute('cx', cx); c.setAttribute('cy', cy); c.setAttribute('r', '2'); c.setAttribute('fill', 'none');
      svg.append(c); knobs.push(c);
    }
    button.append(svg);
    const noteEl = document.createElement('div'); noteEl.className = 'stream-directory-filter-note'; noteEl.hidden = true;
    const noteText = document.createElement('span');
    const showAll = document.createElement('button'); showAll.type = 'button'; showAll.className = 'stream-directory-filter-link'; showAll.textContent = t('Show all');
    noteEl.append(noteText, showAll);
    const control = {
      button, note: noteEl, open: false,
      setOpen(value) { control.open = !!value; control.paint(); },
      paint() {
        const on = !!isActive();
        button.setAttribute('aria-expanded', String(control.open));
        button.classList.toggle('is-filtered', on);
        for (const knob of knobs) knob.setAttribute('fill', on ? 'currentColor' : 'none');
        noteEl.hidden = button.hidden || control.open || !on;
        noteText.textContent = on ? note() : '';
        noteText.title = noteText.textContent;
      },
    };
    button.addEventListener('click', () => { control.open = !control.open; control.paint(); onToggle?.(); });
    showAll.addEventListener('click', () => onReset());
    return control;
  }
  function micIcon() {
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    for (const d of ['M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3', 'M8 22h8']) {
      const path = document.createElementNS(NS, 'path'); path.setAttribute('d', d); svg.append(path);
    }
    return svg;
  }
  function buildRow(item) {
      const row=document.createElement('div');row.className='stream-row';
      const button=document.createElement('button');button.type='button';button.className='stream-result';
      const thumb = document.createElement('span'); thumb.className = 'stream-thumbnail'; thumb.setAttribute('aria-hidden', 'true');
      const placeholder = document.createElement('span'); placeholder.className = 'stream-thumbnail-play';
      // A room with no picture shows a microphone, so it reads as a talk before its line says so.
      const streamIcon = isRoomItem(item) ? micIcon() : entry?.querySelector('svg')?.cloneNode(true);
      if (streamIcon) placeholder.append(streamIcon);
      thumb.append(placeholder);
      // Hidden-until-loaded artwork must load eagerly; lazy loading waits for visibility.
      const artwork=document.createElement('img');artwork.alt='';artwork.loading='eager';artwork.referrerPolicy='no-referrer';artwork.hidden=true;
      thumb.append(artwork);
      const profileArtwork=document.createElement('img');profileArtwork.alt='';profileArtwork.hidden=true;
      profileArtwork.referrerPolicy='no-referrer';
      thumb.insertBefore(profileArtwork,artwork);
      // Loaded layers cover lower-priority fallbacks without waiting on a slow host.
      const bannerArtwork=document.createElement('img');bannerArtwork.alt='';bannerArtwork.hidden=true;
      bannerArtwork.referrerPolicy='no-referrer';
      thumb.insertBefore(bannerArtwork,artwork);
      // The stream's own live frame (the thumb tag) outranks the host's banner but not the announced image.
      const thumbArtwork=document.createElement('img');thumbArtwork.alt='';thumbArtwork.hidden=true;
      thumbArtwork.referrerPolicy='no-referrer';
      thumb.insertBefore(thumbArtwork,artwork);
      thumbArtwork.addEventListener('load',()=>{thumbArtwork.hidden=false;});
      thumbArtwork.addEventListener('error',()=>{thumbArtwork.hidden=true;});
      if(item.thumb)thumbArtwork.src=item.thumb;
      bannerArtwork.addEventListener('load',()=>{bannerArtwork.hidden=false;});
      bannerArtwork.addEventListener('error',()=>{bannerArtwork.hidden=true;});
      profileArtwork.addEventListener('load',()=>{profileArtwork.hidden=false;});
      profileArtwork.addEventListener('error',()=>{profileArtwork.hidden=true;});
      artwork.addEventListener('load',()=>{artwork.hidden=false;});
      artwork.addEventListener('error',()=>{artwork.hidden=true;});
      if(item.image)artwork.src=item.image;
      button.append(thumb);
      const label=document.createElement('span'); label.textContent=item.title === 'Untitled livestream' ? t('Untitled livestream') : item.title;label.dir='auto';label.className='stream-result-title';button.title=label.textContent;
      const copy=document.createElement('span');copy.className='stream-result-copy';copy.append(label);
      // A room says what it is and where it opens, since a tap leaves the panel for its site.
      if(item.room && item.url && item.status!=='ended'){const where=document.createElement('span');where.className='stream-result-time';where.textContent=t('Audio room on {{host}}',{host:new URL(item.url).hostname});copy.append(where);}
      if(!savedOnly && item.status!=='live') {
        const timing=document.createElement('span');timing.className='stream-result-time';timing.textContent=itemTiming(item);copy.append(timing);
        if(item.status==='ended'){const state=document.createElement('span');state.className='stream-result-time';state.textContent=item.recording?t('Replay available'):t('No recording available.');copy.append(state);}
      }
      button.append(copy);
      button.addEventListener('click',()=>savedOnly ? openSaved(item) : openDirectoryItem(item));
      const save=document.createElement('button');save.type='button';save.className='stream-bookmark icon-btn';
      const isSaved=savedStreams.some(e=>e.key===item.key);
      save.setAttribute('aria-pressed',String(isSaved));save.title=(isSaved?t('Remove saved stream'):t('Save stream'));save.setAttribute('aria-label',save.title);
      const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('fill',isSaved?'currentColor':'none');icon.setAttribute('stroke','currentColor');icon.setAttribute('stroke-width','2');icon.setAttribute('aria-hidden','true');
      const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M6 3h12v18l-6-4-6 4V3z');icon.append(path);save.append(icon);
      save.addEventListener('click',event=>{event.stopPropagation();const entry=SidecarStreams.bookmark(item);if(entry)saveBookmarks(isSaved?savedStreams.filter(e=>e.key!==item.key):[...savedStreams,entry]);});row.append(save);
      const copyAddress=copyAddressButton(item);if(copyAddress)row.append(copyAddress);
      const profile=document.createElement('a');profile.className='stream-avatar';
      profile.hidden=!item.host;
      if(item.host)profile.href='https://primal.net/p/'+NostrTools.nip19.npubEncode(item.host);
      profile.target='_blank';profile.rel='noopener noreferrer';
      profile.setAttribute('aria-label',t('Streamer profile'));profile.title=t('Streamer profile');
      const avatar=document.createElement('img');avatar.alt='';avatar.hidden=true;avatar.referrerPolicy='no-referrer';
      avatar.addEventListener('load',()=>{avatar.hidden=false;});avatar.addEventListener('error',()=>{
        avatar.hidden=true;
        if (item.image && avatar.src !== item.image) avatar.src=item.image;
      });
      profile.append(avatar);row.append(button,profile);
      row.refreshAvatar=rowAvatar(item,avatar,profileArtwork,bannerArtwork);
      row.refreshAvatar();
      return row;
  }
  let musicControls = null;
  function disconnectMusic() {
    clearTimeout(musicSearchTimer); musicSearchTimer = null;
    musicSearchAbort?.abort(); musicSearchAbort = null; musicSearchBusy = false;
    clearTimeout(radioSearchTimer); radioSearchTimer = null;
    radioSearchAbort?.abort(); radioSearchAbort = null; radioSearchBusy = false; radioSearchFailed = false;
    musicGeneration++;
    musicAbort?.abort(); musicAbort = null;
    musicSub?.close(); musicSub = null;
    musicPool?.destroy(); musicPool = null;
    musicLoading = false;
    musicGenreLoadingCount = 0;
    musicGenreLoading = false;
    musicReleaseLoading = false;
  }
  function acceptMusicEvent(event, run = musicGeneration) {
    if (!event || run !== musicGeneration || !musicCore) return false;
    if (event.kind === 36787) {
      const parsed = musicCore.parseTrack(event);
      if (!parsed || parsed.isPreview) return false;
    }
    if (!NostrTools.verifyEvent(event)) return false;
    return musicModel.accept(event);
  }
  async function loadFollowingMusic() {
    if (!musicCore || musicFollowsLoading) return;
    const bridge = window.SidecarStreamChatAccount;
    if (!bridge?.identity()) { musicFollows = null; paint(); return; }
    musicFollowsLoading = true; paint();
    const run = musicGeneration;
    try {
      const list = await bridge.follows?.();
      if (run !== musicGeneration) return;
      musicFollows = new Set(Array.isArray(list) ? list : []);
      if (musicFollows.size && musicPool && musicAbort) {
        const authors = [...musicFollows].slice(0, 200);
        await Promise.all(musicCore.MUSIC_RELAYS.map(relay =>
          SidecarStreams.relayPage(musicPool, relay, { kinds: [36787], authors, limit: 100 }, musicAbort.signal, 5000, event => {
            if (acceptMusicEvent(event, run)) {
              queueDirectoryPaint();
              maybeStartPendingJukebox();
            }
          }).catch(() => {})
        ));
      }
    } finally {
      if (run === musicGeneration) { musicFollowsLoading = false; paint(); maybeStartPendingJukebox(); }
    }
  }
  async function loadMusicGenre(genre) {
    if (!musicCore || !enabled || isLocked()) return;
    const g = musicCore.normalizeGenre(genre);
    if (!g) return;
    if (!musicPool || !musicAbort) { discoverMusic(); return; }
    if (musicFetchedGenres.has(g)) { maybeStartPendingJukebox(); return; }
    musicFetchedGenres.add(g);
    const run = musicGeneration, activePool = musicPool, signal = musicAbort.signal;
    musicGenreLoadingCount++;
    musicGenreLoading = true; paint();
    try {
      let until;
      for (let page = 0; page < 3 && run === musicGeneration && !signal.aborted; page++) {
        const filter = { kinds: [36787], '#t': [g], limit: 100 };
        if (until !== undefined) filter.until = until;
        const { events } = await SidecarStreams.relayPage(activePool, musicCore.WAVLAKE_RELAY, filter, signal, 5000, event => {
          if (acceptMusicEvent(event, run)) {
            queueDirectoryPaint();
            maybeStartPendingJukebox();
          }
        });
        if (run !== musicGeneration || signal.aborted) return;
        const matched = musicModel.listTracks({ freeOnly: true, genre: g, minDuration: musicMinDuration }).length;
        if (matched >= 15 || events.length < 50) break;
        const oldest = Math.min(...events.map(e => e.created_at).filter(Number.isFinite));
        if (!Number.isFinite(oldest) || (until !== undefined && oldest >= until)) break;
        until = oldest - 1;
      }
    } catch (_) {
      musicFetchedGenres.delete(g);
    } finally {
      if (run === musicGeneration) {
        musicGenreLoadingCount = Math.max(0, musicGenreLoadingCount - 1);
        musicGenreLoading = musicGenreLoadingCount > 0;
        paint();
        maybeStartPendingJukebox();
      }
    }
  }
  async function discoverMusic(reset = false) {
    if (!enabled || isLocked() || !musicCore) return;
    disconnectMusic();
    if (reset) { musicLoaded = false; musicFollows = null; musicFetchedGenres.clear(); musicGenreSig = ''; }
    musicLoading = true; paint();
    const run = musicGeneration;
    musicAbort = new AbortController();
    const signal = musicAbort.signal;
    const activePool = musicPool = new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
    const acceptEvent = event => {
      if (acceptMusicEvent(event, run)) {
        queueDirectoryPaint();
        maybeStartPendingJukebox();
      }
    };
    if (musicSubFilter === 'following') loadFollowingMusic();
    for (const g of musicGenres) loadMusicGenre(g);
    try {
      // Query the curated Wavlake catalog relay directly to avoid placeholder-art spam on general relays.
      await Promise.all([
        SidecarStreams.relayPage(activePool, musicCore.WAVLAKE_RELAY, { kinds: [36787], limit: 100 }, signal, 5000, acceptEvent).catch(() => {}),
        SidecarStreams.relayPage(activePool, musicCore.WAVLAKE_RELAY, { kinds: [34139], limit: 50 }, signal, 5000, acceptEvent).catch(() => {}),
      ]);
      if (run !== musicGeneration || signal.aborted) return;
      paint();
      maybeStartPendingJukebox();
      // Seed full-length tracks across top Wavlake genres (2 concurrent pages over the same relay connection).
      const toSeed = (musicCore.WAVLAKE_SEED_GENRES || []).filter(g => !musicFetchedGenres.has(g));
      let cursor = 0;
      await Promise.all([0, 1].map(async () => {
        while (cursor < toSeed.length && run === musicGeneration && !signal.aborted) {
          const g = toSeed[cursor++];
          musicFetchedGenres.add(g);
          await SidecarStreams.relayPage(activePool, musicCore.WAVLAKE_RELAY, { kinds: [36787], '#t': [g], limit: 100 }, signal, 5000, acceptEvent).catch(() => {
            musicFetchedGenres.delete(g);
          });
        }
      }));
    } finally {
      if (run === musicGeneration) {
        musicLoading = false;
        musicLoaded = true;
        paint();
        maybeStartPendingJukebox();
      }
    }
  }
  async function runMusicSearch(query) {
    if (!musicCore || !enabled || isLocked()) return;
    musicSearchAbort?.abort(); musicSearchAbort = null;
    const trimmed = String(query || '').trim();
    if (!trimmed) { musicSearchResults = null; musicSearchBusy = false; paint(); return; }
    musicSearchBusy = true; paint();
    const controller = musicSearchAbort = new AbortController();
    const searchPool = new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
    try {
      const found = new musicCore.MusicDirectory(200);
      await SidecarStreams.relayPage(searchPool, musicCore.WAVLAKE_SEARCH_RELAY, { kinds: [36787], search: trimmed, limit: 60 }, controller.signal, 5000, event => {
        if (controller.signal.aborted) return;
        const parsed = musicCore.parseTrack(event);
        if (!parsed || parsed.isPreview) return;
        if (NostrTools.verifyEvent(event) && found.accept(event)) musicModel.accept(event);
      });
      if (!controller.signal.aborted) musicSearchResults = found;
    } catch (_) {
      if (!controller.signal.aborted) musicSearchResults = new musicCore.MusicDirectory(1);
    } finally {
      searchPool.destroy();
      if (musicSearchAbort === controller) { musicSearchAbort = null; musicSearchBusy = false; paint(); }
    }
  }
  async function loadReleaseTracks(release) {
    if (!musicCore || !release?.trackKeys?.length || !enabled || isLocked()) return;
    const missing = release.trackKeys.filter(ref => !musicModel.tracks.has(ref)).map(ref => musicCore.parseCoordinate(ref)).filter(Boolean);
    if (!missing.length) return;
    const run = musicGeneration;
    musicReleaseLoading = true; paint();
    const byAuthor = new Map();
    for (const c of missing) {
      if (!byAuthor.has(c.pubkey)) byAuthor.set(c.pubkey, new Set());
      byAuthor.get(c.pubkey).add(c.identifier);
    }
    const lookup = new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
    try {
      await Promise.all([...byAuthor.entries()].map(([author, ids]) =>
        lookup.querySync(musicCore.MUSIC_RELAYS, { kinds: [36787], authors: [author], '#d': [...ids] }, { maxWait: 5000 }).then(events => {
          if (run !== musicGeneration) return;
          for (const ev of events) if (NostrTools.verifyEvent(ev)) musicModel.accept(ev);
        }).catch(() => {})
      ));
    } finally {
      lookup.destroy();
      if (run === musicGeneration) { musicReleaseLoading = false; paint(); }
    }
  }
  function musicNoteIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', 'M9 18V5l12-2v13');
    const c1 = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c1.setAttribute('cx', '6'); c1.setAttribute('cy', '18'); c1.setAttribute('r', '3');
    const c2 = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c2.setAttribute('cx', '18'); c2.setAttribute('cy', '16'); c2.setAttribute('r', '3');
    svg.append(p, c1, c2);
    return svg;
  }
  function toggleMusicGenre(value) {
    if (!musicCore) return;
    const g = musicCore.normalizeGenre(value);
    if (!g) return;
    const added = !musicGenres.has(g);
    genresTouched = true;
    if (added) musicGenres.add(g);
    else musicGenres.delete(g);
    musicReleaseDetail = null;
    directoryError('');
    resetReveal();
    refreshJukeboxUpcoming();
    saveGenrePrefs();
    paint();
    if (added) loadMusicGenre(g);
  }
  function saveGenrePrefs() {
    if (!musicCore) return;
    if (!genrePrefsLoaded) { genrePrefsDirty = true; return; }
    clearTimeout(genrePrefsTimer);
    genrePrefsTimer = setTimeout(() => {
      const value = { genres: [...musicGenres], minDuration: musicMinDuration, recent: musicRecentGenreSets };
      try {
        if (savedStorage) savedStorage.set({ [musicCore.GENRE_PREFS_STORAGE_KEY]: value }).catch(() => {});
        else localStorage.setItem(musicCore.GENRE_PREFS_STORAGE_KEY, JSON.stringify(value));
      } catch (_) {}
    }, 300);
  }
  function recordJukeboxGenres() {
    if (!musicCore || jukeboxFavorites || musicGenres.size < 2) return;
    musicRecentGenreSets = musicCore.recordGenreSet(musicRecentGenreSets, [...musicGenres]);
    saveGenrePrefs();
  }
  // Sets recorded here before the stored ones arrived are newer, so they go in front of them.
  function mergeRecentGenreSets(stored) {
    let recent = stored;
    for (const set of [...musicRecentGenreSets].reverse()) recent = musicCore.recordGenreSet(recent, set);
    return recent;
  }
  function applyGenreSet(set) {
    if (!musicCore) return;
    genresTouched = true;
    musicGenres.clear();
    for (const g of set) musicGenres.add(g);
    musicReleaseDetail = null;
    directoryError('');
    resetReveal();
    refreshJukeboxUpcoming();
    saveGenrePrefs();
    paint();
    for (const g of set) loadMusicGenre(g);
  }
  // The stored read lands after start-up (or fails). Whatever you changed in the meantime wins,
  // and anything you did not touch comes from storage.
  function applyStoredGenrePrefs(raw) {
    if (!musicCore || genrePrefsLoaded) return;
    genrePrefsLoaded = true;
    const prefs = musicCore.normalizeGenrePrefs(raw);
    musicRecentGenreSets = mergeRecentGenreSets(prefs.recent);
    if (!lengthTouched) {
      musicMinDuration = prefs.minDuration;
      if (musicLengthSelect) musicLengthSelect.value = String(musicMinDuration);
    }
    if (!genresTouched) {
      musicGenres.clear();
      for (const g of prefs.genres) musicGenres.add(g);
      if (musicPool) for (const g of prefs.genres) loadMusicGenre(g);
    }
    if (genrePrefsDirty) { genrePrefsDirty = false; saveGenrePrefs(); }
    paint();
  }
  // Another window's panel saved: take its recent sets, keep this panel's own filter.
  function adoptStoredRecentGenreSets(raw) {
    if (!musicCore || !genrePrefsLoaded) return;
    const next = musicCore.normalizeGenrePrefs(raw).recent;
    if (JSON.stringify(next) === JSON.stringify(musicRecentGenreSets)) return;
    musicRecentGenreSets = next;
    paint();
  }
  function clearMusicGenres() {
    if (!musicGenres.size) return;
    genresTouched = true;
    musicGenres.clear();
    musicReleaseDetail = null;
    directoryError('');
    resetReveal();
    refreshJukeboxUpcoming();
    saveGenrePrefs();
    paint();
  }
  function setGenrePanelOpen(open) {
    musicGenrePanelOpen = !!open;
    const hide = musicSubFilter === 'stations' || musicFavoritesOnly || !musicFilterControl?.open;
    if (musicGenreBtn) musicGenreBtn.setAttribute('aria-expanded', String(musicGenrePanelOpen && !hide));
    if (musicGenrePanel) musicGenrePanel.hidden = !musicGenrePanelOpen || hide;
    if (musicGenreChips) musicGenreChips.hidden = musicGenrePanelOpen || !musicGenres.size || hide;
    musicFilterControl?.paint();
  }
  // Music's filter is on when a genre is picked or the length is not the default.
  function musicFiltersActive() {
    return musicGenres.size > 0 || musicMinDuration !== MUSIC_DEFAULT_MIN_DURATION;
  }
  function filterLocale() { return SidecarI18n.lang === 'en-XA' ? 'en' : SidecarI18n.lang; }
  // What the note under the search says while the filters are shut: whole sentences, with the
  // genre names as data joined the language's own way.
  function musicFilterNote() {
    const names = [...musicGenres].map(g => musicCore.formatGenreLabel(g)).filter(Boolean);
    let genres = names.join(', ');
    try { genres = new Intl.ListFormat(filterLocale(), { type: 'conjunction' }).format(names); } catch (_) {}
    const lengthOn = musicMinDuration !== MUSIC_DEFAULT_MIN_DURATION;
    const length = [...(musicLengthSelect?.options || [])].find(o => o.value === String(musicMinDuration))?.textContent || '';
    if (names.length && !lengthOn) return t('Showing {{genres}}', { genres });
    if (names.length) return musicMinDuration ? t('Showing {{genres}}, {{length}}', { genres, length }) : t('Showing {{genres}}, any length', { genres });
    return musicMinDuration ? t('Showing tracks {{length}}', { length }) : t('Showing tracks of any length');
  }
  // "Show all": every genre, and the default length.
  function resetMusicFilters() {
    if (!musicFiltersActive()) return;
    genresTouched = true; lengthTouched = true;
    musicGenres.clear();
    musicMinDuration = MUSIC_DEFAULT_MIN_DURATION;
    if (musicLengthSelect) musicLengthSelect.value = String(musicMinDuration);
    musicReleaseDetail = null;
    directoryError('');
    resetReveal();
    refreshJukeboxUpcoming();
    saveGenrePrefs();
    paint();
    musicSearchInput?.focus();
  }
  function paintGenrePicker() {
    if (!musicGenreBtn || !musicGenreOptions || !musicModel || !musicCore) return;
    const authors = musicSubFilter === 'following' && musicFollows ? musicFollows : null;
    const dynamic = musicModel.genres({ freeOnly: true, minDuration: musicMinDuration, authors });
    const seen = new Set(dynamic.map(g => g.value));
    const options = [];
    for (const g of dynamic) options.push({ value: g.value, label: g.label, count: g.count });
    for (const preset of (musicCore.WAVLAKE_GENRES || [])) {
      if (seen.has(preset)) continue;
      seen.add(preset);
      options.push({ value: preset, label: musicCore.formatGenreLabel(preset), count: 0 });
    }
    for (const selectedGenre of musicGenres) {
      if (seen.has(selectedGenre)) continue;
      seen.add(selectedGenre);
      options.push({ value: selectedGenre, label: musicCore.formatGenreLabel(selectedGenre), count: 0 });
    }
    const sig = options.map(o => `${o.value}\u0000${o.label}\u0000${o.count}`).join('\n');
    if (sig !== musicGenreSig) {
      musicGenreSig = sig;
      musicGenreOptions.replaceChildren(...options.map(o => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'stream-music-genre-option';
        btn.dataset.genre = o.value;
        btn.setAttribute('aria-pressed', String(musicGenres.has(o.value)));
        const nameSpan = document.createElement('span');
        nameSpan.textContent = o.label;
        btn.append(nameSpan);
        if (o.count > 0) {
          const countSpan = document.createElement('span');
          countSpan.className = 'stream-music-genre-count';
          countSpan.textContent = `(${o.count})`;
          btn.append(countSpan);
        }
        btn.addEventListener('click', () => toggleMusicGenre(o.value));
        return btn;
      }));
    } else {
      for (const btn of musicGenreOptions.children) {
        btn.setAttribute('aria-pressed', String(musicGenres.has(btn.dataset.genre)));
      }
    }
    if (musicGenreRecent) {
      const currentKey = [...musicGenres].sort().join('\u0000');
      const recentSig = musicRecentGenreSets.map(set => set.join('\u0000')).join('\n');
      if (recentSig !== musicGenreRecentSig) {
        musicGenreRecentSig = recentSig;
        const heading = document.createElement('span');
        heading.className = 'stream-music-genre-recent-title';
        heading.textContent = t('Recent');
        musicGenreRecent.replaceChildren(heading, ...musicRecentGenreSets.map(set => {
          const text = set.map(g => musicCore.formatGenreLabel(g)).join(' · ');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'stream-music-genre-set';
          btn.dataset.setKey = [...set].sort().join('\u0000');
          btn.textContent = text;
          btn.title = text;
          btn.addEventListener('click', () => applyGenreSet(set));
          return btn;
        }));
      }
      for (const btn of musicGenreRecent.querySelectorAll('.stream-music-genre-set')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.setKey === currentKey));
      }
      musicGenreRecent.hidden = !musicRecentGenreSets.length;
    }
    const selectedLabels = [...musicGenres].map(g => musicCore.formatGenreLabel(g));
    if (musicGenreBtnLabel) {
      if (selectedLabels.length === 0) {
        musicGenreBtnLabel.textContent = t('All genres');
        musicGenreBtn.title = t('Filter by genre');
      } else if (selectedLabels.length === 1) {
        musicGenreBtnLabel.textContent = selectedLabels[0];
        musicGenreBtn.title = selectedLabels[0];
      } else {
        musicGenreBtnLabel.textContent = tn('{{count}} genre', '{{count}} genres', selectedLabels.length);
        musicGenreBtn.title = selectedLabels.join(', ');
      }
    }
    musicGenreBtn.classList.toggle('has-selection', musicGenres.size > 0);
    if (musicGenreClearBtn) musicGenreClearBtn.hidden = musicGenres.size === 0;
    if (musicGenreChips) {
      musicGenreChips.replaceChildren(...[...musicGenres].map(g => {
        const label = musicCore.formatGenreLabel(g);
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'stream-music-genre-chip';
        chip.setAttribute('aria-label', t('Remove {{genre}} filter', { genre: label }));
        chip.title = t('Remove {{genre}} filter', { genre: label });
        const text = document.createElement('span');
        text.textContent = label;
        const x = document.createElement('span');
        x.className = 'stream-music-genre-chip-x';
        x.setAttribute('aria-hidden', 'true');
        x.textContent = '×';
        chip.append(text, x);
        chip.addEventListener('click', () => toggleMusicGenre(g));
        return chip;
      }));
    }
    setGenrePanelOpen(musicGenrePanelOpen);
  }
  function buildMusicTrackRow(track, queue, trackIndex = null) {
    const row = document.createElement('div');
    row.className = 'stream-row stream-music-row';
    if (selectedEvent?.key === track.key) row.classList.add('is-active');
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'stream-result stream-music-result';
    if (trackIndex != null) {
      const idx = document.createElement('span'); idx.className = 'stream-music-index'; idx.textContent = String(trackIndex);
      button.append(idx);
    } else {
      const thumb = document.createElement('span'); thumb.className = 'stream-music-thumb'; thumb.setAttribute('aria-hidden', 'true');
      thumb.append(musicNoteIcon());
      if (track.image) {
        const img = document.createElement('img'); img.alt = ''; img.loading = 'eager'; img.referrerPolicy = 'no-referrer'; img.hidden = true;
        img.addEventListener('load', () => { img.hidden = false; });
        img.addEventListener('error', () => { img.hidden = true; });
        img.src = track.image;
        thumb.append(img);
      }
      button.append(thumb);
    }
    const copy = document.createElement('span'); copy.className = 'stream-result-copy';
    const label = document.createElement('span'); label.className = 'stream-result-title'; label.dir = 'auto';
    label.textContent = track.title || t('Untitled track');
    button.title = [label.textContent, track.artist].filter(Boolean).join(' — ');
    const meta = document.createElement('span'); meta.className = 'stream-result-time stream-music-meta'; meta.dir = 'auto';
    const durText = track.duration ? musicCore.formatDuration(track.duration) : '';
    const metaParts = [track.artist, durText].filter(Boolean);
    if (metaParts.length) {
      const metaText = document.createElement('span');
      metaText.textContent = metaParts.join(' · ');
      meta.append(metaText);
    }
    if (track.wavlakeHosted) meta.append(buildWavlakeBadge({ iconOnly: true }));
    copy.append(label, meta);
    button.append(copy);
    button.addEventListener('click', () => playMusic(track, queue));
    const save = document.createElement('button'); save.type = 'button'; save.className = 'stream-bookmark icon-btn';
    const isFav = musicCore.isFavoriteTrack(favoriteTracks, track);
    save.setAttribute('aria-pressed', String(isFav));
    save.title = isFav ? t('Remove from favorites') : t('Add to favorites');
    save.setAttribute('aria-label', save.title);
    save.append(favoriteHeartIcon(isFav));
    save.addEventListener('click', event => {
      event.stopPropagation();
      const next = isFav
        ? musicCore.removeFavoriteTrack(favoriteTracks, track)
        : musicCore.upsertFavoriteTrack(favoriteTracks, track);
      saveFavoriteTracks(next);
    });
    row.append(save);
    const copyAddr = copyAddressButton(track); if (copyAddr) row.append(copyAddr);
    row.append(button);
    return row;
  }
  function buildReleaseRow(release) {
    const row = document.createElement('div'); row.className = 'stream-row stream-music-row stream-release-row';
    const button = document.createElement('button'); button.type = 'button'; button.className = 'stream-result stream-music-result';
    const thumb = document.createElement('span'); thumb.className = 'stream-music-thumb'; thumb.setAttribute('aria-hidden', 'true');
    thumb.append(musicNoteIcon());
    if (release.image) {
      const img = document.createElement('img'); img.alt = ''; img.loading = 'eager'; img.referrerPolicy = 'no-referrer'; img.hidden = true;
      img.addEventListener('load', () => { img.hidden = false; });
      img.addEventListener('error', () => { img.hidden = true; });
      img.src = release.image;
      thumb.append(img);
    }
    button.append(thumb);
    const copy = document.createElement('span'); copy.className = 'stream-result-copy';
    const label = document.createElement('span'); label.className = 'stream-result-title'; label.dir = 'auto';
    label.textContent = release.title || t('Untitled release');
    button.title = [label.textContent, release.artist].filter(Boolean).join(' — ');
    const meta = document.createElement('span'); meta.className = 'stream-result-time stream-music-meta'; meta.dir = 'auto';
    const countLabel = release.trackKeys.length ? tn('{{count}} track', '{{count}} tracks', release.trackKeys.length) : '';
    const metaParts = [release.artist, countLabel].filter(Boolean);
    if (metaParts.length) {
      const metaText = document.createElement('span');
      metaText.textContent = metaParts.join(' · ');
      meta.append(metaText);
    }
    if (release.wavlakeHosted) meta.append(buildWavlakeBadge({ iconOnly: true }));
    copy.append(label, meta);
    button.append(copy);
    button.addEventListener('click', () => {
      detailScroll = directoryContent.scrollTop;
      musicReleaseDetail = release;
      paint();
      loadReleaseTracks(release);
      list.querySelector('.stream-history-back')?.focus();
    });
    const copyAddr = copyAddressButton(release); if (copyAddr) row.append(copyAddr);
    row.append(button);
    return row;
  }
  function drawMusicReleaseDetail(release) {
    const currentRelease = musicModel.releases.get(release.key) || release;
    const content = document.createElement('section'); content.className = 'stream-directory-detail stream-release-detail';
    const header = document.createElement('div'); header.className = 'stream-directory-detail-header';
    const back = document.createElement('button'); back.type = 'button'; back.className = 'stream-history-back ghost';
    back.setAttribute('aria-label', t('Back')); back.title = t('Back');
    back.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 5-7 7 7 7M5 12h14"/></svg>';
    back.onclick = () => { musicReleaseDetail = null; paint(); directoryContent.scrollTop = detailScroll; };
    const heading = document.createElement('h3'); heading.textContent = currentRelease.title || t('Untitled release'); heading.dir = 'auto';
    header.append(back, heading);
    const copyAddr = copyAddressButton(currentRelease); if (copyAddr) header.append(copyAddr);
    content.append(header);
    const { tracks: rawTracks, missing } = musicModel.releaseTracks(currentRelease, { freeOnly: true, minDuration: musicMinDuration });
    const tracks = rawTracks.map(tr => ({ ...tr, releaseAddress: currentRelease.key }));
    const metaLine = document.createElement('p'); metaLine.className = 'stream-result-time stream-music-meta'; metaLine.dir = 'auto';
    const countLabel = currentRelease.trackKeys.length ? tn('{{count}} track', '{{count}} tracks', currentRelease.trackKeys.length) : '';
    const metaParts = [currentRelease.artist, countLabel].filter(Boolean);
    if (metaParts.length) {
      const metaText = document.createElement('span');
      metaText.textContent = metaParts.join(' · ');
      metaLine.append(metaText);
    }
    if (currentRelease.wavlakeHosted) metaLine.append(buildWavlakeBadge());
    if (metaLine.childNodes.length) content.append(metaLine);
    if (tracks.length) {
      const playAll = document.createElement('button'); playAll.type = 'button'; playAll.className = 'primary'; playAll.textContent = t('Play all');
      playAll.onclick = () => playMusic(tracks[0], tracks);
      content.append(playAll);
      const trackList = document.createElement('div'); trackList.className = 'stream-release-tracks';
      tracks.forEach((tr, i) => trackList.append(buildMusicTrackRow(tr, tracks, i + 1)));
      content.append(trackList);
    } else {
      const empty = document.createElement('p'); empty.className = 'stream-empty'; empty.setAttribute('role', 'status');
      empty.textContent = (musicReleaseLoading || (missing.length > 0 && musicLoading))
        ? t('Loading…')
        : currentRelease.trackKeys.length
          ? t('No full tracks available in this release.')
          : t('No tracks found.');
      content.append(empty);
    }
    list.replaceChildren(content);
  }
  function radioWaveIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('cx', '12'); c.setAttribute('cy', '12'); c.setAttribute('r', '2');
    const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p1.setAttribute('d', 'M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14');
    svg.append(c, p1);
    return svg;
  }
  async function runRadioSearch(query = radioSearchQuery) {
    if (!radioCore || !enabled || isLocked()) return;
    radioSearchAbort?.abort(); radioSearchAbort = null;
    const trimmed = String(query || '').trim();
    radioSearchBusy = true; radioSearchFailed = false;
    directoryError('');
    paint();
    const controller = radioSearchAbort = new AbortController();
    try {
      loadRadioFilters();
      const results = await radioCore.searchRadioStations(trimmed, { signal: controller.signal, limit: 30, tag: radioTag, country: radioCountry });
      if (controller.signal.aborted) return;
      radioSearchResults = results;
      radioSearchLoaded = true;
    } catch (_) {
      if (!controller.signal.aborted) {
        radioSearchResults = [];
        // The error line says it; the empty-list text would claim the search ran and found nothing.
        radioSearchFailed = true;
        directoryError(t('Could not search radio stations. Try again.'));
      }
    } finally {
      if (radioSearchAbort === controller) {
        radioSearchAbort = null;
        radioSearchBusy = false;
        paint();
      }
    }
  }
  // ---- Browse stations by genre and country ----------------------------------------------
  // The genre picker's look, holding Radio Browser's most-used tags; one genre at a time,
  // since its search matches a tag list as all-of rather than any-of. Countries are an ISO
  // code underneath and a name in the panel's language on top.
  async function loadRadioFilters() {
    if (!radioCore || radioFiltersLoading || (radioTags && radioCountries)) return;
    radioFiltersLoading = true;
    try {
      const [tags, countries] = await Promise.all([
        radioTags ? Promise.resolve(radioTags) : radioCore.fetchRadioTags().catch(() => null),
        radioCountries ? Promise.resolve(radioCountries) : radioCore.fetchRadioCountries().catch(() => null),
      ]);
      if (tags && tags.length) radioTags = tags;
      if (countries && countries.length) radioCountries = countries;
    } finally {
      radioFiltersLoading = false;
      paintRadioFilters();
    }
  }
  // Each a literal, so translators see every one (radio-core.js holds the list itself).
  const RADIO_GENRE_LABELS = {
    pop: () => t('Pop'), rock: () => t('Rock'), news: () => t('News'), talk: () => t('Talk'),
    classical: () => t('Classical'), jazz: () => t('Jazz'), dance: () => t('Dance'),
    electronic: () => t('Electronic'), house: () => t('House'), techno: () => t('Techno'),
    hiphop: () => t('Hip-hop'), rnb: () => t('R&B'), soul: () => t('Soul'), funk: () => t('Funk'),
    blues: () => t('Blues'), country: () => t('Country'), folk: () => t('Folk'),
    reggae: () => t('Reggae'), latin: () => t('Latin'), metal: () => t('Metal'),
    alternative: () => t('Alternative'), indie: () => t('Indie'), punk: () => t('Punk'),
    oldies: () => t('Oldies'), '60s': () => t('60s'), '70s': () => t('70s'), '80s': () => t('80s'),
    '90s': () => t('90s'), ambient: () => t('Ambient'), chillout: () => t('Chillout'),
    lounge: () => t('Lounge'), easy: () => t('Easy listening'), world: () => t('World music'),
    christian: () => t('Christian'), gospel: () => t('Gospel'), sports: () => t('Sports'),
    comedy: () => t('Comedy'), kids: () => t('Kids'),
  };
  function radioTagLabel(tag) {
    const genre = radioCore?.radioGenreOf ? radioCore.radioGenreOf(tag) : '';
    if (genre && RADIO_GENRE_LABELS[genre]) return RADIO_GENRE_LABELS[genre]();
    return musicCore?.formatGenreLabel ? musicCore.formatGenreLabel(tag) : tag;
  }
  function setRadioTagPanelOpen(open) {
    radioTagPanelOpen = !!open;
    const shown = !musicFavoritesOnly && musicSubFilter === 'stations' && !!radioFilterControl?.open;
    if (radioTagBtn) radioTagBtn.setAttribute('aria-expanded', String(radioTagPanelOpen && shown));
    if (radioTagPanel) radioTagPanel.hidden = !radioTagPanelOpen || !shown;
    if (radioTagChips) radioTagChips.hidden = radioTagPanelOpen || !radioTag || !shown;
  }
  function radioCountryName(code) {
    try { return new Intl.DisplayNames([filterLocale()], { type: 'region' }).of(code) || code; } catch (_) { return code; }
  }
  // Radio's note: a sentence for a genre, one for a country, and one for both, never glued.
  function radioFilterNote() {
    const genre = radioTag ? radioTagLabel(radioTag) : '', country = radioCountry ? radioCountryName(radioCountry) : '';
    if (genre && country) return t('Showing {{genre}} in {{country}}', { genre, country });
    if (country) return t('Showing stations in {{country}}', { country });
    return t('Showing {{genre}}', { genre });
  }
  function setRadioFilter({ tag = radioTag, country = radioCountry } = {}) {
    if (tag === radioTag && country === radioCountry) return;
    radioTag = tag; radioCountry = country;
    directoryError(''); resetReveal();
    paintRadioFilters();
    clearTimeout(radioSearchTimer);
    runRadioSearch(radioSearchQuery);
  }
  function paintRadioFilters() {
    if (!radioFilterRow) return;
    const isStations = !musicFavoritesOnly && musicSubFilter === 'stations';
    // The filter button shows once there is something to filter by, or a filter to undo.
    const canFilter = !!(radioTags || radioCountries || radioTag || radioCountry);
    if (radioFilterControl) radioFilterControl.button.hidden = !isStations || !canFilter;
    radioFilterRow.hidden = !isStations || !canFilter || !radioFilterControl?.open;
    if (radioTagBtn) {
      radioTagBtn.hidden = !radioTags && !radioTag;
      const label = radioTag ? radioTagLabel(radioTag) : t('All genres');
      radioTagBtnLabel.textContent = label;
      radioTagBtn.title = radioTag ? label : t('Filter by genre');
      radioTagBtn.classList.toggle('has-selection', !!radioTag);
    }
    if (radioTagClearBtn) radioTagClearBtn.hidden = !radioTag;
    if (radioTagOptions) {
      const options = [...(radioTags || [])];
      if (radioTag && !options.some(o => o.value === radioTag)) options.unshift({ value: radioTag, count: 0 });
      const sig = options.map(o => o.value).join('\n');
      if (sig !== radioTagSig) {
        radioTagSig = sig;
        radioTagOptions.replaceChildren(...options.map(o => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'stream-music-genre-option';
          btn.dataset.genre = o.value;
          const nameSpan = document.createElement('span');
          nameSpan.textContent = radioTagLabel(o.value);
          btn.append(nameSpan);
          btn.addEventListener('click', () => {
            setRadioFilter({ tag: radioTag === o.value ? '' : o.value });
            setRadioTagPanelOpen(false);
            radioTagBtn?.focus();
          });
          return btn;
        }));
      }
      for (const btn of radioTagOptions.children) btn.setAttribute('aria-pressed', String(btn.dataset.genre === radioTag));
    }
    if (radioTagChips) {
      if (radioTag) {
        const label = radioTagLabel(radioTag);
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'stream-music-genre-chip';
        chip.setAttribute('aria-label', t('Remove {{genre}} filter', { genre: label }));
        chip.title = t('Remove {{genre}} filter', { genre: label });
        const text = document.createElement('span'); text.textContent = label;
        const x = document.createElement('span'); x.className = 'stream-music-genre-chip-x'; x.setAttribute('aria-hidden', 'true'); x.textContent = '×';
        chip.append(text, x);
        chip.addEventListener('click', () => setRadioFilter({ tag: '' }));
        radioTagChips.replaceChildren(chip);
      } else radioTagChips.replaceChildren();
    }
    if (radioCountrySelect) {
      radioCountrySelect.hidden = !radioCountries && !radioCountry;
      let names = null;
      try { names = new Intl.DisplayNames([SidecarI18n.lang === 'en-XA' ? 'en' : SidecarI18n.lang], { type: 'region' }); } catch (_) {}
      const list = (radioCountries || []).map(c => {
        let name = c.name;
        try { name = names?.of(c.code) || c.name; } catch (_) {}
        return { code: c.code, name };
      });
      if (radioCountry && !list.some(c => c.code === radioCountry)) list.push({ code: radioCountry, name: radioCountry });
      let collator = null;
      try { collator = new Intl.Collator(SidecarI18n.lang === 'en-XA' ? 'en' : SidecarI18n.lang); } catch (_) {}
      list.sort((a, b) => collator ? collator.compare(a.name, b.name) : a.name.localeCompare(b.name));
      const sig = SidecarI18n.lang + '\n' + list.map(c => c.code).join(',');
      if (sig !== radioCountrySig) {
        radioCountrySig = sig;
        const all = document.createElement('option'); all.value = ''; all.textContent = t('All countries');
        radioCountrySelect.replaceChildren(all, ...list.map(c => { const o = document.createElement('option'); o.value = c.code; o.textContent = c.name; return o; }));
      }
      radioCountrySelect.value = radioCountry;
      radioCountrySelect.classList.toggle('has-selection', !!radioCountry);
    }
    setRadioTagPanelOpen(radioTagPanelOpen);
    radioFilterControl?.paint();
  }

  async function addRadioStationFromInput(rawUrl, opts = {}) {
    if (!radioCore || !enabled || isLocked() || radioAddBusy) return;
    radioAddBusy = true;
    directoryError('');
    if (radioAddBtn) radioAddBtn.disabled = true;
    try {
      const res = await radioCore.resolveStationInput(rawUrl, opts);
      if (res.error) {
        directoryError(
          res.error === 'playlist-fetch-failed'
            ? t('Could not load that playlist link. Try a direct stream URL or import the .pls file.')
            : res.error === 'empty-playlist'
              ? t('No playable radio stream found in that playlist.')
              : t('Enter a valid public radio stream or .pls / .m3u link.')
        );
        return;
      }
      let station = res.station;
      const match = radioCore.findMatchingStation(station, radioSearchResults);
      if (match) {
        station = radioCore.normalizeSavedStation({
          ...match,
          ...station,
          name: opts.name ? station.name : (match.name || station.name),
          image: station.image || match.image,
          homepage: station.homepage || match.homepage,
          tags: station.tags.length ? station.tags : match.tags,
          country: station.country || match.country,
          codec: station.codec || match.codec,
          bitrate: station.bitrate || match.bitrate,
          candidates: [...new Set([...station.candidates, ...match.candidates])].slice(0, 12),
        }) || station;
      }
      const nextSaved = radioCore.upsertStation(savedRadioStations, station, { preferName: !!opts.name });
      await saveRadioStations(nextSaved);
      if (radioAddInput) radioAddInput.value = '';
      const activeStation = radioCore.findMatchingStation(station, savedRadioStations) || station;
      playRadioStation(activeStation, savedRadioStations);
    } finally {
      radioAddBusy = false;
      if (radioAddBtn) radioAddBtn.disabled = false;
    }
  }
  function buildRadioStationRow(station, queue, isSaved) {
    const row = document.createElement('div');
    row.className = 'stream-row stream-music-row stream-radio-row';
    if (radioMode && radioStation?.key === station.key) row.classList.add('is-active');
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'stream-result stream-music-result';
    const thumb = document.createElement('span'); thumb.className = 'stream-music-thumb stream-radio-thumb'; thumb.setAttribute('aria-hidden', 'true');
    const monogramText = radioCore.stationMonogram ? radioCore.stationMonogram(station.name, station.sourceUrl || station.url) : '';
    if (monogramText) {
      const mono = document.createElement('span');
      mono.className = 'stream-radio-monogram';
      mono.textContent = monogramText;
      mono.setAttribute('data-len', String([...monogramText].length));
      thumb.append(mono);
    } else {
      thumb.append(radioWaveIcon());
    }
    if (station.image) {
      const img = document.createElement('img'); img.alt = ''; img.loading = 'eager'; img.referrerPolicy = 'no-referrer'; img.hidden = true;
      img.addEventListener('load', () => { img.hidden = !usableStationImage(img); });
      img.addEventListener('error', () => { img.hidden = true; });
      img.src = station.image;
      thumb.append(img);
    }
    button.append(thumb);
    const copy = document.createElement('span'); copy.className = 'stream-result-copy';
    const label = document.createElement('span'); label.className = 'stream-result-title'; label.dir = 'auto';
    label.textContent = station.name || t('Radio station');
    const metaText = radioCore.formatStationMeta(station);
    let hostText = '';
    try { hostText = new URL(station.sourceUrl || station.url).hostname; } catch (_) {}
    button.title = [label.textContent, metaText || hostText].filter(Boolean).join(' — ');
    const meta = document.createElement('span'); meta.className = 'stream-result-time stream-music-meta'; meta.dir = 'auto';
    meta.textContent = metaText || hostText;
    copy.append(label, meta);
    button.append(copy);
    button.addEventListener('click', () => playRadioStation(station, queue));
    const save = document.createElement('button'); save.type = 'button'; save.className = 'stream-bookmark icon-btn';
    save.setAttribute('aria-pressed', String(isSaved));
    save.title = isSaved ? t('Remove from favorites') : t('Add to favorites');
    save.setAttribute('aria-label', save.title);
    save.append(favoriteHeartIcon(isSaved));
    save.addEventListener('click', event => {
      event.stopPropagation();
      const next = isSaved
        ? radioCore.removeStation(savedRadioStations, station)
        : radioCore.upsertStation(savedRadioStations, station);
      saveRadioStations(next);
    });
    row.append(save);
    const copyBtn = document.createElement('button'); copyBtn.type = 'button'; copyBtn.className = 'stream-copy icon-btn';
    copyBtn.title = t('Copy stream link'); copyBtn.setAttribute('aria-label', copyBtn.title);
    copyBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
    // Says it worked, the way the stream rows' copy button does: a tick and "Copied" for a moment.
    const copyIcon = copyBtn.innerHTML, copyLabel = copyBtn.title;
    let copyTimer = null;
    const showCopy = (label, tick) => {
      copyBtn.title = label; copyBtn.setAttribute('aria-label', label);
      copyBtn.innerHTML = tick ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>' : copyIcon;
      clearTimeout(copyTimer);
      if (label !== copyLabel) copyTimer = setTimeout(() => showCopy(copyLabel, false), 1500);
    };
    copyBtn.addEventListener('click', async event => {
      event.stopPropagation();
      try { await navigator.clipboard.writeText(station.sourceUrl || station.url); showCopy(t('Copied'), true); }
      catch (_) { showCopy(t('Could not copy'), false); }
    });
    row.append(copyBtn);
    row.append(button);
    return row;
  }
  function paintRadioStations() {
    if (!radioCore) return;
    paintRadioFilters();
    const trimmed = radioSearchQuery.trim();
    const filtered = !!(radioTag || radioCountry);
    let { saved, results } = radioCore.dedupeStations(savedRadioStations, radioSearchResults, trimmed);
    if (radioTag) saved = saved.filter(st => (st.tags || []).some(tag => String(tag).toLowerCase() === radioTag));
    if (radioCountry) saved = saved.filter(st => st.country === radioCountry);
    // RECENTLY PLAYED, above the popular list and only when nothing narrows it: a search or
    // a filter is asking for something else. A station already in favorites shows there.
    const recent = !trimmed && !filtered
      ? recentRadioStations.filter(st => !radioCore.findMatchingStation(st, saved)).slice(0, 5)
      : [];
    if (recent.length) results = results.filter(st => !radioCore.findMatchingStation(st, recent));
    const combinedQueue = [...saved, ...recent, ...results];
    listTotals.main = combinedQueue.length; listTotals.more = 0;
    const nodes = [];
    if (/^https?:\/\//i.test(trimmed) && radioCore.safeRadioUrl(trimmed, { allowHttp: true })) {
      const quickAdd = document.createElement('button');
      quickAdd.type = 'button';
      quickAdd.className = 'primary';
      quickAdd.textContent = t('Add and play pasted stream');
      quickAdd.onclick = () => addRadioStationFromInput(trimmed);
      nodes.push(quickAdd);
    }
    if (saved.length) {
      const h = document.createElement('p'); h.className = 'stream-radio-section-heading'; h.textContent = t('Favorite stations');
      nodes.push(h);
      for (const st of saved) nodes.push(buildRadioStationRow(st, combinedQueue, true));
    }
    if (recent.length) {
      const head = document.createElement('div');
      head.className = 'stream-favorites-section-head';
      const h = document.createElement('p'); h.className = 'stream-radio-section-heading'; h.textContent = t('Recently played');
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'stream-favorites-action';
      clear.textContent = t('Clear');
      clear.setAttribute('aria-label', t('Clear recently played'));
      clear.onclick = () => saveRecentRadioStations([]);
      head.append(h, clear);
      nodes.push(head);
      for (const st of recent) nodes.push(buildRadioStationRow(st, combinedQueue, false));
    }
    if (results.length) {
      const h = document.createElement('p'); h.className = 'stream-radio-section-heading';
      h.textContent = trimmed || filtered ? t('Search results') : t('Popular stations');
      nodes.push(h);
      for (const st of results.slice(0, reveal.main)) nodes.push(buildRadioStationRow(st, combinedQueue, false));
    }
    if (!saved.length && !results.length && !recent.length && !nodes.length && !radioSearchFailed) {
      const p = document.createElement('p'); p.className = 'stream-empty'; p.setAttribute('role', 'status');
      p.textContent = radioSearchBusy
        ? t('Searching radio stations…')
        : trimmed
          ? t('No stations found. Paste a stream link above to add one.')
          : filtered
            ? t('No stations match these filters.')
            : t('No stations loaded yet.');
      nodes.push(p);
    }
    list.replaceChildren(...nodes);
    foot.main.hidden = !results.length;
    if (results.length) paintFoot('main', results.length, t('No more stations.'));
    list.setAttribute('aria-busy', String(radioSearchBusy));
    scheduleEndCheck();
  }
  function paintMusicFavorites() {
    const trimmed = favoritesQuery.trim();
    const songs = musicCore ? musicCore.filterFavoriteTracks(favoriteTracks, trimmed).map(hydrateFavoriteTrack) : [];
    const stations = radioCore ? radioCore.dedupeStations(savedRadioStations, [], trimmed).saved : [];
    const totalSavedSongs = favoriteTracks.length;
    const totalSavedStations = radioCore ? savedRadioStations.length : 0;
    // Favorites follow the tab: songs under Music, stations under Radio.
    const scope = musicSubFilter === 'stations' && radioCore ? 'stations' : 'songs';
    const hasAnyFavorites = scope === 'songs' ? totalSavedSongs > 0 : totalSavedStations > 0;
    const nodes = [];
    const visibleSongs = scope === 'stations' ? [] : songs;
    const visibleStations = scope === 'songs' ? [] : stations;
    const totalCount = visibleSongs.length + visibleStations.length;
    listTotals.main = totalCount; listTotals.more = 0;
    let remaining = reveal.main;
    if (visibleSongs.length && remaining > 0) {
      const head = document.createElement('div');
      head.className = 'stream-favorites-section-head';
      const h = document.createElement('p');
      h.className = 'stream-radio-section-heading';
      h.textContent = t('Favorite songs');
      head.append(h);
      if (visibleSongs.length >= 2) {
        const shuffleBtn = document.createElement('button');
        shuffleBtn.type = 'button';
        shuffleBtn.className = 'stream-favorites-action';
        shuffleBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>';
        const shuffleLabel = document.createElement('span');
        shuffleLabel.textContent = t('Shuffle');
        shuffleBtn.append(shuffleLabel);
        shuffleBtn.onclick = () => startJukebox(true, { favorites: true });
        head.append(shuffleBtn);
      }
      nodes.push(head);
      const shownSongs = visibleSongs.slice(0, remaining);
      for (const tr of shownSongs) nodes.push(buildMusicTrackRow(tr, visibleSongs));
      remaining -= shownSongs.length;
    }
    if (visibleStations.length && remaining > 0) {
      const h = document.createElement('p');
      h.className = 'stream-radio-section-heading';
      h.textContent = t('Favorite stations');
      nodes.push(h);
      const shownStations = visibleStations.slice(0, remaining);
      for (const st of shownStations) nodes.push(buildRadioStationRow(st, visibleStations, true));
    }
    if (!totalCount) {
      const p = document.createElement('p');
      p.className = 'stream-empty';
      p.setAttribute('role', 'status');
      p.textContent = hasAnyFavorites && trimmed
        ? t('No matching favorites.')
        : scope === 'songs'
          ? t('No favorite songs yet. Tap the heart on a song to save it here.')
          : t('No favorite stations yet. Tap the heart on a station to save it here.');
      nodes.push(p);
    }
    list.replaceChildren(...nodes);
    foot.main.hidden = totalCount <= reveal.main;
    if (totalCount > reveal.main) paintFoot('main', totalCount);
    list.setAttribute('aria-busy', 'false');
    scheduleEndCheck();
  }
  function syncDirectorySaveButtons() {
    const inRadio = category === 'music' && !!musicCore;
    const inPodcasts = category === 'podcasts' && !!podcastCore;
    const savedBtn = document.getElementById('stream-saved-toggle');
    const favBtn = document.getElementById('stream-favorites-toggle');
    if (savedBtn) {
      savedBtn.hidden = inRadio || inPodcasts;
      savedBtn.setAttribute('aria-pressed', String(!inRadio && savedOnly));
    }
    if (favBtn) {
      favBtn.hidden = !inRadio;
      favBtn.setAttribute('aria-pressed', String(inRadio && musicFavoritesOnly));
    }
    if (typeof updateBackup === 'function') updateBackup();
  }
  function syncMusicSubFilterButtons() {
    if (!musicSubRow) return;
    for (const c of musicSubRow.children) {
      c.setAttribute('aria-pressed', String(!musicFavoritesOnly && c.dataset.subfilter === musicSubFilter));
    }
  }
  function syncMusicControlsMode() {
    const isFavorites = musicFavoritesOnly;
    const isStations = !isFavorites && musicSubFilter === 'stations';
    const hideTrackFilters = isStations || isFavorites;
    if (hideTrackFilters) musicGenrePanelOpen = false;
    syncDirectorySaveButtons();
    syncMusicSubFilterButtons();
    if (musicSearchInput) {
      musicSearchInput.placeholder = isFavorites
        ? t('Filter favorites…')
        : isStations
          ? t('Search radio stations…')
          : t('Search tracks, artists…');
      musicSearchInput.setAttribute('aria-label', isFavorites
        ? t('Filter favorites')
        : isStations
          ? t('Search radio stations')
          : t('Search tracks'));
      const desired = isFavorites ? favoritesQuery : isStations ? radioSearchQuery : musicSearch;
      if (musicSearchInput.value !== desired) musicSearchInput.value = desired;
    }
    // Genre and length sit behind the filter button. Favorites has neither, so the button hides
    // there rather than doing nothing; Radio has its own.
    if (musicFilterControl) musicFilterControl.button.hidden = hideTrackFilters;
    if (musicFilterRow) musicFilterRow.hidden = hideTrackFilters || !musicFilterControl?.open;
    setGenrePanelOpen(musicGenrePanelOpen);
    // The jukebox is a way to play, not a filter: it sits at the end of the pills. Favorites has
    // its own shuffle.
    if (musicJukeboxBtn) musicJukeboxBtn.hidden = isFavorites;
    if (radioAddToggle) {
      radioAddToggle.hidden = !isStations;
      radioAddToggle.setAttribute('aria-expanded', String(radioAddOpen));
    }
    if (radioAddBar) radioAddBar.hidden = !isStations || !radioAddOpen;
    // Radio has no Recent / Following / Releases: the row belongs to Music.
    if (musicSubRow) musicSubRow.hidden = musicSubFilter === 'stations' && !!radioCore;
    if (!isStations) radioTagPanelOpen = false;
    paintRadioFilters();
  }
  function paintMusic() {
    const more = document.getElementById('stream-more-list');
    const actions = directory.querySelector('.stream-directory-actions');
    more.replaceChildren(); more.hidden = true;
    document.getElementById('stream-more-toggle').hidden = true;
    foot.more.hidden = true;
    if (musicControls) musicControls.hidden = !!musicReleaseDetail;
    actions.hidden = !!musicReleaseDetail;
    syncMusicControlsMode();
    if (musicFavoritesOnly) {
      paintMusicFavorites();
      return;
    }
    if (musicSubFilter === 'stations' && radioCore) {
      paintRadioStations();
      return;
    }
    paintGenrePicker();
    syncJukeboxUi();
    if (musicReleaseDetail) {
      foot.main.hidden = true;
      document.getElementById('stream-advanced').hidden = true;
      drawMusicReleaseDetail(musicReleaseDetail);
      list.setAttribute('aria-busy', String(musicReleaseLoading));
      return;
    }
    const query = musicSearch.trim();
    const emptyMsg = text => {
      const p = document.createElement('p'); p.className = 'stream-empty'; p.setAttribute('role', 'status'); p.textContent = text;
      list.replaceChildren(p);
    };
    const busy = musicLoading || musicGenreLoading;
    if (query) {
      const results = musicSearchResults
        ? musicSearchResults.listTracks({ freeOnly: true, genres: musicGenres, minDuration: musicMinDuration })
        : [];
      listTotals.main = results.length; listTotals.more = 0;
      if (musicSearchBusy && !results.length) emptyMsg(t('Searching…'));
      else if (!results.length) emptyMsg(t('No tracks found.'));
      else list.replaceChildren(...results.slice(0, reveal.main).map(tr => buildMusicTrackRow(tr, results)));
      foot.main.hidden = false; paintFoot('main', results.length, t('No more tracks.'));
      list.setAttribute('aria-busy', String(musicSearchBusy));
      scheduleEndCheck();
      return;
    }
    if (musicSubFilter === 'releases') {
      const releases = musicModel.listReleases({ genres: musicGenres });
      listTotals.main = releases.length; listTotals.more = 0;
      if (!releases.length) emptyMsg(busy ? t('Looking for music…') : t('No releases found.'));
      else list.replaceChildren(...releases.slice(0, reveal.main).map(buildReleaseRow));
      foot.main.hidden = false; paintFoot('main', releases.length, t('No more releases.'));
      list.setAttribute('aria-busy', String(busy));
      scheduleEndCheck();
      return;
    }
    if (musicSubFilter === 'following') {
      if (!window.SidecarStreamChatAccount?.identity()) {
        listTotals.main = 0; listTotals.more = 0;
        emptyMsg(t('Sign in to see music from artists you follow.'));
        foot.main.hidden = true; list.setAttribute('aria-busy', 'false');
        return;
      }
      const tracks = musicFollows
        ? musicModel.listTracks({ freeOnly: true, authors: musicFollows, genres: musicGenres, minDuration: musicMinDuration })
        : [];
      listTotals.main = tracks.length; listTotals.more = 0;
      if (!tracks.length) emptyMsg((busy || musicFollowsLoading) ? t('Looking for music…') : t('No tracks from people you follow yet.'));
      else list.replaceChildren(...tracks.slice(0, reveal.main).map(tr => buildMusicTrackRow(tr, tracks)));
      foot.main.hidden = false; paintFoot('main', tracks.length, t('No more tracks.'));
      list.setAttribute('aria-busy', String(busy || musicFollowsLoading));
      scheduleEndCheck();
      return;
    }
    const tracks = musicModel.listTracks({ freeOnly: true, genres: musicGenres, minDuration: musicMinDuration });
    listTotals.main = tracks.length; listTotals.more = 0;
    if (!tracks.length) emptyMsg(busy ? t('Looking for music…') : t('No tracks found.'));
    else list.replaceChildren(...tracks.slice(0, reveal.main).map(tr => buildMusicTrackRow(tr, tracks)));
    foot.main.hidden = false; paintFoot('main', tracks.length, t('No more tracks.'));
    list.setAttribute('aria-busy', String(busy));
    scheduleEndCheck();
  }
  function paint() {
    paintYuleCard();
    paintStreamFilter();
    if (musicControls) musicControls.hidden = true;
    if (podcastControls) podcastControls.hidden = true;
    syncDirectorySaveButtons();
    if (category === 'podcasts' && podcastCore) { paintPodcasts(); return; }
    if (category === 'music' && !savedOnly && musicCore) { paintMusic(); return; }
    const more = document.getElementById('stream-more-list');
    const actions=directory.querySelector('.stream-directory-actions');
    actions.hidden=!!detailItem;
    if(detailItem){
      list.replaceChildren();more.replaceChildren();foot.main.hidden=foot.more.hidden=true;
      detailItem=model.events.get(detailItem.key)||detailItem;more.hidden=true;document.getElementById('stream-advanced').hidden=true;drawDirectoryDetails(detailItem);return;
    }
    const all = savedOnly ? savedStreams : category==='upcoming' ? model.upcoming() : category==='past' ? model.past() : model.live();
    // The filter and search narrow the list and its More fold alike.
    const items = filterStreams(all);
    // Behind More: streams with no title, and ones that look like a test of the setup. A stream
    // you saved is there because you chose it, so only the missing title moves it.
    const behindMore = item => savedOnly ? item.title === 'Untitled livestream' : SidecarStreams.behindMore(item);
    const named = items.filter(item => !behindMore(item));
    const untitled = items.filter(behindMore);
    listTotals.main=named.length;listTotals.more=untitled.length;
    if (!items.length) { const p=document.createElement('p');p.className='stream-empty';p.setAttribute('role','status');p.textContent=all.length ? filteredEmptyText() : savedOnly ? t('No saved streams yet.') : (lookingForStreams || historyBusy) ? t('Looking for streams…') : category==='upcoming' ? t('No upcoming streams found.') : category==='past' ? t('No past streams found.') : t('No live streams found. Try refreshing.');list.replaceChildren(p); }
    else syncRows(list,named.slice(0,reveal.main));
    syncRows(more,untitled.slice(0,reveal.more));
    // Rows that left the lists are forgotten, so a long session does not hold every stream it saw.
    const keep=new Set([...named.slice(0,reveal.main),...untitled.slice(0,reveal.more)].map(item=>item.key));
    for(const key of [...rowCache.keys()])if(!keep.has(key))rowCache.delete(key);
    document.getElementById('stream-more-toggle').hidden = !untitled.length;
    more.hidden = !untitled.length || !moreOpen;
    foot.main.hidden=false;foot.more.hidden=more.hidden;
    paintFoot('main',named.length);paintFoot('more',untitled.length);
    const loading=historyBusy || historyPaging;
    list.setAttribute('aria-busy',String(loading));more.setAttribute('aria-busy',String(loading));
    scheduleEndCheck();
  }
  let directoryPaintTimer=null;
  function queueDirectoryPaint() {
    if(directoryPaintTimer!==null)return;
    directoryPaintTimer=setTimeout(()=>{directoryPaintTimer=null;paint();},100);
  }
  const liveChecks=new Map();
  let liveCheckTimer=null, liveCheckRun=null;
  function scheduleLiveChecks(){
    if(liveCheckTimer!==null)return;
    liveCheckTimer=setTimeout(()=>{liveCheckTimer=null;checkOlderLiveStreams();},200);
  }
  async function checkOlderLiveStreams(){
    if(!enabled || isLocked() || !pool || !discoveryAbort || liveCheckRun===discoveryGeneration)return;
    const run=discoveryGeneration,signal=discoveryAbort.signal,now=Date.now()/1000;
    const urls=[...new Set([...model.events.values()].filter(item=>item.status==='live' && item.url && !item.room && now-item.updated>=3600)
      .sort((a,b)=>b.updated-a.updated).map(item=>item.url))];
    // Two concurrent probes, with a cooldown per URL, bound work for noisy relays.
    const pending=urls.filter(url=>![...model.events.values()].some(item=>item.status==='live' && item.url===url && now-item.updated<3600) && (!liveChecks.has(url)||now-liveChecks.get(url)>60)).sort((a,b)=>(liveChecks.get(a)||0)-(liveChecks.get(b)||0));
    let cursor=0;liveCheckRun=run;
    try { await Promise.all([0,1].map(async()=>{
      for(;cursor<Math.min(20,pending.length) && !signal.aborted;){
        const url=pending[cursor++];liveChecks.set(url,now);
        const active=await SidecarStreams.advancingPlaylist(url,signal);
        if(run!==discoveryGeneration || signal.aborted)return;
        if(active)model.verified.set(url,Date.now()/1000);else model.verified.delete(url);
        queueDirectoryPaint();
      }
    })); } finally {if(liveCheckRun===run)liveCheckRun=null; }
  }
  function disconnect() { disconnectMusic(); clearTimeout(liveCheckTimer);liveCheckTimer=null;liveChecks.clear(); historyBusy=false; chat?.close(); clearTimeout(directoryPaintTimer);directoryPaintTimer=null;discoveryGeneration++; discoveryAbort?.abort(); discoveryAbort=null; subscription?.close(); subscription=null; pool?.destroy(); pool=null; clearInterval(timer);timer=null; }
  // The streamer's avatar and name open their profile card in the panel, as chat names do. The
  // link to the web client stays as the fallback when no account is available to show it.
  function openHostProfile(event) {
    const bridge = window.SidecarStreamChatAccount;
    if (!selectedHost || !bridge?.identity()) return;
    event.preventDefault();
    bridge.profile(selectedHost);
  }
  document.getElementById('stream-host').addEventListener('click', openHostProfile);
  function discover(resetHistory=false) {
    if (!enabled || isLocked()) return;
    if (category === 'podcasts' && podcastCore) {
      disconnect();
      paint();
      // Refresh asks every feed again; opening the list asks only the ones not checked lately.
      refreshPodcasts(resetHistory);
      return;
    }
    if (category === 'music' && !savedOnly && musicCore) {
      disconnect();
      if (musicFavoritesOnly) {
        paint();
        return;
      }
      if (musicSubFilter === 'stations' && radioCore) {
        if (resetHistory || !radioSearchLoaded) runRadioSearch(radioSearchQuery);
        else paint();
        return;
      }
      discoverMusic(resetHistory);
      return;
    }
    disconnect(); lookingForStreams = true; paint();
    const run=discoveryGeneration; discoveryAbort=new AbortController();
    // Public, read-only discovery; never authenticate or keep the keystore awake.
    pool = new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
    subscription = pool.subscribeMany(relays,
      { kinds:[30311], since:Math.floor(Date.now()/1000)-7*86400, limit:1000 },
      { abort:discoveryAbort.signal, onevent:event=>{if(run===discoveryGeneration && model.accept(event)){queueDirectoryPaint();scheduleLiveChecks();}}, oneose:()=>{if(run===discoveryGeneration){lookingForStreams=false;paint();}} });
    timer=setInterval(()=>{paint();scheduleLiveChecks();},30000);
    scheduleLiveChecks();
    if(category!=='live' && !savedOnly && (resetHistory || !historyLoaded))loadHistory(resetHistory);
  }
  function positionDirectory() {
    // Closing panels remain visible during their animation, but no longer take over the app.
    const open=!directory.hidden && feedToggle.getAttribute('aria-expanded')==='true';
    const playing=!root.hidden;
    document.documentElement.classList.toggle('stream-directory-active',open && playing);
    if(!open || !directory.classList.contains('stream-idle-directory'))return;
    directory.classList.toggle('stream-playing-directory',playing);
    const top=playing?root.getBoundingClientRect().bottom:(entry?.closest('.topbar')?.getBoundingClientRect().bottom || 56);
    let bottom=window.innerHeight;
    for(const id of ['relax-status','payment-status','mining-status']){
      const bar=document.getElementById(id);
      if(bar && bar.getClientRects().length && !bar.classList.contains('hidden'))bottom=Math.min(bottom,bar.getBoundingClientRect().top);
    }
    directory.style.top=top+'px';directory.style.height=Math.max(0,bottom-top)+'px';directory.style.maxHeight=directory.style.height;
  }
  window.addEventListener('resize',positionDirectory);
  for(const id of ['relax-status','payment-status','mining-status']){
    const bar=document.getElementById(id);
    if(bar){new ResizeObserver(positionDirectory).observe(bar);new MutationObserver(positionDirectory).observe(bar,{attributes:true,attributeFilter:['class','hidden']});}
  }
  const backup=document.createElement('div');backup.className='stream-bookmark-backup';backup.hidden=true;
  const backupRow=document.createElement('div');backupRow.className='stream-backup-row';
  const backupCopy=document.createElement('div');backupCopy.className='stream-backup-copy';
  const backupHeading=document.createElement('span');backupHeading.className='stream-backup-heading';backupHeading.textContent=t('Encrypted backup');
  const backupLabel=document.createElement('p'),backupStatus=document.createElement('p');backupLabel.dir='auto';backupStatus.setAttribute('role','status');backupStatus.setAttribute('aria-live','polite');
  backupCopy.append(backupHeading,backupLabel);
  const backupActions=document.createElement('div');backupActions.className='stream-backup-actions';
  const saveRemote=document.createElement('button'),loadRemote=document.createElement('button');
  for(const [button,label,path] of [
    [saveRemote,t('Save to account'),'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5'],
    [loadRemote,t('Restore from account'),'M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5']
  ]) {
    button.type='button';button.className='icon-btn';button.title=label;button.setAttribute('aria-label',label);
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
    for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'2','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))icon.setAttribute(key,value);
    const shape=document.createElementNS('http://www.w3.org/2000/svg','path');shape.setAttribute('d',path);icon.append(shape);button.append(icon);backupActions.append(button);
  }
  backupRow.append(backupCopy,backupActions);backup.append(backupRow,backupStatus);directory.append(backup);
  let backupBusy=false,backupNoticeTimer;
  function isAudioFavoritesBackupMode() {
    return category === 'music' && musicFavoritesOnly && !musicReleaseDetail && !!musicCore;
  }
  function updateBackup(){
    const audioFav = isAudioFavoritesBackupMode();
    const bridge = audioFav ? window.SidecarAudioFavorites : window.SidecarStreamBookmarks;
    const who = bridge?.identity();
    backup.hidden = !(savedOnly || audioFav) || !who;
    backupLabel.textContent = who?.name || ''; backupLabel.title = backupLabel.textContent;
    backup.setAttribute('aria-busy', String(backupBusy));
    saveRemote.disabled = loadRemote.disabled = backupBusy || !who;
  }
  async function transferBookmarks(restore){
    const audioFav = isAudioFavoritesBackupMode();
    const bridge = audioFav ? window.SidecarAudioFavorites : window.SidecarStreamBookmarks;
    const who = bridge?.identity(); if(!who || backupBusy) return;
    backupBusy = true; clearTimeout(backupNoticeTimer); updateBackup(); backupStatus.textContent = (restore ? t('Restoring…') : t('Saving…'));
    try{
      if (audioFav) {
        if (restore) {
          const restored = await bridge.restore(who.pubkey);
          if (bridge.identity()?.pubkey !== who.pubkey) throw new Error('Account changed');
          if (restored === null) { backupStatus.textContent = t('No saved favorites found for this account.'); return; }
          const mergedSongs = musicCore.mergeFavoriteTracks(favoriteTracks, restored.songs);
          if (!await saveFavoriteTracks(mergedSongs)) throw new Error('Storage failed');
          if (radioCore && Array.isArray(restored.stations)) {
            const mergedStations = radioCore.mergeStations(savedRadioStations, restored.stations);
            if (!await saveRadioStations(mergedStations)) throw new Error('Storage failed');
          }
        } else {
          await bridge.save({ songs: favoriteTracks, stations: savedRadioStations }, who.pubkey);
        }
        if (bridge.identity()?.pubkey === who.pubkey) backupStatus.textContent = (restore ? t('Favorites restored.') : t('Favorites saved to your account.'));
      } else {
        if(restore){const items=await bridge.restore(who.pubkey);if(bridge.identity()?.pubkey!==who.pubkey)throw new Error('Account changed');
          if(items===null){backupStatus.textContent=t('No saved streams found for this account.');return;}
          if(!await saveBookmarks(SidecarStreams.mergeBookmarks(savedStreams,items)))throw new Error('Storage failed');
        }else await bridge.save(savedStreams,who.pubkey);
        if(bridge.identity()?.pubkey===who.pubkey)backupStatus.textContent=(restore?t('Streams restored.'):t('Streams saved to your account.'));
      }
    }catch(_){if(bridge.identity()?.pubkey===who.pubkey)backupStatus.textContent=(audioFav?t('Could not sync favorites. Check your connection and try again.'):t('Could not sync streams. Check your connection and try again.'));}
    finally{backupBusy=false;updateBackup();backupNoticeTimer=setTimeout(()=>{backupStatus.textContent='';},7000);}
  }
  saveRemote.onclick=()=>transferBookmarks(false);loadRemote.onclick=()=>transferBookmarks(true);
  window.addEventListener('sidecar-chat-account',()=>{backupStatus.textContent='';updateBackup();musicFollows=null;if(category==='music' && musicSubFilter==='following' && !directory.hidden)loadFollowingMusic();});
  function categoryTabIcon(value) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({
      class: 'stream-category-icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.9',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    })) svg.setAttribute(k, v);
    const el = (tag, attrs) => {
      const node = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      svg.append(node);
    };
    if (value === 'live') {
      // Broadcast waves around a live center dot
      el('circle', { cx: '12', cy: '12', r: '2.2', fill: 'currentColor', stroke: 'none' });
      el('path', { d: 'M8.5 15.5a5 5 0 0 1 0-7m7 0a5 5 0 0 1 0 7M5.6 18.4a9 9 0 0 1 0-12.8m12.8 0a9 9 0 0 1 0 12.8' });
    } else if (value === 'upcoming') {
      // Scheduled calendar
      el('rect', { x: '3', y: '5', width: '18', height: '16', rx: '2' });
      el('path', { d: 'M16 3v4M8 3v4M3 10h18' });
    } else if (value === 'past') {
      // Replay / history clock
      el('path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' });
      el('path', { d: 'M3 3v5h5M12 7v5l3 2' });
    } else if (value === 'music') {
      // Beamed eighth notes
      el('path', { d: 'M9 18V5l12-2v13' });
      el('circle', { cx: '6', cy: '18', r: '3' });
      el('circle', { cx: '18', cy: '16', r: '3' });
    } else if (value === 'podcasts') {
      // Studio microphone (reserved for Podcasts tab)
      el('rect', { x: '9', y: '2.5', width: '6', height: '11', rx: '3' });
      el('path', { d: 'M5 10.5a7 7 0 0 0 14 0M12 17.5V21M8.5 21h7' });
    } else {
      // Radio receiver with tilted antenna, speaker bars, and tuning dial
      el('path', { d: 'M5 8 17 3' });
      el('rect', { x: '3', y: '8', width: '18', height: '13', rx: '2' });
      el('circle', { cx: '15.5', cy: '14.5', r: '2.5' });
      el('path', { d: 'M7 12.5h4M7 16h4' });
    }
    return svg;
  }
  const filters=document.createElement('div');filters.className='stream-category-tabs';filters.setAttribute('role','group');filters.setAttribute('aria-label',t('Stream categories'));
  const categoryTabs = [['live',t('Live')],['upcoming',t('Upcoming')],['past',t('Past')],
    ...(musicCore ? [['music',t('Music')],...(radioCore?[['radio',t('Radio')]]:[])] : []),
    ...(podcastCore ? [['podcasts',t('Podcasts')]] : [])];
  for(const [value,label] of categoryTabs) {
    const button=document.createElement('button');button.type='button';
    button.setAttribute('data-category', value);
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed',String(value===currentTab()));
    const textSpan = document.createElement('span');
    textSpan.className = 'stream-category-label';
    textSpan.textContent = label;
    button.append(categoryTabIcon(value), textSpan);
    button.onclick=()=>{
      const prevCategory = category;
      // Music and Radio both live in the music category; the stations filter is what makes it Radio.
      if (currentTab() !== value) favoritesQuery = ''; // a favorites filter belongs to the tab it was typed in
      if (value === 'radio') { if (musicSubFilter !== 'stations') lastTrackSubFilter = musicSubFilter; musicSubFilter = 'stations'; }
      else if (value === 'music' && musicSubFilter === 'stations') musicSubFilter = lastTrackSubFilter;
      directoryError('');category=(value==='radio'?'music':value);detailItem=null;savedOnly=false;moreOpen=false;paintMoreToggle();resetReveal();musicFavoritesOnly=false;musicReleaseDetail=null;
      closePodcastShow();podcastNotice='';
      syncDirectorySaveButtons();updateBackup();
      paintCategoryTabs();
      if (value === 'podcasts') {
        // Feeds come from their own hosts, not relays: the stream subscription is let go.
        disconnect(); paint(); refreshPodcasts(false);
      } else if (value === 'music' || value === 'radio') {
        if (musicSubFilter === 'stations' && radioCore) {
          if (!radioSearchLoaded) runRadioSearch(radioSearchQuery);
          else paint();
        } else if (!musicPool) discover();
        else { paint(); if (musicSubFilter === 'following' && !musicFollows) loadFollowingMusic(); }
      } else {
        if (prevCategory === 'music' || !pool) discover();
        else { paint(); if (value!=='live' && !historyLoaded) loadHistory(); }
      }
    };
    filters.append(button);
  }
  directory.insertBefore(filters,list);
  // SEARCH AND FILTER FOR LIVE, UPCOMING, PAST AND SAVED, above the tabs. Music and Radio have
  // their own search, so the row hides there. The filter button opens a row of pills (the Music
  // tab's parts); a filter that is on colors the icon and fills its knobs, and while the pills are
  // closed a line says what is showing, with a way back to everything.
  const streamSearchBlock=document.createElement('div');streamSearchBlock.className='stream-directory-search';
  const streamSearchRow=document.createElement('div');streamSearchRow.className='stream-directory-search-row';
  const streamSearchInput=document.createElement('input');streamSearchInput.type='search';streamSearchInput.className='stream-music-search';
  streamSearchInput.placeholder=t('Search streams…');streamSearchInput.setAttribute('aria-label',t('Search streams'));
  streamSearchInput.autocomplete='off';streamSearchInput.spellcheck=false;
  const streamFilterControl=filterToggle({id:'stream-directory-filters',isActive:()=>streamFilter!=='all',
    note:()=>streamFilter==='rooms' ? t('Showing audio rooms') : t('Showing video only'),
    onReset:()=>{setStreamFilter('all');streamSearchInput.focus();},onToggle:()=>paintStreamFilter()});
  const streamFilterButton=streamFilterControl.button;
  streamSearchRow.append(streamSearchInput,streamFilterButton);
  const streamFilterPills=document.createElement('div');streamFilterPills.id='stream-directory-filters';
  streamFilterPills.className='stream-music-subfilters stream-directory-filters';streamFilterPills.setAttribute('role','group');
  streamFilterPills.setAttribute('aria-label',t('Filters'));streamFilterPills.hidden=true;
  const streamFilterPillList=[['all',t('All')],['video',t('Video')],['rooms',t('Audio rooms')]].map(([value,label])=>{
    const pill=document.createElement('button');pill.type='button';pill.className='stream-music-subfilter';pill.textContent=label;pill.setAttribute('data-filter',value);
    pill.addEventListener('click',()=>setStreamFilter(value));
    streamFilterPills.append(pill);
    return pill;
  });
  const streamFilterNote=streamFilterControl.note;
  streamSearchBlock.append(streamSearchRow,streamFilterPills,streamFilterNote);
  directory.insertBefore(streamSearchBlock,filters);
  // The search stays pinned above the pinned tabs as the list scrolls. Its height changes with the
  // pills and the note, so the tabs' offset follows it.
  if(typeof ResizeObserver==='function')new ResizeObserver(()=>directory.style.setProperty('--stream-search-h',(streamSearchBlock.hidden?0:streamSearchBlock.offsetHeight)+'px')).observe(streamSearchBlock);
  streamFilterBuilt=true;
  let streamSearchTimer=null;
  streamSearchInput.addEventListener('input',()=>{
    clearTimeout(streamSearchTimer);
    streamSearchTimer=setTimeout(()=>{streamSearchTimer=null;if(streamQuery===streamSearchInput.value)return;streamQuery=streamSearchInput.value;restartStreamList();paint();},150);
  });
  function setStreamFilter(value){
    if(streamFilter===value){paintStreamFilter();return;}
    streamFilter=value;restartStreamList();paint();
  }
  // A new filter or search starts the list from its top, keeping the rows already built.
  function restartStreamList(){reveal.main=reveal.more=REVEAL_BATCH;historyStalled=false;directoryContent.scrollTop=0;}
  function paintStreamFilter(){
    if(!streamFilterBuilt)return;
    streamSearchBlock.hidden=!!detailItem || (category==='music' && !savedOnly && !!musicCore) || (category==='podcasts' && !!podcastCore);
    streamFilterControl.paint();
    streamFilterPills.hidden=!streamFilterControl.open;
    for(const pill of streamFilterPillList)pill.setAttribute('aria-pressed',String(pill.getAttribute('data-filter')===streamFilter));
  }
  function paintCategoryTabs() {
    const tab = currentTab();
    for (const child of filters.children) child.setAttribute('aria-pressed', String(child.dataset.category === tab));
    paintStreamFilter();
  }
  if (musicCore) {
    musicControls = document.createElement('div');
    musicControls.className = 'stream-music-controls';
    musicControls.hidden = true;
    const searchInput = musicSearchInput = document.createElement('input');
    searchInput.type = 'search'; searchInput.className = 'stream-music-search';
    searchInput.placeholder = t('Search tracks, artists…');
    searchInput.setAttribute('aria-label', t('Search tracks'));
    searchInput.autocomplete = 'off'; searchInput.spellcheck = false;
    searchInput.addEventListener('input', () => {
      if (musicFavoritesOnly) {
        favoritesQuery = searchInput.value;
        resetReveal();
        paint();
        return;
      }
      if (musicSubFilter === 'stations' && radioCore) {
        radioSearchQuery = searchInput.value;
        clearTimeout(radioSearchTimer);
        paint();
        radioSearchTimer = setTimeout(() => runRadioSearch(radioSearchQuery), 350);
        return;
      }
      musicSearch = searchInput.value;
      clearTimeout(musicSearchTimer);
      if (!musicSearch.trim()) { musicSearchResults = null; musicSearchBusy = false; paint(); return; }
      musicSearchTimer = setTimeout(() => runMusicSearch(musicSearch), 350);
    });
    searchInput.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || musicFavoritesOnly || musicSubFilter !== 'stations' || !radioCore) return;
      const val = searchInput.value.trim();
      if (/^https?:\/\//i.test(val) && radioCore.safeRadioUrl(val, { allowHttp: true })) {
        event.preventDefault();
        addRadioStationFromInput(val);
      } else {
        clearTimeout(radioSearchTimer);
        runRadioSearch(val);
      }
    });
    // The search row: the field, then Radio's + and the filter button at the inline end.
    const searchRow = document.createElement('div');
    searchRow.className = 'stream-directory-search-row';
    musicFilterControl = filterToggle({ id: 'stream-music-filters', isActive: musicFiltersActive, note: musicFilterNote, onReset: resetMusicFilters,
      onToggle: () => { if (!musicFilterControl.open) musicGenrePanelOpen = false; syncMusicControlsMode(); } });
    const subRow = musicSubRow = document.createElement('div');
    subRow.className = 'stream-music-subfilters';
    subRow.setAttribute('role', 'group');
    subRow.setAttribute('aria-label', t('Music filters'));
    const subTabs = [['recent', t('Recent')], ['following', t('Following')], ['releases', t('Releases')]];
    for (const [subVal, subLabel] of subTabs) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'stream-music-subfilter'; btn.textContent = subLabel;
      btn.dataset.subfilter = subVal;
      btn.setAttribute('aria-pressed', String(!musicFavoritesOnly && subVal === musicSubFilter));
      btn.onclick = () => {
        musicFavoritesOnly = false; musicSubFilter = lastTrackSubFilter = subVal; musicReleaseDetail = null; directoryError(''); resetReveal();
        syncDirectorySaveButtons();
        syncMusicSubFilterButtons();
        paint();
        if (subVal === 'stations' && radioCore) {
          if (!radioSearchLoaded) runRadioSearch(radioSearchQuery);
        } else {
          if (!musicPool) discoverMusic();
          else if (subVal === 'following') loadFollowingMusic();
        }
      };
      subRow.append(btn);
    }
    const filterRow = musicFilterRow = document.createElement('div');
    filterRow.className = 'stream-music-filter-row';
    filterRow.id = 'stream-music-filters';
    filterRow.hidden = true;
    musicGenreBtn = document.createElement('button');
    musicGenreBtn.type = 'button';
    musicGenreBtn.className = 'stream-music-genre-trigger';
    musicGenreBtn.setAttribute('aria-expanded', 'false');
    musicGenreBtn.setAttribute('aria-controls', 'stream-music-genre-panel');
    musicGenreBtn.setAttribute('aria-label', t('Genres'));
    musicGenreBtnLabel = document.createElement('span');
    musicGenreBtnLabel.className = 'stream-music-genre-trigger-label';
    musicGenreBtnLabel.textContent = t('All genres');
    const genreCaret = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k, v] of Object.entries({ class: 'stream-music-genre-caret', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) genreCaret.setAttribute(k, v);
    const genreCaretPath = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    genreCaretPath.setAttribute('points', '6 9 12 15 18 9');
    genreCaret.append(genreCaretPath);
    musicGenreBtn.append(musicGenreBtnLabel, genreCaret);
    musicGenreBtn.addEventListener('click', () => {
      setGenrePanelOpen(!musicGenrePanelOpen);
      if (musicGenrePanelOpen) paintGenrePicker();
    });
    musicGenrePanel = document.createElement('div');
    musicGenrePanel.id = 'stream-music-genre-panel';
    musicGenrePanel.className = 'stream-music-genre-panel';
    musicGenrePanel.setAttribute('role', 'region');
    musicGenrePanel.setAttribute('aria-label', t('Select genres'));
    musicGenrePanel.hidden = true;
    const genrePanelHead = document.createElement('div');
    genrePanelHead.className = 'stream-music-genre-panel-head';
    const genrePanelTitle = document.createElement('span');
    genrePanelTitle.className = 'stream-music-genre-panel-title';
    genrePanelTitle.textContent = t('Select genres');
    musicGenreClearBtn = document.createElement('button');
    musicGenreClearBtn.type = 'button';
    musicGenreClearBtn.className = 'stream-music-genre-action';
    musicGenreClearBtn.textContent = t('Clear');
    musicGenreClearBtn.hidden = true;
    musicGenreClearBtn.addEventListener('click', () => clearMusicGenres());
    const genreDoneBtn = document.createElement('button');
    genreDoneBtn.type = 'button';
    genreDoneBtn.className = 'stream-music-genre-action';
    genreDoneBtn.textContent = t('Done');
    genreDoneBtn.addEventListener('click', () => { setGenrePanelOpen(false); musicGenreBtn?.focus(); });
    genrePanelHead.append(genrePanelTitle, musicGenreClearBtn, genreDoneBtn);
    musicGenreRecent = document.createElement('div');
    musicGenreRecent.className = 'stream-music-genre-recent';
    musicGenreRecent.setAttribute('role', 'group');
    musicGenreRecent.setAttribute('aria-label', t('Recent genre sets'));
    musicGenreRecent.hidden = true;
    musicGenreOptions = document.createElement('div');
    musicGenreOptions.className = 'stream-music-genre-options';
    musicGenrePanel.append(genrePanelHead, musicGenreRecent, musicGenreOptions);
    musicGenreChips = document.createElement('div');
    musicGenreChips.className = 'stream-music-genre-chips';
    musicGenreChips.setAttribute('aria-label', t('Selected genres'));
    musicGenreChips.hidden = true;
    musicLengthSelect = document.createElement('select');
    musicLengthSelect.className = 'stream-music-select stream-music-length';
    musicLengthSelect.setAttribute('aria-label', t('Minimum track length'));
    for (const [sec, label] of [['0', t('Any length')], ['30', t('30s+')], ['60', t('1m+')], ['120', t('2m+')]]) {
      const opt = document.createElement('option');
      opt.value = sec; opt.textContent = label;
      musicLengthSelect.append(opt);
    }
    musicLengthSelect.value = String(musicMinDuration);
    musicLengthSelect.addEventListener('change', () => {
      musicMinDuration = Number(musicLengthSelect.value) || 0;
      lengthTouched = true;
      directoryError('');
      resetReveal();
      refreshJukeboxUpcoming();
      saveGenrePrefs();
      paint();
    });
    musicJukeboxBtn = document.createElement('button');
    musicJukeboxBtn.type = 'button';
    musicJukeboxBtn.className = 'stream-music-jukebox';
    musicJukeboxBtn.setAttribute('aria-pressed', 'false');
    musicJukeboxBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>';
    musicJukeboxBtn.addEventListener('click', () => {
      if (jukeboxMode) stopJukebox();
      else startJukebox(true);
    });
    filterRow.append(musicGenreBtn, musicLengthSelect);
    subRow.append(musicJukeboxBtn);
    if (radioCore) {
      radioAddBar = document.createElement('form');
      radioAddBar.className = 'stream-radio-add';
      radioAddBar.id = 'stream-radio-add';
      radioAddBar.hidden = true;
      // + shows and hides the row for adding a station by its link or playlist file.
      radioAddToggle = document.createElement('button');
      radioAddToggle.type = 'button';
      radioAddToggle.className = 'stream-directory-filter-toggle stream-radio-add-toggle';
      radioAddToggle.setAttribute('aria-label', t('Add a station'));
      radioAddToggle.title = t('Add a station');
      radioAddToggle.setAttribute('aria-expanded', 'false');
      radioAddToggle.setAttribute('aria-controls', 'stream-radio-add');
      radioAddToggle.hidden = true;
      radioAddToggle.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
      radioAddToggle.addEventListener('click', () => {
        radioAddOpen = !radioAddOpen;
        syncMusicControlsMode();
        if (radioAddOpen) radioAddInput?.focus();
      });
      radioAddInput = document.createElement('input');
      radioAddInput.type = 'text';
      radioAddInput.inputMode = 'url';
      radioAddInput.className = 'stream-radio-add-url';
      radioAddInput.placeholder = t('Paste stream or .pls / .m3u link…');
      radioAddInput.setAttribute('aria-label', t('Add radio stream link'));
      radioAddInput.autocomplete = 'off';
      radioAddInput.spellcheck = false;
      radioFileInput = document.createElement('input');
      radioFileInput.type = 'file';
      radioFileInput.accept = '.pls,.m3u,.m3u8,audio/x-scpls,audio/x-mpegurl';
      radioFileInput.hidden = true;
      radioFileInput.addEventListener('change', async () => {
        const file = radioFileInput.files?.[0];
        radioFileInput.value = '';
        if (!file) return;
        try {
          const text = await file.text();
          addRadioStationFromInput('', { fileText: text, fileName: file.name });
        } catch (_) {
          directoryError(t('Could not read that playlist file.'));
        }
      });
      const importBtn = document.createElement('button');
      importBtn.type = 'button';
      importBtn.className = 'stream-radio-import';
      importBtn.title = t('Import .pls or .m3u file');
      importBtn.setAttribute('aria-label', importBtn.title);
      importBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
      importBtn.addEventListener('click', () => radioFileInput.click());
      radioAddBtn = document.createElement('button');
      radioAddBtn.type = 'submit';
      radioAddBtn.className = 'stream-radio-add-btn';
      radioAddBtn.textContent = t('Add');
      radioAddBar.addEventListener('submit', event => {
        event.preventDefault();
        addRadioStationFromInput(radioAddInput.value);
      });
      radioAddBar.append(radioAddInput, radioFileInput, importBtn, radioAddBtn);
    }
    if (radioCore) {
      radioFilterRow = document.createElement('div');
      radioFilterRow.className = 'stream-music-filter-row stream-radio-filter-row';
      radioFilterRow.id = 'stream-radio-filters';
      radioFilterRow.hidden = true;
      radioFilterControl = filterToggle({ id: 'stream-radio-filters', isActive: () => !!(radioTag || radioCountry), note: radioFilterNote,
        onReset: () => { setRadioFilter({ tag: '', country: '' }); musicSearchInput?.focus(); },
        onToggle: () => { if (!radioFilterControl.open) radioTagPanelOpen = false; paintRadioFilters(); } });
      radioTagBtn = document.createElement('button');
      radioTagBtn.type = 'button';
      radioTagBtn.className = 'stream-music-genre-trigger';
      radioTagBtn.setAttribute('aria-expanded', 'false');
      radioTagBtn.setAttribute('aria-controls', 'stream-radio-tag-panel');
      radioTagBtn.setAttribute('aria-label', t('Genres'));
      radioTagBtnLabel = document.createElement('span');
      radioTagBtnLabel.className = 'stream-music-genre-trigger-label';
      radioTagBtnLabel.textContent = t('All genres');
      radioTagBtn.append(radioTagBtnLabel, genreCaret.cloneNode(true));
      radioTagBtn.addEventListener('click', () => setRadioTagPanelOpen(!radioTagPanelOpen));
      radioCountrySelect = document.createElement('select');
      radioCountrySelect.className = 'stream-music-select stream-radio-country';
      radioCountrySelect.setAttribute('aria-label', t('Filter by country'));
      radioCountrySelect.addEventListener('change', () => setRadioFilter({ country: radioCountrySelect.value }));
      radioFilterRow.append(radioTagBtn, radioCountrySelect);
      radioTagPanel = document.createElement('div');
      radioTagPanel.id = 'stream-radio-tag-panel';
      radioTagPanel.className = 'stream-music-genre-panel';
      radioTagPanel.setAttribute('role', 'region');
      radioTagPanel.setAttribute('aria-label', t('Select a genre'));
      radioTagPanel.hidden = true;
      const tagHead = document.createElement('div');
      tagHead.className = 'stream-music-genre-panel-head';
      const tagTitle = document.createElement('span');
      tagTitle.className = 'stream-music-genre-panel-title';
      tagTitle.textContent = t('Select a genre');
      radioTagClearBtn = document.createElement('button');
      radioTagClearBtn.type = 'button';
      radioTagClearBtn.className = 'stream-music-genre-action';
      radioTagClearBtn.textContent = t('Clear');
      radioTagClearBtn.hidden = true;
      radioTagClearBtn.addEventListener('click', () => setRadioFilter({ tag: '' }));
      const tagDone = document.createElement('button');
      tagDone.type = 'button';
      tagDone.className = 'stream-music-genre-action';
      tagDone.textContent = t('Done');
      tagDone.addEventListener('click', () => { setRadioTagPanelOpen(false); radioTagBtn?.focus(); });
      tagHead.append(tagTitle, radioTagClearBtn, tagDone);
      radioTagOptions = document.createElement('div');
      radioTagOptions.className = 'stream-music-genre-options';
      radioTagPanel.append(tagHead, radioTagOptions);
      radioTagChips = document.createElement('div');
      radioTagChips.className = 'stream-music-genre-chips';
      radioTagChips.setAttribute('aria-label', t('Selected genres'));
      radioTagChips.hidden = true;
    }
    paintGenrePicker();
    syncJukeboxUi();
    searchRow.append(searchInput, ...(radioAddToggle ? [radioAddToggle] : []), ...(radioFilterControl ? [radioFilterControl.button] : []), musicFilterControl.button);
    musicControls.append(searchRow, ...(radioAddBar ? [radioAddBar] : []), musicFilterControl.note, ...(radioFilterControl ? [radioFilterControl.note] : []),
      subRow, filterRow, musicGenrePanel, musicGenreChips, ...(radioFilterRow ? [radioFilterRow, radioTagPanel, radioTagChips] : []));
    directory.insertBefore(musicControls, list);
  }
  // ---- Podcasts: the list ------------------------------------------------------------------
  // Latest (the newest episodes of every show), Shows (the shows themselves) and one show's
  // episodes. A show is added by its feed address or from an OPML file another app exported.
  if (podcastCore) {
    podcastControls = document.createElement('div');
    podcastControls.className = 'stream-music-controls stream-podcast-controls';
    podcastControls.hidden = true;
    const searchRow = document.createElement('div');
    searchRow.className = 'stream-directory-search-row';
    podcastSearchInput = document.createElement('input');
    podcastSearchInput.type = 'search'; podcastSearchInput.className = 'stream-music-search';
    podcastSearchInput.placeholder = t('Filter episodes and shows…');
    podcastSearchInput.setAttribute('aria-label', t('Filter episodes and shows'));
    podcastSearchInput.autocomplete = 'off'; podcastSearchInput.spellcheck = false;
    podcastSearchInput.addEventListener('input', () => { podcastQuery = podcastSearchInput.value; resetReveal(); paint(); });
    podcastSearchInput.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || !pastedFeedUrl(podcastSearchInput.value)) return;
      event.preventDefault();
      addPodcastFromInput(podcastSearchInput.value);
    });
    // + shows and hides the row for adding a show by its feed address or an OPML file.
    podcastAddToggle = document.createElement('button');
    podcastAddToggle.type = 'button';
    podcastAddToggle.className = 'stream-directory-filter-toggle stream-radio-add-toggle';
    podcastAddToggle.setAttribute('aria-label', t('Add a show'));
    podcastAddToggle.title = t('Add a show');
    podcastAddToggle.setAttribute('aria-expanded', 'false');
    podcastAddToggle.setAttribute('aria-controls', 'stream-podcast-add');
    podcastAddToggle.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
    podcastAddToggle.addEventListener('click', () => {
      podcastAddOpen = !podcastAddOpen;
      syncPodcastControls();
      if (podcastAddOpen) podcastAddInput?.focus();
    });
    podcastAddBar = document.createElement('form');
    podcastAddBar.className = 'stream-radio-add';
    podcastAddBar.id = 'stream-podcast-add';
    podcastAddBar.hidden = true;
    podcastAddInput = document.createElement('input');
    podcastAddInput.type = 'text';
    podcastAddInput.inputMode = 'url';
    podcastAddInput.className = 'stream-radio-add-url';
    podcastAddInput.placeholder = t('Paste a podcast feed address…');
    podcastAddInput.setAttribute('aria-label', t('Podcast feed address'));
    podcastAddInput.autocomplete = 'off';
    podcastAddInput.spellcheck = false;
    podcastFileInput = document.createElement('input');
    podcastFileInput.type = 'file';
    podcastFileInput.accept = '.opml,.xml,text/x-opml,text/xml,application/xml';
    podcastFileInput.hidden = true;
    podcastFileInput.addEventListener('change', () => {
      const file = podcastFileInput.files?.[0];
      podcastFileInput.value = '';
      if (file) importPodcastOpml(file);
    });
    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'stream-radio-import';
    importBtn.title = t('Import an OPML file');
    importBtn.setAttribute('aria-label', importBtn.title);
    importBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
    importBtn.addEventListener('click', () => podcastFileInput.click());
    podcastAddBtn = document.createElement('button');
    podcastAddBtn.type = 'submit';
    podcastAddBtn.className = 'stream-radio-add-btn';
    podcastAddBtn.textContent = t('Add');
    podcastAddBar.addEventListener('submit', event => {
      event.preventDefault();
      addPodcastFromInput(podcastAddInput.value);
    });
    podcastAddBar.append(podcastAddInput, podcastFileInput, importBtn, podcastAddBtn);
    podcastSubRow = document.createElement('div');
    podcastSubRow.className = 'stream-music-subfilters';
    podcastSubRow.setAttribute('role', 'group');
    podcastSubRow.setAttribute('aria-label', t('Podcast views'));
    for (const [view, label] of [['latest', t('Latest')], ['shows', t('Shows')]]) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'stream-music-subfilter'; btn.textContent = label;
      btn.dataset.podcastView = view;
      btn.addEventListener('click', () => { podcastView = view; podcastNotice = ''; closePodcastShow(); directoryError(''); resetReveal(); paint(); });
      podcastSubRow.append(btn);
    }
    searchRow.append(podcastSearchInput, podcastAddToggle);
    podcastControls.append(searchRow, podcastAddBar, podcastSubRow);
    directory.insertBefore(podcastControls, list);
  }
  function syncPodcastControls() {
    if (!podcastControls) return;
    if (podcastSearchInput && podcastSearchInput.value !== podcastQuery) podcastSearchInput.value = podcastQuery;
    podcastAddToggle?.setAttribute('aria-expanded', String(podcastAddOpen));
    if (podcastAddBar) podcastAddBar.hidden = !podcastAddOpen;
    if (podcastAddBtn) podcastAddBtn.disabled = podcastAddBusy;
    for (const btn of podcastSubRow?.children || []) btn.setAttribute('aria-pressed', String(btn.dataset.podcastView === podcastView));
  }
  // A feed address typed or pasted into the filter: offered as a show to add, not filtered for.
  function pastedFeedUrl(value) {
    const text = String(value || '').trim();
    return podcastCore && /^(?:https?|feed|pcast|itpc|podcast):/i.test(text) ? podcastCore.safeFeedUrl(text) : null;
  }
  function podcastMicIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    for (const [k, v] of Object.entries({ x: '9', y: '2.5', width: '6', height: '11', rx: '3' })) rect.setAttribute(k, v);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M5 10.5a7 7 0 0 0 14 0M12 17.5V21M8.5 21h7');
    svg.append(rect, path);
    return svg;
  }
  function podcastThumb(src) {
    const thumb = document.createElement('span');
    thumb.className = 'stream-music-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    thumb.append(podcastMicIcon());
    if (src) {
      // Hidden until it loads: a broken image shows the microphone instead.
      const img = document.createElement('img');
      img.alt = ''; img.loading = 'eager'; img.referrerPolicy = 'no-referrer'; img.hidden = true;
      img.addEventListener('load', () => { img.hidden = false; });
      img.addEventListener('error', () => { img.hidden = true; });
      img.src = src;
      thumb.append(img);
    }
    return thumb;
  }
  function podcastMinutes(seconds) {
    return SidecarI18n.fmtNum(Math.max(1, Math.round(seconds / 60)), { style: 'unit', unit: 'minute', unitDisplay: 'short' });
  }
  function podcastDate(ms) {
    if (!ms) return '';
    const date = new Date(ms);
    return SidecarI18n.fmtDate(date, date.getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { dateStyle: 'medium' });
  }
  // How long, how much is left, or that it was heard to the end.
  function episodeProgressText(ep) {
    const entry = podcastPositions[ep.key];
    if (entry?.done) return t('Played');
    const total = entry?.d || ep.duration || 0;
    if (entry && entry.t > 0 && total > entry.t) return t('{{time}} left', { time: podcastMinutes(total - entry.t) });
    return total > 0 ? podcastMinutes(total) : '';
  }
  // A row's second line: the show's or author's name, which the feed wrote and so takes its own
  // direction, then the date and time, which follow the interface's.
  function podcastMeta(name, ...parts) {
    const meta = document.createElement('span');
    meta.className = 'stream-result-time stream-podcast-meta';
    const bits = [];
    if (name) { const who = document.createElement('span'); who.dir = 'auto'; who.textContent = name; bits.push(who); }
    // A date or a time left moves to the next line whole, never split as "21 / min left".
    for (const part of parts) if (part) { const bit = document.createElement('span'); bit.className = 'stream-podcast-meta-part'; bit.textContent = part; bits.push(bit); }
    bits.forEach((bit, i) => { if (i) meta.append(' · '); meta.append(bit); });
    return meta;
  }
  function buildEpisodeRow(ep, queue, { showName = true } = {}) {
    const row = document.createElement('div');
    row.className = 'stream-row stream-music-row stream-podcast-row';
    const entry = podcastPositions[ep.key];
    if (podcastMode && podcastEpisode?.key === ep.key) row.classList.add('is-active');
    if (entry?.done) row.classList.add('is-played');
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'stream-result stream-music-result';
    button.append(podcastThumb(ep.image || ep.showImage));
    const copy = document.createElement('span'); copy.className = 'stream-result-copy';
    const label = document.createElement('span'); label.className = 'stream-result-title'; label.dir = 'auto';
    label.textContent = ep.title || t('Untitled episode');
    const meta = podcastMeta(showName ? ep.showTitle : '', podcastDate(ep.published), episodeProgressText(ep));
    copy.append(label, meta);
    const total = entry?.d || ep.duration || 0;
    if (entry && !entry.done && entry.t > 0 && total > 0) {
      const bar = document.createElement('span');
      bar.className = 'stream-podcast-progress';
      bar.style.setProperty('--progress', Math.round(podcastCore.progressOf({ ...entry, d: total }) * 100) + '%');
      copy.append(bar);
    }
    button.append(copy);
    button.title = [label.textContent, meta.textContent].filter(Boolean).join(' — ');
    button.addEventListener('click', () => playEpisode(ep, queue));
    row.append(button);
    return row;
  }
  function buildShowRow(show) {
    const row = document.createElement('div');
    row.className = 'stream-row stream-music-row stream-podcast-row';
    if (podcastMode && podcastEpisode?.showKey === show.key) row.classList.add('is-active');
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'stream-result stream-music-result';
    button.append(podcastThumb(show.image));
    const copy = document.createElement('span'); copy.className = 'stream-result-copy';
    const label = document.createElement('span'); label.className = 'stream-result-title'; label.dir = 'auto';
    let host = '';
    try { host = new URL(show.feedUrl).hostname; } catch (_) {}
    label.textContent = show.title || host;
    const newest = podcastCache[show.key]?.episodes?.[0];
    const meta = podcastFailures.has(show.key) && !newest
      ? podcastMeta('', t('Could not check this feed'))
      : podcastMeta(show.author, newest ? podcastDate(newest.published) : '');
    copy.append(label, meta);
    button.append(copy);
    button.title = [label.textContent, meta.textContent].filter(Boolean).join(' — ');
    button.addEventListener('click', () => openPodcastShow(show));
    row.append(button);
    return row;
  }
  function podcastEmpty(text) {
    const p = document.createElement('p');
    p.className = 'stream-empty';
    p.setAttribute('role', 'status');
    p.textContent = text;
    return p;
  }
  // What sits above the list: a pasted address to add, a note from an import, feeds being checked.
  function podcastLead() {
    const nodes = [];
    const pasted = pastedFeedUrl(podcastQuery);
    if (pasted) {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'primary';
      add.textContent = t('Add this show');
      add.disabled = podcastAddBusy;
      add.addEventListener('click', () => addPodcastFromInput(pasted));
      nodes.push(add);
    }
    const note = podcastNotice || (podcastRefresh ? tn('Checking {{count}} show for new episodes…', 'Checking {{count}} shows for new episodes…', podcastRefresh.total) : '');
    if (note) {
      const p = document.createElement('p');
      p.className = 'stream-podcast-status';
      p.setAttribute('role', 'status');
      p.textContent = note;
      nodes.push(p);
    }
    if (!nodes.length) return [];
    const lead = document.createElement('div');
    lead.className = 'stream-podcast-lead';
    lead.append(...nodes);
    return [lead];
  }
  function podcastQueryMatches(text) {
    const q = podcastQuery.trim().toLocaleLowerCase();
    return !q || pastedFeedUrl(podcastQuery) !== null || String(text || '').toLocaleLowerCase().includes(q);
  }
  function paintPodcasts() {
    const more = document.getElementById('stream-more-list');
    const actions = directory.querySelector('.stream-directory-actions');
    more.replaceChildren(); more.hidden = true;
    document.getElementById('stream-more-toggle').hidden = true;
    foot.more.hidden = true;
    if (podcastControls) podcastControls.hidden = !!podcastDetail;
    actions.hidden = !!podcastDetail;
    syncPodcastControls();
    if (podcastDetail) { drawPodcastShow(); return; }
    const nodes = podcastLead();
    let total = 0;
    if (!podcastShows.length) {
      nodes.push(podcastEmpty(t('Add a show by its feed address, or import an OPML file from another podcast app.')));
    } else if (podcastView === 'shows') {
      const shows = podcastShows.filter(show => podcastQueryMatches(show.title + '\n' + show.author));
      total = shows.length;
      const head = document.createElement('div');
      head.className = 'stream-favorites-section-head';
      const heading = document.createElement('p'); heading.className = 'stream-radio-section-heading'; heading.textContent = t('Your shows');
      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'stream-favorites-action';
      exportBtn.textContent = t('Export OPML');
      exportBtn.addEventListener('click', exportPodcastOpml);
      head.append(heading, exportBtn);
      nodes.push(head);
      if (!shows.length) nodes.push(podcastEmpty(t('No shows match.')));
      for (const show of shows.slice(0, reveal.main)) nodes.push(buildShowRow(show));
    } else {
      const episodes = podcastCore.latestEpisodes(podcastCache, podcastShows, { limit: 200 })
        .filter(ep => podcastQueryMatches(ep.title + '\n' + ep.showTitle));
      total = episodes.length;
      if (!episodes.length) {
        nodes.push(podcastEmpty(podcastQuery.trim() ? t('No episodes match.') : podcastRefresh ? t('Looking for episodes…') : t('No episodes yet. Try refreshing.')));
      }
      for (const ep of episodes.slice(0, reveal.main)) nodes.push(buildEpisodeRow(ep, episodes));
    }
    listTotals.main = total; listTotals.more = 0;
    list.replaceChildren(...nodes);
    foot.main.hidden = !total;
    if (total) paintFoot('main', total, podcastView === 'shows' ? t('No more shows.') : t('No more episodes.'));
    list.setAttribute('aria-busy', String(!!podcastRefresh));
    scheduleEndCheck();
  }

  // ---- Podcasts: one show --------------------------------------------------------------------
  function closePodcastShow() {
    podcastDetailAbort?.abort();
    podcastDetailAbort = null;
    podcastDetail = null; podcastDetailInfo = null; podcastDetailEpisodes = null; podcastDetailBusy = false; podcastDetailError = '';
    podcastUnsubscribeArmed = false;
    clearTimeout(podcastUnsubscribeTimer);
  }
  function withShow(episodes, show) {
    return (episodes || []).map(ep => ({ ...ep, showKey: show.key, showTitle: show.title, showImage: show.image }));
  }
  function openPodcastShow(show) {
    closePodcastShow();
    podcastDetail = show.key;
    podcastNotice = '';
    directoryError('');
    resetReveal();
    paint();
    loadPodcastShow(show.key);
  }
  // A show's page asks its feed for every episode, not just the few the cache keeps.
  async function loadPodcastShow(key) {
    const show = podcastShows.find(s => s.key === key);
    if (!show || !podcastCore) return;
    podcastDetailAbort?.abort();
    const ctl = podcastDetailAbort = new AbortController();
    podcastDetailBusy = true; podcastDetailError = '';
    const res = await podcastCore.fetchShowFeed(show.feedUrl, { signal: ctl.signal });
    if (podcastDetailAbort !== ctl) return;
    podcastDetailAbort = null; podcastDetailBusy = false;
    if (res.error) {
      if (res.error !== 'aborted') podcastDetailError = podcastErrorText(res.error);
    } else {
      const nextKey = adoptFeed(show, res);
      const current = podcastShows.find(s => s.key === nextKey) || show;
      if (podcastDetail === key) podcastDetail = nextKey;
      podcastDetailInfo = res.show;
      podcastDetailEpisodes = withShow(res.episodes, current);
      savePodcastState();
    }
    if (category === 'podcasts' && podcastDetail) paint();
  }
  function drawPodcastShow() {
    const show = podcastShows.find(s => s.key === podcastDetail);
    if (!show) { closePodcastShow(); paintPodcasts(); return; }
    const wrap = document.createElement('div');
    wrap.className = 'stream-directory-detail stream-podcast-detail';
    const header = document.createElement('div'); header.className = 'stream-directory-detail-header';
    const back = document.createElement('button');
    back.type = 'button'; back.className = 'stream-history-back';
    back.setAttribute('aria-label', t('Back to podcasts')); back.title = t('Back to podcasts');
    back.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
    back.addEventListener('click', () => { closePodcastShow(); resetReveal(); paint(); });
    const heading = document.createElement('h3'); heading.dir = 'auto';
    heading.textContent = show.title || t('Podcast');
    header.append(back, heading);
    wrap.append(header);
    if (show.author) {
      const by = document.createElement('p'); by.className = 'stream-result-time'; by.dir = 'auto';
      by.textContent = show.author;
      wrap.append(by);
    }
    if (podcastDetailInfo?.description) {
      const about = document.createElement('p'); about.className = 'stream-directory-description stream-podcast-about'; about.dir = 'auto';
      about.textContent = podcastDetailInfo.description;
      wrap.append(about);
    }
    // The confirm rewrites the button itself, so it costs no extra row (CLAUDE.md, UI rules).
    const actions = document.createElement('div'); actions.className = 'stream-podcast-actions';
    const unsubscribe = document.createElement('button');
    unsubscribe.type = 'button';
    unsubscribe.className = 'stream-podcast-unsubscribe' + (podcastUnsubscribeArmed ? ' is-armed' : '');
    unsubscribe.textContent = podcastUnsubscribeArmed ? t('Tap again to unsubscribe') : t('Unsubscribe');
    unsubscribe.addEventListener('click', () => {
      if (!podcastUnsubscribeArmed) {
        podcastUnsubscribeArmed = true;
        clearTimeout(podcastUnsubscribeTimer);
        podcastUnsubscribeTimer = setTimeout(() => { podcastUnsubscribeArmed = false; if (podcastDetail === show.key) paint(); }, 4000);
        paint();
        list.querySelector('.stream-podcast-unsubscribe')?.focus();
        return;
      }
      unsubscribePodcast(show);
    });
    actions.append(unsubscribe);
    if (show.link) {
      const site = document.createElement('a');
      site.className = 'stream-podcast-site';
      site.href = show.link; site.target = '_blank'; site.rel = 'noopener noreferrer';
      site.textContent = t('Website');
      actions.append(site);
    }
    wrap.append(actions);
    const episodes = podcastDetailEpisodes || withShow(podcastCache[show.key]?.episodes, show);
    const nodes = [wrap];
    if (podcastDetailBusy && !podcastDetailEpisodes) nodes.push(podcastEmpty(t('Loading episodes…')));
    if (podcastDetailError) nodes.push(podcastEmpty(podcastDetailError));
    if (!episodes.length && !podcastDetailBusy && !podcastDetailError) nodes.push(podcastEmpty(t('This show has no episodes to play.')));
    for (const ep of episodes.slice(0, reveal.main)) nodes.push(buildEpisodeRow(ep, episodes, { showName: false }));
    listTotals.main = episodes.length; listTotals.more = 0;
    list.replaceChildren(...nodes);
    foot.main.hidden = !episodes.length;
    if (episodes.length) paintFoot('main', episodes.length, t('No more episodes.'));
    list.setAttribute('aria-busy', String(podcastDetailBusy));
    scheduleEndCheck();
  }
  async function unsubscribePodcast(show) {
    podcastShows = podcastCore.removeShow(podcastShows, show);
    const { [show.key]: _gone, ...rest } = podcastCache;
    podcastCache = rest;
    podcastFailures.delete(show.key);
    closePodcastShow();
    await savePodcastState();
    resetReveal();
    paint();
  }

  // ---- Podcasts: adding, importing, exporting, checking ------------------------------------
  function podcastErrorText(code) {
    if (code === 'invalid-url') return t('Enter a podcast feed address.');
    if (code === 'not-a-feed' || code === 'empty-feed') return t('That address is not a podcast feed.');
    if (code === 'too-large') return t('That feed is too large to load.');
    return t('Could not load that feed. Check the address and try again.');
  }
  // What the feed now says about a show, kept: its name, art and address, and its newest episodes.
  // Returns the show's key, which changes when the feed first reveals its podcast:guid.
  function adoptFeed(show, res) {
    const next = podcastCore.normalizeShow({
      ...show,
      feedUrl: res.show.feedUrl || show.feedUrl,
      guid: res.show.guid || show.guid,
      title: res.show.title || show.title,
      author: res.show.author || show.author,
      image: res.show.image || show.image,
      link: res.show.link || show.link,
    });
    if (!next) return show.key;
    podcastShows = podcastCore.normalizeShows(podcastShows.map(s => (s.key === show.key ? next : s)));
    const kept = podcastCore.findShow(podcastShows, next) || next;
    const cache = { ...podcastCache };
    if (kept.key !== show.key) {
      delete cache[show.key];
      // The episodes' saved places are keyed under the show, so they move with it.
      const positions = podcastCore.moveShowPositions(podcastPositions, show.key, kept.key);
      if (positions !== podcastPositions) {
        podcastPositions = positions;
        podcastPositionsRevision++;
        try {
          if (savedStorage) savedStorage.set({ [podcastCore.POSITIONS_KEY]: positions }).catch(() => {});
          else localStorage.setItem(podcastCore.POSITIONS_KEY, JSON.stringify(positions));
        } catch (_) {}
      }
      if (podcastEpisode?.showKey === show.key && podcastEpisode.key.startsWith(show.key + '#')) {
        podcastEpisode = { ...podcastEpisode, showKey: kept.key, key: kept.key + podcastEpisode.key.slice(show.key.length) };
      }
    }
    cache[kept.key] = podcastCore.cacheEntry(res.episodes);
    podcastCache = cache;
    return kept.key;
  }
  async function savePodcastState({ cache = true } = {}) {
    if (!podcastCore) return false;
    const data = { [podcastCore.SHOWS_KEY]: podcastShows };
    if (cache) data[podcastCore.EPISODE_CACHE_KEY] = podcastCore.normalizeCache(podcastCache, podcastShows);
    podcastShowsRevision++;
    podcastShowsWritten = JSON.stringify(data[podcastCore.SHOWS_KEY]);
    if (cache) podcastCacheWritten = JSON.stringify(data[podcastCore.EPISODE_CACHE_KEY]);
    try {
      if (savedStorage) await savedStorage.set(data);
      else for (const [key, value] of Object.entries(data)) localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (_) {
      directoryError(t('Could not save your podcasts. Try again.'));
      return false;
    }
  }
  async function addPodcastFromInput(raw) {
    if (!podcastCore || !enabled || isLocked() || podcastAddBusy) return;
    const url = podcastCore.safeFeedUrl(raw);
    if (!url) { directoryError(podcastErrorText('invalid-url')); return; }
    podcastAddBusy = true;
    directoryError('');
    podcastNotice = '';
    syncPodcastControls();
    try {
      const res = await podcastCore.fetchShowFeed(url);
      if (res.error) { directoryError(podcastErrorText(res.error)); return; }
      // A feed that has moved, and answers at its new address, is kept at the new one.
      const show = { ...res.show, feedUrl: res.show.feedUrl || url };
      if (!podcastCore.findShow(podcastShows, show) && podcastShows.length >= podcastCore.MAX_SHOWS) {
        directoryError(tn('You can add up to {{count}} show.', 'You can add up to {{count}} shows.', podcastCore.MAX_SHOWS));
        return;
      }
      podcastShows = podcastCore.upsertShow(podcastShows, show);
      const saved = podcastCore.findShow(podcastShows, show);
      if (!saved) { directoryError(podcastErrorText('not-a-feed')); return; }
      podcastCache = { ...podcastCache, [saved.key]: podcastCore.cacheEntry(res.episodes) };
      podcastFailures.delete(saved.key);
      if (!await savePodcastState()) return;
      if (podcastAddInput) podcastAddInput.value = '';
      if (pastedFeedUrl(podcastQuery)) podcastQuery = '';
      podcastAddOpen = false;
      closePodcastShow();
      podcastDetail = saved.key;
      podcastDetailInfo = res.show;
      podcastDetailEpisodes = withShow(res.episodes, saved);
      resetReveal();
      paint();
    } finally {
      podcastAddBusy = false;
      syncPodcastControls();
    }
  }
  async function importPodcastOpml(file) {
    if (!podcastCore || !enabled || isLocked() || podcastAddBusy) return;
    directoryError('');
    if (file.size > podcastCore.MAX_OPML_BYTES) { directoryError(t('That file is too large to import.')); return; }
    let text = '';
    try { text = await file.text(); } catch (_) { directoryError(t('Could not read that file.')); return; }
    const res = podcastCore.parseOpml(text);
    if (res.error === 'too-large') { directoryError(t('That file is too large to import.')); return; }
    if (res.error || !res.feeds.length) { directoryError(t('No podcast feeds found in that file.')); return; }
    let next = podcastShows, added = 0, full = false;
    for (const feed of res.feeds) {
      if (podcastCore.findShow(next, feed)) continue;
      if (next.length >= podcastCore.MAX_SHOWS) { full = true; break; }
      next = podcastCore.upsertShow(next, feed);
      added++;
    }
    podcastShows = next;
    if (!await savePodcastState({ cache: false })) return;
    podcastNotice = full
      ? tn('Added {{count}} show. The list is full, so the rest were left out.', 'Added {{count}} shows. The list is full, so the rest were left out.', added)
      : added ? tn('Added {{count}} show.', 'Added {{count}} shows.', added) : t('Every show in that file is already here.');
    podcastAddOpen = false;
    podcastView = 'shows';
    closePodcastShow();
    resetReveal();
    paint();
    refreshPodcasts(false);
  }
  function exportPodcastOpml() {
    if (!podcastCore || !podcastShows.length) return;
    const blob = new Blob([podcastCore.buildOpml(podcastShows)], { type: 'text/x-opml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sidecar-podcasts.opml';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  // Each feed is asked for straight from its host, three at a time, only while the panel is
  // open; nothing checks in the background. A feed checked in the last half hour is not asked
  // again unless Refresh says so, and neither is one that just failed.
  async function refreshPodcasts(force = false) {
    if (!podcastCore || !enabled || isLocked() || !podcastShows.length) return;
    if (podcastRefresh) {
      if (!force) return;
      podcastRefresh.abort.abort();
    }
    const now = Date.now();
    const due = podcastShows.filter(show => force || (
      !(podcastCache[show.key]?.fetchedAt > now - PODCAST_STALE_MS) && !(podcastFailures.get(show.key) > now - PODCAST_STALE_MS)));
    if (!due.length) return;
    const ctl = new AbortController();
    const run = podcastRefresh = { abort: ctl, total: due.length };
    if (category === 'podcasts' && !directory.hidden) paint();
    let cursor = 0;
    const worker = async () => {
      while (cursor < due.length && !ctl.signal.aborted) {
        const show = due[cursor++];
        const res = await podcastCore.fetchShowFeed(show.feedUrl, { signal: ctl.signal });
        if (ctl.signal.aborted) return;
        const current = podcastShows.find(s => s.key === show.key);
        if (!current) continue; // unsubscribed while it was being asked
        if (res.error) { podcastFailures.set(show.key, Date.now()); continue; }
        podcastFailures.delete(show.key);
        adoptFeed(current, res);
        if (category === 'podcasts' && !directory.hidden && !podcastDetail) queueDirectoryPaint();
      }
    };
    try {
      await Promise.all([worker(), worker(), worker()]);
    } finally {
      if (podcastRefresh === run) podcastRefresh = null;
      // What came back is kept even when the check was cut short.
      await savePodcastState();
      if (category === 'podcasts' && !directory.hidden) paint();
    }
  }
  function stopPodcastWork() {
    podcastRefresh?.abort.abort();
    podcastDetailAbort?.abort();
  }
  const directoryContent=document.createElement('div');directoryContent.className='stream-directory-content';
  const directoryActions=directory.querySelector('.stream-directory-actions');
  directoryContent.append(...directory.childNodes);
  // Keep navigation outside the scrolling results so each page has the same controls position.
  directory.append(directoryContent,directoryActions);
  // The end of each list, watched from inside the scroller. Where there is no IntersectionObserver
  // the scroll itself is watched.
  list.after(foot.main);document.getElementById('stream-more-list').after(foot.more);
  if(typeof IntersectionObserver==='function') {
    const ends=new IntersectionObserver(scheduleEndCheck,{root:directoryContent,rootMargin:'0px 0px 160px 0px'});
    ends.observe(foot.main);ends.observe(foot.more);
  } else directoryContent.addEventListener('scroll',scheduleEndCheck,{passive:true});
  new ResizeObserver(scheduleEndCheck).observe(directoryContent);
  const hideDirectory=document.createElement('button');
  hideDirectory.type='button';hideDirectory.className='stream-directory-hide ghost';// Named for where it goes: while the list is open the rest of the panel is hidden, so this is the way back.
  hideDirectory.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
  const hideLabel=document.createElement('span');hideLabel.textContent=t('Back to Sidecar panel');hideDirectory.append(hideLabel);
  hideDirectory.addEventListener('click',()=>{closeFeed();(root.hidden?entry:feedToggle)?.focus();});directory.append(hideDirectory);
  let feedCloseTimer;
  function closeFeed() {
    if (typeof setGenrePanelOpen === 'function' && typeof musicGenrePanelOpen !== 'undefined' && musicGenrePanelOpen) setGenrePanelOpen(false);
    if (typeof radioTagPanelOpen !== 'undefined' && radioTagPanelOpen) setRadioTagPanelOpen(false);
    disconnect(); setFeedExpanded(false);
    directory.classList.remove('is-open'); directory.classList.add('is-closing');
    clearTimeout(feedCloseTimer);
    feedCloseTimer=setTimeout(()=>{directory.hidden=true;directory.classList.remove('is-closing');},parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dropdown-close-dur')) || 150);
  }
  function toggleFeed() {
    if (!enabled || isLocked() || browse.disabled) return;
    if (!directory.hidden && directory.classList.contains('is-open')) { closeFeed(); return; }
    clearTimeout(feedCloseTimer);
    details?.close();updateBackup();
    window.dispatchEvent(new CustomEvent('sidecar-open-streams'));
    // The guide takes over the app area directly below the persistent player.
    document.body.append(directory); directory.classList.add('stream-idle-directory','t-dropdown');
    directory.setAttribute('data-origin','top-center');

    directory.hidden=false;directory.classList.remove('is-closing');
    void directory.offsetHeight;directory.classList.add('is-open');setFeedExpanded(true);positionDirectory();discover();chat?.sync();
  }
  chat = window.SidecarStreamChat?.mount(directory, () => selectedEvent, () => enabled && !isLocked() && !root.classList.contains('stream-approving'), () => {details?.close();disconnect();directory.hidden=true;setFeedExpanded(false);}, () => [...(zapSessions.get(selectedEvent?.key+':'+selectedEvent?.host)?.rows?.values() || [])], () => SidecarStreams.topZappers(zapSessions.get(selectedEvent?.key+':'+selectedEvent?.host)?.totals));
  chat?.sync();
  // LIVE shows and hides the list, as the chevron does. The title keeps About stream.
  browse.addEventListener('click', toggleFeed);
  titleButton.addEventListener('click', ()=>details?details.toggle():toggleFeed());
  feedToggle.addEventListener('click', toggleFeed);
  entry?.addEventListener('click', toggleFeed);
  document.getElementById('acct-btn')?.addEventListener('click',()=>{if(!directory.hidden)closeFeed();});
  document.addEventListener?.('click',event=>{
    // Repainting pagination detaches the clicked button before this listener runs.
    // Use the original event path so an inside click stays inside after repaint.
    const path = event.composedPath();
    if(!directory.hidden && ![directory, entry, browse, titleButton, feedToggle, musicDeck, musicVolumeBox].some(node => node && path.includes(node)))closeFeed();
  });
  document.addEventListener?.('keydown', event => {
    if (event.key !== 'Escape' || directory.hidden) return;
    if (musicGenrePanelOpen && category === 'music' && !musicFavoritesOnly && musicSubFilter !== 'stations') {
      setGenrePanelOpen(false);
      musicGenreBtn?.focus();
      return;
    }
    if (radioTagPanelOpen && category === 'music' && !musicFavoritesOnly && musicSubFilter === 'stations') {
      setRadioTagPanelOpen(false);
      radioTagBtn?.focus();
      return;
    }
    closeFeed();
    entry?.focus();
  });
  document.getElementById('stream-saved-toggle').addEventListener('click',()=>{savedOnly=!savedOnly;detailItem=null;updateBackup();moreOpen=false;paintMoreToggle();resetReveal();musicReleaseDetail=null;syncDirectorySaveButtons();paint();});
  document.getElementById('stream-favorites-toggle')?.addEventListener('click', () => {
    if (!musicCore) return;
    musicFavoritesOnly = !musicFavoritesOnly;
    savedOnly = false;
    detailItem = null;
    musicReleaseDetail = null;
    directoryError('');
    resetReveal();
    syncDirectorySaveButtons();
    syncMusicSubFilterButtons();
    if (!musicFavoritesOnly && musicSubFilter === 'stations' && radioCore && !radioSearchLoaded) {
      runRadioSearch(radioSearchQuery);
    } else if (!musicFavoritesOnly && musicSubFilter !== 'stations' && !musicPool) {
      discoverMusic();
    } else {
      paint();
      if (!musicFavoritesOnly && musicSubFilter === 'following' && !musicFollows) loadFollowingMusic();
    }
  });
  syncDirectorySaveButtons();
  document.getElementById('stream-refresh').addEventListener('click',()=>{resetReveal();discover(true);});
  function revealContent(element) {
    // Scroll only the picker, leaving the account view and browser page in place.
    directoryContent.scrollTop += element.getBoundingClientRect().top - directoryContent.getBoundingClientRect().top - 12;
  }
  // The button says what it will do, not only what state it is in: More while the list behind it
  // is shut, Less while it is open, and a chevron that turns over with it. A background shift
  // alone was too faint to read. Called wherever moreOpen changes, so the button cannot be left
  // saying "open" over a list that a change of tab has closed.
  function paintMoreToggle() {
    const toggle = document.getElementById('stream-more-toggle');
    toggle.setAttribute('aria-expanded', String(moreOpen));
    toggle.querySelector('.stream-more-label').textContent = moreOpen ? t('Less') : t('More');
  }
  paintMoreToggle();
  document.getElementById('stream-more-toggle').addEventListener('click', () => {
    moreOpen = !moreOpen;
    paint();
    document.getElementById('stream-more-list').hidden = !moreOpen;
    paintMoreToggle();
    if (moreOpen) revealContent(document.getElementById('stream-more-list'));
  });
  document.getElementById('stream-url-toggle').addEventListener('click', () => {
    const advanced = document.getElementById('stream-advanced');
    advanced.hidden = !advanced.hidden;
    document.getElementById('stream-url-toggle').setAttribute('aria-expanded', String(!advanced.hidden));
    if (!advanced.hidden) revealContent(advanced);
  });
  document.getElementById('stream-stop').addEventListener('click',()=>{stop();disconnect();directory.hidden=true;setFeedExpanded(false);});
  expand.addEventListener('click',()=>{ if (expand.hidden) return; const on=root.classList.toggle('stream-expanded');setExpanded(on); });
  // The naddr of a stream announcement is looked up on the relays and opened the way a row of the list
  // is: it plays if it is live or has a recording, and shows its details if it does not.
  // The lookup settles shortly after the first relay answers rather than waiting for the slowest:
  // another relay may hold a newer version of the announcement, so the others get a moment more.
  const STREAM_LOOKUP_GRACE_MS = 700, STREAM_LOOKUP_MAX_MS = 5000;
  async function findStream(address) {
    const pool = new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
    const controller = new AbortController(), events = [];
    let grace = null;
    try {
      const sources = [...new Set([...address.relays, ...relays, 'wss://purplepag.es'])];
      const filter = { kinds: [30311], authors: [address.pubkey], '#d': [address.identifier] };
      await Promise.all(sources.map(url => SidecarStreams.relayPage(pool, url, filter, controller.signal, STREAM_LOOKUP_MAX_MS, event => {
        if (event.pubkey !== address.pubkey || !SidecarStreams.parse(event) || !NostrTools.verifyEvent(event)) return;
        events.push(event);
        if (grace === null) grace = setTimeout(() => controller.abort(), STREAM_LOOKUP_GRACE_MS);
      })));
      const newest = events.sort((a, b) => b.created_at - a.created_at)[0];
      const item = newest && SidecarStreams.parse(newest);
      if (!item) return null;
      model.accept(newest);
      return model.events.get(item.key) || item;
    } finally { clearTimeout(grace); controller.abort(); pool.destroy(); }
  }
  async function findMusic(address) {
    if (typeof SidecarMusic === 'undefined') return null;
    const pool = new NostrTools.SimplePool({allowConnectingToRelay:(url)=>(typeof globalThis.SidecarAllowRelay==='function'?globalThis.SidecarAllowRelay(url):true)});
    const controller = new AbortController(), events = [];
    let grace = null;
    try {
      const sources = [...new Set([...address.relays, ...SidecarMusic.MUSIC_RELAYS, 'wss://purplepag.es'])];
      const filter = { kinds: [address.kind], authors: [address.pubkey], '#d': [address.identifier] };
      const parse = address.kind === 36787 ? SidecarMusic.parseTrack : SidecarMusic.parseRelease;
      await Promise.all(sources.map(url => SidecarStreams.relayPage(pool, url, filter, controller.signal, STREAM_LOOKUP_MAX_MS, event => {
        if (event.pubkey !== address.pubkey || !parse(event) || !NostrTools.verifyEvent(event)) return;
        events.push(event);
        if (grace === null) grace = setTimeout(() => controller.abort(), STREAM_LOOKUP_GRACE_MS);
      })));
      const newest = events.sort((a, b) => b.created_at - a.created_at)[0];
      const item = newest && parse(newest);
      if (!item) return null;
      musicModel?.accept(newest);
      return (address.kind === 36787 ? musicModel?.tracks.get(item.key) : musicModel?.releases.get(item.key)) || item;
    } finally { clearTimeout(grace); controller.abort(); pool.destroy(); }
  }
  let streamFormBusy = false;
  const streamForm = document.getElementById('stream-form');
  streamForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (streamFormBusy || !enabled || isLocked()) return;
    const rawValue = document.getElementById('stream-url').value;
    const musicTyped = typeof SidecarMusic !== 'undefined'
      ? SidecarMusic.parseMusicAddress(rawValue, value => NostrTools.nip19.decode(value))
      : null;
    if (musicTyped && musicTyped.naddr) {
      directoryError('');
      const save = document.getElementById('stream-url-save').checked;
      streamFormBusy = true;
      const submit = streamForm.querySelector('button[type=submit]'), label = submit.textContent;
      submit.disabled = true; submit.textContent = t('Looking…');
      try {
        const item = await findMusic(musicTyped.naddr);
        if (!item) { directoryError(t('Could not find that track. Check the address and try again.')); return; }
        if (item.kind === 36787) {
          if (item.isPreview) {
            directoryError(t('Preview tracks are not available in this version.'));
            return;
          }
          if (save) {
            const bookmarkEntry = SidecarStreams.bookmark(item);
            if (bookmarkEntry && !await saveBookmarks([...savedStreams.filter(row => row.key !== bookmarkEntry.key), bookmarkEntry])) return;
          }
          playMusic(item, [item], { closeList: true });
        } else if (item.kind === 34139) {
          category = 'music'; savedOnly = false; musicFavoritesOnly = false; detailItem = null; musicReleaseDetail = item;
          if (musicSubFilter === 'stations') musicSubFilter = lastTrackSubFilter;
          syncDirectorySaveButtons();
          paintCategoryTabs();
          paint();
          loadReleaseTracks(item);
        }
      } catch (_) {
        directoryError(t('Could not find that track. Check the address and try again.'));
      } finally { streamFormBusy = false; submit.disabled = false; submit.textContent = label; }
      return;
    }
    const typed = SidecarStreams.parseStreamAddress(rawValue, value => NostrTools.nip19.decode(value));
    if (!typed) return;
    directoryError('');
    if (typed.error) { directoryError(typed.error === 'not-a-stream' ? t('That address is not a stream.') : t('Enter a video link or a stream naddr.')); return; }
    const save = document.getElementById('stream-url-save').checked;
    if (typed.url) {
      const name = document.getElementById('stream-url-name').value.trim() || new URL(typed.url).hostname;
      const item = SidecarStreams.bookmark({ url: typed.url, title: name });
      if (save && !await saveBookmarks([...savedStreams.filter(row => row.key !== item.key), item])) return;
      play(typed.url, name);
      return;
    }
    streamFormBusy = true;
    const submit = streamForm.querySelector('button[type=submit]'), label = submit.textContent;
    submit.disabled = true; submit.textContent = t('Looking…');
    try {
      const item = await findStream(typed.naddr);
      if (!item) { directoryError(t('Could not find that stream. Check the address and try again.')); return; }
      if (save) {
        const entry = SidecarStreams.bookmark(item);
        if (entry && !await saveBookmarks([...savedStreams.filter(row => row.key !== entry.key), entry])) return;
      }
      openDirectoryItem(item);
    } catch (_) {
      directoryError(t('Could not find that stream. Check the address and try again.'));
    } finally { streamFormBusy = false; submit.disabled = false; submit.textContent = label; }
  });
  // Keep approval space usable even when the user was watching expanded video.
  const approval=document.getElementById('view-approval');
  new MutationObserver(()=>{
    const active=!approval.classList.contains('hidden');root.classList.toggle('stream-approving',active);syncVisibility();
    if(active){
      directory.hidden=true;disconnect();setFeedExpanded(false);
      if(document.fullscreenElement) document.exitFullscreen().catch(()=>{});
    }
  }).observe(approval,{attributes:true,attributeFilter:['class']});
  if (lockView) new MutationObserver(() => {
    if (isLocked()) {
      directory.hidden = true; disconnect(); stopPodcastWork();
      setFeedExpanded(false);
      const advanced = document.getElementById('stream-advanced');
      if (advanced) advanced.hidden = true;
      document.getElementById('stream-url-toggle').setAttribute('aria-expanded', 'false');
    }
    syncVisibility();
  }).observe(lockView, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('pagehide',()=>{stop();disconnect();});
  document.getElementById('stream-zap').addEventListener('click', () => {
    if (!selectedHost || isLocked() || root.classList.contains('stream-approving')) return;
    const bolt = document.getElementById('stream-zap');
    // Dimmed means nothing to pay, but a sheet already open still closes from the bolt.
    if (bolt.getAttribute('aria-disabled') === 'true' && bolt.getAttribute('aria-expanded') !== 'true') return;
    const zapEvent = selectedEvent && {
      id: selectedEvent.id,
      address: selectedEvent.key,
      ...(selectedEvent.kind === 36787 ? {
        relays: selectedEvent.relays,
        ...(selectedEvent.releaseAddress ? { releaseAddress: selectedEvent.releaseAddress } : {}),
        ...(musicMode && audio && Number.isFinite(audio.currentTime) && audio.currentTime >= 1 ? { timestamp: Math.floor(audio.currentTime) } : {}),
      } : {}),
    };
    window.dispatchEvent(new CustomEvent('sidecar-stream-zap', { detail: { pubkey: selectedHost, event: zapEvent } }));
  });
  // The total sits against the bolt and reads as part of it, so a click on it is a click on the bolt.
  document.getElementById('stream-zap-total').addEventListener('click', () => document.getElementById('stream-zap').click());
  const fab = document.getElementById('compose-fab');
  const composeMenu = document.getElementById('compose-menu');
  if (fab && composeMenu && document.addEventListener) {
    let closeTimer;
    function closeComposeMenu() {
      fab.setAttribute('aria-expanded','false');
      composeMenu.classList.remove('is-open'); composeMenu.classList.add('is-closing');
      clearTimeout(closeTimer);
      const duration=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dropdown-close-dur')) || 150;
      closeTimer=setTimeout(()=>{composeMenu.hidden=true;composeMenu.classList.remove('is-closing');},duration);
    }
    fab.addEventListener('click',()=>{
      if(fab.disabled)return;
      if(!composeMenu.hidden && composeMenu.classList.contains('is-open')) {closeComposeMenu();return;}
      clearTimeout(closeTimer);
      composeMenu.hidden=false;composeMenu.classList.remove('is-closing');
      composeMenu.style.bottom=(window.innerHeight-fab.getBoundingClientRect().top+8)+'px';
      void composeMenu.offsetHeight;composeMenu.classList.add('is-open');fab.setAttribute('aria-expanded','true');
      document.getElementById('compose-note-btn').focus();
    });
    composeMenu.addEventListener('click',closeComposeMenu);
    document.addEventListener('click',event=>{if(!composeMenu.hidden&&!composeMenu.contains(event.target)&&!fab.contains(event.target))closeComposeMenu();});
    document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!composeMenu.hidden){closeComposeMenu();fab.focus();}});
    new MutationObserver(()=>{if(isLocked() || fab.disabled || document.getElementById('view-main').classList.contains('hidden') || !document.getElementById('view-approval').classList.contains('hidden'))closeComposeMenu();}).observe(document.getElementById('view-main'),{attributes:true,attributeFilter:['class']});
  }
  const toggle = document.getElementById('livevideo-toggle');
  function setEnabled(on) {
    enabled = on;
    if (!on) {
      stop(); disconnect(); stopPodcastWork(); directory.hidden = true;
      list.replaceChildren(); setFeedExpanded(false);
    }
    syncVisibility();
    if (toggle) toggle.checked = on;
    layout();
  }
  // Listen before the initial read so a newer preference always wins.
  let preferenceRevision = 0;
  toggle?.addEventListener('change', () => { preferenceRevision++; setEnabled(toggle.checked); });
  setEnabled(false);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if(area==='local' && changes.sidecar_saved_streams){savedRevision++;savedStreams=(Array.isArray(changes.sidecar_saved_streams.newValue)?changes.sidecar_saved_streams.newValue:[]).map(SidecarStreams.bookmark).filter(Boolean);paint();}
      if(area==='local' && radioCore && changes[radioCore.RECENT_STORAGE_KEY]){const next=(Array.isArray(changes[radioCore.RECENT_STORAGE_KEY].newValue)?changes[radioCore.RECENT_STORAGE_KEY].newValue:[]).map(radioCore.normalizeSavedStation).filter(Boolean);if(JSON.stringify(next)!==JSON.stringify(recentRadioStations)){radioRecentRevision++;recentRadioStations=next;paint();}}
      if(area==='local' && radioCore && changes[radioCore.STORAGE_KEY]){radioSavedRevision++;savedRadioStations=(Array.isArray(changes[radioCore.STORAGE_KEY].newValue)?changes[radioCore.STORAGE_KEY].newValue:[]).map(radioCore.normalizeSavedStation).filter(Boolean);syncMusicFavoriteBtn();paint();}
      if(area==='local' && musicCore && changes[musicCore.GENRE_PREFS_STORAGE_KEY]){adoptStoredRecentGenreSets(changes[musicCore.GENRE_PREFS_STORAGE_KEY].newValue);}
      if (area === 'local' && podcastCore) adoptPodcastChanges(changes);
      if(area==='local' && musicCore && changes[musicCore.FAVORITES_STORAGE_KEY]){favoriteTracksRevision++;favoriteTracks=(Array.isArray(changes[musicCore.FAVORITES_STORAGE_KEY].newValue)?changes[musicCore.FAVORITES_STORAGE_KEY].newValue:[]).map(musicCore.normalizeFavoriteTrack).filter(Boolean);syncMusicFavoriteBtn();paint();}
      if (area === 'local' && changes.sidecar_settings) {
        preferenceRevision++;
        yuleDevDate = changes.sidecar_settings.newValue?.devDate || null;
        setEnabled(changes.sidecar_settings.newValue?.liveVideoEnabled !== false);
        setMusicStatusEnabled(changes.sidecar_settings.newValue?.musicStatusEnabled === true);
      }
    });
    const revision = preferenceRevision;
    chrome.storage.local.get('sidecar_settings').then(data => {
      yuleDevDate = data.sidecar_settings?.devDate || null;
      if (revision === preferenceRevision) setEnabled(data.sidecar_settings?.liveVideoEnabled !== false);
      setMusicStatusEnabled(data.sidecar_settings?.musicStatusEnabled === true);
    }).catch(() => { /* Keep the feature off if its saved preference cannot be read. */ });
  } else setEnabled(true); // Standalone review fixture, without extension storage.
  const readRevision=savedRevision;
  const restoreSaved=value=>{if(readRevision!==savedRevision)return;savedStreams=(Array.isArray(value)?value:[]).map(SidecarStreams.bookmark).filter(Boolean);paint();};
  const readRadioRevision = radioSavedRevision;
  const restoreRadioSaved = value => {
    if (!radioCore || readRadioRevision !== radioSavedRevision) return;
    savedRadioStations = (Array.isArray(value) ? value : []).map(radioCore.normalizeSavedStation).filter(Boolean);
    syncMusicFavoriteBtn();
    paint();
  };
  const readFavoritesRevision = favoriteTracksRevision;
  const restoreFavoriteTracks = (value, legacySaved) => {
    if (!musicCore || readFavoritesRevision !== favoriteTracksRevision) return;
    const rawList = value !== undefined
      ? (Array.isArray(value) ? value : [])
      : (Array.isArray(legacySaved) ? legacySaved.filter(item => item && typeof item.key === 'string' && item.key.startsWith('36787:')) : []);
    favoriteTracks = rawList.map(musicCore.normalizeFavoriteTrack).filter(Boolean);
    syncMusicFavoriteBtn();
    paint();
  };
  // PODCASTS FROM STORAGE. Each part is taken only if nothing newer was written while it was read;
  // saved places from both sides are merged, newest entry first.
  const readPodcastRevision = podcastShowsRevision, readPositionsRevision = podcastPositionsRevision;
  function restorePodcasts(data) {
    if (!podcastCore) return;
    if (readPodcastRevision === podcastShowsRevision) {
      podcastShows = podcastCore.normalizeShows(data[podcastCore.SHOWS_KEY]);
      podcastCache = podcastCore.normalizeCache(data[podcastCore.EPISODE_CACHE_KEY], podcastShows);
    }
    podcastPositions = readPositionsRevision === podcastPositionsRevision
      ? podcastCore.normalizePositions(data[podcastCore.POSITIONS_KEY])
      : podcastCore.mergePositions(podcastPositions, data[podcastCore.POSITIONS_KEY]);
    setPodcastRate(data[podcastCore.RATE_KEY]);
    if (category === 'podcasts') paint();
  }
  // Another open panel saved: its shows and episodes are taken as they are (this panel's own
  // writes come back here too, and are recognized and skipped), its saved places merged.
  function adoptPodcastChanges(changes) {
    let repaint = false;
    const shows = changes[podcastCore.SHOWS_KEY];
    if (shows && JSON.stringify(shows.newValue ?? []) !== podcastShowsWritten) {
      podcastShows = podcastCore.normalizeShows(shows.newValue);
      podcastCache = podcastCore.normalizeCache(podcastCache, podcastShows);
      podcastShowsWritten = JSON.stringify(podcastShows);
      repaint = true;
    }
    const cache = changes[podcastCore.EPISODE_CACHE_KEY];
    if (cache && JSON.stringify(cache.newValue ?? {}) !== podcastCacheWritten) {
      podcastCache = podcastCore.normalizeCache(cache.newValue, podcastShows);
      podcastCacheWritten = JSON.stringify(podcastCache);
      repaint = true;
    }
    const positions = changes[podcastCore.POSITIONS_KEY];
    if (positions) {
      const merged = podcastCore.mergePositions(podcastPositions, positions.newValue);
      if (JSON.stringify(merged) !== JSON.stringify(podcastPositions)) { podcastPositions = merged; repaint = true; }
    }
    const rate = changes[podcastCore.RATE_KEY];
    if (rate && podcastCore.normalizeRate(rate.newValue) !== podcastRate) setPodcastRate(rate.newValue);
    if (repaint && category === 'podcasts' && !directory.hidden) queueDirectoryPaint();
  }
  if(savedStorage) {
    const keys = ['sidecar_saved_streams'];
    if (podcastCore) keys.push(podcastCore.SHOWS_KEY, podcastCore.EPISODE_CACHE_KEY, podcastCore.POSITIONS_KEY, podcastCore.RATE_KEY);
    if (radioCore) keys.push(radioCore.STORAGE_KEY);
    if (musicCore) keys.push(musicCore.FAVORITES_STORAGE_KEY);
    if (radioCore) keys.push(radioCore.RECENT_STORAGE_KEY);
    keys.push(VOLUME_STORAGE_KEY);
    if (musicCore) keys.push(musicCore.GENRE_PREFS_STORAGE_KEY);
    const readRecentRevision = radioRecentRevision;
    savedStorage.get(keys).then(data => {
      applyStoredVolume(data[VOLUME_STORAGE_KEY]);
      if (musicCore) applyStoredGenrePrefs(data[musicCore.GENRE_PREFS_STORAGE_KEY]);
      if (radioCore && readRecentRevision === radioRecentRevision) {
        recentRadioStations = (Array.isArray(data[radioCore.RECENT_STORAGE_KEY]) ? data[radioCore.RECENT_STORAGE_KEY] : []).map(radioCore.normalizeSavedStation).filter(Boolean).slice(0, radioCore.MAX_RECENT_STATIONS);
      }
      restoreSaved(data.sidecar_saved_streams);
      if (radioCore) restoreRadioSaved(data[radioCore.STORAGE_KEY]);
      if (musicCore) restoreFavoriteTracks(data[musicCore.FAVORITES_STORAGE_KEY], data.sidecar_saved_streams);
      restorePodcasts(data);
    }).catch(() => { applyStoredGenrePrefs(null); });
  } else if(typeof localStorage!=='undefined') {
    let legacySaved = [];
    try { legacySaved = JSON.parse(localStorage.getItem('sidecar_saved_streams') || '[]'); restoreSaved(legacySaved); } catch(_) {}
    if (radioCore) { try { restoreRadioSaved(JSON.parse(localStorage.getItem(radioCore.STORAGE_KEY) || '[]')); } catch (_) {} }
    if (radioCore) { try { recentRadioStations = (JSON.parse(localStorage.getItem(radioCore.RECENT_STORAGE_KEY) || '[]') || []).map(radioCore.normalizeSavedStation).filter(Boolean); } catch (_) {} }
    try { applyStoredVolume(JSON.parse(localStorage.getItem(VOLUME_STORAGE_KEY) || 'null')); } catch (_) { paintVolume(); }
    if (musicCore) { let raw = null; try { raw = JSON.parse(localStorage.getItem(musicCore.GENRE_PREFS_STORAGE_KEY) || 'null'); } catch (_) {} applyStoredGenrePrefs(raw); }
    if (musicCore) {
      try {
        const rawFav = localStorage.getItem(musicCore.FAVORITES_STORAGE_KEY);
        restoreFavoriteTracks(rawFav === null ? undefined : JSON.parse(rawFav), legacySaved);
      } catch (_) {}
    }
    if (podcastCore) {
      const data = {};
      for (const key of [podcastCore.SHOWS_KEY, podcastCore.EPISODE_CACHE_KEY, podcastCore.POSITIONS_KEY, podcastCore.RATE_KEY]) {
        try { data[key] = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) {}
      }
      restorePodcasts(data);
    }
  }

})();
