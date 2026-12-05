'use strict';
/* W2-24 — the Compliance tile, live on /api/compliance. Plain node, no dependencies.
   Run:  node tests/w2_24_compliance.test.js   (exit code 1 on failure)

   What it proves:
     1. the logic (shared/fl-api-compliance.js): the five-character escaper, the due-state
        of an item (inside its own reminder window, default 30 days), the KPI counts, the order rows
        are listed in, the renewal words, the form -> payload step (stored details kept, cleared
        fields sent as null on an edit) and the plain error words for every status;
     2. the API client goes through flApi.callX with the right method and path, and answers status 0
        when the shared API helper is absent;
     3. the page itself, run over tests/mini_dom.js with a fake API: signed out shows the sign-in card
        and calls nothing; a loaded list shows the right KPIs and escapes every value; the empty list
        says so; add, edit, status change, delete send the exact requests; marking a repeating item
        done shows the next item; a refused change shows the reason and reverts; a failed load shows
        an error card with a retry;
     4. the words: Jordan is the employee (no old name), the permit feed says "not connected" and
        pulls nothing, there are no sample rows. Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, EventTarget } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PAGE = 'layers/compliance/artifact/index.html';
const LOGIC = 'shared/fl-api-compliance.js';   // moved out of the tile folder at the wave 2a integration

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async (n) => { for (let i = 0; i < (n || 12); i++) await new Promise((r) => setImmediate(r)); };

function pad(n) { return (n < 10 ? '0' : '') + n; }
function dayStr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function inDays(n) { const d = new Date(); d.setDate(d.getDate() + n); return dayStr(d); }
function addMonths(s, m) {   // the server's rule, for the fake API
  const [y, mo, d] = s.split('-').map(Number);
  const t = mo - 1 + m, ny = y + Math.floor(t / 12), nm = t % 12 + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return ny + '-' + pad(nm) + '-' + pad(Math.min(d, last));
}

// ── 1. logic ─────────────────────────────────────────────────────────
function loadLogic(win) {
  win = win || {};
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(read(LOGIC), ctx, { filename: LOGIC });
  return win;
}
const W = loadLogic();
const CM = W.FLCompliance;

section('1. logic');
eq(CM.esc(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;', 'esc escapes all five characters');
eq(CM.esc(null), '', 'esc of null is empty');
const T = '2027-06-15';
eq(CM.classify({ status: 'satisfied', due_date: '2020-01-01' }, T), 'done', 'satisfied is done whatever the date');
eq(CM.classify({ status: 'expired', due_date: '2030-01-01' }, T), 'expired', 'expired is expired whatever the date');
eq(CM.classify({ status: 'open' }, T), 'no_date', 'open with no date');
eq(CM.classify({ status: 'open', due_date: '2027-06-14' }, T), 'overdue', 'yesterday is overdue');
eq(CM.classify({ status: 'open', due_date: '2027-06-15' }, T), 'due_soon', 'today is due soon');
eq(CM.classify({ status: 'open', due_date: '2027-07-15' }, T), 'due_soon', 'day 30 is inside the default window');
eq(CM.classify({ status: 'open', due_date: '2027-07-16' }, T), 'current', 'day 31 is outside the default window');
eq(CM.classify({ status: 'open', due_date: '2027-07-16', details: { remind_days_before: 45 } }, T), 'due_soon', 'an item\'s own reminder window counts');
eq(CM.classify({ status: 'open', due_date: '2027-06-16', details: { remind_days_before: 0 } }, T), 'current', 'remind 0 = due soon only on the day');
eq(CM.classify({ due_date: '2027-06-14' }, T), 'overdue', 'a missing status reads as open');
eq(CM.stateWords({ status: 'open', due_date: '2027-06-12' }, T), 'Overdue by 3 days', 'overdue words');
eq(CM.stateWords({ status: 'open', due_date: '2027-06-14' }, T), 'Overdue by 1 day', 'one day, singular');
eq(CM.stateWords({ status: 'open', due_date: T }, T), 'Due today', 'due today');
eq(CM.stateWords({ status: 'open', due_date: '2027-06-25' }, T), 'Due in 10 days', 'due in words');
eq(CM.stateWords({ status: 'open' }, T), 'No due date', 'no date words');
eq(CM.statusWord('satisfied'), 'Done', 'satisfied reads as Done');
eq(CM.kindWord('registration'), 'Registration', 'kind words');
eq(CM.kindWord(null), 'Not set', 'no kind');
const SET = [
  { id: 'a', status: 'open', due_date: '2027-06-01', item: 'A' },
  { id: 'b', status: 'open', due_date: '2027-06-20', item: 'B' },
  { id: 'c', status: 'open', due_date: '2028-01-01', item: 'C' },
  { id: 'd', status: 'expired', item: 'D' },
  { id: 'e', status: 'satisfied', due_date: '2027-01-01', item: 'E' },
  { id: 'f', status: 'open', item: 'F' },
  { id: 'g', status: 'open', due_date: '2027-12-01', item: 'G' },
];
eq(CM.kpis(SET, T), { total: 7, current: 2, due_soon: 1, overdue: 1, expired: 1, done: 1, no_date: 1 }, 'KPI counts');
eq(CM.kpis([], T), { total: 0, current: 0, due_soon: 0, overdue: 0, expired: 0, done: 0, no_date: 0 }, 'an empty list is all zeros');
eq(CM.sortItems(SET, T).map((x) => x.id), ['a', 'd', 'b', 'g', 'c', 'f', 'e'], 'attention first, then by date');
eq(CM.renewalWords({ details: { renews_every_months: 12 } }), 'Every year', 'yearly');
eq(CM.renewalWords({ details: { renews_every_months: 24 } }), 'Every 2 years', 'two years');
eq(CM.renewalWords({ details: { renews_every_months: 6 } }), 'Every 6 months', 'months');
eq(CM.renewalWords({ details: { renews_every_months: 1 } }), 'Every month', 'monthly');
eq(CM.renewalWords({ details: {} }), 'Does not repeat', 'no renewal');
eq(CM.renewalWords({}), 'Does not repeat', 'no details');

ok(/name/.test(CM.buildPayload({ item: '  ' }).error || ''), 'an item needs a name');
ok(/1 to 120/.test(CM.buildPayload({ item: 'x', renews_every_months: '0' }).error || ''), 'repeats 0 refused');
ok(/1 to 120/.test(CM.buildPayload({ item: 'x', renews_every_months: '121' }).error || ''), 'repeats 121 refused');
ok(/1 to 120/.test(CM.buildPayload({ item: 'x', renews_every_months: '1.5' }).error || ''), 'repeats 1.5 refused');
ok(/0 to 365/.test(CM.buildPayload({ item: 'x', remind_days_before: '400' }).error || ''), 'remind 400 refused');
ok(/not a date/.test(CM.buildPayload({ item: 'x', due_date: 'soon' }).error || ''), 'a bad date refused');
eq(CM.buildPayload({ item: ' Fire inspection ', kind: 'inspection', status: 'open', property_id: '', entity_code: 'RIVERGATE', due_date: '2027-09-01', renews_every_months: '12', remind_days_before: '', notes: '' }).payload,
  { item: 'Fire inspection', status: 'open', kind: 'inspection', entity_code: 'RIVERGATE', due_date: '2027-09-01', details: { renews_every_months: 12 } },
  'a new item: blanks left out, renewal in details');
eq(CM.buildPayload({ item: 'Permit' }).payload, { item: 'Permit', status: 'open' }, 'a bare new item has no details');
eq(CM.buildPayload({ item: 'Reg', status: 'satisfied', renews_every_months: '', remind_days_before: '10' },
  { renews_every_months: 12, next_item_id: 'n-1', ref: 'R' }, true).payload,
  { item: 'Reg', status: 'satisfied', kind: null, property_id: null, entity_code: null, due_date: null, notes: null,
    details: { next_item_id: 'n-1', ref: 'R', remind_days_before: 10 } },
  'an edit: cleared fields are null, stored details kept, cleared renewal removed');
eq(CM.buildPayload({ item: 'Reg' }, { renews_every_months: 6 }, true).payload.details, null,
  'an edit that clears the last detail sends details null');

// C-1: an edit that leaves the property and company pickers alone never moves the item
const BEFORE = { id: 'b1', item: 'Boiler cert', entity_code: 'RIVERGATE', property_id: 'p9', details: { renews_every_months: 12 } };
const same = CM.buildPayload({ item: 'Boiler cert', status: 'open', entity_code: 'RIVERGATE', property_id: 'p9', due_date: '2027-03-01', renews_every_months: '12', notes: 'new note' },
  BEFORE.details, true, BEFORE).payload;
ok(!('entity_code' in same) && !('property_id' in same), 'an edit with unchanged pickers sends neither entity_code nor property_id (got ' + JSON.stringify(same) + ')');
eq(same.notes, 'new note', 'the changed field is still sent');
const moved = CM.buildPayload({ item: 'Boiler cert', entity_code: 'BRAMBLE', property_id: '' }, null, true, BEFORE).payload;
eq([moved.entity_code, moved.property_id], ['BRAMBLE', null], 'a picker the user changed (or cleared on purpose) is sent');
const none = CM.buildPayload({ item: 'x', entity_code: '', property_id: '' }, null, true, { id: 'n', entity_code: null, property_id: null }).payload;
ok(!('entity_code' in none) && !('property_id' in none), 'an unlinked item edited with blank pickers sends neither key');

// the picker always offers the stored value, even when the list lacks it or failed to load
const PCFG = { value: (r) => r.code, label: (r) => r.name, blank: 'Not for one company', kept: 'Kept <co>', failed: 'Could not load' };
eq(CM.pickerOptions([{ code: 'A', name: 'A & Co' }], Object.assign({ current: 'A' }, PCFG)),
  '<option value="">Not for one company</option><option value="A" selected>A &amp; Co</option>', 'the stored value is selected');
eq(CM.pickerOptions([{ code: 'A', name: 'A' }], Object.assign({ current: 'Z"' }, PCFG)),
  '<option value="">Not for one company</option><option value="A">A</option><option value="Z&quot;" selected>Kept &lt;co&gt;</option>',
  'a stored value missing from the list is still an option, selected, escaped');
eq(CM.pickerOptions(null, Object.assign({ current: 'A' }, PCFG)), '<option value="A" selected>Kept &lt;co&gt;</option>',
  'a failed list offers only the stored value, never "none"');
eq(CM.pickerOptions(null, Object.assign({ current: null }, PCFG)), '<option value="" selected>Could not load</option>',
  'a failed list on a new item says it could not load');

eq(CM.errorWords({ status: 403, data: { detail: 'only the creator can edit it' } }, true, 'edit'),
  'You can see this item but cannot edit it. Ask the owner of this account for edit access. (only the creator can edit it)', '403 words');
ok(/no longer there/.test(CM.errorWords({ status: 404, data: null }, true)), '404 words');
eq(CM.errorWords({ status: 422, data: { detail: 'renews_every_months must be a whole number of months from 1 to 120' } }, true),
  'The server did not accept that: renews_every_months must be a whole number of months from 1 to 120', '422 string detail');
eq(CM.errorWords({ status: 422, data: { detail: [{ msg: 'Value error, kind must be one of x' }] } }, true),
  'The server did not accept that: kind must be one of x', '422 validation list');
ok(/session ended/.test(CM.errorWords({ status: 0 }, false)), 'status 0 signed out = session ended');
ok(/Could not reach/.test(CM.errorWords({ status: 0 }, true)), 'status 0 signed in = could not reach');
ok(/not ready/.test(CM.errorWords({ status: 503, data: {} }, true)), '503 words');
ok(/server had a problem/.test(CM.errorWords({ status: 500, data: {} }, true)), '500 words');

// ── 2. API client ────────────────────────────────────────────────────
section('2. API client');
(async () => {
  const calls = [];
  const w2 = loadLogic({ flApi: { callX: (m, p, b) => { calls.push([m, p, b]); return Promise.resolve({ ok: true, status: 200, data: [] }); } } });
  await w2.flCompliance.list();
  await w2.flCompliance.list({ property_id: 'p 1', status: 'open' });
  await w2.flCompliance.get('a/b');
  await w2.flCompliance.create({ item: 'x' });
  await w2.flCompliance.update('id1', { status: 'satisfied' });
  await w2.flCompliance.del('id1');
  eq(calls, [
    ['GET', '/api/compliance', undefined],
    ['GET', '/api/compliance?property_id=p%201&status=open', undefined],
    ['GET', '/api/compliance/a%2Fb', undefined],
    ['POST', '/api/compliance', { item: 'x' }],
    ['PATCH', '/api/compliance/id1', { status: 'satisfied' }],
    ['DELETE', '/api/compliance/id1', undefined],
  ], 'every call goes through flApi.callX with the right method and path');
  const w3 = loadLogic({});
  eq(await w3.flCompliance.list(), { ok: false, status: 0, data: null }, 'no API helper = status 0, never a throw');
  ok(!/fetch\(/.test(read(LOGIC)), 'no hand-rolled fetch in the client');
  {   // the client has one home: the page loads it from shared/, after the shared API helper
    const html = read(PAGE);
    const tag = html.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api-compliance\.js(\?v=[^"]*)?"><\/script>/);
    const api = html.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api\.js(\?v=[^"]*)?"><\/script>/);
    ok(api >= 0 && tag > api, 'the page loads shared/fl-api-compliance.js after shared/fl-api.js');
    ok(!/<script src="compliance\.js/.test(html), 'the page no longer asks for a copy beside the tile');
    ok(!fs.existsSync(path.join(ROOT, 'layers/compliance/artifact/compliance.js')), 'no second copy of the client beside the tile');
  }

  // ── 3. the page ────────────────────────────────────────────────────
  section('3. the page');
  await pageTests();

  // ── 4. words ───────────────────────────────────────────────────────
  section('4. words');
  const html = read(PAGE), emp = read('layers/compliance/learning/EMPLOYEE.md');
  ok(!/Frances/.test(html) && !/Frances/.test(emp), 'the old employee name is gone from the tile and its EMPLOYEE.md');
  ok(/Jordan/.test(html) && /^# Jordan/.test(emp), 'Jordan is named on the tile and in EMPLOYEE.md');
  ok(/not connected yet/.test(html) && /NOT CONNECTED/.test(html), 'the permit feed says it is not connected');
  ok(!/FLIngest/.test(html) && !/ingest\.js/.test(html), 'the page pulls nothing from the sample ingest layer');
  ok(/id="cmp-pull" disabled/.test(html), 'the pull button is disabled');
  ok(!/onclick="(?!flOpen\('[a-z-]+'\))/.test(html), 'inline handlers carry only literal tile ids');
  ok(!/<div class="rv">\d+<\/div>/.test(html), 'no sample counts in the markup');
  ok(/tracks what you have to do; it does not certify/.test(html), 'the disclaimer is on the screen');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: threw ' + (e && e.stack || e)); process.exit(1); });

// ── the page harness ─────────────────────────────────────────────────
function pageBody() {
  const html = read(PAGE);
  return html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('</body>')).replace(/<script[\s\S]*?<\/script>/gi, '');
}
function pageScript() {
  const re = /<script>([\s\S]*?)<\/script>/g, html = read(PAGE);
  let m;
  while ((m = re.exec(html))) if (m[1].indexOf('Compliance register (W2-24)') >= 0) return m[1];
  throw new Error('no page script');
}

/* A fake /api/compliance that renews like the server: marking a repeating item satisfied makes the
   next one and links it. `fail` maps "METHOD path-prefix" to a status to answer instead. */
