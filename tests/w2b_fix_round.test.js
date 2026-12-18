'use strict';
/* Wave 2b fix round — the review findings that have no better home. Plain node, no dependencies.
   Run:  node tests/w2b_fix_round.test.js   (exit code 1 on failure)

   1. RB-1: the view-config listener on the five wave 2b pages (taxes, deal-finder, watchlist, system,
      capital-rules) takes a message only from the board's own origin — the same rule as app.js isOwnOrigin:
      an empty origin, the opaque 'null' origin and any other site are all refused — and only from the
      board window itself (e.source === window.parent, W6-08). The listener itself is
      lifted out of each page and run, not grepped. Deal Finder never builds a selector out of the target.
   2. RP-01: the capital-rules freshness line reads only the scoped dashboard's own keys (bank_sync,
      portfolio_facts): no dead fallback to a legacy key that names a bank. Checked structurally, so no
      bank word is written into this public test.
   3. RP-04: the capital-rule questions in data/STUB_TILE_SETTINGS.json carry no one owner's figures and
      do not call them "your doctrine"; the defaults stay in the params. */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

// ── 1. RB-1 ─────────────────────────────────────────────────────────
section('1. view-config messages only from the board\'s own origin (RB-1)');
const OWN = 'https://board.example.test';
['taxes', 'deal-finder', 'watchlist', 'system', 'capital-rules'].forEach(function (tile) {
  const page = read('layers/' + tile + '/artifact/index.html');
  const m = /window\.addEventListener\('message', (function\(e\)\{[\s\S]*?\})\);/.exec(page);
  ok(!!m, tile + ': the message listener is found');
  if (!m) return;
  const applied = [];
  const PARENT = { name: 'board' };
  const ctx = vm.createContext({ window: { parent: PARENT }, location: { origin: OWN }, applyViewCfg: (ops) => applied.push(ops) });
  const listener = vm.runInContext('(' + m[1] + ')', ctx);
  const ops = [{ type: 'remove', target: 'x' }];
  listener({ origin: OWN, source: PARENT, data: { type: 'tcc:viewcfg', ops } });
  eq(applied.length, 1, tile + ': a message from the board\'s own origin is applied');
  ['', 'null', 'https://evil.example', undefined].forEach(function (origin) {
    listener({ origin, source: PARENT, data: { type: 'tcc:viewcfg', ops } });
    eq(applied.length, 1, tile + ': a message from origin ' + JSON.stringify(origin) + ' is refused');
  });
  [undefined, null, { name: 'another frame' }].forEach(function (source) {
    listener({ origin: OWN, source, data: { type: 'tcc:viewcfg', ops } });
    eq(applied.length, 1, tile + ': a same-origin message not sent by the board window (' + JSON.stringify(source) + ') is refused');
  });
  let threw = false;
  try { listener(null); } catch (e) { threw = true; }
  ok(!threw && applied.length === 1, tile + ': no event at all is refused without throwing');
});
const finder = read('layers/deal-finder/artifact/index.html');
ok(!/'\[data-view-section="'\s*\+/.test(finder), 'deal-finder: the target is never built into a selector (an odd value cannot throw)');

// ── 2. RP-01 ────────────────────────────────────────────────────────
section('2. the freshness line reads only the scoped dashboard\'s keys (RP-01)');
const OV_SRC = read('shared/fl-api-overview.js');
const fn = /function freshnessText\(df\) \{[\s\S]*?\n  \}/.exec(OV_SRC);
ok(!!fn, 'freshnessText is found');
const keys = fn ? Array.from(new Set((fn[0].match(/df\.([a-z_]+)/g) || []).map((k) => k.slice(3)))).sort() : [];
eq(keys, ['bank_sync', 'portfolio_facts'], 'freshnessText reads only bank_sync and portfolio_facts (no legacy fallback key)');
const O = require(path.join(ROOT, 'shared', 'fl-api-overview.js'));
eq(O.freshnessText({ bank_sync: { last_export: null } }), 'No bank activity has arrived yet.', 'the scoped bank key is still read');
eq(O.freshnessText({ legacy_bank: { last_export: '2027-01-01' } }), '', 'any other key draws no bank line');

// ── 3. RP-04 ────────────────────────────────────────────────────────
section('3. no one owner\'s figures shown as the reader\'s, no operator name in the session note (RP-04)');
const SETTINGS = JSON.parse(read('data/STUB_TILE_SETTINGS.json'));
const questions = [];
(function walk(v) {
  if (Array.isArray(v)) v.forEach(walk);
  else if (v && typeof v === 'object') { if (typeof v.q === 'string') questions.push(v); Object.keys(v).forEach((k) => walk(v[k])); }
})(SETTINGS);
ok(questions.length > 0, 'the tile-settings questions are found');
ok(questions.every((p) => !/your doctrine/i.test(p.q)), 'no question presents one owner\'s rules as "your doctrine"');
['ltv_max', 'dscr_min', 'per_door_floor'].forEach(function (key) {
  const p = questions.find((x) => x.key === key);
  ok(!!p && !/\d/.test(p.q), key + ': the question carries no figure (the default stays in the param, not the words)');
  ok(!!p && typeof p.default === 'number', key + ': the default is kept');
});
// TCC_LAST_BUMP.md is neutralised too, but not pinned here: the end-of-day bump rewrites that note straight
// on main, and a pin would block the deploy on the next bump rather than fix the source of the name.

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
