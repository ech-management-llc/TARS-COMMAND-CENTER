/* ════════════════════════════════════════════════════════════════
   config/env.js — which Foundation Layer copy this board talks to (W6-01).

   One table, three copies: production (the live service), staging (a separate copy for trying things
   with fictitious data, switched on by the owner) and local (a developer's own machine). The page picks
   one by the address it was opened from:

     - On a production address (PROD_HOSTS) it is ALWAYS production. ?env= is ignored there.
     - On a developer address (localhost, 127.0.0.1, [::1], *.localhost) ?env=staging|local|production
       chooses, and the choice is kept for the tab in sessionStorage 'fl_env' (tiles in iframes on the
       same origin share it, so they follow the board). With no ?env= the kept choice is used, else
       production. An unknown name gives production and a console warning.
     - Any other address gets production (what the board did before this file existed).

   A copy that is not set up yet (its Supabase address or public key is empty) FAILS CLOSED: every
   address becomes https://staging-not-configured.invalid, which can never resolve, and it never falls
   back to the production values.

   It sets window.FL_SUPABASE {url, anon}, window.FL_API_BASE, window.FL_AGENT_BASE and window.FL_ENV
   {name, configured, apiBase, agentBase, supabaseUrl, boardHost, redirectSuffix}. redirectSuffix is
   '?env=<copy>' on a developer address off production and '' everywhere else (always '' on a production
   host): pages append it to the redirect_to of an emailed link (password reset, magic link), so a link
   opened in a fresh tab (empty sessionStorage) lands on the same copy that sent it, not production. When the chosen copy differs from
   the last one this browser used (localStorage 'fl_env_last'), the sign-in keys are removed so a
   token from one copy is never sent to another. On a developer address two tabs can be on two
   copies at once while sharing one localStorage, so there every later read of a sign-in key also
   re-checks that 'fl_env_last' is still this tab's copy (otherwise the read finds nothing), and a
   sign-in written from such a tab first claims the browser for its copy, removing the other copy's
   keys. A tab whose copy is no longer the current one shows a notice (#fl-env-stale) asking for a
   reload. Off production a small,
   non-interactive notice (#fl-env-banner, role=status) says which copy this is.

   Which pages follow it today: every page of the board. The main board (index.html, since W6-09, in
   place of its old inline production config), account/, onboarding/, reset-password/ and every layer
   page (every layers/<id>/artifact/ page and the template, since W6-08) load this file first. A new
   page must too: tests/w6_08_sweep_rules.js checks every layer page. shared/fl-auth.js and
   shared/fl-api.js still carry production values as a fallback for a page where this file did not run;
   reset-password/ has no such fallback and fails closed to the never-resolving address instead.

   Load it as the FIRST script on a page, before shared/fl-auth.js, with no ?v= (config/ is
   network-first in sw.js). Plain ES5, no network calls, no secrets: the publishable (anon) key is
   public by design (TD-105) — row security and token checks on the server are what protect data.
   ════════════════════════════════════════════════════════════════ */
