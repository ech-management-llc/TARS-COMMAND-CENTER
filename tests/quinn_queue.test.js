'use strict';
/* W4-06 item 9 — Quinn's drop box queue (shared/quinn.js) after the extractor learned new kinds and lead drafts.
   Plain node, no dependencies. Run:  node tests/quinn_queue.test.js   (exit code 1 on failure)

   1. Kind labels: the five new kinds have labels and tiles; the server's live kinds (GET /api/admin-records/kinds)
      feed the "file as" picker, a kind this sign-in cannot read is left out, an unknown kind is named from its slug.
   2. The drop hint names COIs, invoices, permits and tax statements.
   3. The queue: an admin record still gets the full Quinn card; another lead's chat draft (propose_payable) gets the
      one-line pointer and no inputs; an intake lead draft waiting for its property / vendor gets the confirm form;
      a confirmed intake draft gets the one-line 'Quinn filed a ... draft for ...' pointer.
   4. The confirm form: every value escaped; the placeholder for an unread field is not drawn as a value; the property
      and vendor pick lists come from the server; Confirm sends POST /api/ai/pending/{id}/affirm with only what the
      person changed (or ticked as checked), and an untouched form sends no edits.
   5. A refused confirm keeps the form and shows the server's words; Reject asks first.
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const QUINN = fs.readFileSync(path.join(ROOT, 'shared/quinn.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 20); i++) await tick(); }
function text(el) { return el.textContent.replace(/\s+/g, ' '); }

const PROPS = [{ id: '11111111-1111-4111-8111-111111111111', address: '12 Example Lane' },
  { id: '22222222-2222-4222-8222-222222222222', address: '<b>34 Sample Rd</b>' }];
const VENDORS = [{ id: '33333333-3333-4333-8333-333333333333', kind: 'vendor', label: 'Acme Plumbing' }];
const KINDS = { source: 'table', kinds: [
  { kind: 'vendor', gate: 'none', readable: true }, { kind: 'tax_filing', gate: 'financials_sensitive', readable: true },
  { kind: 'bank_account', gate: 'financials_sensitive', readable: false }, { kind: 'boat_title', gate: 'none', readable: true }] };

function adminRow(over) {
  return Object.assign({ id: 'q1', tool: 'propose_admin_record', status: 'pending',
    args: { kind: 'tax_filing', label: 'County tax statement', entity_code: 'RVG', details: { year: '2026' } },
    confidence: { overall: 0.9, low_fields: [], sensitive_fields: [] }, created_at: '2026-12-01T08:00:00Z' }, over || {});
}
function chatPayable(over) {
  return Object.assign({ id: 'm1', tool: 'propose_payable', status: 'pending', employee_key: 'margo',
    args: { item: 'Roof repair', amount: 900, entity_code: 'RVG' }, confidence: {}, created_at: '2026-12-01T09:00:00Z' }, over || {});
}
function intakeRow(over) {
  return Object.assign({ id: 'i1', tool: 'propose_intake_payable', status: 'needs_input', employee_key: 'quinn',
    args: { item: '(not read from the document — enter it)', amount: 1250.5, due_date: '2026-12-20', status: 'unpaid',
      property_id: PROPS[0].id, notes: 'Invoice 7781\nNet 30 <script>x</script>' },
    confidence: { overall: 0.4, problems: { item: 'the item was not read from the document — enter it',
      amount: 'the amount on the document is "about $1,250" — enter the exact amount',
      vendor: 'no single vendor you can see matches "<img src=x>" (0 candidates) — confirm it',
      confidence: 'Quinn is not confident about this reading — check it' },
      document_values: { invoice_number: 'INV-7781', total_raw: 'about $1,250 <i>' }, via: 'intake', area_lead: 'margo' },
    proposed_diff: { via: 'intake', area_lead: 'margo', extractor_tool: 'propose_payable' },
    gate_rationale: 'Looks like an invoice from a plumber.', source_document_id: 'd1',
    created_at: '2026-12-01T10:00:00Z' }, over || {});
}

function makeWin(opts) {
  opts = opts || {};
  const doc = createDocument('<div id="q"></div>');
  const calls = [], posts = [], confirms = [];
  const win = {
    document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, Object, Array, String, Number,
    Date, JSON, Math, RegExp, isNaN, isFinite, encodeURIComponent, decodeURIComponent, Error,
    location: { origin: 'https://board.test', hostname: 'board.test', href: 'https://board.test/layers/document-navigator/artifact/index.html', search: '', hash: '' },
    confirm: (q) => { confirms.push(q); return opts.confirm === undefined ? true : !!opts.confirm; },
    addEventListener() {},
  };
  win.window = win; win.self = win; win.top = win;
  win.parent = { postMessage(msg, origin) { posts.push({ msg, origin }); } };
  let rows = opts.rows || [];
  win.flApi = {
    authed: () => true,
    callX: (m, p, b) => {
      calls.push({ m, p, b });
      if (m === 'GET' && p === '/api/admin-records/kinds') return Promise.resolve(opts.kinds || { ok: false, status: 404, data: null });
      if (m === 'GET' && p === '/api/properties') return Promise.resolve(opts.props || { ok: true, status: 200, data: PROPS });
      if (m === 'GET' && p === '/api/admin-records?kind=vendor') return Promise.resolve(opts.vendors || { ok: true, status: 200, data: VENDORS });
      return Promise.resolve({ ok: false, status: 0, data: null });
    },
  };
  win.flQuinn = {
    employees: () => Promise.resolve({ ok: true, status: 200, data: [{ key: 'quinn', hired: true }] }),
    pending: () => { calls.push({ m: 'GET', p: '/api/ai/pending' }); return Promise.resolve({ ok: true, status: 200, data: rows }); },
    affirm: (id, body) => { calls.push({ m: 'POST', p: '/api/ai/pending/' + id + '/affirm', b: body }); return Promise.resolve(opts.affirm || { ok: true, status: 200, data: {} }); },
    approve: (id, body) => { calls.push({ m: 'POST', p: '/api/ai/pending/' + id + '/approve', b: body }); return Promise.resolve({ ok: true, status: 200, data: {} }); },
    reject: (id) => { calls.push({ m: 'POST', p: '/api/ai/pending/' + id + '/reject' }); return Promise.resolve({ ok: true, status: 200, data: {} }); },
  };
  vm.createContext(win);
  vm.runInContext(QUINN, win, { filename: 'quinn.js' });
  return { win, doc, calls, posts, confirms, Q: win.FLQuinn, host: doc.getElementById('q'), setRows: (r) => { rows = r; } };
}

(async () => {
  section('1. kind labels and the server\'s live kinds');
  {
    const t = makeWin({ kinds: { ok: true, status: 200, data: KINDS } });
    const L = t.Q.KIND_LABEL;
    eq([L.tax_filing, L.insurance, L.entity_formation, L.online_account, L.employee],
      ['Taxes', 'Insurance', 'Entities', 'Resources', 'Employees'], 'the five new kinds have their labels');
    eq(L.loan, 'Loans & Lenders', 'the original four keep theirs');
    t.Q.mount(t.host, {}); await settle();
    ok(t.calls.some((c) => c.m === 'GET' && c.p === '/api/admin-records/kinds'), 'mount reads the server\'s kind list');
    const opts = Array.from(t.host.querySelectorAll('#q_kind option')).map((o) => o.getAttribute('value'));
    eq(opts, ['', 'vendor', 'tax_filing', 'boat_title'], 'the picker offers the server\'s readable kinds only (a locked kind is left out)');
    ok(/Boat title/.test(text(t.host.querySelector('#q_kind'))), 'a kind the board has no label for is named from its slug');
    ok(/Taxes/.test(text(t.host.querySelector('#q_kind'))), 'a known kind uses its label');

    const f = makeWin({ kinds: { ok: false, status: 500, data: null } });
    f.Q.mount(f.host, {}); await settle();
    const fo = Array.from(f.host.querySelectorAll('#q_kind option')).map((o) => o.getAttribute('value'));
    ok(fo.indexOf('tax_filing') > 0 && fo.indexOf('personal_info') > 0, 'a failed kinds read keeps the built-in labels');
  }

  section('2. the drop hint');
  {
    const t = makeWin();
    t.Q.mount(t.host, {}); await settle();
    const hint = text(t.host.querySelector('#q_drop'));
    ['COI', 'invoice', 'permit', 'tax statement'].forEach((w) => ok(hint.indexOf(w) >= 0, 'the drop hint names ' + w + ': ' + hint));
  }

  section('3. the queue');
  {
    const confirmed = intakeRow({ id: 'i2', status: 'pending', tool: 'propose_intake_compliance',
      proposed_diff: { via: 'intake', area_lead: 'jordan' }, args: { item: 'Boiler permit', property_id: PROPS[0].id } });
    const t = makeWin({ rows: [adminRow(), chatPayable(), intakeRow(), confirmed] });
    t.Q.mount(t.host, {}); await settle();
    eq(t.host.querySelectorAll('[data-qcard]').length, 1, 'the admin record still gets the full Quinn card');
    ok(t.host.querySelector('[data-qcard="q1"] [data-qlabel]') !== null, 'with its label input');
    ok(!/Roof repair/.test(text(t.host)), 'another lead\'s chat draft is not drawn as a card');
    ok(/1 other draft waits on the Employees screen\./.test(text(t.host)), 'it is counted in the one-line pointer');
    const el = t.host.querySelector('[data-qelsewhere]');
    eq(el.querySelectorAll('input,select,textarea').length, 0, 'the pointer has no inputs');
    ok(t.host.querySelector('[data-qintake="i1"]') !== null, 'the intake draft waiting for its property / vendor gets the confirm form');
    ok(/Confirm property \/ vendor/.test(text(t.host.querySelector('[data-qintake="i1"]'))), 'with the Confirm property / vendor button');
    const ptr = t.host.querySelector('[data-qpointer="i2"]');
    ok(ptr !== null, 'a confirmed intake draft gets a one-line pointer');
    ok(/Quinn filed a compliance item draft for Jordan - review it in the approval inbox\./.test(text(ptr)), 'naming the tool in words and the lead: ' + (ptr && text(ptr)));
    eq(ptr.querySelectorAll('input,select,textarea').length, 0, 'and no inputs');
    ptr.querySelector('[data-qopen]').click();
    eq(t.posts.map((p) => [p.msg, p.origin]), [[{ type: 'tcc:open-layer', layer: 'employees' }, 'https://board.test']], 'its button opens the Employees screen, posted to the board\'s own origin only');

    const only = makeWin({ rows: [chatPayable()] });
    only.Q.mount(only.host, {}); await settle();
    ok(/No open proposals/.test(text(only.host)), 'with no Quinn drafts the queue says so');
    eq(only.host.querySelectorAll('#q_queue input, #q_queue select, #q_queue textarea').length, 0, 'a propose_payable draft alone draws no inputs');
    ok(!only.calls.some((c) => c.p === '/api/properties'), 'no pick lists are read when no draft needs them');
  }

  section('4. the confirm form');
  {
    const t = makeWin({ rows: [intakeRow()] });
    t.Q.mount(t.host, { entities: [{ code: 'RVG', name: 'Rivergate LLC' }] }); await settle();
    const form = t.host.querySelector('[data-qintake="i1"]');
    const html = t.Q.intakeCard(intakeRow(), { properties: PROPS, vendors: VENDORS });
    ok(!/<script>|<img src=x>|<b>34 Sample|<i>/.test(html), 'nothing from the server is drawn as markup');
    ok(/&lt;script&gt;/.test(html) && /&lt;img src=x&gt;/.test(html) && /&lt;b&gt;34 Sample/.test(html), 'it is escaped text');
    eq(form.querySelectorAll('script,img,b,i').length, 0, 'and the drawn form holds no such elements');
    ok(/no single vendor you can see matches/.test(text(form)), 'the vendor problem is shown');
    ok(/Quinn is not confident about this reading/.test(text(form)), 'a general problem is shown');
    ok(/INV-7781/.test(text(form)), 'what the document says is shown as text');
    ok(/Quinn filed a bill draft for Margo/.test(text(form)), 'the form names the lead');
    ok(/always saved unpaid/.test(text(form)), 'and says a bill from a document is saved unpaid');
    eq(form.querySelector('[data-qifield="item"]').value, '', 'the unread-field placeholder is not drawn as a value');
    eq(form.querySelector('[data-qifield="amount"]').value, '1250.5', 'a read value is drawn');
    ok(form.querySelector('[data-qifield="status"]') === null && form.querySelector('[data-qifield="paid_date"]') === null, 'no paid fields on a document bill');
    ok(t.calls.some((c) => c.p === '/api/properties') && t.calls.some((c) => c.p === '/api/admin-records?kind=vendor'), 'the property and vendor lists are read');
    const ps = form.querySelector('[data-qitarget="property_id"]');
    eq(ps.value, PROPS[0].id, 'the property Quinn matched is picked');
    eq(Array.from(ps.querySelectorAll('option')).map((o) => o.textContent), ['— no property —', '12 Example Lane', '<b>34 Sample Rd</b>'], 'property names are text');
    const vs = form.querySelector('[data-qitarget="vendor_id"]');
    eq(vs.value, '', 'no vendor is picked when Quinn matched none');
    ok(form.querySelector('[data-qicheck="amount"]') !== null, 'a flagged field offers "I checked this as it is"');

    // untouched: no edits at all
    form.querySelector('[data-qact="affirm"]').click(); await settle();
    let post = t.calls.filter((c) => c.m === 'POST').pop();
    eq(post, { m: 'POST', p: '/api/ai/pending/i1/affirm', b: { edits: {} } }, 'an untouched form confirms with no edits');

    const t2 = makeWin({ rows: [intakeRow()] });
    t2.Q.mount(t2.host, { entities: [{ code: 'RVG', name: 'Rivergate LLC' }] }); await settle();
    const f2 = t2.host.querySelector('[data-qintake="i1"]');
    f2.querySelector('[data-qitarget="property_id"]').value = PROPS[1].id;
    f2.querySelector('[data-qitarget="vendor_id"]').value = VENDORS[0].id;
    f2.querySelector('[data-qent]').value = 'RVG';
    f2.querySelector('[data-qifield="item"]').value = '  Water heater repair ';
    f2.querySelector('[data-qicheck="amount"]').checked = true;
    f2.querySelector('[data-qifield="due_date"]').value = '2026-12-31';
    f2.querySelector('[data-qact="affirm"]').click(); await settle();
    post = t2.calls.filter((c) => c.m === 'POST').pop();
    eq(post.b, { edits: { property_id: PROPS[1].id, vendor_id: VENDORS[0].id, entity_code: 'RVG', item: 'Water heater repair',
      amount: 1250.5, due_date: '2026-12-31' } }, 'confirm sends exactly the changed fields, plus a flagged field the person ticked as checked');
    ok(t2.calls.filter((c) => c.p === '/api/ai/pending').length >= 2, 'a confirmed draft reloads the queue');

    const t3 = makeWin({ rows: [intakeRow()] });
    t3.Q.mount(t3.host, {}); await settle();
    const f3 = t3.host.querySelector('[data-qintake="i1"]');
    f3.querySelector('[data-qifield="amount"]').value = '$1,300.00';
    f3.querySelector('[data-qifield="notes"]').value = '';
    f3.querySelector('[data-qitarget="property_id"]').value = '';
    f3.querySelector('[data-qact="affirm"]').click(); await settle();
    post = t3.calls.filter((c) => c.m === 'POST').pop();
    eq(post.b, { edits: { property_id: null, amount: 1300, notes: null } }, 'a cleared pick or field is sent as null, money is read as a number');

    // the server's own words on a refusal; the form stays as typed
    const t4 = makeWin({ rows: [intakeRow()], affirm: { ok: false, status: 422, data: { detail: 'still needed before this can be approved: [\'item\']' } } });
    t4.Q.mount(t4.host, {}); await settle();
    const f4 = t4.host.querySelector('[data-qintake="i1"]');
    f4.querySelector('[data-qifield="due_date"]').value = '2027-01-05';
    f4.querySelector('[data-qact="affirm"]').click(); await settle();
    ok(/still needed before this can be approved/.test(text(f4)), 'a 422 shows the server\'s words');
    eq(t4.host.querySelector('[data-qifield="due_date"]').value, '2027-01-05', 'and keeps what the person typed');
    ok(!t4.host.querySelector('[data-qact="affirm"]').disabled, 'the button works again');

    // a property list that cannot be read: the draft's own pick is kept and the form says so
    const t5 = makeWin({ rows: [intakeRow()], props: { ok: false, status: 500, data: null } });
    t5.Q.mount(t5.host, {}); await settle();
    const f5 = t5.host.querySelector('[data-qintake="i1"]');
    ok(/property list could not be read/.test(text(f5)), 'a failed property read is said in words');
    eq(f5.querySelector('[data-qitarget="property_id"]').value, PROPS[0].id, 'and the matched property stays picked');
  }

  section('5. reject asks first');
  {
    const t = makeWin({ rows: [intakeRow()], confirm: false });
    t.Q.mount(t.host, {}); await settle();
    t.host.querySelector('[data-qintake="i1"] [data-qact="reject"]').click(); await settle();
    eq(t.confirms.length, 1, 'reject asks first');
    ok(!t.calls.some((c) => c.p === '/api/ai/pending/i1/reject'), 'and a No sends nothing');
    const y = makeWin({ rows: [intakeRow()] });
    y.Q.mount(y.host, {}); await settle();
    y.host.querySelector('[data-qintake="i1"] [data-qact="reject"]').click(); await settle();
    ok(y.calls.some((c) => c.p === '/api/ai/pending/i1/reject'), 'a Yes rejects');
    ok(/Rejected — nothing was saved/.test(text(y.host)), 'and says nothing was saved');
  }

  section('6. exports');
  {
    const t = makeWin();
    eq(t.Q.INTAKE_TOOLS, ['propose_intake_payable', 'propose_intake_insurance', 'propose_intake_compliance'], 'the intake tools are named');
    eq(t.Q.intakeCard(chatPayable(), {}), '', 'intakeCard draws nothing for another tool');
    const ins = t.Q.intakeCard(intakeRow({ tool: 'propose_intake_insurance', args: { carrier: 'Example Mutual', premium: 900 } }), { properties: PROPS });
    ok(/data-qifield="carrier"/.test(ins) && /data-qifield="policy_no"/.test(ins) && !/data-qitarget="vendor_id"/.test(ins), 'insurance asks for its own fields and no vendor');
    const cmp = t.Q.intakeCard(intakeRow({ tool: 'propose_intake_compliance', args: { item: 'Elevator inspection', kind: 'inspection' } }), {});
    ok(/data-qifield="kind"/.test(cmp) && /value="inspection" selected/.test(cmp), 'compliance offers its kind picker with the read kind picked');
    ok(/Loading your property list/.test(cmp), 'a list still loading says so');
  }

  section('W4-INT RC-4: the Filed line opens only a tile that lists that kind');
  for (const [kind, tile] of [['insurance', null], ['entity_formation', null], ['tax_filing', 'taxes'], ['employee', 'employees']]) {
    const t = makeWin({ rows: [adminRow({ args: { kind, label: 'A filed paper', entity_code: 'RVG', details: {} } })] });
    t.win.flQuinn.approve = () => Promise.resolve({ ok: true, status: 200, data: { record: { kind } } });
    t.Q.mount(t.host, {}); await settle();
    const btn = t.host.querySelector('[data-qcard="q1"] [data-qact="approve"]') || t.host.querySelector('[data-qact="approve"]');
    ok(!!btn, kind + ': the approve button is drawn');
    if (btn) { btn.click(); await settle(); }
    ok(/Filed/.test(text(t.host)), kind + ': the Filed line shows');
    const open = t.host.querySelector('[data-qopen]');
    eq(open ? open.getAttribute('data-qopen') : null, tile, kind + ': ' + (tile ? 'opens ' + tile : 'no Open button (that tile does not list it)'));
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
