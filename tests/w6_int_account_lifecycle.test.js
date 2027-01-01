#!/usr/bin/env node
'use strict';
/* tests/w6_int_account_lifecycle.test.js — W6-INT item 6 (carried from 6B's RC-1): the owner's "Your data" section
   on the Account page and the window.flTenant client in shared/fl-api.js.

   Plain node, no dependencies, no network:   node tests/w6_int_account_lifecycle.test.js   (exit 1 on any failure)

     1  flTenant.status: one GET /api/tenant/status through the shared authed path, status-carrying
     2  flTenant.close: POST /api/tenant/close with exactly {confirm: <text as typed>} (not trimmed, no tenant_id, no
        other key); plain words for 403 reauth_required, 403, 404, 409 never_close_ech / not_active / no account,
        422, 503 not enabled, 503 other and no answer
     3  flTenant.exportZip: GET /api/tenant/export (no tenant_id), saved through a Blob link with the server's file
        name when readable, else the server's own pattern from the tenant id; 429 uses Retry-After; 403/404/409/503
        and no answer get plain words and save nothing
     4  the page: hidden for 403/409/422/no answer (a role saved in the browser changes nothing; /api/me is never
        asked); one line and no controls for 404 and 503; the owner (200) sees Download and Close; the Close button
        stays disabled until a name is typed; a second step with the focus on "Keep it open"; Keep sends nothing; Yes
        sends the typed name; success shows the hold date and the steps still to do, escaped; 422 keeps the controls
        and puts the focus back in the box; closure_enabled false shows the update line and no close control; a
        closing account shows its hold date and no close control
     5  the page source: env.js first, fl-api.js before account-data.js, no inline handlers, a five-character
        escaper, no /api/me, no localStorage, the frozen no-access wording untouched in app.js
     6  W6-INT review fixes: the account's name shown as text and an exact match before Close (RC-1/RX-1);
        download-first wording; after closing and on the closing view the Download control stays with a line
        saying it works until the hold date (owner ruling 2026-12-18: the server keeps export open for the owner of
        a closing account); the closed view has no Download and a plain "no longer available, ask support" line;
        switched-off words and a line for a switched-off owner (RC-2); the two-minute sign-in named (RB-1); Sign out everywhere hides the section (RB-2); Download and Close
        say "wait" instead of failing silently (RB-3); closable false shows no close control (RB-4); the real
        redaction marker (RP-2)

   Made-up data only ("Rivergate"). */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event } = require('./mini_dom');
const H = require('./_html_scan');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const API_SRC = read('shared/fl-api.js');
const HTML = read('account/index.html');
const DATA_SRC = read('account/account-data.js');
const ACCOUNT_SRC = read('account/account.js');
const BASE = 'https://api.rivergate.test';
const TID = '3f2a9c1e-0b7d-4e55-9a10-6c2d8e4f1a20';
const HOSTILE = '<img src=x onerror=alert(1)>';

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 16); i++) await tick(); }

function bodyHtml() {
  const m = /<body>([\s\S]*)<\/body>/.exec(HTML);
  return H.stripScripts(m[1]);
}

