/* shared/fl-api-deals.js — the deal funnel's status-carrying API seam (W2-06). Load AFTER shared/fl-api.js.

   shared/fl-api.js defines window.flDeals with the older calls (create / get / list / update) that answer the parsed
   JSON or null. Those stay exactly as they are (the Deal Analyzer still uses them). This file adds, on the SAME object,
   the calls a screen needs to tell the person what really happened. They all go through flApi.callX, the one authed
   fetch path (token, refresh, one retry on a 401), resolve to { ok, status, data } and never throw. status 0 means
   no session, or no answer.

     createX(deal)          POST  /api/deals
     getX(id)               GET   /api/deals/{id}
     listX(stage)           GET   /api/deals[?stage=]
     updateX(id, patch)     PATCH /api/deals/{id}
     underwrite(id)         GET   /api/deals/{id}/underwrite      the server's verdict: the record
     promote(id)            POST  /api/deals/{id}/promote         a deal marked won becomes a property, once
     events(id, limit)      GET   /api/deals/{id}/events?limit=N  the deal's history, newest first
     liquidity()            GET   /api/dashboard/scoped, read down to the cash figure (util.readLiquidity)

   message(res, verb) turns a refused answer into plain words. verb is one of 'list', 'load', 'create', 'save',
   'drop', 'won', 'pass', 'reopen', 'promote', 'underwrite', 'events'. It reads the status first; the server's own
   sentence is shown only where it is written for people (a 409 or a 422 string).

   flDeals.util holds the plain helpers (no network) the screens and the node tests share: the stage and verdict
   words, the words for a history entry, the reader for the server verdict, and the reader for the cash figure.
   Nothing here decides who may do what: the server does. ids always go through encodeURIComponent. */
