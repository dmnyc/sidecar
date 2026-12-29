'use strict';

// Replying from a notification, and the tags that make it land in the right thread.
//
// Nostr has two threading models and they are not interchangeable:
//
//   kind 1     NIP-10. Markered `e` tags — one "root" for the thread, one "reply" for
//              the note being answered.
//   kind 1111  NIP-22. Scope in UPPERCASE tags (I/K for an external target like a web
//              page, E/K for an event), parent in lowercase.
//
// Getting this wrong does not throw. It publishes a real, signed event that lands in
// the wrong thread, or in no thread at all, and there is no taking it back — which is
// why the tag builder is a pure function with tests rather than inline in the composer.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const core = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');

// `from` defaults to sidepanel.js, since most of what this file lifts still lives there.
function lift(decl, from) {
  const src = from || source;
  const at = src.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl);
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}

const ME = 'me'.padEnd(64, '0');
// LIFTED FROM composer-core NOW, not sidepanel. It moved there so the expanded tab can
// build the same threading as the panel; these thirty-odd vectors are what says the move
// changed nothing about what either of them produces.
function build(target, activePubkey, hints) {
  const ctx = {
    console, Set, Array, String,
    WEB_COMMENT_KIND: 1111,
  };
  vm.createContext(ctx);
  vm.runInContext(lift('function replyTags(', core) + '\nglobalThis.replyTags = replyTags;', ctx);
  // The self key is an argument now rather than a global the function reaches for.
  const r = ctx.replyTags(target, activePubkey || ME, hints);
  // Spread the OUTER array on the host side too. r.tags.map() runs the vm's
  // Array.prototype.map and returns a vm array, which assert.deepEqual (strict)
  // rejects on prototype identity even when the contents match.
  return { kind: r.kind, tags: [...r.tags].map((t) => [...t]) };
}

const AUTHOR = 'aa'.padEnd(64, '1');
const OTHER = 'bb'.padEnd(64, '2');
const NOTE = 'cc'.padEnd(64, '3');
const ROOT_ID = 'dd'.padEnd(64, '4');

const eTags = (r) => r.tags.filter((t) => t[0] === 'e');
const pList = (r) => r.tags.filter((t) => t[0] === 'p').map((t) => t[1]);

// ---- NIP-10: replying to a note -----------------------------------------------------

test('replying to a root note marks it as the root', () => {
  const r = build({ kind: 1, id: NOTE, pubkey: AUTHOR, tags: [] });
  assert.equal(r.kind, 1);
  assert.deepEqual(eTags(r), [['e', NOTE, '', 'root', AUTHOR]]);
});

test('A ROOT NOTE GETS NO SEPARATE REPLY TAG', () => {
  // Adding one pointing at the same event makes clients render it as a reply to
  // itself, which is how a thread ends up nested inside its own first post.
  const r = build({ kind: 1, id: NOTE, pubkey: AUTHOR, tags: [] });
  assert.equal(eTags(r).length, 1, JSON.stringify(eTags(r)));
});

test('replying inside a thread keeps the original root and points at the parent', () => {
  const r = build({
    kind: 1, id: NOTE, pubkey: AUTHOR,
    tags: [['e', ROOT_ID, '', 'root'], ['e', 'earlier', '', 'reply']],
  });
  assert.deepEqual(eTags(r), [
    ['e', ROOT_ID, '', 'root'],
    ['e', NOTE, '', 'reply', AUTHOR],
  ]);
});

// ---- NIP-10 relay hints and authors -------------------------------------------------
//
// A reader that has not loaded the parent looks first at the relay in the e tag, then on
// the author's own write relays, which it finds from the pubkey in the fifth slot. Replies
// went out with neither, so such a reader had nowhere to start.

const RELAY_A = 'wss://relay.example.com';
const RELAY_O = 'wss://other.example.net/';

test('a reply names each note with its author and a relay where that author writes', () => {
  const r = build({
    kind: 1, id: NOTE, pubkey: AUTHOR,
    tags: [['e', ROOT_ID, '', 'root', OTHER], ['p', OTHER]],
  }, ME, { [AUTHOR]: RELAY_A, [OTHER]: RELAY_O });
  assert.deepEqual(eTags(r), [
    ['e', ROOT_ID, RELAY_O, 'root', OTHER],
    ['e', NOTE, RELAY_A, 'reply', AUTHOR],
  ]);
});

