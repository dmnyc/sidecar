// Sidecar — saying what text an app wants sealed is, for the approval card (isolated module).
//
// An app that stores its settings asks Sidecar to encrypt a string, and the card used to print
// that string. When it was a wallet connection that meant a wall of characters with the
// connection's secret in the middle of it. Both approval surfaces keep separate copies of the
// drawing, so the part that is logic lives here, once, and is tested by running it:
//
//   describe(text)   null for text a person can simply read (it is shown as it is), otherwise
//                    { kind, ... } naming what the text is. The card says that in a sentence and
//                    keeps the text itself behind a "Show details" link.
//
// Nothing here is translated and nothing is drawn. The values (hosts, key names) come from the
// page, so a surface draws them with textContent and passes them to a template as parameters.
// A secret never leaves this module: describe() reports a connection's relays and nothing else.

(function () {
  'use strict';

  const MAX_PARSE = 20000; // past this a string is not parsed for a summary
  const MAX_NAMES = 4;
  const MAX_HOSTS = 3;

  // The host of a relay or web address, or '' when it is not one.
  function hostOf(u) {
    const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:@]+)(?::\d+)?(?:[/?#]|$)/i.exec(String(u || '').trim());
    return m ? m[1].toLowerCase() : '';
  }

  // The values of one query parameter, decoded, in order.
  function queryAll(text, name) {
    const q = text.indexOf('?');
    if (q === -1) return [];
    const out = [];
    for (const part of text.slice(q + 1).split('#')[0].split('&')) {
      const eq = part.indexOf('=');
      const k = eq === -1 ? part : part.slice(0, eq);
      if (k !== name) continue;
      let v = eq === -1 ? '' : part.slice(eq + 1);
      try { v = decodeURIComponent(v); } catch (_) {}
      out.push(v);
    }
    return out;
  }

  function uniqueHosts(urls) {
    const seen = [];
    for (const u of urls) {
      const h = hostOf(u);
      if (h && !seen.includes(h)) seen.push(h);
    }
    return seen;
  }

  // Detect a wallet connection, remote signer URI, private key, or recovery phrase (seed-words.js) anywhere inside a string
  // (including inside JSON objects, arrays, or prose). Returns only { kind } and NEVER
  // returns or echoes the secret itself. Kept aligned with SidecarSigningPolicy.findEmbeddedSecret.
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

  function describe(text) {
    const s = String(text == null ? '' : text).trim();
    if (!s) return null;

    // Connection strings carry a secret, so they are named and never read out.
    if (/^nostr\+walletconnect:\/\//i.test(s) || /^nostrwalletconnect:\/\//i.test(s)) {
      return { kind: 'wallet', hosts: uniqueHosts(queryAll(s, 'relay')).slice(0, MAX_HOSTS) };
    }
    if (/^bunker:\/\//i.test(s)) {
      return { kind: 'signer', hosts: uniqueHosts(queryAll(s, 'relay')).slice(0, MAX_HOSTS) };
    }
    if (/^(nsec1[02-9ac-hj-np-z]{50,}|ncryptsec1[02-9ac-hj-np-z]{40,})$/i.test(s)) {
      return { kind: 'private-key' };
    }

    // Any wallet/signer/private-key secret embedded inside JSON, an array, or prose must
    // also be named rather than printed on screen.
    const embedded = findEmbeddedSecret(s);
    if (embedded) return embedded;

    // A single web address, nothing else around it.
    if (/^https?:\/\/\S+$/i.test(s)) {
      const host = hostOf(s);
      if (host) return { kind: 'link', host };
    }

    if (s.length <= MAX_PARSE && (s[0] === '{' || s[0] === '[')) {
      let parsed;
      try { parsed = JSON.parse(s); } catch (_) { parsed = undefined; }
      if (Array.isArray(parsed)) return { kind: 'list', count: parsed.length };
      if (parsed && typeof parsed === 'object') {
        const keys = Object.keys(parsed);
        return {
          kind: 'object',
          count: keys.length,
          names: keys.slice(0, MAX_NAMES).map((k) => String(k).slice(0, 24)),
          more: Math.max(0, keys.length - MAX_NAMES),
        };
      }
    }

    // Ciphertext in the two shapes Nostr uses: NIP-04's base64?iv=base64, and NIP-44's version
    // byte (2 or 3) opening a long base64 run. Named as what they are, not as "encoded data".
    if (!/\s/.test(s) && s.length >= 24 && /^[A-Za-z0-9+/]+={0,2}\?iv=[A-Za-z0-9+/]+={0,2}$/.test(s)) return { kind: 'sealed' };
    if (!/\s/.test(s) && s.length >= 132 && /^A[gw][A-Za-z0-9+/]+={0,2}$/.test(s)) return { kind: 'sealed' };

    // One long unbroken run (hex, base64, ciphertext): nothing in it to read.
    if (s.length >= 40 && !/\s/.test(s)) return { kind: 'encoded', length: s.length };

    return null;
  }

  const api = { describe, findEmbeddedSecret, findKeyOrConnection, hostOf };
  if (typeof self !== 'undefined') self.SidecarSealedSummary = api;
  if (typeof globalThis !== 'undefined') globalThis.SidecarSealedSummary = api;
})();
