// Sidecar QR codes: one look, one size and one set of controls, wherever a code is shown. Encoded
// by the vendored qrcode-generator.js (Kazuhiko Arase's MIT-licensed encoder; see VENDOR.md).
// Shared with Coaster, along with qr.css: neither names a product, and a mark is handed in.
(function (root) {
  'use strict';

  const SVG = 'http://www.w3.org/2000/svg';
  const LIGHT_KEY = 'qr-brightness';  // localStorage: percent, for every code on this device
  const DIMMEST = 55;                 // black on this gray is still better than 6:1
  const HOLE = 0.14;                  // radius of the disc cleared in the middle, of the code's width
  const HOLE_MAX = 120;               // characters; a longer value has no room to spare under a mark

  const svgEl = (name, attrs) => {
    const el = document.createElementNS(SVG, name);
    for (const k of Object.keys(attrs)) el.setAttribute(k, attrs[k]);
    return el;
  };
  const icon = (d) => {
    const svg = svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    svg.append(svgEl('path', { d }));
    return svg;
  };
  const SUN = 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41';
  const ENLARGE = 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7';
  const SHRINK = 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7';

  // The code by itself: dark modules, no margin. Always black, for the white paper under it,
  // whatever the theme: a camera reads dark on light best.
  //
  // `hole` clears a disc in the middle. That hides some of the code, so it is then drawn with
  // the most spare data there is (H). A very long value gets the least (L), which keeps its
  // modules large enough for a camera.
  function code(value, { hole, level, mark } = {}) {
    const qr = root.qrcode(0, hole ? 'H' : level || (value.length > 300 ? 'L' : 'M')); // 0: the smallest version that fits
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!qr.isDark(r, c)) continue;
        const from = c;
        while (c + 1 < n && qr.isDark(r, c + 1)) c++;
        d += 'M' + from + ' ' + r + 'h' + (c + 1 - from) + 'v1H' + from + 'z';
      }
    }
    const svg = svgEl('svg', { viewBox: '0 0 ' + n + ' ' + n, class: 'qr-code', 'aria-hidden': 'true' });
    svg.append(svgEl('path', { d, fill: '#000', 'shape-rendering': 'crispEdges' }));
    if (hole) svg.append(svgEl('circle', { cx: n / 2, cy: n / 2, r: n * HOLE, fill: '#fff' }));
    // A mark is centered by its whole box, `size` units square, and drawn `width` of the code wide.
    if (hole && mark) {
      const scale = (n * mark.width) / mark.size;
      const at = (n - mark.size * scale) / 2;
      svg.append(svgEl('path', { d: mark.d, fill: '#000', 'fill-rule': 'evenodd', transform: 'translate(' + at + ' ' + at + ') scale(' + scale + ')' }));
    }
    return svg;
  }

  // ---- brightness, one setting for every code ----
  function light() {
    let n = NaN;
    try { n = parseInt(root.localStorage.getItem(LIGHT_KEY), 10); } catch (_) {}
    return n >= DIMMEST && n < 100 ? n : 100;
  }
  function paintLight(n) {
    const page = document.documentElement.style;
    if (n < 100) page.setProperty('--qr-light', 'brightness(' + n / 100 + ')'); else page.removeProperty('--qr-light');
    for (const el of document.querySelectorAll('.qr-light')) paintSlider(el, n);
  }
  function paintSlider(el, n) {
    el.value = n;
    el.style.setProperty('--qr-at', ((n - DIMMEST) / (100 - DIMMEST)) * 100 + '%');
  }

  // A code on its white paper, with a brightness slider and a button that enlarges it.
  //   label   what it is, for a screen reader
  //   mark    { d, size, width }: a drawing for the middle
  //   over    an element for the middle instead, such as an avatar
  //   level   error correction for a plain code ('L', 'M', 'Q', 'H')
  // `.show(value)` on what comes back draws another value in its place.
  function view(value, { label, mark, over, level } = {}) {
    const t = root.SidecarI18n.t;
    const el = document.createElement('div');
    el.className = 'qr-view';
    const paper = document.createElement('div');
    paper.className = 'qr-paper';
    paper.setAttribute('role', 'img');
    paper.setAttribute('aria-label', label || t('QR code'));
    el.show = (v) => {
      const text = String(v);
      const hole = !!over || (!!mark && text.length <= HOLE_MAX);
      // Too long for any code: no code, rather than an empty square to point a camera at.
      try { paper.replaceChildren(code(text, { hole, mark, level })); el.hidden = false; } catch (_) { el.hidden = true; return; }
      if (over) paper.append(over);
    };
    if (over) over.classList.add('qr-over');
    el.show(value);

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'qr-light';
    slider.min = DIMMEST;
    slider.max = 100;
    slider.step = 5;
    slider.title = t('QR code brightness');
    slider.setAttribute('aria-label', slider.title);
    slider.addEventListener('input', () => {
      const n = Number(slider.value);
      try { root.localStorage.setItem(LIGHT_KEY, n); } catch (_) {}
      paintLight(n);
    });

    const size = document.createElement('button');
    size.type = 'button';
    size.className = 'qr-size';
    const paintSize = () => {
      const large = el.classList.contains('large');
      size.title = large ? t('Shrink QR code') : t('Enlarge QR code');
      size.setAttribute('aria-label', size.title);
      size.replaceChildren(icon(large ? SHRINK : ENLARGE));
    };
    size.addEventListener('click', () => { el.classList.toggle('large'); paintSize(); });
    paintSize();

    const tools = document.createElement('div');
    tools.className = 'qr-tools';
    tools.append(icon(SUN), slider, size);
    el.append(paper, tools);
    paintLight(light());
    paintSlider(slider, light()); // not in the page yet, so paintLight did not reach it
    return el;
  }

  root.SidecarQR = { view };
})(window);
