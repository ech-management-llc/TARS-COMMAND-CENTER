'use strict';
/* W5-INT (step 5A) — the board registers what wave 5's first builders shipped. Plain node, no dependencies.
   Run:  node tests/w5_int_registry.test.js   (exit code 1 on failure)

   1. config/layers.json has the payroll tile (W5-14) in the admin group with employee Quinn, its drill-in page and
      Quinn's notes on disk, and a count read that is a bare array route (GET /api/payroll/checks returns a list).
      deal-finder stays static (GET /api/deal-candidates answers an object, not a list). investor-reporting stays
      entitled:false and sell-exit stays static (A-7).
   2. shared/fl-approvals.js TOOL_TILE sends propose_check to payroll, and every TOOL_TILE value is a layer id.
   3. Every new step 5A board page and script is precached by sw.js and loaded by a script tag of its page.
   4. ONE market pipeline: no board-side market workflow or fetch script.
   5. A-9 (2026-12-11): no board file names the removed GitHub token route or its switch.
   6. Step 5E: the W5-06b board half is wired (Maintenance Send to vendor, the vendor's sms_consent), and no wave 5
      buy or send screen reads the GET /api/me role (the server refuses; /api/me never decides who may create or buy).
   (CACHE_NAME and the ?v= tokens are the integrator's single stamp at the end of the wave; not pinned here.) */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const CFG = JSON.parse(read('config/layers.json'));
const BY_ID = {};
CFG.layers.forEach((l) => { BY_ID[l.id] = l; });

section('1. config/layers.json');
{
  const p = BY_ID.payroll;
  ok(!!p, 'the payroll tile exists');
  if (p) {
    eq([p.group, p.tier, p.entitled, p.enabled], ['admin', 'L1', true, true], 'payroll: admin group, L1, entitled, enabled');
    eq(p.employee, { name: 'Quinn', role: 'Admin lead', avatar: 'Q' }, 'payroll: employee is Quinn, as on the other admin tiles');
    eq(p.drilldown, './layers/payroll/artifact/index.html', 'payroll: drills into W5-14\'s page');
    ok(exists('layers/payroll/artifact/index.html') && exists('layers/payroll/learning/EMPLOYEE.md'), 'payroll: the page and Quinn\'s notes exist');
    eq([p.data.type, p.data.route, p.data.summary], ['fl_summary', '/api/payroll/checks?status=draft&limit=200', 'count'],
      'payroll: counts the draft checks (a bare list), asking for the API\'s largest page (le=200) so the card can say "200+" (RB-2)');
    ok(/check/.test(p.data.noun) && /checks/.test(p.data.nouns), 'payroll: the count names checks');
    ok(!/[$]\s*\d/.test(JSON.stringify(p)), 'payroll: no figure in the tile');
  }
  const ids = CFG.layers.map((l) => l.id);
  ok(ids.indexOf('payroll') > ids.indexOf('vendors-professionals') && ids.indexOf('payroll') < ids.indexOf('employees'),
    'payroll sits after Vendors & Professionals in the admin group');
  eq(BY_ID['deal-finder'].data, { type: 'static' }, 'deal-finder stays static: its candidates GET answers an object, not a list');
  eq(BY_ID['investor-reporting'].entitled, false, 'investor-reporting stays entitled:false');
  eq(BY_ID['sell-exit'].data.type, 'static', 'sell-exit stays static (A-7)');
}

section('2. TOOL_TILE');
{
  const src = read('shared/fl-approvals.js');
  const m = /var TOOL_TILE = \{([\s\S]*?)\};/.exec(src);
  const pairs = m ? Array.from(m[1].matchAll(/(propose_[a-z0-9_]+):\s*'([a-z0-9-]+)'/g)).map((x) => [x[1], x[2]]) : [];
  ok(pairs.length >= 48, 'derive-zero: ' + pairs.length + ' TOOL_TILE entries read');
  ok(pairs.some((p) => p[0] === 'propose_check' && p[1] === 'payroll'), 'propose_check opens payroll');
  pairs.forEach(([tool, tile]) => ok(!!BY_ID[tile], tool + ': ' + tile + ' is a layer id'));
  ok(/payroll: 'Payroll & Checks'/.test(src), 'payroll has its Open-button name');
}

