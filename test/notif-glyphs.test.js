'use strict';

// Notification marks: bundled SVG for the kind, the sender's own emoji for a reaction.
//
// Emoji are rendered by the OS. They carry their own colors, so they ignore the theme,
// and they differ between platforms — the same notification is a flat glyph on one
// machine and a glossy 3D badge on another. The zap had already moved for this reason
// (boltIcon, because ⚡ washed out on light themes); repost and reply had not.
//
// The line that matters: a REACTION's emoji is CONTENT. If someone reacts 🎉, replacing
// it with a generic heart loses what they said. Only the marks Sidecar chooses for
// itself become icons.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { withI18n } = require('./helpers/i18n.js');

const ROOT = path.join(__dirname, '..');
// composer-core.js is loaded beside the panel: the DOM toolkit moved there so the
// expanded composer page could share it rather than keep a second copy of 55 icons.
// Both files are the panel's source as far as these assertions are concerned.
const source = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8') +
  '\n' + fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');

function lift(decl) {
  const at = source.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl);
  const open = source.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(at, i + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}

const ctx = {
  console, JSON, Number, Math, String, parseInt,
  WEB_COMMENT_KIND: 1111,
  // notifLabel branches on this for a poll vote. Pinned to the literal rather than
  // lifted, the same way WEB_COMMENT_KIND above is: if the panel ever changes the
  // number, the constant here stops matching and the poll test below says so.
  POLL_RESPONSE_KIND: 1018,
  fmtSats: (n) => Math.round(n).toLocaleString('en-US'),
  // What strayReplyToOwnComment reads; empty, so a kind 1 keeps its ordinary label.
  _ownCommentIds: new Map(), _noteCache: new Map(),
};
withI18n(ctx); // notification labels go through t() and tn()
vm.createContext(ctx);
vm.runInContext(
  [
    source.match(/const BOLT11_MSAT = \{[^}]*\};/)[0],
    lift('function msatsFromBolt11('),
    lift('function zapAmountText('),
    lift('function zapMsats('),
    // notifLabel's kind:7 branch delegates here, so the resolver goes into the context
    // beside it.
    source.match(/  const isZapThanks = [^\n]*\n/)[0],
    lift('function reactionDisplay('),
    lift('function strayReplyToOwnComment('),
    lift('function notifLabel('),
    'globalThis.notifLabel = notifLabel;',
  ].join('\n'),
  ctx
);
const { notifLabel } = ctx;

const ev = (kind, over = {}) => Object.assign({ kind, content: '', tags: [] }, over);

// ---- what Sidecar chooses becomes an icon -------------------------------------------

test('a repost is a bundled icon, not 🔁', () => {
  const l = notifLabel(ev(6));
  assert.equal(l.icon, 'repeat');
  assert.equal(l.glyph, undefined, 'no emoji left to render');
});

test('a reply is a bundled icon, not 💬', () => {
  const l = notifLabel(ev(1, { tags: [['e', 'abc']] }));
  assert.equal(l.icon, 'message-filled', 'solid: the stroked balloon washes out at 14px');
  assert.equal(l.glyph, undefined);
});

