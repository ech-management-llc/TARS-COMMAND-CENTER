'use strict';
/* W2-04 — the Market drill-in screens, run in tests/mini_dom.js (not grepped). Plain node.
   Run:  node tests/w2_04_market_screens.test.js   (exit code 1 on failure)

     1. market-info, national rates: the real 5-year series from GET /api/market/series, the newest
        value with its date, the stale badge from the API's own verdict; every honest state
        (signed out, session ended, no access, not deployed, database update missing, nothing
        stored, server error); no sample shape and no "Connect FRED" button anywhere
     2. market-info, county figures: the snapshot by county with each figure's period and a stale
        badge, the picked county's own series (by its place code), the fixed gap drill-in (it used
        to read the rental figure out of the Reventure file and always came up empty), zero and
        negative gaps, no county picked, a county with no place code, a missing snapshot
     3. market-catalog: the "+ Add" buttons are gone; every entry carries a plain label
   Made-up data only (fictitious "Rivergate" counties with made-up 99xxx place codes). No network. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const MARKET_SRC = read('shared/fl-api-market.js');
const AUTH_SRC = read('shared/fl-auth.js');
const INFO = read('layers/market-info/artifact/index.html');
const CATALOG = read('layers/market-catalog/artifact/index.html');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 15); i++) await tick(); }

function bodyMarkup(html) { return /<body>([\s\S]*)<\/body>/.exec(html)[1].replace(/<script[\s\S]*?<\/script>/g, ''); }
function inlineScripts(html) { const out = [], re = /<script>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(html))) out.push(m[1]); return out; }
function srcs(html) { const out = [], re = /<script\b[^>]*\bsrc="([^"]+)"/g; let m; while ((m = re.exec(html))) out.push(m[1].split('?')[0]); return out; }

const CEN_FILE = '../../../data/CENSUS_VACANCY_LATEST.json';
const REV_FILE = '../../../data/REVENTURE_LATEST.json';
const CENSUS = {
  data_year: 2023, scraped_at: '2026-05-01T04:00:00Z', trigger: 'manual',
  counties: {
    rivergate: { label: 'Rivergate County, Texas', fips: '99001', rental_vacancy_rate_pct: 7.5, source_year: 2023 },
    stonebrook: { label: 'Stonebrook County, Texas', fips: '99003', rental_vacancy_rate_pct: 12.25, source_year: 2023 },
    millbank: { label: 'Millbank <img src=x onerror=alert(1)> County, Texas', fips: '99005', rental_vacancy_rate_pct: 4.1, source_year: 2023 }
  }
};
const REV = {
  scraped_at: '2026-05-01T03:00:00-05:00', trigger: 'manual',
  counties: {
    rivergate: { label: 'Rivergate Co. (Lakeside)', cap_rate: { value: 5.2, source_period: '2026-Q1' }, vacancy_rate: { value: 19.4, source_period: '2024-12' } },
    stonebrook: { label: 'Stonebrook Co.', cap_rate: { value: 6, source_period: '2026-Q1' }, vacancy_rate: { value: 10.0, source_period: '2024-12' } },
    millbank: { label: 'Millbank Co.', cap_rate: { value: 4.8, source_period: '2026-Q1' }, vacancy_rate: { value: 4.1, source_period: '2024-12' } },
    cobble: { label: 'Cobble Co.', cap_rate: { value: 5.5, source_period: '2026-Q1' }, vacancy_rate: { value: 30, source_period: '2024-12' } }
  }
};
const DGS10 = {
  provisioned: true, series_id: 'FRED:DGS10', label: '10-year Treasury yield', geo_key: 'US', since: '2021-12-04', stale_after_days: 7,
  unit: 'percent', latest_observation_date: '2026-11-30', stale: false,
  points: [
    { observation_date: '2022-01-03', value: 1.63, check_status: 'ok', source_period: '2022-01-03' },
    { observation_date: '2024-06-03', value: 4.4, check_status: 'suspect', source_period: '2024-06-03' },
    { observation_date: '2026-11-30', value: 4.1, check_status: 'ok', source_period: '2026-11-30' }
  ]
};
const ACS_RENTAL = {
  provisioned: true, series_id: 'ACS:rental_vacancy', label: 'Rental vacancy rate', geo_key: '99001', stale_after_days: 790, unit: 'percent',
  latest_observation_date: '2024-12-31', stale: false,
  points: [
    { observation_date: '2023-12-31', value: 7.5, check_status: 'ok', source_period: '2019-2023' },
    { observation_date: '2024-12-31', value: 6.9, check_status: 'ok', source_period: '2020-2024' }
  ]
};
const SERIES_DGS10 = 'GET /api/market/series/FRED%3ADGS10?years=5';

async function boot(html, opts) {
  opts = opts || {};
  const doc = createDocument(bodyMarkup(html));
  const calls = [], fetched = [];
  const files = opts.files || {};
  const win = {
    document: doc, console, setTimeout, clearTimeout, URLSearchParams, Promise, JSON, Math, Date, Object, Array, String, Number,
    location: { search: opts.search || '' },
    fetch: (url) => {
      fetched.push(url);
      if (!(url in files)) return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('no body')) });
      if (files[url] instanceof Error) return Promise.reject(files[url]);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(JSON.stringify(files[url]))) });
    },
    flApi: {
      authed: () => opts.signedIn !== false,
      authExpired: () => !!opts.expired,
      callX: async (m, p) => {
        calls.push(m + ' ' + p);
        if (opts.signedIn === false) return { ok: false, status: 0, data: null };
        const h = (opts.routes || {})[m + ' ' + p];
        if (!h) return { ok: false, status: 404, data: { detail: 'Not Found' } };
        return { ok: h.status >= 200 && h.status < 300, status: h.status, data: h.body };
      }
    }
  };
  win.window = win;
  // opts.auth: the real shared/fl-auth.js runs too (nobody signed in), so the test can see whether
  // it finds the page's sign-in card and adds its Sign in button. No MutationObserver here: the
  // test re-runs its card pass by firing the storage event it listens to.
  const winListeners = {};
  if (opts.auth) {
    win.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    win.addEventListener = (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn); };
  }
  const ctx = vm.createContext(win);
  if (opts.auth) vm.runInContext(AUTH_SRC, ctx, { filename: 'fl-auth.js' });
  if (html === INFO) vm.runInContext(MARKET_SRC, ctx, { filename: 'fl-api-market.js' });
  inlineScripts(html).forEach((s, i) => vm.runInContext(s, ctx, { filename: 'inline-' + i + '.js' }));
  if (win.__marketInfoReady) await win.__marketInfoReady;
  await settle();
  (winListeners.storage || []).forEach((fn) => fn({ key: 'fl_auth_token' }));
  const $ = (id) => doc.getElementById(id);
  return { doc, win, calls, fetched, $, text: (id) => ($(id) ? $(id).textContent.replace(/\s+/g, ' ').trim() : null) };
}
const info = (opts) => boot(INFO, opts);

(async () => {
  // ── 0. the page source ────────────────────────────────────────────────────────────────────
  section('0. the page sources');
  [['market-info', INFO], ['market-catalog', CATALOG]].forEach(([n, html]) => {
    ok(!/illustrativeSpark|Illustrative shape|fredaccount|Connect FRED/i.test(html), n + ': no sample shape and no FRED sign-up link');
    ok(!/\sonclick=|\sonload=|\sonerror=/i.test(html), n + ': no inline event handlers');
    const escs = html.match(/function esc\(s\)\{[^\n]*/g) || [];
    ok(escs.length === 1 && /\[&<>"'\]/.test(escs[0]) && /&#39;/.test(escs[0]), n + ': its one esc() escapes all five characters');
  });
  const s = srcs(INFO);
  ok(s.indexOf('../../../shared/fl-api.js') >= 0 && s.indexOf('../../../shared/fl-api-market.js') > s.indexOf('../../../shared/fl-api.js'),
     'market-info loads shared/fl-api-market.js after shared/fl-api.js');
  ok(!/\bfetch\([^)]*\/api\//.test(INFO) && INFO.indexOf('Authorization') < 0, 'market-info never hand-rolls an API fetch or a token');
  ok(read('sw.js').indexOf("'./shared/fl-api-market.js'") >= 0, 'sw.js precaches shared/fl-api-market.js');

  // ── 1. national rates ─────────────────────────────────────────────────────────────────────
  section('1. market-info: the national rates from the API');
  let t = await info({ search: '?m=treasury_10y', routes: { [SERIES_DGS10]: { status: 200, body: DGS10 } } });
  eq(t.calls, [SERIES_DGS10], 'one call: the 10-year series, five years, no place');
  eq(t.fetched, [], 'no snapshot file is read for a national rate');
  eq(t.text('mi-head'), '📈 Government Loan Rate (10-year Treasury)', 'the title');
  eq(t.text('mi-val'), '4.1%', 'the big number is the NEWEST stored point');
  eq(t.text('mi-sub'), '10-year Treasury yield', 'the series label comes from the API');
  ok(/^As of Nov 30, 2026/.test(t.text('mi-asof')), 'the as-of date is the newest point\'s date: ' + t.text('mi-asof'));
  eq([t.text('mi-stale'), t.$('mi-stale').className, t.$('mi-stale').style.display], ['Up to date', 'tag b-green', ''], 'not stale (the API\'s verdict) -> "Up to date"');
  const path0 = t.doc.querySelector('#mi-trend svg path');
  ok(path0 && /^M[\d.]+,[\d.]+ L[\d.]+,[\d.]+ L[\d.]+,[\d.]+$/.test(path0.getAttribute('d')), 'the trend is a line through the three real points: ' + (path0 && path0.getAttribute('d')));
  eq(t.doc.querySelectorAll('#mi-trend circle.sus').length, 1, 'the point the self-check flagged is marked');
  ok(/3 figures over the last 5 years\. Low 1\.63%, high 4\.4%\./.test(t.text('mi-trend')), 'the caption gives the real count, low and high');
  ok(/1 figure was flagged/.test(t.text('mi-trend')), 'and says one figure was flagged');
  ok(/Jan 3, 2022/.test(t.text('mi-trend')) && /Nov 30, 2026/.test(t.text('mi-trend')), 'the axis names the first and last dates');
  ok(t.$('mi-countycard').style.display === 'none', 'no by-county card for a national rate');
  ok(/host keeps this series up to date/.test(t.text('mi-disc')) && !/connect FRED/i.test(t.doc.body.textContent), 'the footnote says the host keeps the feed; nothing to connect');
  ok(!t.doc.querySelector('a'), 'no link out of the page (the old sign-up button is gone)');

  t = await info({ search: '?m=mortgage_30y', routes: { 'GET /api/market/series/FRED%3AMORTGAGE30US?years=5': { status: 200, body: Object.assign({}, DGS10, {
    label: '30-year fixed mortgage rate', stale: true, stale_after_days: 10, points: [{ observation_date: '2026-10-01', value: 6.31, source_period: '2026-10-01' }] }) } } });
  eq(t.calls, ['GET /api/market/series/FRED%3AMORTGAGE30US?years=5'], 'the mortgage rate asks for its own series');
  eq([t.text('mi-val'), t.text('mi-stale'), t.$('mi-stale').className], ['6.31%', 'Stale', 'tag b-yellow'], 'stale (the API\'s verdict) -> a yellow "Stale" badge');
  ok(/As of Oct 1, 2026 — older than this series usually gets/.test(t.text('mi-asof')), 'the as-of line says it may be out of date');
  ok(/older than 10 days/.test(t.$('mi-stale').getAttribute('title')), 'the badge explains the series\' own limit');
  eq(t.doc.querySelectorAll('#mi-trend svg path').length, 0, 'one point -> a dot, no invented line');
  eq(t.doc.querySelectorAll('#mi-trend circle').length, 1, 'the single point is drawn');

  const noVerdict = Object.assign({}, DGS10); delete noVerdict.stale;
  t = await info({ search: '?m=treasury_10y', routes: { [SERIES_DGS10]: { status: 200, body: noVerdict } } });
  eq([t.text('mi-val'), t.$('mi-stale').style.display], ['4.1%', 'none'], 'an answer without a stale verdict shows the figure but no badge (never a guessed "Up to date")');

  const hostile = Object.assign({}, DGS10, { label: '<img src=x onerror=alert(1)> yield\'s "rate"' });
  t = await info({ search: '?m=treasury_10y', routes: { [SERIES_DGS10]: { status: 200, body: hostile } } });
  eq(t.doc.querySelectorAll('img').length, 0, 'a label carrying markup draws no element');
  eq(t.text('mi-sub'), '<img src=x onerror=alert(1)> yield\'s "rate"', 'it shows as plain text');
  ok(t.doc.querySelector('#mi-trend svg').getAttribute('aria-label') === hostile.label, 'the chart\'s label attribute holds the text, escaped on the way in');

  const states = [
    ['signed out', { signedIn: false }, /^SIGN IN REQUIRED ?Sign in to see this series\.$/],
    ['session ended', { signedIn: false, expired: true }, /^SESSION EXPIRED ?Your session has ended/],
    ['no access (403)', { routes: { [SERIES_DGS10]: { status: 403, body: { detail: 'this account has no access' } } } }, /Ask the owner of this account to give you access\./],
    ['route not deployed (404)', { routes: {} }, /aren't available on this server yet/],
    ['database update missing (provisioned:false)', { routes: { [SERIES_DGS10]: { status: 200, body: { provisioned: false, points: [], detail: 'x' } } } }, /needs a database update that hasn't been applied yet/],
    ['database not ready (503)', { routes: { [SERIES_DGS10]: { status: 503, body: { detail: 'x' } } } }, /isn't ready right now/],
    ['nothing stored yet', { routes: { [SERIES_DGS10]: { status: 200, body: Object.assign({}, DGS10, { points: [] }) } } }, /No figures are stored for this yet/],
    ['server error (500)', { routes: { [SERIES_DGS10]: { status: 500, body: { detail: 'boom' } } } }, /had a problem/]
  ];
  for (const [name, o, re] of states) {
    t = await info(Object.assign({ search: '?m=treasury_10y' }, o));
    ok(re.test(t.text('mi-trend')), name + ': ' + t.text('mi-trend'));
    eq(t.text('mi-val'), '—', name + ': no number is shown');
    eq(t.doc.querySelectorAll('svg').length, 0, name + ': no chart is drawn');
    ok(t.$('mi-stale').style.display === 'none', name + ': no freshness badge');
    // signed out and session ended draw the house sign-in card (fl-auth.js adds its button to it);
    // the other states are not about signing in and must not carry that heading
    const head = t.doc.querySelector('#mi-trend .mi-state > .section-label');
    eq(head ? head.textContent : null, name === 'signed out' ? 'SIGN IN REQUIRED' : name === 'session ended' ? 'SESSION EXPIRED' : null,
       name + ': the sign-in card heading');
  }
  // the real fl-auth.js finds that card and gives the person something to press
  for (const [name, o, word] of [['signed out', { signedIn: false }, 'SIGN IN REQUIRED'], ['session ended', { signedIn: false, expired: true }, 'SESSION EXPIRED']]) {
    t = await info(Object.assign({ search: '?m=treasury_10y', auth: true }, o));
    const btn = t.doc.querySelector('#mi-trend .mi-state [data-fl-signin]');
    ok(btn && btn.localName === 'button' && btn.textContent === 'Sign in', name + ' (' + word + '): fl-auth.js adds its Sign in button inside the card');
  }
  t = await info({ search: '?m=treasury_10y', auth: true, routes: { [SERIES_DGS10]: { status: 403, body: { detail: 'x' } } } });
  eq(t.doc.querySelectorAll('[data-fl-signin]').length, 0, 'no access (signed in, refused): no Sign in button');
  t = await info({ search: '?m=rental_vacancy&c=rivergate', auth: true, signedIn: false, files: { [CEN_FILE]: CENSUS } });
  ok(/^SIGN IN REQUIRED/.test(t.text('mi-trend')) && t.doc.querySelector('#mi-trend [data-fl-signin]'), 'the county trend signed out: the same card, with its button');
  eq([t.text('mi-val'), t.text('mi-stale')], ['7.5%', 'Stale'], 'and the snapshot headline stays (the API answered nothing)');
  t = await info({ search: '?m=treasury_10y', routes: { [SERIES_DGS10]: { status: 200, body: Object.assign({}, DGS10, { points: [] }) } } });
  eq(t.text('mi-sub'), 'No figures stored yet', 'nothing stored: the headline says so');

  // ── 2. county figures ─────────────────────────────────────────────────────────────────────
  section('2. market-info: county figures');
  const both = { [CEN_FILE]: CENSUS, [REV_FILE]: REV };
  t = await info({ search: '?m=rental_vacancy&c=rivergate', files: both,
    routes: { 'GET /api/market/series/ACS%3Arental_vacancy?geo=99001&years=5': { status: 200, body: ACS_RENTAL } } });
  eq(t.fetched, [CEN_FILE], 'rental vacancy reads only the Census snapshot');
  eq(t.calls, ['GET /api/market/series/ACS%3Arental_vacancy?geo=99001&years=5'], 'the county\'s own series, by its place code from the Census snapshot');
  // the API's rental vacancy is the same measure as the snapshot's (same Census formula) and its
  // newest point covers a later survey, so it is the headline; the snapshot stays in the chart
  eq([t.text('mi-val'), t.text('mi-sub')], ['6.9%', 'Rivergate County'], 'the headline is the API\'s NEWER point of the same measure, not the older snapshot figure');
  eq(t.text('mi-asof'), 'Census 5-year survey, 2020-2024, from the market data service. Newer than the snapshot figure below (7.5%, period 2019-2023).',
     'its own as-of words, and the older snapshot figure named');
  eq([t.text('mi-stale'), t.$('mi-stale').className], ['Up to date', 'tag b-green'], 'the API\'s own verdict (stale:false), not the snapshot\'s');
  eq(Array.from(t.doc.querySelectorAll('#mi-chart .barrow')).map((r) => r.querySelector('.barval').textContent), ['12.25%', '7.5%', '4.1%'], 'bars, highest first');
  eq(t.doc.querySelectorAll('#mi-chart .barrow.me').length, 1, 'the picked county is highlighted');
  ok(t.doc.querySelector('#mi-chart .barrow.me .bn').textContent === 'Rivergate County', 'the highlighted bar is Rivergate');
  eq(t.doc.querySelectorAll('img').length, 0, 'a county name carrying markup draws no element');
  ok(/Snapshot saved May 1, 2026 \(copied by hand\)/.test(t.text('mi-countyasof')), 'the by-county card says when the snapshot was saved: ' + t.text('mi-countyasof'));
  ok(/YOUR COUNTY OVER TIME \(5 YEARS\) · RENTAL VACANCY RATE/.test(t.text('mi-trendtitle')), 'the trend card names the series it draws');
  ok(/Newest: 6\.9%, Census 5-year survey, 2020-2024\./.test(t.text('mi-trend')), 'the county trend gives its newest point with its survey years');
  ok(t.doc.querySelector('#mi-trend svg path'), 'and draws its line');

  section('2a. the headline: snapshot or the newer API point (same measure only)');
  const ACS_SAME = Object.assign({}, ACS_RENTAL, { stale: true, points: [ACS_RENTAL.points[0]] });
  t = await info({ search: '?m=rental_vacancy&c=rivergate', files: both,
    routes: { 'GET /api/market/series/ACS%3Arental_vacancy?geo=99001&years=5': { status: 200, body: ACS_SAME } } });
  eq([t.text('mi-val'), t.text('mi-sub')], ['7.5%', 'Rivergate County'], 'the API has only the snapshot\'s own survey: the snapshot figure stays');
  ok(/^Census 5-year survey, 2019-2023\. Stale/.test(t.text('mi-asof')), 'its period, and stale on the Census cadence: ' + t.text('mi-asof'));
  eq([t.text('mi-stale'), t.$('mi-stale').className], ['Stale', 'tag b-yellow'], 'a stale badge on the snapshot figure');
  for (const [name, h] of [['server error', { status: 500, body: { detail: 'boom' } }], ['nothing stored', { status: 200, body: Object.assign({}, ACS_RENTAL, { points: [] }) }],
                           ['database update missing', { status: 200, body: { provisioned: false, points: [] } }]]) {
    t = await info({ search: '?m=rental_vacancy&c=rivergate', files: both, routes: { 'GET /api/market/series/ACS%3Arental_vacancy?geo=99001&years=5': h } });
    eq([t.text('mi-val'), t.text('mi-stale')], ['7.5%', 'Stale'], name + ': the snapshot figure is the fallback');
  }
  const REV_CAP = { provisioned: true, series_id: 'REV:cap_rate', label: 'Market cap rate (entered by hand)', geo_key: '99001', stale_after_days: 200, stale: false,
    points: [{ observation_date: '2026-03-31', value: 5.2, check_status: 'ok', source_period: '2026-Q1' }, { observation_date: '2026-10-02', value: 5.65, check_status: 'ok', source_period: '2026-Q3' }] };
  const CAP_PATH = 'GET /api/market/series/REV%3Acap_rate?geo=99001&years=5';
  t = await info({ search: '?m=cap_rate&c=rivergate', files: both, routes: { [CAP_PATH]: { status: 200, body: REV_CAP } } });
  eq([t.text('mi-val'), t.text('mi-sub')], ['5.65%', 'Rivergate Co.'], 'cap rate: the owner\'s newer 2026-Q3 figure is the headline, not the 2026-Q1 snapshot');
  eq(t.text('mi-asof'), 'Period 2026-Q3, from the market data service. Newer than the snapshot figure below (5.2%, period 2026-Q1).', 'with its own period');
  eq(t.text('mi-stale'), 'Up to date', 'and the API\'s verdict');
  eq(Array.from(t.doc.querySelectorAll('#mi-chart .barrow.me .barval')).map((e) => e.textContent), ['5.2%'], 'the by-county chart is still the snapshot');
  t = await info({ search: '?m=cap_rate&c=rivergate', files: both, routes: { [CAP_PATH]: { status: 200, body: Object.assign({}, REV_CAP, { stale: true }) } } });
  eq([t.text('mi-val'), t.text('mi-stale')], ['5.65%', 'Stale'], 'a newer API point the API calls stale: shown with the API\'s Stale badge');
  ok(/may be out of date\.$/.test(t.text('mi-asof')), 'and the as-of line says so');
  const capNoVerdict = Object.assign({}, REV_CAP); delete capNoVerdict.stale;
  t = await info({ search: '?m=cap_rate&c=rivergate', files: both, routes: { [CAP_PATH]: { status: 200, body: capNoVerdict } } });
  eq([t.text('mi-val'), t.$('mi-stale').style.display], ['5.65%', 'none'], 'no verdict from the API: no badge (the snapshot\'s badge is not left behind)');
  t = await info({ search: '?m=cap_rate&c=rivergate', files: both, routes: { [CAP_PATH]: { status: 200, body: Object.assign({}, REV_CAP, {
    points: [{ observation_date: '2026-04-15', value: 5.3, source_period: '2026-Q1' }] }) } } });
  eq([t.text('mi-val'), t.text('mi-stale')], ['5.2%', 'Stale'], 'the same quarter typed in later is not newer: the snapshot figure stays');
  t = await info({ search: '?m=vacancy_all&c=rivergate', files: both, routes: { 'GET /api/market/series/ACS%3Atotal_vacancy?geo=99001&years=5': { status: 200, body: {
    provisioned: true, label: 'Total housing vacancy rate', stale: false, points: [{ observation_date: '2025-12-31', value: 22.1, source_period: '2021-2025' }] } } } });
  eq(t.text('mi-val'), '19.4%', 'total vacancy: the Census series is a different source from the Reventure snapshot, so it never takes the headline');
  t = await info({ search: '?m=census_rev_gap&c=rivergate', files: both, routes: { 'GET /api/market/series/ACS%3Aseasonal_share?geo=99001&years=5': { status: 200, body: {
    provisioned: true, label: 'Seasonal and vacation homes share', stale: false, points: [{ observation_date: '2025-12-31', value: 9.9, source_period: '2021-2025' }] } } } });
  eq(t.text('mi-val'), '+11.9pp', 'the gap: the seasonal-share series is a different measure, so it never takes the headline');

  section('2a2. the place code comes straight from the Census file');
  const CEN_FAILED = { data_year: 2023, scraped_at: '2026-05-01T04:00:00Z', counties: Object.assign({}, CENSUS.counties, {
    rivergate: { label: 'Rivergate County, Texas', fips: '99001', rental_vacancy_rate_pct: null, scrape_status: 'failed' } }) };
  const failedFiles = { [CEN_FILE]: CEN_FAILED, [REV_FILE]: REV };
  for (const [m, id] of [['cap_rate', 'REV%3Acap_rate'], ['vacancy_all', 'ACS%3Atotal_vacancy'], ['census_rev_gap', 'ACS%3Aseasonal_share']]) {
    t = await info({ search: '?m=' + m + '&c=rivergate', files: failedFiles,
      routes: { ['GET /api/market/series/' + id + '?geo=99001&years=5']: { status: 200, body: { provisioned: true, label: 'x', stale: false, points: [] } } } });
    eq(t.calls, ['GET /api/market/series/' + id + '?geo=99001&years=5'], m + ': a county whose rental figure failed still has its place code, and its series is asked for');
    ok(!/place code/.test(t.text('mi-trend')), m + ': no false "place code isn\'t in the snapshot"');
  }
  t = await info({ search: '?m=rental_vacancy&c=rivergate', files: failedFiles,
    routes: { 'GET /api/market/series/ACS%3Arental_vacancy?geo=99001&years=5': { status: 200, body: ACS_RENTAL } } });
  eq([t.text('mi-val'), t.text('mi-sub')], ['6.9%', 'Rivergate County'], 'rental vacancy with no snapshot figure for the county: the API\'s point of the same measure is the headline');
  eq(t.text('mi-asof'), 'Census 5-year survey, 2020-2024, from the market data service.', 'with its own as-of words (no snapshot figure to compare)');
  t = await info({ search: '?m=rental_vacancy&c=rivergate', files: failedFiles });
  eq([t.text('mi-val'), t.text('mi-sub')], ['—', 'No figure for this county in the snapshot.'], 'and with the API saying nothing: no number');

  section('2a3. a newer API point the feed\'s self-check flagged');
  // the API stores an ACS vintage as 'suspect' when its unit counts swing past the feed's check
  const ACS_SUSPECT = Object.assign({}, ACS_RENTAL, { stale: false, points: [ACS_RENTAL.points[0],
    { observation_date: '2024-12-31', value: 31.4, check_status: 'suspect', source_period: '2020-2024' }] });
  const RENTAL_PATH = 'GET /api/market/series/ACS%3Arental_vacancy?geo=99001&years=5';
  t = await info({ search: '?m=rental_vacancy&c=rivergate', files: both, routes: { [RENTAL_PATH]: { status: 200, body: ACS_SUSPECT } } });
  eq([t.text('mi-val'), t.text('mi-sub')], ['7.5%', 'Rivergate County'], 'a snapshot figure and a newer but flagged API point: the clean snapshot figure stays the headline');
  ok(/^Census 5-year survey, 2019-2023\. Stale/.test(t.text('mi-asof')), 'with the snapshot\'s own period and stale words: ' + t.text('mi-asof'));
  ok(/newer figure from the market data service \(31\.4%, Census 5-year survey, 2020-2024\) was flagged by the feed’s self-check, so it is not used here\.$/.test(t.text('mi-asof')),
     'and the as-of line says why the newer figure is not used: ' + t.text('mi-asof'));
  ok(!/Newer than the snapshot figure/.test(t.text('mi-asof')), 'the flagged point is not announced as the newer headline');
  eq([t.text('mi-stale'), t.$('mi-stale').className], ['Stale', 'tag b-yellow'], 'the snapshot\'s own badge stays (not the API\'s green "Up to date")');
  ok(/1 figure was flagged/.test(t.text('mi-trend')), 'the trend card still marks the flagged point');
  t = await info({ search: '?m=cap_rate&c=rivergate', files: both, routes: { [CAP_PATH]: { status: 200, body: Object.assign({}, REV_CAP, {
    points: [REV_CAP.points[0], Object.assign({}, REV_CAP.points[1], { check_status: 'suspect' })] }) } } });
  eq([t.text('mi-val'), t.text('mi-stale')], ['5.2%', 'Stale'], 'cap rate: a newer flagged quarter does not replace the snapshot figure either');
  t = await info({ search: '?m=rental_vacancy&c=rivergate', files: failedFiles, routes: { [RENTAL_PATH]: { status: 200, body: ACS_SUSPECT } } });
  eq([t.text('mi-val'), t.text('mi-sub')], ['31.4%', 'Rivergate County'], 'no snapshot figure for the county: the flagged API point is shown (it is the only figure)');
  eq(t.text('mi-asof'), 'Census 5-year survey, 2020-2024, from the market data service. Flagged by the feed’s self-check, so check it before relying on it.',
     'with a plain warning that the self-check flagged it');
  t = await info({ search: '?m=cap_rate&c=rivergate', files: { [CEN_FILE]: CENSUS }, routes: { [CAP_PATH]: { status: 200, body: Object.assign({}, REV_CAP, {
    stale: true, points: [Object.assign({}, REV_CAP.points[1], { check_status: 'suspect' })] }) } } });
  eq(t.text('mi-val'), '5.65%', 'the Reventure file missing and the only API point flagged: the point is shown');
  eq(t.text('mi-asof'), 'Period 2026-Q3, from the market data service. Flagged by the feed’s self-check, so check it before relying on it. Stale: older than this series usually gets, so it may be out of date.',
     'with both the flag warning and the API\'s stale words');

  for (const [name, cen] of [['the Census file missing', undefined], ['the Census file unreachable', new Error('offline')]]) {
    const files = { [REV_FILE]: REV }; if (cen) files[CEN_FILE] = cen;
    t = await info({ search: '?m=cap_rate&c=rivergate', files });
    eq(t.calls, [], name + ': no API call (there is no place code to ask with)');
    ok(/Census snapshot couldn’t be read/.test(t.text('mi-trend')), name + ': the trend card says the Census file could not be read: ' + t.text('mi-trend'));
    ok(!/place code isn’t in the Census snapshot/.test(t.text('mi-trend')), name + ': and does not blame a missing place code');
    eq([t.text('mi-val'), t.text('mi-sub')], ['5.2%', 'Rivergate Co.'], name + ': the Reventure headline still shows');
  }
  t = await info({ search: '?m=cap_rate&c=rivergate', files: { [CEN_FILE]: CENSUS }, routes: { [CAP_PATH]: { status: 200, body: REV_CAP } } });
  eq([t.text('mi-val'), t.text('mi-sub')], ['5.65%', 'Rivergate County'], 'the Reventure file missing but the API has the cap rate: the API point fills the headline, named from the Census file');
  ok(/snapshot file isn’t available/.test(t.text('mi-chart')), 'and the chart still says the snapshot is missing');

  section('2b. the gap drill-in (census-rev-gap)');
  t = await info({ search: '?m=census_rev_gap&c=rivergate', files: both,
    routes: { 'GET /api/market/series/ACS%3Aseasonal_share?geo=99001&years=5': { status: 200, body: { provisioned: true, points: [], label: 'Seasonal and vacation homes share' } } } });
  ok(t.fetched.indexOf(CEN_FILE) >= 0 && t.fetched.indexOf(REV_FILE) >= 0, 'the gap reads BOTH files (rental from Census, total from Reventure)');
  const rows = Array.from(t.doc.querySelectorAll('#mi-chart .barrow'));
  eq(rows.length, 3, 'one bar per county in both files (the old drill-in drew none)');
  eq(rows.map((r) => r.querySelector('.barval').textContent), ['+11.9pp', '0pp', '-2.3pp'], 'total minus rental, signed, highest first');
  eq(rows.map((r) => /width:(\d+)%/.exec(r.querySelector('.barfill').getAttribute('style'))[1]), ['100', '0', '19'], 'zero is an empty track; the negative bar still draws');
  eq(rows.map((r) => r.classList.contains('neg')), [false, false, true], 'the negative bar is marked');
  eq([t.text('mi-val'), t.text('mi-sub')], ['+11.9pp', 'Rivergate County · total minus rental vacancy'], 'the headline is the picked county\'s positive gap');
  ok(/Total vacancy: Reventure, period 2024-12\. Rental vacancy: Census 5-year survey, 2019-2023\./.test(t.text('mi-asof')), 'both periods are named: ' + t.text('mi-asof'));
  eq(t.text('mi-stale'), 'Stale', 'stale when either figure is');
  ok(/minus rental vacancy/.test(t.text('mi-countyasof')) && /Different sources and years/.test(t.text('mi-countyasof')), 'the caption says how the gap is made and that the years differ');
  ok(/below zero \(yellow\)/.test(t.text('mi-countyasof')), 'and explains a bar below zero');
  ok(/No figures are stored for this yet/.test(t.text('mi-trend')), 'the county\'s seasonal-share series with nothing stored says so');
  ok(/total vacancy \(Reventure\) minus rental vacancy \(Census\)/i.test(t.text('mi-what')), 'the explainer states the same sign the chart uses');

  section('2c. no county, no place code, no snapshot');
  t = await info({ search: '?m=rental_vacancy', files: both });
  eq(t.calls, [], 'no county picked: no county series is asked for');
  eq([t.text('mi-val'), t.text('mi-sub')], ['—', 'Pick a county on the Market screen to see its figure.'], 'no county picked: no number (it used to show the highest county as if it were yours)');
  ok(/Pick a county/.test(t.text('mi-trend')), 'the trend card says to pick a county');
  eq(t.doc.querySelectorAll('#mi-chart .barrow').length, 3, 'the by-county chart still draws');

  t = await info({ search: '?m=vacancy_all&c=cobble', files: both });
  eq(t.calls, [], 'a county with no place code in the Census snapshot: no API call with a made-up code');
  ok(/place code isn’t in the Census snapshot/.test(t.text('mi-trend')), 'and the trend card says why');
  eq([t.text('mi-val'), t.text('mi-sub')], ['30%', 'Cobble Co.'], 'the Reventure figure is still shown');
  ok(/^Reventure, period 2024-12\. Stale/.test(t.text('mi-asof')), 'with its period and stale on the hand-entered cadence');

  t = await info({ search: '?m=cap_rate&c=rivergate', files: both,
    routes: { 'GET /api/market/series/REV%3Acap_rate?geo=99001&years=5': { status: 200, body: { provisioned: false, points: [] } } } });
  eq([t.text('mi-val'), t.text('mi-sub')], ['5.2%', 'Rivergate Co.'], 'cap rate: the picked county from the Reventure snapshot');
  ok(/needs a database update/.test(t.text('mi-trend')), 'the county series answers provisioned:false -> said in plain words');

  t = await info({ search: '?m=cap_rate&c=millbank', files: {} });
  ok(/snapshot file isn’t available/.test(t.text('mi-chart')), 'no snapshot file: said plainly');
  eq(t.text('mi-val'), '—', 'and no number');

  t = await info({ search: '?m=census_rev_gap&c=rivergate', files: { [CEN_FILE]: CENSUS, [REV_FILE]: new Error('offline') } });
  ok(/snapshot file isn’t available/.test(t.text('mi-chart')), 'the gap with one file unreachable: said plainly, no half-made gap');
  eq(t.doc.querySelectorAll('#mi-chart .barrow').length, 0, 'and no bars');

  t = await info({ search: '?m=rental_vacancy&c=ghost', files: both });
  eq([t.text('mi-val'), t.text('mi-sub')], ['—', 'No figure for this county in the snapshot.'], 'a county not in the snapshot: no number');

  for (const m of ['nope', 'toString', '__proto__']) {
    t = await info({ search: '?m=' + m, files: both });
    eq(t.text('mi-head'), '％ Rental Yield (cap rate)', 'an unknown metric (' + m + ') falls back to the cap rate');
  }

  // ── 3. market-catalog ─────────────────────────────────────────────────────────────────────
  section('3. market-catalog: honest labels, nothing to press');
  t = await boot(CATALOG, {});
  const tiles = Array.from(t.doc.querySelectorAll('.ctile'));
  eq(t.doc.querySelectorAll('button').length, 0, 'no buttons at all (the "+ Add" and "connect" buttons are gone)');
  eq(t.doc.querySelectorAll('[onclick]').length, 0, 'no inline handlers');
  eq([t.doc.querySelectorAll('#cat-soon .ctile').length, t.doc.querySelectorAll('#cat-later .ctile').length, t.doc.querySelectorAll('#cat-onboard .ctile').length],
     [5, 3, 6], 'five coming, three coming later, six already on the board');
  ok(tiles.every((el) => { const lab = el.querySelector('.state'); return lab && lab.localName === 'span' && ['Coming', 'Coming later', 'On your board'].indexOf(lab.textContent) >= 0; }),
     'every entry carries a plain label (a span, not a button)');
  ok(!/\+ Add|✓ Added|🔒|tap the source chip/i.test(t.doc.body.textContent), 'no add, added or connect wording');
  ok(/isn’t built yet/.test(t.text('cat-intro')) && /don’t need to connect anything/.test(t.text('cat-intro')), 'the intro says adding is not built and nothing needs connecting');
  const reg = JSON.parse(read('config/layers.json'));
  const marketTiles = reg.layers.filter((l) => l.group === 'market' && l.id !== 'portfolio' && !(l.data && l.data.type === 'static'));
  eq(t.doc.querySelectorAll('#cat-onboard .ctile').length, marketTiles.length, 'the "on your board" list matches the Market tiles in config/layers.json (' + marketTiles.length + ')');
  ok(marketTiles.length >= 6, 'derive-zero: found ' + marketTiles.length + ' Market data tiles in the registry');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
