/* ════════════════════════════════════════════════════════════════
   fl-bank-panel.js — the "Bank connections" panel on the Accounts tile (W5-02b).

   Load AFTER shared/fl-api.js and shared/fl-api-banking.js.   FLBankPanel.mount(el)

   What the owner does here, each through flBank (status-carrying, never throws):
     review     every connected account: name, type, ••last 4, balance, and how it counts
     attribute  'Needs review' / 'Counts for a company' / 'Counts for a subsidiary' / 'Loan account' /
                'Not a business account'. A company is picked only for the three counting choices; the PATCH always
                sends both keys, entity_code null for the other two. No account joins any figure until a person
                attributes it (the server's rule; this screen only asks).
     activity   'Show recent activity' reads the account's last 10 bank rows (GET /api/bank/accounts/{id}/recent),
                each amount as money in or money out (Plaid's sign: positive = out); the server's note when it keeps
                no activity for the account.
     reconnect  only for a connection the bank wants signed into again (login required / expiring) or that has new
                accounts: asks the server for an update-mode link token, then adds Plaid's Link script to the page
                (only now, never on load) and opens it. A 404 with FastAPI's bare 'Not Found' means this server has no
                reconnect route yet: the button goes away and the panel says so. A 404 the route gave on purpose
                ('connection not found': revoked or disconnected elsewhere) says the connection is gone and to reload.
     disconnect behind a confirm that names the bank and says its accounts stop counting and history is kept. No
                confirm, no call.

   Honest states, each with its own words: signed out; 403 'Bank connections are shown to the account owner.';
   no answer 'Couldn't reach the server.'; no connection 'No bank connected yet' with the way to connect one;
   'Test mode: these are not real bank accounts.' whenever the server's Plaid environment is not production (or
   cannot be read). A balance the bank did not give reads '—', never $0.

   Every value that reaches the page goes through esc() (all five characters). No inline handlers: one delegated
   listener reads data-act / data-i / data-a, which are indexes this file wrote, never server text.

   Pure rules are exported for tests/w5_02_bank_panel.test.js.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var ATTR_WORDS = {
    needs_review: 'Needs review',
    in_scope: 'Counts for a company',
    in_scope_sub: 'Counts for a subsidiary',
    in_scope_loan: 'Loan account',
    out_of_scope: 'Not a business account',
  };
  var ATTR_ORDER = ['needs_review', 'in_scope', 'in_scope_sub', 'in_scope_loan', 'out_of_scope'];
  var IN_SCOPE = ['in_scope', 'in_scope_sub', 'in_scope_loan'];

  // W5-01's item vocabulary (plaid_item_repo.ITEM_STATUSES) -> the chip's words and colour.
  var STATUS_WORDS = {
    active: { text: 'ok', cls: 'b-green' },
    login_required: { text: 'login required', cls: 'b-yellow' },
    pending_expiration: { text: 'expiring', cls: 'b-yellow' },
    permission_revoked: { text: 'access revoked at the bank', cls: 'b-red' },
    removed: { text: 'removed', cls: 'b-red' },
  };
  var RELINK_STATUSES = ['login_required', 'pending_expiration'];

  var W = {
    owner: 'Bank connections are shown to the account owner.',
    unreachable: 'Couldn’t reach the server.',
    signedOut: 'Sign in to the Command Center to see your bank connections.',
    expired: 'Your session expired (sign-ins last about an hour). Sign in to the Command Center again to see your bank connections.',
    none: 'No bank connected yet.',
    testMode: 'Test mode: these are not real bank accounts.',
    pickCompany: 'Pick the company this account belongs to, then save.',
    relinkMissing: 'Reconnecting isn’t available on this server yet.',
    recentMissing: 'Recent activity isn’t available on this server yet.',
    accountGone: 'This account is no longer connected (it may have been disconnected somewhere else). Reload this page.',
    connectionGone: 'This connection is no longer there (it may have been disconnected somewhere else). Reload this page.',
    recentNeedsUpdate: 'Recent activity needs a database update that has not been applied yet.',
    recentEmpty: 'No recent activity for this account yet.',
    plaidMissing: 'The bank connection window didn’t load. Reload this page and try again.',
  };

  // Plaid Link is third-party code: it is added to the page only when the owner asks to reconnect, never on load.
  var PLAID_SRC = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
  var PLAID_WAIT_MS = 20000;
  var plaidLoading = null;
  function loadPlaid() {
    if (root.Plaid && typeof root.Plaid.create === 'function') return Promise.resolve(true);
    if (plaidLoading) return plaidLoading;
    var doc = root.document;
    if (!doc || typeof doc.createElement !== 'function') return Promise.resolve(false);
    plaidLoading = new Promise(function (resolve) {
      var done = false;
      function finish(okd) {
        if (done) return;
        done = true;
        if (!okd) plaidLoading = null;   // a failed or stalled load may be tried again
        resolve(!!(okd && root.Plaid && typeof root.Plaid.create === 'function'));
      }
      var s = doc.createElement('script');
      s.src = PLAID_SRC;
      s.async = true;
      s.setAttribute('data-plaid-link', '');
      s.onload = function () { finish(true); };
      s.onerror = function () { finish(false); };
      (doc.head || doc.body || doc.documentElement).appendChild(s);
      if (typeof root.setTimeout === 'function') root.setTimeout(function () { finish(false); }, PLAID_WAIT_MS);
    });
    return plaidLoading;
  }

  function statusChip(status) { return STATUS_WORDS[status] || null; }
  function attributionLabel(a) { return ATTR_WORDS[a] || 'Needs review'; }
  function isInScope(a) { return IN_SCOPE.indexOf(a) >= 0; }
  function testMode(env) { return env !== 'production'; }

  function money(v) {
    if (v === null || v === undefined || v === '') return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    var s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n < 0 ? '-$' : '$') + s;
  }
  // Plaid's sign, stored as is (src/services/reports.py): a positive amount is money OUT, a negative one is money IN.
  // Same words as fl-api-financials.js txAmountText, so an owner never reads a deposit as a minus.
  function txAmount(v) {
    if (v === null || v === undefined || v === '') return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return (n < 0 ? 'in ' : 'out ') + money(Math.abs(n));
  }
  function day(v) {
    if (!v) return null;
    var s = String(v);
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
  }
  function typeWords(t) {
    var s = String(t == null ? '' : t).trim();
    if (!s) return 'Account';
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function waitingCopy(n) {
    n = Number(n) || 0;
    if (n <= 0) return 'Every account has been reviewed.';
    return n + ' account' + (n === 1 ? '' : 's') + ' waiting for your review';
  }
  function accountsOf(item) { return Array.isArray(item && item.accounts) ? item.accounts : []; }
  function waitingCount(items) {
    var n = 0;
    (Array.isArray(items) ? items : []).forEach(function (it) {
      accountsOf(it).forEach(function (a) { if (!a || !a.attribution || a.attribution === 'needs_review') n++; });
    });
    return n;
  }
  function lastSynced(item) {
    var best = day(item && item.last_sync_at);
    accountsOf(item).forEach(function (a) {
      var d = day(a && a.last_synced);
      if (d && (!best || d > best)) best = d;
    });
    return best;
  }
  function detailText(data) {
    if (!data) return '';
    var d = data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d) && d.length && d[0] && d[0].msg) return String(d[0].msg);
    return '';
  }

  /* A 404 means "this server has no such route" only when it carries FastAPI's bare 'Not Found' (or no detail at
     all). A mounted route that answers 404 on purpose names the record ('account not found', 'connection not
     found'): the record is gone, the feature is not missing. */
  function routeMissing(res) {
    if (!res || res.status !== 404) return false;
    var d = detailText(res.data).trim().toLowerCase();
    return d === '' || d === 'not found';
  }

  /* Words for a refused call. `what` names the act ("save", "disconnect", "reconnect"). Plain text. */
  function errorWords(res, what) {
    res = res || {};
    var detail = detailText(res.data);
    switch (res.status) {
      case 0: return W.unreachable + ' Nothing was changed.';
      case 401: return 'Your session has ended. Sign in again, then try again.';
      case 403: return W.owner;
      case 404: return 'That ' + (what === 'save' ? 'account' : 'connection') + ' was not found' + (detail ? ': ' + detail : '') + '. Reload this page.';
      case 409: return detail ? detail.charAt(0).toUpperCase() + detail.slice(1) : 'Something changed meanwhile. Reload and try again.';
      case 422: return 'The server refused this' + (detail ? ': ' + detail : '') + '.';
      case 503: return 'Not available right now' + (detail ? ': ' + detail : '') + '.';
      default: return 'Something went wrong (error ' + res.status + '). Nothing was changed.';
    }
  }

  function bank() { return root.flBank || null; }
  function authed() { return !!(root.flApi && root.flApi.authed && root.flApi.authed()); }
  function expired() { return !!(root.flApi && root.flApi.authExpired && root.flApi.authExpired()); }

  // ── the panel ──────────────────────────────────────────────────────────────────────────────
  function mount(el, opts) {
    if (!el) return null;
    opts = opts || {};
    var onboardingHref = opts.onboardingHref || '../../../onboarding/index.html';
    var st = {
      phase: 'loading', items: [], entities: [], env: null, msg: null,
      acctMsg: {}, itemMsg: {}, recent: {}, relinkHidden: {}, drafts: {}, busy: false,
    };

    function msgHtml(m) {
      if (!m) return '';
      return '<div class="small ' + (m.err ? 'err' : 'muted') + '" role="status">' + esc(m.text) + '</div>';
    }

    function entityOptions(selected) {
      var seen = false;
      var html = '<option value="">— pick the company —</option>';
      st.entities.forEach(function (e) {
        if (!e || !e.code) return;
        var on = selected && e.code === selected;
        if (on) seen = true;
        html += '<option value="' + esc(e.code) + '"' + (on ? ' selected' : '') + '>' +
          esc(e.name ? e.name + ' (' + e.code + ')' : e.code) + '</option>';
      });
      if (selected && !seen) html += '<option value="' + esc(selected) + '" selected>' + esc(selected) + '</option>';
      return html;
    }

    // Messages, drafts and activity are kept by item / account id, never by position: a list that changes while
    // a call is out (a disconnect) must not move an answer onto another bank or account.
    function ikey(it, i) { return it && it.id != null ? 'id:' + it.id : 'i:' + i; }
    function akey(acc, i, a) { return acc && acc.id != null ? 'id:' + acc.id : 'i:' + i + ':' + a; }

    function recentHtml(key, domKey) {
      var r = st.recent[key];
      if (!r) return '';
      if (r.loading) return '<div class="small muted">Loading recent activity…</div>';
      if (r.text) return '<div class="small ' + (r.err ? 'err' : 'muted') + '">' + esc(r.text) + '</div>';
      var rows = r.rows.map(function (t) {
        var what = t.description || t.merchant_name || '';
        return '<tr><td>' + esc(day(t.posted_date) || '') + '</td><td>' + esc(what) + '</td><td style="text-align:right">' +
          esc(txAmount(t.amount)) + '</td></tr>';
      }).join('');
      return '<table class="small" data-bank-recent="' + esc(domKey) + '"><tbody>' + rows + '</tbody></table>';
    }

    function accountHtml(i, a, acc) {
      var dom = i + ':' + a;
      var key = akey(acc, i, a);
      var draft = st.drafts[key] || {};
      var attr = draft.attribution || acc.attribution || 'needs_review';
      var code = draft.entity_code !== undefined ? draft.entity_code : acc.entity_code;
      var opts2 = ATTR_ORDER.map(function (v) {
        return '<option value="' + v + '"' + (v === attr ? ' selected' : '') + '>' + esc(ATTR_WORDS[v]) + '</option>';
      }).join('');
      var shown = !!(st.recent[key] && !st.recent[key].hidden);
      return '<div class="bank-acct" data-bank-acct="' + dom + '" style="border-top:1px solid var(--line);padding:8px 0">' +
        '<div><b>' + esc(acc.account_name || 'Account') + '</b> <span class="muted small">' + esc(typeWords(acc.account_type)) +
        (acc.mask ? ' ••' + esc(acc.mask) : '') + '</span>' +
        ' <span class="small" data-bank-balance>' + esc(money(acc.current_balance)) + '</span>' +
        ' <span class="pill" data-bank-attr-now>' + esc(attributionLabel(acc.attribution)) + '</span></div>' +
        '<div class="toolrow" style="margin-top:6px">' +
        '<label class="small">How it counts <select data-field="attr" data-i="' + i + '" data-a="' + a + '">' + opts2 + '</select></label> ' +
        '<label class="small" data-bank-entity-wrap' + (isInScope(attr) ? '' : ' hidden') + '>Company <select data-field="entity" data-i="' + i + '" data-a="' + a + '">' +
        entityOptions(code) + '</select></label> ' +
        '<button class="btn" type="button" data-act="save" data-i="' + i + '" data-a="' + a + '">Save</button> ' +
        '<button class="btn" type="button" data-act="recent" data-i="' + i + '" data-a="' + a + '">' + (shown ? 'Hide recent activity' : 'Show recent activity') + '</button>' +
        '</div>' + msgHtml(st.acctMsg[key]) + (shown ? recentHtml(key, dom) : '') + '</div>';
    }

    function itemHtml(i, it) {
      var chip = statusChip(it.status);
      var synced = lastSynced(it);
      var ik = ikey(it, i);
      var relink = !st.relinkHidden[ik] && RELINK_STATUSES.indexOf(it.status) >= 0;
      var addNew = !st.relinkHidden[ik] && it.new_accounts_available === true && RELINK_STATUSES.indexOf(it.status) < 0;
      var accts = accountsOf(it);
      return '<div class="card bank-item" data-bank-item="' + i + '">' +
        '<div class="row-sb"><div><b>' + esc(it.institution_name || 'Bank connection') + '</b>' +
        (chip ? ' <span class="pill ' + chip.cls + '" data-bank-chip>' + esc(chip.text) + '</span>' : '') +
        '<div class="small muted">' + (synced ? 'Last synced ' + esc(synced) : 'Not synced yet') + ' · ' +
        accts.length + ' account' + (accts.length === 1 ? '' : 's') + '</div></div>' +
        '<div>' +
        (relink ? '<button class="btn" type="button" data-act="relink" data-i="' + i + '">Reconnect</button> ' : '') +
        (addNew ? '<button class="btn" type="button" data-act="relink-new" data-i="' + i + '">Link the new accounts</button> ' : '') +
        '<button class="btn" type="button" data-act="disconnect" data-i="' + i + '">Disconnect</button></div></div>' +
        msgHtml(st.itemMsg[ik]) +
        (accts.length ? accts.map(function (acc, a) { return accountHtml(i, a, acc || {}); }).join('')
          : '<div class="small muted">The bank sent no accounts for this connection.</div>') +
        '</div>';
    }

    function render() {
      var head = '<div class="section-label">BANK CONNECTIONS</div>';
      var html;
      if (st.phase === 'signed-out') {
        html = head + '<div class="card" data-bank-state="signed-out"><div class="small">' + esc(expired() ? W.expired : W.signedOut) + '</div></div>';
      } else if (st.phase === 'loading') {
        html = head + '<div class="small muted" data-bank-state="loading">Checking your bank connections…</div>';
      } else if (st.phase === 'refused') {
        html = head + '<div class="card" data-bank-state="refused"><div class="small">' + esc(W.owner) + '</div></div>';
      } else if (st.phase === 'unreachable') {
        html = head + '<div class="card" data-bank-state="unreachable"><div class="small">' + esc(W.unreachable) +
          ' Reload this page to try again.</div></div>';
      } else if (st.phase === 'failed') {
        html = head + '<div class="card" data-bank-state="failed"><div class="small">' + esc(st.failText) + '</div></div>';
      } else {
        html = head + (testMode(st.env) ? '<div class="warn" data-bank-testmode>' + esc(W.testMode) + '</div>' : '') +
          msgHtml(st.msg);
        if (!st.items.length) {
          html += '<div class="card" data-bank-state="empty"><div class="small">' + esc(W.none) +
            ' <a href="' + esc(onboardingHref) + '" target="_top">Connect a bank on step 5 of Get set up</a>.</div></div>';
        } else {
          html += '<div class="small" data-bank-waiting>' + esc(waitingCopy(waitingCount(st.items))) + '</div>' +
            st.items.map(function (it, i) { return itemHtml(i, it || {}); }).join('');
        }
      }
      el.innerHTML = html;
    }

    function load() {
      if (!authed()) { st.phase = 'signed-out'; render(); return Promise.resolve(); }
      var b = bank();
      if (!b) { st.phase = 'unreachable'; render(); return Promise.resolve(); }
      st.phase = 'loading'; render();
      var ents = root.flEntities && typeof root.flEntities.list === 'function'
        ? Promise.resolve(root.flEntities.list()).catch(function () { return null; }) : Promise.resolve(null);
      return Promise.all([b.items(), b.status(), ents]).then(function (r) {
        var res = r[0] || {};
        var stat = r[1] || {};
        st.entities = Array.isArray(r[2]) ? r[2] : [];
        st.env = stat.ok && stat.data && stat.data.plaid && typeof stat.data.plaid.env === 'string' ? stat.data.plaid.env : null;
        if (res.ok && Array.isArray(res.data)) {
          st.items = res.data; st.phase = 'ready';
        } else if (res.status === 401) {
          st.phase = 'signed-out';
        } else if (res.status === 403 || res.status === 400) {
          st.phase = 'refused';
        } else if (!res.status) {
          st.phase = 'unreachable';
        } else if (res.status === 404) {
          st.phase = 'failed'; st.failText = 'This server doesn’t have bank connections yet.';
        } else {
          st.phase = 'failed'; st.failText = 'Couldn’t load your bank connections (the server answered ' + res.status + '). Reload this page to try again.';
        }
        render();
      });
    }

    function readDraft(i, a) {
      var key = akey(accountsOf(st.items[i])[a], i, a);
      var attrSel = el.querySelector('select[data-field="attr"][data-i="' + i + '"][data-a="' + a + '"]');
      var entSel = el.querySelector('select[data-field="entity"][data-i="' + i + '"][data-a="' + a + '"]');
      var d = { attribution: attrSel ? attrSel.value : 'needs_review', entity_code: entSel ? (entSel.value || null) : null };
      st.drafts[key] = d;
      return d;
    }

    function save(i, a) {
      var it = st.items[i], acc = accountsOf(it)[a];
      if (!acc) return Promise.resolve();
      var key = akey(acc, i, a);
      var d = readDraft(i, a);
      if (isInScope(d.attribution) && !d.entity_code) {
        st.acctMsg[key] = { err: true, text: W.pickCompany }; render(); return Promise.resolve();
      }
      st.acctMsg[key] = { text: 'Saving…' }; render();
      return bank().setAttribution(acc.id, { entity_code: d.entity_code, attribution: d.attribution }).then(function (res) {
        if (res && res.ok) {
          var data = res.data || {};
          acc.attribution = data.attribution || d.attribution;
          acc.entity_code = data.entity_code !== undefined ? data.entity_code : (isInScope(d.attribution) ? d.entity_code : null);
          delete st.drafts[key];
          st.acctMsg[key] = { text: 'Saved: ' + attributionLabel(acc.attribution) + (acc.entity_code ? ' (' + acc.entity_code + ')' : '') + '.' +
            (data.resync_pending ? ' Its history will be brought in on the next sync.' : '') };
        } else {
          st.acctMsg[key] = { err: true, text: errorWords(res, 'save') };
        }
        render();
      });
    }

    function toggleRecent(i, a) {
      var it = st.items[i], acc = accountsOf(it)[a];
      if (!acc) return Promise.resolve();
      var key = akey(acc, i, a);
      var cur = st.recent[key];
      if (cur && !cur.hidden && !cur.loading) { cur.hidden = true; render(); return Promise.resolve(); }
      st.recent[key] = { loading: true }; render();
      return bank().recent(acc.id, 10).then(function (res) {
        var r;
        if (res && res.ok && res.data) {
          var rows = Array.isArray(res.data.transactions) ? res.data.transactions.slice(0, 10) : [];
          if (res.data.transactions_available === false) r = { text: W.recentNeedsUpdate };
          else if (!rows.length && typeof res.data.note === 'string' && res.data.note) r = { text: res.data.note };
          else if (!rows.length) r = { text: W.recentEmpty };
          else r = { rows: rows };
        } else if (res && res.status === 404) {
          r = routeMissing(res) ? { text: W.recentMissing } : { err: true, text: W.accountGone };
        } else if (res && res.status === 403) {
          r = { err: true, text: W.owner };
        } else if (res && !res.status) {
          r = { err: true, text: W.unreachable };
        } else {
          r = { err: true, text: 'Couldn’t load recent activity (the server answered ' + (res && res.status) + ').' };
        }
        st.recent[key] = r;
        render();
      });
    }

    function relink(i, selection) {
      var it = st.items[i];
      if (!it) return Promise.resolve();
      var ik = ikey(it, i);
      st.itemMsg[ik] = { text: 'Asking for a secure link…' }; render();
      return bank().relinkToken(it.id, selection).then(function (res) {
        if (res && res.ok && res.data && res.data.link_token) {
          var token = res.data.link_token;
          st.itemMsg[ik] = { text: 'Opening the bank window…' }; render();
          return loadPlaid().then(function (have) {
            if (!have) { st.itemMsg[ik] = { err: true, text: W.plaidMissing }; render(); return; }
            st.itemMsg[ik] = { text: 'Finish in the bank window.' }; render();
            var h = root.Plaid.create({
              token: token,
              onSuccess: function () {
                st.itemMsg[ik] = { text: selection
                  ? 'Done. The new accounts arrive on the next sync and wait for your review.'
                  : 'Reconnected. This connection updates again on its next sync.' };
                render();
              },
              onExit: function (err) {
                st.itemMsg[ik] = err ? { err: true, text: 'The bank window closed before finishing. Nothing was changed.' } : null;
                render();
              },
            });
            h.open();
          });
        }
        if (res && res.status === 404 && routeMissing(res)) {
          st.relinkHidden[ik] = true;
          st.itemMsg[ik] = { text: W.relinkMissing };
        } else if (res && res.status === 404) {
          st.itemMsg[ik] = { err: true, text: W.connectionGone };
        } else if (res && res.status === 403) {
          st.itemMsg[ik] = { err: true, text: 'Only the account owner can reconnect a bank.' };
        } else {
          st.itemMsg[ik] = { err: true, text: errorWords(res, 'reconnect') };
        }
        render();
      });
    }

    function disconnect(i) {
      var it = st.items[i];
      if (!it) return Promise.resolve();
      var name = it.institution_name || 'this bank';
      var ik = ikey(it, i);
      var ask = 'Disconnect ' + name + '? Its accounts stop counting toward your numbers. The history already brought in is kept.';
      var yes = typeof root.confirm === 'function' ? root.confirm(ask) : false;
      if (!yes) return Promise.resolve();
      st.itemMsg[ik] = { text: 'Disconnecting…' }; render();
      return bank().revoke(it.id).then(function (res) {
        if (res && res.ok) {
          var note = res.data && typeof res.data.note === 'string' ? ' ' + res.data.note : '';
          var k = st.items.indexOf(it);   // by identity: another disconnect may have moved it meanwhile
          if (k >= 0) st.items.splice(k, 1);
          delete st.itemMsg[ik]; delete st.relinkHidden[ik];
          accountsOf(it).forEach(function (acc, a) {
            var ak = akey(acc, i, a);
            delete st.acctMsg[ak]; delete st.recent[ak]; delete st.drafts[ak];
          });
          st.msg = { text: 'Disconnected ' + name + '. Its accounts no longer count; the history is kept.' + note };
        } else {
          st.itemMsg[ik] = { err: true, text: errorWords(res, 'disconnect') };
        }
        render();
      });
    }

    function idx(t, k) { var n = Number(t.getAttribute(k)); return isFinite(n) ? n : -1; }

    el.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
      if (!t || !el.contains(t)) return;
      var act = t.getAttribute('data-act');
      var i = idx(t, 'data-i'), a = idx(t, 'data-a');
      if (act === 'save') save(i, a);
      else if (act === 'recent') { readDraft(i, a); toggleRecent(i, a); }
      else if (act === 'relink') relink(i, false);
      else if (act === 'relink-new') relink(i, true);
      else if (act === 'disconnect') disconnect(i);
    });
    el.addEventListener('change', function (ev) {
      var t = ev.target;
      var field = t && t.getAttribute ? t.getAttribute('data-field') : null;
      if (field !== 'attr' && field !== 'entity') return;
      readDraft(idx(t, 'data-i'), idx(t, 'data-a'));   // a later redraw keeps the pick
      if (field !== 'attr') return;
      var wrap = t.closest('[data-bank-acct]');
      var box = wrap ? wrap.querySelector('[data-bank-entity-wrap]') : null;
      if (box) box.hidden = !isInScope(t.value);
    });

    var ready = load();
    return { reload: load, ready: ready, state: st, save: save, toggleRecent: toggleRecent, relink: relink, disconnect: disconnect };
  }

  var api = {
    mount: mount, esc: esc, money: money, txAmount: txAmount, PLAID_SRC: PLAID_SRC, statusChip: statusChip, attributionLabel: attributionLabel,
    isInScope: isInScope, testMode: testMode, waitingCopy: waitingCopy, waitingCount: waitingCount,
    lastSynced: lastSynced, errorWords: errorWords, routeMissing: routeMissing, WORDS: W, ATTR_WORDS: ATTR_WORDS, STATUS_WORDS: STATUS_WORDS,
  };
  root.FLBankPanel = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
