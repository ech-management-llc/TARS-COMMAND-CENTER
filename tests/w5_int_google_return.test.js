'use strict';
/* W5-INT (w5-07 V2-1) — the board root's answer to a return from Google, run (not grepped) against app.js's own
   noticeGoogleReturn in a small sandbox, then the Connections tile reading the hand-over.
   Run:  node tests/w5_int_google_return.test.js   (exit code 1 on failure)

     1. ?google=write_granted is a SUCCESS on the board root: a plain green sentence, never "Google connect failed".
     2. Every calendar-writing refusal slug (write_not_granted, account_mismatch, writes_off, not_connected,
        needs_update) has its own plain words; the older connect slugs still read as before; an unknown slug gets
        the general sentence and nothing from the address is put on the page as it came.
     3. The query is still scrubbed (a reload never repeats the banner), but the two slugs are first left on the
        board's window (slugs only) so the Connections tile can show the same return in its Google card, once,
        and only while fresh.
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { read, inlineScript } = require('./w2_30_tile_harness');
const { createDocument } = require('./mini_dom');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

// app.js's noticeGoogleReturn, cut out by its braces, run in a sandbox with a fake page.
const APP = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
function fnSource(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('no function ' + name + ' in app.js');
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (d === 0) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
const NOTICE = fnSource(APP, 'noticeGoogleReturn');

function runRoot(search) {
  const appended = [], replaced = [];
  const body = { appendChild(el) { appended.push(el); } };
  const document = {
    body,
    createElement() { return { style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, remove() {}, textContent: '' }; },
  };
  const win = {
    document, URLSearchParams, Object, String, Date, RegExp, JSON,
    location: { search, pathname: '/' },
    history: { replaceState(a, b, u) { replaced.push(u); } },
    setTimeout() {},
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(NOTICE + '\nnoticeGoogleReturn();', win, { filename: 'app.js#noticeGoogleReturn' });
  const bar = appended[0];
  return { bar, text: bar ? bar.textContent : '', css: bar ? bar.style.cssText : '', replaced, win };
}

// The Connections tile, loaded with no query of its own, inside a board whose window holds the hand-over.
const TILE = 'layers/connections/artifact/index.html';
const MARK = 'GET /api/connections/status';
function loadTileUnder(parent) {
  const html = read(TILE);
  const b = html.indexOf('<body>'), s = html.indexOf('<script', b);
  const doc = createDocument(html.slice(b + 6, s));
  const win = {
    document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, URLSearchParams, Object, Array, String,
    Number, Date, JSON, Math, RegExp, isNaN, encodeURIComponent, decodeURIComponent, Error,
    location: { origin: 'https://board.test', hostname: 'board.test', href: 'https://board.test/x', search: '' },
    confirm: () => true, open: () => {}, _listeners: {},
    addEventListener(t, f) { (this._listeners[t] = this._listeners[t] || []).push(f); },
    postMessage() {},
  };
  win.window = win; win.top = win; win.self = win;
  win.parent = parent;
  const st = {
    tenant_id: 't-1', db: { ok: true }, agent: { checked: false, reachable: null },
    google: { available: true, connected: true, google_email: 'office@rivergate.example', scopes: 'openid email', connected_at: '2026-11-02T10:00:00Z' },
    text_tars: { available: true, entitled: false }, allow_list: { available: true, entitled: false, visible: true },
    plaid: { available: true, visible: true, env: 'sandbox', items: [], needs_review: 0 },
    documents: { available: true, count: 0 }, team: { available: true, visible: true, total: 1, active: 1 },
    transactions: { available: true, latest_date: null }, mail_sender: {},
    switches: { calendar_write_enabled: { on: false, declared: true } },
  };
  win.flApi = { authed: () => true, callX: (m, p) => Promise.resolve(p === '/api/connections/status' ? { ok: true, status: 200, data: st } : { ok: true, status: 200, data: [] }) };
  win.flMe = { read: () => Promise.resolve({ ok: true, status: 200, data: { role: 'owner', tenant_id: 't-1', is_genesis: false } }) };
  win.FLTextTars = { mount(el) { el.innerHTML = '<div class="tt-card">setup card</div>'; } };
  vm.createContext(win);
  vm.runInContext(inlineScript(html, MARK), win, { filename: TILE });
  return { doc, win };
}
const gmsg = (t) => { const m = t.doc.getElementById('msg-google'); return m ? m.textContent : null; };

(async function main() {
  section('1. write_granted is a success on the board root');
  let r = runRoot('?google=write_granted');
  ok(/Calendar writing is allowed\. An item you approve in the app can now be added to your Google Calendar\./.test(r.text), 'write_granted reads as allowed (got ' + JSON.stringify(r.text) + ')');
  ok(!/failed/i.test(r.text), 'write_granted never says "failed"');
  ok(/#34d399/.test(r.css), 'write_granted is drawn green (success), not red');
  eq(r.bar && r.bar.attrs.role, 'status', 'the banner is a status line');
  r = runRoot('?google=connected');
  ok(/Google connected/.test(r.text) && /#34d399/.test(r.css), 'connected is still a green success');

  section('2. every refusal slug has plain words');
  const WRITE = {
    write_not_granted: /Calendar writing was not turned on — calendar writing was not allowed at the Google screen, so the connection stays read-only\./,
    account_mismatch: /Calendar writing was not turned on — a different Google account answered; the connected account is unchanged\./,
    writes_off: /Calendar writing was not turned on — calendar writing is turned off on the server\./,
    not_connected: /Calendar writing was not turned on — Google is not connected; connect it first\./,
    needs_update: /Calendar writing was not turned on — this needs a database update that has not been applied yet\./,
  };
  for (const k of Object.keys(WRITE)) {
    r = runRoot('?google=error&reason=' + k);
    ok(WRITE[k].test(r.text), k + ' reads ' + WRITE[k] + ' (got ' + JSON.stringify(r.text) + ')');
    ok(/#f87171/.test(r.css), k + ' is drawn as a refusal (red)');
    ok(!/try again from System Requirements/.test(r.text), k + ' is not the general sentence');
  }
  // RC-2: a shared slug may come from the calendar-writing upgrade too (the API does not say which flow), and every
  // refusal leaves the stored connection untouched, so the general banner never says the connection failed.
  for (const k of ['consent_denied', 'bad_state', 'exchange_failed', 'no_refresh_token', 'userinfo_failed', 'server_config', 'not_owner']) {
    r = runRoot('?google=error&reason=' + k);
    ok(/^⚠️ Google did not finish — .+\. Nothing already connected was changed\.$/.test(r.text), k + ' reads as did-not-finish, connection unchanged (got ' + JSON.stringify(r.text) + ')');
    ok(!/connect failed/i.test(r.text), k + ' never says the connect failed');
  }
  r = runRoot('?google=error&reason=consent_denied');
  ok(/Google did not finish — you backed out at the Google consent screen\./.test(r.text), 'an older connect slug keeps its reason');
  r = runRoot('?google=error&reason=toString');
  ok(/Google did not finish — try again from System Requirements\./.test(r.text), 'a prototype name is not a known reason');
  r = runRoot('?google=error&reason=%3Cimg%20src%3Dx%3E');
  ok(/Google did not finish — try again from System Requirements\./.test(r.text) && !/<img/.test(r.text), 'an unknown slug gets the general sentence, never the typed text');
  r = runRoot('?google=error&reason=write_not_granted');
  ok(!/Nothing already connected was changed/.test(r.text), 'an upgrade reason keeps its own words only');
  ok(/bar\.textContent = msg/.test(NOTICE) && !/innerHTML/.test(NOTICE), 'the banner is set as text, never as markup');
  r = runRoot('');
  eq(r.bar, undefined, 'no query: no banner');
  eq(r.win.FL_GOOGLE_RETURN, undefined, 'no query: nothing handed over');

  section('3. scrubbed, but handed to the Connections tile first');
  r = runRoot('?google=write_granted');
  eq(r.replaced, ['/'], 'the query is still scrubbed so a reload does not repeat the banner');
  const R = r.win.FL_GOOGLE_RETURN;
  ok(R && R.google === 'write_granted' && R.reason === '' && typeof R.at === 'number', 'the slugs are left on the board window (got ' + JSON.stringify(R) + ')');
  r = runRoot('?google=error&reason=%3Cimg%20src%3Dx%3E');
  eq(r.win.FL_GOOGLE_RETURN.reason, '', 'a reason that is not a plain slug is not handed over');
  ok(NOTICE.indexOf('FL_GOOGLE_RETURN') < NOTICE.indexOf('replaceState'), 'the hand-over is written before the scrub');

  let parent = { postMessage() {}, location: { search: '' }, FL_GOOGLE_RETURN: { google: 'write_granted', reason: '', at: Date.now() } };
  let t = loadTileUnder(parent);
  await settle();
  ok(/Calendar writing is allowed\./.test(gmsg(t) || ''), 'the tile shows the handed-over return in its Google card (got ' + JSON.stringify(gmsg(t)) + ')');
  eq(parent.FL_GOOGLE_RETURN, null, 'the tile takes it once');
  t = loadTileUnder(parent);
  await settle();
  eq(gmsg(t), '', 'a second open of the tile shows nothing');
  parent = { postMessage() {}, location: { search: '' }, FL_GOOGLE_RETURN: { google: 'error', reason: 'writes_off', at: Date.now() } };
  t = loadTileUnder(parent);
  await settle();
  ok(/Calendar writing is turned off on the server, so nothing was changed\./.test(gmsg(t) || ''), 'a handed-over refusal reads in the card');
  parent = { postMessage() {}, location: { search: '' }, FL_GOOGLE_RETURN: { google: 'write_granted', reason: '', at: Date.now() - 60 * 60 * 1000 } };
  t = loadTileUnder(parent);
  await settle();
  eq(gmsg(t), '', 'an hour-old return is never shown');
  parent = { postMessage() {}, location: { search: '' }, FL_GOOGLE_RETURN: { google: '<b>hi</b>', reason: '', at: Date.now() } };
  t = loadTileUnder(parent);
  await settle();
  ok(/Google could not be connected\. Try again\./.test(gmsg(t) || '') && !/<b>/.test(gmsg(t) || ''), 'an odd value reads as the general sentence');
  t = loadTileUnder({ postMessage() {}, get location() { throw new Error('cross-origin'); }, get FL_GOOGLE_RETURN() { throw new Error('cross-origin'); } });
  await settle();
  eq(gmsg(t), '', 'an unreadable parent shows nothing and does not throw');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
