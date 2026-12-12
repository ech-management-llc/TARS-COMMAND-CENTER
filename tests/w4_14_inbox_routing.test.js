#!/usr/bin/env node
/* tests/w4_14_inbox_routing.test.js — W4-14: file a message to a record, and Quinn's filing suggestions.
   Plain node, no dependencies.   Run:  node tests/w4_14_inbox_routing.test.js   (exit 1 on any failure)

   The real tile page (layers/inbox/artifact/index.html) is drawn in tests/mini_dom.js and BOTH of its inline
   scripts run in a vm window: the W2-32 script and the W4-14 filing script that wraps it. The Foundation Layer
   API is a fake answering from a script per case; every call is recorded. Made-up data only (the fictitious
   "Rivergate" set; phone numbers are built at run time).

     1. signed out          -> no API call; no filing panel
     2. File it             -> POST /api/inbox/items {source:'gmail', external_ref} THEN PUT .../route
                               {target_type, target_id}, in that order; the row shows a Filed pill
     3. refusals            -> 503 / 403 / 404 say the plain words; nothing is shown as filed
     4. Unfile, Mark done   -> DELETE .../route, PATCH {status}
     5. before patch 074    -> ready:false says the database update is missing
     6. Quinn               -> needs_input: Confirm record sends affirm {target_type, target_id};
                               pending: Approve / Turn down post to approve / reject
     7. a text              -> files with source 'sms' and the lead id
     8. nothing is sent     -> no request URL names send, outbound or mail; the panel says nobody is told
     9. escaping            -> API text never becomes markup                                                   */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');

const ROOT = path.resolve(__dirname, '..');
const PAGE = 'layers/inbox/artifact/index.html';
const HTML = fs.readFileSync(path.join(ROOT, PAGE), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async (n) => { for (let i = 0; i < (n || 14); i++) await new Promise((r) => setImmediate(r)); };

const ALL_CALLS = [];
const PHONE = '+1' + '555' + '0100' + '789';
const PROP = '66666666-6666-6666-6666-666666666666';
const ITEM = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';

function bodyHtml() {
  const body = HTML.slice(HTML.indexOf('<body>') + 6, HTML.lastIndexOf('</body>'));
  return body.replace(/<script[\s\S]*?<\/script>/gi, '');
}
function inlineScript(marker) {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf(marker) >= 0) return m[1]; }
  throw new Error('no script with ' + marker);
}
const MAIN = inlineScript('var inboxApi');
const FILING = inlineScript('var filingApi');

const CONNECTED = { status: { ok: true, status: 200, data: { connected: true, google_email: 'desk@rivergate.test' } } };
function mail(id, subject) {
  return { id, thread_id: 't-' + id, from: 'Rivergate Lettings <desk@rivergate.test>', subject, snippet: 'see attached',
    date: 'Mon, 1 Dec 2026', unread: true, link: 'https://mail.google.com/mail/u/0/#all/' + id };
}
function item(extra) {
  return Object.assign({ id: ITEM, source: 'gmail', external_ref: 'm1', status: 'open', target_type: null, target_id: null }, extra || {});
}

