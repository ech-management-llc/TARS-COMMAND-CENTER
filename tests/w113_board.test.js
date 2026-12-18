'use strict';
/* W1-13 — no free browser-side grants, same-origin messages, escaped server text.
   Plain node, no dependencies. The inline scripts of layers/plans-billing/artifact/index.html and
   reset-password/index.html run inside fake windows (fake DOM, fake localStorage, fake fetch: no
   network). Run:  node tests/w113_board.test.js   (exit code 1 on failure)

   What it proves:
     plans-billing   no "Add" grant: nothing is ever written to localStorage; a grant an older
                     build left behind is removed and the board is asked (same origin only) to
                     re-draw; locked layers stay locked; "Request this layer" files exactly one
                     POST /api/feedback {severity:'idea', context:'add-layer'} when signed in, asks
                     for sign-in when not, keeps the button usable on a failed send; registry text
                     is escaped
     reset-password  the auth server's error text is escaped before it reaches the page
     sources         quinn.js and plans-billing post only to their own origin (never '*'); every
                     esc() in the files this workstream owns escapes all five characters */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };

const ORIGIN = 'https://board.example.test';

function inlineScript(html, marker) {
  const re = /<script>([\s\S]*?)<\/script>/g; let m;
  while ((m = re.exec(html))) if (m[1].indexOf(marker) >= 0) return m[1];
  throw new Error('inline script with ' + marker + ' not found');
}

class FakeStorage {
  constructor(init) { this.m = new Map(Object.entries(init || {})); this.writes = []; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.writes.push(k); this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
}

function unescAttr(s) {
  return s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function fakeEl(id) {
  return { id: id, innerHTML: '', textContent: '', value: '', disabled: false, onclick: null,
    className: '', classList: { add() {}, remove() {} }, listeners: {},
    addEventListener(t, fn) { this.listeners[t] = fn; }, scrollIntoView() {} };
}

// ── plans-billing ────────────────────────────────────────────
const PB_SRC = inlineScript(read('layers/plans-billing/artifact/index.html'), 'OLD_GRANT_KEY');

const REGISTRY = { layers: [
  { id: 'financials', title: 'Financials', icon: '$', group: 'money', entitled: true },
  { id: 'rent-roll', title: 'Rent Roll', icon: 'R', group: 'money' },
  { id: 'investor-reporting', title: 'Investor Reporting', icon: 'I', group: 'money', entitled: false, desc: 'Quarterly letters' },
  { id: 'tenant-portal', title: '<img src=x onerror=alert(1)>', icon: 'T', group: 'ops', entitled: false, desc: '"quoted" & \'single\'' },
  { id: 'add-layer', title: 'Add a layer', kind: 'add', group: 'x', entitled: false },
  { id: 'later', title: 'Later', group: 'x', entitled: false, status_rules: 'soon' },
] };

function makePB(opts) {
  opts = opts || {};
  const els = {};
  const posts = [], submits = [];
  const document = {
    getElementById(id) { return els[id] || (els[id] = fakeEl(id)); },
    querySelectorAll(sel) {
      if (sel !== '[data-req]') return [];
      const html = document.getElementById('market').innerHTML;
      // one set of button objects per rendered table, like real DOM nodes
      if (document._btnHtml === html) return document._btns;
      const out = []; document._btnHtml = html; document._btns = out; const re = /<button[^>]*data-req="([^"]*)"([^>]*)>/g; let m;
      while ((m = re.exec(html))) {
        const b = fakeEl('btn'); const id = unescAttr(m[1]);
        b.disabled = /\sdisabled/.test(m[2]);
        b.getAttribute = (a) => (a === 'data-req' ? id : null);
        out.push(b);
      }
      return out;
    },
  };
  const localStorage = new FakeStorage(opts.storage);
  const parent = { postMessage(msg, target) { posts.push({ msg: msg, target: target }); } };
  const win = {
    document: document, localStorage: localStorage, parent: parent,
    location: { origin: ORIGIN, hash: opts.hash || '' },
    flApi: { authed: () => !!opts.signedIn, authExpired: () => !!opts.expired },
    flFeedback: { submit: async (r) => { submits.push(r); return opts.submitAnswer === undefined ? { id: 'fb-1' } : opts.submitAnswer; } },
    fetch: async (url) => {
      if (url !== '../../../config/layers.json') throw new Error('unexpected fetch ' + url);
      return { json: async () => JSON.parse(JSON.stringify(REGISTRY)) };
    },
  };
  win.window = win;
  const sandbox = Object.assign({}, win, { window: win, flApi: win.flApi, flFeedback: win.flFeedback, Promise: Promise, console: console });
  vm.createContext(sandbox);
  vm.runInContext(PB_SRC, sandbox, { filename: 'plans-billing-inline.js' });
  return { els: els, posts: posts, submits: submits, storage: localStorage, document: document };
}
function buttons(pb) { return pb.document.querySelectorAll('[data-req]'); }
function btnFor(pb, id) { return buttons(pb).filter(b => b.getAttribute('data-req') === id)[0]; }

