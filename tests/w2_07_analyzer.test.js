'use strict';
/* W2-07 — the Deal Analyzer on real data, and the tile settings front door on bespoke pages. Plain node, no
   dependencies, nothing reaches a network. Run:  node tests/w2_07_analyzer.test.js   (exit code 1 on failure)

   The REAL shared/fl-api.js, fl-api-deals.js, fl-deals-list.js, fl-api-portfolio.js and fl-api-reno.js run in a fake
   window with a fake fetch; the Analyzer's own script runs against tests/mini_dom.js. Made-up data only (the
   fictitious "Rivergate" set).

     1. Save this deal (TD-155): typing never creates or changes a deal; the button saves once, with the numbers and
        every box as typed; a refusal is plain words; signed out there is no button; after the save, changes PATCH.
     2. Open by id: ?deal= (and "open this deal" left for the Analyzer) fills the boxes from the deal's own numbers,
        exactly when this page saved them and worked back (with a note) when it did not; opening changes nothing;
        a found deal moves to Analyzing on the first change, a later stage is kept, a bought deal is never rewritten;
        bad links and refusals in plain words.
     3. The server verdict line: GET /api/deals/{id}/underwrite after a save, the gates in plain words, an UNKNOWN
        gate says what is missing, a refused verdict says so.
     4. The benchmark: the account's properties plus the rent roll (rent yield), cash flow when a property has it,
        hidden rent said plainly, nothing invented.
     5. Rehab from Build & Renovate: the property's own reno project (GET /api/reno-projects) fills an empty box; a
        typed figure is kept and the estimate is offered; another property's estimate is never used; no sample file.
     6. Tile settings (TD-097): colours read the page's tokens, then the bespoke names, then a light or dark fallback
        from the page's background; buttons styled only where artifact.css is missing; owners from the account's
        companies; the page mounts the bar with Scout. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const API_SRC = read('shared/fl-api.js');
const DEALS_SRC = read('shared/fl-api-deals.js');
const LIST_SRC = read('shared/fl-deals-list.js');
const PORT_SRC = read('shared/fl-api-portfolio.js');
const RENO_SRC = read('shared/fl-api-reno.js');
const TS_SRC = read('shared/fl-tile-settings.js');
const PAGE = read('layers/deal-analyzer/artifact/index.html');
const MARK = 'Deal Analyzer engine';

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 40); i++) await tick(); }
async function wait(ms) { await new Promise(r => setTimeout(r, ms)); await settle(); }

const BASE = 'https://api.rivergate.test';
const D1 = '11111111-1111-4111-8111-111111111111';
const NEW = '44444444-4444-4444-8444-444444444444';
const P1 = '99999999-0000-4000-8000-000000000001';
const P2 = '99999999-0000-4000-8000-000000000002';
const P3 = '99999999-0000-4000-8000-000000000003';
const R1 = '77777777-0000-4000-8000-000000000001';
const R2 = '77777777-0000-4000-8000-000000000002';

function memStore(seed) {
  const store = new Map(seed || []);
  return {
    store,
    api: {
      get length() { return store.size; }, key: i => Array.from(store.keys())[i] || null,
      getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
    }
  };
}

function makeWorld(routes, opts) {
  opts = opts || {};
  const ls = memStore(opts.signedOut ? [] : [['fl_auth_token', 'tok-1']]);
  (opts.storage || []).forEach(([k, v]) => ls.store.set(k, typeof v === 'string' ? v : JSON.stringify(v)));
  const calls = [], posted = [], urls = [];
  const win = {
    console, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 5)), clearTimeout, setInterval, clearInterval,
    URL, URLSearchParams, Promise, Date, JSON, Math, Array, Object, String, Number, isFinite, isNaN, parseFloat,
    FL_API_BASE: BASE,
    localStorage: ls.api,
    FormData: function () {},
addEventListener(t, fn) { if (t === 'pagehide') (win.onHide = win.onHide || []).push(fn); },
    fetch: async (url, init) => {
      let u;
      try { u = new URL(url); } catch (e) { calls.push({ method: 'GET', path: String(url) }); throw new TypeError('not served here'); }
      const method = (init && init.method) || 'GET';
      const p = u.pathname + u.search;
      const body = init && init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: p, body, keepalive: !!(init && init.keepalive) });
      if (opts.hold && opts.hold[method + ' ' + p]) await opts.hold[method + ' ' + p];
      const h = routes[method + ' ' + p] || (method === 'GET' ? routes[p] : undefined);
      if (!h) return { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
      const r = typeof h === 'function' ? h(body) : h;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
    location: { search: opts.search || '', pathname: '/layers/deal-analyzer/artifact/index.html' },
    history: { replaceState: (s, t, u) => urls.push(u) },
  };
  win.window = win;
  win.parent = { postMessage: (m) => posted.push(m) };
  win.flAuth = { token: () => ls.store.get('fl_auth_token'), needsRefresh: () => false, expired: () => false };
  const ctx = vm.createContext(win);
  [[API_SRC, 'fl-api.js'], [DEALS_SRC, 'fl-api-deals.js'], [LIST_SRC, 'fl-deals-list.js'],
   [PORT_SRC, 'fl-api-portfolio.js'], [RENO_SRC, 'fl-api-reno.js']].forEach(([src, f]) => vm.runInContext(src, ctx, { filename: f }));
  return { win, ctx, calls, posted, urls, ls: ls.store };
}
function bodyMarkup(page) {
  const b = page.slice(page.indexOf('<body>') + 6);
  return b.slice(0, b.indexOf('<script'));
}
function inlineScript(page, marker) {
  const re = /<script>([\s\S]*?)<\/script>/g; let m;
  while ((m = re.exec(page))) { if (m[1].indexOf(marker) >= 0) return m[1]; }
  throw new Error('no inline script with ' + marker);
}
async function openPage(routes, opts) {
  opts = opts || {};
  const w = makeWorld(routes, opts);
  const doc = createDocument(bodyMarkup(PAGE));
  w.win.document = doc;
  vm.runInContext(inlineScript(PAGE, MARK), w.ctx, { filename: 'deal-analyzer.html' });
  await settle();
  return Object.assign(w, { doc, $: id => doc.getElementById(id), box: k => doc.querySelector('[data-key="' + k + '"]') });
}
function type(el, v) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
const visible = el => !!el && el.style.display !== 'none';
const callsTo = (w, re) => w.calls.filter(c => re.test(c.method + ' ' + c.path));
const text = el => (el ? el.textContent : '');

function deal(over) {
  return Object.assign({
    id: D1, entity_code: 'RG1', address: '12 Rivergate Way', source: 'manual', stage: 'decider',
    buy_box: { target: 160000, cap: 8, price: 150000 },
    analysis: { address: '12 Rivergate Way', price: 150000, value: 190000, rentMonthly: 1500, vacPct: 5, opexMonthly: 400,
                debtMonthly: 600, loan: 100000, down: 50000, closing: 3000, rehab: 0, units: 1, beds: 3, decider_note: 'kept' },
    decision: null, verdict: 'marginal', created_by: 'u1',
    created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-02T12:00:00Z',
  }, over || {});
}
const UNDERWRITE = {
  status: 200,
  body: { deal_id: D1, stage: 'analyzer', verdict: 'skip',
    gates: { ltv: { status: 'GREEN', value: 0.5, threshold: 0.5 }, dscr: { status: 'RED', value: 1.1, threshold: 1.8 },
             cap_rate: { status: 'UNKNOWN', value: null }, price: { status: 'GREEN', value: 150000, threshold: 160000 } },
    inputs: { min_cap: null, ltv_basis: 'value' },
    bands: { ltv_target: 0.5, ltv_covenant: 0.65, dscr_deal_target: 1.8, dscr_floor: 1.25 } }
};

// A server that keeps one deal row: GET / PATCH / POST / underwrite, plus the other reads the page makes.
function server(row, extra) {
  const state = { row: row ? JSON.parse(JSON.stringify(row)) : null, posts: [], patches: [] };
  const routes = {
    '/api/properties': { status: 200, body: [] },
    '/api/rent-roll': { status: 200, body: { rows: [] } },
    'POST /api/deals': b => { state.posts.push(b); state.row = Object.assign(deal(), b, { id: NEW, decision: null }); return { status: 201, body: state.row }; },
  };
  const id = row ? row.id : NEW;
  [id, NEW].forEach(i => {
    routes['GET /api/deals/' + i] = () => (state.row ? { status: 200, body: state.row } : { status: 404, body: { detail: 'deal not found' } });
    routes['PATCH /api/deals/' + i] = b => { state.patches.push(b); state.row = Object.assign({}, state.row, b); return { status: 200, body: state.row }; };
    routes['GET /api/deals/' + i + '/underwrite'] = UNDERWRITE;
  });
  Object.assign(routes, extra || {});
  state.routes = routes;
  return state;
}

async function main() {
  // ── 1. Save this deal ───────────────────────────────────────────
  section('1. Save this deal (TD-155)');
  {
    const srv = server(null);
    const w = await openPage(srv.routes);
    ok(visible(w.$('ana-save-btn')), 'signed in with no deal: the Save this deal button shows');
    ok(/Not saved to your deals yet/.test(text(w.$('ana-save-msg'))), 'and the line says nothing is saved yet: ' + text(w.$('ana-save-msg')));
    type(w.box('address'), '40 Elm Bend'); type(w.box('price'), '120000'); type(w.box('rent'), '1500');
    await wait(40);
    eq(callsTo(w, /^(POST|PATCH) /).length, 0, 'typing an address, a price and the rent creates nothing and changes nothing');
    eq(text(w.$('ana-addr')), '40 Elm Bend', 'the typed address names the deal on the page');
    w.$('ana-save-btn').click();
    await settle();
    eq(srv.posts.length, 1, 'Save this deal creates the deal once');
    const b = srv.posts[0] || { analysis: {} };
    eq([b.address, b.stage, b.analysis.price, b.analysis.rentMonthly, b.analysis.analyzer_inputs && b.analysis.analyzer_inputs.rent],
      ['40 Elm Bend', 'analyzer', 120000, 1500, 1500], 'with the address, the Analyzing stage, the numbers and every box as typed');
    ok(['good', 'marginal', 'skip'].indexOf(b.verdict) >= 0, 'and the screen verdict');
    ok(!('deal_id' in b.analysis), 'the saved numbers carry no stale deal id');
    ok(/^Saved to your deals\./.test(text(w.$('ana-save-msg'))), 'the line says it was saved: ' + text(w.$('ana-save-msg')));
    ok(!visible(w.$('ana-save-btn')), 'and the button goes away');
    eq(w.urls[w.urls.length - 1], '/layers/deal-analyzer/artifact/index.html?deal=' + NEW, 'the page address now names the deal');
    eq(callsTo(w, /\/underwrite$/).length, 1, 'the server verdict is asked for');
    w.$('ana-save-btn').click(); await settle();
    eq(srv.posts.length, 1, 'a second press creates nothing more');
    await wait(40);
    eq(srv.patches.length, 0, 'saving and settling sends no PATCH of the same numbers');
    type(w.box('rent'), '1600');
    await wait(40);
    eq(srv.patches.length, 1, 'a change after the save is saved to the deal');
    const p = srv.patches[0] || { analysis: {} };
    eq([p.analysis.rentMonthly, p.analysis.analyzer_inputs && p.analysis.analyzer_inputs.rent, 'stage' in p], [1600, 1600, false],
      'with the new rent, and the stage left alone (it is already Analyzing)');
    eq(callsTo(w, /\/underwrite$/).length, 2, 'and the server verdict is read again');
    type(w.box('price'), '111000');                                  // and the page is left at once
    w.win.onHide.forEach(fn => fn()); await settle();
    eq([srv.patches.length, (srv.patches[1] || { analysis: {} }).analysis.price], [2, 111000], 'a price typed just before leaving the page is still saved');
    ok(callsTo(w, /^PATCH /).pop().keepalive, 'by a call that outlives the page');
    await wait(40); w.win.onHide.forEach(fn => fn()); await settle();
    eq(srv.patches.length, 2, 'once');
  }
  {
    // C-3: reopening the tile after Save this deal works on the same deal; it never offers to save it twice
    const srv = server(null);
    const w = await openPage(srv.routes);
    type(w.box('address'), '40 Elm Bend'); type(w.box('price'), '120000'); type(w.box('rent'), '1500');
    w.$('ana-save-btn').click(); await settle(); await wait(40);
    eq(srv.posts.length, 1, 'saved once');
    const kept = Array.from(w.ls.entries()).filter(([k]) => k !== 'fl_auth_token');
    srv.row = Object.assign({}, srv.row, { analysis: Object.assign({}, srv.row.analysis, { price: 118000,
      analyzer_inputs: Object.assign({}, srv.row.analysis.analyzer_inputs, { price: 118000 }) }) });   // changed since, elsewhere
    const w2 = await openPage(srv.routes, { storage: kept });
    ok(/Working on your saved deal: 40 Elm Bend/.test(text(w2.$('ana-save-msg'))), 'the reopened tile is on the saved deal: ' + text(w2.$('ana-save-msg')));
    ok(!visible(w2.$('ana-save-btn')), 'with no Save button');
    eq(w2.box('price').value, '118000', 'showing the deal\'s saved numbers');
    w2.$('ana-save-btn').click(); await settle();
    eq(srv.posts.length, 1, 'no second deal is created');
    type(w2.box('rent'), '1650');
    await wait(40);
    eq((srv.patches[0] || { analysis: {} }).analysis.rentMonthly, 1650, 'and changes reach the saved deal');
  }
  {
    // a different property in the draft: the last saved deal is not picked up
    const srv = server(null);
    const w = await openPage(srv.routes, { storage: [['fl_deal_analysis_v1', { ready: true, deal_id: NEW, address: '40 Elm Bend' }],
      ['fl_analyzer_assumptions_v1', { address: '9 Cedar Hollow', price: 100000, rent: 1200, schema: 2 }]] });
    ok(visible(w.$('ana-save-btn')) && callsTo(w, /\/api\/deals\//).length === 0, 'a draft for another property stays unsaved and asks nothing');
  }
  {
    // the last saved deal is gone: the draft stays, quietly unsaved
    const srv = server(null);
    const w = await openPage(srv.routes, { storage: [['fl_deal_analysis_v1', { ready: true, deal_id: NEW, address: '40 Elm Bend' }],
      ['fl_analyzer_assumptions_v1', { address: '40 Elm Bend', price: 100000, rent: 1200, schema: 2 }]] });
    ok(visible(w.$('ana-save-btn')) && /Not saved to your deals yet/.test(text(w.$('ana-save-msg'))), 'a deal that is gone leaves the draft unsaved: ' + text(w.$('ana-save-msg')));
    eq(w.box('price').value, '100000', 'and the draft numbers stay');
  }
  {
    const srv = server(null);
    const w = await openPage(srv.routes);
    type(w.box('price'), '120000');
    w.$('ana-save-btn').click(); await settle();
    eq(srv.posts.length, 0, 'no address: nothing is created');
    ok(/Enter the property address first/.test(text(w.$('ana-save-msg'))), 'and the line asks for the address: ' + text(w.$('ana-save-msg')));
  }
  {
    const srv = server(null, { 'POST /api/deals': { status: 403, body: { detail: 'no edit access' } } });
    const w = await openPage(srv.routes);
    type(w.box('address'), '40 Elm Bend');
    w.$('ana-save-btn').click(); await settle();
    ok(/^Not saved to your account\. You can see this company's records but not add to them/.test(text(w.$('ana-save-msg'))),
      'a refused save says so in plain words: ' + text(w.$('ana-save-msg')));
    ok(visible(w.$('ana-save-btn')), 'and the button stays to try again');
    type(w.box('rent'), '1500'); type(w.box('price'), '100000');
    await wait(40);
    eq(callsTo(w, /^PATCH /).length, 0, 'nothing is patched without a saved deal');
  }
  {
    const srv = server(null);
    const w = await openPage(srv.routes, { signedOut: true });
    ok(!visible(w.$('ana-save-btn')), 'signed out: no Save button');
    ok(/You are signed out\. These numbers stay on this device only/.test(text(w.$('ana-save-msg'))), 'and the line says why: ' + text(w.$('ana-save-msg')));
    type(w.box('address'), '40 Elm Bend'); type(w.box('price'), '100000'); type(w.box('rent'), '1500');
    await wait(40);
    eq(w.calls.filter(c => /\/api\//.test(c.path)).length, 0, 'and nothing reaches the API');
  }

  // ── 2. Open a saved deal by its id ──────────────────────────────
  section('2. Open by id (?deal=)');
  const STALE = { price: 99000, rent: 2600, units: 2, downPct: 20, rate: 9, term: 15, vac: 5, address: '9 Old Lane', source: 'mls', schema: 2 };
  {
    const inputs = { price: 150000, rehab: 8000, closingPct: 2.5, market: 190000, replacement: null, rent: 1500, units: 1, beds: 3, baths: 2,
                     sqft: 1400, downPct: 30, rate: 6.5, term: 25, taxPct: 1.8, ins: 1200, vac: 6, mgmt: 9, maint: 7, capex: 4 };
    // the saved keys agree with what these boxes write (rehab 8000, closing 2.5% and 30% down of 150000, vacancy 6%,
    // and the operating costs, debt payment and loan they work out to)
    const row = deal({ stage: 'decider', analysis: Object.assign({}, deal().analysis,
      { rehab: 8000, closing: 3750, down: 45000, vacPct: 6, opexMonthly: 625, debtMonthly: 708.97, loan: 105000, analyzer_inputs: inputs }) });
    const srv = server(row);
    const w = await openPage(srv.routes, { search: '?deal=' + D1, storage: [['fl_analyzer_assumptions_v1', STALE]] });
    eq(['price', 'rehab', 'closingPct', 'rate', 'term', 'mgmt', 'address'].map(k => w.box(k).value),
      ['150000', '8000', '2.5', '6.5', '25', '9', '12 Rivergate Way'], 'a deal this page saved reopens with every box as it was typed');
    ok(!visible(w.$('ana-save-note')), 'with no note about missing assumptions');
    ok(/Working on your saved deal: 12 Rivergate Way \(Deciding\)/.test(text(w.$('ana-save-msg'))), 'the line names the deal and its stage: ' + text(w.$('ana-save-msg')));
    ok(!visible(w.$('ana-save-btn')), 'no Save button on a saved deal');
    await wait(40);
    eq(srv.patches.length, 0, 'opening the deal changes nothing on it (the leftover figures are never sent)');
    type(w.box('rent'), '1550');
    await wait(40);
    eq(srv.patches.length, 1, 'the first change is saved');
    const p = srv.patches[0] || { analysis: {} };
    eq(['stage' in p, p.analysis.rentMonthly, p.analysis.decider_note, p.analysis.beds], [false, 1550, 'kept', 3],
      'a deal at Deciding keeps its stage; what the deal already held stays beside the new numbers');
    ok(visible(w.$('ana-record')), 'the saved verdict shows for the opened deal');
  }
  {
    // a deal the Finder or the Decider saved: no analyzer_inputs
    const srv = server(deal({ stage: 'finder', analysis: { address: '12 Rivergate Way', price: 150000, rentMonthly: 1500, units: 2,
      closing: 4500, down: 30000, value: 175000, vacPct: 7, entered_in: 'finder' } }));
    const w = await openPage(srv.routes, { search: '?deal=' + D1, storage: [['fl_analyzer_assumptions_v1', STALE]] });
    eq(['price', 'rent', 'units', 'closingPct', 'downPct', 'market', 'vac', 'rate', 'term'].map(k => w.box(k).value),
      ['150000', '1500', '2', '3', '20', '175000', '7', '7', '30'],
      'the boxes are worked back from the saved keys; rate and term are the starting assumptions, never the leftover 9% / 15 years');
    ok(visible(w.$('ana-save-note')) && /saved without the loan rate, the loan term and the cost percentages/.test(text(w.$('ana-save-note'))),
      'and the page says which assumptions were not saved: ' + text(w.$('ana-save-note')));
    await wait(40);
    eq(srv.patches.length, 0, 'opening changes nothing');
    type(w.box('rate'), '6');
    await wait(40);
    eq((srv.patches[0] || {}).stage, 'analyzer', 'a found deal moves to Analyzing on the first change');
    eq((srv.patches[0] || { analysis: {} }).analysis.entered_in, 'finder', 'and keeps what the Finder saved');
  }
  {
    const srv = server(deal({ stage: 'won' }));
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    ok(/This deal is marked Buying, so changes here are not saved to it/.test(text(w.$('ana-save-msg'))), 'a bought deal says changes are not saved: ' + text(w.$('ana-save-msg')));
    type(w.box('rent'), '1700');
    await wait(40);
    eq(srv.patches.length, 0, 'and it is never rewritten');
  }
  {
    const srv = server(deal());
    const w = await openPage(srv.routes, { search: '?deal=not-a-deal' });
    eq(callsTo(w, /\/api\/deals\//).length, 0, 'a link that is not a deal id asks the server nothing');
    ok(/That link does not point to a deal/.test(text(w.$('ana-save-msg'))), 'and says so: ' + text(w.$('ana-save-msg')));
  }
  {
    const srv = server(null);
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    ok(/That deal isn't in your account/.test(text(w.$('ana-save-msg'))), 'a deal that is gone: plain words: ' + text(w.$('ana-save-msg')));
    ok(visible(w.$('ana-save-btn')), 'and the page is not tied to it (it can be saved as a new deal)');
    type(w.box('price'), '100000'); type(w.box('rent'), '1500');
    await wait(40);
    eq(callsTo(w, /^PATCH /).length, 0, 'nothing is sent to the missing deal');
  }
  {
    const srv = server(deal(), { ['GET /api/deals/' + D1]: { status: 500, body: { request_id: 'req-9' } } });
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    ok(/Something went wrong on the server/.test(text(w.$('ana-save-msg'))) && /reload the page to try again/.test(text(w.$('ana-save-msg'))),
      'a deal that could not be read: plain words: ' + text(w.$('ana-save-msg')));
    ok(!visible(w.$('ana-save-btn')), 'the page stays tied to the deal, so it cannot be saved twice');
    type(w.box('price'), '100000'); type(w.box('rent'), '1500');
    await wait(40);
    eq(callsTo(w, /^(PATCH|POST) /).length, 0, 'and nothing is sent while the deal is not loaded');
  }
  {
    const srv = server(deal({ stage: 'analyzer' }));
    const w = await openPage(srv.routes, { signedOut: true, search: '?deal=' + D1 });
    ok(/Sign in to open this deal/.test(text(w.$('ana-save-msg'))), 'signed out, a deal link asks to sign in');
  }
  {
    const srv = server(deal({ stage: 'analyzer' }));
    const w = await openPage(srv.routes, { storage: [['fl_deal_open_v1', { deal_id: D1, layer: 'deal-analyzer', at: new Date().toISOString() }]] });
    eq(w.box('price').value, '150000', '"open this deal" left for the Analyzer opens it');
    ok(!w.ls.has('fl_deal_open_v1'), 'and the request is used once');
  }
  {
    // C-1: the Decider changed the price after this page saved the deal; analyzer_inputs still holds the old one
    const inputs = { price: 100000, rehab: 0, closingPct: 3, market: 190000, replacement: null, rent: 1500, units: 1, beds: 3, baths: 2,
                     sqft: 1400, downPct: 30, rate: 6.25, term: 25, taxPct: 1.8, ins: 1200, vac: 5, mgmt: 9, maint: 7, capex: 4 };
    const a = Object.assign({}, deal().analysis, { price: 90000, value: 190000, rehab: 0, closing: 3000, down: 30000, rentMonthly: 1500,
                                                   units: 1, vacPct: 5, edited_in: 'decider', analyzer_inputs: inputs });
    const srv = server(deal({ stage: 'decider', analysis: a }));
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    eq(['price', 'closingPct', 'downPct', 'rate', 'term', 'mgmt', 'rent'].map(k => w.box(k).value),
      ['90000', '3.33', '33.33', '6.25', '25', '9', '1500'],
      'a deal whose numbers another tile changed opens with the changed numbers; the loan rate and costs typed here stay');
    ok(visible(w.$('ana-save-note')) && /changed in another tile/.test(text(w.$('ana-save-note'))), 'and the page says so: ' + text(w.$('ana-save-note')));
    await wait(40);
    eq(srv.patches.length, 0, 'opening it changes nothing');
    type(w.box('vac'), '6');
    await wait(40);
    const p = srv.patches[0] || { analysis: {} };
    eq([p.analysis.price, p.analysis.analyzer_inputs && p.analysis.analyzer_inputs.price, p.analysis.vacPct], [90000, 90000, 6],
      'the next change keeps the other tile\'s price (it is never written back to the old one)');
  }
  {
    // the same deal when nothing changed elsewhere: analyzer_inputs is used as typed, with no note
    const inputs = { price: 100000, rehab: 0, closingPct: 3, market: 190000, replacement: null, rent: 1500, units: 1, beds: 3, baths: 2,
                     sqft: 1400, downPct: 30, rate: 6.25, term: 25, taxPct: 1.8, ins: 1200, vac: 5, mgmt: 9, maint: 7, capex: 4 };
    const a = Object.assign({}, deal().analysis, { price: 100000, value: 190000, rehab: 0, closing: 3000, down: 30000, rentMonthly: 1500,
                                                   units: 1, vacPct: 5, opexMonthly: 550, debtMonthly: 461.77, loan: 70000, analyzer_inputs: inputs });
    const srv = server(deal({ stage: 'analyzer', analysis: a }));
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    eq(['price', 'closingPct', 'downPct'].map(k => w.box(k).value), ['100000', '3', '30'], 'saved keys that agree: the boxes as typed');
    ok(!visible(w.$('ana-save-note')), 'and no note');
  }
  {
    // V1-1: the Decider changed the operating costs, the debt payment and the loan amount, which no box holds.
    // Opening the deal says so, and a change to a box that feeds none of them keeps the Decider's figures.
    const inputs = { price: 100000, rehab: 0, closingPct: 3, market: 190000, replacement: null, rent: 1500, units: 1, beds: 3, baths: 2,
                     sqft: 1400, downPct: 30, rate: 6.25, term: 25, taxPct: 1.8, ins: 1200, vac: 5, mgmt: 9, maint: 7, capex: 4 };
    const a = Object.assign({}, deal().analysis, { price: 100000, value: 190000, rehab: 0, closing: 3000, down: 30000, rentMonthly: 1500,
                                                   units: 1, vacPct: 5, opexMonthly: 999, debtMonthly: 111, loan: 70000,
                                                   edited_in: 'decider', analyzer_inputs: inputs });
    const srv = server(deal({ stage: 'decider', analysis: a }));
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    const note = text(w.$('ana-save-note'));
    ok(visible(w.$('ana-save-note')) && /operating costs \(\$999\) was changed in another tile/.test(note) && /debt payment \(\$111\)/.test(note),
      'a Decider-changed operating cost and debt payment are named on opening: ' + note);
    ok(!/loan amount/.test(note), 'a loan amount that still agrees is not named');
    // V2-1: the risk what-ifs start from the same held figures as the cash flow shown (999 and 111)
    const risk = text(w.$('ana-risk'));
    const cf0 = (1500 * 12 * 0.95 - 999 * 12) / 12 - 111;                                     // 315
    const cfRent = (1350 * 12 * 0.95 - (999 - 1500 * 0.2 * 0.1) * 12) / 12 - 111;             // percentage costs fall with the rent
    const pmt = (L, ratePct, yrs) => { const r = ratePct / 100 / 12, n = yrs * 12; return L * r / (1 - Math.pow(1 + r, -n)); };
    const climb = pmt(70000, 7.25, 25) - pmt(70000, 6.25, 25);
    const m = v => (v < 0 ? '-$' : '$') + Math.abs(Math.round(v)).toLocaleString();
    ok(risk.indexOf('Cash flow goes from ' + m(cf0) + ' to ' + m(cfRent) + '/mo') >= 0 && cfRent < cf0,
      'a 10% rent drop is figured from the held 999/111 and lowers the cash flow: ' + risk);
    ok(risk.indexOf('Monthly payment climbs ~' + m(climb) + '. Cash flow drops to ' + m(cf0 - climb) + '/mo') >= 0 && cf0 - climb < cf0,
      'a 1% rate rise adds to the held payment and lowers the cash flow: ' + risk);
    eq(w.box('price').value, '100000', 'the boxes are as typed');
    await wait(40);
    eq(srv.patches.length, 0, 'opening it changes nothing');
    type(w.box('beds'), '4');
    await wait(40);
    let p = srv.patches[0] || { analysis: {} };
    eq([p.analysis.opexMonthly, p.analysis.debtMonthly, p.analysis.loan, p.analysis.analyzer_inputs && p.analysis.analyzer_inputs.beds],
      [999, 111, 70000, 4], "a change that feeds neither keeps the Decider’s operating costs and debt payment");
    ok(Math.abs(p.analysis.cfMo - ((1500 * 12 * 0.95 - 999 * 12) / 12 - 111)) < 0.01, 'and the cash flow sent is figured from them: ' + p.analysis.cfMo);
    type(w.box('mgmt'), '10');
    await wait(40);
    p = srv.patches[1] || { analysis: {} };
    eq([Math.round(p.analysis.opexMonthly * 100) / 100, p.analysis.debtMonthly], [565, 111],
      "changing management works the operating costs out here again; the debt payment is still the Decider’s");
    ok(/debt payment/.test(text(w.$('ana-save-note'))) && !/operating costs/.test(text(w.$('ana-save-note'))), 'and the note now names only the debt payment');
    type(w.box('rate'), '6.25');
    await wait(40);
    p = srv.patches[2] || { analysis: {} };
    eq(Math.round(p.analysis.debtMonthly * 100) / 100, 461.77, 'changing the loan rate works the debt payment out here again');
    ok(!visible(w.$('ana-save-note')), 'and the note goes away');
  }
  {
    // V2-2: a deal saved here with blank boxes (insurance, loan rate) reopens with no "changed in another tile" note
    const srv = server(null);
    const w = await openPage(srv.routes);
    type(w.box('address'), '40 Elm Bend'); type(w.box('price'), '120000'); type(w.box('rent'), '1500');
    type(w.box('ins'), ''); type(w.box('rate'), '');
    await wait(40);
    w.$('ana-save-btn').click();
    await settle();
    const b = srv.posts[0] || { analysis: {} }, ai = b.analysis.analyzer_inputs || {};
    eq([ai.ins, ai.rate], [null, null], 'the blank insurance and loan rate are saved blank');
    const w2 = await openPage(srv.routes, { search: '?deal=' + NEW });
    eq([w2.box('ins').value, w2.box('rate').value], ['', ''], 'reopened, they are still blank');
    ok(!visible(w2.$('ana-save-note')), 'and no note says another tile changed anything: ' + text(w2.$('ana-save-note')));
  }
  {
    // S-2: nothing typed while the deal is opening is silently thrown away; the boxes wait for the deal
    let release; const hold = { ['GET /api/deals/' + D1]: new Promise(r => { release = r; }) };
    const srv = server(deal({ stage: 'analyzer' }));
    const w = await openPage(srv.routes, { search: '?deal=' + D1, hold, storage: [['fl_analyzer_assumptions_v1', STALE]] });
    ok(/Opening the deal/.test(text(w.$('ana-save-msg'))), 'the line says the deal is opening');
    eq(w.box('price').readOnly, true, 'the boxes are read-only while the deal opens');
    type(w.box('price'), '77777');
    eq(w.box('price').value, '99000', 'a keystroke while it opens does not take (the box waits for the deal)');
    release(); await settle();
    eq([w.box('price').value, w.box('price').readOnly], ['150000', false], 'then the deal\'s own numbers show and the boxes are editable');
    await wait(40);
    eq(srv.patches.length, 0, 'and nothing was sent');
  }

  // ── 3. The server verdict line ──────────────────────────────────
  section('3. The saved verdict (server)');
  {
    const srv = server(deal({ stage: 'analyzer' }));
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    eq(text(w.$('ana-record-title')), 'Fails a rule', 'the server verdict in plain words');
    const g = text(w.$('ana-record-gates'));
    ok(/Rent covers the loan \(DSCR\)1\.10×Breaks the rule/.test(g), 'each gate with its value and status: ' + g);
    ok(/This deal has no minimum cap rate in its buy box\./.test(g), 'an UNKNOWN gate says what is missing');
    ok(/acquisition target/.test(text(w.$('ana-record-note'))) && /DSCR is within the rule from 1\.80×/.test(text(w.$('ana-record-note'))),
      'and the note explains why it can differ from the live numbers: ' + text(w.$('ana-record-note')));
  }
  {
    const srv = server(deal({ stage: 'analyzer' }), { ['GET /api/deals/' + D1 + '/underwrite']: { status: 503, body: { error: 'database_update_needed' } } });
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    ok(/^The saved verdict could not be loaded\. This needs a database update/.test(text(w.$('ana-record-title'))),
      'a refused verdict says so: ' + text(w.$('ana-record-title')));
  }
  {
    const srv = server(null);
    const w = await openPage(srv.routes);
    ok(!visible(w.$('ana-record')), 'no saved deal: no saved verdict panel');
  }

  // ── 4. The benchmark ────────────────────────────────────────────
  section('4. Benchmark: your properties plus the rent roll');
  const DRAFT = { price: 100000, rent: 800, schema: 2, address: 'New Rivergate deal' };   // 9.6% rent yield
  const rentRows = [
    { unit_id: 'u1', property_id: P1, occupancy: 'occupied', rent_amount: 1200, amounts_visible: true },
    { unit_id: 'u2', property_id: P1, occupancy: 'vacant', rent_amount: null, amounts_visible: true },
    { unit_id: 'u3', property_id: P2, occupancy: 'occupied', rent_amount: 700, amounts_visible: true },
    { unit_id: 'u4', property_id: P3, occupancy: 'occupied', rent_amount: 900, amounts_visible: true },
  ];
  const props = [
    { id: P1, address: '12 Rivergate Way', purchase_price: 120000, details: {} },   // 14400/120000 = 12.0%
    { id: P2, address: '40 Elm Bend', purchase_price: 140000, details: {} },        // 8400/140000 = 6.0%
    { id: P3, address: '7 Birch Row', purchase_price: null, details: {} },          // no price: not ranked
  ];
  {
    const srv = server(null, { '/api/properties': { status: 200, body: props }, '/api/rent-roll': { status: 200, body: { rows: rentRows } } });
    const w = await openPage(srv.routes, { storage: [['fl_analyzer_assumptions_v1', DRAFT]] });
    const names = Array.from(w.doc.querySelectorAll('#ana-portfolio .row-name')).map(e => e.textContent);
    eq(names.length, 3, 'two properties with a price and rent, plus this deal');
    eq([names[0], names[2]], ['12 Rivergate Way', '40 Elm Bend'], 'highest rent yield first, lowest last');
    ok(/this deal/.test(names[1]), 'this deal (9.6%) sits between them: ' + names.join(' | '));
    const caps = Array.from(w.doc.querySelectorAll('#ana-portfolio .row-cap')).map(e => e.textContent);
    ok(caps.indexOf('6.0%') >= 0 && caps.indexOf('12.0%') >= 0, 'yields are shown: ' + caps.join(','));
    ok(/Rank: \d of 3 by rent yield/.test(text(w.$('ana-rank'))) && /Cash flow is not compared yet/.test(text(w.$('ana-rank'))),
      'the rank line names the measure and says cash flow is not compared: ' + text(w.$('ana-rank')));
  }
  {
    const hidden = rentRows.map(r => Object.assign({}, r, { rent_amount: null, amounts_visible: false }));
    const srv = server(null, { '/api/properties': { status: 200, body: props }, '/api/rent-roll': { status: 200, body: { rows: hidden } } });
    const w = await openPage(srv.routes, { storage: [['fl_analyzer_assumptions_v1', DRAFT]] });
    ok(/^Cash-flow comparison is not connected yet\. You have 3 properties on file/.test(text(w.$('ana-rank'))) &&
       /Rent amounts are hidden for your role/.test(text(w.$('ana-rank'))), 'rent hidden for the role: said plainly, nothing ranked: ' + text(w.$('ana-rank')));
    eq(w.$('ana-portfolio').innerHTML, '', 'and no rows');
  }
  {
    const withCf = props.map((p, i) => Object.assign({}, p, { details: i === 0 ? { monthly_cash_flow: 300 } : {} }));
    const srv = server(null, { '/api/properties': { status: 200, body: withCf }, '/api/rent-roll': { status: 200, body: { rows: rentRows } } });
    const w = await openPage(srv.routes, { storage: [['fl_analyzer_assumptions_v1', DRAFT]] });
    ok(/by monthly cash flow/.test(text(w.$('ana-rank'))), 'a property with a real cash flow figure: ranked by cash flow');
  }
  {
    const srv = server(null, { '/api/properties': { status: 200, body: props }, '/api/rent-roll': { status: 503, body: { error: 'database_update_needed' } } });
    const w = await openPage(srv.routes, { storage: [['fl_analyzer_assumptions_v1', DRAFT]] });
    ok(/^Cash-flow comparison is not connected yet\. You have 3 properties on file; this deal will be ranked against them once their monthly cash flow is tracked\.$/.test(text(w.$('ana-rank'))),
      'no rent roll answer: the plain not-connected line: ' + text(w.$('ana-rank')));
  }

  // ── 5. Rehab from Build & Renovate ──────────────────────────────
  section('5. Rehab from /api/reno-projects');
  const projects = [
    { id: R1, property_id: P1, name: 'Kitchen and roof', status: 'complete', budget: 4000, details: {}, updated_at: '2026-10-01T00:00:00Z' },
    { id: R2, property_id: P1, name: 'Full turn', status: 'active', budget: 30000,
      details: { lines: [{ id: 'l1', label: 'Roof', est: 9000 }, { id: 'l2', label: 'Floors', est: 6500 }] }, updated_at: '2026-11-01T00:00:00Z' },
  ];
  const renoRoutes = { '/api/properties': { status: 200, body: props }, ['/api/reno-projects?property_id=' + P1]: { status: 200, body: projects } };
  {
    const srv = server(null, renoRoutes);
    const w = await openPage(srv.routes, { storage: [['fl_analyzer_assumptions_v1', { address: '12 Rivergate Way', price: 100000, rent: 1200, schema: 2 }]] });
    eq(w.box('rehab').value, '15500', 'the open project\'s line items fill the empty rehab box');
    ok(visible(w.$('reno-carry')) && /Full turn · 12 Rivergate Way \(from the line items\)/.test(text(w.$('reno-carry-txt'))),
      'and the banner names the project and the basis: ' + text(w.$('reno-carry-txt')));
    ok(!visible(w.$('reno-use')), 'no Use button while the box holds it');
    ok(!w.calls.some(c => /STUB_/.test(c.path)), 'no sample file is ever fetched');
  }
  {
    const srv = server(null, renoRoutes);
    const w = await openPage(srv.routes, { storage: [['fl_analyzer_assumptions_v1', { address: '12 Rivergate Way', price: 100000, rent: 1200, rehab: 5000, schema: 2 }]] });
    eq(w.box('rehab').value, '5000', 'a rehab figure already entered is kept');
    ok(visible(w.$('reno-use')), 'and the estimate is offered beside it');
    w.$('reno-use').click(); await settle();
    eq(w.box('rehab').value, '15500', 'Use this estimate puts it in the box');
  }
  {
    const est = { estimates: [{ id: 'reno-x', total: 22000, label: 'Other job', property: '40 Elm Bend', active: true }] };
    const srv = server(null, renoRoutes);
    const w = await openPage(srv.routes, { storage: [['fl_reno_estimate_v1', est], ['fl_analyzer_assumptions_v1', { address: '9 Cedar Hollow', price: 100000, rent: 1200, schema: 2 }]] });
    eq(w.box('rehab').value, '', 'another property\'s estimate is never put on this deal');
    ok(!visible(w.$('reno-carry')), 'and no banner shows');
  }
  {
    const est = { estimates: [{ id: 'reno-' + R2, total: 1, label: 'Full turn', property: '9 Cedar Hollow', active: true, reno_project_id: R2 }] };
    const srv = server(null, Object.assign({}, renoRoutes, { ['/api/reno-projects/' + R2]: { status: 200, body: projects[1] } }));
    const w = await openPage(srv.routes, { storage: [['fl_reno_estimate_v1', est], ['fl_analyzer_assumptions_v1', { address: '9 Cedar Hollow', price: 100000, rent: 1200, schema: 2 }]] });
    eq(w.box('rehab').value, '15500', 'an estimate that names its project is read live from the project, not from the old copy');
  }
  {
    const srv = server(deal({ stage: 'analyzer', analysis: Object.assign({}, deal().analysis, { rehab: 2500 }) }), renoRoutes);
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    eq(w.box('rehab').value, '2500', 'an opened deal keeps its own rehab figure');
    ok(visible(w.$('reno-use')), 'with the project estimate offered');
    await wait(40);
    eq(srv.patches.length, 0, 'and nothing is saved until the person chooses');
    w.$('reno-use').click();
    await wait(40);
    eq((srv.patches[0] || { analysis: {} }).analysis.rehab, 15500, 'choosing the estimate saves it to the deal');
  }
  {
    // C-2: a saved rehab of 0 (a turnkey buy) is a figure, not an empty box
    const inputs = { price: 100000, rehab: 0, closingPct: 3, market: 190000, replacement: null, rent: 1500, units: 1, beds: 3, baths: 2,
                     sqft: 1400, downPct: 30, rate: 6.5, term: 25, taxPct: 1.8, ins: 1200, vac: 5, mgmt: 9, maint: 7, capex: 4 };
    const a = Object.assign({}, deal().analysis, { price: 100000, value: 190000, rehab: 0, closing: 3000, down: 30000, rentMonthly: 1500,
                                                   units: 1, vacPct: 5, analyzer_inputs: inputs });
    const srv = server(deal({ stage: 'analyzer', analysis: a }), renoRoutes);
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    eq(w.box('rehab').value, '0', 'an opened deal saved with a rehab of 0 keeps it');
    ok(visible(w.$('reno-use')), 'with the project estimate offered beside it');
    type(w.box('vac'), '6');
    await wait(40);
    eq((srv.patches[0] || { analysis: {} }).analysis.rehab, 0, 'the next change saves the 0, not the estimate');
  }
  {
    const srv = server(null, renoRoutes);
    const w = await openPage(srv.routes, { storage: [['fl_analyzer_assumptions_v1', { address: '9 Cedar Hollow', price: 100000, rent: 1200, schema: 2 }]] });
    type(w.box('rehab'), '0');
    type(w.box('address'), '12 Rivergate Way');
    await wait(700);
    eq(w.box('rehab').value, '0', 'a typed rehab of 0 stays when the address then matches a property with a project');
    ok(visible(w.$('reno-use')), 'and the estimate is offered');
  }
  {
    // an opened deal with no rehab figure: the estimate is offered, never put in on its own
    const srv = server(deal({ stage: 'finder', analysis: { address: '12 Rivergate Way', price: 150000, rentMonthly: 1500 } }), renoRoutes);
    const w = await openPage(srv.routes, { search: '?deal=' + D1 });
    eq(w.box('rehab').value, '', 'an opened deal with no rehab figure is not filled in on its own');
    ok(visible(w.$('reno-use')) && /empty/.test(text(w.$('reno-carry-note'))), 'the estimate is offered: ' + text(w.$('reno-carry-note')));
  }

  // ── 6. Tile settings ────────────────────────────────────────────
  section('6. Tile settings front door (TD-097)');
  {
    const tsWin = { document: { head: { appendChild() {} }, body: {}, querySelector() { return null; }, addEventListener() {} } };
    tsWin.window = tsWin;
    vm.runInContext(TS_SRC, vm.createContext(tsWin));
    const U = tsWin.FLSettings.util;
    eq(U.parseColor('rgb(10, 10, 10)'), [10, 10, 10, 1], 'rgb() is read');
    eq(U.parseColor('#f4f6f9'), [244, 246, 249, 1], '#hex is read');
    eq(U.darkness('#0a0a0a'), true, 'a near-black background is dark');
    eq(U.darkness('rgb(244, 246, 249)'), false, 'the Decider\'s light grey is light');
    eq(U.darkness('rgba(0, 0, 0, 0)'), null, 'transparent says nothing');
    eq(U.entityOwnerNames([{ code: 'RG1', name: 'Rivergate Holdings' }, { code: 'RG2', name: 'Rivergate Holdings' },
      { code: 'OLD', name: 'Closed Co', active: false }, { code: 'RG3' }, null]),
      ['Rivergate Holdings (RG1)', 'Rivergate Holdings (RG2)', 'RG3'], 'owner names: active companies, a shared name gets its code');
  }
  async function mountOn(cssVars, bodyBg, extra) {
    const doc = createDocument('<div id="host"></div>');
    const store = memStore();
    const win = Object.assign({ document: doc, localStorage: store.api, console, Promise,
      fetch: () => Promise.resolve(extra && extra.cfg ? { ok: true, json: () => Promise.resolve(extra.cfg) } : { ok: false, json: () => Promise.resolve(null) }),
      getComputedStyle: el => ({
        getPropertyValue: n => (el === doc.documentElement ? (cssVars[n] || '') : ''),
        backgroundColor: el === doc.body ? bodyBg : 'rgba(0, 0, 0, 0)'
      }) }, extra || {});
    win.window = win;
    vm.runInContext(TS_SRC, vm.createContext(win));
    const ctrl = win.FLSettings.mount(Object.assign({ tileId: 'deal-analyzer', host: '#host', greet: false,
      employee: { name: 'Scout', avatar: 'S', intro: 'Hi' } }, (extra && extra.opts) || {}));
    await settle();
    const css = Array.from(doc.head.querySelectorAll('style')).map(s => s.textContent).join('');
    return { doc, ctrl, css, host: doc.getElementById('host') };
  }
  {
    const a = await mountOn({ '--bg': '#0a0a0a', '--surface': '#161616' }, 'rgb(10, 10, 10)');
    ok(/fls-own/.test(a.host.className), 'a page without artifact.css gets the bar\'s own button styles');
    ok(a.css.indexOf('--fls-surf:var(--surf,var(--surface,#161616))') >= 0, 'colours read the page token, then the bespoke name, then the dark fallback');
    ok(a.css.indexOf('.fls-own .btn.primary{') >= 0, 'buttons styled only under .fls-own');
    ok(/Scout is set up and ready/.test(a.host.textContent), 'the bar names the tile\'s employee passed by the page: ' + a.host.textContent);
  }
  {
    const a = await mountOn({}, 'rgb(244, 246, 249)');
    ok(a.css.indexOf('--fls-surf:var(--surf,var(--surface,#ffffff))') >= 0 && a.css.indexOf('--fls-fg:var(--fg,var(--text,#1a1a2e))') >= 0,
      'a light page with no tokens gets the light fallback');
  }
  {
    const a = await mountOn({ '--surf': '#161a22', '--bg': '#0d0f14' }, 'rgb(13, 15, 20)');
    ok(!/fls-own/.test(a.host.className), 'an artifact.css tile keeps its own buttons (no .fls-own)');
  }
  // a tile with something to tune shows the owner picker
  const CFG = { default_owner: 'Your company (self-managed)', tiles: { 'deal-analyzer': { params: [{ key: 'min_door', label: 'Per-door floor', type: 'money', default: 300 }] } } };
  {
    const ent = { cfg: CFG, flApi: { authed: () => true },
      flEntities: { listX: () => Promise.resolve({ ok: true, status: 200, data: [{ code: 'RG1', name: 'Rivergate Holdings' }, { code: 'X', name: 'Gone LLC', active: false }] }) } };
    const a = await mountOn({}, '#ffffff', ent);
    a.ctrl.openSetup('manual');
    await settle();
    const opts = Array.from(a.doc.querySelectorAll('.fls-modal select option')).map(o => o.textContent);
    eq(opts, ['Your company (self-managed)', 'Rivergate Holdings'], 'the owner picker offers the account\'s active companies');
  }
  {
    const ent = { cfg: CFG, flApi: { authed: () => true }, flEntities: { listX: () => Promise.resolve({ ok: false, status: 403, data: null }) } };
    const a = await mountOn({}, '#ffffff', ent);
    a.ctrl.openSetup('manual');
    await settle();
    eq(Array.from(a.doc.querySelectorAll('.fls-modal select option')).map(o => o.textContent), ['Your company (self-managed)'], 'a refused company list leaves the default owner only');
  }
  {
    // S-1: companies arriving late refresh the owner list without throwing away a number being typed
    let answer; const late = new Promise(r => { answer = r; });
    const ent = { cfg: CFG, flApi: { authed: () => true }, flEntities: { listX: () => late } };
    const a = await mountOn({}, '#ffffff', ent);
    a.ctrl.openSetup('manual');
    await settle();
    a.doc.getElementById('fls_set_min_door').value = '450';
    answer({ ok: true, status: 200, data: [{ code: 'RG1', name: 'Rivergate Holdings' }] });
    await settle();
    eq(a.doc.getElementById('fls_set_min_door').value, '450', 'a number typed in the open card stays when the companies arrive');
    eq(Array.from(a.doc.querySelectorAll('.fls-modal select option')).map(o => o.textContent), ['Your company (self-managed)', 'Rivergate Holdings'],
      'and the owner picker gains the companies');
  }

  // ── 7. The page itself ──────────────────────────────────────────
  section('7. The page');
  const srcs = (PAGE.match(/<script src="[^"]+"/g) || []).map(s => s.replace(/^<script src="\.\.\/\.\.\/\.\.\/shared\//, '').replace(/\?v=.*$/, ''));
  const at = n => srcs.indexOf(n);
  ok(at('fl-api.js') >= 0 && at('fl-api-deals.js') > at('fl-api.js') && at('fl-deals-list.js') > at('fl-api-deals.js') &&
     at('fl-deals-list.js') > at('fl-state.js') && at('fl-api-portfolio.js') > at('fl-api.js') && at('fl-api-reno.js') > at('fl-api.js') &&
     at('fl-tile-settings.js') > at('fl-api.js'), 'the helpers load after fl-api.js (and the deals list after fl-state.js): ' + srcs.join(', '));
  const tok = (PAGE.match(/fl-api\.js\?v=([^"]+)"/) || [])[1];
  const toks = (PAGE.match(/shared\/[^"?]+\.js\?v=([^"]+)"/g) || []).map(s => s.replace(/^.*\?v=/, '').replace(/"$/, ''));
  ok(!!tok && toks.every(t => t === tok), 'every shared script carries the page\'s one existing ?v= token');
  ok(/FLSettings\.mount\(\{\s*tileId: 'deal-analyzer', host: '#ana-setbar'/.test(PAGE), 'the page mounts the settings bar');
  ok(!/STUB_RENO_ESTIMATES/.test(PAGE), 'no sample reno estimate');
  ok(!/flDeals\.create\(/.test(PAGE), 'no silent deal create remains');
  const SW = read('sw.js');
  ['fl-api-deals.js', 'fl-deals-list.js', 'fl-api-portfolio.js', 'fl-api-reno.js', 'fl-tile-settings.js']
    .forEach(f => ok(SW.indexOf("'./shared/" + f + "'") >= 0, f + ' is precached'));

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.log('  FAIL: test crashed: ' + (e && e.stack || e)); process.exit(1); });
