#!/usr/bin/env node
/* tests/run.js — run every test file in tests/ with plain node, one process each, and fail if any fails.

   Every *.js file in this folder is run, except this runner: the *.test.js files, and tests/mini_dom.js, whose own
   self-test proves the test document the board tests draw into. No dependencies, no network.

       node tests/run.js        (also: npm test)       exit 1 if any file fails */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const DIR = __dirname;
const files = fs.readdirSync(DIR)
  .filter((f) => f.endsWith('.js') && f !== path.basename(__filename))
  .sort((a, b) => (a === 'mini_dom.js' ? -1 : b === 'mini_dom.js' ? 1 : a.localeCompare(b)));   // the DOM's self-test first

if (files.length < 2) {
  console.log('FAIL: found only ' + files.length + ' test file(s) in tests/ — the runner is looking in the wrong place');
  process.exit(1);
}

const results = [];
function one(f) {
  const t0 = Date.now();
  return new Promise((done) => execFile(process.execPath, [path.join(DIR, f)], { encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 26 }, (err, stdout, stderr) => {
    const out = ((stdout || '') + (stderr || '')).trim();
    const last = out.split('\n').filter(Boolean).pop() || '';
    results.push({ f, pass: !err });
    console.log((err ? 'FAIL ' : 'PASS ') + f + '  (' + (Date.now() - t0) + ' ms)  ' + last);
    if (err) console.log(out.split('\n').map((l) => '    ' + l).join('\n') + '\n    ' + (err.killed ? 'stopped after 120 s' : 'exit code ' + err.code));
    done();
  }));
}
// the files share nothing, so a few run at once: half this computer's processors, eight at most
const LANES = Math.max(1, Math.min(8, Math.floor(require('os').cpus().length / 2)));
const queue = files.slice();
Promise.all(Array.from({ length: LANES }, async () => { while (queue.length) await one(queue.shift()); })).then(() => {
const bad = results.filter((r) => !r.pass);
console.log('\n' + (results.length - bad.length) + '/' + results.length + ' test files passed' + (bad.length ? ' — FAILED: ' + bad.map((b) => b.f).join(', ') : ''));
process.exit(bad.length || results.length !== files.length ? 1 : 0);
});
