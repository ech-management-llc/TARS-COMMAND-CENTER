'use strict';
/* W1-14 — identity purge: no owner-company data on the public board.
   Plain node, no dependencies. Run:  node tests/w1_14_identity_purge.test.js   (exit code 1 on failure)

   What it proves:
     1. the purge guard — the tiles, config and data files this workstream cleaned carry none of the
        words that identified one real company (its people, its addresses, its towns, its bank). The
        words themselves are NOT written here (this repo is public): each is checked by a short
        SHA-256 prefix of the lower-cased word, so a word that comes back fails the test without the
        test re-publishing it.
     2. no sample rows that create real records — the Deal Finder has no sample candidates with
        Analyze buttons, the Deal Decider has no "Load sample", and no tile fetches a sample reno
        estimate, a sample takeoff, a sample inbox or sample companies.
     3. honest empty states — the Deal Analyzer starts with no price and no guessed rent; the Lender
        Packet starts empty and cannot "send"; the Inbox has no scripted fake send; Sign has no canned
        envelopes; the Business Plan has no canned text and starts in Manual mode.
     4. Entities error state (TD-242) — the old sample fallback is gone; the banner text names what was
        observed: no answer (status 0) reads as a connection problem, a 500 reads as a server error,
        never "unreachable"; the add form is held hidden while the list failed to load.
     5. config/tenant.json is generic — no operator name, no address chips, no default county.
     6. shared/fl-tile-settings.js — generic default owner, the demo toggle is gone, and settings saved
        under an earlier default owner name are still read for the default owner (and only for it).
     7. data/ — the sample companies and sample inbox files are deleted; permits, materials, reno
        estimates and properties carry no rows; connections carry no people and nothing "connected". */
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));

const TILES = ['deal-analyzer', 'deal-finder', 'deal-screener', 'compliance', 'build-renovate', 'inbox',
  'lender-packet', 'sign', 'business-plan', 'entities'];
const ART = (t) => 'layers/' + t + '/artifact/index.html';

// ── 1. purge guard ──────────────────────────────────────────────────
// sha256(word).slice(0,16) for each identifying word (people, addresses, towns, counties, bank, domain).
const FORBIDDEN = new Set(["89332e726a92700b","0126e9e9cf6c60ac","3a5a251294939911","c64975ba3cf3f9cd",
  "06ffe396e620b260","d05669294e43ac46","79301b22d2c8db92","d7667d89de2a5ad6","be217770533ff039",
  "18642f1b4da1754f","f2bec3a0f8b2235a","6a98e92c92291e4f","9c0e1061c8e49a03","1603eb9078fb13f3",
  "06f4a82c3a3a9fa7","35308aec7fa70fb7","318dc162f9e86e68","ff7386f91eb66484","04db248bd13040d5",
  "18d73b091ae88f2b","607f125fc57bc160","ee9e5674e0d65522","80e4d1617020e166"]);
function h16(w) { return crypto.createHash('sha256').update(w).digest('hex').slice(0, 16); }
function forbiddenHits(text) {
  const hits = new Set();
  String(text).toLowerCase().split(/[^a-z0-9]+/).forEach(function (w) { if (w && FORBIDDEN.has(h16(w))) hits.add(h16(w)); });
  return Array.from(hits);
}
// Two deliberate, invisible-to-customers exceptions, cut out before the scan:
//  - the Deal Decider's existing browser storage key (renaming it would lose every saved draft);
//  - the earlier default owner name in fl-tile-settings.js, kept ONLY so saved settings are not lost.
const EXCEPTIONS = [/'ech-deal-screener-v1'/g, /LEGACY_DEFAULT_OWNERS = \[[^\]]*\]/g];
function scrub(text) { return EXCEPTIONS.reduce(function (t, re) { return t.replace(re, ''); }, text); }

section('1. purge guard');
ok(forbiddenHits('a b c').length === 0 && forbiddenHits('x ' + String.fromCharCode(69, 67, 72) + ' y').length === 1,
  'the guard can fail (a planted word is caught, plain words are not)');
const SCANNED = TILES.map(ART)
  .concat(TILES.filter(t => exists('layers/' + t + '/learning/EMPLOYEE.md')).map(t => 'layers/' + t + '/learning/EMPLOYEE.md'))
  .concat(['config/tenant.json', 'shared/fl-tile-settings.js'])
  .concat(['STUB_CONNECTIONS', 'STUB_PERMITS', 'STUB_MATERIALS', 'STUB_DOCUMENTS', 'STUB_PROPERTIES',
    'STUB_RENO_ESTIMATES', 'STUB_TILE_SETTINGS', 'STUB_CAPITAL_PROFILES'].map(f => 'data/' + f + '.json'));
SCANNED.forEach(function (rel) {
  const hits = forbiddenHits(scrub(read(rel)));
  ok(hits.length === 0, rel + ' carries no identifying word (hash prefixes found: ' + hits.join(', ') + ')');
});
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
ok(/st\.mode=\(m==='auto'\|\|m==='manual'\)\?m:'manual';/.test(plan), 'Business Plan: a new plan starts in Manual mode');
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
  ok(/couldn’t reach the server/.test(t0), 'status 0 reads as a connection problem: ' + t0);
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
eq(JSON.parse(read('data/STUB_CAPITAL_PROFILES.json')).default_owner, 'Your company (self-managed)', 'the capital profiles name the same default owner');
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

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
