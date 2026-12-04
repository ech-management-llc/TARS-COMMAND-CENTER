'use strict';
/* W2-26 — the Legal and Sign screens, run (not grepped). Plain node, no dependencies, no network.
   Run:  node tests/w2_26_legal_sign.test.js   (exit code 1 on failure)

   What it proves:
     1. shared/fl-api-legal.js on top of the real shared/fl-api.js: every call goes through the one
        authed path with the right method, path and body; ids are URL-encoded; answers are
        status-carrying and a network failure is status 0, never a throw.
     2. the pure helpers: the five-character escaper, the plain refusal sentences per status, the
        KPI row from rows, the form shaping (blank stays unknown; an edit sends only what changed),
        the signed-documents merge, link labels, and the https-only open.
     3. the Legal screen in a small DOM: KPIs and rows come from the API answer (with active leases),
        a hostile title is escaped, edit sends only the changed field, a refusal is shown in plain
        words and changes nothing on screen, delete asks first, a failed load hides the add form,
        signed out shows the sign-in note and calls nothing; Dean's name, no Sloane, no alert()
        snippets, law look-up and case law say "not connected".
     4. the Sign screen in a small DOM: signed documents from every signed kind, newest first, each
        once, with their links; Open goes to the https link only; the DocuSign link opens DocuSign;
        no envelope status and nothing that sends.
   Made-up data only (the fictitious Rivergate set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, EventTarget } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const API_SRC = read('shared/fl-api.js');
const LEGAL_SRC = read('shared/fl-api-legal.js');
const LEGAL_HTML = read('layers/legal/artifact/index.html');
const SIGN_HTML = read('layers/sign/artifact/index.html');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 30); i++) await tick(); }

// ── a window with the real fl-api.js + fl-api-legal.js and a fake fetch ─────────────────────
const BASE = 'https://api.rivergate.test';
function apiWorld(routes, opts) {
  opts = opts || {};
  const store = new Map(opts.signedOut ? [] : [['fl_auth_token', 'tok-1']]);
  const calls = [];
  const win = {
    console, setTimeout, clearTimeout, URL, FL_API_BASE: BASE, FormData: function () {},
    localStorage: {
      get length() { return store.size; }, key: i => Array.from(store.keys())[i] || null,
      getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
    },
    fetch: async (url, init) => {
      const u = new URL(url), method = (init && init.method) || 'GET';
      const p = u.pathname + u.search;
      calls.push({ method, path: p, body: init && init.body ? JSON.parse(init.body) : null,
        auth: init && init.headers && init.headers.Authorization });
      const h = routes[method + ' ' + p];
      if (h === 'throw') throw new Error('network down');
      if (!h) return { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
      const r = typeof h === 'function' ? h() : h;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
  };
  win.window = win;
  win.flAuth = { token: () => store.get('fl_auth_token'), needsRefresh: () => false, refresh: async () => false };
  const ctx = vm.createContext(win);
  vm.runInContext(API_SRC, ctx, { filename: 'fl-api.js' });
  vm.runInContext(LEGAL_SRC, ctx, { filename: 'fl-api-legal.js' });
  return { win, calls };
}
// the helpers alone (no fl-api.js underneath)
const bare = (function () {
  const win = { console, URL }; win.window = win;
  vm.runInContext(LEGAL_SRC, vm.createContext(win), { filename: 'fl-api-legal.js' });
  return win;
})();
const L = bare.flLegal;

// ── a tile page in a small DOM ──────────────────────────────────────────────────────────────
function pageBody(html) {
  const body = html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('</body>'));
  return body.replace(/<script[\s\S]*?<\/script>/gi, '');
}
function inlineScripts(html) {
  const out = [], re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}
/* opts.api(method, path, body) -> {ok,status,data}; opts.signedOut; opts.confirm; opts.lists */
async function pageWorld(html, opts) {
  opts = opts || {};
  const doc = createDocument(pageBody(html));
  const target = new EventTarget();
  const calls = [], opened = [], posted = [], confirms = [], drops = [];
  const win = {
    document: doc, console, URL, setTimeout, clearTimeout, Promise, JSON, Date, Math, Event,
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
    confirm: (q) => { confirms.push(q); return opts.confirm !== false; },
    open: (u, t, f) => { opened.push([u, t, f]); return null; },
    alert: () => { throw new Error('alert() must not be used'); },
  };
  win.window = win; win.self = win;
  win.parent = { postMessage: (m) => posted.push(m) };          // inside the board: flOpen posts to the shell
  doc._window = target;
  win.flApi = {
    authed: () => !opts.signedOut, authExpired: () => false,
    callX: (method, p, body) => { calls.push({ method, path: p, body: body || null });
      return Promise.resolve((opts.api && opts.api(method, p, body)) || { ok: false, status: 404, data: { detail: 'Not Found' } }); },
  };
  win.flEntities = { list: () => Promise.resolve(opts.entities || []) };
  win.flProperties = { list: () => Promise.resolve(opts.properties || []) };
  win.FLDocDrop = { mount: (el, o) => drops.push(o) };
  win.FLSettings = { mount: () => ({}) };
  const ctx = vm.createContext(win);
  vm.runInContext(LEGAL_SRC, ctx, { filename: 'fl-api-legal.js' });
  inlineScripts(html).forEach((s, i) => vm.runInContext(s, ctx, { filename: 'inline-' + i + '.js' }));
  await settle();
  return { doc, win, calls, opened, posted, confirms, drops, $: (id) => doc.getElementById(id) };
}
function click(el) { el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })); }
// visible text with a space between elements (textContent would run "OPEN" and "1" together)
const txt = (el) => (el ? el.innerHTML.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim() : '');

