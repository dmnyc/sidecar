'use strict';

// ---- a key from dice or coins ----
//
// Roll a real die or flip a real coin, tap what landed, and the results become a new
// account's 24 recovery words (dice-entropy.js has the arithmetic). The design follows
// Nostr WoT, the signer and wallet extension by Leon Acosta; see dice-entropy.js.
//
// THIS PAGE NEVER CHOOSES ANYTHING. The die and the coin only show the result just tapped,
// turning a whole number of times on the way, so nothing on screen could pass for the
// software rolling. There is no randomness anywhere in this file.
//
// THE RESULTS STAY IN THIS PAGE'S MEMORY: never stored, logged or sent, and gone with the
// tab, which asks before it closes while any are recorded. Only the finished words leave,
// parked for ten minutes in storage.session for the panel to claim once. The words are
// not shown here: the panel shows them, where the rest of Sidecar's secrets are shown.
(function () {
  const SC = window.SidecarCore;
  const { h, icon, logoSrcFor } = SC;
  const I18N = window.SidecarI18n;
  const { t, tn } = I18N;
  const D = window.SidecarDice;
  const $ = (id) => document.getElementById(id);

  // Keep in step with background.js and sidepanel.js.
  const DICE_WORDS_KEY = 'sidecar_dice_words';
  const DICE_WORDS_TTL = 10 * 60 * 1000;
  const DICE_WORDS_ALARM = 'sidecar-dice-words-expiry';
  // The panel asks an open dice tab to come forward rather than opening a second one,
  // which would make it easy to lose a half-finished set. Only Sidecar's own pages can
  // join a channel of this origin.
  const DICE_TAB_CHANNEL = 'sidecar-dice-tab';

  let source = 'dice';
  let results = [];
  let sent = false;
  let reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- theme, as the composer's tab applies it ----
  const THEME_ALIASES = { 'art-deco': 'industria' };
  const VALID_THEMES = ['speakeasy', 'metropolis', 'film-noir', 'brownstone', 'nixie', 'cast-iron', 'wabi-sabi', 'constellation', 'jazz-age', 'departures',
    'industria', 'aegean', 'bauhaus', 'populuxe', 'par-avion', 'werkstatte', 'ukiyo-e', 'mycelium', 'ben-day', 'turnstile']
    .concat(window.SidecarSeasons.KEYS);
  const { COMPOSE_DARK_BAR_THEMES } = SC;
  function applyTheme(s, pubkey) {
    const by = (s && s.themeBy) || null;
    let name = window.SidecarSeasons.resolve(s, pubkey)
      || (by && pubkey && by[pubkey]) || (s && s.theme) || 'speakeasy';
    name = THEME_ALIASES[name] || name;
    if (!VALID_THEMES.includes(name)) name = 'speakeasy';
    document.documentElement.setAttribute('data-theme', name);
    try { localStorage.setItem('sidecar_compose_theme', name); } catch (_) {}
    const logo = $('compose-logo');
    if (logo) logo.src = COMPOSE_DARK_BAR_THEMES.has(name) ? 'icons/sidecar-logo.svg' : logoSrcFor(name);
  }
  function bg(message) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 4000);
      try {
        chrome.runtime.sendMessage(message, (resp) => {
          clearTimeout(timer);
          void chrome.runtime.lastError;
          resolve(resp && resp.ok ? resp.result : null);
        });
      } catch (_) { clearTimeout(timer); resolve(null); }
    });
  }

  // ---- the die and the coin ----
  // Which way the cube turns to bring each face to the front, and where each face sits.
  // Opposite faces sum to seven, as on a real die.
  const FACE_TURN = { 1: [0, 0], 2: [0, -90], 3: [-90, 0], 4: [90, 0], 5: [0, 90], 6: [0, 180] };
  const FACE_SEAT = { 1: 'rotateY(0deg)', 2: 'rotateY(90deg)', 3: 'rotateX(90deg)', 4: 'rotateX(-90deg)', 5: 'rotateY(-90deg)', 6: 'rotateY(180deg)' };
  // Filled cells of a 3×3 grid, row by row.
  const PIPS = { 1: [4], 2: [2, 6], 3: [2, 4, 6], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  const pipFace = (n, className) => h('span', { className },
    Array.from({ length: 9 }, (_, i) => h('span', { className: PIPS[n].includes(i) ? 'pip on' : 'pip' })));

  const SVGNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, kids) {
    const el = document.createElementNS(SVGNS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    for (const c of kids || []) el.append(c);
    return el;
  }
  // HEADS IS THE COUPE AND TAILS THE ORANGE SLICE, the two marks Sidecar wears: the
  // logotype's glass, and the blank avatar's garnish, set on the face exactly as a blank
  // avatar sets it. A ring of beads runs inside the rim.
  const COUPE_D = [
    'M0.5 0C0.5 55.2285 45.2715 100 100.5 100C155.7285 100 200.5 55.2285 200.5 0Z',
    'M194.7809 33.3333H6.2191C19.5535 71.0487 54.0815 97.1883 94 99.7885V213H57C53.4101 213 50.5 215.9101 50.5 219.5C50.5 223.0899 53.4101 226 57 226H144C147.5899 226 150.5 223.0899 150.5 219.5C150.5 215.9101 147.5899 213 144 213H107V99.7885C146.9185 97.1883 181.4465 71.0487 194.7809 33.3333Z',
  ];
  const SLICE_D = [
    'M27.9893 16.5233H19.6552C19.1602 16.5233 18.7552 16.9283 18.7552 17.4233C18.7552 17.6663 18.8542 17.8913 19.0162 18.0623L25.1093 24.1553C26.9812 22.0583 28.0162 19.3403 27.9982 16.5323L27.9893 16.5233Z',
    'M27.8992 15.1643C27.5482 12.3472 26.1532 9.75525 23.9842 7.91925L18.2692 13.6343C17.9182 13.9853 17.9182 14.5523 18.2692 14.9033C18.4402 15.0743 18.6652 15.1643 18.9082 15.1643H27.8902H27.8992Z',
    'M24.1463 25.1002L18.0533 19.0072C17.7023 18.6562 17.1353 18.6562 16.7843 19.0072C16.6133 19.1782 16.5233 19.4032 16.5233 19.6462V27.9802C19.3313 27.9982 22.0493 26.9722 24.1463 25.1002Z',
    'M15.1642 27.8992V18.9082C15.1642 18.4132 14.7592 18.0082 14.2642 18.0082C14.0212 18.0082 13.7962 18.1072 13.6252 18.2692L7.90125 23.9932C9.74625 26.1622 12.3382 27.5572 15.1642 27.8902V27.8992Z',
    'M26.9183 6.26325C26.5673 5.91225 26.0003 5.91225 25.6493 6.26325L24.9563 6.95625C30.2753 11.5823 30.8243 19.6463 26.1983 24.9653C21.5722 30.2843 13.5083 30.8333 8.18925 26.2073C7.74825 25.8203 7.33425 25.4063 6.94725 24.9653L6.26325 25.6493C5.91225 26.0003 5.91225 26.5673 6.26325 26.9183C11.9693 32.6243 21.2123 32.6243 26.9183 26.9183C32.6243 21.2123 32.6243 11.9693 26.9183 6.26325Z',
  ];
  // The coupe as struck metal, in the logo's two parts: the glass's lip, a solid band cut
  // from the top of the bowl, then a gap where the logo changes shade, then the drink,
  // the stem and the foot. The gap is as wide on the coin as the slice's on tails: 1.36
  // of the slice's 32 units at 64% of the disc is 13.4 of the coupe's 226 at 46%.
  let coupeSeq = 0;
  const coupeMark = (attrs) => {
    const id = 'coupe-lip-' + (++coupeSeq);
    return svg('svg', Object.assign({ viewBox: '0 0 201 226', 'aria-hidden': 'true' }, attrs), [
      svg('defs', {}, [svg('clipPath', { id }, [svg('rect', { x: '0', y: '0', width: '201', height: '20.0' })])]),
      svg('path', { d: COUPE_D[0], fill: 'currentColor', 'clip-path': 'url(#' + id + ')' }),
      svg('path', { d: COUPE_D[1], fill: 'currentColor' }),
    ]);
  };
  // The slice in its whole 32-unit box, offset to the lower right, as a blank avatar wears it.
  const sliceMark = (attrs) => svg('svg', Object.assign({ viewBox: '0 0 32 32', 'aria-hidden': 'true' }, attrs),
    SLICE_D.map((d) => svg('path', { d, fill: 'currentColor' })));
  // A ring of beads inside the rim, in a 150-unit face.
  const BEADS = 48;
  const beadRing = () => svg('svg', { viewBox: '0 0 150 150', class: 'coin-beads', 'aria-hidden': 'true' },
    Array.from({ length: BEADS }, (_, i) => i)
      .map((i) => {
        const a = (2 * Math.PI * i) / BEADS;
        return svg('circle', { cx: (75 + 59 * Math.sin(a)).toFixed(2), cy: (75 - 59 * Math.cos(a)).toFixed(2), r: '1.7' });
      }));
  // No words on either side: the two marks say which side is which.
  function coinFace(cls, emblem) {
    return h('span', { className: 'coin-face ' + cls }, [
      beadRing(),
      h('span', { className: 'coin-relief' }, [emblem]),
    ]);
  }

  let stage = null;
  let body = null;      // the cube or the coin: the element that turns
  let tossEl = null;
  let shadowEl = null;
  function buildStage() {
    stage.textContent = '';
    shadowEl = h('span', { className: 'roll-shadow' });
    if (source === 'dice') {
      body = h('span', { className: 'die' }, [1, 2, 3, 4, 5, 6].map((n) => {
        const f = pipFace(n, 'die-face');
        f.style.transform = FACE_SEAT[n] + ' translateZ(var(--die-half))';
        return f;
      }));
    } else {
      // Discs stacked through the coin's thickness read as one solid, reeded edge.
      const LAYERS = 14, THICK = 12, half = THICK / 2;
      const edges = Array.from({ length: LAYERS }, (_, i) => {
        const e = h('span', { className: 'coin-edge' });
        e.style.transform = 'translateZ(' + (-half + 1 + (i * (THICK - 2)) / (LAYERS - 1)).toFixed(2) + 'px)';
        return e;
      });
      const heads = coinFace('coin-heads', coupeMark({ class: 'coin-coupe' }));
      const tails = coinFace('coin-tails', sliceMark({ class: 'coin-slice' }));
      heads.style.transform = 'translateZ(' + half + 'px)';
      tails.style.transform = 'rotateY(180deg) translateZ(' + half + 'px)';
      body = h('span', { className: 'coin' }, edges.concat([heads, tails]));
    }
    tossEl = h('span', { className: 'roll-toss' }, [body]);
    stage.append(h('span', { className: source === 'dice' ? 'roll-scene die-scene' : 'roll-scene coin-scene' }, [tossEl, shadowEl]));
    pose();
  }
  // Show the last result. Every entry adds whole turns, so the die tumbles and the coin
  // flips, and still comes to rest on exactly the value that was tapped.
  function pose() {
    const n = results.length;
    const v = n ? results[n - 1] : null;
    // NOTHING ENTERED YET: the shape rests dimmed and turned so no face is square to you,
    // so a 1 on the die or heads on the coin is never mistaken for a result. The first
    // tap brings it up to full strength, landing on what was tapped.
    stage.classList.toggle('is-empty', !n);
    if (!n) {
      body.style.transform = source === 'dice' ? 'rotateX(-34deg) rotateY(45deg)' : 'rotateX(16deg) rotateY(-58deg)';
      return;
    }
    if (source === 'dice') {
      const [x, y] = FACE_TURN[v];
      body.style.transform = 'rotateX(-18deg) rotateY(24deg) rotateX(' + (x + n * 720) + 'deg) rotateY(' + (y + n * 360) + 'deg)';
    } else {
      body.style.transform = 'rotateX(16deg) rotateY(' + ((v === 0 ? 180 : 0) + n * 1080) + 'deg)';
    }
  }
  function toss() {
    if (reduceMotion || !tossEl || !tossEl.animate) return;
    const timing = { duration: 850, easing: 'cubic-bezier(0.3, 0.7, 0.4, 1)' };
    const lift = source === 'dice' ? 34 : 60;
    tossEl.animate([
      { transform: 'translateY(0)' },
      { transform: 'translateY(-' + lift + 'px)', offset: 0.4 },
      { transform: 'translateY(0)', offset: 0.74 },
      { transform: 'translateY(-6px)', offset: 0.87 },
      { transform: 'translateY(0)' },
    ], timing);
    shadowEl.animate([
      { transform: 'translateX(-50%) scale(1)', opacity: 1 },
      { transform: 'translateX(-50%) scale(0.6)', opacity: 0.5, offset: 0.4 },
      { transform: 'translateX(-50%) scale(1)', opacity: 1, offset: 0.74 },
      { transform: 'translateX(-50%) scale(1)', opacity: 1 },
    ], timing);
  }

  // ---- the sheet ----
  let keysRow, recentEl, progressLine, progressBar, undoBtn, clearBtn, doneBox, promptEl, modeBtns;
  let clearArmed = null;

  function sideName(v) { return v === 1 ? t('Heads') : t('Tails'); }
  function shortResult(v) { return source === 'dice' ? I18N.fmtNum(v) : (v === 1 ? t('H') : t('T')); }

  function record(v) {
    if (sent || results.length >= D.required(source) || !D.isValid(source, v)) return;
    closeSwitchConfirm();
    results.push(v);
    pose();
    toss();
    render();
  }
  function undo() {
    if (sent || !results.length) return;
    results.pop();
    pose();
    render();
  }
  function disarmClear() {
    if (!clearArmed) return;
    clearTimeout(clearArmed);
    clearArmed = null;
    clearBtn.classList.remove('armed');
  }
  // Two taps, the second within four seconds: a whole set of rolls is minutes of work.
  function clearAll() {
    if (!results.length) return;
    if (!clearArmed) {
      clearBtn.classList.add('armed');
      clearArmed = setTimeout(disarmClear, 4000);
      return;
    }
    disarmClear();
    results = [];
    sent = false;
    pose();
    render();
  }
  // SWITCHING CLEARS THE SET, so with results recorded it asks first, in words, laid over
  // the die or coin it would replace: what will be lost, how many, and a button each way.
  // It stays until answered. Entering another result is an answer too: keep going.
  let confirmEl = null;
  function closeSwitchConfirm() {
    if (!confirmEl || confirmEl.classList.contains('hidden')) return;
    confirmEl.classList.add('hidden');
    confirmEl.textContent = '';
  }
  function askSwitch(next) {
    const n = results.length;
    const go = h('button', { type: 'button', className: 'primary', textContent: t('Switch and clear') });
    const stay = h('button', { type: 'button', className: 'secondary', textContent: source === 'dice' ? t('Keep rolling') : t('Keep flipping') });
    go.addEventListener('click', () => { closeSwitchConfirm(); switchTo(next); });
    stay.addEventListener('click', closeSwitchConfirm);
    confirmEl.replaceChildren(
      h('p', { className: 'dice-switch-msg', textContent: next === 'coin'
        ? tn('Switch to a coin? Your {{count}} roll so far will be cleared.', 'Switch to a coin? Your {{count}} rolls so far will be cleared.', n)
        : tn('Switch to a die? Your {{count}} flip so far will be cleared.', 'Switch to a die? Your {{count}} flips so far will be cleared.', n) }),
      h('div', { className: 'dice-switch-actions' }, [stay, go]),
    );
    confirmEl.classList.remove('hidden');
    stay.focus();
  }
  function setSource(next) {
    if (next === source) { closeSwitchConfirm(); return; }
    if (results.length && !sent) { askSwitch(next); return; }
    switchTo(next);
  }
  function switchTo(next) {
    closeSwitchConfirm();
    source = next;
    results = [];
    sent = false;
    disarmClear();
    buildKeys();
    buildStage();
    render();
  }

  function buildKeys() {
    keysRow.textContent = '';
    keysRow.className = 'dice-keys ' + (source === 'dice' ? 'is-dice' : 'is-coin');
    const vals = source === 'dice' ? [1, 2, 3, 4, 5, 6] : [1, 0];
    for (const v of vals) {
      const label = source === 'dice' ? t('Rolled {{n}}', { n: I18N.fmtNum(v) }) : sideName(v);
      const b = h('button', { type: 'button', className: 'secondary dice-key', title: label, 'aria-label': label });
      if (source === 'dice') b.append(pipFace(v, 'key-pips'), h('span', { className: 'key-num', textContent: I18N.fmtNum(v) }));
      else b.append(h('span', { textContent: sideName(v) }));
      b.addEventListener('click', () => record(v));
      keysRow.append(b);
    }
    promptEl.textContent = source === 'dice'
      ? t('Roll your die, then tap the face that landed up.')
      : t('Flip your coin, then tap the side that landed up.');
    for (const b of modeBtns) {
      const on = b.dataset.source === source;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  const WARNINGS = {
    'missing-face': () => t('One face never came up. A fair die almost always shows every face in 99 rolls.'),
    'long-run': () => t('There is a very long run of the same result. Check that a key was not held down.'),
    lopsided: () => source === 'dice'
      ? t('Some faces came up far more often than others. The die may not be fair.')
      : t('One side came up far more often than the other. The coin may not be fair.'),
  };

  function render() {
    const need = D.required(source);
    const n = results.length;
    const full = n >= need;
    for (const b of keysRow.children) b.disabled = full || sent;
    undoBtn.disabled = !n || sent;
    clearBtn.disabled = !n;
    recentEl.textContent = '';
    const last = results.slice(-6);
    if (last.length) {
      // One line, never two: when the row is short of room the oldest chips go, whole,
      // until the rest fit.
      const chips = h('span', { className: 'dice-chips' }, last.map((v) => h('span', { className: 'dice-chip', textContent: shortResult(v) })));
      recentEl.append(h('span', { className: 'dice-recent-label', textContent: t('Last results') }), chips);
      while (chips.children.length > 1 && chips.scrollWidth > chips.clientWidth + 1) chips.firstChild.remove();
    }
    const bits = Math.floor(D.bitsFor(source, n));
    progressLine.textContent = (source === 'dice'
      ? tn('{{count}} of 99 rolls', '{{count}} of 99 rolls', n)
      : tn('{{count}} of 256 flips', '{{count}} of 256 flips', n))
      + ' · ' + t('about {{bits}} of 256 bits', { bits: I18N.fmtNum(bits) });
    progressBar.style.width = Math.min(100, (n / need) * 100) + '%';
    progressBar.parentElement.setAttribute('aria-valuenow', String(n));
    progressBar.parentElement.setAttribute('aria-valuemax', String(need));
    renderDone(full);
  }

  function renderDone(full) {
    doneBox.textContent = '';
    doneBox.classList.toggle('hidden', !full);
    if (!full) return;
    const warns = sent ? [] : D.assess(source, results);
    if (sent) {
      // Once sent, the checks have been read; what is left is where the words went.
    } else if (warns.length) {
      const list = h('ul', { className: 'dice-warnings' }, warns.map((w) => h('li', {}, [icon('alert'), h('span', { textContent: WARNINGS[w]() })])));
      doneBox.append(list, h('p', { className: 'hint', textContent: t('You can use these results anyway, or start over with a different die or coin.') }));
    } else {
      doneBox.append(h('p', { className: 'dice-ok' }, [icon('check'), h('span', { textContent: t('Nothing looks off. The same results always give the same 24 words.') })]));
    }
    if (!sent) {
      const send = h('button', { type: 'button', className: 'primary dice-send' }, [h('span', { textContent: t('Send to Sidecar') })]);
      send.addEventListener('click', () => sendWords(send));
      doneBox.append(send);
    } else {
      const again = h('button', { type: 'button', className: 'secondary dice-send' }, [h('span', { textContent: t('Send again') })]);
      again.addEventListener('click', () => sendWords(again));
      doneBox.append(
        h('p', { className: 'dice-sent' }, [icon('check'), h('span', { textContent: t('Sent. Open Sidecar to finish: it shows your 24 words to write down, then adds the account. They wait there for 10 minutes.') })]),
        again,
      );
    }
  }

  // The panel opens only from inside a click and only on some browsers, so it is tried
  // first, while the click still counts, and the sheet says what to do either way.
  let windowId = null;
  function openPanel() {
    try {
      if (typeof browser !== 'undefined' && browser.sidebarAction && browser.sidebarAction.open) { browser.sidebarAction.open().catch(() => {}); return; }
      if (chrome.sidePanel && chrome.sidePanel.open && windowId != null) chrome.sidePanel.open({ windowId }).catch(() => {});
    } catch (_) {}
  }
  async function sendWords(btn) {
    openPanel();
    btn.disabled = true;
    try {
      const words = await D.wordsFor(source, results);
      const at = Date.now();
      await chrome.storage.session.set({ [DICE_WORDS_KEY]: { words: words.join(' '), at } });
      try { chrome.alarms.create(DICE_WORDS_ALARM, { when: at + DICE_WORDS_TTL + 1000 }); } catch (_) {}
      sent = true;
      render();
    } catch (e) {
      btn.disabled = false;
      doneBox.append(h('p', { className: 'error', textContent: (e && e.message) || t('Request failed') }));
    }
  }

  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const k = e.key;
    if (k === 'Escape') { closeSwitchConfirm(); return; }
    if (k === 'Backspace') { e.preventDefault(); undo(); return; }
    if (source === 'dice' && /^[1-6]$/.test(k)) { record(Number(k)); return; }
    if (source === 'coin') {
      if (k === 'h' || k === 'H' || k === '1') record(1);
      else if (k === 't' || k === 'T' || k === '0') record(0);
    }
  }

  function build() {
    const sheet = $('dice-sheet');
    sheet.textContent = '';
    modeBtns = [['dice', t('Six-sided die')], ['coin', t('Coin flip')]].map(([key, label]) => {
      const b = h('button', { type: 'button', className: 'compose-mode', textContent: label });
      b.dataset.source = key;
      b.addEventListener('click', () => setSource(key));
      return b;
    });
    confirmEl = h('div', { className: 'dice-switch-confirm hidden', role: 'group', 'aria-live': 'polite' });
    stage = h('div', { className: 'roll-stage', 'aria-hidden': 'true' });
    promptEl = h('p', { className: 'dice-prompt' });
    keysRow = h('div', { className: 'dice-keys' });
    recentEl = h('div', { className: 'dice-recent', 'aria-live': 'polite' });
    undoBtn = h('button', { type: 'button', className: 'ghost' }, [icon('rotate-ccw'), h('span', { textContent: t('Undo') })]);
    // Both of Start over's labels share one cell, so the button is as wide armed as not
    // and the row beside it does not move when it asks for the second tap.
    clearBtn = h('button', { type: 'button', className: 'ghost dice-clear' }, [icon('trash'), h('span', { className: 'label-stack' }, [
      h('span', { className: 'when-idle', textContent: t('Start over') }),
      h('span', { className: 'when-armed', textContent: t('Tap again to clear') }),
    ])]);
    undoBtn.addEventListener('click', undo);
    clearBtn.addEventListener('click', clearAll);
    progressLine = h('p', { className: 'dice-progress-line' });
    progressBar = h('span', { className: 'dice-progress-fill' });
    const track = h('div', { className: 'dice-progress', role: 'progressbar', 'aria-valuemin': '0' }, [progressBar]);
    doneBox = h('div', { className: 'dice-done hidden' });

    sheet.append(
      h('h1', { className: 'dice-title', textContent: t('A key from dice or coins') }),
      h('p', { className: 'dice-intro', textContent: t('Roll a real die or flip a real coin, and tap what landed each time. The results become a new account’s 24 recovery words. Nothing here is random: the same results always give the same words, so keep them to yourself.') }),
      h('div', { className: 'compose-modes', role: 'group', 'aria-label': t('What you are using') }, modeBtns),
      // The die or coin, the prompt and the keys: once the set is full, what happens next
      // lies over them, so the sheet keeps its height from first roll to last.
      h('div', { className: 'dice-entry' }, [h('div', { className: 'roll-wrap' }, [stage, confirmEl]), promptEl, keysRow, doneBox]),
      h('div', { className: 'dice-tools' }, [recentEl, h('span', { className: 'dice-tool-btns' }, [undoBtn, clearBtn])]),
      progressLine,
      track,
    );
    buildKeys();
    buildStage();
    render();
  }

  async function boot() {
    try { await I18N.ready; } catch (_) {}
    I18N.applyDom();
    const state = await bg({ type: 'SIDECAR_GET_STATE' });
    const settings = await bg({ type: 'SIDECAR_GET_SETTINGS' });
    applyTheme(settings || {}, state && state.activePubkey);
    build();
    $('dice-x').addEventListener('click', () => window.close());
    document.addEventListener('keydown', onKey);
    // Closing with results recorded and not yet sent asks first: they are minutes of
    // rolling, and nothing else holds them.
    window.addEventListener('beforeunload', (e) => {
      if (results.length && !sent) { e.preventDefault(); e.returnValue = ''; }
    });
    const mq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    if (mq && mq.addEventListener) mq.addEventListener('change', () => { reduceMotion = mq.matches; });
    const noteWindow = () => { try { chrome.windows.getCurrent((w) => { void chrome.runtime.lastError; if (w) windowId = w.id; }); } catch (_) {} };
    noteWindow();
    window.addEventListener('focus', noteWindow);
    // Another Sidecar page asking for this tab: answer, and come forward.
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(DICE_TAB_CHANNEL);
      ch.onmessage = (ev) => {
        if (!ev.data || ev.data.type !== 'focus-request') return;
        ch.postMessage({ type: 'focused' });
        try {
          chrome.tabs.getCurrent((tab) => {
            void chrome.runtime.lastError;
            if (!tab) return;
            chrome.tabs.update(tab.id, { active: true }, () => void chrome.runtime.lastError);
            if (tab.windowId != null) chrome.windows.update(tab.windowId, { focused: true }, () => void chrome.runtime.lastError);
          });
        } catch (_) {}
      };
    }
  }

  const shown = () => document.documentElement.classList.remove('compose-booting');
  boot().then(shown, shown);
})();
