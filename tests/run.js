#!/usr/bin/env node
/* tests/run.js — run every test file in tests/ with plain node, one process each, and fail if any fails.

   Every *.js file in this folder is run, except this runner: the *.test.js files, and tests/mini_dom.js, whose own
   self-test proves the test document the board tests draw into. No dependencies, no network.

       node tests/run.js        (also: npm test)       exit 1 if any file fails */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const files = fs.readdirSync(DIR)
  .filter((f) => f.endsWith('.js') && f !== path.basename(__filename))
  .sort((a, b) => (a === 'mini_dom.js' ? -1 : b === 'mini_dom.js' ? 1 : a.localeCompare(b)));   // the DOM's self-test first

if (files.length < 2) {
  console.log('FAIL: found only ' + files.length + ' test file(s) in tests/ — the runner is looking in the wrong place');
  process.exit(1);
}

const results = [];
for (const f of files) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(DIR, f)], { encoding: 'utf8', timeout: 120000 });
  const ms = Date.now() - t0;
  const out = ((r.stdout || '') + (r.stderr || '')).trim();
  const last = out.split('\n').filter(Boolean).pop() || '';
  const pass = r.status === 0;
  results.push({ f, pass });
  console.log((pass ? 'PASS ' : 'FAIL ') + f + '  (' + ms + ' ms)  ' + last);
  if (!pass) console.log(out.split('\n').map((l) => '    ' + l).join('\n') + (r.error ? '\n    ' + r.error.message : ''));
}
const bad = results.filter((r) => !r.pass);
console.log('\n' + (results.length - bad.length) + '/' + results.length + ' test files passed' + (bad.length ? ' — FAILED: ' + bad.map((b) => b.f).join(', ') : ''));
process.exit(bad.length ? 1 : 0);
