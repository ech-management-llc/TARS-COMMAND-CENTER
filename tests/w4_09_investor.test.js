'use strict';
/* W4-09 — the Investor Reporting screen (layers/investor-reporting/artifact/index.html) and its client
   (shared/fl-api-investor.js). Plain node, no dependencies. Run:  node tests/w4_09_investor.test.js  (exit 1 on failure)

   1. the client: every path and method exactly; packets are read-only
   2. pure rules: money (null is never "$0"), irrText, problemText / stateOf per status, eventPayload, quarters,
      the Ask-Margo message, esc escapes all five characters
   3. the screen against tests/mini_dom.js with a fake flApi: signed out (no calls), add-on not active, no clearance,
      not set up (503), error, empty, live; the capital-event form sends exactly the W4-08 body and refuses a
      negative amount with no request; the ask button posts the exact tcc:ask-tars message; a '<script>' investor
      name renders inert
   4. static scan: no banned words, no static $0, no inline handlers, no localStorage entitlement flip; EMPLOYEE.md
   Made-up data only (the Rivergate set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PAGE_REL = 'layers/investor-reporting/artifact/index.html';
const HTML = read(PAGE_REL);
const HELPER_SRC = read('shared/fl-api-investor.js');
const IR = require(path.join(ROOT, 'shared/fl-api-investor.js'));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 30); i++) await tick(); }

const BASE = '/api/investor-reporting';
const ADDON_403 = { ok: false, status: 403, data: { detail: "The 'investor_reporting' add-on is not active for this account." } };
const CLEAR_403 = { ok: false, status: 403, data: { detail: "sensitive financials require the 'financials_sensitive' clearance" } };
const NOT_SET_UP = { ok: false, status: 503, data: { detail: 'Investor reporting is not set up on this account yet (a database update is pending).' } };
const INV_ID = '11111111-1111-4111-8111-111111111111';

function statement(investors) {
  return { period: '2026-Q3', period_start: '2026-07-01', period_end: '2026-09-30', entity_code: null, investor_id: null,
    investors: investors, entities: [], totals: { investors: investors.length, contributed: 0, distributed: 0, return_of_capital: 0, net_cash_in: 0 },
    left_out: ['no transactions recorded for RIV1 this quarter, so its property income is not known'], sends: 'off' };
}
const ALDER = { investor_id: INV_ID, name: 'Alder Rivergate', stakes: [{ entity_code: 'RIV1', pct: 60, unfunded_commitment: null, noi_share_period: null }],
  totals: { contributed: 60000, distributed: null, return_of_capital: 0, net_cash_in: 60000, irr: null, irr_status: 'unknown',
    missing: ['no recorded value for RIV1'], irr_basis: 'estimated: recorded cash flows plus your share of recorded equity as of an unknown date' } };

function inlineScript(marker) {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf(marker) >= 0) return m[1]; }
  throw new Error('no inline script with ' + marker);
}
function bodyMarkup() { const b = HTML.indexOf('<body>'), s = HTML.indexOf('<script', b); return HTML.slice(b + 6, s); }

/* load(opts): the page body, the real helper and the screen's inline script in a vm context.
   opts.authed (default true); opts.respond(m, p, b) -> the callX answer; opts.me -> flMe.read() answer. */
