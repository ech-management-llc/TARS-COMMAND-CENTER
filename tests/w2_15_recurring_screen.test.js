'use strict';
/* W2-15 — the Recurring screen, run in the test document (tests/mini_dom.js). Plain node.
   Run:  node tests/w2_15_recurring_screen.test.js   (exit code 1 on failure)

   The page's own inline script runs in a vm context against fake API helpers (no network):
     1. the list shows how often (0 = Monday), the company NAME, and the next date from the server's
        projection; an item name carrying markup is shown as text, never as markup;
     2. Edit fills the form (weekday select on Monday, start date) and Save sends PATCH through
        flRecurring.update with the changed day and the item's other details kept, then reloads;
     3. Add with a weekly Monday sends day 0 (not dropped as blank);
     4. when the calendar dates cannot be read, the screen says so instead of inventing dates.
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'layers', 'recurring', 'artifact');
const HTML = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
const LOGIC = fs.readFileSync(path.join(DIR, 'recurring-logic.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 10); i++) await tick(); }

function pageScript() {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf('FLRecurringLogic') >= 0) return m[1]; }
  throw new Error('no page script');
}
function bodyHtml() {
  const m = /<body>([\s\S]*)<\/body>/.exec(HTML);
  return m[1].replace(/<script[\s\S]*?<\/script>/g, '');
}

const RECS = [
  { id: 'r1', item: 'Trash out (SAMPLE)', cadence: 'weekly', day: 0, type: 'task',
    entity_code: 'ENT_RIVERGATE', autopay: null, hard: null,
    details: { anchor_date: '2026-12-07', ties: 'unit 2' } },
  { id: 'r2', item: '<img src=x onerror=alert(1)>', cadence: null, day: null, type: null,
    entity_code: null, autopay: null, hard: null, details: null },
];
const ENTS = [{ code: 'ENT_RIVERGATE', name: 'Rivergate Holdings LLC' }];
const DEADLINES = [{ id: 'd1', source_kind: 'recurring', source_id: 'r1', due_date: '2026-12-07' }];

function boot(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const calls = { list: 0, update: [], create: [], deadlines: 0 };
  const win = {
    document: doc,
    confirm: () => true,
    flApi: { authed: () => true, authExpired: () => false },
    flRecurring: {
      list: () => { calls.list++; return Promise.resolve(JSON.parse(JSON.stringify(RECS))); },
      update: (id, p) => { calls.update.push([id, p]); return Promise.resolve(Object.assign({ id: id }, p)); },
      create: (p) => { calls.create.push(p); return Promise.resolve(Object.assign({ id: 'new' }, p)); },
      del: () => Promise.resolve({}),
    },
    flEntities: { list: () => Promise.resolve(ENTS) },
    flDeadlines: { list: () => { calls.deadlines++; return Promise.resolve(opts.noDeadlines ? null : DEADLINES); } },
    console: console,
  };
  win.window = win;
  win.parent = win;
  const ctx = vm.createContext(win);
  vm.runInContext(LOGIC, ctx);
  vm.runInContext(pageScript(), ctx);
  return { doc, calls, win };
}
function $(doc, id) { return doc.getElementById(id); }
function selectedValue(sel) { const o = sel.querySelector('option[selected]'); return o ? o.getAttribute('value') : null; }

(async function main() {
  // ── 1. the list ──────────────────────────────────────────────────────────────────────────
  console.log('1. list');
  let { doc, calls } = boot();
  await settle();
  const rows = $(doc, 'rc-rows');
  const text = rows.textContent.replace(/ /g, ' ');
  ok(text.indexOf('Every Monday') >= 0, 'weekly day 0 reads as Monday');
  ok(text.indexOf('Rivergate Holdings LLC') >= 0, 'company name, not code');
  ok(text.indexOf('Dec 7, 2026') >= 0, 'next date from the server projection');
  ok(text.indexOf('Not scheduled') >= 0, 'an item with no cadence says so');
  ok(rows.querySelector('img') === null, 'markup in an item name is not rendered');
  ok(text.indexOf('<img src=x onerror=alert(1)>') >= 0, 'it is shown as text');
  eq(calls.deadlines, 1, 'the projections were read once');

  // ── 2. edit ─────────────────────────────────────────────────────────────────────────────
  console.log('2. edit');
  rows.querySelector('[data-edit="r1"]').click();
  await settle();
  eq($(doc, 'rc-form-title').textContent, 'EDIT A RECURRING ITEM', 'form switches to edit');
  eq($(doc, 'rc_item').value, 'Trash out (SAMPLE)', 'item filled');
  eq(selectedValue($(doc, 'rc_day')), '0', 'weekday select on Monday');
  eq($(doc, 'rc_day').querySelector('option[selected]').textContent, 'Monday', 'labelled Monday');
  eq($(doc, 'rc_anchor').value, '2026-12-07', 'start date filled');
  eq(selectedValue($(doc, 'rc_type')), 'task', 'type select on task');
  eq(selectedValue($(doc, 'rc_entity')), 'ENT_RIVERGATE', 'company select on the item company');
  $(doc, 'rc_day').value = '4';
  $(doc, 'rc-savebtn').click();
  await settle();
  eq(calls.update.length, 1, 'one PATCH');
  const [id, body] = calls.update[0];
  eq(id, 'r1', 'PATCH targets the edited item');
  eq([body.cadence, body.day, body.type, body.entity_code], ['weekly', 4, 'task', 'ENT_RIVERGATE'], 'changed day sent with the rest');
  eq(body.details, { anchor_date: '2026-12-07', ties: 'unit 2' }, 'other details kept');
  eq(calls.list, 2, 'the list reloads after saving (fresh next dates)');
  eq($(doc, 'rc-form-title').textContent, 'ADD A RECURRING ITEM', 'form back to add');

  // ── 3. add a weekly Monday ──────────────────────────────────────────────────────────────
  console.log('3. add');
  ({ doc, calls } = boot());
  await settle();
  $(doc, 'rc_item').value = 'Lawn (SAMPLE)';
  $(doc, 'rc_cadence').value = 'weekly';
  $(doc, 'rc_cadence').dispatchEvent(new Event('change', { bubbles: true }));
  eq($(doc, 'rc_day').querySelectorAll('option').length, 8, 'weekday choices appear (plus "choose")');
  eq($(doc, 'rc_day_lab').textContent, 'Weekday', 'the label says weekday');
  $(doc, 'rc_day').value = '0';
  $(doc, 'rc-savebtn').click();
  await settle();
  eq(calls.create, [{ item: 'Lawn (SAMPLE)', cadence: 'weekly', day: 0 }], 'Monday sent as 0');

  // ── 4. projections unreadable ───────────────────────────────────────────────────────────
  console.log('4. no projections');
  ({ doc, calls } = boot({ noDeadlines: true }));
  await settle();
  ok($(doc, 'rc-rows').textContent.indexOf('Could not load') >= 0, 'the NEXT column says it could not load');
  ok($(doc, 'rc-next-note').style.display !== 'none', 'and a plain note says why');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
