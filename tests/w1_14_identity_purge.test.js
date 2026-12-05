'use strict';
/* W1-14 — identity purge: no owner-company data on the public board.
   Plain node, no dependencies. Run:  node tests/w1_14_identity_purge.test.js   (exit code 1 on failure)

   What it proves:
     1. the purge guard — the tiles, config and data files this workstream cleaned carry no
        street address, no "Town, TX" line and no phone number (structural checks, always run). The
        identifying words themselves (people, towns, bank, domain) are NOT kept in this public repo
        in any form — an earlier version kept short SHA-256 prefixes, which are trivially reversed
        by hashing every word in the repo, so they were a public list after all. The word check runs
        only when FL_PURGE_WORDS_FILE names a private file (one word per line) kept OUTSIDE this
        repo; without it the word check is reported as skipped and the structural checks still run.
        CI (NP-1): board-checks.yml writes that file from the optional repository secret FL_PURGE_WORDS
        before npm test, so CI runs the word check once the owner sets the secret (and
        tests/w1_08_ci.test.js proves the check bites and never prints a word). Known limit: the
        structural company-name checks in calendar_logic and w2_10_rent_roll ("<Name> LLC|Inc|Bank|
        Credit Union") cannot see a bare company acronym or a bank brand written without a suffix;
        only this word check catches those, so without the secret CI does not.
     2. no sample rows that create real records — the Deal Finder has no sample candidates with
        Analyze buttons, the Deal Decider has no "Load sample", and no tile fetches a sample reno
        estimate, a sample takeoff, a sample inbox or sample companies.
     3. honest empty states — the Deal Analyzer starts with no price and no guessed rent; the Lender
        Packet starts empty and cannot "send"; the Inbox has no scripted fake send; Sign has no canned
        envelopes; the Business Plan has no canned text and starts in Manual mode.
     4. Entities error state (TD-242) — the old sample fallback is gone; the banner text names what was
        observed: no answer (status 0) blames neither side, a 500 reads as a server error,
        never "unreachable"; the add form is held hidden while the list failed to load.
     5. config/tenant.json is generic — no operator name, no address chips, no default county.
     6. shared/fl-tile-settings.js — generic default owner, the demo toggle is gone, and settings saved
        under an earlier default owner name are still read for the default owner (and only for it).
     7. data/ — the sample companies and sample inbox files are deleted; permits, materials, reno
        estimates and properties carry no rows; connections carry no people and nothing "connected". */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));

const TILES = ['deal-analyzer', 'deal-finder', 'deal-screener', 'compliance', 'build-renovate', 'inbox',
  'lender-packet', 'sign', 'business-plan', 'entities',
  // wave 2a fix round (B2, PG1, PG5, PG8): the tiles that still carried first-customer rows or examples
  'sell-exit', 'taxes', 'rent-roll', 'calendar', 'accounts-banking', 'loans-lenders',
  // wave 2b fix round (RP-03): every page wave 2b added or rebuilt
  'resources', 'system', 'capital-rules', 'financials', 'feedback', 'watchlist', 'recurring', 'portfolio-facts',
  'personal-information', 'market-catalog', 'market-info', 'vendors-professionals', 'tenant-portal'];
const ART = (t) => 'layers/' + t + '/artifact/index.html';