test('a direct reply to a root names the root with its author and relay', () => {
  const r = build({ kind: 1, id: NOTE, pubkey: AUTHOR, tags: [] }, ME, { [AUTHOR]: RELAY_A });
  assert.deepEqual(eTags(r), [['e', NOTE, RELAY_A, 'root', AUTHOR]]);
});

test('THE ROOT KEEPS THE RELAY ITS THREAD ALREADY NAMED', () => {
  // The parent's own root tag is the better hint: someone found the root there.
  const r = build({
    kind: 1, id: NOTE, pubkey: AUTHOR,
    tags: [['e', ROOT_ID, 'wss://where.it.was/', 'root', OTHER]],
  }, ME, { [AUTHOR]: RELAY_A, [OTHER]: RELAY_O });
  assert.deepEqual(eTags(r)[0], ['e', ROOT_ID, 'wss://where.it.was/', 'root', OTHER]);
});

test('a root with no known author gets no fifth slot, and no guessed relay', () => {
  const r = build({ kind: 1, id: NOTE, pubkey: AUTHOR, tags: [['e', ROOT_ID, '', 'root']] }, ME, { [AUTHOR]: RELAY_A });
  assert.deepEqual(eTags(r)[0], ['e', ROOT_ID, '', 'root']);
});

test('ANYTHING BUT A PLAIN wss:// URL IS NO HINT', () => {
  // A relay list is someone else's event, and its strings would go into our signed note.
  for (const bad of ['http://relay.example.com', 'ws://relay.example.com', 'wss://a b', 'wss://x"<y>', 'javascript:alert(1)', 42, null, 'wss://' + 'a'.repeat(300)]) {
    const r = build({
      kind: 1, id: NOTE, pubkey: AUTHOR, tags: [['e', ROOT_ID, bad, 'root', OTHER]],
    }, ME, { [AUTHOR]: bad });
    assert.deepEqual(eTags(r), [['e', ROOT_ID, '', 'root', OTHER], ['e', NOTE, '', 'reply', AUTHOR]], String(bad));
  }
});

test('a hint map does not lend inherited properties', () => {
  const r = build({ kind: 1, id: 'constructor', pubkey: 'constructor', tags: [] }, ME, {});
  assert.deepEqual(eTags(r), [['e', 'constructor', '', 'root', 'constructor']]);
});

test('a comment names its parent with a relay and author too', () => {
  const r = build({ kind: 1111, id: NOTE, pubkey: AUTHOR, tags: [['I', 'https://example.com/a'], ['K', 'web']] }, ME, { [AUTHOR]: RELAY_A });
  assert.deepEqual(r.tags.filter((t) => t[0] === 'e'), [['e', NOTE, RELAY_A, AUTHOR]]);
});

test('everyone in the conversation is carried forward', () => {
  const r = build({ kind: 1, id: NOTE, pubkey: AUTHOR, tags: [['p', OTHER]] });
  assert.deepEqual(pList(r).sort(), [AUTHOR, OTHER].sort());
});

test('the replier is never p-tagged', () => {
  // Self-tagging turns your own reply into a notification from you.
  const r = build({ kind: 1, id: NOTE, pubkey: AUTHOR, tags: [['p', ME], ['p', OTHER]] }, ME);
  assert.ok(!pList(r).includes(ME), 'got ' + JSON.stringify(pList(r)));
});

test('duplicate participants are not tagged twice', () => {
  const r = build({ kind: 1, id: NOTE, pubkey: AUTHOR, tags: [['p', AUTHOR], ['p', AUTHOR], ['p', OTHER]] });
  assert.deepEqual(pList(r), [AUTHOR, OTHER]);
});

// ---- NIP-22: replying to a web comment ----------------------------------------------

const WEB = 'https://example.com/article';

test('a reply to a comment is itself a comment, not a note', () => {
  const r = build({ kind: 1111, id: NOTE, pubkey: AUTHOR, tags: [['I', WEB], ['K', 'web']] });
  assert.equal(r.kind, 1111, 'a kind:1 answer to a 1111 lands outside the thread entirely');
});

test('THE ROOT SCOPE IS COPIED, NOT REBUILT', () => {
  // Uppercase tags name the thread root. Re-deriving them is a chance to get it wrong,
  // and a comment whose scope drifts lands in a different thread on the same page.
  const r = build({
    kind: 1111, id: NOTE, pubkey: AUTHOR,
    tags: [['I', WEB], ['K', 'web'], ['i', WEB], ['k', 'web']],
  });
  assert.deepEqual(r.tags.filter((t) => t[0] === 'I'), [['I', WEB]]);
  assert.deepEqual(r.tags.filter((t) => t[0] === 'K'), [['K', 'web']]);
});

