#!/usr/bin/env node
'use strict';
/* tests/w6_int_fix_board.test.js — Wave 6 integration fix round (board).

   Plain node, no dependencies, no network:   node tests/w6_int_fix_board.test.js   (exit 1 on any failure)

     1  RC-01: config/env.js publishes FL_ENV.redirectSuffix: '?env=<copy>' on a developer address off production,
        '' on production hosts, on any other host and on a developer address that is on production
     2  RC-01: reset-password/ asks for a recovery link whose redirect_to carries the copy (staging dev tab), and is
        byte-for-byte unchanged on production
     3  RC-01: the emailed link opened in a FRESH tab (empty sessionStorage) lands on the same copy: the staging
        sign-in is kept and the recovery token goes to the staging project, never to production
     4  RC-01: shared/fl-auth.js requestPasswordReset / requestMagicLink append the same suffix; no FL_ENV (the main
        board and tiles today) or a malformed suffix leaves the redirect exactly as before
     5  RS-01: while index.html does not load config/env.js, env.js's header says the main board still talks to
        production (wording; goes away when W6-09 lands)

   Everything runs in vm sandboxes with fake storage, a fake document and a recording fetch. Made-up data only. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { scriptBlocks, inlineScriptBodies } = require('./_html_scan');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const ENV_SRC = read('config/env.js');
const RESET_HTML = read('reset-password/index.html');
const AUTH_SRC = read('shared/fl-auth.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = () => new Promise((r) => setTimeout(r, 0));

const PROD_SUPA = 'https://vnsbmzbnvszgsibttkot.supabase.co';
const FAKE_STAGING_URL = 'https://made-up-staging-ref.supabase.co';
const FAKE_STAGING_ANON = 'sb_publishable_made_up_staging_key';
const STAGING_BLANK = "staging: {\n      supabaseUrl: '',\n      anon: '',";
const FILLED = (function () {
  const i = ENV_SRC.indexOf(STAGING_BLANK);
  if (i < 0) return null;
  return ENV_SRC.slice(0, i) + "staging: {\n      supabaseUrl: '" + FAKE_STAGING_URL + "',\n      anon: '" + FAKE_STAGING_ANON + "'," +
    ENV_SRC.slice(i + STAGING_BLANK.length);
})();

function inlineScript(html, marker) {
  const found = inlineScriptBodies(html).find((b) => b.indexOf(marker) >= 0);
  if (found !== undefined) return found;
  throw new Error('inline script with ' + marker + ' not found');
}
const RESET_SRC = inlineScript(RESET_HTML, 'parseHash');

// Storage with its methods on a prototype, as in a browser (env.js guards them there on developer hosts).
function makeStore(m) {
  class FakeStorage {
    get map() { return m; }
    getItem(k) { return m.has(k) ? m.get(k) : null; }
    setItem(k, v) { m.set(String(k), String(v)); }
    removeItem(k) { m.delete(k); }
    key(i) { return Array.from(m.keys())[i] ?? null; }
    get length() { return m.size; }
  }
  return new FakeStorage();
}
const store = (seed) => makeStore(new Map(Object.entries(seed || {})));

function fakeEl(id) {
  return { id: id, innerHTML: '', textContent: '', value: '', disabled: false, className: '',
    classList: { add() {}, remove() {} }, listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; } };
}

/* One page load: env.js first (as reset-password/ loads it), then optionally the page's own inline script, in one
   window. opts: {hostname, port, search, hash, pathname, session, local, src} */
