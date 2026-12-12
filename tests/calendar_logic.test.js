'use strict';
/* W2-13 — the Calendar screen: one honest calendar, no duplicates, overdue visible, approvals possible.

   Plain node, no dependencies. Part A runs the pure helpers (shared/fl-calendar-logic.js) and the API
   seam (shared/fl-api-calendar.js) directly. Part B runs the Calendar page's own script in the test
   document (tests/mini_dom.js) with both shared files loaded, against a fake API that records every
   call, with the clock held at Friday 4 December 2026. Nothing reaches a network. Made-up data only
   (the fictitious "Rivergate" set).
   Run:  node tests/calendar_logic.test.js   (exit code 1 on failure)

   What it proves:
     A1 weekdays count 0 = Monday, as the server and the Recurring screen do (and as the page does)
     A2 every server source_kind has plain words and a real tile; '' is machine-owned (IS NOT NULL)
     A3 dedupe keeps one row per id and one per source record
     A4 overdue: past and not done; a passed recurring date is "stale", not overdue; done is its own list
     A5 who may do what mirrors the server; an unknown role offers it and lets the server answer
     A6 the appointment form: local time with the person's own offset, plain errors, propose only
     A7 edits send only what changed
     A8 plain error words; esc() escapes all five characters
     A9 the API seam calls the right method and path for every action, and never throws
     B1 no duplicates: the screen reads no Insurance or Loans list; each server row is listed once,
        labelled by its source, with no edit, done or delete on rows kept from another record
     B2 OVERDUE lists late rows with how late; Mark done and Reopen send completed_at
     B3 inline edit of a person's own deadline sends only the changed fields; a refusal says why
     B4 FL appointments are listed; edit and cancel go to the events routes
     B5 WAITING FOR YOUR OK: pending drafts only; approve puts the appointment on the calendar; turn
        down asks first; someone else's draft has no buttons
     B6 Add appointment proposes a draft and never writes an event
     B7 Subscribe in your phone: owner only; mint shows the link once; copy; turn off asks first
     B8 a part that cannot load says so (never an empty list)
     B9 source: no Insurance/Loans reads, flOpen posts to its own origin, the banner names no routes */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const CL = require(path.join(ROOT, 'shared', 'fl-calendar-logic.js'));
const CAPI_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api-calendar.js'), 'utf8');
const CL_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-calendar-logic.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'layers', 'calendar', 'artifact', 'index.html'), 'utf8');
const RL = require(path.join(ROOT, 'layers', 'recurring', 'artifact', 'recurring-logic.js'));
const LAYERS = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'layers.json'), 'utf8')).layers.map((l) => l.id));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 15); i++) await tick(); }
const clone = (x) => JSON.parse(JSON.stringify(x));

// ════════════════════════════════ PART A — the helpers ════════════════════════════════
section('A1. weekdays count 0 = Monday');
{
  eq(CL.WEEKDAYS, RL.WEEKDAYS, 'one weekday list with the Recurring screen');
  eq([CL.weekdayIndex('2026-12-07'), CL.weekdayName('2026-12-07')], [0, 'Monday'], '7 Dec 2026 is day 0, Monday');
  eq([CL.weekdayIndex('2026-12-06'), CL.weekdayName('2026-12-06')], [6, 'Sunday'], '6 Dec 2026 is day 6, Sunday (getDay() would say 0)');
  eq(CL.weekdayIndex('2026-12-04'), 4, '4 Dec 2026 is day 4, Friday');
  eq(CL.weekdayIndex('2027-02-29'), CL.weekdayIndex('2027-03-01'), 'a date that does not exist is not guessed apart from its roll-over (both read by the browser)');
  eq([CL.weekdayIndex('soon'), CL.weekdayIndex(null), CL.weekdayName('')], [null, null, ''], 'no date, no weekday');
  eq(CL.longDay('2026-12-10'), 'Thursday, Dec 10, 2026', 'a day in words');
  const m = /var WEEKDAYS=(\[[^\]]*\]);/.exec(HTML);
  ok(m && JSON.stringify(eval(m[1])) === JSON.stringify(CL.WEEKDAYS), 'the page\'s own weekday list is the same list');
  eq([CL.daysBetween('2026-11-28', '2026-12-04'), CL.lateWords('2026-11-28', '2026-12-04'), CL.lateWords('2026-12-03', '2026-12-04'), CL.lateWords('2026-12-04', '2026-12-04')],
    [6, '6 days late', '1 day late', ''], 'how late, by calendar day');
  eq(CL.daysBetween('2026-03-07', '2026-03-09'), 2, 'a clock change in between does not change the count');
}

section('A2. sources');
{
  const KINDS = ['insurance', 'recurring', 'compliance', 'legal', 'payable', 'lease', 'goal', 'punch',
    'entity_annual_report', 'admin_record_loan', 'admin_record_coi'];
  KINDS.forEach((k) => {
    const s = CL.sourceInfo(k);
    ok(s.machine && /^From /.test(s.label), k + ': plain words (' + s.label + ')');
    ok(LAYERS.has(s.layer), k + ': opens a real tile (' + s.layer + ')');
  });
  // W4-10: the 1031 clocks have plain words but no screen to open yet (null layer, never a made-up tile id)
  const NO_TILE = ['exchange_1031_identify', 'exchange_1031_close'];
  NO_TILE.forEach((k) => {
    eq(CL.sourceInfo(k), { machine: true, label: 'From a 1031 exchange', layer: null }, k + ': plain words, no tile to open');
  });
  eq(Object.keys(CL.SOURCES).sort(), KINDS.concat(NO_TILE).sort(), 'every server source kind, and nothing else');
  eq(CL.sourceInfo('constructor'), { machine: true, label: 'Kept from another record', layer: null }, 'a kind named like an inherited property is still just another record');
  eq(CL.sourceInfo(null), { machine: false, label: 'Added by hand', layer: null }, 'no source = a person\'s own row');
  eq(CL.sourceInfo('something_new'), { machine: true, label: 'Kept from another record', layer: null }, 'an unknown source is still kept from another record');
  ok(CL.isMachineOwned({ source_kind: '' }) && !CL.isMachineOwned({ source_kind: null }) && !CL.isMachineOwned({}), "'' is machine-owned, as the server's IS NOT NULL reads it");
  eq(CL.sourceInfo(' Insurance ').layer, 'insurance', 'case and spaces do not matter');
}

section('A3. dedupe');
{
  const rows = [
    { id: 'a', due_date: '2026-12-10', item: 'File report (SAMPLE)', source_kind: null },
    { id: 'a', due_date: '2026-12-10', item: 'File report (SAMPLE)', source_kind: null },
    { id: 'p1', due_date: '2026-12-20', item: 'Renewal (SAMPLE)', source_kind: 'insurance', source_id: 'pol-1' },
    { id: 'p2', due_date: '2026-12-15', item: 'Renewal (SAMPLE)', source_kind: 'insurance', source_id: 'pol-1' },
    { id: 'b', due_date: '2026-12-10', item: 'File report (SAMPLE)', source_kind: null },
    { id: 'c', due_date: null, item: 'No date' },
    { due_date: '2026-12-10', item: 'No id' },
    null,
  ];
  const out = CL.dedupe(rows);
  eq(out.map((r) => r.id), ['a', 'p2', 'b'], 'one per id, the sooner of two rows for one policy, two people\'s rows of the same name both kept, rows without a date or id dropped');
  eq(CL.dedupe(null), [], 'nothing in, nothing out');
  eq(CL.dedupe([{ id: 'x', due_date: '2026-12-20T00:00:00', source_kind: 'goal', source_id: 'g' }]).length, 1, 'a date with a time part still counts');
}

section('A4. overdue, upcoming, done');
{
  const T = '2026-12-04';
  const rows = [
    { id: 'up', due_date: '2026-12-04', item: 'Today', source_kind: null },
    { id: 'late', due_date: '2026-11-28', item: 'Late', source_kind: null },
    { id: 'late2', due_date: '2026-12-01', item: 'Late renewal', source_kind: 'insurance', source_id: 'p' },
    { id: 'stale', due_date: '2026-12-01', item: 'Water (next occurrence)', source_kind: 'recurring', source_id: 'r5' },
    { id: 'done1', due_date: '2026-11-20', item: 'Done long ago', source_kind: null, completed_at: '2026-11-21T10:00:00Z' },
    { id: 'done2', due_date: '2026-12-20', item: 'Done early', source_kind: null, completed_at: '2026-12-03T10:00:00Z' },
    { id: 'later', due_date: '2027-01-02', item: 'Later', source_kind: null },
  ];
  const s = CL.splitDeadlines(rows, T);
  eq(s.upcoming.map((r) => r.id), ['up', 'later'], 'upcoming: due today or later, not done, in date order');
  eq(s.overdue.map((r) => r.id), ['late', 'late2'], 'overdue: a person\'s late row and a late renewal');
  eq(s.stale.map((r) => r.id), ['stale'], 'a passed recurring date is not called overdue (the job that moves it is not running yet)');
  eq(s.done.map((r) => r.id), ['done2', 'done1'], 'done, most recently done first, whatever the due date');
  ok(CL.isDone({ completed_at: '2026-12-01T00:00:00Z' }) && !CL.isDone({ completed_at: null }), 'done = completed_at set');
}