// routes: { 'METHOD /path': {status, body, headers, blob} | 'throw' }. Anything not listed answers 404.
function makeWorld(routes, opts) {
  routes = routes || {}; opts = opts || {};
  const store = new Map(opts.signedOut ? [] : [['fl_auth_token', 'tok-1']]);
  (opts.extraStore || []).forEach(([k, v]) => store.set(k, v));
  const calls = [], blobs = [], saves = [];
  const doc = opts.page ? createDocument(bodyHtml()) : createDocument('<body></body>');
  doc.body.addEventListener('click', (e) => {
    const a = e.target;
    if (a && a.localName === 'a' && a.hasAttribute('download')) saves.push({ href: a.getAttribute('href'), name: a.getAttribute('download') });
  });
  const win = {
    console, clearTimeout, Promise, Date, document: doc,
    setTimeout: (fn, ms) => (ms >= 1000 ? 0 : setTimeout(fn, ms)),   // the 30 s revoke timer never holds the process
    URL: { createObjectURL: (b) => { blobs.push(b); return 'blob:made-up/' + blobs.length; }, revokeObjectURL() {} },
    FL_API_BASE: BASE,
    localStorage: {
      get length() { return store.size; }, key: (i) => Array.from(store.keys())[i] || null,
      getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k),
    },
    FormData: function () {},
    fetch: async (url, init) => {
      init = init || {};
      const u = new URL(url);
      const call = { method: init.method || 'GET', path: u.pathname + u.search, auth: (init.headers || {}).Authorization || null,
                     body: init.body === undefined ? undefined : init.body };
      calls.push(call);
      const r = routes[call.method + ' ' + u.pathname] || { status: 404, body: { detail: 'Not Found' } };
      if (r === 'throw') throw new Error('network');
      if (r.gate) await r.gate;   // a test holds the answer back until it opens the gate
      const headers = r.headers || {};
      return {
        ok: r.status >= 200 && r.status < 300, status: r.status,
        headers: { get: (n) => { const k = Object.keys(headers).find((h) => h.toLowerCase() === String(n).toLowerCase()); return k ? headers[k] : null; } },
        json: async () => { if (r.body === undefined) throw new Error('no json'); return r.body; },
        blob: async () => (r.blob || { size: 3, type: 'application/zip' }),
      };
    },
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(API_SRC, win, { filename: 'shared/fl-api.js' });
  if (opts.account) {
    // a stand-in for shared/fl-auth.js: the token is the same stored one fl-api.js reads; sign out everywhere clears it
    win.flAuth = { token: () => store.get('fl_auth_token') || null, email: () => 'owner@rivergate.test', aal: () => 'aal1',
                   signOutAll: async () => { store.delete('fl_auth_token'); return { ok: true, revoked: true }; } };
    vm.runInContext(ACCOUNT_SRC, win, { filename: 'account/account.js' });
  }
  if (opts.page) vm.runInContext(DATA_SRC, win, { filename: 'account/account-data.js' });
  return { win, doc, calls, blobs, saves, $: (id) => doc.getElementById(id) };
}
const last = (w) => w.calls[w.calls.length - 1];
const imgs = (w) => w.doc.querySelectorAll('img').length;
function type(w, el, text) { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }

const STATUS_ACTIVE = { status: 200, body: { tenant_id: TID, status: 'active', closure_requested_at: null, purge_after: null,
  grace_days: 30, purge_enabled: false, closure_enabled: true } };

