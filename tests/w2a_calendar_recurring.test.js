'use strict';
/* Wave 2a integration (W2-15 follow-up) — the Calendar screen shows recurring dates from the SERVER.
   The screen used to work each recurring item's next date out itself, counting weekdays the JavaScript
   way (getDay(), 0 = Sunday) while the server and the Recurring screen count 0 = Monday: a weekly
   "day 0" item showed on Sunday here and on Monday there, and the server's own calendar row for the
   item was listed a second time as an ordinary deadline. The screen now reads the server's calendar
   rows (GET /api/deadlines, source_kind 'recurring') and does no date arithmetic for recurring items.

   Plain node, no dependencies: the page's own inline script runs in the test document
   (tests/mini_dom.js) against fake API helpers, with the clock held at Friday 4 December 2026.
   Nothing reaches a network. Made-up data only (the fictitious "Rivergate" set).
   Run:  node tests/w2a_calendar_recurring.test.js   (exit code 1 on failure)

   What it proves:
     1. a recurring item is listed ONCE, on the server's date (weekly day 0 = Monday 7 Dec, never
        Sunday 6 Dec; a monthly "31st" on the 28th the server uses; a yearly item on the server's date)
     2. no date is invented: an item with no server row, or an old one, has no date and says why
     3. the Repeating list uses the Recurring screen's words and the same dates as its NEXT column
     4. a server row whose item is not in the Recurring list keeps its delete control, and a refused
        delete of a machine-kept date says why in plain words
     5. when the deadlines cannot be read the screen says so and shows no recurring dates
     6. when the recurring items cannot be read the screen says so (never "No recurring items yet")
     7. the month grid puts the item on the same day as the list
     8. source: nextDue() is gone, getDay() is used for the grid's columns only, no inline handlers
        carry data, and esc() escapes all five characters */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'layers', 'calendar', 'artifact', 'index.html'), 'utf8');
const RL = require(path.join(ROOT, 'layers', 'recurring', 'artifact', 'recurring-logic.js'));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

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

// The clock: Friday 4 December 2026, local noon (so the local date is the 4th in any time zone).
const NOW = new Date(2026, 11, 4, 12, 0, 0).getTime();
class FixedDate extends Date {
  constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
  static now() { return NOW; }
}

const RECS = [
  { id: 'r1', item: 'Trash out (SAMPLE)', cadence: 'weekly', day: 0, entity_code: 'ENT_RIVERGATE', hard: true, autopay: null },
  { id: 'r2', item: 'Mortgage draft (SAMPLE)', cadence: 'monthly', day: 31, entity_code: null, hard: null, autopay: true },
  { id: 'r3', item: 'Franchise tax (SAMPLE)', cadence: 'annual', day: 15, entity_code: null },
  { id: 'r4', item: 'Pest control (SAMPLE)', cadence: 'quarterly', day: 5, entity_code: null },
  { id: 'r5', item: 'Water bill (SAMPLE)', cadence: 'monthly', day: 1, entity_code: null },
  { id: 'r6', item: 'Someday list (SAMPLE)', cadence: null, day: null, entity_code: null },
  { id: 'r7', item: '<img src=x onerror=alert(1)>', cadence: 'weekly', day: 6, entity_code: null },
  { id: 'r8', item: 'Payroll run (SAMPLE)', cadence: 'weekly', day: 4, entity_code: null },
];
// What the server answers on GET /api/deadlines: its own rows for the recurring items, a deadline
// typed by a person, a recurring row whose item is gone, and a row kept from an insurance policy.
const DEADLINES = [
  { id: 'dl-r1', source_kind: 'recurring', source_id: 'r1', due_date: '2026-12-07', item: 'Trash out (SAMPLE) (next occurrence)', type: 'other', hard: null, entity_code: 'ENT_RIVERGATE' },
  { id: 'dl-r2', source_kind: 'recurring', source_id: 'r2', due_date: '2026-12-28', item: 'Mortgage draft (SAMPLE) (next occurrence)', type: 'other', hard: null },
  { id: 'dl-r3', source_kind: 'recurring', source_id: 'r3', due_date: '2027-03-15', item: 'Franchise tax (SAMPLE) (next occurrence)', type: 'tax', hard: null },
  { id: 'dl-r5', source_kind: 'recurring', source_id: 'r5', due_date: '2026-12-01', item: 'Water bill (SAMPLE) (next occurrence)', type: 'other', hard: null },
  { id: 'dl-r7', source_kind: 'recurring', source_id: 'r7', due_date: '2026-12-06', item: '<img src=x onerror=alert(1)> (next occurrence)', type: 'other', hard: null },
  { id: 'dl-r8', source_kind: 'recurring', source_id: 'r8', due_date: '2026-12-04', item: 'Payroll run (SAMPLE) (next occurrence)', type: 'other', hard: null },
  { id: 'dl-1', source_kind: null, source_id: null, due_date: '2026-12-10', item: 'File annual report (SAMPLE)', type: 'filing', hard: true, entity_code: 'ENT_RIVERGATE' },
  { id: 'dl-gone', source_kind: 'recurring', source_id: 'r-gone', due_date: '2026-12-09', item: 'Old sweep (SAMPLE) (next occurrence)', type: 'other', hard: null },
  { id: 'dl-ins', source_kind: 'insurance', source_id: 'p-1', due_date: '2026-12-20', item: 'Rivergate Mutual renewal (SAMPLE)', type: 'insurance', hard: null },
];
const clone = (x) => JSON.parse(JSON.stringify(x));

