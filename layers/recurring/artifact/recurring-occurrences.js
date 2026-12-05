/* layers/recurring/artifact/recurring-occurrences.js — the done history of a recurring item (W4-11).
   Loaded by index.html as a plain script (window.FLRecurringOccurrences) and by
   tests/w4_11_recurring_occurrences.test.js through require().

   A person marks one occurrence of an item done (shown as "Paid" on a payment item), skipped or
   missed, sees the record, and undoes it. RECORDS ONLY: nothing is paid, drafted or sent; autopay
   stays a label. The server decides every date: the date offered for "Mark done" is the server's
   NEXT date for that row (its calendar projection), never one worked out here.

   Every call goes through window.flApi.callX (the status-carrying call); every id is passed through
   encodeURIComponent; every value that reaches HTML goes through esc(). */
(function (root) {
  'use strict';

  var STATUSES = ['done', 'skipped', 'missed'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var BASE = '/api/recurring';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function isPayment(type) { return String(type == null ? '' : type).trim().toLowerCase() === 'payment'; }

  function statusLabel(status, type) {
    if (status === 'done') return isPayment(type) ? 'Paid' : 'Done';
    if (status === 'skipped') return 'Skipped';
    if (status === 'missed') return 'Missed';
    return '';
  }

  function actionLabel(type) { return isPayment(type) ? 'Mark paid' : 'Mark done'; }

  // "YYYY-MM-DD" (or a longer ISO string) -> "Dec 1, 2026", by hand: no Date object, no time-zone shift.
  function fmtDate(iso) {
    var L = root && root.FLRecurringLogic;
    if (L && typeof L.fmtDate === 'function') return L.fmtDate(String(iso == null ? '' : iso).slice(0, 10));
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso == null ? '' : iso));
    if (!m || +m[2] < 1 || +m[2] > 12) return '';
    return MONTHS[+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1];
  }

  function lastLine(last, type) {
    if (!last || !last.due_date) return '';
    var when = fmtDate(last.due_date);
    if (!when) return '';
    return 'Last: ' + statusLabel(last.status, type) + ' ' + when;
  }

  function historyHtml(list, type, canUndo) {
    if (!list || !list.length) return '<div class="small muted">Nothing recorded yet.</div>';
    return '<table class="rc-hist"><tbody>' + list.map(function (o) {
      return '<tr><td class="small">' + esc(fmtDate(o.due_date)) + '</td>' +
        '<td class="small" style="font-weight:700">' + esc(statusLabel(o.status, type)) + '</td>' +
        '<td class="small muted">' + esc(o.note || '') + '</td>' +
        '<td>' + (canUndo ? '<button type="button" class="rc-del" data-undo="' + esc(o.id) + '">Undo</button>' : '') +
        '</td></tr>';
    }).join('') + '</tbody></table>';
  }

  function classify(res) {
    var api = root && root.flApi;
    if (!res) return 'error';
    if (res.status === 503 || (res.data && res.data.provisioned === false)) return 'not_set_up';
    if (res.status === 403) return 'forbidden';
    if (res.status === 0 && api && typeof api.authed === 'function' && !api.authed()) return 'signed_out';
    if (res.ok) return 'ok';
    return 'error';
  }

  // The server's refusal words (FastAPI's {detail}), as plain text for esc() at the call site.
  function detailOf(res) {
    var d = res && res.data && res.data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d) && d.length && d[0] && typeof d[0].msg === 'string') return d[0].msg;
    return '';
  }

  function call(method, path, body) {
    var api = root && root.flApi;
    if (!api || typeof api.callX !== 'function') return Promise.resolve({ ok: false, status: 0, data: null });
    return Promise.resolve(api.callX(method, path, body)).then(function (r) {
      return r || { ok: false, status: 0, data: null };
    }, function () { return { ok: false, status: 0, data: null }; });
  }

  function itemPath(id) { return BASE + '/' + encodeURIComponent(String(id)) + '/occurrences'; }

  var api = {
    STATUSES: STATUSES, esc: esc, statusLabel: statusLabel, actionLabel: actionLabel, fmtDate: fmtDate,
    lastLine: lastLine, historyHtml: historyHtml, classify: classify, detailOf: detailOf,
    available: function () { return !!(root && root.flApi && typeof root.flApi.callX === 'function'); },
    summary: function () { return call('GET', BASE + '/occurrences/summary'); },
    list: function (id) { return call('GET', itemPath(id)); },
    record: function (id, body) { return call('POST', itemPath(id), body); },
    update: function (id, occId, body) {
      return call('PATCH', itemPath(id) + '/' + encodeURIComponent(String(occId)), body);
    },
    undo: function (id, occId) {
      return call('DELETE', itemPath(id) + '/' + encodeURIComponent(String(occId)));
    }
  };

  root.FLRecurringOccurrences = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
