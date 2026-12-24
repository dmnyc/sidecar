// Sidecar NWC (NIP-47) client — talks to an external Lightning wallet service
// (Alby Hub, Coinos, Mutiny, …) over the wallet's own relay. Sidecar holds no funds.
//
// Built entirely on the bundled nostr-tools (window.NostrTools): no new deps.
// Runs in the side-panel page context (needs WebSocket + a live page).
//
// Protocol: encrypt a {method,params} request to the wallet's pubkey (NIP-04),
// publish as a kind:23194 event tagged ['p', walletPubkey], then await the
// kind:23195 response tagged ['e', requestId]. 23195 is ephemeral (relays don't
// store it), so we subscribe BEFORE publishing.

(function (root) {
  'use strict';
  const NT = root.NostrTools;

  const nowSec = () => Math.floor(Date.now() / 1000);

  // THE MOST SIDECAR PAYS AT ONCE: 99,999,999 sats, just under one bitcoin. Nothing that
  // size belongs in a browser extension, and a page that asks for more is a scam or a
  // mistake, so every payment surface refuses it with a message instead of a Pay button.
  // One number for all of them: the panel reads it from here, and background.js too.
  const MAX_PAY_SATS = 99999999;
  // An invoice's amount in msat, read from its prefix, which ends at the LAST '1' (bech32
  // data has none). 0 when it states none.
  function invoiceMsat(invoice) {
    const s = String(invoice || '').replace(/^lightning:/i, '').trim().toLowerCase();
    const sep = s.lastIndexOf('1');
    const m = sep > 0 && /^ln(?:bc|tb|bcrt|tbs|sb)(\d+)([munp]?)$/.exec(s.slice(0, sep));
    if (!m) return 0;
    const PER = { m: 1e8, u: 1e5, n: 1e2, p: 1e-1, '': 1e11 };
    return Number(m[1]) * PER[m[2]];
  }
  // Refused here, so the wallet never saw it: walletDenied, the contract that says the money
  // stayed put, holds.
  function overLimitError() {
    const e = new Error('Sidecar can\'t pay more than 99,999,999 sats at once');
    e.overLimit = true;
    e.walletDenied = true;
    return e;
  }

  function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  const REQUEST_TIMEOUT = 30000;
  const LOOKUP_TIMEOUT = 10000;
  const PROBE_TIMEOUT = 5000;
  // Between tries at a relay that would not open, and how long one try may take to connect
  // (nostr-tools gives up on a connection after 3 seconds).
  const RETRY_FIRST = 500;
  const RETRY_MAX = 4000;
  const CONNECT_ALLOWANCE = 3500;

  // Is the wallet's relay reachable at all? Opens a bare WebSocket and races it
  // against a short timeout. Used only to word a timeout correctly (see #120) —
  // never to decide whether a payment happened.
  //
  // A raw socket rather than SimplePool: nostr-tools doesn't cleanly expose
  // per-relay connect errors, and this needs to distinguish "can't reach the relay"
  // from "relay is fine, the wallet is quiet."
  function probeRelay(url) {
    return new Promise((resolve) => {
      let done = false;
      let ws;
      const finish = (up) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { if (ws) ws.close(); } catch (_) {}
        resolve(up);
      };
      const timer = setTimeout(() => finish(false), PROBE_TIMEOUT);
      try {
        ws = new WebSocket(url);
        ws.onopen = () => finish(true);
        ws.onerror = () => finish(false);
        ws.onclose = () => finish(false); // closed before open ⇒ unreachable
      } catch (_) {
        finish(false); // malformed URL, blocked scheme, etc.
      }
    });
  }

  // Relays to probe as a CONTROL when the wallet's own relay fails to open.
  //
  // A failed probe proves one thing: we could not open a socket in five seconds. It
  // does NOT prove the relay is down, and Sidecar used to claim exactly that — "the
  // relay looks down, not Sidecar" — which is confidently wrong when the browser has
  // run out of WebSocket connections. Reported after every NWC relay went "down" at
  // once, Alby and Rizful together, while both answered in ~200ms from outside the
  // browser. Two unrelated operators failing simultaneously is near-proof of a local
  // cause, and that signal was available and ignored.
  //
  // Injected rather than hardcoded so the control set is relays the user ALREADY talks
  // to — no new hosts learn anything they did not already know.
  let controlRelays = [];
  function setControlRelays(urls) {
    controlRelays = Array.isArray(urls) ? urls.filter((u) => typeof u === 'string') : [];
  }

  // Did EVERYTHING fail, or just this relay? Returns true only when at least one
  // control was tried and no control could be opened either.
  async function isLocalSocketFailure(walletRelay) {
    let host = '';
    try { host = new URL(walletRelay).host; } catch (_) {}
    const controls = controlRelays
      .filter((u) => { try { return new URL(u).host !== host; } catch (_) { return false; } })
      .slice(0, 2); // two is enough to tell "one relay" from "all of them"
    if (!controls.length) return false; // no evidence either way — do not guess
    const ups = await Promise.all(controls.map(probeRelay));
    return ups.every((up) => !up);
  }

  function makeClient(connectionString) {
    const conn = NT.nip47.parseConnectionString(connectionString); // { pubkey, relay, secret }
    const sk = hexToBytes(conn.secret);
    const walletPubkey = conn.pubkey;
    const relay = conn.relay;

    // ONE POOL PER CLIENT, not a module singleton.
    //
    // This was a real, reproducible way to break the wallet until a full extension
    // reload: the pool used to be module-level, and close() called
    // pool().close([relay]) — closing that relay in the SHARED pool. Every connect,
    // restore and Rizful quick-start creates a throwaway client to validate the
    // string with getInfo() and then closes it, which marked the relay closed for
    // the real client created moments later on the same relay. Balance stopped
    // returning, transactions failed, and nothing recovered because the singleton
    // survived for the life of the page.
    //
    // A pool per client makes close() affect only that client. The cost is one
    // WebSocket per client instead of one shared per relay — negligible, since at
    // most a couple of clients are alive at once and the validation probes are
    // short-lived.
    let _pool = null;
    // enableReconnect, because nostr-tools defaults it to FALSE: without it,
    // handleHardClose closes every subscription and never reopens, so one dropped
    // socket leaves this client permanently dead. Every later request then publishes
    // into a corpse and waits out the full REQUEST_TIMEOUT — which is how a healthy
    // relay got reported as "the relay looks down".
    //
    // Not a complete fix on its own: reconnect backoff starts at 10s and the kind:23195
    // reply is ephemeral, so a request already in flight is still lost. It keeps a
    // long-lived client healthy; getSwNwc's invalidation handles the in-flight case.
    //
    // websocketImplementation: nostr-tools never closes the socket it creates when a
    // connect times out (see ws-guard.js). A pool per client means every connect,
    // restore and quick-start builds another one, so this path leaks faster than the
    // panel's single pool does.
    const pool = () => (_pool || (_pool = new NT.SimplePool({
      enableReconnect: true,
      websocketImplementation: (self.SidecarWsGuard && self.SidecarWsGuard.impl()) || undefined,
    })));
    let closed = false;

    const encrypt = (text) => NT.nip04.encrypt(sk, walletPubkey, text);
    const decrypt = (cipher) => NT.nip04.decrypt(sk, walletPubkey, cipher);

    // Rejection contract, which matters for pay_invoice: a rejected request does
    // NOT mean the wallet did nothing. Once the kind:23194 request is published the
    // wallet may act on it, and our ability to hear the kind:23195 answer is a
    // separate, fallible thing — 23195 is ephemeral, so relays don't replay it if
    // the connection blips. Only `err.walletDenied` (the wallet explicitly answered
    // with an error) means no money moved. Every other rejection — timeout, dropped
    // relay, undecryptable response — is INDETERMINATE, and a caller that spends
    // money must verify with lookup_invoice before reporting failure.
    function asSentence(msg) {
      const clean = String(msg).replace(/\s+/g, ' ').trim();
      if (!clean) return clean;
      if (/\b(?:RecipientRejected|IncorrectPaymentDetails|incorrect_or_unknown_payment_details|FAILURE_REASON_INCORRECT_PAYMENT_DETAILS)\b/i.test(clean)) {
        return 'Invoice already paid or canceled.';
      }
      if (/\b(?:RouteNotFound|FAILURE_REASON_NO_ROUTE)\b/i.test(clean)) {
        return 'No route found.';
      }
      if (/\bRetriesExhausted\b/i.test(clean)) {
        return 'Payment failed after retries.';
      }
      if (/\b(?:PaymentExpired|FAILURE_REASON_TIMEOUT)\b/i.test(clean)) {
        return 'Payment timed out.';
      }
      if (/\b(?:InsufficientBalance|FAILURE_REASON_INSUFFICIENT_BALANCE)\b/i.test(clean)) {
        return 'Insufficient balance.';
      }
      if (/^Received payment failed event:\s*[A-Za-z0-9_]+\.?$/i.test(clean)) {
        return 'Payment failed.';
      }
      const noisy = clean.length > 140
        || /(?:^|\s)--[a-z][a-z0-9._-]*/i.test(clean)
        || /\bUsage:\s|\s\|\s|\bexited\b[^.]{0,40}\bcode\s+\d+|\bexit\s+(?:code|status)\s+\d+/i.test(clean)
        || /\b(?:rpc error|grpc|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ECONNRESET|TypeError|ReferenceError|SyntaxError)\b/i.test(clean)
        || /\bat\s+\S+\s*\([^)]*:\d+/.test(clean)
        || /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/.test(clean)
        || /^\s*[\x5b\x7b<]|<\/?[a-z][^>]*>/i.test(clean)
        || (clean.match(/:\s/g) || []).length >= 2
        || clean.split(/\s+/).some((w) => { const b = w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''); return b.length >= 20 && /[A-Za-z]/.test(b) && /\d/.test(b); });
      if (noisy) return 'The wallet could not complete the request.';
      const first = clean.charAt(0).toUpperCase() + clean.slice(1);
      return /[.!?]$/.test(first) ? first : first + '.';
    }

    function request(method, params, timeoutMs) {
      return new Promise((resolve, reject) => {
        (async () => {
          // A closed client's pool has its relay shut; requesting on it would hang
          // until the timeout and report a false "wallet didn't respond."
          if (closed) throw new Error('This wallet connection was closed');
          const content = await encrypt(JSON.stringify({ method, params: params || {} }));
          const reqEvent = NT.finalizeEvent(
            { kind: 23194, created_at: nowSec(), tags: [['p', walletPubkey]], content },
            sk
          );
          let settled = false;
          let timer = null;
          // Whether any relay accepted the request event. Distinguishes "nobody heard
          // us" (a dead local socket) from "we were heard and nothing came back"
          // (a quiet wallet) when the timeout fires.
          let published = false;
          let sub = null;
          // nostr-tools ≥2.20 subscriptions take a single filter object, not an array.
          const listen = () => pool().subscribeMany(
            [relay],
            { kinds: [23195], authors: [walletPubkey], '#e': [reqEvent.id] },
            {
              onevent: async (ev) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try { sub.close(); } catch (_) {}
                try {
                  const res = JSON.parse(await decrypt(ev.content));
                  if (res.error) {
                    // The wallet answered, and the answer was no. This is the ONLY
                    // failure we can be certain left the money where it was — see
                    // the rejection contract above.
                    // Sentence-cased: this text goes straight to a toast or an error line,
                    // and wallets write theirs for logs ("this invoice has already been
                    // paid"). A bare code is left as it is.
                    const err = new Error(res.error.message ? asSentence(res.error.message) : res.error.code || 'Wallet error');
                    err.walletDenied = true;
                    // The wallet's own code (NIP-47: NOT_FOUND, INSUFFICIENT_BALANCE ...), so a caller
                    // can tell what kind of no it was without matching on wording that differs by wallet.
                    err.code = res.error.code;
                    reject(err);
                  } else resolve(res.result);
                } catch (e) {
                  reject(new Error('Could not read wallet response'));
                }
              },
            }
          );
          // Name the actual cause instead of one generic timeout for three different
          // failures (#120). A dead relay and a quiet wallet are the same 30-second
          // wait today, which reads as a Sidecar bug either way.
          const giveUpAt = Date.now() + (timeoutMs || REQUEST_TIMEOUT);
          timer = setTimeout(async () => {
            if (settled) return;
            settled = true;
            try { sub.close(); } catch (_) {}
            const relayUp = await probeRelay(relay);
            let err;
            if (!relayUp && (await isLocalSocketFailure(relay))) {
              // Nothing opened, including relays that had been working. That is the
              // browser, not the relay — and saying otherwise sends people to check a
              // service that is fine.
              err = new Error("Your browser can't open new connections right now. Close other Nostr tabs, or restart the browser.");
              err.localSocketFailure = true;
            } else if (!relayUp) {
              const host = (() => { try { return new URL(relay).host; } catch (_) { return relay; } })();
              err = new Error("Can't reach your wallet's relay (" + host + ") — the relay looks down, not Sidecar.");
              err.relayDown = true;
            } else if (!published) {
              // Third case, and the one that produced a false accusation: the relay
              // answers a fresh probe, but OUR socket never accepted the publish — a
              // connection that died while idle. Blaming the relay or the wallet is
              // wrong; the honest answer is that the link went stale and a retry
              // (which now builds a new client — see closeSwNwc in payAndConfirm)
              // will work.
              err = new Error('Lost the connection to your wallet — please try again.');
              err.staleSocket = true;
            } else {
              err = new Error("Your wallet didn't respond in time — it may be offline or not running.");
              err.walletSilent = true;
            }
            // Still INDETERMINATE for spends: see the rejection contract above. Only
            // walletDenied means the money definitely stayed put.
            reject(err);
          }, timeoutMs || REQUEST_TIMEOUT);
          // Listen, then ask. A connection that fails takes BOTH with it: nostr-tools ends the
          // subscription, and publish() RESOLVES, with the text "connection failure: ...". Taken for
          // "sent", that left one failed connection waiting out the whole timeout and then blaming a
          // wallet nobody had asked. Nothing has left this machine at that point, so trying again
          // cannot send a payment twice. Any other failure may have been heard, and is left alone.
          for (let wait = RETRY_FIRST; ; wait = Math.min(wait * 2, RETRY_MAX)) {
            sub = listen();
            let said;
            try {
              said = await Promise.any(pool().publish([relay], reqEvent));
            } catch (_) {
              break; // not accepted: the timeout will reject — with a probed message
            }
            if (!/^connection failure:/.test(String(said))) { published = true; break; }
            try { sub.close(); } catch (_) {}
            // Never start one that could land after the caller has been told it failed.
            if (settled || Date.now() + wait + CONNECT_ALLOWANCE > giveUpAt) break;
            await new Promise((r) => setTimeout(r, wait));
            if (settled) break;
            if (closed) { settled = true; clearTimeout(timer); throw new Error('This wallet connection was closed'); }
          }
        })().catch(reject);
      });
    }

  // Subscribe to NIP-47 kind:23196 notification events (payment_received,
  // payment_sent). Returns a handle with .close(). The callback receives the
  // decrypted notification object: { notification_type, notification }.
  // Not all wallets send these — the caller should keep a polling fallback.
  function subscribeNotifications(onNotification) {
    // `subClosed`, not `closed` — the client-level `closed` above tracks whether the
    // whole client was torn down, and shadowing it here would make the handle's
    // close() look like it closed the client (or vice versa).
    let subClosed = false;
    let sub = null;
    try {
      sub = pool().subscribeMany(
        [relay],
        { kinds: [23196], authors: [walletPubkey] },
        {
          onevent: async (ev) => {
            if (subClosed || closed) return;
            try {
              const payload = JSON.parse(await decrypt(ev.content));
              onNotification(payload);
            } catch (_) { /* ignore un-decryptable notifications */ }
          },
        }
      );
    } catch (_) { /* wallet or relay may not support notifications — that's fine */ }
    return {
      close() {
        subClosed = true;
        try { if (sub) sub.close(); } catch (_) {}
      },
    };
  }

  return {
      walletPubkey,
      relay,
      getInfo: () => request('get_info'),
      getBalance: () => request('get_balance'), // → { balance } in msat
      // Over MAX_PAY_SATS, never sent: the last check under every payment, whichever surface
      // asked. The surfaces say so first, in their own words (overLimitError).
      payInvoice: (invoice, amountMsat) => {
        const msat = amountMsat || invoiceMsat(invoice);
        if (msat > MAX_PAY_SATS * 1000) return Promise.reject(overLimitError());
        return request('pay_invoice', amountMsat ? { invoice, amount: amountMsat } : { invoice });
      },
      // Spontaneous payment to a node pubkey, no invoice involved — what a Podcasting 2.0
      // boost is made of. An optional NIP-47 extension method, so a wallet may answer
      // NOT_IMPLEMENTED; callers check get_info's method list first rather than finding
      // out after they have shown someone a spend prompt.
      //
      // params: { amount (msat), pubkey, preimage?, tlv_records?: [{ type, value }] }
      // The tlv value is HEX, not the text it encodes. Same rejection contract as
      // pay_invoice above: only err.walletDenied proves the money stayed put.
      payKeysend: (params) => {
        if (Number(params && params.amount) > MAX_PAY_SATS * 1000) return Promise.reject(overLimitError());
        return request('pay_keysend', params);
      },
      makeInvoice: (amountMsat, description) =>
        request('make_invoice', { amount: amountMsat, description: description || '' }),
      listTransactions: (params) => request('list_transactions', params || { limit: 20, unpaid: false }),
      // Short timeout: a lookup is a status poll, and one that hangs for the full 30s
      // would stall the watcher that's meant to be checking on a payment in flight.
      // Failing fast just means the next poll asks again.
      lookupInvoice: (params, timeoutMs) => request('lookup_invoice', params, timeoutMs || LOOKUP_TIMEOUT),
      subscribeNotifications,
      // Tears down only THIS client's pool. Safe to call on a validation probe
      // without affecting the live wallet client on the same relay.
      close: () => {
        closed = true;
        try { if (_pool) _pool.close([relay]); } catch (_) {}
        _pool = null;
      },
    };
  }

  // A wallet that answers by waking a phone with a push. Every request it receives, a plain
  // balance read included, raises a visible alert on the device ("Processing wallet request"),
  // so a client that polls it fills the lock screen. The relay path and the Lightning address
  // are what a Blitz connection string carries; its wallet pubkey is left out because nothing
  // says it is shared between accounts. A false positive only means Sidecar polls less.
  function wakesByPush(connectionString) {
    try {
      const q = new URLSearchParams(String(connectionString || '').split('#')[0].split('?')[1] || '');
      for (const relay of q.getAll('relay')) {
        const u = new URL(relay);
        if (u.hostname === 'relay.getalbypro.com' && /^\/blitz(\/|$)/.test(u.pathname)) return true;
      }
      return (q.get('lud16') || '').toLowerCase().endsWith('@blitzwalletapp.com');
    } catch (_) { return false; }
  }

  root.SidecarNWC = { makeClient, setControlRelays, probeRelay, wakesByPush, MAX_PAY_SATS, invoiceMsat };
})(typeof self !== 'undefined' ? self : this);
