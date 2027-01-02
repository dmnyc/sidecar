// Sidecar — canonical signing policy & kind-risk rules (isolated module).
//
// Single source of truth for:
//   1. Which Nostr event kinds are high-risk and must NEVER be covered by a timed
//      relax window, a standing per-kind grant, or a multi-event batch card.
//   2. Author-hint validation (`event.pubkey`): honoring a known keystore account,
//      failing closed when a client explicitly names a 64-hex pubkey not in Sidecar.
//   3. Host authorization & multi-login safeguards: gating silent auto-allow paths
//      (NIP-42 relay auth, Auto Zaps, shared-host app-data sync) on an already-
//      authorized (host, account) pair, suppressing stale standing grants when a
//      host becomes shared, and forcing confirmation on `alwaysActive` hosts when
//      the globally active account is not authorized on that host.
//
// Loaded BEFORE relax-grants.js, kind-grants.js, and replaceable-baseline.js in both
// background.js (importScripts) and manifest.json (background.scripts). Zero runtime
// dependencies so it can be unit-tested directly in a bare VM context.

(function () {
  'use strict';

  // Account / wallet control kinds (NIP-46 bunker, NWC request/response).
  const CONTROL_KINDS = new Set([24133, 23194, 23195]);

  // Replaceable kinds watched by replaceable-baseline.js (profile, follows, mutes,
  // NIP-85 trust providers). Kept aligned with SidecarBaseline.TRACKED.
  const BASELINE_REPLACEABLE_KINDS = new Set([0, 3, 10000, 10040]);

  // Deletion & vanish kinds: NIP-09 (5) and NIP-62 Request to Vanish (62).
  // Both ask relays to permanently drop events (kind 62 asks for ALL of them).
  const DELETION_KINDS = new Set([5, 62]);

  // Spend-commitment kinds: NIP-57 zap request (9734). Auto Zaps carry explicit
  // per-zap and daily caps; relax windows, standing grants, and batches carry none.
  const PAYMENT_KINDS = new Set([9734]);

  // Relay authentication: NIP-42 (22242). Well-formed auth on an already-authorized
  // host is auto-allowed directly; malformed or unauthorized auth must confirm.
  const AUTH_KINDS = new Set([22242]);

  const HEX64 = /^[0-9a-f]{64}$/i;

  function isValidPubkeyHex(value) {
    return typeof value === 'string' && HEX64.test(value.trim());
  }

  function normalizePubkeyHex(value) {
    return isValidPubkeyHex(value) ? value.trim().toLowerCase() : null;
  }

  function isControlKind(kind) {
    return kind != null && CONTROL_KINDS.has(kind);
  }

  // Every replaceable kind (0, 3, and the whole NIP-01 replaceable range 10000-19999:
  // mutes, relay lists, bookmarks, DM relays, blossom servers, trust providers, etc.)
  // wholly replaces the previous version with no merge and no undo.
  function isReplaceableKind(kind) {
    return kind != null && (BASELINE_REPLACEABLE_KINDS.has(kind) || (kind >= 10000 && kind < 20000));
  }

  function isDeletionKind(kind) {
    return kind != null && DELETION_KINDS.has(kind);
  }

  // DELETIONS A TRUSTED SITE MAY SIGN WITHOUT A CARD, for one account: this many in an hour,
  // counted across requests as well as within one, so sending them one at a time or all
  // together comes to the same thing. Request to Vanish is never among them.
  const DELETE_LIMIT = 10;
  const DELETE_WINDOW_MS = 60 * 60 * 1000;

  // How many things a kind 5 names: each event (`e`) and each addressable record (`a`), once.
  function deletionCount(ev) {
    if (!ev || ev.kind !== 5 || !Array.isArray(ev.tags)) return 0;
    const named = new Set();
    for (const t of ev.tags) {
      if (Array.isArray(t) && (t[0] === 'e' || t[0] === 'a') && t[1]) named.add(t[0] + ':' + t[1]);
    }
    return named.size;
  }

  // `log` is what was already let through, [{ t, n }]. Returns whether this one needs a card,
  // and the log to keep. One that needs a card is not added: it has not been signed.
  function chargeDeletions(log, count, now) {
    const kept = (Array.isArray(log) ? log : []).filter((x) => x && now - x.t < DELETE_WINDOW_MS);
    const used = kept.reduce((sum, x) => sum + x.n, 0);
    if (count > 0 && used + count > DELETE_LIMIT) return { ask: true, log: kept };
    return { ask: false, log: count > 0 ? kept.concat({ t: now, n: count }) : kept };
  }

  function isPaymentKind(kind) {
    return kind != null && PAYMENT_KINDS.has(kind);
  }

  function isAuthKind(kind) {
    return kind != null && AUTH_KINDS.has(kind);
  }

  function isHighRiskKind(kind) {
    return kind != null && (
      CONTROL_KINDS.has(kind) ||
      isReplaceableKind(kind) ||
      DELETION_KINDS.has(kind) ||
      PAYMENT_KINDS.has(kind) ||
      AUTH_KINDS.has(kind)
    );
  }

  // Timed relax windows (relax-grants.js): encrypt/decrypt carry kind == null and
  // stay relaxable; any high-risk signEvent kind never relaxes.
  function neverRelaxes(kind) {
    return isHighRiskKind(kind);
  }

  // Standing per-kind grants (kind-grants.js): signEvent kinds only, never high-risk.
  function isGrantableKind(kind) {
    return kind != null && !isHighRiskKind(kind);
  }

  // Multi-event batch cards (background.js isBatchableEntry): signEvent kinds must
  // never batch when high-risk — one tap on "Allow all" must never sign a deletion,
  // vanish, replaceable list overwrite, control message, zap commitment, or auth.
  function isBatchableKind(kind) {
    return kind != null && !isHighRiskKind(kind);
  }

  // True when `pubkey` has already been authorized on `host` (present in the host's
  // authorized account list or currently pinned as the host's bound account).
  // Silent auto-allow paths (NIP-42 relay auth, Auto Zaps, shared-host app-data sync)
  // require this so an arbitrary website the user never logged into cannot silently
  // obtain a signature or learn the user's pubkey.
  function isHostAuthorized(authorizedAccounts, boundPubkey, pubkey) {
    if (!pubkey) return false;
    if (boundPubkey && boundPubkey === pubkey) return true;
    return Array.isArray(authorizedAccounts) && authorizedAccounts.includes(pubkey);
  }

  // Text / note / comment / article kinds where script-injection payloads must trip an
  // explicit warning (e.g. Primal web XSS worm self-propagating kind:1 notes).
  // Deliberately excludes kind:1337 (code snippets).
  const SCRIPT_CHECK_KINDS = new Set([1, 9, 11, 1111, 1311, 30023, 30024, 30818]);

  // Embedded wallet/signer/key secrets anywhere in a string (including inside JSON/arrays).
  // A recovery phrase is seed-words.js's to spot, which loads before this file.
  // Kept aligned with SidecarSealedSummary.findEmbeddedSecret; NEVER returns the raw secret.
  const EMBEDDED_PRIVKEY_RE = /(?:^|[^a-z0-9])(?:nsec1[02-9ac-hj-np-z]{50,}|ncryptsec1[02-9ac-hj-np-z]{40,})/i;
  // A connection URI is only a secret with its 64-hex pubkey after the scheme; the bare
  // scheme in prose ("a bunker:// signer link") connects to nothing and is not flagged.
  const EMBEDDED_SIGNER_RE = /(?:^|[^a-z0-9+.-])bunker:(?:\/\/|\\\/\\\/)[0-9a-f]{64}/i;
  // Some apps write a connection's keys as npub1… and nsec1… instead of hex.
  const EMBEDDED_WALLET_RE = /(?:^|[^a-z0-9+.-])nostr\+?walletconnect:(?:\/\/|\\\/\\\/)(?:[0-9a-f]{64}|npub1[02-9ac-hj-np-z]{58})/i;
  // That nsec1… is the connection's own key, not a person's, so it is left out when looking for
  // a private key. One anywhere else in the text still counts. The length is capped, so that a
  // long text full of connections stays quick to check.
  const WALLET_NSEC_RE = /(nostr\+?walletconnect:(?:\/\/|\\\/\\\/)(?:[0-9a-f]{64}|npub1[02-9ac-hj-np-z]{58})[^\s"'<>]{0,2000}?secret=)nsec1[02-9ac-hj-np-z]{58}(?![a-z0-9])/gi;

  // Without the recovery phrase, for text a person is writing: a phrase is a run of plain words,
  // and a list of ingredients or topics can look like one.
  function findKeyOrConnection(text) {
    if (typeof text !== 'string' || !text) return null;
    if (EMBEDDED_PRIVKEY_RE.test(text) && EMBEDDED_PRIVKEY_RE.test(text.replace(WALLET_NSEC_RE, '$1'))) return { kind: 'private-key' };
    if (EMBEDDED_SIGNER_RE.test(text)) return { kind: 'signer' };
    if (EMBEDDED_WALLET_RE.test(text)) return { kind: 'wallet' };
    return null;
  }

  function findEmbeddedSecret(text) {
    if (typeof text !== 'string' || !text) return null;
    const found = findKeyOrConnection(text);
    if (found && found.kind !== 'wallet') return found;
    // Before the wallet: an Allow for your wallet connections covers all of them, a phrase never.
    if (globalThis.SidecarSeedWords.hasPhrase(text)) return { kind: 'seed' };
    return found;
  }

  // Whose private key a decrypted text holds, for the card that asks about it. `toPubkey` turns an
  // nsec1… into its public key ('' if it is not a real one) and `accounts` are the public keys saved
  // here. Returns { own, whose } and never the key: `own` is the account it belongs to, and `whose`
  // is 'other' when every key was read and none is saved here, 'locked' for a password-locked key
  // (ncryptsec1…), which cannot be read, or '' when it cannot be said.
  const NSEC_RE = /(?:^|[^a-z0-9])(nsec1[02-9ac-hj-np-z]{58})(?![a-z0-9])/gi;
  const NSEC_MAX = 50; // each takes a moment to work out, and a stranger may have written the text
  function whosePrivateKey(text, toPubkey, accounts) {
    const s = typeof text === 'string' ? text : '';
    const found = new Set(Array.from(s.matchAll(NSEC_RE), (m) => m[1].toLowerCase()));
    let known = found.size > 0 && found.size <= NSEC_MAX;
    for (const nsec of [...found].slice(0, NSEC_MAX)) {
      let pubkey = '';
      try { pubkey = toPubkey(nsec) || ''; } catch (_) { /* not a real key */ }
      if (pubkey && accounts.includes(pubkey)) return { own: pubkey, whose: 'own' };
      if (!pubkey) known = false;
    }
    if (/ncryptsec1/i.test(s)) return { own: '', whose: found.size ? '' : 'locked' };
    return { own: '', whose: known ? 'other' : '' };
  }

  // Script-injection / XSS worm payload tripwire on text/note/comment/article events:
  // matches `<script` anywhere, or `javascript:` paired with execution/exfil primitives
  // (`eval(`, `Function(`, `fetch(`, `import(`, `document.`, `window.`).
  const SCRIPT_TAG_RE = /<script/i;
  const JS_URI_RE = /javascript\s*:/i;
  const JS_PRIMITIVE_RE = /(?:\b(?:eval|Function|fetch|import)\s*\(|\b(?:document|window)\s*(?:\.|\[))/i;

  // Sensitive app-data (kind:30078) keywords that touch wallet connections, NWC, signers,
  // subsettings, or credentials. Such events must never silently auto-allow on shared
  // hosts or ride a 30078 burst-coalescing window.
  const SENSITIVE_APP_DATA_RE =
    /nwc|wallet|secret|bunker|subsettings|credential|privkey|mnemonic|nsec1|ncryptsec1/i;

  function isSensitiveAppDataEvent(ev) {
    if (!ev || ev.kind !== 30078) return false;
    if (Array.isArray(ev.tags)) {
      for (const t of ev.tags) {
        if (Array.isArray(t) && t[0] === 'd' && typeof t[1] === 'string' && SENSITIVE_APP_DATA_RE.test(t[1])) {
          return true;
        }
      }
    }
    if (typeof ev.content === 'string' && ev.content && SENSITIVE_APP_DATA_RE.test(ev.content)) {
      return true;
    }
    return false;
  }

  // Classify a signEvent request for high-severity attack indicators (XSS worm notes or
  // wallet/signer/private-key secret leakage). Returns a structured warning object
  // (never containing the raw secret) or null when clean.
  function checkSuspiciousSignEvent(ev, opts) {
    if (!ev || typeof ev !== 'object') return null;
    const kind = ev.kind;
    const content = typeof ev.content === 'string' ? ev.content : '';
    const sealedPlaintext = opts && typeof opts.sealedPlaintext === 'string' ? opts.sealedPlaintext : '';
    const activePubkey = opts && typeof opts.activePubkey === 'string' ? opts.activePubkey.trim().toLowerCase() : '';

    // 1. Script-injection payload on text/note/comment/article kinds.
    if (SCRIPT_CHECK_KINDS.has(kind) && content) {
      if (SCRIPT_TAG_RE.test(content) || (JS_URI_RE.test(content) && JS_PRIMITIVE_RE.test(content))) {
        return { type: 'script-injection', kind };
      }
    }

    // 2. Unencrypted wallet/signer/private-key secret directly in event.content: ALWAYS
    //    warn regardless of kind (even kind:30078 — plaintext secrets must never silently
    //    be signed and published to public relays).
    const rawSecret = findEmbeddedSecret(content);
    if (rawSecret) {
      return { type: 'secret-leak', secretKind: rawSecret.kind, kind };
    }

    // 3. Embedded secret inside sealedPlaintext (ciphertext Sidecar just encrypted):
    //    exempt ONLY legitimate self-addressed encrypted app-data backups (kind:30078
    //    encrypted to self with no third-party `p` tag). Any other kind (e.g. kind:1,
    //    kind:4 DM to another pubkey) or non-self encryption ALWAYS triggers.
    const sealedSecret = findEmbeddedSecret(sealedPlaintext);
    if (sealedSecret) {
      const hasThirdPartyP = Array.isArray(ev.tags) && ev.tags.some((t) => {
        if (!Array.isArray(t) || t[0] !== 'p' || typeof t[1] !== 'string' || !t[1].trim()) return false;
        return !activePubkey || t[1].trim().toLowerCase() !== activePubkey;
      });
      const encryptedToSelf = opts && typeof opts.sealedToSelf === 'boolean'
        ? opts.sealedToSelf
        : !hasThirdPartyP;
      const isSelfAppDataBackup = kind === 30078 && encryptedToSelf && !hasThirdPartyP;
      if (!isSelfAppDataBackup) {
        return { type: 'secret-leak', secretKind: sealedSecret.kind, kind };
      }
    }

    return null;
  }

  // Decide whether a silent auto-allow path may skip the interactive approval prompt
  // for this request. Pure function over already-resolved booleans so every combination
  // can be exhaustively unit-tested without mocking chrome.storage.
  function evaluateAutoAllow(ctx) {
    const hostAuthorized = !!ctx.hostAuthorized;
    const destructive = !!ctx.destructive;
    const suspicious = !!ctx.suspicious;
    const sharedIdentity = !!ctx.sharedIdentity;

    // Destructive overwrites (wipe / suspicious follow-list growth) and security
    // tripwires (script injection, secret decryption/exfiltration) override EVERY
    // silent skip — including trusted sites, relax windows, and standing grants.
    // So do a Request to Vanish and a run of deletions past the hourly limit (alwaysAsk).
    if (destructive || suspicious || ctx.alwaysAsk) {
      return {
        relayAuthAutoAllow: false,
        appDataAutoAllow: false,
        zapAutoSign: false,
        kindGrantActive: false,
        needApproval: true,
      };
    }

    // Silent auto-allow paths that bypass the ask tier on an unconnected site would
    // leak the user's pubkey or sign spend commitments for any page they visit.
    // Every one of them requires the host to already be authorized for this account.
    const relayAuthAutoAllow = !!ctx.isRelayAuth && hostAuthorized;
    const appDataAutoAllow = !!ctx.appDataExempt && !!ctx.sharedHost && hostAuthorized;
    const zapAutoSign = !!ctx.zapAutoEligible && hostAuthorized;

    // A standing per-kind grant saved BEFORE a host became shared (2+ accounts) must
    // never silently bypass the shared-identity confirm when the client did not name
    // the author (sharedIdentity is true).
    const kindGrantActive = !!ctx.kindGrantHas && !sharedIdentity;

    const autoAllowed =
      !!ctx.coalesced ||
      appDataAutoAllow ||
      !!ctx.decryptCoalesced ||
      !!ctx.pubkeyCoalesced ||
      !!ctx.relaxActive ||
      zapAutoSign ||
      kindGrantActive;

    const needApproval = autoAllowed
      ? false
      : ((ctx.status === 'ask' && !relayAuthAutoAllow) || sharedIdentity);

    return {
      relayAuthAutoAllow,
      appDataAutoAllow,
      zapAutoSign,
      kindGrantActive,
      needApproval,
    };
  }

  // On a shared host with the "Always sign as active account" opt-out enabled,
  // if the globally active account has NEVER been authorized on this host, we must
  // NOT silently fall back to a different account's binding. Force confirmation so
  // the user sees who would sign (and can detach/switch via the escape control).
  function shouldForceConfirmForAlwaysActive(alwaysActive, authorizedAccounts, globalActive) {
    if (!alwaysActive) return false;
    return !(Array.isArray(authorizedAccounts) && globalActive && authorizedAccounts.includes(globalActive));
  }

  const api = {
    CONTROL_KINDS,
    BASELINE_REPLACEABLE_KINDS,
    DELETION_KINDS,
    PAYMENT_KINDS,
    AUTH_KINDS,
    SCRIPT_CHECK_KINDS,
    isValidPubkeyHex,
    normalizePubkeyHex,
    isControlKind,
    isReplaceableKind,
    isDeletionKind,
    DELETE_LIMIT,
    DELETE_WINDOW_MS,
    deletionCount,
    chargeDeletions,
    isPaymentKind,
    isAuthKind,
    isHighRiskKind,
    neverRelaxes,
    isGrantableKind,
    isBatchableKind,
    isHostAuthorized,
    findEmbeddedSecret,
    findKeyOrConnection,
    whosePrivateKey,
    isSensitiveAppDataEvent,
    checkSuspiciousSignEvent,
    evaluateAutoAllow,
    shouldForceConfirmForAlwaysActive,
  };

  if (typeof self !== 'undefined') self.SidecarSigningPolicy = api;
  if (typeof globalThis !== 'undefined') globalThis.SidecarSigningPolicy = api;
})();
