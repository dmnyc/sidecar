# Extra newline after pasting a link in the composer

**Status:** Not reproducing on `fix/paste-link-newline` (`3c1e3cb3`), tested manually by Daniel on 2026-12-08. Recorded here so that if the symptom returns, we know exactly what `3c1e3cb3` already changed (and therefore did **not** fix the remaining case), what was left untouched, and what to capture before editing the note.

**Reported:** 2026-12-08, observed multiple times prior to `3c1e3cb3`.

---

## Symptom

After pasting a link into the note composer, an extra newline sometimes appears in **Preview** (and in the published text) that was not visible in **Write**, requiring manual removal.

## Prior history

- **`829b8cf3` (#669, 2026-11-23):** Fixed lost blank lines when Chrome left bare text after blocks (`afterBlock`), fixed nested empty blocks double-counting, and added `test/composer-line-breaks.browser.test.js`. Did not stop this symptom.

## What `3c1e3cb3` changed (ruled out if the bug returns on top of it)

All fixes in `3c1e3cb3` live in `composer-core.js`, with Chrome + Firefox regression coverage in `test/composer-line-breaks.browser.test.js`:

1. **Zero-height empty `DIV`/`P` blocks in `serializeEditor`** (`composer-core.js`):
   - Previously, any `DIV`/`P` emitted a newline boundary even when completely empty (no non-ZWSP text, no `<br>`, no `[data-bech32]` pill). An empty `<div></div>` has `0px` height in Write (invisible) but serialized as a blank line in Preview.
   - `serializeEditor` now skips blocks where `!hasContent(node)`.
2. **Text node ending in `\n` before a `<div>` in `serializeEditor`** (`composer-core.js`):
   - Previously, any non-empty text node unconditionally set `lineStart = false`. When Firefox's `execCommand('insertText')` inserted a text node ending in a literal `\n` (for example, pasting a URL with a trailing `\n` or `Shift+Enter` before `Enter`) directly before a `<div>`, `serializeEditor` saw `!lineStart` and emitted a second `\n`.
   - Text nodes now set `lineStart = s.endsWith('\n')`.
3. **`<br>` next to empty inline wrappers or inside inline wrappers in `holdsLineOpen`** (`composer-core.js`):
   - Previously, `holdsLineOpen(br)` only skipped empty text nodes at the same sibling level. Shapes like `<div>Hello<br><span></span></div><div>World</div>` or `one<span><br></span>two` misclassified the `<br>` and emitted an extra `\n`.
   - `holdsLineOpen` now skips any sibling with `!hasContent(next)` and walks up through inline wrappers to the enclosing block (`DIV`/`P`/editor).
4. **Leftover empty block or `<br>` in `removeUrlFromEditor`** (`composer-core.js`):
   - Previously, clicking **Attach this image** / **Attach this video** on a pasted media URL only stripped the URL text from its text node, leaving behind an invisible `<div></div>` (in Chrome/Firefox after typing `Enter`) or an extra `<br>` (in `<br>`-hydrated drafts).
   - `removeUrlFromEditor` now removes the empty slot, one surrounding `<br>` (keeping a lone `<br>` inside a non-editor `<div>`/`<p>` so blank lines above it survive), and any now-empty ancestor `DIV`/`P` blocks inside the editor.
5. **Preview swallowing whitespace when an OG link card misses** (`renderNotePreview` + `renderLinkCard`, `composer-core.js`):
   - Previously, `pushBlock` set `skipLead = true` after inserting a link card placeholder, stripping the space or newline after an `https://` link; if `fetchOgMeta` returned `null`, `renderLinkCard` removed the placeholder without putting that whitespace back.
   - `renderNotePreview` now records trimmed leading whitespace on `leadOwner._trimmedLead`, and `renderLinkCard` restores it on an OG miss when there is a following sibling.

## What `3c1e3cb3` did NOT change (where to look if it comes back)

If the extra-newline symptom recurs on a build containing `3c1e3cb3`, the causes above are already guarded. Check these untouched paths first:

1. **Pasted text itself (`transferText` / `takeText` / `insertPasted`, `composer-core.js`):**
   - Paste deliberately preserves `\n` from `clipboardData.getData('text/plain')` (no trimming of leading/trailing newlines on URL pastes). If a source puts a trailing `\n` on the clipboard (or `\r\n`), `execCommand('insertText', false, s)` inserts it; check whether Chrome or Firefox renders that trailing break invisibly at the end of a block or next to a link while `serializeEditor` emits `\n`.
2. **In-place URL edits (`replaceUrlInEditor`, tracking-param cleaner, HTTP→HTTPS upgrade):**
   - Not touched in `3c1e3cb3`. Check whether clicking **Clean link** or **Use https** leaves a split text node or stray `<br>`/`<div>`.
3. **Quote / mention paste (`onPasteText`, `insertPasted` with `nostr:`):**
   - `insertPasted` takes a different branch when the pasted text contains `nostr:npub1` / `nostr:nprofile1`, and `onPasteText` intercepts quoted notes. Neither was changed.
4. **Draft hydration (`hydrateEditor`) & autosave round-trips:**
   - Not changed. Check whether restoring a draft, switching tabs, or typing immediately after a pasted link creates a DOM shape `serializeEditor` doesn't cover (for example, a `<br>` followed by a lone space/NBSP, or two `<br>`s where Chrome treats the second as a placeholder).
5. **Preview rendering & CSS (`renderNotePreview`, `.link-card`, `white-space: pre-wrap`):**
   - Check whether the extra newline is actually in `serializeEditor(editor)` or only visually rendered in Preview around a link card / media preview / quote card (e.g., `pushBlock` trimming whitespace differently from `renderNoteText`, or a `\n` before a link that stays visible above a card).
6. **Non-`DIV`/`P` block elements or browser-inserted wrappers:**
   - `isBlockEl` only treats `DIV` and `P` as blocks (not `SPAN`, `A`, `BR`, `BLOCKQUOTE`, etc.). Paste goes through `preventDefault()` + plain text, so rich blocks shouldn't enter via paste, but drag-within-editor or browser quirks could still produce unexpected DOM nodes.

## What to capture immediately if it happens again

Before editing or deleting the extra newline, open DevTools on the composer (side panel or `compose.html`) and save:

```js
// Run in DevTools console for the composer frame:
const ed = document.querySelector('[contenteditable="true"]');
const prev = document.querySelector('.preview-body');
console.log({
  ua: navigator.userAgent,
  innerHTML: ed?.innerHTML,
  serialized: window.SidecarCore?.serializeEditor(ed),
  previewHTML: prev?.innerHTML,
});
```

Also note:
- Browser (Chrome / Firefox) and surface (side panel vs full-size `compose.html`)
- Exact clipboard text (including whether it had a leading/trailing newline or came from an address bar, web page, terminal, etc.)
- Whether the URL was a plain link, image/video URL, `http://` link, tracking-param link, or `nostr:` link
- Whether any offer row (Attach, Clean tracking params, Switch to https) appeared or was clicked
- Whether the extra newline was in `serialized` (real text bug) or only in `previewHTML` (Preview render bug)