async function boot(opts) {
  opts = opts || {};
  const doc = createDocument('<body>' + bodyHtml() + '</body>');
  const opened = [], deleted = [], origins = [];
  const win = {
    document: doc, console: console, Date: FixedDate,
    confirm: () => true,
    location: { origin: 'https://board.example.test' },
    flApi: { authed: () => true, authExpired: () => false },
    flDeadlines: {
      list: () => Promise.resolve('deadlines' in opts ? opts.deadlines : clone(DEADLINES)),
      create: (p) => Promise.resolve(Object.assign({ id: 'dl-new' }, p)),
      del: (id) => { deleted.push(id); return Promise.resolve(opts.delAnswer === undefined ? {} : opts.delAnswer); },
    },
    flRecurring: { list: () => Promise.resolve('recs' in opts ? opts.recs : clone(RECS)) },
    flEntities: { list: () => Promise.resolve([{ code: 'ENT_RIVERGATE', name: 'Rivergate Holdings LLC' }]) },
    flProperties: { list: () => Promise.resolve([]) },
  };
  // W2-13: with a known role (and the shared helpers loaded, opts.logic) the page drops delete on
  // machine-kept rows; without flMe (role unknown) it keeps the old control and lets the server's
  // 409 explain the refusal.
  if (opts.me) win.flMe = { read: () => Promise.resolve({ ok: true, status: 200, data: opts.me }) };
  win.window = win;
  win.parent = { postMessage: (msg, origin) => { opened.push(msg); origins.push(origin); } };
  const ctx = vm.createContext(win);
  if (opts.logic) vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared/fl-calendar-logic.js'), 'utf8'), ctx, { filename: 'shared/fl-calendar-logic.js' });
  vm.runInContext(PAGE, ctx, { filename: 'calendar/index.html' });
  await settle();
  const rowsOf = (id) => Array.from(doc.getElementById(id).querySelectorAll('.cal-row')).map((el) => ({
    el: el,
    date: el.querySelector('.cal-date').textContent,
    name: el.querySelector('.cal-item b').textContent,
    subs: Array.from(el.querySelectorAll('.sub')).map((s) => s.textContent),
    del: el.querySelector('[data-del]') ? el.querySelector('[data-del]').getAttribute('data-del') : null,
    open: el.querySelector('[data-open]') ? el.querySelector('[data-open]').getAttribute('data-open') : null,
  }));
  return { doc, win, ctx, opened, deleted, origins,
           upcoming: () => rowsOf('cal-upcoming'), repeating: () => rowsOf('cal-repeating'),
           text: (id) => doc.getElementById(id).textContent };
}
const named = (rows, name) => rows.filter((r) => r.name === name);