section('A5. who may do what');
{
  const me = { user_id: 'u-me', role: 'owner', is_genesis: false };
  const member = { user_id: 'u-mem', role: 'user', is_genesis: false };
  const gen = { user_id: 'u-g', role: 'genesis', is_genesis: true };
  const mine = { id: 'd1', source_kind: null, created_by: 'u-me' }, theirs = { id: 'd2', source_kind: null, created_by: 'u-other' };
  const ins = { id: 'd3', source_kind: 'insurance' }, rec = { id: 'd4', source_kind: 'recurring' };
  eq([CL.canChangeDeadline(mine, me), CL.canChangeDeadline(theirs, me), CL.canChangeDeadline(theirs, gen), CL.canChangeDeadline(theirs, null)],
    [true, false, true, true], 'a person\'s row: its creator or genesis (the owner too is refused by the server); unknown role = offer it');
  eq([CL.canChangeDeadline(ins, me), CL.canChangeDeadline(ins, gen), CL.canChangeDeadline(ins, null)], [false, false, false], 'a row kept from another record is never edited or marked done here');
  eq([CL.canDeleteMachineRow(ins, me, false), CL.canDeleteMachineRow(ins, member, false), CL.canDeleteMachineRow(ins, gen, false), CL.canDeleteMachineRow(ins, null, false)],
    [false, false, true, true], 'a kept row is deleted only by genesis (break-glass); unknown role keeps the old control');
  eq([CL.canDeleteMachineRow(rec, gen, true), CL.canDeleteMachineRow(rec, gen, false), CL.canDeleteMachineRow(mine, gen, false)],
    [false, true, false], 'a recurring item\'s row only when the item is gone; a person\'s row is not a kept row');
  const ev = { id: 'e', created_by: 'u-mem', cancelled: false };
  eq([CL.canChangeEvent(ev, me), CL.canChangeEvent(ev, member), CL.canChangeEvent(ev, { user_id: 'u-x', role: 'user' }), CL.canChangeEvent(Object.assign({}, ev, { cancelled: true }), me), CL.canChangeEvent(ev, null)],
    [true, true, false, false, true], 'an appointment: the owner or the person who added it; a cancelled one by nobody');
  const dr = { id: 'p', requested_by: 'u-mem', status: 'pending' };
  eq([CL.canActOnDraft(dr, me), CL.canActOnDraft(dr, member), CL.canActOnDraft(dr, { user_id: 'u-x', role: 'user' }), CL.canActOnDraft(Object.assign({}, dr, { status: 'committed' }), me)],
    [true, true, false, false], 'a draft: the owner or the person who asked; a decided draft by nobody');
  eq([CL.canManageFeed(me), CL.canManageFeed(member), CL.canManageFeed(null)], [true, false, true], 'the phone link is the owner\'s');
}

section('A6. the appointment form');
{
  eq(CL.isoWithOffset('2026-12-10', '09:00', 360), '2026-12-10T09:00:00-06:00', 'UTC-6');
  eq(CL.isoWithOffset('2026-12-10', '09:00', -330), '2026-12-10T09:00:00+05:30', 'UTC+5:30');
  eq(CL.isoWithOffset('2026-12-10', '23:45', 0), '2026-12-10T23:45:00+00:00', 'UTC');
  eq([CL.isoWithOffset('12/10/2026', '09:00', 0), CL.isoWithOffset('2026-12-10', '9am', 0)], [null, null], 'no guessing at other formats');
  const off = () => 360;
  eq(CL.buildProposal({ title: '  Walk-through   (SAMPLE) ', date: '2026-12-10', start: '09:00', end: '10:30', location: ' 12 Rivergate Ln ', notes: '' }, off),
    { ok: true, payload: { summary: 'Walk-through (SAMPLE)', start_iso: '2026-12-10T09:00:00-06:00', end_iso: '2026-12-10T10:30:00-06:00', source: 'calendar', target: 'fl', location: '12 Rivergate Ln' } },
    'a draft for FL\'s own calendar (never Google), with the person\'s offset; blank notes are left out');
  eq(CL.buildProposal({ title: '', date: '2026-12-10', start: '09:00', end: '10:00' }, off).error, 'Give the appointment a name.', 'a name is needed');
  eq(CL.buildProposal({ title: 'X', date: '', start: '09:00', end: '10:00' }, off).error, 'Pick the day.', 'a day is needed');
  eq(CL.buildProposal({ title: 'X', date: '2026-12-10', start: '', end: '10:00' }, off).error, 'Pick a start time.', 'a start is needed');
  eq(CL.buildProposal({ title: 'X', date: '2026-12-10', start: '10:00', end: '10:00' }, off).error, 'The end time has to be after the start time.', 'the end comes after the start');
  eq(CL.buildProposal({ title: 'X', date: '2026-12-10', start: '09:00', end: '10:00', notes: 'Bring keys' }, off).payload.description, 'Bring keys', 'notes go as the description');
}

section('A7. edits send only what changed');
{
  const row = { id: 'd', item: 'File report (SAMPLE)', due_date: '2026-12-10', type: 'filing', hard: null };
  eq(CL.deadlinePatch(row, { item: 'File report (SAMPLE)', due_date: '2026-12-10', type: 'filing', hard: false }), { ok: true, patch: {} }, 'nothing changed: an empty patch (hard null and unticked agree)');
  eq(CL.deadlinePatch(row, { item: 'File the report (SAMPLE)', due_date: '2026-12-11', type: '', hard: true }).patch,
    { item: 'File the report (SAMPLE)', due_date: '2026-12-11', type: null, hard: true }, 'each change, and a cleared type is null');
  eq(CL.deadlinePatch(row, { item: ' ', due_date: '2026-12-10' }).error, 'The item needs a name.', 'a blank name is refused here');
  eq(CL.deadlinePatch(row, { item: 'x', due_date: '2026-12-10', type: 'party' }).error, 'Pick a type from the list.', 'only the server\'s types');
  const ev = { id: 'e', summary: 'Inspection (SAMPLE)', start_at: '2026-12-10T09:00:00', end_at: '2026-12-10T10:00:00', location: 'Unit 4' };
  const v = CL.eventFormValues(ev);
  eq(v, { title: 'Inspection (SAMPLE)', date: '2026-12-10', start: '09:00', endDate: '2026-12-10', end: '10:00', location: 'Unit 4' }, 'the edit form starts from the appointment in local time');
  eq(CL.eventPatch(ev, v, () => 360), { ok: true, patch: {} }, 'nothing changed: an empty patch');
  eq(CL.eventPatch(ev, Object.assign({}, v, { end: '11:00', location: '' }), () => 360).patch, { end_at: '2026-12-10T11:00:00-06:00', location: null }, 'only the end and the cleared place');
  eq(CL.eventPatch(ev, Object.assign({}, v, { start: '12:00' }), () => 0).error, 'The end time has to be after the start time.', 'an inverted time is refused here too');
  // an appointment over several days, or past midnight, keeps its end when only the title changes
  const multi = { id: 'm', summary: 'Conference (SAMPLE)', start_at: '2026-12-10T09:00:00', end_at: '2026-12-12T17:00:00', location: null };
  const mv = CL.eventFormValues(multi);
  eq([mv.date, mv.endDate, mv.end], ['2026-12-10', '2026-12-12', '17:00'], 'the form has the day it ends');
  eq(CL.eventPatch(multi, Object.assign({}, mv, { title: 'Conference (moved room) (SAMPLE)' }), () => 360), { ok: true, patch: { summary: 'Conference (moved room) (SAMPLE)' } }, 'a three-day appointment: a title-only edit sends the title alone');
  const night = { id: 'n', summary: 'Night pour (SAMPLE)', start_at: '2026-12-10T22:00:00', end_at: '2026-12-11T01:00:00', location: null };
  const nv = CL.eventFormValues(night);
  eq(CL.eventPatch(night, Object.assign({}, nv, { title: 'Night concrete pour (SAMPLE)' }), () => 360), { ok: true, patch: { summary: 'Night concrete pour (SAMPLE)' } }, 'an overnight appointment: a title-only edit is accepted and sends the title alone');
  eq(CL.eventPatch(night, Object.assign({}, nv, { end: '02:00' }), () => 360).patch, { end_at: '2026-12-11T02:00:00-06:00' }, 'an overnight end moved keeps its own day');
  eq(CL.eventPatch(multi, Object.assign({}, mv, { endDate: '2026-12-13' }), () => 360).patch, { end_at: '2026-12-13T17:00:00-06:00' }, 'a changed end day is sent');
  eq(CL.eventPatch(ev, Object.assign({}, v, { date: '2026-12-11' }), () => 360).patch, { start_at: '2026-12-11T09:00:00-06:00', end_at: '2026-12-11T10:00:00-06:00' }, 'a one-day appointment moved to another day takes its end with it');
  eq(CL.eventPatch(night, Object.assign({}, nv, { date: '2026-12-09' }), () => 360).patch, { start_at: '2026-12-09T22:00:00-06:00', end_at: '2026-12-10T01:00:00-06:00' }, 'an overnight appointment moved a day earlier takes its end a day earlier (still 3 hours)');
  eq(CL.eventPatch(night, Object.assign({}, nv, { date: '2026-12-12' }), () => 360).patch, { start_at: '2026-12-12T22:00:00-06:00', end_at: '2026-12-13T01:00:00-06:00' }, 'an overnight appointment moved to a later day is accepted and keeps its length');
  eq(CL.eventPatch(multi, Object.assign({}, mv, { date: '2026-12-30' }), () => 360).patch, { start_at: '2026-12-30T09:00:00-06:00', end_at: '2027-01-01T17:00:00-06:00' }, 'a three-day appointment moved across the new year keeps its three days');
  eq(CL.eventPatch(multi, Object.assign({}, mv, { date: '2026-12-11', endDate: '2026-12-14' }), () => 360).patch, { start_at: '2026-12-11T09:00:00-06:00', end_at: '2026-12-14T17:00:00-06:00' }, 'an End day the person changed is kept as typed');
  eq(CL.eventPatch(multi, Object.assign({}, mv, { endDate: '2026-12-09' }), () => 360).error, 'The end time has to be after the start time.', 'an end day before the start is refused');
}

