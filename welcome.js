// The page a new install opens: Sidecar is ready, how to pin it, and, in Firefox, site access.
// The lists of apps and wallets it links to are on sidecar.top (site-links.js).

const I18N = self.SidecarI18n;
const { t } = I18N;

(async () => {
  await I18N.ready;
  I18N.applyDom();
})();

// First-run nudge: if the panel isn't open yet, show a strip at the top of the
// page telling the user to pin Sidecar. It shows at most once — closing it or
// reloading keeps it gone (a "seen" flag is persisted to chrome.storage.local).
// Also hides itself if the panel connects.
//
// This used to float at the top-right with an arrow pointing at Chrome's
// Extensions menu. Every other browser puts that control somewhere else, so the
// arrow pointed at empty chrome — and the copy said "side panel", which is the
// Chrome name for it. Now it sits in the page (no geometry to get wrong) and
// names the surface the current browser actually has.
(function toolbarNudge() {
  if (!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage && chrome.storage && chrome.storage.local)) return;
  const SEEN_KEY = 'welcomeNudgeSeen';
  let dismissed = false;
  let poll = null;

  const gate = document.getElementById('open-pin-gate');
  if (!gate) return;

  // Firefox exposes sidebarAction and calls it a sidebar; Chrome has side_panel.
  // Same test background.js uses to decide how to open the thing.
  const isSidebar = typeof browser !== 'undefined' && !!browser.sidebarAction;
  const surface = document.getElementById('open-pin-body');
  // A whole sentence per browser rather than one word swapped in: the word for the
  // surface can change the sentence around it in another language. Set after the
  // language loads, since this runs before it does.
  if (surface) {
    I18N.ready.then(() => {
      surface.textContent = isSidebar
        ? t('Open the Extensions menu (the puzzle-piece icon) in your browser toolbar, pin Sidecar, then click it to open the sidebar.')
        : t('Open the Extensions menu (the puzzle-piece icon) in your browser toolbar, pin Sidecar, then click it to open the side panel.');
    });
  }

  function stop() { if (poll) { clearInterval(poll); poll = null; } }
  function hide() { gate.hidden = true; }

  function show() {
    if (dismissed || !gate.hidden) return;
    gate.hidden = false;
    // Shown once — don't bring it back on reload.
    try { chrome.storage.local.set({ [SEEN_KEY]: true }); } catch (_) {}
  }

  const x = document.getElementById('open-pin-x');
  if (x) x.addEventListener('click', () => { dismissed = true; stop(); hide(); });

  function check() {
    if (dismissed) return;
    try {
      chrome.runtime.sendMessage({ type: 'SIDECAR_PANEL_OPEN' }, (resp) => {
        if (chrome.runtime.lastError) return; // SW not ready — retry on next poll
        if (resp && resp.open) { hide(); stop(); }
        else show();
      });
    } catch (_) {}
  }

  chrome.storage.local.get(SEEN_KEY, (r) => {
    if (!chrome.runtime.lastError && r && r[SEEN_KEY]) return; // already shown before — stay gone
    check();
    poll = setInterval(check, 2500);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  });
})();

// ---- host-permission gate (Firefox can decline site access at install) ----
// Firefox MV3 shows https://*/* as an install-prompt checkbox; a user who
// unchecks it lands here with a signer no site can see. Surface that and offer
// the one-click grant. On Chrome host_permissions are granted at install, so
// contains() is true and the gate never appears.
(function () {
  'use strict';
  const gate = document.getElementById('perm-gate');
  const btn = document.getElementById('perm-grant-btn');
  if (!gate || !btn) return;
  // browser.* is promise-based on Firefox; chrome.* is promise-capable on Chrome MV3.
  const API = (typeof browser !== 'undefined' && browser.permissions)
    ? browser.permissions
    : (typeof chrome !== 'undefined' ? chrome.permissions : null);
  if (!API || !API.contains) return; // fail open: gate stays hidden
  const ORIGINS = { origins: ['https://*/*'] };
  const sync = () => {
    API.contains(ORIGINS).then((ok) => { gate.hidden = !!ok; }).catch(() => {});
  };
  btn.addEventListener('click', () => {
    // request() must run inside the click gesture — no awaits before it.
    API.request(ORIGINS).then(sync).catch(() => {});
  });
  if (API.onAdded) API.onAdded.addListener(sync);
  if (API.onRemoved) API.onRemoved.addListener(sync);
  sync();
})();
