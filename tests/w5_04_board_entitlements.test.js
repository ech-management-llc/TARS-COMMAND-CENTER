#!/usr/bin/env node
/* tests/w5_04_board_entitlements.test.js — W5-04: the board shows paid layers from the SERVER's answer only.

   The real index.html body, config/*.json, shared/fl-api-billing.js, app.js and agents.js run in a vm window over
   tests/mini_dom.js (the board_shell harness, as in w3_10_shell_home.test.js). The sign-in service and the Foundation
   Layer API (answered per path) are fakes. Made-up data only (example.test addresses); no network.

   What it proves:
     1. signed out (a local demo): the registry only, Investor Reporting hidden, the plan is never asked for
     2. the server's plan says investor_reporting is active: the tile is shown (in visibleLayers and on the home)
     3. past_due, canceled, inactive: hidden
     4. a plan answer of 0, 500 or 503: hidden, nothing thrown
     5. a 404 on /api/billing/plan falls back to /api/entitlements (active -> shown)
     6. an entitled:true tile is never hidden by any server answer
     7. an answer read for account A is not used once the token names account B
     8. nothing containing 'entitle' or 'plan' is written to localStorage or sessionStorage; tcc_entitlements is removed
     9. 'tcc:entitlements-changed' (and the 'tcc:purchase' alias) from the own origin re-reads and re-draws; from a
        foreign origin it does nothing
    10. ?billing=success opens Plans & Billing at #return-success and scrubs the query; an unknown value opens nothing
    11. openAddLayer still opens Plans & Billing at #marketplace
    12. without shared/fl-api-billing.js on the page (index.html not wired yet) nothing is asked and paid tiles stay hidden
    13. no board file reads a who-may-buy field ("can" + "_buy"): the plan answer is read through a spy

   Plain node:   node tests/w5_04_board_entitlements.test.js      (exit 1 on any failure) */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');
