// Sidecar page providers — runs in the PAGE context and defines window.nostr
// (NIP-07) and window.webln (Lightning, backed by Sidecar's NWC wallet).
//
// This is the inversion of the old injected.js: instead of reading an existing
// window.nostr / window.webln, Sidecar now *is* the provider. Each method posts a
// request to the content script (which forwards it to the service worker) and
// resolves when the matching response comes back.

(function () {
  'use strict';

  // Force shadow roots open so the "Pay with Sidecar" detector (content script)
  // can find invoices inside web-component modals like Bitcoin Connect /
  // WalletConnect, which otherwise use a closed shadow root that's invisible to
  // scripts. Scoped to ONLY those payment-modal tag prefixes — a global override
  // broke clients' own web components (and NIP-07 login). Runs at document_start,
  // before the page's components attach their shadow roots.
  try {
    const _attachShadow = Element.prototype.attachShadow;
    const PIERCE = /^(bc-|bci-|wcm-|w3m-)/;
    Element.prototype.attachShadow = function (init) {
      const tag = (this.tagName || '').toLowerCase();
      if (PIERCE.test(tag)) return _attachShadow.call(this, Object.assign({}, init, { mode: 'open' }));
      return _attachShadow.call(this, init);
    };
  } catch (_) {}

  // Notice an invoice the page copies to the clipboard.
  //
  // A zap modal that shows only a QR and a "Copy invoice" button puts the
  // invoice nowhere the DOM scanner can reach — it exists as path geometry
  // inside the QR and as a closure variable, never as text. Copying it is also
  // the plainest statement of intent available: a QR merely appearing is
  // passive, whereas pressing Copy means "I want to pay this".
  //
  // This wraps the WRITE, and Sidecar never reads the clipboard. Reading would
  // need a permission Sidecar deliberately does not hold, and would mean seeing
  // everything the user copies anywhere, on any page. Wrapping the write means
  // only ever seeing what the page itself puts there, at the moment it does,
  // and nothing that is not a BOLT11 is forwarded.
  //
  // navigator.clipboard.write(ClipboardItem[]) is deliberately left alone.
  // Pulling text out of a ClipboardItem means consuming a blob the page may
  // still need, and breaking somebody's copy button to gain a convenience is
  // the wrong trade. Copy buttons overwhelmingly use writeText.
  try {
    const clip = navigator.clipboard;
    const COPIED_INVOICE_RE = /ln(?:bc|tb)[0-9][a-z0-9]{40,}/i;
    if (clip && typeof clip.writeText === 'function') {
      const original = clip.writeText;
      Object.defineProperty(clip, 'writeText', {
        configurable: true,
        writable: true,
        value: function writeText(text) {
          // Observe, then hand over untouched. Anything thrown while looking is
          // swallowed: a copy button must keep working whether or not Sidecar
          // understands what is on it.
          try {
            const m = COPIED_INVOICE_RE.exec(String(text == null ? '' : text));
            if (m) {
              window.postMessage(
                { ext: 'sidecar', kind: 'copied-invoice', invoice: m[0].toLowerCase() },
                '*'
              );
            }
          } catch (_) {}
          return original.apply(clip, arguments);
        },
      });
    }
  } catch (_) {}

  let idCounter = 0;
  const pending = new Map();

  function call(scope, method, params) {
    return new Promise((resolve, reject) => {
      const id = scope[0] + ++idCounter;
      pending.set(id, { resolve, reject });
      window.postMessage({ ext: 'sidecar', scope, kind: 'request', id, method, params }, '*');
    });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.ext !== 'sidecar' || d.kind !== 'response') return;
    if (d.scope !== 'nostr' && d.scope !== 'webln') return;
    const p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id);
    const r = d.response;
    if (r && r.ok) p.resolve(r.result);
    else p.reject(new Error((r && r.error) || 'Sidecar request failed'));
  });

  // ---- Bitcoin Connect settlement bridge ----
  // A zap paid from Sidecar's card settles with the page none the wiser: the invoice
  // was read out of the DOM and paid over NWC, so Bitcoin Connect — which only hears
  // about payments its own connectors make — leaves the modal spinning on an invoice
  // that is already settled. Its own launchPaymentModal listens for 'bc:onpaid' on
  // window, and its setPaid() does exactly the two things below, so replaying them
  // resolves the client's pending promise and closes the modal.
  //
  // These are internals, not published API. If they change this quietly stops working
  // and the modal spins as it does today — the failure mode is the status quo, never
  // something worse. Nothing here is a capability the page lacks: any script on the
  // page can dispatch this event itself.
  window.addEventListener('message', function (event) {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.ext !== 'sidecar' || d.kind !== 'settled') return;
    try {
      // No modal, no work — this is a no-op on pages that don't use Bitcoin Connect.
      const el = document.querySelector('bc-payment');
      if (!el) return;
      // Only ever claim the invoice the modal is actually showing, and require the
      // match — an unverifiable modal is left alone rather than told a payment
      // settled. Accepting a missing `invoice` attribute as "close enough" would let
      // a modal for one invoice be resolved by a payment for another, and a false
      // "paid" is the one direction a payment UI must not fail in. If a future
      // Bitcoin Connect stops putting the bolt11 here, this stops firing and the
      // modal spins as it does today.
      const shown = (el.getAttribute('invoice') || '').toLowerCase();
      if (!shown || shown !== String(d.invoice || '').toLowerCase()) return;
      el.setAttribute('paid', 'paid'); // drives Bitcoin Connect's own success state
      el.dispatchEvent(
        new CustomEvent('bc:onpaid', {
          bubbles: true,
          composed: true,
          detail: { preimage: String(d.preimage || '') },
        })
      );
    } catch (_) {}
  });

  // ---- window.nostr (NIP-07) ----
  const nostr = {
    getPublicKey: () => call('nostr', 'getPublicKey'),
    signEvent: (event) => call('nostr', 'signEvent', { event }),
    getRelays: () => call('nostr', 'getRelays'),
    nip04: {
      encrypt: (pubkey, plaintext) => call('nostr', 'nip04.encrypt', { pubkey, plaintext }),
      decrypt: (pubkey, ciphertext) => call('nostr', 'nip04.decrypt', { pubkey, ciphertext }),
    },
    nip44: {
      encrypt: (pubkey, plaintext) => call('nostr', 'nip44.encrypt', { pubkey, plaintext }),
      decrypt: (pubkey, ciphertext) => call('nostr', 'nip44.decrypt', { pubkey, ciphertext }),
    },
  };

  // Which signer this is, so a site can name it at sign-in. The marker on window.webln
  // cannot stand in for this one: another wallet may hold that slot while Sidecar signs.
  // Non-enumerable, like that one.
  try { Object.defineProperty(nostr, 'isSidecar', { value: true, enumerable: false }); } catch (_) {}

  // Define window.nostr as an ordinary property: writable and configurable, as most
  // NIP-07 extensions leave it. Login libraries put a wrapper in front of the extension
  // by assigning their own window.nostr and keeping ours behind it, and they do it in
  // strict-mode code, where assigning to a read-only property throws and takes the
  // library's setup down with it. Locking it protected nothing: this script runs in the
  // page's own world, so the page could always shadow or replace whatever it found.
  try {
    Object.defineProperty(window, 'nostr', { value: nostr, configurable: true, writable: true, enumerable: true });
  } catch (e) {
    try { window.nostr = nostr; } catch (_) {}
  }

  // ---- window.webln (Lightning) ----
  // The provider object is built once either way: when nothing else holds the slot it
  // installs straight away (the common case), and when another WebLN extension got
  // there first it stands by for the person's own answer — see the takeover branch.
  let enabled = false;
  const ensure = () => (enabled ? Promise.resolve() : webln.enable());

  // WebLN makeInvoice accepts a number, a string, or an options object.
  function normInvoice(args) {
    if (args == null) return {};
    if (typeof args === 'number' || typeof args === 'string') return { amount: args };
    return { amount: args.amount != null ? args.amount : args.defaultAmount, memo: args.defaultMemo || args.memo };
  }

  // Minimal event emitter — clients commonly call webln.on(...) right after
  // enabling (e.g. for "accountChanged"). A missing on/off would throw a
  // TypeError and crash the page, so we provide a real (if quiet) emitter.
  const listeners = {};
  const webln = {
    enable: async () => {
      const r = await call('webln', 'enable');
      enabled = !!(r && r.enabled !== false);
      return r || { enabled };
    },
    isEnabled: async () => {
      if (enabled) return true;
      try {
        const r = await call('webln', 'isEnabled');
        enabled = !!(r && r.enabled);
      } catch (_) {}
      return enabled;
    },
    getInfo: () => ensure().then(() => call('webln', 'getInfo')),
    getBalance: () => ensure().then(() => call('webln', 'getBalance')),
    makeInvoice: (args) => ensure().then(() => call('webln', 'makeInvoice', normInvoice(args))),
    sendPayment: (paymentRequest) => ensure().then(() => call('webln', 'sendPayment', { paymentRequest })),
    // Spontaneous payment to a node pubkey — how Podcasting 2.0 boosts move, since a
    // value split names nodes and carries its boostagram in a TLV record rather than
    // issuing an invoice. Args are handed over as the page wrote them; the service
    // worker validates before anything is spent, because this half runs in the page and
    // is not a trust boundary.
    keysend: (args) => ensure().then(() => call('webln', 'keysend', args)),
    signMessage: () => Promise.reject(new Error('signMessage is not supported by Sidecar')),
    verifyMessage: () => Promise.reject(new Error('verifyMessage is not supported by Sidecar')),
    // Raw NIP-47-style passthrough some clients probe for; unsupported for now.
    request: () => Promise.reject(new Error('webln.request is not supported by Sidecar')),
    // Event subscription (no-op sink so callers never hit an undefined method).
    on: (name, cb) => {
      (listeners[name] || (listeners[name] = [])).push(cb);
      return webln;
    },
    off: (name, cb) => {
      if (listeners[name]) listeners[name] = listeners[name].filter((f) => f !== cb);
      return webln;
    },
    emit: (name, data) => {
      (listeners[name] || []).forEach((f) => {
        try { f(data); } catch (_) {}
      });
      return webln;
    },
  };

  // Which provider answered — what settings and support read when a page asks who is
  // holding Lightning (the identification #501 asks for). Non-enumerable so capability
  // probes that walk the method table see no difference.
  try { Object.defineProperty(webln, 'isSidecar', { value: true, enumerable: false }); } catch (_) {}

  // Install on the window and announce. One step removed from the branches so the
  // takeover path runs the exact same install the empty-slot path does.
  function installWebln() {
    // Writable for the same reason as window.nostr: wallet libraries wrap window.webln
    // the same way, by assigning over it.
    try {
      Object.defineProperty(window, 'webln', { value: webln, configurable: true, writable: true, enumerable: true });
    } catch (e) {
      try { window.webln = webln; } catch (_) {}
    }
    // Discovery handshake: webln.requestProvider() resolves immediately if
    // window.webln already exists, otherwise it waits for this event. We inject
    // asynchronously, so an app that called requestProvider() before we arrived
    // only learns about us via webln:ready.
    try {
      window.dispatchEvent(new Event('webln:ready'));
    } catch (e) {}
  }

  if (!window.webln) {
    // Only define it if no other WebLN provider is already present, so Sidecar
    // doesn't fight Alby or a wallet the user prefers on this page.
    installWebln();
  } else {
    // Another WebLN extension got here first (#501). Sidecar does not fight it: the
    // provider on the slot may be the wallet the person chose on this page. What the
    // person can do is opt in — "Use Sidecar for Lightning payments", off by default —
    // and content.js relays that choice here as a config message. chrome.storage is
    // not reachable from the page world, so the answer always arrives a message turn
    // after document_start; first paint never changes on its own.
    //
    // ON, and the slot is configurable: Sidecar takes it. The displaced provider
    // stays reachable as `otherProvider` on Sidecar's object — a page that wants the
    // other wallet can still reach it — and webln:ready is re-dispatched, the
    // spec's re-discovery signal, so clients that resolve late or re-resolve on the
    // event find Sidecar. A page that already grabbed the other provider by
    // reference keeps it, which is the safe direction: money keeps going where the
    // page asked, and any payment Sidecar IS asked about names Sidecar on its own
    // approval prompt.
    //
    // OFF: nothing changes — today's behavior. Toggling off mid-page hands the slot
    // back to the provider Sidecar displaced.
    //
    // A provider that locked the slot (a non-configurable defineProperty) cannot be
    // taken; the redefine throws, and Sidecar stays out. Measured in the #501
    // two-extension test: a plain assignment is always configurable, a locked one
    // never, and the throw is the only signal needed here.
    const other = window.webln;
    let holding = false;   // Sidecar took the slot and has not handed it back
    let lastSeen = null;   // the last setting relayed, so a repeat is a no-op
    let announced = false; // the content script has been told another wallet holds the slot
    window.addEventListener('message', function (event) {
      if (event.source !== window) return;
      const d = event.data;
      if (!d || d.ext !== 'sidecar' || d.kind !== 'config') return;
      const want = d.weblnTakeover === true;
      // The first config message proves the content script is listening (it is the
      // one that sent it), so this is the first moment a notice cannot be lost. It
      // says only that another wallet holds the slot; the panel decides whether that
      // is worth a word to the person, and only the panel can switch anything on.
      if (!announced && !want && !holding) {
        announced = true;
        try { window.postMessage({ ext: 'sidecar', kind: 'webln-other-present' }, '*'); } catch (_) {}
      }
      if (want === lastSeen) return;
      lastSeen = want;
      if (want) {
        let took = false;
        try {
          Object.defineProperty(window, 'webln', { value: webln, configurable: true, writable: true, enumerable: true });
          took = true;
        } catch (_) {}
        if (!took) return; // locked slot — Sidecar stays out, no event, no change
        webln.otherProvider = other;
        holding = true;
      } else if (holding) {
        try {
          Object.defineProperty(window, 'webln', { value: other, configurable: true, writable: true, enumerable: true });
        } catch (_) { return; }
        holding = false;
      } else {
        // OFF with Sidecar never having taken the slot: no change worth announcing.
        return;
      }
      // The answer changed: re-dispatch so the new provider is discoverable. Pages
      // already holding a reference keep using it until they re-resolve.
      try {
        window.dispatchEvent(new Event('webln:ready'));
      } catch (e) {}
    });
  }
  // ---- Reply with Sidecar: passive Nostr event observer + v3.1 thread-intent resolver ----
  //
  // Clients draw notes and thread replies in wildly different ways: some carry data-event
  // attributes (Primal, Iris, noStrudel, Ditto, Nostr Vault, NoorNote), some use raw 64-hex
  // routes (Nostr Protocol Forum, Divine), and Svelte/React feeds & comment threads (Coracle,
  // Zap Cooking comments, Jumble feed cards) often render zero attributes and zero permalinks.
  //
  // Tapping read-only copies of the signed Nostr events the page ALREADY receives over
  // WebSocket, Worker/MessagePort, or JSON fetch lets us resolve the exact clicked note or
  // thread reply locally with zero new permissions and zero per-client CSS selectors. Nothing
  // is exposed to page scripts, and the Sidecar panel always verifies the event's BIP-340
  // Schnorr signature before opening a reply composer.
  (function initReplyObserver() {
    if (typeof Map !== "function" || typeof Set !== "function") return;
    const MAX_EVENTS = 1000;
    const MAX_REPOSTS = 300;
    const MAX_PROFILES = 500;
    const NOT_POSTS = new Set([0, 3, 4, 5, 6, 7, 16, 1059, 9734, 9735, 13194, 30015, 30030, 30063, 30078, 31890, 31989, 31990, 39089, 39092]);
    const HEX64_RE = /^[0-9a-f]{64}$/i;
    const HEX128_RE = /^[0-9a-f]{128}$/i;

    function isReplyableShape(ev) {
      if (!ev || typeof ev !== "object") return false;
      const k = ev.kind;
      if (typeof k !== "number" || NOT_POSTS.has(k)) return false;
      if ((k >= 10000 && k < 30000) || (k >= 30000 && k <= 30009)) return false;
      if (typeof ev.id !== "string" || !HEX64_RE.test(ev.id)) return false;
      if (typeof ev.pubkey !== "string" || !HEX64_RE.test(ev.pubkey)) return false;
      if (typeof ev.sig !== "string" || !HEX128_RE.test(ev.sig)) return false;
      if (typeof ev.content !== "string" || !Array.isArray(ev.tags)) return false;
      return true;
    }

    const eventsById = new Map();
    const repostInnerById = new Map();
    const profilesByPk = new Map();
    let seenAnnounced = false;
    let lastCtxTarget = null;
    let lastCtxAt = 0;

    function announceSeen() {
      if (seenAnnounced) return;
      seenAnnounced = true;
      try { window.postMessage({ ext: "sidecar", kind: "nostr-events-seen" }, "*"); } catch (_) {}
    }

    function cleanProse(s) {
      return String(s || "")
        .replace(/nostr:(?:note|nevent|naddr|npub|nprofile)1[02-9ac-hj-np-z]+/gi, " ")
        .replace(/https?:\/\/\S+/gi, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
    }

    function extractUrlKeys(u) {
      const out = [];
      u = String(u || "").trim().replace(/[.,;!?)\]]+$/, "").toLowerCase();
      if (!u.startsWith("http")) return out;
      out.push(u);
      const hash = u.match(/[0-9a-f]{16,64}/i);
      if (hash) out.push(hash[0].toLowerCase());
      const file = u.split("/").pop().split("?")[0];
      if (file && file.length >= 8) out.push(file);
      return out;
    }

    function extractMediaKeys(s) {
      const out = [];
      const text = String(s || "");
      const re = /https?:\/\/[^\s"'<>]+/gi;
      let m;
      while ((m = re.exec(text))) {
        const u = m[0].replace(/[.,;!?)\]]+$/, "");
        if (/\.(?:png|jpe?g|gif|webp|avif|mp4|webm|mov)(?:\?|$)/i.test(u) || /blossom|nostr\.build|cdn\.|image|void\.cat/i.test(u)) {
          const ks = extractUrlKeys(u);
          for (let i = 0; i < ks.length; i++) out.push(ks[i]);
        }
      }
      return Array.from(new Set(out));
    }

    function getTag(ev, name) {
      if (!Array.isArray(ev.tags)) return "";
      for (let i = 0; i < ev.tags.length; i++) {
        const t = ev.tags[i];
        if (Array.isArray(t) && t[0] === name && t[1]) return String(t[1]);
      }
      return "";
    }

    function recordEvent(ev) {
      if (!ev || typeof ev !== "object" || typeof ev.kind !== "number" || typeof ev.id !== "string") return;
      if (ev.kind === 0 && typeof ev.pubkey === "string" && HEX64_RE.test(ev.pubkey) && typeof ev.content === "string") {
        try {
          const p = JSON.parse(ev.content);
          const rawNames = [p.display_name, p.displayName, p.name, p.nip05 && String(p.nip05).split("@")[0]];
          const names = [];
          for (let i = 0; i < rawNames.length; i++) {
            if (typeof rawNames[i] === "string" && rawNames[i].trim().length >= 2) names.push(rawNames[i].trim().toLowerCase());
          }
          const avatars = p.picture ? extractUrlKeys(p.picture) : [];
          if (names.length || avatars.length) {
            if (profilesByPk.size >= MAX_PROFILES) profilesByPk.delete(profilesByPk.keys().next().value);
            profilesByPk.set(ev.pubkey.toLowerCase(), { names: Array.from(new Set(names)), avatars: Array.from(new Set(avatars)) });
          }
        } catch (_) {}
        return;
      }
      if ((ev.kind === 6 || ev.kind === 16) && typeof ev.content === "string" && ev.content.trim().startsWith("{")) {
        try {
          const inner = JSON.parse(ev.content);
          if (isReplyableShape(inner)) {
            if (repostInnerById.size >= MAX_REPOSTS) repostInnerById.delete(repostInnerById.keys().next().value);
            repostInnerById.set(ev.id.toLowerCase(), inner);
            recordEvent(inner);
          }
        } catch (_) {}
        return;
      }
      if (!isReplyableShape(ev)) return;
      const id = ev.id.toLowerCase();
      if (eventsById.has(id)) return;
      if (eventsById.size >= MAX_EVENTS) eventsById.delete(eventsById.keys().next().value);
      eventsById.set(id, {
        ev,
        prose: cleanProse(ev.content),
        title: cleanProse(getTag(ev, "title")),
        media: extractMediaKeys(ev.content),
      });
      announceSeen();
    }

    function scanPayload(obj, depth) {
      if (!obj || depth > 5) return;
      if (typeof obj === "string") {
        if (obj.length < 40 || obj.length > 500000) return;
        const c = obj.charCodeAt(0);
        if (c !== 91 && c !== 123) return; // "[" or "{"
        const firstSig = obj.indexOf("\"sig\"");
        if (firstSig === -1 && obj.indexOf("\"EVENT\"") === -1) return;
        // Skip JSON.parse on single huge non-article events (e.g. 150-450KB kind:3 follow lists),
        // while keeping long-form articles (kind:30023/30024) and multi-event REST arrays.
        if (obj.length > 120000 && !/"kind"\s*:\s*3002[34]\b/.test(obj)) {
          if (firstSig === -1 || obj.indexOf("\"sig\"", firstSig + 6) === -1) return;
        }
        try { scanPayload(JSON.parse(obj), depth + 1); } catch (_) {}
        return;
      }
      if (typeof ArrayBuffer === "function" && (obj instanceof ArrayBuffer || ArrayBuffer.isView(obj))) return;
      if (Array.isArray(obj)) {
        if (obj[0] === "EVENT" && obj.length >= 3 && obj[2] && typeof obj[2] === "object") {
          recordEvent(obj[2]);
          return;
        }
        if (obj.length <= 100) {
          for (let i = 0; i < obj.length; i++) scanPayload(obj[i], depth + 1);
        }
        return;
      }
      if (typeof obj === "object") {
        if (typeof obj.id === "string" && typeof obj.pubkey === "string" && typeof obj.kind === "number" && typeof obj.sig === "string") {
          recordEvent(obj);
          return;
        }
        const keys = ["event", "events", "data", "result", "item", "items", "video", "note"];
        for (let i = 0; i < keys.length; i++) {
          if (obj[keys[i]]) scanPayload(obj[keys[i]], depth + 1);
        }
      }
    }

    // 1. WebSocket passive observer
    try {
      if (typeof window.WebSocket === "function" && typeof Proxy === "function") {
        const OrigWS = window.WebSocket;
        window.WebSocket = new Proxy(OrigWS, {
          construct(Target, args, newTarget) {
            const ws = Reflect.construct(Target, args, newTarget);
            try {
              ws.addEventListener("message", (e) => {
                if (e && typeof e.data === "string") scanPayload(e.data, 0);
              });
            } catch (_) {}
            return ws;
          },
        });
      }
    } catch (_) {}

    // 2. Worker & MessagePort passive observer (Iris, NoorNote)
    const onPortMsg = (e) => {
      const d = e && e.data;
      if (d != null && (typeof d === "object" || typeof d === "string")) scanPayload(d, 0);
    };
    try {
      if (typeof window.Worker === "function" && typeof Proxy === "function") {
        const OrigW = window.Worker;
        window.Worker = new Proxy(OrigW, {
          construct(Target, args, newTarget) {
            const w = Reflect.construct(Target, args, newTarget);
            try { w.addEventListener("message", onPortMsg); } catch (_) {}
            return w;
          },
        });
      }
    } catch (_) {}

    try {
      if (typeof MessagePort !== "undefined" && MessagePort.prototype) {
        const HOOKED = Symbol("scPort");
        const origAdd = MessagePort.prototype.addEventListener;
        if (typeof origAdd === "function") {
          MessagePort.prototype.addEventListener = function (type, fn, opts) {
            if (type === "message" && !this[HOOKED]) {
              this[HOOKED] = true;
              try { origAdd.call(this, "message", onPortMsg); } catch (_) {}
            }
            return origAdd.call(this, type, fn, opts);
          };
        }
        const desc = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage");
        if (desc && desc.set && desc.configurable) {
          Object.defineProperty(MessagePort.prototype, "onmessage", {
            set(fn) {
              if (!this[HOOKED] && typeof origAdd === "function") {
                this[HOOKED] = true;
                try { origAdd.call(this, "message", onPortMsg); } catch (_) {}
              }
              return desc.set.call(this, fn);
            },
            get() { return desc.get ? desc.get.call(this) : undefined; },
            configurable: true,
          });
        }
      }
    } catch (_) {}

    // 3. fetch() JSON passive observer (REST/API-backed Nostr clients like Divine)
    const MAX_FETCH_BYTES = 400000;
    function readCappedText(clone) {
      if (clone.body && typeof clone.body.getReader === "function" && typeof TextDecoder === "function") {
        const reader = clone.body.getReader();
        const dec = new TextDecoder();
        let total = 0;
        let out = "";
        function step() {
          return reader.read().then((r) => {
            if (!r || r.done) {
              out += dec.decode();
              return out;
            }
            const v = r.value;
            const n = v ? v.byteLength : 0;
            total += n;
            if (total > MAX_FETCH_BYTES) {
              try { reader.cancel().catch(() => {}); } catch (_) {}
              return null;
            }
            if (n) out += dec.decode(v, { stream: true });
            return step();
          });
        }
        return step();
      }
      return clone.text().then((txt) => (txt && txt.length <= MAX_FETCH_BYTES ? txt : null));
    }
    try {
      if (typeof window.fetch === "function") {
        const origFetch = window.fetch;
        window.fetch = function () {
          return origFetch.apply(this, arguments).then((res) => {
            try {
              if (!res || !res.ok || res.type === "opaque" || typeof res.clone !== "function") return res;
              const ct = (res.headers && res.headers.get("content-type")) || "";
              if (ct.indexOf("json") === -1) return res;
              const clRaw = res.headers && res.headers.get("content-length");
              if (clRaw !== null && clRaw !== "") {
                const cl = Number(clRaw);
                if (isFinite(cl) && (cl <= 0 || cl > MAX_FETCH_BYTES)) return res;
              }
              readCappedText(res.clone()).then((txt) => {
                if (txt && txt.indexOf("\"pubkey\"") !== -1 && txt.indexOf("\"sig\"") !== -1) {
                  scanPayload(txt, 0);
                }
              }).catch(() => {});
            } catch (_) {}
            return res;
          });
        };
      }
    } catch (_) {}

    // Capture right-click target in the capture phase before any client stops propagation.
    try {
      if (typeof document !== "undefined" && document.addEventListener) {
        document.addEventListener("contextmenu", (e) => {
          lastCtxTarget = e && e.target ? e.target : null;
          lastCtxAt = Date.now();
        }, true);
      }
    } catch (_) {}

    // ---- v3.1 Thread-Intent Universal Resolver ----
    const BECH32_RE = /(?:^|[^a-z])((?:note|nevent|naddr)1[023456789acdefghjklmnpqrstuvwxyz]{16,})/i;
    const HEX_ROUTE_RE = /\/(?:e|note|notes|event|thread|post|video|v|status|comment)\/([0-9a-f]{64})(?:[/?#]|$)/i;
    const HEX_QUERY_RE = /[?&](?:id|note|event|e|thread|post)=([0-9a-f]{64})(?:[&#]|$)/i;
    const ATTR_BECH32 = ["data-event-bech32", "data-naddr-ref", "data-nevent", "data-note-bech32"];
    const ATTR_HEX = ["data-event-id", "data-event", "data-note-id", "data-presented-note-id", "data-highlight-id", "data-scroll-key", "data-fresh-row", "data-id"];
    const ATTR_EMBED_HEX = ["data-row-key"];
    const ID_PREFIX_RE = /^(?:post|note|event|chat|slider|comment|reply|item)-([0-9a-f]{64})$/i;
    const CHROME_TAGS = new Set(["HEADER", "NAV", "FOOTER", "ASIDE", "MAIN", "BODY", "HTML"]);
    const CHROME_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "menubar", "toolbar"]);

    function isChrome(el) {
      if (!el || el.nodeType !== 1) return true;
      if (CHROME_TAGS.has(el.tagName)) return true;
      const role = ((el.getAttribute && el.getAttribute("role")) || "").toLowerCase();
      return CHROME_ROLES.has(role);
    }

    function escapeRe(s) {
      return s.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    }

    function extractLinkRefFromHref(href) {
      if (!href) return null;
      const bm = String(href).match(BECH32_RE);
      if (bm) return { ref: bm[1].toLowerCase(), kind: "bech32" };
      const hm = String(href).match(HEX_ROUTE_RE) || String(href).match(HEX_QUERY_RE);
      if (hm) return { hex: hm[1].toLowerCase(), kind: "hex" };
      return null;
    }

    const BECH32_ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
    const BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
    function decodeNostrEventId(bech) {
      const s = String(bech || "").toLowerCase();
      const sep = s.lastIndexOf("1");
      if (sep < 4 || sep + 7 > s.length) return null;
      const hrp = s.slice(0, sep);
      if (hrp !== "note" && hrp !== "nevent") return null;
      let chk = 1;
      const step = (v) => {
        const b = chk >>> 25;
        chk = ((chk & 0x1ffffff) << 5) ^ v;
        for (let j = 0; j < 5; j++) if ((b >>> j) & 1) chk ^= BECH32_GEN[j];
      };
      for (let i = 0; i < hrp.length; i++) step(hrp.charCodeAt(i) >>> 5);
      step(0);
      for (let i = 0; i < hrp.length; i++) step(hrp.charCodeAt(i) & 31);
      const dataLen = s.length - sep - 1;
      const bytes = [];
      let acc = 0, bits = 0;
      for (let i = 0; i < dataLen; i++) {
        const v = BECH32_ALPHABET.indexOf(s[sep + 1 + i]);
        if (v === -1) return null;
        step(v);
        if (i < dataLen - 6) {
          acc = (acc << 5) | v;
          bits += 5;
          while (bits >= 8) {
            bits -= 8;
            bytes.push((acc >>> bits) & 255);
          }
        }
      }
      if (chk !== 1 || bits >= 5 || ((acc << (8 - bits)) & 255) !== 0) return null;
      const hexAt = (off) => {
        let out = "";
        for (let i = 0; i < 32; i++) out += bytes[off + i].toString(16).padStart(2, "0");
        return out;
      };
      if (hrp === "note") return bytes.length === 32 ? hexAt(0) : null;
      let i = 0;
      while (i + 2 <= bytes.length) {
        const t = bytes[i], l = bytes[i + 1];
        i += 2;
        if (i + l > bytes.length) return null;
        if (t === 0 && l === 32) return hexAt(i);
        i += l;
      }
      return null;
    }

    function resolveHexWithCache(hex, layer) {
      hex = String(hex || "").toLowerCase();
      if (repostInnerById.has(hex)) {
        const inner = repostInnerById.get(hex);
        return { layer: layer + "+repost-unwrap", id: inner.id.toLowerCase(), event: inner };
      }
      const rec = eventsById.get(hex);
      return { layer, id: hex, event: rec ? rec.ev : null };
    }

    function resolveBech32WithCache(ref, layer) {
      ref = String(ref || "").toLowerCase();
      const hex = decodeNostrEventId(ref);
      if (hex) {
        if (repostInnerById.has(hex)) {
          const inner = repostInnerById.get(hex);
          return { layer: layer + "+repost-unwrap", id: inner.id.toLowerCase(), event: inner };
        }
        const rec = eventsById.get(hex);
        if (rec) return { layer, id: hex, ref, event: rec.ev };
      }
      return { layer, ref, event: null };
    }

    function checkExplicitAttr(el) {
      if (!el || !el.getAttribute) return null;
      for (let i = 0; i < ATTR_BECH32.length; i++) {
        const v = el.getAttribute(ATTR_BECH32[i]);
        const m = v && v.match(BECH32_RE);
        if (m) return resolveBech32WithCache(m[1], "L1-attr-bech32:" + ATTR_BECH32[i]);
      }
      for (let i = 0; i < ATTR_HEX.length; i++) {
        const v = el.getAttribute(ATTR_HEX[i]);
        if (v && HEX64_RE.test(v.trim())) return resolveHexWithCache(v.trim(), "L1-attr-hex:" + ATTR_HEX[i]);
      }
      for (let i = 0; i < ATTR_EMBED_HEX.length; i++) {
        const v = el.getAttribute(ATTR_EMBED_HEX[i]);
        const m = v && v.match(/([0-9a-f]{64})/i);
        if (m) return resolveHexWithCache(m[1], "L1-attr-embed-hex:" + ATTR_EMBED_HEX[i]);
      }
      if (el.id && typeof el.id === "string") {
        const m = el.id.match(ID_PREFIX_RE);
        if (m) return resolveHexWithCache(m[1], "L1-dom-id");
      }
      return null;
    }

    function elementImgKeys(el) {
      const out = [];
      if (!el || !el.querySelectorAll) return out;
      const nodes = el.matches && el.matches("img, video, source") ? [el] : Array.from(el.querySelectorAll("img, video, source"));
      for (let i = 0; i < nodes.length; i++) {
        const s = (nodes[i].getAttribute && nodes[i].getAttribute("src")) || nodes[i].currentSrc || "";
        if (s) {
          const ks = extractUrlKeys(s);
          for (let j = 0; j < ks.length; j++) out.push(ks[j]);
        }
      }
      return Array.from(new Set(out));
    }

    function elementTimestamps(el) {
      const out = [];
      if (!el || !el.querySelectorAll) return out;
      const nodes = el.matches && el.matches("time") ? [el] : Array.from(el.querySelectorAll("time[datetime]"));
      for (let i = 0; i < nodes.length; i++) {
        const ms = Date.parse((nodes[i].getAttribute && nodes[i].getAttribute("datetime")) || "");
        if (isFinite(ms)) out.push(Math.floor(ms / 1000));
      }
      return out;
    }

    function wordCoverage(needle, haystack) {
      const ws = needle.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
      if (!ws.length) return needle.length >= 3 && haystack.indexOf(needle) !== -1 ? 1 : 0;
      let hits = 0;
      for (let i = 0; i < ws.length; i++) if (haystack.indexOf(ws[i]) !== -1) hits++;
      return hits / ws.length;
    }

    function isCardSubControl(el, tText) {
      if (!el) return false;
      if (el.matches && el.matches("time, svg, path, img, button, [role=\"button\"]")) {
        if (tText.length > 22 && /log ?in|sign ?in|browse|participate|guest|create account/i.test(tText)) return false;
        return true;
      }
      if (!tText || tText.length <= 16) {
        if (/^(\d+\s*(s|m|h|d|w|mo|y|min|hr|hrs|sec|day|days|ago|replies|reply|zaps|sats|likes)?|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+\d+|\d{1,2}:\d{2}|\d+[kKmM]?)$/i.test(tText)) {
          return true;
        }
      }
      return false;
    }

    function hasStandaloneShortProse(prose, cText, getLeafTexts, tText) {
      if (!prose || /^\d+$/.test(prose)) return false;
      if (tText === prose) return true;
      if (getLeafTexts().has(prose)) return true;
      if (prose.length >= 3) {
        const re = new RegExp("(?:^|\\s)" + escapeRe(prose) + "(?:$|\\s)", "i");
        return re.test(cText);
      }
      return false;
    }

    function shallowCardText(cur, target) {
      const parts = [];
      const kids = cur.children || [];
      for (let i = 0; i < kids.length; i++) {
        const ch = kids[i];
        const chText = ch.textContent || "";
        if (ch === target || (ch.contains && ch.contains(target))) {
          parts.push(chText);
          continue;
        }
        const isNestedCard = ch.children && ch.children.length >= 2 && ch.querySelector && ch.querySelector("button, time") && chText.trim().length >= 25;
        if (!isNestedCard) parts.push(chText);
      }
      return cleanProse(parts.join(" "));
    }

    function scoreEvent(rec, cText, cImgSet, cTimes, tText, tImgSet, tTimes, tEl, step, shallowText, getLeafTexts) {
      const ev = rec.ev, prose = rec.prose, title = rec.title, media = rec.media;
      const prof = profilesByPk.get(ev.pubkey.toLowerCase()) || { names: [], avatars: [] };
      const authorNameC = prof.names.some((n) => cText.indexOf(n) !== -1);
      const authorNameT = prof.names.some((n) => tText === n || (n.length >= 3 && tText.indexOf(n) !== -1));
      const avatarC = prof.avatars.some((k) => cImgSet.has(k));
      const avatarT = prof.avatars.some((k) => tImgSet.has(k));
      const timeHitC = cTimes.some((ts) => Math.abs(ts - ev.created_at) <= 65);
      const timeHitT = tTimes.some((ts) => Math.abs(ts - ev.created_at) <= 65);
      const mediaC = media.length > 0 && media.some((k) => cImgSet.has(k));
      const mediaT = media.length > 0 && media.some((k) => tImgSet.has(k));

      let score = 0, strong = false;
      const sigs = [];
      if (mediaC) { score += 60; strong = true; sigs.push("media"); }

      let titleHit = false;
      if (title && title.length >= 6 && cText.indexOf(title) !== -1) {
        titleHit = true; strong = true; score += 55; sigs.push("title");
      }

      let proseHit = false;
      if (prose && prose.length >= 16) {
        const open = prose.slice(0, Math.min(36, prose.length));
        if (cText.indexOf(open) !== -1) {
          const cov = wordCoverage(prose.slice(0, 140), cText);
          if (cov >= 0.55) {
            proseHit = true; strong = true; score += 70 + Math.round(cov * 25); sigs.push("opening");
            if (shallowText && shallowText.indexOf(open) !== -1) { score += 35; sigs.push("own"); }
          }
        }
      } else if (prose && prose.length >= 1) {
        if ((authorNameC || avatarC || timeHitC || mediaC) && hasStandaloneShortProse(prose, cText, getLeafTexts, tText)) {
          proseHit = true; score += 45; sigs.push("short");
          if (shallowText && shallowText.indexOf(prose) !== -1) score += 20;
        }
      }

      if (authorNameC) { score += 18; sigs.push("author"); }
      if (avatarC) { score += 28; sigs.push("avatar"); }
      if (timeHitC) { score += 32; sigs.push("time"); }
      if (!proseHit && !titleHit && !mediaC) return null;

      const tProseHit = tText.length >= 10 && prose && (prose.indexOf(tText.slice(0, 32)) !== -1 || tText.indexOf(prose.slice(0, Math.min(28, prose.length))) !== -1);
      if (tProseHit) score += 45;
      if (authorNameT) score += 45;
      if (avatarT) score += 50;
      if (timeHitT) score += 50;
      if (mediaT) score += 50;

      if (step >= 1) {
        const tRelatesText = tText.length >= 1 && (
          (prose && (prose.indexOf(tText.slice(0, 32)) !== -1 || tText.indexOf(prose.slice(0, Math.min(28, prose.length))) !== -1)) ||
          (title && (title.indexOf(tText.slice(0, 28)) !== -1 || tText.indexOf(title) !== -1))
        );
        const tRelates = tRelatesText || mediaT || authorNameT || avatarT || timeHitT || isCardSubControl(tEl, tText);
        if (!tRelates) return null;
      }

      return { rec, score, strong, sigs: sigs.join("+") };
    }

    function isOwnPermalinkCandidate(a, container) {
      if (!a || !a.getAttribute) return false;
      let p = a.parentElement;
      while (p && p !== container) {
        if (p.tagName === "BLOCKQUOTE" || p.tagName === "ARTICLE") return false;
        const cls = (typeof p.className === "string" ? p.className : ((p.getAttribute && p.getAttribute("class")) || "")).toLowerCase();
        if (/quote|repost-card|replying-to|reply-to-banner/.test(cls)) return false;
        p = p.parentElement;
      }
      const txt = (a.innerText || a.textContent || "").trim();
      if (/^replying to\b/i.test(txt) || /^nostr:/i.test(txt)) return false;
      const inP = a.closest ? a.closest("p") : null;
      if (inP && container.contains(inP) && ((inP.innerText || "").trim().length - txt.length) > 15) return false;
      return true;
    }

    // The posts React components hold around a spot, nearest first: up to six DOM steps,
    // ten fibers from each. "stuff" is how newer Jumble hands a note's action bar its event.
    const FIBER_PROP_KEYS = ["event", "note", "post", "item", "stuff"];
    function fiberEvents(target) {
      const out = [];
      const seen = new Set();
      let cur = target;
      for (let step = 0; step < 6 && cur && cur.nodeType === 1; step++, cur = cur.parentElement) {
        if (isChrome(cur)) break;
        const fKey = Object.keys(cur).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactProps$"));
        if (!fKey) continue;
        let fib = cur[fKey];
        for (let f = 0; f < 10 && fib; f++, fib = fib.return) {
          const props = fib.memoizedProps || fib;
          if (!props || typeof props !== "object") continue;
          for (let i = 0; i < FIBER_PROP_KEYS.length; i++) {
            const ev = props[FIBER_PROP_KEYS[i]];
            if (!ev || typeof ev !== "object" || typeof ev.id !== "string" || seen.has(ev)) continue;
            seen.add(ev);
            out.push(ev);
          }
        }
      }
      return out;
    }

    // A picture at least 120px wide in `el` that is none of `rec`'s own media. Avatars and
    // icons are smaller; a note's pictures are not.
    function showsForeignPicture(el, rec) {
      if (!el || !el.querySelectorAll) return false;
      const own = new Set(rec.media || []);
      const nodes = el.matches && el.matches("img, video") ? [el] : Array.from(el.querySelectorAll("img, video"));
      for (let i = 0; i < nodes.length; i++) {
        const r = nodes[i].getBoundingClientRect ? nodes[i].getBoundingClientRect() : null;
        if (!r || r.width < 120) continue;
        const ks = elementImgKeys(nodes[i]);
        if (ks.length && !ks.some((k) => own.has(k))) return true;
      }
      return false;
    }

    // Does `ev` quote or answer the post `id` (a q/e tag, or a nostr: reference in its text)?
    function referencesPost(ev, id) {
      if (!ev || !id) return false;
      if (Array.isArray(ev.tags) && ev.tags.some((t) => Array.isArray(t) && (t[0] === "q" || t[0] === "e") && String(t[1] || "").toLowerCase() === id)) return true;
      const content = String(ev.content || "");
      if (content.toLowerCase().indexOf(id) !== -1) return true;
      const re = /nostr:((?:nevent|note)1[023456789acdefghjklmnpqrstuvwxyz]+)/gi;
      let m;
      while ((m = re.exec(content))) { if (decodeNostrEventId(m[1].toLowerCase()) === id) return true; }
      return false;
    }

    // The post the page's own address names (/notes/<note|nevent|hex>), as hex, or "".
    function pagePostId() {
      try {
        const r = extractLinkRefFromHref(location.pathname + location.search);
        if (!r) return "";
        return r.kind === "hex" ? r.hex : (decodeNostrEventId(r.ref) || "");
      } catch (_) { return ""; }
    }

    function resolveAtElement(rawTarget, linkUrl) {
      const target = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : rawTarget;

      // L0: Direct enclosing <a href> (or explicit linkUrl from Chrome context menu)
      const directA = target && target.closest ? target.closest("a[href]") : null;
      const directRef = (directA && extractLinkRefFromHref(directA.getAttribute("href"))) || extractLinkRefFromHref(linkUrl);
      if (directRef) {
        if (directRef.kind === "bech32") return resolveBech32WithCache(directRef.ref, "L0-direct-link-bech32");
        return resolveHexWithCache(directRef.hex, "L0-direct-link-hex");
      }

      if (!target || target.nodeType !== 1) return null;
      const tText = cleanProse(target.innerText || target.textContent || "");
      const tImgSet = new Set(elementImgKeys(target));
      const tTimes = elementTimestamps(target);

      // Find nearest explicit L1 DOM attribute within 11 steps
      let nearestL1 = null, nearestL1Step = 99;
      let cur = target;
      for (let step = 0; step < 11 && cur && cur.nodeType === 1; step++, cur = cur.parentElement) {
        if (isChrome(cur)) break;
        const l1 = checkExplicitAttr(cur);
        if (l1) { nearestL1 = l1; nearestL1Step = step; break; }
      }

      // A single-note page (Jumble's /notes/<nevent>) draws its main note with no permalink
      // and no attribute, and a mention in its opening keeps its text from matching, so
      // most of it found nothing, and a reply below it, matched higher up, took its action
      // bar. When the nearest component holding a post holds the very post the address
      // names, the spot is that post's: two signals agree, and nothing is guessed. A reply
      // in the list has its own component, nearer, and keeps resolving to itself.
      const pageId = pagePostId();
      if (pageId && (!nearestL1 || nearestL1.id === pageId)) {
        const own = fiberEvents(target).find((ev) => isReplyableShape(ev));
        if (own && own.id.toLowerCase() === pageId) return { layer: "L4-react-fiber:page-post", id: pageId, event: own };
      }

      // L2: Observed-event match strictly tighter than nearestL1 (prevents parent-attribute shadowing!)
      let tightL2 = null;
      // Ids an ambiguous L2 level could not choose between. A note that quotes another
      // draws both notes' pictures and text inside one card, so every container above
      // the quote ties. Only L4 may settle such a tie, and only with one of these ids.
      let tiedIds = null;
      let tightL2At = null, tightL2Rec = null; // the container the L2 match was made on, and its note
      cur = target;
      const maxL2Step = nearestL1 ? Math.min(8, nearestL1Step) : 8;
      if (eventsById.size > 0) {
        for (let step = 0; step < maxL2Step && cur && cur.nodeType === 1; step++, cur = cur.parentElement) {
          if (isChrome(cur)) break;
          const cText = cleanProse(cur.innerText || cur.textContent || "");
          const cImgs = elementImgKeys(cur);
          if (!cText && !cImgs.length) continue;
          if (cText.length > 5000) break;
          const cImgSet = new Set(cImgs);
          const cTimes = elementTimestamps(cur);
          const sText = shallowCardText(cur, target);
          let leafTexts = null;
          const nodeCur = cur;
          const getLeafTexts = () => {
            if (leafTexts) return leafTexts;
            leafTexts = new Set();
            const nodes = nodeCur.querySelectorAll ? nodeCur.querySelectorAll("p, div, span") : [];
            for (let i = 0; i < nodes.length; i++) {
              if (nodes[i].children.length === 0) {
                const lt = cleanProse(nodes[i].textContent);
                if (lt) leafTexts.add(lt);
              }
            }
            return leafTexts;
          };
          const hits = [];
          eventsById.forEach((rec) => {
            const sc = scoreEvent(rec, cText, cImgSet, cTimes, tText, tImgSet, tTimes, target, step, sText, getLeafTexts);
            if (sc) hits.push(sc);
          });
          if (hits.length === 1) {
            const h = hits[0];
            if (!nearestL1 || h.rec.ev.id.toLowerCase() !== nearestL1.id) {
              const l1EvText = nearestL1 && nearestL1.event ? cleanProse(nearestL1.event.content) : "";
              const targetBelongsToL1 = l1EvText && tText.length >= 8 && (l1EvText.indexOf(tText.slice(0, 24)) !== -1 || tText.indexOf(l1EvText.slice(0, 24)) !== -1);
              if (!nearestL1 || (!targetBelongsToL1 && (h.strong || (h.sigs.indexOf("short") !== -1 && (h.sigs.indexOf("author") !== -1 || h.sigs.indexOf("avatar") !== -1 || h.sigs.indexOf("time") !== -1))))) {
                tightL2 = { layer: "L2-observed:" + h.sigs, id: h.rec.ev.id.toLowerCase(), event: h.rec.ev };
                tightL2At = cur; tightL2Rec = h.rec;
                break;
              }
            } else {
              break;
            }
          } else if (hits.length > 1) {
            hits.sort((a, b) => b.score - a.score);
            if (hits[0].score - hits[1].score >= 14) {
              const h = hits[0];
              if (!nearestL1 || h.rec.ev.id.toLowerCase() !== nearestL1.id) {
                tightL2 = { layer: "L2-observed:" + h.sigs, id: h.rec.ev.id.toLowerCase(), event: h.rec.ev };
                tightL2At = cur; tightL2Rec = h.rec;
                break;
              }
            }
            if (!nearestL1) { // ambiguous tie: no guessing here; L4 may settle it below
              tiedIds = new Set(hits.map((h) => h.rec.ev.id.toLowerCase()));
              break;
            }
          }
        }
      }

      if (tightL2) {
        // A page may draw a note from its own cache and fetch only the note it quotes, so
        // the quoted note is the only one observed and matches the whole card. When the
        // component that owns the spot holds a note quoting the match, the spot is that
        // note's, not the quote's.
        const owner = fiberEvents(target).find((ev) => isReplyableShape(ev));
        if (owner && owner.id.toLowerCase() !== tightL2.id && referencesPost(owner, tightL2.id)) {
          return { layer: "L4-react-fiber:quoting", id: owner.id.toLowerCase(), event: owner };
        }
        // A container that also shows a large picture the matched note does not have holds
        // more than that note (a quote inside the note quoting it, or a link preview): the
        // match is set aside and the later layers decide.
        if (!(tightL2At && tightL2Rec && showsForeignPicture(tightL2At, tightL2Rec))) return tightL2;
      }
      if (nearestL1) return nearestL1;

      // L3 (skipped after a tie: a quoting card holds the quoted note's link as well): Card-scoped unique OWN permalink <a href> (excludes inline mentions, quotes, Replying to)
      cur = target;
      for (let step = 0; !tiedIds && step < 7 && cur && cur.nodeType === 1; step++, cur = cur.parentElement) {
        if (isChrome(cur)) break;
        const anchors = cur.querySelectorAll ? Array.from(cur.querySelectorAll("a[href]")) : [];
        const refs = new Map();
        for (let i = 0; i < anchors.length; i++) {
          if (!isOwnPermalinkCandidate(anchors[i], cur)) continue;
          const r = extractLinkRefFromHref(anchors[i].getAttribute("href"));
          if (r) refs.set(r.ref || r.hex, r);
        }
        if (refs.size === 1) {
          const only = refs.values().next().value;
          return only.kind === "bech32"
            ? resolveBech32WithCache(only.ref, "L3-card-unique-link")
            : resolveHexWithCache(only.hex, "L3-card-unique-hex");
        }
        if (refs.size > 1) break;
      }

      // L4: React components (gated on target relation)
      const held = fiberEvents(target);
      // After an L2 tie the nearest component owning one of the tied notes is the one
      // drawn where the click landed; any other note is never taken.
      if (tiedIds) {
        const own = held.find((ev) => isReplyableShape(ev) && tiedIds.has(ev.id.toLowerCase()));
        return own ? { layer: "L4-react-fiber:tie", id: own.id.toLowerCase(), event: own } : null;
      }
      // A short label in a card's header (a name, "OP", "via <client>", a proof-of-work
      // badge, a relay) shares nothing with the note's text, and the page may have drawn
      // the note from its own cache, so it was never observed. Such a label belongs to the
      // nearest component holding a post, unless its text is part of another post the
      // page showed. Longer text has to relate to the post it is taken for.
      const labelLike = tText.length <= 48 && !Array.from(eventsById.values()).some((r) => r.prose && tText.length >= 4 && r.prose.indexOf(tText) !== -1);
      let nearest = true;
      for (let i = 0; i < held.length; i++) {
        const ev = held[i];
        if (isReplyableShape(ev)) {
          const prose = cleanProse(ev.content);
          const rel = (tText && prose && (prose.indexOf(tText.slice(0, 24)) !== -1 || tText.indexOf(prose.slice(0, 24)) !== -1)) || isCardSubControl(target, tText);
          if (rel) return { layer: "L4-react-fiber", id: ev.id.toLowerCase(), event: ev };
          if (nearest && labelLike) return { layer: "L4-react-fiber:label", id: ev.id.toLowerCase(), event: ev };
          nearest = false;
        }
        if ((ev.kind === 6 || ev.kind === 16) && typeof ev.content === "string" && ev.content.trim().startsWith("{")) {
          try {
            const inner = JSON.parse(ev.content);
            if (isReplyableShape(inner)) return { layer: "L4-react-fiber+repost-unwrap", id: inner.id.toLowerCase(), event: inner };
          } catch (_) {}
        }
      }

      // Strict Never-Guess: never fall back to location.href on right-click.
      return null;
    }

    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const d = event.data;
      if (!d || d.ext !== "sidecar" || d.kind !== "resolve-reply-target") return;
      let result = null;
      try {
        let target = (lastCtxTarget && Date.now() - lastCtxAt < 15000 && lastCtxTarget.isConnected) ? lastCtxTarget : null;
        if (!target && d.mediaUrl && typeof document !== "undefined" && document.querySelectorAll) {
          const imgs = document.querySelectorAll("img[src], video[src], source[src]");
          for (let i = 0; i < imgs.length; i++) {
            if (imgs[i].src === d.mediaUrl || imgs[i].getAttribute("src") === d.mediaUrl) { target = imgs[i]; break; }
          }
        }
        result = resolveAtElement(target, d.linkUrl || "");
      } catch (_) { result = null; }
      try {
        window.postMessage({ ext: "sidecar", kind: "reply-target-result", reqId: d.reqId, result }, "*");
      } catch (_) {}
    });
  })();

})();
