'use strict';
/* W5-14 — the Payroll & Checks screen (layers/payroll/artifact/). Plain node, no dependencies.
   Run:  node tests/w5_14_payroll.test.js   (exit code 1 on failure)

   The real index.html body is parsed into tests/mini_dom.js and the page's three own scripts run in a vm with a
   fake flApi.callX (every call recorded), a fake flDocuments.stepUp, a window.print spy and storage spies.

   1. signed out: zero calls
   2. each status state shows its exact sentence; Print is disabled unless both switches are on
   3. a hostile payee name renders as text; an amount of null shows 'hidden', never $0.00
   4. the print flow: stepUp, then POST .../print with the token; spans placed in inches; window.print once;
      Yes calls mark-printed once and clears the sheet; No calls nothing and clears the sheet
   5. 409 prior_renders shows the checkbox; reprint_confirmed true is sent only after it is ticked
   6. 401 reauth shows 'Sign in again to print checks.'
   7. alignment: no stepUp, the watermark is on the sheet
   8. no localStorage / sessionStorage writes
   9. inchesStyle math; esc; static scan (no innerHTML with data, no inline handlers, no fetch)
   Made-up data only (the Rivergate set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const DIR = 'layers/payroll/artifact/';
const HTML = read(DIR + 'index.html');
const API_SRC = read(DIR + 'payroll-api.js');
const PRINT_SRC = read(DIR + 'payroll-print.js');
const PAGE_SRC = read(DIR + 'payroll.js');
const BODY = HTML.slice(HTML.indexOf('<body>') + 6, HTML.indexOf('</body>'));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 30); i++) await tick(); }
const click = (el) => el.dispatchEvent(new Event('click', { bubbles: true }));
const text = (el) => (el ? el.textContent : '');

const CHECK_ID = 'c1000000-0000-4000-8000-000000000001';
const CHECK_2 = 'c2000000-0000-4000-8000-000000000002';
const TEMPLATE_ID = 't1000000-0000-4000-8000-000000000001';
const R = (data, status) => ({ ok: (status || 200) < 300, status: status || 200, data });
const ON = { records: R({ enabled: true, database_ready: true }), printing: R({ printing_enabled: true, records_enabled: true, database_ready: true, step_up_required: true }) };

const CHECK = (over) => Object.assign({ id: CHECK_ID, template_id: TEMPLATE_ID, check_number: 1001, issue_date: '2026-12-11',
  payee_name: 'Crestwood Roofing', amount: 1250, amount_words: 'One thousand two hundred fifty and 00/100', memo: null,
  status: 'draft', proposed_by_ai: false }, over || {});
const TEMPLATE = { id: TEMPLATE_ID, name: 'Operating checks', bank_account_id: 'a1', bank_account_label: 'Rivergate Operating',
  bank_account_last4: '4321', fields: { payee: { x: 0.1, y: 0.08, w: 0.6, h: 0.03, font_size: 11 } }, next_check_number: 1002, archived: false };
const PAGE = (cid, n, over) => Object.assign({ check_id: cid, template_id: TEMPLATE_ID, check_number: n, render_no: 1,
  page: { size: 'letter', width_in: 8.5, height_in: 11, layout: 'check_on_top' },
  load_note: 'Put check number ' + n + ' face up in the printer. Print at Actual size (100%).',
  items: [{ key: 'payee', text: 'Crestwood Roofing', x_in: 0.85, y_in: 0.88, w_in: 5.1, h_in: 0.33, font_pt: 11, align: 'left', line: false, outline: false },
    { key: 'amount_numeric', text: '**1,250.00', x_in: 6.375, y_in: 0.88, w_in: 1.7, h_in: 0.33, font_pt: 11, align: 'right', line: false, outline: false },
    { key: 'signature', text: '', x_in: 4.675, y_in: 2.2, w_in: 3.4, h_in: 0.33, font_pt: 11, align: 'left', line: true, outline: false }] }, over || {});

/* load(opts): the page in a vm. opts.authed (default true), opts.status ({records, printing}), opts.respond(m, p, b)
   for everything else, opts.stepUp (the flDocuments.stepUp answer). */
