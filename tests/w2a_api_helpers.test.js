'use strict';
/* Wave 2a integration — the shared API helpers three tiles asked for, all on the one authed path (callX):
     flTeam.me / flTeam.rename / the optional name on flTeam.invite     (W2-31)
     flDocuments.update / search / vocabulary                           (W2-33)
     flConnections.status                                               (W2-30)
   and proof that the helpers that were already there send exactly what they sent before.
   Plain node, no dependencies: shared/fl-api.js runs in a fake window with a fake fetch that records
   every request. Nothing reaches a network. Made-up data only (the fictitious "Rivergate" set).
   Run:  node tests/w2a_api_helpers.test.js   (exit code 1 on failure) */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const API_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const BASE = 'https://api.rivergate.test';

// routes: { 'METHOD /path?query': {status, body} | 'throw' }. Anything not listed answers 200 {}.
function makeWorld(routes, opts) {
  routes = routes || {}; opts = opts || {};
  const store = new Map(opts.signedOut ? [] : [['fl_auth_token', 'tok-1']]);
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
      init = init || {};
      const u = new URL(url);
      const call = { method: init.method || 'GET', origin: u.origin, path: u.pathname + u.search,
                     auth: (init.headers || {}).Authorization || null, hasBody: init.body !== undefined,
                     body: init.body === undefined ? undefined : JSON.parse(init.body) };
      calls.push(call);
      const r = routes[call.method + ' ' + call.path] || { status: 200, body: {} };
      if (r === 'throw') throw new Error('network');
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
  };
  win.window = win;
  vm.runInContext(API_SRC, vm.createContext(win), { filename: 'fl-api.js' });
  return { win, calls };
}
const last = w => w.calls[w.calls.length - 1];

