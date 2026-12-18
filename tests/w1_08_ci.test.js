'use strict';
/* W1-08 — the board's CI: every pull request runs every test plus the tree checks, and the Pages
   deploy is serialized, honest about a failed marker push, and publishes only the site.
   Plain node, no dependencies. Run:  node tests/w1_08_ci.test.js   (exit code 1 on failure)

     1. board-checks.yml   runs on pull requests and is callable; runs npm test, the strict
                           version-stamp check and the registry check; the old tests.yml is gone
                           (no second workflow repeating npm test on pull requests)
    1b. word check (NP-1)  the private word list comes from the optional FL_PURGE_WORDS secret, is
                           written outside the checkout before npm test and never printed; with a
                           list set, w1_14's word check bites and never prints the word
     2. auto-deploy.yml    concurrency group "pages" never cancelled; no "|| true" in any workflow;
                           Pages needs the shared checks; the upload is _site, never "."; Pages
                           publishes github.sha (the checked commit), not the tip of main, and
                           never waits on the marker push; the marker commit follows the publish;
                           Pages is gated on the current job (main has not moved past the commit)
     2c. current step      run for real (bash + git, local repos): the tip, the tip plus only a
                           marker commit, and a re-run of an old run after main moved on (V1-01);
                           the pages job's own recheck step is the same script, sits before the
                           upload, gates every later step and the marker job, and is run for real
                           too (V2-01: a re-run of only the pages job)
     2b. marker step       run for real (bash + git, local repos): a stale checkout, a lost race
                           with another run's marker (the old pull --rebase conflicted), and a
                           push that can never land (fails red)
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

/* ── 1b. the private word check runs in CI (NP-1) ──────────────────────────────────────────── */
// tests/w1_14_identity_purge.test.js checks the identifying words only when FL_PURGE_WORDS_FILE names
// a list kept outside this public repo. CI gets that list from the optional repository secret
// FL_PURGE_WORDS: written outside the checkout before npm test, only when the secret is set, never
// printed. The deploy passes that one secret to the shared checks (not every secret).
section('1b. private word check in CI (NP-1)');
ok(/^\s{2}workflow_call:\n\s{4}secrets:\n\s{6}FL_PURGE_WORDS:\n\s{8}required: false\s*$/m.test(checksCode),
  'board-checks declares FL_PURGE_WORDS as an optional secret of the call');
const testsJob = checksCode.slice(checksCode.indexOf('\n  tests:\n'), checksCode.indexOf('\n  version-stamp:\n'));
ok(/FL_PURGE_WORDS: \$\{\{ secrets\.FL_PURGE_WORDS \}\}/.test(testsJob), 'the tests job reads the FL_PURGE_WORDS secret');
ok(/if \[ -n "\$FL_PURGE_WORDS" \]; then/.test(testsJob), 'the word file is written only when the secret is set');
ok(/printf '%s\\n' "\$FL_PURGE_WORDS" > "\$RUNNER_TEMP\/fl_purge_words\.txt"/.test(testsJob),
  'the list is written outside the checkout (RUNNER_TEMP)');
ok(/echo "FL_PURGE_WORDS_FILE=\$RUNNER_TEMP\/fl_purge_words\.txt" >> "\$GITHUB_ENV"/.test(testsJob),
  'FL_PURGE_WORDS_FILE is handed to the later steps');
ok(testsJob.indexOf('FL_PURGE_WORDS_FILE=') >= 0 && testsJob.indexOf('FL_PURGE_WORDS_FILE=') < testsJob.indexOf('- run: npm test'),
  'the word file is set up before npm test');
