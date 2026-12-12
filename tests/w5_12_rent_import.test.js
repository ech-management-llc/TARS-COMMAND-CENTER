'use strict';
/* W5-12 — the rent-export import screen, run (not grepped). Plain node, no dependencies, no network.
   Run:  node tests/w5_12_rent_import.test.js   (exit code 1 on failure)

     1. shared/fl-rent-import.js on its own — the words for each preview row, the differences, the summary
        and result sentences, and the words for every refusal (409 stale / busy, 413, 422, 422 halted,
        403, 429, 503 both ways, no answer). None of them claims the import happened.
     2. layers/rent-roll/artifact/import.html, drawn into tests/mini_dom.js with a fake flApi and a fake
        FileReader: the file is read in the browser and sent as JSON to /api/rent-import/preview (never
        multipart), the preview table and summary, the commit happy path with the same body plus the
        plan_fingerprint, stale-fingerprint words (and the import button stays off), halted words (the
        button never turns on), the 403 words, the view-only row words, and a '<script>' renter name
        that is escaped, never run.
     3. the link from the Rent Roll page, and the RentRedi word only on the import page.
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');
const H = require('./_html_scan');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOGIC_SRC = read('shared/fl-rent-import.js');
const PAGE = read('layers/rent-roll/artifact/import.html');
const ROLL_PAGE = read('layers/rent-roll/artifact/index.html');
const R = require('../shared/fl-rent-import.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async (n) => { for (let i = 0; i < (n || 40); i++) await new Promise((r) => setImmediate(r)); };
const all = (root, sel) => Array.from(root.querySelectorAll(sel));

const P1 = '10000000-0000-0000-0000-000000000001';
const FP = 'a'.repeat(64);
const CSV = 'Property,Unit,Tenant,Rent,Lease Start\n12 Rivergate Way,G,Max Reed,800,2026-03-01\n';

(async () => {
  section('1. shared/fl-rent-import.js');
  {
    eq(R.esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;', 'the escaper covers all five characters');
    eq(R.money(1200), '$1,200', 'whole dollars');
    eq(R.money('950.50'), '$950.50', 'cents from the API string');
    eq(R.actionWords({ action: 'create_unit', steps: ['create_unit'] }), 'new door', 'a new door');
    eq(R.actionWords({ action: 'create_unit', steps: ['create_unit', 'create_lease'], tenant: 'Max Reed' }), 'new door, and a new lease for Max Reed', 'a new door with a lease');
    eq(R.actionWords({ action: 'create_lease', steps: ['create_lease'], tenant: 'Lee Fern' }), 'new lease for Lee Fern', 'a new lease names the renter');
    eq(R.actionWords({ action: 'create_lease', steps: ['create_lease', 'post_payment'], tenant: 'Lee Fern', amount: '800.00', paid_on: '2026-12-10' }), 'new lease for Lee Fern, and a payment to record ($800 on 2026-12-10)', 'a new lease plus a payment');
    eq(R.actionWords({ action: 'match', steps: [] }), 'already in your records', 'match');
    eq(R.actionWords({ action: 'already_imported', steps: [] }), 'already in your records', 'already imported');
    eq(R.actionWords({ action: 'vacant_ok', steps: [] }), 'already in your records', 'empty door that is empty here too');
    eq(R.actionWords({ action: 'match', steps: ['post_payment'], amount: '1200.00', paid_on: '2026-12-10' }), 'already in your records, and a payment to record ($1,200 on 2026-12-10)', 'match plus the paid column');
    eq(R.actionWords({ action: 'skip_not_your_property' }), 'not one of your properties: left alone', 'not yours');
    eq(R.actionWords({ action: 'conflict' }), 'a different renter is on this lease: check it by hand', 'conflict');
    eq(R.actionWords({ action: 'skip_no_start', steps: [] }), 'the export has no start date', 'no start');
    eq(R.actionWords({ action: 'post_payment', steps: ['post_payment'], amount: '1200.00', paid_on: '2026-12-01' }), 'a payment to record ($1,200 on 2026-12-01)', 'a payment');
    eq(R.actionWords({ action: 'skip_not_settled' }), 'the payment has not settled yet: left out', 'not settled');
    eq(R.actionWords({ action: 'error', reason: "rent 'abc' is not a dollar amount" }), "this row has a problem: rent 'abc' is not a dollar amount", 'a row error carries its reason');
    eq(R.actionWords({ action: 'error', reason: 'view-only access to this property' }), 'you can only view this property, so the import cannot change it', 'the view-only row words');
    eq(R.differenceWords({ field: 'rent_amount', fl: 1200, export: 1250 }), 'rent is $1,200 in your records and $1,250 in the export', 'a rent difference');
    eq(R.differenceWords({ field: 'ends_on', fl: null, export: '2027-01-31' }), 'lease end is not set in your records and 2027-01-31 in the export', 'an end-date difference');

    const p = { rows_total: 6, rows_error: 1, halted: false, summary: { units_to_create: 2, leases_to_create: 1, occupants_to_create: 1, payments_to_post: 1, matched: 1, already_imported: 0, skipped_not_your_property: 1, conflicts: 1, with_differences: 1 } };
    eq(R.summaryText(p), 'This file has 6 rows. Importing it would add 2 new doors, 1 new lease (with 1 new renter), 1 payment to record. 1 row is already in your records. 1 row is not one of your properties and will be left alone. 1 row needs a check by hand. 1 row differs from your records; the import does not change them. 1 row has a problem.', 'the summary sentence');
    eq(R.summaryText({ rows_total: 2, rows_error: 0, halted: false, summary: { matched: 2 } }), 'This file has 2 rows. Importing it would add nothing new. 2 rows are already in your records.', 'a second import adds nothing');
    ok(/cannot be imported/.test(R.summaryText({ rows_total: 9, rows_error: 1, halted: true, summary: {} })), 'a halted plan says it cannot be imported');
    // C-3: a one-row file whose row is matched and whose paid column is already recorded is ONE row
    eq(R.summaryText({ rows_total: 1, rows_error: 0, halted: false, summary: { matched: 1, already_imported: 0, paid_column_already_imported: 1 } }), 'This file has 1 row. Importing it would add nothing new. 1 row is already in your records. 1 payment from the rent paid column is already recorded for this month.', 'a matched row with its payment already recorded is counted once');
    eq(R.resultText({ done: 2, skipped: 2, failed: 0 }), 'Imported. 2 rows done, 2 left as they were. This wrote to your records only: no money moved and nothing was sent.', 'the result sentence');
    ok(/1 row could not be saved/.test(R.resultText({ done: 1, skipped: 0, failed: 1 })), 'a failed row is named, not hidden');

    const e = (status, detail) => ({ ok: false, status, data: detail === undefined ? null : { detail } });
    eq(R.errorWords(e(409, 'your rent data changed since the preview, preview the file again'), 'commit'), 'Your rent records changed since the preview. Preview the file again before importing. Nothing was imported.', 'stale fingerprint words');
    eq(R.errorWords(e(409, 'another rent import is running for this account'), 'commit'), 'Another import is running for this account. Wait a minute and try again. Nothing was imported.', 'busy words');
    eq(R.errorWords(e(413, 'the file has more than 2,000 rows: split it and import each part'), 'preview'), 'This file is too large: the file has more than 2,000 rows: split it and import each part.', '413 words');
    eq(R.errorWords(e(422, "the file has no 'rent' column for a roster import"), 'preview'), "This file could not be read: the file has no 'rent' column for a roster import.", '422 words carry the column');
    eq(R.errorWords(e(422, [{ msg: 'Input should be a valid UUID' }]), 'preview'), 'This file could not be read: Input should be a valid UUID.', 'a validation list reads its first message');
    eq(R.errorWords(e(422, 'more than 10% of the rows in this file have problems, so nothing was imported: fix those rows and preview the file again'), 'commit'), R.haltWords() + ' Nothing was imported.', 'halted words');
    eq(R.errorWords(e(403, "sensitive financials require the 'financials_sensitive' clearance"), 'preview'), 'Your role cannot import rent: it needs permission to see rent figures. Ask the owner of this account.', 'the 403 words');
    eq(R.errorWords(e(403, 'renters belong to an account; a tenant-less principal cannot import renters'), 'commit'), 'Renters belong to an account, and this sign-in has none, so it cannot import renters. Nothing was imported.', 'the tenant-less 403 words');
    eq(R.errorWords(e(503, 'rent ledger is not enabled yet (migration 034 pending)'), 'preview'), 'Recording payments is not switched on yet: the rent ledger needs a database update that has not been applied.', '503 ledger words');
    eq(R.errorWords(e(503, 'the rent roll is not enabled yet'), 'preview'), 'The rent roll needs a database update that has not been applied yet.', '503 tables words');
    eq(R.errorWords(e(429, 'too many'), 'preview'), 'Too many tries in a minute. Wait a minute and try again.', '429 words');
    // S-1: a lost or failed commit may have saved rows: its outcome is unknown, never "nothing"
    const UNKNOWN = ' We could not confirm whether the import finished. Preview the file again to see what is already in your records.';
    eq(R.errorWords(e(0), 'commit'), 'Could not reach Foundation Layer. Check your connection and try again.' + UNKNOWN, 'no answer on commit: outcome unknown');
    eq(R.errorWords(e(0), 'preview'), 'Could not reach Foundation Layer. Check your connection and try again.', 'no answer on preview');
    eq(R.errorWords(e(500, 'x'), 'commit'), 'Something went wrong (error 500).' + UNKNOWN, 'anything else on commit: outcome unknown');
    eq(R.errorWords(e(502, 'x'), 'commit'), 'Something went wrong (error 502).' + UNKNOWN, 'a gateway error on commit: outcome unknown');
    eq(R.errorWords(e(503, 'the rent roll is not enabled yet'), 'commit'), 'The rent roll needs a database update that has not been applied yet.' + UNKNOWN, '503 on commit: outcome unknown');
    eq(R.errorWords(e(429, 'too many rent imports are running right now — try again in a minute'), 'commit'), 'Too many imports are running right now. Wait a minute and try again. Nothing was imported.', 'the process-cap 429 words');
    [0, 500, 502, 503].forEach((s) => ok(!/Nothing was imported/.test(R.errorWords(e(s, 'x'), 'commit')), 'an unknown commit outcome never says nothing was imported (' + s + ')'));
    [401, 403, 409, 413, 422, 429].forEach((s) => ok(/Nothing was imported\.$/.test(R.errorWords(e(s, 'x'), 'commit')), 'a refusal before any write says nothing was imported (' + s + ')'));
    eq([0, 401, 403, 409, 413, 422, 429, 500, 503].map((s) => R.commitUnknown({ status: s })), [true, false, false, false, false, false, false, true, true], 'which commit failures leave the outcome unknown');
    // C-5: a commit where every row failed does not say "Imported."
    eq(R.resultText({ done: 0, skipped: 0, failed: 2 }), 'Nothing could be saved: 2 rows could not be saved. Preview the file again to see what is left. No money moved and nothing was sent.', 'every row failed');
    ok(!/^Imported/.test(R.resultText({ done: 0, skipped: 1, failed: 1 })), 'no row done and one failed is not "Imported."');
    [0, 401, 403, 409, 413, 422, 429, 500, 503].forEach((s) => ok(!/^Imported/.test(R.errorWords(e(s, 'x'), 'commit')), 'a refused commit never claims success (' + s + ')'));
  }

  section('2. the import page');
  function bodyHtml() {
    const body = PAGE.slice(PAGE.indexOf('<body>') + 6, PAGE.lastIndexOf('</body>'));
    const stripped = H.stripScripts(body);
    // the page body has script elements; a strip that left one would let mini_dom build it, so stop here
    if (stripped.toLowerCase().indexOf('<script') >= 0) throw new Error('bodyHtml: a script element survived stripScripts');
    return stripped;
  }
  function inlineScript() {
    for (const body of H.inlineScriptBodies(PAGE)) { if (body.indexOf('function renderPlan') >= 0) return body; }
    throw new Error('page script not found');
  }
  function previewData(over) {
    return Object.assign({
      profile: 'roster', as_of: '2026-12-10', file_sha256: 'f'.repeat(64), rows_total: 3, rows_ok: 3, rows_error: 0, halted: false,
      summary: { units_to_create: 1, leases_to_create: 1, occupants_to_create: 1, payments_to_post: 0, matched: 1, already_imported: 0, skipped_not_your_property: 1, conflicts: 0, with_differences: 1 },
      rows: [
        { line: 2, action: 'create_unit', steps: ['create_unit', 'create_lease'], property_id: P1, unit_id: null, lease_id: null, reason: null, differences: [], property_name: '12 Rivergate Way', unit_label: 'G', tenant: '<script>alert(1)</script>', amount: null, paid_on: null },
        { line: 3, action: 'match', steps: [], property_id: P1, unit_id: null, lease_id: null, reason: null, differences: [{ field: 'rent_amount', fl: 1200, export: 1250 }], property_name: '12 Rivergate Way', unit_label: 'A', tenant: 'Sam Rivers', amount: null, paid_on: null },
        { line: 4, action: 'skip_not_your_property', steps: [], property_id: null, unit_id: null, lease_id: null, reason: 'not one of your properties: left alone', differences: [], property_name: '99 Rivergate Way', unit_label: '1', tenant: 'Pat Moss', amount: null, paid_on: null },
      ],
      plan_fingerprint: FP,
    }, over || {});
  }
  function commitData() {
    return { committed_at: '2026-12-10T12:00:00Z', file_sha256: 'f'.repeat(64), summary: previewData().summary, done: 1, skipped: 2, failed: 0,
      rows: [{ line: 2, action: 'create_unit', outcome: 'done', ids: {}, reason: null }, { line: 3, action: 'match', outcome: 'skipped', ids: {}, reason: 'already in your records' }, { line: 4, action: 'skip_not_your_property', outcome: 'skipped', ids: {}, reason: 'not one of your properties: left alone' }] };
  }

  async function makePage(opts) {
    opts = opts || {};
    const doc = createDocument(bodyHtml());
    const target = new EventTarget();
    const calls = [];
    const answers = opts.answers || {};
    const win = {
      document: doc, console, URL, Promise, Event, CustomEvent, Date, Math, JSON, Number, String, Array, Object, isNaN, isFinite,
      setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 20)), clearTimeout,
      addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
      encodeURIComponent, decodeURIComponent,
    };
    win.window = win; win.self = win;
    win.location = { origin: 'https://board.example.test' };
    win.scriptRan = false;
    doc._window = target;
    win.FileReader = function () {
      const self = this;
      this.readAsText = (file) => setTimeout(() => { self.result = file._text; self.onload && self.onload(); }, 0);
    };
    win.flApi = {
      authed: () => opts.authed !== false, authExpired: () => false,
      callX(m, p, b) {
        calls.push([m, p, b === undefined ? null : JSON.parse(JSON.stringify(b))]);
        const a = answers[p];
        const r = typeof a === 'function' ? a(b) : a;
        return Promise.resolve(r || { ok: false, status: 500, data: null });
      },
      call() { throw new Error('the page must use callX'); },
    };
    const ctx = vm.createContext(win);
    vm.runInContext(LOGIC_SRC, ctx, { filename: 'fl-rent-import.js' });
    vm.runInContext(inlineScript(), ctx, { filename: 'import.inline.js' });
    await settle();
    return { doc, win, calls, $: (id) => doc.getElementById(id) };
  }
  const click = async (el) => { if (!el) throw new Error('no element to click'); el.click(); await settle(); };
  async function chooseFile(pg, text) {
    const input = pg.$('ri-file');
    input.files = [{ name: 'export.csv', _text: text }];
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 5));
    await settle();
  }

  section('2a. signed out');
  {
    const pg = await makePage({ authed: false });
    ok(/SIGN IN REQUIRED/.test(pg.$('ri-auth').textContent), 'signed out: the sign-in card');
    eq(pg.$('ri-live').style.display, 'none', 'the import form is hidden');
    eq(pg.calls.length, 0, 'no call is made');
  }

  section('2b. preview');
  {
    const pg = await makePage({ answers: { '/api/rent-import/preview': { ok: true, status: 200, data: previewData() } } });
    ok(pg.$('ri-commit').disabled, 'the import button starts off');
    await click(pg.$('ri-preview'));
    ok(/Choose a \.csv file first/.test(pg.$('ri-msg').textContent), 'preview without a file asks for one');
    eq(pg.calls.length, 0, 'no call without a file');
    await chooseFile(pg, CSV);
    ok(/File ready/.test(pg.$('ri-msg').textContent), 'the file was read in the browser');
    pg.$('ri-start').value = '2026-11-01';
    await click(pg.$('ri-preview'));
    eq(pg.calls.length, 1, 'one call');
    const [m, p, b] = pg.calls[0];
    eq([m, p], ['POST', '/api/rent-import/preview'], 'POST /api/rent-import/preview through flApi.callX');
    eq(Object.keys(b).sort(), ['as_of', 'csv', 'default_start', 'post_paid_column'], 'a JSON body, not a form');
    eq(b.csv, CSV, 'the whole file text is sent');
    eq(b.default_start, '2026-11-01', 'the default start date is sent');
    eq(b.post_paid_column, false, 'the paid column is off by default');
    ok(/^\d{4}-\d{2}-\d{2}$/.test(b.as_of), 'as_of is the owner\'s own day');
    eq(pg.$('ri-plan').style.display, 'block', 'the plan card shows');
    ok(/This file has 3 rows/.test(pg.$('ri-summary').textContent), 'the summary sentence');
    const rows = all(pg.doc, '#ri-table tr[data-line]');
    eq(rows.length, 3, 'one table row per preview row');
    const cells = (r) => all(r, 'td').map((t) => t.textContent);
    eq(cells(rows[0]), ['2', '12 Rivergate Way', 'G', '<script>alert(1)</script>', 'new door, and a new lease for <script>alert(1)</script>'], 'a script-shaped renter name is shown as text');
    eq(all(pg.doc, '#ri-table script').length, 0, 'and never becomes an element');
    ok(pg.$('ri-table').innerHTML.indexOf('&lt;script&gt;') >= 0, 'it was escaped on the way in');
    eq(pg.win.scriptRan, false, 'nothing ran');
    eq(cells(rows[1])[4], 'already in your recordsrent is $1,200 in your records and $1,250 in the export', 'a match with its difference');
    eq(cells(rows[2])[4], 'not one of your properties: left alone', 'not yours: left alone');
    ok(!pg.$('ri-commit').disabled, 'the import button turns on after a good preview');

    section('2c. commit happy path');
    pg.win.flApi.callX = function (m2, p2, b2) {
      pg.calls.push([m2, p2, JSON.parse(JSON.stringify(b2))]);
      return Promise.resolve({ ok: true, status: 200, data: commitData() });
    };
    await click(pg.$('ri-commit'));
    const [cm, cp, cb] = pg.calls[1];
    eq([cm, cp], ['POST', '/api/rent-import/commit'], 'POST /api/rent-import/commit');
    eq(cb, Object.assign({}, b, { plan_fingerprint: FP }), 'the same body plus the preview\'s fingerprint');
    eq(pg.$('ri-done').style.display, 'block', 'the result card shows');
    eq(pg.$('ri-result').textContent, 'Imported. 1 row done, 2 left as they were. This wrote to your records only: no money moved and nothing was sent.', 'the result sentence');
    eq(all(pg.doc, '#ri-result-table tr[data-line]').map((r) => all(r, 'td').map((t) => t.textContent)), [
      ['2', 'Done', ''], ['3', 'Left as it was', 'already in your records'], ['4', 'Left as it was', 'not one of your properties: left alone']], 'the result rows');
    ok(pg.$('ri-commit').disabled, 'the import button stays off after an import');
  }

  section('2d. stale fingerprint');
  {
    const pg = await makePage({ answers: {
      '/api/rent-import/preview': { ok: true, status: 200, data: previewData() },
      '/api/rent-import/commit': { ok: false, status: 409, data: { detail: 'your rent data changed since the preview, preview the file again' } },
    } });
    await chooseFile(pg, CSV);
    await click(pg.$('ri-preview'));
    await click(pg.$('ri-commit'));
    eq(pg.$('ri-commitmsg').textContent, 'Your rent records changed since the preview. Preview the file again before importing. Nothing was imported.', 'the stale words');
    ok(pg.$('ri-commitmsg').className.indexOf('err') >= 0, 'shown as an error');
    eq(pg.$('ri-done').style.display, 'none', 'no result card: nothing is claimed');
    ok(pg.$('ri-commit').disabled, 'the import button stays off until a new preview');
    await click(pg.$('ri-commit'));
    eq(pg.calls.length, 2, 'a second press sends nothing');
  }

  section('2d2. a commit whose answer is lost');
  {
    const pg = await makePage({ answers: { '/api/rent-import/preview': { ok: true, status: 200, data: previewData() } } });
    await chooseFile(pg, CSV);
    await click(pg.$('ri-preview'));
    pg.win.flApi.callX = function (m2, p2, b2) { pg.calls.push([m2, p2, b2]); return Promise.reject(new Error('network down')); };
    await click(pg.$('ri-commit'));
    eq(pg.$('ri-commitmsg').textContent, 'Could not reach Foundation Layer. Check your connection and try again. We could not confirm whether the import finished. Preview the file again to see what is already in your records.', 'a lost commit says the outcome is unknown');
    ok(!/Nothing was imported/.test(pg.$('ri-commitmsg').textContent), 'never "nothing was imported" after a lost commit');
    eq(pg.$('ri-done').style.display, 'none', 'no result card: nothing is claimed');
    ok(pg.$('ri-commit').disabled, 'the import button stays off: preview again first');
    await click(pg.$('ri-commit'));
    eq(pg.calls.length, 2, 'a second press sends nothing');
    const pg2 = await makePage({ answers: {
      '/api/rent-import/preview': { ok: true, status: 200, data: previewData() },
      '/api/rent-import/commit': { ok: false, status: 502, data: null } } });
    await chooseFile(pg2, CSV);
    await click(pg2.$('ri-preview'));
    await click(pg2.$('ri-commit'));
    ok(/We could not confirm whether the import finished/.test(pg2.$('ri-commitmsg').textContent), 'a gateway error on commit: outcome unknown');
    ok(pg2.$('ri-commit').disabled, 'and the import button stays off');
  }

  section('2e. halted');
  {
    const halted = previewData({ rows_total: 9, rows_ok: 7, rows_error: 2, halted: true });
    halted.rows = [{ line: 5, action: 'error', steps: [], reason: "rent 'abc' is not a dollar amount", differences: [], property_name: null, unit_label: null, tenant: null }];
    const pg = await makePage({ answers: { '/api/rent-import/preview': { ok: true, status: 200, data: halted } } });
    await chooseFile(pg, CSV);
    await click(pg.$('ri-preview'));
    ok(/More than 1 row in 10 has a problem, so this file cannot be imported/.test(pg.$('ri-summary').textContent), 'the halted words');
    ok(pg.$('ri-commit').disabled, 'the import button never turns on for a halted plan');
    await click(pg.$('ri-commit'));
    eq(pg.calls.length, 1, 'no commit is sent');
    eq(all(pg.doc, '#ri-table tr.ri-error').length, 1, 'the bad row is marked');
    ok(/this row has a problem: rent 'abc' is not a dollar amount/.test(pg.$('ri-table').textContent), 'the row says why');
  }

  section('2f. 403 and the view-only row');
  {
    const pg = await makePage({ answers: { '/api/rent-import/preview': { ok: false, status: 403, data: { detail: "sensitive financials require the 'financials_sensitive' clearance" } } } });
    await chooseFile(pg, CSV);
    await click(pg.$('ri-preview'));
    eq(pg.$('ri-msg').textContent, 'Your role cannot import rent: it needs permission to see rent figures. Ask the owner of this account.', 'the 403 words');
    eq(pg.$('ri-plan').style.display, 'none', 'no plan is shown');
    ok(pg.$('ri-commit').disabled, 'nothing to import');

    const view = previewData({ rows_total: 1, rows_error: 1, halted: true });
    view.rows = [{ line: 2, action: 'error', steps: [], reason: 'view-only access to this property', differences: [], property_name: '14 Rivergate Road', unit_label: '1', tenant: null }];
    const pg2 = await makePage({ answers: { '/api/rent-import/preview': { ok: true, status: 200, data: view } } });
    await chooseFile(pg2, CSV);
    await click(pg2.$('ri-preview'));
    ok(/you can only view this property, so the import cannot change it/.test(pg2.$('ri-table').textContent), 'the view-only words on the row');
  }

  section('2g. other refusals on the page');
  {
    const pg = await makePage({ answers: { '/api/rent-import/preview': { ok: false, status: 503, data: { detail: 'rent ledger is not enabled yet (migration 034 pending)' } } } });
    await chooseFile(pg, CSV);
    await click(pg.$('ri-preview'));
    ok(/rent ledger needs a database update/.test(pg.$('ri-msg').textContent), '503 words on the page');
    const pg2 = await makePage({ answers: { '/api/rent-import/preview': { ok: false, status: 413, data: { detail: 'the file has more than 2,000 rows: split it and import each part' } } } });
    await chooseFile(pg2, CSV);
    await click(pg2.$('ri-preview'));
    ok(/^This file is too large/.test(pg2.$('ri-msg').textContent), '413 words on the page');
    const pg3 = await makePage({});
    await chooseFile(pg3, 'x'.repeat(1000001));
    await click(pg3.$('ri-preview'));
    ok(/too large/.test(pg3.$('ri-msg').textContent), 'an over-size file is refused before any call');
    eq(pg3.calls.length, 0, 'no call for an over-size file');
  }

  section('2h. a changed option forgets the preview');
  {
    const pg = await makePage({ answers: { '/api/rent-import/preview': { ok: true, status: 200, data: previewData() } } });
    await chooseFile(pg, CSV);
    await click(pg.$('ri-preview'));
    ok(!pg.$('ri-commit').disabled, 'ready to import');
    pg.$('ri-paid').checked = true;
    pg.$('ri-paid').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    ok(pg.$('ri-commit').disabled, 'changing an option needs a new preview');
  }

  section('3. pages');
  {
    ok(!/onclick=/.test(PAGE), 'no inline event handlers on the import page');
    ok(PAGE.indexOf("'\"':'&quot;',\"'\":'&#39;'") > 0, 'the page escaper covers all five characters');
    ok(!/multipart|FormData/.test(PAGE), 'the page never sends multipart');
    ok(/readAsText/.test(PAGE), 'the file is read in the browser');
    ok(/RentRedi/.test(PAGE), 'the import page may name RentRedi');
    ok(!/RentRedi/.test(ROLL_PAGE), 'the Rent Roll page still has no RentRedi word');
    const link = /<a class="xref" id="rr-import-link" href="import.html">Import a rent export \(CSV\)<\/a>/;
    ok(link.test(ROLL_PAGE), 'the Rent Roll page links to the import page');
    eq((ROLL_PAGE.match(/import\.html/g) || []).length, 1, 'exactly one link');
    ok(/fl-rent-import\.js\?v=/.test(PAGE), 'the helper is included with a version stamp');
    const NAMED = /\b[A-Z][A-Za-z]+ (?:LLC|Inc|Bank|Credit Union)\b/;
    ok(!NAMED.test(PAGE), 'no company or bank name in the page');
  }

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH: ' + (e && e.stack || e)); process.exit(1); });
