'use strict';
/* W1-13 — the service worker answers offline and never pins a stale registry.
   Plain node, no dependencies: sw.js runs inside a fake service-worker scope with a fake Cache
   Storage (that honours ignoreSearch) and a fake network that can be switched off. Run:
     node tests/w113_sw.test.js   (exit code 1 on failure)

   What it proves:
     routing      config/ and data/ are network first, layers/ stale-while-revalidate, page loads
                  network first, every other asset cache first
     precache     every shared/*.js file in the repo is in the precache list, and every listed
                  file exists on disk; CACHE_NAME moved off the 20261128a value
     offline      a page asking for shared/fl-api.js?v=... gets the precached bare copy with no
                  network (ignoreSearch); a cached layers.json answers offline; nothing cached and
                  no network -> a network error, never a made-up body
     freshness    online, layers.json comes from the network even when a copy is cached, and the
                  cache is refreshed; a drill-in is served from cache at once and refreshed behind
     one copy     a newer ?v= response replaces the older variant of the same path
     scope        cross-origin and POST requests are left to the browser (no respondWith) */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));

const ORIGIN = 'https://board.example.test';

function stripSearch(u) { const x = new URL(u); x.search = ''; return x.href; }

class FakeCache {
  constructor() { this.m = new Map(); }            // full url -> Response
  _url(r) { return typeof r === 'string' ? new URL(r, ORIGIN + '/').href : r.url; }
  async match(r, opts) {
    const u = this._url(r);
    if (this.m.has(u)) return this.m.get(u).clone();
    if (opts && opts.ignoreSearch) {
      for (const [k, v] of this.m) if (stripSearch(k) === stripSearch(u)) return v.clone();
    }
    return undefined;
  }
  async put(r, res) { this.m.set(this._url(r), res); }
  async add(r) {
    const res = await world.fetch(r);
    if (!res.ok) throw new Error('add failed');
    this.m.set(this._url(r), res);
  }
  async delete(r, opts) {
    const u = this._url(r); let hit = false;
    for (const k of Array.from(this.m.keys())) {
      if (k === u || (opts && opts.ignoreSearch && stripSearch(k) === stripSearch(u))) { this.m.delete(k); hit = true; }
    }
    return hit;
  }
  urls() { return Array.from(this.m.keys()).sort(); }
}

let world;
function makeWorld() {
  const stores = new Map();
  const listeners = {};
  const w = {
    online: true,
    files: {},            // path (no search) -> body served by the "network"
    fetched: [],
    stores: stores,
  };
  w.fetch = async function (req) {
    const url = typeof req === 'string' ? new URL(req, ORIGIN + '/').href : req.url;
    w.fetched.push(url);
    if (!w.online) throw new TypeError('Failed to fetch');
    const p = new URL(url).pathname;
    if (!(p in w.files)) return new Response('missing', { status: 404 });
    return new Response(w.files[p], { status: 200 });
  };
  const caches = {
    async open(n) { if (!stores.has(n)) stores.set(n, new FakeCache()); return stores.get(n); },
    async keys() { return Array.from(stores.keys()); },
    async delete(n) { return stores.delete(n); },
    async match(r, opts) {
      for (const c of stores.values()) { const hit = await c.match(r, opts); if (hit) return hit; }
      return undefined;
    },
  };
  const self = {
    location: new URL(ORIGIN + '/sw.js'),
    addEventListener(t, fn) { listeners[t] = fn; },
    skipWaiting() {}, clients: { claim() {} },
    __SW_TEST__: {},
  };
  // the page-relative Request a browser builds inside the worker ('./x' resolves against sw.js)
  function SWRequest(u, o) {
    return { url: new URL(u, ORIGIN + '/sw.js').href, method: 'GET', mode: 'cors', cache: (o || {}).cache };
  }
  const sandbox = {
    self: self, caches: caches, fetch: w.fetch, URL: URL, Request: SWRequest, Response: Response,
    Promise: Promise, console: console,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'sw.js' });
  w.sw = self.__SW_TEST__.exports;
  w.listeners = listeners;
  w.caches = caches;
  world = w;
  return w;
}

