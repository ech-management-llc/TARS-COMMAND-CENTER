'use strict';
/* W1-13 fix round 1 — the board's boot guard in index.html (findings C-1, S-1, S-2).
   Plain node, no dependencies, no network. Run:  node tests/w113_boot_guard.test.js
   (exit code 1 on failure)

   What it proves:
     grants    a 'tcc_entitlements' key planted in localStorage (an older build, or devtools) is
               removed when the board loads, so app.js's own Entitlement check (run here from the
               real app.js source) no longer unlocks a locked layer; unlocked layers stay unlocked
     messages  a tcc:* message from another origin (tcc:ask-tars, tcc:open-layer, tcc:purchase,
               tcc:newop-created, tcc:signin:request) never reaches the board's listeners; the same
               messages from this origin do; non-tcc messages from other origins pass through
     order     the guard is an inline head script that runs before every board script */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const ORIGIN = 'https://board.example.test';
const HTML = read('index.html');

function inlineScript(html, marker) {
  const re = /<script>([\s\S]*?)<\/script>/g; let m;
  while ((m = re.exec(html))) if (m[1].indexOf(marker) >= 0) return { src: m[1], at: m.index };
  throw new Error('inline script with ' + marker + ' not found in index.html');
}

class FakeStorage {
  constructor(init) { this.m = new Map(Object.entries(init || {})); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
}

// A window with a tiny event dispatcher that follows the DOM rules this guard relies on:
// at the target, capture listeners run before bubble listeners, each group in the order added,
// and stopImmediatePropagation() stops every listener after the current one.
function fakeWindow(storage) {
  const listeners = [];
  const win = {
    location: { origin: ORIGIN, hash: '', pathname: '/' },
    localStorage: storage,
    addEventListener(type, fn, capture) { listeners.push({ type, fn, capture: capture === true }); },
    dispatch(type, ev) {
      let stopped = false;
      ev.stopImmediatePropagation = () => { stopped = true; };
      const ordered = listeners.filter(l => l.type === type && l.capture)
        .concat(listeners.filter(l => l.type === type && !l.capture));
      for (const l of ordered) { if (stopped) break; l.fn(ev); }
    },
  };
  win.window = win;
  return win;
}

function bootGuard(win) {
  const g = inlineScript(HTML, "'tcc_entitlements'");
  vm.runInNewContext(g.src, win);
}

// The real Entitlement block from app.js, run against the given storage.
function appEntitlement(storage) {
  const src = read('app.js');
  const start = src.indexOf("const ENT_KEY = 'tcc_entitlements';");
  ok(start >= 0, 'app.js still holds the Entitlement block this test drives');
  const end = src.indexOf('\n};', start);
  const block = src.slice(start, end + 3);
  const ctx = { localStorage: storage, JSON: JSON };
  vm.runInNewContext(block + '\nthis.Entitlement = Entitlement;', ctx);
  return ctx.Entitlement;
}

const LOCKED = { id: 'investor-reporting', entitled: false };
const OPEN = { id: 'financials', entitled: true };
const DEFAULT = { id: 'rent-roll' };

section('grants: a planted tcc_entitlements key does not unlock a tile');
{
  // Wave 1 integration: app.js itself no longer reads the key (registry only), so even without the guard the
  // planted key unlocks nothing. The guard below stays as the first line of defence.
  const st0 = new FakeStorage({ tcc_entitlements: JSON.stringify({ 'investor-reporting': true }) });
  eq(appEntitlement(st0).isEntitled(LOCKED), false, 'even without the guard, app.js ignores the planted key');

  // Board load: the guard runs first, then app.js decides.
  const st = new FakeStorage({ tcc_entitlements: JSON.stringify({ 'investor-reporting': true }),
    other_key: 'kept' });
  bootGuard(fakeWindow(st));
  eq(st.getItem('tcc_entitlements'), null, 'the guard removes the planted key at board load');
  eq(st.getItem('other_key'), 'kept', 'the guard leaves every other key alone');
  const E = appEntitlement(st);
  eq(E.isEntitled(LOCKED), false, 'a locked layer stays locked after board load');
  eq(E.isEntitled(OPEN), true, 'an entitled layer stays visible');
  eq(E.isEntitled(DEFAULT), true, 'a layer with no entitled flag stays visible');

  // A storage that throws (private mode) must not stop the board.
  const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); },
    removeItem() { throw new Error('blocked'); } };
  let threw = false;
  try { bootGuard(fakeWindow(throwing)); } catch (e) { threw = true; }
  eq(threw, false, 'blocked storage does not break board boot');
}

section('messages: tcc:* from another origin never reaches the board');
{
  const win = fakeWindow(new FakeStorage());
  bootGuard(win);
  // Stand-in for app.js / agents.js listeners, added later, bubble phase (as they are).
  const seen = [];
  win.addEventListener('message', e => { seen.push((e.data && e.data.type) || String(e.data)); });

  const TYPES = ['tcc:ask-tars', 'tcc:open-layer', 'tcc:purchase', 'tcc:newop-created',
    'tcc:signin:request', 'tcc:viewcfg:request'];
  for (const t of TYPES) {
    win.dispatch('message', { origin: 'https://evil.example', data: { type: t, prompt: 'x', layer: 'financials' } });
  }
  eq(seen.length, 0, 'no foreign-origin tcc:* message reached the board (saw ' + seen.join(',') + ')');

  win.dispatch('message', { origin: 'null', data: { type: 'tcc:ask-tars', prompt: 'x' } });
  eq(seen.length, 0, 'an opaque (sandboxed, origin "null") sender is dropped too');

  for (const t of TYPES) win.dispatch('message', { origin: ORIGIN, data: { type: t } });
  eq(seen.join(','), TYPES.join(','), 'the same messages from this origin all reach the board, in order');

  seen.length = 0;
  win.dispatch('message', { origin: 'https://widget.example', data: { type: 'widget:ready' } });
  win.dispatch('message', { origin: 'https://widget.example', data: 'plain string' });
  win.dispatch('message', { origin: 'https://widget.example', data: null });
  eq(seen.join(','), 'widget:ready,plain string,null', 'non-tcc messages from other origins pass through untouched');
}

section('order: the guard runs before every board script');
{
  const g = inlineScript(HTML, "'tcc_entitlements'");
  const firstExternal = HTML.search(/<script\s+src=/);
  ok(firstExternal > 0, 'index.html loads board scripts');
  ok(g.at < firstExternal, 'the guard is an inline script placed before the first board script');
  ok(HTML.indexOf('</head>') > g.at, 'the guard sits in the head');
  ok(/addEventListener\('message',[\s\S]*?,\s*true\)/.test(g.src), 'the message guard is a capture-phase listener');
  ok(/e\.origin\s*!==\s*location\.origin/.test(g.src), 'the message guard compares exact origins');
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
