/* payroll-api.js — the Payroll & Checks screen's calls to the FL API (W5-14).

   Every call goes through the shared, status-carrying flApi.callX ({ok, status, data}; never throws), so no
   token is handled here and no fetch is hand-rolled. The step-up token comes from the shared helper's
   existing step-up call (flDocuments.stepUp, POST /api/documents/sensitive/step-up).

     W4-13 (records):   GET /api/payroll/status, /templates (GET POST PATCH DELETE), /checks (GET POST),
                        /checks/batch, /checks/{id}/void | mark-printed | mark-cleared, /summary
     W5-14 (printing):  GET /api/payroll/print/status, GET /templates/{id}/alignment,
                        POST /checks/{id}/print, POST /checks/print-batch
     Records:           GET /api/admin-records?kind=bank_account | vendor | employee | personal_info,
                        GET /api/admin-records/kinds

   Nothing here pays anyone, and nothing is written to browser storage.

   UMD: window.FLPayrollApi in the page, module.exports under node. */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.FLPayrollApi = api;
})(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict';

  var P = '/api/payroll';
  var PAYEE_KINDS = ['vendor', 'employee', 'personal_info'];
  var NONE = { ok: false, status: 0, data: null };

  function call(method, path, body) {
    var a = root && root.flApi;
    if (!a || typeof a.callX !== 'function') return Promise.resolve(NONE);
    return Promise.resolve()
      .then(function () { return body === undefined ? a.callX(method, path) : a.callX(method, path, body); })
      .then(function (r) { return r || NONE; }, function () { return NONE; });
  }
  function id(x) { return encodeURIComponent(String(x)); }
  function qs(pairs) {
    var out = [];
    Object.keys(pairs).forEach(function (k) {
      if (pairs[k] !== undefined && pairs[k] !== null && pairs[k] !== '') out.push(k + '=' + encodeURIComponent(pairs[k]));
    });
    return out.length ? '?' + out.join('&') : '';
  }

  function status() {
    return Promise.all([call('GET', P + '/status'), call('GET', P + '/print/status')])
      .then(function (r) { return { records: r[0], printing: r[1] }; });
  }

  function templates(includeArchived) {
    return call('GET', P + '/templates' + (includeArchived ? '?include_archived=true' : ''));
  }
  function createTemplate(body) { return call('POST', P + '/templates', body); }
  function updateTemplate(tid, patch) { return call('PATCH', P + '/templates/' + id(tid), patch); }
  function archiveTemplate(tid) { return call('DELETE', P + '/templates/' + id(tid)); }

  function bankAccounts() { return call('GET', '/api/admin-records?kind=bank_account'); }

  // The records a check can be written to: the payee kinds this server knows (GET /kinds), merged.
  function payees() {
    return call('GET', '/api/admin-records/kinds').then(function (k) {
      if (!k.ok) return k;
      var known = {};
      ((k.data && k.data.kinds) || []).forEach(function (row) {
        if (row && row.kind && row.readable !== false) known[row.kind] = true;
      });
      var kinds = PAYEE_KINDS.filter(function (x) { return known[x]; });
      return Promise.all(kinds.map(function (kind) {
        return call('GET', '/api/admin-records?kind=' + encodeURIComponent(kind));
      })).then(function (lists) {
        var out = [], bad = null;
        lists.forEach(function (r, i) {
          if (!r.ok) { bad = bad || r; return; }
          (Array.isArray(r.data) ? r.data : []).forEach(function (rec) {
            out.push({ id: rec.id, label: rec.label, kind: rec.kind || kinds[i] });
          });
        });
        if (bad && !out.length) return bad;
        return { ok: true, status: 200, data: out };
      });
    });
  }

  function checks(st) { return call('GET', P + '/checks' + qs({ status: st, limit: 200 })); }
  function writeCheck(body) { return call('POST', P + '/checks', body); }
  function writeBatch(body) { return call('POST', P + '/checks/batch', body); }
  function voidCheck(cid, reason) { return call('POST', P + '/checks/' + id(cid) + '/void', { reason: reason }); }
  function markPrinted(cid) { return call('POST', P + '/checks/' + id(cid) + '/mark-printed'); }
  function markCleared(cid, date) { return call('POST', P + '/checks/' + id(cid) + '/mark-cleared', { cleared_on: date }); }
  function summary(from, to) { return call('GET', P + '/summary' + qs({ from: from, to: to })); }

  function alignment(tid) { return call('GET', P + '/templates/' + id(tid) + '/alignment'); }
  function print(cid, token, reprint) {
    return call('POST', P + '/checks/' + id(cid) + '/print', { step_up_token: token, reprint_confirmed: !!reprint });
  }
  // reprintIds: the checks the person confirmed one by one may print again (never a whole-batch flag).
  function printBatch(ids, token, reprintIds) {
    return call('POST', P + '/checks/print-batch', { check_ids: ids.slice(), step_up_token: token,
      reprint_check_ids: Array.isArray(reprintIds) ? reprintIds.slice() : [] });
  }

  function stepUp() {
    var d = root && root.flDocuments;
    if (d && typeof d.stepUp === 'function') {
      return Promise.resolve().then(function () { return d.stepUp(); })
        .then(function (r) { return r || NONE; }, function () { return NONE; });
    }
    var a = root && root.flApi;
    if (a && typeof a.stepUp === 'function') {
      return Promise.resolve().then(function () { return a.stepUp(); })
        .then(function (r) { return r || NONE; }, function () { return NONE; });
    }
    return Promise.resolve(NONE);
  }

  return {
    PAYEE_KINDS: PAYEE_KINDS, status: status, templates: templates, createTemplate: createTemplate,
    updateTemplate: updateTemplate, archiveTemplate: archiveTemplate, bankAccounts: bankAccounts,
    payees: payees, checks: checks, writeCheck: writeCheck, writeBatch: writeBatch, void: voidCheck,
    markPrinted: markPrinted, markCleared: markCleared, summary: summary, alignment: alignment,
    print: print, printBatch: printBatch, stepUp: stepUp,
  };
});
