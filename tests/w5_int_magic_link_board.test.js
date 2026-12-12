#!/usr/bin/env node
/* tests/w5_int_magic_link_board.test.js — W5-08 magic-link sign-in as the BOARD takes it (app.js), built OFF.

   The board_shell / w3_10 harness: the real index.html body, config/*.json and app.js (with agents.js, fl-access.js,
   fl-brief-router.js and the market helpers) run in a vm window over tests/mini_dom.js. flAuth is a fake whose
   linkSession stands in for fl-auth.js's load-time consumeLinkSession() promise (the flag itself is proven off in
   tests/w5_08_magic_link.test.js). Made-up data only ("Rivergate", example.test); no network.

   What it proves (review round RB-01, RB-02, RB-05):
     1. RB-01  a link taken at the first sign-in form is taken ONCE: when the session later ends in the same page,
               the new "session ended" form does not replay it (no record without a token, no reload over the tile);
               the record the link writes follows the live token
     2. RB-02  a link that lands after the board is already up for another account reloads the page (the record now
               names the token's account); a link for the same account changes nothing
     3. RB-05  an expired or used link says so on the form, in fixed words; no link at all says nothing

   Plain node:   node tests/w5_int_magic_link_board.test.js      (exit 1 on any failure) */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');
const H = require('./_html_scan');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SCRIPTS = ['shared/fl-api-market.js', 'shared/fl-home-market.js', 'shared/fl-access.js', 'agents.js', 'shared/fl-brief-router.js', 'app.js'];
const REGISTRY = JSON.parse(read('config/layers.json'));
const TENANT = JSON.parse(read('config/tenant.json'));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