test('the solid balloon renders filled, not as a stroked outline', () => {
  // Filling a stroked path gives a muddy blob — Feather outlines have the stroke width
  // baked into their proportions, so a solid glyph needs its own path AND fill/stroke
  // swapped at render time.
  assert.match(source, /const FILLED_ICONS = new Set\(\[[^\]]*'message-filled'/);
  const fn = lift('function icon(');
  assert.match(fn, /FILLED_ICONS\.has\(name\)/);
  assert.match(fn, /fill="' \+ \(solid \? 'currentColor' : 'none'\)/);
  assert.match(fn, /stroke="' \+ \(solid \? 'none' : 'currentColor'\)/);
});

test('both icon names exist in the bundled set', () => {
  // A name that is not in ICONS renders an empty <svg> — a silently blank mark.
  const icons = source.match(/const ICONS = \{[\s\S]*?\n  \};/)[0];
  for (const name of ['repeat', 'message-filled']) {
    assert.ok(
      icons.includes("\n    " + name + ':') || icons.includes("\n    '" + name + "':"),
      name + ' is not in ICONS'
    );
  }
});

// ---- what the SENDER chose stays theirs ---------------------------------------------

test('A REACTION KEEPS THE SENDER’S EMOJI', () => {
  // The whole boundary. This is content, not decoration.
  assert.equal(notifLabel(ev(7, { content: '🎉' })).glyph, '🎉');
  assert.equal(notifLabel(ev(7, { content: '🔥' })).glyph, '🔥');
  assert.equal(notifLabel(ev(7, { content: '😂' })).glyph, '😂');
});

test('a reaction never becomes an icon', () => {
  for (const c of ['+', '-', '🎉', '', 'zap']) {
    assert.equal(notifLabel(ev(7, { content: c })).icon, undefined, JSON.stringify(c));
  }
});

test('the +/- conventions still map to their emoji', () => {
  assert.equal(notifLabel(ev(7, { content: '+' })).glyph, '❤️');
  assert.equal(notifLabel(ev(7, { content: '-' })).glyph, '👎');
  assert.equal(notifLabel(ev(7, { content: '' })).glyph, '❤️', 'empty means a like');
});

// ---- untouched ----------------------------------------------------------------------

test('a zap is a filled bolt, not the emoji', () => {
  const l = notifLabel(ev(9735));
  assert.equal(l.glyph, '⚡', 'the render site maps this to the filled bolt and its gold treatment');
  assert.equal(l.icon, undefined);
});

test('the typographic marks are left alone', () => {
  // '@' and '❝' are text characters, not emoji: they already inherit the theme's text
  // color. ❝ was chosen deliberately because 🗨️ rendered near-black on the panel.
  assert.equal(notifLabel(ev(1)).glyph, '@', 'mention');
  assert.equal(notifLabel(ev(1111)).glyph, '@', 'web comment');
  assert.equal(notifLabel(ev(1, { tags: [['q', 'abc']] })).glyph, '❝', 'quote');
});

// ---- the render site -----------------------------------------------------------------

test('all four mark kinds are handled, in the right order', () => {
  const at = source.indexOf('const glyphEl = h(\'span\', { className: \'notif-glyph\' });');
  assert.ok(at !== -1, 'the glyph render site moved');
  // To the end of the chain rather than a fixed slice: a fourth branch was added for
  // custom emoji and a 700-character window stopped reaching the last one.
  const end = source.indexOf('} else glyphEl.textContent = glyph;', at);
  assert.ok(end !== -1, 'the literal-character fallback moved');
  const block = source.slice(at, end + 40);
  const icon = block.indexOf('if (glyphIcon)');
  const bolt = block.indexOf("glyph === '⚡'");
  const img = block.indexOf('else if (emojiUrl)');
  const text = block.lastIndexOf('glyphEl.textContent = glyph');
  assert.ok(icon !== -1 && bolt !== -1 && img !== -1 && text !== -1, 'a branch is missing');
  assert.ok(icon < bolt && bolt < img && img < text,
    'icon, then bolt, then a custom emoji picture, then the literal character');
});

test('the icon inherits currentColor so themes need no per-theme rule', () => {
  // The thing emoji cannot do, and the reason for the change. The color now lives on
  // the span (see the shared-color test below) and the svg inherits it, so what this
  // checks is that nothing hardcodes a literal.
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  const svg = css.match(/^\.notif-glyph svg \{[^}]*\}/m)[0];
  assert.doesNotMatch(svg, /#[0-9a-f]{3,6}|rgb\(/i, 'no baked-in color');
  assert.match(css, /^\.notif-glyph \{[^}]*color: var\(--muted\)/m);
});

// ---- the modal header ---------------------------------------------------------------

test('the account name shows only when there is more than one account', () => {
  // The sheet covers the whole panel (.modal-overlay is fixed inset:0), so the account
  // chip in the header is hidden while it is open and nothing else on screen says whose
  // notifications these are. With several accounts that is a real question — the list is
  // account-scoped. With one it answers a question nobody can ask.
  const at = source.indexOf("const heading = h('div', { className: 'notif-modal-head' });");
  assert.ok(at !== -1, 'the notifications modal header moved');
  const block = source.slice(at, at + 900);
  assert.match(block, /\(state\.accounts \|\| \[\]\)\.length > 1/, 'guarded on account count');
  const guard = block.indexOf('.length > 1');
  const sub = block.indexOf('notif-modal-sub');
  assert.ok(guard < sub, 'the sub-line must be inside the guard');
});

test('the avatar goes with the name, not with the header', () => {
  // The avatar is not neutral chrome. At 36px beside an 18px display title in a 360px
  // panel it is what makes the header feel crowded, and with one account it says
  // nothing the user does not already know. Identity appears only when identity is a
  // question — and that governs the face as much as the name.
  const at = source.indexOf("const heading = h('div', { className: 'notif-modal-head' });");
  const block = source.slice(at, at + 1100);
  const guard = block.indexOf('.length > 1');
  const avatar = block.indexOf("avatarEl(a, 'notif-modal-av')");
  const sub = block.indexOf('notif-modal-sub');
  assert.ok(guard !== -1 && avatar !== -1 && sub !== -1);
  assert.ok(avatar > guard, 'the avatar must be inside the account-count guard');
  assert.ok(sub > guard, 'and so must the name');
});

test('the title is never conditional', () => {
  // Whatever else goes, the sheet has to say what it is.
  const at = source.indexOf("const heading = h('div', { className: 'notif-modal-head' });");
  const block = source.slice(at, at + 1100);
  const title = block.indexOf("textContent: t('Notifications')");
  const guard = block.indexOf('.length > 1');
  assert.ok(title !== -1 && title < guard, 'the title is built before any branching');
});

test('every mark in the column shares one color', () => {
  // '@' and '❝' are text and were inheriting the row's full text color, which left them
  // visibly brighter than the drawn marks beside them. Muting the SPAN rather than the
  // svg puts text and icon on the same footing.
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  const span = css.match(/^\.notif-glyph \{[^}]*\}/m)[0];
  assert.match(span, /color: var\(--muted\)/, 'the span carries the color');

  const svg = css.match(/^\.notif-glyph svg \{[^}]*\}/m)[0];
  assert.doesNotMatch(svg, /color:/, 'and the svg inherits it rather than setting its own');
});

test('the zap keeps its gold, which outranks the muted span', () => {
  // .notif-glyph [data-icon="zap-filled"] is (0,2,0) and beats .notif-glyph at (0,1,0) — the kind of
  // specificity tie that has silently un-styled things in this codebase before.
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert.match(css, /\.notif-glyph \[data-icon="zap-filled"\] \{[^}]*color: var\(--gold\)/);
});

test('a poll vote is a bundled icon, and it is bars rather than a trend line', () => {
  // 'chart' in this icon set is a rising line, which is a graph of something over time.
  // A poll is a set of quantities side by side, which is what 'bar-chart' draws.
  const l = notifLabel(ev(1018, { tags: [['e', 'a'.repeat(64)]] }));
  assert.equal(l.icon, 'bar-chart');
  assert.equal(l.glyph, undefined, 'no OS-rendered emoji: it would ignore the theme');
  assert.equal(l.text, 'voted in your poll');
});

test('a vote is not mistaken for a reply just because it carries an e tag', () => {
  // The kind:1 branch at the end reads `e` as "this answers something" and would have
  // labelled every vote "replied to your note". The poll branch has to come first, and
  // this is what says so.
  const l = notifLabel(ev(1018, { tags: [['e', 'a'.repeat(64)], ['response', 'xyz']] }));
  assert.equal(l.text, 'voted in your poll');
});
