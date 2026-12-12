'use strict';
/* W5-07 — Google Calendar writing on the Connections screen, run (not grepped) against the mini DOM with a fake API.
   Run:  node tests/w5_07_google_write.test.js   (exit code 1 on failure)

     1. The Google card reads the two facts from the one status read (switches.calendar_write_enabled.on and a
        calendar write scope in google.scopes, as a string or a list): no extra read on load.
     2. Switch off, not granted: one plain sentence, no button. Switch on, not granted: an owner gets
        "Allow calendar writing"; a member gets a sentence. Granted + on: "Calendar writing allowed", approval
        first, a texted YES never adds one. Granted + off: says it is turned off on the server.
     3. The button asks GET /api/oauth/google/start?purpose=calendar_write and opens only an accounts.google.com
        address; every refusal (503 off / needs update / not set up, 409, 403, 422, no answer) is plain words.
     4. A return from Google (?google=write_granted, ?google=error&reason=<slug> for every write slug) shows one
        plain sentence in the Google card; an unknown slug never reaches the page as it came.
     5. No hand-rolled fetch; the read-only connect button is unchanged. Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { loadTile, settle, read, text, inlineScript } = require('./w2_30_tile_harness');
const { createDocument } = require('./mini_dom');

const TILE = 'layers/connections/artifact/index.html';
const MARK = 'GET /api/connections/status';
const W_EVENTS = 'https://www.googleapis.com/auth/calendar.events';
const W_CAL = 'https://www.googleapis.com/auth/calendar';
const READ_SCOPES = 'openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly';
let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const OWNER_ME = { ok: true, status: 200, data: { role: 'owner', tenant_id: 't-1', is_genesis: false } };
const MEMBER_ME = { ok: true, status: 200, data: { role: 'user', tenant_id: 't-1', is_genesis: false } };
const OKS = (d) => ({ ok: true, status: 200, data: d });
function status(scopes, on, over) {
  return Object.assign({
    tenant_id: 't-1', db: { ok: true }, agent: { checked: false, reachable: null },
    google: { available: true, connected: true, google_email: 'office@rivergate.example', scopes, connected_at: '2026-11-02T10:00:00Z' },
    text_tars: { available: true, entitled: false },
    allow_list: { available: true, entitled: false, visible: true },
    plaid: { available: true, visible: true, env: 'sandbox', items: [], needs_review: 0 },
    documents: { available: true, count: 0 },
    team: { available: true, visible: true, total: 1, active: 1 },
    transactions: { available: true, latest_date: null }, mail_sender: {},
    switches: { calendar_write_enabled: { on, declared: true } },
  }, over || {});
}
function world(me, st, start) {
  return loadTile(TILE, MARK, { me, respond: (m, p) => {
    if (m === 'GET' && p === '/api/connections/status') return OKS(st);
    if (m === 'GET' && p === '/api/team') return OKS([]);
    if (m === 'GET' && p.indexOf('/api/oauth/google/start') === 0) return start || null;
    return null;
  } });
}
function gcard(t) {
  const c = Array.from(t.doc.querySelectorAll('.conn')).find((el) => /EMAIL AND CALENDAR \(GOOGLE\)/.test(el.textContent));
  return c ? c.textContent.replace(/\s+/g, ' ') : '';
}
const writeBtn = (t) => t.doc.querySelector('[data-act="g-write"]');
const startCalls = (t) => t.calls.filter((c) => c.p.indexOf('/api/oauth/google/start') === 0).map((c) => c.m + ' ' + c.p);
async function clickWrite(t) { await settle(); const b = writeBtn(t); if (b) b.click(); await settle(); return !!b; }

// The harness's location has no query, so the return cases run the tile in a copy of its loader with one.
function loadWithQuery(search, opts) {
  opts = opts || {};
  const html = read(TILE);
  const b = html.indexOf('<body>'), s = html.indexOf('<script', b);
  const doc = createDocument(html.slice(b + 6, s));
  const calls = [];
  const win = {
    document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, URLSearchParams, Object, Array, String,
    Number, Date, JSON, Math, RegExp, isNaN, encodeURIComponent, decodeURIComponent, Error,
    location: { origin: 'https://board.test', hostname: 'board.test', href: 'https://board.test/x' + search, search },
    confirm: () => true, open: () => {}, _listeners: {},
    addEventListener(t, f) { (this._listeners[t] = this._listeners[t] || []).push(f); },
    postMessage() {},
  };
  win.window = win; win.top = win; win.self = win;
  win.parent = opts.parent || { postMessage() {} };
  win.flApi = { authed: () => true, callX: (m, p) => {
    calls.push({ m, p });
    if (p === '/api/connections/status') return Promise.resolve(OKS(status(READ_SCOPES, true)));
    return Promise.resolve({ ok: true, status: 200, data: [] });
  } };
  win.flMe = { read: () => Promise.resolve(OWNER_ME) };
  win.FLTextTars = { mount(el) { el.innerHTML = '<div class="tt-card">setup card</div>'; } };
  vm.createContext(win);
  vm.runInContext(inlineScript(html, MARK), win, { filename: TILE });
  return { doc, win, calls };
}

(async function main() {
  const src = read(TILE);

  section('1. the two facts come from the one status read');
  let t = world(OWNER_ME, status(READ_SCOPES, true));
  await settle();
  eq(t.calls[0] && t.calls[0].p, '/api/connections/status', 'the status route is read');
  eq(t.calls.filter((c) => c.p.indexOf('/api/oauth/') === 0).length, 0, 'no extra Google read on load');
  ok(!!writeBtn(t), 'switch on + read-only scopes (string): the owner gets the button');
  t = world(OWNER_ME, status(READ_SCOPES.split(' ').concat([W_EVENTS]), true));
  await settle();
  ok(/Calendar writing allowed/.test(gcard(t)) && !writeBtn(t), 'a list of scopes holding calendar.events reads as granted');
  t = world(OWNER_ME, status(READ_SCOPES + ' ' + W_CAL, true));
  await settle();
  ok(/Calendar writing allowed/.test(gcard(t)), 'the full calendar scope reads as granted');
  t = world(OWNER_ME, status(READ_SCOPES + ' ' + W_CAL + '.readonly.extra', true));
  await settle();
  ok(!/Calendar writing allowed/.test(gcard(t)) && !!writeBtn(t), 'a scope that only starts like a write scope is not a grant');

  section('2. every combination in plain words');
  t = world(OWNER_ME, status(READ_SCOPES, false));
  await settle();
  ok(/Adding events to your Google Calendar is turned off\. Nothing is written to Google\./.test(gcard(t)), 'off + not granted: one sentence');
  ok(!writeBtn(t), 'and no button while the switch is off');
  ok(/Read-only: the board reads mail and calendar events/.test(gcard(t)), 'the read-only line stays');
  t = world(OWNER_ME, status({}, false, { switches: undefined }));
  await settle();
  ok(!writeBtn(t) && /turned off/.test(gcard(t)), 'no switches block (older server): treated as off, no button');
  t = world(MEMBER_ME, status(READ_SCOPES, true));
  await settle();
  ok(/Only the account owner can allow calendar writing\./.test(gcard(t)) && !writeBtn(t), 'a member gets a sentence, no button');
  t = world(OWNER_ME, status(READ_SCOPES, true));
  await settle();
  ok(/Calendar writing not allowed yet/.test(gcard(t)) && /Nothing is added without your approval/.test(gcard(t)), 'on + not granted explains the button');
  t = world(OWNER_ME, status(READ_SCOPES + ' ' + W_EVENTS, true));
  await settle();
  let g = gcard(t);
  ok(/Each one needs your approval in the app first; a texted YES never adds one\./.test(g), 'granted + on: approval first, never a texted YES');
  ok(!/Read-only:/.test(g) && /never deletes or changes anything already in Google/.test(g), 'and no longer claims read-only');
  t = world(OWNER_ME, status(READ_SCOPES + ' ' + W_EVENTS, false));
  await settle();
  g = gcard(t);
  ok(/Calendar writing is turned off/.test(g) && /nothing is added to Google/.test(g) && !writeBtn(t), 'granted + off: turned off on the server');
  t = world(OWNER_ME, status(READ_SCOPES, true, { google: { available: true, connected: false } }));
  await settle();
  ok(!writeBtn(t) && !/Calendar writing/.test(gcard(t)), 'not connected: no write line at all');
  ok(!!t.doc.querySelector('[data-act="g-connect"]'), 'and the read-only Connect button is unchanged');

  section('3. the button and every refusal');
  t = world(OWNER_ME, status(READ_SCOPES, true), OKS({ auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' }));
  ok(await clickWrite(t), 'the button is there');
  eq(startCalls(t), ['GET /api/oauth/google/start?purpose=calendar_write'], 'asks for the write purpose, once');
  eq(t.win.location.href, 'https://accounts.google.com/o/oauth2/v2/auth?x=1', 'opens the Google consent address');
  t = world(OWNER_ME, status(READ_SCOPES, true), OKS({ auth_url: 'https://accounts.google.com.evil.example/x' }));
  await clickWrite(t);
  eq(t.win.location.href, 'https://board.test/x', 'a look-alike address is never opened');
  ok(/did not send a Google sign-in address/.test(gcard(t)), 'and says so');
  const refusals = [
    [{ ok: false, status: 503, data: { detail: 'Google Calendar writes are not turned on' } }, /Calendar writing is turned off on the server, so nothing was asked of Google\./],
    [{ ok: false, status: 503, data: { detail: 'this feature needs a database update that has not been applied yet' } }, /needs a database update that has not been applied yet/],
    [{ ok: false, status: 503, data: { detail: 'Google OAuth is not configured on the server' } }, /Calendar writing is not set up on the server yet\./],
    [{ ok: false, status: 409, data: { detail: 'Google is not connected for this tenant' } }, /Connect Google first, then allow calendar writing\./],
    [{ ok: false, status: 403, data: { detail: 'only a Tenant-Owner can connect Google for their tenant' } }, /Only the account owner can allow calendar writing\./],
    [{ ok: false, status: 422, data: { detail: 'purpose must be one of' } }, /needs a server update/],
    [{ ok: false, status: 0, data: null }, /No answer from the server/],
    [{ ok: false, status: 500, data: null }, /could not be started just now \(error 500\)/],
  ];
  for (const [ans, re] of refusals) {
    t = world(OWNER_ME, status(READ_SCOPES, true), ans);
    await clickWrite(t);
    ok(re.test(gcard(t)), ans.status + ' ' + JSON.stringify(ans.data && ans.data.detail) + ' reads ' + re);
    eq(t.win.location.href, 'https://board.test/x', 'and nothing is opened on ' + ans.status);
  }

  section('4. a return from Google');
  const returns = [
    ['?google=write_granted', /Calendar writing is allowed\./],
    ['?google=connected', /Google is connected\./],
    ['?google=error&reason=write_not_granted', /Calendar writing was not allowed on the Google screen, so the connection stays read-only\./],
    ['?google=error&reason=account_mismatch', /A different Google account answered\. The connected account is unchanged/],
    ['?google=error&reason=writes_off', /Calendar writing is turned off on the server, so nothing was changed\./],
    ['?google=error&reason=not_connected', /Connect Google first, then allow calendar writing\./],
    ['?google=error&reason=needs_update', /needs a database update that has not been applied yet/],
    ['?google=error&reason=bad_state', /expired or was already used/],
    ['?google=error&reason=consent_denied', /You backed out at the Google screen/],
    ['?google=error&reason=%3Cimg%20src%3Dx%3E', /^(?![\s\S]*<img)[\s\S]*Google could not be connected\. Try again\./],
    ['?google=%3Cb%3Ehi%3C%2Fb%3E', /Google could not be connected\. Try again\./],
  ];
  for (const [q, re] of returns) {
    const w = loadWithQuery(q);
    await settle();
    const c = Array.from(w.doc.querySelectorAll('.conn')).find((el) => /EMAIL AND CALENDAR \(GOOGLE\)/.test(el.textContent));
    const msg = w.doc.getElementById('msg-google');
    ok(!!msg && re.test(msg.textContent), q + ' shows ' + re + ' (got ' + JSON.stringify(msg && msg.textContent) + ')');
    ok(!!c && !c.querySelector('img') && !Array.from(c.querySelectorAll('b')).some((x) => /hi/.test(x.textContent)), q + ': nothing from the address becomes an element');
  }
  let w = loadWithQuery('', { parent: { postMessage() {}, location: { search: '?google=write_granted' } } });
  await settle();
  ok(/Calendar writing is allowed\./.test(w.doc.getElementById('msg-google').textContent), 'a same-origin board still carrying the query is read');
  w = loadWithQuery('', { parent: { postMessage() {}, get location() { throw new Error('cross-origin'); } } });
  await settle();
  eq(w.doc.getElementById('msg-google').textContent, '', 'an unreadable parent shows nothing and does not throw');
  w = loadWithQuery('');
  await settle();
  eq(w.doc.getElementById('msg-google').textContent, '', 'no query, no sentence');

  section('5. no hand-rolled fetch');
  const script = inlineScript(src, MARK);
  ok(!/\bfetch\s*\(/.test(script), 'the tile script calls no fetch() of its own');
  ok(/api\('GET','\/api\/oauth\/google\/start\?purpose=calendar_write'\)/.test(script), 'the write start goes through the flApi.callX wrapper');
  ok(/api\('GET','\/api\/oauth\/google\/start'\)/.test(script), 'the read-only connect still asks the plain start');
  ok(!fs.readFileSync(path.join(__dirname, '..', TILE), 'utf8').includes('gmail.compose'), 'no Gmail write scope anywhere on the screen');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
