// Foundation Layer Command Center — Service Worker
// Platform v1 (tile-home). Offline shell: precache the core, the registry, the shared helpers and
// the drill-ins. Same-origin GETs only; the FL API, the agent and Supabase are cross-origin and are
// never touched here (they always go to the network).
//
// How each request is answered (W1-13):
//   config/ and data/  -> NETWORK FIRST. The registry and the snapshots change between deploys; a
//                         fresh copy wins whenever the network answers, the cached one only offline.
//   layers/            -> STALE-WHILE-REVALIDATE. A drill-in opens at once from the cache and the
//                         newer copy is fetched in the background for the next open.
//   page loads         -> NETWORK FIRST (the shell itself), the cached shell when offline.
//   everything else    -> CACHE FIRST on the exact URL (a ?v= token names exact bytes), then the
//                         network.
// Every cache lookup that falls back (offline, or a first visit after a version bump) matches with
// ignoreSearch, so the precached './shared/fl-api.js' answers a page asking for
// 'shared/fl-api.js?v=20261128a' when there is no network. Each path keeps ONE cached copy: a newer
// response replaces every older ?v= variant of the same path.

const CACHE_NAME = 'tcc-tilehome-live-20270101c';   // W1-13: routing rewrite + shared/*.js precache — was 20261128a

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './agents.js',
  './artifact.css',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  // registry
  './config/tenant.json',
  './config/layers.json',
  './config/env.js',          // W6-01: picks production/staging/local; every page loads it first
  // committed data snapshots (present today)
  './data/REVENTURE_LATEST.json',
  './data/CENSUS_VACANCY_LATEST.json',
  // shared helpers every tile loads (precached bare; the pages ask for them with ?v=)
  './shared/docdrop.js',
  './shared/fl-access.js',
  './shared/fl-api.js',
  './shared/fl-api-banking.js',
  './shared/fl-api-billing.js',
  './shared/fl-api-calendar.js',
  './shared/fl-api-compliance.js',
  './shared/fl-api-deals.js',
  './shared/fl-api-financials.js',
  './shared/fl-api-feedback.js',
  './shared/fl-api-goals.js',
  './shared/fl-api-investor.js',
  './shared/fl-api-legal.js',
  './shared/fl-api-overview.js',
  './shared/fl-api-market.js',
  './shared/fl-api-payables.js',
  './shared/fl-api-plans.js',
  './shared/fl-api-portfolio.js',
  './shared/fl-api-punch.js',
  './shared/fl-api-reno.js',
  './shared/fl-approvals.js',
  './shared/fl-auth.js',
  './shared/fl-bank-panel.js',
  './shared/fl-brief-router.js',
  './shared/fl-calendar-logic.js',
  './shared/fl-coach-companion.js',
  './shared/fl-deals-list.js',
  './shared/fl-dialog.js',
  './shared/fl-home-market.js',
  './shared/fl-labels.js',
  './shared/fl-lender-packet.js',
  './shared/fl-linked-docs.js',
  './shared/fl-records-tile.js',
  './shared/fl-rent-import.js',
  './shared/fl-rent-roll.js',
  './shared/fl-scope-select.js',
  './shared/fl-shell.js',
  './shared/fl-state.js',
  './shared/fl-theme.js',
  './shared/fl-text-tars.js',
  './shared/fl-save-doc.js',
  './shared/fl-tile-settings.js',
  './shared/ingest.js',
  './shared/jurisdiction.js',
  './shared/quinn.js',
  // drill-ins (each layer's standalone artifact page)
  './layers/financials/artifact/index.html',
  './layers/deal-analyzer/artifact/index.html',
  './layers/document-navigator/artifact/index.html',
  './layers/deal-screener/artifact/index.html',
  './layers/punch-list/artifact/index.html',
  './layers/rent-roll/artifact/index.html',
  './layers/inbox/artifact/index.html',
  './layers/lender-packet/artifact/index.html',
  './layers/vendors-payables/artifact/index.html',
  './layers/build-renovate/artifact/index.html',
  './layers/maintenance/artifact/index.html',
  './layers/website-it/artifact/index.html',
  './layers/social-accounts/artifact/index.html',
  './layers/team-access/artifact/index.html',
  './layers/plans-billing/artifact/index.html',
  './layers/investor-reporting/artifact/index.html',
  './layers/construction-files/artifact/index.html',
  './layers/sensitive-documents/artifact/index.html',
  './layers/tenant-portal/artifact/index.html',
  './layers/system/artifact/index.html',
  './layers/capital-rules/artifact/index.html',
  './layers/employees/artifact/index.html',          // W3-08: the Employees drill-in (approvals inbox)
  './layers/rent-roll/artifact/import.html',          // W5-12: the rent-export import page
  './layers/deal-finder/artifact/index.html',
  './layers/payroll/artifact/index.html',            // W5-14: Payroll & Checks
  // W6-INT item 7: every other drill-in config/layers.json opens (tests/w6_int_registry.test.js keeps this complete)
  './layers/accounts-banking/artifact/index.html',
  './layers/business-plan/artifact/index.html',
  './layers/calendar/artifact/index.html',
  './layers/compliance/artifact/index.html',
  './layers/connections/artifact/index.html',
  './layers/entities/artifact/index.html',
  './layers/feedback/artifact/index.html',
  './layers/goals-growth/artifact/index.html',
  './layers/insurance/artifact/index.html',
  './layers/learn-coach/artifact/index.html',
  './layers/legal/artifact/index.html',
  './layers/loans-lenders/artifact/index.html',
  './layers/market-info/artifact/index.html',
  './layers/personal-information/artifact/index.html',
  './layers/portfolio-facts/artifact/index.html',
  './layers/property-file/artifact/index.html',
  './layers/recurring/artifact/index.html',
  './layers/reserves-capex/artifact/index.html',
  './layers/resources/artifact/index.html',
  './layers/sell-exit/artifact/index.html',
  './layers/sign/artifact/index.html',
  './layers/system-requirements/artifact/index.html',
  './layers/taxes/artifact/index.html',
  './layers/tenant-screening/artifact/index.html',
  './layers/vendors-professionals/artifact/index.html',
  './layers/watchlist/artifact/index.html',
  './layers/market-catalog/artifact/index.html',     // opened by app.js (Information Tiles), not the registry
  // the page scripts those drill-ins load from their own folder (a page is no use offline without them)
  './layers/document-navigator/artifact/navigator.js',
  './layers/maintenance/artifact/wo-logic.js',
  './layers/maintenance/artifact/maintenance.js',
  './layers/construction-files/artifact/construction.js',
  './layers/sensitive-documents/artifact/sensitive.js',
  './layers/employees/artifact/people.js',            // W4-12: the People section
  './layers/deal-finder/artifact/candidates.js',      // W5-13: the listing candidates card
  './layers/payroll/artifact/payroll-api.js',         // W5-14
  './layers/payroll/artifact/payroll-print.js',
  './layers/payroll/artifact/payroll.js',
  './layers/learn-coach/artifact/roadmap.js',         // W6-INT item 7
  './layers/recurring/artifact/recurring-logic.js',
  './layers/recurring/artifact/recurring-occurrences.js'
];