// Dispatch a fetch event the way a browser would; returns the Response, or null if the SW let the
// request go to the network (no respondWith).
async function dispatch(w, url, opts) {
  opts = opts || {};
  const req = new Request(new URL(url, ORIGIN + '/').href, { method: opts.method || 'GET' });
  const ev = {
    request: { url: req.url, method: req.method, mode: opts.mode || 'cors', clone: () => req.clone() },
    responded: null, extended: [],
    respondWith(p) { this.responded = p; },
    waitUntil(p) { this.extended.push(p); },
  };
  w.listeners.fetch(ev);
  if (!ev.responded) return null;
  const res = await ev.responded;
  await Promise.all(ev.extended);
  await tick();
  return res;
}

async function install(w) {
  const ev = { p: [], waitUntil(p) { this.p.push(p); } };
  w.listeners.install(ev);
  await Promise.all(ev.p);
}

function seedFiles(w) {
  w.files['/config/layers.json'] = '{"v":"net-1"}';
  w.files['/config/tenant.json'] = '{}';
  w.files['/index.html'] = '<p>shell</p>';
  w.files['/'] = '<p>shell</p>';
  w.files['/shared/fl-api.js'] = '/* api v1 */';
  w.files['/shared/fl-auth.js'] = '/* auth v1 */';
  w.files['/layers/financials/artifact/index.html'] = '<p>fin v1</p>';
  w.files['/styles.css'] = 'body{}';
}

