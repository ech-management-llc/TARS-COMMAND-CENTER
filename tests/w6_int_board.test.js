'use strict';
/* Wave 6 integration (step 6A) — the two board wiring items the W6-01 and W6-04 builders left for the integrator:
     1  sw.js precaches './config/env.js' beside './config/layers.json' (W6-01), once, and the file exists
     2  flSignup.create(email, password, accessCode, companyName) sends company_name only when it is a non-empty
        string (W6-04); three-argument callers send exactly the body they sent before
   Plain node, no dependencies: sw.js runs in a fake service-worker scope and shared/fl-api.js in a fake window with a
   fake fetch that records every request. Nothing reaches a network. Made-up data only (the fictitious "Rivergate" set).
   Run:  node tests/w6_int_board.test.js   (exit code 1 on failure) */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const API_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const BASE = 'https://api.rivergate.test';

function swAssets() {
  const self = { __SW_TEST__: {}, addEventListener() {}, location: { origin: 'https://board.rivergate.test' } };
  self.self = self;
  vm.runInContext(SW_SRC, vm.createContext(Object.assign(self, { console, URL, Promise, Response: function () {}, caches: {}, fetch() {} })),
    { filename: 'sw.js' });
  return (self.__SW_TEST__.exports || {}).ASSETS || [];
}

function makeWorld(answer) {
  const calls = [];
  const win = {
    console, setTimeout, clearTimeout, URL,
    FL_API_BASE: BASE,
    localStorage: { length: 0, key: () => null, getItem: () => null, setItem() {}, removeItem() {} },
    FormData: function () {},
    fetch: async (url, init) => {
      init = init || {};
      calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body === undefined ? undefined : JSON.parse(init.body) });
      if (answer === 'throw') throw new Error('network');
      const r = answer || { status: 201, body: { user_id: 'u-1' } };
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
  };
  win.window = win;
  vm.runInContext(API_SRC, vm.createContext(win), { filename: 'fl-api.js' });
  return { win, calls };
}

async function main() {
  section('1. sw.js precaches config/env.js beside config/layers.json');
  {
    const assets = swAssets();
    ok(assets.length > 40, 'derive-zero: sw.js lists ' + assets.length + ' precached files');
    eq(assets.filter((a) => a === './config/env.js').length, 1, 'config/env.js is precached exactly once');
    const li = assets.indexOf('./config/layers.json');
    ok(li >= 0, 'config/layers.json is still precached');
    eq(assets.indexOf('./config/env.js'), li + 1, 'config/env.js sits right beside config/layers.json');
    ok(fs.existsSync(path.join(ROOT, 'config', 'env.js')), 'config/env.js exists on disk');
    // Shape only, never the value: scripts/stamp_versions.py rewrites CACHE_NAME at the end of the wave, and a pinned
    // value would turn this file red on the release commit (the earlier waves' rule: w2_06_deals, w5_int_registry).
    ok(/const CACHE_NAME = 'tcc-tilehome-live-[\w.\-]+';/.test(SW_SRC), 'CACHE_NAME keeps the stampable tcc-tilehome-live-<version> shape');
  }

  section('2. flSignup.create: company_name only when it is a non-empty string');
  {
    const base = { email: 'pat@rivergate.test', password: 'pw-not-real-1', access_code: 'RIV-CODE' };

    const three = makeWorld();
    const r3 = await three.win.flSignup.create('pat@rivergate.test', 'pw-not-real-1', 'RIV-CODE');
    eq(three.calls.length, 1, 'one request');
    eq([three.calls[0].method, three.calls[0].url], ['POST', BASE + '/api/signup'], 'POST /api/signup on the API base');
    eq(three.calls[0].headers, { 'Content-Type': 'application/json' }, 'JSON, no bearer token (sign-up is anonymous)');
    eq(three.calls[0].body, base, 'three arguments: the body is exactly what it was before (no company_name key)');
    eq([r3.ok, r3.status, r3.body.user_id], [true, 201, 'u-1'], 'the answer is status-carrying');

    const four = makeWorld();
    await four.win.flSignup.create('pat@rivergate.test', 'pw-not-real-1', 'RIV-CODE', 'Rivergate Holdings');
    eq(four.calls[0].body, Object.assign({}, base, { company_name: 'Rivergate Holdings' }), 'a company name rides in the JSON body');

    const padded = makeWorld();
    await padded.win.flSignup.create('pat@rivergate.test', 'pw-not-real-1', 'RIV-CODE', '  Rivergate Holdings  ');
    eq(padded.calls[0].body.company_name, 'Rivergate Holdings', 'surrounding spaces are trimmed');

    for (const [label, v] of [['empty string', ''], ['spaces only', '   '], ['null', null], ['undefined', undefined],
                              ['a number', 42], ['an object', { name: 'Rivergate' }]]) {
      const w = makeWorld();
      await w.win.flSignup.create('pat@rivergate.test', 'pw-not-real-1', 'RIV-CODE', v);
      ok(!Object.prototype.hasOwnProperty.call(w.calls[0].body, 'company_name'), label + ': no company_name key is sent');
      eq(w.calls[0].body, base, label + ': the body equals the three-argument body');
    }

    const refused = makeWorld({ status: 403, body: { detail: 'invalid access code' } });
    const f = await refused.win.flSignup.create('pat@rivergate.test', 'pw-not-real-1', 'WRONG', 'Rivergate Holdings');
    eq([f.ok, f.status, f.body.detail], [false, 403, 'invalid access code'], 'a refusal comes back with its status and words');

    const down = makeWorld('throw');
    const d = await down.win.flSignup.create('pat@rivergate.test', 'pw-not-real-1', 'RIV-CODE', 'Rivergate Holdings');
    eq([d.ok, d.status, d.body], [false, 0, null], 'no answer from the server: status 0, never a throw');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