section('3. new step 5A files are precached and loaded');
{
  const swSelf = { __SW_TEST__: {}, addEventListener() {}, skipWaiting() {}, location: { href: 'https://board.example/' } };
  vm.runInNewContext(read('sw.js'), { self: swSelf, caches: {}, URL, fetch() {} }, { filename: 'sw.js' });
  const ASSETS = (swSelf.__SW_TEST__.exports || {}).ASSETS || [];
  ok(ASSETS.length > 40, 'derive-zero: sw.js lists ' + ASSETS.length + ' files');
  // [file, the page that loads it (null = it is a page)]
  const NEW = [
    ['layers/payroll/artifact/index.html', null],
    ['layers/payroll/artifact/payroll-api.js', 'layers/payroll/artifact/index.html'],
    ['layers/payroll/artifact/payroll-print.js', 'layers/payroll/artifact/index.html'],
    ['layers/payroll/artifact/payroll.js', 'layers/payroll/artifact/index.html'],
    ['layers/rent-roll/artifact/import.html', null],
    ['shared/fl-rent-import.js', 'layers/rent-roll/artifact/import.html'],
    ['layers/deal-finder/artifact/index.html', null],
    ['layers/deal-finder/artifact/candidates.js', 'layers/deal-finder/artifact/index.html'],
  ];
  NEW.forEach(([f, page]) => {
    ok(exists(f), f + ' exists');
    ok(ASSETS.indexOf('./' + f) >= 0, f + ' is precached by sw.js');
    if (page) {
      const rel = path.posix.relative(path.posix.dirname(page), f);
      const re = new RegExp('<script src="(\\./)?' + rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\?v=[\\w.-]+)?"');
      ok(re.test(read(page)), page + ' loads ' + f);
    }
  });
  ok(/href="import\.html"|href="\.\/import\.html"/.test(read('layers/rent-roll/artifact/index.html')), 'the Rent Roll page links to the import page');
}

section('4. one market pipeline');
ok(!exists('.github/workflows/market-snapshots.yml'), 'no market-snapshots workflow in the board');
ok(!exists('scripts/fetch_market.py'), 'no board-side market fetch script');

section('5. A-9: the removed GitHub token route is not named');
{
  const hits = [];
  const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).forEach((d) => {
    const rel = dir ? dir + '/' + d.name : d.name;
    if (d.isDirectory()) { if (!/^(\.git|node_modules)$/.test(d.name)) walk(rel); return; }
    if (!/\.(js|html|json|md|yml|py|css)$/.test(d.name) || rel === 'tests/w5_int_registry.test.js') return;
    const t = read(rel);
    if (/github_broker|\/github\/token|token broker/i.test(t)) hits.push(rel);
  });
  walk('');
  eq(hits, [], 'no board file names the GitHub broker switch, its route or the token broker');
}

section('6. step 5E: W5-06b board half, and GET /api/me never decides a create or buy button');
{
  const maint = read('layers/maintenance/artifact/maintenance.js');
  ok(/\/dispatch\/preview'/.test(maint) && /'\/dispatch', body\)/.test(maint), 'maintenance.js reads the dispatch preview and posts the human Send');
  ok(/id="wo-ed-dispatch"/.test(read('layers/maintenance/artifact/index.html')), 'the Maintenance drawer has the Send-to-vendor card');
  ok(/key:\s*'sms_consent'[^}]*type:\s*'yes'/.test(read('layers/vendors-professionals/artifact/index.html')), 'the vendor form records sms_consent as a yes (boolean true)');
  const code = (rel) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');
  // the buy and send buttons wave 5 added: none of them is shown or hidden by the /api/me role
  ['shared/fl-text-tars.js', 'layers/maintenance/artifact/maintenance.js', 'shared/fl-records-tile.js', 'shared/fl-api-billing.js',
    'layers/payroll/artifact/payroll.js', 'layers/deal-finder/artifact/candidates.js', 'shared/fl-bank-panel.js']
    .forEach((rel) => ok(!/flMe\b|\/api\/me\b/.test(code(rel)), rel + ' reads no /api/me role'));
  ok(/flMe|\/api\/me/.test('flMe.read()'), 'derive-zero: the /api/me pattern matches a real call');
}

console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