function bodyHtml() {
  const html = read('index.html');
  const body = html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('</body>'));
  const stripped = H.stripScripts(body);
  // the page body has script elements; a strip that left one would let mini_dom build it, so stop here
  if (stripped.toLowerCase().indexOf('<script') >= 0) throw new Error('bodyHtml: a script element survived stripScripts');
  return stripped;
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
const wait = async () => { await settle(30); await new Promise((r) => setTimeout(r, 80)); await settle(30); };
function day(offset) {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/* made-up snapshots: two fictitious counties with made-up place codes */
const CENSUS = { data_year: 2023, scraped_at: '2026-05-01T04:00:00Z', counties: {
  rivergate: { label: 'Rivergate County, Texas', fips: '48999', rental_vacancy_rate_pct: 7.5, source_year: 2023 },
  stonebrook: { label: 'Stonebrook County, Texas', fips: '48997', rental_vacancy_rate_pct: 12.25, source_year: 2023 } } };
const REV = { scraped_at: '2026-05-02T03:00:00-05:00', counties: {
  rivergate: { label: 'Rivergate Co.', state: 'TX', cap_rate: { value: 6.1, source_period: '2026-Q1' }, vacancy_rate: { value: 20.1, source_period: '2024-12' } },
  stonebrook: { label: 'Stonebrook Co.', state: 'TX', cap_rate: { value: 5.2, source_period: '2026-Q1' }, vacancy_rate: { value: 10, source_period: '2024-12' } } } };

function ind(series_id, geo_key, extra) {
  return Object.assign({ series_id, geo_key, has_data: true, value: 4.25, unit: 'percent', observation_date: '2026-12-03',
    source: 'fred', source_type: 'automated', source_period: null, check_status: 'ok', stale: false }, extra || {});
}
function indicators(geo, inds) { return { ok: true, status: 200, data: { provisioned: true, geo, as_of: day(0), indicators: inds } }; }

/* FLState: per account (the token's sub) on the "server", and a per-account browser copy */
function fakeFLState(win, server, puts) {
  const acct = () => { const t = win.localStorage.getItem('fl_auth_token'); if (!t) return null; try { return JSON.parse(Buffer.from(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()).sub; } catch (e) { return null; } };
  const lsName = (k) => k + '::' + (acct() || 'anon');
  const get = (k) => { const v = win.localStorage.getItem(lsName(k)); return v == null ? null : JSON.parse(v); };
  const set = (k, v) => win.localStorage.setItem(lsName(k), JSON.stringify(v));
  return {
    load(key, lsKey) {
      const a = acct();
      if (!a) { const l = get(lsKey); return Promise.resolve({ value: l, source: l != null ? 'local' : 'none' }); }
      const row = server[a] && server[a][key];
      if (row !== undefined) { set(lsKey, row); return Promise.resolve({ value: JSON.parse(JSON.stringify(row)), source: 'server' }); }
      return Promise.resolve({ value: null, source: 'none' });
    },
    loadOrAdopt(key, lsKey, adopt) {
      return this.load(key, lsKey).then((r) => {
        if (r.source !== 'none' || !acct()) return r;
        const legacy = adopt ? adopt() : null;
        if (legacy == null) return r;
        return this.saveNow(key, lsKey, legacy).then(() => ({ value: legacy, source: 'migrated' }));
      });
    },
    save(key, lsKey, v) { return this.saveNow(key, lsKey, v); },
    saveNow(key, lsKey, v) {
      set(lsKey, v);
      const a = acct();
      if (!a) return Promise.resolve({ ok: false, status: 0, local: true });
      (server[a] = server[a] || {})[key] = JSON.parse(JSON.stringify(v));
      puts.push({ acct: a, key, value: JSON.parse(JSON.stringify(v)) });
      return Promise.resolve({ ok: true, status: 200 });
    },
    local: get, setLocal: set, removeLocal(k) { win.localStorage.removeItem(lsName(k)); },
    storageKey: lsName, suffix: () => '::' + (acct() || 'anon'), account: acct, flush() {},
  };
}

async function makeBoard(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const init = Object.assign({}, opts.storage || {});
  if (opts.session) init.tcc_session = JSON.stringify(opts.session);
  if (opts.token) { init.fl_auth_token = jwt(opts.token.sub, opts.token.email); init.fl_auth_email = opts.token.email; }
  const localStorage = opts.localStorage || new FakeStorage(init);
  if (opts.localStorage) Object.keys(init).forEach((k) => localStorage.setItem(k, init[k]));
  const calls = [];
  const api = opts.api || (() => ({ ok: false, status: 503, data: null }));
  const registry = JSON.parse(JSON.stringify(REGISTRY));
  if (opts.registry) opts.registry(registry);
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
      const j = (d) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(JSON.stringify(d))) });
      if (u === 'config/tenant.json') return j(Object.assign({}, TENANT, opts.tenant || {}));
      if (u === 'config/layers.json') return j(registry);
      const late = (d) => opts.snapGate ? opts.snapGate.then(() => j(d)) : j(d);   // snapshots that land after first paint
      if (u === 'data/REVENTURE_LATEST.json' && opts.snapshots !== false) return late(REV);
      if (u === 'data/CENSUS_VACANCY_LATEST.json' && opts.snapshots !== false) return late(CENSUS);
      calls.push('FETCH ' + u);
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('404')) });
    },
  };
  win.window = win; win.self = win; win.globalThis = win;
  doc._window = target;
  const token = () => localStorage.getItem('fl_auth_token');
  win.flAuth = Object.assign({
    configured: () => true, token, email: () => localStorage.getItem('fl_auth_email'),
    ended: () => null, markEnded() {}, needsRefresh: () => false, refresh: () => Promise.resolve(true),
    signIn: () => Promise.resolve({ error: 'not in tests' }), signOut() { localStorage.removeItem('fl_auth_token'); },
    requestPasswordReset: () => Promise.resolve({ ok: true }),
  }, opts.flAuth || {});
  const callX = (method, p, body) => { calls.push(method + ' ' + p); return Promise.resolve(api(method, p, body)); };
  win.flApi = { authed: () => !!token(), token, authExpired: () => false, callX,
    call(method, p) { return callX(method, p).then((r) => (r && r.ok ? r.data : null)); } };
  win.flMe = { read: () => callX('GET', '/api/me'), forget() {} };
  win.flTeam = { me: () => callX('GET', '/api/team/me') };
  win.flQuinn = { employees: () => callX('GET', '/api/ai/employees'), hire: () => Promise.resolve({ ok: false, status: 0 }) };
  win.flWorkOrders = { listX: () => callX('GET', '/api/work-orders') };
  win.flPunchTasks = { list: (f) => callX('GET', '/api/punch-tasks' + (f && f.status ? '?status=' + f.status : '')),
    group: (ts) => ({ open: ts.filter((t) => t.status !== 'done'), done: [] }) };
  win.flCalendar = { events: () => callX('GET', '/api/calendar/events') };
  win.flConnections = { status: () => callX('GET', '/api/connections/status') };
  const server = opts.server || {}, puts = opts.puts || [];
  win.FLState = fakeFLState(win, server, puts);
  if (opts.approvals !== undefined) { if (opts.approvals) win.flApprovals = opts.approvals; }
  if (opts.beforeScripts) opts.beforeScripts(win);
  const ctx = vm.createContext(win);
  for (const s of SCRIPTS.concat(opts.extraScripts || [])) vm.runInContext(read(s), ctx, { filename: s });
  await wait();
  return { doc, win, calls, puts, server, home: doc.getElementById('home') };
}

const ME = 'owner.rivergate@example.test';
const OWNER = (sub, email) => ({ session: { name: 'owner', contact: email || ME, supabase: true, tenant: 'demo' },
  token: { sub: sub || 'u-owner', email: email || ME }, storage: { fl_explored: 'true' } });