const M1 = { id: 'aaaaaaaa-0000-0000-0000-000000000001', title: 'Deposit dispute', kind: 'dispute', status: 'open',
  counterparty: 'Sample Tenant', opened_date: '2026-11-01', next_action: 'reply to letter', next_action_date: '2026-12-01',
  entity_code: 'RIVERGATE_A', property_id: null, notes: null, created_by: 'u1' };
const M2 = { id: 'aaaaaaaa-0000-0000-0000-000000000002', title: 'Purchase contract', kind: 'contract', status: 'pending',
  counterparty: null, opened_date: null, next_action: 'option period ends', next_action_date: '2099-01-15',
  entity_code: null, property_id: 'pppppppp-0000-0000-0000-000000000001', notes: null, created_by: 'u1' };
const M3 = { id: 'aaaaaaaa-0000-0000-0000-000000000003', title: '<img src=x onerror="alert(1)">', kind: 'other', status: 'closed',
  counterparty: null, opened_date: null, next_action: null, next_action_date: '2020-01-01', entity_code: null,
  property_id: null, notes: null, created_by: 'u1' };

(async function () {
  // ── 1. the client ─────────────────────────────────────────────────
  section('1. shared/fl-api-legal.js on the real fl-api.js');
  {
    const w = apiWorld({
      'GET /api/legal-matters': { status: 200, body: [M1] },
      'GET /api/legal-matters?status=open&property_id=p%2F1': { status: 200, body: [] },
      'POST /api/legal-matters': { status: 201, body: Object.assign({}, M1, { id: 'new' }) },
      'PATCH /api/legal-matters/a%2Fb': { status: 403, body: { detail: 'no' } },
      'DELETE /api/legal-matters/x': { status: 204, body: null },
      'GET /api/leases?status=active': { status: 200, body: [{ id: 1 }, { id: 2 }, { id: 3 }] },
      'GET /api/documents?kind=signed_documents': { status: 200, body: [{ id: 'd1', name: 'a.pdf', kind: 'signed_documents', uploaded_at: '2026-11-01T00:00:00Z' }] },
      'GET /api/documents?kind=signed_lease': { status: 200, body: [{ id: 'd2', name: 'b.pdf', kind: 'signed_lease', uploaded_at: '2026-11-20T00:00:00Z' }, { id: 'd1', name: 'a.pdf', kind: 'signed_documents' }] },
      'GET /api/documents?kind=signed_notice': { status: 200, body: [] },
      'GET /api/documents?kind=signed_closing': { status: 500, body: null },
      'GET /api/documents/d1/links': { status: 200, body: [] },
      'GET /api/documents/d1/download': { status: 200, body: { url: 'https://files.rivergate.test/x' } },
      'GET /api/legal-matters/boom': 'throw',
    });
    const a = await w.win.flLegalMatters.listX();
    eq([a.ok, a.status, a.data.length], [true, 200, 1], 'list is status-carrying');
    eq(w.calls[0].auth, 'Bearer tok-1', 'through the one authed path (the token rides fl-api.js)');
    await w.win.flLegalMatters.listX({ status: 'open', property_id: 'p/1' });
    eq(w.calls[1].path, '/api/legal-matters?status=open&property_id=p%2F1', 'filters are encoded');
    const c = await w.win.flLegalMatters.createX({ title: 'x' });
    eq([w.calls[2].method, w.calls[2].body, c.status], ['POST', { title: 'x' }, 201], 'create posts the body');
    const u = await w.win.flLegalMatters.updateX('a/b', { status: 'closed' });
    eq([w.calls[3].method, w.calls[3].path, u.ok, u.status, u.data.detail], ['PATCH', '/api/legal-matters/a%2Fb', false, 403, 'no'], 'a refusal comes back with its status and words');
    const d = await w.win.flLegalMatters.delX('x');
    eq([d.ok, d.status], [true, 204], 'delete answers 204');
    const boom = await w.win.flLegalMatters.getX('boom');
    eq([boom.ok, boom.status], [false, 0], 'a network failure is status 0, not a throw');
    const ls = await w.win.flLegalLeases.activeX();
    eq([ls.ok, ls.count], [true, 3], 'active leases are counted from the list');
    const sd = await w.win.flSignedDocs.listX();
    eq(sd.docs.map(x => x.id), ['d2', 'd1'], 'signed kinds merged, newest first, each once');
    eq([sd.ok, sd.partial], [true, true], 'one kind failing marks the list partial, not empty');
    eq(w.calls.filter(x => x.path.indexOf('/api/documents?kind=') === 0).map(x => x.path.split('=')[1]),
      ['signed_documents', 'signed_lease', 'signed_notice', 'signed_closing'], 'every signed kind is asked for');
    const op = await w.win.flSignedDocs.openX('d1');
    eq(op.data.url, 'https://files.rivergate.test/x', 'open asks for the short-lived link');
    ok(w.calls.every(x => x.method === 'GET' || x.path.indexOf('/api/legal-matters') === 0), 'nothing but legal matters is ever written');
  }
  {
    const w = apiWorld({ 'GET /api/leases?status=active': { status: 403, body: { detail: 'x' } } });
    const ls = await w.win.flLegalLeases.activeX();
    eq([ls.ok, ls.status, ls.count], [false, 403, null], 'an unread lease count is null, never 0');
    const out = apiWorld({}, { signedOut: true });
    const r = await out.win.flLegalMatters.listX();
    eq([r.ok, r.status, out.calls.length], [false, 0, 0], 'signed out: status 0 and nothing sent');
    const r2 = await bare.flLegalMatters.listX();
    eq([r2.ok, r2.status], [false, 0], 'without fl-api.js loaded: status 0, never a throw');
  }

  // ── 2. helpers ────────────────────────────────────────────────────
  section('2. pure helpers');
  eq(L.esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;', 'esc escapes all five characters');
  eq(L.esc(null), '', 'esc of nothing is empty');
  ok(/No answer came back/.test(L.refusalText(0, null, 'save')) && /Nothing was changed/.test(L.refusalText(0, null, 'save')), 'status 0: no answer, nothing changed');
  ok(!/Nothing was changed/.test(L.refusalText(0, null, 'load')), 'a failed load does not talk about changes');
  eq(L.refusalText(403, { detail: "only the matter's creator, the owner, or someone with edit access to its company can edit it" }, 'save'),
    "Not allowed: only the matter's creator, the owner, or someone with edit access to its company can edit it. Nothing was changed.", '403 carries the server\'s plain words');
  ok(/view-only/.test(L.refusalText(403, null, 'save')), '403 without words still says why');
  ok(/^Not found: legal matter not found. Reload/.test(L.refusalText(404, { detail: 'legal matter not found' }, 'delete')), '404 says not found and to reload');
  eq(L.refusalText(422, { detail: [{ loc: ['body', 'title'], msg: 'String should have at least 1 character' }] }, 'save'),
    'Please check the fields: title: String should have at least 1 character. Nothing was changed.', '422 names the field');
  ok(/database update/.test(L.refusalText(503, null, 'load')), '503 says the service is not ready');
  ok(/\(500\)/.test(L.refusalText(500, null, 'save')), 'another status names itself');
  ok(/session has ended/.test(L.refusalText(401, null, 'save')), '401 asks to sign in');

  {
    const k = L.kpis([M1, M2, M3], 7, '2026-12-03');
    eq([k.total, k.open, k.pending, k.closed, k.contracts, k.overdue, k.activeLeases], [3, 1, 1, 1, 1, 1, 7], 'KPIs counted from rows; a closed matter is never overdue');
    eq(k.next && [k.next.date, k.next.title], ['2026-12-01', 'Deposit dispute'], 'the next action is the earliest open one');
    const e = L.kpis([], null, '2026-12-03');
    eq([e.open, e.next, e.activeLeases], [0, null, null], 'no rows: zeros from data, no next action, leases unknown');
    eq(L.kpis(null, 'x').activeLeases, null, 'a non-number lease count stays unknown');
  }
  eq(L.dueTag('2026-12-01', '2026-12-03').cls, 'rr', 'a past date is overdue');
  eq(L.dueTag('2026-12-05', '2026-12-03').txt, 'in 2 days · 2026-12-05', 'within a week says how soon');
  eq(L.dueTag('2026-12-03', '2026-12-03').txt, 'today · 2026-12-03', 'today says today');
  eq(L.dueTag('2027-02-01', '2026-12-03').cls, '', 'later is neutral');
  eq(L.dueTag(null), null, 'no date, no tag');

  eq(L.matterBody({ title: '  Notice  ', kind: 'eviction', status: 'open', counterparty: ' ', notes: '' }).body,
    { title: 'Notice', kind: 'eviction', status: 'open' }, 'blank fields are left out (unknown stays unknown)');
  eq(L.matterBody({ title: ' ' }).error, 'A title is required.', 'a title is required');
  eq(L.matterBody({ title: 'x', kind: 'vibes' }).error, 'Pick a type from the list.', 'the type vocabulary is closed');
  eq(L.matterBody({ title: 'x', next_action_date: '12/01/2026' }).error, 'The next-action date must be a date.', 'a date must be a date');
  {
    const form = { title: M1.title, kind: 'dispute', status: 'closed', counterparty: 'Sample Tenant', opened_date: '2026-11-01',
      next_action: '', next_action_date: '2026-12-01', entity_code: 'RIVERGATE_A', property_id: '', notes: '' };
    eq(L.matterPatch(M1, form).patch, { status: 'closed', next_action: null }, 'an edit sends only what changed; an emptied field is cleared');
    eq(L.matterPatch(Object.assign({}, M1, { next_action_date: '2026-12-01T00:00:00' }), Object.assign({}, form, { status: 'open', next_action: 'reply to letter' })).patch, {},
      'an unchanged form sends nothing (the company is not re-sent)');
    eq(L.matterPatch(M1, Object.assign({}, form, { status: '' })).patch.status, undefined, 'status is never cleared');
  }
  {
    const m = L.mergeSigned([{ ok: false, status: 503, data: null }, { ok: false, status: 0, data: null }]);
    eq([m.ok, m.status, m.docs.length], [false, 503, 0], 'nothing answered: not ok, first failure\'s status');
  }
  eq(L.linkLabel({ target_type: 'property', target_id: 'p1' }, { properties: { p1: { address: '1 Sample Way' } } }),
    { text: 'Property: 1 Sample Way', tile: 'property-file' }, 'a property link names the address and opens Property File');
  eq(L.linkLabel({ target_type: 'lease', target_id: 'l1' }).tile, 'rent-roll', 'a lease link opens Rent Roll');
  eq(L.linkLabel({ target_type: 'entity', target_id: 'RIVERGATE_A' }).text, 'Company: RIVERGATE_A', 'an entity link names the company code');
  ok(L.isSafeHttpsUrl('https://files.rivergate.test/a') && !L.isSafeHttpsUrl('javascript:alert(1)') &&
     !L.isSafeHttpsUrl('http://files.rivergate.test/a') && !L.isSafeHttpsUrl('not a url'), 'only an https link is ever opened');

  // ── 3. the Legal screen ───────────────────────────────────────────
  section('3. the Legal screen');
  ok(!/alert\(/.test(LEGAL_HTML), 'no alert() law snippets');
  ok(!/Sloane/.test(LEGAL_HTML) && /Ask Dean/.test(LEGAL_HTML), 'the employee is Dean');
  ok(!/PREVIEW/.test(LEGAL_HTML) && !/sample data/i.test(LEGAL_HTML), 'no preview / sample-data banner');
  ok(!/FLIngest|STUB_LEGAL_RULES|STUB_CASELAW/.test(LEGAL_HTML), 'no sample rules or sample cases are fetched');
  ok(!/415|Skiles/i.test(LEGAL_HTML), 'no hard-coded closing');
  ok(!/onclick="[^"]*\+/.test(LEGAL_HTML), 'no data is put into an inline handler');
  ok(((LEGAL_HTML + SIGN_HTML).match(/\?v=(\d+[a-z])/g) || []).every((t) => t === '?v=' + require('fs').readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8').match(/tcc-tilehome-live-(\d+[a-z])/)[1]), 'cache-bust tokens carry the wave stamp in sw.js');
  ok(!/Sloane|Avery/.test(read('layers/legal/learning/EMPLOYEE.md') + read('layers/sign/learning/EMPLOYEE.md')), 'the employee files name Dean, not Sloane or Avery');
  {
    let matters = [M1, M2, M3];
    const api = (method, p, body) => {
      if (method === 'GET' && p === '/api/legal-matters') return { ok: true, status: 200, data: matters };
      if (method === 'GET' && p === '/api/leases?status=active') return { ok: true, status: 200, count: 4, data: null };
      return null;
    };
    // flLegalLeases.activeX reads data as a list: give it one through the same fake
    const api2 = (method, p, body) => (p === '/api/leases?status=active' ? { ok: true, status: 200, data: [{}, {}, {}, {}] } : api(method, p, body));
    let next = null;
    const w = await pageWorld(LEGAL_HTML, {
      api: (m, p, b) => (next && next(m, p, b)) || api2(m, p, b),
      properties: [{ id: M2.property_id, address: '1 Sample Way' }],
      entities: [{ code: 'RIVERGATE_A', name: 'Rivergate A LLC' }],
    });
    eq(w.$('lg-live').style.display, '', 'signed in: the live part shows');
    const kp = txt(w.$('lg-kpis'));
    ok(/OPEN 1 matter · 1 pending/.test(kp), 'the KPI row counts open and pending from data: ' + kp);
    ok(/LEASES 4 active/.test(kp), 'active leases come from /api/leases?status=active: ' + kp);
    ok(/NEXT ACTION 2026-12-01 Deposit dispute/.test(kp), 'the next action is the earliest open one');
    ok(/CONTRACTS 1/.test(kp), 'open contracts are counted');
    const rows = w.doc.querySelectorAll('#lg-rows tr');
    eq(rows.length, 3, 'one row per matter');
    const rowsHtml = w.$('lg-rows').innerHTML;
    ok(rowsHtml.indexOf('<img') < 0 && /&lt;img src=x onerror=/.test(rowsHtml), 'a hostile title is escaped, never markup');
    ok(/1 Sample Way/.test(txt(w.$('lg-rows'))), 'a linked property shows its address');
    ok(/Purchase contract/.test(txt(w.$('lg-closing'))) && !/Deposit dispute/.test(txt(w.$('lg-closing'))), 'contracts & closings lists open contracts only');
    ok(/not connected/.test(txt(w.doc.querySelector('[data-view-section="law-lookup"]'))), 'law look-up says not connected');
    ok(/not connected/.test(txt(w.doc.querySelector('[data-view-section="caselaw"]'))), 'case law says not connected');
    eq(w.drops.map(d => [d.folder, d.source_tile]), [['legal-review', 'legal']], 'the review drop still files into Legal Review');

    // filter
    click(w.doc.querySelector('[data-filter="closed"]'));
    eq(w.doc.querySelectorAll('#lg-rows tr').length, 1, 'the status filter narrows the list');
    click(w.doc.querySelector('[data-filter="all"]'));

    // edit: only the changed field goes out
    click(w.doc.querySelector('[data-edit="' + M1.id + '"]'));
    eq(w.$('lg-title').value, 'Deposit dispute', 'Edit fills the form');
    eq(w.$('lg-form-title').textContent, 'EDIT MATTER', 'and says it is editing');
    w.$('lg-status').value = 'closed';
    next = (m, p) => (m === 'PATCH' ? { ok: false, status: 403, data: { detail: "only the matter's creator, the owner, or someone with edit access to its company can edit it" } } : null);
    click(w.$('lg-save'));
    await settle();
    const patch = w.calls.filter(c => c.method === 'PATCH');
    eq(patch.map(c => [c.path, c.body]), [['/api/legal-matters/' + M1.id, { status: 'closed' }]], 'the edit sends only the changed status');
    ok(/Not allowed: only the matter's creator/.test(txt(w.$('lg-msg'))) && /Nothing was changed/.test(txt(w.$('lg-msg'))), 'a 403 is shown in plain words: ' + txt(w.$('lg-msg')));
    ok(/Open/.test(txt(w.doc.querySelector('[data-view-row="' + M1.id + '"]'))), 'and the row on screen is unchanged');
    next = (m, p, b) => (m === 'PATCH' ? { ok: true, status: 200, data: Object.assign({}, M1, b) } : null);
    click(w.$('lg-save'));
    await settle();
    ok(/Saved/.test(txt(w.$('lg-msg'))), 'a successful save says so');
    ok(/Closed/.test(txt(w.doc.querySelector('[data-view-row="' + M1.id + '"]'))), 'and the row shows the saved status');
    eq(w.$('lg-form-title').textContent, 'ADD A MATTER', 'the form goes back to adding');

    // create
    w.$('lg-title').value = 'Notice to vacate — Unit 4';
    w.$('lg-kind').value = 'eviction';
    w.$('lg-next-date').value = '2027-01-10';
    next = (m, p, b) => (m === 'POST' ? { ok: true, status: 201, data: Object.assign({ id: 'new-1', status: 'open' }, b) } : null);
    click(w.$('lg-save'));
    await settle();
    const post = w.calls.filter(c => c.method === 'POST');
    eq(post.map(c => c.body), [{ title: 'Notice to vacate — Unit 4', kind: 'eviction', status: 'open', next_action_date: '2027-01-10' }], 'create sends the filled fields only');
    ok(w.doc.querySelector('[data-view-row="new-1"]'), 'the new matter appears');
    w.$('lg-title').value = '';
    click(w.$('lg-save'));
    await settle();
    eq(w.calls.filter(c => c.method === 'POST').length, 1, 'an empty title sends nothing');
    ok(/title is required/.test(txt(w.$('lg-msg'))), 'and says why');

    // delete asks first; a refusal keeps the row
    next = (m) => (m === 'DELETE' ? { ok: false, status: 404, data: { detail: 'legal matter not found' } } : null);
    click(w.doc.querySelector('[data-del="' + M2.id + '"]'));
    await settle();
    eq(w.confirms.length, 1, 'delete asks first');
    ok(/Not found/.test(txt(w.$('lg-row-msg'))) && w.doc.querySelector('[data-view-row="' + M2.id + '"]'), 'a refused delete keeps the row and says why');
    next = (m) => (m === 'DELETE' ? { ok: true, status: 204, data: {} } : null);
    click(w.doc.querySelector('[data-del="' + M2.id + '"]'));
    await settle();
    ok(!w.doc.querySelector('[data-view-row="' + M2.id + '"]'), 'a delete removes the row');
    eq(w.calls.filter(c => c.method === 'DELETE').map(c => c.path), ['/api/legal-matters/' + M2.id, '/api/legal-matters/' + M2.id], 'delete calls the matter by id');
  }
  {
    const w = await pageWorld(LEGAL_HTML, { confirm: false, api: (m, p) => (p === '/api/legal-matters' ? { ok: true, status: 200, data: [M1] } : null) });
    click(w.doc.querySelector('[data-del="' + M1.id + '"]'));
    await settle();
    eq(w.calls.filter(c => c.method === 'DELETE').length, 0, 'declining the question deletes nothing');
    ok(/LEASES — could not be read/.test(txt(w.$('lg-kpis'))), 'an unread lease count shows "—", never a number');
  }
  {
    const w = await pageWorld(LEGAL_HTML, { api: (m, p) => (p === '/api/legal-matters' ? { ok: false, status: 500, data: null } : null) });
    ok(/server answered with an error \(500\)/.test(txt(w.$('lg-load-msg'))), 'a failed load says what happened');
    eq(w.$('lg-form-card').style.display, 'none', 'and the add form is held hidden over a list that did not load');
    ok(/could not be read/.test(txt(w.$('lg-rows'))), 'the list says it could not be read (not "no matters")');
  }
  {
    // C-1: a list that did not load must not turn into zeros in the KPI row or "none" in the closings card
    const w = await pageWorld(LEGAL_HTML, { api: (m, p) => (p === '/api/legal-matters' ? { ok: false, status: 503, data: null }
      : p === '/api/leases?status=active' ? { ok: true, status: 200, data: [] } : null) });
    const kp = txt(w.$('lg-kpis'));
    ok(!/OPEN 0/.test(kp) && /OPEN — could not be read/.test(kp), 'failed load: OPEN is a dash, not 0: ' + kp);
    ok(!/nothing scheduled/.test(kp) && /NEXT ACTION — could not be read/.test(kp), 'failed load: NEXT ACTION is not "nothing scheduled": ' + kp);
    ok(!/CONTRACTS 0/.test(kp) && /CONTRACTS — could not be read/.test(kp), 'failed load: CONTRACTS is a dash, not 0: ' + kp);
    ok(/LEASES 0 active/.test(kp), 'the lease count that did load still shows: ' + kp);
    const cl = txt(w.$('lg-closing'));
    ok(!/No open contracts/.test(cl) && /could not be read/.test(cl), 'failed load: the closings card says it could not be read: ' + cl);
  }
  {
    const w = await pageWorld(LEGAL_HTML, { signedOut: true });
    eq(w.calls.length, 0, 'signed out: nothing is called');
    ok(/SIGN IN REQUIRED/.test(txt(w.$('lg-auth'))) && w.$('lg-live').style.display === 'none', 'signed out: the sign-in note shows');
  }
  {
    const w = await pageWorld(LEGAL_HTML, { api: (m, p) => (p === '/api/legal-matters' ? { ok: true, status: 200, data: [] } : null) });
    ok(/No legal matters yet/.test(txt(w.$('lg-rows'))), 'no matters: an honest empty list');
    ok(/OPEN 0/.test(txt(w.$('lg-kpis'))) && /nothing scheduled/.test(txt(w.$('lg-kpis'))), 'and zero counts from data');
  }

  // ── 4. the Sign screen ────────────────────────────────────────────
  section('4. the Sign screen');
  ok(/No signed documents yet/.test(SIGN_HTML), 'the empty state is kept');
  ok(!/Avery|PREVIEW/.test(SIGN_HTML) && /Ask Dean/.test(SIGN_HTML), 'the employee is Dean; no preview banner');
  ok(!/awaiting|out for signature|envelope status:|sent ·|viewed ·|of \d signed/i.test(SIGN_HTML), 'no envelope status anywhere');
  ok(!/createEnvelope|sendEnvelope|\/envelopes|'POST'|"POST"/.test(SIGN_HTML + LEGAL_SRC.replace(/callX\('POST', '\/api\/legal-matters'/, '')), 'nothing sends for signature');
  ok(/<a class="sg-link" id="sg-docusign" href="https:\/\/app\.docusign\.com\/" target="_blank" rel="noopener noreferrer">Open DocuSign/.test(SIGN_HTML), 'an Open DocuSign link, new tab, no opener');
  {
    const docs = {
      signed_documents: [{ id: 'd1', name: 'Lease — Unit 2 (signed).pdf', kind: 'signed_documents', uploaded_at: '2026-11-02T10:00:00Z' }],
      signed_lease: [{ id: 'd2', name: '<b>x</b>.pdf', kind: 'signed_lease', uploaded_at: '2026-11-25T10:00:00Z' },
                     { id: 'd1', name: 'Lease — Unit 2 (signed).pdf', kind: 'signed_documents', uploaded_at: '2026-11-02T10:00:00Z' }],
    };
    const api = (m, p) => {
      const k = /^\/api\/documents\?kind=(\w+)$/.exec(p);
      if (k) return { ok: true, status: 200, data: docs[k[1]] || [] };
      if (p === '/api/documents/d1/links') return { ok: true, status: 200, data: [{ id: 'l1', target_type: 'property', target_id: 'p1' }] };
      if (p === '/api/documents/d2/links') return { ok: false, status: 500, data: null };
      if (p === '/api/documents/d1/download') return { ok: true, status: 200, data: { url: 'https://files.rivergate.test/d1' } };
      if (p === '/api/documents/d2/download') return { ok: true, status: 200, data: { url: 'javascript:alert(1)' } };
      return null;
    };
    const w = await pageWorld(SIGN_HTML, { api, properties: [{ id: 'p1', address: '1 Sample Way' }] });
    const rows = w.doc.querySelectorAll('#sign-list tbody tr');
    eq(rows.length, 2, 'each signed document once');
    eq(rows[0].getAttribute('data-view-row'), 'd2', 'newest first');
    ok(w.$('sign-list').innerHTML.indexOf('<b>x</b>') < 0, 'a file name is escaped');
    ok(/Signed lease/.test(txt(rows[0])) && /Signed document/.test(txt(rows[1])), 'each row names its signed kind');
    ok(/Property: 1 Sample Way/.test(txt(rows[1])), 'links name the property');
    ok(/links could not be read/.test(txt(rows[0])), 'a failed link read says so');
    eq(w.$('sign-empty').style.display, 'none', 'the empty note hides when documents exist');
    click(w.doc.querySelector('[data-open="property-file"]'));
    eq(w.posted.filter(m => m && m.type === 'tcc:open-layer').map(m => m.layer), ['property-file'], 'a link opens its tile');
    click(w.doc.querySelector('[data-doc="d1"]'));
    await settle();
    eq(w.opened, [['https://files.rivergate.test/d1', '_blank', 'noopener']], 'Open goes to the short-lived https link');
    click(w.doc.querySelector('[data-doc="d2"]'));
    await settle();
    eq(w.opened.length, 1, 'a non-https link is never opened');
    ok(/did not return a usable link/.test(txt(w.$('sign-msg'))), 'and the screen says so');
    eq(w.drops.map(d => [d.folder, d.source_tile]), [['Signed documents', 'sign']], 'the drop files into "Signed documents" from Sign');
    ok(w.calls.every(c => c.method === 'GET'), 'the Sign screen only reads');
  }
  {
    const w = await pageWorld(SIGN_HTML, { api: (m, p) => (/kind=/.test(p) ? { ok: true, status: 200, data: [] } : null) });
    eq(w.$('sign-empty').style.display, '', 'no signed documents: the empty note shows');
  }
  {
    const w = await pageWorld(SIGN_HTML, { api: (m, p) => (/kind=/.test(p) ? { ok: false, status: 0, data: null } : null) });
    ok(/No answer came back/.test(txt(w.$('sign-msg'))), 'an unread list says so');
    eq(w.$('sign-empty').style.display, 'none', 'and is not shown as empty');
  }
  {
    const w = await pageWorld(SIGN_HTML, { signedOut: true });
    eq(w.calls.length, 0, 'signed out: nothing is called');
    ok(/SIGN IN REQUIRED/.test(txt(w.$('sg-auth'))), 'signed out: the sign-in note shows');
    eq(w.$('sign-empty').style.display, 'none', 'signed out: no "No signed documents yet" claim');
  }
  // C-3: while the list is loading, the empty claim is not shown (it starts hidden)
  ok(/<div id="sign-empty" style="display:none;/.test(SIGN_HTML), 'the empty note starts hidden until a list has loaded');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(function (e) { console.log('  FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