ok(!/echo "\$FL_PURGE_WORDS"|cat "\$RUNNER_TEMP\/fl_purge_words/.test(testsJob), 'the list is never printed to the public log');
const deployCode1b = codeLines(read('.github/workflows/auto-deploy.yml')).join('\n');
const checksJob = (/\n  checks:\n((?: {4}.*\n|\s*\n)*)/.exec(deployCode1b) || [, ''])[1];
ok(/^\s{4}uses: \.\/\.github\/workflows\/board-checks\.yml\n\s{4}secrets:\n\s{6}FL_PURGE_WORDS: \$\{\{ secrets\.FL_PURGE_WORDS \}\}\s*$/m.test(checksJob),
  'the deploy passes the word-list secret to the shared checks');
ok(!/secrets: inherit/.test(deployCode1b), 'the deploy does not hand every secret to the checks');
// Behaviour: with a word list set, the w1_14 word check really bites, and it never prints the word.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'np1-'));
  const run = (words) => {
    const f = path.join(tmp, 'words.txt');
    fs.writeFileSync(f, words.join('\n') + '\n');
    return spawnSync(process.execPath, [path.join(ROOT, 'tests', 'w1_14_identity_purge.test.js')],
      { encoding: 'utf8', timeout: 120000, env: Object.assign({}, process.env, { FL_PURGE_WORDS_FILE: f }) });
  };
  const clean = run(['zzqnotawordzzq']);
  eq(clean.status, 0, 'w1_14 passes with a list whose words appear nowhere');
  ok(!/word check skipped/.test(clean.stdout), 'with FL_PURGE_WORDS_FILE set the word check is not skipped');
  const planted = run(['appointment']);   // a plain word the Calendar page uses, standing in for a private one
  eq(planted.status, 1, 'w1_14 fails when a listed word is on a scanned page');
  ok(!/appointment/i.test((planted.stdout || '') + (planted.stderr || '')), 'the failing run never prints the listed word');
  const pair = run(['zzq notaword', 'your deals']);   // RC2-B1: a two-word line (the deals card says "Your deals")
  eq(pair.status, 1, 'w1_14 fails when a listed two-word name is on a scanned page');
  ok(!/your deals/i.test((pair.stdout || '') + (pair.stderr || '')), 'and never prints it');
  fs.rmSync(tmp, { recursive: true, force: true });
}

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
// The jobs block by block (two-space job keys under `jobs:`), comments removed.
function jobsOf(code) {
  const out = {};
  const body = code.slice(code.indexOf('\njobs:\n') + 7).split('\n');
  let name = null;
  body.forEach((l) => {
    const m = l.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (m) { name = m[1]; out[name] = ''; } else if (name) { out[name] += l + '\n'; }
  });
  return out;
}
const jobs = jobsOf(deployCode);
eq(Object.keys(jobs).sort().join(','), 'checks,current,marker,pages', 'the deploy has exactly the checks, current, pages and marker jobs');
const pagesJob = jobs.pages || '', markerJob = jobs.marker || '', currentJob = jobs.current || '';
// S-1 / S-4 (fix round 1): publish exactly the checked commit, and only after the checks pass.
ok(/^\s{4}needs: \[checks, current\]\s*$/m.test(pagesJob), 'Pages needs the checks and the current gate');
// V1-01 (fix round 2): a re-run of an old run never publishes an older commit over a newer one.
ok(/^\s{4}needs: checks\s*$/m.test(currentJob), 'the current gate runs after the checks');
ok(/^\s{6}current: \$\{\{ steps\.compare\.outputs\.current \}\}\s*$/m.test(currentJob), 'the current gate exports its answer');
ok(/CHECKED_SHA: \$\{\{ github\.sha \}\}/.test(currentJob), 'the current gate compares the checked commit (github.sha)');
ok(/^\s{4}if: github\.ref == 'refs\/heads\/main' && needs\.current\.outputs\.current == 'true'\s*$/m.test(pagesJob),
  'Pages publishes only main, and only while main still carries the checked commit');
ok(/ref: \$\{\{ github\.sha \}\}/.test(pagesJob), 'Pages checks out the commit the checks ran on (github.sha)');
ok(!/ref: main/.test(pagesJob), 'Pages never checks out the tip of main (a newer, unchecked commit)');
// S-2 (fix round 1): publishing never depends on pushing the marker commit to main.
ok(!/needs:[^\n]*marker/.test(pagesJob), 'Pages does not wait on the marker push');
ok(/printf 'Last deployed: %s\\nTriggered by: %s\\nReason: %s\\n'[\s\S]*> _site\/\.last-deployed/.test(pagesJob),
  'the published marker is written into _site for this deploy');
