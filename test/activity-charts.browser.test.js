'use strict';

// The bell's activity charts beyond zaps, in the real extension:
//  - Notes and Reactions tabs each draw their own chart, titled for the tab
//  - All draws zaps, notes and reactions together, a line each in its own color
//  - the 7-day backfill reaches notes and reactions the mixed screenful stopped short of
//  - muted senders are never counted, and neither is a stranger the bell folds away,
//    so a chart counts what its list shows

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 240000 };

function makeZapReceipt(x, { createdAt, sats, by, noteId }) {
  const req = x.sign({
    kind: 9734,
    created_at: createdAt - 1,
    tags: [['e', noteId], ['p', x.me], ['amount', String(sats * 1000)]],
    content: '',
  }, by);
  return x.put({
    kind: 9735,
    created_at: createdAt,
    tags: [['e', noteId], ['p', x.me], ['description', JSON.stringify(req)]],
    content: '',
  }, by);
}

const summary = `(() => {
  const items = [...document.querySelectorAll('#modal .activity-sum-item')];
  const out = {};
  for (const el of items) {
    const type = ['zaps', 'notes', 'reactions'].find((k) => el.classList.contains('activity-series-' + k));
    out[type] = el.querySelector('.activity-sum-count').textContent;
  }
  return out;
})()`;

