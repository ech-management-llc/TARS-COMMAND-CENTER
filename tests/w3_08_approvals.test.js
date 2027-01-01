'use strict';
/* W3-08 — the approval inbox (shared/fl-approvals.js) and Quinn's exported card (shared/quinn.js).
   Plain node, no dependencies. Run:  node tests/w3_08_approvals.test.js   (exit code 1 on failure)

   1. normalize(): who proposed it, via TARS, titles, what counts as waiting, oldest first
   2. count() and load(): signed out asks nothing; both queues count; partial / not set up states
   3. errorWords(): one sentence per status, no fake success
   4. the verbs: exact route, method and body for every AI and calendar call
   5. mount(): escaping, Approve locked until every sensitive field is ticked, the exact {edits, acks}
      body, Edit for scalar args only, needs-input cards, reload after 404/409, the board messages
   6. quinn.js: mount() still draws the drop box for a hired account; card()/collect() round-trip
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const SRC = read('shared/fl-approvals.js');
const QUINN = read('shared/quinn.js');
const CAL = read('shared/fl-calendar-logic.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 15); i++) await tick(); }

/* A window with the mini DOM, a fake flApi.callX that records every call, and a board parent. */
function makeWin(opts) {
  opts = opts || {};
  const doc = createDocument('<div id="host"></div><div id="q"></div>');
  const calls = [], posts = [], confirms = [];
  const win = {
    document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, Object, Array, String, Number,
    Date, JSON, Math, RegExp, isNaN, isFinite, encodeURIComponent, decodeURIComponent, Error,
    location: { origin: 'https://board.test', hostname: 'board.test', href: 'https://board.test/layers/employees/artifact/index.html', search: '', hash: '' },
    confirm: (q) => { confirms.push(q); return opts.confirm === undefined ? true : !!opts.confirm; },
    addEventListener() {},
  };
  win.window = win; win.self = win; win.top = win;
  win.parent = { postMessage(msg, origin) { posts.push({ msg, origin }); } };
  win.flApi = {
    authed: () => opts.authed !== false,
    callX: (m, p, b) => {
      calls.push({ m, p, b });
      const r = opts.respond ? opts.respond(m, p, b, calls) : null;
      return Promise.resolve(r || { ok: false, status: 0, data: null });
    },
  };
  vm.createContext(win);
  if (opts.calLogic) vm.runInContext(CAL, win, { filename: 'fl-calendar-logic.js' });
  if (opts.quinn) vm.runInContext(QUINN, win, { filename: 'quinn.js' });
  vm.runInContext(SRC, win, { filename: 'fl-approvals.js' });
  return { win, doc, calls, posts, confirms, AP: win.flApprovals };
}
function text(el) { return el.textContent.replace(/\s+/g, ' '); }

/* made-up rows */
const EMPS = [
  { id: 'e-tars', key: 'tars', display: 'TARS', hired: true, always_on: true, available: true },
  { id: 'e-reed', key: 'reed', display: 'Reed', hired: true, always_on: false, available: true },
  { id: 'e-quinn', key: 'quinn', display: 'Quinn', hired: true, always_on: false, available: true },
];
function aiRow(over) {
  return Object.assign({ id: 'a1', ai_employee_id: 'e-reed', tool: 'propose_rent_note', status: 'pending',
    args: { note: 'Rivergate unit 2 rent reminder', amount: 1200, urgent: false, property_id: 'p-9', _trace: 'x' },
    confidence: { overall: 0.82, low_fields: ['amount'] }, gate_rationale: 'The lease says rent is due on the 1st.',
    created_at: '2026-12-01T10:00:00Z' }, over || {});
}
function calRow(over) {
  return Object.assign({ id: 'c1', status: 'pending', source: 'chat', target: 'fl',
    proposed: { summary: 'Walk-through at Rivergate', start_iso: '2026-12-09T15:00:00-06:00', end_iso: '2026-12-09T16:00:00-06:00', location: '12 Example Lane' },
    created_at: '2026-12-02T09:00:00Z' }, over || {});
}
function quinnRow(over) {
  return Object.assign({ id: 'q1', ai_employee_id: 'e-quinn', tool: 'propose_admin_record', status: 'pending',
    args: { kind: 'loan', label: 'Rivergate Bank loan', entity_code: 'RVG', details: { lender: 'Rivergate Bank', account_last4: '4321' } },
    confidence: { overall: 0.9, low_fields: [], sensitive_fields: ['account_last4'] }, gate_rationale: 'From the uploaded statement.',
    created_at: '2026-11-30T08:00:00Z' }, over || {});
}

