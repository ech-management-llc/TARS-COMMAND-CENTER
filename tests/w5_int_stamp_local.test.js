'use strict';
/* W5-INT (W5-12 follow-up) — scripts/stamp_versions.py stamps every drill-in page, not only index.html, and the
   page-own scripts that already carry a ?v= token. Plain node, no dependencies; runs the real script with python on
   made-up trees in a temp folder (skipped, loudly, if python 3 is absent; the CI version-stamp job still runs it).
   Run:  node tests/w5_int_stamp_local.test.js   (exit code 1 on failure)

   1. A second page in a layer folder (layers/rent-roll/artifact/import.html) is stamped and checked like index.html.
   2. A page-own `./people.js?v=` and `roadmap.js?v=` token is stamped and checked; a bare page-own script
      (navigator.js) stays bare and is never reported as "(none)"; a script in another folder is untouched.
   3. --check --strict fails when only a page-own token or only the second page is on another version.
   4. The real tree: the scan sees import.html's shared include and people.js. */
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'stamp_versions.py');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

function findPython() {
  for (const exe of ['python3', 'python']) {
    const r = spawnSync(exe, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
    if (r.status === 0 && String(r.stdout).trim() === '3') return exe;
  }
  return null;
}
const PY = findPython();
const ENV = Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' });
function run(args) {
  const r = spawnSync(PY, [SCRIPT].concat(args), { encoding: 'utf8', env: ENV });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

// A made-up tree: the shell, two pages in rent-roll, an Employees page with a page-own ?v= script and a bare one.
function tree(v) {
  v = Object.assign({ shell: 'A', importPage: 'A', people: 'A', roadmap: 'A', cache: 'A' }, v || {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w5int-stamp-'));
  const w = (rel, txt) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), txt); };
  w('index.html', '<script src="app.js?v=' + v.shell + '"></script><script src="shared/fl-api.js?v=' + v.shell + '"></script>');
  w('layers/rent-roll/artifact/index.html', '<script src="../../../shared/fl-api.js?v=' + v.shell + '"></script>');
  w('layers/rent-roll/artifact/import.html', '<script src="../../../shared/fl-rent-import.js?v=' + v.importPage + '"></script>\n');
  w('layers/employees/artifact/index.html',
    '<script src="../../../shared/fl-api.js?v=' + v.shell + '"></script>\n<script src="./people.js?v=' + v.people + '"></script>\n' +
    '<script src="navigator.js"></script>\n<script src="../../other/thing.js?v=KEEP"></script>\n');
  w('layers/learn-coach/artifact/index.html', '<script src="roadmap.js?v=' + v.roadmap + '"></script>\n');
  w('sw.js', "const CACHE_NAME = 'tcc-tilehome-live-" + v.cache + "';\n");
  return dir;
}
function read(dir, rel) { return fs.readFileSync(path.join(dir, rel), 'utf8'); }

if (!PY) {
  console.log('  SKIP: no python 3 on this machine; the CI version-stamp job runs the real check');
} else {
  section('1. every page in a layer folder is stamped, not only index.html');
  {
    const dir = tree({ shell: '20990101a', importPage: '20980101a', people: '20980101a', roadmap: '20970101a', cache: '20990101a' });
    let r = run(['--root', dir, '--check', '--strict']);
    eq(r.status, 1, 'before stamping, the older import page and page-own tokens are drift (' + r.out.trim().split('\n').pop() + ')');
    r = run(['--root', dir, '20990202b']);
    eq(r.status, 0, 'the stamp runs');
    ok(read(dir, 'layers/rent-roll/artifact/import.html').indexOf('shared/fl-rent-import.js?v=20990202b"') > 0, 'import.html is stamped');

    section('2. page-own ?v= tokens are stamped; bare page-own scripts and other folders are left alone');
    const emp = read(dir, 'layers/employees/artifact/index.html');
    ok(emp.indexOf('src="./people.js?v=20990202b"') >= 0, './people.js?v= is stamped and keeps its ./');
    ok(emp.indexOf('src="navigator.js"') >= 0, 'a bare page-own script stays bare');
    ok(emp.indexOf('src="../../other/thing.js?v=KEEP"') >= 0, 'a script in another folder is not touched');
    ok(read(dir, 'layers/learn-coach/artifact/index.html').indexOf('src="roadmap.js?v=20990202b"') >= 0, 'roadmap.js?v= (no ./) is stamped');
    eq(read(dir, 'sw.js'), "const CACHE_NAME = 'tcc-tilehome-live-20990202b';\n", 'CACHE_NAME moves with it');
    r = run(['--root', dir, '--check', '--strict']);
    eq(r.status, 0, 'after one stamp the strict check passes (' + r.out.trim() + ')');
    r = run(['--root', dir, '--check']);
    ok(/layers\/employees\/artifact\/people\.js\s+20990202b/.test(r.out), 'the report names the page-own script by its path');
    ok(!/navigator\.js/.test(r.out) && !/\(none\)/.test(r.out), 'a bare page-own script is never reported as missing a token');
  }

  section('3. strict fails on a page-own token or a second page alone');
  {
    let r = run(['--root', tree({ people: '20980101a' }), '--check', '--strict']);
    eq(r.status, 1, 'only ./people.js on another version fails');
    ok(/2 versions in use/.test(r.out), 'and names the versions');
    r = run(['--root', tree({ importPage: '20980101a' }), '--check', '--strict']);
    eq(r.status, 1, 'only import.html on another version fails');
    r = run(['--root', tree(), '--check', '--strict']);
    eq(r.status, 0, 'one version everywhere passes');
  }

  section('4. the real tree is scanned the same way');
  {
    const r = run(['--check']);
    eq(r.status, 0, 'plain --check only reports');
    ok(/shared\/fl-rent-import\.js\s/.test(r.out), 'import.html\'s shared include is seen (W5-12)');
    ok(/layers\/employees\/artifact\/people\.js\s/.test(r.out), 'the Employees page-own people.js token is seen');
  }
}

console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
