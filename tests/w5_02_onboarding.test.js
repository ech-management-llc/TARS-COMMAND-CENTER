#!/usr/bin/env node
'use strict';
/* W5-02b — the "Get set up" wizard's bank step points to where accounts are reviewed (onboarding/index.html, step 5
   bank block and the step 9 bank card only).
   Plain node, no dependencies: the page's body is drawn into tests/mini_dom.js and the page's own inline script runs
   in one fake window (fake FL clients, a fake Plaid Link). Nothing reaches a network.
   Run:  node tests/w5_02_onboarding.test.js   (exit code 1 on failure)

   What it proves:
     link        'Review them on Accounts' (to the Accounts tile page) appears only after the exchange answers
                 status 'linked'; a refused exchange, a refused link token or a closed bank window shows no link
     no entity   no request body the bank step sends contains entity_code
     card        the step 9 bank row says how many accounts wait for review and where to review them, and a
                 connected bank never reads NOT CONNECTED
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');
const H = require('./_html_scan');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'onboarding/index.html'), 'utf8');
const STATE_SRC = fs.readFileSync(path.join(ROOT, 'shared/fl-state.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

function inlineScript(marker) {
  for (const body of H.inlineScriptBodies(HTML)) if (body.indexOf(marker) >= 0) return body;
  throw new Error('inline script with ' + marker + ' not found');
}
const PAGE_SRC = inlineScript('function launch(');
function bodyHtml() {
  const body = HTML.slice(HTML.indexOf('<body>') + 6, HTML.lastIndexOf('</body>'));
  const stripped = H.stripScripts(body);
  // the page body has script elements; a strip that left one would let mini_dom build it, so stop here
  if (stripped.toLowerCase().indexOf('<script') >= 0) throw new Error('bodyHtml: a script element survived stripScripts');
  return stripped;
}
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

/* opts: linkToken, exchange (answers), plaid: 'success' | 'exit' | 'exit-error' */
function makeWizard(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const localStorage = new FakeStorage({ fl_auth_token: jwt('user-a', 'owner@rivergate.example'), fl_auth_email: 'owner@rivergate.example' });
  const target = new EventTarget();
  const calls = [];
  const win = {
    document: doc, localStorage, console, URL, URLSearchParams,
    location: { hostname: 'board.example.test', origin: 'https://board.example.test', pathname: '/onboarding/', search: '', hash: '', href: 'https://board.example.test/onboarding/' },
    navigator: {}, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout, clearTimeout, Event, CustomEvent, scrollTo() {}, confirm: () => true, alert() {},
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    fetch() { return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('404')) }); },
  };
  win.window = win; win.self = win;
  doc._window = target;
  const token = () => localStorage.getItem('fl_auth_token');
  win.flAuth = { token, email: () => localStorage.getItem('fl_auth_email'), ended: () => null, markEnded() {}, configured: () => true };
  win.flApi = {
    authed: () => !!token(), token, authExpired: () => false,
    callX(method, p, body) {
      calls.push({ method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
      if (p === '/plaid/link-token') return Promise.resolve(opts.linkToken || { ok: true, status: 200, data: { link_token: 'link-sandbox-test' } });
      if (p === '/plaid/exchange') return Promise.resolve(opts.exchange || { ok: true, status: 201, data: { status: 'linked', item_id: 'i1', accounts_provisioned: 3, needs_review: 3 } });
      return Promise.resolve({ ok: false, status: 404, data: null });
    },
    call(method, p, body) { return this.callX(method, p, body).then((r) => (r && r.ok ? r.data : null)); },
  };
  const none = () => Promise.resolve([]);
  win.flRecords = { list: none, create: () => Promise.resolve(null) };
  win.flEntities = { list: () => Promise.resolve([{ id: 'e1', code: 'RIVERGATE_HOLDINGS', name: 'Rivergate Holdings LLC' }]), create: () => Promise.resolve(null) };
  win.flPortfolioFacts = { list: none, upsert: () => Promise.resolve(null) };
  win.flProperties = { list: none, create: () => Promise.resolve(null) };
  win.flInsurance = { list: none, create: () => Promise.resolve(null) };
  win.flConnections = { get: () => Promise.resolve(opts.conn || {}) };
  win.flQuinn = { employees: () => Promise.resolve({ ok: false, status: 404, data: null }), hire: () => Promise.resolve({ ok: false, status: 404 }) };
  win.flTileState = { get: () => Promise.resolve({ ok: false, status: 404 }), put: () => Promise.resolve({ ok: true, status: 200, data: {} }) };
  win.Plaid = {
    create(cfg) {
      return { open() {
        const how = opts.plaid || 'success';
        if (how === 'success') cfg.onSuccess('public-sandbox-test', { institution: { name: 'First Platypus Bank' } });
        else cfg.onExit(how === 'exit-error' ? { error_code: 'USER_EXIT' } : null);
      } };
    },
  };
  const ctx = vm.createContext(win);
  vm.runInContext(STATE_SRC, ctx, { filename: 'fl-state.js' });
  vm.runInContext(PAGE_SRC, ctx, { filename: 'onboarding-inline.js' });
  doc.dispatchEvent(new Event('DOMContentLoaded'));
  const run = (code) => vm.runInContext(code, ctx);
  const $ = (id) => doc.getElementById(id);
  return { doc, win, run, $, calls };
}
const reviewLink = (w) => w.$('plaid_msg').querySelector('a#plaid_review');

(async () => {
  section('1. "Review them on Accounts" appears only after a linked exchange');
  {
    const w = makeWizard();
    ok(reviewLink(w) === null, 'no review link before anything is connected');
    w.run('startPlaid()'); await settle();
    const a = reviewLink(w);
    ok(a !== null, 'a linked exchange shows the review link');
    eq(a && a.getAttribute('href'), '../layers/accounts-banking/artifact/index.html', 'the link opens the Accounts tile page');
    eq(a && a.textContent, 'Review them on Accounts', 'in plain words');
    // RC-3: the tile page has no way back to Get set up, so the link opens beside it instead of replacing it
    eq(a && a.getAttribute('target'), '_blank', 'it opens in a new tab, so Get set up stays where it was');
    ok(a && /\bnoopener\b/.test(a.getAttribute('rel') || ''), 'with rel="noopener"');
    ok(/3 accounts waiting for your review/.test(w.$('plaid_msg').textContent), 'next to the waiting count');
  }
  {
    const w = makeWizard({ exchange: { ok: true, status: 201, data: { status: 'pending', item_id: 'i1' } } });
    w.run('startPlaid()'); await settle();
    ok(reviewLink(w) === null, 'an exchange that did not answer "linked" shows no link');
    ok(/didn’t finish/.test(w.$('plaid_msg').textContent), 'and says it did not finish');
  }
  {
    const w = makeWizard({ exchange: { ok: false, status: 502, data: { detail: 'Plaid exchange failed' } } });
    w.run('startPlaid()'); await settle();
    ok(reviewLink(w) === null, 'a refused exchange shows no link');
  }
  {
    const w = makeWizard({ linkToken: { ok: false, status: 403, data: { detail: 'owner only' } } });
    w.run('startPlaid()'); await settle();
    ok(reviewLink(w) === null, 'a refused link token shows no link');
    eq(w.calls.filter((c) => c.path === '/plaid/exchange').length, 0, 'and nothing is exchanged');
  }
  {
    const w = makeWizard({ plaid: 'exit-error' });
    w.run('startPlaid()'); await settle();
    ok(reviewLink(w) === null, 'a bank window closed early shows no link');
  }

  section('2. No request body from the bank step contains entity_code');
  {
    const w = makeWizard();
    w.run('go(5)'); await settle();
    w.run('startPlaid()'); await settle();
    const bankCalls = w.calls.filter((c) => /^\/plaid\//.test(c.path));
    eq(bankCalls.map((c) => c.path), ['/plaid/link-token', '/plaid/exchange'], 'the bank step makes exactly its two calls');
    ok(bankCalls.every((c) => !JSON.stringify(c.body || {}).includes('entity_code')), 'none of them names a company');
  }

  section('3. The step 9 bank row');
  {
    const w = makeWizard();
    const row = (items) => w.run('connectorRows')({ bank: { ok: true, status: 200, data: items } })[0];
    const r = row([{ id: 'i1', status: 'active', accounts: [{ attribution: 'needs_review' }, { attribution: 'in_scope' }, { attribution: 'needs_review' }] }]);
    ok(r.pill !== 'NOT CONNECTED', 'a connected bank never reads NOT CONNECTED');
    ok(/2 accounts waiting for your review \(review them on the Accounts tile\)/.test(r.detail), 'it says how many wait and where they are reviewed (' + r.detail + ')');
    const done = row([{ id: 'i1', status: 'active', accounts: [{ attribution: 'in_scope' }] }]);
    ok(/every account reviewed/.test(done.detail) && !/Accounts tile/.test(done.detail), 'nothing waiting: no review pointer');
    eq(row([]).pill, 'NOT CONNECTED', 'no connection still reads NOT CONNECTED');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
