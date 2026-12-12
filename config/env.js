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
   {name, configured, apiBase, agentBase, supabaseUrl, boardHost}. When the chosen copy differs from
   the last one this browser used (localStorage 'fl_env_last'), the sign-in keys are removed so a
   token from one copy is never sent to another. Off production a small, non-interactive notice
   (#fl-env-banner, role=status) says which copy this is.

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
    // The owner creates the staging project; its URL and publishable key go here on the owner's word.
    staging: {
      supabaseUrl: '',
      anon: '',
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

  window.FL_SUPABASE = { url: supabaseUrl, anon: anon };
  window.FL_API_BASE = apiBase;
  window.FL_AGENT_BASE = agentBase;
  window.FL_ENV = {
    name: name,
    configured: configured,
    apiBase: apiBase,
    agentBase: agentBase,
    supabaseUrl: supabaseUrl,
    boardHost: name === 'production' ? PROD_BOARD_HOST : host
  };

  // A token from one copy must never be sent to another. A browser with no record has only ever
  // used production (the only copy before this file), so its sign-in is kept.
  var last = localGet(LAST_KEY) || 'production';
  if (last !== name) {
    for (var i = 0; i < TOKEN_KEYS.length; i++) localDel(TOKEN_KEYS[i]);
  }
  localSet(LAST_KEY, name);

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
