'use strict';
/* Wave 2a integration — the files every tile shares. Plain node, no dependencies.
   Run:  node tests/w2a_board_shared.test.js   (exit code 1 on failure)

     1. config/layers.json is a PUBLIC file: no chip, description or note names a street address, a
        company or a person. The check is by shape (a house number before a capitalised word, an
        "X LLC", an initial and a surname) plus a short list of the capitalised words the registry
        may use in the middle of a sentence, so a new proper noun has to be added here on purpose.
     2. The wording the wave changed is the wording the registry carries.
     3. API helpers live in shared/, once: no fl-api-*.js beside a tile, every script a page asks
        for exists, and each helper loads after shared/fl-api.js.
     4. Offline: every script a precached drill-in page loads from its own folder is precached too
        (a page that opens from the cache without its script draws nothing). */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const reg = JSON.parse(read('config/layers.json'));
const byId = {};
reg.layers.forEach((l) => { byId[l.id] = l; });

// ── 1. nothing real in the public registry ───────────────────────────────────────────────
section('1. the registry names no real address, company or person');
// Every string a person can read on the board or in an employee's chips.
const words = [];
reg.layers.forEach((l) => {
  ['title', 'desc', 'plain', 'note', 'step'].forEach((k) => { if (typeof l[k] === 'string') words.push({ id: l.id, k, t: l[k] }); });
  (l.chips || []).forEach((c) => words.push({ id: l.id, k: 'chip', t: c }));
  if (l.tag && typeof l.tag.label === 'string') words.push({ id: l.id, k: 'tag', t: l.tag.label });
});
ok(words.length > 150, 'derive-zero: read ' + words.length + ' strings from the registry');
ok(words.filter((w) => w.k === 'chip').length > 100, 'derive-zero: the chips were read');

const ADDRESS = /\b\d{2,5}\s+(?:[NSEW]\.?\s+)?[A-Z][a-z]+/;             // "123 Elm", "45 E Main"
const COMPANY = /\b[A-Z][A-Za-z]+\s+(?:LLC|Inc|LP|Ltd|Corp)\b/;         // "Somebody LLC"
const INITIAL = /\b[A-Z]\.\s+[A-Z][a-z]+/;                              // "J. Surname"
// self-test: each pattern must be able to catch what it is for, and pass ordinary wording
ok(ADDRESS.test('Summarize 12 Sample Street') && ADDRESS.test('Dispatch a vendor for 45 E Example'), 'self-test: a street address is caught');
ok(!ADDRESS.test('Explain the 70 vs 80 LTV') && !ADDRESS.test('Find me deals in my area under $150k') && !ADDRESS.test('Open the 2025 tax return'),
  'self-test: plain numbers are not addresses');
ok(COMPANY.test('What does Sample Holdings LLC own?') && !COMPANY.test('companies · LLCs · filings'), 'self-test: a named company is caught');
ok(INITIAL.test('Why is A. Sample flagged?') && !INITIAL.test('What is due next? Anything overdue?'), 'self-test: an initial and a surname is caught');

words.forEach((w) => {
  const where = w.id + ' ' + w.k + ' ' + JSON.stringify(w.t);
  ok(!ADDRESS.test(w.t), 'no street address in ' + where);
  ok(!COMPANY.test(w.t), 'no named company in ' + where);
  ok(!INITIAL.test(w.t), 'no named person in ' + where);
});
ok(!/\bECH\b/.test(JSON.stringify(reg)), 'the registry does not name the first customer');

// Capitalised words allowed in the MIDDLE of a chip, description, plain line or note: product
// and tile names, the AI staff, abbreviations, and public places or services that name nobody's
// property. A real person, street, town or company never goes here.
const ALLOWED = ['ACS', 'AI', 'Analyzer', 'Architect', 'BS', 'CPA', 'Capital', 'Cash', 'Census', 'DSCR', 'Deal',
  'EIN', 'Facebook', 'Financials', 'I', 'IDs', 'L', 'LLCs', 'LP', 'LTV', 'RENTAL-specific', 'Rules', 'TARS',
  'TOTAL', 'Texas', 'The', 'Unit', 'W-9', 'YTD', 'Zillow'];
const staff = reg.layers.map((l) => l.employee && l.employee.name).filter(Boolean);
const allowed = new Set(ALLOWED.concat(staff));
let midCaps = 0;
words.filter((w) => ['chip', 'desc', 'plain', 'note'].indexOf(w.k) >= 0).forEach((w) => {
  w.t.split(/[^A-Za-z0-9’'-]+/).filter(Boolean).forEach((tok, i) => {
    if (i === 0 || !/^[A-Z]/.test(tok)) return;
    midCaps++;
    ok(allowed.has(tok), w.id + ' ' + w.k + ' ' + JSON.stringify(w.t) + ': "' + tok + '" is not a word this public file may name ' +
      '(a real person, place or company never goes here; add a generic word to ALLOWED on purpose)');
  });
});
ok(midCaps > 20, 'derive-zero: ' + midCaps + ' capitalised words were checked');

// ── 2. the wording this wave changed ─────────────────────────────────────────────────────
section('2. wave 2a wording');
eq(byId['goals-growth'].desc, 'goals · cash flow · next deal', 'Goals & Growth no longer promises net worth');
ok(byId['goals-growth'].chips.indexOf('How much equity do I have?') >= 0 && !/net worth/i.test(JSON.stringify(byId['goals-growth'])),
  'Goals & Growth asks about equity, not net worth');
eq(byId['punch-list'].desc, 'open items · what to fix next', 'Punch List says what it holds in plain words');
eq(byId['document-navigator'].desc, 'Find, sort and correct your documents', 'Document Navigator says what it does');
eq(byId.legal.chips, ['Explain a lease clause', 'Eviction process in Texas?', 'What legal matters are open?', 'What is due next?'],
  'Legal chips ask only for what the tile can answer');