(async function main() {
  section('1. flTenant.status');
  {
    const w = makeWorld({ 'GET /api/tenant/status': STATUS_ACTIVE });
    ok(w.win.flTenant && typeof w.win.flTenant.status === 'function' && typeof w.win.flTenant.exportZip === 'function'
       && typeof w.win.flTenant.close === 'function', 'window.flTenant has status, exportZip and close');
    const r = await w.win.flTenant.status();
    eq([r.ok, r.status, r.data.tenant_id, r.data.closure_enabled], [true, 200, TID, true], 'status-carrying answer');
    eq([last(w).method, last(w).path, last(w).auth, last(w).body], ['GET', '/api/tenant/status', 'Bearer tok-1', undefined],
       'one GET /api/tenant/status with the session token, no query, no body');
    const out = makeWorld({}, { signedOut: true });
    const r0 = await out.win.flTenant.status();
    eq([r0.ok, r0.status, out.calls.length], [false, 0, 0], 'signed out: status 0 and no request');
  }

  section('2. flTenant.close');
  {
    const ok200 = { status: 200, body: { status: 'closing', tenant_id: TID, purge_after: '2027-01-12T10:00:00+00:00',
      disabled_users: 2, revoked_feeds: 1, reopen: 'contact support before 2027-01-12T10:00:00+00:00', not_done: ['a', 'b'] } };
    const w = makeWorld({ 'POST /api/tenant/close': ok200 });
    const r = await w.win.flTenant.close('  Rivergate Homes ');
    eq([r.ok, r.status, r.data.status, r.message], [true, 200, 'closing', ''], 'a 200 comes back with its body and no message');
    eq([last(w).method, last(w).path], ['POST', '/api/tenant/close'], 'POST /api/tenant/close, no query');
    eq(JSON.parse(last(w).body), { confirm: '  Rivergate Homes ' }, 'the body is exactly {confirm} with the text as typed');
    const cases = [
      [{ status: 403, body: { detail: { error: 'reauth_required', code: 'reauth_required', message: 'sign in again to close the account' } } }, /^For safety, sign out, sign back in/],
      [{ status: 403, body: { detail: 'only the owner can close an account' } }, /^Only the account owner can close/],
      [{ status: 404, body: { detail: 'Not Found' } }, /not available on this server yet/],
      [{ status: 409, body: { detail: { error: 'never_close_ech', code: 'never_close_ech', message: 'x' } } }, /cannot be closed from here/],
      [{ status: 409, body: { detail: { error: 'not_active', code: 'not_active', message: 'x', status: 'closing' } } }, /not active.*already be closing/],
      [{ status: 409, body: { detail: 'your account has no tenant yet' } }, /not linked to an account/],
      [{ status: 422, body: { detail: "type the account's exact name to confirm closing it" } }, /not the account’s exact name/],
      [{ status: 503, body: { detail: 'account closure is not enabled yet (database update 084 not applied)' } }, /needs a server update/],
      [{ status: 503, body: { detail: 'the database is not reachable right now; nothing was changed; try again' } }, /could not finish this just now/],
      ['throw', /Could not reach the server/],
    ];
    for (const [route, re] of cases) {
      const wc = makeWorld({ 'POST /api/tenant/close': route });
      const rc = await wc.win.flTenant.close('Rivergate Homes');
      ok(!rc.ok && re.test(rc.message), 'close ' + (route === 'throw' ? 'network error' : route.status + ' ' + JSON.stringify(route.body.detail).slice(0, 40)) + ' -> ' + rc.message);
    }
    const w422 = makeWorld({ 'POST /api/tenant/close': cases[6][0] });
    ok(/Nothing was changed/.test((await w422.win.flTenant.close('x')).message), 'a refusal says nothing was changed');
  }

  section('3. flTenant.exportZip');
  {
    const w = makeWorld({ 'GET /api/tenant/export': { status: 200, headers: { 'Content-Disposition': 'attachment; filename="fl-export-3f2a9c1e-20261213.zip"' } } }, {});
    const r = await w.win.flTenant.exportZip(TID);
    eq([r.ok, r.filename, r.message], [true, 'fl-export-3f2a9c1e-20261213.zip', ''], 'the server\'s file name when the browser can read it');
    eq([last(w).method, last(w).path, last(w).auth], ['GET', '/api/tenant/export', 'Bearer tok-1'], 'GET /api/tenant/export, no tenant_id');
    eq(w.blobs.length, 1, 'the zip goes through one Blob link');
    eq(w.saves, [{ href: 'blob:made-up/1', name: 'fl-export-3f2a9c1e-20261213.zip' }], 'an <a download> with that name is clicked');
    ok(w.doc.querySelectorAll('a[download]').length === 0, 'the link is removed again');

    const hid = makeWorld({ 'GET /api/tenant/export': { status: 200 } });
    const rh = await hid.win.flTenant.exportZip(TID);
    ok(/^fl-export-3f2a9c1e-\d{8}\.zip$/.test(rh.filename), 'header hidden by CORS: the server\'s own pattern from the tenant id (' + rh.filename + ')');
    const bad = makeWorld({ 'GET /api/tenant/export': { status: 200, headers: { 'Content-Disposition': 'attachment; filename="../../evil name.zip"' } } });
    const rb = await bad.win.flTenant.exportZip(TID);
    ok(/^fl-export-3f2a9c1e-\d{8}\.zip$/.test(rb.filename), 'a header name that is not a plain file name is not used (' + rb.filename + ')');

    const w429 = makeWorld({ 'GET /api/tenant/export': { status: 429, headers: { 'Retry-After': '1800' }, body: { detail: 'one export per account per hour — try again later' } } });
    const r429 = await w429.win.flTenant.exportZip(TID);
    eq([r429.ok, r429.status, r429.retryAfter], [false, 429, '1800'], '429 carries Retry-After');
    ok(/once an hour/.test(r429.message) && /about 30 minutes/.test(r429.message), '429 words name the wait: ' + r429.message);
    eq(w429.saves.length + w429.blobs.length, 0, 'a refusal saves nothing');
    const r429b = await makeWorld({ 'GET /api/tenant/export': { status: 429, body: {} } }).win.flTenant.exportZip(TID);
    ok(/Try again later/.test(r429b.message), '429 without Retry-After says later');
    const words = [[403, /Only the account owner can download/], [404, /not available on this server yet/],
                   [409, /not linked to an account yet/], [503, /could not be prepared just now/]];
    for (const [s, re] of words) {
      const r2 = await makeWorld({ 'GET /api/tenant/export': { status: s, body: { detail: HOSTILE } } }).win.flTenant.exportZip(TID);
      ok(!r2.ok && r2.status === s && re.test(r2.message) && r2.message.indexOf('<img') < 0, 'export ' + s + ' -> ' + r2.message);
    }
    const rt = await makeWorld({ 'GET /api/tenant/export': 'throw' }).win.flTenant.exportZip(TID);
    ok(!rt.ok && rt.status === 0 && /Could not reach the server/.test(rt.message), 'no answer -> plain words');
  }

  section('4. the page');
  {
    for (const s of [403, 409, 422]) {
      const w = makeWorld({ 'GET /api/tenant/status': { status: s, body: { detail: 'x' } } }, { page: true, extraStore: [['fl_role', 'owner'], ['fl_user_role', 'owner']] });
      await settle();
      ok(w.$('acct-data').className.indexOf('hide') >= 0 && w.$('acct-data-body').innerHTML === '', s + ': hidden, even with a role saved in the browser');
      ok(!w.calls.some((c) => c.path.indexOf('/api/me') === 0), s + ': /api/me is never asked');
    }
    const wt = makeWorld({ 'GET /api/tenant/status': 'throw' }, { page: true });
    await settle();
    ok(wt.$('acct-data').className.indexOf('hide') >= 0, 'no answer: hidden');
    const wo = makeWorld({}, { page: true, signedOut: true });
    await settle();
    ok(wo.$('acct-data').className.indexOf('hide') >= 0 && wo.calls.length === 0, 'signed out: hidden, nothing asked');

    const w404 = makeWorld({}, { page: true });
    await settle();
    ok(w404.$('acct-data').className.indexOf('hide') < 0 && /not available on this server yet/.test(w404.$('acct-data-body').textContent), '404: one honest line');
    ok(!w404.$('acct-export-go') && !w404.$('acct-close-go'), '404: no controls');
    const w503 = makeWorld({ 'GET /api/tenant/status': { status: 503, body: { detail: 'x' } } }, { page: true });
    await settle();
    ok(/could not be loaded just now/.test(w503.$('acct-data-body').textContent) && !w503.$('acct-export-go'), '503: one honest line, no controls');

    // the owner, active, closure on
    const closeOk = { status: 200, body: { status: 'closing', tenant_id: TID, purge_after: '2027-01-12T10:00:00+00:00',
      disabled_users: 2, revoked_feeds: 1, reopen: 'contact support', not_done: ['Cancel billing ' + HOSTILE, 'Release numbers'] } };
    const w = makeWorld({ 'GET /api/tenant/status': STATUS_ACTIVE, 'POST /api/tenant/close': closeOk,
                          'GET /api/tenant/export': { status: 200 } }, { page: true });
    await settle();
    ok(w.$('acct-data').className.indexOf('hide') < 0, 'owner: the section shows');
    ok(w.$('acct-export-go') && /Download my data/.test(w.$('acct-export-go').textContent), 'a Download my data button');
    ok(/30 days/.test(w.$('acct-close').textContent) && /reopened/.test(w.$('acct-close').textContent), 'the 30-day hold and reopening are explained');
    const lab = w.doc.querySelector('label[for="acct-close-name"]');
    ok(lab && /account’s name/.test(lab.textContent), 'the name box is labelled');
    const go = w.$('acct-close-go'), name = w.$('acct-close-name');
    ok(go.disabled, 'Close starts disabled');
    type(w, name, '   ');
    ok(go.disabled, 'only spaces: still disabled');
    go.click(); await settle();
    ok(!w.calls.some((c) => c.method === 'POST'), 'a click on the disabled button sends nothing');
    type(w, name, 'Rivergate Homes');
    ok(!go.disabled, 'a typed name enables it');
    go.click(); await settle();
    ok(w.$('acct-close-confirm').className.indexOf('hide') < 0 && w.$('acct-close-ask').className.indexOf('hide') >= 0, 'a second step appears');
    ok(w.doc.activeElement === w.$('acct-close-no'), 'the focus is on Keep it open');
    ok(!w.calls.some((c) => c.method === 'POST'), 'nothing sent yet');
    w.$('acct-close-no').click(); await settle();
    ok(!w.calls.some((c) => c.method === 'POST') && /Nothing was changed/.test(w.$('acct-close-msg').textContent), 'Keep it open sends nothing');
    ok(w.doc.activeElement === go, 'the focus goes back to Close');
    go.click(); await settle();
    w.$('acct-close-yes').click(); await settle();
    const post = w.calls.filter((c) => c.method === 'POST');
    eq(post.map((c) => [c.path, JSON.parse(c.body)]), [['/api/tenant/close', { confirm: 'Rivergate Homes' }]], 'Yes sends one close with the typed name');
    ok(/January 12, 2027/.test(w.$('acct-close').textContent), 'the hold date is shown: ' + w.$('acct-close').textContent.slice(0, 160));
    const items = w.doc.querySelectorAll('#acct-not-done li');
    eq(items.length, 2, 'the steps still to do are listed');
    ok(imgs(w) === 0 && items[0].textContent.indexOf('<img') >= 0, 'a hostile step is shown as text');
    ok(w.doc.activeElement === w.$('acct-closed-h'), 'the focus moves to the result heading');
    ok(!w.$('acct-close-go'), 'no close control after closing');

    // download from the page (a fresh page)
    const wd = makeWorld({ 'GET /api/tenant/status': STATUS_ACTIVE, 'GET /api/tenant/export': { status: 200 } }, { page: true });
    await settle();
    wd.$('acct-export-go').click(); await settle();
    ok(wd.saves.length === 1 && /^fl-export-3f2a9c1e-\d{8}\.zip$/.test(wd.saves[0].name), 'Download saves the zip under the server pattern');
    ok(/is downloading/.test(wd.$('acct-export-msg').textContent), 'and says so');
    const w429 = makeWorld({ 'GET /api/tenant/status': STATUS_ACTIVE, 'GET /api/tenant/export': { status: 429, headers: { 'Retry-After': '120' }, body: {} } }, { page: true });
    await settle();
    w429.$('acct-export-go').click(); await settle();
    ok(/about 2 minutes/.test(w429.$('acct-export-msg').textContent) && w429.$('acct-export-msg').className.indexOf('err') >= 0, '429 on the page names the wait');
    ok(!w429.$('acct-export-go').disabled, 'the button comes back');

    // 422 from the server
    const w422 = makeWorld({ 'GET /api/tenant/status': STATUS_ACTIVE,
      'POST /api/tenant/close': { status: 422, body: { detail: "type the account's exact name to confirm closing it" } } }, { page: true });
    await settle();
    type(w422, w422.$('acct-close-name'), 'Rivergate');
    w422.$('acct-close-go').click(); await settle();
    w422.$('acct-close-yes').click(); await settle();
    ok(/exact name/.test(w422.$('acct-close-msg').textContent) && w422.$('acct-close-msg').className.indexOf('err') >= 0, '422: the plain words');
    ok(w422.$('acct-close-go') && w422.$('acct-close-ask').className.indexOf('hide') < 0 && !w422.$('acct-close-name').disabled, '422: the controls stay');
    ok(w422.doc.activeElement === w422.$('acct-close-name'), '422: the focus is back in the name box');
    const wre = makeWorld({ 'GET /api/tenant/status': STATUS_ACTIVE,
      'POST /api/tenant/close': { status: 403, body: { detail: { code: 'reauth_required', error: 'reauth_required', message: 'x' } } } }, { page: true });
    await settle();
    type(wre, wre.$('acct-close-name'), 'Rivergate Homes');
    wre.$('acct-close-go').click(); await settle();
    wre.$('acct-close-yes').click(); await settle();
    ok(/sign back in/.test(wre.$('acct-close-msg').textContent), 'a stale sign-in says what to do');

    // closure not enabled (patch 084 missing)
    const off = makeWorld({ 'GET /api/tenant/status': { status: 200, body: Object.assign({}, STATUS_ACTIVE.body,
      { closure_enabled: false, detail: 'account closure needs a database update that has not been applied yet' }) } }, { page: true });
    await settle();
    ok(off.$('acct-export-go') && !off.$('acct-close-name') && !off.$('acct-close-go'), 'closure off: download only, no close control');
    ok(/server update that has not been applied/.test(off.$('acct-close').textContent), 'closure off: it says so');

    // already closing
    const closing = makeWorld({ 'GET /api/tenant/status': { status: 200, body: Object.assign({}, STATUS_ACTIVE.body,
      { status: 'closing', closure_requested_at: '2026-12-13T10:00:00+00:00', purge_after: '2027-01-12T10:00:00+00:00' }) } }, { page: true });
    await settle();
    ok(/is closing/.test(closing.$('acct-data-body').textContent) && /January 12, 2027/.test(closing.$('acct-data-body').textContent), 'closing: says so with the hold date');
    ok(!closing.$('acct-close-go'), 'closing: no close control');
    // owner ruling 2026-12-18: the server keeps export open for the owner of a closing account, so the closing view
    // offers Download above the closing words, says until when, and drops the old "no longer available" line
    ok(closing.$('acct-export-go') && !closing.$('acct-export-go').disabled, 'closing: a Download control');
    ok(!closing.$('acct-no-download'), 'closing: no "no longer available" line');
    const cBody = closing.$('acct-data-body').innerHTML;
    ok(cBody.indexOf('id="acct-export"') >= 0 && cBody.indexOf('id="acct-export"') < cBody.indexOf('id="acct-closing"'), 'closing: Download sits above the closing words');
    ok(/You can still download your data until January 12, 2027\./.test(closing.$('acct-download-until').textContent)
       && /After that date downloading is no longer available/.test(closing.$('acct-download-until').textContent), 'closing: says Download works until the hold date');
    ok(/ask support/.test(closing.$('acct-closing').textContent), 'closing: reopening still goes through support');
    closing.$('acct-export-go').click(); await settle();
    ok(closing.calls.some((c) => c.path === '/api/tenant/export'), 'closing: Download asks for the export');
    const closingNoDate = makeWorld({ 'GET /api/tenant/status': { status: 200, body: Object.assign({}, STATUS_ACTIVE.body,
      { status: 'closing', purge_after: null }) } }, { page: true });
    await settle();
    ok(closingNoDate.$('acct-export-go') && /while the account is closing/.test(closingNoDate.$('acct-download-until').textContent), 'closing without a date: still offers Download');
    const closedSt = makeWorld({ 'GET /api/tenant/status': { status: 200, body: Object.assign({}, STATUS_ACTIVE.body, { status: 'closed' }) } }, { page: true });
    await settle();
    ok(!closedSt.$('acct-export-go') && !closedSt.$('acct-export') && closedSt.$('acct-no-download')
       && /no longer available/.test(closedSt.$('acct-closed').textContent) && /ask support/.test(closedSt.$('acct-closed').textContent), 'closed: no Download, says so');
    const hostileDate = makeWorld({ 'GET /api/tenant/status': { status: 200, body: Object.assign({}, STATUS_ACTIVE.body,
      { status: 'closing', purge_after: HOSTILE }) } }, { page: true });
    await settle();
    ok(imgs(hostileDate) === 0 && hostileDate.$('acct-purge-after').textContent === HOSTILE, 'an unreadable date is shown as text');
  }

  section('5. the page source');
  {
    const srcs = H.scriptTags(HTML).map((t) => t.src).filter((u) => !/shared\/fl-theme\.js/.test(u));   // colors only, no server call
    eq(srcs[0], '../config/env.js', 'env.js stays first');
    const api = srcs.findIndex((s) => s && s.split('?')[0] === '../shared/fl-api.js');
    const data = srcs.findIndex((s) => s && s.split('?')[0] === 'account-data.js');
    ok(api > 0 && data > api, 'fl-api.js loads before account-data.js');
    ok(/^account-data\.js\?v=[\w.-]+$/.test(srcs[data] || ''), 'account-data.js carries a ?v= token');
    ok(!/\son[a-z]+\s*=/i.test(HTML) && !/\son[a-z]+=/i.test(DATA_SRC.replace(/\/\*[\s\S]*?\*\//g, '')), 'no inline handlers');
    ok(/replace\(\/\[&<>"'\]\/g/.test(DATA_SRC), 'a five-character escaper');
    const CODE = DATA_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    ok(!/\/api\/me|flMe\b/.test(CODE) && !/localStorage|sessionStorage/.test(CODE), 'no /api/me and no saved role in the code');
    ok(!/\/api\/me/.test(API_SRC.slice(API_SRC.indexOf('window.flTenant'), API_SRC.indexOf('window.flFeedback'))), 'flTenant never asks /api/me');
    const app = read('app.js');
    ok(app.indexOf('You don\u2019t have access to any companies yet.') >= 0 && app.indexOf('Ask the owner of this account to give you access.') >= 0, 'the frozen no-access wording is unchanged');
  }

  section('6. W6-INT review fixes (RC-1/RX-1, RC-2, RB-1..RB-4, RP-2)');
  {
    const NAME = 'Rivergate & Co <i>x</i>';
    const named = (extra) => ({ status: 200, body: Object.assign({}, STATUS_ACTIVE.body, { name: NAME, closable: true }, extra || {}) });
    const closeOk = { status: 200, body: { status: 'closing', tenant_id: TID, purge_after: '2027-01-12T10:00:00+00:00', not_done: [] } };

    // RC-1 / RX-1: the account's name is shown (as text) and Close waits for an exact match
    const w = makeWorld({ 'GET /api/tenant/status': named(), 'POST /api/tenant/close': closeOk, 'GET /api/tenant/export': { status: 200 } }, { page: true });
    await settle();
    ok(w.$('acct-close-want') && w.$('acct-close-want').textContent === NAME, 'RC-1: the account\u2019s exact name is shown');
    // the cross-repo contract: the name is put on the page through textContent only, never through innerHTML
    ok(DATA_SRC.indexOf('esc(want)') < 0 && /\$\('acct-close-want'\)[\s\S]{0,80}\.textContent = state\.closeName/.test(DATA_SRC),
       'RC-1: the name goes in through textContent, not innerHTML');
    const amp = makeWorld({ 'GET /api/tenant/status': named({ name: 'Rivergate &amp; Co' }) }, { page: true });
    await settle();
    eq(amp.$('acct-close-want').textContent, 'Rivergate &amp; Co', 'RC-1: a name that looks like an entity is shown exactly as stored');
    ok(w.doc.querySelectorAll('#acct-close i').length === 0, 'RC-1: the name is shown as text, never as markup');
    const go = w.$('acct-close-go'), name = w.$('acct-close-name');
    for (const wrong of ['rivergate & co <i>x</i>', ' ' + NAME, NAME + ' ', 'Rivergate']) {
      type(w, name, wrong);
      ok(go.disabled, 'RC-1: Close stays disabled for ' + JSON.stringify(wrong));
    }
    type(w, name, NAME);
    ok(!go.disabled, 'RC-1: the exact name enables Close');
    // RB-1 and RC-2: what the owner is told before closing
    const closeText = w.$('acct-close').textContent;
    ok(/Download your data first/.test(closeText) && /switches off every sign-in/.test(closeText) && !/download again/.test(closeText),
       'RC-2: says to download first');
    ok(/still download your data/.test(closeText) && /while the account is closing/.test(closeText) && /until its hold ends 30 days after closing/.test(closeText)
       && /After that date downloading is no longer available/.test(closeText), 'owner ruling: says downloading stays while closing, until the hold date, and not after');
    ok(/two minutes/.test(closeText), 'RB-1: says closing needs a sign-in in the last two minutes');
    // RP-2: the redaction marker is quoted as the file writes it
    ok(w.$('acct-export').textContent.indexOf('[redacted: secret]') >= 0 && w.$('acct-export').textContent.indexOf('REDACTED') < 0,
       'RP-2: the export text quotes the real marker');
    go.click(); await settle();
    w.$('acct-close-yes').click(); await settle();
    eq(w.calls.filter((c) => c.method === 'POST').map((c) => JSON.parse(c.body)), [{ confirm: NAME }], 'RC-1: Yes sends the exact name');
    // owner ruling 2026-12-18: after closing, the server keeps export open for the owner of the closing account, so
    // Download stays (enabled, the busy marker cleared) with a line saying until when
    ok(w.$('acct-export-go') && !w.$('acct-export-go').disabled, 'after closing: Download stays and is enabled');
    ok(!w.$('acct-no-download') && /ask support/.test(w.$('acct-close').textContent), 'after closing: no "no longer available" line; reopening via support');
    ok(/You can still download your data until January 12, 2027\./.test(w.$('acct-download-until').textContent), 'after closing: says Download works until the hold date');
    eq(w.doc.querySelectorAll('#acct-download-until').length, 1, 'after closing: the until line appears once');
    ok(!w.calls.some((c) => c.path === '/api/tenant/export'), 'nothing asks for the export by itself after closing');
    w.$('acct-export-go').click(); await settle();
    eq(w.calls.filter((c) => c.path === '/api/tenant/export').length, 1, 'after closing: Download asks for the export');
    ok(/is downloading/.test(w.$('acct-export-msg').textContent) && !w.$('acct-export-go').disabled, 'after closing: the download finishes and the button comes back');

    // RB-4: an account the server will never close shows one plain line and no close control
    const ech = makeWorld({ 'GET /api/tenant/status': named({ closable: false }) }, { page: true });
    await settle();
    ok(ech.$('acct-export-go') && !ech.$('acct-close-name') && !ech.$('acct-close-go'), 'RB-4: closable false -> download only, no close control');
    ok(/cannot be closed from here/.test(ech.$('acct-close').textContent), 'RB-4: closable false says so');

    // RB-1: the stale-sign-in refusal names the two-minute window
    const rre = await makeWorld({ 'POST /api/tenant/close': { status: 403, body: { detail: { code: 'reauth_required', error: 'reauth_required' } } } }).win.flTenant.close('x');
    ok(/^For safety, sign out, sign back in/.test(rre.message) && /within two minutes/.test(rre.message), 'RB-1: ' + rre.message);

    // RC-2: a switched-off sign-in gets its own words, not the owner-only refusal
    const OFF = { status: 403, body: { detail: { error: 'access_switched_off', code: 'access_switched_off', message: 'Your access to this account has been switched off.' } } };
    const ex = await makeWorld({ 'GET /api/tenant/export': OFF }).win.flTenant.exportZip(TID);
    ok(!ex.ok && /switched off/.test(ex.message) && !/Only the account owner/.test(ex.message), 'RC-2: export 403 switched off -> ' + ex.message);
    const cl = await makeWorld({ 'POST /api/tenant/close': OFF }).win.flTenant.close('x');
    ok(!cl.ok && /switched off/.test(cl.message) && !/Only the account owner/.test(cl.message), 'RC-2: close 403 switched off -> ' + cl.message);
    const back = makeWorld({ 'GET /api/tenant/status': OFF }, { page: true });
    await settle();
    ok(back.$('acct-data').className.indexOf('hide') < 0 && /switched off/.test(back.$('acct-data-body').textContent) && /ask support/i.test(back.$('acct-data-body').textContent),
       'RC-2: a switched-off owner coming back sees one plain line, not nothing');
    ok(!back.$('acct-export-go') && !back.$('acct-close-go'), 'RC-2: and no controls');

    // RB-3: Download and Close never fail silently while the other one is running
    let openExport; const exportGate = new Promise((r) => { openExport = r; });
    const b = makeWorld({ 'GET /api/tenant/status': named(), 'POST /api/tenant/close': closeOk,
                          'GET /api/tenant/export': { status: 200, gate: exportGate } }, { page: true });
    await settle();
    b.$('acct-export-go').click(); await settle();
    type(b, b.$('acct-close-name'), NAME);
    ok(!b.$('acct-close-go').disabled, 'RB-3: the exact name enables Close even while a download runs');
    b.$('acct-close-go').click(); await settle();
    b.$('acct-close-yes').click(); await settle();
    ok(!b.calls.some((c) => c.method === 'POST'), 'RB-3: no close is sent while the download runs');
    ok(/Wait for the download to finish/.test(b.$('acct-close-msg').textContent), 'RB-3: Yes during a download says to wait: ' + b.$('acct-close-msg').textContent);
    openExport(); await settle();
    b.$('acct-close-yes').click(); await settle();
    eq(b.calls.filter((c) => c.method === 'POST').length, 1, 'RB-3: once the download is done, Yes closes');
    let openClose; const closeGate = new Promise((r) => { openClose = r; });
    const c2 = makeWorld({ 'GET /api/tenant/status': named(), 'POST /api/tenant/close': Object.assign({}, closeOk, { gate: closeGate }),
                           'GET /api/tenant/export': { status: 200 } }, { page: true });
    await settle();
    type(c2, c2.$('acct-close-name'), NAME);
    c2.$('acct-close-go').click(); await settle();
    c2.$('acct-close-yes').click(); await settle();
    ok(c2.$('acct-export-go').disabled, 'RB-3: Download is disabled while the close runs');
    c2.$('acct-export-go').click(); await settle();
    ok(!c2.calls.some((x) => x.path === '/api/tenant/export'), 'RB-3: no download starts while the close runs');
    openClose(); await settle();

    // RB-2: Sign out everywhere on the same page takes the Your data section away
    const so = makeWorld({ 'GET /api/tenant/status': named() }, { page: true, account: true });
    await settle();
    ok(so.$('acct-data').className.indexOf('hide') < 0 && so.$('acct-out-go'), 'RB-2: signed in, both parts show');
    so.$('acct-out-go').click(); await settle();
    so.$('acct-out-yes').click(); await settle();
    ok(so.$('acct-signed-out'), 'RB-2: the account part shows signed out');
    ok(so.$('acct-data').className.indexOf('hide') >= 0 && !so.$('acct-export-go') && !so.$('acct-close-name'), 'RB-2: the Your data section is gone too');
  }

  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
