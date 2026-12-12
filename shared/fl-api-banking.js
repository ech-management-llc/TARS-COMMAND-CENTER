/* ════════════════════════════════════════════════════════════════
   fl-api-banking.js — the bank connections client (W5-02b).

   Load AFTER shared/fl-api.js. Every call goes through flApi.callX (the one token + refresh seam)
   and resolves to { ok, status, data } — never throws — so the screen can tell "not allowed" (403),
   "not there / not built on this server" (404), "the server refused this value" (422, data.detail
   says why), "a sync is running" (409), "needs a database update / not turned on" (503) and
   "no answer / signed out" (0) apart.

     flBank.items()                          GET    /plaid/items
     flBank.setAttribution(id, {entity_code, attribution})
                                             PATCH  /plaid/accounts/{id}/attribution  (BOTH keys, always)
     flBank.revoke(itemId)                   DELETE /plaid/items/{id}
     flBank.relinkToken(itemId, selection)   POST   /plaid/items/{id}/link-token      {account_selection}
     flBank.recent(accountId, limit)         GET    /api/bank/accounts/{id}/recent?limit=
     flBank.transactions(params)             GET    /api/bank/transactions?entity_codes=&start=&end=&uncategorized=&limit=&offset=
     flBank.correct(id, body)                PATCH  /transactions/{id}   ONLY {category_code, is_intercompany}
     flBank.status()                         GET    /api/connections/status            (plaid.env for the test-mode banner)

   Why correct() goes to /transactions/{id}: bank-synced rows live in the same transactions table as every other
   row, so the existing correction route (with its audit row) is the one place a person re-categorizes. A bank row's
   company is its account's attribution: moving it means re-attributing the account, so entity_code is never sent
   from here (the server refuses it for a bank row too).

   ★ NOTHING HERE TALKS TO A BANK. These are Foundation Layer calls only. Disconnecting is the server's soft revoke
   (history is kept); whether the bank is told is the server's switch, and its answer says which happened.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  if (root.flBank) return;

  var ATTRIBUTIONS = ['needs_review', 'in_scope', 'in_scope_sub', 'in_scope_loan', 'out_of_scope'];
  var IN_SCOPE = ['in_scope', 'in_scope_sub', 'in_scope_loan'];
  var CORRECT_KEYS = ['category_code', 'is_intercompany'];

  function api() { return root.flApi && root.flApi.callX ? root.flApi : null; }
  function x(method, path, body) {
    var a = api();
    if (!a) return Promise.resolve({ ok: false, status: 0, data: null });
    try {
      return Promise.resolve(body === undefined ? a.callX(method, path) : a.callX(method, path, body))
        .then(function (r) { return r || { ok: false, status: 0, data: null }; })
        .catch(function () { return { ok: false, status: 0, data: null }; });
    } catch (e) {
      return Promise.resolve({ ok: false, status: 0, data: null });
    }
  }
  function enc(v) { return encodeURIComponent(String(v == null ? '' : v)); }

  /* The attribution body: both keys, always (the server requires both). An account that does not count for a
     company (needs_review, out_of_scope) carries entity_code null, whatever the picker still shows. */
  function attributionBody(entityCode, attribution) {
    var inScope = IN_SCOPE.indexOf(attribution) >= 0;
    var code = inScope && entityCode != null && String(entityCode).trim() !== '' ? String(entityCode).trim() : null;
    return { entity_code: code, attribution: String(attribution == null ? '' : attribution) };
  }

  /* The correction body: only category_code and is_intercompany, and only those the caller gave. */
  function correctBody(body) {
    var out = {};
    body = body || {};
    CORRECT_KEYS.forEach(function (k) {
      if (Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined) out[k] = body[k];
    });
    return out;
  }

  function txnQuery(params) {
    params = params || {};
    var q = [];
    var codes = params.entity_codes;
    if (Array.isArray(codes)) codes = codes.filter(Boolean).join(',');
    if (codes) q.push('entity_codes=' + enc(codes));
    if (params.start) q.push('start=' + enc(params.start));
    if (params.end) q.push('end=' + enc(params.end));
    if (params.uncategorized === true || params.uncategorized === false) q.push('uncategorized=' + params.uncategorized);
    if (params.limit != null && params.limit !== '') q.push('limit=' + enc(params.limit));
    if (params.offset != null && params.offset !== '') q.push('offset=' + enc(params.offset));
    return q.length ? '?' + q.join('&') : '';
  }

  var flBank = {
    ATTRIBUTIONS: ATTRIBUTIONS.slice(),
    IN_SCOPE: IN_SCOPE.slice(),
    attributionBody: attributionBody,
    correctBody: correctBody,
    items: function () { return x('GET', '/plaid/items'); },
    status: function () { return x('GET', '/api/connections/status'); },
    setAttribution: function (accountId, body) {
      body = body || {};
      return x('PATCH', '/plaid/accounts/' + enc(accountId) + '/attribution',
        attributionBody(body.entity_code, body.attribution));
    },
    revoke: function (itemId) { return x('DELETE', '/plaid/items/' + enc(itemId)); },
    relinkToken: function (itemId, accountSelection) {
      return x('POST', '/plaid/items/' + enc(itemId) + '/link-token', { account_selection: accountSelection === true });
    },
    recent: function (accountId, limit) {
      var n = Number(limit);
      n = isFinite(n) && n >= 1 ? Math.min(25, Math.floor(n)) : 10;
      return x('GET', '/api/bank/accounts/' + enc(accountId) + '/recent?limit=' + n);
    },
    transactions: function (params) { return x('GET', '/api/bank/transactions' + txnQuery(params)); },
    correct: function (id, body) { return x('PATCH', '/transactions/' + enc(id), correctBody(body)); },
  };
  root.flBank = flBank;
  if (typeof module !== 'undefined' && module.exports) module.exports = flBank;
})(typeof window !== 'undefined' ? window : this);
