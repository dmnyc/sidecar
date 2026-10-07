'use strict';

// WCAG contrast for theme colors: the filled buttons on the approval prompt, and every ink
// against every surface, in all five themes.
//
// Why this exists: "Trust this site" (.lav-btn) hardcoded a near-black label over a
// gradient whose mid and bottom stops come from --lav / --purple — variables every theme
// overrides. In the two themes that land those dark (Aegean cobalt #1565C0, Art Deco
// bronze #7A5A18) the label went dark-on-dark and was reported as illegible. The identical
// bug had already been found and fixed for .primary next to it, whose comment still reads
// "right on amber, unreadable on a cobalt fill" — so this is a mistake the codebase has now
// made twice, in adjacent rules, which is exactly what a test is for.
//
// Asserting hex values would not have caught it: every individual value was reasonable.
// The defect only exists in the COMBINATION of a theme's fill and the shared rule's label,
// which is why this resolves the real var() chains out of styles.css and the theme files
// and computes the ratio.
//
// Thresholds. The label is 14px/600 — not WCAG "large text" (that needs 18.66px bold or
// 24px), so the bar is 4.5:1. But the fill is a vertical gradient and the label is
// vertically centered, so it sits over the middle band, not the extremes:
//
//   mid stop  >= 4.5   the band the text actually sits on
//   any stop  >= 3.0   nothing wildly illegible at the edges, where ascenders reach
//
// Checking every stop at 4.5 was tried and is too strict to be useful: Aegean's .primary
// puts white on #2A7BD4 at the 0% stop for 4.33:1, which no eye reads as a defect because
// no glyph sits up there. Both thresholds still catch the reported bug — the old Aegean
// .lav-btn was 3.24:1 on its mid stop and 2.58:1 on its bottom.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const promptHtml = fs.readFileSync(path.join(ROOT, 'prompt.html'), 'utf8');

// ---- CSS custom-property tables -------------------------------------------------------

// Comments are stripped before the declarations are read. The theme files document
// their palettes heavily and they name their own tokens while doing it, so prose like
// "hotter than --gold: see below" parses as a declaration whose value runs to the next
// semicolon — which silently replaced the real --gold with a sentence. It failed loudly
// here (NaN contrast), but only because the stolen value happened not to look like a
// color; a comment mentioning "--faint: #999 was too dark" would have quietly measured
// the wrong ink and passed.
function varsIn(src, blockRe) {
  const m = src.match(blockRe);
  if (!m) throw new Error('block not found: ' + blockRe);
  const out = {};
  for (const d of m[0].replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    out[d[1]] = d[2].trim();
  }
  return out;
}

const rootVars = varsIn(css, /:root\s*\{[\s\S]*?\n\}/);

const THEMES = fs
  .readdirSync(path.join(ROOT, 'themes'))
  .filter((f) => f.endsWith('.css') && f !== 'patterns.css')
  .map((f) => {
    const src = fs.readFileSync(path.join(ROOT, 'themes', f), 'utf8');
    return { name: f.replace('.css', ''), vars: varsIn(src, /\[data-theme=[^\]]+\]\s*\{[\s\S]*?\n\}/) };
  });

// ---- var() resolution ------------------------------------------------------------------
//
// Hand-rolled rather than regex: fallbacks nest (`var(--btn-lav-mid, var(--lav))`) and a
// naive `[^)]*` stops at the inner paren, which silently resolves to the wrong color.

function matchParen(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  throw new Error('unbalanced parens in: ' + s);
}

// Outermost var() expressions only — nested ones are skipped by resuming past the close.
function outerVars(expr) {
  const out = [];
  let i = 0;
  for (;;) {
    const j = expr.indexOf('var(', i);
    if (j === -1) return out;
    const k = matchParen(expr, j + 3);
    out.push(expr.slice(j, k + 1));
    i = k + 1;
  }
}

function splitVar(v) {
  const inner = v.slice(4, -1);
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '(') depth++;
    else if (inner[i] === ')') depth--;
    else if (inner[i] === ',' && depth === 0) return [inner.slice(0, i).trim(), inner.slice(i + 1).trim()];
  }
  return [inner.trim(), null];
}

// Resolves var() chains WITHOUT the trailing-token trim resolve() does, so an
// `rgba(203, 161, 78, 0.5)` or a bare `203, 161, 78` channel triple survives intact.
function resolveRaw(expr, themeVars) {
  const e = String(expr).trim();
  if (e.startsWith('var(')) {
    const [name, fallback] = splitVar(e);
    if (themeVars[name] != null) return resolveRaw(themeVars[name], themeVars);
    if (rootVars[name] != null) return resolveRaw(rootVars[name], themeVars);
    return fallback != null ? resolveRaw(fallback, themeVars) : null;
  }
  return e;
}

function resolve(expr, themeVars) {
  const e = String(expr).trim();
  if (e.startsWith('var(')) {
    const [name, fallback] = splitVar(e);
    if (themeVars[name] != null) return resolve(themeVars[name], themeVars);
    if (rootVars[name] != null) return resolve(rootVars[name], themeVars);
    if (fallback != null) return resolve(fallback, themeVars);
    return null;
  }
  return e.split(/\s+/)[0]; // drop a trailing gradient position like "58%"
}

// ---- contrast --------------------------------------------------------------------------

function luminance(hex) {
  const c = hex.replace('#', '');
  const f = c.length === 3 ? c.split('').map((x) => x + x).join('') : c;
  const ch = [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) / 255);
  const lin = (u) => (u <= 0.03928 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(ch[0]) + 0.7152 * lin(ch[1]) + 0.0722 * lin(ch[2]);
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function toRgb(hex) {
  const c = hex.replace('#', '');
  const f = c.length === 3 ? c.split('').map((x) => x + x).join('') : c;
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16));
}

const hex = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

