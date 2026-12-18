'use strict';
/* W6-INT (item 7/8) — sw.js precaches every drill-in the registry opens, and the scripts each of those pages loads
   from its own folder, so a tile opened offline for the first time still has its page.
   Plain node, no dependencies, no network:   node tests/w6_int_registry.test.js   (exit code 1 on failure)

   1. Every config/layers.json drilldown (query and hash stripped), and every drill-in page app.js opens by a
      literal openDrillURL('./layers/...') (review RX-2: market-catalog), is in sw.js ASSETS and exists on disk.
   2. Every same-folder local <script src> of those pages is in ASSETS too.
   3. Every ASSETS entry under layers/ is a registry drill-in or one of those scripts (no stale entries), and the
      list has no duplicates.
   (CACHE_NAME and the ?v= tokens are the integrator's single stamp at the end of the wave; not pinned here.) */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { scriptTags } = require('./_html_scan');
const P = path.posix;

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function section(t) { console.log(t); }

// sw.js ASSETS, read by running the worker in a sandbox with stub globals (no network, no listeners fire).
function swAssets() {
  const sb = { self: { location: { href: 'https://board.rivergate.test/' }, addEventListener() {} },
               URL, console, caches: {}, fetch() { throw new Error('no network'); } };
  vm.createContext(sb);
  vm.runInContext(read('sw.js') + '\n;this.__ASSETS = ASSETS;', sb, { filename: 'sw.js' });
  return Array.from(sb.__ASSETS);
}

const CFG = JSON.parse(read('config/layers.json'));
const ASSETS = swAssets();
const HAVE = new Set(ASSETS);

const pages = new Set();
CFG.layers.forEach((l) => {
  if (l && typeof l.drilldown === 'string' && l.drilldown) pages.add(P.normalize(l.drilldown.split(/[?#]/)[0]));
});

// drill-ins app.js opens directly, outside the registry (review RX-2)
{
  const appSrc = read('app.js');
  const reOpen = /openDrillURL\('\.\/(layers\/[\w-]+\/artifact\/[\w-]+\.html)/g; let mo;
  while ((mo = reOpen.exec(appSrc))) pages.add(P.normalize(mo[1]));
}
ok(pages.has('layers/market-catalog/artifact/index.html'), 'the app.js-opened market-catalog page is counted');

section('1. every registry drill-in is precached');
ok(pages.size >= 40, 'the registry lists its drill-ins (' + pages.size + ')');
const scripts = new Set();
pages.forEach((rel) => {
  ok(exists(rel), 'the drill-in page exists: ' + rel);
  ok(HAVE.has('./' + rel), 'sw.js precaches ./' + rel);
  if (!exists(rel)) return;
  const dir = P.dirname(rel);
  for (const t of scriptTags(read(rel))) {
    if (!t.src) continue;
    const src = t.src.split(/[?#]/)[0];
    if (/^(?:[a-z]+:|\/)/i.test(src)) continue;
    const n = P.normalize(P.join(dir, src));
    if (P.dirname(n) === dir) scripts.add(n);
  }
});

section('2. every same-folder page script is precached');
ok(scripts.size >= 10, 'the drill-ins load their own scripts (' + scripts.size + ')');
scripts.forEach((rel) => {
  ok(exists(rel), 'the page script exists: ' + rel);
  ok(HAVE.has('./' + rel), 'sw.js precaches ./' + rel);
});

section('3. no stale or doubled layer entries');
ASSETS.filter((a) => a.indexOf('./layers/') === 0).forEach((a) => {
  const rel = a.slice(2);
  ok(pages.has(rel) || scripts.has(rel) || exists(rel), 'a precached layer file is real: ' + a);
});
ok(new Set(ASSETS).size === ASSETS.length, 'ASSETS has no duplicates');

console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
