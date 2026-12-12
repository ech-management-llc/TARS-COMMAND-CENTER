'use strict';
/* W4-INT step 4.1 — the board side of wave 4's first twelve jobs.
   Plain node, no dependencies. Run:  node tests/w4_int_board.test.js   (exit code 1 on failure)

   1. The approval inbox maps every step 4.1 proposal tool to a real tile (shared/fl-approvals.js TOOL_TILE), and a
      tool or record kind named like an inherited property maps to nothing.
   2. A card's title is the committer's own card title when there is no summary; it is drawn as text.
   3. The edit form shows the company as fixed for the tools whose server never takes a company change.
   4. W4-04a C-2: after an approval in the Employees drill-in, the board reads the account's board_setup again, so an
      approved TARS area toggle is not undone by the next setup click on the board. A foreign origin's message is not
      heard. The probe at the end shows the test can fail: without the re-read, the click writes the old areas back.
   5. config/layers.json: the Employees tile names the people records (W4-12).
   Fix round: 1 also pins People records (kind 'employee') to the Employees tile (RC-3/RB-3); 3b pins the fields each
   server never takes at approval as fixed, and no Edit for tools that take none (RS-5/RC-1/RC-2/RB-2); 4 also pins
   that the approve answer's board_setup is adopted at once, so a click inside the re-read window keeps it (RC-5/RB-4).
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const AP_SRC = read('shared/fl-approvals.js');
const STATE_SRC = read('shared/fl-state.js');
const APP_SRC = read('app.js');
const LAYERS = JSON.parse(read('config/layers.json'));
const LAYER_IDS = new Set(LAYERS.layers.map((l) => l.id));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 20); i++) await tick(); }

// The step 4.1 proposal tools, as agent/write_tools_*.py and src/services/committers/*.py name them (W4-01b Reed,
// W4-02a Margo, W4-03 Jordan, W4-04a TARS, W4-04b Dean, W4-05a Quinn, W4-05b Iris).
const STEP41_TOOLS = {
  propose_property_change: 'property-file', propose_lease_change: 'rent-roll', propose_ledger_entry: 'rent-roll',
  propose_late_fee: 'rent-roll',
  propose_payable: 'vendors-payables', propose_payable_status: 'vendors-payables', propose_reserve: 'reserves-capex',
  propose_insurance_policy: 'insurance',
  propose_work_order: 'maintenance', propose_work_order_update: 'maintenance', propose_compliance_item: 'compliance',
  propose_reno_project: 'build-renovate', propose_receipt_payable: 'maintenance',
  propose_deadline: 'calendar', propose_deadline_update: 'calendar', propose_punch_task: 'punch-list',
  propose_punch_task_update: 'punch-list', propose_recurring: 'recurring', propose_recurring_update: 'recurring',
  propose_goal: 'goals-growth', propose_goal_update: 'goals-growth', propose_area_toggle: 'system',
  propose_legal_matter: 'legal', propose_legal_matter_update: 'legal', propose_applicant_status: 'tenant-screening',
  propose_entity_update: 'entities',
  propose_admin_record_update: 'document-navigator', propose_admin_record_delete: 'document-navigator',
  propose_document_update: 'document-navigator', propose_plan_section: 'business-plan', propose_layer_request: 'add-layer',
  propose_listing: 'website-it', propose_listing_update: 'website-it',
};

/* The inbox page (the Employees drill-in): the mini DOM, a fake flApi.callX, and a parent that records postMessage. */
function makeInbox(respond) {
  const doc = createDocument('<div id="host"></div>');
  const calls = [], posts = [];
  const win = {
    document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, Object, Array, String, Number,
    Date, JSON, Math, RegExp, isNaN, isFinite, encodeURIComponent, decodeURIComponent, Error,
    location: { origin: 'https://board.example.test', hostname: 'board.example.test', href: 'https://board.example.test/layers/employees/artifact/index.html', search: '', hash: '' },
    confirm: () => true,
    addEventListener() {},
  };
  win.window = win; win.self = win; win.top = win;
  win.parent = { postMessage(msg, origin) { posts.push({ msg, origin }); } };
  win.flApi = {
    authed: () => true,
    callX: (m, p, b) => { calls.push({ m, p, b }); return Promise.resolve((respond && respond(m, p, b)) || { ok: false, status: 0, data: null }); },
  };
  vm.createContext(win);
  vm.runInContext(AP_SRC, win, { filename: 'fl-approvals.js' });
  return { win, doc, calls, posts, AP: win.flApprovals };
}
function text(el) { return el.textContent.replace(/\s+/g, ' '); }
const EMPS = [{ id: 'e-tars', key: 'tars', hired: true }, { id: 'e-jordan', key: 'jordan', hired: true },
  { id: 'e-quinn', key: 'quinn', hired: true }];
