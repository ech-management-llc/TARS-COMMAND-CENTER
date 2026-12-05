'use strict';
/* W2-20 — Vendors & Payables, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_20_payables.test.js   (exit code 1 on failure)

   1. shared/fl-api-payables.js — the client's paths and methods, and the pure rules: "withheld" and
      "not known yet" are never "$0"; due states; the paid-from account (column, else the id staged in
      details before patch 057); add/edit payloads (an edit by someone who cannot see amounts never
      sends one); mark paid is a record with a date; filters; plain words for refusals.
   2. The tile itself — its inline script run against tests/mini_dom.js with a fake API: rows drawn with
      every value escaped, amounts withheld for an uncleared reader, the totals, mark paid / void /
      reopen / delete / add / edit sending exactly the right requests, the frozen no-access wording,
      and an honest "not available" when the summary route is missing.
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, EventTarget, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 10); i++) await tick(); }

const HELPER = read('shared/fl-api-payables.js');
const PAGE = read('layers/vendors-payables/artifact/index.html');

// ── a fake API: routes keyed "METHOD /path" -> {status, data} (or a function of the body) ──
function fakeApi(routes) {
  const calls = [];
  return {
    calls,
    authed: () => true,
    authExpired: () => false,
    callX(method, p, body) {
      calls.push({ method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
      const key = method + ' ' + p.split('?')[0];
      let r = routes[key];
      if (typeof r === 'function') r = r(body, p);
      if (!r) r = { status: 404, data: { detail: 'Not Found' } };
      return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, data: r.data === undefined ? {} : r.data });
    },
  };
}

function loadHelper(win) {
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(HELPER, ctx);
  return win.flPayables;
}

const A = '11111111-aaaa-4aaa-8aaa-111111111111';   // a bank account record
const B = '22222222-bbbb-4bbb-8bbb-222222222222';   // a vendor record
const BILL1 = '33333333-cccc-4ccc-8ccc-333333333333';
const BILL2 = '44444444-dddd-4ddd-8ddd-444444444444';
const BILL3 = '55555555-eeee-4eee-8eee-555555555555';

(async function main() {
  // ══ 1. the helper ══════════════════════════════════════════════════════════════════════
  section('1. shared/fl-api-payables.js');
  {
    const api = fakeApi({});
    const P = loadHelper({ flApi: api });
    ok(P && typeof P.list === 'function', 'window.flPayables is defined');
    await P.list({ status: 'unpaid', property_id: '', work_order_id: B });
    await P.get(BILL1);
    await P.create({ item: 'x' });
    await P.update(BILL1, { status: 'void' });
    await P.del(BILL1);
    await P.summary({ entity_code: 'RIVERGATE_A' });
    eq(api.calls.map(c => c.method + ' ' + c.path), [
      'GET /api/payables?status=unpaid&work_order_id=' + B,
      'GET /api/payables/' + BILL1, 'POST /api/payables', 'PATCH /api/payables/' + BILL1,
      'DELETE /api/payables/' + BILL1, 'GET /api/payables/summary?entity_code=RIVERGATE_A'],
      'every call goes through callX with the right method and path (blank filters left out)');
    const none = loadHelper({});
    eq(await none.list(), { ok: false, status: 0, data: null }, 'no API helper: a status-0 answer, never a throw');

    // amounts
    eq(P.amountText(1250.5, true), '$1,250.50', 'a known amount');
    eq(P.amountText(0, true), '$0.00', 'a real zero stays a zero');
    eq(P.amountText(null, true), 'not known yet', 'a missing amount for a cleared reader is "not known yet", not $0');
    eq(P.amountText(null, false), 'withheld', 'an uncleared reader sees "withheld"');
    eq(P.amountText(500, false), 'withheld', 'withheld even if a figure slipped through');
    eq(P.amountText(null, null), 'not shown', 'visibility unknown: neither $0 nor a guess');
    eq(P.bucketText({ count: 0, total: 0, unknown_amount: 0 }, true), '$0.00', 'an empty bucket is a measured zero');
    eq(P.bucketText({ count: 2, total: null, unknown_amount: 2 }, true), 'amount not known yet', 'all unknown');
    eq(P.bucketText({ count: 3, total: 400, unknown_amount: 1 }, true), '$400.00 + 1 without an amount', 'a partial total says so');
    eq(P.bucketText({ count: 3, total: null, unknown_amount: null }, false), 'withheld', 'a withheld bucket');

    // due states
    const today = '2027-03-10';
    eq(P.dueState({ status: 'unpaid', due_date: '2027-03-09' }, today), 'overdue', 'yesterday is overdue');
    eq(P.dueState({ status: 'unpaid', due_date: '2027-03-10' }, today), 'due-soon', 'today is due soon');
    eq(P.dueState({ status: 'unpaid', due_date: '2027-03-17' }, today), 'due-soon', 'today + 7 is due soon');
    eq(P.dueState({ status: 'unpaid', due_date: '2027-03-18' }, today), 'upcoming', 'today + 8 is upcoming');
    eq(P.dueState({ status: 'unpaid', due_date: null }, today), 'no-date', 'no due date');
    eq(P.dueState({ status: 'paid', due_date: '2027-01-01' }, today), 'paid', 'paid is paid, never overdue');
    eq(P.addDays('2027-02-25', 7), '2027-03-04', 'day arithmetic crosses a month');

    // paid-from
    eq(P.paidFromOf({ paid_from_account_id: A, details: { paid_from_account_id: B } }), A, 'the column wins');
    eq(P.paidFromOf({ paid_from_account_id: null, details: { paid_from_account_id: A } }), A, 'the staged id stands in before patch 057');
    eq(P.paidFromOf({ details: { paid_from_account_id: 'nope' } }), null, 'only a well-formed id counts');
    eq(P.accountLabel({ label: 'Operating', details: { last4: '4242', routing_number: '000000000' } }), 'Operating ··4242',
      'an account shows its name and last four only');
    eq(P.accountLabel({ label: 'Reserve', details: { last4: '123456789' } }), 'Reserve', 'a malformed last-4 is not shown');

    // add / edit
    eq(P.buildBill({ item: '  ' }).ok, false, 'a bill needs a description');
    eq(P.buildBill({ item: 'Gutters', amount: '$1,250.5', due_date: '2027-04-01', vendor_id: B }),
      { ok: true, body: { item: 'Gutters', amount: 1250.5, due_date: '2027-04-01', vendor_id: B } }, 'a new bill (blanks left out)');
    eq(P.buildBill({ item: 'Gutters', amount: '' }).body, { item: 'Gutters' }, 'a blank amount on a new bill is left unknown');
    eq(P.buildBill({ item: 'Gutters', amount: '0' }).body.amount, 0, 'a typed 0 is kept');
    eq(P.buildBill({ item: 'G', amount: '-5' }).ok, false, 'a negative amount is refused');
    eq(P.buildBill({ item: 'G', amount: 'abc' }).ok, false, 'a non-number is refused');
    eq(P.buildBill({ item: 'G', amount: '1000000000000' }).ok, false, 'more than the column holds is refused');
    const old = { item: 'Old', amount: 90, notes: 'n', vendor_id: B, entity_code: 'RIVERGATE_A' };
    eq(P.buildBill({ item: 'Old', amount: '', notes: '', vendor_id: B, entity_code: 'RIVERGATE_A' }, old).body,
      { item: 'Old', amount: null, entity_code: 'RIVERGATE_A', vendor_id: B, notes: null },
      'an edit sends a cleared field as null');
    ok(!('amount' in P.buildBill({ item: 'Old', amount: '', keepAmount: true }, old).body),
      'an edit by someone who cannot see amounts never sends one');
    // fix round 1, C-1: a picker that cannot list the stored record reads blank; that is not a change
    const stored = { item: 'Roof', vendor_id: '11111111-1111-4111-8111-111111111111', work_order_id: '22222222-2222-4222-8222-222222222222',
      property_id: '33333333-3333-4333-8333-333333333333', entity_code: 'RIVERGATE_A', notes: 'n' };
    const blankPickers = { item: 'Roof', vendor_id: '', work_order_id: '', property_id: '', entity_code: '', notes: 'n', keepAmount: true };
    eq(P.buildBill(blankPickers, stored, Object.assign({}, blankPickers)).body, { item: 'Roof' },
      'an edit opened with blank pickers sends no link it did not change (the review probe)');
    eq(P.buildBill(Object.assign({}, blankPickers, { notes: 'net 30' }), stored, Object.assign({}, blankPickers)).body,
      { item: 'Roof', notes: 'net 30' }, 'a notes-only edit sends only the note');
    eq(P.buildBill(Object.assign({}, blankPickers, { vendor_id: B }), stored, Object.assign({}, blankPickers)).body,
      { item: 'Roof', vendor_id: B }, 'a picker the person changed is sent');
    const openedFull = { item: 'Roof', vendor_id: B, entity_code: 'RIVERGATE_A', notes: 'n', keepAmount: true };
    eq(P.buildBill(Object.assign({}, openedFull, { vendor_id: '' }), stored, openedFull).body, { item: 'Roof', vendor_id: null },
      'a link the person blanked is cleared on purpose');

    // mark paid / void / reopen
    eq(P.markPaidPatch({ details: null }, '', null).ok, false, 'mark paid needs a date');
    eq(P.markPaidPatch({ details: null }, '2027-03-10', 'x').ok, false, 'a bad account id is refused');
    eq(P.markPaidPatch({ details: { invoice: 'RG-7' } }, '2027-03-10', A).body,
      { status: 'paid', paid_date: '2027-03-10', paid_from_account_id: A },
      'mark paid records the date and the account (the gated top-level field only; details are never sent)');
    eq(P.markPaidPatch({ details: { invoice: 'RG-7' } }, '2027-03-10', '').body, { status: 'paid', paid_date: '2027-03-10' },
      'no account: only the date');
    eq(P.markPaidPatch({ paid_from_account_id: A }, '2027-03-10', '').body,
      { status: 'paid', paid_date: '2027-03-10', paid_from_account_id: null },
      'choosing "not recorded" clears an account recorded before');
    eq(P.markPaidPatch({ paid_from_account_id: A }, '2027-03-10', '', '').body, { status: 'paid', paid_date: '2027-03-10' },
      'fix round 1, C-1: an account the picker could not list (it opened blank) is left as recorded');
    eq(P.markPaidPatch({ paid_from_account_id: A }, '2027-03-10', A, A).body, { status: 'paid', paid_date: '2027-03-10' },
      'an unchanged account is not re-sent');
    eq(P.markPaidPatch({ paid_from_account_id: null }, '2027-03-10', A, '').body,
      { status: 'paid', paid_date: '2027-03-10', paid_from_account_id: A }, 'a newly picked account is sent');
    eq(P.voidPatch(), { status: 'void' }, 'void');
    eq(P.reopenPatch(), { status: 'unpaid', paid_date: null }, 'reopen clears the paid date (the server requires it)');
    eq(P.reopenPatch({ status: 'paid', paid_from_account_id: A }), { status: 'unpaid', paid_date: null, paid_from_account_id: null },
      'fix round 1, C-5: reopen also clears the account an unpaid bill was never paid from');

    // filters
    const rows = [
      { id: 1, status: 'unpaid', due_date: '2027-03-01', entity_code: 'RIVERGATE_A', vendor_id: B, item: 'Roof' },
      { id: 2, status: 'unpaid', due_date: '2027-03-12', entity_code: null, item: 'Water' },
      { id: 3, status: 'paid', due_date: '2027-02-01', entity_code: 'RIVERGATE_A', item: 'Pest' },
    ];
    eq(P.filterRows(rows, { status: 'unpaid' }, today).map(r => r.id), [1, 2], 'status filter');
    eq(P.filterRows(rows, { status: 'all', due: 'overdue' }, today).map(r => r.id), [1], 'overdue filter (a paid bill is never overdue)');
    eq(P.filterRows(rows, { status: 'all', entity: '(none)' }, today).map(r => r.id), [2], 'bills with no company');
    eq(P.filterRows(rows, { status: 'all', q: 'lone' }, today, { [B]: 'Lone Pine Roofing' }).map(r => r.id), [1], 'search reaches the vendor name');

    // refusals
    ok(/not allowed/.test(P.problemText({ status: 403, data: {} }, 'delete this bill')), '403 says not allowed');
    ok(/a paid bill needs the date/.test(P.problemText({ status: 422, data: { detail: 'a paid bill needs the date it was paid (paid_date)' } })),
      '422 shows the server\'s plain reason');
    ok(/database update/.test(P.problemText({ status: 503, data: {} })), '503 says a database update is missing');
    ok(/signed out or offline/.test(P.problemText({ status: 0, data: null })), '0 says signed out or offline');
  }

  // ══ 2. the tile ════════════════════════════════════════════════════════════════════════
  section('2. layers/vendors-payables tile');
  const tileScript = (function () {
    const re = /<script>([\s\S]*?)<\/script>/g; let m;
    while ((m = re.exec(PAGE))) { if (m[1].indexOf('VENDORS_PAYABLES_TILE') >= 0) return m[1]; }
    throw new Error('no tile script');
  })();
  ok(!/onclick=/.test(PAGE), 'no inline event handlers on the page');
  ok(PAGE.indexOf('shared/fl-api-payables.js') > 0 && PAGE.indexOf('shared/fl-api-payables.js') > PAGE.indexOf('shared/fl-api.js'),
    'the page loads the payables client after fl-api.js');
  ok(!/PREVIEW|sample payables|STUB_CONNECTIONS/.test(PAGE), 'the sample bills and the stub fetch are gone');

  function bodyHtml() { return /<body>([\s\S]*)<\/body>/.exec(PAGE)[1].replace(/<script[\s\S]*?<\/script>/g, ''); }

  function makeTile(opts) {
    opts = opts || {};
    const bills = opts.bills || [
      { id: BILL1, item: 'Roof <img src=x onerror=alert(1)>', status: 'unpaid', due_date: '2020-01-05', amount: 1250.5,
        entity_code: 'RIVERGATE_A', vendor_id: B, property_id: null, work_order_id: null, details: { invoice: 'RG-7' } },
      { id: BILL2, item: 'Water', status: 'unpaid', due_date: null, amount: null, entity_code: null, details: null },
      { id: BILL3, item: 'Pest', status: 'paid', due_date: '2020-01-01', paid_date: '2020-01-02', amount: 80,
        entity_code: 'RIVERGATE_A', paid_from_account_id: A, details: null },
    ];
    const visible = opts.visible !== false;
    const summary = opts.summaryStatus ? { status: opts.summaryStatus, data: { detail: 'Not Found' } } : { status: 200, data: {
      as_of: '2027-03-10', due_soon_days: 7, amounts_visible: visible,
      withheld_reason: visible ? null : 'Amounts are hidden at your access level. Ask the account owner for financial access to see them.',
      unpaid: { count: 2, total: visible ? 1250.5 : null, unknown_amount: visible ? 1 : null },
      due_soon: { count: 0, total: visible ? 0 : null, unknown_amount: visible ? 0 : null },
      overdue: { count: 1, total: visible ? 1250.5 : null, unknown_amount: visible ? 0 : null },
      unknown_amount_count: visible ? 1 : null, no_due_date: 1, by_entity: [] } };
    const routes = Object.assign({
      'GET /api/payables': { status: 200, data: visible ? bills : bills.map(b => Object.assign({}, b, { amount: null })) },
      'GET /api/payables/summary': summary,
      'GET /api/work-orders': { status: 200, data: [] },
      'GET /api/properties': { status: 200, data: [] },
      ['PATCH /api/payables/' + BILL1]: (body) => ({ status: 200, data: Object.assign({}, bills[0], body) }),
      ['PATCH /api/payables/' + BILL3]: (body) => ({ status: 200, data: Object.assign({}, bills[2], body) }),
      ['DELETE /api/payables/' + BILL2]: { status: 204, data: {} },
      'POST /api/payables': (body) => ({ status: 201, data: Object.assign({ id: '66666666-ffff-4fff-8fff-666666666666', status: 'unpaid', details: null }, body) }),
    }, opts.routes || {});
    const api = fakeApi(routes);
    const doc = createDocument(bodyHtml());
    const confirms = [];
    const win = Object.assign(new EventTarget(), {
      document: doc, console, Promise, setTimeout, Date, JSON, Math, Object, Array, String, Number, isFinite,
      encodeURIComponent, flApi: api,
      confirm: (m) => { confirms.push(m); return opts.confirm !== false; },
      flRecords: { listX: (kind) => Promise.resolve(kind === 'vendor'
        ? { ok: true, status: 200, data: [{ id: B, kind: 'vendor', label: 'Lone Pine Roofing' }] }
        : (opts.accounts403 ? { ok: false, status: 403, data: {} }
          : { ok: true, status: 200, data: [{ id: A, kind: 'bank_account', label: 'Rivergate Operating', details: { last4: '4242' } }] })) },
      flEntities: { listX: () => Promise.resolve(opts.entities403 ? { ok: false, status: 403, data: { detail: 'No entity access granted' } }
        : { ok: true, status: 200, data: [{ code: 'RIVERGATE_A', name: 'Rivergate A LLC', active: true }] }) },
    });
    win.window = win; win.parent = win; doc._window = win;
    const ctx = vm.createContext(win);
    vm.runInContext(HELPER, ctx);
    vm.runInContext(tileScript, ctx);
    return { doc, api, confirms, win, $: (id) => doc.getElementById(id) };
  }
  // tests/mini_dom.js keeps any value set on a <select>; a browser reads '' when no <option> holds
  // it. This makes a tile's selects behave like the browser's, so the C-1 case is real here.
  function browserSelects(t) {
    Array.from(t.doc.querySelectorAll('select')).forEach(function (sel) {
      let chosen = null;
      const has = (v) => Array.from(sel.querySelectorAll('option')).some(o => o.getAttribute('value') === v);
      const first = () => { const o = sel.querySelector('option'); return o ? (o.getAttribute('value') || '') : ''; };
      Object.defineProperty(sel, 'value', { configurable: true,
        get() { return chosen !== null && has(chosen) ? chosen : first(); },
        set(v) { const sv = String(v); chosen = has(sv) ? sv : null; } });
    });
  }
  function rowText(t, id) { const r = t.doc.querySelector('tr[data-row="' + id + '"]'); return r ? r.textContent : null; }
  function click(t, act, id) { const b = t.doc.querySelector('[data-act="' + act + '"][data-id="' + id + '"]'); if (!b) return false; b.click(); return true; }
  function last(t, method) { const c = t.api.calls.filter(x => x.method === method); return c[c.length - 1]; }

  {
    const t = makeTile();
    await settle();
    ok(t.$('pv-live').style.display !== 'none', 'the live view shows for a signed-in person');
    ok(t.doc.querySelector('#pv-rows img') === null, 'a bill description cannot inject markup (escaped)');
    ok((rowText(t, BILL1) || '').indexOf('Roof <img src=x onerror=alert(1)>') >= 0, 'the description is shown as text');
    ok((rowText(t, BILL1) || '').indexOf('$1,250.50') >= 0, 'a cleared reader sees the amount');
    ok((rowText(t, BILL1) || '').indexOf('Lone Pine Roofing') >= 0, 'the vendor name comes from the vendor records');
    ok((rowText(t, BILL1) || '').indexOf('overdue') >= 0, 'an old unpaid bill is overdue');
    ok((rowText(t, BILL2) || '').indexOf('not known yet') >= 0, 'an unknown amount reads "not known yet"');
    ok((rowText(t, BILL2) || '').indexOf('$0') < 0, 'an unknown amount is never $0');
    eq(rowText(t, BILL3), null, 'paid bills are filtered out of the default (unpaid) view');
    const kp = t.$('pv-kpis').textContent;
    ok(kp.indexOf('$1,250.50 + 1 without an amount') >= 0, 'the unpaid total says how many have no amount');
    ok(kp.indexOf('OVERDUE') >= 0 && kp.indexOf('1 bill') >= 0, 'the overdue count');

    // filters: all bills, and the recorded account on the paid one
    t.$('pv-f-status').value = 'all';
    t.$('pv-f-status').dispatchEvent(new Event('change', { bubbles: true }));
    ok((rowText(t, BILL3) || '').indexOf('Rivergate Operating ··4242') >= 0, 'a paid bill shows the account it was paid from (name and last four)');

    // mark paid
    ok(click(t, 'pay', BILL1), 'unpaid bill has Mark paid');
    ok(t.$('pv-pay').style.display !== 'none', 'the mark-paid panel opens');
    ok(/does not pay anyone/.test(t.$('pv-pay-note').textContent), 'the panel says it does not pay anyone');
    t.$('pv-pay-date').value = '2027-03-09';
    t.$('pv-pay-account').value = A;
    t.$('pv-pay-save').click();
    await settle();
    const pay = last(t, 'PATCH');
    eq(pay && pay.path, '/api/payables/' + BILL1, 'mark paid patches that bill');
    eq(pay && pay.body, { status: 'paid', paid_date: '2027-03-09', paid_from_account_id: A },
      'mark paid sends status, date and account — nothing else');
    ok(/No money was moved/.test(t.$('pv-msg').textContent), 'the confirmation says no money moved');
    ok(t.api.calls.filter(c => c.path.split('?')[0] === '/api/payables/summary').length >= 2, 'the totals are re-read after a change');

    // reopen the paid one, then void it
    ok(click(t, 'reopen', BILL3), 'a paid bill has Reopen');
    await settle();
    eq(last(t, 'PATCH').body, { status: 'unpaid', paid_date: null, paid_from_account_id: null },
      'reopen sends unpaid and clears the date and the recorded account');
    ok(click(t, 'void', BILL3), 'void is offered');
    await settle();
    eq(last(t, 'PATCH').body, { status: 'void' }, 'void sends status void');
    ok(t.confirms.length >= 1, 'void asks first');

    // delete
    ok(click(t, 'delete', BILL2), 'delete is offered');
    await settle();
    eq(last(t, 'DELETE') && last(t, 'DELETE').path, '/api/payables/' + BILL2, 'delete calls DELETE on that bill');
    eq(rowText(t, BILL2), null, 'the deleted bill leaves the list');

    // add
    t.$('pv-save').click();
    await settle();
    ok(/Say what the bill is for/.test(t.$('pv-form-msg').textContent), 'a bill without a description is refused on the page');
    t.$('pv-item').value = 'Rivergate gutter clean';
    t.$('pv-amount').value = '1,250.5';
    t.$('pv-vendor').value = B;
    t.$('pv-save').click();
    await settle();
    eq(last(t, 'POST') && last(t, 'POST').body, { item: 'Rivergate gutter clean', amount: 1250.5, vendor_id: B }, 'add sends only what was filled');
    ok(/Bill added/.test(t.$('pv-form-msg').textContent), 'add confirms');

    // a server refusal is shown in plain words
    const t2 = makeTile({ routes: { ['PATCH /api/payables/' + BILL1]: { status: 403, data: { detail: 'x' } } } });
    await settle();
    click(t2, 'void', BILL1);
    await settle();
    ok(/not allowed to void this bill/.test(t2.$('pv-msg').textContent), 'a 403 reads as not allowed, and nothing changes');
    ok((rowText(t2, BILL1) || '').indexOf('overdue') >= 0, 'the row is unchanged after a refusal');
  }

  {
    const t = makeTile({ visible: false });
    await settle();
    ok((rowText(t, BILL1) || '').indexOf('withheld') >= 0, 'an uncleared reader sees "withheld" on the row');
    ok((rowText(t, BILL1) || '').indexOf('$') < 0, 'and no dollar figure');
    ok(t.$('pv-kpis').textContent.indexOf('withheld') >= 0, 'the totals are withheld too');
    ok(/hidden at your access level/i.test(t.$('pv-kpi-note').textContent), 'the screen says why');
    click(t, 'edit', BILL1);
    ok(t.$('pv-amount').disabled, 'the amount box is locked when amounts are hidden');
    t.$('pv-notes').value = 'net 30';
    t.$('pv-save').click();
    await settle();
    const p = last(t, 'PATCH');
    ok(p && !('amount' in p.body), 'saving an edit never sends (and so never wipes) the hidden amount');
    eq(p && p.body.notes, 'net 30', 'the edit sends the changed note');
  }

  {
    // fix round 1, C-1: a bill pointing at records this person's pickers cannot list
    const HIDDEN_V = '77777777-aaaa-4aaa-8aaa-777777777777', HIDDEN_A = '88888888-bbbb-4bbb-8bbb-888888888888';
    const WO = '99999999-cccc-4ccc-8ccc-999999999999';
    const bills = [
      { id: BILL1, item: 'Roof', status: 'unpaid', due_date: '2027-04-01', amount: 900, entity_code: 'RIVERGATE_GONE',
        vendor_id: HIDDEN_V, property_id: null, work_order_id: WO, paid_from_account_id: HIDDEN_A, details: null },
    ];
    const t = makeTile({ bills: bills, routes: { ['PATCH /api/payables/' + BILL1]: (body) => ({ status: 200, data: Object.assign({}, bills[0], body) }) } });
    browserSelects(t);
    await settle();
    ok((rowText(t, BILL1) || '').indexOf('a vendor you cannot see') >= 0, 'the row says the vendor is one this person cannot see');
    click(t, 'edit', BILL1);
    eq(t.$('pv-vendor').value, HIDDEN_V, 'the edit form keeps the stored vendor as a "current" choice');
    ok(/current — not in your list/.test(t.$('pv-vendor').textContent), 'and says it is not in their list');
    eq(t.$('pv-entity').value, 'RIVERGATE_GONE', 'the same for a company not in the list');
    eq(t.$('pv-wo').value, WO, 'and for a work order not in the list');
    t.$('pv-notes').value = 'net 30';
    t.$('pv-save').click();
    await settle();
    eq(last(t, 'PATCH').body, { item: 'Roof', amount: 900, notes: 'net 30' },
      'a notes-only edit sends only the note (and the unchanged amount) — no vendor, work order or company is unlinked');
    eq(t.doc.querySelectorAll('#pv-vendor option[data-kept]').length, 0, 'the kept choice leaves with the form');

    // mark paid on a bill whose recorded account is not in this person's list
    click(t, 'pay', BILL1);
    eq(t.$('pv-pay-account').value, HIDDEN_A, 'the pay panel keeps the recorded account as a "current" choice');
    t.$('pv-pay-date').value = '2027-03-09';
    t.$('pv-pay-save').click();
    await settle();
    eq(last(t, 'PATCH').body, { status: 'paid', paid_date: '2027-03-09' },
      'mark paid leaves an account it cannot list exactly as recorded (never sends null for it)');

    // fix round 1, C-4: the totals are asked for the browser's day, the same day the rows use
    const sums = t.api.calls.filter(c => c.path.split('?')[0] === '/api/payables/summary');
    const day = t.win.flPayables.isoDay(new Date());
    ok(sums.length >= 2 && sums.every(c => c.path === '/api/payables/summary?as_of=' + day),
      'every summary call carries as_of = the browser day (' + day + ')');
  }

  {
    // fix round 1, C-6: the totals did not load — a figure on the row is still editable
    const t = makeTile({ summaryStatus: 503 });
    browserSelects(t);
    await settle();
    click(t, 'edit', BILL1);
    ok(!t.$('pv-amount').disabled, 'a bill with a shown amount stays editable when the totals failed');
    eq(t.$('pv-amount').value, '1250.5', 'with its amount in the box');
    t.$('pv-amount').value = '1300';
    t.$('pv-save').click();
    await settle();
    eq(last(t, 'PATCH').body, { item: 'Roof <img src=x onerror=alert(1)>', amount: 1300 }, 'and the corrected amount is sent (nothing else)');
    click(t, 'edit', BILL2);
    ok(t.$('pv-amount').disabled, 'a blank amount is locked when the screen cannot tell hidden from unknown');
    ok(/could not be loaded/.test(t.$('pv-amount').getAttribute('placeholder')), 'and says why, not "withheld"');
    ok(!/financial access/.test(t.$('pv-amount').getAttribute('placeholder')), 'never claims the person lacks financial access');
  }

  {
    const t = makeTile({ summaryStatus: 404, entities403: true, accounts403: true });
    await settle();
    ok(t.$('pv-kpis').textContent.indexOf('not available') >= 0, 'no summary route: the totals say "not available", not $0');
    ok(/next server update/.test(t.$('pv-kpi-note').textContent), 'and why');
    ok((rowText(t, BILL2) || '').indexOf('not shown') >= 0, 'with visibility unknown a missing amount reads "not shown"');
    ok(t.$('pv-pick-note').textContent.indexOf("You don't have access to any companies yet.") >= 0 &&
       t.$('pv-pick-note').textContent.indexOf('Ask the owner of this account to give you access.') >= 0,
      'the frozen no-access wording, word for word');
    ok(/hidden at your access level/.test(t.$('pv-pay-note').textContent), 'hidden bank accounts are explained');
  }

  {
    // CT2: the platform account must name a company for totals (422 GENESIS_NEEDS_ENTITY without one)
    const okSummary = { status: 200, data: { as_of: '2027-03-10', due_soon_days: 7, amounts_visible: true, withheld_reason: null,
      unpaid: { count: 1, total: 1250.5, unknown_amount: 0 }, due_soon: { count: 0, total: 0, unknown_amount: 0 },
      overdue: { count: 1, total: 1250.5, unknown_amount: 0 }, unknown_amount_count: 0, no_due_date: 0, by_entity: [] } };
    const gBills = [
      { id: BILL1, item: 'Roof', status: 'unpaid', due_date: '2020-01-05', amount: 1250.5, entity_code: 'RIVERGATE_A', details: null },
      { id: BILL2, item: 'Water', status: 'unpaid', due_date: null, amount: null, entity_code: 'RIVERGATE_A', details: null }];
    const t = makeTile({ bills: gBills, routes: { 'GET /api/payables/summary': (body, p) => (/[?&]entity_code=/.test(p) ? okSummary
      : { status: 422, data: { detail: 'The platform account must name the company (entity_code) to total its bills.' } }) } });
    browserSelects(t);
    await settle();
    const day = t.win.flPayables.isoDay(new Date());
    const note = () => t.$('pv-kpi-note').textContent;
    ok(/Pick a company in the filter above to see its totals/.test(note()), 'a 422 asks for a company (' + note() + ')');
    ok(!/could not be loaded/.test(note()), 'and is not called a temporary failure');
    ok(!/entity_code/.test(t.$('pv-kpis').textContent + note()), 'the server\'s field name is not shown');
    ok(click(t, 'edit', BILL2), 'the bill with no amount is listed');
    ok(t.$('pv-amount').disabled && /pick a company/.test(t.$('pv-amount').getAttribute('placeholder')),
      'a blank amount says to pick a company, not "reload"');
    t.$('pv-cancel').click();
    const sums = () => t.api.calls.filter(c => c.path.split('?')[0] === '/api/payables/summary').map(c => c.path);
    const before = sums().length;
    t.$('pv-f-entity').value = '(none)';
    t.$('pv-f-entity').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    ok(sums().length > before, 'changing the company filter re-reads the totals');
    ok(sums().every(p => !/entity_code/.test(p)), '"Not assigned to a company" is never sent as a company code');
    ok(/Pick a company/.test(note()), 'and still asks for a company');
    t.$('pv-f-entity').value = 'RIVERGATE_A';
    t.$('pv-f-entity').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    eq(sums()[sums().length - 1], '/api/payables/summary?entity_code=RIVERGATE_A&as_of=' + day, 'the picked company goes with the request');
    ok(t.$('pv-kpis').textContent.indexOf('$1,250.50') >= 0, 'and that company\'s totals show');
    ok(/Totals for the company picked in the filter/.test(note()), 'labelled as that company\'s totals');
    ok(click(t, 'edit', BILL2), 'the bill is still listed under its company');
    ok(!t.$('pv-amount').disabled, 'with the totals read, a blank amount can be edited');
  }
  {
    // CT2: an account the server answers without a company keeps its all-company totals, whatever the filter
    const t = makeTile();
    browserSelects(t);
    await settle();
    t.$('pv-f-entity').value = 'RIVERGATE_A';
    t.$('pv-f-entity').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    ok(t.api.calls.filter(c => /entity_code/.test(c.path)).length === 0, 'no company is added to the totals request for an ordinary account');
  }

  {
    // B4: an edit never sends the paid-from account, so it cannot erase one the person cannot see
    const hidden = { id: BILL3, item: 'Pest', status: 'paid', due_date: '2020-01-01', paid_date: '2020-01-02', amount: 80,
      entity_code: 'RIVERGATE_A', paid_from_account_id: '99999999-9999-4999-8999-999999999999', details: null };
    const masked = Object.assign({}, hidden, { id: BILL1, status: 'unpaid', paid_date: null });
    delete masked.paid_from_account_id;   // the server withholds it from a reader without financial access
    const t = makeTile({ bills: [hidden, masked], accounts403: true });
    browserSelects(t);
    await settle();
    t.$('pv-f-status').value = 'all';
    t.$('pv-f-status').dispatchEvent(new Event('change', { bubbles: true }));
    ok(click(t, 'edit', BILL3), 'the paid bill can be edited');
    t.$('pv-notes').value = 'checked';
    t.$('pv-save').click();
    await settle();
    const ed = last(t, 'PATCH');
    ok(ed && ed.body && !('paid_from_account_id' in ed.body), 'an edit of a bill paid from an unlisted account leaves the account out (' + JSON.stringify(ed && ed.body) + ')');
    ok(click(t, 'pay', BILL1), 'the unpaid bill can be marked paid');
    t.$('pv-pay-date').value = '2027-03-09';
    t.$('pv-pay-save').click();
    await settle();
    eq(last(t, 'PATCH').body, { status: 'paid', paid_date: '2027-03-09' }, 'mark paid with a withheld account sends no account at all');
  }

  {
    const t = makeTile({ routes: { 'GET /api/payables': { status: 500, data: { detail: 'boom' } } } });
    await settle();
    ok(/error 500/.test(t.$('pv-rows').textContent), 'a failed list says it failed — never "no bills yet"');
    ok(t.$('pv-rows').textContent.indexOf('No bills yet') < 0, 'no false empty state');
  }

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(function (e) { console.log('  FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
