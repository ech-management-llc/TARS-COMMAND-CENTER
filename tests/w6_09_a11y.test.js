#!/usr/bin/env node
/* tests/w6_09_a11y.test.js — W6-09: the board shell with a keyboard and a screen reader.

   The real index.html body, config/*.json, shared/fl-dialog.js, agents.js and app.js (plus the helpers the
   w3_10_shell_home harness loads) run in a vm window over tests/mini_dom.js. The sign-in service, the Foundation Layer
   API, FLState and the other helpers are fakes. Made-up data only ("Rivergate", example.test); no network.

     1  shared/fl-dialog.js: role and aria attributes, inert set and lifted exactly, focus in and back, Tab wraps both
        ways, Escape closes only the top of two stacked dialogs, nodes already inert stay inert, the sign-in form owns Esc
     2  the drill-in overlay #ov is a dialog labelled by its title; focus on Back; the board inert; Back gives it all back
     3  the setup modal: a dialog labelled "Set up …"; focus survives the repaint after Hire; Esc closes it alone, even
        above an open tile
     4  TARS chat #gov: a dialog labelled by gov-title, focus on the message box, Close gives focus back to the TARS button;
        message boxes have labels, the messages are a log, the chat chip says whether its chat is open
     5  disclosure state: the lasso toggles, a brief item, the two sign-in toggles
     6  names: every button and link has an accessible name, every control has a label (home, tile, setup, gate, TARS)
     7  live regions: #home is not live; a REFRESH the person pressed is said once on #board-status, its failure in the
        ribbon's words, an access change in plain words; a plain redraw says nothing
     8  index.html: the skip link first, no inline endpoint literal, config/env.js before the deferred scripts,
        fl-dialog.js before agents.js, one ?v= stamp
    10  the tile-settings card and the scope chooser (tile pages): dialogs with labels, focus inside and given back,
        the page behind inert, Tab wraps, Esc closes; a chooser row is a checkbox a keyboard can toggle
    11  onboarding/index.html: every control has a label pointing at it, no two labels point at one id
    13  sign-up (W6-04 carry-forward): an optional company name with a label goes to flSignup.create as the 4th argument;
        the 403 and the two 503 answers have their own words; no terms version is sent
    14  sign-up (W6-INT RC-2): the board asks for the API's email shape and an 8-character password (counted as the API
        counts) before sending, never stricter; the API's 422 says what to fix, never "try again"
    15  chat history (W6-INT RB-2): the saved thread goes into the TARS and dock logs while they are switched off, so a
        screen reader does not read it all aloud; new turns land in a live log

   Plain node:   node tests/w6_09_a11y.test.js      (exit 1 on any failure) */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');
const { stripScripts, scriptBlocks } = require('./_html_scan');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SCRIPTS = ['shared/fl-dialog.js', 'shared/fl-api-market.js', 'shared/fl-home-market.js', 'shared/fl-access.js', 'agents.js',
  'shared/fl-brief-router.js', 'app.js'];
const REGISTRY = JSON.parse(read('config/layers.json'));
const TENANT = JSON.parse(read('config/tenant.json'));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

function bodyOf(html) { return stripScripts(html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('</body>'))); }
class FakeStorage {
  constructor(init) { this.m = new Map(Object.entries(init || {})); }
  get length() { return this.m.size; }
  key(i) { const k = Array.from(this.m.keys())[i]; return k === undefined ? null : k; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
function b64url(s) { return Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function jwt(sub, email) { return b64url('{"alg":"ES256"}') + '.' + b64url(JSON.stringify({ sub, email })) + '.sig'; }
const settle = async (n) => { for (let i = 0; i < (n || 40); i++) await new Promise((r) => setImmediate(r)); };
const wait = async () => { await settle(30); await new Promise((r) => setTimeout(r, 80)); await settle(30); };

function fakeFLState(win, server) {
  const acct = () => { const t = win.localStorage.getItem('fl_auth_token'); if (!t) return null; try { return JSON.parse(Buffer.from(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()).sub; } catch (e) { return null; } };
  const lsName = (k) => k + '::' + (acct() || 'anon');
  const get = (k) => { const v = win.localStorage.getItem(lsName(k)); return v == null ? null : JSON.parse(v); };
  const set = (k, v) => win.localStorage.setItem(lsName(k), JSON.stringify(v));
  return {
    load(key, lsKey) {
      const a = acct();
      if (!a) { const l = get(lsKey); return Promise.resolve({ value: l, source: l != null ? 'local' : 'none' }); }
      const row = server[a] && server[a][key];
      if (row !== undefined) { set(lsKey, row); return Promise.resolve({ value: JSON.parse(JSON.stringify(row)), source: 'server' }); }
      return Promise.resolve({ value: null, source: 'none' });
    },
    loadOrAdopt(key, lsKey, adopt) {
      return this.load(key, lsKey).then((r) => {
        if (r.source !== 'none' || !acct()) return r;
        const legacy = adopt ? adopt() : null;
        if (legacy == null) return r;
        return this.saveNow(key, lsKey, legacy).then(() => ({ value: legacy, source: 'migrated' }));
      });
    },
    save(key, lsKey, v) { return this.saveNow(key, lsKey, v); },
    saveNow(key, lsKey, v) {
      set(lsKey, v);
      const a = acct();
      if (!a) return Promise.resolve({ ok: false, status: 0, local: true });
      (server[a] = server[a] || {})[key] = JSON.parse(JSON.stringify(v));
      return Promise.resolve({ ok: true, status: 200 });
    },
    local: get, setLocal: set, removeLocal(k) { win.localStorage.removeItem(lsName(k)); },
    storageKey: lsName, suffix: () => '::' + (acct() || 'anon'), account: acct, flush() {},
  };
}

async function makeBoard(opts) {
  opts = opts || {};
  const doc = createDocument(bodyOf(read('index.html')));
  const init = Object.assign({}, opts.storage || {});
  if (opts.session) init.tcc_session = JSON.stringify(opts.session);
  if (opts.token) { init.fl_auth_token = jwt(opts.token.sub, opts.token.email); init.fl_auth_email = opts.token.email; }
  const localStorage = new FakeStorage(init);
  const calls = [];
  const api = opts.api || (() => ({ ok: false, status: 503, data: null }));
  const registry = JSON.parse(JSON.stringify(REGISTRY));
  const target = new EventTarget();
  const win = {
    document: doc, localStorage, sessionStorage: new FakeStorage(),
    location: { hostname: 'board.example.test', origin: 'https://board.example.test', pathname: '/', search: '', hash: '',
      href: 'https://board.example.test/', reloads: 0, reload() { this.reloads++; }, replace() {} },
    history: { replaceState() {} }, navigator: {},
    console, URL, URLSearchParams, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 50)),
    clearTimeout: (t) => clearTimeout(t), setInterval: () => 0, clearInterval: () => {},
    Event, CustomEvent, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }), alert() {}, confirm: () => false,
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    fetch(url) {
      const u = String(url).replace(/^\.\//, '').split('?')[0];
      const j = (d) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(JSON.stringify(d))) });
      if (u === 'config/tenant.json') return j(TENANT);
      if (u === 'config/layers.json') return j(registry);
      calls.push('FETCH ' + u);
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('404')) });
    },
  };
  win.window = win; win.self = win; win.globalThis = win;
  doc._window = target;
  const token = () => localStorage.getItem('fl_auth_token');
  win.flAuth = Object.assign({
    configured: () => true, token, email: () => localStorage.getItem('fl_auth_email'),
    ended: () => null, markEnded() {}, needsRefresh: () => false, refresh: () => Promise.resolve(true),
    signIn: () => Promise.resolve({ error: 'not in tests' }), signOut() { localStorage.removeItem('fl_auth_token'); },
    requestPasswordReset: () => Promise.resolve({ ok: true }),
  }, opts.flAuth || {});
  const callX = (method, p, body) => { calls.push(method + ' ' + p); return Promise.resolve(api(method, p, body)); };
  win.flApi = { authed: () => !!token(), token, authExpired: () => false, callX,
    call(method, p) { return callX(method, p).then((r) => (r && r.ok ? r.data : null)); } };
  win.flMe = { read: () => callX('GET', '/api/me'), forget() {} };
  win.flTeam = { me: () => callX('GET', '/api/team/me') };
  win.flQuinn = { employees: () => callX('GET', '/api/ai/employees'), hire: () => Promise.resolve({ ok: false, status: 0 }) };
  win.flWorkOrders = { listX: () => callX('GET', '/api/work-orders') };
  win.flPunchTasks = { list: () => callX('GET', '/api/punch-tasks'), group: (ts) => ({ open: ts, done: [] }) };
  win.flCalendar = { events: () => callX('GET', '/api/calendar/events') };
  win.flConnections = { status: () => callX('GET', '/api/connections/status') };
  win.FLState = fakeFLState(win, opts.server || {});
  if (opts.flSignup) win.flSignup = opts.flSignup;
  if (opts.flAiMemory) win.flAiMemory = opts.flAiMemory;
  const ctx = vm.createContext(win);
  for (const s of SCRIPTS) vm.runInContext(read(s), ctx, { filename: s });
  await wait();
  return { doc, win, calls, home: doc.getElementById('home') };
}

