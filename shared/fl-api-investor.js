/* ════════════════════════════════════════════════════════════════
   fl-api-investor.js — the Investor Reporting client (W4-09).

   Load AFTER shared/fl-api.js. Every call goes through flApi.callX (the one token + refresh seam)
   and resolves to { ok, status, data } — never throws — so the screen can tell signed out (401),
   add-on not active or no clearance (403), not there (404), refused value (422), database update
   not applied (503) and no answer (0) apart.

   Every path is in ONE table (PATHS):
     flInvestor.statements({period, entity_code, investor_id})   GET  /api/investor-reporting/statements
     flInvestor.investors.list / create / update / del           /api/investor-reporting/investors
     flInvestor.stakes.list / create / update / del              /api/investor-reporting/stakes
     flInvestor.capitalEvents.list / create / update / del       /api/investor-reporting/capital-events
     flInvestor.packets.list()                                   GET  /api/investor-reporting/packets
   Packets (approved quarterly updates) are READ here only: a person approves one from Margo's draft
   in the approval inbox; there is no create, edit or delete for them on this screen.

   Plus the screen's pure rules, tested without a browser (tests/w4_09_investor.test.js): money words
   (null is never "$0"), the IRR words, the plain sentence for each refused call, the capital-event
   payload, the quarter list, and the Ask-Margo message.

   ★ NOTHING HERE SENDS OR MOVES MONEY. A capital event is a record of money that already moved, and
   an approved update is a record that is never sent to investors.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var BASE = '/api/investor-reporting';
  var PATHS = {
    statements: BASE + '/statements',
    investors: BASE + '/investors',
    stakes: BASE + '/stakes',
    capitalEvents: BASE + '/capital-events',
    packets: BASE + '/packets',
  };
  var KINDS = ['contribution', 'distribution', 'return_of_capital'];
  var KIND_WORDS = { contribution: 'Contribution', distribution: 'Distribution', return_of_capital: 'Return of capital' };
  var MAX_AMOUNT = 999999999999.99;
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  var PERIOD_RE = /^\d{4}-Q[1-4]$/;

  var ADDON = 'Investor Reporting is an add-on that is not active on this account.';
  var CLEARANCE = 'Your role does not include sensitive financials.';
  var NOT_SET_UP = 'Investor reporting is not set up on this account yet.';
  var NO_SERVER = 'Could not reach the server.';
  var SIGN_IN = 'Sign in to the Command Center to see investor reporting.';

  function api() { return root.flApi && root.flApi.callX ? root.flApi : null; }
  function x(method, path, body) {
    var a = api();
    if (!a) return Promise.resolve({ ok: false, status: 0, data: null });
    var p;
    try { p = a.callX(method, path, body); } catch (e) { return Promise.resolve({ ok: false, status: 0, data: null }); }
    return Promise.resolve(p).then(function (r) { return r || { ok: false, status: 0, data: null }; },
      function () { return { ok: false, status: 0, data: null }; });
  }
  function qs(params, keys) {
    var q = [];
    keys.forEach(function (k) {
      var v = params && params[k];
      if (v !== undefined && v !== null && v !== '') q.push(k + '=' + encodeURIComponent(v));
    });
    return q.length ? '?' + q.join('&') : '';
  }
  function crud(path, listKeys) {
    return {
      list: function (q) { return x('GET', path + qs(q, listKeys)); },
      create: function (body) { return x('POST', path, body); },
      update: function (id, patch) { return x('PATCH', path + '/' + encodeURIComponent(id), patch); },
      del: function (id) { return x('DELETE', path + '/' + encodeURIComponent(id)); },
    };
  }

  // ── the client ─────────────────────────────────────────────────────────────────────────────
  function statements(q) { return x('GET', PATHS.statements + qs(q, ['period', 'entity_code', 'investor_id'])); }
  var investors = crud(PATHS.investors, ['status']);
  var stakes = crud(PATHS.stakes, ['investor_id', 'entity_code']);
  var capitalEvents = crud(PATHS.capitalEvents, ['investor_id', 'entity_code', 'kind', 'from', 'to']);
  var packets = { list: function () { return x('GET', PATHS.packets); } };

  // ── pure rules ─────────────────────────────────────────────────────────────────────────────
  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // A dollar figure. null/undefined is NEVER $0: "hidden for your role" when the server withheld it
  // (hidden=true), otherwise "not known yet". A recorded 0 is $0.00.
  function money(v, hidden) {
    if (v === null || v === undefined || v === '') return hidden ? 'hidden for your role' : 'not known yet';
    var n = Number(v);
    if (!isFinite(n)) return 'not known yet';
    var s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n < 0 ? '-$' : '$') + s;
  }

  function pct(v) {
    if (v === null || v === undefined || v === '') return 'not set';
    var n = Number(v);
    return isFinite(n) ? (Math.round(n * 10000) / 10000) + '%' : 'not set';
  }

  // The IRR words for a stake row or an investor's totals.
  function irrText(row) {
    if (row && row.irr_status === 'measured' && row.irr !== null && row.irr !== undefined && isFinite(Number(row.irr))) {
      return (Math.round(Number(row.irr) * 1000) / 10).toFixed(1) + '% (estimate)';
    }
    var missing = row && Array.isArray(row.missing) && row.missing.length ? row.missing : ['the figures it needs are not recorded'];
    return 'Not known: ' + missing.join('; ');
  }

  function detailOf(res) {
    var d = res && res.data && res.data.detail;
    return typeof d === 'string' ? d : '';
  }

  // The plain sentence for a call that did not succeed. `what` names the thing ("the statement").
  function problemText(res, what) {
    var status = res ? res.status : 0;
    var detail = detailOf(res);
    what = what || 'this';
    if (status === 401) return SIGN_IN;
    if (status === 403) {
      if (/add-on/i.test(detail)) return ADDON;
      if (/financials_sensitive|sensitive financials/i.test(detail)) return CLEARANCE;
      if (/owner/i.test(detail)) return 'Only the account owner can change investor records.';
      return 'Your account cannot open ' + what + '. Ask the owner of this account to give you access.';
    }
    if (status === 503) return NOT_SET_UP;
    if (status === 404) return 'That record was not found on this account.';
    if (status === 409) return detail || 'That conflicts with a record already on file.';
    if (status === 422) return detail ? 'The server refused it: ' + detail : 'The server refused one of the values.';
    if (!status) return NO_SERVER;
    return 'Something went wrong loading ' + what + '. Try again in a moment.';
  }

  // Which screen a failed load shows: 'signin' | 'addon' | 'clearance' | 'notsetup' | 'error'.
  function stateOf(res) {
    var status = res ? res.status : 0;
    var detail = detailOf(res);
    if (status === 401) return 'signin';
    if (status === 403 && /add-on/i.test(detail)) return 'addon';
    if (status === 403 && /financials_sensitive|sensitive financials/i.test(detail)) return 'clearance';
    if (status === 503) return 'notsetup';
    return 'error';
  }

  function isoDay(d) {
    var dt = d instanceof Date ? d : new Date();
    var m = dt.getMonth() + 1, day = dt.getDate();
    return dt.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }
  function validIso(s) {
    var m = ISO_RE.exec(s);
    if (!m) return false;
    var dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return dt.getUTCFullYear() === +m[1] && dt.getUTCMonth() === +m[2] - 1 && dt.getUTCDate() === +m[3];
  }

  // The capital-event form -> the request body {investor_id, entity_code, kind, amount, event_date,
  // memo}, or {ok:false, error}. W4-08's field for the note is `memo`. A future date is refused (an
  // event is recorded after the money moved); so is a zero or negative amount.
  function eventPayload(form, today) {
    form = form || {};
    var investor = String(form.investor_id || '').trim();
    if (!UUID_RE.test(investor)) return { ok: false, error: 'Pick the investor.' };
    var code = String(form.entity_code || '').trim();
    if (!code) return { ok: false, error: 'Pick the company.' };
    var kind = String(form.kind || '').trim();
    if (KINDS.indexOf(kind) < 0) return { ok: false, error: 'Pick what kind of money moved: contribution, distribution or return of capital.' };
    var raw = String(form.amount === undefined || form.amount === null ? '' : form.amount).trim().replace(/[$,\s]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) return { ok: false, error: 'Enter the amount as a positive number of dollars (up to two decimals).' };
    var amount = Number(raw);
    if (!(amount > 0) || amount > MAX_AMOUNT) return { ok: false, error: 'Enter an amount above $0.' };
    var day = String(form.event_date || '').trim();
    if (!validIso(day)) return { ok: false, error: 'Enter the date the money moved (YYYY-MM-DD).' };
    if (day > isoDay(today)) return { ok: false, error: 'A capital event is recorded after the money moves, so the date cannot be in the future.' };
    var memo = String(form.memo === undefined || form.memo === null ? '' : form.memo).trim();
    if (memo.length > 1000) return { ok: false, error: 'Keep the note under 1,000 characters.' };
    return { ok: true, body: { investor_id: investor, entity_code: code, kind: kind, amount: amount, event_date: day, memo: memo || null } };
  }

  // 'YYYY-Qn' of the last completed quarter on `today`.
  function lastCompletedQuarter(today) {
    var dt = today instanceof Date ? today : new Date();
    var q = Math.floor(dt.getMonth() / 3) + 1;
    return q === 1 ? (dt.getFullYear() - 1) + '-Q4' : dt.getFullYear() + '-Q' + (q - 1);
  }
  // The last `n` completed quarters, newest first.
  function quarters(today, n) {
    var first = lastCompletedQuarter(today);
    var y = +first.slice(0, 4), q = +first.slice(-1), out = [];
    for (var i = 0; i < (n || 8); i++) {
      out.push(y + '-Q' + q);
      q -= 1; if (q === 0) { q = 4; y -= 1; }
    }
    return out;
  }
  function isPeriod(s) { return typeof s === 'string' && PERIOD_RE.test(s); }

  // The message the screen posts to the board so TARS hands the drafting to Margo.
  function askMargoMessage(period, company) {
    return { type: 'tcc:ask-tars', prompt: 'Ask Margo to draft the investor update for ' + period + ' (' + (company || 'all companies') + ').' };
  }

  // The quarterly statement on the screen as a document for Administration. names(code) gives a company's name.
  function statementDoc(st, names) {
    var F = root.flSaveDoc, c = F.cell, body = [], rows = (st && st.investors) || [], left = (st && st.left_out) || [];
    rows.forEach(function (inv) {
      var t = inv.totals || {};
      body.push('## ' + c(inv.name), F.table(['Figure', 'Amount'], [['Contributed', money(t.contributed)], ['Distributed', money(t.distributed)],
        ['Return of capital', money(t.return_of_capital)], ['Net cash in', money(t.net_cash_in)], ['IRR', irrText(t)]]), '');
      if (t.irr_basis) body.push(c(t.irr_basis), '');
      if ((inv.stakes || []).length) body.push(F.table(['Company', 'Stake', 'Unfunded commitment', 'Share of property income'], inv.stakes.map(function (s) {
        return [names(s.entity_code), pct(s.pct), money(s.unfunded_commitment), money(s.noi_share_period)];
      })), '', 'Share of property income is for the quarter, before loan payments.', '');
    });
    if (left.length) body.push('## Left out of this statement', left.map(function (l) { return '- ' + c(l); }).join('\n'));
    return { title: ('Investor statement ' + c(st.period) + ', ' + (st.entity_code ? c(names(st.entity_code)) : 'all companies')).slice(0, 110),
      document_type: 'financial_report', entity_code: st.entity_code || null, body: body.join('\n') };
  }

  function kindWords(k) { return KIND_WORDS[k] || 'Unknown kind'; }

  var flInvestor = {
    PATHS: PATHS, KINDS: KINDS,
    statements: statements, investors: investors, stakes: stakes, capitalEvents: capitalEvents, packets: packets,
    esc: esc, money: money, pct: pct, irrText: irrText, problemText: problemText, stateOf: stateOf,
    eventPayload: eventPayload, lastCompletedQuarter: lastCompletedQuarter, quarters: quarters, isPeriod: isPeriod,
    statementDoc: statementDoc, askMargoMessage: askMargoMessage, kindWords: kindWords, isoDay: isoDay,
    WORDS: { ADDON: ADDON, CLEARANCE: CLEARANCE, NOT_SET_UP: NOT_SET_UP, NO_SERVER: NO_SERVER, SIGN_IN: SIGN_IN },
  };
  if (!root.flInvestor) root.flInvestor = flInvestor;
  if (typeof module !== 'undefined' && module.exports) module.exports = flInvestor;
})(typeof window !== 'undefined' ? window : this);
