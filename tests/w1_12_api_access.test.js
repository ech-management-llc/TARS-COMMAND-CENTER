'use strict';
/* W1-12 — shared/fl-api.js gains flMe (GET /api/me) and flConnections; shared/fl-access.js uses /api/me for the ROLE
   only (owner or member), keeps its roster estimate for who may create, and falls back to the roster probe when /api/me
   is not deployed (404). The frozen no-access wording in app.js is unchanged.
   Plain node, no dependencies: the files run in a fake window with a fake fetch. Nothing reaches a network.
   Run:  node tests/w1_12_api_access.test.js   (exit code 1 on failure) */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const API_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api.js'), 'utf8');
const ACCESS_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-access.js'), 'utf8');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const BASE = 'https://api.rivergate.test';

// A window with fl-api.js (and optionally fl-access.js) and a fake fetch answering by path.
function makeWorld(routes, withAccess) {
  const store = new Map([['fl_auth_token', 'tok-1'], ['fl_auth_email', 'owner@rivergate.test']]);
  const calls = [];
  const win = {
    console, setTimeout, clearTimeout, URL,
    FL_API_BASE: BASE,
    localStorage: {
      get length() { return store.size; }, key: i => Array.from(store.keys())[i] || null,
      getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
    },
    FormData: function () {},
    fetch: async (url, init) => {
      const u = new URL(url);
      const p = u.pathname + u.search;
      calls.push({ method: (init && init.method) || 'GET', path: p });
      const h = routes[(init && init.method || 'GET') + ' ' + p] || routes[p];
      if (!h) return { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
      const r = typeof h === 'function' ? h() : h;
      if (r === 'throw') throw new Error('network');
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
  };
  win.window = win;
  win.flAuth = { email: () => store.get('fl_auth_email'), token: () => store.get('fl_auth_token'), needsRefresh: () => false };
  const ctx = vm.createContext(win);
  vm.runInContext(API_SRC, ctx, { filename: 'fl-api.js' });
  if (withAccess) vm.runInContext(ACCESS_SRC, ctx, { filename: 'fl-access.js' });
  return { win, calls, store };
}
const count = (w, p) => w.calls.filter(c => c.path === p).length;

async function main() {
  section('1. flMe.read: one request per session token; a failure is not kept; 404 (not deployed) is an answer');
  {
    let status = 200;
    const w = makeWorld({ '/api/me': () => ({ status, body: status === 200 ? { user_id: 'u1', role: 'owner', tenant_id: 't1', entity_codes: ['RIV_A'] } : { detail: 'x' } }) });
    const a = await w.win.flMe.read(), b = await w.win.flMe.read();
    eq([a.ok, a.status, a.data.role], [true, 200, 'owner'], 'the answer is status-carrying');
    ok(a === b, 'two callers share one answer');
    eq(count(w, '/api/me'), 1, 'one request');
    w.win.flMe.forget(); status = 500;
    const c = await w.win.flMe.read();
    eq([c.ok, c.status], [false, 500], 'a 500 is passed on as it is');
    await w.win.flMe.read();
    eq(count(w, '/api/me'), 3, 'and not kept: the next read asks again');
    w.win.flMe.forget(); status = 404;
    await w.win.flMe.read(); await w.win.flMe.read();
    eq(count(w, '/api/me'), 4, 'a 404 is kept for the token (the route is not there)');
    w.store.set('fl_auth_token', 'tok-2');
    await w.win.flMe.read();
    eq(count(w, '/api/me'), 5, 'a new session token asks again');
    w.store.delete('fl_auth_token');
    const d = await w.win.flMe.read();
    eq([d.ok, d.status], [false, 0], 'signed out: status 0, no request');
    eq(count(w, '/api/me'), 5, 'nothing was sent');
  }

  section('2. flConnections.get: every outside link, each answered on its own');
  {
    const w = makeWorld({
      '/api/oauth/google/status': { status: 409, body: { detail: 'not connected' } },
      '/api/sms/telephony': { status: 403, body: { detail: 'Text-TARS is not active' } },
      '/api/sms/numbers': { status: 403, body: { detail: 'Text-TARS is not active' } },
      '/plaid/items': () => 'throw',
      '/api/entitlements': { status: 200, body: { features: [] } },
    });
    const r = await w.win.flConnections.get();
    eq(Object.keys(r).sort(), ['bank', 'entitlements', 'google', 'numbers', 'telephony'], 'one part per link');
    eq([r.google.ok, r.google.status], [false, 409], 'Google not connected is its own answer (409)');
    eq(r.telephony.status, 403, 'the Text-TARS line not turned on (403)');
    eq([r.bank.ok, r.bank.status], [false, 0], 'an unreachable part is status 0, and the rest still answer');
    eq([r.entitlements.ok, r.entitlements.data], [true, { features: [] }], 'entitlements read');
    ok(w.calls.every(c => c.method === 'GET'), 'nothing but reads');
  }

  section('3. fl-access: /api/me decides owner vs member for a person who holds companies; the roster is not asked');
  {
    const w = makeWorld({
      '/api/entities': { status: 200, body: [{ id: 'e1', code: 'RIV_A' }] },
      '/api/me': { status: 200, body: { role: 'owner', tenant_id: 't1', entity_codes: ['RIV_A'] } },
      '/api/team': { status: 200, body: [] },
    }, true);
    const g = await w.win.flAccess.mayCreateNow('more');
    eq([g.ok, g.a.kind, g.a.role, g.a.why], [true, 'has', 'owner', 'owner-holds-me'], 'an owner holding companies may add more');
    eq(count(w, '/api/team'), 0, 'the roster was not read for the role');

    const m = makeWorld({
      '/api/entities': { status: 200, body: [{ id: 'e1', code: 'RIV_A' }] },
      '/api/me': { status: 200, body: { role: 'user', tenant_id: 't1', entity_codes: ['RIV_A'] } },
    }, true);
    const gm = await m.win.flAccess.mayCreateNow('more');
    eq([gm.ok, gm.a.role], [false, 'member'], 'a member holding companies may not create one');

    const p = makeWorld({
      '/api/entities': { status: 200, body: [{ id: 'e1', code: 'RIV_A' }] },
      '/api/me': { status: 200, body: { role: 'genesis', tenant_id: null, entity_codes: [] } },
    }, true);
    eq((await p.win.flAccess.mayCreateNow('more')).a.role, 'owner', 'the platform account counts as an owner, as the roster probe had it (400)');
    const pg = makeWorld({
      '/api/entities': { status: 200, body: [{ id: 'e1', code: 'RIV_A' }] },
      '/api/me': { status: 200, body: { role: 'owner', tenant_id: null, is_genesis: true, entity_codes: [] } },
    }, true);
    eq((await pg.win.flAccess.mayCreateNow('more')).a.why, 'owner-holds-me', 'is_genesis with no tenant is the platform account: an owner');
  }

  section('3b. S-1: an owner /api/me names with NO tenant is not trusted as an owner; the roster probe answers (409 -> nothing offered)');
  {
    const w = makeWorld({
      '/api/entities': { status: 200, body: [{ id: 'e1', code: 'RIV_A' }] },
      '/api/me': { status: 200, body: { role: 'owner', tenant_id: null, is_genesis: false, entity_codes: ['RIV_A'] } },
      '/api/team': { status: 409, body: { detail: 'your account has no tenant yet' } },
    }, true);
    const g = await w.win.flAccess.mayCreateNow('more');
    eq([g.ok, g.a.kind, g.a.why], [false, 'unknown', 'role-409'], 'an owner with no account is offered no company create');
    eq(count(w, '/api/team'), 1, 'the roster probe was asked');
    const e = makeWorld({
      '/api/entities': { status: 200, body: [{ id: 'e1', code: 'RIV_A' }] },
      '/api/me': { status: 200, body: { role: 'owner', tenant_id: '', is_genesis: false } },
      '/api/team': { status: 409, body: { detail: 'your account has no tenant yet' } },
    }, true);
    eq((await e.win.flAccess.mayCreateNow('more')).ok, false, 'an empty tenant_id counts as none');
  }

  section('4. fl-access: /api/me not deployed (404), or naming no known role — the roster probe answers, as before');
  {
    const w = makeWorld({
      '/api/entities': { status: 200, body: [{ id: 'e1', code: 'RIV_A' }] },
      '/api/team': { status: 403, body: { detail: 'manager only' } },
    }, true);
    const g = await w.win.flAccess.mayCreateNow('more');
    eq([g.ok, g.a.role, g.a.why], [false, 'member', 'member-holds'], '404 on /api/me: the roster says member');
    eq(count(w, '/api/team'), 1, 'the roster was read');

    const u = makeWorld({
      '/api/entities': { status: 200, body: [{ id: 'e1', code: 'RIV_A' }] },
      '/api/me': { status: 200, body: { role: '', tenant_id: null } },
      '/api/team': { status: 200, body: [] },
    }, true);
    const gu = await u.win.flAccess.mayCreateNow('more');
    eq([gu.ok, gu.a.why], [true, 'owner-holds'], 'an unknown role in /api/me is not trusted; the roster decides');
  }

  section('5. fl-access keeps its own rule for who may create the FIRST company (no /api/me field decides it)');
  {
    const w = makeWorld({
      '/api/entities': { status: 200, body: [] },
      '/api/me': { status: 200, body: { role: 'owner', tenant_id: 't1', entity_codes: [] } },
      '/api/team': { status: 200, body: [{ id: 'u2', email: 'partner@rivergate.test', active: true }] },
      '/api/team/u2/entities': { status: 200, body: { entities: [{ code: 'RIV_B' }] } },
    }, true);
    const a = await w.win.flAccess.read();
    eq([a.kind, a.mayCreate, a.why], ['none', false, 'others-hold'], 'an owner whose list is empty while another person holds companies: none, nothing offered');
    ok(!/edit_codes|can_create|account_has_entities|capabilities/.test(ACCESS_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
       'fl-access reads no who-may-create field from /api/me');
  }

  section('6. the frozen no-access wording is unchanged');
  {
    ok(APP_SRC.indexOf("head:'You don’t have access to any companies yet.'") > -1, 'the heading is exactly as frozen');
    ok(APP_SRC.indexOf("body:'Ask the owner of this account to give you access.'") > -1, 'the body is exactly as frozen');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
