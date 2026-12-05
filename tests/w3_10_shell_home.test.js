#!/usr/bin/env node
/* tests/w3_10_shell_home.test.js — W3-10: the board's home shell.

   The real index.html body, config/*.json, app.js, agents.js, shared/fl-api-market.js, shared/fl-home-market.js,
   shared/fl-access.js and shared/fl-brief-router.js run in a vm window over tests/mini_dom.js (the board_shell harness).
   The sign-in service, the Foundation Layer API (answered per path), FLState (per account), flTeam, flWorkOrders,
   flPunchTasks, flCalendar, flConnections and flApprovals are fakes. Made-up data only ("Rivergate", example.test,
   made-up place codes); no network.

   What it proves:
     2. market cards read GET /api/market/indicators: a figure with its date, STALE, the snapshot only on has_data:false,
        FRED without data is "No figure yet" (never "Tap to connect"), an older answer after a newer one is dropped
     3. source chips: buttons, no links; the FL chip opens System; FRED has_data:false reads 'none'; a snapshot-only REV
        figure reads 'snapshot'; DEALCHECK says it is not built
     4. the county is per person (FLState 'market_area'): two accounts in one browser keep their own; nothing saved ->
        no county and geo=US; a change PUTs market_area and asks again for the new place code
     5. the member home: "Your access" names the companies; refused and down have their own words; never for an owner
     6. the field home: demo Field role and a member's own 'board_view' choice; a failing section names only itself
     7. the approval badge: "N to review", hidden at 0 / signed out / without flApprovals, re-read on the event
     8. the lead chip: TARS answers for a lead not hired; a hired lead stays; no roster leaves the layer; the
        Employees tile opens its drill-in once the registry gives it one
     9. the sign-in gate: {mfa_required:true} mounts W3-11's challenge and writes the session only after onDone

   Plain node:   node tests/w3_10_shell_home.test.js      (exit 1 on any failure) */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');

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
const tileText = (b, id) => { const el = b.doc.getElementById('tile-' + id); return el ? el.textContent : ''; };
const tileHtml = (b, id) => { const el = b.doc.getElementById('tile-' + id); return el ? el.innerHTML : ''; };
const marketCalls = (b) => b.calls.filter((c) => c.indexOf('GET /api/market/indicators') === 0);
const chip = (b, tag) => b.home.querySelector('[data-srcinfo="' + tag + '"]');
function click(b, el) { el.dispatchEvent(new Event('click', { bubbles: true })); }
function setSelect(b, sel, value) { sel.value = value; if (sel.onchange) sel.onchange(); }

