'use strict';
/* W5-10 — the "Public listings feed" panel on the Website & IT screen, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w5_10_public_feed.test.js   (exit code 1 on failure)

   The tile's own inline script runs in a vm context with the real shared/fl-api.js and shared/fl-state.js, drawing into
   tests/mini_dom.js. A fake fetch plays the FL API, including GET / POST / DELETE /api/website/feed. Made-up data only
   (the fictitious "Rivergate" set). Nothing reaches a network.

     1. Signed out: the panel is not drawn and the feed is never asked for.
     2. Not the owner: one plain sentence, and the feed is never asked for (the server refuses it anyway).
     3. Switch off: the server's switch_on:false reads "not turned on yet", the Create button is disabled and a click
        on it sends nothing. An existing link can still be turned off (turning things off is always allowed).
     4. Database update missing (installed:false): the house sentence.
     5. Live: "Show asking rent" and "Show street address" start unticked; Create sends exactly what is ticked; the
        link is shown ONCE with a Copy button and "Anyone with this link can see your published listings.", and is
        never written to localStorage, FLState (tile-state) or the exported tile state.
     6. Turn off link calls DELETE and re-reads; errors read plainly (503 detail, 403, no answer).
     7. Escaping: a link carrying markup is shown as text.
     8. No hand-rolled fetch: every call goes through flApi with the session token. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const HTML = read('layers/website-it/artifact/index.html');
const API_SRC = read('shared/fl-api.js');
const STATE_SRC = read('shared/fl-state.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 40); i++) await tick(); }

function tileScript() {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf('FLWebsiteIt') >= 0) return m[1]; }
  throw new Error('no tile script');
}
function bodyHtml() {
  const b = /<body>([\s\S]*?)<\/body>/.exec(HTML)[1];
  return b.replace(/<script[\s\S]*?<\/script>/g, '');
}

const BASE = 'https://api.rivergate.test';
const FEED_URL = BASE + '/api/public/listings/RAWtoken_rivergate_0123456789abcdefghijklmnop';
const FEED_ROW = { id: '0e000000-0000-4000-8000-000000000001', active: true, show_rent: false, show_address: true,
  created_at: '2026-12-01T10:00:00Z', revoked_at: null };

function makeWorld(opts) {
  opts = opts || {};
  const store = new Map();
  if (opts.signedIn !== false) store.set('fl_auth_token', 'tok-1');
  const feed = { installed: opts.installed !== false, switch_on: opts.switchOn !== false, feeds: (opts.feeds || []).slice() };
  const calls = [], tileState = {};
  const override = opts.override || {};
  function answer(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body }; }
  const win = {
    console, setTimeout, clearTimeout, URL, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    FL_API_BASE: BASE,
    addEventListener() {}, removeEventListener() {},
    localStorage: {
      get length() { return store.size; }, key: (i) => Array.from(store.keys())[i] || null,
      getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k),
    },
    navigator: {},
    fetch: async (url, init) => {
      const u = new URL(url);
      const method = (init && init.method) || 'GET';
      const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : null;
      const auth = init && init.headers && init.headers.Authorization;
      const key = method + ' ' + u.pathname;
      calls.push({ method, path: u.pathname + u.search, body, auth });
      if (override[key]) { const o = override[key](body); if (o) return answer(o.status, o.body); }
      if (key === 'GET /api/listings') return answer(200, []);
      if (key === 'GET /api/listings/meta') return answer(200, { statuses: ['draft', 'published', 'archived'],
        publish: { external: false, note: 'x' }, syndication: { connected: false, note: 'x' }, unit_link: { ready: true, note: null } });
      if (key === 'GET /api/properties') return answer(200, []);
      if (key === 'GET /api/me') return answer(200, { user_id: 'u-1', role: opts.role || 'owner', entity_codes: [] });
      if (/^\/api\/tile-state\//.test(u.pathname)) {
        if (method === 'PUT') { tileState[u.pathname] = body; return answer(200, body); }
        return answer(404, { detail: 'none' });
      }
      if (key === 'GET /api/website/feed') return answer(200, JSON.parse(JSON.stringify(feed)));
      if (key === 'POST /api/website/feed') {
        if (!feed.switch_on) return answer(503, { detail: 'Website publishing is not turned on yet. Only the owner can turn it on.' });
        feed.feeds.forEach((f) => { f.active = false; });
        feed.feeds.unshift(Object.assign({}, FEED_ROW, { show_rent: body.show_rent, show_address: body.show_address }));
        return answer(201, { url: opts.mintUrl || FEED_URL, note: 'Copy this link now; it is shown once.' });
      }
      if (key === 'DELETE /api/website/feed') {
        feed.feeds.forEach((f) => { f.active = false; });
        return { ok: true, status: 204, json: async () => null };
      }
      return answer(404, { detail: 'Not Found' });
    },
  };
  win.window = win;
  win.parent = win;
  win.document = createDocument(bodyHtml());
  const ctx = vm.createContext(win);
  vm.runInContext(API_SRC, ctx, { filename: 'fl-api.js' });
  vm.runInContext(STATE_SRC, ctx, { filename: 'fl-state.js' });
  vm.runInContext(tileScript(), ctx, { filename: 'website-it.inline.js' });
  const doc = win.document;
  return { win, doc, feed, calls, store, tileState, T: win.FLWebsiteIt, $: (id) => doc.getElementById(id) };
}
const feedCalls = (w, method) => w.calls.filter((c) => c.path === '/api/website/feed' && (!method || c.method === method));
const panelText = (w) => w.$('wi-feed-card').textContent.replace(/\s+/g, ' ');
const shown = (w) => w.$('wi-feed-card').style.display !== 'none';

async function main() {
  section('1. signed out: no panel, no feed call');
  {
    const w = makeWorld({ signedIn: false });
    await settle();
    ok(!shown(w), 'the panel is hidden');
    eq(feedCalls(w).length, 0, 'the feed is not asked for');
  }

  section('2. not the owner');
  {
    const w = makeWorld({ role: 'user' });
    await settle();
    ok(shown(w), 'the panel is drawn');
    ok(/Only the account owner can manage the public feed\./.test(panelText(w)), 'says only the owner manages it');
    eq(feedCalls(w).length, 0, 'and the feed is not asked for');
    ok(!w.$('wi-feed-create'), 'no Create button');
    // the server refusing an owner-looking person reads the same way
    const w2 = makeWorld({ override: { 'GET /api/website/feed': () => ({ status: 403, body: { detail: 'Only the account owner can manage the public listings feed.' } }) } });
    await settle();
    ok(/Only the account owner can manage the public feed\./.test(panelText(w2)), 'a 403 reads as owner-only');
  }

  section('3. switch off');
  {
    const w = makeWorld({ switchOn: false });
    await settle();
    ok(/Website publishing is not turned on yet\. Only the owner can turn it on\./.test(panelText(w)), 'says it is not turned on yet');
    const create = w.$('wi-feed-create');
    ok(!!create && create.disabled, 'the Create button is there and disabled');
    ok(!w.$('wi-feed-rent') && !w.$('wi-feed-address'), 'no options while it is off');
    create.click();
    await settle();
    eq(feedCalls(w, 'POST').length, 0, 'a click on the disabled button sends nothing');
    ok(/No link is on\./.test(panelText(w)), 'and says no link is on');

    const w2 = makeWorld({ switchOn: false, feeds: [Object.assign({}, FEED_ROW)] });
    await settle();
    ok(!!w2.$('wi-feed-revoke'), 'an old link can still be turned off with the switch off');
    w2.$('wi-feed-revoke').click();
    await settle();
    eq(feedCalls(w2, 'DELETE').length, 1, 'Turn off link calls DELETE');
    ok(/The link is off\./.test(panelText(w2)) && /No link is on\./.test(panelText(w2)), 'and the re-read shows it off');
  }

  section('4. the database update is missing');
  {
    const w = makeWorld({ installed: false });
    await settle();
    ok(/This part needs a database update that has not been applied yet\./.test(panelText(w)), 'the house sentence');
    ok(!w.$('wi-feed-create'), 'nothing to click');
    const w404 = makeWorld({ override: { 'GET /api/website/feed': () => ({ status: 404, body: { detail: 'Not Found' } }) } });
    await settle();
    ok(/needs a server update/.test(panelText(w404)), 'a route not deployed says the server needs an update');
  }

  section('5. live: options, create, the link shown once and never stored');
  {
    const w = makeWorld();
    await settle();
    const rent = w.$('wi-feed-rent'), addr = w.$('wi-feed-address');
    ok(!!rent && !!addr, 'both options are drawn');
    ok(/Show asking rent/.test(panelText(w)) && /Show street address/.test(panelText(w)), 'with plain labels');
    ok(rent.checked === false && addr.checked === false && !rent.hasAttribute('checked') && !addr.hasAttribute('checked'), 'both start unticked');
    ok(!w.$('wi-feed-create').disabled && /Create link/.test(w.$('wi-feed-create').textContent), 'Create link is live');
    w.$('wi-feed-address').checked = true;
    w.$('wi-feed-create').click();
    await settle();
    const posts = feedCalls(w, 'POST');
    eq(posts.length, 1, 'one POST');
    eq(posts[0] && posts[0].body, { show_rent: false, show_address: true }, 'the body is exactly what was ticked');
    const link = w.$('wi-feed-link');
    ok(!!link && link.value === FEED_URL, 'the link is shown');
    ok(/Anyone with this link can see your published listings\./.test(panelText(w)), 'with the share warning');
    ok(/shown once/.test(panelText(w)), 'and says it is shown once');
    ok(!!w.doc.querySelector('[data-act="feed-copy"]'), 'with a Copy button');
    ok(/Turn off link/.test(panelText(w)), 'and the new link can be turned off');
    // never stored
    const token = FEED_URL.split('/').pop();
    ok(Array.from(w.store.values()).every((v) => String(v).indexOf(token) < 0), 'the link is not in localStorage');
    ok(JSON.stringify(w.tileState).indexOf(token) < 0, 'nor sent to tile-state (FLState)');
    eq(w.calls.filter((c) => c.method === 'PUT').length, 0, 'nothing is saved anywhere');
    let exported = '';
    try { exported = JSON.stringify(w.T.S); } catch (e) { exported = ''; }
    ok(exported.indexOf(token) < 0, 'nor kept in the exported tile state');
    // shown once: the next draw no longer has it
    await w.T.loadFeed();
    await settle();
    ok(!w.$('wi-feed-link') && panelText(w).indexOf(token) < 0, 'a re-read no longer shows the link');

    // copy uses the clipboard when there is one
    const w2 = makeWorld();
    let copied = null;
    w2.win.navigator.clipboard = { writeText: (v) => { copied = v; return Promise.resolve(); } };
    await settle();
    w2.$('wi-feed-create').click();
    await settle();
    w2.doc.querySelector('[data-act="feed-copy"]').click();
    await settle();
    eq(copied, FEED_URL, 'Copy puts the link on the clipboard');
    ok(/Link copied\./.test(panelText(w2)), 'and says so');
  }

  section('6. errors read plainly');
  {
    const w = makeWorld({ override: { 'POST /api/website/feed': () => ({ status: 503, body: { detail: 'This part needs a database update that has not been applied yet.' } }) } });
    await settle();
    w.$('wi-feed-create').click();
    await settle();
    ok(/No link was made\./.test(panelText(w)) && /database update/.test(panelText(w)), 'a 503 shows the server sentence');
    ok(!w.$('wi-feed-link'), 'and no link');
    const w2 = makeWorld({ override: { 'POST /api/website/feed': () => ({ status: 409, body: { detail: 'conflict' } }) } });
    await settle();
    w2.$('wi-feed-create').click();
    await settle();
    ok(/at the same moment/.test(panelText(w2)), 'a 409 says another link was being made');
    const w3 = makeWorld({ feeds: [Object.assign({}, FEED_ROW)], override: { 'DELETE /api/website/feed': () => ({ status: 403, body: { detail: 'no' } }) } });
    await settle();
    w3.$('wi-feed-revoke').click();
    await settle();
    ok(/The link is still on\./.test(panelText(w3)) && /Only the account owner/.test(panelText(w3)), 'a refused turn-off says the link is still on');
  }

  section('7. escaping');
  {
    const evil = BASE + '/api/public/listings/"><img src=x onerror=alert(1)>';
    const w = makeWorld({ mintUrl: evil, feeds: [Object.assign({}, FEED_ROW, { created_at: '<b>bad</b>' })] });
    await settle();
    w.$('wi-feed-create').click();
    await settle();
    ok(!w.$('wi-feed-card').querySelector('img'), 'no element is made from the link');
    ok(w.$('wi-feed-link') && w.$('wi-feed-link').value === evil, 'the link is shown as text');
    ok(!w.$('wi-feed-card').querySelector('b') || w.$('wi-feed-card').querySelector('b').textContent.indexOf('bad') < 0, 'a bad date is not markup');
  }

  section('8. no hand-rolled fetch');
  {
    const w = makeWorld();
    await settle();
    w.$('wi-feed-create').click();
    await settle();
    ok(feedCalls(w).length >= 2 && feedCalls(w).every((c) => c.auth === 'Bearer tok-1'), 'every feed call carries the session through flApi');
    const script = tileScript();
    ok(!/\bfetch\s*\(/.test(script), 'the tile script calls no fetch() of its own');
    ok(/api\('GET', '\/api\/website\/feed'\)/.test(script) && /api\('POST', '\/api\/website\/feed'/.test(script)
      && /api\('DELETE', '\/api\/website\/feed'\)/.test(script), 'the feed calls go through the flApi wrapper');
    const feedCode = script.slice(script.indexOf('public listings feed (W5-10)'), script.indexOf('// ── wiring ──'))
      .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    ok(feedCode.length > 1000 && !/localStorage|FLState\.|setItem/.test(feedCode), 'the feed code never touches localStorage or FLState');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
