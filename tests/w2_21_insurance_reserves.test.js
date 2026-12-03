'use strict';
/* W2-21 — the Insurance and Reserves & CapEx screens, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_21_insurance_reserves.test.js   (exit code 1 on failure)

   Each tile's own script is lifted out of its HTML and run in a vm context against tests/mini_dom.js,
   with a fake flApi.callX standing for the FL API ({ok, status, data}). Made-up data only (Rivergate).

   RESERVES  signed out shows the sign-in card and calls nothing · real rows with the server's summary
             (set aside, target, short by, per month; rows left out of the totals are named) · a caller
             not cleared for amounts sees "hidden for your role", never $0 · honest states for 403, 500,
             no answer, an empty account, and a summary that is not switched on yet · add sends only what
             was typed (a typed 0 stays, details carry component/installed year/life) · a set-aside amount
             needs its as-of date · edit sends only what changed, clearing sends null, a hidden amount is
             never sent and the field is locked · delete, and its refusal in plain words · renovation
             budgets come from /api/reno-projects (planned/active only; no sample file, no tile-state) ·
             no Calendar link, Margo named, every value escaped (all five characters).
   INSURANCE signed out · rows, details (limits, deductible, agent, notes) open and close · the property
             filter asks the server for that property · add carries notes and details · edit sends only
             what changed and never overwrites an empty premium · premium wording (owner: not entered;
             member with nothing shown: not shown, maybe hidden) · delete refusal words · plain copy (no
             route names, no "RLS") · every value escaped. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function deq(a, b, msg) { eq(JSON.stringify(a), JSON.stringify(b), msg); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

const RES = 'layers/reserves-capex/artifact/index.html';
const INS = 'layers/insurance/artifact/index.html';

function inlineScript(rel, marker) {
  const html = read(rel), re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) { if (m[1].indexOf(marker) >= 0) return m[1]; }
  throw new Error('no inline script with ' + marker + ' in ' + rel);
}
function bodyMarkup(rel) {
  const html = read(rel);
  const start = html.indexOf('<body>') + '<body>'.length;
  return html.slice(start, html.indexOf('<script', start));
}

const NASTY = `<img src=x onerror="go()">'&`;
const PID = 'aaaaaaaa-0000-0000-0000-000000000001';

// One tile in a fake browser. `routes` maps "METHOD /path" to a response or a function(body) -> response.
function boot(rel, marker, opts) {
  opts = opts || {};
  const doc = createDocument(bodyMarkup(rel));
  const calls = [], posted = [];
  const routes = opts.routes || {};
  const win = {
    document: doc,
    console: console,
    confirm: () => (opts.confirm !== undefined ? opts.confirm : true),
    parent: { postMessage: (m) => posted.push(m) },
    addEventListener: () => {},
    flApi: {
      authed: () => opts.authed !== false,
      authExpired: () => false,
      callX: (method, p, body) => {
        calls.push({ method: method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
        let r = routes[method + ' ' + p];
        if (typeof r === 'function') r = r(body);
        return Promise.resolve(r || { ok: false, status: 404, data: { detail: 'Not Found' } });
      },
    },
    flEntities: { list: () => Promise.resolve(opts.entities || [{ code: 'RIVERGATE_ONE', name: 'Rivergate One LLC' }]) },
    flProperties: { list: () => Promise.resolve(opts.props || [{ id: PID, address: '1 Rivergate Way' }]) },
    flMe: { read: () => Promise.resolve(opts.me === undefined ? { ok: true, status: 200, data: { role: 'user', is_genesis: false } } : opts.me) },
  };
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(inlineScript(rel, marker), ctx, { filename: rel });
  return { doc, calls, posted, ctx, win, $: (id) => doc.getElementById(id) };
}
function okr(data) { return { ok: true, status: 200, data: data }; }
function text(el) { return el ? el.textContent : ''; }
function setVal(t, id, v) { t.$(id).value = v; }

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────
const R1 = { id: 'r-1', item: 'Roof fund', kind: 'capex', entity_code: 'RIVERGATE_ONE', property_id: PID,
  target_amount: 12000, funded_amount: 3000, as_of: '2027-01-01', due_date: '2028-01-15',
  details: { component: 'roof' }, notes: 'Quote in spring' };
const R2 = { id: 'r-2', item: NASTY, kind: 'reserve', entity_code: null, property_id: null,
  target_amount: 3000, funded_amount: null, as_of: null, due_date: null, details: null, notes: null };
const SUM = { as_of: '2027-01-15', amounts_visible: true,
  rows: [{ id: 'r-1', shortfall: 9000, monthly_set_aside: 750, due_date: '2028-01-15', due_basis: 'due_date', life_left_yrs: null },
         { id: 'r-2', shortfall: null, monthly_set_aside: null, due_date: null, due_basis: null, life_left_yrs: null }],
  totals: { funded_amount: 3000, target_amount: 15000, shortfall: 9000, monthly_set_aside: 750 },
  excluded: [{ id: 'r-2', item: NASTY, from: 'shortfall', reason: 'no_funded', why: 'no amount set aside entered (type 0 if nothing is set aside yet)' }] };
const RENO = [{ id: 'p1', name: 'Kitchen refresh', status: 'active', budget: 18000 },
  { id: 'p2', name: 'Bath', status: 'planned', budget: null },
  { id: 'p3', name: 'Old porch', status: 'complete', budget: 5000 }];
function resRoutes(over) {
  return Object.assign({
    'GET /api/reserves': okr([R1, R2]),
    'GET /api/reserves/summary': okr(SUM),
    'GET /api/reno-projects': okr(RENO),
  }, over || {});
}

(async function main() {
  // ── RESERVES ──────────────────────────────────────────────────────────────────────────────────
  section('reserves: static');
  const resHtml = read(RES);
  ok(!/onclick=/.test(resHtml), 'reserves: no inline event handlers');
  ok(!/data-open="calendar"|flOpen\('calendar'\)/.test(resHtml), 'reserves: the Calendar link for capex is gone (no projection)');
  ok(!/Brooks/.test(resHtml) && /Ask Margo/.test(resHtml), 'reserves: Margo is named, Brooks is gone');
  ok(!/STUB_RENO_ESTIMATES|reno_estimates|PREVIEW|sample data/.test(resHtml), 'reserves: no sample file, no tile-state carry, no preview banner');
  ok(!/410 Scott|Royall|Skiles|Reynolds|\$22K|\$31K/.test(resHtml), 'reserves: the canned rows and figures are gone');
  ok(/'&#39;'/.test(resHtml), 'reserves: esc() escapes the single quote too');
  ok(!/Brooks/.test(read('layers/reserves-capex/learning/EMPLOYEE.md')) && /Margo/.test(read('layers/reserves-capex/learning/EMPLOYEE.md')), 'reserves: EMPLOYEE.md names Margo');

  section('reserves: signed out');
  let t = boot(RES, 'RESERVES TILE', { authed: false, routes: resRoutes() });
  await settle();
  eq(t.$('rs-auth').style.display, 'block', 'signed out: the sign-in card shows');
  ok(/Sign in to the Command Center/.test(text(t.$('rs-auth'))), 'signed out: plain sign-in words');
  eq(t.calls.length, 0, 'signed out: nothing is asked of the server');

  section('reserves: cleared owner, real rows');
  t = boot(RES, 'RESERVES TILE', { routes: resRoutes() });
  await settle();
  const kp = text(t.$('rs-kpis'));
  ok(/\$3,000/.test(kp) && /\$15,000/.test(kp) && /\$9,000/.test(kp) && /\$750/.test(kp), 'KPIs carry the summary figures (' + kp + ')');
  const rowsHtml = t.$('rs-rows').innerHTML;
  ok(/Roof fund/.test(rowsHtml) && /1 Rivergate Way/.test(rowsHtml), 'rows: item and property address');
  ok(/\$9,000/.test(text(t.$('rs-rows'))) && /\$750/.test(text(t.$('rs-rows'))), 'rows: short by and per month from the summary');
  ok(/as of 2027-01-01/.test(text(t.$('rs-rows'))), 'rows: the set-aside amount carries its as-of date');
  ok(/not entered/.test(text(t.$('rs-rows'))), 'rows: an unknown set-aside amount reads "not entered" for a cleared caller');
  ok(rowsHtml.indexOf('<img') < 0 && rowsHtml.indexOf('&lt;img src=x onerror=') >= 0, 'rows: an item name is escaped, never markup');
  ok(t.doc.querySelectorAll('#rs-rows img').length === 0 && t.doc.querySelectorAll('#rs-excluded img').length === 0, 'no element was built from data');
  ok(/Not counted in the totals/.test(text(t.$('rs-excluded'))) && /no amount set aside entered/.test(text(t.$('rs-excluded'))), 'excluded rows are named with the reason');
  const reno = text(t.$('rs-reno'));
  ok(/Kitchen refresh \$18,000/.test(reno) && /Bath \(budget not entered\)/.test(reno) && !/Old porch/.test(reno), 'reno carry: planned and active projects from /api/reno-projects (' + reno + ')');
  ok(/\$18,000 in 1 budget/.test(reno), 'reno carry: the total counts only budgets entered');
  ok(t.calls.some(c => c.path === '/api/reno-projects'), 'reno carry: reads the projects route');
  t.doc.querySelector('[data-open="maintenance"]').click();
  ok(t.posted.some(m => m.type === 'tcc:open-layer' && m.layer === 'maintenance'), 'cross-tile links open through the shell');

  section('reserves: uncleared member');
  const masked = JSON.parse(JSON.stringify(SUM));
  masked.amounts_visible = false;
  masked.totals.funded_amount = masked.totals.shortfall = masked.totals.monthly_set_aside = null;
  masked.rows.forEach(r => { r.shortfall = null; r.monthly_set_aside = null; });
  masked.excluded = [];
  const R1m = Object.assign({}, R1, { funded_amount: null });
  t = boot(RES, 'RESERVES TILE', { routes: resRoutes({ 'GET /api/reserves': okr([R1m]), 'GET /api/reserves/summary': okr(masked) }) });
  await settle();
  const kpm = text(t.$('rs-kpis'));
  ok((kpm.match(/hidden for your role/g) || []).length === 3 && /\$15,000/.test(kpm), 'masked: set aside, short by and monthly read "hidden for your role"; the target stays');
  ok(!/\$0\b/.test(kpm) && !/\$0\b/.test(text(t.$('rs-rows'))), 'masked: never $0');
  ok(/hidden for your role/.test(text(t.$('rs-rows'))), 'masked: the row says hidden, not "not entered"');
  t.doc.querySelector('[data-edit="r-1"]').click();
  ok(t.$('rs_funded').disabled, 'masked: the set-aside field is locked on edit');
  setVal(t, 'rs_target', '13000');
  t.$('rs-save').click();
  await settle();
  const pm = t.calls.find(c => c.method === 'PATCH');
  deq(pm && pm.body, { target_amount: 13000 }, 'masked edit: only the changed target is sent, never the hidden amount');

  // Fix round 1 (C-1/S-2): with the summary unavailable the tile cannot read amounts_visible, so an
  // empty set-aside amount for a caller not known to be cleared is "not shown", never "not entered",
  // and the field stays locked: typing 0 must never overwrite a real figure the caller cannot see.
  for (const st of [422, 500, 503, 0]) {
    t = boot(RES, 'RESERVES TILE', { routes: resRoutes({ 'GET /api/reserves': okr([R1m]), 'GET /api/reserves/summary': { ok: false, status: st, data: null } }) });
    await settle();
    const rt = text(t.$('rs-rows'));
    ok(/not shown \(not entered, or hidden for your role\)/.test(rt), 'summary ' + st + ', uncleared member: an empty amount reads "not shown (not entered, or hidden for your role)" (' + rt + ')');
    ok(!/\$0\b/.test(rt),'summary ' + st + ', uncleared member: never $0');
    t.doc.querySelector('[data-edit="r-1"]').click();
    ok(t.$('rs_funded').disabled, 'summary ' + st + ', uncleared member: the set-aside field is locked on edit');
    eq(t.$('rs_funded').getAttribute('placeholder'), 'not shown (not entered, or hidden for your role)', 'summary ' + st + ': the locked field says why');
    setVal(t, 'rs_funded', '0');
    setVal(t, 'rs_target', '13000');
    t.$('rs-save').click();
    await settle();
    const pu = t.calls.find(c => c.method === 'PATCH');
    deq(pu && pu.body, { target_amount: 13000 }, 'summary ' + st + ', uncleared member: the set-aside amount is never sent');
  }
  for (const who of [{ role: 'owner', is_genesis: false }, { role: 'user', is_genesis: true }]) {
    t = boot(RES, 'RESERVES TILE', { me: okr(who), routes: resRoutes({ 'GET /api/reserves': okr([R1m]), 'GET /api/reserves/summary': { ok: false, status: 500, data: null } }) });
    await settle();
    ok(/not entered/.test(text(t.$('rs-rows'))) && !/not shown/.test(text(t.$('rs-rows'))), 'summary 500, ' + JSON.stringify(who) + ': an empty amount is simply not entered');
    t.doc.querySelector('[data-edit="r-1"]').click();
    ok(!t.$('rs_funded').disabled, 'summary 500, ' + JSON.stringify(who) + ': the set-aside field is open');
  }
  t = boot(RES, 'RESERVES TILE', { routes: resRoutes({ 'GET /api/reserves': okr([R1, R2]), 'GET /api/reserves/summary': { ok: false, status: 500, data: null } }) });
  await settle();
  ok(/not entered/.test(text(t.$('rs-rows'))) && !/not shown/.test(text(t.$('rs-rows'))), 'summary 500, member shown one amount: cleared, so an empty one is not entered');
  t.doc.querySelector('[data-edit="r-2"]').click();
  ok(!t.$('rs_funded').disabled, 'summary 500, member shown one amount: the field is open');
  t = boot(RES, 'RESERVES TILE', { me: { ok: false, status: 500, data: null }, routes: resRoutes({ 'GET /api/reserves': okr([R1m]), 'GET /api/reserves/summary': { ok: false, status: 422, data: null } }) });
  await settle();
  t.doc.querySelector('[data-edit="r-1"]').click();
  ok(t.$('rs_funded').disabled, 'summary 422 and no /api/me answer: the field stays locked');

  section('reserves: honest failure states');
  for (const [status, words] of [[403, 'not shared with you'], [500, 'server had a problem'], [0, 'Could not reach the server']]) {
    t = boot(RES, 'RESERVES TILE', { routes: resRoutes({ 'GET /api/reserves': { ok: false, status: status, data: null } }) });
    await settle();
    ok(text(t.$('rs-state')).indexOf(words) >= 0, 'list ' + status + ' says "' + words + '" (' + text(t.$('rs-state')) + ')');
    eq(t.$('rs-rows').innerHTML, '', 'list ' + status + ': no rows drawn');
  }
  t = boot(RES, 'RESERVES TILE', { routes: resRoutes({ 'GET /api/reserves': okr([]), 'GET /api/reserves/summary': okr(Object.assign({}, SUM, { rows: [], excluded: [], totals: { funded_amount: null, target_amount: null, shortfall: null, monthly_set_aside: null } })) }) });
  await settle();
  ok(/No reserves or planned replacements yet/.test(text(t.$('rs-state'))), 'empty account: an honest empty state');
  ok(!/\$0\b/.test(text(t.$('rs-kpis'))), 'empty account: unknown totals are a dash, not $0');
  t = boot(RES, 'RESERVES TILE', { routes: resRoutes({ 'GET /api/reserves/summary': { ok: false, status: 422, data: null } }) });
  await settle();
  ok(/not switched on yet/.test(text(t.$('rs-sumnote'))) && /Roof fund/.test(text(t.$('rs-rows'))), 'summary not mounted yet: says so and still lists the rows');

  section('reserves: add');
  t = boot(RES, 'RESERVES TILE', { routes: resRoutes({ 'POST /api/reserves': (b) => ({ ok: true, status: 201, data: Object.assign({ id: 'r-9' }, b) }) }) });
  await settle();
  setVal(t, 'rs_item', 'Water heater');
  setVal(t, 'rs_kind', 'capex');
  setVal(t, 'rs_property', PID);
  setVal(t, 'rs_target', '1,400');
  setVal(t, 'rs_funded', '0');
  t.$('rs-save').click();
  await settle();
  ok(!t.calls.some(c => c.method === 'POST') && /as of/.test(text(t.$('rs-msg'))), 'a set-aside amount without its as-of date is refused before sending');
  setVal(t, 'rs_asof', '2027-01-10');
  setVal(t, 'rs_installed', '2015');
  setVal(t, 'rs_life', '12');
  setVal(t, 'rs_component', 'water heater');
  t.$('rs-save').click();
  await settle();
  const post = t.calls.find(c => c.method === 'POST');
  deq(post && post.body, { item: 'Water heater', kind: 'capex', property_id: PID, target_amount: 1400, funded_amount: 0, as_of: '2027-01-10',
    details: { component: 'water heater', installed_year: 2015, useful_life_yrs: 12 } }, 'add: only typed fields, a typed 0 kept, details carried');
  eq(post && post.path, '/api/reserves', 'add: posts to the reserves route');
  ok(/Saved/.test(text(t.$('rs-msg'))) && t.calls.filter(c => c.path === '/api/reserves' && c.method === 'GET').length === 2, 'add: saved, then the list reloads');
  setVal(t, 'rs_item', 'x'); setVal(t, 'rs_target', '-5');
  t.$('rs-save').click(); await settle();
  ok(/0 or more/.test(text(t.$('rs-msg'))), 'add: a negative amount is refused in plain words');
  setVal(t, 'rs_target', ''); setVal(t, 'rs_installed', '2015.5');
  t.$('rs-save').click(); await settle();
  ok(/whole numbers/.test(text(t.$('rs-msg'))), 'add: a fractional year is refused');

  section('reserves: edit and delete');
  t = boot(RES, 'RESERVES TILE', { routes: resRoutes({
    'PATCH /api/reserves/r-1': (b) => ({ ok: true, status: 200, data: Object.assign({}, R1, b) }),
    'DELETE /api/reserves/r-1': { ok: false, status: 403, data: { detail: 'no' } },
  }) });
  await settle();
  t.doc.querySelector('[data-edit="r-1"]').click();
  eq(t.$('rs_item').value, 'Roof fund', 'edit: the form is filled from the row');
  eq(t.$('rs_funded').value, '3000', 'edit: the set-aside amount is filled for a cleared caller');
  ok(!t.$('rs_funded').disabled, 'edit: the set-aside field is open for a cleared caller');
  eq(t.$('rs-save').textContent, 'Save changes', 'edit: the button says Save changes');
  t.$('rs-save').click(); await settle();
  ok(!t.calls.some(c => c.method === 'PATCH') && /Nothing changed/.test(text(t.$('rs-msg'))), 'edit: nothing changed sends nothing');
  setVal(t, 'rs_notes', '');
  setVal(t, 'rs_life', '25');
  t.$('rs-save').click(); await settle();
  const patch = t.calls.find(c => c.method === 'PATCH');
  deq(patch && patch.body, { notes: null, details: { component: 'roof', useful_life_yrs: 25 } }, 'edit: only changed keys; a cleared note is null; details merged');
  eq(patch && patch.path, '/api/reserves/r-1', 'edit: patches that row');
  t.doc.querySelector('[data-del="r-1"]').click(); await settle();
  ok(t.calls.some(c => c.method === 'DELETE' && c.path === '/api/reserves/r-1'), 'delete: asks the server after the confirm');
  ok(/view this but not change it/.test(text(t.$('rs-msg'))), 'delete 403: plain words');
  t = boot(RES, 'RESERVES TILE', { confirm: false, routes: resRoutes() });
  await settle();
  t.doc.querySelector('[data-del="r-1"]').click(); await settle();
  ok(!t.calls.some(c => c.method === 'DELETE'), 'delete: a declined confirm sends nothing');

  // ── INSURANCE ─────────────────────────────────────────────────────────────────────────────────
  section('insurance: static');
  const insHtml = read(INS);
  ok(!/onclick=/.test(insHtml), 'insurance: no inline event handlers');
  ok(!/\/api\/insurance<|<code>|RLS/.test(insHtml.replace(/<script>[\s\S]*?<\/script>/g, '')), 'insurance: the page copy names no route and no "RLS"');
  ok(/Ask Margo/.test(insHtml), 'insurance: Margo is named');
  ok(!/Mara\b/.test(read('layers/insurance/learning/EMPLOYEE.md')) && /Margo/.test(read('layers/insurance/learning/EMPLOYEE.md')), 'insurance: EMPLOYEE.md names Margo');
  ok(/'&#39;'/.test(insHtml), 'insurance: esc() escapes the single quote too');

  const P1 = { id: 'i-1', carrier: 'Rivergate Mutual', policy_no: 'RM-1', coverage_type: 'property', premium: 1800, renewal_date: '2027-03-01',
    entity_code: 'RIVERGATE_ONE', property_id: PID, details: { limits: 'dwelling $185K', deductible: 2500, agent: NASTY }, notes: 'Wind & hail separate' };
  const P2 = { id: 'i-2', carrier: NASTY, policy_no: null, coverage_type: null, premium: null, renewal_date: null,
    entity_code: null, property_id: null, details: null, notes: null };
  function insRoutes(over) { return Object.assign({ 'GET /api/insurance': okr([P1, P2]) }, over || {}); }

  section('insurance: signed out');
  t = boot(INS, 'INSURANCE TILE', { authed: false, routes: insRoutes() });
  await settle();
  eq(t.$('in-auth').style.display, 'block', 'signed out: the sign-in card shows');
  eq(t.calls.length, 0, 'signed out: nothing is asked of the server');

  section('insurance: rows and details');
  t = boot(INS, 'INSURANCE TILE', { routes: insRoutes() });
  await settle();
  const ih = t.$('in-rows').innerHTML;
  ok(/Rivergate Mutual/.test(ih) && /1 Rivergate Way/.test(ih) && /\$1,800/.test(text(t.$('in-rows'))), 'rows: carrier, property and premium');
  ok(ih.indexOf('<img') < 0, 'rows: a carrier name is escaped');
  ok(/not entered/.test(text(t.$('in-rows'))), 'premium: with a premium shown, an empty one reads "not entered"');
  ok(!/Limits:/.test(text(t.$('in-rows'))), 'details start closed');
  t.doc.querySelector('[data-details="i-1"]').click();
  const det = text(t.$('in-rows'));
  ok(/Limits: dwelling \$185K/.test(det) && /Deductible: \$2,500/.test(det) && /Notes: Wind & hail separate/.test(det), 'details show limits, deductible and notes (' + det.slice(0, 160) + ')');
  ok(t.$('in-rows').innerHTML.indexOf('<img') < 0 && det.indexOf(NASTY) >= 0, 'details: the agent is shown as text, escaped');
  ok(/Hide details/.test(text(t.$('in-rows'))), 'details: the button now says Hide details');
  t.doc.querySelector('[data-details="i-1"]').click();
  ok(!/Limits:/.test(text(t.$('in-rows'))), 'details close again');

  section('insurance: premium wording by role');
  t = boot(INS, 'INSURANCE TILE', { routes: insRoutes({ 'GET /api/insurance': okr([P2]) }) });
  await settle();
  ok(/hidden for your role/.test(text(t.$('in-rows'))) && !/\$0\b/.test(text(t.$('in-kpis'))), 'member with no premium shown: says it may be hidden, never $0');
  t = boot(INS, 'INSURANCE TILE', { me: okr({ role: 'owner', is_genesis: false }), routes: insRoutes({ 'GET /api/insurance': okr([P2]) }) });
  await settle();
  ok(/not entered/.test(text(t.$('in-rows'))) && !/hidden/.test(text(t.$('in-rows'))), 'owner: an empty premium is simply not entered');

  section('insurance: property filter');
  t = boot(INS, 'INSURANCE TILE', { routes: insRoutes({ ['GET /api/insurance?property_id=' + PID]: okr([P1]) }) });
  await settle();
  ok(/1 Rivergate Way/.test(t.$('in_filter').innerHTML), 'filter lists the account\'s properties');
  t.$('in_filter').value = PID;
  t.$('in_filter').dispatchEvent(new (require('./mini_dom').Event)('change'));
  await settle();
  ok(t.calls.some(c => c.path === '/api/insurance?property_id=' + PID), 'filter asks the server for that property');
  ok(t.doc.querySelectorAll('#in-rows tr').length === 1 && text(t.$('in-rows')).indexOf(NASTY) < 0, 'filter shows only that property\'s policies');
  ok(/for this property/.test(text(t.$('in-kpis'))), 'filter: the count says it is for this property');

  // Fix round 1 (C-4): a slow answer for an earlier choice never overwrites the newer one.
  {
    const PID2 = 'aaaaaaaa-0000-0000-0000-000000000002';
    const P3 = Object.assign({}, P1, { id: 'i-3', carrier: 'Second Street Casualty', property_id: PID2 });
    let releaseA;
    const slowA = new Promise(r => { releaseA = () => r(okr([P1])); });
    t = boot(INS, 'INSURANCE TILE', { props: [{ id: PID, address: '1 Rivergate Way' }, { id: PID2, address: '2 Rivergate Way' }],
      routes: insRoutes({ ['GET /api/insurance?property_id=' + PID]: () => slowA, ['GET /api/insurance?property_id=' + PID2]: okr([P3]) }) });
    await settle();
    const Ev = require('./mini_dom').Event;
    t.$('in_filter').value = PID; t.$('in_filter').dispatchEvent(new Ev('change'));
    await settle();
    t.$('in_filter').value = PID2; t.$('in_filter').dispatchEvent(new Ev('change'));
    await settle();
    releaseA();
    await settle();
    const fr = text(t.$('in-rows'));
    ok(/Second Street Casualty/.test(fr) && !/Rivergate Mutual/.test(fr), 'filter race: the late answer for the earlier property is ignored (' + fr.slice(0, 80) + ')');
    eq(t.doc.querySelectorAll('#in-rows tr').length, 1, 'filter race: only the chosen property\'s policy is listed');
  }

  section('insurance: add and edit');
  t = boot(INS, 'INSURANCE TILE', { routes: insRoutes({
    'POST /api/insurance': (b) => ({ ok: true, status: 201, data: Object.assign({ id: 'i-9' }, b) }),
    'PATCH /api/insurance/i-1': (b) => ({ ok: true, status: 200, data: Object.assign({}, P1, b) }),
    'PATCH /api/insurance/i-2': (b) => ({ ok: true, status: 200, data: Object.assign({}, P2, b) }),
    'DELETE /api/insurance/i-1': { ok: false, status: 403, data: null },
  }) });
  await settle();
  t.$('in-savebtn').click(); await settle();
  ok(/Carrier is required/.test(text(t.$('in-msg'))) && !t.calls.some(c => c.method === 'POST'), 'add: carrier is required');
  setVal(t, 'in_carrier', 'Rivergate Mutual');
  setVal(t, 'in_premium', '0');
  setVal(t, 'in_renewal', '2027-06-01');
  setVal(t, 'in_notes', 'Flood excluded');
  setVal(t, 'in_deductible', '1000');
  t.$('in-savebtn').click(); await settle();
  const ipost = t.calls.find(c => c.method === 'POST');
  deq(ipost && ipost.body, { carrier: 'Rivergate Mutual', premium: 0, renewal_date: '2027-06-01', notes: 'Flood excluded', details: { deductible: 1000 } },
    'add: notes and details carried, a typed 0 premium kept, blanks omitted');
  ok(/Calendar/.test(text(t.$('in-msg'))), 'add: says the renewal shows on the Calendar');

  t.doc.querySelector('[data-edit="i-1"]').click();
  eq(t.$('in_carrier').value, 'Rivergate Mutual', 'edit: the form is filled');
  eq(t.$('in_limits').value, 'dwelling $185K', 'edit: details are filled');
  setVal(t, 'in_notes', 'Wind & hail $5K');
  setVal(t, 'in_limits', '');
  t.$('in-savebtn').click(); await settle();
  const ipatch = t.calls.find(c => c.method === 'PATCH' && c.path === '/api/insurance/i-1');
  deq(ipatch && ipatch.body, { notes: 'Wind & hail $5K', details: { deductible: 2500, agent: NASTY } }, 'edit: only changed keys, details merged with the cleared limit removed');

  t.doc.querySelector('[data-edit="i-2"]').click();
  setVal(t, 'in_coverage', 'liability');
  t.$('in-savebtn').click(); await settle();
  const ipatch2 = t.calls.find(c => c.method === 'PATCH' && c.path === '/api/insurance/i-2');
  deq(ipatch2 && ipatch2.body, { coverage_type: 'liability' }, 'edit: an empty premium that came back empty is never sent');

  // Fix round 1 (C-3): a stored text deductible does not block an edit of anything else.
  {
    const P4 = Object.assign({}, P1, { id: 'i-4', details: { deductible: '1% wind/hail', limits: 'dwelling $185K' } });
    const t4 = boot(INS, 'INSURANCE TILE', { routes: insRoutes({ 'GET /api/insurance': okr([P4]),
      'PATCH /api/insurance/i-4': (b) => ({ ok: true, status: 200, data: Object.assign({}, P4, b) }) }) });
    await settle();
    t4.doc.querySelector('[data-edit="i-4"]').click();
    eq(t4.$('in_deductible').value, '1% wind/hail', 'text deductible: the form shows it');
    setVal(t4, 'in_renewal', '2028-05-01');
    t4.$('in-savebtn').click(); await settle();
    const p4 = t4.calls.find(c => c.method === 'PATCH');
    deq(p4 && p4.body, { renewal_date: '2028-05-01' }, 'text deductible untouched: the renewal change is sent, the deductible kept as stored');
    t4.doc.querySelector('[data-edit="i-4"]').click();
    setVal(t4, 'in_deductible', 'about two grand');
    t4.$('in-savebtn').click(); await settle();
    ok(/Deductible must be a number/.test(text(t4.$('in-msg'))) && t4.calls.filter(c => c.method === 'PATCH').length === 1, 'a deductible the owner changes must still be a number');
  }

  t.doc.querySelector('[data-del="i-1"]').click(); await settle();
  ok(/view this but not change it/.test(text(t.$('in-msg'))), 'delete 403: plain words');

  section('insurance: list failure');
  t = boot(INS, 'INSURANCE TILE', { routes: insRoutes({ 'GET /api/insurance': { ok: false, status: 500, data: null } }) });
  await settle();
  ok(/server had a problem/.test(text(t.$('in-loading'))), 'list 500: says the server had a problem');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(function (e) { console.log('FAIL: threw ' + (e && e.stack || e)); process.exit(1); });