const ME = 'owner.rivergate@example.test';
const OWNER = () => ({ session: { name: 'owner', contact: ME, supabase: true, tenant: 'demo' },
  token: { sub: 'u-owner', email: ME }, storage: { fl_explored: 'true' } });
function table(t) {
  return (m, p) => {
    if (p.indexOf('/api/brief') === 0) return { ok: false, status: 404, data: null };
    if (Object.prototype.hasOwnProperty.call(t, p)) { const v = t[p]; return typeof v === 'function' ? v(m, p) : v; }
    if (p === '/api/me') return { ok: true, status: 200, data: { role: 'owner' } };
    if (p === '/api/entities') return { ok: true, status: 200, data: [{ code: 'RIVERGATE_HOLD', name: 'Rivergate Holdings LLC (SAMPLE)' }] };
    return { ok: true, status: 200, data: [] };
  };
}
function click(el) { el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })); }
function key(doc, k, extra) {
  const t = doc.activeElement || doc.body;
  const ev = new Event('keydown', Object.assign({ bubbles: true, cancelable: true, key: k }, extra || {}));
  t.dispatchEvent(ev);
  return ev;
}
const inert = (el) => !!el && el.hasAttribute('inert');

/* The accessible name, as a screen reader would compute it closely enough for these checks: aria-label, else the text
   of aria-labelledby, else the text with aria-hidden subtrees left out (an img/svg's aria-label counts). */
function visibleText(el) {
  let s = '';
  for (const c of el.childNodes) {
    if (c.nodeType === 3) s += c.data;
    else if (c.nodeType === 1) {
      if (c.getAttribute('aria-hidden') === 'true') continue;
      if (c.getAttribute('aria-label') && (c.localName === 'svg' || c.getAttribute('role') === 'img')) { s += ' ' + c.getAttribute('aria-label') + ' '; continue; }
      s += visibleText(c);
    }
  }
  return s;
}
function accessibleName(el) {
  const doc = el.ownerDocument;
  const al = el.getAttribute('aria-label');
  if (al && al.trim()) return al.trim();
  const lb = el.getAttribute('aria-labelledby');
  if (lb) { const t = lb.split(/\s+/).map((id) => { const n = doc.getElementById(id); return n ? visibleText(n) : ''; }).join(' ').trim(); if (t) return t.replace(/\s+/g, ' '); }
  return visibleText(el).replace(/\s+/g, ' ').trim();
}
function shown(el) {
  for (let n = el; n && n.nodeType === 1; n = n.parentNode) {
    if (n.hasAttribute('hidden') || n.style.display === 'none') return false;
  }
  return true;
}
function hasLabel(doc, el) {
  if ((el.getAttribute('aria-label') || '').trim()) return true;
  if (el.getAttribute('aria-labelledby')) return true;
  if (el.id && doc.querySelectorAll('label[for="' + el.id + '"]').length) return true;
  return !!el.closest('label');
}
function namesCheck(doc, root, where) {
  let n = 0;
  root.querySelectorAll('button, a').forEach((el) => {
    if (!shown(el)) return;
    n++;
    ok(accessibleName(el).length > 0, where + ': ' + el.localName + (el.id ? '#' + el.id : '') + ' "' + el.outerHTML.slice(0, 90) + '" has a name');
  });
  root.querySelectorAll('input, select, textarea').forEach((el) => {
    if (el.localName === 'input' && String(el.type).toLowerCase() === 'hidden') return;
    n++;
    ok(hasLabel(doc, el), where + ': ' + el.localName + (el.id ? '#' + el.id : '') + ' has a label');
  });
  return n;
}
// Every write to an element's textContent, recorded (the prototype setter still runs).
function watchText(el) {
  let p = Object.getPrototypeOf(el);
  while (p && !Object.getOwnPropertyDescriptor(p, 'textContent')) p = Object.getPrototypeOf(p);
  const d = Object.getOwnPropertyDescriptor(p, 'textContent');
  const writes = [];
  Object.defineProperty(el, 'textContent', { configurable: true, get() { return d.get.call(this); }, set(v) { writes.push(String(v)); d.set.call(this, v); } });
  return writes;
}
function drillLayer(b) {
  return REGISTRY.layers.find((l) => l.drilldown && l.status_rules !== 'soon' && l.kind !== 'add' && b.home.querySelector('button[data-tile="' + l.id + '"]'));
}

