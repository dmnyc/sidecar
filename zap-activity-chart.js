(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SidecarZapChart = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const VIEW_W = 360;
  const VIEW_H = 92;
  const PAD_TOP = 10;
  const PAD_BOTTOM = 20;
  const PAD_RIGHT = 10;
  const PLOT_H = VIEW_H - PAD_TOP - PAD_BOTTOM;
  const BASELINE_Y = PAD_TOP + PLOT_H;
  const HOUR_MS = 3600 * 1000;

  function chartLayout(yMax) {
    const padLeft = yMax >= 100 ? 30 : 24;
    const plotW = VIEW_W - padLeft - PAD_RIGHT;
    return {
      viewW: VIEW_W,
      viewH: VIEW_H,
      padLeft,
      padRight: PAD_RIGHT,
      padTop: PAD_TOP,
      padBottom: PAD_BOTTOM,
      plotW,
      plotH: PLOT_H,
      baselineY: BASELINE_Y,
    };
  }

  function computeYTicks(maxCount) {
    const m = Number.isFinite(maxCount) ? Math.max(0, Math.floor(maxCount)) : 0;
    if (m <= 1) return { yMax: 1, ticks: [0, 1] };
    if (m === 2) return { yMax: 2, ticks: [0, 1, 2] };
    const step = Math.ceil(m / 2);
    const yMax = step * 2;
    return { yMax, ticks: [0, step, yMax] };
  }

  function xTickIndices(period) {
    return period === '7d' ? [0, 1, 2, 3, 4, 5, 6] : [0, 6, 12, 18, 23];
  }

  function formatCompactSats(sats, fmtNum) {
    const n = Number.isFinite(sats) && sats > 0 ? Math.floor(sats) : 0;
    if (n < 1000) return typeof fmtNum === 'function' ? fmtNum(n) : n.toLocaleString();
    if (n < 1_000_000) {
      const scaled = (n / 1000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '');
      return scaled + 'k';
    }
    const scaled = (n / 1_000_000).toFixed(2).replace(/\.?0+$/, '');
    return scaled + 'M';
  }

  function isEnglishLocale(locale) {
    return !locale || /^en(?:-|$)/i.test(String(locale));
  }

  function formatHourLabel(date, locale) {
    if (isEnglishLocale(locale)) {
      const h = date.getHours();
      if (h === 0) return '12a';
      if (h < 12) return h + 'a';
      if (h === 12) return '12p';
      return (h - 12) + 'p';
    }
    try {
      return date.toLocaleTimeString(locale, { hour: 'numeric' });
    } catch (_) {
      return formatHourLabel(date, null);
    }
  }

  function formatHourRange(startMs, endMs, locale) {
    const start = new Date(startMs);
    const end = new Date(endMs);
    const opts = { hour: 'numeric', minute: '2-digit' };
    try {
      const loc = locale || undefined;
      return start.toLocaleTimeString(loc, opts) + ' \u2013 ' + end.toLocaleTimeString(loc, opts);
    } catch (_) {
      return start.toLocaleTimeString(undefined, opts) + ' \u2013 ' + end.toLocaleTimeString(undefined, opts);
    }
  }

  function formatDayShort(date, locale) {
    try {
      return date.toLocaleDateString(locale || undefined, { weekday: 'short' });
    } catch (_) {
      return date.toLocaleDateString(undefined, { weekday: 'short' });
    }
  }

  function formatDayFull(date, locale) {
    const opts = { weekday: 'short', month: 'short', day: 'numeric' };
    try {
      return date.toLocaleDateString(locale || undefined, opts);
    } catch (_) {
      return date.toLocaleDateString(undefined, opts);
    }
  }

  function buildZapChartSeries(zaps, period, nowSec, opts) {
    const rng = period === '7d' ? '7d' : '24h';
    const now = Number.isFinite(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
    const locale = opts && opts.locale ? opts.locale : undefined;
    const buckets = [];

    if (rng === '24h') {
      const anchor = new Date(now * 1000);
      anchor.setMinutes(0, 0, 0);
      const anchorMs = anchor.getTime();
      for (let i = 0; i < 24; i++) {
        const startMs = anchorMs - (23 - i) * HOUR_MS;
        const endMs = startMs + HOUR_MS;
        const d = new Date(startMs);
        buckets.push({
          startSec: Math.floor(startMs / 1000),
          endSec: Math.floor(endMs / 1000),
          label: formatHourLabel(d, locale),
          fullLabel: formatHourRange(startMs, endMs, locale),
          count: 0,
          sats: 0,
        });
      }
    } else {
      const anchor = new Date(now * 1000);
      const y = anchor.getFullYear();
      const m = anchor.getMonth();
      const day = anchor.getDate();
      for (let i = 0; i < 7; i++) {
        const startDate = new Date(y, m, day - (6 - i), 0, 0, 0, 0);
        const endDate = new Date(y, m, day - (5 - i), 0, 0, 0, 0);
        buckets.push({
          startSec: Math.floor(startDate.getTime() / 1000),
          endSec: Math.floor(endDate.getTime() / 1000),
          label: formatDayShort(startDate, locale),
          fullLabel: formatDayFull(startDate, locale),
          count: 0,
          sats: 0,
        });
      }
    }

    const windowStart = buckets[0].startSec;
    const windowEnd = buckets[buckets.length - 1].endSec;
    const seen = new Set();
    let totalCount = 0;
    let totalSats = 0;

    if (Array.isArray(zaps)) {
      for (let i = 0; i < zaps.length; i++) {
        const z = zaps[i];
        if (!z) continue;
        if (z.id) {
          if (seen.has(z.id)) continue;
          seen.add(z.id);
        }
        const ts = Number(z.created_at);
        if (!Number.isFinite(ts) || ts < windowStart || ts >= windowEnd) continue;
        // Scan buckets directly (7 or 24 entries) so DST 23h/25h days bucket accurately.
        let hit = null;
        for (let b = 0; b < buckets.length; b++) {
          if (ts >= buckets[b].startSec && ts < buckets[b].endSec) {
            hit = buckets[b];
            break;
          }
        }
        if (!hit) continue;
        const sats = Number.isFinite(z.sats) && z.sats > 0 ? Math.floor(z.sats) : 0;
        hit.count += 1;
        hit.sats += sats;
        totalCount += 1;
        totalSats += sats;
      }
    }

    let maxCount = 0;
    let maxSats = 0;
    for (let i = 0; i < buckets.length; i++) {
      if (buckets[i].count > maxCount) maxCount = buckets[i].count;
      if (buckets[i].sats > maxSats) maxSats = buckets[i].sats;
    }

    return {
      period: rng,
      buckets,
      totalCount,
      totalSats,
      maxCount,
      maxSats,
    };
  }

  // Fritsch-Carlson monotone cubic Hermite spline.
  // Smooth curves between buckets without ever dipping below baselineY on flat-zero runs.
  function buildSmoothSplinePaths(points, baselineY) {
    const n = Array.isArray(points) ? points.length : 0;
    if (n === 0) return { linePath: '', areaPath: '' };
    const fmt = (v) => Number(v).toFixed(2);
    if (n === 1) {
      return { linePath: 'M ' + fmt(points[0].x) + ' ' + fmt(points[0].y), areaPath: '' };
    }

    const deltas = new Array(n - 1);
    for (let i = 0; i < n - 1; i++) {
      const dx = points[i + 1].x - points[i].x;
      deltas[i] = dx === 0 ? 0 : (points[i + 1].y - points[i].y) / dx;
    }

    const tangents = new Array(n);
    tangents[0] = deltas[0];
    tangents[n - 1] = deltas[n - 2];
    for (let i = 1; i < n - 1; i++) {
      if (deltas[i - 1] * deltas[i] <= 0) {
        tangents[i] = 0;
      } else {
        tangents[i] = (deltas[i - 1] + deltas[i]) / 2;
      }
    }

    for (let i = 0; i < n - 1; i++) {
      const d = deltas[i];
      if (d === 0) {
        tangents[i] = 0;
        tangents[i + 1] = 0;
        continue;
      }
      const alpha = tangents[i] / d;
      const beta = tangents[i + 1] / d;
      const r2 = alpha * alpha + beta * beta;
      if (r2 > 9) {
        const scale = 3 / Math.sqrt(r2);
        tangents[i] = scale * alpha * d;
        tangents[i + 1] = scale * beta * d;
      }
    }

    // Clamp endpoint tangents against adjacent slopes so endpoints never overshoot baselineY.
    if (deltas[0] === 0) {
      tangents[0] = 0;
    } else if (Math.abs(tangents[0]) > Math.abs(3 * deltas[0])) {
      tangents[0] = 3 * deltas[0];
    }
    const lastD = deltas[n - 2];
    if (lastD === 0) {
      tangents[n - 1] = 0;
    } else if (Math.abs(tangents[n - 1]) > Math.abs(3 * lastD)) {
      tangents[n - 1] = 3 * lastD;
    }

    let linePath = 'M ' + fmt(points[0].x) + ' ' + fmt(points[0].y);
    for (let i = 0; i < n - 1; i++) {
      const p0 = points[i];
      const p1 = points[i + 1];
      const dx = (p1.x - p0.x) / 3;
      const cp1x = p0.x + dx;
      const cp1y = p0.y + tangents[i] * dx;
      const cp2x = p1.x - dx;
      const cp2y = p1.y - tangents[i + 1] * dx;
      linePath +=
        ' C ' +
        fmt(cp1x) + ' ' + fmt(cp1y) + ', ' +
        fmt(cp2x) + ' ' + fmt(cp2y) + ', ' +
        fmt(p1.x) + ' ' + fmt(p1.y);
    }

    const first = points[0];
    const last = points[n - 1];
    const base = fmt(baselineY);
    const areaPath =
      linePath +
      ' L ' + fmt(last.x) + ' ' + base +
      ' L ' + fmt(first.x) + ' ' + base +
      ' Z';

    return { linePath, areaPath };
  }

  function plotPoints(series, layout, yMax) {
    const buckets = (series && series.buckets) || [];
    const n = buckets.length;
    if (!n) return [];
    const maxY = yMax > 0 ? yMax : 1;
    const stepX = n > 1 ? layout.plotW / (n - 1) : 0;
    return buckets.map((b, i) => ({
      x: layout.padLeft + i * stepX,
      y: layout.baselineY - (b.count / maxY) * layout.plotH,
      count: b.count,
      sats: b.sats,
      label: b.label,
      fullLabel: b.fullLabel,
    }));
  }

  function nearestBucketIndex(svgX, bucketCount, layout) {
    if (!bucketCount || bucketCount <= 1) return 0;
    const clamped = Math.max(layout.padLeft, Math.min(layout.padLeft + layout.plotW, svgX));
    const ratio = layout.plotW > 0 ? (clamped - layout.padLeft) / layout.plotW : 0;
    return Math.max(0, Math.min(bucketCount - 1, Math.round(ratio * (bucketCount - 1))));
  }

  return {
    VIEW_W,
    VIEW_H,
    PAD_TOP,
    PAD_BOTTOM,
    PAD_RIGHT,
    PLOT_H,
    BASELINE_Y,
    chartLayout,
    computeYTicks,
    xTickIndices,
    formatCompactSats,
    buildZapChartSeries,
    buildSmoothSplinePaths,
    plotPoints,
    nearestBucketIndex,
  };
});
