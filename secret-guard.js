// Sidecar — keeping a private key or a wallet connection out of what you write.
//
// A note, a comment or a profile is public and cannot be taken back, so a key pasted or dropped
// into any field is refused, with a word on what it was. Loaded after sealed-summary.js, which
// knows what one looks like. Only a paste and a drop are caught here; text that is typed, comes
// with a draft or is handed over by a page is stopped by the worker before it signs
// (SIDECAR_OWNER_SIGN).
(function () {
  'use strict';

  const { tSec } = window.SidecarI18n;
  // Part of an nsec is refused too: a key cut short is still most of a key.
  const NSEC_RE = /nsec1[a-z0-9]{20,}/i;

  function kindOf(text) {
    const found = window.SidecarSealedSummary.findKeyOrConnection(text);
    return found ? found.kind : NSEC_RE.test(text) ? 'private-key' : '';
  }

  const words = {
    'private-key': () => tSec('That looks like a secret key. For safety, paste your nsec only into the key import field.'),
    wallet: () => tSec('Not pasted: that’s a wallet connection, and anyone who sees it can spend from your wallet.'),
    signer: () => tSec('Not pasted: that’s a remote signer connection, and anyone who sees it may be able to sign as you.'),
  };

  // The same words the worker's refusal is given (i18n.js, secret-in-event).
  const notPosted = () => window.SidecarI18n.controlError({ errorKey: 'secret-in-event' });

  // For a page with no toast of its own.
  function toast(message) {
    const el = document.createElement('div');
    el.className = 'toast toast-error';
    const text = document.createElement('span');
    text.textContent = message;
    el.append(window.SidecarCore.icon('alert'), text);
    document.getElementById('toasts').append(el);
    requestAnimationFrame(() => el.classList.add('show'));
    const dismiss = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 250); };
    const timer = setTimeout(dismiss, 6000);
    el.addEventListener('click', () => { clearTimeout(timer); dismiss(); });
  }

  // homes: the fields made for each kind, { 'private-key': '.nsec-field' }.
  function watch({ say = toast, homes = {} } = {}) {
    const refuse = (e, data) => {
      let text = '';
      try { text = data.getData('text/plain') || data.getData('text/html') || ''; } catch (_) {}
      const kind = text && kindOf(text);
      if (!kind) return;
      if (homes[kind] && e.target && e.target.closest && e.target.closest(homes[kind])) return;
      e.preventDefault();
      e.stopPropagation();
      say(words[kind](), 'error');
    };
    document.addEventListener('paste', (e) => refuse(e, e.clipboardData), true);
    document.addEventListener('drop', (e) => refuse(e, e.dataTransfer), true);
  }

  window.SidecarSecretGuard = { watch, kindOf, notPosted };
})();
