/* ════════════════════════════════════════════════════════════════
   fl-api-overview.js — the Overview screens' API seam and their pure helpers (W2-01):
     the Capital Rules Watchlist   layers/watchlist      GET /api/watchlist
     the SYSTEM roll-up            layers/system         GET /api/connections/status
     Financial Health (the rules)  layers/capital-rules  GET /api/dashboard/scoped

   Lives at shared/fl-api-overview.js and is in the service worker's precache list (sw.js ASSETS;
   tests/w113_sw.test.js requires every shared/*.js file there). Load it AFTER shared/fl-api.js.

   API (STATUS-CARRYING through flApi.callX — {ok, status, data}, never throws; no token handling
   here, the shared helper owns that):
     flOverview.watchlist()     GET /api/watchlist
     flOverview.connections()   GET /api/connections/status
     flOverview.dashboard()     GET /api/dashboard/scoped
     flOverview.me()            GET /api/me — read only when an answer has no company in view
                                (whoFor), to pick the words for that case

   Pure helpers (no DOM; run by tests/watchlist.test.js and tests/w2_01_overview.test.js): esc,
   number formats, plain error words, and the HTML builders for each screen. Every value that
   reaches the page goes through esc(), which escapes all five characters. Nothing here makes up
   a figure: a value the server did not measure is shown as "can't measure yet" with the reason
   and the screen where it gets fixed, never as a pass.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var NO_ACCESS = "You don't have access to any companies yet.";
  var ASK_OWNER = 'Ask the owner of this account to give you access.';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  // fine = true shows cents: used next to the line, where whole dollars would hide the gap
  function money(v, fine) {
    if (fine) {
      var c = Math.round(Math.abs(v) * 100) / 100;
      return (v < 0 && c ? '-$' : '$') + c.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    var n = Math.round(v);
    return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US');
  }
  function trim1(x) { return x.toFixed(1).replace(/\.0$/, ''); }
  function trim2(x) { return x.toFixed(2).replace(/\.?0+$/, ''); }
  // fine = true keeps two decimals of a percent (the server keeps four decimals of a ratio)
  function pct(v, fine) { return (fine ? trim2(v * 100) : trim1(v * 100)) + '%'; }
  function points(v, fine) { var p = fine ? trim2(Math.abs(v) * 100) : trim1(Math.abs(v) * 100); return p + (p === '1' ? ' point' : ' points'); }
  function times(v, fine) { return fine ? (Math.round(v * 1000) / 1000).toFixed(3) + '×' : (Math.round(v * 100) / 100).toFixed(2) + '×'; }
  // Is a figure so close to its line that the usual rounding would hide the gap ("65% · ceiling
  // 65% · 0 points over")? Then the value and the room are shown finer. Decided by the headroom
  // the server sent, so a value and its room are always shown at the same precision.
  function nearLine(rule, h) {
    if (!isNum(h) || h === 0) return false;
    var a = Math.abs(h);
    if (rule === 'ltv') return a < 0.001;
    if (rule === 'dscr') return a < 0.01;
    if (rule === 'liquidity' || rule === 'per_door') return a < 1;
    return false;
  }
  function niceDate(v) {
    if (!v) return '';
    var s = String(v);
    var d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T00:00:00') : new Date(s);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  // ── a failed read in plain words ──────────────────────────────────────────────────────────
  function detailText(data) {
    var d = data && data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d)) return d.map(function (x) { return x && x.msg ? String(x.msg) : ''; }).filter(Boolean).join('; ');
    return '';
  }
  // r = {ok:false, status, data}; what = 'the watchlist' etc.
  function errorWords(r, what) {
    var st = r ? r.status : 0, det = detailText(r && r.data);
    what = what || 'this';
    if (st === 0) return "Couldn't reach Foundation Layer. Check your connection and try again.";
    if (st === 401) return 'Your sign-in has ended. Sign in again to see ' + what + '.';
    if (st === 403) {
      if (/no entity access/i.test(det)) return NO_ACCESS + ' ' + ASK_OWNER;
      if (/financial/i.test(det)) return 'These money figures are not shared with your account. Ask the owner of this account if you need them.';
      return "You don't have permission to see " + what + '.';
    }
    if (st === 404) return 'This screen needs a server update that has not been made yet, so ' + what + ' cannot be shown.';
    if (st === 503) {
      return r && r.data && r.data.error === 'database_update_needed'
        ? 'This needs a database update that has not been applied yet.'
        : 'Foundation Layer is unavailable right now. Try again in a minute.';
    }
    return 'Something went wrong (code ' + st + ').' + (r && r.data && r.data.request_id ? ' Reference: ' + r.data.request_id : '');
  }

  // ── the four capital rules, in plain words ────────────────────────────────────────────────
  var RULE_ORDER = ['ltv', 'dscr', 'liquidity', 'per_door'];
  var RULE_NAMES = {
    ltv: 'Loan-to-value (debt)', dscr: 'Loan coverage (DSCR)',
    liquidity: 'Cash cushion', per_door: 'Cash flow per door'
  };
  var STATUS = {
    RED: { word: 'Outside the rule', tag: 'b-red', tone: 'rr' },
    YELLOW: { word: 'Near the line', tag: 'b-yellow', tone: 'ry' },
    UNKNOWN: { word: "Can't measure yet", tag: 'b-gray', tone: '' },
    GREEN: { word: 'Within the rule', tag: 'b-green', tone: 'rg' }
  };
  function statusOf(s) { return STATUS[s] || STATUS.UNKNOWN; }
  function ruleName(k) { return RULE_NAMES[k] || String(k || 'Rule'); }

  // a measured figure for one rule; null -> an em dash (never a made-up zero). h (optional) is
  // the rule's headroom: next to the line the figure is shown finer, like its room.
  function figure(rule, v, h) {
    if (!isNum(v)) return '—';
    var fine = nearLine(rule, h);
    if (rule === 'ltv') return pct(v, fine);
    if (rule === 'dscr') return times(v, fine);
    if (rule === 'liquidity') return money(v, fine);
    if (rule === 'per_door') return money(v, fine) + ' per door a month';
    return String(v);
  }
  // the line itself; h (optional) as for figure(), so value, line and room share a precision
  function lineText(rule, t, h) {
    if (!isNum(t)) return '';
    var fine = nearLine(rule, h);
    if (rule === 'ltv') return 'ceiling ' + pct(t, fine);
    if (rule === 'dscr') return 'floor ' + times(t, fine);
    if (rule === 'liquidity') return 'reserve ' + money(t, fine);
    if (rule === 'per_door') return 'floor ' + money(t, fine) + ' per door a month';
    return String(t);
  }
  // headroom keeps the server's sign: LTV positive = room UNDER the ceiling; the others
  // positive = room ABOVE the floor or reserve
  // A headroom of exactly 0 is "right at" the line (LTV at its ceiling is still within it).
  function headroomText(rule, h) {
    if (!isNum(h)) return '';
    var up = h >= 0, fine = nearLine(rule, h);
    if (h === 0) {
      return rule === 'ltv' ? 'right at the ceiling' : rule === 'liquidity' ? 'right at the reserve'
        : (rule === 'dscr' || rule === 'per_door') ? 'right at the floor' : '';
    }
    if (rule === 'ltv') return points(h, fine) + (up ? ' under the ceiling' : ' over the ceiling');
    if (rule === 'dscr') return times(Math.abs(h), fine) + (up ? ' above the floor' : ' below the floor');
    if (rule === 'liquidity') return money(Math.abs(h), fine) + (up ? ' above the reserve' : ' short of the reserve');
    if (rule === 'per_door') return money(Math.abs(h), fine) + (up ? ' above the floor' : ' below the floor');
    return '';
  }

  function openBtn(id, label) {
    return '<button type="button" class="xref" data-open="' + esc(id) + '" title="' + esc(label) + '">' + esc(label) + ' ↗</button>';
  }

  // ── WATCHLIST ─────────────────────────────────────────────────────────────────────────────
  var GROUPS = [
    { kind: 'portfolio_rule', title: 'WHOLE PORTFOLIO' },
    { kind: 'entity_rule', title: 'BY COMPANY' },
    { kind: 'property', title: 'BY PROPERTY' },
    { kind: 'deal', title: 'DEALS IN PROGRESS' }
  ];
  var GATE_WORDS = { ltv: 'loan-to-value', dscr: 'loan coverage', cap_rate: 'cap rate', price: 'price' };
  // a member's property figures count only the loans she can see (the server's `covers`)
  var PARTIAL_LOANS = 'Counts only the loans you can see. A loan on this property filed where you have no access is not included.';

  // why a company or portfolio rule can't be measured, and where that gets fixed
  var RULE_UNKNOWN = {
    ltv: { why: 'No loan balance and value are on file in Portfolio Facts.', fix: ['portfolio-facts', 'Add loan balances and values in Portfolio Facts'] },
    per_door: { why: 'No door count is on file in Portfolio Facts.', fix: ['portfolio-facts', 'Add door counts in Portfolio Facts'] },
    dscr: { why: 'No loan payments have shown up in your bank activity this year.', fix: ['accounts-banking', 'Check your bank link in Accounts'] },
    liquidity: { why: 'No bank account is connected yet.', fix: ['accounts-banking', 'Connect your bank in Accounts'] }
  };

  // the screens that fix an entry, as [id, label] pairs (UNKNOWN rows always get one)
  function fixesFor(e) {
    e = e || {};
    if (e.kind === 'deal') return [['deal-screener', 'Open the deal in Deal Decider']];
    if (e.kind === 'property') {
      var m = Array.isArray(e.missing) ? e.missing : [], out = [];
      if (m.indexOf('market_value') >= 0) out.push(['property-file', 'Add the current value in Property File']);
      if (m.indexOf('no_loan') >= 0 || m.indexOf('loan_amount') >= 0 || m.indexOf('loan_unreadable') >= 0) {
        out.push(['loans-lenders', 'Fix the loan in Loans & Lenders']);
      }
      if (!out.length) out.push(['property-file', 'Open Property File']);
      return out;
    }
    if (e.status === 'UNKNOWN' && RULE_UNKNOWN[e.rule]) return [RULE_UNKNOWN[e.rule].fix];
    return [['capital-rules', 'See Financial Health']];
  }

  function entryTitle(e) {
    if (e.kind === 'portfolio_rule') return ruleName(e.rule);
    if (e.kind === 'entity_rule') return (e.entity_name || e.entity_code || 'A company') + ' · ' + ruleName(e.rule);
    if (e.kind === 'property') return (e.address || 'A property') + ' · loan-to-value';
    if (e.kind === 'deal') return (e.address || 'A deal') + (e.stage === 'won' ? ' · won deal' : ' · at the Decider');
    return 'Watch item';
  }

  function entryLines(e) {
    var lines = [];
    if (e.kind === 'deal') {
      var gates = (Array.isArray(e.edge_gates) ? e.edge_gates : []).map(function (g) { return GATE_WORDS[g] || g; });
      var verdict = e.verdict === 'skip' ? 'The deal check says skip' : e.verdict === 'marginal' ? 'The deal check says marginal' : 'The deal check is not clean';
      lines.push(verdict + (gates.length ? ': ' + gates.join(', ') + ' outside the deal targets.' : '.'));
      lines.push('Deals are checked against the Deal Decider\'s deal targets, which are stricter than the covenant lines.');
      return lines;
    }
    var fig = [];
    if (isNum(e.value)) fig.push(figure(e.rule, e.value, e.headroom));
    var line = lineText(e.rule, e.threshold, e.headroom);
    if (line) fig.push(line);
    var room = headroomText(e.rule, e.headroom);
    if (room) fig.push(room);
    if (fig.length) lines.push(fig.join(' · '));
    if (e.kind === 'property') {
      // the loan-over-value line and the basis belong to a MEASURED property only: an unmeasured
      // one was measured on nothing, and its reason says what is missing
      var measured = e.status === 'RED' || e.status === 'YELLOW' || e.status === 'GREEN';
      if (measured && isNum(e.loan_total) && isNum(e.market_value)) {
        lines.push('Loans ' + money(e.loan_total) + ' over a current value of ' + money(e.market_value) +
          (e.basis === 'original_loan' ? ' (' + plural(e.original_count || 0, 'loan') + ' counted at the original amount, which overstates what is owed once payments are made)' : '') + '.');
      }
      var how = measured ? /\(([^)]+)\)\s*$/.exec(String(e.label || '')) : null;
      if (how) lines.push('Measured as ' + how[1] + '.');
      if (e.status === 'UNKNOWN') lines.push(e.reason || 'This property cannot be measured yet.');
      if (e.covers === 'loans_you_can_see') lines.push(PARTIAL_LOANS);
    } else if (e.status === 'UNKNOWN') {
      var u = RULE_UNKNOWN[e.rule];
      lines.push(u ? (e.kind === 'entity_rule' ? u.why.replace('on file', 'on file for this company') : u.why) : 'This rule cannot be measured yet.');
    }
    return lines;
  }

  function entryHtml(e) {
    e = e || {};
    var st = statusOf(e.status);
    var fixes = fixesFor(e).map(function (f) { return openBtn(f[0], f[1]); }).join(' ');
    return '<div class="wl-row" data-kind="' + esc(e.kind) + '" data-status="' + esc(e.status) + '">' +
      '<div class="wl-top"><span class="tag ' + st.tag + '">' + esc(st.word) + '</span> <b>' + esc(entryTitle(e)) + '</b></div>' +
      entryLines(e).map(function (l) { return '<div class="small muted wl-line">' + esc(l) + '</div>'; }).join('') +
      '<div class="wl-fix">' + fixes + '</div></div>';
  }

  function groupEntries(entries) {
    var out = {};
    GROUPS.forEach(function (g) { out[g.kind] = []; });
    (Array.isArray(entries) ? entries : []).forEach(function (e) {
      if (e && out[e.kind]) out[e.kind].push(e);
    });
    return out;
  }

  function countsText(c) {
    c = c || {};
    var parts = [];
    if (c.red) parts.push(c.red + ' outside the rules');
    if (c.yellow) parts.push(c.yellow + ' near the line');
    if (c.unknown) parts.push(c.unknown + " can't be measured yet");
    return parts.join(' · ');
  }

  // what the property section says about itself (a separate part of the server's answer)
  function propertySectionText(p) {
    if (!p) return 'Property checks are not on this server yet.';
    if (p.available === false) {
      return p.state === 'needs_update' ? 'Property checks need a database update that has not been applied yet.'
        : 'Property checks could not be read just now.';
    }
    var n = isNum(p.checked) ? p.checked : 0;
    if (!n) return 'No properties are on file, so there are no property checks yet.';
    return plural(n, 'property', 'properties') + ' checked' + (isNum(p.within_rules) ? ', ' + p.within_rules + ' within the rules' : '') +
      (p.covers === 'loans_you_can_see' ? ', counting only the loans you can see' : '') + '.';
  }

  // ── no company in view ────────────────────────────────────────────────────────────────────
  // The server answers 200 with every rule UNKNOWN when no company is in view (an owner given no
  // company, the owner of a new account, a member with the money clearance but no company). Those
  // rules are not "missing in Portfolio Facts": there is nothing to measure. Which words fit depends
  // on who is asking (GET /api/me: role), read only in this case; without that answer the words
  // claim neither.
  function noCompanies(data) {
    var s = data && data.scope;
    return !!(s && Array.isArray(s.entity_codes) && s.entity_codes.length === 0 && !s.filtered);
  }
  function noCompaniesText(who) {
    if (who && who.is_genesis) return 'No companies are on the platform yet, so there are no figures to measure.';
    if (who && who.role === 'user') return NO_ACCESS + ' ' + ASK_OWNER;
    return 'No companies are in view for you yet, so there are no figures to measure. Figures show here for the companies you can see.';
  }
  // the same, said only of the company and portfolio rules: used when property or deal figures
  // still reach the list (a property or deal filed under no company)
  function noCompanyRulesText(who) {
    if (who && who.is_genesis) return 'Company and portfolio rules are not measured: no companies are on the platform yet.';
    if (who && who.role === 'user') return 'Company and portfolio rules are not measured. ' + NO_ACCESS + ' ' + ASK_OWNER;
    return 'Company and portfolio rules are not measured: no companies are in view for you yet.';
  }
  function tally(entries) {
    var c = { red: 0, yellow: 0, unknown: 0, total: entries.length };
    entries.forEach(function (e) {
      if (e.status === 'RED') c.red++;
      else if (e.status === 'YELLOW') c.yellow++;
      else if (e.status === 'UNKNOWN') c.unknown++;
    });
    return c;
  }

  // the whole watchlist answer -> {summary, body} HTML; who = GET /api/me's answer or null
  function renderWatchlist(data, who) {
    data = data || {};
    var none = noCompanies(data);
    var entries = (Array.isArray(data.entries) ? data.entries : []).filter(function (e) {
      // with no company in view the portfolio and company rules are unmeasured for that reason alone
      return !(none && e && (e.kind === 'portfolio_rule' || e.kind === 'entity_rule'));
    });
    var groups = groupEntries(entries);
    // the server's counts include the rows dropped above, so with no company in view count what is drawn
    var counts = none ? tally(entries) : (data.counts || {});
    var propLine = propertySectionText(data.properties);
    var summary;
    var propsOut = !data.properties || data.properties.available === false;
    var propsChecked = !propsOut && isNum(data.properties.checked) && data.properties.checked > 0;
    var partial = !propsOut && data.properties.covers === 'loans_you_can_see';
    if (none && !entries.length && !propsChecked) {
      // nothing at all was measured: no company, no checked property, no deal on the list
      summary = '<div class="wl-sum"><span class="tag b-gray">No companies in view</span> ' + esc(noCompaniesText(who)) + '</div>';
    } else {
      if (!entries.length && propsOut) {
        summary = '<div class="wl-sum"><span class="tag b-gray">Partly checked</span> ' +
          esc('Nothing else is on the list, but properties are not included: ' + propLine) + '</div>';
      } else if (!entries.length && none) {
        summary = '<div class="wl-sum"><span class="tag b-green">Nothing to watch</span> ' +
          esc(partial ? 'Every property checked is within the rules on the loans you can see.' : 'Every property checked is within the rules.') + '</div>';
      } else if (!entries.length) {
        summary = '<div class="wl-sum"><span class="tag b-green">Nothing to watch</span> ' +
          esc('Every rule the server measured is within its line, and nothing is unmeasured.') + '</div>';
      } else {
        var worst = counts.red ? 'b-red' : counts.unknown ? 'b-gray' : 'b-yellow';
        summary = '<div class="wl-sum"><span class="tag ' + worst + '">' + esc(plural(entries.length, 'item')) + ' to watch</span> ' +
          esc(countsText(counts)) + '</div>';
      }
      // property and deal figures are drawn; only the company and portfolio rules had nothing to measure
      if (none) summary += '<div class="small muted wl-none" style="margin-top:6px">' + esc(noCompanyRulesText(who)) + '</div>';
    }
    // the week is the week of the company figures, so it is not claimed when no company is in view
    var asOf = data.week_of && !none ? 'Figures for the week ending ' + niceDate(data.week_of) + '. ' : '';
    summary += '<div class="small dim" style="margin-top:6px">' + esc(asOf + propLine) + '</div>';
    var body = GROUPS.map(function (g) {
      var list = groups[g.kind];
      var extra = g.kind === 'property' ? '<div class="small dim wl-note">' + esc(propLine) + '</div>' : '';
      if (!list.length && g.kind !== 'property') return '';
      // an empty property group says "nothing outside the rules" only when properties WERE checked,
      // and for a member only "on the loans you can see"
      var empty = propsChecked ? '<div class="small muted">' +
        esc(partial ? 'No property is outside the rules or unmeasured on the loans you can see.' : 'No property is outside the rules or unmeasured.') + '</div>' : '';
      return '<div class="card wl-group" data-group="' + esc(g.kind) + '"><div class="section-label">' + esc(g.title) + '</div>' +
        (list.length ? list.map(entryHtml).join('') : empty) + extra + '</div>';
    }).join('');
    return { summary: summary, body: body };
  }

  // ── SYSTEM (one roll-up of GET /api/connections/status) ───────────────────────────────────
  // state: ok | attention | down | off | unknown. "off" is an optional thing not turned on (it
  // never counts against the roll-up); "unknown" is a part the server could not tell us about.
  var STALE_BANK_DAYS = 7;
  var SYS_STATE = {
    ok: { word: 'Working', tag: 'b-green' }, attention: { word: 'Needs attention', tag: 'b-yellow' },
    down: { word: 'Not working', tag: 'b-red' }, off: { word: 'Not turned on', tag: 'b-gray' },
    unknown: { word: "Can't check", tag: 'b-gray' }
  };

  function sectionProblem(sec) {
    if (sec === null || sec === undefined) return 'This sign-in is not linked to a business account.';
    if (sec.available === false) {
      return sec.state === 'needs_update' ? 'This part needs a database update that has not been applied yet.'
        : 'This part could not be read just now.';
    }
    return '';
  }
  function daysSince(iso, now) {
    if (!iso) return null;
    var d = /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? new Date(String(iso) + 'T00:00:00') : new Date(String(iso));
    if (isNaN(d.getTime())) return null;
    return Math.floor((now.getTime() - d.getTime()) / 86400000);
  }
  function row(id, name, state, note, open, required) {
    return { id: id, name: name, state: state, note: note, open: open, required: !!required };
  }

  // the rows of the roll-up; `now` (a Date) is passed in so tests are deterministic
  function systemRows(s, now) {
    s = s || {};
    now = now || new Date();
    var rows = [];
    var db = s.db;
    rows.push(row('db', 'Foundation Layer database', db && db.ok === true ? 'ok' : db && db.ok === false ? 'down' : 'unknown',
      db && db.ok === true ? 'Answered just now.' : db && db.ok === false ? 'Did not answer.' : 'No answer about the database.',
      ['system-requirements', 'System Requirements'], true));

    var ag = s.agent;
    rows.push(row('agent', 'AI assistant service',
      !ag ? 'unknown' : !ag.checked ? 'unknown' : ag.reachable ? 'ok' : 'down',
      !ag ? 'No answer about the assistant.' : !ag.checked ? 'The check is switched off on the server.'
        : ag.reachable ? 'Answered just now.' : 'Did not answer.',
      ['system-requirements', 'System Requirements'], true));

    var pl = s.plaid, p = sectionProblem(pl);
    if (p) rows.push(row('plaid', 'Bank links', 'unknown', p, ['accounts-banking', 'Accounts'], true));
    else if (!pl.visible) rows.push(row('plaid', 'Bank links', 'unknown', 'Bank connections are shown to the account owner.', ['accounts-banking', 'Accounts'], true));
    else {
      var items = Array.isArray(pl.items) ? pl.items : [];
      if (!items.length) rows.push(row('plaid', 'Bank links', 'attention', 'No bank is connected yet, so cash and loan figures cannot be measured.', ['accounts-banking', 'Accounts'], true));
      else {
        var review = isNum(pl.needs_review) ? pl.needs_review : 0, last = '';
        items.forEach(function (it) { if (it && it.last_synced && (!last || String(it.last_synced) > last)) last = String(it.last_synced); });
        var note = plural(items.length, 'bank') + ' connected' + (last ? ', last synced ' + niceDate(last) : '') + '.';
        var st = 'ok';
        if (review) { st = 'attention'; note += ' ' + plural(review, 'account') + (review === 1 ? ' still needs' : ' still need') + ' a company assigned.'; }
        // RC-3 / ruling A-3: only sandbox works; the server refuses every bank action in any other env.
        if (pl.env === 'sandbox') { st = 'attention'; note += ' Test mode: these are not real bank accounts.'; }
        else if (pl.env) { st = 'attention'; note += ' Live bank links are not turned on: the server refuses every bank action outside test mode, so these banks do not update.'; }
        rows.push(row('plaid', 'Bank links', st, note, ['accounts-banking', 'Accounts'], true));
      }
    }

    var tx = s.transactions; p = sectionProblem(tx);
    if (p) rows.push(row('transactions', 'Bank activity', 'unknown', p, ['financials', 'Financial Dashboard'], true));
    else {
      var age = daysSince(tx.latest_date, now);
      if (age === null) rows.push(row('transactions', 'Bank activity', 'attention', 'No bank transactions have arrived yet.', ['financials', 'Financial Dashboard'], true));
      else if (age > STALE_BANK_DAYS) rows.push(row('transactions', 'Bank activity', 'attention', 'The newest transaction is from ' + niceDate(tx.latest_date) + ', more than a week ago.', ['financials', 'Financial Dashboard'], true));
      else rows.push(row('transactions', 'Bank activity', 'ok', 'The newest transaction is from ' + niceDate(tx.latest_date) + '.', ['financials', 'Financial Dashboard'], true));
    }

    var g = s.google; p = sectionProblem(g);
    rows.push(p ? row('google', 'Email and calendar (Google)', 'unknown', p, ['connections', 'Connections'])
      : g.connected ? row('google', 'Email and calendar (Google)', 'ok', 'Connected' + (g.google_email ? ' as ' + g.google_email : '') + '.', ['connections', 'Connections'])
      : row('google', 'Email and calendar (Google)', 'off', 'Not connected (optional).', ['connections', 'Connections']));

    var t = s.text_tars; p = sectionProblem(t);
    rows.push(p ? row('text_tars', 'Text-TARS line', 'unknown', p, ['connections', 'Connections'])
      : !t.entitled ? row('text_tars', 'Text-TARS line', 'off', 'Not on this account\'s plan (optional add-on).', ['connections', 'Connections'])
      : !t.configured ? row('text_tars', 'Text-TARS line', 'attention', 'Turned on, but the texting number is not set up yet.', ['connections', 'Connections'])
      : row('text_tars', 'Text-TARS line', 'ok', 'Ready.', ['connections', 'Connections']));

    var d = s.documents; p = sectionProblem(d);
    var nd = d && isNum(d.count) ? d.count : 0;
    rows.push(p ? row('documents', 'Documents', 'unknown', p, ['document-navigator', 'Document Navigator'])
      : nd ? row('documents', 'Documents', 'ok', plural(nd, 'document') + ' on file.', ['document-navigator', 'Document Navigator'])
      : row('documents', 'Documents', 'off', 'Nothing uploaded yet.', ['document-navigator', 'Document Navigator']));

    var tm = s.team; p = sectionProblem(tm);
    rows.push(p ? row('team', 'Team', 'unknown', p, ['team-access', 'Team & Access'])
      : !tm.visible ? row('team', 'Team', 'unknown', 'The team list is shown to the account owner.', ['team-access', 'Team & Access'])
      : row('team', 'Team', 'ok', plural(isNum(tm.total) ? tm.total : 0, 'person', 'people') + ' on the team.', ['team-access', 'Team & Access']));

    var m = s.mail_sender;
    if (m) {
      rows.push(!m.configured ? row('mail', 'Email from the board', 'off', 'Not set up on the server yet.', ['system-requirements', 'System Requirements'])
        : !m.sending_on ? row('mail', 'Email from the board', 'off', 'Set up, but sending is switched off on the server.', ['system-requirements', 'System Requirements'])
        : row('mail', 'Email from the board', 'ok', 'Sending is on.', ['system-requirements', 'System Requirements']));
    }
    var sw = s.switches;
    if (sw && typeof sw === 'object') {
      var names = Object.keys(sw), off = names.filter(function (k) { return !(sw[k] && sw[k].on === true); }).length;
      rows.push(row('switches', 'Features waiting to be turned on', 'off',
        off ? off + ' of ' + plural(names.length, 'feature') + ' switched off on the server for now.' : 'Every feature switch is on.',
        ['system-requirements', 'System Requirements']));
    }
    if (s.host) rows.push(hostRow(s.host));
    return rows;
  }

  // The platform account's key check (GET /api/connections/status `host`: booleans and modes only,
  // never a value). "Working" only when the server said every key is set; a key it says is missing
  // needs attention and is named; nothing readable is "can't check". Never counted as working blind.
  var HOST_KEYS = [
    ['anthropic_key_set', 'AI key'], ['mail_key_set', 'email key'],
    ['stripe_webhook_secret_set', 'billing webhook secret'], ['twilio_platform_set', 'texting account'],
    ['sms_encryption_key_set', 'texting encryption key'], ['sms_signing_key_set', 'texting signing key'],
    ['google_oauth_set', 'Google sign-in'], ['signup_code_set', 'sign-up code']
  ];
  function hostRow(h) {
    var open = ['system-requirements', 'System Requirements'];
    var missing = [], read = 0;
    if (h.stripe_mode === 'none') { read++; missing.push('billing key'); }
    else if (h.stripe_mode === 'live' || h.stripe_mode === 'test' || h.stripe_mode === 'unknown') read++;
    HOST_KEYS.forEach(function (k) {
      if (h[k[0]] === true) read++;
      else if (h[k[0]] === false) { read++; missing.push(k[1]); }
    });
    var notes = [];
    if (h.stripe_mode === 'unknown') notes.push('The billing key is not a kind the server recognises.');
    if (h.stripe_mode === 'test') notes.push('Billing runs in test mode.');
    var plaidRefused = !!h.plaid_env && h.plaid_env !== 'sandbox';   // RC-3 / ruling A-3: the server works with sandbox only
    if (h.plaid_env === 'sandbox') notes.push('Bank links run in test mode.');
    else if (plaidRefused) notes.push('Bank links are set to a live mode the server refuses, so no bank action works.');
    if (!read) return row('host', 'Platform keys', 'unknown', 'The server did not say which platform keys it holds.', open);
    var bad = missing.length || h.stripe_mode === 'unknown' || plaidRefused;
    var lead = missing.length ? 'Not set on the server: ' + missing.join(', ') + '.'
      : h.stripe_mode === 'unknown' ? 'Every other platform key is set.' : 'Every platform key the server checks is set.';
    return row('host', 'Platform keys', bad ? 'attention' : 'ok', [lead].concat(notes).join(' '), open);
  }

  // worst required state wins; optional "off" parts never count against it
  function systemOverall(rows) {
    rows = Array.isArray(rows) ? rows : [];
    var down = rows.filter(function (r) { return r.state === 'down'; });
    var att = rows.filter(function (r) { return r.state === 'attention'; });
    var unk = rows.filter(function (r) { return r.state === 'unknown'; });
    var okN = rows.filter(function (r) { return r.state === 'ok'; }).length;
    var tail = unk.length ? ' ' + plural(unk.length, 'part') + " can't be checked from here." : '';
    if (down.length) return { tone: 'rr', word: 'Something is not working', sub: down.map(function (r) { return r.name; }).join(', ') + '.' + tail };
    if (att.length) return { tone: 'ry', word: 'Needs attention', sub: att.map(function (r) { return r.name; }).join(', ') + '.' + tail };
    if (!okN) return { tone: '', word: "Can't tell yet", sub: 'Nothing could be checked just now.' + tail };
    return { tone: 'rg', word: 'Everything checked is working', sub: plural(okN, 'part') + ' checked.' + tail };
  }

  function renderSystem(s, now) {
    var rows = systemRows(s, now), all = systemOverall(rows);
    var head = '<div class="rule ' + all.tone + ' sys-head"><div class="rn">SYSTEM</div><div class="rv">' + esc(all.word) +
      '</div><div class="rt">' + esc(all.sub) + '</div></div>';
    var list = rows.map(function (r) {
      var st = SYS_STATE[r.state] || SYS_STATE.unknown;
      return '<div class="sys-row" data-row="' + esc(r.id) + '" data-state="' + esc(r.state) + '">' +
        '<span class="tag ' + st.tag + '">' + esc(st.word) + '</span>' +
        '<div class="sys-main"><b>' + esc(r.name) + '</b><div class="small muted">' + esc(r.note) + '</div></div>' +
        (r.open ? openBtn(r.open[0], 'Open ' + r.open[1]) : '') + '</div>';
    }).join('');
    return { head: head, list: list, rows: rows, overall: all };
  }

  // ── FINANCIAL HEALTH (the capital rules, one card each) ───────────────────────────────────
  var MOVES = {
    ltv: { text: 'Goes down as you pay loans down or as property values rise; goes up with new borrowing. It comes from the loan balances and values in Portfolio Facts.', open: ['portfolio-facts', 'Correct the figures in Portfolio Facts'] },
    dscr: { text: 'Goes up as rent comes in or costs fall; goes down as loan payments rise. It is this year\'s income less operating costs, divided by loan payments, from your bank activity.', open: ['accounts-banking', 'Check your bank link in Accounts'] },
    liquidity: { text: 'Goes up as cash builds in your bank accounts; goes down with spending, down payments and repairs. It is the balance of your connected bank accounts.', open: ['accounts-banking', 'Check your bank link in Accounts'] },
    per_door: { text: 'Goes up with more rent or lower costs and loan payments; goes down with vacancies and repairs. It is this year\'s cash flow after loan payments, per door, per month; door counts come from Portfolio Facts.', open: ['portfolio-facts', 'Correct door counts in Portfolio Facts'] }
  };

  function targetText(rule, r) {
    if (rule === 'ltv' && isNum(r.target)) return 'Target: ' + pct(r.target) + ' or lower.';
    if (rule === 'per_door' && isNum(r.target_low)) {
      return 'Target: ' + money(r.target_low) + (isNum(r.target_high) ? ' to ' + money(r.target_high) : ' or more') + ' per door a month.';
    }
    return '';
  }

  function ruleCard(rule, r) {
    r = r || {};
    var st = statusOf(r.status);
    var room = headroomText(rule, r.headroom);
    var unknownWhy = r.status === 'UNKNOWN' || !STATUS[r.status] ? (RULE_UNKNOWN[rule] ? RULE_UNKNOWN[rule].why : 'This rule cannot be measured yet.') : '';
    var mv = MOVES[rule];
    return '<div class="card cr-rule" data-rule="' + esc(rule) + '" data-status="' + esc(r.status || 'UNKNOWN') + '">' +
      '<div class="cr-top"><span class="tag ' + st.tag + '">' + esc(st.word) + '</span> <b>' + esc(ruleName(rule)) + '</b></div>' +
      '<div class="cr-grid">' +
        '<div><div class="section-label">NOW</div><div class="cr-v">' + esc(figure(rule, r.value, r.headroom)) + '</div></div>' +
        '<div><div class="section-label">THE LINE</div><div class="cr-v">' + esc(lineText(rule, r.threshold, r.headroom) || '—') + '</div></div>' +
        '<div><div class="section-label">ROOM</div><div class="cr-v">' + esc(room || '—') + '</div></div>' +
      '</div>' +
      (targetText(rule, r) ? '<div class="small muted">' + esc(targetText(rule, r)) + '</div>' : '') +
      (unknownWhy ? '<div class="small muted">' + esc(unknownWhy) + '</div>' : '') +
      '<div class="small cr-moves"><b>What moves this:</b> ' + esc(mv.text) + '</div>' +
      '<div>' + openBtn(mv.open[0], mv.open[1]) + '</div></div>';
  }

  function settingsText(cs) {
    if (!cs) return '';
    var parts = [];
    if (cs.source === 'tenant') parts.push('These lines are your account\'s own' + (cs.updated_at ? ', last changed ' + niceDate(cs.updated_at) : '') + '.');
    else if (cs.detail) parts.push(String(cs.detail));
    else parts.push('The standard lines are in use.');
    if (cs.coverage_note) parts.push(String(cs.coverage_note));
    return parts.join(' ');
  }
  function freshnessText(df) {
    df = df || {};
    var out = [];
    var bank = df.bank_sync;
    if (bank) out.push(bank.last_export ? 'Bank activity runs to ' + niceDate(bank.last_export) + '.' : 'No bank activity has arrived yet.');
    var pf = df.portfolio_facts;
    if (pf) out.push(pf.last_export ? 'Portfolio Facts last dated ' + niceDate(pf.last_export) + '.' : 'Nothing is entered in Portfolio Facts yet.');
    return out.join(' ');
  }

  // payload = GET /api/dashboard/scoped; who = GET /api/me's answer or null (read only when no
  // company is in view, see noCompanies)
  function renderCapitalRules(payload, who) {
    payload = payload || {};
    if (noCompanies(payload)) {
      // nothing to measure: no per-rule "missing in Portfolio Facts" reasons, no fix buttons
      return {
        head: '<div class="rule cr-head" data-none="1"><div class="rn">FINANCIAL HEALTH</div><div class="rv">' + esc('No companies in view') +
          '</div><div class="rt">' + esc(noCompaniesText(who)) + '</div></div>',
        rules: '', notes: '', none: true
      };
    }
    var cr = payload.capital_rules || {};
    var statuses = RULE_ORDER.map(function (k) { return (cr[k] && cr[k].status) || 'UNKNOWN'; });
    var head;
    if (statuses.indexOf('RED') >= 0) head = { tone: 'rr', word: 'Needs action' };
    else if (statuses.indexOf('YELLOW') >= 0) head = { tone: 'ry', word: 'Worth a look' };
    else if (statuses.indexOf('GREEN') >= 0) head = { tone: 'rg', word: 'Healthy' };
    else head = { tone: '', word: 'No figures yet' };
    var nUnknown = statuses.filter(function (s) { return s === 'UNKNOWN'; }).length;
    var sub = nUnknown ? plural(nUnknown, 'rule') + " can't be measured yet." : 'All four rules are measured.';
    if (head.word === 'Healthy' && nUnknown) sub = 'Healthy where measured. ' + sub;
    return {
      head: '<div class="rule ' + head.tone + ' cr-head"><div class="rn">FINANCIAL HEALTH</div><div class="rv">' + esc(head.word) +
        '</div><div class="rt">' + esc(sub) + '</div></div>',
      rules: RULE_ORDER.map(function (k) { return ruleCard(k, cr[k]); }).join(''),
      notes: esc([settingsText(payload.capital_rule_settings), freshnessText(payload.data_freshness)].filter(Boolean).join(' '))
    };
  }

  // ── the API seam ──────────────────────────────────────────────────────────────────────────
  function callX(method, path, body) {
    var a = root.flApi;
    if (!a || !a.callX) return Promise.resolve({ ok: false, status: 0, data: null });
    return Promise.resolve(a.callX(method, path, body)).catch(function () { return { ok: false, status: 0, data: null }; });
  }

  var flOverview = {
    watchlist: function () { return callX('GET', '/api/watchlist'); },
    connections: function () { return callX('GET', '/api/connections/status'); },
    dashboard: function () { return callX('GET', '/api/dashboard/scoped'); },
    me: function () { return callX('GET', '/api/me'); },
    // who is asking, read only when no company is in view; null when it could not be read
    whoFor: function (data) {
      if (!noCompanies(data)) return Promise.resolve(null);
      return flOverview.me().then(function (m) { return m && m.ok && m.data ? m.data : null; });
    },
    NO_ACCESS: NO_ACCESS, ASK_OWNER: ASK_OWNER, RULE_ORDER: RULE_ORDER, STALE_BANK_DAYS: STALE_BANK_DAYS,
    esc: esc, money: money, pct: pct, times: times, niceDate: niceDate, errorWords: errorWords,
    ruleName: ruleName, figure: figure, lineText: lineText, headroomText: headroomText,
    fixesFor: fixesFor, entryTitle: entryTitle, entryLines: entryLines, entryHtml: entryHtml,
    groupEntries: groupEntries, countsText: countsText, propertySectionText: propertySectionText,
    noCompanies: noCompanies, noCompaniesText: noCompaniesText,
    renderWatchlist: renderWatchlist, hostRow: hostRow,
    systemRows: systemRows, systemOverall: systemOverall, renderSystem: renderSystem,
    ruleCard: ruleCard, settingsText: settingsText, freshnessText: freshnessText,
    renderCapitalRules: renderCapitalRules
  };
  if (!root.flOverview) root.flOverview = flOverview;
  if (typeof module !== 'undefined' && module.exports) module.exports = flOverview;
})(typeof window !== 'undefined' ? window : globalThis);
