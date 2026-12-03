'use strict';
/* W1-08 — the board's CI: every pull request runs every test plus the tree checks, and the Pages
   deploy is serialized, honest about a failed marker push, and publishes only the site.
   Plain node, no dependencies. Run:  node tests/w1_08_ci.test.js   (exit code 1 on failure)

     1. board-checks.yml   runs on pull requests and is callable; runs npm test, the strict
                           version-stamp check and the registry check; the old tests.yml is gone
                           (no second workflow repeating npm test on pull requests)
     2. auto-deploy.yml    concurrency group "pages" never cancelled; no "|| true" in any workflow;
                           Pages needs the shared checks; the upload is _site, never "."
     3. _site contents     every file sw.js precaches and every drilldown page the registry opens
                           is inside what the "Assemble the site" step copies, every copied path
                           exists, and tests/, scripts/, .github/ and README.md stay out
     4. check_registry     the real registry passes; made-up broken registries fail on each rule
     5. stamp --strict     on made-up trees: one version everywhere passes; two versions, an include
                           with no ?v=, a CACHE_NAME on another version, or nothing to scan fails
                           (runs the real script with python; skipped, loudly, if python is absent) */
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const WF = path.join(ROOT, '.github', 'workflows');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

// Lines of a workflow with comments removed (so prose that quotes code never counts as code).
function codeLines(text) {
  return text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s+#.*$/, ''));
}
function runLines(text) {
  return codeLines(text).map((l) => l.trim()).filter((l) => l.startsWith('- run:') || l.startsWith('run:'))
    .map((l) => l.replace(/^-?\s*run:\s*/, ''));
}

/* ── 1. board-checks.yml ─────────────────────────────────────────────────────────────────── */
section('1. board-checks.yml');
const wfFiles = fs.readdirSync(WF).filter((f) => /\.ya?ml$/.test(f)).sort();
ok(wfFiles.includes('board-checks.yml'), 'board-checks.yml exists');
ok(!wfFiles.includes('tests.yml'), 'the old tests.yml is folded into board-checks.yml, not kept beside it');
const checks = read('.github/workflows/board-checks.yml');
const checksCode = codeLines(checks).join('\n');
ok(/^\s{2}pull_request:/m.test(checksCode), 'board-checks runs on pull requests');
ok(/^\s{2}workflow_call:/m.test(checksCode), 'board-checks can be called by the deploy');
const checkRuns = runLines(checks);
ok(checkRuns.includes('npm test'), 'board-checks runs npm test');
ok(checkRuns.includes('python scripts/stamp_versions.py --check --strict'), 'board-checks runs the strict version-stamp check');
ok(checkRuns.includes('node scripts/check_registry.js'), 'board-checks runs the registry/drilldown check');
ok(!/continue-on-error/.test(checksCode), 'no board check is allowed to fail quietly');
eq(JSON.parse(read('package.json')).scripts.test, 'node tests/run.js', 'npm test is the runner over every file in tests/');
const prWorkflows = wfFiles.filter((f) => /^\s{2}pull_request:/m.test(codeLines(read('.github/workflows/' + f)).join('\n')));
eq(JSON.stringify(prWorkflows), JSON.stringify(['board-checks.yml']), 'exactly one workflow runs on pull requests');

/* ── 2. auto-deploy.yml ──────────────────────────────────────────────────────────────────── */
section('2. auto-deploy.yml');
const deploy = read('.github/workflows/auto-deploy.yml');
const deployCode = codeLines(deploy).join('\n');
ok(/^concurrency:\n\s+group: pages\n\s+cancel-in-progress: false$/m.test(deployCode),
  'workflow-level concurrency group "pages", never cancelled');
