'use strict';
/* W3-10 — shared/fl-home-market.js (window.FLHomeMarket), the home board's Market lasso helpers, run (not grepped).
   Plain node:  node tests/w3_10_home_market.test.js   (exit code 1 on failure)

     1. MARKET_SERIES and seriesFor: the five home tiles map to the API's series ids; a layer's own data.series wins
     2. marketFrom: one GET /api/market/indicators answer -> {status, byId}; refusals classified by flMarket.seriesState;
        an indicator about some other place is dropped
     3. cardState: an API figure with its date (observation_date, or source_period for Census and hand-entered figures),
        STALE and "check flagged" from the server; has_data:false falls back to the snapshot ONLY then, labelled with its
        date and a cadence verdict; no county -> pick_county (national rates still drawn); signed out / no access / not
        set up / down each in words, never a number
     4. gapState: the API's two Census figures for the same place ('Census, same survey'); else today's two snapshots
        ('snapshot, two sources'); the sign is kept, never flipped
     5. srcState / srcInfo: live, stale, snapshot, none, off; FL from the board's own read; DEALCHECK not built
     6. countyOptions: every Census county with its place code, unioned with Reventure keys, by the Census name
     7. areaOk: a saved market_area value is cleaned
     8. the files: no vendor sign-up links, no raw API address, no "Tap to connect"
   Made-up data only (fictitious "Rivergate" counties, made-up place codes). No network. */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

// the browser order: fl-api-market.js, then fl-home-market.js (index.html)
const win = { console };
win.window = win;
const ctx = vm.createContext(win);
vm.runInContext(read('shared/fl-api-market.js'), ctx, { filename: 'fl-api-market.js' });
vm.runInContext(read('shared/fl-home-market.js'), ctx, { filename: 'fl-home-market.js' });
const H = win.FLHomeMarket;
// ...and loaded the other way round (fl-home-market.js first), it still finds flMarket when asked
const win2 = { console }; win2.window = win2;
const ctx2 = vm.createContext(win2);
vm.runInContext(read('shared/fl-home-market.js'), ctx2, { filename: 'fl-home-market.js' });
vm.runInContext(read('shared/fl-api-market.js'), ctx2, { filename: 'fl-api-market.js' });

function day(offset) {
  const d = new Date(); d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}
const L = (id, extra) => Object.assign({ id, group: 'market', title: id, data: { type: 'json_file' } }, extra || {});
const CENSUS = {
  data_year: 2023, scraped_at: '2026-05-01T04:00:00Z',
  counties: {
    rivergate: { label: 'Rivergate County, Texas', fips: '48999', rental_vacancy_rate_pct: 7.5, source_year: 2023 },
    stonebrook: { label: 'Stonebrook County, Texas', fips: '48997', rental_vacancy_rate_pct: 12.25, source_year: 2023 },
    nofips: { label: 'Nocode County, Texas', rental_vacancy_rate_pct: 5 }
  }
};
const REV = {
  scraped_at: '2026-05-02T03:00:00-05:00',
  counties: {
    rivergate: { label: 'Rivergate Co. (Lakeside)', state: 'TX', cap_rate: { value: 6.1, source_period: '2026-Q1' }, vacancy_rate: { value: 20.1, source_period: '2024-12' } },
    stonebrook: { label: 'Stonebrook Co.', state: 'TX', cap_rate: { value: 5.2, source_period: '2020-Q1' }, vacancy_rate: { value: 10, source_period: '2024-12' } },
    revonly: { label: 'Revonly Co. (Hills)', state: 'OK', cap_rate: { value: 7, source_period: '2026-Q1' } }
  }
};
const SNAPS = { census: CENSUS, reventure: REV };
const RIVER = { v: 1, state: 'TX', county: 'rivergate', fips: '48999' };
function ind(series_id, geo_key, extra) {
  return Object.assign({ series_id, geo_key, has_data: true, value: 4.25, unit: 'percent', observation_date: day(-1),
    source: 'fred', source_type: 'automated', source_period: null, check_status: 'ok', stale: false }, extra || {});
}
function answer(inds, extra) {
  return { ok: true, status: 200, data: Object.assign({ provisioned: true, geo: '48999', as_of: day(0), indicators: inds }, extra || {}) };
}

