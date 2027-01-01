'use strict';
/* "Save to Administration" on the lender packet, investor statement and deal sheet screens.
   Plain node, no network. Run: node tests/w7_save_doc.test.js   (--out FILE also writes the documents made)
   1. flSaveDoc: what it posts, what it says, one save at a time, every failure said plainly.
   2. The documents: every figure on the screen, unknown never $0, a stray | never breaks a table.
   3. The pages load the helper before the code that uses it and wire the button. Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const read = (r) => fs.readFileSync(path.join(__dirname, '..', r), 'utf8');
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log('  FAIL: ' + m); } }
function eq(a, b, m) { ok(JSON.stringify(a) === JSON.stringify(b), m + ' (got ' + JSON.stringify(a) + ')'); }
function world(callX) {
  const w = { console, Promise, encodeURIComponent, isFinite }; w.window = w;
  if (callX) w.flApi = { callX };
  vm.createContext(w);
  ['shared/fl-save-doc.js', 'shared/fl-lender-packet.js', 'shared/fl-api-investor.js'].forEach((f) => vm.runInContext(read(f), w, { filename: f }));
  return w;
}
const COMPANY = { entity_code: null, facts: [{ entity_code: 'RIV', door_count: 4, asset_value: 400000, loan_balance: 200000, as_of_date: '2026-11-30', ltv: { value: 0.5, status: 'GREEN' } },
  { entity_code: 'RIV2', door_count: null, asset_value: null, loan_balance: null, ltv: { value: null, status: 'UNKNOWN' } }],
  totals: { entities_included: ['RIV'], entities_excluded_unknown: ['RIV2'], asset_value: 400000, loan_balance: 200000, ltv: { value: 0.5, status: 'GREEN' } },
  loans: [{ label: 'First | mortgage', entity_code: 'RIV', details: { lender: 'Rivergate Bank', principal: 0, rate: 6.5, maturity: '2031-06-01' } }],
  plan: { title: 'Grow', summary: 'Buy\n# and hold' } };
const PROPERTY = { property: { id: 'p1', address: '12 Rivergate Way' }, purchase: { price: 100000 }, rehab: { estimate_total: null, projects: [], note: 'No projects yet.' },
  all_in: { value: null }, value: { market_value: 200000 }, rents: { units: [{ label: 'A', status: 'vacant', market_rent: 900, lease_rent: null }], projected_monthly: 900, current_monthly: null },
  loans: [{ label: 'Old note', property_id: null, details: {} }], scenarios: { bands: [{ ltv_pct: 70, loan_amount: 140000, vs_all_in: -5000 }] }, unknown: ['rehab'] };
const STATEMENT = { period: '2026-Q4', entity_code: 'RIV', investors: [{ name: 'Alder Rivergate', totals: { contributed: 50000, distributed: null, return_of_capital: 0, net_cash_in: 50000, irr: null, irr_status: 'unknown', missing: ['no value'] },
  stakes: [{ entity_code: 'RIV', pct: 25, unfunded_commitment: 0, noi_share_period: null }] }], left_out: ['One event with no date'] };

(async () => {
  const sent = []; let answer = { ok: true, status: 201, data: { name: 'x.pdf', folder: 'Reports and letters' } };
  const w = world((m, p, b) => { sent.push([m, p, b]); return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer); });
  const ui = { button: { disabled: false }, note: { textContent: '' } };
  const first = w.flSaveDoc.save({ title: 't' }, ui);
  ok(ui.button.disabled, 'the button is off while it saves');
  await w.flSaveDoc.save({ title: 't' }, ui); await first;
  eq(sent, [['POST', '/api/documents/written', { title: 't' }]], 'two quick clicks save one file');
  ok(/Reports and letters folder, as x\.pdf/.test(ui.note.textContent) && !ui.button.disabled, 'says where it went');
  for (const [a, words] of [[{ ok: false, status: 403, data: { detail: 'needs the financials clearance' } }, /Not saved: needs the financials clearance/],
    [{ ok: false, status: 404, data: { detail: 'Not Found' } }, /does not have this yet/], [{ ok: false, status: 405, data: null }, /does not have this yet/],
    [{ ok: false, status: 422, data: { detail: [{ msg: 'x' }] } }, /refused it/], [{ ok: false, status: 401, data: null }, /Sign in again/], [new Error('down'), /no answer/]]) {
    answer = a; await w.flSaveDoc.save({ title: 't' }, ui);
    ok(words.test(ui.note.textContent) && !ui.button.disabled, 'a failure is said plainly: ' + ui.note.textContent);
  }
  const alone = world(); await alone.flSaveDoc.save({ title: 't' }, ui);
  ok(/Sign in/.test(ui.note.textContent), 'signed out: sign in');

  const U = w.flLenderPacket.util, c = U.companyDoc(COMPANY), p = U.propertyDoc(PROPERTY);
  eq([c.title, c.document_type, c.entity_code], ['Lender packet, all companies', 'financial_report', null], 'the company packet');
  ok(/\| RIV \| 4 \| \$400,000 \| \$200,000 \| 50% \| 2026-11-30 \|/.test(c.body) && /\| RIV2 \| not recorded \| not recorded \| not recorded \| not known yet \|/.test(c.body), 'every company row; missing is never $0');
  ok(/\| First mortgage \| Rivergate Bank \| RIV \| \$0 \| 6\.5% \| 2031-06-01 \|/.test(c.body), 'a | in a name cannot add a column, and a real 0 is $0');
  ok(/Left out because a figure is missing: RIV2/.test(c.body) && /Buy # and hold/.test(c.body), 'who was left out, and the plan on one line');
  eq([p.target_type, p.target_id, p.entity_code], ['property', 'p1', undefined], 'the property packet is tied to its property');
  ok(/All-in \| not recorded/.test(p.body) && /−\$5,000/.test(p.body) && /no active lease/.test(p.body) && /may not be secured/.test(p.body) && /No projects yet/.test(p.body), 'the face sheet, whole');
  const s = w.flInvestor.statementDoc(STATEMENT, (k) => 'Rivergate One LLC');
  eq([s.title, s.entity_code], ['Investor statement 2026-Q4, Rivergate One LLC', 'RIV'], 'the statement');
  ok(/Distributed \| not known yet/.test(s.body) && /Return of capital \| \$0\.00/.test(s.body) && /Not known: no value/.test(s.body) && /- One event with no date/.test(s.body), 'its figures and what it leaves out');

  const LP = read('layers/lender-packet/artifact/index.html'), IR = read('layers/investor-reporting/artifact/index.html'), DS = read('layers/deal-screener/artifact/index.html');
  for (const [name, page, id, user] of [['lender', LP, 'lp-save', 'fl-lender-packet.js'], ['investor', IR, 'ir-file', 'fl-api-investor.js'], ['deal', DS, 'btn-file', 'fl-deals-list.js']]) {
    ok(page.indexOf('id="' + id + '"') > 0 && page.indexOf('fl-save-doc.js') > 0 && page.indexOf('fl-save-doc.js') < page.indexOf('src="../../../shared/' + user), name + ': the button and its helper are on the page');
  }

  // the deal sheet: the page's own functions, over made-up fields
  const from = (a, b) => DS.slice(DS.indexOf(a), DS.indexOf(b));
  const val = { title: '12 Rivergate Way', entity: 'RIV', type: 'Duplex', units: '2', 'year-built': '1990', rents: '2000', opex: '500', debt: '900', loan: '100000', purchase: '150000', 'market-value': '160000', notes: 'Roof is new' };
  const els = {}; const el = (id) => els[id] || (els[id] = { value: val[id] || '', textContent: /verdict/.test(id) ? 'Looks fine' : '', disabled: false });
  let filed = null;
  const d = { console, document: { getElementById: el }, byId: el, num: (i) => Number(val[i] || 0), fieldVal: (i) => (val[i] === undefined ? null : Number(val[i])), RECORD: null, DEAL_ID: 'd1',
    T: { liquidity_reserve: 500000 }, fmtPct: (n) => Math.round(n * 1000) / 10 + '%', fmtMult: (n) => n.toFixed(2) + 'x', flSaveDoc: { save: (x) => { filed = x; } } };
  d.window = d; vm.createContext(d);
  vm.runInContext(from('function fmtMoney(', 'function fmtPct(').split('\nfunction fmtPct')[0] + '\n' + from('function dealMarkdown()', 'function exportMarkdown()') + from('function fileDeal()', '// --- Ops Takeoff'), d);
  vm.runInContext('fileDeal()', d);
  eq([filed.title, filed.document_type, filed.target_type, filed.target_id], ['Deal sheet, 12 Rivergate Way', 'deal_analysis', 'deal', 'd1'], 'the deal sheet is filed on its deal');
  ok(!/^# |Generated by|undefined/m.test(filed.body) && /Roof is new/.test(filed.body) && /\*\*NOI\*\*/.test(filed.body), 'its body, without the file heading and foot');
  ok(/Asking Price \| not entered/.test(filed.body) && /Current: not entered/.test(filed.body) && /After close:\*\* —/.test(filed.body) && !/\$0\b/.test(filed.body) && /only what is entered\) \| \$150,000/.test(filed.body), 'an empty box is not entered, never $0');
  val.title = els.title.value = ''; filed = null; vm.runInContext('fileDeal()', d);
  ok(filed === null && /title first/.test(els['file-note'].textContent), 'no title: asks for one');
  val.title = els.title.value = '12 Rivergate Way'; d.DEAL_ID = null; vm.runInContext('fileDeal()', d);
  ok(filed && !('target_id' in filed), 'an unsaved deal is filed on its own');

  const out = process.argv.indexOf('--out');
  if (out > 0) fs.writeFileSync(process.argv[out + 1], JSON.stringify([c, p, s, filed]));
  console.log(passed + ' passed, ' + failed + ' failed'); process.exit(failed ? 1 : 0);
})();
