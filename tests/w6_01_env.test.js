#!/usr/bin/env node
'use strict';
/* tests/w6_01_env.test.js — W6-01: config/env.js picks the copy (production, staging, local) the board talks to.

   Plain node, no dependencies, no network:   node tests/w6_01_env.test.js   (exit 1 on any failure)

   The real config/env.js is run in a fake window (vm) with a stub location {hostname, host, search}, fake
   sessionStorage and localStorage, a recording console and a document from tests/mini_dom.js.

     1  production hosts: exactly the production table; ?env=staging is ignored; boardHost is the board's host
     2  drift: the production values equal index.html's inline config and the fallbacks in shared/fl-auth.js and
        shared/fl-api.js
     3  developer hosts: no param is production; ?env=staging on a copy that is not set up fails closed (.invalid, a warning, no
        production value anywhere); a filled staging table gives the staging values; boardHost is location.host
     4  the choice is kept for the tab; ?env=production clears it; an unknown name is production plus a warning
     5  any other host is production, whatever it asks for
     6  a change of copy removes the five sign-in keys; the same copy (or a first visit on production) keeps them
     7  the #fl-env-banner notice: only off production, role=status, not clickable, added on DOMContentLoaded
     8  the source: no network calls and nothing secret-shaped
     9  the three pages W6-01 owns load config/env.js first, with no ?v=, before shared/fl-auth.js
    10  two tabs on one developer origin on two copies: a sign-in key is read only by the tab whose copy is current,
        a sign-in written from the other tab claims the browser first, the stale tab is told, sb-*-auth-token
        blobs count as sign-in keys, and production hosts are left alone */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument } = require('./mini_dom');
const { scriptBlocks } = require('./_html_scan');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SRC = read('config/env.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const PROD = {
  url: 'https://vnsbmzbnvszgsibttkot.supabase.co',
  anon: 'sb_publishable_lAyX64SeqyQz8dyA25i91w_1jp7dxaL',
  api: 'https://api.foundationlayerhq.com',
  agent: 'https://fl-agent.fly.dev',
};
const PROD_HOSTNAMES = ['vnsbmzbnvszgsibttkot.supabase.co', 'api.foundationlayerhq.com', 'fl-agent.fly.dev'];
const INVALID = 'https://staging-not-configured.invalid';
const TOKEN_KEYS = ['fl_auth_token', 'fl_auth_refresh', 'fl_auth_exp', 'fl_auth_email', 'fl_auth_ended'];