test('activity charts: Notes, Reactions and All, with the week backfilled, mutes and strangers left out', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const DAY = 86400;
    // Inside today's local day, so the 24h and 7d buckets agree right after midnight.
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const recent = (secsAgo) => Math.max(Math.floor(todayStart.getTime() / 1000), now - secsAgo);

    // Bea is followed; Cal is muted; Dan is a stranger.
    x.put({ kind: 3, created_at: now - 9 * DAY, tags: [['p', x.bea]], content: '' }, 'me');
    x.put({ kind: 3, created_at: now - 9 * DAY, tags: [], content: '' }, 'bea');
    x.put({ kind: 10000, created_at: now - 8 * DAY, tags: [['p', x.cal]], content: '' }, 'me');
    x.put({ kind: 0, created_at: now - 8 * DAY, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
    const mine = x.put({ kind: 1, created_at: now - 7 * DAY, tags: [], content: 'My note' }, 'me');
    const reply = (who, at, i) => x.put({ kind: 1, created_at: at, tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: 'Reply ' + who + ' ' + i }, who);

    // 30 replies from Bea today: more than the mixed screenful (NOTIF_SPANS stops at 25).
    for (let i = 0; i < 30; i++) reply('bea', recent(300 + i * 60), i);
    // One three days ago, which only the week's backfill reaches.
    reply('bea', now - 3 * DAY, 99);
    // Muted Cal and stranger Dan, today.
    reply('cal', recent(200), 0);
    for (let i = 0; i < 3; i++) x.put({ kind: 1, created_at: recent(250 + i), tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: 'BUY NOW cheap sats click here http://spam.example/' + i }, 'dan');

    // Reactions: four today and a repost, one five days ago.
    for (let i = 0; i < 4; i++) x.put({ kind: 7, created_at: recent(400 + i * 30), tags: [['e', mine.id], ['p', x.me]], content: '+' }, 'bea');
    x.put({ kind: 6, created_at: recent(500), tags: [['e', mine.id], ['p', x.me]], content: '' }, 'bea');
    x.put({ kind: 7, created_at: now - 5 * DAY, tags: [['e', mine.id], ['p', x.me]], content: '🔥' }, 'bea');

    // Zaps: two today.
    makeZapReceipt(x, { createdAt: recent(600), sats: 210, by: 'bea', noteId: mine.id });
    makeZapReceipt(x, { createdAt: recent(700), sats: 1000, by: 'bea', noteId: mine.id });

    await x.reload();

    // Open once the network has sorted Dan out of the list, and the week has loaded.
    let ready = false;
    for (let i = 0; i < 30 && !ready; i++) {
      await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
      await sleep(1500);
      const s = await x.evaluate(summary);
      ready = s.notes === '30' && s.zaps === '2';
      if (!ready) { await x.evaluate(`document.querySelector('#modal .modal-x')?.click()`); await sleep(500); }
    }
    assert.ok(ready, 'the bell never opened sorted with the day loaded: ' + JSON.stringify(await x.evaluate(summary)));

    // Dan's three are in the bell, folded into the group below the list once it is read to
    // the end, and that is why the Notes count above is 30 and not 33.
    for (let k = 0; k < 8 && await x.evaluate(`!!document.querySelector('#modal .notif-load-more')`); k++) {
      await x.evaluate(`document.querySelector('#modal .notif-load-more').click()`);
      await sleep(1200);
    }
    await x.evaluate(`document.querySelector('#modal .notif-offnet-toggle')?.click()`);
    await sleep(300);
    const folded = await x.evaluate(`[...document.querySelectorAll('#modal .notif-offnet .notif-item[data-pubkey]')].map((r) => r.dataset.pubkey)`);
    const listed = await x.evaluate(`[...document.querySelectorAll('#modal .notif-item[data-pubkey]')].filter((r) => !r.closest('.notif-offnet')).map((r) => r.dataset.pubkey)`);
    assert.equal(folded.filter((pk) => pk === x.dan).length, 3, 'Dan folded away: ' + JSON.stringify(folded));
    assert.ok(!listed.includes(x.dan) && !listed.includes(x.cal));
    await x.evaluate(`document.querySelector('#modal .notif-scroll').scrollTop = 0`);

    // 1. All, 24h: one count per series, Cal never counted, Dan folded away and not counted.
    assert.equal(await x.evaluate(`document.querySelector('#modal .zap-activity-title').textContent`), 'Activity');
    assert.deepEqual(await x.evaluate(summary), { zaps: '2', notes: '30', reactions: '5' });
    const labels = await x.evaluate(`[...document.querySelectorAll('#modal .activity-sum-item')].map((el) => el.getAttribute('aria-label'))`);
    // In the tabs' order: notes, reactions, zaps.
    assert.deepEqual(labels, ['30 notes', '5 reactions', '2 zaps']);

    // Three lines, three colors, and no fills under them.
    const lines = await x.evaluate(`[...document.querySelectorAll('#modal .zap-chart-svg .activity-series')].map((g) => ({
      type: ['zaps', 'notes', 'reactions'].find((k) => g.classList.contains('activity-series-' + k)),
      stroke: getComputedStyle(g.querySelector('.zap-chart-line')).stroke,
      area: !!g.querySelector('.zap-chart-area'),
    }))`);
    assert.deepEqual(lines.map((l) => l.type).sort(), ['notes', 'reactions', 'zaps']);
    assert.equal(new Set(lines.map((l) => l.stroke)).size, 3, 'each line its own color: ' + JSON.stringify(lines));
    assert.ok(lines.every((l) => !l.area));
    // Each glyph in the summary wears its line's color, which is what makes it a legend.
    const glyphs = await x.evaluate(`Object.fromEntries([...document.querySelectorAll('#modal .activity-sum-glyph')].map((g) => [
      ['zaps', 'notes', 'reactions'].find((k) => g.classList.contains('activity-series-' + k)), getComputedStyle(g).color]))`);
    for (const l of lines) assert.equal(glyphs[l.type], l.stroke, l.type + ' glyph matches its line');

    // Scrubbing shows a dot on every line.
    const dots = await x.evaluate(`(() => {
      const svg = document.querySelector('#modal .zap-chart-svg');
      const r = svg.getBoundingClientRect();
      svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.right - 8, clientY: r.top + 20 }));
      const n = document.querySelectorAll('#modal .zap-chart-hover:not(.hidden) .zap-chart-hover-dot').length;
      svg.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
      return n;
    })()`);
    assert.equal(dots, 3);

    // 2. A week: the backfill adds the three-day-old reply and the five-day-old reaction.
    await x.evaluate(`document.querySelector('#modal .zap-period-btn[data-period="7d"]').click()`);
    await x.waitFor(`(${summary}).notes === '31' && (${summary}).reactions === '6'`, 15000);
    assert.deepEqual(await x.evaluate(summary), { zaps: '2', notes: '31', reactions: '6' });

    // 3. Notes and Reactions draw their own chart, with a fill, in their own color.
    const single = (filter) => x.evaluate(`(async () => {
      document.querySelector('#modal .modal-tabs .modal-tab[data-filter="${filter}"]').click();
      await new Promise((r) => setTimeout(r, 300));
      const g = document.querySelectorAll('#modal .zap-chart-svg .activity-series');
      return {
        title: document.querySelector('#modal .zap-activity-title').textContent,
        count: document.querySelector('#modal .zap-chart-count')?.textContent,
        sats: !!document.querySelector('#modal .zap-chart-sats'),
        series: g.length,
        area: !!document.querySelector('#modal .zap-chart-area'),
        stroke: g[0] ? getComputedStyle(g[0].querySelector('.zap-chart-line')).stroke : '',
        range: document.querySelector('#modal .zap-chart-range')?.textContent,
      };
    })()`);
    const notes = await single('notes');
    assert.deepEqual({ ...notes, stroke: undefined }, { title: 'Note activity', count: '31 notes', sats: false, series: 1, area: true, stroke: undefined, range: 'Last 7 days' });
    assert.equal(notes.stroke, lines.find((l) => l.type === 'notes').stroke);
    const reactions = await single('reactions');
    assert.deepEqual({ ...reactions, stroke: undefined }, { title: 'Reaction activity', count: '6 reactions', sats: false, series: 1, area: true, stroke: undefined, range: 'Last 7 days' });
    assert.equal(reactions.stroke, lines.find((l) => l.type === 'reactions').stroke);
    const zaps = await single('zaps');
    assert.equal(zaps.title, 'Zap activity');
    assert.equal(zaps.count, '2 zaps');
    assert.equal(zaps.sats, true);

    // 4. Narrow and right to left: the All summary and bar stay inside the card.
    await x.evaluate(`document.querySelector('#modal .modal-tabs .modal-tab[data-filter="all"]').click()`);
    const overflow = await x.evaluate(`(() => {
      document.documentElement.dir = 'rtl';
      document.getElementById('modal').style.width = '300px';
      const o = (sel) => { const el = document.querySelector('#modal ' + sel); return el.scrollWidth > el.clientWidth + 1; };
      return { bar: o('.zap-activity-bar'), card: o('.zap-chart'), head: o('.zap-chart-head') };
    })()`);
    assert.deepEqual(overflow, { bar: false, card: false, head: false });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a day busier than the fetch limit reads as "at least", and its line starts where the fetch does', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 3, created_at: now - 9 * 86400, tags: [['p', x.bea]], content: '' }, 'me');
    x.put({ kind: 3, created_at: now - 9 * 86400, tags: [], content: '' }, 'bea');
    const mine = x.put({ kind: 1, created_at: now - 7 * 86400, tags: [], content: 'My note' }, 'me');
    // 600 reactions over the last five hours: the relay sends the newest 500 and stops,
    // so the first hour of them is never fetched. Ten replies, well under the limit.
    for (let i = 0; i < 600; i++) x.put({ kind: 7, created_at: now - 60 - i * 30, tags: [['e', mine.id], ['p', x.me]], content: '+' }, 'bea');
    for (let i = 0; i < 10; i++) x.put({ kind: 1, created_at: now - 120 - i * 600, tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: 'Reply ' + i }, 'bea');
    await x.reload();
    await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
    await x.waitFor(`/\\+$/.test((${summary}).reactions || '')`, 20000);

    // 24h: the reactions are at least what was fetched; the replies are all there.
    const day = await x.evaluate(summary);
    assert.match(day.reactions, /^\d+\+$/);
    assert.ok(parseInt(day.reactions, 10) >= 500, day.reactions);
    assert.equal(day.notes, '10');
    assert.match(await x.evaluate(`document.querySelector('#modal .activity-series-reactions').getAttribute('aria-label')`), /^\d+\+ reactions$/);

    // The reactions line begins after the hours the fetch never reached, instead of lying
    // flat at zero across them; the replies' line spans the whole day.
    const span = await x.evaluate(`(() => {
      const first = (type) => {
        const d = document.querySelector('#modal .zap-chart-svg .activity-series-' + type + ' .zap-chart-line')?.getAttribute('d') || '';
        const m = d.match(/^M\\s*([\\d.]+)/);
        return m ? parseFloat(m[1]) : null;
      };
      return { notes: first('notes'), reactions: first('reactions') };
    })()`);
    assert.ok(span.notes != null && span.reactions != null, JSON.stringify(span));
    assert.ok(span.reactions > span.notes + 100, 'reactions drawn from the start of the day: ' + JSON.stringify(span));

    // Hovering an hour before the fetch's reach: no reactions dot, and an "at least" count.
    const early = await x.evaluate(`(() => {
      const svg = document.querySelector('#modal .zap-chart-svg');
      const r = svg.getBoundingClientRect();
      svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * 0.2, clientY: r.top + 20 }));
      const dot = (type) => { const g = document.querySelector('#modal .zap-chart-hover g.activity-series-' + type); return !!g && !g.classList.contains('hidden'); };
      const out = { reactionsDot: dot('reactions'), notesDot: dot('notes'), reactions: document.querySelector('#modal .activity-sum-item.activity-series-reactions .activity-sum-count').textContent };
      svg.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
      return out;
    })()`);
    assert.deepEqual(early, { reactionsDot: false, notesDot: true, reactions: '0+' });

    // A week: still at least, never a bare total.
    await x.evaluate(`document.querySelector('#modal .zap-period-btn[data-period="7d"]').click()`);
    await sleep(500);
    const week = await x.evaluate(summary);
    assert.match(week.reactions, /^\d+\+$/);
    assert.equal(week.notes, '10');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