section('A8. words and escaping');
{
  eq(CL.errorWords({ ok: false, status: 0 }), "Couldn't reach Foundation Layer. Check your connection and try again.", 'no answer');
  eq(CL.errorWords({ ok: false, status: 409, data: { detail: 'this event was cancelled, so it can\'t be changed' } }), 'This event was cancelled, so it can\'t be changed.', 'the server\'s own reason, as a sentence');
  eq(CL.errorWords({ ok: false, status: 403, data: { detail: 'only the requester or the Tenant-Owner can act on this draft' } }), 'Not allowed: Only the requester or the Tenant-Owner can act on this draft.', 'a refusal says why');
  eq(CL.errorWords({ ok: false, status: 503, data: { detail: 'calendar event creation is not enabled' } }), 'Not turned on yet: Calendar event creation is not enabled.', 'a switched-off part says so');
  eq(CL.errorWords({ ok: false, status: 503, data: { error: 'database_update_needed' } }), 'This needs a database update that has not been applied yet.', 'a missing database update says so');
  eq(CL.errorWords({ ok: false, status: 422, data: { detail: [{ msg: 'field required' }] } }), 'Some of that was not accepted: Field required.', 'validation details');
  eq(CL.esc('&<>"\''), '&amp;&lt;&gt;&quot;&#39;', 'esc() escapes all five characters');
  const drafts = [{ id: 1, status: 'committed', created_at: '2026-12-01' }, { id: 2, status: 'pending', created_at: '2026-12-03' }, { id: 3, status: 'pending', created_at: '2026-12-02' }, { id: 4, status: 'rejected' }];
  eq(CL.pendingDrafts(drafts).map((d) => d.id), [3, 2], 'only drafts still waiting, oldest first');
  eq(CL.draftFrom({ requested_by: 'u1', source: 'sms' }, { user_id: 'u1', role: 'owner' }), 'Asked for by you, from a text message', 'who asked, in words');
  eq(CL.draftFrom({ requested_by: 'u2', source: null }, { user_id: 'u1', role: 'owner' }), 'Asked for by someone on your team', 'someone else');
  const evs = [{ id: 'a', start_at: '2026-12-10T09:00:00', cancelled: false }, { id: 'b', start_at: '2026-12-01T09:00:00' }, { id: 'c', start_at: '2026-12-05T09:00:00', cancelled: true }, { id: 'd', start_at: '2026-12-04T15:00:00' }];
  eq(CL.upcomingEvents(evs, '2026-12-04').map((e) => e.id), ['d', 'a'], 'appointments from today on, cancelled ones left out, soonest first');
  eq(CL.eventTimeWords({ start_at: '2026-12-10T09:00:00', end_at: '2026-12-10T13:30:00' }), '9:00 AM to 1:30 PM', 'times in words');
}

section('A10. W5-07 (RC-4): Google drafts that were approved but not settled');
{
  const NOWD = new Date('2026-12-04T18:00:00Z');
  const ds = [
    { id: 'f-new', status: 'failed', target: 'google', created_at: '2026-12-03T10:00:00Z' },
    { id: 'c-old', status: 'committing', target: 'google', created_at: '2026-12-02T10:00:00Z', claimed_at: '2026-12-02T10:01:00Z' },
    { id: 'f-ancient', status: 'failed', target: 'google', created_at: '2026-10-01T10:00:00Z' },
    { id: 'p', status: 'pending', target: 'google', created_at: '2026-12-03T09:00:00Z' },
    { id: 'k', status: 'committed', target: 'google', created_at: '2026-12-03T09:00:00Z' },
  ];
  eq(CL.stuckDrafts(ds, NOWD).map((d) => d.id), ['f-new', 'c-old'], 'failed and committing drafts of the last 30 days, newest first; pending, committed and old ones left out');
  ok(CL.stillAdding({ status: 'committing', claimed_at: '2026-12-04T17:55:00Z' }, NOWD), 'a claim under 10 minutes old is still being added');
  ok(!CL.stillAdding({ status: 'committing', claimed_at: '2026-12-04T17:40:00Z' }, NOWD), 'a claim over 10 minutes old is stuck');
  ok(!CL.stillAdding({ status: 'committing' }, NOWD), 'a claim with no time (before database update 079) is stuck');
  const scopesRW = 'openid https://www.googleapis.com/auth/calendar.events';
  eq(CL.googleWriteState(null), 'unknown', 'no status: unknown');
  eq(CL.googleWriteState({ switches: {} }), 'unknown', 'no switch named: unknown');
  eq(CL.googleWriteState({ switches: { calendar_write_enabled: { on: false, declared: true } } }), 'off', 'switch off: off');
  eq(CL.googleWriteState({ switches: { calendar_write_enabled: { on: true } }, google: { connected: false } }), 'not_connected', 'switch on, Google not connected');
  eq(CL.googleWriteState({ switches: { calendar_write_enabled: { on: true } }, google: { connected: true, scopes: 'https://www.googleapis.com/auth/calendar.readonly' } }), 'read_only', 'switch on, read-only grant');
  eq(CL.googleWriteState({ switches: { calendar_write_enabled: { on: true } }, google: { connected: true, scopes: scopesRW } }), 'ready', 'switch on and write granted: ready');
  eq(CL.googleWriteState({ switches: { calendar_write_enabled: { on: true } }, google: null }), 'unknown', 'switch on, Google section unreadable: unknown');
  ok(/not turned on yet/.test(CL.googleDraftWords('off')) && !/not turned on yet/.test(CL.googleDraftWords('ready')) && !/not turned on yet/.test(CL.googleDraftWords('unknown')),
    'only a switch that is off reads "not turned on yet"');
  const me = { user_id: 'u1', role: 'user' };
  ok(CL.canCheckDraft({ status: 'failed', requested_by: 'u1' }, me) && !CL.canCheckDraft({ status: 'failed', requested_by: 'u2' }, me)
    && CL.canCheckDraft({ status: 'failed', requested_by: 'u2' }, { user_id: 'o', role: 'owner' }) && !CL.canCheckDraft({ status: 'pending', requested_by: 'u1' }, me),
    'checking Google is the requester\'s or the owner\'s, for a stuck draft only');
  eq(CL.reconcileWords({ ok: true, status: 200, data: { status: 'committed', outcome: 'found' } }, 'X').settled, 'committed', 'found: committed');
  ok(/Google has no event for X/.test(CL.reconcileWords({ ok: true, status: 200, data: { status: 'failed', outcome: 'not_found' } }, 'X').words), 'not found: said');
  ok(/^Nothing to check/.test(CL.reconcileWords({ ok: false, status: 409, data: { detail: 'nothing to reconcile' } }, 'X').words), '409 nothing to reconcile: plain');
  ok(/^The event for this draft was deleted in Google/.test(CL.reconcileWords({ ok: false, status: 409, data: { detail: 'the event for this draft was deleted in Google, so it was not marked done' } }, 'X').words), 'other 409s: the server\'s reason');
  ok(/^Not checked\. Could not check Google/.test(CL.reconcileWords({ ok: false, status: 502, data: { detail: 'could not check Google: timeout' } }, 'X').words), '502: not checked, with the reason');
  ok(/^Not checked\. Not turned on yet/.test(CL.reconcileWords({ ok: false, status: 503, data: { detail: 'calendar event creation is not enabled' } }, 'X').words), '503: not turned on');
}

section('A9. the API seam');
{
  const calls = [];
  const ctx = vm.createContext({ console, encodeURIComponent, Promise, Date });
  ctx.window = ctx;
  ctx.flApi = { callX: (m, p, b) => { calls.push([m, p, b === undefined ? null : b]); return Promise.resolve({ ok: true, status: 200, data: {} }); } };
  vm.runInContext(CAPI_SRC, ctx);
  const A = ctx.flCalendar;
  A.deadlines(); A.updateDeadline('d/1', { item: 'x' }); A.markDone('d1', '2026-12-04T12:00:00.000Z'); A.reopen('d1');
  A.events(); A.updateEvent('e1', { summary: 'y' }); A.cancelEvent('e1');
  A.pending(); A.propose({ summary: 'z' }); A.approve('p1'); A.reject('p1');
  A.feedStatus(); A.feedMint(); A.feedRevoke();
  A.reconcile('p/1'); A.writeState();
  eq(JSON.parse(JSON.stringify(calls.slice(-2))), [['POST', '/api/calendar/pending/p%2F1/reconcile', null], ['GET', '/api/connections/status', null]],
    'RC-4: reconcile posts to the reconcile route (no body); the write state is a read of the status route');
  calls.length = calls.length - 2;
  eq(JSON.parse(JSON.stringify(calls)), [
    ['GET', '/api/deadlines', null], ['PATCH', '/api/deadlines/d%2F1', { item: 'x' }],
    ['PATCH', '/api/deadlines/d1', { completed_at: '2026-12-04T12:00:00.000Z' }], ['PATCH', '/api/deadlines/d1', { completed_at: null }],
    ['GET', '/api/calendar/events', null], ['PATCH', '/api/calendar/events/e1', { summary: 'y' }], ['POST', '/api/calendar/events/e1/cancel', null],
    ['GET', '/api/calendar/pending', null], ['POST', '/api/calendar/propose', { summary: 'z' }],
    ['POST', '/api/calendar/pending/p1/approve', null], ['POST', '/api/calendar/pending/p1/reject', null],
    ['GET', '/api/calendar/feed', null], ['POST', '/api/calendar/feed', null], ['DELETE', '/api/calendar/feed', null],
  ], 'every action goes to its route with its method; ids are encoded');
  const bare = vm.createContext({ console, encodeURIComponent, Promise });
  bare.window = bare;
  vm.runInContext(CAPI_SRC, bare);
  bare.flCalendar.events().then((r) => eq(r, { ok: false, status: 0, data: null }, 'without the shared API helper: a plain "no answer", never a throw'));
}