async function makeTile(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const target = new EventTarget();
  const calls = [];
  const signedIn = opts.signedIn !== false;
  const api = opts.api || (() => ({ ok: false, status: 503, data: null }));
  const win = {
    document: doc, console, URL, Event, CustomEvent, Date, Promise, JSON, Math, String, Number, Array, Object, isNaN,
    encodeURIComponent, setTimeout, clearTimeout,
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
  };
  win.window = win; win.self = win; win.parent = win;
  doc._window = target;
  win.flApi = {
    authed: () => signedIn,
    callX(method, p, body) {
      ALL_CALLS.push(method + ' ' + p);
      calls.push({ method, path: p, body: body === undefined ? null : JSON.parse(JSON.stringify(body)) });
      return Promise.resolve(api(method, p, body));
    },
  };
  win.flGoogle = {
    status: () => Promise.resolve((opts.google || {}).status || { ok: true, status: 200, data: { connected: false } }),
    importance: () => Promise.resolve({ ok: false, status: 404, data: null }),
    inbox: () => Promise.resolve((opts.google || {}).inbox || { ok: false, status: 503, data: null }),
    setImportance: () => Promise.resolve({ ok: true, status: 200, data: { vips: [], keywords: [], use_gmail_signals: true } }),
  };
  win.FLState = { load: () => Promise.resolve({ value: null, source: 'none' }), saveNow: () => Promise.resolve({ ok: true, status: 200 }) };
  const ctx = vm.createContext(win);
  vm.runInContext(MAIN, ctx, { filename: PAGE + '#w2-32' });
  vm.runInContext(FILING, ctx, { filename: PAGE + '#w4-14' });
  await vm.runInContext('bootInbox()', ctx);
  await settle();
  const $ = (id) => doc.getElementById(id);
  return { doc, win, calls, $, run: (c) => vm.runInContext(c, ctx), text: (id) => ($(id) ? $(id).textContent : '') };
}
const rows = (t) => Array.from(t.doc.querySelectorAll('#msglist .msg[data-kind]'));
const btn = (t, sel) => t.doc.querySelector(sel);
function pick(t, type, id) {
  const ty = t.$('fil-type'); ty.value = type; ty.dispatchEvent(new Event('change', { bubbles: true }));
  return settle().then(() => { const r = t.$('fil-rec'); r.value = id; });
}

/* a scripted API: routes answer from `world`; unknown routes 503 */
function scripted(world) {
  return function (method, p, body) {
    const key = method + ' ' + p.split('?')[0];
    if (world[key]) return typeof world[key] === 'function' ? world[key](body, p) : world[key];
    return { ok: false, status: 503, data: null };
  };
}
const NONE_FILED = { ok: true, status: 200, data: { ready: true, items: [] } };
const PROPS = { ok: true, status: 200, data: [{ id: PROP, address: '412 Oakmont Dr' }] };

