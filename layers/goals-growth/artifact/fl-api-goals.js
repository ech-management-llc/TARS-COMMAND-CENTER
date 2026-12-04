/* ════════════════════════════════════════════════════════════════
   fl-api-goals.js — the Goals & Growth screen's API seam and its pure helpers (W2-02).

   Meant to live at shared/fl-api-goals.js (the workstream brief names that path). It sits beside
   the tile for now because every shared/*.js file must also be in the service worker's precache
   list (tests/w113_sw.test.js) and sw.js belongs to the integration step: moving it is one
   `git mv` plus one sw.js line, and nothing in this file depends on where it lives.

   API (all STATUS-CARRYING through flApi.callX — {ok, status, data}, never throws; no token
   handling here, the shared helper owns that):
     flGoals.list()            GET    /api/goals
     flGoals.progress()        GET    /api/goals/progress
     flGoals.create(goal)      POST   /api/goals
     flGoals.update(id, patch) PATCH  /api/goals/{id}
     flGoals.del(id)           DELETE /api/goals/{id}

   Pure helpers (no DOM; run by tests/w2_02_goals_learn.test.js): esc, the metric vocabulary in
   plain words, value formatting, status words and tones, the form -> payload builder, plain
   error words, and the HTML builders for the summary cards and one goal row. Every value that
   reaches the page goes through esc(), which escapes all five characters.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var METRICS = [
    { v: 'doors', label: 'Number of doors (units)' },
    { v: 'noi', label: 'Net operating income this year ($)' },
    { v: 'revenue', label: 'Revenue this year ($)' },
    { v: 'per_door', label: 'Monthly cash flow per door ($)' },
    { v: 'ltv', label: 'Loan-to-value, as a percent (lower is better)' },
    { v: 'custom', label: 'Something else (you mark it met)' },
    { v: '', label: 'No number, just a goal' }
  ];
  var STATUS_WORDS = {
    GREEN: 'On track', YELLOW: 'Under way', RED: 'Behind', UNKNOWN: 'Not measurable yet',
    HIDDEN: 'Hidden'
  };
  var TONES = { GREEN: 'rg', YELLOW: 'ry', RED: 'rr' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) {
    if (v == null) return null;
    var s = String(v).replace(/[$,\s%]/g, '');
    if (s === '' || !/^-?\d*\.?\d+$/.test(s)) return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function money(v) {
    var n = Math.round(v);
    return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US');
  }
  function metricLabel(m) {
    for (var i = 0; i < METRICS.length; i++) if (METRICS[i].v === (m || '')) return METRICS[i].label;
    return 'Unknown measure';
  }
  // A goal's figure in plain words. null/undefined -> an em dash (never a made-up zero).
  function fmtValue(metric, v) {
    if (!isNum(v)) return '—';
    if (metric === 'doors') return Math.round(v) + (Math.round(v) === 1 ? ' door' : ' doors');
    if (metric === 'ltv') return (v * 100).toFixed(1).replace(/\.0$/, '') + '%';
    if (metric === 'per_door') return money(v) + ' per door a month';
    if (metric === 'noi' || metric === 'revenue') return money(v) + ' this year';
    return String(v);
  }
  // the target as the person typed it means: ltv 50 = 50%, ltv 0.5 = 50% (the server's rule)
  function fmtTarget(metric, v) {
    if (!isNum(v)) return '—';
    if (metric === 'ltv') return fmtValue('ltv', v > 1 ? v / 100 : v);
    if (metric === 'noi' || metric === 'revenue') return money(v);
    if (metric === 'per_door') return money(v) + ' per door a month';
    return fmtValue(metric, v);
  }
  function statusWords(s) { return STATUS_WORDS[s] || 'Not measurable yet'; }
  function tone(s) { return TONES[s] || ''; }
  function niceDate(ds) {
    if (!ds || !/^\d{4}-\d{2}-\d{2}/.test(String(ds))) return '';
    var d = new Date(String(ds).slice(0, 10) + 'T00:00:00');
    return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // form fields -> {ok, payload} or {ok:false, error}. Blank number/date/company = null (cleared),
  // never 0. `metric` '' = a narrative goal. Unknown metrics are refused here AND by the server.
  function buildPayload(f) {
    f = f || {};
    var title = String(f.title == null ? '' : f.title).trim();
    if (!title) return { ok: false, error: 'Give the goal a name.' };
    if (title.length > 200) return { ok: false, error: 'Keep the name under 200 characters.' };
    var metric = String(f.metric == null ? '' : f.metric);
    var known = METRICS.some(function (m) { return m.v === metric; });
    if (!known) return { ok: false, error: 'Pick what the goal measures from the list.' };
    var rawTarget = String(f.target == null ? '' : f.target).trim();
    var target = rawTarget === '' ? null : num(rawTarget);
    if (rawTarget !== '' && target === null) return { ok: false, error: 'The target must be a number.' };
    var date = String(f.target_date == null ? '' : f.target_date).trim();
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'Use a date like 2027-06-30.' };
    var code = String(f.entity_code == null ? '' : f.entity_code).trim();
    var notes = String(f.notes == null ? '' : f.notes).trim();
    return { ok: true, payload: {
      title: title, metric: metric || null, target_value: metric ? target : null,
      target_date: date || null, entity_code: code || null, notes: notes || null
    } };
  }

  // EDIT sends only what the person changed (fix round 1, C-1/S-1). Resending the whole form let a
  // company missing from the "For" list (retired, access removed, or the list failed to load) go
  // out as entity_code null and quietly move the goal to the whole portfolio. `row` = the goal as
  // read from /api/goals, `payload` = buildPayload(...).payload. {} means nothing changed.
  function editPatch(row, payload) {
    row = row || {}; payload = payload || {};
    var was = {
      title: row.title == null ? '' : String(row.title),
      metric: row.metric || null,
      target_value: row.metric ? num(row.target_value) : null,
      target_date: row.target_date ? String(row.target_date).slice(0, 10) : null,
      entity_code: row.entity_code || null,
      notes: row.notes == null || String(row.notes).trim() === '' ? null : String(row.notes).trim()
    };
    var out = {};
    Object.keys(was).forEach(function (k) {
      if (k in payload && payload[k] !== was[k]) out[k] = payload[k];
    });
    return out;
  }

  // the "For" options: the whole portfolio, then every listed active company. A goal's own company
  // that is not in the list is kept as a selected option labelled "(no longer listed)", so opening
  // Edit never shows a different company from the one the goal is on.
  function entityOptionsHtml(ents, keepCode) {
    var html = '<option value="">Whole portfolio (all my companies)</option>', seen = false;
    (Array.isArray(ents) ? ents : []).forEach(function (e) {
      if (!e || !e.code || e.active === false) return;
      if (e.code === keepCode) seen = true;
      html += '<option value="' + esc(e.code) + '"' + (e.code === keepCode ? ' selected' : '') + '>' + esc(e.name || e.code) + '</option>';
    });
    if (keepCode && !seen) {
      html += '<option value="' + esc(keepCode) + '" selected>' + esc(keepCode) + ' (no longer listed)</option>';
    }
    return html;
  }

  // a failed {ok:false,status,data} answer in plain words for the owner
  function detailText(data) {
    var d = data && data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d)) return d.map(function (x) { return x && x.msg ? String(x.msg) : ''; }).filter(Boolean).join('; ');
    return '';
  }
  function errorWords(r, signedInCheck) {
    var status = r ? r.status : 0, det = detailText(r && r.data);
    if (status === 0) {
      return signedInCheck === false ? 'You are signed out. Sign in to see and set your goals.'
        : "Couldn't reach Foundation Layer. Check your connection and try again.";
    }
    if (status === 401) return 'Your session has expired. Sign in again.';
    if (status === 403) return det ? 'Not allowed: ' + det + '.' : "You don't have permission to do that.";
    if (status === 404) return det && det !== 'goal not found' ? 'Not found: ' + det + '.' : 'That goal is no longer there.';
    if (status === 409) return det ? 'That conflicts with something already saved: ' + det + '.' : 'That conflicts with something already saved.';
    if (status === 422) return 'Some of that was not accepted' + (det ? ': ' + det : '') + '.';
    if (status === 503) {
      return r && r.data && r.data.error === 'database_update_needed'
        ? 'This needs a database update that has not been applied yet.'
        : 'Foundation Layer is unavailable right now. Try again in a minute.';
    }
    return 'Something went wrong (code ' + status + ').' + (r && r.data && r.data.request_id ? ' Reference: ' + r.data.request_id : '');
  }

  // ── HTML builders (every value escaped) ──
  function summaryCard(label, item, kind) {
    item = item || {};
    var st = item.status, cls = '', val = '—', sub = '';
    if (st === 'HIDDEN') { sub = 'Hidden: needs financial clearance'; }
    else if (kind === 'next_deal') {
      if (st === 'GREEN' || st === 'YELLOW' || st === 'RED') {
        cls = tone(st);
        // a red capital rule does not clear by saving cash: never a "~N mo" headline then (C-3)
        var ruleRed = Array.isArray(item.rules_red) && item.rules_red.length > 0;
        val = item.ready ? 'Ready' : (isNum(item.months_to_ready) && !ruleRed ? '~' + item.months_to_ready + ' mo' : 'Not yet');
        sub = item.reason || '';
      } else { sub = item.reason || 'Not known yet'; }
    } else if (st === 'MEASURED' && isNum(item.value)) {
      val = money(item.value) + (kind === 'monthly_cash_flow' ? '/mo' : '');
      cls = item.value < 0 ? 'rr' : 'rg';
      sub = kind === 'monthly_cash_flow' ? 'this year so far' : 'value minus loans';
    } else { sub = item.reason || 'Not known yet'; }
    var open = kind === 'next_deal' ? ' data-open="deal-finder" role="button" tabindex="0" style="cursor:pointer" title="Open Deal Finder"' : '';
    return '<div class="rule ' + cls + '"' + open + '><div class="rn">' + esc(label) + '</div><div class="rv">' + esc(val) +
      '</div><div class="rt">' + esc(sub) + (kind === 'next_deal' ? ' ↗' : '') + '</div></div>';
  }
  function summaryHtml(summary) {
    summary = summary || {};
    return summaryCard('EQUITY', summary.equity, 'equity') +
      summaryCard('CASH FLOW', summary.monthly_cash_flow, 'monthly_cash_flow') +
      summaryCard('NEXT DEAL', summary.next_deal, 'next_deal');
  }
  // one goal row. `row` = the goal from /api/goals, `p` = its progress item (may be undefined),
  // `names` = {code: company name}
  function goalHtml(row, p, names) {
    names = names || {};
    p = p || null;
    var id = esc(row.id), metric = row.metric || '';
    var where = row.entity_code ? (names[row.entity_code] || row.entity_code) : 'Whole portfolio';
    var status = p ? p.status : 'UNKNOWN';
    var color = status === 'GREEN' ? 'var(--green)' : status === 'YELLOW' ? 'var(--yellow)' : status === 'RED' ? 'var(--red)' : 'var(--mut)';
    var pct = p && isNum(p.pct) ? Math.max(0, Math.min(p.pct, 1)) : null;
    var line;
    if (!p) line = 'Progress could not be read just now.';
    else if (p.hidden) line = 'Progress hidden: ' + (p.reason || 'needs financial clearance.');
    else if (!metric || metric === 'custom') line = p.reason || 'Mark it met when you reach it.';
    else line = fmtValue(metric, p.current) + ' of ' + fmtTarget(metric, row.target_value) + (p.reason ? ' · ' + p.reason : '');
    var closed = row.status === 'met' || row.status === 'abandoned';
    var badge = closed ? (row.status === 'met' ? 'Met' : 'Abandoned') : statusWords(status);
    var btns = closed
      ? '<button class="btn" type="button" data-act="reopen" data-id="' + id + '">Reopen</button>'
      : '<button class="btn" type="button" data-act="edit" data-id="' + id + '">Edit</button>' +
        '<button class="btn" type="button" data-act="met" data-id="' + id + '">Mark met</button>' +
        '<button class="btn" type="button" data-act="abandon" data-id="' + id + '">Abandon</button>';
    btns += '<button class="btn" type="button" data-act="delete" data-id="' + id + '">Delete</button>';
    return '<div class="goal" data-goal="' + id + '" style="margin-bottom:14px">' +
      '<div style="display:flex;justify-content:space-between;gap:8px;font-size:12.5px;margin-bottom:4px">' +
        '<span><b>' + esc(row.title) + '</b> <span class="small muted">· ' + esc(where) + ' · ' + esc(metricLabel(metric)) +
        (row.target_date ? ' · by ' + esc(niceDate(row.target_date)) : '') + '</span></span>' +
        '<span style="color:' + color + ';white-space:nowrap">' + esc(badge) + '</span></div>' +
      (pct !== null && !closed ? '<div style="background:var(--surf2);border-radius:6px;height:9px"><div style="background:' + color + ';width:' + Math.round(pct * 100) + '%;height:9px;border-radius:6px"></div></div>' : '') +
      '<div class="small muted" style="margin-top:4px">' + esc(line) + '</div>' +
      '<div class="filt" style="margin-top:6px">' + btns + '</div></div>';
  }

  function api() { return root.flApi; }
  function callX(method, path, body) {
    var a = api();
    if (!a || !a.callX) return Promise.resolve({ ok: false, status: 0, data: null });
    return a.callX(method, path, body);
  }

  var flGoals = {
    list: function () { return callX('GET', '/api/goals'); },
    progress: function () { return callX('GET', '/api/goals/progress'); },
    create: function (g) { return callX('POST', '/api/goals', g); },
    update: function (id, patch) { return callX('PATCH', '/api/goals/' + encodeURIComponent(id), patch); },
    del: function (id) { return callX('DELETE', '/api/goals/' + encodeURIComponent(id)); },
    METRICS: METRICS, esc: esc, num: num, money: money, metricLabel: metricLabel, fmtValue: fmtValue,
    fmtTarget: fmtTarget, statusWords: statusWords, tone: tone, niceDate: niceDate,
    buildPayload: buildPayload, editPatch: editPatch, entityOptionsHtml: entityOptionsHtml,
    errorWords: errorWords, summaryHtml: summaryHtml, goalHtml: goalHtml
  };
  if (!root.flGoals) root.flGoals = flGoals;
  if (typeof module !== 'undefined' && module.exports) module.exports = flGoals;
})(typeof window !== 'undefined' ? window : globalThis);
