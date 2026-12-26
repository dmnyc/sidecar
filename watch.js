'use strict';

// ---- the player in a tab ----
//
// The panel's player is a 360px strip, and it cannot go fullscreen: Chrome's side panel has
// no fullscreen to give, so the panel hides the button, and Firefox's sidebar shows the
// button and refuses it. This page is the same video at the size of a tab, in the expanded
// composer's bar and card, with the browser's own controls, fullscreen and
// picture-in-picture included.
//
// THE PANEL HANDS OVER THROUGH storage.session, not the URL: what is playing, its title and
// host, and how far in a replay was (streams.js, watchInTab). The panel plays on
// until this page has the video ready, then stops, so one thing is heard at a time. A second hand-over while
// this tab is open plays here too, rather than opening another tab: the panel asks on a
// BroadcastChannel whether a watch tab is open, and this one answers with its tab.
//
// The video is public and needs no account. A stream's chat comes with it, under the video
// (watch-chat.js), and posting there signs through the worker for the account shown, as the
// composer's tab does. Nothing here pays.
(async function () {
  const SC = window.SidecarCore;
  const I18N = window.SidecarI18n;
  const { t } = I18N;
  const $ = (id) => document.getElementById(id);
  const REQUEST_KEY = 'sidecar_watch_request';
  const RETURN_KEY = 'sidecar_watch_return';
  const PLAYING_KEY = 'sidecar_watch_playing';
  const CHANNEL = 'sidecar-watch';

  const video = $('watch-video');
  const titleEl = $('watch-title');
  const messageEl = $('watch-message');
  const host = $('watch-host');
  const hostImage = $('watch-host-image');
  const yule = typeof SidecarYule !== 'undefined' ? SidecarYule : null;
  let hls = null, crackle = null, generation = 0, current = null;
  // The end reel over the video (end-reel.js), and whether what plays has shown itself live.
  let endReel = null, streamEnd = null, liveCast = false;

  function bg(message) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 8000);
      try {
        chrome.runtime.sendMessage(message, (resp) => {
          clearTimeout(timer);
          void chrome.runtime.lastError;
          resolve(resp && resp.ok ? resp.result : null);
        });
      } catch (_) { clearTimeout(timer); resolve(null); }
    });
  }

  // ---- theme, as the composer's tab applies it ----
  const THEME_ALIASES = { 'art-deco': 'industria' };
  const VALID_THEMES = ['speakeasy', 'metropolis', 'film-noir', 'brownstone', 'nixie', 'cast-iron', 'wabi-sabi', 'constellation', 'jazz-age', 'departures',
    'industria', 'aegean', 'bauhaus', 'populuxe', 'par-avion', 'werkstatte', 'ukiyo-e', 'mycelium', 'ben-day', 'turnstile']
    .concat(window.SidecarSeasons.KEYS);
  const { COMPOSE_DARK_BAR_THEMES, logoSrcFor } = SC;
  function applyTheme(s, pubkey) {
    const by = (s && s.themeBy) || null;
    let name = window.SidecarSeasons.resolve(s, pubkey)
      || (by && pubkey && by[pubkey]) || (s && s.theme) || 'speakeasy';
    name = THEME_ALIASES[name] || name;
    if (!VALID_THEMES.includes(name)) name = 'speakeasy';
    document.documentElement.setAttribute('data-theme', name);
    // For the next load's first paint (compose-boot.js), before any message is answered.
    try { localStorage.setItem('sidecar_compose_theme', name); } catch (_) {}
    const logo = $('compose-logo');
    if (logo) logo.src = COMPOSE_DARK_BAR_THEMES.has(name) ? 'icons/sidecar-logo.svg' : logoSrcFor(name);
  }

  function message(text) {
    messageEl.hidden = !text;
    messageEl.textContent = text || '';
  }

  // hls.js is 1.65 MB and only a stream needs it: injected on the first HLS play, as the
  // panel does (streams.js, loadHls).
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

  // The Yule log's crackle is made in Web Audio and follows the video's play, pause, volume
  // and mute, as in the panel.
  function syncCrackle() {
    const burning = !!(current && current.kind === 'yule') && !video.paused && !video.ended;
    if (!crackle) return;
    if (!burning) { crackle.stop(); return; }
    crackle.setVolume(video.muted ? 0 : video.volume);
    if (!crackle.running) crackle.start();
  }
  for (const type of ['play', 'playing', 'pause', 'volumechange', 'ended']) video.addEventListener(type, syncCrackle);

  // PLAYING, TOLD TO THE PANEL. The panel's broadcast icon glows while something plays, and
  // once the video has moved here the panel's own player is stopped, so this tab says whether
  // it is playing (streams.js reads it). It names this tab, so a flag left by a tab that has
  // since gone without a word (a crash) is seen for what it is; it is cleared when the tab
  // closes or has nothing to play.
  let me = null, told = null;
  function tellPlaying() {
    const playing = !!current && !video.paused && !video.ended && !endReel?.shown;
    if (!me || told === (playing ? current.kind : false)) return;
    told = playing ? current.kind : false;
    chrome.storage.session.set({ [PLAYING_KEY]: { playing, tabId: me.id, windowId: me.windowId, kind: current ? current.kind : null, at: Date.now() } }).catch(() => {});
  }
  function clearPlaying() {
    told = null;
    try { chrome.storage.session.remove(PLAYING_KEY).catch(() => {}); } catch (_) {}
  }
  for (const type of ['play', 'playing', 'pause', 'ended', 'emptied']) video.addEventListener(type, tellPlaying);

  function stop() {
    generation++;
    endReel?.hide(); streamEnd?.reset(); liveCast = false;
    if (hls) { hls.destroy(); hls = null; }
    crackle?.stop();
    video.loop = false;
    video.pause(); video.removeAttribute('src'); video.load();
  }

  function paintCue(kind) {
    $('watch-cue-label').textContent = kind === 'ended' ? t('Ended') : kind === 'yule' ? t('Fireside') : kind === 'replay' ? t('Replay') : kind === 'live' ? t('Live') : t('Video');
    $('watch-cue').dataset.kind = kind;    syncToPanel();
  }
  // Back to the panel, shown while there is something to hand back: not when nothing plays,
  // and not once a live stream has ended, as the panel's Watch in a tab steps aside then.
  function syncToPanel() {
    const btn = $('watch-to-panel');
    if (btn) btn.hidden = !current || $('watch-cue').dataset.kind === 'ended';
  }

  function paintHead(req) {
    paintCue(req.kind);
    titleEl.textContent = req.title;
    document.title = t('{{title}} · Sidecar', { title: req.title });
    const href = SidecarStreams.httpsUrl(req.hostHref);
    host.hidden = !(href && req.hostName);
    if (!host.hidden) {
      host.href = href;
      $('watch-host-name').textContent = req.hostName;
      const picture = SidecarStreams.httpsUrl(req.hostPicture);
      hostImage.hidden = true;
      hostImage.onload = () => { hostImage.hidden = false; };
      hostImage.onerror = () => { hostImage.hidden = true; };
      if (picture) hostImage.src = picture; else hostImage.removeAttribute('src');
    }
  }

  const playingDate = () => (hls && hls.playingDate ? hls.playingDate.getTime() : 0);
  function play(req) {
    stop();
    const run = generation;
    current = req;
    paintHead(req);
    message(t('Connecting…'));
    video.loop = req.kind === 'yule';
    if (req.kind === 'yule' && yule) crackle = crackle || yule.createCrackle();
    // A replay or a video picks up where the panel was; a live stream joins at the live edge.
    // The panel plays on until this page is ready to take over (stream-core.js, takeOver).
    const take = () => SidecarStreams.takeOver({
      id: req.id, video, live: req.kind === 'live', position: Number.isFinite(req.position) ? req.position : 0, date: playingDate, alive: () => run === generation,
    });
    const begin = () => {
      if (run !== generation) return;
      video.play().then(() => { if (run === generation) message(''); })
        .catch(() => { if (run === generation) message(t('Press Play to start watching.')); });
    };
    const isHls = !/\.(mp4|webm|ogv)(?:[?#]|$)/i.test(req.url);
    if (!isHls) { video.src = req.url; take(); begin(); return; }
    take();
    loadHls().then((loaded) => {
      if (run !== generation) return;
      if (loaded && Hls.isSupported()) {
        hls = new Hls({ enableWorker: false, backBufferLength: 30, maxBufferLength: 30 });
        hls.on(Hls.Events.ERROR, (_, data) => { if (run === generation && data.fatal) { message(t('Stream unavailable. Choose another stream or try again.')); streamEnd?.fail(); } });
        // A live playlist, once seen, makes this a live stream, as in the panel (streams.js).
        hls.on(Hls.Events.LEVEL_LOADED, (_, data) => { if (run === generation && data?.details?.live) liveCast = true; });
        hls.on(Hls.Events.MANIFEST_PARSED, begin);
        hls.loadSource(req.url); hls.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = req.url; begin();
      } else {
        message(loaded ? t('This browser cannot play this stream.') : t('Stream unavailable. Choose another stream or try again.'));
        streamEnd?.fail();
      }
    });
  }
  video.addEventListener('playing', () => message(''));
  video.addEventListener('error', () => {
    if (!current || !video.error) return;
    message(t('Stream unavailable. Choose another stream or try again.'));
    streamEnd?.fail();
  });
  // The browser's own HLS reports a live stream as having no end.
  video.addEventListener('durationchange', () => { if (current && video.duration === Infinity) liveCast = true; });

  // THE END REEL (end-reel.js), as in the panel: a live stream that stops runs the reel in the
  // spinner's place, and LIVE says Ended with its lamp out, until the stream comes back. Out
  // of fullscreen and picture-in-picture first, where the video would hide the reel.
  if (typeof SidecarEndReel !== 'undefined') {
    endReel = SidecarEndReel.mount(video);
    streamEnd = SidecarEndReel.watchEnd(video, {
      live: () => !!current && liveCast,
      onEnd: (why) => {
        if (!current) return;
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        if (document.pictureInPictureElement === video) document.exitPictureInPicture().catch(() => {});
        if (why !== 'failed') { paintCue('ended'); message(''); }
        endReel.show();
        tellPlaying();
      },
      onBack: () => {
        endReel.hide();
        if (current) paintCue(current.kind);
        tellPlaying();
      },
    });
  }

  // A stream's chat: its NIP-53 address and up to six wss:// relays it names.
  function readChat(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.address !== 'string') return null;
    if (!/^30311:[a-f0-9]{64}:[^\n]{0,200}$/.test(raw.address)) return null;
    const relays = (Array.isArray(raw.relays) ? raw.relays : [])
      .filter((u) => typeof u === 'string' && /^wss:\/\/[^\s"'<>\\]{1,200}$/i.test(u)).slice(0, 6);
    // The host, whose zaps the chat shows: a key, or nothing.
    const host = typeof raw.host === 'string' && /^[a-f0-9]{64}$/.test(raw.host) ? raw.host : null;
    // The version the panel was showing, so the head has its viewers before a relay answers,
    // and a zap names the event as the panel's does.
    const id = typeof raw.id === 'string' && /^[a-f0-9]{64}$/.test(raw.id) ? raw.id : null;
    const viewers = Number.isSafeInteger(raw.viewers) && raw.viewers >= 0 ? raw.viewers : null;
    const status = typeof raw.status === 'string' ? raw.status.slice(0, 20) : null;
    return { address: raw.address, relays, host, id, viewers, status };
  }

  // What the panel left, checked before it is used: an HTTPS address and plain strings.
  function readRequest(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const url = SidecarStreams.httpsUrl(raw.url);
    if (!url) return null;
    const kinds = ['live', 'replay', 'yule', 'video'];
    const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    return {
      id: str(raw.id, 64),
      url,
      kind: kinds.includes(raw.kind) ? raw.kind : 'video',
      title: str(raw.title, 300) || t('Untitled livestream'),
      hostName: str(raw.hostName, 120),
      hostHref: str(raw.hostHref, 300),
      hostPicture: str(raw.hostPicture, 1000),
      position: Number(raw.position),
      chat: readChat(raw.chat),
    };
  }

  function showEmpty() {
    stop();
    current = null;
    $('watch-cue').hidden = true;
    titleEl.textContent = t('Nothing is playing');
    host.hidden = true;
    video.hidden = true;
    message(t('Choose a stream in Sidecar’s panel, then Watch in a tab.'));
    syncToPanel();
    window.SidecarWatchChat?.take(null);
    tellPlaying();
  }

  function take(raw) {
    const req = readRequest(raw);
    if (!req) { showEmpty(); return; }
    if (current && current.id === req.id) return;
    $('watch-cue').hidden = false;
    video.hidden = false;
    play(req);
    window.SidecarWatchChat?.take(req.chat);
  }

  await I18N.ready;
  // The page's own labels in the reader's language, and <html lang dir> with them.
  I18N.applyDom();
  const settingsP = bg({ type: 'SIDECAR_GET_SETTINGS' });
  const stateP = bg({ type: 'SIDECAR_GET_STATE' });
  const got = await chrome.storage.session.get(REQUEST_KEY).catch(() => ({}));
  const [settings, state] = await Promise.all([settingsP, stateP]);
  applyTheme(settings || {}, state && state.activePubkey);
  take(got && got[REQUEST_KEY]);
  document.documentElement.classList.remove('compose-booting');

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !changes[REQUEST_KEY]) return;
    const next = changes[REQUEST_KEY].newValue;
    if (next) take(next);
  });

  // The panel's "is a watch tab open?": answered with this tab, which the panel brings forward.
  me = await new Promise((resolve) => {
    try { chrome.tabs.getCurrent((tab) => { void chrome.runtime.lastError; resolve(tab || null); }); } catch (_) { resolve(null); }
  });
  tellPlaying();
  if (typeof BroadcastChannel === 'function') {
    const channel = new BroadcastChannel(CHANNEL);
    channel.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'ping' && me) channel.postMessage({ type: 'here', tabId: me.id, windowId: me.windowId });
    });
  }

  // WATCH IN THE PANEL: the way back. The panel opens (asked for before anything is awaited,
  // since the browser allows it only in the click), the video goes to it in session storage
  // as it came here, with its place if it has an end, and this tab plays on until the panel has
  // it ready, then closes, so one thing is heard at a time. The panel takes it once, if it is under a minute old and for its own window
  // (streams.js, takeReturn).
  let leaving = false;
  $('watch-to-panel').addEventListener('click', () => {
    if (!current || leaving) return;
    leaving = true;
    try {
      if (chrome.sidePanel && chrome.sidePanel.open && me && me.windowId != null) chrome.sidePanel.open({ windowId: me.windowId }).catch(() => {});
      else if (typeof browser !== 'undefined' && browser.sidebarAction) browser.sidebarAction.open().catch(() => {});
    } catch (_) {}
    const position = current.kind !== 'live' && Number.isFinite(video.duration) ? video.currentTime : 0;
    const back = {
      id: (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random(),
      url: current.url, kind: current.kind, title: current.title, position,
      address: current.chat && current.chat.address ? current.chat.address : '',
      relays: current.chat && Array.isArray(current.chat.relays) ? current.chat.relays : [],
      windowId: me ? me.windowId : null, at: Date.now(),
    };
    const done = () => {
      stop();
      clearPlaying();
      if (me) chrome.tabs.remove(me.id, () => { void chrome.runtime.lastError; window.close(); });
      else window.close();
    };
    // Listening before the panel can ask.
    SidecarStreams.handOver({ id: back.id, video, date: playingDate, release: stop }).then(done);
    chrome.storage.session.set({ [RETURN_KEY]: back }).catch(done);
  });

  $('watch-x').addEventListener('click', () => {
    stop();
    clearPlaying();
    if (me) chrome.tabs.remove(me.id, () => { void chrome.runtime.lastError; window.close(); });
    else window.close();
  });
  window.addEventListener('pagehide', () => { stop(); clearPlaying(); });
})();