(function () {
  var ENVS = {
    production: {
      supabaseUrl: 'https://vnsbmzbnvszgsibttkot.supabase.co',
      anon: 'sb_publishable_lAyX64SeqyQz8dyA25i91w_1jp7dxaL',
      apiBase: 'https://api.foundationlayerhq.com',
      agentBase: 'https://fl-agent.fly.dev'
    },
    // A separate project with fictitious data only and sign-up off. The publishable key is public by design.
    staging: {
      supabaseUrl: 'https://fgvgxgcuiaqvhqyipifc.supabase.co',
      anon: 'sb_publishable_HjAL9DSWB_KB4Rw8gt71UQ_U3chBoyA',
      apiBase: 'https://foundation-layer-staging.fly.dev',
      agentBase: 'https://fl-agent-staging.fly.dev'
    },
    local: {
      supabaseUrl: '',   // filled below from staging: a local API signs people in against the staging project
      anon: '',
      apiBase: 'http://localhost:8000',
      agentBase: 'http://localhost:8001'
    }
  };
  ENVS.local.supabaseUrl = ENVS.staging.supabaseUrl;
  ENVS.local.anon = ENVS.staging.anon;

  var PROD_HOSTS = ['tcc.echmanagement.services', 'app.foundationlayerhq.com'];
  var PROD_BOARD_HOST = 'tcc.echmanagement.services';
  var NOT_CONFIGURED = 'https://staging-not-configured.invalid';
  var SESSION_KEY = 'fl_env';
  var LAST_KEY = 'fl_env_last';
  var TOKEN_KEYS = ['fl_auth_token', 'fl_auth_refresh', 'fl_auth_exp', 'fl_auth_email', 'fl_auth_ended'];

  var loc = window.location || {};
  var hostname = String(loc.hostname || '').toLowerCase();
  var host = String(loc.host || hostname);

  function warn(msg) {
    try { if (window.console && window.console.warn) window.console.warn('[FL env] ' + msg); } catch (e) {}
  }
  function sessGet(k) { try { return window.sessionStorage.getItem(k); } catch (e) { return null; } }
  function sessSet(k, v) { try { window.sessionStorage.setItem(k, v); } catch (e) {} }
  function sessDel(k) { try { window.sessionStorage.removeItem(k); } catch (e) {} }
  function localGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function localSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) {} }
  function localDel(k) { try { window.localStorage.removeItem(k); } catch (e) {} }

  function inList(list, v) {
    for (var i = 0; i < list.length; i++) if (list[i] === v) return true;
    return false;
  }
  function endsWith(s, tail) { return s.length >= tail.length && s.slice(s.length - tail.length) === tail; }
  function isDevHost(h) {
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' || endsWith(h, '.localhost');
  }
  function has(name) { return Object.prototype.hasOwnProperty.call(ENVS, name); }

  // ?env=... read by hand (plain ES5, no URLSearchParams needed)
  function queryEnv(search) {
    var q = String(search || '').replace(/^\?/, '');
    if (!q) return null;
    var parts = q.split('&');
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split('=');
      var k = kv[0];
      try { k = decodeURIComponent(k); } catch (e) {}
      if (k !== 'env') continue;
      var v = kv.length > 1 ? kv.slice(1).join('=') : '';
      try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e2) {}
      return String(v).toLowerCase();
    }
    return null;
  }

  function choose() {
    if (inList(PROD_HOSTS, hostname)) return 'production';
    if (!isDevHost(hostname)) return 'production';
    var asked = queryEnv(loc.search);
    if (asked !== null) {
      if (asked === 'production') { sessDel(SESSION_KEY); return 'production'; }
      if (has(asked)) { sessSet(SESSION_KEY, asked); return asked; }
      warn('unknown env "' + asked + '"; using production');
      sessDel(SESSION_KEY);
      return 'production';
    }
    var kept = sessGet(SESSION_KEY);
    if (kept && has(kept)) return kept;
    if (kept) sessDel(SESSION_KEY);
    return 'production';
  }

  var name = choose();
  var cfg = ENVS[name];
  var configured = !!(cfg.supabaseUrl && cfg.anon);
  var supabaseUrl = configured ? cfg.supabaseUrl : NOT_CONFIGURED;
  var anon = configured ? cfg.anon : '';
  var apiBase = configured ? cfg.apiBase : NOT_CONFIGURED;
  var agentBase = configured ? cfg.agentBase : NOT_CONFIGURED;
  if (!configured) warn('the ' + name + ' copy is not set up yet; every address points at ' + NOT_CONFIGURED);
  // Carried on emailed-link redirects so the copy survives a new tab. Never on a production host.
  var redirectSuffix = (isDevHost(hostname) && name !== 'production') ? '?env=' + name : '';

  window.FL_SUPABASE = { url: supabaseUrl, anon: anon };
  window.FL_API_BASE = apiBase;
  window.FL_AGENT_BASE = agentBase;
  window.FL_ENV = {
    name: name,
    configured: configured,
    apiBase: apiBase,
    agentBase: agentBase,
    supabaseUrl: supabaseUrl,
    boardHost: name === 'production' ? PROD_BOARD_HOST : host,
    redirectSuffix: redirectSuffix
  };

  // The sign-in keys: the five fl-auth.js writes, plus any supabase-js session blob
  // (sb-<ref>-auth-token), which shared/fl-api.js reads as a fallback.
  function isTokenKey(k) {
    k = String(k);
    return inList(TOKEN_KEYS, k) || (k.indexOf('sb-') === 0 && endsWith(k, '-auth-token'));
  }
  function clearTokens() {
    var doomed = TOKEN_KEYS.slice();
    try {
      var ls = window.localStorage;
      for (var i = 0; ls && i < ls.length; i++) {
        var k = ls.key(i);
        if (k && isTokenKey(k) && !inList(doomed, k)) doomed.push(k);
      }
    } catch (e) {}
    for (var j = 0; j < doomed.length; j++) localDel(doomed[j]);
  }

  // A token from one copy must never be sent to another. A browser with no record has only ever
  // used production (the only copy before this file), so its sign-in is kept.
  var last = localGet(LAST_KEY) || 'production';
  if (last !== name) clearTokens();
  localSet(LAST_KEY, name);

  // Developer addresses only (production hosts are always production, so every tab there agrees).
  // localStorage is shared by every tab on the origin but the copy is chosen per tab, so the check
  // above is re-made on every use: a sign-in key read while this browser's current copy
  // (fl_env_last) is another tab's reads as absent, and a sign-in key written from this tab first
  // claims the browser for this copy (the other copy's keys are removed before the write).
  function staleNotice() {
    var doc = window.document;
    if (!doc || !doc.body || doc.getElementById('fl-env-stale')) return;
    var el = doc.createElement('div');
    el.id = 'fl-env-stale';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('style', 'position:fixed;left:0;right:0;top:0;z-index:2147483647;' +
      'pointer-events:none;background:#7a1f00;color:#fff;font:600 12px/1.6 system-ui,sans-serif;' +
      'text-align:center;padding:2px 8px');
    el.textContent = 'Another tab switched this browser to a different copy. Reload this page to continue.';
    doc.body.appendChild(el);
  }
  function guardStorage() {
    var ls = null;
    try { ls = window.localStorage; } catch (e) { return; }
    if (!ls || typeof Object.getPrototypeOf !== 'function') return;
    var proto = Object.getPrototypeOf(ls);
    var own = Object.prototype.hasOwnProperty;
    if (!proto || proto === Object.prototype || !own.call(proto, 'getItem') || !own.call(proto, 'setItem')) return;
    var origGet = proto.getItem;
    var origSet = proto.setItem;
    function current() { return origGet.call(ls, LAST_KEY) || 'production'; }
    proto.getItem = function (k) {
      if (this === ls && isTokenKey(k) && current() !== name) return null;
      return origGet.apply(this, arguments);
    };
    proto.setItem = function (k, v) {
      if (this === ls && isTokenKey(k) && current() !== name) {
        clearTokens();
        origSet.call(ls, LAST_KEY, name);
      }
      return origSet.apply(this, arguments);
    };
    if (window.addEventListener) {
      window.addEventListener('storage', function (ev) {
        if (ev && (ev.key === LAST_KEY || ev.key === null) && current() !== name) staleNotice();
      });
    }
  }
  if (isDevHost(hostname)) guardStorage();

  // Off production: a small notice that this is not the live service. Read-only, never clickable.
  function banner() {
    var doc = window.document;
    if (!doc || !doc.body || doc.getElementById('fl-env-banner')) return;
    var el = doc.createElement('div');
    el.id = 'fl-env-banner';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('style', 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;' +
      'pointer-events:none;background:#7a4b00;color:#fff;font:600 12px/1.6 system-ui,sans-serif;' +
      'text-align:center;padding:2px 8px;opacity:.92');
    var text = name === 'local' ? 'LOCAL' : 'STAGING COPY - fictitious data only';
    if (!configured) text += ' (not set up yet)';
    el.textContent = text;
    doc.body.appendChild(el);
  }
  if (name !== 'production') {
    var d = window.document;
    if (d && d.readyState === 'loading' && d.addEventListener) d.addEventListener('DOMContentLoaded', banner);
    else banner();
  }
})();
