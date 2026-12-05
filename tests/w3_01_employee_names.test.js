'use strict';
/* W3-01 — the board's employee names follow rulings R-1 to R-3. Plain node, no dependencies.
   Run:  node tests/w3_01_employee_names.test.js   (exit code 1 on failure)

   1. Every layers/<tile>/learning/EMPLOYEE.md heading names the R-1 employee for the tile's group in
      config/layers.json (the group's lead; learn-coach is Coach, tenant-portal is Casey), and its Layer line
      carries the same group.
   2. No retired employee name (word boundary) is left in any EMPLOYEE.md or in the two artifacts that carried one.
   3. The false claim that the live model loads these files is gone; each file says where the live AI's voice
      and tools really come from.
   4. Every non-null employee in config/layers.json is its group's lead (or Coach / Casey on their tiles).
   5. The tiles whose employee is still null are exactly the pinned set below. W3-INT fills them from the agent's
      lasso_map.json and shrinks this set (to empty) in the same change. */
const fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const LEAD = { overview: 'TARS', brief: 'TARS', market: 'Scout', portfolio: 'Reed', financial: 'Margo',
  build: 'Jordan', legal: 'Dean', it: 'Iris', admin: 'Quinn' };
const SPECIAL = { 'learn-coach': 'Coach', 'tenant-portal': 'Casey' };
const RETIRED = ['Mason', 'Bell', 'Theo', 'Sam', 'Ellis', 'Blair', 'Grant', 'Drew', 'Riley', 'Pat', 'Morgan',
  'Robin', 'Cole', 'Linc', 'Mara', 'Brooks', 'Nadia', 'Dale', 'Sloane', 'Avery'];
const RETIRED_RE = new RegExp('\\b(' + RETIRED.join('|') + ')\\b');
// W3-INT empties this set when it fills config/layers.json from the agent's lasso_map.json.
const PINNED_NULL = ['capital-rules', 'treasury-10y', 'mortgage-30y', 'cap-rate', 'vacancy-all', 'rental-vacancy',
  'census-rev-gap', 'portfolio', 'add-layer'].sort();
const NEW_CLAIM = "The live AI's voice and tools come from the agent registry in the API " +
  '(agent/employees.py and agent/persona.py), not from this file.';

const CFG = JSON.parse(read('config/layers.json'));
const LAYERS = CFG.layers;
const BY_ID = {};
LAYERS.forEach((l) => { BY_ID[l.id] = l; });
function expected(id) { return SPECIAL[id] || LEAD[BY_ID[id].group]; }

const DIRS = fs.readdirSync(path.join(ROOT, 'layers')).filter((d) => exists('layers/' + d + '/learning/EMPLOYEE.md')).sort();

section('0. the guards can fail');
ok(RETIRED_RE.test('Ask Morgan today') && !RETIRED_RE.test('Samples and Patterns, Grantee'), 'the retired-name check is word-bounded');
ok(Object.keys(LEAD).length === 9 && CFG.groups && Object.keys(LEAD).every((g) => LAYERS.some((l) => l.group === g)),
  'every lasso has a lead and at least one tile');

section('1. each EMPLOYEE.md heading names its group lead');
eq(DIRS.length, 31, 'there are 31 EMPLOYEE.md files');
DIRS.forEach((d) => {
  ok(!!BY_ID[d], d + ' is a tile in config/layers.json');
  if (!BY_ID[d]) return;
  const txt = read('layers/' + d + '/learning/EMPLOYEE.md');
  const head = txt.split('\n')[0];
  const want = expected(d);
  ok(head.indexOf('# ' + want + ' — ') === 0, d + ': heading names ' + want + ' (got "' + head + '")');
  ok(new RegExp('- \\*\\*Layer:\\*\\* `' + d + '`\\s+·\\s+\\*\\*Group:\\*\\* ' + BY_ID[d].group + '\\b').test(txt),
    d + ': the Layer line carries the group ' + BY_ID[d].group);
});

section('2. no retired name is left');
DIRS.forEach((d) => {
  const m = read('layers/' + d + '/learning/EMPLOYEE.md').match(RETIRED_RE);
  ok(!m, d + '/EMPLOYEE.md carries no retired name' + (m ? ' (found ' + m[1] + ')' : ''));
});
['layers/investor-reporting/artifact/index.html', 'layers/sell-exit/artifact/index.html'].forEach((rel) => {
  const m = read(rel).match(RETIRED_RE);
  ok(!m, rel + ' carries no retired name' + (m ? ' (found ' + m[1] + ')' : ''));
});
ok(/Margo \(Financials lead\) drafts/.test(read('layers/investor-reporting/artifact/index.html')), 'investor reporting names Margo');
ok(/<b>Ask Margo<\/b>/.test(read('layers/sell-exit/artifact/index.html')), 'sell / exit says Ask Margo');

section('3. the false "live model loads this file" claim is gone');
DIRS.forEach((d) => {
  const txt = read('layers/' + d + '/learning/EMPLOYEE.md');
  ok(!/live model (can )?loads? this file/.test(txt), d + ': no claim that the live model loads it');
  ok(!/source-of-truth \+ learning folder/.test(txt), d + ': no claim that it is the source of truth');
});
DIRS.filter((d) => d !== 'connections' && d !== 'document-navigator').forEach((d) => {
  ok(read('layers/' + d + '/learning/EMPLOYEE.md').indexOf(NEW_CLAIM) > 0, d + ': says where the live voice comes from');
});

section('4. every named employee in config/layers.json is its group lead');
eq(LAYERS.length, 55, 'there are 55 tiles');
LAYERS.filter((l) => l.employee).forEach((l) => {
  eq(l.employee.name, expected(l.id), l.id + ': employee');
});

section('5. the null-employee tiles are the pinned set');
eq(LAYERS.filter((l) => !l.employee).map((l) => l.id).sort(), PINNED_NULL, 'null-employee tiles');

console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
