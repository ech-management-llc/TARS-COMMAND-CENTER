/* ════════════════════════════════════════════════════════════════
   fl-api-market.js — market figures (W2-04) on the FL API, plus the pure helpers the Market
   drill-ins and their tests share.

   Rides the one authed seam in shared/fl-api.js (flApi.callX: token, refresh and one 401 retry
   live there; nothing here touches a token). Load it AFTER fl-api.js. It lives in shared/ and is
   in the service worker's precache list (sw.js ASSETS), like every shared helper. Every call is
   status-carrying — resolves to { ok, status, data } and never throws.

     flMarket.series(id, {geo, years})   GET /api/market/series/{id}?geo=&years=   (one series over time)
     flMarket.indicators(geo)            GET /api/market/indicators?geo=           (newest of every series)

   The routes (W2-03, src/routes/market.py) answer any signed-in account; a 403 means the account
   has no role at all. While the database update (patch 063) is missing they answer 200 with
   provisioned:false and no figures. A series with nothing stored answers an empty points list.
   None of these is ever drawn as a number: seriesState() turns each into plain words.

   Pure helpers (no DOM, no network), shared by layers/market-info and tests/market_gap.test.js:
     num, fmtValue, fmtDate, periodEnd, acsPeriod, isStale, daysOld, asOfText,
     censusRows, countyInfo, reventureRows, gapRows, barLayout, seriesState, trendGeometry, geoOk,
     pointTime, pointIsNewer, CADENCE.

   THE GAP (census-rev-gap). Total vacancy (Reventure snapshot) MINUS rental vacancy (Census
   snapshot), per county present in both files: a positive gap is the empty homes that are not in
   the rental pool (mostly seasonal and vacation homes). The two figures come from different
   sources and years, so a gap can come out at zero or below; it is shown as it is, never hidden
   or flipped.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAY = 86400000;

  // How old (in days past the end of its period) a figure may be before it is called stale.
  // The fred and acs numbers mirror the API's own cadence (market_repo.SERIES stale_after_days),
  // so a snapshot figure and the same figure from the API go stale on the same day. The
  // Reventure snapshot is copied by hand from a market report, like the API's hand-entered cap
  // rate, so it takes that cadence.
  var CADENCE = { fred_daily: 7, fred_weekly: 10, acs: 790, manual: 200 };

  function num(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  // half away from zero, so a negative gap rounds the same way as its positive twin (-2.25 -> -2.3)
  function round(v, places) {
    var p = Math.pow(10, places);
    return (v < 0 ? -1 : 1) * Math.round(Math.abs(v) * p + 1e-9) / p;
  }

  // 4.4 -> "4.4%", 7.99 -> "7.99%", null -> "—". opts.signed puts a + on a positive value;
  // opts.places (default 2) caps the decimals.
  function fmtValue(v, unit, opts) {
    opts = opts || {};
    var n = num(v);
    if (n === null) return '—';
    var r = round(n, opts.places == null ? 2 : opts.places);
    if (r === 0) r = 0;                                 // never print "-0"
    return (opts.signed && r > 0 ? '+' : '') + String(r) + (unit || '');
  }

  // "2026-12-02" (or a full ISO time) -> UTC milliseconds; null for anything else.
  function dayMs(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso == null ? '' : iso));
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    var t = Date.UTC(y, mo - 1, d);
    var back = new Date(t);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
    return t;
  }

  // "2026-12-02" -> "Dec 2, 2026"; anything unreadable -> "".
  function fmtDate(iso) {
    var t = dayMs(iso);
    if (t === null) return '';
    var d = new Date(t);
    return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear();
  }

  function lastDayOfMonth(y, m) { return Date.UTC(y, m, 0); }   // m is 1-12

  // The last day of a period, UTC ms: "2026-Q1" -> Mar 31, "2024-12" -> Dec 31, "2019-2023" (a
  // Census 5-year span) -> Dec 31 2023, "2023" -> Dec 31, "2026-12-02" -> that day. null otherwise.
  function periodEnd(period) {
    var s = String(period == null ? '' : period).trim(), m;
    if ((m = /^(\d{4})-Q([1-4])$/.exec(s))) return lastDayOfMonth(+m[1], +m[2] * 3);
    if ((m = /^(\d{4})-(\d{4})$/.exec(s))) return +m[2] >= +m[1] ? Date.UTC(+m[2], 11, 31) : null;
    if ((m = /^(\d{4})-(\d{2})$/.exec(s))) return +m[2] >= 1 && +m[2] <= 12 ? lastDayOfMonth(+m[1], +m[2]) : null;
    if ((m = /^(\d{4})$/.exec(s))) return Date.UTC(+m[1], 11, 31);
    return dayMs(s);
  }

  // A Census 5-year survey named by its last year: 2023 -> "2019-2023".
  function acsPeriod(year) {
    var y = num(year);
    return y === null || y !== Math.floor(y) ? null : (y - 4) + '-' + y;
  }

  function todayMs(now) {
    var d = now instanceof Date ? now : new Date(now == null ? Date.now() : now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }

  // Whole days from the end of a period to today (null when the period is unreadable).
  function daysOld(period, now) {
    var end = periodEnd(period);
    return end === null ? null : Math.floor((todayMs(now) - end) / DAY);
  }

  // The API's rule: no date at all is stale; otherwise stale once more than `days` old.
  function isStale(period, days, now) {
    var age = daysOld(period, now);
    return age === null ? true : age > days;
  }

  // The plain "as of" words for one point of a series (or one snapshot figure).
  function asOfText(p) {
    p = p || {};
    var sp = p.source_period == null ? '' : String(p.source_period);
    if (/^\d{4}-\d{4}$/.test(sp)) return 'Census 5-year survey, ' + sp;
    if (/^\d{4}-(Q[1-4]|\d{2})$/.test(sp)) return 'period ' + sp;
    return fmtDate(p.observation_date || sp);
  }

  function shortLabel(label, key, cut) {
    var s = String(label == null || label === '' ? key : label);
    return s.split(cut)[0].trim() || String(key);
  }

  function counties(file) {
    var c = file && file.counties;
    return c && typeof c === 'object' ? c : {};
  }

  function byValueDesc(a, b) { return b.v - a.v || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0); }

  // One county as the Census snapshot names it: { key, label, fips } — read straight from the
  // file, whether or not it carries a rental figure (the place code is what the API needs, and a
  // county whose figure failed to load still has one). fips is null when the code is missing or
  // not a code the API takes; the whole answer is null when the county is not in the file.
  function countyInfo(census, key) {
    var cs = counties(census);
    if (key == null || !Object.prototype.hasOwnProperty.call(cs, key)) return null;
    var c = cs[key] || {};
    var f = c.fips == null ? '' : String(c.fips).trim();
    return { key: String(key), label: shortLabel(c.label, key, ','), fips: geoOk(f) ? f : null };
  }

  // Census snapshot -> [{key, label, v, fips, period}], highest first. Counties without a usable
  // rental vacancy figure are left out (never shown as 0).
  function censusRows(census) {
    var cs = counties(census), rows = [];
    Object.keys(cs).forEach(function (k) {
      var c = cs[k] || {};
      var v = num(c.rental_vacancy_rate_pct);
      if (v === null) return;
      rows.push({ key: k, label: shortLabel(c.label, k, ','), v: v,
                  fips: c.fips == null ? null : String(c.fips),
                  period: acsPeriod(c.source_year != null ? c.source_year : census.data_year) });
    });
    return rows.sort(byValueDesc);
  }

  // Reventure snapshot -> [{key, label, v, period}] for one field ('cap_rate' or 'vacancy_rate').
  function reventureRows(rev, field) {
    var cs = counties(rev), rows = [];
    Object.keys(cs).forEach(function (k) {
      var c = cs[k] || {}, f = c[field] || {};
      var v = num(f.value);
      if (v === null) return;
      rows.push({ key: k, label: shortLabel(c.label, k, '('), v: v,
                  period: f.source_period == null ? null : String(f.source_period) });
    });
    return rows.sort(byValueDesc);
  }

  // The census-rev-gap rows: total vacancy (Reventure) MINUS rental vacancy (Census), in
  // percentage points, rounded to one place, for each county that has both figures. Highest first.
  function gapRows(census, rev) {
    var cs = counties(census), rc = counties(rev), rows = [];
    Object.keys(cs).forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(rc, k)) return;
      var c = cs[k] || {}, r = rc[k] || {};
      var rental = num(c.rental_vacancy_rate_pct);
      var total = num(r.vacancy_rate && r.vacancy_rate.value);
      if (rental === null || total === null) return;
      var v = round(total - rental, 1);
      if (v === 0) v = 0;
      rows.push({ key: k, label: shortLabel(c.label || r.label, k, c.label ? ',' : '('), v: v,
                  total: total, rental: rental, fips: c.fips == null ? null : String(c.fips),
                  total_period: r.vacancy_rate && r.vacancy_rate.source_period != null ? String(r.vacancy_rate.source_period) : null,
                  rental_period: acsPeriod(c.source_year != null ? c.source_year : census.data_year) });
    });
    return rows.sort(byValueDesc);
  }

  // Bar widths (percent of the track) scaled to the largest SIZE, so a chart of zeros, negatives
  // or a mix still draws: zero is an empty track, any other value at least 4 percent, a value
  // below zero is marked neg (the screen colours it and keeps its minus sign).
  function barLayout(rows) {
    var list = (Array.isArray(rows) ? rows : []).filter(function (r) { return r && num(r.v) !== null; });
    var maxAbs = list.reduce(function (m, r) { return Math.max(m, Math.abs(num(r.v))); }, 0);
    return list.map(function (r) {
      var v = num(r.v);
      var w = (maxAbs > 0 && v !== 0) ? Math.min(100, Math.max(4, Math.round(Math.abs(v) / maxAbs * 100))) : 0;
      var out = {};
      Object.keys(r).forEach(function (k) { out[k] = r[k]; });
      out.v = v; out.w = w; out.neg = v < 0;
      return out;
    });
  }

  function detailText(data) {
    var d = data && data.detail;
    return typeof d === 'string' ? d : '';
  }

  // One API answer -> what the screen may say. ctx: { authed, expired } from flApi.
  //   kind: ok | signed_out | expired | no_access | not_deployed | not_set_up | empty | bad_place | down
  function seriesState(r, ctx) {
    ctx = ctx || {};
    var st = r ? r.status : 0;
    if (!r || st === 0) {
      if (ctx.expired) return { kind: 'expired', message: 'Your session has ended. Sign in again to see this series.' };
      if (!ctx.authed) return { kind: 'signed_out', message: 'Sign in to see this series.' };
      return { kind: 'down', message: "Couldn't reach the market data service. Check your connection and try again." };
    }
    if (st === 401) return { kind: 'expired', message: 'Your session has ended. Sign in again to see this series.' };
    if (st === 403) {
      return { kind: 'no_access', message: "Your account isn't set up to see market figures yet. Ask the owner of this account to give you access." };
    }
    if (st === 404) return { kind: 'not_deployed', message: "Market figures aren't available on this server yet." };
    if (st === 422) {
      var d = detailText(r.data);
      return { kind: 'bad_place', message: "The market data service can't answer for this place" + (d ? ': ' + d : '') + '.' };
    }
    if (st === 503) {
      return { kind: 'not_set_up', message: "The market data service isn't ready right now (a database update or the database itself). Try again later." };
    }
    if (!r.ok) return { kind: 'down', message: 'The market data service had a problem. Try again later.' };
    var data = r.data || {};
    if (data.provisioned === false) {
      return { kind: 'not_set_up', message: "Market figures aren't set up yet. This needs a database update that hasn't been applied yet." };
    }
    var pts = cleanPoints(data.points);
    if (!pts.length) {
      return { kind: 'empty', message: "No figures are stored for this yet. The host keeps this series up to date; its first figures haven't arrived." };
    }
    return { kind: 'ok', message: '', points: pts };
  }

  // Points with a readable date and a finite value, oldest first.
  function cleanPoints(points) {
    return (Array.isArray(points) ? points : []).map(function (p) {
      return p ? { t: dayMs(p.observation_date), v: num(p.value), p: p } : null;
    }).filter(function (x) { return x && x.t !== null && x.v !== null; })
      .sort(function (a, b) { return a.t - b.t; })
      .map(function (x) {
        return { observation_date: x.p.observation_date, value: x.v, t: x.t,
                 check_status: x.p.check_status == null ? null : x.p.check_status,
                 source_period: x.p.source_period == null ? null : x.p.source_period };
      });
  }

  // Coordinates for a line chart of real points: x by date, y by value. Returns numbers only (the
  // screen builds the SVG from them); null when there is nothing to draw.
  function trendGeometry(points, w, h, pad) {
    var pts = cleanPoints(points);
    if (!pts.length) return null;
    w = w || 560; h = h || 120; pad = pad == null ? 8 : pad;
    var t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    var vs = pts.map(function (p) { return p.value; });
    var min = Math.min.apply(null, vs), max = Math.max.apply(null, vs);
    function x(t) { return t1 === t0 ? w / 2 : pad + (t - t0) / (t1 - t0) * (w - 2 * pad); }
    function y(v) { return max === min ? h / 2 : h - pad - (v - min) / (max - min) * (h - 2 * pad); }
    var dots = pts.map(function (p) {
      return { x: round(x(p.t), 1), y: round(y(p.value), 1), suspect: p.check_status === 'suspect' };
    });
    var d = dots.map(function (q, i) { return (i ? 'L' : 'M') + q.x + ',' + q.y; }).join(' ');
    return { d: d, dots: dots, n: pts.length, min: min, max: max, first: pts[0], last: pts[pts.length - 1],
             suspect: dots.filter(function (q) { return q.suspect; }).length };
  }

  // A place the API takes: US, a 2-digit state FIPS or a 5-digit county FIPS.
  function geoOk(geo) { return /^(US|\d{2}|\d{5})$/i.test(String(geo == null ? '' : geo).trim()); }

  // When one API point covers: the end of its source period ("2020-2024" -> Dec 31 2024,
  // "2026-Q3" -> Sep 30 2026), else its observation date. null when neither can be read.
  function pointTime(p) {
    p = p || {};
    var e = periodEnd(p.source_period);
    return e !== null ? e : dayMs(p.observation_date);
  }

  // Is an API point newer than a snapshot figure for the same measure (period = the snapshot
  // row's period)? Compared by what each covers, not by when it was typed in, so the same
  // quarter entered twice is not "newer". An undated snapshot figure loses to a dated point; an
  // undated point never wins.
  function pointIsNewer(p, period) {
    var t = pointTime(p);
    if (t === null) return false;
    var s = periodEnd(period);
    return s === null ? true : t > s;
  }

  // ── API (status-carrying, through flApi.callX) ────────────────────────────────────────────
  function cx(method, path) {
    var a = root.flApi;
    if (!a || !a.callX) return Promise.resolve({ ok: false, status: 0, data: null });
    return a.callX(method, path);
  }

  function series(seriesId, opts) {
    opts = opts || {};
    var q = [];
    if (opts.geo != null && opts.geo !== '') q.push('geo=' + encodeURIComponent(String(opts.geo).trim()));
    if (opts.years != null) q.push('years=' + encodeURIComponent(String(opts.years)));
    return cx('GET', '/api/market/series/' + encodeURIComponent(String(seriesId)) + (q.length ? '?' + q.join('&') : ''));
  }

  function indicators(geo) {
    return cx('GET', '/api/market/indicators?geo=' + encodeURIComponent(String(geo == null || geo === '' ? 'US' : geo).trim()));
  }

  var flMarket = {
    series: series, indicators: indicators,
    num: num, fmtValue: fmtValue, fmtDate: fmtDate, periodEnd: periodEnd, acsPeriod: acsPeriod,
    isStale: isStale, daysOld: daysOld, asOfText: asOfText, censusRows: censusRows,
    countyInfo: countyInfo, reventureRows: reventureRows, gapRows: gapRows, barLayout: barLayout,
    seriesState: seriesState, cleanPoints: cleanPoints, trendGeometry: trendGeometry, geoOk: geoOk,
    pointTime: pointTime, pointIsNewer: pointIsNewer, CADENCE: CADENCE
  };
  if (root && !root.flMarket) root.flMarket = flMarket;
  if (typeof module !== 'undefined' && module.exports) module.exports = flMarket;
})(typeof window !== 'undefined' ? window : this);