wfFiles.forEach((f) => {
  ok(!/\|\|\s*true/.test(codeLines(read('.github/workflows/' + f)).join('\n')), f + ' has no "|| true" hiding a failure');
});
ok(/uses: \.\/\.github\/workflows\/board-checks\.yml/.test(deployCode), 'the deploy calls the shared board checks');
ok(/needs: \[checks, deploy\]/.test(deployCode), 'Pages needs the checks and the marker job');
ok(/path: '_site'/.test(deployCode), 'Pages uploads _site');
ok(!/path: '\.'/.test(deployCode), 'Pages never uploads the whole repository');
ok(/git push origin HEAD:main/.test(deployCode), 'the marker push names its branch');
ok(/set -euo pipefail[\s\S]*git commit -m "TARS auto-deploy/.test(deployCode), 'the marker step fails on error');
ok(!/pull_request/.test(deployCode), 'nothing deploys from a pull request');

/* ── 3. what _site carries ───────────────────────────────────────────────────────────────── */
section('3. _site contents');
// Rebuild the copy list from the "Assemble the site" step: join backslash continuations, then
// read the arguments of every `cp` into _site/.
const assemble = deploy.slice(deploy.indexOf('- name: Assemble the site'), deploy.indexOf('- name: Setup Pages'));
ok(assemble.length > 0, 'the Assemble the site step exists before Setup Pages');
const joined = assemble.replace(/\\\r?\n/g, ' ');
const copied = [];
joined.split(/\r?\n/).forEach((l) => {
  const m = l.trim().match(/^cp\s+(?:-r\s+)?(.+?)\s+_site\/$/);
  if (m) m[1].split(/\s+/).forEach((p) => copied.push(p));
});
ok(copied.length >= 15, 'derive-zero: the copy list parsed to ' + copied.length + ' entries');
copied.forEach((p) => ok(fs.existsSync(path.join(ROOT, p)), 'copied path exists in the repo: ' + p));
function covered(rel) {
  const r = rel.replace(/^\.\//, '').split('#')[0].split('?')[0];
  if (r === '') return true;                                  // './' is index.html
  return copied.some((p) => r === p || r.startsWith(p.replace(/\/$/, '') + '/'));
}
const sw = read('sw.js');
const assetsBody = (sw.match(/const ASSETS = \[([\s\S]*?)\];/) || [, ''])[1]
  .split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n');   // comments hold apostrophes
const assets = assetsBody.match(/'[^'\n]+'/g) || [];
ok(assets.length > 20, 'derive-zero: sw.js ASSETS parsed to ' + assets.length + ' entries');
assets.map((a) => a.slice(1, -1)).forEach((a) => ok(covered(a), 'sw.js precaches ' + a + ' and _site carries it'));
const reg = JSON.parse(read('config/layers.json'));
const drills = reg.layers.map((l) => l.drilldown).filter(Boolean);
ok(drills.length > 20, 'derive-zero: the registry has ' + drills.length + ' drilldowns');
drills.forEach((d) => ok(covered(d), 'the registry opens ' + d + ' and _site carries it'));
['tests', 'scripts', '.github', 'README.md', 'package.json', 'TARS_BOOT_COMMAND.txt'].forEach((p) => {
  ok(!copied.some((c) => c === p || c.startsWith(p + '/')), p + ' is not published');
});
ok(copied.includes('.last-deployed'), 'the deploy marker is published (the live copy verifies a deploy)');
ok(copied.includes('CNAME'), 'CNAME is published (the custom domain)');

/* ── 4. scripts/check_registry.js ────────────────────────────────────────────────────────── */
section('4. check_registry');
const { checkRegistry } = require(path.join(ROOT, 'scripts', 'check_registry.js'));
const real = checkRegistry(ROOT);
eq(real.problems.length, 0, 'the real registry has no problems' + (real.problems.length ? ': ' + real.problems.join('; ') : ''));
ok(real.checked > 20, 'the real registry check looked at ' + real.checked + ' drilldowns');

function tree(registry, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w108-reg-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'layers.json'), typeof registry === 'string' ? registry : JSON.stringify(registry));
  (files || []).forEach((f) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), '<!doctype html>');
  });
  return dir;
}
const G = [{ id: 'portfolio', label: 'PORTFOLIO' }];
const good = { groups: G, layers: [
  { id: 'rent-roll', group: 'portfolio', drilldown: './layers/rent-roll/artifact/index.html' },
  { id: 'rates', group: 'portfolio', drilldown: './layers/market-info/artifact/index.html?m=rate#top' },
  { id: 'glance', group: 'portfolio', drilldown: null }] };