function load(opts) {
  opts = opts || {};
  const doc = createDocument(BODY);
  const calls = [], stepUps = [], prints = [], storage = [], posted = [];
  const listeners = {};
  const spyStore = (name) => ({ setItem: (k) => storage.push(name + ':' + k), removeItem: (k) => storage.push(name + ':-' + k),
    getItem: () => null, clear: () => storage.push(name + ':clear'), key: () => null, length: 0 });
  const win = { document: doc, console, setTimeout, clearTimeout, Promise, JSON, Math, Number, String, Array, Object, isFinite,
    localStorage: spyStore('local'), sessionStorage: spyStore('session'),
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    print: () => { prints.push(doc.getElementById('pay-print-sheet') ? doc.getElementById('pay-print-sheet').textContent : null); } };
  win.window = win;
  win.location = { origin: 'https://board.test' };
  win.parent = { postMessage: (m, o) => { posted.push(m); posted.origins = (posted.origins || []).concat([o]); } };
  const status = opts.status || ON;
  win.flApi = {
    authed: () => opts.authed !== false,
    authExpired: () => false,
    callX: (m, p, b) => {
      calls.push({ m, p, b: b === undefined ? undefined : JSON.parse(JSON.stringify(b)) });
      if (m === 'GET' && p === '/api/payroll/status') return Promise.resolve(status.records);
      if (m === 'GET' && p === '/api/payroll/print/status') return Promise.resolve(status.printing);
      const r = opts.respond ? opts.respond(m, p, b) : null;
      if (r) return Promise.resolve(r);
      if (m === 'GET' && p.indexOf('/api/payroll/templates') === 0) return Promise.resolve(R([TEMPLATE]));
      if (m === 'GET' && p.indexOf('/api/payroll/checks') === 0) return Promise.resolve(R(opts.checks || [CHECK()]));
      if (m === 'GET' && p === '/api/admin-records/kinds') return Promise.resolve(R({ source: 'table', kinds: [{ kind: 'vendor', readable: true }, { kind: 'bank_account', readable: true }] }));
      if (m === 'GET' && p === '/api/admin-records?kind=bank_account') return Promise.resolve(R([{ id: 'a1', kind: 'bank_account', label: 'Rivergate Operating', details: { last4: '4321' } }, { id: 'a2', kind: 'bank_account', label: 'Brook Savings', details: {} }]));
      if (m === 'GET' && p === '/api/admin-records?kind=vendor') return Promise.resolve(R([{ id: 'v1', kind: 'vendor', label: 'Crestwood Roofing' }]));
      return Promise.resolve({ ok: false, status: 0, data: null });
    },
  };
  const suQueue = Array.isArray(opts.stepUps) ? opts.stepUps.slice() : null;
  win.flDocuments = { stepUp: () => { stepUps.push(1); return Promise.resolve((suQueue && suQueue.length ? suQueue.shift() : null) || opts.stepUp || R({ token: 'tok-1', expires_in: 300 })); } };
  const signIns = [];
  if (opts.signIn) win.flAuth = { configured: () => true, email: () => 'owner@rivergate.example', signIn: (e, pw) => { signIns.push([e, pw]); return Promise.resolve(opts.signIn(e, pw)); } };
  const ctx = vm.createContext(win);
  const run = (src, name) => vm.runInContext(src, ctx, { filename: name });
  run(API_SRC, 'payroll-api.js');
  run(PRINT_SRC, 'payroll-print.js');
  run(PAGE_SRC, 'payroll.js');
  return { doc, win, calls, stepUps, signIns, prints, storage, posted, listeners,
    $: (id) => doc.getElementById(id), banner: () => text(doc.getElementById('pay-status')).trim(),
    sheet: () => doc.getElementById('pay-print-sheet') };
}
function pick(W, id) {
  const box = W.doc.querySelector('.pay-pick[data-id="' + id + '"]');
  if (box) { box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true })); }
  return box;
}
const posts = (W, re) => W.calls.filter((c) => c.m === 'POST' && re.test(c.p));

