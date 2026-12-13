'use strict';

// Real-extension browser tests for the collapsible 24h / 7d Zap Activity Graph
// in Sidecar's notifications modal:
//  - 24h / 7d bucketing + 7-day kind:9735 backfill even when mixed notifications fill 1d
//  - Mute list exclusion on zap receipts
//  - Pointer scrubbing + leave reset
//  - Collapse/expand + auto-expand on period click + chrome.storage.local persistence
//  - Live kind:9735 arrival updates chart in place
//  - No horizontal overflow in narrow (320px) / RTL / light & dark themes

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

function makeZapReceipt(x, { createdAt, sats, by, noteId, live = false }) {
  const req = x.sign({
    kind: 9734,
    created_at: createdAt - 1,
    tags: [
      ...(noteId ? [['e', noteId]] : []),
      ['p', x.me],
      ['amount', String(sats * 1000)],
    ],
    content: '',
  }, by);
  const send = live ? x.push : x.put;
  return send({
    kind: 9735,
    created_at: createdAt,
    tags: [
      ...(noteId ? [['e', noteId]] : []),
      ['p', x.me],
      ['description', JSON.stringify(req)],
    ],
    content: '',
  }, by);
}

test('zap activity graph: 24h/7d backfill, mute filter, scrubbing, persistence, and live update', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const HOUR = 3600;
    const DAY = 86400;

    // Follow Bea; mute Cal so Cal's zap receipt must never be counted in the chart.
    x.put({ kind: 3, created_at: now - 9 * DAY, tags: [['p', x.bea]], content: '' }, 'me');
    x.put({ kind: 10000, created_at: now - 8 * DAY, tags: [['p', x.cal]], content: '' }, 'me');
    x.put({ kind: 0, created_at: now - 8 * DAY, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
    const mine = x.put({ kind: 1, created_at: now - 7 * DAY, tags: [], content: 'My note' }, 'me');

    // 26 non-zap replies in the last 12h so NOTIF_SPANS' mixed notification load stops at 1 day.
    for (let i = 0; i < 26; i++) {
      x.put({
        kind: 1,
        created_at: now - 600 - i * 120,
        tags: [['e', mine.id, '', 'root'], ['p', x.me]],
        content: 'Reply #' + i,
      }, 'bea');
    }

    // Two valid zaps in the last 24h (clamped to today's local day so 7d bucket/scrub assertions
    // stay deterministic right after midnight): 210 + 1000 = 1,210 sats -> "1.2k sats".
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayStartSec = Math.floor(todayStart.getTime() / 1000);
    makeZapReceipt(x, { createdAt: Math.max(todayStartSec, now - 30 * 60), sats: 210, by: 'bea', noteId: mine.id });
    makeZapReceipt(x, { createdAt: Math.max(todayStartSec, now - 3 * HOUR), sats: 1000, by: 'bea', noteId: mine.id });
    // One valid zap 4 days ago (outside 1-day mixed screenful!): +5,000 sats -> "6.2k sats" in 7d.
    makeZapReceipt(x, { createdAt: now - 4 * DAY, sats: 5000, by: 'bea', noteId: mine.id });
    // One muted zap from Cal inside 24h -> must be excluded from both 24h and 7d.
    makeZapReceipt(x, { createdAt: now - 15 * 60, sats: 99999, by: 'cal', noteId: mine.id });

    await x.reload();

    // The bell opens on All, whose chart is the combined one; the zap chart is the Zaps tab's.
    const toZaps = () => x.evaluate(`document.querySelector('#modal .modal-tabs .modal-tab[data-filter="zaps"]')?.click()`);

    // Open notifications modal and wait for initial 24h chart data to settle.
    for (let i = 0; i < 15; i++) {
      await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
      await sleep(1200);
      await toZaps();
      const countText = await x.evaluate(`document.querySelector('#modal .zap-chart-count')?.textContent || ''`);
      if (countText.includes('2')) break;
      await x.evaluate(`document.querySelector('#modal .modal-x')?.click()`);
      await sleep(500);
    }

    // 1. Default 24h state
    const initial = await x.evaluate(`(() => {
      const slot = document.querySelector('#modal .zap-chart-slot');
      const line = document.querySelector('#modal .zap-chart-line');
      const area = document.querySelector('#modal .zap-chart-area');
      const btn24 = document.querySelector('#modal .zap-period-btn[data-period="24h"]');
      const toggle = document.querySelector('#modal .zap-chart-toggle');
      return {
        open: !!slot && slot.classList.contains('open') && slot.getBoundingClientRect().height > 50,
        active24: btn24 && btn24.classList.contains('active') && btn24.getAttribute('aria-pressed') === 'true',
        expanded: toggle && toggle.getAttribute('aria-expanded') === 'true',
        count: document.querySelector('#modal .zap-chart-count')?.textContent,
        sats: document.querySelector('#modal .zap-chart-sats')?.textContent,
        range: document.querySelector('#modal .zap-chart-range')?.textContent,
        lineD: line ? line.getAttribute('d') : '',
        areaD: area ? area.getAttribute('d') : '',
      };
    })()`);
    assert.equal(initial.open, true);
    assert.equal(initial.active24, true);
    assert.equal(initial.expanded, true);
    assert.equal(initial.count, '2 zaps');
    assert.equal(initial.sats, '1.2k sats');
    assert.equal(initial.range, 'Last 24h');
    assert.ok(initial.lineD.startsWith('M ') && !initial.lineD.includes('NaN'));
    assert.ok(initial.areaD.endsWith(' Z') && !initial.areaD.includes('NaN'));

    // 2. Switch to 7d — verifies 7d kind:9735 backfill brings in the 4-day-old zap and excludes muted Cal.
    await x.evaluate(`document.querySelector('#modal .zap-period-btn[data-period="7d"]').click()`);
    await x.waitFor(`document.querySelector('#modal .zap-chart-count')?.textContent === '3 zaps'`, 10000);
    const week = await x.evaluate(`({
      count: document.querySelector('#modal .zap-chart-count')?.textContent,
      sats: document.querySelector('#modal .zap-chart-sats')?.textContent,
      range: document.querySelector('#modal .zap-chart-range')?.textContent,
      dots: document.querySelectorAll('#modal .zap-chart-dot').length,
      active7: document.querySelector('#modal .zap-period-btn[data-period="7d"]')?.classList.contains('active'),
    })`);
    assert.equal(week.count, '3 zaps');
    assert.equal(week.sats, '6.2k sats');
    assert.equal(week.range, 'Last 7 days');
    assert.equal(week.dots, 2); // today + 4 days ago
    assert.equal(week.active7, true);

    // 3. Pointer scrubbing updates header and shows hover marker; pointerleave resets.
    const scrubbed = await x.evaluate(`(() => {
      const svg = document.querySelector('#modal .zap-chart-svg');
      const rect = svg.getBoundingClientRect();
      // Scrub near the right edge (today's bucket: 2 zaps, 1.2k sats)
      svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rect.right - 12, clientY: rect.top + 30 }));
      const during = {
        hoverVisible: !document.querySelector('#modal .zap-chart-hover').classList.contains('hidden'),
        count: document.querySelector('#modal .zap-chart-count')?.textContent,
        sats: document.querySelector('#modal .zap-chart-sats')?.textContent,
        range: document.querySelector('#modal .zap-chart-range')?.textContent,
      };
      svg.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
      const after = {
        hoverHidden: document.querySelector('#modal .zap-chart-hover').classList.contains('hidden'),
        count: document.querySelector('#modal .zap-chart-count')?.textContent,
        range: document.querySelector('#modal .zap-chart-range')?.textContent,
      };
      return { during, after };
    })()`);
    assert.equal(scrubbed.during.hoverVisible, true);
    assert.equal(scrubbed.during.count, '2 zaps');
    assert.equal(scrubbed.during.sats, '1.2k sats');
    assert.notEqual(scrubbed.during.range, 'Last 7 days');
    assert.equal(scrubbed.after.hoverHidden, true);
    assert.equal(scrubbed.after.count, '3 zaps');
    assert.equal(scrubbed.after.range, 'Last 7 days');

    // 4. Collapse persists across reload; clicking 24h while collapsed auto-expands.
    // It folds away over a moment, as the wallet's chart does, rather than vanishing: the
    // click starts its height and fade transitions. (The test page is a hidden document,
    // where the browser does not advance them, so they are read and then finished.)
    const slotH = `document.querySelector('#modal .zap-chart-slot').getBoundingClientRect().height`;
    const motion = await x.evaluate(`(() => {
      const slot = document.querySelector('#modal .zap-chart-slot');
      document.querySelector('#modal .zap-chart-toggle').click();
      getComputedStyle(slot).gridTemplateRows;
      const anims = slot.getAnimations();
      const out = anims.map((a) => a.transitionProperty + ' ' + a.effect.getTiming().duration).sort();
      anims.forEach((a) => a.finish());
      return out;
    })()`);
    assert.deepEqual(motion, ['grid-template-rows 240', 'opacity 180']);
    assert.equal(await x.evaluate(`document.querySelector('#modal .zap-chart-slot').classList.contains('open')`), false);
    assert.equal(await x.evaluate(slotH), 0);
    assert.equal(await x.evaluate(`document.querySelector('#modal .zap-chart-slot').inert`), true, 'a closed chart is out of the tab order');
    const savedCollapsed = await x.evaluate(`chrome.storage.local.get(['zapChartPeriod', 'zapChartOpen'])`);
    assert.equal(savedCollapsed.zapChartPeriod, '7d');
    assert.equal(savedCollapsed.zapChartOpen, false);

    await x.reload();
    await sleep(1000);
    await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
    await x.waitFor(`!!document.querySelector('#modal .zap-activity-bar')`, 10000);
    await toZaps();
    assert.equal(await x.evaluate(`document.querySelector('#modal .zap-chart-slot').classList.contains('open')`), false, 'stays collapsed after reload');

    // Click 24h while collapsed -> auto-expands to 24h
    await x.evaluate(`document.querySelector('#modal .zap-period-btn[data-period="24h"]').click()`);
    await x.waitFor(`document.querySelector('#modal .zap-chart-slot').classList.contains('open')`, 5000);
    assert.equal(await x.evaluate(`document.querySelector('#modal .zap-chart-range')?.textContent`), 'Last 24h');
    const savedExpanded = await x.evaluate(`chrome.storage.local.get(['zapChartPeriod', 'zapChartOpen'])`);
    assert.equal(savedExpanded.zapChartPeriod, '24h');
    assert.equal(savedExpanded.zapChartOpen, true);

    // 5. Live zap arrival updates chart count and sats in place.
    const liveNow = Math.floor(Date.now() / 1000);
    makeZapReceipt(x, { createdAt: liveNow, sats: 800, by: 'bea', noteId: mine.id, live: true });
    await x.waitFor(`document.querySelector('#modal .zap-chart-count')?.textContent === '3 zaps'`, 10000);
    assert.equal(await x.evaluate(`document.querySelector('#modal .zap-chart-sats')?.textContent`), '2k sats');

    // 6. Narrow width (320px), RTL, and light theme (industria) layout sanity — no horizontal overflow.
    const layoutCheck = await x.evaluate(`(() => {
      document.documentElement.setAttribute('data-theme', 'industria');
      document.documentElement.dir = 'rtl';
      const modal = document.getElementById('modal');
      modal.style.width = '320px';
      const sec = modal.querySelector('.zap-activity-section');
      const bar = modal.querySelector('.zap-activity-bar');
      const card = modal.querySelector('.zap-chart');
      return {
        secOverflow: sec.scrollWidth > sec.clientWidth + 1,
        barOverflow: bar.scrollWidth > bar.clientWidth + 1,
        cardOverflow: card.scrollWidth > card.clientWidth + 1,
      };
    })()`);
    assert.deepEqual(layoutCheck, { secOverflow: false, barOverflow: false, cardOverflow: false });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('notification tabs: All, Notes, Reactions, Zaps, Polls, chart visibility, and live arrival', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const DAY = 86400;

    x.put({ kind: 3, created_at: now - 9 * DAY, tags: [['p', x.bea]], content: '' }, 'me');
    x.put({ kind: 0, created_at: now - 8 * DAY, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
    const mine = x.put({ kind: 1, created_at: now - 7 * DAY, tags: [], content: 'My note' }, 'me');
    // Include a poll of ours so Polls joins the same tab bar with no duplicate "All".
    x.put({ kind: 1068, created_at: now - 6 * DAY, tags: [['option', 'a', 'A'], ['option', 'b', 'B'], ['polltype', 'singlechoice']], content: 'Test poll?' }, 'me');

    const replyEv = x.put({
      kind: 1,
      created_at: now - 300,
      tags: [['e', mine.id, '', 'root'], ['p', x.me]],
      content: 'Hello from Bea',
    }, 'bea');
    const reactEv = x.put({
      kind: 7,
      created_at: now - 240,
      tags: [['e', mine.id], ['p', x.me]],
      content: '+',
    }, 'bea');
    const repostEv = x.put({
      kind: 6,
      created_at: now - 180,
      tags: [['e', mine.id], ['p', x.me]],
      content: '',
    }, 'bea');
    const recentZap = makeZapReceipt(x, { createdAt: now - 120, sats: 210, by: 'bea', noteId: mine.id });

    await x.reload();

    for (let i = 0; i < 15; i++) {
      await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
      await sleep(1000);
      const ok = await x.evaluate(`document.querySelectorAll('#modal .notif-item').length >= 4 && document.querySelectorAll('#modal .modal-tabs .modal-tab.icon-tab').length === 5`);
      if (ok) break;
      await x.evaluate(`document.querySelector('#modal .modal-x')?.click()`);
      await sleep(500);
    }

    const readIds = () => x.evaluate(`[...document.querySelectorAll('#modal .notif-list .notif-item')].map((el) => el.dataset.notifId)`);
    const chartVisible = () => x.evaluate(`!document.querySelector('#modal .zap-activity-section').classList.contains('hidden')`);

    // 0. Single unified icon-tab bar: 5 icon tabs with accessible labels and SVG glyphs.
    const tabMeta = await x.evaluate(`[...document.querySelectorAll('#modal .modal-tabs .modal-tab.icon-tab')].map((el) => ({
      label: el.getAttribute('aria-label'),
      hasSvg: !!el.querySelector('.tab-glyph svg'),
    }))`);
    assert.deepEqual(tabMeta, [
      { label: 'All', hasSvg: true },
      { label: 'Notes', hasSvg: true },
      { label: 'Reactions', hasSvg: true },
      { label: 'Zaps', hasSvg: true },
      { label: 'Polls', hasSvg: true },
    ]);

    const topGap = (sel) => x.evaluate(`(() => {
      const bar = document.querySelector('#modal .modal-tabs').getBoundingClientRect();
      const el = document.querySelector('#modal ${sel}').getBoundingClientRect();
      return Math.round(el.top - bar.bottom);
    })()`);

    // 1. Default All: all 4 notifications shown, zap chart section visible with top breathing room.
    assert.deepEqual(new Set(await readIds()), new Set([replyEv.id, reactEv.id, repostEv.id, recentZap.id]));
    assert.equal(await chartVisible(), true);
    assert.equal(await x.evaluate(`document.querySelector('#modal .modal-tabs .modal-tab[data-filter="all"]').classList.contains('active')`), true);
    assert.ok(await topGap('.zap-activity-section') >= 12, 'All page leaves top padding below tab bar');

    const chartTitle = () => x.evaluate(`document.querySelector('#modal .zap-activity-title')?.textContent`);
    assert.equal(await chartTitle(), 'Activity');

    // 2. Notes: only reply shown, with its own chart above the list.
    await x.evaluate(`document.querySelector('#modal .modal-tabs .modal-tab[data-filter="notes"]').click()`);
    assert.deepEqual(await readIds(), [replyEv.id]);
    assert.equal(await chartVisible(), true);
    assert.equal(await chartTitle(), 'Note activity');
    assert.ok(await topGap('.zap-activity-section') >= 12, 'Notes page leaves top padding below tab bar');

    // 3. Reactions: emoji reaction + repost shown, with their chart above the list.
    await x.evaluate(`document.querySelector('#modal .modal-tabs .modal-tab[data-filter="reactions"]').click()`);
    assert.deepEqual(new Set(await readIds()), new Set([reactEv.id, repostEv.id]));
    assert.equal(await chartVisible(), true);
    assert.equal(await chartTitle(), 'Reaction activity');
    assert.ok(await topGap('.zap-activity-section') >= 12, 'Reactions page leaves top padding below tab bar');

    // 4. Zaps: only zap shown, zap chart section visible again with top breathing room and bold zap numbers.
    await x.evaluate(`document.querySelector('#modal .modal-tabs .modal-tab[data-filter="zaps"]').click()`);
    assert.deepEqual(await readIds(), [recentZap.id]);
    assert.equal(await chartVisible(), true);
    assert.equal(await chartTitle(), 'Zap activity');
    assert.ok(await topGap('.zap-activity-section') >= 12, 'Zaps page leaves top padding below tab bar');
    const zapWeights = await x.evaluate(`(() => {
      const w = (sel) => Number(getComputedStyle(document.querySelector('#modal ' + sel)).fontWeight);
      const amt = document.querySelector('#modal .notif-list .notif-zap-amount');
      return {
        rowAmtText: amt ? amt.textContent : '',
        rowAmtWeight: amt ? Number(getComputedStyle(amt).fontWeight) : 0,
        chartCountWeight: w('.zap-chart-count'),
        chartSatsWeight: w('.zap-chart-sats'),
      };
    })()`);
    assert.equal(zapWeights.rowAmtText, '210 sats');
    assert.ok(zapWeights.rowAmtWeight >= 700, 'zap row amount is bold');
    assert.ok(zapWeights.chartCountWeight >= 700, 'zap chart count is bold');
    assert.ok(zapWeights.chartSatsWeight >= 700, 'zap chart sats is bold');

    // 5. Polls tab switches pane with top breathing room before the list card, then tapping Zaps returns cleanly.
    await x.evaluate(`document.querySelector('#modal .modal-tabs .modal-tab[aria-label="Polls"]').click()`);
    assert.equal(await x.evaluate(`document.querySelector('#modal .notif-scroll').classList.contains('hidden')`), true);
    await x.waitFor(`!!document.querySelector('#modal .notif-scroll:not(.hidden) .poll-row')`, 10000);
    assert.ok(await topGap('.notif-scroll:not(.hidden) > .list.flat') >= 12, 'Polls page leaves top padding below tab bar');
    await x.evaluate(`document.querySelector('#modal .modal-tabs .modal-tab[data-filter="zaps"]').click()`);
    assert.equal(await x.evaluate(`document.querySelector('#modal .notif-scroll').classList.contains('hidden')`), false);
    assert.deepEqual(await readIds(), [recentZap.id]);

    // 6. Live reply while Zaps is active stays out of Zaps, then shows up in Notes.
    await x.waitFor(`!document.querySelector('#modal .notif-refresh.spinning')`, 10000);
    const liveReply = x.push({
      kind: 1,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['e', mine.id, '', 'root'], ['p', x.me]],
      content: 'Live reply while filtered',
    }, 'bea');
    await sleep(1200);
    assert.deepEqual(await readIds(), [recentZap.id], 'live reply must not appear under Zaps');

    await x.evaluate(`document.querySelector('#modal .modal-tabs .modal-tab[data-filter="notes"]').click()`);
    await x.waitFor(`[...document.querySelectorAll('#modal .notif-list .notif-item')].some((el) => el.dataset.notifId === ${JSON.stringify(liveReply.id)})`, 8000);
    assert.deepEqual(new Set(await readIds()), new Set([replyEv.id, liveReply.id]));

    // 7. Narrow 320px + RTL sanity on unified icon-tab bar (no overflow).
    const tabOverflow = await x.evaluate(`(() => {
      document.documentElement.dir = 'rtl';
      document.getElementById('modal').style.width = '320px';
      const bar = document.querySelector('#modal .modal-tabs');
      return bar.scrollWidth > bar.clientWidth + 1;
    })()`);
    assert.equal(tabOverflow, false);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