(async function main() {
  // ── 1. signed out ──────────────────────────────────────────────────
  section('1. signed out');
  {
    const t = await makeTile({ signedIn: false });
    eq(t.calls, [], 'no API call while signed out');
    t.run('SEL={kind:"mail", id:"m1"}; filMount();');
    eq(t.$('file-panel'), null, 'no filing panel while signed out');
  }

  // ── 2. File it ─────────────────────────────────────────────────────
  section('2. File it: create, then route');
  {
    const world = {
      'GET /api/inbox/items': NONE_FILED, 'GET /api/ai/pending': { ok: true, status: 200, data: [] },
      'GET /api/properties': PROPS,
      'POST /api/inbox/items': { ok: true, status: 201, data: item() },
      ['PUT /api/inbox/items/' + ITEM + '/route']: (b) => ({ ok: true, status: 200, data: item({ status: 'filed', target_type: b.target_type, target_id: b.target_id }) }),
    };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { google_email: 'desk@rivergate.test', messages: [mail('m1', 'Roof quote'), mail('m2', 'Hello')] } } }), api: scripted(world) });
    const read = t.calls.find((c) => c.path.indexOf('/api/inbox/items?') === 0);
    eq(read && read.path, '/api/inbox/items?external_refs=m1%2Cm2', 'one read asks which listed messages are already filed');
    rows(t)[0].click(); await settle();
    ok(!!t.$('file-panel'), 'opening a message shows the FILE TO A RECORD panel');
    ok(/nobody is emailed or texted/.test(t.text('file-panel')), 'the panel says filing tells nobody');
    eq(Array.from(t.$('fil-type').querySelectorAll('option')).map((o) => o.textContent).slice(1),
      ['Company', 'Property', 'Deal', 'Work order', 'Admin record', 'Lease'], 'the six kinds of record are offered');
    btn(t, '[data-fil="go"]').click(); await settle();
    ok(/Pick a kind of record and the record first/.test(t.text('fil-msg')), 'File it without a record asks for one');
    eq(t.calls.filter((c) => c.method !== 'GET').length, 0, 'and sends nothing');
    await pick(t, 'property', PROP);
    ok(t.calls.some((c) => c.method === 'GET' && c.path === '/api/properties'), 'the record list is the scoped properties read');
    btn(t, '[data-fil="go"]').click(); await settle();
    const writes = t.calls.filter((c) => c.method !== 'GET');
    eq(writes, [
      { method: 'POST', path: '/api/inbox/items', body: { source: 'gmail', external_ref: 'm1' } },
      { method: 'PUT', path: '/api/inbox/items/' + ITEM + '/route', body: { target_type: 'property', target_id: PROP } },
    ], 'File it posts the message, then routes it, in that order');
    ok(/Filed to Property/.test(t.text('fil-msg')) && /nobody was emailed or texted/.test(t.text('fil-msg')), 'the screen says where it went and that nobody was told');
    ok(/Filed: Property/.test(rows(t)[0].textContent), 'the filed row shows the Filed pill');
    ok(!/Filed:/.test(rows(t)[1].textContent), 'the other row does not');
    ok(/Filed to: Property · 412 Oakmont Dr/.test(t.text('file-panel')), 'the panel names the record it is filed to');
  }
  {
    // a message already filed shows its pill on first paint
    const world = { 'GET /api/inbox/items': { ok: true, status: 200, data: { ready: true, items: [item({ status: 'filed', target_type: 'deal', target_id: 'd1' })] } },
      'GET /api/ai/pending': { ok: true, status: 200, data: [] } };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x')] } } }), api: scripted(world) });
    ok(/Filed: Deal/.test(rows(t)[0].textContent), 'an already-filed message shows its pill when the list loads');
  }

  // ── 3. refusals ────────────────────────────────────────────────────
  section('3. refusals say the plain words');
  for (const [status, words, step] of [
    [503, 'Filing needs a database update that has not been applied yet.', 'create'],
    [403, 'Filing mail is limited to cleared principals — ask an owner.', 'create'],
    [404, 'That record is not one you can see.', 'route']]) {
    const world = {
      'GET /api/inbox/items': NONE_FILED, 'GET /api/ai/pending': { ok: true, status: 200, data: [] }, 'GET /api/properties': PROPS,
      'POST /api/inbox/items': step === 'create' ? { ok: false, status, data: { detail: 'x' } } : { ok: true, status: 201, data: item() },
      ['PUT /api/inbox/items/' + ITEM + '/route']: { ok: false, status, data: { detail: 'x' } },
    };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x')] } } }), api: scripted(world) });
    rows(t)[0].click(); await settle();
    await pick(t, 'property', PROP);
    btn(t, '[data-fil="go"]').click(); await settle();
    eq(t.text('fil-msg'), words, 'a ' + status + ' on ' + step + ' says: ' + words);
    ok(!/Filed:/.test(rows(t)[0].textContent), 'and nothing shows as filed');
    if (step === 'create') eq(t.calls.filter((c) => c.method === 'PUT').length, 0, 'a refused create routes nothing');
  }
  {
    const world = { 'GET /api/inbox/items': { ok: false, status: 403, data: { detail: 'the connected mailbox is limited to cleared principals' } },
      'GET /api/ai/pending': { ok: true, status: 200, data: [] } };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x')] } } }), api: scripted(world) });
    rows(t)[0].click(); await settle();
    ok(/limited to cleared principals — ask an owner/.test(t.text('file-panel')) && !t.$('fil-type'), 'a member without the mailbox tier gets the plain refusal and no picker');
  }

  // ── 4. Unfile, Mark done ───────────────────────────────────────────
  section('4. Unfile and status');
  {
    let current = item({ status: 'filed', target_type: 'property', target_id: PROP });
    const world = {
      'GET /api/inbox/items': () => ({ ok: true, status: 200, data: { ready: true, items: [current] } }),
      'GET /api/ai/pending': { ok: true, status: 200, data: [] },
      ['DELETE /api/inbox/items/' + ITEM + '/route']: () => { current = item(); return { ok: true, status: 200, data: current }; },
      ['PATCH /api/inbox/items/' + ITEM]: (b) => { current = Object.assign({}, current, { status: b.status }); return { ok: true, status: 200, data: current }; },
    };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x')] } } }), api: scripted(world) });
    rows(t)[0].click(); await settle();
    ok(!!btn(t, '[data-fil="move"]') && !!btn(t, '[data-fil="unfile"]'), 'a filed message offers Move and Unfile');
    btn(t, '[data-fil="status"][data-fil-status="done"]').click(); await settle();
    eq(t.calls.filter((c) => c.method === 'PATCH').map((c) => [c.path, c.body]), [['/api/inbox/items/' + ITEM, { status: 'done' }]], 'Mark done sends one PATCH with the status');
    ok(/Marked done\./.test(t.text('fil-msg')), 'and says so');
    btn(t, '[data-fil="unfile"]').click(); await settle();
    eq(t.calls.filter((c) => c.method === 'DELETE').map((c) => c.path), ['/api/inbox/items/' + ITEM + '/route'], 'Unfile sends one DELETE of the route');
    ok(!/Filed:/.test(rows(t)[0].textContent) && !!t.$('fil-type'), 'the pill is gone and the picker is back');
    btn(t, '[data-fil="go"]').click(); await settle();
    eq(t.calls.filter((c) => c.method === 'POST').length, 0, 'filing again reuses the existing row (no second POST) and needs a record first');
  }

  // ── 5. before patch 074 ────────────────────────────────────────────
  section('5. before the database update');
  {
    const world = { 'GET /api/inbox/items': { ok: true, status: 200, data: { ready: false, items: [] } }, 'GET /api/ai/pending': { ok: true, status: 200, data: [] } };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x')] } } }), api: scripted(world) });
    rows(t)[0].click(); await settle();
    ok(/Filing needs a database update that has not been applied yet\./.test(t.text('file-panel')), 'ready:false says the update is missing');
    eq(t.$('fil-type'), null, 'and offers no picker');
  }

  // ── 6. Quinn's suggestions ─────────────────────────────────────────
  section('6. Quinn suggests a filing');
  {
    const card = (rec) => ({ title: 'File a message to a property', fields: [['Message', 'Mail message m1'], ['Files to', 'property'], ['Record', rec]] });
    let pending = [
      { id: 'q1', tool: 'propose_inbox_route', status: 'needs_input', args: { source: 'gmail', external_ref: 'm1', target_type: 'property', target_id: null, target_descriptor: '412 Oakmont' }, card: card('412 Oakmont') },
      { id: 'q2', tool: 'propose_inbox_route', status: 'pending', args: { source: 'gmail', external_ref: 'm2', target_type: 'property', target_id: PROP }, card: card('412 Oakmont Dr') },
      { id: 'q3', tool: 'propose_document_link', status: 'pending', args: { external_ref: 'm1' }, card: card('not mine') },
    ];
    const world = {
      'GET /api/inbox/items': NONE_FILED, 'GET /api/properties': PROPS,
      'GET /api/ai/pending': () => ({ ok: true, status: 200, data: pending }),
      'POST /api/ai/pending/q1/affirm': { ok: true, status: 200, data: { id: 'q1', status: 'pending' } },
      'POST /api/ai/pending/q2/approve': () => { pending = pending.filter((p) => p.id !== 'q2'); return { ok: true, status: 200, data: { status: 'committed' } }; },
      'POST /api/ai/pending/q2/reject': { ok: false, status: 409, data: { detail: 'draft is not in a rejectable state' } },
    };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x'), mail('m2', 'y')] } } }), api: scripted(world) });
    rows(t)[0].click(); await settle();
    ok(/Quinn suggests filing this to 412 Oakmont \(Property\)\./.test(t.text('file-panel')), 'the needs-input suggestion shows with its record words');
    eq(t.doc.querySelectorAll('[data-fil-sug]').length, 1, 'only Quinn\'s inbox suggestion for this message shows');
    await pick(t, 'property', PROP);
    btn(t, '[data-fil-q="affirm"]').click(); await settle();
    eq(t.calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.body]), [['/api/ai/pending/q1/affirm', { target_type: 'property', target_id: PROP }]],
      'Confirm record sends affirm {target_type, target_id}');
    rows(t)[1].click(); await settle();
    btn(t, '[data-fil-q="reject"]').click(); await settle();
    ok(/already decided/.test(t.text('fil-msg')), 'a 409 on turn down is said in plain words');
    btn(t, '[data-fil-q="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.path === '/api/ai/pending/q2/approve').map((c) => c.body), [{ edits: null, acks: [] }], 'Approve posts approve with no edits');
    ok(/Approved — filed\. Nobody was emailed or texted\./.test(t.text('fil-msg')), 'the screen says it is filed and nobody was told');
    ok(t.calls.filter((c) => c.path.indexOf('/api/inbox/items?') === 0).length >= 2, 'approve refreshes the filed pills');
    eq(t.doc.querySelectorAll('[data-fil-sug]').length, 0, 'the decided suggestion leaves the panel');
  }

  // ── 6b. after a person confirms: the record that will be written ───
  section('6b. a confirmed suggestion names the confirmed record; a new work order can be confirmed');
  {
    const PROP2 = '68686868-6868-4868-8868-686868686868';
    const card = (rec) => ({ title: 'File a message to a property', fields: [['Message', 'Mail message m1'], ['Files to', 'property'], ['Record', rec]] });
    let pending = [
      { id: 'q1', tool: 'propose_inbox_route', status: 'needs_input', args: { source: 'gmail', external_ref: 'm1', target_type: 'property', target_id: PROP, target_descriptor: '412 Oakmont Dr' }, card: card('412 Oakmont Dr') },
      { id: 'q6', tool: 'propose_inbox_route', status: 'needs_input', args: { source: 'gmail', external_ref: 'm2', target_type: 'work_order', target_id: null, new_work_order: { notes: 'Leak' } },
        card: { title: 'File a message to a new work order', fields: [['Message', 'Mail message m2'], ['Files to', 'work order'], ['Record', 'A new work order: Leak']] } },
    ];
    const world = {
      'GET /api/inbox/items': NONE_FILED,
      'GET /api/properties': { ok: true, status: 200, data: [{ id: PROP, address: '412 Oakmont Dr' }, { id: PROP2, address: '9 Elm Ct' }] },
      'GET /api/ai/pending': () => ({ ok: true, status: 200, data: pending }),
      'POST /api/ai/pending/q1/affirm': (b) => {
        pending[0] = Object.assign({}, pending[0], { status: 'pending', args: Object.assign({}, pending[0].args, { target_id: b.target_id, target_descriptor: null }), card: card(b.target_id) });
        return { ok: true, status: 200, data: pending[0] };
      },
      'POST /api/ai/pending/q6/affirm': () => { pending[1] = Object.assign({}, pending[1], { status: 'pending' }); return { ok: true, status: 200, data: pending[1] }; },
    };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x'), mail('m2', 'y')] } } }), api: scripted(world) });
    rows(t)[0].click(); await settle();
    eq(btn(t, '[data-fil-q="affirm-new"]'), null, 'a plain record suggestion offers no new-work-order confirm');
    await pick(t, 'property', PROP2);
    btn(t, '[data-fil-q="affirm"]').click(); await settle();
    ok(/Quinn suggests filing this to 9 Elm Ct \(Property\)\./.test(t.text('file-panel')), 'after confirming another record the suggestion names that record');
    ok(!/filing this to 412 Oakmont/.test(t.text('file-panel')), 'and no longer Quinn\'s first guess');
    rows(t)[1].click(); await settle();
    ok(/Quinn suggests filing this to A new work order: Leak \(Work order\)\./.test(t.text('file-panel')), 'the new-work-order suggestion shows its plan');
    btn(t, '[data-fil-q="affirm-new"]').click(); await settle();
    eq(t.calls.filter((c) => c.path === '/api/ai/pending/q6/affirm').map((c) => c.body), [{ target_type: 'work_order' }], 'Confirm new work order sends affirm with no record id');
    ok(/New work order confirmed\. Approve it when it looks right\./.test(t.text('fil-msg')), 'the screen says the plan is confirmed');
    ok(btn(t, '[data-fil-q="approve"]') !== null, 'and it can now be approved');
  }

  // ── 7. a text ──────────────────────────────────────────────────────
  section('7. a text from an unknown number');
  {
    const lead = { id: 'L-1', owner_user_id: 'o-1', from_phone: PHONE, body: 'Leak under the sink at 412', status: 'new', created_at: '2026-12-01T15:00:00Z' };
    const world = {
      'GET /api/sms/leads': { ok: true, status: 200, data: [lead] }, 'GET /api/inbox/items': NONE_FILED,
      'GET /api/ai/pending': { ok: true, status: 200, data: [] }, 'GET /api/properties': PROPS,
      'POST /api/inbox/items': { ok: false, status: 404, data: { detail: 'text not found' } },
    };
    const t = await makeTile({ api: scripted(world) });
    const read = t.calls.find((c) => c.path.indexOf('/api/inbox/items?') === 0);
    eq(read && read.path, '/api/inbox/items?external_refs=L-1', 'the filed read covers texts too');
    rows(t)[0].click(); await settle();
    await pick(t, 'property', PROP);
    btn(t, '[data-fil="go"]').click(); await settle();
    eq(t.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ source: 'sms', external_ref: 'L-1' }], 'a text files with source sms and its lead id');
    ok(/texts are filed by the account owner only/.test(t.text('fil-msg')), 'a refused text says only the owner can file it');
  }

  // ── 7b. W4-INT fixes: hidden targets, every listed ref read, no silent move ──
  section('7b. a filing to a record you cannot see; long lists; an unread filing (W4-INT RC-5, RB-3)');
  {
    // RC-5: the API hides the record (target_hidden) but the message is filed
    const world = { 'GET /api/inbox/items': { ok: true, status: 200, data: { ready: true, items: [item({ status: 'filed', target_type: null, target_id: null, target_hidden: true })] } },
      'GET /api/ai/pending': { ok: true, status: 200, data: [] } };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x')] } } }), api: scripted(world) });
    ok(/Filed/.test(rows(t)[0].textContent) && !/Filed:/.test(rows(t)[0].textContent), 'a hidden-target row shows a Filed pill that names no kind');
    rows(t)[0].click(); await settle();
    ok(/Filed to a record you cannot see/.test(t.text('file-panel')), 'the panel says it is filed to a record you cannot see');
    ok(btn(t, '[data-fil="go"]') === null && btn(t, '[data-fil="move"]') === null && btn(t, '[data-fil="unfile"]') === null,
      'and offers no File it, Move or Unfile (the server would answer 404)');
    ok(!/Marked filed/.test(t.text('file-panel')), 'no "Marked filed." under a File it picker');
  }
  {
    // RB-3: 60 texts -> two reads (50 + 10); a filed text far down the list shows its pill
    const leads = [];
    for (let i = 1; i <= 60; i++) leads.push({ id: 'L-' + i, owner_user_id: 'o-1', from_phone: PHONE, body: 'text ' + i, status: 'new', created_at: '2026-12-01T15:00:00Z' });
    const world = {
      'GET /api/sms/leads': { ok: true, status: 200, data: leads }, 'GET /api/ai/pending': { ok: true, status: 200, data: [] },
      'GET /api/inbox/items': (b, p) => {
        const refs = decodeURIComponent(p.split('external_refs=')[1] || '').split(',');
        return { ok: true, status: 200, data: { ready: true, items: refs.indexOf('L-55') >= 0
          ? [item({ source: 'sms', external_ref: 'L-55', status: 'filed', target_type: 'property', target_id: PROP })] : [] } };
      },
    };
    const t = await makeTile({ api: scripted(world) });
    const reads = t.calls.filter((c) => c.path.indexOf('/api/inbox/items?') === 0)
      .map((c) => decodeURIComponent(c.path.split('external_refs=')[1]).split(',').length);
    eq(reads, [50, 10], 'every listed ref is read, 50 a call');
    const r55 = t.doc.querySelector('#msglist .msg[data-id="L-55"]');
    ok(r55 && /Filed: Property/.test(r55.textContent), 'the 55th text shows its Filed pill');
  }
  {
    // RB-3: the board did not know the message was filed; the create answer says it is -> show it, never route
    const world = {
      'GET /api/inbox/items': NONE_FILED, 'GET /api/ai/pending': { ok: true, status: 200, data: [] }, 'GET /api/properties': PROPS,
      'POST /api/inbox/items': { ok: true, status: 200, data: item({ status: 'filed', target_type: 'deal', target_id: 'd1' }) },
      ['PUT /api/inbox/items/' + ITEM + '/route']: (b) => ({ ok: true, status: 200, data: item({ status: 'filed', target_type: b.target_type, target_id: b.target_id }) }),
    };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x')] } } }), api: scripted(world) });
    rows(t)[0].click(); await settle();
    await pick(t, 'property', PROP);
    btn(t, '[data-fil="go"]').click(); await settle();
    eq(t.calls.filter((c) => c.method === 'PUT').length, 0, 'an already-filed message is never routed from File it');
    ok(/already filed to Deal/.test(t.text('fil-msg')) && /Nothing was changed/.test(t.text('fil-msg')), 'the screen says where it is already filed');
    ok(/Filed to: Deal/.test(t.text('file-panel')) && btn(t, '[data-fil="move"]') !== null, 'the panel now shows the filing with Move');
  }

  // ── 8. nothing is sent ─────────────────────────────────────────────
  section('8. nothing on the filing panel sends');
  {
    const off = ALL_CALLS.filter((k) => /send|outbound|mail\b|\/messages\//i.test(k.split(' ')[1].replace(/^\/api\/google\/inbox/, '')));
    eq(off, [], 'no request URL names send, outbound, mail or messages');
    ok(ALL_CALLS.length > 25, '(and there were calls to check: ' + ALL_CALLS.length + ')');
    ok(!/\bsend\w*\(|\/send\b|messages\/send|sms\/outbound|api\.twilio|gmail\.googleapis/i.test(FILING), 'the filing script has no send call and no Gmail or Twilio address');
    ok(FILING.indexOf('inboxApi') < 0, 'the filing script stays apart from the W2-32 script (its route list is pinned there)');
    ok(!/onclick=|onchange=/.test(HTML), 'no inline handlers');
    const paths = Array.from(new Set(FILING.match(/'\/api\/[^']*'/g) || [])).sort();
    eq(paths, ["'/api/admin-records/kinds'", "'/api/admin-records?kind='", "'/api/ai/pending'", "'/api/ai/pending/'",
      "'/api/deals'", "'/api/entities'", "'/api/inbox/items'", "'/api/inbox/items/'", "'/api/leases'",
      "'/api/properties'", "'/api/work-orders'"].sort(), 'the filing script calls only these routes');
  }

  // ── 9. escaping ────────────────────────────────────────────────────
  section('9. API text never becomes markup');
  {
    const evil = '<img src=x onerror="alert(1)"><script>alert(2)</script>"\'&';
    const world = {
      'GET /api/inbox/items': NONE_FILED,
      'GET /api/ai/pending': { ok: true, status: 200, data: [{ id: evil, tool: 'propose_inbox_route', status: 'pending', args: { source: 'gmail', external_ref: 'm1', target_type: 'property' }, card: { fields: [['Record', evil]] } }] },
      'GET /api/properties': { ok: true, status: 200, data: [{ id: evil, address: evil }] },
    };
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { messages: [mail('m1', 'x')] } } }), api: scripted(world) });
    rows(t)[0].click(); await settle();
    const ty = t.$('fil-type'); ty.value = 'property'; ty.dispatchEvent(new Event('change', { bubbles: true })); await settle();
    ok(t.doc.querySelectorAll('img').length === 0 && t.doc.querySelectorAll('script').length === 0, 'no element is drawn from API text');
    ok(t.text('file-panel').indexOf('<img') >= 0, 'the text is shown as text');
    eq(t.run('filOptions("entity", [{code:"RIVERGATE_A", name:"Rivergate A LLC"}, {name:"no code"}])'), [{ id: 'RIVERGATE_A', label: 'Rivergate A LLC (RIVERGATE_A)' }], 'a company is picked by its code; a row without one is dropped');
    eq(t.run('filRecordsPath("admin_record", "vendor")'), '/api/admin-records?kind=vendor', 'admin records are read by folder');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