test('an event-rooted comment carries its E scope through', () => {
  const r = build({ kind: 1111, id: NOTE, pubkey: AUTHOR, tags: [['E', ROOT_ID], ['K', '1']] });
  assert.deepEqual(r.tags.filter((t) => t[0] === 'E'), [['E', ROOT_ID]]);
});

test('the parent is named in lowercase, with its kind', () => {
  const r = build({ kind: 1111, id: NOTE, pubkey: AUTHOR, tags: [['I', WEB], ['K', 'web']] });
  assert.deepEqual(r.tags.filter((t) => t[0] === 'e'), [['e', NOTE, '', AUTHOR]]);
  assert.deepEqual(r.tags.filter((t) => t[0] === 'k'), [['k', '1111']]);
});

test('the parent comment’s own lowercase tags are not inherited', () => {
  // Copying the parent's `e`/`k` would point the new comment at the parent's PARENT.
  const r = build({
    kind: 1111, id: NOTE, pubkey: AUTHOR,
    tags: [['I', WEB], ['K', 'web'], ['e', 'grandparent'], ['k', '1111']],
  });
  assert.deepEqual(r.tags.filter((t) => t[0] === 'e'), [['e', NOTE, '', AUTHOR]], 'only the direct parent');
});

// ---- the composer -------------------------------------------------------------------

test('a reply publishes with the kind replyTags chose', () => {
  // A 1111 answered with a kind:1 is invisible in the thread it was meant for.
  const fn = lift('async function doPublish(');
  assert.match(fn, /kind: asPoll \? POLL_KIND : reply \? reply\.kind : 1/);
});

test('A POLL IS NEVER A REPLY', () => {
  // The composer does not offer a poll on a reply and reply drafts live in their own
  // slot, so the two cannot arrive together by any route that exists today. The guard
  // is here because the consequence is silent: a kind:1068 carrying NIP-10 threading
  // tags is a shape nothing reads, and it would publish without complaint.
  const fn = lift('async function doPublish(');
  assert.match(fn, /const asPoll = draft\.poll && !replyTo;/, 'the poll branch must exclude replies');
});