function load(opts) {
  opts = opts || {};
  const doc = createDocument(bodyMarkup());
  const calls = [], posts = [];
  const win = { document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, Date, Number, String, JSON, Math, Array, Object, RegExp,
    encodeURIComponent, isFinite, addEventListener() {} };
  win.window = win;
  win.location = { origin: 'https://board.test' };
  win.parent = { postMessage(msg, origin) { posts.push({ msg, origin }); } };
  win.flApi = {
    authed: () => opts.authed !== false,
    callX: (m, p, b) => { calls.push({ m, p, b }); return Promise.resolve((opts.respond && opts.respond(m, p, b)) || { ok: false, status: 0, data: null }); },
  };
  win.flMe = { read: () => Promise.resolve(opts.me || { ok: true, status: 200, data: { role: 'owner' } }) };
  win.confirms = [];
  win.confirm = (q) => { win.confirms.push(q); return opts.confirm ? opts.confirm(q) : true; };
  win.flEntities = { listX: () => Promise.resolve({ ok: true, status: 200, data: [{ code: 'RIV1', name: 'Rivergate One LLC' }] }) };
  const ctx = vm.createContext(win);
  vm.runInContext(HELPER_SRC, ctx, { filename: 'fl-api-investor.js' });
  vm.runInContext(inlineScript('W4-09 investor screen'), ctx, { filename: PAGE_REL });
  const $ = (id) => doc.getElementById(id);
  return { doc, win, calls, posts, $, text: (id) => ($(id) ? $(id).textContent.replace(/\s+/g, ' ').trim() : '') };
}
function live(over) {
  return (m, p) => {
    if (over && over(m, p)) return over(m, p);
    if (p.indexOf(BASE + '/statements') === 0) return { ok: true, status: 200, data: statement([ALDER]) };
    if (p === BASE + '/investors') return { ok: true, status: 200, data: [{ id: INV_ID, display_name: 'Alder Rivergate', kind: 'individual', email: null, phone: null, status: 'active' }] };
    if (p === BASE + '/stakes') return { ok: true, status: 200, data: [] };
    if (p === BASE + '/capital-events') return { ok: true, status: 200, data: [] };
    if (p === BASE + '/packets') return { ok: true, status: 200, data: { packets: [{ id: 'p1', period: '2026-Q2', entity_code: 'RIV1', status: 'final', headline: 'Q2 at Rivergate' }], sends: 'off' } };
    return { ok: true, status: 201, data: {} };
  };
}

