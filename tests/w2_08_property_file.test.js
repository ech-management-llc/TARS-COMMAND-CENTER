'use strict';
/* W2-08 — the Property File and its doors, run (not grepped). Plain node, no dependencies, no network.
   Run:  node tests/w2_08_property_file.test.js   (exit code 1 on failure)

     1. shared/fl-api-portfolio.js — every helper calls the right method and path through flApi.callX, ids and
        filters are encoded, blank filters are dropped, and with no flApi (or a throwing one) it answers status 0.
     2. The plain helpers — rent per property from Rent Roll rows (withheld money is "hidden", never a zero), the
        door-count drift sentence, and the words for each refusal.
     3. The Property File page, drawn into tests/mini_dom.js with a fake API:
        list (value "hidden for your role", rent from the Rent Roll, escaping), delete refusals (409 / 403 / 404),
        the per-property page (drift warning, doors, loans hidden, punch list missing, linked documents mounted),
        the doors editor (409 duplicate label, 409 lease history, a saved door reloads the page), notes on create
        and edit, cross-links that open a tile by id, and a property that is gone (404).
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PORTFOLIO_SRC = read('shared/fl-api-portfolio.js');
const PAGE = read('layers/property-file/artifact/index.html');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async (n) => { for (let i = 0; i < (n || 30); i++) await new Promise((r) => setImmediate(r)); };
const all = (root, sel) => Array.from(root.querySelectorAll(sel));

/* ── 1 + 2. the helper file on its own ── */
function loadPortfolio(flApi) {
  const win = { console, Promise, encodeURIComponent };
  win.window = win;
  if (flApi !== undefined) win.flApi = flApi;
  vm.runInContext(PORTFOLIO_SRC, vm.createContext(win), { filename: 'fl-api-portfolio.js' });
  return win.flPortfolio;
}

