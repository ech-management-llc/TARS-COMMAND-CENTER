'use strict';
/* W2-06 — the deal funnel lists, opens, decides and promotes real deals. Plain node, no dependencies, nothing
   reaches a network. Run:  node tests/w2_06_deals.test.js   (exit code 1 on failure)

   The REAL shared/fl-api.js, shared/fl-api-deals.js and shared/fl-deals-list.js run in a fake window with a fake
   fetch; each page's own script runs against tests/mini_dom.js. Made-up data only (the fictitious "Rivergate" set).

     1. flDeals (fl-api-deals.js): the status-carrying calls go to the right method and path with encoded ids; the
        older null-returning calls are untouched; plain words per refusal; the history, verdict and cash readers.
     2. FLDealsList pure parts: chips, counts, which tile opens a deal, the carry for the Analyzer, the one-time
        "open this deal" request.
     3. The Your deals card: signed out asks nothing; rows escaped; stage chips filter; Drop asks, then moves the deal
        to Dropped (never a delete) and a refusal is plain words; Open carries the deal by stage, or goes to the other
        page with ?deal= when there is no board; a page's own onOpen wins.
     4. Deal Finder: companies from the API; a saved deal carries the extra fields and the company; a refused save
        says so in plain words and opens nothing until asked; signed out stays on this device; Find listings searches
        nothing and says it is not connected.
     5. Deal Decider: ?deal= opens a saved deal (numbers, company, the server verdict as the record, the history);
        the cash figure comes from the dashboard; We're buying it then Add it to my properties; Pass on it with a
        reason; a typed deal is saved on request; the debounced save keeps the server's decision notes and never
        rewrites a bought deal; numbers that differ are saved on request; bad links and refusals in plain words.
     6. The pages themselves: script order, no inline handlers, frozen wording, the precache list. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const API_SRC = read('shared/fl-api.js');
const DEALS_SRC = read('shared/fl-api-deals.js');
const LIST_SRC = read('shared/fl-deals-list.js');
const FINDER = read('layers/deal-finder/artifact/index.html');
const DECIDER = read('layers/deal-screener/artifact/index.html');
const ANALYZER = read('layers/deal-analyzer/artifact/index.html');
const FINDER_MARK = 'function savePipe', DECIDER_MARK = 'function analyzerCarry', ANALYZER_MARK = 'Deal Analyzer engine';

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 30); i++) await tick(); }
async function wait(ms) { await new Promise(r => setTimeout(r, ms)); await settle(); }

const BASE = 'https://api.rivergate.test';
const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const D3 = '33333333-3333-4333-8333-333333333333';
const NEW = '44444444-4444-4444-8444-444444444444';
const PROP = '99999999-0000-4000-8000-000000000001';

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

// A window with the real API files and a fake fetch answering "METHOD /path?query" or "/path?query".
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
      const u = new URL(url);
      const method = (init && init.method) || 'GET';
      const p = u.pathname + u.search;
      const body = init && init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: p, body });
      if (opts.offline) throw new TypeError('Failed to fetch');
      const h = routes[method + ' ' + p] || (method === 'GET' ? routes[p] : undefined);
      if (!h) return { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
      const r = typeof h === 'function' ? h(body) : h;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
    location: { search: opts.search || '', pathname: '/layers/x/artifact/index.html', href: 'https://board.rivergate.test/layers/x/artifact/index.html', origin: 'https://board.rivergate.test' },
    history: { replaceState: (s, t, u) => urls.push(u) },
  };
  win.window = win;
  // cross-links post to the board's own origin only (wave 2a rule)
  win.parent = opts.standalone ? win : { postMessage: (m, origin) => { if (origin === 'https://board.rivergate.test') posted.push(m); } };
  win.flAuth = { token: () => ls.store.get('fl_auth_token'), needsRefresh: () => false, expired: () => false };
  const ctx = vm.createContext(win);
  vm.runInContext(API_SRC, ctx, { filename: 'fl-api.js' });
  vm.runInContext(DEALS_SRC, ctx, { filename: 'fl-api-deals.js' });
  vm.runInContext(LIST_SRC, ctx, { filename: 'fl-deals-list.js' });
  return { win, ctx, calls, posted, urls, ls: ls.store };
}

// mini_dom has no select.options / select.remove(i): give the page's selects the browser's API
function patchSelects(doc) {
  doc.querySelectorAll('select').forEach(sel => {
    Object.defineProperty(sel, 'options', { get() { return Array.from(sel.querySelectorAll('option')); } });
    sel.remove = function (i) { const o = sel.querySelectorAll('option')[i]; if (o) sel.removeChild(o); };
  });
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
async function openPage(page, marker, routes, opts) {
  opts = opts || {};
  const w = makeWorld(routes, opts);
  const doc = createDocument(bodyMarkup(page));
  patchSelects(doc);
  w.win.document = doc;
  w.win.confirms = [];
  w.win.confirm = msg => { w.win.confirms.push(msg); return opts.confirm !== false; };
  vm.runInContext(inlineScript(page, marker), w.ctx, { filename: 'page.html' });
  await settle();
  return Object.assign(w, { doc, $: id => doc.getElementById(id) });
}
function type(el, v) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
const visible = el => !!el && el.style.display !== 'none';
const callsTo = (w, re) => w.calls.filter(c => re.test(c.method + ' ' + c.path));

function deal(over) {
  return Object.assign({
    id: D1, entity_code: 'RG1', address: '12 Rivergate Way', source: 'manual', stage: 'decider',
    buy_box: { target: 160000, cap: 8, price: 150000 },
    analysis: { address: '12 Rivergate Way', price: 150000, value: 190000, rentMonthly: 1500, vacPct: 5, opexMonthly: 400,
                debtMonthly: 600, loan: 100000, down: 50000, closing: 3000, rehab: 0, units: 1, beds: 3 },
    decision: { legacy_note: 'kept' }, verdict: 'marginal', created_by: 'u1',
    created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-02T12:00:00Z',
  }, over || {});
}
function underwriteAnswer(over) {
  return Object.assign({
    deal_id: D1, stage: 'decider', verdict: 'marginal',
    gates: {
      ltv: { value: 0.5263, threshold: 0.65, target: 0.5, status: 'YELLOW', headroom: 0.12, label: 'LTV', basis: 'value' },
      dscr: { value: 1.62, threshold: 1.8, status: 'YELLOW', headroom: 0.37, label: 'DSCR' },
      cap_rate: { value: 0.082, threshold: null, status: 'UNKNOWN', headroom: null, label: 'Cap rate vs buy box', basis: 'all_in' },
      price: { value: 150000, threshold: 160000, status: 'GREEN', headroom: 26000, label: 'Price vs buy box' },
    },
    inputs: { price: 150000, value: 190000, noi: 12300, annual_debt_service: 7200, loan_amount: 100000, max_price: 160000,
              min_cap: null, cap_rate: 0.082, dscr: 1.62, ltv_basis: 'value', sources: {} },
    bands: { ltv_target: 0.5, ltv_covenant: 0.65, dscr_deal_target: 1.8, dscr_floor: 1.25 },
  }, over || {});
}
const EVENTS = [
  { id: 3, deal_id: D1, event: 'updated', from_stage: 'analyzer', to_stage: 'analyzer', note: 'changed: analysis, entity_code', actor: 'u1', created_at: '2026-12-02T12:00:00Z' },
  { id: 2, deal_id: D1, event: 'stage_change', from_stage: 'finder', to_stage: 'analyzer', note: null, actor: 'u1', created_at: '2026-12-01T13:00:00Z' },
  { id: 1, deal_id: D1, event: 'created', from_stage: null, to_stage: 'finder', note: null, actor: 'u1', created_at: '2026-12-01T12:00:00Z' },
];
function dashboard(liq, values) {
  return { status: 200, body: { capital_rules: { liquidity: liq }, capital_rule_settings: values ? { source: 'tenant', values, coverage_note: 'The deal checks still use the standard thresholds for now.', not_yet_used_by: ['lender_packet', 'underwrite'] } : { source: 'default', values: {} } } };
}

async function main() {
  // ── 1. flDeals ────────────────────────────────────────────────────
  section('1. flDeals: calls, refusals, readers');
  {
    const w = makeWorld({});
    const F = w.win.flDeals;
    ok(typeof F.create === 'function' && typeof F.get === 'function' && typeof F.list === 'function' && typeof F.update === 'function',
      'the older calls from fl-api.js are still there');
    await F.createX({ address: 'x' });
    await F.getX('a/b');
    await F.listX();
    await F.listX('won');
    await F.updateX(D1, { stage: 'dead' });
    await F.underwrite(D1);
    await F.promote(D1);
    await F.events(D1, 25);
    await F.events(D1, 9999);
    await F.events(D1);
    eq(w.calls.map(c => c.method + ' ' + c.path), [
      'POST /api/deals', 'GET /api/deals/a%2Fb', 'GET /api/deals', 'GET /api/deals?stage=won',
      'PATCH /api/deals/' + D1, 'GET /api/deals/' + D1 + '/underwrite', 'POST /api/deals/' + D1 + '/promote',
      'GET /api/deals/' + D1 + '/events?limit=25', 'GET /api/deals/' + D1 + '/events?limit=500', 'GET /api/deals/' + D1 + '/events',
    ], 'methods, paths, encoded ids, the limit capped at the server\'s 500');
    eq(w.calls[0].body, { address: 'x' }, 'the create body goes up as sent');
    eq(w.calls[4].body, { stage: 'dead' }, 'the patch body goes up as sent');
    const r404 = await F.getX(D2);
    eq([r404.ok, r404.status], [false, 404], 'a refusal carries its status (never null)');
    const off = makeWorld({}, { offline: true });
    const r0 = await off.win.flDeals.listX();
    eq([r0.ok, r0.status], [false, 0], 'no answer is status 0, never a throw');
    const out = makeWorld({}, { signedOut: true });
    const rs = await out.win.flDeals.createX({});
    eq([rs.status, out.calls.length], [0, 0], 'signed out: no request at all');

    const M = F.message;
    eq(M({ status: 403, data: { detail: 'creating records requires edit access (view is read-only)' } }, 'create'),
      "You can see this company's records but not add to them. Ask the account owner for edit access.", '403 on create');
    eq(M({ status: 403 }, 'drop'), 'Only the person who added this deal can change it.', '403 on a change');
    eq(M({ status: 403, data: { detail: 'moving a record to an entity requires edit access there' } }, 'save'),
      'You need edit access on that company to move the deal there. Ask the account owner for it.', '403 on a company move names the company access');
    eq(M({ status: 403, data: { detail: 'moving a record out of an entity requires edit access there' } }, 'save'),
      "You need edit access on the deal's current company to move the deal out of it. Ask the account owner for it.", '403 on a move out names that company');
    eq(M({ status: 403, data: { detail: "only the deal's creator or an admin can promote it" } }, 'promote'),
      'Only the person who added this deal can add it to your properties.', '403 on promote');
    ok(/not add properties/.test(M({ status: 403, data: { detail: 'creating records requires edit access (view is read-only)' } }, 'promote')),
      '403 from the property create inside promote names the company access');
    eq(M({ status: 409, data: { detail: 'this deal already promoted to property ' + PROP + ' — a deal promotes exactly once' } }, 'promote'),
      'This deal has already been added to your properties.', '409 already promoted');
    eq(M({ status: 409, data: { detail: 'only a WON deal promotes to a property — advance the stage first' } }, 'promote'),
      "Mark the deal as bought first (We're buying it), then add it to your properties.", '409 not won');
    eq(M({ status: 422, data: { detail: 'the deal carries no address — a property cannot be prefilled from nothing' } }, 'promote'),
      'The deal has no address. Add the address, save, then try again.', '422 no address');
    eq(M({ status: 422, data: { detail: 'address is too long' } }, 'create'), 'Address is too long.', 'a 422 sentence from the server is shown as a sentence');
    eq(M({ status: 422, data: { detail: [{ loc: ['body', 'stage'], msg: "Input should be 'finder'" }] } }, 'save'),
      "The stage wasn't accepted. Check it and try again.", 'a validation list names the field, not the raw message');
    eq(M({ status: 404 }, 'create'), "That company isn't in your account. Pick another, or none.", '404 on create is the company');
    ok(/isn't in your account/.test(M({ status: 404 }, 'load')), '404 on load');
    eq(M({ status: 503, data: { error: 'database_update_needed' } }, 'save'), 'This needs a database update that has not been applied yet. Nothing was saved.', '503 database update');
    ok(/Reference: req-9/.test(M({ status: 500, data: { request_id: 'req-9' } }, 'save')), 'a 500 quotes the request id');
    ok(/Couldn't reach the server/.test(M({ status: 0 }, 'list')), 'status 0 signed in: no answer');
    ok(/signed out/.test(out.win.flDeals.message({ status: 0 }, 'list')), 'status 0 signed out: says so');
    eq(M({ status: 401 }, 'list'), 'Your session ended. Sign in again, then try once more.', '401');

    const U = F.util;
    eq(['finder', 'analyzer', 'decider', 'won', 'dead', 'on_hold'].map(U.stageLabel), ['Found', 'Analyzing', 'Deciding', 'Buying', 'Dropped', 'On hold'],
      'stage words, an unknown code shown humanized (never hidden)');
    eq(['good', 'marginal', 'skip', null].map(U.verdictLabel), ['Looks good', 'Borderline', 'Fails a rule', ''], 'verdict words');
    eq(EVENTS.map(U.eventWords), ['Changed the numbers, company', 'Moved from Found to Analyzing', 'Added at Found'], 'history words');
    eq(U.eventWords({ event: 'decided', note: 'promoted to property ' + PROP }), 'Added to your properties', 'the promote entry');

    const rec = U.readRecord(underwriteAnswer());
    eq(rec.verdictWords, 'Borderline', 'record verdict words');
    eq(rec.gates.map(g => g.key + ':' + g.valueText + ':' + g.cls), ['ltv:53%:yellow', 'dscr:1.62×:yellow', 'cap_rate:—:gray', 'price:$150,000:green'],
      'gate values formatted per gate; an UNKNOWN gate shows no figure');
    eq(rec.gates[2].why, 'This deal has no minimum cap rate in its buy box.', 'UNKNOWN says what is missing (the deal\'s own buy box line)');
    eq(U.readRecord(underwriteAnswer({ inputs: { noi: null, loan_amount: 1 } })).gates[1].why, '', 'a scored gate carries no "why"');
    eq(U.readRecord({ nope: 1 }), null, 'an answer without gates reads as no record');
    const words = U.bandsWords(underwriteAnswer().bands, { dscrRedBelow: 1.4 });
    ok(/within the rule up to 50% and breaks it above 65%/.test(words) && /below 1\.25×/.test(words) && /stricter on DSCR/.test(words) && /1\.40×/.test(words),
      'the bands sentence names the server\'s lines and that the preview is stricter: ' + words);

    const RL = (res, si) => U.readLiquidity(res && res.body !== undefined ? { ok: res.status < 300, status: res.status, data: res.body } : res, si);
    const known = RL(dashboard({ value: 820000, threshold: 600000, status: 'GREEN', headroom: 220000 }, { liquidity_reserve: 600000, per_door_floor: 250, per_door_target_low: 350, per_door_target_high: 450, ltv_target_max: 0.45, ltv_covenant_max: 0.6 }), true);
    eq([known.state, known.value, known.floor], ['known', 820000, 600000], 'a measured cash figure');
    eq(known.thresholds, { ltv_target_max: 0.45, ltv_covenant_max: 0.6, per_door_floor: 250, per_door_target_low: 350, per_door_target_high: 450, liquidity_reserve: 600000 }, 'the account\'s own thresholds');
    ok(known.notYetUsedBy.indexOf('underwrite') >= 0 && /standard thresholds/.test(known.coverageNote), 'the coverage note comes along');
    const unk = RL(dashboard({ value: null, threshold: 500000, status: 'UNKNOWN', headroom: null }), true);
    eq([unk.state, unk.value, unk.floor, unk.thresholds.liquidity_reserve], ['unknown', null, 500000, 500000], 'no bank balances: unknown, never a zero');
    eq(RL({ ok: false, status: 403, data: {} }, true).state, 'refused', '403: refused');
    eq(RL({ ok: false, status: 0, data: null }, false).state, 'signed-out', 'no session');
    eq(RL({ ok: false, status: 503, data: { error: 'database_update_needed' } }, true).state, 'db', 'missing database update');
    eq(RL({ ok: false, status: 500, data: {} }, true).state, 'error', 'a server error');
    const lw = makeWorld({ '/api/dashboard/scoped': dashboard({ value: 1000, threshold: 500000, status: 'RED' }) });
    const L = await lw.win.flDeals.liquidity();
    eq([L.state, L.value, lw.calls.map(c => c.path)], ['known', 1000, ['/api/dashboard/scoped']], 'liquidity() reads the scoped dashboard');
  }

  // ── 2. FLDealsList pure parts ─────────────────────────────────────
  section('2. FLDealsList: chips, targets, carries');
  {
    const w = makeWorld({});
    const L = w.win.FLDealsList, U = L.util;
    const list = [deal({ id: 'a', stage: 'finder' }), deal({ id: 'b', stage: 'analyzer' }), deal({ id: 'c', stage: 'decider' }),
      deal({ id: 'd', stage: 'won' }), deal({ id: 'e', stage: 'dead' }), deal({ id: 'f', stage: 'dead' })];
    eq(U.counts(list), { open: 3, finder: 1, analyzer: 1, decider: 1, won: 1, dead: 2, all: 6 }, 'counts per chip');
    eq(U.filter(list, 'open').map(d => d.id), ['a', 'b', 'c'], 'In progress = found, analyzing, deciding');
    eq(list.map(U.openTarget), ['deal-analyzer', 'deal-analyzer', 'deal-screener', 'deal-screener', 'deal-screener', 'deal-screener'],
      'a found or analyzing deal opens in the Analyzer (it opens a deal by its id since W2-07); every later stage in the Decider');
    ok(!('pipelineFor' in U), 'there is no Analyzer carry for a saved deal');

    const now = Date.parse('2026-12-03T10:00:00Z');
    w.ls.set('fl_deal_open_v1', JSON.stringify({ deal_id: D1, layer: 'deal-analyzer', at: '2026-12-03T09:58:00Z' }));
    eq(L.takeOpen('deal-screener', now), null, 'a request for another tile is not taken');
    ok(w.ls.has('fl_deal_open_v1'), 'and is left for that tile');
    eq(L.takeOpen('deal-analyzer', now), D1, 'the named tile takes it');
    eq(L.takeOpen('deal-analyzer', now), null, 'once');
    w.ls.set('fl_deal_open_v1', JSON.stringify({ deal_id: D1, layer: 'deal-screener', at: '2026-12-03T09:30:00Z' }));
    eq([L.takeOpen('deal-screener', now), w.ls.has('fl_deal_open_v1')], [null, false], 'a stale request (over ten minutes) is dropped, not used');
    // with FLState: the request lives in this person's copy
    const mine = {};
    w.win.FLState = { local: k => (k in mine ? mine[k] : null), setLocal: (k, v) => { mine[k] = v; }, removeLocal: k => { delete mine[k]; }, save() {}, flush() {} };
    mine.fl_deal_open_v1 = { deal_id: D2, layer: 'deal-screener', at: new Date().toISOString() };
    eq(L.takeOpen('deal-screener'), D2, 'through FLState when the page has it');
    ok(!('fl_deal_open_v1' in mine), 'and removed from this person\'s copy');
  }

  // ── 3. The Your deals card ────────────────────────────────────────
  section('3. Your deals card');
  async function mountCard(routes, opts) {
    opts = opts || {};
    const w = makeWorld(routes, opts);
    const doc = createDocument('<div id="host"></div>');
    w.win.document = doc;
    w.win.confirms = [];
    w.win.confirm = msg => { w.win.confirms.push(msg); return opts.confirm !== false; };
    const opened = [];
    const card = vm.runInContext('FLDealsList', w.ctx).mount(Object.assign({ host: '#host' }, opts.onOpen ? { onOpen: d => opened.push(d.id) } : {}));
    await settle();
    return Object.assign(w, { doc, card, opened, host: doc.getElementById('host') });
  }
  {
    const w = await mountCard({}, { signedOut: true });
    ok(/Sign in to see your saved deals/.test(w.host.textContent), 'signed out: asks to sign in');
    eq(w.calls.length, 0, 'and sends nothing');
  }
  const LIST = [
    deal({ id: D1, stage: 'finder', address: '<img src=x onerror=alert(1)>', verdict: null }),
    deal({ id: D2, stage: 'decider', address: '40 Elm Bend', entity_code: null }),
    deal({ id: D3, stage: 'dead', address: '7 Birch Row', verdict: 'skip' }),
  ];
  {
    let lists = 0;
    const routes = { 'GET /api/deals': () => { lists++; return { status: 200, body: LIST }; },
      ['PATCH /api/deals/' + D2]: { status: 200, body: deal({ id: D2, stage: 'dead' }) } };
    const w = await mountCard(routes);
    eq(lists, 1, 'one request per load');
    ok(w.host.innerHTML.indexOf('<img') < 0 && w.host.innerHTML.indexOf('&lt;img src=x') >= 0, 'an address is escaped, never markup');
    const chips = Array.from(w.host.querySelectorAll('[data-dl-chip]')).map(b => b.textContent);
    eq(chips, ['In progress 2', 'Found 1', 'Analyzing 0', 'Deciding 1', 'Buying 0', 'Dropped 1', 'All 3'], 'chips with counts');
    eq(Array.from(w.host.querySelectorAll('[data-dl-row]')).map(r => r.getAttribute('data-dl-row')), [D1, D2], 'In progress shows the open deals only');
    ok(/Found/.test(w.host.querySelector('[data-dl-row="' + D1 + '"]').textContent) && /Borderline/.test(w.host.querySelector('[data-dl-row="' + D2 + '"]').textContent),
      'each row names its stage and verdict in plain words');
    w.host.querySelector('[data-dl-chip="dead"]').click();
    eq(Array.from(w.host.querySelectorAll('[data-dl-row]')).map(r => r.getAttribute('data-dl-row')), [D3], 'the Dropped chip shows the dropped deal');
    eq(w.host.querySelectorAll('[data-dl-drop]').length, 0, 'a dropped deal has no Drop button');
    w.host.querySelector('[data-dl-chip="open"]').click();
    w.card.setCurrent(D2);
    ok(/Open on this page/.test(w.host.querySelector('[data-dl-row="' + D2 + '"]').textContent), 'setCurrent marks the open deal');

    w.host.querySelector('[data-dl-drop="' + D2 + '"]').click();
    await settle();
    ok(/^Drop "40 Elm Bend"\?/.test(w.win.confirms[0]) && /Nothing is deleted/.test(w.win.confirms[0]), 'Drop asks first, by address: ' + w.win.confirms[0]);
    const patch = callsTo(w, /^PATCH /);
    eq(patch.map(c => [c.path, c.body]), [['/api/deals/' + D2, { stage: 'dead' }]], 'then moves the deal to Dropped (a PATCH, never a delete)');
    eq(lists, 2, 'and reloads the list');
    ok(/Dropped\. It is under Dropped/.test(w.host.textContent), 'and says so');
  }
  {
    const w = await mountCard({ 'GET /api/deals': { status: 200, body: LIST } }, { confirm: false });
    w.host.querySelector('[data-dl-drop="' + D2 + '"]').click();
    await settle();
    eq(callsTo(w, /^PATCH /).length, 0, 'a No to the question changes nothing');
  }
  {
    const w = await mountCard({ 'GET /api/deals': { status: 200, body: LIST }, ['PATCH /api/deals/' + D2]: { status: 403, body: { detail: "only the deal's creator or an admin can edit it" } } });
    w.host.querySelector('[data-dl-drop="' + D2 + '"]').click();
    await settle();
    ok(/Only the person who added this deal can change it\./.test(w.host.textContent), 'a refused drop is plain words');
  }
  {
    const w = await mountCard({ 'GET /api/deals': { status: 200, body: [deal({ id: D3, stage: 'dead' })] } });
    eq(w.host.querySelector('.fldl-chip.on').getAttribute('data-dl-chip'), 'all', 'nothing in progress: the card opens on All, not an empty group');
  }
  {
    const w = await mountCard({ 'GET /api/deals': { status: 200, body: LIST } });
    w.host.querySelector('[data-dl-open="' + D1 + '"]').click();
    ok(!w.ls.has('fl_deal_pipeline_v1'), 'Open on a found deal writes no Analyzer carry');
    eq(JSON.parse(w.ls.get('fl_deal_open_v1')), { deal_id: D1, layer: 'deal-analyzer', at: JSON.parse(w.ls.get('fl_deal_open_v1')).at }, 'it leaves the open request for the Analyzer');
    eq(w.posted, [{ type: 'tcc:open-layer', layer: 'deal-analyzer' }], 'and asks the board for the Analyzer');
    w.host.querySelector('[data-dl-open="' + D2 + '"]').click();
    eq(w.posted[1], { type: 'tcc:open-layer', layer: 'deal-screener' }, 'a deal being decided opens in the Decider');
    eq([JSON.parse(w.ls.get('fl_deal_open_v1')).deal_id, w.ls.has('fl_deal_pipeline_v1')], [D2, false], 'with its own open request and no Analyzer carry');
  }
  {
    const w = await mountCard({ 'GET /api/deals': { status: 200, body: LIST } }, { standalone: true });
    w.host.querySelector('[data-dl-open="' + D2 + '"]').click();
    eq(w.win.location.href, '../../deal-screener/artifact/index.html?deal=' + D2, 'no board around the tile: goes to the Decider page with ?deal=');
  }
  {
    const w = await mountCard({ 'GET /api/deals': { status: 200, body: LIST } }, { onOpen: true });
    w.host.querySelector('[data-dl-open="' + D2 + '"]').click();
    eq([w.opened, w.posted.length], [[D2], 0], 'a page\'s own onOpen gets the deal and nothing is posted');
  }
  {
    let n = 0;
    const w = await mountCard({ 'GET /api/deals': () => (++n === 1 ? { status: 500, body: { request_id: 'req-1' } } : { status: 200, body: [] }) });
    ok(/Something went wrong on the server/.test(w.host.textContent) && w.host.querySelector('[data-dl-reload]'), 'a failed load says so and offers Try again');
    w.host.querySelector('[data-dl-reload]').click();
    await settle();
    ok(/No deals yet/.test(w.host.textContent), 'Try again loads; an empty account says so');
  }

  // ── 4. Deal Finder ────────────────────────────────────────────────
  section('4. Deal Finder');
  const ENTS = { status: 200, body: [{ code: 'RG1', name: 'Rivergate Holdings' }, { code: 'OLD', name: 'Closed Co', active: false }] };
  {
    let lists = 0;
    const routes = { '/api/entities': ENTS, 'GET /api/deals': () => { lists++; return { status: 200, body: [] }; },
      'POST /api/deals': b => ({ status: 201, body: Object.assign({ id: NEW }, b) }) };
    const w = await openPage(FINDER, FINDER_MARK, routes);
    eq(Array.from(w.$('dm-entity').querySelectorAll('option')).map(o => o.value), ['', 'RG1'], 'companies from the API (inactive skipped), after "no company"');
    ok(/No deals yet\. Enter a property by hand above/.test(w.$('df-deals').textContent), 'the Your deals card is mounted');
    const before = w.calls.length;
    w.$('df-find').click();
    await settle();
    ok(/Listing search is not connected yet, so nothing was searched/.test(w.$('df-scrape-msg').textContent), 'Find listings says it is not connected');
    eq(w.calls.length, before, 'and asks nothing of anyone');
    ok(!/Zillow|Realtor\.com|Redfin|Facebook|Craigslist/.test(w.$('df-scrape').textContent), 'and names no site it does not search');

    w.$('dm-go').click();
    await settle();
    ok(/Enter the address or the price first/.test(w.$('dm-status').textContent), 'nothing typed: asks for an address or a price');
    eq(callsTo(w, /^POST /).length, 0, 'and sends nothing');

    type(w.$('df-target'), '160000'); type(w.$('df-cap'), '8');
    w.$('dm-addr').value = '12 Rivergate Way'; w.$('dm-price').value = '150,000'; w.$('dm-rent').value = '1500';
    w.$('dm-units').value = '2'; w.$('dm-beds').value = '3'; w.$('dm-baths').value = '2'; w.$('dm-sqft').value = '1400';
    w.$('dm-entity').value = 'RG1';
    w.$('dm-go').click();
    await settle();
    const post = callsTo(w, /^POST \/api\/deals$/);
    eq(post.length, 1, 'one create');
    const b = post[0].body;
    eq([b.address, b.source, b.stage, b.entity_code, b.buy_box.price, b.buy_box.target, b.buy_box.cap],
      ['12 Rivergate Way', 'manual', 'finder', 'RG1', 150000, 160000, 8], 'the deal goes up with its company and the buy box (with the price)');
    eq(b.analysis, { address: '12 Rivergate Way', source: 'manual', entered_in: 'finder', price: 150000, rentMonthly: 1500, units: 2, beds: 3, baths: 2, sqft: 1400 },
      'the extra fields ride on the deal under the Analyzer\'s key names');
    const pipe = JSON.parse(w.ls.get('fl_deal_pipeline_v1'));
    eq([pipe.deal_id, pipe.rent, pipe.units, pipe.entity_code], [undefined, 1500, 2, 'RG1'], 'the Analyzer carry has the extra fields and names no saved deal');
    eq(JSON.parse(w.ls.get('fl_deal_open_v1')), { deal_id: NEW, layer: 'deal-analyzer', at: JSON.parse(w.ls.get('fl_deal_open_v1')).at }, 'the saved (found) deal is left for the Analyzer to open');
    eq(w.posted.filter(m => m.type === 'tcc:open-layer'), [{ type: 'tcc:open-layer', layer: 'deal-analyzer' }], 'then the Analyzer opens it');
    ok(/^Saved to your deals\. Opening it in the Deal Analyzer/.test(w.$('dm-status').textContent), 'and the card says so: ' + w.$('dm-status').textContent);
    eq(lists, 2, 'and Your deals reloads');
  }
  {
    const routes = { '/api/entities': ENTS, 'GET /api/deals': { status: 200, body: [] },
      'POST /api/deals': { status: 403, body: { detail: 'creating records requires edit access (view is read-only)' } } };
    const w = await openPage(FINDER, FINDER_MARK, routes);
    w.$('dm-addr').value = '40 Elm Bend'; w.$('dm-price').value = '99000';
    w.$('dm-go').click();
    await settle();
    ok(/^Not saved to your account\. You can see this company's records but not add to them\./.test(w.$('dm-status').textContent), 'a refused save is plain words: ' + w.$('dm-status').textContent);
    eq(w.posted.filter(m => m.type === 'tcc:open-layer').length, 0, 'and nothing opens on its own');
    ok(!w.$('dm-go-anyway').classList.contains('df-hide'), 'the person can go on without saving');
    ok(!('deal_id' in JSON.parse(w.ls.get('fl_deal_pipeline_v1'))), 'the carry names no deal');
    w.$('dm-go-anyway').click();
    eq(w.posted.filter(m => m.type === 'tcc:open-layer'), [{ type: 'tcc:open-layer', layer: 'deal-analyzer' }], 'and then the Analyzer opens');
    ok(/on this device only/.test(w.$('dm-status').textContent), 'saying it is on this device only');
  }
  {
    const routes = { 'POST /api/deals': { status: 422, body: { detail: 'address is too long' } }, 'GET /api/deals': { status: 200, body: [] }, '/api/entities': ENTS };
    const w = await openPage(FINDER, FINDER_MARK, routes);
    w.$('dm-addr').value = 'x'; w.$('dm-go').click();
    await settle();
    ok(/Not saved to your account\. Address is too long\./.test(w.$('dm-status').textContent), 'the server\'s own words for a 422');
    w.$('dm-addr').value = ''; w.$('dm-price').value = '80000'; w.$('dm-rent').value = '';
    w.$('dm-go').click();
    await settle();
    const last = callsTo(w, /^POST /).pop().body;
    eq([last.address, 'entity_code' in last, 'rentMonthly' in last.analysis], [null, false, false], 'blank boxes are left out, never sent as zero');
  }
  {
    const w = await openPage(FINDER, FINDER_MARK, {}, { signedOut: true });
    w.$('df-manual-toggle').click();
    w.$('dm-addr').value = '12 Rivergate Way';
    w.$('dm-go').click();
    await settle();
    eq(w.calls.length, 0, 'signed out: no request');
    ok(/you are signed out/.test(w.$('dm-status').textContent), 'says it is not saved to the account');
    eq(JSON.parse(w.ls.get('fl_deal_pipeline_v1')).address, '12 Rivergate Way', 'the carry stays on this device');
    eq(w.posted.filter(m => m.type === 'tcc:open-layer'), [{ type: 'tcc:open-layer', layer: 'deal-analyzer' }], 'and the Analyzer opens');
    ok(/Sign in to put the deal under one of your companies/.test(w.$('dm-entity-note').textContent), 'the company picker says why it is empty');
  }
  {
    const w = await openPage(FINDER, FINDER_MARK, { '/api/entities': { status: 403, body: { detail: 'No entity access granted' } }, 'GET /api/deals': { status: 200, body: [] } });
    eq(w.$('dm-entity-note').textContent, "You don't have access to any companies yet.", 'a 403 on companies uses the frozen words');
  }

  // ── 5. Deal Decider ───────────────────────────────────────────────
  section('5. Deal Decider');
  function deciderRoutes(over, rowOver) {
    let row = deal(rowOver), bump = 0;
    const r = {
      '/api/entities': ENTS,
      'GET /api/deals': () => ({ status: 200, body: [row] }),
      ['GET /api/deals/' + D1]: () => ({ status: 200, body: row }),
      ['GET /api/deals/' + D1 + '/underwrite']: { status: 200, body: underwriteAnswer() },
      ['GET /api/deals/' + D1 + '/events?limit=25']: { status: 200, body: EVENTS },
      '/api/dashboard/scoped': dashboard({ value: 820000, threshold: 600000, status: 'GREEN', headroom: 220000 },
        { liquidity_reserve: 600000, per_door_floor: 300, per_door_target_low: 400, per_door_target_high: 500, ltv_target_max: 0.5, ltv_covenant_max: 0.65 }),
      ['PATCH /api/deals/' + D1]: b => { row = Object.assign({}, row, b, { decision: b.decision || row.decision, analysis: b.analysis || row.analysis, updated_at: '2026-12-03T12:00:' + String(10 + (++bump)) + 'Z' }); return { status: 200, body: row }; },
      ['POST /api/deals/' + D1 + '/promote']: () => { row = Object.assign({}, row, { decision: Object.assign({}, row.decision, { promoted_property_id: PROP }) }); return { status: 201, body: { deal_id: D1, property_id: PROP, property: { id: PROP } } }; },
    };
    Object.assign(r, over || {});
    r.row = () => row;
    return r;
  }
  {
    const routes = deciderRoutes();
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1 });
    eq(callsTo(w, /^GET \/api\/deals\/1111/).map(c => c.path).sort(),
      ['/api/deals/' + D1, '/api/deals/' + D1 + '/events?limit=25', '/api/deals/' + D1 + '/underwrite'].sort(), '?deal= reads the deal, its verdict and its history');
    eq([w.$('title').value, w.$('purchase').value, w.$('rents').value, w.$('market-value').value, w.$('entity').value],
      ['12 Rivergate Way', '150000', '1500', '190000', 'RG1'], 'the form holds the deal\'s own numbers and company');
    ok(/^Saved in Your deals · Deciding · RG1/.test(w.$('rec-status').textContent), 'the record names the stage and company: ' + w.$('rec-status').textContent);
    ok(/Saved verdict: Borderline/.test(w.$('rec-verdict').textContent), 'the server verdict is the record');
    ok(/This deal has no minimum cap rate in its buy box/.test(w.$('rec-verdict').querySelector('[data-gate="cap_rate"]').textContent), 'an UNKNOWN gate says what is missing');
    ok(/stricter on DSCR/.test(w.$('rec-bands').textContent) && /standard thresholds/.test(w.$('rec-bands').textContent), 'the band difference and the coverage note are said plainly');
    ok(/Moved from Found to Analyzing/.test(w.$('rec-events').textContent) && /Changed the numbers, company/.test(w.$('rec-events').textContent), 'the history in plain words');
    eq(w.urls.pop(), '/layers/x/artifact/index.html?deal=' + D1, 'the address bar keeps ?deal=');
    eq(w.$('liq-current').value, '820000', 'Current Liquidity is filled from the dashboard');
    ok(/Filled from your linked accounts: \$820,000/.test(w.$('liq-note').textContent), 'and says where it came from');
    eq([w.$('gate-liq-rule').textContent, w.$('c-liq-floor').textContent], ['Liquidity ≥ $600K', '$600,000'], 'the account\'s own cash reserve is the line');
    ok(visible(w.$('rec-decide')) && !visible(w.$('rec-promote')), 'a deal being decided offers the two decisions, not the promote');
    ok(!visible(w.$('rec-diff')), 'the numbers on screen are the saved ones: nothing to save');
    eq(callsTo(w, /^PATCH /).length, 0, 'opening a deal changes nothing on it');
    ok(/Open on this page/.test(w.$('deals-host').textContent), 'Your deals marks the deal open here');
    w.$('rents').value = '999';
    w.$('deals-host').querySelector('[data-dl-open="' + D1 + '"]').click();
    await settle();
    eq([w.$('rents').value, w.$('liq-current').value, w.posted.filter(m => m.type === 'tcc:open-layer').length],
      ['1500', '820000', 0], 'Open in Your deals loads the deal here (its numbers back), keeps the person\'s cash figure, opens no other tile');

    // the debounced save keeps the server's decision notes and never sends the preview's verdict
    type(w.$('notes'), 'Seller wants a quick close');
    await wait(30);
    const sync = callsTo(w, /^PATCH /);
    eq(sync.length, 1, 'an edit saves once (debounced)');
    eq([sync[0].body.decision.notes, sync[0].body.decision.legacy_note, 'stage' in sync[0].body, 'verdict' in sync[0].body],
      ['Seller wants a quick close', 'kept', false, false], 'the decision notes are merged over the saved ones; no stage move, no preview verdict');

    // numbers that differ are saved only on request
    type(w.$('rents'), '1650');
    await wait(30);
    ok(visible(w.$('rec-diff')) && /rent/.test(w.$('rec-diff-txt').textContent), 'a changed number is pointed out: ' + w.$('rec-diff-txt').textContent);
    const patchesBefore = callsTo(w, /^PATCH /).length;
    w.$('rec-push').click();
    await settle();
    const push = callsTo(w, /^PATCH /).slice(patchesBefore).find(c => c.body.analysis);
    ok(!!push, 'Save these numbers sends the numbers');
    eq([push.body.analysis.rentMonthly, push.body.analysis.beds, push.body.analysis.edited_in, push.body.analysis.dscr],
      [1650, 3, 'decider', 1.95], 'merged over what the deal holds (the Analyzer\'s other keys kept), with the figures that follow');
    ok(callsTo(w, /\/underwrite$/).length >= 2, 'and the saved verdict is read again');
    ok(!visible(w.$('rec-diff')), 'nothing left to save');

    // We're buying it, then Add it to my properties
    w.$('rec-won').click();
    await settle();
    ok(/^Mark this deal as bought\?/.test(w.win.confirms.pop()), 'We\'re buying it asks first');
    const won = callsTo(w, /^PATCH /).pop().body;
    eq([won.stage, won.verdict, won.decision.outcome, won.decision.record_verdict, won.decision.legacy_note, won.decision.record_gates.cap_rate],
      ['won', 'marginal', 'won', 'marginal', 'kept', 'UNKNOWN'], 'the stage moves to won with the server verdict kept beside the decision');
    ok(!visible(w.$('rec-decide')) && visible(w.$('rec-promote')) && visible(w.$('rec-undo')), 'then the promote is offered');
    ok(/Marked as bought/.test(w.$('rec-msg').textContent), 'and the screen says so');
    const n = callsTo(w, /^PATCH /).length;
    type(w.$('notes'), 'more notes after deciding');
    await wait(30);
    eq(callsTo(w, /^PATCH /).length, n, 'a bought deal is not rewritten by the preview');
    w.$('rec-promote').click();
    await settle();
    eq(callsTo(w, /^POST /).map(c => c.path), ['/api/deals/' + D1 + '/promote'], 'Add it to my properties promotes the deal');
    ok(/Added to your properties/.test(w.$('rec-msg').textContent), 'and says so');
    ok(visible(w.$('rec-open-prop')) && !visible(w.$('rec-promote')), 'the Property File is offered, the promote is gone');
    w.$('rec-open-prop').click();
    eq(w.posted.filter(m => m.type === 'tcc:open-layer').pop(), { type: 'tcc:open-layer', layer: 'property-file' }, 'and opens the Property File');
  }
  {
    const routes = deciderRoutes({ ['POST /api/deals/' + D1 + '/promote']: { status: 409, body: { detail: 'this deal already promoted to property ' + PROP + ' — a deal promotes exactly once' } } });
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1 });
    w.$('rec-won').click();
    await settle();
    w.$('rec-promote').click();
    await settle();
    eq(w.$('rec-msg').textContent, 'This deal has already been added to your properties.', 'a second promote is refused in plain words');
  }
  {
    const routes = deciderRoutes();
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1 });
    w.$('rec-pass-reason').value = 'Roof too far gone';
    w.$('rec-pass').click();
    await settle();
    const pass = callsTo(w, /^PATCH /).pop().body;
    eq([pass.stage, pass.decision.outcome, pass.decision.pass_reason, 'verdict' in pass], ['dead', 'passed', 'Roof too far gone', false], 'Pass on it moves the deal to Dropped with the reason');
    eq(w.$('rec-outcome').textContent, 'You passed on this deal: Roof too far gone', 'and says so');
    ok(visible(w.$('rec-reopen')) && !visible(w.$('rec-decide')), 'with a way to look at it again');
    w.$('rec-reopen').click();
    await settle();
    eq(callsTo(w, /^PATCH /).pop().body.stage, 'decider', 'Look at it again moves it back to Deciding');
  }
  {
    const routes = deciderRoutes({ ['PATCH /api/deals/' + D1]: { status: 403, body: { detail: "only the deal's creator or an admin can edit it" } } });
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1 });
    w.$('rec-won').click();
    await settle();
    eq(w.$('rec-msg').textContent, 'Nothing was changed. Only the person who added this deal can change it.', 'a refused decision is plain words');
    ok(visible(w.$('rec-decide')), 'and the deal stays undecided on screen');
  }
  {
    // Drop in Your deals on the deal open here: the page takes the newer row and stops offering the decisions
    const w = await openPage(DECIDER, DECIDER_MARK, deciderRoutes(), { search: '?deal=' + D1 });
    w.$('deals-host').querySelector('[data-dl-drop="' + D1 + '"]').click();
    await settle();
    eq(callsTo(w, /^PATCH /).map(c => c.body), [{ stage: 'dead' }], 'the card drops the deal');
    eq([w.$('rec-outcome').textContent, visible(w.$('rec-decide')), visible(w.$('rec-reopen'))], ['This deal was dropped.', false, true],
      'and the record follows: dropped, no decisions offered, a way back');
    type(w.$('notes'), 'after the drop');
    await wait(30);
    eq(callsTo(w, /^PATCH /).length, 1, 'and the preview does not rewrite the dropped deal');
  }
  {
    const w = await openPage(DECIDER, DECIDER_MARK, deciderRoutes(), { search: '?deal=abc' });
    eq(callsTo(w, /\/api\/deals\/abc/).length, 0, 'a link that is not a deal id asks nothing');
    ok(/That link doesn't point to a deal/.test(w.$('rec-msg').textContent), 'and says so');
  }
  {
    const w = await openPage(DECIDER, DECIDER_MARK, deciderRoutes({ ['GET /api/deals/' + D1]: { status: 404, body: { detail: 'deal not found' } } }), { search: '?deal=' + D1 });
    ok(/That deal isn't in your account/.test(w.$('rec-msg').textContent), 'a deal out of reach: plain words');
    ok(/^Not saved as a deal yet/.test(w.$('rec-status').textContent), 'and the page is not tied to it');
  }
  {
    // a typed deal is saved on request
    let created = null;
    const routes = deciderRoutes({
      'POST /api/deals': b => { created = b; return { status: 201, body: Object.assign(deal(), b, { id: D1 }) }; },
      '/api/dashboard/scoped': { status: 403, body: { detail: 'financials_sensitive required' } },
    });
    const w = await openPage(DECIDER, DECIDER_MARK, routes);
    ok(/^Not saved as a deal yet/.test(w.$('rec-status').textContent) && visible(w.$('rec-save-row')), 'no deal yet: Save as a deal is offered');
    ok(w.$('rec-save').disabled, 'and waits for an address');
    ok(/don't have access to company finances/.test(w.$('liq-note').textContent), 'a 403 on the dashboard says why the cash is not shown');
    type(w.$('title'), '40 Elm Bend');
    type(w.$('purchase'), '120000'); type(w.$('rents'), '1400'); type(w.$('opex'), '350'); type(w.$('debt'), '500');
    type(w.$('down'), '30000');
    ok(/company finances are not shared with you/.test(w.$('gate-headroom-status').textContent), 'the headroom gate names the same reason');
    w.$('entity').value = 'RG1';
    ok(!w.$('rec-save').disabled, 'an address enables the save');
    eq(callsTo(w, /^POST /).length, 0, 'typing alone creates nothing');
    w.$('rec-save').click();
    await settle();
    eq([created.address, created.source, created.stage, created.entity_code, created.analysis.price, created.analysis.rentMonthly,
        created.analysis.vacPct, created.analysis.opexMonthly, created.analysis.debtMonthly, created.analysis.dscr, created.analysis.entered_in],
      ['40 Elm Bend', 'decider', 'decider', 'RG1', 120000, 1400, 5, 350, 500, 1.96, 'decider'], 'the deal goes up with its numbers under the Analyzer\'s keys');
    eq(created.analysis.value, null, 'a blank market value is null, never zero');
    ok(/Saved to your deals/.test(w.$('rec-msg').textContent), 'and the screen says so');
    ok(callsTo(w, /\/underwrite$/).length === 1, 'then the saved verdict is read');
    eq(w.urls.pop(), '/layers/x/artifact/index.html?deal=' + D1, 'the address bar names the new deal');
  }
  {
    const w = await openPage(DECIDER, DECIDER_MARK, deciderRoutes({ 'POST /api/deals': { status: 404, body: { detail: 'A record this refers to was not found.' } } }));
    type(w.$('title'), '40 Elm Bend');
    w.$('rec-save').click();
    await settle();
    eq(w.$('rec-msg').textContent, "Not saved. That company isn't in your account. Pick another, or none.", 'a refused save is plain words');
  }
  {
    // another tile asked for this deal (the Finder's Your deals card)
    const w = await openPage(DECIDER, DECIDER_MARK, deciderRoutes(), { storage: [['fl_deal_open_v1', { deal_id: D1, layer: 'deal-screener', at: new Date().toISOString() }]] });
    eq(w.$('title').value, '12 Rivergate Way', 'an open request from another tile opens the deal');
    ok(!w.ls.has('fl_deal_open_v1'), 'and is used once');
  }
  {
    // the Analyzer's carry: ready -> the deal is worked on, with the carried numbers; not ready -> nothing
    const carry = { ready: true, deal_id: D1, address: '12 Rivergate Way', price: 155000, rentMonthly: 1525, vacPct: 5, opexMonthly: 410, debtMonthly: 610 };
    const w = await openPage(DECIDER, DECIDER_MARK, deciderRoutes(), { storage: [['fl_deal_analysis_v1', carry]] });
    eq(w.$('purchase').value, '155000', 'the carried numbers fill the form');
    ok(callsTo(w, /^GET \/api\/deals\/1111[^/]*$/).length === 1 && /^Saved in Your deals/.test(w.$('rec-status').textContent), 'and its deal is read and worked on');
    ok(visible(w.$('rec-diff')), 'numbers carried from the Analyzer that differ from the saved deal are pointed out');
    const w2 = await openPage(DECIDER, DECIDER_MARK, deciderRoutes(), { storage: [['fl_deal_analysis_v1', { ready: false, deal_id: D1 }]] });
    eq(callsTo(w2, /^GET \/api\/deals\/1111/).length, 0, 'a not-ready carry ties the page to no deal');
  }
  {
    // the browser draft remembers the saved deal it belongs to, so a later visit never saves it as a second deal
    const w = await openPage(DECIDER, DECIDER_MARK, deciderRoutes(), { search: '?deal=' + D1 });
    eq(JSON.parse(w.ls.get('ech-deal-screener-v1'))._deal_id, D1, 'the draft keeps the id of the deal on screen');
    const draft = { title: '12 Rivergate Way', purchase: '150000', rents: '1700', vacancy: '5', opex: '400', debt: '600', _deal_id: D1 };
    const w2 = await openPage(DECIDER, DECIDER_MARK, deciderRoutes(), { storage: [['ech-deal-screener-v1', draft]] });
    ok(callsTo(w2, /^GET \/api\/deals\/1111[^/]*$/).length === 1 && /^Saved in Your deals/.test(w2.$('rec-status').textContent),
      'a later visit works on that deal again');
    eq(w2.$('rents').value, '1700', 'with the draft\'s own numbers on screen');
    ok(visible(w2.$('rec-diff')) && /rent/.test(w2.$('rec-diff-txt').textContent) && !visible(w2.$('rec-save-row')),
      'the unsaved change is pointed out, and there is no "Save as a deal" to make a second one');
    const gone = await openPage(DECIDER, DECIDER_MARK, deciderRoutes({ ['GET /api/deals/' + D1]: { status: 404, body: { detail: 'deal not found' } } }),
      { storage: [['ech-deal-screener-v1', draft]] });
    ok(/not tied to a deal now/.test(gone.$('rec-msg').textContent) && visible(gone.$('rec-save-row')), 'a deal that is gone unties the draft, in plain words');
    const down = await openPage(DECIDER, DECIDER_MARK, deciderRoutes({ ['GET /api/deals/' + D1]: { status: 500, body: {} } }),
      { storage: [['ech-deal-screener-v1', draft]] });
    ok(/^The saved deal could not be loaded/.test(down.$('rec-status').textContent) && !visible(down.$('rec-save-row')),
      'no answer keeps the draft tied to its deal (no duplicate save offered) and says so');
  }
  {
    const w = await openPage(DECIDER, DECIDER_MARK, {}, { signedOut: true, search: '?deal=' + D1 });
    eq(w.calls.length, 0, 'signed out: nothing is asked');
    ok(/Sign in to open this deal/.test(w.$('rec-msg').textContent) && /^Sign in to save this deal/.test(w.$('rec-status').textContent), 'and the record says to sign in');
    ok(/Sign in to fill this from your linked accounts/.test(w.$('liq-note').textContent), 'the cash note says so too');
    ok(!visible(w.$('rec-save-row')), 'no save button while signed out');
  }
  {
    const routes = deciderRoutes({ '/api/dashboard/scoped': dashboard({ value: null, threshold: 500000, status: 'UNKNOWN' }) });
    const w = await openPage(DECIDER, DECIDER_MARK, routes);
    ok(/bank balances aren't connected yet/.test(w.$('liq-note').textContent), 'no bank balances: said plainly');
    eq(w.$('liq-current').value, '', 'and nothing is filled in');
  }

  // ── 7. Review round 1: what the reviewers broke, kept broken-proof ──
  section('7. Saved deals stay their own (review round 1)');
  const pick = (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
  const ENTS2 = { status: 200, body: [{ code: 'RG1', name: 'Rivergate Holdings' }, { code: 'RG2', name: 'Rivergate Two' }] };
  // the Deal Analyzer's leftover figures from the last property someone worked on there
  const STALE = { price: 99000, rent: 2600, units: 2, downPct: 20, rate: 7, term: 30, vac: 5, address: '9 Old Lane', source: 'mls', schema: 2 };
  const storageOf = w => Array.from(w.ls.entries());
  {
    // Open on a found deal in the Finder's Your deals: it opens in the Analyzer by its id (W2-07), with the deal's own
    // numbers, never the Analyzer's leftover figures, and opening it sends nothing
    const found = deal({ id: D1, stage: 'finder', analysis: { address: '12 Rivergate Way', price: 150000, rentMonthly: 1500 }, verdict: null, decision: null });
    const routes = deciderRoutes({ 'GET /api/deals': () => ({ status: 200, body: [found] }) }, found);
    const f = await openPage(FINDER, FINDER_MARK, routes, { storage: [['fl_analyzer_assumptions_v1', STALE]] });
    f.$('df-deals').querySelector('[data-dl-open="' + D1 + '"]').click();
    eq(f.posted.filter(m => m.type === 'tcc:open-layer'), [{ type: 'tcc:open-layer', layer: 'deal-analyzer' }], 'Open on a found deal opens it in the Analyzer');
    ok(!f.ls.has('fl_deal_pipeline_v1'), 'and leaves the Analyzer no carry that names it');
    const after = storageOf(f);
    const a = await openPage(ANALYZER, ANALYZER_MARK, routes, { storage: after });
    await wait(40);
    const abox = k => a.doc.querySelector('[data-key="' + k + '"]').value;
    eq([abox('address'), abox('price'), abox('rent')], ['12 Rivergate Way', '150000', '1500'], "the Analyzer takes the open request and shows the deal's own numbers, not its leftovers");
    eq(callsTo(a, /^PATCH /).map(c => c.path), [], 'and sends nothing onto the saved deal');
    const d = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1 });
    eq([d.$('title').value, d.$('purchase').value, d.$('rents').value], ['12 Rivergate Way', '150000', '1500'], 'the Decider opens the deal with its own numbers');
    ok(!visible(d.$('rec-diff')), 'a deal with no vacancy or units saved is not called different before anyone types: ' + d.$('rec-diff-txt').textContent);
    await wait(40);
    eq(callsTo(d, /^PATCH /).length, 0, 'and opening it changes nothing on it');
    // the numbers the deal is missing are added when the person saves numbers, the ones it has are kept
    type(d.$('opex'), '400'); type(d.$('debt'), '600');
    ok(/operating costs, debt payment\.$/.test(d.$('rec-diff-txt').textContent), 'only what was typed is called different: ' + d.$('rec-diff-txt').textContent);
    d.$('rec-push').click();
    await settle();
    const push = callsTo(d, /^PATCH /).find(c => c.body.analysis) || { body: { analysis: {} } };
    eq([push.body.analysis.price, push.body.analysis.rentMonthly, push.body.analysis.vacPct, push.body.analysis.units, push.body.analysis.opexMonthly, push.body.analysis.debtMonthly, push.body.analysis.dscr],
      [150000, 1500, 5, 1, 400, 600, 1.71], 'Save these numbers fills in what the deal had no figure for (vacancy, units), with the figures that follow');
  }
  {
    // a deal just saved in the Finder opens in the Analyzer by its id; it never rewrites it with another deal's figures
    let made = null;
    const routes = deciderRoutes({ 'POST /api/deals': b => { made = Object.assign(deal(), b, { id: NEW, decision: null, verdict: null }); return { status: 201, body: made }; },
      'GET /api/deals': () => ({ status: 200, body: made ? [made] : [] }),
      ['GET /api/deals/' + NEW]: () => (made ? { status: 200, body: made } : { status: 404, body: { detail: 'deal not found' } }) });
    const f = await openPage(FINDER, FINDER_MARK, routes, { storage: [['fl_analyzer_assumptions_v1', STALE]] });
    f.$('dm-addr').value = '40 Elm Bend'; f.$('dm-price').value = '99000'; f.$('dm-rent').value = '1500';
    f.$('dm-go').click();
    await settle();
    ok(!('deal_id' in JSON.parse(f.ls.get('fl_deal_pipeline_v1'))), 'the Analyzer carry names no saved deal');
    const req = JSON.parse(f.ls.get('fl_deal_open_v1') || '{}');
    eq([req.deal_id, req.layer], [NEW, 'deal-analyzer'], 'the saved deal is left for the Analyzer to open');
    const a = await openPage(ANALYZER, ANALYZER_MARK, routes, { storage: storageOf(f) });
    await wait(40);
    const abox = k => a.doc.querySelector('[data-key="' + k + '"]').value;
    eq([abox('address'), abox('price'), abox('rent')], ['40 Elm Bend', '99000', '1500'], 'the Analyzer opens the saved deal with what was typed in the Finder, not its leftovers');
    eq(callsTo(a, /^PATCH /).map(c => c.path), [], 'the Analyzer opened next does not overwrite the rent the person typed');
  }
  {
    // a kept draft re-attached to its deal shows the deal's own company; a notes save never moves the deal
    const draft = { title: '12 Rivergate Way', entity: 'RG1', purchase: '150000', rents: '1500', vacancy: '5', opex: '400', debt: '600', _deal_id: D1 };
    const w = await openPage(DECIDER, DECIDER_MARK, deciderRoutes({ '/api/entities': ENTS2 }, { entity_code: 'RG2' }), { storage: [['ech-deal-screener-v1', draft]] });
    ok(/· RG2/.test(w.$('rec-status').textContent), 'the deal is under RG2 now: ' + w.$('rec-status').textContent);
    eq(w.$('entity').value, 'RG2', 'and the picker says so, not the draft\'s RG1');
    type(w.$('notes'), 'Called the seller');
    await wait(40);
    const p = callsTo(w, /^PATCH /);
    eq(p.map(c => 'entity_code' in c.body), [false], 'a notes save leaves the company alone');
  }
  {
    // the Analyzer's carry loaded over a draft of another deal: the carried deal keeps its own company
    const draft = { title: 'Old typed deal', entity: 'RG2', purchase: '80000' };
    const carry = { ready: true, deal_id: D1, address: '12 Rivergate Way', price: 155000, rentMonthly: 1525, vacPct: 5, opexMonthly: 410, debtMonthly: 610 };
    const w = await openPage(DECIDER, DECIDER_MARK, deciderRoutes({ '/api/entities': ENTS2 }), { storage: [['ech-deal-screener-v1', draft], ['fl_deal_analysis_v1', carry]] });
    w.$('analyzer-carry-load').click();
    await settle();
    eq([w.$('entity').value, /· RG1/.test(w.$('rec-status').textContent)], ['RG1', true], 'Load into the Decider shows the carried deal\'s own company');
    type(w.$('notes'), 'Numbers from the Analyzer');
    await wait(40);
    const p = callsTo(w, /^PATCH /);
    eq(p.map(c => 'entity_code' in c.body), [false], 'and the next save never moves it to the draft\'s company');
  }
  {
    // picking a company is what moves a deal; a refused move says why, puts the picker back and lets the notes through
    const routes = deciderRoutes({ '/api/entities': ENTS2 });
    const okPatch = routes['PATCH /api/deals/' + D1];
    routes['PATCH /api/deals/' + D1] = b => ('entity_code' in b ? { status: 403, body: { detail: 'moving a record to an entity requires edit access there' } } : okPatch(b));
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1 });
    pick(w.$('entity'), 'RG2');
    await wait(40);
    ok(/edit access on that company/.test(w.$('rec-msg').textContent) && !/Only the person who added/.test(w.$('rec-msg').textContent),
      'a refused company change says the person needs edit access there: ' + w.$('rec-msg').textContent);
    eq(w.$('entity').value, 'RG1', 'and the picker goes back to the deal\'s own company');
    type(w.$('notes'), 'still saving notes');
    await wait(40);
    const bodies = callsTo(w, /^PATCH /).map(c => c.body);
    eq(bodies.map(b => b.entity_code || null), ['RG2'].concat(bodies.slice(1).map(() => null)), 'the move was asked once, never again');
    eq(routes.row().decision.notes, 'still saving notes', 'and the notes are saved on the deal');
    const w2 = await openPage(DECIDER, DECIDER_MARK, deciderRoutes({ '/api/entities': ENTS2 }), { search: '?deal=' + D1 });
    pick(w2.$('entity'), 'RG2');
    await wait(40);
    eq(callsTo(w2, /^PATCH /).map(c => c.body.entity_code), ['RG2'], 'a company the person picks is saved');
  }
  {
    // a deal saved from the Decider carries the person's buy box, so the price and cap-rate checks can be scored
    let created = null;
    const routes = deciderRoutes({ 'POST /api/deals': b => { created = b; return { status: 201, body: Object.assign(deal(), b, { id: D1 }) }; } });
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { storage: [['fl_buybox_v1', { target: 160000, cap: 8, where: 'Rivergate' }]] });
    type(w.$('title'), '40 Elm Bend'); type(w.$('purchase'), '120000');
    w.$('rec-save').click();
    await settle();
    eq(created.buy_box, { target: 160000, cap: 8, where: 'Rivergate', price: 120000 }, 'the create sends the saved buy box with the price');
  }
  {
    // a deal with no buy box: the record says what is missing and offers the person's own buy box
    const noBox = underwriteAnswer({
      verdict: 'marginal',
      gates: Object.assign({}, underwriteAnswer().gates, {
        price: { value: 150000, threshold: null, status: 'UNKNOWN', headroom: null, label: 'Price vs buy box' },
        cap_rate: { value: 0.082, threshold: null, status: 'UNKNOWN', headroom: null, label: 'Cap rate vs buy box' } }),
      inputs: Object.assign({}, underwriteAnswer().inputs, { max_price: null, min_cap: null }) });
    const routes = deciderRoutes({ ['GET /api/deals/' + D1 + '/underwrite']: { status: 200, body: noBox } }, { buy_box: null });
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1, storage: [['fl_buybox_v1', { target: 160000, cap: 8 }]] });
    eq(w.$('rec-verdict').querySelector('[data-gate="price"]').querySelector('.gate-why').textContent, 'This deal has no top price in its buy box.', 'an UNKNOWN price check says what the deal is missing');
    ok(visible(w.$('rec-box')) && /top price \$160,000/.test(w.$('rec-box-txt').textContent) && /minimum cap rate 8%/.test(w.$('rec-box-txt').textContent),
      'and offers the person\'s own buy box: ' + w.$('rec-box-txt').textContent);
    const reads = callsTo(w, /\/underwrite$/).length;
    w.$('rec-box-use').click();
    await settle();
    eq(callsTo(w, /^PATCH /).map(c => c.body), [{ buy_box: { target: 160000, cap: 8 } }], 'Use my buy box saves it on the deal');
    ok(callsTo(w, /\/underwrite$/).length > reads, 'and the saved verdict is read again');
    const bare = await openPage(DECIDER, DECIDER_MARK, deciderRoutes({ ['GET /api/deals/' + D1 + '/underwrite']: { status: 200, body: noBox } }, { buy_box: null }), { search: '?deal=' + D1 });
    ok(visible(bare.$('rec-box')) && !visible(bare.$('rec-box-use')) && /Deal Finder/.test(bare.$('rec-box-txt').textContent),
      'no buy box saved anywhere: it says where to set one, and offers nothing it cannot do');
  }
  {
    // Save these numbers changes only what changed: an untouched figure keeps its exact saved value
    const routes = deciderRoutes({}, { analysis: Object.assign({}, deal().analysis, { opexMonthly: 433.33, debtMonthly: 598.65 }) });
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1 });
    ok(!visible(w.$('rec-diff')), 'figures shown rounded to the dollar are not differences');
    type(w.$('rents'), '1650');
    w.$('rec-push').click();
    await settle();
    const a = (callsTo(w, /^PATCH /).find(c => c.body.analysis) || { body: { analysis: {} } }).body.analysis;
    eq([a.rentMonthly, a.opexMonthly, a.debtMonthly, a.beds], [1650, 433.33, 598.65, 3], 'only the rent is rewritten; the operating costs and debt payment keep their saved cents');
  }
  {
    // notes typed just before opening another deal are saved, not dropped
    const d2 = deal({ id: D2, address: '40 Elm Bend', decision: null });
    const routes = deciderRoutes();
    routes['GET /api/deals'] = () => ({ status: 200, body: [routes.row(), d2] });
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1 });
    type(w.$('notes'), 'Seller will carry a note');
    w.$('deals-host').querySelector('[data-dl-open="' + D2 + '"]').click();
    await wait(40);
    eq(callsTo(w, /^PATCH /).map(c => [c.path, c.body.decision && c.body.decision.notes]), [['/api/deals/' + D1, 'Seller will carry a note']],
      'the notes go to the deal they were typed on');
    eq(w.$('title').value, '40 Elm Bend', 'and the other deal opens');
  }
  {
    // the cash figure: a prefilled one is not kept in the draft; the headroom check uses the figure on screen
    const routes = deciderRoutes({ '/api/dashboard/scoped': dashboard({ value: 400000, threshold: 500000, status: 'RED' }, { liquidity_reserve: 500000 }) });
    const w = await openPage(DECIDER, DECIDER_MARK, routes);
    eq(w.$('liq-current').value, '400000', 'Current Liquidity is filled from the dashboard');
    eq(JSON.parse(w.ls.get('ech-deal-screener-v1'))['liq-current'], '', 'and the filled-in figure is not kept in the draft (the next visit reads it fresh)');
    type(w.$('liq-current'), '900000'); type(w.$('down'), '50000');
    eq(JSON.parse(w.ls.get('ech-deal-screener-v1'))['liq-current'], '900000', 'a figure the person typed is kept');
    eq([w.$('gc-headroom').className, w.$('gc-liq').className], ['gate green', 'gate green'], 'both cash checks use the figure the person typed: ' + w.$('gate-headroom-status').textContent);
  }
  {
    // nothing that depends on the cash figure is written onto the deal (members without finance access can read it)
    const routes = deciderRoutes({}, { decision: { legacy_note: 'kept', headline: '⚠ CAUTION', reasons: 'Below target on: Liquidity.', klass: 'verdict yellow' } });
    const w = await openPage(DECIDER, DECIDER_MARK, routes, { search: '?deal=' + D1 });
    eq(w.$('liq-current').value, '820000', 'the cash figure is filled in from the dashboard');
    type(w.$('liq-out'), '300000');
    type(w.$('notes'), 'Tight on cash');
    await wait(40);
    w.$('rec-won').click();
    await settle();
    const bodies = callsTo(w, /^PATCH /).map(c => c.body);
    ok(bodies.length >= 2, 'a notes save and the decision were sent');
    ok(bodies.every(b => !/Liquidity|Headroom/.test(JSON.stringify(b))), 'no body names the cash checks: ' + JSON.stringify(bodies.map(b => b.decision)));
    ok(bodies.every(b => !b.decision || !('headline' in b.decision || 'reasons' in b.decision || 'klass' in b.decision)),
      'the preview verdict is never written, and an older copy on the deal is dropped');
    eq([bodies[0].decision.notes, bodies[0].decision.legacy_note], ['Tight on cash', 'kept'], 'the person\'s notes and the deal\'s own notes are kept');
    let created = null;
    const c = await openPage(DECIDER, DECIDER_MARK, deciderRoutes({ 'POST /api/deals': b => { created = b; return { status: 201, body: Object.assign(deal(), b, { id: D1 }) }; } }));
    type(c.$('title'), '40 Elm Bend'); type(c.$('liq-out'), '300000');
    c.$('rec-save').click();
    await settle();
    eq(created.decision, { notes: '' }, 'a new deal carries only the notes');
  }

  // ── 6. The pages themselves ───────────────────────────────────────
  {
    // a blank box is not a zero: nothing is scored, and nothing is a pass, on a number nobody typed
    const w = await openPage(DECIDER, 'function analysisFromFields', { '/api/entities': { status: 200, body: [] } }, {});
    const put = (id, v) => type(w.$(id), v), gates = () => ['ltv', 'dscr', 'pd'].map(g => w.$('gate-' + g).textContent);
    put('purchase', '150000'); put('rents', '1500'); put('liq-current', '900000');
    eq(gates(), ['—', '—', '—'], 'a price and a rent alone give no loan-to-value, coverage or per-door figure');
    eq([w.$('c-noi').textContent, w.$('c-cf').textContent], ['—', '—'], 'nor an income after costs');
    eq(w.$('verdict-headline').textContent, 'Not enough numbers yet', 'and the preview does not say PROCEED');
    ok(/LTV, DSCR, PerDoor/.test(w.$('verdict-reasons').textContent), 'it names what is missing: ' + w.$('verdict-reasons').textContent);
    put('loan', '0'); put('debt', '0'); put('opex', '400');
    eq([w.$('gate-ltv').textContent, w.$('gc-pd').className], ['0.0%', 'gate green'], 'a typed 0 is a real zero (a cash purchase)');
    ok(/PROCEED/.test(w.$('verdict-headline').textContent), 'which can pass with no loan payment to cover: ' + w.$('verdict-headline').textContent);
  }

  section('6. The pages');
  for (const [name, page] of [['Deal Finder', FINDER], ['Deal Decider', DECIDER]]) {
    const srcs = (page.match(/<script src="[^"]+"/g) || []).map(s => s.replace(/^<script src="\.\.\/\.\.\/\.\.\/shared\//, '').replace(/\?v=.*$/, ''));
    ok(srcs.indexOf('fl-api.js') >= 0 && srcs.indexOf('fl-api-deals.js') > srcs.indexOf('fl-api.js') &&
       srcs.indexOf('fl-deals-list.js') > srcs.indexOf('fl-api-deals.js') && srcs.indexOf('fl-deals-list.js') > srcs.indexOf('fl-state.js'),
      name + ': fl-api-deals.js loads after fl-api.js, fl-deals-list.js after both and after fl-state.js');
    // RX-4: the integrator stamps every ?v= once per wave, so compare with the page's own fl-api.js token
    // (stamped in lockstep), never with one wave's literal stamp
    const apiTok = (page.match(/fl-api\.js\?v=([^"]+)"/) || [])[1];
    ok(/^\d{8}[a-z]$/.test(apiTok || ''), name + ': fl-api.js carries a stamped ?v= token (got ' + JSON.stringify(apiTok) + ')');
    eq((page.match(/fl-api-deals\.js\?v=([^"]+)"/) || [])[1], apiTok, name + ': the new script carries the page\'s existing ?v= token');
    ok(!/\son[a-z]+="/i.test(page), name + ': no inline event handlers');
  }
  ok(/No candidates yet\. Connect a listing source or enter one by hand\./.test(FINDER), 'Finder: the honest candidates empty state stays');
  ok(!/Scout will scan|Scout scrapes|returns real matches with links/.test(FINDER), 'Finder: no promise of a search that does not exist');
  {
    // TD-097: the Decider carries the shared settings bar with Scout, loaded after fl-api.js with the page's own token
    const dsrcs = (DECIDER.match(/<script src="[^"]+"/g) || []).map(s => s.replace(/^<script src="\.\.\/\.\.\/\.\.\/shared\//, '').replace(/\?v=.*$/, ''));
    ok(dsrcs.indexOf('fl-tile-settings.js') > dsrcs.indexOf('fl-api.js') && dsrcs.indexOf('fl-api.js') >= 0, 'Decider: fl-tile-settings.js loads after fl-api.js');
    eq((DECIDER.match(/fl-tile-settings\.js\?v=([^"]+)"/) || [])[1], (DECIDER.match(/fl-api\.js\?v=([^"]+)"/) || [])[1], 'Decider: the settings script carries the page\'s existing ?v= token');
    ok(/<div class="path">[\s\S]*?<\/div>\s*<div id="ds-setbar"><\/div>/.test(DECIDER), 'Decider: the settings bar sits right after the deal path');
    ok(/FLSettings\.mount\(\{ tileId: 'deal-screener', host: '#ds-setbar', greet: false, employee: \{ name: 'Scout'/.test(DECIDER), 'Decider: the page mounts the bar with Scout');
    const TS = JSON.parse(read('data/STUB_TILE_SETTINGS.json')).tiles;
    ok(['deal-analyzer', 'deal-screener'].every(t => TS[t] && TS[t].employee.name === 'Scout' && Array.isArray(TS[t].params) && !TS[t].params.length),
      'the settings file names Scout for the Analyzer and the Decider, with no questions');
  }
  ok(/flEntities\.listX\(\)/.test(DECIDER) &&/<select id="entity">\s*<option value="">—<\/option>\s*<\/select>/.test(DECIDER), 'Decider: companies come only from the API');
  const SW = read('sw.js');
  ok(SW.indexOf("'./shared/fl-api-deals.js'") >= 0 && SW.indexOf("'./shared/fl-deals-list.js'") >= 0, 'both new shared files are precached');
  // the wave integrator stamps CACHE_NAME once per wave (wave 2a moved it to 20261204a after this
  // branch was cut), so pin the shape, not one wave's stamp
  ok(/const CACHE_NAME = 'tcc-tilehome-live-\d{8}[a-z]'/.test(SW), 'CACHE_NAME keeps its stamped form');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.log('  FAIL: test crashed: ' + (e && e.stack || e)); process.exit(1); });
