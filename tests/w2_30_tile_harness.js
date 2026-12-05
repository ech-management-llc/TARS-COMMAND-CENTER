'use strict';
/* tests/w2_30_tile_harness.js — runs one tile's own inline script against the mini DOM, with a fake API.
   Shared by the W2-30 tests (Connections, System Requirements). Run on its own it checks itself.

   loadTile(rel, marker, opts) -> { doc, win, calls, mounts, posts, settle }
     opts.authed   (default true)  whether a session token exists
     opts.respond  (method, path, body) -> {ok, status, data}   the fake flApi.callX answer
     opts.me       the flMe.read() answer (undefined = no flMe helper on the page)
     opts.confirm  what window.confirm answers (default true)
     opts.hostname location.hostname (default 'board.test')
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

function inlineScript(html, marker) {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) { if (m[1].indexOf(marker) >= 0) return m[1]; }
  throw new Error('no inline script with ' + marker);
}
function bodyMarkup(html) {
  const b = html.indexOf('<body>'), s = html.indexOf('<script', b);
  return html.slice(b + 6, s);
}

const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

function loadTile(rel, marker, opts) {
  opts = opts || {};
  const html = read(rel);
  const doc = createDocument(bodyMarkup(html));
  const calls = [], mounts = [], posts = [], opened = [], confirms = [];
  const win = {
    document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, Object, Array, String,
    Number, Date, JSON, Math, RegExp, isNaN, encodeURIComponent, decodeURIComponent, Error,
    location: { origin: 'https://board.test', hostname: opts.hostname || 'board.test', href: 'https://board.test/x' },
    confirm: (q) => { confirms.push(q); return opts.confirm === undefined ? true : !!opts.confirm; },
    open: (u) => { opened.push(u); },
    _listeners: {},
    addEventListener(t, f) { (this._listeners[t] = this._listeners[t] || []).push(f); },
    postMessage(msg, origin) { posts.push({ msg, origin }); },
  };
  win.window = win; win.top = win; win.self = win;
  win.parent = { postMessage(msg, origin) { posts.push({ msg, origin }); } };   // the tile sits in the board's iframe

  win.flApi = {
    authed: () => opts.authed !== false,
    callX: (m, p, b) => {
      calls.push({ m, p, b });
      const r = opts.respond ? opts.respond(m, p, b) : null;
      return Promise.resolve(r || { ok: false, status: 0, data: null });
    },
  };
  if (opts.me !== undefined) win.flMe = { read: () => Promise.resolve(opts.me) };
  win.FLTextTars = { mount(el) { mounts.push(el); el.innerHTML = '<div class="tt-card">setup card</div>'; } };
  vm.createContext(win);
  vm.runInContext(inlineScript(html, marker), win, { filename: rel });
  return { doc, win, calls, mounts, posts, opened, confirms, settle, html };
}

function text(doc) { return doc.body.textContent.replace(/\s+/g, ' '); }

module.exports = { loadTile, settle, read, text, inlineScript };

if (require.main === module) {
  (async () => {
    let failed = 0;
    const ok = (c, m) => { if (!c) { failed++; console.log('  FAIL: ' + m); } };
    // the harness itself can fail: a script that throws, and a call recorder that records
    let threw = false;
    try { vm.runInContext('throw new Error("x")', vm.createContext({})); } catch (e) { threw = true; }
    ok(threw, 'a throwing script is reported');
    const t = loadTile('layers/connections/artifact/index.html', 'GET /api/connections/status', { authed: false });
    await settle();
    ok(t.calls.length === 0, 'signed out: the fake API was not asked');
    ok(/Sign in/.test(text(t.doc)), 'the tile drew into the mini DOM');
    console.log(failed ? failed + ' failed' : 'harness ok');
    process.exit(failed ? 1 : 0);
  })();
}