section('1. MARKET_SERIES and seriesFor');
{
  eq(Object.assign({}, H.MARKET_SERIES), { 'treasury-10y': 'FRED:DGS10', 'mortgage-30y': 'FRED:MORTGAGE30US', 'cap-rate': 'REV:cap_rate',
    'vacancy-all': 'ACS:total_vacancy', 'rental-vacancy': 'ACS:rental_vacancy' }, 'the five home tiles and their series');
  eq(H.seriesFor(L('cap-rate')), 'REV:cap_rate', 'cap-rate -> REV:cap_rate');
  eq(H.seriesFor(L('cap-rate', { data: { series: 'ACS:seasonal_share' } })), 'ACS:seasonal_share', 'a layer\'s own data.series wins');
  eq(H.seriesFor(L('portfolio')), null, 'Portfolio is not a market series');
  ok(H.isGap(L('census-rev-gap')) && H.isGap(L('x', { data: { source: 'vacancy_gap' } })), 'the gap tile is known by id or by its data source');
  // the registry's market tiles all map (so every market card reads the API)
  const reg = JSON.parse(read('config/layers.json'));
  reg.layers.filter((l) => l.group === 'market' && l.data && l.data.type === 'json_file').forEach((l) => {
    ok(!!H.seriesFor(l), l.id + ': a market series');
  });
}

section('2. marketFrom');
{
  const m = H.marketFrom(answer([ind('FRED:DGS10', 'US'), ind('ACS:rental_vacancy', '48999'), ind('ACS:total_vacancy', '01001')]), '48999', { authed: true });
  eq(m.status, 'ok', 'a provisioned answer is ok');
  eq(Object.keys(m.byId).sort(), ['ACS:rental_vacancy', 'FRED:DGS10'], 'an indicator about some other place is dropped');
  eq(H.marketFrom({ ok: true, status: 200, data: { provisioned: false, indicators: [] } }, 'US', { authed: true }).status, 'not_set_up', 'provisioned:false -> not_set_up');
  eq(H.marketFrom({ ok: false, status: 403, data: null }, 'US', { authed: true }).status, 'no_access', '403 -> no_access');
  eq(H.marketFrom({ ok: false, status: 401, data: null }, 'US', { authed: true }).status, 'signed_out', '401 -> signed_out');
  eq(H.marketFrom({ ok: false, status: 0, data: null }, 'US', { authed: false }).status, 'signed_out', 'no token -> signed_out');
  eq(H.marketFrom({ ok: false, status: 0, data: null }, 'US', { authed: true }).status, 'down', 'no answer while signed in -> down');
  eq(H.marketFrom({ ok: false, status: 404, data: null }, 'US', { authed: true }).status, 'not_set_up', 'route not deployed -> not_set_up');
  eq(H.marketFrom({ ok: false, status: 500, data: null }, 'US', { authed: true }).status, 'down', '500 -> down');
  const m2 = win2.FLHomeMarket.marketFrom({ ok: false, status: 403, data: null }, 'US', { authed: true });
  eq(m2.status, 'no_access', 'loaded before fl-api-market.js, the helpers still find it');
}

