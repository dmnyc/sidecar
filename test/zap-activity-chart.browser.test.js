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

function makeZapReceipt(x, { createdAt, sats, by, noteId }) {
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
  return x.put({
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

    // Two valid zaps in the last 24h: 210 + 1000 = 1,210 sats -> "1.2k sats".
    makeZapReceipt(x, { createdAt: now - 30 * 60, sats: 210, by: 'bea', noteId: mine.id });
    makeZapReceipt(x, { createdAt: now - 3 * HOUR, sats: 1000, by: 'bea', noteId: mine.id });
    // One valid zap 4 days ago (outside 1-day mixed screenful!): +5,000 sats -> "6.2k sats" in 7d.
    makeZapReceipt(x, { createdAt: now - 4 * DAY, sats: 5000, by: 'bea', noteId: mine.id });
    // One muted zap from Cal inside 24h -> must be excluded from both 24h and 7d.
    makeZapReceipt(x, { createdAt: now - 15 * 60, sats: 99999, by: 'cal', noteId: mine.id });

    await x.reload();

    // Open notifications modal and wait for initial 24h chart data to settle.
    for (let i = 0; i < 15; i++) {
      await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
      await sleep(1200);
      const countText = await x.evaluate(`document.querySelector('#modal .zap-chart-count')?.textContent || ''`);
      if (countText.includes('2')) break;
      await x.evaluate(`document.querySelector('#modal .modal-x')?.click()`);
      await sleep(500);
    }

    // 1. Default 24h state
    const initial = await x.evaluate(`(() => {
      const card = document.querySelector('#modal .zap-chart');
      const line = document.querySelector('#modal .zap-chart-line');
      const area = document.querySelector('#modal .zap-chart-area');
      const btn24 = document.querySelector('#modal .zap-period-btn[data-period="24h"]');
      const toggle = document.querySelector('#modal .zap-chart-toggle');
      return {
        open: card && !card.classList.contains('hidden'),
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
    await x.evaluate(`document.querySelector('#modal .zap-chart-toggle').click()`);
    await sleep(300);
    assert.equal(await x.evaluate(`document.querySelector('#modal .zap-chart').classList.contains('hidden')`), true);
    const savedCollapsed = await x.evaluate(`chrome.storage.local.get(['zapChartPeriod', 'zapChartOpen'])`);
    assert.equal(savedCollapsed.zapChartPeriod, '7d');
    assert.equal(savedCollapsed.zapChartOpen, false);

    await x.reload();
    await sleep(1000);
    await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
    await x.waitFor(`!!document.querySelector('#modal .zap-activity-bar')`, 10000);
    assert.equal(await x.evaluate(`document.querySelector('#modal .zap-chart').classList.contains('hidden')`), true, 'stays collapsed after reload');

    // Click 24h while collapsed -> auto-expands to 24h
    await x.evaluate(`document.querySelector('#modal .zap-period-btn[data-period="24h"]').click()`);
    await x.waitFor(`!document.querySelector('#modal .zap-chart').classList.contains('hidden')`, 5000);
    assert.equal(await x.evaluate(`document.querySelector('#modal .zap-chart-range')?.textContent`), 'Last 24h');
    const savedExpanded = await x.evaluate(`chrome.storage.local.get(['zapChartPeriod', 'zapChartOpen'])`);
    assert.equal(savedExpanded.zapChartPeriod, '24h');
    assert.equal(savedExpanded.zapChartOpen, true);

    // 5. Live zap arrival updates chart count and sats in place.
    const liveNow = Math.floor(Date.now() / 1000);
    makeZapReceipt(x, { createdAt: liveNow, sats: 800, by: 'bea', noteId: mine.id });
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
