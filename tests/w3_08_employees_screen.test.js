'use strict';
/* W3-08 — the Employees drill-in (layers/employees/artifact/index.html). Plain node, no dependencies.
   Run:  node tests/w3_08_employees_screen.test.js   (exit code 1 on failure)

   Its own loader (built on tests/mini_dom.js) runs shared/fl-approvals.js and the page's inline script in ONE vm
   context with a fake flApi.callX, so the inbox and the page talk exactly as they do in a browser.

   1. the page: sections in order with ids, script order, ?v= stamp, no PUT to action-policies anywhere
   2. honest states: signed out (zero calls), 503, [], any other failure, a ten-row roster
   3. AI Staff: hire / un-hire through the server, 403 in the server's words, the un-hire question with its count,
      always-on and unavailable rows without a button, the board's own engine when embedded, Skip only there
   4. Automatic approval: off and read-only, an L2 row on paper, the switch reading on, 403, a failed read
   5. the inbox on the page: ?employee filter, #approvals, the waiting count filters the inbox
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const PAGE_REL = 'layers/employees/artifact/index.html';
const HTML = read(PAGE_REL);
const AP_SRC = read('shared/fl-approvals.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 20); i++) await tick(); }

function inlineScript(html, marker) {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) { if (m[1].indexOf(marker) >= 0) return m[1]; }
  throw new Error('no inline script with ' + marker);
}
function bodyMarkup(html) { const b = html.indexOf('<body>'), s = html.indexOf('<script', b); return html.slice(b + 6, s); }

/* loadPage(opts): opts.authed, opts.respond(m, p, b) -> {ok,status,data}, opts.confirm, opts.setup (a fake board
   FLSetup: when set, the page sits in a same-origin board frame), opts.direct (opened on its own: parent === window),
   opts.search, opts.hash, opts.noApprovals (fl-approvals.js not loaded). */
function loadPage(opts) {
  opts = opts || {};
  const doc = createDocument(bodyMarkup(HTML));
  const calls = [], posts = [], confirms = [], scrolled = [];
  const win = {
    document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, Object, Array, String, Number,
    Date, JSON, Math, RegExp, isNaN, isFinite, encodeURIComponent, decodeURIComponent, Error,
    location: { origin: 'https://board.test', hostname: 'board.test', href: 'https://board.test/' + PAGE_REL, search: opts.search || '', hash: opts.hash || '' },
    confirm: (q) => { confirms.push(q); return opts.confirm === undefined ? true : !!opts.confirm; },
    addEventListener() {},
  };
  win.window = win; win.self = win; win.top = win;
  if (opts.direct) win.parent = win;
  else win.parent = { postMessage(msg, origin) { posts.push({ msg, origin }); }, FLSetup: opts.setup || undefined };
  win.flApi = {
    authed: () => opts.authed !== false,
    authExpired: () => false,
    callX: (m, p, b) => {
      calls.push({ m, p, b });
      const r = opts.respond ? opts.respond(m, p, b) : null;
      return Promise.resolve(r || { ok: false, status: 0, data: null });
    },
  };
  const sec = doc.getElementById('approvals');
  if (sec) sec.scrollIntoView = () => { scrolled.push('approvals'); };
  vm.createContext(win);
  if (!opts.noApprovals) vm.runInContext(AP_SRC, win, { filename: 'fl-approvals.js' });
  vm.runInContext(inlineScript(HTML, 'flApprovals'), win, { filename: PAGE_REL });
  return { doc, win, calls, posts, confirms, scrolled };
}
function text(el) { return el.textContent.replace(/\s+/g, ' '); }
const posts = (calls) => calls.filter((c) => c.m !== 'GET');