// ── 1. purge guard ──────────────────────────────────────────────────
// Structural markers: a street address ("12 Oak St", "12 Oak · Town"), a "Town, TX" line, a phone
// number. "123 Main St" is the one allowed placeholder (input hints).
const ADDR = /\b\d{2,6}\s+(?:[NSEW]\.?\s+)?[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\s+(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd|Ct|Court|Hwy|Highway|Way|Pl|Place|Cir|Circle|Trl|Trail|Pkwy|Loop)\b\.?/g;
const CITY_ST = /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?,\s*(?:TX|Texas)\b/g;
const STREET_DOT = /\b\d{2,6}\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s*·\s*[A-Z][a-z]+/g;
const PHONE = /(?:\+1\d{10}\b|\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b)/g;
const PLACEHOLDERS = new Set(['123 Main St']);
function structuralHits(text) {
  return [].concat(text.match(ADDR) || [], text.match(CITY_ST) || [], text.match(STREET_DOT) || [], text.match(PHONE) || [])
    .filter(h => !PLACEHOLDERS.has(h.trim()));
}
// Private word list (never committed): FL_PURGE_WORDS_FILE=<path outside this repo>, one word per line.
// A line may hold more than one word (a two-word name): it is matched as those words in a row, whatever
// spaces, line breaks or punctuation sit between them in the text (RC2-B1: such a line used to match nothing).
function wordList(lines) {
  const list = { single: new Set(), multi: [] };
  lines.forEach(function (l) {
    const w = l.trim().toLowerCase();
    if (!w || w.startsWith('#')) return;
    const parts = w.split(/[^a-z0-9]+/).filter(Boolean);
    if (parts.length === 1) list.single.add(parts[0]);
    else if (parts.length > 1) list.multi.push(' ' + parts.join(' ') + ' ');
  });
  return list;
}
function hitsIn(list, text) {
  const tokens = String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const hits = new Set();
  tokens.forEach(function (w) { if (list.single.has(w)) hits.add(w); });
  if (list.multi.length) {
    const joined = ' ' + tokens.join(' ') + ' ';
    list.multi.forEach(function (p) { if (joined.indexOf(p) >= 0) hits.add(p.trim()); });
  }
  return Array.from(hits);
}
let WORDS = null;
if (process.env.FL_PURGE_WORDS_FILE) {
  WORDS = wordList(fs.readFileSync(process.env.FL_PURGE_WORDS_FILE, 'utf8').split(/\r?\n/));
}
function wordHits(text) { return WORDS ? hitsIn(WORDS, text) : []; }
// Two deliberate, invisible-to-customers exceptions, cut out before the scan:
//  - the Deal Decider's existing browser storage key (renaming it would lose every saved draft);
//  - the earlier default owner name in fl-tile-settings.js, kept ONLY so saved settings are not lost.
const EXCEPTIONS = [/'ech-deal-screener-v1'/g, /LEGACY_DEFAULT_OWNERS = \[[^\]]*\]/g];
function scrub(text) { return EXCEPTIONS.reduce(function (t, re) { return t.replace(re, ''); }, text); }

section('1. purge guard');
ok(structuralHits('see 12 Oak St or 40 Elm · Rivergate, call 555-201-0199').length === 3 &&
   structuralHits('enter 123 Main St here; 12 units at $400').length === 0,
  'the structural guard can fail (planted address, town line and phone are caught; the placeholder is not)');
ok(!/[0-9a-f]{16}","[0-9a-f]{16}/.test(read('tests/w1_14_identity_purge.test.js')), 'no hashed word list ships in this public test');
{
  // RC2-B1: a two-word line in the list matches those words in a row (made-up words only)
  const L = wordList(['Zorbo', '  Quell  Vantry ', '# a comment', '']);
  eq(hitsIn(L, 'Call QUELL\n  vantry today').length, 1, 'a two-word entry matches across any spacing and case');
  eq(hitsIn(L, 'the quell-vantry file').length, 1, 'and across punctuation');
  eq(hitsIn(L, 'quell and vantry, apart').length, 0, 'the two words apart are not a hit');
  eq(hitsIn(L, 'quellvantry, quell vantryx').length, 0, 'nor run together or inside a longer word');
  eq(hitsIn(L, 'zorbo').length, 1, 'a one-word entry still matches');
}
const SCANNED = TILES.map(ART)
  .concat(TILES.filter(t => exists('layers/' + t + '/learning/EMPLOYEE.md')).map(t => 'layers/' + t + '/learning/EMPLOYEE.md'))
  .concat(['config/tenant.json', 'shared/fl-tile-settings.js'])
  .concat(['agents.js', 'shared/fl-text-tars.js', 'onboarding/index.html'])   // B2
  .concat(['fl-api-calendar', 'fl-api-deals', 'fl-api-feedback', 'fl-api-financials', 'fl-api-market', 'fl-api-overview',
    'fl-brief-router', 'fl-calendar-logic', 'fl-deals-list', 'fl-labels', 'fl-lender-packet', 'fl-records-tile',
    'fl-rent-roll'].map(f => 'shared/' + f + '.js'))   // wave 2b fix round (RP-03): the shared files wave 2b added or changed
  .concat(['STUB_CONNECTIONS', 'STUB_PERMITS', 'STUB_MATERIALS', 'STUB_DOCUMENTS', 'STUB_PROPERTIES',
    'STUB_RENO_ESTIMATES', 'STUB_TILE_SETTINGS',
    'STUB_RENT_ROLL', 'STUB_DEADLINES', 'STUB_WORKORDERS', 'STUB_GOALS', 'STUB_INSURANCE', 'STUB_RECURRING'].map(f => 'data/' + f + '.json'));
