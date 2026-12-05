/* shared/fl-api-punch.js — the Punch List's API seam (W2-14). Load AFTER shared/fl-api.js.

   window.flPunchTasks talks to /api/punch-tasks through flApi.callX — the one authed fetch path
   (token, refresh, one retry on a 401). Every method resolves to { ok, status, data } and never
   throws; status 0 means no session or no answer.

     list(filters)        GET    /api/punch-tasks?property_id=&status=&priority=&track=&assignee=&overdue=true
     get(id)              GET    /api/punch-tasks/{id}
     create(task)         POST   /api/punch-tasks
     update(id, patch)    PATCH  /api/punch-tasks/{id}
     del(id)              DELETE /api/punch-tasks/{id}

   message(res, verb) turns a refused answer into plain words for the screen ('load', 'add', 'save',
   'done', 'delete'). It reads the status, not the server's wording, except for a 422 (the server
   says which value it would not take, and those sentences are written for people).

   Also exported: TRACKS (value -> label, the board's lassos; matches the API's closed list),
   PRIORITIES, and group(tasks, today) — open tasks first (overdue, then by due date), done tasks
   after (most recently finished first). Pure, so tests/w2_14_punch.test.js can run it in node. */
(function () {
  'use strict';
  if (window.flPunchTasks) return;

  var PATH = '/api/punch-tasks';
  var FILTERS = ['property_id', 'status', 'priority', 'track', 'assignee'];

  var TRACKS = [
    ['admin', 'Administration'], ['it', 'IT & Marketing'], ['build', 'Build, Renovate & Maintenance'],
    ['legal', 'Legal'], ['financial', 'Financial'], ['portfolio', 'Portfolio'], ['market', 'Market & Deals']
  ];
  var PRIORITIES = [['high', 'High'], ['normal', 'Normal'], ['low', 'Low']];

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
    if (filters.overdue === true) q.push('overdue=true');
    return q.length ? '?' + q.join('&') : '';
  }

  function one(id) { return PATH + '/' + encodeURIComponent(id); }

  function signedIn() { return !!(window.flApi && window.flApi.authed && window.flApi.authed()); }

  function detailText(data) {
    if (!data) return '';
    var d = data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d) && d.length && d[0] && typeof d[0].msg === 'string') {
      return d[0].msg.replace(/^Value error, /, '');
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
    load: "You don't have access to these tasks.",
    add: "You can see this company's tasks but not add to them. Ask the account owner for edit access.",
    save: "Only the person who added this task can change it. If it's assigned to you, you can still mark it done.",
    done: "Only the person who added this task, or the person it's assigned to, can mark it done.",
    'delete': 'Only the person who added this task can delete it.'
  };

  function message(res, verb) {
    var st = res ? res.status : 0;
    var data = res ? res.data : null;
    if (st === 0) {
      return signedIn() ? "Couldn't reach the server. Check your connection and try again."
                        : 'You are signed out. Sign in again, then try once more.';
    }
    if (st === 401) return 'Your session ended. Sign in again, then try once more.';
    if (st === 403) return FORBIDDEN[verb] || FORBIDDEN.save;
    if (st === 404) {
      return verb === 'add' ? "That company or property isn't one you can add tasks to."
                            : 'That task is gone — it may have been deleted. Reload to see the current list.';
    }
    if (st === 422) return sentence(detailText(data)) || "Some of what you entered wasn't accepted. Check it and try again.";
    if (st === 503 && data && data.error === 'database_update_needed') {
      return 'This needs a database update that has not been applied yet. Nothing was changed.';
    }
    return 'Something went wrong on the server. Reload to check the list, then try again.';
  }

  function dayKey(d) { return d ? String(d).slice(0, 10) : ''; }

  function isOverdue(t, today) {
    return !!(t && t.status !== 'done' && t.due_date && dayKey(t.due_date) < today);
  }

  function group(tasks, today) {
    var open = [], done = [];
    (tasks || []).forEach(function (t) { (t && t.status === 'done' ? done : open).push(t); });
    open.sort(function (a, b) {
      var ao = isOverdue(a, today) ? 0 : 1, bo = isOverdue(b, today) ? 0 : 1;
      if (ao !== bo) return ao - bo;
      var ad = dayKey(a.due_date) || '9999', bd = dayKey(b.due_date) || '9999';
      if (ad !== bd) return ad < bd ? -1 : 1;
      var rank = { high: 0, normal: 1, low: 2 };
      var ap = rank[a.priority] === undefined ? 3 : rank[a.priority];
      var bp = rank[b.priority] === undefined ? 3 : rank[b.priority];
      return ap - bp;
    });
    done.sort(function (a, b) {
      var ac = a.completed_at || '', bc = b.completed_at || '';
      return ac === bc ? 0 : (ac < bc ? 1 : -1);
    });
    return { open: open, done: done };
  }

  window.flPunchTasks = {
    list: function (filters) { return call('GET', PATH + query(filters)); },
    get: function (id) { return call('GET', one(id)); },
    create: function (task) { return call('POST', PATH, task); },
    update: function (id, patch) { return call('PATCH', one(id), patch); },
    del: function (id) { return call('DELETE', one(id)); },
    message: message,
    query: query,
    group: group,
    isOverdue: isOverdue,
    TRACKS: TRACKS,
    PRIORITIES: PRIORITIES
  };
})();