const ANY_VERSION = { ignoreSearch: true };

// The site's own base path ('/' on the custom domain, '/<repo>/' on a project page).
function basePath() { return new URL('./', self.location.href).pathname; }

// Which strategy answers this request. Pure: (url string, request mode) -> name.
function strategyFor(url, mode) {
  const u = new URL(url);
  const base = basePath();
  const rel = u.pathname.indexOf(base) === 0 ? u.pathname.slice(base.length) : u.pathname.replace(/^\//, '');
  if (rel.indexOf('config/') === 0 || rel.indexOf('data/') === 0) return 'network-first';
  if (rel.indexOf('layers/') === 0) return 'stale-while-revalidate';
  if (mode === 'navigate') return 'network-first';
  return 'cache-first';
}

function cacheable(res) {
  return !!(res && res.ok && !res.redirected && (res.type === 'basic' || res.type === 'default'));
}

// Store a fresh response as the one copy of its path (older ?v= variants go first).
function store(req, res) {
  if (!cacheable(res)) return Promise.resolve();
  const copy = res.clone();
  return caches.open(CACHE_NAME)
    .then(cache => cache.delete(req, ANY_VERSION).then(() => cache.put(req, copy)))
    .catch(() => {});
}

function anyVersion(req) { return caches.match(req, ANY_VERSION); }

function networkFirst(req) {
  return fetch(req).then(res => {
    if (!cacheable(res)) return anyVersion(req).then(c => c || res);
    return store(req, res).then(() => res);
  }, () => anyVersion(req).then(c => c || Response.error()));
}

function staleWhileRevalidate(req, waitUntil) {
  return anyVersion(req).then(cached => {
    const refresh = fetch(req).then(res => store(req, res).then(() => res), () => null);
    if (cached) { if (waitUntil) waitUntil(refresh); return cached; }
    return refresh.then(res => res || Response.error());
  });
}

function cacheFirst(req) {
  return caches.match(req).then(exact => exact || fetch(req).then(res => {
    if (!cacheable(res)) return anyVersion(req).then(c => c || res);
    return store(req, res).then(() => res);
  }, () => anyVersion(req).then(c => c || Response.error())));
}

function respond(req, waitUntil) {
  const s = strategyFor(req.url, req.mode);
  if (s === 'network-first') return networkFirst(req);
  if (s === 'stale-while-revalidate') return staleWhileRevalidate(req, waitUntil);
  return cacheFirst(req);
}

self.addEventListener('install', event => {
  event.waitUntil(
    // addAll is atomic; use individual puts so one missing optional asset can't
    // abort the whole precache.
    caches.open(CACHE_NAME).then(cache => Promise.all(
      // cache: 'reload' — fetch past the browser's HTTP cache, so a bump within GitHub Pages' max-age window
      // never precaches the PREVIOUS bytes under the new cache name
      ASSETS.map(url => cache.add(new Request(url, { cache: 'reload' })).catch(() => {}))
    ))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  // Only handle same-origin GET; everything else (FL API cross-origin, POST) → network.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(respond(req, p => event.waitUntil(p)));
});

// Node tests load this file in a sandbox and read the routing from here; a browser never sets it.
if (typeof self.__SW_TEST__ === 'object' && self.__SW_TEST__) {
  self.__SW_TEST__.exports = { CACHE_NAME, ASSETS, strategyFor, respond };
}
