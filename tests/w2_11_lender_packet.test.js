'use strict';
/* W2-11 — the Lender Packet screen reads the packet (shared/fl-lender-packet.js), run (not grepped).
   Plain node, no dependencies, no network.   Run:  node tests/w2_11_lender_packet.test.js   (exit 1 on failure)

     1. The calls: the company packet (all, or one company), the property packet (owner passed for the saved
        bands), ids encoded, and with no flApi (or a throwing one) the answer is status 0.
     2. The words: money that was never entered says "not recorded" (never $0), an explicit 0 is $0, loan-to-value
        bands in plain words, totals that NAME the companies included and left out, the plan or the plan note,
        every refusal per status (403 the books are hidden for your role, 404 per view, 503 the server's words).
     3. The page drawn into tests/mini_dom.js with a fake API: the company view by default, the company picker,
        the property view and its face sheet, 403/404 wording, escaping, Print / Save as PDF calls the browser's
        print, no fake send, and the what-if calculator is still there.
     4. The page's print stylesheet hides the controls and keeps the packet.
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SRC = read('shared/fl-lender-packet.js');
const PAGE = read('layers/lender-packet/artifact/index.html');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async (n) => { for (let i = 0; i < (n || 30); i++) await new Promise((r) => setImmediate(r)); };
const text = (el) => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
const cells = (row) => Array.from(row.querySelectorAll('td')).map(text).join(' | ');

function load(flApi) {
  const win = { console, Promise, encodeURIComponent };
  win.window = win;
  if (flApi !== undefined) win.flApi = flApi;
  vm.runInContext(SRC, vm.createContext(win), { filename: 'fl-lender-packet.js' });
  return win.flLenderPacket;
}

const COMPANY = {
  entity_code: null,
  facts: [
    { entity_code: 'RIVERGATE', door_count: 4, asset_value: 400000, loan_balance: 200000, as_of_date: '2026-11-30',
      ltv: { value: 0.5, status: 'GREEN', headroom: 0.15, threshold: 0.65, target: 0.5 } },
    { entity_code: 'RIVERGATE2', door_count: null, asset_value: null, loan_balance: 50000, as_of_date: null,
      ltv: { value: null, status: 'UNKNOWN', headroom: null, threshold: 0.65, target: 0.5 } },
  ],
  totals: { entities_included: ['RIVERGATE'], entities_excluded_unknown: ['RIVERGATE2'], asset_value: 400000,
    loan_balance: 200000, ltv: { value: 0.5, status: 'GREEN', headroom: 0.15 } },
  loans: [{ id: 'l1', label: 'First mortgage', entity_code: 'RIVERGATE', property_id: 'p1',
    details: { lender: 'Rivergate Bank', current_balance: 150000, rate: 6.5, maturity: '2031-06-01' }, notes: null }],
  plan: null,
  plan_note: 'no ACTIVE business plan — drafts are never substituted',
};

const PROPERTY = {
  property: { id: 'p1', address: '12 Rivergate Way', entity_code: 'RIVERGATE', status: 'occupied', units: 2, beds: 3, baths: 2, sqft: 1400 },
  purchase: { price: 100000, date: null },
  rehab: { available: true, projects: [{ id: 'r1', name: 'Kitchen', status: 'active', estimate: 30000, estimate_basis: 'budget', billed: 8000 }],
    estimate_total: 30000, billed_total: 8000, projects_without_estimate: [], note: null },
  all_in: { value: 130000, basis: 'purchase price + planned rehab' },
  value: { market_value: 200000 },
  rents: { units: [{ id: 'u1', label: 'A', status: 'occupied', market_rent: 1100, lease_rent: 1050 },
    { id: 'u2', label: 'B', status: 'vacant', market_rent: 900, lease_rent: null }],
    projected_monthly: 2000, units_without_market_rent: [], current_monthly: 1050, active_leases: 1, note: null },
  loans: [],
  scenarios: { basis: 'current value', bands: [{ ltv_pct: 70, loan_amount: 140000, vs_all_in: 10000 },
    { ltv_pct: 80, loan_amount: 160000, vs_all_in: 30000 }], source: 'default', owner: null, note: 'no LTV bands saved on this tile' },
  unknown: [],
  documents: [],
};

(async () => {
  section('1. the calls');
  {
    const calls = [];
    const lp = load({ callX(m, p) { calls.push([m, p]); return Promise.resolve({ ok: true, status: 200, data: {} }); } });
    await lp.company();
    await lp.company('RIVER GATE/1');
    await lp.property('p 1/x');
    await lp.property('p1', "Owner & Sons' LLC");
    eq(calls, [
      ['GET', '/api/lender-packet'],
      ['GET', '/api/lender-packet?entity_code=RIVER%20GATE%2F1'],
      ['GET', '/api/lender-packet/property/p%201%2Fx'],
      ['GET', '/api/lender-packet/property/p1?owner=Owner%20%26%20Sons\'%20LLC'],
    ], 'every read goes through callX with its id, company and owner encoded');
    eq(calls.filter((c) => c[0] !== 'GET').length, 0, 'the screen only reads: nothing is posted or sent');
    const none = load();
    eq(await none.company(), { ok: false, status: 0, data: null }, 'no flApi answers status 0');
    const thrower = load({ callX() { throw new Error('boom'); } });
    eq((await thrower.property('p1')).status, 0, 'a throwing flApi answers status 0');
    const rejecter = load({ callX() { return Promise.reject(new Error('down')); } });
    eq((await rejecter.company()).status, 0, 'a rejected call answers status 0');
  }

  section('2. the words');
  {
    const U = load().util;
    eq(U.money(null), 'not recorded', 'a missing figure says not recorded');
    eq(U.money(undefined), 'not recorded', 'an absent figure says not recorded');
    eq(U.money(0), '$0', 'an explicit 0 is a real $0');
    eq(U.money(130000), '$130,000', 'money is whole dollars');
    eq(U.money(true), 'not recorded', 'true is not a number');
    eq(U.signed(-5000), '−$5,000', 'a loan short of all-in reads with a minus');
    eq(U.signed(10000), '+$10,000', 'a loan over all-in reads with a plus');
    eq(U.ltvWords({ value: 0.5625, status: 'YELLOW' }), '56.3% (over the standard target, under the standard ceiling)', 'a yellow LTV in words');
    eq(U.ltvWords({ value: 0.7, status: 'RED' }), '70% (over the standard ceiling)', 'a red LTV names the standard ceiling, never "your" ceiling');
    eq(U.ltvWords({ value: null, status: 'UNKNOWN' }), 'not known yet', 'an unknown LTV is not known, never 0%');
    eq(U.ltvWords({ value: 0, status: 'GREEN' }), '0% (at or under the standard target)', 'a debt-free company is a real 0%');
    eq(U.totalsSentence(COMPANY.totals), 'Totals cover 1 company: RIVERGATE. Left out because a figure is missing: RIVERGATE2.', 'totals name who is in and who is left out');
    eq(U.totalsSentence({ entities_included: [], entities_excluded_unknown: ['A', 'B', 'C'] }),
      'No company has both a value and a loan balance recorded, so there are no totals yet. Left out because a figure is missing: A, B and C.', 'no totals when no company is complete');
    eq(U.unknownSentence(['purchase price', 'rehab']), 'Not recorded yet: purchase price and rehab. Those figures stay blank rather than guessed.', 'the unknown list in words');
    eq(U.unknownSentence([]), '', 'nothing unknown, nothing said');
    ok(/hidden/.test(U.refusal({ status: 403 }, 'company', true)) && /can't see the books/.test(U.refusal({ status: 403 }, 'property', true)), '403: your role can\'t see the books');
    ok(/Add each company's value and loan balance/.test(U.refusal({ status: 404 }, 'company', true)), '404 company view: add company figures first');
    ok(/isn't in your account/.test(U.refusal({ status: 404 }, 'property', true)), '404 property view: the property is not in reach');
    eq(U.refusal({ status: 503, data: { detail: 'needs patch 045' } }, 'property', true), 'needs patch 045', "503: the server's own words");
    ok(/Sign in/.test(U.refusal({ status: 0 }, 'company', false)), 'signed out: sign in');
    ok(/Reload/.test(U.refusal({ status: 0 }, 'company', true)), 'signed in, no answer: reload');
    ok(/data-plan="none"/.test(U.planBlock(COMPANY)) && /No plan is marked as the one lenders see/.test(U.planBlock(COMPANY)), 'no active plan: the plan note, never a draft');
    const withPlan = U.planBlock({ plan: { title: 'Grow to <20> doors', summary: "Buy & hold 'Rivergate'" } });
    ok(/data-plan="active"/.test(withPlan) && /Grow to &lt;20&gt; doors/.test(withPlan) && /Buy &amp; hold &#39;Rivergate&#39;/.test(withPlan), 'the active plan, escaped');
  }

  section('3. the page');
  function bodyHtml() {
    const m = /<body>([\s\S]*?)<script>/.exec(PAGE);
    return '<body>' + m[1] + '</body>';
  }
  async function makePage(opts) {
    opts = opts || {};
    const doc = createDocument(bodyHtml());
    const target = new EventTarget();
    const calls = [], posted = [];
    let printed = 0;
    function answer(m, p) {
      calls.push([m, p]);
      if (opts.api) { const r = opts.api(m, p); if (r) return r; }
      if (p === '/api/entities') return { ok: true, status: 200, data: [{ code: 'RIVERGATE', name: 'Rivergate Holdings' }, { code: 'RIVERGATE2', name: null }] };
      if (p === '/api/properties') return { ok: true, status: 200, data: [{ id: 'p1', address: '12 Rivergate Way' }, { id: 'p2', address: '<b>14</b> Rivergate' }] };
      if (/^\/api\/lender-packet\/property\//.test(p)) return { ok: true, status: 200, data: PROPERTY };
      if (/^\/api\/lender-packet/.test(p)) return { ok: true, status: 200, data: COMPANY };
      return { ok: false, status: 404, data: null };
    }
    const win = {
      document: doc, console, URL, Promise, Event, CustomEvent, encodeURIComponent, decodeURIComponent,
      setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 20)), clearTimeout,
      addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
      print: () => { printed++; },
    };
    win.window = win; win.self = win;
    win.location = { origin: 'https://board.example.test' };   // cross-links post to the board's own origin only
    win.parent = { postMessage: (msg, origin) => { if (origin === win.location.origin) posted.push(msg); } };
    doc._window = target;
    win.flApi = { authed: () => opts.authed !== false, authExpired: () => false, callX: (m, p) => Promise.resolve(answer(m, p)) };
    if (opts.tileState) win.flTileState = opts.tileState;
    const ctx = vm.createContext(win);
    vm.runInContext(SRC, ctx, { filename: 'fl-lender-packet.js' });
    const ctrl = win.flLenderPacket.mount({ document: doc, owner: () => opts.owner || null });
    if (opts.wait !== false) { await ctrl.ready; await settle(); }
    return { doc, win, ctrl, calls, posted, printed: () => printed, $: (id) => doc.getElementById(id) };
  }
  const change = async (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); await settle(); };
  const click = async (el) => { el.click(); await settle(); };

  {
    const pg = await makePage();
    const out = pg.$('lp-out');
    ok(!!out.querySelector('[data-view="company"]'), 'the company view draws first');
    eq(pg.calls.filter((c) => /lender-packet/.test(c[1])).map((c) => c[1]), ['/api/lender-packet'], 'it reads the whole-account packet');
    eq(text(out.querySelector('[data-total="value"]')), '$400,000', 'total value from the server totals');
    eq(text(out.querySelector('[data-total="ltv"]')), '50%', 'the total loan-to-value is the figure alone');
    ok(/at or under the standard target/.test(text(out)), 'with its band in small print');
    ok(/Left out because a figure is missing: RIVERGATE2/.test(text(out.querySelector('[data-totals-line]'))), 'the totals line names the left-out company');
    ok(/not recorded/.test(text(out)) && !/\$0\b/.test(text(out)), 'missing company figures say not recorded, never $0');
    ok(/Rivergate Bank/.test(text(out)) && /\$150,000/.test(text(out)), 'the loans are listed with lender and balance');
    ok(!!out.querySelector('[data-plan="none"]'), 'no active plan: the plan note shows');
    const opts = Array.from(pg.$('lp-entity').querySelectorAll('option')).map((o) => [o.getAttribute('value'), text(o)]);
    eq(opts, [['', 'All my companies'], ['RIVERGATE', 'Rivergate Holdings (RIVERGATE)'], ['RIVERGATE2', 'RIVERGATE2']], 'the company picker lists the account\'s own companies');

    await change(pg.$('lp-entity'), 'RIVERGATE');
    eq(pg.calls.filter((c) => /lender-packet/.test(c[1])).pop()[1], '/api/lender-packet?entity_code=RIVERGATE', 'picking a company reads its packet');

    await click(pg.$('lp-tab-property'));
    ok(!!pg.$('lp-out').querySelector('[data-pick-property]'), 'the property view asks for a property first');
    eq(pg.$('lp-pick-company').style.display, 'none', 'the company picker hides in the property view');
    const popts = Array.from(pg.$('lp-property').querySelectorAll('option')).map((o) => text(o));
    eq(popts, ['Pick a property', '12 Rivergate Way', '<b>14</b> Rivergate'], 'the property picker lists the properties, escaped');
    ok(pg.$('lp-property').querySelector('b') === null, 'a property address with markup is never parsed');

    await change(pg.$('lp-property'), 'p1');
    eq(pg.calls.filter((c) => /lender-packet/.test(c[1])).pop()[1], '/api/lender-packet/property/p1', 'picking a property reads its packet');
    const sheet = pg.$('lp-out').querySelector('[data-view="property"]');
    ok(!!sheet, 'the face sheet draws');
    eq(['purchase', 'rehab', 'allin', 'value', 'rent', 'leased'].map((k) => text(sheet.querySelector('[data-fig="' + k + '"]'))),
      ['$100,000', '$30,000', '$130,000', '$200,000', '$2,000', '$1,050'], 'the face sheet figures come from the server packet');
    eq(Array.from(sheet.querySelectorAll('[data-band]')).map(cells),
      ['70% loan-to-value | $140,000 | +$10,000', '80% loan-to-value | $160,000 | +$30,000'], 'the refinance scenarios, from the server bands');
    ok(/Default bands \(70% and 80%\)/.test(text(sheet.querySelector('[data-band-note]'))), 'default bands say they are the defaults');
    ok(/no active lease/.test(text(sheet)), 'a door with no active lease says so');

    await click(pg.$('lp-print'));
    eq(pg.printed(), 1, 'Print / Save as PDF opens the browser print window');

    await click(pg.$('lp-tab-company'));
    const planBtn = pg.$('lp-out').querySelector('[data-flopen="business-plan"]');
    await click(planBtn);
    eq(pg.posted.slice(-1)[0], { type: 'tcc:open-layer', layer: 'business-plan' }, 'the plan note opens Business Plan');
  }

  {
    const pg = await makePage({ owner: 'Owner B', api: (m, p) => (/^\/api\/lender-packet\/property\//.test(p)
      ? { ok: true, status: 200, data: Object.assign({}, PROPERTY, {
        property: Object.assign({}, PROPERTY.property, { address: '<img src=x onerror=alert(1)>' }),
        purchase: { price: null, date: null }, all_in: { value: null, basis: null },
        unknown: ['purchase price'],
        scenarios: Object.assign({}, PROPERTY.scenarios, { source: 'tile_settings', owner: 'Owner <B>',
          bands: [{ ltv_pct: 65, loan_amount: 130000, vs_all_in: null }] }) }) } : null) });
    await click(pg.$('lp-tab-property'));
    await change(pg.$('lp-property'), 'p1');
    eq(pg.calls.filter((c) => /lender-packet\/property/.test(c[1])).pop()[1], '/api/lender-packet/property/p1?owner=Owner%20B', 'the settings owner is passed for the saved bands');
    const sheet = pg.$('lp-out').querySelector('[data-view="property"]');
    ok(sheet.querySelector('img') === null && /<img src=x/.test(text(sheet.querySelector('[data-prop-address]'))), 'an address with markup is escaped');
    eq(text(sheet.querySelector('[data-fig="purchase"]')), 'not recorded', 'an unknown purchase price says not recorded');
    eq(text(sheet.querySelector('[data-fig="allin"]')), 'not recorded', 'so all-in is not recorded either');
    ok(/Not recorded yet: purchase price/.test(text(sheet.querySelector('[data-unknown]'))), 'the unknown figures are named');
    eq(cells(sheet.querySelector('[data-band="65"]')), '65% loan-to-value | $130,000 | not recorded', 'a band with unknown all-in leaves the gap blank');
    ok(/Bands from this tile's settings for Owner <B>\./.test(text(sheet.querySelector('[data-band-note]'))) && !sheet.querySelector('[data-band-note] b'), 'saved bands name the owner, escaped');
  }

  {
    const pg = await makePage({ api: (m, p) => (/^\/api\/lender-packet/.test(p) ? { ok: false, status: 403, data: { detail: 'sensitive financials require the clearance' } } : null) });
    const box = pg.$('lp-out').querySelector('[data-refusal="403"]');
    ok(!!box && /can't see the books/.test(text(box)), '403 company view: your role can\'t see the books');
    await click(pg.$('lp-tab-property'));
    await change(pg.$('lp-property'), 'p1');
    ok(/can't see the books/.test(text(pg.$('lp-out'))), '403 property view: the same words');
  }

  {
    const pg = await makePage({ api: (m, p) => (/^\/api\/lender-packet\/property/.test(p) ? { ok: false, status: 404, data: { detail: 'property not found' } }
      : /^\/api\/lender-packet/.test(p) ? { ok: false, status: 404, data: { detail: 'no portfolio facts recorded' } } : null) });
    const box = pg.$('lp-out').querySelector('[data-refusal="404"]');
    ok(!!box && /Add each company's value and loan balance first/.test(text(box)), '404 company view: add company figures first');
    ok(!!box.querySelector('[data-flopen="portfolio-facts"]') && !!box.querySelector('[data-flopen="property-file"]'), 'and links to where the figures are entered');
    await click(pg.$('lp-tab-property'));
    await change(pg.$('lp-property'), 'p9');
    ok(/isn't in your account any more/.test(text(pg.$('lp-out'))), '404 property view: not in your account');
  }

  {
    const pg = await makePage({ authed: false });
    ok(/Sign in to the Command Center/.test(text(pg.$('lp-out'))), 'signed out: sign in, and nothing is read');
    eq(pg.calls.length, 0, 'signed out: no calls');
  }

  {
    // a slow first answer must not overwrite a newer choice
    let release;
    const slow = new Promise((r) => { release = r; });
    const pg = await makePage({ api: (m, p) => (p === '/api/lender-packet?entity_code=RIVERGATE' ? slow.then(() => ({ ok: true, status: 200, data: Object.assign({}, COMPANY, { entity_code: 'RIVERGATE' }) })) : null) });
    pg.$('lp-entity').value = 'RIVERGATE'; pg.$('lp-entity').dispatchEvent(new Event('change', { bubbles: true }));
    await change(pg.$('lp-entity'), 'RIVERGATE2');
    release(); await settle();
    ok(/COMPANY · RIVERGATE2/.test(text(pg.$('lp-out'))) || /ALL YOUR COMPANIES/.test(text(pg.$('lp-out'))), 'the older answer does not replace the newer choice');
    ok(!/COMPANY · RIVERGATE\b(?!2)/.test(text(pg.$('lp-out'))), 'the stale company packet is dropped');
  }

  {
    // review C-1: a company loan that names no property is not listed as secured by this property
    const pg = await makePage({ api: (m, p) => (/^\/api\/lender-packet\/property\//.test(p)
      ? { ok: true, status: 200, data: Object.assign({}, PROPERTY, { loans: [
        { id: 'l1', label: 'First mortgage', entity_code: 'RIVERGATE', property_id: 'p1', details: { lender: 'Rivergate Bank', current_balance: 150000 }, notes: null },
        { id: 'l2', label: 'Old company note', entity_code: 'RIVERGATE', property_id: null, details: { lender: 'Other Bank', current_balance: 90000 }, notes: null },
      ] }) } : null) });
    await click(pg.$('lp-tab-property'));
    await change(pg.$('lp-property'), 'p1');
    const sheet = pg.$('lp-out').querySelector('[data-view="property"]');
    const onProp = text(sheet.querySelector('[data-loans-on-property]'));
    const unnamed = text(sheet.querySelector('[data-loans-unnamed]'));
    ok(/First mortgage/.test(onProp) && !/Old company note/.test(onProp), 'only the loan naming this property is under LOANS ON THIS PROPERTY');
    ok(/Old company note/.test(unnamed) && /may not be secured by this property/.test(unnamed), 'a company loan with no property named gets its own heading and says so');
    ok(/COMPANY LOANS WITH NO PROPERTY NAMED/.test(text(sheet)), 'the separate heading shows');
    const U = load().util;
    ok(!/NO PROPERTY NAMED/.test(U.loansSections([{ id: 'l1', label: 'A', property_id: 'p1', details: {} }])), 'no unnamed loans, no extra heading');
  }

  {
    // review C-4: picking "By property" while the pickers are still answering is kept
    let release;
    const slow = new Promise((r) => { release = r; });
    const pg = await makePage({ wait: false, api: (m, p) => (p === '/api/properties' ? slow.then(() => ({ ok: true, status: 200, data: [{ id: 'p1', address: '12 Rivergate Way' }] })) : null) });
    await settle();
    ok(!!pg.$('lp-out').querySelector('[data-view="company"]'), 'the company packet draws without waiting for the pickers');
    await click(pg.$('lp-tab-property'));
    release(); await pg.ctrl.ready; await settle();
    eq(pg.ctrl.state.view, 'property', 'the view stays on By property after the pickers answer');
    eq(pg.$('lp-pick-property').style.display, '', 'the property picker stays shown');
    ok(!!pg.$('lp-out').querySelector('[data-pick-property]'), 'the screen still asks for a property');
  }

  {
    // review S-2: a settings save still on its way holds the property packet until it lands
    let releasePut;
    const putSlow = new Promise((r) => { releasePut = r; });
    const puts = [];
    const tileState = { put: (k, st) => { puts.push(k); return k === 'tile_settings::lender-packet' ? putSlow.then(() => ({ ok: true, status: 200 })) : Promise.resolve({ ok: true, status: 200 }); } };
    const pg = await makePage({ tileState });
    await click(pg.$('lp-tab-property'));
    await change(pg.$('lp-property'), 'p1');
    const before = pg.calls.filter((c) => /lender-packet\/property/.test(c[1])).length;
    pg.win.flTileState.put('tile_settings::lender-packet', { owners: {} });   // what the settings bar does on save
    pg.ctrl.reload(); await settle();
    eq(pg.calls.filter((c) => /lender-packet\/property/.test(c[1])).length, before, 'no packet read while the save is on its way');
    releasePut(); await settle();
    eq(pg.calls.filter((c) => /lender-packet\/property/.test(c[1])).length, before + 1, 'the packet is read once the save has landed');
    eq(puts, ['tile_settings::lender-packet'], 'the save itself still goes through');
    pg.win.flTileState.put('other-key', {}); pg.ctrl.reload(); await settle();
    eq(pg.calls.filter((c) => /lender-packet\/property/.test(c[1])).length, before + 2, 'a save of another key does not hold the packet');
  }

  section('4. the page source');
  {
    ok(/@media print\{/.test(PAGE), 'the page has a print stylesheet');
    const printCss = /@media print\{([\s\S]*?)\n  \}/.exec(PAGE)[1];
    ok(/\.no-print[^{]*\{display:none !important\}/.test(printCss) && /button/.test(printCss) && /\.fls-bar/.test(printCss), 'print hides the controls, the settings bar and the what-if');
    ok(/background:#fff !important/.test(printCss), 'print is on white paper');
    ok(/id="lp-print"/.test(PAGE) && /Save as PDF/.test(PAGE), 'a Print / Save as PDF button');
    ok(/shared\/fl-lender-packet\.js/.test(PAGE), 'the page loads the packet helper');
    ok(!/Would send now|Draft prepared|Full auto|emailLender/.test(PAGE + SRC), 'no fake send');
    ok(/nothing is emailed from this screen/.test(PAGE), 'the banner says nothing is emailed');
    ok(!/fetch\(/.test(SRC) && !/Authorization/.test(SRC), 'the helper hand-rolls no fetch and handles no token');
    ok(SRC.indexOf("'\"': '&quot;', \"'\": '&#39;'") > 0, 'the escaper covers all five characters');
    ok(/function recompute/.test(PAGE) && /id="i-purchase"/.test(PAGE), 'the what-if calculator is still on the page');
    ok(/class="card no-print"/.test(PAGE), 'the what-if never prints');
    ok(!/link in progress/.test(PAGE), 'the old "link in progress" promise is gone');
    const sw = read('sw.js');
    ok(/'\.\/shared\/fl-lender-packet\.js'/.test(sw), 'the helper is precached');
  }

  console.log((failed ? 'FAILED' : 'OK') + ' — ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL (threw): ' + (e && e.stack || e)); process.exit(1); });