(async () => {
  /* ── 1 ── */
  section('1. shared/fl-dialog.js');
  {
    const doc = createDocument('<div id="bg"><button id="opener">Open</button></div><div id="pre" inert><button id="pb">x</button></div>' +
      '<div id="d1"><h2 id="t1">One</h2><button id="a1">A</button><input id="a2" aria-label="Field"><button id="a3" disabled>off</button>' +
      '<a id="a4">no link</a><div style="display:none"><button id="a6">gone</button></div><a id="a5" href="#x">link</a></div>' +
      '<div id="d2"><h2 id="t2">Two</h2><button id="b1">B</button><button id="b2">C</button></div><script>var x = 1;</script>');
    const win = { document: doc, console };
    win.window = win;
    vm.runInContext(read('shared/fl-dialog.js'), vm.createContext(win), { filename: 'fl-dialog.js' });
    const D = win.FLDialog, $ = (id) => doc.getElementById(id);
    ok(D && typeof D.open === 'function' && typeof D.close === 'function' && typeof D.isOpen === 'function' && typeof D.top === 'function', 'FLDialog has open, close, isOpen, top');
    $('opener').focus();
    let closed1 = 0;
    D.open($('d1'), { labelledBy: 't1', onClose: () => { closed1++; D.close($('d1')); } });
    eq([$('d1').getAttribute('role'), $('d1').getAttribute('aria-modal'), $('d1').getAttribute('aria-labelledby')], ['dialog', 'true', 't1'], 'role, aria-modal, aria-labelledby');
    eq(doc.activeElement.id, 'a1', 'focus moves to the first control');
    ok(inert($('bg')) && inert($('d2')) && inert($('pre')) && !inert($('d1')), 'every other body child is inert, the dialog is not');
    ok(!inert(doc.querySelector('script')), 'a SCRIPT is left alone');
    ok(D.isOpen($('d1')) && D.top() === $('d1'), 'isOpen and top');
    eq(D._focusables($('d1')).map((e) => e.id), ['a1', 'a2', 'a5'], 'the Tab list skips disabled, link-less and hidden controls');
    $('a5').focus();
    key(doc, 'Tab');
    eq(doc.activeElement.id, 'a1', 'Tab on the last control wraps to the first');
    key(doc, 'Tab', { shiftKey: true });
    eq(doc.activeElement.id, 'a5', 'Shift+Tab on the first control wraps to the last');
    $('a2').focus(); key(doc, 'Tab');
    eq(doc.activeElement.id, 'a2', 'Tab in the middle is left to the browser');
    D.open($('d1'), { labelledBy: 't1', initialFocus: '#a5' });
    eq(doc.activeElement.id, 'a5', 're-opening an open dialog refocuses (selector initialFocus)');
    // stacked: d2 over d1
    let closed2 = 0;
    D.open($('d2'), { labelledBy: 't2', initialFocus: $('b2'), onClose: () => { closed2++; } });
    eq(doc.activeElement.id, 'b2', 'initialFocus as an element');
    ok(inert($('d1')) && !inert($('d2')) && inert($('bg')), 'the dialog below is inert under the top one');
    const ev = key(doc, 'Escape');
    ok(ev.defaultPrevented && ev.flDialogHandled === true, 'Escape is marked handled');
    eq([closed2, closed1], [1, 0], 'Escape closes only the top dialog (its onClose ran once)');
    ok(!D.isOpen($('d2')) && D.top() === $('d1'), 'd1 is on top again');
    ok(!inert($('d1')) && inert($('bg')) && inert($('d2')), 'd1 is modal again: reachable, the rest still inert');
    eq(doc.activeElement.id, 'a5', 'focus is back where it was in d1');
    key(doc, 'Escape');
    eq(closed1, 1, 'a second Escape closes d1 through its onClose');
    ok(D.top() === null && !inert($('bg')) && !inert($('d2')) && !inert($('d1')), 'all inert set by the dialogs is lifted');
    ok(inert($('pre')), 'a node that was inert before stays inert');
    eq(doc.activeElement.id, 'opener', 'focus goes back to the opener');
    // closing a lower dialog keeps the top one modal
    D.open($('d1'), { labelledBy: 't1' }); D.open($('d2'), { labelledBy: 't2' });
    D.close($('d1'));
    ok(D.top() === $('d2') && inert($('bg')) && inert($('d1')) && !inert($('d2')), 'closing the dialog underneath keeps the top one modal');
    D.close($('d2'));
    ok(!inert($('bg')) && !inert($('d1')) && inert($('pre')), 'and closing the last lifts exactly what was set');
    // the sign-in form owns Escape
    D.open($('d1'), { labelledBy: 't1' });
    const gate = doc.createElement('div'); gate.id = 'login-gate'; doc.body.appendChild(gate);
    key(doc, 'Escape');
    ok(D.isOpen($('d1')), 'while #login-gate is up, Escape does nothing here');
    gate.remove(); D.close($('d1'));
    D.close($('d1'));
    ok(D.top() === null, 'closing a closed dialog is harmless');
    // a dialog with nothing focusable takes focus itself
    const empty = doc.createElement('div'); empty.id = 'd3'; empty.innerHTML = '<p>Nothing to press</p>'; doc.body.appendChild(empty);
    D.open(empty, {});
    ok(doc.activeElement === empty && empty.getAttribute('tabindex') === '-1', 'a dialog with no control takes focus itself');
    D.close(empty);
  }
  {
    // review C-1 / C-2 / C-3 / S-1: kept body children, a dialog opened from a lower one, the sign-in form
    const doc = createDocument('<div class="wrap"><button id="tars">TARS</button></div><div id="st" data-fl-dialog-keep role="status"></div>' +
      '<div id="ov"><h2 id="ot">Tile</h2><button id="back">Back</button><button id="o2">More</button></div>' +
      '<div id="gov"><h2 id="gt">TARS</h2><input id="gin" aria-label="Message"><button id="gopen">Open Entities</button></div>' +
      '<button id="fl-report-btn" type="button">Report an issue</button>' +
      '<div id="fl-report-modal"><textarea id="rb" aria-label="What happened"></textarea><button id="rc" type="button">Cancel</button></div>');
    const win = { document: doc, console };
    win.window = win;
    vm.runInContext(read('shared/fl-dialog.js'), vm.createContext(win), { filename: 'fl-dialog.js' });
    const D = win.FLDialog, $ = (id) => doc.getElementById(id);
    // C-1: Report an issue stays usable while a tile is open
    $('tars').focus();
    D.open($('ov'), { labelledBy: 'ot', initialFocus: '#back' });
    ok(!inert($('fl-report-btn')) && !inert($('fl-report-modal')), 'C-1: the Report an issue button and card are never made inert');
    ok(inert(doc.querySelector('.wrap')) && inert($('gov')), 'C-1: the rest of the page still is');
    eq(D._focusables($('fl-report-btn')).map((e) => e.id), ['fl-report-btn'], 'a kept control counts itself as focusable');
    $('o2').focus();
    ok(!key(doc, 'Tab').defaultPrevented, 'C-1: Tab from the last tile control is not wrapped: the browser moves on to Report an issue');
    $('fl-report-btn').focus();
    const tk = key(doc, 'Tab');
    ok(tk.defaultPrevented && doc.activeElement.id === 'back', 'C-1: Tab from Report an issue (the card closed, so not its controls) wraps into the tile');
    key(doc, 'Tab', { shiftKey: true });
    eq(doc.activeElement.id, 'fl-report-btn', 'C-1: Shift+Tab from the first tile control reaches Report an issue, not the page beneath');
    $('fl-report-modal').classList.add('open'); $('rb').focus();
    key(doc, 'Tab');
    eq(doc.activeElement.id, 'rb', 'C-1: while the report card is open, Tab is not pulled back into the tile');
    const re = key(doc, 'Escape');
    ok(D.isOpen($('ov')) && re.flDialogHandled === true, 'C-1: Escape in the report card leaves the tile open (and the page listener stands down)');
    $('fl-report-modal').classList.remove('open');
    D.close($('ov'));
    eq(doc.activeElement.id, 'tars', 'focus goes back to the opener');
    // C-3: the status line is a kept body child, never inert while a dialog is open
    D.open($('gov'), { labelledBy: 'gt', initialFocus: '#gin' });
    let anc = false; for (let p = $('st'); p && p.nodeType === 1; p = p.parentNode) if (p.hasAttribute('inert')) anc = true;
    ok(!anc, 'C-3: a data-fl-dialog-keep status line has no inert ancestor while a dialog is open');
    // C-2: a tile opened from inside TARS gives focus back to the TARS button once both are gone
    $('gopen').focus();
    D.open($('ov'), { labelledBy: 'ot', initialFocus: '#back' });
    $('gov').setAttribute('hidden', '');   // the page hides the chat (display:none in the browser)
    D.close($('gov'));
    ok(D.top() === $('ov') && !inert($('ov')) && inert(doc.querySelector('.wrap')), 'C-2: closing TARS underneath keeps the tile modal');
    D.close($('ov'));
    eq(doc.activeElement.id, 'tars', 'C-2: closing the tile then gives focus to the TARS button, not to the page body');
    $('gov').removeAttribute('hidden');
    // a return target that cannot take focus is skipped for the next dialog down
    $('tars').focus();
    D.open($('gov'), { labelledBy: 'gt', initialFocus: '#gin' });
    $('gin').focus();
    D.open($('ov'), { labelledBy: 'ot', initialFocus: '#back' });
    $('gin').setAttribute('hidden', '');
    D.close($('ov'));
    ok(doc.activeElement && $('gov').contains(doc.activeElement), 'a hidden return target falls back into the dialog below: ' + (doc.activeElement && doc.activeElement.id));
    $('gin').removeAttribute('hidden');
    D.close($('gov'));
    eq(doc.activeElement.id, 'tars', 'and the last close goes back to the opener');
    // S-1: a dialog opened while the sign-in form is up waits for it
    const gate = doc.createElement('div'); gate.id = 'login-gate'; gate.innerHTML = '<input id="gate-email" aria-label="Email">';
    doc.querySelector('.wrap').setAttribute('inert', ''); $('gov').setAttribute('inert', ''); $('ov').setAttribute('inert', '');
    doc.body.appendChild(gate); $('gate-email').focus();
    D.open($('gov'), { labelledBy: 'gt', initialFocus: '#gin' });
    ok(!inert(gate), 'S-1: the sign-in form is never made inert by a dialog');
    eq(doc.activeElement.id, 'gate-email', 'S-1: focus stays in the sign-in form');
    ok(inert($('gov')), 'S-1: the dialog under the form stays out of reach until the form goes');
    // the form goes the way app.js closes it: it lifts its own inert, then resume()
    gate.remove(); [doc.querySelector('.wrap'), $('gov'), $('ov')].forEach((n) => n.removeAttribute('inert'));
    D.resume();
    ok(!inert($('gov')) && inert(doc.querySelector('.wrap')) && inert($('ov')) && !inert($('fl-report-btn')), 'S-1: after the form goes, the dialog becomes modal');
    eq(doc.activeElement.id, 'gin', 'S-1: and focus moves into it');
    D.close($('gov'));
    ok(!inert(doc.querySelector('.wrap')) && !inert($('ov')), 'S-1: closing it lifts exactly what it set');
  }

  /* ── 2 ── */
  section('2. the drill-in overlay');
  {
    const b = await makeBoard(Object.assign(OWNER(), { api: table({}) }));
    const l = drillLayer(b);
    ok(!!l, 'a tile with a drill-in is on the home: ' + (l && l.id));
    const tile = b.home.querySelector('button[data-tile="' + l.id + '"]');
    tile.focus();
    click(tile);
    const ov = b.doc.getElementById('ov');
    eq([ov.getAttribute('role'), ov.getAttribute('aria-modal'), ov.getAttribute('aria-labelledby')], ['dialog', 'true', 'drill-title'], '#ov is a labelled modal dialog');
    eq(accessibleName(ov), l.title, 'its name is the layer title');
    eq(b.doc.activeElement.id, 'drill-back', 'focus is on Back');
    ok(inert(b.doc.querySelector('.wrap')) && inert(b.doc.getElementById('gov')), 'the board behind it is inert');
    ok(b.win.FLDialog.top() === ov, 'it is the top dialog');
    click(b.doc.getElementById('drill-back'));
    ok(b.doc.activeElement === tile, 'Back gives focus to the tile button');
    ok(!inert(b.doc.querySelector('.wrap')) && !inert(b.doc.getElementById('gov')), 'the board is reachable again');
    eq(b.win.TCC.STATE.openLayer, null, 'no layer is open');
    ok(b.win.FLDialog.top() === null, 'no dialog is open');
    // Escape closes the overlay (and only it)
    tile.focus(); click(tile);
    key(b.doc, 'Escape');
    ok(!ov.classList.contains('on') && b.doc.activeElement === tile && !inert(b.doc.querySelector('.wrap')), 'Escape closes the tile and gives focus back');
    // the backdrop click goes through hideOverlay
    tile.focus(); click(tile);
    click(ov);
    ok(!ov.classList.contains('on') && b.win.FLDialog.top() === null && !inert(b.doc.querySelector('.wrap')), 'a backdrop click lets the dialog go too');
    // every title spot carries the id
    const src = read('app.js');
    eq(src.split('id="drill-title"').length - 1, 3, 'pbar, openDrillURL and openAddLayer give the title id="drill-title" (openSoon uses pbar)');
  }

  /* ── 3 ── */
  section('3. the setup modal');
  {
    const b = await makeBoard(Object.assign(OWNER(), { api: table({}) }));
    const btn = b.home.querySelector('.area-emp-btn[data-setup-area]');
    ok(!!btn, 'a "Set up / employee" button is on the home');
    btn.focus(); click(btn);
    const m = b.doc.getElementById('setup-modal');
    ok(m && m.classList.contains('on'), 'the setup modal opens');
    eq([m.getAttribute('role'), m.getAttribute('aria-modal'), m.getAttribute('aria-labelledby')], ['dialog', 'true', 'setup-modal-title'], 'it is a labelled modal dialog');
    ok(/^Set up \S/.test(accessibleName(m)), 'its name is "Set up …": ' + accessibleName(m));
    ok(b.doc.activeElement && b.doc.activeElement.classList.contains('setup-x'), 'focus starts on the close button');
    ok(inert(b.doc.querySelector('.wrap')), 'the board is inert behind it');
    const hire = b.doc.querySelector('#setup-modal-card [data-act="hire"]');
    ok(!!hire, 'a Hire button is offered');
    hire.focus(); click(hire);
    await wait();
    const hire2 = b.doc.querySelector('#setup-modal-card [data-act="hire"]');
    ok(hire2 && hire2 !== hire && b.doc.activeElement === hire2, 'after the repaint focus is on the Hire button again (not lost to the page)');
    ok(b.win.FLDialog.top() === m && inert(b.doc.querySelector('.wrap')), 'still one modal dialog after the repaint');
    key(b.doc, 'Escape');
    ok(!m.classList.contains('on') && b.doc.activeElement === btn, 'Esc closes it and focus goes back to the button');
    ok(!inert(b.doc.querySelector('.wrap')), 'the board is reachable again');
    // stacked over an open tile: Esc closes only the setup modal
    const l = drillLayer(b);
    click(b.home.querySelector('button[data-tile="' + l.id + '"]'));
    const ov = b.doc.getElementById('ov');
    b.win.FLSetup.openAreaSetup(btn.getAttribute('data-setup-area'));
    ok(m.classList.contains('on') && ov.classList.contains('on') && b.win.FLDialog.top() === m, 'the setup modal sits above the open tile');
    ok(inert(ov), 'the tile is inert under it');
    key(b.doc, 'Escape');
    ok(!m.classList.contains('on') && ov.classList.contains('on'), 'Esc closes the setup modal and leaves the tile open');
    ok(!inert(ov) && b.win.FLDialog.top() === ov && inert(b.doc.querySelector('.wrap')), 'the tile is the modal dialog again');
    key(b.doc, 'Escape');
    ok(!ov.classList.contains('on'), 'a second Esc closes the tile');
    // the Employees manager and the info panel carry the title id too
    const src = read('app.js');
    eq(src.split('id="setup-modal-title"').length - 1, 3, 'area setup, the Employees manager and the info panel title themselves');
    ok(src.indexOf('openSetupDialog(sm)') > 0, 'the sign-in form brings the setup modal back as a dialog');
  }

  /* ── 4 ── */
  section('4. TARS chat and the chat dock');
  {
    const b = await makeBoard(Object.assign(OWNER(), { api: table({}) }));
    const tb = b.doc.getElementById('tars-btn');
    tb.focus(); click(tb);
    const gov = b.doc.getElementById('gov');
    eq([gov.getAttribute('role'), gov.getAttribute('aria-labelledby')], ['dialog', 'gov-title'], '#gov is a dialog labelled by gov-title');
    ok(/TARS/.test(accessibleName(gov)) && !/^T /.test(accessibleName(gov)), 'its name says TARS (the avatar letter is hidden): ' + accessibleName(gov));
    eq(b.doc.activeElement.id, 'ginput', 'focus starts on the message box');
    ok(/^Message to /.test(b.doc.getElementById('ginput').getAttribute('aria-label') || ''), 'the message box has a label');
    eq([b.doc.getElementById('gmsgs').getAttribute('role'), b.doc.getElementById('gmsgs').getAttribute('aria-live')], ['log', 'polite'], 'the messages are a polite log');
    ok(inert(b.doc.querySelector('.wrap')), 'the board is inert behind TARS');
    namesCheck(b.doc, gov, 'TARS');
    b.doc.getElementById('ginput').value = 'What needs me today?';
    click(b.doc.getElementById('gsend'));
    await wait();
    eq(b.doc.getElementById('gmsgs').querySelectorAll('[aria-busy]').length, 0, 'no bubble is left busy once the reply lands');
    click(b.doc.getElementById('gclose'));
    ok(!gov.classList.contains('on') && b.doc.activeElement === tb, 'Close gives focus back to the TARS button');
    ok(!inert(b.doc.querySelector('.wrap')), 'the board is reachable again');
    // the per-layer chip
    const l = drillLayer(b);
    click(b.home.querySelector('button[data-tile="' + l.id + '"]'));
    const chip = Array.from(b.doc.querySelectorAll('#panel .empchip')).find((c) => !c.classList.contains('explain-chip'));
    ok(!!chip, 'the tile has an "Ask" chip');
    const dock = chip && b.doc.getElementById(chip.getAttribute('aria-controls'));
    ok(!!dock && dock.classList.contains('empchat'), 'aria-controls names the chat dock');
    eq(chip.getAttribute('aria-expanded'), 'false', 'closed: aria-expanded=false');
    click(chip);
    ok(chip.getAttribute('aria-expanded') === 'true' && dock.style.display === 'block', 'opened: aria-expanded=true');
    click(chip);
    ok(chip.getAttribute('aria-expanded') === 'false' && dock.style.display === 'none', 'closed again: false');
    const din = dock.querySelector('.einput input');
    ok(/^Message to \S/.test(din.getAttribute('aria-label') || ''), 'the dock input has a label');
    eq(dock.querySelector('.emsgs').getAttribute('role'), 'log', 'the dock messages are a log');
    ok(chip.querySelector('.empav').getAttribute('aria-hidden') === 'true', 'the avatar beside the name is hidden from screen readers');
    const asrc = read('agents.js');
    ok(asrc.indexOf('aria-busy="true"') > 0 && asrc.indexOf("removeAttribute('aria-busy')") > 0, 'the pending bubble is busy until the reply lands');
    ok(/prefers-reduced-motion: reduce/.test(asrc) && /reducedMotion\(\) \? 'auto' : 'smooth'/.test(asrc), 'the dock scroll honours reduced motion');
    // TARS over an open tile: Esc closes TARS only
    const ov = b.doc.getElementById('ov');
    b.win.Agents.openGlobal();
    ok(gov.classList.contains('on') && ov.classList.contains('on') && inert(ov), 'TARS opens over the tile');
    key(b.doc, 'Escape');
    ok(!gov.classList.contains('on') && ov.classList.contains('on'), 'Esc closes TARS and leaves the tile');
  }

  /* ── 5 ── */
  section('5. disclosure state');
  {
    const b = await makeBoard(Object.assign(OWNER(), { api: table({}) }));
    const toggles = Array.from(b.home.querySelectorAll('.grp-toggle'));
    ok(toggles.length > 2, 'the home has lasso toggles: ' + toggles.length);
    const match = () => toggles.every((t) => {
      const sec = t.closest('.grp');
      return t.getAttribute('aria-expanded') === String(!sec.classList.contains('collapsed')) &&
        !!b.doc.getElementById(t.getAttribute('aria-controls')) && b.doc.getElementById(t.getAttribute('aria-controls')).classList.contains('grp-body');
    });
    ok(match(), 'every toggle\'s aria-expanded matches its section, and aria-controls names its body');
    click(toggles[1]);
    ok(toggles[1].closest('.grp').classList.contains('collapsed') && toggles[1].getAttribute('aria-expanded') === 'false', 'a click collapses: false');
    ok(match(), 'still matching after a click');
    click(toggles[1]);
    ok(toggles[1].getAttribute('aria-expanded') === 'true', 'and opens again: true');
    ok(toggles[0].querySelector('.grp-chev').getAttribute('aria-hidden') === 'true', 'the chevron is hidden from screen readers');
    // a brief item
    b.win.TCC.STATE.briefRouter = { live: true, feeds: { watchlist: 'ok' }, attn: [], brief: [{ t: 'Rivergate roof quote due', d: 'Made-up item.' }] };
    b.win.renderHome();
    const bh = b.home.querySelector('.brief-item .bi-head');
    ok(!!bh, 'a brief item is drawn');
    eq(bh.getAttribute('aria-expanded'), 'false', 'a brief item starts closed');
    click(bh);
    ok(bh.closest('.brief-item').classList.contains('open') && bh.getAttribute('aria-expanded') === 'true', 'open: true');
    click(bh);
    eq(bh.getAttribute('aria-expanded'), 'false', 'closed: false');
    // the sign-in toggles
    const g = await makeBoard({});
    const gate = g.doc.getElementById('login-gate');
    for (const [tid, cid] of [['gate-adv-toggle', 'gate-adv'], ['gate-create-toggle', 'gate-create']]) {
      const t = gate.querySelector('#' + tid);
      eq([t.getAttribute('aria-expanded'), t.getAttribute('aria-controls')], ['false', cid], tid + ' starts closed and names ' + cid);
      click(t);
      ok(t.getAttribute('aria-expanded') === 'true' && g.doc.getElementById(cid).style.display === 'block', tid + ' open: true');
      click(t);
      ok(t.getAttribute('aria-expanded') === 'false' && g.doc.getElementById(cid).style.display === 'none', tid + ' closed: false');
      ok(t.querySelector('[aria-hidden="true"]') && accessibleName(t).indexOf('▾') < 0, tid + ': the ▾ is hidden from screen readers');
    }
  }

  /* ── 6 ── */
  section('6. every control has a name');
  {
    const b = await makeBoard(Object.assign(OWNER(), { api: table({}) }));
    ok(namesCheck(b.doc, b.doc.body, 'home') > 20, 'the home has controls to check');
    ok(b.home.querySelector('.grp-ico') === null || b.home.querySelector('.grp-ico').getAttribute('aria-hidden') === 'true', 'the lasso icon is hidden');
    const l = drillLayer(b);
    click(b.home.querySelector('button[data-tile="' + l.id + '"]'));
    namesCheck(b.doc, b.doc.getElementById('ov'), 'open tile');
    ok(b.doc.querySelector('#drill-title [aria-hidden="true"]') !== null || !l.icon, 'the tile icon in the title is hidden');
    b.win.hideOverlay('ov');
    click(b.home.querySelector('.area-emp-btn[data-setup-area]'));
    namesCheck(b.doc, b.doc.getElementById('setup-modal'), 'setup modal');
    ok(b.doc.querySelector('#setup-modal-card .setup-tile-chip [aria-hidden="true"]') !== null, 'setup tile chips hide their icons');
    b.win.closeSetupModal();
    b.win.FLSetup.openEmployeesManager();
    namesCheck(b.doc, b.doc.getElementById('setup-modal'), 'Employees manager');
    b.win.closeSetupModal();
    b.win.Agents.openGlobal();
    namesCheck(b.doc, b.doc.getElementById('gov'), 'TARS panel');
    const g = await makeBoard({});
    const gate = g.doc.getElementById('login-gate');
    click(gate.querySelector('#gate-adv-toggle')); click(gate.querySelector('#gate-create-toggle'));
    g.doc.getElementById('gate-scope-wrap').style.display = 'block';
    namesCheck(g.doc, gate, 'sign-in form');
    for (const id of ['gate-email', 'gate-pass', 'gate-code', 'gate-company', 'gate-role', 'gate-scope']) {
      ok(g.doc.querySelectorAll('label[for="' + id + '"]').length === 1, 'label[for=' + id + ']');
    }
    const asrc = read('agents.js');
    ok(['su-biz', 'su-owner', 'su-ents'].every((id) => asrc.indexOf('for="' + id + '"') > 0), 'the setup walkthrough labels point at su-biz, su-owner and su-ents');
  }

  /* ── 7 ── */
  section('7. live regions');
  {
    const idx = read('index.html');
    const doc = createDocument(bodyOf(idx));
    const home = doc.getElementById('home');
    ok(home && home.getAttribute('aria-live') === null && home.getAttribute('tabindex') === '-1', '#home is not a live region and takes focus from the skip link');
    const st = doc.getElementById('board-status');
    ok(st && st.getAttribute('role') === 'status' && st.getAttribute('aria-live') === 'polite' && st.classList.contains('sr-only'), '#board-status is a visually hidden polite status line');
    ok(st.parentNode === doc.body && st.hasAttribute('data-fl-dialog-keep'), 'it is a body child dialogs never make inert (review C-3)');

    let dashOk = true;
    const dash = () => (dashOk ? { ok: true, status: 200, data: { generated_at: '2026-12-12T15:00:00Z', capital_rules: {} } } : { ok: false, status: 503, data: null });
    const b = await makeBoard(Object.assign(OWNER(), { api: table({ '/api/dashboard/scoped': () => dash() }) }));
    const bs = b.doc.getElementById('board-status');
    const writes = watchText(bs);
    await wait();
    eq(bs.textContent, '', 'nothing is said at start');
    b.win.renderHome();
    await wait();
    eq(writes.filter(Boolean), [], 'a plain redraw says nothing');
    click(b.doc.getElementById('refresh-btn'));
    await wait();
    const said = writes.filter(Boolean);
    eq(said.length, 1, 'a REFRESH the person pressed is said exactly once: ' + JSON.stringify(said));
    ok(/^Board updated \S/.test(said[0] || ''), 'in plain words: ' + said[0]);
    await wait();
    eq(writes.filter(Boolean).length, 1, 'and not again');
    dashOk = false;
    click(b.doc.getElementById('refresh-btn'));
    await wait();
    const last = writes.filter(Boolean).pop();
    eq(last, b.doc.getElementById('live-label').textContent, 'a failed refresh is said in the ribbon\'s own words');
    ok(/API unreachable/.test(last || ''), 'which say the API is unreachable: ' + last);
    // the access changes
    let role = 'owner';
    const c = await makeBoard(Object.assign(OWNER(), { api: table({ '/api/me': () => ({ ok: true, status: 200, data: { role, entity_codes: role === 'owner' ? [] : ['RIVERGATE_HOLD'] } }) }) }));
    const cw = watchText(c.doc.getElementById('board-status'));
    await wait();
    role = 'user';
    c.win.recheckAccess();
    await wait(); await wait();
    ok(cw.filter(Boolean).indexOf('What you can see has changed.') >= 0, 'an access change is said: ' + JSON.stringify(cw.filter(Boolean)));
    // review C-3: an access change while a dialog is open lands in a line that is not inert
    c.win.showOverlay('gov');
    ok(c.win.FLDialog.top() === c.doc.getElementById('gov'), 'TARS is open as a dialog');
    role = 'owner';
    const cw3 = watchText(c.doc.getElementById('board-status'));
    c.win.recheckAccess();
    await wait(); await wait();
    let inertAnc = false; for (let p = c.doc.getElementById('board-status'); p && p.nodeType === 1; p = p.parentNode) if (p.hasAttribute('inert')) inertAnc = true;
    ok(cw3.filter(Boolean).indexOf('What you can see has changed.') >= 0 && !inertAnc, 'C-3: said while TARS is open, on a line with no inert ancestor');
    c.win.hideOverlay('gov');
    // the clear-then-set makes a repeat heard
    const w2 = watchText(c.doc.getElementById('board-status'));
    c.win.announce('Same words'); await wait(); c.win.announce('Same words'); await wait();
    eq(w2, ['', 'Same words', '', 'Same words'], 'announce clears, then sets on the next tick, so a repeat is read again');
  }

  /* ── 8 ── */
  section('8. index.html');
  {
    const idx = read('index.html');
    const afterBody = idx.slice(idx.indexOf('<body>') + 6).trimStart();
    ok(afterBody.indexOf('<a class="skip-link" href="#home">Skip to the board</a>') === 0, 'the skip link is the first child of <body>');
    const blocks = scriptBlocks(idx);
    ok(!blocks.some((b) => b.src === null && b.body.indexOf('FL_SUPABASE=') >= 0), 'no inline FL_SUPABASE= literal');
    const isEnv = (s) => typeof s === 'string' && s.split(/[?#]/)[0].replace(/^\.?\//, '') === 'config/env.js';
    const envAt = blocks.findIndex((b) => isEnv(b.src));
    const firstDefer = blocks.findIndex((b) => b.attrs.some((a) => a.name === 'defer'));
    ok(envAt >= 0 && firstDefer > envAt, 'config/env.js loads before the first deferred script');
    ok(envAt >= 0 && !blocks[envAt].attrs.some((a) => a.name === 'defer' || a.name === 'async' || a.name === 'type'), 'as a classic script (not defer, not async, not a module)');
    eq(blocks.filter((b) => isEnv(b.src)).length, 1, 'once');
    const at = (n) => blocks.findIndex((b) => b.src && b.src.split('?')[0] === n);
    ok(at('shared/fl-dialog.js') > 0 && at('shared/fl-dialog.js') < at('agents.js') && at('shared/fl-dialog.js') < at('app.js'), 'fl-dialog.js loads before agents.js and app.js');
    ok(blocks[at('shared/fl-dialog.js')].attrs.some((a) => a.name === 'defer'), 'fl-dialog.js is deferred like its neighbours');
    ok(blocks[0].src === null && blocks[1].src === null, 'the two boot guard scripts are still the first two scripts');
    const stamps = new Set(blocks.filter((b) => b.src && b.src.indexOf('?v=') > 0).map((b) => b.src.split('?v=')[1]));
    eq(stamps.size, 1, 'one ?v= stamp on the page: ' + Array.from(stamps).join(', '));
    ok(read('sw.js').indexOf("'./shared/fl-dialog.js'") > 0, 'sw.js precaches shared/fl-dialog.js');
    const onb = read('onboarding/index.html');
    const ob = scriptBlocks(onb);
    const oEnv = ob.findIndex((b) => b.src === '../config/env.js');
    const oInline = ob.findIndex((b) => b.src === null && b.body.indexOf('window.FL_SUPABASE') >= 0);
    ok(oEnv >= 0 && oInline > oEnv, 'onboarding/ loads config/env.js before its inline fallbacks');
  }

  /* ── 10 ── */
  section('10. the tile-settings card and the scope chooser');
  {
    const CFG = { default_owner: 'Your company (self-managed)', tiles: { 'deal-analyzer': { params: [{ key: 'min_door', label: 'Per-door floor', type: 'money', default: 300 }] } } };
    const doc = createDocument('<div id="page"><button id="opener" type="button">Settings</button><div id="host"></div></div><div id="other"><button id="o1">x</button></div>');
    const win = { document: doc, console, Promise, localStorage: new FakeStorage(),
      fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(CFG) }),
      getComputedStyle: () => ({ getPropertyValue: () => '', backgroundColor: 'rgb(10, 10, 10)' }) };
    win.window = win;
    vm.runInContext(read('shared/fl-tile-settings.js'), vm.createContext(win), { filename: 'fl-tile-settings.js' });
    const ctrl = win.FLSettings.mount({ tileId: 'deal-analyzer', host: '#host', greet: false, employee: { name: 'Scout', avatar: 'S', intro: 'Hi' } });
    await settle();
    doc.getElementById('opener').focus();
    ctrl.openSetup('manual');
    const m = doc.querySelector('.fls-modal');
    eq([m.getAttribute('role'), m.getAttribute('aria-modal'), m.getAttribute('aria-labelledby')], ['dialog', 'true', 'fls-title'], 'the settings card is a labelled modal dialog');
    ok(/Manual settings/.test(accessibleName(m)) && accessibleName(m).indexOf('⚙') < 0, 'named by its heading: ' + accessibleName(m));
    ok(m.contains(doc.activeElement), 'focus is inside the card');
    ok(inert(doc.getElementById('page')) && inert(doc.getElementById('other')) && !inert(m), 'the page behind is inert');
    namesCheck(doc, m, 'settings card');
    ok(doc.querySelectorAll('label[for="fls-owner"]').length === 1 && doc.querySelectorAll('label[for="fls_set_min_door"]').length === 1, 'the owner picker and each number have label for=');
    const list = Array.from(m.querySelectorAll('button, select, input'));
    list[list.length - 1].focus(); key(doc, 'Tab');
    ok(doc.activeElement === list[0], 'Tab on the last control wraps to the first');
    key(doc, 'Tab', { shiftKey: true });
    ok(doc.activeElement === list[list.length - 1], 'Shift+Tab wraps back');
    m.querySelector('[data-fls="mode-guided"]').focus();
    click(m.querySelector('[data-fls="mode-guided"]'));
    ok(doc.activeElement && doc.activeElement.getAttribute('data-fls') === 'mode-guided', 'after a repaint focus is on the control just used');
    key(doc, 'Escape');
    ok(!m.classList.contains('on'), 'Esc closes the card');
    ok(doc.activeElement.id === 'opener' && !inert(doc.getElementById('page')) && !inert(doc.getElementById('other')), 'focus goes back to the opener and the page is reachable');
    // Save redraws the bar: focus lands on the bar's button, not on nothing
    const setBtn = doc.querySelector('#host [data-fls]');
    setBtn.focus(); click(setBtn);
    click(doc.querySelector('.fls-modal [data-fls="save"]'));
    ok(doc.activeElement && doc.getElementById('host').contains(doc.activeElement), 'after Save focus is on the redrawn bar');

    const sdoc = createDocument('<div id="page"><div id="host"></div></div><div id="other">x</div>');
    const swin = { document: sdoc, console, localStorage: new FakeStorage() };
    swin.window = swin;
    vm.runInContext(read('shared/fl-scope-select.js'), vm.createContext(swin), { filename: 'fl-scope-select.js' });
    const scope = swin.FLScope.create({ items: [{ id: 'a', label: 'Rivergate A' }, { id: 'b', label: 'Rivergate B' }], unit: 'property', unitPlural: 'properties', persistKey: 'sc', host: '#host' });
    const open = sdoc.querySelector('#host [data-flsc="open"]');
    open.focus(); click(open);
    const sm = sdoc.querySelector('.flsc-modal');
    eq([sm.getAttribute('role'), sm.getAttribute('aria-modal'), sm.getAttribute('aria-labelledby')], ['dialog', 'true', 'flsc-title'], 'the chooser is a labelled modal dialog');
    ok(/^Choose properties/.test(accessibleName(sm)), 'named by its heading: ' + accessibleName(sm));
    ok(sm.contains(sdoc.activeElement), 'focus is inside the chooser');
    ok(inert(sdoc.getElementById('page')) && inert(sdoc.getElementById('other')), 'the page behind is inert');
    namesCheck(sdoc, sm, 'scope chooser');
    const pick = sm.querySelector('[data-flsc="pick"][data-id="b"]');
    eq([pick.getAttribute('role'), pick.getAttribute('tabindex'), pick.getAttribute('aria-checked')], ['checkbox', '0', 'true'], 'a row is a checked checkbox in the Tab order');
    pick.focus(); key(sdoc, 'Enter');
    const pick2 = sm.querySelector('[data-flsc="pick"][data-id="b"]');
    ok(pick2.getAttribute('aria-checked') === 'false' && sdoc.activeElement === pick2, 'Enter toggles the row; focus stays on it after the repaint');
    eq(scope.selected(), ['a'], 'the selection follows');
    key(sdoc, ' ');
    eq(sm.querySelector('[data-flsc="pick"][data-id="b"]').getAttribute('aria-checked'), 'true', 'Space toggles it back');
    key(sdoc, 'Escape');
    ok(!sm.classList.contains('on') && !inert(sdoc.getElementById('page')), 'Esc closes the chooser and lifts the inert');
    ok(sdoc.activeElement === sdoc.querySelector('#host [data-flsc="open"]'), 'focus goes back to the (redrawn) Choose button');

    // V1-1: a tile page opened as the top window carries fl-auth.js's "Report an issue" button and card. Neither
    // in-file dialog makes them inert; Tab reaches the button; while the report card is open it owns Tab and Escape.
    const REPORT = '<button id="fl-report-btn" type="button">Report an issue</button>' +
      '<div id="fl-report-modal"><textarea id="rb" aria-label="What happened"></textarea><button id="rc" type="button">Cancel</button></div>' +
      '<div id="keepme" data-fl-dialog-keep>status</div>';
    {
      const rdoc = createDocument('<div id="page"><button id="opener" type="button">Settings</button><div id="host"></div></div>' + REPORT);
      const rwin = { document: rdoc, console, Promise, localStorage: new FakeStorage(),
        fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(CFG) }),
        getComputedStyle: () => ({ getPropertyValue: () => '', backgroundColor: 'rgb(10, 10, 10)' }) };
      rwin.window = rwin;
      vm.runInContext(read('shared/fl-tile-settings.js'), vm.createContext(rwin), { filename: 'fl-tile-settings.js' });
      const rc = rwin.FLSettings.mount({ tileId: 'deal-analyzer', host: '#host', greet: false, employee: { name: 'Scout', avatar: 'S', intro: 'Hi' } });
      await settle();
      rdoc.getElementById('opener').focus();
      rc.openSetup('manual');
      const rm = rdoc.querySelector('.fls-modal');
      ok(inert(rdoc.getElementById('page')) && !inert(rdoc.getElementById('fl-report-btn')) && !inert(rdoc.getElementById('fl-report-modal')) && !inert(rdoc.getElementById('keepme')),
        'V1-1: with tile settings open the page is inert but Report an issue, its card and a data-fl-dialog-keep node are not');
      const rl = Array.from(rm.querySelectorAll('button, select, input'));
      rl[rl.length - 1].focus(); key(rdoc, 'Tab');
      ok(rdoc.activeElement.id === 'fl-report-btn', 'V1-1: Tab from the last settings control reaches Report an issue');
      key(rdoc, 'Tab');
      ok(rdoc.activeElement === rl[0], 'V1-1: and Tab from it wraps back into the settings card');
      rl[0].focus(); key(rdoc, 'Tab', { shiftKey: true });
      ok(rdoc.activeElement.id === 'fl-report-btn', 'V1-1: Shift+Tab from the first settings control reaches Report an issue');
      rdoc.getElementById('fl-report-modal').classList.add('open'); rdoc.getElementById('rb').focus();
      key(rdoc, 'Tab');
      ok(rdoc.activeElement.id === 'rb', 'V1-1: while the report card is open, Tab is not pulled back into the settings card');
      key(rdoc, 'Escape');
      ok(rm.classList.contains('on'), 'V1-1: while the report card is open, Escape leaves the settings card open');
      rdoc.getElementById('fl-report-modal').classList.remove('open');
      key(rdoc, 'Escape');
      ok(!rm.classList.contains('on') && !inert(rdoc.getElementById('page')) && !inert(rdoc.getElementById('fl-report-btn')), 'V1-1: Escape then closes the card and nothing is left inert');
    }
    {
      const rdoc = createDocument('<div id="page"><div id="host"></div></div>' + REPORT);
      const rwin = { document: rdoc, console, localStorage: new FakeStorage() };
      rwin.window = rwin;
      vm.runInContext(read('shared/fl-scope-select.js'), vm.createContext(rwin), { filename: 'fl-scope-select.js' });
      rwin.FLScope.create({ items: [{ id: 'a', label: 'Rivergate A' }, { id: 'b', label: 'Rivergate B' }], unit: 'property', unitPlural: 'properties', persistKey: 'sc2', host: '#host' });
      const ro = rdoc.querySelector('#host [data-flsc="open"]');
      ro.focus(); click(ro);
      const rm = rdoc.querySelector('.flsc-modal');
      ok(rm.classList.contains('on') && inert(rdoc.getElementById('page')) && !inert(rdoc.getElementById('fl-report-btn')) && !inert(rdoc.getElementById('fl-report-modal')) && !inert(rdoc.getElementById('keepme')),
        'V1-1: with the scope chooser open the page is inert but Report an issue, its card and a data-fl-dialog-keep node are not');
      const list = Array.from(rm.querySelectorAll('button, [tabindex]')).filter((n) => n.getAttribute('tabindex') !== '-1');
      list[list.length - 1].focus(); key(rdoc, 'Tab');
      ok(rdoc.activeElement.id === 'fl-report-btn', 'V1-1: Tab from the last chooser control reaches Report an issue');
      rdoc.getElementById('fl-report-modal').classList.add('open'); rdoc.getElementById('rb').focus();
      key(rdoc, 'Escape');
      ok(rm.classList.contains('on'), 'V1-1: while the report card is open, Escape leaves the chooser open');
      rdoc.getElementById('fl-report-modal').classList.remove('open');
      key(rdoc, 'Escape');
      ok(!rm.classList.contains('on') && !inert(rdoc.getElementById('page')), 'V1-1: Escape then closes the chooser and lifts the inert');
    }
    // V2-1: fl-auth.js adds its own bubble-phase Escape listener for the report card at page load, before either
    // in-file dialog adds its listener. One Escape with the report card on top must close the report card only.
    function flAuthEscape(rdoc) {
      rdoc.addEventListener('keydown', function (e) {
        const modal = rdoc.getElementById('fl-report-modal');
        if (e.key === 'Escape' && modal.classList.contains('open')) modal.classList.remove('open');
      });
    }
    {
      const rdoc = createDocument('<div id="page"><button id="opener" type="button">Settings</button><div id="host"></div></div>' + REPORT);
      flAuthEscape(rdoc);
      const rwin = { document: rdoc, console, Promise, localStorage: new FakeStorage(),
        fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(CFG) }),
        getComputedStyle: () => ({ getPropertyValue: () => '', backgroundColor: 'rgb(10, 10, 10)' }) };
      rwin.window = rwin;
      vm.runInContext(read('shared/fl-tile-settings.js'), vm.createContext(rwin), { filename: 'fl-tile-settings.js' });
      const rc = rwin.FLSettings.mount({ tileId: 'deal-analyzer', host: '#host', greet: false, employee: { name: 'Scout', avatar: 'S', intro: 'Hi' } });
      await settle();
      rdoc.getElementById('opener').focus();
      rc.openSetup('manual');
      const rm = rdoc.querySelector('.fls-modal');
      rdoc.getElementById('fl-report-modal').classList.add('open'); rdoc.getElementById('rb').focus();
      key(rdoc, 'Escape');
      ok(!rdoc.getElementById('fl-report-modal').classList.contains('open') && rm.classList.contains('on'),
        'V2-1: with fl-auth\'s listener in place, one Escape closes the report card only; tile settings stay open');
      key(rdoc, 'Escape');
      ok(!rm.classList.contains('on') && !inert(rdoc.getElementById('page')), 'V2-1: a second Escape closes tile settings');
    }
    {
      const rdoc = createDocument('<div id="page"><div id="host"></div></div>' + REPORT);
      flAuthEscape(rdoc);
      const rwin = { document: rdoc, console, localStorage: new FakeStorage() };
      rwin.window = rwin;
      vm.runInContext(read('shared/fl-scope-select.js'), vm.createContext(rwin), { filename: 'fl-scope-select.js' });
      rwin.FLScope.create({ items: [{ id: 'a', label: 'Rivergate A' }, { id: 'b', label: 'Rivergate B' }], unit: 'property', unitPlural: 'properties', persistKey: 'sc3', host: '#host' });
      const ro = rdoc.querySelector('#host [data-flsc="open"]');
      ro.focus(); click(ro);
      const rm = rdoc.querySelector('.flsc-modal');
      rdoc.getElementById('fl-report-modal').classList.add('open'); rdoc.getElementById('rb').focus();
      key(rdoc, 'Escape');
      ok(!rdoc.getElementById('fl-report-modal').classList.contains('open') && rm.classList.contains('on'),
        'V2-1: with fl-auth\'s listener in place, one Escape closes the report card only; the chooser stays open');
      key(rdoc, 'Escape');
      ok(!rm.classList.contains('on') && !inert(rdoc.getElementById('page')), 'V2-1: a second Escape closes the chooser');
    }
  }

  /* ── 11 ── */
  section('11. onboarding labels');
  {
    const doc = createDocument(bodyOf(read('onboarding/index.html')));
    const fors = Array.from(doc.querySelectorAll('label[for]')).map((l) => l.getAttribute('for'));
    eq(fors.filter((f, i) => fors.indexOf(f) !== i), [], 'no two labels point at the same id');
    ok(fors.every((f) => doc.getElementById(f)), 'every label[for] points at a control that exists');
    let n = 0;
    doc.querySelectorAll('input, select, textarea').forEach((el) => {
      if (el.localName === 'input' && String(el.type).toLowerCase() === 'hidden') return;
      n++;
      ok(hasLabel(doc, el), 'onboarding: ' + el.localName + '#' + el.id + ' has a label');
    });
    ok(n > 40, 'the onboarding page has its controls: ' + n);
    eq(Array.from(doc.querySelectorAll('label')).filter((l) => !l.getAttribute('for') && !l.querySelector('input, select, textarea')).length, 0, 'every label either has for= or wraps its control');
  }

  /* ── 13 ── */
  section('13. sign-up: company name and the answers');
  {
    const runs = [];
    let answer = { ok: false, status: 403, body: { detail: 'invalid access code' } };
    const g = await makeBoard({ flSignup: { create: function () { runs.push(Array.from(arguments)); return Promise.resolve(answer); } } });
    const gate = g.doc.getElementById('login-gate');
    click(gate.querySelector('#gate-create-toggle'));
    const co = gate.querySelector('#gate-company');
    ok(!!co && co.getAttribute('maxlength') === '120' && co.getAttribute('type') === 'text', 'an optional Company name input, at most 120 characters');
    ok(/Company name/.test(accessibleName(gate.querySelector('label[for="gate-company"]'))), 'with a label for it');
    gate.querySelector('#gate-email').value = 'pat@rivergate.example.test';
    gate.querySelector('#gate-pass').value = 'not-a-real-pass';
    gate.querySelector('#gate-code').value = ' RIV-CODE ';
    co.value = '  Rivergate Holdings  ';
    const err = () => gate.querySelector('#gate-err').textContent;
    click(gate.querySelector('#gate-create-btn'));
    await wait();
    eq(runs[0], ['pat@rivergate.example.test', 'not-a-real-pass', 'RIV-CODE', 'Rivergate Holdings'], 'the trimmed company name is the 4th argument (no terms version)');
    eq(err(), "That access code isn't valid, has expired, or was already used.", '403: the new words');
    answer = { ok: false, status: 503, body: { detail: 'sign-up is temporarily unavailable' } };
    click(gate.querySelector('#gate-create-btn')); await wait();
    eq(err(), 'Sign-up is busy right now. Please try again shortly.', '503 temporarily unavailable: busy words');
    answer = { ok: false, status: 503, body: { detail: 'signup is not enabled' } };
    click(gate.querySelector('#gate-create-btn')); await wait();
    eq(err(), 'Sign-up isn’t enabled yet. Ask your administrator for an invite.', '503 not enabled: the words it had');
    co.value = '';
    answer = { ok: false, status: 409, body: { detail: 'email already registered' } };
    click(gate.querySelector('#gate-create-btn')); await wait();
    eq(runs[runs.length - 1][3], '', 'no company name: an empty 4th argument (fl-api.js then sends none)');
    eq(err(), 'An account with that email already exists — try Sign in.', '409 unchanged');
    ok(runs.every((r) => r.length === 4), 'never a 5th argument: no terms version is sent');
    const src = read('app.js');
    ok(src.indexOf('terms_version') < 0, 'the board does not send terms_version');
    ok(src.indexOf("You don't have access to any companies yet.") >= 0 || src.indexOf('You don’t have access to any companies yet.') >= 0, 'the frozen no-access wording is still there');
    ok(src.indexOf('Ask the owner of this account to give you access.') >= 0, 'both frozen lines');
  }

  section('14. sign-up: an address or password the API cannot accept (W6-INT RC-2)');
  {
    const runs = [];
    let answer = { ok: false, status: 422, body: { detail: [{ loc: ['body', 'email'], msg: 'Value error, a valid email is required' }] } };
    const g = await makeBoard({ flSignup: { create: function () { runs.push(Array.from(arguments)); return Promise.resolve(answer); } } });
    const gate = g.doc.getElementById('login-gate');
    click(gate.querySelector('#gate-create-toggle'));
    const err = () => gate.querySelector('#gate-err').textContent;
    const fill = (email, pass) => { gate.querySelector('#gate-email').value = email; gate.querySelector('#gate-pass').value = pass; gate.querySelector('#gate-code').value = 'RIV-CODE'; };
    // the board asks for the same shape the API does, so these never reach the API
    fill('jo@gmail', 'not-a-real-pass');
    click(gate.querySelector('#gate-create-btn')); await wait();
    eq(runs.length, 0, "an address with no '.' after the @ is not sent");
    eq(err(), 'Check the email address: it should look like name@example.com.', 'and the person is told the address is the problem');
    fill('@rivergate.example.test', 'not-a-real-pass');
    click(gate.querySelector('#gate-create-btn')); await wait();
    eq(runs.length, 0, 'an address with nothing before the @ is not sent');
    fill('pat@rivergate.example.test', '\u{1F600}\u{1F600}\u{1F600}\u{1F600}');
    click(gate.querySelector('#gate-create-btn')); await wait();
    eq(runs.length, 0, 'four emoji (8 in JavaScript, 4 characters to the API) are not sent');
    eq(err(), 'Choose a password of at least 8 characters.', 'and the person is told the password is too short');
    // never stricter than the API: these shapes go through
    fill('a@b.c', 'not-a-real-pass');
    click(gate.querySelector('#gate-create-btn')); await wait();
    eq(runs.length, 1, 'the shortest address the API takes (a@b.c) is sent');
    // and when the API answers 422 anyway, the person is told what to fix, not to try again
    eq(err(), 'Check the email address and use a password of at least 8 characters.', '422: says the address or password is the problem');
    ok(err().indexOf('try again') < 0, '422: never "try again"');
    answer = { ok: false, status: 500, body: null };
    click(gate.querySelector('#gate-create-btn')); await wait();
    eq(err(), 'Couldn’t create the account just now. Please try again.', 'other failures keep the general words');
  }

  section('15. chat history goes in quietly (W6-INT RB-2)');
  {
    const SAVED = [];
    for (let i = 0; i < 12; i++) SAVED.push({ role: i % 2 ? 'assistant' : 'user', content: 'Saved turn ' + i });
    const mem = { conversations: () => Promise.resolve([{ id: 'conv-1' }]), messages: () => Promise.resolve(SAVED) };
    const b = await makeBoard(Object.assign(OWNER(), { api: table({}), flAiMemory: mem }));
    function record(el) {
      const seen = [];
      const orig = el.insertAdjacentHTML.bind(el);
      el.insertAdjacentHTML = function (where, h) { seen.push({ live: el.getAttribute('aria-live'), history: h.indexOf('Saved turn 0') >= 0 }); return orig(where, h); };
      return seen;
    }
    click(b.doc.getElementById('tars-btn'));
    const gm = b.doc.getElementById('gmsgs');
    const seen = record(gm);
    await wait();
    const hist = seen.filter((x) => x.history);
    eq(hist.length, 1, 'the saved TARS thread is put in once');
    eq(hist[0] && hist[0].live, 'off', 'while it goes in, the log is switched off (role=log alone would read it all aloud)');
    ok(gm.textContent.indexOf('Saved turn 11') >= 0, 'the whole saved thread is on screen');
    eq([gm.getAttribute('role'), gm.getAttribute('aria-live')], ['log', 'polite'], 'then the log is a polite log again');
    b.doc.getElementById('ginput').value = 'What needs me today?';
    click(b.doc.getElementById('gsend'));
    await wait();
    ok(seen.length > 1 && seen.slice(1).every((x) => x.live === 'polite' && !x.history), 'new turns land while the log is live, so they are read');
    click(b.doc.getElementById('gclose'));
    // the per-layer chat dock
    const l = drillLayer(b);
    click(b.home.querySelector('button[data-tile="' + l.id + '"]'));
    const chip = Array.from(b.doc.querySelectorAll('#panel .empchip')).find((c) => !c.classList.contains('explain-chip'));
    const dock = b.doc.getElementById(chip.getAttribute('aria-controls'));
    const em = dock.querySelector('.emsgs');
    const dseen = record(em);
    click(chip);
    await wait();
    const dh = dseen.filter((x) => x.history);
    eq(dh.length === 1 && dh[0].live, 'off', 'the dock\'s saved thread also goes in while its log is off');
    eq([em.getAttribute('role'), em.getAttribute('aria-live')], ['log', 'polite'], 'and the dock log is live again after');
  }

  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