(async function main() {
  section('1. a recurring item is listed once, on the server\'s date');
  {
    const t = await boot();
    const up = t.upcoming();
    const trash = named(up, 'Trash out (SAMPLE)');
    eq(trash.length, 1, 'the weekly item is in the list exactly once (not once from the server and once worked out here)');
    eq(trash[0] && trash[0].date, 'Dec 7, 2026', 'weekly day 0 is MONDAY 7 Dec, the server\'s date');
    ok(!up.some((r) => r.name.indexOf('Trash out') >= 0 && r.date === 'Dec 6, 2026'), 'and never Sunday 6 Dec (what counting 0 = Sunday gave)');
    eq(trash[0] && trash[0].subs, ['recurring · Every Monday · ENT_RIVERGATE'], 'its line says recurring, Every Monday, and the company');
    eq([trash[0] && trash[0].open, trash[0] && trash[0].del], ['recurring', null], 'it opens Recurring and has no delete control');
    ok(!up.some((r) => /\(next occurrence\)/.test(r.name) && r.name.indexOf('Old sweep') < 0), 'the server\'s "(next occurrence)" row is not listed a second time under its own name');

    eq(named(up, 'Mortgage draft (SAMPLE)').map((r) => r.date), ['Dec 28, 2026'], 'a monthly "31st" shows on the 28th, the date the server uses');
    eq(named(up, 'Franchise tax (SAMPLE)').map((r) => [r.date, r.subs[0]]), [['Mar 15, 2027', 'recurring · Yearly on the 15th']], 'a yearly item shows on the server\'s date');
    eq(named(up, 'Payroll run (SAMPLE)').map((r) => r.date), ['Dec 4, 2026'], 'an item due today is listed today');
    const all = t.text('cal-upcoming') + t.text('cal-repeating');
    ok(all.indexOf('Dec 31, 2026') < 0, 'the 31st this screen used to work out is nowhere');

    const img = named(up, '<img src=x onerror=alert(1)>');
    eq(img.map((r) => [r.date, r.subs[0]]), [['Dec 6, 2026', 'recurring · Every Sunday']], 'weekly day 6 is Sunday; a name carrying markup shows as text');
    ok(t.doc.getElementById('cal-live').querySelector('img') === null, 'and draws no element');
    eq(up.map((r) => r.date), ['Dec 4, 2026', 'Dec 6, 2026', 'Dec 7, 2026', 'Dec 9, 2026', 'Dec 10, 2026', 'Dec 20, 2026', 'Dec 28, 2026', 'Mar 15, 2027'], 'the whole list, in date order, every date the server\'s');
    ok(/RECURRING<\/div><div class="rv">8</.test(t.doc.getElementById('cal-kpis').innerHTML), 'the count of recurring items is still all eight');

    trash[0].el.querySelector('[data-open]').click();
    eq(t.opened.map((m) => [m.type, m.layer]), [['tcc:open-layer', 'recurring']], 'the open chip opens the Recurring screen');
  }

  section('2. no date is invented');
  {
    const t = await boot();
    const up = t.upcoming(), rep = t.repeating();
    eq(named(up, 'Pest control (SAMPLE)').length, 0, 'an item the server has no calendar row for is not in the dated list');
    eq(named(rep, 'Pest control (SAMPLE)').map((r) => [r.date, r.subs]), [['—', ['Every 3 months on the 5th', 'Not on the calendar yet.']]], 'it has no date and says "Not on the calendar yet."');
    eq(named(up, 'Water bill (SAMPLE)').length, 0, 'an item whose server date has passed is not in the dated list');
    const water = named(rep, 'Water bill (SAMPLE)')[0];
    eq([water.date, water.subs[0]], ['—', 'Monthly on the 1st'], 'it has no date');
    ok(/^Was due Dec 1, 2026\. The next date has not been set yet\./.test(water.subs[1]), 'and says when it was due and that the next date is not set (got ' + JSON.stringify(water.subs[1]) + ')');
    eq(named(rep, 'Someday list (SAMPLE)').map((r) => [r.date, r.subs]), [['—', ['No schedule', 'No schedule set, so it has no date.']]], 'an item with no schedule has no date and says so');
    const all = t.text('cal-upcoming') + t.text('cal-repeating');
    ok(all.indexOf('Jan 5, 2027') < 0 && all.indexOf('Jan 1, 2027') < 0, 'the dates this screen used to work out for those two are nowhere');
  }

  section('3. the Repeating list agrees with the Recurring screen');
  {
    const t = await boot();
    const rep = t.repeating();
    eq(rep.length, RECS.length, 'every recurring item is listed');
    const next = RL.nextDates(DEADLINES);
    RECS.forEach((r) => {
      const row = rep.filter((x) => x.name === r.item)[0];
      ok(row && row.subs[0].indexOf(RL.cadenceLabel(r)) === 0, r.id + ': the schedule words are the Recurring screen\'s (' + RL.cadenceLabel(r) + ')');
      const due = next[r.id];
      if (r.cadence && due && due >= '2026-12-04') eq(row && row.date, RL.fmtDate(due), r.id + ': the date is the one in the Recurring screen\'s NEXT column');
      else eq(row && row.date, '—', r.id + ': no date, as on the Recurring screen');
    });
    eq(named(rep, 'Trash out (SAMPLE)')[0].subs, ['Every Monday · HARD · ENT_RIVERGATE'], 'flags and company still show');
    eq(named(rep, 'Mortgage draft (SAMPLE)')[0].subs, ['Monthly on the 28th · AUTOPAY'], 'a stored 31st reads as the 28th, the day the server uses');
    // the words, for every schedule and day, are exactly the Recurring screen's
    eq(Array.from(t.ctx.WEEKDAYS), RL.WEEKDAYS, 'one weekday list: 0 = Monday … 6 = Sunday');
    let same = true;
    [null, undefined, 'weekly', 'monthly', 'quarterly', 'annual', 'fortnightly'].forEach((cad) => {
      [null, undefined, '', 0, 1, 2, 3, 4, 5, 6, 7, 15, 28, 29, 31, 40, -1, 2.5, '3'].forEach((day) => {
        const r = { cadence: cad, day: day };
        if (t.ctx.cadenceWords(r) !== RL.cadenceLabel(r)) { same = false; console.log('    differs for ' + JSON.stringify(r) + ': ' + t.ctx.cadenceWords(r) + ' / ' + RL.cadenceLabel(r)); }
      });
    });
    ok(same, 'cadenceWords() matches the Recurring screen\'s cadenceLabel() for every schedule and day');
  }

  section('4. rows the server keeps: delete controls and honest refusals');
  {
    const t = await boot({ delAnswer: null });
    const up = t.upcoming();
    const gone = up.filter((r) => r.name === 'Old sweep (SAMPLE)')[0];
    ok(gone && gone.date === 'Dec 9, 2026' && gone.subs[0] === 'recurring', 'a server row whose item is not in the Recurring list still shows, under its own name');
    eq(gone && gone.del, 'dl-gone', 'and keeps the delete control it always had');
    eq(named(up, 'File annual report (SAMPLE)').map((r) => [r.del, r.open]), [['dl-1', null]], 'a deadline typed by a person keeps its delete control');
    eq(named(up, 'Rivergate Mutual renewal (SAMPLE)').map((r) => r.del), ['dl-ins'], 'a row kept from another record is listed as before');
    gone.el.querySelector('[data-del]').click();
    await settle();
    eq(t.deleted, ['dl-gone'], 'delete asks the server');
    ok(/kept up to date from another record, so it cannot be deleted here/.test(t.text('cal-msg')), 'a refused delete of a machine-kept date says why');
    ok(named(t.upcoming(), 'Old sweep (SAMPLE)').length === 1, 'and the row stays');

    const p = await boot({ delAnswer: null });
    named(p.upcoming(), 'File annual report (SAMPLE)')[0].el.querySelector('[data-del]').click();
    await settle();
    ok(/only the creator or an admin can delete it/.test(p.text('cal-msg')), 'a refused delete of a person\'s deadline keeps its old words');

    const d = await boot();
    d.upcoming().filter((r) => r.name === 'Old sweep (SAMPLE)')[0].el.querySelector('[data-del]').click();
    await settle();
    ok(d.upcoming().filter((r) => r.name === 'Old sweep (SAMPLE)').length === 0 && /Deleted/.test(d.text('cal-msg')), 'a delete the server allows removes the row');

    // W2-13: once /api/me names a normal (non-genesis) role, rows kept from another record have no delete
    const k = await boot({ logic: true, me: { user_id: 'u-owner', role: 'owner', is_genesis: false } });
    const kup = k.upcoming();
    eq(named(kup, 'Rivergate Mutual renewal (SAMPLE)').map((r) => r.del), [null], 'known role: no delete on a row kept from an insurance record');
    eq(named(kup, 'Old sweep (SAMPLE)').map((r) => r.del), [null], 'known role: no delete on a recurring row either');
    eq(named(kup, 'File annual report (SAMPLE)').map((r) => r.del), [null], 'known role: a typed deadline with no creator on file is not offered for delete (creator or genesis only)');
    const g = await boot({ logic: true, me: { user_id: 'u-genesis', role: 'genesis', is_genesis: true } });
    eq(named(g.upcoming(), 'Old sweep (SAMPLE)').map((r) => r.del), ['dl-gone'], 'genesis keeps the break-glass delete on a row whose recurring item is gone');
  }

  section('5. the deadlines cannot be read');
  {
    const t = await boot({ deadlines: null });
    ok(/Your deadlines and the dates of your recurring items could not be loaded right now/.test(t.text('cal-upcoming')), 'the list says so');
    ok(!/Nothing dated yet/.test(t.text('cal-upcoming')), 'and does not claim there is nothing dated');
    const rep = t.repeating();
    eq(rep.length, RECS.length, 'the recurring items are still listed');
    ok(rep.filter((r) => r.name !== 'Someday list (SAMPLE)').every((r) => r.date === '—' && r.subs[1] === 'The next date could not be loaded right now.'), 'each scheduled item says its date could not be loaded');
    const all = t.text('cal-upcoming') + t.text('cal-repeating');
    ok(!/\b(Dec|Jan|Feb|Mar) \d+, 202\d/.test(all), 'no recurring date is shown at all (none is worked out here)');
  }

  section('6. the recurring items cannot be read');
  {
    const t = await boot({ recs: null });
    ok(/Your recurring items could not be loaded right now/.test(t.text('cal-repeating')), 'the Repeating list says so');
    ok(!/No recurring items yet/.test(t.text('cal-repeating')), 'never "No recurring items yet"');
    const trash = named(t.upcoming(), 'Trash out (SAMPLE)');
    eq(trash.map((r) => [r.date, r.subs[0], r.del]), [['Dec 7, 2026', 'recurring · ENT_RIVERGATE', null]], 'the server\'s rows still show on their dates, by their own names, with no delete control');
    const none = await boot({ recs: [] });
    ok(/No recurring items yet\./.test(none.text('cal-repeating')), 'a list that really is empty says so');
  }

  section('7. the month grid shows the same day');
  {
    const t = await boot();
    t.doc.getElementById('mg-toggle').click();
    await settle();
    eq(t.text('mg-title'), 'December 2026', 'the grid opens on this month');
    const cells = Array.from(t.doc.getElementById('mg-grid').querySelectorAll('.mg-cell')).filter((c) => c.querySelector('.mg-daynum'));
    const day = (n) => cells.filter((c) => c.querySelector('.mg-daynum').textContent === String(n))[0];
    ok(day(7) && day(7).textContent.indexOf('Trash out (SAMPLE)') >= 0, 'the weekly Monday item is on Monday the 7th');
    ok(day(6) && day(6).textContent.indexOf('Trash out') < 0, 'and not on Sunday the 6th');
    ok(day(28).textContent.indexOf('Mortgage draft (SAMPLE)') >= 0 && day(31).textContent.indexOf('Mortgage draft') < 0, 'the monthly item is on the 28th, not the 31st');
    eq(cells.filter((c) => c.textContent.indexOf('Trash out') >= 0).length, 1, 'once in the whole month');
  }

  section('8. source');
  {
    ok(!/nextDue/.test(HTML), 'nextDue() is gone');
    eq((PAGE.match(/getDay\(/g) || []).length, 1, 'getDay() is used once');
    ok(/var startDow=first\.getDay\(\);/.test(PAGE), 'and only for the month grid\'s own columns');
    ok(!/setDate\(|getDate\(\)\s*\+/.test(PAGE), 'no date is moved forward by arithmetic');
    ok(!/onclick=/.test(HTML), 'no inline click handlers (open chips carry data-open)');
    ok(!/RECS\.forEach\(function\(r\)\{[^}]*out\.push/.test(PAGE), 'the dated list is not built from the recurring items\' own day numbers');
    const t = await boot();
    eq(t.ctx.esc('&<>"\''), '&amp;&lt;&gt;&quot;&#39;', 'esc() escapes all five characters');
    ok(/source_kind==='recurring'/.test(PAGE), 'recurring dates are read from the server\'s calendar rows');
  }

  section('9. B5 / B2: opening another screen posts to the board only; the words name no routes and no real company');
  {
    const t = await boot();
    const chip = t.doc.querySelector('[data-open]');
    ok(!!chip, 'there is a chip that opens another screen');
    if (chip) chip.click();
    await settle();
    ok(t.opened.length >= 1 && t.opened[0].type === 'tcc:open-layer', 'the chip asks the board to open the screen');
    ok(t.origins.length >= 1 && t.origins.every((o) => o === 'https://board.example.test'),
      'and posts to the board\'s own origin, never "*" (got ' + JSON.stringify(t.origins) + ')');
    const shown = Array.from(t.doc.querySelectorAll('.preview-banner, .wire-note')).map((e) => e.textContent).join(' ');
    ok(shown.length > 0 && !/\/api\//.test(shown), 'the banner and the footer name no API routes (' + shown.slice(0, 80) + '...)');
    ok(!/ECH|MABANK/i.test(HTML.replace(/<script[\s\S]*?<\/script>/g, '')), 'no first-customer name in the page (the item example included)');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
