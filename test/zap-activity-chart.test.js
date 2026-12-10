'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const ZC = require('../zap-activity-chart');

const HOUR = 3600;
const DAY = 86400;

function sampleCubicBezierY(linePath) {
  const tokens = linePath.match(/[MC]|-?\d+(?:\.\d+)?/g) || [];
  let i = 0;
  let curY = 0;
  const ys = [];
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === 'M') {
      i++; // x
      curY = Number(tokens[i++]);
      ys.push(curY);
    } else if (cmd === 'C') {
      i++; // cp1x
      const cp1y = Number(tokens[i++]);
      i++; // cp2x
      const cp2y = Number(tokens[i++]);
      i++; // x1
      const y1 = Number(tokens[i++]);
      for (let step = 1; step <= 20; step++) {
        const t = step / 20;
        const mt = 1 - t;
        const y =
          mt * mt * mt * curY +
          3 * mt * mt * t * cp1y +
          3 * mt * t * t * cp2y +
          t * t * t * y1;
        ys.push(y);
      }
      curY = y1;
    }
  }
  return ys;
}

test('24h series produces 24 hourly buckets and excludes older zaps', () => {
  const now = Math.floor(new Date(2026, 3, 15, 14, 30, 0).getTime() / 1000);
  const zaps = [
    { id: 'z1', created_at: now - 10 * 60, sats: 21 },             // current hour (bucket 23)
    { id: 'z2', created_at: now - 20 * 60, sats: 100 },            // current hour (bucket 23)
    { id: 'z3', created_at: now - 3 * HOUR, sats: 500 },           // 3 hours ago (bucket 20)
    { id: 'z4', created_at: now - 23 * HOUR - 15 * 60, sats: 50 }, // oldest hour in window (bucket 0)
    { id: 'z-old', created_at: now - 25 * HOUR, sats: 9999 },      // outside 24h window
  ];
  const s = ZC.buildZapChartSeries(zaps, '24h', now, { locale: 'en-US' });
  assert.equal(s.period, '24h');
  assert.equal(s.buckets.length, 24);
  assert.equal(s.totalCount, 4);
  assert.equal(s.totalSats, 671);
  assert.equal(s.maxCount, 2);
  assert.equal(s.maxSats, 500);
  assert.equal(s.buckets[23].count, 2);
  assert.equal(s.buckets[23].sats, 121);
  assert.equal(s.buckets[20].count, 1);
  assert.equal(s.buckets[20].sats, 500);
  assert.equal(s.buckets[0].count, 1);
  assert.equal(s.buckets[0].sats, 50);
  assert.equal(s.buckets[23].label, '2p');
  assert.ok(s.buckets[23].fullLabel.includes('\u2013'));
});

test('7d series produces 7 daily buckets and excludes zaps older than 7 days', () => {
  const now = Math.floor(new Date(2026, 3, 15, 14, 30, 0).getTime() / 1000);
  const zaps = [
    { id: 'd0a', created_at: now - 60, sats: 210 },          // today (bucket 6)
    { id: 'd0b', created_at: now - 3600, sats: 40 },         // today (bucket 6)
    { id: 'd2', created_at: now - 2 * DAY, sats: 1000 },     // 2 days ago (bucket 4)
    { id: 'd6', created_at: now - 6 * DAY, sats: 5000 },     // 6 days ago (bucket 0)
    { id: 'd8', created_at: now - 8 * DAY, sats: 77777 },    // outside 7d window
  ];
  const s = ZC.buildZapChartSeries(zaps, '7d', now, { locale: 'en-US' });
  assert.equal(s.period, '7d');
  assert.equal(s.buckets.length, 7);
  assert.equal(s.totalCount, 4);
  assert.equal(s.totalSats, 6250);
  assert.equal(s.maxCount, 2);
  assert.equal(s.buckets[6].count, 2);
  assert.equal(s.buckets[6].sats, 250);
  assert.equal(s.buckets[4].count, 1);
  assert.equal(s.buckets[4].sats, 1000);
  assert.equal(s.buckets[0].count, 1);
  assert.equal(s.buckets[0].sats, 5000);
  assert.ok(s.buckets[6].label.length > 0);
  assert.ok(s.buckets[6].fullLabel.length > s.buckets[6].label.length);
});

test('deduplicates zaps by id and handles empty / malformed entries safely', () => {
  const now = Math.floor(new Date(2026, 3, 15, 12, 0, 0).getTime() / 1000);
  const empty = ZC.buildZapChartSeries([], '24h', now);
  assert.equal(empty.totalCount, 0);
  assert.equal(empty.totalSats, 0);
  assert.equal(empty.maxCount, 0);
  assert.equal(empty.buckets.length, 24);

  const dupes = ZC.buildZapChartSeries([
    { id: 'same', created_at: now - 10, sats: 100 },
    { id: 'same', created_at: now - 10, sats: 100 },
    null,
    { id: 'bad-ts', created_at: NaN, sats: 50 },
    { id: 'neg-sats', created_at: now - 5, sats: -20 },
  ], '24h', now);
  assert.equal(dupes.totalCount, 2);
  assert.equal(dupes.totalSats, 100);
});