(function () {
  'use strict';
  var D = window.flDeals || (window.flDeals = {});
  if (D.createX) return;

  var NO_ANSWER = { ok: false, status: 0, data: null };
  var PATH = '/api/deals';

  function x(method, path, body, opts) {
    var api = window.flApi;
    if (!api || typeof api.callX !== 'function') return Promise.resolve(NO_ANSWER);
    try {
      return Promise.resolve(opts ? api.callX(method, path, body, opts) : api.callX(method, path, body)).then(function (r) {
        return r || NO_ANSWER;
      }, function () { return NO_ANSWER; });
    } catch (e) {
      return Promise.resolve(NO_ANSWER);
    }
  }
  function one(id) { return PATH + '/' + encodeURIComponent(String(id == null ? '' : id)); }
  function signedIn() { return !!(window.flApi && window.flApi.authed && window.flApi.authed()); }

  /* ── plain words ───────────────────────────────────────────────── */

  // The funnel's stages (deals.stage, the server's closed list) in its own order, with the words a person reads.
  var STAGES = [
    ['finder', 'Found'], ['analyzer', 'Analyzing'], ['decider', 'Deciding'],
    ['won', 'Buying'], ['dead', 'Dropped']
  ];
  var STAGE_WORDS = {}; STAGES.forEach(function (s) { STAGE_WORDS[s[0]] = s[1]; });
  var OPEN_STAGES = ['finder', 'analyzer', 'decider'];

  // deals.verdict: good | marginal | skip
  var VERDICT_WORDS = { good: 'Looks good', marginal: 'Borderline', skip: 'Fails a rule' };

  function humanize(code) {
    var s = String(code == null ? '' : code).replace(/_/g, ' ').trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
  }
  function stageLabel(code) { return STAGE_WORDS[code] || humanize(code) || 'No stage'; }
  function verdictLabel(code) { return VERDICT_WORDS[code] || (code ? humanize(code) : ''); }

  // The changed-field names the server's 'updated' history entry carries (deals.py _EVENT_FIELDS).
  var FIELD_WORDS = {
    address: 'address', entity_code: 'company', source: 'source', verdict: 'verdict',
    buy_box: 'buy box', analysis: 'numbers', decision: 'decision notes'
  };

  // One history entry ({event, from_stage, to_stage, note, created_at}) in plain words.
  function eventWords(e) {
    if (!e) return '';
    var ev = e.event;
    if (ev === 'created') return 'Added' + (e.to_stage ? ' at ' + stageLabel(e.to_stage) : '');
    if (ev === 'stage_change') {
      return 'Moved from ' + stageLabel(e.from_stage) + ' to ' + stageLabel(e.to_stage);
    }
    if (ev === 'updated') {
      var names = String(e.note || '').replace(/^changed:\s*/i, '').split(',')
        .map(function (s) { return s.trim(); }).filter(Boolean)
        .map(function (s) { return FIELD_WORDS[s] || humanize(s).toLowerCase(); });
      return names.length ? 'Changed the ' + names.join(', ') : 'Changed';
    }
    if (ev === 'decided') {
      return /promoted to property/i.test(String(e.note || '')) ? 'Added to your properties' : 'Decision recorded';
    }
    return humanize(ev) || 'Change';
  }

  /* ── the server verdict (GET /api/deals/{id}/underwrite) ───────── */

  var GATES = [
    ['ltv', 'Loan to value'], ['dscr', 'Rent covers the loan (DSCR)'],
    ['cap_rate', 'Cap rate vs your buy box'], ['price', 'Price vs your buy box']
  ];
  var STATUS_WORDS = {
    GREEN: 'Within the rule', YELLOW: 'Caution', RED: 'Breaks the rule', UNKNOWN: 'Not enough numbers yet'
  };
  var STATUS_CLASS = { GREEN: 'green', YELLOW: 'yellow', RED: 'red', UNKNOWN: 'gray' };

  function finite(v) { return typeof v === 'number' && isFinite(v); }
  function money(n) {
    if (!finite(n)) return '—';
    return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US');
  }
  function pct(f, digits) { return finite(f) ? (f * 100).toFixed(digits == null ? 1 : digits) + '%' : '—'; }
  function mult(n) { return finite(n) ? n.toFixed(2) + '×' : '—'; }

  function fmtGate(key, v) {
    if (key === 'ltv') return pct(v, 0);
    if (key === 'dscr') return mult(v);
    if (key === 'cap_rate') return pct(v, 1);
    if (key === 'price') return money(v);
    return finite(v) ? String(v) : '—';
  }

  // Why a gate reads UNKNOWN, from the inputs the server says it found (inputs.* null = not found).
  function unknownWhy(key, inputs) {
    var i = inputs || {};
    var none = function (k) { return i[k] === null || i[k] === undefined; };
    if (key === 'ltv') {
      if (none('loan_amount')) return 'Needs the loan amount saved on the deal.';
      return 'Needs a market value or a purchase price saved on the deal.';
    }
    if (key === 'dscr') {
      if (none('noi')) return 'Needs the rent, vacancy and operating costs saved on the deal.';
      return 'Needs the monthly debt payment saved on the deal.';
    }
    // The buy-box lines come from the DEAL's own buy box (saved with it), not from the buy box set in the Deal Finder
    // today: a screen that can put the person's buy box on the deal offers that beside this line.
    if (key === 'cap_rate') {
      if (none('min_cap')) return 'This deal has no minimum cap rate in its buy box.';
      return 'Needs the price, rent, vacancy and operating costs saved on the deal.';
    }
    if (key === 'price') {
      if (none('max_price')) return 'This deal has no top price in its buy box.';
      return 'Needs a purchase price saved on the deal.';
    }
    return 'Not enough numbers saved yet.';
  }

  // The underwrite answer -> what the record panel shows. Pure; every string is plain text (escape before HTML).
  function readRecord(data) {
    if (!data || typeof data !== 'object' || !data.gates) return null;
    var inputs = data.inputs || {};
    var gates = GATES.map(function (g) {
      var raw = data.gates[g[0]] || {};
      var status = STATUS_WORDS[raw.status] ? raw.status : 'UNKNOWN';
      var known = status !== 'UNKNOWN' && finite(raw.value);
      return {
        key: g[0], label: g[1], status: status, statusWords: STATUS_WORDS[status],
        cls: STATUS_CLASS[status], value: known ? raw.value : null,
        valueText: known ? fmtGate(g[0], raw.value) : '—',
        thresholdText: finite(raw.threshold) ? fmtGate(g[0], raw.threshold) : '',
        why: status === 'UNKNOWN' ? unknownWhy(g[0], inputs) : '',
        basis: raw.basis || null
      };
    });
    var verdict = VERDICT_WORDS[data.verdict] ? data.verdict : null;
    return {
      verdict: verdict, verdictWords: verdict ? VERDICT_WORDS[verdict] : 'No verdict',
      gates: gates, bands: data.bands || null, stage: data.stage || null,
      ltvBasis: inputs.ltv_basis || null
    };
  }

  // A plain sentence for the bands the server used, beside the preview's own lines (they can differ by design).
  function bandsWords(bands, preview) {
    if (!bands) return '';
    var p = preview || {};
    var out = [];
    if (finite(bands.ltv_target) && finite(bands.ltv_covenant)) {
      out.push('loan to value counts as within the rule up to ' + pct(bands.ltv_target, 0) +
        ' and breaks it above ' + pct(bands.ltv_covenant, 0));
    }
    if (finite(bands.dscr_deal_target) && finite(bands.dscr_floor)) {
      out.push('DSCR is within the rule from ' + mult(bands.dscr_deal_target) + ' and breaks it below ' +
        mult(bands.dscr_floor));
    }
    var s = out.length ? 'The saved verdict uses the server\'s deal lines: ' + out.join('; ') + '.' : '';
    if (finite(p.dscrRedBelow) && finite(bands.dscr_floor) && p.dscrRedBelow !== bands.dscr_floor) {
      s += ' The preview above is stricter on DSCR: it marks a deal red below ' + mult(p.dscrRedBelow) + '.';
    }
    return s.trim();
  }

  /* ── the cash figure (GET /api/dashboard/scoped) ───────────────── */

  var THRESHOLD_KEYS = ['ltv_target_max', 'ltv_covenant_max', 'per_door_floor', 'per_door_target_low',
    'per_door_target_high', 'liquidity_reserve'];

  // -> { state, value, floor, thresholds, settingsSource, coverageNote, notYetUsedBy }
  //    state: 'known' (a measured cash figure) | 'unknown' (no bank balances connected) | 'refused' (403: not cleared
  //    for company finances) | 'signed-out' | 'db' (a database update is missing) | 'error'
  function readLiquidity(res, isSignedIn) {
    var out = { state: 'error', value: null, floor: null, thresholds: {}, settingsSource: null,
      coverageNote: null, notYetUsedBy: [] };
    var st = res ? res.status : 0;
    if (!res || !res.ok) {
      if (st === 403) out.state = 'refused';
      else if (st === 401 || (st === 0 && !isSignedIn)) out.state = 'signed-out';
      else if (st === 503 && res && res.data && res.data.error === 'database_update_needed') out.state = 'db';
      return out;
    }
    var d = res.data || {};
    var liq = (d.capital_rules && d.capital_rules.liquidity) || null;
    var set = d.capital_rule_settings || null;
    if (set && set.values && typeof set.values === 'object') {
      THRESHOLD_KEYS.forEach(function (k) { if (finite(set.values[k])) out.thresholds[k] = set.values[k]; });
      out.settingsSource = set.source || null;
      out.coverageNote = typeof set.coverage_note === 'string' ? set.coverage_note : null;
      out.notYetUsedBy = Array.isArray(set.not_yet_used_by) ? set.not_yet_used_by.slice() : [];
    }
    if (liq && finite(liq.threshold)) out.floor = liq.threshold;
    else if (finite(out.thresholds.liquidity_reserve)) out.floor = out.thresholds.liquidity_reserve;
    if (out.floor !== null && !finite(out.thresholds.liquidity_reserve)) out.thresholds.liquidity_reserve = out.floor;
    if (liq && liq.status && liq.status !== 'UNKNOWN' && finite(liq.value)) {
      out.state = 'known'; out.value = liq.value;
    } else {
      out.state = 'unknown';
    }
    return out;
  }

  /* ── refusals in plain words ───────────────────────────────────── */

  function detailText(data) {
    if (!data) return '';
    var d = data.detail;
    if (typeof d === 'string') return d;
    return '';
  }
  function detailField(data) {
    var d = data && data.detail;
    if (Array.isArray(d) && d.length && d[0] && Array.isArray(d[0].loc)) {
      var last = d[0].loc[d[0].loc.length - 1];
      return FIELD_WORDS[last] || humanize(last).toLowerCase();
    }
    return '';
  }
  function sentence(s) {
    s = String(s || '').trim();
    if (!s) return s;
    s = s.charAt(0).toUpperCase() + s.slice(1);
    return /[.!?]$/.test(s) ? s : s + '.';
  }

  var FORBIDDEN = {
    list: "You don't have access to these deals.",
    load: "You don't have access to this deal.",
    create: "You can see this company's records but not add to them. Ask the account owner for edit access.",
    save: 'Only the person who added this deal can change it.',
    promote: 'Only the person who added this deal can add it to your properties.'
  };

  function message(res, verb) {
    var st = res ? res.status : 0;
    var data = res ? res.data : null;
    var detail = detailText(data);
    if (st === 0) {
      return signedIn() ? "Couldn't reach the server. Check your connection and try again."
                        : 'You are signed out. Sign in, then try again.';
    }
    if (st === 401) return 'Your session ended. Sign in again, then try once more.';
    if (st === 403) {
      // a company change refused by the server's both-sides move rule (the person did add the deal)
      if (/moving a record out of an entity requires edit access/i.test(detail)) {
        return "You need edit access on the deal's current company to move the deal out of it. Ask the account owner for it.";
      }
      if (/moving a record to an entity requires edit access/i.test(detail)) {
        return 'You need edit access on that company to move the deal there. Ask the account owner for it.';
      }
      if (verb === 'promote' && /edit access/i.test(detail)) {
        return "You can see this company but not add properties to it. Ask the account owner for edit access.";
      }
      return FORBIDDEN[verb] || FORBIDDEN.save;
    }
    if (st === 404) {
      if (verb === 'create') return "That company isn't in your account. Pick another, or none.";
      if (verb === 'promote' && /entity/i.test(detail)) {
        return "The deal's company isn't in your account any more. Pick another company for the deal first.";
      }
      return "That deal isn't in your account. It may have been removed, or it was never shared with you.";
    }
    if (st === 409) {
      if (verb === 'promote' && /already promoted/i.test(detail)) {
        return 'This deal has already been added to your properties.';
      }
      if (verb === 'promote' && /only a won deal/i.test(detail)) {
        return "Mark the deal as bought first (We're buying it), then add it to your properties.";
      }
      return sentence(detail) || 'That clashes with what is saved now. Reload, then try again.';
    }
    if (st === 422) {
      if (verb === 'promote' && /no address/i.test(detail)) {
        return 'The deal has no address. Add the address, save, then try again.';
      }
      if (detail) return sentence(detail);
      var f = detailField(data);
      return f ? 'The ' + f + " wasn't accepted. Check it and try again."
               : "Some of what you entered wasn't accepted. Check it and try again.";
    }
    if (st === 429) return 'Too many tries in a row. Wait a minute, then try again.';
    if (st === 503 && data && data.error === 'database_update_needed') {
      return 'This needs a database update that has not been applied yet. Nothing was saved.';
    }
    if (st === 503) return 'The server is not ready right now. Nothing was saved. Try again shortly.';
    var ref = data && typeof data.request_id === 'string' && data.request_id ? ' (Reference: ' + data.request_id + ')' : '';
    return 'Something went wrong on the server. Nothing was changed. Try again in a moment.' + ref;
  }

  /* ── the calls ─────────────────────────────────────────────────── */

  D.createX = function (deal) { return x('POST', PATH, deal || {}); };
  D.getX = function (id) { return x('GET', one(id)); };
  D.listX = function (stage) { return x('GET', PATH + (stage ? '?stage=' + encodeURIComponent(stage) : '')); };
  D.updateX = function (id, patch, opts) { return x('PATCH', one(id), patch || {}, opts); };   // opts.keepalive: the page is closing
  D.underwrite = function (id) { return x('GET', one(id) + '/underwrite'); };
  D.promote = function (id) { return x('POST', one(id) + '/promote'); };
  D.events = function (id, limit) {
    var n = Number(limit);
    var q = (isFinite(n) && n >= 1) ? '?limit=' + Math.min(500, Math.floor(n)) : '';
    return x('GET', one(id) + '/events' + q);
  };
  D.liquidity = function () {
    return x('GET', '/api/dashboard/scoped').then(function (r) { return readLiquidity(r, signedIn()); });
  };
  D.message = message;
  D.util = {
    STAGES: STAGES, OPEN_STAGES: OPEN_STAGES, VERDICT_WORDS: VERDICT_WORDS, GATES: GATES,
    stageLabel: stageLabel, verdictLabel: verdictLabel, eventWords: eventWords,
    readRecord: readRecord, bandsWords: bandsWords, readLiquidity: readLiquidity,
    money: money, pct: pct, mult: mult, humanize: humanize
  };
})();