function fakeApi(seed, opts) {
  opts = opts || {};
  const rows = seed.map((r) => Object.assign({}, r));
  const calls = [];
  let n = 0;
  function answer(method, p, body) {
    calls.push({ method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
    for (const k of Object.keys(opts.fail || {})) {
      const [fm, fp] = k.split(' ');
      if (fm === method && p.indexOf(fp) === 0) return { ok: false, status: opts.fail[k], data: { detail: opts.detail || null } };
    }
    const m = /^\/api\/compliance(?:\/([^?]+))?/.exec(p);
    const id = m && m[1] ? decodeURIComponent(m[1]) : null;
    if (method === 'GET' && !id) return { ok: true, status: 200, data: rows.map((r) => Object.assign({}, r)) };
    const row = id ? rows.find((r) => r.id === id) : null;
    if (method === 'GET') return row ? { ok: true, status: 200, data: Object.assign({}, row) } : { ok: false, status: 404, data: { detail: 'compliance item not found' } };
    if (method === 'POST') { const r = Object.assign({ id: 'new-' + (++n), status: 'open', details: null }, body); rows.push(r); return { ok: true, status: 201, data: Object.assign({}, r) }; }
    if (!row) return { ok: false, status: 404, data: { detail: 'compliance item not found' } };
    if (method === 'DELETE') { rows.splice(rows.indexOf(row), 1); return { ok: true, status: 204, data: {} }; }
    if (method === 'PATCH') {
      const was = row.status;
      Object.assign(row, body);
      const months = row.details && row.details.renews_every_months;
      if (was !== 'satisfied' && row.status === 'satisfied' && months && !(row.details.next_item_id)) {
        const nxt = { id: 'renew-' + (++n), item: row.item, kind: row.kind, status: 'open', entity_code: row.entity_code,
          property_id: row.property_id, due_date: addMonths(row.due_date, months), notes: row.notes,
          details: Object.assign({}, row.details, { renewed_from: row.id }) };
        rows.push(nxt);
        row.details = Object.assign({}, row.details, { next_item_id: nxt.id });
      }
      return { ok: true, status: 200, data: Object.assign({}, row) };
    }
    return { ok: false, status: 405, data: null };
  }
  return { rows, calls, answer };
}

async function makePage(opts) {
  opts = opts || {};
  const doc = createDocument(pageBody());
  const target = new EventTarget();
  const api = opts.api || fakeApi([]);
  let authed = opts.authed !== false;
  const confirms = [];
  const win = {
    document: doc, console, URL, Event, setTimeout, clearTimeout,
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
    postMessage() {}, confirm: (t) => { confirms.push(t); return opts.confirm !== false; },
    flApi: {
      authed: () => authed, authExpired: () => !!opts.expired,
      callX: (m, p, b) => Promise.resolve(api.answer(m, p, b)),
      call: () => Promise.resolve(null),
    },
    flProperties: { list: () => Promise.resolve(opts.props || []) },
    flEntities: { list: () => Promise.resolve(opts.entities === undefined ? [] : opts.entities) },
  };
  win.window = win; win.parent = win; win.self = win;
  doc._window = target;
  const ctx = vm.createContext(win);
  vm.runInContext(read(LOGIC), ctx, { filename: LOGIC });
  vm.runInContext(pageScript(), ctx, { filename: PAGE });
  await settle();
  return { doc, win, api, confirms, $: (id) => doc.getElementById(id), signOut() { authed = false; } };
}
const shown = (el) => el && el.style.display !== 'none';
const kpiVals = (p) => Array.from(p.doc.querySelectorAll('#cmp-kpis .rv')).map((e) => e.textContent);
const rowIds = (p) => Array.from(p.doc.querySelectorAll('#cmp-rows tr')).map((e) => e.getAttribute('data-row-id'));
function setVal(p, id, v) { p.$(id).value = v; }
function click(el) { el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })); }
function change(el, v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }

async function pageTests() {
  // signed out
  let p = await makePage({ authed: false });
  ok(shown(p.$('cmp-auth')) && !shown(p.$('cmp-live')), 'signed out: the sign-in card shows, the list does not');
  ok(/Sign in to the Command Center/.test(p.$('cmp-auth').innerHTML), 'signed out: plain sign-in words');
  eq(p.api.calls.length, 0, 'signed out: nothing is called');
  p = await makePage({ authed: false, expired: true });
  ok(/session expired/i.test(p.$('cmp-auth').innerHTML), 'expired: says the session expired');

  // empty
  p = await makePage({ api: fakeApi([]) });
  ok(shown(p.$('cmp-live')) && shown(p.$('cmp-empty')) && !shown(p.$('cmp-table')), 'an empty list says so');
  ok(/No compliance items yet/.test(p.$('cmp-empty').textContent), 'empty words');
  eq(kpiVals(p), ['0', '0', '0', '0'], 'an empty list shows real zeros');

  // a loaded list (made-up)
  const PROPS = [{ id: 'p1', address: '1 Sample Way' }];
  const ENTS = [{ code: 'RIVERGATE', name: 'Rivergate Holdings' }];
  const seed = [
    { id: 'i1', item: 'Rental registration', kind: 'registration', status: 'open', due_date: inDays(-3), entity_code: 'RIVERGATE', property_id: 'p1', details: { renews_every_months: 12 } },
    { id: 'i2', item: 'Fire inspection', kind: 'inspection', status: 'open', due_date: inDays(10), details: null },
    { id: 'i3', item: 'Boiler cert', kind: 'other', status: 'open', due_date: inDays(200), details: null },
    { id: 'i4', item: 'Old license', kind: 'license', status: 'expired', details: null },
    { id: 'i5', item: '<img src=x onerror=alert(1)>', kind: null, status: 'satisfied', notes: '"quoted" & \'single\'', details: null },
  ];
  p = await makePage({ api: fakeApi(seed), props: PROPS, entities: ENTS });
  eq(kpiVals(p), ['1', '1', '1', '1'], 'KPIs: on track, due soon, overdue, expired');
  eq(rowIds(p), ['i1', 'i4', 'i2', 'i3', 'i5'], 'rows: what needs attention first');
  const rowsHtml = p.$('cmp-rows').innerHTML;
  ok(rowsHtml.indexOf('<img') < 0 && p.doc.querySelectorAll('#cmp-rows img').length === 0, 'an item name is escaped, never markup');
  ok(/Overdue by 3 days/.test(p.$('cmp-rows').textContent), 'overdue words in the row');
  ok(/1 Sample Way/.test(p.$('cmp-rows').textContent) && /Rivergate Holdings/.test(p.$('cmp-rows').textContent), 'property and company names');
  ok(/Every year/.test(p.$('cmp-rows').textContent), 'renewal words in the row');
  ok(/1 done/.test(p.$('cmp-foot').textContent), 'done count under the table');
  eq(p.$('cm_property').querySelectorAll('option').length, 2, 'the property picker lists the properties');
  eq(p.doc.querySelector('[data-status-id="i5"]').value, 'satisfied', 'the status picker shows the stored status');

  // add
  p = await makePage({ api: fakeApi([]), props: PROPS, entities: ENTS });
  click(p.$('cm-save'));
  await settle();
  ok(/name/.test(p.$('cmp-msg').textContent), 'add without a name: a plain refusal');
  eq(p.api.calls.filter((c) => c.method === 'POST').length, 0, 'add without a name: nothing sent');
  setVal(p, 'cm_item', 'Business license'); setVal(p, 'cm_kind', 'license'); setVal(p, 'cm_entity', 'RIVERGATE');
  setVal(p, 'cm_due', inDays(90)); setVal(p, 'cm_renew', '12'); setVal(p, 'cm_remind', '45');
  click(p.$('cm-save'));
  await settle();
  const post = p.api.calls.find((c) => c.method === 'POST');
  eq(post && post.body, { item: 'Business license', status: 'open', kind: 'license', entity_code: 'RIVERGATE', due_date: inDays(90),
    details: { renews_every_months: 12, remind_days_before: 45 } }, 'add sends the exact payload');
  eq(rowIds(p).length, 1, 'the new item is listed');
  ok(/Added to your list/.test(p.$('cmp-msg').textContent) && /Calendar/.test(p.$('cmp-msg').textContent), 'add: plain success words');
  eq(p.$('cm_item').value, '', 'the form clears after a save');

  // mark a repeating item done -> the next one appears
  p = await makePage({ api: fakeApi(seed), props: PROPS, entities: ENTS });
  change(p.doc.querySelector('[data-status-id="i1"]'), 'satisfied');
  await settle(20);
  const patch = p.api.calls.find((c) => c.method === 'PATCH');
  eq(patch && [patch.path, patch.body], ['/api/compliance/i1', { status: 'satisfied' }], 'status change sends one PATCH');
  const want = addMonths(inDays(-3), 12);
  ok(rowIds(p).length === 6, 'the renewal is added to the list');
  ok(/The next one is due/.test(p.$('cmp-msg').textContent), 'the screen says the next one was made (' + p.$('cmp-msg').textContent + ')');
  const ren = p.api.rows.find((r) => r.details && r.details.renewed_from === 'i1');
  ok(ren && ren.due_date === want, 'the next item is due a year after the old due date');

  // edit keeps the stored link, sends nulls for cleared fields
  const api2 = fakeApi([{ id: 'e1', item: 'Elevator permit', kind: 'permit', status: 'satisfied', due_date: '2027-03-01', notes: 'n', details: { renews_every_months: 12, next_item_id: 'x9' } }]);
  p = await makePage({ api: api2 });
  click(p.doc.querySelector('[data-edit="e1"]'));
  eq(p.$('cm_item').value, 'Elevator permit', 'edit fills the form');
  eq(p.$('cm_renew').value, '12', 'edit fills the renewal');
  ok(/EDIT/.test(p.$('cmp-form-title').textContent) && shown(p.$('cm-cancel')), 'edit mode is visible');
  setVal(p, 'cm_notes', ''); setVal(p, 'cm_remind', '7');
  click(p.$('cm-save'));
  await settle();
  const ep = api2.calls.find((c) => c.method === 'PATCH');
  eq(ep && ep.body, { item: 'Elevator permit', status: 'satisfied', kind: 'permit', due_date: '2027-03-01', notes: null,
    details: { next_item_id: 'x9', renews_every_months: 12, remind_days_before: 7 } }, 'edit sends the exact PATCH, the link kept, the untouched pickers left out');

  ok(/Saved your changes/.test(p.$('cmp-msg').textContent), 'edit: plain success words');

  // C-1: the company list fails to load and the item's property is not in the caller's list.
  // Editing only the notes must not take the item out of its company or off its property.
  const api3 = fakeApi([{ id: 'k1', item: 'Boiler cert', kind: 'other', status: 'open', due_date: '2027-03-01', entity_code: 'RIVERGATE', property_id: 'p-other', notes: null, details: { renews_every_months: 12 } }]);
  p = await makePage({ api: api3, props: [{ id: 'p1', address: '1 Sample Way' }], entities: null });
  ok(p.$('cm_entity').disabled && /Could not load your companies/.test(p.$('cm_entity_note').textContent) && shown(p.$('cm_entity_note')),
    'a company list that failed to load: the picker is disabled and says so');
  ok(!p.$('cm_property').disabled && !shown(p.$('cm_property_note')), 'the property list loaded: its picker is usable');
  click(p.doc.querySelector('[data-edit="k1"]'));
  for (const id of ['cm_entity', 'cm_property']) {
    const opts = Array.from(p.$(id).querySelectorAll('option')).map((o) => o.getAttribute('value'));
    ok(opts.indexOf(p.$(id).value) >= 0 && p.$(id).value !== '', id + ': the stored value is one of the options (a browser keeps it): ' + JSON.stringify(opts));
  }
  setVal(p, 'cm_notes', 'called the city');
  click(p.$('cm-save'));
  await settle();
  const kp = api3.calls.find((c) => c.method === 'PATCH');
  ok(kp && !('entity_code' in kp.body) && !('property_id' in kp.body) && kp.body.notes === 'called the city',
    'a notes-only edit sends neither entity_code nor property_id (' + JSON.stringify(kp && kp.body) + ')');
  eq([api3.rows[0].entity_code, api3.rows[0].property_id], ['RIVERGATE', 'p-other'], 'the item keeps its company and property');
  // after the edit the form is back to "add": the failed picker offers no company, and stays disabled
  ok(p.$('cm_entity').disabled && p.$('cm_entity').value === '', 'after the edit the failed company picker is empty and disabled');

  // C-2: the inline status picker is disabled while its change is out
  p = await makePage({ api: fakeApi(seed) });
  const busy = p.doc.querySelector('[data-status-id="i2"]');
  change(busy, 'expired');
  ok(busy.disabled === true, 'the status picker is disabled until the change is answered');
  await settle();
  ok(p.doc.querySelector('[data-status-id="i2"]').disabled !== true, 'the redrawn picker is usable again');

  // a refused status change shows the reason and reverts
  p = await makePage({ api: fakeApi(seed, { fail: { 'PATCH /api/compliance/i2': 403 }, detail: 'view is read-only' }) });
  const sel = p.doc.querySelector('[data-status-id="i2"]');
  change(sel, 'expired');
  await settle();
  ok(/cannot change the status of it/.test(p.$('cmp-msg').textContent) && /view is read-only/.test(p.$('cmp-msg').textContent), '403: the reason in plain words');
  eq(p.doc.querySelector('[data-status-id="i2"]').value, 'open', '403: the picker goes back to the stored status');

  // delete
  p = await makePage({ api: fakeApi(seed), confirm: false });
  click(p.doc.querySelector('[data-del="i2"]'));
  await settle();
  eq(p.api.calls.filter((c) => c.method === 'DELETE').length, 0, 'delete cancelled: nothing sent');
  ok(/Calendar/.test(p.confirms[0] || ''), 'the confirm says the date leaves the Calendar');
  p = await makePage({ api: fakeApi(seed) });
  click(p.doc.querySelector('[data-del="i2"]'));
  await settle();
  eq(p.api.calls.filter((c) => c.method === 'DELETE').map((c) => c.path), ['/api/compliance/i2'], 'delete sends one DELETE');
  ok(rowIds(p).indexOf('i2') < 0 && /Deleted/.test(p.$('cmp-msg').textContent), 'the row goes and the screen says so');

  // load failures
  p = await makePage({ api: fakeApi(seed, { fail: { 'GET /api/compliance': 500 } }) });
  ok(shown(p.$('cmp-error')) && !shown(p.$('cmp-live')), 'a failed load shows the error card, not an empty list');
  ok(/server had a problem/.test(p.$('cmp-error').textContent) && p.$('cmp-retry'), 'a 500 reads as a server problem, with a retry');
  p = await makePage({ api: fakeApi(seed, { fail: { 'GET /api/compliance': 403 } }) });
  ok(/Ask the owner of this account to give you access\./.test(p.$('cmp-error').textContent), 'a 403 load uses the access words');
  const failing = fakeApi(seed, { fail: { 'GET /api/compliance': 503 } });
  p = await makePage({ api: failing });
  ok(/not ready/.test(p.$('cmp-error').textContent), 'a 503 says the server is not ready');
}
