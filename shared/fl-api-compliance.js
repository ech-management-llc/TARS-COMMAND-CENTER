/* ════════════════════════════════════════════════════════════════
   fl-api-compliance.js — the Compliance tile's API client and screen logic (W2-24).
   Lives at shared/fl-api-compliance.js and is in the service worker's precache list (sw.js).

   window.flCompliance  the /api/compliance client, STATUS-CARRYING: every method resolves to
                        { ok, status, data } (flApi.callX) so the screen can tell "signed out" (0
                        with no session) from "not allowed" (403), "gone" (404), "a value the server
                        will not take" (422) and "server trouble" (5xx). Never throws.
   window.FLCompliance  pure logic the page and tests/w2_24_compliance.test.js share: the
                        five-character escaper, plain words for kinds and statuses, the due-state
                        of one item, the KPI counts, the renewal words, the form -> payload step,
                        and the error words.

   Renewals ride the item's details (the API's option A): details.renews_every_months (1..120)
   and details.remind_days_before (0..365, how early an item counts as "due soon"; 30 when not
   set). Marking a renewing item done makes the API create the next one.

   All calls go through shared/fl-api.js (flApi.callX): no token handling here.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var DEFAULT_REMIND_DAYS = 30;
  var RENEW_MAX = 120, REMIND_MAX = 365;
  var KINDS = [
    ['permit', 'Permit'], ['inspection', 'Inspection'], ['license', 'License'],
    ['registration', 'Registration'], ['other', 'Other']
  ];
  // the API's statuses, in the owner's words ('satisfied' reads as Done)
  var STATUSES = [['open', 'Open'], ['satisfied', 'Done'], ['expired', 'Expired']];
  // the order rows are listed in: what needs attention first
  var STATE_ORDER = ['overdue', 'expired', 'due_soon', 'current', 'no_date', 'done'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function word(pairs, v) {
    for (var i = 0; i < pairs.length; i++) if (pairs[i][0] === v) return pairs[i][1];
    return v ? String(v) : '';
  }
  function kindWord(k) { return k ? word(KINDS, k) : 'Not set'; }
  function statusWord(s) { return word(STATUSES, s || 'open'); }

  // 'YYYY-MM-DD' -> whole days since 1970 (UTC, so a clock change never shifts a day); NaN if bad
  function dayNum(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
    if (!m) return NaN;
    return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
  }
  function todayStr(d) {
    d = d || new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function remindDays(item) {
    var v = item && item.details && item.details.remind_days_before;
    return (typeof v === 'number' && isFinite(v) && v >= 0) ? Math.floor(v) : DEFAULT_REMIND_DAYS;
  }
  function renewMonths(item) {
    var v = item && item.details && item.details.renews_every_months;
    return (typeof v === 'number' && isFinite(v) && v >= 1) ? Math.floor(v) : null;
  }

  /* The due-state of one item on `today` ('YYYY-MM-DD'):
       done      marked satisfied
       expired   marked expired
       no_date   open with no due date
       overdue   open and the due date has passed
       due_soon  open and inside its reminder window (remind_days_before, default 30)
       current   open and not yet in the window */
  function classify(item, today) {
    var st = (item && item.status) || 'open';
    if (st === 'satisfied') return 'done';
    if (st === 'expired') return 'expired';
    var due = dayNum(item && item.due_date);
    if (isNaN(due)) return 'no_date';
    var t = dayNum(today || todayStr());
    if (due < t) return 'overdue';
    if (due - remindDays(item) <= t) return 'due_soon';
    return 'current';
  }

  function plural(n, one) { return n + ' ' + one + (n === 1 ? '' : 's'); }

  // plain words for an item's due-state
  function stateWords(item, today) {
    var s = classify(item, today);
    if (s === 'done') return 'Done';
    if (s === 'expired') return 'Expired';
    if (s === 'no_date') return 'No due date';
    var d = dayNum(item.due_date) - dayNum(today || todayStr());
    if (s === 'overdue') return 'Overdue by ' + plural(-d, 'day');
    if (d === 0) return 'Due today';
    return 'Due in ' + plural(d, 'day');
  }

  function kpis(items, today) {
    var out = { total: 0, current: 0, due_soon: 0, overdue: 0, expired: 0, done: 0, no_date: 0 };
    (items || []).forEach(function (it) { out.total++; out[classify(it, today)]++; });
    return out;
  }

  function sortItems(items, today) {
    return (items || []).slice().sort(function (a, b) {
      var sa = STATE_ORDER.indexOf(classify(a, today)), sb = STATE_ORDER.indexOf(classify(b, today));
      if (sa !== sb) return sa - sb;
      var da = dayNum(a.due_date), db = dayNum(b.due_date);
      if (isNaN(da) !== isNaN(db)) return isNaN(da) ? 1 : -1;
      if (da !== db) return da - db;
      return String(a.item || '').localeCompare(String(b.item || ''));
    });
  }

  function renewalWords(item) {
    var m = renewMonths(item);
    if (!m) return 'Does not repeat';
    if (m === 12) return 'Every year';
    if (m % 12 === 0) return 'Every ' + (m / 12) + ' years';
    return m === 1 ? 'Every month' : 'Every ' + m + ' months';
  }

  function wholeIn(raw, low, high) {
    var s = String(raw == null ? '' : raw).trim();
    if (s === '') return { blank: true };
    if (!/^\d+$/.test(s)) return { bad: true };
    var n = parseInt(s, 10);
    return (n < low || n > high) ? { bad: true } : { value: n };
  }

  /* The add/edit form -> the API payload. `form` holds the raw field strings
     {item, kind, property_id, entity_code, due_date, status, notes, renews_every_months,
     remind_days_before}; `stored` is the item's current details when editing (every other key in
     it is kept, so the server's renewal links survive an edit). `editing` sends explicit nulls for
     cleared fields; a new item leaves them out. `before` is the item as stored when editing: the
     property and company are sent ONLY when the form's value differs from it, so an edit that
     leaves those pickers alone can never move the item (a picker whose list failed to load, or
     that lacks the stored value, must not read as "cleared"). Returns {payload} or {error}. */
  function buildPayload(form, stored, editing, before) {
    form = form || {};
    var item = String(form.item || '').trim();
    if (!item) return { error: 'Give the item a name (for example "Rental registration").' };
    var renew = wholeIn(form.renews_every_months, 1, RENEW_MAX);
    if (renew.bad) return { error: 'Repeats every: enter whole months from 1 to ' + RENEW_MAX + ', or leave it blank.' };
    var remind = wholeIn(form.remind_days_before, 0, REMIND_MAX);
    if (remind.bad) return { error: 'Remind me: enter whole days from 0 to ' + REMIND_MAX + ', or leave it blank.' };
    var due = String(form.due_date || '').trim();
    if (due && isNaN(dayNum(due))) return { error: 'The due date is not a date.' };

    var details = {};
    if (stored && typeof stored === 'object') Object.keys(stored).forEach(function (k) { details[k] = stored[k]; });
    delete details.renews_every_months; delete details.remind_days_before;
    if (!renew.blank) details.renews_every_months = renew.value;
    if (!remind.blank) details.remind_days_before = remind.value;

    var payload = { item: item, status: form.status || 'open' };
    function opt(key, v) {
      v = String(v == null ? '' : v).trim();
      if (v) payload[key] = v;
      else if (editing) payload[key] = null;
    }
    function parent(key, v) {
      if (editing && before && String(v == null ? '' : v).trim() === String(before[key] == null ? '' : before[key])) return;
      opt(key, v);
    }
    opt('kind', form.kind);
    parent('property_id', form.property_id);
    parent('entity_code', form.entity_code);
    opt('due_date', due);
    opt('notes', form.notes);
    if (Object.keys(details).length) payload.details = details;
    else if (editing && stored) payload.details = null;
    return { payload: payload };
  }

  /* The <option>s of a property or company picker, escaped. `rows` is the loaded list, or null when
     the list could not be loaded; `cfg` = {value(row), label(row), blank, current, kept, failed}.
     The stored value (`current`) is always an option, selected, even when the list does not hold
     it (a property outside the caller's list) or did not load, so the picker shows the item's real
     link instead of silently reading as "none". When the list failed only the stored value (or a
     "could not load" line) is offered; the page disables that picker. */
  function pickerOptions(rows, cfg) {
    var cur = String(cfg.current == null ? '' : cfg.current), seen = false, out = [];
    function o(v, label, sel) { return '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(label) + '</option>'; }
    if (rows) {
      out.push(o('', cfg.blank, !cur));
      rows.forEach(function (r) {
        var v = String(cfg.value(r) == null ? '' : cfg.value(r));
        if (v === cur && cur) seen = true;
        out.push(o(v, cfg.label(r), v === cur && !!cur));
      });
    }
    if (cur && !seen) out.push(o(cur, cfg.kept, true));
    if (!rows && !cur) out.push(o('', cfg.failed, true));
    return out.join('');
  }

  function detailText(data) {
    var d = data && data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d) && d.length && d[0] && d[0].msg) return String(d[0].msg).replace(/^Value error, /, '');
    return '';
  }

  /* Plain words for a failed call. `res` is {ok, status, data}; `authed` says whether a session is
     still held; `what` names the act ("save", "delete", "change the status"). */
  function errorWords(res, authed, what) {
    var st = res ? res.status : 0, d = detailText(res && res.data);
    what = what || 'save';
    if (st === 0) return authed ? 'Could not reach the server. Nothing was changed. Check your connection and try again.'
      : 'Your session ended. Sign in again, then try again. Nothing was changed.';
    if (st === 401) return 'Your session ended. Sign in again, then try again. Nothing was changed.';
    if (st === 403) return 'You can see this item but cannot ' + what + ' it. Ask the owner of this account for edit access.' + (d ? ' (' + d + ')' : '');
    if (st === 404) return 'That item is no longer there, or you no longer have access to it. Reload the list.';
    if (st === 422) return 'The server did not accept that' + (d ? ': ' + d : '.');
    if (st === 503) return 'The server is not ready for this yet (a database update or the database itself). Nothing was changed. Try again later.';
    return 'The server had a problem. Nothing was changed. Try again in a minute.';
  }

  root.FLCompliance = {
    DEFAULT_REMIND_DAYS: DEFAULT_REMIND_DAYS, KINDS: KINDS, STATUSES: STATUSES,
    esc: esc, kindWord: kindWord, statusWord: statusWord, dayNum: dayNum, todayStr: todayStr,
    classify: classify, stateWords: stateWords, kpis: kpis, sortItems: sortItems,
    renewMonths: renewMonths, remindDays: remindDays, renewalWords: renewalWords,
    buildPayload: buildPayload, pickerOptions: pickerOptions, errorWords: errorWords
  };

  // ── the API client ──────────────────────────────────────────────────────────
  function callX(method, path, body) {
    if (!root.flApi || !root.flApi.callX) return Promise.resolve({ ok: false, status: 0, data: null });
    return root.flApi.callX(method, path, body);
  }
  function idPath(id) { return '/api/compliance/' + encodeURIComponent(id); }

  root.flCompliance = {
    list: function (filters) {
      filters = filters || {};
      var q = [];
      if (filters.property_id) q.push('property_id=' + encodeURIComponent(filters.property_id));
      if (filters.status) q.push('status=' + encodeURIComponent(filters.status));
      return callX('GET', '/api/compliance' + (q.length ? '?' + q.join('&') : ''));
    },
    get: function (id) { return callX('GET', idPath(id)); },
    create: function (item) { return callX('POST', '/api/compliance', item); },
    update: function (id, patch) { return callX('PATCH', idPath(id), patch); },
    del: function (id) { return callX('DELETE', idPath(id)); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
