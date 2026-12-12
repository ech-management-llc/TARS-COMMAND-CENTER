/* payroll.js — the Payroll & Checks screen (W5-14). Quinn (Admin lead) is this tile's employee.

   Check RECORDS (W4-13) and printing them on the person's own pre-printed check stock (W5-14). Five sections:
     1. STATUS          one honest sentence for the state the server reports; Print is enabled only when both
                        switches are on and the database is ready
     2. CHECK TEMPLATES list, create (bank account, name, first number, boxes), edit boxes with numeric inputs and
                        nudge buttons over a scaled blank outline, archive, and a plain-paper alignment test page
     3. CHECKS          status filter, write one check, write a batch (up to 50 lines), void with a reason, mark
                        cleared with a date. An amount the server withholds shows 'hidden', never $0.
     4. PRINT           pick draft checks -> step-up token -> print or print-batch -> the sheet -> window.print()
                        -> per check: 'Did check #1001 print correctly on the right paper number?'
                        [Yes, mark printed] [No, nothing printed] [Void it]. Only Yes calls mark-printed.
     5. RECONCILIATION  /summary totals per bank account for a date range; never posted to the books.

   The board is public: payee names and amounts live only in this page's memory and the print sheet, and the
   sheet is removed after the person answers. Nothing is written to localStorage, sessionStorage, tile state or
   the service-worker cache. Every server string reaches the page through textContent; esc() (all five
   characters) is here for anything that ever has to be markup. No inline handlers. Nothing here pays anyone.

   UMD: window.FLPayroll in the page, module.exports under node. */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.FLPayroll = api;
  if (root && root.document && typeof root.document.getElementById === 'function' && root.FLPayrollApi) api.start();
})(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict';

  var FIELD_KEYS = ['payee', 'amount_numeric', 'amount_words', 'date', 'memo', 'signature'];
  var LABELS = { payee: 'Pay to', amount_numeric: 'Amount', amount_words: 'Amount in words', date: 'Date',
    memo: 'Memo', signature: 'Signature' };
  var DEFAULT_BOXES = {
    payee: { x: 0.12, y: 0.095, w: 0.6, h: 0.025, font_size: 11 },
    amount_numeric: { x: 0.78, y: 0.095, w: 0.17, h: 0.025, font_size: 11 },
    amount_words: { x: 0.05, y: 0.13, w: 0.75, h: 0.025, font_size: 11 },
    date: { x: 0.75, y: 0.05, w: 0.2, h: 0.025, font_size: 10 },
    memo: { x: 0.07, y: 0.25, w: 0.4, h: 0.025, font_size: 10 },
    signature: { x: 0.55, y: 0.25, w: 0.38, h: 0.025, font_size: 11 },
  };
  var NUDGE = 0.005;
  var BATCH_MAX = 50;
  var MEMO_MAX = 60;
  var KIND_WORD = { vendor: 'Vendor', employee: 'Employee', personal_info: 'Person' };

  var WORDS = {
    signedOut: 'Sign in to the Command Center to see your check records.',
    recordsOff: 'Payroll and check writing are not turned on yet.',
    printingOff: 'Checks can be written as records, but printing is not turned on yet.',
    dbMissing: 'Payroll needs a database update that has not been applied yet.',
    ready: 'Checks print on your own pre-printed check stock. You sign each one by hand. Nothing here pays anyone.',
    notOnServer: 'Payroll is not on this server yet.',
    error: 'Couldn’t reach Payroll. Reload in a moment.',
    forbidden: 'Checks need financial access. Ask the owner of this account.',
    reauth: 'Sign in again to print checks.',
    reauthStill: 'Your password was accepted, but the server still asks for a fresher sign-in. Wait a moment and try again.',
    signInMissing: 'Sign-in is not available on this page. Reload and try again.',
    unreachable: 'Couldn’t reach Foundation Layer. Check your connection and try again.',
    printNotOnServer: 'Checks can be written as records, but printing is not on this server yet.',
    printUnknown: 'Checks can be written as records, but the printing status could not be read. Reload in a moment.',
    reconNote: 'Not posted to your books. Compare with your bank statement.',
    pickOne: 'Pick at least one draft check to print.',
    reprintBox: 'No copy came out, or I destroyed it',
    printFail: 'Couldn’t prepare the checks for printing. Nothing was printed.',
    nothingMarked: 'Nothing was marked. The check is still a draft.',
    marked: 'Marked printed.',
    voided: 'Voided.',
    approvals: 'Checks Quinn proposed wait in Employees, Waiting for your OK',
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // The server's words for a refusal: a string detail, {message}, or pydantic's list of {msg}.
  function detailText(res, fallback) {
    var d = res && res.data;
    var det = d && d.detail;
    if (typeof det === 'string' && det) return det;
    if (det && typeof det === 'object' && !Array.isArray(det) && det.message) return String(det.message);
    if (Array.isArray(det) && det.length) {
      return det.map(function (e) { return String((e && e.msg) || '').replace(/^Value error, /, ''); })
        .filter(Boolean).join(' ');
    }
    if (d && typeof d.message === 'string' && d.message) return d.message;
    return fallback || WORDS.error;
  }

  // States where the records half works and the page loads its lists.
  var LIVE_STATES = ['ready', 'printing_off', 'records_off', 'print_not_on_server', 'print_unknown'];
  function isLive(state) { return LIVE_STATES.indexOf(state) >= 0; }

  function isSchemaMissing(res) { return !!(res && res.status === 503 && res.data && res.data.error === 'database_update_needed'); }

  // Pure: what the status calls mean. {state, sentence, canWrite, canPrint}
  function statusState(st) {
    var rec = st && st.records, pr = st && st.printing;
    function out(state, sentence, canWrite, canPrint) { return { state: state, sentence: sentence, canWrite: !!canWrite, canPrint: !!canPrint }; }
    if (!rec || !rec.ok) {
      if (rec && rec.status === 403) return out('forbidden', detailText(rec, WORDS.forbidden));
      if (rec && rec.status === 404) return out('not_on_server', WORDS.notOnServer);
      if (isSchemaMissing(rec)) return out('db_missing', WORDS.dbMissing);
      return out('error', WORDS.error);
    }
    var r = rec.data || {};
    if (r.enabled !== true) return out('records_off', WORDS.recordsOff);
    if (r.database_ready === false) return out('db_missing', WORDS.dbMissing);
    // a failed /print/status never claims a switch state the server did not report
    if (!pr || !pr.ok) {
      if (isSchemaMissing(pr)) return out('db_missing', WORDS.dbMissing);
      if (pr && pr.status === 403) return out('forbidden', detailText(pr, WORDS.forbidden));
      if (pr && pr.status === 404) return out('print_not_on_server', WORDS.printNotOnServer, true, false);
      return out('print_unknown', WORDS.printUnknown, true, false);
    }
    var p = pr.data || {};
    if (p.database_ready === false) return out('db_missing', WORDS.dbMissing);
    if (p.printing_enabled !== true) return out('printing_off', WORDS.printingOff, true, false);
    return out('ready', WORDS.ready, true, true);
  }

  function fmtUsd(amount) {
    if (amount === null || amount === undefined || amount === '') return 'hidden';
    var n = Number(amount);
    if (!isFinite(n)) return 'hidden';
    var parts = Math.abs(n).toFixed(2).split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-$' : '$') + parts.join('.');
  }

  function last4Of(rec) {
    var d = rec && rec.details;
    if (!d || typeof d !== 'object') return null;
    var keys = ['last4', 'bk_last4', 'account_number'];
    for (var i = 0; i < keys.length; i++) {
      var v = d[keys[i]];
      if (typeof v === 'string' && /^\d{4}$/.test(v)) return v;
    }
    return null;
  }
  function accountLabel(label, last4) { return String(label || 'Bank account') + (last4 ? ' ending ' + last4 : ''); }

  // ── the page ────────────────────────────────────────────────────────────────────────────────────────────────
  var S = null;

  function fresh() {
    return { flags: statusState(null), templates: [], accounts: [], payees: [], checks: [], filter: '',
      pending: null, reprint: false };
  }

  function doc() { return root.document; }
  function $(id) { return doc().getElementById(id); }
  function el(tag, cls, text) {
    var e = doc().createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function btn(text, cls) { var b = el('button', cls || 'pay-btn', text); b.setAttribute('type', 'button'); return b; }
  function input(type, cls) { var i = el('input', cls || 'pay-in'); i.setAttribute('type', type); return i; }
  function option(value, text) { var o = el('option', null, text); o.setAttribute('value', value); return o; }
  function clear(node) { if (node) node.textContent = ''; return node; }
  function say(id, text, kind) {
    var n = $(id);
    if (!n) return;
    n.textContent = text || '';
    n.className = 'pay-msg' + (kind ? ' ' + kind : '');
  }
  function API() { return root.FLPayrollApi; }
  function PRINT() { return root.FLPayrollPrint; }

  function setBanner(text) { var b = $('pay-status'); if (b) b.textContent = text; }

  function applyFlags() {
    var f = S.flags;
    setBanner(f.sentence);
    var pb = $('pay-print-btn');
    if (pb) pb.disabled = !f.canPrint;
    ['pay-tpl-save', 'pay-chk-save', 'pay-batch-save', 'pay-batch-add'].forEach(function (id) {
      var b = $(id);
      if (b) b.disabled = !f.canWrite;
    });
    var live = $('pay-live');
    if (live) live.hidden = !isLive(f.state);
  }

  // ── 2. templates ─────────────────────────────────────────────────────────────────────────────────────────
  function activeTemplates() { return S.templates.filter(function (t) { return !t.archived; }); }

  function fillTemplateSelect(sel) {
    if (!sel) return;
    clear(sel);
    var act = activeTemplates();
    if (!act.length) sel.appendChild(option('', 'No check template yet'));
    act.forEach(function (t) {
      sel.appendChild(option(t.id, t.name + ' · ' + accountLabel(t.bank_account_label, t.bank_account_last4)));
    });
  }

  function fillAccountSelect() {
    var sel = $('pay-tpl-account');
    if (!sel) return;
    clear(sel);
    if (!S.accounts.length) sel.appendChild(option('', 'No bank account records yet'));
    S.accounts.forEach(function (a) { sel.appendChild(option(a.id, accountLabel(a.label, last4Of(a)))); });
  }

  function payeeOptions(sel) {
    clear(sel);
    if (!S.payees.length) sel.appendChild(option('', 'No vendors or people on file yet'));
    S.payees.forEach(function (p) {
      sel.appendChild(option(p.id, String(p.label || '') + (KIND_WORD[p.kind] ? ' (' + KIND_WORD[p.kind] + ')' : '')));
    });
  }

  function drawTemplates() {
    var host = clear($('pay-tpl-list'));
    if (!host) return;
    if (!S.templates.length) { host.appendChild(el('div', 'small muted', 'No check templates yet. Add one below for each bank account you write checks from.')); }
    S.templates.forEach(function (t) {
      var row = el('div', 'pay-row');
      row.setAttribute('data-template', t.id);
      row.appendChild(el('div', 'pay-row-main', t.name + (t.archived ? ' (archived)' : '')));
      row.appendChild(el('div', 'small muted', accountLabel(t.bank_account_label, t.bank_account_last4) +
        ' · next check number ' + t.next_check_number));
      var acts = el('div', 'pay-acts');
      var test = btn('Print a test page on plain paper', 'pay-act');
      test.setAttribute('data-act', 'align');
      test.addEventListener('click', function () { alignment(t.id); });
      acts.appendChild(test);
      if (!t.archived) {
        var edit = btn('Edit boxes', 'pay-act');
        edit.setAttribute('data-act', 'edit');
        edit.disabled = !S.flags.canWrite;
        edit.addEventListener('click', function () { openEditor(t); });
        var arch = btn('Archive', 'pay-act');
        arch.setAttribute('data-act', 'archive');
        arch.disabled = !S.flags.canWrite;
        arch.addEventListener('click', function () { archive(t); });
        acts.appendChild(edit);
        acts.appendChild(arch);
      }
      row.appendChild(acts);
      host.appendChild(row);
    });
    fillTemplateSelect($('pay-chk-template'));
    fillTemplateSelect($('pay-batch-template'));
  }

  // The box editor: numeric inputs per field over a scaled blank page with the check at the top.
  function boxEditor(host, fields) {
    clear(host);
    var boxes = {};
    FIELD_KEYS.forEach(function (k) {
      var b = fields && fields[k];
      if (b) boxes[k] = { x: +b.x, y: +b.y, w: +b.w, h: +b.h, font_size: +(b.font_size || 11) };
    });
    var preview = el('div', 'pay-preview');
    preview.appendChild(el('div', 'pay-preview-check'));
    var marks = {};
    var table = el('div', 'pay-boxes');
    function place(k) {
      var m = marks[k], b = boxes[k];
      if (!m) return;
      m.hidden = !b;
      if (!b) return;
      m.style.left = (b.x * 100) + '%'; m.style.top = (b.y * 100) + '%';
      m.style.width = (b.w * 100) + '%'; m.style.height = (b.h * 100) + '%';
    }
    FIELD_KEYS.forEach(function (k) {
      var m = el('div', 'pay-preview-box', LABELS[k]);
      marks[k] = m;
      preview.appendChild(m);
      var row = el('div', 'pay-box-row');
      row.setAttribute('data-field', k);
      var on = input('checkbox', 'pay-box-on');
      on.checked = !!boxes[k];
      if (k !== 'memo' && k !== 'signature') { on.checked = true; on.disabled = true; if (!boxes[k]) boxes[k] = JSON.parse(JSON.stringify(DEFAULT_BOXES[k])); }
      row.appendChild(on);
      row.appendChild(el('span', 'pay-box-name', LABELS[k]));
      var inputs = {};
      ['x', 'y', 'w', 'h', 'font_size'].forEach(function (c) {
        var i = input('number', 'pay-in pay-num');
        i.setAttribute('data-c', c);
        i.setAttribute('aria-label', LABELS[k] + ' ' + (c === 'font_size' ? 'font size' : c));
        i.setAttribute('step', c === 'font_size' ? '1' : String(NUDGE));
        i.setAttribute('min', c === 'font_size' ? '6' : '0');
        i.setAttribute('max', c === 'font_size' ? '24' : '1');
        var b = boxes[k] || DEFAULT_BOXES[k];
        i.value = String(b[c]);
        i.addEventListener('input', function () {
          if (!boxes[k]) return;
          var v = Number(i.value);
          if (isFinite(v)) boxes[k][c] = v;
          place(k);
        });
        inputs[c] = i;
        row.appendChild(i);
      });
      [['←', 'x', -1], ['→', 'x', 1], ['↑', 'y', -1], ['↓', 'y', 1]].forEach(function (n) {
        var nb = btn(n[0], 'pay-nudge');
        nb.setAttribute('aria-label', 'Move ' + LABELS[k] + ' ' + ({ '←': 'left', '→': 'right', '↑': 'up', '↓': 'down' })[n[0]]);
        nb.addEventListener('click', function () {
          if (!boxes[k]) return;
          var v = Math.round((boxes[k][n[1]] + n[2] * NUDGE) * 1000) / 1000;
          boxes[k][n[1]] = Math.min(1, Math.max(0, v));
          inputs[n[1]].value = String(boxes[k][n[1]]);
          place(k);
        });
        row.appendChild(nb);
      });
      on.addEventListener('change', function () {
        if (on.checked) {
          boxes[k] = {};
          Object.keys(inputs).forEach(function (c) { boxes[k][c] = Number(inputs[c].value); });
        } else delete boxes[k];
        place(k);
      });
      table.appendChild(row);
      place(k);
    });
    host.appendChild(preview);
    host.appendChild(table);
    return { value: function () { return JSON.parse(JSON.stringify(boxes)); } };
  }

  var editor = null, editing = null;

  function openEditor(t) {
    editing = t || null;
    var host = $('pay-tpl-boxes');
    editor = boxEditor(host, t ? t.fields : DEFAULT_BOXES);
    var title = $('pay-tpl-form-title');
    if (title) title.textContent = t ? 'Edit boxes: ' + t.name : 'New check template';
    var nm = $('pay-tpl-name');
    if (nm) nm.value = t ? t.name : '';
    var only = $('pay-tpl-new-only');
    if (only) only.hidden = !!t;
    say('pay-tpl-msg', '');
  }

  function saveTemplate() {
    if (!S.flags.canWrite) return Promise.resolve(null);
    var name = String(($('pay-tpl-name') || {}).value || '').trim();
    var fields = editor ? editor.value() : JSON.parse(JSON.stringify(DEFAULT_BOXES));
    var p;
    if (editing) p = API().updateTemplate(editing.id, { name: name || editing.name, fields: fields });
    else {
      var body = { bank_account_id: ($('pay-tpl-account') || {}).value, name: name, fields: fields };
      var first = Number(($('pay-tpl-first') || {}).value);
      if (first) body.starting_check_number = first;
      p = API().createTemplate(body);
    }
    return p.then(function (r) {
      if (!r.ok) { say('pay-tpl-msg', detailText(r, 'Couldn’t save the template.'), 'err'); return r; }
      say('pay-tpl-msg', 'Template saved.', 'ok');
      openEditor(null);
      return loadTemplates().then(function () { return r; });
    });
  }

  function archive(t) {
    return API().archiveTemplate(t.id).then(function (r) {
      if (!r.ok) { say('pay-tpl-msg', detailText(r, 'Couldn’t archive the template.'), 'err'); return r; }
      return loadTemplates().then(function () { return r; });
    });
  }

  // ── 3. checks ────────────────────────────────────────────────────────────────────────────────────────────
  function drawChecks() {
    var host = clear($('pay-chk-list'));
    if (!host) return;
    if (!S.checks.length) host.appendChild(el('div', 'small muted', 'No checks here yet.'));
    S.checks.forEach(function (c) {
      var row = el('div', 'pay-row pay-check');
      row.setAttribute('data-check', c.id);
      var head = el('label', 'pay-row-main');
      if (c.status === 'draft') {
        var pick = input('checkbox', 'pay-pick');
        pick.setAttribute('data-id', c.id);
        pick.disabled = !S.flags.canPrint;
        head.appendChild(pick);
      }
      head.appendChild(el('span', 'pay-num-cell', '#' + c.check_number));
      head.appendChild(el('span', 'pay-payee', c.payee_name));
      head.appendChild(el('span', 'pay-amount', fmtUsd(c.amount)));
      head.appendChild(el('span', 'pay-state', c.status));
      if (c.proposed_by_ai) head.appendChild(el('span', 'small muted', 'proposed by Quinn'));
      row.appendChild(head);
      var line2 = el('div', 'small muted', 'Dated ' + (c.issue_date || '') + (c.memo ? ' · ' + c.memo : '') +
        (c.void_reason ? ' · voided: ' + c.void_reason : '') + (c.cleared_on ? ' · cleared ' + c.cleared_on : ''));
      row.appendChild(line2);
      var acts = el('div', 'pay-acts');
      var msg = el('div', 'pay-msg');
      if (c.status === 'draft' || c.status === 'printed') {
        var v = btn('Void', 'pay-act');
        v.setAttribute('data-act', 'void');
        v.disabled = !S.flags.canWrite;
        v.addEventListener('click', function () {
          var box = el('span', 'pay-inline');
          var reason = input('text', 'pay-in');
          reason.setAttribute('maxlength', '200');
          reason.setAttribute('placeholder', 'Why is it void?');
          reason.setAttribute('data-role', 'void-reason');
          var go = btn('Void check', 'pay-act');
          go.setAttribute('data-act', 'void-go');
          go.addEventListener('click', function () {
            var why = String(reason.value || '').trim();
            if (!why) { msg.textContent = 'Write a reason first.'; return; }
            API().void(c.id, why).then(function (r) {
              msg.textContent = r.ok ? WORDS.voided : detailText(r, 'Couldn’t void the check.');
              if (r.ok) loadChecks();
            });
          });
          box.appendChild(reason); box.appendChild(go);
          acts.appendChild(box);
          v.disabled = true;
        });
        acts.appendChild(v);
      }
      if (c.status === 'printed') {
        var m = btn('Mark cleared', 'pay-act');
        m.setAttribute('data-act', 'clear');
        m.disabled = !S.flags.canWrite;
        m.addEventListener('click', function () {
          var box = el('span', 'pay-inline');
          var d = input('date', 'pay-in');
          d.setAttribute('data-role', 'cleared-on');
          var go = btn('Save cleared date', 'pay-act');
          go.setAttribute('data-act', 'clear-go');
          go.addEventListener('click', function () {
            if (!d.value) { msg.textContent = 'Pick the date it cleared.'; return; }
            API().markCleared(c.id, d.value).then(function (r) {
              msg.textContent = r.ok ? 'Marked cleared.' : detailText(r, 'Couldn’t mark the check cleared.');
              if (r.ok) loadChecks();
            });
          });
          box.appendChild(d); box.appendChild(go);
          acts.appendChild(box);
          m.disabled = true;
        });
        acts.appendChild(m);
      }
      row.appendChild(acts);
      row.appendChild(msg);
      host.appendChild(row);
    });
  }

  function writeOne() {
    if (!S.flags.canWrite) return Promise.resolve(null);
    var body = { template_id: ($('pay-chk-template') || {}).value, payee_record_id: ($('pay-chk-payee') || {}).value,
      amount: String(($('pay-chk-amount') || {}).value || '').trim() };
    var memo = String(($('pay-chk-memo') || {}).value || '').trim().slice(0, MEMO_MAX);
    var date = ($('pay-chk-date') || {}).value;
    if (memo) body.memo = memo;
    if (date) body.issue_date = date;
    if (!body.template_id) { say('pay-chk-msg', 'Add a check template first.', 'err'); return Promise.resolve(null); }
    if (!body.payee_record_id) { say('pay-chk-msg', 'Pick who the check is to.', 'err'); return Promise.resolve(null); }
    if (!body.amount) { say('pay-chk-msg', 'Write the amount, for example 1,250.00.', 'err'); return Promise.resolve(null); }
    return API().writeCheck(body).then(function (r) {
      if (!r.ok) { say('pay-chk-msg', detailText(r, 'Couldn’t record the check.'), 'err'); return r; }
      say('pay-chk-msg', 'Check #' + r.data.check_number + ' recorded as a draft. Nothing was paid.', 'ok');
      return loadChecks().then(function () { return r; });
    });
  }

  function addBatchLine() {
    var host = $('pay-batch-lines');
    if (!host || host.children.length >= BATCH_MAX) return;
    var row = el('div', 'pay-batch-line');
    var p = el('select', 'pay-in'); p.setAttribute('data-role', 'payee'); payeeOptions(p);
    var a = input('text', 'pay-in'); a.setAttribute('data-role', 'amount'); a.setAttribute('placeholder', 'Amount');
    a.setAttribute('inputmode', 'decimal');
    var m = input('text', 'pay-in'); m.setAttribute('data-role', 'memo'); m.setAttribute('maxlength', String(MEMO_MAX));
    m.setAttribute('placeholder', 'Memo (optional)');
    var x = btn('Remove', 'pay-act');
    x.addEventListener('click', function () { row.remove(); });
    row.appendChild(p); row.appendChild(a); row.appendChild(m); row.appendChild(x);
    host.appendChild(row);
  }

  function writeBatch() {
    if (!S.flags.canWrite) return Promise.resolve(null);
    var lines = Array.prototype.slice.call(($('pay-batch-lines') || { children: [] }).children);
    var items = [];
    lines.forEach(function (row) {
      var get = function (role) { var n = row.querySelector('[data-role="' + role + '"]'); return n ? String(n.value || '').trim() : ''; };
      var item = { payee_record_id: get('payee'), amount: get('amount') };
      var memo = get('memo').slice(0, MEMO_MAX);
      if (memo) item.memo = memo;
      if (item.payee_record_id || item.amount) items.push(item);
    });
    if (!items.length) { say('pay-batch-msg', 'Add at least one line.', 'err'); return Promise.resolve(null); }
    var body = { template_id: ($('pay-batch-template') || {}).value, items: items.slice(0, BATCH_MAX) };
    return API().writeBatch(body).then(function (r) {
      if (!r.ok) { say('pay-batch-msg', detailText(r, 'Couldn’t record the checks. Nothing was recorded.'), 'err'); return r; }
      say('pay-batch-msg', (r.data.checks || []).length + ' checks recorded as drafts. Nothing was paid.', 'ok');
      clear($('pay-batch-lines'));
      addBatchLine();
      return loadChecks().then(function () { return r; });
    });
  }

  // ── 4. print ─────────────────────────────────────────────────────────────────────────────────────────────
  function selectedIds() {
    var out = [];
    var picks = doc().querySelectorAll('.pay-pick');
    for (var i = 0; i < picks.length; i++) if (picks[i].checked) out.push(picks[i].getAttribute('data-id'));
    return out;
  }

  function numberOf(id) {
    for (var i = 0; i < S.checks.length; i++) if (String(S.checks[i].id) === String(id)) return S.checks[i].check_number;
    return null;
  }

  // The earlier-printed checks a 409 names: one box per check, each with its number and count. A batch answer
  // lists them all (reprints); a single print names its count only. "Print again" waits for every box, and the
  // retry confirms exactly the ticked checks, never the whole batch.
  function reprintList(r, ids) {
    var d = (r && r.data) || {};
    if (Array.isArray(d.reprints) && d.reprints.length) {
      return d.reprints.map(function (x) { return { id: String(x.check_id), number: x.check_number, n: x.prior_renders }; });
    }
    var id = d.check_id ? String(d.check_id) : (ids.length === 1 ? ids[0] : null);
    return id ? [{ id: id, number: numberOf(id), n: d.prior_renders }] : [];
  }

  function showReprint(list, sentence, ids, confirmed) {
    var host = clear($('pay-reprint'));
    if (!host) return;
    host.hidden = false;
    host.appendChild(el('div', 'pay-msg err', sentence));
    var boxes = [];
    var go = btn('Print again', 'pay-btn');
    go.id = 'pay-reprint-go';
    go.disabled = true;
    function sync() { go.disabled = !boxes.length || !boxes.every(function (b) { return b.checked; }); }
    list.forEach(function (x, i) {
      var row = el('div', 'pay-reprint-row');
      row.appendChild(el('div', 'pay-row-main', 'Check #' + (x.number == null ? '?' : x.number) + ': sent to the printer ' +
        Number(x.n || 0) + ' time(s) before.'));
      var lab = el('label', 'pay-reprint-ok');
      var box = input('checkbox');
      box.className = 'pay-reprint-box';
      if (i === 0) box.id = 'pay-reprint-ok';
      box.setAttribute('data-id', x.id);
      lab.appendChild(box);
      lab.appendChild(el('span', null, ' ' + WORDS.reprintBox));
      row.appendChild(lab);
      host.appendChild(row);
      boxes.push(box);
      box.addEventListener('change', sync);
      box.addEventListener('click', sync);
    });
    go.addEventListener('click', function () {
      if (go.disabled || !boxes.every(function (b) { return b.checked; })) return;
      var ok = (confirmed || []).slice();
      boxes.forEach(function (b) { var id = b.getAttribute('data-id'); if (ok.indexOf(id) < 0) ok.push(id); });
      runPrint(ids, ok);
    });
    host.appendChild(go);
    host.setAttribute('data-prior', list.map(function (x) { return String(x.n); }).join(','));
  }

  function hideReprint() { var h = clear($('pay-reprint')); if (h) h.hidden = true; }

  function signInProblem(m) {
    if (/invalid login|invalid credentials|invalid_grant/i.test(m)) return 'That password didn’t match. Try again.';
    if (/rate.?limit|too many|\b429\b/i.test(m)) return 'Too many tries. Wait a minute, then try again.';
    if (/could not reach|network|failed to fetch/i.test(m)) return 'Could not reach the sign-in service. Check your connection and try again.';
    return 'The sign-in did not go through. Try again.';
  }

  // The step-up mint needs a FRESH sign-in. On 401 the person confirms their own password here (flAuth.signIn:
  // the sign-in service checks it, the FL API never sees it), then the print is retried once. The password is
  // cleared from the field as soon as it is sent, and nothing is stored.
  function showReauth(ids, confirmed) {
    var host = clear($('pay-reauth'));
    if (!host) return;
    host.hidden = false;
    var known = '';
    try { known = root.flAuth && typeof root.flAuth.email === 'function' ? (root.flAuth.email() || '') : ''; } catch (e) { known = ''; }
    var email = input('email');
    email.id = 'pay-reauth-email';
    email.setAttribute('autocomplete', 'username');
    email.value = known;
    if (known) email.setAttribute('readonly', '');
    var pw = input('password');
    pw.id = 'pay-reauth-pw';
    pw.setAttribute('autocomplete', 'current-password');
    var msg = el('div', 'pay-msg err');
    msg.id = 'pay-reauth-msg';
    var ok = btn('Confirm and print', 'pay-btn');
    ok.id = 'pay-reauth-ok';
    var cancel = btn('Cancel', 'pay-act');
    cancel.id = 'pay-reauth-cancel';
    var f1 = el('div', 'pay-field'); f1.appendChild(el('span', 'pay-lab', 'Email')); f1.appendChild(email);
    var f2 = el('div', 'pay-field'); f2.appendChild(el('span', 'pay-lab', 'Password')); f2.appendChild(pw);
    host.appendChild(el('div', 'small muted', 'Printing checks needs a fresh sign-in. Enter your password to print.'));
    host.appendChild(f1); host.appendChild(f2); host.appendChild(msg); host.appendChild(ok); host.appendChild(cancel);
    cancel.addEventListener('click', function () { pw.value = ''; hideReauth(); });
    ok.addEventListener('click', function () {
      var addr = String(email.value || '').trim();
      var secret = String(pw.value || '');
      if (!addr) { msg.textContent = 'Enter your email.'; return; }
      if (!secret) { msg.textContent = 'Enter your password.'; return; }
      var A = root.flAuth;
      if (!(A && typeof A.signIn === 'function' && (!A.configured || A.configured()))) { msg.textContent = WORDS.signInMissing; return; }
      ok.disabled = true; cancel.disabled = true; msg.textContent = '';
      pw.value = '';
      return Promise.resolve().then(function () { return A.signIn(addr, secret); })
        .then(null, function () { return { error: 'network' }; })
        .then(function (r) {
          ok.disabled = false; cancel.disabled = false;
          if (r && r.error) { msg.textContent = signInProblem(String(r.error)); return r; }
          hideReauth();
          return runPrint(ids, confirmed, true);
        });
    });
  }

  function hideReauth() { var h = clear($('pay-reauth')); if (h) h.hidden = true; }

  // reprintIds: the checks the person confirmed may print again. afterReauth: this run follows a fresh sign-in.
  function runPrint(ids, reprintIds, afterReauth) {
    if (!S.flags.canPrint) return Promise.resolve(null);
    if (!ids.length) { say('pay-print-msg', WORDS.pickOne, 'err'); return Promise.resolve(null); }
    reprintIds = Array.isArray(reprintIds) ? reprintIds : [];
    say('pay-print-msg', 'Preparing the checks…');
    return API().stepUp().then(function (su) {
      if (!su.ok || !su.data || !su.data.token) {
        if (su.status === 0) { say('pay-print-msg', WORDS.unreachable, 'err'); return su; }
        if (su.status === 401) {
          say('pay-print-msg', afterReauth ? WORDS.reauthStill : WORDS.reauth, 'err');
          if (!afterReauth) showReauth(ids, reprintIds);
          return su;
        }
        say('pay-print-msg', detailText(su, WORDS.reauth), 'err');
        return su;
      }
      var token = String(su.data.token);
      var p = ids.length === 1 ? API().print(ids[0], token, reprintIds.indexOf(String(ids[0])) >= 0)
        : API().printBatch(ids, token, reprintIds);
      return p.then(function (r) {
        if (r.ok && r.data && Array.isArray(r.data.pages)) {
          hideReprint();
          startSheet(r.data.pages, 'checks');
          return r;
        }
        if (r.status === 409 && r.data && r.data.prior_renders) {
          say('pay-print-msg', '');
          showReprint(reprintList(r, ids), detailText(r), ids, reprintIds);
          return r;
        }
        if (r.status === 401) { say('pay-print-msg', WORDS.reauth, 'err'); return r; }
        if (r.status === 0) { say('pay-print-msg', WORDS.unreachable, 'err'); return r; }
        say('pay-print-msg', detailText(r, WORDS.printFail), 'err');
        return r;
      });
    });
  }

  function printSelected() { hideReprint(); hideReauth(); return runPrint(selectedIds(), []); }

  function startSheet(pages, mode) {
    var P = PRINT();
    P.buildSheet(pages, doc());
    S.pending = { pages: pages, mode: mode, asked: false, answered: 0 };
    var done = clear($('pay-confirm'));
    if (done) {
      done.hidden = false;
      var b = btn(mode === 'checks' ? 'Done printing' : 'Done with the test page', 'pay-btn');
      b.id = 'pay-done';
      b.addEventListener('click', afterPrint);
      done.appendChild(b);
    }
    say('pay-print-msg', mode === 'checks'
      ? 'Load the paper as each note says, then print at Actual size (100%).'
      : 'Print the test page on plain paper, then hold it over a blank check against the light.');
    if (pages[0] && pages[0].load_note) say('pay-print-msg', pages.map(function (p) { return p.load_note; }).join(' '));
    if (typeof root.print === 'function') root.print();
  }

  function finish() {
    PRINT().clearSheet(doc());
    S.pending = null;
  }

  function afterPrint() {
    var pend = S && S.pending;
    if (!pend || pend.asked) return;
    pend.asked = true;
    var host = clear($('pay-confirm'));
    if (pend.mode !== 'checks') { if (host) host.hidden = true; finish(); say('pay-print-msg', ''); return; }
    pend.pages.forEach(function (pg) {
      var row = el('div', 'pay-row pay-confirm-row');
      row.setAttribute('data-check', pg.check_id);
      row.appendChild(el('div', 'pay-row-main', 'Did check #' + pg.check_number + ' print correctly on the right paper number?'));
      var acts = el('div', 'pay-acts');
      var msg = el('div', 'pay-msg');
      function answered(text) {
        acts.textContent = '';
        msg.textContent = text;
        pend.answered += 1;
        if (pend.answered >= pend.pages.length) { finish(); loadChecks(); }
      }
      var yes = btn('Yes, mark printed', 'pay-btn');
      yes.setAttribute('data-act', 'yes');
      yes.addEventListener('click', function () {
        yes.disabled = true;
        API().markPrinted(pg.check_id).then(function (r) {
          if (r.ok) answered(WORDS.marked);
          else { yes.disabled = false; msg.textContent = detailText(r, 'Couldn’t mark it printed. Try again.'); }
        });
      });
      var no = btn('No, nothing printed', 'pay-act');
      no.setAttribute('data-act', 'no');
      no.addEventListener('click', function () { answered(WORDS.nothingMarked); });
      var vd = btn('Void it', 'pay-act');
      vd.setAttribute('data-act', 'void');
      vd.addEventListener('click', function () {
        vd.disabled = true;
        API().void(pg.check_id, 'Spoiled in printing').then(function (r) {
          if (r.ok) answered(WORDS.voided);
          else { vd.disabled = false; msg.textContent = detailText(r, 'Couldn’t void the check.'); }
        });
      });
      acts.appendChild(yes); acts.appendChild(no); acts.appendChild(vd);
      row.appendChild(acts);
      row.appendChild(msg);
      if (host) host.appendChild(row);
    });
  }

  function alignment(tid) {
    return API().alignment(tid).then(function (r) {
      if (!r.ok) { say('pay-tpl-msg', detailText(r, 'Couldn’t make the test page.'), 'err'); return r; }
      startSheet([r.data], 'alignment');
      return r;
    });
  }

  // ── 5. reconciliation ────────────────────────────────────────────────────────────────────────────────────
  function reconcile() {
    var from = ($('pay-from') || {}).value || '', to = ($('pay-to') || {}).value || '';
    return API().summary(from, to).then(function (r) {
      var host = clear($('pay-recon-list'));
      if (!r.ok) { if (host) host.appendChild(el('div', 'pay-msg err', detailText(r, 'Couldn’t read the totals.'))); return r; }
      var accts = (r.data && r.data.accounts) || [];
      if (!accts.length && host) host.appendChild(el('div', 'small muted', 'No printed or cleared checks in this range.'));
      accts.forEach(function (a) {
        var row = el('div', 'pay-row');
        row.appendChild(el('div', 'pay-row-main', accountLabel(a.bank_account_label || 'Account not on file', a.bank_account_last4)));
        ['printed', 'cleared'].forEach(function (k) {
          var b = a[k] || {};
          var amt = b.amount === null || b.amount === undefined ? 'hidden' : (b.amount_display || fmtUsd(b.amount));
          row.appendChild(el('div', 'small', (k === 'printed' ? 'Printed, not cleared: ' : 'Cleared: ') + (b.checks || 0) + ' checks · ' + amt));
        });
        host.appendChild(row);
      });
      return r;
    });
  }

  // ── loading ──────────────────────────────────────────────────────────────────────────────────────────────
  function loadTemplates() {
    return API().templates(true).then(function (r) {
      S.templates = r.ok && Array.isArray(r.data) ? r.data : [];
      if (!r.ok) say('pay-tpl-msg', detailText(r, 'Couldn’t read the check templates.'), 'err');
      drawTemplates();
      return r;
    });
  }
  function loadChecks() {
    return API().checks(S.filter).then(function (r) {
      S.checks = r.ok && Array.isArray(r.data) ? r.data : [];
      if (!r.ok) say('pay-chk-msg', detailText(r, 'Couldn’t read the checks.'), 'err');
      drawChecks();
      return r;
    });
  }
  function loadPickLists() {
    return Promise.all([API().bankAccounts(), API().payees()]).then(function (rs) {
      S.accounts = rs[0].ok && Array.isArray(rs[0].data) ? rs[0].data : [];
      S.payees = rs[1].ok && Array.isArray(rs[1].data) ? rs[1].data : [];
      fillAccountSelect();
      payeeOptions($('pay-chk-payee') || el('select'));
      var lines = $('pay-batch-lines');
      if (lines && !lines.children.length) addBatchLine();
    });
  }

  function wire() {
    var on = function (id, fn) { var n = $(id); if (n) n.addEventListener('click', fn); };
    on('pay-print-btn', printSelected);
    on('pay-tpl-save', saveTemplate);
    on('pay-tpl-new', function () { openEditor(null); });
    on('pay-chk-save', writeOne);
    on('pay-batch-add', addBatchLine);
    on('pay-batch-save', writeBatch);
    on('pay-recon-go', reconcile);
    var f = $('pay-filter');
    if (f) f.addEventListener('change', function () { S.filter = f.value; loadChecks(); });
    var links = doc().querySelectorAll('[data-flopen]');
    for (var i = 0; i < links.length; i++) {
      (function (b) {
        b.addEventListener('click', function () {
          try {
            if (root.parent && root.parent !== root) root.parent.postMessage({ type: 'tcc:open-layer', layer: b.getAttribute('data-flopen') }, root.location.origin);   // the shell is this same site
          } catch (e) { /* not framed */ }
        });
      })(links[i]);
    }
    if (typeof root.addEventListener === 'function') root.addEventListener('afterprint', afterPrint);
  }

  // Runs on load. Resolves to the status state (null when signed out: no call is made).
  function start() {
    S = fresh();
    var a = root && root.flApi;
    if (!(a && typeof a.authed === 'function' && a.authed())) {
      setBanner(WORDS.signedOut);
      var pb = $('pay-print-btn');
      if (pb) pb.disabled = true;
      return Promise.resolve(null);
    }
    wire();
    openEditor(null);
    return API().status().then(function (st) {
      S.flags = statusState(st);
      applyFlags();
      if (!isLive(S.flags.state)) return S.flags.state;
      return Promise.all([loadTemplates(), loadChecks(), loadPickLists()]).then(function () {
        applyFlags();
        return S.flags.state;
      });
    }, function () { S.flags = statusState(null); applyFlags(); return S.flags.state; });
  }

  return { WORDS: WORDS, FIELD_KEYS: FIELD_KEYS, DEFAULT_BOXES: DEFAULT_BOXES, esc: esc, detailText: detailText,
    statusState: statusState, fmtUsd: fmtUsd, last4Of: last4Of, accountLabel: accountLabel, start: start,
    printSelected: printSelected, afterPrint: afterPrint, alignment: alignment, reconcile: reconcile,
    state: function () { return S; } };
});