/* the ten employees, as GET /api/ai/employees serves them (TARS first) */
const ORDER = ['tars', 'coach', 'reed', 'margo', 'scout', 'jordan', 'dean', 'iris', 'quinn', 'casey'];
const DISPLAY = { tars: 'TARS', coach: 'Coach', reed: 'Reed', margo: 'Margo', scout: 'Scout', jordan: 'Jordan', dean: 'Dean', iris: 'Iris', quinn: 'Quinn', casey: 'Casey' };
function roster(over) {
  return ORDER.map((k) => Object.assign({ id: 'e-' + k, tenant_id: 't-1', key: k, display: DISPLAY[k],
    hired: k === 'tars' || k === 'coach' || k === 'reed', always_on: k === 'tars' || k === 'coach',
    available: k !== 'casey', proposes: [] }, (over || {})[k] || {}));
}
function aiRow(id, emp) {
  return { id, ai_employee_id: 'e-' + emp, tool: 'propose_rent_note', status: 'pending', args: { note: 'Rivergate note ' + id },
    confidence: {}, created_at: '2026-12-01T10:00:00Z' };
}
function server(opts) {
  opts = opts || {};
  const st = { emps: opts.emps || roster(), ai: opts.ai || [], cal: opts.cal || [], hire: opts.hire, status: opts.status, policies: opts.policies };
  st.respond = (m, p, b) => {
    if (m === 'GET' && p === '/api/ai/employees') return st.empsRes || { ok: true, status: 200, data: st.emps };
    if (m === 'GET' && p === '/api/ai/pending') return { ok: true, status: 200, data: st.ai };
    if (m === 'GET' && p === '/api/calendar/pending') return { ok: true, status: 200, data: st.cal };
    if (m === 'GET' && p === '/api/connections/status') return st.status || { ok: true, status: 200, data: { switches: { l2_enabled: { on: false, declared: true } } } };
    if (m === 'GET' && p === '/api/ai/action-policies') return st.policies || { ok: true, status: 200, data: [] };
    if (m === 'POST' && /^\/api\/ai\/employees\/[^/]+\/hire$/.test(p)) return st.hire ? st.hire(p, b) : { ok: true, status: 200, data: { cancelled_draft_ids: [] } };
    return null;
  };
  return st;
}