// ════════════════════════════════ PART B — the page ════════════════════════════════
function pageScript() {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf('datedItems') >= 0) return m[1]; }
  throw new Error('no page script');
}
function bodyHtml() {
  const m = /<body>([\s\S]*)<\/body>/.exec(HTML);
  return m[1].replace(/<script[\s\S]*?<\/script>/g, '');
}
const PAGE = pageScript();
const NOW = new Date(2026, 11, 4, 12, 0, 0).getTime();
class FixedDate extends Date {
  constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
  static now() { return NOW; }
}

const ME_OWNER = { user_id: 'u-owner', role: 'owner', is_genesis: false, tenant_id: 't1', entity_codes: ['ENT_RIVERGATE'] };
const ME_MEMBER = { user_id: 'u-mem', role: 'user', is_genesis: false, tenant_id: 't1', entity_codes: ['ENT_RIVERGATE'] };
const RECS = [
  { id: 'r1', item: 'Trash out (SAMPLE)', cadence: 'weekly', day: 0, entity_code: 'ENT_RIVERGATE' },
  { id: 'r5', item: 'Water bill (SAMPLE)', cadence: 'monthly', day: 1, entity_code: null },
];
const DEADLINES = [
  { id: 'dl-r1', source_kind: 'recurring', source_id: 'r1', due_date: '2026-12-07', item: 'Trash out (SAMPLE) (next occurrence)', type: 'other', entity_code: 'ENT_RIVERGATE', created_by: 'u-owner', completed_at: null },
  { id: 'dl-r5', source_kind: 'recurring', source_id: 'r5', due_date: '2026-12-01', item: 'Water bill (SAMPLE) (next occurrence)', type: 'other', created_by: 'u-owner', completed_at: null },
  { id: 'dl-ins', source_kind: 'insurance', source_id: 'pol-1', due_date: '2026-12-20', item: 'Rivergate Mutual renewal (SAMPLE)', type: 'insurance', created_by: 'u-owner', completed_at: null },
  { id: 'dl-loan', source_kind: 'admin_record_loan', source_id: 'loan-1', due_date: '2027-02-01', item: 'Loan maturity (SAMPLE)', type: 'loan', created_by: 'u-owner', completed_at: null },
  { id: 'dl-ins-late', source_kind: 'insurance', source_id: 'pol-2', due_date: '2026-12-02', item: 'Flood policy renewal (SAMPLE)', type: 'insurance', created_by: 'u-owner', completed_at: null },
  { id: 'dl-mine', source_kind: null, source_id: null, due_date: '2026-12-10', item: 'File annual report (SAMPLE)', type: 'filing', hard: true, entity_code: 'ENT_RIVERGATE', created_by: 'u-owner', completed_at: null },
  { id: 'dl-late', source_kind: null, source_id: null, due_date: '2026-11-28', item: 'Send W-9 to lender (SAMPLE)', type: 'other', hard: null, created_by: 'u-owner', completed_at: null },
  { id: 'dl-theirs', source_kind: null, source_id: null, due_date: '2026-12-12', item: 'Order appraisal (SAMPLE)', type: 'other', hard: null, entity_code: 'ENT_RIVERGATE', created_by: 'u-mem', completed_at: null },
  { id: 'dl-done', source_kind: null, source_id: null, due_date: '2026-11-30', item: 'Pay HOA dues (SAMPLE)', type: 'other', created_by: 'u-owner', completed_at: '2026-11-29T15:00:00Z' },
];
const EVENTS = [
  { id: 'ev-1', summary: 'Inspector walk-through (SAMPLE)', start_at: '2026-12-08T09:00:00', end_at: '2026-12-08T10:30:00', location: '12 Rivergate Ln', created_by: 'u-mem', cancelled: false },
  { id: 'ev-old', summary: 'Last month (SAMPLE)', start_at: '2026-11-20T09:00:00', end_at: '2026-11-20T10:00:00', created_by: 'u-owner', cancelled: false },
];
const DRAFTS = [
  { id: 'pd-1', status: 'pending', target: 'fl', requested_by: 'u-owner', source: 'chat', created_at: '2026-12-03T10:00:00Z',
    proposed: { summary: 'Meet the plumber (SAMPLE)', start_iso: '2026-12-09T14:00:00', end_iso: '2026-12-09T15:00:00', location: 'Unit 2' } },
  { id: 'pd-g', status: 'pending', target: 'google', requested_by: 'u-owner', source: 'sms', created_at: '2026-12-03T11:00:00Z',
    proposed: { summary: 'Call the lender (SAMPLE)', start_iso: '2026-12-11T10:00:00', end_iso: '2026-12-11T10:30:00' } },
  { id: 'pd-old', status: 'committed', target: 'fl', requested_by: 'u-owner', created_at: '2026-12-01T10:00:00Z',
    proposed: { summary: 'Already approved (SAMPLE)', start_iso: '2026-12-02T10:00:00', end_iso: '2026-12-02T11:00:00' } },
];