function page(opts) {
  opts = opts || {};
  const hostname = opts.hostname || 'localhost';
  const host = opts.port ? hostname + ':' + opts.port : hostname;
  const scheme = hostname === 'localhost' || hostname === '127.0.0.1' ? 'http' : 'https';
  const origin = scheme + '://' + host;
  const els = {};
  const document = { getElementById(id) { return els[id] || (els[id] = fakeEl(id)); } };
  const calls = [];
  const win = {
    document,
    location: { hostname, host, origin, search: opts.search || '', hash: opts.hash || '',
      pathname: opts.pathname || '/reset-password/' },
    history: { replaceState() {} },
    sessionStorage: opts.session || store(),
    localStorage: opts.local || store(),
    console: { warn() {}, log() {}, error() {} },
    addEventListener() {},
    fetch: async (url, init) => {
      calls.push({ url: url, init: init || {} });
      return { ok: true, status: 200, json: async () => ({}) };
    },
    Promise, encodeURIComponent, decodeURIComponent, setTimeout,
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(opts.src || ENV_SRC, win, { filename: 'config/env.js' });
  return { win, els, calls, origin, runPage() { vm.runInContext(RESET_SRC, win, { filename: 'reset-password-inline.js' }); } };
}
function redirectOf(url) { return new URL(url).searchParams.get('redirect_to'); }

async function main() {
  section('1. FL_ENV.redirectSuffix');
  eq(page({ port: 3000, search: '?env=staging' }).win.FL_ENV.redirectSuffix, '?env=staging', 'localhost ?env=staging');
  eq(page({ port: 3000, search: '?env=local' }).win.FL_ENV.redirectSuffix, '?env=local', 'localhost ?env=local');
  eq(page({ hostname: 'board.localhost', search: '?env=staging' }).win.FL_ENV.redirectSuffix, '?env=staging', '*.localhost ?env=staging');
  eq(page({ port: 3000 }).win.FL_ENV.redirectSuffix, '', 'localhost with no choice is production: no suffix');
  eq(page({ port: 3000, search: '?env=production' }).win.FL_ENV.redirectSuffix, '', 'localhost ?env=production: no suffix');
  eq(page({ port: 3000, search: '?env=bogus' }).win.FL_ENV.redirectSuffix, '', 'an unknown name is production: no suffix');
  ['tcc.echmanagement.services', 'app.foundationlayerhq.com'].forEach(function (h) {
    eq(page({ hostname: h, search: '?env=staging' }).win.FL_ENV.redirectSuffix, '', h + ' (a production host) never carries a suffix');
  });
  eq(page({ hostname: 'other.example.test', search: '?env=staging' }).win.FL_ENV.redirectSuffix, '', 'any other host: no suffix');
  {
    const s = store();
    page({ port: 3000, search: '?env=staging', session: s });
    eq(page({ port: 3000, session: s }).win.FL_ENV.redirectSuffix, '?env=staging', 'a kept choice for the tab carries the suffix too');
  }

  section('2. reset-password: the recovery redirect carries the copy');
  let emailedRedirect = null;   // what the staging tab asked GoTrue to put in the email (section 3 opens it)
  ok(FILLED !== null, 'the staging placeholders are where the owner fills them');
  if (FILLED) {
    const p = page({ port: 3000, search: '?env=staging', src: FILLED });
    p.runPage();
    p.els['rq-email'].value = 'pat@rivergate.test';
    p.els['rq-go'].listeners.click();
    await settle();
    eq(p.calls.length, 1, 'one request for a link');
    ok(p.calls[0] && p.calls[0].url.indexOf(FAKE_STAGING_URL + '/auth/v1/recover?') === 0, 'asked of the staging project');
    emailedRedirect = p.calls[0] ? redirectOf(p.calls[0].url) : null;
    eq(emailedRedirect, 'http://localhost:3000/reset-password/?env=staging', 'redirect_to is the reset page on the staging copy');
  }
  {
    const p = page({ hostname: 'tcc.echmanagement.services' });
    p.runPage();
    p.els['rq-email'].value = 'pat@rivergate.test';
    p.els['rq-go'].listeners.click();
    await settle();
    ok(p.calls[0] && p.calls[0].url.indexOf(PROD_SUPA + '/auth/v1/recover?') === 0, 'production: asked of the production project');
    eq(p.calls[0] && redirectOf(p.calls[0].url), 'https://tcc.echmanagement.services/reset-password/',
      'production: redirect_to is exactly what it was before');
  }
  {
    const p = page({ port: 3000 });
    p.runPage();
    p.els['rq-email'].value = 'pat@rivergate.test';
    p.els['rq-go'].listeners.click();
    await settle();
    eq(p.calls[0] && redirectOf(p.calls[0].url), 'http://localhost:3000/reset-password/', 'localhost on production: no suffix');
  }

  section('3. the emailed link opened in a fresh tab stays on its copy');
  if (FILLED && emailedRedirect) {
    // The staging tab signed in earlier: this browser's current copy is staging and holds a staging token.
    const local = store({ fl_env_last: 'staging', fl_auth_token: 'made-up-staging-token' });
    // GoTrue appends the hash to redirect_to; the mail client opens it in a NEW tab (fresh sessionStorage).
    const link = new URL(emailedRedirect);
    const p = page({ port: 3000, search: link.search, pathname: link.pathname, hash: '#access_token=made-up-recovery&type=recovery',
      session: store(), local, src: FILLED });
    eq(p.win.FL_ENV.name, 'staging', 'the new tab picks staging from the link');
    eq(local.map.get('fl_auth_token'), 'made-up-staging-token', 'the staging sign-in is not wiped');
    p.runPage();
    const $ = (id) => p.win.document.getElementById(id);
    $('pw').value = 'long-enough-1';
    $('pw2').value = 'long-enough-1';
    $('go').listeners.click();
    await settle();
    eq(p.calls.length, 1, 'one call to set the password');
    eq(p.calls[0] && p.calls[0].url, FAKE_STAGING_URL + '/auth/v1/user', 'the staging recovery token goes to the staging project');
    ok(p.calls.every((c) => new URL(c.url).origin !== PROD_SUPA), 'nothing is sent to the production project');
  } else {
    ok(false, 'section 2 produced the emailed link');
  }

  section('4. shared/fl-auth.js redirects');
  async function authCall(fn, envObj) {
    const reqs = [];
    const w = {
      localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
      fetch: (url, o) => { reqs.push({ url, o }); return Promise.resolve({ ok: true, status: 200, json: async () => ({}) }); },
      console: { log() {}, warn() {}, error() {}, info() {} }, setTimeout, clearTimeout, AbortController, URLSearchParams,
      atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      FL_SUPABASE: { url: 'https://auth.rivergate.test', anon: 'anon-test-key' }, FL_MAGIC_LINK_ENABLED: true,
      addEventListener() {}, dispatchEvent() {}, CustomEvent: function (t) { this.type = t; },
      location: { origin: 'http://localhost:3000', href: 'http://localhost:3000/', pathname: '/', search: '', hash: '', reload() {} },
      history: { replaceState() {} },
    };
    if (envObj !== undefined) w.FL_ENV = envObj;
    w.window = w; w.top = w; w.self = w;
    vm.createContext(w);
    vm.runInContext(AUTH_SRC, w, { filename: 'shared/fl-auth.js' });
    await w.flAuth[fn]('pat@rivergate.test');
    return reqs.length ? redirectOf(reqs[0].url) : null;
  }
  eq(await authCall('requestPasswordReset', { redirectSuffix: '?env=staging' }), 'http://localhost:3000/reset-password/?env=staging',
    'requestPasswordReset carries the copy');
  eq(await authCall('requestMagicLink', { redirectSuffix: '?env=staging' }), 'http://localhost:3000/?env=staging',
    'requestMagicLink carries the copy');
  eq(await authCall('requestPasswordReset'), 'http://localhost:3000/reset-password/', 'no FL_ENV: reset redirect unchanged');
  eq(await authCall('requestMagicLink'), 'http://localhost:3000/', 'no FL_ENV: magic-link redirect unchanged');
  eq(await authCall('requestPasswordReset', { redirectSuffix: '' }), 'http://localhost:3000/reset-password/', 'production suffix: unchanged');
  eq(await authCall('requestPasswordReset', { redirectSuffix: '?env=staging&next=https://evil.example' }),
    'http://localhost:3000/reset-password/', 'a malformed suffix is ignored');
  eq(await authCall('requestMagicLink', { redirectSuffix: 42 }), 'http://localhost:3000/', 'a non-string suffix is ignored');

  section('5. env.js says plainly which pages follow it');
  {
    // W6-09 may load it as 'config/env.js', './config/env.js' or '/config/env.js', with or without ?v= or #.
    const isEnvJs = (src) => typeof src === 'string' && src.split(/[?#]/)[0].replace(/^\.?\//, '') === 'config/env.js';
    ok(isEnvJs('config/env.js') && isEnvJs('./config/env.js') && isEnvJs('/config/env.js') && isEnvJs('config/env.js?v=7')
      && isEnvJs('./config/env.js?v=7#x'), 'the W6-09 check knows every spelling of config/env.js');
    ok(!isEnvJs('shared/config/env.js') && !isEnvJs('config/env.json') && !isEnvJs('../config/env.js') && !isEnvJs(null),
      'the W6-09 check does not match other files');
    const idxLoads = scriptBlocks(read('index.html')).some((b) => isEnvJs(b.src));
    const header = ENV_SRC.slice(0, ENV_SRC.indexOf('*/'));
    if (!idxLoads) {
      ok(/ONLY account\/, onboarding\/ and reset-password\/ load this file/.test(header), 'the header names the three pages that follow ?env=');
      ok(/still talk\s+to PRODUCTION until W6-09/.test(header), 'the header says the main board still talks to production until W6-09');
    } else {
      ok(true, 'index.html loads config/env.js (W6-09 landed)');
      ok(!/ONLY account\//.test(header) && !/still talk\s+to PRODUCTION until/.test(header),
        'the header no longer says the main board or the layer pages still talk to production');
      ok(/Which pages follow it today: every page of the board\./.test(header), 'the header says every page follows it now');
    }
  }

  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('CRASH: ' + (e && e.stack || e)); process.exit(1); });