(async () => {
  section('1. fl-api-portfolio.js calls');
  {
    const calls = [];
    const fp = loadPortfolio({ callX(m, p, b) { calls.push([m, p, b === undefined ? null : b]); return Promise.resolve({ ok: true, status: 200, data: {} }); } });
    await fp.file('a b/c');
    await fp.properties.file('p1');
    await fp.properties.delX('p 1');
    await fp.rentRoll();
    await fp.rentRoll({ property_id: 'p1', entity_code: '', as_of: null });
    await fp.units.list({ property_id: 'p1', status: 'vacant', junk: 'x' });
    await fp.units.create({ property_id: 'p1', label: 'A' });
    await fp.units.update('u/1', { label: 'B' });
    await fp.units.del('u1');
    await fp.leases.list({ unit_id: 'u1', status: 'active' });
    await fp.leases.get('l1');
    await fp.occupants.list({ search: "O'Neil & Co" });
    await fp.occupants.del('o1');
    await fp.ledger.list({ lease_id: 'l1', kind: 'payment' });
    await fp.ledger.rollup({ property_id: 'p1', entity_code: 'RIVERGATE' });
    await fp.ledger.generate({ property_id: 'p1', year: 2026, month: 12 });
    await fp.ledger.create({ lease_id: 'l1', kind: 'charge', amount: 10 });
    await fp.punchTasks.list({ property_id: 'p1' });
    eq(calls, [
      ['GET', '/api/properties/a%20b%2Fc/file', null],
      ['GET', '/api/properties/p1/file', null],
      ['DELETE', '/api/properties/p%201', null],
      ['GET', '/api/rent-roll', null],
      ['GET', '/api/rent-roll?property_id=p1', null],
      ['GET', '/api/units?property_id=p1&status=vacant', null],
      ['POST', '/api/units', { property_id: 'p1', label: 'A' }],
      ['PATCH', '/api/units/u%2F1', { label: 'B' }],
      ['DELETE', '/api/units/u1', null],
      ['GET', '/api/leases?unit_id=u1&status=active', null],
      ['GET', '/api/leases/l1', null],
      ['GET', "/api/occupants?search=O'Neil%20%26%20Co", null],
      ['DELETE', '/api/occupants/o1', null],
      ['GET', '/api/rent-ledger?lease_id=l1&kind=payment', null],
      ['GET', '/api/rent-ledger/rollup?property_id=p1', null],
      ['POST', '/api/rent-ledger/generate', { property_id: 'p1', year: 2026, month: 12 }],
      ['POST', '/api/rent-ledger', { lease_id: 'l1', kind: 'charge', amount: 10 }],
      ['GET', '/api/punch-tasks?property_id=p1', null],
    ], 'every helper: method, path, encoded ids and filters, blank and unknown filters dropped (the rollup takes no entity_code)');

    const none = loadPortfolio(undefined);
    eq(await none.file('p1'), { ok: false, status: 0, data: null }, 'no flApi -> status 0, never a throw');
    const throwing = loadPortfolio({ callX() { throw new Error('boom'); } });
    eq(await throwing.units.list(), { ok: false, status: 0, data: null }, 'a throwing callX -> status 0');
    const rejecting = loadPortfolio({ callX() { return Promise.reject(new Error('x')); } });
    eq(await rejecting.rentRoll(), { ok: false, status: 0, data: null }, 'a rejected callX -> status 0');
  }

  section('2. plain helpers');
  {
    const u = loadPortfolio({ callX: () => Promise.resolve({ ok: true }) }).util;
    const by = u.rentByProperty([
      { property_id: 'p1', unit_id: 'a', occupancy: 'occupied', rent_amount: 1200, amounts_visible: true },
      { property_id: 'p1', unit_id: 'b', occupancy: 'occupied', rent_amount: 950.5, amounts_visible: true },
      { property_id: 'p1', unit_id: 'c', occupancy: 'vacant', rent_amount: null, amounts_visible: true },
      { property_id: 'p2', unit_id: 'd', occupancy: 'occupied', rent_amount: null, amounts_visible: false },
      { property_id: 'p3', unit_id: 'e', occupancy: 'committed', rent_amount: null, amounts_visible: true },
      { property_id: 'p4', unit_id: 'f', occupancy: 'occupied', rent_amount: 0, amounts_visible: true },
    ]);
    eq(by.p1, { doors: 3, occupied: 2, committed: 0, rent: 2150.5, hidden: false }, 'let doors summed, vacant door counted as a door only');
    eq(by.p2, { doors: 1, occupied: 1, committed: 0, rent: null, hidden: true }, 'withheld money is hidden, never a zero');
    eq(by.p3, { doors: 1, occupied: 0, committed: 1, rent: null, hidden: false }, 'a committed door is not let');
    eq(by.p4.rent, 0, 'a real zero rent stays a zero');
    eq(u.rentByProperty(null), {}, 'no rows -> nothing');

    eq(u.driftWords({ units_count_matches: true, units_count: 2, units_count_cached: 2 }), '', 'agreeing counts -> no warning');
    eq(u.driftWords({ units_count_matches: false, units_count: 1, units_count_cached: 3 }),
      'This property is listed with 3 doors, but 1 door is set up below. Add the missing doors, or change the door count on the property.',
      'drift sentence names both numbers');
    eq(u.driftWords({ units_count_matches: false, units_count: 3, units_count_cached: 1 }),
      'This property is listed with 1 door, but 3 doors are set up below. Remove the extra doors, or change the door count on the property.',
      'more doors set up than listed -> remove the extra doors, never "add the missing doors"');
    ok(!/missing/.test(u.driftWords({ units_count_matches: false, units_count: 2, units_count_cached: 0 })), 'listed with 0 doors, 2 set up -> nothing is missing');

    ok(/lease history/.test(u.refusal({ status: 409, data: { detail: 'x' } }, 'property.delete', true)), 'property delete 409 -> lease history words');
    ok(/Only the person who added this property/.test(u.refusal({ status: 403 }, 'property.delete', true)), 'property delete 403 -> who may delete');
    ok(/already gone/.test(u.refusal({ status: 404 }, 'property.delete', true)), 'property delete 404 -> already gone');
    ok(/session has ended/.test(u.refusal({ status: 0 }, 'property.delete', false)), 'status 0 signed out -> session ended');
    ok(/didn't answer/.test(u.refusal({ status: 0 }, 'property.delete', true)), 'status 0 signed in -> no answer');
    ok(/already a door with that label/.test(u.refusal({ status: 409 }, 'unit.create', true)), 'unit create 409 -> duplicate label');
    ok(/lease history/.test(u.refusal({ status: 409 }, 'unit.delete', true)), 'unit delete 409 -> lease history');
    ok(/database update/.test(u.refusal({ status: 503 }, 'unit.create', true)), '503 -> database update words');
    eq(u.refusal({ status: 422, data: { detail: [{ loc: ['body', 'market_rent'], msg: 'Input should be a valid number' }] } }, 'unit.update', true),
      "The server didn't accept a value: market rent: Input should be a valid number.", '422 carries the server field words');
    ok(/had a problem/.test(u.refusal({ status: 500 }, 'unit.update', true)), '5xx -> server problem');
  }

  /* ── 3. the page ── */
  function bodyHtml() {
    const body = PAGE.slice(PAGE.indexOf('<body>') + 6, PAGE.lastIndexOf('</body>'));
    return body.replace(/<script[\s\S]*?<\/script>/gi, '');
  }
  function inlineScript() {
    const re = /<script>([\s\S]*?)<\/script>/g; let m;
    while ((m = re.exec(PAGE))) { if (m[1].indexOf('function openView') >= 0) return m[1]; }
    throw new Error('page script not found');
  }

  const P1 = '11111111-1111-1111-1111-111111111111', P2 = '22222222-2222-2222-2222-222222222222';
  const U1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  function baseProps() {
    return [
      { id: P1, address: '12 Rivergate Way', entity_code: 'RIVERGATE', status: 'occupied', units: 3, market_value: 250000, purchase_price: 180000, notes: 'corner lot', amounts_visible: true },
      { id: P2, address: '<img src=x onerror=alert(1)> \'14\' "Way"', entity_code: 'RIVERGATE', status: 'vacant', units: 1, market_value: null, purchase_price: null, notes: null, amounts_visible: false },
    ];
  }
  function fileFor(id, over) {
    return Object.assign({
      property: Object.assign({}, baseProps().find((p) => p.id === id)),
      units: [{ id: U1, property_id: id, label: 'A', status: 'occupied', beds: 2, baths: 1, market_rent: 1200 }],
      units_count: 1, units_count_cached: 3, units_count_matches: false,
      work_orders: [{ id: 'w1', status: 'open', priority: 'high', due: '2026-12-10', details: { title: 'Leaky faucet' } }],
      insurance: [{ id: 'i1', carrier: 'Rivergate Mutual', coverage_type: 'property', renewal_date: '2027-01-01', premium: 900 }],
      deadlines: [{ id: 'd1', item: 'Property tax', due_date: '2027-01-31', type: 'tax', hard: true }, { id: 'd2', item: 'Permit renewal', due_date: '2027-02-01', type: 'filing' }],
      taxes: [{ id: 'd1', item: 'Property tax', due_date: '2027-01-31', type: 'tax', hard: true }],
      loans: [{ id: 'l1', label: 'First mortgage', details: { lender: 'Rivergate Bank', current_balance: 150000, rate: '6.5%' } }],
      loans_visible: true,
      documents: [],
      rent: { active_leases: 1, expected_rent_monthly: 1200, collected_mtd: 600, delinquent_total: 600, amounts_visible: true },
      amounts_visible: true,
    }, over || {});
  }

  async function makePage(opts) {
    opts = opts || {};
    const doc = createDocument(bodyHtml());
    const target = new EventTarget();
    const calls = [], posted = [], mounts = [];
    let props = opts.props || baseProps();
    const api = opts.api || (() => null);
    function answer(m, p, b) {
      const r = api(m, p, b);
      if (r) return r;
      if (m === 'GET' && p === '/api/rent-roll') return { ok: true, status: 200, data: { rows: opts.rollRows || [] } };
      if (m === 'GET' && /^\/api\/rent-roll\?property_id=/.test(p)) return { ok: true, status: 200, data: { rows: opts.propRollRows || [] } };
      if (m === 'GET' && /^\/api\/properties\/[^/]+\/file$/.test(p)) { const id = decodeURIComponent(p.split('/')[3]); return { ok: true, status: 200, data: fileFor(id, opts.fileOver) }; }
      if (m === 'GET' && /^\/api\/punch-tasks/.test(p)) return opts.punch || { ok: true, status: 200, data: [] };
      return { ok: true, status: 200, data: {} };
    }
    const win = {
      document: doc, console, URL, Promise, Event, CustomEvent,
      setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 20)), clearTimeout,
      confirm: () => opts.confirm !== false, alert() {},
      addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
      encodeURIComponent, decodeURIComponent,
    };
    win.window = win; win.self = win;
    win.parent = { postMessage: (msg) => posted.push(msg) };
    doc._window = target;
    win.flApi = {
      authed: () => opts.authed !== false, authExpired: () => false,
      callX(m, p, b) { calls.push([m, p, b === undefined ? null : JSON.parse(JSON.stringify(b))]); return Promise.resolve(answer(m, p, b)); },
    };
    win.flProperties = {
      list: () => { calls.push(['GET', '/api/properties', null]); return Promise.resolve(opts.listNull ? null : props.map((p) => Object.assign({}, p))); },
      create: (b) => { calls.push(['POST', '/api/properties', JSON.parse(JSON.stringify(b))]); return Promise.resolve(Object.assign({ id: 'new-1', amounts_visible: true }, b)); },
      updateX: (id, b) => { calls.push(['PATCH', '/api/properties/' + id, JSON.parse(JSON.stringify(b))]); const cur = props.find((p) => p.id === id); return Promise.resolve({ ok: true, status: 200, data: Object.assign({}, cur, b) }); },
    };
    win.flEntities = { list: () => Promise.resolve([{ code: 'RIVERGATE', name: 'Rivergate Holdings' }]) };
    win.flPortfolioFacts = { list: () => Promise.resolve([]) };
    win.flLinkedDocs = { mountStrip: (el, o) => { mounts.push(o); el.textContent = 'docs strip'; return { reload() {} }; } };
    const ctx = vm.createContext(win);
    vm.runInContext(PORTFOLIO_SRC, ctx, { filename: 'fl-api-portfolio.js' });
    vm.runInContext(inlineScript(), ctx, { filename: 'property-file.inline.js' });
    await settle();
    return { doc, win, calls, posted, mounts, $: (id) => doc.getElementById(id), setProps(p) { props = p; } };
  }
  const click = async (el) => { el.click(); await settle(); };

  section('3a. the list: value hidden for the role, rent from the Rent Roll, escaping');
  {
    const pg = await makePage({ rollRows: [
      { property_id: P1, unit_id: U1, occupancy: 'occupied', rent_amount: 1200, amounts_visible: true },
      { property_id: P1, unit_id: 'u2', occupancy: 'vacant', rent_amount: null, amounts_visible: true },
      { property_id: P2, unit_id: 'u3', occupancy: 'occupied', rent_amount: null, amounts_visible: false },
    ] });
    const rows = all(pg.$('pf-rows'), 'tr');
    eq(rows.length, 2, 'two properties listed');
    const c1 = all(rows[0], 'td').map((t) => t.textContent);
    const c2 = all(rows[1], 'td').map((t) => t.textContent);
    eq(c1[4], '$250,000', 'a visible value is shown');
    eq(c1[5], '$1,200 1 of 2 let', 'rent column from the Rent Roll: rent of let doors, n of m let');
    eq(c2[4], 'hidden for your role', 'a withheld value says hidden for your role, not a dash');
    eq(c2[5], 'hidden for your role', 'withheld rent says hidden for your role');
    ok(pg.doc.querySelector('#pf-rows img') === null, 'an address with markup is escaped, never parsed');
    ok(c2[0].indexOf('<img src=x') === 0 && c2[0].indexOf('\'14\'') > 0, 'the escaped address reads as typed');
    ok(PAGE.indexOf("'\"':'&quot;',\"'\":'&#39;'") > 0, 'the page escaper covers all five characters');
    ok(!/onclick=/.test(PAGE), 'no inline event handlers in the page');
    ok(/hidden for your role/.test(pg.$('pf-kpis').textContent), 'portfolio value KPI says hidden when any value is withheld');
    ok(/2\s*doors set up/.test(pg.$('pf-kpis').textContent.replace(/DOORS/, '')) || /doors set up/.test(pg.$('pf-kpis').textContent), 'the door KPI prefers the doors set up');
    ok(pg.calls.filter((c) => c[1] === '/api/rent-roll').length === 1, 'the Rent Roll is read once for the whole list');
    ok(!/\/api\/properties|RLS|RentRedi/.test(pg.$('pf-banner').textContent), 'the banner speaks plain English, no maintainer words');
  }

  section('3b. rent roll states');
  {
    const pg = await makePage({ api: (m, p) => (p === '/api/rent-roll' ? { ok: false, status: 503, data: { detail: 'x' } } : null) });
    ok(/database update/.test(pg.$('pf-rentnote').textContent), 'a 503 from the Rent Roll says a database update is missing');
    const pg2 = await makePage({ listNull: true });
    ok(/Couldn't load your properties/.test(pg2.$('pf-rows').textContent), 'a failed list says so instead of "no properties yet"');
    const pg3 = await makePage({ authed: false });
    eq(pg3.$('pf-auth').style.display, 'block', 'signed out -> the sign-in card');

    // the server answers 200 with rows [] and degraded:true when the rent tables are missing
    const DEGRADED = { ok: true, status: 200, data: { rows: [], prior_arrears: [], degraded: true, units_total: 0 } };
    const pg4 = await makePage({ api: (m, p) => (/^\/api\/rent-roll/.test(p) ? DEGRADED : null) });
    ok(/database update/.test(pg4.$('pf-rentnote').textContent), 'a degraded Rent Roll (200, degraded) says a database update is missing');
    const cells4 = all(pg4.$('pf-rows'), 'tr').map((tr) => all(tr, 'td')[5].textContent);
    ok(cells4.every((t) => !/no doors set up/.test(t)), 'a degraded Rent Roll never says "no doors set up" (got ' + JSON.stringify(cells4) + ')');
    ok(!/doors set up/.test(pg4.$('pf-kpis').textContent), 'the door KPI falls back to the listed count, not "0 doors set up"');
    ok(/4\s*listed on the properties/.test(pg4.$('pf-kpis').textContent), 'the door KPI shows the 4 doors listed on the properties');
    await click(pg4.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    ok(/Who is in each door needs a database update/.test(pg4.$('pf-view-body').textContent), 'the property page says who is in each door needs a database update');
  }

  section('3c. delete refusals');
  for (const [st, re, gone] of [[409, /lease history/, false], [403, /Only the person who added/, false], [404, /already gone/, true], [200, /Deleted/, true]]) {
    const pg = await makePage({ api: (m, p) => (m === 'DELETE' ? (st === 200 ? { ok: true, status: 204, data: {} } : { ok: false, status: st, data: { detail: 'server words' } }) : null) });
    await click(pg.doc.querySelector('[data-del="' + P1 + '"]'));
    ok(pg.calls.some((c) => c[0] === 'DELETE' && c[1] === '/api/properties/' + P1), st + ': DELETE sent through the status-carrying helper');
    ok(re.test(pg.$('pf-listmsg').textContent), st + ': the message says ' + re + ' (got ' + JSON.stringify(pg.$('pf-listmsg').textContent) + ')');
    eq(all(pg.$('pf-rows'), 'tr').length, gone ? 1 : 2, st + ': the row ' + (gone ? 'leaves' : 'stays'));
  }

  section('3d. notes on create and edit; company move confirmed');
  {
    const pg = await makePage();
    pg.$('pf_address').value = '18 Rivergate Way';
    pg.$('pf_notes').value = 'new roof 2026';
    await click(pg.$('pf-savebtn'));
    const post = pg.calls.find((c) => c[0] === 'POST' && c[1] === '/api/properties');
    eq(post && post[2], { address: '18 Rivergate Way', notes: 'new roof 2026' }, 'create sends the notes');
    await click(pg.doc.querySelector('[data-edit="' + P1 + '"]'));
    eq(pg.$('pf_notes').value, 'corner lot', 'edit fills the notes');
    pg.$('pf_notes').value = 'corner lot, fenced';
    await click(pg.$('pf-savebtn'));
    const patch = pg.calls.find((c) => c[0] === 'PATCH');
    eq(patch && patch[2], { notes: 'corner lot, fenced' }, 'edit sends only the changed notes');

    // a withheld value left blank in the form is not sent as "clear it"
    await click(pg.doc.querySelector('[data-edit="' + P2 + '"]'));
    pg.$('pf_units').value = '2';
    await click(pg.$('pf-savebtn'));
    const patch2 = pg.calls.filter((c) => c[0] === 'PATCH')[1];
    eq(patch2 && patch2[2], { units: 2 }, 'a hidden value stays out of the edit');

    await click(pg.doc.querySelector('[data-edit="' + P1 + '"]'));
    pg.$('pf_entity').value = '';
    await click(pg.$('pf-savebtn'));
    const patch3 = pg.calls.filter((c) => c[0] === 'PATCH')[2];
    eq(patch3 && patch3[2], { entity_code: null }, 'a changed company is sent as a move (the server checks both sides)');
  }

  section('3e. one property page');
  {
    const pg = await makePage({
      propRollRows: [{ property_id: P1, unit_id: U1, occupancy: 'occupied', occupant_name: 'Sam Rivers', rent_amount: 1200, amounts_visible: true }],
      punch: { ok: false, status: 503, data: { detail: 'database_update_needed' } },
    });
    await click(pg.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    ok(pg.calls.some((c) => c[1] === '/api/properties/' + P1 + '/file'), 'the page reads GET /api/properties/{id}/file');
    ok(pg.calls.some((c) => c[1] === '/api/rent-roll?property_id=' + P1), 'and this property\'s Rent Roll rows');
    ok(pg.calls.some((c) => c[1] === '/api/punch-tasks?property_id=' + P1), 'and its punch tasks');
    eq(pg.$('pf-view').style.display, '', 'the property page is shown');
    eq(pg.$('pf-live').style.display, 'none', 'the list is put away');
    const body = pg.$('pf-view-body').textContent;
    ok(body.indexOf('This property is listed with 3 doors, but 1 door is set up below.') >= 0, 'the door-count drift warning is shown');
    ok(/Sam Rivers/.test(body) && /\$1,200/.test(body), 'the door shows who is in it and the rent');
    ok(/Leaky faucet/.test(body), 'work orders');
    ok(/Rivergate Mutual/.test(body), 'insurance');
    ok(/Permit renewal/.test(body) && /Property tax/.test(body), 'due dates and taxes');
    ok(/First mortgage/.test(body) && /Rivergate Bank/.test(body), 'loans for a cleared caller');
    ok(/Rent expected each month\$1,200/.test(body) && /Owed\$600/.test(body), 'the rent rollup');
    ok(/punch list needs a database update/.test(body), 'a punch list that is not set up says so');
    ok(/corner lot/.test(body), 'the property notes');
    eq(pg.mounts.length, 1, 'the linked documents strip is mounted once');
    eq(pg.mounts[0] && pg.mounts[0].target, 'property:' + P1, 'on this property');
    const tiles = all(pg.$('pf-view-body'), '[data-flopen]').map((b) => b.getAttribute('data-flopen'));
    eq(tiles, ['rent-roll', 'rent-roll', 'maintenance', 'punch-list', 'insurance', 'calendar', 'taxes', 'loans-lenders', 'document-navigator'], 'each section links to its own tile');
    await click(pg.doc.querySelector('[data-flopen="maintenance"]'));
    eq(pg.posted, [{ type: 'tcc:open-layer', layer: 'maintenance' }], 'a cross-link asks the board to open the tile by id');
    await click(pg.doc.querySelector('[data-view-back]'));
    eq(pg.$('pf-view').style.display, 'none', 'back returns to the list');
  }

  section('3f. withheld money on the property page');
  {
    const pg = await makePage({
      fileOver: { loans: [], loans_visible: false, amounts_visible: false,
        units: [{ id: U1, property_id: P2, label: 'A', status: 'vacant', market_rent: null }],
        insurance: [{ id: 'i1', carrier: 'Rivergate Mutual', premium: null }],
        rent: { active_leases: 1, expected_rent_monthly: null, collected_mtd: null, delinquent_total: null, amounts_visible: false } },
      punch: { ok: true, status: 200, data: [{ id: 't1', title: 'Fix gate latch', priority: 'high', status: 'open' }] },
    });
    await click(pg.doc.querySelector('[data-open-prop="' + P2 + '"]'));
    const body = pg.$('pf-view-body').textContent;
    ok(/Loan details are hidden for your role/.test(body), 'loans withheld say so, not "no loans"');
    ok(!/No loans recorded/.test(body), 'and never claim there are none');
    ok(/Rent amounts are hidden for your role/.test(body), 'rent rollup withheld says so');
    ok((body.match(/hidden for your role/g) || []).length >= 4, 'value, purchase price, asking rent and premium all say hidden');
    ok(/Fix gate latch/.test(body), 'punch tasks listed');
  }

  section('3g. doors editor');
  {
    let unitAnswer = { ok: false, status: 409, data: { detail: "unit 'A' already exists on this property" } };
    const pg = await makePage({ api: (m, p) => (/^\/api\/units/.test(p) && m !== 'GET' ? unitAnswer : null) });
    await click(pg.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    pg.$('pu_label').value = '';
    await click(pg.doc.querySelector('[data-unit-save]'));
    ok(/needs a label/.test(pg.$('pu-msg').textContent), 'a door without a label is refused on the screen, nothing sent');
    ok(!pg.calls.some((c) => c[1] === '/api/units'), 'nothing was sent');
    pg.$('pu_label').value = 'A'; pg.$('pu_rent').value = '1100'; pg.$('pu_status').value = 'vacant';
    await click(pg.doc.querySelector('[data-unit-save]'));
    const post = pg.calls.find((c) => c[0] === 'POST' && c[1] === '/api/units');
    eq(post && post[2], { market_rent: 1100, label: 'A', status: 'vacant', property_id: P1 }, 'the new door is posted with its property');
    ok(/already a door with that label/.test(pg.$('pu-msg').textContent), '409 duplicate label in plain words');

    unitAnswer = { ok: true, status: 201, data: { id: 'u-new', label: 'B' } };
    const before = pg.calls.filter((c) => /\/file$/.test(c[1])).length;
    pg.$('pu_label').value = 'B';
    await click(pg.doc.querySelector('[data-unit-save]'));
    eq(pg.calls.filter((c) => /\/file$/.test(c[1])).length, before + 1, 'a saved door reloads the property page');
    ok(/Saved/.test(pg.$('pu-msg').textContent), 'and says it saved');

    await click(pg.doc.querySelector('[data-unit-edit="' + U1 + '"]'));
    eq(pg.$('pu_label').value, 'A', 'edit fills the door form');
    pg.$('pu_label').value = 'A1';
    unitAnswer = { ok: true, status: 200, data: { id: U1, label: 'A1' } };
    await click(pg.doc.querySelector('[data-unit-save]'));
    const patch = pg.calls.find((c) => c[0] === 'PATCH' && c[1] === '/api/units/' + U1);
    eq(patch && patch[2], { label: 'A1' }, 'edit sends only the changed field');

    unitAnswer = { ok: false, status: 409, data: { detail: 'this unit has lease history' } };
    await click(pg.doc.querySelector('[data-unit-del="' + U1 + '"]'));
    ok(pg.calls.some((c) => c[0] === 'DELETE' && c[1] === '/api/units/' + U1), 'remove sends DELETE /api/units/{id}');
    ok(/lease history/.test(pg.$('pu-msg').textContent), '409 on remove says the door has lease history');
    unitAnswer = { ok: false, status: 403, data: { detail: 'requires edit access' } };
    await click(pg.doc.querySelector('[data-unit-del="' + U1 + '"]'));
    ok(/can't change it/.test(pg.$('pu-msg').textContent), '403 on remove says view only');
  }

  section('3i. rent rollup not measured (degraded ledger read)');
  {
    // the exact shape build_rollup sends on a degraded read: active_leases null, amounts_visible a bool
    const pg = await makePage({ fileOver: { rent: { active_leases: null, expected_rent_monthly: null, collected_mtd: null, delinquent_total: null, amounts_visible: true } } });
    await click(pg.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    const body = pg.$('pf-view-body').textContent;
    ok(!/No active leases/.test(body), 'a degraded rent read never says "No active leases"');
    ok(/Rent needs a database update that hasn't been applied yet/.test(body), 'it says the database update is missing');
    const pg2 = await makePage({ fileOver: { rent: { active_leases: null, expected_rent_monthly: null, collected_mtd: null, delinquent_total: null, amounts_visible: false } } });
    await click(pg2.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    ok(/Rent needs a database update/.test(pg2.$('pf-view-body').textContent) && !/No active leases/.test(pg2.$('pf-view-body').textContent), 'same for a withheld caller');
    const pg3 = await makePage({ fileOver: { rent: { active_leases: 0, expected_rent_monthly: null, collected_mtd: null, delinquent_total: null, amounts_visible: true } } });
    await click(pg3.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    ok(/No active leases on this property yet/.test(pg3.$('pf-view-body').textContent), 'a measured zero still says no active leases');
  }

  section('3j. loan balance and rate');
  {
    const pg = await makePage({ fileOver: { loans: [
      { id: 'l1', label: 'First mortgage', details: { lender: 'Rivergate Bank', current_balance: 150000, original_balance: 200000, rate: 6.5 } },
      { id: 'l2', label: 'Second', details: { lender: 'Rivergate Credit', original_balance: 200000, rate: '7%' } },
      { id: 'l3', label: 'Paid off', details: { current_balance: 0 } },
    ] } });
    await click(pg.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    const loanRows = all(pg.$('pf-view-body'), 'tr').map((tr) => all(tr, 'td').map((t) => t.textContent)).filter((c) => c[0] === 'First mortgage' || c[0] === 'Second' || c[0] === 'Paid off');
    eq(loanRows[0][2], '$150,000', 'the current balance is shown');
    eq(loanRows[0][3], '6.5%', 'a numeric rate carries a percent sign');
    ok(loanRows[1][2] !== '$200,000' && /not on file/.test(loanRows[1][2]) && /original \$200,000/.test(loanRows[1][2]), 'a blank current balance is never shown as the original figure (got ' + JSON.stringify(loanRows[1][2]) + ')');
    eq(loanRows[1][3], '7%', 'a rate already with a percent sign is left as is');
    eq(loanRows[2][2], '$0', 'a real zero balance (paid off) stays a zero');
  }

  section('3k. the list follows door edits made on a property page');
  {
    let rows = [{ property_id: P1, unit_id: U1, occupancy: 'occupied', rent_amount: 1200, amounts_visible: true }];
    const pg = await makePage({ api: (m, p) => {
      if (m === 'GET' && p === '/api/rent-roll') return { ok: true, status: 200, data: { rows: rows.slice() } };
      if (m === 'POST' && p === '/api/units') { rows.push({ property_id: P1, unit_id: 'u-new', occupancy: 'vacant', rent_amount: null, amounts_visible: true }); return { ok: true, status: 201, data: { id: 'u-new', label: 'B' } }; }
      return null;
    } });
    const rentOf = () => all(all(pg.$('pf-rows'), 'tr')[0], 'td')[5].textContent;
    eq(rentOf(), '$1,200 1 of 1 let', 'before: one door');
    await click(pg.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    pg.$('pu_label').value = 'B';
    await click(pg.doc.querySelector('[data-unit-save]'));
    await click(pg.doc.querySelector('[data-view-back]'));
    eq(rentOf(), '$1,200 1 of 2 let', 'after adding a door and going back, the rent column counts the new door');
    const before = pg.calls.filter((c) => c[1] === '/api/rent-roll').length;
    await click(pg.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    await click(pg.doc.querySelector('[data-view-back]'));
    eq(pg.calls.filter((c) => c[1] === '/api/rent-roll').length, before, 'going back with no door change does not re-read the Rent Roll');
  }

  section('3h. a property that is gone');
  {
    const pg = await makePage({ api: (m, p) => (/\/file$/.test(p) ? { ok: false, status: 404, data: { detail: 'property not found' } } : null) });
    await click(pg.doc.querySelector('[data-open-prop="' + P1 + '"]'));
    ok(/isn't in your account any more/.test(pg.$('pf-view-body').textContent), '404 says not in your account any more');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: test crashed: ' + (e && e.stack || e)); process.exit(1); });