section('3. cardState');
{
  const okM = (inds) => H.marketFrom(answer(inds), '48999', { authed: true });
  // an API figure with its date
  let st = H.cardState(L('treasury-10y'), okM([ind('FRED:DGS10', 'US', { value: 4.21, observation_date: '2026-12-03' })]), SNAPS, RIVER);
  eq([st.kind, st.value, st.unit, st.asOf, st.stale, st.source], ['api', 4.21, '%', 'as of Dec 3, 2026', false, 'FRED'], 'FRED figure from the API, dated by its observation');
  eq(H.valueText(st), '4.21%', 'drawn as 4.21%');
  st = H.cardState(L('treasury-10y'), okM([ind('FRED:DGS10', 'US', { stale: true, check_status: 'suspect' })]), SNAPS, RIVER);
  ok(st.stale === true && st.suspect === true, 'stale and suspect come from the server');
  st = H.cardState(L('rental-vacancy'), okM([ind('ACS:rental_vacancy', '48999', { value: 8.4, source: 'census_acs5', source_period: '2020-2024', observation_date: '2024-12-31' })]), SNAPS, RIVER);
  eq([st.kind, st.asOf, st.source], ['api', 'as of Census 5-year survey, 2020-2024', 'Census'], 'a Census figure is dated by its survey period');
  st = H.cardState(L('cap-rate'), okM([ind('REV:cap_rate', '48999', { value: 6.5, source: 'manual', source_type: 'manual', source_period: '2026-Q3', observation_date: '2026-09-30' })]), SNAPS, RIVER);
  eq([st.kind, st.asOf, st.source], ['api', 'as of period 2026-Q3', 'Entered by hand'], 'a hand-entered figure is dated by its period');
  // has_data:false -> the snapshot, labelled, ONLY then
  st = H.cardState(L('cap-rate'), okM([ind('REV:cap_rate', '48999', { has_data: false, value: null })]), SNAPS, RIVER);
  eq([st.kind, st.value, st.asOf, st.source], ['snapshot', 6.1, 'snapshot · May 2, 2026', 'Reventure snapshot'], 'has_data:false + a snapshot -> the snapshot with its date');
  st = H.cardState(L('cap-rate'), okM([ind('REV:cap_rate', '48997', { has_data: false, value: null })]), SNAPS, Object.assign({}, RIVER, { county: 'stonebrook', fips: '48997' }));
  eq([st.kind, st.stale], ['snapshot', true], 'a snapshot older than its cadence is stale');
  st = H.cardState(L('rental-vacancy'), okM([]), SNAPS, RIVER);
  eq([st.kind, st.value, st.source], ['snapshot', 7.5, 'Census snapshot'], 'a series missing from the answer falls back like has_data:false');
  st = H.cardState(L('treasury-10y'), okM([ind('FRED:DGS10', 'US', { has_data: false, value: null })]), SNAPS, RIVER);
  eq(st.kind, 'none', 'FRED with no figure and no snapshot -> none');
  ok(/^No figure yet/.test(st.words) && !/connect/i.test(st.words), 'FRED with no data says "No figure yet", never "connect": ' + st.words);
  // the API down: no snapshot is passed off in its place
  st = H.cardState(L('cap-rate'), H.marketFrom({ ok: false, status: 0 }, '48999', { authed: true }), SNAPS, RIVER);
  eq([st.kind, st.value], ['down', null], 'the API down -> down, no snapshot number');
  st = H.cardState(L('cap-rate'), H.marketFrom({ ok: true, status: 200, data: { provisioned: false } }, '48999', { authed: true }), SNAPS, RIVER);
  eq(st.kind, 'not_set_up', 'not set up yet');
  ok(/not set up yet/.test(st.words), 'the not-set-up words');
  st = H.cardState(L('mortgage-30y'), H.marketFrom({ ok: false, status: 0 }, 'US', { authed: false }), SNAPS, null);
  eq([st.kind, st.words], ['signed_out', 'Sign in to see market figures'], 'signed out');
  st = H.cardState(L('mortgage-30y'), H.marketFrom({ ok: false, status: 403 }, 'US', { authed: true }), SNAPS, null);
  eq(st.kind, 'no_access', '403 -> no access');
  // no county picked: local cards ask; national cards still draw
  const usM = H.marketFrom(answer([ind('FRED:MORTGAGE30US', 'US', { value: 6.71 })], { geo: 'US' }), 'US', { authed: true });
  eq(H.cardState(L('cap-rate'), usM, SNAPS, null).kind, 'pick_county', 'no county -> pick_county');
  eq(H.cardState(L('mortgage-30y'), usM, SNAPS, null).kind, 'api', 'no county -> the national rate still shows');
  eq(H.cardState(L('mortgage-30y'), null, SNAPS, null).kind, 'checking', 'not read yet -> checking');
  // a county without a place code
  st = H.cardState(L('rental-vacancy'), usM, SNAPS, { v: 1, state: 'TX', county: 'nofips', fips: null });
  eq(st.kind, 'snapshot', 'a county with no place code: its snapshot figure, labelled');
  st = H.cardState(L('cap-rate'), usM, SNAPS, { v: 1, state: 'TX', county: 'nofips', fips: null });
  ok(st.kind === 'none' && /place code/.test(st.words), 'no place code and no snapshot -> says "no place code"');
  // a saved county with no snapshot at all
  st = H.cardState(L('cap-rate'), okM([ind('REV:cap_rate', '48999', { has_data: false, value: null })]), SNAPS, { v: 1, state: 'TX', county: 'elsewhere', fips: '48999' });
  ok(st.kind === 'none' && /No market snapshot for your area yet/.test(st.words), 'a county outside the snapshots says so');
}