// Staging is set up (the owner's word, 2026-12-27). Its table with made-up values, and with none (a copy that is
// not set up must still fail closed), are made from the real file.
const STAGING_URL = 'https://fgvgxgcuiaqvhqyipifc.supabase.co';
const FAKE_STAGING_URL = 'https://made-up-staging-ref.supabase.co';
const FAKE_STAGING_ANON = 'sb_publishable_made_up_staging_key';
const STAGING_VALUES = /staging: \{\n      supabaseUrl: '([^']*)',\n      anon: '([^']*)',/;
const STAGING_REAL = STAGING_VALUES.exec(SRC.split('\r\n').join('\n')) || ['', '', ''];
function stagingSource(url, anon) {
  const src = SRC.split('\r\n').join('\n');
  if (!STAGING_VALUES.test(src)) return null;
  return src.replace(STAGING_VALUES, "staging: {\n      supabaseUrl: '" + url + "',\n      anon: '" + anon + "',");
}
const BLANK = stagingSource('', '');
function filledSource() { return stagingSource(FAKE_STAGING_URL, FAKE_STAGING_ANON); }

/* A fake Storage. Like the real one its methods live on a prototype (env.js guards them there on developer
   hosts); each call makes a fresh class, as each browser tab has its own Storage.prototype. view(s) is a second
   tab's handle on the same data (one origin's localStorage seen from another tab). */
function makeStore(m) {
  class FakeStorage {
    get map() { return m; }
    getItem(k) { return m.has(k) ? m.get(k) : null; }
    setItem(k, v) { m.set(k, String(v)); }
    removeItem(k) { m.delete(k); }
    key(i) { return Array.from(m.keys())[i] ?? null; }
    get length() { return m.size; }
  }
  return new FakeStorage();
}
function store(seed) { return makeStore(new Map(Object.entries(seed || {}))); }
function view(s) { return makeStore(s.map); }

/* run env.js once. opts: {hostname, port, search, session (store), local (store), src, readyState} */
function load(opts) {
  opts = opts || {};
  const hostname = opts.hostname || 'localhost';
  const host = opts.port ? hostname + ':' + opts.port : hostname;
  const doc = createDocument('<div id="page"></div>');
  if (opts.readyState) doc.readyState = opts.readyState;
  const warnings = [];
  const listeners = {};
  const win = {
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    _fire(type, ev) { (listeners[type] || []).forEach((fn) => fn(ev)); },
    location: { hostname, host, search: opts.search || '', href: 'http://' + host + '/' + (opts.search || '') },
    sessionStorage: opts.session || store(),
    localStorage: opts.local || store(),
    console: { warn: (m) => warnings.push(String(m)), log: () => {}, error: () => {} },
    document: doc,
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(opts.src || SRC, win, { filename: 'config/env.js' });
  return { win, doc, warnings, env: win.FL_ENV };
}
function flValues(w) {
  return [w.FL_SUPABASE.url, w.FL_SUPABASE.anon, w.FL_API_BASE, w.FL_AGENT_BASE,
    w.FL_ENV.apiBase, w.FL_ENV.agentBase, w.FL_ENV.supabaseUrl];
}
function hostOf(u) { try { return new URL(u).hostname; } catch (e) { return ''; } }
function isProduction(r) {
  const w = r.win;
  return w.FL_SUPABASE.url === PROD.url && w.FL_SUPABASE.anon === PROD.anon && w.FL_API_BASE === PROD.api &&
    w.FL_AGENT_BASE === PROD.agent && w.FL_ENV.name === 'production' && w.FL_ENV.configured === true;
}

section('1. production hosts are always production');
['tcc.echmanagement.services', 'app.foundationlayerhq.com'].forEach(function (h) {
  const r = load({ hostname: h });
  ok(isProduction(r), h + ': exactly the production table');
  eq(r.env, { name: 'production', configured: true, apiBase: PROD.api, agentBase: PROD.agent, supabaseUrl: PROD.url,
    boardHost: 'tcc.echmanagement.services', redirectSuffix: '' }, h + ': FL_ENV');
  eq(Object.keys(r.win.FL_SUPABASE).sort(), ['anon', 'url'], h + ': FL_SUPABASE carries {url, anon}');
  const s = store();
  const r2 = load({ hostname: h, search: '?env=staging', session: s });
  ok(isProduction(r2), h + ' with ?env=staging is still production');
  eq(s.map.size, 0, h + ': the param is not even remembered');
  const r3 = load({ hostname: h, session: store({ fl_env: 'staging' }) });
  ok(isProduction(r3), h + ': a kept "staging" choice is ignored too');
  ok(r.doc.getElementById('fl-env-banner') === null, h + ': no notice on production');
  eq(r.warnings, [], h + ': no warning');
});

section('2. drift: one set of production values across the board');
{
  const idx = read('index.html');
  const inline = "window.FL_SUPABASE={url:'" + PROD.url + "',anon:'" + PROD.anon + "'};window.FL_API_BASE='" + PROD.api +
    "';window.FL_AGENT_BASE='" + PROD.agent + "';";
  const envInclude = scriptBlocks(idx).some((b) => b.src !== null && b.src.split('?')[0] === 'config/env.js');
  ok(idx.indexOf(inline) >= 0 || envInclude, 'index.html carries the same inline production config (or loads config/env.js)');
  const auth = read('shared/fl-auth.js');
  ok(auth.indexOf("url: '" + PROD.url + "'") >= 0, 'shared/fl-auth.js falls back to the same Supabase address');
  ok(auth.indexOf("anon: '" + PROD.anon + "'") >= 0, 'shared/fl-auth.js falls back to the same publishable key');
  const api = read('shared/fl-api.js');
  ok(api.indexOf("var BASE = window.FL_API_BASE || '" + PROD.api + "';") >= 0, 'shared/fl-api.js falls back to the same API');
  ok(api.indexOf("var AGENT_BASE = window.FL_AGENT_BASE || '" + PROD.agent + "';") >= 0, 'shared/fl-api.js falls back to the same agent');
  ok(SRC.indexOf("supabaseUrl: '" + PROD.url + "'") >= 0 && SRC.indexOf("anon: '" + PROD.anon + "'") >= 0 &&
     SRC.indexOf("apiBase: '" + PROD.api + "'") >= 0 && SRC.indexOf("agentBase: '" + PROD.agent + "'") >= 0,
     'config/env.js production row is written with the same literals');
  const reset = read('reset-password/index.html');
  ok(reset.indexOf("var SUPA = window.FL_SUPABASE || { url:'https://staging-not-configured.invalid', anon:'' };") >= 0,
     'reset-password reads FL_SUPABASE first and, without it, fails closed (never the production address)');
  ok(reset.indexOf(PROD.url) < 0 && reset.indexOf(PROD.anon) < 0, 'reset-password carries no production literal to fall back to');
}

section('3. developer hosts');
{
  const r = load({ hostname: 'localhost', port: 3000 });
  ok(isProduction(r), 'localhost with no param is production');
  eq(r.env.boardHost, 'tcc.echmanagement.services', 'production keeps the board host');
  ok(r.doc.getElementById('fl-env-banner') === null, 'no notice');

  ['localhost', '127.0.0.1', '[::1]', 'board.localhost'].forEach(function (h) {
    const s = load({ hostname: h, port: 3000, search: '?env=staging', src: BLANK });
    eq(s.env.name, 'staging', h + ': ?env=staging is honoured');
    eq(s.env.configured, false, h + ': the staging copy is not set up yet');
    eq(s.env.boardHost, h + ':3000', h + ': boardHost is location.host off production');
  });

  const s = load({ hostname: 'localhost', port: 3000, search: '?env=staging', src: BLANK });
  eq([s.win.FL_SUPABASE.url, s.win.FL_API_BASE, s.win.FL_AGENT_BASE, s.env.apiBase, s.env.agentBase, s.env.supabaseUrl],
    [INVALID, INVALID, INVALID, INVALID, INVALID, INVALID], 'not set up: every address is the unroutable .invalid host');
  ok([s.win.FL_SUPABASE.url, s.win.FL_API_BASE, s.win.FL_AGENT_BASE].every((u) => hostOf(u).endsWith('.invalid')),
    'every base resolves under .invalid');
  eq(s.win.FL_SUPABASE.anon, '', 'no publishable key at all');
  ok(flValues(s.win).every((v) => PROD_HOSTNAMES.indexOf(hostOf(v)) < 0 && v !== PROD.anon),
    'no production address or key in any window.FL_* value');
  eq(s.warnings.length, 1, 'one console warning');
  ok(s.warnings[0] && s.warnings[0].indexOf('not set up') >= 0, 'the warning says the copy is not set up');

  const l = load({ hostname: 'localhost', port: 3000, search: '?env=local', src: BLANK });
  eq([l.env.name, l.env.configured, l.win.FL_API_BASE], ['local', false, INVALID], 'local while staging is not set up also fails closed');

  eq(STAGING_REAL[1], STAGING_URL, 'the real file: staging is its own project, not production');
  ok(STAGING_REAL[2].indexOf('sb_publishable_') === 0 && STAGING_REAL[2] !== PROD.anon, 'the real file: staging has its own publishable key, never a secret one');
  const real = load({ hostname: 'localhost', port: 3000, search: '?env=staging' });
  eq([real.env.configured, real.win.FL_SUPABASE.url, real.win.FL_SUPABASE.anon], [true, STAGING_URL, STAGING_REAL[2]], 'the real file: staging is set up');
  ok(flValues(real.win).every((v) => PROD_HOSTNAMES.indexOf(hostOf(v)) < 0 && v !== PROD.anon), 'the real file: staging holds no production address or key');

  const FILLED = filledSource();
  ok(FILLED !== null, 'the staging placeholders are where the owner fills them');
  if (FILLED) {
    const f = load({ hostname: 'localhost', port: 3000, search: '?env=staging', src: FILLED });
    eq(f.env, { name: 'staging', configured: true, apiBase: 'https://foundation-layer-staging.fly.dev',
      agentBase: 'https://fl-agent-staging.fly.dev', supabaseUrl: FAKE_STAGING_URL, boardHost: 'localhost:3000',
      redirectSuffix: '?env=staging' },
      'set up: the staging table');
    eq(f.win.FL_SUPABASE, { url: FAKE_STAGING_URL, anon: FAKE_STAGING_ANON }, 'set up: FL_SUPABASE is the staging project');
    eq([f.win.FL_API_BASE, f.win.FL_AGENT_BASE], ['https://foundation-layer-staging.fly.dev', 'https://fl-agent-staging.fly.dev'],
      'set up: staging API and agent');
    eq(f.warnings, [], 'set up: no warning');
    const fl = load({ hostname: 'localhost', port: 3000, search: '?env=local', src: FILLED });
    eq([fl.env.name, fl.env.configured, fl.win.FL_API_BASE, fl.win.FL_AGENT_BASE, fl.win.FL_SUPABASE.url],
      ['local', true, 'http://localhost:8000', 'http://localhost:8001', FAKE_STAGING_URL], 'local: localhost API and agent, staging sign-in');
    const fp = load({ hostname: 'tcc.echmanagement.services', search: '?env=staging', src: FILLED });
    ok(isProduction(fp), 'set up or not, a production host stays production');
  }
}

section('4. the choice is kept for the tab');
{
  const s = store();
  load({ hostname: 'localhost', search: '?env=staging', session: s });
  eq(s.getItem('fl_env'), 'staging', 'kept in sessionStorage fl_env');
  const again = load({ hostname: 'localhost', session: s });
  eq(again.env.name, 'staging', 'a second load with no param stays staging (a tile iframe follows the board)');
  const back = load({ hostname: 'localhost', search: '?env=production', session: s });
  ok(isProduction(back), '?env=production is production');
  eq(s.getItem('fl_env'), null, 'and clears the kept choice');
  ok(isProduction(load({ hostname: 'localhost', session: s })), 'after which no param is production again');

  const u = store({ fl_env: 'staging' });
  const odd = load({ hostname: 'localhost', search: '?env=prod-ish', session: u });
  ok(isProduction(odd), 'an unknown name is production');
  eq(odd.warnings.length, 1, 'with a warning');
  eq(u.getItem('fl_env'), null, 'and the kept choice is dropped');
  const junk = load({ hostname: 'localhost', session: store({ fl_env: 'nonsense' }) });
  ok(isProduction(junk), 'a junk kept value is production');
  const mixed = load({ hostname: 'localhost', search: '?a=1&env=STAGING&b=2' });
  eq(mixed.env.name, 'staging', 'the param is found among others, any case');
}

section('5. any other host is production');
['example.github.io', 'staging.example.test', 'foundation-layer-staging.fly.dev', 'localhost.evil.example', '10.0.0.5'].forEach(function (h) {
  const s = store();
  const r = load({ hostname: h, search: '?env=staging', session: s });
  ok(isProduction(r), h + ' with ?env=staging is production');
  eq(s.map.size, 0, h + ': nothing kept');
});

section('6. a change of copy removes the sign-in keys');
function signedIn(extra) {
  const seed = {};
  TOKEN_KEYS.forEach((k) => { seed[k] = 'made-up-' + k; });
  seed.fl_other = 'stays';
  return store(Object.assign(seed, extra || {}));
}
{
  const first = signedIn();
  load({ hostname: 'tcc.echmanagement.services', local: first });
  ok(TOKEN_KEYS.every((k) => first.getItem(k) === 'made-up-' + k), 'a first visit on production (no record) keeps the sign-in');
  eq(first.getItem('fl_env_last'), 'production', 'and records production');

  const toStaging = signedIn({ fl_env_last: 'production' });
  load({ hostname: 'localhost', search: '?env=staging', local: toStaging });
  ok(TOKEN_KEYS.every((k) => toStaging.getItem(k) === null), 'production -> staging removes all five sign-in keys');
  eq(toStaging.getItem('fl_other'), 'stays', 'and nothing else');
  eq(toStaging.getItem('fl_env_last'), 'staging', 'and records staging');

  const firstStaging = signedIn();
  load({ hostname: 'localhost', search: '?env=staging', local: firstStaging });
  ok(TOKEN_KEYS.every((k) => firstStaging.getItem(k) === null), 'no record then staging: the (production) sign-in is removed');

  const same = signedIn({ fl_env_last: 'staging' });
  load({ hostname: 'localhost', session: store({ fl_env: 'staging' }), local: same });
  ok(TOKEN_KEYS.every((k) => same.getItem(k) === 'made-up-' + k), 'staging -> staging keeps the sign-in');

  const toProd = signedIn({ fl_env_last: 'staging' });
  load({ hostname: 'tcc.echmanagement.services', local: toProd });
  ok(TOKEN_KEYS.every((k) => toProd.getItem(k) === null), 'staging -> production removes them too');
  eq(toProd.getItem('fl_env_last'), 'production', 'and records production');

  const prodProd = signedIn({ fl_env_last: 'production' });
  load({ hostname: 'app.foundationlayerhq.com', local: prodProd });
  ok(TOKEN_KEYS.every((k) => prodProd.getItem(k) === 'made-up-' + k), 'production -> production keeps them');
  // the key list is the one shared/fl-auth.js uses
  const auth = read('shared/fl-auth.js');
  ok(TOKEN_KEYS.every((k) => auth.indexOf("'" + k + "'") >= 0), 'every removed key is a key fl-auth.js writes');
}

section('7. the notice');
{
  const s = load({ hostname: 'localhost', search: '?env=staging', src: BLANK });
  const b = s.doc.getElementById('fl-env-banner');
  ok(b !== null, 'staging shows #fl-env-banner');
  if (b) {
    eq(b.getAttribute('role'), 'status', 'role=status');
    ok(b.textContent.indexOf('STAGING COPY - fictitious data only') === 0, 'it says this is the staging copy');
    ok(b.textContent.indexOf('not set up yet') > 0, 'and that it is not set up yet');
    ok(String(b.getAttribute('style')).indexOf('pointer-events:none') >= 0, 'it never takes a click');
    eq(b.querySelectorAll('a,button,input,select,textarea').length, 0, 'it holds nothing to click or type into');
    eq(b.getAttribute('tabindex'), null, 'and nothing to focus');
  }
  const FILLED = filledSource();
  if (FILLED) {
    const l = load({ hostname: 'localhost', search: '?env=local', src: FILLED });
    const lb = l.doc.getElementById('fl-env-banner');
    eq(lb && lb.textContent, 'LOCAL', 'local (set up) says LOCAL');
  }
  const p = load({ hostname: 'localhost', search: '?env=production' });
  ok(p.doc.getElementById('fl-env-banner') === null, 'production has no notice');
  const early = load({ hostname: 'localhost', search: '?env=staging', readyState: 'loading' });
  ok(early.doc.getElementById('fl-env-banner') === null, 'while the page is still loading nothing is added yet');
  early.doc.dispatchEvent(new (require('./mini_dom').Event)('DOMContentLoaded'));
  ok(early.doc.getElementById('fl-env-banner') !== null, 'it is added on DOMContentLoaded');
  eq(early.doc.querySelectorAll('#fl-env-banner').length, 1, 'once');
}

section('8. the source');
['fetch(', 'XMLHttpRequest', 'sb_secret_', 'sk_live', 'sk_test', 'whsec_', 'innerHTML', 'eval(', 'document.write'].forEach(function (w) {
  ok(SRC.indexOf(w) < 0, 'config/env.js does not contain ' + w);
});
ok(SRC.indexOf('=>') < 0 && SRC.indexOf('let ') < 0 && SRC.indexOf('const ') < 0 && SRC.indexOf('`') < 0, 'plain ES5 (no arrows, let, const or template strings)');
{
  // every quoted https address in the file is one of the known copies
  const allowed = ['vnsbmzbnvszgsibttkot.supabase.co', 'api.foundationlayerhq.com', 'fl-agent.fly.dev',
    hostOf(STAGING_URL), 'foundation-layer-staging.fly.dev', 'fl-agent-staging.fly.dev', 'staging-not-configured.invalid'];
  const found = [];
  let i = SRC.indexOf("'https://");
  while (i >= 0) {
    const j = SRC.indexOf("'", i + 1);
    found.push(hostOf(SRC.slice(i + 1, j)));
    i = SRC.indexOf("'https://", j + 1);
  }
  ok(found.length >= 5 && found.every((h) => allowed.indexOf(h) >= 0), 'every address in the file is a known copy (' + found.join(', ') + ')');
}

section('9. the pages W6-01 owns load it first');
['onboarding/index.html', 'account/index.html', 'reset-password/index.html'].forEach(function (rel) {
  // shared/fl-theme.js (colors only, no server call) is the one script allowed ahead of config/env.js.
  const blocks = scriptBlocks(read(rel)).filter((b) => b.src === null || b.src.split('?')[0] !== '../shared/fl-theme.js');
  const envAt = blocks.findIndex((b) => b.src === '../config/env.js');
  const authAt = blocks.findIndex((b) => b.src !== null && b.src.split('?')[0] === '../shared/fl-auth.js');
  eq(envAt, 0, rel + ': ../config/env.js (no ?v=) is the first script');
  eq(blocks.filter((b) => b.src !== null && b.src.split('?')[0] === '../config/env.js').length, 1, rel + ': loaded once');
  ok(envAt >= 0 && blocks[envAt].attrs.every((a) => a.name !== 'defer' && a.name !== 'async'), rel + ': loaded plainly (no defer or async), so it runs before the rest');
  if (authAt >= 0) ok(envAt < authAt, rel + ': before ../shared/fl-auth.js');
});

section('10. two tabs on two copies share one localStorage');
{
  const shared = store({ fl_env_last: 'production' });
  // tab A on staging (set up), then tab B on production: B's load removes the keys and records production
  const FILLED = filledSource() || SRC;
  const A = load({ hostname: 'localhost', port: 3000, search: '?env=staging', src: FILLED, local: view(shared) });
  const B = load({ hostname: 'localhost', port: 3000, local: view(shared) });
  eq([A.env.name, B.env.name], ['staging', 'production'], 'tab A is staging, tab B is production');
  eq(shared.map.get('fl_env_last'), 'production', 'the browser is on production after B loads');
  // B signs in (fl-auth.js writes through B's localStorage): a production token
  B.win.localStorage.setItem('fl_auth_token', 'made-up-production-token');
  B.win.localStorage.setItem('fl_auth_refresh', 'made-up-production-refresh');
  eq(B.win.localStorage.getItem('fl_auth_token'), 'made-up-production-token', 'B reads its own sign-in');
  eq(A.win.localStorage.getItem('fl_auth_token'), null, 'A (staging) does not get the production token');
  eq(A.win.localStorage.getItem('fl_auth_refresh'), null, 'nor the production refresh token');
  eq(A.win.localStorage.getItem('fl_other'), null, 'other keys read normally (absent here)');
  shared.map.set('fl_other', 'stays');
  eq(A.win.localStorage.getItem('fl_other'), 'stays', 'a key that is not a sign-in key is read normally');
  // A tells the owner it is stale when the storage event arrives
  ok(A.doc.getElementById('fl-env-stale') === null, 'no stale notice before the event');
  A.win._fire('storage', { key: 'fl_env_last', newValue: 'production', oldValue: 'staging' });
  const n = A.doc.getElementById('fl-env-stale');
  ok(n !== null, 'tab A shows #fl-env-stale once the browser moved to another copy');
  if (n) {
    eq(n.getAttribute('role'), 'status', 'the stale notice is role=status');
    ok(String(n.getAttribute('style')).indexOf('pointer-events:none') >= 0, 'and never takes a click');
    ok(n.textContent.indexOf('Reload this page') >= 0, 'and asks for a reload');
  }
  B.win._fire('storage', { key: 'fl_env_last', newValue: 'production', oldValue: 'staging' });
  ok(B.doc.getElementById('fl-env-stale') === null, 'tab B (current copy) shows no stale notice');
  // A signs in again without reloading: it claims the browser for staging first
  A.win.localStorage.setItem('fl_auth_token', 'made-up-staging-token');
  eq(shared.map.get('fl_env_last'), 'staging', 'a sign-in written from A claims the browser for staging');
  eq(shared.map.get('fl_auth_refresh'), undefined, 'the production refresh token was removed before the write');
  eq(A.win.localStorage.getItem('fl_auth_token'), 'made-up-staging-token', 'A reads its staging token');
  eq(B.win.localStorage.getItem('fl_auth_token'), null, 'B (production) never gets the staging token');
  eq(B.win.localStorage.getItem('fl_auth_refresh'), null, 'nor any refresh token');
  // sessionStorage is not guarded; a production host installs no guard
  const ss = A.win.sessionStorage;
  ss.setItem('fl_auth_token', 'x');
  eq(ss.getItem('fl_auth_token'), 'x', 'sessionStorage is untouched');
  const p = store({ fl_env_last: 'production', fl_auth_token: 'made-up-production-token' });
  const P = load({ hostname: 'tcc.echmanagement.services', local: p });
  p.map.set('fl_env_last', 'staging');
  eq(P.win.localStorage.getItem('fl_auth_token'), 'made-up-production-token', 'production hosts read storage unguarded');
}
{
  // supabase-js session blobs count as sign-in keys: removed on a change of copy and guarded across tabs
  const s = store({ fl_env_last: 'production', 'sb-made-up-auth-token': '{"access_token":"made-up"}', 'sb-other': 'stays' });
  load({ hostname: 'localhost', search: '?env=staging', local: s });
  eq(s.map.has('sb-made-up-auth-token'), false, 'a change of copy removes sb-*-auth-token');
  eq(s.map.get('sb-other'), 'stays', 'but not other sb- keys');
  const t = store({ fl_env_last: 'staging' });
  const X = load({ hostname: 'localhost', search: '?env=staging', local: view(t) });
  const Y = load({ hostname: 'localhost', local: view(t) });
  t.map.set('sb-made-up-auth-token', '{"access_token":"made-up-production"}');
  eq(X.win.localStorage.getItem('sb-made-up-auth-token'), null, 'a stale tab cannot read an sb-*-auth-token blob');
  eq(Y.win.localStorage.getItem('sb-made-up-auth-token'), '{"access_token":"made-up-production"}', 'the current tab can');
}

console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