ok(/^\s{4}needs: pages\s*$/m.test(markerJob), 'the marker commit waits for the publish (no marker for a deploy that never happened)');
// V2-01: the marker also needs this attempt of Pages to have really published (was: main only).
ok(/^\s{4}if: github\.ref == 'refs\/heads\/main' && needs\.pages\.outputs\.published == 'true'\s*$/m.test(markerJob),
  'only main is marked, and only when this attempt of Pages published');
// V2-01: "Re-run failed jobs" re-runs only pages, so the current job's answer is the first
// attempt's. Pages asks again itself, after its checkout and before anything is uploaded, and
// every later step runs only on a fresh "current=true".
const pageSteps = ('\n' + pagesJob).split(/\n(?= {6}- name: )/).slice(1).map((b) => ({
  name: (b.match(/^ {6}- name: (.*)$/m) || [, ''])[1].trim(),
  id: (b.match(/^ {8}id: (.*)$/m) || [, ''])[1].trim(),
  cond: (b.match(/^ {8}if: (.*)$/m) || [, ''])[1].trim(),
  body: b,
}));
const stepNames = pageSteps.map((s) => s.name);
const recheckAt = pageSteps.findIndex((s) => s.id === 'recheck');
ok(pageSteps.length >= 6, 'derive-zero: the pages job parsed to ' + pageSteps.length + ' steps');
ok(recheckAt >= 0, 'Pages has its own recheck step');
ok(recheckAt > stepNames.indexOf('Checkout the checked commit') && stepNames.indexOf('Checkout the checked commit') >= 0,
  'the recheck runs after the checkout of the checked commit');
ok(stepNames.indexOf('Upload artifact') > recheckAt && stepNames.indexOf('Deploy to GitHub Pages') > recheckAt,
  'the recheck runs before the upload and the deploy');
ok(recheckAt >= 0 && pageSteps[recheckAt].cond === '' && /CHECKED_SHA: \$\{\{ github\.sha \}\}/.test(pageSteps[recheckAt].body),
  'the recheck always runs (no condition) and compares the checked commit (github.sha)');
pageSteps.forEach((s, i) => {
  if (i > recheckAt) eq(s.cond, "steps.recheck.outputs.current == 'true'", 'Pages step "' + s.name + '" runs only when the recheck says current');
});
ok(pageSteps.slice(recheckAt + 1).length >= 5, 'derive-zero: stamp, assemble, setup, upload and deploy all sit behind the recheck');
ok(!/continue-on-error/.test(deployCode), 'no deploy step is allowed to fail quietly');
ok(/^\s{6}published: \$\{\{ steps\.recheck\.outputs\.current \}\}\s*$/m.test(pagesJob), 'Pages exports whether this attempt published');
ok(!/always\(\)/.test(markerJob), 'the marker is skipped with Pages (no always() forcing it to run)');
// C-1 (fix round 1): the retry regenerates the marker on the newest main instead of rebasing onto it.
ok(!/pull --rebase/.test(deployCode), 'the marker retry never uses git pull --rebase (two markers conflict)');
ok(/for attempt in[\s\S]*git fetch origin main\s*\n\s*git reset --hard origin\/main\s*\n\s*printf 'Last deployed/.test(markerJob),
  'every attempt fetches main, resets to it, then rewrites the marker');