section('4. gapState');
{
  const both = H.marketFrom(answer([
    ind('ACS:total_vacancy', '48999', { value: 18.0, source: 'census_acs5', source_period: '2020-2024' }),
    ind('ACS:rental_vacancy', '48999', { value: 21.5, source: 'census_acs5', source_period: '2020-2024' })]), '48999', { authed: true });
  let g = H.gapState(both, SNAPS, RIVER);
  eq([g.kind, g.value, g.label], ['api', -3.5, 'Census, same survey'], 'the API gap: total minus rental, same survey, sign kept');
  eq(H.valueText(g), '-3.5pp', 'a negative gap keeps its minus');
  const one = H.marketFrom(answer([ind('ACS:total_vacancy', '48999', { value: 18.0, source: 'census_acs5' })]), '48999', { authed: true });
  g = H.gapState(one, SNAPS, RIVER);
  eq([g.kind, Math.round(g.value * 10) / 10, g.label], ['snapshot', 12.6, 'snapshot, two sources'], 'only one API figure -> the snapshot gap (20.1 - 7.5)');
  eq(H.valueText(g), '+12.6pp', 'drawn signed');
  eq(H.gapState(one, SNAPS, null).kind, 'pick_county', 'no county -> pick_county');
  eq(H.gapState(H.marketFrom({ ok: false, status: 0 }, '48999', { authed: false }), SNAPS, RIVER).kind, 'signed_out', 'signed out');
}

section('5. srcState / srcInfo');
{
  const layers = JSON.parse(read('config/layers.json')).layers.filter((l) => l.group === 'market');
  const M = (inds) => H.marketFrom(answer(inds), '48999', { authed: true });
  const c = (market, extra) => Object.assign({ layers, market, snaps: SNAPS, area: RIVER, flStatus: 'ok' }, extra || {});
  eq(H.srcState('FRED', c(M([ind('FRED:DGS10', 'US'), ind('FRED:MORTGAGE30US', 'US')]))), 'live', 'FRED live');
  eq(H.srcState('FRED', c(M([ind('FRED:DGS10', 'US', { stale: true }), ind('FRED:MORTGAGE30US', 'US', { has_data: false, value: null })]))), 'stale', 'FRED stale');
  eq(H.srcState('FRED', c(M([ind('FRED:DGS10', 'US', { has_data: false, value: null })]))), 'none', 'FRED with has_data:false -> none');
  eq(H.srcState('REV', c(M([]))), 'snapshot', 'REV snapshot-only -> snapshot');
  eq(H.srcState('CEN', c(H.marketFrom({ ok: false, status: 0 }, '48999', { authed: false }))), 'off', 'signed out -> off');
  eq(H.srcState('CEN', c(null)), 'checking', 'not read yet -> checking');
  eq(H.srcState('FL', c(null, { flStatus: 'refused' })), 'live', 'FL refused is an answer: up');
  eq(H.srcState('FL', c(null, { flStatus: 'down' })), 'off', 'FL down');
  eq(H.srcState('FL', c(null, { flStatus: 'pending' })), 'checking', 'FL pending -> checking');
  eq(H.srcState('DEALCHECK', c(null)), 'off', 'DealCheck is never live');
  const fl = H.srcInfo('FL', c(null));
  eq(fl.open, 'system', 'the FL panel opens the System tile');
  const fred = H.srcInfo('FRED', c(M([ind('FRED:DGS10', 'US', { observation_date: '2026-12-03' })])));
  eq([fred.open, fred.newest, fred.keeper], ['market-info-catalog', 'as of Dec 3, 2026', H.KEEPER], 'the FRED panel: newest date, who keeps it, the Market catalog');
  ok(/nothing for you to connect/.test(H.KEEPER), 'the keeper sentence');
  ok(/DealCheck import is not built/.test(H.srcInfo('DEALCHECK', c(null)).words), 'DealCheck says it is not built');
  // the newest figure is the newest by date, not the first card in layer order (review C-5)
  const two = H.srcInfo('FRED', c(M([ind('FRED:DGS10', 'US', { observation_date: '2026-09-01', stale: true }),
    ind('FRED:MORTGAGE30US', 'US', { observation_date: '2026-12-03' })])));
  eq(two.newest, 'as of Dec 3, 2026', 'two FRED dates in reverse layer order: the panel names the newer one');
  const rev2 = H.srcInfo('FRED', c(M([ind('FRED:DGS10', 'US', { observation_date: '2026-12-03' }),
    ind('FRED:MORTGAGE30US', 'US', { observation_date: '2026-09-01' })])));
  eq(rev2.newest, 'as of Dec 3, 2026', '...and in layer order too');
  // a Census figure on the all-homes card is credited to Census, not the REV tile tag (review C-4)
  const acs = M([ind('ACS:total_vacancy', '48999', { value: 19.2, source: 'census_acs5', source_period: '2020-2024' })]);
  const va = layers.find((l) => l.id === 'vacancy-all');
  eq([va.source_tag, H.cardState(va, acs, SNAPS, RIVER).tag], ['REV', 'CEN'], 'an ACS figure on the REV-tagged vacancy card carries tag CEN');
  eq(H.srcState('CEN', c(acs)), 'live', 'it turns the CEN chip live');
  ok(H.srcState('REV', c(acs)) !== 'live', 'and never the REV chip (REV reads ' + H.srcState('REV', c(acs)) + ')');
  ok(/Census/.test(H.srcInfo('CEN', c(acs)).newest), 'the CEN panel names the Census survey as its newest figure');
  eq(H.cardState(layers.find((l) => l.id === 'cap-rate'), M([]), SNAPS, RIVER).tag, 'REV', 'a Reventure snapshot figure carries REV');
  ok(H.cardTags(c(acs)).indexOf('CEN') >= 0, 'cardTags names the CEN chip');
}