function table(t, base) {
  return (m, p) => {
    if (p.indexOf('/api/brief') === 0) return { ok: false, status: 404, data: null };
    if (Object.prototype.hasOwnProperty.call(t, p)) { const v = t[p]; return typeof v === 'function' ? v(m, p) : v; }
    if (base) return base(m, p);
    if (p === '/api/me') return { ok: true, status: 200, data: { role: 'owner' } };
    if (p === '/api/entities') return { ok: true, status: 200, data: [{ code: 'RIVERGATE_HOLD', name: 'Rivergate Holdings LLC (SAMPLE)' }] };
    return { ok: true, status: 200, data: [] };
  };
}
const B = 'link.rivergate@example.test';
const A = 'owner.rivergate@example.test';
const session = (b) => { try { return JSON.parse(b.win.localStorage.getItem('tcc_session') || 'null'); } catch (e) { return null; } };

(async () => {
  section('1. RB-01: the link result is taken once');
  {
    // fl-auth.js stores the link's token, then resolves {consumed:true}; the board's first form takes it
    let release;
    const linkSession = new Promise((r) => { release = r; });
    const b = await makeBoard({ api: table({}), storage: { fl_explored: 'true' }, flAuth: { linkSession,
      signOut() { b.win.localStorage.removeItem('fl_auth_token'); b.win.localStorage.removeItem('fl_auth_email'); } } });
    ok(!!b.doc.getElementById('login-gate'), 'no session: the sign-in form is up');
    b.win.localStorage.setItem('fl_auth_token', jwt('u-link', B));
    b.win.localStorage.setItem('fl_auth_email', B);
    release({ consumed: true });
    await wait();
    ok(!b.doc.getElementById('login-gate'), 'the taken link opens the board');
    eq(session(b) && session(b).contact, B, 'the record names the token\'s account');
    // an hour later the sign-in service refuses the refresh: the token goes, fl-auth.js announces it
    b.win.localStorage.removeItem('fl_auth_token');
    b.win.localStorage.removeItem('fl_auth_email');
    b.win.dispatchEvent(new CustomEvent('fl:auth-ended'));
    await wait();
    ok(!!b.doc.getElementById('login-gate'), 'the "session ended" form comes up');
    eq(b.win.location.reloads, 0, 'the spent link is not replayed: nothing reloads under the open page');
    eq(session(b), null, 'and no record is written without a token behind it');
  }
  {
    // the link answers while no form is listening any more (signed in by password first): a later form ignores it
    const b = await makeBoard({ api: table({}), storage: { fl_explored: 'true' }, flAuth: { linkSession: Promise.resolve({ consumed: true }) } });
    ok(!!b.doc.getElementById('login-gate'), 'no token: the form is up, and the link result with no token behind it opens nothing');
    eq(session(b), null, 'no record from a link result alone (the live token decides)');
  }

  section('2. RB-02: a link that lands after the board is up');
  {
    const b = await makeBoard(Object.assign(OWNER('u-a', A), { api: table({}), flAuth: { linkSession: new Promise(() => {}) } }));
    ok(!b.doc.getElementById('login-gate'), 'the board is up for account A');
    // the link's sign-in check answers now: fl-auth.js writes B's token in THIS tab (no storage event here)
    b.win.localStorage.setItem('fl_auth_token', jwt('u-b', B));
    b.win.localStorage.setItem('fl_auth_email', B);
    b.win.dispatchEvent(new CustomEvent('fl:auth-linked'));
    await wait();
    eq(b.win.location.reloads, 1, 'another account\'s link reloads the page');
    eq(session(b) && session(b).contact, B, 'and the record names the token\'s account for the fresh page');
  }
  {
    const b = await makeBoard(Object.assign(OWNER('u-a', A), { api: table({}), flAuth: { linkSession: new Promise(() => {}) } }));
    b.win.localStorage.setItem('fl_auth_token', jwt('u-a', A));
    b.win.dispatchEvent(new CustomEvent('fl:auth-linked'));
    await wait();
    eq(b.win.location.reloads, 0, 'a link for the same account changes nothing');
    eq(session(b) && session(b).contact, A, 'and the record still names it');
  }

  section('3. RB-05: an expired or used link is said');
  {
    const b = await makeBoard({ api: table({}), storage: { fl_explored: 'true' }, flAuth: { linkSession: Promise.resolve({ consumed: false, error: 'link_expired' }) } });
    const err = b.doc.getElementById('gate-err');
    ok(!!err && err.style.display !== 'none', 'the form\'s message line shows');
    eq(err && err.textContent, 'That sign-in link has expired or was already used. Ask for a new one.', 'in fixed words');
    const n = await makeBoard({ api: table({}), storage: { fl_explored: 'true' }, flAuth: { linkSession: Promise.resolve({ consumed: false }) } });
    const e2 = n.doc.getElementById('gate-err');
    ok(!!e2 && e2.style.display === 'none' && !e2.textContent, 'no link at all: nothing is said');
    const net = await makeBoard({ api: table({}), storage: { fl_explored: 'true' }, flAuth: { linkSession: Promise.resolve({ consumed: false, error: 'not_enabled' }) } });
    ok(!net.doc.getElementById('gate-err').textContent, 'flag off (not_enabled): nothing is said');
  }

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH', e && e.stack || e); process.exit(1); });
