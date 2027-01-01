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
// B8: signed copies have their own folder, right after Contracts and closings (the API's FOLDERS order)
['signed_documents', 'signed_lease', 'signed_notice', 'signed_closing'].forEach((k) => eq(N.folderForKind(V, k), 'signed', k + ' files under Signed documents'));
{
  const ids = V.folders.map((f) => f.id);
  eq(ids.indexOf('signed'), ids.indexOf('contracts') + 1, 'the Signed documents folder sits directly after Contracts and closings');
  ok(ids.indexOf('signed') < ids.indexOf('records') && ids.indexOf('signed') < ids.indexOf('general'), 'and before the catch-all folders');
  const sf = V.folders.filter((f) => f.id === 'signed')[0] || {};
  eq([sf.label, sf.source_tile], ['Signed documents', 'sign'], 'named "Signed documents", from the Sign tile');
}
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

section('7b. fix round 1: record shelves, the unsorted folder, protected drops');
eq(N.recordFolder(V, 'lease'), 'leases', 'lease records shelve under Leases (C-3)');
eq(N.recordFolder(V, 'entity_formation'), 'entity', 'company formation records shelve under Company formation (C-3)');
const INBOX = V.byId.inbox;
eq(INBOX.upload_kind, null, 'Waiting to be sorted takes no drops: nothing would ever sort them (C-4)');
eq(INBOX.kinds, ['inbound_unclassified'], 'only inbound mail rests in Waiting to be sorted');
eq(N.typeLabel('quinn_intake'), 'Added through Quinn\'s drop box', 'Quinn drop-box files are named plainly, with no promise of sorting');
eq(N.folderForKind(V, 'quinn_intake'), 'general', 'Quinn drop-box files show under General, not Waiting to be sorted');
ok(!N.kindChoices(V, 'general').some(g => g.options.some(o => o.kind === 'quinn_intake')), 'the drop-box type is not offered as a choice');
eq(N.dropPlan(V, V.byId.tax, 'owner'), { mount: true, note: null }, 'the owner gets the Tax drop (C-5)');
eq(N.dropPlan(V, V.byId.tax, 'genesis'), { mount: true, note: null }, 'genesis gets the Tax drop');
let plan = N.dropPlan(V, V.byId.tax, 'user');
ok(!plan.mount && /Only people cleared for protected documents can add files here/.test(plan.note), 'a member gets a plain line, not a drop that fails');
ok(!N.dropPlan(V, V.byId['personal-info'], 'user').mount, 'the same in Personal information');
eq(N.dropPlan(V, V.byId.leases, 'user'), { mount: true, note: null }, 'a member keeps the drop in an open folder');
eq(N.dropPlan(V, V.byId.tax, null), { mount: true, note: null }, 'role unknown (no /api/me yet): the old behaviour stays');
eq(N.dropPlan(V, INBOX, 'owner'), { mount: false, note: null }, 'no drop in Waiting to be sorted, for anyone');

// ── Part 2: the tile, booted ───────────────────────────────────────────────────────────────────
const HTML = read('layers/document-navigator/artifact/index.html');
section('8. the page text');
ok(!/\son[a-z]+\s*=/i.test(HTML.replace(/<script[\s\S]*?<\/script>/g, '')), 'no inline event handlers in the markup');
ok(!/onclick=/.test(HTML), 'no inline onclick anywhere (data goes through data- attributes)');
['Dana', 'pass #6', 'vault wiring', 'Standalone public view', 'A UI/index never owns', 'STUB_DOCUMENTS', 'exactly what your account holds']
  .forEach(w => ok(HTML.indexOf(w) < 0, 'no developer or false wording: ' + JSON.stringify(w)));
