/* ════════════════════════════════════════════════════════════════
   fl-api-financials.js — the Financial Dashboard client (W2-18).

   Load AFTER shared/fl-api.js. Every call goes through flApi.callX (the one token + refresh seam)
   and resolves to { ok, status, data } — never throws — so the screen can tell "not allowed" (403),
   "not there" (404), "no account yet" (409), "the server refused this value" (422, data.detail says
   why), "needs a database update" (503) and "no answer / signed out" (0) apart.

     flFinancials.dashboard(codes)          GET   /api/dashboard/scoped[?entity_codes=A,B]
     flFinancials.transactions(opts)        GET   /transactions/list?limit=&offset=&entity_code=
     flFinancials.correct(id, patch)        PATCH /transactions/{id}   {category_code?, is_intercompany?, entity_code?}
     flFinancials.settings()                GET   /api/capital-rules/settings   (account owner only)
     flFinancials.saveSettings(values)      PUT   /api/capital-rules/settings   (all eight numbers)

   Plus the screen's pure rules, here so they are tested without a browser
   (tests/w2_18_financials.test.js): the report rows and their honest empty states, the 12-week
   trend, the per-company LTV / per-door cells, the threshold form (LTV typed as a percent, stored as
   a fraction), the transaction correction body (only what changed), and the report downloads
   (CSV and a plain PDF built here, no library).

   ★ NO EMAIL. The old "Email this report" button is gone: nothing here sends anything to anyone.
     The owner downloads the report and attaches it wherever they like.
   ════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.flFinancials) return;

  // The seeded categories (API src/db/seed.sql). The server checks every code on PATCH (422 for an
  // unknown one), so this list only labels and offers; it never decides what is valid.
  var CATEGORIES = [
    { code: 'RENT_INCOME', name: 'Rent income', type: 'INCOME' },
    { code: 'CONSTRUCTION_REVENUE', name: 'Construction revenue', type: 'INCOME' },
    { code: 'EQUIPMENT_LEASE_INCOME', name: 'Equipment lease income', type: 'INCOME' },
    { code: 'MGMT_FEE_INCOME', name: 'Management fee income', type: 'INCOME' },
    { code: 'OTHER_INCOME', name: 'Other income', type: 'INCOME' },
    { code: 'OPEX_REPAIRS', name: 'Repairs and maintenance', type: 'EXPENSE' },
    { code: 'OPEX_UTILITIES', name: 'Utilities', type: 'EXPENSE' },
    { code: 'OPEX_INSURANCE', name: 'Insurance premiums', type: 'EXPENSE' },
    { code: 'OPEX_PROPTAX', name: 'Property taxes', type: 'EXPENSE' },
    { code: 'OPEX_PROFESSIONAL', name: 'Professional fees (legal, accounting)', type: 'EXPENSE' },
    { code: 'OPEX_VENDOR', name: 'Vendor services', type: 'EXPENSE' },
    { code: 'OPEX_OFFICE', name: 'Office and admin', type: 'EXPENSE' },
    { code: 'OPEX_VEHICLE', name: 'Vehicle and fuel', type: 'EXPENSE' },
    { code: 'OPEX_MARKETING', name: 'Marketing and listings', type: 'EXPENSE' },
    { code: 'CAPEX_BUILDING', name: 'Building improvements (capitalized)', type: 'EXPENSE' },
    { code: 'CAPEX_EQUIPMENT', name: 'Equipment purchase (capitalized)', type: 'EXPENSE' },
    { code: 'PAYROLL_WAGES', name: 'Payroll: wages and salaries', type: 'EXPENSE' },
    { code: 'PAYROLL_TAXES', name: 'Payroll taxes', type: 'EXPENSE' },
    { code: 'PAYROLL_BENEFITS', name: 'Employee benefits', type: 'EXPENSE' },
    { code: 'DEBT_PRINCIPAL', name: 'Mortgage principal', type: 'EXPENSE' },
    { code: 'DEBT_INTEREST', name: 'Mortgage interest', type: 'EXPENSE' },
    { code: 'TRANSFER', name: 'Internal transfer or distribution', type: 'TRANSFER' },
  ];
  var CAT_BY_CODE = {};
  CATEGORIES.forEach(function (c) { CAT_BY_CODE[c.code] = c; });

  // The eight thresholds (API reports.CAPITAL_RULE_FIELDS), in the server's order, with how the
  // form shows each one. `pct`: stored as a fraction (0.65), typed as a percent (65).
  var THRESHOLDS = [
    { key: 'ltv_covenant_max', label: 'LTV ceiling (red above)', kind: 'pct', min: 0, max: 100, minOpen: true },
    { key: 'ltv_target_max', label: 'LTV target (green at or below)', kind: 'pct', min: 0, max: 100, minOpen: true },
    { key: 'dscr_floor', label: 'DSCR floor (red below)', kind: 'x', min: 0, max: 10, minOpen: true },
    { key: 'dscr_green_min', label: 'DSCR green line', kind: 'x', min: 0, max: 10, minOpen: true },
    { key: 'liquidity_reserve', label: 'Cash reserve to keep', kind: 'money', min: 0, max: 1e12 },
    { key: 'per_door_floor', label: 'Per-door floor (per door per month)', kind: 'money', min: 0, max: 1e6 },
    { key: 'per_door_target_low', label: 'Per-door target, low', kind: 'money', min: 0, max: 1e6 },
    { key: 'per_door_target_high', label: 'Per-door target, high', kind: 'money', min: 0, max: 1e6 },
  ];
  var ORDER_RULES = [
    ['ltv_target_max', 'ltv_covenant_max', 'The LTV target cannot be above the LTV ceiling.'],
    ['dscr_floor', 'dscr_green_min', 'The DSCR floor cannot be above the DSCR green line.'],
    ['per_door_floor', 'per_door_target_low', 'The per-door floor cannot be above the low target.'],
    ['per_door_target_low', 'per_door_target_high', 'The low per-door target cannot be above the high one.'],
  ];

  function api() { return window.flApi && window.flApi.callX ? window.flApi : null; }
  function x(method, path, body) {
    var a = api();
    if (!a) return Promise.resolve({ ok: false, status: 0, data: null });
    try {
      return Promise.resolve(a.callX(method, path, body)).then(function (r) {
        return r || { ok: false, status: 0, data: null };
      }, function () { return { ok: false, status: 0, data: null }; });
    } catch (e) {
      return Promise.resolve({ ok: false, status: 0, data: null });
    }
  }

  // ── the client ─────────────────────────────────────────────────────────────────────────────
  // `codes`: null/undefined = everything the caller can see (no parameter). An EMPTY list is never
  // sent (the server answers 422 for `?entity_codes=`): the screen shows "none selected" instead.
  function dashboard(codes) {
    var path = '/api/dashboard/scoped';
    if (Array.isArray(codes)) {
      var clean = codes.filter(function (c) { return typeof c === 'string' && c.trim(); });
      if (!clean.length) return Promise.resolve({ ok: false, status: 0, data: null, empty_selection: true });
      path += '?entity_codes=' + clean.map(encodeURIComponent).join(',');
    }
    return x('GET', path);
  }
  function transactions(opts) {
    opts = opts || {};
    var q = ['limit=' + (opts.limit || 200), 'offset=' + (opts.offset || 0)];
    if (opts.entity_code) q.push('entity_code=' + encodeURIComponent(opts.entity_code));
    return x('GET', '/transactions/list?' + q.join('&'));
  }
  function correct(id, patch) { return x('PATCH', '/transactions/' + encodeURIComponent(id), patch); }
  function settings() { return x('GET', '/api/capital-rules/settings'); }
  function saveSettings(values) { return x('PUT', '/api/capital-rules/settings', values); }

  // ── formatting ─────────────────────────────────────────────────────────────────────────────
  function num(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  function money(v) {
    var n = num(v);
    if (n === null) return '—';
    var s = '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return n < 0 ? '-' + s : s;
  }
  function categoryName(code) {
    if (!code || code === 'UNCATEGORIZED') return 'Uncategorized';
    var c = CAT_BY_CODE[code];
    return c ? c.name : String(code);
  }

  // ── reports ────────────────────────────────────────────────────────────────────────────────
  var REPORTS = {
    pnl: { name: 'Profit and loss', span: 'ytd' },
    cash_flow: { name: 'Cash flow', span: 'ytd' },
    balance_sheet: { name: 'Balance sheet', span: 'asof' },
  };
  var PNL_TOTALS = ['Total Revenue', 'Net Operating Income'];
  // Not in net operating income (API reports._aggregate), so they are shown under it, not above it.
  var BELOW_NOI = /^(DEBT|CAPEX)_/;

  // One report, ready for the screen and the downloads:
  //   {key, name, heading, rows:[{label, amount, amountText, status, note, section, total}],
  //    empty, emptyText, available}
  // `available` false = the API build did not send this report at all (nothing is invented).
  function report(payload, key) {
    var meta = REPORTS[key];
    var out = { key: key, name: meta ? meta.name : String(key), heading: '', rows: [], empty: true,
      emptyText: '', available: false };
    if (!meta) { out.emptyText = 'Unknown report.'; return out; }
    var week = payload && typeof payload.week_of === 'string' ? payload.week_of : '';
    out.heading = meta.name + (meta.span === 'ytd'
      ? ' — year to date' + (week ? ', through the week of ' + week : '')
      : (week ? ' — as of ' + week : ''));
    var rs = payload && payload.report_summaries;
    var sec = rs && rs[key];
    if (!sec || !Array.isArray(sec.rows)) {
      out.emptyText = 'This report is not sent by the Foundation Layer yet.';
      return out;
    }
    out.available = true;
    var rows = sec.rows.filter(function (r) { return r && typeof r === 'object'; });
    if (key === 'pnl') {
      var below = function (r) { return BELOW_NOI.test(String(r.label || '')); };
      rows = rows.filter(function (r) { return !below(r); }).concat(rows.filter(below));
      out.rows = rows.map(function (r) {
        var total = PNL_TOTALS.indexOf(r.label) >= 0;
        return { label: total ? (r.label === 'Total Revenue' ? 'Total revenue' : 'Net operating income') : categoryName(r.label) + (below(r) ? ' (not part of net operating income)' : ''),
          amount: num(r.amount), amountText: money(r.amount), status: null, note: null, section: null, total: total };
      });
      out.empty = !out.rows.some(function (r) { return !r.total; });
      out.emptyText = 'No categorized income or expenses this year yet. Rows appear once bank transactions are linked and categorized.';
    } else if (key === 'cash_flow') {
      out.rows = rows.map(function (r, i) {
        return { label: String(r.label || ''), amount: num(r.amount), amountText: money(r.amount), status: null,
          note: null, section: null, total: i === rows.length - 1 };
      });
      out.empty = !out.rows.length || out.rows.every(function (r) { return r.amount === null || r.amount === 0; });
      out.emptyText = 'No money in or out has been recorded this year yet, so there is no cash flow to show.';
    } else {
      out.rows = rows.map(function (r) {
        var st = r.status === 'KNOWN' || r.status === 'PARTIAL' ? r.status : 'UNKNOWN';
        var amt = st === 'UNKNOWN' ? null : num(r.amount);
        var txt = amt === null ? 'not known yet' : money(amt) + (st === 'PARTIAL' ? ' (partial)' : '');
        var note = typeof r.note === 'string' && r.note ? r.note : null;
        if (r.as_of && amt !== null) note = (note ? note + ' ' : '') + 'Figures as of ' + r.as_of + '.';
        return { label: String(r.label || ''), amount: amt, amountText: txt, status: st, note: note,
          section: typeof r.section === 'string' ? r.section : null,
          total: /^total|^equity/i.test(String(r.label || '')) };
      });
      out.empty = !out.rows.length || out.rows.every(function (r) { return r.status === 'UNKNOWN'; });
      out.emptyText = 'Nothing on the balance sheet can be measured yet: link a bank account and enter property values and loan balances in Portfolio Facts.';
    }
    return out;
  }

  // The 12-week trend: {available, empty, rows:[{week_of, revenue, noi}], max}
  function trend(payload) {
    var t = payload && payload.trend_12_weeks;
    if (!Array.isArray(t)) return { available: false, empty: true, rows: [], max: 0 };
    var rows = t.filter(function (r) { return r && typeof r.week_of === 'string'; }).map(function (r) {
      return { week_of: r.week_of, revenue: num(r.revenue), noi: num(r.noi) };
    });
    var max = 0;
    rows.forEach(function (r) {
      [r.revenue, r.noi].forEach(function (v) { if (v !== null && Math.abs(v) > max) max = Math.abs(v); });
    });
    return { available: true, empty: !rows.length, rows: rows, max: max };
  }

  // A per-company rule cell (entities[].ltv / entities[].per_door). Reads STATUS, never a bare value.
  function ruleCell(rule, kind) {
    if (!rule || typeof rule !== 'object') return { text: '—', cls: '', unknown: true, title: 'Not sent by this API build' };
    var st = rule.status;
    if (st !== 'GREEN' && st !== 'YELLOW' && st !== 'RED') {
      return { text: '— needs facts', cls: '', unknown: true,
        title: kind === 'ltv' ? 'Needs both the property value and the loan balance in Portfolio Facts'
          : 'Needs a door count in Portfolio Facts and income for the year' };
    }
    var v = num(rule.value);
    var text = v === null ? '—' : (kind === 'ltv' ? (Math.round(v * 1000) / 10) + '%' : money(v) + '/door/mo');
    var cls = st === 'GREEN' ? 'rg' : st === 'YELLOW' ? 'ry' : 'rr';
    var thr = num(rule.threshold);
    var title = thr === null ? '' : (kind === 'ltv' ? 'Ceiling ' + Math.round(thr * 1000) / 10 + '%' : 'Floor ' + money(thr));
    return { text: text, cls: cls, unknown: false, title: title };
  }

  // Plain words for where the thresholds came from (payload.capital_rule_settings).
  function settingsSourceText(s) {
    if (!s || typeof s !== 'object') return 'This API build does not say which thresholds it used.';
    if (s.source === 'tenant') {
      var when = s.updated_at ? ' (saved ' + String(s.updated_at).slice(0, 10) + ')' : '';
      return 'Using your account\'s own thresholds' + when + '.' + (s.coverage_note ? ' ' + s.coverage_note : '');
    }
    return (typeof s.detail === 'string' && s.detail) ? s.detail : 'Using the standard thresholds.';
  }

  // ── threshold form ─────────────────────────────────────────────────────────────────────────
  function trimNum(n) { return String(Math.round(n * 10000) / 10000); }
  // server values -> the strings the form shows
  function settingsToForm(values) {
    var out = {};
    THRESHOLDS.forEach(function (t) {
      var v = num(values && values[t.key]);
      out[t.key] = v === null ? '' : (t.kind === 'pct' ? trimNum(v * 100) : trimNum(v));
    });
    return out;
  }
  // the form -> {ok, values} or {ok:false, error}. Mirrors the server's check so the owner hears the
  // problem before a round trip; the server re-checks everything (422) and is the authority.
  function formToSettings(form) {
    form = form || {};
    var values = {};
    for (var i = 0; i < THRESHOLDS.length; i++) {
      var t = THRESHOLDS[i];
      var raw = String(form[t.key] === undefined || form[t.key] === null ? '' : form[t.key]).trim().replace(/[$,%x×\s]/gi, '');
      if (raw === '') return { ok: false, error: t.label + ': enter a number.' };
      var n = Number(raw);
      if (!isFinite(n)) return { ok: false, error: t.label + ': enter a number.' };
      if (n < t.min || (t.minOpen && n === t.min) || n > t.max) {
        return { ok: false, error: t.label + ': must be ' + (t.minOpen ? 'more than ' : 'at least ') + t.min + ' and at most ' + t.max + (t.kind === 'pct' ? '%' : '') + '.' };
      }
      values[t.key] = t.kind === 'pct' ? Math.round(n * 100) / 10000 : n;   // 65 -> 0.65 (to 0.01%)
    }
    for (var j = 0; j < ORDER_RULES.length; j++) {
      var o = ORDER_RULES[j];
      if (values[o[0]] > values[o[1]]) return { ok: false, error: o[2] };
    }
    return { ok: true, values: values };
  }

  // ── transactions ───────────────────────────────────────────────────────────────────────────
  function isUncategorized(t) { return !!t && (!t.category_code || t.is_categorized === false); }
  // Plaid's sign: a positive amount is money OUT, negative is money IN (the API's P&L flips income).
  function txAmountText(t) {
    var n = num(t && t.amount);
    if (n === null) return '—';
    return (n < 0 ? 'in ' : 'out ') + money(Math.abs(n));
  }
  function txLabel(t) {
    var s = (t && (t.merchant_name || t.description)) || '';
    return String(s).trim() || 'No description';
  }
  // form {category_code: '' | code, is_intercompany: bool, entity_code: code} -> only the changed
  // fields, or null when nothing changed. '' = take the category off (back to the uncategorized lane).
  function correctionPatch(t, form) {
    t = t || {}; form = form || {};
    var patch = {}, any = false;
    if ('category_code' in form) {
      var want = form.category_code ? String(form.category_code) : null;
      var have = t.category_code || null;
      if (want !== have) { patch.category_code = want; any = true; }
    }
    if ('is_intercompany' in form) {
      var ic = !!form.is_intercompany;
      if (ic !== !!t.is_intercompany) { patch.is_intercompany = ic; any = true; }
    }
    if (form.entity_code && form.entity_code !== t.entity_code) { patch.entity_code = String(form.entity_code); any = true; }
    return any ? patch : null;
  }
  function filterTransactions(rows, f) {
    f = f || {};
    var q = String(f.q || '').trim().toLowerCase();
    var codes = Array.isArray(f.codes) ? f.codes : null;
    return (rows || []).filter(function (t) {
      if (!t || typeof t !== 'object') return false;
      if (f.uncategorized && !isUncategorized(t)) return false;
      if (codes && codes.indexOf(t.entity_code) < 0) return false;
      if (q) {
        var hay = [t.description, t.merchant_name, t.entity_code, categoryName(t.category_code)].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  // ── downloads ──────────────────────────────────────────────────────────────────────────────
  function csvCell(v, numeric) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    // a text cell a spreadsheet would run as a formula is prefixed with ' (numbers are left alone)
    if (!numeric && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  // meta: {scope, generated} (plain words). Amounts are plain numbers (no $) so a spreadsheet can add them.
  function reportCsv(rep, meta) {
    meta = meta || {};
    var lines = [];
    lines.push([csvCell(rep.heading)].join(','));
    if (meta.scope) lines.push(csvCell('Companies: ' + meta.scope));
    if (meta.generated) lines.push(csvCell('Generated: ' + meta.generated));
    lines.push('');
    var bs = rep.key === 'balance_sheet';
    lines.push(bs ? 'Section,Line,Amount,Status,Note' : 'Line,Amount');
    if (rep.available && rep.empty && !bs) lines.push(csvCell(rep.emptyText) + ',');
    rep.rows.forEach(function (r) {
      var amt = r.amount === null ? '' : csvCell(r.amount, true);
      lines.push(bs ? [csvCell(r.section || ''), csvCell(r.label), amt, csvCell(r.status), csvCell(r.note || '')].join(',')
        : [csvCell(r.label), amt].join(','));
    });
    if (!rep.available) lines.push(csvCell(rep.emptyText));
    return lines.join('\r\n') + '\r\n';
  }

  // PDF text is plain ASCII here (the 14 standard fonts need no embedding); anything else is
  // spelled out or replaced, never dropped silently.
  function pdfText(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/[—–]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
      .replace(/×/g, 'x').replace(/…/g, '...').replace(/ /g, ' ')
      .replace(/[^\x20-\x7e]/g, '?')
      .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  }
  function wrap(s, width) {
    var words = String(s).split(/\s+/), out = [], cur = '';
    words.forEach(function (w) {
      if (!w) return;
      if ((cur + ' ' + w).trim().length > width && cur) { out.push(cur); cur = w; } else cur = (cur ? cur + ' ' : '') + w;
    });
    if (cur) out.push(cur);
    return out.length ? out : [''];
  }
  function pad(s, n) { s = String(s); while (s.length < n) s += ' '; return s; }
  // Lines of the report as a monospaced page body.
  function reportLines(rep, meta) {
    meta = meta || {};
    var L = [];
    L.push({ t: rep.heading, b: true });
    if (meta.scope) L.push({ t: 'Companies: ' + meta.scope });
    if (meta.generated) L.push({ t: 'Generated: ' + meta.generated });
    L.push({ t: '' });
    if (!rep.available || (rep.empty && rep.key !== 'balance_sheet')) {
      wrap(rep.emptyText, 86).forEach(function (w) { L.push({ t: w }); });
    }
    if (rep.available && rep.empty && rep.key === 'balance_sheet') {
      wrap(rep.emptyText, 86).forEach(function (w) { L.push({ t: w }); });
      L.push({ t: '' });
    }
    if (rep.available && (rep.key === 'balance_sheet' || !rep.empty)) {
      rep.rows.forEach(function (r) {
        L.push({ t: pad(r.label.slice(0, 56), 58) + r.amountText, b: !!r.total });
        if (r.note) wrap(r.note, 82).forEach(function (w) { L.push({ t: '    ' + w }); });
      });
    }
    L.push({ t: '' });
    L.push({ t: 'From the Foundation Layer. Figures are what the server reported; nothing is estimated.' });
    return L;
  }
  function reportPdf(rep, meta) {
    var lines = reportLines(rep, meta);
    var PER = 50, pages = [];
    for (var i = 0; i < lines.length; i += PER) pages.push(lines.slice(i, i + PER));
    if (!pages.length) pages.push([{ t: '' }]);
    var objs = [];          // index 0 -> object 1
    objs.push('<< /Type /Catalog /Pages 2 0 R >>');
    objs.push(null);        // the page tree, filled once the page objects are numbered
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>');
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >>');
    var kids = [];
    pages.forEach(function (pg, n) {
      var y = 750, body = 'BT\n';
      pg.forEach(function (ln) {
        body += '/' + (ln.b ? 'F2' : 'F1') + ' 9 Tf 1 0 0 1 40 ' + y + ' Tm (' + pdfText(ln.t) + ') Tj\n';
        y -= 14;
      });
      body += '/F1 8 Tf 1 0 0 1 40 30 Tm (' + pdfText('Page ' + (n + 1) + ' of ' + pages.length) + ') Tj\nET';
      objs.push('<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream');
      var contentNo = objs.length;
      objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + contentNo + ' 0 R >>');
      kids.push(objs.length + ' 0 R');
    });
    objs[1] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + kids.length + ' >>';
    var out = '%PDF-1.4\n', offsets = [];
    objs.forEach(function (o, k) { offsets.push(out.length); out += (k + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
    var xref = out.length;
    out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
    offsets.forEach(function (off) { out += ('0000000000' + off).slice(-10) + ' 00000 n \n'; });
    out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    return out;
  }
  function fileName(rep, ext, day) {
    var d = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? day : 'report';
    return 'foundation-layer-' + rep.key.replace(/_/g, '-') + '-' + d + '.' + ext;
  }

  // Plain words for a refused call (r = {ok, status, data}).
  function problemText(r, doing) {
    var what = doing || 'do that';
    if (!r) return 'Could not ' + what + ' — no answer from the server. Try again.';
    var detail = r.data && typeof r.data.detail === 'string' ? r.data.detail : '';
    if (r.status === 0) return 'Could not ' + what + ' — you may be signed out or offline. Sign in and try again.';
    if (r.status === 401) return 'Your session expired. Sign in again, then retry.';
    if (r.status === 403) return 'Not allowed to ' + what + (detail ? ': ' + detail : '.');
    if (r.status === 404) return 'Could not ' + what + ': ' + (detail || 'it was not found') + '. Reload and try again.';
    if (r.status === 409) return detail || ('Could not ' + what + ' for this account.');
    if (r.status === 422) return 'Not saved: ' + (detail || 'the server refused one of the values.');
    if (r.status === 503) {
      // src/errors.py sends 503 for two different things: a missing migration and a database outage
      var code = r.data && typeof r.data.error === 'string' ? r.data.error : '';
      if (code === 'database_update_needed') return 'This needs a database update that has not been applied yet. Nothing was changed.';
      if (code === 'database_unavailable') return 'Could not ' + what + ' — the database is not answering right now. Nothing was changed. Try again shortly.';
      // a route's own 503 (HTTPException) carries no code: its detail is the server's sentence, shown as sent
      if (detail) return detail + (/nothing was changed/i.test(detail) ? '' : ' Nothing was changed.');
      return 'Could not ' + what + ' just now (error 503). Nothing was changed. Try again shortly.';
    }
    return 'Could not ' + what + ' just now (error ' + r.status + '). Try again later.';
  }

  window.flFinancials = {
    dashboard: dashboard, transactions: transactions, correct: correct,
    settings: settings, saveSettings: saveSettings,
    CATEGORIES: CATEGORIES, THRESHOLDS: THRESHOLDS, REPORTS: REPORTS,
    num: num, money: money, categoryName: categoryName,
    report: report, trend: trend, ruleCell: ruleCell, settingsSourceText: settingsSourceText,
    settingsToForm: settingsToForm, formToSettings: formToSettings,
    isUncategorized: isUncategorized, txAmountText: txAmountText, txLabel: txLabel,
    correctionPatch: correctionPatch, filterTransactions: filterTransactions,
    csvCell: csvCell, reportCsv: reportCsv, reportLines: reportLines, reportPdf: reportPdf,
    fileName: fileName, problemText: problemText,
  };
})();
