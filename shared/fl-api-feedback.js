/* shared/fl-api-feedback.js — the Feedback screen's API seam (W2-38). Load AFTER shared/fl-api.js.

   window.flFeedbackX talks to /api/feedback through flApi.callX — the one authed fetch path (token,
   refresh, one retry on a 401). Every method resolves to { ok, status, data } and never throws; status 0
   means no session or no answer. (window.flFeedback in fl-api.js stays as it is: the Report-an-issue
   control files through it.)

     list(filters)          GET   /api/feedback?status=&severity=&limit=&before=&before_id=&tenant_id=
                            (before + before_id = created_at and id of the last row shown: the next older page)
     summary()              GET   /api/feedback/summary   -> {scope, total, new, triaged, closed, blockers_open}
     setStatus(id, status)  PATCH /api/feedback/{id}      (the Foundation Layer team only; others get 403)
     promote(id, body)      POST  /api/feedback/{id}/promote -> {feedback, punch_task, link_saved, detail}

   Pure helpers (tests/w2_38_feedback.test.js runs them in node):
     query(filters)         the query string for list()
     VIEWS                  the screen's filter tabs: [key, label, filters]
     isTriager(me)          true when GET /api/me says role 'genesis' (the Foundation Layer seat)
     message(res, verb)     a refused answer in plain words ('load', 'status', 'promote')
     severityLabel(s), statusLabel(s)   plain words for the stored codes */
(function () {
  'use strict';
  if (window.flFeedbackX) return;

  var PATH = '/api/feedback';
  var FILTERS = ['status', 'severity', 'limit', 'before', 'before_id', 'tenant_id'];

  var VIEWS = [
    ['all', 'All', {}],
    ['new', 'New', { status: 'new' }],
    ['blockers', 'Blockers', { severity: 'blocker' }],
    ['triaged', 'Being worked', { status: 'triaged' }],
    ['closed', 'Closed', { status: 'closed' }]
  ];

  var SEVERITY = { blocker: 'Blocker', bug: 'Bug', confusing: 'Confusing', idea: 'Idea' };
  var STATUS = { 'new': 'New', triaged: 'Being worked', closed: 'Closed' };

  function call(method, path, body) {
    var api = window.flApi;
    if (!api || typeof api.callX !== 'function') return Promise.resolve({ ok: false, status: 0, data: null });
    return api.callX(method, path, body);
  }

  function query(filters) {
    filters = filters || {};
    var q = [];
    FILTERS.forEach(function (k) {
      var v = filters[k];
      if (v !== undefined && v !== null && v !== '') q.push(k + '=' + encodeURIComponent(v));
    });
    return q.length ? '?' + q.join('&') : '';
  }

  function one(id) { return PATH + '/' + encodeURIComponent(id); }

  function isTriager(me) {
    return !!(me && me.ok && me.data && me.data.role === 'genesis');
  }

  function signedIn() { return !!(window.flApi && window.flApi.authed && window.flApi.authed()); }

  function detailText(data) {
    if (!data) return '';
    var d = data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d) && d.length && d[0] && typeof d[0].msg === 'string') return d[0].msg.replace(/^Value error, /, '');
    return '';
  }

  var FORBIDDEN = {
    load: "You don't have access to these reports.",
    status: 'Only the Foundation Layer team can change a report’s status.',
    promote: 'Only the Foundation Layer team can turn a report into a punch task.'
  };

  function message(res, verb) {
    var st = res ? res.status : 0;
    if (st === 0) {
      return signedIn() ? "Couldn't reach the server. Check your connection and try again."
                        : 'You are signed out. Sign in again, then try once more.';
    }
    if (st === 401) return 'Your session ended. Sign in again, then try once more.';
    if (st === 403) return FORBIDDEN[verb] || FORBIDDEN.load;
    if (st === 404) return 'That report is gone, or it is not one you can see. Reload to see the current list.';
    if (st === 409) return detailText(res.data) || 'That was already done. Reload to see the current list.';
    if (st === 422) return 'That choice was not accepted. Reload and try again.';
    if (st === 503) return 'This needs a database update that has not been applied yet. Nothing was changed.';
    return 'Something went wrong on the server. Reload to check the list, then try again.';
  }

  function severityLabel(s) { return SEVERITY[s] || (s ? String(s) : 'Bug'); }
  function statusLabel(s) { return STATUS[s] || (s ? String(s) : 'New'); }

  window.flFeedbackX = {
    list: function (filters) { return call('GET', PATH + query(filters)); },
    summary: function () { return call('GET', PATH + '/summary'); },
    setStatus: function (id, status) { return call('PATCH', one(id), { status: status }); },
    promote: function (id, body) { return call('POST', one(id) + '/promote', body || {}); },
    query: query,
    VIEWS: VIEWS,
    isTriager: isTriager,
    message: message,
    severityLabel: severityLabel,
    statusLabel: statusLabel
  };
})();