SCANNED.forEach(function (rel) {
  const text = scrub(read(rel));
  const sh = structuralHits(text);
  ok(sh.length === 0, rel + ' carries no address, town line or phone number (found ' + sh.length + ')');
  if (WORDS) { const wh = wordHits(text); ok(wh.length === 0, rel + ' carries no identifying word (found ' + wh.length + ')'); }
});
if (!WORDS) console.log('  (word check skipped: FL_PURGE_WORDS_FILE is not set — the structural checks above still ran)');
['STUB_RENT_ROLL', 'STUB_DEADLINES', 'STUB_WORKORDERS', 'STUB_GOALS', 'STUB_RECURRING'].forEach(function (f) {
  const d = JSON.parse(read('data/' + f + '.json'));
  const key = { STUB_RENT_ROLL: 'properties', STUB_DEADLINES: 'deadlines', STUB_WORKORDERS: 'work_orders', STUB_GOALS: 'goals', STUB_RECURRING: 'recurring' }[f];
  ok(Array.isArray(d[key]) && d[key].length === 0, f + ' keeps its ' + key + ' list (the shape its readers expect) and it is empty');
});
ok(JSON.parse(read('data/STUB_INSURANCE.json')).categories.every(c => c.headline === null && c.detail === null && !c.gap),
  'STUB_INSURANCE keeps the categories with no policy on file');
eq((read(ART('deal-screener')).match(/'ech-deal-screener-v1'/g) || []).length, 1, 'the storage-key exception matches exactly one place');

// ── 2. no sample rows that create real records ──────────────────────
section('2. no sample rows that create real records');
const finder = read(ART('deal-finder'));
ok(!/df-analyze/.test(finder) && !/data-addr=/.test(finder), 'Deal Finder: no sample candidate rows with Analyze buttons');
ok(/No candidates yet\. Connect a listing source or enter one by hand\./.test(finder), 'Deal Finder: honest empty state for candidates');
const screener = read(ART('deal-screener'));
ok(!/loadSample/.test(screener), 'Deal Decider: no Load sample');
const entSel = /<select id="entity">([\s\S]*?)<\/select>/.exec(screener);
ok(!!entSel && (entSel[1].match(/<option/g) || []).length === 1 && /<option value="">—<\/option>/.test(entSel[1]),
  'Deal Decider: the entity picker ships with only the empty choice (no hard-coded company codes)');
ok(/flEntities\.listX\(\)/.test(screener), 'Deal Decider: the entity picker reads the account\'s own companies');
ok(!/MEGA_BRAIN|by TARS/.test(screener), 'Deal Decider: no vault path or build credit in the footer');
ok(/Takeoff engine not connected yet/.test(screener), 'Deal Decider: takeoff says it is not connected');
TILES.forEach(function (t) {
  const src = read(ART(t));
  ok(!/STUB_(RENO_ESTIMATES|MATERIALS|INBOX|ENTITIES)\.json/.test(src), t + ': fetches no sample estimate / takeoff / inbox / companies');
});

