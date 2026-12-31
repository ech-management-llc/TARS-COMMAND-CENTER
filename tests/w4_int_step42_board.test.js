'use strict';
/* W4-INT step 4.2 — the approval inbox (shared/fl-approvals.js) for the second six wave 4 jobs.
   Plain node, no dependencies. Run:  node tests/w4_int_step42_board.test.js   (exit code 1 on failure)

   1. Every step 4.2 proposal tool maps to a real tile in config/layers.json (Scout's deals, Margo's books and investor
      update, the document drop's lead drafts, inbox filing); a check (W4-13) has no tile and no Open button.
   2. Each new kind gets a sensible card: the committer's title and fields drawn as text, and only the keys its server
      takes at approval offered for editing (a fixed company, kind, quarter or source category is shown as fixed; a
      deal promote and an inbox filing offer no Edit at all; a document bill can never be marked paid here).
   3. A tax record's sensitive fields lock Approve until each is ticked, and the acks ride on the approve body.
   4. A document-drop lead draft waiting for its property / vendor shows the shared confirm form (shared/quinn.js),
      reads the pick lists once, and confirms through POST /api/ai/pending/{id}/affirm with only what changed. Without
      quinn.js the card points at Quinn's drop box instead of offering an approve the server would refuse.
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const AP_SRC = read('shared/fl-approvals.js');
const QUINN = read('shared/quinn.js');
const LAYERS = JSON.parse(read('config/layers.json'));
const LAYER_IDS = new Set(LAYERS.layers.map((l) => l.id));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 20); i++) await tick(); }
function text(el) { return el.textContent.replace(/\s+/g, ' '); }

// The step 4.2 proposal tools as src/services/committers/*.py register them, and the tile each change lives on.
const STEP42_TOOLS = {
  propose_deal_create: 'deal-finder', propose_deal_stage: 'deal-finder', propose_deal_decision: 'deal-finder',
  propose_deal_promote: 'deal-finder',
  propose_transaction_category: 'financials', propose_portfolio_fact: 'portfolio-facts', propose_tax_record: 'taxes',
  propose_intake_payable: 'vendors-payables', propose_intake_insurance: 'insurance', propose_intake_compliance: 'compliance',
  propose_lp_update: 'investor-reporting', propose_inbox_route: 'inbox',
  propose_check: 'payroll', // wave 5: W5-14's Payroll & Checks screen (W5-INT)
};

const PROPS = [{ id: '11111111-1111-4111-8111-111111111111', address: '12 Example Lane' }];
const VENDORS = [{ id: '33333333-3333-4333-8333-333333333333', label: 'Acme Plumbing' }];

function makeWin(opts) {
  opts = opts || {};
  const doc = createDocument('<div id="host"></div>');
  const calls = [], posts = [];
  const win = {
    document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, Object, Array, String, Number,
    Date, JSON, Math, RegExp, isNaN, isFinite, encodeURIComponent, decodeURIComponent, Error,
    location: { origin: 'https://board.test', hostname: 'board.test', href: 'https://board.test/layers/employees/artifact/index.html', search: '', hash: '' },
    confirm: () => true, addEventListener() {},
  };
  win.window = win; win.self = win; win.top = win;
  win.parent = { postMessage(msg, origin) { posts.push({ msg, origin }); } };
  win.flApi = {
    authed: () => true,
    callX: (m, p, b) => {
      calls.push({ m, p, b });
      if (m === 'GET' && p === '/api/ai/employees') return Promise.resolve({ ok: true, status: 200, data: [] });
      if (m === 'GET' && p === '/api/ai/pending') return Promise.resolve({ ok: true, status: 200, data: opts.rows || [] });
      if (m === 'GET' && p === '/api/calendar/pending') return Promise.resolve({ ok: true, status: 200, data: [] });
      if (m === 'GET' && (p === '/api/properties' || p === '/api/admin-records?kind=vendor')) {
        const answer = (opts.listsFail && opts.listsFail()) ? { ok: false, status: 0, data: null }
          : { ok: true, status: 200, data: p === '/api/properties' ? PROPS : VENDORS };
        return opts.listsGate ? opts.listsGate.then(() => answer) : Promise.resolve(answer);
      }
      if (m === 'POST') return Promise.resolve({ ok: true, status: 200, data: {} });
      return Promise.resolve({ ok: false, status: 0, data: null });
    },
  };
  vm.createContext(win);
  if (opts.quinn) vm.runInContext(QUINN, win, { filename: 'quinn.js' });
  vm.runInContext(AP_SRC, win, { filename: 'fl-approvals.js' });
  return { win, doc, calls, posts, AP: win.flApprovals, host: doc.getElementById('host') };
}
function row(tool, args, card, over) {
  return Object.assign({ id: 'r-' + tool, tool, status: 'pending', employee_key: 'margo', args,
    card, confidence: { overall: 0.8 }, created_at: '2026-12-01T10:00:00Z' }, over || {});
}

(async () => {
  section('1. every step 4.2 tool maps to a real tile');
  {
    const { AP } = makeWin();
    Object.keys(STEP42_TOOLS).forEach((tool) => {
      const want = STEP42_TOOLS[tool];
      const it = AP.normalize([row(tool, {}, null)], [], [])[0];
      eq(it.tile, want, tool + ' -> ' + want);
      if (want) ok(LAYER_IDS.has(want), want + ' is a layer id in config/layers.json');
    });
    const t = makeWin({ rows: [row('propose_check', { template_id: 't1', payee_record_id: 'p1', amount: '120.00', memo: 'December', issue_date: '2026-12-15' },
      { title: 'Write a check to Example Payee', fields: [['Pay to', 'Example Payee'], ['Amount', '$120.00'], ['What happens', 'A check record only; nothing is printed or paid.']] },
      { employee_key: 'quinn' })] });
    t.AP.mount(t.host, {}); await settle();
    ok(/Write a check to Example Payee/.test(text(t.host)), 'a check card shows its title');
    ok(/nothing is printed or paid/.test(text(t.host)), 'and says what happens');
    // since wave 5 a check maps to Payroll & Checks (above); like every pending card it draws no Open button
    eq(t.host.querySelectorAll('[data-apopen]').length, 0, 'a pending check card has no Open button');
    eq(Array.from(t.host.querySelectorAll('[data-apfield]')).map((x) => x.getAttribute('data-apfield')).sort(), ['amount', 'issue_date', 'memo'], 'only amount, memo and issue date are editable on a check');
  }

  section('2. each new kind gets a sensible card');
  {
    const cases = [
      { tool: 'propose_deal_create', args: { address: '9 Example Ct', entity_code: 'RVG', source: 'drive-by' },
        card: { title: 'New deal: 9 Example Ct', fields: [['Address', '9 Example Ct']] }, edit: ['address', 'entity_code', 'source'], fixed: [] },
      { tool: 'propose_deal_stage', args: { deal_id: 'd1', to_stage: 'analyzer' },
        card: { title: 'Move deal: 9 Example Ct', fields: [['Stage', 'finder -> analyzer']] }, edit: ['to_stage'], fixed: [] },
      { tool: 'propose_deal_decision', args: { deal_id: 'd1', outcome: 'dead', reason: 'Price too high' },
        card: { title: 'Deal decision (dead): 9 Example Ct', fields: [['Outcome', 'dead']] }, edit: ['outcome', 'reason'], fixed: [] },
      { tool: 'propose_deal_promote', args: { deal_id: 'd1' },
        card: { title: 'Promote won deal to a property: 9 Example Ct', fields: [['Address', '9 Example Ct']] }, noEdit: true },
      { tool: 'propose_transaction_category', args: { transaction_id: 7, category_code: 'repairs', from_category: 'uncategorized' },
        card: { title: 'Categorize a bank line', fields: [['Category', 'uncategorized → repairs']] }, edit: ['category_code'], fixed: ['from_category'] },
      { tool: 'propose_portfolio_fact', args: { entity_code: 'RVG', door_count: 12, notes: 'From the year-end sheet' },
        card: { title: 'Update portfolio facts: RVG', fields: [['Company', 'RVG']] }, edit: ['door_count', 'notes'], fixed: ['entity_code'] },
      { tool: 'propose_tax_record', args: { kind: 'tax_filing', entity_code: 'RVG', label: '2025 county statement', details: { year: '2025' }, notes: null },
        card: { title: 'New tax filing record', fields: [['Label', '2025 county statement']] }, edit: ['label'], fixed: ['kind', 'entity_code'] },
      { tool: 'propose_lp_update', args: { period: '2026-Q3', entity_code: 'RVG', headline: 'A steady quarter', narrative: 'Rents collected on time.' },
        card: { title: 'Quarterly investor update, 2026-Q3 (RVG)', fields: [['What happens', 'Saved as a record only. Nothing is sent.']] },
        edit: ['headline', 'narrative'], fixed: ['period', 'entity_code'] },
      { tool: 'propose_inbox_route', args: { source: 'gmail', external_ref: 'm-1', target_type: 'property', target_descriptor: '12 Example Lane' },
        card: { title: 'File a message to a property', fields: [['Note', 'Filing is kept in Foundation Layer only.']] }, noEdit: true },
      { tool: 'propose_intake_payable', args: { item: 'Water heater repair', amount: 300, due_date: '2026-12-20', status: 'unpaid', entity_code: 'RVG', property_id: 'p1' },
        card: { title: 'New bill: Water heater repair', fields: [['Filed by', 'Quinn, from a dropped document']] },
        edit: ['item', 'amount', 'due_date'], fixed: ['status', 'entity_code'] },
    ];
    for (const c of cases) {
      const r = row(c.tool, c.args, Object.assign({}, c.card, { title: c.card.title + ' <img src=x>' }));
      const t = makeWin({ rows: [r] });
      t.AP.mount(t.host, {}); await settle();
      const card = t.host.querySelector('[data-apcard]');
      ok(card && text(card).indexOf(c.card.title + ' <img src=x>') >= 0, c.tool + ': the committer title is drawn as text');
      ok(card && card.querySelectorAll('img').length === 0, c.tool + ': and never as markup');
      ok(card && text(card).indexOf(c.card.fields[0][1]) >= 0, c.tool + ': its fields are shown');
      ok(card && card.querySelector('[data-apact="approve"]') !== null, c.tool + ': Approve is offered');
      if (c.noEdit) {
        ok(card.querySelector('[data-apact="edit"]') === null && card.querySelector('[data-apedit]') === null, c.tool + ': no Edit (its server takes no change at approval)');
        continue;
      }
      const fields = Array.from(card.querySelectorAll('[data-apfield]')).map((x) => x.getAttribute('data-apfield')).sort();
      eq(fields, c.edit.slice().sort(), c.tool + ': exactly the keys its server takes are editable');
      c.fixed.forEach((k) => ok(new RegExp('cannot be changed here').test(text(card.querySelector('[data-apedit]'))), c.tool + ': ' + k + ' is drawn as fixed'));
    }
    // an edit of a fixed key is never sent
    const lp = row('propose_lp_update', { period: '2026-Q3', headline: 'Old', narrative: 'N' }, { title: 'Quarterly investor update', fields: [] });
    const t = makeWin({ rows: [lp] });
    t.AP.mount(t.host, {}); await settle();
    t.host.querySelector('[data-apact="edit"]').click();
    t.host.querySelector('[data-apfield="headline"]').value = 'New';
    t.host.querySelector('[data-apact="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0], { m: 'POST', p: '/api/ai/pending/r-propose_lp_update/approve', b: { edits: { headline: 'New' }, acks: [] } }, 'an investor update approves with the headline edit only');
  }

  section('2b. an employee\'s document is read, and only its title and words can change');
  {
    const words = '## Summary\n<b>Rent</b> collected was $18,450.\n' + 'More. '.repeat(60);
    const t = makeWin({ rows: [row('propose_filed_document', { title: 'Rent report', document_type: 'financial_report', body: words,
      target_type: 'property', target_id: 'p-1', target_descriptor: '101 Rivergate Way', entity_code: 'RVG' },
    { title: 'File a document: Rent report', fields: [['Goes in folder', 'Reports and letters']] })] });
    t.AP.mount(t.host, {}); await settle();
    const doc = t.host.querySelector('[data-apdoc]');
    ok(doc && doc.textContent === words, 'the whole document is on the card, as plain text');
    ok(doc && !doc.querySelector('b'), 'and never as markup');
    t.host.querySelector('[data-apact="edit"]').click();
    eq(Array.from(t.host.querySelectorAll('[data-apfield]')).map((x) => x.getAttribute('data-apfield')).sort(), ['body', 'title'], 'only the title and the words can be changed');
    t.host.querySelector('[data-apfield="title"]').value = 'December rent report';
    t.host.querySelector('[data-apact="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0].b, { edits: { title: 'December rent report' }, acks: [] }, 'approve sends just the change');
  }

  section('3. a tax record\'s sensitive fields lock Approve');
  {
    const r = row('propose_tax_record', { kind: 'tax_filing', label: 'Return', details: { ein_last4: '1234' } },
      { title: 'New tax filing record', fields: [['Label', 'Return']] }, { confidence: { overall: 0.9, sensitive_fields: ['ein_last4'] } });
    const t = makeWin({ rows: [r] });
    t.AP.mount(t.host, {}); await settle();
    const b = t.host.querySelector('[data-apact="approve"]');
    ok(b.disabled, 'Approve is locked until the sensitive field is ticked');
    const cb = t.host.querySelector('[data-apack="ein_last4"]');
    cb.checked = true; cb.dispatchEvent(new (require('./mini_dom').Event)('change', { bubbles: true }));
    ok(!t.host.querySelector('[data-apact="approve"]').disabled, 'ticking it unlocks Approve');
    t.host.querySelector('[data-apact="approve"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0].b, { edits: null, acks: ['ein_last4'] }, 'the ack rides on the approve body');
  }

  section('4. a document-drop lead draft waiting for its property / vendor');
  {
    const r = row('propose_intake_payable', { item: '(not read from the document — enter it)', amount: 300, status: 'unpaid', property_id: PROPS[0].id },
      { title: 'New bill: (not read from the document — enter it)', fields: [['Filed by', 'Quinn']] },
      { status: 'needs_input', employee_key: 'quinn', confidence: { overall: 0.3, problems: { item: 'the item was not read from the document — enter it' } },
        proposed_diff: { via: 'intake', area_lead: 'margo' } });
    const t = makeWin({ rows: [r], quinn: true });
    t.AP.mount(t.host, {}); await settle();
    const wrap = t.host.querySelector('[data-apintake]');
    ok(wrap !== null, 'the inbox draws the shared confirm form');
    ok(t.host.querySelector('[data-apact="approve"]') === null, 'and no Approve the server would refuse (409 until confirmed)');
    eq(t.calls.filter((c) => c.p === '/api/properties').length, 1, 'the property list is read once');
    eq(t.calls.filter((c) => c.p === '/api/admin-records?kind=vendor').length, 1, 'the vendor list is read once');
    const f = t.host.querySelector('[data-apintake]');
    eq(f.querySelector('[data-qitarget="property_id"]').value, PROPS[0].id, 'the matched property is picked once the list lands');
    f.querySelector('[data-qitarget="vendor_id"]').value = VENDORS[0].id;
    f.querySelector('[data-qifield="item"]').value = 'Water heater repair';
    f.querySelector('[data-qact="affirm"]').click(); await settle();
    eq(t.calls.filter((c) => c.m === 'POST')[0], { m: 'POST', p: '/api/ai/pending/r-propose_intake_payable/affirm',
      b: { edits: { vendor_id: VENDORS[0].id, item: 'Water heater repair' } } }, 'confirm posts the affirm with only what changed');

    const nq = makeWin({ rows: [r] });
    nq.AP.mount(nq.host, {}); await settle();
    ok(nq.host.querySelector('[data-apintake]') === null, 'without quinn.js there is no form');
    ok(/Quinn's drop box on Document Navigator/.test(text(nq.host)), 'the card points at Quinn\'s drop box');
    ok(nq.host.querySelector('[data-apopen="document-navigator"]') !== null && nq.host.querySelector('[data-apact="approve"]') === null, 'with an Open button and no Approve');

    // an inbox filing that needs a record picked points at the Inbox tile, where its Confirm record lives
    const ib = row('propose_inbox_route', { source: 'gmail', external_ref: 'm-2', target_type: 'property' }, { title: 'File a message to a property', fields: [['Record', 'Not chosen yet']] },
      { status: 'needs_input', employee_key: 'quinn' });
    const ti = makeWin({ rows: [ib], quinn: true });
    ti.AP.mount(ti.host, {}); await settle();
    ok(ti.host.querySelector('[data-apopen="inbox"]') !== null, 'a filing that needs its record opens the Inbox tile');
    ti.host.querySelector('[data-apopen="inbox"]').click();
    eq(ti.posts.map((p) => [p.msg, p.origin]), [[{ type: 'tcc:open-layer', layer: 'inbox' }, 'https://board.test']], 'posted to the board\'s own origin only');
  }

  section('5. pick lists that land after something was typed (W4-INT RB-1 / RC-6)');
  {
    const { Event } = require('./mini_dom');
    const r = row('propose_intake_compliance', { item: 'Boiler permit', kind: 'permit', due_date: '2027-01-10' },
      { title: 'New compliance item: Boiler permit', fields: [] },
      { id: 'late1', status: 'needs_input', employee_key: 'quinn', confidence: { overall: 0.3, problems: { property: 'no property matched — confirm it' } },
        proposed_diff: { via: 'intake', area_lead: 'iris' } });
    let release;
    const gate = new Promise((res) => { release = res; });
    const t = makeWin({ rows: [r], quinn: true, listsGate: gate });
    t.AP.mount(t.host, {}); await settle();
    const f0 = t.host.querySelector('[data-apintake]');
    ok(/Loading your property list/.test(text(f0)), 'before the lists land the form says it is loading');
    const item = f0.querySelector('[data-qifield="item"]');
    item.value = 'Boiler permit renewal';
    item.dispatchEvent(new Event('input', { bubbles: true }));
    release(); await settle();
    const f = t.host.querySelector('[data-apintake]');
    ok(!/Loading your property list/.test(text(f)), 'after the lists land the form no longer says loading');
    const opts = Array.from(f.querySelectorAll('[data-qitarget="property_id"] option')).map((o) => o.getAttribute('value'));
    eq(opts, [''].concat(PROPS.map((p) => p.id)), 'the property picker now offers the list');
    eq(f.querySelector('[data-qifield="item"]').value, 'Boiler permit renewal', 'what was typed is kept');
    f.querySelector('[data-qitarget="property_id"]').value = PROPS[0].id;
    f.querySelector('[data-qact="affirm"]').click(); await settle();
    const post = t.calls.filter((c) => c.m === 'POST')[0];
    ok(post && post.b && post.b.edits && post.b.edits.property_id === PROPS[0].id && post.b.edits.item === 'Boiler permit renewal',
      'confirm carries the picked property and the typed field');
  }
  {
    let fail = true;
    const r = row('propose_intake_compliance', { item: 'Elevator inspection', kind: 'inspection' }, { title: 'x', fields: [] },
      { id: 'fail1', status: 'needs_input', employee_key: 'quinn', proposed_diff: { via: 'intake', area_lead: 'iris' } });
    const t = makeWin({ rows: [r], quinn: true, listsFail: () => fail });
    const handle = t.AP.mount(t.host, {}); await settle();
    ok(/could not be read/.test(text(t.host.querySelector('[data-apintake]'))), 'a failed read says the list could not be read');
    fail = false;
    await handle.reload(); await settle();
    eq(t.calls.filter((c) => c.p === '/api/properties').length, 2, 'a failed read is asked again on the next reload');
    ok(t.host.querySelectorAll('[data-apintake] [data-qitarget="property_id"] option').length === PROPS.length + 1, 'and the list is drawn');
    await handle.reload(); await settle();
    eq(t.calls.filter((c) => c.p === '/api/properties').length, 2, 'a good read is not asked again');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