const goodFiles = ['layers/rent-roll/artifact/index.html', 'layers/market-info/artifact/index.html'];
const g = checkRegistry(tree(good, goodFiles));
eq(g.problems.length, 0, 'a made-up good registry passes' + (g.problems.length ? ': ' + g.problems.join('; ') : ''));
eq(g.checked, 2, 'a null drilldown is glance-only and not checked; a query string is stripped');
function fails(label, registry, files, needle) {
  const r = checkRegistry(tree(registry, files));
  ok(r.problems.some((p) => p.indexOf(needle) >= 0), label + ' (problems: ' + JSON.stringify(r.problems) + ')');
}
fails('a missing drilldown page fails', good, goodFiles.slice(0, 1), 'does not exist');
fails('invalid JSON fails', '{ not json', [], 'could not be read as JSON');
fails('an undeclared group fails', { groups: G, layers: [{ id: 'x', group: 'nowhere', drilldown: null }] }, [], 'not declared');
fails('a duplicate id fails', { groups: G, layers: [{ id: 'x', group: 'portfolio' }, { id: 'x', group: 'portfolio' }] }, [], 'more than once');
fails('a layer with no id fails', { groups: G, layers: [{ group: 'portfolio' }] }, [], 'has no id');
fails('a drilldown outside layers/ fails', { groups: G, layers: [{ id: 'x', group: 'portfolio', drilldown: '../../etc/passwd' }] }, [], 'not a relative path inside layers/');
fails('an absolute URL drilldown fails', { groups: G, layers: [{ id: 'x', group: 'portfolio', drilldown: 'https://evil.example/' }] }, [], 'not a relative path inside layers/');
fails('a drilldown pointing at a folder fails', { groups: G, layers: [{ id: 'x', group: 'portfolio', drilldown: './layers/rent-roll/artifact' }] }, goodFiles, 'does not exist');
fails('no layers fails', { groups: G, layers: [] }, [], 'declares no layers');

/* ── 5. stamp_versions.py --check --strict ───────────────────────────────────────────────── */
section('5. stamp_versions --strict');
function findPython() {
  for (const exe of ['python3', 'python']) {
    const r = spawnSync(exe, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
    if (r.status === 0 && String(r.stdout).trim() === '3') return exe;
  }
  return null;
}
const PY = findPython();
if (!PY) {
  console.log('  SKIP: no python 3 on this machine; the CI version-stamp job runs the real check');
} else {
  const SCRIPT = path.join(ROOT, 'scripts', 'stamp_versions.py');
  function stampTree(shellVer, tileVer, cacheVer, opts) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w108-stamp-'));
    const inc = (v) => (v === null ? '' : '?v=' + v);
    fs.writeFileSync(path.join(dir, 'index.html'),
      opts && opts.empty ? '<!doctype html>' : '<script src="app.js' + inc(shellVer) + '"></script><script src="shared/fl-api.js' + inc(shellVer) + '"></script>');
    fs.mkdirSync(path.join(dir, 'layers', 'rent-roll', 'artifact'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'layers', 'rent-roll', 'artifact', 'index.html'),
      opts && opts.empty ? '<!doctype html>' : '<script src="../../../shared/fl-api.js' + inc(tileVer) + '"></script>');
    fs.writeFileSync(path.join(dir, 'sw.js'), "const CACHE_NAME = 'tcc-tilehome-live-" + cacheVer + "';\n");
    return dir;
  }
  function strict(dir) {
    const r = spawnSync(PY, [SCRIPT, '--root', dir, '--check', '--strict'], { encoding: 'utf8', env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }) });
    return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
  }
  let r = strict(stampTree('20990101a', '20990101a', '20990101a'));
  eq(r.status, 0, 'one version on every include and in CACHE_NAME passes (' + r.out.trim() + ')');
  r = strict(stampTree('20990101a', '20990101b', '20990101a'));
  eq(r.status, 1, 'two include versions fail');
  ok(/2 versions in use/.test(r.out), 'the failure names the versions in use');
  r = strict(stampTree('20990101a', null, '20990101a'));
  eq(r.status, 1, 'an include with no ?v= fails');
  r = strict(stampTree('20990101a', '20990101a', '20990102a'));
  eq(r.status, 1, 'CACHE_NAME on another version fails');
  ok(/CACHE_NAME is at 20990102a/.test(r.out), 'the failure names the CACHE_NAME version');
  r = strict(stampTree('x', 'x', '20990101a', { empty: true }));
  eq(r.status, 1, 'nothing to scan fails (derive-zero), never a pass');
  const plain = spawnSync(PY, [SCRIPT, '--root', stampTree('20990101a', '20990101b', '20990101a'), '--check'], { encoding: 'utf8', env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }) });
  eq(plain.status, 0, 'plain --check with no target still only reports (unchanged behaviour)');
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
