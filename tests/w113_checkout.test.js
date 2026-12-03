'use strict';
/* W1-13 — no board path follows a live Stripe checkout while billing is switched off.
   Plain node, no dependencies: shared/fl-text-tars.js runs inside a fake window with a tiny fake
   DOM, a fake signed-in session, a fake inactive text_tars entitlement and a spy on
   flBilling.subscribe. Run:  node tests/w113_checkout.test.js   (exit code 1 on failure)

   What it proves:
     off path     FL_BILLING_LIVE unset (or anything but the boolean true) -> Enable asks the
                  server nothing, the page does not move, and the words say nothing was charged
     on path      FL_BILLING_LIVE === true and a real checkout.stripe.com link -> the page goes there
     lookalikes   a link to another host (even one containing "checkout.stripe.com"), a
                  javascript: link, a missing link or a null answer -> the page does not move
     repo         no file in the repo sets FL_BILLING_LIVE (the switch is the owner's to set) */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-text-tars.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));

// A fake element: innerHTML/textContent are plain strings; querySelector hands back one stable
// child per selector, so the code under test can wire handlers and write messages.
function fakeEl() {
  const kids = {};
  return {
    innerHTML: '', textContent: '', value: '', onclick: null,
    querySelector(sel) { return kids[sel] || (kids[sel] = fakeEl()); },
    querySelectorAll() { return []; },
    appendChild() {},
    kids: kids,
  };
}

function makeWorld(opts) {
  opts = opts || {};
  const calls = { subscribe: 0 };
  const START = 'https://board.example.test/';
  const win = {
    location: { href: START },
    flApi: { authed: () => true },
    flEntitlements: { list: async () => [{ feature: 'text_tars', status: 'inactive', seats: 0 }] },
    flBilling: { subscribe: async () => { calls.subscribe++; return opts.answer === undefined ? null : opts.answer; } },
    document: { getElementById: () => null, createElement: () => fakeEl() },
    URL: URL,
  };
  if ('live' in opts) win.FL_BILLING_LIVE = opts.live;
  win.window = win;
  const sandbox = { window: win, document: win.document, URL: URL, Promise: Promise, console: console };
  sandbox.flApi = win.flApi;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'fl-text-tars.js' });
  return { win: win, calls: calls, START: START, api: win.FLTextTars };
}

async function clickEnable(w) {
  const el = fakeEl();
  await w.api.mount(el);
  const body = el.querySelector('.tt-body');
  ok(/Enable Text-TARS/.test(body.innerHTML), 'the inactive add-on shows the Enable button');
  const btn = body.querySelector('#tt-enable');
  ok(typeof btn.onclick === 'function', 'Enable is wired');
  await btn.onclick();
  await tick();
  return body.querySelector('#tt-enable-msg');
}

(async function main() {
  section('off path (switch not set)');
  for (const live of [undefined, 'true', 1, false, null]) {
    const w = makeWorld(live === undefined
      ? { answer: { checkout_url: 'https://checkout.stripe.com/c/pay/cs_test_1' } }
      : { live: live, answer: { checkout_url: 'https://checkout.stripe.com/c/pay/cs_test_1' } });
    const msg = await clickEnable(w);
    const tag = 'FL_BILLING_LIVE=' + JSON.stringify(live);
    eq(w.calls.subscribe, 0, tag + ': the server is not asked to start a checkout');
    eq(w.win.location.href, w.START, tag + ': the page does not move');
    ok(/not turned on yet/.test(msg.textContent) && /Nothing was charged/.test(msg.textContent),
      tag + ': the words say it is off and nothing was charged');
  }

  section('on path (switch set by the owner)');
  {
    const w = makeWorld({ live: true, answer: { checkout_url: 'https://checkout.stripe.com/c/pay/cs_test_2' } });
    await clickEnable(w);
    eq(w.calls.subscribe, 1, 'live: the server is asked once');
    eq(w.win.location.href, 'https://checkout.stripe.com/c/pay/cs_test_2', 'live: the page goes to Stripe Checkout');
  }

  section('lookalike links are never followed, even live');
  const bad = [
    { checkout_url: 'https://evil.example/checkout.stripe.com/pay' },
    { checkout_url: 'https://checkout.stripe.com.evil.example/pay' },
    { checkout_url: 'http://checkout.stripe.com/pay' },
    { checkout_url: 'javascript:alert(1)' },
    { checkout_url: '/relative/path' },
    { checkout_url: 42 },
    {},
    null,
  ];
  for (const answer of bad) {
    const w = makeWorld({ live: true, answer: answer });
    const msg = await clickEnable(w);
    const tag = JSON.stringify(answer);
    eq(w.win.location.href, w.START, tag + ': the page does not move');
    ok(/not turned on yet/.test(msg.textContent), tag + ': honest "not turned on yet" words');
  }

  section('checkoutTarget (pure)');
  {
    const w = makeWorld();
    const t = w.api.checkoutTarget;
    eq(t({ checkout_url: 'https://checkout.stripe.com/x' }, {}), null, 'no switch -> null');
    eq(t({ checkout_url: 'https://checkout.stripe.com/x' }, { FL_BILLING_LIVE: 'yes' }), null, 'truthy non-true -> null');
    eq(t({ checkout_url: 'https://checkout.stripe.com/x' }, { FL_BILLING_LIVE: true }),
      'https://checkout.stripe.com/x', 'true + Stripe origin -> the link');
    eq(t({ checkout_url: 'https://user@checkout.stripe.com.evil.example/' }, { FL_BILLING_LIVE: true }), null,
      'userinfo trick -> null');
  }

  section('repo never sets the switch');
  {
    const hits = [];
    (function walk(dir) {
      for (const f of fs.readdirSync(dir)) {
        if (f === '.git' || f === 'node_modules' || f === 'tests') continue;
        const p = path.join(dir, f);
        const st = fs.statSync(p);
        if (st.isDirectory()) walk(p);
        else if (/\.(js|html)$/.test(f)) {
          const s = fs.readFileSync(p, 'utf8');
          if (/FL_BILLING_LIVE\s*=[^=]/.test(s)) hits.push(path.relative(ROOT, p));
        }
      }
    })(ROOT);
    eq(hits.join(','), '', 'no .js/.html file assigns FL_BILLING_LIVE');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log('CRASH: ' + (e && e.stack || e)); process.exit(1); });
