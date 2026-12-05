/* ════════════════════════════════════════════════════════════════
   fl-home-market.js — the home board's Market lasso (W3-10): pure helpers and words.

   Kept out of app.js so the market logic can be tested in plain node and so the shell file stays
   small. Load it AFTER shared/fl-api-market.js (window.flMarket, W2-04): every date, staleness and
   "as of" sentence comes from there. Nothing here fetches anything and nothing here makes up a
   figure: a card shows the market API's own value (GET /api/market/indicators), or — only when the
   API answered and said it has no figure for that series — the committed snapshot's value with its
   date, labelled as a snapshot.

     MARKET_SERIES                        home tile id -> API series id (a layer's own data.series wins)
     seriesFor(layer)                     -> series id | null
     marketFrom(r, geo, ctx)              one indicators answer -> {geo, status, byId, asOf}
     cardState(layer, market, snaps, area)-> {kind, value, unit, asOf, stale, source, suspect, words}
     gapState(market, snaps, area)        the census-rev-gap card (same shape, plus label)
     srcState(tag, ctx) / srcInfo(tag, ctx) the source chips on a lasso header
     countyOptions(census, reventure)     -> [{key, label, state, fips|null}] for the county picker
     areaOk(v)                            a saved market_area value, cleaned (null when unusable)

   kind: 'api' | 'snapshot' | 'none' | 'not_set_up' | 'no_access' | 'signed_out' | 'down' |
         'pick_county' | 'checking'
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var M = (root && root.flMarket) || null;
  if (!M && typeof require === 'function') {
    try { M = require('./fl-api-market.js'); } catch (e) { M = null; }
  }

  var MARKET_SERIES = {
    'treasury-10y': 'FRED:DGS10',
    'mortgage-30y': 'FRED:MORTGAGE30US',
    'cap-rate': 'REV:cap_rate',
    'vacancy-all': 'ACS:total_vacancy',
    'rental-vacancy': 'ACS:rental_vacancy'
  };
  var NATIONAL = { 'FRED:DGS10': 1, 'FRED:MORTGAGE30US': 1 };
  var GAP_ID = 'census-rev-gap';
  // Which committed snapshot figure stands in for a series the API has no figure for yet.
  var SNAPSHOT_OF = {
    'cap-rate': { file: 'reventure', field: 'cap_rate', cadence: 'manual', name: 'Reventure snapshot', tag: 'REV' },
    'vacancy-all': { file: 'reventure', field: 'vacancy_rate', cadence: 'manual', name: 'Reventure snapshot', tag: 'REV' },
    'rental-vacancy': { file: 'census', field: 'rental_vacancy_rate_pct', cadence: 'acs', name: 'Census snapshot', tag: 'CEN' }
  };
  var SOURCE_NAME = { fred: 'FRED', census_acs5: 'Census', manual: 'Entered by hand' };
  // The source chip a drawn API figure belongs to, by where the figure actually came from (not the
  // tile's registry tag): a Census figure on the all-homes card is credited to Census, not REV.
  function apiTag(ind) {
    var src = String(ind.source || '');
    if (src === 'fred') return 'FRED';
    if (/^census/.test(src)) return 'CEN';
    if (src === 'manual' || ind.source_type === 'manual') return 'REV';
    return null;
  }
  // State FIPS (the first two digits of a county code) -> postal code, for the states the
  // snapshots can name. Unknown prefixes fall back to the Reventure file's own state, else ''.
  var STATE_FIPS = { '48': 'TX', '22': 'LA', '40': 'OK', '05': 'AR', '35': 'NM', '28': 'MS' };

  var WORDS = {
    none: 'No figure yet — the host keeps this series; its first figure hasn’t arrived',
    no_fips: 'No place code for this county — local figures can’t be asked for yet',
    no_snapshot_area: 'No market snapshot for your area yet — the host keeps this series; its first figure hasn’t arrived',
    not_set_up: 'Market figures are not set up yet — this needs a database update that hasn’t been applied',
    not_deployed: 'Market figures are not set up yet on this server',
    no_access: 'Your account isn’t set up to see market figures — ask the owner of this account',
    signed_out: 'Sign in to see market figures',
    down: 'Couldn’t reach the market figures just now',
    pick_county: 'Pick your county to see local figures',
    checking: 'Checking…',
    not_loaded: 'Market figures aren’t loaded on this page'
  };
  var KEEPER = 'The host keeps this feed up to date — there is nothing for you to connect.';

  // flMarket may load after this file in a page that lists them the other way round: look again.
  function sync() { if (!M && root && root.flMarket) M = root.flMarket; return M; }
  function own(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function num(v) { return M ? M.num(v) : (typeof v === 'number' && isFinite(v) ? v : null); }
  function counties(file) { var c = file && file.counties; return c && typeof c === 'object' ? c : {}; }

  function seriesFor(layer) {
    if (!layer) return null;
    var s = layer.data && layer.data.series;
    if (typeof s === 'string' && /^[A-Z]+:[A-Za-z0-9_]+$/.test(s)) return s;
    return own(MARKET_SERIES, layer.id) ? MARKET_SERIES[layer.id] : null;
  }
  function isGap(layer) {
    return !!layer && (layer.id === GAP_ID || !!(layer.data && layer.data.source === 'vacancy_gap'));
  }

  // One GET /api/market/indicators answer -> what the board keeps (STATE.market). ctx.authed: is a
  // token held. Every refusal is classified by flMarket.seriesState, the W2-04 screens' own rule.
  function marketFrom(r, geo, ctx) {
    sync();
    ctx = ctx || {};
    var out = { geo: geo || 'US', status: 'down', byId: {}, asOf: null, why: '' };
    if (r && r.ok && r.data && typeof r.data === 'object') {
      if (r.data.provisioned === false) { out.status = 'not_set_up'; return out; }
      out.status = 'ok';
      out.asOf = typeof r.data.as_of === 'string' ? r.data.as_of : null;
      var want = String(out.geo).toUpperCase();
      (Array.isArray(r.data.indicators) ? r.data.indicators : []).forEach(function (ind) {
        if (!ind || typeof ind.series_id !== 'string') return;
        var g = String(ind.geo_key == null ? '' : ind.geo_key).toUpperCase();
        if (g !== 'US' && g !== want) return;                  // an answer about some other place
        out.byId[ind.series_id] = ind;
      });
      return out;
    }
    var kind = M ? M.seriesState(r, { authed: !!ctx.authed, expired: !!ctx.expired }).kind
      : (!r || !r.status ? (ctx.authed ? 'down' : 'signed_out') : r.status === 403 ? 'no_access' : 'down');
    out.status = (kind === 'signed_out' || kind === 'expired') ? 'signed_out'
      : kind === 'no_access' ? 'no_access'
      : kind === 'not_deployed' ? 'not_set_up'
      : kind === 'not_set_up' ? 'not_set_up' : 'down';
    out.why = kind;
    return out;
  }

  // The snapshot figure that stands in for one tile, for the county key; null when there is none.
  function snapshotFigure(layerId, snaps, countyKey) {
    sync();
    var spec = SNAPSHOT_OF[layerId];
    if (!spec || !countyKey) return null;
    var file = snaps && snaps[spec.file];
    var cs = counties(file);
    if (!own(cs, countyKey)) return null;
    var c = cs[countyKey] || {}, v, period;
    if (spec.file === 'census') {
      v = num(c[spec.field]);
      period = M ? M.acsPeriod(c.source_year != null ? c.source_year : file.data_year) : null;
    } else {
      var f = c[spec.field] || {};
      v = num(f.value);
      period = f.source_period == null ? null : String(f.source_period);
    }
    if (v === null) return null;
    var stale = M ? M.isStale(period, M.CADENCE[spec.cadence]) : true;
    var scraped = file && typeof file.scraped_at === 'string' ? file.scraped_at : '';
    var day = M ? M.fmtDate(scraped) : scraped.slice(0, 10);
    // compared by what the figure covers (its period), as flMarket.pointIsNewer does; the scrape day only when undated
    var t = M ? (period ? M.periodEnd(period) : null) : null;
    if (M && (t === null || t === undefined) && scraped) t = M.periodEnd(scraped.slice(0, 10));
    return { value: v, unit: '%', period: period, stale: stale, source: spec.name, tag: spec.tag,
             asOf: 'snapshot · ' + (day || 'date not recorded'), t: t === undefined ? null : t };
  }

  function apiFigure(ind) {
    var v = num(ind.value);
    if (v === null) return null;
    var manualOrAcs = ind.source_type === 'manual' || /^census/.test(String(ind.source || ''));
    var when = M ? M.asOfText(manualOrAcs ? { source_period: ind.source_period, observation_date: ind.observation_date }
                                          : { observation_date: ind.observation_date })
                 : String(ind.observation_date || ind.source_period || '');
    // a comparable time for "newest figure": the observation day, or the end of the covered period
    var t = null;
    if (M) {
      if (manualOrAcs && ind.source_period != null) t = M.periodEnd(ind.source_period);
      if ((t === null || t === undefined) && ind.observation_date) t = M.periodEnd(String(ind.observation_date).slice(0, 10));
    }
    return { tag: apiTag(ind), t: t === undefined ? null : t, value: v, unit: ind.unit === 'percent' || ind.unit == null ? '%' : '',
             asOf: when ? 'as of ' + when : 'date not recorded',
             stale: ind.stale === true, suspect: ind.check_status === 'suspect',
             source: SOURCE_NAME[ind.source] || String(ind.source || 'the market data service') };
  }

  function blank(kind, words, extra) {
    var o = { kind: kind, value: null, unit: '', asOf: '', stale: false, source: '', suspect: false, tag: null, t: null, words: words || WORDS[kind] || '' };
    if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
    return o;
  }
  function fromStatus(status) {
    if (status === 'signed_out') return blank('signed_out');
    if (status === 'no_access') return blank('no_access');
    if (status === 'not_set_up') return blank('not_set_up');
    if (status === 'down') return blank('down');
    return blank('checking');
  }

  // area: {county, fips} (the picked county) or null. market: STATE.market or null (not read yet).
  function cardState(layer, market, snaps, area) {
    sync();
    if (!M) return blank('down', WORDS.not_loaded);
    var sid = seriesFor(layer);
    if (!sid) return blank('none', 'No market series for this tile');
    var national = own(NATIONAL, sid);
    var countyKey = area && area.county ? area.county : null;
    if (!national && !countyKey) return blank('pick_county');
    var status = market ? market.status : 'pending';
    if (status !== 'ok') return fromStatus(status);
    var ind = market.byId && market.byId[sid];
    if (!national && !(area && area.fips)) {
      var snapNoFips = snapshotFigure(layer.id, snaps, countyKey);
      if (snapNoFips) return Object.assign(blank('snapshot', ''), snapNoFips, { kind: 'snapshot', words: '' });
      return blank('none', WORDS.no_fips);
    }
    if (ind && ind.has_data) {
      var f = apiFigure(ind);
      if (f) return Object.assign(blank('api', ''), f, { kind: 'api', words: '' });
    }
    // the API answered and has no figure for this series: the committed snapshot, labelled, if any
    var snap = snapshotFigure(layer.id, snaps, countyKey);
    if (snap) return Object.assign(blank('snapshot', ''), snap, { kind: 'snapshot', words: '' });
    var inSnapshots = !national && !!countyKey && (own(counties(snaps && snaps.census), countyKey) || own(counties(snaps && snaps.reventure), countyKey));
    return blank('none', (!national && countyKey && !inSnapshots) ? WORDS.no_snapshot_area : WORDS.none);
  }

  // The gap: total vacancy minus rental vacancy, in points, sign kept. From the API when it has
  // both Census figures for the same place (one survey); else from today's two snapshots.
  function gapState(market, snaps, area) {
    sync();
    if (!M) return blank('down', WORDS.not_loaded);
    var countyKey = area && area.county ? area.county : null;
    if (!countyKey) return blank('pick_county');
    var status = market ? market.status : 'pending';
    if (status !== 'ok') return fromStatus(status);
    var by = market.byId || {};
    var t = by['ACS:total_vacancy'], r = by['ACS:rental_vacancy'];
    if (area.fips && t && r && t.has_data && r.has_data && t.geo_key === r.geo_key &&
        num(t.value) !== null && num(r.value) !== null) {
      var ft = apiFigure(t);
      return Object.assign(blank('api', ''), {
        kind: 'api', value: num(t.value) - num(r.value), unit: 'pp', asOf: ft.asOf, tag: 'CEN', t: ft.t,
        stale: t.stale === true || r.stale === true,
        suspect: t.check_status === 'suspect' || r.check_status === 'suspect',
        source: 'Census', label: 'Census, same survey', words: '' });
    }
    var cs = counties(snaps && snaps.census), rc = counties(snaps && snaps.reventure);
    if (own(cs, countyKey) && own(rc, countyKey)) {
      var rental = num((cs[countyKey] || {}).rental_vacancy_rate_pct);
      var vr = (rc[countyKey] || {}).vacancy_rate || {};
      var total = num(vr.value);
      if (rental !== null && total !== null) {
        var revSnap = snapshotFigure('vacancy-all', snaps, countyKey);
        var cenSnap = snapshotFigure('rental-vacancy', snaps, countyKey);
        return Object.assign(blank('snapshot', ''), {
          kind: 'snapshot', value: total - rental, unit: 'pp',
          asOf: revSnap ? revSnap.asOf : 'snapshot', t: revSnap ? revSnap.t : null,
          stale: !!((revSnap && revSnap.stale) || (cenSnap && cenSnap.stale)),
          source: 'Reventure + Census snapshots', label: 'snapshot, two sources', words: '' });
      }
    }
    if (!area.fips) return blank('none', WORDS.no_fips);
    return blank('none', own(cs, countyKey) || own(rc, countyKey) ? WORDS.none : WORDS.no_snapshot_area);
  }

  // A drawn figure's number, in the house format: "4.4%", "+12.6pp".
  function valueText(st) {
    if (!sync() || !st || st.value === null || st.value === undefined) return '—';
    if (st.unit === 'pp') return M.fmtValue(st.value, 'pp', { signed: true, places: 1 });
    return M.fmtValue(st.value, st.unit || '', { places: 2 });
  }

  // ── source chips ────────────────────────────────────────────────────────────────────────────
  // ctx: { layers (the visible market layers), market, snaps, area, flStatus }
  // The chip a card counts toward: the source its drawn figure came from, else the tile's own tag.
  function stateTag(st, layer) { return (st && st.tag) || (layer && layer.source_tag) || null; }
  function layerState(l, ctx) {
    return isGap(l) ? gapState(ctx.market, ctx.snaps, ctx.area) : cardState(l, ctx.market, ctx.snaps, ctx.area);
  }
  function tagStates(tag, ctx) {
    var out = [];
    (ctx.layers || []).forEach(function (l) {
      if (!l || (!seriesFor(l) && !isGap(l))) return;
      var st = layerState(l, ctx);
      if (stateTag(st, l) === tag) out.push(st);
    });
    return out;
  }
  // Every chip tag the market cards stand for right now (a drawn figure's own source included).
  function cardTags(ctx) {
    ctx = ctx || {};
    var tags = [];
    (ctx.layers || []).forEach(function (l) {
      if (!l || (!seriesFor(l) && !isGap(l))) return;
      var t = stateTag(layerState(l, ctx), l);
      if (t && tags.indexOf(t) < 0) tags.push(t);
    });
    return tags;
  }
  // 'live' | 'stale' | 'snapshot' | 'none' | 'off' | 'checking'
  function srcState(tag, ctx) {
    ctx = ctx || {};
    if (tag === 'FL') {
      var fl = ctx.flStatus;
      return (fl === 'ok' || fl === 'refused') ? 'live' : fl === 'down' ? 'off' : 'checking';
    }
    if (tag === 'DEALCHECK') return 'off';
    var sts = tagStates(tag, ctx);
    if (!sts.length) return 'off';
    var kinds = sts.map(function (s) { return s.kind; });
    if (sts.some(function (s) { return s.kind === 'api' && !s.stale; })) return 'live';
    if (kinds.indexOf('api') >= 0) return 'stale';
    if (kinds.indexOf('snapshot') >= 0) return 'snapshot';
    if (kinds.indexOf('checking') >= 0) return 'checking';
    if (kinds.some(function (k) { return k === 'none' || k === 'pick_county'; })) return 'none';
    return 'off';
  }
  var SRC_NAME = {
    FL: 'Foundation Layer — your account’s own server',
    FRED: 'FRED (Federal Reserve Bank of St. Louis) — national rates',
    CEN: 'U.S. Census Bureau — American Community Survey',
    REV: 'Market report figures — cap rate and all-homes vacancy',
    DEALCHECK: 'DealCheck'
  };
  var SRC_STATE_WORDS = {
    live: 'Live — the newest figure is current',
    stale: 'Stale — the newest figure is older than this series usually is',
    snapshot: 'Snapshot — the market service has no figure yet, so a saved snapshot is shown with its date',
    none: 'No figure yet — the host keeps this series; its first figure hasn’t arrived',
    off: 'Not available for this sign-in right now',
    checking: 'Checking…'
  };
  function srcInfo(tag, ctx) {
    ctx = ctx || {};
    var state = srcState(tag, ctx);
    if (tag === 'FL') {
      return { tag: tag, name: SRC_NAME.FL, state: state,
        words: state === 'live' ? 'Your account’s server answered.' : state === 'off' ? 'Your account’s server didn’t answer just now.' : 'Checking…',
        newest: '', keeper: 'This is your account’s own server. The System tile shows whether every part behind your board is working.',
        open: 'system', openLabel: 'Open the System tile' };
    }
    if (tag === 'DEALCHECK') {
      return { tag: tag, name: SRC_NAME.DEALCHECK, state: 'off', words: 'Not connected — DealCheck import is not built.',
        newest: '', keeper: 'Nothing on this board reads DealCheck. Your properties and figures come from your own account.',
        open: 'market-info-catalog', openLabel: 'Open the Market catalog' };
    }
    // the newest drawn figure by what it covers (not the first card in layer order); an undated
    // figure is only named when no dated one exists
    var newest = '', newestT = null;
    tagStates(tag, ctx).forEach(function (s) {
      if (!(s.kind === 'api' || s.kind === 'snapshot') || !s.asOf) return;
      var t = typeof s.t === 'number' && isFinite(s.t) ? s.t : null;
      if (t !== null ? (newestT === null || t > newestT) : (!newest)) { newest = s.asOf; if (t !== null) newestT = t; }
    });
    var words = SRC_STATE_WORDS[state] || '';
    if (state === 'off') {
      var m = ctx.market ? ctx.market.status : '';
      words = m === 'signed_out' ? WORDS.signed_out : m === 'no_access' ? WORDS.no_access
        : m === 'not_set_up' ? WORDS.not_set_up : m === 'down' ? WORDS.down : SRC_STATE_WORDS.off;
    }
    return { tag: tag, name: SRC_NAME[tag] || tag, state: state, words: words,
      newest: newest, keeper: KEEPER, open: 'market-info-catalog', openLabel: 'Open the Market catalog' };
  }

  // ── the county picker ──────────────────────────────────────────────────────────────────────
  function shortLabel(label, key, cut) {
    var s = String(label == null || label === '' ? key : label);
    return s.split(cut)[0].trim() || String(key);
  }
  // Every Census-snapshot county (each carries a place code), plus any Reventure county, each once.
  function countyOptions(census, reventure) {
    var cs = counties(census), rc = counties(reventure), seen = {}, out = [];
    Object.keys(cs).forEach(function (k) {
      var c = cs[k] || {};
      var f = c.fips == null ? '' : String(c.fips).trim();
      var fips = /^\d{5}$/.test(f) ? f : null;
      var r = rc[k] || {};
      seen[k] = 1;
      out.push({ key: k, label: shortLabel(c.label || r.label, k, c.label ? ',' : '('),
                 state: (fips && STATE_FIPS[fips.slice(0, 2)]) || (typeof r.state === 'string' ? r.state : ''),
                 fips: fips });
    });
    Object.keys(rc).forEach(function (k) {
      if (seen[k]) return;
      var r = rc[k] || {};
      out.push({ key: k, label: shortLabel(r.label, k, '('), state: typeof r.state === 'string' ? r.state : '', fips: null });
    });
    return out.sort(function (a, b) { return a.label < b.label ? -1 : a.label > b.label ? 1 : 0; });
  }

  // A saved market_area (FLState key 'market_area'): {v:1, state, county, fips}; null when unusable.
  function areaOk(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || v.v !== 1) return null;
    var county = typeof v.county === 'string' && /^[a-z0-9_-]{1,60}$/.test(v.county) ? v.county : null;
    var fips = typeof v.fips === 'string' && /^\d{5}$/.test(v.fips) ? v.fips : null;
    var state = typeof v.state === 'string' && /^[A-Z]{2}$/.test(v.state) ? v.state : null;
    return { v: 1, state: state, county: county, fips: county ? fips : null };
  }

  var FLHomeMarket = {
    MARKET_SERIES: MARKET_SERIES, WORDS: WORDS, KEEPER: KEEPER, SRC_STATE_WORDS: SRC_STATE_WORDS,
    seriesFor: seriesFor, isGap: isGap, marketFrom: marketFrom, cardState: cardState, gapState: gapState,
    valueText: valueText, srcState: srcState, srcInfo: srcInfo, countyOptions: countyOptions, areaOk: areaOk,
    snapshotFigure: snapshotFigure, stateTag: stateTag, cardTags: cardTags
  };
  if (root && !root.FLHomeMarket) root.FLHomeMarket = FLHomeMarket;
  if (typeof module !== 'undefined' && module.exports) module.exports = FLHomeMarket;
})(typeof window !== 'undefined' ? window : globalThis);
