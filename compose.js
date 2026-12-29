'use strict';

// ---- the expanded composer ----
//
// The panel is a 360px strip. That is the right size for approving a signature and the
// wrong size for writing anything you would want to read back, so this is the same
// composer in a tab, at a size and a type scale you can actually think in.
//
// IT IS THE SAME DRAFT, not a copy. Both ends read and write the one slot in the
// background's encrypted draft store, keyed by account, so expanding mid-sentence carries
// the sentence and closing the tab leaves it where the panel will find it. Nothing is
// handed across in a URL or a message, because a handover has a moment where the text
// exists in one place only and that is the moment a tab gets closed.
//
// What it does NOT share is the panel's relay pool. That pool carries reconnect handling,
// NIP-42 auth, relay health and the notification subscriptions, none of which this page
// has any use for. It publishes through its own SimplePool instead, to the relay list the
// panel worked out and left with the draft.
(function () {
  const SC = window.SidecarCore;
  const { h, icon, logoSrcFor, avatarPhSrc } = SC;
  const I18N = window.SidecarI18n;
  const { t, tn } = I18N;
  const NT = window.NostrTools;
  const $ = (id) => document.getElementById(id);

  // Page-overlay reply mode: compose.html mounted in a full-viewport transparent iframe
  // over a web tab. Any embedded instance (or ?overlay=1) MUST redeem a one-shot token
  // minted by background.js before rendering or reading any state (fail closed).
  const urlParams = (() => {
    try { return new URLSearchParams(location.search); } catch (_) { return new URLSearchParams(); }
  })();
  const isSubframe = (() => { try { return window.self !== window.top; } catch (_) { return true; } })();
  const isOverlay = isSubframe || urlParams.get('overlay') === '1';
  const overlayToken = isOverlay ? (urlParams.get('token') || '') : '';
  if (isOverlay) document.documentElement.classList.add('compose-overlay');
  let overlayDismissed = false;
  let overlayReplyTarget = null;
  // Quote with Sidecar, over the page: the post attached to this new note, as a strip entry,
  // and the time in the key of the set-aside slot it is written in (SC.shelvedQuoteOf).
  let overlayQuote = null;
  let overlayNote = null;
  let overlayIsQuote = false;

  // The card's size, and the copy compose-boot.js reads before the setting can arrive.
  function setCardSize(big) {
    document.documentElement.classList.toggle('compose-big', big);
    try { localStorage.setItem('sidecar_compose_big', big ? '1' : '0'); } catch (_) {}
  }

  const BG_TIMEOUT_MS = 15000;

  // Lifted from the panel unchanged. A page that talks to the worker needs exactly this
  // much: a timeout, lastError read inside the callback, and a synchronous throw caught
  // for the case where the extension context has gone away under us.
  function bg(message, timeoutMs) {
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, arg) => { if (!done) { done = true; clearTimeout(timer); fn(arg); } };
      const timer = setTimeout(
        () => finish(reject, new Error(t('Sidecar’s background worker did not respond.'))),
        timeoutMs || BG_TIMEOUT_MS
      );
      try {
        chrome.runtime.sendMessage(message, (resp) => {
          const err = chrome.runtime.lastError;
          if (err) return finish(reject, new Error(err.message || t('Sidecar’s background worker is unavailable.')));
          finish(resolve, resp);
        });
      } catch (e) {
        finish(reject, e instanceof Error ? e : new Error(String(e)));
      }
    });
  }
  // Your relays, noted as the worker names them (call() below), for the pool's private-address
  // check (see pool()). Declared before call(), which may run before that part of the page.
  const ownRelays = new Set();
  const noteOwn = (urls) => { for (const u of urls || []) { try { ownRelays.add(NT.utils.normalizeURL(u)); } catch (_) {} } };
  async function call(message) {
    const resp = await bg(message);
    if (!resp || !resp.ok) throw new Error(I18N.controlError(resp) || t('Request failed'));
    // Your relays, as the worker names them, for the pool's private-address check (see pool()).
    if (message && (message.type === 'SIDECAR_GET_RELAYS' || message.type === 'SIDECAR_GET_ACCOUNT_RELAYS')) noteOwn(Object.keys(resp.result || {}));
    return resp.result;
  }

  // ---- the smallest toast that is still a toast ----
  //
  // The panel's class names, so styles.css dresses this without a rule of its own. The
  // panel's version also dedupes repeats and holds a progress kind open; neither has a
  // caller here, and copying them would be copying maintenance rather than behavior.
  function toast(message, kind) {
    const host = $('toasts');
    const el = h('div', { className: 'toast toast-' + (kind === 'error' ? 'error' : 'success') });
    el.append(icon(kind === 'error' ? 'alert' : 'check'));
    el.append(h('span', { textContent: message }));
    host.append(el);
    requestAnimationFrame(() => el.classList.add('show'));
    const dismiss = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 250); };
    const timer = setTimeout(dismiss, 3600);
    el.addEventListener('click', () => { clearTimeout(timer); dismiss(); });
    return el;
  }

  // Reply target helpers for page-overlay mode (mirrors sidepanel.js).
  const NOT_POSTS = new Set([0, 3, 4, 5, 6, 7, 16, 1059, 9734, 9735, 13194, 30015, 30030, 30063, 30078, 31890, 31989, 31990, 39089, 39092]);
  function isReplyablePost(ev) {
    const k = ev && ev.kind;
    if (typeof k !== 'number' || NOT_POSTS.has(k)) return false;
    return !((k >= 10000 && k < 30000) || (k >= 30000 && k <= 30009));
  }
  function verifyHandedEvent(ev) {
    if (!ev || typeof ev !== 'object') return null;
    if (typeof ev.id !== 'string' || typeof ev.pubkey !== 'string' || typeof ev.sig !== 'string') return null;
    if (typeof ev.kind !== 'number' || typeof ev.created_at !== 'number' || typeof ev.content !== 'string') return null;
    if (!Array.isArray(ev.tags) || !ev.tags.every((tg) => Array.isArray(tg) && tg.every((x) => typeof x === 'string'))) return null;
    const clean = {
      id: ev.id,
      pubkey: ev.pubkey,
      created_at: ev.created_at,
      kind: ev.kind,
      tags: ev.tags.map((tg) => tg.slice()),
      content: ev.content,
      sig: ev.sig,
    };
    try {
      if (NT.verifyEvent(clean)) return clean;
    } catch (_) {}
    return null;
  }
  async function fetchOverlayEventRef(ref) {
    return SC.fetchEventRef(ref, {
      ownRelays: () => relayUrls(false),
      outboxOf,
      get: async (relays, filter) => {
        if (!relays || !relays.length) return null;
        if (filter.ids) {
          return new Promise((resolve) => {
            let done = false;
            let sub = null;
            const finish = (ev) => {
              if (done) return;
              done = true;
              clearTimeout(cap);
              try { if (sub) sub.close(); } catch (_) {}
              resolve(ev);
            };
            const cap = setTimeout(() => finish(null), 6000);
            try {
              sub = pool().subscribeMany(relays, filter, {
                onevent: (ev) => { if (ev && filter.ids.includes(ev.id)) finish(ev); },
                oneose: () => finish(null),
              });
              if (done && sub) { try { sub.close(); } catch (_) {} }
            } catch (_) { finish(null); }
          });
        }
        const evs = await pool().querySync(relays, filter).catch(() => []);
        return (evs || []).reduce((best, ev) => (!best || ev.created_at > best.created_at ? ev : best), null);
      },
    });
  }
  let overlayAutoCloseTimer = null;
  function clearOverlayAutoClose() {
    if (overlayAutoCloseTimer) {
      clearInterval(overlayAutoCloseTimer);
      overlayAutoCloseTimer = null;
    }
  }
  function closeSurface() {
    clearOverlayAutoClose();
    if (isOverlay) {
      overlayDismissed = true;
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ ext: 'sidecar-overlay', type: 'close' }, '*');
        }
      } catch (_) {}
      return call({ type: 'SIDECAR_CLOSE_REPLY_OVERLAY' }).catch(() => {});
    }
    window.close();
    return Promise.resolve();
  }
  function showOverlayStatus(message, { loading = false } = {}) {
    const sheet = document.querySelector('.compose-sheet');
    if (!sheet) return null;
    sheet.classList.add('is-overlay-status');
    const prev = sheet.querySelector('.compose-overlay-status');
    if (prev) prev.remove();
    const line = h('div', { className: 'reply-target-body', textContent: message });
    const btn = h('button', {
      type: 'button',
      className: 'secondary',
      textContent: loading ? t('Cancel') : t('Close'),
    });
    btn.addEventListener('click', () => closeSurface());
    const box = h('div', { className: 'compose-overlay-status' }, [
      h('h3', { textContent: overlayIsQuote ? t('Quote') : t('Reply') }),
      h('div', { className: 'reply-target reply-loading', role: 'status' }, [line]),
      h('div', { className: 'actions' }, [btn]),
    ]);
    sheet.append(box);
    document.documentElement.classList.remove('compose-booting');
    return { box, line, btn };
  }
  function clearOverlayStatus() {
    const sheet = document.querySelector('.compose-sheet');
    if (!sheet) return;
    sheet.classList.remove('is-overlay-status');
    const prev = sheet.querySelector('.compose-overlay-status');
    if (prev) prev.remove();
  }

  // ---- state ----
  let state = null;
  let draft = { text: '', media: [], poll: null, sensitive: false };
  let dkey = null;
  let saveTimer = null;
  let posting = false;
  // The receipt is on screen: the editor is gone and nothing here is a draft any more.
  let receiptShown = false;
  // The fingerprint Post last asked "again?" about, or null: see reviewThenPost.
  let repeatAsked = null;
  // Until when "Post it again?" stays inert: a beat, so a double-tap or an impatient
  // second press cannot carry straight through the question.
  let repeatHoldUntil = 0;
  const REPEAT_HOLD_MS = 2000;
  const SC_freshRecentPosts = SC.freshRecentPosts;
  const SC_RECENT_KEY = SC.RECENT_POSTS_KEY;
  // The pages' end of the repeat-post guard: the store itself. See postFingerprint.
  async function recentlyPostedAt(fp) {
    try {
      const got = await chrome.storage.session.get(SC_RECENT_KEY);
      return SC_freshRecentPosts((got && got[SC_RECENT_KEY]) || {}, Date.now())[fp] || 0;
    } catch (_) { return 0; }
  }
  async function rememberPosted(fp) {
    try {
      const got = await chrome.storage.session.get(SC_RECENT_KEY);
      const all = SC_freshRecentPosts((got && got[SC_RECENT_KEY]) || {}, Date.now());
      all[fp] = Date.now();
      await chrome.storage.session.set({ [SC_RECENT_KEY]: all });
    } catch (_) { /* a guard, not a record: losing it costs one missed warning */ }
  }
  let followCache = null;
  let handoverRelays = null;
  let handoverPubkey = null;
  let postPubkey = null;
  let accountPicker = null;
  const activePostPubkey = () => postPubkey || (state && state.activePubkey) || null;
  // WHAT THIS TAB IS ANSWERING, or null for a plain note. Read from the draft rather
  // than from the URL: the id in the query says WHICH draft to open, and the draft is
  // what actually carries the target. A tab told to open a reply whose draft has since
  // been posted or dropped falls back to a plain note rather than inventing a thread.
  let replyTo = null;
  let reduceMotion = false;
  let countdown = null;

  const shortNpub = (npub) =>
    (typeof npub === 'string' && npub.length > 20 ? npub.slice(0, 10) + '…' + npub.slice(-4) : npub || '');

  const THEME_ALIASES = { 'art-deco': 'industria' };
  const VALID_THEMES = ['speakeasy', 'metropolis', 'film-noir', 'brownstone', 'nixie', 'cast-iron', 'wabi-sabi', 'constellation', 'jazz-age', 'departures',
    'industria', 'aegean', 'bauhaus', 'populuxe', 'par-avion', 'werkstatte', 'ukiyo-e', 'mycelium', 'ben-day', 'turnstile']
    .concat(window.SidecarSeasons.KEYS);
  // Light themes whose composer bar is drawn dark, so it takes the light wordmark. Above
  // applyTheme, which reads it and can run before anything below this line has.
  const { COMPOSE_DARK_BAR_THEMES } = window.SidecarCore;
  function applyTheme(settings, pubkey) {
    const by = (settings && settings.themeBy) || null;
    // A special edition worn over the account's own theme, while it is in season, as the
    // panel resolves it (seasons.js).
    let name = window.SidecarSeasons.resolve(settings, pubkey)
      || (by && pubkey && by[pubkey]) || (settings && settings.theme) || 'speakeasy';
    name = THEME_ALIASES[name] || name;
    if (!VALID_THEMES.includes(name)) name = 'speakeasy';
    document.documentElement.setAttribute('data-theme', name);
    // For the next load's first paint (compose-boot.js), before any message is answered.
    try { localStorage.setItem('sidecar_compose_theme', name); } catch (_) {}
    // The wordmark is baked lavender for a dark field and disappears on marble or
    // eggshell, so the six light themes get the dark-wordmark cut. Same function the
    // panel uses, from the same set, so a new theme is registered once.
    // Ben Day is a light theme but draws this bar black (themes/ben-day.css), so its bar
    // takes the light wordmark, the one the help pages' dark bar uses in every theme.
    const logo = $('compose-logo');
    if (logo) logo.src = COMPOSE_DARK_BAR_THEMES.has(name) ? 'icons/sidecar-logo.svg' : logoSrcFor(name);
  }

  // ---- relays, and the one page-local pool ----
  //
  // The panel computes the write set for an account: its NIP-65 list, the configured
  // relays, or the declared set alone when the account asked for NIP-65 only. That is a
  // real piece of reasoning with a relay round trip in it, so the panel does it once when
  // you press expand and leaves the answer with the draft rather than having this page
  // re-derive it. A page opened cold falls back to the configured list, which is what the
  // panel falls back to as well.
  // NOT TO A PRIVATE ADDRESS FROM SOMEONE ELSE'S LIST. A private, local, onion or unencrypted
  // relay is connected to only when it is one of yours: the account's relays and Settings',
  // noted here each time the worker names them, which happens before any read or post that
  // uses them. Someone else's relay list or a relay hint cannot send this page into your
  // network (relay-policy.js, isPrivateAddress).
  const allowRelay = (url) => {
    if (!(self.SidecarRelayPolicy && self.SidecarRelayPolicy.isPrivateAddress(url))) return true;
    // The panel's handover names the account's relays too.
    try { const n = NT.utils.normalizeURL(url); return ownRelays.has(n) || (handoverRelays || []).some((u) => NT.utils.normalizeURL(u) === n); } catch (_) { return false; }
  };
  let _pool = null;
  function pool() {
    if (!_pool) {
      const ws = (window.SidecarWsGuard && window.SidecarWsGuard.impl()) || undefined;
      _pool = new NT.SimplePool({ enableReconnect: true, websocketImplementation: ws, allowConnectingToRelay: allowRelay });
      if (window.SidecarWsGuard) window.SidecarWsGuard.tend(_pool);
    }
    return _pool;
  }
  // WHERE A NOTE GOES: the account's own relays, by the rule the panel and the NIP-07
  // getRelays() answer use (declared first, then the bootstrap set unless the account turned
  // it off), plus whatever the panel worked out when it handed the draft over. This used to
  // be the handover alone and, when the panel had none, Settings' bootstrap relays, which
  // ignore the account's declared list: a reply went to four default relays and never to the
  // six the account names, and nothing said so. The two sources are merged, not chosen
  // between, because the handover can be a stale answer and the worker's last-known list can
  // be behind: a relay either one names is a relay the account asked for. Nothing falls back
  // to Settings' map any more; an account that resolves to no relay gets the "No relays
  // configured" refusal rather than a post that quietly went somewhere else.
  async function targetRelays() {
    const forPubkey = arguments[0];
    const pk = forPubkey || (typeof activePostPubkey === 'function' ? activePostPubkey() : (state && state.activePubkey));
    const hPk = typeof handoverPubkey !== 'undefined' ? handoverPubkey : null;
    const out = [];
    const add = (urls) => { for (const u of urls || []) if (u && !out.includes(u)) out.push(u); };
    try {
      const map = await call({ type: 'SIDECAR_GET_ACCOUNT_RELAYS', pubkey: pk });
      add(Object.keys(map || {}).filter((u) => map[u] && map[u].write !== false));
    } catch (_) { /* the handover below may still answer */ }
    if (handoverRelays && handoverRelays.length && (!hPk || pk === hPk)) add(handoverRelays);
    return out;
  }

  // A relay that wants a signed AUTH gets one, the way the panel signs it. Only for the relays a
  // post goes to, which are the account's own; the pool's lookups never carry this.
  const signAuth = (template) => call({ type: 'SIDECAR_OWNER_SIGN', event: template, expectedPubkey: state.activePubkey });
  const signAuthFor = (forPubkey) => (template) => call(composer.ownerSignMsg(template, forPubkey));

  // READING IS NOT PUBLISHING, and conflating the two cost the uploader its Blossom
  // server. relayUrls(false) means every configured relay, read-only ones included, and
  // that is what the core asks for when it looks up a profile, an embed, or the kind
  // 10063 server list. Answering all of those with the PUBLISH set meant the list was
  // looked for on two or three write relays and, not found, the upload fell through to
  // nostr.build without a word.
  //
  // targetRelays stays what it was: where this note goes, which is the handover set the
  // panel worked out, and has no business deciding where a lookup happens.
  async function relayUrls(writableOnly) {
    const map = await call({ type: 'SIDECAR_GET_RELAYS' });
    return Object.keys(map || {}).filter((u) => (writableOnly ? map[u].write !== false : true));
  }

  // WHERE AN ACCOUNT'S OWN LISTS ARE READ FROM: its follow list and its search relays. As the
  // panel does (readRelayUrls in sidepanel.js): the relays the account declares, the public
  // indexers, and Settings' relays unless the account turned those off, which the worker's map
  // already leaves out. Settings' relays alone missed both lists for an account that keeps them
  // on its own, so a person the panel's search finds could not be mentioned here.
  async function accountReadRelays(pubkey) {
    const map = await call({ type: 'SIDECAR_GET_ACCOUNT_RELAYS', pubkey }).catch(() => ({}));
    const indexers = (typeof self !== 'undefined' && self.SidecarRelayPolicy && self.SidecarRelayPolicy.INDEXER_RELAYS) || ['wss://purplepag.es'];
    return [...new Set([...Object.keys(map || {}), ...indexers])];
  }

  // ---- drafts on relays (NIP-37), this page's end ----
  //
  // The rules are composer-core's; this hands it the tab's own pool. The private relay
  // list is read from every relay this account names and published where its posts go,
  // and a relay asking for AUTH on the account's own drafts is answered as the owner, the
  // way a post's relays are.
  const relayDrafts = SC.installRelayDrafts({
    goneStore: SC.relayGoneStore(chrome.storage.local),
    call, NT,
    query: (relays, filter) => SC.queryAnswered(pool(), relays, filter, { capMs: 8000, onauth: signAuth }),
    publish: async (relays, signed) => {
      const report = await SC.publishToRelays({
        pool: pool(), relays, signed, params: { onauth: signAuth }, normalize: (u) => NT.utils.normalizeURL(u),
      });
      if (!report.accepted.length) throw new Error(t('No relay accepted it.'));
      return report.accepted.length;
    },
    // For the account the work started for (the core names it), not whoever is active now.
    readRelays: async (pubkey) => [...new Set([...(await targetRelays(pubkey || (state && state.activePubkey))), ...(await relayUrls(false).catch(() => []))])],
    writeRelays: (pubkey) => targetRelays(pubkey || (state && state.activePubkey)),
    // The note a reply answers, for its reply block: capped, since a miss only means the
    // block shows the draft's own tags and no text.
    fetchEvent: async (id) => {
      const relays = await relayUrls(false).catch(() => []);
      if (!relays.length) return null;
      return Promise.race([
        pool().get(relays, { ids: [id] }).catch(() => null),
        new Promise((res) => setTimeout(() => res(null), 6000)),
      ]);
    },
    warn: (message) => toast(message, 'info'),
    // Staged pictures go up before a draft is saved to relays, as the account it is saved for.
    finalizeMedia: (pubkey, media) => composer.finalizeMedia(media, pubkey),
  });

  // ---- what the shared editor needs from whichever page it is drawing into ----
  const profileCache = new Map();
  // Your own accounts are known without asking anyone, as the panel knows them.
  function cachedProfile(pubkey) {
    const hit = profileCache.get(pubkey);
    if (hit && hit.name) return hit;
    const own = ((state && state.accounts) || []).find((a) => a.pubkey === pubkey);
    if (own && own.name) return { pubkey, name: own.name, picture: own.picture || null };
    return hit || null;
  }
  // The preview's mention resolver writes back what it looked up, so the second mention
  // of the same person costs nothing.
  function cacheProfile(pubkey, content) {
    profileCache.set(pubkey, {
      pubkey,
      name: metaName(content),
      picture: (content && content.picture) || null,
      content: content && typeof content === 'object' ? content : null,
    });
  }
  // The panel's rule (cacheProfile in sidepanel.js): display_name, then the camelCase
  // spelling some clients write, then name. The tab read two of the three, so a profile
  // the panel named came out as an npub here.
  function metaName(meta) {
    return (meta && (meta.display_name || meta.displayName || meta.name)) || null;
  }
  // A pubkey's write relays from its kind 10002: for a name lookup, and for an nevent that
  // names its author.
  async function outboxOf(pubkey) {
    const nip65Indexers = (typeof self !== 'undefined' && self.SidecarRelayPolicy && self.SidecarRelayPolicy.NIP65_INDEXER_RELAYS) || ['wss://purplepag.es'];
    const relays = [...new Set([...(await relayUrls(false).catch(() => [])), ...nip65Indexers])];
    const ev = await pool().get(relays, { kinds: [10002], authors: [pubkey] }).catch(() => null);
    if (!ev || ev.pubkey !== pubkey) return [];
    return ev.tags.filter((tg) => tg[0] === 'r' && tg[1] && (!tg[2] || tg[2] === 'write')).map((tg) => tg[1]);
  }
  // A NAME FOR THE PREVIEW, for a mention or an embedded note's author.
  //
  // It used to ask the configured relays alone, which rarely carry a stranger's kind:0,
  // and to remember a miss as null for the life of the tab, so one slow answer left
  // somebody an npub until the tab was reopened. The panel had both bugs in its bell and
  // its search card; this is the same fix. Your own accounts answer first, from the
  // store, with no relay at all; then purplepag.es (the kind:0 aggregator) beside the
  // configured relays, capped; and only a name found is kept.
  //
  // WHERE A STRANGER'S kind:0 LIVES. Their own write relays (NIP-65) are the source of
  // truth; the configured set and purplepag.es are where it often is not. So the lookup
  // asks both at once, and a name from either one wins: a slow or dead relay in one set
  // no longer holds up a name the other had in a tenth of a second. Each read settles a
  // moment after its first answer instead of waiting on every relay, and keeps the newest
  // copy it saw. Two callers asking for the same person (the header and a mention pill)
  // share one lookup.
  const PROFILE_SETTLE_MS = 300;
  const PROFILE_WAIT_MS = 6000;
  const OUTBOX_WAIT_MS = 3000;
  const OUTBOX_MAX = 4;
  const profileInflight = new Map();
  const outboxCache = new Map();

  function readProfileEvent(relays, pubkey) {
    return new Promise((resolve) => {
      if (!relays.length) return resolve(null);
      let best = null, done = false, settle = null, sub = null;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(settle);
        clearTimeout(cap);
        try { if (sub) sub.close(); } catch (_) {}
        resolve(best);
      };
      const cap = setTimeout(finish, PROFILE_WAIT_MS);
      try {
        sub = pool().subscribeMany(relays, { kinds: [0], authors: [pubkey] }, {
          onevent: (ev) => {
            // A relay is not obliged to honor the author filter.
            if (!ev || ev.pubkey !== pubkey) return;
            if (!best || ev.created_at > best.created_at) best = ev;
            if (!settle) settle = setTimeout(finish, PROFILE_SETTLE_MS);
          },
          oneose: finish,
        });
        if (done) sub.close();
      } catch (_) { finish(); }
    });
  }

  // The relays this person writes to, minus the ones the other read already covers.
  async function outboxRelaysFor(pubkey, covered) {
    if (!outboxCache.has(pubkey)) {
      outboxCache.set(pubkey, new Promise((resolve) => {
        const timer = setTimeout(() => resolve([]), OUTBOX_WAIT_MS);
        outboxOf(pubkey).catch(() => []).then((list) => { clearTimeout(timer); resolve(list); });
      }));
    }
    const list = await outboxCache.get(pubkey);
    return list.filter((u) => /^wss:\/\//.test(u) && !covered.includes(u)).slice(0, OUTBOX_MAX);
  }

  // A RELAY HINT FOR EACH NOTE A REPLY NAMES, as the panel gives one: the first write
  // relay of its author, from the same cached outbox lookup the previews use, capped at
  // 1.5s so a slow relay costs the hint and never the post.
  async function replyRelayHints(target) {
    const hints = {};
    await Promise.all(SC.replyHintAuthors(target).map(async (pk) => {
      const list = await Promise.race([outboxRelaysFor(pk, []).catch(() => []), new Promise((r) => setTimeout(() => r([]), 1500))]);
      if (list[0]) hints[pk] = list[0];
    }));
    return hints;
  }

  function fetchPreviewProfile(pubkey) {
    // A cached entry counts only if it has a name: anything nameless is a miss, asked again.
    const hit = profileCache.get(pubkey);
    if (hit && hit.name) return Promise.resolve(hit);
    const own = ((state && state.accounts) || []).find((a) => a.pubkey === pubkey);
    if (own && own.name) {
      const p = { pubkey, name: own.name, picture: own.picture || null };
      profileCache.set(pubkey, p);
      return Promise.resolve(p);
    }
    if (profileInflight.has(pubkey)) return profileInflight.get(pubkey);
    const run = (async () => {
      try {
        const indexers = (typeof self !== 'undefined' && self.SidecarRelayPolicy && self.SidecarRelayPolicy.INDEXER_RELAYS) || ['wss://purplepag.es'];
        const wide = [...new Set([...(await relayUrls(false).catch(() => [])), ...indexers])];
        const general = readProfileEvent(wide, pubkey);
        const theirs = outboxRelaysFor(pubkey, wide).then((relays) => readProfileEvent(relays, pubkey));
        const parse = (ev) => { try { return JSON.parse(ev.content) || {}; } catch (_) { return {}; } };
        const ev = await new Promise((resolve) => {
          // The first copy that has a name settles it; failing that, the newest copy there is.
          for (const read of [general, theirs]) {
            read.then((e) => { if (e && metaName(parse(e))) resolve(e); }).catch(() => {});
          }
          Promise.all([general, theirs]).then(([a, b]) => {
            resolve(a && b ? (b.created_at > a.created_at ? b : a) : (a || b));
          }).catch(() => resolve(null));
        });
        if (!ev) return null;
        const meta = parse(ev);
        const name = metaName(meta);
        // The kind 0 goes along, so the @ suggestions can match its other name and address.
        const p = { pubkey, name, picture: meta.picture || null, content: meta };
        if (name) profileCache.set(pubkey, p);
        return p;
      } catch (_) { return null; } finally { profileInflight.delete(pubkey); }
    })();
    profileInflight.set(pubkey, run);
    return run;
  }
  function applyAvatar(box, a) {
    box.innerHTML = '';
    box.classList.remove('avatar-ph');
    const img = document.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    if (a && a.picture) {
      img.src = a.picture;
      img.onerror = () => { img.src = avatarPhSrc(); img.onerror = null; box.classList.add('avatar-ph'); };
    } else {
      // The garnish is drawn in white for a dark disc, so a light theme takes the other
      // cut. Reads the live data-theme attribute, which applyTheme has already set.
      img.src = avatarPhSrc();
      box.classList.add('avatar-ph');
    }
    box.append(img);
  }

  // The follow list, once, in the background. The editor is built to work without it:
  // it paints local matches immediately and repaints when this resolves, so a slow relay
  // costs the first keystroke nothing.
  //
  // EVERY FOLLOW, as in the panel. This kept the first 400 and asked for their profiles in
  // one filter, which a relay cuts at its cap, so a person followed recently (a follow list
  // grows at its end) or one whose profile was not among the newest returned was not in the
  // list at all: typing their name offered strangers instead. Profiles are now asked in
  // batches, from the account's relays and then the indexers for whoever is still unnamed.
  let followLoad = null;
  function getFollowList() {
    if (followCache) return Promise.resolve(followCache);
    if (followLoad) return followLoad;
    const pubkey = state.activePubkey;
    const load = followLoad = (async () => {
      try {
        const relays = await accountReadRelays(pubkey);
        const ev = await pool().get(relays, { kinds: [3], authors: [pubkey] });
        if (!ev) return [];   // not found is not cached: the next @ asks again
        const pubkeys = [...new Set(ev.tags.filter((t) => t[0] === 'p' && isHex64(t[1])).map((t) => t[1].toLowerCase()))];
        // Kept only while the account it was read for is still the one writing.
        const keep = (list) => { if (state.activePubkey === pubkey) followCache = list; return list; };
        if (!pubkeys.length) return keep([]);
        const query = (rs, filter, params) => pool().querySync(rs, filter, params);
        const byKey = await SC.queryProfilesBatched(query, relays, pubkeys, { maxWait: 10000 });
        const missing = pubkeys.filter((pk) => !byKey.has(pk));
        if (missing.length) {
          const indexers = (typeof self !== 'undefined' && self.SidecarRelayPolicy && self.SidecarRelayPolicy.INDEXER_RELAYS) || ['wss://purplepag.es'];
          const more = await SC.queryProfilesBatched(query, indexers, missing, { maxWait: 8000 }).catch(() => new Map());
          more.forEach((m, pk) => byKey.set(pk, m));
        }
        return keep(pubkeys.map((pk) => {
          let meta = {};
          try { meta = JSON.parse((byKey.get(pk) || {}).content || '{}') || {}; } catch (_) {}
          const entry = { pubkey: pk, name: metaName(meta), picture: meta.picture || null, aka: SC.personAka(meta), nip05: SC.personNip05(meta), content: meta };
          if (entry.name) profileCache.set(pk, entry);
          return entry;
        }).filter((c) => c.name));
      } catch (_) { return []; } finally { if (followLoad === load) followLoad = null; }
    })();
    return load;
  }

  // THE NETWORK THE PANEL KEEPS for this account (wot.js), read back and never built here, so the
  // @ list can put the people your follows know ahead of strangers with the same name.
  // loadNetwork answers null when it is already in hand, or a promise for when it is.
  const W = window.SidecarWot;
  let network = { pubkey: null, set: null, until: 0 };
  let networkRead = null;
  function loadNetwork() {
    const pubkey = state && state.activePubkey;
    if (!W || !pubkey || (network.pubkey === pubkey && Date.now() < network.until)) return null;
    if (networkRead && networkRead.pubkey === pubkey) return networkRead.promise;
    const read = networkRead = { pubkey };
    read.promise = new Promise((resolve) => chrome.storage.local.get(W.STORE, (got) => {
      const kept = W.keptEntry(got && got[W.STORE], pubkey);
      if (networkRead === read) {
        // None kept: looked for again when the store changes, or in a minute.
        network = { pubkey, set: kept ? new Set(kept.keys) : null, until: kept ? kept.ts + W.TTL_MS : Date.now() + 60000 };
        networkRead = null;
      }
      resolve();
    }));
    return read.promise;
  }
  function inNetwork(pubkey) {
    return !!(network.set && network.set.size && network.pubkey === state.activePubkey && Date.now() < network.until && W.inNetwork(network.set, pubkey));
  }
  if (W) chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[W.STORE]) { network = { pubkey: null, set: null, until: 0 }; networkRead = null; }
  });

  // ---- the global name search, at full parity with the panel ----
  //
  // This used to be a stub — follows only — on the theory that the consent ask was
  // panel UI and this page should not ask its own question. What that actually
  // bought was two composers with two memories: a name the sidebar found in a
  // keystroke did not exist in the tab unless the account followed it. The ask is
  // not panel UI; it belongs to the decision, and the decision is stored
  // browser-wide, so this page renders the same one-time ask, writes the same
  // setting, and searches through the same relay (name-search.js): the one outside
  // service whose trade (it sees what you type) the user is asked about exactly once.
  const NS = window.SidecarNameSearch;
  const isHex64 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s);
  // Memo of the settings: the source chosen (or none yet) and a relay typed in. Read straight
  // from storage rather than through call(), so autocomplete keystrokes cannot wake
  // the service worker; after that it is memoized, and storage.onChanged keeps this
  // document current — the one thing the panel's memo cannot do for itself, because
  // the decision changed in Settings is a decision changed in a DIFFERENT document
  // from the one writing this note.
  let naSettingMemo;
  let naSettingLoaded = false;
  let naOffer = { source: 'default', hosts: [NS.HOST] }; // what a yes would turn on, from the last plan
  function naSettings() {
    if (naSettingLoaded) return Promise.resolve(naSettingMemo);
    return new Promise((resolve) =>
      chrome.storage.local.get('sidecar_settings', (r) => {
        naSettingLoaded = true;
        naSettingMemo = (r && r.sidecar_settings) || {};
        resolve(naSettingMemo);
      }));
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.sidecar_settings) return;
    naSettingLoaded = true;
    naSettingMemo = changes.sidecar_settings.newValue || {};
  });
  async function naPlan() {
    const pubkey = state && state.activePubkey;
    const plan = await NS.resolve(await naSettings(), {
      pool: () => pool(), pubkey, readRelays: () => accountReadRelays(pubkey),
    });
    naOffer = plan.offer;
    return plan;
  }
  // true: a search runs. false: the follows only. undefined: nothing chosen yet, so ask.
  async function naSetting() {
    const plan = await naPlan();
    return plan.mode === 'on' ? true : plan.mode === 'off' ? false : undefined;
  }
  // Either button on the ask writes the decision. The memo is set first,
  // optimistically: if the write somehow fails, showing the ask again right after
  // a deliberate "Just my follows" would be worse than re-asking next session.
  async function naDecide(on) {
    const source = on ? naOffer.source : 'follows';
    naSettingLoaded = true;
    naSettingMemo = Object.assign({}, naSettingMemo || {}, { [NS.KEY]: source });
    try { await call({ type: 'SIDECAR_SET_SETTINGS', settings: { [NS.KEY]: source } }); } catch (_) {}
  }
  // The ask itself, rendered where the search spinner would sit in the dropdown.
  // mousedown + preventDefault like the result rows: a plain click would blur the
  // composer first and close the dropdown before the decision lands.
  function naAskEl(onDecided) {
    const row = h('div', { className: 'na-ask' });
    row.addEventListener('mousedown', (e) => e.preventDefault());
    row.append(h('p', {
      className: 'na-ask-text',
      textContent: naOffer.source === 'account'
        ? t('Find people beyond your follows? Search will use your search relays ({{hosts}}). Change this in Settings.', { hosts: naOffer.hosts.join(', ') })
        : t('Find people beyond your follows? Search defaults to {{name}}’s relay. Change this in Settings.', { name: NS.NAME }),
    }));
    const yes = h('button', { className: 'na-ask-yes', type: 'button', textContent: t('Search everyone') });
    const no = h('button', { className: 'na-ask-no', type: 'button', textContent: t('Just my follows') });
    const pick = (on) => (e) => { e.preventDefault(); e.stopPropagation(); onDecided(on); };
    yes.addEventListener('mousedown', pick(true));
    no.addEventListener('mousedown', pick(false));
    row.append(h('div', { className: 'na-ask-actions' }, [yes, no]));
    return row;
  }
  let naCooldownUntil = 0; // epoch ms; a 429 backs us off until this time
  const naAvailable = () => Date.now() >= naCooldownUntil;
  function naBackoff(retryAfter) {
    const secs = Math.min(3600, Math.max(30, Number(retryAfter) || 60));
    naCooldownUntil = Date.now() + secs * 1000;
  }
  const naName = (p) => p.display_name || p.preferred_name || p.name || null;

  // Global username search → [{pubkey, name, picture}]. Returns [] on any failure, and
  // after one backs off for a short while rather than waiting out a timeout per keystroke.
  async function naSuggest(query) {
    if (!query || query.length < 2 || !naAvailable()) return [];
    const plan = await naPlan();
    if (plan.mode !== 'on') return [];
    try {
      const pubkey = state && state.activePubkey;
      const { results, failed } = await NS.search(query, {
        plan, pool: pool(), verify: NT.verifyEvent, pubkey, readRelays: () => accountReadRelays(pubkey),
      });
      if (failed) naBackoff(30);
      return results.map((r) => {
        let name = r.name;
        if (!name) { try { name = shortNpub(NT.nip19.npubEncode(r.pubkey)); } catch (_) { name = r.pubkey.slice(0, 10) + '…'; } }
        return { pubkey: r.pubkey, name, picture: r.picture, aka: Array.isArray(r.aka) ? r.aka : [], nip05: r.nip05 || '' };
      });
    } catch (_) { return []; }
  }

  const na = {
    available: naAvailable,
    setting: naSetting,
    decide: naDecide,
    askEl: naAskEl,
    suggest: naSuggest,
  };

  // Proof of work for THIS note. The draft's own rung if it carries one, otherwise the
  // account's standing setting, and never written back to Settings either way: the button
  // in the editor is a decision about this post, not about the account.
  let powForThisPost = { on: false, bits: SC.POW_DEFAULT_BITS };
  let repaintPow = () => {};
  async function seedPow(saved) {
    if (saved && saved.pow && typeof saved.pow.bits === 'number') {
      return { on: !!saved.pow.on, bits: saved.pow.bits };
    }
    return composer.powSetting(activePostPubkey());
  }

  const composer = SC.installComposer({
    NT,
    // Said when the account's own Blossom servers took none of a file and nostr.build did.
    onUploadFallback: (message) => toast(message, 'info'),
    // Upload decisions into the bug menu’s Debug log (unpacked builds only).
    devLog: (level, msg, data) => { call({ type: 'SIDECAR_UPLOAD_LOG', level, msg, data }).catch(() => {}); },
    applyAvatar,
    cachedProfile,
    cacheProfile,
    fetchPreviewProfile,
    getFollowList,
    cachedFollowList: () => followCache,
    // The relay reads the preview and the uploader make, answered by this page's own
    // pool. The core never learns which sockets it is using, which is the whole reason
    // the panel could keep its reconnect handling and its auth and this page could not
    // accidentally inherit them.
    call,
    poolGet: (relays, filter, params) => pool().get(relays, filter, params),
    poolQuerySync: (relays, filter, params) => pool().querySync(relays, filter, params),
    relayUrls,
    activePubkey: () => state.activePubkey,
    ownAccounts: () => (state && state.accounts) || [],
    onUploadNotice: (message) => toast(message, 'info'),
    // How Memeify reads a linked picture: the core's own guarded fetch. A page embedding the
    // composer elsewhere passes its own (a same-origin proxy); the bytes are checked either way.
    fetchRemoteImage: (url) => SC.fetchRemoteImageForMemeify(url),
    // Settings → Reduce motion. The countdown's digits re-enter per glyph, which is
    // exactly the kind of thing that setting is for.
    reduceBalanceMotion: () => reduceMotion,
    naAskEl: na.askEl,
    naAvailable: na.available,
    naDecide: na.decide,
    naSetting: na.setting,
    naSuggest: na.suggest,
    loadNetwork,
    inNetwork,
    nip05: window.SidecarNip05,
    noteActivity: () => { chrome.runtime.sendMessage({ type: 'SIDECAR_ACTIVITY' }).catch(() => {}); },
    shortNpub,
  });
  // The article and recipe forms (longform.js) upload through the same path as an
  // attachment: the account's Blossom servers, then nostr.build.
  window.SidecarComposeUpload = (file) => composer.uploadMedia(file, activePostPubkey());
  // And they reach the Saved drafts list: back to the editor from it, and a repaint of the
  // folder's count when one of theirs is saved or cleared.
  window.SidecarComposeDrafts = { back: () => showTab('write'), repaint: () => paintSavedDrafts() };

  // ---- the draft, shared with the panel ----
  function loadDraft() {
    return call({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })
      .then((all) => (all && all[dkey]) || null)
      .catch(() => null);
  }
  async function persistDraft() {
    const seq = editSeq; // what this write holds: every edit made before it started
    // A TAB ON ITS RECEIPT HAS NO DRAFT TO KEEP. Its draft is empty, and an empty one
    // deletes the slot below, which is the slot the panel may just have written for the
    // next reply to the same note. visibilitychange and beforeunload both land here.
    if (receiptShown) return;
    const all = (await call({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })) || {};
    // A quote opened over the page and left untouched is not a draft worth listing.
    if (typeof overlayQuote !== 'undefined' && overlayQuote && !SC.draftHasWork(draft)) {
      if (all[dkey]) {
        delete all[dkey];
        await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
      }
      savedSeq = Math.max(savedSeq, seq);
      return;
    }
    // Media counts as content on its own: an upload with no words yet is still work, and
    // dropping it because the caption had not been written is the kind of thing that makes
    // a draft store worse than none.
    const hasContent = !!((draft.text && draft.text.trim()) || (draft.media && draft.media.length)
      || (draft.poll && draft.poll.options && draft.poll.options.some((o) => o.trim())));
    if (hasContent) {
      all[dkey] = { ...(all[dkey] || {}), text: draft.text, media: draft.media, savedAt: Date.now() };
      // The panel's Memeify handoff is read once, as this tab opens the draft.
      delete all[dkey].memeifyOpen;
      // Written back on every save. The spread above preserves it when it is already
      // there, but a slot this tab created from scratch would otherwise hold a reply
      // with no target, and the panel would reopen it as a plain note.
      if (replyTo) all[dkey].replyTo = replyTo;
      if (draft.poll) all[dkey].poll = draft.poll;
      else if (all[dkey]) delete all[dkey].poll;
      // The difficulty travels with the note, the same as the text does, so cancelling out
      // of this tab and reopening the panel's composer finds the rung still chosen.
      if (draft.pow) all[dkey].pow = draft.pow;
      if (draft.sensitive) all[dkey].sensitive = true;
      else if (all[dkey]) delete all[dkey].sensitive;
      const postAs = typeof postPubkey !== 'undefined' ? postPubkey : null;
      if (postAs && state && postAs !== state.activePubkey) all[dkey].postAs = postAs;
      else if (all[dkey]) delete all[dkey].postAs;
    }
    // A REPLY WITH NOTHING TYPED YET STILL KEEPS ITS SLOT, because the slot is where the
    // target lives and the target is the one thing here that cannot be reconstructed.
    // Deleting it on the first save of an untouched reply is the same shape of bug the
    // panel's handoff had: reload the tab and the parent note is simply gone.
    else if (replyTo) {
      all[dkey] = { ...(all[dkey] || {}), text: '', media: [], replyTo, savedAt: Date.now() };
    }
    else delete all[dkey];
    await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
    savedSeq = Math.max(savedSeq, seq);
  }
  // SAVED, SAID. The draft is written about 0.4s after typing stops, and nothing on screen used
  // to say so. "Saved" appears after a write lands and stays while typing goes on (the next
  // write is a moment away), so it never flickers; a write that fails says so instead, which
  // is the case that matters: the text then exists only in this window.
  let savedState = '';
  // Paints the outcome of a save and swallows its failure, as the callers always did.
  function noteSaved(p) {
    return p.then(() => paintSaved(SC.draftHasContent(draft) ? 'saved' : ''), () => paintSaved('failed'));
  }
  function paintSaved(next) {
    if (next === savedState) return;
    savedState = next;
    SC.paintSavedState($('compose-saved'), next, !!(state && state.locked));
  }
  // EDITS COUNTED, WRITES COUNTED. A tab whose last edit has been written holds nothing the
  // store does not, so the saves that happen on their own (the tab hidden or closing, the
  // unlock, the close box) write nothing then. They used to write the draft every time, and a
  // draft posted or deleted in the panel while this tab sat open untouched came back the
  // moment you switched away from it, one tap from going out twice.
  let editSeq = 0, savedSeq = 0;
  function scheduleSave() {
    editSeq++;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; noteSaved(persistDraft()); }, 400);
  }
  // Write now rather than at the end of the debounce, and drop the pending one so the two
  // cannot race to put different text in the same slot.
  function flushDraft() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    return noteSaved(persistDraft());
  }
  // Only what is not yet written: for the saves nobody asked for (see editSeq).
  function flushUnsaved() {
    if (!saveTimer && editSeq === savedSeq) return Promise.resolve();
    return flushDraft();
  }

  // ---- the store is locked, and this page can do nothing about it ----
  //
  // NO BUTTON, because there is nothing behind one. chrome.sidePanel.open was the obvious
  // candidate and it does not work from here: the API wants a user gesture and declines
  // the click on an extension tab page, so an Unlock button did nothing at all when
  // pressed. A control that lies about being a control is worse than the sentence it
  // replaced.
  //
  // And no PIN field either. SIDECAR_UNLOCK enumerates its callers in a comment because
  // the throttle and the 21st-strike wipe are enforced behind it; a fourth surface taking
  // a PIN deserves a security look rather than a paragraph in a layout commit.
  //
  // So: the Post button says what is needed and is inert, and the status line beside it
  // says why. One statement, twice as honest as the banner and a dead button were.
  function paintLocked() {
    paintPostButton();
    const status = $('compose-status');
    if (posting) return; // it is mid-flight and has something more urgent to say
    status.textContent = (state && state.locked) ? t('Sidecar is locked.') : '';
  }

  // THE DRAFT SLOT THIS TAB OWNS. A reply lives in its own slot, keyed by the note it
  // answers, exactly as the panel keys it: one account can hold a plain draft and a
  // reply to each of several notes at once, and they must not overwrite each other.
  // Mirrors draftKey() in sidepanel.js; pinned to it by test.
  // THE POLL TAB HAS A SLOT OF ITS OWN (SC.pollSlotKey), beside the note's: a poll and a
  // note are written separately, and moving between the tabs moves between the two drafts.
  function slotFor(pubkey) {
    if (typeof overlayNote !== 'undefined' && overlayNote) return pubkey + '|n:' + overlayNote;
    return replyId ? pubkey + '|r:' + replyId : pollSlot ? SC.pollSlotKey(pubkey) : pubkey;
  }
  // The address names the slot, so a reload opens the draft on screen: ?reply=<id> for a
  // reply, ?poll for the poll.
  function addressFor() {
    return location.pathname + (replyId ? '?reply=' + replyId : pollSlot ? '?poll' : '');
  }
  // The poll a slot loads with: the poll slot always holds one, a fresh one if nothing was
  // saved, and every other slot none.
  function pollFrom(saved) {
    return pollSlot ? ((saved && saved.poll) || SC.newPollDraft()) : null;
  }
  // A NOTE STILL HOLDING A POLL, saved before the poll had its own slot: it moves there (or
  // aside, when a poll is already in progress), and this tab follows it to the Poll tab, which
  // is where it was being written. Not while the panel has the note open: its next autosave
  // would put it back.
  async function settleNoteSlot() {
    if (replyId || pollSlot || !state || !state.activePubkey) return;
    const pubkey = state.activePubkey;
    const all = await readAllDrafts();
    if (!all[pubkey] || !all[pubkey].poll) return;
    if ((await draftOpenInPanel()) === pubkey) return;
    const res = SC.movePollOutOfNote(all, pubkey, Date.now());
    if (!res) return;
    await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
    if (res.moved) {
      pollSlot = true;
      try { history.replaceState(null, '', addressFor()); } catch (_) {}
    } else if (res.shelved) toast(t('Your draft is in Saved drafts.'), 'success');
  }

  // A quote written over a page and opened in a tab arrives as ?note=<time>, the note set aside
  // under that time. It takes the note slot, and what was there goes aside in its place.
  async function takeHandedNote() {
    const at = new URLSearchParams(location.search).get('note') || '';
    if (!/^\d{1,16}$/.test(at)) return;
    try { history.replaceState(null, '', addressFor()); } catch (_) {}
    const all = await readAllDrafts();
    const hadNote = SC.draftHasContent(all[state.activePubkey]);
    if (!SC.unshelveNoteDraft(all, state.activePubkey, state.activePubkey + '|n:' + at, Date.now())) return;
    await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
    if (hadNote) toast(t('Your draft is in Saved drafts.'), 'success');
  }

  // Which note this tab is answering. Seeded from the URL it was opened with and
  // REASSIGNABLE, because an already-open tab cannot be navigated to a new one: doing
  // that needs the "tabs" permission, which this extension deliberately does not ask
  // for, and chrome.tabs.update fails silently without it. So the panel sends a message
  // and the tab re-keys itself instead. `let`, not `const`, for exactly that.
  let replyId = (() => {
    try {
      const v = new URLSearchParams(location.search).get('reply') || '';
      // A draft key is built from this, so it has to be a note id and nothing else.
      return /^[0-9a-f]{64}$/i.test(v) ? v.toLowerCase() : null;
    } catch (_) { return null; }
  })();
  // Whether this tab is on the poll's own draft: ?poll from a reload, #poll from the panel
  // opening a poll here. A reply is never a poll.
  let pollSlot = (() => {
    try { return !replyId && (new URLSearchParams(location.search).has('poll') || location.hash === '#poll'); } catch (_) { return false; }
  })();

  // The note being answered, drawn above the tabs. Deliberately NOT the panel's
  // buildReplyBlock: that one reaches for five panel-only helpers, and what this needs
  // is a face, a name and the text, all of which this file already knows how to get.
  // "kind 1" or "kind 1111" in small print beside the label. The dev selector can choose
  // the kind instead of inheriting it, so it repaints this too: a label that said kind 1
  // over a kind 1111 reply would be worse than none.
  // Reply to any event chose this reply's kind: true only for the event it was chosen for.
  function devKindChosenFor(target) {
    return devOn.reply && !!target && !!devKindFor && devKindFor === target.id;
  }

  function paintReplyKind() {
    const el = document.querySelector('#compose-reply-target .reply-target-kind');
    if (!el || !replyTo) return;
    const kind = devBuild && devKind && (devOn.kind || devKindChosenFor(replyTo)) ? devKind : SC.replyKind(replyTo);
    el.textContent = t('kind {{kind}}', { kind });
  }

  // THE EDITOR'S PROMPT SAYS WHAT IS BEING WRITTEN: a reply, a poll's question (the words
  // above its options are what people vote on), or a note. Painted from paintReplyTarget and
  // from paintCount, which every change to the poll already goes through.
  function paintPrompt() {
    if (!editorApi || !editorApi.editor) return;
    editorApi.editor.dataset.placeholder = replyTo ? t('Write your reply…')
      : draft.poll ? t('Ask your question…') : t('What’s on your mind?');
  }
  function paintReplyTarget() {
    // The dev controls depend on whether this is a reply, and every path that changes
    // that comes through here.
    paintDevControls();
    if (replyTo) replyRelayHints(replyTo).catch(() => {}); // warm the hint for Post
    // A REPLY SAYS SO IN THREE PLACES, not one: the quote's label below, the editor's
    // placeholder and the button. The tab used to say "Post" and "What's on your mind?"
    // over an answered note, which is how a reply got mistaken for a new one. A tab that
    // lost its target below is still a new note, and says so by keeping all three plain.
    paintPrompt();
    paintPostButton();
    const box = document.getElementById('compose-reply-target');
    if (!box) return;
    box.innerHTML = '';

    // IT SAYS SO WHEN IT CANNOT FIND WHAT IT WAS SENT TO ANSWER.
    //
    // This tab is only ever given a ?reply= by the panel pressing Expand on a reply, so
    // an id with no draft behind it means the handoff did not arrive. Silence there is
    // what made this so hard to place: the tab looked like an ordinary new note, which
    // is also exactly what it looks like when nothing is wrong, so there was no way to
    // tell a broken handoff from a tab somebody opened themselves.
    //
    // Not dev-only. A user who presses Expand and gets a blank note needs to know their
    // reply is not attached to anything, before they write it and post it as a note.
    if (!replyTo && replyId) {
      box.classList.remove('hidden');
      box.classList.add('reply-target-lost');
      box.append(
        h('div', { className: 'reply-target-name', textContent: t('The note you were answering could not be loaded') }),
        h('div', { className: 'reply-target-body', textContent:
          t('This will post as a new note, not a reply. Close this tab and reply from the panel instead.') }),
        h('div', { className: 'reply-target-body reply-target-dbg', textContent: 'slot ' + dkey }),
      );
      return;
    }

    if (!replyTo) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    box.classList.remove('reply-target-lost');

    const canQuote = SC.switchablePost(replyTo) && SC.replyTargetEntity(replyTo, NT.nip19);
    box.append(h('div', { className: 'reply-target-label' }, [
      canQuote ? SC.buildModeSwitch(t('Replying to'), t('Quote instead'), () => switchMode())
        : h('span', { textContent: t('Replying to') }),
      h('span', { className: 'reply-target-kind' }),
    ]));
    paintReplyKind();
    const av = h('span', { className: 'avatar reply-target-av' });
    applyAvatar(av, null);
    const name = h('span', { className: 'reply-target-name', textContent: t('Loading…') });
    box.append(h('div', { className: 'reply-target-who' }, [av, name]));

    const body = h('div', { className: 'reply-target-body' });
    // NO CAP HERE. The panel truncates at 240 because it has 360px to work with; this
    // tab is the room the panel does not have, so the note it is answering is shown
    // whole and the CSS lets it scroll if it is very long.
    // composer.renderNoteText, NOT SC.renderNoteText. It is returned by installComposer,
    // not exported on the core: the core's own comment says so, listing "a reply's
    // context strip" among the callers. SC.renderNoteText is undefined, and calling it
    // throws mid-paint with the page half built.
    composer.renderNoteText(body, replyTo.content || '', Infinity);
    SC.makeMediaExpandable(box, body);
    box.append(body);
    box.classList.add('is-open');

    // THE WAY TO THE THREAD, as the panel's reply block has it: the conversation around
    // the note is the client's to show. A link rather than the panel's openInClient,
    // because this page is already a tab and a new one beside it is where it belongs.
    // Skipped in page-overlay mode, where the user is already sitting on the client tab.
    // The posting account's client, since each account can choose its own.
    const entity = SC.replyTargetEntity(replyTo, NT.nip19);
    if (entity && !isOverlay) {
      // The row goes in now and fills when settings arrive, so a repaint in between
      // (which empties the box) leaves the old row detached instead of adding a second.
      const foot = h('div', { className: 'reply-target-foot' });
      box.append(foot);
      call({ type: 'SIDECAR_GET_SETTINGS' }).then((settings) => {
        if (!foot.isConnected) return;
        const client = composer.resolveClient(settings, activePostPubkey());
        const open = h('a', { className: 'reply-target-open', href: client.url(entity), target: '_blank', rel: 'noreferrer noopener' });
        // The name in a box of its own, so a long one is cut at its end (core).
        SC.fillOpenInClient(open, client.label);
        foot.append(open);
      }).catch(() => {});
    }

    fetchPreviewProfile(replyTo.pubkey).then((p) => {
      if (!box.isConnected) return;
      if (p && p.name) name.textContent = p.name;
      // Same fallback the mention resolver two hundred lines down already uses, rather
      // than SC.shortNpub, which the core passes in as a dep and does not export.
      else {
        try { name.textContent = shortNpub(NT.nip19.npubEncode(replyTo.pubkey)); }
        catch (_) { name.textContent = replyTo.pubkey.slice(0, 10) + '\u2026'; }
      }
      if (p && p.picture) applyAvatar(av, p);
    }).catch(() => {});
  }

  // ---- the dev-build composer fixtures, as the panel has them ----
  //
  // Dev tools in the panel switches on three authoring aids: an event kind other than
  // the one a reply would take, p tags the text never mentions, and a reply to any event
  // by id. This tab has the same three, under the same switches, from the same
  // composer-core functions, so an event authored here is the event the panel would
  // have made. Dev builds only: a store build never draws them, whatever a setting says.
  let devBuild = false;
  const devBuildReady = (async () => {
    try {
      if (typeof browser !== 'undefined' && browser.management) {
        devBuild = (await browser.management.getSelf()).installType === 'development';
      } else {
        devBuild = !chrome.runtime.getManifest().update_url;
      }
    } catch (_) { devBuild = false; }
  })();
  const devOn = { kind: false, silent: false, reply: false }; // the switches, read at boot
  let devKind = 0;          // 0 is Automatic: the kind a reply would take anyway
  let devReplyKind = 0;     // Reply to any event's choice, kept across repaints of its row
  let devKindFor = '';      // the event that choice was made for: it holds for that reply only
  let devSilentText = '';   // kept across repaints, which rebuild the field
  let devReplyField = null; // the reply-by-id field, so Post can see an id left in it

  async function initDevControls(settings) {
    await devBuildReady;
    if (!devBuild) return;
    devOn.kind = settings?.devComposerKinds === true;
    devOn.silent = settings?.devSilentTags === true;
    devOn.reply = settings?.devReplyById === true;
    paintDevControls();
  }

  function paintDevControls() {
    const box = document.getElementById('compose-dev');
    if (!box) return;
    box.innerHTML = '';
    if (!devBuild) { box.classList.add('hidden'); return; }
    // A comment needs something to comment on, so 1111 goes back to Automatic when the
    // reply does.
    if (!replyTo && devKind === SC.WEB_COMMENT_KIND) devKind = 0;
    const parts = [];
    if (devOn.kind) parts.push(buildDevKindSelector());
    if (devOn.silent) parts.push(buildDevSilentTags());
    if (devOn.reply && !replyTo) parts.push(buildDevReplyTo());
    box.append(...parts);
    box.classList.toggle('hidden', !parts.length);
  }

  function buildDevKindSelector() {
    const select = h('select', { id: 'compose-dev-kind' });
    select.append(
      h('option', { value: '0', textContent: t('Automatic') }),
      h('option', { value: '1', textContent: t('Kind 1 — note') }),
      h('option', { value: '1111', textContent: t('Kind 1111 — comment'), disabled: !replyTo }),
    );
    select.value = String(devKind);
    select.disabled = !!draft.poll;
    const hint = h('p', { className: 'hint' });
    const paint = () => {
      hint.textContent = draft.poll ? t('Polls use their own event kind.')
        : !replyTo ? t('Start with a note, then choose either kind when replying.')
        : devKind === 1 && replyTo.kind === SC.WEB_COMMENT_KIND
        ? t('Nonstandard demo reply: kind 1 answering kind 1111. Some clients may not show it.')
        : t('Dev build only. Automatic preserves the kind of the event you answer.');
    };
    select.addEventListener('change', () => { devKind = Number(select.value); paint(); paintReplyKind(); });
    paint();
    return h('div', { className: 'compose-dev-kind' }, [
      h('label', { htmlFor: 'compose-dev-kind', textContent: t('Demo event kind') }), select, hint,
    ]);
  }

  function buildDevSilentTags() {
    const field = h('input', {
      type: 'text', id: 'compose-dev-silent', className: 'status-input',
      placeholder: t('npub1… or hex, space separated'), value: devSilentText,
    });
    const hint = h('p', { className: 'hint' });
    const paint = () => {
      const n = SC.parseSilentTags(field.value, NT).length;
      hint.textContent = !field.value.trim()
        ? t('Dev build only. Adds a p tag with no mention in the text.')
        : n === 0 ? t('Nothing readable here yet. npub1… or 64 hex characters.')
        : tn('{{count}} key will be tagged, invisibly.', '{{count}} keys will be tagged, invisibly.', n);
    };
    field.addEventListener('input', () => { devSilentText = field.value; paint(); });
    paint();
    return h('div', { className: 'compose-dev-kind' }, [
      h('label', { htmlFor: 'compose-dev-silent', textContent: t('Silent p tags') }), field, hint,
    ]);
  }

  async function devAuthorOf(id) {
    const ev = await pool().get(await relayUrls(false), { ids: [id] }).catch(() => null);
    return ev && ev.id === id ? ev.pubkey : null;
  }

  // REPLY TO ANY EVENT. The event goes into that reply's own draft slot, with the text
  // already typed, and the tab switches to it the way it switches to any draft, so the
  // target, the slot and Post are the ordinary reply's. The note draft is emptied, so the
  // words live in one draft, not two.
  function buildDevReplyTo() {
    const field = h('input', {
      type: 'text', id: 'compose-dev-reply', className: 'status-input',
      placeholder: t('note1…, nevent1… or hex'),
    });
    // Rule 2 of the narrow-panel rules: a button with words takes its own row.
    const go = h('button', { type: 'button', className: 'secondary', textContent: t('Reply to this event') });
    const hint = h('p', { className: 'hint', textContent: t('Dev build only. Paste an ID, or type one and press Enter.') });
    devReplyField = field;
    // THE REPLY'S KIND, chosen before the event loads, as in the panel.
    const kindSelect = h('select', { id: 'compose-dev-reply-kind' });
    kindSelect.append(
      h('option', { value: '0', textContent: t('Automatic') }),
      h('option', { value: '1', textContent: t('Kind 1 — note') }),
      h('option', { value: '1111', textContent: t('Kind 1111 — comment') }),
    );
    kindSelect.value = String(devReplyKind);
    kindSelect.addEventListener('change', () => { devReplyKind = Number(kindSelect.value) || 0; });
    const load = async () => {
      if (busy() || go.disabled) return;
      const ref = SC.parseEventRef(field.value, NT);
      if (!ref) { hint.textContent = t('Not an event ID. Use note1…, nevent1… or 64 hex characters.'); return; }
      if ((draft.media || []).length || draft.poll) {
        hint.textContent = t('Load the event before adding media or a poll.');
        return;
      }
      go.disabled = true;
      hint.textContent = t('Looking for the event…');
      const ev = await SC.fetchEventRef(ref, {
        ownRelays: () => relayUrls(false),
        outboxOf,
        get: (relays, filter) => pool().get(relays, filter),
      });
      if (!ev) {
        go.disabled = false;
        hint.textContent = t('No relay returned that event.');
        return;
      }
      const text = draft.text || '';
      draft.text = '';
      await flushDraft(); // an empty note draft is deleted, so the text is only in the reply
      const target = { id: ev.id, pubkey: ev.pubkey, kind: ev.kind, tags: ev.tags, content: ev.content };
      const key = state.activePubkey + '|r:' + ev.id; // slotFor's shape for a reply
      const all = (await call({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })) || {};
      const prior = all[key];
      // A reply to this event already being written keeps its own words; this one's are
      // added after them rather than written over them.
      const kept = (prior && prior.text && prior.text.trim()) ? prior.text + (text.trim() ? '\n\n' + text : '') : text;
      all[key] = { ...(prior || {}), text: kept, media: (prior && prior.media) || [], replyTo: target, savedAt: Date.now() };
      await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
      await switchToDraft(ev.id);
      // The chosen kind follows the reply it was chosen for, and only that one.
      devKind = devReplyKind;
      devKindFor = devReplyKind ? ev.id : '';
      paintDevControls();
      paintReplyKind();
    };
    go.addEventListener('click', load);
    // A paste or Enter loads the id; Post refuses while an unloaded one is in the field.
    field.addEventListener('paste', () => setTimeout(() => { if (SC.parseEventRef(field.value, NT)) load(); }, 0));
    field.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); load(); } });
    return h('details', { className: 'compose-dev-reply-details' }, [
      h('summary', { className: 'compose-dev-reply-summary', textContent: t('Reply to an event') }),
      h('div', { className: 'compose-dev-kind compose-dev-reply' }, [
        h('label', { htmlFor: 'compose-dev-reply', textContent: t('Reply to an event') }), field,
        h('label', { htmlFor: 'compose-dev-reply-kind', textContent: t('Demo event kind') }), kindSelect, go, hint,
      ]),
    ]);
  }

  // ---- the other drafts, one tap away ----
  //
  // A reply in progress used to hide the note you were writing, and the only way back was
  // through the panel. "Saved drafts" sits at the far end of the Write / Preview row and
  // lists every other draft this account holds, built by composer-core so the panel's
  // list is the same one. A tap does what the panel's switch message does: what is on
  // screen goes back to its own slot first, then the key moves. No "New note" entry: a
  // reply is a reply, and a new note starts from the panel's button.
  const draftHasContent = SC.draftHasContent;
  function busy() { return posting || mining || !!countdown; }
  // Repaints the corner's way back to the panel (wirePopin); a no-op until it is wired.
  let syncPopin = () => {};

  async function readAllDrafts() {
    try { return (await call({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })) || {}; }
    catch (_) { return {}; }
  }

  // NOT THE DRAFT THE PANEL HAS OPEN. Listed here it could be deleted while the panel
  // is writing it, and the panel's next autosave would put it straight back. The panel
  // leaves its key in session storage; it is believed only while a side panel is open,
  // so one closed without tidying up cannot hide a draft. A browser without
  // getContexts lists everything, which is how this worked before.
  async function draftOpenInPanel() {
    try {
      if (!chrome.runtime.getContexts || !chrome.storage.session) return null;
      const panels = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] });
      if (!panels || !panels.length) return null;
      const got = await chrome.storage.session.get('sidecar_panel_compose');
      return (got && got.sidecar_panel_compose) || null;
    } catch (_) { return null; }
  }

  // The folder, its count, and the list if it is the one showing. Called whenever the set
  // of drafts could have changed: a switch, an account change, a post, coming back.
  //
  // THE FOLDER IS UP WITH NO DRAFTS TOO, its count left off: Saved drafts is also where
  // drafts kept on relays are read back and this one is saved to them (NIP-37).
  //
  // THE LAST CALL PAINTS, AND IT READS THE LIST AS IT IS THEN. Picking a draft repaints
  // while the list is still up and again on the way back to the editor; the first one,
  // finishing after the second, hid the folder for good.
  // Whether Saved drafts was opened straight from the panel's compose menu, with no visit to
  // the composer since: its way out then says Go to composer, not Back.
  let listFirst = false;
  let savedDraftsPaint = 0;
  async function paintSavedDrafts() {
    const btn = $('compose-drafts-btn');
    if (!btn || !state || !state.activePubkey) return;
    const paint = ++savedDraftsPaint;
    const pane = $('compose-drafts-pane');
    // The draft on screen is listed too, so it goes to the store first.
    if (!pane.classList.contains('hidden')) await flushDraft();
    const inPanel = await draftOpenInPanel();
    // Notes set aside come back through the note slot, so while the panel is writing it
    // they are the panel's to bring back, the same as the note itself.
    const others = SC.otherDraftEntries(await readAllDrafts(), state.activePubkey, dkey)
      .filter((e) => e.key !== inPanel && !(e.shelved && inPanel === state.activePubkey));
    if (window.SidecarLongform) await window.SidecarLongform.syncKept();
    if (paint !== savedDraftsPaint) return;
    const listing = !pane.classList.contains('hidden');
    // Not while the list is up: the list is what it opens, and "Back to composer" is
    // the way out of it, as in the panel.
    btn.classList.toggle('hidden', listing || receiptShown);
    // Articles and recipes waiting in their own tabs count too (longform.js keeps them).
    const waiting = others.length + (window.SidecarLongform ? window.SidecarLongform.waitingCount() : 0);
    $('compose-drafts-count').textContent = waiting ? I18N.fmtNum(waiting) : '';
    $('compose-drafts-count').classList.toggle('hidden', !waiting);
    // Said in words, because the count is the button's only text and would otherwise be
    // its whole name to a screen reader: "2".
    btn.setAttribute('aria-label', tn('{{count}} saved draft', '{{count}} saved drafts', waiting));
    if (!listing) return;
    const pubkey = state.activePubkey;
    const all = await readAllDrafts();
    if (paint !== savedDraftsPaint) return;
    const entries = others.slice();
    // THE DRAFT ON SCREEN FIRST, as "Open now", for Save to relays; a tap goes back to it.
    if (all[dkey] && draftHasContent(all[dkey])) {
      // "Open now" only while the Note tab is up: from the Article or Recipe tab the note is
      // not what is on screen, and two rows both saying so was the confusion.
      const inNote = !window.SidecarLongform || window.SidecarLongform.state.mode === 'note';
      entries.unshift({ key: dkey, draft: all[dkey], current: true, reply: !!replyTo, replyId,
        openLabel: inNote ? null : (all[dkey].savedAt ? SC.relTime(all[dkey].savedAt) : '') });
    }
    pane.innerHTML = '';
    // "Go", not "Back", when the list is where this started: opened from the panel's compose
    // menu, there is no composer behind it to go back to.
    const back = h('button', { className: 'secondary drafts-back compose-drafts-back', type: 'button' }, [icon('feather'), h('span', { textContent: listFirst ? t('Go to composer') : t('Back to composer') })]);
    back.addEventListener('click', () => showTab('write'));
    const nameFor = (pk) => fetchPreviewProfile(pk).then((p) => (p && p.name) || null);
    const relayPane = SC.buildRelayDraftsPane({
      relays: relayDrafts, pubkey, localDrafts: all, nameFor,
      // The draft on screen here, and the one the panel is writing.
      openKeys: [dkey, inPanel],
      setupRelays: () => targetRelays(pubkey),
      notify: toast,
      onChanged: () => paintSavedDrafts(),
      // Not into the slot the panel is writing: its next autosave would put its own back.
      canOpen: (item) => {
        const want = item.draft.replyTo ? pubkey + '|r:' + item.draft.replyTo.id : pubkey;
        return inPanel === want ? t('That draft is open in the side panel.') : null;
      },
      onOpen: (res) => openAdopted(res),
      // A recipe or an article opens in its own tab, whose form keeps its own drafts.
      localLongform: window.SidecarLongform ? window.SidecarLongform.stored() : null,
      onOpenLongform: window.SidecarLongform ? (item) => (busy() ? null : window.SidecarLongform.openRelayDraft(item)) : null,
    });
    pane.append(h('h3', { className: 'compose-drafts-title', textContent: t('Saved drafts') }));
    const meter = SC.buildShelfMeter(SC.shelfCount(all, pubkey));
    if (meter) pane.append(meter);
    pane.append(entries.length ? SC.buildSavedDraftList({
      entries,
      localHeading: true,
      nameFor,
      onPick: (entry) => (entry.shelved ? unshelve(entry.key) : switchToDraft(entry.replyId, entry.poll)),
      onCurrent: () => showTab('write'),
      onSave: async (entry) => {
        await relayPane.saveEntry(entry);
        // The draft on screen holds its own copy of the slots: the pictures that just went up
        // take their URLs there too, or its next save would put the staged ones back.
        if (entry.current && await SC.resolveUploadedMedia(draft.media)) { await flushDraft(); renderThumbs(); }
      },
      onDelete: async (entry) => {
        // A pending save writes the whole store back, so it lands first rather than
        // putting the deleted draft back a moment later.
        await flushDraft();
        const now = await readAllDrafts();
        const removed = now[entry.key];
        delete now[entry.key];
        await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: now });
        relayDrafts.forget(pubkey, removed);
        if (removed) SC.discardStaged(removed.media);
        toast(t('Draft deleted.'), 'success');
        paintSavedDrafts();
      },
      onDiscard: () => discardOpenDraft(),
    }) : (window.SidecarLongform && window.SidecarLongform.waitingCount(true) ? ''
      : h('p', { className: 'hint', textContent: t('No saved drafts in this browser.') })));
    // Articles and recipes, each opening in its own tab: their drafts are kept apart from
    // the note's, so they are listed apart too.
    if (window.SidecarLongform) pane.append(window.SidecarLongform.draftsSection((it) => relayPane.saveLongform(it)));
    pane.append(relayPane.el);
    const newBtn = h('button', { className: 'secondary drafts-new compose-drafts-new', type: 'button' }, [icon('plus'), h('span', { textContent: t('New draft') })]);
    newBtn.addEventListener('click', () => newDraft());
    pane.append(newBtn, back);
  }

  // NEW DRAFT, from Saved drafts: the note in progress goes aside there and an empty note
  // opens. A reply on screen keeps its own slot (it was flushed when the list was drawn),
  // so starting a note never touches it. Not while the panel is writing the note, whose
  // next autosave would put it straight back, and not past the shelf's limit.
  // `text`: words the new note opens with (On this day, sent from the panel).
  async function newDraft(text = '') {
    if (busy()) return;
    const pubkey = state.activePubkey;
    if (await draftOpenInPanel() === pubkey) { toast(t('That draft is open in the side panel.'), 'info'); return; }
    await flushDraft();
    const all = await readAllDrafts();
    const res = SC.startNewNote(all, pubkey, Date.now());
    if (res.refused) { toast(t('Saved drafts is full. Delete a note to start another.'), 'error'); return; }
    if (text.trim()) all[pubkey] = { text, media: [], savedAt: Date.now() };
    await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
    replyId = null;
    pollSlot = false;
    try { history.replaceState(null, '', addressFor()); } catch (_) {}
    await reopenDraft();
    showTab('write');
    if (res.key) toast(t('Your draft is in Saved drafts.'), 'success');
  }

  // THE DRAFT ON SCREEN, THROWN AWAY from its row in Saved drafts. The editor is cleared
  // with the stored copy, or its next save would write the text straight back. A reply
  // goes with its target, and the tab returns to the account's note, as after a post.
  async function discardOpenDraft() {
    if (busy()) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const pubkey = state.activePubkey;
    const now = await readAllDrafts();
    const removed = now[dkey];
    delete now[dkey];
    await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: now });
    if (removed) relayDrafts.forget(pubkey, removed);
    // The pictures waiting in this browser, from the store's copy and the one on screen.
    SC.discardStaged([...((removed && removed.media) || []), ...(draft.media || [])]);
    if (replyId) {
      replyId = null;
      try { history.replaceState(null, '', addressFor()); } catch (_) {}
    }
    await reopenDraft();
    paintSaved('');
    toast(t('Draft discarded.'), 'success');
  }

  // A draft read back from the relays, now in the store (relayDrafts.adopt): this tab
  // moves to its slot the way a pick does. What was on screen was flushed before the list
  // was drawn, and adopt set a note in the note slot aside rather than writing over it.
  async function openAdopted(res) {
    if (busy()) return;
    const leavingReply = !!replyTo && draftHasContent(draft);
    replyId = res.replyTo ? res.replyTo.id : null;
    pollSlot = false; // drafts on relays are notes and replies
    try { history.replaceState(null, '', addressFor()); } catch (_) {}
    await reopenDraft();
    showTab('write');
    if (res.shelved) toast(t('Your draft is in Saved drafts.'), 'success');
    else if (leavingReply) toast(t('Your reply is saved.'), 'info');
  }

  // A QUOTE TAPPED IN THE PANEL while this tab holds the note. The note being written may
  // have nothing to do with the one just chosen, so it is set aside under Saved drafts
  // (shelveNoteDraft) and the quote opens here in a fresh note. A draft holding nothing
  // but an older quote has nothing to keep, and the new quote takes its place.
  // The reference is rebuilt into an entry the same way a paste is, so only a lone
  // note1/nevent1/naddr reference gets in. Not while posting, not onto the receipt, and
  // not into a reply: the panel sends this only when the tab is on the note.
  async function takeQuote(ref, post) {
    if (busy() || receiptShown || replyId) return;
    const found = SC.quoteEntriesFromPaste(typeof ref === 'string' ? ref : '', [])[0];
    if (!found) return;
    // Its post comes with it from Quote with Sidecar, so the quote can be made a reply.
    const entry = post && 'nostr:' + SC.replyTargetEntity(post, NT.nip19) === found.quote
      ? SC.quoteEntryFor(found.quote, post) : found;
    if (pollSlot) await switchToDraft(null, false); // a quote is a note: the poll keeps its own draft
    if (!SC.draftHasWork(draft)) {
      const placed = SC.placeQuote(draft.media, entry);
      if (!placed.change) return;
      draft.media = placed.media;
      closeAltEditor(false); // the row may be editing the slot that just changed
      scheduleSave();
      paintCount();
      renderThumbs();
      showTab('write');
      return;
    }
    await flushDraft();
    const all = await readAllDrafts();
    const kept = SC.shelveNoteDraft(all, dkey, Date.now());
    all[dkey] = { text: '', media: [entry], savedAt: Date.now() };
    await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
    await reopenDraft();
    showTab('write');
    if (kept) toast(t('Your draft is in Saved drafts.'), 'success');
  }

  // A composer tab writing the reply to `id`, seen from the one over a page.
  async function replyOpenInTab(id) {
    try {
      const base = chrome.runtime.getURL('compose.html');
      return (await chrome.runtime.getContexts({ contextTypes: ['TAB'] })).some((c) => {
        const u = new URL(c.documentUrl || 'about:blank');
        return u.origin + u.pathname === base && u.searchParams.get('reply') === id && u.hash !== '#done';
      });
    } catch (_) { return false; }
  }

  // THE REPLY MADE A QUOTE, OR THE QUOTE A REPLY, from the label above the post. The draft
  // moves to the slot of what it has become (SC.replyToQuote, SC.quoteToReply) and this page
  // follows it there. Not into a slot the panel or a tab is writing: its next autosave would
  // write over what was moved in.
  let switchingMode = false;
  async function switchMode() {
    if (busy() || receiptShown || switchingMode) return;
    switchingMode = true;
    try {
      closeAltEditor(); // its tail belongs to the draft that is moving
      const pubkey = state.activePubkey;
      const post = SC.switchablePost(replyTo || ((draft.media || []).find((m) => m && m.quote && m.post) || {}).post);
      if (!post) return;
      const toQuote = !!replyTo;
      const target = toQuote ? pubkey : pubkey + '|r:' + post.id;
      if (!(toQuote && isOverlay) && (await draftOpenInPanel()) === target) {
        toast(t('That draft is open in the side panel.'), 'info');
        return;
      }
      if (isOverlay && await replyOpenInTab(post.id)) { toast(t('Your draft is already open in a tab'), 'info'); return; }
      await flushDraft();
      // An overlay left open on the same reply would save its own copy back.
      if (!isOverlay && !toQuote) await call({ type: 'SIDECAR_CLOSE_REPLY_OVERLAY_FOR_SLOT', replyId: post.id }).catch(() => {});
      const all = (await call({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })) || {};
      const open = { ...draft, postAs: postPubkey && postPubkey !== pubkey ? postPubkey : null };
      const ref = 'nostr:' + SC.replyTargetEntity(post, NT.nip19);
      const res = toQuote ? SC.replyToQuote(all, pubkey, open, post, ref, Date.now(), isOverlay)
        : SC.quoteToReply(all, pubkey, dkey, open, Date.now());
      if (!res) return;
      await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
      replyId = toQuote ? null : post.id;
      if (isOverlay) {
        overlayIsQuote = toQuote;
        overlayQuote = toQuote ? SC.quoteEntryFor(ref, post) : null;
        overlayNote = toQuote ? res.note : null;
        overlayReplyTarget = toQuote ? null : post;
        call({ type: 'SIDECAR_REGISTER_REPLY_OVERLAY_SLOT', replyId, note: overlayNote }).catch(() => {});
      } else {
        try { history.replaceState(null, '', addressFor()); } catch (_) {}
      }
      await reopenDraft({ keepAccount: true });
      // Switched before a word was written: over a page that is still nothing to keep.
      if (isOverlay && toQuote && !SC.draftHasWork(draft)) await flushDraft();
      if (!isOverlay) showTab('write');
      if (editorApi && editorApi.editor) editorApi.editor.focus();
      if (res.shelved) toast(t('Your draft is in Saved drafts.'), 'success');
    } catch (e) {
      toast((e && e.message) || t('Something went wrong.'), 'error');
    } finally { switchingMode = false; }
  }

  // A NOTE SET ASIDE, picked from Saved drafts: it comes back into the note slot, and
  // whatever the note slot held goes aside in its place, so nothing is written over.
  async function unshelve(key) {
    if (busy()) return;
    const leavingReply = !!replyTo && draftHasContent(draft);
    await flushDraft();
    const all = await readAllDrafts();
    const slot = SC.unshelveNoteDraft(all, state.activePubkey, key, Date.now());
    if (!slot) return;
    await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
    // A quote still open over a page is this same draft: it closes, or it would save its own copy back.
    call({ type: 'SIDECAR_CLOSE_REPLY_OVERLAY_FOR_SLOT', note: key.split('|n:')[1] }).catch(() => {});
    replyId = null;
    pollSlot = slot === SC.pollSlotKey(state.activePubkey); // a poll set aside goes back to the Poll tab
    try { history.replaceState(null, '', addressFor()); } catch (_) {}
    await reopenDraft();
    showTab('write');
    if (leavingReply) toast(t('Your reply is saved.'), 'info');
  }

  // The panel pointing this tab at a draft. A tab showing its receipt has no editor to
  // switch, so it starts over on the requested draft, the same way "Write another" does;
  // switching would repaint an editor that is gone and fail without a word.
  function handleComposeOpen(msg) {
    if (typeof isOverlay !== 'undefined' && isOverlay) return;
    if (msg.showDrafts === true) {
      if (receiptShown) { location.replace(location.pathname + '#drafts'); return; }
      if (!busy()) { listFirst = true; showTab('drafts'); }
      return;
    }
    // A QUOTE WRITTEN OVER A PAGE, opened here: it is a note set aside, so it comes back the way
    // one picked from Saved drafts does. While this tab is posting it stays there, listed.
    if (typeof msg.note === 'string' && /^\d{1,16}$/.test(msg.note)) {
      if (receiptShown) { location.replace(location.pathname + '?note=' + msg.note); return; }
      const setAside = !busy() && !replyId && !pollSlot && SC.draftHasContent(draft);
      unshelve(state.activePubkey + '|n:' + msg.note)
        .then(() => { if (setAside) toast(t('Your draft is in Saved drafts.'), 'success'); }).catch(() => {});
      return;
    }
    const want = typeof msg.replyId === 'string' && /^[0-9a-f]{64}$/i.test(msg.replyId)
      ? msg.replyId.toLowerCase() : null;
    if (receiptShown) { location.replace(location.pathname + (want ? '?reply=' + want : '')); return; }
    if (msg.reload === true && want === replyId && !pollSlot) { if (!busy()) reopenDraft().catch(() => {}); return; }
    if (want === replyId && !pollSlot) return;   // already here
    // Whatever is on screen belongs to the slot it was typed in, so it goes back
    // there before the key moves. Same rule as the account switch.
    switchToDraft(want).catch(() => {});
  }

  // The one way this tab moves between drafts, for a chip and for the panel's message
  // alike. Leaving a reply with something in it says where it went, since the editor it
  // was in is about to show something else.
  // `poll` moves to the poll's own draft (want is then null: a reply is never a poll).
  async function switchToDraft(want, poll) {
    const toPoll = !want && !!poll;
    if (busy() || (want === replyId && toPoll === pollSlot)) return;
    const keepAccount = !want && !replyId && toPoll !== pollSlot;
    const leavingReply = !!replyTo && draftHasContent(draft);
    await flushDraft();
    replyId = want;
    pollSlot = toPoll;
    // The address follows, so a reload opens the draft on screen rather than the one
    // the tab was first opened on.
    try { history.replaceState(null, '', addressFor()); } catch (_) {}
    await reopenDraft({ keepAccount });
    showTab('write');
    if (leavingReply) toast(t('Your reply is saved.'), 'info');
  }

  // RELOAD FROM WHATEVER SLOT dkey NOW NAMES. The account switch does this inline for
  // its own reasons; this is the same work for the other thing that moves a slot, which
  // is the panel pointing this tab at a different draft.
  function restorePostAs(saved, { fallback } = {}) {
    const accounts = (state && state.accounts) || [];
    const valid = (pk) => !!(pk && accounts.some((a) => a.pubkey === pk));
    const pick = saved && valid(saved.postAs) ? saved.postAs : null;
    postPubkey = pick || (valid(fallback) ? fallback : null) || (state && state.activePubkey) || null;
  }

  async function reopenDraft({ keepAccount = false } = {}) {
    const prevPostPk = keepAccount ? activePostPubkey() : null;
    await settleNoteSlot();
    dkey = slotFor(state.activePubkey);
    handoverRelays = null;
    handoverPubkey = null;
    const saved = await loadDraft();
    restorePostAs(saved, { fallback: prevPostPk });
    draft.text = SC.stripDraftMediaUrls(saved && saved.text, saved && saved.media);
    draft.media = (saved && Array.isArray(saved.media)) ? saved.media : [];
    replyTo = (saved && saved.replyTo && saved.replyTo.id) ? saved.replyTo : null;
    if (saved && Array.isArray(saved.expandRelays)) {
      handoverRelays = saved.expandRelays;
      handoverPubkey = activePostPubkey();
    }
    draft.poll = pollFrom(saved);
    draft.sensitive = !!(saved && saved.sensitive);
    if (pollEditor) pollEditor.paint();
    paintWho();
    paintReplyTarget();
    closeAltEditor();
    powForThisPost = await seedPow(saved);
    repaintPow();
    editorSetText(draft.text);
    renderThumbs();
    paintCount();
    paintSavedDrafts();
    document.dispatchEvent(new CustomEvent('sidecar-slot')); // the tabs light the slot's own
    openHandedMemeify(saved);
  }

  function paintWho() {
    const host = $('compose-head');
    if (!host || !state) return;
    const pk = activePostPubkey();
    if (!accountPicker) {
      accountPicker = composer.createAccountPicker({
        eyebrow: t('Posting as'),
        accounts: () => (state && state.accounts) || [],
        pubkey: pk,
        onChange: (nextPk) => {
          postPubkey = nextPk;
          if (repeatAsked) { repeatAsked = null; $('compose-err').textContent = ''; paintPostButton(); }
          if (!draft.pow) {
            composer.powSetting(nextPk).then((p) => {
              if (activePostPubkey() !== nextPk || draft.pow) return;
              powForThisPost = p;
              repaintPow();
            }).catch(() => {});
          }
          scheduleSave();
        },
      });
      host.replaceChildren(accountPicker.el);
    } else {
      accountPicker.setPubkey(pk);
      accountPicker.refresh();
    }
  }

  // WHO THIS IS BEING WRITTEN AS CAN CHANGE UNDER THE TAB.
  //
  // state is read once at boot and the panel is a different document: switch accounts
  // there and this page went on showing the old name and avatar, went on writing the old
  // account's draft slot, and then failed at Post with a bare error, because owner-sign
  // refuses when expectedPubkey is not the account it would sign with. Failing closed is
  // right. Failing closed with no explanation, after the note was written, is not.
  //
  // The panel disables its own account switcher while a mine runs for the same reason. It
  // cannot disable it on this page's behalf, so this page watches instead.
  async function refreshWho() {
    if (posting) return; // mid-publish is the one moment a swap underneath would be worse
    let next;
    try { next = await call({ type: 'SIDECAR_GET_STATE' }); } catch (_) { return; }
    // A locked store still answers with its accounts, and the lock can land while the tab
    // sits open: fifteen idle minutes is shorter than a long note.
    if (!next || !next.activePubkey) return;
    const moved = next.activePubkey !== state.activePubkey;
    state = next;
    // If a chosen posting account was removed in Settings, fall back to the active account.
    if (postPubkey && !(state.accounts || []).some((a) => a.pubkey === postPubkey)) postPubkey = state.activePubkey;
    // The article and recipe forms (longform.js) keep a draft per account too.
    if (moved) document.dispatchEvent(new CustomEvent('sidecar-account', { detail: state.activePubkey }));
    if (moved) { postPubkey = state.activePubkey; relayDrafts.forgetOpened(); }
    paintWho();
    paintLocked();
    if (!moved) return;
    // The description commits FIRST: its tail lives in the row's textarea until
    // flushed, and flushDraft below is the old account's last chance to take it.
    closeAltEditor(); // the old account's draft takes the tail with it
    // The draft follows the account, because the slot is keyed by it. What is on screen
    // belongs to the account that was active when it was typed, so it is written back
    // there before the key moves rather than being carried across into someone else's.
    await flushDraft();
    await settleNoteSlot();
    dkey = slotFor(state.activePubkey);
    handoverRelays = null; // a different account can publish somewhere else entirely
    handoverPubkey = null;
    followCache = null;
    followLoad = null; // a load still running is the other account's
    const saved = await loadDraft();
    restorePostAs(saved);
    paintWho();
    // Strip the attachment URLs an older draft carried in its text: they live in the
    // media slot alone now, or publishing would append them a second time.
    draft.text = SC.stripDraftMediaUrls(saved && saved.text, saved && saved.media);
    draft.media = (saved && Array.isArray(saved.media)) ? saved.media : (overlayQuote ? [{ ...overlayQuote }] : []);
    // The slot moved with the account, so what it is answering moves too. Replying to
    // one note from two accounts is two drafts, and the new account may not have one.
    replyTo = (saved && saved.replyTo && saved.replyTo.id) ? saved.replyTo : null;
    if (!replyTo && overlayReplyTarget) replyTo = overlayReplyTarget;
    draft.poll = isOverlay ? null : pollFrom(saved);
    if (pollEditor) pollEditor.paint();
    paintReplyTarget();
    document.dispatchEvent(new CustomEvent('sidecar-slot'));
    // The row edits a slot of the PREVIOUS account's draft, which was just swapped
    // under it — the same reason the editor itself is rewritten below.
    closeAltEditor();
    // Per account, so it re-seeds with everything else the account decides, and from the
    // new account's own draft if that draft carries a rung.
    powForThisPost = await seedPow(saved);
    repaintPow();
    editorSetText(draft.text);
    renderThumbs();
    if (!isOverlay) paintSavedDrafts(); // another account, another set of drafts
    paintCount();
    const acct = (state.accounts || []).find((a) => a.pubkey === activePostPubkey()) || {};
    toast(t('Now writing as {{name}}', { name: acct.name || shortNpub(acct.npub) || t('another account') }), 'success');
  }

  const paintLength = () => SC.paintCharCount($('compose-count'), (draft.text || '').trim().length);
  function paintCount() {
    paintPrompt();
    paintLength();
    // Media alone is a postable note, the same as in the panel: an image with no caption
    // is a thing people post. The button itself is decided in one place.
    paintPostButton();
  }

  // The clock beside Post follows the setting when Settings or the panel's composer changes it.
  function followCountdown(menu) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.sidecar_settings) menu.readCountdown();
    });
  }

  // THE LAST LOOK BEFORE IT GOES OUT, if the account asked for one.
  //
  // noteCountdown defaults on and the panel has honored it since it existed. This page
  // published the instant Post was pressed, which is a setting somebody turned on and one
  // of two composers quietly ignoring it.
  //
  // It renders into its own container rather than over the card, so canceling puts the
  // editor back exactly as it was. Taking over the sheet the way the panel takes over its
  // modal would mean rebuilding the editor afterwards around a lost caret.
  async function reviewThenPost() {
    if (posting) return;
    // Belt and braces for the route the button no longer offers. Starting a countdown, or
    // worse a mine, against a store that cannot sign is a minute spent on nothing: that
    // is what pressing Post used to buy, and it is the reason the button went inert.
    if (state && state.locked) return;
    const text = (draft.text || '').trim();
    if (!text && !draft.media.length) return;
    // An http link holds the first press (createHttpOffer); the next one posts it as is.
    if (editorApi.holdForHttp(replyTo ? t('Reply') : t('Post'))) return;
    // A PICTURE THAT IS NOT IN THIS BROWSER ANY MORE stops Post here, before a countdown is
    // spent on a note that cannot go out whole. doPost checks again.
    if ((await SC.missingStagedMedia(draft.media)).length) {
      $('compose-err').textContent = t('A picture in this post is no longer saved in this browser. Remove it, or add it again.');
      renderThumbs();
      return;
    }
    // THIS NOTE WENT OUT ALREADY, AND ASKS ONCE BEFORE IT GOES AGAIN, as in the panel:
    // the same words left here after a post would publish twice. A second press posts,
    // and any edit puts the button back to Post.
    const fp = await SC.postFingerprint(activePostPubkey(), draft, replyTo);
    const at = repeatAsked === fp ? 0 : await recentlyPostedAt(fp);
    if (at) {
      repeatAsked = fp;
      repeatHoldUntil = Date.now() + REPEAT_HOLD_MS;
      paintPostButton();
      setTimeout(paintPostButton, REPEAT_HOLD_MS + 20);
      $('compose-err').textContent = t('You posted this {{when}}.', { when: composer.relTime(at) });
      return;
    }
    // Through the core, not read again here. This page had its own copy with its own
    // default of five seconds, where the panel defaults to fifteen: the same account got
    // three times less time to catch a mistake depending on which composer it was in.
    // THE PICTURES GO UP BEFORE THE REVIEW WINDOW, so it is the last wait: when it ends the
    // note mines or goes out at once, and the window shows the links it will carry.
    // Canceling the window leaves them on the media server, as a video added here already
    // is. A failure stays in the editor with what went up kept, so Post again sends only
    // the rest; doPost still uploads anything left, and fails closed.
    if (SC.hasStaged(draft.media) && !(await uploadStagedFirst())) return;
    const { on, secs } = await composer.postCountdownSetting();
    if (!on) return doPost();

    const pane = $('compose-countdown');
    const preview = h('div', { className: 'countdown-preview' });
    const body = h('div', { className: 'preview-body' });
    // The note that will go out, attachments appended — not just the prose the
    // editor was showing.
    composer.renderNotePreview(body, SC.previewNoteContent(text, draft.media));
    preview.append(body);

    const restore = () => {
      if (countdown) { countdown.stop(); countdown = null; }
      pane.innerHTML = '';
      pane.classList.add('hidden');
      setReviewing(false);
    };
    setReviewing(true);
    pane.classList.remove('hidden');
    countdown = composer.showPostCountdown({
      // NO AUTHOR STRIP. The panel passes one because its countdown replaces the whole
      // modal, editor and header and all, so nothing else on screen says who is posting.
      // Here the card's own header stays up: a second face and a second name six lines
      // below the first is the same sentence twice.
      modal: pane, secs, bar: true,
      title: t('Posting your note'),
      preview,
      confirmLabel: t('Post now'),
      onFire: () => { restore(); doPost(); },
      onCancel: restore,
    });
  }

  // Post's first step when the note carries pictures kept in this browser: up they go, as
  // the account posting, with the button held and the status line counting them. True when
  // every one landed.
  async function uploadStagedFirst() {
    const status = $('compose-status');
    const n = draft.media.filter(SC.isStagedSlot).length;
    posting = true;
    if (accountPicker) accountPicker.setDisabled(true);
    paintCount();
    $('compose-err').textContent = '';
    status.textContent = tn('Uploading {{count}} picture…', 'Uploading {{count}} pictures…', n);
    let ok = true;
    try {
      await composer.finalizeMedia(draft.media, activePostPubkey());
    } catch (e) {
      ok = false;
      if (e && (e.uploadFailed || e.stagedMissing)) $('compose-err').replaceChildren(...SC.uploadErrorParts(e));
      else toast(e.message || t('Could not post'), 'error');
    } finally {
      await flushDraft();
      renderThumbs();
    }
    status.textContent = '';
    posting = false;
    if (accountPicker) accountPicker.setDisabled(false);
    paintCount();
    return ok;
  }

  // The editor and its toolbar go inert while the review window is up, for the same reason
  // they do while a mine runs: what is being reviewed was decided when Post was pressed.
  function setReviewing(on) {
    // One class on the card, and everything that could show the note stands down:
    // the review window renders the final post itself, so the preview pane, the
    // thumbnails and the attachments' drawer would each be the same note a second
    // time, and a second rendering is not a second look.
    if (on) closeAltEditor(); // nothing left to edit: the note was decided at Post
    if (on) closeMoreMenu();
    // Back on this draft's own view, which is what the review window hands back to, and
    // the folder goes with the rest: a post is decided, so there is nothing to switch to,
    // and a control left showing that does nothing reads as broken.
    if (on) { showTab('write'); $('compose-drafts-btn').classList.add('hidden'); }
    document.querySelector('.compose-sheet').classList.toggle('is-reviewing', on);
    if (accountPicker) accountPicker.setDisabled(on || posting || mining);
    $('compose-slot').classList.toggle('hidden', on);
    $('compose-tabs').classList.toggle('hidden', on);
    $('compose-actions').classList.toggle('hidden', on);
    // The whole footer, not its two buttons. Hiding those alone left the character count
    // dangling under the countdown's own row, attached to nothing.
    document.querySelector('.compose-foot').classList.toggle('hidden', on);
    // Nothing to switch to while a post is decided, and back when it is canceled.
    if (!on) paintSavedDrafts();
  }

  async function doPost() {
    if (posting) return;
    // A bare reference becomes its nostr: form first, so it tags and renders (core).
    const text = SC.linkBareRefs((draft.text || '').trim(), NT);
    // Media alone is a postable note: the URLs live in the media slot, not in the
    // text, so the prose being empty no longer means the note is.
    if (!text && !draft.media.length) return;
    const postPk = activePostPubkey();
    posting = true;
    paintCount();
    $('compose-drafts-btn').classList.add('hidden');
    if (accountPicker) accountPicker.setDisabled(true);
    const status = $('compose-status');
    try {
      // ANY PICTURE STILL WAITING GOES UP FIRST. reviewThenPost uploads them before the
      // review window, so this is the backstop, as the account posting at this moment. Each lands in its slot as
      // it goes and the draft is written either way, so a failure keeps what went up and
      // Post again sends only the rest. FAILS CLOSED: a picture missing from this browser,
      // or one that does not go up, stops the post rather than publishing it without one.
      if (SC.hasStaged(draft.media)) {
        const n = draft.media.filter(SC.isStagedSlot).length;
        status.textContent = tn('Uploading {{count}} picture…', 'Uploading {{count}} pictures…', n);
        try {
          await composer.finalizeMedia(draft.media, postPk);
        } finally {
          await flushDraft();
          renderThumbs();
        }
        status.textContent = '';
      }
      if (SC.hasStaged(draft.media)) throw new Error(t('A picture in this post is no longer saved in this browser. Remove it, or add it again.'));
      // THREADING FIRST, from the same builder the panel uses. NIP-10 readers take the
      // first e marked root as the thread and NIP-22 scope is read positionally, so
      // these lead; the client tag and imeta follow.
      // The client tag is opt-out in Settings, which this page did not read either, and
      // the dev switches are read here too: the build, the switch read at boot, and the
      // switch read again now, because the tab can be open for a long time and a silent
      // tag is invisible in the note.
      const settings = (await call({ type: 'SIDECAR_GET_SETTINGS' }).catch(() => null)) || {};
      // The switch that chose the kind is read again here: the kind selector's, or Reply to
      // any event's for the event it loaded.
      const kindOverride = devBuild && devKind && !draft.poll &&
        ((devOn.kind && settings.devComposerKinds === true) || (settings.devReplyById === true && devKindChosenFor(replyTo)));
      const authorPk = typeof postPk !== 'undefined' ? postPk : state.activePubkey;
      const hints = replyTo ? await replyRelayHints(replyTo) : null;
      const reply = kindOverride
        ? await SC.devReplyTags(replyTo, devKind, authorPk, devAuthorOf, hints)
        : replyTo ? SC.replyTags(replyTo, authorPk, hints) : null;
      // WHAT THE TEXT TAGS, the same as the panel: a p tag for everyone mentioned and
      // every author quoted, and a q tag for every note quoted. This page went without
      // them from its first release, so a mention written here never notified anyone
      // and a quote did not read as one.
      // A quote moved into the strip is read from there too: the content carries it.
      const body = SC.noteBodyTags(SC.proseWithQuotes(text, draft.media), NT, reply ? reply.tags : []);
      const clientTag = settings.showClientTag === false ? [] : [['client', 'Sidecar']];
      // DEV ONLY: silent p tags, deduped against the threading and the text's own.
      const replyP = new Set((reply ? reply.tags : []).filter((tg) => tg[0] === 'p').map((tg) => tg[1]));
      const silentP = devBuild && devOn.silent && settings.devSilentTags === true
        ? SC.parseSilentTags(devSilentText, NT)
            .filter((hex) => !replyP.has(hex) && !body.p.some((tg) => tg[1] === hex))
            .map((hex) => ['p', hex])
        : [];
      // A POLL IS ITS OWN KIND, and never a reply: a 1068 answering a note is not a
      // shape anything threads, which is why the editor refuses to offer one there.
      const asPoll = draft.poll && !replyTo;
      let template = {
        kind: asPoll ? SC.POLL_KIND : reply ? reply.kind : 1,
        created_at: Math.floor(Date.now() / 1000),
        // One imeta per DESCRIBED attachment (NIP-92, as zap.cooking writes it),
        // describing the same URLs composeNoteContent appends to the content, in
        // the same order. Undescribed media emits nothing, so a note of bare URLs
        // is byte-identical to what it published before alt text existed.
        tags: [
          ...(reply ? reply.tags : []),
          ...clientTag,
          ...body.p,
          ...silentP,
          ...body.q,
          ...body.t,
          ...(draft.sensitive ? [['content-warning', '']] : []),
          ...(asPoll ? SC.buildPollTags(draft.poll, Math.floor(Date.now() / 1000), await targetRelays(postPk)) : []),
          ...SC.imetaTagsForMedia(draft.media, { videoImeta: settings.videoImeta, blurhash: settings.imageBlurhash }),
        ],
        content: SC.composeNoteContent(text, draft.media),
      };
      // MINE FIRST, THEN SIGN. The event id commits to the pubkey, so the nonce has to be
      // found against the key that will sign it, and signing afterwards recomputes the id
      // without touching created_at or the tags the miner wrote.
      if (powForThisPost.on) {
        // THE POST BUTTON BECOMES THE WAY OUT. A mine at 22 bits is ten seconds and
        // sometimes a minute, and the panel offers a Stop for exactly that reason; here
        // the only button that could be pressed is the one that started it, so it changes
        // into what it now does.
        setMining(true, powForThisPost.bits);
        const mined = await composer.minePow(
          { ...template, pubkey: postPk },
          powForThisPost.bits,
          (p) => paintMineProgress(p.best)
        );
        // The pubkey is dropped again: the signer sets it from the key it signs with, and
        // sending our own copy invites the two to disagree about the one field neither of
        // them should be guessing at.
        const { pubkey: _mined, ...rest } = mined.event;
        template = rest;
        mineDone();
      }
      status.textContent = t('Signing…');
      const signed = await call(
        postPk !== state.activePubkey
          ? { type: 'SIDECAR_OWNER_SIGN', event: template, expectedPubkey: postPk, asPubkey: postPk }
          : { type: 'SIDECAR_OWNER_SIGN', event: template, expectedPubkey: state.activePubkey }
      );
      if (!signed || signed.pubkey !== postPk) {
        throw new Error(t('Signed with the wrong account — reload Sidecar and try again.'));
      }
      status.textContent = t('Publishing…');
      const relays = await targetRelays(postPk);
      if (!relays.length) throw new Error(t('No relays configured (add some in Settings)'));
      // WHO TOOK IT, not who did not hard-refuse: an unreachable relay is not a success.
      const report = await SC.publishToRelays({
        pool: pool(), relays, signed, params: { onauth: signAuthFor(postPk) }, normalize: (u) => NT.utils.normalizeURL(u),
      });
      const ok = report.accepted.length;
      if (!ok) throw new Error(t('No relay accepted the note. It is still saved as a draft.'));
      // The draft goes only once the note is actually out. A cleared draft plus a failed
      // publish is the one outcome worth engineering against.
      // TELL THE PANEL, if one is open. It filters the notification bell against its own
      // memory of what this account has posted, and that memory is a different document:
      // without this, replies to a note written here stay out of notifications until the
      // panel next re-queries its own notes from relays.
      try {
        chrome.runtime.sendMessage({
          type: 'SIDECAR_EVENT', event: 'notePublished', pubkey: signed.pubkey, id: signed.id, kind: signed.kind,
        }).catch(() => {});
      } catch (_) { /* nobody listening is the normal case */ }
      // WHAT WENT OUT, for the receipt, before the draft forgets it.
      const what = signed.kind === SC.POLL_KIND ? 'poll' : replyTo ? 'reply' : 'note';
      // Remembered before the draft forgets it, so the same words cannot go out twice.
      SC.postFingerprint(postPk, draft, replyTo).then(rememberPosted).catch(() => {});
      // The slot as it stood, for its copy on the relays (NIP-37), which goes once the
      // slot has: relayDrafts.forget blanks it, best effort and quietly.
      const postedSlot = (await readAllDrafts())[dkey];
      // ALL of it goes, the poll and the target included, so the save below deletes the
      // slot. Clearing only the text left a posted poll's options behind, saved as a
      // draft one tap from going out twice, and a reply's slot kept its target.
      draft.sensitive = false;
      draft.text = '';
      draft.media = [];
      draft.poll = null;
      replyTo = null;
      await persistDraft();
      relayDrafts.forget(state.activePubkey, postedSlot);
      repaintPow();
      editorSetText('');
      renderThumbs();
      status.textContent = '';
      await showPosted(signed, report, what);
    } catch (e) {
      status.textContent = '';
      // A picture that did not go up, or is missing: the reason on the error line, with the
      // plans link when it is one, as when a picture is added.
      if (e && (e.uploadFailed || e.stagedMissing)) $('compose-err').replaceChildren(...SC.uploadErrorParts(e));
      // A stop is the user's own decision, and the editor coming back is the answer.
      if (e && e.canceled) { /* nothing to say */ }
      // A LOCKED KEYSTORE IS NOT A FAILURE, IT IS A STEP. The worker answers "Keystore is
      // locked" or "Sidecar is locked" depending on which guard refused, and either one
      // read as a fault here: a toast, a written note, and nothing saying what to do about
      // it. The unlock lives in the panel and this page cannot host it, so the least it
      // can do is name where it is. The draft is already safe, which is the other half of
      // why this is survivable.
      else if (/is locked/i.test(e.message || '')) {
        // It locked between the banner painting and Post being pressed, or the banner was
        // never shown because the state read failed. Same offer either way.
        // It locked between the last paint and Post being pressed. The button and the
        // status line say so from here on; the toast is for the attempt that just failed.
        if (state) state.locked = true;
        toast(t('Sidecar is locked. Unlock it, then press Post again.'), 'error');
      } else toast(e.message || t('Could not post'), 'error');
    }
    setMining(false);
    posting = false;
    if (accountPicker) accountPicker.setDisabled(false);
    paintCount();
    paintLocked();
    paintSavedDrafts();
  }

  // ---- an article or a recipe going out (longform.js builds it) ----
  //
  // The note's own path, minus what only a note has: the review countdown the account asked
  // for, the signer, the relays this tab writes to, and "who took it" counted the same way.
  // No proof of work: its switch is in the note's toolbar, which an article never shows.
  // Resolves { signed, report } once at least one relay accepted, null when the review was
  // canceled, and throws otherwise, leaving the draft where it is.
  // The review screen, for what longform.js publishes: true to go ahead, false to go back to
  // the editor. Always shown, whatever the account's countdown setting, and never on a
  // timer: an article or a recipe is read through before it goes out, and goes out only
  // when Publish is pressed.
  async function reviewLongform({ title, preview, confirmLabel }) {
    if (posting || countdown) return false;
    if (state && state.locked) throw new Error(t('Sidecar is locked. Unlock it, then press Post again.'));
    return new Promise((resolve) => {
      const pane = $('compose-countdown');
      const restore = () => {
        if (countdown) { countdown.stop(); countdown = null; }
        pane.innerHTML = '';
        pane.classList.add('hidden');
        pane.classList.remove('is-longform');
        setReviewing(false);
      };
      setReviewing(true);
      pane.classList.remove('hidden');
      pane.classList.add('is-longform');
      countdown = composer.showPostCountdown({
        modal: pane, secs: 0, title, preview,
        hint: t('This is how it will read once published.'),
        confirmLabel: confirmLabel || t('Publish'),
        cancelLabel: t('Back to editor'),
        onFire: () => { restore(); resolve(true); },
        onCancel: () => { restore(); resolve(false); },
      });
    });
  }
  // One event signed and sent, counted as out only once a relay accepted it. Throws with
  // the reason otherwise, so the caller keeps its draft.
  async function sendLongform(template) {
    const postPk = activePostPubkey();
    posting = true;
    if (accountPicker) accountPicker.setDisabled(true);
    const status = $('compose-status');
    try {
      status.textContent = t('Signing…');
      const signed = await call(composer.ownerSignMsg(template, postPk));
      if (!signed || signed.pubkey !== postPk) {
        throw new Error(t('Signed with the wrong account — reload Sidecar and try again.'));
      }
      status.textContent = t('Publishing…');
      const relays = await targetRelays(postPk);
      if (!relays.length) throw new Error(t('No relays configured (add some in Settings)'));
      const report = await SC.publishToRelays({
        pool: pool(), relays, signed, params: { onauth: signAuthFor(postPk) }, normalize: (u) => NT.utils.normalizeURL(u),
      });
      if (!report.accepted.length) {
        // The size is the likeliest reason a relay that takes notes refuses one of these.
        const big = report.failed.some((f) => /too (large|big)|size|exceed/i.test(String(f.text || '')));
        const e = new Error(big ? t('A relay refused this as too large. It is still saved as a draft.')
          : t('No relay accepted it. It is still saved as a draft.'));
        e.report = report;
        throw e;
      }
      try {
        chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event: 'notePublished', pubkey: signed.pubkey, id: signed.id, kind: signed.kind }).catch(() => {});
      } catch (_) { /* nobody listening is the normal case */ }
      return { signed, report, relays };
    } catch (e) {
      if (/is locked/i.test((e && e.message) || '') && state) { state.locked = true; paintLocked(); }
      throw e;
    } finally {
      status.textContent = '';
      posting = false;
      if (accountPicker) accountPicker.setDisabled(false);
    }
  }
  // An article or a recipe going out (longform.js builds it). The note's own path, minus
  // what only a note has: no proof of work, as its switch is in the note's toolbar, which
  // these tabs never show. Resolves { signed, report } once at least one relay accepted,
  // null when the review was canceled, and throws otherwise, leaving the draft where it is.
  async function publishLongform({ template, title, preview }) {
    if (!(await reviewLongform({ title, preview }))) return null;
    return sendLongform(template);
  }
  // Read by longform.js: the account's own published articles at an address, for the
  // replace-or-rename question, from the relays this tab writes to and reads from.
  async function findOwnLongform(d) {
    const pk = activePostPubkey();
    const relays = [...new Set([...(await targetRelays(pk)), ...(await relayUrls(false).catch(() => []))])];
    if (!relays.length || !pk) return [];
    try {
      return await pool().querySync(relays, { kinds: [30023], authors: [pk], '#d': [d] }, { maxWait: 4000 });
    } catch (_) { return []; }
  }
  window.SidecarComposePublish = {
    publish: publishLongform,
    review: reviewLongform,
    send: sendLongform,
    // For the Poll tab: whether the editor is on the poll's own draft, the way to it and
    // back, and whether this tab is answering.
    isReply: () => !!replyTo,
    inPoll: () => pollSlot,
    // A tab on its receipt has no editor to move, so it starts over on the draft asked for.
    openPoll: (on) => (receiptShown ? location.replace(location.pathname + (on ? '?poll' : '')) : switchToDraft(null, !!on)),
    // For Edit article from Reads (longform.js takeEdit): a tab on its receipt starts over on it.
    onReceipt: () => !!receiptShown,
    // A published or deleted draft's copy on relays.
    forgetRelay: (pubkey, removed) => relayDrafts.forget(pubkey, removed),
    mentionEditor: (opts) => composer.createMentionEditor(opts),
    neventFor: (signed, relays) => neventFor(signed, relays),
    // The account's chosen reader for a note, as the note receipt links it: { href, label }.
    readerLink: async (signed, accepted) => {
      try {
        const settings = await call({ type: 'SIDECAR_GET_SETTINGS' });
        const client = composer.resolveClient(settings, signed.pubkey || activePostPubkey());
        return { href: client.url(await neventFor(signed, accepted)), label: client.label };
      } catch (_) { return null; }
    },
    showPosted: (signed, report, extra) => showPosted(signed, report, 'longform', extra),
    findOwn: findOwnLongform,
    pubkey: () => activePostPubkey(),
    settings: () => call({ type: 'SIDECAR_GET_SETTINGS' }).catch(() => ({})),
    busy: () => busy(),
    repaint: () => { paintPostButton(); paintCount(); },
    renderPreview: (el, text) => composer.renderNotePreview(el, text),
  };

  // ---- what the one button currently is ----
  //
  // There is exactly one primary control on this page, so it has to say which of the
  // three things it is doing rather than saying Post and doing something else. Decided in
  // one function because three of them setting label, class and disabled independently is
  // how a button ends up saying Post while a mine is running.
  //
  // LOCKED IS THE ONE THAT WAS BAD. Post stayed lit, so pressing it sat through the whole
  // review countdown and then a full proof-of-work mine, which is as much as a minute,
  // before the signer refused and a toast said the store was locked. A note vanishing for
  // a minute into no feedback at all is worse than any of the things that could follow.
  function paintPostButton() {
    syncPopin();
    const post = $('compose-post');
    // Primary or secondary, and nothing else touched. This assigned className outright, which
    // also wiped the `hidden` that Saved drafts puts on the button, so opening the list in a
    // new tab (compose.html#drafts, whose boot repaints the button just after showing it) left
    // Post standing under the list.
    const setPostLook = (el, primary) => {
      el.classList.add('compose-post');
      el.classList.toggle('primary', primary);
      el.classList.toggle('secondary', !primary);
    };
    if (mining) {
      post.textContent = t('Stop mining');
      setPostLook(post, false);
      post.disabled = false;
      return;
    }
    if (state && state.locked) {
      // Inert, and saying so. There is no route from this page to the unlock, so a button
      // that looked pressable would be the third thing today that does nothing when it is.
      post.textContent = t('Unlock to post');
      setPostLook(post, false);
      post.disabled = true;
      return;
    }
    post.textContent = repeatAsked ? t('Post it again?') : replyTo ? t('Reply') : t('Post');
    setPostLook(post, true);
    const n = (draft.text || '').trim().length;
    if (draft.poll) {
      // A poll needs its question, where a plain note can be an image on its own: the
      // content IS the question, and a 1068 with empty content is a set of options
      // nobody can interpret. Two filled options is the other floor, and a custom end
      // time nobody has picked yet is not postable either. Same three as the panel.
      const endsOk = draft.poll.ends.kind !== 'at' || draft.poll.ends.at > 0;
      post.disabled = posting || !n || !SC.pollDraftIsPostable(draft.poll) || !endsOk;
      if (repeatAsked && Date.now() < repeatHoldUntil) post.disabled = true;
      return;
    }
    post.disabled = posting || (!n && !draft.media.length);
    // "Post it again?" holds for a beat before it can be pressed.
    if (repeatAsked && Date.now() < repeatHoldUntil) post.disabled = true;
  }

  // Post and Stop are the same button in two states, because there is only ever one of
  // them on screen and only one thing it could sensibly do at a time.
  //
  // AND THE EDITOR GOES INERT WITH IT. minePow works on a snapshot of the template taken
  // when Post was pressed, so anything typed while it runs is not in the note that
  // publishes. At 22 bits that is ten seconds and sometimes a minute of typing into a box
  // whose contents no longer matter, and the note goes out as the old text while the
  // screen shows the new one. The panel cannot reach this state because its mining pane
  // takes over the screen; here the editor is simply still there, so it is turned off.
  // MINING TAKES THE CARD, the way publishing does one step later. It used to leave the
  // editor on screen and switch off everything in it: the editor itself, the toolbar, the
  // tabs, the ALT row's buttons, the ALT field. That was a whole function spent
  // neutralizing a surface that had no business being there, and it still left the note
  // you had written sitting under a mine that had already snapshotted it, which reads as
  // though it were still being edited.
  //
  // The panel never had this problem because its mining pane takes over the screen, and
  // this page already knows the move: showPosted turns the card into the receipt on the
  // same argument, that a tab has nothing underneath it. So mining gets the same
  // treatment one step earlier.
  //
  // HIDDEN, NOT REPLACED, which is the one way this differs from the receipt. The receipt
  // empties the sheet because it never comes back; a mine can be stopped, and can fail,
  // and the editor has to return with the draft and the caret exactly as they were. So
  // the card's own children are hidden by a class and the mining panel sits beside them,
  // and setMining(false) on every exit path from doPost is what puts them back.
  let mining = false;
  let mineCard = null;
  function setMining(on, bits) {
    if (mining === on) return;
    mining = on;
    if (accountPicker) accountPicker.setDisabled(on || posting || !!countdown);
    paintPostButton();
    const sheet = document.querySelector('.compose-sheet');
    if (!on) {
      sheet.classList.remove('is-mining');
      if (mineCard) { clearInterval(mineCard._tick); mineCard.remove(); mineCard = null; }
      return;
    }
    if (editorApi) editorApi.close(); // no mention dropdown left hanging over a hidden box
    // THE PANEL'S OWN MINING PANE, IN THIS PAGE'S CARD. Same classes, not a parallel set:
    // .mining-glyph, .mining-line and the hint are the panel's, so the two screens cannot
    // drift into looking like different features, and the reasoning already written into
    // those rules comes with them. Chiefly the pulse, which is deliberate and which a
    // rotation quietly undid: mining is a search with no position in it, so anything that
    // sweeps or turns implies progress toward a finish that does not exist.
    //
    // The elapsed seconds come with it too. Without them the screen reads as frozen at
    // exactly the difficulty where somebody most needs to see it is alive, and the line
    // is tabular so the count does not jitter the text beside it.
    mineCard = h('div', { className: 'compose-mining' });
    const glyph = icon('pickaxe');
    glyph.classList.add('mining-glyph');
    const line = h('div', { className: 'mining-line' });
    const note = h('p', { className: 'hint', textContent: t('Stopping keeps your draft.') });
    const stop = h('button', { className: 'secondary', type: 'button', textContent: t('Stop mining') });
    stop.addEventListener('click', () => composer.powCancel());
    mineCard.append(
      h('h2', { className: 'compose-done-title', textContent: t('Mining proof of work') }),
      h('div', { className: 'mining-body' }, [glyph, line, note]),
      h('div', { className: 'compose-done-actions' }, [stop])
    );

    const startedAt = Date.now();
    let best = 0;
    const paint = () => {
      const secs = Math.round((Date.now() - startedAt) / 1000);
      line.textContent = bits + ' bits · ' + secs + 's' + (best ? ' · best ' + best : '');
    };
    paint();
    // Its own clock rather than only painting when the worker reports, for the reason the
    // panel gives: reports arrive per block of attempts, so on a slow machine they can be
    // seconds apart, and a screen that moved only with them would look stopped.
    const timer = setInterval(paint, 1000);
    mineCard._tick = timer;
    mineCard._progress = (b) => { if (b > best) best = b; paint(); };
    sheet.append(mineCard);
    sheet.classList.add('is-mining');
  }
  // Every attempt is independent, so there is no progress to report and nothing that could
  // honestly fill a bar. The best difficulty found so far is the one true number, and it
  // is the one the panel shows too.
  function paintMineProgress(best) {
    if (mineCard && mineCard._progress) mineCard._progress(best);
  }

  // THE WORK IS DONE BUT THE POST IS NOT, which is the panel's own wording for this and
  // its own handling. Signing and the relays still have to happen, and dropping the card
  // the instant the nonce is found put the editor back on screen for that second or two:
  // reported as "after mining stopped I saw the post preview briefly", which is exactly
  // what it was, and reads as the note having been handed back rather than sent.
  //
  // So the card stays until the receipt replaces it, with Stop taken away rather than
  // left offering to cancel a mine that has already finished. setMining(false) in the
  // tail of doPost still runs, and on the success path it now finds a card the receipt
  // has already detached, which costs nothing.
  function mineDone() {
    if (!mineCard) return;
    clearInterval(mineCard._tick);
    mineCard._progress = null;
    const stop = mineCard.querySelector('.compose-done-actions button');
    if (stop) stop.disabled = true;
    const note = mineCard.querySelector('.mining-body .hint');
    if (note) { note.style.visibility = 'hidden'; note.setAttribute('aria-hidden', 'true'); }
    const line = mineCard.querySelector('.mining-line');
    if (line) line.textContent = t('Found it. Posting…');
  }

  let editorApi = null;
  function editorSetText(t) { if (editorApi) editorApi.setText(t); }

  // ---- what the page becomes once the note is out ----
  //
  // The panel drops a banner because the composer it posted from is a modal that closes
  // and there is a whole app underneath to go back to. A tab has nothing underneath: the
  // card IS the page, and leaving an empty editor sitting there says a note was lost
  // rather than published. So the card becomes the receipt.
  //
  // A LINK, because Sidecar is a companion and not a client. It cannot show you the note
  // in a thread with its replies, and the client this account already chose can.
  // The hints are relays that TOOK the note. They used to be the first two configured, taken or
  // not, so a link could send a client to a relay that never had it.
  async function neventFor(signed, accepted) {
    let relays = (accepted || []).slice(0, 2);
    if (!relays.length) { try { relays = (await targetRelays(signed && signed.pubkey)).slice(0, 2); } catch (_) {} }
    return NT.nip19.neventEncode({ id: signed.id, author: signed.pubkey, relays });
  }

  // `extra`, for an article or a recipe: its own title line and links (longform.js), since
  // a note reader's address is a nevent and these are read by their naddr.
  async function showPosted(signed, report, what, extra) {
    const sheet = document.querySelector('.compose-sheet');
    // THE ADDRESS SAYS SO. The panel cannot ask a tab anything without the "tabs"
    // permission, but getContexts reports each document's URL, fragment and all, so a
    // marker there is how it learns this tab holds a receipt and not a draft. Without it
    // the panel treated the receipt as an open composer and sent every new note and reply
    // to a page that could only show "Your note is live".
    const overlayMode = typeof isOverlay !== 'undefined' && isOverlay;
    receiptShown = true;
    if (!overlayMode) {
      try { history.replaceState(null, '', location.pathname + location.search + '#done'); } catch (_) {}
    }
    let href = null;
    let label = null;
    let nevent = null;
    if (signed && signed.id) {
      try { nevent = await neventFor(signed, report && report.accepted); } catch (_) {}
    }
    if (extra) { /* its links come with it */ } else if (nevent) try {
      const settings = await call({ type: 'SIDECAR_GET_SETTINGS' });
      // The account that SIGNED it, not whatever is active by the time this paints. They
      // can differ if the panel switched while the tab was open.
      const client = composer.resolveClient(settings, signed.pubkey || state.activePubkey);
      href = client.url(nevent);
      label = client.label;
    } catch (_) { /* no link is better than a broken one */ }

    sheet.innerHTML = '';
    // Defensively, though setMining(false) already ran: is-mining hides every child of
    // the sheet but the close box, so a receipt painted under it would be invisible.
    sheet.classList.remove('is-mining');
    sheet.classList.add('compose-done');
    const closeLabel = overlayMode ? t('Close') : t('Close this tab');
    const closeX = h('button', {
      type: 'button',
      className: 'modal-x compose-x',
      id: 'compose-x',
      title: closeLabel,
      'aria-label': closeLabel,
    }, [icon('x')]);
    closeX.addEventListener('click', () => (overlayMode ? closeSurface() : window.close()));
    const mark = h('span', { className: 'compose-done-mark' });
    mark.append(icon('check'));
    // "Published to N relays.", and when not every relay accepted it, a row that opens onto
    // which did and why the others did not. The panel's banner draws the same thing.
    let reportEl = SC.relayReportNode(report, 'compose-done-sub');
    sheet.append(
      closeX,
      mark,
      h('h2', { className: 'compose-done-title', textContent: extra ? extra.title : what === 'poll' ? t('Your poll is live.')
        : what === 'reply' ? t('Your reply is live.') : t('Your note is live.') }),
      reportEl
    );

    if (typeof clearOverlayAutoClose === 'function') clearOverlayAutoClose();
    let cancelAutoClose = () => {};
    let extendAutoClose = () => {};

    const checkedRelays = [
      ...((report && report.accepted) || []),
      ...((report && report.failed) || []).map((f) => f && f.url),
    ].filter(Boolean);
    const doneLinks = [];
    if (signed && signed.id && checkedRelays.length && typeof SC.checkPublishedEvent === 'function') {
      const checkBtn = h('button', { className: 'compose-done-check', type: 'button', textContent: t('Check my note') });
      checkBtn.addEventListener('click', async () => {
        cancelAutoClose();
        checkBtn.disabled = true;
        checkBtn.textContent = t('Checking…');
        try {
          const res = await SC.checkPublishedEvent({
            subscribe: (url, filter, p) => pool().subscribeMany([url], filter, Object.assign({}, p, { onauth: signAuth })),
            relays: checkedRelays,
            id: signed.id,
            normalize: (u) => { try { return NT.utils.normalizeURL(u); } catch (_) { return u; } },
          });
          const nextEl = SC.relayCheckNode(res);
          if (reportEl && typeof reportEl.replaceWith === 'function') reportEl.replaceWith(nextEl);
          else if (reportEl && reportEl.parentNode) reportEl.parentNode.replaceChild(nextEl, reportEl);
          else sheet.append(nextEl);
          reportEl = nextEl;
        } finally {
          checkBtn.disabled = false;
          checkBtn.textContent = t('Check again');
        }
      });
      doneLinks.push(checkBtn);
    }
    if (nevent) {
      const copyBtn = h('button', {
        className: 'compose-done-copy',
        type: 'button',
        textContent: t('Copy event ID'),
      });
      copyBtn.addEventListener('click', () => {
        extendAutoClose(3000);
        const write = typeof SC.copyText === 'function'
          ? SC.copyText(nevent)
          : (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText
            ? navigator.clipboard.writeText(nevent)
            : Promise.reject(new Error('Clipboard unavailable')));
        write.then(() => SC.confirmAt(copyBtn, { label: t('Copied'), cls: 'is-copied', ms: 1500 })).catch(() => {});
      });
      doneLinks.push(copyBtn);
    }
    if (overlayMode) {
      const OVERLAY_DONE_AUTOCLOSE_MS = 15000;
      const doneBtn = h('button', { className: 'primary compose-done-open', type: 'button', textContent: t('Done') });
      doneBtn.addEventListener('click', () => closeSurface());
      sheet.append(h('div', { className: 'compose-done-actions' }, [doneBtn]));
      if (doneLinks.length) sheet.append(h('div', { className: 'compose-done-links' }, doneLinks));
      const doneTimer = h('p', { className: 'compose-done-timer', 'aria-live': 'off' });
      sheet.append(doneTimer);

      // Auto-dismiss the confirmation overlay after 15s so the user returns cleanly to
      // the client behind it. Any deep inspection (Check my note or opening relay details)
      // cancels the timer so results aren't yanked away mid-read.
      let deadline = Date.now() + OVERLAY_DONE_AUTOCLOSE_MS;
      const paintTimer = () => {
        const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        if (left <= 0) {
          clearOverlayAutoClose();
          closeSurface();
          return;
        }
        const nextText = t('Closing in {{seconds}}s', { seconds: I18N.fmtNum(left) });
        if (doneTimer.textContent !== nextText) doneTimer.textContent = nextText;
      };
      cancelAutoClose = () => {
        clearOverlayAutoClose();
        if (doneTimer.parentNode) doneTimer.remove();
      };
      extendAutoClose = (minMs) => {
        if (!overlayAutoCloseTimer) return;
        const floor = Date.now() + minMs;
        if (deadline < floor) {
          deadline = floor;
          paintTimer();
        }
      };
      if (reportEl && reportEl.tagName === 'DETAILS') {
        reportEl.addEventListener('toggle', () => { if (reportEl.open) cancelAutoClose(); });
      }
      paintTimer();
      overlayAutoCloseTimer = setInterval(paintTimer, 250);
    } else {
      if (doneLinks.length) sheet.append(h('div', { className: 'compose-done-links' }, doneLinks));

      const row = h('div', { className: 'compose-done-actions' });
      for (const l of (extra && extra.links) || []) {
        row.append(h('a', { className: (l.primary ? 'primary' : 'mini ghost') + ' compose-done-open', href: l.href, target: '_blank', rel: 'noreferrer noopener', textContent: l.label }));
      }
      if (href) {
        const open = document.createElement('a');
        open.className = 'primary compose-done-open';
        open.href = href;
        open.target = '_blank';
        open.rel = 'noreferrer noopener';
        open.textContent = t('Open in {{client}}', { client: label });
        row.append(open);
      }
      if (row.children.length) sheet.append(row);

      const again = h('button', { className: 'compose-cancel', type: 'button', textContent: t('Write another') });
      // A NEW NOTE, not this page again. After a reply the address still names the note it
      // answered, and reloading it opened another reply to the same note.
      again.addEventListener('click', () => window.location.replace(location.pathname));
      // SAVED DRAFTS, ONE TAP AWAY: a note set aside before this one went out is waiting
      // there, and the receipt hid the folder that leads to it. The same fresh page as Write
      // another, opened on its list (#drafts, as the panel's "Open saved drafts" does).
      // RELOADED, NOT NAVIGATED: on a new note's page the address differs only by its hash,
      // and a hash change alone would leave the receipt up.
      const drafts = h('button', { className: 'compose-cancel compose-done-drafts', type: 'button', textContent: t('Open saved drafts') });
      drafts.addEventListener('click', () => {
        try { history.replaceState(null, '', location.pathname + '#drafts'); } catch (_) {}
        window.location.reload();
      });
      sheet.append(h('div', { className: 'compose-done-more' }, [again, drafts]));
    }
  }

  // ---- thumbnails for what has been uploaded ----
  // The block for a quote in the strip. The order is the array's, edited in place: the
  // drawer and the autosave read `draft.media` afresh, and the array is shared with them.
  function quoteBlockFor(m, i) {
    const moveTo = (dir) => {
      closeAltEditor(); // flush first: the row's slot is about to change places
      const next = SC.moveQuoteEntry(draft.media, i, dir);
      SC.replaceMedia(draft.media, next);
      scheduleSave();
      renderThumbs();
    };
    return composer.buildQuoteBlock(m.quote, {
      canUp: i > 0,
      canDown: i < draft.media.length - 1,
      onReply: !replyTo && !draft.poll && SC.switchablePost(m.post) ? () => switchMode() : null,
      onUp: () => moveTo(-1),
      onDown: () => moveTo(1),
      onRemove: () => {
        draft.media.splice(i, 1);
        closeAltEditor(false); // the row edits a media slot that no longer exists
        scheduleSave();
        paintCount();
        renderThumbs();
      },
    });
  }

  // ---- the dock: Post and the attachments, in sight on a long note ----
  //
  // THE PAGE SCROLLS, NOT THE CARD, so on a note taller than the window the footer is below
  // the fold, and an image attached from a pasted URL landed there with nothing on screen
  // to say so. While the footer's own spot is below the window, the footer floats at the
  // bottom of it, under a strip of the attachments drawn small; once its spot scrolls into
  // view it is back in place with the full-size thumbnails above it, where the ALT and
  // Memeify controls are. Fixed rather than sticky: the page's overflow rules make the body
  // a scroll container that never scrolls, and sticky stops working inside one.
  //
  // The slot holds the footer's height while it floats, so the page keeps its length, and
  // the decision reads the slot's top, which floating does not move: no flicker at the edge.
  // Notes only. The long forms have their own footer rows, and a review or a mine has none.
  const dock = { on: false, homeH: 0, seen: new WeakSet(), watching: false };
  function dockAble() {
    const sheet = document.querySelector('.compose-sheet');
    return (sheet.dataset.mode || 'note') === 'note'
      && !sheet.classList.contains('is-reviewing')
      && !sheet.classList.contains('is-mining')
      && $('compose-drafts-pane').classList.contains('hidden')
      && !document.querySelector('.compose-foot').classList.contains('hidden');
  }
  // What the floating footer takes from the card (placeDock): its bottom stays open.
  const DOCK_FROM_SHEET = [
    'borderTopLeftRadius', 'borderTopRightRadius',
    'borderTopWidth', 'borderTopStyle', 'borderTopColor',
    'borderLeftWidth', 'borderLeftStyle', 'borderLeftColor',
    'borderRightWidth', 'borderRightStyle', 'borderRightColor',
  ];
  function placeDock() {
    const slot = $('compose-dock-slot');
    const el = $('compose-dock');
    const home = dock.on ? dock.homeH : el.offsetHeight;
    const want = dockAble() && home > 0 && slot.getBoundingClientRect().top + home > innerHeight + 1;
    if (want && !dock.on) {
      dock.homeH = home;
      slot.style.minHeight = home + 'px';
      dock.on = true;
      el.classList.add('is-docked');
    } else if (!want && dock.on) {
      dock.on = false;
      el.classList.remove('is-docked');
      el.style.left = el.style.width = '';
      for (const k of DOCK_FROM_SHEET) el.style[k] = '';
      for (const v of ['--dock-card-r', '--dock-bg-color', '--dock-bg-image']) el.style.removeProperty(v);
      slot.style.minHeight = '';
      document.documentElement.style.scrollPaddingBottom = '';
    }
    if (dock.on) {
      // Lined up with the card, as its bottom edge would be.
      const sheet = document.querySelector('.compose-sheet');
      const r = sheet.getBoundingClientRect();
      el.style.left = r.left + 'px';
      el.style.width = r.width + 'px';
      // AND DRAWN LIKE IT, in every theme: its top corners, its sides' line and its
      // surface, read from the card rather than written for each theme. A square-cornered
      // theme's card had a rounded bar, and a white card a dark one.
      const cs = getComputedStyle(sheet);
      for (const k of DOCK_FROM_SHEET) el.style[k] = cs[k];
      // Its surface goes to the frosted layer under the controls (styles.css), not to the
      // bar itself, so it can be see-through while the controls are not.
      el.style.setProperty('--dock-bg-color', cs.backgroundColor);
      el.style.setProperty('--dock-bg-image', cs.backgroundImage);
      // The small pictures no rounder than the card: square in a square theme.
      el.style.setProperty('--dock-card-r', cs.borderTopLeftRadius);
      // What the browser scrolls into view (the caret on a new line, a focused control)
      // is kept clear of the dock rather than drawn under it.
      document.documentElement.style.scrollPaddingBottom = el.offsetHeight + 'px';
    }
  }
  function watchDock() {
    if (dock.watching) return;
    dock.watching = true;
    let queued = false;
    const soon = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; placeDock(); keepCaretClear(); });
    };
    // Capture: the document scrolls, and so can anything inside it.
    window.addEventListener('scroll', placeDock, { capture: true, passive: true });
    window.addEventListener('resize', placeDock);
    // Typing grows the note and moves the footer without any scroll at all.
    if (window.ResizeObserver) {
      new ResizeObserver(soon).observe(document.querySelector('.compose-sheet'));
      new ResizeObserver(fitDockStrip).observe($('compose-dock-strip'));
    }
    // THE LINE BEING WRITTEN STAYS ABOVE THE DOCK. The browser follows the caret to the
    // bottom of the window and no further (scroll-padding does not reach it), which is
    // exactly where the dock sits. After each move of the caret, the page is nudged up by
    // whatever of the line the dock covers. A timeout rather than a frame: it has to run
    // after the browser's own follow, and a background tab draws no frames.
    document.addEventListener('selectionchange', () => setTimeout(keepCaretClear, 0));
  }
  // Down to where the footer sits, so it settles back into the card: the dock's Tools button,
  // and opening a description.
  function showFooterSpot() {
    $('compose-dock-slot').scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function keepCaretClear() {
    if (!dock.on) return;
    const sel = getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const ed = document.querySelector('#compose-slot .compose-editor');
    if (!ed || !ed.contains(sel.anchorNode)) return;
    const range = sel.getRangeAt(0);
    let r = range.getBoundingClientRect();
    // A caret on an empty line has no box of its own; its line does.
    if (!r.height) {
      const n = range.startContainer;
      const el = n.nodeType === 1 ? (n.childNodes[range.startOffset] && n.childNodes[range.startOffset].nodeType === 1 ? n.childNodes[range.startOffset] : n) : n.parentElement;
      if (el) r = el.getBoundingClientRect();
    }
    if (!r.height) return;
    const limit = $('compose-dock').getBoundingClientRect().top - 12;
    if (r.bottom > limit) window.scrollBy(0, Math.ceil(r.bottom - limit));
  }
  // Only whole pictures: when some don't fit, the last that does is dimmed and says how many
  // more there are. The strip's own width is all it depends on, so watching that covers the
  // window, docking, and anything beside it changing size.
  function fitDockStrip() {
    const strip = $('compose-dock-strip');
    const room = strip.clientWidth;
    if (!room) return; // not docked, so not laid out
    const tiles = [...strip.children];
    const fits = Math.max(1, Math.floor((room + 6) / (44 + 6))); // 44px each, 6px between
    tiles.forEach((tile, i) => {
      tile.hidden = i >= fits;
      if (i === fits - 1 && tiles.length > fits) tile.dataset.more = '+' + I18N.fmtNum(tiles.length - fits);
      else delete tile.dataset.more;
    });
  }
  // The strip the dock shows: every attachment at 56px, in the note's order. A tap takes
  // you to the full-size strip. Hidden from assistive tech, which has that strip already.
  function paintDockStrip() {
    const strip = $('compose-dock-strip');
    strip.replaceChildren();
    for (const m of draft.media) {
      if (!m) continue;
      const tile = h('span', { className: 'compose-dock-tile' + (m.quote ? ' is-quote' : '') });
      if (m.quote) {
        tile.textContent = '\u201C';
      } else if (m.isVideo) {
        tile.append(SC.videoThumbCover(m.url));
      } else {
        const img = document.createElement('img');
        img.referrerPolicy = 'no-referrer';
        img.alt = '';
        img.draggable = false;
        if (!SC.fillStagedThumb(img, null, m)) img.src = m.url;
        tile.append(img);
      }
      // What just arrived says so, while the dock is what is on screen.
      if (dock.on && !dock.seen.has(m)) tile.classList.add('is-new');
      dock.seen.add(m);
      tile.addEventListener('click', () => {
        $('compose-thumbs').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      });
      strip.append(tile);
    }
    watchDock();
    placeDock();
    fitDockStrip();
  }

  function renderThumbs() {
    const host = $('compose-thumbs');
    host.innerHTML = '';
    paintDockStrip();
    // A POLL AND ATTACHMENTS ARE ONE OR THE OTHER, and every change to the attachments
    // comes through here: an upload, a paste, a removal, a draft loaded. The Poll button
    // stood its ground after an upload, because nothing here told it to.
    if (pollEditor) pollEditor.paintEitherOr();
    // And the preview, when that is what is showing: the attachments are part of what it draws.
    paintPreview();
    // Where a dragged thumb will land, across renderThumbs' rebuilds.
    let dragFrom = -1;
    const qi = draft.media.findIndex((m) => m && m.quote);
    const pics = SC.pictureCount(draft.media);
    const firstPicture = draft.media.findIndex((m) => m && !m.quote);
    const lastPicture = draft.media.findLastIndex((m) => m && !m.quote);
    // The arrow is the quote's, seen from the pictures: below the quote is the quote first.
    const picturesGroup = qi >= 0 ? SC.buildAttachmentsLabel(pics, {
      items: draft.media.filter((x) => x && !x.quote),
      onUploadNow: uploadPictureNow,
      onMemeify: (slot) => { const idx = draft.media.indexOf(slot); if (idx >= 0) openMemeifyFor(idx); },
      canUp: qi === 0,
      canDown: qi > 0,
      onUp: () => { closeAltEditor(); SC.replaceMedia(draft.media, SC.moveQuoteEntry(draft.media, qi, 1)); scheduleSave(); renderThumbs(); },
      onDown: () => { closeAltEditor(); SC.replaceMedia(draft.media, SC.moveQuoteEntry(draft.media, qi, -1)); scheduleSave(); renderThumbs(); },
    }) : null;
    draft.media.forEach((m, i) => {
      // A quoted note is a block, not a thumbnail: it is shown as the note it quotes, in
      // the strip's order, and steps above or below the pictures with its own buttons.
      if (m.quote) { host.append(quoteBlockFor(m, i)); return; }
      // Beside a quote the pictures are one block with a label and an arrow of their own.
      if (picturesGroup && i === firstPicture) host.append(picturesGroup.label);
      const cell = h('div', { className: 'compose-thumb' });
      const el = document.createElement(m.isVideo ? 'video' : 'img');
      // Many media hosts reject a chrome-extension:// referrer and answer 403, which
      // renders as a broken thumb rather than as an error anyone can act on.
      el.referrerPolicy = 'no-referrer';
      // A VIDEO IS NEVER DECODED FOR THE STRIP: metadata is the header alone, and the
      // cover below is opaque so no frame is ever painted. Same treatment as the panel,
      // from the same builder, because two strips drawing a video two ways is the kind
      // of difference nobody notices until somebody reports one of them.
      if (m.isVideo) { el.preload = 'metadata'; el.muted = true; }
      // A PICTURE STAGED IN THIS BROWSER, waiting for Post, is drawn from there, and its cell
      // is marked when it is not there any more (fillStagedThumb).
      if (!SC.fillStagedThumb(el, cell, m)) el.src = m.url;
      else el.addEventListener('error', () => SC.markStagedMissing(cell));
      // The cell is what drags; an img's own native drag would hijack the gesture.
      el.draggable = false;
      cell.append(el);
      // Before the remove button and the steppers, so those stay on top of it.
      if (m.isVideo) {
        cell.append(SC.videoThumbCover(m.url));
        SC.primeVideoThumb(el, cell);
      }
      // THE ORDER ON THE STRIP IS THE ORDER IN THE NOTE. The URLs leave the editor
      // and are appended at publish in this array's order, so with more than one
      // attachment the thumbs drag.
      cell.draggable = pics > 1;
      cell.addEventListener('dragstart', (e) => {
        dragFrom = i;
        cell.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', String(i)); } catch (_) {}
      });
      cell.addEventListener('dragover', (e) => {
        if (dragFrom === -1 || dragFrom === i) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        cell.classList.add('drop-target');
      });
      cell.addEventListener('dragleave', () => cell.classList.remove('drop-target'));
      cell.addEventListener('drop', (e) => {
        e.preventDefault();
        cell.classList.remove('drop-target');
        if (dragFrom === -1 || dragFrom === i) return;
        closeAltEditor(); // flush first: the row's slot is still where it was opened
        SC.replaceMedia(draft.media, SC.movePicture(draft.media, dragFrom, i));
        dragFrom = -1;
        scheduleSave();
        renderThumbs();
      });
      cell.addEventListener('dragend', () => {
        dragFrom = -1;
        cell.classList.remove('dragging');
        host.querySelectorAll('.drop-target').forEach((t) => t.classList.remove('drop-target'));
      });
      // Same chip the panel's composer wears: + ALT until the image is described,
      // ✓ ALT once it is. The tag itself only goes out for described media.
      const alt = h('button', {
        className: 'compose-thumb-alt' + (m.alt ? ' has-alt' : ''),
        title: m.alt ? (m.isVideo ? t('Edit the video description') : t('Edit the image description')) : t('Add a description'),
        type: 'button',
      });
      alt.textContent = m.alt ? '✓ ALT' : '+ ALT';
      alt.addEventListener('click', () => openAltEditor(i));
      cell.append(alt);
      // A link Memeify can read wears the same pill; its picture is fetched when tapped.
      const remoteMeme = SC.isRemoteMemeableSlot(m);
      if ((SC.isMemeableSlot(m) || remoteMeme) && window.SidecarMemeify) {
        const memeLabel = m.memed ? t('Edit meme text') : t('Memeify');
        const memeBtn = h('button', {
          className: 'compose-thumb-meme' + (m.memed ? ' has-meme' : ''),
          title: memeLabel,
          'aria-label': memeLabel,
          type: 'button',
        });
        memeBtn.append(icon('type'), h('span', { className: 'compose-thumb-meme-sep', 'aria-hidden': 'true' }), icon('crop'));
        if (remoteMeme) SC.markRemoteMemeButton(memeBtn, m.url);
        memeBtn.addEventListener('click', () => { if (!memeBtn.disabled) openMemeifyFor(i); });
        cell.append(memeBtn);
      }
      // THE STRIP REORDERS BY MORE THAN DRAG. HTML5 drag-and-drop never fires
      // on touch, so a touchscreen had no way to reorder at all and a keyboard
      // had none either; the steppers are the cheapest reorder there is, and
      // they are buttons, which touch and Tab both reach. The ends hide theirs,
      // because a disabled arrow is a control answering "you can't".
      if (pics > 1) {
        const step = (dir, label) => {
          const b = h('button', { className: 'compose-thumb-move ' + (dir < 0 ? 'left' : 'right'), title: label, type: 'button' });
          b.append(icon(dir < 0 ? 'arrow-left' : 'arrow-right'));
          b.addEventListener('click', () => {
            if (!SC.canMovePicture(draft.media, i, dir)) return;
            closeAltEditor(); // flush first: the row's slot is still where it was opened
            SC.replaceMedia(draft.media, SC.movePicture(draft.media, i, i + dir));
            scheduleSave();
            renderThumbs();
          });
          return b;
        };
        if (SC.canMovePicture(draft.media, i, -1)) cell.append(step(-1, t('Move earlier')));
        if (SC.canMovePicture(draft.media, i, 1)) cell.append(step(1, t('Move later')));
      }
      const rm = h('button', { className: 'compose-thumb-x', title: t('Remove'), type: 'button' });
      rm.append(icon('trash'));
      rm.addEventListener('click', () => {
        // The URL lives in the media slot alone now; taking the thumb off is just
        // taking the attachment off the note. A staged picture never went up, and its copy
        // in this browser goes with it.
        const [gone] = draft.media.splice(i, 1);
        SC.discardStaged([gone]);
        closeAltEditor(false); // the row edits a media slot that no longer exists
        scheduleSave();
        paintCount();
        renderThumbs();
      });
      cell.append(rm);
      host.append(cell);
      // The pictures' links close their block, under the last of them.
      if (picturesGroup && i === lastPicture) host.append(picturesGroup.list);
    });
    mediaDrawer.sync();
  }

  // The attachments' reference drawer, seated between the strip and whatever row
  // comes next: collapsed it is one line saying how many attachments there are, and the
  // one place a trailing quote is offered to the strip.
  // ONE PICTURE UP NOW, from its row in the attachments list: as the account posting,
  // and the draft written either way, so the link it gets is kept. A failure says why on
  // the error line and leaves the picture staged for Post or another try.
  async function uploadPictureNow(m) {
    const err = $('compose-err');
    err.textContent = '';
    try {
      await composer.uploadStagedNow(m, activePostPubkey());
    } catch (e) {
      err.replaceChildren(...SC.uploadErrorParts(e));
      toast(e.message, 'error');
      throw e;
    } finally {
      await flushDraft();
    }
    paintCount();
    renderThumbs();
  }
  // Memeify for the picture in slot i, staged or a link: the lifecycle is the core's
  // (memeifySlot), shared with the panel's composer.
  // `resume`: edits not applied yet, carried in from the panel's Memeify (openHandedMemeify).
  function openMemeifyFor(i, resume) {
    return SC.memeifySlot(draft.media[i], {
      resume: resume || null,
      getMedia: () => draft.media,
      forPubkey: () => activePostPubkey(),
      closeAlt: () => closeAltEditor(),
      onError: (msg) => toast(msg, 'error'),
      onChange: () => {
        scheduleSave();
        paintCount();
        renderThumbs();
      },
    });
  }
  // MEMEIFY, HANDED OVER BY THE PANEL: its Expand left which picture, and the edits not
  // applied yet, on the draft. Opened on that picture, then taken off the draft at once,
  // so a reload does not open it again.
  function openHandedMemeify(saved) {
    const hand = saved && saved.memeifyOpen;
    if (!hand || isOverlay) return;
    flushDraft().catch(() => {});
    if (Number.isInteger(hand.index) && draft.media[hand.index]) openMemeifyFor(hand.index, hand.meme || null);
  }
  const mediaDrawer = SC.buildMediaDrawer(() => draft.media, {
    getText: () => draft.text,
    onUploadNow: uploadPictureNow,
    onMemeify: (slot) => { const idx = draft.media.indexOf(slot); if (idx >= 0) openMemeifyFor(idx); },
    // THE QUOTE MOVES INTO THE STRIP: cut from the end of the words, appended as a card
    // after the pictures (the order that shows them as part of the post), and from there
    // it drags and steps like any of them. The editor is re-read after the cut so the
    // draft agrees with what is on screen.
    onMoveQuote: () => {
      const { head, quotes } = SC.takeTrailingQuote(draft.text, draft.media);
      if (!quotes.length) return;
      editorApi.setText(head);
      editorApi.sync();
      draft.media.push(...quotes);
      scheduleSave();
      paintCount();
      renderThumbs();
    },
  });
  $('compose-thumbs').after(mediaDrawer.wrap);

  // ---- the ALT editor, one image at a time ----
  //
  // The same inline row the panel seats under its thumbnail strip, built by the same
  // function in the core. It sits outside #compose-slot, so the review window's
  // setReviewing closes it rather than leaving a live editor under a note that is
  // already decided.
  let altRow = null;
  let altIndex = -1; // the slot the open row edits, so its own chip toggles it shut
  function closeAltEditor(flush) {
    if (altRow) {
      // THE TAIL OF THE DESCRIPTION RIDES ALONG, unless the caller says the slot
      // is gone or moved — flushing into a spliced array would write one image's
      // words onto another.
      if (flush !== false && altRow.flushPending) altRow.flushPending();
      altRow.remove();
      altRow = null;
    }
    altIndex = -1;
  }
  function openAltEditor(i) {
    const m = draft.media[i];
    if (!m) return;
    if (altRow && altIndex === i) { closeAltEditor(); return; }
    closeAltEditor();
    altIndex = i;
    // Commits as it types (the row debounces half a second) and on every way out —
    // the same autosave promise the text in the editor keeps.
    function saveAltInto(slot, value) {
      const cur = draft.media[slot];
      if (!cur) return;
      // Normalized once here and again on publish (buildImetaTag), because a draft
      // can publish without the editor ever being opened.
      const cleaned = SC.capAltText(SC.normalizeAltBreaks(value));
      if (cleaned) cur.alt = cleaned; else delete cur.alt;
      scheduleSave();
      renderThumbs();
    }
    altRow = SC.buildAltEditorRow({
      url: m.url,
      localId: m.localId,
      isVideo: !!m.isVideo,
      alt: m.alt,
      count: draft.media.filter((x) => x && (x.url || x.localId)).length,
      onChange: (value) => saveAltInto(i, value),
      onSave: (value) => {
        closeAltEditor();
        saveAltInto(i, value);
      },
      // The row pushes the footer down, and on a long note the footer then floats over it.
      reveal: showFooterSpot,
    });
    mediaDrawer.wrap.after(altRow);
  }

  // The poll editor, from composer-core, the same one the panel builds. Held here so
  // the draft load and the publish path can both reach it.
  let pollEditor = null;
  // Set by buildToolbar: uploads files into the attachments, as the Media button does.
  let uploadFiles = async () => {};
  // Set by buildToolbar: closes the GIF picker, which sits outside the toolbar row.
  let closeGifPicker = () => {};
  // The same for the emoji picker, and the button that opens it, which goes with the editor.
  let closeEmojiPicker = () => {};
  let emojiBtn = null;
  // The same for the More options menu.
  let closeMoreMenu = () => {};

  // ---- the toolbar: media, a poll, and a proof of work for this note ----
  function buildToolbar() {
    const row = $('compose-actions');
    const err = $('compose-err');

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*,video/*';
    fileInput.style.display = 'none';
    const addBtn = SC.composeToolBtn('camera', t('Media'));
    addBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (file) await uploadFiles([file]);
      fileInput.value = '';
    });
    // The Media button and a pasted image take the one path.
    uploadFiles = async (files, { pasted = false } = {}) => {
      err.textContent = '';
      try {
        for (const file of files) {
          // A PICTURE IS KEPT IN THIS BROWSER until the post goes out (stageMedia): prepared
          // now, uploaded at Post, so one removed or never posted leaves nothing behind.
          if (file.type.startsWith('image/')) {
            SC.addMedia(draft.media, await composer.stageMedia(file, activePostPubkey(), { pasted }));
            continue;
          }
          // A video still goes up now, and only then does the whole button sweep (styles.css),
          // as it does in the panel: it has no word to shimmer. A picture is prepared in a
          // moment and kept in this browser, so it leaves the button as it is.
          addBtn.disabled = true;
          addBtn.classList.add('is-uploading');
          // The file is read for its type and size while it uploads, not after.
          const info = {};
          const [url, meta] = await Promise.all([composer.uploadMedia(file, activePostPubkey(), { pasted, info }), SC.readVideoMeta(file)]);
          // Into the media slot only. The URL is appended to the content at publish
          // (SC.composeNoteContent), so nothing touches the editor here — and since no
          // input event fires, both the autosave and the Post button (media alone is
          // postable) have to be told by hand.
          // What its imeta tag says: the uploaded file's type, hash and picture size
          // (uploadMedia), and a video's own type and size (SC.readVideoMeta).
          SC.addMedia(draft.media, { url, isVideo: file.type.startsWith('video/'), ...info, ...meta });
        }
      } catch (e) {
        err.replaceChildren(...SC.uploadErrorParts(e));
        toast(e.message, 'error');
      }
      // Whatever was added before a refusal stays added, and saved.
      scheduleSave();
      paintCount();
      renderThumbs();
      addBtn.disabled = false;
      addBtn.classList.remove('is-uploading');
    };

    // A GIF from nostr.build goes into the media slot by URL, as a pasted image URL does:
    // it is already hosted, so there is nothing to upload.
    const gifPicker = SC.buildGifPicker({
      onPick: (gif) => {
        if (draft.poll) return;
        if (!draft.media.some((m) => m && m.url === gif.url)) {
          // The GIF's own title as its description to start from, as in the panel.
          SC.addMedia(draft.media, { url: gif.url, isVideo: false, alt: gif.title || '' });
        }
        scheduleSave();
        paintCount();
        renderThumbs();
      },
    });
    closeGifPicker = gifPicker.close;

    // Emoji go into the note at the caret, through the editor, so the draft hears of them
    // the way it hears of typing.
    const emojiPicker = SC.buildEmojiPicker({
      onPick: (ch) => editorApi.insertText(ch),
      onClose: () => editorApi.focus(),
    });
    closeEmojiPicker = emojiPicker.close;
    emojiBtn = emojiPicker.addBtn;

    const moreMenu = SC.buildMoreOptionsMenu({
      getSensitive: () => !!draft.sensitive,
      setSensitive: (on) => {
        draft.sensitive = !!on;
        scheduleSave();
      },
      getPow: () => powForThisPost,
      setPow: (next) => {
        powForThisPost = next;
        draft.pow = powForThisPost;
        scheduleSave();
      },
      getCountdown: () => composer.postCountdownSetting(),
      setCountdown: (patch) => composer.savePostCountdownSetting(patch),
      isPoll: () => !!draft.poll,
      scheduler: window.SidecarComposeScheduler || null,
      onOpen: () => { closeGifPicker(); closeEmojiPicker(); },
    });
    repaintPow = () => moreMenu.paint();
    closeMoreMenu = moreMenu.close;
    moreMenu.chips.id = 'compose-opt-chips';
    $('compose-post').before(moreMenu.waitBtn);
    followCountdown(moreMenu);
    repaintPow();

    pollEditor = SC.buildPollEditor({
      poll: () => draft.poll || null,
      setPoll: (p) => { draft.poll = p; },
      // Both, always. They were two calls in the panel and two sites only saved, which
      // is how one of them stopped repainting Post.
      changed: () => { paintCount(); scheduleSave(); },
      // A reply CAN be a poll here as much as it cannot in the panel: same rule, same
      // reason, that a kind 1068 answering a note is not a shape anything threads.
      isReply: () => !!replyTo,
      hasMedia: () => !!(draft.media && draft.media.length),
      mediaBtn: () => addBtn,
      gif: () => gifPicker,
      // The Poll tab is the poll here, with its own draft: Note is the way out, not a button.
      removable: false,
    });
    // Hidden: the Poll tab opens the poll's own draft instead of adding one to the note.
    pollEditor.addBtn.classList.add('compose-poll-add');
    // THE PILLS RIDE THE TOOLS ROW. Here there is room beside the buttons, so Sensitive and
    // PoW sit at its far end rather than adding a row above it; a window too narrow for both
    // wraps them under. The panel keeps them on a row of their own.
    row.append(addBtn, gifPicker.addBtn, emojiPicker.addBtn, pollEditor.addBtn, moreMenu.btn, moreMenu.chips, fileInput);
    // THE DOCK'S TOOLS BUTTON. Floating over a long note, the bar had nothing at its start
    // until something was attached, and the toolbar (Media, GIF, Emoji, Poll, proof of work)
    // was above the fold. A tap scrolls the page down to that row, Post in its place below it,
    // and the bar settles back into the card. It only points the way: every tool stays where
    // it is. styles.css shows it on the floating bar only.
    const dockTools = SC.composeToolBtn('chevron-down', t('Tools'));
    dockTools.classList.add('compose-dock-tools');
    dockTools.addEventListener('click', showFooterSpot);
    $('compose-dock-strip').before(dockTools);
    // Below the toolbar rather than inside it: the editor is a form, and the row is a
    // row of buttons.
    row.after(pollEditor.wrap);
    row.after(gifPicker.wrap);
    row.after(emojiPicker.wrap);
  }

  // ---- Write / Preview ----
  //
  // The same renderer the panel previews with, so what this shows and what that shows
  // cannot disagree about a mention, an embed or a link card.
  let showTab = () => {};
  // Draws the Preview pane from the draft as it is NOW, or does nothing while the pane is
  // not the one showing. Set by buildTabs. renderThumbs calls it, so removing, adding or
  // uploading an attachment from the strip, which stays on screen over Preview, is seen in
  // the preview straight away instead of after a trip back to the editor and out again.
  let paintPreview = () => {};
  function buildTabs() {
    const write = $('tab-write');
    const prev = $('tab-preview');
    const pane = $('compose-preview');
    const list = $('compose-drafts-pane');
    const slot = $('compose-slot');
    showTab = (which) => {
      if (which !== 'drafts') listFirst = false;
      const wasListing = !list.classList.contains('hidden');
      // THE LIST TAKES THE EDITOR'S PLACE AT THE EDITOR'S SIZE, measured before the
      // editor is hidden, so the card does not jump when you open it.
      if (which === 'drafts' && !slot.classList.contains('hidden') && slot.offsetHeight) {
        list.style.minHeight = slot.offsetHeight + 'px';
      }
      write.classList.toggle('active', which === 'write');
      prev.classList.toggle('active', which === 'preview');
      // The list is not a third view of this draft, so the row naming the two views
      // steps aside while it is up.
      $('compose-tabs').classList.toggle('hidden', which === 'drafts');
      slot.classList.toggle('hidden', which !== 'write');
      pane.classList.toggle('hidden', which !== 'preview');
      list.classList.toggle('hidden', which !== 'drafts');
      // The toolbar edits this draft, so it stands down while another draft is being
      // chosen rather than offering to attach a photo to a list.
      $('compose-actions').classList.toggle('hidden', which === 'drafts');
      // AND SO DOES WHAT BELONGS TO IT: the reply's target, the attachment strip, the
      // media drawer and the dev fields. Left up over the list, the open draft's quoted
      // note and the note it answers read as part of the list, whose own row already says
      // "Reply to". A class of its own rather than .hidden, which each of them sets for its
      // own reasons and would get back wrong.
      for (const el of [$('compose-reply-target'), $('compose-thumbs'), mediaDrawer.wrap, $('compose-opt-chips'), $('compose-dev'), pollEditor && pollEditor.wrap]) {
        if (el) el.classList.toggle('drafts-away', which === 'drafts');
      }
      // (The typeof guard is for the tests that lift this function into a vm without the
      // menu; here closeMoreMenu is always a function.)
      if (which === 'drafts') { closeGifPicker(); closeAltEditor(); if (typeof closeMoreMenu === 'function') closeMoreMenu(); }
      // It writes into the editor, which Preview and the drafts list both put away.
      if (which !== 'write') closeEmojiPicker();
      if (emojiBtn) emojiBtn.classList.toggle('hidden', which !== 'write' || !SC.emojiGroups());
      // And Post goes with it. From a list of other drafts it would publish the one you
      // cannot see. The count is of that note too.
      $('compose-post').classList.toggle('hidden', which === 'drafts');
      $('compose-count').classList.toggle('hidden', which === 'drafts');
      placeDock();
      if (which === 'drafts') { paintSavedDrafts(); return; }
      // THE FOLDER COMES BACK WITH THE EDITOR. It stands down while the list is up, and
      // repainting it is what brings it back: Back to composer, and a pick (whose own
      // repaint ran while the list was still showing), left it hidden with drafts saved.
      if (wasListing) paintSavedDrafts();
      paintPreview();
    };
    paintPreview = () => {
      if (pane.classList.contains('hidden')) return;
      pane.innerHTML = '';
      // What will actually go out: the prose and, appended at the end, the
      // attachments — the preview and the published note are rendered from the one
      // composed string.
      // A picture staged in this browser previews from there (previewNoteContent).
      const body = SC.previewNoteContent(draft.text, draft.media);
      if (!body) {
        pane.append(h('p', { className: 'hint', textContent: t('Nothing to preview yet.') }));
        return;
      }
      const box = h('div', { className: 'preview-body' });
      composer.renderNotePreview(box, body);
      pane.append(box);
    };
    write.addEventListener('click', () => showTab('write'));
    prev.addEventListener('click', () => showTab('preview'));
    const folder = $('compose-drafts-btn');
    folder.prepend(icon('folder'));
    folder.addEventListener('click', () => { if (!busy()) showTab('drafts'); });
  }

  function wireOverlayDismiss(onLeave) {
    const bodyEl = document.querySelector('.compose-body');
    const sheetEl = document.querySelector('.compose-sheet');
    let backdropDown = false;
    if (bodyEl) {
      bodyEl.addEventListener('mousedown', (e) => { backdropDown = (e.target === bodyEl); });
      bodyEl.addEventListener('click', (e) => {
        const hit = backdropDown && e.target === bodyEl;
        backdropDown = false;
        if (!hit) return;
        if (busy()) return;
        if (document.querySelector('.memeify-overlay')) return;
        if (receiptShown || (sheetEl && sheetEl.classList.contains('is-overlay-status'))) closeSurface();
        else onLeave();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('.memeify-overlay, .ac-dropdown:not(.hidden), .emoji-picker:not(.hidden), .gif-picker:not(.hidden), .acct-menu:not(.hidden), .compose-alt-row:not(.hidden)')) return;
      if (busy()) return;
      e.preventDefault();
      if (receiptShown || (sheetEl && sheetEl.classList.contains('is-overlay-status'))) closeSurface();
      else onLeave();
    });
  }

  async function boot() {
    // The language file first, as every page does, then the static markup.
    try { await I18N.ready; } catch (_) {}
    I18N.applyDom();

    let overlayClaim = null;
    if (isOverlay) {
      if (!/^[0-9a-f]{32}$/.test(overlayToken)) {
        document.body.innerHTML = '';
        return;
      }
      try {
        overlayClaim = await call({ type: 'SIDECAR_CLAIM_REPLY_OVERLAY', token: overlayToken });
        overlayIsQuote = !!(overlayClaim && overlayClaim.quote);
      } catch (_) {
        // Hostile embed, stale token, or wrong tab: stay blank and inert.
        document.body.innerHTML = '';
        return;
      }
    }

    state = await call({ type: 'SIDECAR_GET_STATE' });
    const settings = await call({ type: 'SIDECAR_GET_SETTINGS' }).catch(() => ({}));
    if (state && state.activePubkey) applyTheme(settings, state.activePubkey);
    else applyTheme(settings, null);
    if (!isOverlay && settings && typeof settings.composeLarge === 'boolean') setCardSize(settings.composeLarge);
    reduceMotion = !!(settings && settings.reduceBalanceMotion);
    if (reduceMotion) document.documentElement.classList.add('reduce-balance-motion');

    const leaveOverlay = () => {
      const sheetEl = document.querySelector('.compose-sheet');
      if (receiptShown || (sheetEl && sheetEl.classList.contains('is-overlay-status'))) return closeSurface();
      return flushDraft().then(() => closeSurface());
    };
    const x = $('compose-x');
    if (isOverlay) {
      x.addEventListener('click', leaveOverlay);
      wireOverlayDismiss(leaveOverlay);
    }

    if (!state || !state.activePubkey) {
      if (isOverlay) {
        showOverlayStatus(overlayIsQuote ? t('Open Sidecar and unlock it to quote.') : t('Open Sidecar and unlock it to reply.'));
        return;
      }
      document.body.innerHTML = '';
      document.body.append(h('p', { className: 'hint compose-empty', textContent: t('Open Sidecar and unlock it, then expand the composer again.') }));
      document.documentElement.classList.remove('compose-booting');
      return;
    }

    let resolvedOverlayTarget = null;
    const notAPost = () => (overlayIsQuote ? t('That isn’t a post you can quote.') : t('That isn’t a post you can reply to.'));
    if (isOverlay) {
      const handed = verifyHandedEvent(overlayClaim && overlayClaim.event);
      if (handed) {
        if (!isReplyablePost(handed)) {
          showOverlayStatus(notAPost());
          return;
        }
        resolvedOverlayTarget = { id: handed.id, pubkey: handed.pubkey, kind: handed.kind, tags: handed.tags, content: handed.content };
      } else {
        const trimmed = String((overlayClaim && overlayClaim.text) || '').trim();
        const ref = SC.findPostRef(trimmed, NT)
          || (/^[0-9a-f]{64}$/i.test(trimmed) ? { id: trimmed.toLowerCase(), relays: [], author: null } : null);
        if (!ref) {
          showOverlayStatus(overlayClaim && overlayClaim.fromPage
            ? t('Couldn’t find a post where you clicked.')
            : t('No post found in that link.'));
          return;
        }
        const status = showOverlayStatus(t('Looking for the post…'), { loading: true });
        const ev = await fetchOverlayEventRef(ref);
        if (overlayDismissed) return;
        if (!ev) {
          if (status) {
            status.line.textContent = t('Couldn’t find that post on its relays.');
            status.btn.textContent = t('Close');
          }
          return;
        }
        if (!isReplyablePost(ev)) {
          if (status) {
            status.line.textContent = notAPost();
            status.btn.textContent = t('Close');
          }
          return;
        }
        clearOverlayStatus();
        resolvedOverlayTarget = { id: ev.id, pubkey: ev.pubkey, kind: ev.kind, tags: ev.tags, content: ev.content };
      }
      pollSlot = false;
      if (overlayIsQuote) {
        // A NEW NOTE WITH THE POST ATTACHED, not an answer to it: nothing below is a reply.
        overlayQuote = SC.quoteEntryFor('nostr:' + SC.replyTargetEntity(resolvedOverlayTarget, NT.nip19), resolvedOverlayTarget);
        resolvedOverlayTarget = null;
        replyId = null;
        overlayNote = SC.shelvedQuoteOf(await readAllDrafts(), state.activePubkey, overlayQuote.quote) || String(Date.now());
      } else {
        overlayReplyTarget = resolvedOverlayTarget;
        replyId = resolvedOverlayTarget.id;
      }
      call({ type: 'SIDECAR_REGISTER_REPLY_OVERLAY_SLOT', replyId, note: overlayNote }).catch(() => {});
    }

    document.dispatchEvent(new CustomEvent('sidecar-account', { detail: state.activePubkey }));
    loadNetwork();
    naPlan().catch(() => {}); // reads the account's search relays now, so the first @ does not wait for them

    // #poll is the panel's marker for this load, not part of the address to keep.
    if (!isOverlay && location.hash === '#poll') { try { history.replaceState(null, '', addressFor()); } catch (_) {} }
    if (!isOverlay) await takeHandedNote();
    if (!isOverlay) await settleNoteSlot();
    dkey = slotFor(state.activePubkey);
    const saved = await loadDraft();
    restorePostAs(saved);
    paintWho();
    paintLocked();
    // Same strip as the account switch: a draft saved before the URLs left the editor
    // carries them in its text, and publishing must not append them twice.
    if (saved) draft.text = SC.stripDraftMediaUrls(saved.text, saved.media);
    if (saved && Array.isArray(saved.media)) draft.media = saved.media;
    else if (overlayQuote) draft.media = [{ ...overlayQuote }];
    // One saved without its post gets it now, so it can be made a reply.
    if (overlayQuote) draft.media = draft.media.map((m) => (m && m.quote === overlayQuote.quote ? { ...overlayQuote } : m));
    // The relay set the panel worked out, left beside the draft when you pressed expand.
    if (saved && Array.isArray(saved.expandRelays)) {
      handoverRelays = saved.expandRelays;
      handoverPubkey = activePostPubkey();
    }
    // THE TARGET COMES OFF THE DRAFT, not off the URL (except in page-overlay mode, where
    // the background worker just verified and handed us the exact post to reply to).
    replyTo = resolvedOverlayTarget || ((saved && saved.replyTo && saved.replyTo.id) ? saved.replyTo : null);
    paintReplyTarget();
    initDevControls(settings);
    if (!isOverlay) paintSavedDrafts();
    // PICTURES NO DRAFT POINTS AT ANY MORE, swept once as this page starts (sweepStagedOnce).
    SC.sweepStagedOnce(() => call({ type: 'SIDECAR_SECRET_GET', store: 'drafts' }));
    // A reply started in the panel while this tab sat in the background shows up when
    // you come back to it.
    if (!isOverlay) window.addEventListener('focus', () => { paintSavedDrafts(); });
    // The poll slot's poll, the question being its text. Painted after buildToolbar has made
    // the editor.
    draft.poll = isOverlay ? null : pollFrom(saved);
    draft.sensitive = !!(saved && saved.sensitive);

    editorApi = composer.createMentionEditor({
      placeholder: t('What’s on your mind?'),
      // Whom the reply answers, so they and the people it tags come first in @ suggestions.
      replyTarget: () => replyTo,
      onNotice: (msg) => toast(msg, 'error'),
      onChange: (text) => {
        draft.text = text;
        // An edit makes it a different note, so the repeat question no longer applies.
        if (repeatAsked) { repeatAsked = null; $('compose-err').textContent = ''; }
        paintCount();
        // The quote offer appears only while the post ends on a quoted note.
        mediaDrawer.sync();
        scheduleSave();
      },
      // A URL pasted on its own becomes a real attachment: cut from the prose,
      // into the strip, appended at publish — as if it had been uploaded.
      onAttachUrl: (url) => {
        SC.removeUrlFromEditor(editorApi.editor, url);
        // CONVERT, NEVER DUPLICATE: pasting a URL that is already attached takes
        // the prose line and keeps the existing entry — and its description —
        // rather than appending the image a second time.
        if (!draft.media.some((m) => m && m.url === url)) {
          SC.addMedia(draft.media, { url, isVideo: SC.urlIsVideo(url) });
        }
        editorApi.sync(); // re-emit after the direct DOM cut, so the draft agrees
        scheduleSave();
        paintCount();
        renderThumbs();
      },
      // A PICTURE PASTED OR DROPPED IS AN ATTACHMENT, uploaded into the strip, never an
      // inline image at its own size that is not published. Text is the editor's own work
      // (createMentionEditor). A poll and its attachments are one or the other; the Media
      // button is hidden for the same reason.
      onFiles: (files, { pasted }) => {
        const media = files.filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/'));
        if (!media.length) return;
        if (draft.poll) { toast(t('A poll can’t carry attachments.'), 'error'); return; }
        uploadFiles(media, { pasted });
      },
      // A PASTED NOTE REFERENCE IS A QUOTE, not text: a paste of nothing but note1, nevent1
      // or naddr references becomes a block under the field, showing the note, so there is
      // something to check it against and it can be put above or below the pictures. A poll
      // carries no attachments, so there it pastes as the text it is.
      onPasteText: (plain) => {
        const quotes = draft.poll ? [] : SC.quoteEntriesFromPaste(plain, draft.media);
        if (!quotes.length) return false;
        draft.media.push(...quotes);
        scheduleSave();
        paintCount();
        renderThumbs();
        // A note no relay shows us does not stay a quote block: it goes back to the text it
        // was pasted as, and the toast says why.
        composer.checkPastedQuote(quotes[0], () => {
          const at = draft.media.indexOf(quotes[0]);
          if (at < 0) return; // already removed, moved on or replaced: nothing to undo
          draft.media.splice(at, 1);
          closeAltEditor(false); // the row edits a media slot that may no longer exist
          const words = String(draft.text || '').replace(/\s+$/, '');
          editorApi.setText(words ? words + '\n\n' + quotes[0].quote : quotes[0].quote);
          editorApi.sync();
          scheduleSave();
          paintCount();
          renderThumbs();
          toast(t('Couldn’t find that note, so it was pasted as text.'), 'info');
        });
        return true;
      },
    });
    editorApi.editor.classList.add('compose-editor-lg');
    $('compose-slot').append(editorApi.wrap);
    editorApi.setText(draft.text);
    buildToolbar();
    // After the toolbar, because that is what builds the poll editor: a poll restored
    // from the slot above has nothing to paint into until it exists.
    paintCount();
    // THE DRAFT'S OWN RUNG FIRST, then the account's. Seeding from Settings alone meant an
    // account that had asked for 20 bits got none of them here, and seeding from Settings
    // over a draft meant a rung chosen in the panel a second before pressing Expand was
    // thrown away on arrival. Both are the same mistake: the difficulty is a decision
    // about this note, and it travels with it.
    powForThisPost = await seedPow(saved);
    repaintPow();
    buildTabs();
    // OPENED FROM THE PANEL'S "Open saved drafts" with this tab as the default composer: the
    // list is the first thing on screen. The marker is dropped from the address so a reload
    // returns to the draft instead of the list.
    if (location.hash === '#drafts') {
      try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {}
      listFirst = true;
      showTab('drafts');
    }
    renderThumbs();
    paintCount();
    document.dispatchEvent(new CustomEvent('sidecar-slot')); // a reload on the poll lights Poll
    editorApi.focus();
    // Memeify takes focus from the editor when the panel's Expand handed it over.
    openHandedMemeify(saved);

    $('compose-post').addEventListener('click', () => {
      if (mining) return composer.powCancel();
      if (countdown) return; // the review window owns the screen while it runs
      // Dev builds: an event ID typed for reply-by-id but never loaded would otherwise go
      // out as a plain note. The field exists only in a dev build.
      if (devReplyField && devReplyField.isConnected && devReplyField.value.trim() && !replyTo) {
        $('compose-err').textContent = t('Press Reply to this event first, or clear the field.');
        return;
      }
      reviewThenPost();
    });

    // THE PANEL BESIDE THIS TAB NEVER TAKES ITS FOCUS. Unlocking there would otherwise
    // leave this page still saying Unlock to post until something else happened to it,
    // so the worker says so instead. It already broadcast the lock for the same reason.
    chrome.runtime.onMessage.addListener((msg, sender) => {
      // A QUOTE TAPPED IN THE PANEL while this tab holds the note (takeQuote), instead of
      // the tap being lost behind "already open in a tab".
      // From one of Sidecar's own pages only. A content script also reaches this
      // listener, but it speaks from the web page's address, never the extension's.
      if (msg && msg.type === 'SIDECAR_COMPOSE_QUOTE') {
        if (isOverlay) return;
        if (!sender || sender.id !== chrome.runtime.id ||
            !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return;
        takeQuote(msg.ref, msg.post).catch(() => {});
        return;
      }
      // SWITCH TO ANOTHER DRAFT, sent by the panel when Expand is pressed while this tab
      // is already open on something else. Focusing it without this showed whatever was
      // already here, which is how a reply arrived looking like a blank new note.
      // NEW NOTE, tapped on the panel's compose button while this tab holds the note: it
      // goes aside in Saved drafts and an empty note opens (newDraft). Same senders only.
      if (msg && msg.type === 'SIDECAR_COMPOSE_NEW') {
        if (isOverlay) return;
        if (!sender || sender.id !== chrome.runtime.id ||
            !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return;
        if (!receiptShown && !replyId && !pollSlot) newDraft(typeof msg.text === 'string' ? msg.text : '').catch(() => {});
        return;
      }
      if (msg && msg.type === 'SIDECAR_COMPOSE_OPEN') {
        handleComposeOpen(msg);
        return;
      }
      if (!msg || msg.type !== 'SIDECAR_EVENT') return;
      if (msg.event !== 'locked' && msg.event !== 'unlocked') return;
      if (state) state.locked = msg.event === 'locked';
      if (msg.event === 'locked') relayDrafts.forgetOpened();
      paintLocked();
      if (msg.event === 'unlocked') {
        toast(t('Unlocked. Your draft is still here.'), 'success');
        // AND SAVED, NOW THAT THE STORE ANSWERS. A save attempted while the store was
        // locked fails, and persistDraft swallows it on purpose — but everything typed
        // since the lock existed only in this page's memory, so the unlock is the
        // moment it can finally land. Without this flush, closing the tab the wrong
        // way (a crash, a discarded tab, a browser quit) loses the last stretch of
        // the note while the earlier text, saved before the lock, looks fine.
        flushUnsaved();
      }
    });
    // BACK TO THE PANEL: the pop-in, the way back from Expand. Only for a note or a reply,
    // kind 1, which the panel's composer writes too; a poll, an article or a recipe stays
    // here, where its form is. The panel is asked to open in the click itself, before
    // anything is awaited, since the browser allows that only in the click. Then the draft
    // is written, the panel is told which slot (sidepanel.js, takeComposeReturn) and this tab
    // closes, so the slot has one writer, as it does after Expand.
    function wirePopin() {
      const popin = $('compose-popin');
      const sheet = document.querySelector('.compose-sheet');
      if (!popin || !sheet) return;
      popin.append(icon('popin'));
      let me = null;
      try { chrome.tabs.getCurrent((tab) => { void chrome.runtime.lastError; me = tab || null; }); } catch (_) {}
      syncPopin = () => {
        const pane = $('compose-drafts-pane');
        const mode = sheet.dataset.mode || 'note';
        const off = receiptShown || busy() || pollSlot || !!draft.poll || !!(state && state.locked) || mode !== 'note'
          || sheet.classList.contains('is-reviewing') || !!(pane && !pane.classList.contains('hidden'));
        popin.classList.toggle('hidden', off);
        const label = replyTo ? t('Reply in the panel') : t('Write in the panel');
        popin.title = label;
        popin.setAttribute('aria-label', label);
      };
      new MutationObserver(() => syncPopin()).observe(sheet, { attributes: true, attributeFilter: ['class', 'data-mode'] });
      const pane = $('compose-drafts-pane');
      if (pane) new MutationObserver(() => syncPopin()).observe(pane, { attributes: true, attributeFilter: ['class'] });
      syncPopin();
      popin.addEventListener('click', () => {
        if (popin.disabled || popin.classList.contains('hidden') || busy()) return;
        try {
          if (chrome.sidePanel && chrome.sidePanel.open && me && me.windowId != null) chrome.sidePanel.open({ windowId: me.windowId }).catch(() => {});
          else if (typeof browser !== 'undefined' && browser.sidebarAction) browser.sidebarAction.open().catch(() => {});
        } catch (_) {}
        popin.disabled = true;
        const back = {
          id: (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random(),
          replyId: replyId || null, pubkey: state && state.activePubkey, windowId: me ? me.windowId : null, at: Date.now(),
        };
        flushDraft()
          // The panel is where notes open from now on, as the panel's pop-out made it this tab.
          // Before the close, which ends this page; a failed save still hands the note back.
          .then(() => call({ type: 'SIDECAR_SET_SETTINGS', settings: { composeInTab: false } }).catch(() => {}))
          .then(() => chrome.storage.session.set({ sidecar_compose_return: back }))
          .then(() => window.close(), () => { popin.disabled = false; });
      });
    }
    // A LARGER CARD, until it is made smaller again: the setting composeLarge, which settings
    // sync carries to other browsers. The class does the rest (styles.css), and the floating
    // Post bar follows the card's size.
    function wireSize() {
      const btn = $('compose-size');
      if (!btn || isOverlay) return;
      const isBig = () => document.documentElement.classList.contains('compose-big');
      const paint = () => {
        btn.replaceChildren(icon(isBig() ? 'shrink' : 'grow'));
        const label = isBig() ? t('Collapse') : t('Expand');
        btn.title = label;
        btn.setAttribute('aria-label', label);
      };
      btn.addEventListener('click', () => {
        setCardSize(!isBig());
        paint();
        call({ type: 'SIDECAR_SET_SETTINGS', settings: { composeLarge: isBig() } }).catch(() => {});
      });
      // Changed in another composer tab, or by a sync from another browser.
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.sidecar_settings) return;
        const now = (changes.sidecar_settings.newValue || {}).composeLarge;
        if (typeof now !== 'boolean' || now === isBig()) return;
        setCardSize(now);
        paint();
      });
      paint();
      btn.classList.remove('hidden');
    }
    // Two ways out, the same way out. In overlay mode, xBtn and backdrop/Escape were
    // already wired before target resolution so a slow lookup can be cancelled immediately.
    const leave = () => { flushUnsaved().then(() => window.close()); };
    if (!isOverlay) {
      x.addEventListener('click', leave);
      wirePopin();
      wireSize();
    } else {
      const popout = $('compose-popout');
      if (popout && (replyTo || overlayQuote)) {
        popout.append(icon('popout'));
        popout.classList.remove('hidden');
        popout.addEventListener('click', async () => {
          if (busy()) return;
          // The tab writes in the note slot, and so does a note open in the panel.
          if (overlayQuote && (await draftOpenInPanel()) === state.activePubkey) {
            toast(t('Finish the note open in the side panel first.'), 'error');
            return;
          }
          clearTimeout(saveTimer);
          saveTimer = null;
          try {
            const all = (await call({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })) || {};
            const entry = {
              ...(all[dkey] || {}),
              text: draft.text || '',
              media: Array.isArray(draft.media) ? draft.media : [],
              savedAt: Date.now(),
            };
            if (replyTo) entry.replyTo = replyTo;
            if (draft.pow) entry.pow = draft.pow;
            if (draft.sensitive) entry.sensitive = true;
            else delete entry.sensitive;
            const postAs = typeof postPubkey !== 'undefined' ? postPubkey : null;
            if (postAs && state && postAs !== state.activePubkey) entry.postAs = postAs;
            else delete entry.postAs;
            all[dkey] = entry;
            await call({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: all });
          } catch (_) {}
          overlayDismissed = true;
          await call({ type: 'SIDECAR_EXPAND_REPLY_OVERLAY', replyId: replyTo ? replyTo.id : null, note: overlayNote }).catch(() => {});
        });
      }
    }

    // A tab can be closed without pressing anything, and the 400ms debounce means the
    // last sentence is the one at risk. Cancel and the close box chain their close off
    // the save, so they were never the problem.
    //
    // VISIBILITYCHANGE IS THE ONE THAT ARRIVES. beforeunload fires as the document is
    // being torn down, and persistDraft is an async round trip through the worker: the
    // page can be gone before the write lands, which is why the guidance everywhere is
    // not to start async work there. Hiding a tab fires visibilitychange first and the
    // document stays alive afterwards, so the write completes. Switching tabs saves too,
    // which costs one storage write and means the draft is already safe by the time
    // anything closes.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushUnsaved();
      else refreshWho();
    });
    // Focus as well as visibility: a second window can be raised over this one without
    // the tab ever having been hidden.
    window.addEventListener('focus', refreshWho);
    // Kept as a backstop for the paths visibilitychange can miss, and harmless when the
    // write does not land, since by then the other one usually has.
    window.addEventListener('beforeunload', flushUnsaved);
  }

  // The card was held back by compose-boot.js until it had a theme and a draft in it.
  const shown = () => document.documentElement.classList.remove('compose-booting');
  // Up and holding a draft: the side panel keeps a list of composer tabs, to say "Draft
  // saved" when one is closed, and this is how it hears of one that opened after its
  // last look (sidepanel.js noteComposeTabs).
  const announce = () => {
    if (isOverlay) return;
    try { chrome.runtime.sendMessage({ type: 'SIDECAR_EVENT', event: 'composeTabUp' }).catch(() => {}); } catch (_) {}
  };
  boot().then(() => { shown(); announce(); }, (e) => {
    shown();
    document.body.innerHTML = '';
    if (isOverlay) return;
    document.body.append(h('p', { className: 'hint compose-empty', textContent: e.message || t('Sidecar could not open the composer.') }));
  });
})();