test('threading tags come first', () => {
  // NIP-10 readers take the first root-markered `e` as the thread; some NIP-22 readers
  // read scope positionally.
  const fn = lift('async function doPublish(');
  const base = fn.indexOf('const base = reply ? reply.tags : []');
  assert.ok(base !== -1);
  assert.match(fn, /\[\.\.\.base, CLIENT_TAG\.slice\(\), \.\.\.bodyP/);
});

test('a body mention does not duplicate a participant already tagged', () => {
  // The dedupe lives in composer-core's noteBodyTags now, which the panel hands the
  // reply's threading tags, and which the expanded tab uses too.
  const fn = lift('async function doPublish(');
  assert.match(fn, /window\.SidecarCore\.noteBodyTags\(window\.SidecarCore\.proseWithQuotes\(prose, draft\.media\), NT, reply \? reply\.tags : \[\]\)/);
  const core = fs.readFileSync(path.join(__dirname, '..', 'composer-core.js'), 'utf8');
  const body = core.slice(core.indexOf('function noteBodyTags('));
  assert.match(body.slice(0, 900), /return \{ p: pTags\.filter\(\(t\) => !already\.has\(t\[1\]\)\), q: quotes\.tags, t: hashtagTags\(prose\) \};/);
});

// ---- where it is offered --------------------------------------------------------------

test('reply is offered on notes and comments only', () => {
  // A reaction, repost or zap receipt has no thread to join. A reply tagging a kind:7
  // renders as nothing sensible anywhere, and a button that produces a dead-end event
  // is worse than no button. Those rows expand to show which of your notes they are
  // about instead, which is the half of the sentence the label leaves out.
  // The whole builder, not a slice of it: the media block and the expand notes sit
  // between the kind test and the action row, and a fixed window kept cutting before it.
  const block = lift('function buildItem(');
  assert.match(block, /const isNoteLike = ev\.kind === 1 \|\| ev\.kind === WEB_COMMENT_KIND;/);
  assert.match(block, /if \(isNoteLike\) \{\s*const stopAct/,
    'the reply/react/zap row is no longer gated on the kind');
  assert.match(block, /const targetId = isNoteLike \? '' : isZapThanks\(ev\) \? '' : notifTargetId\(ev\)/,
    'a reaction, repost or zap no longer resolves the note it is about');
});

test('NOTHING IN AN EXPANDED ROW ALSO FOLLOWS THE ROW LINK', () => {
  // The row is an anchor that opens the note in a client. Without stopping the event,
  // tapping Reply would open a tab behind the composer as well — and the same goes for
  // the chevron, the emoji picker, the zap presets and the amount field, which is why
  // every one of them is handed the same `stop`.
  const fn = lift('async function showNotifModal(');
  assert.match(fn, /const stop = \(e\) => \{ e\.preventDefault\(\); e\.stopPropagation\(\); \};/,
    'the one-shot click guard for expanded controls is gone');
  const actions = lift('function buildActions(');
  assert.match(lift('function buildReactBtn('), /reactBtn\.addEventListener\('click', \(e\) => \{\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);/,
    'reactBtn does not stop the row link');
  for (const control of ['replyBtn', 'zapBtn']) {
    const at = actions.indexOf(control + ".addEventListener('click'");
    assert.ok(at !== -1, control + ' lost its handler');
    assert.match(actions.slice(at, at + 120), /stop\(e\)/, control + ' does not stop the row link');
  }
  const zap = lift('function buildZapForm(');
  assert.match(zap, /send\.addEventListener\('click', async \(e\) => \{\s*stop\(e\);/,
    'sending a zap does not stop the row link');
});

test('the composer shows what is being answered', () => {
  const fn = lift('function buildReplyBlock(');
  // Hoisted into `full` so the Show more toggle can re-render at no cap; still the
  // target's own content and nothing else.
  assert.match(fn, /const full = replyTo\.content \|\| '';/);
  assert.match(fn, /renderNoteText\(body, full, 240\)/);
  assert.match(fn, /notifAuthorName\(replyTo\.pubkey\)/);
});

test('the reply context sits above the tabs, not inside a view', () => {
  // Same reasoning as the page-comment modal's target block: it is the subject, not
  // one of the two panes, so it must not vanish when you switch to Preview.
  const at = source.indexOf("h('h3', { textContent: replyTo ? t('Reply') : t('New note') })");
  assert.ok(at !== -1, 'the composer heading moved');
  const block = source.slice(at, at + 400);
  const ctx = block.indexOf('buildReplyBlock(true)');
  const tabs = block.indexOf('tabBar');
  assert.ok(ctx !== -1 && tabs !== -1, 'the append order moved');
  assert.ok(ctx < tabs, 'context must be appended before the tab bar');
});

// ---- the review countdown -------------------------------------------------------------

test('the countdown shows the parent too', () => {
  // The last screen before it publishes. A reply read without what it answers is the
  // one that goes out saying the wrong thing.
  const fn = lift('function showCountdown(');
  assert.match(fn, /buildReplyBlock\(\)/);
  const parent = fn.indexOf('buildReplyBlock()');
  const body = fn.indexOf('previewBody');
  assert.ok(parent < body, 'parent first, then what you wrote — reading order');
});

test('the reply block is built fresh, not held as one node', () => {
  // A DOM element lives in exactly one place. Reusing a single node would move it out
  // of the editor and into the countdown, so going back would leave the editor bare.
  const fn = lift('function buildReplyBlock(');
  assert.match(fn, /const block = h\('div', \{ className: 'reply-target' \}\)/, 'a new node each call');
  const editor = source.indexOf('...(replyTo ? [buildReplyBlock(true)] : [])');
  assert.ok(editor !== -1, 'the editor pane must call the builder too');
});

test('the countdown names what it is posting', () => {
  const fn = lift('function showCountdown(');
  assert.match(fn, /replyTo \? t\('Posting your reply'\) : t\('Posting your note'\)/);
});

test('the review preview cannot be squashed to nothing', () => {
  // .modal is a flex column. max-height capped this pane but nothing stopped it
  // COLLAPSING, and it was measured at 26px tall holding 137px of content once the
  // reply target made it taller — a countdown showing almost nothing right before it
  // publishes. It scrolls internally instead, which is what the cap was always for.
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  // Anchored at the line start: the expanded composer scopes its own override with
  // `.compose-countdown .countdown-preview {`, which contains this selector.
  const rule = css.match(/^\.countdown-preview \{[^}]*\}/m)[0];
  assert.match(rule, /flex-shrink: 0/);
  assert.match(rule, /overflow-y: auto/, 'so the cap still bounds it');
});

// ---- the review countdown -------------------------------------------------------------

test('the countdown shows the parent too', () => {
  // The last screen before it publishes. A reply read without what it answers is the
  // one that goes out saying the wrong thing.
  const fn = lift('function showCountdown(');
  assert.match(fn, /buildReplyBlock\(\)/);
  assert.ok(fn.indexOf('buildReplyBlock()') < fn.indexOf('previewBody'), 'parent first, reading order');
});

test('the reply block is built fresh, not held as one node', () => {
  // A DOM element lives in exactly one place. Reusing a single node would move it out
  // of the editor into the countdown, leaving the editor bare on the way back.
  assert.match(lift('function buildReplyBlock('), /const block = h\('div', \{ className: 'reply-target' \}\)/);
  assert.ok(source.includes('...(replyTo ? [buildReplyBlock(true)] : [])'), 'the editor calls it too');
});

test('the review preview cannot be squashed to nothing', () => {
  // .modal is a flex column. max-height capped this pane but nothing stopped it
  // COLLAPSING — measured at 26px tall holding 137px of content once the reply target
  // made it taller, which is a countdown showing almost nothing right before it posts.
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  // Anchored at the line start: the expanded composer scopes its own override with
  // `.compose-countdown .countdown-preview {`, which contains this selector.
  const rule = css.match(/^\.countdown-preview \{[^}]*\}/m)[0];
  assert.match(rule, /flex-shrink: 0/);
  assert.match(rule, /overflow-y: auto/, 'so the cap still bounds it');
});

// ---- drafts ---------------------------------------------------------------------------

test('A SAVED REPLY REMEMBERS WHAT IT ANSWERS', () => {
  // Without this a resumed reply came back as a plain note — same text, no target — and
  // posting it published a top-level note instead of an answer, silently.
  const fn = lift('function saveComposeDraft(');
  assert.match(fn, /if \(draft\.replyTo\)/);
  assert.match(fn, /id: r\.id, pubkey: r\.pubkey, kind: r\.kind, tags: r\.tags, content: r\.content/);
});

test('resuming a draft restores its target', () => {
  // The chooser's button and Saved drafts both resume through resumeFrom.
  assert.match(source, /resume\.addEventListener\('click', \(\) => resumeFrom\(saved\)\);/);
  const at = source.indexOf('function resumeFrom(saved) {');
  const block = source.slice(at, at + 800);
  assert.match(block, /replyTo = saved\.replyTo \|\| \(opts && opts\.replyTo\) \|\| null/);
  assert.match(block, /media: \(saved\.media \|\| \[\]\)\.slice\(\),/);
  // A draft saved before the attachment URLs left the editor carries them in its
  // text; resuming strips them, or publishing would append them a second time.
  assert.match(block, /stripDraftMediaUrls\(saved\.text, saved\.media\)/);
});

test('starting fresh keeps the target you arrived with', () => {
  // Discarding an old draft must not also discard the Reply just tapped to get here.
  const at = source.indexOf("const fresh = h('button'");
  const block = source.slice(at, at + 400);
  assert.match(block, /replyTo = \(opts && opts\.replyTo\) \|\| null/);
});

test('the draft chooser says whether the saved draft is a reply', () => {
  // One slot per account, so the saved draft may be a reply while you came to write a
  // note. Resuming silently changes what Post will publish.
  assert.match(source, /const savedIsReply = !!saved\.replyTo/);
  assert.match(source, /savedIsReply \? t\('Resume your reply\?'\) : t\('Resume your draft\?'\)/);
});

test('the reply target is stored without its signature', () => {
  // The drafts store is encrypted at rest for a reason; there is no cause to keep a
  // stranger's sig in it, and nothing reads it.
  const fn = lift('function saveComposeDraft(');
  assert.doesNotMatch(fn, /\bsig\b/);
});

// ---- the avatar -------------------------------------------------------------------------

test('the reply target avatar has a picture to show', () => {
  // _notifProfiles is NAME ONLY, so a bare pubkey gave avatarEl nothing.
  const fn = lift('function buildReplyBlock(');
  assert.match(fn, /cachedProfile\(replyTo\.pubkey\)/);
  assert.match(fn, /picture: prof\.picture/);
});

test('THE NOTIFICATION FETCH KEEPS THE PICTURE IT ALREADY HAS', () => {
  // Both notification profile paths parse a kind:0 and used to keep only the name.
  // Nothing else fetches profiles for notification senders, so the picture was
  // discarded and then unavailable to anything that wanted a face.
  for (const decl of ['async function prefetchNotifProfiles(', 'function fetchNotifProfile(']) {
    const at = source.indexOf(decl);
    if (at === -1) continue; // the single-fetch helper may be named differently
    const fn = source.slice(at, at + 1600);
    // Either it caches the kind:0 itself or it reads through profilesFor, which does.
    assert.match(fn, /cacheProfile\(|profilesFor\(/, decl + ' drops the picture');
  }
  // At minimum the batch path, which is the one that runs on every bell open: it reads
  // through profilesFor, and profilesFor caches every kind:0 it gets, picture included.
  assert.match(lift('async function prefetchNotifProfiles('), /await profilesFor\(need\)/);
  assert.match(lift('async function profilesFor('), /cacheProfile\(pk, JSON\.parse\(ev\.content\) \|\| \{\}\)/);
});

test('a cache miss falls back to one fetch, not a placeholder forever', () => {
  // _profileCache has a 5-minute TTL, so a reply written later than that finds nothing
  // even though the bell fetched this exact profile.
  const fn = lift('function buildReplyBlock(');
  // A missing name too: a reply started from a client's page is often to someone never loaded.
  assert.match(fn, /if \(!prof\.picture \|\| !prof\.name\)/, 'only when there is something missing');
  assert.match(fn, /getProfile\(replyTo\.pubkey, \{ refresh: true \}\)/);
  assert.match(fn, /av\.isConnected/, 'and not into a composer that has since closed');
  assert.match(fn, /nameEl\.isConnected\) nameEl\.textContent = notifAuthorName\(replyTo\.pubkey\)/, 'the name is not painted in');
});

test('the placeholder is contained, not cropped', () => {
  // applyAvatar sets .avatar-ph for the placeholder, which is a GLYPH: object-fit cover
  // crops it to a corner. Every other avatar class in the panel carries this rule.
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert.match(css, /\.reply-target-av\.avatar-ph img \{[^}]*object-fit: contain/);
});

test('the reply target is bounded whatever the note contains', () => {
  // renderNoteText caps the TEXT at 240, but it also renders images and video as block
  // elements — one photo took this block to 305px, most of a 360px panel, pushing the
  // editor off screen before a word was typed.
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  const rule = css.match(/\.reply-target-body \{[^}]*\}/)[0];
  assert.match(rule, /max-height:/);
  assert.match(rule, /overflow: hidden/);
});

test('media is clipped, not stripped', () => {
  // Sometimes the image IS the note being answered. Removing it loses the context the
  // strip exists to give.
  const fn = lift('function buildReplyBlock(');
  assert.match(fn, /renderNoteText\(body, full,/, 'still the full renderer');
  assert.match(fn, /const full = replyTo\.content \|\| '';/, 'and still the target\u2019s own content');
  assert.doesNotMatch(fn, /replace\(.*http/, 'no url stripping');
});

test('the fade only appears when something was cut', () => {
  // A short note with a phantom edge reads as a rendering fault.
  const fn = lift('function buildReplyBlock(');
  assert.match(fn, /body\.scrollHeight > body\.clientHeight/);
  assert.match(fn, /requestAnimationFrame/, 'measured after layout, or scrollHeight is 0');
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  // Only a clipped block's text is masked; nothing fades by default.
  assert.match(css, /\.reply-target\.is-clipped \.reply-target-body \{[^}]*mask-image: linear-gradient/);
  assert.doesNotMatch(css, /^\.reply-target-body \{[^}]*mask-image/m, 'off by default');
});

test('replying to a legacy positional NIP-10 reply preserves its original root', () => {
  const legacyReply = { id: '33'.repeat(32), pubkey: AUTHOR, kind: 1, tags: [['e', '11'.repeat(32)], ['p', OTHER]] };
  const r = build(legacyReply);
  assert.equal(r.kind, 1);
  assert.deepEqual(r.tags.filter((t) => t[0] === 'e'), [
    ['e', '11'.repeat(32), '', 'root'],
    ['e', '33'.repeat(32), '', 'reply', AUTHOR],
  ]);
});

test('a root note that only mentions or quotes another note stays its own root', () => {
  const withMention = { id: '44'.repeat(32), pubkey: AUTHOR, kind: 1, tags: [['e', '99'.repeat(32), '', 'mention'], ['q', '88'.repeat(32)]] };
  const r = build(withMention);
  assert.equal(r.kind, 1);
  assert.deepEqual(r.tags.filter((t) => t[0] === 'e'), [['e', '44'.repeat(32), '', 'root', AUTHOR]]);
});
