/* ════════════════════════════════════════════════════════════════
   fl-api-payables.js — the Vendors & Payables client (W2-20).

   Load AFTER shared/fl-api.js. Every call goes through flApi.callX (the one token + refresh seam)
   and resolves to { ok, status, data } — never throws — so the screen can tell "not allowed" (403),
   "not there" (404), "the server refused this value" (422, data.detail says why), "needs a database
   update" (503) and "no answer / signed out" (0) apart.

     flPayables.list({status, property_id, work_order_id})   GET    /api/payables
     flPayables.get(id)                                       GET    /api/payables/{id}
     flPayables.create(bill)                                  POST   /api/payables
     flPayables.update(id, patch)                             PATCH  /api/payables/{id}
     flPayables.del(id)                                       DELETE /api/payables/{id}
     flPayables.summary({entity_code, property_id, as_of})    GET    /api/payables/summary

   Plus the screen's pure rules, here so they are tested without a browser (tests/w2_20_payables.test.js):
   the amount words ("withheld" is never "$0"), the due state, the paid-from account, the payloads for
   add / edit / mark paid / void / reopen, the filters, and the plain words for a refused call.

   EDITS SEND ONLY WHAT CHANGED (fix round 1, C-1). A picker cannot show a record the person cannot
   see (another member's private vendor, a company not granted to them, a list that failed to load),
   so its value reads blank even though the bill points somewhere. buildBill and markPaidPatch
   therefore compare the form with the values it was OPENED with, never with the stored bill, and
   leave out every field the person did not touch — a notes-only edit can never unlink a vendor.

   The paid-from account is set only through the top-level paid_from_account_id, which the server
   checks (a bank account the caller can see). The server owns any copy inside details.

   ★ MARK PAID IS A RECORD. It writes status 'paid', the date, and (optionally) the account the owner
   says it came from. Nothing here pays anyone, moves money or talks to a bank.
   ════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.flPayables) return;

  var STATUSES = ['unpaid', 'paid', 'void'];
  var MAX_AMOUNT = 999999999999.99;       // the column's limit (NUMERIC(14,2)); larger is refused
  var PAID_FROM = 'paid_from_account_id';
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function api() { return window.flApi && window.flApi.callX ? window.flApi : null; }
  function x(method, path, body) {
    var a = api();
    if (!a) return Promise.resolve({ ok: false, status: 0, data: null });
    return Promise.resolve(a.callX(method, path, body)).catch(function () {
      return { ok: false, status: 0, data: null };
    });
  }
  function qs(params, keys) {
    var q = [];
    keys.forEach(function (k) {
      var v = params && params[k];
      if (v !== undefined && v !== null && v !== '') q.push(k + '=' + encodeURIComponent(v));
    });
    return q.length ? '?' + q.join('&') : '';
  }
  function idPath(id) { return '/api/payables/' + encodeURIComponent(id); }

  // ── the client ─────────────────────────────────────────────────────────────────────────────
  function list(filters) { return x('GET', '/api/payables' + qs(filters, ['status', 'property_id', 'work_order_id'])); }
  function get(id) { return x('GET', idPath(id)); }
  function create(bill) { return x('POST', '/api/payables', bill); }
  function update(id, patch) { return x('PATCH', idPath(id), patch); }
  function del(id) { return x('DELETE', idPath(id)); }
  function summary(opts) { return x('GET', '/api/payables/summary' + qs(opts, ['entity_code', 'property_id', 'as_of'])); }

  // ── pure rules ─────────────────────────────────────────────────────────────────────────────
  function isUuid(v) { return typeof v === 'string' && UUID_RE.test(v); }

  function money(n) {
    var v = Number(n);
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // The words for one bill's amount. `visible` is the summary's amounts_visible: true, false, or
  // null when it could not be read. A missing amount is never shown as $0.
  function amountText(amount, visible) {
    if (visible === false) return 'withheld';
    if (amount === null || amount === undefined || amount === '') return visible === true ? 'not known yet' : 'not shown';
    if (!isFinite(Number(amount))) return 'not shown';
    return money(amount);
  }

  // The words for one summary bucket {count, total, unknown_amount}.
  function bucketText(b, visible) {
    if (!b) return 'not available';
    if (visible === false) return 'withheld';
    if (!b.count) return money(0);
    if (b.total === null || b.total === undefined) return 'amount not known yet';
    var unknown = b.unknown_amount || 0;
    return money(b.total) + (unknown ? ' + ' + unknown + ' without an amount' : '');
  }

  function isoDay(d) {
    if (typeof d === 'string') return d.slice(0, 10);
    var dt = d instanceof Date ? d : new Date();
    var m = dt.getMonth() + 1, day = dt.getDate();
    return dt.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }
  function addDays(iso, n) {
    var p = iso.split('-');
    var dt = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
    return dt.toISOString().slice(0, 10);
  }

  // 'paid' | 'void' | 'overdue' | 'due-soon' (today .. today+7) | 'upcoming' | 'no-date'
  function dueState(row, today, days) {
    var st = row && row.status;
    if (st === 'paid' || st === 'void') return st;
    var due = row && row.due_date ? String(row.due_date).slice(0, 10) : '';
    if (!due) return 'no-date';
    var t = isoDay(today);
    if (due < t) return 'overdue';
    if (due <= addDays(t, days === undefined ? 7 : days)) return 'due-soon';
    return 'upcoming';
  }

  // The account a bill was paid from (the server's top-level field; the details fallback only
  // reads an older answer and is never written from here).
  function paidFromOf(row) {
    if (!row) return null;
    if (isUuid(row[PAID_FROM])) return row[PAID_FROM];
    var d = row.details;
    if (d && typeof d === 'object' && isUuid(d[PAID_FROM])) return d[PAID_FROM];
    return null;
  }

  // A bank-account record's label for the screen: its name and the last four only.
  function accountLabel(rec) {
    if (!rec) return '';
    var d = rec.details && typeof rec.details === 'object' ? rec.details : {};
    var last4 = String(d.last4 || d.bk_last4 || '').replace(/[^0-9]/g, '');
    last4 = last4.length === 4 ? last4 : '';
    var name = rec.label || 'Bank account';
    return last4 ? name + ' ··' + last4 : name;
  }

  function text(v) { return String(v === undefined || v === null ? '' : v).trim(); }

  // Turn the add/edit form into a request body. `form` holds strings as typed; `existing` is the
  // bill being edited (null for a new one); `opened` is the form as it read when the edit opened.
  // With `opened`, a field is sent only when the person changed it (blanked = null). Without it,
  // a field is compared with the stored bill. Returns {ok, body} or {ok:false, error}.
  function buildBill(form, existing, opened) {
    form = form || {};
    var item = String(form.item || '').trim();
    if (!item) return { ok: false, error: 'Say what the bill is for.' };
    var body = { item: item };
    var raw = String(form.amount === undefined || form.amount === null ? '' : form.amount).trim().replace(/[$,\s]/g, '');
    if (form.keepAmount) {
      // the amount is hidden from this person: leave it exactly as stored (never send a blank)
    } else if (raw === '') {
      if (existing) body.amount = null;            // edit: clearing it means "not known yet"
    } else {
      var n = Number(raw);
      if (!isFinite(n)) return { ok: false, error: 'The amount must be a number, like 1250.00.' };
      if (n < 0) return { ok: false, error: 'The amount cannot be below zero.' };
      if (n > MAX_AMOUNT) return { ok: false, error: 'That amount is too large to store.' };
      body.amount = Math.round(n * 100) / 100;
    }
    var fields = ['due_date', 'entity_code', 'property_id', 'vendor_id', 'work_order_id', 'notes'];
    fields.forEach(function (k) {
      var v = text(form[k]);
      if (existing && opened) {
        if (v === text(opened[k])) return;          // untouched: the stored value stays as it is
        body[k] = v || null;
      } else if (v) body[k] = v;
      else if (existing && existing[k] !== null && existing[k] !== undefined && existing[k] !== '') body[k] = null;
    });
    return { ok: true, body: body };
  }

  // Mark paid: a record of the date (and, if given, the account). Never a payment. `opened` is the
  // account picker's value when the panel opened: the account is sent only when it changed from
  // that (so an account the picker cannot list is never erased). Without `opened`, it is compared
  // with the bill's recorded account.
  function markPaidPatch(row, paidDate, account, opened) {
    var day = String(paidDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, error: 'Pick the date it was paid.' };
    account = text(account);
    if (account && !isUuid(account)) return { ok: false, error: 'Pick an account from the list.' };
    var body = { status: 'paid', paid_date: day };
    var before = opened === undefined || opened === null ? (paidFromOf(row) || '') : text(opened);
    if (account !== before) body[PAID_FROM] = account || null;
    return { ok: true, body: body };
  }
  function voidPatch() { return { status: 'void' }; }
  // Reopen: back to unpaid, so the paid date and the account it was paid from are cleared (the
  // server clears the account on 'unpaid' too, for a reader who cannot see it).
  function reopenPatch(row) {
    var body = { status: 'unpaid', paid_date: null };
    if (paidFromOf(row)) body[PAID_FROM] = null;
    return body;
  }

  // filters: {status: 'unpaid'|'paid'|'void'|'all', due: ''|'overdue'|'due-soon', entity: code or
  // '(none)', vendor: id, q: text}. `names` maps vendor ids to names for the text search.
  function filterRows(rows, f, today, names) {
    f = f || {};
    var q = String(f.q || '').trim().toLowerCase();
    return (rows || []).filter(function (r) {
      if (f.status && f.status !== 'all' && r.status !== f.status) return false;
      if (f.due && dueState(r, today) !== f.due) return false;
      if (f.entity === '(none)' && r.entity_code) return false;
      if (f.entity && f.entity !== '(none)' && r.entity_code !== f.entity) return false;
      if (f.vendor && r.vendor_id !== f.vendor) return false;
      if (q) {
        var hay = [r.item, r.notes, r.entity_code, names && r.vendor_id ? names[r.vendor_id] : '']
          .join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  // Plain words for a refused call (r = {ok, status, data}).
  function problemText(r, doing) {
    var what = doing || 'do that';
    if (!r) return 'Could not ' + what + ' — no answer from the server. Try again.';
    var detail = r.data && typeof r.data.detail === 'string' ? r.data.detail : '';
    if (r.status === 0) return 'Could not ' + what + ' — you may be signed out or offline. Sign in and try again.';
    if (r.status === 401) return 'Your session expired. Sign in again, then retry.';
    if (r.status === 403) return 'You can see this bill but you are not allowed to ' + what + '.';
    if (r.status === 404) return 'That bill (or something it points to) was not found. Reload and try again.';
    if (r.status === 422 || r.status === 409) return 'Not saved: ' + (detail || 'the server refused one of the values.');
    if (r.status === 503) return 'This needs a database update that has not been applied yet. Nothing was changed.';
    return 'Could not ' + what + ' just now (error ' + r.status + '). Try again later.';
  }

  window.flPayables = {
    list: list, get: get, create: create, update: update, del: del, summary: summary,
    STATUSES: STATUSES, PAID_FROM: PAID_FROM,
    isUuid: isUuid, money: money, amountText: amountText, bucketText: bucketText,
    isoDay: isoDay, addDays: addDays, dueState: dueState, paidFromOf: paidFromOf,
    accountLabel: accountLabel, buildBill: buildBill,
    markPaidPatch: markPaidPatch, voidPatch: voidPatch, reopenPatch: reopenPatch,
    filterRows: filterRows, problemText: problemText,
  };
})();