const H = require('./_html_scan');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const BASE_SCRIPTS = ['shared/fl-api-market.js', 'shared/fl-home-market.js', 'shared/fl-access.js', 'agents.js', 'shared/fl-brief-router.js', 'app.js'];
const REGISTRY = JSON.parse(read('config/layers.json'));
const TENANT = JSON.parse(read('config/tenant.json'));
const ORIGIN = 'https://board.example.test';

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
  constructor(init) { this.m = new Map(Object.entries(init || {})); this.writes = []; }
  get length() { return this.m.size; }
  key(i) { const k = Array.from(this.m.keys())[i]; return k === undefined ? null : k; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.writes.push(String(k)); this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
function b64url(s) { return Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function jwt(sub, email) { return b64url('{"alg":"ES256"}') + '.' + b64url(JSON.stringify({ sub, email })) + '.sig'; }
const settle = async (n) => { for (let i = 0; i < (n || 40); i++) await new Promise((r) => setImmediate(r)); };
const wait = async () => { await settle(30); await new Promise((r) => setTimeout(r, 80)); await settle(30); };

function fakeFLState() {
  return {
    load() { return Promise.resolve({ value: null, source: 'none' }); },
    loadOrAdopt() { return Promise.resolve({ value: null, source: 'none' }); },
    save() { return Promise.resolve({ ok: true, status: 200 }); },
    saveNow() { return Promise.resolve({ ok: true, status: 200 }); },
    local() { return null; }, setLocal() {}, removeLocal() {}, storageKey: (k) => k, suffix: () => '', account: () => null, flush() {},
  };
}

async function makeBoard(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const init = Object.assign({}, opts.storage || {});
  if (opts.session) init.tcc_session = JSON.stringify(opts.session);
  if (opts.token) { init.fl_auth_token = jwt(opts.token.sub, opts.token.email); init.fl_auth_email = opts.token.email; }
  const localStorage = new FakeStorage(init);
  const sessionStorage = new FakeStorage();
  const calls = [], replaced = [];
  const api = opts.api || (() => ({ ok: false, status: 503, data: null }));
  const registry = JSON.parse(JSON.stringify(REGISTRY));
  const target = new EventTarget();
  const win = {
    document: doc, localStorage, sessionStorage,
    location: { hostname: 'board.example.test', origin: ORIGIN, pathname: '/', search: opts.search || '', hash: '',
      href: ORIGIN + '/' + (opts.search || ''), reloads: 0, reload() { this.reloads++; }, replace() {} },
    history: { replaceState(a, b, url) { replaced.push(url); win.location.search = ''; } }, navigator: {},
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
      if (u === 'config/tenant.json') return j(TENANT);
      if (u === 'config/layers.json') return j(registry);
      calls.push('FETCH ' + u);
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
  const callX = (method, p, body) => { calls.push(method + ' ' + p); return Promise.resolve(api(method, p, body)); };
  win.flApi = { authed: () => !!token(), token, authExpired: () => false, callX,
    call(method, p) { return callX(method, p).then((r) => (r && r.ok ? r.data : null)); } };
  win.flMe = { read: () => callX('GET', '/api/me'), forget() {} };
  win.flTeam = { me: () => callX('GET', '/api/team/me') };
  win.flQuinn = { employees: () => callX('GET', '/api/ai/employees'), hire: () => Promise.resolve({ ok: false, status: 0 }) };
  win.FLState = fakeFLState();
  const ctx = vm.createContext(win);
  const scripts = (opts.noBilling ? [] : ['shared/fl-api-billing.js']).concat(BASE_SCRIPTS);
  for (const s of scripts) vm.runInContext(read(s), ctx, { filename: s });
  await wait();
  const run = (code) => vm.runInContext(code, ctx);
  return { doc, win, ctx, run, calls, replaced, localStorage, sessionStorage, target,
    visible: () => win.TCC.visibleLayers().map((l) => l.id),
    planCalls: () => calls.filter((c) => c === 'GET /api/billing/plan').length };
}

const ME = 'owner.rivergate@example.test';
const OWNER = (extra) => Object.assign({ session: { name: 'owner', contact: ME, supabase: true, tenant: 'demo' },
  token: { sub: 'u-owner', email: ME }, storage: { fl_explored: 'true' } }, extra || {});

function planAnswer(status, extra) {
  return { ok: true, status: 200, data: Object.assign({
    tenant_id: '00000000-0000-4000-8000-000000000001', plan: 'foundation',
    features: [
      { feature: 'text_tars', label: 'Text-TARS (texting)', status: 'inactive', seats: 0, offered: true },
      { feature: 'investor_reporting', label: 'Investor Reporting', status: status, seats: 0, offered: true },
      { feature: 'tenant_portal', label: 'Tenant Portal', status: 'inactive', seats: 0, offered: false },
    ],
    checkout_enabled: false, mode: 'test', provisioned: true, source: 'server' }, extra || {}) };
}
function api(planFn, extra) {
  return (m, p) => {
    if (p === '/api/billing/plan') return typeof planFn === 'function' ? planFn() : planFn;
    if (extra && Object.prototype.hasOwnProperty.call(extra, p)) { const v = extra[p]; return typeof v === 'function' ? v() : v; }
    if (p === '/api/me') return { ok: true, status: 200, data: { role: 'owner' } };
    if (p.indexOf('/api/brief') === 0) return { ok: false, status: 404, data: null };
    return { ok: true, status: 200, data: [] };
  };
}
const BASE_IDS = REGISTRY.layers.filter((l) => l.entitled !== false && l.enabled !== false).map((l) => l.id);
const has = (b, id) => b.visible().indexOf(id) >= 0;
// counts the home re-draws from now on (renderHome is a global function of the board's script)
const spyHome = (b) => b.run('var __homeDraws = 0; (function(){ var orig = renderHome; renderHome = function(){ __homeDraws++; return orig.apply(this, arguments); }; })();');
const homeDraws = (b) => b.run('__homeDraws');

function message(b, data, origin) {
  b.target.dispatchEvent(new Event('message', { origin: origin, data: data }));
}

(async () => {
  section('1. signed out: the registry only');
  {
    const b = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' },
      api: api(planAnswer('active')) });
    ok(!has(b, 'investor-reporting'), 'signed out: Investor Reporting is hidden');
    ok(!has(b, 'tenant-portal'), 'signed out: Tenant Portal is hidden');
    eq(b.planCalls(), 0, 'signed out: the plan is never asked for');
    ok(BASE_IDS.every((id) => has(b, id)), 'signed out: every base tile is shown');
  }

  section('2. the server says active: the tile is shown');
  {
    let st = 'active';
    const b = await makeBoard(OWNER({ api: api(() => planAnswer(st)) }));
    ok(b.planCalls() >= 1, 'the plan is read from GET /api/billing/plan');
    ok(has(b, 'investor-reporting'), 'active investor_reporting: Investor Reporting is shown');
    eq(b.run('Entitlement.has("investor_reporting")'), true, 'Entitlement.has follows the server');
    eq(b.run('typeof STATE.entitlements.account'), 'string', 'the answer is kept for one named account');
    spyHome(b);
    eq(await b.run('Entitlement.load()'), false, 'the same answer again: nothing changed');
    eq(homeDraws(b), 0, 'the same answer again: the home is not re-drawn');
    st = 'past_due';
    eq(await b.run('Entitlement.load()'), true, 'a changed answer is reported as a change');
    eq(homeDraws(b), 1, 'a changed answer re-draws the home once');
    ok(!has(b, 'investor-reporting'), 'past_due now: hidden');
    ok(!has(b, 'tenant-portal'), 'an inactive feature stays hidden');
  }

  section('3. past_due, canceled, inactive: hidden');
  for (const st of ['past_due', 'canceled', 'inactive', 'trialing', '']) {
    const b = await makeBoard(OWNER({ api: api(planAnswer(st)) }));
    ok(!has(b, 'investor-reporting'), JSON.stringify(st) + ': Investor Reporting is hidden');
  }

  section('4. a failed read: hidden, nothing thrown');
  for (const ans of [{ ok: false, status: 0, data: null }, { ok: false, status: 500, data: { detail: 'x' } },
    { ok: false, status: 503, data: { detail: 'This part needs a database update that has not been applied yet.' } },
    { ok: true, status: 200, data: [] }, { ok: true, status: 200, data: null }, null]) {
    const b = await makeBoard(OWNER({ api: api(ans) }));
    const tag = JSON.stringify(ans && ans.status);
    ok(!has(b, 'investor-reporting'), tag + ': Investor Reporting is hidden');
    ok(BASE_IDS.every((id) => has(b, id)), tag + ': every base tile is still shown');
    eq(b.run('STATE.entitlements'), null, tag + ': nothing is kept');
  }
  {
    // a good answer, then a failed re-read: fail closed
    let st = 'active';
    const b = await makeBoard(OWNER({ api: api(() => (st === 'down' ? { ok: false, status: 0, data: null } : planAnswer(st))) }));
    ok(has(b, 'investor-reporting'), 'first read: shown');
    st = 'down';
    await b.run('Entitlement.load()'); await settle();
    ok(!has(b, 'investor-reporting'), 'a failed re-read hides the paid tile again');
  }

  section('5. 404 on the plan route: GET /api/entitlements');
  {
    const ents = { ok: true, status: 200, data: [{ id: 'e1', owner_user_id: 'u-owner', feature: 'investor_reporting', status: 'active', seats: 0, manage_allowed: true }] };
    const b = await makeBoard(OWNER({ api: api({ ok: false, status: 404, data: { detail: 'Not Found' } }, { '/api/entitlements': ents }) }));
    ok(b.calls.indexOf('GET /api/entitlements') >= 0, 'the entitlements list is read');
    ok(has(b, 'investor-reporting'), 'an active entitlement row shows the tile');
    eq(b.run('STATE.entitlements.norm.source'), 'entitlements', 'the source says where it came from');
    const b2 = await makeBoard(OWNER({ api: api({ ok: false, status: 404, data: null }, { '/api/entitlements': { ok: false, status: 0, data: null } }) }));
    ok(!has(b2, 'investor-reporting'), '404 then no entitlements answer: hidden');
    const b3 = await makeBoard(OWNER({ api: api(planAnswer('inactive'), { '/api/entitlements': ents }) }));
    ok(b3.calls.indexOf('GET /api/entitlements') < 0, 'a 200 plan answer does not read the entitlements list');
  }

  section('6. a base tile is never hidden by a server answer');
  {
    const hostile = planAnswer('inactive');
    hostile.data.features = BASE_IDS.map((id) => ({ feature: id.replace(/-/g, '_'), label: id, status: 'canceled', seats: 0, offered: true }));
    const b = await makeBoard(OWNER({ api: api(hostile) }));
    ok(BASE_IDS.every((id) => has(b, id)), 'every entitled:true tile is shown whatever the server says');
    eq(b.run('Entitlement.isEntitled({ id: "financials", entitled: true })'), true, 'entitled:true -> true');
    eq(b.run('Entitlement.isEntitled({ id: "made-up", entitled: false })'), false, 'an unknown paid tile -> false');
  }

  section('7. an answer read for account A is not used for account B');
  {
    const b = await makeBoard(OWNER({ api: api(planAnswer('active')) }));
    ok(has(b, 'investor-reporting'), 'account A: shown');
    b.localStorage.setItem('fl_auth_token', jwt('u-other', 'other.owner@example.test'));
    b.localStorage.setItem('fl_auth_email', 'other.owner@example.test');
    ok(!has(b, 'investor-reporting'), 'the token now names account B: A\'s answer is not used');
    eq(b.run('Entitlement.has("investor_reporting")'), false, 'Entitlement.has is false for B');
  }

  section('8. nothing kept in browser storage');
  {
    const b = await makeBoard(OWNER({ api: api(planAnswer('active')), storage: { fl_explored: 'true', tcc_entitlements: '{"investor-reporting":true}' } }));
    eq(b.localStorage.getItem('tcc_entitlements'), null, 'the old browser grant is removed');
    const bad = b.localStorage.writes.concat(b.sessionStorage.writes).filter((k) => /entitle|plan/i.test(k));
    eq(bad, [], 'no storage key containing "entitle" or "plan" is written');
    const src = read('app.js');
    const block = src.slice(src.indexOf('/* ── entitlement: the server'), src.indexOf('/* ── enabled + entitlement'));
    ok(block.length > 200 && !/localStorage\.setItem|sessionStorage/.test(block), 'the Entitlement block never writes storage');
  }

  section('9. the board message re-reads the plan (own origin only)');
  {
    let st = 'inactive';
    const b = await makeBoard(OWNER({ api: api(() => planAnswer(st)) }));
    ok(!has(b, 'investor-reporting'), 'starts hidden');
    const before = b.planCalls();
    spyHome(b);
    st = 'active';
    message(b, { type: 'tcc:entitlements-changed' }, 'https://evil.example.test');
    await settle();
    eq(b.planCalls(), before, 'a foreign origin: nothing is asked');
    ok(!has(b, 'investor-reporting'), 'a foreign origin: still hidden');
    message(b, { type: 'tcc:entitlements-changed', layer: 'investor-reporting', active: true }, 'null');
    await settle();
    eq(b.planCalls(), before, 'an opaque origin: nothing is asked');
    message(b, { type: 'tcc:entitlements-changed' }, ORIGIN);
    await settle();
    eq(b.planCalls(), before + 1, 'the own origin: the plan is read again');
    ok(has(b, 'investor-reporting'), 'the own origin: the new answer shows the tile');
    eq(homeDraws(b), 1, 'and the home was re-drawn');
    st = 'canceled';
    message(b, { type: 'tcc:purchase', layer: null }, ORIGIN);
    await settle();
    eq(b.planCalls(), before + 2, 'tcc:purchase is the same message');
    ok(!has(b, 'investor-reporting'), 'canceled: hidden again');
    // the message itself never turns anything on
    st = 'inactive';
    message(b, { type: 'tcc:entitlements-changed', features: { investor_reporting: { status: 'active' } } }, ORIGIN);
    await settle();
    ok(!has(b, 'investor-reporting'), 'a message claiming active turns nothing on');
  }

  section('10. back from Stripe: ?billing=');
  {
    const b = await makeBoard(OWNER({ api: api(planAnswer('inactive')), search: '?billing=success' }));
    const fr = b.doc.getElementById('drill-iframe');
    ok(!!fr, 'a drill-in was opened');
    eq(fr && fr.getAttribute('src'), './layers/plans-billing/artifact/index.html#return-success', 'Plans & Billing at #return-success');
    eq(b.run('STATE.openLayer'), 'plans-billing', 'the open layer is Plans & Billing');
    ok(b.replaced.indexOf('/') >= 0, 'the query is scrubbed');
    const c = await makeBoard(OWNER({ api: api(planAnswer('inactive')), search: '?billing=cancel' }));
    eq(c.doc.getElementById('drill-iframe') && c.doc.getElementById('drill-iframe').getAttribute('src'),
      './layers/plans-billing/artifact/index.html#return-cancel', 'cancel opens #return-cancel');
    const p = await makeBoard(OWNER({ api: api(planAnswer('inactive')), search: '?billing=portal' }));
    eq(p.doc.getElementById('drill-iframe') && p.doc.getElementById('drill-iframe').getAttribute('src'),
      './layers/plans-billing/artifact/index.html#return-portal', 'portal opens #return-portal');
    const x = await makeBoard(OWNER({ api: api(planAnswer('inactive')), search: '?billing=%3Cimg%3E' }));
    ok(!x.doc.getElementById('drill-iframe'), 'an unknown value opens nothing');
    ok(x.replaced.indexOf('/') >= 0, 'an unknown value is scrubbed too');
    const n = await makeBoard(OWNER({ api: api(planAnswer('inactive')) }));
    ok(!n.doc.getElementById('drill-iframe'), 'no query: nothing opens');
  }

  section('11. "+ Add a layer" still opens the marketplace');
  {
    const b = await makeBoard(OWNER({ api: api(planAnswer('inactive')) }));
    b.run('openAddLayer()');
    const fr = b.doc.getElementById('drill-iframe');
    eq(fr && fr.getAttribute('src'), './layers/plans-billing/artifact/index.html#marketplace', 'openAddLayer -> #marketplace');
    const src = read('app.js');
    ok(!/buying flips entitlement ON/.test(src), 'the old "buying flips entitlement ON" comment is gone');
  }

  section('12. without fl-api-billing.js (index.html not wired yet)');
  {
    const b = await makeBoard(OWNER({ api: api(planAnswer('active')), noBilling: true }));
    eq(b.planCalls(), 0, 'no plan call');
    ok(!has(b, 'investor-reporting'), 'the paid tile stays hidden (today\'s behaviour)');
    ok(BASE_IDS.every((id) => has(b, id)), 'every base tile is shown');
  }

  section('13. no who-may-buy field is read');
  {
    const reads = [];
    const spy = (obj) => new Proxy(obj, { get(t, k) { reads.push(String(k)); return t[k]; } });
    const ans = planAnswer('active');
    ans.data = spy(ans.data);
    ans.data.features.forEach((f, i) => { ans.data.features[i] = spy(f); });
    const b = await makeBoard(OWNER({ api: api(() => ans) }));
    ok(has(b, 'investor-reporting'), 'the spied answer still works');
    ok(reads.length > 0, 'the spy saw the reads');
    eq(reads.filter((k) => /can_?buy|viewer/i.test(k)), [], 'no "can' + '_buy" or "viewer" field is read');
    const NEEDLE = 'can' + '_buy';
    for (const f of ['app.js', 'shared/fl-api-billing.js', 'layers/plans-billing/artifact/index.html']) {
      ok(read(f).indexOf(NEEDLE) < 0, f + ': never names that field');
    }
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH: ' + (e && e.stack || e)); process.exit(1); });