async function main() {
  section('1. flTeam.me: the signed-in person\'s own access');
  {
    const w = makeWorld({ 'GET /api/team/me': { status: 200, body: { companies: [{ code: 'RIV_A', level: 'view' }] } } });
    const r = await w.win.flTeam.me();
    eq([r.ok, r.status, r.data.companies[0].code], [true, 200, 'RIV_A'], 'the answer is status-carrying');
    eq([last(w).method, last(w).path, last(w).origin, last(w).hasBody], ['GET', '/api/team/me', BASE, false], 'one GET /api/team/me, no body');
    eq(last(w).auth, 'Bearer tok-1', 'through the shared authed path (the session token rides along)');
    eq(w.calls.length, 1, 'one request');
    const no = makeWorld({ 'GET /api/team/me': { status: 403, body: { detail: 'texting accounts cannot use team routes' } } });
    const f = await no.win.flTeam.me();
    eq([f.ok, f.status, f.data.detail], [false, 403, 'texting accounts cannot use team routes'], 'a refusal comes back with its status and words');
    const old = makeWorld({ 'GET /api/team/me': { status: 404, body: { detail: 'Not Found' } } });
    eq((await old.win.flTeam.me()).status, 404, 'a server without the route answers 404, passed on as it is');
    const out = makeWorld({}, { signedOut: true });
    const s = await out.win.flTeam.me();
    eq([s.ok, s.status, out.calls.length], [false, 0, 0], 'signed out: status 0 and nothing is sent');
    const down = makeWorld({ 'GET /api/team/me': 'throw' });
    const d = await down.win.flTeam.me();
    eq([d.ok, d.status], [false, 0], 'no answer from the server: status 0, never a throw');
  }

  section('2. flTeam.rename: PATCH /api/team/{id} {full_name}');
  {
    const w = makeWorld({ 'PATCH /api/team/u%2F1': { status: 200, body: { full_name: 'Dana Rivers', previous_full_name: null } } });
    const r = await w.win.flTeam.rename('u/1', 'Dana Rivers');
    eq([last(w).method, last(w).path, last(w).auth], ['PATCH', '/api/team/u%2F1', 'Bearer tok-1'], 'the id is URL-encoded, on the authed path');
    eq(last(w).body, { full_name: 'Dana Rivers' }, 'the body is the name and nothing else');
    eq([r.ok, r.data.full_name], [true, 'Dana Rivers'], 'the server answer comes back');
    await w.win.flTeam.rename('u9', '');
    eq(last(w).body, { full_name: '' }, 'a blank name goes up as blank (the server clears the name)');
    await w.win.flTeam.rename('u9', null);
    eq(last(w).body, { full_name: null }, 'null goes up as null (clear)');
    await w.win.flTeam.rename('u9');
    eq(last(w).body, {}, 'called with no name at all, full_name is not sent, so the server refuses instead of clearing');
    const no = makeWorld({ 'PATCH /api/team/u2': { status: 403, body: { detail: 'only the account owner can rename people' } } });
    const f = await no.win.flTeam.rename('u2', 'Sam Vale');
    eq([f.ok, f.status, f.data.detail], [false, 403, 'only the account owner can rename people'], 'a refusal is passed on');
  }

  section('3. flTeam.invite: the name is optional; without it the request is what it always was');
  {
    const w = makeWorld({});
    await w.win.flTeam.invite('pat@rivergate.test', ['RIV_A'], 'edit');
    eq([last(w).method, last(w).path], ['POST', '/api/team/invite'], 'POST /api/team/invite');
    eq(last(w).body, { email: 'pat@rivergate.test', entity_codes: ['RIV_A'], level: 'edit' }, 'three arguments: exactly the old body, no full_name key');
    await w.win.flTeam.invite('pat@rivergate.test');
    eq(last(w).body, { email: 'pat@rivergate.test', entity_codes: [], level: 'view' }, 'the old defaults stand (no companies, view)');
    await w.win.flTeam.invite('pat@rivergate.test', ['RIV_A', 'RIV_B'], 'view', 'Pat Okafor');
    eq(last(w).body, { email: 'pat@rivergate.test', entity_codes: ['RIV_A', 'RIV_B'], level: 'view', full_name: 'Pat Okafor' }, 'a fourth argument adds full_name');
    for (const blank of ['', null, undefined]) {
      await w.win.flTeam.invite('pat@rivergate.test', ['RIV_A'], 'view', blank);
      ok(!('full_name' in last(w).body), 'a blank name (' + JSON.stringify(blank) + ') sends no full_name');
    }
  }

  section('4. flDocuments.update / search / vocabulary');
  {
    const ID = '0d000000-0000-4000-8000-000000000001';
    const w = makeWorld({
      ['PATCH /api/documents/' + ID]: { status: 200, body: { id: ID, name: 'Lease 2B.pdf', links_removed: 0 } },
      'GET /api/documents/vocabulary': { status: 200, body: { folders: [{ key: 'leases', label: 'Leases' }] } },
      'GET /api/documents/search?q=roof%20%26%20gutter': { status: 200, body: { results: [{ id: ID }] } },
    });
    const u = await w.win.flDocuments.update(ID, { name: 'Lease 2B.pdf' });
    eq([last(w).method, last(w).path, last(w).auth], ['PATCH', '/api/documents/' + ID, 'Bearer tok-1'], 'update is a PATCH on the document, on the authed path');
    eq(last(w).body, { name: 'Lease 2B.pdf' }, 'only the fields handed in are sent');
    eq([u.ok, u.data.name], [true, 'Lease 2B.pdf'], 'the corrected document comes back');
    await w.win.flDocuments.update('a/b?c', { notes: null });
    eq([last(w).path, last(w).body], ['/api/documents/a%2Fb%3Fc', { notes: null }], 'the id is URL-encoded and a null (clear) is kept');
    const clash = makeWorld({ ['PATCH /api/documents/' + ID]: { status: 409, body: { detail: 'this document changed while you were editing it' } } });
    const c = await clash.win.flDocuments.update(ID, { kind: 'lease' });
    eq([c.ok, c.status, c.data.detail], [false, 409, 'this document changed while you were editing it'], 'a 409 is passed on with its words');

    const s = await w.win.flDocuments.search('roof & gutter');
    eq([last(w).method, last(w).path], ['GET', '/api/documents/search?q=roof%20%26%20gutter'], 'the search words are URL-encoded');
    eq([s.ok, s.data.results.length], [true, 1], 'the results come back');
    await w.win.flDocuments.search('lease', { entity_code: 'RIV A', kind: 'lease', category: 'construction', limit: 200 });
    eq(last(w).path, '/api/documents/search?q=lease&entity_code=RIV%20A&kind=lease&category=construction&limit=200', 'the optional narrowing rides along, encoded');
    await w.win.flDocuments.search('x');
    eq(last(w).path, '/api/documents/search?q=x', 'no options: only q');
    const bad = makeWorld({ 'GET /api/documents/search?q=x': { status: 422, body: { detail: 'search needs at least 2 letters or digits' } } });
    const b = await bad.win.flDocuments.search('x');
    eq([b.ok, b.status, b.data.detail], [false, 422, 'search needs at least 2 letters or digits'], 'a search the server will not run comes back with its words');

    const v = await w.win.flDocuments.vocabulary();
    eq([last(w).method, last(w).path, last(w).hasBody], ['GET', '/api/documents/vocabulary', false], 'vocabulary is one GET');
    eq(v.data.folders[0].label, 'Leases', 'the folder map comes back');
    const old = makeWorld({ 'GET /api/documents/vocabulary': { status: 404, body: { detail: 'Not Found' } } });
    eq((await old.win.flDocuments.vocabulary()).status, 404, 'a server without it answers 404, passed on');
  }

  section('5. flConnections.status: one read; get() still asks the older routes');
  {
    const w = makeWorld({ 'GET /api/connections/status': { status: 200, body: { google: { connected: false }, allow_list: { numbers: [{ phone_masked: '***-***-0142' }] } } } });
    const r = await w.win.flConnections.status();
    eq(w.calls.map(c => c.method + ' ' + c.path), ['GET /api/connections/status'], 'exactly one request');
    eq([r.ok, r.status, r.data.google.connected, last(w).auth], [true, 200, false, 'Bearer tok-1'], 'status-carrying, on the authed path');
    const old = makeWorld({ 'GET /api/connections/status': { status: 404, body: { detail: 'Not Found' } } });
    eq((await old.win.flConnections.status()).status, 404, 'a server without the route: 404, passed on');

    const g = makeWorld({});
    const parts = await g.win.flConnections.get();
    eq(g.calls.map(c => c.path).sort(), ['/api/entitlements', '/api/oauth/google/status', '/api/sms/numbers', '/api/sms/telephony', '/plaid/items'], 'get() asks the same five routes as before');
    eq(Object.keys(parts).sort(), ['bank', 'entitlements', 'google', 'numbers', 'telephony'], 'and answers with the same five parts');
  }

  section('6. the helpers that were already there are unchanged');
  {
    const w = makeWorld({});
    await w.win.flTeam.roster();
    eq([last(w).method, last(w).path], ['GET', '/api/team'], 'flTeam.roster');
    await w.win.flTeam.remove('u/1');
    eq([last(w).method, last(w).path], ['DELETE', '/api/team/u%2F1'], 'flTeam.remove');
    await w.win.flTeam.grant('u1', ['RIV_A'], 'edit');
    eq([last(w).path, last(w).body], ['/api/team/u1/entities', { entity_codes: ['RIV_A'], level: 'edit' }], 'flTeam.grant');
    await w.win.flTeam.history({ limit: 20 });
    eq(last(w).path, '/api/team/history?limit=20', 'flTeam.history');
    await w.win.flDocuments.list({ entity_code: 'RIV_A', kind: 'lease' });
    eq(last(w).path, '/api/documents?entity_code=RIV_A&kind=lease', 'flDocuments.list');
    await w.win.flDocuments.del('d1');
    eq([last(w).method, last(w).path], ['DELETE', '/api/documents/d1'], 'flDocuments.del');
    await w.win.flDocuments.link('d1', 'property', 'p1');
    eq([last(w).path, last(w).body], ['/api/documents/d1/links', { target_type: 'property', target_id: 'p1' }], 'flDocuments.link');
    eq(Object.keys(w.win.flTeam).sort(), ['capabilities', 'entities', 'grant', 'grantCapability', 'history', 'invite', 'me', 'remove', 'rename', 'revoke', 'revokeCapability', 'roster'], 'flTeam: the old names plus me and rename');
    eq(Object.keys(w.win.flConnections).sort(), ['get', 'status'], 'flConnections: get plus status');
    ['list', 'upload', 'downloadUrl', 'stepUp', 'downloadUrlSensitive', 'del', 'listLinks', 'link', 'unlink', 'update', 'search', 'vocabulary']
      .forEach(k => ok(typeof w.win.flDocuments[k] === 'function', 'flDocuments.' + k + ' is there'));
  }

  section('7. source: the new helpers use callX');
  {
    ok(/me: function \(\) \{ return callX\('GET', '\/api\/team\/me'\); \}/.test(API_SRC), 'flTeam.me goes through callX');
    ok(/status: function \(\) \{ return callX\('GET', '\/api\/connections\/status'\); \}/.test(API_SRC), 'flConnections.status goes through callX');
    ok(/vocabulary: function \(\) \{ return callX\('GET', '\/api\/documents\/vocabulary'\); \}/.test(API_SRC), 'flDocuments.vocabulary goes through callX');
    // GET /api/me must not answer "who may create": nothing in the helper file reads such an answer.
    ok(!/can_create|who_may_create/.test(API_SRC), 'nothing in the helper file reads a who-may-create answer');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
