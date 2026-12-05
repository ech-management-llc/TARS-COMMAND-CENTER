/* shared/fl-rent-roll.js — the Rent Roll screen's logic that needs no browser (W2-10).
   Loaded by layers/rent-roll/artifact/index.html as a plain script (window.FLRentRollLogic) and by tests/w2_10_rent_roll.test.js.

   What lives here: money words (a withheld figure is "hidden for your role", never $0 or a dash), how late a
   door is against the owner's grace_days / late_red_days settings, the leases ending soon, the lease ledger
   with a running balance, the words for "bill this month", and the plain words for every refusal the lease,
   tenant and ledger routes can give.

   The renter is a "tenant" on the screen; the API calls the record an occupant (its own "tenant" means the
   customer account). Dates are "YYYY-MM-DD" strings and are compared as UTC days, so no time zone shifts them.

   Nothing here touches the network or the page; every value that reaches HTML goes through esc(). */
(function (root) {
  'use strict';

  var DEFAULTS = { grace_days: 5, late_red_days: 10, expiring_soon_days: 60 };
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
    'October', 'November', 'December'];
  var KIND_LABELS = { payment: 'Payment', charge: 'Rent charge', fee: 'Other charge', credit: 'Credit' };
  var STATUS_LABELS = { draft: 'Draft', active: 'Active', ended: 'Ended', broken: 'Broken early' };
  var HIDDEN_WORDS = 'hidden for your role';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  // $1,200 or $1,200.50; null when there is no figure (the caller decides what a missing figure says).
  function money(v) {
    var n = num(v);
    if (n === null) return null;
    var neg = n < 0; n = Math.abs(Math.round(n * 100) / 100);
    var cents = Math.round(n * 100) % 100 !== 0;
    var s = n.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
    return (neg ? '-$' : '$') + s;
  }

  // The words for a money cell: withheld -> "hidden for your role"; not measured -> the dash; else the figure.
  function moneyWords(v, visible) {
    if (visible === false) return HIDDEN_WORDS;
    var m = money(v);
    return m === null ? '—' : m;
  }

  // A typed amount: undefined when blank, NaN when it is not a usable non-negative number.
  function parseAmount(s) {
    var t = String(s == null ? '' : s).replace(/[$,\s]/g, '');
    if (t === '') return undefined;
    var n = Number(t);
    if (!isFinite(n) || n < 0) return NaN;
    return Math.round(n * 100) / 100;
  }

  /* ── dates ── */
  function parseIso(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    if (!m) return null;
    return { y: +m[1], m: +m[2], d: +m[3] };
  }
  function dayNumber(iso) {
    var p = parseIso(iso);
    return p ? Math.round(Date.UTC(p.y, p.m - 1, p.d) / 86400000) : null;
  }
  // whole days from a to b (b later -> positive); null if either is not a date
  function daysBetween(a, b) {
    var x = dayNumber(a), y = dayNumber(b);
    return (x === null || y === null) ? null : y - x;
  }
  function dateWords(iso) {
    var p = parseIso(iso);
    if (!p) return '—';
    return MONTHS[p.m - 1].slice(0, 3) + ' ' + p.d + ', ' + p.y;
  }
  function monthLabel(year, month) {
    return (MONTHS[month - 1] || '') + ' ' + year;
  }
  function isoToday(d) {
    d = d || new Date();
    var mm = d.getMonth() + 1, dd = d.getDate();
    return d.getFullYear() + '-' + (mm < 10 ? '0' : '') + mm + '-' + (dd < 10 ? '0' : '') + dd;
  }

  /* ── settings ── */
  function intIn(v, lo, hi, dflt) {
    var n = num(v);
    if (n === null) return dflt;
    n = Math.round(n);
    if (n < lo) return lo;
    if (n > hi) return hi;
    return n;
  }
  // The owner's effective settings (fl-tile-settings onChange), clamped to the ranges the settings file allows.
  function settings(eff) {
    eff = eff || {};
    return {
      grace_days: intIn(eff.grace_days, 0, 30, DEFAULTS.grace_days),
      late_red_days: intIn(eff.late_red_days, 1, 60, DEFAULTS.late_red_days),
      expiring_soon_days: intIn(eff.expiring_soon_days, 7, 180, DEFAULTS.expiring_soon_days),
    };
  }

  /* ── how late a door is ──
     level: ''        not a let door (vacant, spoken for) — nothing to say
            'hidden'  the money is withheld from this role, so lateness is too (the server folds them together)
            'none'    nothing past due
            'grace'   past due but still inside the grace period
            'late'    past the grace period
            'urgent'  at or past late_red_days: red, and suggest a formal notice
     days_past_due is days past the due date of the oldest unpaid charge (server, W2-09). */
  function lateness(row, set) {
    set = settings(set);
    if (!row || row.occupancy !== 'occupied') return { level: '', words: '' };
    if (row.amounts_visible === false) return { level: 'hidden', words: HIDDEN_WORDS };
    var d = num(row.days_past_due);
    if (d === null || d < 0) return { level: 'none', words: 'Nothing past due' };
    if (d === 0) return { level: 'grace', words: 'Due today' };
    var dayw = d + ' day' + (d === 1 ? '' : 's');
    if (d <= set.grace_days) return { level: 'grace', words: dayw + ' past due, still in the grace period' };
    if (d >= set.late_red_days) return { level: 'urgent', words: dayw + ' late. Consider a formal late notice' };
    return { level: 'late', words: dayw + ' late' };
  }

  // Let doors whose lease ends within `days` of asOf (today counts), soonest first.
  function endingSoon(rows, asOf, days) {
    var out = [];
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      if (!r || r.occupancy !== 'occupied' || !r.ends_on) return;
      var left = daysBetween(asOf, r.ends_on);
      if (left === null || left < 0 || left > days) return;
      out.push({ row: r, days_left: left });
    });
    out.sort(function (a, b) { return a.days_left - b.days_left || String(a.row.label || '').localeCompare(String(b.row.label || '')); });
    return out;
  }

  function daysLeftWords(n) {
    if (n === 0) return 'ends today';
    return 'ends in ' + n + ' day' + (n === 1 ? '' : 's');
  }

  // Rows grouped per property, in first-seen order: [{property_id, address, entity_code, rows: [...]}].
  function groupByProperty(rows) {
    var order = [], by = {};
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      if (!r) return;
      var k = String(r.property_id);
      if (!by[k]) { by[k] = { property_id: r.property_id, address: r.address, entity_code: r.entity_code, rows: [] }; order.push(k); }
      by[k].rows.push(r);
    });
    return order.map(function (k) {
      by[k].rows.sort(function (a, b) { return String(a.label || '').localeCompare(String(b.label || ''), 'en', { numeric: true }); });
      return by[k];
    });
  }

  function doorName(row) {
    if (!row) return 'a door';
    var a = row.address || 'A property';
    return row.label ? a + ' · ' + row.label : a;
  }

  /* ── the ledger ──
     Direction is carried by the kind, never by the sign: charges and fees add to what is owed, payments and
     credits take from it. Oldest first, with the balance after each line.
     With asOf, a line dated after asOf is marked not_due: the door's OWED figure (GET /api/rent-roll) counts only
     entries due on or before as_of, so the history's headline must too (ledgerSummary). */
  function ledgerLines(entries, asOf) {
    var list = (Array.isArray(entries) ? entries : []).slice();
    list.sort(function (a, b) {
      var d = (dayNumber(a.due_on) || 0) - (dayNumber(b.due_on) || 0);
      if (d) return d;
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
    var bal = 0, today = dayNumber(asOf);
    return list.map(function (e) {
      var amt = num(e.amount) || 0;
      var adds = e.kind === 'charge' || e.kind === 'fee';
      bal = Math.round((bal + (adds ? amt : -amt)) * 100) / 100;
      var day = dayNumber(e.due_on);
      var notDue = today !== null && day !== null && day > today;
      return { entry: e, label: KIND_LABELS[e.kind] || String(e.kind || ''), adds: adds, amount: amt, balance: bal, not_due: notDue };
    });
  }

  // {due, later}: the balance from lines due on or before asOf (what the door shows as OWED), and the net of the
  // lines dated later (charges not due yet add, later-dated payments or credits take away).
  function ledgerSummary(lines) {
    var due = 0, later = 0;
    (Array.isArray(lines) ? lines : []).forEach(function (x) {
      var signed = x.adds ? x.amount : -x.amount;
      if (x.not_due) later += signed; else due += signed;
    });
    return { due: Math.round(due * 100) / 100, later: Math.round(later * 100) / 100 };
  }

  // The headline under the history, as of asOf, saying plainly what is not due yet.
  function ledgerHeadline(sum, asOf) {
    var s = balanceWords(sum.due) + ' on this lease as of ' + dateWords(asOf) + '.';
    if (sum.later > 0) s += ' A further ' + money(sum.later) + ' is dated later and is not due yet.';
    else if (sum.later < 0) s += ' A further ' + money(-sum.later) + ' in payments or credits is dated later.';
    return s;
  }

  function balanceWords(b) {
    if (b === 0) return 'Nothing owed';
    if (b < 0) return money(-b) + ' paid ahead';
    return money(b) + ' owed';
  }

  /* ── bill this month (books only) ──
     POST /api/rent-ledger/generate answers eligible_leases = every ACTIVE lease on the property, but it only bills
     the ones that run during the month (starts_on <= month end, ends_on empty or >= month start). So "already had
     its charge" can't be read from eligible minus created. billableCount counts, on the board, the active leases
     on that property that run in the month; null when the lease list isn't loaded. */
  function billableCount(leases, rows, propertyId, year, month) {
    if (!Array.isArray(leases)) return null;
    var unitProp = {};
    (Array.isArray(rows) ? rows : []).forEach(function (r) { if (r) unitProp[String(r.unit_id)] = String(r.property_id); });
    var first = Math.round(Date.UTC(year, month - 1, 1) / 86400000);
    var last = Math.round(Date.UTC(year, month, 0) / 86400000);
    var n = 0;
    leases.forEach(function (l) {
      if (!l || l.status !== 'active' || unitProp[String(l.unit_id)] !== String(propertyId)) return;
      var s = dayNumber(l.starts_on), e = l.ends_on ? dayNumber(l.ends_on) : null;
      if (s === null || s > last) return;
      if (e !== null && e < first) return;
      n++;
    });
    return n;
  }

  // billable: the count of leases that run in the month (billableCount), or null when unknown. A billable_leases
  // field on the answer, if the API ever sends one, wins over the board's count.
  function billWords(res, year, month, billable) {
    var label = monthLabel(year, month);
    var d = res && res.data;
    if (!res || !res.ok || !d) return null;
    var made = num(d.created) || 0, eligible = num(d.eligible_leases) || 0;
    var runs = num(d.billable_leases);
    if (runs === null) runs = num(billable);
    var books = ' This wrote rent charges in your books; no money moved.';
    if (eligible === 0) return 'There are no active leases on this property to bill for ' + label + '.';
    if (runs === null) {
      if (made === 0) return 'Nothing was added for ' + label + ': every lease on this property that runs this month already has its rent charge, or no active lease runs this month.';
      return 'Billed ' + made + ' lease' + (made === 1 ? '' : 's') + ' for ' + label + '.' + books;
    }
    if (made === 0 && runs === 0) return 'Nothing was billed: no active lease on this property runs in ' + label + '.';
    if (made === 0) return 'Already billed: every lease on this property that runs in ' + label + ' already has its rent charge. Nothing was added.';
    var left = Math.max(0, runs - made);
    return 'Billed ' + made + ' lease' + (made === 1 ? '' : 's') + ' for ' + label + '.' +
      (left > 0 ? ' ' + left + ' already had ' + (left === 1 ? 'its' : 'their') + ' charge.' : '') + books;
  }

  /* ── refusals ── */
  function detailText(data) {
    var d = data && data.detail;
    if (typeof d === 'string') return d;
    if (d && typeof d === 'object' && typeof d.message === 'string') return d.message;
    return '';
  }

  var VIEW_ONLY = 'You can see this property but can\'t change it. Ask the account owner for edit access.';
  var MONEY_ROLE = 'Your role can\'t see rent amounts, so it can\'t change the rent books. Ask the account owner.';
  var OVERLAP = 'This door already has an active lease for some of those dates. End that lease first; back-to-back leases can\'t share a day.';

  var WORDS = {
    'lease.create': {
      409: OVERLAP, 403: VIEW_ONLY,
      404: 'That door or that tenant isn\'t in your account any more. Reload and try again.',
    },
    'lease.update': {
      409: OVERLAP, 403: VIEW_ONLY,
      404: 'This lease isn\'t in your account any more. Reload to see the current leases.',
    },
    'lease.delete': {
      403: VIEW_ONLY,
      404: 'This lease is already gone. Reload to see the current leases.',
    },
    'occupant.create': {},
    'occupant.update': {
      404: 'This tenant isn\'t in your account any more, or was added by someone else. Reload to see the current list.',
    },
    'occupant.delete': {
      409: 'This tenant has lease history. Remove their leases first (an ended lease can be removed once its rent history is cleared).',
      404: 'This tenant is already gone, or was added by someone else. Reload to see the current list.',
    },
    'ledger.list': {
      403: 'Rent history is hidden for your role.',
      404: 'This lease isn\'t in your account any more.',
    },
    'ledger.create': {
      409: 'This lease already has a rent charge for that month. Remove or change that charge instead of adding a second one, or add it as another charge or fee.',
      404: 'This lease isn\'t in your account any more. Reload to see the current leases.',
    },
    'ledger.delete': {
      404: 'This entry is already gone. Reload the history.',
    },
    'bill': {
      404: 'This property isn\'t in your account any more. Reload to see the current list.',
    },
  };

  // Words for a refused change. `fallback(res)` gives the shared status words (session ended, no answer, 422 with the
  // server's field words, 503 database update, 5xx) for anything this table does not name.
  function refusal(res, what, fallback) {
    var st = res ? res.status : 0;
    var said = detailText(res && res.data);
    if (st === 409 && what === 'lease.delete') {
      if (/active lease/i.test(said)) return 'An active lease can\'t be removed. Mark it Ended instead, so its history stays on the books.';
      if (/ledger/i.test(said)) return 'This lease has entries in its rent history. Remove those entries first, or keep the lease as Ended.';
    }
    if (st === 403 && /^occupant\./.test(what)) {
      if (/principal-only|occupant_pii/i.test(said)) return 'Your role can\'t see or set a tenant\'s phone, email or other contact details. Save the name only, or ask the account owner.';
      if (/tenant-less|belong to a tenant/i.test(said)) return 'Your login isn\'t tied to a company account, so it can\'t add tenants.';
      return 'Your role can\'t change this tenant.';
    }
    if (st === 403 && (/^ledger\./.test(what) || what === 'bill')) {
      if (/financials_sensitive|sensitive financials/i.test(said)) return what === 'ledger.list' ? WORDS['ledger.list'][403] : MONEY_ROLE;
      if (what !== 'ledger.list') return VIEW_ONLY;
    }
    var table = WORDS[what] || {};
    if (st && table[st]) return table[st];
    if (typeof fallback === 'function') return fallback(res);
    if (st === 503) return 'This part needs a database update that hasn\'t been applied yet.';
    if (st === 0) return 'The server didn\'t answer. Check your connection and try again.';
    return said || 'The server refused the change.';
  }

  var api = {
    DEFAULTS: DEFAULTS, KIND_LABELS: KIND_LABELS, STATUS_LABELS: STATUS_LABELS, HIDDEN_WORDS: HIDDEN_WORDS,
    esc: esc, num: num, money: money, moneyWords: moneyWords, parseAmount: parseAmount,
    parseIso: parseIso, daysBetween: daysBetween, dateWords: dateWords, monthLabel: monthLabel, isoToday: isoToday,
    settings: settings, lateness: lateness, endingSoon: endingSoon, daysLeftWords: daysLeftWords,
    groupByProperty: groupByProperty, doorName: doorName,
    ledgerLines: ledgerLines, ledgerSummary: ledgerSummary, ledgerHeadline: ledgerHeadline,
    balanceWords: balanceWords, billableCount: billableCount, billWords: billWords,
    detailText: detailText, refusal: refusal,
  };
  root.FLRentRollLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