function row(over) {
  return Object.assign({ id: 'r1', ai_employee_id: 'e-jordan', tool: 'propose_work_order', status: 'pending', args: {},
    confidence: { overall: 0.8 }, created_at: '2026-12-01T10:00:00Z' }, over || {});
}

/* The board shell (app.js + fl-state.js) in a fake window with a fake /api/tile-state, as tests/w1_12_board_shell
   builds it. */
function b64url(s) { return Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function jwt(sub, email) {
  return b64url('{"alg":"ES256","typ":"JWT"}') + '.' + b64url(JSON.stringify({ sub: sub, email: email, role: 'authenticated' })) + '.sig';
}
class FakeStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { const k = Array.from(this.m.keys())[i]; return k === undefined ? null : k; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
}
class FakeEl {
  constructor(id) {
    this.id = id || ''; this.children = []; this.style = {}; this.attrs = {}; this.innerHTML = ''; this.textContent = '';
    this.parentNode = null; this.listeners = {};
    const cls = new Set();
    this.classList = { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c) => (cls.has(c) ? cls.delete(c) : cls.add(c)) };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c) { c.parentNode = this; this.children.unshift(c); return c; }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.parentNode = null; }
}
function makeBoard(sub) {
  const localStorage = new FakeStorage();
  const listeners = {};
  const server = { rows: {}, gets: 0 };
  const els = {};
  const body = new FakeEl('body');
  const document = {
    readyState: 'loading', body, activeElement: null, listeners: {},
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
    getElementById(id) { return els[id] || null; },
    createElement() { return new FakeEl(''); },
    querySelectorAll() { return []; },
    contains() { return true; },
  };
  ['refresh-btn', 'tars-btn', 'ov', 'gov', 'panel'].forEach((id) => { els[id] = new FakeEl(id); });
  const win = {
    localStorage, document, navigator: { onLine: true }, URL, console,
    location: { origin: 'https://board.example.test', href: 'https://board.example.test/', hostname: 'board.example.test', pathname: '/', search: '', reload() {} },
    history: { replaceState() {} },
    setTimeout, clearTimeout, atob: globalThis.atob,
    confirm: () => true, scrollTo() {},
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    dispatchEvent(ev) { (listeners[ev.type] || []).forEach((fn) => fn(ev)); return true; },
    CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
  };
  win.window = win;
  localStorage.setItem('fl_auth_token', jwt(sub, sub + '@example.test'));
  localStorage.setItem('fl_auth_email', sub + '@example.test');
  const token = () => localStorage.getItem('fl_auth_token');
  win.flAuth = { token, email: () => localStorage.getItem('fl_auth_email'), markEnded() {}, ended: () => null, needsRefresh: () => false, configured: () => true };
  win.flApi = { token, authed: () => !!token(), authExpired: () => false, callX: async () => ({ ok: false, status: 0, data: null }) };
  win.flTileState = {
    get: async (key) => {
      server.gets++;
      const row = (server.rows[sub] || {})[key];
      return row === undefined ? { ok: false, status: 404 } : { ok: true, status: 200, data: { state: JSON.parse(JSON.stringify(row)) } };
    },
    put: async (key, state) => {
      const snap = JSON.parse(JSON.stringify(state));
      (server.rows[sub] = server.rows[sub] || {})[key] = snap;
      return { ok: true, status: 200, data: { state: snap } };
    },
  };
  win.flQuinn = { employees: async () => ({ ok: false, status: 404, data: null }), hire: async () => ({ ok: true, status: 200, data: {} }) };
  const ctx = vm.createContext(win);
  vm.runInContext(STATE_SRC, ctx, { filename: 'fl-state.js' });
  vm.runInContext(APP_SRC, ctx, { filename: 'app.js' });
  const run = (code) => vm.runInContext(code, ctx);
  const message = (origin, data) => (listeners.message || []).forEach((fn) => fn({ origin, data }));
  return { win, run, server, localStorage, message };
}

