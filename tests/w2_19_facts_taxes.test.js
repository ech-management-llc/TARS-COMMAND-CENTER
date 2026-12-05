'use strict';
/* W2-19 — Portfolio Facts and Taxes, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_19_facts_taxes.test.js   (exit code 1 on failure)

   1. Portfolio Facts — the tile's inline script run against tests/mini_dom.js with a fake API: the pure rules
      (payload: blank omitted, 0 kept, notes; LTV bands on the dashboard's thresholds; staleness from as_of_date;
      refusal words carry the server's own words), then the screen: values escaped, save with notes, a 422 shown
      in the server's words, remove with confirm (and nothing sent when the confirm is declined), the threshold
      line from the dashboard payload, the stale warning, the clearance refusal, the frozen no-access wording.
   2. Taxes — the three sections from real calls: property tax due (unknown is never $0, overdue marked), the
      tax_filing records mount, write-offs with capital apart and uncategorized counted, no savings estimate,
      Margo (not Dale), record a property tax bill (details.kind property_tax, nothing sent without a name),
      and honest states for 403, a missing route and a missing database update.
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, EventTarget, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

function fakeApi(routes, opts) {
  opts = opts || {};
  const calls = [];
  return {
    calls,
    authed: () => opts.authed !== false,
    authExpired: () => false,
    callX(method, p, body) {
      calls.push({ method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
      const key = method + ' ' + p.split('?')[0];
      let r = routes[key];
      if (typeof r === 'function') r = r(body, p);
      if (!r) r = { status: 404, data: { detail: 'Not Found' } };
      return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, data: r.data === undefined ? {} : r.data });
    },
  };
}
function tileScript(page, marker) {
  const re = /<script>([\s\S]*?)<\/script>/g; let m;
  while ((m = re.exec(page))) { if (m[1].indexOf(marker) >= 0) return m[1]; }
  throw new Error('no tile script ' + marker);
}
function bodyHtml(page) { return /<body>([\s\S]*)<\/body>/.exec(page)[1].replace(/<script[\s\S]*?<\/script>/g, ''); }
function last(api, method) { const c = api.calls.filter(x => x.method === method); return c[c.length - 1]; }
function isoDaysAgo(n) { const d = new Date(Date.now() - n * 86400000); return d.toISOString().slice(0, 10); }

(async function main() {
  // ══ 1. Portfolio Facts ═════════════════════════════════════════════════════════════════
  section('1. layers/portfolio-facts');
  const PF = read('layers/portfolio-facts/artifact/index.html');
  const PF_SCRIPT = tileScript(PF, 'PORTFOLIO_FACTS_TILE');
  ok(!/onclick=/.test(PF), 'no inline event handlers');
  ok(!/flPortfolioFacts\.|flApi\.call\(/.test(PF_SCRIPT), 'every call is status-carrying (callX), none through the null-on-error helpers');
  ok(/\[&<>"'\]/.test(PF_SCRIPT), 'the escaper covers all five characters');

  function makeFacts(opts) {
    opts = opts || {};
    const facts = opts.facts || [
      { entity_code: 'RIVERGATE_A', door_count: 4, asset_value: 400000, loan_balance: 240000,
        as_of_date: isoDaysAgo(400), source: 'manual', notes: 'spring <b>appraisal</b>' },
    ];
    const routes = Object.assign({
      'GET /api/entities': { status: 200, data: [
        { code: 'RIVERGATE_A', name: 'Rivergate <img src=x> LLC' }, { code: 'RIVERGATE_B', name: 'Rivergate B LLC' }] },
      'GET /api/portfolio-facts': { status: 200, data: facts },
      'GET /api/dashboard/scoped': { status: 200, data: { capital_rule_settings: { source: 'tenant',
        values: { ltv_target_max: 0.55, ltv_covenant_max: 0.7 } } } },
      'POST /api/portfolio-facts': (body) => ({ status: 201, data: Object.assign({ updated_at: '2027-01-01T00:00:00Z' }, body) }),
      'DELETE /api/portfolio-facts/RIVERGATE_A': { status: 204, data: {} },
    }, opts.routes || {});
    const api = fakeApi(routes, opts);
    const doc = createDocument(bodyHtml(PF));
    const confirms = [];
    const win = Object.assign(new EventTarget(), {
      document: doc, console, Promise, setTimeout, Date, JSON, Math, Object, Array, String, Number, isFinite, parseFloat,
      encodeURIComponent, flApi: api,
      confirm: (m) => { confirms.push(m); return opts.confirm !== false; },
    });
    win.window = win; win.parent = win; doc._window = win;
    vm.runInContext(PF_SCRIPT, vm.createContext(win));
    return { doc, api, confirms, win, $: (id) => doc.getElementById(id),
             card: (code) => doc.querySelector('.pf-card[data-code="' + code + '"]') };
  }

  {
    const t = makeFacts();
    const U = t.win.flFactsUtil;
    // pure rules
    eq(U.buildPayload('RIVERGATE_A', { door: '', value: '1,000', loan: '', debtFree: false, asof: '', source: ' ', notes: '' }),
      { entity_code: 'RIVERGATE_A', asset_value: 1000 }, 'blank is omitted (unknown), commas are read');
    eq(U.buildPayload('RIVERGATE_A', { door: '3', value: '', loan: '55', debtFree: true, asof: '2027-01-02', source: 'appraisal', notes: ' roof done ' }),
      { entity_code: 'RIVERGATE_A', door_count: 3, loan_balance: 0, as_of_date: '2027-01-02', source: 'appraisal', notes: 'roof done' },
      'debt-free is a real zero and notes are sent');
    const th = U.thresholdsFrom({ capital_rule_settings: { source: 'tenant', values: { ltv_target_max: 0.55, ltv_covenant_max: 0.7 } } });
    eq([th.target, th.covenant, th.source], [0.55, 0.7, 'account'], 'thresholds come from the dashboard payload');
    eq(U.thresholdsFrom(null).source, 'standard-fallback', 'no payload: the standard lines, said so');
    eq(U.ltvBand(52, th).c, 'ltv-g', '52% is green under a 55% target');
    eq(U.ltvBand(60, th).c, 'ltv-y', '60% is yellow between 55 and 70');
    eq(U.ltvBand(71, th).c, 'ltv-r', '71% is red over a 70% limit');
    ok(/70% limit/.test(U.ltvBand(71, th).l), 'the band words name the account\'s own limit');
    eq(U.staleness('2027-01-01', '2027-03-01').stale, false, 'two months is not stale');
    eq(U.staleness('2026-01-01', '2027-03-01').stale, true, 'fourteen months is stale');
    eq(U.staleness(null, '2027-03-01'), null, 'no date: no staleness figure');
    ok(/The server said: “as_of_date cannot be in the future”/.test(U.refusalWords(
      { status: 422, data: { detail: [{ msg: 'Value error, as_of_date cannot be in the future' }] } }, 'save', true)),
      'a 422 is shown in the server\'s own words');
    ok(/not allowed to save/.test(U.refusalWords({ status: 403, data: { detail: 'changing portfolio facts requires edit access' } }, 'save', true)) &&
       /requires edit access/.test(U.refusalWords({ status: 403, data: { detail: 'changing portfolio facts requires edit access' } }, 'save', true)),
      'a 403 says not allowed and carries the server\'s reason');
    ok(/database update/.test(U.refusalWords({ status: 503, data: {} }, 'save', true)), 'a 503 names the database update');
    // fix round 1, C-3: text that is not a number is refused, never silently left out (the upsert would erase it)
    const badV = U.buildPayload('RIVERGATE_A', { door: '', value: '450k', loan: '1.2M', debtFree: false, asof: '', source: '', notes: '' });
    ok(!!badV.error && /Market value \(“450k”\)/.test(badV.error) && /Loan balance \(“1\.2M”\)/.test(badV.error),
      'an unreadable value is refused and named');
    ok(!!U.buildPayload('RIVERGATE_A', { door: 'four', value: '', loan: '' }).error, 'an unreadable door count is refused');
    eq(U.buildPayload('RIVERGATE_A', { door: '', value: '', loan: 'abc', debtFree: true }), { entity_code: 'RIVERGATE_A', loan_balance: 0 },
      'debt-free ignores the (disabled) loan box');

    await settle();
    ok(t.card('RIVERGATE_A') && t.card('RIVERGATE_B'), 'one card per company');
    ok(t.doc.querySelector('#pf-list img') === null, 'a company name cannot inject markup');
    ok(t.card('RIVERGATE_A').textContent.indexOf('Rivergate <img src=x> LLC') >= 0, 'the name is shown as text');
    eq(t.card('RIVERGATE_A').querySelector('[data-f="notes"]').value, 'spring <b>appraisal</b>', 'saved notes fill the notes box (as text)');
    ok(/account's own lines: target 55%, limit 70%/.test(t.$('pf-th').textContent), 'the threshold line reads the dashboard payload');
    ok(/LTV 60%/.test(t.card('RIVERGATE_A').querySelector('[data-f="ltv"]').textContent) &&
       t.card('RIVERGATE_A').querySelector('.ltv-y') !== null, '240k on 400k bands yellow on the account\'s lines');
    const stale = t.card('RIVERGATE_A').querySelector('[data-f="stale"]');
    ok(stale.style.display !== 'none' && /13 months old/.test(stale.textContent), 'old figures carry a stale warning from as_of_date');
    eq(t.card('RIVERGATE_B').querySelector('[data-f="del"]').style.display, 'none', 'no Remove on a company with nothing saved');

    // save with notes
    const b = t.card('RIVERGATE_B');
    b.querySelector('[data-f="door"]').value = '2';
    b.querySelector('[data-f="notes"]').value = 'duplex';
    b.querySelector('[data-f="save"]').click();
    await settle();
    eq(last(t.api, 'POST').body.notes, 'duplex', 'save sends the notes');
    eq(last(t.api, 'POST').body.loan_balance, undefined, 'a blank loan is not sent (unknown, never 0)');
    ok(/Saved/.test(b.querySelector('[data-f="msg"]').textContent), 'save confirms');
    ok(b.querySelector('[data-f="del"]').style.display !== 'none', 'Remove appears once saved');

    // remove, declined
    const a = t.card('RIVERGATE_A');
    const before = t.api.calls.length;
    const t2 = makeFacts({ confirm: false });
    await settle();
    t2.card('RIVERGATE_A').querySelector('[data-f="del"]').click();
    await settle();
    ok(t2.confirms.length === 1 && !t2.api.calls.some(c => c.method === 'DELETE'), 'declining the confirm sends nothing');
    // remove, accepted
    a.querySelector('[data-f="del"]').click();
    await settle();
    ok(t.confirms.length === 1 && /cannot be undone/.test(t.confirms[0]), 'remove asks first and says it cannot be undone');
    eq(last(t.api, 'DELETE') && last(t.api, 'DELETE').path, '/api/portfolio-facts/RIVERGATE_A', 'remove calls DELETE for that company');
    ok(t.api.calls.length > before, 'the remove went out');
    eq(a.querySelector('[data-f="value"]').value, '', 'the card is cleared after removal');
    ok(/Removed/.test(a.querySelector('[data-f="msg"]').textContent), 'remove confirms');
    eq(a.querySelector('[data-f="del"]').style.display, 'none', 'Remove hides once nothing is saved');
  }
  {
    const t = makeFacts({ routes: { 'POST /api/portfolio-facts': { status: 422, data: { detail: [{ msg: 'Input should be greater than or equal to 0' }] } } } });
    await settle();
    const b = t.card('RIVERGATE_B');
    b.querySelector('[data-f="value"]').value = '-5';
    b.querySelector('[data-f="save"]').click();
    await settle();
    ok(/Not saved\./.test(b.querySelector('[data-f="msg"]').textContent) &&
       /greater than or equal to 0/.test(b.querySelector('[data-f="msg"]').textContent), 'a refused save shows the server\'s words');
  }
  {
    // fix round 1, C-3: '450k' over a saved 400000 sends nothing and says why
    const t = makeFacts();
    await settle();
    const a = t.card('RIVERGATE_A');
    eq(a.querySelector('[data-f="value"]').value, '400000', 'the saved value is shown');
    a.querySelector('[data-f="value"]').value = '450k';
    a.querySelector('[data-f="save"]').click();
    await settle();
    ok(!t.api.calls.some(c => c.method === 'POST'), 'an unreadable value sends no save (the saved figure is not erased)');
    ok(/Nothing was saved\./.test(a.querySelector('[data-f="msg"]').textContent) &&
       /450k/.test(a.querySelector('[data-f="msg"]').textContent), 'and the page names the entry it could not read');
  }
  {
    const t = makeFacts({ routes: { 'GET /api/portfolio-facts': { status: 403, data: { detail: "sensitive financials require the 'financials_sensitive' clearance" } } } });
    await settle();
    ok(t.$('pf-auth').style.display !== 'none' && /FINANCIAL ACCESS NEEDED/.test(t.$('pf-auth-title').textContent), 'a 403 on facts reads as financial access needed');
    ok(/financials_sensitive/.test(t.$('pf-auth-body').textContent), 'with the server\'s words');
    eq(t.$('pf-list').innerHTML, '', 'no cards are drawn');
  }
  {
    const t = makeFacts({ routes: { 'GET /api/entities': { status: 403, data: { detail: 'No entity access granted' } } } });
    await settle();
    eq(t.$('pf-empty-body').textContent, "You don't have access to any companies yet. Ask the owner of this account to give you access.", 'the frozen no-access wording');
  }
  {
    const t = makeFacts({ routes: { 'GET /api/dashboard/scoped': { status: 403, data: {} } } });
    await settle();
    ok(/standard lines/.test(t.$('pf-th').textContent) && /50%/.test(t.$('pf-th').textContent), 'no dashboard: the standard lines, said so');
  }
  {
    const t = makeFacts({ authed: false });
    await settle();
    ok(/SIGN IN REQUIRED/.test(t.$('pf-auth-title').textContent) && t.api.calls.length === 0, 'signed out: a sign-in card and no calls');
  }

  // ══ 2. Taxes ═══════════════════════════════════════════════════════════════════════════
  section('2. layers/taxes');
  const TX = read('layers/taxes/artifact/index.html');
  const TX_SCRIPT = tileScript(TX, 'TAXES_TILE');
  ok(!/onclick=/.test(TX), 'no inline event handlers');
  ok(!/Dale/.test(TX) && /Ask Margo/.test(TX), 'the employee is Margo, not Dale');
  ok(!/Dale/.test(read('layers/taxes/learning/EMPLOYEE.md')) && /Margo/.test(read('layers/taxes/learning/EMPLOYEE.md')), 'the learning file names Margo');
  ok(!/savings|estimated? sav|tax bracket|\bat \d+%/i.test(TX), 'no savings estimate anywhere on the page');
  ok(/nothing here estimates\s+what you will save/.test(TX), 'the page says it does not estimate savings');
  ['tax-due', 'filings', 'write-offs', 'disclaimer'].forEach(s => ok(TX.indexOf('data-view-section="' + s + '"') > 0, 'section ' + s + ' keeps its view hook'));
  ok(TX.indexOf('shared/fl-records-tile.js') > TX.indexOf('shared/fl-api.js'), 'the records renderer loads after fl-api.js');

  const SUMMARY = {
    year: 2027, entity_codes: ['RIVERGATE_A', 'RIVERGATE_B'], disclaimer: 'Organizes your records for your CPA. This is not tax advice.',
    has_transactions: true,
    deductible: { total: 4850.25, count: 7, lines: [
      { category_code: 'OPEX_PROPTAX', name: 'Property Taxes', total: 2400, count: 1, by_entity: [{ entity_code: 'RIVERGATE_A', total: 2400, count: 1 }] },
      { category_code: 'OPEX_REPAIRS', name: 'Repairs <script>', total: 1500.25, count: 4, by_entity: [
        { entity_code: 'RIVERGATE_A', total: 1200, count: 3 }, { entity_code: 'RIVERGATE_B', total: 300.25, count: 1 }] }] },
    capital: { total: 8000, count: 1, note: 'Improvements are usually depreciated.', lines: [
      { category_code: 'CAPEX_BUILDING', name: 'Building Improvements', total: 8000, count: 1, by_entity: [] }] },
    excluded: { count: 2, lines: [{ category_code: 'DEBT_PRINCIPAL', name: 'Mortgage Principal', total: 600, count: 2, reason: 'Paying down a loan\'s principal is not an expense.', by_entity: [] }] },
    uncategorized: { count: 4, outflow_total: 410, note: 'These bank lines have no category yet.' },
    pending: { count: 2 }, intercompany_count: 1,
    property_tax: { available: true, database_update_needed: false, detail: null, count: 2, total: 2100.5, unknown_amount: 1,
      due: [
        { id: 'b1', entity_code: 'RIVERGATE_A', property_id: 'p1', item: 'County tax', amount: 2100.5, due_date: '2020-01-31', tax_year: '2019' },
        { id: 'b2', entity_code: null, property_id: null, item: 'School district <b>tax</b>', amount: null, due_date: null, tax_year: null }],
      paid_in_year: { count: 1, total: 1800, unknown_amount: 0 } },
  };

  function makeTaxes(opts) {
    opts = opts || {};
    const routes = Object.assign({
      'GET /api/taxes/summary': { status: 200, data: SUMMARY },
      'GET /api/entities': { status: 200, data: [{ code: 'RIVERGATE_A', name: 'Rivergate A LLC' }, { code: 'RIVERGATE_B', name: 'Rivergate B LLC' }] },
      'GET /api/properties': { status: 200, data: [{ id: 'p1', address: '123 Main St' }] },
      'POST /api/payables': (body) => ({ status: 201, data: Object.assign({ id: 'new', status: 'unpaid' }, body) }),
    }, opts.routes || {});
    const api = fakeApi(routes, opts);
    const doc = createDocument(bodyHtml(TX));
    const mounts = [];
    const win = Object.assign(new EventTarget(), {
      document: doc, console, Promise, setTimeout, Date, JSON, Math, Object, Array, String, Number, isFinite, parseFloat,
      encodeURIComponent, flApi: api, confirm: () => true,
      FLRecordsTile: { mount: (cfg) => mounts.push(cfg) },
    });
    if (opts.me) win.flMe = { read: () => Promise.resolve(opts.me) };
    win.window = win; win.parent = win; doc._window = win;
    vm.runInContext(TX_SCRIPT, vm.createContext(win));
    return { doc, api, mounts, win, $: (id) => doc.getElementById(id) };
  }

  {
    const t = makeTaxes();
    const U = t.win.flTaxesUtil;
    eq(U.money(1234.5), '$1,234.50', 'money format');
    eq(U.money(null), 'not known yet', 'unknown money is words, never $0');
    eq(U.groupWords({ count: 1, total: null, unknown_amount: 1 }), '1 bill, amount not known yet', 'an all-unknown group is not $0');
    eq(U.groupWords({ count: 2, total: 2100.5, unknown_amount: 1 }), '$2,100.50 + 1 without an amount', 'a partial total says how many are unknown');
    eq(U.dueState('2020-01-01', '2027-03-01').cls, 'tx-over', 'a past due date is overdue');
    eq(U.billPayload({ item: ' ' }).error ? 'refused' : 'sent', 'refused', 'a bill without a name is refused on the page');
    eq(U.billPayload({ item: 'County tax', amount: '1,200.50', due: '2027-12-31', property_id: 'p1', entity_code: 'RIVERGATE_A', tax_year: '2027' }).payload,
      { item: 'County tax', details: { kind: 'property_tax', tax_year: '2027' }, amount: 1200.5, due_date: '2027-12-31', property_id: 'p1', entity_code: 'RIVERGATE_A' },
      'a property tax bill is a payable marked details.kind property_tax');
    eq(U.billPayload({ item: 'County tax', amount: '' }).payload, { item: 'County tax', details: { kind: 'property_tax' } }, 'a blank amount is not sent (unknown)');
    ok(!!U.billPayload({ item: 'x', tax_year: '27' }).error, 'a two-digit tax year is refused');

    await settle();
    eq(t.mounts.length, 1, 'the tax filings section mounts the records renderer once');
    eq([t.mounts[0].kind, t.mounts[0].rootId, t.mounts[0].entityLink], ['tax_filing', 'tx-filings', true], 'for kind tax_filing, in its own section, linked to a company');
    const sumCall = t.api.calls.find(c => c.path.indexOf('/api/taxes/summary') === 0);
    eq(sumCall && sumCall.path, '/api/taxes/summary?year=' + new Date().getFullYear(), 'the summary is read for this year');

    const due = t.$('tx-due-body');
    ok(due.querySelector('b b') === null && due.textContent.indexOf('School district <b>tax</b>') >= 0, 'a bill name is shown as text');
    const r1 = t.doc.querySelector('tr[data-bill="b1"]').textContent, r2 = t.doc.querySelector('tr[data-bill="b2"]').textContent;
    ok(r1.indexOf('123 Main St') >= 0 && r1.indexOf('Rivergate A LLC') >= 0, 'the bill names its property and company');
    ok(r1.indexOf('overdue') >= 0 && r1.indexOf('$2,100.50') >= 0, 'an old unpaid bill is overdue, with its amount');
    ok(r2.indexOf('not known yet') >= 0 && r2.indexOf('$0') < 0, 'an unknown amount reads not known yet, never $0');
    ok(/\$2,100\.50 \+ 1 without an amount/.test(due.textContent), 'the owed line says how many have no amount');
    ok(/1 bill, \$1,800\.00/.test(due.textContent), 'paid during the year is counted');

    const wo = t.$('tx-wo-body');
    ok(wo.querySelector('script') === null && wo.textContent.indexOf('Repairs <script>') >= 0, 'a category name is shown as text');
    ok(/\$4,850\.25/.test(wo.textContent), 'the write-off total');
    ok(t.doc.querySelector('#tx-wo-body tr[data-cat="CAPEX_BUILDING"]') !== null && /Improvements \(listed separately\)/.test(wo.textContent), 'capital spending is listed apart');
    ok(/Rivergate A LLC \$1,200\.00 · Rivergate B LLC \$300\.25/.test(wo.textContent), 'a line used by two companies shows the split');
    ok(/Not write-offs/.test(wo.textContent) && /principal is not an expense/.test(wo.textContent), 'principal is named as not a write-off, with the reason');
    ok(/4 bank lines with no category yet, holding \$410\.00/.test(t.$('tx-uncat').textContent), 'uncategorized lines are counted');
    ok(/2 pending bank lines are left out/.test(wo.textContent), 'pending lines are counted and left out');
    ok(/not tax advice/.test(wo.textContent), 'the disclaimer rides with the figures');

    // record a property tax bill
    t.$('tx-b-save').click();
    await settle();
    ok(!t.api.calls.some(c => c.method === 'POST'), 'nothing is sent without a bill name');
    ok(/Say what the bill is/.test(t.$('tx-b-msg').textContent), 'and the page says why');
    t.$('tx-b-item').value = 'County tax 2027';
    t.$('tx-b-amount').value = '2,000';
    t.$('tx-b-prop').value = 'p1';
    t.$('tx-b-year').value = '2027';
    const reads = t.api.calls.filter(c => c.path.indexOf('/api/taxes/summary') === 0).length;
    t.$('tx-b-save').click();
    await settle();
    const post = last(t.api, 'POST');
    eq(post && post.path, '/api/payables', 'the bill is saved as a payable');
    eq(post && post.body, { item: 'County tax 2027', details: { kind: 'property_tax', tax_year: '2027' }, amount: 2000, property_id: 'p1' }, 'with exactly what was filled');
    ok(/Nothing was paid/.test(t.$('tx-b-msg').textContent), 'the confirmation says nothing was paid');
    ok(t.api.calls.filter(c => c.path.indexOf('/api/taxes/summary') === 0).length > reads, 'the summary is re-read after recording');

    // the year picker re-reads
    t.$('tx-year').value = String(new Date().getFullYear() - 1);
    t.$('tx-year').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    ok(t.api.calls.some(c => c.path === '/api/taxes/summary?year=' + (new Date().getFullYear() - 1)), 'choosing a year reads that year');
  }
  {
    const t = makeTaxes({ routes: { 'GET /api/taxes/summary': { status: 403, data: { detail: "sensitive financials require the 'financials_sensitive' clearance" } } } });
    await settle();
    ok(/financial access/.test(t.$('tx-due-body').textContent) && /financial access/.test(t.$('tx-wo-body').textContent), 'a 403 reads as financial access needed in both sections');
    ok(/financials_sensitive/.test(t.$('tx-wo-body').textContent), 'with the server\'s words');
    eq(t.$('tx-add').style.display, 'none', 'no bill form for a reader without access');
  }
  {
    // RB-2: no company in view. Only a member ('user') hears the frozen no-access words; the owner of a new
    // account, the platform account, and an unreadable GET /api/me each get their own honest words.
    const none = Object.assign(JSON.parse(JSON.stringify(SUMMARY)), { entity_codes: [] });
    const scopeFor = async (me) => {
      const t = makeTaxes({ me, routes: { 'GET /api/taxes/summary': { status: 200, data: none } } });
      await settle();
      return t.$('tx-scope').textContent;
    };
    const FROZEN = "You don't have access to any companies yet. Ask the owner of this account to give you access.";
    eq(await scopeFor({ ok: true, status: 200, data: { role: 'user', is_genesis: false } }), FROZEN, 'a member with no company: the frozen wording, word for word');
    const owner = await scopeFor({ ok: true, status: 200, data: { role: 'owner', is_genesis: false } });
    eq(owner, 'No companies are in view for you yet, so there is no tax summary to show.', 'an owner with no companies is not told they lack access');
    eq(await scopeFor({ ok: true, status: 200, data: { role: 'genesis', is_genesis: true } }),
      'No companies are on the platform yet, so there is no tax summary to show.', 'the platform account with no companies');
    eq(await scopeFor({ ok: false, status: 503, data: null }), owner, 'GET /api/me unreadable: the neutral words, never the member-only sentence');
    eq(await scopeFor(undefined), owner, 'no flMe helper: the neutral words');
  }
  {
    const t = makeTaxes({ routes: { 'GET /api/taxes/summary': null } });
    await settle();
    ok(/not available on this server yet/.test(t.$('tx-wo-body').textContent), 'a missing route reads as not available yet, not as an empty year');
  }
  {
    const s = JSON.parse(JSON.stringify(SUMMARY));
    s.has_transactions = false;
    s.property_tax = { available: false, database_update_needed: true, detail: 'Property tax bills need a database update that has not been applied yet.', count: 0, total: null, unknown_amount: 0, due: [], paid_in_year: { count: 0, total: null, unknown_amount: 0 } };
    const t = makeTaxes({ routes: { 'GET /api/taxes/summary': { status: 200, data: s } } });
    await settle();
    ok(/database update/.test(t.$('tx-due-body').textContent), 'a missing payables table is said plainly');
    eq(t.$('tx-add').style.display, 'none', 'and the bill form is hidden');
    ok(/No bank transactions for 2027/.test(t.$('tx-wo-body').textContent) && !/\$0\.00/.test(t.$('tx-wo-body').textContent), 'no transactions is said in words, not a page of zeros');
  }
  {
    // fix round 1, C-1: a slow answer for an older year is dropped; the paid line names the answer's own year
    const t = makeTaxes();
    await settle();
    const Y = new Date().getFullYear();
    const held = {};
    t.api.callX = (method, p) => {
      t.api.calls.push({ method, path: p });
      return new Promise(res => { held[p] = res; });
    };
    function yearData(y, paidCount) {
      const s = JSON.parse(JSON.stringify(SUMMARY));
      s.year = y; s.property_tax.paid_in_year = { count: paidCount, total: 100 * paidCount, unknown_amount: 0 };
      return { ok: true, status: 200, data: s };
    }
    t.$('tx-year').value = String(Y - 1);
    t.$('tx-year').dispatchEvent(new Event('change', { bubbles: true }));
    t.$('tx-year').value = String(Y - 2);
    t.$('tx-year').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    held['/api/taxes/summary?year=' + (Y - 2)](yearData(Y - 2, 2));
    await settle();
    held['/api/taxes/summary?year=' + (Y - 1)](yearData(Y - 1, 5));
    await settle();
    const dueTxt = t.$('tx-due-body').textContent, woTxt = t.$('tx-wo-body').textContent;
    ok(new RegExp('Paid during ' + (Y - 2) + ': 2 bills').test(dueTxt), 'the newest request\'s answer is drawn (got: ' + dueTxt.slice(-120) + ')');
    ok(!/5 bills/.test(dueTxt) && woTxt.indexOf('in ' + (Y - 2)) >= 0 && woTxt.indexOf('in ' + (Y - 1)) < 0,
      'the older year\'s late answer is dropped, and both sections name the same year');
  }
  {
    // the paid line names the year the server answered for, not the select
    const s = JSON.parse(JSON.stringify(SUMMARY));
    const t = makeTaxes({ routes: { 'GET /api/taxes/summary': { status: 200, data: s } } });
    await settle();
    ok(/Paid during 2027:/.test(t.$('tx-due-body').textContent), 'the paid line uses the answer\'s year');
  }
  {
    // fix round 1, C-2: a platform account must name the company; the tile offers a picker and sends entity_code
    const t = makeTaxes({ routes: { 'GET /api/taxes/summary': (body, p) => /entity_code=/.test(p)
      ? { status: 200, data: SUMMARY }
      : { status: 422, data: { detail: 'name the company (entity_code): a platform account reads a tax summary one company at a time' } } } });
    await settle();
    ok(/Pick a company above to see its tax summary/.test(t.$('tx-wo-body').textContent) &&
       /Pick a company above/.test(t.$('tx-due-body').textContent), 'the 422 asks for a company, in both sections');
    ok(!/nothing was saved/i.test(t.$('tx-wo-body').textContent + t.$('tx-due-body').textContent), 'and does not talk about a save on a read');
    ok(t.doc.querySelector('#tx-ent option[value="RIVERGATE_B"]') !== null, 'the company picker lists the companies');
    t.$('tx-ent').value = 'RIVERGATE_B';
    t.$('tx-ent').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    eq(last(t.api, 'GET').path, '/api/taxes/summary?year=' + new Date().getFullYear() + '&entity_code=RIVERGATE_B', 'choosing a company sends entity_code');
    ok(/\$4,850\.25/.test(t.$('tx-wo-body').textContent), 'and the summary for that company is drawn');
    eq(t.win.flTaxesUtil.summaryPath('2027', ''), '/api/taxes/summary?year=2027', 'no company: no entity_code');
  }
  {
    const t = makeTaxes({ authed: false });
    await settle();
    ok(/SIGN IN REQUIRED/.test(t.$('tx-auth-title').textContent), 'signed out: a sign-in card');
    ok(!t.api.calls.some(c => c.path.indexOf('/api/taxes') === 0), 'and no summary call');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log('  FAIL: threw ' + (e && e.stack || e)); process.exit(1); });
