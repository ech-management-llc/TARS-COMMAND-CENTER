#!/usr/bin/env node
'use strict';
/* W2-39 — the "Get set up" wizard (onboarding/index.html): every step saves to the account or says plainly that it
   does not.
   Plain node, no dependencies: the page's body is drawn into tests/mini_dom.js, and shared/fl-state.js plus the page's
   own inline script run inside one fake window (fake localStorage, fake FL clients, a fake /api/tile-state that keeps
   one row set per account, a fake AI-employee hire route, a fake Plaid Link). Nothing reaches a network.
   Run:  node tests/w2_39_onboarding.test.js   (exit code 1 on failure)

   What it proves:
     properties   step 8 posts a property through flProperties.create with exactly the typed fields (blank omitted,
                  a typed 0 kept, "$250,000" read as 250000); a number it cannot read blocks the save; the list reads
                  back what is on file, escaped
     insurance    step 8 posts a policy through flInsurance.create (covered property, details); carrier required
     connectors   step 9 draws each connection from flConnections (bank, Google, text line), never "connected" without
                  the server saying so, and the not-built ones say so
     areas        step 10 offers the registry's groups by id, starts from the account's board_setup, and launch()
                  writes board_setup (registry ids, kept fields) through FLState; a hire asks the server and only an
                  accepted hire is recorded; no price is shown anywhere; an unreadable account copy writes nothing
     launch       tcc_session carries no tenant, no role, no scope; contact is the email; the old device-only picks key
                  is removed
     loans        the "Secured by" box exists and its value is saved (ln_secured was read but never drawn)
     last-4       bk_last4 has no maxlength and takes exactly four digits: typing, paste and the input backstop refuse
                  more, a short entry blocks the save, four digits save (TD-251 / TD-216)
     plaid        the bank connection sends no entity code and says "N accounts waiting for your review"
     profile      the owner-profile list never paints a stored SSN last-4 (TD-251 amendment) */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const HTML = read('onboarding/index.html');
const STATE_SRC = read('shared/fl-state.js');
const REGISTRY = JSON.parse(read('config/layers.json'));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