// Composite an rgba() over an opaque backdrop. This exists because the bug it caught was
// precisely an alpha token used where an opaque one belonged: --gold-soft is 50% alpha,
// designed for borders, and as a TEXT color it blends toward the surface behind it. On a
// dark card that still leaves usable contrast; on Art Deco's cream card it measured
// 1.30:1. Comparing the raw rgba against the surface would have shown a healthy ratio and
// missed it entirely — the blend is the whole defect.
function flatten(expr, backdrop, themeVars) {
  const v = String(resolveRaw(expr, themeVars)).trim();
  if (!/^rgba?\(/.test(v)) return v;
  // Paren-aware, not /\(([^)]+)\)/: the channel triple can itself be a var(), and
  // `rgba(var(--accent-rgb), 0.12)` closed the naive match at var's own paren and
  // silently produced NaN instead of failing loudly.
  const open = v.indexOf('(');
  const inner = v.slice(open + 1, matchParen(v, open));
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of inner) {
    if (ch === '(') { depth++; cur += ch; }
    else if (ch === ')') { depth--; cur += ch; }
    else if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  parts.push(cur.trim());

  let rgb;
  if (parts.length >= 4) {
    rgb = parts.slice(0, 3).map(Number);
  } else {
    rgb = String(resolveRaw(parts[0], themeVars)).split(',').map((x) => Number(x.trim()));
  }
  const alpha = Number(parts[parts.length - 1]);
  assert.ok(
    rgb.length === 3 && rgb.every((c) => Number.isFinite(c)) && Number.isFinite(alpha),
    'could not parse color "' + v + '"'
  );
  const bg = toRgb(backdrop);
  return hex(rgb.map((c, k) => alpha * c + (1 - alpha) * bg[k]));
}


// ---- the rules under test --------------------------------------------------------------

function rule(src, selector) {
  const m = src.match(new RegExp('\\n\\s*\\' + selector + '\\s*\\{([\\s\\S]*?)\\n\\s*\\}'));
  if (!m) throw new Error('rule not found: ' + selector);
  return m[1];
}

function stopsAndLabel(body) {
  const bg = body.match(/background:\s*linear-gradient\(([\s\S]*?)\);/);
  const color = body.match(/color:\s*([^;]+);/);
  if (!bg || !color) throw new Error('rule is missing background or color');
  const stops = outerVars(bg[1]);
  assert.equal(stops.length, 3, 'expected three themeable gradient stops, got ' + stops.length);
  return { stops, label: color[1].trim() };
}

const BUTTONS = [
  ['.lav-btn', 'Trust this site'],
  ['.primary', 'Allow once'],
];

for (const [selector, label] of BUTTONS) {
  for (const theme of THEMES) {
    test(`${label} (${selector}) is legible in ${theme.name}`, () => {
      const { stops, label: labelExpr } = stopsAndLabel(rule(css, selector));
      const fg = resolve(labelExpr, theme.vars);
      assert.ok(/^#[0-9a-f]{3,6}$/i.test(fg), `${theme.name}: label resolved to non-hex "${fg}"`);

      const resolved = stops.map((s) => resolve(s, theme.vars));
      for (const [i, bgc] of resolved.entries()) {
        assert.ok(/^#[0-9a-f]{3,6}$/i.test(bgc), `${theme.name}: stop ${i} resolved to non-hex "${bgc}"`);
        const r = contrast(fg, bgc);
        assert.ok(
          r >= 3.0,
          `${theme.name} ${selector}: stop ${i} (${bgc}) vs label ${fg} is ${r.toFixed(2)}:1, needs >= 3.0`
        );
      }
      const mid = contrast(fg, resolved[1]);
      assert.ok(
        mid >= 4.5,
        `${theme.name} ${selector}: mid stop (${resolved[1]}) vs label ${fg} is ${mid.toFixed(2)}:1, needs >= 4.5`
      );
    });
  }
}

// ---- the two surfaces must not drift ---------------------------------------------------

test('prompt.html and styles.css declare the same themeable hooks', () => {
  // The popup window has its own copy of these rules. A theme sets one set of variables, so
  // if the two rules read different ones the same theme renders differently depending on
  // whether the side panel happened to be open.
  for (const selector of ['.lav-btn', '.secondary']) {
    const a = new Set(outerVars(rule(css, selector)).map((v) => splitVar(v)[0]));
    const b = new Set(outerVars(rule(promptHtml, selector)).map((v) => splitVar(v)[0]));
    assert.deepEqual([...a].sort(), [...b].sort(), selector + ' hooks differ between surfaces');
  }
});

test('the light themes supply their own Trust fill', () => {
  // Aegean and Art Deco are the two whose --lav / --purple are dark enough to break the
  // shared default. If either stops overriding, the contrast tests above go red — this just
  // names them so the failure is obvious rather than arithmetic.
  for (const name of ['aegean', 'industria']) {
    const t = THEMES.find((x) => x.name === name);
    assert.ok(t, 'missing theme ' + name);
    for (const v of ['--btn-lav-top', '--btn-lav-mid', '--btn-lav-bot', '--btn-lav-text']) {
      assert.ok(t.vars[v], name + ' should define ' + v);
    }
  }
});

test('the ring is an inset shadow, not a border', () => {
  // The shared button rule sets border: none. A real border on .lav-btn alone would make it
  // 2px taller than the Allow button directly above it.
  const body = rule(css, '.lav-btn');
  assert.ok(!/(^|[^-])border:/.test(body), '.lav-btn must not set a border');
  assert.match(body, /inset 0 0 0 1px var\(--btn-lav-ring/);
});

// ---------------------------------------------------------------------------
// Ink against surfaces
// ---------------------------------------------------------------------------
//
// Added when Aegean's card bottoms were tinted sea-light blue. The card top stays white,
// so the tint made the bottom DARKER, and every ink sitting on a card lost a little
// contrast. That is the same class of change as the .lav-btn bug — a fill moving out from
// under a label that used to be fine — so it needs the same kind of guard.
//
// Two tiers, because the four ink tokens are not one thing:
//
//   --text / --text-2   body copy. Hard AA floor of 4.5:1, met in every theme with a wide
//                       margin (worst is Art Deco --text-2 at 6.03:1).
//
//   --muted / --faint   recorded floors, NOT an AA assertion. Neither clears 4.5:1 in every
//                       theme today: Art Deco --muted is 3.68:1, and --faint runs 2.28–3.53
//                       across all five. Lifting every theme's ink is a design decision and
//                       not a test's call to make, so these record where things stand and
//                       fail on further slippage. The numbers being visible here is half the
//                       point — see the note under FLOORS.

const AA_NORMAL = 4.5;
const INK = ['--text', '--text-2', '--muted', '--faint', '--gold'];
const SURFACES = ['--bg', '--bg-2', '--velvet-1', '--velvet-2'];

// Worst-surface floors as measured. Raise these when a theme's ink improves; do not lower
// one to make a change pass — that is the failure this file exists to make visible.
//
// KNOWN BELOW AA (pre-existing, not introduced by any change here):
//   industria --muted 3.68:1  — secondary body text under the 4.5 floor
//   --faint  in every theme  — 2.30 (industria) to 3.53 (brownstone), except bauhaus and
//                              nixie (4.52, from its cool grays)
// --faint is used for the lowest-emphasis labels; if it ever carries something a user has
// to read, it needs darkening first, per theme.
//
// RESOLVED: industria --gold was 1.67:1 while being a `color:` in 25 rules, and this file
// said it "needs a decision about what Art Deco's accent ink IS". The decision was to
// split the token the way Bauhaus does — the bright metallic #C5A059 is now fill-only
// and pinned into --accent-fill / --fab-bg / --btn-accent-mid / --balloon-bg-hover /
// --glow, and --gold is a deep bronze at 5.23:1. --orange (2.21, @mentions) and --red
// (2.81, 16 rules) were the same defect in the same theme and moved with it.
//
// Note on industria --muted/--faint: they are NOT fixable the way the others were. To
// clear 4.5:1 on --velvet-2 (#DED4C0) a neutral gray has to be about #5A5A5A, which is
// barely lighter than --text-2 (#4a4a4a) — so the cream palette cannot carry a legible
// three-level gray hierarchy at all. That is a surface problem, not an ink problem.
const FLOORS = {
  aegean: { '--muted': 4.55, '--faint': 2.85, '--gold': 6.00 },
  'industria': { '--muted': 3.65, '--faint': 2.30, '--gold': 5.20 },
  brownstone: { '--muted': 6.20, '--faint': 3.50, '--gold': 8.60 },
  // Film Noir went black and white on darker cards (#1e1e1e the lighter one, was #2a2a2a),
  // and --muted and --faint came up (#a0a0a0, #7c7c7c) so the dust on its film could not
  // take them under 4.5 and 3:1. It had the lowest --faint in the set at 2.25; it is now
  // among the best of the dark themes.
  'film-noir': { '--muted': 6.38, '--faint': 3.99, '--gold': 9.16 },
  speakeasy: { '--muted': 5.20, '--faint': 3.00, '--gold': 6.95 },
  bauhaus: { '--muted': 6.00, '--faint': 4.65, '--gold': 4.80 },
  nixie: { '--muted': 7.60, '--faint': 4.50, '--gold': 12.35 },
  // Populuxe clears AA on all four surfaces for all five inks, --faint included. That is
  // a consequence of the ground being white with the cream demoted to a secondary plane,
  // which is the correction for the industria note above: the cream could not carry a
  // three-level hierarchy, so it stopped being the surface that had to.
  // --muted is much darker than the role usually wants (7.32) because it also has to stay
  // legible over the theme's pattern tile, which is far bolder than any other theme's.
  // That is what forced --pending-sub to be set explicitly; see themes/populuxe.css.
  populuxe: { '--muted': 7.32, '--faint': 4.78, '--gold': 4.64 },
  // Cast Iron's floors moved DOWN once, deliberately: a second user-directed pass
  // ("even outlines should be hinted at … avoid white fonts, everything in a dark
  // gray/black tone") demoted every ink and dimmed the surfaces with it. Hierarchy is
  // now carried by step between grays rather than by brightness, and these record the
  // honest new measurements — not a concession snuck past this table. Every ink still
  // clears AA where AA applies (--text 6.99, --text-2 5.57 on the darkest plate).
  'cast-iron': { '--muted': 4.61, '--faint': 2.39, '--gold': 8.83 },
  // Metropolis clears AA on --muted (5.13) without the darkening Populuxe needed, because
  // its ground is soot rather than a mid value — there is room between the surfaces and the
  // ink for a three-level gray hierarchy, which is exactly what the industria note above says
  // a cream palette cannot give you. --faint is 2.85, mid-pack for the dark themes and under
  // AA like all of them; it carries no text a user has to read.
  // --gold is 7.43 as the INK half of a role split made in the theme's first commit rather
  // than retrofitted — the bright brass is --amber/--accent-fill and is a `color:` nowhere,
  // so this number is not at risk from a fill being restyled.
  metropolis: { '--muted': 5.1, '--faint': 2.8, '--gold': 7.4 },
  // Par Avion clears AA on all four surfaces for all five inks, --faint included — the
  // fourth theme to manage it, for the same structural reason Populuxe does: the warm
  // stock is the FIELD and the surface body text sits on is near-white. --faint was
  // #7A6A55 (3.98) before it was darkened one step to buy that.
  'par-avion': { '--muted': 6.32, '--faint': 4.63, '--gold': 6.51 },
  // Werkstätte clears AA on all five inks including --faint, the third theme to do it,
  // and for the same structural reason Populuxe and Par Avion do: the field is a mid
  // value and the surfaces the body text sits on are near-white, so there is room under
  // them before an ink runs out.
  // --gold is 8.79 because it is NOT gold. Getting a real gold to 4.5 on a near-white
  // surface lands it within 8 degrees of hue and zero lightness of Industria's #6B4E1C,
  // with Populuxe's #7E661D beside it — a third of them would have been a third light
  // theme whose accent reads brown. So the accent ink here is a bronze-black and the
  // leaf (#C9A227, 1.86) is a fill with zero `color:` rules, exactly as Industria's
  // --amber is. The one exception is --balance-ink at 3.20, which is 34px and up and
  // therefore answers to the large-text floor; it is a `color:` nowhere else.
  werkstatte: { '--muted': 5.19, '--faint': 4.68, '--gold': 8.79 },
  // Wabi-sabi's worst surface is the lighter card (#22252A), and every ink is measured
  // there. --faint at 3.87 is the best of the dark themes after Nixie, bought by keeping
  // the stoneware cool and dark rather than lifting it toward a mid gray. --gold is the
  // kintsugi at 7.42: it is an ink as well as a fill here, like Speakeasy's.
  'wabi-sabi': { '--muted': 6.00, '--faint': 3.87, '--gold': 7.42 },
  // Ukiyo-e clears AA on all five inks, --faint included, for the Populuxe / Par Avion
  // reason: the graded sky is the field and the cards are near-white. The worst surface
  // is --bg-2, the deeper blue. --gold is the Prussian blue (6.78), and --balance-ink is
  // the same blue.
  'ukiyo-e': { '--muted': 6.14, '--faint': 5.17, '--gold': 6.78 },
  // Constellation's worst surface is the lighter card (#1E1B15). --gold is the engraving
  // gold at 7.73, and it is both the accent ink and the accent fill: the plates it is
  // drawn from have one hue, so the theme does not split the role.
  constellation: { '--muted': 6.40, '--faint': 3.82, '--gold': 7.73 },
  // Mycelium clears AA on all five inks, for the reason the paper themes above do: the
  // loam is the field and the cards are near-white. --gold is the moss (4.64 on the
  // darker paper), the first green accent in the set; the chanterelle is --balance-ink
  // and is a `color:` only at display size.
  mycelium: { '--muted': 6.78, '--faint': 5.50, '--gold': 4.64 },
  // Ben Day's accent is the black plate, so --gold is the body ink's own ratio; the grays
  // are measured on --bg-2, the darker paper, and the dots are held separately in
  // test/theme-svg-assets.test.js.
  'ben-day': { '--muted': 8.94, '--faint': 6.95, '--gold': 16.28 },
  // Jazz Age: ivory on the black stage. --gold is the rose accent ink (the crimson is a
  // fill only, 4.47 on the stage); the worst surface for all three is the lighter card.
  'jazz-age': { '--muted': 8.04, '--faint': 7.47, '--gold': 7.98 },
  // Departures: the board's white and two grays on a black board. Every ink's worst
  // surface is the board itself; the yellow is the accent ink.
  departures: { '--muted': 7.63, '--faint': 6.85, '--gold': 11.21 },
  // Turnstile: the enamel's near-black and two grays on white tile. The worst surface for
  // all three is the shaded tile; the green enamel is the accent ink.
  turnstile: { '--muted': 7.47, '--faint': 6.58, '--gold': 7.94 },
  // Sleepy Hollow: parchment and two mist grays on the indigo night. The worst surface for
  // all three is the lighter card; --gold is the moon's rim, the accent ink, and the
  // pumpkin is a fill only.
  'sleepy-hollow': { '--muted': 7.13, '--faint': 4.39, '--gold': 9.70 },
  // Phantom Bouquet clears AA on all five inks, for the paper themes' reason: linen is the
  // field and the cards are ivory. The worst surface for all three is --bg-2, the deeper
  // linen; --gold is the madder (5.46), and the plum balance is a `color:` only.
  'phantom-bouquet': { '--muted': 6.44, '--faint': 5.23, '--gold': 5.46 },
  // Aurora Borealis: the frost grays and the aurora's mint on the polar night. The worst surface
  // for all three is --velvet-1, the lighter card; --gold is the curtain's glow, the
  // accent ink, and the curtain gradient is a fill only.
  borealis: { '--muted': 6.78, '--faint': 4.27, '--gold': 10.86 },
};

for (const theme of THEMES) {
  test(`body ink clears AA on every surface in ${theme.name}`, () => {
    for (const ink of ['--text', '--text-2']) {
      const fg = resolve('var(' + ink + ')', theme.vars);
      assert.ok(/^#[0-9a-f]{3,6}$/i.test(fg), `${theme.name}: ${ink} resolved to "${fg}"`);
      for (const surface of SURFACES) {
        const bg = resolve('var(' + surface + ')', theme.vars);
        assert.ok(/^#[0-9a-f]{3,6}$/i.test(bg), `${theme.name}: ${surface} resolved to "${bg}"`);
        const r = contrast(fg, bg);
        assert.ok(
          r >= AA_NORMAL,
          `${theme.name}: ${ink} (${fg}) on ${surface} (${bg}) is ${r.toFixed(2)}:1, needs >= ${AA_NORMAL}`
        );
      }
    }
  });

  test(`secondary ink has not slipped in ${theme.name}`, () => {
    const floors = FLOORS[theme.name];
    assert.ok(floors, 'no recorded floors for theme ' + theme.name + ' — add them');
    for (const ink of ['--muted', '--faint', '--gold']) {
      const fg = resolve('var(' + ink + ')', theme.vars);
      const worst = Math.min(
        ...SURFACES.map((s) => contrast(fg, resolve('var(' + s + ')', theme.vars)))
      );
      assert.ok(
        worst >= floors[ink] - 0.005,
        `${theme.name}: ${ink} (${fg}) worst surface is ${worst.toFixed(2)}:1, floor is ${floors[ink]}`
      );
    }
  });
}

test('every theme has recorded floors', () => {
  // A new theme must be measured, not silently skipped.
  for (const theme of THEMES) assert.ok(FLOORS[theme.name], 'missing floors for ' + theme.name);
  for (const name of Object.keys(FLOORS)) {
    assert.ok(THEMES.some((t) => t.name === name), 'floors recorded for missing theme ' + name);
  }
});

test('INK and SURFACES name real tokens in every theme', () => {
  // A typo would make the loops above assert nothing at all.
  for (const theme of THEMES) {
    for (const v of INK.concat(SURFACES)) {
      const c = resolve('var(' + v + ')', theme.vars);
      assert.ok(/^#[0-9a-f]{3,6}$/i.test(c), `${theme.name}: ${v} did not resolve to a hex color`);
    }
  }
});

// ---------------------------------------------------------------------------
// Pending-confirm state
// ---------------------------------------------------------------------------
//
// Reported as unreadable in Art Deco: "Set as active?" / "Tap again to confirm". Two
// separate faults in one component, and neither is visible by reading the CSS.
//
//   .acct-row-pending .acct-row-name   --gold on a gold wash        1.68:1
//   .acct-row-pending .acct-row-npub   --gold-soft, 50% ALPHA       1.30:1
//
// The row's own background is a hardcoded rgba(203, 161, 78, 0.12) — the same wash in
// every theme, subtle over a dark card and subtle over cream, so it was never the problem
// on its own. The problem is gold ink on it, and an alpha token used as ink.
//
// Both text colors are now themeable with the gold as fallback, so the dark themes are
// unchanged and the two light themes supply their own. This checks the composited result,
// which is the only way the alpha fault shows up at all.

// Read out of the rule, not restated. It was a hardcoded rgba(203, 161, 78, 0.12) when
// this test was written and is now rgba(var(--accent-rgb), 0.12) so themes can move it —
// a literal here would have gone on cheerfully testing a gold backdrop that no theme
// renders any more.
const PENDING_WASH = rule(css, '.acct-row-pending').match(/background:\s*([^;]+?)(?:\s*!important)?;/)[1].trim();

for (const theme of THEMES) {
  test(`pending confirm is readable in ${theme.name}`, () => {
    const card = resolve('var(--velvet-1)', theme.vars);
    const wash = flatten(PENDING_WASH, card, theme.vars);

    const title = flatten(rule(css, '.acct-row-pending .acct-row-name').match(/color:\s*([^;]+);/)[1], wash, theme.vars);
    const sub = flatten(rule(css, '.acct-row-pending .acct-row-npub').match(/color:\s*([^;]+);/)[1], wash, theme.vars);

    const tr = contrast(title, wash);
    const sr = contrast(sub, wash);
    assert.ok(tr >= AA_NORMAL, `${theme.name}: pending title (${title}) on ${wash} is ${tr.toFixed(2)}:1, needs >= ${AA_NORMAL}`);
    assert.ok(sr >= AA_NORMAL, `${theme.name}: pending sub (${sub}) on ${wash} is ${sr.toFixed(2)}:1, needs >= ${AA_NORMAL}`);

    // The sub-label must stay the quieter of the two, or the fix has flattened the
    // hierarchy the color was carrying in the first place.
    assert.ok(sr <= tr, `${theme.name}: pending sub (${sr.toFixed(2)}) should not out-contrast the title (${tr.toFixed(2)})`);
  });

  test(`the item-row pending sub-label is readable in ${theme.name}`, () => {
    // Same label on the settings-style rows, which have no wash — it sits on the card.
    const expr = rule(css, '.item.item-pending .item-sub').match(/color:\s*([^;]+);/)[1];
    for (const surface of ['--velvet-1', '--velvet-2']) {
      const bg = resolve('var(' + surface + ')', theme.vars);
      const fg = flatten(expr, bg, theme.vars);
      const r = contrast(fg, bg);
      assert.ok(r >= AA_NORMAL, `${theme.name}: item pending sub (${fg}) on ${surface} (${bg}) is ${r.toFixed(2)}:1, needs >= ${AA_NORMAL}`);
    }
  });
}

test('no text color anywhere resolves to a translucent token', () => {
  // The root cause, stated directly. --gold-soft and friends are border/shadow tokens; a
  // `color:` that lands on one inherits the surface behind it and cannot be reasoned about
  // from the declaration alone. Scanning all of styles.css rather than the two known rules,
  // because the next one will be somewhere else.
  const offenders = [];
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selector = m[1].trim().split('\n').pop().trim();
    for (const d of m[2].matchAll(/(?:^|;)\s*color:\s*([^;]+)/g)) {
      for (const theme of THEMES) {
        const v = resolveRaw(d[1].trim(), theme.vars);
        if (/^rgba\(/.test(String(v)) && !/,\s*1\s*\)$/.test(String(v))) {
          offenders.push(`${selector} -> ${d[1].trim()} = ${v} (${theme.name})`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], 'translucent text colors:\n  ' + offenders.join('\n  '));
});

// ---------------------------------------------------------------------------
// Accent plumbing
// ---------------------------------------------------------------------------

test('Aegean drives its accent washes off its own palette, not the gold literal', () => {
  // The two have to move together. Recoloring --gold alone gave the reported screenshot:
  // a cobalt check mark sitting on a Speakeasy-gold row highlight, because the wash was a
  // hardcoded literal that no theme could reach.
  const t = THEMES.find((x) => x.name === 'aegean');
  assert.ok(t, 'missing aegean');
  const wash = String(resolveRaw('var(--accent-rgb)', t.vars)).replace(/\s/g, '');
  const border = String(resolveRaw('var(--border-rgb)', t.vars)).replace(/\s/g, '');
  assert.ok(t.vars['--accent-rgb'], 'aegean must set --accent-rgb or its washes stay gold');
  assert.equal(wash, border, 'aegean --accent-rgb should follow its own cobalt --border-rgb');
  assert.equal(
    resolve('var(--gold)', t.vars),
    resolve('var(--purple)', t.vars),
    'aegean --gold should be its cobalt accent, not a metallic'
  );
});

test('the relax countdown keeps amber, whatever a theme does to --gold', () => {
  // Green -> amber is a traffic light. Aegean's --gold is cobalt now, and this rule read
  // --gold, so the "under a minute left" warning turned blue and the progression stopped
  // meaning anything. --amber is metallic in every theme; --gold is not.
  //
  // The rule is now themeable (--relax-dot-low) because the shared defaults are tuned for
  // a dark surface and vanish on a light one — see the dot test below. The fallback still
  // has to be --amber so the dark themes are unaffected, and no theme may point the token
  // at its --gold, which is the original defect one indirection further out.
  const body = rule(css, '.relax-status-dot.low');
  assert.match(body, /background: var\(--relax-dot-low, var\(--amber\)\)/, 'must fall back to --amber');
  assert.ok(!/var\(--gold\)/.test(body), 'must not read --gold');

  for (const theme of THEMES) {
    if (!theme.vars['--relax-dot-low']) continue;
    const low = resolve('var(--relax-dot-low)', theme.vars);
    const gold = resolve('var(--gold)', theme.vars);
    assert.notEqual(
      low.toLowerCase(),
      gold.toLowerCase(),
      `${theme.name}: --relax-dot-low resolved to --gold (${low}) — the traffic light stops meaning anything`
    );
  }
});

test('both relax countdown dots are visible on every theme status bar', () => {
  // The reported bug: the dot defaults (#4ade80 and --amber) are tuned for a dark
  // surface and measured 1.28-1.74:1 on the three light themes' status bars. A dot is a
  // non-text indicator, so the bar is WCAG 1.4.11's 3.0:1, not 4.5.
  //
  // The status bar is linear-gradient(--velvet-1 -> --velvet-2), so both stops count —
  // the dot sits at the top but the pulse ring reaches the lower one.
  const okBody = rule(css, '.relax-status-dot');
  const lowBody = rule(css, '.relax-status-dot.low');
  const okDefault = /var\(--relax-dot-ok, (#[0-9a-f]{3,6})\)/i.exec(okBody);
  assert.ok(okDefault, '.relax-status-dot must read --relax-dot-ok with a literal fallback');

  for (const theme of THEMES) {
    const ok = theme.vars['--relax-dot-ok']
      ? resolve('var(--relax-dot-ok)', theme.vars)
      : okDefault[1];
    const low = theme.vars['--relax-dot-low']
      ? resolve('var(--relax-dot-low)', theme.vars)
      : resolve('var(--amber)', theme.vars);

    for (const [name, fg] of [['ok', ok], ['low', low]]) {
      assert.ok(/^#[0-9a-f]{3,6}$/i.test(fg), `${theme.name}: ${name} dot resolved to "${fg}"`);
      for (const surface of ['--velvet-1', '--velvet-2']) {
        const bg = resolve('var(' + surface + ')', theme.vars);
        const r = contrast(fg, bg);
        assert.ok(
          r >= 3.0,
          `${theme.name}: ${name} dot (${fg}) on ${surface} (${bg}) is ${r.toFixed(2)}:1, needs >= 3.0`
        );
      }
    }
  }
  // Guard the rule that made lowBody themeable in the first place.
  assert.match(lowBody, /--relax-glow: color-mix/, 'the .low glow must follow its dot color');
});

test('every theme declares a color-scheme, and it matches the theme', () => {
  // The UA draws checkboxes, radios, scrollbars and select popups from color-scheme, not
  // from anything in the palette. styles.css sets `dark` at :root because most of the set
  // is dark, so a LIGHT theme that forgets to say otherwise inherits it and gets Chrome's
  // dark form controls on pale paper. Werkstätte shipped that way: one solid black
  // checkbox in an otherwise light theme, and nothing in the palette could explain it.
  //
  // Reads the light/dark split from sidepanel.js rather than a list here, so registering
  // a theme stays one edit and this cannot drift out of step with the app.
  // LIGHT_THEMES moved to composer-core.js when the expanded composer page needed it:
  // it decides which cut of the logo and the avatar placeholder a theme wants, and a
  // second copy would be one more place to forget a new theme.
  const panel = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
  const m = panel.match(/const LIGHT_THEMES = new Set\(\[([^\]]*)\]\)/);
  assert.ok(m, 'could not read LIGHT_THEMES from composer-core.js');
  const light = new Set(m[1].match(/'([a-z-]+)'/g).map((q) => q.replace(/'/g, '')));

  for (const theme of THEMES) {
    // Comments stripped first. The prose explaining this rule in werkstatte.css quotes
    // `color-scheme: dark` while describing what :root does, and matching that instead of
    // the declaration made this test fail on the very file it had just fixed.
    const src = fs
      .readFileSync(path.join(ROOT, 'themes', theme.name + '.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const decl = src.match(/color-scheme:\s*(light|dark)/);
    assert.ok(
      decl,
      `${theme.name}.css declares no color-scheme, so it inherits :root's \`dark\` and the ` +
      'UA will draw its form controls dark — wrong for a light theme, and invisible in ' +
      'any review that does not open a checkbox.'
    );
    const want = light.has(theme.name) ? 'light' : 'dark';
    assert.equal(
      decl[1], want,
      `${theme.name} is registered as a ${want} theme but declares color-scheme: ${decl[1]}`
    );
  }
});

test('the add-account plus is visible on its own disc in every theme', () => {
  // The reported bug: the disc reads var(--purple) and the plus inside it was a hardcoded
  // #2a1257 — Speakeasy's ink. It works where --purple is a light lavender and vanishes
  // everywhere else; six of twelve themes had it between 1.18 and 2.20:1 against their own
  // disc. A plus in a circle is a non-text indicator, so the floor is WCAG 1.4.11's 3.0,
  // not 4.5.
  //
  // This is the third instance of one shape — a fill that is themeable with a mark on it
  // that is not — after the relax dots above and the End discs. The pattern to look for
  // when adding any control: if the background reads a token and the foreground is a
  // literal, it has only been checked against whichever theme the author had open.
  const body = rule(css, '.add-account-badge');
  const fallback = /color:\s*var\(--add-badge-ink,\s*(#[0-9a-f]{3,6})\)/i.exec(body);
  assert.ok(
    fallback,
    '.add-account-badge must read --add-badge-ink with a literal fallback, so a theme can ' +
    'override the glyph without the shared sheet losing its default'
  );

  for (const theme of THEMES) {
    const disc = resolve('var(--purple)', theme.vars);
    const ink = theme.vars['--add-badge-ink']
      ? resolve('var(--add-badge-ink)', theme.vars)
      : fallback[1];
    assert.ok(/^#[0-9a-f]{3,6}$/i.test(disc), `${theme.name}: disc resolved to "${disc}"`);
    assert.ok(/^#[0-9a-f]{3,6}$/i.test(ink), `${theme.name}: glyph resolved to "${ink}"`);
    const r = contrast(ink, disc);
    assert.ok(
      r >= 3.0,
      `${theme.name}: the add-account plus (${ink}) on its disc (${disc}) is ` +
      `${r.toFixed(2)}:1, needs >= 3.0. Set --add-badge-ink in this theme.`
    );
  }
});

// The disc also has a hover state, and it changes the fill out from under the glyph.
test('the plus survives the add-account hover fill', () => {
  const hover = rule(css, '.add-account-link:hover .add-account-badge');
  assert.match(hover, /background:\s*var\(--lav\)/, 'hover should swap the disc to --lav');
  const body = rule(css, '.add-account-badge');
  const fallback = /color:\s*var\(--add-badge-ink,\s*(#[0-9a-f]{3,6})\)/i.exec(body)[1];
  for (const theme of THEMES) {
    const disc = resolve('var(--lav)', theme.vars);
    const ink = theme.vars['--add-badge-ink']
      ? resolve('var(--add-badge-ink)', theme.vars)
      : fallback;
    const r = contrast(ink, disc);
    assert.ok(
      r >= 3.0,
      `${theme.name}: on hover the plus (${ink}) sits on --lav (${disc}) at ${r.toFixed(2)}:1`
    );
  }
});

test('accent pills survive a themed --gold', () => {
  // Their gradient hardcodes gold at the first and last stop with --gold in the middle,
  // so a theme that recolors --gold alone gets gold-cobalt-gold.
  for (const selector of ['.reload-banner-btn', '.host-perm-grant-btn']) {
    const body = rule(css, selector);
    assert.match(body, /var\(--btn-accent-mid/, selector + ' mid stop must be themeable');
    assert.match(body, /var\(--btn-accent-top/, selector + ' top stop must be themeable');
    assert.match(body, /var\(--btn-accent-bot/, selector + ' bottom stop must be themeable');
    assert.match(body, /color: var\(--btn-accent-text/, selector + ' label must be themeable');
  }
});

test('no stray Speakeasy gold is baked into a themed value', () => {
  // 15 rules hardcoded rgba(203, 161, 78, x) for accent washes, so a theme could recolor
  // --gold and still show Speakeasy's gold everywhere a wash appeared — which is what the
  // Aegean account list was doing. They read --accent-rgb now. What may still be literal:
  //   - the :root defaults themselves
  //   - a var(--x, <literal>) fallback, which a theme overrides by setting --x
  //   - the relax-glow amber, which is semantic and must not follow the theme
  const offenders = [];
  css.split('\n').forEach((line, i) => {
    if (!line.includes('rgba(203, 161, 78')) return;
    if (/^\s*--[a-z-]+:/.test(line)) return;            // a :root default
    if (/var\(--[a-z-]+,\s*rgba\(203/.test(line)) return; // themeable via its own token
    if (line.includes('--relax-glow')) return;          // semantic amber
    offenders.push(i + 1 + ': ' + line.trim());
  });
  assert.deepEqual(offenders, [], 'unthemeable gold literals:\n  ' + offenders.join('\n  '));
});

// ---------------------------------------------------------------------------
// Renamed themes
// ---------------------------------------------------------------------------
//
// Art Deco was rebranded to Industria once Metropolis made "Art Deco" the one theme
// named after a category rather than a thing. The stored value in
// sidecar_settings.theme is never rewritten, so vaults that chose it before the rename
// still hold 'art-deco' — every document that reads the setting has to map it, or those
// users silently fall back to Speakeasy on their next unlock.
//
// This pins the alias in all three readers at once. They are three separate documents
// with no module system between them, which is exactly the shape of thing that gets
// fixed in two places out of three.

test('a stored art-deco maps to industria in every document that reads the setting', () => {
  for (const file of ['sidepanel.js', 'prompt.js', 'content.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(
      src,
      /THEME_ALIASES\s*=\s*\{[^}]*'art-deco'\s*:\s*'industria'/,
      `${file} must alias the pre-rename theme id, or its users fall back to Speakeasy`
    );
  }
});

test('nothing still ships the old id as a live theme', () => {
  // The alias table is the only place 'art-deco' may appear in a code path. Judged per
  // LINE rather than by a window of surrounding characters: the first version of this
  // test scanned 120 chars back for the word "renamed" and failed on the very comment
  // explaining the alias, which is a test measuring its own prose rather than the code.
  //
  // The STYLESHEETS are scanned too, and that is not padding: the rebrand renamed the
  // file and every selector in it, and a rule added to art-deco.css on main while this
  // branch was away rebased in still carrying the old attribute. A selector nothing
  // matches fails silently — the theme just quietly gets the shared default back, which
  // for that rule was the unreadable End disc the rule existed to fix.
  const files = ['sidepanel.js', 'prompt.js', 'content.js', 'sidepanel.html'].concat(
    fs.readdirSync(path.join(ROOT, 'themes'))
      .filter((f) => f.endsWith('.css'))
      .map((f) => `themes/${f}`)
  );
  for (const file of files) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    src.split('\n').forEach((line, i) => {
      if (!line.includes('art-deco')) return;
      const isComment = /^\s*(\/\/|\*|<!--|\/\*)/.test(line);
      const isAlias = line.includes('THEME_ALIASES') || /'art-deco'\s*:\s*'industria'/.test(line);
      assert.ok(
        isComment || isAlias,
        `${file}:${i + 1} — a live 'art-deco' reference outside the alias table: ${line.trim()}`
      );
    });
  }
});

// ---------------------------------------------------------------------------------
// The picker is a SPECIMEN, and a theme must not reach into it.
//
// Every card in the theme picker carries its own data-theme so it renders as the theme
// it offers, whatever theme you are currently in. That makes two scopes look alike and
// mean opposite things:
//
//   [data-theme="x"] .theme-card    "while X is the active theme, all twelve cards"
//   .theme-card[data-theme="x"]     "X's own card, always"
//
// Werkstätte shipped the first form for its square corners and its label ink, which
// squared and re-inked all eleven other cards the moment it was selected — and left its
// own card rounded and wrongly inked whenever it was not. The picker silently stopped
// being a preview of anything.
//
// The same trap catches a blanket element selector, because a card IS a button:
// `[data-theme="x"] button` matches all twelve.
test('no theme reaches into another theme\'s picker card', () => {
  for (const file of fs.readdirSync(path.join(ROOT, 'themes')).filter((f) => f.endsWith('.css'))) {
    const src = fs.readFileSync(path.join(ROOT, 'themes', file), 'utf8');
    // Comments carry these selectors as prose — this file's own note does — so strip them.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const line of code.split('\n')) {
      const sel = line.split('{')[0];
      // Two forms are already safe and must not be flagged:
      //   .theme-card[data-theme="x"]  further qualifies the card by its OWN theme, so it
      //                                cannot reach another one (cast-iron.css does this)
      //   .theme-card.active           can only be the active theme's own card, since
      //                                that is what "active" means here — the gallery
      //                                marks the theme the panel is wearing
      //                                (paintThemePicker in sidepanel.js)
      // A universal selector reaches every card in the picker exactly as `button` does,
      // and is the broader mistake of the two.
      const m = sel.match(
        /\[data-theme="([a-z-]+)"\]\s+(?:\.theme-card(?!\[data-theme|\.active)|button(?!\s*:not\(\.theme-card\))|\*(?!\s*:not\(\.theme-card\)))/
      );
      if (!m) continue;
      assert.fail(
        `${file}: \`${sel.trim()}\` applies while ${m[1]} is ACTIVE, so it hits every ` +
        `card in the picker, not just ${m[1]}'s. Use \`.theme-card[data-theme="${m[1]}"]\` ` +
        `for a theme's own card, or \`button:not(.theme-card)\` for a blanket button rule.`
      );
    }
  }
});

// ---------------------------------------------------------------------------------
// The direction badge on a transaction row, when the row has a profile picture.
//
// It is a 15px disc with a 9px arrow in it, and the arrow was hardcoded #fff while the
// fill comes from --success — a token that runs from #6ee7a8 in Speakeasy to #1F6B3F in
// Bauhaus. On the light end that measured 1.54:1, which is a white arrow on mint: the
// shape is simply not there. Reported against Speakeasy.
//
// 3:1 is the WCAG floor for a graphical object, and this one is 9px of stroke, so the bar
// here is 4.5 — the same reasoning the .lav-btn tests above use for a small label.
test('THE SEND/RECEIVE ARROW IS LEGIBLE ON ITS DISC IN EVERY THEME', () => {
  const rootSuccess = rootVars['--success'];
  const rootInk = rootVars['--success-ink'];
  assert.ok(rootInk, ':root must carry a --success-ink default for themes that do not set one');

  for (const t of THEMES) {
    const fill = t.vars['--success'] || rootSuccess;
    const ink = t.vars['--success-ink'] || rootInk;
    const r = contrast(resolve(ink, t.vars), resolve(fill, t.vars));
    assert.ok(
      r >= 4.5,
      `${t.name}: the arrow (${ink}) on its disc (${fill}) is ${r.toFixed(2)}:1. ` +
      `A 9px glyph needs 4.5 — set --success-ink beside this theme's --success ` +
      `(#fff on a dark green, #0a1410 on a light one).`
    );
  }
});

test('the badge takes its ink from the token, not from white', () => {
  // The whole point: one hardcoded colour cannot serve twelve fills. If this rule goes
  // back to #fff, the test above still passes — it reads the token, not the rule.
  const rule = css.match(/\.tx-icon\.in \.tx-dir \{[^}]*\}/);
  assert.ok(rule, '.tx-icon.in .tx-dir moved');
  assert.match(rule[0], /color: var\(--success-ink/, 'the arrow ink is hardcoded again');
  assert.match(rule[0], /background: var\(--success\)/, 'the disc no longer follows the theme');
});

// ---------------------------------------------------------------------------------
// The caret on a select.
//
// It used to be the platform's, which inked it from `color` and so followed every
// theme for free. It is ours now: styles.css sets `appearance: none` so the caret
// can sit at the same 13px inset the text starts from, instead of the 5px from the
// right edge the platform chose. The cost of owning it is this test: an SVG in a
// data URI cannot read a custom property, so the ink is baked in, and there are two
// of them, light-on-dark and dark-on-light. A theme picks one. A white caret on
// Bauhaus's white field is a caret that isn't there.
//
// Floor is the 4.5 the tx arrow above argues for, for the same reason and more so:
// this is a 1.7px stroke, thinner than that 9px glyph.
function caretInk(token) {
  const url = rootVars[token];
  assert.ok(url, token + ' is not declared in :root');
  const stroke = url.match(/stroke='%23([0-9a-fA-F]{6})'/);
  const alpha = url.match(/stroke-opacity='([.\d]+)'/);
  assert.ok(stroke && alpha, token + ' no longer carries a stroke color and opacity');
  return { hex: '#' + stroke[1], alpha: Number(alpha[1]) };
}

// The caret is translucent so it reads as a caret rather than a glyph; measure what
// it actually becomes over the field, not the color it was written as.
function over(ink, backdrop) {
  const bg = toRgb(backdrop);
  return hex(toRgb(ink.hex).map((c, k) => ink.alpha * c + (1 - ink.alpha) * bg[k]));
}

// A field is usually a gradient, so every stop has to hold, not just the average.
function stopsOf(expr, themeVars) {
  const v = String(resolveRaw(expr, themeVars)).trim();
  const open = v.indexOf('(');
  if (!/^linear-gradient/.test(v)) return [v];
  const inner = v.slice(open + 1, matchParen(v, open));
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of inner) {
    if (ch === '(') { depth++; cur += ch; }
    else if (ch === ')') { depth--; cur += ch; }
    else if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  parts.push(cur.trim());
  return parts
    .filter((p) => !/^(to |[\d.]+deg$)/.test(p))          // the direction, not a color
    .map((p) => p.replace(/\s+-?[\d.]+%$/, '').trim());   // a stop's position, not its color
}

// What the select is actually filled with: a theme that repaints it says so beside
// the caret layer (test/select-caret.test.js makes sure the layer is there); every
// other theme gets the base rule, which is --input-bg over the shared fallback.
const BASE_FILL = (() => {
  const rule = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/\nselect \{([\s\S]*?)\n\}/);
  assert.ok(rule, 'the bare `select` rule moved');
  const bg = rule[1].match(/background:\s*var\(--select-caret\) var\(--select-caret-geo\)\s*,\s*([\s\S]*?);/);
  assert.ok(bg, 'the select rule no longer paints a caret over a fill');
  return bg[1].trim();
})();

for (const t of THEMES) {
  test('the caret on a ' + t.name + ' select is a caret you can see', () => {
    const picked = (t.vars['--select-caret'] || rootVars['--select-caret']).match(/var\((--select-caret-on-\w+)\)/);
    assert.ok(picked, t.name + ' sets --select-caret to something other than one of the two inks');
    const ink = caretInk(picked[1]);

    const src = fs.readFileSync(path.join(ROOT, 'themes', t.name + '.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const own = src.match(/\[data-theme="[^"]+"\] select \{[^}]*background:\s*var\(--select-caret\)[^,]*,\s*([^;]+);/);
    const backdrop = resolve(t.vars['--bg-2'] || t.vars['--bg'], t.vars);

    for (const stop of stopsOf(own ? own[1].trim() : BASE_FILL, t.vars)) {
      const field = flatten(stop, backdrop, t.vars);
      const r = contrast(over(ink, field), field);
      assert.ok(
        r >= 4.5,
        `${t.name}: the caret (${picked[1]}) on its field (${stop} → ${field}) is ${r.toFixed(2)}:1. ` +
        `A 1.7px stroke needs 4.5. A light theme sets ` +
        `--select-caret: var(--select-caret-on-light) beside its --success-ink.`
      );
    }
  });
}
// The padlock on an encrypt approval.
//
// The line showing what an app is asking to seal (#305) was first drawn with the whole
// value in --success, on the reporter's own suggestion of "a different font color (such
// as green)". Measured across the twelve themes, that is 3.42:1 on Industria's card: fine
// for a mark, under the floor for a sentence. --success is a FILL token, sized for discs
// and chips, and it was never an ink.
//
// So the color moved to the padlock and the words kept the card's own text color, which
// the INK/SURFACES pass above already guards. A glyph is a graphical object, so 3.0 is
// its bar, and this checks it against both ends of the card's gradient.
test('THE SEALED PADLOCK IS VISIBLE ON EVERY CARD', () => {
  const rootSuccess = rootVars['--success'];
  for (const t of THEMES) {
    const ink = resolve(t.vars['--success'] || rootSuccess, t.vars);
    for (const stop of ['--velvet-1', '--velvet-2']) {
      const card = resolve(t.vars[stop] || rootVars[stop], t.vars);
      const r = contrast(ink, card);
      assert.ok(
        r >= 3,
        `${t.name}: the padlock (${ink}) on the approval card (${card}) is ${r.toFixed(2)}:1, under 3.`
      );
    }
  }
});

test('the sealed VALUE takes no color of its own', () => {
  // The words are prose on a card and must stay on the ink the theme guarantees. If a
  // color creeps back onto the value, it needs a 4.5 check of its own, and --success
  // cannot pass one.
  for (const [name, sheet] of [['styles.css', css], ['prompt.html', promptHtml]]) {
    const rule = sheet.match(/\.card \.row\.sealed span:last-child \{[^}]*\}/);
    assert.equal(rule, null, name + ' colors the sealed text directly again');
    assert.match(
      sheet,
      /\.card \.row\.sealed \.sealed-val > span:first-child::before \{[^}]*color: var\(--success\)/,
      name + ' lost the padlock color'
    );
  }
});

// ---------------------------------------------------------------------------------
// The "✓ ALT" chip on a composer thumbnail.
//
// This one is different from every case above, and that is why it was missed. The chip
// carries its OWN near-black backdrop so it can sit on an arbitrary photograph, which
// means the theme's accent is being asked to read against near-black rather than
// against the theme's own surface. --lav is the lighter half of each palette's pair,
// true in the dark themes and false in the daylight ones, so the described state was
// #1B4C8C on near-black in Par Avion: 1.02:1, which is not dim, it is gone. Seven of
// the twelve were under 3:1 and nothing caught it, because every value involved was
// individually correct.
//
// The chip is 10px/600, well under WCAG large text, so the bar is 4.5:1. Measured over
// a WHITE photograph, the worst case for a dark ink, since the backdrop is translucent
// and the image underneath is not ours to choose.

// color-mix(in srgb, <color> <pct>%, <color>), enough of it for the one call site.
// sRGB is a straight channel average at these alphas, no premultiplication to undo.
function colorMix(expr, themeVars) {
  const m = String(expr).trim().match(/^color-mix\(in srgb,\s*([\s\S]+)\)$/);
  if (!m) return resolve(expr, themeVars);
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of m[1]) {
    if (ch === '(') { depth++; cur += ch; }
    else if (ch === ')') { depth--; cur += ch; }
    else if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  parts.push(cur.trim());
  assert.equal(parts.length, 2, 'color-mix with more than two colors: ' + expr);

  const weights = [];
  const colors = parts.map((p) => {
    const pm = p.match(/\s(\d+(?:\.\d+)?)%$/);
    weights.push(pm ? Number(pm[1]) / 100 : null);
    return resolve(pm ? p.slice(0, pm.index) : p, themeVars);
  });
  // One stated percentage means the other takes the remainder, which is the form used here.
  const w0 = weights[0] != null ? weights[0] : 1 - weights[1];
  const [a, b] = colors.map(toRgb);
  return hex(a.map((c, i) => c * w0 + b[i] * (1 - w0)));
}

test('THE DESCRIBED-ALT CHIP IS LEGIBLE ON ITS OWN BACKDROP IN EVERY THEME', () => {
  const chip = rule(css, '.compose-thumb-alt');
  const bg = chip.match(/background:\s*([^;]+);/);
  assert.ok(bg, '.compose-thumb-alt lost its own backdrop, so it now depends on the photo');

  const described = css.match(/\.compose-thumb-alt\.has-alt \{[^}]*color:\s*([^;]+);/);
  assert.ok(described, '.compose-thumb-alt.has-alt moved');

  for (const t of THEMES) {
    // Worst case: a white image under a translucent pill.
    const pill = flatten(bg[1], '#ffffff', t.vars);
    const ink = colorMix(described[1], t.vars);
    const r = contrast(ink, pill);
    assert.ok(
      r >= 4.5,
      `${t.name}: the ✓ ALT label (${ink}, from --lav ${t.vars['--lav']}) on its own ` +
      `chip (${pill} over a white photo) is ${r.toFixed(2)}:1, and needs 4.5. ` +
      `Lift the accent further toward white, or give the chip more backdrop.`
    );
  }
});

test('the undescribed chip stays white, so only the accent state is themed', () => {
  // The two states sit side by side in one strip, and the difference between them is
  // the whole affordance. If both go to the accent there is nothing to read at a glance.
  const chip = rule(css, '.compose-thumb-alt');
  assert.match(chip, /color:\s*#fff\b/, 'the + ALT chip no longer has a fixed light label');
});

// THE UPDATE CARD IS TINTED FROM THE THEME, NOT FROM SPEAKEASY. Its frame and fill were
// written as rgba(167, 139, 250, …), the default lavender, so every theme showed a purple
// card with its own --lav text on it. Both now mix from --lav, and the text has to clear
// 4.5:1 on that fill over every surface the card can sit on.
test('THE UPDATE CARD TAKES ITS TINT FROM EACH THEME, AND ITS TEXT READS ON IT', () => {
  const body = rule(css, '.version-card');
  assert.doesNotMatch(body, /rgba?\(\s*\d/, 'a color literal is back in .version-card');
  assert.match(body, /background: color-mix\(in srgb, var\(--news\) 8%, transparent\);/);
  assert.match(body, /border-color: color-mix\(in srgb, var\(--news\) 35%, transparent\);/);
  // The text: --lav a quarter of the way to --text, since --lav alone is not an ink.
  const textRule = rule(css, '.version-card .switch-tip-link');
  assert.match(textRule, /color: var\(--news-ink\);/);
  const mix = (a, b, t) => hex(toRgb(a).map((c, i) => c * (1 - t) + toRgb(b)[i] * t));
  const failures = [];
  for (const theme of THEMES) {
    const lav = resolve('var(--lav)', theme.vars);
    const text = resolve('var(--text)', theme.vars);
    if (!/^#[0-9a-f]{3,6}$/i.test(lav || '')) { failures.push(theme.name + ': --lav is ' + lav); continue; }
    // Every theme names both. The usual ink is --lav a quarter of the way to --text,
    // written as that color-mix; a theme with its own card color names a plain ink.
    const news = resolve(theme.vars['--news'] || 'var(--lav)', theme.vars);
    const rawInk = String(theme.vars['--news-ink'] || '');
    const ink = /^color-mix\(in srgb, var\(--lav\) 75%, var\(--text\)\)$/.test(rawInk)
      ? mix(lav, text, 0.25)
      : resolve(rawInk, theme.vars);
    if (!/^#[0-9a-f]{3,6}$/i.test(ink || '') || !/^#[0-9a-f]{3,6}$/i.test(news || '')) {
      failures.push(theme.name + ': --news ' + news + ' / --news-ink ' + ink + ' do not resolve to colors');
      continue;
    }
    for (const surface of SURFACES) {
      const under = resolve('var(' + surface + ')', theme.vars);
      if (!/^#[0-9a-f]{3,6}$/i.test(under || '')) continue;
      const fill = mix(under, news, 0.08);
      const ratio = contrast(ink, fill);
      if (ratio < 4.5) failures.push(theme.name + ' on ' + surface + ': ' + ratio.toFixed(2));
    }
  }
  assert.deepEqual(failures, [], 'the card\'s --lav text is too faint on its own tint');
});

test('EVERY THEME DECLARES THE UPDATE CARD\'S COLORS', () => {
  // --news and --news-ink, even where they only point at --lav: a new theme should meet
  // the question on its checklist, not inherit Speakeasy's answer without looking.
  const missing = THEMES.filter((t) => !t.vars['--news'] || !t.vars['--news-ink']).map((t) => t.name);
  assert.deepEqual(missing, []);
});

test('the compose FAB draft dot clears 3:1 on --bg and separates from the FAB in every theme', () => {
  // The dot sits right on the compose FAB's rim with a 2px --bg cutout ring: if its fill
  // matches --fab-bg (Departures yellow-on-yellow, Jazz Age red-on-red, Film Noir silver-
  // on-silver) it blends into the button, and if it is too light on a light ground
  // (Ukiyo-e's yellow-green --badge-bg on washi paper: 1.35:1) its outer arc disappears.
  const body = rule(css, '.fab-drafts-dot');
  assert.match(body, /background:\s*var\(--fab-dot-bg,\s*var\(--badge-bg,\s*var\(--orange\)\)\)/);
  const fabRule = rule(css, '.fab');
  const fabDefault = /background:\s*var\(--fab-bg,\s*([^;]+)\)/.exec(fabRule);
  assert.ok(fabDefault, '.fab must declare --fab-bg fallback');

  const rgbDist = (a, b) => {
    const [r1, g1, b1] = toRgb(a);
    const [r2, g2, b2] = toRgb(b);
    return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
  };

  for (const theme of THEMES) {
    // Cast Iron repaints .fab-drafts-dot directly with its metallic die gradient.
    const dotHex = theme.name === 'cast-iron'
      ? '#948c79'
      : resolve(theme.vars['--fab-dot-bg'] || theme.vars['--badge-bg'] || theme.vars['--orange'], theme.vars);
    const bgHex = resolve('var(--bg)', theme.vars);
    const bgRatio = contrast(dotHex, bgHex);
    assert.ok(
      bgRatio >= 3.0,
      `${theme.name}: FAB draft dot (${dotHex}) on --bg (${bgHex}) is ${bgRatio.toFixed(2)}:1, needs >= 3.0`
    );

    const fabRaw = theme.vars['--fab-bg'] || fabDefault[1];
    const fabStops = stopsOf(fabRaw, theme.vars)
      .map((s) => resolve(s, theme.vars))
      .filter((s) => /^#[0-9a-f]{3,6}$/i.test(s || ''));
    assert.ok(fabStops.length > 0, `${theme.name}: could not resolve --fab-bg stops (${fabRaw})`);
    const minDist = Math.min(...fabStops.map((s) => rgbDist(dotHex, s)));
    assert.ok(
      minDist >= 60,
      `${theme.name}: FAB draft dot (${dotHex}) is too close to --fab-bg (${fabStops.join(', ')}, min RGB dist ${minDist.toFixed(1)})`
    );
  }
});
