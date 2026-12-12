/* ════════════════════════════════════════════════════════════════
   fl-api-calendar.js — the Calendar screen's API seam (W2-13).

   Lives at shared/fl-api-calendar.js and is in the service worker's precache list (sw.js ASSETS).
   Load it AFTER shared/fl-api.js. Every call is STATUS-CARRYING through flApi.callX
   ({ok, status, data}, never throws); no token handling here, the shared helper owns that.

     flCalendar.deadlines()              GET    /api/deadlines
     flCalendar.updateDeadline(id, p)    PATCH  /api/deadlines/{id}          (a person's own row)
     flCalendar.markDone(id, iso)        PATCH  /api/deadlines/{id}  {completed_at: iso}
     flCalendar.reopen(id)               PATCH  /api/deadlines/{id}  {completed_at: null}
     flCalendar.events()                 GET    /api/calendar/events          (FL appointments)
     flCalendar.updateEvent(id, p)       PATCH  /api/calendar/events/{id}
     flCalendar.cancelEvent(id)          POST   /api/calendar/events/{id}/cancel
     flCalendar.pending()                GET    /api/calendar/pending         (every status)
     flCalendar.propose(body)            POST   /api/calendar/propose         (a draft only)
     flCalendar.approve(id)              POST   /api/calendar/pending/{id}/approve
     flCalendar.reject(id)               POST   /api/calendar/pending/{id}/reject
     flCalendar.reconcile(id)            POST   /api/calendar/pending/{id}/reconcile  (W5-07: check Google for a
                                                 Google draft whose add was interrupted; never creates anything)
     flCalendar.writeState()             GET    /api/connections/status       (read only: the calendar_write_enabled
                                                 switch and the Google grant, for the words on a Google draft)
     flCalendar.feedStatus()             GET    /api/calendar/feed            (owner only)
     flCalendar.feedMint()               POST   /api/calendar/feed            (owner; rotates)
     flCalendar.feedRevoke()             DELETE /api/calendar/feed            (owner)

   Nothing here reaches outside Foundation Layer. Approving a draft whose target is Google stays
   behind the server's calendar_write_enabled switch (off by default); the server answers 503 and
   the screen says it is not turned on yet. The phone link (feed) publishes FL's own calendar; the
   link is shown once when it is made and is never stored by the board.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  function callX(method, path, body) {
    var a = root.flApi;
    if (!a || !a.callX) return Promise.resolve({ ok: false, status: 0, data: null });
    return a.callX(method, path, body);
  }
  function id(x) { return encodeURIComponent(String(x == null ? '' : x)); }

  var flCalendar = {
    deadlines: function () { return callX('GET', '/api/deadlines'); },
    updateDeadline: function (d, patch) { return callX('PATCH', '/api/deadlines/' + id(d), patch || {}); },
    markDone: function (d, iso) { return callX('PATCH', '/api/deadlines/' + id(d), { completed_at: iso || new Date().toISOString() }); },
    reopen: function (d) { return callX('PATCH', '/api/deadlines/' + id(d), { completed_at: null }); },
    events: function () { return callX('GET', '/api/calendar/events'); },
    updateEvent: function (e, patch) { return callX('PATCH', '/api/calendar/events/' + id(e), patch || {}); },
    cancelEvent: function (e) { return callX('POST', '/api/calendar/events/' + id(e) + '/cancel'); },
    pending: function () { return callX('GET', '/api/calendar/pending'); },
    propose: function (body) { return callX('POST', '/api/calendar/propose', body); },
    approve: function (p) { return callX('POST', '/api/calendar/pending/' + id(p) + '/approve'); },
    reject: function (p) { return callX('POST', '/api/calendar/pending/' + id(p) + '/reject'); },
    reconcile: function (p) { return callX('POST', '/api/calendar/pending/' + id(p) + '/reconcile'); },
    writeState: function () { return callX('GET', '/api/connections/status'); },
    feedStatus: function () { return callX('GET', '/api/calendar/feed'); },
    feedMint: function () { return callX('POST', '/api/calendar/feed'); },
    feedRevoke: function () { return callX('DELETE', '/api/calendar/feed'); }
  };
  if (!root.flCalendar) root.flCalendar = flCalendar;
  if (typeof module !== 'undefined' && module.exports) module.exports = flCalendar;
})(typeof window !== 'undefined' ? window : globalThis);