(async () => {
  section('1. the page itself');
  {
    const doc = createDocument(bodyMarkup(HTML));
    const ids = Array.from(doc.querySelectorAll('section')).map((s) => s.id);
    eq(ids, ['approvals', 'ai-staff', 'l2-policy', 'people'], 'sections in order with their ids');
    eq(text(doc.getElementById('people-body')).trim(), 'Loading your people…', 'People holds only the loading sentence until people.js draws it');
    ok(doc.getElementById('restart-setup') !== null, 'there is a Restart setup button');
    ok(/Waiting for your OK/i.test(text(doc.getElementById('approvals'))) && /AI Staff/i.test(text(doc.getElementById('ai-staff'))) && /Automatic approval/i.test(text(doc.getElementById('l2-policy'))), 'section headings');
    ok(/Nothing is billed, billing for employees is not turned on\./.test(text(doc.getElementById('ai-staff'))), 'the billing sentence stays');
    const srcs = [], re = /<script\b[^>]*\bsrc="([^"]+)"/g; let m;
    while ((m = re.exec(HTML))) if (!/shared\/fl-theme\.js/.test(m[1])) srcs.push(m[1]);   // colors only, no server call
    eq(srcs.map((s) => s.split('?')[0].replace('../../../shared/', '')), ['../../../config/env.js', 'fl-auth.js', 'fl-api.js', 'fl-state.js', 'fl-calendar-logic.js', '../../document-navigator/artifact/navigator.js', 'quinn.js', 'fl-approvals.js', 'fl-access.js', 'fl-labels.js', 'fl-linked-docs.js', 'fl-records-tile.js', './people.js', 'fl-tile-settings.js'], 'shared script order');
    const cal = read('layers/calendar/artifact/index.html');
    const stamp = (cal.match(/fl-api\.js\?v=([\w-]+)/) || [])[1];
    ok(srcs[0] === '../../../config/env.js', 'config/env.js loads first, with no ?v= (config/ is network-first in sw.js)');
    ok(!!stamp && srcs.slice(1).every((s) => /\/navigator\.js$/.test(s) || s.split('?v=')[1] === stamp), 'every other ?v= is the current stamp (' + stamp + ')');
    ok(/FLSettings\.mount\(\{tileId:'employees'\}\)/.test(HTML), 'FLSettings.mount({tileId:\'employees\'})');
    ['shared/fl-approvals.js', PAGE_REL].forEach((f) => {
      const s = read(f);
      ok(!/['"]PUT['"]/.test(s), f + ' makes no PUT call at all');
      ok(!/PUT[^\n]{0,80}action-policies/.test(s), f + ' has no PUT to action-policies');
    });
    ok(!/\son[a-z]+\s*=\s*["']/i.test(bodyMarkup(HTML)) && !/\son[a-z]+=\\?["']/.test(inlineScript(HTML, 'flApprovals')), 'no inline event handlers in the markup or the drawn HTML');
    ok(/postMessage\([^)]*window\.location\.origin\)/.test(inlineScript(HTML, 'flApprovals')), 'the page posts only to its own origin');
    ok(read('sw.js').indexOf("'./shared/fl-approvals.js'") >= 0, 'sw.js precaches shared/fl-approvals.js');
  }

  section('2. honest states');
  {
    let t = loadPage({ authed: false });
    await settle();
    eq(t.calls.length, 0, 'signed out: zero API calls');
    ok(t.doc.getElementById('emp-live').style.display === 'none' && t.doc.getElementById('emp-auth').style.display === 'block', 'signed out: only the sign-in card shows');
    ok(/Sign in to the Command Center/.test(text(t.doc.getElementById('emp-auth'))), 'the card says to sign in');
    t.doc.getElementById('emp-signin').click();
    eq(t.posts, [{ msg: { type: 'tcc:signin:request' }, origin: 'https://board.test' }], 'its button posts tcc:signin:request to the board origin');

    let s = server(); s.empsRes = { ok: false, status: 503, data: { detail: 'AI employees are not set up yet' } };
    t = loadPage({ respond: s.respond }); await settle();
    eq(text(t.doc.getElementById('staff-list')).trim(), 'AI employees are not set up yet, a database update has not been applied.', '503: not set up');
    s = server({ emps: [] });
    t = loadPage({ respond: s.respond }); await settle();
    eq(text(t.doc.getElementById('staff-list')).trim(), 'AI employees belong to a company account, and this sign-in has none.', '[]: no company account');
    s = server(); s.empsRes = { ok: false, status: 500, data: null };
    t = loadPage({ respond: s.respond }); await settle();
    eq(text(t.doc.getElementById('staff-list')).trim(), 'Your AI staff could not be read just now.', 'any other failure');
    t = loadPage({ respond: server().respond, noApprovals: true }); await settle();
    ok(/could not load/.test(text(t.doc.getElementById('ap-host'))) && t.doc.querySelectorAll('[data-strow]').length === 10, 'without fl-approvals.js the inbox says so and the roster still reads');

    s = server({ ai: [aiRow('a1', 'reed'), aiRow('a2', 'reed'), aiRow('a3', 'quinn')] });
    t = loadPage({ respond: s.respond }); await settle();
    const rows = Array.from(t.doc.querySelectorAll('[data-strow]'));
    eq(rows.map((r) => r.getAttribute('data-strow')), ORDER, 'ten rows in server order, TARS first');
    eq(t.calls.filter((c) => c.p === '/api/ai/employees').length, 1, 'the roster is read once (shared with the inbox)');
    const row = (k) => t.doc.querySelector('[data-strow="' + k + '"]');
    ok(/Portfolio lead/.test(text(row('reed'))) && /Company-wide/.test(text(row('tars'))) && /Tenant liaison on the Tenant Portal/.test(text(row('casey'))), 'roles from the board\'s own words');
    ok(/2 waiting/.test(text(row('reed'))) && /1 waiting/.test(text(row('quinn'))) && /0 waiting/.test(text(row('margo'))), 'N waiting from the inbox counts');
    ['tars', 'coach'].forEach((k) => {
      ok(/Always on/.test(text(row(k))) && row(k).querySelectorAll('button').length === 0, k + ': Always on, no button');
    });
    ok(/The Tenant Portal is not turned on for this account/.test(text(row('casey'))) && row('casey').querySelectorAll('button').length === 0, 'Casey unavailable: the sentence, no button');
    ok(row('reed').querySelector('[data-stunhire]') && !row('reed').querySelector('[data-sthire]'), 'a hired lead offers Un-hire');
    ok(row('margo').querySelector('[data-sthire]') && !row('margo').querySelector('[data-stunhire]'), 'an unhired lead offers Hire');
    ok(t.doc.querySelector('[data-stskip]') === null, 'without the board engine there is no Skip');
  }

  section('3. hire and un-hire');
  {
    let s = server();
    let t = loadPage({ respond: s.respond, direct: true }); await settle();
    t.doc.querySelector('[data-sthire="margo"]').click(); await settle();
    eq(posts(t.calls), [{ m: 'POST', p: '/api/ai/employees/margo/hire', b: { hired: true } }], 'opened directly, Hire posts {hired:true} to the exact path');
    ok(/Margo is hired on your account\. Nothing is billed, billing for employees is not turned on\./.test(text(t.doc.getElementById('staff-msg'))), 'and says so after the server agreed');
    eq(t.posts.length, 0, 'opened directly, nothing is posted to a parent');

    s = server({ hire: () => ({ ok: false, status: 403, data: { detail: 'only the Tenant-Owner can hire or un-hire an AI employee' } }) });
    t = loadPage({ respond: s.respond }); await settle();
    t.doc.querySelector('[data-sthire="margo"]').click(); await settle();
    eq(text(t.doc.getElementById('staff-msg')), 'Only the Tenant-Owner can hire or un-hire an AI employee.', '403 is shown in the server\'s own words');
    ok(t.doc.querySelector('[data-sthire="margo"]') && !t.doc.querySelector('[data-sthire="margo"]').disabled, 'and the row is unchanged');
    eq(t.calls.filter((c) => c.p === '/api/ai/pending').length, 1, 'a refused hire reloads nothing');

    s = server({ ai: [aiRow('a1', 'reed'), aiRow('a2', 'reed')] });
    t = loadPage({ respond: s.respond, confirm: false }); await settle();
    t.doc.querySelector('[data-stunhire="reed"]').click(); await settle();
    eq(t.confirms, ['Un-hiring Reed turns down the 2 drafts Reed has waiting. Continue?'], 'the un-hire question carries the count');
    eq(posts(t.calls).length, 0, 'declining makes no call');

    // the count is AI drafts only: the server's un-hire never turns down calendar drafts
    s = server({ ai: [aiRow('a1', 'reed')], cal: [{ id: 'c1', status: 'pending', source: 'reed', target: 'fl', proposed: { summary: 'Walk-through' }, created_at: '2026-12-02T00:00:00Z' }] });
    t = loadPage({ respond: s.respond, confirm: false }); await settle();
    ok(/2 waiting/.test(text(t.doc.querySelector('[data-strow="reed"]'))), 'the row counts both waiting drafts');
    t.doc.querySelector('[data-stunhire="reed"]').click(); await settle();
    eq(t.confirms, ['Un-hiring Reed turns down the 1 drafts Reed has waiting. Continue?'], 'the un-hire question counts only the AI drafts it will turn down');

    s = server({ ai: [aiRow('a1', 'reed'), aiRow('a2', 'reed')], hire: () => ({ ok: true, status: 200, data: { key: 'reed', hired: false, cancelled_draft_ids: ['a1', 'a2'] } }) });
    t = loadPage({ respond: s.respond }); await settle();
    s.ai = []; s.emps = roster({ reed: { hired: false } });
    t.doc.querySelector('[data-stunhire="reed"]').click(); await settle();
    eq(posts(t.calls), [{ m: 'POST', p: '/api/ai/employees/reed/hire', b: { hired: false } }], 'un-hire posts {hired:false}');
    ok(/Reed is not hired now\. 2 waiting drafts were turned down\./.test(text(t.doc.getElementById('staff-msg'))), 'it reports cancelled_draft_ids.length');
    eq(t.calls.filter((c) => c.p === '/api/ai/pending').length, 2, 'and reloads the inbox');
    ok(t.doc.querySelector('[data-sthire="reed"]') !== null, 'the row now offers Hire');
    eq(t.posts.filter((x) => x.msg.type === 'tcc:approvals-changed').map((x) => [x.msg.total, x.origin]), [[0, 'https://board.test']], 'the board is told about the change, to its own origin');

    // embedded in the board: the board's own engine, Skip offered
    const asked = [];
    const setup = { hireArea: (g, v) => { asked.push([g, v]); return Promise.resolve({ ok: true, msg: 'Reed is hired on your account. Nothing is billed — billing for employees isn’t turned on.' }); },
      restartSetup: () => { asked.push(['restart']); return Promise.resolve({ ok: true, msg: 'Setup restarted.' }); } };
    s = server({ emps: roster({ reed: { hired: false } }) });
    t = loadPage({ respond: s.respond, setup }); await settle();
    s.emps = roster();   // the board engine asked the server, which now has Reed hired
    ok(t.doc.querySelector('[data-stskip="reed"]') !== null, 'in the board, area leads get a Skip (do it by hand) button');
    ok(t.doc.querySelector('[data-stskip="tars"]') === null && t.doc.querySelector('[data-stskip="casey"]') === null, 'no Skip for always-on or unavailable employees');
    t.doc.querySelector('[data-sthire="reed"]').click(); await settle();
    eq(asked, [['portfolio', 'hire']], 'the embedded path calls parent.FLSetup.hireArea instead of the route');
    eq(posts(t.calls).length, 0, 'and the page itself posts no hire');
    ok(/Reed is hired/.test(text(t.doc.getElementById('staff-msg'))), 'the board engine\'s words are shown');
    t.doc.querySelector('[data-stskip="margo"]').click(); await settle();
    eq(asked[1], ['financial', 'skip'], 'Skip asks the board engine for skip');
    t.doc.getElementById('restart-setup').click(); await settle();
    eq(asked[2], ['restart'], 'Restart setup goes through the board engine');

    // embedded un-hire: the roster and inbox are re-read and what the server did is reported
    const asked2 = [];
    const setup2 = { hireArea: (g, v) => { asked2.push([g, v]); return Promise.resolve({ ok: true, msg: 'Reed is not hired on your account.' }); } };
    s = server({ ai: [aiRow('a1', 'reed'), aiRow('a2', 'reed')] });
    t = loadPage({ respond: s.respond, setup: setup2 }); await settle();
    s.ai = []; s.emps = roster({ reed: { hired: false } });
    t.doc.querySelector('[data-stunhire="reed"]').click(); await settle();
    eq(asked2, [['portfolio', null]], 'embedded un-hire goes through the board engine');
    eq(text(t.doc.getElementById('staff-msg')), 'Reed is not hired now. 2 waiting drafts were turned down.', 'and reports how many drafts were turned down, from the re-read');
    // a stale board copy: ok with no words, and the server still has Reed hired
    const setup3 = { hireArea: () => Promise.resolve({ ok: true, msg: '' }) };
    s = server({ ai: [aiRow('a1', 'reed')] });
    t = loadPage({ respond: s.respond, setup: setup3 }); await settle();
    t.doc.querySelector('[data-stunhire="reed"]').click(); await settle();
    ok(/Nothing changed on the server: Reed is still hired\./.test(text(t.doc.getElementById('staff-msg'))) && !/Done/.test(text(t.doc.getElementById('staff-msg'))), 'an ok that changed nothing on the server is not reported as done');
    ok(t.doc.querySelector('[data-stunhire="reed"]') !== null, 'and the row still shows Reed hired');
    t = loadPage({ respond: server().respond, direct: true }); await settle();
    t.doc.getElementById('restart-setup').click(); await settle();
    ok(/Restart setup works from the board/.test(text(t.doc.getElementById('restart-msg'))), 'opened directly, Restart says where it works');
  }

  section('4. automatic approval (L2), read-only');
  {
    const pol = { ok: true, status: 200, data: [{ id: 'p1', action_type: 'calendar_create', level: 'L2', active: true,
      params: { allowed_hours: { start: '09:00', end: '17:00' }, allowed_weekdays: [1, 2, 3], max_duration_minutes: 60, allowed_properties: ['Rivergate'], max_usd: 50 } }] };
    let t = loadPage({ respond: server({ policies: pol }).respond }); await settle();
    let box = text(t.doc.getElementById('l2-body'));
    ok(/Automatic approval is off\. Every proposal waits for a person\./.test(box), 'switch off: the off sentence');
    ok(/Calendar appointments/.test(box) && /Set to automatic on paper, but nothing runs on its own because the master switch is off\./.test(box), 'an L2 row says it is automatic on paper only');
    ok(/Only between 09:00 and 17:00/.test(box) && /Only on Monday, Tuesday, Wednesday/.test(box) && /No longer than 60 minutes/.test(box) && /Only at: Rivergate/.test(box) && /Up to \$50/.test(box), 'params in plain words');
    eq(t.doc.querySelectorAll('#l2-policy input, #l2-policy select, #l2-policy button').length, 0, 'no edit controls');
    ok(t.calls.every((c) => c.m === 'GET' || /\/hire$/.test(c.p)), 'nothing but reads');
    t = loadPage({ respond: server({ status: { ok: true, status: 200, data: { switches: { l2_enabled: { on: true, declared: true } } } } }).respond }); await settle();
    box = text(t.doc.getElementById('l2-body'));
    ok(/The master switch reads on, but automatic approval is not built, so every proposal still waits for a person\./.test(box) && !/Automatic approval is off/.test(box), 'switch reading on: still waits for a person');
    t = loadPage({ respond: server({ status: { ok: true, status: 200, data: { switches: { l2_enabled: { on: true, declared: true } } } }, policies: pol }).respond }); await settle();
    box = text(t.doc.getElementById('l2-body'));
    ok(!/master switch is off/.test(box) && /Set to automatic on paper, but automatic approval is not built, so a person still approves each one\./.test(box), 'switch reading on: an L2 row does not claim the switch is off');
    // the real list route sends params as JSON text
    const polStr = { ok: true, status: 200, data: [Object.assign({}, pol.data[0], { params: JSON.stringify(pol.data[0].params) }), { id: 'p2', action_type: 'calendar_create', level: 'L1', params: '{not json' }] };
    t = loadPage({ respond: server({ policies: polStr }).respond }); await settle();
    box = text(t.doc.getElementById('l2-body'));
    ok(/Only between 09:00 and 17:00/.test(box) && /No longer than 60 minutes/.test(box) && /Up to \$50/.test(box), 'params sent as JSON text are still shown in plain words');
    ok(/A person approves each one/.test(box) && !/not json/.test(box), 'params that are not readable JSON show no limits and do not break the panel');
    t = loadPage({ respond: server({ policies: { ok: false, status: 403, data: { detail: 'only a Tenant-Owner can manage action policies' } } }).respond }); await settle();
    ok(/Only the account owner can see these limits\./.test(text(t.doc.getElementById('l2-body'))), '403: the owner sentence');
    t = loadPage({ respond: server({ policies: { ok: false, status: 500, data: null } }).respond }); await settle();
    ok(/These limits could not be read just now\./.test(text(t.doc.getElementById('l2-body'))), 'a failed read says so');
    ok(/Automatic approval is off/.test(text(t.doc.getElementById('l2-body'))), 'and still says it is off');
  }

  section('5. the inbox on the page');
  {
    const s = server({ ai: [aiRow('a1', 'reed'), aiRow('a2', 'quinn')], cal: [{ id: 'c1', status: 'pending', source: 'chat', target: 'fl', proposed: { summary: 'Walk-through', start_iso: '2026-12-09T15:00:00-06:00', end_iso: '2026-12-09T16:00:00-06:00' }, created_at: '2026-12-02T00:00:00Z' }] });
    let t = loadPage({ respond: s.respond, search: '?employee=reed', hash: '#approvals' }); await settle();
    eq(t.doc.querySelectorAll('#ap-host [data-apcard]').length, 1, '?employee=reed filters the inbox');
    eq(t.scrolled.length, 1, '#approvals scrolls the inbox into view');
    t = loadPage({ respond: s.respond, search: '?employee=<script>' }); await settle();
    eq(t.doc.querySelectorAll('#ap-host [data-apcard]').length, 3, 'an unknown ?employee is ignored');
    const bad = loadPage({ respond: s.respond, search: '?employee=%E0' }); await settle();
    eq(bad.doc.querySelectorAll('#ap-host [data-apcard]').length, 3, 'a malformed ?employee=%E0 shows the unfiltered inbox instead of stopping the page');
    eq(bad.doc.querySelectorAll('[data-strow]').length, 10, 'and the roster still draws');
    eq(t.scrolled.length, 0, 'no hash, no scroll');
    t.doc.querySelector('[data-stfilter="quinn"]').click();
    eq(t.doc.querySelectorAll('#ap-host [data-apcard]').length, 1, 'clicking "1 waiting" filters the inbox to that employee');
    eq(t.scrolled.length, 1, 'and brings the inbox into view');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
