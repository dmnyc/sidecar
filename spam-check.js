// Sidecar — the spam check, shared by the panel and the watch tab (isolated module).
//
// The bell and a stream's chat ask the same question of the same model (nspam.js): is this
// stranger's message a bot's? The panel's bell and chat, and the chat under a video in the
// watch tab, all answer it here, so the tab cannot drift from the panel. What each page
// knows (the account, the setting, the follow list, the network, how a note is fetched) it
// hands in; the rules are only here.
//
// Loads after nspam.js and wot.js, before the page that uses it. Fails open everywhere: no
// nspam.js, no model, no account, and nothing is judged.
(() => {
  'use strict';

  // ---- nspam: a second opinion on strangers' replies ----
  // THE WEB OF TRUST KNOWS YOUR CIRCLE AND NOTHING ABOUT A STRANGER; nspam knows nothing about
  // your circle and something about the stranger, from how their replies read. So it only ever
  // re-sorts the out-of-network group: a reply it clearly takes for a person's (LIFT or under)
  // joins your list, and one it takes for a bot's (LABEL or over) stays in the group marked
  // "Likely spam". Its calibration is nearly a step, so almost every score is 0 or 1 and the
  // two lines are far apart. Nothing is hidden, and with no model loaded the bell sorts as it
  // always did: fail open, like the trust set.
  const LIFT = 0.05;
  const LABEL = 0.9;
  let model = null;
  let loading = null;
  // The model, loaded once per page; the promise while it loads, null once it has (or could not).
  function warm() {
    if (model || loading || !self.SidecarNspam) return loading;
    loading = fetch(chrome.runtime.getURL('models/nspam.bin'))
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('nspam model: ' + r.status))))
      .then((buf) => { model = self.SidecarNspam.load(buf); })
      .catch(() => { /* no model: the bell sorts by the trust set alone */ })
      .finally(() => { loading = null; });
    return loading;
  }

  // A LINK IS NEVER LIFTED. The model reads a stranger's one short reply pushing a domain
  // ("👀 LOok At tHis: one.example.cc") as a person's, sure of it, and lifting it put spam at the
  // top of the bell. A reply with a link or a bare domain stays in the group, as every
  // stranger's did before; the model lifts conversation only. nostr: references are not links.
  // A picture or a video is not that kind of link: people answer with GIFs and photos all the
  // time, and bait points at a page. One is known by its file ending or its Blossom hash.
  // A domain ends in a lowercase name, which "point.Agreed" with its space left out does not.
  const NSPAM_URL = /https?:\/\/|www\./i;
  const NSPAM_DOMAIN = /(^|[^\w@.\/-])[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[a-z]{2,}(?![\w-])/;
  const NSPAM_MEDIA = /https?:\/\/\S+?(\.(png|jpe?g|gif|webp|avif|heic|svg|mp4|webm|mov|m4v)|\/[0-9a-f]{64}(\.\w{2,5})?)(\?\S*)?(?=\s|$)/gi;
  const carriesLink = (ev) => {
    const text = String((ev && ev.content) || '').replace(/nostr:[a-z0-9]+/gi, '').replace(NSPAM_MEDIA, ' ');
    return NSPAM_URL.test(text) || NSPAM_DOMAIN.test(text);
  };

  // Out-of-network events in; each scored reply's score by id, and the ids to lift. An author's
  // replies are scored together, newest first, up to ten: that is how the model reads them.
  // `m` is the loaded model unless one is handed in (the tests run the real one this way).
  function judgeStrangers(events, m = model) {
    const N = self.SidecarNspam;
    const scores = new Map();
    const lift = new Set();
    if (!m || !N) return { scores, lift };
    const byAuthor = new Map();
    for (const ev of events) {
      if (!N.scorable(ev)) continue;
      const mine = byAuthor.get(ev.pubkey) || [];
      if (!mine.some((x) => x.id === ev.id)) mine.push(ev);
      byAuthor.set(ev.pubkey, mine);
    }
    for (const mine of byAuthor.values()) {
      mine.sort((x, y) => y.created_at - x.created_at);
      let r = null;
      try { r = N.score(m, mine); } catch (_) { /* unscored, so unmoved */ }
      if (!r) continue;
      for (const ev of mine) {
        scores.set(ev.id, r.score);
        if (r.score <= LIFT && !carriesLink(ev)) lift.add(ev.id);
      }
    }
    return { scores, lift };
  }

  // WHETHER THE SPAM CHECK RUNS, for this account: the bell's "sort by your network" switch.
  // Each account keeps its own network, so the switch is each account's too (notifWotFilterBy).
  // An account that never chose follows the switch as it was when it was one setting for
  // everyone, so nothing changes on the update; off only when turned off.
  function wotFilterFor(settings, pubkey) {
    const by = settings && settings.notifWotFilterBy;
    if (by && pubkey && typeof by[pubkey] === 'boolean') return by[pubkey];
    return !(settings && settings.notifWotFilter === false);
  }

  // The note a message points to, when the message is nothing but a link to it: nostr:note1…
  // or nevent1…, or a client's address for one (njump.to/nevent1…, …/e/note1…). Its id, or
  // null for anything that says something of its own.
  function noteLinkOnly(text, NT) {
    const m = String(text || '').trim().match(/^(?:nostr:|https?:\/\/\S*?\/)?((?:note|nevent)1[02-9ac-hj-np-z]+)\/?$/i);
    if (!m || !NT) return null;
    try {
      const d = NT.nip19.decode(m[1].toLowerCase());
      if (d.type === 'note') return d.data;
      if (d.type === 'nevent') return d.data.id;
    } catch (_) {}
    return null;
  }

  // ---- a stream's chat ----
  // What a page hands in, `io`:
  //   me()                the account on screen, or null while it cannot be read
  //   enabled()           whether the check runs for it (wotFilterFor)
  //   follows(me)         that account's follow list (pubkeys or { pubkey }) once known, else null
  //   loadFollows(me)     reads it (a promise); waited for briefly
  //   network(me)         that account's network set (wot.js), else null
  //   fetchNote(id)       the note with that id, or null
  //   NT                  nostr-tools, for reading a note link

  // THE BELL'S SPAM CHECK, FOR THE CHAT. Strangers only: you, the people you follow and
  // your network show as they are. A stranger's message is read by the same model the bell
  // uses, shaped as the reply it was trained on, and one it is sure of (LABEL) comes back to
  // be folded, not hidden. A message that is only a link to a note says nothing on its own
  // and is the usual shape of chat spam, so the note it points to is read with it. Fails
  // open: no model, no account or the sort switched off, and nothing comes back.
  async function judgeChat(events, io) {
    const me = io.me();
    if (!me || !io.enabled() || !self.SidecarNspam || !Array.isArray(events) || !events.length) return [];
    await (warm() || Promise.resolve());
    if (!model) return [];
    const set = io.network(me);
    const net = set && set.size && self.SidecarWot ? set : null;
    // WHO YOU FOLLOW, KNOWN FIRST. With no network yet, your follows are told apart by your
    // follow list alone, and before it had loaded they were all strangers: the chat folded
    // the people you follow. So it is waited for, briefly; still unknown, nothing is folded.
    if (!net && !io.follows(me)) await Promise.race([Promise.resolve().then(() => io.loadFollows(me)).catch(() => []), new Promise((r) => setTimeout(r, 3000))]);
    if (!net && !io.follows(me)) return [];
    if (io.me() !== me) return [];
    const follows = new Set((io.follows(me) || []).map((f) => (f && f.pubkey) || f));
    const shims = [];
    for (const ev of events) {
      if (!ev || ev.pubkey === me || follows.has(ev.pubkey) || (net && self.SidecarWot.inNetwork(net, ev.pubkey))) continue;
      let content = String(ev.content || '');
      const ref = noteLinkOnly(content, io.NT);
      if (ref) {
        const note = await Promise.resolve().then(() => io.fetchNote(ref)).catch(() => null);
        if (note && note.content) content = note.content + '\n' + content;
      }
      shims.push({ id: ev.id, pubkey: ev.pubkey, created_at: ev.created_at, kind: 1, tags: [['e', ev.id]], content });
    }
    const { scores } = judgeStrangers(shims);
    return [...scores].filter(([, score]) => score >= LABEL).map(([id]) => id);
  }

  // Whether a message from this person needs no check: you, someone you follow, someone in
  // your network, or the check is not running. The chat shows these at once and holds the
  // rest until judgeChat() answers. Only what is already loaded; nothing is fetched.
  function vouchedInChat(pubkey, io) {
    const me = io.me();
    if (!me || !io.enabled() || !self.SidecarNspam || pubkey === me) return true;
    const follows = io.follows(me);
    if (follows && follows.some((f) => ((f && f.pubkey) || f) === pubkey)) return true;
    const net = io.network(me);
    return !!(net && self.SidecarWot && self.SidecarWot.inNetwork(net, pubkey));
  }

  // Whose pictures the chat may load on sight: you, someone you follow, someone in your
  // network. Unlike vouchedInChat this does not lapse when the spam check is off: loading a
  // stranger's image tells their server you are reading, so it waits for a tap either way.
  function trustedInChat(pubkey, io) {
    const me = io.me();
    if (!me) return false;
    if (pubkey === me) return true;
    const follows = io.follows(me);
    if (follows && follows.some((f) => ((f && f.pubkey) || f) === pubkey)) return true;
    const net = io.network(me);
    return !!(net && self.SidecarWot && self.SidecarWot.inNetwork(net, pubkey));
  }

  const api = {
    LIFT, LABEL, warm, model: () => model, carriesLink, judgeStrangers, wotFilterFor, noteLinkOnly,
    judgeChat, vouchedInChat, trustedInChat,
  };
  if (typeof self !== 'undefined') self.SidecarSpamCheck = api;
  if (typeof globalThis !== 'undefined') globalThis.SidecarSpamCheck = api;
})();