(async () => {
  section('1. the client: paths and methods');
  {
    const calls = [];
    const fake = { callX: (m, p, b) => { calls.push([m, p, b === undefined ? null : b]); return Promise.resolve({ ok: true, status: 200, data: {} }); } };
    const ctx = vm.createContext({ console, Promise, encodeURIComponent, isFinite, Number, String, Math, Date, Array, Object, RegExp, JSON });
    ctx.window = ctx; ctx.flApi = fake;
    vm.runInContext(HELPER_SRC, ctx);
    const F = ctx.flInvestor;
    await F.statements({ period: '2026-Q3', entity_code: 'RIV 1', investor_id: '' });
    await F.statements();
    await F.investors.list(); await F.investors.create({ display_name: 'x' }); await F.investors.update('a/b', { kind: 'trust' }); await F.investors.del('i1');
    await F.stakes.list({ entity_code: 'RIV1' }); await F.stakes.create({}); await F.stakes.update('s1', {}); await F.stakes.del('s1');
    await F.capitalEvents.list(); await F.capitalEvents.create({}); await F.capitalEvents.update('e1', {}); await F.capitalEvents.del('e1');
    await F.packets.list();
    eq(calls.map((c) => c[0] + ' ' + c[1]), [
      'GET /api/investor-reporting/statements?period=2026-Q3&entity_code=RIV%201',
      'GET /api/investor-reporting/statements',
      'GET /api/investor-reporting/investors', 'POST /api/investor-reporting/investors',
      'PATCH /api/investor-reporting/investors/a%2Fb', 'DELETE /api/investor-reporting/investors/i1',
      'GET /api/investor-reporting/stakes?entity_code=RIV1', 'POST /api/investor-reporting/stakes',
      'PATCH /api/investor-reporting/stakes/s1', 'DELETE /api/investor-reporting/stakes/s1',
      'GET /api/investor-reporting/capital-events', 'POST /api/investor-reporting/capital-events',
      'PATCH /api/investor-reporting/capital-events/e1', 'DELETE /api/investor-reporting/capital-events/e1',
      'GET /api/investor-reporting/packets'], 'every path and method');
    eq(Object.keys(F.packets), ['list'], 'packets are read-only on this screen');
    eq(F.PATHS, { statements: BASE + '/statements', investors: BASE + '/investors', stakes: BASE + '/stakes',
      capitalEvents: BASE + '/capital-events', packets: BASE + '/packets' }, 'one path table');
    const none = vm.createContext({ Promise, encodeURIComponent, Number, String, Math, Date, Array, Object, RegExp, JSON, isFinite });
    none.window = none;
    vm.runInContext(HELPER_SRC, none);
    eq(await none.flInvestor.statements({}), { ok: false, status: 0, data: null }, 'no flApi on the page: status 0, never a throw');
    const throwing = vm.createContext({ Promise, encodeURIComponent, Number, String, Math, Date, Array, Object, RegExp, JSON, isFinite });
    throwing.window = throwing; throwing.flApi = { callX: () => Promise.reject(new Error('x')) };
    vm.runInContext(HELPER_SRC, throwing);
    eq(await throwing.flInvestor.packets.list(), { ok: false, status: 0, data: null }, 'a rejected call: status 0');
  }

  section('2. pure rules');
  {
    eq(IR.money(null), 'not known yet', 'null money is not known yet');
    eq(IR.money(undefined, true), 'hidden for your role', 'withheld money says so');
    ok(IR.money(null) !== '$0' && IR.money(null, true).indexOf('$') < 0, 'null is never $0');
    eq(IR.money(0), '$0.00', 'a recorded 0 is $0.00');
    eq(IR.money(1234.5), '$1,234.50', 'dollars');
    eq(IR.money(-50), '-$50.00', 'negative');
    eq(IR.irrText({ irr: null, irr_status: 'unknown', missing: ['no recorded value for RIV1', 'did not converge'] }),
      'Not known: no recorded value for RIV1; did not converge', 'irr unknown text');
    eq(IR.irrText({ irr: 0.123456, irr_status: 'measured', missing: [] }), '12.3% (estimate)', 'a measured irr is an estimate');
    eq(IR.irrText({ irr: 0.5, irr_status: 'unknown', missing: [] }), 'Not known: the figures it needs are not recorded', 'unknown status wins over a number');
    eq(IR.problemText({ status: 401 }), 'Sign in to the Command Center to see investor reporting.', '401');
    eq(IR.problemText(ADDON_403), 'Investor Reporting is an add-on that is not active on this account.', '403 add-on');
    eq(IR.problemText(CLEAR_403), 'Your role does not include sensitive financials.', '403 clearance');
    eq(IR.problemText(NOT_SET_UP), 'Investor reporting is not set up on this account yet.', '503');
    eq(IR.problemText({ status: 0 }), 'Could not reach the server.', '0');
    eq(IR.problemText(null), 'Could not reach the server.', 'no answer at all');
    eq(IR.problemText({ status: 422, data: { detail: 'a capital event is recorded after it happens' } }),
      'The server refused it: a capital event is recorded after it happens', '422 carries the reason');
    eq(['signin', 'addon', 'clearance', 'notsetup', 'error', 'error'].join(),
      [IR.stateOf({ status: 401 }), IR.stateOf(ADDON_403), IR.stateOf(CLEAR_403), IR.stateOf(NOT_SET_UP), IR.stateOf({ status: 500 }), IR.stateOf({ status: 0 })].join(),
      'stateOf maps each status to its screen');
    const today = new Date(2026, 11, 11);
    const good = { investor_id: INV_ID, entity_code: 'RIV1', kind: 'distribution', amount: '$1,250.50', event_date: '2026-11-30', memo: ' Q3 payout ' };
    eq(IR.eventPayload(good, today), { ok: true, body: { investor_id: INV_ID, entity_code: 'RIV1', kind: 'distribution', amount: 1250.5, event_date: '2026-11-30', memo: 'Q3 payout' } }, 'the event body');
    eq(Object.keys(IR.eventPayload(good, today).body), ['investor_id', 'entity_code', 'kind', 'amount', 'event_date', 'memo'], 'exactly the W4-08 keys');
    [{ amount: '-5' }, { amount: '0' }, { amount: 'abc' }, { amount: '1.234' }, { kind: 'transfer' }, { kind: '' }, { investor_id: 'x' },
      { entity_code: '' }, { event_date: '2026-02-30' }, { event_date: '2026-12-12' }, { event_date: '' }].forEach((bad) => {
      ok(!IR.eventPayload(Object.assign({}, good, bad), today).ok, 'refused: ' + JSON.stringify(bad));
    });
    eq(IR.eventPayload(Object.assign({}, good, { memo: '' }), today).body.memo, null, 'a blank note is null');
    eq(IR.lastCompletedQuarter(today), '2026-Q3', 'last completed quarter');
    eq(IR.lastCompletedQuarter(new Date(2026, 1, 1)), '2025-Q4', 'January rolls back a year');
    eq(IR.quarters(today, 5), ['2026-Q3', '2026-Q2', '2026-Q1', '2025-Q4', '2025-Q3'], 'the quarter list');
    eq(IR.askMargoMessage('2026-Q3', 'Rivergate One LLC'),
      { type: 'tcc:ask-tars', prompt: 'Ask Margo to draft the investor update for 2026-Q3 (Rivergate One LLC).' }, 'the ask message');
    eq(IR.esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;', 'esc escapes all five');
  }

  section('3. the screen');
  {
    const W = load({ authed: false });
    await settle();
    eq(W.calls.length, 0, 'signed out: zero calls');
    eq(W.$('ir-state').getAttribute('data-state'), 'signin', 'signed out: the sign-in card');
    ok(/Sign in to the Command Center/.test(W.text('ir-state')), 'signed out: its wording');
    W.doc.querySelector('[data-act="signin"]').dispatchEvent(new Event('click', { bubbles: true }));
    eq(W.posts.map((p) => p.msg.type), ['tcc:signin:request'], 'the sign-in button asks the board for the shared sign-in');
    eq(W.posts.map((p) => p.origin), ['https://board.test'], 'messages go to the board\'s own origin, never "*"');
  }
  const STATES = [
    ['addon', ADDON_403, 'Investor Reporting is an add-on that is not active on this account.'],
    ['clearance', CLEAR_403, 'Your role does not include sensitive financials.'],
    ['notsetup', NOT_SET_UP, 'Investor reporting is not set up on this account yet.'],
    ['error', { ok: false, status: 500, data: { detail: 'x' } }, 'Something went wrong loading investor reporting. Try again in a moment.'],
    ['error', { ok: false, status: 0, data: null }, 'Could not reach the server.'],
  ];
  for (const [state, res, words] of STATES) {
    const W = load({ respond: (m, p) => (p.indexOf('/statements') >= 0 ? res : null) });
    await settle();
    eq(W.$('ir-state').getAttribute('data-state'), state, state + ': its screen');
    ok(W.text('ir-state').indexOf(words) >= 0, state + ': its wording (' + W.text('ir-state') + ')');
    eq(W.$('ir-live').style.display, 'none', state + ': the live screen stays hidden');
    eq(W.calls.length, 1, state + ': nothing else is read');
  }
  {
    const W = load({ respond: live((m, p) => (p.indexOf('/statements') >= 0 ? { ok: true, status: 200, data: statement([]) } : (p === BASE + '/investors' ? { ok: true, status: 200, data: [] } : null))) });
    await settle();
    ok(/No investors recorded yet/.test(W.text('ir-statement')), 'empty: the statement says no investors recorded yet');
    ok(/No investors recorded yet/.test(W.text('ir-investors')), 'empty: the investor list says so too');
    ok(/Add one below/.test(W.text('ir-statement')), 'empty: the owner is pointed at the form');
  }
  {
    const W = load({ me: { ok: true, status: 200, data: { role: 'user' } },
      respond: live((m, p) => (p.indexOf('/statements') >= 0 ? { ok: true, status: 200, data: statement([]) } : null)) });
    await settle();
    ok(/No investors recorded yet\./.test(W.text('ir-statement')) && !/Add one below/.test(W.text('ir-statement')),
      'empty for a member: no "Add one below" (the form is hidden) (' + W.text('ir-statement') + ')');
  }
  {
    const picked = Object.assign(statement([]), { entity_code: 'RIV1' });
    const W = load({ respond: live((m, p) => (p.indexOf('/statements') >= 0 ? { ok: true, status: 200, data: picked } : null)) });
    await settle();
    eq(W.text('ir-statement'), 'No investor has a stake or capital event in Rivergate One LLC for this quarter.',
      'a company with no investor in it says so, not "No investors recorded yet"');
  }
  for (const [state, res] of [['signin', { ok: false, status: 401, data: null }], ['addon', ADDON_403], ['clearance', CLEAR_403], ['notsetup', NOT_SET_UP]]) {
    let stmt = { ok: true, status: 200, data: statement([ALDER]) };
    const W = load({ respond: live((m, p) => (p.indexOf('/statements') >= 0 ? stmt : null)) });
    await settle();
    eq(W.$('ir-live').style.display, '', state + ' after a picker change: the screen was live first');
    stmt = res;
    W.$('ir-period').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    eq(W.$('ir-state').getAttribute('data-state'), state, state + ' after a picker change: its screen, not a stuck "Loading"');
    eq(W.$('ir-live').style.display, 'none', state + ' after a picker change: the live screen is hidden');
  }
  {
    const W = load({ respond: live() });
    await settle();
    eq(W.$('ir-state').style.display, 'none', 'live: no state card');
    eq(W.calls[0].p, BASE + '/statements?period=' + IR.lastCompletedQuarter(new Date()), 'live: the default quarter is the last completed one');
    const st = W.text('ir-statement');
    ok(/Alder Rivergate/.test(st) && /Contributed: \$60,000\.00/.test(st), 'live: the investor row with contributed');
    ok(/Distributed: not known yet/.test(st), 'live: a null figure reads not known yet');
    ok(st.indexOf('$0 ') < 0 && !/Distributed: \$0/.test(st), 'live: null is never $0');
    ok(/Return of capital: \$0\.00/.test(st), 'live: a recorded 0 is $0.00');
    ok(/Not known: no recorded value for RIV1/.test(st), 'live: the IRR unknown text');
    ok(/estimated: recorded cash flows/.test(st), 'live: the IRR basis line');
    ok(/share of quarter property income/.test(st) && /unfunded commitment not known yet/.test(st), 'live: income share and unfunded commitment');
    ok(/no transactions recorded for RIV1/.test(W.text('ir-leftout')), 'live: left_out is listed');
    ok(/Nothing on this screen sends anything to investors\./.test(W.text('ir-statement-card')), 'live: the footer');
    ok(/Approved, not sent/.test(W.text('ir-packets')) && /Q2 at Rivergate/.test(W.text('ir-packets')), 'live: approved updates read Approved, not sent');
    ok(/This records money that already moved\. It does not move money\./.test(W.text('ev-label')), 'live: the capital events label');
    ok(/contact: not recorded/.test(W.text('ir-investors')), 'live: the owner sees an empty contact as not recorded');

    // the capital-event form
    const before = W.calls.length;
    W.$('ev_investor').innerHTML = '<option value="' + INV_ID + '" selected>Alder</option>';
    W.$('ev_company').innerHTML = '<option value="RIV1" selected>Rivergate One</option>';
    W.$('ev_kind').innerHTML = '<option value="contribution" selected>Contribution</option>';
    W.$('ev_amount').setAttribute('value', '-500');
    W.$('ev_date').setAttribute('value', '2026-01-15');
    W.$('ev_memo').setAttribute('value', 'wire in');
    W.$('ev-save').dispatchEvent(new Event('click', { bubbles: true }));
    await settle();
    eq(W.calls.length, before, 'a negative amount: no request');
    ok(/positive number/.test(W.text('ev-msg')), 'a negative amount: the reason is shown');
    W.$('ev_amount').setAttribute('value', '2500');
    W.$('ev-save').dispatchEvent(new Event('click', { bubbles: true }));
    await settle();
    const post = W.calls.filter((c) => c.m === 'POST');
    eq(post.map((c) => c.p), [BASE + '/capital-events'], 'the event goes to POST /capital-events');
    eq(post[0] && post[0].b, { investor_id: INV_ID, entity_code: 'RIV1', kind: 'contribution', amount: 2500, event_date: '2026-01-15', memo: 'wire in' }, 'exactly the event body');

    // the ask button
    W.$('ir-ask').dispatchEvent(new Event('click', { bubbles: true }));
    const asked = W.posts.filter((p) => p.msg.type === 'tcc:ask-tars');
    eq(asked.map((p) => p.msg), [{ type: 'tcc:ask-tars', prompt: 'Ask Margo to draft the investor update for ' + IR.lastCompletedQuarter(new Date()) + ' (all companies).' }], 'the exact ask-tars message');
    W.doc.querySelector('[data-open="financials"]').dispatchEvent(new Event('click', { bubbles: true }));
    ok(W.posts.some((p) => p.msg.type === 'tcc:open-layer' && p.msg.layer === 'financials'), 'the Financials link opens that tile');
    ok(W.posts.length >= 2 && W.posts.every((p) => p.origin === 'https://board.test'), 'every message is posted to the board\'s own origin');
    ok(!/postMessage\([^)]*'\*'\)/.test(HTML), 'no postMessage to "*" anywhere on the page');
  }
  {
    const W = load({ respond: live(), me: { ok: true, status: 200, data: { role: 'user' } } });
    await settle();
    ok(/contact: hidden/.test(W.text('ir-investors')), 'a member sees contact as hidden');
    eq(W.$('ir-investor-form').style.display, 'none', 'a member gets no investor form');
  }
  {
    const evil = '<script>window.__pwned=1</script><img src=x onerror="window.__pwned=2">';
    const bad = Object.assign({}, ALDER, { name: evil });
    const W = load({ respond: live((m, p) => (p.indexOf('/statements') >= 0 ? { ok: true, status: 200, data: statement([bad]) }
      : p === BASE + '/investors' ? { ok: true, status: 200, data: [{ id: INV_ID, display_name: evil, kind: 'individual', status: 'active' }] } : null)) });
    await settle();
    eq(W.doc.querySelectorAll('#ir-statement script').length, 0, 'a <script> name: no script element');
    eq(W.doc.querySelectorAll('#ir-statement img, #ir-investors img').length, 0, 'an <img onerror> name: no img element');
    ok(W.text('ir-statement').indexOf('<script>window.__pwned=1</script>') >= 0, 'the name is shown as text');
    ok(W.win.__pwned === undefined, 'nothing ran');
  }

  section('3b. correcting and removing stakes and capital events (W4-INT RC-1, RC-2, RC-3)');
  {
    const STAKE = { id: 's1', investor_id: INV_ID, entity_code: 'RIV1', ownership_pct: 25, committed_amount: 1000, as_of: '2026-01-01' };
    const EVENT = { id: 'e1', investor_id: INV_ID, entity_code: 'RIV1', kind: 'contribution', amount: 10000, event_date: '2026-01-15', memo: null };
    const withRows = live((m, p) => (m === 'GET' && p === BASE + '/stakes' ? { ok: true, status: 200, data: [STAKE] }
      : m === 'GET' && p === BASE + '/capital-events' ? { ok: true, status: 200, data: [EVENT] }
      : m === 'POST' && p === BASE + '/stakes' ? { ok: false, status: 409, data: { detail: 'That conflicts with a record already on file.' } }
      : m === 'DELETE' ? { ok: true, status: 204, data: null } : m === 'PATCH' ? { ok: true, status: 200, data: {} } : null));
    let answer = false;
    const W = load({ respond: withRows, confirm: () => answer });
    await settle();
    const click = (el) => { el.dispatchEvent(new Event('click', { bubbles: true })); return settle(); };
    const writes = () => W.calls.filter((c) => c.m !== 'GET');
    const stakeRow = W.doc.querySelector('[data-stake="s1"]'), eventRow = W.doc.querySelector('[data-event="e1"]');
    ok(stakeRow && stakeRow.querySelector('[data-act="edit-stake"]') && stakeRow.querySelector('[data-act="del-stake"]'), 'owner: a stake row has Edit and Delete');
    ok(eventRow && eventRow.querySelector('[data-act="edit-event"]') && eventRow.querySelector('[data-act="del-event"]'), 'owner: an event row has Edit and Delete');
    eq(W.$('ir-stake-form').style.display, '', 'owner: the stake form shows');
    eq(W.$('ir-event-form').style.display, '', 'owner: the event form shows');

    // Edit a stake: the form fills, investor and company are locked, Save PATCHes the same stake (never a second POST)
    await click(stakeRow.querySelector('[data-act="edit-stake"]'));
    eq(W.$('stk_pct').value, '25', 'edit stake: the percent is filled');
    ok(W.$('stk_investor').disabled && W.$('stk_company').disabled, 'edit stake: investor and company are locked');
    W.$('stk_pct').value = '30';
    await click(W.$('stk-save'));
    eq(writes().map((c) => c.m + ' ' + c.p), ['PATCH ' + BASE + '/stakes/s1'], 'edit stake: PATCH /stakes/s1, no POST');
    eq(writes()[0].b, { ownership_pct: 30, committed_amount: 1000, as_of: '2026-01-01' }, 'edit stake: only the fields PATCH takes');
    ok(!W.$('stk_investor').disabled && W.$('stk-cancel').style.display === 'none', 'after the save the form is back to adding');

    // Re-saving a stake for a pair that already has one PATCHes it instead of POSTing into the 409
    W.calls.length = 0;
    W.$('stk_investor').value = INV_ID; W.$('stk_company').value = 'RIV1';
    W.$('stk_pct').value = '40'; W.$('stk_committed').value = ''; W.$('stk_asof').value = '';
    await click(W.$('stk-save'));
    eq(writes().map((c) => c.m + ' ' + c.p), ['PATCH ' + BASE + '/stakes/s1'], 're-save for an existing pair: PATCH, never the 409 POST');
    ok(!/conflicts/.test(W.text('stk-msg')), 're-save: no conflict sentence');

    // Picking a pair that already has a stake opens it for editing
    W.calls.length = 0;
    W.$('stk_pct').value = '';
    W.$('stk_investor').value = INV_ID; W.$('stk_company').value = 'RIV1';
    W.$('stk_company').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    eq(W.$('stk_pct').value, '25', 'picking an existing pair fills that stake');
    ok(/Editing the stake/.test(W.text('stk-msg')), 'picking an existing pair says it is editing');
    await click(W.$('stk-cancel'));

    // NB-1: a figure the owner already typed survives the pick; blank fields fill; the message names the stored figure;
    // Save stores what was typed
    W.calls.length = 0;
    W.$('stk_pct').value = '30'; W.$('stk_committed').value = ''; W.$('stk_asof').value = '';
    W.$('stk_investor').value = INV_ID; W.$('stk_company').value = 'RIV1';
    W.$('stk_company').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    eq(W.$('stk_pct').value, '30', 'NB-1: the typed percent is kept when the pair already has a stake');
    eq(W.$('stk_committed').value, '1000', 'NB-1: a blank field is filled from the stake on file');
    ok(/on file with 25%/.test(W.text('stk-msg')) && /your entry will replace it/.test(W.text('stk-msg')), 'NB-1: the message names the stored percent');
    await click(W.$('stk-save'));
    eq(writes().map((c) => c.m + ' ' + c.p), ['PATCH ' + BASE + '/stakes/s1'], 'NB-1: Save PATCHes the existing stake');
    eq(writes()[0].b.ownership_pct, 30, 'NB-1: the typed 30 is what is saved, not the stored 25');

    // RC-3: 0% is refused on the board, as the API refuses it
    W.calls.length = 0;
    W.$('stk_investor').value = INV_ID; W.$('stk_company').value = 'RIV1'; W.$('stk_pct').value = '0';
    await click(W.$('stk-save'));
    eq(writes().length, 0, '0%: no request');
    ok(/above 0 and at most 100/.test(W.text('stk-msg')), '0%: the board says above 0 and at most 100');
    ok(!/Percent is 0 to 100/.test(HTML), 'the old "0 to 100" wording is gone');

    // Delete a stake: asks first; a no sends nothing, a yes sends DELETE
    W.calls.length = 0;
    await click(W.doc.querySelector('[data-stake="s1"] [data-act="del-stake"]'));
    eq(writes().length, 0, 'delete stake declined: no request');
    ok(W.win.confirms.length === 1 && /quarterly statement/.test(W.win.confirms[0]), 'delete stake: asks first, naming the statements');
    answer = true;
    await click(W.doc.querySelector('[data-stake="s1"] [data-act="del-stake"]'));
    eq(writes().map((c) => c.m + ' ' + c.p), ['DELETE ' + BASE + '/stakes/s1'], 'delete stake: DELETE /stakes/s1');
    ok(/Deleted/.test(W.text('stk-msg')), 'delete stake: says Deleted');

    // Edit a capital event recorded as $10,000 instead of $1,000
    W.calls.length = 0;
    await click(W.doc.querySelector('[data-event="e1"] [data-act="edit-event"]'));
    eq(W.$('ev_amount').value, '10000', 'edit event: the amount is filled');
    ok(W.$('ev_investor').disabled && W.$('ev_company').disabled, 'edit event: investor and company are locked');
    W.$('ev_amount').value = '1000';
    await click(W.$('ev-save'));
    eq(writes().map((c) => c.m + ' ' + c.p), ['PATCH ' + BASE + '/capital-events/e1'], 'edit event: PATCH /capital-events/e1, no POST');
    eq(writes()[0].b, { kind: 'contribution', amount: 1000, event_date: '2026-01-15', memo: null }, 'edit event: only the fields PATCH takes');
    ok(/Nothing was paid or sent/.test(W.text('ev-msg')), 'edit event: nothing was paid or sent');

    W.calls.length = 0;
    await click(W.doc.querySelector('[data-event="e1"] [data-act="del-event"]'));
    eq(writes().map((c) => c.m + ' ' + c.p), ['DELETE ' + BASE + '/capital-events/e1'], 'delete event: DELETE /capital-events/e1');
    ok(/no money moves/.test(W.win.confirms[W.win.confirms.length - 1]), 'delete event: the question says no money moves');
  }
  {
    const STAKE = { id: 's1', investor_id: INV_ID, entity_code: 'RIV1', ownership_pct: 25, committed_amount: null, as_of: null };
    const EVENT = { id: 'e1', investor_id: INV_ID, entity_code: 'RIV1', kind: 'contribution', amount: 10, event_date: '2026-01-15', memo: null };
    const W = load({ me: { ok: true, status: 200, data: { role: 'user' } }, respond: live((m, p) => (p === BASE + '/stakes' ? { ok: true, status: 200, data: [STAKE] }
      : p === BASE + '/capital-events' ? { ok: true, status: 200, data: [EVENT] } : null)) });
    await settle();
    eq(W.doc.querySelectorAll('#ir-stakes button, #ir-events button').length, 0, 'member: no Edit or Delete on stakes or events');
    eq(W.$('ir-stake-form').style.display, 'none', 'member: no stake form');
    eq(W.$('ir-event-form').style.display, 'none', 'member: no capital-event form');
    ok(W.$('stk-owner-note').style.display === '' && W.$('ev-owner-note').style.display === '', 'member: one line says only the owner records these');
    ok(/Only the account owner/.test(W.text('stk-owner-note')) && /Only the account owner/.test(W.text('ev-owner-note')), 'member: the owner-only words');
    ok(/25%/.test(W.text('ir-stakes')) && /\$10\.00/.test(W.text('ir-events')), 'member: the lists stay readable');
    ok(/This records money that already moved/.test(W.text('ev-label')), 'member: the capital events label stays');
    ok(W.$('ir-ask').style.display !== 'none', 'member: Ask Margo stays (a member may draft an update for a named company)');
  }

  section('4. static scan');
  {
    const lower = HTML.toLowerCase();
    ['demo purchase', 'sandbox', 'plaid production', 'blair'].forEach((w) => ok(lower.indexOf(w) < 0, 'no "' + w + '"'));
    ok(!/>\s*\$0\s*</.test(HTML), 'no static $0');
    ok(!/\son[a-z]+\s*=\s*["']/i.test(HTML), 'no inline event handlers');
    ok(!/localStorage/.test(HTML) && !/localStorage/.test(HELPER_SRC), 'no localStorage (the board never flips the entitlement)');
    ok(!/tcc_entitlements/.test(HTML), 'no entitlement key');
    ok(!/\bfetch\(/.test(HTML) && !/\bfetch\(/.test(HELPER_SRC), 'no hand-rolled fetch');
    ok(/Margo \(Financials lead\) drafts/.test(HTML), 'the page names Margo as the drafter');
    ok(/shared\/fl-api-investor\.js\?v=/.test(HTML), 'the page loads the helper');
    ok(read('sw.js').indexOf("'./shared/fl-api-investor.js'") >= 0, 'sw.js precaches the helper');
    const emp = read('layers/investor-reporting/learning/EMPLOYEE.md');
    ok(emp.indexOf('investors via email') < 0, 'EMPLOYEE.md: no investors via email');
    ok(emp.indexOf('nothing is sent to investors; sending is switched off') >= 0, 'EMPLOYEE.md: sending is switched off');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: threw ' + (e && e.stack || e)); process.exit(1); });
