'use strict';

// REAL-BROWSER VERIFICATION:
//   - `•••` More options menu (desktop popover > 640px, mobile bottom sheet <= 640px)
//   - Mark as sensitive (NSFW) switch, PoW difficulty pills, Send countdown pills, status chips
//   - no Paste image from clipboard row (⌘V in the note already attaches a picture,
//     and the row needed a clipboard permission Sidecar does not ask for)
//   - Boxed `.lf-title` computed styles on desktop (22px) and mobile (20px)
//   - Cover picker empty icon tile, frosted Cover photo / Cover image badge, Replace pill

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };

async function openComposer(x) {
  const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
  for (let i = 0; i < 60 && !(await tab.evaluate(`!!window.SidecarLongform && !document.documentElement.classList.contains('compose-booting')`)); i++) {
    await sleep(250);
  }
  await sleep(400);
  return tab;
}

test('More options popover, mobile sheet, NSFW & PoW chips, and Poll row filtering', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await openComposer(x);
    await tab.viewport({ width: 1100, height: 820, scale: 1 });
    await sleep(150);

    // Toolbar: compact 42x38 tool buttons on the left, with ••• right beside them (the far
    // end of the row is kept for the NSFW and PoW pills).
    const toolbar = await tab.evaluate(`(() => {
      const visible = [...document.querySelectorAll('#compose-actions .compose-add-icon')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const moreBtn = document.querySelector('#compose-actions .compose-more-btn');
      const more = moreBtn.getBoundingClientRect();
      const before = visible.filter((el) => el !== moreBtn).map((el) => el.getBoundingClientRect());
      const lastTool = before[before.length - 1];
      return {
        sizes: visible.map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }),
        besideTools: more.left - lastTool.right >= 0 && more.left - lastTool.right <= 12,
      };
    })()`);
    assert.deepEqual(toolbar.sizes, [[42, 38], [42, 38], [42, 38], [42, 38]]);
    assert.equal(toolbar.besideTools, true, '••• trigger should sit beside the other tools, not at the far end');

    // Open desktop popover via ••• button.
    await tab.evaluate(`document.querySelector('.compose-more-btn').click()`);
    await sleep(150);
    const desktopMenu = await tab.evaluate(`(() => {
      const surface = document.querySelector('.compose-more-surface');
      const labels = [...surface.querySelectorAll('.compose-more-copy strong')].map((el) => el.textContent.trim());
      const cdPills = [...surface.querySelectorAll('[data-countdown-secs]')].map((el) => el.textContent.trim());
      const cdSub = surface.querySelector('[data-option="countdown"] .compose-more-copy span').textContent.trim();
      const rect = surface.getBoundingClientRect();
      return { open: !!surface, labels, cdPills, cdSub, width: Math.round(rect.width) };
    })()`);
    assert.equal(desktopMenu.open, true);
    assert.equal(desktopMenu.labels.includes('Paste image from clipboard'), false, 'the menu has no clipboard row');
    assert.ok(desktopMenu.labels.includes('Mark as sensitive'), 'Note menu should include Mark as sensitive');
    assert.ok(desktopMenu.labels.includes('Proof of work'), 'Note menu should include Proof of work');
    assert.ok(desktopMenu.labels.includes('Send countdown'), 'Note menu should include Send countdown');
    assert.equal(desktopMenu.labels.includes('Schedule post'), false, 'Schedule post stays hidden in Sidecar until scheduling ships');
    // Every length Settings offers, 25s included, so the one chosen there is lit here.
    assert.deepEqual(desktopMenu.cdPills, ['5s', '10s', '15s', '25s', '30s']);
    assert.match(desktopMenu.cdSub, /^Wait \d+s before sending$/);
    assert.equal(desktopMenu.width, 352, 'desktop popover should be 352px wide');
    // With ••• among the tools at the row's start, the popover opens toward the room and
    // stays on the card, its edge on the button's, instead of hanging back past the card.
    const popPlace = await tab.evaluate(`(() => {
      const s = document.querySelector('.compose-more-surface').getBoundingClientRect();
      const card = document.querySelector('.compose-sheet').getBoundingClientRect();
      const b = document.querySelector('.compose-more-btn').getBoundingClientRect();
      return { onCard: s.left >= card.left && s.right <= card.right, alignedToButton: Math.abs(s.left - b.left) <= 1 };
    })()`);
    assert.deepEqual(popPlace, { onCard: true, alignedToButton: true });

    // Turn on Mark as sensitive and Proof of work, pick 20 bits.
    await tab.evaluate(`(() => {
      document.querySelector('[data-option="sensitive"] .compose-ios-switch').click();
      document.querySelector('[data-option="pow"] .compose-ios-switch').click();
    })()`);
    await sleep(120);
    await tab.evaluate(`document.querySelector('[data-pow-bits="20"]').click()`);
    await sleep(120);

    const activeState = await tab.evaluate(`(() => ({
      activeDot: !document.querySelector('.compose-more-btn .compose-more-dot').classList.contains('hidden'),
      powSub: document.querySelector('[data-option="pow"] .compose-more-copy span').textContent.trim(),
      powPills: [...document.querySelectorAll('[data-pow-bits]')].map((el) => el.textContent.trim()),
      chips: [...document.querySelectorAll('#compose-opt-chips .compose-opt-chip-main span')].map((el) => el.textContent.trim()),
    }))()`);
    assert.equal(activeState.activeDot, true);
    assert.match(activeState.powSub, /^20 bits · /);
    assert.deepEqual(activeState.powPills, ['16', '18', '20', '22']);
    assert.deepEqual(activeState.chips, ['Sensitive (NSFW)', 'PoW 20b']);

    // The pills ride the tools row rather than adding a row of their own: same line,
    // flush with its far end, and the row keeps its button height.
    const pillsRow = await tab.evaluate(`(() => {
      const rowEl = document.getElementById('compose-actions');
      const row = rowEl.getBoundingClientRect();
      const chipsEl = document.getElementById('compose-opt-chips');
      const chips = chipsEl.getBoundingClientRect();
      const more = document.querySelector('#compose-actions .compose-more-btn').getBoundingClientRect();
      return {
        inRow: chipsEl.parentElement === rowEl,
        rowH: Math.round(row.height),
        sameLine: Math.abs((chips.top + chips.bottom) / 2 - (more.top + more.bottom) / 2) <= 2,
        flushEnd: Math.abs(Math.round(row.right - chips.right)) <= 2,
      };
    })()`);
    assert.deepEqual(pillsRow, { inRow: true, rowH: 38, sameLine: true, flushEnd: true });

    // Dismiss with Escape, then remove NSFW chip via its × button.
    await tab.press('Escape');
    // It leaves with a short transition: wait for it to be gone rather than a fixed time.
    for (let i = 0; i < 15 && !(await tab.evaluate(`!document.querySelector('.compose-more-layer')`)); i++) await sleep(100);
    assert.equal(await tab.evaluate(`!document.querySelector('.compose-more-layer')`), true);

    await tab.evaluate(`document.querySelector('#compose-opt-chips .compose-opt-chip.is-nsfw .compose-opt-chip-x').click()`);
    await sleep(100);
    const afterClearOne = await tab.evaluate(`(() => ({
      activeDot: !document.querySelector('.compose-more-btn .compose-more-dot').classList.contains('hidden'),
      chips: [...document.querySelectorAll('#compose-opt-chips .compose-opt-chip-main span')].map((el) => el.textContent.trim()),
    }))()`);
    assert.equal(afterClearOne.activeDot, true);
    assert.deepEqual(afterClearOne.chips, ['PoW 20b']);

    // Clear PoW chip too -> active dot hides.
    await tab.evaluate(`document.querySelector('#compose-opt-chips .compose-opt-chip.is-pow .compose-opt-chip-x').click()`);
    await sleep(100);
    assert.equal(await tab.evaluate(`document.querySelector('.compose-more-btn .compose-more-dot').classList.contains('hidden')`), true);

    // Switch to Poll tab: the poll's menu has the same rows.
    await tab.evaluate(`[...document.querySelectorAll('.compose-mode')].find((b) => b.textContent.trim() === 'Poll').click()`);
    await sleep(200);
    await tab.evaluate(`document.querySelector('.compose-more-btn').click()`);
    await sleep(120);
    const pollLabels = await tab.evaluate(`[...document.querySelectorAll('.compose-more-surface .compose-more-copy strong')].map((el) => el.textContent.trim())`);
    assert.ok(pollLabels.includes('Mark as sensitive'));
    assert.ok(pollLabels.includes('Proof of work'));

    // Docked bar hides #compose-count while keeping #compose-post flush-right (not next to the left chevron).
    await tab.evaluate(`document.querySelector('.compose-more-btn').click()`);
    await sleep(100);
    await tab.viewport({ width: 1100, height: 420, scale: 1 });
    await sleep(250);
    const docked = await tab.evaluate(`(() => {
      const dock = document.getElementById('compose-dock');
      const post = document.getElementById('compose-post');
      const count = document.getElementById('compose-count');
      const dr = dock.getBoundingClientRect();
      const pr = post.getBoundingClientRect();
      return {
        isDocked: dock.classList.contains('is-docked'),
        countDisplay: getComputedStyle(count).display,
        rightInset: Math.round(dr.right - pr.right),
        leftGap: Math.round(pr.left - dr.left),
      };
    })()`);
    assert.equal(docked.isDocked, true, 'short viewport should dock the Post bar');
    assert.equal(docked.countDisplay, 'none', 'docked bar should hide redundant #compose-count');
    assert.ok(docked.rightInset <= 32, `docked Post button should sit flush-right (rightInset=${docked.rightInset})`);
    assert.ok(docked.leftGap > 200, `docked Post button should not sit on the left side (leftGap=${docked.leftGap})`);

    // Opening More options on a scrollable desktop viewport follows the trigger on scroll and closes once hidden under the dock.
    await tab.viewport({ width: 1100, height: 520, scale: 1 });
    await sleep(150);
    await tab.evaluate(`(() => {
      document.querySelector('.compose-more-btn').scrollIntoView({ block: 'center' });
    })()`);
    await sleep(120);
    await tab.evaluate(`document.querySelector('.compose-more-btn').click()`);
    await sleep(120);
    const beforeScroll = await tab.evaluate(`(() => {
      const s = document.querySelector('.compose-more-surface').getBoundingClientRect();
      const b = document.querySelector('.compose-more-btn').getBoundingClientRect();
      return { sTop: Math.round(s.top), sBottom: Math.round(s.bottom), bTop: Math.round(b.top), bBottom: Math.round(b.bottom) };
    })()`);
    await tab.evaluate(`window.scrollBy(0, 60)`);
    await sleep(120);
    const afterScroll = await tab.evaluate(`(() => {
      const surface = document.querySelector('.compose-more-surface');
      const b = document.querySelector('.compose-more-btn').getBoundingClientRect();
      if (!surface) return { closed: true, bTop: Math.round(b.top) };
      const s = surface.getBoundingClientRect();
      return { closed: false, sTop: Math.round(s.top), sBottom: Math.round(s.bottom), bTop: Math.round(b.top), bBottom: Math.round(b.bottom) };
    })()`);
    if (!afterScroll.closed) {
      assert.notEqual(afterScroll.sTop, beforeScroll.sTop, 'popover should move with trigger on scroll');
      const gapAbove = Math.abs(afterScroll.bTop - afterScroll.sBottom);
      const gapBelow = Math.abs(afterScroll.sTop - afterScroll.bBottom);
      assert.ok(Math.min(gapAbove, gapBelow) <= 12, `popover should stay anchored near trigger after scroll (above=${gapAbove}, below=${gapBelow})`);
    }
    // Scrolling back to top so the trigger drops behind the docked Post bar should close the popover.
    await tab.evaluate(`window.scrollTo(0, 0)`);
    await sleep(150);
    const closedUnderDock = await tab.evaluate(`(() => {
      const dock = document.querySelector('.compose-dock.is-docked');
      const b = document.querySelector('.compose-more-btn').getBoundingClientRect();
      const triggerHidden = dock ? b.top >= dock.getBoundingClientRect().top : b.top >= window.innerHeight;
      return { triggerHidden, hasPopover: !!document.querySelector('.compose-more-surface') };
    })()`);
    if (closedUnderDock.triggerHidden) {
      assert.equal(closedUnderDock.hasPopover, false, 'popover should auto-close when trigger scrolls behind dock');
    }

    // Mobile viewport <= 640px renders anchored bottom sheet with grabber.
    await tab.viewport({ width: 390, height: 780, scale: 1 });
    await sleep(150);
    await tab.evaluate(`(() => {
      if (!document.querySelector('.compose-more-surface')) document.querySelector('.compose-more-btn').click();
    })()`);
    await sleep(400); // the sheet slides up for 220ms
    const mobileSheet = await tab.evaluate(`(() => {
      const surface = document.querySelector('.compose-more-surface');
      const grabber = surface.querySelector('.compose-more-grabber');
      const pr = surface.getBoundingClientRect();
      const gr = grabber.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      return {
        bottomGap: Math.abs(Math.round(window.innerHeight - pr.bottom)),
        fullWidth: Math.abs(Math.round(pr.width) - vw) <= 2,
        grabberShown: gr.width > 20 && gr.height >= 3,
      };
    })()`);
    assert.equal(mobileSheet.bottomGap, 0, 'mobile sheet should sit flush on bottom edge');
    assert.equal(mobileSheet.fullWidth, true, 'mobile sheet should span viewport width');
    assert.equal(mobileSheet.grabberShown, true, 'mobile sheet should display grabber bar');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('Long-form boxed .lf-title and cover picker Replace + frosted cover badge', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await openComposer(x);
    await tab.viewport({ width: 1100, height: 860, scale: 1 });
    await tab.evaluate(`[...document.querySelectorAll('.compose-mode')].find((b) => b.textContent.trim() === 'Recipe').click()`);
    await sleep(250);

    const desktopTitle = await tab.evaluate(`(() => {
      const s = getComputedStyle(document.querySelector('.lf-recipe .lf-title'));
      return { fontSize: s.fontSize, borderTopWidth: s.borderTopWidth, borderRadius: s.borderRadius };
    })()`);
    assert.equal(desktopTitle.fontSize, '22px');
    assert.equal(desktopTitle.borderTopWidth, '1px');
    assert.equal(desktopTitle.borderRadius, '10px');

    // Empty dropzone shows icon tile.
    const hasIconTile = await tab.evaluate(`(() => {
      const r = document.querySelector('.lf-recipe .lf-drop-ico').getBoundingClientRect();
      return r.width >= 36 && r.height >= 36;
    })()`);
    assert.equal(hasIconTile, true);

    // Add a cover photo by link and verify frosted badge + Replace button + remove button.
    await tab.evaluate(`(() => {
      document.querySelector('.lf-recipe .lf-img-more .lf-disclose').click();
      const i = document.querySelector('.lf-recipe .lf-url-input');
      i.value = 'https://example.com/recipe-cover.jpg';
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    })()`);
    await sleep(200);

    const coverUi = await tab.evaluate(`(() => {
      const c = document.querySelector('.lf-recipe .lf-cover');
      return {
        chip: c.querySelector('.lf-cover-chip').textContent.trim(),
        replace: c.querySelector('.lf-cover-actions .lf-cover-btn').textContent.trim(),
        hasRemove: !!c.querySelector('.lf-cover-actions .compose-thumb-x'),
      };
    })()`);
    assert.equal(coverUi.chip, 'Cover photo');
    assert.equal(coverUi.replace, 'Replace');
    assert.equal(coverUi.hasRemove, true);

    // Article tab uses Cover image badge and mobile title scales to 20px.
    await tab.evaluate(`[...document.querySelectorAll('.compose-mode')].find((b) => b.textContent.trim() === 'Article').click()`);
    await sleep(250);
    await tab.evaluate(`(() => {
      document.querySelector('.lf-article .lf-img-more .lf-disclose').click();
      const i = document.querySelector('.lf-article .lf-url-input');
      i.value = 'https://example.com/article-cover.jpg';
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    })()`);
    await sleep(200);
    assert.equal(await tab.evaluate(`document.querySelector('.lf-article .lf-cover .lf-cover-chip').textContent.trim()`), 'Cover image');

    await tab.viewport({ width: 390, height: 780, scale: 1 });
    await sleep(150);
    assert.equal(await tab.evaluate(`getComputedStyle(document.querySelector('.lf-article .lf-title')).fontSize`), '20px');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('Saved drafts hides poll editor, offers, errors, status, undocks bar, and New draft exits long-form', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await openComposer(x);
    await tab.viewport({ width: 1100, height: 860, scale: 1 });

    // Switch to Poll tab, enable NSFW chip, set an error + status line, and open Saved drafts.
    await tab.evaluate(`[...document.querySelectorAll('.compose-mode')].find((b) => b.textContent.trim() === 'Poll').click()`);
    await sleep(200);
    await tab.evaluate(`(() => {
      document.querySelector('.compose-more-btn').click();
    })()`);
    await sleep(100);
    await tab.evaluate(`document.querySelector('[role="switch"][aria-label="Mark as sensitive"]').click()`);
    await sleep(100);
    await tab.evaluate(`(() => {
      document.getElementById('compose-err').textContent = 'Test error';
      document.getElementById('compose-status').textContent = 'Test status';
      document.getElementById('compose-drafts-btn').classList.remove('hidden');
      document.getElementById('compose-drafts-btn').click();
    })()`);
    await sleep(200);

    const pollDrafts = await tab.evaluate(`(() => {
      const hiddenOf = (sel) => {
        const el = document.querySelector(sel);
        return !el || getComputedStyle(el).display === 'none';
      };
      return {
        paneVisible: getComputedStyle(document.getElementById('compose-drafts-pane')).display !== 'none',
        pollHidden: hiddenOf('.poll-editor'),
        modesHidden: hiddenOf('.lf-mode-row'),
        chipsHidden: hiddenOf('#compose-opt-chips'),
        errHidden: hiddenOf('#compose-err'),
        statusHidden: hiddenOf('#compose-status'),
        docked: document.getElementById('compose-dock').classList.contains('is-docked'),
      };
    })()`);
    assert.equal(pollDrafts.paneVisible, true, 'Saved drafts pane should be visible');
    assert.equal(pollDrafts.pollHidden, true, '.poll-editor must not leak underneath Saved drafts');
    assert.equal(pollDrafts.modesHidden, true, '.lf-mode-row must stay hidden on Saved drafts');
    assert.equal(pollDrafts.chipsHidden, true, '#compose-opt-chips must stay hidden on Saved drafts');
    assert.equal(pollDrafts.errHidden, true, '#compose-err must stay hidden on Saved drafts');
    assert.equal(pollDrafts.statusHidden, true, '#compose-status must stay hidden on Saved drafts');
    assert.equal(pollDrafts.docked, false, '#compose-dock must not stay docked over Saved drafts');

    // Back to composer restores the Poll editor.
    await tab.evaluate(`document.querySelector('#compose-drafts-pane .drafts-back').click()`);
    await sleep(150);
    assert.equal(await tab.evaluate(`getComputedStyle(document.querySelector('.poll-editor')).display !== 'none'`), true);

    // Article tab with an http:// link -> Saved drafts hides .lf-form and .http-row, and + New draft switches back to Note mode.
    await tab.evaluate(`[...document.querySelectorAll('.compose-mode')].find((b) => b.textContent.trim() === 'Article').click()`);
    await sleep(200);
    await tab.evaluate(`(() => {
      const ed = document.querySelector('.lf-article textarea');
      ed.value = 'Check http://example.com/link';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(450);
    await tab.evaluate(`(() => {
      document.getElementById('compose-drafts-btn').classList.remove('hidden');
      document.getElementById('compose-drafts-btn').click();
    })()`);
    await sleep(200);

    const artDrafts = await tab.evaluate(`(() => ({
      formHidden: getComputedStyle(document.querySelector('.lf-article')).display === 'none',
      httpHidden: [...document.querySelectorAll('.http-row')].every((el) => getComputedStyle(el).display === 'none'),
    }))()`);
    assert.equal(artDrafts.formHidden, true, '.lf-form must stay hidden on Saved drafts');
    assert.equal(artDrafts.httpHidden, true, '.http-row must stay hidden on Saved drafts');

    await tab.evaluate(`document.querySelector('#compose-drafts-pane .compose-drafts-new').click()`);
    await sleep(250);
    assert.equal(await tab.evaluate(`document.querySelector('.compose-sheet').dataset.mode`), 'note', '+ New draft from Article Saved drafts must return to Note mode');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