// ── 3. honest empty states ──────────────────────────────────────────
section('3. honest empty states');
const analyzer = read(ART('deal-analyzer'));
ok(/var DEF=\{ price:null,/.test(analyzer), 'Deal Analyzer: no made-up starting price');
ok(!/0\.013/.test(analyzer), 'Deal Analyzer: no guessed rent');
ok(!/var PORT=/.test(analyzer) && !/12 rentals/.test(analyzer), 'Deal Analyzer: no hard-coded portfolio benchmark');
ok(/flProperties\.list\(\)/.test(analyzer), 'Deal Analyzer: the benchmark reads the account\'s own properties');
ok(/Enter a price and the rent to see the numbers/.test(analyzer), 'Deal Analyzer: empty verdict until price and rent exist');
const lender = read(ART('lender-packet'));
ok(!/Would send now|Draft prepared|Full auto|emailLender/.test(lender), 'Lender Packet: no fake send and no Full auto toggle');
ok(!/<input[^>]*\bvalue="/.test(lender), 'Lender Packet: no pre-filled inputs');
ok(!/0\.6;/.test(lender), 'Lender Packet: no assumed 60% NOI margin');
const inbox = read(ART('inbox'));
ok(!/approveSend|bookSlot|555-0/.test(inbox), 'Inbox: no scripted fake send, no fake booking, no phone number');
ok(!/data-mode="auto"/.test(inbox), 'Inbox: no auto-dispatch toggle');
ok(/limited to cleared principals/.test(inbox), 'Inbox: a 403 says the mailbox needs clearance (TD-173)');
const sign = read(ART('sign'));
ok(/No signed documents yet/.test(sign) && !/sent · awaiting|of 3 signed/.test(sign), 'Sign: no canned envelopes');
const comp = read(ART('compliance'));
ok(/No compliance items yet/.test(comp) && !/<div class="rv">7<\/div>/.test(comp), 'Compliance: no sample counts or rows');
const build = read(ART('build-renovate'));
ok(!/sendEstimate\('est-[^']*',\s*\d/.test(build), 'Build & Renovate: no hard-coded budget sent to the Analyzer');
ok(!/<input[^>]*\bvalue="/.test(build), 'Build & Renovate: no pre-filled property inputs');
const plan = read(ART('business-plan'));
const plansJs = read('shared/fl-api-plans.js');
ok(/function emptyState\(\) \{ return \{ mode: 'manual', sections: \{\} \}; \}/.test(plansJs) && /FLPlanScreen\.mount\(\)/.test(plan), 'Business Plan: a new plan starts in Manual mode');
ok(!/auto-synced \(sample\)/.test(plan), 'Business Plan: no canned "auto-synced" text');

// ── 4. Entities error state (TD-242) ────────────────────────────────
section('4. Entities error state (TD-242)');
const ent = read(ART('entities'));
ok(!/loadSampleFallback/.test(ent), 'Entities: the sample fallback is gone');
const m = /function loadErrorText\(status\)\{[\s\S]*?\n  \}/.exec(ent);
ok(!!m, 'Entities: loadErrorText is present');
if (m) {
  const loadErrorText = vm.runInNewContext('(' + m[0] + ')');
  const t0 = loadErrorText(0), t500 = loadErrorText(500), t503 = loadErrorText(503), t404 = loadErrorText(404);
  ok(/No answer came back from the server/.test(t0) && /your connection or a problem on our side/.test(t0) && !/Check your connection/.test(t0),
    'status 0 blames neither side (an unhandled server crash also arrives as status 0): ' + t0);
  ok(/server answered with an error \(500\)/.test(t500) && !/reach/.test(t500), 'a 500 reads as a server error, never "unreachable": ' + t500);
  ok(/\(503\)/.test(t503) && !/reach/.test(t503), 'a 503 reads as a server error');
  ok(/error 404/.test(t404) && !/reach/.test(t404), 'another status names itself');
}
ok(/function holdCreate\(\)\{ if\(NO_CREATE \|\| CREATE_PENDING \|\| LOAD_ERROR\)/.test(ent), 'Entities: the add form is held hidden on a load error (TD-242 a)');
ok(/hide = LOAD_ERROR \|\|/.test(ent), 'Entities: counts and roster are hidden on a load error');
ok(!/\|\| 'Altra'/.test(ent) && !/value="Altra"/.test(ent), 'Entities: no default bank filled in');

// ── 5. tenant.json ──────────────────────────────────────────────────
section('5. config/tenant.json is generic');
const tenant = JSON.parse(read('config/tenant.json'));
eq(tenant.operator.greeting_name, null, 'no operator greeting name');
eq(tenant.operator.name, null, 'no operator name');
eq(tenant.market.default_county, null, 'no default county');
eq(tenant.reference_install, false, 'not marked as the reference install');
ok(tenant.global_agent.chips.every(c => !/\d+\s+[A-Z][a-z]+/.test(c)), 'no address in the TARS chips');
ok(/^Hi — /.test(tenant.global_agent.intro), 'the TARS intro greets nobody by name');
ok(!(tenant.deploy && tenant.deploy.production_url), 'no deploy hostname in the tenant config');
eq(tenant.deploy.plaid_stage, 'sandbox', 'the Plaid stage the System Requirements tile reads is kept');

// ── 6. fl-tile-settings.js ──────────────────────────────────────────
section('6. shared/fl-tile-settings.js');
const TS_SRC = read('shared/fl-tile-settings.js');
const SETCFG = JSON.parse(read('data/STUB_TILE_SETTINGS.json'));
const legacyMatch = /LEGACY_DEFAULT_OWNERS = (\[[^\]]*\])/.exec(TS_SRC);
const LEGACY = legacyMatch ? vm.runInNewContext(legacyMatch[1]) : [];
ok(LEGACY.length === 1, 'one earlier default owner name is kept for reading old settings');
eq(SETCFG.default_owner, 'Your company (self-managed)', 'the settings file names a generic default owner');
// W2-18 (wave 2b): the Financial Dashboard reads the account's thresholds from the API, so the static
// capital-profiles file is gone and must not come back
ok(!exists('data/STUB_CAPITAL_PROFILES.json'), 'the static capital-profiles file is gone (W2-18 reads the thresholds from the API)');
ok(!/data-fls="demo"|demo: employee/.test(TS_SRC), 'the demo toggle is gone');

class FakeStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { const k = Array.from(this.m.keys())[i]; return k === undefined ? null : k; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
}
function fakeEl() {
  return { className: '', innerHTML: '', style: {}, id: '', firstChild: null, parentNode: null,
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {}, insertBefore() {}, addEventListener() {}, querySelectorAll() { return []; } };
}
async function mountSettings(storage, opts) {
  const host = fakeEl();
  const doc = { head: fakeEl(), body: fakeEl(), querySelector() { return null; }, createElement: fakeEl,
    getElementById() { return null; }, addEventListener() {} };
  const win = { document: doc, localStorage: storage,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(JSON.stringify(SETCFG))) }) };
  win.window = win;
  vm.runInContext(TS_SRC, vm.createContext(win), { filename: 'fl-tile-settings.js' });
  const ctrl = win.FLSettings.mount(Object.assign({ tileId: 'financials', host: host, greet: false }, opts || {}));
  for (let i = 0; i < 5; i++) await tick();
  return { ctrl, host };
}

(async function () {
  {
    const { ctrl, host } = await mountSettings(new FakeStorage());
    eq(ctrl.owner(), 'Your company (self-managed)', 'a fresh mount uses the generic default owner');
    ok(!/demo/.test(host.innerHTML), 'the setbar has no demo control');
    eq(ctrl.get().ltv_max, 65, 'unconfigured: the tile default applies');
  }
  {
    const st = new FakeStorage();
    st.setItem('tcc_tile_settings::financials::' + LEGACY[0], JSON.stringify({ by: 'manual', values: { ltv_max: 55 } }));
    const { ctrl, host } = await mountSettings(st);
    eq(ctrl.get().ltv_max, 55, 'settings saved under the earlier default owner name are still read');
    ok(/Tuned manually for Your company \(self-managed\)/.test(host.innerHTML), 'and the setbar names the generic owner: ' + host.innerHTML.slice(0, 120));
  }
  {
    const st = new FakeStorage();
    st.setItem('tcc_tile_settings::financials::' + LEGACY[0], JSON.stringify({ by: 'manual', values: { ltv_max: 55 } }));
    const { ctrl } = await mountSettings(st, { owner: 'Another Owner LLC' });
    eq(ctrl.get().ltv_max, 65, 'an explicitly named owner never inherits the old default owner\'s settings');
  }

  // ── 7. data/ ──────────────────────────────────────────────────────
  section('7. data/');
  ok(!exists('data/STUB_ENTITIES.json'), 'the sample companies file is deleted');
  ok(!exists('data/STUB_INBOX.json'), 'the sample inbox file is deleted');
  const J = (f) => JSON.parse(read('data/' + f + '.json'));
  eq(J('STUB_PERMITS').rows.length, 0, 'no sample permit rows');
  eq(J('STUB_MATERIALS').rows.length, 0, 'no sample material prices');
  eq(J('STUB_RENO_ESTIMATES').estimates.length, 0, 'no sample reno estimate');
  eq(J('STUB_PROPERTIES').properties.length, 0, 'no sample properties');
  const docs = J('STUB_DOCUMENTS');
  ok(docs.folders.length > 0, 'the document folder structure is kept');
  eq(docs.docs.length, 0, 'no sample documents');
  ok(docs.folders.every(f => f.count_hint === 0), 'no made-up file counts');
  const conn = J('STUB_CONNECTIONS');
  eq(conn.team.length + conn.email_accounts.length + conn.maintenance_personnel.length, 0, 'no people, mailboxes or vendors');
  ok(conn.tars_line && typeof conn.tars_line.id === 'string', 'the shape the Connections tile reads is kept');
  const everything = [conn.tars_line].concat(conn.applications);
  ok(everything.every(x => x.connected === false), 'nothing claims to be connected');
  ok(Object.keys(conn.tools).filter(k => k !== '_note').every(k => conn.tools[k].connected.length === 0), 'no tool claims to be connected');

  // ── 8. wave 2a fix round: examples, guessed banks, canned owner rows, the boot file ──
  // Structural only: the identifying words themselves are not written into this public test.
  section('8. public examples are fictitious, no bank is guessed, no canned owner rows, no private file (B2, PG1, PG2, PG4, PG5, PG8)');
  {
    const PH = [
      ['agents.js', /id="su-biz" placeholder="([^"]*)"/],
      ['agents.js', /id="su-owner" placeholder="([^"]*)"/],
      ['agents.js', /id="su-ents" rows="2" placeholder="([^"]*)"/],
      ['onboarding/index.html', /id="ent_code" placeholder="([^"]*)"/],
      ['onboarding/index.html', /id="ent_name" placeholder="([^"]*)"/],
      ['onboarding/index.html', /id="bk_label" placeholder="([^"]*)"/],
      ['onboarding/index.html', /id="ln_label" placeholder="([^"]*)"/],
      ['layers/calendar/artifact/index.html', /id="cal_item" placeholder="([^"]*)"/],
      ['layers/accounts-banking/artifact/index.html', /key: 'institution'[^}]*ph: '([^']*)'/],
      ['layers/loans-lenders/artifact/index.html', /key: 'lender'[^}]*ph: '([^']*)'/],
    ];
    PH.forEach(function (x) {
      const m = x[1].exec(read(x[0]));
      ok(!!m && /rivergate/i.test(m[1]), x[0] + ': the example ' + JSON.stringify(m && m[1]) + ' is from the fictitious "Rivergate" set');
    });
    ok(/<input id="ent_bank"(?![^>]*\bvalue=)[^>]*>/.test(read('onboarding/index.html')), 'onboarding: the primary bank box is not pre-filled');
    // PG4: the server fills in its own default bank when the field is missing, so a create that asks
    // no bank sends it blank; no create path names a bank of its own
    ok(/'\/api\/entities', \{ code: code, name: name, legal_form: 'LLC', primary_bank: '' \}/.test(read('app.js')), 'app.js: the first-company card sends primary_bank blank');
    ok(/var payload=\{ code:code, name:name, legal_form:'LLC', primary_bank:'' \};/.test(read('agents.js')), 'agents.js: the setup walkthrough sends primary_bank blank');
    ['app.js', 'agents.js', 'onboarding/index.html'].forEach(function (rel) {
      const src = read(rel);
      ok(!/primary_bank\s*:\s*'[^']+'/.test(src) && !/primary_bank\s*:[^,}\n]*\|\|\s*'[^']+'/.test(src),
        rel + ': no create path names a bank of its own (neither as the value nor as a fallback)');
    });
    ok(!/Ask ECH /.test(read('shared/fl-text-tars.js')), 'Text-TARS: the switched-off words name the product, not the first customer');
    // PG1: the Sell / Exit and Taxes tiles hold no table rows and no figures of their own
    ['sell-exit', 'taxes'].forEach(function (t) {
      const page = read(ART(t));
      ok(!/<td>/.test(page), t + ': no hard-coded table rows');
      ok(!/\$\s?\d/.test(page.replace(/<script[\s\S]*?<\/script>/g, '')), t + ': no dollar figures in the page');
      ok(!/PREVIEW|illustrative|Sample data\./.test(page), t + ': no "sample data" preview figures');
    });
    // W2-10 (wave 2b) rebuilt Rent Roll on GET /api/rent-roll and removed the operating-account line
    // altogether; the PG5 rule still holds: the page names no bank, and if the line ever returns it
    // must say "not connected yet" rather than a guessed account.
    {
      const rr = read(ART('rent-roll'));
      ok(!/id="rr-opacct"/.test(rr) || /id="rr-opacct">not connected yet</.test(rr), 'Rent Roll: no operating account is named (PG5)');
    }
    // PG2: the private boot file is not in the public repo, and no real-looking address is either
    ok(!exists('TARS_BOOT_COMMAND.txt'), 'the private boot file is not in the public board repo');
    const files = [];
    (function walk(dir) {
      fs.readdirSync(path.join(ROOT, dir)).forEach(function (n) {
        if (n === '.git' || n === 'node_modules') return;
        const rel = dir ? dir + '/' + n : n;
        if (fs.statSync(path.join(ROOT, rel)).isDirectory()) walk(rel);
        else if (/\.(js|html|json|md|txt|yml|yaml|css)$/i.test(n)) files.push(rel);
      });
    })('');
    // the deploy workflow's own committer address is the owner's to decide (listed for him), so it is left out here
    const SKIP = new Set(['.github/workflows/auto-deploy.yml']);
    const EMAIL = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g;
    const OK_DOMAIN = /(?:^|\.)(?:example|test|invalid|localhost)$|(?:^|\.)example\.(?:com|org|net)$|^rivergate\.|(?:^|\.)foundationlayerhq\.com$|^(?:company|yourcompany|acme)\.com$/i;
    ok(!OK_DOMAIN.test('somebody.services') && OK_DOMAIN.test('rivergate.example'), 'the address check can fail (a real-looking domain is caught)');
    const bad = [];
    files.filter(f => !SKIP.has(f)).forEach(function (rel) {
      const t = read(rel); let m;
      EMAIL.lastIndex = 0;
      while ((m = EMAIL.exec(t))) { if (!OK_DOMAIN.test(m[1])) bad.push(rel + ': ' + m[1]); }
    });
    eq(bad.join(' | '), '', 'no file carries an email address outside the placeholder and product domains');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