ok(!runLines(deploy).some((l) => /\$\{\{/.test(l)) && !/^\s+(printf|echo)[^\n]*\$\{\{ github\.event\.inputs/m.test(deployCode),
  'the dispatch reason reaches the shell through env, never pasted into a script');
ok(/path: '_site'/.test(deployCode), 'Pages uploads _site');
ok(!/path: '\.'/.test(deployCode), 'Pages never uploads the whole repository');
ok(/git push origin HEAD:main/.test(deployCode), 'the marker push names its branch');
ok(/set -euo pipefail[\s\S]*git commit -m "TARS auto-deploy/.test(deployCode), 'the marker step fails on error');
ok(!/pull_request/.test(deployCode), 'nothing deploys from a pull request');

/* ── 2b. the marker step, run for real against local repositories ─────────────────────────── */
section('2b. marker step behaviour');
// The "Commit marker" run block, exactly as the workflow has it (dedented).
function stepScript(text, stepName) {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim() === '- name: ' + stepName);
  const runAt = lines.findIndex((l, i) => i > at && /^\s+run: \|\s*$/.test(l));
  if (at < 0 || runAt < 0) return '';
  const indent = lines[runAt].match(/^\s*/)[0].length;
  const block = [];
  for (let i = runAt + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() !== '' && l.match(/^\s*/)[0].length <= indent) break;
    block.push(l);
  }
  const pad = Math.min(...block.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
  return block.map((l) => l.slice(pad)).join('\n') + '\n';
}
const markerScript = stepScript(deploy, 'Commit marker');
ok(/git push origin HEAD:main/.test(markerScript), 'derive-zero: the marker script was read from the workflow');
function sh(cmd, cwd, env) {
  return spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', env: Object.assign({}, process.env, env || {}) });
}
const hasBash = sh('command -v git >/dev/null && echo ok', ROOT).stdout === 'ok\n';
if (!hasBash) {
  console.log('  SKIP: no bash with git on this machine; the string checks above still hold');
} else {
  const G = 'git -c user.email=t@example.invalid -c user.name=t -c core.autocrlf=false';
  const MARK = (n) => 'printf "Last deployed: ' + n + '\\nTriggered by: push\\nReason: push to main\\n" > .last-deployed';
  // origin.git has main = X, Y, then run A's marker M_A on Y. `stale` is a clone taken at Y,
  // before M_A landed: the state the old `git pull --rebase` replayed a second marker from.
  function setup(hook) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w108-marker-'));
    const steps = [
      'git init -q --bare -b main origin.git',
      'git clone -q origin.git seed 2>/dev/null',
      'cd seed && ' + MARK('0') + ' && echo x > f && git add . && ' + G + ' commit -qm X && git push -q origin HEAD:main',
      'cd seed && echo y > f && ' + G + ' commit -qam Y && git push -q origin HEAD:main',
      'git clone -q origin.git stale',
      'cd seed && ' + MARK('1') + ' && ' + G + ' commit -qam M_A && git push -q origin HEAD:main',
      // a second marker another run pushes WHILE ours is mid-flight (used by the race hook)
      'cd seed && ' + MARK('2') + ' && ' + G + ' commit -qam M_C && git push -q origin HEAD:refs/heads/race-src',
    ];
    for (const s of steps) {
      const r = sh(s, dir);
      if (r.status !== 0) { ok(false, 'setup step failed: ' + s + ' ' + r.stderr); return null; }
    }
    if (hook) {
      const hp = path.join(dir, 'origin.git', 'hooks', 'pre-receive');
      fs.writeFileSync(hp, hook);
      fs.chmodSync(hp, 0o755);
    }
    return dir;
  }
  const ENV = { DEPLOYED_AT: '2099-01-01 00:00:00 UTC', EVENT_NAME: 'workflow_dispatch', REASON: 'test run', MARKER_RETRY_SLEEP: '0' };
  const WANT = 'Last deployed: 2099-01-01 00:00:00 UTC\nTriggered by: workflow_dispatch\nReason: test run\n';
  function runMarker(dir) {
    const scriptPath = path.join(dir, 'marker.sh');
    fs.writeFileSync(scriptPath, markerScript.replace(/^git config /gm, 'git config --local '));
    return sh('bash ../marker.sh', path.join(dir, 'stale'), ENV);
  }
  function originShow(dir, what) { return sh('git --git-dir=origin.git ' + what, dir).stdout; }

  // (a) a stale checkout: the first push lands on top of the newest main, no conflict
  let dir = setup(null);
  if (dir) {
    const r = runMarker(dir);
    eq(r.status, 0, 'a stale checkout still pushes its marker (' + (r.stdout + r.stderr).trim().split('\n').pop() + ')');
    eq(originShow(dir, 'show main:.last-deployed'), WANT, 'main carries exactly this deploy\'s marker');
    eq(originShow(dir, 'log -1 --format=%s main^'), 'M_A\n', 'the marker sits on top of the marker the other run pushed');
  }

  // (b) the C-1 race: our first push is rejected while another run's marker lands on main.
  // The old loop's `git pull --rebase` conflicted here and the run went red; the new one
  // refetches, rewrites and pushes.
  const raceHook = '#!/bin/sh\n' +
    'if [ ! -f "$GIT_DIR/raced" ]; then\n' +
    '  touch "$GIT_DIR/raced"\n' +
    '  ( unset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES;\n' +
    '    git update-ref refs/heads/main refs/heads/race-src )\n' +
    '  echo "rejected: another marker landed" >&2\n' +
    '  exit 1\n' +
    'fi\n' +
    'exit 0\n';
  dir = setup(raceHook);
  if (dir) {
    const r = runMarker(dir);
    ok(fs.existsSync(path.join(dir, 'origin.git', 'raced')), 'the race really happened (first push rejected)');
    eq(originShow(dir, 'log -1 --format=%s main^'), 'M_C\n', 'derive-zero: the competing marker landed on main during the run');
    eq(r.status, 0, 'a lost race is retried on the newest main and succeeds (' + (r.stdout + r.stderr).trim().split('\n').pop() + ')');
    eq(originShow(dir, 'show main:.last-deployed'), WANT, 'after the race main carries this deploy\'s marker');
    ok(/lost a race with main/.test(r.stdout), 'the retry says why it retried');
  }

  // (c) a push that can never land (e.g. branch protection) fails the step honestly, in red
  dir = setup('#!/bin/sh\necho "protected branch" >&2\nexit 1\n');
  if (dir) {
    const r = runMarker(dir);
    eq(r.status, 1, 'a marker that cannot be pushed fails the step (no || true)');
    ok(/::error::could not push the deploy marker/.test(r.stdout), 'the failure says what failed');
    eq(originShow(dir, 'log -1 --format=%s main'), 'M_A\n', 'main is left as it was');
  }
}

/* ── 2c. the current gate, run for real against local repositories (V1-01) ─────────────────── */
section('2c. current gate behaviour');
const compareScript = stepScript(deploy, 'Compare with the newest main');
ok(/git fetch --no-tags --depth=1 origin main/.test(compareScript), 'derive-zero: the compare script was read from the workflow');
// V2-01: the pages job's recheck is the very same script, so everything proved below holds for it.
const recheckScript = stepScript(deploy, 'Check main again before publishing');
ok(/git diff --name-only "\$CHECKED_SHA" "\$tip" -- \. ':\(exclude\)\.last-deployed'/.test(recheckScript),
  'derive-zero: the recheck script was read from the workflow');
eq(recheckScript, compareScript, 'the pages recheck and the current gate run the same script');
if (!hasBash) {
  console.log('  SKIP: no bash with git on this machine; the string checks above still hold');
} else {
  const G2 = 'git -c user.email=t@example.invalid -c user.name=t -c core.autocrlf=false';
  const MK = (n) => 'printf "Last deployed: ' + n + '\\n" > .last-deployed';
  // origin.git main: A (code), M_A (marker on A), B (code), M_B (marker on B).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w108-current-'));
  const steps = [
    'git init -q --bare -b main origin.git',
    'git clone -q origin.git seed 2>/dev/null',
    'cd seed && ' + MK('0') + ' && echo a > index.html && git add . && ' + G2 + ' commit -qm A && git push -q origin HEAD:main',
    'cd seed && ' + MK('1') + ' && ' + G2 + ' commit -qam M_A && git push -q origin HEAD:main',
    'cd seed && echo b > index.html && ' + G2 + ' commit -qam B && git push -q origin HEAD:main',
  ];
  let setupOk = true;
  for (const s of steps) {
    const r = sh(s, dir);
    if (r.status !== 0) { ok(false, 'setup step failed: ' + s + ' ' + r.stderr); setupOk = false; break; }
  }
  if (setupOk) {
    const sha = (rev) => sh('git --git-dir=origin.git rev-parse ' + rev, dir).stdout.trim();
    const A = sha('main~2'), MA = sha('main~1'), B = sha('main');
    fs.writeFileSync(path.join(dir, 'compare.sh'), compareScript);
    fs.writeFileSync(path.join(dir, 'recheck.sh'), recheckScript);
    // Run the step the way the job does: a checkout of the checked commit, then the script.
    function gate(checked, label, script) {
      const work = path.join(dir, 'work-' + label);
      const c = sh('git clone -q origin.git work-' + label + ' && cd work-' + label + ' && git checkout -q ' + checked, dir);
      if (c.status !== 0) { ok(false, label + ': checkout failed ' + c.stderr); return null; }
      const outFile = path.join(dir, 'out-' + label);
      fs.writeFileSync(outFile, '');
      const r = sh('bash ../' + (script || 'compare.sh'), work, { CHECKED_SHA: checked, GITHUB_OUTPUT: outFile });
      return { status: r.status, out: r.stdout + r.stderr, result: fs.readFileSync(outFile, 'utf8') };
    }
    let r = gate(B, 'tip');
    if (r) {
      eq(r.status, 0, 'the tip of main: the gate step succeeds (' + r.out.trim().split('\n').pop() + ')');
      eq(r.result, 'current=true\n', 'the tip of main is published');
    }
    // an old run re-run after B was pushed (the V1-01 rollback): A must not be published
    r = gate(A, 'old');
    if (r) {
      eq(r.status, 0, 'a re-run of an old run: the gate step itself succeeds (a skip, not a failure)');
      eq(r.result, 'current=false\n', 'a re-run of an old run after main moved on is NOT published (no rollback)');
      ok(/::notice::not publishing/.test(r.out), 'the skip says why, as a notice');
    }
    // B's own marker lands; a re-run of B's run still publishes B (only the marker changed)
    const m = sh('cd seed && ' + MK('2') + ' && ' + G2 + ' commit -qam M_B && git push -q origin HEAD:main', dir);
    ok(m.status === 0, 'derive-zero: the marker commit M_B landed on main');
    r = gate(B, 'marked');
    if (r) eq(r.result, 'current=true\n', 'a commit whose only later change on main is the marker is still published');
    // and A is still refused even though the newest commit on main is a marker commit
    r = gate(A, 'old-marked');
    if (r) eq(r.result, 'current=false\n', 'an old commit stays refused when main ends in a marker commit');
    // V2-01, the sequence itself: run 1 (commit A) passed its current job while A was the tip,
    // then its pages job failed. B was pushed and published. "Re-run failed jobs" on run 1
    // re-runs only pages: the current job's old "true" is reused, so the step that decides is
    // the recheck inside pages. It must refuse A and still allow B.
    r = gate(A, 'rerun-pages-old', 'recheck.sh');
    if (r) {
      eq(r.status, 0, 'pages re-run of an old run: the recheck step succeeds (a skip, not a failure)');
      eq(r.result, 'current=false\n', 'pages re-run of an old run: the recheck refuses the older commit (no rollback)');
      ok(/::notice::not publishing/.test(r.out), 'pages re-run of an old run: the skip says why');
    }
    r = gate(B, 'rerun-pages-tip', 'recheck.sh');
    if (r) eq(r.result, 'current=true\n', 'pages re-run of the newest run: the recheck lets it publish');
    ok(MA !== A, 'derive-zero: the setup history has distinct commits');
  }
}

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
// PG11: TCC_LAST_BUMP.md is an end-of-day session note (operator name, vault paths): not served
['tests', 'scripts', '.github', 'README.md', 'package.json', 'TARS_BOOT_COMMAND.txt', 'TCC_LAST_BUMP.md'].forEach((p) => {
  ok(!copied.some((c) => c === p || c.startsWith(p + '/')), p + ' is not published');
});
ok(copied.includes('.last-deployed'), 'the deploy marker is published (the live copy verifies a deploy)');
ok(copied.includes('CNAME'), 'CNAME is published (the custom domain)');
// W6 read-back 2026-12-18: account/ (opened by flAuth.openSecurity) was never copied, so the live
// Account page answered 404. Every top-level folder holding a page (index.html) is published.
const pageDirs = fs.readdirSync(ROOT, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith('.') && fs.existsSync(path.join(ROOT, e.name, 'index.html')))
  .map((e) => e.name);
ok(pageDirs.includes('account'), 'derive-zero: the page-folder scan finds account/');
pageDirs.forEach((d) => ok(covered(d + '/index.html'), 'the page folder ' + d + '/ is published'));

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