(async () => {
  section('1. normalize()');
  {
    const { AP } = makeWin();
    let items = AP.normalize([aiRow({ ai_employee_id: 'e-nobody' })], [], EMPS);
    eq(items[0].employee_name, 'your AI team', 'an unknown ai_employee_id gives "your AI team", never a guessed name');
    eq(items[0].employee_key, null, 'and no employee key');
    eq(items[0].via_tars, true, 'an unnamed employee still came up through TARS');
    items = AP.normalize([aiRow()], [], EMPS);
    eq([items[0].employee_key, items[0].employee_name, items[0].via_tars], ['reed', 'Reed', true], 'ai_employee_id is matched to the roster: Reed, via TARS');
    items = AP.normalize([aiRow({ delegated_by: 'quinn' }), aiRow({ id: 'x2', delegated_by: 'tars' }), aiRow({ id: 'x3', delegated_by: 'mallory' }), aiRow({ id: 'x4', delegated_by: 'constructor' }), aiRow({ id: 'x5', delegated_by: 'reed' })], [], EMPS);
    eq(items.map(function (i) { return i.asked_by; }), ['Quinn', null, null, null, null], 'a teammate who asked is named; TARS, a stranger or the drafter himself is not');
    items = AP.normalize([aiRow({ employee_key: 'margo', ai_employee_id: 'e-reed' })], [], EMPS);
    eq(items[0].employee_key, 'margo', 'the served employee_key wins over the roster match');
    items = AP.normalize([aiRow({ employee_key: 'mallory' })], [], []);
    eq(items[0].employee_name, 'your AI team', 'a served key that is not one of the ten is not used');
    items = AP.normalize([aiRow({ ai_employee_id: 'e-tars' })], [], EMPS);
    eq([items[0].employee_key, items[0].via_tars], ['tars', false], "TARS's own draft has via_tars false");
    items = AP.normalize([aiRow({ via: null })], [], EMPS);
    eq(items[0].via_tars, false, 'row.via wins when the server sends it');
    items = AP.normalize([], [calRow({ source: 'agent' })], EMPS);
    eq([items[0].employee_key, items[0].employee_name], [null, 'your AI team'], "a calendar source of 'agent' gives no named employee");
    items = AP.normalize([], [calRow({ source: 'reed' })], EMPS);
    eq([items[0].employee_key, items[0].employee_name, items[0].via_tars], ['reed', 'Reed', true], 'a calendar source equal to a key names that employee');
    items = AP.normalize([], [calRow({ source: 'calendar' })], EMPS);
    eq([items[0].employee_key, items[0].via_tars], [null, false], 'a calendar draft a person asked for on the Calendar screen is not called an AI proposal');

    const statuses = ['committed', 'rejected', 'cancelled', 'expired', 'committing', 'pending', 'needs_input'];
    items = AP.normalize(statuses.map((s, i) => aiRow({ id: 'a' + i, status: s })), [calRow({ status: 'committed', id: 'cx' }), calRow({ status: 'needs_input', id: 'cy' })], EMPS);
    eq(items.map((x) => x.id), ['a5', 'a6'], 'only pending and needs_input AI rows count; decided calendar rows are dropped');
    eq(items[1].status, 'needs_input', 'a needs_input row is counted and flagged');

    items = AP.normalize([quinnRow(), aiRow({ id: 'l1', tool: 'propose_document_link', args: {} }), aiRow({ id: 's1', summary: 'Remind Rivergate tenants' }), aiRow({ id: 'u1', tool: 'propose_vendor_note' })], [], EMPS);
    const byId = {}; items.forEach((x) => { byId[x.id] = x; });
    eq(byId.q1.title, 'File a Loans & Lenders record', 'admin record title names the kind in words');
    eq(byId.q1.tile, 'loans-lenders', 'admin record tile follows the kind');
    eq(byId.l1.title, 'Link a document', 'document link title');
    eq(byId.l1.tile, 'document-navigator', 'document link tile');
    eq(byId.s1.title, 'Remind Rivergate tenants', 'a served summary wins');
    eq(byId.u1.title, 'Proposed change: Vendor note', 'an unknown tool says "Proposed change" and the tool in words');
    eq(byId.q1.sensitive_fields, ['account_last4'], 'sensitive fields come from the confidence');
    eq(byId.u1.confidence, { score: 0.82, low_fields: ['amount'] }, 'confidence score and low fields');
    eq(AP.normalize([aiRow({ confidence: { overall: 'high' } })], [], EMPS)[0].confidence.score, null, 'a non-number score is null');

    items = AP.normalize([aiRow({ id: 'late', created_at: '2026-12-03T00:00:00Z' })], [calRow({ id: 'early', created_at: '2026-11-01T00:00:00Z' })], EMPS);
    eq(items.map((x) => x.id), ['early', 'late'], 'sorted oldest first across both queues');
    const cal = items[0];
    eq([cal.source, cal.target, cal.tile, cal.tool, cal.title], ['calendar', 'fl', 'calendar', null, 'Walk-through at Rivergate'], 'calendar item shape');
    eq(cal.when, '2026-12-09T15:00:00-06:00 to 2026-12-09T16:00:00-06:00', 'without fl-calendar-logic.js the time is plain ISO');
    eq(AP.normalize([], [calRow({ target: undefined })], [])[0].target, 'google', 'a row without a target is Google, as the server treats it');
    const keys = Object.keys(cal).sort();
    eq(keys, ['args', 'card', 'confidence', 'created_at', 'employee_key', 'employee_name', 'id', 'rationale', 'raw', 'sensitive_fields', 'source', 'status', 'target', 'tile', 'title', 'tool', 'via_tars', 'when'], 'the Item contract keys');
    const withLogic = makeWin({ calLogic: true }).AP.normalize([], [calRow()], []);
    ok(withLogic[0].when && withLogic[0].when.indexOf('T15:00') < 0 && / to /.test(withLogic[0].when), 'with fl-calendar-logic.js the time is in words (' + withLogic[0].when + ')');
  }

  section('2. count() and load()');
  {
    let t = makeWin({ authed: false });
    eq(await t.AP.count(), { state: 'signed_out', total: 0 }, 'signed out: count says so');
    const l = await t.AP.load();
    eq(l.state, 'signed_out', 'signed out: load says so');
    eq(t.calls.length, 0, 'signed out: nothing was asked');

    const respond = (m, p) => {
      if (p === '/api/ai/pending') return { ok: true, status: 200, data: [aiRow(), aiRow({ id: 'a2', status: 'committed' })] };
      if (p === '/api/calendar/pending') return { ok: true, status: 200, data: [calRow()] };
      if (p === '/api/ai/employees') return { ok: true, status: 200, data: EMPS };
      return null;
    };
    t = makeWin({ respond });
    eq(await t.AP.count(), { state: 'ok', total: 2 }, 'a pending calendar row and an AI row both count toward total');
    eq(t.calls.map((c) => c.m + ' ' + c.p), ['GET /api/ai/pending', 'GET /api/calendar/pending'], 'count asks the same two GETs and nothing else');
    t = makeWin({ respond });
    const r = await t.AP.load();
    eq([r.state, r.counts.ai, r.counts.calendar, r.counts.total, r.counts.byEmployee.reed], ['ok', 1, 1, 2, 1], 'load counts by queue and by employee');

    t = makeWin({ respond: (m, p) => (p === '/api/ai/pending' ? { ok: false, status: 503, data: { detail: 'AI employees are not set up yet' } } : respond(m, p)) });
    const p = await t.AP.load();
    eq(p.state, 'partial', 'one queue down is partial');
    eq(p.notes, ['AI drafts are not set up yet, a database update has not been applied.'], 'and says which, in words');
    eq(p.counts.total, 1, 'the calendar draft still shows');
    t = makeWin({ respond: (m, p2) => (p2 === '/api/ai/employees' ? respond(m, p2) : { ok: false, status: 503, data: null }) });
    eq((await t.AP.load()).state, 'not_set_up', 'both queues 503 is not_set_up');
    t = makeWin({ respond: () => ({ ok: false, status: 500, data: null }) });
    eq((await t.AP.load()).state, 'error', 'both queues failing otherwise is error');
    t = makeWin({ respond: (m, p2) => (p2 === '/api/ai/pending' ? { ok: false, status: 401, data: null } : respond(m, p2)) });
    eq((await t.AP.load()).state, 'signed_out', 'a 401 after the refresh is signed_out');
  }

  section('3. errorWords()');
  {
    const { AP } = makeWin();
    const W = (status, detail, verb) => AP.errorWords({ ok: false, status, data: detail === undefined ? null : { detail } }, verb || 'approve');
    eq(W(0), 'Not saved, you look offline.', '0');
    eq(W(401), 'Your sign-in ran out. Sign in again.', '401');
    eq(W(403, 'Quinn is not hired for this tenant'), 'Quinn is not hired for this tenant.', '403 is the server\'s own words');
    eq(W(403, 'only the requester or the Tenant-Owner can act on this draft'), 'Only the requester or the Tenant-Owner can act on this draft.', '403 requester rule');
    eq(W(404), 'That draft is gone. The list was refreshed.', '404');
    eq(W(409), 'Someone already decided this one. The list was refreshed.', '409');
    eq(W(409, 'draft is not approvable (already decided or in flight)'), 'Someone already decided this one. The list was refreshed.', '409 already decided, in the server\'s words');
    eq(W(409, "the draft's start/end dates are unparseable or inverted — it cannot be committed; reject it and re-propose"), 'The times on this appointment cannot be read. Turn it down and ask again.', '409 for unreadable dates is not "already decided"');
    eq(W(409, 'Google is not connected for this account'), 'Google is not connected for this account. Nothing was saved.', 'any other 409 is the server\'s own sentence');
    eq(W(422, 'unsupported draft tool'), 'Unsupported draft tool.', '422 is the server\'s detail');
    eq(W(422, [{ msg: 'field required' }]), 'Field required.', '422 with a validation list');
    eq(W(503, 'calendar event creation is not enabled'), 'Google Calendar writes are not turned on yet. Nothing was saved.', '503 calendar');
    eq(W(503, 'AI employees are not set up yet — a database update (schema patch 025) has not been applied'), 'AI drafts are not set up yet, a database update has not been applied. Nothing was saved.', '503 AI drafts');
    ok(!/approved/i.test(W(503, 'calendar event creation is not enabled')) && !/approved/i.test(W(503)), '503 never reads as approved');
    eq(W(500), 'Something went wrong. Nothing was saved.', 'anything else');
    eq(W(418), 'Something went wrong. Nothing was saved.', 'an unknown status');
    eq(AP.errorWords(null, 'approve'), 'Not saved, you look offline.', 'no answer at all');
  }

  section('4. the verbs: route, method, body');
  {
    const t = makeWin({ respond: () => ({ ok: true, status: 200, data: { recorded: false } }) });
    const [ai] = t.AP.normalize([aiRow({ id: 'a/1' })], [], EMPS);
    const [cal] = t.AP.normalize([], [calRow({ id: 'c 1' })], EMPS);
    let r = await t.AP.approve(ai, { edits: { note: 'x' }, acks: ['note'] });
    eq(t.calls.pop(), { m: 'POST', p: '/api/ai/pending/a%2F1/approve', b: { edits: { note: 'x' }, acks: ['note'] } }, 'AI approve: route, method and {edits, acks}');
    ok(r.ok && /^Approved: /.test(r.msg), 'AI approve says approved only on ok');
    await t.AP.approve(ai);
    eq(t.calls.pop().b, { edits: null, acks: [] }, 'AI approve with nothing changed sends {edits:null, acks:[]}');
    await t.AP.reject(ai);
    eq(t.calls.pop(), { m: 'POST', p: '/api/ai/pending/a%2F1/reject', b: {} }, 'AI reject sends {}');
    await t.AP.affirm(ai, { kind: 'loan', entity_code: 'RVG', edits: { label: 'L' } });
    eq(t.calls.pop(), { m: 'POST', p: '/api/ai/pending/a%2F1/affirm', b: { kind: 'loan', entity_code: 'RVG', edits: { label: 'L' } } }, 'affirm sends the body as given');
    await t.AP.affirm(ai, { target_type: 'property', target_id: 'p-1' });
    eq(t.calls.pop().b, { target_type: 'property', target_id: 'p-1' }, 'document-link affirm body');
    r = await t.AP.approve(cal, { edits: { a: 1 }, acks: ['x'] });
    const c = t.calls.pop();
    eq([c.m, c.p, c.b], ['POST', '/api/calendar/pending/c%201/approve', undefined], 'a calendar approve hits the calendar route with no body, not /api/ai');
    eq(r.msg, 'Approved: Walk-through at Rivergate. It is on the calendar now. (Its approval note could not be updated; nothing more is needed from you.)', 'calendar approve words follow the calendar tile, with the recorded:false note');
    await t.AP.reject(cal);
    const c2 = t.calls.pop();
    eq([c2.m, c2.p, c2.b], ['POST', '/api/calendar/pending/c%201/reject', undefined], 'calendar reject: calendar route, no body');
    const n = t.calls.length;
    r = await t.AP.affirm(cal, {});
    ok(!r.ok && t.calls.length === n, 'a calendar draft has nothing to affirm and nothing is asked');
    const g = makeWin({ respond: () => ({ ok: false, status: 503, data: { detail: 'calendar event creation is not enabled' } }) });
    const [gcal] = g.AP.normalize([], [calRow({ target: 'google' })], []);
    r = await g.AP.approve(gcal);
    ok(!r.ok && /Google Calendar writes are not turned on yet/.test(r.msg) && !/Approved/.test(r.msg), 'a Google calendar draft answered 503 says not turned on, never approved');
  }

  section('5. mount()');
  {
    // a fake server: the rows can change between reads; decisions answer what the test says
    function server(opts) {
      const st = { ai: opts.ai || [], cal: opts.cal || [], decide: opts.decide || (() => ({ ok: true, status: 200, data: {} })) };
      st.respond = (m, p, b) => {
        if (m === 'GET' && p === '/api/ai/employees') return { ok: true, status: 200, data: EMPS };
        if (m === 'GET' && p === '/api/ai/pending') return { ok: true, status: 200, data: st.ai };
        if (m === 'GET' && p === '/api/calendar/pending') return { ok: true, status: 200, data: st.cal };
        if (m === 'POST') return st.decide(m, p, b);
        return null;
      };
      return st;
    }
    const gets = (calls) => calls.filter((c) => c.m === 'GET' && c.p === '/api/ai/pending').length;

    // escaping + Edit for scalars only + exact body
    let s = server({ ai: [aiRow({ args: { note: '<img src=x onerror=alert(1)>', amount: 1200, urgent: false, property_id: 'p-9', _trace: 'x', nested: { a: 1 } }, confidence: { overall: 0.82, low_fields: ['amount'] }, gate_rationale: '<b>trust me</b>' })] });
    let t = makeWin({ respond: s.respond });
    let host = t.doc.getElementById('host');
    let changed = [];
    t.AP.mount(host, { onChange: (c) => changed.push(c) });
    await settle();
    ok(host.querySelector('img') === null && host.querySelector('b') === null, 'an args value of <img onerror> and a <b> rationale create no element');
    ok(text(host).indexOf('<img src=x onerror=alert(1)>') >= 0, 'the value renders as text');
    ok(/Reed, via TARS/.test(text(host)), 'the card says who and via TARS');
    ok(/, asked by /.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'shared', 'fl-approvals.js'), 'utf8')), 'and who asked, when a teammate did');
    ok(/The AI's reasoning, check it yourself/.test(text(host)), 'the reasoning is a separate advisory');
    ok(/How sure the AI is: 82%/.test(text(host)) && /Check these yourself: amount/.test(text(host)), 'confidence and low fields are shown');
    ok(host.querySelectorAll('[onclick],[onerror]').length === 0, 'no inline handlers anywhere');
    const fields = Array.from(host.querySelectorAll('[data-apfield]')).map((x) => x.getAttribute('data-apfield')).sort();
    eq(fields, ['amount', 'note', 'urgent'], 'Edit offers scalar args only (keys starting _ and ending _id are read-only, objects left out)');
    host.querySelector('[data-apact="edit"]').click();
    ok(!host.querySelector('[data-apedit]').hidden, 'Edit opens the form');
    host.querySelector('[data-apfield="note"]').value = 'Call Rivergate unit 2';
    host.querySelector('[data-apfield="amount"]').value = '1250';
    s.ai = [];
    host.querySelector('[data-apact="approve"]').click();
    await settle();
    const post1 = t.calls.filter((c) => c.m === 'POST')[0];
    eq(post1, { m: 'POST', p: '/api/ai/pending/a1/approve', b: { edits: { note: 'Call Rivergate unit 2', amount: 1250 }, acks: [] } }, 'approve posts exactly the changed fields as {edits, acks}');
    ok(/Approved: Proposed change: Rent note\. It is saved and logged\./.test(text(host)), 'success is said after the server answered ok');
    ok(host.querySelector('[role="status"]') !== null, 'outcomes go to a role=status line');
    eq(gets(t.calls), 2, 'success reloads the list');
    eq(changed.length, 1, 'onChange fired once');
    eq(changed[0] && changed[0].total, 0, 'with the new counts');
    eq(t.posts.filter((x) => x.msg.type === 'tcc:approvals-changed').map((x) => [x.msg.total, x.origin]), [[0, 'https://board.test']], 'the board is told, to its own origin only');

    // sensitive fields lock Approve on a generic card
    s = server({ ai: [aiRow({ confidence: { overall: 0.9, sensitive_fields: ['amount', 'note'] } })] });
    t = makeWin({ respond: s.respond });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {});
    await settle();
    let ap = host.querySelector('[data-apact="approve"]');
    ok(ap.disabled, 'Approve is locked while sensitive fields are unticked');
    ap.click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST').length, 0, 'a locked Approve sends nothing');
    const acks = host.querySelectorAll('[data-apack]');
    acks[0].checked = true; acks[0].dispatchEvent(new Event('change', { bubbles: true }));
    ok(host.querySelector('[data-apact="approve"]').disabled, 'still locked with one of two ticked');
    acks[1].checked = true; acks[1].dispatchEvent(new Event('change', { bubbles: true }));
    ap = host.querySelector('[data-apact="approve"]');
    ok(!ap.disabled, 'unlocked once every sensitive field is ticked');
    ap.click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0].b, { edits: null, acks: ['amount', 'note'] }, 'the acks ride along');

    // 409 reloads and says so; 404 too
    s = server({ ai: [aiRow()], decide: () => ({ ok: false, status: 409, data: { detail: 'draft is not approvable' } }) });
    t = makeWin({ respond: s.respond });
    host = t.doc.getElementById('host'); changed = [];
    t.AP.mount(host, { onChange: (c) => changed.push(c) });
    await settle();
    host.querySelector('[data-apact="approve"]').click(); await settle();
    ok(/Someone already decided this one\. The list was refreshed\./.test(text(host)), '409 words');
    eq(gets(t.calls), 2, '409 triggers a reload');
    eq(changed.length, 0, 'no onChange without a success');
    ok(!/Approved/.test(text(host)), 'no approved message after a 409');
    s.decide = () => ({ ok: false, status: 404, data: null });
    host.querySelector('[data-apact="reject"]').click(); await settle();
    eq(t.confirms.length, 1, 'turning down asks first');
    eq(gets(t.calls), 3, '404 triggers a reload');
    ok(/That draft is gone/.test(text(host)), '404 words');

    // 401 asks the board for the sign-in; 403 shows the server's words and keeps the card
    s = server({ ai: [aiRow()], decide: () => ({ ok: false, status: 401, data: null }) });
    t = makeWin({ respond: s.respond });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    host.querySelector('[data-apact="approve"]').click(); await settle();
    ok(/Your sign-in ran out/.test(text(host)), '401 words');
    eq(t.posts.map((x) => [x.msg.type, x.origin]), [['tcc:signin:request', 'https://board.test']], '401 posts tcc:signin:request to the board origin');
    s.decide = () => ({ ok: false, status: 403, data: { detail: 'Reed is not hired for this account' } });
    host.querySelector('[data-apact="approve"]').click(); await settle();
    ok(/Reed is not hired for this account\./.test(text(host)) && host.querySelector('[data-apact="approve"]'), '403 words, and the card stays');

    // a 422 on a generic card keeps the open edit form and what was typed in it
    s = server({ ai: [aiRow()], decide: () => ({ ok: false, status: 422, data: { detail: 'amount must be a whole number' } }) });
    t = makeWin({ respond: s.respond });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    host.querySelector('[data-apact="edit"]').click();
    const amt = host.querySelector('[data-apfield="amount"]');
    amt.value = '1250.5'; amt.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector('[data-apact="approve"]').click(); await settle();
    ok(/Amount must be a whole number\./.test(text(host)), '422 words on a generic card');
    eq([host.querySelector('[data-apfield="amount"]').value, host.querySelector('[data-apedit]').hidden, host.querySelector('[data-apact="approve"]').disabled], ['1250.5', false, false], 'the typed value stays, the form stays open, Approve works again');
    eq(gets(t.calls), 1, 'a 422 does not reload the list');

    // a calendar 409 for unreadable dates says so and does not pretend the list changed
    s = server({ cal: [calRow({ proposed: { summary: 'Walk-through', start_iso: '2026-12-09T16:00:00Z', end_iso: '2026-12-09T15:00:00Z' } })],
      decide: () => ({ ok: false, status: 409, data: { detail: "the draft's start/end dates are unparseable or inverted — it cannot be committed; reject it and re-propose" } }) });
    t = makeWin({ respond: s.respond });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    host.querySelector('[data-apact="approve"]').click(); await settle();
    ok(/The times on this appointment cannot be read\. Turn it down and ask again\./.test(text(host)) && !/already decided/.test(text(host)), 'a dates 409 tells the person to turn it down');
    eq(t.calls.filter((c) => c.p === '/api/calendar/pending').length, 1, 'and does not reload as if it were decided');
    ok(host.querySelector('[data-apact="reject"]') && !host.querySelector('[data-apact="approve"]').disabled, 'the card stays with its buttons');

    // declining the turn-down confirm sends nothing
    t = makeWin({ respond: server({ ai: [aiRow()] }).respond, confirm: false });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    host.querySelector('[data-apact="reject"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST').length, 0, 'declining the turn-down question sends nothing');

    // calendar: 503 for a Google draft
    s = server({ cal: [calRow({ target: 'google' })], decide: () => ({ ok: false, status: 503, data: { detail: 'calendar event creation is not enabled' } }) });
    t = makeWin({ respond: s.respond });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    ok(host.querySelector('[data-apact="edit"]') === null, 'a calendar card has no Edit');
    host.querySelector('[data-apact="approve"]').click(); await settle();
    const cpost = t.calls.filter((c) => c.m === 'POST')[0];
    eq(cpost.p, '/api/calendar/pending/c1/approve', 'the calendar card approves through the calendar route');
    ok(/Google Calendar writes are not turned on yet/.test(text(host)) && !/Approved:/.test(text(host)), 'a calendar 503 for target google shows the not-turned-on sentence');

    // needs_input of a generic tool, and the document-link needs-input card
    s = server({ ai: [aiRow({ status: 'needs_input', tile: 'rent-roll' }), aiRow({ id: 'l2', tool: 'propose_document_link', status: 'needs_input', args: {} })] });
    t = makeWin({ respond: s.respond });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    ok((text(host).match(/This one needs more from you/g) || []).length === 2, 'needs-input cards say they need more');
    ok(host.querySelector('[data-apact="approve"]') === null, 'and offer no Approve');
    eq(Array.from(host.querySelectorAll('[data-apopen]')).map((b) => b.textContent), ['Open Rent Roll'], 'each offers its tile; a document link is finished on its own card');
    ok(host.querySelector('[data-aplinkrec]') !== null && host.querySelector('[data-apact="linkto"]') !== null, 'with a record picker and Confirm');
    host.querySelectorAll('[data-apopen]')[0].click();
    eq(t.posts.pop(), { msg: { type: 'tcc:open-layer', layer: 'rent-roll' }, origin: 'https://board.test' }, 'Open posts tcc:open-layer to the board origin');
    s.ai = [aiRow({ status: 'needs_input', tool: 'propose_vendor_note' })];
    t = makeWin({ respond: s.respond });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    ok(host.querySelector('[data-apopen]') === null && host.querySelector('[data-apact="reject"]'), 'no tile means no Open button, only Turn down');

    // Quinn's card in the inbox: check-offs, collect, affirm; and the fallback without quinn.js
    s = server({ ai: [quinnRow(), quinnRow({ id: 'q2', status: 'needs_input', created_at: '2026-12-01T00:00:00Z' })] });
    t = makeWin({ respond: s.respond, quinn: true });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    const qcards = host.querySelectorAll('[data-qcard]');
    eq(qcards.length, 2, 'admin-record drafts use Quinn\'s card');
    const qa = host.querySelector('[data-qact="approve"]');
    ok(qa && qa.disabled, 'Quinn approve is locked until the sensitive field is ticked');
    qa.click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST').length, 0, 'nothing is sent before the check-off');
    const qk = host.querySelector('[data-qack="account_last4"]');
    qk.checked = true; qk.dispatchEvent(new Event('change', { bubbles: true }));
    ok(!host.querySelector('[data-qact="approve"]').disabled, 'ticking it unlocks Approve');
    host.querySelector('[data-qfield="lender"]').value = 'Rivergate Savings';
    host.querySelector('[data-qact="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0], { m: 'POST', p: '/api/ai/pending/q1/approve', b: { edits: { details: { lender: 'Rivergate Savings', account_last4: '4321' }, label: 'Rivergate Bank loan', entity_code: 'RVG' }, acks: ['account_last4'] } }, 'Quinn approve posts collect()\'s {edits, acks}, keeping the draft\'s company while the company list is empty');
    const aff = host.querySelector('[data-qact="affirm"]');
    ok(!!aff, 'a needs_input admin record shows Quinn\'s ask card');
    aff.click(); await settle();
    const ap2 = t.calls.filter((c) => c.m === 'POST')[1];
    eq([ap2.p, ap2.b.kind, ap2.b.entity_code], ['/api/ai/pending/q2/affirm', 'loan', 'RVG'], 'the ask card calls affirm with the chosen kind and the draft\'s company');

    // the draft's company survives when the viewer's company list does not hold it
    t = makeWin({ respond: server({ ai: [quinnRow({ confidence: { overall: 0.9 } })] }).respond, quinn: true });
    host = t.doc.getElementById('host');
    t.AP.mount(host, { entities: [{ code: 'OTH', name: 'Other Holdings' }] }); await settle();
    eq(host.querySelector('[data-qent]').value, 'RVG', 'the draft\'s company is selected even when it is not in the list');
    host.querySelector('[data-qact="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0].b.edits.entity_code, 'RVG', 'and approve keeps it');

    // the company list arriving late never wipes what was typed
    t = makeWin({ respond: server({ ai: [quinnRow()] }).respond, quinn: true });
    let releaseEnts;
    t.win.flEntities = { list: () => new Promise((r) => { releaseEnts = r; }) };
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    let lf = host.querySelector('[data-qfield="lender"]');
    lf.value = 'Typed Bank'; lf.dispatchEvent(new Event('input', { bubbles: true }));
    releaseEnts([{ code: 'RVG', name: 'Rivergate Holdings' }, { code: 'OTH', name: 'Other Holdings' }]); await settle();
    eq(host.querySelector('[data-qfield="lender"]').value, 'Typed Bank', 'a late company list does not redraw over typed edits');
    t = makeWin({ respond: server({ ai: [quinnRow()] }).respond, quinn: true });
    t.win.flEntities = { list: () => new Promise((r) => { releaseEnts = r; }) };
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    releaseEnts([{ code: 'RVG', name: 'Rivergate Holdings' }, { code: 'OTH', name: 'Other Holdings' }]); await settle();
    eq(host.querySelectorAll('[data-qent] option').length, 3, 'untouched, the card is redrawn with the full company list');
    eq(host.querySelector('[data-qent]').value, 'RVG', 'with the draft\'s company still selected');

    // a refusal (422) keeps the Quinn card as the person left it
    s = server({ ai: [quinnRow()], decide: () => ({ ok: false, status: 422, data: { detail: 'phone looks wrong' } }) });
    t = makeWin({ respond: s.respond, quinn: true });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    const qk2 = host.querySelector('[data-qack="account_last4"]');
    qk2.checked = true; qk2.dispatchEvent(new Event('change', { bubbles: true }));
    lf = host.querySelector('[data-qfield="lender"]');
    lf.value = 'Fixed Bank'; lf.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector('[data-qact="approve"]').click(); await settle();
    ok(/Phone looks wrong\./.test(text(host)), '422 shows the server\'s words');
    eq([host.querySelector('[data-qfield="lender"]').value, host.querySelector('[data-qack="account_last4"]').checked], ['Fixed Bank', true], 'after a 422 the typed value and the tick are still there');
    ok(!host.querySelector('[data-qact="approve"]').disabled, 'and Approve works again for the retry');

    t = makeWin({ respond: server({ ai: [quinnRow()] }).respond });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    ok(host.querySelector('[data-qcard]') === null && host.querySelector('[data-apact="approve"]') === null, 'without quinn.js there is no Approve for an admin record');
    ok(/Open Document Navigator to approve this one/.test(text(host)), 'it says where to approve it');
    host.querySelector('[data-apopen]').click();
    eq(t.posts.pop().msg, { type: 'tcc:open-layer', layer: 'document-navigator' }, 'and opens Document Navigator');
    ok(host.querySelector('[data-apact="reject"]'), 'Turn down stays');

    // filter by employee, and empty / signed-out words
    s = server({ ai: [aiRow(), aiRow({ id: 'a9', ai_employee_id: 'e-tars' })], cal: [calRow()] });
    t = makeWin({ respond: s.respond });
    host = t.doc.getElementById('host');
    const h = t.AP.mount(host, { employee: 'tars' }); await settle();
    eq(host.querySelectorAll('[data-apcard]').length, 1, 'the employee filter shows only that employee');
    ok(/From TARS/.test(text(host)), "TARS's own draft reads From TARS");
    host.querySelector('[data-apfilter]').click();
    eq(host.querySelectorAll('[data-apcard]').length, 3, 'Show everyone clears the filter');
    h.setFilter('reed');
    eq(host.querySelectorAll('[data-apcard]').length, 1, 'setFilter narrows again');
    t = makeWin({ respond: server({}).respond });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    ok(/Nothing is waiting for your OK\./.test(text(host)), 'an empty inbox says so');
    t = makeWin({ authed: false });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    ok(/Sign in to see what is waiting/.test(text(host)) && t.calls.length === 0, 'signed out: says so and asks nothing');
  }

  section('6. quinn.js exports');
  {
    const t = makeWin({ quinn: true });
    const Q = t.win.FLQuinn;
    ok(typeof Q.mount === 'function' && typeof Q.card === 'function' && typeof Q.collect === 'function', 'FLQuinn exports mount, card and collect');
    eq(Q.KIND_LABEL.loan, 'Loans & Lenders', 'KIND_LABEL is exported');
    Q.KIND_LABEL.loan = 'changed';
    const t2 = makeWin({ quinn: true });
    t2.win.FLQuinn.KIND_LABEL.loan = 'changed';
    const qhost = t2.doc.getElementById('q');
    qhost.innerHTML = t2.win.FLQuinn.card(quinnRow(), [{ code: 'RVG', name: 'Rivergate Holdings' }]);
    ok(/Loans &amp; Lenders|Loans & Lenders/.test(qhost.innerHTML), 'changing the exported copy does not change Quinn\'s own words');
    qhost.querySelector('[data-qlabel]').value = 'New label';
    qhost.querySelector('[data-qfield="lender"]').value = 'Other Bank';
    qhost.querySelector('[data-qack="account_last4"]').checked = true;
    const got = t2.win.FLQuinn.collect(qhost.querySelector('[data-qcard]'));
    eq(JSON.parse(JSON.stringify(got)), { edits: { details: { lender: 'Other Bank', account_last4: '4321' }, label: 'New label', entity_code: 'RVG' }, acks: ['account_last4'] }, 'card() then collect() round-trips edits and acks');
    const evil = t2.win.FLQuinn.card(quinnRow({ args: { kind: 'loan', label: '"><img src=x onerror=1>', details: { '<i>k</i>': '<script>x</script>' } } }), []);
    qhost.innerHTML = evil;
    ok(qhost.querySelector('img') === null && qhost.querySelector('i') === null && qhost.querySelector('script') === null, 'card() escapes every value');

    // regression: mount() still draws the drop box for a hired account
    const m = makeWin({ quinn: false });
    m.win.flQuinn = {
      employees: () => Promise.resolve({ ok: true, status: 200, data: [{ key: 'quinn', hired: true }] }),
      pending: () => Promise.resolve({ ok: true, status: 200, data: [] }),
    };
    vm.runInContext(QUINN, m.win, { filename: 'quinn.js' });
    const mh = m.doc.getElementById('q');
    m.win.FLQuinn.mount(mh, {});
    await settle();
    ok(mh.querySelector('#q_drop') !== null, 'FLQuinn.mount still renders the drop box for a hired tenant');
    ok(/No open proposals/.test(text(mh)), 'and its own empty queue');
    const un = makeWin({ quinn: false });
    un.win.flQuinn = { employees: () => Promise.resolve({ ok: true, status: 200, data: [{ key: 'quinn', hired: false }] }) };
    vm.runInContext(QUINN, un.win, { filename: 'quinn.js' });
    const uh = un.doc.getElementById('q');
    un.win.FLQuinn.mount(uh, {}); await settle();
    ok(uh.querySelector('#q_hire') !== null && uh.querySelector('#q_drop') === null, 'not hired: the hire button, no drop box (unchanged)');
  }

  section('7. W3-INT fixes: memory notes, multi-line text, Quinn\'s own queue');
  {
    const srv = (ai) => (m, p) => {
      if (m === 'GET' && p === '/api/ai/employees') return { ok: true, status: 200, data: EMPS };
      if (m === 'GET' && p === '/api/ai/pending') return { ok: true, status: 200, data: ai };
      if (m === 'GET' && p === '/api/calendar/pending') return { ok: true, status: 200, data: [] };
      if (m === 'POST') return { ok: true, status: 200, data: {} };
      return null;
    };
    // RS-2 / RC-6: a remember_fact card has no Edit (the server refuses every edit on it) and approves with edits null
    const fact = aiRow({ id: 'f1', ai_employee_id: 'e-tars', tool: 'remember_fact',
      args: { key: 'roof_replaced', value: 'The Rivergate roof was replaced in 2019.', entity_code: 'RVG', source: 'chat' }, confidence: {} });
    let t = makeWin({ respond: srv([fact]) });
    let host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    ok(host.querySelector('[data-apact="edit"]') === null, 'a memory note card has no Edit button');
    ok(host.querySelector('[data-apedit]') === null && host.querySelector('[data-apfield]') === null, 'and no edit form');
    ok(/The Rivergate roof was replaced in 2019\./.test(text(host)), 'the note itself is still shown');
    ok(host.querySelector('[data-apact="approve"]') && host.querySelector('[data-apact="reject"]'), 'Approve and Turn down stay');
    host.querySelector('[data-apact="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0], { m: 'POST', p: '/api/ai/pending/f1/approve', b: { edits: null, acks: [] } }, 'approve sends edits null');

    // RB-1: a multi-line string is drawn as a textarea, and an untouched one is never sent as an edit
    const multi = aiRow({ id: 'm1', args: { note: 'Leak under sink\nTenant home after 5', amount: 1200 } });
    t = makeWin({ respond: srv([multi]) });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    const ta = host.querySelector('[data-apfield="note"]');
    eq(ta && ta.localName, 'textarea', 'a string with a line break gets a textarea');
    eq(ta && ta.value, 'Leak under sink\nTenant home after 5', 'which keeps the line break');
    eq(host.querySelector('[data-apfield="amount"]').localName, 'input', 'a number still gets an input');
    host.querySelector('[data-apact="edit"]').click();
    ta.value = 'Leak under sink\r\nTenant home after 5';     // what a browser may read back: CRLF, the same text
    host.querySelector('[data-apfield="amount"]').value = '1300';
    host.querySelector('[data-apact="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0].b, { edits: { amount: 1300 }, acks: [] }, 'only the field the person changed is sent');
    t = makeWin({ respond: srv([multi]) });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    host.querySelector('[data-apact="edit"]').click();
    host.querySelector('[data-apfield="note"]').value = 'Leak under sink\nTenant home after 6';
    host.querySelector('[data-apact="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0].b, { edits: { note: 'Leak under sink\nTenant home after 6' }, acks: [] }, 'a real change to the text is sent, line break kept');
    const lead = aiRow({ id: 'm2', args: { note: '\nStarts with a break' } });
    t = makeWin({ respond: srv([lead]) });
    host = t.doc.getElementById('host');
    t.AP.mount(host, {}); await settle();
    host.querySelector('[data-apact="edit"]').click();
    host.querySelector('[data-apfield="note"]').value = 'Starts with a break';   // the HTML parser drops a leading break
    host.querySelector('[data-apact="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0].b, { edits: null, acks: [] }, 'the leading break the parser drops is not an edit');

    // RC-2: Quinn's tile shows only admin records; other employees' drafts are pointed at the Employees screen
    const m = makeWin({ quinn: false });
    const posts = [];
    m.win.parent = { postMessage(msg, origin) { posts.push({ msg, origin }); } };
    m.win.flQuinn = {
      employees: () => Promise.resolve({ ok: true, status: 200, data: [{ key: 'quinn', hired: true }] }),
      pending: () => Promise.resolve({ ok: true, status: 200, data: [quinnRow(), fact, aiRow({ id: 'l1', tool: 'propose_document_link', args: { document_id: 'd1' } })] }),
      approve: () => Promise.resolve({ ok: true, status: 200, data: {} }),
    };
    vm.runInContext(QUINN, m.win, { filename: 'quinn.js' });
    const mh = m.doc.getElementById('q');
    m.win.FLQuinn.mount(mh, {});
    await settle();
    eq(mh.querySelectorAll('[data-qcard]').length, 1, 'only the admin record is drawn as a Quinn card');
    ok(!/roof was replaced/.test(text(mh)) && !/create a <b>undefined<\/b>|create a undefined/.test(text(mh)), 'the memory note is not drawn as an admin card');
    ok(/1 other draft waits on the Employees screen\./.test(text(mh)), 'the tile says where the other draft is (the document link is finished here): ' + text(mh).slice(-120));
    mh.querySelector('[data-qelsewhere] [data-qopen]').click();
    eq(posts.map((x) => x.msg), [{ type: 'tcc:open-layer', layer: 'employees' }], 'and opens the Employees screen');
  }

  section('approve several at once');
  {
    const link = (id, over) => aiRow(Object.assign({ id: id, ai_employee_id: 'e-quinn', tool: 'propose_document_link', args: { document_id: 'd' + id, target_type: 'property' },
      confidence: { overall: 0.95, low_fields: [] }, card: { title: 'File paper ' + id } }, over || {}));
    let rows = [link('k1'), link('k2'), link('k3'), link('doubt', { confidence: { overall: 0.5 } }), link('unsure', { confidence: {} }), link('ask', { status: 'needs_input' }),
      link('locked', { confidence: { overall: 0.95, source_sensitive: true } }), link('photo', { confidence: { overall: 0.95, photo_release: true } }),
      link('check', { confidence: { overall: 0.95, sensitive_fields: ['ein'] } }), aiRow({ id: 'bill', tool: 'propose_payable', confidence: { overall: 0.99, low_fields: [] } }),
      aiRow({ id: 'loan', tool: 'propose_admin_record', args: { kind: 'loan' }, confidence: { overall: 0.99, low_fields: [] } })];
    let stopAt = null;
    const respond = (m, p) => {
      if (p === '/api/ai/employees') return { ok: true, status: 200, data: EMPS };
      if (p === '/api/ai/pending') return { ok: true, status: 200, data: rows };
      if (p === '/api/calendar/pending') return { ok: true, status: 200, data: [] };
      const id = (/pending\/([^/]+)\/approve/.exec(p) || [])[1];
      if (!id) return null;
      if (id === stopAt) return { ok: false, status: 401, data: null };
      if (id === 'k2') return { ok: false, status: 404, data: { detail: 'document not found' } };
      rows = rows.filter((r) => r.id !== id);
      return { ok: true, status: 200, data: {} };
    };
    const settleAll = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); };
    const W = makeWin({ respond, quinn: true });
    const host = W.doc.getElementById('host');
    W.AP.mount(host, {}); await settleAll();
    const ids = (sel) => Array.from(host.querySelectorAll(sel)).map((cb) => cb.closest('[data-apcard]').getAttribute('data-apcard'));
    eq(ids('[data-aptick]'), ['ai:k1', 'ai:k2', 'ai:k3'], 'only sure papers can be ticked: no money, no identity, nothing locked, doubtful or waiting for an answer');
    const sent = () => W.calls.filter((c) => /approve$/.test(c.p)).map((c) => c.p.split('/')[4]);
    const go = () => host.querySelector('[data-apgo]');
    ok(go().disabled && /\(0\)/.test(go().textContent), 'nothing is ticked for the person');
    host.querySelector('[data-aptickall]').click();
    ok(!go().disabled && /\(3\)/.test(go().textContent) && sent().length === 0, 'Tick all ticks; it approves nothing');
    go().click(); await settleAll();
    eq(sent(), ['k1', 'k2', 'k3'], 'each ticked one is approved once, through the same call');
    ok(/Approved 2 of 3\. Not approved: File paper k2/.test(text(host)), 'says how many, and names the one that was not');
    ok(W.posts.some((p) => p.msg.type === 'tcc:approvals-changed'), 'the board hears the new count');
    // signed out half way: stops, and says what was not tried
    rows = [link('m1'), link('m2'), link('m3')]; stopAt = 'm2';
    const V = makeWin({ respond, quinn: true }), vh = V.doc.getElementById('host');
    V.AP.mount(vh, {}); await settleAll();
    vh.querySelector('[data-aptickall]').click(); vh.querySelector('[data-apgo]').click(); await settleAll();
    eq(V.calls.filter((c) => /approve$/.test(c.p)).length, 2, 'it stops when the sign-in ends');
    ok(/Approved 1 of 3/.test(text(vh)) && /1 not tried/.test(text(vh)), 'and says so');
    rows = [link('one')]; const O = makeWin({ respond, quinn: true }); O.AP.mount(O.doc.getElementById('host'), {}); await settleAll();
    ok(!O.doc.querySelector('[data-apseveral]') && !O.doc.querySelector('[data-aptick]'), 'one paper: no bar');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
