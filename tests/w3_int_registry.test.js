'use strict';
/* W3-INT — the board's registry carries each area's style and lead, every tile's employee, and the Employees drill-in.
   Plain node, no dependencies. Run:  node tests/w3_int_registry.test.js   (exit code 1 on failure)

   1. config/layers.json groups[i].style = {accent, bg, icon} and groups[i].employee = {key, name, role, avatar, always?}
      are identical to app.js's fallback constants GROUP_STYLE / AREA_EMPLOYEE / EMPLOYEE_KEY.
   2. The Employees tile opens W3-08's drill-in, and the service worker precaches that page.
   3. app.js reads the registry first (a changed registry value shows) and falls back to its constants when the registry
      is not loaded or an entry is malformed (unknown key, markup characters, a style value that is not a colour). */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const APP = read('app.js');
const CFG = JSON.parse(read('config/layers.json'));

// Pull the constants and the registry readers out of app.js by their own declarations and run them alone.
function slice(startMark, endMark) {
  const i = APP.indexOf(startMark);
  const j = APP.indexOf(endMark, i);
  if (i < 0 || j < 0) throw new Error('app.js no longer has ' + startMark + ' … ' + endMark);
  return APP.slice(i, j);
}
const SRC = [
  slice('const AREA_EMPLOYEE = {', 'const OTHER_EMPLOYEES'),
  slice('// W3-INT: config/layers.json groups[i].employee', '// The account\'s AI employees as the server lists them'),
  slice('const GROUP_STYLE = {', 'function collapsedSet()'),
].join('\n') + '\n;this.__x = { AREA_EMPLOYEE, EMPLOYEE_KEY, GROUP_STYLE, areaEmployee, employeeKey, groupStyle };';
function world(registry) {
  const ctx = { STATE: { registry: registry } };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return ctx.__x;
}
const clone = (o) => JSON.parse(JSON.stringify(o));

section('1. the registry carries each area\'s style and lead, identical to the board\'s fallback constants');
{
  const x = world(null);
  eq(CFG.groups.map((g) => g.id).sort(), Object.keys(x.GROUP_STYLE).sort(), 'one style per area');
  CFG.groups.forEach((g) => {
    const s = x.GROUP_STYLE[g.id], a = x.AREA_EMPLOYEE[g.id];
    eq(g.style, { accent: s.a, bg: s.bg, icon: s.ico }, g.id + ': style');
    const want = { key: x.EMPLOYEE_KEY[g.id], name: a.name, role: a.role, avatar: a.avatar };
    if (a.always) want.always = true;
    eq(g.employee, want, g.id + ': employee');
  });
  ok(CFG.layers.every((l) => l.employee && l.employee.name && l.employee.avatar), 'every tile names its employee');
}

section('2. the Employees tile opens its drill-in, and the service worker precaches it');
{
  const emp = CFG.layers.find((l) => l.id === 'employees');
  eq(emp && emp.drilldown, './layers/employees/artifact/index.html', 'employees drilldown');
  ok(fs.existsSync(path.join(ROOT, 'layers', 'employees', 'artifact', 'index.html')), 'the drill-in page exists');
  ok(read('sw.js').indexOf("'./layers/employees/artifact/index.html'") > 0, 'sw.js precaches the drill-in');
  ok(read('sw.js').indexOf("'./shared/fl-approvals.js'") > 0, 'sw.js precaches shared/fl-approvals.js');
  ok(/<script src="shared\/fl-approvals\.js\?v=[^"]+" defer><\/script>/.test(read('index.html')), 'the board shell loads fl-approvals.js');
}

section('3. app.js reads the registry first and falls back honestly');
{
  const none = world(null);
  eq(none.areaEmployee('market'), none.AREA_EMPLOYEE.market, 'no registry: the constant');
  eq(none.employeeKey('legal'), 'dean', 'no registry: the constant key');
  eq(none.groupStyle('it'), none.GROUP_STYLE.it, 'no registry: the constant style');
  eq(none.areaEmployee('nope'), null, 'an unknown area has no employee');
  eq(none.groupStyle('nope'), {}, 'an unknown area has no style');

  const live = world(clone(CFG));
  eq(live.areaEmployee('brief'), { name: 'TARS', role: 'Company-wide', avatar: 'T', always: true }, 'registry: TARS is always on');
  eq(live.areaEmployee('market'), { name: 'Scout', role: 'Market & Deals lead', avatar: 'S' }, 'registry: Scout');
  eq(live.employeeKey('admin'), 'quinn', 'registry: the admin key');

  const changed = clone(CFG);
  changed.groups.find((g) => g.id === 'build').employee.role = 'Field operations lead';
  changed.groups.find((g) => g.id === 'build').style.accent = '#123456';
  const ch = world(changed);
  eq(ch.areaEmployee('build').role, 'Field operations lead', 'a changed registry role shows (the registry is read)');
  eq(ch.groupStyle('build').a, '#123456', 'a changed registry accent shows');

  const bad = clone(CFG);
  bad.groups.find((g) => g.id === 'legal').employee.name = '<img src=x onerror=alert(1)>';
  bad.groups.find((g) => g.id === 'it').employee.key = 'mallory';
  bad.groups.find((g) => g.id === 'market').style.accent = 'red;background:url(x)';
  bad.groups.find((g) => g.id === 'admin').style.bg = 'url(https://example.test/x)';
  bad.groups.find((g) => g.id === 'portfolio').style.icon = '"><b>';
  const b = world(bad);
  eq(b.areaEmployee('legal'), b.AREA_EMPLOYEE.legal, 'markup in a name: the constant stands');
  eq(b.employeeKey('it'), 'iris', 'an unknown server key: the constant key stands');
  eq(b.groupStyle('market'), b.GROUP_STYLE.market, 'a non-colour accent: the constant style stands');
  eq(b.groupStyle('admin'), b.GROUP_STYLE.admin, 'a url() tint: the constant style stands');
  eq(b.groupStyle('portfolio'), b.GROUP_STYLE.portfolio, 'markup in an icon: the constant style stands');
}

console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