(async function main() {
  // ── routing ─────────────────────────────────────────────
  section('routing');
  {
    const w = makeWorld();
    const s = w.sw.strategyFor;
    eq(s(ORIGIN + '/config/layers.json', 'cors'), 'network-first', 'config/ is network first');
    eq(s(ORIGIN + '/config/layers.json?x=1', 'cors'), 'network-first', 'config/ with a query is network first');
    eq(s(ORIGIN + '/data/STUB_TILE_SETTINGS.json', 'cors'), 'network-first', 'data/ is network first');
    eq(s(ORIGIN + '/layers/financials/artifact/index.html', 'navigate'), 'stale-while-revalidate',
      'a drill-in page is stale-while-revalidate');
    eq(s(ORIGIN + '/layers/x/learning/EMPLOYEE.md', 'cors'), 'stale-while-revalidate', 'anything under layers/ is SWR');
    eq(s(ORIGIN + '/', 'navigate'), 'network-first', 'the shell page load is network first');
    eq(s(ORIGIN + '/shared/fl-api.js?v=20261128a', 'no-cors'), 'cache-first', 'a versioned helper is cache first');
    eq(s(ORIGIN + '/styles.css', 'no-cors'), 'cache-first', 'styles are cache first');
    eq(s(ORIGIN + '/shared/configure.js', 'no-cors'), 'cache-first', 'only a leading config/ counts');
  }

  // ── precache list ───────────────────────────────────────
  section('precache list');
  {
    const w = makeWorld();
    const shared = fs.readdirSync(path.join(ROOT, 'shared')).filter(f => /\.js$/.test(f));
    ok(shared.length > 0, 'the repo has shared helpers');
    shared.forEach(f => ok(w.sw.ASSETS.indexOf('./shared/' + f) >= 0, 'precache lists shared/' + f));
    w.sw.ASSETS.forEach(a => {
      const rel = a === './' ? 'index.html' : a.replace(/^\.\//, '');
      ok(fs.existsSync(path.join(ROOT, rel)), 'precached file exists on disk: ' + a);
    });
    ok(w.sw.CACHE_NAME !== 'tcc-tilehome-live-20261128a', 'CACHE_NAME was bumped');
    ok(/^tcc-tilehome-live-\d{8}[a-z]$/.test(w.sw.CACHE_NAME), 'CACHE_NAME keeps its shape');
  }

  // ── offline after install ──────────────────────────────
  section('offline after install');
  {
    const w = makeWorld(); seedFiles(w);
    await install(w);
    w.online = false;
    const api = await dispatch(w, '/shared/fl-api.js?v=20261128a', { mode: 'no-cors' });
    ok(api && api.ok, 'versioned helper answers offline from the bare precached copy');
    eq(api && await api.text(), '/* api v1 */', 'offline helper body is the precached one');
    const reg = await dispatch(w, '/config/layers.json');
    eq(reg && await reg.text(), '{"v":"net-1"}', 'registry answers offline from cache');
    const shell = await dispatch(w, '/', { mode: 'navigate' });
    eq(shell && await shell.text(), '<p>shell</p>', 'the shell opens offline');
    const fin = await dispatch(w, '/layers/financials/artifact/index.html', { mode: 'navigate' });
    eq(fin && await fin.text(), '<p>fin v1</p>', 'a drill-in opens offline');
    const none = await dispatch(w, '/data/NOT_CACHED.json');
    eq(none && none.type, 'error', 'nothing cached + no network -> a network error, not a made-up body');
  }

  // ── freshness online ───────────────────────────────────
  section('freshness online');
  {
    const w = makeWorld(); seedFiles(w);
    await install(w);
    w.files['/config/layers.json'] = '{"v":"net-2"}';
    const reg = await dispatch(w, '/config/layers.json');
    eq(reg && await reg.text(), '{"v":"net-2"}', 'online registry comes from the network, not the cached copy');
    w.online = false;
    const reg2 = await dispatch(w, '/config/layers.json');
    eq(reg2 && await reg2.text(), '{"v":"net-2"}', 'the network copy replaced the cached one');
    w.online = true;

    w.files['/layers/financials/artifact/index.html'] = '<p>fin v2</p>';
    const fin = await dispatch(w, '/layers/financials/artifact/index.html', { mode: 'navigate' });
    eq(fin && await fin.text(), '<p>fin v1</p>', 'SWR serves the cached drill-in at once');
    const fin2 = await dispatch(w, '/layers/financials/artifact/index.html', { mode: 'navigate' });
    eq(fin2 && await fin2.text(), '<p>fin v2</p>', 'SWR refreshed the drill-in in the background');

    // a page load is network first: a new shell shows when online
    w.files['/'] = '<p>shell v2</p>';
    const shell = await dispatch(w, '/', { mode: 'navigate' });
    eq(shell && await shell.text(), '<p>shell v2</p>', 'online page load gets the new shell');

    // a 404 from the network does not overwrite a good cached copy
    delete w.files['/config/layers.json'];
    const reg3 = await dispatch(w, '/config/layers.json');
    eq(reg3 && await reg3.text(), '{"v":"net-2"}', 'a 404 falls back to the cached registry');
  }

  // ── one copy per path ──────────────────────────────────
  section('one copy per path');
  {
    const w = makeWorld(); seedFiles(w);
    await install(w);
    const before = await dispatch(w, '/shared/fl-api.js?v=20261128a', { mode: 'no-cors' });
    eq(before && await before.text(), '/* api v1 */', 'first versioned request fetched from network');
    w.files['/shared/fl-api.js'] = '/* api v2 */';
    const next = await dispatch(w, '/shared/fl-api.js?v=20261202a', { mode: 'no-cors' });
    eq(next && await next.text(), '/* api v2 */', 'a new ?v= token misses the exact match and fetches');
    const cache = w.stores.get(w.sw.CACHE_NAME);
    const variants = cache.urls().filter(u => u.indexOf('/shared/fl-api.js') >= 0);
    eq(variants.length, 1, 'only one cached copy of shared/fl-api.js remains');
    eq(variants[0], ORIGIN + '/shared/fl-api.js?v=20261202a', 'the kept copy is the newest');
    const fetchedBefore = w.fetched.length;
    const again = await dispatch(w, '/shared/fl-api.js?v=20261202a', { mode: 'no-cors' });
    eq(again && await again.text(), '/* api v2 */', 'same token again is served');
    eq(w.fetched.length, fetchedBefore, 'same token again comes from cache (no network call)');
  }

  // ── scope ──────────────────────────────────────────────
  section('scope');
  {
    const w = makeWorld(); seedFiles(w);
    eq(await dispatch(w, 'https://api.example.test/api/entitlements'), null, 'cross-origin is left to the browser');
    eq(await dispatch(w, '/config/layers.json', { method: 'POST' }), null, 'POST is left to the browser');
  }

  // ── activate drops old caches ──────────────────────────
  section('activate');
  {
    const w = makeWorld();
    await w.caches.open('tcc-tilehome-live-20261128a');
    await w.caches.open(w.sw.CACHE_NAME);
    const ev = { p: [], waitUntil(p) { this.p.push(p); } };
    w.listeners.activate(ev); await Promise.all(ev.p);
    const keys = await w.caches.keys();
    eq(JSON.stringify(keys), JSON.stringify([w.sw.CACHE_NAME]), 'activate deletes the old cache');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log('CRASH: ' + (e && e.stack || e)); process.exit(1); });
