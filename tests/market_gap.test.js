'use strict';
/* W2-04 — the Market drill-in helpers in shared/fl-api-market.js, run (not grepped). Plain node.
   Run:  node tests/market_gap.test.js   (exit code 1 on failure)

     1. the gap (census-rev-gap): total vacancy (Reventure file) MINUS rental vacancy (Census file),
        per county in both files; counties missing from either file or missing a figure are left
        out, never shown as 0; the sign is total minus rental (a positive gap = seasonal stock)
     2. the bar chart layout: zero, negative and mixed rows all draw (the old chart drew nothing
        when the largest value was 0 or below)
     3. the snapshot rows (Census, Reventure), number and date words, periods and staleness on the
        API's own cadence
     4. seriesState: every API answer becomes plain words, and only real points are drawn
     5. trendGeometry: coordinates come from the points (dates and values), nothing invented
     6. the API paths flMarket asks for, through a fake flApi.callX
   Made-up data only (fictitious "Rivergate" counties with made-up 99xxx place codes). No network. */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api-market.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

function world(callX) {
  const win = { console };
  if (callX) win.flApi = { callX };
  win.window = win;
  vm.runInContext(SRC, vm.createContext(win), { filename: 'fl-api-market.js' });
  return win;
}
const M = world().flMarket;
const NOW = new Date(Date.UTC(2026, 11, 4, 15, 0, 0));   // 2026-12-04

const CENSUS = {
  data_year: 2023, scraped_at: '2026-05-01T04:00:00Z', trigger: 'manual',
  counties: {
    rivergate: { label: 'Rivergate County, Texas', fips: '99001', rental_vacancy_rate_pct: 7.5, source_year: 2023 },
    stonebrook: { label: 'Stonebrook County, Texas', fips: '99003', rental_vacancy_rate_pct: 12.25, source_year: 2023 },
    millbank: { label: 'Millbank County, Texas', fips: '99005', rental_vacancy_rate_pct: 4.1 },
    ashford: { label: 'Ashford County, Texas', fips: '99007', rental_vacancy_rate_pct: null },     // no figure
    only_census: { label: 'Fernhill County, Texas', fips: '99009', rental_vacancy_rate_pct: 6 }
  }
};
const REV = {
  scraped_at: '2026-05-01T03:00:00-05:00', trigger: 'manual',
  counties: {
    rivergate: { label: 'Rivergate Co. (Lakeside)', cap_rate: { value: 5.2, source_period: '2026-Q1' }, vacancy_rate: { value: 19.4, source_period: '2024-12' } },
    stonebrook: { label: 'Stonebrook Co.', cap_rate: { value: 6 }, vacancy_rate: { value: 10.0, source_period: '2024-12' } },   // below rental
    millbank: { label: 'Millbank Co.', cap_rate: { value: 'n/a' }, vacancy_rate: { value: 4.1, source_period: '2024-12' } },    // equal: gap 0
    ashford: { label: 'Ashford Co.', vacancy_rate: { value: 15 } },
    only_rev: { label: 'Cobble Co.', vacancy_rate: { value: 30 } }
  }
};

