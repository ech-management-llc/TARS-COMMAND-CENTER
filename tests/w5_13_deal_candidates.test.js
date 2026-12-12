'use strict';
/* W5-13 — the Deal Finder's CANDIDATES card (layers/deal-finder/artifact/candidates.js). Plain node, no dependencies,
   nothing reaches a network. Run:  node tests/w5_13_deal_candidates.test.js   (exit code 1 on failure)

   The REAL shared/fl-api.js, fl-api-deals.js, fl-deals-list.js and the tile's candidates.js run in a fake window whose
   fetch is a stub (so flApi.callX is the call under test); the page's own inline script runs against tests/mini_dom.js.
   Made-up data only (the fictitious "Rivergate" set).

     1. Every state's words: signed out (and no request at all), database update missing, not connected (today's
        exact honest text and the "not connected yet" tag), connected with nothing yet, an error in the server's words.
     2. Rows: escaped values, a link only for an https address (never javascript:), "may be off the market", the found
        date and the source name; a row already in Your deals offers Open instead of Send.
     3. Send: POST /send with the company picked in the form, then Your deals reloads and the deal opens by stage.
        Dismiss and Restore: PATCH with the status. A refusal is plain words.
     4. Find listings: the buy box is saved first, then POST /search; 503 keeps the honest words, 422 the skip sentence,
        429 "Searched recently", ok the counts; signed out searches nothing.
     5. The page: script order, no inline handlers, no hand-rolled fetch, no sample rows. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');
const H = require('./_html_scan');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const API_SRC = read('shared/fl-api.js');
const DEALS_SRC = read('shared/fl-api-deals.js');
const LIST_SRC = read('shared/fl-deals-list.js');
const CAND_SRC = read('layers/deal-finder/artifact/candidates.js');
const FINDER = read('layers/deal-finder/artifact/index.html');
const FINDER_MARK = 'function savePipe';

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 40); i++) await tick(); }

const BASE = 'https://api.rivergate.test';
const C1 = 'c1c1c1c1-0000-4000-8000-000000000001';
const C2 = 'c2c2c2c2-0000-4000-8000-000000000002';
const C3 = 'c3c3c3c3-0000-4000-8000-000000000003';
const NEWDEAL = '44444444-4444-4444-8444-444444444444';
const OLDDEAL = '55555555-5555-4555-8555-555555555555';
const NOT_CONNECTED = 'No candidates yet. Connect a listing source or enter one by hand.';
const TODAY_FIND = /^Listing search is not connected yet, so nothing was searched and no listings are shown\./;

function cand(over) {
  return Object.assign({
    id: C1, source: 'rentcast', source_listing_id: 'RC-1', source_url: null,
    address: '12 Rivergate Way, Testville, TX 75001', city: 'Testville', state: 'TX', zip: '75001',
    listed_price: 150000, beds: 3, baths: 2, sqft: 1400, property_type: 'Single Family', est_rent: null,
    days_on_market: 9, listing_status: 'Active', listed_on: '2026-11-30', match: { price: 'pass' }, status: 'new',
    deal_id: null, in_deals_deal_id: null, first_seen_at: '2026-12-10T06:00:00Z', last_seen_at: '2026-12-10T06:00:00Z',
    retrieved_at: '2026-12-10T06:00:00Z', maybe_off_market: false,
  }, over || {});
}
function listBody(over) {
  return Object.assign({ provisioned: true, connected: true, connect_reason: null, provider: 'rentcast',
    candidates: [], counts: { new: 0, sent: 0, dismissed: 0 }, last_run: null }, over || {});
}

function memStore(seed) {
  const store = new Map(seed || []);
  return { store, api: {
    get length() { return store.size; }, key: i => Array.from(store.keys())[i] || null,
    getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
  } };
}

// routes: "METHOD /path?query" (or "/path?query" for GET) -> {status, body} | fn(body) -> {status, body}
function makeWorld(routes, opts) {
  opts = opts || {};
  const ls = memStore(opts.signedOut ? [] : [['fl_auth_token', 'tok-1']]);
  const calls = [], posted = [], order = [];
  const win = {
    console, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 5)), clearTimeout, setInterval, clearInterval,
    URL, URLSearchParams, Promise, Date, JSON, Math, Array, Object, String, Number, isFinite, isNaN, parseFloat,
    FL_API_BASE: BASE, localStorage: ls.api, FormData: function () {}, addEventListener() {},
    fetch: async (url, init) => {
      const u = new URL(url);
      const method = (init && init.method) || 'GET';
      const p = u.pathname + u.search;
      const body = init && init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: p, body });
      order.push(method + ' ' + p);
      const h = routes[method + ' ' + p] || (method === 'GET' ? routes[p] : undefined);
      if (!h) return { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
      const r = typeof h === 'function' ? h(body) : h;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
    location: { search: '', pathname: '/layers/deal-finder/artifact/index.html', href: 'https://board.rivergate.test/layers/deal-finder/artifact/index.html', origin: 'https://board.rivergate.test' },
    history: { replaceState() {} },
  };
  win.window = win;
  win.localSet = {};
  win.parent = { postMessage: (m, origin) => { if (origin === 'https://board.rivergate.test') posted.push(m); } };
  win.flAuth = { token: () => ls.store.get('fl_auth_token'), needsRefresh: () => false, expired: () => false };
  // FLState stub: the page loads and saves the buy box through it; saveNow is recorded in the call order
  win.FLState = {
    load: () => Promise.resolve({ value: opts.box || null, source: 'none' }), save() {}, flush() { order.push('flush'); },
    saveNow: (key, lsKey, v) => { order.push('saveNow ' + key); win.savedBox = v; return Promise.resolve({ ok: true, status: 200 }); },
    local: () => null, setLocal: (k, v) => { win.localSet[k] = v; },
  };
  const ctx = vm.createContext(win);
  vm.runInContext(API_SRC, ctx, { filename: 'fl-api.js' });
  vm.runInContext(DEALS_SRC, ctx, { filename: 'fl-api-deals.js' });
  vm.runInContext(LIST_SRC, ctx, { filename: 'fl-deals-list.js' });
  vm.runInContext(CAND_SRC, ctx, { filename: 'candidates.js' });
  return { win, ctx, calls, posted, order, ls: ls.store };
}
function patchSelects(doc) {
  doc.querySelectorAll('select').forEach(sel => {
    Object.defineProperty(sel, 'options', { get() { return Array.from(sel.querySelectorAll('option')); } });
    sel.remove = function (i) { const o = sel.querySelectorAll('option')[i]; if (o) sel.removeChild(o); };
  });
}
function bodyMarkup(page) { const b = page.slice(page.indexOf('<body>') + 6); return b.slice(0, b.indexOf('<script')); }
function inlineScript(page, marker) {
  for (const body of H.inlineScriptBodies(page)) { if (body.indexOf(marker) >= 0) return body; }
  throw new Error('no inline script with ' + marker);
}
async function openFinder(routes, opts) {
  const w = makeWorld(routes, opts);
  const doc = createDocument(bodyMarkup(FINDER));
  patchSelects(doc);
  w.win.document = doc;
  w.win.confirm = () => true;
  vm.runInContext(inlineScript(FINDER, FINDER_MARK), w.ctx, { filename: 'page.html' });
  await settle();
  return Object.assign(w, { doc, $: id => doc.getElementById(id), card: () => doc.getElementById('df-candidates') });
}
const ENTS = { status: 200, body: [{ code: 'RG1', name: 'Rivergate Holdings' }] };
const tagShown = w => w.doc.querySelector('#df-find .df-tag').style.display !== 'none';
const callsTo = (w, re) => w.calls.filter(c => re.test(c.method + ' ' + c.path));
function base(extra) {
  return Object.assign({ '/api/entities': ENTS, 'GET /api/deals': { status: 200, body: [] } }, extra || {});
}
const LIST_NEW = 'GET /api/deal-candidates?status=new&limit=50';

async function main() {
  // ── 1. states ──────────────────────────────────────────────────────
  section('1. states');
  {
    const w = await openFinder({}, { signedOut: true });
    eq(w.card().textContent, 'Sign in to see listings Scout found for your buy box', 'signed out: the sign-in words');
    eq(w.calls.length, 0, 'signed out: no request at all');
    w.$('df-find').click();
    await settle();
    ok(TODAY_FIND.test(w.$('df-scrape-msg').textContent), 'signed out: Find listings keeps today\'s honest words');
    eq(w.calls.length, 0, 'and still no request');
  }
  {
    const w = await openFinder(base({ [LIST_NEW]: { status: 200, body: listBody({ provisioned: false, connected: false, candidates: [] }) } }));
    eq(w.card().textContent, 'Listing search needs a database update that has not been applied yet', 'database update missing');
  }
  {
    const w = await openFinder(base({ [LIST_NEW]: { status: 200, body: listBody({ connected: false, connect_reason: 'listing search is not turned on', provider: null }) } }));
    ok(w.card().textContent.indexOf(NOT_CONNECTED) === 0, 'not connected: today\'s exact honest text');
    ok(/Listing search is not connected yet, so nothing is shown here\./.test(w.card().textContent), 'and the note under it');
    ok(tagShown(w), 'and Find listings keeps its "not connected yet" tag');
  }
  {
    const w = await openFinder(base({ [LIST_NEW]: { status: 200, body: listBody() } }));
    ok(/No matches for your buy box yet/.test(w.card().textContent), 'connected and empty: no matches yet');
    ok(!tagShown(w), 'connected: the "not connected yet" tag is hidden');
    ok(!/No candidates yet/.test(w.card().textContent), 'and the not-connected words are gone');
  }
  {
    const w = await openFinder(base({ [LIST_NEW]: { status: 500, body: { detail: 'something went wrong on our side' } } }));
    eq(w.card().textContent, 'Listings could not be loaded: Something went wrong on our side.', 'an error in the server\'s words');
  }
  {
    const w = await openFinder(base({ [LIST_NEW]: { status: 403, body: { detail: 'listing candidates belong to a company account, and this account has none' } } }));
    eq(w.card().textContent, 'Listing candidates belong to a company account, and this account has none.', 'a 403 is a plain sentence, not a load error');
  }
  {
    const w = await openFinder(base({ [LIST_NEW]: { status: 403, body: {} } }));
    eq(w.card().textContent, 'Listings are not available to this account.', 'a 403 with no words has a plain fallback');
  }

  // ── 2. rows ────────────────────────────────────────────────────────
  section('2. rows');
  {
    const hostile = '<img src=x onerror="alert(1)"> 9 Example Ct';
    const rows = [
      cand({ address: hostile, source_url: 'javascript:alert(1)', maybe_off_market: true }),
      cand({ id: C2, address: '40 Elm Bend', source_url: 'https://listings.rivergate.test/40-elm' }),
      cand({ id: C3, address: '7 Ash Lane', in_deals_deal_id: OLDDEAL, status: 'new' }),
    ];
    const w = await openFinder(base({ [LIST_NEW]: { status: 200, body: listBody({ candidates: rows, counts: { new: 3, sent: 1, dismissed: 2 } }) },
      ['GET /api/deals/' + OLDDEAL]: { status: 200, body: { id: OLDDEAL, stage: 'decider', address: '7 Ash Lane' } } }));
    const card = w.card();
    eq(card.querySelectorAll('img').length, 0, 'a hostile address makes no element');
    ok(card.innerHTML.indexOf('&lt;img') >= 0 && card.textContent.indexOf(hostile) >= 0, 'and shows as text');
    const r1 = card.querySelector('[data-row="' + C1 + '"]');
    eq(r1.querySelectorAll('a').length, 0, 'a javascript: address gives no link');
    ok(/may be off the market/.test(r1.textContent), 'the off-market flag shows');
    ok(/\$150,000/.test(r1.textContent) && /3 bd \/ 2 ba \/ 1400 sq ft/.test(r1.textContent), 'price and beds/baths/sqft');
    ok(/RentCast · found 2026-12-10/.test(r1.textContent), 'the source name and the found date');
    const a = card.querySelector('[data-row="' + C2 + '"] a');
    ok(!!a && a.getAttribute('href') === 'https://listings.rivergate.test/40-elm' && a.getAttribute('target') === '_blank' &&
      a.getAttribute('rel') === 'noopener noreferrer', 'an https address gives a safe new-tab link');
    const r3 = card.querySelector('[data-row="' + C3 + '"]');
    ok(/Already in Your deals/.test(r3.textContent) && !r3.querySelector('[data-act="send"]') && !!r3.querySelector('[data-act="open"]'),
      'a row already in Your deals offers Open, not Send');
    eq(Array.from(card.querySelectorAll('[data-chip]')).map(b => b.textContent), ['New (3)', 'Dismissed (2)', 'In your deals (1)'], 'one chip per status, with counts');
    r3.querySelector('[data-act="open"]').click();
    await settle();
    eq(w.posted.filter(m => m.type === 'tcc:open-layer'), [{ type: 'tcc:open-layer', layer: 'deal-screener' }], 'Open loads the deal and opens it by its stage');

    card.querySelector('[data-chip="dismissed"]').click();
    await settle();
    eq(callsTo(w, /deal-candidates\?status=dismissed/).map(c => c.path), ['/api/deal-candidates?status=dismissed&limit=50'], 'a chip lists that status');
  }

  {
    // a send cut off before its deal was made: 'sent' with no deal can be restored
    let patched = null;
    const w = await openFinder(base({
      [LIST_NEW]: { status: 200, body: listBody({ candidates: [cand({ status: 'sent', deal_id: null }), cand({ id: C2, status: 'sent', deal_id: OLDDEAL })] }) },
      ['PATCH /api/deal-candidates/' + C1]: b => { patched = b; return { status: 200, body: cand({ status: 'new' }) }; },
    }));
    const stuck = w.card().querySelector('[data-row="' + C1 + '"]');
    ok(/Sent, but no deal was made\. Restore it to try again\./.test(stuck.textContent) && !!stuck.querySelector('[data-act="restore"]') &&
      !stuck.querySelector('[data-act="send"]'), 'a sent row with no deal says so and offers Restore');
    const done = w.card().querySelector('[data-row="' + C2 + '"]');
    ok(/Sent to Your deals/.test(done.textContent) && !done.querySelector('[data-act]'), 'a sent row with its deal offers nothing to change');
    stuck.querySelector('[data-act="restore"]').click();
    await settle();
    eq(patched, { status: 'new' }, 'Restore sends status new');
  }

  // ── 3. send, dismiss, restore ──────────────────────────────────────
  section('3. send, dismiss, restore');
  {
    let lists = 0, dealLists = 0, state = 'new';
    const w = await openFinder(base({
      'GET /api/deals': () => { dealLists++; return { status: 200, body: [] }; },
      [LIST_NEW]: () => { lists++; return { status: 200, body: listBody({ candidates: state === 'new' ? [cand()] : [] }) }; },
      ['POST /api/deal-candidates/' + C1 + '/send']: b => { state = 'sent'; return { status: 201, body: { candidate: cand({ status: 'sent' }),
        deal: { id: NEWDEAL, stage: 'finder', address: '12 Rivergate Way, Testville, TX 75001', entity_code: b.entity_code || null } } }; },
    }));
    w.$('dm-entity').value = 'RG1';
    const before = dealLists;
    w.card().querySelector('[data-act="send"]').click();
    await settle();
    const send = callsTo(w, /^POST \/api\/deal-candidates\/.*\/send$/);
    eq(send.map(c => [c.path, c.body]), [['/api/deal-candidates/' + C1 + '/send', { entity_code: 'RG1' }]], 'Send posts with the company picked in the form');
    ok(dealLists > before, 'then Your deals reloads');
    eq(w.posted.filter(m => m.type === 'tcc:open-layer'), [{ type: 'tcc:open-layer', layer: 'deal-analyzer' }], 'and the new deal opens by its stage');
    eq((w.win.localSet.fl_deal_open_v1 || {}).deal_id, NEWDEAL, 'the deal it opens is the one the server made');
    ok(lists >= 2 && /Sent to Your deals\./.test(w.card().textContent), 'the list reloads and says it was sent');
  }
  {
    const w = await openFinder(base({
      [LIST_NEW]: { status: 200, body: listBody({ candidates: [cand()] }) },
      ['POST /api/deal-candidates/' + C1 + '/send']: { status: 403, body: { detail: 'creating records requires edit access (view is read-only)' } },
    }));
    w.card().querySelector('[data-act="send"]').click();
    await settle();
    ok(/Not sent\. Creating records requires edit access \(view is read-only\)\./.test(w.card().textContent), 'a refused send is the server\'s words');
    eq(w.posted.filter(m => m.type === 'tcc:open-layer').length, 0, 'and nothing opens');
    eq(callsTo(w, /\/send$/)[0].body, {}, 'no company picked: no entity_code is sent');
  }
  {
    const w = await openFinder(base({
      [LIST_NEW]: { status: 200, body: listBody({ candidates: [cand()] }) },
      'GET /api/deal-candidates?status=dismissed&limit=50': { status: 200, body: listBody({ candidates: [cand({ status: 'dismissed' })] }) },
      ['PATCH /api/deal-candidates/' + C1]: b => ({ status: 200, body: cand({ status: b.status }) }),
    }));
    w.card().querySelector('[data-act="dismiss"]').click();
    await settle();
    eq(callsTo(w, /^PATCH /).map(c => c.body), [{ status: 'dismissed' }], 'Dismiss sends the dismissed status');
    w.card().querySelector('[data-chip="dismissed"]').click();
    await settle();
    w.card().querySelector('[data-act="restore"]').click();
    await settle();
    eq(callsTo(w, /^PATCH /).map(c => c.body), [{ status: 'dismissed' }, { status: 'new' }], 'Restore sends the new status');
  }

  // ── 4. Find listings ───────────────────────────────────────────────
  section('4. Find listings');
  async function find(answer, opts) {
    let lists = 0;
    const w = await openFinder(base({
      [LIST_NEW]: () => { lists++; return { status: 200, body: listBody({ connected: !(opts && opts.off), candidates: [] }) }; },
      'POST /api/deal-candidates/search': answer }));
    w.$('df-where').value = '75001';
    const listsBefore = lists;
    w.$('df-find').click();
    await settle();
    return Object.assign(w, { msg: w.$('df-scrape-msg').textContent, listsAfter: lists - listsBefore });
  }
  {
    const w = await find({ status: 503, body: { detail: 'listing search is not connected yet: listing search is not turned on' } }, { off: true });
    ok(/^Listing search is not connected yet: listing search is not turned on\. Nothing was searched and no listings are shown\./.test(w.msg),
      '503: the server\'s not-connected sentence, and nothing searched: ' + w.msg);
    ok(tagShown(w), '503: the "not connected yet" tag stays');
    ok(w.order.indexOf('saveNow buybox') >= 0 && w.order.indexOf('saveNow buybox') < w.order.indexOf('POST /api/deal-candidates/search'),
      'the buy box is saved to the account before the search');
    eq(w.win.savedBox.where, '75001', 'the box that is saved is the one on screen');
    ok(NOT_CONNECTED === w.card().textContent.slice(0, NOT_CONNECTED.length), 'and the card keeps the honest text');
  }
  {
    const w = await find({ status: 503, body: null }, { off: true });
    ok(TODAY_FIND.test(w.msg), '503 with no words: today\'s honest text is the fallback');
  }
  {
    const w = await find({ status: 422, body: { detail: 'Save a buy box first' } });
    eq(w.msg, 'Save a buy box first.', '422: the skip sentence');
  }
  {
    const w = await find({ status: 429, body: { detail: 'Searched recently; try again in a while' } });
    eq(w.msg, 'Searched recently; try again in a while', '429: searched recently');
  }
  {
    const w = await find({ status: 200, body: { status: 'ok', fetched: 7, matched: 3, inserted: 2, updated: 1, reason: null } });
    eq(w.msg, 'Searched: 7 found, 3 match your buy box (2 new, 1 seen before).', 'ok: the counts');
    ok(w.listsAfter >= 1, 'and the list reloads');
  }
  {
    const w = await find({ status: 200, body: { status: 'failed', fetched: 0, matched: null, inserted: null, updated: null, reason: 'http_status:503' } });
    ok(/did not answer, so nothing was changed/.test(w.msg), 'a failed run says nothing changed');
  }

  // ── 5. the page ────────────────────────────────────────────────────
  section('5. the page');
  const SHARED = '../../../shared/';
  const srcs = H.scriptTags(FINDER).filter(t => t.src).map(t => {
    let s = t.src.startsWith(SHARED) ? t.src.slice(SHARED.length) : t.src;
    const q = s.indexOf('?v=');
    return q >= 0 ? s.slice(0, q) : s;
  });
  ok(srcs.indexOf('candidates.js') > srcs.indexOf('fl-deals-list.js') && srcs.indexOf('fl-deals-list.js') >= 0, 'candidates.js loads after fl-deals-list.js');
  // no handler attribute in the page's tags or anywhere in its text, and none written into candidates.js markup (empty allow-list)
  ok(!/\son[a-z]+="/i.test(FINDER) && !H.hasInlineHandler(FINDER, []) && H.inlineHandlerNames(FINDER, []).length === 0 &&
    H.inlineHandlerNames(CAND_SRC, []).length === 0, 'no inline event handlers');
  ok(!/fetch\(/.test(CAND_SRC) && /flApi\.callX\(/.test(CAND_SRC), 'every call goes through flApi.callX');
  ok(!/data-addr=|df-analyze|Zillow|Redfin|Craigslist|Realtor\.com|Facebook/.test(CAND_SRC) && !/data-addr=|df-analyze/.test(FINDER),
    'no sample rows, and candidates.js names no scraped site');
  ok(/Where \(ZIP codes or City, ST, separated by ; — up to 5\)/.test(FINDER) && !/Zillow|a county/.test(FINDER),
    'the Where hint asks only for what the search accepts');
  ok(/id="df-candidates"/.test(FINDER) && FINDER.indexOf(NOT_CONNECTED) >= 0, 'the card is a mount that starts with the honest words');
  ok(/innerHTML/.test(CAND_SRC) && !/innerHTML\s*=\s*[^;]*\bc\.(address|source_url|city)\b/.test(CAND_SRC), 'no raw value is put into markup');
  ok(/Scout can read the candidates/.test(read('layers/deal-finder/learning/EMPLOYEE.md')) &&
    /nothing happens until a person approves it/.test(read('layers/deal-finder/learning/EMPLOYEE.md')), 'EMPLOYEE.md: Scout reads, and proposes through approval');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.log('  FAIL: test crashed: ' + (e && e.stack || e)); process.exit(1); });
