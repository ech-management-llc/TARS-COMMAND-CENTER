'use strict';
/* W2-33 — Document Navigator: folders from the vocabulary, record kinds, the lock on protected files,
   TD-253 counts, plain words, your own folders, search and the edit form.
   Plain node, no dependencies. Run:  node tests/w2_33_docnav.test.js   (exit code 1 on failure)

   Part 1 tests layers/document-navigator/artifact/navigator.js (the logic with no browser) directly.
   Part 2 boots the tile's real inline script inside tests/mini_dom.js with fake API helpers that answer
   the way the server does, then clicks through it: folder counts, the lock row, an escaped hostile name,
   the edit form's PATCH body, search (server and fallback), and making one of your own folders.
   All data is invented. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const N = require('../layers/document-navigator/artifact/navigator.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

// ── Part 1: the logic ──────────────────────────────────────────────────────────────────────────
section('1. escaping');
eq(N.esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;', 'esc escapes all five characters');
eq(N.esc(null), '', 'esc of null is empty');

section('2. vocabulary');
const V = N.normalizeVocab(null);
eq(V.source, 'built-in', 'no answer -> the built-in map');
eq(N.folderForKind(V, 'tax_form_1099'), 'tax', 'a 1099 files under Tax');
eq(N.folderForKind(V, 'blueprint'), 'plans', 'a blueprint files under Plans');
eq(N.folderForKind(V, 'permit'), 'permits', 'a permit files under Permits');
eq(N.folderForKind(V, 'insurance_policies'), 'insurance', 'the old folder-name slug still files correctly');
eq(N.folderForKind(V, 'inbound_unclassified'), 'inbox', 'unsorted inbound mail files under Waiting to be sorted');
eq(N.folderForKind(V, 'brand_new_kind'), 'general', 'an unknown type files under General, never an invented folder');
ok(N.isSensitive(V, 'owner_pii') && !N.isSensitive(V, 'lease') && N.isCost(V, 'quote'), 'tiers');
const SERVER = { folders: [{ id: 'leases', label: 'Leases', source_tile: 'rent-roll', upload_kind: 'lease', kinds: ['lease'] },
  { id: 'zz', label: 'Odd', kinds: ['odd_kind'] }, { id: 'general', label: 'General', upload_kind: 'general', kinds: ['general'] }],
  fallback_folder: 'general', record_folders: { loan: 'leases' }, record_fallback_folder: 'general',
  sensitive_kinds: ['odd_kind'], cost_kinds: [] };
const VS = N.normalizeVocab(SERVER);
ok(VS.source === 'server' && N.folderForKind(VS, 'odd_kind') === 'zz' && N.isSensitive(VS, 'odd_kind'), 'a server answer is used as sent');
eq(N.normalizeVocab({ folders: [] }).source, 'built-in', 'an empty answer cannot empty the folder list');
eq(N.recordFolder(V, 'loan'), 'loans-lenders', 'loan records shelve under Loans and lenders');
eq(N.recordFolder(V, 'tax_filing'), 'tax', 'tax filings shelve under Tax');
eq(N.recordFolder(V, 'something_else'), 'records', 'an unknown record type shelves under Other records');
const choices = N.kindChoices(V, 'odd_legacy');
eq(choices[0].label, 'Current type', 'a stored type that is not a choice is still offered as the current one');
ok(!choices.some(g => g.options.some(o => o.kind === 'inbound_unclassified')), '"waiting to be sorted" is not offered as a choice');
ok(choices.some(g => g.options.some(o => o.kind === 'tax_return' && o.tier === 'sensitive')), 'protected types are marked in the list');
eq(N.typeLabel('tax_form_w2'), 'W-2 form', 'plain type names');

section('3. record kinds (GET /api/admin-records/kinds, any likely shape)');
eq(N.parseRecordKinds(['loan', 'vendor', 'loan', 'Bad Kind']).map(k => k.kind), ['loan', 'vendor'], 'a list of strings (deduped, invalid dropped)');
eq(N.parseRecordKinds([{ kind: 'tax_filing', label: 'Tax filing', gate: 'financials_sensitive' }])[0],
  { kind: 'tax_filing', label: 'Tax filing', gate: 'financials_sensitive' }, 'a list of objects');
eq(N.parseRecordKinds({ kinds: [{ key: 'bank_account' }] }).map(k => k.kind), ['bank_account'], 'an envelope');
eq(N.parseRecordKinds(null), [], 'nothing usable -> empty (the caller falls back and says so)');

section('4. references resolve by folder id, folder name or stored type');
eq(N.resolveNoteFolder(V, 'permits'), 'permits', 'by id');
eq(N.resolveNoteFolder(V, 'Permits & Codes'), 'permits', 'by the old folder name');
eq(N.resolveNoteFolder(V, 'Personal Information'), 'personal-info', 'by label, case-insensitive');
eq(N.resolveNoteFolder(V, 'lease'), 'leases', 'by the type a drop box stores');

section('5. TD-253 counts');
const c = N.countEntries([{ type: 'reference' }]);
eq(N.countLabel(c), '1 reference', 'a typed name counts as a reference, never as an item or a record');
eq(N.countLabel(N.countEntries([{ type: 'file' }, { type: 'file' }, { type: 'record' }, { type: 'reference' }])),
  '2 files · 1 record · 1 reference', 'each sort counted on its own');
eq(N.countLabel(N.countEntries([])), 'Empty', 'an empty folder says Empty');

section('6. your own folders');
let s = N.addCustomFolder(null, '  Warranties ');
eq(s.state.folders, [{ id: 'c_warranties', label: 'Warranties' }], 'a folder is made');
ok(N.addCustomFolder(s.state, 'warranties').error, 'a duplicate name is refused');
ok(N.addCustomFolder(s.state, '   ').error, 'a blank name is refused');
let st = N.assignDoc(s.state, 'doc-1', 'c_warranties');
eq(st.assign, { 'doc-1': 'c_warranties' }, 'a file is put in it');
eq(N.assignDoc(st, 'doc-1', 'c_missing').assign, {}, 'putting a file in a folder that does not exist takes it out instead');
eq(N.removeCustomFolder(st, 'c_warranties'), { folders: [], assign: {} }, 'removing the folder removes its assignments');
eq(N.normalizeCustom({ folders: [{ id: 'evil"><x', label: 'x' }, { id: 'c_ok', label: '' }], assign: { a: 'c_none' } }),
  { folders: [], assign: {} }, 'a malformed saved state is cleaned, never trusted');

section('7. the edit form');
const DOC = { id: 'd1', name: 'scan.pdf', kind: 'general', entity_code: 'ENT_A', notes: null };
eq(N.buildPatch(DOC, { name: 'scan.pdf', kind: 'general', entity_code: 'ENT_A', notes: '' }), null, 'nothing changed -> no request');
eq(N.buildPatch(DOC, { name: ' Lease 4.pdf ', kind: 'lease', entity_code: '', notes: 'signed' }),
  { name: 'Lease 4.pdf', kind: 'lease', entity_code: null, notes: 'signed' }, 'only changed fields; blank company = no company');
ok(N.validateForm({ name: ' ', kind: 'lease' }), 'a blank name is refused before sending');
eq(N.validateForm({ name: 'a', kind: 'lease', notes: '' }), null, 'a good form passes');
ok(/not switched on/.test(N.editAnswerText({ ok: false, status: 405 })), '405 = not switched on yet');
ok(/changed this file while/.test(N.editAnswerText({ ok: false, status: 409 })), '409 = reload');
ok(/account owner/.test(N.editAnswerText({ ok: false, status: 403, data: { detail: 'only the account owner can take a document out of a protected type' } })), '403 shows the server reason');
ok(/not cleared/.test(N.editAnswerText({ ok: false, status: 403, data: { detail: "that document type is protected (cost or sensitive) — it requires the 'financials_sensitive' clearance" } })), 'the clearance refusal is said in plain words');
ok(!/financials_sensitive/.test(N.editAnswerText({ ok: false, status: 403, data: { detail: "requires the 'financials_sensitive' clearance" } })), 'no internal capability name reaches the screen');

// ── Part 2: the tile, booted ───────────────────────────────────────────────────────────────────
const HTML = read('layers/document-navigator/artifact/index.html');
section('8. the page text');
ok(!/\son[a-z]+\s*=/i.test(HTML.replace(/<script[\s\S]*?<\/script>/g, '')), 'no inline event handlers in the markup');
ok(!/onclick=/.test(HTML), 'no inline onclick anywhere (data goes through data- attributes)');
['Dana', 'pass #6', 'vault wiring', 'Standalone public view', 'A UI/index never owns', 'STUB_DOCUMENTS', 'exactly what your account holds']
  .forEach(w => ok(HTML.indexOf(w) < 0, 'no developer or false wording: ' + JSON.stringify(w)));
ok(/\?v=20261128a/.test(HTML), 'the cache-bust tokens on shared scripts are left as they were');

function bodyMarkup() {
  const b = /<body>([\s\S]*?)<script/.exec(HTML)[1];
  return b;
}
function mainScript() {
  const re = /<script>([\s\S]*?)<\/script>/g; let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf('Document Navigator (W2-33)') >= 0) return m[1]; }
  throw new Error('main script not found');
}
try { new vm.Script(mainScript()); ok(true, 'the inline script parses'); } catch (e) { ok(false, 'the inline script parses: ' + e.message); }

function boot(opts) {
  opts = opts || {};
  const doc = createDocument(bodyMarkup());
  const calls = [], saves = [], drops = [];
  const files = opts.files || [];
  const answers = Object.assign({
    'GET /api/documents/vocabulary': { ok: false, status: 404, data: null },
    'GET /api/admin-records/kinds': { ok: true, status: 200, data: [{ kind: 'personal_info', label: 'Personal information' }, { kind: 'tax_filing', label: 'Tax filing' }] },
  }, opts.answers || {});
  const win = {
    document: doc, console, URL, setTimeout: (fn) => { fn(); return 1; }, clearTimeout() {},
    confirm: () => true, open: (u) => { win.opened = u; },
    addEventListener() {}, postMessage() {},
    FLDocNav: N,
    flApi: {
      authed: () => opts.signedOut ? false : true, authExpired: () => false,
      callX: (method, p, body) => {
        calls.push({ method, path: p, body });
        const key = method + ' ' + p.split('?')[0];
        const a = typeof answers[key] === 'function' ? answers[key](p, body) : answers[key];
        return Promise.resolve(a || { ok: false, status: 404, data: null });
      },
    },
    flDocuments: {
      list: () => Promise.resolve({ ok: true, status: 200, data: files }),
      downloadUrl: (id) => Promise.resolve({ ok: true, status: 200, data: { url: 'https://signed.example.test/' + id } }),
      del: () => Promise.resolve({ ok: true, status: 204, data: {} }),
    },
    flRecords: {
      listX: (kind) => Promise.resolve(kind === 'tax_filing'
        ? { ok: true, status: 200, data: [{ id: 'r1', label: '2025 filing (SAMPLE)', kind: 'tax_filing' }] }
        : { ok: true, status: 200, data: [] }),
      del: () => Promise.resolve({}),
    },
    flEntities: { list: () => Promise.resolve([{ id: 'e1', code: 'ENT_A', name: 'Rivergate Holdings (SAMPLE)' }]) },
    FLState: {
      load: (key) => Promise.resolve({ value: key === 'docnav_notes'
        ? { added: [{ name: 'Owner profile (typed name)', folder: 'personal-info', source_tile: 'personal-information', added: '2026-07-08' }] }
        : (opts.custom || null) }),
      saveNow: (key, lsKey, value) => { saves.push({ key, value: JSON.parse(JSON.stringify(value)) }); return Promise.resolve({ ok: true, status: 200 }); },
      local: () => null,
    },
    FLDocDrop: { mount: (host, o) => { drops.push(o); } },
  };
  win.window = win; win.parent = win;
  const ctx = vm.createContext(win);
  vm.runInContext(mainScript(), ctx, { filename: 'document-navigator.js' });
  return { doc, win, calls, saves, drops };
}
const card = (doc, label) => doc.querySelectorAll('[data-open-folder]').forEach ? Array.from(doc.querySelectorAll('[data-open-folder]')).find(b => b.querySelector('.fn').textContent.indexOf(label) === 0) : null;

const FILES = [
  { id: 'f-lease', name: 'Lease Unit 4 (SAMPLE).pdf', kind: 'lease', entity_code: 'ENT_A', size_bytes: 2048, uploaded_at: '2026-11-01T00:00:00Z', notes: 'renewal' },
  { id: 'f-1099', name: '1099 NEC 2025 (SAMPLE).pdf', kind: 'tax_form_1099', entity_code: 'ENT_A', size_bytes: 1024, uploaded_at: '2026-11-02T00:00:00Z' },
  { id: 'f-evil', name: '<img src=x onerror=alert(1)>"\'.pdf', kind: 'general', entity_code: null, size_bytes: 10 },
  { id: 'f-old', name: 'policy.pdf', kind: 'insurance_policies', entity_code: null, size_bytes: 10 },
];

(async function () {
  section('9. folders and TD-253 counts');
  let t = boot({ files: FILES });
  await settle();
  const doc = t.doc;
  eq(card(doc, 'Leases').querySelector('.fc').textContent, '1 file', 'Leases: 1 file');
  eq(card(doc, 'Personal information').querySelector('.fc').textContent, '1 reference', 'Personal information: the typed name counts as a reference, not an item (TD-253)');
  eq(card(doc, 'Tax returns').querySelector('.fc').textContent, '1 file · 1 record', 'Tax: the 1099 file and the tax filing record, counted apart');
  eq(card(doc, 'Insurance').querySelector('.fc').textContent, '1 file', 'a file stored under the old slug lands in Insurance');
  eq(card(doc, 'Company formation').querySelector('.fc').textContent, '1 company', 'companies count as companies');
  ok(!card(doc, 'Uploads'), 'no invented Uploads folder');
  ok(t.calls.some(c => c.path === '/api/admin-records/kinds'), 'record types come from /api/admin-records/kinds');
  ok(/separately/.test(doc.getElementById('nav-foot').textContent), 'the footer explains the separate counts');
  eq(t.drops[0].folder, 'general', 'the all-folders drop stores as general');

  section('10. a protected file shows a lock and opens from Sensitive Documents');
  card(doc, 'Tax returns').click();
  await settle();
  const fview = doc.getElementById('fview');
  ok(fview.querySelector('[data-open-layer="sensitive-documents"]'), 'the 1099 row links to Sensitive Documents');
  ok(!fview.querySelector('[data-dl-doc="f-1099"]'), 'the 1099 row has no Download button (it would always fail)');
  ok(/PROTECTED/.test(fview.textContent), 'the row says it is protected');
  ok(/References|Records/.test(fview.textContent), 'sections are labelled');
  eq(t.drops[t.drops.length - 1].folder, 'tax_return', 'a drop in Tax is stored as a protected tax return');

  section('11. a hostile name is shown as text');
  doc.querySelector('[data-back]').click();
  card(doc, 'General').click();
  await settle();
  ok(doc.getElementById('fview').querySelector('img') === null, 'no <img> element is created from a file name');
  ok(doc.getElementById('fview').textContent.indexOf('<img src=x onerror=alert(1)>') >= 0, 'the name shows literally');

  section('12. the edit form sends only what changed');
  doc.querySelector('[data-back]').click();
  card(doc, 'Leases').click();
  await settle();
  doc.querySelector('[data-edit-doc="f-lease"]').click();
  ok(doc.getElementById('ed-name'), 'the edit form opens');
  eq(doc.getElementById('ed-entity').value, 'ENT_A', 'the company list starts on the current company');
  doc.getElementById('ed-name').value = 'Lease Unit 4 signed (SAMPLE).pdf';
  doc.getElementById('ed-kind').value = 'lease';
  t.win.flApi.callX = ((orig) => (m, p, body) => {
    if (m === 'PATCH') { t.calls.push({ method: m, path: p, body });
      return Promise.resolve({ ok: true, status: 200, data: Object.assign({}, FILES[0], body, { notice: null }) }); }
    return orig(m, p, body);
  })(t.win.flApi.callX);
  doc.querySelector('[data-edit-save="f-lease"]').click();
  await settle();
  const patch = t.calls.filter(c => c.method === 'PATCH');
  eq(patch.length, 1, 'one PATCH');
  eq(patch[0].path, '/api/documents/f-lease', 'to the document');
  eq(patch[0].body, { name: 'Lease Unit 4 signed (SAMPLE).pdf' }, 'only the name changed, so only the name is sent');
  ok(/Saved/.test(doc.getElementById('nav-msg').textContent), 'it says Saved');
  ok(doc.getElementById('fview').textContent.indexOf('Lease Unit 4 signed (SAMPLE).pdf') >= 0, 'the new name shows');

  section('13. search: server first, plain fallback');
  t = boot({ files: FILES, answers: { 'GET /api/documents/search': (p) => ({ ok: true, status: 200,
    data: { results: [FILES[0]], total: 1, truncated: false } }) } });
  await settle();
  const sIn = t.doc.getElementById('docsearch');
  sIn.value = 'renewal';
  sIn.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  const sCall = t.calls.find(c => c.path.indexOf('/api/documents/search?') === 0);
  ok(sCall && /q=renewal/.test(sCall.path), 'the server search is asked');
  ok(/1 match for/.test(t.doc.getElementById('fview').textContent), 'one match shown');
  ok(/does not read inside files/.test(t.doc.getElementById('fview').textContent), 'the screen says what search covers');
  t = boot({ files: FILES });   // search route absent (404)
  await settle();
  t.doc.getElementById('docsearch').value = 'policy';
  t.doc.getElementById('docsearch').dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  ok(/1 match for/.test(t.doc.getElementById('fview').textContent) && /on this screen only/.test(t.doc.getElementById('fview').textContent),
    'without the server search it searches the names on screen and says so');

  section('14. your own folders persist in tile-state');
  t = boot({ files: FILES });
  await settle();
  t.doc.getElementById('cf-name').value = 'Warranties';
  t.doc.getElementById('cf-add').click();
  await settle();
  eq(t.saves[0] && t.saves[0].key, 'docnav_folders', 'saved under docnav_folders');
  eq(t.saves[0] && t.saves[0].value, { folders: [{ id: 'c_warranties', label: 'Warranties' }], assign: {} }, 'the saved state');
  ok(card(t.doc, 'Warranties') && /YOURS/.test(card(t.doc, 'Warranties').textContent), 'the folder shows, marked as yours');
  t = boot({ files: FILES, custom: { folders: [{ id: 'c_warranties', label: 'Warranties' }], assign: { 'f-lease': 'c_warranties' } } });
  await settle();
  eq(card(t.doc, 'Warranties').querySelector('.fc').textContent, '1 file', 'a saved assignment comes back');
  eq(card(t.doc, 'Leases').querySelector('.fc').textContent, '1 file', 'the file still counts in its own folder (the view changes nothing)');

  section('15. record types fall back honestly');
  t = boot({ files: [], answers: { 'GET /api/admin-records/kinds': { ok: false, status: 404, data: null } } });
  await settle();
  card(t.doc, 'Loans and lenders').click();
  await settle();
  ok(/four main record types/.test(t.doc.getElementById('fview').textContent), 'without the kinds route the folder says only four types are shown');

  section('16. signed out');
  t = boot({ signedOut: true });
  await settle();
  ok(/Sign in/.test(t.doc.getElementById('nav-foot').textContent), 'signed out: the footer says to sign in');
  eq(t.drops.length, 0, 'signed out: no drop box');
  eq(t.calls.length, 0, 'signed out: no API calls');

  console.log((failed ? 'FAILED' : 'OK') + ' — ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log('  FAIL: threw ' + (e && e.stack || e)); process.exit(1); });
