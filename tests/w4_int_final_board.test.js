'use strict';
/* W4-INT final step — the last board wiring of wave 4 (shared/fl-approvals.js).
   Plain node, no dependencies. Run:  node tests/w4_int_final_board.test.js   (exit code 1 on failure)

   1. Every wave 4 proposal tool (steps 4.1 and 4.2, plus Margo's 1031 record wired at the end) maps to a real tile in
      config/layers.json with its own name on the Open button. propose_exchange_1031 opens the Calendar: the board has no
      1031 screen (Sell / Exit stays static under A-7) and an exchange shows only as its 45/180-day dates there. A check
      (W4-13) opens Payroll & Checks since wave 5 (W5-14's screen, W5-INT). Every TOOL_TILE value is a layer id and has a TILE_NAME.
   2. A card's title prefers the committer's own card title over every generic wording (a document link names what it
      links to); a served summary still comes first, and an admin record keeps the inbox's kind words.
   3. A wave 4 record whose own patch (068-074) is not applied says it is this part that needs a database update, not
      that AI drafts as a whole are not set up; the patch-025 answer keeps its own words.
   (The Inbox home card's live count is pinned in tests/w2_41_home_cards.test.js section 14.)
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const AP_SRC = read('shared/fl-approvals.js');
const LAYERS = JSON.parse(read('config/layers.json'));
const LAYER_IDS = new Set(LAYERS.layers.map((l) => l.id));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 20); i++) await tick(); }
function text(el) { return el.textContent.replace(/\s+/g, ' '); }

// Every wave 4 proposal tool as src/services/committers/*.py and agent/write_tools_*.py name them -> its tile.
const WAVE4_TOOLS = {
  // step 4.1
  propose_property_change: 'property-file', propose_lease_change: 'rent-roll', propose_ledger_entry: 'rent-roll',
  propose_late_fee: 'rent-roll', propose_payable: 'vendors-payables', propose_payable_status: 'vendors-payables',
  propose_reserve: 'reserves-capex', propose_insurance_policy: 'insurance', propose_work_order: 'maintenance',
  propose_work_order_update: 'maintenance', propose_compliance_item: 'compliance', propose_reno_project: 'build-renovate',
  propose_receipt_payable: 'maintenance', propose_deadline: 'calendar', propose_deadline_update: 'calendar',
  propose_punch_task: 'punch-list', propose_punch_task_update: 'punch-list', propose_recurring: 'recurring',
  propose_recurring_update: 'recurring', propose_goal: 'goals-growth', propose_goal_update: 'goals-growth',
  propose_area_toggle: 'system', propose_legal_matter: 'legal', propose_legal_matter_update: 'legal',
  propose_applicant_status: 'tenant-screening', propose_entity_update: 'entities',
  propose_admin_record_update: 'document-navigator', propose_admin_record_delete: 'document-navigator',
  propose_document_update: 'document-navigator', propose_plan_section: 'business-plan', propose_layer_request: 'add-layer',
  propose_listing: 'website-it', propose_listing_update: 'website-it',
  // step 4.2
  propose_deal_create: 'deal-finder', propose_deal_stage: 'deal-finder', propose_deal_decision: 'deal-finder',
  propose_deal_promote: 'deal-finder', propose_transaction_category: 'financials', propose_portfolio_fact: 'portfolio-facts',
  propose_tax_record: 'taxes', propose_intake_payable: 'vendors-payables', propose_intake_insurance: 'insurance',
  propose_intake_compliance: 'compliance', propose_lp_update: 'investor-reporting', propose_inbox_route: 'inbox',
  propose_filed_document: 'document-navigator', // an employee's own document (2026-12-31)
  propose_check: 'payroll', // wave 5: W5-14's Payroll & Checks screen (W5-INT)
  // final step: Margo's 1031 record (W4-10)
  propose_exchange_1031: 'calendar', propose_exchange_1031_update: 'calendar',
};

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
      if (m === 'POST') return Promise.resolve(opts.post ? opts.post(p, b) : { ok: true, status: 200, data: {} });
      return Promise.resolve({ ok: false, status: 0, data: null });
    },
  };
  vm.createContext(win);
  vm.runInContext(AP_SRC, win, { filename: 'fl-approvals.js' });
  return { win, doc, calls, posts, AP: win.flApprovals, host: doc.getElementById('host') };
}
function row(tool, args, card, over) {
  return Object.assign({ id: 'r-' + tool, tool, status: 'pending', employee_key: 'margo', args,
    card, confidence: { overall: 0.8 }, created_at: '2026-12-01T10:00:00Z' }, over || {});
}

(async () => {
  section('1. every wave 4 tool maps to a real tile, propose_exchange_1031 to the Calendar');
  {
    const { AP } = makeWin();
    Object.keys(WAVE4_TOOLS).forEach((tool) => {
      const want = WAVE4_TOOLS[tool];
      eq(AP.normalize([row(tool, {}, null)], [], [])[0].tile, want, tool + ' -> ' + want);
      if (want) ok(LAYER_IDS.has(want), want + ' is a layer id in config/layers.json');
    });
    // the whole TOOL_TILE map, read from the source: every value is a layer and has its own Open-button name
    const m = /var TOOL_TILE = \{([\s\S]*?)\};/.exec(AP_SRC);
    ok(!!m, 'TOOL_TILE found in the source');
    const pairs = m ? Array.from(m[1].matchAll(/(propose_[a-z0-9_]+):\s*'([a-z0-9-]+)'/g)).map((x) => [x[1], x[2]]) : [];
    ok(pairs.length >= 47, 'derive-zero: ' + pairs.length + ' TOOL_TILE entries read');
    const nm = /var TILE_NAME = \{([\s\S]*?)\};/.exec(AP_SRC);
    const named = new Set(nm ? Array.from(nm[1].matchAll(/'?([a-z0-9-]+)'?:\s*'/g)).map((x) => x[1]) : []);
    pairs.forEach(([tool, tile]) => {
      ok(LAYER_IDS.has(tile), tool + ': ' + tile + ' is a layer id');
      ok(named.has(tile), tool + ': ' + tile + ' has a TILE_NAME');
    });
    Object.keys(WAVE4_TOOLS).filter((t) => WAVE4_TOOLS[t]).forEach((t) => ok(pairs.some((p) => p[0] === t), t + ' is listed in TOOL_TILE'));
    // the card a person sees for a 1031 draft that needs their call: the committer's title as text and an Open Calendar
    // button (the inbox draws Open buttons on needs_input cards)
    const w = makeWin({ rows: [row('propose_exchange_1031', { relinquished_label: 'Example sale', sale_close_date: '2026-11-02' },
      { title: 'New 1031 exchange: Example sale <b>x</b>', fields: [['Sold', 'Example sale'], ['What happens', 'A record and two calendar dates; no money moves.']] },
      { status: 'needs_input' })] });
    w.AP.mount(w.host, {}); await settle();
    ok(/New 1031 exchange: Example sale <b>x<\/b>/.test(text(w.host)) && !w.host.querySelector('b'), 'the title is drawn as text, escaped');
    const open = w.host.querySelector('[data-apopen]');
    eq(open && open.getAttribute('data-apopen'), 'calendar', 'its Open button opens the Calendar');
    eq(open && open.textContent.trim(), 'Open Calendar', 'named with the real tile name');
  }

  section('2. a card title prefers the committer\'s card title');
  {
    const { AP } = makeWin();
    const title = (r) => AP.normalize([r], [], [])[0].title;
    eq(title(row('propose_document_link', { target_type: 'property' }, { title: 'Link a document to a property', fields: [] })),
      'Link a document to a property', 'a document link: its card names what it links to');
    eq(title(row('propose_document_link', {}, null)), 'Link a document', 'no card: the generic words');
    eq(title(row('propose_document_link', {}, { title: '  ' })), 'Link a document', 'a blank card title: the generic words');
    eq(title(row('propose_exchange_1031', {}, { title: 'New 1031 exchange: Example sale' })), 'New 1031 exchange: Example sale', 'a wave 4 card title');
    eq(title(row('propose_exchange_1031', {}, null)), 'Proposed change: Exchange 1031', 'no card: the tool in words');
    eq(title(row('propose_admin_record', { kind: 'loan' }, { title: 'New loan record' })), 'File a Loans & Lenders record',
      'an admin record keeps the inbox\'s kind words (its card names the stored slug)');
    eq(title(row('propose_work_order', {}, { title: 'New work order' }, { summary: 'Fix the gate' })), 'Fix the gate', 'a served summary still comes first');
  }

  section('3. a wave 4 patch not applied: this part, not AI drafts as a whole');
  {
    const { AP } = makeWin();
    const W = (status, detail) => AP.errorWords({ ok: false, status, data: detail === undefined ? null : { detail } }, 'approve');
    const PART = 'This part needs a database update that has not been applied yet. Nothing was saved.';
    // the 503 sentences the wave 4 committers answer before their patch (investor 069, inbox 074, tax records, build)
    eq(W(503, 'Investor reporting is not set up on this account yet (a database update is pending).'), PART, 'investor update before 069');
    eq(W(503, 'This feature needs a database update that has not been applied yet.'), PART, 'inbox filing before 074');
    eq(W(503, 'Tax filing records need a database update that has not been applied yet'), PART, 'a tax record before its patch');
    eq(W(503, 'this needs a database update that has not been applied yet'), PART, 'a build record before its patch');
    eq(W(503, 'AI employees are not set up yet — a database update (schema patch 025) has not been applied'),
      'AI drafts are not set up yet, a database update has not been applied. Nothing was saved.', 'patch 025 keeps its own words');
    eq(W(503, 'deal proposals are not available: server key unset'), 'That part is not turned on yet. Nothing was saved.', 'a switch, not a patch');
    ok(!/approved/i.test(W(503, 'This feature needs a database update that has not been applied yet.')), 'never reads as approved');
    // drawn: the approve answer's words land on the card and the draft stays
    const w = makeWin({ rows: [row('propose_lp_update', { period: '2026-Q3', entity_code: 'RIVERGATE_HOLD' }, { title: 'Quarterly investor update, 2026-Q3', fields: [] })],
      post: () => ({ ok: false, status: 503, data: { detail: 'Investor reporting is not set up on this account yet (a database update is pending).' } }) });
    w.AP.mount(w.host, {}); await settle();
    const approve = w.host.querySelector('[data-apact="approve"]');
    ok(!!approve, 'the investor update offers Approve');
    if (approve) approve.click();
    await settle(40);
    ok(text(w.host).indexOf(PART) >= 0, 'the card says this part needs a database update (got: ' + text(w.host).slice(0, 300) + ')');
    ok(w.posts.every((p) => p.origin === 'https://board.test'), 'messages go to the board\'s own origin only');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: harness error: ' + (e && e.stack || e)); process.exit(1); });