async function boot(opts) {
  opts = opts || {};
  const doc = createDocument('<body>' + bodyHtml() + '</body>');
  const calls = [], legacy = [], opened = [], confirms = [], copied = [], posts = [];
  const state = { deadlines: clone(opts.deadlines || DEADLINES), events: clone(opts.events || EVENTS), drafts: clone(opts.drafts || DRAFTS), feed: clone(opts.feed || []) };
  const answer = (status, data) => Promise.resolve({ ok: status >= 200 && status < 300, status, data });
  function route(m, p, body) {
    calls.push([m, p, body === undefined ? null : clone(body)]);
    const o = opts.override && opts.override(m, p, body);
    if (o) return answer(o[0], o[1]);
    let x;
    if (m === 'GET' && p === '/api/calendar/events') return answer(200, clone(state.events));
    if (m === 'GET' && p === '/api/calendar/pending') return answer(200, clone(state.drafts));
    if (m === 'GET' && p === '/api/calendar/feed') return answer(200, clone(state.feed));
    if (m === 'GET' && p === '/api/connections/status') return opts.connStatus === null ? answer(404, { detail: 'Not Found' })
      : answer(200, clone(opts.connStatus || { switches: { calendar_write_enabled: { on: false, declared: true } }, google: { connected: true, scopes: 'https://www.googleapis.com/auth/calendar.readonly' } }));
    if (m === 'POST' && p === '/api/calendar/feed') return answer(201, { url: 'https://api.example.test/api/calendar/feed/tok-SAMPLE.ics', note: 'Save this URL now' });
    if (m === 'DELETE' && p === '/api/calendar/feed') return answer(204, {});
    if ((x = /^\/api\/deadlines\/([^/]+)$/.exec(p)) && m === 'PATCH') {
      const row = state.deadlines.find((d) => d.id === decodeURIComponent(x[1]));
      return answer(200, Object.assign({}, row, body));
    }
    if ((x = /^\/api\/calendar\/events\/([^/]+)$/.exec(p)) && m === 'PATCH') {
      const row = state.events.find((e) => e.id === x[1]);
      return answer(200, Object.assign({}, row, body));
    }
    if ((x = /^\/api\/calendar\/events\/([^/]+)\/cancel$/.exec(p)) && m === 'POST') {
      return answer(200, Object.assign({}, state.events.find((e) => e.id === x[1]), { cancelled: true }));
    }
    if (m === 'POST' && p === '/api/calendar/propose') return answer(201, { id: 'pd-new', status: 'pending', target: body.target, requested_by: (opts.me || ME_OWNER).user_id, source: body.source, created_at: '2026-12-04T18:00:00Z', proposed: { summary: body.summary, start_iso: body.start_iso, end_iso: body.end_iso, location: body.location } });
    if ((x = /^\/api\/calendar\/pending\/([^/]+)\/approve$/.exec(p))) {
      const d = state.drafts.find((y) => y.id === x[1]);
      return answer(200, { pending_id: x[1], status: 'committed', recorded: true, calendar_id: 'fl',
        event: { id: 'ev-from-' + x[1], summary: d.proposed.summary, start_at: d.proposed.start_iso, end_at: d.proposed.end_iso, location: d.proposed.location || null, created_by: 'u-owner', cancelled: false } });
    }
    if ((x = /^\/api\/calendar\/pending\/([^/]+)\/reject$/.exec(p))) return answer(200, { id: x[1], status: 'rejected' });
    return answer(404, { detail: 'not found' });
  }
  const win = {
    document: doc, console: console, Date: FixedDate, encodeURIComponent, Promise,
    confirm: (q) => { confirms.push(q); return opts.confirm === undefined ? true : opts.confirm; },
    location: { origin: 'https://board.example.test' },
    navigator: { clipboard: { writeText: (t) => { copied.push(t); return Promise.resolve(); } } },
    flApi: { authed: () => true, authExpired: () => false, callX: route },
    flMe: { read: () => Promise.resolve(opts.meAnswer || { ok: true, status: 200, data: opts.me || ME_OWNER }) },
    flDeadlines: {
      list: () => { legacy.push('deadlines'); return Promise.resolve(opts.deadlinesNull ? null : clone(state.deadlines)); },
      create: (p) => Promise.resolve(Object.assign({ id: 'dl-new', completed_at: null }, p)),
      del: (id) => { legacy.push('del ' + id); return Promise.resolve({}); },
    },
    flRecurring: { list: () => Promise.resolve(clone(RECS)) },
    flEntities: { list: () => Promise.resolve([{ code: 'ENT_RIVERGATE', name: 'Rivergate Holdings LLC' }]) },
    flProperties: { list: () => Promise.resolve([]) },
    // the old duplicate sources: present, and recording, so a read of them would show
    flInsurance: { list: () => { legacy.push('insurance'); return Promise.resolve([{ id: 'pol-1', carrier: 'Rivergate Mutual', renewal_date: '2026-12-20' }]); } },
    flRecords: { list: (k) => { legacy.push('records ' + k); return Promise.resolve([{ id: 'loan-1', label: 'First Rivergate Bank', details: { maturity_date: '2027-02-01' } }]); } },
  };
  win.window = win;
  win.parent = { postMessage: (msg, origin) => { opened.push(msg); posts.push(origin); } };
  const ctx = vm.createContext(win);
  vm.runInContext(CL_SRC, ctx, { filename: 'fl-calendar-logic.js' });
  vm.runInContext(CAPI_SRC, ctx, { filename: 'fl-api-calendar.js' });
  vm.runInContext(PAGE, ctx, { filename: 'calendar/index.html' });
  await settle();
  const $ = (id) => doc.getElementById(id);
  const rowsOf = (id) => Array.from($(id).querySelectorAll('.cal-row')).map((el) => ({
    el,
    date: el.querySelector('.cal-date') ? el.querySelector('.cal-date').textContent : '',
    name: el.querySelector('.cal-item b').textContent,
    subs: Array.from(el.querySelectorAll('.sub')).map((s) => s.textContent),
    src: (el.querySelector('[data-open]') || el.querySelector('.cal-src') || { textContent: '' }).textContent,
    open: el.querySelector('[data-open]') ? el.querySelector('[data-open]').getAttribute('data-open') : null,
    del: el.querySelector('[data-del]') ? el.querySelector('[data-del]').getAttribute('data-del') : null,
    edit: !!el.querySelector('[data-edit]') || !!el.querySelector('[data-evedit]'),
    done: !!el.querySelector('[data-done]'),
    approve: !!el.querySelector('[data-approve]'),
  }));
  return { doc, win, ctx, calls, legacy, opened, posts, confirms, copied, $, rowsOf,
    upcoming: () => rowsOf('cal-upcoming'), overdue: () => rowsOf('cal-overdue'), done: () => rowsOf('cal-done'), pending: () => rowsOf('cal-pending'),
    text: (id) => $(id).textContent,
    writes: () => calls.filter((c) => c[0] !== 'GET') };
}
const named = (rows, name) => rows.filter((r) => r.name === name);