section('6. countyOptions');
{
  const opts = H.countyOptions(CENSUS, REV);
  eq(opts.map((o) => o.key), ['nofips', 'revonly', 'rivergate', 'stonebrook'], 'every Census county plus Reventure-only ones, sorted by name');
  const r = opts.find((o) => o.key === 'rivergate');
  eq([r.label, r.state, r.fips], ['Rivergate County', 'TX', '48999'], 'the Census name, the state from the place code, the place code');
  eq(opts.find((o) => o.key === 'revonly'), { key: 'revonly', label: 'Revonly Co.', state: 'OK', fips: null }, 'a Reventure-only county has no place code');
  eq(opts.find((o) => o.key === 'nofips').fips, null, 'a Census county without a code is listed with fips null');
  eq(H.countyOptions(null, null), [], 'no files -> no options');
  // the real committed files: every Census county is listed, with its code (not an intersection)
  const realC = JSON.parse(read('data/CENSUS_VACANCY_LATEST.json')), realR = JSON.parse(read('data/REVENTURE_LATEST.json'));
  const real = H.countyOptions(realC, realR);
  ok(Object.keys(realC.counties).every((k) => real.some((o) => o.key === k && /^\d{5}$/.test(o.fips))), 'every committed Census county is offered with its place code');
}

section('7. areaOk');
{
  eq(H.areaOk({ v: 1, state: 'TX', county: 'rivergate', fips: '48999' }), { v: 1, state: 'TX', county: 'rivergate', fips: '48999' }, 'a good value');
  eq(H.areaOk({ v: 1, state: 'TX', county: null, fips: '48999' }), { v: 1, state: 'TX', county: null, fips: null }, 'no county -> no code');
  eq(H.areaOk({ v: 2, county: 'x' }), null, 'an unknown version is dropped');
  eq(H.areaOk({ v: 1, county: '<script>', fips: '1' }), { v: 1, state: null, county: null, fips: null }, 'junk is cleaned');
  eq(H.areaOk('x'), null, 'not an object');
}

section('8. the files');
{
  ['app.js', 'shared/fl-home-market.js'].forEach((f) => {
    const s = read(f);
    ok(!/fredaccount/.test(s), f + ': no FRED key sign-up link');
    ok(!/key_signup/.test(s), f + ': no Census key sign-up link');
    ok(!/href="https:\/\/api\.foundationlayerhq\.com\/api\/dashboard\/scoped"/.test(s) && !/'https:\/\/api\.foundationlayerhq\.com\/api\/dashboard\/scoped'/.test(s), f + ': no raw API address as a link');
    ok(!/Tap to connect/.test(s), f + ': no "Tap to connect"');
  });
  const app = read('app.js');
  ok(!/FL_SNAPSHOTS_FRED/.test(app) && !/FRED_LATEST/.test(app), 'app.js: no FRED snapshot gate and no FRED_LATEST fetch (TD-136)');
}

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
