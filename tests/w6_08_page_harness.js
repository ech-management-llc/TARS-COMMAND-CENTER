'use strict';
/* tests/w6_08_page_harness.js — runs a whole tile page (its shared files and its inline scripts, in page order)
   against the mini DOM with a fake API, for the W6-08 layer sweep tests. Run on its own it checks itself.

   runPage(rel, opts) -> { doc, win, calls, posts, errors, settle, dispatch, $ }
     opts.routes    { 'GET /api/x': answer | (method, path, body) => answer }   answer = { status, data } (ok from
                    the status); the query string is ignored when matching; '*' catches the rest; else 404
     opts.authed    (default true) whether a session token exists
     opts.hostname  location.hostname (default 'board.test'; the origin stays https://board.test)
     opts.host      location.host, when it carries a port (default: the hostname)
     opts.env       a window.FL_ENV to set before the page runs (config/env.js is not run: it would pick
                    production for this made-up host)
   The real shared/fl-api.js runs against a fake fetch (FL_API_BASE = https://api.board.test, a made-up
   token in localStorage unless opts.authed is false). Skipped: config/env.js (above), shared/fl-auth.js and
   shared/fl-tile-settings.js (a no-op FLSettings stands in).
   PAYLOAD is the made-up markup used to prove a tile escapes what the server sends.
   Made-up data only; no network. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, CustomEvent } = require('./mini_dom');
const H = require('./_html_scan');

const ROOT = path.join(__dirname, '..');
const ORIGIN = 'https://board.test';
const PAYLOAD = '"\'><img src=x onerror=alert(1)>';
const SKIP = ['config/env.js', 'shared/fl-auth.js', 'shared/fl-tile-settings.js'];
const API = 'https://api.board.test', AGENT = 'https://agent.board.test';

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function memStore() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
    key: (i) => { const ks = Array.from(m.keys()); return i < ks.length ? ks[i] : null; }, get length() { return m.size; }, clear: () => m.clear() };
}
function bodyOf(html) {
  const lower = html.toLowerCase();
  const b = lower.indexOf('<body');
  const s = b < 0 ? 0 : html.indexOf('>', b) + 1;
  const e = lower.lastIndexOf('</body');
  return H.stripScripts(html.slice(s, e < 0 ? html.length : e));
}
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 20); i++) await tick(); }

// Replace every string in a fixture with PAYLOAD, except the keys the tile matches on (ids, codes, dates, enums).
function poison(v, keep) {
  keep = keep || /^(id|.*_id|code|.*_code|.*date.*|.*_at|status|kind|type|role|section|.*_on|as_of|week_of|due|year|state)$/;
  if (Array.isArray(v)) return v.map((x) => poison(x, keep));
  if (v && typeof v === 'object') { const o = {}; Object.keys(v).forEach((k) => { o[k] = (typeof v[k] === 'string' && keep.test(k)) ? v[k] : poison(v[k], keep); }); return o; }
  return typeof v === 'string' ? PAYLOAD : v;
}

// A server where every answer is made of PAYLOAD: a list answers two rows; any field a tile reads is PAYLOAD,
// except plural-looking fields (a nested list), is_/has_/can_ fields (true) and number-looking fields (5).
// Deterministic, so a test can count on it. '*' route: poisonRoutes().
function anyValue(depth, isRow) {
  const target = isRow ? {} : [anyValue(depth + 1, true), anyValue(depth + 1, true)];
  return new Proxy(target, {
    get(t, k) {
      if (typeof k === 'symbol' || k in t) return Reflect.get(t, k);
      if (k === 'then' || k === 'toJSON' || k === 'constructor') return undefined;
      if (depth < 3 && /(s|items|rows|list|data|results|entries)$/i.test(k) && !/(status|address|class|access|is|has)$/i.test(k)) return anyValue(depth + 1, false);
      if (/^(is_|has_|can_)/.test(k)) return true;
      if (/(amount|count|total|pct|value|price|rent|balance|doors|units|year|cents|day)$/i.test(k)) return 5;
      return PAYLOAD;
    },
    has() { return true; },
  });
}
function poisonRoutes(extra) {
  return Object.assign({ '*': (m, p) => ({ status: 200, data: (m !== 'GET' || /tile-state|status|\/me$|settings|scoped|registry/.test(p)) ? anyValue(1, true) : anyValue(0, false) }) }, extra || {});
}

function runPage(rel, opts) {
  opts = opts || {};
  const html = read(rel);
  const doc = createDocument(bodyOf(html));
  const calls = [], posts = [], errors = [], listeners = {};
  const routes = opts.routes || {};
  const win = {
    document: doc, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, setImmediate, Promise, URL,
    URLSearchParams, Object, Array, String, Number, Boolean, Date, JSON, Math, RegExp, Error, TypeError, Map, Set, isNaN, isFinite,
    parseInt, parseFloat, encodeURIComponent, decodeURIComponent, navigator: { userAgent: 'node' },
    location: { origin: ORIGIN, protocol: 'https:', hostname: opts.hostname || 'board.test', host: opts.host || opts.hostname || 'board.test',
      href: ORIGIN + '/' + rel, pathname: '/' + rel, search: '', hash: '', reload() {} },
    localStorage: memStore(), sessionStorage: memStore(),
    confirm: () => true, alert: () => {}, prompt: () => null, open: () => null, scrollTo: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false, addListener() {}, addEventListener() {} }),
    requestAnimationFrame: (f) => setImmediate(f), Event, CustomEvent,
    addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); },
    removeEventListener(t, f) { listeners[t] = (listeners[t] || []).filter((x) => x !== f); },
    dispatchEvent(ev) { this._fire(ev); return true; },
    _fire(ev) { (listeners[ev.type] || []).slice().forEach((f) => { try { f.call(win, ev); } catch (e) { errors.push(ev.type + ' listener: ' + e.message); } }); },   // events bubble here from the document
    FLSettings: { mount() {}, effective: () => ({}) },
    FLTextTars: { mount(el) { el.innerHTML = '<div class="tt-card">setup card</div>'; } },
  };
  if (opts.env) win.FL_ENV = opts.env;
  win.window = win; win.self = win; win.top = { postMessage() {} }; win.globalThis = win;
  win.parent = { postMessage(msg, origin) { posts.push({ msg, origin }); } };   // the tile sits in the board's iframe
  doc._window = win;
  doc.defaultView = win;
  // The real shared/fl-api.js runs; only fetch is fake. A route answers { status, data }.
  win.FL_API_BASE = API; win.FL_AGENT_BASE = AGENT;
  if (opts.authed !== false) win.localStorage.setItem('fl_auth_token', 'tok-made-up');
  win.fetch = function (url, init) {
    const u = new URL(String(url), win.location.href);   // a relative fetch (shared/jurisdiction.js) resolves against the page
    const method = (init && init.method) || 'GET';
    const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : (init && init.body) || null;
    const p = u.pathname + u.search;
    calls.push({ method, path: p, body, origin: u.origin });
    const key = method + ' ' + u.pathname;
    let a = routes[key];
    if (typeof a === 'function') a = a(method, p, body);
    if (!a && typeof routes['*'] === 'function') a = routes['*'](method, p, body);
    a = a || { status: 404, data: { detail: 'Not Found' } };
    const status = a.status == null ? 200 : a.status;
    const data = a.data === undefined ? null : a.data;
    return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(data), text: () => Promise.resolve(JSON.stringify(data)) });
  };
  vm.createContext(win);
  const dir = path.posix.dirname(rel);
  for (const b of H.scriptBlocks(html)) {
    let code, name;
    if (b.src !== null) {
      const target = path.posix.normalize(path.posix.join(dir, b.src.split('?')[0].trim()));
      if (SKIP.indexOf(target) >= 0) continue;
      code = read(target); name = target;
    } else { code = b.body; name = rel + ' (inline)'; }
    try { vm.runInContext(code, win, { filename: name }); } catch (e) { errors.push(name + ': ' + (e && e.message)); }
  }
  function dispatch(type, ev) { (listeners[type] || []).slice().forEach((f) => { try { f(ev); } catch (e) { errors.push(type + ' listener: ' + e.message); } }); }
  return { doc, win, calls, posts, errors, settle, dispatch, html, $: (id) => doc.getElementById(id) };
}

// Every element named `tag` anywhere in the tile (an <img> means server text became markup).
function count(doc, tag) { return doc.querySelectorAll(tag).length; }
function text(doc) { return doc.body.textContent.replace(/\s+/g, ' '); }
// The words a person can see: elements that are hidden (display:none or the hidden attribute) are left out.
function shownText(node) {
  if (!node) return '';
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return '';
  if (node.nodeType === 1) {
    const tag = String(node.tagName || '').toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'template') return '';
    if (node.hasAttribute && node.hasAttribute('hidden')) return '';
    if (node.style && String(node.style.display).trim() === 'none') return '';
  }
  let out = '';
  for (const c of Array.from(node.childNodes || [])) out += shownText(c) + ' ';
  return out.replace(/\s+/g, ' ');
}

module.exports = { runPage, settle, poison, poisonRoutes, count, text, shownText, read, PAYLOAD, ORIGIN };

if (require.main === module) {
  (async () => {
    let failed = 0;
    const ok = (c, m) => { if (!c) { failed++; console.log('  FAIL: ' + m); } };
    // the harness can fail: markup from the server that is not escaped becomes an element here
    const d = createDocument('<div id="x"></div>');
    d.getElementById('x').innerHTML = PAYLOAD;
    ok(count(d, 'img') === 1, 'unescaped payload becomes an <img> in the mini DOM');
    const p = poison({ id: 'a1', name: 'n', rows: [{ label: 'l', entity_code: 'E1' }] });
    ok(p.id === 'a1' && p.name === PAYLOAD && p.rows[0].label === PAYLOAD && p.rows[0].entity_code === 'E1', 'poison keeps the matching keys');
    const t = runPage('layers/sell-exit/artifact/index.html', {});
    await settle();
    ok(t.errors.length === 0, 'a page runs: ' + t.errors.join('; '));
    ok(t.posts.some((x) => x.msg && x.msg.type === 'tcc:viewcfg:request'), 'its posts are recorded');
    console.log(failed ? failed + ' failed' : 'page harness ok');
    process.exit(failed ? 1 : 0);
  })();
}
