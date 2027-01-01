#!/usr/bin/env node
/* tests/w2_41_home_cards.test.js — W2-41: every home card shows a live figure.

   The real index.html body, config/*.json, app.js, agents.js, shared/fl-access.js and shared/fl-brief-router.js run
   in a vm window over tests/mini_dom.js (the board_shell.test.js harness). The sign-in service and the Foundation
   Layer API are fakes that answer per path. Made-up data only ("Rivergate", example.test); no network.

   What it proves:
     1. the registry: every 'fl_summary' card names a fixed /api/ route and a figure the board knows; Portfolio reads
        the account's own records (fl_api / portfolio), not a DealCheck file
     2. the figures themselves (pure): counts and sums of what the server sent, withheld money stays withheld, a
        missing table says so, an answer of the wrong shape is "couldn't read", never a number
     3. a signed-in board: each card draws its line, each route is read ONCE however many cards share it, at most
        four reads are in flight at a time
     4. honest failure: refused / database update missing / down each say so in words, with no digit on the card
     5. signed out: no card read goes out and every card says to sign in
     6. a reset (REFRESH, an access change) drops an answer that was still on its way
     7. SYSTEM: a real roll-up from GET /api/connections/status + the Capital-Rules read; no sparkline; refused
        figures are never "all green"
     8. FINANCIAL HEALTH names the rules and how fresh the inputs are; PORTFOLIO reads properties and facts
     9. the brief: live only when signed in AND the server brief answered; TD-158: a 409/403 from the email
        section is cached for the TTL

   Plain node:   node tests/w2_41_home_cards.test.js      (exit 1 on any failure) */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SCRIPTS = ['shared/fl-access.js', 'agents.js', 'shared/fl-brief-router.js', 'app.js'];
const REGISTRY = JSON.parse(read('config/layers.json'));
const TENANT = JSON.parse(read('config/tenant.json'));
const CARD_ROUTES = REGISTRY.layers.filter((l) => l.data && l.data.type === 'fl_summary' && l.data.route !== '/api/dashboard/scoped')
  .map((l) => l.data.route).concat(['/api/properties', '/api/portfolio-facts', '/api/connections/status']);
// the access check (shared/fl-access.js) also reads /api/entities and /api/team at start: leave them out of the in-flight count
const FLIGHT_ROUTES = CARD_ROUTES.filter((r) => r !== '/api/entities' && r !== '/api/team');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

function bodyHtml() {
  const html = read('index.html');
  const body = html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('</body>'));
  return body.replace(/<script[\s\S]*?<\/script>/gi, '');
}
class FakeStorage {
  constructor(init) { this.m = new Map(Object.entries(init || {})); }
  get length() { return this.m.size; }
  key(i) { const k = Array.from(this.m.keys())[i]; return k === undefined ? null : k; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
function b64url(s) { return Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function jwt(sub, email) { return b64url('{"alg":"ES256"}') + '.' + b64url(JSON.stringify({ sub, email })) + '.sig'; }
const settle = async (n) => { for (let i = 0; i < (n || 40); i++) await new Promise((r) => setImmediate(r)); };

async function makeBoard(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const init = Object.assign({}, opts.storage || {});
  if (opts.session) init.tcc_session = JSON.stringify(opts.session);
  if (opts.token) { init.fl_auth_token = jwt(opts.token.sub, opts.token.email); init.fl_auth_email = opts.token.email; }
  const localStorage = new FakeStorage(init);
  const calls = [];
  const flight = { now: 0, max: 0 };
  const api = opts.api || (() => ({ ok: false, status: 503, data: null }));
  const tenant = Object.assign({}, TENANT, opts.tenant || {});
  const target = new EventTarget();
  const win = {
    document: doc, localStorage, sessionStorage: new FakeStorage(),
    location: { hostname: 'board.example.test', origin: 'https://board.example.test', pathname: '/', search: '', hash: '',
      href: 'https://board.example.test/', reloads: 0, reload() { this.reloads++; }, replace() {} },
    history: { replaceState() {} }, navigator: {},
    console, URL, URLSearchParams, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 50)),
    clearTimeout: (t) => clearTimeout(t), setInterval: () => 0, clearInterval: () => {},
    Event, CustomEvent, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }), alert() {}, confirm: () => false,
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    fetch(url) {
      const u = String(url).replace(/^\.\//, '').split('?')[0];
      if (u === 'config/tenant.json') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(JSON.stringify(tenant))) });
      if (u === 'config/layers.json') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(JSON.stringify(REGISTRY))) });
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('404')) });
    },
  };
  win.window = win; win.self = win; win.globalThis = win;
  doc._window = target;
  const token = () => localStorage.getItem('fl_auth_token');
  win.flAuth = {
    configured: () => true, token, email: () => localStorage.getItem('fl_auth_email'),
    ended: () => null, markEnded() {}, needsRefresh: () => false, refresh: () => Promise.resolve(true),
    signIn: () => Promise.resolve({ error: 'not in tests' }), signOut() { localStorage.removeItem('fl_auth_token'); },
    requestPasswordReset: () => Promise.resolve({ ok: true }),
  };
  win.flApi = {
    authed: () => !!token(), token,
    callX(method, p) {
      calls.push(method + ' ' + p);
      const tracked = FLIGHT_ROUTES.indexOf(p) >= 0;   // the home-card reads (not the board's own boot reads)
      if (tracked) { flight.now++; flight.max = Math.max(flight.max, flight.now); }
      return Promise.resolve(api(method, p)).then((r) => { if (tracked) flight.now--; return r; });
    },
    call(method, p) { return this.callX(method, p).then((r) => (r && r.ok ? r.data : null)); },
  };
  if (opts.google) win.flGoogle = opts.google;
  const ctx = vm.createContext(win);
  for (const s of SCRIPTS) vm.runInContext(read(s), ctx, { filename: s });
  await settle(40);
  await new Promise((r) => setTimeout(r, 120));
  await settle(30);
  return { doc, win, calls, flight, home: doc.getElementById('home') };
}