(async () => {
  section('1. signed out: zero calls');
  {
    const W = load({ authed: false });
    await settle();
    eq(W.calls.length, 0, 'signed out: no API call at all');
    eq(W.banner(), 'Sign in to the Command Center to see your check records.', 'signed out: its sentence');
    ok(W.$('pay-print-btn').disabled, 'signed out: Print disabled');
  }

  section('2. status states');
  const STATES = [
    ['403', { records: R({ detail: 'Checks need financial access. Ask the owner of this account.' }, 403), printing: R({ detail: 'x' }, 403) },
      'Checks need financial access. Ask the owner of this account.', true],
    ['records off', { records: R({ enabled: false, database_ready: true }), printing: R({ printing_enabled: false, database_ready: true }) },
      'Payroll and check writing are not turned on yet.', true],
    ['printing off', { records: R({ enabled: true, database_ready: true }), printing: R({ printing_enabled: false, database_ready: true }) },
      'Checks can be written as records, but printing is not turned on yet.', true],
    ['db missing', { records: R({ enabled: true, database_ready: false }), printing: R({ printing_enabled: true, database_ready: false }) },
      'Payroll needs a database update that has not been applied yet.', true],
    ['db missing (503)', { records: R({ error: 'database_update_needed', detail: 'x' }, 503), printing: R(null, 0) },
      'Payroll needs a database update that has not been applied yet.', true],
    ['ready', ON, 'Checks print on your own pre-printed check stock. You sign each one by hand. Nothing here pays anyone.', false],
  ];
  for (const [name, status, sentence, disabled] of STATES) {
    const W = load({ status });
    await settle();
    eq(W.banner(), sentence, name + ': its exact sentence');
    eq(W.$('pay-print-btn').disabled, disabled, name + ': Print ' + (disabled ? 'disabled' : 'enabled'));
    if (name === '403' || name.indexOf('db missing') === 0) {
      eq(W.calls.map((c) => c.p).sort(), ['/api/payroll/print/status', '/api/payroll/status'], name + ': only the two status calls');
    }
  }
  {
    const W = load({ status: STATES[2][1] });
    await settle();
    const p = W.doc.querySelector('.pay-pick');
    ok(p && p.disabled, 'printing off: a draft\'s pick box is disabled');
    ok(!W.$('pay-chk-save').disabled, 'printing off: writing a check record is still allowed');
  }
  {
    const W = load({ status: STATES[1][1] });
    await settle();
    ok(W.$('pay-chk-save').disabled, 'records off: Record the check is disabled');
  }

  section('3. hostile text and hidden amounts');
  {
    const W = load({ checks: [CHECK({ payee_name: '<img src=x onerror=1>', amount: null, amount_words: null })] });
    await settle();
    const row = W.doc.querySelector('.pay-check');
    ok(row && text(row).indexOf('<img src=x onerror=1>') >= 0, 'the hostile name is shown as text');
    eq(W.doc.querySelectorAll('.pay-check img').length, 0, 'no img element was created');
    eq(text(row.querySelector('.pay-amount')), 'hidden', 'amount null shows hidden');
    ok(text(row).indexOf('$0.00') < 0 && text(row).indexOf('$0') < 0, 'never $0');
    const sel = W.$('pay-tpl-account');
    eq(Array.prototype.map.call(sel.querySelectorAll('option'), (o) => o.textContent), ['Rivergate Operating ending 4321', 'Brook Savings'],
      'bank account select: label ending last4, or the label alone');
    const P = require(path.join(ROOT, DIR + 'payroll.js'));
    eq(P.fmtUsd(1250), '$1,250.00', 'fmtUsd formats dollars');
    eq(P.fmtUsd(0), '$0.00', 'a real zero is data');
    eq(P.fmtUsd(null), 'hidden', 'null is hidden');
  }

  section('4. the print flow');
  {
    const W = load({ respond: (m, p) => {
      if (m === 'POST' && p === '/api/payroll/checks/' + CHECK_ID + '/print') return R({ pages: [PAGE(CHECK_ID, 1001)], printed: false, note: 'x' });
      if (m === 'POST' && /mark-printed$/.test(p)) return R(CHECK({ status: 'printed' }));
      return null;
    } });
    await settle();
    ok(pick(W, CHECK_ID), 'the draft has a pick box');
    click(W.$('pay-print-btn'));
    await settle();
    eq(W.stepUps.length, 1, 'stepUp was called once');
    const pr = posts(W, /\/print$/);
    eq(pr.length, 1, 'one print call');
    eq(pr[0] && pr[0].p, '/api/payroll/checks/' + CHECK_ID + '/print', 'POST to the check\'s print path');
    eq(pr[0] && pr[0].b, { step_up_token: 'tok-1', reprint_confirmed: false }, 'the body carries the step-up token');
    const sheet = W.sheet();
    ok(sheet, 'the sheet is on the page');
    const spans = sheet ? sheet.querySelectorAll('span.pp-item') : [];
    eq(spans.length, 3, 'three items drawn');
    eq(spans[0] && spans[0].style.left, '0.85in', 'payee left is 0.85in');
    eq(spans[0] && spans[0].style.top, '0.88in', 'payee top is 0.88in');
    eq(spans[0] && spans[0].style.fontSize, '11pt', 'font in points');
    eq(spans[1] && spans[1].style.textAlign, 'right', 'the figure is right aligned');
    eq(spans[0] && spans[0].textContent, 'Crestwood Roofing', 'text through textContent');
    ok(spans[2] && /solid/.test(spans[2].style.borderBottom), 'the signature is a line');
    eq(sheet.querySelectorAll('.pp-page').length, 1, 'one page');
    eq(sheet.querySelector('.pp-page').style.width, '8.5in', 'page width 8.5in');
    eq(W.prints.length, 1, 'window.print called once');
    ok(W.doc.getElementById('pay-print-style') && /@page\{size:letter;margin:0\}/.test(W.doc.getElementById('pay-print-style').textContent), 'the print style sets the letter page with no margin');
    eq(posts(W, /mark-printed/).length, 0, 'nothing is marked printed before the person answers');
    (W.listeners.afterprint || []).forEach((fn) => fn(new Event('afterprint')));
    await settle();
    const q = W.doc.querySelector('.pay-confirm-row');
    eq(q && text(q.querySelector('.pay-row-main')), 'Did check #1001 print correctly on the right paper number?', 'the question names the number');
    click(q.querySelector('[data-act="yes"]'));
    await settle();
    eq(posts(W, /mark-printed/).map((c) => c.p), ['/api/payroll/checks/' + CHECK_ID + '/mark-printed'], 'Yes calls mark-printed exactly once');
    ok(!W.sheet(), 'Yes clears the sheet');
    ok(W.doc.body.textContent.indexOf('**1,250.00') < 0, 'no amount is left in the DOM');
  }
  {
    const W = load({ respond: (m, p) => (m === 'POST' && /\/print$/.test(p) ? R({ pages: [PAGE(CHECK_ID, 1001)] }) : null) });
    await settle();
    pick(W, CHECK_ID);
    click(W.$('pay-print-btn'));
    await settle();
    click(W.$('pay-done'));               // the fallback when afterprint never fires
    await settle();
    click(W.doc.querySelector('.pay-confirm-row [data-act="no"]'));
    await settle();
    eq(posts(W, /mark-printed|void/).length, 0, 'No makes no mark-printed (or void) call');
    ok(!W.sheet(), 'No clears the sheet');
    ok(/still a draft/.test(text(W.$('pay-confirm'))), 'No says the check is still a draft');
  }
  {
    const W = load({ checks: [CHECK(), CHECK({ id: CHECK_2, check_number: 1002 })],
      respond: (m, p) => (m === 'POST' && p === '/api/payroll/checks/print-batch' ? R({ pages: [PAGE(CHECK_ID, 1001), PAGE(CHECK_2, 1002)] }) : null) });
    await settle();
    pick(W, CHECK_ID); pick(W, CHECK_2);
    click(W.$('pay-print-btn'));
    await settle();
    const b = posts(W, /print-batch/);
    eq(b.length === 1 && b[0].b, { check_ids: [CHECK_ID, CHECK_2], step_up_token: 'tok-1', reprint_check_ids: [] }, 'two picks use print-batch');
    const pages = W.sheet().querySelectorAll('.pp-page');
    eq([pages[0].style.pageBreakAfter, pages[1].style.pageBreakAfter], ['always', 'auto'], 'a break after every page but the last (no blank sheet of stock)');
    eq(W.sheet().querySelectorAll('.pp-page').length, 2, 'two pages');
    click(W.$('pay-done'));
    await settle();
    eq(W.doc.querySelectorAll('.pay-confirm-row').length, 2, 'one question per check');
    click(W.doc.querySelector('.pay-confirm-row [data-act="no"]'));
    await settle();
    ok(W.sheet(), 'the sheet stays until every check is answered');
    click(W.doc.querySelectorAll('.pay-confirm-row')[1].querySelector('[data-act="no"]'));
    await settle();
    ok(!W.sheet(), 'the sheet is cleared once every check is answered');
  }

  section('5. reprint guard');
  {
    let n = 0;
    const W = load({ respond: (m, p, b) => {
      if (m === 'POST' && /\/print$/.test(p)) {
        n++;
        if (!b.reprint_confirmed) return R({ detail: 'This check was already sent to the printer 1 time(s). Only print again if no copy came out or you destroyed it.', prior_renders: 1 }, 409);
        return R({ pages: [PAGE(CHECK_ID, 1001, { render_no: 2 })] });
      }
      return null;
    } });
    await settle();
    pick(W, CHECK_ID);
    click(W.$('pay-print-btn'));
    await settle();
    const box = W.$('pay-reprint-ok');
    ok(box && !W.$('pay-reprint').hidden, '409 prior_renders shows the box');
    ok(/1 time\(s\)/.test(text(W.$('pay-reprint'))), 'the count is shown');
    ok(text(W.$('pay-reprint')).indexOf('No copy came out, or I destroyed it') >= 0, 'the checkbox label');
    ok(!W.sheet() && W.prints.length === 0, 'nothing printed on the 409');
    click(W.$('pay-reprint-go'));
    await settle();
    eq(n, 1, 'Print again does nothing before the box is ticked');
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    click(W.$('pay-reprint-go'));
    await settle();
    const all = posts(W, /\/print$/);
    eq(all.map((c) => c.b.reprint_confirmed), [false, true], 'reprint_confirmed is true only on the ticked retry');
    eq(W.prints.length, 1, 'the retry printed');
  }

  section('5b. batch reprint is confirmed per check');
  {
    const W = load({ checks: [CHECK(), CHECK({ id: CHECK_2, check_number: 1002 })], respond: (m, p, b) => {
      if (m === 'POST' && p === '/api/payroll/checks/print-batch') {
        const ok = b.reprint_check_ids || [];
        const left = [[CHECK_ID, 1001, 1], [CHECK_2, 1002, 3]].filter((x) => ok.indexOf(x[0]) < 0);
        if (left.length) {
          return R({ detail: 'These checks were already sent to the printer: #1001 (1 time), #1002 (3 times). Only print them again if no copy came out or you destroyed it.',
            check_id: left[0][0], prior_renders: left[0][2], reprints: left.map((x) => ({ check_id: x[0], check_number: x[1], prior_renders: x[2] })) }, 409);
        }
        return R({ pages: [PAGE(CHECK_ID, 1001, { render_no: 2 }), PAGE(CHECK_2, 1002, { render_no: 4 })] });
      }
      return null;
    } });
    await settle();
    pick(W, CHECK_ID); pick(W, CHECK_2);
    click(W.$('pay-print-btn'));
    await settle();
    const host = text(W.$('pay-reprint'));
    ok(host.indexOf('Check #1001: sent to the printer 1 time(s) before.') >= 0, 'the panel names check 1001 with its count');
    ok(host.indexOf('Check #1002: sent to the printer 3 time(s) before.') >= 0, 'the panel names check 1002 with its count');
    const boxes = W.doc.querySelectorAll('.pay-reprint-box');
    eq(boxes.length, 2, 'one box per earlier-printed check');
    boxes[0].checked = true;
    boxes[0].dispatchEvent(new Event('change', { bubbles: true }));
    ok(W.$('pay-reprint-go').disabled, 'one box ticked: Print again still waits');
    click(W.$('pay-reprint-go'));
    await settle();
    eq(posts(W, /print-batch/).length, 1, 'no retry until every listed check is confirmed');
    boxes[1].checked = true;
    boxes[1].dispatchEvent(new Event('change', { bubbles: true }));
    click(W.$('pay-reprint-go'));
    await settle();
    eq(posts(W, /print-batch/).map((c) => c.b.reprint_check_ids), [[], [CHECK_ID, CHECK_2]], 'the retry confirms exactly the checks shown');
    eq(W.prints.length, 1, 'the confirmed retry printed');
  }

  section('6. step-up refused');
  {
    const W = load({ stepUp: { ok: false, status: 401, data: { detail: { error: 'reauth_required', message: 're-authenticate to open sensitive documents' } } } });
    await settle();
    pick(W, CHECK_ID);
    click(W.$('pay-print-btn'));
    await settle();
    eq(text(W.$('pay-print-msg')), 'Sign in again to print checks.', '401 reauth shows its sentence');
    eq(posts(W, /\/print/).length, 0, 'no print call without a token');
    ok(W.$('pay-reauth') && !W.$('pay-reauth').hidden && W.$('pay-reauth-pw'), 'a 401 offers a way to sign in again on this page');
  }
  {
    const REAUTH = { ok: false, status: 401, data: { detail: { error: 'reauth_required', message: 'x' } } };
    const W = load({ stepUps: [REAUTH], signIn: () => ({}), respond: (m, p) => (m === 'POST' && /\/print$/.test(p) ? R({ pages: [PAGE(CHECK_ID, 1001)] }) : null) });
    await settle();
    pick(W, CHECK_ID);
    click(W.$('pay-print-btn'));
    await settle();
    W.$('pay-reauth-pw').value = 'made-up-pass';
    click(W.$('pay-reauth-ok'));
    await settle();
    eq(W.signIns, [['owner@rivergate.example', 'made-up-pass']], 'the person signs in again with their own address');
    eq(W.$('pay-reauth').hidden, true, 'the sign-in panel closes');
    eq(W.stepUps.length, 2, 'the step-up is minted again after the sign-in');
    eq(posts(W, /\/print$/).length, 1, 'then the check is printed');
    eq(W.prints.length, 1, 'window.print once');
  }
  {
    const W = load({ signIn: () => ({ error: 'Invalid login credentials' }), stepUp: { ok: false, status: 401, data: null } });
    await settle();
    pick(W, CHECK_ID);
    click(W.$('pay-print-btn'));
    await settle();
    W.$('pay-reauth-pw').value = 'wrong';
    click(W.$('pay-reauth-ok'));
    await settle();
    eq(text(W.$('pay-reauth-msg')), 'That password didn’t match. Try again.', 'a wrong password says so');
    eq(W.$('pay-reauth-pw').value, '', 'the password field is cleared');
    eq(posts(W, /\/print/).length, 0, 'nothing printed');
  }
  {
    const W = load({ stepUp: { ok: false, status: 0, data: null } });
    await settle();
    pick(W, CHECK_ID);
    click(W.$('pay-print-btn'));
    await settle();
    eq(text(W.$('pay-print-msg')), 'Couldn’t reach Foundation Layer. Check your connection and try again.', 'no network is not "sign in again"');
    ok(W.$('pay-reauth').hidden, 'no sign-in panel when the network is down');
  }
  {
    const W = load({ respond: (m, p) => (m === 'POST' && /\/print$/.test(p) ? R({ detail: { error: 'step_up_required', message: 'Sign in again to print checks.' } }, 401) : null) });
    await settle();
    pick(W, CHECK_ID);
    click(W.$('pay-print-btn'));
    await settle();
    eq(text(W.$('pay-print-msg')), 'Sign in again to print checks.', 'a 401 from print shows the sentence');
  }

  section('7. alignment');
  {
    const W = load({ status: { records: R({ enabled: false, database_ready: true }), printing: R({ printing_enabled: false, database_ready: true }) },
      respond: (m, p) => (m === 'GET' && /\/alignment$/.test(p) ? R({ template_id: TEMPLATE_ID, page: { size: 'letter', width_in: 8.5, height_in: 11, layout: 'check_on_top' },
        watermark: 'ALIGNMENT TEST - NOT A CHECK', items: [{ key: 'payee', text: 'Pay to', x_in: 0.85, y_in: 0.88, w_in: 5.1, h_in: 0.33, font_pt: 11, align: 'left', line: false, outline: true }] }) : null) });
    await settle();
    const b = W.doc.querySelector('[data-template="' + TEMPLATE_ID + '"] [data-act="align"]');
    ok(b && !b.disabled, 'the test-page button works with both switches off');
    click(b);
    await settle();
    eq(W.stepUps.length, 0, 'alignment makes no stepUp call');
    eq(W.calls.filter((c) => /alignment/.test(c.p)).map((c) => c.m + ' ' + c.p), ['GET /api/payroll/templates/' + TEMPLATE_ID + '/alignment'], 'one alignment GET');
    eq(text(W.sheet().querySelector('.pp-watermark')), 'ALIGNMENT TEST - NOT A CHECK', 'the watermark is on the sheet');
    ok(/dashed/.test(W.sheet().querySelector('span.pp-item').style.border), 'boxes are outlined');
    eq(W.prints.length, 1, 'printed once');
    click(W.$('pay-done'));
    await settle();
    ok(!W.sheet(), 'done clears the test page');
    eq(posts(W, /./).length, 0, 'alignment writes nothing');
  }

  section('8. storage, links');
  {
    const W = load({ respond: (m, p) => (m === 'POST' && /\/print$/.test(p) ? R({ pages: [PAGE(CHECK_ID, 1001)] }) : null) });
    await settle();
    pick(W, CHECK_ID);
    click(W.$('pay-print-btn'));
    await settle();
    click(W.$('pay-done'));
    await settle();
    click(W.doc.querySelector('.pay-confirm-row [data-act="no"]'));
    await settle();
    eq(W.storage, [], 'no localStorage or sessionStorage write');
    const link = W.doc.querySelector('[data-flopen="employees"]');
    eq(text(link), 'Checks Quinn proposed wait in Employees, Waiting for your OK', 'the Employees link sentence');
    click(link);
    eq(W.posted, [{ type: 'tcc:open-layer', layer: 'employees' }], 'the link opens the Employees tile');
    eq(W.posted.origins, ['https://board.test'], 'the message is addressed to this site only, never "*"');
  }

  section('9. pure helpers and static scan');
  {
    const PR = require(path.join(ROOT, DIR + 'payroll-print.js'));
    eq(PR.inchesStyle({ x_in: 0.85, y_in: 0.88, w_in: 5.1, h_in: 0.33, font_pt: 11, align: 'left' }),
      { position: 'absolute', left: '0.85in', top: '0.88in', width: '5.1in', height: '0.33in', fontSize: '11pt', textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden' },
      'inchesStyle is exact');
    eq(PR.inchesStyle({ x_in: 4.675, y_in: 2.2, w_in: 3.4, h_in: 0.33, font_pt: 8, align: 'right' }).left, '4.675in', 'three decimals kept');
    eq(PR.inchesStyle({ align: 'center' }).textAlign, 'left', 'only left or right');
    const P = require(path.join(ROOT, DIR + 'payroll.js'));
    eq(P.esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;', 'esc escapes all five characters');
    eq(P.statusState(null).state, 'error', 'no answer is an error, never ready');
    const REC_ON = R({ enabled: true, database_ready: true });
    eq(P.statusState({ records: REC_ON, printing: R({ detail: 'Not Found' }, 404) }),
      { state: 'print_not_on_server', sentence: 'Checks can be written as records, but printing is not on this server yet.', canWrite: true, canPrint: false },
      'a 404 from /print/status never claims the switch is off');
    eq(P.statusState({ records: REC_ON, printing: R(null, 500) }).state, 'print_unknown', 'a 500 from /print/status is its own state');
    eq(P.statusState({ records: REC_ON, printing: { ok: false, status: 0, data: null } }).sentence,
      'Checks can be written as records, but the printing status could not be read. Reload in a moment.', 'no answer from /print/status says so');
    eq(P.statusState({ records: REC_ON, printing: R({ printing_enabled: false, database_ready: true }) }).state, 'printing_off', 'only a real false is "off"');
    const PR2 = require(path.join(ROOT, DIR + 'payroll-print.js'));
    ok(/@media print\{html,body\{margin:0 !important;padding:0 !important/.test(PR2.PRINT_CSS), 'print resets the body padding (artifact.css pads 16px)');
    ok(/\.pp-page:last-child\{page-break-after:auto/.test(PR2.PRINT_CSS), 'no break after the last page');
    ok(/\.pp-item\{[^}]*font-family:"Courier New"/.test(PR2.PRINT_CSS), 'items print in Courier New');
    eq(PR2.FONT_CHAR_EM, 0.6, 'Courier New is 0.6 em per character: the server (check_render._CHAR_EM) assumes the same');
    eq(P.detailText({ data: { detail: [{ msg: 'Value error, Each check can appear once.' }] } }), 'Each check can appear once.', 'pydantic list detail');
    const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');   // the scan reads code, not comments
    [['payroll.js', code(PAGE_SRC)], ['payroll-api.js', code(API_SRC)], ['payroll-print.js', code(PRINT_SRC)]].forEach(([name, src]) => {
      ok(src.length > 2000, name + ': derive-zero, the scan has code to read');
      ok(!/innerHTML/.test(src), name + ': no innerHTML');
      ok(!/\bfetch\(/.test(src), name + ': no hand-rolled fetch');
      ok(!/localStorage|sessionStorage|flTileState|caches\./.test(src), name + ': no storage');
      ok(!/\bon(click|change|input|load|error)\s*=/.test(src), name + ': no inline handler');
    });
    ok(!/\son[a-z]+="/i.test(HTML), 'index.html: no inline handlers');
    ['../../../artifact.css', '../../../shared/fl-auth.js?v=', '../../../shared/fl-api.js?v=', '../../../shared/fl-state.js?v=',
      '../../../shared/fl-approvals.js?v=', 'payroll-api.js', 'payroll.js', 'payroll-print.js'].forEach((s) => ok(HTML.indexOf(s) >= 0, 'index.html links ' + s));
    ok(HTML.indexOf('src="payroll-api.js"') < HTML.indexOf('src="payroll.js"') && HTML.indexOf('src="payroll-print.js"') < HTML.indexOf('src="payroll.js"'),
      'page scripts load before payroll.js');
    ok(!/micr|routing|account_number/i.test(PAGE_SRC.replace(/'account_number'/g, '') + PRINT_SRC), 'no MICR or routing anywhere in the page scripts');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