ok(HTML.includes('?v=' + require('fs').readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8').match(/tcc-tilehome-live-(\d+[a-z])/)[1]), 'the cache-bust tokens on shared scripts carry the wave stamp in sw.js');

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
    flMe: opts.me ? { read: () => Promise.resolve(opts.me) } : undefined,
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
  ok(/Searches file names and notes\./.test(t.doc.getElementById('fview').textContent) && !/inside your papers/i.test(t.doc.getElementById('fview').textContent), 'reading inside papers is not switched on: nothing is claimed about it');
  const find = async (w, q) => { const i = w.doc.getElementById('docsearch'); i.value = q; i.dispatchEvent(new Event('input', { bubbles: true })); await settle(); return w.doc.getElementById('fview').textContent; };
  const inside = (results) => ({ 'GET /api/documents/search': () => ({ ok: true, status: 200, data: { results: [], total: 0 } }),
    'GET /api/documents/text-search': () => ({ ok: true, status: 200, data: { results: results, more_matches: false } }) });
  t = boot({ files: FILES, answers: inside([{ document_id: 'f-loan', name: 'Note <b>.pdf', kind: 'loan_agreement', entity_code: 'ENT_A', passages: [{ at: 0, text: 'x '.repeat(200) + 'The balloon payment is due <i>June 1, 2031</i>.' }] }]) });
  await settle();
  let seen = await find(t, 'balloon payment');
  ok(/Inside your papers \(1\)/.test(seen) && /The balloon payment is due <i>June 1, 2031/.test(seen) && /Note <b>\.pdf/.test(seen), 'the words inside a paper are found, shown around the match, and escaped');
  ok(t.doc.querySelector('[data-inside="f-loan"] [data-dl-doc="f-loan"]') && /never read/.test(seen), 'the paper can be opened from there');
  const asked = t.calls.filter(c => /text-search/.test(c.path)).length;
  await find(t, 'ba');
  eq(t.calls.filter(c => /text-search/.test(c.path)).length, asked, 'two letters are not enough to read inside papers');
  t = boot({ files: FILES, answers: inside([]) }); await settle();
  ok(/No paper that could be read says this/.test(await find(t, 'zebra')), 'nothing inside: says so');

  // thousands of files: the folder page counts them all and draws a page at a time
  const MANY = Array.from({ length: 5000 }, (_, i) => ({ id: 'm' + i, name: 'Paper ' + i + '.pdf', kind: 'contract', uploaded_at: '2026-12-31T00:00:00Z' }));
  const t0 = Date.now();
  t = boot({ files: MANY }); await settle();
  ok(Date.now() - t0 < 3000, 'the front page is quick with 5,000 files (' + (Date.now() - t0) + ' ms)');
  eq(card(t.doc, 'Contracts and closings').querySelector('.fc').textContent, '5000 files', 'every file is counted');
  card(t.doc, 'Contracts and closings').click(); await settle();
  eq(t.doc.querySelectorAll('[data-dl-doc]').length, 200, 'the first 200 are drawn');
  ok(/4800 not shown/.test(t.doc.querySelector('[data-show-more]').textContent), 'and it says how many are not');
  t.doc.querySelector('[data-show-more]').click(); await settle();
  eq(t.doc.querySelectorAll('[data-dl-doc]').length, 400, 'Show more adds the next 200');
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

  section('17. editing a file found by search that the opening list does not hold (C-2)');
  const LATE = { id: 'f-late', name: 'Filed by Quinn later (SAMPLE).pdf', kind: 'general', entity_code: 'ENT_A', size_bytes: 10, notes: null };
  t = boot({ files: FILES, answers: { 'GET /api/documents/search': () => ({ ok: true, status: 200,
    data: { results: [LATE], total: 1, truncated: false } }),
    'PATCH /api/documents/f-late': (p, body) => ({ ok: true, status: 200, data: Object.assign({}, LATE, body, { notice: null }) }) } });
  await settle();
  t.doc.getElementById('docsearch').value = 'quinn';
  t.doc.getElementById('docsearch').dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  t.doc.querySelector('[data-edit-doc="f-late"]').click();
  t.doc.getElementById('ed-name').value = 'Roof warranty (SAMPLE).pdf';
  t.doc.querySelector('[data-edit-save="f-late"]').click();
  await settle();
  const latePatch = t.calls.filter(c => c.method === 'PATCH');
  eq(latePatch.length, 1, 'the PATCH is sent for a file that came from search');
  eq(latePatch[0] && latePatch[0].body, { name: 'Roof warranty (SAMPLE).pdf' }, 'only the name');
  ok(/Saved/.test(t.doc.getElementById('nav-msg').textContent), 'it says Saved');
  ok(t.doc.getElementById('fview').textContent.indexOf('Roof warranty (SAMPLE).pdf') >= 0, 'the search list shows the new name');

  section('18. a protected folder for a member who may not be cleared (C-5)');
  t = boot({ files: FILES, me: { ok: true, status: 200, data: { role: 'user' } } });
  await settle();
  card(t.doc, 'Tax returns').click();
  await settle();
  ok(!t.drops.some(d => d.folder === 'tax_return'), 'no Tax drop is mounted for a member');
  ok(/Only people cleared for protected documents can add files here/.test(t.doc.getElementById('navdrop').textContent), 'a plain line says who can add files here');
  t.doc.querySelector('[data-back]').click();
  card(t.doc, 'Leases').click();
  await settle();
  eq(t.drops[t.drops.length - 1].folder, 'lease', 'the member still gets the drop in an open folder');
  t = boot({ files: FILES, me: { ok: true, status: 200, data: { role: 'owner' } } });
  await settle();
  card(t.doc, 'Tax returns').click();
  await settle();
  eq(t.drops[t.drops.length - 1].folder, 'tax_return', 'the owner gets the Tax drop');

  section('19. Waiting to be sorted takes no drops (C-4)');
  t = boot({ files: FILES.concat([{ id: 'f-in', name: 'mail attachment.pdf', kind: 'inbound_unclassified', entity_code: null, size_bytes: 5 }]),
    me: { ok: true, status: 200, data: { role: 'owner' } } });
  await settle();
  const before = t.drops.length;
  card(t.doc, 'Waiting to be sorted').click();
  await settle();
  eq(t.drops.length, before, 'opening the folder mounts no drop');

  section('16. signed out');
  t = boot({ signedOut: true });
  await settle();
  ok(/Sign in/.test(t.doc.getElementById('nav-foot').textContent), 'signed out: the footer says to sign in');
  eq(t.drops.length, 0, 'signed out: no drop box');
  eq(t.calls.length, 0, 'signed out: no API calls');

  console.log((failed ? 'FAILED' : 'OK') + ' — ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log('  FAIL: threw ' + (e && e.stack || e)); process.exit(1); });
