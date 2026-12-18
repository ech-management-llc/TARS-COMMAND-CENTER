'use strict';
/* W6-INT review RX-5 — scripts/stamp_versions.py stamps the Account page's own scripts (account/account.js and
   account/account-data.js) with the one version, so the single end-of-wave stamp cannot leave them behind.
   Plain node, no dependencies; runs the real script with python on made-up trees in a temp folder (skipped, loudly,
   if python 3 is absent; the CI version-stamp job still runs it).
   Run:  node tests/w6_int_stamp_account.test.js   (exit code 1 on failure)

   1. A stamp moves account.js?v= and account-data.js?v= with every other include; ../shared and ../config are
      handled as before (env.js stays bare).
   2. --check --strict fails when only an Account page script is on another version, and names it by its path.
   3. The real tree: the scan sees both Account page scripts. */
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

function tree(v) {
  v = Object.assign({ shell: 'A', account: 'A', data: 'A', cache: 'A' }, v || {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w6int-stamp-acct-'));
  const w = (rel, txt) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), txt); };
  w('index.html', '<script src="app.js?v=' + v.shell + '"></script><script src="shared/fl-api.js?v=' + v.shell + '"></script>');
  w('account/index.html',
    '<script src="../config/env.js"></script>\n<script src="../shared/fl-auth.js?v=' + v.shell + '"></script>\n' +
    '<script src="account.js?v=' + v.account + '"></script>\n<script src="../shared/fl-api.js?v=' + v.shell + '"></script>\n' +
    '<script src="account-data.js?v=' + v.data + '"></script>\n');
  w('sw.js', "const CACHE_NAME = 'tcc-tilehome-live-" + v.cache + "';\n");
  return dir;
}
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');

if (!PY) {
  console.log('  SKIP: no python 3 on this machine; the CI version-stamp job runs the real check');
} else {
  section('1. one stamp moves the Account page scripts too');
  {
    const dir = tree({ shell: '20990101a', account: '20970101a', data: '20980101a', cache: '20990101a' });
    let r = run(['--root', dir, '20990202b']);
    eq(r.status, 0, 'the stamp runs');
    const html = read(dir, 'account/index.html');
    ok(html.indexOf('src="account.js?v=20990202b"') >= 0, 'account.js?v= is stamped');
    ok(html.indexOf('src="account-data.js?v=20990202b"') >= 0, 'account-data.js?v= is stamped');
    ok(html.indexOf('src="../shared/fl-auth.js?v=20990202b"') >= 0 && html.indexOf('src="../shared/fl-api.js?v=20990202b"') >= 0, 'the shared includes are stamped as before');
    ok(html.indexOf('src="../config/env.js"') >= 0, 'env.js stays bare');
    r = run(['--root', dir, '--check', '--strict']);
    eq(r.status, 0, 'after one stamp the strict check passes (' + r.out.trim() + ')');
  }

  section('2. strict fails on an Account page script alone');
  {
    let r = run(['--root', tree({ account: '20980101a' }), '--check', '--strict']);
    eq(r.status, 1, 'only account.js on another version fails');
    r = run(['--root', tree({ data: '20980101a' }), '--check', '--strict']);
    eq(r.status, 1, 'only account-data.js on another version fails');
    r = run(['--root', tree({ data: '20980101a' }), '--check']);
    ok(/account\/account-data\.js\s+20980101a/.test(r.out), 'the report names it by its path');
    r = run(['--root', tree(), '--check', '--strict']);
    eq(r.status, 0, 'one version everywhere passes');
  }

  section('3. the real tree is scanned the same way');
  {
    const r = run(['--check']);
    eq(r.status, 0, 'plain --check only reports');
    ok(/account\/account\.js\s/.test(r.out) && /account\/account-data\.js\s/.test(r.out), 'both Account page scripts are seen');
  }
}

console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
