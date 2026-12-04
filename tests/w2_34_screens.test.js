'use strict';
/* W2-34 — the Construction Files and Sensitive Documents screens, run (not grepped). Plain node.
   Run:  node tests/w2_34_screens.test.js   (exit code 1 on failure)

   Each page's body markup is drawn into tests/mini_dom.js; shared/fl-linked-docs.js and the page's own
   script (construction.js / sensitive.js) run in a vm window with a fake API. Made-up data only.

   Construction Files
     1. The company picker lists the account's ACTIVE companies from GET /api/entities; no sample code
        is left on the page.
     2. Upload with "Attach to": the file is uploaded with its type and company, then linked to the
        chosen property; choosing a type but no record uploads nothing.
     3. Details: where the file is attached (labelled from the record lists), Unlink, Attach to a deal;
        409 / 403 / 503 are worded.
     4. Filters: cost papers only (no new request), attached-to-a-property (asks the server with
        ?target=); changing the record type drops the old record's filter; Delete only where the
        server allows it (genesis or the uploader), Edit also for the owner.
   Sensitive Documents
     5. Empty words: the owner sees "No sensitive documents stored yet."; anyone else is told these are
        limited to cleared principals. The old "next release" wording is gone.
     6. A fresh session opens without a dialog; the step-up token is reused in memory for the next
        open; a stale session gets the password dialog (email fixed, wrong password worded, password
        cleared), then the open goes through; Cancel opens nothing; 403 is worded with no dialog;
        a step-up refused at download asks once more; a rate-limit answer is worded as one; a stale
        cached shared component asks for a reload instead of crashing.
     7. Last opened: the owner reads it from the activity trail (DOC_DOWNLOAD rows, paged); anyone else
        sees only this device's record, and the trail is not asked; a trail without its database
        update says so; a search cut short (page cap, later page failed) never claims "No opens
        recorded yet", and the server's not_covered caveat gets one plain line. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LD_SRC = read('shared/fl-linked-docs.js');
const CF_HTML = read('layers/construction-files/artifact/index.html');
const CF_SRC = read('layers/construction-files/artifact/construction.js');
const SD_HTML = read('layers/sensitive-documents/artifact/index.html');
const SD_SRC = read('layers/sensitive-documents/artifact/sensitive.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 20); i++) await tick(); }

function bodyOf(html) {
  const m = /<body>([\s\S]*?)<script/.exec(html);
  if (!m) throw new Error('no body');
  return m[1];
}
function btnIn(el, label) {
  return Array.from(el.querySelectorAll('button')).find(b => b.textContent === label) || null;
}
function change(el, value) { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); }
function optionValues(sel) { return Array.from(sel.querySelectorAll('option')).map(o => o.getAttribute('value')); }

const U = (n) => (String(n).repeat(8) + '-' + String(n).repeat(4) + '-4' + String(n).repeat(3) + '-8' + String(n).repeat(3) + '-' + String(n).repeat(12));
const ME = U('a'), OTHER = U('b'), D1 = U(1), D2 = U(2), D3 = U(3), P1 = U(4), P2 = U(5), DEAL1 = U(6), WO1 = U(7), L1 = U(8);

// One window: the page's markup, fl-linked-docs.js, the page script, a fake API.
function world(html, src, opts) {
  opts = opts || {};
  const doc = createDocument(bodyOf(html));
  const calls = [];
  const srv = Object.assign({
    me: { user_id: ME, email: 'owner@rivergate.example', role: 'owner', is_genesis: false },
    entities: [{ code: 'RIVERGATE_HOLD', name: 'Rivergate Holdings', active: true },
               { code: 'RIVERGATE_OLD', name: 'Rivergate Old Co', active: false },
               { code: 'RIVERGATE_OPS', name: 'Rivergate Ops' }],
    docs: [],
    records: {
      '/api/properties': [{ id: P1, address: '14 Rivergate Lane', entity_code: 'RIVERGATE_HOLD' }, { id: P2, address: '9 Mill Pond Rd' }],
      '/api/deals': [{ id: DEAL1, address: '201 Ferry St', stage: 'analyzer' }],
      '/api/work-orders': [{ id: WO1, property_id: P1, status: 'open', details: { summary: 'Replace porch rail' } }],
    },
    links: {},
    audit: null,
    stepUp: [], download: [], signIn: [], link: null, unlink: null, upload: null,
  }, opts.srv || {});
  const store = new Map();
  const win = {
    document: doc, console, URL, setTimeout, clearTimeout,
    location: { origin: 'https://board.example.test', href: 'https://board.example.test/layers/x/artifact/index.html' },
    opened: [], posted: [],
  };
  win.window = win;
  win.open = (u) => { win.opened.push(u); return null; };
  win.parent = { postMessage: (m, o) => win.posted.push({ m, o }) };
  let tokenN = 0;
  win.flAuth = {
    configured: () => true,
    email: () => (opts.noEmail ? null : srv.me.email),
    signIn: async (email, password) => {
      calls.push({ fn: 'signIn', email, password });
      const a = srv.signIn.length ? srv.signIn.shift() : { access_token: 'fresh' };
      return a;
    },
  };
  win.flApi = {
    authed: () => opts.signedIn !== false,
    authExpired: () => false,
    callX: async (method, p, body) => {
      calls.push({ fn: 'callX', method, path: p, body });
      if (srv.records[p]) return { ok: true, status: 200, data: srv.records[p] };
      if (p.indexOf('/api/audit') === 0) {
        if (typeof srv.audit === 'function') return srv.audit(p);
        return { ok: false, status: 403, data: null };
      }
      return { ok: false, status: 404, data: null };
    },
  };
  win.flMe = { read: async () => { calls.push({ fn: 'me' }); return { ok: true, status: 200, data: srv.me }; } };
  win.flEntities = { listX: async () => { calls.push({ fn: 'entities' }); return { ok: true, status: 200, data: srv.entities }; } };
  win.FLState = { local: (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), setLocal: (k, v) => { store.set(k, JSON.stringify(v)); } };
  win.flDocuments = {
    list: async (f) => { calls.push({ fn: 'list', filters: f }); return { ok: true, status: 200, data: srv.docs }; },
    upload: async (file, meta) => { calls.push({ fn: 'upload', name: file.name, meta }); return srv.upload || { ok: true, status: 201, data: { id: D3 } }; },
    link: async (id, type, tid) => { calls.push({ fn: 'link', id, type, tid }); return srv.link || { ok: true, status: 201, data: { id: L1 } }; },
    listLinks: async (id) => { calls.push({ fn: 'listLinks', id }); return { ok: true, status: 200, data: srv.links[id] || [] }; },
    unlink: async (id, lid) => { calls.push({ fn: 'unlink', id, lid }); return srv.unlink || { ok: true, status: 204, data: {} }; },
    del: async (id) => { calls.push({ fn: 'del', id }); return { ok: true, status: 204, data: {} }; },
    stepUp: async () => { calls.push({ fn: 'stepUp' }); return srv.stepUp.length ? srv.stepUp.shift() : { ok: true, status: 200, data: { token: 'su-' + (++tokenN), expires_in: 300 } }; },
    downloadUrlSensitive: async (id, tok) => { calls.push({ fn: 'dl', id, tok }); return srv.download.length ? srv.download.shift() : { ok: true, status: 200, data: { url: 'https://files.example.test/s/' + id } }; },
  };
  const ctx = vm.createContext(win);
  vm.runInContext(opts.ldSrc || LD_SRC, ctx, { filename: 'fl-linked-docs.js' });
  vm.runInContext(src, ctx, { filename: 'page.js' });
  return { win, doc, calls, srv, store, $: (id) => doc.getElementById(id) };
}
const cfRows = (w) => w.$('cf-list').querySelectorAll('.fl-ldoc-row');
const sdRows = (w) => w.$('sd-list').querySelectorAll('.fl-ldoc-row');

const CF_DOCS = [
  { id: D1, name: 'Rivergate site plan.pdf', kind: 'blueprint', created_by: ME, entity_code: 'RIVERGATE_HOLD', uploaded_at: '2026-11-02T15:00:00Z', size_bytes: 1048576, notes: 'rev B' },
  { id: D2, name: 'Framing quote.pdf', kind: 'quote', created_by: OTHER, uploaded_at: '2026-11-03T15:00:00Z' },
];

(async function main() {
  section('1. Construction Files: company picker');
  {
    ok(CF_HTML.indexOf('ECH_') < 0 && SD_HTML.indexOf('ECH_') < 0, 'no sample company code left on either page');
    const w = world(CF_HTML, CF_SRC);
    w.win.flConstructionFiles.start(w.doc);
    await settle();
    eq(optionValues(w.$('cf-entity')), ['', 'RIVERGATE_HOLD', 'RIVERGATE_OPS'], 'upload picker: no company + active companies only');
    eq(optionValues(w.$('cf-f-entity')), ['', '-', 'RIVERGATE_HOLD', 'RIVERGATE_OPS'], 'filter picker: every / none / active companies');
    eq(w.$('cf-entity-note').textContent, '', 'no note when the companies loaded');

    const w2 = world(CF_HTML, CF_SRC, { srv: { entities: [] } });
    w2.win.flConstructionFiles.start(w2.doc);
    await settle();
    ok(w2.$('cf-entity-note').textContent.indexOf('No companies yet') >= 0, 'no companies: says where to add one');

    const w3 = world(CF_HTML, CF_SRC);
    w3.win.flEntities.listX = async () => ({ ok: false, status: 403, data: null });
    w3.win.flConstructionFiles.start(w3.doc);
    await settle();
    eq(w3.$('cf-entity-note').textContent, "You don't have access to any companies yet.", 'a 403 uses the frozen no-access wording');
  }

  section('2. Construction Files: upload and attach');
  {
    const w = world(CF_HTML, CF_SRC);
    w.win.flConstructionFiles.start(w.doc);
    await settle();
    change(w.$('cf-kind'), 'permit');
    change(w.$('cf-entity'), 'RIVERGATE_OPS');
    change(w.$('cf-attach-type'), 'property');
    await settle();
    ok(!w.$('cf-attach-wrap').hidden, 'the record picker appears');
    const labels = Array.from(w.$('cf-attach-id').querySelectorAll('option')).map(o => o.textContent);
    eq(labels, ['Choose…', '14 Rivergate Lane · RIVERGATE_HOLD', '9 Mill Pond Rd'], 'properties labelled by address and company');
    w.$('cf-file').files = [{ name: 'permit.pdf' }];
    w.$('cf-upload').click();
    await settle();
    eq(w.calls.filter(c => c.fn === 'upload').length, 0, 'type chosen but no record: nothing uploaded');
    ok(w.$('cf-msg').textContent.indexOf('Choose which property') >= 0, 'and says what is missing');
    change(w.$('cf-attach-id'), P2);
    w.$('cf-upload').click();
    await settle();
    eq(w.calls.filter(c => c.fn === 'upload'), [{ fn: 'upload', name: 'permit.pdf', meta: { kind: 'permit', notes: 'via Construction Files', entity_code: 'RIVERGATE_OPS' } }], 'uploaded with its type and company');
    eq(w.calls.filter(c => c.fn === 'link'), [{ fn: 'link', id: D3, type: 'property', tid: P2 }], 'then linked to the chosen property');
    eq(w.$('cf-msg').textContent, 'Uploaded and attached to that property.', 'and says so');

    const w2 = world(CF_HTML, CF_SRC, { srv: { link: { ok: false, status: 403, data: null } } });
    w2.win.flConstructionFiles.start(w2.doc);
    await settle();
    change(w2.$('cf-attach-type'), 'deal');
    await settle();
    change(w2.$('cf-attach-id'), DEAL1);
    w2.$('cf-file').files = [{ name: 'a.pdf' }];
    w2.$('cf-upload').click();
    await settle();
    ok(w2.$('cf-msg').textContent.indexOf('Uploaded, but it could not be attached to that deal (you can see it but cannot change it)') === 0, 'upload kept, refused attach worded');

    const w3 = world(CF_HTML, CF_SRC, { srv: { upload: { ok: false, status: 403, data: null } } });
    w3.win.flConstructionFiles.start(w3.doc);
    await settle();
    w3.$('cf-file').files = [{ name: 'q.pdf' }];
    w3.$('cf-upload').click();
    await settle();
    ok(w3.$('cf-msg').textContent.indexOf('needs financial clearance') >= 0 && w3.calls.filter(c => c.fn === 'link').length === 0, 'a refused cost upload is worded and nothing is linked');
  }

  section('3. Construction Files: details, unlink, attach');
  {
    const links = {}; links[D1] = [{ id: L1, document_id: D1, target_type: 'property', target_id: P1 },
                                   { id: U(9), document_id: D1, target_type: 'work_order', target_id: WO1 },
                                   { id: U('c'), document_id: D1, target_type: 'lease', target_id: U('d') }];
    const w = world(CF_HTML, CF_SRC, { srv: { docs: CF_DOCS, links } });
    w.win.flConstructionFiles.start(w.doc);
    await settle();
    const row = Array.from(cfRows(w)).find(r => r.getAttribute('data-doc-id') === D1);
    btnIn(row, 'Details').click();
    await settle();
    const panel = row.querySelector('.fl-ldoc-panel');
    ok(!panel.hidden, 'the details panel opens');
    ok(panel.textContent.indexOf('Notes: rev B') >= 0, 'notes shown');
    const lines = Array.from(panel.querySelectorAll('.cf-link-row')).map(l => l.textContent);
    eq(lines, ['property14 Rivergate Lane · RIVERGATE_HOLDUnlink', 'work orderReplace porch rail · 14 Rivergate Lane · openUnlink'], 'attachments labelled from the record lists');
    ok(panel.textContent.indexOf('Also attached to 1 other record') >= 0, 'a lease link is counted, not hidden');
    btnIn(panel.querySelectorAll('.cf-link-row')[0], 'Unlink').click();
    await settle();
    eq(w.calls.filter(c => c.fn === 'unlink'), [{ fn: 'unlink', id: D1, lid: L1 }], 'Unlink sends that link id');
    ok(panel.textContent.indexOf('Taken off 14 Rivergate Lane') >= 0, 'and says what was taken off');

    const sels = panel.querySelectorAll('select');
    change(sels[0], 'deal');
    await settle();
    eq(optionValues(sels[1]), ['', DEAL1], 'the deal picker lists deals');
    btnIn(panel, 'Attach').click();
    await settle();
    eq(w.calls.filter(c => c.fn === 'link').length, 0, 'Attach with no record chosen sends nothing');
    change(sels[1], DEAL1);
    btnIn(panel, 'Attach').click();
    await settle();
    eq(w.calls.filter(c => c.fn === 'link'), [{ fn: 'link', id: D1, type: 'deal', tid: DEAL1 }], 'Attach links the file to the deal');
    ok(panel.textContent.indexOf('Attached. It now shows on that deal too.') >= 0, 'and says so');

    for (const [status, words] of [[409, 'already attached to that deal'], [403, 'cannot change it'], [503, 'database update'], [422, 'a sensitive document cannot be linked']]) {
      const w2 = world(CF_HTML, CF_SRC, { srv: { docs: CF_DOCS, links, link: { ok: false, status, data: status === 422 ? { detail: 'a sensitive document cannot be linked to a shared record' } : null } } });
      w2.win.flConstructionFiles.start(w2.doc);
      await settle();
      const r2 = cfRows(w2)[0];
      btnIn(r2, 'Details').click();
      await settle();
      const p2 = r2.querySelector('.fl-ldoc-panel');
      const s2 = p2.querySelectorAll('select');
      change(s2[0], 'deal'); await settle(); change(s2[1], DEAL1);
      btnIn(p2, 'Attach').click();
      await settle();
      ok(p2.textContent.indexOf(words) >= 0, 'attach ' + status + ' is worded: ' + words);
    }

    const w3 = world(CF_HTML, CF_SRC, { srv: { docs: CF_DOCS, links, unlink: { ok: false, status: 403, data: null } } });
    w3.win.flConstructionFiles.start(w3.doc);
    await settle();
    const r3 = Array.from(cfRows(w3)).find(r => r.getAttribute('data-doc-id') === D1);
    btnIn(r3, 'Details').click();
    await settle();
    btnIn(r3.querySelectorAll('.cf-link-row')[0], 'Unlink').click();
    await settle();
    ok(r3.textContent.indexOf('Only the person who attached it') >= 0, 'a refused unlink is worded');
  }

  section('4. Construction Files: filters and own-file actions');
  {
    const w = world(CF_HTML, CF_SRC, { srv: { docs: CF_DOCS, me: { user_id: ME, email: 'crew@rivergate.example', role: 'user', is_genesis: false } } });
    w.win.flConstructionFiles.start(w.doc);
    await settle();
    eq(cfRows(w).length, 2, 'both files listed');
    const mineRow = Array.from(cfRows(w)).find(r => r.getAttribute('data-doc-id') === D1);
    const otherRow = Array.from(cfRows(w)).find(r => r.getAttribute('data-doc-id') === D2);
    ok(!!btnIn(mineRow, 'Delete') && !!btnIn(mineRow, 'Edit'), 'own file: Delete and Edit');
    ok(!btnIn(otherRow, 'Delete') && !btnIn(otherRow, 'Edit'), "someone else's file (not owner): no Delete or Edit");
    ok(mineRow.textContent.indexOf('by you') >= 0, 'own file says "by you"');
    const lists = w.calls.filter(c => c.fn === 'list').length;
    change(w.$('cf-f-tier'), 'cost');
    eq(Array.from(cfRows(w)).map(r => r.getAttribute('data-doc-id')), [D2], 'cost papers only');
    change(w.$('cf-f-tier'), '');
    change(w.$('cf-f-entity'), 'RIVERGATE_HOLD');
    eq(Array.from(cfRows(w)).map(r => r.getAttribute('data-doc-id')), [D1], 'one company only');
    change(w.$('cf-f-entity'), '-');
    eq(Array.from(cfRows(w)).map(r => r.getAttribute('data-doc-id')), [D2], 'files with no company');
    eq(w.calls.filter(c => c.fn === 'list').length, lists, 'these filters ask the server nothing');
    change(w.$('cf-f-entity'), '');
    change(w.$('cf-f-type'), 'property');
    await settle();
    ok(!w.$('cf-f-target-wrap').hidden, 'the record picker appears');
    change(w.$('cf-f-target'), P1);
    await settle();
    eq(w.calls.filter(c => c.fn === 'list').pop().filters, { target: 'property:' + P1, category: 'construction' }, 'attached-to asks the server with ?target=');
    w.srv.docs = [];
    change(w.$('cf-f-target'), P2);
    await settle();
    ok(w.$('cf-list').textContent.indexOf('No construction files are attached to that property yet.') >= 0, 'an empty target says so plainly');
    change(w.$('cf-f-type'), '');
    await settle();
    eq(w.calls.filter(c => c.fn === 'list').pop().filters, { category: 'construction' }, 'clearing the filter drops the target');
    ok(w.$('cf-list').textContent.indexOf('No construction files yet.') >= 0, 'and the default empty words come back');

    // C-1: changing the record type drops the old record's filter
    const w2 = world(CF_HTML, CF_SRC, { srv: { docs: [] } });
    w2.win.flConstructionFiles.start(w2.doc);
    await settle();
    change(w2.$('cf-f-type'), 'property');
    await settle();
    change(w2.$('cf-f-target'), P1);
    await settle();
    eq(w2.calls.filter(c => c.fn === 'list').pop().filters, { target: 'property:' + P1, category: 'construction' }, 'narrowed to the property');
    ok(w2.$('cf-list').textContent.indexOf('attached to that property') >= 0, 'with the property empty words');
    change(w2.$('cf-f-type'), 'deal');
    await settle();
    eq(w2.$('cf-f-target').value, '', 'the record picker is back to Choose…');
    eq(w2.calls.filter(c => c.fn === 'list').pop().filters, { category: 'construction' }, 'switching property -> deal: the next list call has no target');
    ok(w2.$('cf-list').textContent.indexOf('attached to that property') < 0 && w2.$('cf-list').textContent.indexOf('No construction files yet.') >= 0, 'and the property empty words are gone');
    const before = w2.calls.filter(c => c.fn === 'list').length;
    change(w2.$('cf-f-type'), 'work_order');
    await settle();
    eq(w2.calls.filter(c => c.fn === 'list').length, before, 'no target set: changing the type again asks the server nothing');

    // C-3: Delete follows the server's rule (genesis or the uploader); the owner may still Edit a file
    // of a company he holds. CT3: someone else's file with no company is one the owner sees only
    // through the record it is attached to, and the server refuses his change (404): no Edit there.
    // (This pin used to say "owner, someone else's file: Edit stays" about D2, the no-company file;
    // that intent now sits on D3, a file of a company the owner holds.)
    const D3DOC = { id: D3, name: 'Permit set.pdf', kind: 'permit', created_by: OTHER, entity_code: 'RIVERGATE_HOLD', uploaded_at: '2026-11-04T15:00:00Z' };
    const ownerMe = { user_id: ME, email: 'owner@rivergate.example', role: 'owner', is_genesis: false, entity_codes: ['RIVERGATE_HOLD'] };
    const w3 = world(CF_HTML, CF_SRC, { srv: { docs: CF_DOCS.concat([D3DOC]), me: ownerMe } });
    w3.win.flConstructionFiles.start(w3.doc);
    await settle();
    const own = Array.from(cfRows(w3)).find(r => r.getAttribute('data-doc-id') === D1);
    const theirs = Array.from(cfRows(w3)).find(r => r.getAttribute('data-doc-id') === D3);
    const viaRecord = Array.from(cfRows(w3)).find(r => r.getAttribute('data-doc-id') === D2);
    ok(!!btnIn(own, 'Delete') && !!btnIn(own, 'Edit'), 'owner, own file: Delete and Edit');
    ok(!btnIn(theirs, 'Delete'), "owner, someone else's file: no Delete (the server would refuse it)");
    ok(!!btnIn(theirs, 'Edit'), "owner, someone else's file of a company he holds: Edit stays");
    ok(!btnIn(viaRecord, 'Edit'), "owner, someone else's file with no company: no Edit (the server would answer 404)");
    {
      // the same under a property filter, and an older server whose /api/me has no entity_codes
      const w5 = world(CF_HTML, CF_SRC, { srv: { docs: [CF_DOCS[1]], me: ownerMe } });
      w5.win.flConstructionFiles.start(w5.doc);
      await settle();
      change(w5.$('cf-f-type'), 'property');
      await settle();
      change(w5.$('cf-f-target'), P1);
      await settle();
      ok(cfRows(w5).length === 1 && !btnIn(cfRows(w5)[0], 'Edit'), 'a file listed only through the property filter has no Edit');
      const w6 = world(CF_HTML, CF_SRC, { srv: { docs: CF_DOCS.concat([D3DOC]) } });
      w6.win.flConstructionFiles.start(w6.doc);
      await settle();
      const rowsOf6 = (id) => Array.from(cfRows(w6)).find(r => r.getAttribute('data-doc-id') === id);
      ok(!!btnIn(rowsOf6(D1), 'Edit'), 'no entity_codes from the server: the owner still edits his own upload');
      ok(!btnIn(rowsOf6(D3), 'Edit') && !btnIn(rowsOf6(D2), 'Edit'), 'and gets no Edit on files he did not upload');
      const w7 = world(CF_HTML, CF_SRC, { srv: { docs: CF_DOCS.concat([D3DOC]), me: { user_id: ME, email: 'crew@rivergate.example', role: 'user', is_genesis: false, entity_codes: ['RIVERGATE_HOLD'] } } });
      w7.win.flConstructionFiles.start(w7.doc);
      await settle();
      const r7 = Array.from(cfRows(w7)).find(r => r.getAttribute('data-doc-id') === D3);
      ok(!!r7 && !btnIn(r7, 'Edit'), "a member with a grant on the file's company gets no Edit on someone else's file (view may be read-only)");
    }
    const w4 = world(CF_HTML, CF_SRC, { srv: { docs: CF_DOCS, me: { user_id: U('e'), email: 'support@platform.example', role: 'genesis', is_genesis: true } } });
    w4.win.flConstructionFiles.start(w4.doc);
    await settle();
    ok(Array.from(cfRows(w4)).every(r => !!btnIn(r, 'Delete')), 'genesis: Delete on every file');
  }

  section('5. Sensitive Documents: empty words');
  {
    ok(SD_HTML.indexOf('next release') < 0 && SD_SRC.indexOf('next release') < 0, 'the "coming with the next release" wording is gone');
    let w = world(SD_HTML, SD_SRC);
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    eq(w.$('sd-list').textContent.trim(), 'No sensitive documents stored yet.', 'owner: none stored yet');
    eq(w.calls.filter(c => c.fn === 'list')[0].filters, { category: 'sensitive' }, 'the list asks for the sensitive category');
    w = world(SD_HTML, SD_SRC, { srv: { me: { user_id: ME, email: 'crew@rivergate.example', role: 'user' } } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    ok(w.$('sd-list').textContent.indexOf('Only cleared principals can see them') >= 0, 'anyone else: told these are limited to cleared principals');
    ok(w.$('sd-list').textContent.indexOf('construction') < 0, 'never the construction words');
    eq(optionValues(w.$('sd-entity')), ['', 'RIVERGATE_HOLD', 'RIVERGATE_OPS'], 'company picker from the account');
  }

  const SD_DOCS = [{ id: D1, name: 'W-2 2025 Rivergate.pdf', kind: 'tax_form_w2', created_by: ME, uploaded_at: '2026-11-01T10:00:00Z' },
                   { id: D2, name: 'EIN letter.pdf', kind: 'ein_letter', created_by: OTHER, uploaded_at: '2026-11-02T10:00:00Z' }];
  const rowOf = (w, id) => Array.from(sdRows(w)).find(r => r.getAttribute('data-doc-id') === id);

  section('6. Sensitive Documents: re-authentication and open');
  {
    // fresh session: no dialog, token reused for the second open
    let w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    ok(rowOf(w, D1).textContent.indexOf('W-2 2025 Rivergate.pdf') >= 0, 'names show on this tile (unlocked)');
    btnIn(rowOf(w, D1), 'Open').click();
    await settle();
    ok(!w.$('sd-reauth'), 'a fresh session opens without the dialog');
    eq(w.calls.filter(c => c.fn === 'dl'), [{ fn: 'dl', id: D1, tok: 'su-1' }], 'download carries the step-up token');
    eq(w.win.opened, ['https://files.example.test/s/' + D1], 'the file opens');
    btnIn(rowOf(w, D2), 'Open').click();
    await settle();
    eq(w.calls.filter(c => c.fn === 'stepUp').length, 1, 'the second open reuses the token in memory');
    eq(w.calls.filter(c => c.fn === 'dl').map(c => c.tok), ['su-1', 'su-1'], 'same token for both downloads');
    eq(w.store.size, 1, 'the device record holds open times only');
    ok(!JSON.stringify([...w.store.values()]).includes('su-1'), 'the step-up token is never stored');

    // stale session: dialog, wrong password, right password
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, stepUp: [{ ok: false, status: 401, data: { detail: { error: 'reauth_required' } } }],
                                        signIn: [{ error: 'Invalid login credentials' }, { access_token: 'fresh' }] } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    btnIn(rowOf(w, D1), 'Open').click();
    await settle();
    const dlg = w.$('sd-reauth');
    ok(!!dlg, 'a stale session shows the password dialog');
    ok(dlg.querySelector('[role="dialog"]').getAttribute('aria-modal') === 'true', 'it is a modal dialog');
    const email = w.$('sd-reauth-email'), pw = w.$('sd-reauth-pw');
    ok(email.value === 'owner@rivergate.example' && email.hasAttribute('readonly'), 'the email is the signed-in one and cannot be changed');
    eq(pw.getAttribute('type'), 'password', 'the password is masked');
    w.$('sd-reauth-ok').click();
    await settle();
    eq(w.$('sd-reauth-msg').textContent, 'Enter your password.', 'an empty password is refused before sending');
    eq(w.calls.filter(c => c.fn === 'signIn').length, 0, 'nothing sent');
    pw.value = 'wrong-pass';
    w.$('sd-reauth-ok').click();
    await settle();
    eq(w.$('sd-reauth-msg').textContent, 'That password didn’t match. Try again.', 'a wrong password is worded');
    eq(pw.value, '', 'the password box is cleared after a try');
    ok(!!w.$('sd-reauth'), 'the dialog stays open');
    eq(w.calls.filter(c => c.fn === 'dl').length, 0, 'nothing downloaded yet');
    pw.value = 'right-pass';
    pw.dispatchEvent(new Event('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    eq(w.calls.filter(c => c.fn === 'signIn').map(c => c.email), ['owner@rivergate.example', 'owner@rivergate.example'], 'sign-in uses the signed-in email');
    ok(!w.$('sd-reauth'), 'the dialog closes after a good password');
    eq(w.calls.filter(c => c.fn === 'stepUp').length, 2, 'step-up is minted again after the fresh sign-in');
    eq(w.calls.filter(c => c.fn === 'dl'), [{ fn: 'dl', id: D1, tok: 'su-1' }], 'then the download goes through');
    eq(w.win.opened, ['https://files.example.test/s/' + D1], 'and the file opens');

    // cancel
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, stepUp: [{ ok: false, status: 401, data: null }] } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    btnIn(rowOf(w, D1), 'Open').click();
    await settle();
    w.$('sd-reauth-pw').dispatchEvent(new Event('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    ok(!w.$('sd-reauth'), 'Escape closes the dialog');
    eq(w.calls.filter(c => c.fn === 'dl').length + w.win.opened.length, 0, 'Cancel opens nothing');
    ok(rowOf(w, D1).querySelector('.fl-ldoc-inline') === null, 'and shows no error');
    ok(!btnIn(rowOf(w, D1), 'Open').disabled, 'the Open button is usable again');

    // 403: cleared principals, no dialog
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, stepUp: [{ ok: false, status: 403, data: null }] } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    btnIn(rowOf(w, D1), 'Open').click();
    await settle();
    ok(!w.$('sd-reauth'), '403: no dialog');
    ok(rowOf(w, D1).textContent.indexOf('limited to cleared principals') >= 0, '403 is worded');

    // the password is accepted but the server still says re-authenticate
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, stepUp: [{ ok: false, status: 401 }, { ok: false, status: 401 }] } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    btnIn(rowOf(w, D1), 'Open').click();
    await settle();
    w.$('sd-reauth-pw').value = 'right-pass';
    w.$('sd-reauth-ok').click();
    await settle();
    ok(rowOf(w, D1).textContent.indexOf('still asks for a fresher sign-in') >= 0, 'a second refusal after a good password is worded');

    // a step-up token refused at download: one more confirmation, then the open
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, download: [{ ok: false, status: 401, data: { detail: { error: 'step_up_required' } } }] } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    btnIn(rowOf(w, D1), 'Open').click();
    await settle();
    ok(!!w.$('sd-reauth'), 'a refused token at download asks for the password');
    w.$('sd-reauth-pw').value = 'right-pass';
    w.$('sd-reauth-ok').click();
    await settle();
    eq(w.calls.filter(c => c.fn === 'dl').map(c => c.tok), ['su-1', 'su-2'], 'the retry uses the newly minted token');
    eq(w.win.opened.length, 1, 'and opens the file');

    // C-4: Supabase's rate-limit answer is worded as a rate limit, not as a network problem
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, stepUp: [{ ok: false, status: 401, data: null }],
                                        signIn: [{ error: 'Request rate limit reached' }, { error: 'Could not reach Supabase. Check your connection.' }, { error: 'rate_limited' }] } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    btnIn(rowOf(w, D1), 'Open').click();
    await settle();
    w.$('sd-reauth-pw').value = 'p1'; w.$('sd-reauth-ok').click(); await settle();
    eq(w.$('sd-reauth-msg').textContent, 'Too many tries. Wait a minute, then try again.', '"Request rate limit reached" reads as too many tries');
    w.$('sd-reauth-pw').value = 'p2'; w.$('sd-reauth-ok').click(); await settle();
    eq(w.$('sd-reauth-msg').textContent, 'Could not reach the sign-in service. Check your connection and try again.', 'a real network failure still reads as one');
    w.$('sd-reauth-pw').value = 'p3'; w.$('sd-reauth-ok').click(); await settle();
    eq(w.$('sd-reauth-msg').textContent, 'Too many tries. Wait a minute, then try again.', 'rate_limited reads as too many tries');
    const SP = w.win.flSensitiveDocs._signInProblem;
    eq(SP('Sign-in failed (429)'), 'Too many tries. Wait a minute, then try again.', 'a bare 429 reads as too many tries');
    eq(SP('Email rate limit exceeded'), 'Too many tries. Wait a minute, then try again.', 'another rate-limit wording');
    eq(SP('network'), 'Could not reach the sign-in service. Check your connection and try again.', 'a thrown sign-in (network) is a network problem');
    eq(SP('Invalid login credentials'), 'That password didn’t match. Try again.', 'wrong password unchanged');

    // C-3: the owner is not offered Delete on a document someone else uploaded
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    ok(!!btnIn(rowOf(w, D1), 'Delete'), 'owner, own document: Delete');
    ok(!btnIn(rowOf(w, D2), 'Delete') && !!btnIn(rowOf(w, D2), 'Edit'), "owner, someone else's document: Edit but no Delete");

    // S-1: a stale cached fl-linked-docs.js (old API) does not crash the page
    const OLD_LD = 'window.flLinkedDocs = { mountStrip: function () {}, mountCategory: function () { return { reload: function () {} }; } };';
    for (const [html, src, startFn, listId] of [[SD_HTML, SD_SRC, 'flSensitiveDocs', 'sd-list'], [CF_HTML, CF_SRC, 'flConstructionFiles', 'cf-list']]) {
      const ws = world(html, src, { ldSrc: OLD_LD });
      let threw = null;
      try { ws.win[startFn].start(ws.doc); } catch (e) { threw = e; }
      await settle();
      ok(threw === null, startFn + ': no crash against the old shared component');
      ok(ws.$(listId).textContent.indexOf('Reload the page') >= 0, startFn + ': asks for a reload in plain words');
    }

    // signed out
    w = world(SD_HTML, SD_SRC, { signedIn: false });
    w.win.flSensitiveDocs.start(w.doc);
    await settle();
    ok(w.$('sd-list').textContent.indexOf('Sign in to see documents.') >= 0, 'signed out: says so');
  }

  section('7. Sensitive Documents: last opened');
  {
    let pages = 0;
    const audit = (p) => {
      pages++;
      if (p.indexOf('before=') < 0) {
        return { ok: true, status: 200, data: { events: [
          { at: '2026-11-30T15:05:00Z', action: 'DOC_UPLOAD', row_id: D2, actor_email: 'owner@rivergate.example' },
          { at: '2026-11-29T15:05:00Z', action: 'DOC_DOWNLOAD', row_id: D1, actor_email: 'partner@rivergate.example' },
          { at: '2026-11-20T15:05:00Z', action: 'DOC_DOWNLOAD', row_id: D1, actor_email: 'owner@rivergate.example' },
        ], has_more: true, next_before: 'cursor2' } };
      }
      return { ok: true, status: 200, data: { events: [], has_more: false, next_before: null } };
    };
    let w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, audit } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle(40);
    const auditCalls = w.calls.filter(c => c.fn === 'callX' && c.path.indexOf('/api/audit') === 0).map(c => c.path);
    ok(auditCalls.length >= 1 && auditCalls[0] === '/api/audit?table=documents&limit=500', 'the owner reads the document activity trail');
    ok(auditCalls.some(p => p === '/api/audit?table=documents&limit=500&before=cursor2'), 'and pages on while a document is unaccounted for');
    const m1 = rowOf(w, D1).querySelector('.fl-ldoc-meta').textContent;
    ok(/Last opened Nov 29, 2026, \d{1,2}:05 (AM|PM) by partner@rivergate\.example/.test(m1), 'the newest open, with who (' + m1 + ')');
    ok(rowOf(w, D2).querySelector('.fl-ldoc-meta').textContent.indexOf('No opens recorded yet') >= 0, 'an upload is not an open');
    eq(w.$('sd-trail-note').textContent, '', 'no device note when the trail is in use');
    btnIn(rowOf(w, D2), 'Open').click();
    await settle();
    ok(rowOf(w, D2).querySelector('.fl-ldoc-meta').textContent.indexOf('by owner@rivergate.example') >= 0, 'an open just made shows at once');

    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, audit: () => ({ ok: false, status: 503, data: null }) } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle(40);
    ok(w.$('sd-trail-note').textContent.indexOf('needs a database update that has not been applied yet') >= 0, 'trail without its database update: says so');

    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, me: { user_id: ME, email: 'partner@rivergate.example', role: 'user' }, audit } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle(40);
    eq(w.calls.filter(c => c.fn === 'callX' && c.path.indexOf('/api/audit') === 0).length, 0, 'not the owner: the trail is not asked');
    ok(w.$('sd-trail-note').textContent.indexOf('visible to the account owner') >= 0, 'and the note says who can see it');
    ok(rowOf(w, D1).querySelector('.fl-ldoc-meta').textContent.indexOf('opened') < 0, 'nothing claimed before an open');
    btnIn(rowOf(w, D1), 'Open').click();
    await settle();
    ok(rowOf(w, D1).querySelector('.fl-ldoc-meta').textContent.indexOf('You last opened this on this device') >= 0, 'after an open: this device only, labelled so');
    void pages;

    // C-5 / S-2: a search cut short at the page cap does not claim "No opens recorded yet"
    const OTHER_DOC = U('f');
    const NOT_COVERED = ["Only changes recorded with your account's tenant are shown."];
    // by cursor, so the two trail loads (list loaded, then /api/me) see the same pages
    const capped = (p) => {
      const m = /before=c(\d+)/.exec(p);
      const n = m ? Number(m[1]) + 1 : 1;
      if (n <= 4) {
        return { ok: true, status: 200, data: { events: Array.from({ length: 500 }, (_, i) => ({ at: '2026-11-30T10:00:00Z', action: 'DOC_DOWNLOAD', row_id: OTHER_DOC, actor_email: 'x@rivergate.example', i })), has_more: true, next_before: 'c' + n, not_covered: NOT_COVERED } };
      }
      return { ok: true, status: 200, data: { events: [{ at: '2026-10-01T10:00:00Z', action: 'DOC_DOWNLOAD', row_id: D1, actor_email: 'owner@rivergate.example' }], has_more: false, next_before: null, not_covered: NOT_COVERED } };
    };
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, audit: capped } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle(60);
    const capCalls = w.calls.filter(c => c.fn === 'callX' && c.path.indexOf('/api/audit') === 0);
    eq(new Set(capCalls.map(c => c.path)).size, 4, 'at most 4 pages are read');
    const capMeta = rowOf(w, D1).querySelector('.fl-ldoc-meta').textContent;
    ok(capMeta.indexOf('No opens recorded yet') < 0, 'cut short: not "No opens recorded yet" (' + capMeta + ')');
    ok(capMeta.indexOf('Not opened recently (only the latest activity was checked)') >= 0, 'cut short: says only the latest activity was checked');
    ok(w.$('sd-trail-note').textContent.indexOf('Opens recorded before your account was set up for it are not included.') >= 0, "the server's not_covered caveat gets one plain line");

    // a later page failing is also a cut-short search
    const laterFails = (p) => {
      if (p.indexOf('before=') < 0) return { ok: true, status: 200, data: { events: [], has_more: true, next_before: 'c1' } };
      return { ok: false, status: 500, data: null };
    };
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, audit: laterFails } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle(60);
    ok(rowOf(w, D1).querySelector('.fl-ldoc-meta').textContent.indexOf('Not opened recently') >= 0, 'a later page failed: not claimed as never opened');
    eq(w.$('sd-trail-note').textContent, '', 'no caveat line when the server sent none');

    // the whole trail read and no open: "No opens recorded yet" stays
    w = world(SD_HTML, SD_SRC, { srv: { docs: SD_DOCS, audit: () => ({ ok: true, status: 200, data: { events: [], has_more: false, next_before: null } }) } });
    w.win.flSensitiveDocs.start(w.doc);
    await settle(60);
    ok(rowOf(w, D1).querySelector('.fl-ldoc-meta').textContent.indexOf('No opens recorded yet') >= 0, 'whole trail read, no open: "No opens recorded yet"');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
