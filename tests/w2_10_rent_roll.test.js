'use strict';
/* W2-10 — the Rent Roll screen, run (not grepped). Plain node, no dependencies, no network.
   Run:  node tests/w2_10_rent_roll.test.js   (exit code 1 on failure)

     1. shared/fl-rent-roll.js on its own — money words (hidden for your role, never $0), lateness against
        grace_days / late_red_days, leases ending soon, the ledger running balance, the "bill this month"
        words (idempotent "already billed"), and the refusal words for leases, tenants and the ledger.
     2. The Rent Roll page, drawn into tests/mini_dom.js with a fake API:
        a. the roll from GET /api/rent-roll: doors per property, occupancy, lease dates, money masked for a role,
           prior arrears (and withheld), coloured rows, leases ending soon; no RentRedi banner, no account line
        b. degraded (200 degraded:true, and 503) and a failed read never claim "no doors"; signed out -> sign-in card
        c. tenant add / edit / remove, with the plain refusal words (409 lease history, 403 contact details)
        d. lease add / edit / remove (409 overlap, 409 active, 409 ledger, only changed fields sent)
        e. the rent history of a lease: running balance, record a payment, add a charge (409 second charge),
           a credit, remove an entry, 403 hidden for the role
        f. bill this month: created, already billed, refused
        g. settings change the colours and the ending-soon window
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOGIC_SRC = read('shared/fl-rent-roll.js');
const PORTFOLIO_SRC = read('shared/fl-api-portfolio.js');
const PAGE = read('layers/rent-roll/artifact/index.html');
const L = require('../shared/fl-rent-roll.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async (n) => { for (let i = 0; i < (n || 40); i++) await new Promise((r) => setImmediate(r)); };
const all = (root, sel) => Array.from(root.querySelectorAll(sel));

const P1 = '11111111-1111-1111-1111-111111111111', P2 = '22222222-2222-2222-2222-222222222222';
const U1 = 'aaaaaaaa-0000-0000-0000-000000000001', U2 = 'aaaaaaaa-0000-0000-0000-000000000002';
const U3 = 'aaaaaaaa-0000-0000-0000-000000000003', U4 = 'aaaaaaaa-0000-0000-0000-000000000004';
const LS1 = 'bbbbbbbb-0000-0000-0000-000000000001', LS2 = 'bbbbbbbb-0000-0000-0000-000000000002';
const LS9 = 'bbbbbbbb-0000-0000-0000-000000000009';
const O1 = 'cccccccc-0000-0000-0000-000000000001', O2 = 'cccccccc-0000-0000-0000-000000000002';

(async () => {
  section('1. shared/fl-rent-roll.js');
  {
    eq(L.money(1200), '$1,200', 'whole dollars');
    eq(L.money(950.5), '$950.50', 'cents');
    eq(L.money(0), '$0', 'a real zero');
    eq(L.money(null), null, 'no figure');
    eq(L.moneyWords(null, false), 'hidden for your role', 'withheld money says hidden for your role');
    eq(L.moneyWords(0, false), 'hidden for your role', 'withheld even if a zero slipped through');
    eq(L.moneyWords(null, true), '—', 'not measured is a dash');
    eq(L.moneyWords(0, true), '$0', 'a measured zero stays $0');
    eq(L.parseAmount(' $1,200.5 '), 1200.5, 'typed amount with $ and comma');
    ok(L.parseAmount('') === undefined, 'blank -> undefined');
    ok(isNaN(L.parseAmount('-5')) && isNaN(L.parseAmount('abc')), 'negative or text -> NaN');

    eq(L.settings(null), { grace_days: 5, late_red_days: 10, expiring_soon_days: 60 }, 'defaults from the settings file');
    eq(L.settings({ grace_days: '3', late_red_days: 99, expiring_soon_days: 1 }), { grace_days: 3, late_red_days: 60, expiring_soon_days: 7 }, 'clamped to the allowed ranges');

    const S = { grace_days: 5, late_red_days: 10 };
    const occ = (d, vis) => ({ occupancy: 'occupied', days_past_due: d, amounts_visible: vis !== false });
    eq(L.lateness({ occupancy: 'vacant' }, S).level, '', 'a vacant door has no lateness');
    eq(L.lateness(occ(null, false), S), { level: 'hidden', words: 'hidden for your role' }, 'withheld lateness says hidden');
    eq(L.lateness(occ(null), S), { level: 'none', words: 'Nothing past due' }, 'nothing unpaid');
    eq(L.lateness(occ(0), S).words, 'Due today', 'due today');
    eq(L.lateness(occ(5), S).level, 'grace', 'day 5 with 5 grace days is still grace');
    eq(L.lateness(occ(6), S), { level: 'late', words: '6 days late' }, 'day 6 is late');
    eq(L.lateness(occ(10), S).level, 'urgent', 'day 10 with red at 10 is urgent');
    ok(/formal late notice/.test(L.lateness(occ(40), S).words), 'urgent suggests a formal notice');
    eq(L.lateness(occ(3), { grace_days: 0, late_red_days: 2 }).level, 'urgent', 'no grace, red at 2: day 3 is urgent');

    const soon = L.endingSoon([
      { occupancy: 'occupied', label: 'B', ends_on: '2027-01-20' },
      { occupancy: 'occupied', label: 'A', ends_on: '2026-12-10' },
      { occupancy: 'occupied', label: 'C', ends_on: '2027-06-01' },
      { occupancy: 'occupied', label: 'D', ends_on: null },
      { occupancy: 'committed', label: 'E', ends_on: '2026-12-11' },
      { occupancy: 'occupied', label: 'F', ends_on: '2026-12-04' },
    ], '2026-12-04', 60);
    eq(soon.map((x) => [x.row.label, x.days_left]), [['F', 0], ['A', 6], ['B', 47]], 'ending soon: within 60 days, soonest first, open-ended and not-let left out');
    eq(L.daysLeftWords(0), 'ends today', 'ends today');
    eq(L.daysLeftWords(1), 'ends in 1 day', 'one day');
    eq(L.daysBetween('2026-12-31', '2027-01-01'), 1, 'days across a year end');

    const lines = L.ledgerLines([
      { id: 'e3', due_on: '2026-12-05', kind: 'payment', amount: 700, created_at: '2026-12-05T10:00:00Z' },
      { id: 'e1', due_on: '2026-12-01', kind: 'charge', amount: 1200 },
      { id: 'e4', due_on: '2026-12-06', kind: 'credit', amount: 100 },
      { id: 'e2', due_on: '2026-12-01', kind: 'fee', amount: 75.5, created_at: '2026-12-02T00:00:00Z' },
    ]);
    eq(lines.map((x) => [x.entry.id, x.balance]), [['e1', 1200], ['e2', 1275.5], ['e3', 575.5], ['e4', 475.5]], 'running balance: charges and fees add, payments and credits take away, oldest first');
    eq(L.balanceWords(475.5), '$475.50 owed', 'owed');
    eq(L.balanceWords(-25), '$25 paid ahead', 'a credit balance is paid ahead, not owed');
    eq(L.balanceWords(0), 'Nothing owed', 'zero');

    // C-2: a charge dated after as_of is not owed yet, matching the door's OWED figure (bounded by as_of)
    const fut = L.ledgerLines([{ id: 'f1', kind: 'charge', amount: 1200, due_on: '2026-12-15' }], '2026-12-04');
    eq(fut[0].not_due, true, 'a charge dated after as_of is marked not due yet');
    eq(L.ledgerSummary(fut), { due: 0, later: 1200 }, 'a future charge is not in the balance as of today');
    eq(L.ledgerHeadline(L.ledgerSummary(fut), '2026-12-04'), 'Nothing owed on this lease as of Dec 4, 2026. A further $1,200 is dated later and is not due yet.', 'the headline agrees with the door and names what is not due yet');
    eq(L.ledgerSummary(L.ledgerLines([{ kind: 'charge', amount: 1200, due_on: '2026-12-04' }, { kind: 'payment', amount: 200, due_on: '2026-12-10' }], '2026-12-04')), { due: 1200, later: -200 }, 'due today counts; a later-dated payment is held apart');
    eq(L.ledgerSummary(lines), { due: 475.5, later: 0 }, 'without as_of every line counts');

    const r = (d) => ({ ok: true, status: 201, data: d });
    ok(/^Already billed/.test(L.billWords(r({ created: 0, eligible_leases: 3 }), 2026, 12, 3)), 'second run: already billed');
    ok(/December 2026/.test(L.billWords(r({ created: 0, eligible_leases: 3 }), 2026, 12, 3)), 'names the month');
    eq(L.billWords(r({ created: 2, eligible_leases: 3 }), 2026, 12, 3), 'Billed 2 leases for December 2026. 1 already had its charge. This wrote rent charges in your books; no money moved.', 'partial billing');
    ok(/no active leases/.test(L.billWords(r({ created: 0, eligible_leases: 0 }), 2026, 12, 0)), 'nothing to bill');
    eq(L.billWords({ ok: false, status: 403, data: {} }, 2026, 12), null, 'a refusal has no billing words');
    // C-1: eligible_leases counts every active lease, but only leases that run in the month are billed
    eq(L.billWords(r({ created: 0, eligible_leases: 1 }), 2026, 12, 0), 'Nothing was billed: no active lease on this property runs in December 2026.', 'only a future-dated active lease: never claims already billed');
    ok(!/^Already billed/.test(L.billWords(r({ created: 0, eligible_leases: 1 }), 2026, 12, null)), 'lease count unknown: never claims already billed');
    ok(/or no active lease runs this month/.test(L.billWords(r({ created: 0, eligible_leases: 1 }), 2026, 12, null)), 'lease count unknown: says both possibilities');
    eq(L.billWords(r({ created: 1, eligible_leases: 3 }), 2026, 12, 2), 'Billed 1 lease for December 2026. 1 already had its charge. This wrote rent charges in your books; no money moved.', 'mixed: 3 active, 1 future-dated, 1 billed before');
    eq(L.billWords(r({ created: 1, eligible_leases: 3 }), 2026, 12, null), 'Billed 1 lease for December 2026. This wrote rent charges in your books; no money moved.', 'count unknown: no "already had" claim');
    eq(L.billWords(r({ created: 0, eligible_leases: 1, billable_leases: 1 }), 2026, 12, 0), 'Already billed: every lease on this property that runs in December 2026 already has its rent charge. Nothing was added.', 'an API billable_leases field wins over the board count');
    const bRows = [{ unit_id: 'u1', property_id: 'p1' }, { unit_id: 'u2', property_id: 'p1' }, { unit_id: 'u3', property_id: 'p1' }, { unit_id: 'u4', property_id: 'p2' }, { unit_id: 'u5', property_id: 'p1' }];
    const bLeases = [
      { unit_id: 'u1', status: 'active', starts_on: '2026-01-01', ends_on: '2026-12-01' },   // runs Dec 1: billed
      { unit_id: 'u2', status: 'active', starts_on: '2027-01-01', ends_on: null },           // starts next month
      { unit_id: 'u3', status: 'active', starts_on: '2025-01-01', ends_on: '2026-11-30' },   // ended last month
      { unit_id: 'u4', status: 'active', starts_on: '2026-01-01', ends_on: null },           // other property
      { unit_id: 'u5', status: 'draft', starts_on: '2026-01-01', ends_on: null },            // a draft
      { unit_id: 'u5', status: 'active', starts_on: '2026-12-31', ends_on: null },           // starts the last day
    ];
    eq(L.billableCount(bLeases, bRows, 'p1', 2026, 12), 2, 'billable: active leases on that property that run in the month');
    eq(L.billableCount(null, bRows, 'p1', 2026, 12), null, 'no lease list: unknown');

    const fb = () => 'FALLBACK';
    ok(/active lease for some of those dates/.test(L.refusal({ status: 409, data: { detail: 'overlap' } }, 'lease.create', fb)), 'lease 409 overlap');
    ok(/Mark it Ended/.test(L.refusal({ status: 409, data: { detail: "an active lease must be ended (status='ended'), not deleted" } }, 'lease.delete', fb)), 'lease delete 409 active');
    ok(/rent history/.test(L.refusal({ status: 409, data: { detail: 'this lease has rent-ledger entries' } }, 'lease.delete', fb)), 'lease delete 409 ledger');
    ok(/can't change it/.test(L.refusal({ status: 403, data: { detail: 'requires edit access' } }, 'lease.update', fb)), 'lease 403 view only');
    ok(/lease history/.test(L.refusal({ status: 409, data: {} }, 'occupant.delete', fb)), 'tenant delete 409 lease history');
    ok(/contact details/.test(L.refusal({ status: 403, data: { detail: "these fields are principal-only and require the 'occupant_pii' clearance: ['phone']" } }, 'occupant.create', fb)), 'tenant 403 contact details');
    ok(/company account/.test(L.refusal({ status: 403, data: { detail: 'occupants belong to a tenant — a tenant-less principal cannot create one' } }, 'occupant.create', fb)), 'tenant 403 no company account');
    ok(/second one/.test(L.refusal({ status: 409, data: {} }, 'ledger.create', fb)), 'ledger 409 second charge');
    ok(/can't see rent amounts/.test(L.refusal({ status: 403, data: { detail: "sensitive financials require the 'financials_sensitive' clearance" } }, 'ledger.create', fb)), 'ledger 403 money role');
    ok(/can't change it/.test(L.refusal({ status: 403, data: { detail: 'requires edit access to this property (view is read-only)' } }, 'bill', fb)), 'bill 403 view only');
    eq(L.refusal({ status: 403, data: { detail: "sensitive financials require the 'financials_sensitive' clearance" } }, 'ledger.list', fb), 'Rent history is hidden for your role.', 'history 403 hidden');
    eq(L.refusal({ status: 503, data: {} }, 'ledger.create', fb), 'FALLBACK', 'anything not named falls back to the shared words');
    eq(L.esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;', 'the escaper covers all five characters');
  }

  /* ── 2. the page ── */
  function bodyHtml() {
    const body = PAGE.slice(PAGE.indexOf('<body>') + 6, PAGE.lastIndexOf('</body>'));
    return body.replace(/<script[\s\S]*?<\/script>/gi, '');
  }
  function inlineScript() {
    const re = /<script>([\s\S]*?)<\/script>/g; let m;
    while ((m = re.exec(PAGE))) { if (m[1].indexOf('function renderDoors') >= 0) return m[1]; }
    throw new Error('page script not found');
  }

  function baseRoll() {
    return {
      as_of: '2026-12-04',
      rows: [
        { unit_id: U1, property_id: P1, label: 'A', address: '12 Rivergate Way', entity_code: 'RIVERGATE', occupancy: 'occupied',
          lease_id: LS1, occupant_id: O1, occupant_name: 'Sam Rivers', starts_on: '2026-01-01', ends_on: '2026-12-31',
          rent_amount: 1200, balance: 1200, collected_mtd: 0, market_rent: 1250, amounts_visible: true,
          oldest_unpaid_due_on: '2026-11-01', days_past_due: 33 },
        { unit_id: U2, property_id: P1, label: 'B', address: '12 Rivergate Way', entity_code: 'RIVERGATE', occupancy: 'occupied',
          lease_id: LS2, occupant_id: O2, occupant_name: '<b>Robin</b> O\'Dell', starts_on: '2026-06-01', ends_on: null,
          rent_amount: 950, balance: 0, collected_mtd: 950, market_rent: null, amounts_visible: true,
          oldest_unpaid_due_on: null, days_past_due: null },
        { unit_id: U3, property_id: P1, label: 'C', address: '12 Rivergate Way', entity_code: 'RIVERGATE', occupancy: 'vacant',
          market_rent: 1100, amounts_visible: true },
        { unit_id: U4, property_id: P2, label: '1', address: '14 Rivergate Way', entity_code: 'RIVERGATE', occupancy: 'committed',
          committed_from: '2027-01-01', committed_rent: 800, amounts_visible: true },
      ],
      prior_arrears: [{ lease_id: LS9, unit_id: U3, label: 'C', address: '12 Rivergate Way', ended_on: '2026-08-31', balance: 450 }],
      prior_arrears_withheld: false, current_balance_total: 1200, prior_arrears_total: 450,
      units_total: 4, units_occupied: 2, units_vacant: 1, units_committed: 1, occupancy_rate: 0.5, degraded: false,
    };
  }
  function withheldRoll() {
    const r = baseRoll();
    r.rows = r.rows.map((x) => Object.assign({}, x, { rent_amount: null, balance: null, collected_mtd: null, market_rent: null, committed_rent: null, days_past_due: null, oldest_unpaid_due_on: null, amounts_visible: false }));
    r.prior_arrears = []; r.prior_arrears_withheld = true; r.current_balance_total = null; r.prior_arrears_total = null;
    return r;
  }
  function baseLeases() {
    return [
      { id: LS1, unit_id: U1, occupant_id: O1, starts_on: '2026-01-01', ends_on: '2026-12-31', rent_amount: 1200, rent_due_day: 1, deposit_amount: 1200, status: 'active', notes: null },
      { id: LS2, unit_id: U2, occupant_id: O2, starts_on: '2026-06-01', ends_on: null, rent_amount: 950, rent_due_day: 1, deposit_amount: null, status: 'active', notes: 'pets ok' },
    ];
  }
  function baseOccs() {
    return [
      { id: O1, full_name: 'Sam Rivers', phone: '555-0100', email: 'sam@example.test', pii_visible: true },
      { id: O2, full_name: '<b>Robin</b> O\'Dell', phone: null, email: null, pii_visible: true },
    ];
  }

  async function makePage(opts) {
    opts = opts || {};
    const doc = createDocument(bodyHtml());
    const target = new EventTarget();
    const calls = [], posted = [];
    const api = opts.api || (() => null);
    const state = { roll: opts.roll || baseRoll(), leases: opts.leases || baseLeases(), occs: opts.occs || baseOccs(), ledger: opts.ledger || [] };
    function answer(m, p, b) {
      const r = api(m, p, b, state);
      if (r) return r;
      if (m === 'GET' && p.split('?')[0] === '/api/rent-roll') return { ok: true, status: 200, data: JSON.parse(JSON.stringify(state.roll)) };
      if (m === 'GET' && p === '/api/leases') return { ok: true, status: 200, data: JSON.parse(JSON.stringify(state.leases)) };
      if (m === 'GET' && p === '/api/occupants') return { ok: true, status: 200, data: JSON.parse(JSON.stringify(state.occs)) };
      if (m === 'GET' && /^\/api\/rent-ledger\?lease_id=/.test(p)) return { ok: true, status: 200, data: JSON.parse(JSON.stringify(state.ledger)) };
      if (m === 'POST') return { ok: true, status: 201, data: Object.assign({ id: 'new-id' }, b) };
      if (m === 'PATCH') return { ok: true, status: 200, data: Object.assign({ id: 'x' }, b) };
      if (m === 'DELETE') return { ok: true, status: 204, data: {} };
      return { ok: true, status: 200, data: {} };
    }
    const win = {
      document: doc, console, URL, Promise, Event, CustomEvent, Date, Math, JSON, Number, String, Array, Object, isNaN, isFinite,
      setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 20)), clearTimeout,
      confirm: () => opts.confirm !== false, alert() {},
      addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
      encodeURIComponent, decodeURIComponent,
    };
    win.window = win; win.self = win;
    win.location = { origin: 'https://board.example.test' };   // cross-links post to the board's own origin only
    win.parent = { postMessage: (msg, origin) => { if (origin === win.location.origin) posted.push(msg); } };
    doc._window = target;
    win.flApi = {
      authed: () => opts.authed !== false, authExpired: () => false,
      callX(m, p, b) { calls.push([m, p, b === undefined ? null : JSON.parse(JSON.stringify(b))]); return Promise.resolve(answer(m, p, b)); },
    };
    const ctx = vm.createContext(win);
    vm.runInContext(PORTFOLIO_SRC, ctx, { filename: 'fl-api-portfolio.js' });
    vm.runInContext(LOGIC_SRC, ctx, { filename: 'fl-rent-roll.js' });
    vm.runInContext(inlineScript(), ctx, { filename: 'rent-roll.inline.js' });
    await settle();
    return { doc, win, calls, posted, state, $: (id) => doc.getElementById(id) };
  }
  const click = async (el) => { if (!el) throw new Error('no element to click'); el.click(); await settle(); };
  const doorCells = (pg, unit) => all(pg.doc.querySelector('tr[data-unit="' + unit + '"]'), 'td').map((t) => t.textContent);

  section('2a. the roll');
  {
    const pg = await makePage();
    ok(pg.calls.some((c) => c[0] === 'GET' && c[1].split('?')[0] === '/api/rent-roll'), 'reads GET /api/rent-roll');
    ok(pg.calls.some((c) => c[0] === 'GET' && c[1] === '/api/rent-roll?as_of=' + L.isoToday()), 'asks for the roll as of the owner\'s own local day, not the server\'s date');
    ok(!/RentRedi/.test(PAGE), 'no RentRedi wording anywhere on the page');
    ok(!/rr-opacct|sandbox \$0/.test(PAGE), 'no account line');
    // RB-4: structural, so no identifying word is written into this public test (the words themselves are
    // checked from the private list in tests/w1_14_identity_purge.test.js, which scans this page)
    // Known limit (NP-1): a bare acronym or a suffix-less bank brand passes NAMED; only that word check
    // sees them, and CI runs it once the FL_PURGE_WORDS secret is set (see the w1_14 header).
    const NAMED = /\b[A-Z][A-Za-z]+ (?:LLC|Inc|Bank|Credit Union)\b/;
    ok(NAMED.test('pay Example Bank') && NAMED.test('Example Holdings LLC'), 'the company-name check can fail');
    ok(!NAMED.test(PAGE), 'no company or bank name in the page');
    ok(!/onclick=/.test(PAGE), 'no inline event handlers');
    ok(PAGE.indexOf("'\"':'&quot;',\"'\":'&#39;'") > 0, 'the page escaper covers all five characters');
    const kpis = pg.$('rr-kpis').textContent;
    ok(/DOORS4/.test(kpis) && /LET2/.test(kpis) && /EMPTY1/.test(kpis) && /OCCUPANCY50%/.test(kpis), 'KPIs from the roll: doors, let, empty, occupancy (got ' + kpis + ')');
    ok(/OWED NOW\$1,200/.test(kpis), 'owed now from current_balance_total');
    ok(/LATE1/.test(kpis), 'one door is past the grace period');
    eq(all(pg.$('rr-doors'), '.rr-grp').length, 2, 'two properties');
    const a = doorCells(pg, U1);
    eq(a[0], 'A', 'door label');
    eq(a[1], 'Sam Rivers', 'tenant');
    eq(a[2], 'Jan 1, 2026 to Dec 31, 2026', 'lease dates');
    eq(a[3], '$1,200', 'rent');
    eq(a[4], '$1,200', 'owed');
    ok(/33 days late\. Consider a formal late notice/.test(a[5]), 'lateness words (got ' + a[5] + ')');
    eq(pg.doc.querySelector('tr[data-unit="' + U1 + '"]').className, 'rr-urgent', '33 days late is red');
    const b = doorCells(pg, U2);
    eq(b[1], '<b>Robin</b> O\'Dell', 'a tenant name with markup reads as typed');
    ok(pg.doc.querySelector('#rr-doors b') === null, 'and is never parsed as markup');
    eq(b[2], 'Jun 1, 2026 to month to month', 'open-ended lease');
    eq(b[4], '$0', 'a real zero balance stays $0');
    eq(pg.doc.querySelector('tr[data-unit="' + U2 + '"]').className, '', 'paid up: no colour');
    const c = doorCells(pg, U3);
    ok(/Empty/.test(c[1]) && c[3] === 'asking $1,100', 'empty door with its asking rent');
    ok(pg.doc.querySelector('[data-lease-new="' + U3 + '"]'), 'an empty door offers Add lease');
    const d = doorCells(pg, U4);
    ok(/Spoken for/.test(d[1]) && d[2] === 'starts Jan 1, 2027' && d[3] === '$800 from then', 'a spoken-for door: start date and future rent, not current income');
    const ending = pg.$('rr-ending').textContent;
    ok(/12 Rivergate Way · A/.test(ending) && /ends in 27 days/.test(ending), 'lease ending within 60 days listed (got ' + ending + ')');
    ok(!/· B/.test(ending), 'an open-ended lease is not ending');
    const arr = pg.$('rr-arrears').textContent;
    ok(/12 Rivergate Way · C/.test(arr) && /\$450/.test(arr) && /Aug 31, 2026/.test(arr), 'prior arrears listed');
    ok(pg.doc.querySelector('#rr-arrears [data-ledger="' + LS9 + '"]'), 'an ended lease with arrears opens its history');
    ok(pg.doc.querySelectorAll('[data-bill]').length === 2, 'each property can be billed');
    await click(pg.doc.querySelector('[data-flopen="property-file"]'));
    eq(pg.posted, [{ type: 'tcc:open-layer', layer: 'property-file' }], 'a cross-link asks the board to open the tile by id');
  }

  section('2a. money hidden for the role');
  {
    const pg = await makePage({ roll: withheldRoll(), leases: baseLeases().map((l) => Object.assign({}, l, { rent_amount: null, deposit_amount: null })) });
    const a = doorCells(pg, U1);
    eq(a[3], 'hidden for your role', 'rent hidden');
    eq(a[4], 'hidden for your role', 'owed hidden');
    eq(a[5], 'hidden for your role', 'lateness hidden');
    eq(a[1], 'Sam Rivers', 'the tenant name still shows');
    eq(pg.doc.querySelector('tr[data-unit="' + U1 + '"]').className, '', 'no colour when lateness is withheld');
    ok(/OWED NOWhidden for your role/.test(pg.$('rr-kpis').textContent), 'owed KPI hidden, not $0');
    ok(/hidden for your role/.test(pg.$('rr-arrears').textContent) && !/No money owed/.test(pg.$('rr-arrears').textContent), 'withheld arrears never say "no money owed"');
    eq(pg.doc.querySelectorAll('[data-bill]').length, 0, 'no bill button for a role that cannot see rent');
    const lrow = all(pg.doc.querySelector('tr[data-lease="' + LS1 + '"]'), 'td').map((t) => t.textContent);
    eq(lrow[3], 'hidden for your role', 'a lease rent withheld says hidden');
  }

  section('2b. degraded, failed, signed out');
  {
    const deg = { as_of: '2026-12-04', rows: [], prior_arrears: [], degraded: true, units_total: 0, occupancy_rate: null };
    const pg = await makePage({ roll: deg });
    ok(/database update/.test(pg.$('rr-note').textContent), 'degraded roll says a database update is missing');
    ok(!/No doors set up/.test(pg.$('rr-doors').textContent), 'a degraded roll never says "no doors"');
    eq(pg.$('rr-kpis').innerHTML, '', 'no zero KPIs on a degraded roll');
    const pg2 = await makePage({ api: (m, p) => (p.split('?')[0] === '/api/rent-roll' ? { ok: false, status: 503, data: { detail: 'x' } } : null) });
    ok(/database update/.test(pg2.$('rr-note').textContent), 'a 503 says a database update is missing');
    const pg3 = await makePage({ api: (m, p) => (p.split('?')[0] === '/api/rent-roll' ? { ok: false, status: 500, data: null } : null) });
    ok(/Couldn't load the rent roll/.test(pg3.$('rr-note').textContent) && !/No doors/.test(pg3.$('rr-doors').textContent), 'a failed read says so');
    const pg4 = await makePage({ authed: false });
    eq(pg4.$('rr-auth').style.display, 'block', 'signed out -> the sign-in card');
    eq(pg4.calls.length, 0, 'and nothing is asked of the server');
    const pg5 = await makePage({ roll: Object.assign(baseRoll(), { rows: [], units_total: 0, units_occupied: 0, units_vacant: 0, units_committed: 0, occupancy_rate: null, prior_arrears: [] }) });
    ok(/No doors set up yet/.test(pg5.$('rr-doors').textContent), 'a measured empty roll says no doors yet');
    ok(/OCCUPANCY—/.test(pg5.$('rr-kpis').textContent), 'occupancy with no doors is a dash, not 0%');
  }

  section('2c. tenants');
  {
    let occAnswer = null;
    const pg = await makePage({ api: (m, p) => (/^\/api\/occupants/.test(p) && m !== 'GET' ? occAnswer : null) });
    const rows = all(pg.$('rr-occs'), 'tr[data-occ]');
    eq(rows.length, 2, 'two tenants listed');
    pg.$('of_name').value = '';
    await click(pg.$('of-save'));
    ok(/needs a name/.test(pg.$('of-msg').textContent), 'a tenant without a name is refused on the screen');
    ok(!pg.calls.some((c) => c[0] === 'POST'), 'nothing sent');
    pg.$('of_name').value = 'Lee Rivergate'; pg.$('of_phone').value = '555-0199';
    occAnswer = { ok: false, status: 403, data: { detail: "these fields are principal-only and require the 'occupant_pii' clearance: ['phone']" } };
    await click(pg.$('of-save'));
    eq(pg.calls.find((c) => c[0] === 'POST')[2], { full_name: 'Lee Rivergate', phone: '555-0199' }, 'POST /api/occupants with only the filled fields');
    ok(/contact details/.test(pg.$('of-msg').textContent), '403 contact details in plain words');
    occAnswer = null;
    await click(pg.$('of-save'));
    ok(/Saved/.test(pg.$('of-msg').textContent), 'saved');
    eq(pg.$('of_name').value, '', 'the form is cleared');

    await click(pg.doc.querySelector('[data-occ-edit="' + O1 + '"]'));
    eq(pg.$('of_name').value, 'Sam Rivers', 'edit fills the form');
    eq(pg.$('of_phone').value, '555-0100', 'with the phone');
    pg.$('of_email').value = '';
    await click(pg.$('of-save'));
    const patch = pg.calls.find((c) => c[0] === 'PATCH');
    eq(patch && [patch[1], patch[2]], ['/api/occupants/' + O1, { email: null }], 'edit sends only the cleared email');

    occAnswer = { ok: false, status: 409, data: { detail: 'this occupant has lease history' } };
    await click(pg.doc.querySelector('[data-occ-del="' + O1 + '"]'));
    ok(pg.calls.some((c) => c[0] === 'DELETE' && c[1] === '/api/occupants/' + O1), 'remove sends DELETE');
    ok(/lease history/.test(pg.$('rr-occmsg').textContent), '409 lease history in plain words');
  }

  section('2c. a tenant whose contact details are hidden');
  {
    const pg = await makePage({ occs: [{ id: O1, full_name: 'Sam Rivers', phone: null, email: null, pii_visible: false }] });
    const cells = all(pg.doc.querySelector('tr[data-occ="' + O1 + '"]'), 'td').map((t) => t.textContent);
    eq([cells[1], cells[2]], ['hidden for your role', 'hidden for your role'], 'hidden phone and email say so');
    await click(pg.doc.querySelector('[data-occ-edit="' + O1 + '"]'));
    ok(pg.$('of_phone').disabled && pg.$('of_email').disabled, 'hidden fields cannot be edited');
    pg.$('of_name').value = 'Sam Rivers Jr';
    await click(pg.$('of-save'));
    eq(pg.calls.find((c) => c[0] === 'PATCH')[2], { full_name: 'Sam Rivers Jr' }, 'only the name is sent');
  }

  section('2d. leases');
  {
    let leaseAnswer = null;
    const pg = await makePage({ api: (m, p) => (/^\/api\/leases/.test(p) && m !== 'GET' ? leaseAnswer : null) });
    eq(all(pg.$('rr-leases'), 'tr[data-lease]').length, 2, 'two leases listed');
    const l1 = all(pg.doc.querySelector('tr[data-lease="' + LS1 + '"]'), 'td').map((t) => t.textContent);
    eq([l1[0], l1[1], l1[3], l1[4]], ['12 Rivergate Way · A', 'Sam Rivers', '$1,200', 'Active'], 'lease row: door, tenant, rent, status');

    await click(pg.doc.querySelector('[data-lease-new="' + U3 + '"]'));
    eq(pg.$('lf_unit').value, U3, 'Add lease on an empty door picks that door');
    await click(pg.$('lf-save'));
    ok(/start date/.test(pg.$('lf-msg').textContent), 'no start date refused on the screen');
    pg.$('lf_start').value = '2026-12-15'; pg.$('lf_end').value = '2026-12-01';
    await click(pg.$('lf-save'));
    ok(/can't end before it starts/.test(pg.$('lf-msg').textContent), 'end before start refused');
    pg.$('lf_end').value = '2027-12-14';
    await click(pg.$('lf-save'));
    ok(/Pick the tenant/.test(pg.$('lf-msg').textContent), 'no tenant refused');
    pg.$('lf_occ').value = O2;
    await click(pg.$('lf-save'));
    ok(/monthly rent/.test(pg.$('lf-msg').textContent), 'no rent refused');
    ok(!pg.calls.some((c) => c[0] === 'POST'), 'nothing sent while the form is incomplete');
    pg.$('lf_rent').value = '1,100'; pg.$('lf_due').value = '3';
    leaseAnswer = { ok: false, status: 409, data: { detail: 'this unit already has an active lease overlapping those dates' } };
    await click(pg.$('lf-save'));
    eq(pg.calls.find((c) => c[0] === 'POST')[2], { unit_id: U3, occupant_id: O2, starts_on: '2026-12-15', rent_amount: 1100, status: 'active', ends_on: '2027-12-14', rent_due_day: 3 }, 'POST /api/leases with the door, tenant, dates and rent');
    ok(/back-to-back leases can't share a day/.test(pg.$('lf-msg').textContent), '409 overlap in plain words');
    leaseAnswer = null;
    const rollReads = pg.calls.filter((c) => c[1].split('?')[0] === '/api/rent-roll').length;
    await click(pg.$('lf-save'));
    ok(/Saved/.test(pg.$('lf-msg').textContent), 'saved');
    eq(pg.calls.filter((c) => c[1].split('?')[0] === '/api/rent-roll').length, rollReads + 1, 'a saved lease re-reads the roll');

    await click(pg.doc.querySelector('[data-lease-edit="' + LS1 + '"]'));
    eq(pg.$('lf_rent').value, '1200', 'edit fills the rent');
    ok(pg.$('lf_unit').disabled && pg.$('lf_occ').disabled, 'door and tenant cannot be changed on an existing lease');
    pg.$('lf_status').value = 'ended'; pg.$('lf_dep').value = '';
    await click(pg.$('lf-save'));
    const patch = pg.calls.find((c) => c[0] === 'PATCH');
    eq(patch && [patch[1], patch[2]], ['/api/leases/' + LS1, { deposit_amount: null, status: 'ended' }], 'edit sends only what changed (status, cleared deposit)');

    await click(pg.doc.querySelector('[data-lease-edit="' + LS2 + '"]'));
    await click(pg.$('lf-save'));
    ok(/Nothing changed/.test(pg.$('lf-msg').textContent), 'an untouched edit sends nothing');

    leaseAnswer = { ok: false, status: 409, data: { detail: "an active lease must be ended (status='ended'), not deleted — deleting it would erase the rent-roll history" } };
    await click(pg.doc.querySelector('[data-lease-del="' + LS1 + '"]'));
    ok(pg.calls.some((c) => c[0] === 'DELETE' && c[1] === '/api/leases/' + LS1), 'remove sends DELETE /api/leases/{id}');
    ok(/Mark it Ended/.test(pg.$('rr-leasemsg').textContent), '409 active lease in plain words');
    leaseAnswer = { ok: false, status: 409, data: { detail: 'this lease has rent-ledger entries — deleting it would erase the money history' } };
    await click(pg.doc.querySelector('[data-lease-del="' + LS1 + '"]'));
    ok(/rent history/.test(pg.$('rr-leasemsg').textContent), '409 ledger entries in plain words');
  }

  section('2d. a lease whose rent is hidden keeps its rent on edit');
  {
    const pg = await makePage({ leases: baseLeases().map((l) => Object.assign({}, l, { rent_amount: null, deposit_amount: null })) });
    await click(pg.doc.querySelector('[data-lease-edit="' + LS1 + '"]'));
    eq(pg.$('lf_rent').value, '', 'hidden rent is not shown');
    ok(/hidden for your role/.test(pg.$('lf_rent').placeholder), 'the field says why');
    pg.$('lf_notes').value = 'renewal offered';
    await click(pg.$('lf-save'));
    eq(pg.calls.find((c) => c[0] === 'PATCH')[2], { notes: 'renewal offered' }, 'neither the rent nor the deposit is sent as cleared');
  }

  section('2e. rent history (books only)');
  {
    let ledAnswer = null;
    const ledger = [
      { id: 'e1', lease_id: LS1, due_on: '2026-11-01', kind: 'charge', amount: 1200 },
      { id: 'e2', lease_id: LS1, due_on: '2026-12-01', kind: 'charge', amount: 1200 },
      { id: 'e3', lease_id: LS1, due_on: '2026-11-20', kind: 'payment', amount: 1200, memo: 'check <101>' },
    ];
    const pg = await makePage({ ledger, api: (m, p) => (/^\/api\/rent-ledger/.test(p) && m !== 'GET' ? ledAnswer : null) });
    await click(pg.doc.querySelector('tr[data-unit="' + U1 + '"] [data-ledger="' + LS1 + '"]'));
    ok(pg.calls.some((c) => c[1] === '/api/rent-ledger?lease_id=' + LS1), 'reads GET /api/rent-ledger?lease_id=');
    eq(pg.$('rr-ledger-card').style.display, '', 'the history opens');
    ok(/12 Rivergate Way · A — Sam Rivers/.test(pg.$('rr-ledger-title').textContent), 'titled with the door and tenant');
    const lines = all(pg.$('rr-ledger'), 'tr[data-entry]').map((tr) => all(tr, 'td').map((t) => t.textContent));
    eq(lines.map((l) => [l[1], l[2], l[3]]), [['Rent charge', '+$1,200', '$1,200'], ['Payment', '−$1,200', '$0'], ['Rent charge', '+$1,200', '$1,200']], 'oldest first with the balance after each line');
    eq(lines[1][4], 'check <101>', 'a note with markup reads as typed');
    eq(pg.$('rr-ledger-total').textContent, '$1,200 owed on this lease as of Dec 4, 2026.', 'the balance in words, as of the roll date');
    eq(pg.$('led_date').value, '2026-12-04', 'the date starts at the roll date');

    pg.$('led_amount').value = '';
    await click(pg.$('led-save'));
    ok(/Enter the amount/.test(pg.$('rr-ledmsg').textContent), 'no amount refused');
    pg.$('led_amount').value = '600'; pg.$('led_memo').value = 'partial';
    await click(pg.$('led-save'));
    eq(pg.calls.find((c) => c[0] === 'POST' && c[1] === '/api/rent-ledger')[2], { lease_id: LS1, kind: 'payment', amount: 600, due_on: '2026-12-04', memo: 'partial' }, 'record a payment: POST /api/rent-ledger');
    ok(/Payment of \$600 written in the books\. No money moved\./.test(pg.$('rr-ledmsg').textContent), 'says it is books only');

    pg.$('led_kind').value = 'charge'; pg.$('led_amount').value = '1200'; pg.$('led_date').value = '2026-12-01';
    ledAnswer = { ok: false, status: 409, data: { detail: 'this lease already has a rent charge for that month' } };
    await click(pg.$('led-save'));
    ok(/already has a rent charge for that month/.test(pg.$('rr-ledmsg').textContent), '409 second charge in plain words');
    ledAnswer = null;
    pg.$('led_kind').value = 'credit'; pg.$('led_amount').value = '50';
    await click(pg.$('led-save'));
    const credit = pg.calls.filter((c) => c[0] === 'POST' && c[1] === '/api/rent-ledger').pop();
    eq(credit[2].kind, 'credit', 'add a credit');
    ok(/Credit of \$50/.test(pg.$('rr-ledmsg').textContent), 'credit saved');

    await click(pg.doc.querySelector('[data-led-del="e3"]'));
    ok(pg.calls.some((c) => c[0] === 'DELETE' && c[1] === '/api/rent-ledger/e3'), 'remove an entry');
    await click(pg.doc.querySelector('[data-ledger-close]'));
    eq(pg.$('rr-ledger-card').style.display, 'none', 'close puts the history away');
  }

  section('2e. rent history hidden for the role, or not set up');
  {
    const pg = await makePage({ api: (m, p) => (/^\/api\/rent-ledger\?/.test(p) ? { ok: false, status: 403, data: { detail: "sensitive financials require the 'financials_sensitive' clearance" } } : null) });
    await click(pg.doc.querySelector('[data-lease-edit="' + LS1 + '"]').parentNode.querySelector('[data-ledger]'));
    ok(/Rent history is hidden for your role/.test(pg.$('rr-ledger').textContent), '403 says hidden for your role');
    eq(pg.$('rr-ledger-form').style.display, 'none', 'and offers no entry form');
    const closeBtn = pg.doc.querySelector('#rr-ledger-card [data-ledger-close]');
    ok(closeBtn && !pg.$('rr-ledger-form').contains(closeBtn), 'the Close button sits outside the entry form, so it shows when the history is refused');
    await click(closeBtn);
    eq(pg.$('rr-ledger-card').style.display, 'none', 'a refused history can still be closed');
    const pg2 = await makePage({ api: (m, p) => (/^\/api\/rent-ledger\?/.test(p) ? { ok: false, status: 503, data: { detail: 'rent ledger is not enabled yet (migration 034 pending)' } } : null) });
    await click(pg2.doc.querySelector('[data-ledger="' + LS1 + '"]'));
    ok(/database update/.test(pg2.$('rr-ledger').textContent), '503 says a database update is missing');
  }

  section('2e. a charge not due yet does not contradict the door');
  {
    const pg = await makePage({ ledger: [{ id: 'f1', lease_id: LS2, due_on: '2026-12-15', kind: 'charge', amount: 950 }] });
    await click(pg.doc.querySelector('[data-ledger="' + LS2 + '"]'));
    eq(pg.$('rr-ledger-total').textContent, 'Nothing owed on this lease as of Dec 4, 2026. A further $950 is dated later and is not due yet.', 'headline as of today, with the later charge named');
    ok(/not due yet/.test(all(pg.$('rr-ledger'), 'tr[data-entry]')[0].textContent), 'the future line is marked not due yet');
    eq(doorCells(pg, U2)[4], '$0', 'and the door still says $0 owed');
  }

  section('2f. bill this month');
  {
    let genAnswer = { ok: true, status: 201, data: { year: 2026, month: 12, eligible_leases: 2, created: 2, entries: ['x', 'y'] } };
    const pg = await makePage({ api: (m, p) => (p === '/api/rent-ledger/generate' ? genAnswer : null) });
    await click(pg.doc.querySelector('[data-bill="' + P1 + '"]'));
    eq(pg.calls.find((c) => c[1] === '/api/rent-ledger/generate')[2], { property_id: P1, year: 2026, month: 12 }, 'bills the roll month for that property');
    ok(/Billed 2 leases for December 2026/.test(pg.$('rr-billmsg').textContent) && /no money moved/.test(pg.$('rr-billmsg').textContent), 'billed, books only');
    genAnswer = { ok: true, status: 201, data: { year: 2026, month: 12, eligible_leases: 2, created: 0, entries: [] } };
    await click(pg.doc.querySelector('[data-bill="' + P1 + '"]'));
    ok(/^Already billed/.test(pg.$('rr-billmsg').textContent), 'a second run says already billed');
    genAnswer = { ok: false, status: 403, data: { detail: 'requires edit access to this property (view is read-only)' } };
    await click(pg.doc.querySelector('[data-bill="' + P1 + '"]'));
    ok(/can't change it/.test(pg.$('rr-billmsg').textContent), '403 view only');
    genAnswer = { ok: false, status: 503, data: { detail: 'rent ledger is not enabled yet (migration 034 pending)' } };
    await click(pg.doc.querySelector('[data-bill="' + P1 + '"]'));
    ok(/database update/.test(pg.$('rr-billmsg').textContent), '503 database update');

    // C-1: P2's only active lease starts next month; the API still counts it in eligible_leases
    const LS3 = 'bbbbbbbb-0000-0000-0000-000000000003';
    const leases = baseLeases().concat([{ id: LS3, unit_id: U4, occupant_id: O1, starts_on: '2027-01-01', ends_on: null, rent_amount: 800, rent_due_day: 1, deposit_amount: null, status: 'active', notes: null }]);
    const pg2 = await makePage({ leases, api: (m, p) => (p === '/api/rent-ledger/generate' ? { ok: true, status: 201, data: { year: 2026, month: 12, eligible_leases: 1, created: 0, entries: [] } } : null) });
    await click(pg2.doc.querySelector('[data-bill="' + P2 + '"]'));
    eq(pg2.$('rr-billmsg').textContent, 'Nothing was billed: no active lease on this property runs in December 2026.', 'a future-dated lease is never reported as already billed');
    const pg3 = await makePage({ api: (m, p) => (p === '/api/leases' ? { ok: false, status: 500, data: null } : (p === '/api/rent-ledger/generate' ? { ok: true, status: 201, data: { year: 2026, month: 12, eligible_leases: 1, created: 0, entries: [] } } : null)) });
    await click(pg3.doc.querySelector('[data-bill="' + P2 + '"]'));
    ok(!/Already billed/.test(pg3.$('rr-billmsg').textContent) && /or no active lease runs this month/.test(pg3.$('rr-billmsg').textContent), 'leases not loaded: honest words, no "already billed" claim');
  }

  section('2h. settings that arrive before the roll keep the loading line');
  {
    let release;
    const slow = new Promise((res) => { release = res; });
    const pg = await makePage({ api: (m, p) => (p.split('?')[0] === '/api/rent-roll' ? slow : null) });
    pg.win.rrApplySettings({ grace_days: 3 });
    await settle();
    eq(pg.$('rr-loading').style.display, '', 'the loading line stays while the roll is on its way');
    release({ ok: true, status: 200, data: baseRoll() });
    await settle();
    eq(pg.$('rr-loading').style.display, 'none', 'and goes once the roll arrives');
    ok(all(pg.$('rr-doors'), '.rr-grp').length === 2, 'the doors draw');
  }

  section('2g. settings change the colours and the ending-soon window');
  {
    const pg = await makePage();
    pg.win.rrApplySettings({ grace_days: 5, late_red_days: 40, expiring_soon_days: 7 });
    await settle();
    eq(pg.doc.querySelector('tr[data-unit="' + U1 + '"]').className, 'rr-late', 'red moved to 40 days: 33 days is late, not red');
    ok(/33 days late$/.test(doorCells(pg, U1)[5]), 'and the words follow');
    ok(/No lease ends in the next 7 days/.test(pg.$('rr-ending').textContent), 'a 7-day window leaves out the lease ending in 27 days');
    pg.win.rrApplySettings({ grace_days: 30, late_red_days: 60, expiring_soon_days: 30 });
    await settle();
    eq(pg.doc.querySelector('tr[data-unit="' + U1 + '"]').className, 'rr-late', '33 days with 30 grace days is late');
    pg.win.rrApplySettings({ grace_days: 30, late_red_days: 60, expiring_soon_days: 30 });
    ok(/Rows turn yellow after 30 grace days and red at 60 days late/.test(pg.$('rr-legend').textContent), 'the legend names the settings');
    ok(/12 Rivergate Way · A/.test(pg.$('rr-ending').textContent), 'a 30-day window lists the lease ending in 27 days');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: test crashed: ' + (e && e.stack || e)); process.exit(1); });
