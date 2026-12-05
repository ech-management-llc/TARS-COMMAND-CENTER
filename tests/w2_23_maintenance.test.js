#!/usr/bin/env node
'use strict';
/* W2-23 — the Maintenance screen. Plain node, no dependencies, made-up data only (the "Rivergate" set).
   Run:  node tests/w2_23_maintenance.test.js   (exit code 1 on failure)

     1. shared/fl-labels.js — every stored code has plain words; an unknown code is shown humanized,
        never hidden; the work-order vocabulary is exactly the API's, in its order.
     2. wo-logic.js rules — the escalate_days / emergency_sla_hours / approval_threshold knobs, the
        due-date flag, the counts, the create body (blank omitted, typed 0 kept), the edit body
        (only what changed; a cleared box sends null; details keys the screen does not show survive),
        the bill body, the TD-195 document rule, the server's words on a refusal, the escaper.
     3. The screen itself, run against tests/mini_dom.js with a fake API: plain labels on the page,
        red rows and the approval tag, an edit that sends only the notes, the vendor picker bound to
        vendor_id, a list that failed to load is never "cleared", Create bill only when Done and its
        body, linked bills, the honest empty for a property-derived reader, attach = upload + link,
        the knobs re-drawing the flags, escaping of hostile data, signed out. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

const LB = require('../shared/fl-labels.js');
const L = require('../layers/maintenance/artifact/wo-logic.js');

(async function main() {
  /* ── 1. labels ── */
  section('1. fl-labels.js');
  eq(LB.label('work_order_status', 'awaiting_vendor'), 'Waiting on vendor', 'awaiting_vendor reads as plain words');
  eq(LB.label('work_order_status', 'in_progress'), 'In progress', 'in_progress reads as plain words');
  eq(LB.label('work_order_priority', 'med'), 'Medium', 'med reads as Medium');
  eq(LB.label('retention', '7yr'), 'Keep 7 years', 'a records tile retention code reads as words');
  eq(LB.label('record_kind', 'bank_account'), 'Bank account', 'a record kind reads as words');
  eq(LB.label('payable_status', 'void'), 'Cancelled (void)', 'a payable status reads as words');
  eq(LB.label('work_order_status', 'roof_leak_new'), 'Roof leak new', 'an unknown code is shown humanized, not hidden');
  eq(LB.label('no_such_group', 'on_hold'), 'On hold', 'an unknown group still humanizes');
  eq(LB.label('work_order_priority', null, 'Not set'), 'Not set', 'a blank value gives the caller\'s empty text');
  eq(LB.label('work_order_priority', ''), '', 'a blank value with no empty text is empty');
  eq(LB.codes('work_order_status'), ['open', 'in_progress', 'awaiting_vendor', 'done'], 'status vocabulary is the API\'s, in its order');
  eq(LB.codes('work_order_priority'), ['low', 'med', 'high', 'urgent'], 'priority vocabulary is the API\'s, in its order');
  eq(LB.codes('payable_status'), ['unpaid', 'paid', 'void'], 'payable vocabulary is the API\'s');
  eq(LB.options('work_order_status')[2], { value: 'awaiting_vendor', label: 'Waiting on vendor' }, 'options keep the code as value and words as label');
  LB.groups().forEach((g) => {
    const codes = LB.codes(g);
    ok(codes.length > 0 && new Set(codes).size === codes.length, g + ': codes are unique and present');
    LB.options(g).forEach((o) => ok(o.label && !/_/.test(o.label) && o.label !== o.value, g + '.' + o.value + ' has plain words (' + o.label + ')'));
  });
  ok(LB.has('work_order_status', 'done') && !LB.has('work_order_status', 'closed'), 'has() tells a known code from an unknown one');

  /* ── 2. rules ── */
  section('2. wo-logic.js');
  const NOW = new Date(2026, 11, 3, 12, 0, 0);          // 3 Dec 2026, noon, the browser's own day
  const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600000).toISOString();
  const K = { escalate_days: 7, emergency_sla_hours: 24, approval_threshold: 1000 };

  let f = L.flags({ status: 'open', created_at: hoursAgo(8 * 24 + 1) }, K, NOW);
  ok(f.escalated && f.red && f.ageDays === 8, 'open 8 days with a 7-day limit is escalated and red');
  f = L.flags({ status: 'open', created_at: hoursAgo(7 * 24 + 1) }, K, NOW);
  ok(!f.escalated && !f.red, 'open 7 days with a 7-day limit is not yet escalated ("longer than")');
  f = L.flags({ status: 'in_progress', created_at: hoursAgo(4 * 24) }, { escalate_days: 3 }, NOW);
  ok(f.escalated, 'a tuned 3-day limit escalates a 4-day-old job');
  f = L.flags({ status: 'awaiting_vendor', opened: '2026-11-20', created_at: hoursAgo(1) }, K, NOW);
  ok(f.escalated && f.ageDays === 13, 'a back-dated opened day is the start of the clock (13 days)');
  f = L.flags({ status: 'open', priority: 'urgent', created_at: hoursAgo(25) }, K, NOW);
  ok(f.slaBreached && f.red, 'an urgent job 25 hours old is past a 24-hour emergency window');
  f = L.flags({ status: 'open', priority: 'urgent', created_at: hoursAgo(23) }, K, NOW);
  ok(!f.slaBreached && !f.red, 'an urgent job 23 hours old is inside the window');
  f = L.flags({ status: 'open', priority: 'high', created_at: hoursAgo(30) }, K, NOW);
  ok(!f.slaBreached, 'the emergency window applies to urgent jobs only');
  f = L.flags({ status: 'open', priority: 'urgent', created_at: hoursAgo(5) }, { emergency_sla_hours: 4 }, NOW);
  ok(f.slaBreached, 'a tuned 4-hour window is applied');
  f = L.flags({ status: 'open', due: '2026-12-02', created_at: hoursAgo(1) }, K, NOW);
  ok(f.pastDue && f.red, 'due yesterday is past due');
  f = L.flags({ status: 'open', due: '2026-12-03', created_at: hoursAgo(1) }, K, NOW);
  ok(!f.pastDue, 'due today is not past due');
  f = L.flags({ status: 'open', est_cost: 1500, created_at: hoursAgo(1) }, K, NOW);
  ok(f.needsOk && !f.red, '$1,500 over a $1,000 line needs your OK (yellow, not red)');
  f = L.flags({ status: 'open', est_cost: 1000, created_at: hoursAgo(1) }, K, NOW);
  ok(!f.needsOk, 'exactly the approval line does not need an OK ("above")');
  f = L.flags({ status: 'open', est_cost: 1500, created_at: hoursAgo(1) }, { approval_threshold: 2000 }, NOW);
  ok(!f.needsOk, 'a tuned $2,000 line clears a $1,500 job');
  f = L.flags({ status: 'open', est_cost: null, created_at: hoursAgo(1) }, K, NOW);
  ok(!f.needsOk, 'an unknown cost never needs an OK');
  f = L.flags({ status: 'done', priority: 'urgent', est_cost: 9000, due: '2026-01-01', created_at: hoursAgo(900) }, K, NOW);
  ok(!f.red && !f.needsOk && f.reasons.length === 0, 'a finished job carries no flags');
  f = L.flags({ status: 'open' }, K, NOW);
  ok(!f.escalated && f.ageDays === null, 'a job with no dates has no age and is never called overdue');
  eq(L.knobsOf({ escalate_days: 'abc', emergency_sla_hours: -3, approval_threshold: null }), L.DEFAULT_KNOBS, 'unusable knobs fall back to the defaults, never 0');
  eq(L.knobsOf({ approval_threshold: 0 }).approval_threshold, 0, 'a typed 0 approval line is kept (every priced job needs an OK)');

  const LIST = [
    { status: 'open', priority: 'urgent', created_at: hoursAgo(30) },
    { status: 'awaiting_vendor', est_cost: 2500, created_at: hoursAgo(2) },
    { status: 'in_progress', created_at: hoursAgo(24 * 10) },
    { status: 'done', priority: 'urgent', est_cost: 5000, created_at: hoursAgo(24 * 40) },
  ];
  eq(L.kpis(LIST, K, NOW), { open: 3, urgent: 1, late: 2, needsOk: 1, awaiting: 1, done: 1 }, 'the counts across the top');

  let c = L.buildCreate({ summary: '  Leaking trap ', status: '', priority: '', due: '', est_cost: '0', property_id: 'p1', vendor_id: '', reno_project_id: 'r1', reported_by: '' });
  eq(c.errors, [], 'a good create has no errors');
  eq(c.payload, { status: 'open', property_id: 'p1', reno_project_id: 'r1', est_cost: 0, details: { source: 'manual', summary: 'Leaking trap' } },
    'create omits blanks, keeps a typed 0, defaults status to open');
  c = L.buildCreate({ summary: '', est_cost: 'twelve' });
  eq(c.errors.length, 2, 'create refuses a missing summary and a cost that is not a number');
  c = L.buildCreate({ summary: 'Gutter', est_cost: '$1,250.50' });
  eq(c.payload.est_cost, 1250.5, 'a cost typed with $ and commas is read');

  const ORIG = {
    id: 'w1', status: 'open', priority: 'med', property_id: 'p1', entity_code: 'RVG', vendor_id: 'v1',
    reno_project_id: null, assigned_to: 'Old Plumbing Co', due: '2026-12-10', opened: null, est_cost: 450,
    notes: 'side gate code at office', details: { summary: 'Leaking trap', photos: ['a.jpg'], source: 'manual', reported_by: 'tenant' },
  };
  const formOf = (o, over) => Object.assign({
    summary: L.summaryOf(o), property_id: o.property_id || '', entity_code: o.entity_code || '', status: o.status,
    priority: o.priority || '', due: o.due || '', opened: o.opened || '', vendor_id: o.vendor_id || '',
    assigned_to: o.assigned_to || '', reno_project_id: o.reno_project_id || '',
    est_cost: o.est_cost == null ? '' : String(o.est_cost), reported_by: (o.details || {}).reported_by || '', notes: o.notes || '',
  }, over || {});
  eq(L.buildPatch(ORIG, formOf(ORIG)).patch, {}, 'an unchanged form sends nothing');
  eq(L.buildPatch(ORIG, formOf(ORIG, { notes: 'call first' })).patch, { notes: 'call first' }, 'a notes-only edit sends only the notes');
  eq(L.buildPatch(ORIG, formOf(ORIG, { vendor_id: '' })).patch, { vendor_id: null }, 'clearing the vendor sends vendor_id null');
  eq(L.buildPatch(ORIG, formOf(ORIG, { vendor_id: 'v2' })).patch, { vendor_id: 'v2' }, 'picking a vendor sends vendor_id');
  const noVendorBox = formOf(ORIG, { notes: 'x' }); delete noVendorBox.vendor_id;
  eq(L.buildPatch(ORIG, noVendorBox).patch, { notes: 'x' }, 'a form without the vendor box never touches vendor_id');
  eq(L.buildPatch(ORIG, formOf(ORIG, { est_cost: '450.00' })).patch, {}, '450.00 is the same cost as 450 (not sent)');
  eq(L.buildPatch(ORIG, formOf(ORIG, { est_cost: '' })).patch, { est_cost: null }, 'clearing the cost sends null (unknown)');
  eq(L.buildPatch(Object.assign({}, ORIG, { est_cost: null }), formOf(ORIG, { est_cost: '0' })).patch, { est_cost: 0 }, 'a typed 0 over unknown is a real zero');
  eq(L.buildPatch(ORIG, formOf(ORIG, { est_cost: '-5' })).errors.length, 1, 'a negative cost is refused');
  eq(L.buildPatch(ORIG, formOf(ORIG, { reno_project_id: 'r9', due: '', priority: 'urgent' })).patch,
    { priority: 'urgent', reno_project_id: 'r9', due: null }, 'project, priority and a cleared due date');
  eq(L.buildPatch(ORIG, formOf(ORIG, { status: '' })).patch, {}, 'status is never cleared');
  let p = L.buildPatch(ORIG, formOf(ORIG, { summary: 'Leaking trap under sink' })).patch;
  eq(p, { details: { summary: 'Leaking trap under sink', photos: ['a.jpg'], source: 'manual', reported_by: 'tenant' } },
    'a summary edit sends the whole details object with the other keys kept');
  p = L.buildPatch(ORIG, formOf(ORIG, { reported_by: '' })).patch;
  eq(p, { details: { summary: 'Leaking trap', photos: ['a.jpg'], source: 'manual' } }, 'clearing reported by drops the key');
  const HARNESS = { id: 'w2', status: 'open', details: { issue: 'Porch light out' } };
  eq(L.summaryOf(HARNESS), 'Porch light out', 'a job written with details.issue shows its words');
  eq(L.buildPatch(HARNESS, formOf(HARNESS, { notes: 'bulb on shelf' })).patch, { notes: 'bulb on shelf' }, 'an issue-only job is not rewritten when its summary did not change');
  eq(L.buildPatch(ORIG, formOf(ORIG, { summary: '  ' })).errors, ['A summary is required.'], 'an edit cannot blank the summary');

  const DONE = Object.assign({}, ORIG, { status: 'done' });
  eq(L.billDraft(DONE), { item: 'Leaking trap', amount: '450', due_date: '' }, 'the bill starts from the job\'s summary and estimate');
  let bill = L.buildBill(DONE, { item: 'Leaking trap', amount: '475.25', due_date: '2026-12-20' });
  eq(bill.payload, { status: 'unpaid', item: 'Leaking trap', amount: 475.25, due_date: '2026-12-20', work_order_id: 'w1', vendor_id: 'v1', property_id: 'p1', entity_code: 'RVG', details: { source: 'maintenance' } },
    'the bill is unpaid and linked to the job, its vendor, property and company');
  bill = L.buildBill(Object.assign({}, DONE, { vendor_id: null, entity_code: null }), { item: 'Trap', amount: '' });
  ok(!('amount' in bill.payload) && !('vendor_id' in bill.payload) && !('entity_code' in bill.payload), 'a blank amount and missing links are left out');
  eq(L.buildBill(DONE, { item: 'Trap', amount: '0' }).payload.amount, 0, 'a typed 0 bill amount is kept');
  eq(L.buildBill(DONE, { item: '', amount: '-1' }).errors.length, 2, 'a bill needs words and a non-negative amount');

  eq(L.docsView({ ok: true, status: 200, data: [] }).state, 'empty', 'no documents is an empty state');
  eq(L.docsView({ ok: true, status: 200, data: [{ id: 'd1' }] }).state, 'list', 'documents are listed');
  eq(L.docsView({ ok: false, status: 404, data: { detail: 'target not found' } }, { id: 'w1', property_id: 'p1' }).state, 'hidden_via_property', 'a 404 on a job with a property is the TD-195 rule, not an error');
  eq(L.docsView({ ok: false, status: 404, data: { detail: 'target not found' } }, { id: 'w3' }).state, 'gone', 'a 404 on a job with no property is never called the property rule');
  eq(L.docsView({ ok: false, status: 404 }).state, 'gone', 'a 404 with no job known is never called the property rule');
  eq(L.docsView({ ok: false, status: 500 }).state, 'error', 'a 500 is an error');
  eq(L.docsView({ ok: false, status: 0 }).state, 'error', 'no answer is an error');

  ok(/creator/.test(L.errText({ ok: false, status: 403, data: { detail: 'only the creator may edit' } })), 'a 403 carries the server\'s own words');
  ok(/must be one of/.test(L.errText({ ok: false, status: 422, data: { detail: [{ msg: 'Value error, status must be one of x' }] } })), 'a 422 list reads its messages');
  ok(/did not answer/.test(L.errText({ ok: false, status: 0 })), 'no answer says so');
  ok(/database update/.test(L.errText({ ok: false, status: 503, data: { detail: 'This feature needs a database update that has not been applied yet.' } })), 'a 503 passes the database-update sentence');
  eq(L.esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;', 'the escaper covers all five characters');
  eq(L.vendorName({ vendor_id: 'v1' }, [{ id: 'v1', label: 'Rivergate Plumbing' }]), 'Rivergate Plumbing', 'the linked vendor\'s name');
  eq(L.vendorName({ vendor_id: 'vX', assigned_to: '' }, []), 'A vendor record you cannot see', 'an unlisted vendor says so');
  eq(L.vendorName({ assigned_to: 'Old Co' }, []), 'Old Co', 'the old free-text vendor still shows');
  eq(L.vendorName({ vendor_id: 'v1', assigned_to: '' }, null), 'A vendor (the vendor list could not be loaded)', 'a vendor list that failed to load is not called a permission problem');
  eq(L.vendorName({ vendor_id: 'v1', assigned_to: 'Old Co' }, null), 'Old Co', 'with the list unavailable the old free-text name still shows');
  ok(/through its property/.test(L.errText({ ok: false, status: 404, data: { detail: 'work order not found' } }, 'saved', { viaProperty: true })), 'a 404 on a job seen through its property says why');
  eq(L.errText({ ok: false, status: 404, data: { detail: 'work order not found' } }, 'saved', { viaProperty: false }), 'Not found: work order not found. Nothing was saved.', 'a 404 on a job with no property keeps the plain words');
  eq(L.vendorPapers({ details: { w9: 'On file' } }), 'W-9: On file · Insurance (COI): not recorded', 'vendor paperwork reads as words');
  // CT1: vendors the setup wizard saved before the fix carry w9_on_file Yes / No; they read in the tile's words
  eq(L.vendorPapers({ details: { w9_on_file: 'Yes' } }), 'W-9: On file · Insurance (COI): not recorded', 'an older wizard "Yes" reads as On file');
  eq(L.vendorPapers({ details: { w9_on_file: 'No' } }), 'W-9: Missing · Insurance (COI): not recorded', 'an older wizard "No" reads as Missing');
  eq(L.vendorPapers({ details: { w9: 'Requested', w9_on_file: 'Yes' } }), 'W-9: Requested · Insurance (COI): not recorded', 'the tile\'s own w9 wins over the older key');

  /* ── 3. the screen ── */
  section('3. the screen against a fake API');
  const html = read('layers/maintenance/artifact/index.html');
  const bodyHtml = /<body>([\s\S]*?)<script/.exec(html)[1];

  function world(opts) {
    opts = opts || {};
    const doc = createDocument(bodyHtml);
    const calls = [];
    const db = {
      wos: opts.wos || [], vendors: opts.vendors || [], projects: opts.projects || [], bills: opts.bills || [],
      docs: opts.docs || {}, uploads: [], links: [], opened: [], posted: [],
    };
    const answer = (status, data) => Promise.resolve({ ok: status >= 200 && status < 300, status, data });
    const win = {
      document: doc, console, URL, setTimeout, clearTimeout,
      location: { origin: 'https://board.example.test', href: 'https://board.example.test/layers/maintenance/artifact/index.html' },
      confirm: () => true,
      open: (u) => { db.opened.push(u); },
      addEventListener() {},
    };
    win.window = win;
    win.parent = { postMessage: (m, o) => db.posted.push({ m, o }) };
    win.flApi = {
      authed: () => opts.signedOut ? false : true, authExpired: () => false,
      callX: (method, url, body) => {
        calls.push({ method, url, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
        if (method === 'GET' && url === '/api/work-orders') {
          if (opts.woPending) return new Promise((res) => { db.resolveWos = () => res({ ok: true, status: 200, data: db.wos }); });
          return opts.woFail ? answer(opts.woFail, null) : answer(200, db.wos);
        }
        if (method === 'GET' && url === '/api/reno-projects') return opts.projFail ? answer(opts.projFail, { detail: 'Not Found' }) : answer(200, db.projects);
        if (method === 'GET' && url.indexOf('/api/payables?work_order_id=') === 0) {
          const id = decodeURIComponent(url.split('=')[1]);
          return opts.billsFail ? answer(opts.billsFail, null) : answer(200, db.bills.filter((b) => b.work_order_id === id));
        }
        if (method === 'POST' && url === '/api/payables') {
          const row = Object.assign({ id: 'b' + (db.bills.length + 1) }, body); db.bills.push(row); return answer(201, row);
        }
        if (method === 'PATCH' && url.indexOf('/api/work-orders/') === 0) {
          if (opts.patchStatus) return answer(opts.patchStatus, { detail: opts.patchStatus === 404 ? 'work order not found' : 'only the creator or an editor of its company can edit it' });
          const id = decodeURIComponent(url.split('/').pop());
          const w = db.wos.find((x) => x.id === id); Object.assign(w, body); return answer(200, JSON.parse(JSON.stringify(w)));
        }
        if (method === 'POST' && url === '/api/work-orders') {
          const row = Object.assign({ id: 'new1', created_at: new Date().toISOString() }, body); db.wos.unshift(row); return answer(201, row);
        }
        if (method === 'DELETE') return opts.delStatus ? answer(opts.delStatus, { detail: 'work order not found' }) : answer(204, {});
        return answer(404, { detail: 'Not Found' });
      },
    };
    win.flProperties = { list: () => Promise.resolve([{ id: 'p1', address: '12 Rivergate Ln' }]) };
    win.flEntities = { list: () => Promise.resolve([{ code: 'RVG', name: 'Rivergate Holdings' }]) };
    win.flRecords = { listX: () => opts.vendorFail ? answer(opts.vendorFail, null) : answer(200, db.vendors) };
    win.flDocuments = {
      list: (filters) => {
        calls.push({ method: 'GET', url: 'docs?target=' + filters.target });
        const id = String(filters.target).split(':')[1];
        const d = db.docs[id];
        if (d === 404) return answer(404, { detail: 'target not found' });
        return answer(200, d || []);
      },
      upload: (file, meta) => { db.uploads.push({ name: file.name, meta }); return answer(201, { id: 'doc-' + db.uploads.length, name: file.name }); },
      link: (docId, type, target) => {
        db.links.push({ docId, type, target });
        if (opts.linkFail) return answer(opts.linkFail, { detail: 'that document cannot be attached here' });
        (db.docs[target] = Array.isArray(db.docs[target]) ? db.docs[target] : []).push({ id: docId, name: 'up', kind: 'maintenance' });
        return answer(201, {});
      },
      downloadUrl: (id) => answer(200, { url: id === 'bad' ? 'javascript:alert(1)' : 'https://files.example.test/' + id }),
    };
    const ctx = vm.createContext(win);
    vm.runInContext(read('shared/fl-labels.js'), ctx, { filename: 'fl-labels.js' });
    vm.runInContext(read('layers/maintenance/artifact/wo-logic.js'), ctx, { filename: 'wo-logic.js' });
    vm.runInContext(read('layers/maintenance/artifact/maintenance.js'), ctx, { filename: 'maintenance.js' });
    const M = win.FLMaint;
    if (opts.now) M.state.now = opts.now.getTime();
    return { doc, win, M, calls, db, $: (id) => doc.getElementById(id) };
  }
  const change = (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
  const text = (el) => (el ? el.textContent : '');
  const clone = (o) => JSON.parse(JSON.stringify(o));

  const WOS = [
    { id: 'w1', status: 'awaiting_vendor', priority: 'med', property_id: 'p1', entity_code: 'RVG', vendor_id: 'v1', est_cost: 450,
      notes: 'gate code at office', created_at: hoursAgo(24 * 10), details: { summary: 'Leaking trap', photos: ['a.jpg'] } },
    { id: 'w2', status: 'done', priority: 'urgent', property_id: 'p1', vendor_id: 'v1', est_cost: 300, created_at: hoursAgo(5), details: { summary: 'Breaker tripped' } },
    { id: 'w3', status: 'open', priority: 'low', est_cost: 2500, created_at: hoursAgo(2), details: { issue: 'Repaint fence' } },
  ];
  const VENDORS = [{ id: 'v1', label: 'Rivergate Plumbing', details: { w9: 'On file', coi: 'Expired' } }, { id: 'v2', label: 'Elm Street Electric', details: {} }];
  const PROJECTS = [{ id: 'r1', name: 'Unit 2 refresh', status: 'active' }];

  // 3a. the list
  let W = world({ wos: clone(WOS), vendors: VENDORS, projects: PROJECTS, now: NOW });
  await settle();
  const rows = W.$('wo-rows');
  ok(text(rows).indexOf('Waiting on vendor') >= 0 && text(rows).indexOf('awaiting_vendor') < 0, 'statuses show as plain words, never the stored code');
  ok(text(rows).indexOf('Medium') >= 0 && text(rows).indexOf('Urgent (emergency)') >= 0, 'priorities show as plain words');
  const statusSel = rows.querySelector('select[data-status-id="w1"]');
  eq(statusSel && statusSel.value, 'awaiting_vendor', 'the inline status select still carries the stored code as its value');
  ok(text(rows).indexOf('Rivergate Plumbing') >= 0, 'the vendor column shows the linked vendor\'s name');
  ok(text(rows).indexOf('Repaint fence') >= 0, 'a job written with details.issue shows its words');
  const r1 = rows.querySelector('tr[data-row="w1"]'), r3 = rows.querySelector('tr[data-row="w3"]');
  ok(r1 && r1.className.indexOf('wo-red') >= 0 && text(r1).indexOf('Open 10 days') >= 0, 'a job open 10 days (limit 7) is red and says so');
  ok(r3 && r3.className.indexOf('wo-red') < 0 && text(r3).indexOf('Needs your OK') >= 0, 'a $2,500 job over the $1,000 line is tagged, not red');
  ok(text(W.$('wo-kpis')).indexOf('LATE') >= 0 && text(W.$('wo-kpis')).indexOf('NEEDS YOUR OK') >= 0, 'the counts include late jobs and jobs needing your OK');
  ok(/7 days/.test(text(W.$('wo-rules'))) && /24 hours/.test(text(W.$('wo-rules'))) && /\$1,000/.test(text(W.$('wo-rules'))), 'the rules in use are stated on the screen');
  W.M.setKnobs({ escalate_days: 30, emergency_sla_hours: 24, approval_threshold: 5000 });
  const r1b = W.$('wo-rows').querySelector('tr[data-row="w1"]'), r3b = W.$('wo-rows').querySelector('tr[data-row="w3"]');
  ok(r1b.className.indexOf('wo-red') < 0, 'a 30-day limit from the settings bar clears the red row');
  ok(text(r3b).indexOf('Needs your OK') < 0, 'a $5,000 line from the settings bar clears the approval tag');
  ok(/30 days/.test(text(W.$('wo-rules'))), 'the rules line follows the settings');
  W.M.setKnobs(null);

  // the settings bar never replaces Loading or a load error with "No work orders yet" (C-2)
  {
    const P = world({ wos: clone(WOS), vendors: VENDORS, now: NOW, woPending: true });
    await settle();
    P.M.setKnobs({ escalate_days: 7 });
    ok(!/No work orders yet/.test(text(P.$('wo-rows'))) && P.$('wo-loading').style.display !== 'none', 'settings arriving before the list keep Loading on screen');
    ok(/7 days/.test(text(P.$('wo-rules'))), 'the rules line still follows the settings while loading');
    P.db.resolveWos();
    await settle();
    ok(text(P.$('wo-rows')).indexOf('Leaking trap') >= 0 && P.$('wo-loading').style.display === 'none', 'the list draws once it arrives');
    const R = world({ woFail: 403 });
    await settle();
    R.M.setKnobs({ escalate_days: 7 });
    ok(/not allowed to see work orders/.test(text(R.$('wo-rows'))) && !/No work orders yet/.test(text(R.$('wo-rows'))), 'settings after a refused list keep the refusal');
    eq(text(R.$('wo-kpis')), '', 'and draw no counts for a list that never loaded');
    const E = world({ woFail: 500 });
    await settle();
    E.M.setKnobs({ escalate_days: 7 });
    ok(/Could not load work orders/.test(text(E.$('wo-rows'))), 'settings after a failed list keep the load error');
  }

  // inline status change -> PATCH status only
  change(W.$('wo-rows').querySelector('select[data-status-id="w1"]'), 'in_progress');   // the rows were re-drawn: a fresh select
  await settle();
  const sp = W.calls.filter((c) => c.method === 'PATCH');
  eq(sp.length && sp[0].body, { status: 'in_progress' }, 'the inline status select sends only the status');

  // a cross-tile button posts to the board, origin-pinned
  W.doc.querySelector('[data-open="vendors-payables"]').click();
  eq(W.db.posted[0], { m: { type: 'tcc:open-layer', layer: 'vendors-payables' }, o: 'https://board.example.test' }, 'a cross-tile button asks the board to open the tile, to its own origin');

  // 3b. the edit drawer — notes only
  W = world({ wos: clone(WOS), vendors: VENDORS, projects: PROJECTS, now: NOW, docs: { w1: [{ id: 'd1', name: 'trap.jpg', kind: 'site_photo', uploaded_at: '2026-11-30T10:00:00Z' }] } });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w1"]').click();
  await settle();
  ok(!W.$('wo-drawer').hidden, 'Edit opens the drawer');
  const ids = ['ed_summary', 'ed_property', 'ed_entity', 'ed_status', 'ed_priority', 'ed_due', 'ed_opened', 'ed_vendor', 'ed_assigned', 'ed_project', 'ed_cost', 'ed_reporter', 'ed_notes'];
  ok(ids.every((id) => !!W.$(id)), 'the drawer has a box for every field (' + ids.join(', ') + ')');
  eq(W.$('ed_vendor').value, 'v1', 'the vendor picker starts on the linked vendor_id');
  ok(text(W.$('ed_project')).indexOf('Unit 2 refresh · Under way') >= 0, 'the project picker lists renovation projects with plain-word status');
  ok(text(W.$('wo-ed-papers')).indexOf('W-9: On file · Insurance (COI): Expired') >= 0, 'the vendor\'s paperwork shows under the picker');
  W.$('ed_notes').value = 'call before 9';
  W.$('wo-edit-save').click();
  await settle();
  let patches = W.calls.filter((c) => c.method === 'PATCH');
  eq(patches.map((c) => [c.url, c.body]), [['/api/work-orders/w1', { notes: 'call before 9' }]], 'saving a notes-only edit sends only the notes');
  ok(/Saved/.test(text(W.$('wo-edit-msg'))), 'the drawer says it saved');

  // vendor picker bound to vendor_id
  change(W.$('ed_vendor'), 'v2');
  ok(text(W.$('wo-ed-papers')).indexOf('Elm Street Electric') >= 0 && text(W.$('wo-ed-papers')).indexOf('W-9: not recorded') >= 0, 'picking a vendor shows that vendor\'s paperwork');
  W.$('ed_project').value = 'r1';
  W.$('wo-edit-save').click();
  await settle();
  patches = W.calls.filter((c) => c.method === 'PATCH');
  eq(patches[patches.length - 1].body, { vendor_id: 'v2', reno_project_id: 'r1' }, 'the vendor and project pickers send vendor_id and reno_project_id');
  ok(text(W.$('wo-rows')).indexOf('Elm Street Electric') >= 0, 'the list shows the new vendor after saving');

  // not done: no Create bill; documents listed with attach
  ok(!W.$('wo-bill-save') && /marked Done/.test(text(W.$('wo-ed-bills'))), 'a job that is not done offers no Create bill, and says when it will');
  ok(text(W.$('wo-ed-docs')).indexOf('trap.jpg') >= 0 && text(W.$('wo-ed-docs')).indexOf('Site photo') >= 0, 'the job\'s linked documents are listed with plain-word kinds');
  ok(!!W.$('wo-doc-file'), 'documents can be attached');
  W.$('wo-ed-docs').querySelector('[data-doc-open="d1"]').click();
  await settle();
  eq(W.db.opened, ['https://files.example.test/d1'], 'Open fetches a signed link and opens it');
  await W.M.uploadDocs([{ name: 'invoice.pdf' }]);
  await settle();
  eq(W.db.uploads, [{ name: 'invoice.pdf', meta: { kind: 'maintenance', notes: 'via maintenance', entity_code: 'RVG' } }], 'attach uploads under the maintenance kind and the job\'s company');
  eq(W.db.links, [{ docId: 'doc-1', type: 'work_order', target: 'w1' }], 'attach links the upload to this work order');
  ok(/1 file attached/.test(text(W.$('wo-doc-msg'))), 'attach says what was attached');

  // an inline status change on the open job keeps what is being typed in the drawer (C-3)
  W.$('ed_notes').value = 'typed but not saved';
  change(W.$('wo-rows').querySelector('select[data-status-id="w1"]'), 'done');
  await settle();
  eq(W.$('ed_notes').value, 'typed but not saved', 'the typed notes survive a status change from the list');
  eq(W.$('ed_status').value, 'done', 'the drawer status follows the saved status');
  ok(!!W.$('wo-bill-save'), 'the bills section follows the new status (Done offers Create bill)');
  W.$('wo-edit-save').click();
  await settle();
  patches = W.calls.filter((c) => c.method === 'PATCH');
  eq(patches[patches.length - 1].body, { notes: 'typed but not saved' }, 'saving afterwards sends the typed notes and not the status again');

  // V1-1: another person's change that comes back with a status answer is not undone by the next save
  W.$('ed_cost').value = '475';                                     // typed in the drawer, not saved
  W.db.wos.find((x) => x.id === 'w1').priority = 'high';             // someone else raised the priority
  change(W.$('wo-rows').querySelector('select[data-status-id="w1"]'), 'in_progress');
  await settle();
  eq(W.$('ed_priority').value, 'high', 'the drawer shows the priority the status answer carried');
  eq(W.$('ed_cost').value, '475', 'the typed cost survives the status change');
  eq(W.$('ed_status').value, 'in_progress', 'the drawer status follows the saved status');
  W.$('wo-edit-save').click();
  await settle();
  patches = W.calls.filter((c) => c.method === 'PATCH');
  eq(patches[patches.length - 1].body, { est_cost: 475 }, 'the save sends only the typed cost: the other person\'s priority is not reverted');

  // a link refusal is reported honestly
  W = world({ wos: clone(WOS), vendors: VENDORS, now: NOW, linkFail: 403 });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w1"]').click();
  await settle();
  await W.M.uploadDocs([{ name: 'w9.pdf' }]);
  await settle();
  ok(/stored in Document Navigator but not attached to this job/.test(text(W.$('wo-doc-msg'))), 'a refused link says the file is stored but not attached');

  // 3c. done: linked bills and Create bill
  W = world({ wos: clone(WOS), vendors: VENDORS, projects: PROJECTS, now: NOW, bills: [{ id: 'b0', work_order_id: 'w2', item: 'Breaker call-out', amount: null, status: 'unpaid' }] });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w2"]').click();
  await settle();
  ok(W.calls.some((c) => c.url === '/api/payables?work_order_id=w2'), 'the drawer reads the bills linked to this job');
  ok(text(W.$('wo-ed-bills')).indexOf('Breaker call-out') >= 0 && text(W.$('wo-ed-bills')).indexOf('amount not shown') >= 0, 'a linked bill is listed; a withheld amount is not shown as $0');
  ok(text(W.$('wo-ed-bills')).indexOf('Not paid yet') >= 0, 'the bill status reads as plain words');
  ok(!W.$('wo-bill-save') && !!W.$('wo-ed-bills').querySelector('[data-bill-another]') && /already has a bill/.test(text(W.$('wo-ed-bills'))),
    'a done job that already has a bill hides the form behind "Add another bill" (C-5)');
  W.$('wo-ed-bills').querySelector('[data-bill-another]').click();
  ok(!!W.$('wo-bill-save'), 'Add another bill shows the Create bill form');
  eq(W.$('bill_item').value, 'Breaker tripped', 'the bill starts from the job summary');
  W.$('bill_amount').value = '310';
  W.$('bill_due').value = '2026-12-18';
  W.$('wo-bill-save').click();
  await settle();
  const posts = W.calls.filter((c) => c.method === 'POST' && c.url === '/api/payables');
  eq(posts.map((c) => c.body), [{ status: 'unpaid', item: 'Breaker tripped', amount: 310, due_date: '2026-12-18', work_order_id: 'w2', vendor_id: 'v1', property_id: 'p1', details: { source: 'maintenance' } }],
    'Create bill posts an unpaid bill linked to the job, vendor and property');
  ok(/Bill saved as not paid yet/.test(text(W.$('wo-bill-msg'))) && /Nothing was paid/.test(text(W.$('wo-bill-msg'))), 'the bill message says nothing was paid');
  ok(text(W.$('wo-ed-bills')).indexOf('$310') >= 0, 'the new bill joins the linked bills list');
  ok(!W.$('wo-bill-save') && !!W.$('wo-ed-bills').querySelector('[data-bill-another]'), 'after a save the form is put away, so one more click cannot post a duplicate');
  ok(/Bill saved as not paid yet/.test(text(W.$('wo-bill-msg'))), 'and the saved message stays on screen');

  // a done job with only a cancelled bill offers the form straight away
  W = world({ wos: clone(WOS), vendors: VENDORS, now: NOW, bills: [{ id: 'b9', work_order_id: 'w2', item: 'Wrong one', amount: 5, status: 'void' }] });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w2"]').click();
  await settle();
  ok(!!W.$('wo-bill-save'), 'a cancelled (void) bill does not hide Create bill');

  // bills route missing: no Create bill (never a blind duplicate)
  W = world({ wos: clone(WOS), now: NOW, billsFail: 404 });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w2"]').click();
  await settle();
  ok(!W.$('wo-bill-save') && /not set up on this server/.test(text(W.$('wo-ed-bills'))), 'with the bills route missing, the screen says so and offers no Create bill');

  // 3d. TD-195: a reader who sees the job through its property
  W = world({ wos: clone(WOS), now: NOW, docs: { w1: 404, w3: 404 } });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w1"]').click();
  await settle();
  const dtext = text(W.$('wo-ed-docs'));
  ok(/because you can see its property/.test(dtext) && !/could not be loaded/.test(dtext), 'a property-derived reader gets the honest rule, not an error');
  ok(!W.$('wo-doc-file'), 'and no attach box (the link would be refused)');
  W.$('wo-rows').querySelector('[data-edit="w3"]').click();
  await settle();
  const dtext3 = text(W.$('wo-ed-docs'));
  ok(!/its property/.test(dtext3) && /no longer in your reach/.test(dtext3), 'a 404 for a job with no property is never called the property rule (S-2)');
  ok(!W.$('wo-doc-file'), 'and offers no attach box');

  // S-2: a refused change on a job seen through its property says why
  W = world({ wos: clone(WOS), vendors: VENDORS, now: NOW, patchStatus: 404 });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w1"]').click();
  await settle();
  W.$('ed_notes').value = 'x';
  W.$('wo-edit-save').click();
  await settle();
  ok(/through its property/.test(text(W.$('wo-edit-msg'))) && /Nothing was saved/.test(text(W.$('wo-edit-msg'))), 'a 404 on saving a job with a property explains the property rule');
  change(W.$('wo-rows').querySelector('select[data-status-id="w1"]'), 'done');
  await settle();
  ok(/through its property/.test(text(W.$('wo-listmsg'))), 'a 404 on a status change explains the property rule');
  W.$('wo-rows').querySelector('[data-edit="w3"]').click();
  await settle();
  W.$('ed_notes').value = 'y';
  W.$('wo-edit-save').click();
  await settle();
  ok(!/its property/.test(text(W.$('wo-edit-msg'))) && /work order not found/.test(text(W.$('wo-edit-msg'))), 'a 404 on a job with no property keeps the plain words');
  W = world({ wos: clone(WOS), now: NOW, delStatus: 404 });
  await settle();
  W.$('wo-rows').querySelector('[data-del="w1"]').click();
  await settle();
  ok(/through its property/.test(text(W.$('wo-listmsg'))) && /Nothing was deleted/.test(text(W.$('wo-listmsg'))), 'a 404 on deleting a job with a property explains the property rule');

  // 3e. lists that failed to load are never "cleared"
  W = world({ wos: clone(WOS), now: NOW, vendorFail: 500, projFail: 404 });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w1"]').click();
  await settle();
  ok(W.$('ed_vendor').disabled && W.$('ed_project').disabled, 'with the vendor and project lists unavailable, their pickers are disabled');
  ok(/could not be loaded/.test(text(W.$('wo-ed-form'))) && /not set up on this server/.test(text(W.$('wo-ed-form'))), 'and the drawer says why');
  W.$('ed_priority').value = 'high';
  W.$('wo-edit-save').click();
  await settle();
  patches = W.calls.filter((c) => c.method === 'PATCH');
  eq(patches[0].body, { priority: 'high' }, 'saving then never sends vendor_id or reno_project_id');

  // a refused edit keeps the server's words
  W = world({ wos: clone(WOS), vendors: VENDORS, now: NOW, patchStatus: 403 });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w1"]').click();
  await settle();
  W.$('ed_notes').value = 'x';
  W.$('wo-edit-save').click();
  await settle();
  ok(/can see this but not change it/.test(text(W.$('wo-edit-msg'))) && /editor of its company/.test(text(W.$('wo-edit-msg'))), 'a refused edit shows the server\'s own words');

  // 3f. create uses the vendor and project pickers
  W = world({ wos: [], vendors: VENDORS, projects: PROJECTS, now: NOW });
  await settle();
  ok(/No work orders yet/.test(text(W.$('wo-rows'))), 'an empty account says so');
  W.$('wo_summary').value = 'Replace smoke detector';
  W.$('wo_vendor').value = 'v2';
  W.$('wo_project').value = 'r1';
  W.$('wo_cost').value = '0';
  W.$('wo-savebtn').click();
  await settle();
  const cp = W.calls.filter((c) => c.method === 'POST' && c.url === '/api/work-orders');
  eq(cp[0] && cp[0].body, { status: 'open', vendor_id: 'v2', reno_project_id: 'r1', est_cost: 0, details: { source: 'manual', summary: 'Replace smoke detector' } }, 'a new job carries vendor_id, reno_project_id and a typed 0');

  // 3g. hostile data is escaped
  W = world({ wos: [{ id: 'x"1', status: 'open', priority: '<b>', created_at: hoursAgo(1), details: { summary: '<img src=x onerror=alert(1)>"\'' } }],
               vendors: [{ id: 'v1', label: '<script>bad()</script>' }], now: NOW });
  await settle();
  ok(W.$('wo-rows').querySelectorAll('img').length === 0 && W.$('wo-rows').querySelectorAll('b').length === 0, 'a hostile summary or code never becomes markup');
  ok(text(W.$('wo-rows')).indexOf('<img src=x onerror=alert(1)>') >= 0, 'it is shown as text');
  ok(!!W.$('wo-rows').querySelector('[data-edit]') && W.$('wo-rows').querySelector('[data-edit]').getAttribute('data-edit') === 'x"1', 'an id with a quote survives the attribute intact');
  ok(W.$('wo_vendor').querySelectorAll('script').length === 0, 'a hostile vendor name never becomes markup');

  // a link that is not https is never opened
  W = world({ wos: clone(WOS), now: NOW, docs: { w1: [{ id: 'bad', name: 'evil', kind: 'general' }] } });
  await settle();
  W.$('wo-rows').querySelector('[data-edit="w1"]').click();
  await settle();
  W.$('wo-ed-docs').querySelector('[data-doc-open="bad"]').click();
  await settle();
  eq(W.db.opened, [], 'a download link that is not https is not opened');

  // 3h. signed out, and refused
  W = world({ signedOut: true });
  await settle();
  ok(W.$('wo-auth').style.display === 'block' && /SIGN IN REQUIRED/.test(text(W.$('wo-auth'))), 'signed out shows the sign-in card');
  ok(!W.calls.length, 'signed out calls nothing');
  W = world({ woFail: 403 });
  await settle();
  ok(/not allowed to see work orders/.test(text(W.$('wo-rows'))), 'a refused list is a permission answer, not an empty list');

  // 3i. every tile id the screen opens exists, and no inline handlers remain
  const reg = JSON.parse(read('config/layers.json'));
  const layerIds = new Set((reg.layers || []).map((l) => l.id));
  const src = html + read('layers/maintenance/artifact/maintenance.js');
  const opened = Array.from(src.matchAll(/data-open="([a-z0-9-]+)"/g)).map((m) => m[1]);
  ok(opened.length >= 5, 'the screen opens other tiles (' + opened.length + ')');
  opened.forEach((id) => ok(layerIds.has(id), 'data-open="' + id + '" is a real layer id'));
  ok(!/\bon(click|change|input|keydown)\s*=/.test(src), 'no inline event handlers in the page or its script');
  ok(!/fetch\(/.test(read('layers/maintenance/artifact/maintenance.js')), 'the screen never hand-rolls a fetch');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: crashed — ' + (e && e.stack || e)); process.exit(1); });