(async function main() {
  section('plans-billing: no free grant');
  {
    const pb = makePB({ storage: { tcc_entitlements: '{"investor-reporting":true,"tenant-portal":true}' } });
    await settle();
    eq(pb.storage.getItem('tcc_entitlements'), null, 'the grant an older build left behind is removed');
    eq(pb.posts.length, 1, 'the board is asked once to re-draw');
    eq(pb.posts[0] && pb.posts[0].target, ORIGIN, 'that message goes to this origin only, never "*"');
    eq(pb.posts[0] && pb.posts[0].msg.type, 'tcc:purchase', 'it uses the message the board re-draws on');
    const market = pb.els.market.innerHTML;
    ok(market.indexOf('Investor Reporting') >= 0, 'a layer the old grant had turned on is back to locked');
    ok(!/>Add</.test(market), 'there is no "Add" button any more');
    eq(buttons(pb).length, 2, 'one request button per locked layer (add card and "soon" excluded)');
    ok(buttons(pb).every(b => !b.disabled), 'request buttons start enabled');
    ok(/Request this layer/.test(market), 'the button says "Request this layer"');
    eq(pb.els['o-count'].textContent, 2, 'layers on = what the registry turns on (2)');
    eq(pb.els['o-market'].textContent, 2, 'more layers = the locked ones (2)');
    ok(pb.els.owned.innerHTML.indexOf('Investor Reporting') < 0, 'a locked layer is never listed as on');
    ok(!/\$\d/.test(pb.els.owned.innerHTML + market), 'no made-up prices on the page');
  }
  {
    const pb = makePB({});
    await settle();
    eq(pb.posts.length, 0, 'no leftover grant -> no message to the board');
  }

  section('plans-billing: escaping');
  {
    const pb = makePB({});
    await settle();
    const market = pb.els.market.innerHTML;
    ok(market.indexOf('<img') < 0, 'a title with markup is not injected');
    ok(market.indexOf('&lt;img src=x onerror=alert(1)&gt;') >= 0, 'the title is shown escaped');
    ok(market.indexOf('&quot;quoted&quot; &amp; &#39;single&#39;') >= 0, 'all five characters are escaped');
  }

  section('plans-billing: request while signed out');
  {
    const pb = makePB({ signedIn: false });
    await settle();
    const b = btnFor(pb, 'investor-reporting');
    await b.onclick(); await settle();
    eq(pb.submits.length, 0, 'signed out: nothing is sent');
    ok(/Sign in/.test(pb.els.buynote.textContent), 'signed out: asks the person to sign in');
    eq(pb.storage.writes.length, 0, 'signed out: nothing written to the browser');
  }

  section('plans-billing: request while signed in');
  {
    const pb = makePB({ signedIn: true });
    await settle();
    const b = btnFor(pb, 'investor-reporting');
    await b.onclick(); await settle();
    eq(pb.submits.length, 1, 'one request is filed');
    const r = pb.submits[0] || {};
    eq(r.severity, 'idea', 'severity is idea');
    eq(r.context, 'add-layer', 'context is add-layer');
    ok(typeof r.body === 'string' && r.body.indexOf('Investor Reporting') >= 0 && r.body.indexOf('investor-reporting') >= 0,
      'the request names the layer and its id');
    eq(JSON.stringify(Object.keys(r).sort()), JSON.stringify(['body', 'context', 'route', 'severity']),
      'only the feedback fields the API accepts are sent');
    eq(b.textContent, 'Requested', 'the button now says Requested');
    eq(b.disabled, true, 'the button is disabled after a confirmed send');
    ok(/Request sent/.test(pb.els.buynote.textContent) && /Nothing was charged/.test(pb.els.buynote.textContent),
      'the note confirms the request and that nothing was charged');
    eq(pb.storage.writes.length, 0, 'a request writes nothing to the browser');
    eq(pb.storage.getItem('tcc_entitlements'), null, 'a request grants nothing');
    eq(pb.els['o-count'].textContent, 2, 'the requested layer is not counted as on');
    await b.onclick(); await settle();
    eq(pb.submits.length, 1, 'a second click does not file a second request');
  }

  section('plans-billing: failed send');
  {
    const pb = makePB({ signedIn: true, submitAnswer: null });
    await settle();
    const b = btnFor(pb, 'tenant-portal');
    await b.onclick(); await settle();
    eq(pb.submits.length, 1, 'the send was tried');
    eq(b.disabled, false, 'the button is usable again');
    eq(b.textContent, 'Request this layer', 'the button label is restored');
    ok(/Could not send/.test(pb.els.buynote.textContent), 'the note says it did not send');
  }
  {
    const pb = makePB({ signedIn: true, expired: true, submitAnswer: null });
    await settle();
    await btnFor(pb, 'tenant-portal').onclick(); await settle();
    ok(/session expired/.test(pb.els.buynote.textContent), 'an expired session is named plainly');
  }

  // ── reset-password ─────────────────────────────────────────
  section('reset-password: server error text is escaped');
  {
    const SRC = inlineScript(read('reset-password/index.html'), 'parseHash');
    const els = {};
    const document = { getElementById(id) { return els[id] || (els[id] = fakeEl(id)); } };
    const calls = [];
    const win = {
      document: document,
      location: { hash: '#access_token=tok-abc&type=recovery', pathname: '/reset-password/', origin: ORIGIN },
      history: { replaceState() {} },
      fetch: async (url, init) => {
        calls.push({ url: url, init: init });
        return { ok: false, status: 422, json: async () => ({ msg: '<img src=x onerror=alert(1)> weak "pw" & \'more\'' }) };
      },
    };
    win.window = win;
    const sandbox = Object.assign({}, win, { window: win, Promise: Promise, console: console, encodeURIComponent, decodeURIComponent });
    vm.createContext(sandbox);
    vm.runInContext(SRC, sandbox, { filename: 'reset-password-inline.js' });
    document.getElementById('pw').value = 'long-enough-1';
    document.getElementById('pw2').value = 'long-enough-1';
    document.getElementById('go').listeners.click();
    await settle();
    eq(calls.length, 1, 'one call to set the password (to the fake, no network)');
    ok(calls.length === 1 && calls[0].url.indexOf('https://staging-not-configured.invalid/') === 0,
      'without config/env.js the page fails closed: the call goes to the address that never resolves, not production');
    const html = document.getElementById('msg').innerHTML;
    ok(html.indexOf('<img') < 0, 'the server text is not injected as markup');
    ok(html.indexOf('&lt;img src=x onerror=alert(1)&gt; weak &quot;pw&quot; &amp; &#39;more&#39;') >= 0,
      'the server text is shown escaped (all five characters)');
    ok(html.indexOf('HTTP 422') >= 0, 'the status still shows');
  }

  // ── sources ────────────────────────────────────────────────
  section('sources: same-origin messages, five-character escapers');
  {
    const files = ['shared/quinn.js', 'layers/plans-billing/artifact/index.html', 'shared/fl-text-tars.js',
      'reset-password/index.html'];
    for (const f of files) {
      const s = read(f);
      ok(!/postMessage\([^;]*,\s*['"]\*['"]\s*\)/.test(s), f + ': no postMessage to "*"');
      const posts = s.match(/postMessage\(/g) || [];
      const sameOrigin = s.match(/postMessage\([^;]*,\s*window\.location\.origin\s*\)/g) || [];
      eq(sameOrigin.length, posts.length, f + ': every postMessage targets window.location.origin');
      const escs = s.match(/function esc\([^)]*\)\s*\{[\s\S]*?\}\s*\)?;?\s*\}/g) || [];
      escs.forEach((src, i) => {
        // run the file's own esc() on the five characters
        const fn = vm.runInNewContext('(' + src.replace(/^function esc/, 'function') + ')');
        eq(fn('&<>"\''), '&amp;&lt;&gt;&quot;&#39;', f + ': esc #' + (i + 1) + ' escapes all five characters');
      });
      ok(escs.length > 0 || f === 'nothing', f + ': has an esc() to check');
    }
    ok((read('shared/quinn.js').match(/postMessage\(/g) || []).length >= 1, 'quinn.js still posts its cross-tile open');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log('CRASH: ' + (e && e.stack || e)); process.exit(1); });