/* made-up data, dated from today so the "overdue" / "within 30 days" windows are real */
function day(offset) {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const ME = 'owner.rivergate@example.test';
const OWNER = { session: { name: 'owner', role: 'owner', contact: ME, supabase: true, tenant: 'demo' },
  token: { sub: 'u-owner', email: ME }, storage: { fl_explored: 'true' } };
const CONN_OK = { tenant_id: 't-1', db: { ok: true }, agent: { checked: true, reachable: true },
  google: { available: true, connected: false }, text_tars: { available: true, entitled: false, configured: false },
  // RC-3 / ruling A-3: no env given (sandbox is test mode and any other env is refused, so neither reads as working)
  plaid: { available: true, visible: true, items: [{ id: 'i1', accounts: 2, needs_review: 0, last_synced: day(-1) }], needs_review: 0 },
  documents: { available: true, count: 7 }, team: { available: true, visible: true, total: 2, active: 2 },
  transactions: { available: true, latest_date: day(-2) },
  switches: { a_enabled: { on: false, declared: true }, b_enabled: { on: true, declared: true }, c_enabled: { on: false, declared: true } } };
const DASH = { generated_at: new Date().toISOString(),
  capital_rules: { ltv: { status: 'GREEN' }, dscr: { status: 'RED' }, liquidity: { status: 'YELLOW' }, per_door: { status: 'UNKNOWN' } },
  headline_metrics: { total_noi_ytd: 41000 },
  data_freshness: { bank_sync: { last_export: day(-3) }, portfolio_facts: { last_export: '2026-10-01' } } };
const DATA = {
  '/api/entities': [{ code: 'RIVERGATE_HOLD', name: 'Rivergate Holdings LLC (SAMPLE)' }],
  '/api/team': [{ id: 'u-owner', email: ME, active: true, status: 'active' }, { id: 'u-2', email: 'helper@example.test', active: true }],
  '/api/dashboard/scoped': DASH,
  '/api/connections/status': CONN_OK,
  '/api/punch-tasks': [{ status: 'open', priority: 'high', due_date: day(-2) }, { status: 'open', priority: 'normal' }, { status: 'done', priority: 'high' }],
  '/api/payables/summary': { amounts_visible: true, unpaid: { count: 3, total: 1250, unknown_amount: 0 }, due_soon: { count: 1 }, overdue: { count: 1 } },
  '/api/insurance': [{ renewal_date: day(20) }, { renewal_date: day(200) }],
  '/api/rent-roll': { units_total: 4, units_occupied: 3, degraded: false, rows: [{ amounts_visible: true, days_past_due: 6 }, { amounts_visible: true, days_past_due: null }] },
  '/api/watchlist': { counts: { red: 1, yellow: 0, unknown: 2, total: 3 } },
  '/api/properties': [{ units: 2 }, { units: 1 }, { units: null }],
  '/api/portfolio-facts': [{ entity_code: 'RIVERGATE_HOLD', asset_value: 250000, door_count: 3, as_of_date: '2026-10-01' }],
};
const answerFrom = (table) => (m, p) => {
  if (p.indexOf('/api/brief') === 0) return { ok: false, status: 404, data: null };
  if (Object.prototype.hasOwnProperty.call(table, p)) {
    const v = table[p];
    return v && v.__status ? { ok: false, status: v.__status, data: v.data || null } : { ok: true, status: 200, data: JSON.parse(JSON.stringify(v)) };
  }
  return { ok: true, status: 200, data: [] };   // every other card route: an empty list
};
const cardLine = (b, id) => { const el = b.doc.getElementById('card-live-' + id); return el ? el.textContent : null; };
const tileText = (b, id) => { const el = b.home.querySelector('[data-tile="' + id + '"]'); return el ? el.textContent : null; };

(async () => {
  section('1. the registry');
  {
    const cards = REGISTRY.layers.filter((l) => l.data && l.data.type === 'fl_summary');
    ok(cards.length >= 25, 'derive-zero: ' + cards.length + ' home cards carry a live figure');
    const b = await makeBoard({});
    const known = Object.keys(b.win.TCC.cardFigures);
    cards.forEach((l) => {
      ok(/^\/api\/[a-z0-9_\/-]+(\?[a-z0-9_=&-]+)?$/.test(l.data.route), l.id + ': a fixed /api/ route (' + l.data.route + ')');
      ok(known.indexOf(l.data.summary) >= 0, l.id + ': the board knows the figure "' + l.data.summary + '"');
    });
    const p = REGISTRY.layers.find((l) => l.id === 'portfolio');
    eq(p && p.data, { type: 'fl_api', source: 'portfolio' }, 'Portfolio reads the account\'s own properties and facts');
    // still plain cards, and why (reported): Deal Finder / Analyzer / Screener — tests/w2_04_market_screens.test.js counts
    // every non-static Market tile as a market-data tile; the others have no route of their own yet.
    const plain = REGISTRY.layers.filter((l) => l.data && l.data.type === 'static' && l.status_rules !== 'soon' && l.kind !== 'add').map((l) => l.id).sort();
    // W4-INT: the Inbox card reads the messages still to file (GET /api/inbox/items?status=open), tests/w4_int_final_board.test.js
    eq(plain, ['deal-analyzer', 'deal-finder', 'deal-screener', 'employees', 'investor-reporting', 'learn-coach',
      'lender-packet', 'plans-billing', 'resources', 'sell-exit', 'sensitive-documents', 'sign'],
      'the cards still without a live line are exactly the reported ones');
  }

  section('2. the figures (pure)');
  {
    const b = await makeBoard({});
    const F = b.win.TCC.cardFigures, today = day(0);
    const L = (summary, extra) => ({ id: 'x', data: Object.assign({ type: 'fl_summary', route: '/api/x', summary }, extra || {}) });
    eq(F.punch([{ status: 'open', priority: 'high', due_date: day(-1) }, { status: 'done' }], L('punch'), today), { text: '1 open · 1 high · 1 overdue', tone: 'bad' }, 'punch: open, high, overdue');
    eq(F.punch([{ status: 'done' }], L('punch'), today).text, 'Nothing open', 'punch: nothing open');
    eq(F.deadlines([{ due_date: day(5) }, { due_date: day(-3) }, { due_date: day(-3), completed_at: '2026-01-01T00:00:00Z' }, { due_date: day(90) }], L('deadlines'), today).text,
      '1 due in 30 days · 1 overdue', 'deadlines: a done one is not counted, one past 30 days is not "soon"');
    eq(F.insurance([{ renewal_date: day(-1) }, { renewal_date: day(30) }, {}], L('insurance'), today), { text: '3 policies · 1 renew within 60 days · 1 past renewal', tone: 'bad' }, 'insurance: renewals');
    eq(F.compliance([{ status: 'open', due_date: day(-1) }, { status: 'satisfied', due_date: day(-9) }], L('compliance'), today).text, '1 open · 1 overdue', 'compliance');
    eq(F.payables({ amounts_visible: false, unpaid: { count: 2, total: null }, overdue: { count: 0 } }).text, '2 unpaid bills · amounts hidden for your role', 'payables: withheld money stays withheld, never $0');
    eq(F.payables({ amounts_visible: true, unpaid: { count: 2, total: 900, unknown_amount: 1 }, overdue: { count: 0 } }).text, '2 unpaid bills · $900 known owed', 'payables: a partial total says it is partial');
    eq(F.payables({ amounts_visible: true, unpaid: { count: 0, total: 0 } }).text, 'Nothing owed', 'payables: nothing owed');
    eq(F.reserves({ amounts_visible: false, totals: { rows: 2, shortfall: null } }).text, '2 items · amounts hidden for your role', 'reserves: hidden for the role');
    eq(F.reserves({ amounts_visible: true, totals: { rows: 2, shortfall: 1500, monthly_set_aside: 125 } }).text, '2 items · $1.5K still to fund · $125/mo to set aside', 'reserves: shortfall and set-aside');
    ok(/database update/.test(F.taxes({ property_tax: { available: false, count: 0 } }).text), 'taxes: a missing table says it needs a database update');
    eq(F.taxes({ property_tax: { available: true, count: 2, total: 3100, unknown_amount: 0 } }).text, '2 property-tax bills due · $3.1K', 'taxes: bills due');
    ok(/database update/.test(F.rent_roll({ units_total: 0, degraded: true, rows: [] }).text), 'rent roll: degraded is not "no doors"');
    eq(F.rent_roll({ units_total: 2, units_occupied: 1, rows: [{ amounts_visible: false }] }).text, '1 of 2 doors occupied · rent figures hidden for your role', 'rent roll: lateness hidden for the role');
    eq(F.watchlist({ counts: { red: 0, yellow: 2, unknown: 0, total: 2 } }), { text: '2 worth a look', tone: 'warn' }, 'watchlist');
    eq(F.goals({ counts: { active: 3, on_track: 2, behind: 1 } }).text, '3 active goals · 2 on pace · 1 behind', 'goals');
    eq(F.properties([{ units: 2 }, {}]).text, '2 properties · 2 doors recorded', 'properties: doors only as recorded');
    eq(F.feedback({ new: 1, triaged: 2, closed: 5, blockers_open: 1 }).text, '3 open reports · 1 blocking', 'feedback');
    eq(F.connections(CONN_OK).text, 'Google not connected · 1 bank linked · Text-TARS not on your plan', 'connections');
    eq(F.documents(CONN_OK).text, '7 documents on file', 'documents from the server count');
    ok(/database update/.test(F.documents({ documents: { available: false, state: 'needs_update' } }).text), 'documents: needs an update');
    eq(F.switches(CONN_OK).text, '1 of 3 features switched on', 'switches');
    eq(F.count([1, 2], L('count', { noun: 'company', nouns: 'companies' })).text, '2 companies', 'count with a named noun');
    eq(F.count([], L('count', { noun: 'loan' })).text, 'No loans yet', 'count: none yet');
    // RB-2: a full page of a limited route may not be all of them
    const page = (n) => Array.from({ length: n }, (_, i) => i);
    const capped = L('count', { route: '/api/payroll/checks?status=draft&limit=200', noun: 'check to print', nouns: 'checks to print' });
    eq(F.count(page(200), capped).text, '200+ checks to print', 'count: a full page of limit=200 reads "200+"');
    eq(F.count(page(199), capped).text, '199 checks to print', 'count: a short page is the exact count');
    eq(F.count(page(150), L('count', { route: '/api/x?limit=1500&status=a', noun: 'thing' })).text, '150 things', 'count: limit=1500 is not limit=150');
    eq(F.count(page(100), L('count', { noun: 'thing' })).text, '100 things', 'count: a route without a limit is read as given');
    eq(F.deals([{ stage: 'finder' }, { stage: 'analyzer' }], L('deals', { stage: 'finder' })).text, '1 deal here', 'deals by stage');
    eq(F.dashboard({ data_freshness: { bank_sync: { last_export: null } }, headline_metrics: { total_noi_ytd: 0 } }).text, 'No bank activity yet',
      'dashboard: no bank data means no income figure (a 0 there is not measured)');
    // wrong shape -> null -> "couldn't read", never a number
    ['punch', 'payables', 'rent_roll', 'watchlist', 'reserves', 'count'].forEach((k) => ok(F[k]({ unexpected: true }, L(k), today) === null, k + ': the wrong shape is null'));
  }

  section('3. a signed-in board: each card draws its line, each route read once, four at a time');
  {
    const b = await makeBoard(Object.assign({ api: answerFrom(DATA) }, OWNER));
    eq(cardLine(b, 'punch-list'), '! 2 open · 1 high · 1 overdue', 'Punch List');
    eq(cardLine(b, 'vendors-payables'), '! 3 unpaid bills · 1 overdue · $1.3K owed', 'Vendors & Payables');
    eq(cardLine(b, 'insurance'), '2 policies · 1 renew within 60 days', 'Insurance');
    eq(cardLine(b, 'rent-roll'), '! 3 of 4 doors occupied · 1 behind on rent', 'Rent Roll');
    eq(cardLine(b, 'watchlist'), '! 1 need action · 2 can’t be measured yet', 'Watchlist (an overview card)');
    eq(cardLine(b, 'document-navigator'), '7 documents on file', 'Document Navigator');
    eq(cardLine(b, 'connections'), 'Google not connected · 1 bank linked · Text-TARS not on your plan', 'Connections');
    eq(cardLine(b, 'entities'), '1 company', 'Entities');
    eq(cardLine(b, 'loans-lenders'), 'No loans yet', 'Loans (an empty list answered)');
    eq(cardLine(b, 'financials'), 'Net operating income this year $41.0K · bank data through ' +
      new Date(day(-3) + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }), 'Financials reuses the Capital-Rules read');
    const cardIds = REGISTRY.layers.filter((l) => l.data && l.data.type === 'fl_summary').map((l) => l.id);
    const drawn = cardIds.filter((id) => b.doc.getElementById('card-live-' + id));
    eq(drawn.length, cardIds.length, 'every live card is drawn with its line');
    const stillChecking = drawn.filter((id) => cardLine(b, id) === 'Checking…');
    eq(stillChecking, [], 'no card is left saying "Checking…"');
    const count = (p) => b.calls.filter((c) => c === 'GET ' + p).length;
    eq(count('/api/connections/status'), 1, 'connections/status is read once for three cards and the System tile');
    eq(count('/api/dashboard/scoped'), 1, 'the dashboard is read once (fetchAll), the Financials card does not read it again');
    eq(count('/api/properties'), 1, 'properties read once for the Property File card and the Portfolio tile');
    ok(b.flight.max >= 2 && b.flight.max <= 4, 'card reads run side by side but at most 4 at a time (got ' + b.flight.max + ')');
    ok(b.calls.every((c) => c.indexOf('GET ') === 0), 'nothing but reads');
    const el = b.doc.getElementById('card-live-punch-list');
    eq(el.children.length, 0, 'the line is plain text (textContent), no markup from data');
  }

  section('4. honest failure: refused, not set up, down — words, no figure');
  {
    const table = Object.assign({}, DATA, {
      '/api/watchlist': { __status: 403, data: { detail: 'Financial clearance required' } },
      '/api/insurance': { __status: 503, data: { detail: 'This feature needs a database update that has not been applied yet.' } },
      '/api/punch-tasks': { __status: 500, data: { detail: 'boom' } },
      '/api/compliance': { __status: 404, data: { detail: 'Not Found' } },
      '/api/rent-roll': { odd: 'shape' },
    });
    const b = await makeBoard(Object.assign({ api: answerFrom(table) }, OWNER));
    eq(cardLine(b, 'watchlist'), 'Not shared with your account', '403 -> not shared');
    eq(cardLine(b, 'insurance'), 'Needs a database update that has not been applied yet', '503 missing table -> database update');
    eq(cardLine(b, 'punch-list'), 'Couldn’t read this just now', '500 -> couldn\'t read');
    eq(cardLine(b, 'compliance'), 'Not available on the server yet', '404 -> not on the server yet');
    eq(cardLine(b, 'rent-roll'), 'Couldn’t read this just now', 'an answer of the wrong shape -> couldn\'t read');
    ['watchlist', 'insurance', 'punch-list', 'compliance', 'rent-roll'].forEach((id) => ok(!/\d/.test(cardLine(b, id) || '0'), id + ': no digit on a failed card'));
  }

  section('5. signed out: no card read, every card asks to sign in');
  {
    const b = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' } });
    // (GET /api/dashboard/scoped is fetchAll's own Capital-Rules read, as before; the real client answers it 0 with no token)
    eq(b.calls.filter((c) => CARD_ROUTES.indexOf(c.replace(/^GET /, '')) >= 0), [], 'no card route was asked without a session');
    eq(cardLine(b, 'punch-list'), 'Sign in to see live figures', 'a card says to sign in');
    ok(/Sign in to see your properties/.test(tileText(b, 'portfolio') || ''), 'Portfolio says to sign in');
    ok(/Sign in to check/.test(tileText(b, 'system') || ''), 'System says to sign in');
  }

  section('6. a reset drops an answer that was still on its way (TD-266 DE-4)');
  {
    let release = null, n = 0;
    const api = (m, p) => {
      if (p === '/api/punch-tasks') {
        n++;
        if (n === 1) return new Promise((res) => { release = () => res({ ok: true, status: 200, data: [{ status: 'open' }, { status: 'open' }, { status: 'open' }] }); });
        return { ok: true, status: 200, data: [] };
      }
      return answerFrom(DATA)(m, p);
    };
    const b = await makeBoard(Object.assign({ api }, OWNER));
    eq(cardLine(b, 'punch-list'), 'Checking…', 'the first read is still out');
    b.win.fetchAll();                 // a later run: REFRESH or an access change
    await settle(30);
    eq(cardLine(b, 'punch-list'), 'Nothing open', 'the new read landed');
    release(); await settle(30);
    eq(cardLine(b, 'punch-list'), 'Nothing open', 'the old answer (3 open) did not land after the reset');
    eq(n, 2, 'the route was asked again after the reset');
  }

  section('7. SYSTEM: a real roll-up, no sparkline');
  {
    const b = await makeBoard(Object.assign({ api: answerFrom(DATA) }, OWNER));
    const t = b.home.querySelector('[data-tile="system"]');
    ok(!!t && /Everything checked is working/.test(t.textContent), 'all parts ok -> working: ' + JSON.stringify(t && t.textContent));
    ok(t && !t.querySelector('.spark'), 'no sparkline drawn');
    const v = b.win.TCC.systemRollup().rows.map((r) => r.id + ':' + r.state);
    eq(v, ['db:ok', 'agent:ok', 'plaid:ok', 'transactions:ok', 'google:off', 'text_tars:off', 'documents:ok', 'team:ok', 'switches:off', 'figures:ok'],
      'the rows are the System screen rows from the server check, plus the figures read');

    const sick = await makeBoard(Object.assign({ api: answerFrom(Object.assign({}, DATA, {
      '/api/connections/status': Object.assign({}, CONN_OK, { agent: { checked: true, reachable: false } }),
      '/api/dashboard/scoped': { __status: 403, data: { detail: 'no' } } })) }, OWNER));
    const st = sick.home.querySelector('[data-tile="system"]').textContent;
    ok(/1 part not working/.test(st) && /AI assistant service/.test(st), 'the assistant down is named: ' + JSON.stringify(st));
    ok(/can’t be checked/.test(st), 'refused figures are "can\'t be checked", never counted as working');

    const off = await makeBoard(Object.assign({ api: answerFrom(Object.assign({}, DATA, { '/api/connections/status': { __status: 502 } })) }, OWNER));
    ok(/Server check/.test(off.home.querySelector('[data-tile="system"]').textContent), 'the server check failing is named');

    // (the committed market snapshots are not part of the System roll-up: section 10)
  }

  section('8. FINANCIAL HEALTH names rules and freshness; PORTFOLIO reads properties and facts');
  {
    const b = await makeBoard(Object.assign({ api: answerFrom(DATA) }, OWNER));
    const cr = tileText(b, 'capital-rules') || '';
    ok(/Needs action: loan coverage/.test(cr) && /Worth a look: cash cushion/.test(cr) && /Can’t measure yet: per-door cash flow/.test(cr),
      'the rules are named in plain words: ' + JSON.stringify(cr));
    ok(/bank data through /.test(cr) && /property figures as of Oct 1, 2026/.test(cr), 'the inputs\' dates are shown');
    const pf = tileText(b, 'portfolio') || '';
    ok(/3PROPERTIES/.test(pf) && /3DOORS · some missing/.test(pf) && /\$250\.0KVALUE/.test(pf), 'properties, doors and value: ' + JSON.stringify(pf));
    ok(!/DealCheck|DEALCHECK|CF\/MO|AVG CAP/.test(pf), 'no DealCheck label, no cash flow or cap rate it cannot measure');
    const F = b.win.TCC.portfolioFigures;
    eq(F([{ units: null }], [{ door_count: 4, asset_value: null }]), { properties: 1, doors: 4, doorsPartial: false, value: null, valuePartial: false, factsAsOf: '' },
      'doors fall back to the facts only when no property has units; a missing value stays null');

    const masked = await makeBoard(Object.assign({ api: answerFrom(Object.assign({}, DATA, { '/api/portfolio-facts': { __status: 403 } })) }, OWNER));
    ok(/VALUE · not shared with you/.test(tileText(masked, 'portfolio') || ''), 'a member without clearance sees counts, and the value is "not shared"');
    const none = await makeBoard(Object.assign({ api: answerFrom(Object.assign({}, DATA, { '/api/properties': [] })) }, OWNER));
    ok(/No properties yet/.test(tileText(none, 'portfolio') || ''), 'no properties says so');
  }

  section('9. the brief: live only when signed in and answered; TD-158 caches a 409/403');
  {
    const b = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' } });
    // a router answer left over from a session that has ended must not make the brief live
    b.win.TCC.STATE.briefRouter = { live: true, attn: [{ t: 'Old item (SAMPLE)', d: 'x' }], brief: [], feeds: { rent: 'ok' }, allClear: false };
    b.win.renderHome();
    eq(b.home.querySelectorAll('section.grp[data-group="brief"] .brief-item').length, 0, 'signed out: a stale router answer draws nothing');
    ok(!!b.home.querySelector('#brief-gate-note'), 'and the honest note shows');

    let asks = 0;
    const google = { briefEmail: () => { asks++; return Promise.resolve({ ok: false, status: 409, data: null }); } };
    const g = await makeBoard(Object.assign({ api: answerFrom(DATA), google }, OWNER));
    const first = asks;
    ok(first >= 1, 'the email section asked once (' + first + ')');
    g.win.renderHome(); await settle(20);
    g.win.renderHome(); await settle(20);
    eq(asks, first, 'a 409 (Google not connected) is cached: re-renders inside the TTL do not ask again');
    let asks403 = 0;
    const g2 = await makeBoard(Object.assign({ api: answerFrom(DATA), google: { briefEmail: () => { asks403++; return Promise.resolve({ ok: false, status: 403, data: null }); } } }, OWNER));
    const f2 = asks403;
    g2.win.renderHome(); await settle(20);
    eq(asks403, f2, 'a 403 is cached the same way');
  }

  section('10. fix round 1 (C-1, C-2): the System tile agrees with the System screen');
  {
    const ov = require(path.join(ROOT, 'shared/fl-api-overview.js'));
    const TONE = { rr: 'ATTENTION', ry: 'HEADS UP', rg: 'WORKING', '': 'UNKNOWN' };
    const probe = Object.assign({}, CONN_OK, {
      plaid: Object.assign({}, CONN_OK.plaid, { env: 'sandbox' }),
      text_tars: { available: true, entitled: true, configured: false },
      google: { available: false, state: 'error' },
      transactions: { available: false, state: 'needs_update' } });
    const payloads = {
      healthy: CONN_OK,
      reviewer_probe: probe,
      plaid_hidden: Object.assign({}, CONN_OK, { plaid: { available: true, visible: false } }),
      plaid_refused: Object.assign({}, CONN_OK, { plaid: Object.assign({}, CONN_OK.plaid, { env: 'production' }) }),
      no_bank: Object.assign({}, CONN_OK, { plaid: { available: true, visible: true, env: 'production', items: [], needs_review: 0 } }),
      team_hidden: Object.assign({}, CONN_OK, { team: { available: true, visible: false } }),
      docs_failed: Object.assign({}, CONN_OK, { documents: { available: false, state: 'error' } }),
      db_down: Object.assign({}, CONN_OK, { db: { ok: false } }),
      old_tx: Object.assign({}, CONN_OK, { transactions: { available: true, latest_date: day(-30) } }),
      host_missing: Object.assign({}, CONN_OK, { host: { stripe_mode: 'live', anthropic_key_set: false, mail_key_set: true } }),
      mail_on: Object.assign({}, CONN_OK, { mail_sender: { configured: true, sending_on: true } }),
    };
    for (const name of Object.keys(payloads)) {
      const d = payloads[name];
      const b = await makeBoard(Object.assign({ api: answerFrom(Object.assign({}, DATA, { '/api/connections/status': d })) }, OWNER));
      ok(!b.win.flOverview, name + ': the board page does not load fl-api-overview.js (the tile builds its own rows)');
      const now = new Date();
      const r = b.win.TCC.systemRollup(now);
      const tile = r.rows.filter((x) => x.id !== 'figures').map((x) => x.id + ':' + x.state);
      const screen = ov.systemRows(JSON.parse(JSON.stringify(d)), now).map((x) => x.id + ':' + x.state);
      eq(tile, screen, name + ': the tile\'s rows are the System screen\'s rows');
      eq(b.win.TCC.systemVerdict(r).badge, TONE[ov.systemOverall(ov.systemRows(JSON.parse(JSON.stringify(d)), now)).tone],
        name + ': the tile\'s verdict is the System screen\'s verdict');
    }
    // RC-3: a production env is refused by the server (ruling A-3), so the bank row is never "working"
    {
      const rb = await makeBoard(Object.assign({ api: answerFrom(Object.assign({}, DATA, { '/api/connections/status': payloads.plaid_refused })) }, OWNER));
      const rr = rb.win.TCC.systemRollup(new Date()).rows.filter((x) => x.id === 'plaid')[0];
      eq(rr && rr.state, 'attention', 'a production Plaid env (refused by the server) needs attention, never ok');
    }
    // the reviewer's probe: never green
    const pb = await makeBoard(Object.assign({ api: answerFrom(Object.assign({}, DATA, { '/api/connections/status': probe })) }, OWNER));
    const pt = tileText(pb, 'system') || '';
    ok(!/Everything checked is working/.test(pt) && /Needs attention/.test(pt) && /Bank links/.test(pt) && /Text-TARS line/.test(pt),
      'Plaid test mode and Text-TARS not set up need attention on the tile: ' + JSON.stringify(pt));
    ok(/2 parts can’t be checked/.test(pt), 'Google and bank activity that answered "unavailable" are counted as can\'t check');
    // C-2: the committed market snapshots do not set the System badge (the System screen has no such row)
    const b = await makeBoard(Object.assign({ api: answerFrom(DATA) }, OWNER));
    b.win.TCC.STATE.data.reventure = { scraped_at: '2020-01-01T00:00:00Z', counties: {} };
    b.win.TCC.STATE.data.census = { scraped_at: '2020-01-01T00:00:00Z' };
    const rows = b.win.TCC.systemRollup().rows;
    ok(!rows.some((x) => x.id === 'reventure' || x.id === 'census'), 'no market-snapshot row in the System roll-up');
    eq(b.win.TCC.systemVerdict(b.win.TCC.systemRollup()).badge, 'WORKING', 'old market snapshots leave a healthy System green');
  }

  section('11. fix round 1 (C-3): a refused account keeps its card answers for the TTL');
  {
    const table = Object.assign({}, DATA, { '/api/dashboard/scoped': { __status: 403, data: { detail: 'no' } } });
    const b = await makeBoard(Object.assign({ api: answerFrom(table) }, OWNER));
    const punch = () => b.calls.filter((c) => c === 'GET /api/punch-tasks').length;
    const dash = () => b.calls.filter((c) => c === 'GET /api/dashboard/scoped').length;
    eq(punch(), 1, 'the punch card was read once at start');
    const d0 = dash();
    for (let i = 0; i < 3; i++) { b.win.recheckAccess(); await settle(30); await new Promise((r) => setTimeout(r, 60)); await settle(30); }
    eq(punch(), 1, 'three access re-checks (tab focus, tile close, Esc) did not read the punch card again inside the TTL');
    ok(dash() > d0, 'the refused figures were still asked again (the refusal may have been lifted)');
    eq(cardLine(b, 'punch-list'), '! 2 open · 1 high · 1 overdue', 'the card kept its line (no flash back to "Checking…")');
  }

  section('12. fix round 1 (C-4): the Team card counts only active people');
  {
    const b = await makeBoard({});
    const F = b.win.TCC.cardFigures;
    const team = REGISTRY.layers.find((l) => l.id === 'team-access');
    eq(team.data.summary, 'team', 'the Team card uses the team figure');
    eq(F.team([{ active: true, status: 'active' }, { active: false }, { status: 'disabled' }, { active: true }], team).text,
      '2 people · 2 removed', 'removed or disabled accounts are not counted as people');
    eq(F.team([{ active: true }], team).text, '1 person', 'one person');
    eq(F.team([{ active: false }], team).text, 'No people yet · 1 removed', 'only removed accounts');
    ok(F.team({ odd: 1 }, team) === null, 'the wrong shape is null');
    const owner = await makeBoard(Object.assign({ api: answerFrom(Object.assign({}, DATA, { '/api/team': DATA['/api/team'].concat([{ id: 'u-3', email: 'gone@example.test', active: false, status: 'disabled' }]) })) }, OWNER));
    eq(cardLine(owner, 'team-access'), '2 people · 1 removed', 'the drawn card leaves the removed account out');
  }

  section('13. fix round 1 (S-1): a company taken away drops the card answers');
  {
    let codes = ['RIVERGATE_HOLD', 'RIVERGATE_TWO'];
    const meAnswer = () => ({ ok: true, status: 200, data: { role: 'user', entity_codes: codes.slice() } });
    const b = await makeBoard(Object.assign({ api: answerFrom(DATA) }, OWNER));
    b.win.flMe = { read: () => Promise.resolve(meAnswer()) };
    const punch = () => b.calls.filter((c) => c === 'GET /api/punch-tasks').length;
    b.win.recheckAccess(); await settle(30); await new Promise((r) => setTimeout(r, 60)); await settle(30);
    const n0 = punch();
    b.win.recheckAccess(); await settle(30); await new Promise((r) => setTimeout(r, 60)); await settle(30);
    eq(punch(), n0, 'the same companies: no new card read');
    codes = ['RIVERGATE_HOLD'];   // the owner took one company away; the access kind stays 'has'
    b.win.recheckAccess(); await settle(30); await new Promise((r) => setTimeout(r, 60)); await settle(30);
    eq(punch(), n0 + 1, 'a company taken away: the card answers are read again');
  }

  section('14. W4-INT: the Inbox card counts messages still to file (status open = not filed), honestly before patch 074 and when refused');
  {
    const inboxL = REGISTRY.layers.find((l) => l.id === 'inbox');
    const route = inboxL && inboxL.data && inboxL.data.route;
    eq(inboxL && inboxL.data, { type: 'fl_summary', route: '/api/inbox/items?status=open&limit=200', summary: 'inbox' },
      'the Inbox card reads the open (not yet filed) messages (one page of the API\'s 200 cap)');
    const b0 = await makeBoard({});
    const F = b0.win.TCC.cardFigures;
    const open = (n) => Array.from({ length: n }, (_, i) => ({ id: 'i' + i, status: 'open', source: 'gmail' }));
    eq(F.inbox({ ready: true, items: open(2).concat([{ status: 'filed' }]) }, inboxL).text, '2 messages to file',
      'only open rows are counted');
    eq(F.inbox({ ready: true, items: open(1) }, inboxL).text, '1 message to file', 'one');
    eq(F.inbox({ ready: true, items: [] }, inboxL).text, 'No messages to file', 'none');
    eq(F.inbox({ ready: true, items: open(200) }, inboxL).text, '200 or more messages to file', 'a full page is not a count');
    eq(F.inbox({ ready: false, items: [] }, inboxL).text, 'Needs a database update that has not been applied yet',
      'ready:false (patch 074 not applied) is never "0"');
    ok(F.inbox([], inboxL) === null && F.inbox({ items: [] }, inboxL) === null && F.inbox({ ready: true }, inboxL) === null,
      'the wrong shape is null (-> "couldn\'t read", never a number)');
    const answer = (v) => answerFrom(Object.assign({}, DATA, { [route]: v }));
    let b = await makeBoard(Object.assign({ api: answer({ ready: true, items: open(3) }) }, OWNER));
    eq(cardLine(b, 'inbox'), '3 messages to file', 'the drawn card');
    ok(b.calls.every((c) => c.indexOf('GET ') === 0), 'nothing but reads');
    b = await makeBoard(Object.assign({ api: answer({ ready: false, items: [] }) }, OWNER));
    eq(cardLine(b, 'inbox'), 'Needs a database update that has not been applied yet', 'before patch 074 the card says so');
    b = await makeBoard(Object.assign({ api: answer({ __status: 403, data: { detail: 'Mailbox access needs the financials_sensitive tier' } }) }, OWNER));
    eq(cardLine(b, 'inbox'), 'Not shared with your account', 'no mailbox clearance: not shared, no figure');
    b = await makeBoard(Object.assign({ api: answer({ __status: 404, data: { detail: 'Not Found' } }) }, OWNER));
    eq(cardLine(b, 'inbox'), 'Not available on the server yet', 'an API without the inbox router: not on the server yet');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: harness error: ' + (e && e.stack || e)); process.exit(1); });
