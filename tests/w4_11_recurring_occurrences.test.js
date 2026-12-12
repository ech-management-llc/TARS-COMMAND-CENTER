'use strict';
/* W4-11 — recurring occurrences (the done history) on the Recurring screen. Plain node.
   Run:  node tests/w4_11_recurring_occurrences.test.js   (exit code 1 on failure)

   Part A drives layers/recurring/artifact/recurring-occurrences.js through require(): the labels
   (a payment item says "Mark paid" / "Paid"), the last line, escaping in the history rows, classify()
   and the API wrapper's exact paths. Part B runs the page's inline script in a vm context against
   the test document (tests/mini_dom.js) with a fake flApi.callX that records every call (the
   w2_15_recurring_screen.test.js harness): buttons are absent when the database update is missing
   or callX is missing; Mark done POSTs the server's NEXT date and re-reads the deadlines and the
   summary; Undo sends DELETE only after confirm; a 403 and a 409 are shown in plain words, as text.
   Records only: nothing on this path pays, drafts or sends. Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'layers', 'recurring', 'artifact');
const HTML = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
const LOGIC = fs.readFileSync(path.join(DIR, 'recurring-logic.js'), 'utf8');
const OCC_SRC = fs.readFileSync(path.join(DIR, 'recurring-occurrences.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

// ── Part A: the module on its own ────────────────────────────────────────────────────────────
async function partA() {
  console.log('A. module');
  const calls = [];
  global.flApi = {
    authed: () => true,
    callX: (m, p, b) => { calls.push([m, p, b]); return Promise.resolve({ ok: true, status: 200, data: {} }); },
  };
  const O = require(path.join(DIR, 'recurring-occurrences.js'));
  eq(O.STATUSES, ['done', 'skipped', 'missed'], 'the status vocabulary matches the server');
  eq(O.actionLabel('payment'), 'Mark paid', 'a payment item says Mark paid');
  eq(O.actionLabel('task'), 'Mark done', 'other items say Mark done');
  eq(O.actionLabel(null), 'Mark done', 'no type says Mark done');
  eq(O.statusLabel('done', 'payment'), 'Paid', 'done on a payment reads Paid');
  eq(O.statusLabel('done', ' Payment '), 'Paid', 'type matched loosely');
  eq(O.statusLabel('done', 'task'), 'Done', 'done elsewhere reads Done');
  eq(O.statusLabel('skipped', 'payment'), 'Skipped', 'skipped');
  eq(O.statusLabel('missed', 'task'), 'Missed', 'missed');
  eq(O.lastLine({ due_date: '2026-12-01', status: 'done' }, 'payment'), 'Last: Paid Dec 1, 2026', 'the last line');
  eq(O.lastLine({ due_date: '2026-01-31T00:00:00Z', status: 'missed' }, 'task'), 'Last: Missed Jan 31, 2026', 'ISO parsed by hand, no time-zone shift');
  eq(O.lastLine(null, 'task'), '', 'no record, no line');
  eq(O.fmtDate('2026-13-01'), '', 'a bad month formats as nothing');

  const evil = O.historyHtml([{ id: 'o"1', due_date: '2026-12-07', status: 'done', note: '<img src=x onerror=alert(1)>' }], 'payment', true);
  ok(evil.indexOf('<img') < 0, 'a note with markup is escaped');
  ok(evil.indexOf('&lt;img src=x onerror=alert(1)&gt;') >= 0, 'and shown as text');
  ok(evil.indexOf('data-undo="o&quot;1"') >= 0, 'the undo id is escaped');
  ok(!/\son\w+=/.test(evil.replace(/&lt;img src=x onerror=alert\(1\)&gt;/, '')), 'no inline handler');
  ok(evil.indexOf('>Paid<') >= 0, 'the history says Paid on a payment item');
  ok(O.historyHtml([{ id: 'o1', due_date: '2026-12-07', status: 'done' }], 'task', false).indexOf('data-undo') < 0, 'no Undo when not allowed');
  ok(O.historyHtml([], 'task', true).indexOf('Nothing recorded yet') >= 0, 'an empty history says so');

  eq(O.classify({ ok: true, status: 200, data: { provisioned: true } }), 'ok', 'ok');
  eq(O.classify({ ok: false, status: 503, data: { detail: 'x' } }), 'not_set_up', '503 is not set up');
  eq(O.classify({ ok: true, status: 200, data: { provisioned: false } }), 'not_set_up', 'provisioned:false is not set up');
  eq(O.classify({ ok: false, status: 403, data: {} }), 'forbidden', '403 is forbidden');
  eq(O.classify({ ok: false, status: 409, data: {} }), 'error', '409 is an error with a detail');
  eq(O.classify({ ok: false, status: 0, data: null }), 'error', 'status 0 while signed in is an error');
  global.flApi.authed = () => false;
  eq(O.classify({ ok: false, status: 0, data: null }), 'signed_out', 'status 0 while signed out');
  global.flApi.authed = () => true;
  eq(O.detailOf({ data: { detail: 'Already recorded' } }), 'Already recorded', 'detail text');
  eq(O.detailOf({ data: { detail: [{ msg: 'field required' }] } }), 'field required', 'a 422 list detail');

  await O.summary();
  await O.list('r/1');
  await O.record('r1', { due_date: '2026-12-07', status: 'done' });
  await O.update('r1', 'o 1', { note: 'n' });
  await O.undo('r1', 'o?1');
  eq(calls, [
    ['GET', '/api/recurring/occurrences/summary', undefined],
    ['GET', '/api/recurring/r%2F1/occurrences', undefined],
    ['POST', '/api/recurring/r1/occurrences', { due_date: '2026-12-07', status: 'done' }],
    ['PATCH', '/api/recurring/r1/occurrences/o%201', { note: 'n' }],
    ['DELETE', '/api/recurring/r1/occurrences/o%3F1', undefined],
  ], 'every call goes through callX with encoded ids');

  delete global.flApi.callX;
  ok(!O.available(), 'without callX the feature is unavailable');
  eq(await O.summary(), { ok: false, status: 0, data: null }, 'and each call resolves an honest failure');
  eq(await O.record('r1', {}), { ok: false, status: 0, data: null }, 'record too');
  delete global.flApi;
}

// ── Part B: the screen ──────────────────────────────────────────────────────────────────────
function pageScript() {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf('FLRecurringLogic') >= 0) return m[1]; }
  throw new Error('no page script');
}
function bodyHtml() {
  const m = /<body>([\s\S]*)<\/body>/.exec(HTML);
  return m[1].replace(/<script[\s\S]*?<\/script>/g, '');
}

const RECS = [
  { id: 'r1', item: 'Mortgage draft (SAMPLE)', cadence: 'monthly', day: 5, type: 'payment',
    entity_code: 'ENT_RIVERGATE', autopay: true, hard: null, details: null },
  { id: 'r2', item: 'Trash out (SAMPLE)', cadence: 'weekly', day: 0, type: 'task',
    entity_code: 'ENT_RIVERGATE', autopay: null, hard: null, details: null },
  { id: 'r3', item: 'Odd job (SAMPLE)', cadence: null, day: null, type: null,
    entity_code: null, autopay: null, hard: null, details: null },
];
const ENTS = [{ code: 'ENT_RIVERGATE', name: 'Rivergate Holdings LLC' }];
const DEADLINES = [
  { id: 'd1', source_kind: 'recurring', source_id: 'r1', due_date: '2026-12-05' },
  { id: 'd2', source_kind: 'recurring', source_id: 'r2', due_date: '2026-12-07' },
];

function boot(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const calls = { list: 0, deadlines: 0, api: [], confirms: [] };
  const responses = opts.responses || {};
  function answer(method, p, body) {
    const key = method + ' ' + p;
    const r = responses[key];
    if (typeof r === 'function') return r(body);
    if (r) return r;
    if (method === 'GET' && p === '/api/recurring/occurrences/summary') {
      return { ok: true, status: 200, data: { provisioned: true, items: {
        r1: { due_date: '2026-11-05', status: 'done', done_at: null },
        r2: { due_date: '2026-11-30', status: 'missed', done_at: null } } } };
    }
    if (method === 'GET' && /\/occurrences$/.test(p)) {
      return { ok: true, status: 200, data: { provisioned: true, next_due: '2026-12-07', occurrences: [
        { id: 'o1', recurring_id: 'r2', due_date: '2026-11-30', status: 'missed', note: '<img src=x onerror=alert(1)>' }] } };
    }
    if (method === 'POST') return { ok: true, status: 201, data: { occurrence: { id: 'o9' }, next_due: '2026-12-14' } };
    if (method === 'DELETE') return { ok: true, status: 204, data: null };
    return { ok: false, status: 500, data: null };
  }
  const flApi = { authed: () => true, authExpired: () => false };
  if (!opts.noCallX) {
    flApi.callX = (m, p, b) => { calls.api.push([m, p, b]); return Promise.resolve(answer(m, p, b)); };
  }
  const win = {
    document: doc,
    confirm: (msg) => { calls.confirms.push(msg); return opts.confirm !== false; },
    flApi: flApi,
    flRecurring: {
      list: () => { calls.list++; return Promise.resolve(JSON.parse(JSON.stringify(RECS))); },
      update: () => Promise.resolve({}), create: () => Promise.resolve({}), del: () => Promise.resolve({}),
    },
    flEntities: { list: () => Promise.resolve(ENTS) },
    flDeadlines: { list: () => { calls.deadlines++; return Promise.resolve(DEADLINES); } },
    console: console,
  };
  win.window = win;
  win.parent = win;
  const ctx = vm.createContext(win);
  vm.runInContext(LOGIC, ctx);
  if (!opts.noModule) vm.runInContext(OCC_SRC, ctx);
  vm.runInContext(pageScript(), ctx);
  return { doc, calls, win };
}
function $(doc, id) { return doc.getElementById(id); }
function summaryCalls(calls) { return calls.api.filter((c) => c[1] === '/api/recurring/occurrences/summary').length; }

async function partB() {
  console.log('B1. buttons and labels');
  let { doc, calls } = boot();
  await settle();
  let rows = $(doc, 'rc-rows');
  eq(summaryCalls(calls), 1, 'the summary is read once after the list loads');
  eq(rows.querySelector('[data-done="r1"]').textContent, 'Mark paid', 'the payment row says Mark paid');
  eq(rows.querySelector('[data-done="r2"]').textContent, 'Mark done', 'the task row says Mark done');
  ok(rows.querySelector('[data-done="r3"]') === null, 'no Mark button without a server NEXT date');
  ok(rows.querySelector('[data-hist="r3"]') !== null, 'History is still offered');
  const text = rows.textContent;
  ok(text.indexOf('Last: Paid Nov 5, 2026') >= 0, 'the payment row shows its last record as Paid');
  ok(text.indexOf('Last: Missed Nov 30, 2026') >= 0, 'the task row shows Missed');
  eq(rows.querySelectorAll('tr')[0].querySelectorAll('td').length, 6, 'the table keeps six columns');
  ok(HTML.indexOf('Marking an item done or paid only records it here; nothing is paid, drafted or sent.') >= 0, 'the banner says it only records');
  ok(/recurring-logic\.js"><\/script>\s*<script src="recurring-occurrences\.js"><\/script>/.test(HTML), 'the module loads after the logic, with no version token');

  console.log('B2. Mark done');
  const deadlinesBefore = calls.deadlines, summaryBefore = summaryCalls(calls);
  rows.querySelector('[data-done="r2"]').click();
  await settle();
  const post = calls.api.filter((c) => c[0] === 'POST');
  eq(post, [['POST', '/api/recurring/r2/occurrences', { due_date: '2026-12-07', status: 'done' }]], 'POSTs the server NEXT date as done');
  ok(calls.deadlines === deadlinesBefore + 1, 'then re-reads the deadlines');
  ok(summaryCalls(calls) === summaryBefore + 1, 'and the summary');
  ok($(doc, 'rc-occ-msg').textContent.indexOf('Done recorded for Dec 7, 2026.') >= 0, 'and says what was recorded');

  console.log('B3. history, escaping and Undo');
  rows = $(doc, 'rc-rows');
  rows.querySelector('[data-hist="r2"]').click();
  await settle();
  const hist = rows.querySelector('[data-hist-for="r2"]');
  ok(hist !== null, 'the history row opens');
  eq(hist.querySelector('td').getAttribute('colspan'), '6', 'spanning the six columns');
  ok(hist.querySelector('img') === null, 'a note with markup is not rendered');
  ok(hist.textContent.indexOf('<img src=x onerror=alert(1)>') >= 0, 'it is shown as text');
  ok(hist.querySelector('#rc-hstatus-r2') !== null && hist.querySelector('#rc-hdate-r2') !== null, 'the earlier-date form is there');
  // Undo cancelled: nothing sent
  ({ doc, calls } = boot({ confirm: false }));
  await settle();
  $(doc, 'rc-rows').querySelector('[data-hist="r2"]').click();
  await settle();
  $(doc, 'rc-rows').querySelector('[data-undo="o1"]').click();
  await settle();
  eq(calls.confirms.length, 1, 'Undo asks first');
  eq(calls.api.filter((c) => c[0] === 'DELETE').length, 0, 'a cancelled Undo sends nothing');
  ({ doc, calls } = boot());
  await settle();
  $(doc, 'rc-rows').querySelector('[data-hist="r2"]').click();
  await settle();
  $(doc, 'rc-rows').querySelector('[data-undo="o1"]').click();
  await settle();
  eq(calls.api.filter((c) => c[0] === 'DELETE'), [['DELETE', '/api/recurring/r2/occurrences/o1', undefined]], 'Undo sends DELETE to the right path after confirm');
  ok(calls.confirms[0].indexOf('most recent record') >= 0, 'the Undo question says NEXT only moves back for the most recent record');
  const notYours = "Only the person who recorded it, the item's creator or the platform owner can change it";
  ({ doc, calls } = boot({ responses: { 'DELETE /api/recurring/r2/occurrences/o1': { ok: false, status: 403, data: { detail: notYours } } } }));
  await settle();
  $(doc, 'rc-rows').querySelector('[data-hist="r2"]').click();
  await settle();
  $(doc, 'rc-rows').querySelector('[data-undo="o1"]').click();
  await settle();
  eq($(doc, 'rc-occ-msg').textContent, notYours, 'a 403 on Undo shows the server reason, not the view-only line');
  ({ doc, calls } = boot({ responses: { 'DELETE /api/recurring/r2/occurrences/o1': { ok: false, status: 403, data: {} } } }));
  await settle();
  $(doc, 'rc-rows').querySelector('[data-hist="r2"]').click();
  await settle();
  $(doc, 'rc-rows').querySelector('[data-undo="o1"]').click();
  await settle();
  ok($(doc, 'rc-occ-msg').textContent.indexOf('can change or undo it') >= 0, 'a 403 on Undo without a reason says who may undo');

  console.log('B4. an earlier date from the history form');
  ({ doc, calls } = boot());
  await settle();
  $(doc, 'rc-rows').querySelector('[data-hist="r1"]').click();
  await settle();
  const sel = $(doc, 'rc-hstatus-r1');
  eq(sel.querySelector('option').textContent, 'Paid', 'the status select says Paid on a payment item');
  $(doc, 'rc-hdate-r1').value = '2026-11-05';
  sel.value = 'skipped';
  $(doc, 'rc-hnote-r1').value = 'bank holiday';
  $(doc, 'rc-rows').querySelector('[data-hsave="r1"]').click();
  await settle();
  eq(calls.api.filter((c) => c[0] === 'POST'), [['POST', '/api/recurring/r1/occurrences', { due_date: '2026-11-05', status: 'skipped', note: 'bank holiday' }]], 'the form posts date, status and note');

  console.log('B5. refusals');
  ({ doc, calls } = boot({ responses: { 'POST /api/recurring/r2/occurrences': { ok: false, status: 403, data: { detail: 'Marking items done needs edit access (view is read-only)' } } } }));
  await settle();
  $(doc, 'rc-rows').querySelector('[data-done="r2"]').click();
  await settle();
  eq($(doc, 'rc-occ-msg').textContent, 'You can view this item but not mark it done.', 'a 403 in plain words');
  const conflict = 'Already recorded for 2026-12-07. Change or undo that record instead. <b>x</b>';
  ({ doc, calls } = boot({ responses: { 'POST /api/recurring/r2/occurrences': { ok: false, status: 409, data: { detail: conflict } } } }));
  await settle();
  $(doc, 'rc-rows').querySelector('[data-done="r2"]').click();
  await settle();
  eq($(doc, 'rc-occ-msg').textContent, conflict, 'the 409 detail is shown');
  ok($(doc, 'rc-occ-msg').querySelector('b') === null, 'as text, never as markup');
  eq(calls.deadlines, 1, 'a refused write reloads nothing');

  console.log('B6. hidden or not set up');
  ({ doc, calls } = boot({ responses: { 'GET /api/recurring/occurrences/summary': { ok: true, status: 200, data: { provisioned: false, items: {} } } } }));
  await settle();
  rows = $(doc, 'rc-rows');
  ok(rows.querySelector('[data-done]') === null && rows.querySelector('[data-hist]') === null, 'no buttons when the database update is missing');
  eq($(doc, 'rc-occ-note').textContent, 'Marking items done needs a database update that has not been applied yet.', 'one muted line says why');
  ok($(doc, 'rc-occ-note').style.display !== 'none', 'and it is shown');
  ({ doc, calls } = boot({ responses: { 'GET /api/recurring/occurrences/summary': { ok: false, status: 503, data: { detail: 'x' } } } }));
  await settle();
  ok($(doc, 'rc-rows').querySelector('[data-done]') === null, 'a 503 summary hides the buttons too');
  ({ doc, calls } = boot({ noCallX: true }));
  await settle();
  ok($(doc, 'rc-rows').querySelector('[data-done]') === null && $(doc, 'rc-rows').querySelector('[data-hist]') === null, 'no buttons when callX is missing');
  eq($(doc, 'rc-occ-note').style.display, 'none', 'and no message');
  ok($(doc, 'rc-rows').textContent.indexOf('Mortgage draft (SAMPLE)') >= 0, 'the list still shows');
  ({ doc, calls } = boot({ noModule: true }));
  await settle();
  ok($(doc, 'rc-rows').querySelector('[data-hist]') === null, 'no buttons when the module is absent');
  eq(calls.api.length, 0, 'and no occurrence call is made');
}

(async function main() {
  try {
    await partA();
    await partB();
  } catch (e) {
    failed++;
    console.log('  FAIL: threw ' + (e && e.stack || e));
  }
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