function inlineScript(marker) {
  const re = /<script>([\s\S]*?)<\/script>/g; let m;
  while ((m = re.exec(HTML))) if (m[1].indexOf(marker) >= 0) return m[1];
  throw new Error('inline script with ' + marker + ' not found');
}
const PAGE_SRC = inlineScript('function launch(');
function bodyHtml() {
  const body = HTML.slice(HTML.indexOf('<body>') + 6, HTML.lastIndexOf('</body>'));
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

/* One wizard in one window. opts:
     signedIn   default true (user 'user-a', owner@rivergate.example)
     storage    extra localStorage entries
     rows       server tile-state rows: { <sub>: { <key>: state } }
     tileGet    (key) -> answer, to override the tile-state read
     tilePut    (key, state) -> answer, to override the tile-state write
     data       { personal_info, bank_account, loan, vendor, properties, insurance, entities, facts } list answers
     conn       flConnections.get() answer
     employees  GET /api/ai/employees answer
     hire       (key, hired) -> answer for the hire route
     registryFail  the registry fetch fails */
function makeWizard(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const init = Object.assign({}, opts.storage || {});
  if (opts.signedIn !== false) { init.fl_auth_token = jwt('user-a', 'owner@rivergate.example'); init.fl_auth_email = 'owner@rivergate.example'; }
  const localStorage = new FakeStorage(init);
  const target = new EventTarget();
  const posts = [];        // every write the FL clients were asked for: { what, body }
  const calls = [];        // flApi.callX / call
  const server = { rows: opts.rows || {}, puts: [], hires: [] };
  const data = Object.assign({ personal_info: [], bank_account: [], loan: [], vendor: [], properties: [], insurance: [],
    entities: [{ id: 'e1', code: 'RIVERGATE_HOLDINGS', name: 'Rivergate Holdings LLC' }], facts: [] }, opts.data || {});
  const win = {
    document: doc, localStorage, console, URL, URLSearchParams,
    location: { hostname: 'board.example.test', origin: 'https://board.example.test', pathname: '/onboarding/', search: '', hash: '', href: 'https://board.example.test/onboarding/' },
    navigator: {}, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout, clearTimeout, Event, CustomEvent, scrollTo() {}, confirm: () => true, alert() {},
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    fetch(url) {
      if (String(url).split('?')[0] === '../config/layers.json') {
        if (opts.registryFail) return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('404')) });
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(JSON.stringify(REGISTRY))) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('404')) });
    },
  };
  win.window = win; win.self = win;
  doc._window = target;
  const token = () => localStorage.getItem('fl_auth_token');
  const whoami = () => { const t = token(); if (!t) return null; try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64').toString()).sub; } catch (e) { return null; } };
  win.flAuth = { token, email: () => localStorage.getItem('fl_auth_email'), ended: () => null, markEnded() {}, configured: () => true };
  win.flApi = {
    authed: () => !!token(), token, authExpired: () => false,
    callX(method, p, body) {
      calls.push({ method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
      if (p === '/plaid/link-token') return Promise.resolve(opts.linkToken || { ok: true, status: 200, data: { link_token: 'link-sandbox-test' } });
      if (p === '/plaid/exchange') return Promise.resolve(opts.exchange || { ok: true, status: 201, data: { status: 'linked', item_id: 'i1', accounts_provisioned: 2, needs_review: 2 } });
      return Promise.resolve({ ok: false, status: 404, data: null });
    },
    call(method, p, body) { return this.callX(method, p, body).then((r) => (r && r.ok ? r.data : null)); },
  };
  const list = (k) => () => Promise.resolve(data[k] == null ? null : JSON.parse(JSON.stringify(data[k])));
  const create = (what, mk) => (body) => { posts.push({ what, body: JSON.parse(JSON.stringify(body)) }); return Promise.resolve(opts.createFail ? null : mk(body)); };
  win.flRecords = { list: (kind) => list(kind)(), create: create('admin-records', (b) => Object.assign({ id: 'r' + posts.length }, b)) };
  win.flEntities = { list: list('entities'), create: create('entities', (b) => b) };
  win.flPortfolioFacts = { list: list('facts'), upsert: create('portfolio-facts', (b) => b) };
  win.flProperties = { list: list('properties'), create: create('properties', (b) => Object.assign({ id: 'p-new' }, b)) };
  win.flInsurance = { list: list('insurance'), create: create('insurance', (b) => Object.assign({ id: 'ins-new' }, b)) };
  win.flConnections = { get: () => Promise.resolve(opts.conn || {}) };
  win.flQuinn = {
    employees: () => Promise.resolve(opts.employees || { ok: false, status: 404, data: null }),
    hire: (key, hired) => { server.hires.push({ key, hired }); return Promise.resolve(opts.hire ? opts.hire(key, hired) : { ok: true, status: 200, data: { key, hired } }); },
  };
  win.flTileState = {
    get: (key) => {
      if (opts.tileGet) return Promise.resolve(opts.tileGet(key));
      const a = whoami(); if (!a) return Promise.resolve({ ok: false, status: 401 });
      const row = (server.rows[a] || {})[key];
      return Promise.resolve(row === undefined ? { ok: false, status: 404 } : { ok: true, status: 200, data: { state: JSON.parse(JSON.stringify(row)) } });
    },
    put: (key, state) => {
      const a = whoami(), snap = JSON.parse(JSON.stringify(state));
      server.puts.push({ as: a, key, state: snap });
      if (opts.tilePut) return Promise.resolve(opts.tilePut(key, snap));
      (server.rows[a] = server.rows[a] || {})[key] = snap;
      return Promise.resolve({ ok: true, status: 200, data: { state: snap } });
    },
  };
  win.Plaid = {
    create(cfg) { return { open() { win.__plaidCfg = cfg; if (opts.plaidSuccess !== false) cfg.onSuccess('public-sandbox-test', { institution: { name: 'First Platypus Bank' } }); } }; },
  };
  const ctx = vm.createContext(win);
  vm.runInContext(STATE_SRC, ctx, { filename: 'fl-state.js' });
  vm.runInContext(PAGE_SRC, ctx, { filename: 'onboarding-inline.js' });
  doc.dispatchEvent(new Event('DOMContentLoaded'));
  const run = (code) => vm.runInContext(code, ctx);
  const $ = (id) => doc.getElementById(id);
  const type = (id, v) => { $(id).value = v; };
  return { doc, win, run, $, type, posts, calls, server, localStorage };
}

(async () => {
  /* ── 1. properties ─────────────────────────────────────────────────────── */
  section('1. Step 8 saves a property to the account');
  {
    const w = makeWizard({ data: { properties: [{ id: 'p1', address: '12 Oak <img src=x onerror=alert(1)> Ln', entity_code: 'RIVERGATE_HOLDINGS', status: 'occupied', units: 2, market_value: 180000 }] } });
    w.run('go(8)'); await settle();
    const s8 = w.$('s8');
    ok(!/next build|Needs the|deferbox/.test(s8.innerHTML), 'step 8 no longer says properties and insurance are coming later');
    ok(w.$('propOnfile').innerHTML.indexOf('&lt;img') >= 0 && w.$('propOnfile').querySelector('img') === null, 'the read-back list escapes the stored address');
    ok(w.$('in_property').innerHTML.indexOf('value="p1"') >= 0, 'the insurance step offers the properties on file as "covered property"');
    w.type('pr_address', '400 Riverside Dr'); w.type('pr_entity', 'RIVERGATE_HOLDINGS'); w.type('pr_status', 'vacant');
    w.type('pr_units', '0'); w.type('pr_value', '$250,000'); w.type('pr_beds', '3');
    w.run('saveProperty()'); await settle();
    const p = w.posts.filter((x) => x.what === 'properties');
    eq(p.length, 1, 'one POST /api/properties');
    eq(p[0] && p[0].body, { address: '400 Riverside Dr', units: 0, beds: 3, market_value: 250000, entity_code: 'RIVERGATE_HOLDINGS', status: 'vacant' },
      'exactly the typed fields: blank omitted, a typed 0 kept, "$250,000" read as 250000');
    ok(/saved to your Property File/.test(w.$('pr_msg').textContent), 'the step says where it was saved');
    eq(w.$('pr_address').value, '', 'the form clears for the next property');

    w.type('pr_address', '9 Elm St'); w.type('pr_sqft', 'about 1200');
    w.run('saveProperty()'); await settle();
    eq(w.posts.filter((x) => x.what === 'properties').length, 1, 'a number it cannot read blocks the save (no second POST)');
    ok(/plain number for Square feet/.test(w.$('pr_msg').textContent) && /Nothing was saved/.test(w.$('pr_msg').textContent), 'and says which box and that nothing was saved');
    w.type('pr_sqft', '1200.5');
    w.run('saveProperty()'); await settle();
    eq(w.posts.filter((x) => x.what === 'properties').length, 1, 'square feet must be a whole number');
    w.type('pr_address', ''); w.type('pr_sqft', '');
    w.run('saveProperty()'); await settle();
    ok(/address is required/.test(w.$('pr_msg').textContent), 'the address is required');
  }

  /* ── 2. insurance ──────────────────────────────────────────────────────── */
  section('2. Step 8 saves an insurance policy to the account');
  {
    const w = makeWizard({ data: { properties: [{ id: 'p1', address: '12 Oak Ln' }],
      insurance: [{ id: 'i0', carrier: 'Acme Mutual', policy_no: 'AM-1', property_id: 'p1', premium: 1200, renewal_date: '2027-03-01' }] } });
    w.run('go(8)'); await settle();
    ok(/Acme Mutual #AM-1/.test(w.$('insOnfile').textContent) && /covers 12 Oak Ln/.test(w.$('insOnfile').textContent), 'policies on file read back with the property they cover');
    w.run('saveInsurance()'); await settle();
    ok(/carrier is required/.test(w.$('in_msg').textContent), 'carrier is required');
    eq(w.posts.filter((x) => x.what === 'insurance').length, 0, 'and nothing was posted');
    w.type('in_carrier', 'Lone Star Mutual'); w.type('in_policy', 'LS-77'); w.type('in_coverage', 'property');
    w.type('in_property', 'p1'); w.type('in_premium', '0'); w.type('in_renewal', '2027-06-30');
    w.type('in_limits', '$1M / $2M'); w.type('in_deductible', '2,500'); w.type('in_entity', 'RIVERGATE_HOLDINGS');
    w.run('saveInsurance()'); await settle();
    const p = w.posts.filter((x) => x.what === 'insurance');
    eq(p.length, 1, 'one POST /api/insurance');
    eq(p[0] && p[0].body, { carrier: 'Lone Star Mutual', policy_no: 'LS-77', coverage_type: 'property', premium: 0, renewal_date: '2027-06-30',
      entity_code: 'RIVERGATE_HOLDINGS', property_id: 'p1', details: { limits: '$1M / $2M', deductible: 2500 } }, 'exactly the typed policy, premium 0 kept');
    ok(/renewal shows on your Calendar/.test(w.$('in_msg').textContent), 'a policy with a renewal says where it shows');
  }
  {
    const w = makeWizard({ createFail: true });
    w.run('go(8)'); await settle();
    w.type('in_carrier', 'Acme'); w.run('saveInsurance()'); await settle();
    ok(/Save failed/.test(w.$('in_msg').textContent) && !/✓/.test(w.$('in_msg').textContent), 'a refused save says so (never a fake success)');
  }

  /* ── 3. connectors ─────────────────────────────────────────────────────── */
  section('3. Step 9 reads each connection live');
  {
    const w = makeWizard();
    const rows = w.run('connectorRows')({
      bank: { ok: true, status: 200, data: [
        { id: 'i1', accounts: [{ attribution: 'needs_review' }, { attribution: 'attributed' }, { attribution: 'needs_review' }] },
        { id: 'i2', accounts: [{ attribution: 'needs_review' }] }] },
      google: { ok: true, status: 200, data: { connected: true, google_email: 'ops@rivergate.example' } },
      telephony: { ok: false, status: 403, data: { detail: 'not entitled' } },
    });
    const by = (n) => rows.find((r) => r.name === n);
    eq(by('Bank accounts').pill, 'CONNECTED', 'two live bank connections read as connected');
    ok(/2 bank connections/.test(by('Bank accounts').detail) && /3 accounts waiting for your review/.test(by('Bank accounts').detail), 'with the needs-review count in plain words');
    eq([by('Email').pill, by('Calendar').pill], ['CONNECTED', 'CONNECTED'], 'Google connected shows Email and Calendar connected (it is live, not "connector phase")');
    eq(by('Text messaging').pill, 'NOT TURNED ON', 'a 403 on the text line says it is not turned on for the account');
    ['Payments', 'Rent', 'E-signature', 'Files & folders'].forEach((n) => eq(by(n).pill, 'NOT CONNECTED', n + ' (no route) is never shown connected'));
    ok(rows.every((r) => !/Connector phase/.test(r.detail)), 'no "Connector phase" placeholder copy');

    const off = w.run('connectorRows')({ bank: { ok: true, status: 200, data: [] }, google: { ok: true, status: 200, data: { connected: false } }, telephony: { ok: false, status: 404 } });
    eq(off.filter((r) => r.pill === 'CONNECTED' || r.pill === 'SET UP').length, 0, 'nothing connected: nothing says connected');
    eq(off.find((r) => r.name === 'Text messaging').pill, 'NOT SET UP', 'a 404 text line is "not set up"');
    const down = w.run('connectorRows')({ bank: { ok: false, status: 0 }, google: { ok: false, status: 0 }, telephony: { ok: false, status: 0 } });
    eq(down.slice(0, 4).map((r) => r.pill), ['UNKNOWN', 'UNKNOWN', 'UNKNOWN', 'UNKNOWN'], 'an unreachable server is "couldn\'t check", never "not connected"');
    eq(w.run('connectorRows')({ bank: { ok: false, status: 403 } })[0].pill, 'OWNER ONLY', 'a member is told bank connections are the owner\'s');
    // W5-01b: the connection's state at the bank (GET /plaid/items status / new_accounts_available, patch 075)
    const st = (items) => w.run('connectorRows')({ bank: { ok: true, status: 200, data: items } })[0].detail;
    ok(!/sign in at the bank|ended at the bank|new accounts/.test(st([{ id: 'i1', status: 'active', accounts: [] }, { id: 'i2', accounts: [] }])), 'an active item (or one with no status: patch 075 missing) adds nothing');
    ok(/1 connection needs you to sign in at the bank again/.test(st([{ id: 'i1', status: 'login_required', accounts: [] }])), 'login_required is said plainly');
    ok(/2 connections need you to sign in at the bank again/.test(st([{ id: 'i1', status: 'login_required', accounts: [] }, { id: 'i2', status: 'pending_expiration', accounts: [] }])), 'pending_expiration counts as a sign-in too');
    ok(/1 connection was ended at the bank — connect it again as new/.test(st([{ id: 'i1', status: 'permission_revoked', accounts: [] }])), 'permission_revoked is said plainly');
    ok(/the bank has new accounts that are not linked yet/.test(st([{ id: 'i1', status: 'active', new_accounts_available: true, accounts: [] }])), 'new_accounts_available is said');
    ok(!/undefined|null/.test(st([{ id: 'i1', status: '<b>x</b>', accounts: [] }])), 'an unknown status adds nothing');
  }
  {
    const w = makeWizard({ conn: { google: { ok: true, status: 200, data: { connected: true, google_email: '<script>x</script>@e.test' } }, bank: { ok: true, status: 200, data: [] }, telephony: { ok: false, status: 404 } } });
    w.run('go(9)'); await settle();
    const html = w.$('connList').innerHTML;
    ok(html.indexOf('<script>') < 0 && html.indexOf('&lt;script&gt;') >= 0, 'the drawn list escapes server text');
    ok(/CONNECTED/.test(w.$('connList').textContent) && /NOT SET UP/.test(w.$('connList').textContent), 'step 9 draws the live answer');
  }

  /* ── 4. areas + employees → board_setup ────────────────────────────────── */
  section('4. Step 10 writes board_setup with registry ids; no price is shown');
  const GROUP_IDS = REGISTRY.groups.map((g) => g.id);
  {
    const w = makeWizard({ employees: { ok: true, status: 200, data: [{ key: 'scout', hired: false }, { key: 'margo', hired: true }, { key: 'reed', hired: false }, { key: 'jordan', hired: false }, { key: 'quinn', hired: false }] } });
    w.run('go(10)'); await settle();
    const cards = Array.from(w.$('layerCards').querySelectorAll('[data-area]'));
    eq(cards.map((c) => c.getAttribute('data-area')), GROUP_IDS, 'the areas offered are the registry\'s groups, by id, in order');
    eq(cards.filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.getAttribute('data-area')).sort(), ['build', 'financial', 'market', 'portfolio'],
      'a new account starts with the deal-flow areas (the groups holding Financials, Deal Analyzer, Build & Renovate, Lender Packet)');
    const page = w.doc.body.textContent;
    ok(!/\/mo\b|per month|estimated monthly|\$15\b|YOUR PLAN|pricing is placeholder/i.test(page), 'no price or plan total anywhere on the page');
    ok(!/FOUNDATION\s*=|EMPLOYEE\s*=|function monthly/.test(PAGE_SRC), 'the placeholder price constants are gone');
    ok(/Margo/.test(w.$('empList').textContent) && /Hired/.test(w.$('empList').textContent), 'a lead the server lists as hired shows hired');
    ok(/Scout/.test(w.$('empList').textContent), 'each picked area shows its lead');

    w.doc.querySelector('[data-area="legal"]').click(); await settle();
    w.doc.querySelector('[data-area="build"]').click(); await settle();
    w.doc.querySelector('[data-hire="scout"]').click(); await settle();
    eq(w.server.hires, [{ key: 'scout', hired: true }], 'hiring asks the server\'s hire route');
    ok(/Scout is hired/.test(w.$('empList').textContent) && /Nothing is billed/.test(w.$('empList').textContent), 'and says so, unbilled');

    w.run('go(11)'); await settle();
    ok(/Areas switched on \(4\)/.test(w.$('review').textContent), 'the review lists the areas that will be on');
    ok(/Scout/.test(w.$('review').textContent) && /Margo/.test(w.$('review').textContent), 'and the employees hired');
    await w.run('launch()'); await settle();
    const put = w.server.puts.find((p) => p.key === 'board_setup');
    ok(!!put, 'launch() PUTs the tile-state key board_setup');
    eq(put && put.state, { v: 1, areas: { market: { active: true, hire: 'hire' }, portfolio: { active: true, hire: null }, financial: { active: true, hire: null }, legal: { active: true, hire: null } }, explored: false, setup_complete: false },
      'board_setup holds the picked registry ids, and the accepted hire');
    eq(w.win.location.href, '../', 'and then the person goes to the board');
    ok(!w.localStorage.getItem('tcc_onboarding'), 'nothing is written to the old device-only picks key');
  }
  {
    // the account already holds a setup: the picks start from it, and the write keeps what the page does not own
    const rows = { 'user-a': { board_setup: { v: 1, areas: { legal: { active: true, hire: 'skip' }, admin: { active: false, hire: 'hire' }, other_area: { active: true, hire: null }, 'BAD ID': { active: true } }, explored: true, setup_complete: false } } };
    const w = makeWizard({ rows, hire: () => ({ ok: false, status: 403, data: { detail: 'only the Tenant-Owner may hire' } }) });
    w.run('go(10)'); await settle();
    eq(Array.from(w.$('layerCards').querySelectorAll('[aria-pressed="true"]')).map((c) => c.getAttribute('data-area')), ['legal'], 'the picks start from what the account holds');
    w.doc.querySelector('[data-hire="dean"]').click(); await settle();
    ok(/the server said: “only the Tenant-Owner may hire”/.test(w.$('empList').textContent), 'a refused hire shows the server\'s words');
    await w.run('launch()'); await settle();
    const put = w.server.puts.find((p) => p.key === 'board_setup');
    eq(put && put.state, { v: 1, areas: { legal: { active: true, hire: 'skip' }, admin: { active: false, hire: 'hire' }, other_area: { active: true, hire: null } }, explored: true, setup_complete: false },
      'a refused hire is not recorded; explored, the other areas\' hire flags and an area this page does not offer are kept; a malformed id is dropped');
  }
  {
    // the account copy cannot be read at launch (step 10's read worked): nothing is written over it, the person is told,
    // and stays. (A copy that cannot be read on step 10 itself draws no picks at all: section 10.)
    let reads = 0;
    const w = makeWizard({ tileGet: () => (++reads === 1 ? { ok: false, status: 404 } : { ok: false, status: 503 }) });
    w.run('go(10)'); await settle();
    await w.run('launch()'); await settle();
    eq(w.server.puts.length, 0, 'an unreadable account copy is never overwritten');
    ok(/weren’t saved/.test(w.$('launch_msg').textContent) && /503/.test(w.$('launch_msg').textContent), 'the person is told the picks were not saved, with the server\'s status');
    eq(w.win.location.href, 'https://board.example.test/onboarding/', 'and is not sent on as if they were');
    ok(w.$('launch_msg').querySelector('a[href="../"]') !== null, 'with a plain way to go to the board anyway');
  }
  {
    const w = makeWizard({ tilePut: () => ({ ok: false, status: 500 }) });
    w.run('go(10)'); await settle();
    await w.run('launch()'); await settle();
    ok(/weren’t saved/.test(w.$('launch_msg').textContent) && w.win.location.href !== '../', 'a refused write is said, not passed over');
  }
  {
    const w = makeWizard({ registryFail: true });
    w.run('go(10)'); await settle();
    ok(/couldn’t load the list of areas/.test(w.$('layerCards').textContent), 'a registry that will not load is said plainly');
    await w.run('launch()'); await settle();
    eq(w.server.puts.length, 0, 'and no board_setup is written from nothing');
    eq(w.win.location.href, '../', 'the person still reaches the board');
  }

  /* ── 5. launch(): the board's record ───────────────────────────────────── */
  section('5. launch() writes no tenant and no role');
  {
    const w = makeWizard({ storage: { tcc_onboarding: '{"tiles":["Financials"]}' } });
    w.type('ownerName', 'Pat');
    w.run('writeSession()');
    const s = JSON.parse(w.localStorage.getItem('tcc_session'));
    ok(!('tenant' in s) && !('role' in s) && !('scope' in s), 'the record carries no tenant, role or scope (the board builds them from the token and /api/me)');
    eq(s.contact, 'owner@rivergate.example', 'contact is the signed-in email');
    eq(s.name, 'Pat', 'the greeting name is the one typed');
    ok(!w.localStorage.getItem('tcc_onboarding'), 'the old device-only picks key is removed');
    const src = PAGE_SRC;
    ok(!/tenant\s*:\s*['"]/.test(src) && !/role\s*:\s*['"]/.test(src), 'no tenant or role literal anywhere in the page script');
    ok(!/'ech'/.test(HTML), 'no \'ech\' literal in the page');
  }
  {
    const w = makeWizard();
    w.win.flAuth.email = () => '';
    w.run('writeSession()');
    eq(w.localStorage.getItem('tcc_session'), null, 'with no address to name, no record is written (the board builds it from the token)');
  }

  /* ── 6. loans: ln_secured ──────────────────────────────────────────────── */
  section('6. The loan step saves "Secured by"');
  {
    const w = makeWizard();
    ok(w.$('ln_secured') !== null, 'the #ln_secured box exists');
    w.type('ln_label', 'Rivergate Bank'); w.type('ln_secured', '400 Riverside Dr'); w.type('ln_balance', '0'); w.type('ln_rate', '6.5%');
    w.run('saveLoan()'); await settle();
    const p = w.posts.filter((x) => x.what === 'admin-records');
    // CT1: the box is saved under the Loans tile's key (collateral), and the lender's name also goes in details.lender
    eq(p[0] && p[0].body, { kind: 'loan', label: 'Rivergate Bank', details: { lender: 'Rivergate Bank', collateral: '400 Riverside Dr', current_balance: 0, rate: 6.5 } }, 'secured-by is saved as collateral; a 0 balance is kept');
    eq(w.$('ln_secured').value, '', 'and cleared after the save');
  }

  /* ── 7. bk_last4 ───────────────────────────────────────────────────────── */
  section('7. bk_last4 takes exactly four digits (TD-251)');
  {
    ok(!/id="bk_last4"[^>]*maxlength/.test(HTML), 'no maxlength on bk_last4 (it silently keeps the first four digits)');
    const w = makeWizard();
    const el = w.$('bk_last4');
    eq(el.getAttribute('data-guarded'), '1', 'the guard is wired');
    // typing a fifth digit
    el.value = '1234';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    const ev = new Event('beforeinput', { cancelable: true, inputType: 'insertText', data: '5' });
    el.dispatchEvent(ev);
    ok(ev.defaultPrevented, 'a fifth typed digit is refused');
    ok(/The box is full/.test(w.$('bk_last4_fm').textContent), 'and the box says why');
    // paste of a full number
    el.value = '';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    const pv = new Event('paste', { cancelable: true, clipboardData: { getData: () => '123456789' } });
    el.dispatchEvent(pv);
    ok(pv.defaultPrevented && el.value === '', 'a pasted full account number is refused whole');
    ok(/That has 9 digits/.test(w.$('bk_last4_fm').textContent), 'with the count');
    // an insertion nothing could cancel: the backstop puts the box back
    el.value = '12';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.value = '1234567890';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    eq(el.value, '12', 'the input backstop restores the last accepted value — never the first four digits');
    el.value = '12a';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    eq(el.value, '12', 'letters are refused too');
    // a short entry blocks the save
    w.type('bk_label', 'Rivergate Credit Union');
    w.run('saveBank()'); await settle();
    eq(w.posts.length, 0, 'two digits block the save');
    ok(/needs exactly 4 digits — 2 entered/.test(w.$('bk_msg').textContent), 'and say so');
    el.value = '987654';
    w.run('saveBank()'); await settle();
    eq(w.posts.length, 0, 'a value that reached the box by other means is checked again at the save');
    el.value = '4321';
    w.run('saveBank()'); await settle();
    eq(w.posts[0] && w.posts[0].body, { kind: 'bank_account', label: 'Rivergate Credit Union', details: { last4: '4321' } }, 'four digits save');
  }

  /* ── 8. Plaid copy ─────────────────────────────────────────────────────── */
  section('8. Plaid: no entity code, "N accounts waiting for your review"');
  {
    const w = makeWizard();
    eq(w.run('waitingCopy(1)'), '1 account waiting for your review', 'one account');
    eq(w.run('waitingCopy(3)'), '3 accounts waiting for your review', 'several accounts');
    ok(w.$('plaid_entity') === null, 'no "link for entity" picker (a bank connection is the account\'s, not a company\'s)');
    w.run('startPlaid()'); await settle();
    const lt = w.calls.find((c) => c.path === '/plaid/link-token'), ex = w.calls.find((c) => c.path === '/plaid/exchange');
    ok(lt && !('entity_code' in (lt.body || {})), 'the link-token request names no entity');
    eq(ex && ex.body, { public_token: 'public-sandbox-test', institution_name: 'First Platypus Bank' }, 'the exchange sends the token and the bank\'s name, no entity');
    const msg = w.$('plaid_msg').textContent;
    ok(/2 accounts waiting for your review/.test(msg), 'the result says "2 accounts waiting for your review"');
    ok(!/Linked/.test(msg), 'not "Linked <entity>"');
  }
  {
    const w = makeWizard({ linkToken: { ok: false, status: 403, data: { detail: 'owner only' } } });
    w.run('startPlaid()'); await settle();
    ok(/Only the account owner can connect a bank/.test(w.$('plaid_msg').textContent), 'a member is told only the owner connects a bank');
    eq(w.calls.filter((c) => c.path === '/plaid/exchange').length, 0, 'and nothing else is sent');
  }

  /* ── 9. profile read-back + escaper ────────────────────────────────────── */
  section('9. The owner-profile list never paints a stored SSN last-4; esc() escapes all five');
  {
    const w = makeWizard({ data: { personal_info: [{ label: 'Pat Example', details: { ssn_last4: '6789', role: 'Owner', email: 'pat@rivergate.example' } }] } });
    w.run('go(2)'); await settle();
    const t = w.$('profileOnfile').textContent;
    ok(/Owner/.test(t) && /pat@rivergate.example/.test(t), 'the profile reads back');
    ok(t.indexOf('6789') < 0, 'the stored SSN last-4 is not shown');
    eq(w.run('esc')('& < > " \''), '&amp; &lt; &gt; &quot; &#39;', 'esc() escapes & < > " \'');
  }

  /* ── 10. review round 1: the account's copy, the signed-in person, un-hiring, numbers ── */
  section('10. Step 10 never writes defaults over an unread copy, nor one person\'s picks into another\'s account');
  const pressed = (w) => Array.from(w.$('layerCards').querySelectorAll('[aria-pressed="true"]')).map((c) => c.getAttribute('data-area')).sort();
  {
    // C-1: the step-10 read fails, the launch read works: nothing may be seeded from defaults and written
    let n = 0;
    const held = { v: 1, areas: { legal: { active: true, hire: null }, admin: { active: true, hire: null } }, explored: true, setup_complete: true };
    const w = makeWizard({ tileGet: () => (++n === 1 ? { ok: false, status: 503 } : { ok: true, status: 200, data: { state: JSON.parse(JSON.stringify(held)) } }) });
    w.run('go(10)'); await settle();
    eq(pressed(w), [], 'an unreadable copy draws no picks (never the defaults shown as the account\'s own)');
    ok(/couldn’t read the areas your account has switched on/.test(w.$('layerCards').textContent) && /503/.test(w.$('layerCards').textContent), 'step 10 says the account\'s copy could not be read');
    await w.run('launch()'); await settle();
    eq(w.server.puts.length, 0, 'and launch() writes nothing over the account\'s real areas');
    eq(w.win.location.href, '../', 'the person still reaches the board, which keeps what it has');
  }
  {
    // C-1: the retry button reads again and draws the account's real picks
    let n = 0;
    const held = { v: 1, areas: { legal: { active: true, hire: null }, admin: { active: true, hire: null } }, explored: true, setup_complete: true };
    const w = makeWizard({ tileGet: () => (++n === 1 ? { ok: false, status: 0 } : { ok: true, status: 200, data: { state: JSON.parse(JSON.stringify(held)) } }) });
    w.run('go(10)'); await settle();
    const retry = w.$('layerCards').querySelector('[data-retry-areas]');
    ok(retry !== null, 'a "Try again" button is offered');
    retry && retry.click(); await settle();
    eq(pressed(w), ['admin', 'legal'], 'after a good read the picks are the account\'s own');
    await w.run('launch()'); await settle();
    const put = w.server.puts.find((p) => p.key === 'board_setup');
    eq(put && put.state, held, 'and launch() writes them back unchanged');
  }
  {
    // C-2: a row with no active area is the account's choice, not a new account
    const rows = { 'user-a': { board_setup: { areas: { legal: { active: false, hire: 'skip' } }, explored: true, setup_complete: true } } };
    const w = makeWizard({ rows });
    w.run('go(10)'); await settle();
    eq(pressed(w), [], 'an account whose areas are all off is not re-offered the deal-flow defaults');
    await w.run('launch()'); await settle();
    const put = w.server.puts.find((p) => p.key === 'board_setup');
    eq(put && put.state, { v: 1, areas: { legal: { active: false, hire: 'skip' } }, explored: true, setup_complete: true }, 'and nothing is switched on behind its back');
  }
  {
    // C-3: no server row, but this browser holds the pre-TD-262 keys: they are the base, as the board would adopt them
    const w = makeWizard({ storage: { fl_explored: 'true', fl_setup_complete: 'true', fl_area_active_legal: 'true', fl_area_hire_legal: 'skip' } });
    w.run('go(10)'); await settle();
    eq(pressed(w), ['legal'], 'the picks start from the old browser keys when the account has no row');
    await w.run('launch()'); await settle();
    const put = w.server.puts.find((p) => p.key === 'board_setup');
    eq(put && put.state, { v: 1, areas: { legal: { active: true, hire: 'skip' } }, explored: true, setup_complete: true },
      'the write keeps explored, setup_complete and the legacy picks (the board stays unlocked)');
  }
  {
    // S-1: the sign-in changes while launch()'s read is on its way: nothing is written to either account
    const rows = { 'user-a': { board_setup: { v: 1, areas: { legal: { active: true, hire: null }, secret_area: { active: true, hire: 'hire' } }, explored: true, setup_complete: true } },
      'user-b': { board_setup: { v: 1, areas: { market: { active: true, hire: null } }, explored: false, setup_complete: false } } };
    let n = 0, w = null;
    w = makeWizard({ rows, tileGet: (key) => {
      n++;
      const a = rows['user-a'][key];
      if (n === 2) w.localStorage.setItem('fl_auth_token', jwt('user-b', 'other@rivergate.example'));
      return { ok: true, status: 200, data: { state: JSON.parse(JSON.stringify(a)) } };
    } });
    w.run('go(10)'); await settle();
    await w.run('launch()'); await settle();
    eq(w.server.puts.length, 0, 'a sign-in change during the read writes nothing');
    ok(/signed in as someone else now/.test(w.$('launch_msg').textContent), 'and the person is told to reload');
    eq(w.win.location.href, 'https://board.example.test/onboarding/', 'and is not sent on');
    eq(rows['user-b'].board_setup.areas, { market: { active: true, hire: null } }, 'the other account\'s row is untouched');
  }
  {
    // S-1: the sign-in changed between step 10 and the Enter click (no race at all)
    const rows = { 'user-a': { board_setup: { v: 1, areas: { legal: { active: true, hire: null } }, explored: true, setup_complete: true } },
      'user-b': { board_setup: { v: 1, areas: { market: { active: true, hire: null } }, explored: false, setup_complete: false } } };
    const w = makeWizard({ rows });
    w.run('go(10)'); await settle();
    w.localStorage.setItem('fl_auth_token', jwt('user-b', 'other@rivergate.example'));
    await w.run('launch()'); await settle();
    eq(w.server.puts.length, 0, 'picks drawn for one person are never written as another');
    ok(/signed in as someone else now/.test(w.$('launch_msg').textContent), 'and says so');
  }
  {
    // S-1: the sign-in changes while step 10's own read is on its way: no picks are drawn from the wrong account
    let n = 0, w = null;
    w = makeWizard({ tileGet: () => {
      n++;
      if (n === 1) w.localStorage.setItem('fl_auth_token', jwt('user-b', 'other@rivergate.example'));
      return { ok: true, status: 200, data: { state: { v: 1, areas: { legal: { active: true, hire: null } } } } };
    } });
    w.run('go(10)'); await settle();
    eq(pressed(w), [], 'an answer that arrives for someone else draws nothing');
    ok(/signed in as someone else now/.test(w.$('layerCards').textContent), 'and step 10 says so');
  }

  section('11. Un-hiring asks first; numbers take commas only as thousands and refuse negative amounts');
  {
    // C-4
    const w = makeWizard({ employees: { ok: true, status: 200, data: [{ key: 'margo', hired: true }, { key: 'scout', hired: false }] } });
    const asked = [];
    w.win.confirm = (m) => { asked.push(m); return false; };
    w.run('go(10)'); await settle();
    w.doc.querySelector('[data-hire="margo"]').click(); await settle();
    eq(w.server.hires, [], 'a declined confirmation un-hires nothing');
    ok(asked.length === 1 && /Margo/.test(asked[0]) && /Open drafts are cancelled/.test(asked[0]), 'the question names the employee and the cancelled drafts');
    ok(/Hired/.test(w.$('empList').textContent), 'and she still shows hired');
    w.win.confirm = (m) => { asked.push(m); return true; };
    w.doc.querySelector('[data-hire="margo"]').click(); await settle();
    eq(w.server.hires, [{ key: 'margo', hired: false }], 'a confirmed un-hire asks the server');
    w.doc.querySelector('[data-hire="scout"]').click(); await settle();
    eq(asked.length, 2, 'hiring asks no question');
  }
  {
    // C-5
    const w = makeWizard();
    w.type('ln_label', 'X'); w.type('ln_rate', '6,5');
    w.run('saveLoan()'); await settle();
    eq(w.posts.length, 0, '"6,5" is not read as 65');
    ok(/plain number for Rate/.test(w.$('ln_msg').textContent), 'and the box is named');
    w.type('ln_rate', ''); w.type('ln_balance', '-5000');
    w.run('saveLoan()'); await settle();
    eq(w.posts.length, 0, 'a negative loan balance is refused before it is sent');
    ok(/Current balance can’t be below 0/.test(w.$('ln_msg').textContent), 'with a sentence that says why');
    ['ln_orig', 'ln_pmt'].forEach((id) => {
      w.type('ln_balance', ''); w.type('ln_orig', ''); w.type('ln_pmt', ''); w.type(id, '-1');
      w.run('saveLoan()');
    });
    await settle();
    eq(w.posts.length, 0, 'original amount and monthly payment refuse negatives too');
    w.type('ln_pmt', ''); w.type('ln_balance', '$1,250,000.50'); w.type('ln_rate', '6.5');
    w.run('saveLoan()'); await settle();
    eq(w.posts[0] && w.posts[0].body && w.posts[0].body.details, { lender: 'X', current_balance: 1250000.5, rate: 6.5 }, 'thousands separators are still read');
    w.type('ln_label', 'Y'); w.type('ln_balance', '12,50');
    w.run('saveLoan()'); await settle();
    eq(w.posts.length, 1, 'a comma that is not a thousands separator blocks the save');

    w.run('go(4)'); await settle();
    w.type('pf_entity', 'RIVERGATE_HOLDINGS');
    ['pf_loan', 'pf_value'].forEach((id) => { w.type('pf_loan', ''); w.type('pf_value', ''); w.type(id, '-1'); w.run('saveFact()'); });
    await settle();
    eq(w.posts.filter((x) => x.what === 'portfolio-facts').length, 0, 'a negative loan balance or asset value is refused on step 4');
    ok(/can’t be below 0/.test(w.$('pf_msg').textContent) && !/access scope/.test(w.$('pf_msg').textContent), 'with the real reason, not "confirm your access scope"');

    w.run('go(8)'); await settle();
    w.type('pr_address', '1 Test Way');
    ['pr_price', 'pr_value'].forEach((id) => { w.type('pr_price', ''); w.type('pr_value', ''); w.type(id, '-1'); w.run('saveProperty()'); });
    await settle();
    eq(w.posts.filter((x) => x.what === 'properties').length, 0, 'a negative purchase price or market value is refused');
  }

  /* ── 12. CT1: loans, accounts and vendors are saved under the record tiles' keys ── */
  section('12. Loans, accounts and vendors use the keys the tiles, the loan summary and the server rules read (CT1)');
  {
    const w = makeWizard();
    w.type('ln_label', 'Rivergate Credit Union'); w.type('ln_type', 'mortgage'); w.type('ln_orig', '200000');
    w.type('ln_balance', '150000'); w.type('ln_rate', '6.5'); w.type('ln_pmt', '1500'); w.type('ln_maturity', '2031-06-01');
    w.type('ln_secured', 'Rivergate duplex');
    w.run('saveLoan()'); await settle();
    const d = (w.posts[0] && w.posts[0].body && w.posts[0].body.details) || {};
    eq(d, { lender: 'Rivergate Credit Union', loan_type: 'mortgage', maturity: '2031-06-01', collateral: 'Rivergate duplex',
      original_balance: 200000, current_balance: 150000, rate: 6.5, payment: 1500 }, 'a loan is saved under original_balance, payment, maturity, lender and collateral');
    ['original_amount', 'monthly_payment', 'maturity_date', 'secured_by'].forEach((k) => ok(!(k in d), 'no old key ' + k + ' is written'));
  }
  {
    const w = makeWizard();
    const opts = Array.from(w.$('bk_type').querySelectorAll('option')).map((o) => o.textContent);
    eq(opts, ['—', 'Checking', 'Savings', 'Credit card', 'Line of credit'], 'the account types are the server\'s four (no "Other", which it refuses)');
    w.type('bk_label', 'Rivergate Community Bank'); w.type('bk_type', 'Savings'); w.type('bk_last4', '4321');
    w.run('saveBank()'); await settle();
    eq(w.posts[0] && w.posts[0].body && w.posts[0].body.details, { type: 'Savings', last4: '4321' }, 'an account\'s type is saved as `type`');
  }
  {
    const w = makeWizard();
    w.type('vn_label', 'Rivergate Plumbing'); w.type('vn_w9', 'Yes'); w.type('vn_insexp', '2027-03-01');
    w.run('saveVendor()'); await settle();
    eq(w.posts[0] && w.posts[0].body && w.posts[0].body.details, { w9: 'On file', insurance_expiry: '2027-03-01' }, 'W-9 "Yes" is saved as w9 "On file"; insurance_expiry stays');
    w.type('vn_label', 'Rivergate Roofing'); w.type('vn_w9', 'No'); w.type('vn_insexp', '');
    w.run('saveVendor()'); await settle();
    eq(w.posts[1] && w.posts[1].body && w.posts[1].body.details, { w9: 'Missing' }, 'W-9 "No" is saved as w9 "Missing"');
    w.type('vn_label', 'Rivergate Paint'); w.type('vn_w9', '');
    w.run('saveVendor()'); await settle();
    eq(w.posts[2] && w.posts[2].body && w.posts[2].body.details, undefined, 'no answer saves no W-9 at all');
  }
  {
    // the on-file lists read the new keys, and still read records saved under the old ones
    const w = makeWizard({ data: {
      bank_account: [{ label: 'New acct', details: { type: 'Checking' } }, { label: 'Old acct', details: { account_type: 'Savings' } }],
      loan: [{ label: 'New loan', details: { collateral: 'Unit A' } }, { label: 'Old loan', details: { secured_by: 'Unit B' } }],
      vendor: [{ label: 'New vendor', details: { w9: 'Requested' } }, { label: 'Old vendor', details: { w9_on_file: 'Yes' } }],
    } });
    w.run('loadBanks(); loadLoans(); loadVendors()'); await settle();
    const bt = w.$('bankOnfile').textContent, lt = w.$('loanOnfile').textContent, vt = w.$('vendorOnfile').textContent;
    ok(/Checking/.test(bt) && /Savings/.test(bt), 'accounts show their type, new key and old (' + bt + ')');
    ok(/secured by Unit A/.test(lt) && /secured by Unit B/.test(lt), 'loans show what secures them, new key and old (' + lt + ')');
    ok(/W-9 Requested/.test(vt) && /W-9 On file/.test(vt), 'vendors show the W-9, new key and old in the tile\'s words (' + vt + ')');
  }

  /* ── 13. PG4 / B2: no guessed bank, no first-customer names in the entity step ── */
  section('13. The entity step guesses no bank and shows no first-customer names (PG4, B2, PG8)');
  {
    ok(!/Altra|VeraBank|ECH[ _]NEWCO/.test(HTML), 'no owner bank or "ECH NEWCO" example anywhere on the page');
    const w = makeWizard();
    w.win.flAccess = { mayCreateNow: () => Promise.resolve({ ok: true }) };
    eq(w.$('ent_bank').value, '', 'the primary bank box starts empty');
    w.type('ent_code', 'RIVERGATE_NEWCO'); w.type('ent_name', 'Rivergate Newco LLC');
    w.run('saveEntity()'); await settle();
    const p = w.posts.filter((x) => x.what === 'entities');
    eq(p[0] && p[0].body, { code: 'RIVERGATE_NEWCO', name: 'Rivergate Newco LLC', legal_form: 'LLC', primary_bank: '' },
      'a blank bank box sends primary_bank "" (blank stays blank; the server would otherwise fill in its own default)');
    eq(w.$('ent_bank').value, '', 'and the box is empty again after the save');
    w.type('ent_code', 'RIVERGATE_TWO'); w.type('ent_name', 'Rivergate Two LLC'); w.type('ent_bank', '  Rivergate Community Bank ');
    w.run('saveEntity()'); await settle();
    const q = w.posts.filter((x) => x.what === 'entities');
    eq(q[1] && q[1].body && q[1].body.primary_bank, 'Rivergate Community Bank', 'a typed bank is sent, trimmed');
    eq(w.$('ent_bank').value, '', 'and the box is not refilled with a guess');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
