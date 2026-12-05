'use strict';
/* W2-15 — the Recurring screen's logic, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_15_recurring.test.js   (exit code 1 on failure)

     1. The weekday convention: 0 = Monday … 6 = Sunday, the server's numbering (Python
        date.weekday()), NOT JavaScript's getDay(). Checked against real calendar dates.
     2. Labels: how-often, the next date from the server's projection, company names.
     3. The request body: a new item leaves blanks out but keeps a weekly Monday (0); an edit sends
        a blank as null so it clears, keeps unrelated details keys, and carries the start date.
     4. esc() escapes all five characters.
     5. The page uses the shared logic: a weekday/day select (no free-typed day box), the edit call,
        the server's projections, and no private escaper of its own.
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..');
const L = require(path.join(ROOT, 'layers', 'recurring', 'artifact', 'recurring-logic.js'));
const HTML = fs.readFileSync(path.join(ROOT, 'layers', 'recurring', 'artifact', 'index.html'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }

// ── 1. weekday convention ──────────────────────────────────────────────────────────────────
console.log('1. weekday convention (0 = Monday)');
eq(L.WEEKDAYS, ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], 'the list');
// Python weekday() = (JS getDay() + 6) % 7. Walk two weeks of real dates (UTC, no zone shift).
for (let i = 0; i < 14; i++) {
  const d = new Date(Date.UTC(2026, 11, 1 + i));            // Dec 1 2026 is a Tuesday
  const py = (d.getUTCDay() + 6) % 7;
  const name = d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  eq(L.WEEKDAYS[py], name, 'day index ' + py + ' on ' + d.toISOString().slice(0, 10));
}
eq(L.weekdayName(0), 'Monday', '0 is Monday');
eq(L.weekdayName(6), 'Sunday', '6 is Sunday');
eq(L.weekdayName(7), null, '7 is not a weekday');
const wk = L.dayOptions('weekly');
eq(wk.map(o => o.value), ['0', '1', '2', '3', '4', '5', '6'], 'weekday select values');
eq(wk[0].label, 'Monday', 'the first weekday option is Monday');
const mo = L.dayOptions('monthly');
eq([mo.length, mo[0].value, mo[27].value], [28, '1', '28'], 'day-of-month select is 1..28');
eq(L.daySelectValue('weekly', 0), '0', 'a stored Monday shows as Monday');
eq(L.daySelectValue('monthly', 31), '28', 'a stored 31 shows as the 28th (the date the server uses)');
eq(L.daySelectValue('monthly', 0), '', 'a stored 0 is no day of the month');

// ── 2. labels ──────────────────────────────────────────────────────────────────────────────
console.log('2. labels');
eq(L.cadenceLabel({ cadence: 'weekly', day: 0 }), 'Every Monday', 'weekly label');
eq(L.cadenceLabel({ cadence: 'weekly', day: 6 }), 'Every Sunday', 'weekly Sunday');
eq(L.cadenceLabel({ cadence: 'monthly', day: 1 }), 'Monthly on the 1st', 'monthly 1st');
eq(L.cadenceLabel({ cadence: 'monthly', day: 22 }), 'Monthly on the 22nd', 'monthly 22nd');
eq(L.cadenceLabel({ cadence: 'monthly', day: 31 }), 'Monthly on the 28th', 'a 31 reads as the 28th');
eq(L.cadenceLabel({ cadence: 'annual', day: 13 }), 'Yearly on the 13th', 'annual 13th');
eq(L.cadenceLabel({ cadence: null }), 'No schedule', 'no cadence');
const deadlines = [
  { id: 'd1', source_kind: 'recurring', source_id: 'r1', due_date: '2026-12-05' },
  { id: 'd2', source_kind: 'insurance', source_id: 'r2', due_date: '2027-01-01' },
  { id: 'd3', source_kind: null, source_id: null, due_date: '2026-12-09' },
];
const next = L.nextDates(deadlines);
eq(next, { r1: '2026-12-05' }, 'only recurring projections are read');
eq(L.nextLabel({ id: 'r1', cadence: 'monthly' }, next), 'Dec 5, 2026', 'next date shown');
eq(L.nextLabel({ id: 'r2', cadence: 'monthly' }, next), 'Not on the calendar yet', 'an insurance row is not a recurring date');
eq(L.nextLabel({ id: 'r1', cadence: null }, next), 'Not scheduled', 'no cadence, no date');
eq(L.nextLabel({ id: 'r1', cadence: 'monthly' }, null), 'Could not load', 'deadlines unreadable is said plainly');
eq(L.fmtDate('2028-02-29'), 'Feb 29, 2028', 'leap day');
eq(L.fmtDate('2027-02-29'), '', 'not a real date');
const ents = [{ code: 'ENT_RIVERGATE', name: 'Rivergate Holdings LLC' }];
eq(L.entityName('ENT_RIVERGATE', ents), 'Rivergate Holdings LLC', 'entity name, not code');
eq(L.entityName('ENT_OTHER', ents), 'ENT_OTHER', 'unknown code shows the code');
eq(L.entityName(null, ents), 'Not company-specific', 'no entity');
eq(L.anchorOf({ details: { anchor_date: '2027-03-15' } }), '2027-03-15', 'anchor read from details');
eq(L.anchorOf({ details: { anchor_date: 'soon' } }), '', 'a bad anchor reads as none');
eq(L.TYPES, ['payment', 'task', 'filing', 'tax', 'loan', 'other'], 'type choices match the server');
eq(L.typeOptions('Mortgage').slice(-1)[0], { value: 'Mortgage', label: 'Mortgage (as entered)' }, 'an old free-typed type is kept');
eq(L.typeOptions('payment').length, 6, 'a known type adds nothing');
// review C-1: a known type typed with capitals or spaces selects its own option, never blank
eq(L.typeSelectValue('Tax'), 'tax', '"Tax" selects the tax option');
eq(L.typeSelectValue(' payment '), 'payment', '" payment " selects the payment option');
eq(L.typeSelectValue(' Mortgage '), 'Mortgage', 'a free-typed type selects its "(as entered)" option');
eq(L.typeSelectValue(null), '', 'no type selects "choose"');
['Tax', 'Payment', ' payment ', 'Mortgage', ' Mortgage '].forEach(function (t) {
  var v = L.typeSelectValue(t);
  ok(L.typeOptions(v).some(function (o) { return o.value === v; }), 'an option exists for stored type ' + JSON.stringify(t));
});
eq(L.buildPayload({ item: 'x', type: 'tax' }, { id: 'r9', type: 'Tax' }).type, 'Tax',
   'an untouched "Tax" goes back exactly as stored');
eq(L.buildPayload({ item: 'x', type: 'loan' }, { id: 'r9', type: 'Tax' }).type, 'loan',
   'a changed type is sent as chosen');
// review C-2: the item's own company is always among the company choices
eq(L.entityOptions(ents, 'ENT_GONE').slice(-1)[0], { value: 'ENT_GONE', label: 'ENT_GONE (not in your company list)' },
   'a company missing from the list is kept as its own option');
eq(L.entityOptions(ents, 'ENT_RIVERGATE').length, ents.length, 'a listed company adds nothing');
eq(L.entityOptions(null, 'ENT_RIVERGATE'), [{ value: 'ENT_RIVERGATE', label: 'ENT_RIVERGATE (not in your company list)' }],
   'a failed company list still offers the item company');
eq(L.entityOptions(ents, '').length, ents.length, 'no company adds nothing');

// ── 3. the request body ────────────────────────────────────────────────────────────────────
console.log('3. request body');
eq(L.buildPayload({ item: ' Trash out (SAMPLE) ', cadence: 'weekly', day: '0', type: '', entity_code: '',
  acct: '', anchor_date: '', autopay: false, hard: false }, null),
  { item: 'Trash out (SAMPLE)', cadence: 'weekly', day: 0 }, 'new weekly Monday keeps day 0, leaves blanks out');
eq(L.buildPayload({ item: 'Rent (SAMPLE)', cadence: 'monthly', day: '5', type: 'payment',
  entity_code: 'ENT_RIVERGATE', acct: 'Ops checking', anchor_date: '2027-01-05', autopay: true, hard: true }, null),
  { item: 'Rent (SAMPLE)', cadence: 'monthly', day: 5, type: 'payment', entity_code: 'ENT_RIVERGATE',
    autopay: true, hard: true, details: { acct: 'Ops checking', anchor_date: '2027-01-05' } }, 'new full item');
eq(L.buildPayload({ item: 'x', cadence: 'monthly', day: '0' }, null), { item: 'x', cadence: 'monthly' },
  'day 0 is not a day of the month');
eq(L.buildPayload({ item: 'x', cadence: '', day: '3' }, null), { item: 'x' }, 'no day without a cadence');
const original = { id: 'r1', item: 'Rent (SAMPLE)', cadence: 'monthly', day: 5, type: 'payment',
  entity_code: 'ENT_RIVERGATE', autopay: true, hard: null,
  details: { acct: 'Ops checking', anchor_date: '2027-01-05', ties: 'unit 2' } };
eq(L.buildPayload({ item: 'Rent (SAMPLE)', cadence: '', day: '', type: '', entity_code: '', acct: '',
  anchor_date: '', autopay: false, hard: false }, original),
  { item: 'Rent (SAMPLE)', cadence: null, day: null, type: null, entity_code: null, autopay: false,
    hard: null, details: { ties: 'unit 2' } }, 'edit: blanks clear, unknown hard stays unknown, other details kept');
eq(L.buildPayload({ item: 'Rent (SAMPLE)', cadence: 'weekly', day: '4', type: 'task', entity_code: 'ENT_RIVERGATE',
  acct: 'Ops checking', anchor_date: '2027-02-01', autopay: true, hard: true }, original).details,
  { acct: 'Ops checking', anchor_date: '2027-02-01', ties: 'unit 2' }, 'edit: new start date');
eq(L.buildPayload({ item: 'y', anchor_date: '' }, { id: 'r9', details: { anchor_date: '2027-01-01' } }).details,
  null, 'edit: removing the only details key clears details');
eq(L.formProblem({ item: '' }), 'An item name is required.', 'item required');
eq(L.formProblem({ item: 'x', anchor_date: '2027-02-30' }), 'The start date is not a real date.', 'bad start date');
eq(L.formProblem({ item: 'x', anchor_date: '2027-02-28' }), '', 'good form');

// ── 4. esc ─────────────────────────────────────────────────────────────────────────────────
console.log('4. esc');
eq(L.esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;', 'all five escaped');
eq(L.esc(null), '', 'null is blank');

// ── 5. the page wires the shared logic ─────────────────────────────────────────────────────
console.log('5. page');
ok(/<script src="recurring-logic\.js"><\/script>/.test(HTML), 'the page loads recurring-logic.js');
ok(/<select class="rc-in" id="rc_day">/.test(HTML), 'the day is a select');
ok(!/id="rc_day"[^>]*inputmode/.test(HTML), 'no free-typed day box');
ok(/<select class="rc-in" id="rc_type">/.test(HTML), 'the type is a select');
ok(/id="rc_anchor" type="date"/.test(HTML), 'a start date field');
ok(/flRecurring\.update\(/.test(HTML), 'the page can edit an item');
ok(/flDeadlines\.list\(/.test(HTML), 'the next date comes from the server projection');
ok(!/function esc\(/.test(HTML), 'no private escaper (the shared five-character one is used)');
ok(!/getDay\(\)/.test(HTML), 'no JavaScript getDay() weekday numbering on the page');
ok(!/onclick=/.test(HTML), 'no inline click handlers');

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
