'use strict';
/* W2-18 — Financial Dashboard screen, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_18_financials.test.js   (exit code 1 on failure)

   1. shared/fl-api-financials.js — the client's paths and methods; the report rows and their honest
      empty states ("not known yet" is never "$0"); the 12-week trend; per-company LTV / per-door cells;
      the threshold form (LTV typed as a percent, sent as a fraction, out-of-order lines refused); the
      correction body (only what changed); CSV escaping and the formula guard; a PDF whose cross-reference
      table points at its real objects; plain words for refusals.
   2. The tile itself — its inline script run against tests/mini_dom.js with a fake API: reports drawn
      from the server's rows, every value escaped, the selection recalculated by the SERVER
      (?entity_codes=), the LTV and per-door columns, recategorize sending exactly the changed field,
      the thresholds written to the account settings (and the refused / not-yet-applied paths), the
      download (and no email send anywhere), and the 403 outage wording.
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

const HELPER = read('shared/fl-api-financials.js');
const SCOPE = read('shared/fl-scope-select.js');
const PAGE = read('layers/financials/artifact/index.html');

function fakeApi(routes) {
  const calls = [];
  return {
    calls,
    authed: () => true,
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
function loadHelper(api) {
  const win = { console, Promise, encodeURIComponent, flApi: api };
  win.window = win;
  vm.runInContext(HELPER, vm.createContext(win));
  return win.flFinancials;
}

// ── payload fixtures ──────────────────────────────────────────────────────────────────────
const DEFAULTS = { ltv_covenant_max: 0.65, ltv_target_max: 0.5, dscr_floor: 1.25, dscr_green_min: 1.4,
  liquidity_reserve: 500000, per_door_floor: 300, per_door_target_low: 400, per_door_target_high: 500 };
function rule(status, value, threshold, extra) { return Object.assign({ status, value, threshold, headroom: value == null ? null : 0.1 }, extra || {}); }
function payload(opts) {
  opts = opts || {};
  const empty = !!opts.empty;
  return {
    week_of: '2027-03-05', generated_at: '2027-03-08T12:00:00Z',
    capital_rules: {
      ltv: rule(empty ? 'UNKNOWN' : 'YELLOW', empty ? null : 0.55, 0.65, { target: 0.5 }),
      dscr: rule('UNKNOWN', null, 1.25), liquidity: rule('UNKNOWN', null, 500000),
      per_door: rule(empty ? 'UNKNOWN' : 'GREEN', empty ? null : 420, 300),
    },
    capital_rule_settings: opts.settings || { source: 'default', values: DEFAULTS, updated_at: null,
      detail: 'This account has not set its own thresholds, so the standard ones are in use.', database_update_needed: false },
    headline_metrics: { total_revenue_ytd: opts.revenue == null ? 0 : opts.revenue, total_noi_ytd: 0, cash_position: 0, total_debt: 0 },
    entities: opts.entities || [
      { code: 'RIVERGATE_A', name: 'Rivergate A <b>LLC</b>', cash: 0, noi_ytd: 0, debt: 0,
        ltv: rule('GREEN', 0.42, 0.65), per_door: rule('UNKNOWN', null, 300) },
      { code: 'RIVERGATE_B', name: 'Rivergate B LLC', cash: 0, noi_ytd: 0, debt: 0,
        ltv: rule('RED', 0.7, 0.65), per_door: rule('YELLOW', 350, 300) },
    ],
    trend_12_weeks: empty ? [] : [{ week_of: '2027-02-26', revenue: 1000, noi: 400 }, { week_of: '2027-03-05', revenue: 1200, noi: -50 }],
    report_summaries: {
      pnl: { title: 'x', rows: empty ? [{ label: 'Total Revenue', amount: 0 }, { label: 'Net Operating Income', amount: 0 }]
        : [{ label: 'RENT_INCOME', amount: 2200 }, { label: 'Total Revenue', amount: 2200 }, { label: 'OPEX_REPAIRS', amount: 300 },
          { label: 'Net Operating Income', amount: 1900 }] },
      cash_flow: { title: 'x', rows: empty ? [{ label: 'Operating cash flow (NOI)', amount: 0 }, { label: 'Debt service', amount: 0 }, { label: 'Net cash flow', amount: 0 }]
        : [{ label: 'Operating cash flow (NOI)', amount: 1900 }, { label: 'Debt service', amount: -800 }, { label: 'Net cash flow', amount: 1100 }] },
      balance_sheet: { title: 'x', rows: [
        { section: 'assets', label: 'Cash in bank accounts', amount: null, status: 'UNKNOWN', note: 'No bank accounts are linked yet.' },
        { section: 'assets', label: 'Real estate (market value)', amount: 250000, status: 'PARTIAL', note: '1 of 2 companies have no market value recorded in Portfolio Facts.', missing: ['RIVERGATE_B'], as_of: '2027-01-31' },
        { section: 'assets', label: 'Total assets', amount: null, status: 'UNKNOWN', note: 'Not every line above is known yet.' },
      ] },
    },
    scope: { global: false, entity_codes: ['RIVERGATE_A', 'RIVERGATE_B'] },
    wholly_owned_rollups: [],
  };
}

(async function main() {
  // ══ 1. the helper ════════════════════════════════════════════════════════════════════════
  section('1. shared/fl-api-financials.js');
  {
    const api = fakeApi({});
    const F = loadHelper(api);
    await F.dashboard();
    await F.dashboard(['RIVERGATE_A', 'R&D CO']);
    const none = await F.dashboard([]);
    await F.transactions({ limit: 50, entity_code: 'RIVERGATE_A' });
    await F.correct(42, { category_code: 'OPEX_REPAIRS' });
    await F.settings();
    await F.saveSettings(DEFAULTS);
    eq(api.calls.map(c => c.method + ' ' + c.path), [
      'GET /api/dashboard/scoped',
      'GET /api/dashboard/scoped?entity_codes=RIVERGATE_A,R%26D%20CO',
      'GET /transactions/list?limit=50&offset=0&entity_code=RIVERGATE_A',
      'PATCH /transactions/42',
      'GET /api/capital-rules/settings',
      'PUT /api/capital-rules/settings',
    ], 'the client calls exactly these paths');
    ok(none.empty_selection === true && none.ok === false, 'an empty selection is never sent (the server answers 422 for ?entity_codes=)');
    eq(api.calls[3].body, { category_code: 'OPEX_REPAIRS' }, 'the correction body is passed through');
    const noApi = loadHelper(null);
    eq(await noApi.dashboard(), { ok: false, status: 0, data: null }, 'no fl-api: an honest status 0, never a throw');

    // reports
    const full = payload(), empty = payload({ empty: true });
    const pnl = F.report(full, 'pnl');
    eq(pnl.rows.map(r => r.label), ['Rent income', 'Total revenue', 'Repairs and maintenance', 'Net operating income'], 'P&L lines carry plain category names');
    eq(pnl.rows.map(r => r.amountText), ['$2,200.00', '$2,200.00', '$300.00', '$1,900.00'], 'P&L amounts');
    ok(pnl.empty === false && pnl.heading === 'Profit and loss — year to date, through the week of 2027-03-05', 'P&L heading names the real span (year to date)');
    const mixed = F.report({ week_of: '2027-03-05', report_summaries: { pnl: { rows: [{ label: 'Total Revenue', amount: 9 },
      { label: 'CAPEX_BUILDING', amount: 1 }, { label: 'DEBT_INTEREST', amount: 5 }, { label: 'OPEX_UTILITIES', amount: 2 },
      { label: 'Net Operating Income', amount: 7 }] } } }, 'pnl');
    eq(mixed.rows.map(r => r.label), ['Total revenue', 'Utilities', 'Net operating income',
      'Building improvements (capitalized) (not part of net operating income)', 'Mortgage interest (not part of net operating income)'],
      'loan payments and improvements sit under net operating income, which does not count them');
    const tile = fs.readFileSync(path.join(__dirname, '..', 'layers/financials/artifact/index.html'), 'utf8');
    ok(!/\.filt \.btn\.on\{[^}]*color:var\(--green\)/.test(tile), 'the chosen button is never green words on green');
    ok(!/\['Debt'/.test(tile) && /Mortgages you enter are counted/.test(tile), 'the bank-linked debt figure says it leaves out entered mortgages');
    const pnlE = F.report(empty, 'pnl');
    ok(pnlE.empty === true && /No categorized income or expenses/.test(pnlE.emptyText), 'an empty P&L is said in words, not a $0 table');
    ok(F.report(empty, 'cash_flow').empty === true && F.report(full, 'cash_flow').empty === false, 'cash flow empty only when every line is zero');
    const bs = F.report(full, 'balance_sheet');
    eq(bs.rows.map(r => r.amountText), ['not known yet', '$250,000.00 (partial)', 'not known yet'], 'balance sheet: UNKNOWN reads "not known yet", never $0; PARTIAL says so');
    ok(/as of 2027-01-31/.test(bs.rows[1].note) && bs.rows[2].total === true && bs.empty === false, 'balance sheet notes keep the date; totals are marked');
    const bsLie = F.report({ report_summaries: { balance_sheet: { rows: [{ label: 'Cash', amount: 0, status: 'UNKNOWN' }] } } }, 'balance_sheet');
    eq(bsLie.rows[0].amountText, 'not known yet', 'an UNKNOWN row that carries 0 still reads not known');
    ok(bsLie.empty === true, 'all-UNKNOWN balance sheet is empty');
    const old = F.report({ week_of: '2027-03-05' }, 'pnl');
    ok(old.available === false && /not sent/.test(old.emptyText), 'an API build without report_summaries: nothing invented');

    // trend
    const tr = F.trend(full);
    ok(tr.available && !tr.empty && tr.max === 1200 && tr.rows.length === 2, 'trend rows and their scale');
    ok(F.trend(empty).empty === true && F.trend({}).available === false, 'empty trend vs a build without one');

    // per-company cells
    eq(F.ruleCell(rule('GREEN', 0.42, 0.65), 'ltv'), { text: '42%', cls: 'rg', unknown: false, title: 'Ceiling 65%' }, 'LTV cell');
    eq(F.ruleCell(rule('YELLOW', 350, 300), 'per_door').text, '$350.00/door/mo', 'per-door cell');
    const unk = F.ruleCell(rule('UNKNOWN', 0, 0.65), 'ltv');
    ok(unk.unknown && unk.text === '— needs facts', 'UNKNOWN reads "needs facts" even if a value slipped in');
    ok(F.ruleCell(undefined, 'ltv').text === '—', 'no block from an older API: a dash');

    // settings words
    ok(/own thresholds \(saved 2027-02-01\)/.test(F.settingsSourceText({ source: 'tenant', updated_at: '2027-02-01T10:00:00Z', coverage_note: 'The lender packet still uses the standard ones.' }))
      && /lender packet/.test(F.settingsSourceText({ source: 'tenant', coverage_note: 'The lender packet still uses the standard ones.' })), 'tenant source: saved date and the coverage note');
    ok(/standard ones/.test(F.settingsSourceText(payload().capital_rule_settings)), 'default source: the server detail verbatim');

    // threshold form
    const form = F.settingsToForm(DEFAULTS);
    eq([form.ltv_covenant_max, form.ltv_target_max, form.dscr_floor, form.liquidity_reserve], ['65', '50', '1.25', '500000'], 'LTV shows as a percent');
    const back = F.formToSettings(form);
    eq(back, { ok: true, values: DEFAULTS }, 'the form round-trips to the exact stored fractions');
    eq(F.formToSettings(Object.assign({}, form, { ltv_covenant_max: '57.5%' })).values.ltv_covenant_max, 0.575, '57.5% -> 0.575');
    ok(/LTV target cannot be above/.test(F.formToSettings(Object.assign({}, form, { ltv_target_max: '70' })).error), 'out-of-order LTV lines refused');
    ok(/per-door floor cannot be above/.test(F.formToSettings(Object.assign({}, form, { per_door_floor: '450' })).error), 'out-of-order per-door lines refused');
    ok(/must be more than 0/.test(F.formToSettings(Object.assign({}, form, { dscr_floor: '0' })).error), 'a zero DSCR floor refused');
    ok(/enter a number/.test(F.formToSettings(Object.assign({}, form, { liquidity_reserve: '' })).error), 'a blank refused');
    ok(/at most 100%/.test(F.formToSettings(Object.assign({}, form, { ltv_covenant_max: '150' })).error), 'LTV over 100% refused');

    // corrections
    const tx = { id: 7, entity_code: 'RIVERGATE_A', category_code: null, is_categorized: false, is_intercompany: false };
    eq(F.correctionPatch(tx, { category_code: 'OPEX_REPAIRS', is_intercompany: false, entity_code: 'RIVERGATE_A' }), { category_code: 'OPEX_REPAIRS' }, 'only the changed category is sent');
    eq(F.correctionPatch(tx, { category_code: '', is_intercompany: false, entity_code: 'RIVERGATE_A' }), null, 'nothing changed -> no request');
    eq(F.correctionPatch(Object.assign({}, tx, { category_code: 'RENT_INCOME' }), { category_code: '', is_intercompany: true, entity_code: 'RIVERGATE_B' }),
      { category_code: null, is_intercompany: true, entity_code: 'RIVERGATE_B' }, 'clearing a category sends null; flag and company when changed');
    ok(F.isUncategorized(tx) && !F.isUncategorized({ category_code: 'RENT_INCOME', is_categorized: true }), 'the uncategorized lane');
    eq([F.txAmountText({ amount: -1500 }), F.txAmountText({ amount: 89.5 })], ['in $1,500.00', 'out $89.50'], "Plaid's sign: negative is money in");
    eq(F.filterTransactions([tx, { id: 8, entity_code: 'RIVERGATE_B', category_code: 'RENT_INCOME', description: 'Rent' }], { codes: ['RIVERGATE_B'], q: 'rent' }).map(t => t.id), [8], 'filter by company and text');

    // downloads
    ok(F.csvCell('=HYPERLINK("x")') === '"\'=HYPERLINK(""x"")"', 'a formula-looking text cell is defused and quoted');
    ok(F.csvCell(-800, true) === '-800', 'a negative amount is left a number');
    const csv = F.reportCsv(pnl, { scope: 'Rivergate A, "B"', generated: 'Mar 8' });
    ok(csv.indexOf('Line,Amount\r\nRent income,2200\r\nTotal revenue,2200\r\n') > 0, 'CSV rows are plain numbers');
    ok(csv.indexOf('"Companies: Rivergate A, ""B"""') > 0, 'CSV quotes commas and quotes');
    const csvBs = F.reportCsv(bs, {});
    ok(csvBs.indexOf('assets,Cash in bank accounts,,UNKNOWN,No bank accounts are linked yet.') > 0, 'CSV balance sheet: an unknown amount is blank, never 0');
    ok(F.reportCsv(pnlE, {}).indexOf('No categorized income') > 0, 'an empty CSV still says why');
    const pdf = F.reportPdf(bs, { scope: 'Rivergate (A)', generated: 'Mar 8 — 2027' });
    ok(pdf.indexOf('%PDF-1.4') === 0 && /%%EOF\n$/.test(pdf), 'PDF header and trailer');
    ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(pdf), 'the PDF is plain ASCII (non-ASCII spelled out)');
    ok(pdf.indexOf('Rivergate \\(A\\)') > 0, 'PDF text escapes parentheses');
    const sx = Number(/startxref\n(\d+)\n/.exec(pdf)[1]);
    ok(pdf.slice(sx, sx + 4) === 'xref', 'startxref points at the xref table');
    const offs = pdf.slice(sx).split('\n').filter(l => / 00000 n $/.test(l)).map(l => Number(l.slice(0, 10)));
    ok(offs.length >= 6 && offs.every((o, i) => pdf.slice(o).indexOf((i + 1) + ' 0 obj') === 0), 'every xref offset points at its object');
    const long = F.reportPdf({ key: 'pnl', heading: 'h', available: true, empty: false, rows: Array.from({ length: 120 }, (_, i) => ({ label: 'Line ' + i, amountText: '$1.00' })) }, {});
    ok(/\/Count 3 >>/.test(long), 'a long report flows onto more pages');
    eq(F.fileName(pnl, 'csv', '2027-03-05'), 'foundation-layer-pnl-2027-03-05.csv', 'file name');
    ok(!/mailto|sendmail|\/email|\/send\b/i.test(HELPER), 'the client has no email or send path');

    // refusals
    ok(/database update that has not been applied/.test(F.problemText({ status: 503, data: { error: 'database_update_needed', detail: 'x' } }, 'save')), '503 database_update_needed: a missing migration');
    const down = F.problemText({ status: 503, data: { error: 'database_unavailable', detail: 'The database is not available right now.' } }, 'save the thresholds');
    ok(/not answering/.test(down) && !/database update/.test(down) && /save the thresholds/.test(down), '503 database_unavailable: an outage, never "needs a database update" (got ' + down + ')');
    eq(F.problemText({ status: 503, data: { detail: 'Saving account thresholds needs a database update that has not been applied yet.' } }, 'save'),
      'Saving account thresholds needs a database update that has not been applied yet. Nothing was changed.', "a route's own 503 (no error code): its detail as sent");
    ok(!/database update/.test(F.problemText({ status: 503, data: {} }, 'save')) && /error 503/.test(F.problemText({ status: 503, data: {} }, 'save')), 'a bare 503 claims nothing about migrations');
    ok(/Not saved: LTV/.test(F.problemText({ status: 422, data: { detail: 'LTV bad' } }, 'save')), '422 carries the detail');
    ok(/signed out/.test(F.problemText({ status: 0 }, 'save')), 'status 0 words');
  }

  // ══ 2. the tile ══════════════════════════════════════════════════════════════════════════
  section('2. layers/financials/artifact/index.html');
  const tileScript = (function () {
    const re = /<script>([\s\S]*?)<\/script>/g; let m;
    while ((m = re.exec(PAGE))) { if (m[1].indexOf('FINANCIALS_TILE') >= 0) return m[1]; }
    throw new Error('no tile script');
  })();
  ok(!/onclick=/i.test(PAGE), 'no inline event handlers on the page');
  ok(PAGE.indexOf('STUB_CAPITAL_PROFILES') < 0 && PAGE.indexOf('PROFILES_URL') < 0, 'STUB_CAPITAL_PROFILES is no longer read');
  ok(PAGE.indexOf('FLSettings.mount') < 0, 'the cosmetic browser-side knobs are gone (the thresholds live in the account settings)');
  ok(PAGE.indexOf('shared/fl-api-financials.js') > PAGE.indexOf('shared/fl-api.js'), 'the page loads the financials client after fl-api.js');
  ok(!/emailReport|Email this report/.test(PAGE), 'the email button is gone');
  ok(read('sw.js').indexOf("'./shared/fl-api-financials.js'") > 0, 'the service worker precaches the new client');

  function bodyHtml() { return /<body>([\s\S]*)<\/body>/.exec(PAGE)[1].replace(/<script[\s\S]*?<\/script>/g, ''); }
  function memStore() { const m = new Map(); return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), key: i => { const ks = Array.from(m.keys()); return i < ks.length ? ks[i] : null; }, get length() { return m.size; } }; }

  function makeTile(opts) {
    opts = opts || {};
    const full = opts.payload || payload();
    const txRows = opts.txRows || [
      { id: 7, entity_code: 'RIVERGATE_A', posted_date: '2027-03-01', amount: 89.5, description: 'Hardware <img src=x onerror=alert(1)>', merchant_name: null, category_code: null, is_categorized: false, is_intercompany: false },
      { id: 8, entity_code: 'RIVERGATE_B', posted_date: '2027-03-02', amount: -1500, description: 'Rent March', merchant_name: null, category_code: 'RENT_INCOME', is_categorized: true, is_intercompany: true },
    ];
    const routes = Object.assign({
      'GET /api/dashboard/scoped': (b, p) => {
        if (opts.dash403) return { status: 403, data: { detail: 'Financial figures need the financials clearance.' } };
        if (p.indexOf('entity_codes=') > 0) {
          const f = payload({ revenue: 777 });
          f.scope = { global: false, entity_codes: ['RIVERGATE_B'], filtered: true, ignored_entity_codes: [] };
          return { status: 200, data: f };
        }
        return { status: 200, data: full };
      },
      'GET /api/entities': { status: 200, data: [] },
      'GET /transactions/list': { status: 200, data: { transactions: txRows, limit: 200, offset: 0 } },
      'PATCH /transactions/7': (body) => ({ status: 200, data: { transaction: Object.assign({}, txRows[0], body, { is_categorized: true }), changed: Object.keys(body) } }),
      'GET /api/capital-rules/settings': opts.settings || { status: 200, data: { source: 'default', values: DEFAULTS, updated_at: null, detail: 'This account has not set its own thresholds, so the standard ones are in use.', database_update_needed: false, defaults: DEFAULTS } },
      'PUT /api/capital-rules/settings': opts.put || ((body) => ({ status: 200, data: { source: 'tenant', values: body, updated_at: '2027-03-08T13:00:00Z', detail: null, database_update_needed: false, coverage_note: 'The lender packet still uses the standard thresholds.', defaults: DEFAULTS } })),
    }, opts.routes || {});
    const api = fakeApi(routes);
    const doc = createDocument(bodyHtml());
    doc.getElementById('txonly').checked = true;          // the browser reads the checked attribute; mini_dom does not
    const downloads = [], posted = [];
    const win = Object.assign(new EventTarget(), {
      document: doc, console, Promise, setTimeout, clearTimeout, Date, JSON, Math, Object, Array, String, Number, isFinite, isNaN,
      encodeURIComponent, flApi: api, localStorage: opts.store || memStore(),
      Blob: function (parts, o) { this.text = parts.join(''); this.type = o && o.type; },
      URL: { createObjectURL: (b) => { downloads.push(b); return 'blob:x'; }, revokeObjectURL: () => {} },
    });
    win.location = { origin: 'https://board.example.test' };   // cross-links post to the board's own origin only
    win.window = win; win.parent = { postMessage: (m, origin) => { if (origin === win.location.origin) posted.push(m); } }; doc._window = win;
    const ctx = vm.createContext(win);
    vm.runInContext(SCOPE, ctx);
    vm.runInContext(HELPER, ctx);
    vm.runInContext(tileScript, ctx);
    return { doc, api, win, downloads, posted, $: (id) => doc.getElementById(id) };
  }
  function click(el) { el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })); }

  {
    const t = makeTile();
    await settle();
    const rep = t.$('reportbody').textContent;
    ok(rep.indexOf('Rent income') >= 0 && rep.indexOf('$2,200.00') >= 0 && rep.indexOf('Net operating income') >= 0, 'the P&L rows come from the server');
    ok(t.$('reporthead').textContent.indexOf('year to date') > 0, 'the report heading says year to date');
    click(t.doc.querySelector('[data-report="balance_sheet"]'));
    const bsTxt = t.$('reportbody').textContent;
    ok(bsTxt.indexOf('not known yet') >= 0 && bsTxt.indexOf('No bank accounts are linked yet.') >= 0 && bsTxt.indexOf('$250,000.00 (partial)') >= 0, 'balance sheet rows with status and notes');
    ok(t.$('trend').textContent.indexOf('2027-03-05') >= 0 && t.$('trend').innerHTML.indexOf('bar neg') >= 0, 'the 12-week trend draws (a negative week marked)');
    // LTV / per-door columns
    const ent = t.$('entities');
    ok(ent.textContent.indexOf('LTV') >= 0 && ent.textContent.indexOf('PER DOOR') >= 0, 'LTV and per-door columns');
    ok(ent.textContent.indexOf('42%') >= 0 && ent.textContent.indexOf('70%') >= 0 && ent.textContent.indexOf('$350.00/door/mo') >= 0, 'per-company figures from the server');
    ok(ent.innerHTML.indexOf('Rivergate A &lt;b&gt;LLC&lt;/b&gt;') >= 0, 'company names escaped');
    const facts = ent.querySelector('[data-open="portfolio-facts"]');
    ok(facts && facts.textContent === '— needs facts', 'an UNKNOWN per-door reads "needs facts"');
    click(facts);
    eq(t.posted.map(m => m.layer), ['portfolio-facts'], 'needs facts opens Portfolio Facts');
    // rules + thresholds source
    ok(t.$('rules').textContent.indexOf('55%') >= 0 && t.$('rules').textContent.indexOf('target 50%') >= 0, 'rules show the server value and target');
    ok(/standard ones are in use/.test(t.$('rulesource').textContent), 'where the thresholds came from');
    // transactions: the uncategorized lane, escaped
    const list = t.$('txlist');
    ok(list.querySelectorAll('.txrow').length === 1, 'only the uncategorized one shows by default');
    ok(list.innerHTML.indexOf('<img') < 0 && list.textContent.indexOf('Hardware <img src=x onerror=alert(1)>') >= 0, 'descriptions escaped');
    ok(/1 of 2 transactions in view need a category/.test(t.$('txstatus').textContent), 'lane count');
    t.$('txonly').checked = false; t.$('txonly').dispatchEvent(new Event('change'));
    ok(list.querySelectorAll('.txrow').length === 2, 'untick: every transaction');
    ok(list.querySelector('.txrow[data-id="8"] .txic').checked === true, 'the intercompany box reflects the row');
    // recategorize
    const row = list.querySelector('.txrow[data-id="7"]');
    row.querySelector('.txcat').value = 'OPEX_REPAIRS';
    const before = t.api.calls.length;
    click(row.querySelector('[data-save]'));
    await settle();
    const sent = t.api.calls.slice(before);
    eq(sent[0], { method: 'PATCH', path: '/transactions/7', body: { category_code: 'OPEX_REPAIRS' } }, 'save sends exactly the changed category');
    ok(sent.some(c => c.method === 'GET' && c.path === '/api/dashboard/scoped'), 'the dashboard reloads so the reports pick the change up');
    ok(t.$('txlist').querySelector('.txrow[data-id="7"] .txmsg').textContent === 'Saved.', 'saved message');
    const n0 = t.api.calls.length;
    click(t.$('txlist').querySelector('.txrow[data-id="8"] [data-save]'));
    await settle();
    ok(t.api.calls.length === n0 && t.$('txlist').querySelector('.txrow[data-id="8"] .txmsg').textContent === 'Nothing changed.', 'an unchanged row sends nothing');
    // selection -> server
    const n1 = t.api.calls.length;
    click(t.$('entities').querySelector('tr.entrow[data-code="RIVERGATE_A"]'));
    await settle();
    const sel = t.api.calls.slice(n1).filter(c => c.path.indexOf('/api/dashboard/scoped') === 0);
    eq(sel.map(c => c.path), ['/api/dashboard/scoped?entity_codes=RIVERGATE_B'], 'narrowing asks the server for the selection');
    ok(t.$('headline').textContent.indexOf('$777') >= 0, 'the headline is the server\'s recalculated figure, not a browser sum');
    ok(/Narrowed to 1 of 2/.test(t.$('scopenote').textContent), 'scope note');
    ok(t.$('txlist').querySelectorAll('.txrow').length === 1 && t.$('txlist').querySelector('.txrow[data-id="8"]'), 'transactions follow the selection');
    click(t.$('allbtn'));
    await settle();
    ok(t.$('headline').textContent.indexOf('$777') < 0, 'back to all: the whole-access payload');
    // download
    click(t.doc.querySelector('[data-report="pnl"]'));
    click(t.$('dlcsv'));
    ok(t.downloads.length === 1 && t.downloads[0].type.indexOf('text/csv') === 0 && t.downloads[0].text.indexOf('Rent income,2200') > 0, 'download CSV hands over the report');
    click(t.$('dlpdf'));
    ok(t.downloads.length === 2 && t.downloads[1].type === 'application/pdf' && t.downloads[1].text.indexOf('%PDF-1.4') === 0, 'download PDF');
    ok(/not turned on/.test(t.$('reportnote').textContent), 'says email is not turned on');
    // save to Administration
    let filedUp = null, answer = { ok: true, status: 201, data: { name: 'pnl.pdf' } };
    t.win.flDocuments = { upload: (f, m) => { filedUp = { f: f, m: m }; return Promise.resolve(answer); } };
    click(t.$('filepdf'));
    await settle();
    ok(filedUp && filedUp.m.kind === 'financial_report' && filedUp.m.entity_code === null && /\.pdf$/.test(filedUp.f.name), 'the report is filed as a financial report');
    ok(/Reports and letters/.test(t.$('reportnote').textContent), 'and the screen says where it went');
    answer = { ok: false, status: 403, data: { detail: 'no' } };
    click(t.$('filepdf'));
    await settle();
    ok(/Not allowed/.test(t.$('reportnote').textContent) && !t.$('filepdf').disabled, 'a refusal is said plainly');
    ok(!t.api.calls.some(c => /mail|send/i.test(c.path)), 'no email or send call was made');
    // thresholds (owner)
    const ltv = t.$('thr_ltv_covenant_max');
    ok(ltv && ltv.value === '65', 'the owner sees the thresholds as numbers they know (65%)');
    ltv.value = '60';
    const n2 = t.api.calls.length;
    click(t.$('thrsave'));
    await settle();
    const put = t.api.calls.slice(n2).find(c => c.method === 'PUT');
    eq(put && put.body, Object.assign({}, DEFAULTS, { ltv_covenant_max: 0.6 }), 'save writes all eight to the account settings, LTV as a fraction');
    ok(/Saved/.test(t.$('thrmsg').textContent) && t.api.calls.slice(n2).some(c => c.path === '/api/dashboard/scoped'), 'saved, and the rules reload');
    ok(/own thresholds/.test(t.$('thrnote').textContent) && /lender packet/.test(t.$('thrnote').textContent), 'now reads as the account\'s own, with the coverage note');
    t.$('thr_ltv_target_max').value = '70';
    const n3 = t.api.calls.length;
    click(t.$('thrsave'));
    await settle();
    ok(t.api.calls.length === n3 && /LTV target cannot be above/.test(t.$('thrmsg').textContent), 'an out-of-order set is refused before any request');
    click(t.$('thrreset'));
    ok(t.$('thr_ltv_target_max').value === '50' && /Press Save/.test(t.$('thrmsg').textContent), 'fill in the standard set (not saved until Save)');
  }
  {
    const t = makeTile({ put: { status: 503, data: { detail: 'Saving account thresholds needs a database update that has not been applied yet.' } } });
    await settle();
    click(t.$('thrsave'));
    await settle();
    ok(/database update that has not been applied/.test(t.$('thrmsg').textContent), 'patch 056 missing: the save says so, nothing claimed');
  }
  {
    const t = makeTile({ settings: { status: 403, data: { detail: 'Only the account owner can see or change the capital-rule thresholds.' } } });
    await settle();
    ok(!t.$('thr_ltv_covenant_max') && /Only the account owner/.test(t.$('thrnote').textContent), 'a member: no form, plain words');
    ok(t.$('thrbody').textContent.indexOf('65%') >= 0 && t.$('thrbody').textContent.indexOf('$500.0K') >= 0, 'a member still sees the thresholds in use (from the dashboard)');
  }
  {
    const t = makeTile({ payload: payload({ empty: true }), txRows: [] });
    await settle();
    ok(/No categorized income or expenses/.test(t.$('reportbody').textContent), 'empty P&L: words, not a $0 table');
    ok(/No transactions in the last 12 weeks/.test(t.$('trend').textContent), 'empty trend: words');
    ok(/No bank transactions yet/.test(t.$('txstatus').textContent), 'no transactions: words');
  }
  {
    const t = makeTile({ dash403: true, routes: { 'GET /transactions/list': { status: 403, data: { detail: 'Financial figures need the financials clearance.' } } } });
    await settle();
    ok(/Not allowed/.test(t.$('statusbar').textContent) && /financials clearance/.test(t.$('statusbar').textContent), '403: not allowed, the server detail verbatim');
    ok(/unavailable/.test(t.$('reportbody').textContent) && /unavailable/.test(t.$('trend').textContent), '403: no report or trend shown');
    ok(/Not allowed to load the transactions/.test(t.$('txstatus').textContent), '403 on transactions: plain words');
  }

  // C-1: an account with no companies sees the server's honest zero-data payload, never "No companies selected"
  {
    const p0 = payload({ empty: true, entities: [] });
    p0.scope = { global: false, entity_codes: [] };
    const t = makeTile({ payload: p0, txRows: [] });
    await settle();
    ok(!/No companies selected/.test(t.$('rules').textContent) && !/No companies selected/.test(t.$('reportbody').textContent) && !/No companies selected/.test(t.$('trend').textContent),
      'no companies: rules, report and trend never say "No companies selected"');
    ok(/LTV/.test(t.$('rules').textContent) && /not measured yet/.test(t.$('rules').textContent), "no companies: the server's UNKNOWN rules are shown");
    ok(/No categorized income or expenses/.test(t.$('reportbody').textContent), 'no companies: the empty report says so in words');
    ok(/No companies in your view yet/.test(t.$('entities').textContent), 'no companies: the company table says so');
    ok(!t.api.calls.some(c => c.path.indexOf('entity_codes=') >= 0), 'no companies: no narrowed request is made');
  }
  // C-2: unsaved picks survive every re-render; the save result is visible in the default lane
  {
    const rows = [
      { id: 1, entity_code: 'RIVERGATE_A', posted_date: '2027-03-01', amount: 40, description: 'Paint', merchant_name: null, category_code: null, is_categorized: false, is_intercompany: false },
      { id: 2, entity_code: 'RIVERGATE_A', posted_date: '2027-03-02', amount: 120, description: 'Power bill', merchant_name: null, category_code: null, is_categorized: false, is_intercompany: false },
    ];
    let release = null;
    const t = makeTile({ txRows: rows, routes: {
      'PATCH /transactions/1': (body) => ({ status: 200, data: { transaction: Object.assign({}, rows[0], body, { is_categorized: true }), changed: Object.keys(body) } }),
      'PATCH /transactions/2': (body) => ({ status: 200, data: { transaction: Object.assign({}, rows[1], body, { is_categorized: true }), changed: Object.keys(body) } }),
    } });
    await settle();
    const row = id => t.$('txlist').querySelector('.txrow[data-id="' + id + '"]');
    row(2).querySelector('.txcat').value = 'OPEX_UTILITIES';
    t.$('txq').dispatchEvent(new Event('input'));                            // a search keystroke re-renders the list
    eq(row(2).querySelector('.txcat').value, 'OPEX_UTILITIES', 'a search re-render keeps an unsaved pick');
    row(2).querySelector('.txic').checked = true;
    row(1).querySelector('.txcat').value = 'OPEX_REPAIRS';
    // hold the PATCH so the in-flight state can be seen
    const realX = t.api.callX.bind(t.api);
    t.api.callX = function (m, p, b) { if (m === 'PATCH') { const pr = realX(m, p, b); return new Promise(res => { release = () => res(pr); }); } return realX(m, p, b); };
    click(row(1).querySelector('[data-save]'));
    await settle();
    t.$('txq').dispatchEvent(new Event('input'));                            // re-render while the save is in flight
    ok(row(1).querySelector('[data-save]').disabled === true, 'a Save in flight stays disabled across a re-render');
    const nPatch = t.api.calls.filter(c => c.method === 'PATCH').length;
    click(row(1).querySelector('[data-save]'));
    await settle();
    ok(t.api.calls.filter(c => c.method === 'PATCH').length === nPatch, 'a second press while in flight sends nothing');
    release();
    await settle();
    t.api.callX = realX;
    ok(!row(1), 'the saved row leaves the needs-a-category lane');
    eq(row(2).querySelector('.txcat').value, 'OPEX_UTILITIES', "another row's unsaved category survives the save and the dashboard reload");
    ok(row(2).querySelector('.txic').checked === true, "another row's unsaved between-my-companies tick survives");
    ok(/Saved: Paint is now Repairs and maintenance\./.test(t.$('txstatus').textContent), 'the save result shows in the status line (got ' + t.$('txstatus').textContent + ')');
    click(row(2).querySelector('[data-save]'));
    await settle();
    const last = t.api.calls.filter(c => c.method === 'PATCH').pop();
    eq(last.body, { category_code: 'OPEX_UTILITIES', is_intercompany: true }, 'the kept picks are what gets saved');
  }
  // C-4: the retired knob keys hold the account's thresholds, never an old browser value
  {
    const store = memStore();
    store.setItem('tcc_tile_settings::financials::margo', JSON.stringify({ by: 'manual', values: { ltv_max: 80, per_door_floor: 150 } }));
    store.setItem('tcc_tile_settings::maintenance::margo', JSON.stringify({ values: { approval_threshold: 900 } }));
    const t = makeTile({ store });
    await settle();
    ok(store.getItem('tcc_tile_settings::financials::margo') === null, 'the stale browser threshold copy is dropped');
    eq(JSON.parse(store.getItem('tcc_tile_settings::financials::account')).values, { ltv_max: 65, per_door_floor: 300 }, "the Watchlist / brief-router keys now hold the account's thresholds");
    ok(store.getItem('tcc_tile_settings::maintenance::margo') !== null, "another tile's knobs are left alone");
    t.$('thr_ltv_covenant_max').value = '60';
    t.$('thr_per_door_floor').value = '350';
    click(t.$('thrsave'));
    await settle();
    eq(JSON.parse(store.getItem('tcc_tile_settings::financials::account')).values, { ltv_max: 60, per_door_floor: 350 }, 'a threshold save updates those keys too');
    eq(Array.from(store.m.keys()).filter(k => k.indexOf('tcc_tile_settings::financials::') === 0), ['tcc_tile_settings::financials::account'], 'exactly one copy is kept');
  }

  console.log((failed ? 'FAILED' : 'OK') + ' — ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