(async () => {
  // ── 1. the gap ────────────────────────────────────────────────────────────────────────────
  section('1. census-rev-gap: total (Reventure) minus rental (Census)');
  const gap = M.gapRows(CENSUS, REV);
  eq(gap.map((r) => r.key), ['rivergate', 'millbank', 'stonebrook'], 'only counties with both figures, highest gap first');
  const riv = gap.find((r) => r.key === 'rivergate');
  eq(riv.v, 11.9, 'Rivergate: 19.4 total - 7.5 rental = +11.9 points (the sign agrees with the explainer)');
  eq([riv.total, riv.rental], [19.4, 7.5], 'the row carries both inputs');
  eq(riv.label, 'Rivergate County', 'the label is the Census name before the comma');
  eq(riv.fips, '99001', 'the row carries the county place code');
  eq([riv.total_period, riv.rental_period], ['2024-12', '2019-2023'], 'the row carries both periods (different sources and years)');
  eq(gap.find((r) => r.key === 'stonebrook').v, -2.3, 'a total below the rental figure is a NEGATIVE gap, kept as it is (10.0 - 12.25 -> -2.3)');
  eq(gap.find((r) => r.key === 'millbank').v, 0, 'equal figures are a gap of exactly 0 (not -0)');
  ok(Object.is(gap.find((r) => r.key === 'millbank').v, 0), 'the zero gap is +0');
  eq(gap.find((r) => r.key === 'millbank').rental_period, '2019-2023', 'a county without its own year takes the file year');
  ok(!gap.some((r) => r.key === 'ashford'), 'a county with no rental figure is left out, not shown as 0');
  ok(!gap.some((r) => r.key === 'only_census' || r.key === 'only_rev'), 'a county in only one file is left out');
  eq(M.gapRows(CENSUS, null), [], 'no Reventure file -> no rows');
  eq(M.gapRows(null, REV), [], 'no Census file -> no rows');
  eq(M.gapRows({ counties: { x: { rental_vacancy_rate_pct: 5 } } }, { counties: { x: { vacancy_rate: { value: '8.25' } } } }).map((r) => [r.label, r.v]),
     [['x', 3.3]], 'a figure written as text still counts; a missing label falls back to the key (8.25 - 5 = 3.25 -> 3.3)');
  // the old drill-in read the rental figure out of the REVENTURE file and always came up empty:
  eq(M.gapRows(REV, REV), [], 'reading both figures from the Reventure file (the old bug) finds no rental figure');

  // ── 2. bar layout ─────────────────────────────────────────────────────────────────────────
  section('2. bar chart layout handles zero and negative values');
  eq(M.barLayout(gap).map((r) => [r.key, r.w, r.neg]),
     [['rivergate', 100, false], ['millbank', 0, false], ['stonebrook', 19, true]],
     'scaled to the largest size: 11.9 -> 100%, 0 -> empty track, -2.3 -> 19% marked negative');
  eq(M.barLayout([{ key: 'a', v: -4 }, { key: 'b', v: -1 }]).map((r) => [r.w, r.neg]), [[100, true], [25, true]],
     'all-negative rows still draw (the old chart drew width 0 for every bar)');
  eq(M.barLayout([{ key: 'a', v: 0 }, { key: 'b', v: 0 }]).map((r) => r.w), [0, 0], 'all-zero rows draw empty tracks, no division by zero');
  eq(M.barLayout([{ key: 'a', v: 100 }, { key: 'b', v: 0.5 }]).map((r) => r.w), [100, 4], 'a tiny non-zero value keeps a visible 4% sliver');
  eq(M.barLayout([{ key: 'a', v: 3 }, { key: 'b', v: null }, { key: 'c', v: 'x' }]).map((r) => r.key), ['a'], 'rows without a number are dropped, never drawn as 0');
  eq(M.barLayout(null), [], 'no rows -> nothing');
  ok(M.barLayout(gap)[0] !== gap[0] && gap[0].w === undefined, 'the layout copies the rows; the input is not changed');

  // ── 3. snapshot rows, words, periods ──────────────────────────────────────────────────────
  section('3. snapshot rows, number and date words, periods and staleness');
  eq(M.censusRows(CENSUS).map((r) => [r.key, r.v, r.period]),
     [['stonebrook', 12.25, '2019-2023'], ['rivergate', 7.5, '2019-2023'], ['only_census', 6, '2019-2023'], ['millbank', 4.1, '2019-2023']],
     'Census rows: highest first, the county with no figure left out, the 5-year span named');
  eq(M.reventureRows(REV, 'cap_rate').map((r) => [r.key, r.v, r.label, r.period]),
     [['stonebrook', 6, 'Stonebrook Co.', null], ['rivergate', 5.2, 'Rivergate Co.', '2026-Q1']],
     'Reventure cap-rate rows: text that is not a number is left out, the label is cut before "("');
  eq(M.reventureRows(REV, 'vacancy_rate').length, 5, 'Reventure vacancy rows: every county with a figure');
  eq([M.fmtValue(4.4, '%'), M.fmtValue(7.999, '%'), M.fmtValue(null, '%'), M.fmtValue('', '%'), M.fmtValue(NaN)], ['4.4%', '8%', '—', '—', '—'],
     'values: two places at most, unknown is a dash');
  eq([M.fmtValue(11.94, 'pp', { signed: true, places: 1 }), M.fmtValue(-2.3, 'pp', { signed: true, places: 1 }), M.fmtValue(-0.01, 'pp', { signed: true, places: 1 })],
     ['+11.9pp', '-2.3pp', '0pp'], 'signed values: a plus on positives, the minus kept, never "-0"');
  eq([M.fmtDate('2026-12-02'), M.fmtDate('2026-05-17T04:25:00Z'), M.fmtDate('2026-02-30'), M.fmtDate('soon'), M.fmtDate(null)],
     ['Dec 2, 2026', 'May 17, 2026', '', '', ''], 'dates: plain words, an impossible or unreadable date is blank');
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  eq([day(M.periodEnd('2026-Q1')), day(M.periodEnd('2024-12')), day(M.periodEnd('2019-2023')), day(M.periodEnd('2023')), day(M.periodEnd('2024-02'))],
     ['2026-03-31', '2024-12-31', '2023-12-31', '2023-12-31', '2024-02-29'], 'period ends: quarter, month, Census span, year, leap February');
  eq([M.periodEnd('2026-13'), M.periodEnd('2023-2019'), M.periodEnd('Q1'), M.periodEnd(null)], [null, null, null, null], 'unreadable periods have no end');
  eq([M.acsPeriod(2023), M.acsPeriod('2024'), M.acsPeriod(null), M.acsPeriod(2023.5)], ['2019-2023', '2020-2024', null, null], 'Census spans by last year');
  eq(M.CADENCE, { fred_daily: 7, fred_weekly: 10, acs: 790, manual: 200 }, 'the cadence mirrors the API (market_repo.SERIES stale_after_days)');
  eq(M.daysOld('2026-11-27', NOW), 7, 'days old counts whole days to today');
  ok(!M.isStale('2026-11-27', 7, NOW), 'exactly at the limit is not stale (the API: stale once MORE than the limit)');
  ok(M.isStale('2026-11-26', 7, NOW), 'one day past the limit is stale');
  ok(M.isStale('2026-Q1', M.CADENCE.manual, NOW), 'a 2026-Q1 hand-entered cap rate is stale by December 2026 (248 days > 200)');
  ok(!M.isStale('2026-Q2', M.CADENCE.manual, NOW), 'a 2026-Q2 figure is not (157 days)');
  ok(M.isStale('2019-2023', M.CADENCE.acs, NOW), 'the 2019-2023 Census survey is stale by December 2026 (more than 790 days)');
  ok(!M.isStale('2020-2024', M.CADENCE.acs, NOW), 'the 2020-2024 survey is not');
  ok(M.isStale(null, 7, NOW) && M.isStale('whenever', 7, NOW), 'no date at all is stale (the API rule)');
  eq([M.asOfText({ observation_date: '2026-12-02', source_period: '2026-12-02' }), M.asOfText({ observation_date: '2023-12-31', source_period: '2019-2023' }),
      M.asOfText({ observation_date: '2026-03-31', source_period: '2026-Q1' }), M.asOfText({})],
     ['Dec 2, 2026', 'Census 5-year survey, 2019-2023', 'period 2026-Q1', ''], 'as-of words for a daily point, a Census point, a hand-entered period');
  eq([M.geoOk('US'), M.geoOk('us'), M.geoOk('48'), M.geoOk('99001'), M.geoOk('9900'), M.geoOk('99001x'), M.geoOk(null)],
     [true, true, true, true, false, false, false], 'places the API takes: US, 2-digit or 5-digit FIPS');

  // the county's place code comes straight from the Census file, not from the rows that need a figure
  eq(M.countyInfo(CENSUS, 'rivergate'), { key: 'rivergate', label: 'Rivergate County', fips: '99001' }, 'a county with a figure: its label and place code');
  eq(M.countyInfo(CENSUS, 'ashford'), { key: 'ashford', label: 'Ashford County', fips: '99007' },
     'a county whose rental figure is missing STILL has its place code (censusRows leaves it out; the lookup must not)');
  eq([M.countyInfo(CENSUS, 'cobble'), M.countyInfo(CENSUS, '__proto__'), M.countyInfo(CENSUS, 'toString'), M.countyInfo(CENSUS, null)],
     [null, null, null, null], 'a county not in the file (or an inherited name) -> nothing');
  eq([M.countyInfo(null, 'rivergate'), M.countyInfo({}, 'rivergate')], [null, null], 'no Census file -> nothing');
  eq([M.countyInfo({ counties: { a: { fips: '9900' } } }, 'a').fips, M.countyInfo({ counties: { a: { fips: 99001 } } }, 'a').fips,
      M.countyInfo({ counties: { a: { fips: ' 99001 ' } } }, 'a').fips, M.countyInfo({ counties: { a: {} } }, 'a').fips],
     [null, '99001', '99001', null], 'a malformed code is no code; a number or padded text is read as the code');

  // is an API point newer than the snapshot figure? by the period each covers
  eq([day(M.pointTime({ observation_date: '2024-12-31', source_period: '2020-2024' })), day(M.pointTime({ observation_date: '2026-10-02', source_period: '2026-Q3' })),
      day(M.pointTime({ observation_date: '2026-11-30' })), M.pointTime({ source_period: 'soon' }), M.pointTime(null)],
     ['2024-12-31', '2026-09-30', '2026-11-30', null, null], 'a point covers the end of its period, else its date');
  ok(M.pointIsNewer({ observation_date: '2024-12-31', source_period: '2020-2024' }, '2019-2023'), 'the 2020-2024 survey is newer than the 2019-2023 snapshot');
  ok(M.pointIsNewer({ observation_date: '2026-09-30', source_period: '2026-Q3' }, '2026-Q1'), 'a 2026-Q3 cap rate is newer than the 2026-Q1 snapshot');
  ok(!M.pointIsNewer({ observation_date: '2026-04-15', source_period: '2026-Q1' }, '2026-Q1'), 'the same quarter typed in later is NOT newer (compared by period, not entry date)');
  ok(!M.pointIsNewer({ observation_date: '2023-12-31', source_period: '2019-2023' }, '2019-2023'), 'the same survey is not newer');
  ok(!M.pointIsNewer({ observation_date: '2022-12-31', source_period: '2018-2022' }, '2019-2023'), 'an older survey is not newer');
  ok(M.pointIsNewer({ observation_date: '2026-09-30', source_period: '2026-Q3' }, null), 'a dated point beats an undated snapshot figure');
  ok(!M.pointIsNewer({ source_period: 'whenever' }, '2026-Q1') && !M.pointIsNewer(null, null), 'an undated point never wins');

  // ── 4. seriesState ────────────────────────────────────────────────────────────────────────
  section('4. every API answer is plain words; only real points are drawn');
  const S = (r, ctx) => M.seriesState(r, ctx || { authed: true });
  eq(S({ ok: false, status: 0, data: null }, { authed: false }).kind, 'signed_out', 'no session -> signed out');
  ok(/Sign in/.test(S({ ok: false, status: 0 }, { authed: false }).message), 'signed out says to sign in');
  eq(S({ ok: false, status: 0 }, { authed: false, expired: true }).kind, 'expired', 'an ended session says so');
  eq(S({ ok: false, status: 0 }, { authed: true }).kind, 'down', 'a session but no answer -> could not reach');
  eq(S(null, { authed: true }).kind, 'down', 'no answer object at all -> could not reach');
  eq(S({ ok: false, status: 401 }).kind, 'expired', '401 -> session ended');
  const no = S({ ok: false, status: 403, data: { detail: 'this account has no access' } });
  eq(no.kind, 'no_access', '403 -> no access');
  ok(/Ask the owner of this account to give you access\./.test(no.message), '403 uses the board\'s frozen "ask the owner" sentence');
  eq(S({ ok: false, status: 404, data: { detail: 'Not Found' } }).kind, 'not_deployed', '404 -> not on this server yet');
  const bad = S({ ok: false, status: 422, data: { detail: 'geo must be US, a 2-digit state FIPS or a 5-digit county FIPS' } });
  eq(bad.kind, 'bad_place', '422 -> the place is not one it answers for');
  ok(/geo must be US/.test(bad.message), 'the server\'s plain detail is passed on');
  ok(!/\[object/.test(S({ ok: false, status: 422, data: { detail: [{ msg: 'x' }] } }).message), 'a list detail (validation errors) is not printed as [object Object]');
  eq(S({ ok: false, status: 503, data: { detail: 'This feature needs a database update that has not been applied yet.' } }).kind, 'not_set_up', '503 -> not ready');
  eq(S({ ok: false, status: 500, data: { detail: 'Something went wrong' } }).kind, 'down', '500 -> a problem, never a pass');
  const unprov = S({ ok: true, status: 200, data: { provisioned: false, points: [], detail: 'x' } });
  eq(unprov.kind, 'not_set_up', 'provisioned:false (patch 063 missing) -> not set up');
  ok(/database update/.test(unprov.message), 'and it says a database update is missing');
  eq(S({ ok: true, status: 200, data: { provisioned: true, points: [] } }).kind, 'empty', 'no points stored -> empty, not a chart');
  eq(S({ ok: true, status: 200, data: { provisioned: true, points: [{ observation_date: 'x', value: 4 }, { observation_date: '2026-01-02', value: null }] } }).kind,
     'empty', 'points without a readable date or a number count as nothing stored');
  const good = S({ ok: true, status: 200, data: { provisioned: true, points: [
    { observation_date: '2026-11-30', value: 4.1, check_status: 'ok', source_period: '2026-11-30' },
    { observation_date: '2026-11-02', value: '4.35', check_status: 'suspect' }] } });
  eq(good.kind, 'ok', 'real points -> ok');
  eq(good.points.map((p) => [p.observation_date, p.value, p.check_status]), [['2026-11-02', 4.35, 'suspect'], ['2026-11-30', 4.1, 'ok']],
     'points sorted oldest first, values as numbers, self-check kept');

  // ── 5. trendGeometry ──────────────────────────────────────────────────────────────────────
  section('5. the trend line comes from the points');
  const pts = [
    { observation_date: '2025-01-01', value: 4 },
    { observation_date: '2025-07-02', value: 5, check_status: 'suspect' },   // mid-year (day 182 of 364)
    { observation_date: '2025-12-31', value: 3 }
  ];
  const g = M.trendGeometry(pts, 100, 50, 0);
  eq([g.n, g.min, g.max, g.suspect], [3, 3, 5, 1], 'three points, low 3, high 5, one flagged');
  eq(g.dots.map((q) => [q.x, q.y]), [[0, 25], [50, 0], [100, 50]], 'x by date (the middle point halfway through the year), y by value (high at the top)');
  eq(g.d, 'M0,25 L50,0 L100,50', 'the path is the dots joined in date order');
  eq([g.first.observation_date, g.last.observation_date], ['2025-01-01', '2025-12-31'], 'first and last points named');
  const one = M.trendGeometry([{ observation_date: '2023-12-31', value: 7.5 }], 100, 50, 0);
  eq([one.n, one.dots[0].x, one.dots[0].y], [1, 50, 25], 'a single point sits in the middle (no line to invent)');
  const flat = M.trendGeometry([{ observation_date: '2024-01-01', value: 2 }, { observation_date: '2025-01-01', value: 2 }], 100, 50, 0);
  eq(flat.dots.map((q) => q.y), [25, 25], 'a flat series draws flat in the middle, no division by zero');
  eq(M.trendGeometry([], 100, 50), null, 'no points -> nothing to draw');
  eq(M.trendGeometry([{ observation_date: 'bad', value: 1 }]), null, 'only unreadable points -> nothing to draw');

  // ── 6. API paths ──────────────────────────────────────────────────────────────────────────
  section('6. the API paths');
  const calls = [];
  const W = world((m, p, b) => { calls.push([m, p, b]); return Promise.resolve({ ok: true, status: 200, data: { provisioned: true, points: [] } }); }).flMarket;
  let r = await W.series('FRED:DGS10', { years: 5 });
  eq(calls[0], ['GET', '/api/market/series/FRED%3ADGS10?years=5', undefined], 'a national series: no geo, five years, the id encoded');
  ok(r.ok && r.status === 200, 'the status-carrying answer comes back as it is');
  await W.series('ACS:rental_vacancy', { geo: ' 99001 ', years: 5 });
  eq(calls[1][1], '/api/market/series/ACS%3Arental_vacancy?geo=99001&years=5', 'a county series carries its place code');
  await W.series('REV:cap_rate');
  eq(calls[2][1], '/api/market/series/REV%3Acap_rate', 'no options -> the bare path (the server defaults to five years)');
  await W.series('x/../../admin', { geo: 'a&b=c' });
  eq(calls[3][1], '/api/market/series/x%2F..%2F..%2Fadmin?geo=a%26b%3Dc', 'an odd id or place cannot leave the path or add a parameter');
  await W.indicators('99001'); await W.indicators();
  eq([calls[4][1], calls[5][1]], ['/api/market/indicators?geo=99001', '/api/market/indicators?geo=US'], 'indicators: the place, US by default');
  const off = world(null).flMarket;
  eq(await off.series('FRED:DGS10'), { ok: false, status: 0, data: null }, 'without fl-api.js the helper answers "no session", never throws');
  ok(SRC.indexOf('fetch(') < 0 && SRC.indexOf('Authorization') < 0 && SRC.indexOf('localStorage') < 0,
     'the helper never fetches or touches a token itself: every call rides flApi.callX');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
