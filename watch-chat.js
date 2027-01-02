'use strict';

// ---- the stream's chat, under the video in the watch tab ----
//
// The panel's chat (stream-chat.js) is placed here under the video when the stream handed
// over has one, the NIP-53 chat of a live stream or a replay. stream-chat.js reads its
// account, its profiles and its signing through a bridge, window.SidecarStreamChatAccount,
// which the panel provides from its own state (sidepanel.js). This is that bridge for a tab,
// built the way thread.js and the composer's tab work: its own relay pool, the account and
// the lock read from the worker, every event signed by the worker for the account shown and
// published from this page.
//
// The stream's zaps are read here as the panel reads them (stream-core.js, watchZaps), and
// drawn in the chat with its top zappers. Paying is the panel's: Zap in the tab opens the
// panel and hands it the message (or, on a zap, the person), and the panel opens its own zap
// sheet for it, so no wallet is ever reached from this page.
//
// The spam fold is the panel's: a stranger's message the model is sure of is folded into
// "Likely spam", by the same rules (spam-check.js), the same model, and the network the panel
// keeps for the account (wot.js). The follow list is read here; the network is only read
// back, never built: until the panel has built one, your follows alone are told apart.
//
// Muting is the panel's too: Mute in the tab hands the person to the panel, which writes your
// mute list and asks why, as its own chat does, and says back whether it was written.
// Messages from people on your mute list stay hidden, as in the panel; the panel's word mutes
// also match a sender's name, which this does not yet do.
(function () {
  const SC = window.SidecarCore;
  const I18N = window.SidecarI18n;
  window.SidecarSecretGuard.watch(); // no private key or wallet connection pasted in
  const { t } = I18N;
  const NT = window.NostrTools;
  const $ = (id) => document.getElementById(id);
  const HEX = /^[a-f0-9]{64}$/;
  const RELAY = /^wss:\/\/[^\s"'<>\\]{1,200}$/i;
  const QUICK_REACTIONS = ['❤️', '🔥', '👍', '😂', '🙌', '🤙', '😮', '🫡'];

  let state = null, settings = {}, item = null, chat = null, pool = null, windowId = null;
  const profiles = new Map();
  const muteLists = new Map();
  const ZAP_REQUEST_KEY = 'sidecar_zap_request';
  const MUTE_REQUEST_KEY = 'sidecar_mute_request', MUTE_RESULT_KEY = 'sidecar_mute_result', MUTE_WAIT = 2 * 60 * 1000;

  function call(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (resp) => {
          const err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message));
          if (!resp || !resp.ok) return reject(new Error(I18N.controlError(resp) || 'No response'));
          resolve(resp.result);
        });
      } catch (e) { reject(e); }
    });
  }
  // A pool of relay connections that all close when the pool does (ws-guard.js).
  function relayPool() {
    const guard = globalThis.SidecarWsGuard;
    const made = new NT.SimplePool({
      websocketImplementation: guard?.impl(),
      allowConnectingToRelay: (url) => (typeof globalThis.SidecarAllowRelay === 'function' ? globalThis.SidecarAllowRelay(url) : true),
    });
    return guard ? guard.tend(made) : made;
  }
  const getPool = () => pool || (pool = relayPool());
  const locked = () => !state || !!state.locked;
  const indexers = () => (self.SidecarRelayPolicy && self.SidecarRelayPolicy.INDEXER_RELAYS) || ['wss://purplepag.es'];

  // The account's relays, split by what each is for, as thread.js reads them.
  async function accountRelays() {
    const out = { read: [], write: [] };
    try {
      const map = await call({ type: 'SIDECAR_GET_ACCOUNT_RELAYS', pubkey: state && state.activePubkey });
      for (const [u, m] of Object.entries(map || {})) {
        if (!m || m.read !== false) out.read.push(u);
        if (!m || m.write !== false) out.write.push(u);
      }
    } catch (_) {}
    return out;
  }

  // Told to the chat whenever the account or the lock may have changed under it.
  function announce() { window.dispatchEvent(new CustomEvent('sidecar-chat-account')); }
  async function refreshState() {
    const before = state && (state.locked ? 'locked' : state.activePubkey);
    try { state = await call({ type: 'SIDECAR_GET_STATE' }); } catch (_) { /* keep what we had */ }
    try { settings = (await call({ type: 'SIDECAR_GET_SETTINGS' })) || {}; } catch (_) {}
    document.documentElement.classList.toggle('reduce-balance-motion', !!settings.reduceBalanceMotion);
    const after = state && (state.locked ? 'locked' : state.activePubkey);
    if (before !== after) { announce(); sync(); }
  }

  // ---- the mute list: people, hashtags, threads and words, public and private ----
  function collect(tags, into) {
    for (const tag of Array.isArray(tags) ? tags : []) {
      if (!Array.isArray(tag) || typeof tag[1] !== 'string') continue;
      if (tag[0] === 'p' && HEX.test(tag[1])) into.pubkeys.add(tag[1]);
      else if (tag[0] === 't') into.hashtags.add(tag[1].replace(/^#/, '').toLowerCase());
      else if (tag[0] === 'e' && HEX.test(tag[1])) into.threads.add(tag[1]);
      else if (tag[0] === 'word' && tag[1].trim()) into.words.push(tag[1].trim().toLowerCase());
    }
  }
  async function loadMutes(pubkey) {
    const mute = { pubkeys: new Set(), hashtags: new Set(), threads: new Set(), words: [] };
    const relays = await accountRelays();
    const sources = [...new Set([...relays.write, ...relays.read, ...indexers()])];
    try {
      const events = await getPool().querySync(sources, { kinds: [10000], authors: [pubkey] }, { maxWait: 4000 });
      const ev = (events || []).filter((e) => NT.verifyEvent(e)).sort((a, b) => b.created_at - a.created_at)[0];
      if (ev) {
        collect(ev.tags, mute);
        if (ev.content) {
          for (const nip of ev.content.includes('?iv=') ? [4, 44] : [44, 4]) {
            try {
              const privateTags = JSON.parse(await call({ type: 'SIDECAR_OWNER_DECRYPT', ciphertext: ev.content, nip }));
              if (Array.isArray(privateTags)) { collect(privateTags, mute); break; }
            } catch (_) {}
          }
        }
      }
    } catch (_) {}
    muteLists.set(pubkey, mute);
    return mute;
  }
  const WORDISH = /[\p{L}\p{N}_]/u;
  function wordHit(text, word) {
    if (!WORDISH.test(word)) return text.includes(word);
    for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)) {
      const before = text[i - 1], after = text[i + word.length];
      if ((before === undefined || !WORDISH.test(before)) && (after === undefined || !WORDISH.test(after))) return true;
    }
    return false;
  }

  // ---- the spam check: what this tab knows, handed to spam-check.js ----
  // The follow list, read as the panel reads it: kept once a list is found, and not when no
  // relay had one, so an unknown list stays unknown and nothing is folded for it.
  const followLists = new Map();
  const followLoads = new Map();
  function loadFollows(pubkey) {
    if (!HEX.test(pubkey || '')) return Promise.resolve([]);
    if (followLists.has(pubkey)) return Promise.resolve(followLists.get(pubkey));
    if (followLoads.has(pubkey)) return followLoads.get(pubkey);
    const load = (async () => {
      const relays = await accountRelays();
      const sources = [...new Set([...relays.read, ...relays.write, ...indexers()])];
      const events = await getPool().querySync(sources, { kinds: [3], authors: [pubkey] }, { maxWait: 8000 });
      const ev = (events || []).filter((e) => e && e.pubkey === pubkey && NT.verifyEvent(e)).sort((a, b) => b.created_at - a.created_at)[0];
      if (!ev) return [];
      const list = [...new Set((ev.tags || []).filter((g) => g[0] === 'p' && HEX.test(g[1] || '')).map((g) => g[1]))];
      followLists.set(pubkey, list);
      return list;
    })().catch(() => []).finally(() => followLoads.delete(pubkey));
    followLoads.set(pubkey, load);
    return load;
  }
  // The network the panel built and keeps for the account, read back, never built here.
  // Read again when the panel writes a new one.
  const W = self.SidecarWot;
  let network = { pubkey: null, set: null };
  let networkRead = null;
  function readNetwork(pubkey) {
    if (!W || !pubkey) return Promise.resolve(null);
    if (network.pubkey === pubkey) return Promise.resolve(network.set);
    if (networkRead && networkRead.pubkey === pubkey) return networkRead.promise;
    const promise = new Promise((resolve) => {
      chrome.storage.local.get(W.STORE, (got) => {
        void chrome.runtime.lastError;
        const kept = W.keptEntry(got && got[W.STORE], pubkey);
        const set = kept ? new Set(kept.keys) : null;
        if (networkRead && networkRead.promise === promise) { network = { pubkey, set }; networkRead = null; }
        resolve(set);
      });
    });
    networkRead = { pubkey, promise };
    return promise;
  }
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && W && changes[W.STORE]) { network = { pubkey: null, set: null }; networkRead = null; }
    });
  } catch (_) {}
  // A note a message links to, fetched once from the account's relays and capped as the
  // panel's is: a note no relay holds is a normal outcome.
  const notes = new Map();
  async function fetchNote(id) {
    if (!HEX.test(id || '')) return null;
    if (notes.has(id)) return notes.get(id);
    const relays = await accountRelays();
    const sources = [...new Set([...relays.read, ...relays.write])];
    let ev = null;
    try {
      ev = await Promise.race([getPool().get(sources, { ids: [id] }), new Promise((r) => setTimeout(() => r(null), 6000))]);
    } catch (_) { ev = null; }
    if (ev && (ev.id !== id || !NT.verifyEvent(ev))) ev = null;
    notes.set(id, ev || null);
    return ev || null;
  }
  const spamCheck = () => self.SidecarSpamCheck || null;
  const spamIo = {
    me: () => window.SidecarStreamChatAccount.identity()?.pubkey || null,
    enabled: () => !!spamCheck() && spamCheck().wotFilterFor(settings, state && state.activePubkey),
    follows: (me) => (followLists.has(me) ? followLists.get(me) : null),
    loadFollows: (me) => loadFollows(me),
    network: (me) => (network.pubkey === me ? network.set : null),
    fetchNote,
    NT,
  };

  // The panel, opened from a click in this tab: Chrome's side panel for this window, or
  // Firefox's sidebar. Both must be asked before anything is awaited.
  function openPanel() {
    try {
      if (chrome.sidePanel && chrome.sidePanel.open && windowId != null) chrome.sidePanel.open({ windowId }).catch(() => {});
      else if (typeof browser !== 'undefined' && browser.sidebarAction) browser.sidebarAction.open().catch(() => {});
    } catch (_) {}
  }
  function askPanelToZap(what) {
    openPanel();
    const id = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random();
    chrome.storage.session.set({ [ZAP_REQUEST_KEY]: { id, ...what, windowId, at: Date.now() } }).catch(() => {});
  }

  // Mute, handed to the panel as Zap is: the panel holds the mute list's writer (read before it
  // writes, private part encrypted to the account) and asks for a reason afterward. It answers
  // in session storage with whether the mute was written, so a failure here brings the message
  // back. A panel that never takes it (closed, locked past the panel's own two minutes) fails it.
  function askPanelToMute(what) {
    openPanel();
    const id = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random();
    return new Promise((resolve, reject) => {
      const done = () => { clearTimeout(timer); chrome.storage.onChanged.removeListener(onChange); };
      const timer = setTimeout(() => { done(); reject(new Error(t('Could not mute'))); }, MUTE_WAIT);
      function onChange(changes, area) {
        const r = area === 'session' && changes[MUTE_RESULT_KEY] && changes[MUTE_RESULT_KEY].newValue;
        if (!r || r.id !== id) return;
        done();
        chrome.storage.session.remove(MUTE_RESULT_KEY).catch(() => {});
        if (r.ok) resolve(r.added !== false); else reject(new Error(r.error || t('Could not mute')));
      }
      chrome.storage.onChanged.addListener(onChange);
      chrome.storage.session.set({ [MUTE_REQUEST_KEY]: { id, ...what, windowId, at: Date.now() } }).catch((e) => { done(); reject(e); });
    });
  }

  // ---- the stream's zaps, read here as the panel reads them ----
  // Read while the chat can be: not while Sidecar is locked. A stream's zaps are kept for
  // the page, so coming back to it does not count them from nothing.
  const zapSessions = new Map();
  let zapWatch = null, zapRetry = null;
  const zapSession = () => item && item.host ? zapSessions.get(item.key + ':' + item.host) : null;
  function stopZaps() {
    clearTimeout(zapRetry); zapRetry = null;
    if (zapWatch) { zapWatch.controller.abort(); zapWatch.pool.destroy(); zapWatch = null; }
  }
  function watchZaps(attempt = 0) {
    const want = item && item.host && !locked() ? item.key + ':' + item.host : null;
    if (zapWatch && zapWatch.key === want) return;
    stopZaps();
    if (!want) return;
    let session = zapSessions.get(want);
    if (!session) { session = window.SidecarStreams.zapSession(); zapSessions.set(want, session); }
    const controller = new AbortController();
    const zapPool = relayPool();
    const watch = zapWatch = { key: want, controller, pool: zapPool };
    const current = () => zapWatch === watch && !controller.signal.aborted;
    window.SidecarStreams.watchZaps({
      item: { key: item.key, host: item.host, relays: item.relays }, session, pool: zapPool, signal: controller.signal,
      verify: NT.verifyEvent, current,
      onState: (st) => { zapState = st; paintZapTotal(); },
      onReceipts: (st) => { zapState = st; paintZapTotal(); window.dispatchEvent(new CustomEvent('sidecar-stream-zaps')); },
    }).catch(() => {
      if (!current()) return;
      zapPool.destroy(); zapWatch = null;
      // As the panel does: twice more, two and then five seconds on.
      if (attempt < 2) zapRetry = setTimeout(() => { zapRetry = null; if (!zapWatch) watchZaps(attempt + 1); }, [2000, 5000][attempt]);
    });
  }

  // ---- the head's stats: the zap total by its bolt, and the reported viewers ----
  // As the panel's player shows them (streams.js): the total compact, with the mark that says
  // whether it is still being counted or may be missing receipts; the viewers as the stream's
  // event reports them, gone once it has ended or when it does not say.
  let zapState = null;
  function paintZapTotal() {
    const bolt = $('watch-zap'), output = $('watch-zap-total');
    if (!bolt || !output) return;
    bolt.hidden = !(item && item.host);
    const session = zapSession();
    if (bolt.hidden || !session) { output.hidden = true; output.textContent = ''; return; }
    const st = zapState || { loading: false, extending: false, answered: 0, truncated: false };
    const counting = !!(st.loading || st.extending);
    const count = session.totals.count;
    const mark = window.SidecarStreams.zapTotalMark({ count, loading: counting, answered: st.answered, truncated: st.truncated });
    const text = count ? I18N.fmtNum(session.totals.msats / 1000, { notation: 'compact', maximumFractionDigits: 1 }) + mark : mark;
    output.hidden = !text;
    output.textContent = text;
    output.classList.toggle('stream-zap-counting', counting && !!count);
    let title = counting ? t('Loading verified zap history…')
      : window.SidecarStreams.zapTotalUncertain(st) ? t('Zap history incomplete; retrying available relays.')
      : t('Verified zaps observed on available relays; other receipts may exist.');
    if (count) title += ' ' + t('{{sats}} sats · {{count}} zaps observed for this event', { sats: I18N.fmtNum(session.totals.msats / 1000), count: I18N.fmtNum(count) });
    output.title = title;
  }
  // The stream's own event, read here and followed as the host publishes new versions: a
  // public read, kept up whether or not Sidecar is locked.
  let stats = null, statsSub = null;
  function paintViewers() {
    const el = $('watch-viewers');
    if (!el) return;
    el.hidden = !stats || stats.status === 'ended' || stats.viewers == null;
    if (el.hidden) { el.textContent = ''; return; }
    el.textContent = I18N.fmtNum(stats.viewers);
    el.title = t('Reported viewers');
    el.setAttribute('aria-label', t('Reported viewers: {{count}}', { count: I18N.fmtNum(stats.viewers) }));
  }
  function stopStats() { try { statsSub?.close(); } catch (_) {} statsSub = null; }
  function watchStats() {
    stopStats();
    stats = item ? { updated: 0, id: item.id, viewers: item.viewers, status: item.status } : null;
    paintViewers();
    const match = item && /^30311:([a-f0-9]{64}):([^\n]{1,200})$/.exec(item.key);
    if (!match) return;
    const key = item.key;
    const core = window.SidecarStreams;
    const sources = [...new Set([...item.relays, ...(core.STREAM_RELAYS || [])])];
    statsSub = getPool().subscribeMany(sources, { kinds: [30311], authors: [match[1]], '#d': [match[2]] }, {
      onevent(event) {
        if (!item || item.key !== key || !NT.verifyEvent(event)) return;
        const next = core.parse(event);
        if (!next || next.key !== key || !stats) return;
        if (stats.updated > next.updated || (stats.updated === next.updated && stats.id && stats.id <= next.id)) return;
        stats = { updated: next.updated, id: next.id, viewers: next.viewers, status: next.status };
        item.id = next.id;
        paintViewers();
      },
    });
  }
  // The bolt: a zap for the host of this stream, asked of the panel, which waits for an
  // unlock if Sidecar is locked (sidepanel.js, takeZapRequest).
  $('watch-zap')?.addEventListener('click', () => {
    if (!item || !HEX.test(item.host || '')) return;
    askPanelToZap({ pubkey: item.host, stream: { address: item.key, ...(HEX.test(item.id || '') ? { id: item.id } : {}) } });
  });

  // The page's profiles, as the chat asks for them.
  function remember(key, profile) { if (profile) profiles.set(key, profile); }

  // Opened where you read Nostr: your chosen client, as the panel's links are.
  function clientFor() { return SC.resolveClient(settings || {}, state && state.activePubkey); }
  function openUrl(url) { if (url) window.open(url, '_blank', 'noopener,noreferrer'); }

  async function publish(signed, hints) {
    const relays = [...new Set([...(await accountRelays()).write, ...hints.filter((u) => typeof u === 'string' && RELAY.test(u)).slice(0, 6)])];
    if (!relays.length) throw new Error(t('No relays configured (add some in Settings)'));
    const report = await SC.publishToRelays({
      pool: getPool(), relays, signed,
      params: { onauth: (tpl) => call({ type: 'SIDECAR_OWNER_SIGN', event: tpl, expectedPubkey: signed.pubkey }) },
      normalize: (u) => NT.utils.normalizeURL(u),
    });
    if (!report.accepted.length) throw new Error('No relay accepted it');
    return signed;
  }

  // The chat's message box is the composer's own editor, which takes its page's services
  // when it is installed. The tab has a small set: names it has already read, the chat's own
  // people to mention (handed in by the chat), and no follow list or name search to ask.
  let installed = null;
  function composer() {
    if (installed) return installed;
    const shortNpub = (npub) => (npub && npub.length > 20 ? npub.slice(0, 14) + '…' + npub.slice(-6) : npub || '');
    installed = SC.installComposer({
      NT,
      call,
      cachedProfile: (pubkey) => profiles.get(pubkey) || null,
      fetchPreviewProfile: async (pubkey) => profiles.get(pubkey) || null,
      applyAvatar(box, a) {
        box.replaceChildren();
        box.classList.toggle('avatar-ph', !(a && a.picture));
        if (!(a && a.picture)) return;
        const img = document.createElement('img');
        img.alt = ''; img.referrerPolicy = 'no-referrer'; img.src = a.picture;
        img.onerror = () => { img.remove(); box.classList.add('avatar-ph'); };
        box.append(img);
      },
      cachedFollowList: () => [],
      getFollowList: async () => [],
      ownAccounts: () => (state && state.accounts) || [],
      activePubkey: () => state && state.activePubkey,
      naAvailable: () => false,
      naSetting: async () => false,
      naSuggest: async () => [],
      naAskEl: () => null,
      naDecide: async () => {},
      noteActivity: () => { chrome.runtime.sendMessage({ type: 'SIDECAR_ACTIVITY' }).catch(() => {}); },
      shortNpub,
    });
    return installed;
  }

  window.SidecarStreamChatAccount = {
    readable() { return !locked(); },
    identity() {
      if (locked() || !state.activePubkey) return null;
      const account = (state.accounts || []).find((a) => a.pubkey === state.activePubkey);
      const name = profiles.get(state.activePubkey)?.name || account?.name || window.SidecarStreams.cocktailName(state.activePubkey);
      return { pubkey: state.activePubkey, name };
    },
    // Signed out, the way to an account is the panel, where accounts are added.
    showAccounts() { openPanel(); },
    // Zap, handed to the panel: opened first, while the click still counts as one (the
    // browser opens a side panel only for a click), then told what to zap. A message goes
    // whole, so the panel can check its signature and zap it as its own chat does.
    zap(event) {
      if (!this.identity() || !event || (event.kind !== 1311 && event.kind !== 1111) || !HEX.test(event.pubkey || '')) return;
      askPanelToZap({ pubkey: event.pubkey, event: { id: event.id, pubkey: event.pubkey, created_at: event.created_at, kind: event.kind, tags: event.tags, content: event.content, sig: event.sig } });
    },
    // Mute, from a message: the panel writes it, for the account on screen here. Called inside
    // the second tap, so the panel can still be opened (the browser opens it only for a click).
    async mute(pubkey, noteId, name, relay) {
      const me = this.identity() && this.identity().pubkey;
      if (!me || !HEX.test(pubkey || '') || pubkey === me) throw new Error(t('Could not mute'));
      const added = await askPanelToMute({
        account: me, pubkey,
        ...(HEX.test(noteId || '') ? { noteId } : {}),
        name: typeof name === 'string' ? name.slice(0, 100) : '',
        ...(typeof relay === 'string' && /^wss:\/\//.test(relay) ? { relay } : {}),
      });
      loadMutes(me).catch(() => {}); // the list as the panel left it, for the next paint
      return added;
    },
    // On a zap row: the person who sent it.
    zapRecipient(pubkey) {
      if (!this.identity() || !HEX.test(pubkey || '')) return;
      askPanelToZap({ pubkey });
    },
    // The mute list, and what the spam check reads: the kept network now, the follow list
    // started (judge waits for it, briefly).
    async prepare() {
      const pubkey = this.identity()?.pubkey;
      if (!pubkey) return;
      // Read whether or not the spam check runs: they also say whose images show on sight, so a
      // list that arrives after the messages draws them again.
      if (!followLists.has(pubkey)) loadFollows(pubkey).then(() => { if (followLists.has(pubkey)) window.dispatchEvent(new CustomEvent('sidecar-chat-trust')); });
      await readNetwork(pubkey);
      if (!muteLists.has(pubkey)) await loadMutes(pubkey);
    },
    // The panel's spam check, run here (spam-check.js): a stranger's message the model is sure
    // of comes back to be folded; you, your follows and your network never are. Fails open.
    async judge(events) {
      if (!spamCheck()) return [];
      const me = spamIo.me();
      if (me && spamIo.enabled()) await readNetwork(me);
      return spamCheck().judgeChat(events, spamIo);
    },
    // Who the chat may show before judge() answers. Only what is already loaded.
    vouched(pubkey) {
      return !spamCheck() || spamCheck().vouchedInChat(pubkey, spamIo);
    },
    // Whose images load on sight; the rest wait for a tap.
    trusted(pubkey) {
      return !!spamCheck() && spamCheck().trustedInChat(pubkey, spamIo);
    },
    muted(event) {
      const mute = muteLists.get(state && state.activePubkey);
      if (!mute || !event) return false;
      if (mute.pubkeys.has(event.pubkey) || mute.threads.has(event.id)) return true;
      const tags = Array.isArray(event.tags) ? event.tags : [];
      if (tags.some((g) => (g[0] === 'e' || g[0] === 'q' || g[0] === 'E') && mute.threads.has(g[1]))) return true;
      if (tags.some((g) => g[0] === 't' && typeof g[1] === 'string' && mute.hashtags.has(g[1].replace(/^#/, '').toLowerCase()))) return true;
      const text = String(event.content || '').toLowerCase();
      for (const tag of mute.hashtags) if (wordHit(text, '#' + tag)) return true;
      return mute.words.some((w) => wordHit(text, w));
    },
    createMentionEditor(options) { return composer().createMentionEditor(options); },
    cachedProfiles(pubkeys) { return new Map(pubkeys.filter((k) => profiles.has(k)).map((k) => [k, profiles.get(k)])); },
    async profiles(pubkeys, onProfile, signal) {
      if (locked() || signal?.aborted) return new Map();
      const sources = [...new Set([...indexers(), ...(await accountRelays()).read])];
      if (signal?.aborted) return new Map();
      return window.SidecarStreams.profileBatch({
        pool: getPool(), sources, keys: pubkeys, signal, verify: NT.verifyEvent,
        onProfile: (key, p) => { if (signal?.aborted) return; remember(key, p); onProfile?.(key, p); },
      });
    },
    hashtagUrl: async (tag) => (clientFor().hashtag || SC.VIEW_CLIENTS.primal.hashtag)(tag),
    async openHashtag(tag) { openUrl(await this.hashtagUrl(tag)); },
    profile(pubkey) {
      if (!this.identity() || !HEX.test(pubkey || '')) return;
      const npub = NT.nip19.npubEncode(pubkey);
      const client = clientFor();
      openUrl(client.profile ? client.profile(npub) : 'https://njump.me/' + npub);
    },
    // A row of quick reactions over the chat, in place of the panel's full picker.
    pickReaction(host, onPick) {
      const reactions = Array.isArray(settings.quickReactions) && settings.quickReactions.length ? settings.quickReactions : QUICK_REACTIONS;
      const sheet = document.createElement('div');
      sheet.className = 'watch-react';
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-label', t('React'));
      for (const ch of reactions.slice(0, 12)) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'emoji-cell'; b.textContent = ch; b.title = ch;
        b.addEventListener('click', () => { sheet.remove(); onPick(ch); });
        sheet.append(b);
      }
      sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); sheet.remove(); } });
      host.append(sheet);
      sheet.querySelector('button')?.focus();
      return sheet;
    },
    async react(target, content, hints, expectedPubkey) {
      const check = () => { if (this.identity()?.pubkey !== expectedPubkey) throw new Error('Account changed'); };
      check();
      if (!NT.verifyEvent(target)) throw new Error('Invalid chat message');
      const event = window.SidecarStreamChat.reactionTemplate(target, content, hints.find((u) => typeof u === 'string' && RELAY.test(u)) || '');
      const signed = await call({ type: 'SIDECAR_OWNER_SIGN', event, expectedPubkey });
      check();
      if (signed.pubkey !== expectedPubkey) throw new Error('Account changed');
      return publish(signed, hints);
    },
    // Rebuilt from its parts, as the panel does, so nothing but a chat message is signed.
    async send(event, hints, expectedPubkey) {
      if (this.identity()?.pubkey !== expectedPubkey || event.kind !== 1311) throw new Error('Account changed');
      const address = event.tags.find((tag) => tag[0] === 'a')?.[1];
      const replyId = event.tags.find((tag) => tag[0] === 'e')?.[1];
      const replyAuthor = event.tags.find((tag) => tag[0] === 'p')?.[1];
      const hint = hints.find((u) => typeof u === 'string' && RELAY.test(u)) || '';
      const message = window.SidecarStreamChat.template(address, event.content, replyId ? { id: replyId, pubkey: replyAuthor } : null, undefined, hint);
      if (message.kind !== 1311) throw new Error('Invalid chat message');
      const signed = await call({ type: 'SIDECAR_OWNER_SIGN', event: message, expectedPubkey });
      if (signed.pubkey !== expectedPubkey) throw new Error('Account changed');
      return publish(signed, hints);
    },
  };

  // ---- over the video: shown or hidden by the head's button ----
  // Hidden stays hidden through a refocus or a lock and unlock; a new stream's chat comes
  // back shown.
  let dismissed = false;
  const pane = () => document.getElementById('stream-chat-panel');
  const chatOpen = () => !!pane() && !pane().hidden;
  // Shown, it starts at its edge and slides in; hidden, it slides out and only then goes.
  let leaving = 0;
  const still = () => document.documentElement.classList.contains('reduce-balance-motion')
    || matchMedia('(prefers-reduced-motion: reduce)').matches;
  function paintOverlay() {
    const section = $('watch-chat'), show = !!item && chatOpen();
    if (show) {
      clearTimeout(leaving); leaving = 0;
      if (!section.hidden && !section.classList.contains('is-out')) return;
      if (section.hidden) { section.classList.add('is-out'); section.hidden = false; void section.offsetWidth; }
      section.classList.remove('is-out');
    } else if (!section.hidden && !leaving) {
      if (still()) { section.hidden = true; return; }
      section.classList.add('is-out');
      leaving = setTimeout(() => { leaving = 0; if (!chatOpen() || !item) section.hidden = true; }, 280);
    }
  }

  function sync() {
    watchZaps();
    paintZapTotal();
    if (!chat) return;
    chat.sync();
    if (item && !locked() && !dismissed) chat.open(); else if (!item || locked()) chat.close();
    paintOverlay();
  }

  // watch.js hands over each stream's chat, or null for one without.
  window.SidecarWatchChat = {
    async take(next) {
      const key = next && next.address;
      if ((item && item.key) === key) return;
      chat?.close();
      item = key ? { key, relays: next.relays, host: next.host || null, id: next.id || null, viewers: next.viewers ?? null, status: next.status || null } : null;
      dismissed = false;
      zapState = null;
      watchStats();
      paintZapTotal();
      if (!chat) {
        chat = window.SidecarStreamChat.mount(null, () => item, () => !!item && !locked(), null,
          () => [...(zapSession()?.rows.values() || [])], () => window.SidecarStreams.topZappers(zapSession()?.totals),
          { toggleSlot: $('watch-chat-slot'), host: $('watch-chat-host'), inline: true });
        // The head's button shows and hides the chat; what it chose is kept.
        $('stream-chat-toggle')?.addEventListener('click', () => { dismissed = !chatOpen(); paintOverlay(); });
        new MutationObserver(paintOverlay).observe(pane(), { attributes: true, attributeFilter: ['hidden'] });
        // Over the picture, a row's buttons float above it; one too near the top of the list
        // has them below instead, out of the fade and the clip (watch.css).
        const placeActions = (e) => {
          const row = e.target.closest?.('.stream-chat-message'), log = row?.closest('.stream-chat-log');
          if (!row || !log) return;
          row.classList.toggle('actions-below', row.getBoundingClientRect().top - log.getBoundingClientRect().top < 60);
        };
        $('watch-chat').addEventListener('pointerover', placeActions);
        $('watch-chat').addEventListener('focusin', placeActions);
      }
      await refreshState();
      sync();
    },
  };

  // The lock and the unlock come from the worker; an account switched in the panel is read
  // again when this tab is looked at.
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'SIDECAR_EVENT' || (msg.event !== 'locked' && msg.event !== 'unlocked')) return;
    if (state) state.locked = msg.event === 'locked';
    announce(); sync();
    if (msg.event === 'unlocked') refreshState();
  });
  window.addEventListener('focus', () => { refreshState(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshState(); });
  try { chrome.tabs.getCurrent((tab) => { void chrome.runtime.lastError; windowId = tab ? tab.windowId : null; }); } catch (_) {}
  window.addEventListener('pagehide', () => { chat?.destroy(); stopZaps(); stopStats(); pool?.destroy(); });
})();