(async () => {
  section('2. market cards read the market API');
  {
    const saved = { 'u-owner': { market_area: { v: 1, state: 'TX', county: 'rivergate', fips: '48999' } } };
    const b = await makeBoard(Object.assign(OWNER(), { server: saved, api: table({
      '/api/market/indicators?geo=48999': indicators('48999', [
        ind('FRED:DGS10', 'US', { value: 4.21, observation_date: '2026-12-03' }),
        ind('FRED:MORTGAGE30US', 'US', { value: 6.71, stale: true, observation_date: '2026-10-02' }),
        ind('REV:cap_rate', '48999', { has_data: false, value: null, source: 'manual', source_type: 'manual' }),
        ind('ACS:rental_vacancy', '48999', { value: 8.4, source: 'census_acs5', source_period: '2020-2024', observation_date: '2024-12-31', check_status: 'suspect' }),
        ind('ACS:total_vacancy', '48999', { value: 19.2, source: 'census_acs5', source_period: '2020-2024', observation_date: '2024-12-31' })]) }) }));
    ok(/4\.21%/.test(tileText(b, 'treasury-10y')) && /as of Dec 3, 2026/.test(tileText(b, 'treasury-10y')), 'an API figure renders with its date: ' + tileText(b, 'treasury-10y'));
    ok(/STALE/.test(tileText(b, 'mortgage-30y')) && /6\.71%/.test(tileText(b, 'mortgage-30y')), 'stale:true renders the STALE badge');
    ok(!/STALE/.test(tileText(b, 'treasury-10y')), 'a current figure has no STALE badge');
    ok(/6\.1%/.test(tileText(b, 'cap-rate')) && /snapshot · May 2, 2026/.test(tileText(b, 'cap-rate')), 'has_data:false + a snapshot renders the snapshot label: ' + tileText(b, 'cap-rate'));
    ok(/check flagged/.test(tileText(b, 'rental-vacancy')) && /Census 5-year survey, 2020-2024/.test(tileText(b, 'rental-vacancy')), 'a suspect figure says "check flagged" and its survey period');
    ok(/\+10\.8pp/.test(tileText(b, 'census-rev-gap')) && /Census, same survey/.test(tileText(b, 'census-rev-gap')), 'the gap from one survey: ' + tileText(b, 'census-rev-gap'));
    eq(marketCalls(b)[0], 'GET /api/market/indicators?geo=48999', 'the saved county\'s place code is asked for');
    ok(!b.calls.some((c) => /FRED_LATEST|DEALCHECK/.test(c)), 'no FRED file is fetched');
    ok(!/Tap to connect/.test(b.home.innerHTML), 'no "Tap to connect" anywhere');

    const b2 = await makeBoard(Object.assign(OWNER(), { api: table({
      '/api/market/indicators?geo=US': indicators('US', [ind('FRED:DGS10', 'US', { has_data: false, value: null }), ind('FRED:MORTGAGE30US', 'US', { has_data: false, value: null })]) }) }));
    ok(/No figure yet/.test(tileText(b2, 'treasury-10y')) && !/Tap to connect/.test(tileText(b2, 'treasury-10y')), 'FRED with no data: "No figure yet", never "Tap to connect"');
    ok(!/mtag/.test(tileHtml(b2, 'treasury-10y')), 'no calm tag next to a dash (PG12)');

    // an older answer arriving after a newer one is dropped
    const pend = [];
    const b3 = await makeBoard(Object.assign(OWNER(), { api: table({
      '/api/market/indicators?geo=US': () => new Promise((res) => pend.push(res)) }) }));
    pend.length = 0;
    const first = b3.win.TCC.loadMarket(), second = b3.win.TCC.loadMarket();
    eq(pend.length, 2, 'two asks out');
    pend[1](indicators('US', [ind('FRED:DGS10', 'US', { value: 3.33 })]));
    await second; await settle(10);
    pend[0](indicators('US', [ind('FRED:DGS10', 'US', { value: 9.99 })]));
    await first; await settle(10);
    ok(/3\.33%/.test(tileText(b3, 'treasury-10y')) && !/9\.99/.test(tileText(b3, 'treasury-10y')), 'the older answer is dropped: ' + tileText(b3, 'treasury-10y'));

    const out = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' } });
    ok(/Sign in to see market figures/.test(tileText(out, 'treasury-10y')), 'signed out: the market cards say to sign in');
    eq(marketCalls(out).length, 0, 'signed out: nothing is asked');
  }

  section('3. source chips explain where each figure comes from');
  {
    const b = await makeBoard(Object.assign(OWNER(), { server: { 'u-owner': { market_area: { v: 1, state: 'TX', county: 'rivergate', fips: '48999' } } },
      api: table({ '/api/dashboard/scoped': { ok: true, status: 200, data: { generated_at: new Date().toISOString(), capital_rules: {} } },
        '/api/market/indicators?geo=48999': indicators('48999', [ind('FRED:DGS10', 'US', { has_data: false, value: null }),
          ind('FRED:MORTGAGE30US', 'US', { has_data: false, value: null }), ind('REV:cap_rate', '48999', { has_data: false, value: null }),
          ind('ACS:total_vacancy', '48999', { has_data: false, value: null }), ind('ACS:rental_vacancy', '48999', { value: 8 , source: 'census_acs5', source_period: '2020-2024' })]) }) }));
    const srcs = b.home.querySelectorAll('.grp-srcs');
    let html = ''; srcs.forEach((e) => { html += e.innerHTML; });
    ok(srcs.length > 0 && !/href/i.test(html) && !/http/i.test(html), 'no link and no address inside the chips');
    ok(chip(b, 'FRED').tagName === 'BUTTON', 'a chip is a button');
    eq(chip(b, 'FRED').getAttribute('data-state'), 'none', 'FRED with has_data:false reads none');
    eq(chip(b, 'REV').getAttribute('data-state'), 'snapshot', 'a snapshot-only REV figure reads snapshot');
    eq(chip(b, 'CEN').getAttribute('data-state'), 'live', 'an API Census figure reads live');
    eq(chip(b, 'FL').getAttribute('data-state'), 'live', 'FL answered: live');
    const dc = chip(b, 'DEALCHECK');
    ok(dc && /DealCheck import is not built/.test(dc.getAttribute('title')), 'the DealCheck chip says it is not built');
    click(b, chip(b, 'FRED'));
    const card = b.doc.getElementById('setup-modal-card');
    ok(/nothing for you to connect/.test(card.textContent), 'the FRED panel says who keeps it up');
    ok(/Market catalog/.test(card.textContent), 'and offers the Market catalog');
    click(b, chip(b, 'FL'));
    click(b, b.doc.getElementById('setup-modal-card').querySelector('[data-act=open]'));
    const fr = b.doc.getElementById('drill-iframe');
    ok(fr && /layers\/system\//.test(fr.getAttribute('src')), 'the FL chip opens the System tile');

    // a Census figure on the REV-tagged all-homes card is credited to Census (review C-4)
    const cb = await makeBoard(Object.assign(OWNER(), { server: { 'u-owner': { market_area: { v: 1, state: 'TX', county: 'rivergate', fips: '48999' } } },
      api: table({ '/api/market/indicators?geo=48999': indicators('48999', [ind('REV:cap_rate', '48999', { has_data: false, value: null }),
        ind('ACS:total_vacancy', '48999', { value: 19.2, source: 'census_acs5', source_period: '2020-2024' })]) }) }));
    const vh = tileHtml(cb, 'vacancy-all');
    ok(/srcpill src-cen">CEN</.test(vh) && !/>REV</.test(vh), 'the card pill names CEN, where its figure came from');
    eq(chip(cb, 'REV').getAttribute('data-state'), 'snapshot', 'the REV chip is not turned live by a Census figure');
    eq(chip(cb, 'CEN').getAttribute('data-state'), 'live', 'the CEN chip is');
  }

  section('4. the county is per person');
  {
    const shared = new FakeStorage({});
    const server = {}, puts = [];
    const mk = (sub, email) => makeBoard(Object.assign(OWNER(sub, email), { localStorage: shared, server, puts, api: table({}) }));
    const a = await mk('u-a', 'a.rivergate@example.test');
    eq(marketCalls(a)[0], 'GET /api/market/indicators?geo=US', 'nothing saved -> the national ask (geo=US)');
    eq(a.doc.getElementById('county-picker').value, '', 'nothing saved -> no county is selected');
    ok(/Pick your county to see local figures/.test(tileText(a, 'cap-rate')), 'a local card asks for a county');
    setSelect(a, a.doc.getElementById('county-picker'), 'stonebrook');
    await wait();
    const last = puts[puts.length - 1];
    eq(last && [last.acct, last.key, last.value], ['u-a', 'market_area', { v: 1, state: 'TX', county: 'stonebrook', fips: '48997' }], 'a change PUTs market_area for this person');
    eq(marketCalls(a).pop(), 'GET /api/market/indicators?geo=48997', 'and asks again for the new place code');
    const bb = await mk('u-b', 'b.rivergate@example.test');
    eq(bb.doc.getElementById('county-picker').value, '', 'a second account in the same browser does not get the first one\'s county');
    setSelect(bb, bb.doc.getElementById('county-picker'), 'rivergate');
    await wait();
    const a2 = await mk('u-a', 'a.rivergate@example.test');
    eq(a2.doc.getElementById('county-picker').value, 'stonebrook', 'the first account keeps its own county');
    eq(marketCalls(a2)[marketCalls(a2).length - 1], 'GET /api/market/indicators?geo=48997', 'and its figures are asked for its place code');
    const notListed = await makeBoard(Object.assign(OWNER('u-c'), { server: { 'u-c': { market_area: { v: 1, state: 'TX', county: 'far-county', fips: '48001' } } }, api: table({}) }));
    ok(/no market snapshot yet/.test(notListed.doc.getElementById('county-picker').innerHTML), 'a saved county outside the snapshots is kept and labelled');
    ok(/No market snapshot for your area yet/.test(notListed.doc.getElementById('market-area-note').textContent), 'and the note says so');
    eq(marketCalls(notListed).pop(), 'GET /api/market/indicators?geo=48001', 'its figures are still asked for by its place code');

    // a saved browser copy binds the picker before the snapshots land; when they do, the full list appears (review C-2)
    let open; const snapGate = new Promise((r) => { open = r; });
    const late = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, snapGate,
      storage: { fl_explored: 'true', 'fl_market_area_v1::anon': JSON.stringify({ v: 1, state: 'TX', county: 'rivergate', fips: '48999' }) } });
    ok(/no market snapshot yet/.test(late.doc.getElementById('county-picker').innerHTML), 'before the snapshots land: only the saved county');
    open(); await wait();
    const lp = late.doc.getElementById('county-picker');
    const vals = []; lp.querySelectorAll('option').forEach((o) => vals.push(o.getAttribute('value')));
    eq(vals, ['', 'rivergate', 'stonebrook'], 'after they land: every county is offered');
    eq(lp.value, 'rivergate', 'the saved county stays picked');
    ok(!/no market snapshot yet/.test(lp.innerHTML), 'the saved county is no longer labelled as missing');
    eq(late.doc.getElementById('market-area-note').textContent, '', 'and the note is cleared');
  }

  section('5. the member home');
  {
    const member = (teamMe) => makeBoard(Object.assign(OWNER('u-m', 'member@example.test'), { api: table({
      '/api/me': { ok: true, status: 200, data: { role: 'user', entity_codes: ['RIVERGATE_HOLD', 'STONE_OPS'] } },
      '/api/team/me': teamMe }) }));
    const m = await member({ ok: true, status: 200, data: { entities: [
      { code: 'RIVERGATE_HOLD', name: 'Rivergate Holdings LLC (SAMPLE)', level: 'edit', active: true },
      { code: 'STONE_OPS', name: 'Stonebrook Ops LLC (SAMPLE)', level: 'view', active: true }], cleared_for: [] } });
    const strip = m.doc.getElementById('member-access');
    ok(!!strip && /Rivergate Holdings LLC/.test(strip.textContent) && /Stonebrook Ops LLC/.test(strip.textContent), 'both companies are named');
    ok(/view and edit/.test(strip.textContent) && /the owner manages access/.test(strip.textContent), 'with their level and who manages access');
    ok(!m.doc.getElementById('tars-firstrun'), 'no setup entry');
    ok(m.home.querySelectorAll('section.grp').length > 3, 'the member keeps the lassos');
    ok(!!m.doc.getElementById('board-view-field'), 'a "Switch to field view" link');
    const r = await member({ ok: false, status: 403, data: null });
    ok(/isn’t shared with this sign-in/.test(r.doc.getElementById('member-access').textContent), '403: the refused words, not an empty strip');
    const d = await member({ ok: false, status: 0, data: null });
    ok(/Couldn’t read which companies/.test(d.doc.getElementById('member-access').textContent), '0: the down words');
    const o = await makeBoard(Object.assign(OWNER(), { api: table({}) }));
    ok(!o.doc.getElementById('member-access'), 'an owner never sees the strip');
  }

  section('6. the field home');
  {
    const f = await makeBoard({ session: { name: 'Field user', role: 'field', scope: 'maintenance', demo: true, tenant: 'demo' } });
    eq(['field-wo', 'field-punch', 'field-cal', 'field-tt'].map((id) => !!f.doc.getElementById(id)), [true, true, true, true], 'three sections plus the Text TARS card');
    eq(f.home.querySelectorAll('.grp').length, 0, 'no lasso sections');
    eq(f.doc.getElementById('tars-btn').style.display, 'none', 'no TARS button');
    ok(/Sign in to see your work orders/.test(f.doc.getElementById('field-wo').textContent), 'signed out: each section says so');

    const t = day(0) + 'T15:00:00';
    const mf = await makeBoard(Object.assign(OWNER('u-f', 'field.member@example.test'), {
      server: { 'u-f': { board_view: { v: 1, mode: 'field' } } },
      api: table({
        '/api/me': { ok: true, status: 200, data: { role: 'user', entity_codes: ['RIVERGATE_HOLD'] } },
        '/api/team/me': { ok: true, status: 200, data: { entities: [] } },
        '/api/work-orders': { ok: true, status: 200, data: [
          { status: 'open', priority: 'urgent', due: day(3), details: { summary: 'Leaking water heater, unit 2' } },
          { status: 'awaiting_vendor', details: { issue: 'Gate motor' } }, { status: 'done', details: { summary: 'Closed job' } }] },
        '/api/punch-tasks?status=open': { ok: false, status: 500, data: null },
        '/api/calendar/events': { ok: true, status: 200, data: [{ summary: 'Walkthrough at Rivergate', start_at: t }, { summary: 'Next week', start_at: day(7) + 'T15:00:00' }] },
        '/api/connections/status': { ok: true, status: 200, data: { text_tars: { available: true, entitled: true, configured: false } } } }) }));
    ok(!!mf.doc.getElementById('field-home'), 'a member whose own view choice says field gets the field home');
    ok(!!mf.doc.getElementById('board-view-full'), 'with a "Full board" toggle back');
    const wo = mf.doc.getElementById('field-wo').textContent;
    ok(/Leaking water heater/.test(wo) && /Gate motor/.test(wo) && !/Closed job/.test(wo), 'open work orders only');
    ok(/urgent priority · due \S/.test(wo), 'a work order shows its due date (the API field is `due`): ' + wo);
    ok(/Couldn’t read your punch tasks/.test(mf.doc.getElementById('field-punch').textContent), 'a failing punch read names its own section');
    ok(!/Couldn’t read/.test(mf.doc.getElementById('field-wo').textContent + mf.doc.getElementById('field-cal').textContent), '...and only that one');
    const cal = mf.doc.getElementById('field-cal').textContent;
    ok(/Walkthrough at Rivergate/.test(cal) && !/Next week/.test(cal), 'today\'s appointments only');
    ok(/number isn’t set up yet/.test(mf.doc.getElementById('field-tt').textContent) && /Nothing is sent/.test(mf.doc.getElementById('field-tt').textContent), 'the Text TARS card states the line and sends nothing');
    ok(!mf.calls.some((c) => /^POST/.test(c)), 'nothing is sent from the field home');
    click(mf, mf.doc.getElementById('field-wo').querySelector('[data-field-open]'));
    ok(/layers\/maintenance\//.test((mf.doc.getElementById('drill-iframe') || { getAttribute: () => '' }).getAttribute('src')), 'a row opens its tile');
    click(mf, mf.doc.getElementById('board-view-full'));
    await wait();
    ok(!mf.doc.getElementById('field-home') && mf.home.querySelectorAll('section.grp').length > 3, 'the toggle goes back to the full board');
    eq(mf.server['u-f'].board_view, { v: 1, mode: 'full' }, 'and the choice is saved for this person');
  }

  section('7. the approval badge');
  {
    let reads = 0, answer = { ok: true, status: 200, total: 3, ai: 2, calendar: 1, by_employee: { scout: 2 } };
    const A = { summary: () => { reads++; return Promise.resolve(answer); } };
    const b = await makeBoard(Object.assign(OWNER(), { approvals: A, api: table({}) }));
    const btn = b.doc.getElementById('approvals-btn');
    ok(btn && !btn.hidden && /3 to review/.test(btn.textContent), 'total 3 shows the button with 3');
    ok(/3 to review/.test(b.doc.getElementById('appr-tile-employees').textContent), 'mirrored on the Employees card');
    const se = b.home.querySelector('[data-appr-emp="scout"]');
    ok(se && /2 to review/.test(se.textContent), 'and on the Market lasso\'s employee strip');
    const before = reads;
    b.win.dispatchEvent(new CustomEvent('tcc:approvals-changed', {}));
    await settle(10);
    eq(reads - before, 1, 'the event triggers one re-read');
    answer = { ok: false, status: 403, total: 0 };
    b.win.dispatchEvent(new CustomEvent('tcc:approvals-changed', {}));
    await settle(10);
    ok(b.doc.getElementById('approvals-btn').hidden && !/\d/.test(b.doc.getElementById('approvals-btn').textContent), 'a refused answer leaves no stale number');
    answer = { ok: true, status: 200, total: 0, by_employee: {} };
    b.win.dispatchEvent(new CustomEvent('tcc:approvals-changed', {}));
    await settle(10);
    ok(b.doc.getElementById('approvals-btn').hidden, '0 shows no button');
    const none = await makeBoard(Object.assign(OWNER(), { api: table({}) }));
    ok(none.doc.getElementById('approvals-btn').hidden, 'no flApprovals: no button');
    const out = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' }, approvals: A });
    ok(out.doc.getElementById('approvals-btn').hidden, 'signed out: no button');
    // the real W3-08 file (load(): counts per employee)
    const real = await makeBoard(Object.assign(OWNER(), { extraScripts: [], beforeScripts: (w) => vm.runInContext(read('shared/fl-approvals.js'), vm.createContext(w)),
      api: table({ '/api/ai/pending': { ok: true, status: 200, data: [{ id: 1, status: 'pending', employee_key: 'reed', tool: 'propose_admin_record', created_at: '2026-12-01T00:00:00Z' }] },
        '/api/calendar/pending': { ok: true, status: 200, data: [{ id: 2, status: 'pending', created_at: '2026-12-02T00:00:00Z' }] } }) }));
    ok(/2 to review/.test(real.doc.getElementById('approvals-btn').textContent), 'with W3-08\'s own flApprovals: ' + real.doc.getElementById('approvals-btn').textContent);
    // W3-INT fix RB-2: one queue unreadable -> the count is a floor and says so
    const part = await makeBoard(Object.assign(OWNER(), { extraScripts: [], beforeScripts: (w) => vm.runInContext(read('shared/fl-approvals.js'), vm.createContext(w)),
      api: table({ '/api/ai/pending': { ok: false, status: 500, data: null },
        '/api/calendar/pending': { ok: true, status: 200, data: [{ id: 2, status: 'pending', created_at: '2026-12-02T00:00:00Z' }] } }) }));
    const pb = part.doc.getElementById('approvals-btn');
    eq(pb.textContent, '1+ to review', 'a partial read shows the count as a floor');
    ok(/^At least 1 .*could not be read/.test(pb.getAttribute('aria-label') || ''), 'and the label says some drafts could not be read: ' + pb.getAttribute('aria-label'));
    eq(part.doc.getElementById('appr-tile-employees').textContent, '1+ to review', 'the Employees card says the same');
    ok(!/\+/.test(real.doc.getElementById('approvals-btn').textContent), 'a full read has no marker');
  }

  section('8. the lead chip and the Employees opener');
  {
    const roster = (hired) => ({ ok: true, status: 200, data: [{ key: 'scout', hired, always_on: false }, { key: 'tars', hired: true, always_on: true }] });
    const finder = REGISTRY.layers.find((l) => l.id === 'deal-finder');
    const un = await makeBoard(Object.assign(OWNER(), { api: table({ '/api/ai/employees': roster(false) }) }));
    const c1 = un.win.TCC.chipLayer(finder);
    eq([c1.employee.name, c1.employee.avatar], ['TARS', 'T'], 'an unhired Scout: the Deal Finder chip is TARS');
    ok(/answering for Scout \(not hired\)/.test(c1.employee.role), 'and says who it answers for');
    eq(finder.employee.name, 'Scout', 'the registry layer itself is unchanged');
    ok(/Scout not hired — TARS answers for this area/.test(un.home.textContent), 'the lasso strip says TARS answers');
    click(un, un.home.querySelector('[data-tile="deal-finder"]'));
    ok(/Ask TARS/.test(un.doc.getElementById('panel').textContent), 'the opened tile\'s chip reads "Ask TARS"');
    const hi = await makeBoard(Object.assign(OWNER(), { api: table({ '/api/ai/employees': roster(true) }) }));
    const c2 = hi.win.TCC.chipLayer(finder);
    ok(c2.employee.name === 'Scout' && /advisor, proposes only \(you approve\)/.test(c2.employee.role), 'a hired Scout keeps the chip, as an advisor');
    ok(/Scout hired · proposes, you approve/.test(hi.home.textContent), 'the lasso strip says so');
    const no = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' } });
    ok(no.win.TCC.chipLayer(finder) === finder, 'no roster read: the layer is unchanged');
    const dd = await makeBoard(Object.assign(OWNER(), { api: table({}), registry: (r) => { r.layers.find((l) => l.id === 'employees').drilldown = './layers/employees/artifact/index.html'; } }));
    click(dd, dd.home.querySelector('[data-tile="employees"]'));
    const fr = dd.doc.getElementById('drill-iframe');
    ok(fr && /layers\/employees\/artifact\/index\.html/.test(fr.getAttribute('src')), 'with a drilldown the Employees tile opens its drill-in');
    // W3-INT set the drilldown in config/layers.json; the fallback is pinned by taking it away again.
    const nd = await makeBoard(Object.assign(OWNER(), { api: table({}), registry: (r) => { r.layers.find((l) => l.id === 'employees').drilldown = null; } }));
    click(nd, nd.home.querySelector('[data-tile="employees"]'));
    ok(!nd.doc.getElementById('drill-iframe') && /Employees/.test(nd.doc.getElementById('setup-modal-card').textContent), 'without one it opens the Employees manager');
  }

  section('9. the sign-in gate hooks (W3-11)');
  {
    let mounted = null;
    const g = await makeBoard({ flAuth: {
      signIn: () => Promise.resolve({ mfa_required: true, factor_id: 'f-1' }),
      // W3-11's challenge stores the verified (aal2) token itself, then calls onDone
      mountMfaChallenge: (host, o) => { mounted = { host, o }; },
      openSecurity() {} } });
    const gate = g.doc.getElementById('login-gate');
    ok(!!gate, 'no session -> the sign-in form');
    gate.querySelector('#gate-email').value = 'mfa.rivergate@example.test';
    gate.querySelector('#gate-pass').value = 'not-a-real-password';
    click(g, gate.querySelector('#gate-signin'));
    await settle(10);
    ok(!!mounted && typeof mounted.o.onDone === 'function', 'mfa_required mounts the challenge');
    eq(g.win.localStorage.getItem('tcc_session'), null, 'the session is not written before the code');
    ok(!!g.doc.getElementById('login-gate'), 'the form stays up');
    g.win.localStorage.setItem('fl_auth_token', jwt('u-mfa', 'mfa.rivergate@example.test'));
    g.win.localStorage.setItem('fl_auth_email', 'mfa.rivergate@example.test');
    mounted.o.onDone({});
    await settle(10);
    ok(/mfa\.rivergate@example\.test/.test(g.win.localStorage.getItem('tcc_session') || ''), 'onDone writes the session');
    ok(!g.doc.getElementById('login-gate'), 'and the board opens');

    const h = await makeBoard({ flAuth: { signIn: () => { h.win.localStorage.setItem('fl_auth_token', jwt('u-p', 'plain.rivergate@example.test')); h.win.localStorage.setItem('fl_auth_email', 'plain.rivergate@example.test'); return Promise.resolve({ ok: true }); } } });
    const gate2 = h.doc.getElementById('login-gate');
    gate2.querySelector('#gate-email').value = 'plain.rivergate@example.test';
    gate2.querySelector('#gate-pass').value = 'not-a-real-password';
    click(h, gate2.querySelector('#gate-signin'));
    await settle(10);
    ok(/plain\.rivergate@example\.test/.test(h.win.localStorage.getItem('tcc_session') || ''), 'without the hook, sign-in behaves as before');

    const s = await makeBoard(Object.assign(OWNER(), { api: table({}), flAuth: { openSecurity() { s.opened = (s.opened || 0) + 1; } } }));
    const sec = s.doc.querySelector('[data-id-act="security"]');
    ok(!!sec, 'a Security button when flAuth.openSecurity exists');
    const n = await makeBoard(Object.assign(OWNER(), { api: table({}) }));
    ok(!n.doc.querySelector('[data-id-act="security"]'), 'none without it');
  }

  section('10. the page');
  {
    const html = read('index.html');
    const order = ['shared/fl-api-market.js', 'shared/fl-home-market.js', 'shared/fl-api-punch.js', 'shared/fl-api-calendar.js', 'shared/fl-approvals.js', 'app.js']
      .map((f) => html.indexOf('src="' + f + '?v='));
    ok(order.every((i) => i > 0) && order.slice(0, 5).every((i) => i < order[5]), 'the home page loads the five helpers before app.js');
    ok(/'\.\/shared\/fl-home-market\.js'/.test(read('sw.js')), 'sw.js precaches the new helper');
  }

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH', e && e.stack || e); process.exit(1); });