(async function main() {
  section('B1. one honest list: server rows only, labelled by source');
  {
    const t = await boot();
    eq(t.legacy.filter((x) => x === 'insurance' || /^records/.test(x)), [], 'the screen reads no Insurance list and no Loans records (the duplicate source is gone)');
    const up = t.upcoming();
    eq(up.filter((r) => /renewal/.test(r.name)).map((r) => [r.name, r.date]), [['Rivergate Mutual renewal (SAMPLE)', 'Dec 20, 2026']], 'the insurance renewal is listed once, from the server\'s row');
    eq(up.filter((r) => /Loan maturity|First Rivergate Bank/.test(r.name)).map((r) => r.name), ['Loan maturity (SAMPLE)'], 'the loan maturity is listed once, and the lender name the server hides does not appear');
    ok(t.text('cal-live').indexOf('First Rivergate Bank') < 0, 'the lender name is nowhere on the page');
    eq(named(up, 'Trash out (SAMPLE)').length, 1, 'a recurring item is listed once');
    const ins = named(up, 'Rivergate Mutual renewal (SAMPLE)')[0], loan = named(up, 'Loan maturity (SAMPLE)')[0], rec = named(up, 'Trash out (SAMPLE)')[0];
    eq([ins.src, ins.open], ['From Insurance', 'insurance'], 'the renewal says it comes from Insurance and opens it');
    eq([loan.src, loan.open], ['From a loan record', 'loans-lenders'], 'the maturity says it comes from a loan record and opens Loans');
    eq([rec.src, rec.open], ['From Recurring', 'recurring'], 'the recurring date says it comes from Recurring');
    [ins, loan, rec].forEach((r) => eq([r.del, r.edit, r.done], [null, false, false], r.name + ': no delete, edit or done on a row kept from another record'));
    const mine = named(up, 'File annual report (SAMPLE)')[0], theirs = named(up, 'Order appraisal (SAMPLE)')[0];
    eq([mine.src, mine.del, mine.edit, mine.done, mine.open], ['Added by hand', 'dl-mine', true, true, null], 'my own deadline: added by hand, with edit, mark done and delete');
    eq([theirs.src, theirs.del, theirs.edit, theirs.done], ['Added by hand', null, false, false], 'a teammate\'s deadline: the server lets only its creator change it, so nothing is offered');
    ins.el.querySelector('[data-open]').click();
    eq(t.opened.map((m) => m.layer), ['insurance'], 'the source chip opens the record\'s tile');
    eq(t.posts, ['https://board.example.test'], 'and the message goes to the board\'s own origin, never to "*"');

    const g = await boot({ me: { user_id: 'u-g', role: 'genesis', is_genesis: true } });
    eq(named(g.upcoming(), 'Rivergate Mutual renewal (SAMPLE)')[0].del, 'dl-ins', 'genesis keeps the break-glass delete on a kept row');
    eq(named(g.upcoming(), 'Trash out (SAMPLE)')[0].del, null, 'but not on a recurring item\'s row while the item exists');
    const u = await boot({ meAnswer: { ok: false, status: 404, data: null } });
    eq(named(u.upcoming(), 'Rivergate Mutual renewal (SAMPLE)')[0].del, 'dl-ins', 'when the role cannot be read (route not deployed) the old control stays and the server answers');
  }

  section('B2. OVERDUE, mark done and reopen');
  {
    const t = await boot();
    const od = t.overdue();
    eq(od.map((r) => [r.name, r.date]), [['Send W-9 to lender (SAMPLE)', 'Nov 28, 2026'], ['Flood policy renewal (SAMPLE)', 'Dec 2, 2026']], 'overdue lists late rows in date order');
    ok(/6 days late/.test(od[0].subs[0]) && /2 days late/.test(od[1].subs[0]), 'with how late each one is');
    ok(od[0].done && od[0].edit && !od[1].done && od[1].open === 'insurance', 'my late row can be marked done; the late renewal points to Insurance instead');
    ok(!od.some((r) => /Water bill/.test(r.name)), 'a passed recurring date is not called overdue');
    ok(/Was due Dec 1, 2026/.test(t.text('cal-repeating')), 'the Repeating list says "Was due ..." for it');
    ok(/OVERDUE<\/div><div class="rv">2</.test(t.$('cal-kpis').innerHTML), 'the OVERDUE count is 2');
    eq(t.done().map((r) => [r.name, r.subs[0]]), [['Pay HOA dues (SAMPLE)', 'Done Nov 29, 2026']], 'Done lists the finished row');
    ok(!named(t.upcoming(), 'Pay HOA dues (SAMPLE)').length && !named(t.overdue(), 'Pay HOA dues (SAMPLE)').length, 'a done row is not upcoming or overdue');

    od[0].el.querySelector('[data-done]').click();
    await settle();
    const w = t.writes();
    eq(w.length, 1, 'one request');
    eq([w[0][0], w[0][1], Object.keys(w[0][2])], ['PATCH', '/api/deadlines/dl-late', ['completed_at']], 'mark done sends only completed_at');
    ok(w[0][2].completed_at === new FixedDate().toISOString(), 'the time it was done (' + w[0][2].completed_at + ')');
    ok(!named(t.overdue(), 'Send W-9 to lender (SAMPLE)').length && named(t.done(), 'Send W-9 to lender (SAMPLE)').length === 1, 'it moves from Overdue to Done');
    ok(/Marked done: Send W-9 to lender/.test(t.text('cal-row-msg')), 'and says so');
    named(t.done(), 'Send W-9 to lender (SAMPLE)')[0].el.querySelector('[data-reopen]').click();
    await settle();
    eq(t.writes()[1], ['PATCH', '/api/deadlines/dl-late', { completed_at: null }], 'reopen sends completed_at null');
    ok(named(t.overdue(), 'Send W-9 to lender (SAMPLE)').length === 1, 'and it is overdue again');

    const r = await boot({ override: (m, p) => (m === 'PATCH' ? [409, { detail: 'this date is maintained from its insurance policy and updates itself, so it can\'t be changed here; change the renewal date on the policy in Insurance' }] : null) });
    r.overdue()[0].el.querySelector('[data-done]').click();
    await settle();
    ok(/Not marked done\. This date is maintained from its insurance policy/.test(r.text('cal-row-msg')), 'a refusal says why in the server\'s words');
    ok(r.overdue().length === 2, 'and nothing moves');
  }

  section('B3. inline edit of a person\'s own deadline');
  {
    const t = await boot();
    named(t.upcoming(), 'File annual report (SAMPLE)')[0].el.querySelector('[data-edit]').click();
    await settle();
    ok(t.$('ed_item') && t.$('ed_item').value === 'File annual report (SAMPLE)' && t.$('ed_due').value === '2026-12-10', 'the form opens under the row with its values');
    ok(t.$('ed_hard').checked === true && t.$('ed_type').value === 'filing', 'hard and type follow the row');
    t.doc.querySelector('[data-edsave]').click();
    await settle();
    eq(t.writes(), [], 'saving with nothing changed sends nothing');
    ok(/Nothing changed/.test(t.text('cal-row-msg')) && !t.$('ed_item'), 'says so and closes');
    named(t.upcoming(), 'File annual report (SAMPLE)')[0].el.querySelector('[data-edit]').click();
    await settle();
    t.$('ed_item').value = 'File annual report <b>now</b> (SAMPLE)';
    t.$('ed_due').value = '2026-12-11';
    t.doc.querySelector('[data-edsave]').click();
    await settle();
    eq(t.writes(), [['PATCH', '/api/deadlines/dl-mine', { item: 'File annual report <b>now</b> (SAMPLE)', due_date: '2026-12-11' }]], 'only the changed fields are sent');
    const row = named(t.upcoming(), 'File annual report <b>now</b> (SAMPLE)')[0];
    ok(row && row.date === 'Dec 11, 2026', 'the row shows the saved name and date');
    ok(t.$('cal-upcoming').querySelector('b b') === null, 'markup in a name is shown as text');
    named(t.upcoming(), 'File annual report <b>now</b> (SAMPLE)')[0].el.querySelector('[data-edit]').click();
    await settle();
    t.$('ed_item').value = '  ';
    t.doc.querySelector('[data-edsave]').click();
    await settle();
    ok(/The item needs a name/.test(t.text('ed-msg')) && t.writes().length === 1, 'a blank name is refused before any request');

    const r = await boot({ override: (m) => (m === 'PATCH' ? [403, { detail: 'only the deadline\'s creator or an admin can edit it' }] : null) });
    named(r.upcoming(), 'File annual report (SAMPLE)')[0].el.querySelector('[data-edit]').click();
    await settle();
    r.$('ed_item').value = 'Changed (SAMPLE)';
    r.doc.querySelector('[data-edsave]').click();
    await settle();
    ok(/Not saved\. Not allowed: Only the deadline's creator or an admin can edit it\./.test(r.text('ed-msg')), 'a refused edit says why and keeps the form open');
  }

  section('B4. FL appointments');
  {
    const t = await boot();
    const ap = named(t.upcoming(), 'Inspector walk-through (SAMPLE)')[0];
    eq([ap.date, ap.src, ap.subs[0]], ['Dec 8, 2026', 'Appointment', 'Appointment · 9:00 AM to 10:30 AM · 12 Rivergate Ln'], 'an approved appointment is listed with its time and place');
    ok(ap.edit && !ap.del, 'the owner may edit it (and nothing deletes it: it is cancelled instead)');
    ok(!named(t.upcoming(), 'Last month (SAMPLE)').length, 'a past appointment is not upcoming');
    ap.el.querySelector('[data-evedit]').click();
    await settle();
    eq([t.$('ev_title').value, t.$('ev_date').value, t.$('ev_start').value, t.$('ev_end').value], ['Inspector walk-through (SAMPLE)', '2026-12-08', '09:00', '10:30'], 'the edit form starts from the appointment');
    t.$('ev_end').value = '11:00';
    t.doc.querySelector('[data-evsave]').click();
    await settle();
    const w = t.writes();
    eq([w[0][0], w[0][1], Object.keys(w[0][2])], ['PATCH', '/api/calendar/events/ev-1', ['end_at']], 'only the new end time is sent');
    ok(/^2026-12-08T11:00:00[+-]\d\d:\d\d$/.test(w[0][2].end_at), 'as a local time with its offset (' + w[0][2].end_at + ')');
    ok(/Appointment · 9:00 AM to 11:00 AM/.test(named(t.upcoming(), 'Inspector walk-through (SAMPLE)')[0].subs[0]), 'the list shows the new time');
    named(t.upcoming(), 'Inspector walk-through (SAMPLE)')[0].el.querySelector('[data-evedit]').click();
    await settle();
    t.doc.querySelector('[data-evcancel]').click();
    await settle();
    eq(t.writes()[1], ['POST', '/api/calendar/events/ev-1/cancel', null], 'cancel goes to the cancel route');
    ok(/Cancel "Inspector walk-through/.test(t.confirms[t.confirms.length - 1]), 'after asking first');
    ok(!named(t.upcoming(), 'Inspector walk-through (SAMPLE)').length, 'and it leaves the list');

    const mt = await boot({ events: [{ id: 'ev-m', summary: 'Trade show (SAMPLE)', start_at: '2026-12-10T09:00:00', end_at: '2026-12-12T17:00:00', created_by: 'u-owner', cancelled: false }] });
    named(mt.upcoming(), 'Trade show (SAMPLE)')[0].el.querySelector('[data-evedit]').click();
    await settle();
    eq(mt.$('ev_enddate').value, '2026-12-12', 'the edit form shows the day a several-day appointment ends');
    mt.$('ev_title').value = 'Trade show, hall B (SAMPLE)';
    mt.doc.querySelector('[data-evsave]').click();
    await settle();
    eq(mt.writes(), [['PATCH', '/api/calendar/events/ev-m', { summary: 'Trade show, hall B (SAMPLE)' }]], 'a title-only edit of a three-day appointment sends the title alone (its end is not cut to the first day)');

    const m = await boot({ me: { user_id: 'u-x', role: 'user', is_genesis: false } });
    ok(!named(m.upcoming(), 'Inspector walk-through (SAMPLE)')[0].edit, 'someone who neither added it nor owns the account gets no edit');
  }

  section('B5. WAITING FOR YOUR OK');
  {
    const t = await boot();
    const pd = t.pending();
    eq(pd.map((r) => r.name), ['Meet the plumber (SAMPLE)', 'Call the lender (SAMPLE)'], 'only drafts still waiting, oldest first');
    ok(pd[0].subs[0] === 'Wednesday, Dec 9, 2026, 2:00 PM to 3:00 PM · Unit 2' && pd[0].subs[1] === 'Asked for by you, from a chat with TARS', 'each says when, where and who asked (' + JSON.stringify(pd[0].subs) + ')');
    ok(/not turned on yet/.test(pd[1].subs.join(' ')), 'a draft meant for Google says that part is not turned on yet');
    ok(/WAITING<\/div><div class="rv">2</.test(t.$('cal-kpis').innerHTML), 'the WAITING count is 2');
    ok(!named(t.upcoming(), 'Meet the plumber (SAMPLE)').length, 'a waiting draft is not on the calendar');
    pd[0].el.querySelector('[data-approve]').click();
    await settle();
    eq(t.writes(), [['POST', '/api/calendar/pending/pd-1/approve', null]], 'approve goes to the approve route');
    eq(t.pending().map((r) => r.name), ['Call the lender (SAMPLE)'], 'the draft leaves the card');
    ok(named(t.upcoming(), 'Meet the plumber (SAMPLE)').length === 1, 'and the appointment is on the calendar');
    ok(/Approved: Meet the plumber \(SAMPLE\)\. It is on the calendar now\./.test(t.text('cal-pending-msg')), 'it says so');
    t.pending()[0].el.querySelector('[data-reject]').click();
    await settle();
    eq(t.writes()[1], ['POST', '/api/calendar/pending/pd-g/reject', null], 'turn down goes to the reject route');
    ok(/Turn down "Call the lender/.test(t.confirms[0]), 'after asking first');
    ok(/Nothing is waiting for your OK/.test(t.text('cal-pending')), 'the card is empty and says so');

    const n = await boot({ confirm: false });
    n.pending()[0].el.querySelector('[data-reject]').click();
    await settle();
    eq(n.writes(), [], 'saying no to the question sends nothing');

    const g = await boot({ override: (m, p) => (/approve$/.test(p) ? [503, { detail: 'calendar event creation is not enabled' }] : null) });
    g.pending()[1].el.querySelector('[data-approve]').click();
    await settle();
    ok(/Not approved\. Not turned on yet: Calendar event creation is not enabled\./.test(g.text('cal-pending-msg')), 'approving a Google draft while that switch is off says it is not turned on yet');
    eq(g.pending().length, 2, 'and the draft stays');

    const m = await boot({ me: { user_id: 'u-x', role: 'user', is_genesis: false } });
    ok(m.pending().every((r) => !r.approve) && /Waiting for the person who asked for it, or the owner/.test(m.text('cal-pending')), 'someone else\'s draft has no buttons and says who can act');
  }

  section('B5b. W5-07 (RC-4): Google drafts follow the switch and the grant; stuck drafts can be checked');
  {
    const RW = { switches: { calendar_write_enabled: { on: true, declared: true } }, google: { connected: true, scopes: 'https://www.googleapis.com/auth/calendar.events' } };
    let t = await boot({ connStatus: RW });
    let g = t.pending()[1].subs.join(' ');
    ok(!/not turned on yet/.test(g) && /Approving it adds it to your Google Calendar\./.test(g), 'switch on and write granted: no "not turned on" line (' + g + ')');
    t = await boot({ connStatus: Object.assign({}, RW, { google: { connected: true, scopes: 'https://www.googleapis.com/auth/calendar.readonly' } }) });
    ok(/only given read access/.test(t.pending()[1].subs.join(' ')), 'switch on, read-only grant: says so');
    t = await boot({ connStatus: null });
    g = t.pending()[1].subs.join(' ');
    ok(!/not turned on yet/.test(g) && /works only once calendar writing is turned on and allowed/.test(g), 'status not readable: neutral words, never "off" (' + g + ')');
    ok(t.calls.some((c) => c[0] === 'GET' && c[1] === '/api/connections/status'), 'the tile reads the status route');

    const STUCK = DRAFTS.concat([
      { id: 'pd-fail', status: 'failed', target: 'google', requested_by: 'u-owner', created_at: '2026-12-03T12:00:00Z',
        proposed: { summary: 'Roof estimate (SAMPLE)', start_iso: '2026-12-12T10:00:00', end_iso: '2026-12-12T11:00:00' } },
      { id: 'pd-stuck', status: 'committing', target: 'google', requested_by: 'u-mem', created_at: '2026-12-02T12:00:00Z', claimed_at: '2026-12-02T12:00:05Z',
        proposed: { summary: 'Gutter cleaning (SAMPLE)', start_iso: '2026-12-13T10:00:00', end_iso: '2026-12-13T11:00:00' } },
      { id: 'pd-now', status: 'committing', target: 'google', requested_by: 'u-owner', created_at: '2026-12-04T17:50:00Z', claimed_at: new Date(NOW - 60000).toISOString(),
        proposed: { summary: 'Being added (SAMPLE)', start_iso: '2026-12-14T10:00:00', end_iso: '2026-12-14T11:00:00' } },
      { id: 'pd-flfail', status: 'failed', target: 'fl', requested_by: 'u-owner', created_at: '2026-12-01T12:00:00Z',
        proposed: { summary: 'FL failed (SAMPLE)', start_iso: '2026-12-15T10:00:00', end_iso: '2026-12-15T11:00:00' } },
      { id: 'pd-ancient', status: 'failed', target: 'google', requested_by: 'u-owner', created_at: '2026-09-01T12:00:00Z',
        proposed: { summary: 'Long ago (SAMPLE)', start_iso: '2026-09-02T10:00:00', end_iso: '2026-09-02T11:00:00' } },
    ]);
    const stuckRows = (b) => Array.from(b.$('cal-pending').querySelectorAll('.cal-stuck')).map((el) => ({
      el, name: el.querySelector('.cal-item b').textContent, text: el.textContent, check: el.querySelector('[data-reconcile]') }));
    let reconcileAnswer = [200, { pending_id: 'pd-fail', status: 'committed', outcome: 'found' }];
    const over = (m, p) => (/\/reconcile$/.test(p) ? reconcileAnswer : null);
    t = await boot({ drafts: STUCK, connStatus: RW, override: over });
    eq(t.pending().filter((r) => !r.el.classList.contains('cal-stuck')).map((r) => r.name), ['Meet the plumber (SAMPLE)', 'Call the lender (SAMPLE)'], 'waiting drafts are unchanged');
    let sr = stuckRows(t);
    eq(sr.map((r) => r.name), ['Being added (SAMPLE)', 'Roof estimate (SAMPLE)', 'Gutter cleaning (SAMPLE)', 'FL failed (SAMPLE)'], 'failed and stuck drafts no longer disappear (newest first; a months-old one is left out)');
    ok(/NEEDS CHECKING/.test(t.text('cal-pending')), 'under their own heading');
    ok(!!sr[1].check && !!sr[2].check, 'a parked failed and a stuck committing Google draft each offer Check Google');
    ok(!sr[0].check && /being added right now/.test(sr[0].text), 'a claim still in flight offers no check yet');
    ok(!sr[3].check && /could not be confirmed that it was added/.test(sr[3].text), 'an FL draft that failed has no Google check, and plain words');
    ok(/WAITING<\/div><div class="rv">2</.test(t.$('cal-kpis').innerHTML), 'the WAITING count still counts only drafts waiting for an OK');
    sr[1].check.click(); await settle();
    eq(t.writes(), [['POST', '/api/calendar/pending/pd-fail/reconcile', null]], 'Check Google posts to the reconcile route, no body, and nothing else');
    ok(/Found in Google: Roof estimate \(SAMPLE\)\. It is marked as added\./.test(t.text('cal-pending-msg')), 'found: said');
    ok(!stuckRows(t).some((r) => r.name === 'Roof estimate (SAMPLE)'), 'and it leaves NEEDS CHECKING');

    reconcileAnswer = [200, { pending_id: 'pd-stuck', status: 'failed', outcome: 'not_found', message: 'x' }];
    stuckRows(t).filter((r) => r.name === 'Gutter cleaning (SAMPLE)')[0].check.click(); await settle();
    ok(/Google has no event for Gutter cleaning \(SAMPLE\), so nothing was created\. Propose it again/.test(t.text('cal-pending-msg')), 'not found: said');
    const gut = stuckRows(t).filter((r) => r.name === 'Gutter cleaning (SAMPLE)')[0];
    ok(gut && !gut.check && /Propose it again/.test(gut.text), 'and its row says so, with no second check offered');

    for (const [ans, re] of [
      [[409, { detail: 'the event for this draft was deleted in Google, so it was not marked done. The draft is closed as failed; propose the event again if you still want it' }], /^The event for this draft was deleted in Google/],
      [[409, { detail: 'nothing to reconcile' }], /^Nothing to check/],
      [[502, { detail: 'could not check Google: timeout' }], /^Not checked\. Could not check Google: timeout\./],
      [[503, { detail: 'calendar event creation is not enabled' }], /^Not checked\. Not turned on yet/],
    ]) {
      reconcileAnswer = ans;
      const b = await boot({ drafts: STUCK, connStatus: RW, override: over });
      stuckRows(b).filter((r) => r.name === 'Roof estimate (SAMPLE)')[0].check.click(); await settle();
      ok(re.test(b.text('cal-pending-msg')), 'reconcile ' + ans[0] + ' reads ' + re + ' (got ' + JSON.stringify(b.text('cal-pending-msg')) + ')');
      ok(stuckRows(b).some((r) => r.name === 'Roof estimate (SAMPLE)'), 'reconcile ' + ans[0] + ': the draft stays under NEEDS CHECKING');
    }

    const mem = await boot({ drafts: STUCK, connStatus: RW, me: { user_id: 'u-x', role: 'user', is_genesis: false } });
    ok(stuckRows(mem).every((r) => !r.check), 'someone else\'s stuck draft offers no check');

    // a 502 on a Google approve may park the draft 'failed': the list is read again so it moves to NEEDS CHECKING
    let parked = false;
    const ap = await boot({ connStatus: RW, override: (m, p) => {
      if (/pd-g\/approve$/.test(p)) { parked = true; return [502, { detail: 'could not confirm the event was created' }]; }
      if (m === 'GET' && p === '/api/calendar/pending' && parked) return [200, DRAFTS.map((d) => (d.id === 'pd-g' ? Object.assign({}, d, { status: 'failed' }) : d))];
      return null;
    } });
    ap.pending()[1].el.querySelector('[data-approve]').click(); await settle();
    ok(/^Not approved\./.test(ap.text('cal-pending-msg')), 'the 502 is said');
    ok(stuckRows(ap).some((r) => r.name === 'Call the lender (SAMPLE)' && r.check), 'and the parked draft now sits under NEEDS CHECKING with Check Google');
  }

  section('B6. Add appointment: propose, then approve');
  {
    const t = await boot();
    t.$('ap_title').value = 'Roof estimate (SAMPLE)';
    t.$('ap_date').value = '2026-12-14';
    t.$('ap_start').value = '15:00';
    t.$('ap_end').value = '14:00';
    t.$('ap-savebtn').click();
    await settle();
    ok(/The end time has to be after the start time/.test(t.text('ap-msg')) && t.writes().length === 0, 'an inverted time is refused before any request');
    t.$('ap_end').value = '16:00';
    t.$('ap_location').value = '40 Rivergate Ct';
    t.$('ap-savebtn').click();
    await settle();
    const w = t.writes();
    eq(w.map((c) => [c[0], c[1]]), [['POST', '/api/calendar/propose']], 'one request, to propose: nothing is written to the calendar');
    const b = w[0][2];
    eq([b.summary, b.target, b.source, b.location], ['Roof estimate (SAMPLE)', 'fl', 'calendar', '40 Rivergate Ct'], 'a draft for FL\'s own calendar');
    ok(/^2026-12-14T15:00:00[+-]\d\d:\d\d$/.test(b.start_iso) && /^2026-12-14T16:00:00[+-]\d\d:\d\d$/.test(b.end_iso), 'local times with this device\'s offset');
    ok(named(t.pending(), 'Roof estimate (SAMPLE)').length === 1 && !named(t.upcoming(), 'Roof estimate (SAMPLE)').length, 'it waits for an OK and is not on the calendar yet');
    ok(/Waiting for your OK: Roof estimate \(SAMPLE\) on Monday, Dec 14, 2026/.test(t.text('ap-msg')), 'the message names the day in words (Monday, counted the server\'s way)');
    eq(t.$('ap_title').value, '', 'the form clears');

    // the waiting list did not load: proposing does not pretend the list is now complete
    const e = await boot({ override: (m, p) => (m === 'GET' && p === '/api/calendar/pending' ? [500, { detail: 'boom' }] : null) });
    e.$('ap_title').value = 'Gutter quote (SAMPLE)';
    e.$('ap_date').value = '2026-12-15';
    e.$('ap_start').value = '09:00';
    e.$('ap_end').value = '10:00';
    e.$('ap-savebtn').click();
    await settle();
    eq(e.writes().map((c) => [c[0], c[1]]), [['POST', '/api/calendar/propose']], 'the draft is still sent');
    ok(/could not be loaded right now/.test(e.text('cal-pending')) && !named(e.pending(), 'Gutter quote (SAMPLE)').length, 'the waiting card keeps saying it could not be loaded, and does not list the new draft alone as if complete');
    ok(/WAITING<\/div><div class="rv">—</.test(e.$('cal-kpis').innerHTML), 'the WAITING count stays a dash');
    ok(/Waiting for your OK: Gutter quote \(SAMPLE\)/.test(e.text('ap-msg')), 'the message under the form says it was sent');
  }

  section('B7. Subscribe in your phone');
  {
    const t = await boot();
    ok(t.calls.some((c) => c[0] === 'GET' && c[1] === '/api/calendar/feed'), 'the owner\'s screen reads the link status');
    ok(/There is no phone link yet/.test(t.text('cal-feed')), 'no link yet');
    t.doc.querySelector('[data-feedmint]').click();
    await settle();
    eq(t.writes(), [['POST', '/api/calendar/feed', null]], 'make a link');
    eq(t.confirms, [], 'the first link needs no warning (nothing stops working)');
    ok(t.$('feed-url') && t.$('feed-url').value === 'https://api.example.test/api/calendar/feed/tok-SAMPLE.ics', 'the link is shown');
    ok(/shown only this once/.test(t.text('cal-feed')) && /Your phone link is on/.test(t.text('cal-feed')), 'once, and the link is on');
    t.doc.querySelector('[data-feedcopy]').click();
    await settle();
    eq(t.copied, ['https://api.example.test/api/calendar/feed/tok-SAMPLE.ics'], 'copy puts it on the clipboard');
    ok(/Copied/.test(t.text('feed-msg')), 'and says so');
    t.doc.querySelector('[data-feedmint]').click();
    await settle();
    ok(/The old link stops working/.test(t.confirms[0]), 'a new link while one is on warns that the old one stops working');
    t.doc.querySelector('[data-feedrevoke]').click();
    await settle();
    eq(t.writes()[t.writes().length - 1], ['DELETE', '/api/calendar/feed', null], 'turn it off');
    ok(!t.$('feed-url') && /There is no phone link yet/.test(t.text('cal-feed')), 'the link is gone from the page');

    const on = await boot({ feed: [{ id: 'f1', label: 'business-calendar', active: true, created_at: '2026-12-01T10:00:00Z', revoked_at: null }] });
    ok(/Your phone link is on\. It was made on Dec 1, 2026\./.test(on.text('cal-feed')) && !on.$('feed-url'), 'an existing link: on, when it was made, and never shown again');

    const m = await boot({ me: ME_MEMBER });
    ok(!m.calls.some((c) => c[1] === '/api/calendar/feed'), 'a member\'s screen does not ask');
    ok(/Only the account owner can make the phone link/.test(m.text('cal-feed')) && !m.doc.querySelector('[data-feedmint]'), 'and says only the owner can make it');
    const f = await boot({ override: (mm, p) => (p === '/api/calendar/feed' ? [403, { detail: 'only a Tenant-Owner can manage the calendar feed' }] : null), meAnswer: { ok: false, status: 0, data: null } });
    ok(/Only the account owner can make the phone link/.test(f.text('cal-feed')), 'a server refusal reads the same way');
  }

  section('B8. a part that cannot load says so');
  {
    const t = await boot({ override: (m, p) => (m === 'GET' && p.indexOf('/api/calendar/') === 0 ? [500, { detail: 'boom' }] : null) });
    ok(/Your appointments could not be loaded right now/.test(t.text('cal-upcoming')), 'appointments that cannot load are said to be missing');
    ok(/could not be loaded right now/.test(t.text('cal-pending')) && !/Nothing is waiting/.test(t.text('cal-pending')), 'the waiting card never claims nothing is waiting');
    ok(/could not be loaded right now/.test(t.text('cal-feed')), 'the phone link\'s status says it could not load');
    ok(/WAITING<\/div><div class="rv">—</.test(t.$('cal-kpis').innerHTML), 'the WAITING count is a dash, not a zero');
    const d = await boot({ deadlinesNull: true });
    ok(/Your deadlines could not be loaded right now/.test(d.text('cal-overdue')) && !/Nothing is overdue/.test(d.text('cal-overdue')), 'overdue never claims nothing is overdue when the deadlines did not load');
  }

  section('B8b. a passed recurring row whose item is gone');
  {
    const orphan = { id: 'dl-orph', source_kind: 'recurring', source_id: 'gone', due_date: '2026-01-01', item: 'Old pest control (SAMPLE) (next occurrence)', type: 'other', created_by: 'u-owner', completed_at: null };
    const g = await boot({ me: { user_id: 'u-g', role: 'genesis', is_genesis: true }, deadlines: DEADLINES.concat([orphan]) });
    const rp = g.rowsOf('cal-repeating').filter((r) => r.name === 'Old pest control (SAMPLE)');
    eq(rp.length, 1, 'it is listed under Repeating');
    eq(rp[0].del, 'dl-orph', 'with the break-glass delete for genesis');
    ok(/no longer in Recurring/.test(rp[0].subs.join(' ')) && /Jan 1, 2026/.test(rp[0].subs.join(' ')), 'saying its item is gone and when it was due (' + JSON.stringify(rp[0].subs) + ')');
    ok(!g.rowsOf('cal-repeating').some((r) => r.del && r.name !== 'Old pest control (SAMPLE)'), 'no other Repeating row gets a delete');
    rp[0].el.querySelector('[data-del]').click();
    await settle();
    ok(g.legacy.indexOf('del dl-orph') >= 0 && !g.rowsOf('cal-repeating').some((r) => r.name === 'Old pest control (SAMPLE)'), 'delete removes it');
    const o = await boot({ deadlines: DEADLINES.concat([orphan]) });
    const ro = o.rowsOf('cal-repeating').filter((r) => r.name === 'Old pest control (SAMPLE)');
    ok(ro.length === 1 && !ro[0].del, 'the owner sees it too, with no delete (only genesis may)');
  }

  section('B9. source');
  {
    ok(!/flInsurance|flRecords|maturity_date|renewal_date|POLICIES|LOANS/.test(PAGE), 'the page reads no Insurance list or Loans records');
    ok(!/postMessage\([^)]*'\*'\)/.test(PAGE) && /postMessage\(\{type:'tcc:open-layer', layer:id\}, window\.location\.origin\)/.test(PAGE), 'flOpen posts to its own origin');
    const banner = /<div class="preview-banner">([\s\S]*?)<\/div>/.exec(HTML)[1];
    ok(!/\/api\/|<code>/.test(banner), 'the banner uses plain words, no route names');
    ok(!/\/api\//.test(bodyHtml()), 'no route names anywhere on the page');
    ok(!/onclick=|onchange=/.test(HTML), 'no inline handlers');
    eq((PAGE.match(/getDay\(/g) || []).length, 1, 'the page counts weekdays nowhere but the month grid\'s columns');
    // the integrator stamps ?v= once per wave, so pin the stamped form, not one wave's token
    ok(/fl-calendar-logic\.js\?v=\d{8}[a-z]"/.test(HTML) && /fl-api-calendar\.js\?v=\d{8}[a-z]"/.test(HTML), 'both shared files are loaded');
    ok(HTML.indexOf('fl-calendar-logic.js') < HTML.indexOf('datedItems') && HTML.indexOf('fl-api-calendar.js') < HTML.indexOf('datedItems'), 'before the page script');
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    ok(sw.indexOf("'./shared/fl-calendar-logic.js'") >= 0 && sw.indexOf("'./shared/fl-api-calendar.js'") >= 0, 'both are precached for offline use');
    // RB-4: structural, so no identifying word is written into this public test (the words themselves are
    // checked from the private list in tests/w1_14_identity_purge.test.js, which scans this page)
    // Known limit (NP-1): a bare acronym or a suffix-less bank brand passes NAMED; only that word check
    // sees them, and CI runs it once the FL_PURGE_WORDS secret is set (see the w1_14 header).
    const NAMED = /\b[A-Z][A-Za-z]+ (?:LLC|Inc|Bank|Credit Union)\b/;
    ok(NAMED.test('pay Example Bank') && NAMED.test('Example Holdings LLC'), 'the company-name check can fail');
    ok(!NAMED.test(HTML), 'no company or bank name in the page');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