async function main() {
  section('1. every step 4.1 proposal tool opens a real tile');
  {
    const AP = makeInbox().AP;
    Object.keys(STEP41_TOOLS).forEach((tool) => {
      const it = AP.normalize([row({ tool })], [], EMPS)[0];
      eq(it && it.tile, STEP41_TOOLS[tool], tool + ' -> its tile');
      ok(LAYER_IDS.has(it && it.tile), tool + ': ' + (it && it.tile) + ' is a layer in config/layers.json');
    });
    eq(Object.keys(STEP41_TOOLS).length, 33, 'the 33 step 4.1 tools are all listed here');
    eq(AP.normalize([row({ tool: 'propose_something_unbuilt' })], [], EMPS)[0].tile, null, 'an unknown tool has no tile (no made-up link)');
    eq(AP.normalize([row({ tool: 'constructor' })], [], EMPS)[0].tile, null, 'a tool named like an inherited property has no tile');
    eq(AP.normalize([row({ tool: 'propose_admin_record_update', proposed_diff: { target: { kind: 'vendor', record_id: 'x' } } })], [], EMPS)[0].tile,
      'vendors-professionals', 'an admin record update opens the tile of the record\'s own kind');
    eq(AP.normalize([row({ tool: 'propose_admin_record_delete', proposed_diff: { target: { kind: '__proto__' } } })], [], EMPS)[0].tile,
      'document-navigator', 'a kind named like an inherited property falls back to Document Navigator');
    // RC-3 / RB-3: a People record (W4-12, kind 'employee') lives on the Employees tile, not Document Navigator.
    ['propose_admin_record_update', 'propose_admin_record_delete'].forEach((tool) => {
      eq(AP.normalize([row({ tool, proposed_diff: { target: { kind: 'employee', record_id: 'x' } } })], [], EMPS)[0].tile,
        'employees', tool + ' on a People record opens the Employees tile');
    });
    eq(AP.normalize([row({ tool: 'propose_admin_record', args: { kind: 'employee' } })], [], EMPS)[0].tile,
      'employees', 'a new People record opens the Employees tile too');
    ok(LAYER_IDS.has('employees'), 'employees is a layer in config/layers.json');
    eq(AP.normalize([row({ tool: 'propose_admin_record', args: { kind: 'toString' } })], [], EMPS)[0].tile,
      'document-navigator', 'the same holds for a new admin record');
    eq(AP.normalize([row({ tool: 'propose_work_order', tile: 'rent-roll' })], [], EMPS)[0].tile, 'rent-roll', 'a tile the server names still wins');
  }

  section('2. titles');
  {
    const AP = makeInbox().AP;
    eq(AP.normalize([row({ card: { title: 'New work order', fields: [] } })], [], EMPS)[0].title, 'New work order', 'the committer\'s card title');
    eq(AP.normalize([row({ summary: 'Fix the gate', card: { title: 'New work order' } })], [], EMPS)[0].title, 'Fix the gate', 'a summary still comes first');
    eq(AP.normalize([row({ card: { title: '   ' } })], [], EMPS)[0].title, 'Proposed change: Work order', 'a blank card title falls back');
    eq(AP.normalize([row({ card: { title: 7 } })], [], EMPS)[0].title, 'Proposed change: Work order', 'a non-text card title falls back');
    const t = makeInbox((m, p) => {
      if (m === 'GET' && p === '/api/ai/employees') return { ok: true, status: 200, data: EMPS };
      if (m === 'GET' && p === '/api/ai/pending') return { ok: true, status: 200, data: [row({ card: { title: 'New bill: <img src=x onerror=alert(1)>', fields: [] } })] };
      if (m === 'GET') return { ok: true, status: 200, data: [] };
      return null;
    });
    const host = t.doc.getElementById('host');
    t.AP.mount(host, {});
    await settle();
    ok(host.querySelector('img') === null, 'a card title carrying markup creates no element');
    ok(text(host).indexOf('New bill: <img src=x onerror=alert(1)>') >= 0, 'it is drawn as text');
  }

  section('3. the company is fixed on the edit form where the server never takes a change to it');
  {
    async function fieldsFor(tool) {
      const t = makeInbox((m, p) => {
        if (m === 'GET' && p === '/api/ai/employees') return { ok: true, status: 200, data: EMPS };
        if (m === 'GET' && p === '/api/ai/pending') {
          return { ok: true, status: 200, data: [row({ tool, args: { entity_code: 'SAMPLE', notes: 'Gate sticks', property_id: 'p-1' } })] };
        }
        if (m === 'GET') return { ok: true, status: 200, data: [] };
        return null;
      });
      const host = t.doc.getElementById('host');
      t.AP.mount(host, {});
      await settle();
      return { host, fields: Array.from(host.querySelectorAll('[data-apfield]')).map((x) => x.getAttribute('data-apfield')).sort() };
    }
    for (const tool of ['propose_work_order', 'propose_payable', 'propose_listing']) {
      const r = await fieldsFor(tool);
      eq(r.fields, ['notes'], tool + ': the company is not offered for editing');
      ok(/SAMPLE \(cannot be changed here\)/.test(text(r.host)), tool + ': it is shown as fixed');
    }
    const brief = await fieldsFor('propose_deadline');
    eq(brief.fields, ['entity_code', 'notes'], 'a tool whose server takes a company change still offers it');
  }

  section('3b. RS-5 / RC-1 / RC-2 / RB-2: fields the server never takes at approval are not offered for editing');
  {
    async function cardFor(tool, args, opts) {
      const calls = [];
      const t = makeInbox((m, p, b) => {
        if (m === 'GET' && p === '/api/ai/employees') return { ok: true, status: 200, data: EMPS };
        if (m === 'GET' && p === '/api/ai/pending') return { ok: true, status: 200, data: [row(Object.assign({ tool, args }, opts || {}))] };
        if (m === 'GET') return { ok: true, status: 200, data: [] };
        if (m === 'POST') { calls.push({ p, b }); return { ok: true, status: 200, data: { status: 'committed' } }; }
        return null;
      });
      const host = t.doc.getElementById('host');
      t.AP.mount(host, {});
      await settle();
      return { host, calls, fields: Array.from(host.querySelectorAll('[data-apfield]')).map((x) => x.getAttribute('data-apfield')).sort() };
    }
    // Reed's late fee: the server keeps only amount and reason (portfolio._FEE_EDITABLE) and would drop the rest.
    const fee = await cardFor('propose_late_fee', { lease_id: 'l-1', amount: 50, grace_days: 5, reason: 'Late rent', oldest_unpaid_due_on: '2026-11-01' });
    eq(fee.fields, ['amount', 'reason'], 'late fee: only amount and reason are offered');
    ok(/5 \(cannot be changed here\)/.test(text(fee.host)), 'late fee: the grace days are shown as fixed');
    ok(/2026-11-01 \(cannot be changed here\)/.test(text(fee.host)), 'late fee: the oldest unpaid month is shown as fixed');
    // Margo's payable status: from_status is locked by financial._merge.
    const pst = await cardFor('propose_payable_status', { payable_id: 'p-1', from_status: 'unpaid', status: 'paid', paid_date: '2026-12-01', notes: 'Paid', entity_code: 'SAMPLE' });
    eq(pst.fields, ['notes', 'paid_date', 'status'], 'payable status: from_status and the company are not offered');
    ok(/unpaid \(cannot be changed here\)/.test(text(pst.host)), 'payable status: from_status is shown as fixed');
    // Quinn's plan section: only the value may change.
    const plan = await cardFor('propose_plan_section', { plan_id: 'b-1', section: 'Goals', value: 'Grow to ten doors' });
    eq(plan.fields, ['value'], 'plan section: only the value is offered');
    ok(/Goals \(cannot be changed here\)/.test(text(plan.host)), 'plan section: the section is shown as fixed');
    // Dean's applicant status and Quinn's record delete take no edit at all: no Edit button, no form, Approve still works.
    for (const [tool, args] of [['propose_applicant_status', { applicant_id: 'a-1', status: 'approved' }],
      ['propose_admin_record_delete', { record_id: 'r-9', reason: 'Duplicate' }]]) {
      const c = await cardFor(tool, args);
      eq(c.fields, [], tool + ': nothing is offered for editing');
      ok(c.host.querySelector('[data-apact="edit"]') === null, tool + ': the card has no Edit button');
      ok(c.host.querySelector('[data-apedit]') === null, tool + ': and no edit form');
      c.host.querySelector('[data-apact="approve"]').click();
      await settle();
      eq(c.calls.length && c.calls[0].b && c.calls[0].b.edits, null, tool + ': Approve sends no edits');
    }
    // A tool this list does not name keeps today's form.
    const wo = await cardFor('propose_work_order_update', { work_order_id: 'w-1', status: 'open', notes: 'Gate' });
    eq(wo.fields, ['notes', 'status'], 'a tool not on the list keeps its edit form');
  }

  section('4. W4-04a C-2: an approved area toggle is adopted by the board, and the next click keeps it');
  {
    const SETUP0 = { v: 1, areas: { market: { active: true, hire: 'hire' } }, explored: true, setup_complete: true };
    const b = makeBoard('owner-1');
    b.server.rows['owner-1'] = { board_setup: JSON.parse(JSON.stringify(SETUP0)) };
    b.run('wireGlobalControls()');
    await b.run('loadBoardSetup()');
    eq(b.run('boardNow().areas.legal || null'), null, 'the board starts with Legal off');

    // The inbox (in the Employees drill-in) approves TARS's draft: the server turns Legal on, and the page posts
    // tcc:approvals-changed to the board's own origin.
    const inbox = makeInbox((m, p) => {
      if (m === 'GET' && p === '/api/ai/employees') return { ok: true, status: 200, data: EMPS };
      if (m === 'GET' && p === '/api/ai/pending') {
        return { ok: true, status: 200, data: inbox && inbox.decided ? [] : [row({ ai_employee_id: 'e-tars', tool: 'propose_area_toggle', args: { area: 'legal', active: true } })] };
      }
      if (m === 'GET') return { ok: true, status: 200, data: [] };
      if (m === 'POST' && /\/approve$/.test(p)) {
        b.server.rows['owner-1'].board_setup.areas.legal = { active: true, hire: null };   // area_commit, on the server
        inbox.decided = true;
        return { ok: true, status: 200, data: { board_setup: b.server.rows['owner-1'].board_setup } };
      }
      return null;
    });
    const host = inbox.doc.getElementById('host');
    inbox.AP.mount(host, {});
    await settle();
    host.querySelector('[data-apact="approve"]').click();
    await settle();
    const told = inbox.posts.filter((x) => x.msg && x.msg.type === 'tcc:approvals-changed');
    eq(told.map((x) => x.origin), ['https://board.example.test'], 'the inbox tells the board, to its own origin');

    const before = b.server.gets;
    b.message('https://evil.example', { type: 'tcc:approvals-changed', total: 0 });
    await settle();
    eq(b.server.gets, before, 'a foreign origin\'s message reads nothing');
    eq(b.run('boardNow().areas.legal || null'), null, 'and changes nothing on the board');

    told.forEach((x) => b.message(x.origin, x.msg));   // the browser delivers the drill-in's message to the board
    await settle();
    ok(b.server.gets > before, 'the board reads the account\'s board_setup again');
    eq(b.run('boardNow().areas.legal'), { active: true, hire: null }, 'the board now shows Legal on, as the server has it');
    eq(JSON.parse(b.localStorage.getItem('fl_board_setup_v1::owner-1')).areas.legal, { active: true, hire: null },
      'and this person\'s browser copy has it too');

    const r = await b.run('setBoard(x => { boardArea(x, "build").active = true; })');
    ok(r && r.ok, 'the next setup click saves');
    eq(b.server.rows['owner-1'].board_setup.areas.legal, { active: true, hire: null }, 'the approved Legal toggle survives the next click');
    eq(b.server.rows['owner-1'].board_setup.areas.build, { active: true, hire: null }, 'and the click itself landed');

    // RC-5 / RB-4: a setup click that lands BEFORE the board's re-read answers still keeps the approval, because the
    // inbox carries the approve answer's board_setup in its message and the shell adopts it at once.
    eq(told[0].msg.board_setup && told[0].msg.board_setup.areas.legal, { active: true, hire: null },
      'the inbox message carries the approved board_setup');
    {
      const c = makeBoard('owner-3');
      c.server.rows['owner-3'] = { board_setup: JSON.parse(JSON.stringify(SETUP0)) };
      c.run('wireGlobalControls()');
      await c.run('loadBoardSetup()');
      const approved = JSON.parse(JSON.stringify(SETUP0));
      approved.areas.legal = { active: true, hire: null };
      c.server.rows['owner-3'].board_setup = JSON.parse(JSON.stringify(approved));   // area_commit, on the server
      c.message('https://board.example.test', { type: 'tcc:approvals-changed', total: 0, board_setup: approved });
      const click = c.run('setBoard(x => { boardArea(x, "build").active = true; })');   // before the re-read answers
      await click; await settle();
      eq(c.server.rows['owner-3'].board_setup.areas.legal, { active: true, hire: null }, 'a click inside the re-read window keeps the approved Legal toggle');
      eq(c.server.rows['owner-3'].board_setup.areas.build, { active: true, hire: null }, 'and the click itself landed');
      eq(JSON.parse(c.localStorage.getItem('fl_board_setup_v1::owner-3')).areas.legal, { active: true, hire: null },
        'and the browser copy has the approved toggle');

      // A message without a board_setup (any other approval) changes nothing at once; a junk one is not adopted.
      const d = makeBoard('owner-4');
      d.server.rows['owner-4'] = { board_setup: JSON.parse(JSON.stringify(SETUP0)) };
      d.run('wireGlobalControls()');
      await d.run('loadBoardSetup()');
      d.message('https://board.example.test', { type: 'tcc:approvals-changed', total: 0, board_setup: 'junk' });
      eq(d.run('boardNow().areas.legal || null'), null, 'a non-object board_setup is not adopted');
      await settle();
      d.message('https://evil.example', { type: 'tcc:approvals-changed', total: 0, board_setup: approved });
      eq(d.run('boardNow().areas.legal || null'), null, 'a foreign origin\'s board_setup is not adopted');
      await settle();
    }

    // Probe: the same story with no re-read is the bug this closes — the click writes the stale areas back.
    const p = makeBoard('owner-2');
    p.server.rows['owner-2'] = { board_setup: JSON.parse(JSON.stringify(SETUP0)) };
    await p.run('loadBoardSetup()');
    p.server.rows['owner-2'].board_setup.areas.legal = { active: true, hire: null };
    await p.run('setBoard(x => { boardArea(x, "build").active = true; })');
    eq(p.server.rows['owner-2'].board_setup.areas.legal || null, null, 'probe: without the re-read the approval is undone (so section 4 can fail)');
  }

  section('5. config/layers.json');
  {
    const emp = LAYERS.layers.find((l) => l.id === 'employees');
    ok(emp && /your AI staff and your people/.test(emp.desc), 'the Employees tile names the people records too');
    eq(emp && emp.drilldown, './layers/employees/artifact/index.html', 'and keeps its drill-in');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