test('computeYTicks always produces clean ascending integer ticks', () => {
  assert.deepEqual(ZC.computeYTicks(0), { yMax: 1, ticks: [0, 1] });
  assert.deepEqual(ZC.computeYTicks(1), { yMax: 1, ticks: [0, 1] });
  assert.deepEqual(ZC.computeYTicks(2), { yMax: 2, ticks: [0, 1, 2] });
  assert.deepEqual(ZC.computeYTicks(3), { yMax: 4, ticks: [0, 2, 4] });
  assert.deepEqual(ZC.computeYTicks(5), { yMax: 6, ticks: [0, 3, 6] });
  assert.deepEqual(ZC.computeYTicks(10), { yMax: 10, ticks: [0, 5, 10] });
  for (const m of [0, 1, 2, 3, 4, 7, 13, 99, 100, 251]) {
    const { yMax, ticks } = ZC.computeYTicks(m);
    assert.ok(yMax >= Math.max(1, m));
    assert.equal(ticks[0], 0);
    assert.equal(ticks[ticks.length - 1], yMax);
    for (let i = 0; i < ticks.length; i++) {
      assert.equal(Number.isInteger(ticks[i]), true);
      if (i > 0) assert.ok(ticks[i] > ticks[i - 1]);
    }
  }
});

test('xTickIndices returns expected tick positions for 24h and 7d', () => {
  assert.deepEqual(ZC.xTickIndices('24h'), [0, 6, 12, 18, 23]);
  assert.deepEqual(ZC.xTickIndices('7d'), [0, 1, 2, 3, 4, 5, 6]);
});

test('formatCompactSats formats small, k, and M amounts cleanly', () => {
  assert.equal(ZC.formatCompactSats(0), '0');
  assert.equal(ZC.formatCompactSats(-5), '0');
  assert.equal(ZC.formatCompactSats(21), '21');
  assert.equal(ZC.formatCompactSats(999), '999');
  assert.equal(ZC.formatCompactSats(1000), '1k');
  assert.equal(ZC.formatCompactSats(1500), '1.5k');
  assert.equal(ZC.formatCompactSats(25000), '25k');
  assert.equal(ZC.formatCompactSats(123456), '123k');
  assert.equal(ZC.formatCompactSats(1000000), '1M');
  assert.equal(ZC.formatCompactSats(1500000), '1.5M');
  assert.equal(ZC.formatCompactSats(2345678), '2.35M');
  assert.equal(ZC.formatCompactSats(42, (n) => 'FMT:' + n), 'FMT:42');
});

test('buildSmoothSplinePaths handles 0, 1, and spiky series with zero baseline overshoot', () => {
  assert.deepEqual(ZC.buildSmoothSplinePaths([], 72), { linePath: '', areaPath: '' });
  assert.deepEqual(ZC.buildSmoothSplinePaths([{ x: 24, y: 50 }], 72), {
    linePath: 'M 24.00 50.00',
    areaPath: '',
  });

  const layout = ZC.chartLayout(10);
  const cases = [
    [0, 0, 10, 0, 0, 1, 0, 5, 0],
    [8, 0, 0, 0, 6, 0, 9],
    [0, 10, 0],
    [0, 0, 0, 0, 0],
    [1, 3, 2, 10, 10, 0, 0, 4, 1, 0],
  ];
  for (const counts of cases) {
    const pts = counts.map((c, i) => ({
      x: layout.padLeft + (i / (counts.length - 1)) * layout.plotW,
      y: layout.baselineY - (c / 10) * layout.plotH,
    }));
    const { linePath, areaPath } = ZC.buildSmoothSplinePaths(pts, layout.baselineY);
    assert.ok(linePath.startsWith('M '));
    assert.ok(linePath.includes(' C '));
    assert.ok(areaPath.startsWith(linePath));
    assert.ok(areaPath.endsWith(' Z'));

    const minY = Math.min(...pts.map((p) => p.y));
    const sampled = sampleCubicBezierY(linePath);
    for (const y of sampled) {
      assert.ok(
        y <= layout.baselineY + 1e-4,
        `spline dipped below baselineY (${y} > ${layout.baselineY}) for [${counts}]`
      );
      assert.ok(
        y >= minY - 1e-4,
        `spline overshot peak (${y} < ${minY}) for [${counts}]`
      );
    }
  }
});

test('chartLayout widens left padding for 3-digit yMax and nearestBucketIndex clamps properly', () => {
  const small = ZC.chartLayout(99);
  const large = ZC.chartLayout(100);
  assert.equal(small.padLeft, 24);
  assert.equal(large.padLeft, 30);
  assert.equal(ZC.nearestBucketIndex(-50, 24, small), 0);
  assert.equal(ZC.nearestBucketIndex(999, 24, small), 23);
  assert.equal(ZC.nearestBucketIndex(small.padLeft + small.plotW / 2, 7, small), 3);
});
