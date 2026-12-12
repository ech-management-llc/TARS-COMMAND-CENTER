#!/usr/bin/env node
'use strict';
/* W5-02b — the Bank connections panel on the Accounts tile, run (not grepped). Plain node, no dependencies, no network.
   shared/fl-api-banking.js and shared/fl-bank-panel.js run in one fake window with a fake flApi that records every
   call; the panel draws into tests/mini_dom.js.
   Run:  node tests/w5_02_bank_panel.test.js   (exit code 1 on failure)

   What it proves:
     1. client     the exact method, path and body of every flBank call; the attribution PATCH always carries both
                   keys (entity_code null for needs_review / out_of_scope); correct() goes to PATCH /transactions/{id}
                   with only category_code and is_intercompany; ids are URL-encoded; a missing or throwing flApi
                   answers status 0, never throws
     2. words      W5-01's status vocabulary maps to the chips; the attribution labels; a null balance reads '—'
     3. states     signed out, 403 (and 400) 'Bank connections are shown to the account owner.', no answer
                   'Couldn't reach the server.', no connection 'No bank connected yet' with the step-5 link, the
                   test-mode banner whenever the environment is not production
     4. review     the waiting count, the company select hidden unless a counting choice is picked, a save sends both
                   keys (and refuses a counting choice with no company without sending), 422 / 409 details inline
     5. activity   'Show recent activity' reads GET /api/bank/accounts/{id}/recent?limit=10; amounts read as money in /
                   money out under Plaid's sign (negative = in); 404, transactions_available false and the server's
                   'not stored' note for an account still waiting for review are said plainly
     6. reconnect  shown only for login required / expiring; a 404 hides it and says so; a token opens Plaid Link,
                   whose script is added to the page only then (never on load), and a failed load says so
     7. disconnect nothing is sent without the confirm; the confirm names the bank; after a yes DELETE /plaid/items/{id}
     8. escaping   a '<script>' institution / account name renders inert; the page carries the panel above the records
                   and loads no outside script
     9. races      two quick disconnects remove exactly the two banks asked for; an answer that lands after the list
                   moved shows under its own account, never under the one that took its place
   Made-up data only (the fictitious "Rivergate" set and invented banks). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');
const H = require('./_html_scan');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const BANK_SRC = read('shared/fl-api-banking.js');
const PANEL_SRC = read('shared/fl-bank-panel.js');
const PAGE = read('layers/accounts-banking/artifact/index.html');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

const ITEM1 = '11111111-1111-4111-8111-111111111111';
const ACC1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ACC2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

function items(over) {
  return [Object.assign({
    id: ITEM1, institution_name: 'First Platypus Bank', status: 'active', new_accounts_available: false,
    last_sync_at: '2026-12-10T08:00:00Z', connected_at: '2026-12-01T10:00:00Z',
    accounts: [
      { id: ACC1, item_id: ITEM1, account_name: 'Rivergate Operating', account_type: 'checking', mask: '0001', entity_code: null, attribution: 'needs_review', current_balance: '1250.50', last_synced: '2026-12-09T08:00:00Z' },
      { id: ACC2, item_id: ITEM1, account_name: 'Rivergate Card', account_type: 'credit card', mask: '0002', entity_code: 'RIVERGATE_HOLDINGS', attribution: 'in_scope', current_balance: null, last_synced: null },
    ],
  }, over || {})];
}

/* routes: { 'METHOD path': answer | (body) => answer }. Default answers: items(), status env sandbox, entities. */
function makeWorld(opts) {
  opts = opts || {};
  const doc = createDocument('<body><div id="bank-root"></div></body>');
  const calls = [];
  const confirms = [];
  const routes = Object.assign({
    'GET /plaid/items': { ok: true, status: 200, data: items() },
    'GET /api/connections/status': { ok: true, status: 200, data: { plaid: { visible: true, env: 'sandbox' } } },
  }, opts.routes || {});
  const win = {
    document: doc, console, URL, setTimeout, clearTimeout,
    confirm: (q) => { confirms.push(q); return opts.confirm !== undefined ? opts.confirm : true; },
  };
  win.window = win; win.self = win;
  if (opts.noApi !== true) {
    win.flApi = {
      authed: () => opts.signedIn !== false, authExpired: () => false,
      callX(method, p, body) {
        calls.push({ method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
        if (opts.throwing) throw new Error('boom');
        const k = method + ' ' + p;
        const r = routes[k];
        if (r === undefined) return Promise.resolve({ ok: false, status: 404, data: { detail: 'Not Found' } });
        return Promise.resolve(typeof r === 'function' ? r(body) : JSON.parse(JSON.stringify(r)));
      },
    };
  }
  win.flEntities = { list: () => Promise.resolve([{ id: 'e1', code: 'RIVERGATE_HOLDINGS', name: 'Rivergate Holdings LLC' }, { id: 'e2', code: 'RIVERGATE_SUB', name: 'Rivergate Sub LLC' }]) };
  if (opts.plaid) win.Plaid = opts.plaid;
  const ctx = vm.createContext(win);
  vm.runInContext(BANK_SRC, ctx, { filename: 'fl-api-banking.js' });
  vm.runInContext(PANEL_SRC, ctx, { filename: 'fl-bank-panel.js' });
  const el = doc.getElementById('bank-root');
  return { doc, win, el, calls, confirms, ctx };
}
async function mounted(opts) {
  const w = makeWorld(opts);
  w.panel = w.win.FLBankPanel.mount(w.el);
  await settle();
  return w;
}
const text = (el) => (el ? el.textContent : '').replace(/\s+/g, ' ');
const q = (w, sel) => w.el.querySelector(sel);
const click = (el) => el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
const change = (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
const writes = (w) => w.calls.filter((c) => c.method !== 'GET');

(async () => {
  section('1. the flBank client');
  {
    const w = makeWorld();
    const B = w.win.flBank;
    await B.items(); await B.status();
    await B.setAttribution(ACC1, { entity_code: 'RIVERGATE_HOLDINGS', attribution: 'in_scope' });
    await B.setAttribution(ACC1, { entity_code: 'RIVERGATE_HOLDINGS', attribution: 'out_of_scope' });
    await B.setAttribution(ACC1, { attribution: 'needs_review' });
    await B.revoke(ITEM1);
    await B.relinkToken(ITEM1); await B.relinkToken(ITEM1, true);
    await B.recent(ACC1); await B.recent(ACC1, 99);
    await B.transactions({ entity_codes: ['RIVERGATE_HOLDINGS', 'RIVERGATE_SUB'], start: '2026-01-01', end: '2026-12-31', uncategorized: true, limit: 50, offset: 100 });
    await B.transactions();
    await B.correct('t/1', { category_code: 'OPEX_REPAIRS', is_intercompany: false, entity_code: 'RIVERGATE_SUB', description: 'x' });
    await B.correct('t2', { is_intercompany: true });
    eq(w.calls.map((c) => c.method + ' ' + c.path), [
      'GET /plaid/items',
      'GET /api/connections/status',
      'PATCH /plaid/accounts/' + ACC1 + '/attribution',
      'PATCH /plaid/accounts/' + ACC1 + '/attribution',
      'PATCH /plaid/accounts/' + ACC1 + '/attribution',
      'DELETE /plaid/items/' + ITEM1,
      'POST /plaid/items/' + ITEM1 + '/link-token',
      'POST /plaid/items/' + ITEM1 + '/link-token',
      'GET /api/bank/accounts/' + ACC1 + '/recent?limit=10',
      'GET /api/bank/accounts/' + ACC1 + '/recent?limit=25',
      'GET /api/bank/transactions?entity_codes=RIVERGATE_HOLDINGS%2CRIVERGATE_SUB&start=2026-01-01&end=2026-12-31&uncategorized=true&limit=50&offset=100',
      'GET /api/bank/transactions',
      'PATCH /transactions/t%2F1',
      'PATCH /transactions/t2',
    ], 'the exact method and path of every call');
    eq(w.calls[2].body, { entity_code: 'RIVERGATE_HOLDINGS', attribution: 'in_scope' }, 'an in-scope attribution sends both keys');
    eq(w.calls[3].body, { entity_code: null, attribution: 'out_of_scope' }, 'out_of_scope sends entity_code null even when a company was picked');
    eq(w.calls[4].body, { entity_code: null, attribution: 'needs_review' }, 'needs_review sends both keys, entity_code null');
    eq(w.calls[5].body, undefined, 'DELETE carries no body');
    eq([w.calls[6].body, w.calls[7].body], [{ account_selection: false }, { account_selection: true }], 'the relink token asks for account selection only when told');
    eq(w.calls[12].body, { category_code: 'OPEX_REPAIRS', is_intercompany: false }, 'correct() sends only category_code and is_intercompany (no entity_code)');
    eq(w.calls[13].body, { is_intercompany: true }, 'correct() sends only what it was given');
    ok(w.calls.every((c) => !/^\/api\/bank\/transactions\/[^?]/.test(c.path)), 'no PATCH /api/bank/transactions/{id} (corrections use the one existing route)');

    const off = makeWorld({ noApi: true });
    eq(await off.win.flBank.items(), { ok: false, status: 0, data: null }, 'no flApi: status 0');
    const th = makeWorld({ throwing: true });
    eq(await th.win.flBank.setAttribution(ACC1, { attribution: 'needs_review' }), { ok: false, status: 0, data: null }, 'a throwing flApi: status 0, never a throw');
  }

  section('2. words');
  {
    const w = makeWorld();
    const P = w.win.FLBankPanel;
    eq(['active', 'login_required', 'pending_expiration', 'permission_revoked', 'removed'].map((s) => P.statusChip(s).text),
      ['ok', 'login required', 'expiring', 'access revoked at the bank', 'removed'], "W5-01's status vocabulary maps to the chips");
    eq(P.statusChip(undefined), null, 'no status (patch 075 missing): no chip');
    eq(P.statusChip('revoked_at_bank'), null, 'an unknown status: no chip, never a guess');
    eq(['needs_review', 'in_scope', 'in_scope_sub', 'in_scope_loan', 'out_of_scope'].map(P.attributionLabel),
      ['Needs review', 'Counts for a company', 'Counts for a subsidiary', 'Loan account', 'Not a business account'], 'the attribution labels');
    eq([P.money(null), P.money(undefined), P.money(''), P.money('abc')], ['—', '—', '—', '—'], 'a missing balance reads —, never $0');
    eq([P.money('1250.5'), P.money(0), P.money(-42)], ['$1,250.50', '$0.00', '-$42.00'], 'a real balance, a real zero and a negative');
    eq([P.txAmount('-2500'), P.txAmount('40'), P.txAmount(-0.5), P.txAmount(null), P.txAmount('x')],
      ['in $2,500.00', 'out $40.00', 'in $0.50', '—', '—'], "Plaid's sign: negative is money in, positive is money out");
    eq([P.testMode('sandbox'), P.testMode(null), P.testMode('development'), P.testMode('production')], [true, true, true, false], 'test mode unless production');
  }

  section('3. honest states');
  {
    const w = await mounted({ signedIn: false });
    ok(/Sign in to the Command Center/.test(text(w.el)), 'signed out: the sign-in prompt');
    eq(w.calls.length, 0, 'signed out: nothing is asked of the server');
  }
  for (const st of [403, 400]) {
    const w = await mounted({ routes: { 'GET /plaid/items': { ok: false, status: st, data: { detail: 'bank connections are visible to the Tenant-Owner (or genesis)' } } } });
    ok(text(w.el).indexOf('Bank connections are shown to the account owner.') >= 0, st + ': the owner wording');
    ok(!/Tenant-Owner/.test(text(w.el)), st + ': not the server\'s internal words');
  }
  {
    const w = await mounted({ routes: { 'GET /plaid/items': { ok: false, status: 0, data: null } } });
    ok(text(w.el).indexOf('Couldn’t reach the server.') >= 0, 'no answer: "Couldn\'t reach the server."');
  }
  {
    const w = await mounted({ routes: { 'GET /plaid/items': { ok: true, status: 200, data: [] } } });
    ok(/No bank connected yet/.test(text(w.el)), 'no connection: "No bank connected yet"');
    const a = q(w, '[data-bank-state="empty"] a');
    eq(a && a.getAttribute('href'), '../../../onboarding/index.html', 'with the way to connect one (step 5 of Get set up)');
    ok(!!q(w, '[data-bank-testmode]'), 'the test-mode banner shows on the empty panel too');
  }
  {
    const w = await mounted();
    ok(text(w.el).indexOf('Test mode: these are not real bank accounts.') >= 0, 'sandbox: the test-mode banner');
    const prod = await mounted({ routes: { 'GET /api/connections/status': { ok: true, status: 200, data: { plaid: { visible: true, env: 'production' } } } } });
    ok(!q(prod, '[data-bank-testmode]'), 'production: no banner');
    const unk = await mounted({ routes: { 'GET /api/connections/status': { ok: false, status: 0, data: null } } });
    ok(!!q(unk, '[data-bank-testmode]'), 'environment unreadable: the banner stays (never claims real accounts)');
    ok(!w.calls.some((c) => c.method !== 'GET'), 'loading the panel writes nothing');
  }

  section('4. review and attribution');
  {
    const w = await mounted();
    eq(text(q(w, '[data-bank-waiting]')), '1 account waiting for your review', 'the header count');
    ok(/First Platypus Bank/.test(text(w.el)) && /Last synced 2026-12-10/.test(text(w.el)), 'institution and last synced');
    eq(text(q(w, '[data-bank-chip]')), 'ok', 'the status chip');
    const acct0 = q(w, '[data-bank-acct="0:0"]'), acct1 = q(w, '[data-bank-acct="0:1"]');
    ok(/Rivergate Operating/.test(text(acct0)) && /Checking ••0001/.test(text(acct0)) && /\$1,250\.50/.test(text(acct0)), 'name, type, ••mask and balance');
    eq(text(acct1.querySelector('[data-bank-balance]')), '—', 'a null balance reads —');
    ok(!/\$0/.test(text(acct1)), 'and never $0');
    ok(acct0.querySelector('[data-bank-entity-wrap]').hidden, 'needs review: the company select is hidden');
    ok(!acct1.querySelector('[data-bank-entity-wrap]').hidden, 'counts for a company: the company select shows');
    eq(acct1.querySelector('select[data-field="entity"]').value, 'RIVERGATE_HOLDINGS', 'with the current company picked');
    const sel0 = acct0.querySelector('select[data-field="attr"]');
    change(sel0, 'in_scope_loan');
    ok(!acct0.querySelector('[data-bank-entity-wrap]').hidden, 'picking "Loan account" shows the company select');
    change(sel0, 'out_of_scope');
    ok(acct0.querySelector('[data-bank-entity-wrap]').hidden, 'picking "Not a business account" hides it');

    // a counting choice with no company: refused here, nothing sent
    change(sel0, 'in_scope');
    click(q(w, '[data-act="save"][data-i="0"][data-a="0"]')); await settle();
    eq(writes(w).length, 0, 'a counting choice with no company sends nothing');
    ok(/Pick the company/.test(text(q(w, '[data-bank-acct="0:0"]'))), 'and says to pick one');
  }
  {
    let seen = null;
    const w = await mounted({ routes: { ['PATCH /plaid/accounts/' + ACC1 + '/attribution']: (b) => { seen = b; return { ok: true, status: 200, data: { id: ACC1, entity_code: 'RIVERGATE_SUB', attribution: 'in_scope_sub', resync_pending: true } }; } } });
    change(q(w, '[data-bank-acct="0:0"] select[data-field="attr"]'), 'in_scope_sub');
    change(q(w, '[data-bank-acct="0:0"] select[data-field="entity"]'), 'RIVERGATE_SUB');
    click(q(w, '[data-act="save"][data-i="0"][data-a="0"]')); await settle();
    eq(seen, { entity_code: 'RIVERGATE_SUB', attribution: 'in_scope_sub' }, 'the save sends both keys');
    ok(/Saved: Counts for a subsidiary \(RIVERGATE_SUB\)\./.test(text(w.el)) && /history will be brought in on the next sync/.test(text(w.el)), 'it says what was saved and that history follows');
    eq(text(q(w, '[data-bank-waiting]')), 'Every account has been reviewed.', 'the waiting count moves');
  }
  {
    let seen = null;
    const w = await mounted({ routes: { ['PATCH /plaid/accounts/' + ACC2 + '/attribution']: (b) => { seen = b; return { ok: true, status: 200, data: { id: ACC2, entity_code: null, attribution: 'out_of_scope', resync_pending: false } }; } } });
    change(q(w, '[data-bank-acct="0:1"] select[data-field="attr"]'), 'out_of_scope');
    click(q(w, '[data-act="save"][data-i="0"][data-a="1"]')); await settle();
    eq(seen, { entity_code: null, attribution: 'out_of_scope' }, 'out_of_scope sends entity_code null though a company was showing');
  }
  for (const [st, detail, want] of [
    [422, 'an in-scope account names the entity it belongs to', /The server refused this: an in-scope account names the entity it belongs to\./],
    [404, "entity 'RIVERGATE_X' not found in this tenant", /not found: entity 'RIVERGATE_X' not found in this tenant/],
    [409, 'this bank connection is being synced right now; nothing was changed. Try again in a minute.', /This bank connection is being synced right now; nothing was changed\./],
  ]) {
    const w = await mounted({ routes: { ['PATCH /plaid/accounts/' + ACC2 + '/attribution']: { ok: false, status: st, data: { detail } } } });
    click(q(w, '[data-act="save"][data-i="0"][data-a="1"]')); await settle();
    ok(want.test(text(q(w, '[data-bank-acct="0:1"]'))), st + ': the server\'s detail shows inline');
    eq(text(q(w, '[data-bank-acct="0:1"] [data-bank-attr-now]')), 'Counts for a company', st + ': the account still reads as before');
  }

  section('5. recent activity');
  {
    const w = await mounted({ routes: { ['GET /api/bank/accounts/' + ACC1 + '/recent?limit=10']: { ok: true, status: 200, data: {
      account: { id: ACC1 }, transactions_available: true,
      transactions: [{ posted_date: '2026-12-08', amount: '45.10', description: 'HARDWARE STORE', merchant_name: null }, { posted_date: '2026-12-07', amount: '-1200', description: null, merchant_name: 'Rent deposit' }] } } } });
    click(q(w, '[data-act="recent"][data-i="0"][data-a="0"]')); await settle();
    const rows = Array.from(w.el.querySelectorAll('[data-bank-recent="0:0"] tr'));
    eq(rows.length, 2, 'the rows the server gave');
    ok(/2026-12-08/.test(text(rows[0])) && /HARDWARE STORE/.test(text(rows[0])), 'date and words');
    eq(text(rows[0].querySelectorAll('td')[2]), 'out $45.10', 'a purchase (positive under Plaid) reads as money out');
    ok(/Rent deposit/.test(text(rows[1])), 'the merchant when there is no description');
    eq(text(rows[1].querySelectorAll('td')[2]), 'in $1,200.00', 'a deposit (negative under Plaid) reads as money in');
    ok(!/-\$/.test(text(w.el.querySelector('[data-bank-recent="0:0"]'))), 'no minus sign is shown on any activity row');
    eq(text(q(w, '[data-act="recent"][data-i="0"][data-a="0"]')), 'Hide recent activity', 'the button can hide it again');
    click(q(w, '[data-act="recent"][data-i="0"][data-a="0"]')); await settle();
    ok(!q(w, '[data-bank-recent="0:0"]'), 'hidden again');
  }
  {
    const w = await mounted();
    click(q(w, '[data-act="recent"][data-i="0"][data-a="0"]')); await settle();
    ok(/Recent activity isn’t available on this server yet\./.test(text(w.el)), '404: said plainly');
    // RC-1 / RB-04: the mounted route answers 404 'account not found' for an account that is gone (disconnected in
    // another tab, revoked). That is not "this server lacks the feature".
    const gone = await mounted({ routes: { ['GET /api/bank/accounts/' + ACC1 + '/recent?limit=10']: { ok: false, status: 404, data: { detail: 'account not found' } } } });
    click(q(gone, '[data-act="recent"][data-i="0"][data-a="0"]')); await settle();
    ok(!/isn’t available on this server/.test(text(gone.el)), 'a 404 "account not found" does not claim the feature is missing');
    ok(/This account is no longer connected .*Reload this page\./.test(text(gone.el)), 'and says the account is gone and to reload');
    const n = await mounted({ routes: { ['GET /api/bank/accounts/' + ACC1 + '/recent?limit=10']: { ok: true, status: 200, data: { account: {}, transactions: [], transactions_available: false } } } });
    click(q(n, '[data-act="recent"][data-i="0"][data-a="0"]')); await settle();
    ok(/needs a database update that has not been applied yet/.test(text(n.el)), 'transactions_available false: the database-update words');
  }
  {
    const NOTE = 'Activity is stored only for accounts that count for a company. Choose a company for this account to start keeping its activity.';
    const w = await mounted({ routes: { ['GET /api/bank/accounts/' + ACC1 + '/recent?limit=10']: { ok: true, status: 200, data: {
      account: { id: ACC1, attribution: 'needs_review' }, transactions: [], transactions_available: true, note: NOTE } } } });
    click(q(w, '[data-act="recent"][data-i="0"][data-a="0"]')); await settle();
    const acct = text(q(w, '[data-bank-acct="0:0"]'));
    ok(acct.indexOf('Activity is stored only for accounts that count for a company.') >= 0, 'a needs-review account with no rows shows the server\'s note');
    ok(!/No recent activity for this account yet/.test(acct), 'and not "No recent activity", which would be untrue');
    const plain = await mounted({ routes: { ['GET /api/bank/accounts/' + ACC2 + '/recent?limit=10']: { ok: true, status: 200, data: { account: { id: ACC2 }, transactions: [], transactions_available: true } } } });
    click(q(plain, '[data-act="recent"][data-i="0"][data-a="1"]')); await settle();
    ok(/No recent activity for this account yet\./.test(text(plain.el)), 'an in-scope account with no rows and no note: "No recent activity"');
    const evilNote = await mounted({ routes: { ['GET /api/bank/accounts/' + ACC1 + '/recent?limit=10']: { ok: true, status: 200, data: { transactions: [], transactions_available: true, note: '<img src=x onerror=alert(1)>' } } } });
    click(q(evilNote, '[data-act="recent"][data-i="0"][data-a="0"]')); await settle();
    ok(evilNote.el.querySelector('img') === null && /<img src=x/.test(text(evilNote.el)), 'the note is escaped');
  }

  section('6. reconnect');
  {
    const w = await mounted();
    ok(!q(w, '[data-act="relink"]'), 'an ok connection offers no Reconnect');
    for (const s of ['permission_revoked', 'removed']) {
      const r = await mounted({ routes: { 'GET /plaid/items': { ok: true, status: 200, data: items({ status: s }) } } });
      ok(!q(r, '[data-act="relink"]'), s + ': no Reconnect (it must be connected again as new)');
    }
  }
  {
    const w = await mounted({ routes: { 'GET /plaid/items': { ok: true, status: 200, data: items({ status: 'login_required' }) } } });
    eq(text(q(w, '[data-bank-chip]')), 'login required', 'the login-required chip');
    click(q(w, '[data-act="relink"]')); await settle();
    eq(w.calls.filter((c) => c.method === 'POST').map((c) => c.path), ['/plaid/items/' + ITEM1 + '/link-token'], 'Reconnect asks for an update-mode token');
    ok(!q(w, '[data-act="relink"]'), 'a 404 hides Reconnect');
    ok(/Reconnecting isn’t available on this server yet\./.test(text(w.el)), 'and says so');
  }
  {
    // RC-1: a 404 'connection not found' (revoked or disconnected elsewhere) is not a missing route
    const w = await mounted({ routes: {
      'GET /plaid/items': { ok: true, status: 200, data: items({ status: 'login_required' }) },
      ['POST /plaid/items/' + ITEM1 + '/link-token']: { ok: false, status: 404, data: { detail: 'connection not found' } } } });
    click(q(w, '[data-act="relink"]')); await settle();
    ok(!/isn’t available on this server/.test(text(w.el)), 'a 404 "connection not found" does not claim reconnecting is missing');
    ok(/This connection is no longer there .*Reload this page\./.test(text(w.el)), 'and says the connection is gone and to reload');
    ok(!w.panel.state.relinkHidden['0'] && !Object.keys(w.panel.state.relinkHidden).length, 'and Reconnect is not hidden for the visit');
    eq(w.win.FLBankPanel.routeMissing({ status: 404, data: { detail: 'Not Found' } }), true, 'routeMissing: FastAPI\'s bare Not Found');
    eq(w.win.FLBankPanel.routeMissing({ status: 404, data: {} }), true, 'routeMissing: a 404 with no detail');
    eq(w.win.FLBankPanel.routeMissing({ status: 404, data: { detail: 'account not found' } }), false, 'routeMissing: a named record is not a missing route');
    eq(w.win.FLBankPanel.routeMissing({ status: 409, data: { detail: 'Not Found' } }), false, 'routeMissing: only a 404');
  }
  {
    let opened = null;
    const plaid = { create(cfg) { return { open() { opened = cfg; cfg.onSuccess(); } }; } };
    const w = await mounted({ plaid, routes: {
      'GET /plaid/items': { ok: true, status: 200, data: items({ status: 'pending_expiration' }) },
      ['POST /plaid/items/' + ITEM1 + '/link-token']: { ok: true, status: 200, data: { link_token: 'link-sandbox-update', mode: 'update' } } } });
    eq(text(q(w, '[data-bank-chip]')), 'expiring', 'the expiring chip');
    click(q(w, '[data-act="relink"]')); await settle();
    eq(opened && opened.token, 'link-sandbox-update', 'the token opens Plaid Link');
    ok(/Reconnected/.test(text(w.el)), 'and the panel says it reconnected');
    eq(w.doc.querySelectorAll('script').length, 0, 'Plaid already on the page: no second script is added');
  }
  {
    // Plaid not on the page: mounting adds nothing; Reconnect adds the one script, then opens Link once it loads
    let opened = null;
    const w = await mounted({ routes: {
      'GET /plaid/items': { ok: true, status: 200, data: items({ status: 'login_required' }) },
      ['POST /plaid/items/' + ITEM1 + '/link-token']: { ok: true, status: 200, data: { link_token: 'link-sandbox-lazy', mode: 'update' } } } });
    eq(w.doc.querySelectorAll('script').length, 0, 'loading the panel adds no outside script');
    click(q(w, '[data-act="relink"]')); await settle();
    const tags = w.doc.querySelectorAll('script');
    eq(tags.length, 1, 'Reconnect adds exactly one script');
    eq(tags[0] && tags[0].src, w.win.FLBankPanel.PLAID_SRC, "and it is Plaid's Link script");
    eq(w.win.FLBankPanel.PLAID_SRC, 'https://cdn.plaid.com/link/v2/stable/link-initialize.js', 'from Plaid itself');
    ok(/Opening the bank window/.test(text(w.el)), 'while it loads the panel says so');
    w.win.Plaid = { create(cfg) { return { open() { opened = cfg; } }; } };
    tags[0].onload(); await settle();
    eq(opened && opened.token, 'link-sandbox-lazy', 'once loaded, the token opens Plaid Link');
    ok(/Finish in the bank window/.test(text(w.el)), 'and the panel says where to finish');
  }
  {
    const w = await mounted({ routes: {
      'GET /plaid/items': { ok: true, status: 200, data: items({ status: 'login_required' }) },
      ['POST /plaid/items/' + ITEM1 + '/link-token']: { ok: true, status: 200, data: { link_token: 'link-sandbox-lazy', mode: 'update' } } } });
    click(q(w, '[data-act="relink"]')); await settle();
    const tag = w.doc.querySelectorAll('script')[0];
    tag.onerror(); await settle();
    ok(/The bank connection window didn’t load\./.test(text(w.el)), 'a failed load says the bank window did not load');
  }
  {
    const w = await mounted({ routes: { 'GET /plaid/items': { ok: true, status: 200, data: items({ status: 'active', new_accounts_available: true }) } } });
    click(q(w, '[data-act="relink-new"]')); await settle();
    eq(w.calls.find((c) => c.method === 'POST').body, { account_selection: true }, 'new accounts: the token asks for account selection');
  }

  section('7. disconnect');
  {
    const w = await mounted({ confirm: false });
    click(q(w, '[data-act="disconnect"]')); await settle();
    eq(writes(w).length, 0, 'no confirm: nothing is sent');
    ok(/First Platypus Bank/.test(w.confirms[0]) && /stop counting/.test(w.confirms[0]) && /history .* is kept/.test(w.confirms[0]), 'the confirm names the bank, says its accounts stop counting and history is kept');
  }
  {
    const w = await mounted({ routes: { ['DELETE /plaid/items/' + ITEM1]: { ok: true, status: 200, data: { id: ITEM1, bank_side_removed: false, note: 'Disconnected here only. Removing the connection at the bank is not turned on yet.' } } } });
    click(q(w, '[data-act="disconnect"]')); await settle();
    eq(writes(w).map((c) => c.method + ' ' + c.path), ['DELETE /plaid/items/' + ITEM1], 'a yes sends DELETE /plaid/items/{id}');
    ok(/Disconnected First Platypus Bank/.test(text(w.el)) && /not turned on yet/.test(text(w.el)), 'and says what happened, with the server\'s note');
    ok(/No bank connected yet/.test(text(w.el)), 'the connection is gone from the panel');
  }
  {
    const w = await mounted({ routes: { ['DELETE /plaid/items/' + ITEM1]: { ok: false, status: 502, data: { detail: 'Plaid item remove failed (X)' } } } });
    click(q(w, '[data-act="disconnect"]')); await settle();
    ok(/First Platypus Bank/.test(text(w.el)) && /error 502/.test(text(w.el)), 'a refused disconnect keeps the connection and says so');
  }

  section('8. escaping and the page');
  {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const data = items({ institution_name: evil });
    data[0].accounts[0].account_name = evil; data[0].accounts[0].mask = '"><b>x';
    const w = await mounted({ routes: { 'GET /plaid/items': { ok: true, status: 200, data } } });
    ok(w.el.querySelector('script') === null && w.el.querySelector('img') === null && w.el.querySelector('b b') === null, 'no element is made from server text');
    ok(w.el.innerHTML.indexOf('&lt;script&gt;') >= 0, 'the name shows as text');
    ok(text(w.el).indexOf('<script>alert(1)</script>') >= 0, 'exactly as sent');
    ok(!/\son[a-z]+\s*=\s*["'\\]/i.test(PANEL_SRC), 'no inline event handler in the panel');
  }
  {
    const iBank = PAGE.indexOf('id="bank-root"'), iRec = PAGE.indexOf('id="rec-root"');
    ok(iBank > 0 && iBank < iRec, 'the Accounts page puts Bank connections above the manual records');
    ok(PAGE.indexOf("kind: 'bank_account'") > 0, 'the manual records are kept');
    ok(/shared\/fl-api-banking\.js\?v=\w+/.test(PAGE) && /shared\/fl-bank-panel\.js\?v=\w+/.test(PAGE), 'it loads both new files with the version stamp');
    ok(PAGE.indexOf('fl-api.js') < PAGE.indexOf('fl-api-banking.js') && PAGE.indexOf('fl-api-banking.js') < PAGE.indexOf('fl-bank-panel.js'), 'in load order');
    ok(/FLBankPanel\.mount\(document\.getElementById\('bank-root'\)\)/.test(PAGE), 'and mounts the panel');
    // every src-like attribute on a script tag (src, data-src, ...) is a relative path: resolved against two made-up
    // bases it lands on each base's own host, so any absolute or protocol-relative URL (https:, http:, //host, data:)
    // fails, whatever its host; and no word on the page is a plaid.com host name
    const PAGE_BASES = [['x-board-a://a.example.test/layers/accounts-banking/artifact/index.html', 'a.example.test'],
      ['x-board-b://b.example.test/layers/accounts-banking/artifact/index.html', 'b.example.test']];
    const isRelative = (v) => { const t = v.trim(); return !('/\\'.includes(t.charAt(0)) && '/\\'.includes(t.charAt(1))) && PAGE_BASES.every(([base, host]) => { try { return new URL(v.trim(), base).hostname.toLowerCase() === host; } catch (e) { return false; } }); };
    const scriptSrcs = [].concat(...H.scriptTags(PAGE).map((t) => t.attrs.filter((a) => a.name.endsWith('src')).map((a) => a.value || '')));
    ok(scriptSrcs.length > 0 && scriptSrcs.every(isRelative) && !H.hostTokens(PAGE).some((h) => H.hostIsOrUnder(h, 'plaid.com')),
      'the Accounts page loads no outside script (Plaid is added only on Reconnect)');
    ok(!/plaid_client|secret|access_token/i.test(BANK_SRC + PANEL_SRC), 'no Plaid secret or token words in the board files');
  }

  section('9. races while a call is out');
  {
    const ids = ['A', 'B', 'C'].map((c) => c.repeat(8) + '-0000-4000-8000-000000000000');
    const three = ids.map((id, n) => ({ id, institution_name: 'Bank ' + 'ABC'[n], status: 'active', accounts: [] }));
    const pending = {};
    const routes = { 'GET /plaid/items': { ok: true, status: 200, data: three } };
    ids.forEach((id) => { routes['DELETE /plaid/items/' + id] = () => new Promise((r) => { pending[id] = r; }); });
    const w = await mounted({ routes });
    click(q(w, '[data-act="disconnect"][data-i="0"]'));   // Bank A
    click(q(w, '[data-act="disconnect"][data-i="1"]'));   // Bank B, while A's DELETE is still out
    await settle();
    eq(writes(w).map((c) => c.path), ['/plaid/items/' + ids[0], '/plaid/items/' + ids[1]], 'two DELETEs, A then B');
    pending[ids[0]]({ ok: true, status: 200, data: { id: ids[0] } }); await settle();
    pending[ids[1]]({ ok: true, status: 200, data: { id: ids[1] } }); await settle();
    eq(w.panel.state.items.map((it) => it.institution_name), ['Bank C'], 'Bank C, still connected, stays on the screen');
    ok(/Bank C/.test(text(w.el)) && !/Disconnecting/.test(text(w.el)), 'and is shown, with no stale "Disconnecting…"');
  }
  {
    const ITEM2 = '22222222-2222-4222-8222-222222222222', ACC3 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
    const two = items().concat([{ id: ITEM2, institution_name: 'Second Wombat Bank', status: 'active', accounts: [
      { id: ACC3, item_id: ITEM2, account_name: 'Rivergate Reserve', account_type: 'savings', mask: '0003', entity_code: 'RIVERGATE_HOLDINGS', attribution: 'in_scope', current_balance: '10' }] }]);
    let release = null, releaseRecent = null;
    const w = await mounted({ routes: {
      'GET /plaid/items': { ok: true, status: 200, data: two },
      ['DELETE /plaid/items/' + ITEM1]: { ok: true, status: 200, data: { id: ITEM1 } },
      ['PATCH /plaid/accounts/' + ACC3 + '/attribution']: () => new Promise((r) => { release = r; }),
      ['GET /api/bank/accounts/' + ACC3 + '/recent?limit=10']: () => new Promise((r) => { releaseRecent = r; }) } });
    click(q(w, '[data-act="save"][data-i="1"][data-a="0"]'));     // save Rivergate Reserve (item 1, account 0)
    click(q(w, '[data-act="recent"][data-i="1"][data-a="0"]'));   // and open its activity
    await settle();
    click(q(w, '[data-act="disconnect"][data-i="0"]')); await settle();   // item 0 goes; Wombat moves to position 0
    eq(w.panel.state.items.map((it) => it.institution_name), ['Second Wombat Bank'], 'the disconnected bank is gone');
    release({ ok: true, status: 200, data: { id: ACC3, entity_code: 'RIVERGATE_HOLDINGS', attribution: 'in_scope' } });
    releaseRecent({ ok: true, status: 200, data: { transactions: [{ posted_date: '2026-12-05', amount: '-300', description: 'TRANSFER IN' }], transactions_available: true } });
    await settle();
    const acct = text(q(w, '[data-bank-acct="0:0"]'));
    ok(/Rivergate Reserve/.test(acct) && /Saved: Counts for a company/.test(acct), 'the late save answer shows under its own account');
    ok(/TRANSFER IN/.test(acct) && /in \$300\.00/.test(acct), 'and so does the late activity');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
