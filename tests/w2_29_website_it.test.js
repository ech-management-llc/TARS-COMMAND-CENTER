'use strict';
/* W2-29 — the Website & IT screen on /api/listings, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_29_website_it.test.js   (exit code 1 on failure)

   The tile's own inline script runs in a vm context together with the real shared/fl-api.js and shared/fl-state.js,
   drawing into tests/mini_dom.js. A fake fetch plays the FL API (listings, properties, units, /api/me, tile-state,
   documents). Made-up data only (the fictitious "Rivergate" set). Nothing reaches a network.

     1. Signed out: says so, asks for no listings, and the outside-sites table says "Not connected" for every site.
     2. Listings grouped by status (Draft / Published in FL / Archived); the empty state; an asking rent the API
        withholds reads "not set, or hidden for your access level", never $0; every value is escaped.
     3. Create: the request body is exactly what was typed (rent "1,850" -> 1850, the property's company attached);
        publishing says plainly it marks the listing in FL only. A missing headline sends nothing.
     4. Edit sends only what changed: a hidden asking rent is never cleared by saving the headline.
     5. Status buttons, the two-step delete, and honest errors (403, 503 "database update").
     6. Units: loaded for the chosen property; switched off with a plain note when the unit link is not ready.
     7. Photos: images upload as documents and are attached on save; a non-image is refused.
     8. Social profile links: web addresses only, saved through tile-state.
     9. The page source: no sample data or preview wording left, no inline handlers, cache tokens unchanged. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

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
async function settle(n) { for (let i = 0; i < (n || 30); i++) await tick(); }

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
const P1 = '0a000000-0000-4000-8000-000000000001', P2 = '0a000000-0000-4000-8000-000000000002';
const U1 = '0b000000-0000-4000-8000-000000000001';

function makeWorld(opts) {
  opts = opts || {};
  const store = new Map();
  if (opts.signedIn !== false) store.set('fl_auth_token', 'tok-1');
  const db = {
    listings: (opts.listings || []).map((r) => Object.assign({ details: null, unit_id: null, unit_label: null, rent_asking: null,
      available_date: null, notes: null, entity_code: 'RIVERGATE_HOLDINGS', property_id: P1 }, r)),
    props: [{ id: P1, address: '12 Rivergate Way', entity_code: 'RIVERGATE_HOLDINGS' },
            { id: P2, address: '40 Mill Lane', entity_code: null }],
    units: { [P1]: [{ id: U1, property_id: P1, label: '2B', status: 'vacant' }], [P2]: [] },
    meta: opts.meta || { statuses: ['draft', 'published', 'archived'], publish: { external: false, note: 'Published marks the listing in FL only. Nothing is posted to a website or any outside site yet.' },
      syndication: { connected: false, note: 'Not connected. Posting listings to outside sites (Zillow, Apartments.com, Facebook, Instagram, X) is not built.' },
      unit_link: { ready: true, note: null } },
    role: opts.role || 'user',
    tileState: opts.tileState || {},
    docs: 0,
  };
  const calls = [];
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
    FormData: function () { this.fields = {}; this.append = (k, v) => { this.fields[k] = v; }; },
    fetch: async (url, init) => {
      const u = new URL(url);
      const method = (init && init.method) || 'GET';
      const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : (init && init.body) || null;
      const key = method + ' ' + u.pathname;
      calls.push({ method, path: u.pathname + u.search, body });
      if (override[key]) { const o = override[key](body); if (o) return answer(o.status, o.body); }
      const m = /^\/api\/listings\/([^/]+)$/.exec(u.pathname);
      if (key === 'GET /api/listings') return answer(200, db.listings.map((r) => Object.assign({}, r)));
      if (key === 'GET /api/listings/meta') return answer(200, db.meta);
      if (key === 'POST /api/listings') {
        const row = Object.assign({ id: '0c000000-0000-4000-8000-00000000000' + (db.listings.length + 1), details: null, unit_id: null,
          unit_label: null, rent_asking: null, available_date: null, notes: null, entity_code: null }, body);
        db.listings.push(row); return answer(201, row);
      }
      if (m && method === 'PATCH') {
        const row = db.listings.find((r) => r.id === decodeURIComponent(m[1]));
        if (!row) return answer(404, { detail: 'listing not found' });
        Object.assign(row, body); return answer(200, Object.assign({}, row));
      }
      if (m && method === 'DELETE') {
        const i = db.listings.findIndex((r) => r.id === decodeURIComponent(m[1]));
        if (i < 0) return answer(404, { detail: 'listing not found' });
        db.listings.splice(i, 1); return { ok: true, status: 204, json: async () => null };
      }
      if (key === 'GET /api/properties') return answer(200, db.props);
      if (key === 'GET /api/units') return answer(200, db.units[u.searchParams.get('property_id')] || []);
      if (key === 'GET /api/me') return answer(200, { user_id: 'u-1', role: db.role, entity_codes: ['RIVERGATE_HOLDINGS'] });
      if (key === 'GET /api/tile-state/website_profile') {
        return db.tileState.website_profile ? answer(200, { state: db.tileState.website_profile }) : answer(404, { detail: 'none' });
      }
      if (key === 'PUT /api/tile-state/website_profile') { db.tileState.website_profile = body.state; return answer(200, { key: 'website_profile', state: body.state }); }
      if (key === 'POST /api/documents') { db.docs++; return answer(201, { id: '0d000000-0000-4000-8000-00000000000' + db.docs, kind: body.fields.kind }); }
      if (/^\/api\/documents\/[^/]+\/download$/.test(u.pathname)) return answer(200, { url: 'https://files.rivergate.test/signed/x.jpg', expires_in: 300 });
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
  return { win, doc, db, calls, T: win.FLWebsiteIt, $: (id) => doc.getElementById(id) };
}
const listingCalls = (w, method) => w.calls.filter((c) => c.method === method && c.path.indexOf('/api/listings') === 0 && c.path !== '/api/listings/meta');
function click(el) { el.click(); }
function byText(root, sel, text) { return Array.from(root.querySelectorAll(sel)).find((e) => e.textContent.indexOf(text) >= 0) || null; }
function setSelect(el, v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }

const ROWS = [
  { id: '0c000000-0000-4000-8000-0000000000a1', headline: 'Bright two-bed by the river', status: 'draft', rent_asking: 1850 },
  { id: '0c000000-0000-4000-8000-0000000000a2', headline: 'Corner studio', status: 'published', rent_asking: null, unit_label: '1A' },
  { id: '0c000000-0000-4000-8000-0000000000a3', headline: 'Old cottage', status: 'archived', rent_asking: 1200,
    details: { photo_document_ids: ['0d000000-0000-4000-8000-0000000000f1'] } },
];

async function main() {
  section('1. signed out: honest, no listing calls, outside sites not connected');
  {
    const w = makeWorld({ signedIn: false });
    await w.T.ready; await settle();
    ok(w.$('wi-state').style.display === 'block', 'the state card shows');
    ok(w.$('wi-state-body').textContent.indexOf('Sign in to see your listings') >= 0, 'it asks the person to sign in');
    ok(w.$('wi-list-card').style.display === 'none', 'no list is shown');
    eq(listingCalls(w, 'GET').length, 0, 'no listings were asked for');
    const cells = Array.from(w.$('wi-syn').querySelectorAll('td')).map((t) => t.textContent);
    eq(cells, ['Zillow', 'Not connected', 'Apartments.com', 'Not connected', 'Facebook', 'Not connected', 'Instagram', 'Not connected', 'X', 'Not connected'],
      'every outside site says Not connected');
    ok(/not built/.test(w.$('wi-syn-note').textContent), 'the note says syndication is not built');
  }

  section('2. grouped by status; empty state; withheld rent; escaping');
  {
    const w = makeWorld({ listings: ROWS });
    await w.T.ready; await settle();
    const groups = {};
    w.doc.querySelectorAll('[data-group]').forEach((g) => { groups[g.getAttribute('data-group')] = g.querySelectorAll('.wi-row').length; });
    eq(groups, { draft: 1, published: 1, archived: 1 }, 'one row in each status group');
    ok(w.$('wi-list').textContent.indexOf('1 published in FL · 1 draft · 1 archived') >= 0, 'the summary counts by status');
    const pub = w.doc.querySelector('[data-group="published"] .wi-row');
    ok(pub.textContent.indexOf('Published in FL') >= 0, 'a published row is tagged "Published in FL"');
    ok(pub.textContent.indexOf('Asking rent not set, or hidden for your access level') >= 0, 'a withheld rent is never shown as a number');
    ok(pub.textContent.indexOf('$0') < 0, 'and never as $0');
    ok(w.doc.querySelector('[data-group="draft"] .wi-row').textContent.indexOf('$1,850/mo') >= 0, 'a real rent shows as $1,850/mo');
    ok(w.doc.querySelector('[data-group="archived"] .wi-row').textContent.indexOf('1 photo') >= 0, 'the photo count shows');
    ok(pub.textContent.indexOf('12 Rivergate Way') >= 0 && pub.textContent.indexOf('Unit 1A') >= 0, 'the property address and unit show');

    const owner = makeWorld({ listings: ROWS, role: 'owner' });
    await owner.T.ready; await settle();
    ok(owner.doc.querySelector('[data-group="published"] .wi-row').textContent.indexOf('Asking rent not set') >= 0
      && owner.doc.querySelector('[data-group="published"] .wi-row').textContent.indexOf('hidden') < 0, 'an owner reads plain "not set"');

    const empty = makeWorld({ listings: [] });
    await empty.T.ready; await settle();
    ok(empty.$('wi-empty') && empty.$('wi-empty').textContent.indexOf('No listings yet') >= 0, 'the empty state says No listings yet');
    ok(empty.$('wi-form-card').style.display === 'block', 'the form is ready for the first one');

    const evil = makeWorld({ listings: [{ id: '0c000000-0000-4000-8000-0000000000e1', status: 'draft', headline: '<img src=x onerror=alert(1)> it\'s "ours" & more', unit_label: '<b>9</b>' }] });
    await evil.T.ready; await settle();
    ok(evil.$('wi-list').querySelector('img') === null && evil.$('wi-list').querySelector('b b') === null, 'markup in a headline or label is not markup');
    ok(evil.$('wi-list').textContent.indexOf('<img src=x onerror=alert(1)> it\'s "ours" & more') >= 0, 'it shows as the text it is');
    eq(evil.T.esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;', 'esc escapes all five characters');
  }

  section('3. create: the body is what was typed; publish is honest; a missing headline sends nothing');
  {
    const w = makeWorld({ listings: [] });
    await w.T.ready; await settle();
    eq(Array.from(w.$('wi-prop').querySelectorAll('option')).map((o) => o.textContent), ['Pick a property…', '12 Rivergate Way', '40 Mill Lane'], 'the property picker lists the API properties');
    setSelect(w.$('wi-prop'), P1); await settle();
    w.$('wi-headline').value = '   ';
    click(w.$('wi-save')); await settle();
    eq(listingCalls(w, 'POST').length, 0, 'a blank headline sends nothing');
    ok(w.$('wi-form-msg').textContent.indexOf('headline') >= 0, 'and says what is missing');

    w.$('wi-headline').value = 'Sunny upstairs flat';
    w.$('wi-rent').value = '1,850';
    w.$('wi-status').value = 'published';
    w.$('wi-date').value = '2027-02-01';
    click(w.$('wi-save')); await settle();
    const posts = listingCalls(w, 'POST');
    eq(posts.length, 1, 'one create');
    eq(posts[0].body, { property_id: P1, headline: 'Sunny upstairs flat', available_date: '2027-02-01', status: 'published',
      rent_asking: 1850, entity_code: 'RIVERGATE_HOLDINGS' }, 'the body is exactly what was typed, with the property company');
    ok(w.$('wi-msg').textContent.indexOf('marks the listing in FL only') >= 0, 'publishing says it marks the listing in FL only');
    ok(w.doc.querySelector('[data-group="published"] .wi-row') !== null, 'the new listing is listed under Published');
    eq(w.$('wi-headline').value, '', 'the form is cleared for the next one');

    w.$('wi-prop').value = P2; w.$('wi-headline').value = 'Mill Lane cottage'; w.$('wi-rent').value = 'about 900';
    click(w.$('wi-save')); await settle();
    eq(listingCalls(w, 'POST').length, 1, 'a rent that is not a number sends nothing');
    ok(w.$('wi-form-msg').textContent.indexOf('Asking rent must be a number') >= 0, 'and says so');
  }

  section('4. edit sends only what changed');
  {
    const w = makeWorld({ listings: ROWS });
    await w.T.ready; await settle();
    click(byText(w.doc.querySelector('[data-group="published"]'), 'button', 'Edit')); await settle();
    eq(w.$('wi-form-title').textContent, 'EDIT LISTING', 'the form switches to editing');
    eq(w.$('wi-rent').value, '', 'the withheld rent is blank');
    ok(w.$('wi-rent-hint').textContent.indexOf('Leave it blank to keep') >= 0, 'and the hint says blank keeps what is saved');
    w.$('wi-headline').value = 'Corner studio, newly painted';
    click(w.$('wi-save')); await settle();
    const patches = listingCalls(w, 'PATCH');
    eq(patches.length, 1, 'one update');
    eq(patches[0].body, { headline: 'Corner studio, newly painted' }, 'only the headline is sent: the hidden rent is not cleared');
    eq(patches[0].path, '/api/listings/' + ROWS[1].id, 'to the right listing');

    click(byText(w.doc.querySelector('[data-group="draft"]'), 'button', 'Edit')); await settle();
    w.$('wi-rent').value = '';
    click(w.$('wi-save')); await settle();
    eq(listingCalls(w, 'PATCH')[1].body, { rent_asking: null }, 'clearing a rent the person can see sends null on purpose');

    click(byText(w.doc.querySelector('[data-group="draft"]'), 'button', 'Edit')); await settle();
    setSelect(w.$('wi-prop'), P2); await settle();
    click(w.$('wi-save')); await settle();
    eq(listingCalls(w, 'PATCH')[2].body, { property_id: P2, entity_code: null }, 'moving the property carries its company along');

    const n = listingCalls(w, 'PATCH').length;
    click(byText(w.doc.querySelector('[data-group="archived"]'), 'button', 'Edit')); await settle();
    click(w.$('wi-save')); await settle();
    eq(listingCalls(w, 'PATCH').length, n, 'saving with nothing changed sends nothing');
    eq(w.$('wi-form-msg').textContent, 'Nothing changed.', 'and says so');
  }

  section('5. status buttons, two-step delete, honest errors');
  {
    const w = makeWorld({ listings: ROWS });
    await w.T.ready; await settle();
    click(byText(w.doc.querySelector('[data-group="draft"]'), 'button', 'Mark published in FL')); await settle();
    eq(listingCalls(w, 'PATCH')[0].body, { status: 'published' }, 'Mark published sends only the status');
    ok(w.$('wi-msg').textContent.indexOf('Nothing was posted to any website') >= 0, 'and says nothing was posted');
    eq(w.doc.querySelectorAll('[data-group="published"] .wi-row').length, 2, 'it moves to the Published group');

    click(byText(w.doc.querySelector('[data-group="archived"]'), 'button', 'Restore to draft')); await settle();
    eq(listingCalls(w, 'PATCH')[1].body, { status: 'draft' }, 'Restore to draft');

    const del = () => byText(w.doc, 'button[data-act="del"][data-id="' + ROWS[1].id + '"]', '');
    click(del()); await settle();
    eq(listingCalls(w, 'DELETE').length, 0, 'the first Delete click deletes nothing');
    ok(del().textContent.indexOf('Click again') >= 0, 'it asks for a second click');
    click(del()); await settle();
    eq(listingCalls(w, 'DELETE').length, 1, 'the second click deletes');
    ok(!w.db.listings.some((r) => r.id === ROWS[1].id) && del() === null, 'the row is gone');

    const f = makeWorld({ listings: ROWS, override: {
      ['PATCH /api/listings/' + ROWS[0].id]: () => ({ status: 403, body: { detail: "only the listing's creator or an admin can edit it" } }),
      'POST /api/listings': () => ({ status: 503, body: { detail: 'This feature needs a database update that has not been applied yet. Linking a listing to a unit needs a database update that has not been applied yet. Use the unit label for now.' } }),
    } });
    await f.T.ready; await settle();
    click(byText(f.doc.querySelector('[data-group="draft"]'), 'button', 'Archive')); await settle();
    ok(f.$('wi-msg').textContent.indexOf('Your access does not let you make this change') >= 0
      && f.$('wi-msg').textContent.indexOf("creator or an admin") >= 0, 'a 403 is said plainly, with the reason');
    eq(f.db.listings[0].status, 'draft', 'and nothing changed');
    setSelect(f.$('wi-prop'), P1); await settle();
    f.$('wi-unit').value = U1; f.$('wi-headline').value = 'Unit 2B';
    click(f.$('wi-save')); await settle();
    ok(f.$('wi-form-msg').textContent.indexOf('needs a database update') >= 0, 'a 503 says a database update is needed');
    eq(f.$('wi-headline').value, 'Unit 2B', 'and the typed form is kept');
  }

  section('6. units for the chosen property; off with a note when the link is not ready');
  {
    const w = makeWorld({ listings: [] });
    await w.T.ready; await settle();
    ok(w.$('wi-unit').disabled && w.$('wi-unit-hint').textContent.indexOf('Pick a property first') >= 0, 'no property, no units');
    setSelect(w.$('wi-prop'), P1); await settle();
    eq(Array.from(w.$('wi-unit').querySelectorAll('option')).map((o) => o.textContent), ['No unit', '2B (vacant)'], 'the property units are offered');
    ok(!w.$('wi-unit').disabled, 'and can be picked');
    w.$('wi-unit').value = U1; w.$('wi-headline').value = 'Door 2B';
    click(w.$('wi-save')); await settle();
    eq(listingCalls(w, 'POST')[0].body.unit_id, U1, 'the unit id is sent');
    setSelect(w.$('wi-prop'), P2); await settle();
    ok(w.$('wi-unit-hint').textContent.indexOf('no units on file') >= 0, 'a property with no units says so');

    const off = makeWorld({ listings: [], meta: { unit_link: { ready: false, note: 'Linking a listing to a unit needs a database update that has not been applied yet. Use the unit label for now.' } } });
    await off.T.ready; await settle();
    setSelect(off.$('wi-prop'), P1); await settle();
    ok(off.$('wi-unit').disabled, 'the unit picker is off');
    ok(off.$('wi-unit-hint').textContent.indexOf('database update') >= 0, 'with the plain database-update note');
    eq(off.calls.filter((c) => c.path.indexOf('/api/units') === 0).length, 0, 'and units are not asked for');
    ok(off.$('wi-status-hint').textContent.indexOf('in FL only') >= 0, 'a meta without a publish note still gets the honest default');

    // Review C-1: moving a listing that has a unit to a property with no units (picker disabled) clears the unit,
    // so the API (which refuses a move that keeps the old property's unit) accepts the change.
    const LU = { id: '0c000000-0000-4000-8000-0000000000b1', headline: 'Door 2B', status: 'draft', property_id: P1, unit_id: U1, unit_label: '2B' };
    const mv = makeWorld({ listings: [LU] });
    await mv.T.ready; await settle();
    click(byText(mv.doc.querySelector('[data-group="draft"]'), 'button', 'Edit')); await settle();
    eq(mv.$('wi-unit').value, U1, 'the saved unit is picked when editing');
    setSelect(mv.$('wi-prop'), P2); await settle();
    ok(mv.$('wi-unit').disabled, 'the new property has no units, so the picker is off');
    click(mv.$('wi-save')); await settle();
    eq(listingCalls(mv, 'PATCH')[0].body, { property_id: P2, unit_id: null, entity_code: null }, 'the move carries unit_id null');

    // Units that fail to load at the new property: the move still clears the unit.
    const bad = makeWorld({ listings: [LU], override: { 'GET /api/units': () => ({ status: 500, body: { detail: 'boom' } }) } });
    await bad.T.ready; await settle();
    click(byText(bad.doc.querySelector('[data-group="draft"]'), 'button', 'Edit')); await settle();
    ok(bad.$('wi-unit').disabled && bad.$('wi-unit-hint').textContent.indexOf('could not be loaded') >= 0, 'units could not be loaded');
    bad.$('wi-headline').value = 'Door 2B, renamed';
    click(bad.$('wi-save')); await settle();
    eq(listingCalls(bad, 'PATCH')[0].body, { headline: 'Door 2B, renamed' }, 'staying put keeps the saved unit (nothing about it is sent)');
    click(byText(bad.doc.querySelector('[data-group="draft"]'), 'button', 'Edit')); await settle();
    setSelect(bad.$('wi-prop'), P2); await settle();
    click(bad.$('wi-save')); await settle();
    eq(listingCalls(bad, 'PATCH')[1].body, { property_id: P2, unit_id: null, entity_code: null }, 'moving clears it');
  }

  section('7. photos');
  {
    const w = makeWorld({ listings: ROWS });
    await w.T.ready; await settle();
    click(byText(w.doc.querySelector('[data-group="archived"]'), 'button', 'Edit')); await settle();
    ok(w.$('wi-photos').querySelectorAll('.wi-photo').length === 1, 'the saved photo shows');
    eq(w.$('wi-photos').querySelector('img').getAttribute('src'), 'https://files.rivergate.test/signed/x.jpg', 'with its signed address');
    const added = await w.T.uploadPhotos([{ name: 'kitchen.jpg', type: 'image/jpeg' }, { name: 'lease.pdf', type: 'application/pdf' }]);
    await settle();
    eq(added, 1, 'one image uploaded');
    const ups = w.calls.filter((c) => c.method === 'POST' && c.path === '/api/documents');
    eq(ups.length, 1, 'the PDF was never sent');
    eq(ups[0].body.fields.kind, 'listing_photo', 'uploaded as a listing photo');
    eq(ups[0].body.fields.entity_code, 'RIVERGATE_HOLDINGS', 'under the property company');
    ok(w.$('wi-form-msg').textContent.indexOf('lease.pdf is not an image') >= 0, 'the refused file is named');
    click(w.$('wi-save')); await settle();
    eq(listingCalls(w, 'PATCH')[0].body, { details: { photo_document_ids: ['0d000000-0000-4000-8000-0000000000f1', '0d000000-0000-4000-8000-000000000001'] } },
      'saving attaches the new photo after the old one');
    click(byText(w.doc.querySelector('[data-group="archived"]'), 'button', 'Edit')); await settle();
    click(w.$('wi-photos').querySelector('[data-act="photo-del"]')); await settle();
    click(w.$('wi-save')); await settle();
    eq(listingCalls(w, 'PATCH')[1].body.details.photo_document_ids, ['0d000000-0000-4000-8000-000000000001'], 'removing a photo sends the shorter list');
  }

  section('8. social profile links');
  {
    const w = makeWorld({ listings: [] });
    await w.T.ready; await settle();
    eq(Array.from(w.$('wi-profile').querySelectorAll('input')).map((i) => i.value), ['', '', '', '', ''], 'nothing saved, nothing shown (no sample links)');
    w.$('wi-pf-facebook').value = 'javascript:alert(1)';
    await w.T.saveProfile(); await settle();
    ok(w.$('wi-profile-msg').textContent.indexOf('Facebook must be a web address') >= 0, 'a non-web address is refused');
    eq(w.calls.filter((c) => c.method === 'PUT').length, 0, 'and nothing is saved');
    w.$('wi-pf-facebook').value = 'facebook.com/rivergate-homes';
    w.$('wi-pf-website').value = 'https://rivergate.example/';
    await w.T.saveProfile(); await settle();
    const puts = w.calls.filter((c) => c.method === 'PUT' && c.path === '/api/tile-state/website_profile');
    eq(puts.length, 1, 'saved through tile-state');
    eq(puts[0].body.state, { facebook: 'https://facebook.com/rivergate-homes', instagram: '', x: '', youtube: '', website: 'https://rivergate.example/' }, 'as full web addresses');
    ok(w.$('wi-profile-msg').textContent.indexOf('saved to your account') >= 0, 'and says where');

    const again = makeWorld({ listings: [], tileState: { website_profile: { instagram: 'https://instagram.com/rivergate' } } });
    await again.T.ready; await settle();
    eq(again.$('wi-pf-instagram').value, 'https://instagram.com/rivergate', 'a saved link loads back');
    eq(again.T.normalizeUrl('localhost').error, 'is not a web address', 'a bare word is not a web address');

    const wire = /<div class="wire-note">Saved to your account\.([^<]*)<\/div>/.exec(HTML);
    ok(!!wire, 'the social links carry a wire note');
    const note = wire ? wire[1] : '';
    ok(!/not built/.test(note), 'the social-links note does not say "not built"');
    eq(note, ' Your public website does not show these yet: the public listings feed carries your published listings only, not these links.', 'the social-links note reads as one whole sentence');
  }

  section('9. the page source');
  {
    ['PREVIEW', 'Live build', 'Sample data', '102 Remington', '1,900', 'echmanagement', 'Published (preview)', 'posted</span>'].forEach((s) => {
      ok(HTML.indexOf(s) < 0, 'no "' + s + '" left on the page');
    });
    ok(!/\son[a-z]+\s*=/i.test(HTML), 'no inline event handlers');
    const tokens = (HTML.match(/\?v=[^"']+/g) || []);
    ok(tokens.length === 4 && tokens.every((t) => t === '?v=' + require('fs').readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8').match(/tcc-tilehome-live-(\d+[a-z])/)[1]), 'the cache tokens carry the wave stamp in sw.js');
    ok(HTML.indexOf("You don't have access to any companies yet.") < 0 || HTML.indexOf('Ask the owner of this account to give you access.') >= 0, 'frozen wording untouched');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