eq(byId.sign.chips, ['Find a signed lease', 'What signed documents are filed?', 'How do I file a signed copy?'],
  'Sign chips are about filed signed copies (nothing is sent for signature from here)');
eq(byId.compliance.chips, ['What compliance is due?', 'What is overdue?', 'What repeats this year?'], 'Compliance chips are generic');
eq(byId['tenant-screening'].chips, ['Screen the new applicants', 'Who is still waiting on a signed consent?',
  'Which approved applicants are ready for a lease?'], 'Tenant Screening chips name no applicant');
ok(byId.insurance.chips.indexOf('Pull the policy for my rental') >= 0, 'Insurance chip names no property');
ok(byId.entities.chips.indexOf('What does each company own?') >= 0, 'Entities chip names no company');
reg.layers.forEach((l) => {
  ok(!l.chips || (Array.isArray(l.chips) && l.chips.length > 0 && l.chips.every((c) => typeof c === 'string' && c.trim() === c && c.length > 3)),
    l.id + ': chips are plain non-empty strings');
  ok(!l.chips || new Set(l.chips).size === l.chips.length, l.id + ': no chip is listed twice');
});

// ── 3. API helpers live in shared/, once ─────────────────────────────────────────────────
section('3. shared API helpers');
const layerDirs = fs.readdirSync(path.join(ROOT, 'layers')).filter((d) => fs.existsSync(path.join(ROOT, 'layers', d, 'artifact', 'index.html')));
ok(layerDirs.length > 40, 'derive-zero: found ' + layerDirs.length + ' tile pages');
const pages = layerDirs.map((d) => ({ rel: 'layers/' + d + '/artifact/index.html', dir: 'layers/' + d + '/artifact', html: read('layers/' + d + '/artifact/index.html') }));
function scriptSrcs(html) {
  const out = [], re = /<script\b[^>]*\bsrc="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) out.push({ src: m[1], at: m.index });
  return out;
}
let sharedAsked = 0;
pages.forEach((p) => {
  fs.readdirSync(path.join(ROOT, p.dir)).forEach((f) => ok(!/^fl-api-.*\.js$/.test(f), p.dir + '/' + f + ': an API helper lives in shared/, not beside a tile'));
  const srcs = scriptSrcs(p.html);
  const apiAt = (srcs.find((s) => /^\.\.\/\.\.\/\.\.\/shared\/fl-api\.js(\?|$)/.test(s.src)) || { at: -1 }).at;
  srcs.forEach((s) => {
    if (/^https?:/.test(s.src)) return;
    const bare = s.src.split('?')[0].split('#')[0];
    const target = path.posix.normalize(p.dir + '/' + bare);
    ok(fs.existsSync(path.join(ROOT, target)), p.rel + ' asks for ' + s.src + ', which exists');
    if (target.indexOf('shared/') === 0) sharedAsked++;
    if (/^shared\/fl-api-.+\.js$/.test(target)) ok(apiAt >= 0 && s.at > apiAt, p.rel + ' loads ' + bare + ' after shared/fl-api.js');
  });
});
ok(sharedAsked > 100, 'derive-zero: ' + sharedAsked + ' shared script tags were resolved');
[['goals-growth', 'fl-api-goals.js'], ['compliance', 'fl-api-compliance.js'], ['build-renovate', 'fl-api-reno.js']].forEach(([layer, file]) => {
  const page = pages.find((p) => p.dir === 'layers/' + layer + '/artifact');
  ok(page && scriptSrcs(page.html).some((s) => s.src.split('?')[0] === '../../../shared/' + file), layer + ' loads shared/' + file);
  ok(fs.existsSync(path.join(ROOT, 'shared', file)), 'shared/' + file + ' exists');
});

// ── 4. offline: a precached page's own scripts are precached ─────────────────────────────
section('4. precached pages carry their scripts');
const swSelf = { __SW_TEST__: {}, addEventListener() {}, skipWaiting() {}, location: { href: 'https://board.example/' } };
vm.runInNewContext(read('sw.js'), { self: swSelf, caches: {}, URL, fetch() {} }, { filename: 'sw.js' });
const ASSETS = (swSelf.__SW_TEST__.exports || {}).ASSETS || [];
ok(ASSETS.length > 40, 'derive-zero: sw.js lists ' + ASSETS.length + ' precached files');
eq(new Set(ASSETS).size, ASSETS.length, 'no file is precached twice');
['fl-api-compliance.js', 'fl-api-goals.js', 'fl-api-legal.js', 'fl-api-payables.js', 'fl-api-plans.js', 'fl-api-portfolio.js',
  'fl-api-punch.js', 'fl-api-reno.js', 'fl-labels.js'].forEach((f) => ok(ASSETS.indexOf('./shared/' + f) >= 0, 'sw.js precaches shared/' + f));
let ownScripts = 0;
ASSETS.filter((a) => /^\.\/layers\/.*\.html$/.test(a)).forEach((a) => {
  const rel = a.slice(2), dir = path.posix.dirname(rel);
  scriptSrcs(read(rel)).forEach((s) => {
    if (/^https?:/.test(s.src)) return;
    const target = path.posix.normalize(dir + '/' + s.src.split('?')[0].split('#')[0]);
    if (target.indexOf('layers/') === 0) ownScripts++;
    ok(ASSETS.indexOf('./' + target) >= 0, rel + ' is precached, so its script ' + target + ' is precached too');
  });
});
ok(ownScripts >= 5, 'derive-zero: ' + ownScripts + ' page-own scripts were checked');

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
