// Sidecar approval/unlock prompt — opened as a popup window by the service worker when a
// web page calls window.nostr and we need the user to approve (and possibly unlock).

(function () {
  'use strict';

  // Translation (i18n.js, loaded first). tSec marks the text a native speaker must review
  // before a language ships: this window is where people decide what to sign and pay.
  const I18N = self.SidecarI18n;
  const { t, tn, tSec } = I18N;

  const params = new URLSearchParams(location.search);
  const promptId = params.get('id');

  const $ = (id) => document.getElementById(id);
  const els = {
    host: $('host'),
    ask: $('ask'),
    preview: $('preview'),
    decryptNote: $('decrypt-note'),
    account: $('account'),
    switchToggle: $('switch-toggle'),
    switchMenu: $('switch-menu'),
    bindPayer: $('bind-payer'),
    bindPayerBox: $('bind-payer-box'),
    bindPayerLabel: $('bind-payer-label'),
    acctMenu: $('acct-menu'),
    unlock: $('unlock'),
    pin: $('pin'),
    error: $('error'),
    pinError: $('pin-error'),
    allow: $('allow'),
    trust: $('trust'),
    reject: $('reject'),
    remember: $('remember'),
    rememberBudget: $('remember-budget'),
    budgetAmount: $('budget-amount'),
    graduated: $('graduated'),
    graduatedMsg: $('graduated-msg'),
    graduatedCap: $('graduated-cap'),
    graduatedYes: $('graduated-yes'),
    graduatedNo: $('graduated-no'),
    relaxHint: $('relax-hint'),
    trustNudge: $('trust-nudge'),
    autozapOffer: $('autozap-offer'),
    autozapOfferBox: $('autozap-offer-box'),
    autozapOfferLabel: $('autozap-offer-label'),
    payAnywhereOffer: $('payanywhere-offer'),
    payAnywhereOfferBox: $('payanywhere-offer-box'),
    payDisable: $('pay-disable'),
    payDisableBtn: $('pay-disable-btn'),
  };

  // A typed or pasted number as whole digits: the same rule as wholeNumber in sidepanel.js.
  const DIGIT_ZEROS = [0x660, 0x6f0, 0x966, 0xe50];
  const wholeNumber = (text) => text.replace(/\p{Nd}/gu, (d) => {
    const c = d.charCodeAt(0);
    const zero = DIGIT_ZEROS.find((z) => c >= z && c < z + 10);
    return zero ? String(c - zero) : d;
  }).trim().replace(/[.,\u066b]\d{1,2}$/, '').replace(/[^0-9]/g, '');

  // Same transport, same reason as sidepanel.js — see the long note on bg() there (#224).
  // A promise with no reject path plus an MV3 worker that dies at ~30s idle means a
  // request caught by the teardown never settles.
  //
  // It matters more here than in the panel. This window IS the approval: if a send hangs,
  // the prompt sits there looking like it is thinking while the site waits on a decision
  // that will never arrive. Rejecting at least lets the surface say so.
  const SEND_TIMEOUT_MS = 30000;
  function send(message, timeoutMs) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(
        () => finish(reject, new Error(t('Sidecar’s background worker did not respond.'))),
        timeoutMs || SEND_TIMEOUT_MS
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

  // The multi-account "Heads up!" state, shared with the panel via
  // chrome.storage.local: dismissed (the explainer was Seen, the compact caption
  // remains) and optedOut (the note as a whole was told to go away). Both resolve
  // BEFORE the first render — the read is async, and a confirm painted before it
  // completed used to show the full explainer again even after it was dismissed.
  let sharedHeadsUp = { dismissed: false, optedOut: false };
  const sharedHeadsUpReady = new Promise((resolve) => {
    chrome.storage.local.get(['sharedHeadsUpDismissed', 'sharedHeadsUpOptOut'], (r) => {
      sharedHeadsUp = {
        dismissed: !!(r && r.sharedHeadsUpDismissed),
        optedOut: !!(r && r.sharedHeadsUpOptOut),
      };
      resolve();
    });
  });

  // What the site is asking, as the line under its host. Whole phrases rather than
  // "wants to " glued to a verb, so a language can order the sentence its own way. Built
  // when drawn, not at load, so a translation that arrives after load is the one shown.
  function methodAsk(method) {
    const asks = {
      getPublicKey: tSec('wants to see your public key (npub)'),
      signEvent: tSec('wants to sign an event with your key'),
      getRelays: tSec('wants to read your relay list'),
      'nip04.encrypt': tSec('wants to encrypt a message (NIP-04)'),
      'nip04.decrypt': tSec('wants to decrypt a message (NIP-04)'),
      'nip44.encrypt': tSec('wants to encrypt a message (NIP-44)'),
      'nip44.decrypt': tSec('wants to decrypt a message (NIP-44)'),
      'webln.getInfo': tSec('wants to see your wallet info'),
      'webln.getBalance': tSec('wants to see your wallet balance'),
      'webln.makeInvoice': tSec('wants to create a Lightning invoice'),
      reply: tSec('Unlock Sidecar to reply to this post'),
    };
    return asks[method] || tSec('wants to {{method}}', { method });
  }

  // A site opened a text that holds a secret. The line under the host names it and nothing more:
  // most of the time an app is only loading messages. Same words in prompt.js and sidepanel.js.
  function secretAsk(kind) {
    if (kind === 'wallet') return tSec('wants to read a wallet connection');
    if (kind === 'signer') return tSec('wants to read a remote signer connection');
    if (kind === 'seed') return tSec('wants to read a recovery phrase');
    return tSec('wants to read a message that contains a private key');
  }
  function secretNote(w) {
    if (w.kind === 'wallet') return tSec('Apps read this to connect a wallet. Allow it only if you use this wallet here. This site won’t ask again for the same one.');
    if (w.kind === 'signer') return tSec('Apps read this to connect a signer. Allow it only if you use this signer here. This site won’t ask again for the same one.');
    if (w.kind === 'seed') return tSec('Whoever has this phrase can take everything in the wallet. Allow it only if you use that wallet on this site, or are restoring it here. This site won’t ask again for the same one.');
    const whose = w.whose === 'other' ? tSec('It isn’t the key to any of your saved accounts.') + ' '
      : w.whose === 'locked' ? tSec('A password locks the key, so it can’t be checked against your accounts.') + ' ' : '';
    return whose + tSec('Apps open your messages when you sign in. Allow this only if you trust this site with the key. It won’t ask again for this message.');
  }

  // A SIGN CARD SAYS WHAT IT SIGNS: the kind's name in the line under the host, so a run of
  // cards from one site can be told apart. A parameter after a colon, so no language has to
  // build an article around it; an unrecognized kind keeps the general line. Same as
  // approvalAsk in sidepanel.js.
  function signAsk(d) {
    if (d && d.secretWarning && /^(decrypt|read-secret)$/.test(d.secretWarning.direction)) return secretAsk(d.secretWarning.kind);
    if (d && d.secretWarning && d.secretWarning.direction === 'read-wallet') {
      return tSec('wants to read your wallet connection');
    }
    if (d && d.secretWarning && d.secretWarning.direction === 'read-seed') {
      return tSec('wants to read your wallet’s recovery phrase');
    }
    if (d && d.method === 'signEvent') {
      const ev = d.params && (d.params.event || d.params);
      const label = ev && ev.kind != null ? kindLabels()[ev.kind] : null;
      if (label) return tSec('wants to sign: {{kind}}', { kind: label });
    }
    return methodAsk(d && d.method);
  }

  let data = null;
  let isPayment = false;
  // A LARGE PAYMENT TAKES A SECOND PRESS, here as in the panel's own sends: at this many
  // sats or more the Pay button first reads "Confirm amount above" in the secondary style,
  // and only once pressed becomes the payment. The background also never lets a budget
  // pay this much without this card. Same value as LARGE_SEND_SATS in sidepanel.js and
  // background.js; test/large-send-pages.test.js holds the three together.
  const LARGE_SEND_SATS = 5000;
  const LARGE_SEND_WINDOW_MS = 15000;
  let largeArmed = false;
  let largeTimer = null;
  // NOTHING BUT "NO" WORKS FOR A MOMENT after a card appears or changes. The next card puts its
  // button where the last one's was, so the second half of a double-click used to answer a
  // question nobody had read: 10 sats approved, then 4,999 with it. The same after the first
  // press on a large payment and after "I understand", which are two decisions, not one
  // double-click. A press during the wait starts a shorter one, so a held-down Enter never gets
  // through. The buttons keep their look: graying them for 0.6 s on every card reads as a fault.
  // Twin of the one in sidepanel.js.
  const SETTLE_MS = 600;
  let readyAt = Infinity; // set once this window has drawn its card
  function settle() { readyAt = Date.now() + SETTLE_MS; }
  function pressTooSoon() {
    const now = Date.now();
    if (now >= readyAt) return false;
    if (readyAt !== Infinity) readyAt = Math.max(readyAt, now + SETTLE_MS / 2);
    return true;
  }
  const largeSendLimit = () => (data && Number.isFinite(data.largeSendSats) && data.largeSendSats >= 1 ? data.largeSendSats : LARGE_SEND_SATS);
  const isLargePayment = () => isPayment && data.amountSats != null && data.amountSats >= largeSendLimit();
  function paintPay() {
    const ask = isLargePayment() && !largeArmed;
    els.allow.textContent = ask ? tSec('Confirm amount above')
      : data.amountSats != null ? tSec('Pay {{amount}} sats', { amount: fmtSats(data.amountSats) }) : tSec('Pay');
    els.allow.classList.toggle('primary', !ask);
    els.allow.classList.toggle('secondary', ask);
  }
  let graduatedDeclined = false; // "Not now" pressed on the graduated row of this card
  let chosenPubkey = null; // login (getPublicKey) prompts only — see canOfferAccountSwitch in background.js
  let payFrom = null;      // payment prompts only: another account picked to pay from, or null for the card's own
  // Which cut of the placeholder garnish this window is drawing — set once the theme
  // arrives with the request (see the note beside THEMES below). The white default is
  // right until we know otherwise, since Speakeasy is also the fallback theme.
  let avatarPh = 'icons/avatar-default.svg';

  function fmtSats(n) {
    return I18N.fmtNum(Number(n));
  }

  // Human-readable labels for the event kinds sites most commonly ask Sidecar to
  // sign (not exhaustive — see https://nips.nostr.com for the full registry).
  // Built when drawn, not at load, so a translation that arrives after load is the
  // one shown. Every label is tSec: it names what is being signed.
  function kindLabels() {
    return {
      0: tSec('Profile metadata'), 1: tSec('Note'), 3: tSec('Follow list'), 4: tSec('Encrypted DM (legacy)'),
      5: tSec('Delete request'), 6: tSec('Repost'), 7: tSec('Reaction'), 8: tSec('Badge award'), 9: tSec('Chat message'),
      11: tSec('Thread'), 13: tSec('Seal'), 14: tSec('Direct message'), 15: tSec('File message'), 16: tSec('Generic repost'),
      17: tSec('Reaction (website)'), 20: tSec('Picture'), 21: tSec('Video'), 22: tSec('Short video'),
      62: tSec('Request to vanish'),
      1018: tSec('Poll response'), 1063: tSec('File metadata'), 1068: tSec('Poll'), 1111: tSec('Comment'),
      1222: tSec('Voice message'), 1244: tSec('Voice message reply'), 1311: tSec('Live chat message'),
      1337: tSec('Code snippet'), 1984: tSec('Report'), 1985: tSec('Label'),
      4454: tSec('DM device key'), 4455: tSec('DM key transfer'), 4550: tSec('Community post approval'),
      9041: tSec('Zap goal'), 9321: tSec('Nutzap'), 9734: tSec('Zap request'), 9735: tSec('Zap receipt'), 9802: tSec('Highlight'),
      10000: tSec('Mute list'), 10001: tSec('Pin list'), 10002: tSec('Relay list'), 10003: tSec('Bookmark list'),
      10004: tSec('Communities list'), 10005: tSec('Public chats list'), 10006: tSec('Blocked relays list'),
      10007: tSec('Search relays list'), 10008: tSec('Profile badges'), 10009: tSec('Groups list'),
      10012: tSec('Favorite relays list'), 10015: tSec('Interests list'), 10020: tSec('Media follows'),
      10030: tSec('Emoji list'), 10040: tSec('Trust provider list'), 10044: tSec('DM encryption key'), 10050: tSec('DM relay list'),
      10063: tSec('Blossom server list'),
      13194: tSec('Wallet info'), 22242: tSec('Relay auth'), 23194: tSec('Wallet request'), 23195: tSec('Wallet response'),
      24133: tSec('Remote signing handshake'), 24242: tSec('Blossom authorization'), 27235: tSec('HTTP auth'),
      30000: tSec('Follow set'), 30002: tSec('Relay set'), 30003: tSec('Bookmark set'), 30004: tSec('Curation set'),
      30005: tSec('Video set'), 30008: tSec('Badge set'), 30009: tSec('Badge definition'), 30015: tSec('Interest set'),
      30017: tSec('Marketplace stall'), 30018: tSec('Marketplace product'), 30023: tSec('Long-form article'),
      30024: tSec('Article draft'), 30030: tSec('Emoji set'), 30040: tSec('Publication index'),
      30041: tSec('Publication content'), 30078: tSec('App data'), 30311: tSec('Live event'),
      30312: tSec('Interactive room'), 30313: tSec('Conference event'), 30315: tSec('User status'),
      30402: tSec('Classified listing'), 30403: tSec('Classified listing draft'), 30818: tSec('Wiki article'),
      31234: tSec('Draft event'), 31922: tSec('Calendar event (date)'), 31923: tSec('Calendar event (time)'),
      31924: tSec('Calendar'), 31925: tSec('Calendar RSVP'), 31989: tSec('Handler recommendation'),
      31990: tSec('Handler info'), 34235: tSec('Video (addressable)'), 34236: tSec('Short video (addressable)'),
      34550: tSec('Community definition'), 39089: tSec('Starter pack'), 39092: tSec('Media starter pack'),
      39701: tSec('Web bookmark'),
    };
  }
  // Kinds worth a second look before signing: they either move/delete other
  // events, or normally belong to a wallet's own key rather than a NIP-07 site.
  function kindWarnings() {
    return {
      5: tSec('Deletes other events. Make sure you intended this.'),
      62: tSec('Asks relays to delete all of your events. Make sure you intended this.'),
      23194: tSec("Wallet requests are normally signed by the wallet app's own key, not your identity key. Unusual for a site to ask for this."),
      23195: tSec("Wallet responses are normally signed by the wallet app's own key, not your identity key. Unusual for a site to ask for this."),
      24133: tSec('This is a remote-signing handshake. Approving it could hand control of your account to another app or device.'),
    };
  }
  // The number beside the name, always: a translated name alone could be wrong, and the
  // number is what the event actually is (docs/i18n-design.md §3.7).
  function kindLabel(kind) {
    if (kind == null) return '—';
    const label = kindLabels()[kind];
    if (label) return kind + ' · ' + label;
    // Not in the table, but the range still says something: ephemeral, replaceable or
    // addressable (event-summary.js). The number stays, as it does for every kind.
    const range = self.SidecarEventSummary.kindRange(kind);
    if (range === 'ephemeral') return tSec('{{kind}} (ephemeral event)', { kind });
    if (range === 'replaceable') return tSec('{{kind}} (replaceable event)', { kind });
    if (range === 'addressable') return tSec('{{kind}} (addressable event)', { kind });
    return tSec('{{kind}} (unrecognized kind)', { kind });
  }
  // An ephemeral event is not a caution: it is only passed on, and nothing of the
  // account's is replaced. The card says so in a calm note, not the amber box that
  // means "review before approving" (kind-warn without kind-note).
  function kindIsNote(kind) {
    return kind != null && !kindWarnings()[kind] && !kindLabels()[kind]
      && self.SidecarEventSummary.kindRange(kind) === 'ephemeral';
  }
  function kindWarning(kind) {
    if (kind == null) return null;
    if (kindWarnings()[kind]) return kindWarnings()[kind];
    if (kindLabels()[kind]) return null;
    // Said by what the range does to the account's events, not as a bare "unrecognized".
    // An ephemeral event is passed on and not kept; the other two replace an earlier one.
    const range = self.SidecarEventSummary.kindRange(kind);
    if (range === 'ephemeral') return tSec('Ephemeral: relays pass it on without keeping it. It’s still signed by your key.');
    if (range === 'replaceable') return tSec('Replaces your last event of this kind. Review carefully before approving.');
    if (range === 'addressable') return tSec('Replaces your earlier event with the same identifier. Review carefully before approving.');
    return tSec('Unrecognized event kind. Review carefully before approving.');
  }
  // WHAT A DELETION REACHES, in rows: how many things a kind 5 names, and which relays a Request
  // to Vanish is for. Duplicated in sidepanel.js — same rows on both approval surfaces.
  function deletionRows(ev, data) {
    if (ev.kind === 5) return data.deletionCount ? [[tSec('Items to delete'), I18N.fmtNum(data.deletionCount)]] : [];
    if (ev.kind !== 62) return [];
    const relays = (Array.isArray(ev.tags) ? ev.tags : [])
      .filter((x) => Array.isArray(x) && x[0] === 'relay' && x[1]).map((x) => String(x[1]));
    if (!relays.length) return [];
    return [[tSec('Relays'), relays.includes('ALL_RELAYS') ? tSec('All relays')
      : clampText([...new Set(relays.map((r) => r.replace(/^wss?:\/\//i, '').replace(/\/$/, '')))].join(', '), 120)]];
  }
  // A trusted site past its hourly limit (manyDeletions, background.js).
  function manyDeletionsWarning(data) {
    if (!data.manyDeletions) return null;
    return tSec('This site is deleting a lot. If you sign, it can delete {{max}} more before Sidecar asks again.',
      { max: I18N.fmtNum(data.manyDeletions.max) });
  }
  function isVanish(data) {
    const ev = data.method === 'signEvent' && data.params && (data.params.event || data.params);
    return !!ev && ev.kind === 62;
  }
  // A kind 10040 says which web-of-trust services compute your scores. It is replaceable,
  // so the new list replaces every row of the old one: the card says what the new one
  // holds rather than leaving it to a tag count (nip85.js). Returned as [label, value]
  // pairs. Duplicated in sidepanel.js — same rows on both approval surfaces.
  function trustProviderRows(ev) {
    const N = self.SidecarNip85;
    if (!N) return [];
    const out = [];
    const groups = N.providers(ev);
    const shown = groups.slice(0, 3);
    for (const g of shown) {
      out.push([tSec('Provider'), tSec('{{key}} at {{relay}}', { key: truncMid(g.pubkey, 8, 6), relay: N.relayHost(g.relay) || '—' })]);
      out.push([tSec('Scores'), g.types.map(N.typeLabel).join(', ')]);
    }
    if (groups.length > shown.length) out.push([tSec('More providers'), I18N.fmtNum(groups.length - shown.length)]);
    if (N.hasPrivateRows(ev)) out.push([tSec('Private entries'), tSec('Encrypted, not shown')]);
    else if (!groups.length) out.push([tSec('Providers'), tSec('None')]);
    return out;
  }
  // An empty 10040 is how a service switches itself off, and it switches off every other
  // service the list named too. Said even with no baseline to compare against; when the
  // overwrite guard has a finding, its louder warning says it instead.
  function trustEmptyWarning(ev) {
    const N = self.SidecarNip85;
    if (!N || !ev || ev.kind !== 10040) return null;
    if (N.providers(ev).length || N.hasPrivateRows(ev)) return null;
    return tSec('This empty list stops every web-of-trust service from scoring for you, including any that another app set up.');
  }

  // NIP-98 HTTP auth (kind 27235): say where the signed bearer proof is going from its `u`
  // and `method` tags, with a calm line when the destination isn't the asking page's own
  // origin, and say plainly when the tags are missing or unreadable. Duplicated in
  // sidepanel.js — same words and DOM structure on both approval surfaces.
  function httpAuthCopy(ev, d) {
    const info = self.SidecarEventSummary && self.SidecarEventSummary.httpAuth
      ? self.SidecarEventSummary.httpAuth(ev, { host: d && d.host, origin: d && d.pageOrigin })
      : null;
    if (!info) return null;
    let line;
    if (info.urlStatus === 'valid') {
      if (info.methodStatus === 'valid') {
        line = tSec('Signs a request to {{host}} ({{method}})', { host: info.host, method: info.method });
      } else if (info.methodStatus === 'multiple') {
        line = tSec('Signs a request to {{host}}, with more than one HTTP method named.', { host: info.host });
      } else {
        line = tSec('Signs a request to {{host}}, with no HTTP method named.', { host: info.host });
      }
    } else if (info.urlStatus === 'multiple') {
      line = tSec('More than one destination URL is named.');
    } else if (info.urlStatus === 'invalid') {
      if (info.methodStatus === 'valid') {
        line = tSec('The destination URL isn’t a valid web address ({{method}}).', { method: info.method });
      } else if (info.methodStatus === 'missing') {
        line = tSec('The destination URL isn’t a valid web address, and no HTTP method is named.');
      } else {
        line = tSec('The destination URL isn’t a valid web address.');
      }
    } else if (info.methodStatus === 'valid') {
      line = tSec('No destination URL is named ({{method}}).', { method: info.method });
    } else if (info.methodStatus === 'multiple') {
      line = tSec('No destination URL is named.');
    } else {
      line = tSec('No destination URL or HTTP method is named.');
    }
    const note = info.crossOrigin && info.targetDisplay && info.pageDisplay
      ? tSec('This goes to {{target}}, which isn’t this page’s origin ({{page}}).', {
        target: info.targetDisplay,
        page: info.pageDisplay,
      })
      : null;
    return { line, note };
  }
  function renderHttpAuthSummary(ev, d) {
    const copy = httpAuthCopy(ev, d);
    if (!copy) return null;
    const wrap = document.createElement('div');
    wrap.className = 'http-auth-summary';
    const dest = document.createElement('div');
    dest.className = 'http-auth-dest';
    dest.textContent = copy.line;
    wrap.appendChild(dest);
    if (copy.note) {
      const origin = document.createElement('div');
      origin.className = 'http-auth-origin';
      origin.textContent = copy.note;
      wrap.appendChild(origin);
    }
    return wrap;
  }

  // A request we can't read as an event at all — no integer kind, so there is nothing
  // to label, no tag count, and no content to preview. normalizeSignEventParams in
  // background.js now rejects these at the RPC boundary, so this should be
  // unreachable; it stays because the failure it replaces was a signing card showing a
  // bare "—" where the event should be, with Allow looking as ordinary as ever. If one
  // ever gets through again, say so on the card instead of showing a blank.
  // Duplicated verbatim in sidepanel.js — same words on both approval surfaces.
  const unreadableWarning = () =>
    tSec("Sidecar can't read this request as a nostr event. Don't allow it unless you know what this site is doing.");
  function kindUnreadable(ev) {
    return !Number.isInteger(ev && ev.kind);
  }

  // The renderable note text for an event: kind:1 → its content; kind 6/16 reposts →
  // the embedded original event's content (a repost's content field is that event's
  // JSON). Falls back to the raw content if it isn't a parseable embedded event.
  function noteTextForEvent(ev) {
    if (ev.kind === 6 || ev.kind === 16) {
      try { const inner = JSON.parse(ev.content); if (inner && typeof inner.content === 'string') return inner.content; } catch (_) {}
    }
    return String(ev.content == null ? '' : ev.content);
  }

  // Popup-local, NO-NETWORK "formatted" render. The side panel uses the composer's
  // real renderer (resolving @names + fetching embeds from relays); the popup has no
  // relay/profile access, so here we only do what's free: media on request, linkify URLs,
  // preserve line breaks, and show mentions/embeds as compact tokens (names and embed
  // cards are NOT resolved — that would mean the signing prompt hitting relays).
  const LN_RE = /(https?:\/\/[^\s]+)|(?:nostr:)?(npub1[0-9a-z]{58}|nprofile1[0-9a-z]{50,}|note1[0-9a-z]{58}|nevent1[0-9a-z]{50,}|naddr1[0-9a-z]{50,})/gi;
  const LN_IMG = /\.(?:jpg|jpeg|png|gif|webp|avif)(?:\?\S*)?$/i;
  const LN_VID = /\.(?:mp4|mov|webm|m3u8)(?:\?\S*)?$/i;
  // A site wrote this note, so its pictures and videos load when asked for: fetching one
  // would tell its host that the card is open, and from where. `shown` remembers what was
  // opened, so a redraw keeps it open. The panel's twin is heldMedia in composer-core.js.
  function heldMedia(url, isVideo, make, shown) {
    if (shown.has(url)) return make();
    const b = document.createElement('button');
    b.className = 'note-media-held'; b.type = 'button'; b.title = url;
    b.textContent = isVideo ? t('Show video') : t('Show image');
    b.addEventListener('click', () => {
      shown.add(url);
      const el = make();
      el.tabIndex = -1; // the button had the focus, and it is going
      b.replaceWith(el);
      el.focus({ preventScroll: true });
    });
    return b;
  }
  function renderLightNote(container, text, shown) {
    let last = 0, m;
    LN_RE.lastIndex = 0;
    const flush = (s) => { if (s) container.appendChild(document.createTextNode(s)); };
    while ((m = LN_RE.exec(text)) !== null) {
      if (m.index > last) flush(text.slice(last, m.index));
      if (m[1]) {
        const url = m[1];
        if (LN_IMG.test(url)) {
          const im = document.createElement('img');
          im.className = 'ev-media'; im.referrerPolicy = 'no-referrer';
          im.onerror = () => im.replaceWith(document.createTextNode(url));
          container.appendChild(heldMedia(url, false, () => { im.src = url; return im; }, shown));
        } else if (LN_VID.test(url)) {
          const v = document.createElement('video');
          v.className = 'ev-media'; v.controls = true; v.referrerPolicy = 'no-referrer';
          container.appendChild(heldMedia(url, true, () => { v.src = url; return v; }, shown));
        } else {
          const a = document.createElement('a');
          a.href = url; a.target = '_blank'; a.rel = 'noreferrer noopener'; a.textContent = url;
          container.appendChild(a);
        }
      } else if (m[2]) {
        const bech = m[2];
        const span = document.createElement('span');
        if (/^n(?:pub|profile)1/.test(bech)) {
          span.className = 'ev-mention';
          span.textContent = '@' + bech.slice(0, 10) + '…';
        } else {
          span.className = 'ev-ref';
          span.textContent = bech.startsWith('naddr1') ? t('[article]') : t('[note]');
        }
        container.appendChild(span);
      }
      last = LN_RE.lastIndex;
    }
    flush(text.slice(last));
  }

  // The Tags row: how many, and which. "3 (p ×2, e)" tells a reader more than "3".
  function tagsText(tags) {
    if (!tags.length) return I18N.fmtNum(0);
    return tSec('{{count}} ({{names}})', { count: I18N.fmtNum(tags.length), names: self.SidecarEventSummary.tagNames(tags) });
  }
  // A JSON object in the content, drawn as rows: key on the left, value on the right.
  // The page wrote both, so they go in as text. Same as in sidepanel.js.
  function renderFields(container, f) {
    f.rows.forEach(([k, v]) => {
      const r = document.createElement('div');
      r.className = 'ev-field';
      const key = document.createElement('span');
      key.className = 'ev-key';
      // A dotted path may break after a dot, never inside a word (textContent is unchanged).
      String(k).split('.').forEach((part, i) => {
        if (i) { key.appendChild(document.createTextNode('.')); key.appendChild(document.createElement('wbr')); }
        key.appendChild(document.createTextNode(part));
      });
      const val = document.createElement('span');
      val.className = 'ev-val';
      val.textContent = v;
      r.append(key, val);
      container.appendChild(r);
    });
    if (f.more > 0) {
      const more = document.createElement('div');
      more.className = 'ev-more';
      more.textContent = tn('+{{count}} more field', '+{{count}} more fields', f.more);
      container.appendChild(more);
    }
  }
  function noteLikeKind(kind) { return kind === 1 || kind === 6 || kind === 16; }
  // Event-content preview: short by default (keeps the "Signing as" account card in
  // view), expandable, with a Formatted/Raw toggle for note-like kinds (1, and 6/16
  // reposts). "Formatted" is the lightweight render above; "Raw" is the exact signed
  // content. Other kinds show Raw only.
  // The emoji of a reaction, large and centered. The glyph is the page's own text, so it goes in
  // with textContent; only the note under a like or a dislike is ours, and it is translated.
  function renderReaction(view, r) {
    const g = document.createElement('div');
    g.className = 'ev-reaction-glyph' + (r.big ? '' : ' is-text');
    g.textContent = r.glyph;
    view.appendChild(g);
    if (r.note) {
      const n = document.createElement('div');
      n.className = 'ev-reaction-note';
      n.textContent = r.note === 'like' ? t('Like') : t('Dislike');
      view.appendChild(n);
    }
  }
  function appendEventContent(container, ev) {
    const raw = String(ev.content == null ? '' : ev.content);
    const noteLike = noteLikeKind(ev.kind);
    // Other kinds that carry a JSON object open on its fields, not on the braces; Raw and
    // JSON are one tap away and show exactly what is signed.
    const parsed = noteLike ? null : self.SidecarEventSummary.fields(raw);
    // Ciphertext, an encoded blob, a wallet connection: said in a sentence, the string one tap away.
    const said = noteLike || parsed ? '' : sealedDescription(raw);
    // A reaction is its emoji: drawn large, with Raw and JSON one tap away.
    const react = noteLike || parsed || said ? null : self.SidecarEventSummary.reaction(ev);
    // Views: Formatted (lightweight render, note-like only), Raw (the content string),
    // JSON (the whole event pretty-printed — exactly what's being signed).
    const eventJson = () => { try { return JSON.stringify(ev, null, 2); } catch (_) { return raw; } };
    const modes = noteLike || parsed || said || react ? ['formatted', 'raw', 'json'] : ['raw', 'json'];
    const LABEL = { formatted: t('Formatted'), raw: t('Raw'), json: 'JSON' };
    let mode = modes[0];
    let expanded = false;
    const shownMedia = new Set();

    const view = document.createElement('div');
    const paintView = () => {
      view.className = 'evpreview' + (expanded ? '' : ' clamped') + (mode === 'formatted' ? '' : ' mono') + (mode === 'formatted' && parsed ? ' ev-fields' : '') + (mode === 'formatted' && said ? ' ev-summary' : '') + (mode === 'formatted' && react ? ' ev-reaction' : '');
      view.innerHTML = '';
      if (mode === 'formatted') { if (parsed) renderFields(view, parsed); else if (said) view.textContent = said; else if (react) renderReaction(view, react); else renderLightNote(view, noteTextForEvent(ev), shownMedia); }
      else if (mode === 'json') view.textContent = eventJson();
      else view.textContent = raw;
    };
    paintView();
    container.appendChild(view);

    const controls = document.createElement('div');
    controls.className = 'evpreview-controls';

    // Mode buttons (Formatted / Raw / JSON) — the active one is highlighted.
    const modeRow = document.createElement('div');
    modeRow.className = 'evpreview-modes';
    const btns = {};
    const syncModes = () => { for (const md of modes) btns[md].classList.toggle('active', md === mode); };
    for (const md of modes) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'evpreview-mode';
      b.textContent = LABEL[md];
      b.addEventListener('click', () => {
        if (mode === md) return;
        mode = md; paintView(); syncModes();
      });
      btns[md] = b;
      modeRow.appendChild(b);
    }
    syncModes();
    controls.appendChild(modeRow);

    // Show more/less — always available on every mode; toggles the clamp so the
    // preview stays compact (keeping the account card in view) but can expand.
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'evpreview-toggle';
    more.textContent = t('Show more');
    more.addEventListener('click', () => {
      expanded = !expanded;
      view.classList.toggle('clamped', !expanded);
      more.textContent = expanded ? t('Show less') : t('Show more');
    });
    controls.appendChild(more);
    container.appendChild(controls);
  }

  function secretKindLabel(kind) {
    if (kind === 'wallet') return tSec('a wallet connection');
    if (kind === 'signer') return tSec('a remote signer connection');
    if (kind === 'private-key') return tSec('a private key');
    if (kind === 'seed') return tSec('a recovery phrase');
    return tSec('a secret');
  }

  function buildDangerWarnBox(titleText, bodyText, hintText) {
    const box = document.createElement('div');
    box.className = 'destructive-warn';
    const title = document.createElement('div');
    title.className = 'destructive-warn-title';
    // Glyph as well as color — the panel's copy has one, and red text alone is
    // not a signal for a red-green colourblind user.
    const warnIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    warnIcon.setAttribute('viewBox', '0 0 24 24');
    warnIcon.setAttribute('fill', 'none');
    warnIcon.setAttribute('stroke', 'currentColor');
    warnIcon.setAttribute('stroke-width', '2');
    warnIcon.setAttribute('stroke-linecap', 'round');
    warnIcon.setAttribute('aria-hidden', 'true');
    warnIcon.innerHTML =
      '<circle cx="12" cy="12" r="10"></circle>' +
      '<line x1="12" y1="8" x2="12" y2="12"></line>' +
      '<line x1="12" y1="16" x2="12.01" y2="16"></line>';
    title.append(warnIcon, document.createTextNode(titleText));
    const body = document.createElement('p');
    body.className = 'destructive-warn-body';
    body.textContent = bodyText;
    const hint = document.createElement('p');
    hint.className = 'destructive-warn-hint';
    hint.textContent = hintText;

    // Reject inside the warning; Allow/Trust disabled until acknowledged.
    const actions = document.createElement('div');
    actions.className = 'destructive-warn-actions';
    const rejectBtn = document.createElement('button');
    rejectBtn.className = 'destructive-warn-reject';
    rejectBtn.textContent = tSec("Don't allow");
    rejectBtn.addEventListener('click', () => decide('reject'));
    const ackBtn = document.createElement('button');
    ackBtn.className = 'destructive-warn-ack';
    ackBtn.textContent = tSec('I understand');
    ackBtn.addEventListener('click', () => {
      if (pressTooSoon()) return;
      settle();
      ackBtn.remove();
      const note = document.createElement('p');
      note.className = 'destructive-warn-unlocked';
      note.textContent = tSec('Approval unlocked below.');
      box.appendChild(note);
      if (!els.preview.querySelector('.destructive-warn-ack')) setLocked(false);
    });
    actions.append(rejectBtn, ackBtn);
    box.append(title, body, hint, actions);
    return box;
  }

  function renderSecurityWarnings(container) {
    let added = false;
    if (data.suspicious) {
      if (data.suspicious.type === 'script-injection') {
        container.appendChild(buildDangerWarnBox(
          tSec('Suspicious script detected'),
          tSec('This event contains script or JavaScript code that looks like a malicious payload or worm.'),
          tSec("Publishing this could compromise other users or your account. If you didn't write it, don't allow it.")
        ));
        added = true;
      } else if (data.suspicious.type === 'secret-leak') {
        container.appendChild(buildDangerWarnBox(
          tSec('This event contains a secret'),
          tSec('This event contains {{secret}}. Signing it could expose your wallet or account.', {
            secret: secretKindLabel(data.suspicious.secretKind),
          }),
          tSec("Never sign or publish wallet connections, remote signer URLs, or private keys unless you are certain. If you didn't mean to do this, don't allow it.")
        ));
        added = true;
      }
    }
    if (data.secretWarning) {
      if (data.secretWarning.direction === 'decrypt') {
        container.appendChild(buildDangerWarnBox(
          tSec('This message contains your own private key'),
          tSec('It’s the key to {{name}}. Any site that reads it can control the account.', { name: data.secretWarning.name }),
          tSec('If you allow it, this site won’t ask about this message again.')
        ));
        added = true;
      } else if (data.secretWarning.direction === 'encrypt') {
        container.appendChild(buildDangerWarnBox(
          tSec('This site is encrypting a secret to someone else'),
          tSec('This message contains {{secret}} and is being encrypted to another account.', {
            secret: secretKindLabel(data.secretWarning.kind),
          }),
          tSec("Sharing this can give another party control of your wallet or account. If you didn't mean to send it, don't allow it.")
        ));
        added = true;
      }
    }
    if (isVanish(data)) {
      container.appendChild(buildDangerWarnBox(
        tSec('This action erases data'),
        tSec('Asks relays to delete all of your events. Make sure you intended this.'),
        tSec('This can’t be undone.')
      ));
      added = true;
    }
    if (added) setLocked(true);
  }

  function renderPreview() {
    // Payment card offered to enable automatic zaps; show it for confirmation.
    if (data.offerAutoZap > 0) {
      els.autozapOffer.classList.remove('hidden');
      els.autozapOfferLabel.textContent =
        tSec('Turn on Auto Zaps ({{max}} sats max)', { max: fmtSats(data.offerAutoZap) });
    }
    // The page's card was the "Sidecar can pay this invoice" offer: ask here whether to
    // show it on sites like this, where a page cannot be the one answering.
    if (data.offerPayAnywhere === true) els.payAnywhereOffer.classList.remove('hidden');

    if (isPayment) {
      const rows = [];
      // THE AMOUNT, LARGE. It is what is being agreed to, so it is the biggest thing on the card,
      // as a reaction's emoji is on its card. The number gets the width to itself and the unit
      // its own line, from the reviewed "{{amount}} sats" split around the number (so a language
      // that writes the unit first has it above). Unknown until the invoice says it: a row.
      rows.push(data.amountSats != null
        ? amountBlock(fmtSats(data.amountSats))
        : row(tSec('Amount'), tSec('set by invoice')));
      // Keysend goes to a bare node key, so say where — and, when the site sent a
      // boostagram, say what it is for. A card reading "500 sats to 03a1…9f2c" tells
      // nobody anything; one naming the show is a decision someone can actually make.
      if (data.method === 'keysend') {
        const b = data.boost || {};
        const who = b.podcast || b.episode || '';
        rows.push(row(tSec('To'), who ? clampText(who, 60) : truncMid(data.destination, 10, 8)));
        // Named as the site's words, not Sidecar's. Nothing here is verified — the page
        // wrote it — and a spend card must not lend it authority it has not earned.
        if (who && data.destination) rows.push(row(tSec('Node'), truncMid(data.destination, 10, 8)));
        if (b.message) rows.push(row(tSec('Message from site'), clampText(b.message, 140), 'prose'));
      } else {
        if (data.zapRecipient) {
          rows.push(row(
            tSec('To'),
            data.zapRecipientNpub ? shortNpub(data.zapRecipientNpub) : truncMid(data.zapRecipient, 10, 8)
          ));
        }
        if (data.payee) rows.push(row(tSec('Node'), truncMid(data.payee, 10, 8)));
        if (data.memo) {
          rows.push(row(tSec('Memo'), clampText(String(data.memo), 200), 'prose'));
        } else if (!data.zapRecipient) {
          rows.push(row(
            tSec('Memo'),
            data.hasDescriptionHash ? tSec('Hidden in invoice (hash only)') : tSec('Not included in invoice'),
            'prose muted-val'
          ));
        }
      }
      els.preview.innerHTML = rows.join('');
      if (data.zapAmountMismatch) {
        const warn = document.createElement('div');
        warn.className = 'kind-warn';
        warn.textContent = tSec('This invoice amount does not match the zap you just signed. Check the amount carefully before paying.');
        els.preview.appendChild(warn);
      }
      if (data.method !== 'keysend' && data.invoice) {
        const wrap = document.createElement('div');
        wrap.className = 'pay-invoice';
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'details-link pay-invoice-toggle';
        toggle.textContent = tSec('Show invoice');
        toggle.setAttribute('aria-expanded', 'false');
        const invBox = document.createElement('div');
        invBox.className = 'pay-invoice-box hidden';
        const raw = document.createElement('div');
        raw.className = 'pay-invoice-raw';
        raw.textContent = String(data.invoice);
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'pay-invoice-copy';
        copyBtn.textContent = tSec('Copy');
        let copyTimer = null;
        copyBtn.addEventListener('click', () => {
          if (!navigator.clipboard || !navigator.clipboard.writeText) return;
          navigator.clipboard.writeText(String(data.invoice)).then(() => {
            copyBtn.textContent = tSec('Copied');
            clearTimeout(copyTimer);
            copyTimer = setTimeout(() => { copyBtn.textContent = tSec('Copy'); }, 1500);
          }).catch(() => {});
        });
        invBox.append(raw, copyBtn);
        toggle.addEventListener('click', () => {
          const open = invBox.classList.toggle('hidden') === false;
          toggle.textContent = open ? tSec('Hide invoice') : tSec('Show invoice');
          toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
        wrap.append(toggle, invBox);
        els.preview.appendChild(wrap);
      }
      els.preview.classList.remove('hidden');
      return;
    }
    if (data.method === 'signEvent') {
      const ev = (data.params && (data.params.event || data.params)) || {};
      const unreadable = kindUnreadable(ev);
      const rows = [];
      rows.push(row(tSec('Kind'), unreadable ? tSec('Unreadable') : kindLabel(ev.kind)));
      if (Array.isArray(ev.tags)) rows.push(row(tSec('Tags'), tagsText(ev.tags)));
      const rpc = !unreadable && !noteLikeKind(ev.kind) ? self.SidecarEventSummary.jsonRpc(ev.content) : null;
      if (rpc) rows.push(row(tSec('Method'), clampText(rpc.method, 60)));
      if (!unreadable && ev.kind === 10040) {
        trustProviderRows(ev).forEach(([k, v]) => rows.push(row(k, v)));
      }
      if (!unreadable) deletionRows(ev, data).forEach(([k, v]) => rows.push(row(k, v)));
      els.preview.innerHTML = rows.join('');
      const authBox = !unreadable ? renderHttpAuthSummary(ev, data) : null;
      if (authBox) els.preview.appendChild(authBox);
      const warning = unreadable ? unreadableWarning() : ((!data.destructive && trustEmptyWarning(ev)) || manyDeletionsWarning(data) || (ev.kind === 62 ? null : kindWarning(ev.kind)));
      if (warning) {
        const warn = document.createElement('div');
        warn.className = !unreadable && kindIsNote(ev.kind) ? 'kind-warn kind-note' : 'kind-warn';
        warn.textContent = warning;
        els.preview.appendChild(warn);
      }
      renderSecurityWarnings(els.preview);
      // Destructive replaceable overwrite (see replaceable-baseline.js). The background
      // resolves this from local state, so this window gets it without needing relay
      // access of its own — the reason the check isn't a relay fetch at prompt time.
      // Built with DOM calls, not innerHTML: the text is ours, but this is a signer.
      if (data.destructive && data.destructive.message) {
        const box = document.createElement('div');
        box.className = 'destructive-warn';
        const title = document.createElement('div');
        title.className = 'destructive-warn-title';
        // Glyph as well as color — the panel's copy has one, and red text alone is
        // not a signal for a red-green colourblind user.
        const warnIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        warnIcon.setAttribute('viewBox', '0 0 24 24');
        warnIcon.setAttribute('fill', 'none');
        warnIcon.setAttribute('stroke', 'currentColor');
        warnIcon.setAttribute('stroke-width', '2');
        warnIcon.setAttribute('stroke-linecap', 'round');
        warnIcon.setAttribute('aria-hidden', 'true');
        warnIcon.innerHTML =
          '<circle cx="12" cy="12" r="10"></circle>' +
          '<line x1="12" y1="8" x2="12" y2="12"></line>' +
          '<line x1="12" y1="16" x2="12.01" y2="16"></line>';
        // A list that grows by hundreds is not erasing anything; it is most likely another
        // account's list, and publishing it would replace this one's. Same as sidepanel.js.
        const growth = data.destructive.type === 'growth';
        title.append(warnIcon, document.createTextNode(growth
          ? tSec('This may be another account’s list')
          : tSec('This action erases data')));
        const body = document.createElement('p');
        body.className = 'destructive-warn-body';
        // From the finding's data, in the reader's language (replaceable-baseline.js).
        body.textContent = (self.SidecarBaseline && self.SidecarBaseline.describe(data.destructive, I18N)) ||
          data.destructive.message;
        const hint = document.createElement('p');
        hint.className = 'destructive-warn-hint';
        hint.textContent = tSec("If you didn't mean to do this, don't allow it. The version on your relays stays as it is.");

        // Reject inside the warning; Allow/Trust disabled until acknowledged. See the
        // matching note in sidepanel.js — approving normally is muscle memory, and this
        // is the one prompt where that shouldn't be enough.
        const actions = document.createElement('div');
        actions.className = 'destructive-warn-actions';
        const rejectBtn = document.createElement('button');
        rejectBtn.className = 'destructive-warn-reject';
        rejectBtn.textContent = tSec("Don't allow");
        rejectBtn.addEventListener('click', () => decide('reject'));
        const ackBtn = document.createElement('button');
        ackBtn.className = 'destructive-warn-ack';
        ackBtn.textContent = tSec('I understand');
        ackBtn.addEventListener('click', () => {
          if (pressTooSoon()) return;
          settle();
          ackBtn.remove();
          const note = document.createElement('p');
          note.className = 'destructive-warn-unlocked';
          note.textContent = tSec('Approval unlocked below.');
          box.appendChild(note);
          if (!els.preview.querySelector('.destructive-warn-ack')) setLocked(false);
        });
        actions.append(rejectBtn, ackBtn);
        box.append(title, body, hint, actions);
        els.preview.appendChild(box);
        setLocked(true);
      }
      // Unreadable: show the payload even with no content field, because the JSON view
      // is then the only description of what's being signed.
      // What the ciphertext says, when we are the ones who sealed it moments ago (#305).
      // The event preview below still shows exactly what is being signed; this row is the
      // only place the plaintext appears, marked the same way the encrypt card marks it.
      if (data.sealed) {
        els.preview.appendChild(sealedDescription(data.sealed)
          ? sealedBlockEl(tSec('Sealed content'), data.sealed)
          : sealedRowEl(tSec('Sealed content'), data.sealed, 220));
      }
      if (ev.content || unreadable) appendEventContent(els.preview, ev);
      els.preview.classList.remove('hidden');
    } else if (data.method === 'nip04.decrypt' || data.method === 'nip44.decrypt') {
      // A message in a conversation may be one you sent, so a card about what is in it says With.
      const withPeer = data.secretWarning && data.params && data.params.pubkey !== data.activePubkey;
      els.preview.innerHTML = row(withPeer ? tSec('With') : tSec('From'), peerLabel());
      renderSecurityWarnings(els.preview);
      els.preview.classList.remove('hidden');
    } else if (data.method === 'nip04.encrypt' || data.method === 'nip44.encrypt') {
      // WHAT, not just to whom. Reported in #305: an app storing settings costs two
      // prompts, one to encrypt and one to sign, and neither says what is inside, so
      // "approve" is a decision taken blind. The plaintext is already in this payload,
      // because params is handed over whole; it was simply never drawn. Nothing new is
      // exposed by showing it: the page wrote this text and is asking us to seal it.
      if (data.secretWarning) {
        // Never render raw secret material on an exfiltration warning card.
        els.preview.innerHTML = row(tSec('To'), peerLabel());
        renderSecurityWarnings(els.preview);
        els.preview.classList.remove('hidden');
        return;
      }
      const plain = String((data.params && data.params.plaintext) || '');
      const self = !!(data.params && data.params.pubkey) && data.params.pubkey === data.activePubkey;
      if (plain && sealedDescription(plain)) {
        // Not prose: a centered block that says what it is. Sealing to yourself needs no
        // "To" row, since the heading says so; sealing to anyone else keeps it.
        els.preview.innerHTML = self ? '' : row(tSec('To'), peerLabel());
        els.preview.appendChild(sealedBlockEl(self ? tSec('Seal to {{peer}}', { peer: tSec('yourself') }) : tSec('Sealing'), plain));
      } else {
        els.preview.innerHTML = row(tSec('To'), peerLabel());
        if (plain) els.preview.appendChild(sealedRowEl(tSec('Sealing'), plain, 220));
      }
      els.preview.classList.remove('hidden');
    }
  }

  // The encrypt/decrypt counterparty as a recognizable npub (translated by the
  // background), truncated like the account capsule; falls back to the raw hex.
  function peerLabel() {
    if (data.peerNpub) return shortNpub(data.peerNpub);
    return (data.params && data.params.pubkey) || '—';
  }
  // Both halves escaped. The label was a literal until it became translated text, and a
  // locale file is something a pull request can change.
  // The amount block: label, the number sized to fit by its length (a page writes the invoice,
  // so the number can be absurd, and every digit must stay on screen), and the unit. Twin of
  // amountBlock in sidepanel.js.
  function amountBlock(num) {
    const parts = String(tSec('{{amount}} sats')).split('{{amount}}');
    // A piece with no letters (the pseudo-locale's brackets) is not a unit, and gets no line.
    const unit = (txt) => (/\p{L}/u.test(txt) ? `<div class="pay-amount-unit">${escapeHtml(txt.trim())}</div>` : '');
    return `<div class="pay-amount"><div class="pay-amount-label">${escapeHtml(tSec('Amount'))}</div>`
      + unit(parts[0] || '')
      + `<div class="pay-amount-value" data-len="${amountLenClass(num)}">${escapeHtml(num)}</div>`
      + unit(parts.slice(1).join('') || '') + '</div>';
  }
  function amountLenClass(num) {
    const n = Array.from(num).length;
    return n <= 5 ? 's' : n <= 7 ? 'm' : n <= 9 ? 'l' : n <= 11 ? 'xl' : n <= 15 ? 'xxl' : 'huge';
  }
  function row(k, v, cls) {
    return `<div class="row${cls ? ' ' + cls : ''}"><span>${escapeHtml(k)}</span><span>${escapeHtml(v)}</span></div>`;
  }

  // What text an app wants sealed is, in a sentence. Twin of sealedDescription in sidepanel.js.
  // The text itself is behind a link: a wallet connection or a block of JSON is not something
  // a person approves by reading it, and a connection's secret has no business on the screen
  // by default. Plain prose has no description and is shown as written (sealed-summary.js).
  function sealedDescription(text) {
    const d = SidecarSealedSummary.describe(text);
    if (!d) return '';
    const hosts = (d.hosts || []).join(', ');
    switch (d.kind) {
      case 'wallet': return hosts ? tSec('A wallet connection through {{hosts}}', { hosts }) : tSec('A wallet connection');
      case 'signer': return hosts ? tSec('A remote signer connection through {{hosts}}', { hosts }) : tSec('A remote signer connection');
      case 'private-key': return tSec('A private key');
      case 'seed': return tSec('A recovery phrase');
      case 'sealed': return tSec('A sealed message');
      case 'link': return tSec('A link to {{host}}', { host: d.host });
      case 'list': return tn('A list of {{count}} item', 'A list of {{count}} items', d.count);
      case 'encoded': return tSec('Encoded data, {{count}} characters', { count: I18N.fmtNum(d.length) });
      case 'object': {
        const names = d.names.join(', ') + (d.more ? ', …' : '');
        return tn('Data with {{count}} field: {{names}}', 'Data with {{count}} fields: {{names}}', d.count, { names });
      }
      default: return '';
    }
  }

  // A "Sealing" or "Sealed content" row. Readable text is the text; anything else is its
  // description with "Show details" beside it, which opens the text itself. textContent
  // throughout: the text is page-supplied.
  function sealedRowEl(label, text, max) {
    const rowEl = document.createElement('div');
    rowEl.className = 'row prose sealed';
    const k = document.createElement('span');
    k.textContent = label;
    const v = document.createElement('span');
    rowEl.append(k, v);
    if (!sealedDescription(text)) { v.textContent = clampText(text, max); return rowEl; }
    v.className = 'sealed-val';
    sealedParts(text).forEach((n) => v.appendChild(n));
    return rowEl;
  }
  // The description, the "Show details" link and the hidden text, as three nodes.
  function sealedParts(text) {
    const line = document.createElement('span');
    line.textContent = sealedDescription(text);
    const raw = document.createElement('span');
    raw.className = 'sealed-raw hidden';
    raw.textContent = clampText(text, 1200);
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'details-link';
    link.textContent = tSec('Show details');
    link.setAttribute('aria-expanded', 'false');
    link.addEventListener('click', () => {
      const open = raw.classList.toggle('hidden') === false;
      link.textContent = open ? tSec('Hide details') : tSec('Show details');
      link.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    return [line, link, raw];
  }
  // A "Sealing" or "Sealed content" entry whose text is not prose: its heading, what it is,
  // and the text behind a link, centered like the lines of a batch in the panel.
  function sealedBlockEl(label, text) {
    const block = document.createElement('div');
    block.className = 'sealed-block';
    const what = document.createElement('div');
    what.className = 'sealed-what';
    what.textContent = label;
    const v = document.createElement('div');
    v.className = 'sealed-val';
    sealedParts(text).forEach((n) => v.appendChild(n));
    block.append(what, v);
    return block;
  }

  // Middle-elide an identifier so it stays one line.
  //
  // A node pubkey is 66 characters of hex and the row value is styled break-all, so the
  // raw thing wraps to three lines and pushes the Pay button down the card. Truncation
  // belongs to prose, and an identifier read for recognition is best served by keeping
  // both ends — the middle carries nothing a person checks.
  function truncMid(s, head, tail) {
    const str = String(s || '');
    return str.length > head + tail + 1 ? str.slice(0, head) + '…' + str.slice(-tail) : str;
  }

  // Page-supplied text on a spend card: keep it short enough that it cannot push the
  // buttons off the screen.
  function clampText(s, max) {
    const str = String(s || '').replace(/\s+/g, ' ').trim();
    return str.length > max ? str.slice(0, max - 1) + '…' : str;
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
    );
  }

  // init() is fire-and-forget at the bottom of this file, so anything it throws would be
  // an unhandled rejection in a window whose entire job is to show the user something.
  async function init() {
    // The language before anything is drawn: a real locale arrives as a file, and a card
    // painted before it lands would read in English until the next request.
    await I18N.ready;
    I18N.applyDom();
    const resp = await send({ type: 'SIDECAR_GET_PROMPT_DATA', id: promptId });
    if (!resp || !resp.ok) {
      els.ask.textContent = t('This request has expired.');
      els.allow.classList.add('hidden');
      els.trust.classList.add('hidden');
      // The request is already purged from the background queue, so routing Close
      // through decide('reject') — the reject button's normal binding — is a no-op:
      // the background has nothing to settle for this id and never closes the window.
      // Swap in a fresh node (cloneNode drops the old listener) and close directly.
      const close = els.reject.cloneNode(true);
      close.textContent = t('Close');
      els.reject.replaceWith(close);
      els.reject = close;
      els.reject.addEventListener('click', () => window.close());
      return;
    }
    data = resp.data;
    // Match the panel's theme. All six stylesheets are already linked in
    // prompt.html; they key off [data-theme], which nothing here used to set — so
    // this window always rendered Speakeasy regardless of what the panel was wearing.
    // Same allowlist as sidepanel.js's applyTheme: an unknown value falls back rather
    // than writing an arbitrary string into the DOM.
    const THEMES = ['speakeasy', 'metropolis', 'film-noir', 'brownstone', 'nixie', 'cast-iron', 'wabi-sabi', 'constellation', 'jazz-age', 'departures', 'industria', 'aegean', 'bauhaus', 'populuxe', 'par-avion', 'werkstatte', 'ukiyo-e', 'mycelium', 'ben-day', 'turnstile']
      .concat(window.SidecarSeasons.KEYS);
    // Renamed themes: a stored 'art-deco' predates the Industria rebrand and is never
    // rewritten, so it is mapped on read here exactly as sidepanel.js and content.js do.
    const THEME_ALIASES = { 'art-deco': 'industria' };
    data.theme = THEME_ALIASES[data.theme] || data.theme;
    const theme = THEMES.includes(data.theme) ? data.theme : 'speakeasy';
    document.documentElement.setAttribute('data-theme', theme);

    // Light themes need two swaps in this window, and they share one list. The wordmark
    // is baked lavender for a dark field and disappears on a light one; the placeholder
    // garnish is drawn white for a dark avatar disc and vanishes on the same grounds.
    // The panel has done the wordmark since the first light theme shipped (logoSrcFor / LIGHT_THEMES
    // in sidepanel.js) and the pay card does its own (LIGHT_CARD_THEMES in content.js);
    // this window renders from its own document and needs its own copy of both.
    //
    // A third copy of the list, and worth saying why rather than sharing one: these are
    // three separate documents with no module system between them — the panel, a content
    // script in a page's world, and this window — and the alternative is a fourth file
    // loaded by all three to hold ten strings. The cost is that a new light theme must be
    // registered in all three, so each copy names the others.
    const LIGHT_THEMES = ['industria', 'aegean', 'bauhaus', 'populuxe', 'par-avion', 'werkstatte', 'ukiyo-e', 'mycelium', 'ben-day', 'turnstile', 'phantom-bouquet'];
    const isLight = LIGHT_THEMES.includes(theme);
    // The themes that wear a cut of their own, dark or light (logoSrcFor in composer-core.js holds
    // the same table; test/theme-logos.test.js holds the copies to each other). A themed cut beats
    // the light-theme wordmark, and a dark theme without one keeps the stock logo the page ships.
    const THEME_LOGOS = {
      'phantom-bouquet': 'icons/sidecar-logo-phantom-bouquet.svg',
      'film-noir': 'icons/sidecar-logo-film-noir.svg',
      'brownstone': 'icons/sidecar-logo-brownstone.svg',
      'cast-iron': 'icons/sidecar-logo-cast-iron.svg',
      'par-avion': 'icons/sidecar-logo-par-avion.svg',
      'industria': 'icons/sidecar-logo-industria.svg',
      'werkstatte': 'icons/sidecar-logo-werkstatte.svg',
    };
    const mark = document.querySelector('.brand img');
    if (mark && Object.prototype.hasOwnProperty.call(THEME_LOGOS, theme)) mark.src = THEME_LOGOS[theme];
    else if (mark && isLight) mark.src = 'icons/sidecar-logo-deco.svg';
    // Keyed off the VALIDATED theme rather than data.theme, so an unrecognised value
    // falls back with everything else instead of picking a cut of its own.
    avatarPh = isLight ? 'icons/avatar-default-dark.svg' : 'icons/avatar-default.svg';
    // keysend counts as a payment here, and everything downstream depends on it: the Pay
    // button, hiding Trust on a spend card, and the "remember a budget" toggle that turns
    // one approval into one boost instead of one approval per split.
    isPayment = data.scope === 'webln' && (data.method === 'sendPayment' || data.method === 'keysend');
    chosenPubkey = data.activePubkey;

    els.host.textContent = data.host;
    // Asked from a tab that is not in view: say so, and bring it forward on request.
    const hostTab = $('host-tab');
    if (hostTab) {
      hostTab.classList.toggle('hidden', data.hiddenTabId == null);
      $('host-tab-show').onclick = () => { send({ type: 'SIDECAR_SHOW_TAB', tabId: data.hiddenTabId }).catch(() => {}); };
    }
    // A PAYMENT SIDECAR WON'T MAKE: more than it pays, or an invoice with no amount. Nothing was
    // paid and nothing can be: the page has its answer
    // already. Not a payment card: no amount, no account, no Pay. One line saying why, and Close.
    // Twin of the panel's refusal in renderApproval (sidepanel.js).
    if (data.refused) {
      els.ask.textContent = tSec('asked for a payment Sidecar can’t make');
      els.account.classList.add('hidden');
      const why = document.createElement('p');
      why.className = 'pay-refused';
      why.textContent = data.refused === 'no-amount'
        ? tSec('This invoice has no amount, and Sidecar only pays an invoice that states one, so nothing was paid.')
        : tSec('Sidecar can’t pay more than {{max}} sats at once, so nothing was paid.', { max: fmtSats(data.maxSats) });
      els.preview.replaceChildren(why);
      els.preview.classList.remove('hidden');
      els.allow.classList.add('hidden');
      els.trust.classList.add('hidden');
      els.reject.textContent = t('Close');
      return;
    }
    const verb = isPayment ? tSec('wants to send a Lightning payment') : signAsk(data);
    els.ask.textContent = verb;
    buildAccountCapsule();
    renderPreview();

    // Decrypt-burst note: a client loading a DM inbox fires many decrypt requests
    // at once. Allowing covers that whole burst and briefly lets this site keep
    // decrypting, so the signer isn't hammered with one prompt per message — be
    // upfront that "Allow" here is broader than a single message. Self-decrypts
    // and post-decrypt secret warnings never open a burst window, so omit it.
    const isSelfDecrypt = !!(data.params && data.params.pubkey && data.params.pubkey === data.activePubkey);
    if ((data.method === 'nip04.decrypt' || data.method === 'nip44.decrypt') && !data.secretWarning && !isSelfDecrypt) {
      let text = tSec('Allowing lets {{host}} decrypt your messages for about a minute, enough to load a conversation or inbox without asking for each one.', { host: data.host });
      // Audit K4: decrypt is the sharpest edge of the Trust tier — a trusted site
      // silently reads every future DM until revoked. Say so on the one screen
      // where both choices sit side by side, but only while the Trust button is
      // actually visible (the pure-unlock and shared-identity paths below hide
      // it; naming a button that isn't there is its own confusion). Identical
      // condition and sentence as the sidepanel's renderConsentNote — keep the
      // two surfaces in step.
      if (!(data.needUnlock && !data.needApproval) && !data.sharedIdentity) {
        text += ' ' + tSec('Trust this site and it can read your messages without asking, until you revoke.');
      }
      els.decryptNote.textContent = text;
      els.decryptNote.classList.remove('hidden');
    }

    // The button names the act, as in the panel: Sign on a sign card, Allow once on
    // anything else (a login, a decrypt). The markup's own label is Sign, so a login
    // card used to offer to "Sign". A payment, a WebLN read and a pure unlock relabel it
    // further down; nothing else does, so a sign card's button always says Sign.
    els.allow.textContent = data.method === 'signEvent' ? t('Sign') : t('Allow once');

    // YOUR OWN WALLET, READ BY A SITE YOU LOGGED INTO: a precaution, not an alarm. The read
    // is usually you connecting or restoring a wallet there, so the card asks whether it was,
    // in the note rather than a red box, and an Allow covers the site from then on (see
    // walletHere in background.js). Same note and button as the panel's approval card.
    if (data.secretWarning && data.secretWarning.direction === 'read-wallet') {
      els.decryptNote.textContent =
        tSec('Apps read this to connect your wallet, as when you log in or restore one. Allow it only if you just did that here. This site won’t ask again.');
      els.decryptNote.classList.remove('hidden');
      els.allow.textContent = tSec('Allow');
    } else if (data.secretWarning && data.secretWarning.direction === 'read-seed') {
      els.decryptNote.textContent =
        tSec('Whoever has this phrase can take everything in the wallet. Allow it only if you use that wallet on this site, or are restoring it here. This site won’t ask again for the same one.');
      els.decryptNote.classList.remove('hidden');
      els.allow.textContent = tSec('Allow');
    } else if (data.secretWarning && data.secretWarning.direction === 'read-secret') {
      els.decryptNote.textContent = secretNote(data.secretWarning);
      els.decryptNote.classList.remove('hidden');
      els.allow.textContent = tSec('Allow');
    }

    // Same honesty for WebLN reads: one Allow covers this site's balance/info/
    // invoice reads for the rest of the session (until Sidecar locks), not just
    // the request in front of you. Sites legitimately poll the balance, so a
    // once-per-read prompt would be noise — but the broader grant must be said.
    if (data.method === 'webln.getBalance' || data.method === 'webln.getInfo' || data.method === 'webln.makeInvoice') {
      els.decryptNote.textContent =
        tSec('Allowing lets {{host}} read wallet info from Sidecar for the rest of this session.', { host: data.host });
      els.decryptNote.classList.remove('hidden');
      // The grant covers the session, so the button can't claim "once" — label
      // and note must agree. A pure unlock later in init() still relabels to
      // "Unlock & continue", which is also right (there's nothing to allow).
      els.allow.textContent = tSec('Allow this session');
    }

    // Boosts are not one payment. A Podcasting 2.0 value split pays each recipient
    // separately, so the site sends one keysend per share and Sidecar sees them as the
    // independent payments they are — it has no way to know four calls were one boost.
    // Approving with plain Pay therefore brings the next card up straight away. Say so,
    // and point at the limit below, which is the thing that actually covers the rest.
    // Identical sentence in the sidepanel's renderConsentNote — keep the two in step.
    if (data.method === 'keysend') {
      els.decryptNote.textContent =
        tSec('A boost is several payments, one per recipient in the show’s split. Set a limit below to cover them all, or Sidecar asks for each one.');
      els.decryptNote.classList.remove('hidden');
    }

    // Shared-identity confirm: this host is signed in with more than one of your
    // accounts, so make the "who's posting" choice explicit and relabel the
    // switcher for the signing (not login) context. This confirms on EVERY
    // content sign to a shared host, not just a detected mismatch — the client's
    // own switcher can flip identities with zero signal to Sidecar, so "Trust
    // this site" can't skip it here (the same signature that's fine now could be
    // wrong next time), and showing it anyway would over-promise.
    renderSharedNote(data);

    // A sign card asks one question, "may this happen?": Sign or Reject. Trust stays on
    // the cards where it is the right answer (a login, a decrypt, an encrypt, a wallet
    // read); whether a sign should stop asking is the graduated row's to offer. Same as
    // the panel. Security-flagged cards never offer Trust.
    if (data.method === 'signEvent') els.trust.classList.add('hidden');
    if (data.suspicious || data.secretWarning) els.trust.classList.add('hidden');
    renderGraduated();
    renderRelaxHint();

    // Point at Trust once someone has approved this site several times over. Built with
    // textContent, not innerHTML — `host` is attacker-controlled, and this string is
    // assembled from it.
    if (data.nudgeTrust && !isPayment) {
      const host = document.createElement('strong');
      host.textContent = data.host || t('this site');
      // One template, split at the host so the host stays an element (and never
      // markup). A language can put the host anywhere in its own sentence.
      const [before, after] = tSec('Approving this often? Trust {{host}} to stop being asked.').split('{{host}}');
      els.trustNudge.append(
        document.createTextNode(before),
        host,
        document.createTextNode(after || '')
      );
      els.trustNudge.classList.remove('hidden');
    }

    if (data.needUnlock) {
      els.unlock.classList.remove('hidden');
      // With auto-lock on Never, the only thing that can have locked this is the
      // browser closing — the key lives in memory for the session and is never
      // written to disk. Say so, or the setting looks broken.
      if (data.autoLockNever) {
        const label = els.unlock.querySelector('label');
        if (label) label.textContent = t('Enter your PIN or passphrase: first unlock since your browser started');
      }
      // Just updated: that is what locked it, so that is the reason given. The worker keeps
      // the version until the first unlock (UPDATED_UNLOCK_KEY in background.js). Mirrors
      // the panel's approval card.
      chrome.storage.local.get('unlockAfterUpdate').then((o) => {
        const v = o && o.unlockAfterUpdate;
        const label = els.unlock.querySelector('label');
        if (v && label) label.textContent = t('Sidecar updated to {{version}}. Enter your PIN or passphrase to continue.', { version: v });
      }).catch(() => {});
      setTimeout(() => els.pin.focus(), 50);
    }

    if (isPayment) {
      // Payment: one Pay button + an optional "remember a budget" toggle.
      paintPay();
      els.trust.classList.add('hidden');
      els.remember.classList.remove('hidden');
      if (els.payDisable) els.payDisable.classList.toggle('hidden', !data.host);
      // Suggest a daily budget; the field is disabled until the box is ticked, so
      // it's unambiguous whether a budget is actually being set.
      const suggested = data.amountSats != null ? Math.max(data.amountSats * 5, 5000) : 5000;
      els.budgetAmount.value = String(suggested);
      els.budgetAmount.disabled = true;
      // Whole sats only, capped, as in the panel (see wholeNumber in sidepanel.js).
      els.budgetAmount.addEventListener('input', () => {
        const v = wholeNumber(els.budgetAmount.value);
        const capped = v && String(Math.min(parseInt(v, 10), 100000000));
        if (capped !== els.budgetAmount.value) els.budgetAmount.value = capped;
      });
      els.rememberBudget.addEventListener('change', () => {
        els.budgetAmount.disabled = !els.rememberBudget.checked;
        if (els.rememberBudget.checked) els.budgetAmount.focus();
      });
      return;
    }

    // A pure unlock (site already trusted, keystore just locked) doesn't need the
    // "Trust this site" choice — it's already remembered.
    if (data.needUnlock && !data.needApproval) {
      els.allow.textContent = t('Unlock & continue');
      els.trust.classList.add('hidden');
      if (data.method === 'reply') els.reject.textContent = t('Cancel');
    }
  }

  // THE GRADUATED ROW: "should it stop asking?", earned by repetition. Shown on a sign
  // card once this site has asked this account for the same kind a few times this session
  // (the background decides; see graduatedCapable there): "Always sign" saves the
  // standing kind grant (#482) with this signature, or on a shared-identity card "Sign for
  // 30 min" opens the timed window. "Not now" hides it and starts the count over. Twin of
  // renderGraduated in sidepanel.js. textContent only: `host` is the page's.
  // A pick names the signer for one signature, and the row and the hint offer a standing
  // answer the picked account has not earned, so a card showing another account than the
  // one it opened as carries neither. Twin of pickedAnotherAccount in sidepanel.js.
  function pickedAnotherAccount() {
    return !!chosenPubkey && chosenPubkey !== data.activePubkey;
  }
  function renderGraduated() {
    const offer = data.graduatedOffer;
    const offered = !!offer && !isPayment && data.method === 'signEvent' && data.needApproval &&
      (offer.mode === 'relax' || (offer.mode === 'always' && data.canKindGrant)) && !graduatedDeclined &&
      !pickedAnotherAccount();
    els.graduated.classList.toggle('hidden', !offered);
    if (!offered) return;
    els.graduatedMsg.textContent = tn(
      "You've signed {{host}} {{count}} times in a row.",
      "You've signed {{host}} {{count}} times in a row.",
      offer.count, { host: data.host });
    if (offer.mode === 'relax') {
      els.graduatedCap.textContent = tSec('Keep signing as {{name}} for 30 minutes.',
        { name: data.accountName || t('your account') });
      els.graduatedYes.textContent = t('Sign for 30 min');
    } else {
      const ev = data.params && (data.params.event || data.params);
      const kind = ev ? ev.kind : null;
      const kindName = kindLabels()[kind] || tSec('kind {{kind}}', { kind: I18N.fmtNum(kind) });
      els.graduatedCap.textContent = data.kindDTag != null
        ? tSec('Keep signing future versions of “{{d}}” without asking.', { d: data.kindDTag })
        : tSec('Keep signing future {{kind}} events without asking.', { kind: kindName });
      els.graduatedYes.textContent = t('Always sign');
    }
  }

  // The quiet shortcut (the panel's renderRelaxHint): the row's relax path, offered
  // earlier and quieter. The background decides; this only renders.
  function renderRelaxHint() {
    const shown = !!(data && data.relaxHint && !data.graduatedOffer && !pickedAnotherAccount());
    els.relaxHint.classList.toggle('hidden', !shown);
    if (!shown) return;
    els.relaxHint.textContent = tSec('Keep signing as {{name}}?\nOpen a 30-minute window.',
      { name: data.accountName || t('your account') });
  }

  // Shared-identity confirm: this host is signed in with more than one of your
  // accounts, so make the "who's posting" choice explicit and relabel the switcher
  // for the signing (not login) context. "Trust this site" is hidden — this
  // confirms on EVERY content sign to a shared host (the client's own switcher can
  // flip identities with zero signal to Sidecar), so trust can't skip it. The first
  // such confirm shows a one-time "Heads up!" explainer; later ones show a compact
  // "Multiple accounts used" caption.
  async function renderSharedNote(d) {
    const prev = $('shared-note-box');
    if (prev) prev.remove();
    if (!d.sharedIdentity) return;
    await sharedHeadsUpReady; // the flags are known before a branch is taken
    els.switchToggle.textContent = tSec('Use a different account');
    els.trust.classList.add('hidden');
    // Opted out: no note at all. The confirm itself and the account menu stay —
    // the opt-out silences the explanation, never the question it explains.
    if (sharedHeadsUp.optedOut) return;
    // Two lines, no buttons: the fact, then the ask, which carries the weight. Same as
    // the panel. The 30-minute window is the graduated row's offer on this card.
    const note = document.createElement('p');
    note.id = 'shared-note-box';
    note.className = 'shared-caption';
    const fact = document.createElement('span');
    fact.textContent = tSec('Multiple accounts are signed in here.');
    const ask = document.createElement('strong');
    ask.textContent = tSec('Confirm who’s posting each time.');
    note.append(fact, ask);
    els.account.parentNode.insertBefore(note, els.account);
  }

  function shortNpub(npub) {
    if (!npub) return '—';
    return npub.length > 20 ? npub.slice(0, 12) + '…' + npub.slice(-6) : npub;
  }

  // All accounts selectable in this prompt: the one it opened with, plus (only
  // for a login prompt — see canOfferAccountSwitch in background.js) any
  // others the user could switch to before approving.
  // A payment card offers the other accounts that have a wallet to pay from, in place of the
  // sign-in switcher. The card's own account is first.
  function payList() {
    return [
      { pubkey: data.payerPubkey, npub: data.npub, name: data.accountName, picture: data.accountPicture },
      ...(data.payFromOptions || []),
    ];
  }

  // The flags a payment card adds to its decision when another account was picked to pay from.
  function payFromExtra(action) {
    if (!isPayment || !data.payerPubkey || !payFrom || action === 'reject' || action === 'disable_invoices') return null;
    return { payFromPubkey: payFrom, bindPayer: !!els.bindPayerBox.checked };
  }

  function accountList() {
    return [
      { pubkey: data.activePubkey, npub: data.npub, name: data.accountName, picture: data.accountPicture },
      ...(data.otherAccounts || []),
    ];
  }

  const CHECK_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="switch-row-check"><polyline points="20 6 9 17 4 12"></polyline></svg>';

  // Account capsule (pfp + name + npub), matching the side panel's account card.
  function buildAccountCapsule() {
    const payPick = isPayment && !!data.payerPubkey;
    const list = payPick ? payList() : accountList();
    const chosen = list.find((a) => a.pubkey === (payPick ? payFrom : chosenPubkey)) || list[0];

    els.account.innerHTML = '';
    const label = document.createElement('div');
    label.className = 'as-label';
    label.textContent = isPayment ? tSec('Paying from') : tSec('Signing as');
    const av = document.createElement('img');
    av.className = 'acct-av';
    av.alt = ''; // the name beside it says who; the picture adds nothing to read out
    av.referrerPolicy = 'no-referrer';
    av.onerror = () => { av.onerror = null; av.src = avatarPh; };
    av.src = chosen.picture || avatarPh;
    const name = document.createElement('div');
    name.className = 'acct-name';
    name.textContent = chosen.name || shortNpub(chosen.npub);
    const np = document.createElement('div');
    np.className = 'acct-np';
    np.textContent = shortNpub(chosen.npub);
    const meta = document.createElement('div');
    meta.className = 'acct-meta';
    meta.append(name, np);
    const cap = document.createElement('div');
    cap.className = 'acct-capsule';
    cap.append(av, meta);
    els.account.append(label, cap);

    els.switchMenu.innerHTML = '';
    els.switchMenu.classList.add('hidden');
    // ONE menu, two groups — the old switcher and the "Not the right account?"
    // row said almost the same thing from two places. Group 1: accounts signed in
    // here, picking who signs this event (the card stays open). Group 2: the
    // detach targets the switcher can't reach — cancels the request and makes
    // that account active, under its existing lede. Payments keep their
    // pay-from picker, which never detaches.
    const allAccts = Array.isArray(data.allAccounts) ? data.allAccounts : [];
    const canDetach = !isPayment && !!data.wrongAccountEscape && allAccts.length > 0;
    const detachTargets = canDetach
      ? allAccts.filter((a) => !list.some((x) => x.pubkey === a.pubkey))
      : [];
    const canSwitch = payPick
      ? (data.payFromOptions || []).length > 0
      : !isPayment && ((data.otherAccounts || []).length > 0 || detachTargets.length > 0);
    // The same button serves both cards, so its words follow the card it is on.
    if (payPick) els.switchToggle.textContent = t('Pay from a different account');
    // "Use {name} for all further payments on this site": offered once another account is
    // picked, unticked every time the pick changes, so keeping a site on an account is
    // always a deliberate tap.
    if (payPick && payFrom) {
      els.bindPayerLabel.textContent = t('Use {{name}} for all further payments on this site', { name: chosen.name || shortNpub(chosen.npub) });
      els.bindPayer.classList.remove('hidden');
    } else {
      els.bindPayer.classList.add('hidden');
      els.bindPayerBox.checked = false;
    }
    if (!canSwitch) {
      els.switchToggle.classList.add('hidden');
      return;
    }
    // The capsule IS the switch, as in the panel: the toggle covers it, keeping its
    // words for screen readers, and a chevron on the capsule says it opens.
    els.switchToggle.classList.remove('hidden');
    cap.classList.add('switchable');
    cap.append(els.switchToggle);
    els.switchToggle.setAttribute('aria-expanded', 'false');
    els.switchToggle.onclick = () => {
      const open = els.switchMenu.classList.contains('hidden');
      if (open) {
        buildSwitchMenu(list, detachTargets, chosen.pubkey);
        els.switchMenu.classList.remove('hidden');
      } else {
        els.switchMenu.classList.add('hidden');
      }
      els.switchToggle.setAttribute('aria-expanded', String(open));
      cap.classList.toggle('open', open);
    };
  }

  function buildSwitchMenu(list, detachTargets, chosenPk) {
    els.switchMenu.innerHTML = '';
    const rows = (accts, chosenPk_, onPick, group) => {
      const g = document.createElement('div');
      g.className = 'acct-menu-group';
      if (group) {
        const head = document.createElement('div');
        head.className = 'acct-menu-head';
        head.textContent = group;
        g.append(head);
      }
      accts.forEach((a) => {
        const isChosen = chosenPk_ != null && a.pubkey === chosenPk_;
        const row = document.createElement('button');
        row.className = 'switch-row' + (isChosen ? ' active' : '');
        const av = document.createElement('img');
        av.className = 'switch-row-av';
        av.referrerPolicy = 'no-referrer';
        av.onerror = () => { av.onerror = null; av.src = avatarPh; };
        av.src = a.picture || avatarPh;
        const info = document.createElement('div');
        info.className = 'switch-row-info';
        const name = document.createElement('div');
        name.className = 'switch-row-name';
        name.textContent = a.name || shortNpub(a.npub);
        const np = document.createElement('div');
        np.className = 'switch-row-npub';
        np.textContent = shortNpub(a.npub);
        info.append(name, np);
        row.append(av, info);
        if (isChosen) row.insertAdjacentHTML('beforeend', CHECK_SVG);
        row.addEventListener('click', () => onPick(a));
        g.append(row);
      });
      return g;
    };
    // Group 1 — who signs this event. Choosing re-renders the capsule; the card
    // stays open.
    if (list.length && detachTargets !== 'ALL') {
      els.switchMenu.append(rows(list, chosenPk, (a) => {
        if (isPayment && data.payerPubkey) {
          // Paying from this account; the card's own account is "no pick".
          payFrom = a.pubkey === data.payerPubkey ? null : a.pubkey;
          els.bindPayerBox.checked = false;
        } else {
          chosenPubkey = a.pubkey === data.activePubkey ? null : a.pubkey;
        }
        els.switchMenu.classList.add('hidden');
        buildAccountCapsule();
        renderGraduated();
        renderRelaxHint();
      }, isPayment ? '' : tSec('Signed in here'))); // the accounts to pay from need no heading, as in the panel
    }
    // Group 2 — the detach escape. Choosing cancels the request and makes that
    // account active; the background throws, so this never signs.
    if (detachTargets === 'ALL') {
      els.switchMenu.append(rows(list, null, (a) => decide('detach', { detachPubkey: a.pubkey }), tSec('Other accounts')));
    } else if (detachTargets.length) {
      const g = document.createElement('div');
      g.className = 'acct-menu-group';
      const head = document.createElement('div');
      head.className = 'acct-menu-head';
      head.textContent = tSec('Other accounts');
      g.append(head);
      const lede = document.createElement('p');
      lede.className = 'acct-menu-lede';
      // Copy asserted identical to the panel's — see buildWrongAcctList in sidepanel.js
      // for why the reconnect instruction isn't here. This window closes on the
      // decision, so it has no toast of its own; the client's error is the only
      // channel either way.
      lede.textContent = tSec('Cancels this request and makes the selected account active.');
      g.append(lede);
      detachTargets.forEach((a) => {
        const row = document.createElement('button');
        row.className = 'switch-row';
        const av = document.createElement('img');
        av.className = 'switch-row-av';
        av.referrerPolicy = 'no-referrer';
        av.onerror = () => { av.onerror = null; av.src = avatarPh; };
        av.src = a.picture || avatarPh;
        const info = document.createElement('div');
        info.className = 'switch-row-info';
        const name = document.createElement('div');
        name.className = 'switch-row-name';
        name.textContent = a.name || shortNpub(a.npub);
        const np = document.createElement('div');
        np.className = 'switch-row-npub';
        np.textContent = shortNpub(a.npub);
        info.append(name, np);
        row.append(av, info);
        row.addEventListener('click', () => decide('detach', { detachPubkey: a.pubkey }));
        g.append(row);
      });
      els.switchMenu.append(g);
    }
  }

  // Disable Allow once + Trust this site while a destructive overwrite is
  // unacknowledged. Reject is never gated — the safe way out must stay reachable.
  function setLocked(locked) {
    if (els.allow) els.allow.disabled = locked;
    if (els.trust) els.trust.disabled = locked;
    const actions = els.allow && els.allow.parentNode; // .actions, not .prompt-footer
    if (actions) actions.classList.toggle('approval-locked', locked);
  }

  async function decide(action, opts) {
    if (action !== 'reject' && action !== 'disable_invoices' && pressTooSoon()) return;
    els.error.textContent = '';
    els.pinError.textContent = '';
    // The first press on a large payment only confirms. Before the unlock, so it cannot
    // spend a PIN attempt on a press that was never going to pay.
    if (action === 'once' && isLargePayment() && !largeArmed) {
      largeArmed = true;
      clearTimeout(largeTimer);
      largeTimer = setTimeout(() => { largeArmed = false; paintPay(); }, LARGE_SEND_WINDOW_MS);
      paintPay();
      settle();
      return;
    }
    // Unlock first if needed. 'detach' is included even though it never signs — see
    // decideApproval in sidepanel.js. Reject stays ungated.
    if (data.needUnlock && (action === 'once' || action === 'trust' || action === 'relax' || action === 'detach')) {
      const pin = els.pin.value;
      if (!pin) {
        els.pinError.textContent = t('Enter your PIN.');
        return;
      }
      // SIDECAR_UNLOCK contract (see background.js): branch on result.status, not ok.
      let unlocked;
      try {
        unlocked = await send({ type: 'SIDECAR_UNLOCK', pin });
      } catch (e) {
        // Distinct from a wrong PIN, and it must not read as one — a transport failure
        // spends none of the attempts, and telling someone their PIN was wrong when it
        // was not is how they burn the ones they have.
        els.pinError.textContent = (e && e.message) || t('Could not reach Sidecar. Try again.');
        return;
      }
      const st = unlocked && unlocked.ok && unlocked.result;
      if (!st || st.status !== 'ok') {
        els.pinError.textContent =
          st && st.status === 'throttled' ? tSec('Too many attempts. Try again in {{seconds}}s.', { seconds: Math.ceil(st.waitMs / 1000) })
          : st && st.status === 'bad' ? tn('Incorrect PIN. {{count}} attempt left before all data is erased.', 'Incorrect PIN. {{count}} attempts left before all data is erased.', st.remaining)
          : st && st.status === 'wiped' ? tSec('Too many attempts. All data on this device was erased.')
          : I18N.controlError(st) || I18N.controlError(unlocked) || t('Could not unlock');
        els.pin.value = '';
        els.pin.focus();
        return;
      }
    }

    let extra = null;
    // Payment + "remember a budget" checked → set an allowance for this site.
    if (isPayment && action === 'once' && els.rememberBudget.checked) {
      const budgetSats = parseInt(els.budgetAmount.value, 10);
      if (!budgetSats || budgetSats < 1) {
        els.error.textContent = tSec('Enter a budget in sats, or uncheck the box.');
        return;
      }
      action = 'budget';
      // Merge, don't assign: other flags (the auto-zap offer below, relaxMs) share
      // this object, and an assignment here silently dropped them.
      extra = Object.assign({}, extra, { budgetSats, perPaymentSats: 0 });
    }
    // Carry the still-ticked auto-zap offer back with the approval. Only an approval
    // reaches here, so declining the payment can never enable the setting.
    if (data.offerAutoZap > 0 && els.autozapOfferBox.checked) {
      extra = Object.assign({}, extra, { enableAutoZap: true });
    }
    if (data.offerPayAnywhere === true && els.payAnywhereOfferBox.checked) {
      extra = Object.assign({}, extra, { enablePayAnywhere: true });
    }
    // #482: carry the standing per-kind grant with the approval — only from the
    // graduated row's "Always sign". The background re-validates eligibility (and
    // never offers it on a shared-host identity check) before writing anything.
    if (data.canKindGrant && action === 'once' && opts && opts.alwaysKind === true) {
      extra = Object.assign({}, extra, { alwaysKind: true });
    }
    // "Not now" on the graduated row: the background starts this kind's count over,
    // whichever answer the card then gets.
    if (graduatedDeclined) extra = Object.assign({}, extra, { declineGraduated: true });
    // "Wrong account" escape: carry the account to make active. The background detaches
    // and then throws, so this never signs.
    if (action === 'detach') {
      extra = Object.assign({}, extra, { detachPubkey: (opts && opts.detachPubkey) || '' });
    }
    // Timed auto-sign window, from the graduated row on a shared-identity card.
    if (action === 'relax') {
      extra = Object.assign({}, extra, { relaxMs: (opts && opts.relaxMs) || 30 * 60000 });
    }
    // Picked a different account in the switcher (fresh-login prompts only).
    if (chosenPubkey && chosenPubkey !== data.activePubkey) {
      extra = Object.assign({}, extra, { switchToPubkey: chosenPubkey });
    }
    // A payment from another account than the site's own. The worker re-checks it against the
    // accounts the card offered; the box is the separate choice to keep the site on it.
    const payFromFlags = payFromExtra(action);
    if (payFromFlags) extra = Object.assign({}, extra, payFromFlags);

    const setDisabled = (v) => {
      els.allow.disabled = v;
      els.trust.disabled = v;
      els.reject.disabled = v;
      els.graduatedYes.disabled = v;
      els.graduatedNo.disabled = v;
      if (els.payDisableBtn) els.payDisableBtn.disabled = v;
    };
    setDisabled(true);
    try {
      await send({ type: 'SIDECAR_PROMPT_RESULT', id: promptId, action, extra });
    } catch (e) {
      // THE WORST STATE THIS WINDOW CAN BE IN. The buttons are disabled before the send,
      // so a transport that never settles left an approval the user could neither allow
      // nor reject, on a site waiting for an answer. Now that the send can fail, give the
      // controls back and say so — the decision is still theirs to make.
      setDisabled(false);
      els.error.textContent = (e && e.message) || t('Could not send your decision. Try again.');
      return;
    }
    // Background either navigates this window to the next queued request or closes it.
  }

  // The primary button is one answer: Sign (or Allow once) this one. The standing
  // answers live on the graduated row's own button.
  els.allow.addEventListener('click', () => decide('once'));
  // The graduated row (renderGraduated). Its words and its offer are set per card; the
  // answer is read off data.graduatedOffer, never off the label.
  els.graduatedYes.addEventListener('click', () => {
    const offer = data && data.graduatedOffer;
    if (!offer) return;
    if (offer.mode === 'relax') decide('relax', { relaxMs: 30 * 60000 });
    else decide('once', { alwaysKind: true });
  });
  els.graduatedNo.addEventListener('click', () => {
    graduatedDeclined = true;
    els.graduated.classList.add('hidden');
  });
  // The quiet shortcut: opens the same window the row's "Sign for 30 min" opens, one
  // card earlier.
  els.relaxHint.addEventListener('click', () => decide('relax', { relaxMs: 30 * 60000 }));
  els.trust.addEventListener('click', () => decide('trust'));
  els.reject.addEventListener('click', () => decide('reject'));
  if (els.payDisableBtn) els.payDisableBtn.addEventListener('click', () => decide('disable_invoices'));
  // The keystore can lock while this card sits unanswered (idle auto-lock). A card
  // queued while unlocked has no PIN field, and approving it would walk to the sign
  // and fail with "Keystore is locked". This page is a one-shot view of that one entry
  // and never sees the queue broadcast, so it listens for the lock itself and asks the
  // worker for the entry again. The worker decides: markPendingUnlocks has re-marked
  // the entry before the `locked` event goes out, and it leaves a getPublicKey or
  // getRelays card PIN-less, since answering one never touches the keystore. Deciding
  // here instead asked for a PIN on a login. decide() gates on data.needUnlock, so the
  // very next Approve unlocks instead of failing.
  async function onLockedWhileShowing(msg) {
    if (!(msg && msg.type === 'SIDECAR_EVENT' && msg.event === 'locked')) return;
    if (!data || data.needUnlock) return;
    let resp;
    try {
      resp = await send({ type: 'SIDECAR_GET_PROMPT_DATA', id: promptId });
    } catch (_) {
      return; // the worker did not answer; the sign still fails closed on the lock
    }
    if (!resp || !resp.ok || !resp.data || !resp.data.needUnlock || data.needUnlock) return;
    data.needUnlock = true;
    settle();
    els.unlock.classList.remove('hidden');
    setTimeout(() => els.pin.focus(), 50);
  }
  // Not the async function itself: a listener that returns a promise answers the message
  // in Firefox, and this page would then answer messages meant for the worker.
  chrome.runtime.onMessage.addListener((msg) => { onLockedWhileShowing(msg); });

  els.pin &&
    els.pin.addEventListener('keydown', (e) => {
      // Respect the destructive lock — Enter bypasses the disabled Allow button
      // otherwise. Same guard as the panel's PIN field.
      if (e.key === 'Enter' && !els.allow.disabled) els.allow.click();
    });

  init().then(settle).catch((e) => {
    // A blank approval window is indistinguishable from a hung one. Say what happened and
    // leave a way out — the site's request is unaffected either way; it stays pending
    // until this window answers or closes.
    try {
      els.error.textContent = (e && e.message) || t('Sidecar could not load this request.');
      els.reject.textContent = t('Close');
      els.reject.disabled = false;
    } catch (_) {}
  });
})();
